import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { open, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import {
  createSSHSession,
  type SSHSession,
  type SSHSessionOptions,
  type SSHSessionProgress,
} from '../ssh/createSSHSession.js'
import type { StoredSessionSSH } from './projectsDb.js'
import { SESSION_ID } from './history.js'

export type CreateSSHSessionFn = (
  options: SSHSessionOptions,
  progress?: SSHSessionProgress,
) => Promise<SSHSession>

const STRIPPED_FLAGS_WITH_VALUE = new Set([
  '--managed-settings',
  '--setting-sources',
  '--settings',
  '--add-dir',
  '--plugin-dir',
  '--plugin-dir-no-mcp',
])

export function sanitizeSSHExtraArgs(args: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    const eq = arg.indexOf('=')
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    if (STRIPPED_FLAGS_WITH_VALUE.has(flag)) {
      if (eq === -1) i++
      continue
    }
    out.push(arg)
  }
  return out
}

function unwrapSSHErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const cause = err.cause
  if (cause instanceof Error && cause.message && !err.message.includes(cause.message)) {
    return `${err.message}: ${cause.message}`
  }
  return err.message
}

export type SSHReadyInfo = {
  remoteCwd: string
  sshRemoteToken?: string
  target: string
}

export function spawnSSHSessionBridge(options: {
  sshHost: string
  sshConfigPath?: string
  sessionId: string
  cwd?: string
  localVersion: string
  permissionMode?: string
  model?: string
  effort?: string
  autoCompactWindow?: number | 'auto'
  resume?: boolean
  channels?: string[]
  systemPrompt?: string
  appendSystemPrompt?: string
  includePartialMessages?: boolean
  includeHookEvents?: boolean
  fileCheckpointing?: boolean
  emitSessionState?: boolean
  mcpAppsHost?: boolean
  desktop?: boolean
  sessionArgs?: string[]
  extraEnv?: Record<string, string>
  createSessionFn?: CreateSSHSessionFn
  onReady?: (info: SSHReadyInfo) => void
}): ChildProcess {
  const emitter = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()

  let remoteProc: ChildProcess | undefined
  let killed = false
  let closed = false
  let exitCode: number | null = null
  let signalCode: NodeJS.Signals | null = null
  const bufferedStdin: Buffer[] = []

  const onStdinData = (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    if (remoteProc?.stdin && !remoteProc.stdin.destroyed) {
      remoteProc.stdin.write(buf)
    } else if (!closed) {
      bufferedStdin.push(buf)
    }
  }
  stdin.on('data', onStdinData)

  if (options.autoCompactWindow) {
    bufferedStdin.push(
      Buffer.from(
        JSON.stringify({
          type: 'control_request',
          request_id: 'server-context-window',
          request: {
            subtype: 'apply_flag_settings',
            settings: { autoCompactWindow: options.autoCompactWindow },
          },
        }) + '\n',
      ),
    )
  }

  const emitStatus = (text: string) => {
    if (closed) return
    stdout.write(
      JSON.stringify({
        type: 'system',
        subtype: 'ui_status',
        plugin: 'claude-ssh',
        text,
      }) + '\n',
    )
  }

  const finishClose = (code: number | null, signal: NodeJS.Signals | null) => {
    if (closed) return
    closed = true
    exitCode = code
    signalCode = signal
    stdin.off('data', onStdinData)
    stdout.end()
    stderr.end()
    // Allow readable consumers (`readline.createInterface`) to flush queued lines before 'close'.
    setImmediate(() => {
      emitter.emit('close', code, signal)
      emitter.emit('exit', code, signal)
    })
  }

  const bridge = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    stdio: [stdin, stdout, stderr, null, null] as ChildProcess['stdio'],
    kill(signal: NodeJS.Signals | number = 'SIGTERM'): boolean {
      killed = true
      const sig: NodeJS.Signals = typeof signal === 'string' ? signal : 'SIGTERM'
      if (remoteProc) {
        return remoteProc.kill(sig)
      }
      finishClose(null, sig)
      return true
    },
  })
  Object.defineProperties(bridge, {
    killed: { get: () => killed, enumerable: true },
    exitCode: { get: () => exitCode, enumerable: true },
    signalCode: { get: () => signalCode, enumerable: true },
    pid: { get: () => remoteProc?.pid, enumerable: true },
  })
  const typedBridge = bridge as unknown as ChildProcess

  const extraCliArgs = [
    options.resume ? '--resume' : '--session-id',
    options.sessionId,
    ...(options.effort ? ['--effort', options.effort] : []),
    ...(options.channels?.length ? ['--channels', ...options.channels] : []),
    ...(options.systemPrompt ? ['--system-prompt', options.systemPrompt] : []),
    ...(options.appendSystemPrompt ? ['--append-system-prompt', options.appendSystemPrompt] : []),
    ...(options.includePartialMessages ? ['--include-partial-messages'] : []),
    ...(options.includeHookEvents ? ['--include-hook-events'] : []),
    ...sanitizeSSHExtraArgs(options.sessionArgs ?? []),
  ]

  const extraEnv: Record<string, string> = {
    ...options.extraEnv,
    ...(options.desktop ? { CLAUDE_CODE_DESKTOP: '1' } : {}),
    ...(options.fileCheckpointing ? { CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1' } : {}),
    ...(options.emitSessionState ? { CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' } : {}),
    ...(options.mcpAppsHost ? { CLAUDE_CODE_MCP_APPS_HOST: '1' } : {}),
  }

  const createFn = options.createSessionFn ?? createSSHSession
  emitStatus(`Connecting to ${options.sshHost}…`)

  void createFn(
    {
      host: options.sshHost,
      ...(options.sshConfigPath ? { sshConfigPath: options.sshConfigPath } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
      localVersion: options.localVersion,
      permissionMode: options.permissionMode,
      model: options.model,
      extraCliArgs,
      extraEnv,
    },
    {
      onProgress: message => emitStatus(message),
    },
  ).then(
    sshSession => {
      if (killed || closed) {
        sshSession.proc.kill('SIGTERM')
        sshSession.proxy.stop()
        return
      }
      emitStatus('')
      remoteProc = sshSession.proc
      options.onReady?.({
        remoteCwd: sshSession.remoteCwd,
        sshRemoteToken: sshSession.sshRemoteToken,
        target: sshSession.target,
      })

      sshSession.proc.stdout?.on('data', (chunk: Buffer | string) => {
        if (!closed) stdout.write(chunk)
      })
      sshSession.proc.stderr?.on('data', (chunk: Buffer | string) => {
        if (!closed) stderr.write(chunk)
      })
      sshSession.proc.stdin?.on('error', () => {})

      while (bufferedStdin.length > 0) {
        const next = bufferedStdin.shift()!
        if (sshSession.proc.stdin && !sshSession.proc.stdin.destroyed) {
          sshSession.proc.stdin.write(next)
        }
      }
      stdin.once('end', () => {
        sshSession.proc.stdin?.end()
      })

      sshSession.proc.once('error', err => {
        if (!closed) stderr.write(`${err.message}\n`)
        finishClose(1, null)
      })
      sshSession.proc.once('close', (code, signal) => {
        finishClose(code, signal)
      })
    },
    (err: unknown) => {
      if (killed || closed) return
      const detail = unwrapSSHErrorMessage(err)
      emitStatus('')
      stdout.write(
        JSON.stringify({
          type: 'assistant',
          error: 'unknown',
          isApiErrorMessage: true,
          parent_tool_use_id: null,
          message: {
            id: `ssh-connect-error-${Date.now()}`,
            model: '<synthetic>',
            content: [{ type: 'text', text: detail }],
          },
        }) + '\n',
      )
      stderr.write(`${detail}\n`)
      finishClose(1, null)
    },
  )

  return typedBridge
}

export function sshTranscriptsDir(configDir: string): string {
  return join(configDir, 'web', 'ssh-transcripts')
}

export function sshTranscriptFile(configDir: string, sessionId: string): string {
  return join(sshTranscriptsDir(configDir), `${sessionId}.jsonl`)
}

export function recordSSHMirrorLine(
  configDir: string,
  sessionId: string,
  line: string,
  from: 'child' | 'client',
  seenUserUuids: Set<string>,
): void {
  if (!SESSION_ID.test(sessionId)) return
  if (line.includes('"server-ssh-')) return
  if (from === 'child' && line.startsWith('{"type":"stream_event"')) return
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(line) as Record<string, unknown>
  } catch {
    return
  }
  const type = msg.type
  let entry: Record<string, unknown> | undefined

  if (from === 'client') {
    if (type !== 'user') return
    const uuid = typeof msg.uuid === 'string' && msg.uuid ? msg.uuid : undefined
    if (uuid) seenUserUuids.add(uuid)
    entry = {
      ...msg,
      isReplay: true,
      parent_tool_use_id: null,
      timestamp: typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString(),
    }
  } else {
    if (type === 'user') {
      if (msg.parent_tool_use_id !== null && msg.parent_tool_use_id !== undefined) return
      const uuid = typeof msg.uuid === 'string' && msg.uuid ? msg.uuid : undefined
      if (msg.isReplay === true && uuid && seenUserUuids.has(uuid)) return
      if (msg.isReplay === true && uuid) seenUserUuids.add(uuid)
      entry = msg
    } else if (type === 'assistant') {
      if (msg.parent_tool_use_id !== null && msg.parent_tool_use_id !== undefined) return
      entry = msg
    } else if (type === 'system') {
      if (
        msg.subtype === 'compact_boundary' ||
        msg.subtype === 'local_command' ||
        msg.subtype === 'hook_notice' ||
        msg.subtype === 'hook_response' ||
        msg.subtype === 'goal_state_changed' ||
        msg.subtype === 'task_started' ||
        msg.subtype === 'task_notification' ||
        msg.subtype === 'task_updated' ||
        msg.subtype === 'scheduled_task_fire'
      ) {
        entry = msg
      }
    } else if (type === 'result') {
      entry = {
        type: 'result',
        ...(typeof msg.subtype === 'string' && { subtype: msg.subtype }),
        ...(msg.usage !== undefined && { usage: msg.usage }),
        ...(typeof msg.total_cost_usd === 'number' && { total_cost_usd: msg.total_cost_usd }),
      }
    }
  }

  if (!entry) return
  try {
    const dir = sshTranscriptsDir(configDir)
    mkdirSync(dir, { recursive: true })
    appendFileSync(sshTranscriptFile(configDir, sessionId), JSON.stringify(entry) + '\n', 'utf8')
  } catch {
    // Best-effort local mirror; remote host still holds the canonical session transcript.
  }
}

function extractPromptText(msg: Record<string, unknown>): string | undefined {
  const inner = msg.message as { content?: unknown } | undefined
  const content = inner?.content
  if (typeof content === 'string') {
    const trimmed = content.trim()
    return trimmed && !trimmed.startsWith('<') ? trimmed : undefined
  }
  if (!Array.isArray(content)) return undefined
  const parts = (content as { type?: unknown; text?: unknown }[])
    .filter(b => b.type === 'text' && typeof b.text === 'string' && !b.text.startsWith('<'))
    .map(b => (b.text as string).trim())
    .filter(Boolean)
  return parts.length ? parts.join(' ') : undefined
}

function computeMirrorRewindPoints(messages: Record<string, unknown>[]): string[] {
  let afterCompact = 0
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!
    if (m.type === 'system' && m.subtype === 'compact_boundary') afterCompact = i + 1
  }
  const uuids: string[] = []
  for (let i = afterCompact; i < messages.length; i++) {
    const m = messages[i]!
    if (m.type !== 'user' || m.isMeta === true || m.isCompactSummary === true) continue
    if (typeof m.uuid !== 'string' || !m.uuid) continue
    if (extractPromptText(m)) uuids.push(m.uuid)
  }
  return uuids
}

export async function readSSHMirrorTranscript(
  configDir: string,
  sessionId: string,
  before: number | undefined,
  limit: number,
  meta?: { sshHost: string; remoteCwd: string | null; title?: string | null },
): Promise<
  | {
      messages: Record<string, unknown>[]
      start: number
      total: number
      cwd?: string
      ssh_host?: string
      title?: string
      rewindPoints?: string[]
    }
  | undefined
> {
  const filePath = sshTranscriptFile(configDir, sessionId)
  const raw = await readFile(filePath, 'utf8').catch(() => undefined)
  if (raw === undefined && !meta) return undefined
  const all: Record<string, unknown>[] = []
  let firstPrompt: string | undefined
  if (raw) {
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>
        all.push(parsed)
        if (!firstPrompt && parsed.type === 'user' && parsed.isReplay === true) {
          firstPrompt = extractPromptText(parsed)
        }
      } catch {
        // Ignore partial trailing line.
      }
    }
  }
  const end = Math.min(before ?? all.length, all.length)
  const start = Math.max(0, end - limit)
  const rewindPoints = before === undefined ? computeMirrorRewindPoints(all) : undefined
  return {
    messages: all.slice(start, end),
    start,
    total: all.length,
    ...(meta?.remoteCwd ? { cwd: meta.remoteCwd } : {}),
    ...(meta?.sshHost ? { ssh_host: meta.sshHost } : {}),
    title: meta?.title || firstPrompt?.slice(0, 80),
    ...(rewindPoints && rewindPoints.length > 0 ? { rewindPoints } : {}),
  }
}

