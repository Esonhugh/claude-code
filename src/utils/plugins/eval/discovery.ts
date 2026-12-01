import { readdir, readFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'path'
import { parseFrontmatter } from '../../frontmatterParser.js'
import { parseYaml } from '../../yaml.js'
import { type EvalCase, GRADER_TYPES, validateCase } from './caseSchema.js'

/** `name` is the case directory's basename, all a --case filter can go on. */
export type CaseLoadError = { name: string; file: string; message: string }

/** Top-level case keys; any other prompt.md frontmatter key belongs to `execution`. */
const TOP_LEVEL_KEYS = ['schema_version', 'name', 'description', 'tags', 'runs', 'plugins', 'scaffold_script']

async function findCaseDirs(dir: string, out: string[]): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  const names = new Set(entries.map(e => e.name))
  if (names.has('case.yaml') || names.has('prompt.md')) {
    out.push(dir)
    return
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name === 'results' || entry.name.startsWith('.')) continue
    await findCaseDirs(join(dir, entry.name), out)
  }
}

async function loadCaseYaml(path: string, where: { name: string; dir: string; path: string }) {
  const file = join(path, 'case.yaml')
  let data: unknown
  try {
    data = parseYaml(await readFile(file, 'utf8'))
  } catch (error) {
    return { ok: false as const, error: { file: path, message: `YAML parse failed: ${String(error)}` } }
  }
  const record = typeof data === 'object' && data !== null && !Array.isArray(data) ? data : {}
  const result = validateCase({ data: record as Record<string, unknown>, source: 'case_yaml' }, where)
  if (!('error' in result)) return result
  return { ok: false as const, error: { file, message: result.error } }
}

async function loadProseCase(path: string, where: { name: string; dir: string; path: string }) {
  const promptFile = join(path, 'prompt.md')
  let markdown: string
  try {
    markdown = await readFile(promptFile, 'utf8')
  } catch (error) {
    return { ok: false as const, error: { file: promptFile, message: error instanceof Error ? error.message : String(error) } }
  }
  const { frontmatter, content } = parseFrontmatter(markdown, promptFile)
  const data: Record<string, unknown> = { execution: { prompt: content } }
  const execution = data.execution as Record<string, unknown>
  for (const [key, value] of Object.entries(frontmatter)) {
    if (TOP_LEVEL_KEYS.includes(key)) data[key] = value
    else execution[key] = value
  }
  const graders: Record<string, unknown>[] = []
  const gradersDir = join(path, 'graders')
  let graderFiles: string[] = []
  try {
    graderFiles = (await readdir(gradersDir)).filter(f => f.endsWith('.md')).sort()
  } catch {
    // No graders/ directory: reported as `graders: Required` below.
  }
  for (const file of graderFiles) {
    const markdown = await readFile(join(gradersDir, file), 'utf8')
    // A file without frontmatter is notes, not a grader.
    if (!markdown.startsWith('---')) continue
    const parsed = parseFrontmatter(markdown, join(gradersDir, file))
    if (parsed.frontmatter.type === undefined) {
      return {
        ok: false as const,
        error: {
          file: path,
          message: `graders/${file}: frontmatter must include "type:" (${GRADER_TYPES.join(' | ')})`,
        },
      }
    }
    const grader: Record<string, unknown> = { ...parsed.frontmatter, name: basename(file, '.md') }
    // A prose llm or baseline grader keeps its criteria in the body.
    if ((grader.type === 'llm' || grader.type === 'baseline') && grader.criteria === undefined && parsed.content.trim()) {
      grader.criteria = parsed.content.trim()
    }
    graders.push(grader)
  }
  const result = validateCase({ data, source: 'prose', namedGraders: graders }, where)
  if (!('error' in result)) return result
  return { ok: false as const, error: { file: path, message: result.error } }
}

/**
 * Finds every case under `evalRoot`: a directory holding case.yaml (preferred)
 * or prompt.md + graders/*.md. Nested directories are searched; `results/` is not.
 */
export async function discoverCases(
  pluginRoot: string,
  evalRoot: string,
): Promise<{ cases: EvalCase[]; errors: CaseLoadError[] }> {
  const dirs: string[] = []
  await findCaseDirs(evalRoot, dirs)
  const cases: EvalCase[] = []
  const errors: CaseLoadError[] = []
  for (const path of dirs) {
    const where = { name: basename(path), dir: relative(pluginRoot, path).split(sep).join('/'), path }
    const names = await readdir(path)
    const result = names.includes('case.yaml')
      ? await loadCaseYaml(path, where)
      : await loadProseCase(path, where)
    if (!('error' in result)) {
      cases.push(result.case)
      continue
    }
    errors.push({ name: where.name, ...result.error })
  }
  return { cases, errors }
}

/** `--case` glob: `*` and `?` wildcards over the case name. */
export function matchesGlob(name: string, glob: string): boolean {
  const pattern = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${pattern}$`).test(name)
}

export function filterCases(
  discovered: { cases: EvalCase[]; errors: CaseLoadError[] },
  filters: { caseGlob?: string; tags?: string[] },
): { cases: EvalCase[]; errors: CaseLoadError[] } {
  const byName = (name: string) => !filters.caseGlob || matchesGlob(name, filters.caseGlob)
  return {
    cases: discovered.cases.filter(
      c => byName(c.name) && (!filters.tags?.length || filters.tags.some(t => c.tags.includes(t))),
    ),
    // A case that failed to load has no tags, so a --tag filter leaves it out.
    errors: filters.tags?.length ? [] : discovered.errors.filter(e => byName(e.name)),
  }
}
