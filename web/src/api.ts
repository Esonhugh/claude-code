import type { Screen } from './background'
import { type ModelOption, parseModels } from './protocol'

export type CreatedSession = { session_id: string; work_dir: string; ssh_host?: string }

export type SSHHostOption = {
  id: string
  name: string
  sshHost: string
  source: 'settings' | 'ssh_config'
  hostName?: string
  user?: string
  port?: number
  identityFile?: string
  startDirectory?: string
}

export type SSHHostsResponse = {
  hosts: SSHHostOption[]
  supported: boolean
  unsupported_reason?: string
}

async function errorText(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string }
    return body.error ?? res.statusText
  } catch {
    return res.statusText
  }
}

/** A failed request, with the status the server answered. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/** The folder needs the trust confirmation the TUI asks for before a session may start there. */
export class NeedsTrustError extends Error {
  constructor(readonly directory: string) {
    super(`Not trusted yet: ${directory}`)
  }
}

export async function createSession(body: {
  cwd?: string
  ssh_host?: string
  resume?: string
  permission_mode?: string
  model?: string
  effort?: string
  context_window?: number | null
  temporary?: boolean
  /** The user accepted the trust confirmation for `cwd`. */
  trust?: boolean
  /** A new session's profile (#796); a resumed session keeps the config it has. */
  profile_id?: string
}): Promise<CreatedSession> {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (res.status === 409) {
    const answer = (await res.clone().json().catch(() => ({}))) as { needs_trust?: unknown }
    if (typeof answer.needs_trust === 'string') throw new NeedsTrustError(answer.needs_trust)
  }
  if (!res.ok) throw new Error(await errorText(res))
  return (await res.json()) as CreatedSession
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, signal ? { signal } : undefined)
  if (!res.ok) throw new ApiError(await errorText(res), res.status)
  return (await res.json()) as T
}

export const listSSHHosts = (signal?: AbortSignal) => getJson<SSHHostsResponse>('/api/ssh/hosts', signal)

/** A session row of `GET /api/sidebar` (src/web/sidebar.ts). */
export type HistoryItem = {
  id: string
  title: string
  /** Where `title` came from: a title, the last message, or neither (the session id). */
  label?: 'title' | 'message' | 'id'
  cwd?: string
  sshHost?: string
  lastModified: number
  pinnedAt?: number
  unread?: boolean
  archived?: boolean
  projectId?: string
  /** Files the session wrote, when known. */
  files?: number
}

export type SidebarData = {
  sessions: HistoryItem[]
  folders: Record<string, number>
  more: boolean
}

/** `GET /api/peers`: live Claude sessions with a messaging socket in a folder, as ListAgents sees them. */
export type Peer = { name: string; ref: string; session_id: string; pid: number; kind: string | null; status: string | null; address: string }

export const getPeers = (cwd: string) =>
  getJson<{ peers: Peer[] }>(`/api/peers?cwd=${encodeURIComponent(cwd)}`).then(r => r.peers)

export const loadSidebar = (limit: number) => getJson<SidebarData>(`/api/sidebar?limit=${limit}`)

/** Where a box's prompts go in the CLI's ↑ history: the folder, and the session when there is one. */
export type HistoryScope = { cwd: string; sessionId?: string }

/** The folder's ↑ history, newest first: what was typed here and in the CLI. */
export const loadPromptHistory = (cwd: string) =>
  getJson<{ prompts: string[] }>(`/api/prompt-history?cwd=${encodeURIComponent(cwd)}`).then(r => r.prompts)

export const recordPrompt = (scope: HistoryScope, text: string) =>
  sendJson('/api/prompt-history', 'POST', { cwd: scope.cwd, session_id: scope.sessionId, text })

export type SessionMetaPatch = {
  title?: string | null
  pinned?: boolean
  unread?: boolean
  archived?: boolean
  project_id?: string | null
}

export const patchSessionMeta = (id: string, patch: SessionMetaPatch) =>
  sendJson(`/api/sessions/${encodeURIComponent(id)}/meta`, 'PATCH', patch)

/** Stops the running session process without deleting its transcript. */
export const stopSession = (id: string) =>
  sendJson(`/api/sessions/${encodeURIComponent(id)}`, 'DELETE')

