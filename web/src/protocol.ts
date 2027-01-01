// Folds the stream-json messages of one `claude -p` session into the view
// model the chat renders. Unknown message types are ignored, so newer engine
// messages never break the page.

import { reduceTasks, type Tasks } from './agents'
import type { SlashCommand } from './commands'
import type { MessageKey } from './i18n'

export type Block =
  | { kind: 'text'; text: string }
  /** `startedAt` / `ms`: how long the model thought, measured while it streamed. */
  | { kind: 'thinking'; text: string; startedAt?: number; ms?: number }
  | {
      kind: 'tool'
      id: string
      name: string
      input: string
      result?: string
      isError?: boolean
      /** The file edit part of `tool_use_result` (Edit, Write): its structured patch; apply_patch's per file. */
      meta?: { type?: string; structuredPatch?: unknown[]; files?: unknown[] }
      /** An MCP tool's own result (`tool_use_result`), for an MCP App that renders it. */
      mcp?: McpToolResult
    }

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number }

export function usageOf(v: unknown): Usage | undefined {
  if (!isObj(v)) return undefined
  const n = (x: unknown) => (typeof x === 'number' && x > 0 ? x : 0)
  const u = { input: n(v.input_tokens), output: n(v.output_tokens), cacheRead: n(v.cache_read_input_tokens), cacheWrite: n(v.cache_creation_input_tokens) }
  return usageTotal(u) > 0 ? u : undefined
}

export const usageTotal = (u: Usage) => u.input + u.output + u.cacheRead + u.cacheWrite

export function addUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (!a || !b) return a ?? b
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite }
}

/** Each content block of a reply is its own transcript entry; the usage they repeat is the request's once. */
function maxUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (!a || !b) return a ?? b
  return { input: Math.max(a.input, b.input), output: Math.max(a.output, b.output), cacheRead: Math.max(a.cacheRead, b.cacheRead), cacheWrite: Math.max(a.cacheWrite, b.cacheWrite) }
}

export type McpToolResult = { content?: unknown[]; structuredContent?: unknown; _meta?: Record<string, unknown> }

export type Item =
  | { kind: 'user'; id: string; text: string; images?: string[] }
  /** `compact_boundary`: the conversation was summarized here. */
  | {
      kind: 'compact'
      id: string
      trigger: string
      preTokens?: number
      postTokens?: number
      at?: number
      summary?: string
    }
  /** A one-line `/recap` (the TUI's `※` away summary); `away` in minutes. */
  | { kind: 'recap'; id: string; text: string; away?: number }
  /** A centered muted line the page adds itself, e.g. after a rewind. */
  | { kind: 'note'; id: string; text: string; key?: MessageKey }
  /** A goal ended (met, cleared or failed). */
  | { kind: 'goal'; id: string; status: string; iterations?: number; durationMs?: number }
  | {
      kind: 'assistant'
      id: string
      model?: string
      streamed: boolean
      blocks: Block[]
      /** The SDK messages (by uuid) folded into this reply, so one given again is not added twice. */
      parts?: string[]
      /** This API request's tokens, as the transcript records them. */
      usage?: Usage
      /** The whole turn's tokens (`result.usage`), on the turn's last reply. */
      turnUsage?: Usage
    }
  | { kind: 'error'; id: string; text: string }
  /** Output of a local slash command (`/model`, `/usage`), shown as a muted system line. */
  | { kind: 'local'; id: string; text: string; isError?: boolean; command?: string; args?: string }
  /** A message a teammate sent the lead (`<teammate-message>`). */
  | { kind: 'teammate'; id: string; from: string; color?: string; summary?: string; text: string }
  /** A message a channel (an MCP server such as Telegram) pushed in: `<channel source="…" user="…">`. */
  | { kind: 'channel'; id: string; source: string; user?: string; text: string }
  /** A message another Claude session sent this one (`<cross-session-message>`). */
  | { kind: 'peer'; id: string; from: string; text: string }
  /** A one-line event the TUI shows in the transcript: a hook outcome, a scheduled task firing, a mod's log line. */
  | { kind: 'event'; id: string; key: MessageKey; vars: Record<string, string>; tone?: 'error' | 'warn' }

export type Approval = {
  requestId: string
  toolName: string
  input: Record<string, unknown>
  /** Rules the engine offers for "always allow" (PermissionUpdate[]). */
  suggestions: unknown[]
  toolUseId?: string
  /** The subagent asking (a project task), when it is not the session itself. */
  agentId?: string
}

/** The user's answer to an approval, shown where the request was. */
export type Decision = {
  toolName: string
  choice: ApprovalChoice
  rules?: string
  scope?: 'session' | 'project' | 'user'
  summary?: string
}

export type ApprovalExtra = {
  updatedInput?: Record<string, unknown>
  message?: string
  summary?: string
}

/** `/goal` as `system/goal_state_changed` reports it. `checks`: reasons the condition was not met yet. */
export type Goal = {
  condition: string
  status: string
  iterations: number
  setAt?: number
  checks: string[]
}

/** `get_context_usage`, grouped like the prototype's meter. */
export type ContextUsage = {
  total: number
  max: number
  percent: number
  system: number
  tools: number
  messages: number
  autoCompact: boolean
  threshold?: number
}

export type ContextCategoryItem = {
  id: string
  name: string
  tokens: number
  kind: 'used' | 'free' | 'buffer' | 'deferred'
  isDeferred?: boolean
}

export type ContextDetail = {
  model?: string
  hasDetails?: boolean
  categories: ContextCategoryItem[]
  systemPromptSections: { name: string; tokens: number }[]
  systemTools: { name: string; tokens: number }[]
  deferredBuiltinTools: { name: string; tokens: number; isLoaded: boolean }[]
  mcpTools: { name: string; serverName: string; tokens: number; isLoaded: boolean }[]
  mcpInstructions: { serverName: string; tokens: number }[]
  memoryFiles: { path: string; type: string; tokens: number }[]
  agents: { agentType: string; source: string; tokens: number }[]
  skills?: {
    totalSkills: number
    includedSkills: number
    tokens: number
    items: { name: string; source: string; tokens: number }[]
  }
  messageBreakdown?: {
    userMessageTokens: number
    assistantMessageTokens: number
    toolCallTokens: number
    toolResultTokens: number
    attachmentTokens: number
    unattributedTokens: number
    toolCallsByType: { name: string; callTokens: number; resultTokens: number }[]
    attachmentsByType: { name: string; tokens: number }[]
  }
  apiUsage?: Usage
}

export type RateLimit = { type?: string; utilization?: number; resetsAt?: number }

export type ModelOption = {
  value: string
  displayName: string
  resolvedModel?: string
  description?: string
  supportsEffort?: boolean
  effortLevels?: string[]
  /** Context windows the picker offers, smallest first; the last is the model maximum. */
  contextWindowTiers?: number[]
  /** False when the backend explicitly reports the model does not support auto mode. */
  supportsAutoMode?: boolean
}

/** The SDK `ModelInfo` list (initialize `models`, `/api/models`) as the picker's options. */
export function parseModels(raw: unknown): ModelOption[] {
  return (Array.isArray(raw)
    ? raw.filter(isObj).map(m => ({
        value: str(m.value) ?? '',
        displayName: str(m.displayName) ?? str(m.value) ?? '',
        ...withoutUndefined({
          resolvedModel: str(m.resolvedModel),
          description: str(m.description),
          supportsEffort: m.supportsEffort === false ? false : undefined,
          effortLevels:
            m.supportsEffort === true && Array.isArray(m.supportedEffortLevels)
              ? m.supportedEffortLevels.filter(l => typeof l === 'string')
              : undefined,
          contextWindowTiers: Array.isArray(m.contextWindowTiers)
            ? m.contextWindowTiers.filter(n => typeof n === 'number' && Number.isFinite(n))
            : undefined,
          supportsAutoMode: m.supportsAutoMode === false ? false : undefined,
        }),
      }))
    : []
  ).filter(m => m.value)
}

export type Hook = { event: string; matcher: string; command: string; timeout?: number }

/** What the session reports about itself and its machine (init, initialize, get_settings). */
export type SessionEnv = {
  version?: string
  mcpServers?: { name: string; status: string }[]
  skills?: string[]
  plugins?: { name: string; path: string }[]
  apiKeySource?: string
  account?: { email?: string; subscriptionType?: string; apiKeySource?: string; apiProvider?: string }
  uiName?: string
  hooks?: Hook[]
  /** Settings allow plan mode (`planModeAvailable`). */
  planMode?: boolean
  /** Settings allow prompt suggestions (`promptSuggestionEnabled !== false`). */
  promptSuggestions?: boolean
  /** Enabled ChatGPT (Codex) apps, for `@codex-app:<mention>` (`codex_apps`). */
  codexApps?: CodexAppMention[]
}

export type CodexAppMention = { mention: string; name: string; description?: string }