export async function truncateSSHMirrorFromMessage(
  configDir: string,
  sessionId: string,
  targetMessageUuid: string,
): Promise<boolean> {
  if (!SESSION_ID.test(sessionId) || !targetMessageUuid) return false
  const filePath = sshTranscriptFile(configDir, sessionId)
  const raw = await readFile(filePath, 'utf8').catch(() => undefined)
  if (!raw) return false
  const lines = raw.split('\n').filter(line => line.trim())
  const cutIdx = lines.findIndex(line => {
    try {
      const parsed = JSON.parse(line) as { uuid?: unknown }
      return parsed.uuid === targetMessageUuid
    } catch {
      return false
    }
  })
  if (cutIdx < 0) return false
  try {
    mkdirSync(sshTranscriptsDir(configDir), { recursive: true })
    const kept = lines.slice(0, cutIdx)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(filePath, kept.length > 0 ? kept.join('\n') + '\n' : '', 'utf8')
    return true
  } catch {
    return false
  }
}

export async function writeSSHMirrorMessages(
  configDir: string,
  sessionId: string,
  messages: readonly Record<string, unknown>[],
): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return
  const dir = sshTranscriptsDir(configDir)
  mkdirSync(dir, { recursive: true })
  const { writeFileSync } = await import('node:fs')
  writeFileSync(
    sshTranscriptFile(configDir, sessionId),
    messages.length > 0 ? messages.map(m => JSON.stringify(m)).join('\n') + '\n' : '',
    'utf8',
  )
}

