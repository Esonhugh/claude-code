import type { ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import { createInterface } from 'readline'
import type { SpawnSessionOptions } from './backends/dangerousBackend.js'
import type { ServerLogger } from './serverLog.js'
import type { SessionInfo } from './types.js'

export type SessionBackend = {
  spawn: (options: SpawnSessionOptions) => ChildProcess
}

/** The WebSocket side of a session (Bun's ServerWebSocket satisfies this). */
export type SessionSocket = {
  send: (data: string) => unknown
  close: (code?: number, reason?: string) => void
}

type Session = SessionInfo & {
  process: ChildProcess
  socket: SessionSocket | null
  /** stdout lines produced while no client is attached. */
  pending: string[]
  /** Each task's `system/task_*` lines, for a client that attaches later. */
  taskLines?: Map<string, string[]>
  /** Each Mod plugin's standing `system/ui_status` line, for a client that attaches later (replayTasks only). */
  modStatus?: Map<string, string>
  /** Unanswered `can_use_tool` requests by request id, for a client that attaches later. */
  asks: Map<string, string>
  /** The latest `system/init` (permission mode kept current), for a client that attaches later (replayTasks only). */
  init?: string
  /** A turn is running: from `session_state_changed` running until its `result` (replayTasks only). */
  turnRunning?: boolean
  /** The stream events of the reply being streamed, and whether a client was sent each (replayTasks only). */
  streaming?: { line: string; sent: boolean }[]
  /** The main thread's messages of the last few seconds, which the transcript may not have yet (replayTasks only). */
  recent?: { line: string; at: number; prompt?: string }[]
  /** Prompts written behind a running turn that the engine has not echoed yet, by uuid and marked `isQueued` (replayTasks only). */
  waiting?: Map<string, string>
  idleTimer?: ReturnType<typeof setTimeout>
  exited: Promise<void>
  spawnOptions: SpawnSessionOptions
  /** A turn is in progress (set by a written user message, cleared by `session_state_changed` idle). */
  busy: boolean
  /** A turn has started, so the transcript exists for `--resume`. */
  ran?: boolean
  /** Options for a restart waiting on the current turn to end. */
  restartWith?: SpawnSessionOptions
  /** Lines written while the process is being replaced. */
  queued?: string[]
  /** When a channel was last turned on (`--channels` at spawn, or channel_enable). */
  channelSince?: number
  /** channel_enable requests waiting for their response, by request id, with the server they enable. */
  channelRequests?: Map<string, string>
  /**
   * Each channel this process listens on and when it was turned on: `plugin:<name>@<marketplace>`
   * entries of `--channels`, and the `serverName` of each successful channel_enable.
   */
  channelHolds?: Map<string, number>
}

/** A channel a running session listens on (`SessionManager.channelHolds`). */
export type ChannelHold = { sessionId: string; channel: string; since: number }

/** Sees every stream-json line of every session (claude web keeps a project's tasks from them). */
export type SessionObserver = {
  /** A line from the child's stdout (`child`) or written to its stdin by the client (`client`). Returning `true` for `child` consumes the line so it is not relayed to clients. */
  line?: (sessionId: string, line: string, from: 'child' | 'client') => boolean | void
  /** The session's child process is being replaced in place (before spawning the new child). */
  onRespawn?: (sessionId: string) => void
  /** The session's process ended for good (not a restart). */
  exit?: (sessionId: string) => void
}

export type CoordinatorOptions = Pick<
  SpawnSessionOptions,
  'systemPrompt' | 'appendSystemPrompt' | 'env'
>

// Bounds memory for a detached session whose child keeps printing.
const MAX_PENDING_LINES = 1000
const MAX_REPLAYED_TASKS = 200
const KILL_GRACE_MS = 5000
const DESTROY_KILL_GRACE_MS = 35_000

export class SessionManagerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'SessionManagerError'
  }
}

/** WebSocket close reasons are limited to 123 UTF-8 bytes. */
const MAX_CLOSE_REASON_BYTES = 123

/** Why a session process ended, e.g. `<last stderr line> (exit 1)`, for the client's close reason. */
function exitReason(code: number | null, signal: NodeJS.Signals | null, stderr: string | undefined): string {
  const status = signal ?? `exit ${code ?? 'unknown'}`
  if (!stderr) return status
  const suffix = ` (${status})`
  let text = stderr
  if (Buffer.byteLength(text + suffix) > MAX_CLOSE_REASON_BYTES) {
    while (Buffer.byteLength(text + '…' + suffix) > MAX_CLOSE_REASON_BYTES) text = [...text].slice(0, -1).join('')
    text += '…'
  }
  return text + suffix
}