export type ChatState = {
  items: Item[]
  busy: boolean
  model?: string
  cwd?: string
  approvals: Approval[]
  /** Message id of the assistant message currently streaming. */
  streamingId?: string
  permissionMode?: string
  models: ModelOption[]
  contextPercent?: number
  costUsd?: number
  /** Effort level the session applies (get_settings `applied.effort`). */
  effort?: string
  /** The session's configured context window (get_settings `applied.autoCompactWindow`); null is auto. */
  contextWindow?: number | null
  env: SessionEnv
  /** Error from the last control request the user triggered (mode, model). */
  notice?: string
  /** Subagents, workflows and other background tasks, by task id. */
  tasks: Tasks
  /** Slash commands the session can run, for the `/` palette. */
  commands: SlashCommand[]
  /** Commands bound to the local terminal; hidden from the palette. */
  terminalCommands: string[]
  /** Answered approvals by tool use id (request id when the request had none). */
  decisions: Record<string, Decision>
  goal?: Goal
  context?: ContextUsage
  contextDetail?: ContextDetail
  /** Latest `rate_limit_event` per window type. */
  rateLimits: Record<string, RateLimit>
  /** Tasks that ended, in order, each after the item that was last when it did (a project's notice lines). */
  taskNotes: TaskNote[]
  /** The ending lines already counted for `taskNotes` (see addNote). */
  noteKeys: string[]
  taskStarts: Record<string, TaskStartScope>
  /** A `/recap` is on its way; its output becomes a `※` line. */
  recapPending?: { away?: number }
  /** When the first message of this chat was sent (ms). */
  startedAt?: number
  /** Sent while a turn ran; each moves into `items` once the model reads it. */
  queued: Extract<Item, { kind: 'user' }>[]
  /** The prompts the session's /rewind lists (`rewind_points`), oldest first; only these offer Rewind. */
  rewindPoints?: string[]
  /** The API request failed and is retried (`api_retry`); cleared when a reply starts or the turn ends. */
  retry?: { attempt: number; max: number; delayMs: number; at: number; status?: number }
  /** Predicted next user prompt from SDK `prompt_suggestion`. */
  suggestion?: string
  mods: ModsState
}

export type ModPane = { id: string; title: string; plugin: string; backgroundColor?: string; rows?: number; columns?: number }
export type ModPlacedRow = { plugin: string; id: string; requestId: string; afterUuid?: string }
export type ModToast = { id: string; plugin: string; text: string; timeoutMs: number; at: number }
/** What Mods draw for this page (the remote UI protocol, surface `desktop`). */
export type ModsState = {
  panes: ModPane[]
  shownId?: string
  focusRequestedId?: string
  placed: ModPlacedRow[]
  /** Each plugin's status entry. */
  status: Record<string, string>
  toasts: ModToast[]
  /** Bumped per `component:instance_id` when the session says that drawing changed; `*` bumps them all. */
  seq: Record<string, number>
  /** The session runs Mods and took this page as a client (`ui_attach` answered). */
  attached?: boolean
}

export type PromptDecoration = {
  start: number
  end: number
  color?: string
  backgroundColor?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strikethrough?: boolean
  dimColor?: boolean
}

/** What a session may ask this page about its prompt box, the clipboard and the selection. */
export const MOD_ANSWERS = ['ui_copy', 'ui_prompt_read', 'ui_prompt_fill', 'ui_prompt_paint', 'ui_prompt_suggest', 'ui_read_selection'] as const

export const initialMods: ModsState = { panes: [], placed: [], status: {}, toasts: [], seq: {} }

const MAX_TOASTS = 20

function reduceModsMessage(mods: ModsState, raw: Json): ModsState | undefined {
  switch (raw.subtype) {
    case 'ui_panes': {
      const panes = (Array.isArray(raw.panes) ? raw.panes : []).filter(isObj).flatMap(p => {
        const id = str(p.id)
        if (!id) return []
        const backgroundColor = str(p.background_color)
        return [{
          id,
          title: str(p.title) ?? id,
          plugin: str(p.plugin) ?? '',
          ...(backgroundColor !== undefined && { backgroundColor }),
          ...(typeof p.rows === 'number' && { rows: p.rows }),
          ...(typeof p.columns === 'number' && { columns: p.columns }),
        }]
      })
      return {
        ...mods,
        panes,
        shownId: str(raw.shown_id),
        focusRequestedId: str(raw.focus_requested_id),
      }
    }
    case 'ui_placed': {
      const placed = (Array.isArray(raw.rows) ? raw.rows : []).filter(isObj).flatMap(r => {
        const plugin = str(r.plugin)
        const id = str(r.id)
        const requestId = str(r.request_id)
        if (!plugin || !id || !requestId) return []
        const afterUuid = str(r.after_uuid)
        return [{ plugin, id, requestId, ...(afterUuid ? { afterUuid } : {}) }]
      })
      return { ...mods, placed }
    }
    case 'ui_invalidate': {
      const instances = Array.isArray(raw.instances) ? raw.instances.filter(isObj) : undefined
      const keys = instances ? instances.map(i => `${str(i.component)}:${str(i.instance_id)}`) : ['*']
      const seq = { ...mods.seq }
      for (const key of keys) seq[key] = (seq[key] ?? 0) + 1
      return { ...mods, seq }
    }
    case 'ui_toast': {
      const text = str(raw.text)
      if (!text) return mods
      const toast = {
        id: str(raw.uuid) ?? `toast-${Date.now()}-${mods.toasts.length}`,
        plugin: str(raw.plugin) ?? '',
        text,
        timeoutMs: typeof raw.timeout_ms === 'number' ? raw.timeout_ms : 4000,
        at: Date.now(),
      }
      return { ...mods, toasts: [...mods.toasts, toast].slice(-MAX_TOASTS) }
    }
    case 'ui_status': {
      const plugin = str(raw.plugin)
      if (!plugin) return mods
      const { [plugin]: _, ...rest } = mods.status
      const text = str(raw.text)
      return { ...mods, status: text ? { ...rest, [plugin]: text } : rest }
    }
  }
  return undefined
}

export const initialState: ChatState = {
  items: [],
  busy: false,
  approvals: [],
  models: [],
  env: {},
  tasks: {},
  commands: [],
  terminalCommands: [],
  decisions: {},
  rateLimits: {},
  taskNotes: [],
  noteKeys: [],
  taskStarts: {},
  queued: [],
  mods: initialMods,
}

type Json = Record<string, unknown>

function withoutUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>
}

const isObj = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(part =>
      isObj(part) && part.type === 'text' ? (str(part.text) ?? '') : '',
    )
    .filter(Boolean)
    .join('\n')
}

function blockFromContent(part: Json): Block | undefined {
  switch (part.type) {
    case 'text':
      return { kind: 'text', text: str(part.text) ?? '' }
    case 'thinking':
      return { kind: 'thinking', text: str(part.thinking) ?? '' }
    case 'tool_use':
      return {
        kind: 'tool',
        id: str(part.id) ?? '',
        name: str(part.name) ?? '',
        input: part.input === undefined ? '' : JSON.stringify(part.input),
      }
    default:
      return undefined
  }
}

function updateLastAssistant(
  state: ChatState,
  id: string,
  fn: (item: Extract<Item, { kind: 'assistant' }>) => Item,
): ChatState {
  const index = state.items.findIndex(
    item => item.kind === 'assistant' && item.id === id,
  )
  if (index === -1) return state
  const items = state.items.slice()
  items[index] = fn(items[index] as Extract<Item, { kind: 'assistant' }>)
  return { ...state, items }
}

function mapTool(
  state: ChatState,
  toolId: string,
  fn: (block: Extract<Block, { kind: 'tool' }>) => Block,
): ChatState {
  let changed = false
  const items = state.items.map(item => {
    if (item.kind !== 'assistant') return item
    if (!item.blocks.some(b => b.kind === 'tool' && b.id === toolId)) {
      return item
    }
    changed = true
    return {
      ...item,
      blocks: item.blocks.map(b =>
        b.kind === 'tool' && b.id === toolId ? fn(b) : b,
      ),
    }
  })
  return changed ? { ...state, items } : state
}

function reduceStreamEvent(state: ChatState, event: Json): ChatState {
  const { streamingId } = state
  switch (event.type) {
    case 'message_start': {
      const message = isObj(event.message) ? event.message : {}
      const id = str(message.id) ?? `stream-${state.items.length}`
      if (state.items.some(i => i.kind === 'assistant' && i.id === id)) {
        return { ...state, streamingId: id }
      }
      return {
        ...state,
        streamingId: id,
        items: [
          ...state.items,
          {
            kind: 'assistant',
            id,
            model: str(message.model),
            streamed: true,
            blocks: [],
          },
        ],
      }
    }
    case 'content_block_start': {
      const index = typeof event.index === 'number' ? event.index : -1
      const block = isObj(event.content_block)
        ? blockFromContent(event.content_block)
        : undefined
      if (!streamingId || index < 0 || !block) return state
      if (block.kind === 'tool') block.input = ''
      if (block.kind === 'thinking') block.startedAt = Date.now()
      return updateLastAssistant(state, streamingId, item => {
        const blocks = item.blocks.slice()
        blocks[index] = block
        return { ...item, blocks }
      })
    }
    case 'content_block_stop': {
      const index = typeof event.index === 'number' ? event.index : -1
      if (!streamingId || index < 0) return state
      return updateLastAssistant(state, streamingId, item => {
        const block = item.blocks[index]
        if (block?.kind !== 'thinking' || block.startedAt === undefined) return item
        const blocks = item.blocks.slice()
        blocks[index] = { ...block, ms: Date.now() - block.startedAt }
        return { ...item, blocks }
      })
    }
    case 'content_block_delta': {
      const index = typeof event.index === 'number' ? event.index : -1
      const delta = isObj(event.delta) ? event.delta : {}
      if (!streamingId || index < 0) return state
      return updateLastAssistant(state, streamingId, item => {
        const block = item.blocks[index]
        if (!block) return item
        let next: Block = block
        if (delta.type === 'text_delta' && block.kind === 'text') {
          next = { ...block, text: block.text + (str(delta.text) ?? '') }
        } else if (
          delta.type === 'thinking_delta' &&
          block.kind === 'thinking'
        ) {
          next = { ...block, text: block.text + (str(delta.thinking) ?? '') }
        } else if (
          delta.type === 'input_json_delta' &&
          block.kind === 'tool'
        ) {
          next = {
            ...block,
            input: block.input + (str(delta.partial_json) ?? ''),
          }
        }
        if (next === block) return item
        const blocks = item.blocks.slice()
        blocks[index] = next
        return { ...item, blocks }
      })
    }
    default:
      return state
  }
}

