import type { Item } from './protocol'

export type PreviewKind =
  | 'image'
  | 'svg'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'markdown'
  | 'html'
  | 'csv'
  | 'xlsx'
  | 'docx'
  | 'office'
  | 'text'
  | 'binary'

const KINDS: Record<string, PreviewKind> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  bmp: 'image',
  ico: 'image',
  avif: 'image',
  svg: 'svg',
  mp4: 'video',
  webm: 'video',
  mov: 'video',
  m4v: 'video',
  ogv: 'video',
  mkv: 'video',
  avi: 'video',
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  oga: 'audio',
  m4a: 'audio',
  aac: 'audio',
  flac: 'audio',
  opus: 'audio',
  pdf: 'pdf',
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  csv: 'csv',
  tsv: 'csv',
  xlsx: 'xlsx',
  docx: 'docx',
  pptx: 'office',
  ppt: 'office',
  odp: 'office',
  doc: 'office',
  rtf: 'office',
  odt: 'office',
  xls: 'office',
  ods: 'office',
  zip: 'binary',
  gz: 'binary',
  tar: 'binary',
  '7z': 'binary',
  rar: 'binary',
  exe: 'binary',
  bin: 'binary',
  dmg: 'binary',
  pkg: 'binary',
  deb: 'binary',
  rpm: 'binary',
  woff: 'binary',
  woff2: 'binary',
  ttf: 'binary',
  otf: 'binary',
}

export function extension(path: string): string {
  const name = baseName(path)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}

/** Everything without a known binary extension is tried as text. */
export function previewKind(path: string): PreviewKind {
  return KINDS[extension(path)] ?? 'text'
}

export function filesBase(sessionId: string): string {
  return `/api/files/${encodeURIComponent(sessionId)}`
}

export function fileUrl(
  sessionId: string,
  path: string,
  opts: { download?: boolean; pdf?: boolean } = {},
): string {
  return `${filesBase(sessionId)}${opts.pdf ? '/pdf' : ''}?path=${encodeURIComponent(path)}${opts.download ? '&download=1' : ''}`
}

export type Uploaded = { path: string; name: string; size: number }

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
}

export function uploadFilename(file: Pick<File, 'name' | 'type'>): string {
  const trimmed = file.name.trim()
  if (trimmed) return trimmed
  const mime = file.type.split(';')[0]?.trim().toLowerCase() ?? ''
  const ext = MIME_EXT[mime]
  if (ext) return `image.${ext}`
  if (mime.startsWith('image/')) {
    const sub = mime.slice('image/'.length).replace(/[^a-z0-9]/g, '')
    if (sub) return `image.${sub}`
  }
  return 'upload'
}