/** Stops the session if it runs and deletes its transcript. */
export const deleteTranscript = (id: string) =>
  sendJson(`/api/sessions/${encodeURIComponent(id)}?transcript=1`, 'DELETE')

/**
 * Opens with the default app of the machine running `claude web`: the session's folder,
 * a folder inside it, or a file the session may show (`reveal`: the folder holding it).
 */
export const openLocal = async (id: string, path?: string, reveal?: boolean) => {
  const desktop =
    typeof window !== 'undefined'
      ? (
          window as {
            claudeDesktop?: { openLocal?: (id: string, path?: string, reveal?: boolean) => Promise<string | null> }
          }
        ).claudeDesktop
      : undefined
  if (desktop?.openLocal) {
    const err = await desktop.openLocal(id, path, reveal)
    if (err) throw new Error(err)
    return
  }
  await sendJson(`/api/sessions/${encodeURIComponent(id)}/open`, 'POST', { path, reveal })
}

/** Archives the project (stops its coordinator); `purge` deletes it. */
export const removeProject = (id: string, purge: boolean) =>
  sendJson(`/api/projects/${encodeURIComponent(id)}${purge ? '?purge=1' : ''}`, 'DELETE')

export const unarchiveProject = (id: string) =>
  sendJson(`/api/projects/${encodeURIComponent(id)}/unarchive`, 'POST') as Promise<Project>

export type TranscriptPage = {
  messages: unknown[]
  start: number
  total: number
  cwd?: string
  ssh_host?: string
  title?: string
  rewindPoints?: string[]
  /** What the session last ran with (first page only), for a page that opens it while its process is gone. */
  settings?: SessionSettings
  sessionMode?: 'coordinator'
}

export type SessionSettings = {
  model?: string | null
  effort?: string | null
  /** null: auto. */
  context_window?: number | null
  permission_mode?: string | null
}

export const loadTranscript = (id: string, before?: number) =>
  getJson<TranscriptPage>(
    `/api/history/${encodeURIComponent(id)}/messages?limit=200${before === undefined ? '' : `&before=${before}`}`,
  )

export const loadAgentTranscript = (sessionId: string, agentId: string) =>
  getJson<{ messages: unknown[] }>(
    `/api/history/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}/messages`,
  )

/** Which subagent issued each Agent call, by tool use id. */
export const loadAgentIssuers = (sessionId: string, toolUseIds: string[]) =>
  getJson<Record<string, string>>(
    `/api/history/${encodeURIComponent(sessionId)}/agent-issuers?${toolUseIds
      .map(id => `tool_use_id=${encodeURIComponent(id)}`)
      .join('&')}`,
  )

export const listRunning = () =>
  getJson<{ id: string; work_dir: string; ssh_host?: string; attached: boolean }[]>('/api/sessions')

export const getInfo = () =>
  getJson<{
    workspace: string
    preview_origins?: string[]
    temp_root?: string
    home?: string
    version?: string
    local?: boolean
    brand_icon?: string
    workspace_tree?: boolean
    // The CLI's theme as the page's, for a page whose own theme was never picked.
    theme?: 'system' | 'light' | 'dark'
    coordinator_mode?: boolean
  }>('/api/info')

/** Files under the session's working directory matching an `@` query, relative to it. */
export const listWorkspaceFiles = (sessionId: string, query: string) =>
  getJson<{ files: string[] }>(
    `/api/files/${encodeURIComponent(sessionId)}/list?q=${encodeURIComponent(query)}`,
  ).then(r => r.files)

/** The start page's `@` search in the folder a new session would use. */
export const listFolderFiles = (cwd: string, query: string) =>
  getJson<{ files: string[] }>(`/api/folder-files?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(query)}`).then(
    r => r.files,
  )

/**
 * The models this server's sessions offer, for the pickers before any session has started, and
 * the model a session started without a pick runs (the saved model setting, else the default).
 */
export const loadModels = (): Promise<{ models: ModelOption[]; model?: string }> =>
  getJson<{ models?: unknown; model?: unknown }>('/api/models').then(r => ({
    models: parseModels(r.models),
    ...(typeof r.model === 'string' && r.model ? { model: r.model } : {}),
  }))