export function addUserMessage(
  state: ChatState,
  text: string,
  images?: string[],
  uuid?: string,
): ChatState {
  const id = uuid ?? `user-${state.items.length}`
  const items: Item[] = [...state.items, { kind: 'user', id, text, ...(images?.length && { images }) }]
  // `-p` keeps the goal a slash command sets or clears out of the stream (the
  // judge's later checks do arrive), so follow it from the command itself.
  const arg = /^\/goal\s+(\S[\s\S]*)$/.exec(text.trim())?.[1]
  let goal = state.goal
  if (arg === 'clear') {
    if (goal) items.push({ kind: 'goal', id: `goal-${id}`, status: 'cleared', iterations: goal.iterations })
    goal = undefined
  } else if (arg) {
    goal = { condition: arg, status: 'active', iterations: 0, setAt: Date.now(), checks: [] }
  }
  return { ...state, busy: true, startedAt: state.startedAt ?? Date.now(), items, goal, suggestion: undefined }
}

/** A slash command the page ran itself (`/reload-plugins`): its line and its output, with no turn. */
export function addPageCommand(state: ChatState, text: string, output: string, isError?: boolean): ChatState {
  const id = `page-${state.items.length}`
  return addLocal({ ...state, items: [...state.items, { kind: 'user', id, text }] }, {
    kind: 'local',
    id: `${id}-out`,
    text: output,
    ...(isError && { isError }),
  })
}

/**
 * A message sent while a turn runs. The engine queues it and feeds it to the
 * model between tool calls, or runs it as the next turn; its echo (same uuid)
 * moves it into the chat.
 */
export function queueUserMessage(state: ChatState, text: string, uuid: string, images?: string[]): ChatState {
  return { ...state, suggestion: undefined, queued: [...state.queued, { kind: 'user', id: uuid, text, ...(images?.length && { images }) }] }
}

export function isCompactCommand(text: string): boolean {
  return /^\/compact(\s|$)/.test(text.trim())
}

/** True while `/compact` is queued behind the current turn or actively compacting. */
export function isCompactPending(state: Pick<ChatState, 'busy' | 'queued' | 'items'>): boolean {
  if (state.queued.some(q => isCompactCommand(q.text))) return true
  const last = state.items.at(-1)
  return state.busy && last?.kind === 'user' && isCompactCommand(last.text)
}

/**
 * The updates an "always allow" answer applies. As the TUI, a shell command's
 * suggested mode switch is left out: its option names rules and folders only.
 */
export function approvalUpdates(approval: Approval): Record<string, unknown>[] {
  const updates = approval.suggestions.filter(isObj)
  return ['Bash', 'PowerShell'].includes(approval.toolName) ? updates.filter(u => u.type !== 'setMode') : updates
}

/** Where an "always allow" answer is kept: this session only, the project's settings or the user's. */
export function approvalScope(approval: Approval): 'session' | 'project' | 'user' {
  const where = approvalUpdates(approval).map(u => u.destination)
  if (where.includes('userSettings')) return 'user'
  return where.some(d => d === 'localSettings' || d === 'projectSettings') ? 'project' : 'session'
}

/** What an "always allow" answer adds: rules as `Bash(npm test:*)`, folders, and a mode to switch to. */
export function approvalRules(approval: Approval): { rules: string[]; directories: string[]; mode?: string } {
  const updates = approvalUpdates(approval)
  const rules = updates
    .flatMap(u => (Array.isArray(u.rules) ? u.rules.filter(isObj) : []))
    .map(r => (str(r.ruleContent) ? `${str(r.toolName) ?? ''}(${str(r.ruleContent)})` : (str(r.toolName) ?? '')))
    .filter(Boolean)
  const directories = updates.flatMap(u => (Array.isArray(u.directories) ? u.directories.filter(d => typeof d === 'string') : []))
  const mode = updates.flatMap(u => (u.type === 'setMode' && str(u.mode) ? [str(u.mode)!] : [])).at(-1)
  return { rules, directories, ...(mode && { mode }) }
}

/** Drops an answered approval and remembers the answer for its place in the chat. */
export function answerApproval(
  state: ChatState,
  approval: Approval,
  choice: ApprovalChoice,
  summary?: string,
): ChatState {
  const added = approvalRules(approval)
  const rules = choice === 'always' ? [...added.rules, ...added.directories].join(', ') : ''
  return {
    ...removeApproval(state, approval.requestId),
    decisions: {
      ...state.decisions,
      [approval.toolUseId ?? approval.requestId]: {
        toolName: approval.toolName,
        choice,
        ...(rules && { rules }),
        ...(choice === 'always' && { scope: approvalScope(approval) }),
        ...(summary && { summary }),
      },
    },
  }
}

/** A `/recap` the page sent itself: no bubble, its answer shows as a `※` line. */
export function startRecap(state: ChatState, away?: number): ChatState {
  return { ...state, busy: true, recapPending: away === undefined ? {} : { away } }
}

/** The text of user content (a string or text blocks). */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(part => (isObj(part) && part.type === 'text' ? (str(part.text) ?? '') : ''))
    .filter(Boolean)
    .join('\n')
}

const COMPACT_SUMMARY = /^This session is being continued from a previous conversation/

/**
 * Adds a local command's output, or a `※` recap line when it answers a
 * `/recap` (one the page sent, or one the user typed whose bubble it replaces).
 */
function addLocal(state: ChatState, item: Extract<Item, { kind: 'local' }>): ChatState {
  const last = state.items.at(-1)
  const typed = last?.kind === 'user' && last.text.trim() === '/recap'
  if (!item.isError && (state.recapPending || typed)) {
    const items = typed ? state.items.slice(0, -1) : state.items
    return {
      ...state,
      recapPending: undefined,
      items: [...items, { kind: 'recap', id: item.id, text: item.text, ...(state.recapPending?.away !== undefined && { away: state.recapPending.away }) }],
    }
  }
  // "Compacted" after a compaction: the mark already says so.
  if (!item.isError && last?.kind === 'compact') return { ...state, recapPending: undefined }
  // The slash command typed just before names the output, as Mods see it (`command`, no slash).
  const typedCommand = last?.kind === 'user' ? /^\/([\w:-]+)(?:\s+([\s\S]*))?$/.exec(last.text.trim()) : null
  const named = typedCommand ? { ...item, command: typedCommand[1], args: typedCommand[2] ?? '' } : item
  return { ...state, recapPending: undefined, items: [...state.items, named] }
}

function reduceGoal(state: ChatState, raw: Json): ChatState {
  const goal = isObj(raw.goal) ? raw.goal : {}
  const status = str(goal.status) ?? ''
  const iterations = typeof goal.iterations === 'number' ? goal.iterations : 0
  if (status === 'active') {
    const prev = state.goal?.status === 'active' && state.goal.condition === str(goal.condition) ? state.goal : undefined
    const reason = str(goal.reason)
    const checks = prev?.checks ?? []
    return {
      ...state,
      goal: {
        condition: str(goal.condition) ?? '',
        status,
        iterations,
        ...(typeof goal.setAt === 'number' && { setAt: goal.setAt }),
        checks: reason && goal.met !== true && checks.at(-1) !== reason ? [...checks, reason] : checks,
      },
    }
  }
  const ended: Item = {
    kind: 'goal',
    id: str(raw.uuid) ?? `goal-${state.items.length}`,
    status,
    ...(typeof goal.iterations === 'number' && { iterations }),
    ...(typeof goal.durationMs === 'number' && { durationMs: goal.durationMs }),
  }
  return {
    ...state,
    goal: undefined,
    items: state.items.some(i => i.id === ended.id) ? state.items : [...state.items, ended],
  }
}

const SYSTEM_CONTEXT = new Set(['system_prompt', 'memory_files', 'custom_agents'])
const TOOL_CONTEXT = new Set(['system_tools', 'mcp_tools', 'mcp_instructions', 'skills'])

/** The meter groups of a `get_context_usage` answer. */
export function contextUsage(body: Json): ContextUsage | undefined {
  const total = typeof body.totalTokens === 'number' ? body.totalTokens : undefined
  const max = typeof body.maxTokens === 'number' ? body.maxTokens : undefined
  const percent = typeof body.percentage === 'number' ? body.percentage : body.percentUsed
  if (total === undefined || !max || typeof percent !== 'number') return undefined
  let system = 0
  let tools = 0
  let messages = 0
  for (const c of Array.isArray(body.categories) ? body.categories.filter(isObj) : []) {
    const tokens = typeof c.tokens === 'number' && c.isDeferred !== true ? c.tokens : 0
    const id = str(c.id) ?? ''
    if (id === 'messages') messages += tokens
    else if (SYSTEM_CONTEXT.has(id)) system += tokens
    else if (TOOL_CONTEXT.has(id)) tools += tokens
  }
  return {
    total,
    max,
    percent,
    system,
    tools,
    messages,
    autoCompact: body.isAutoCompactEnabled === true,
    ...(typeof body.autoCompactThreshold === 'number' && { threshold: body.autoCompactThreshold }),
  }
}