function sshAgentCacheDir(configDir: string, sessionId: string): string {
  return join(sshTranscriptsDir(configDir), `${sessionId}.agents`)
}

export async function writeSSHAgentTranscriptCache(
  configDir: string,
  sessionId: string,
  agentId: string,
  messages: readonly Record<string, unknown>[],
): Promise<void> {
  if (!SESSION_ID.test(sessionId) || !/^[\w-]{1,128}$/.test(agentId)) return
  try {
    const dir = sshAgentCacheDir(configDir, sessionId)
    mkdirSync(dir, { recursive: true })
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, `${agentId}.json`), JSON.stringify({ messages }), 'utf8')
  } catch {
    // Best-effort offline cache.
  }
}

export async function readSSHAgentTranscriptCache(
  configDir: string,
  sessionId: string,
  agentId: string,
): Promise<Record<string, unknown>[] | undefined> {
  if (!SESSION_ID.test(sessionId) || !/^[\w-]{1,128}$/.test(agentId)) return undefined
  const raw = await readFile(join(sshAgentCacheDir(configDir, sessionId), `${agentId}.json`), 'utf8').catch(() => undefined)
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as { messages?: unknown }
    return Array.isArray(parsed.messages) ? (parsed.messages as Record<string, unknown>[]) : undefined
  } catch {
    return undefined
  }
}

