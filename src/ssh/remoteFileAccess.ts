import { lstat, mkdir, open, opendir, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path'
import type {
  SDKControlSSHListTreeRequest,
  SDKControlSSHListTreeResponse,
  SDKControlSSHReadFileRequest,
  SDKControlSSHReadFileResponse,
  SDKControlSSHUploadFileRequest,
  SDKControlSSHUploadFileResponse,
  SSHWorkspaceTreeEntry,
} from '../entrypoints/sdk/controlTypes.js'
import type { ToolPermissionContext } from '../Tool.js'
import type { Message } from '../types/message.js'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import {
  DEFAULT_UPLOAD_LIMITS,
  DENIED_NAME,
  resolveAllowedFile,
  safeUploadName,
  SKIPPED_DIRS,
  type UploadLimits,
} from '../web/files.js'
import { projectTreePath } from '../web/projectTree.js'

export const MAX_REMOTE_READ_BYTES = 1024 * 1024
const TREE_PAGE_SIZE = 200
const TREE_SCAN_LIMIT = 2_000
const SYSTEM_ROOTS =
  process.platform === 'win32'
    ? ['C:\\Windows', 'C:\\ProgramData']
    : process.platform === 'darwin'
      ? ['/System', '/dev', '/private/etc', '/private/var/db']
      : ['/proc', '/sys', '/dev', '/etc', '/boot', '/run']

export type RemoteFileAccessDependencies = {
  cwd?: string
  configDir?: string
  sessionId?: string
  signal?: AbortSignal
  getHistory?: () => readonly Message[]
  getToolPermissionContext?: () => ToolPermissionContext
  uploadLimits?: UploadLimits
}

function within(path: string, root: string): boolean {
  if (process.platform === 'win32') {
    const p = path.replace(/\\/g, '/').toLowerCase()
    const r = root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    return p === r || p.startsWith(`${r}/`)
  }
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
}

function isHiddenTreeEntry(name: string): boolean {
  return (
    name.startsWith('.') ||
    DENIED_NAME.test(name) ||
    SKIPPED_DIRS.has(name.toLowerCase()) ||
    /^(credentials|secrets)$/i.test(name)
  )
}

function isValidTreeEntryName(name: string): boolean {
  return (
    !!name &&
    name !== '.' &&
    name !== '..' &&
    !/[\\/:\p{C}]/u.test(name) &&
    !/[. ]$/u.test(name) &&
    Buffer.byteLength(name) <= 255
  )
}

function isFilesystemRoot(path: string): boolean {
  const normalized = path.replace(/[\\/]+$/, '')
  return !normalized || /^[A-Za-z]:$/.test(normalized)
}

async function real(path: string): Promise<string | undefined> {
  try {
    return await realpath(path)
  } catch {
    return undefined
  }
}

function extractHistoryFiles(messages: readonly Message[] | undefined, cwd: string): string[] {
  if (!messages?.length) return []
  const ran = new Set<string>()
  const rawFiles = new Set<string>()
  for (const m of messages) {
    const content = (m as { message?: { content?: unknown } }).message?.content
    if (!Array.isArray(content)) continue
    for (const block of content as Array<{
      type?: string
      id?: string
      tool_use_id?: string
      is_error?: boolean
      input?: Record<string, unknown>
    }>) {
      if (block.type === 'tool_result' && block.is_error !== true && typeof block.tool_use_id === 'string') {
        ran.add(block.tool_use_id)
      }
    }
  }
  for (const m of messages) {
    if (m.type !== 'assistant') continue
    const content = (m as { message?: { content?: unknown } }).message?.content
    if (!Array.isArray(content)) continue
    for (const block of content as Array<{
      type?: string
      id?: string
      input?: Record<string, unknown>
    }>) {
      if (block.type !== 'tool_use' || !block.input || !block.id || !ran.has(block.id)) continue
      for (const key of ['file_path', 'notebook_path']) {
        const value = block.input[key]
        if (typeof value === 'string' && value) {
          rawFiles.add(isAbsolute(value) ? value : resolve(cwd, value))
        }
      }
    }
  }
  return [...rawFiles]
}

function additionalWorkingDirs(context: ToolPermissionContext | undefined): string[] {
  if (!context?.additionalWorkingDirectories) return []
  const out: string[] = []
  for (const dir of (context.additionalWorkingDirectories as unknown as ReadonlyMap<string, unknown>).keys()) {
    if (typeof dir === 'string' && dir) out.push(dir)
  }
  return out
}

function uploadsDirForSession(configDir: string, sessionId: string | undefined): string | undefined {
  const safeId = sessionId && /^[A-Za-z0-9_-]{1,128}$/.test(sessionId) ? sessionId : undefined
  return safeId ? join(configDir, 'web', 'uploads', safeId) : undefined
}

/**
 * Lists bounded entries for one workspace-relative directory on the remote SSH host.
 * Refuses filesystem/system roots, symlinks escaping the root, dotfiles, credentials, and config dirs.
 */
export async function queryRemoteWorkspaceTree(
  request: SDKControlSSHListTreeRequest,
  deps: RemoteFileAccessDependencies = {},
): Promise<SDKControlSSHListTreeResponse> {
  const parts = projectTreePath(request.dir)
  if (!parts || parts.some(isHiddenTreeEntry)) {
    throw new Error('Invalid workspace directory')
  }
  const cwd = deps.cwd ?? process.cwd()
  const configDir = deps.configDir ?? getClaudeConfigHomeDir()
  const realRoot = await real(cwd)
  if (!realRoot || isFilesystemRoot(realRoot)) {
    throw new Error('Workspace tree unavailable')
  }
  const realConfigDir = await real(configDir)
  const realDefaultWorkspace = realConfigDir ? await real(join(realConfigDir, 'web', 'workspace')) : undefined
  const blocked = (await Promise.all(SYSTEM_ROOTS.map(real))).filter((p): p is string => Boolean(p))
  if (realConfigDir && !(realDefaultWorkspace && within(realRoot, realDefaultWorkspace))) {
    blocked.push(realConfigDir)
  }
  const isDenied = (candidate: string) => blocked.some(parent => within(candidate, parent))
  if (isDenied(realRoot)) {
    throw new Error('Workspace tree unavailable')
  }

  let current = realRoot
  for (const part of parts) {
    deps.signal?.throwIfAborted()
    const next = join(current, part)
    const st = await lstat(next).catch(() => undefined)
    if (!st || st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error('Directory not found')
    }
    const resolvedNext = await real(next)
    if (!resolvedNext || !within(resolvedNext, realRoot) || isDenied(resolvedNext)) {
      throw new Error('Directory not found')
    }
    current = resolvedNext
  }

  const entries: SSHWorkspaceTreeEntry[] = []
  let truncated = false
  let scanned = 0
  const dirHandle = await opendir(current)
  try {
    for await (const dirent of dirHandle) {
      deps.signal?.throwIfAborted()
      if (++scanned > TREE_SCAN_LIMIT) {
        truncated = true
        break
      }
      const name = dirent.name
      if (!isValidTreeEntryName(name) || isHiddenTreeEntry(name)) continue
      const entryPath = join(current, name)
      if (isDenied(entryPath)) continue
      if (dirent.isSymbolicLink()) continue
      const type = dirent.isDirectory() ? 'directory' : dirent.isFile() ? 'file' : undefined
      if (!type) continue
      if (entries.length >= TREE_PAGE_SIZE) {
        truncated = true
        break
      }
      entries.push({ name, type })
    }
  } finally {
    await dirHandle.close().catch(() => {})
  }

  entries.sort((a, b) =>
    a.type === b.type ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.type === 'directory' ? -1 : 1,
  )
  return { entries, truncated }
}

/**
 * Reads a bounded byte range of an allowed workspace/upload/history file on the remote SSH host.
 * Enforces the same credential denylist and containment boundary as `resolveAllowedFile`.
 */
export async function readRemoteFileSlice(
  request: SDKControlSSHReadFileRequest,
  deps: RemoteFileAccessDependencies = {},
): Promise<SDKControlSSHReadFileResponse> {
  const cwd = deps.cwd ?? process.cwd()
  const configDir = deps.configDir ?? getClaudeConfigHomeDir()
  const candidate = isAbsolute(request.path) ? request.path : resolve(cwd, request.path)
  const uploadDir = uploadsDirForSession(configDir, deps.sessionId)
  const roots = [
    cwd,
    ...(uploadDir ? [uploadDir] : []),
    ...additionalWorkingDirs(deps.getToolPermissionContext?.()),
  ]
  const files = extractHistoryFiles(deps.getHistory?.(), cwd)
  const allowed = await resolveAllowedFile(candidate, { roots, files, configDir })
  if (!allowed) {
    throw new Error('File not found')
  }
  const info = await stat(allowed)
  if (!info.isFile()) {
    throw new Error('File not found')
  }
  const size = info.size
  const offset = request.offset ?? 0
  const maxLen =
    request.length === undefined
      ? MAX_REMOTE_READ_BYTES
      : Math.min(request.length, MAX_REMOTE_READ_BYTES)
  if (maxLen === 0 || offset >= size) {
    return {
      size,
      offset,
      data_base64: '',
      eof: offset >= size,
      resolved_path: allowed,
    }
  }
  const toRead = Math.min(maxLen, size - offset)
  const fh = await open(allowed, 'r')
  try {
    const buf = Buffer.allocUnsafe(toRead)
    let totalRead = 0
    while (totalRead < toRead) {
      deps.signal?.throwIfAborted()
      const { bytesRead } = await fh.read(buf, totalRead, toRead - totalRead, offset + totalRead)
      if (bytesRead <= 0) break
      totalRead += bytesRead
    }
    return {
      size,
      offset,
      data_base64: buf.subarray(0, totalRead).toString('base64'),
      eof: offset + totalRead >= size,
      resolved_path: allowed,
    }
  } finally {
    await fh.close().catch(() => {})
  }
}

async function dirBytes(dir: string): Promise<number> {
  const names = await readdir(dir).catch(() => [] as string[])
  const sizes = await Promise.all(names.map(n => stat(join(dir, n)).then(s => s.size, () => 0)))
  return sizes.reduce((a, b) => a + b, 0)
}

async function freeUploadName(dir: string, name: string): Promise<string> {
  const ext = extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let i = 0; ; i++) {
    const candidate = i === 0 ? name : `${stem} (${i})${ext}`
    try {
      await stat(join(dir, candidate))
    } catch {
      return candidate
    }
  }
}