/** Detailed drill-down breakdown of a `get_context_usage` answer. */
export function contextDetail(body: Json): ContextDetail {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  const named = (raw: unknown) =>
    (Array.isArray(raw) ? raw.filter(isObj) : [])
      .map(x => ({ name: str(x.name) ?? '', tokens: num(x.tokens) }))
      .filter(x => x.name && x.tokens > 0)

  const categories: ContextCategoryItem[] = (Array.isArray(body.categories) ? body.categories.filter(isObj) : []).map(c => {
    const rawKind = str(c.kind)
    const kind: ContextCategoryItem['kind'] =
      rawKind === 'free' || rawKind === 'buffer' || rawKind === 'deferred'
        ? rawKind
        : c.isDeferred === true
          ? 'deferred'
          : 'used'
    return {
      id: str(c.id) ?? str(c.name) ?? 'unknown',
      name: str(c.name) ?? str(c.id) ?? '',
      tokens: num(c.tokens),
      kind,
      ...(c.isDeferred === true && { isDeferred: true }),
    }
  })

  const rawSkills = isObj(body.skills) ? body.skills : undefined
  const skills = rawSkills
    ? {
        totalSkills: num(rawSkills.totalSkills),
        includedSkills: num(rawSkills.includedSkills),
        tokens: num(rawSkills.tokens),
        items: (Array.isArray(rawSkills.skillFrontmatter) ? rawSkills.skillFrontmatter.filter(isObj) : [])
          .map(s => ({ name: str(s.name) ?? '', source: str(s.source) ?? '', tokens: num(s.tokens) }))
          .filter(s => s.name)
          .sort((a, b) => b.tokens - a.tokens),
      }
    : undefined

  const rawMb = isObj(body.messageBreakdown) ? body.messageBreakdown : undefined
  const messageBreakdown = rawMb
    ? {
        userMessageTokens: num(rawMb.userMessageTokens),
        assistantMessageTokens: num(rawMb.assistantMessageTokens),
        toolCallTokens: num(rawMb.toolCallTokens),
        toolResultTokens: num(rawMb.toolResultTokens),
        attachmentTokens: num(rawMb.attachmentTokens),
        unattributedTokens: num(rawMb.unattributedTokens),
        toolCallsByType: (Array.isArray(rawMb.toolCallsByType) ? rawMb.toolCallsByType.filter(isObj) : [])
          .map(t => ({ name: str(t.name) ?? '', callTokens: num(t.callTokens), resultTokens: num(t.resultTokens) }))
          .filter(t => t.name),
        attachmentsByType: named(rawMb.attachmentsByType),
      }
    : undefined

  return {
    ...(str(body.model) && { model: str(body.model) }),
    hasDetails: Array.isArray(body.systemPromptSections) || Array.isArray(body.systemTools),
    categories,
    systemPromptSections: named(body.systemPromptSections),
    systemTools: named(body.systemTools).sort((a, b) => b.tokens - a.tokens),
    deferredBuiltinTools: (Array.isArray(body.deferredBuiltinTools) ? body.deferredBuiltinTools.filter(isObj) : [])
      .map(t => ({ name: str(t.name) ?? '', tokens: num(t.tokens), isLoaded: t.isLoaded === true }))
      .filter(t => t.name),
    mcpTools: (Array.isArray(body.mcpTools) ? body.mcpTools.filter(isObj) : [])
      .map(t => ({
        name: str(t.name) ?? '',
        serverName: str(t.serverName) ?? '',
        tokens: num(t.tokens),
        isLoaded: t.isLoaded === true,
      }))
      .filter(t => t.name)
      .sort((a, b) => b.tokens - a.tokens),
    mcpInstructions: (Array.isArray(body.mcpInstructions) ? body.mcpInstructions.filter(isObj) : [])
      .map(m => ({ serverName: str(m.serverName) ?? '', tokens: num(m.tokens) }))
      .filter(m => m.serverName && m.tokens > 0),
    memoryFiles: (Array.isArray(body.memoryFiles) ? body.memoryFiles.filter(isObj) : [])
      .map(m => ({ path: str(m.path) ?? '', type: str(m.type) ?? '', tokens: num(m.tokens) }))
      .filter(m => m.path),
    agents: (Array.isArray(body.agents) ? body.agents.filter(isObj) : [])
      .map(a => ({ agentType: str(a.agentType) ?? '', source: str(a.source) ?? '', tokens: num(a.tokens) }))
      .filter(a => a.agentType)
      .sort((a, b) => b.tokens - a.tokens),
    ...(skills && { skills }),
    ...(messageBreakdown && { messageBreakdown }),
    ...(usageOf(body.apiUsage) && { apiUsage: usageOf(body.apiUsage) }),
  }
}

/** Removes a rewound prompt and everything after it. */
export function rewindTo(state: ChatState, userId: string, note: string): ChatState {
  const index = state.items.findIndex(i => i.id === userId)
  if (index === -1) return state
  const point = state.rewindPoints?.indexOf(userId) ?? -1
  return {
    ...state,
    items: [...state.items.slice(0, index), { kind: 'note', id: `note-${userId}`, text: note }],
    notice: undefined,
    ...(point !== -1 && { rewindPoints: state.rewindPoints!.slice(0, point) }),
  }
}

function imageDataUrl(part: Json): string | undefined {
  const source = isObj(part.source) ? part.source : undefined
  if (source?.type !== 'base64') return undefined
  const type = str(source.media_type)
  const data = str(source.data)
  return type && data ? `data:${type};base64,${data}` : undefined
}

export function removeApproval(
  state: ChatState,
  requestId: string,
): ChatState {
  return {
    ...state,
    approvals: state.approvals.filter(a => a.requestId !== requestId),
  }
}

export function addError(state: ChatState, text: string): ChatState {
  return {
    ...state,
    busy: false,
    items: [
      ...state.items,
      { kind: 'error', id: `error-${state.items.length}`, text },
    ],
  }
}

const SYNTHETIC_MODEL = '<synthetic>'

function tag(text: string, name: string): string | undefined {
  return new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]
}

/** `<local-command-stdout>` / `-stderr` of a local slash command, if the text is one. */
export function localCommandOutput(text: string): { text: string; isError?: true } | undefined {
  if (!/^\s*<local-command-std(out|err)>/.test(text)) return undefined
  const stderr = tag(text, 'local-command-stderr')?.trim()
  if (stderr) return { text: stderr, isError: true }
  return { text: tag(text, 'local-command-stdout')?.trim() ?? '' }
}

/** `/name args` of a slash command the user typed, as the transcript records it. */
export function commandInput(text: string): string | undefined {
  const name = tag(text, 'command-name')?.trim()
  if (!name) return undefined
  const args = tag(text, 'command-args')?.trim()
  return `${name.startsWith('/') ? name : `/${name}`}${args ? ` ${args}` : ''}`
}

const TEAMMATE_MESSAGE =
  /<teammate-message\s+teammate_id="([^"]+)"(?:\s+color="([^"]+)")?(?:\s+summary="([^"]+)")?>\n?([\s\S]*?)\n?<\/teammate-message>/g

/** The teammate messages a prompt delivers to the lead, if it is one. */
export function teammateMessages(
  text: string,
  id: string,
): Extract<Item, { kind: 'teammate' }>[] {
  return [...text.matchAll(TEAMMATE_MESSAGE)].map((m, i) => ({
    kind: 'teammate',
    id: `${id}-${i}`,
    from: m[1]!,
    ...(m[2] && { color: m[2] }),
    ...(m[3] && { summary: m[3] }),
    text: m[4]!,
  }))
}

// The whole text must be one wrapper, so a prompt that merely mentions the tag stays the person's own.
const CHANNEL_MESSAGE = /^<channel\s+source="([^"]+)"([^>]*)>\n?([\s\S]*?)\n?<\/channel>\s*$/

// The transcript keeps the lines the model reads around it ("Another Claude session sent a message:").
// Another session's message, or (`agent-message`) one a sibling worker sent with SendMessage.
const PEER_MESSAGE = /^(?:[^<\n]*\n)?<(cross-session-message|agent-message)([^>]*)>\n?([\s\S]*?)\n?<\/\1>/

/** A message from a peer session, named by its `from-name` (or address). */
export function peerMessage(text: string, id: string): Extract<Item, { kind: 'peer' }> | undefined {
  const m = PEER_MESSAGE.exec(text.trim())
  if (!m) return undefined
  const attr = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(m[2] ?? '')?.[1]
  return { kind: 'peer', id, from: unescapeAttr(attr('from-name') ?? attr('from') ?? '?'), text: m[3] ?? '' }
}

/**
 * A hook outcome the TUI shows as a line: a block (exit code 2, or a JSON
 * `decision: block` / `permissionDecision: deny`), a failure, or a hook's
 * `systemMessage`. Stop hooks have their own summary there, so none here.
 */
export function hookEvent(raw: Json, id: string): Extract<Item, { kind: 'event' }> | undefined {
  const event = str(raw.hook_event) ?? ''
  if (event === 'Stop' || event === 'SubagentStop') return undefined
  // A PreToolUse block is the tool's error result; its card shows the line (see hookBlock).
  const toolBlock = event === 'PreToolUse'
  const hook = str(raw.hook_name) ?? event
  const detail = (text: string | undefined) => text?.trim().split('\n')[0]?.slice(0, 300) ?? ''
  const blocked = (reason: string | undefined) => {
    const why = detail(reason)
    return { kind: 'event' as const, id, key: why ? ('hookBlockedWhy' as const) : ('hookBlocked' as const), vars: { hook, why }, tone: 'error' as const }
  }
  if (raw.exit_code === 2) return toolBlock ? undefined : blocked(str(raw.stderr) || str(raw.stdout))
  if (raw.outcome === 'error') return { kind: 'event', id, key: 'hookError', vars: { hook }, tone: 'error' }
  if (raw.outcome !== 'success') return undefined
  let json: Json = {}
  try {
    const out = (str(raw.stdout) ?? '').trim()
    const parsed: unknown = out.startsWith('{') ? JSON.parse(out) : undefined
    if (isObj(parsed)) json = parsed
  } catch {
    return undefined
  }
  const specific = isObj(json.hookSpecificOutput) ? json.hookSpecificOutput : {}
  if (json.decision === 'block' || specific.permissionDecision === 'deny') {
    return toolBlock ? undefined : blocked(str(json.reason) ?? str(specific.permissionDecisionReason))
  }
  if (json.continue === false) return { kind: 'event', id, key: 'hookStopped', vars: { hook, why: detail(str(json.stopReason)) }, tone: 'warn' }
  const says = detail(str(json.systemMessage))
  return says ? { kind: 'event', id, key: 'hookSays', vars: { hook, why: says } } : undefined
}