/** The first assistant text of a transcript, for the start page's recent cards. */
export const loadSnippet = (sessionId: string) =>
  getJson<{ snippet: string }>(`/api/history/${encodeURIComponent(sessionId)}/snippet`).then(r => r.snippet)

/**
 * What the desktop app's preload exposes. Its page is served over a pipe, which carries no
 * WebSocket, so the session socket is relayed by the app instead.
 */
type DesktopBridge = {
  socket: (
    path: string,
    onEvent: (type: 'open' | 'message' | 'close', data?: string, code?: number, reason?: string) => void,
  ) => { send: (data: string) => void; close: (code?: number, reason?: string) => void }
}

/** The parts of a WebSocket the page uses, over the desktop app's relay. */
class DesktopSocket extends EventTarget {
  readyState: number = WebSocket.CONNECTING
  private channel: ReturnType<DesktopBridge['socket']>

  constructor(bridge: DesktopBridge, path: string) {
    super()
    this.channel = bridge.socket(path, (type, data, code, reason) => {
      if (type === 'open') {
        this.readyState = WebSocket.OPEN
        this.dispatchEvent(new Event('open'))
      } else if (type === 'message') {
        this.dispatchEvent(new MessageEvent('message', { data }))
      } else {
        this.readyState = WebSocket.CLOSED
        this.dispatchEvent(new CloseEvent('close', { code, reason }))
      }
    })
  }

  send(data: string) {
    if (this.readyState === WebSocket.OPEN) this.channel.send(data)
  }

  close(code?: number, reason?: string) {
    if (this.readyState >= WebSocket.CLOSING) return
    this.readyState = WebSocket.CLOSING
    this.channel.close(code, reason)
  }
}

/** Opens the session's stream-json socket; resolves once it is open. */
export function openSessionSocket(
  id: string,
  onMessage: (msg: unknown) => void,
): Promise<WebSocket> {
  const desktop = (window as { claudeDesktop?: DesktopBridge }).claudeDesktop
  const url = new URL(`/api/sessions/${encodeURIComponent(id)}/ws`, location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = desktop
    ? (new DesktopSocket(desktop, url.pathname) as unknown as WebSocket)
    : new WebSocket(url)
  let buffer = ''
  socket.addEventListener('message', event => {
    buffer += String(event.data)
    let newline: number
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      try {
        onMessage(JSON.parse(line))
      } catch {
        console.warn('claude web: ignored a malformed message', line)
      }
    }
  })
  return new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve(socket), { once: true })
    socket.addEventListener(
      'close',
      event =>
        reject(
          new SocketRefusedError(event.reason || 'WebSocket closed before it opened'),
        ),
      { once: true },
    )
  })
}

export class SocketRefusedError extends Error {}

export type AuthProvider = 'anthropic' | 'openai' | 'gemini'
export type OAuthProvider = 'anthropic' | 'openai'

/** `/api/account`: of a key the page only ever gets its last four characters. */
export type Account = {
  kind: 'claude' | 'chatgpt' | 'apikey' | null
  provider: AuthProvider
  name?: string
  plan?: string
  source?: string
  /** `source` is set when the provider has a key configured. */
  keys: { provider: AuthProvider; base_url: string; source?: string; tail?: string }[]
  /** Providers with a saved OAuth sign-in the page can switch to without a new login. */
  oauth: OAuthProvider[]
  pending?: { provider: OAuthProvider; url: string; manual_url: string }
  error?: string
}

async function sendJson(path: string, method: string, body?: unknown): Promise<unknown> {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  if (!res.ok) throw new Error(await errorText(res))
  return res.status === 200 ? res.json() : undefined
}

export type ForkSessionResult = {
  session_id: string
  title?: string
  cwd?: string
  running?: boolean
}

/** A new session with the conversation up to `messageId` (or the latest reply when omitted). */
export const forkSession = (
  id: string,
  options?: string | { messageId?: string; title?: string; background?: boolean; prompt?: string },
) => {
  const opts = typeof options === 'string' ? { messageId: options } : (options ?? {})
  return sendJson(`/api/history/${encodeURIComponent(id)}/fork`, 'POST', {
    ...(opts.messageId !== undefined && { message_id: opts.messageId }),
    ...(opts.title !== undefined && { title: opts.title }),
    ...(opts.background !== undefined && { background: opts.background }),
    ...(opts.prompt !== undefined && { prompt: opts.prompt }),
  }) as Promise<ForkSessionResult>
}

