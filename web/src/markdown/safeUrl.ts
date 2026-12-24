// Links in model output may only leave the page as http(s) or mailto, and
// images may only come from inline data or this server's file API.

export function safeLinkHref(url: string): string | undefined {
  try {
    const parsed = new URL(url, 'http://invalid.local/')
    if (parsed.origin === 'http://invalid.local') return undefined
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol)
      ? url
      : undefined
  } catch {
    return undefined
  }
}

export function safeImageSrc(url: string): string | undefined {
  if (/^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(url)) {
    return url
  }
  return url.startsWith('/api/files/') && !url.includes('..') ? url : undefined
}

/**
 * A local absolute path in model output (`/tmp/a.png`, `file:///…`, `C:\\…`)
 * becomes a URL on this server's file API for the session at `filesBase`.
 */
export function localFileSrc(url: string, filesBase: string | undefined): string {
  if (!filesBase) return url
  let path: string | undefined
  if (url.startsWith('file://')) {
    try {
      path = decodeURIComponent(new URL(url).pathname)
    } catch {
      return url
    }
  } else if (/^\/(?!\/|api\/)/.test(url) || /^[A-Za-z]:[\\/]/.test(url)) {
    path = url
  }
  return path ? `${filesBase}?path=${encodeURIComponent(path)}` : url
}

export type LocalFileRef = {
  path: string
  line?: number
  endLine?: number
}

const MIME_PREFIX = /^(?:text|image|video|audio|application|font|multipart|model|message)\//i
const KNOWN_BARE_NAMES = new Set(['Dockerfile', 'Makefile', 'Procfile', 'Vagrantfile', 'Gemfile', 'Rakefile', 'LICENSE', 'README'])

function parseLineSuffix(raw: string): { target: string; line?: number; endLine?: number } {
  // Match `#L10-L20`, `#L10-20`, `#L10`, or `:10-20`, `:10`
  const hash = /^(.*?)#L(\d+)(?:-L?(\d+))?$/i.exec(raw)
  if (hash) {
    const line = Number(hash[2])
    const endLine = hash[3] ? Number(hash[3]) : undefined
    return { target: hash[1]!, line: line > 0 ? line : undefined, endLine: endLine && endLine >= line ? endLine : undefined }
  }
  const colon = /^(.*?):(\d+)(?:-(\d+))?(?::\d+)?$/.exec(raw)
  if (colon && !/^[A-Za-z]$/.test(colon[1]!)) {
    const line = Number(colon[2])
    const endLine = colon[3] ? Number(colon[3]) : undefined
    return { target: colon[1]!, line: line > 0 ? line : undefined, endLine: endLine && endLine >= line ? endLine : undefined }
  }
  return { target: raw }
}

function resolveWithCwd(path: string, cwd: string | undefined): string {
  if (!cwd || /^(\/|[A-Za-z]:[\\/])/.test(path)) return path
  const base = cwd.replace(/[\\/]+$/, '')
  const rel = path.replace(/^\.\/+/, '')
  return base ? `${base}/${rel}` : rel
}

function hasTraversal(path: string): boolean {
  return path.split(/[\\/]/).includes('..')
}

/**
 * Resolves local file link targets from Markdown (`file:///path/file.ts#L10-L20`,
 * `/abs/file.ts:42`, `web/src/App.tsx#L5`, `./README.md`) while rejecting URLs and `..` traversal.
 */
export function parseLocalFileHref(rawUrl: string, cwd?: string): LocalFileRef | undefined {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return undefined

  if (/^file:\/\//i.test(trimmed)) {
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      return undefined
    }
    if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return undefined
    let path: string
    try {
      path = decodeURIComponent(parsed.pathname)
    } catch {
      return undefined
    }
    // Windows file:///C:/... URLs start with a leading slash before the drive letter.
    if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1)
    if (!path || hasTraversal(path)) return undefined
    const { line, endLine } = parseLineSuffix(`x${parsed.hash}`)
    return { path, ...(line && { line }), ...(endLine && { endLine }) }
  }

  // Reject any non-file `scheme://` URL (e.g. `https://`, `http://`, `custom://`).
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return undefined

  const { target, line, endLine } = parseLineSuffix(trimmed)
  if (!target || /\s/.test(target) || hasTraversal(target)) return undefined
  // Reject non-drive schemes like `mailto:`, `javascript:`, `data:`, `vbscript:`.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(target) || /^[a-zA-Z]:(?![\\/])/.test(target)) return undefined

  // Absolute local path (Unix `/a/b` or Windows `C:\a\b`)
  if (/^\/(?!\/|api\/)/.test(target) || /^[A-Za-z]:[\\/]/.test(target)) {
    return { path: target, ...(line && { line }), ...(endLine && { endLine }) }
  }

  // Workspace-relative link (`src/foo.ts`, `./README.md`, `package.json`)
  const looksLikeFile =
    /[\\/]/.test(target) ||
    /\.[A-Za-z0-9]{1,16}$/.test(target) ||
    KNOWN_BARE_NAMES.has(target)
  if (!looksLikeFile || MIME_PREFIX.test(target)) return undefined
  return {
    path: resolveWithCwd(target, cwd),
    ...(line && { line }),
    ...(endLine && { endLine }),
  }
}

/**
 * Resolves a workspace file path written inside Markdown inline code (e.g. `` `web/src/App.tsx:42` ``
 * or a session-known bare filename `` `Composer.tsx` ``). Strictly ignores commands, URLs, flags, and MIME types.
 */
export function parseInlineFilePath(
  rawCode: string,
  cwd?: string,
  knownFiles?: ReadonlyMap<string, string>,
): LocalFileRef | undefined {
  const trimmed = rawCode.trim()
  if (
    !trimmed ||
    trimmed.length > 260 ||
    /[\s$*?<>|'"()[\]{}=;,!]/.test(trimmed) ||
    trimmed.startsWith('-') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/api/') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ||
    MIME_PREFIX.test(trimmed)
  ) {
    return undefined
  }
  const { target, line, endLine } = parseLineSuffix(trimmed)
  if (!target || hasTraversal(target) || target.endsWith('/')) return undefined

  // 1. Direct match against files already touched/known in this session (supports bare names like `Composer.tsx`).
  if (knownFiles) {
    const exact = knownFiles.get(target)
    if (exact) return { path: exact, ...(line && { line }), ...(endLine && { endLine }) }
  }

  // 2. Explicit path containing `/` or `\` with a filename extension (or known bare build/doc name).
  const isAbs = /^\/[^/]+\/[^/]+/.test(target) || /^[A-Za-z]:[\\/][^\\/]/.test(target)
  const isRel = !target.startsWith('/') && /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(target)
  if (!isAbs && !isRel) return undefined
  const base = target.split(/[\\/]/).at(-1) ?? ''
  if (!/\.[A-Za-z0-9]{1,12}$/.test(base) && !KNOWN_BARE_NAMES.has(base)) return undefined
  return {
    path: resolveWithCwd(target, cwd),
    ...(line && { line }),
    ...(endLine && { endLine }),
  }
}