/** A tool call a PreToolUse hook blocked: its error result is `PreToolUse:Bash hook error: [command]: reason`. */
export function hookBlock(result: string): { hook: string; why: string } | undefined {
  const m = /^(PreToolUse:\S+) hook error: (?:\[[^\]\n]*\]: )?(.*)/.exec(result.trim())
  return m ? { hook: m[1]!, why: m[2]!.trim().slice(0, 300) } : undefined
}

const unescapeAttr = (value: string) =>
  value.replace(/&(quot|apos|lt|gt|amp);/g, (_, name: string) => ({ quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' })[name]!)

// The engine's escape of a closing tag inside the text: an opening bracket (or lookalike) gets a backslash.
const ESCAPED_CLOSE = /([<\uFF1C\uFE64\u2329\u27E8\u3008\u2039\u02C2\u1438\u276C\u276E\u2770\u29FC\u226E\u227A\u22D6])\\(?=[^A-Za-z0-9_-]*[/\uFF0F\u2215\u2044][^A-Za-z0-9_-]*channel)/giu

/** A channel message, with the server's leaf name (`plugin:telegram:telegram` → `telegram`) as its source. */
export function channelMessage(text: string, id: string): Extract<Item, { kind: 'channel' }> | undefined {
  const m = CHANNEL_MESSAGE.exec(text)
  if (!m) return undefined
  const source = unescapeAttr(m[1]!)
  const user = /\buser="([^"]+)"/.exec(m[2] ?? '')?.[1]
  return {
    kind: 'channel',
    id,
    source: source.slice(source.lastIndexOf(':') + 1),
    ...(user !== undefined && { user: unescapeAttr(user) }),
    text: (m[3] ?? '').replace(ESCAPED_CLOSE, '$1'),
  }
}

/** A task ended; `n` counts its endings (a resumed task can end again), `durationMs` is that run's own time. */
export type TaskNote = {
  taskId: string
  status: string
  afterId?: string
  n: number
  durationMs?: number
  toolUseId?: string
  runId?: string
  /** Undefined is unknown; null is an explicitly direct worker. */
  parentTaskId?: string | null
  /** A matching legacy local_agent start omitted depth and named its launching tool. */
  legacyProjectToolId?: string
  /** An XML report actually read in this transcript, including explicit fallback to the coordinator. */
  inTranscript?: true
  /** The producer explicitly sent an owned task's report to the main thread. */
  notificationToMain?: true
}

type TaskStartScope = Pick<TaskNote, 'parentTaskId' | 'legacyProjectToolId'>
const taskRunKey = (taskId: string, runId: string) => JSON.stringify([taskId, runId])

/** Match by run identity when available; legacy XML needs corroborating evidence. */
export function sameTaskEnding(a: TaskNote, b: TaskNote, strict = false): boolean {
  if (a.taskId !== b.taskId) return false
  if (a.runId && b.runId) return a.runId === b.runId
  const status = (s: string) => s === 'killed' ? 'stopped' : s
  if (status(a.status) !== status(b.status)) return false
  if (strict && (!a.toolUseId || a.toolUseId !== b.toolUseId)) return false
  if (a.toolUseId && b.toolUseId && a.toolUseId !== b.toolUseId) return false
  if (a.durationMs !== undefined && b.durationMs !== undefined) return a.durationMs === b.durationMs
  return strict || a.n === b.n
}

/** Preserve the ordinary chat's transcript-first replay behavior, using each copy at most once. */
export function mergeTaskNotes(notes: TaskNote[]): TaskNote[] {
  const out: TaskNote[] = []
  const paired = new Set<TaskNote>()
  for (const note of notes) {
    const i = out.findIndex(old => !paired.has(old) && old.inTranscript !== note.inTranscript && sameTaskEnding(old, note))
    if (i < 0) out.push(note)
    else {
      const old = out[i]!
      const log = note.inTranscript ? note : old
      const live = note.inTranscript ? old : note
      const merged = { ...live, ...log, n: old.n }
      out[i] = merged
      paired.add(merged)
    }
  }
  return out
}

/** Keep transcript records and SDK endings separate until the destination is known. */
function addNote(state: ChatState, source: 'sys' | 'log', key: string, note: Omit<TaskNote, 'n' | 'afterId'>): Partial<ChatState> {
  const prefix = `${source}\n${note.taskId}\n`
  if (state.noteKeys.includes(prefix + key)) return {}
  const n = state.noteKeys.filter(k => k.startsWith(prefix)).length + 1
  return {
    noteKeys: [...state.noteKeys, prefix + key],
    taskNotes: [...state.taskNotes, { ...note, n, afterId: state.items.at(-1)?.id }],
  }
}

function noteStarted(state: ChatState, raw: Json): Partial<ChatState> {
  const taskId = str(raw.task_id)
  const runId = str(raw.run_id)
  if (!taskId || !runId) return {}
  const parentTaskId = str(raw.parent_task_id)
  const tool = str(raw.tool_use_id)
  const scope: TaskStartScope = parentTaskId ? { parentTaskId }
    : raw.task_type !== 'local_agent' ? {}
    : raw.parent_task_id === null || raw.spawn_depth === 1 ? { parentTaskId: null }
    : raw.spawn_depth === undefined && tool ? { legacyProjectToolId: tool }
    : {}
  return {
    taskStarts: { ...state.taskStarts, [taskRunKey(taskId, runId)]: scope },
    taskNotes: state.taskNotes.map(note => note.taskId === taskId && note.runId === runId && note.parentTaskId === undefined
      ? { ...note, ...scope } : note),
  }
}

function noteEnded(state: ChatState, raw: Json): Partial<ChatState> {
  const taskId = str(raw.task_id)
  const status = str(raw.status)
  if (!taskId || raw.waiting === true || !status || !['completed', 'failed', 'stopped', 'killed'].includes(status)) return {}
  const duration = isObj(raw.usage) ? raw.usage.duration_ms : undefined
  const runId = str(raw.run_id)
  const toolUseId = str(raw.tool_use_id)
  const parent = raw.parent_task_id === null ? null : str(raw.parent_task_id)
  const scope = parent !== undefined ? { parentTaskId: parent }
    : runId ? state.taskStarts[taskRunKey(taskId, runId)] : undefined
  return addNote(state, 'sys', runId ?? str(raw.uuid) ?? status, {
    taskId, status, ...scope,
    ...(runId && { runId }),
    ...(toolUseId && { toolUseId }),
    ...(raw.notification_to_main === true && { notificationToMain: true }),
    ...(typeof duration === 'number' && duration > 0 && { durationMs: duration }),
  })
}

const NOTIFICATION = /^<task-notification>[\s\S]*<\/task-notification>$/

/** A `<task-notification>` this transcript's owner read, including notifications rerouted to main. */
function noteFromLog(state: ChatState, text: string, uuid: string): Partial<ChatState> | undefined {
  if (!NOTIFICATION.test(text.trim())) return undefined
  const tag = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1]?.trim()
  const taskId = tag('task-id')
  const status = tag('status')
  if (!taskId || !status || tag('summary')?.endsWith('is waiting on its own background work')) return {}
  const duration = Number(tag('duration_ms'))
  const toolUseId = tag('tool-use-id')
  const runId = tag('run-id')
  return addNote(state, 'log', runId || uuid, {
    taskId, status, inTranscript: true,
    ...(runId && { runId }),
    ...(toolUseId && { toolUseId }),
    ...(Number.isFinite(duration) && duration > 0 && { durationMs: duration }),
  })
}