function closed(child: ChildProcess): Promise<void> {
  return new Promise(resolve => {
    child.once('close', () => resolve())
  })
}

function spawnHolds(channels: string[]): Map<string, number> {
  const now = Date.now()
  return new Map(channels.map(channel => [channel, now]))
}

/** Keeps a task's lines in order, with only its latest progress snapshot. */
/** Keeps a `can_use_tool` request until it is answered (`control_response`) or cancelled. */
/** A channel_enable request (from the client) and its success (from the child) turn a channel on. */
function recordChannelLine(session: Session, line: string): void {
  let msg: {
    type?: string
    request_id?: unknown
    request?: { serverName?: unknown }
    response?: { subtype?: unknown; request_id?: unknown }
  }
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.type === 'control_request' && typeof msg.request_id === 'string') {
    const server = typeof msg.request?.serverName === 'string' ? msg.request.serverName : ''
    ;(session.channelRequests ??= new Map()).set(msg.request_id, server)
  } else if (msg.type === 'control_response' && typeof msg.response?.request_id === 'string') {
    const requestId = msg.response.request_id
    const server = session.channelRequests?.get(requestId)
    if (server === undefined) return
    session.channelRequests!.delete(requestId)
    if (msg.response.subtype !== 'success') return
    const now = Date.now()
    session.channelSince = now
    if (server) (session.channelHolds ??= new Map()).set(server, now)
  }
}

function recordAsk(asks: Map<string, string>, line: string): void {
  let msg: { type?: string; request_id?: unknown; request?: { subtype?: unknown }; response?: { request_id?: unknown } }
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.type === 'control_request' && msg.request?.subtype === 'can_use_tool' && typeof msg.request_id === 'string') {
    asks.set(msg.request_id, line)
  } else if (msg.type === 'control_cancel_request' && typeof msg.request_id === 'string') {
    asks.delete(msg.request_id)
  } else if (msg.type === 'control_response' && typeof msg.response?.request_id === 'string') {
    asks.delete(msg.response.request_id)
  }
}

/** The init line to replay: a new init replaces it, a mode change (`system/status`) is folded into it. */
function recordInit(init: string | undefined, line: string): string | undefined {
  const isInit = line.includes('"subtype":"init"')
  if (!isInit && !(init && line.includes('"subtype":"status"') && line.includes('"permissionMode"'))) return init
  let msg: { type?: unknown; subtype?: unknown; permissionMode?: unknown }
  try {
    msg = JSON.parse(line)
  } catch {
    return init
  }
  if (msg.type !== 'system') return init
  if (msg.subtype === 'init') return line
  if (msg.subtype !== 'status' || typeof msg.permissionMode !== 'string' || !init) return init
  try {
    return JSON.stringify({ ...JSON.parse(init), permissionMode: msg.permissionMode })
  } catch {
    return init
  }
}

/**
 * A message reaches the client up to 100 ms before the transcript, which a page reads before
 * it attaches: one that reloads right then is given what came this recently again.
 */
const RECENT_MESSAGE_MS = 5000

const TURN_RUNNING_LINE = JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'running' })