export async function writeSSHAgentIssuersCache(
  configDir: string,
  sessionId: string,
  issuers: Record<string, string>,
): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return
  try {
    const dir = sshAgentCacheDir(configDir, sessionId)
    mkdirSync(dir, { recursive: true })
    const existing = (await readSSHAgentIssuersCache(configDir, sessionId)) ?? {}
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, '_issuers.json'), JSON.stringify({ ...existing, ...issuers }), 'utf8')
  } catch {
    // Best-effort offline cache.
  }
}

export async function readSSHAgentIssuersCache(
  configDir: string,
  sessionId: string,
): Promise<Record<string, string> | undefined> {
  if (!SESSION_ID.test(sessionId)) return undefined
  const raw = await readFile(join(sshAgentCacheDir(configDir, sessionId), '_issuers.json'), 'utf8').catch(() => undefined)
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : undefined
  } catch {
    return undefined
  }
}

export async function readSSHMirrorSnippet(
  configDir: string,
  sessionId: string,
): Promise<string | undefined> {
  const filePath = sshTranscriptFile(configDir, sessionId)
  const raw = await readFile(filePath, 'utf8').catch(() => undefined)
  if (raw === undefined) return undefined
  for (const line of raw.split('\n')) {
    if (!line.includes('"type":"assistant"')) continue
    try {
      const parsed = JSON.parse(line) as {
        message?: { model?: string; content?: { type?: string; text?: string }[] }
      }
      if (parsed.message?.model === '<synthetic>') continue
      const text = (parsed.message?.content ?? [])
        .filter(b => b.type === 'text' && typeof b.text === 'string')
        .map(b => b.text!.trim())
        .filter(Boolean)
        .join(' ')
      if (text) return text.slice(0, 160)
    } catch {
      continue
    }
  }
  return ''
}