export function reduce(state: ChatState, raw: unknown): ChatState {
  if (!isObj(raw)) return state
  // Subagent traffic (parent_tool_use_id set) belongs to the Agents panel.
  if (raw.parent_tool_use_id) return state
  // What the turn did not take runs as the next turn; its echo comes only after that turn's first reply.
  if (raw.type === 'result' && state.queued.length) {
    const ended = reduce({ ...state, queued: [] }, raw)
    return state.queued.reduce((s, q) => addUserMessage(s, q.text, q.images, q.id), ended)
  }

  if (state.retry && (raw.type === 'stream_event' || raw.type === 'assistant' || raw.type === 'result')) {
    state = { ...state, retry: undefined }
  }
  if (state.suggestion && (raw.type === 'stream_event' || raw.type === 'assistant')) {
    state = { ...state, suggestion: undefined }
  }
  if (raw.type === 'system') {
    const mods = reduceModsMessage(state.mods, raw)
    if (mods) return { ...state, mods }
  }
  switch (raw.type) {
    case 'conversation_reset':
      return state.suggestion ? { ...state, suggestion: undefined } : state
    case 'system':
      if (raw.subtype === 'conversation_reset') {
        return state.suggestion ? { ...state, suggestion: undefined } : state
      }
      // A page that attaches mid-turn learns from this that the turn is still running (its result ends it).
      if (raw.subtype === 'session_state_changed') {
        return raw.state === 'running' ? { ...state, busy: true, suggestion: undefined } : state
      }
      if (raw.subtype === 'api_retry') {
        return {
          ...state,
          retry: {
            attempt: typeof raw.attempt === 'number' ? raw.attempt : 1,
            max: typeof raw.max_retries === 'number' ? raw.max_retries : 0,
            delayMs: typeof raw.retry_delay_ms === 'number' ? raw.retry_delay_ms : 0,
            at: Date.now(),
            ...(typeof raw.error_status === 'number' && { status: raw.error_status }),
          },
        }
      }
      if (raw.subtype === 'hook_response' || raw.subtype === 'hook_notice') {
        const id = str(raw.uuid) ?? `hook-${state.items.length}`
        const item = state.items.some(i => i.id === id) ? undefined : hookEvent(raw, id)
        return item ? { ...state, items: [...state.items, item] } : state
      }
      if (raw.subtype === 'scheduled_task_fire' || raw.subtype === 'ui_log') {
        const id = str(raw.uuid) ?? `event-${state.items.length}`
        if (state.items.some(i => i.id === id)) return state
        const item: Item =
          raw.subtype === 'ui_log'
            ? { kind: 'event', id, key: 'modLog', vars: { plugin: str(raw.plugin) ?? '', text: str(raw.text) ?? '' } }
            : { kind: 'event', id, key: 'cronFired', vars: { time: new Date(str(raw.timestamp) ?? Date.now()).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) } }
        return { ...state, items: [...state.items, item] }
      }
      if (raw.subtype === 'compact_boundary') {
        const meta = isObj(raw.compact_metadata) ? raw.compact_metadata : {}
        const id = str(raw.uuid) ?? `compact-${state.items.length}`
        if (state.items.some(i => i.id === id)) return state
        const at = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : Date.now()
        // The mark stands for a typed `/compact`, as the `※` line does for `/recap`.
        const last = state.items.at(-1)
        const typed = last?.kind === 'user' && isCompactCommand(last.text)
        return {
          ...state,
          items: [
            ...(typed ? state.items.slice(0, -1) : state.items),
            {
              kind: 'compact',
              id,
              trigger: str(meta.trigger) ?? 'manual',
              ...(typeof meta.pre_tokens === 'number' && { preTokens: meta.pre_tokens }),
              ...(typeof meta.post_tokens === 'number' && { postTokens: meta.post_tokens }),
              ...(Number.isFinite(at) && { at }),
            },
          ],
        }
      }
      if (raw.subtype === 'goal_state_changed') return reduceGoal(state, raw)
      // The engine changed the mode itself: an approval's setMode suggestion, an approved plan.
      if (raw.subtype === 'status' && typeof raw.permissionMode === 'string') {
        return { ...state, permissionMode: raw.permissionMode }
      }
      if (raw.subtype !== 'init') {
        const tasks = reduceTasks(state.tasks, raw)
        const notes = raw.subtype === 'task_started' ? noteStarted(state, raw)
          : raw.subtype === 'task_notification' ? noteEnded(state, raw) : undefined
        return tasks === state.tasks && !notes ? state : { ...state, tasks, ...notes }
      }
      return {
        ...state,
        env: {
          ...state.env,
          ...withoutUndefined({
            version: str(raw.claude_code_version),
            mcpServers: Array.isArray(raw.mcp_servers)
              ? raw.mcp_servers.filter(isObj).map(m => ({ name: str(m.name) ?? '', status: str(m.status) ?? '' }))
              : undefined,
            skills: Array.isArray(raw.skills) ? raw.skills.filter(s => typeof s === 'string') : undefined,
            plugins: Array.isArray(raw.plugins)
              ? raw.plugins
                  .filter(isObj)
                  // Built-in mods (`agents-md@builtin`) are counted under Mods, not installed plugins.
                  .filter(p => !str(p.source)?.endsWith('@builtin'))
                  .map(p => ({ name: str(p.name) ?? '', path: str(p.path) ?? '' }))
              : undefined,
            apiKeySource: str(raw.apiKeySource),
          }),
        },
        model: str(raw.model) ?? state.model,
        cwd: str(raw.cwd) ?? state.cwd,
        permissionMode: str(raw.permissionMode) ?? state.permissionMode,
        terminalCommands: Array.isArray(raw.terminal_slash_commands)
          ? raw.terminal_slash_commands.filter(c => typeof c === 'string')
          : state.terminalCommands,
      }

    case 'stream_event':
      return isObj(raw.event) ? reduceStreamEvent(state, raw.event) : state

    case 'assistant': {
      const message = isObj(raw.message) ? raw.message : {}
      const id = str(message.id) ?? `assistant-${state.items.length}`
      const content = Array.isArray(message.content) ? message.content : []
      // A reloaded transcript gives thinking time as `thinking_ms` (src/web/history.ts).
      const thinkingMs = typeof raw.thinking_ms === 'number' ? raw.thinking_ms : undefined
      const blocks = content
        .filter(isObj)
        .map(blockFromContent)
        .filter((b): b is Block => b !== undefined)
        .map(b => (b.kind === 'thinking' && thinkingMs !== undefined ? { ...b, ms: thinkingMs } : b))
      // `<synthetic>` messages come from the CLI, not the model: API errors
      // and local command output.
      if (message.model === SYNTHETIC_MODEL) {
        const text = blocks
          .map(b => (b.kind === 'text' ? b.text : ''))
          .join('\n')
          .trim()
        if (!text || state.items.some(i => i.id === id)) return state
        if (raw.error !== undefined || raw.isApiErrorMessage === true) {
          return { ...state, items: [...state.items, { kind: 'error', id, text }] }
        }
        return addLocal(state, { kind: 'local', id, text })
      }
      const existing = state.items.find(
        (i): i is Extract<Item, { kind: 'assistant' }> =>
          i.kind === 'assistant' && i.id === id,
      )
      // A tab that attaches after the reply was written gets it both from the transcript and from the held lines.
      const part = str(raw.uuid)
      if (part && existing?.parts?.includes(part)) return state
      const parts = part ? [...(existing?.parts ?? []), part] : existing?.parts
      const usage = maxUsage(existing?.usage, usageOf(message.usage))
      if (existing?.streamed) {
        // The streamed copy already has the text; take the final tool input.
        let next = state
        for (const block of blocks) {
          if (block.kind === 'tool') {
            next = mapTool(next, block.id, b => ({ ...b, input: block.input }))
          }
        }
        return usage ? updateLastAssistant(next, id, item => ({ ...item, usage })) : next
      }
      if (existing) {
        return updateLastAssistant(state, id, item => ({
          ...item,
          blocks: [...item.blocks, ...blocks],
          parts,
          ...(usage && { usage }),
        }))
      }
      return {
        ...state,
        items: [
          ...state.items,
          {
            kind: 'assistant',
            id,
            model: str(message.model),
            streamed: false,
            blocks,
            ...(parts && { parts }),
            ...(usage && { usage }),
          },
        ],
      }
    }

    case 'user': {
      const message = isObj(raw.message) ? raw.message : {}
      const content = Array.isArray(message.content) ? message.content : []
      let next = state
      const uuid = str(raw.uuid)
      // The echo of a message this page sent is already shown; teammate messages are numbered under the uuid.
      const echo = uuid !== undefined && state.items.some(i => i.id === uuid || i.id === `${uuid}-0`)
      const compact = next.items.findLast(i => i.kind === 'compact')
      if (
        compact?.kind === 'compact' &&
        compact.summary === undefined &&
        (raw.isCompactSummary === true || COMPACT_SUMMARY.test(contentText(message.content)))
      ) {
        return {
          ...next,
          items: next.items.map(i => (i === compact ? { ...compact, summary: contentText(message.content) } : i)),
        }
      }
      const queued = uuid === undefined ? undefined : state.queued.find(q => q.id === uuid)
      if (raw.isQueued === true) {
        // The server's copy of a prompt that still waits behind the turn, for a page that reloaded.
        if (uuid === undefined || queued || echo) return state
        const images = content
          .map(part => (isObj(part) && part.type === 'image' ? imageDataUrl(part) : undefined))
          .filter((u): u is string => !!u)
        return queueUserMessage(state, contentText(message.content), uuid, images)
      }
      if (raw.isReplay === true && queued) {
        // Fed to the model between tool calls.
        const rest = { ...next, queued: next.queued.filter(q => q !== queued) }
        return addUserMessage(rest, queued.text, queued.images, queued.id)
      }
      if (raw.isReplay === true && !echo) {
        const at = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN
        if (next.startedAt === undefined && Number.isFinite(at)) next = { ...next, startedAt: at }
        const text = contentText(message.content)
        const images = content
          .map(part => (isObj(part) && part.type === 'image' ? imageDataUrl(part) : undefined))
          .filter((u): u is string => !!u)
        const itemId = uuid ?? `user-${next.items.length}`
        const fromTeammates = teammateMessages(text, itemId)
        const fromChannel = channelMessage(text, itemId)
        const fromPeer = peerMessage(text, itemId)
        const local = localCommandOutput(text)
        const command = commandInput(text)
        const notified = noteFromLog(next, text, itemId)
        if (notified) {
          next = { ...next, ...notified }
        } else if (/^\[Request interrupted by user( for tool use)?\]$/.test(text.trim())) {
          next = { ...next, items: [...next.items, { kind: 'note', id: itemId, text: '', key: 'interrupted' }] }
        } else if (fromTeammates.length) {
          next = { ...next, items: [...next.items, ...fromTeammates] }
        } else if (fromChannel) {
          next = { ...next, items: [...next.items, fromChannel] }
        } else if (fromPeer) {
          next = { ...next, items: [...next.items, fromPeer] }
        } else if (local) {
          if (local.text) next = addLocal(next, { kind: 'local', id: itemId, ...local })
        } else if (raw.isSynthetic === true) {
          // System-injected (a cron prompt): the TUI does not show it as typed.
        } else if (command !== undefined) {
          // A reloaded transcript has the `/compact` after its mark; the mark stands for it.
          const marked = isCompactCommand(command) && next.items.at(-1)?.kind === 'compact'
          if (!marked) next = { ...next, items: [...next.items, { kind: 'user', id: itemId, text: command }] }
        } else if (text || images.length) {
          next = {
            ...next,
            items: [
              ...next.items,
              {
                kind: 'user',
                id: uuid ?? `user-${next.items.length}`,
                text,
                ...(images.length && { images }),
              },
            ],
          }
        }
      }
      // Keep only the patch of a file edit's result; it also carries the whole file.
      const result = isObj(raw.tool_use_result) ? raw.tool_use_result : undefined
      const meta =
        result && (Array.isArray(result.structuredPatch) || result.type === 'create' || Array.isArray(result.files))
          ? {
              ...(typeof result.type === 'string' && { type: result.type }),
              ...(Array.isArray(result.structuredPatch) && { structuredPatch: result.structuredPatch }),
              // apply_patch: each file's patch; a deleted file keeps its old text, which is its diff.
              ...(Array.isArray(result.files) && {
                files: result.files.filter(isObj).map(({ originalFile, ...f }) => (f.type === 'delete' ? { ...f, originalFile } : f)),
              }),
            }
          : undefined
      const mcp: McpToolResult | undefined =
        result && (result.structuredContent !== undefined || isObj(result._meta))
          ? {
              ...(Array.isArray(result.content) && { content: result.content }),
              ...(result.structuredContent !== undefined && { structuredContent: result.structuredContent }),
              ...(isObj(result._meta) && { _meta: result._meta }),
            }
          : undefined
      for (const part of content) {
        if (!isObj(part) || part.type !== 'tool_result') continue
        const toolId = str(part.tool_use_id)
        if (!toolId) continue
        const text = toolResultText(part.content)
        // The engine wraps a failed call's message in `<tool_use_error>`; the TUI shows only what is inside.
        const unwrapped = part.is_error === true ? /^<tool_use_error>([\s\S]*)<\/tool_use_error>$/.exec(text.trim())?.[1] : undefined
        next = mapTool(next, toolId, b => ({
          ...b,
          result: unwrapped ?? text,
          isError: part.is_error === true,
          ...(meta && { meta }),
          ...(mcp && b.name.startsWith('mcp__') && { mcp }),
        }))
      }
      return next
    }

    case 'result': {
      if (typeof raw.total_cost_usd === 'number') {
        state = { ...state, costUsd: raw.total_cost_usd }
      }
      // The stream's replies carry the usage of each request's start; the result has the turn's whole.
      const turnUsage = usageOf(raw.usage)
      const lastReply = state.items.findLastIndex(i => i.kind === 'assistant')
      if (turnUsage && lastReply > state.items.findLastIndex(i => i.kind === 'user')) {
        const items = state.items.slice()
        items[lastReply] = { ...(items[lastReply] as Extract<Item, { kind: 'assistant' }>), turnUsage }
        state = { ...state, items }
      }
      const failed = raw.is_error === true || raw.subtype !== 'success'
      const next = {
        ...state,
        busy: false,
        // A background worker outlives the turn that started it, and so does its request.
        approvals: state.approvals.filter(a => a.agentId),
        streamingId: undefined,
        recapPending: undefined,
      }
      if (!failed) return next
      const all = Array.isArray(raw.errors) ? raw.errors.filter(e => typeof e === 'string') : []
      // QueryEngine prefixes errors with an internal `[ede_diagnostic]` line; an interrupted turn has nothing else.
      // One stopped before its prompt was admitted has no line at all, only the abort reason.
      const shown = all.filter(e => !e.startsWith('[ede_diagnostic]'))
      const aborted = raw.terminal_reason === 'aborted_streaming' || raw.terminal_reason === 'aborted_tools'
      if ((all.length || aborted) && !shown.length && !str(raw.result)) {
        return { ...next, items: [...next.items, { kind: 'note', id: `interrupted-${next.items.length}`, text: '', key: 'interrupted' }] }
      }
      const text = str(raw.result) || shown.join('\n') || String(raw.subtype)
      // An API error already arrived as its own message this turn.
      const lastUser = next.items.findLastIndex(i => i.kind === 'user')
      if (next.items.slice(lastUser + 1).some(i => i.kind === 'error' && i.text === text)) {
        return next
      }
      return addError(next, text)
    }

    case 'control_request': {
      const request = isObj(raw.request) ? raw.request : {}
      const requestId = str(raw.request_id)
      if (request.subtype !== 'can_use_tool' || !requestId) return state
      return {
        ...state,
        approvals: [
          ...state.approvals,
          {
            requestId,
            toolName: str(request.tool_name) ?? '',
            input: isObj(request.input) ? request.input : {},
            suggestions: Array.isArray(request.permission_suggestions)
              ? request.permission_suggestions
              : [],
            ...(str(request.tool_use_id) && { toolUseId: str(request.tool_use_id) }),
            ...(str(request.agent_id) && { agentId: str(request.agent_id) }),
          },
        ],
      }
    }

    case 'control_response':
      return reduceControlResponse(state, raw)

    // A request the session withdrew (or one its restarted process no longer has): its dialog goes.
    case 'control_cancel_request': {
      const requestId = str(raw.request_id)
      return requestId ? removeApproval(state, requestId) : state
    }

    case 'rate_limit_event': {
      const info = isObj(raw.rate_limit_info) ? raw.rate_limit_info : {}
      const type = str(info.rateLimitType) ?? 'unknown'
      return {
        ...state,
        rateLimits: {
          ...state.rateLimits,
          [type]: {
            type,
            ...(typeof info.utilization === 'number' && { utilization: info.utilization }),
            ...(typeof info.resetsAt === 'number' && { resetsAt: info.resetsAt }),
          },
        },
      }
    }

    case 'prompt_suggestion': {
      const text = str(raw.suggestion)?.trim()
      return text ? { ...state, suggestion: text } : state
    }

    default:
      return state
  }
}