/**
 * Writes an uploaded file chunk into `<configDir>/web/uploads/<sessionId>/` on the remote SSH host
 * so attachments from Desktop/Web are directly readable by remote Claude tools and Preview.
 */
export async function uploadRemoteFileChunk(
  request: SDKControlSSHUploadFileRequest,
  deps: RemoteFileAccessDependencies = {},
): Promise<SDKControlSSHUploadFileResponse> {
  const configDir = deps.configDir ?? getClaudeConfigHomeDir()
  const uploadDir = uploadsDirForSession(configDir, deps.sessionId)
  if (!uploadDir) {
    throw new Error('Invalid session id for remote upload')
  }
  const limits = deps.uploadLimits ?? DEFAULT_UPLOAD_LIMITS
  if (request.total_size > limits.fileBytes) {
    throw new Error('File is larger than the upload limit')
  }
  const chunk = request.chunk_base64 ? Buffer.from(request.chunk_base64, 'base64') : Buffer.alloc(0)
  if (request.offset + chunk.byteLength > request.total_size || request.offset + chunk.byteLength > limits.fileBytes) {
    throw new Error('Upload chunk exceeds declared size')
  }

  await mkdir(uploadDir, { recursive: true })
  const realUploadDir = await real(uploadDir)
  if (!realUploadDir) {
    throw new Error('Remote uploads directory unavailable')
  }

  if (request.offset === 0) {
    if ((await dirBytes(realUploadDir)) + request.total_size > limits.sessionBytes) {
      throw new Error('Uploads for this session exceed the limit')
    }
    const safeName = safeUploadName(request.name)
    if (DENIED_NAME.test(safeName)) {
      throw new Error('Unsupported upload filename')
    }
    const fileName = await freeUploadName(realUploadDir, safeName)
    const filePath = join(realUploadDir, fileName)
    await writeFile(filePath, chunk, { flag: 'wx' })
    return { path: filePath, name: fileName, size: chunk.byteLength }
  }

  const targetRaw = request.upload_path
  if (!targetRaw || !isAbsolute(targetRaw)) {
    throw new Error('Missing upload_path for continuation chunk')
  }
  const realTarget = await real(targetRaw)
  if (!realTarget || !within(realTarget, realUploadDir) || realTarget === realUploadDir) {
    throw new Error('Invalid remote upload target')
  }
  const st = await lstat(realTarget)
  if (st.isSymbolicLink() || !st.isFile() || st.size !== request.offset) {
    throw new Error('Remote upload offset mismatch')
  }
  const fh = await open(realTarget, 'r+')
  try {
    await fh.write(chunk, 0, chunk.byteLength, request.offset)
  } finally {
    await fh.close().catch(() => {})
  }
  return {
    path: realTarget,
    name: basename(realTarget),
    size: request.offset + chunk.byteLength,
  }
}