const MIRROR_TAIL_CHUNK_BYTES = 64 * 1024
const MIRROR_TAIL_MAX_BYTES = 256 * 1024

export async function readSSHMirrorMtime(
  configDir: string,
  sessionId: string,
  stored: StoredSessionSSH,
): Promise<number> {
  const filePath = sshTranscriptFile(configDir, sessionId)
  const st = await stat(filePath).catch(() => undefined)
  return st ? Math.max(st.mtimeMs, stored.updatedAt) : stored.updatedAt
}

async function readSSHMirrorLastPrompt(
  filePath: string,
  fileSize: number,
): Promise<string | undefined> {
  if (fileSize <= 0) return undefined
  let fh: Awaited<ReturnType<typeof open>> | undefined
  try {
    fh = await open(filePath, 'r')
    let pos = fileSize
    let totalRead = 0
    let carry: Buffer = Buffer.alloc(0)
    while (pos > 0 && totalRead < MIRROR_TAIL_MAX_BYTES) {
      const remainingBudget = MIRROR_TAIL_MAX_BYTES - totalRead
      const len = Math.min(MIRROR_TAIL_CHUNK_BYTES, pos, remainingBudget)
      pos -= len
      totalRead += len
      const buf = Buffer.allocUnsafe(len)
      const { bytesRead } = await fh.read(buf, 0, len, pos)
      if (bytesRead <= 0) break
      const slice = buf.subarray(0, bytesRead)
      const combined = carry.length > 0 ? Buffer.concat([slice, carry]) : slice
      let completeBytes: Buffer
      if (pos > 0) {
        const nl = combined.indexOf(0x0a)
        if (nl === -1) {
          // Entire combined buffer is part of a single line still extending earlier.
          carry = combined
          continue
        }
        // Keep the leading partial line as raw bytes so multi-byte UTF-8 sequences
        // straddling the chunk boundary are never decoded separately.
        carry = combined.subarray(0, nl)
        completeBytes = combined.subarray(nl + 1)
      } else {
        carry = Buffer.alloc(0)
        completeBytes = combined
      }
      const lines = completeBytes.toString('utf8').split('\n')
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!
        if (!line.includes('"type":"user"')) continue
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>
          if (parsed.isReplay === true) {
            const text = extractPromptText(parsed)
            if (text) return text.slice(0, 100)
          }
        } catch {
          continue
        }
      }
    }
    return undefined
  } catch {
    return undefined
  } finally {
    await fh?.close().catch(() => {})
  }
}

export async function readSSHMirrorSummary(
  configDir: string,
  sessionId: string,
  stored: StoredSessionSSH,
): Promise<{
  lastModified: number
  lastPrompt?: string
}> {
  const filePath = sshTranscriptFile(configDir, sessionId)
  const st = await stat(filePath).catch(() => undefined)
  const lastPrompt = st ? await readSSHMirrorLastPrompt(filePath, st.size) : undefined
  return {
    lastModified: st ? Math.max(st.mtimeMs, stored.updatedAt) : stored.updatedAt,
    ...(lastPrompt && { lastPrompt }),
  }
}

export async function deleteSSHMirrorTranscript(
  configDir: string,
  sessionId: string,
): Promise<boolean> {
  if (!SESSION_ID.test(sessionId)) return false
  const filePath = sshTranscriptFile(configDir, sessionId)
  const existed = existsSync(filePath)
  await rm(filePath, { force: true }).catch(() => {})
  return existed
}