export const getAccount = () => getJson<Account>('/api/account')

export const saveApiKey = (provider: AuthProvider, key: string, baseUrl: string) =>
  sendJson('/api/account/api-key', 'POST', { provider, key, base_url: baseUrl }) as Promise<Account>

export const removeApiKey = (provider: AuthProvider) =>
  sendJson('/api/account/api-key', 'DELETE', { provider }) as Promise<Account>

/** Switches to the provider's saved key, keeping its base URL. */
export const useSavedKey = (provider: AuthProvider) =>
  sendJson('/api/account/api-key', 'POST', { provider }) as Promise<Account>

export const startOAuth = (provider: OAuthProvider) =>
  sendJson('/api/account/oauth', 'POST', { provider }) as Promise<{ url: string; manual_url: string }>

/** Switches to the provider's saved OAuth sign-in. */
export const useSavedOAuth = (provider: OAuthProvider) =>
  sendJson('/api/account/oauth/use', 'POST', { provider }) as Promise<Account>

export const submitOAuthCode = (code: string) => sendJson('/api/account/oauth/code', 'POST', { code })

export const cancelOAuth = () => sendJson('/api/account/oauth', 'DELETE')

export const logout = () => sendJson('/api/account/logout', 'POST', {}) as Promise<Account>

export type FeatureKey = 'autoCompact' | 'gitInstructions' | 'memoryExtraction' | 'agentSummary' | 'promptSuggestions'
export type Daybreak = 'off' | 'blue' | 'red'
export type WebSettings = {
  uiName: string
  features: Record<FeatureKey, boolean>
  /** The OpenAI Daybreak access program (`/daybreak`), shown under a ChatGPT sign-in. */
  daybreak?: Daybreak
  allow_local_network: boolean
}

export const getSettings = () => getJson<WebSettings>('/api/settings')

export const patchSettings = (patch: { uiName?: string; features?: Partial<Record<FeatureKey, boolean>>; daybreak?: Daybreak }) =>
  sendJson('/api/settings', 'PATCH', patch) as Promise<WebSettings>

export type UsageWindow = { utilization: number | null; resets_at?: string | null }

/** The `get_usage` control response (src/cli/hostControlRequests.ts); `/api/usage` answers the same shape. */
export type Usage = {
  source?: 'claude' | 'chatgpt'
  credits?: { balance?: number | string; unlimited?: true }
  rate_limit_reset_credits?: { available_count: number }
  session?: {
    total_cost_usd?: number
    total_api_duration_ms?: number
    total_duration_ms?: number
    total_lines_added?: number
    total_lines_removed?: number
    model_usage?: Record<
      string,
      {
        inputTokens?: number
        outputTokens?: number
        cacheReadInputTokens?: number
        cacheCreationInputTokens?: number
        costUSD?: number
        /** The model id `/cost` groups by; a model reached under two ids shares it. */
        canonicalModel?: string
      }
    >
  }
  subscription_type?: string | null
  rate_limits?: {
    five_hour?: UsageWindow | null
    seven_day?: UsageWindow | null
    seven_day_oauth_apps?: UsageWindow | null
    seven_day_opus?: UsageWindow | null
    seven_day_sonnet?: UsageWindow | null
    model_scoped?: (UsageWindow & { display_name: string; model_name?: string })[]
    extra_usage?: { is_enabled?: boolean } | null
  } | null
}

export const getUsage = () => getJson<Usage>('/api/usage')

/** `/api/projects`: a folder with its own coordinator session (docs/design/claude-web-project.md). */
export type Project = {
  id: string
  name: string
  cwd: string
  instructions: string
  /** CLAUDE_CODE_SUBAGENT_MODEL for its tasks; null inherits the coordinator's model. */
  worker_model: string | null
  /** CLAUDE_CODE_SUBAGENT_EFFORT for its tasks; null inherits the coordinator's effort. */
  worker_effort?: string | null
  permission_mode: string
  coordinator_session_id: string | null
  coordinator_model?: string | null
  coordinator_effort?: string | null
  coordinator_context_window?: number | null
  coordinator_profile_id?: string | null
  created_at: number
  updated_at: number
  /** Set while the project is archived: listed only in a sidebar search. */
  archived_at?: number | null
  running: boolean
  /** From the tasks table: all, still running (blocked included), and waiting on the user. */
  task_count?: number
  running_tasks?: number
  needs_you?: number
}

