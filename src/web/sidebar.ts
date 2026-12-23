import type { Database } from 'bun:sqlite'
import { readdir, readFile, realpath, rm, stat } from 'fs/promises'
import { basename, dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { listCandidates, parseSessionInfoFromLite } from '../utils/listSessionsImpl.js'
import { isPeerPrompt } from '../utils/peerProtocol.js'
import {
  extractFirstPromptFromHead,
  extractJsonStringField,
  extractLastJsonStringField,
  getProjectsDir,
  readSessionLite,
  resolveSessionFilePath,
} from '../utils/sessionStoragePortable.js'
import {
  coordinatorSessionIds,
  readAllSessionSSH,
  readFolders,
  readSessionMeta,
  type SessionMeta,
  touchFolders,
} from './projectsDb.js'
import { readSSHMirrorMtime, readSSHMirrorSummary } from './sshSessionBridge.js'

/** One session row of `GET /api/sidebar`. */
export type SidebarSession = {
  id: string
  title: string
  /** Where `title` came from: a title (renamed or generated), the last message, or neither (the id). */
  label: 'title' | 'message' | 'id'
  cwd?: string
  sshHost?: string
  lastModified: number
  pinnedAt?: number
  unread?: true
  /** Left out of the list; search still finds it. */
  archived?: true
  projectId?: string
  /** Files the session wrote, when its transcript was scanned. */
  files?: number
}

export type SidebarData = {
  sessions: SidebarSession[]
  /** Folder path → last change: newest transcript or file the sessions there wrote. */
  folders: Record<string, number>
  /** More transcripts exist past `limit`. */
  more: boolean
}

type Transcript = {
  id: string
  filePath: string
  mtime: number
  size: number
  title?: string
  message?: string
  cwd?: string
}

// Transcripts this many from the top are scanned for the files they wrote.
const SCAN_FILES = 50
const SCAN_MAX_BYTES = 20 * 1024 * 1024
const READ_BATCH = 32

/** Title fallback: renamed title → transcript title → last message → session id. */
export function sessionTitle(
  id: string,
  t: { title?: string; message?: string },
  meta?: Pick<SessionMeta, 'title'>,
): Pick<SidebarSession, 'title' | 'label'> {
  const title = meta?.title || t.title
  if (title) return { title, label: 'title' }
  if (t.message) return { title: t.message, label: 'message' }
  return { title: id, label: 'id' }
}

/**
 * The newest prompt in the transcript's tail. The CLI writes its `last-prompt`
 * entry only on exit, so a running session needs the scan; without it a row
 * would show the first prompt and switch to the last one when the process ends.
 * A teammate's or another session's message is not a prompt the user typed.
 */
function lastPrompt(tail: string): string | undefined {
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (line.startsWith('{"type":"last-prompt"')) return extractLastJsonStringField(line, 'lastPrompt') || undefined
    if (!line.includes('"type":"user"') || line.includes('<command-name>')) continue
    const prompt = extractFirstPromptFromHead(line)
    if (prompt && !isPeerPrompt(prompt)) return prompt
  }
  return undefined
}

async function readTranscriptInfo(c: { sessionId: string; filePath: string; mtime: number }): Promise<Transcript | null> {
  const lite = await readSessionLite(c.filePath)
  if (!lite) return null
  if (/"isSidechain":\s?true/.test(lite.head.split('\n', 1)[0]!)) return null
  const info = parseSessionInfoFromLite(c.sessionId, lite)
  return {
    id: c.sessionId,
    filePath: c.filePath,
    mtime: c.mtime,
    size: lite.size,
    // parseSessionInfoFromLite drops sessions without any prompt; those still list, by id.
    title: info?.customTitle,
    message: info?.customTitle ? undefined : (lastPrompt(lite.tail) ?? info?.summary),
    cwd: info?.cwd ?? (extractJsonStringField(lite.head, 'cwd') || undefined),
  }
}

