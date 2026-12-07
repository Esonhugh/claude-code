import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'path'
import { parseFrontmatter } from '../../frontmatterParser.js'
import { DEFAULT_ALLOWED_TOOLS } from './caseSchema.js'

export const DEFAULT_EVAL_DIR = 'evals'
export const DEFAULT_RUNS = 3
export const MAX_CONCURRENCY = 8

/** Tools a case may only use when the operator grants them with --allow-tools. */
export function isGatedTool(tool: string): boolean {
  return ['Bash', 'Write', 'Edit', 'NotebookEdit', 'WebFetch'].includes(tool) || tool.startsWith('mcp__')
}

const toolBase = (entry: string) => entry.replace(/\(.*\)$/, '')

/** An --allow-tools entry grants a tool by name, `Tool(pattern)`, or an `mcp__x__*` prefix. */
function grants(entry: string, tool: string): boolean {
  const base = toolBase(entry)
  if (base === tool) return true
  return base.endsWith('*') && tool.startsWith(base.slice(0, -1))
}

export type ToolPlan = {
  /** Base tool names for the child's --tools. */
  tools: string[]
  /** --allowed-tools entries (granted patterns kept as written). */
  allowedTools: string[]
  disallowedTools: string[]
  notGranted: string[]
}

/** Every run sees these unless they are disallowed. */
const BASE_TOOLS = ['Agent', 'Read', 'Skill']
/** Builds with embedded find/grep search through Bash; these come back only when named. */
const SEARCH_TOOLS = ['Glob', 'Grep']
const FILE_EDIT_TOOLS = ['Edit', 'Write']

/**
 * The child's tool set: the base tools plus every tool --allow-tools grants,
 * whether or not the case lists it, like official. A case listing a gated tool
 * nobody granted gets a not-granted notice. Granting Write or Edit turns on
 * both. Unlike official, Glob and Grep are passed only when the case's own
 * allowed_tools (not the default list) or --allow-tools names them.
 */
export function planTools(
  caseTools: string[],
  caseDisallowed: string[],
  allow: string[],
  disallow: string[],
): ToolPlan {
  const blocked = new Set([...caseDisallowed, ...disallow].map(toolBase))
  const tools = [...BASE_TOOLS]
  const allowedTools: string[] = []
  const notGranted: string[] = []
  for (const entry of caseTools) {
    const base = toolBase(entry)
    if (blocked.has(base)) continue
    if (!isGatedTool(base)) allowedTools.push(entry)
    else if (!allow.some(a => grants(a, base))) notGranted.push(entry)
    else if (base.startsWith('mcp__')) {
      // A wildcard grant reaches an MCP tool only through the case naming it.
      tools.push(base)
      allowedTools.push(...allow.filter(a => grants(a, base)).map(a => (a.includes('(') ? a : base)))
    }
  }
  for (const entry of allow) {
    const base = toolBase(entry)
    if (blocked.has(base) || !isGatedTool(base) || base.startsWith('mcp__')) continue
    const enabled = FILE_EDIT_TOOLS.includes(base) ? FILE_EDIT_TOOLS : [base]
    tools.push(...enabled)
    allowedTools.push(...(entry.includes('(') ? [entry] : enabled))
  }
  const named = [...(caseTools === DEFAULT_ALLOWED_TOOLS ? [] : caseTools), ...allow].map(toolBase)
  tools.push(...SEARCH_TOOLS.filter(t => named.includes(t)))
  return {
    tools: [...new Set(tools)].filter(t => !blocked.has(t)),
    allowedTools: [...new Set(allowedTools)],
    disallowedTools: [...blocked],
    notGranted,
  }
}

/** Why an --eval-dir value is rejected, or undefined when it is usable. */
export function evalDirProblem(dir: string): string | undefined {
  if (isAbsolute(dir)) return '--eval-dir must be a relative path inside the plugin (e.g. quality/evals), not absolute'
  if (dir.split(/[\\/]/).includes('..')) return '--eval-dir must stay inside the plugin root (no ..)'
  return undefined
}

export const manifestPath = (root: string) => join(root, '.claude-plugin', 'plugin.json')

function readManifest(root: string): Record<string, unknown> | undefined {
  try {
    const data = JSON.parse(readFileSync(manifestPath(root), 'utf8'))
    return data && typeof data === 'object' ? data : undefined
  } catch {
    return undefined
  }
}

/**
 * The eval dir for a plugin root: --eval-dir, else the manifest's
 * `experimental.evals` (ignored with a warning when it escapes the root),
 * else evals/. `notice` is the line official prints about the choice.
 */
export function resolveEvalDir(
  root: string,
  flag?: string,
): { dir: string; source: 'flag' | 'manifest' | 'default'; notice?: string } {
  if (flag) return { dir: flag, source: 'flag' }
  const experimental = readManifest(root)?.experimental as Record<string, unknown> | undefined
  const value = experimental?.evals
  if (typeof value !== 'string' || !value) return { dir: DEFAULT_EVAL_DIR, source: 'default' }
  const manifest = manifestPath(root)
  if (isAbsolute(value) || value.split(/[\\/]/).includes('..')) {
    return {
      dir: DEFAULT_EVAL_DIR,
      source: 'default',
      notice: `Warning: ignoring experimental.evals "${value}" in ${manifest} — it must stay inside the plugin root (no ..); using evals/ (fix the manifest or pass --eval-dir)`,
    }
  }
  return { dir: value, source: 'manifest', notice: `Using eval directory ${value.replace(/\/*$/, '/')} from ${manifest}` }
}

/** The plugin a directory holds: a plugin.json manifest, or a single skill folder. */
export function pluginAt(root: string): { name: string; version?: string } | undefined {
  const manifest = readManifest(root)
  if (manifest && typeof manifest.name === 'string') {
    return { name: manifest.name, version: typeof manifest.version === 'string' ? manifest.version : undefined }
  }
  const skill = join(root, 'SKILL.md')
  if (existsSync(skill)) {
    const { frontmatter } = parseFrontmatter(readFileSync(skill, 'utf8'), skill)
    const name = typeof frontmatter.name === 'string' && frontmatter.name ? frontmatter.name : root.split(/[\\/]/).pop()!
    return { name }
  }
  return undefined
}

export const isPluginFolder = (dir: string) => existsSync(manifestPath(dir)) || existsSync(join(dir, 'SKILL.md'))

/** The `init` template's prompt line; a case still holding it is not runnable. */
export const PROMPT_PLACEHOLDER = 'TODO: describe what the agent should do'

export const CASE_NAME = /^[A-Za-z0-9._-]+$/

export function caseNameProblem(name: string): string | undefined {
  if (!CASE_NAME.test(name) || name === '.' || name === '..') {
    return `case name "${name}" won't work — use letters, digits, '.', '_', '-' only (no '/', no '..')`
  }
  return undefined
}

export const PROMPT_TEMPLATE = `---
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill]
---

${PROMPT_PLACEHOLDER}
`

export const CRITERIA_TEMPLATE = `---
type: llm
weight: 1
---

TODO: describe what a successful response looks like
`