export type ProjectFields = {
  name?: string
  instructions?: string
  worker_model?: string | null
  worker_effort?: string | null
  permission_mode?: string
  /** The session profile its coordinator starts with; null: none. */
  coordinator_profile_id?: string | null
}

/** Every project, the archived ones included. */
export type ProjectTree = { entries: { name: string; type: 'directory' | 'file' }[]; truncated: boolean }

export type FileTreeScope = { kind: 'project' | 'session'; id: string }

export const listWorkspaceTree = (scope: FileTreeScope, dir: string, signal: AbortSignal) =>
  getJson<ProjectTree>(`/api/${scope.kind === 'project' ? 'projects' : 'sessions'}/${encodeURIComponent(scope.id)}/tree?dir=${encodeURIComponent(dir)}`, signal)

export const listProjects = () => getJson<Project[]>('/api/projects?archived=1')

export async function createProject(body: ProjectFields & { name: string; cwd: string; trust?: boolean }): Promise<Project> {
  const res = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (res.status === 409) {
    const answer = (await res.clone().json().catch(() => ({}))) as { needs_trust?: unknown }
    if (typeof answer.needs_trust === 'string') throw new NeedsTrustError(answer.needs_trust)
  }
  if (!res.ok) throw new Error(await errorText(res))
  return (await res.json()) as Project
}

export const patchProject = (id: string, patch: ProjectFields & { restart?: boolean }) =>
  sendJson(`/api/projects/${encodeURIComponent(id)}`, 'PATCH', patch) as Promise<Project>

/** Starts the project's coordinator, or resumes it; a running one is reused. */
export const openCoordinator = (id: string) =>
  sendJson(`/api/projects/${encodeURIComponent(id)}/coordinator`, 'POST') as Promise<CreatedSession & { fresh?: boolean }>

/** A row of `GET /api/projects/:id/tasks` (src/web/tasks.ts). */
export type ProjectTask = {
  id: string
  session_id: string
  agent_id: string
  tool_use_id: string | null
  title: string
  brief: string
  subagent_type: string | null
  model: string | null
  effort: string | null
  worktree: string | null
  state: 'running' | 'blocked' | 'review' | 'done' | 'stopped'
  stop_reason: 'user' | 'failed' | 'exited' | 'restart' | null
  error: string | null
  summary: string | null
  tokens: number
  tool_uses: number
  duration_ms: number
  /** Time of the runs before the current one (a resumed task). */
  prior_ms?: number
  last_tool: string | null
  approval_id: string | null
  created_at: number
  started_at: number
  finished_at: number | null
  reviewed_at: number | null
}