/** The text of a prompt the engine echoed. */
function echoedPrompt(line: string): string | undefined {
  try {
    const content = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return undefined
    return (content as { type?: unknown; text?: unknown }[])
      .flatMap(block => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
      .join('\n')
  } catch {
    return undefined
  }
}

/**
 * Follows the turn and the main reply being streamed, for a client that attaches mid-turn:
 * the reply's stream events from `message_start` to `message_stop`. Each block restarts at its
 * `content_block_start`, so a block the transcript already has is rebuilt, not doubled.
 */
function recordTurn(session: Session, line: string): void {
  if (line.startsWith('{"type":"stream_event"')) {
    if (!line.includes('"parent_tool_use_id":null')) return
    if (line.includes('"type":"message_start"')) session.streaming = []
    session.streaming?.push({ line, sent: false })
    if (line.includes('"type":"message_stop"')) session.streaming = undefined
    return
  }
  if (
    (line.startsWith('{"type":"user"') || line.startsWith('{"type":"assistant"')) &&
    line.includes('"parent_tool_use_id":null')
  ) {
    const now = Date.now()
    const recent = (session.recent ?? []).filter(r => now - r.at < RECENT_MESSAGE_MS)
    const prompt = line.includes('"isReplay":true') ? echoedPrompt(line) : undefined
    // Prompts run as one are each echoed, the last with the text of all: the transcript has that one only.
    while (prompt !== undefined && recent.at(-1)?.prompt !== undefined && `\n${prompt}\n`.includes(`\n${recent.at(-1)!.prompt}\n`)) {
      recent.pop()
    }
    session.recent = [...recent, { line, at: now, ...(prompt !== undefined && { prompt }) }]
    return
  }
  if (line.startsWith('{"type":"result"')) {
    session.turnRunning = false
    session.streaming = undefined
    return
  }
  if (!line.startsWith('{"type":"system","subtype":"session_state_changed"')) return
  if (line.includes('"state":"running"')) session.turnRunning = true
  else if (line.includes('"state":"idle"')) session.turnRunning = false
}

/**
 * Follows the prompts that wait behind a turn, for a client that attaches before they run: one
 * the client `written` joins, and its cancel request or the engine's echo takes it out. Going
 * idle means none is left.
 */
function recordWaiting(waiting: Map<string, string>, line: string, written: boolean): void {
  if (!written && line.startsWith('{"type":"system","subtype":"session_state_changed"')) {
    if (line.includes('"state":"idle"')) waiting.clear()
    return
  }
  const cancel = written && line.includes('"subtype":"cancel_async_message"')
  const prompt = line.includes('"type":"user"') && (written || line.includes('"isReplay":true'))
  if (!cancel && !prompt) return
  let msg: { type?: unknown; uuid?: unknown; request?: { message_uuid?: unknown } }
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (cancel) {
    if (typeof msg.request?.message_uuid === 'string') waiting.delete(msg.request.message_uuid)
  } else if (msg.type === 'user' && typeof msg.uuid === 'string') {
    if (written) waiting.set(msg.uuid, JSON.stringify({ ...msg, isQueued: true }))
    else waiting.delete(msg.uuid)
  }
}

function recordModStatus(modStatus: Map<string, string>, line: string): void {
  if (!line.includes('"subtype":"ui_status"')) return
  let msg: { type?: unknown; subtype?: unknown; plugin?: unknown; text?: unknown }
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.type !== 'system' || msg.subtype !== 'ui_status' || typeof msg.plugin !== 'string') return
  if (typeof msg.text === 'string' && msg.text) modStatus.set(msg.plugin, line)
  else modStatus.delete(msg.plugin)
}

function recordTaskLine(taskLines: Map<string, string[]>, line: string): void {
  if (!line.includes('"subtype":"task_')) return
  let msg: { type?: unknown; subtype?: unknown; task_id?: unknown }
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (
    msg.type !== 'system' ||
    typeof msg.subtype !== 'string' ||
    !msg.subtype.startsWith('task_') ||
    typeof msg.task_id !== 'string'
  ) {
    return
  }
  const lines = taskLines.get(msg.task_id) ?? []
  const kept =
    msg.subtype === 'task_progress'
      ? lines.filter(l => !l.includes('"subtype":"task_progress"'))
      : lines
  taskLines.set(msg.task_id, [...kept, line])
  if (taskLines.size > MAX_REPLAYED_TASKS) {
    taskLines.delete(taskLines.keys().next().value!)
  }
}

/**
 * Owns one child process per session and relays newline-delimited
 * stream-json between it and at most one attached WebSocket.
 */
export class SessionManager {
  private sessions = new Map<string, Session>()
  private idleTimeoutMs: number
  private maxSessions: number
  private logger?: ServerLogger
  private replayTasks: boolean
  private observer?: SessionObserver