export async function uploadFile(sessionId: string, file: File): Promise<Uploaded> {
  const name = uploadFilename(file)
  const res = await fetch(`${filesBase(sessionId)}?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: file.type ? { 'Content-Type': file.type } : undefined,
    body: file,
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(`${name}: ${body.error ?? res.statusText}`)
  }
  return (await res.json()) as Uploaded
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** RFC 4180 rows (quoted fields, doubled quotes, newlines inside quotes). */
export function parseCsv(text: string, delimiter = ',', maxRows = 500): {
  rows: string[][]
  truncated: boolean
} {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') {
        quoted = false
      } else {
        field += c
      }
      continue
    }
    if (c === '"' && field === '') {
      quoted = true
    } else if (c === delimiter) {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      if (rows.length >= maxRows) return { rows, truncated: i < text.length - 1 }
    } else {
      field += c
    }
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return { rows, truncated: false }
}

export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(file)
  })
}

/** The reverse of `readAsDataUrl`: an image back as a file (`<base>.png`) for the attachments. */
export function dataUrlFile(url: string, base: string): File | undefined {
  const match = /^data:(image\/([\w+.-]+));base64,(.*)$/.exec(url)
  if (!match) return undefined
  const bytes = Uint8Array.from(atob(match[3]!), c => c.charCodeAt(0))
  return new File([bytes], `${base}.${match[2]}`, { type: match[1] })
}

/** The CLI's quoted `@"path"` mention form (JSON string escapes). */
export function mentionPath(path: string): string {
  return `@"${JSON.stringify(path).slice(1, -1)}"`
}

export type TextSegment = { text: string } | { path: string }

/** Splits user text into plain runs and file `@` mentions (absolute or workspace-relative). */
export function splitMentions(text: string): TextSegment[] {
  const out: TextSegment[] = []
  const re =
    /(^|[^A-Za-z0-9._%+-])@(?:"((?:[^"\\]|\\.)+)"|((?:\/|[A-Za-z]:[\\/])\S*)|((?!codex-app:)(?!\.\.(?:[\\/]|$))(?:[A-Za-z0-9_.-]+[\\/][A-Za-z0-9_./\\-]*[A-Za-z0-9_-]|[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,16})(?=$|[\s,;:!?)，。；：！？）】」』、\u4e00-\u9fff]|\.(?=\s|$))))/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index + m[1]!.length
    let path = m[3] ?? m[4]
    if (m[2] !== undefined) {
      try {
        path = JSON.parse(`"${m[2]}"`) as string
      } catch {
        path = m[2]
      }
      if (
        !path ||
        path.startsWith('codex-app:') ||
        (!/^(\/|[A-Za-z]:[\\/])/.test(path) &&
          (path.split(/[\\/]/).includes('..') || !(/[\\/]/.test(path) || /\.[A-Za-z0-9]{1,16}$/.test(path))))
      ) {
        continue
      }
    } else if (m[4] !== undefined) {
      if (!path || path.split(/[\\/]/).some(seg => seg === '..' || seg === '')) continue
    } else if (!path || !/^(\/|[A-Za-z]:[\\/])/.test(path)) {
      continue
    }
    if (start > last) out.push({ text: text.slice(last, start) })
    out.push({ path })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}

export type SessionFile = { path: string; source: 'mentioned' | 'upload' | 'read' | 'edited' | 'written' }

const TOOL_SOURCE: Record<string, SessionFile['source']> = {
  Read: 'read',
  Edit: 'edited',
  MultiEdit: 'edited',
  NotebookEdit: 'edited',
  Write: 'written',
}
const RANK: Record<SessionFile['source'], number> = { mentioned: 0, read: 1, upload: 2, edited: 3, written: 4 }

/** Canonical comparison key for deduplicating and matching paths across `/` and `\` (and Windows drive casing). */
export function canonicalFileKey(path: string): string {
  const norm = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[A-Za-z]:\//.test(norm) ? norm.toLowerCase() : norm
}

/** Joins a relative file path onto `cwd`, preserving Windows `\` separators when `cwd` is a Windows drive path. */
export function joinWorkspacePath(path: string, cwd: string | undefined): string {
  if (!cwd || /^(\/|[A-Za-z]:[\\/])/.test(path)) return path
  const base = cwd.replace(/[\\/]+$/, '')
  const rel = path.replace(/^(?:\.[\\/])+/, '')
  if (!base) return rel
  if (/^[A-Za-z]:[\\/]/.test(cwd)) {
    return `${base}\\${rel.replace(/\//g, '\\')}`
  }
  return `${base}/${rel.replace(/\\/g, '/')}`
}

function resolveSessionPath(path: string, cwd: string | undefined): string {
  return joinWorkspacePath(path, cwd)
}

const MIME_PREFIX = /^(?:text|image|video|audio|application|font|multipart|model|message)\//i
const KNOWN_BARE_NAMES = new Set(['Dockerfile', 'Makefile', 'Procfile', 'Vagrantfile', 'Gemfile', 'Rakefile', 'LICENSE', 'README'])

function stripLineRef(raw: string): string {
  const hash = /^(.*?)#L\d+(?:-L?\d+)?$/i.exec(raw)
  if (hash) return hash[1]!
  const colon = /^(.*?):\d+(?:-\d+)?(?::\d+)?$/.exec(raw)
  if (colon && !/^[A-Za-z]$/.test(colon[1]!)) return colon[1]!
  return raw
}

/**
 * Extracts local file references mentioned in assistant Markdown replies (excluding fenced code blocks):
 * `[label](file:///...)`, `[label](src/foo.ts#L10)`, and inline-code paths `` `src/foo/bar.ts` ``.
 */
export function extractMarkdownFiles(text: string): string[] {
  if (!text) return []
  // Strip fenced code blocks (```...``` or ~~~...~~~) so illustrative snippets don't pollute the Files tab.
  const stripped = text.replace(/^(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^(?:`{3,}|~{3,})[ \t]*$/gm, '')
  const found = new Set<string>()
  const addCandidate = (raw: string, allowBareExt: boolean) => {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || /\s/.test(trimmed)) return
    if (/^file:\/\//i.test(trimmed)) {
      try {
        const parsed = new URL(trimmed)
        if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return
        let path = decodeURIComponent(parsed.pathname)
        if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1)
        if (path && !path.split(/[\\/]/).includes('..')) found.add(path)
      } catch {
        // Ignore malformed file URLs.
      }
      return
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) || MIME_PREFIX.test(trimmed)) return
    const target = stripLineRef(trimmed)
    if (
      !target ||
      /[\\/]$/.test(target) ||
      target.startsWith('/api/') ||
      target.split(/[\\/]/).includes('..') ||
      /^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(target) ||
      /^[a-zA-Z]:(?![\\/])/.test(target)
    ) {
      return
    }
    const isAbs = /^\/[^/]+\/[^/]+/.test(target) || /^[A-Za-z]:[\\/][^\\/]/.test(target)
    const isRelPath =
      !target.startsWith('/') &&
      !target.startsWith('\\') &&
      /^[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+$/.test(target)
    const base = target.split(/[\\/]/).at(-1) ?? ''
    const validName = /\.[A-Za-z0-9]{1,12}$/.test(base) || KNOWN_BARE_NAMES.has(base)
    if ((isAbs || isRelPath) && validName) {
      found.add(target)
    } else if (allowBareExt && /^[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,12}$/.test(target) && !target.startsWith('.')) {
      found.add(target)
    }
  }

  for (const m of stripped.matchAll(/\[[^\]\n]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    addCandidate(m[1]!, true)
  }
  for (const m of stripped.matchAll(/`([^`\n]{3,260})`/g)) {
    const code = m[1]!.trim()
    if (/[\s$*?<>|'"()[\]{}=;,!]/.test(code) || code.startsWith('-')) continue
    addCandidate(code, false)
  }
  return [...found]
}

/**
 * Returns the workspace-relative POSIX path when `filePath` is strictly inside `cwd`,
 * or undefined when `filePath` is outside `cwd` or `cwd` is unavailable.
 */
export function workspaceRelativePath(filePath: string, cwd: string | undefined): string | undefined {
  if (!filePath || !cwd) return undefined
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const root = norm(cwd)
  const target = norm(filePath)
  if (!root) return undefined
  if (!/^(\/|[A-Za-z]:\/)/.test(target)) {
    const clean = target.replace(/^\.\/+/, '')
    return clean && !clean.split('/').includes('..') ? clean : undefined
  }
  const win = /^[A-Za-z]:\//.test(root)
  const rCmp = win ? root.toLowerCase() : root
  const tCmp = win ? target.toLowerCase() : target
  if (!tCmp.startsWith(`${rCmp}/`)) return undefined
  const rel = target.slice(root.length + 1)
  return rel && !rel.split('/').includes('..') ? rel : undefined
}

/** Ancestor directory paths for a workspace-relative file path (`a/b/c.ts` → `['a', 'a/b']`). */
export function ancestorDirs(relPath: string): string[] {
  const parts = relPath.split('/').filter(Boolean)
  const out: string[] = []
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'))
  return out
}

/**
 * Files a chat touched or mentioned, newest first: uploads and @-mentions in user messages,
 * file links/paths in assistant replies, and file tools in the transcript. A file keeps its strongest action.
 */
const userMentionsCache = new WeakMap<Extract<Item, { kind: 'user' }>, SessionFile[]>()
const assistantMentionsCache = new WeakMap<object, { text: string; files: string[] }>()
const settledToolPathCache = new WeakMap<object, string | null>()

export function sessionFiles(items: Item[], cwd?: string): SessionFile[] {
  const found = new Map<string, SessionFile>()
  const add = (path: string, source: SessionFile['source']) => {
    const resolved = resolveSessionPath(path, cwd)
    const key = canonicalFileKey(resolved)
    const prev = found.get(key)
    found.delete(key)
    if (prev && RANK[prev.source] > RANK[source]) {
      found.set(key, prev)
    } else {
      found.set(key, { path: prev && RANK[prev.source] === RANK[source] ? prev.path : resolved, source })
    }
  }
  for (const item of items) {
    if (item.kind === 'user') {
      let mentions = userMentionsCache.get(item)
      if (!mentions) {
        mentions = []
        for (const seg of splitMentions(item.text)) {
          if ('path' in seg) {
            mentions.push({
              path: seg.path,
              source: /[\\/]web[\\/]uploads[\\/]/.test(seg.path) ? 'upload' : 'read',
            })
          }
        }
        userMentionsCache.set(item, mentions)
      }
      for (const m of mentions) add(m.path, m.source)
    }
    if (item.kind !== 'assistant') continue
    for (const block of item.blocks) {
      if (block?.kind === 'text' && block.text) {
        let cached = assistantMentionsCache.get(block)
        if (!cached || cached.text !== block.text) {
          cached = { text: block.text, files: extractMarkdownFiles(block.text) }
          assistantMentionsCache.set(block, cached)
        }
        for (const p of cached.files) add(p, 'mentioned')
        continue
      }
      const source = block?.kind === 'tool' ? TOOL_SOURCE[block.name] : undefined
      if (!source || block?.kind !== 'tool') continue
      // An edit awaiting approval, denied or failed has not changed the file.
      if (source !== 'read' && (block.result === undefined || block.isError)) continue
      const settled = block.result !== undefined
      if (settled && settledToolPathCache.has(block)) {
        const cached = settledToolPathCache.get(block)
        if (cached) add(cached, source)
        continue
      }
      try {
        const input = JSON.parse(block.input) as { file_path?: unknown; notebook_path?: unknown }
        const path = input.file_path ?? input.notebook_path
        const valid = typeof path === 'string' && path ? path : null
        if (settled) settledToolPathCache.set(block, valid)
        if (valid) add(valid, source)
      } catch {
        // Input still streaming.
        if (settled) settledToolPathCache.set(block, null)
      }
    }
  }
  return [...found.values()].reverse()
}

/** Where the previewed file sits among the chat's files; undefined when there is nothing to step to. */
export function fileNeighbors(
  files: SessionFile[],
  path: string,
): { index: number; total: number; prev?: string; next?: string } | undefined {
  const key = canonicalFileKey(path)
  const index = files.findIndex(f => canonicalFileKey(f.path) === key)
  if (index === -1 || files.length < 2) return undefined
  return { index, total: files.length, prev: files[index - 1]?.path, next: files[index + 1]?.path }
}

/** `/home/me/papers` → `~/papers`, like the prototype; other paths as they are. */
export function homeRelative(path: string, home: string | undefined): string {
  if (!home || home === '/') return path
  const root = home.replace(/[\\/]+$/, '')
  if (path === root) return '~'
  return path.startsWith(`${root}/`) || path.startsWith(`${root}\\`) ? `~${path.slice(root.length)}` : path
}

let knownHome: string | undefined

/** Set once from `/api/info`; `tilde` then abbreviates paths everywhere. */
export function setHome(home: string | undefined): void {
  knownHome = home
}

export const tilde = (path: string): string => homeRelative(path, knownHome)
