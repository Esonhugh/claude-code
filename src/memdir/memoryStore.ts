/**
 * Writes behind the Remember tool: one memory file, its line in MEMORY.md and
 * the links other memories hold to it, changed together. A replaced or
 * forgotten version goes to the trash instead of being lost.
 */
import { randomUUID } from 'crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'fs/promises'
import { basename, join } from 'path'
import { isENOENT } from '../utils/errors.js'
import { findMemoryFilesForPrompt } from './memoryIndex.js'
import { listFilesRecursive } from './memoryScan.js'
import type { MemoryType } from './memoryTypes.js'
import { getAutoMemPath, getAutoMemTrashDir, isSqliteMemoryEnabled } from './paths.js'

const ENTRYPOINT_NAME = 'MEMORY.md'
const ENTRYPOINT_STEM_LOWER = 'memory'

/** How long a replaced or forgotten version stays in the trash. */
const TRASH_RETENTION_DAYS = 30

/**
 * `MEMORY` in any letter case collides with `MEMORY.md` on case-insensitive
 * file systems (macOS APFS default, Windows NTFS).
 */
export function isReservedMemoryName(name: string): boolean {
  return name.trim().replace(/\.md$/i, '').toLowerCase() === ENTRYPOINT_STEM_LOWER
}

function assertNotReservedMemoryName(name: string): void {
  if (isReservedMemoryName(name)) {
    throw new Error(`"${name}" is reserved for the ${ENTRYPOINT_NAME} index.`)
  }
}

export function memoryFilePath(name: string): string {
  return join(getAutoMemPath(), `${name}.md`)
}

export async function memoryExists(name: string): Promise<boolean> {
  if (isReservedMemoryName(name)) return false
  return (await readIfExists(memoryFilePath(name))) !== null
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (e) {
    if (isENOENT(e)) return null
    throw e
  }
}

async function writeAtomic(path: string, content: string): Promise<void> {
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`
  await writeFile(tmp, content)
  await rename(tmp, path)
}

/** Deletes trash entries past TRASH_RETENTION_DAYS. Best effort: a write never fails over cleanup. */
async function pruneTrash(): Promise<void> {
  const dir = getAutoMemTrashDir()
  const cutoff = Date.now() - TRASH_RETENTION_DAYS * 86_400_000
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return
  }
  await Promise.all(
    names.map(async name => {
      const path = join(dir, name)
      try {
        if ((await stat(path)).mtimeMs < cutoff) await unlink(path)
      } catch {
        // Already gone or not ours: the next write tries again.
      }
    }),
  )
}

/** The deletion time is in the file name: expiry counts from it, not from the memory's own age. */
async function keepInTrash(name: string, content: string): Promise<void> {
  await pruneTrash()
  const dir = getAutoMemTrashDir()
  await mkdir(dir, { recursive: true })
  // The timestamp orders entries; the suffix keeps two writes in the same
  // millisecond apart, and the name says what was kept.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  await writeFile(join(dir, `${stamp}-${randomUUID().slice(0, 8)}-${name}.md`), content)
}

/** A frontmatter value on one line, quoted when YAML would read it as something other than text. */
function yamlLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return /^[-?:,[\]{}#&*!|>'"%@`]|: | #|:$|^(true|false|null|yes|no|~|[\d.+-]+)$/i.test(line) ? JSON.stringify(line) : line
}

/** Sets the MEMORY.md line of memory `name`, or removes it when `line` is absent. */
async function setIndexLine(name: string, line?: string): Promise<void> {
  const path = join(getAutoMemPath(), ENTRYPOINT_NAME)
  const old = ((await readIfExists(path)) ?? '').trimEnd()
  const lines = old === '' ? [] : old.split('\n')
  const link = `](${name}.md)`
  const at = lines.findIndex(l => l.includes(link))
  const kept = lines.filter(l => !l.includes(link))
  if (line !== undefined) kept.splice(at === -1 ? kept.length : at, 0, line)
  if (kept.join('\n') === old) return
  await writeAtomic(path, kept.length > 0 ? `${kept.join('\n')}\n` : '')
}