  constructor(
    private backend: SessionBackend,
    options: {
      idleTimeoutMs?: number
      maxSessions?: number
      logger?: ServerLogger
      /**
       * Replay each task's `system/task_*` lines to every newly attached
       * client, so a reloaded page can rebuild its task list (claude web).
       */
      replayTasks?: boolean
    } = {},
  ) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? 0
    this.maxSessions = options.maxSessions ?? 0
    this.logger = options.logger
    this.replayTasks = options.replayTasks ?? false
  }

  observe(observer: SessionObserver): void {
    this.observer = observer
  }

  create({
    cwd,
    sshHost,
    sshConfigPath,
    onSSHReady,
    permissionMode,
    model,
    effort,
    autoCompactWindow,
    resume,
    sessionId,
    sessionKey,
    channels,
    settings,
    coordinator,
    onCreated,
  }: {
    cwd: string
    sshHost?: string
    sshConfigPath?: string
    onSSHReady?: SpawnSessionOptions['onSSHReady']
    permissionMode?: string
    model?: string
    effort?: string
    autoCompactWindow?: number | 'auto'
    /** Transcript id to continue; reuses a running session with that id. */
    resume?: string
    /** Id for a new session without a transcript (`--session-id`); reuses a running session with that id. */
    sessionId?: string
    sessionKey?: string
    /** `--channels` entries for the new session's process. */
    channels?: string[]
    /** Its own `--settings` JSON (claude web's session config). */
    settings?: string
    /** Prompt flags and environment of a project's coordinator. */
    coordinator?: CoordinatorOptions
    /** Called with the new manager entry, never when an existing session is reused. */
    onCreated?: (session: SessionInfo) => void
  }): SessionInfo {
    if (resume || sessionId) {
      const running = this.sessions.get((resume ?? sessionId)!)
      if (running) return running
    }
    if (sessionKey) {
      for (const session of this.sessions.values()) {
        if (session.sessionKey === sessionKey) return session
      }
    }
    if (this.maxSessions > 0 && this.sessions.size >= this.maxSessions) {
      throw new SessionManagerError(
        `Maximum number of sessions (${this.maxSessions}) reached`,
        503,
      )
    }

    const id = resume ?? sessionId ?? randomUUID()
    const sshBox: { session?: Session; remoteCwd?: string } = {}
    const handleSSHReady: SpawnSessionOptions['onSSHReady'] = info => {
      if (
        sshBox.session &&
        (sshBox.session.status === 'stopping' ||
          sshBox.session.status === 'stopped' ||
          this.sessions.get(id) !== sshBox.session)
      ) {
        return
      }
      if (info.remoteCwd) {
        if (sshBox.session) sshBox.session.workDir = info.remoteCwd
        else sshBox.remoteCwd = info.remoteCwd
      }
      onSSHReady?.(info)
    }
    const spawnOptions: SpawnSessionOptions = {
      sessionId: id,
      cwd,
      ...(sshHost && { sshHost, ...(sshConfigPath && { sshConfigPath }), onSSHReady: handleSSHReady }),
      permissionMode,
      ...(model && { model }),
      ...(effort && { effort }),
      ...(autoCompactWindow && { autoCompactWindow }),
      ...(resume && { resume: true }),
      ...(channels?.length && { channels }),
      ...(settings && { settings }),
      ...coordinator,
    }
    const child = this.backend.spawn(spawnOptions)
    const session: Session = {
      id,
      status: 'detached',
      createdAt: Date.now(),
      workDir: sshBox.remoteCwd ?? cwd,
      ...(sshHost && { sshHost }),
      process: child,
      sessionKey,
      socket: null,
      pending: [],
      asks: new Map(),
      ...(this.replayTasks && { taskLines: new Map(), modStatus: new Map(), waiting: new Map() }),
      exited: closed(child),
      spawnOptions,
      busy: false,
      ...(channels?.length && { channelSince: Date.now() }),
      ...(channels?.length && { channelHolds: spawnHolds(channels) }),
    }
    sshBox.session = session
    this.sessions.set(id, session)
    this.wire(session, child)

    this.logger?.info(
      `session ${id} created in ${sshHost ? `ssh:${sshHost}:${cwd || '~'}` : cwd}${permissionMode ? ` (permission mode ${permissionMode})` : ''}`,
    )
    this.startIdleTimer(session)
    onCreated?.(session)
    return session
  }

  /**
   * Respawns a session's process with `--resume` and these flags (in place
   * of the ones it started with), keeping the attached socket. Waits for a
   * running turn to end first.
   */
  restart(
    id: string,
    options: Pick<SpawnSessionOptions, 'permissionMode' | 'model' | 'effort' | 'autoCompactWindow'> & {
      /** New prompt flags and environment of a coordinator; unset keeps the ones it has. */
      coordinator?: CoordinatorOptions
      /** New `--channels` and `--settings` (a changed session config); unset keeps the ones it has. */
      config?: Pick<SpawnSessionOptions, 'channels' | 'settings'>
    },
  ): 'restarted' | 'pending' | undefined {
    const session = this.sessions.get(id)
    if (!session || session.status === 'stopping') return undefined
    const { sessionId, cwd, sshHost, sshConfigPath, onSSHReady, systemPrompt, appendSystemPrompt, env } = session.spawnOptions
    const { channels, settings } = options.config ?? session.spawnOptions
    const coordinator = options.coordinator ?? { systemPrompt, appendSystemPrompt, env }
    session.restartWith = {
      sessionId,
      cwd: sshHost ? session.workDir || cwd : cwd,
      ...(sshHost && { sshHost, ...(sshConfigPath && { sshConfigPath }), onSSHReady }),
      ...(channels?.length && { channels }),
      ...(settings && { settings }),
      ...(options.permissionMode && { permissionMode: options.permissionMode }),
      ...(options.model && { model: options.model }),
      ...(options.effort && { effort: options.effort }),
      ...(options.autoCompactWindow && { autoCompactWindow: options.autoCompactWindow }),
      ...(coordinator.systemPrompt && { systemPrompt: coordinator.systemPrompt }),
      ...(coordinator.appendSystemPrompt && { appendSystemPrompt: coordinator.appendSystemPrompt }),
      ...(coordinator.env && { env: coordinator.env }),
      ...((session.spawnOptions.resume || session.ran) && { resume: true }),
    }
    if (session.busy || session.queued) return 'pending'
    void this.respawn(session)
    return 'restarted'
  }

  private async respawn(session: Session): Promise<void> {
    const options = session.restartWith!
    session.restartWith = undefined
    session.queued = []
    this.logger?.info(`session ${session.id} restarting`)
    if (session.process.stdin && !session.process.stdin.destroyed) {
      session.process.stdin.write(
        JSON.stringify({
          type: 'control_request',
          request_id: 'sm-respawn',
          request: { subtype: 'end_session', reason: 'restart' },
        }) + '\n',
      )
    }
    session.process.stdin?.end()
    let exitedEarly = false
    await Promise.race([
      session.exited.then(() => {
        exitedEarly = true
      }),
      new Promise<void>(resolve => setTimeout(resolve, 100).unref?.()),
    ])
    if (!exitedEarly) {
      session.process.kill('SIGTERM')
      const forceKill = setTimeout(() => session.process.kill('SIGKILL'), KILL_GRACE_MS)
      await session.exited
      clearTimeout(forceKill)
    }
    const queued = session.queued
    session.queued = undefined
    if (this.sessions.get(session.id) !== session) return
    if (session.status === 'stopping') {
      this.observer?.exit?.(session.id)
      this.remove(session, 1000, 'session process exited')
      return
    }
    session.init = undefined
    session.streaming = undefined
    session.turnRunning = false
    session.waiting?.clear()
    this.observer?.onRespawn?.(session.id)
    const child = this.backend.spawn(options)
    session.process = child
    session.exited = closed(child)
    session.spawnOptions = options
    session.busy = false
    // Channels turned on in the old process went with it; the new one holds its `--channels`.
    session.channelHolds = options.channels?.length ? spawnHolds(options.channels) : undefined
    // The old process's permission requests die with it: the page takes their dialogs down, the tasks they blocked unblock.
    for (const requestId of session.asks.keys()) {
      const line = JSON.stringify({ type: 'control_cancel_request', request_id: requestId })
      this.observer?.line?.(session.id, line, 'child')
      if (session.socket) session.socket.send(line + '\n')
      else session.pending.push(line)
    }
    session.asks.clear()
    this.wire(session, child)
    this.write(session.id, queued.join('\n'))
    if (session.socket) {
      session.socket.send(JSON.stringify({ type: 'system', subtype: 'session_respawned' }) + '\n')
    }
    if (session.restartWith && !session.busy) void this.respawn(session)
  }

  private wire(session: Session, child: ChildProcess): void {
    const id = session.id
    createInterface({ input: child.stdout! }).on('line', line => {
      if (session.process !== child || session.status === 'stopped') return
      if (!line.trim()) return
      if (line.includes('"request_id":"sm-respawn"')) return
      if (session.taskLines) {
        recordTaskLine(session.taskLines, line)
        if (session.modStatus) recordModStatus(session.modStatus, line)
        session.init = recordInit(session.init, line)
        recordTurn(session, line)
        if (session.waiting?.size) recordWaiting(session.waiting, line, false)
      }
      if (line.includes('"can_use_tool"') || line.includes('"control_cancel_request"')) recordAsk(session.asks, line)
      if (session.channelRequests?.size && line.includes('"type":"control_response"')) recordChannelLine(session, line)
      if (line.includes('"subtype":"session_state_changed"') && session.process === child) {
        this.trackTurn(session, line)
      }
      if (this.observer?.line?.(id, line, 'child') === true) return
      if (session.socket) {
        session.socket.send(line + '\n')
        if (session.streaming?.at(-1)?.line === line) session.streaming.at(-1)!.sent = true
        return
      }
      session.pending.push(line)
      if (session.pending.length > MAX_PENDING_LINES) session.pending.shift()
    })
    let lastStderr: string | undefined
    createInterface({ input: child.stderr! }).on('line', line => {
      this.logger?.warn(`session ${id} stderr: ${line}`)
      if (line.trim()) lastStderr = line.trim()
    })
    // Writes after the child exits fail with EPIPE; exit is handled below.
    child.stdin!.on('error', () => {})
    child.once('error', err => {
      this.logger?.error(`session ${id} failed to start: ${err.message}`)
      if (session.process !== child) return
      this.observer?.exit?.(id)
      this.remove(session, 1011, 'session process failed to start')
    })
    // 'close' (not 'exit') so every stdout line is relayed before the socket
    // is closed.
    child.once('close', (code, signal) => {
      this.logger?.info(
        `session ${id} exited (${signal ?? `code ${code ?? 'unknown'}`})`,
      )
      if (session.process !== child || session.queued) return
      this.observer?.exit?.(id)
      if (code === 0 || session.status === 'stopping') {
        this.remove(session, 1000, 'session process exited')
        return
      }
      this.remove(session, 1011, exitReason(code, signal, lastStderr))
    })
  }

  private trackTurn(session: Session, line: string): void {
    let state: unknown
    try {
      state = (JSON.parse(line) as { state?: unknown }).state
    } catch {
      return
    }
    if (typeof state !== 'string') return
    session.busy = state !== 'idle'
    if (session.busy) session.ran = true
    if (!session.busy && session.restartWith && !session.queued) void this.respawn(session)
  }

  list(): (SessionInfo & { attached: boolean })[] {
    return [...this.sessions.values()].map(session => ({
      ...session,
      attached: !!session.socket,
    }))
  }

  get(id: string): SessionInfo | undefined {
    return this.sessions.get(id)
  }

  canAttach(id: string): boolean {
    const session = this.sessions.get(id)
    return !!session && session.status !== 'stopping' && !session.socket
  }

  attach(id: string, socket: SessionSocket): boolean {
    const session = this.sessions.get(id)
    if (!session || session.status === 'stopping' || session.socket) return false
    clearTimeout(session.idleTimer)
    session.socket = socket
    session.status = 'running'
    // A page that attaches after the first one has not seen the session's init (tools, skills, version).
    if (session.init && !session.pending.includes(session.init)) socket.send(session.init + '\n')
    // Pending lines may repeat some of these; task events fold idempotently.
    for (const lines of session.taskLines?.values() ?? []) {
      for (const line of lines) socket.send(line + '\n')
    }
    for (const line of session.modStatus?.values() ?? []) {
      if (!session.pending.includes(line)) socket.send(line + '\n')
    }
    for (const line of session.asks.values()) {
      if (!session.pending.includes(line)) socket.send(line + '\n')
    }
    // Mid-turn: the turn is running, and the reply streamed so far precedes what was held back.
    if (session.turnRunning) socket.send(TURN_RUNNING_LINE + '\n')
    // The page folds a message it already has from the transcript into the one shown.
    const since = Date.now() - RECENT_MESSAGE_MS
    session.recent = session.recent?.filter(r => r.at >= since)
    for (const { line } of session.recent ?? []) {
      if (!session.pending.includes(line)) socket.send(line + '\n')
    }
    for (const entry of session.streaming ?? []) {
      if (entry.sent) socket.send(entry.line + '\n')
      entry.sent = true
    }
    for (const line of session.pending.splice(0)) socket.send(line + '\n')
    for (const line of session.waiting?.values() ?? []) socket.send(line + '\n')
    this.logger?.info(`session ${id} attached`)
    return true
  }

  detach(id: string, socket: SessionSocket): void {
    const session = this.sessions.get(id)
    if (!session || session.socket !== socket) return
    session.socket = null
    if (session.status === 'stopping') return
    session.status = 'detached'
    this.logger?.info(`session ${id} detached`)
    this.startIdleTimer(session)
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    const lines = data.split('\n').filter(line => line.trim())
    if (session.queued) {
      session.queued.push(...lines)
      return
    }
    const stdin = session.process.stdin
    if (!stdin || stdin.destroyed) return
    for (const line of lines) {
      // A prompt behind a running turn waits its turn; the first one starts it.
      if (session.waiting && (session.busy || session.waiting.size)) recordWaiting(session.waiting, line, true)
      if (line.includes('"type":"user"')) session.busy = true
      if (line.includes('"type":"control_response"')) recordAsk(session.asks, line)
      if (line.includes('"subtype":"channel_enable"')) recordChannelLine(session, line)
      this.observer?.line?.(id, line, 'client')
      stdin.write(line + '\n')
    }
  }

  /** Every channel each running session listens on. */
  channelHolds(): ChannelHold[] {
    const holds: ChannelHold[] = []
    for (const session of this.sessions.values()) {
      if (session.status === 'stopping') continue
      for (const [channel, since] of session.channelHolds ?? []) holds.push({ sessionId: session.id, channel, since })
    }
    return holds
  }

  /** Updates a running session's held channels after an in-process config hot reload. */
  setChannelHolds(id: string, channels: string[]): void {
    const session = this.sessions.get(id)
    if (!session || session.status === 'stopping') return
    session.spawnOptions = { ...session.spawnOptions, channels }
    if (channels.length > 0) {
      session.channelHolds = spawnHolds(channels)
      session.channelSince = Date.now()
    } else {
      session.channelHolds = undefined
      session.channelSince = undefined
    }
  }

  /** Sends a JSON message to every active session socket matching `filter`. */
  broadcast(message: Record<string, unknown>, filter?: (id: string) => boolean): void {
    const payload = JSON.stringify(message) + '\n'
    for (const session of this.sessions.values()) {
      if (session.status === 'stopping' || !session.socket) continue
      if (filter && !filter(session.id)) continue
      try {
        session.socket.send(payload)
      } catch {
        // Ignore sockets closing mid-broadcast.
      }
    }
  }

  async destroy(id: string): Promise<boolean> {
    const session = this.sessions.get(id)
    if (!session) return false
    session.status = 'stopping'
    session.restartWith = undefined
    clearTimeout(session.idleTimer)
    session.process.stdin?.end()
    session.process.kill('SIGTERM')
    const forceKill = setTimeout(
      () => session.process.kill('SIGKILL'),
      DESTROY_KILL_GRACE_MS,
    )
    await session.exited
    clearTimeout(forceKill)
    return true
  }

  async destroyAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map(id => this.destroy(id)))
  }

  private startIdleTimer(session: Session): void {
    clearTimeout(session.idleTimer)
    if (this.idleTimeoutMs <= 0) return
    session.idleTimer = setTimeout(() => {
      // A detached coordinator or remote SSH session keeps running until its turn ends.
      if (
        session.turnRunning ||
        (session.busy &&
          (session.spawnOptions.env?.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS ||
            (session.sshHost && this.replayTasks)))
      ) {
        return this.startIdleTimer(session)
      }
      // The session that last turned a channel on holds the bot (a newer
      // channel server replaces an older one's poller); it keeps listening.
      // One still turning a channel on is about to take the bot over.
      if (session.channelRequests?.size) return this.startIdleTimer(session)
      if (session.channelSince && ![...this.sessions.values()].some(s => (s.channelSince ?? 0) > session.channelSince!)) {
        return this.startIdleTimer(session)
      }
      this.logger?.info(`session ${session.id} idle timeout`)
      void this.destroy(session.id)
    }, this.idleTimeoutMs)
    session.idleTimer.unref?.()
  }

  private remove(session: Session, code: number, reason: string): void {
    if (this.sessions.get(session.id) !== session) return
    this.sessions.delete(session.id)
    clearTimeout(session.idleTimer)
    session.status = 'stopped'
    const socket = session.socket
    session.socket = null
    socket?.close(code, reason)
  }
}