// Requests the page sends carry an id prefix naming what the answer is for.
export const REQUEST_PREFIX = {
  initialize: 'web-init-',
  context: 'web-context-',
  mode: 'web-mode-',
  model: 'web-model-',
  interrupt: 'web-interrupt-',
  stopTask: 'web-stop-task-',
  taskMessage: 'web-task-message-',
  settings: 'web-settings-',
  usage: 'web-usage-',
  effort: 'web-effort-',
  status: 'web-status-',
  rewind: 'web-rewind-',
  rewindPoints: 'web-rwpoints-',
  cancelQueued: 'web-cancel-queued-',
  /** The Mods remote UI: attach, render, press, input, select. */
  mods: 'web-mods-',
  /** The sidebar dialogs' requests (mcp_status, reload_plugins…). */
  ext: 'web-ext-',
  background: 'web-bg-',
  apps: 'web-apps-',
  promptSuggestions: 'web-psug-',
} as const

export type Todo = { content: string; status: string; activeForm?: string }

/**
 * The todo list: the latest TodoWrite call's list, or, on sessions that plan
 * with TaskCreate / TaskUpdate instead, the tasks those calls left.
 */
const parsedToolInputCache = new WeakMap<Extract<Block, { kind: 'tool' }>, Record<string, unknown> | null>()

/** Parse a tool block's JSON input once once settled (`result !== undefined`), auto-GC'd with the block. */
export function parsedToolBlockInput(block: Extract<Block, { kind: 'tool' }>): Record<string, unknown> | undefined {
  const settled = block.result !== undefined
  if (settled && parsedToolInputCache.has(block)) {
    return parsedToolInputCache.get(block) ?? undefined
  }
  try {
    const parsed = JSON.parse(block.input) as unknown
    const obj = isObj(parsed) ? parsed : null
    if (settled) parsedToolInputCache.set(block, obj)
    return obj ?? undefined
  } catch {
    if (settled) parsedToolInputCache.set(block, null)
    return undefined
  }
}

export function currentTodos(items: Item[]): Todo[] {
  let todos: (Todo & { id?: string })[] = []
  for (const item of items) {
    if (item.kind !== 'assistant') continue
    for (const block of item.blocks) {
      if (
        block?.kind !== 'tool' ||
        block.isError ||
        (block.name !== 'TodoWrite' && block.name !== 'TaskCreate' && block.name !== 'TaskUpdate')
      ) {
        continue
      }
      const input = parsedToolBlockInput(block)
      if (!input) continue
      if (block.name === 'TodoWrite' && Array.isArray(input.todos)) {
        todos = input.todos.filter(isObj).map(t => ({
          content: str(t.content) ?? '',
          status: str(t.status) ?? 'pending',
          ...(str(t.activeForm) && { activeForm: str(t.activeForm) }),
        }))
      } else if (block.name === 'TaskCreate') {
        const id = /^Task #(\S+) created/.exec(block.result ?? '')?.[1]
        if (!id) continue
        todos.push({ id, content: str(input.subject) ?? '', status: 'pending', ...(str(input.activeForm) && { activeForm: str(input.activeForm) }) })
      } else if (block.name === 'TaskUpdate' && block.result !== undefined) {
        const status = str(input.status)
        if (status === 'deleted') {
          todos = todos.filter(t => t.id !== str(input.taskId))
          continue
        }
        todos = todos.map(t =>
          t.id === str(input.taskId)
            ? {
                ...t,
                ...(status && { status }),
                ...(str(input.subject) && { content: str(input.subject) }),
                ...(str(input.activeForm) && { activeForm: str(input.activeForm) }),
              }
            : t,
        )
      }
    }
  }
  return todos.map(t => ({ content: t.content, status: t.status, ...(t.activeForm && { activeForm: t.activeForm }) }))
}

/** Whether the session plans with the shared task list (TaskCreate), which others can change. */
export function usesTaskList(items: Item[]): boolean {
  return items.some(item => item.kind === 'assistant' && item.blocks.some(block => block.kind === 'tool' && block.name === 'TaskCreate'))
}

/** The `get_task_list` reply as todos, in task id order; undefined when it is not one. */
export function taskListTodos(body: unknown): Todo[] | undefined {
  if (!isObj(body) || !Array.isArray(body.tasks)) return undefined
  return body.tasks
    .filter(isObj)
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map(t => ({
      content: str(t.subject) ?? '',
      status: str(t.status) ?? 'pending',
      ...(str(t.activeForm) && { activeForm: str(t.activeForm) }),
    }))
}