/**
 * Other memories of this project that share distinctive words with the one
 * just saved: candidates for the same fact under another name. Only a hint,
 * so a failed lookup reports none.
 */
async function similarMemories(name: string, description: string): Promise<string[]> {
  if (!isSqliteMemoryEnabled()) return []
  const found = await findMemoryFilesForPrompt({
    prompt: `${name.replace(/[-_.]/g, ' ')} ${description}`,
    scopes: ['project'],
    exclude: new Set([memoryFilePath(name)]),
    limit: 3,
  }).catch(() => [])
  return found.map(f => basename(f.path, '.md'))
}

export type RememberResult = {
  /** A memory of this name existed and its old version went to the trash. */
  replaced: boolean
  /** Size of the written file, for the 4KB recall limit. */
  bytes: number
  similar: string[]
}

export async function rememberMemory(memory: {
  name: string
  description: string
  type: MemoryType
  body: string
}): Promise<RememberResult> {
  assertNotReservedMemoryName(memory.name)
  const path = memoryFilePath(memory.name)
  const description = yamlLine(memory.description)
  const text = [
    '---',
    `name: ${memory.name}`,
    `description: ${description}`,
    'metadata:',
    `  type: ${memory.type}`,
    `  updated: ${new Date().toISOString().slice(0, 10)}`,
    '---',
    '',
    memory.body.trim(),
    '',
  ].join('\n')
  const previous = await readIfExists(path)
  if (previous !== null) await keepInTrash(memory.name, previous)
  await mkdir(getAutoMemPath(), { recursive: true })
  await writeAtomic(path, text)
  await setIndexLine(memory.name, `- [${memory.name}](${memory.name}.md) — ${memory.description.replace(/\s+/g, ' ').trim()}`)
  return {
    replaced: previous !== null,
    bytes: Buffer.byteLength(text),
    similar: await similarMemories(memory.name, memory.description),
  }
}

export type ForgetResult = {
  /** Memories whose links to the forgotten one now point to `replacedBy`. */
  relinked: string[]
  /** Memories that still link to the forgotten one. */
  linking: string[]
}

export async function forgetMemory(memory: { name: string; reason: string; replacedBy?: string }): Promise<ForgetResult> {
  assertNotReservedMemoryName(memory.name)
  if (memory.replacedBy !== undefined) assertNotReservedMemoryName(memory.replacedBy)
  const dir = getAutoMemPath()
  const path = memoryFilePath(memory.name)
  const content = await readFile(path, 'utf8')
  const note = [
    `forgotten: ${new Date().toISOString()}`,
    `reason: ${yamlLine(memory.reason)}`,
    ...(memory.replacedBy ? [`replacedBy: ${memory.replacedBy}`] : []),
  ].join('\n')
  await keepInTrash(
    memory.name,
    content.startsWith('---\n') ? content.replace('---\n', `---\n${note}\n`) : `---\n${note}\n---\n\n${content}`,
  )
  await unlink(path)
  await setIndexLine(memory.name)

  const link = `[[${memory.name}]]`
  const result: ForgetResult = { relinked: [], linking: [] }
  for (const file of await listFilesRecursive(dir)) {
    if (!file.endsWith('.md') || basename(file).toLowerCase() === ENTRYPOINT_NAME.toLowerCase()) continue
    const text = await readFile(join(dir, file), 'utf8')
    if (!text.includes(link)) continue
    // The replacement keeps its own mention: pointing it at itself says nothing.
    if (memory.replacedBy && file.toLowerCase() !== `${memory.replacedBy}.md`.toLowerCase()) {
      await writeAtomic(join(dir, file), text.replaceAll(link, `[[${memory.replacedBy}]]`))
      result.relinked.push(basename(file, '.md'))
    } else {
      result.linking.push(basename(file, '.md'))
    }
  }
  return result
}