/** The newest `limit` transcripts, plus any in `always` (pinned) past that. */
async function listTranscripts(limit: number, always: Set<string>): Promise<{ list: Transcript[]; more: boolean }> {
  const projectsDir = getProjectsDir()
  const dirs = await readdir(projectsDir, { withFileTypes: true }).catch(() => [])
  const candidates = (
    await Promise.all(dirs.filter(d => d.isDirectory()).map(d => listCandidates(join(projectsDir, d.name), true)))
  )
    .flat()
    .sort((a, b) => b.mtime - a.mtime)
  const read: Transcript[] = []
  const seen = new Set<string>()
  let more = false
  for (let i = 0; i < candidates.length; i += READ_BATCH) {
    let batch = candidates.slice(i, i + READ_BATCH)
    if (read.length >= limit) {
      more ||= batch.some(c => !always.has(c.sessionId))
      batch = batch.filter(c => always.has(c.sessionId))
    }
    for (const t of await Promise.all(batch.map(readTranscriptInfo))) {
      if (!t || seen.has(t.id)) continue
      seen.add(t.id)
      read.push(t)
    }
  }
  // A batch can overshoot `limit`; past it only pinned sessions stay.
  const list = read.filter((t, i) => i < limit || always.has(t.id))
  more ||= list.length < read.length
  return { list, more }
}

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const MAX_SCANNED_CACHE = 400
const scanned = new Map<string, { key: string; files: string[] }>()

/** Paths the session's file tools wrote, cached by transcript mtime and size. */
async function writtenFiles(t: Transcript): Promise<string[] | undefined> {
  if (t.size > SCAN_MAX_BYTES) return undefined
  const key = `${t.mtime}:${t.size}`
  const hit = scanned.get(t.filePath)
  if (hit?.key === key) {
    scanned.delete(t.filePath)
    scanned.set(t.filePath, hit)
    return hit.files
  }
  const text = await readFile(t.filePath, 'utf8').catch(() => undefined)
  if (text === undefined) return undefined
  const files = new Set<string>()
  for (const line of text.split('\n')) {
    if (!line.includes('"tool_use"') || !line.includes('"type":"assistant"')) continue
    let entry: { message?: { content?: unknown } }
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const content = entry.message?.content
    if (!Array.isArray(content)) continue
    for (const block of content as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
      if (block.type !== 'tool_use' || !FILE_TOOLS.has(block.name ?? '') || !block.input) continue
      const path = block.input.file_path ?? block.input.notebook_path
      if (typeof path === 'string') files.add(path)
    }
  }
  const list = [...files]
  scanned.delete(t.filePath)
  if (scanned.size >= MAX_SCANNED_CACHE) {
    const oldest = scanned.keys().next().value
    if (oldest !== undefined) scanned.delete(oldest)
  }
  scanned.set(t.filePath, { key, files: list })
  return list
}

async function newestMtime(paths: string[]): Promise<number> {
  const times = await Promise.all(paths.map(p => stat(p).then(s => s.mtimeMs, () => 0)))
  return Math.max(0, ...times)
}

/**
 * The sidebar's sessions with their marks, and each folder's last change
 * (also cached in the `folders` table, which only ever moves forward).
 */