const tasksPath = (projectId: string, taskId?: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/tasks${taskId === undefined ? '' : `/${encodeURIComponent(taskId)}`}`

export const listTasks = (projectId: string) => getJson<ProjectTask[]>(tasksPath(projectId))

/** The worker's conversation from message `after` on; `reset` when it had to start over. */
export const loadTaskTranscript = (projectId: string, taskId: string, after: number) =>
  getJson<{ messages: unknown[]; next: number; reset: boolean; tokens: number }>(
    `${tasksPath(projectId, taskId)}/transcript?after=${after}`,
  )

export const reviewTask = (projectId: string, taskId: string) =>
  sendJson(`${tasksPath(projectId, taskId)}/review`, 'POST') as Promise<ProjectTask>

/** What one session loads over the global settings (src/web/sessionConfig.ts); a missing field keeps the global one. */
export type SessionConfig = {
  /** `plugin@marketplace` → on/off; mods go with their plugin. */
  plugins?: Record<string, boolean>
  /** MCP server name → on/off. */
  mcp?: Record<string, boolean>
  /** `plugin:<name>@<marketplace>`; set, they replace the new-session default channels. */
  channels?: string[]
  /** false: hooks and mods off; true: as the global settings. */
  hooks?: boolean
}

export type SessionProfile = { id: string; name: string; config: SessionConfig; created_at: number; updated_at: number }

/** A session's profile and its own entries over it; `effective` is what its process loads. */
export type SessionConfigState = {
  profile_id: string | null
  overrides: SessionConfig
  effective: SessionConfig
  /** After a save: the running process restarted (or will once its turn ends); null when none runs. */
  restart?: 'restarted' | 'pending' | null
}

async function sendJsonResult<R>(path: string, method: string, body?: unknown): Promise<R> {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  if (!res.ok) throw new Error(await errorText(res))
  return (res.status === 204 ? undefined : await res.json()) as R
}

export const listProfiles = () => getJson<SessionProfile[]>('/api/session-profiles')
export const createProfile = (name: string, config: SessionConfig) =>
  sendJsonResult<SessionProfile>('/api/session-profiles', 'POST', { name, config })
export const updateProfile = (id: string, patch: { name?: string; config?: SessionConfig }) =>
  sendJsonResult<SessionProfile>(`/api/session-profiles/${encodeURIComponent(id)}`, 'PATCH', patch)
export const deleteProfile = (id: string) =>
  sendJsonResult<void>(`/api/session-profiles/${encodeURIComponent(id)}`, 'DELETE')
export const getSessionConfig = (id: string) => getJson<SessionConfigState>(`/api/sessions/${encodeURIComponent(id)}/config`)
export const saveSessionConfig = (
  id: string,
  body: { profile_id: string | null; overrides: SessionConfig; restart?: boolean },
) => sendJsonResult<SessionConfigState>(`/api/sessions/${encodeURIComponent(id)}/config`, 'PUT', body)

export type WebTerminalSnapshot = {
  id: string
  cwd: string
  command: string
  cols: number
  rows: number
  state: 'starting' | 'running' | 'exited' | 'closed' | 'failed'
  exit_code: number | null
  signal: string | null
  screen: Screen
}

export const openWebTerminal = (body: {
  cwd?: string
  session_id?: string
  project_id?: string
  cols?: number
  rows?: number
}) => sendJsonResult<WebTerminalSnapshot>('/api/terminals', 'POST', body)

export const readWebTerminal = (id: string) =>
  getJson<WebTerminalSnapshot>(`/api/terminals/${encodeURIComponent(id)}`)

export const inputWebTerminal = (
  id: string,
  body: { data?: string; signal?: 'SIGINT' | 'SIGTERM'; cols?: number; rows?: number },
) => sendJsonResult<WebTerminalSnapshot>(`/api/terminals/${encodeURIComponent(id)}/input`, 'POST', body)

export const closeWebTerminal = (id: string) =>
  sendJsonResult<void>(`/api/terminals/${encodeURIComponent(id)}`, 'DELETE')

export type ScheduleTarget = {
  cwd: string
  label: string
  projectId?: string
  projectName?: string
}

export type ScheduleItem = {
  id: string
  cwd: string
  projectId?: string
  projectName?: string
  cron: string
  human: string
  prompt: string
  recurring: boolean
  permanent: boolean
  createdAt: number
  lastFiredAt?: number
  nextRunAt: number | null
}

export const listSchedules = () => getJson<{ schedules: ScheduleItem[]; targets: ScheduleTarget[] }>('/api/schedules')

export async function createSchedule(body: {
  cwd?: string
  cron: string
  prompt: string
  recurring?: boolean
  trust?: boolean
}): Promise<{ schedule: ScheduleItem } | { needsTrust: string }> {
  const res = await fetch('/api/schedules', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (res.status === 409) {
    const data = (await res.json().catch(() => ({}))) as { needs_trust?: string }
    if (data.needs_trust) return { needsTrust: data.needs_trust }
  }
  if (!res.ok) throw new Error(await errorText(res))
  return { schedule: (await res.json()) as ScheduleItem }
}

export const updateSchedule = (
  id: string,
  body: { cwd: string; cron?: string; prompt?: string; recurring?: boolean; trust?: boolean },
) => sendJsonResult<ScheduleItem>(`/api/schedules/${encodeURIComponent(id)}`, 'PATCH', body)

export const deleteSchedule = (id: string, cwd: string) =>
  sendJsonResult<void>(`/api/schedules/${encodeURIComponent(id)}?cwd=${encodeURIComponent(cwd)}`, 'DELETE')