/** The team the lead created (TeamCreate `team_name`), if any. */
export function teamName(items: Item[]): string | undefined {
  for (const item of items) {
    if (item.kind !== 'assistant') continue
    for (const block of item.blocks) {
      if (block?.kind !== 'tool' || block.name !== 'TeamCreate') continue
      const name = parsedToolBlockInput(block)?.team_name
      if (typeof name === 'string' && name) return name
    }
  }
  return undefined
}

/** Settings `hooks` ({ Event: [{ matcher, hooks: [{ command, timeout }] }] }) as flat rows. */
function hooksFrom(raw: unknown): Hook[] {
  if (!isObj(raw)) return []
  return Object.entries(raw).flatMap(([event, matchers]) =>
    (Array.isArray(matchers) ? matchers : []).filter(isObj).flatMap(m =>
      (Array.isArray(m.hooks) ? m.hooks : []).filter(isObj).map(h => ({
        event,
        matcher: str(m.matcher) ?? '',
        command: str(h.command) ?? str(h.prompt) ?? str(h.type) ?? '',
        ...(typeof h.timeout === 'number' && { timeout: h.timeout }),
      })),
    ),
  )
}

function parseCommands(list: unknown[]): SlashCommand[] {
  return list
    .filter(isObj)
    .map(c => ({
      name: str(c.name) ?? '',
      description: str(c.description) ?? '',
      argumentHint: str(c.argumentHint) ?? '',
      ...(Array.isArray(c.aliases) && {
        aliases: c.aliases.filter(a => typeof a === 'string'),
      }),
    }))
    .filter(c => c.name)
}

function reduceControlResponse(state: ChatState, raw: Json): ChatState {
  const response = isObj(raw.response) ? raw.response : {}
  const id = str(response.request_id) ?? ''
  if (response.subtype === 'error') {
    if (
      id.startsWith(REQUEST_PREFIX.mode) ||
      id.startsWith(REQUEST_PREFIX.model) ||
      id.startsWith(REQUEST_PREFIX.effort)
    ) {
      return { ...state, notice: str(response.error) ?? 'Request failed' }
    }
    return state
  }
  const body = isObj(response.response) ? response.response : {}
  // The panes a page that attached late (a reload) asked for.
  if (id.startsWith(REQUEST_PREFIX.mods) && Array.isArray(body.panes)) {
    return { ...state, mods: reduceModsMessage(state.mods, { ...body, subtype: 'ui_panes' }) ?? state.mods }
  }
  if (id.startsWith(REQUEST_PREFIX.mods) && Array.isArray(body.surfaces) && !state.mods.attached) {
    return { ...state, mods: { ...state.mods, attached: true } }
  }
  // A plugins dialog's reload_plugins or apply_session_config answers with current commands, plugins and MCP statuses.
  if (id.startsWith(REQUEST_PREFIX.ext) && Array.isArray(body.commands) && Array.isArray(body.plugins)) {
    return {
      ...state,
      commands: parseCommands(body.commands),
      env: {
        ...state.env,
        plugins: body.plugins
          .filter(isObj)
          .filter(p => !str(p.source)?.endsWith('@builtin'))
          .map(p => ({ name: str(p.name) ?? '', path: str(p.path) ?? '' })),
        ...(Array.isArray(body.mcpServers) && {
          mcpServers: body.mcpServers
            .filter(isObj)
            .map(m => ({ name: str(m.name) ?? '', status: str(m.status) ?? '' })),
        }),
      },
    }
  }
  // A hot-reloaded reload_auth answers with the new provider's models, active model and account.
  if (id.startsWith(REQUEST_PREFIX.ext) && Array.isArray(body.models)) {
    const account = isObj(body.account) ? body.account : undefined
    return {
      ...state,
      models: parseModels(body.models),
      model: str(body.model) ?? state.model,
      env: {
        ...state.env,
        ...(account && {
          account: withoutUndefined({
            email: str(account.email),
            subscriptionType: str(account.subscriptionType),
            apiKeySource: str(account.apiKeySource),
            apiProvider: str(account.apiProvider),
          }),
        }),
      },
    }
  }
  if (id.startsWith(REQUEST_PREFIX.initialize)) {
    const commands = Array.isArray(body.commands) ? parseCommands(body.commands) : []
    const account = isObj(body.account) ? body.account : undefined
    return {
      ...state,
      models: parseModels(body.models),
      commands,
      env: {
        ...state.env,
        account: account
          ? withoutUndefined({
              email: str(account.email),
              subscriptionType: str(account.subscriptionType),
              apiKeySource: str(account.apiKeySource),
              apiProvider: str(account.apiProvider),
            })
          : undefined,
        ...withoutUndefined({
          version: str(body.claude_code_version),
        }),
      },
    }
  }
  if (id.startsWith(REQUEST_PREFIX.settings)) {
    const effective = isObj(body.effective) ? body.effective : {}
    const applied = isObj(body.applied) ? body.applied : {}
    const promptSuggestions = effective.promptSuggestionEnabled !== false
    return {
      ...state,
      // A reattached page is sent the session's first init; `applied` has the model in use now.
      model: str(applied.model) ?? state.model,
      // null: the session sends no effort (the model's own default), so none is shown.
      effort: applied.effort === null ? undefined : (str(applied.effort) ?? state.effort),
      contextWindow:
        applied.autoCompactWindow === null
          ? null
          : typeof applied.autoCompactWindow === 'number'
            ? applied.autoCompactWindow
            : state.contextWindow,
      ...(!promptSuggestions && { suggestion: undefined }),
      env: {
        ...state.env,
        uiName: str(effective.uiName),
        hooks: hooksFrom(effective.hooks),
        planMode: effective.planModeAvailable === true,
        promptSuggestions,
      },
    }
  }
  if (id.startsWith(REQUEST_PREFIX.context)) {
    const context = contextUsage(body)
    if (context) {
      return {
        ...state,
        context,
        contextDetail: contextDetail(body),
        contextPercent: context.percent,
      }
    }
    return typeof body.percentUsed === 'number'
      ? { ...state, contextPercent: body.percentUsed }
      : state
  }
  if (id.startsWith(REQUEST_PREFIX.rewindPoints)) {
    return { ...state, rewindPoints: Array.isArray(body.uuids) ? body.uuids.filter(u => typeof u === 'string') : [] }
  }
  if (id.startsWith(REQUEST_PREFIX.apps)) {
    const apps = Array.isArray(body.apps) ? body.apps.filter(isObj) : []
    const codexApps = apps.flatMap(app =>
      app.enabled !== false && typeof app.mentionName === 'string'
        ? [{ mention: app.mentionName, name: str(app.name) ?? app.mentionName, description: str(app.description) }]
        : [],
    )
    return { ...state, env: { ...state.env, codexApps } }
  }
  if (id.startsWith(REQUEST_PREFIX.mode)) {
    return { ...state, notice: undefined, permissionMode: str(body.mode) ?? state.permissionMode }
  }
  if (id.startsWith(REQUEST_PREFIX.model)) return { ...state, notice: undefined }
  return state
}

export function setLocal(
  state: ChatState,
  patch: Partial<Pick<ChatState, 'permissionMode' | 'model' | 'notice' | 'effort' | 'contextWindow' | 'suggestion'>>,
): ChatState {
  return { ...state, ...patch }
}

/**
 * The server ends a session's socket with 1000 (process exited), 1008 (attach refused) or 1011
 * (process failed); any other close is the connection dropping while the session may still run.
 */
export function isConnectionDrop(code: number): boolean {
  return code !== 1000 && code !== 1008 && code !== 1011
}

/** Control requests the page cannot answer yet get an error, so the session never waits on them. */
export function unsupportedControlResponse(raw: unknown): Json | undefined {
  if (!isObj(raw) || raw.type !== 'control_request') return undefined
  const request = isObj(raw.request) ? raw.request : {}
  const requestId = str(raw.request_id)
  if (!requestId || request.subtype === 'can_use_tool') return undefined
  if ((MOD_ANSWERS as readonly unknown[]).includes(request.subtype)) return undefined
  return {
    type: 'control_response',
    response: {
      subtype: 'error',
      request_id: requestId,
      error: `Unsupported control request: ${String(request.subtype)}`,
    },
  }
}

export type ApprovalChoice = 'allow' | 'always' | 'deny'

export function permissionResponse(
  approval: Approval,
  choice: ApprovalChoice,
  extra?: ApprovalExtra,
): Json {
  const response =
    choice === 'deny'
      ? {
          behavior: 'deny',
          message: extra?.message ?? 'The user denied this tool use.',
          // The session's own tool: the turn stops, like the TUI's "No", so the
          // user's next message says what to do instead. A worker's goes on.
          ...(!approval.agentId && { interrupt: true }),
        }
      : {
          behavior: 'allow',
          updatedInput: extra?.updatedInput ?? approval.input,
          ...(choice === 'always' && approvalUpdates(approval).length
            ? { updatedPermissions: approvalUpdates(approval) }
            : {}),
        }
  return {
    type: 'control_response',
    response: { subtype: 'success', request_id: approval.requestId, response },
  }
}

/** A random v4 UUID; crypto.randomUUID needs a secure context. */
export function newUuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const hex = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * `images` are `data:image/…;base64,…` URLs, sent as image blocks. `uuid`
 * lets the page recognise the session's echo of this message.
 */
export function userMessage(text: string, images: string[] = [], uuid?: string): Json {
  const blocks = images.flatMap(url => {
    const match = /^data:(image\/[\w+.-]+);base64,(.*)$/.exec(url)
    return match
      ? [{ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } }]
      : []
  })
  return {
    type: 'user',
    session_id: '',
    parent_tool_use_id: null,
    ...(uuid && { uuid }),
    message: {
      role: 'user',
      content: [...blocks, ...(text ? [{ type: 'text', text }] : [])],
    },
  }
}

export function controlRequest(
  id: string,
  request: Record<string, unknown>,
): Json {
  return { type: 'control_request', request_id: id, request }
}