export async function loadSidebar(db: Database, limit: number, configDir?: string): Promise<SidebarData> {
  const meta = readSessionMeta(db)
  const sshMap = readAllSessionSSH(db)
  const pinned = new Set([...meta].filter(([, m]) => m.pinnedAt !== null).map(([id]) => id))
  const coordinators = coordinatorSessionIds(db)
  const { list: all, more: localMore } = await listTranscripts(limit, pinned)
  const list = all.filter(t => !coordinators.has(t.id))
  const touched = new Map<string, number>()
  const touch = (cwd: string, at: number) => touched.set(cwd, Math.max(touched.get(cwd) ?? 0, at))
  const sessions: SidebarSession[] = []
  const listedIds = new Set<string>()
  for (let i = 0; i < list.length; i += READ_BATCH) {
    const batch = list.slice(i, i + READ_BATCH)
    const files = await Promise.all(batch.map((t, j) => (i + j < SCAN_FILES ? writtenFiles(t) : undefined)))
    const fileTimes = await Promise.all(files.map(f => newestMtime(f ?? [])))
    batch.forEach((t, j) => {
      listedIds.add(t.id)
      const m = meta.get(t.id)
      const ssh = sshMap.get(t.id)
      if (t.cwd && !ssh) touch(t.cwd, Math.max(t.mtime, fileTimes[j]!))
      sessions.push({
        id: t.id,
        ...sessionTitle(t.id, t, m),
        ...((ssh?.remoteCwd ?? t.cwd) && { cwd: ssh?.remoteCwd ?? t.cwd }),
        ...(ssh && { sshHost: ssh.sshHost }),
        lastModified: t.mtime,
        ...(m?.pinnedAt != null && { pinnedAt: m.pinnedAt }),
        ...(m?.unread && { unread: true as const }),
        ...(m?.archivedAt != null && { archived: true as const }),
        ...(m?.projectId != null && { projectId: m.projectId }),
        ...(files[j] && { files: files[j].length }),
      })
    })
  }
  const resolvedConfigDir = configDir ?? getClaudeConfigHomeDir()
  const sshEntries = [...sshMap.entries()].filter(([id]) => !listedIds.has(id) && !coordinators.has(id))
  const sshById = new Map(sshEntries)
  const SSH_BATCH = 8
  if (sshEntries.length > 0) {
    for (let i = 0; i < sshEntries.length; i += SSH_BATCH) {
      const batch = sshEntries.slice(i, i + SSH_BATCH)
      const mtimes = await Promise.all(
        batch.map(([id, stored]) => readSSHMirrorMtime(resolvedConfigDir, id, stored)),
      )
      batch.forEach(([id, stored], idx) => {
        const m = meta.get(id)
        sessions.push({
          id,
          ...sessionTitle(id, {}, m),
          ...(stored.remoteCwd && { cwd: stored.remoteCwd }),
          sshHost: stored.sshHost,
          lastModified: mtimes[idx]!,
          ...(m?.pinnedAt != null && { pinnedAt: m.pinnedAt }),
          ...(m?.unread && { unread: true as const }),
          ...(m?.archivedAt != null && { archived: true as const }),
          ...(m?.projectId != null && { projectId: m.projectId }),
        })
      })
    }
    sessions.sort((a, b) => b.lastModified - a.lastModified)
  }
  const trimmed = sessions.filter((s, idx) => idx < limit || pinned.has(s.id))
  const needSummary = trimmed.filter(s => sshById.has(s.id) && !meta.get(s.id)?.title)
  for (let i = 0; i < needSummary.length; i += SSH_BATCH) {
    const batch = needSummary.slice(i, i + SSH_BATCH)
    const summaries = await Promise.all(
      batch.map(s => readSSHMirrorSummary(resolvedConfigDir, s.id, sshById.get(s.id)!)),
    )
    batch.forEach((s, idx) => {
      const summary = summaries[idx]!
      if (summary.lastPrompt) {
        Object.assign(s, sessionTitle(s.id, { message: summary.lastPrompt }, meta.get(s.id)))
      }
    })
  }
  const more = localMore || trimmed.length < sessions.length
  touchFolders(db, touched)
  const stored = readFolders(db)
  return {
    sessions: trimmed,
    folders: Object.fromEntries([...touched.keys()].map(cwd => [cwd, stored.get(cwd) ?? touched.get(cwd)!])),
    more,
  }
}

/**
 * Deletes a session's transcript and its sibling folder (subagents, tool
 * results). Only a `<projects>/<dir>/<id>.jsonl` file is touched, after
 * symlinks are resolved. Returns false when there is no such transcript.
 */
export async function deleteTranscript(id: string): Promise<boolean> {
  const found = await resolveSessionFilePath(id)
  if (!found) return false
  const projectsDir = await realpath(getProjectsDir()).catch(() => undefined)
  const file = await realpath(found.filePath).catch(() => undefined)
  if (!projectsDir || !file || basename(file) !== `${id}.jsonl` || dirname(dirname(file)) !== projectsDir) {
    return false
  }
  await rm(file, { force: true })
  await rm(join(dirname(file), id), { recursive: true, force: true })
  return true
}
