import type { HistoryItem, SessionSettings } from './api'
import {
  addError,
  addPageCommand,
  addUserMessage,
  answerApproval,
  type Approval,
  type ApprovalChoice,
  type ChatState,
  initialState,
  queueUserMessage,
  reduce,
  rewindTo,
  setLocal,
  startRecap,
} from './protocol'

/**
 * live: this tab holds the session's socket. readonly: a transcript from disk
 * (no process until the user starts typing). elsewhere: another tab owns it.
 */
export type ChatMode = 'live' | 'readonly' | 'elsewhere' | 'connecting'

export type SessionChat = ChatState & {
  mode: ChatMode
  /** Index of the first loaded transcript message; > 0 means more above. */
  start: number
  workDir?: string
  sshHost?: string
  coordinatorMode?: boolean
}

export type HistoryEntry = HistoryItem

export type StartOptions = {
  cwd?: string
  /** SSH host alias (`~/.ssh/config`), `sshConfigs` id, or `user@host` (#1780). */
  sshHost?: string
  /** Optional starting directory on the remote SSH host (defaults to `startDirectory` or `~`). */
  remoteCwd?: string
  mode: string
  model?: string
  temporary?: boolean
  effort?: string
  /** Applied to the new session like effort; null is auto. */
  contextWindow?: number | null
  /** The session profile a new session starts with (#796). */
  profileId?: string
}

export type AppState = {
  /** Session shown in the main area; null is the new-chat start page. */
  view: string | null
  chats: Record<string, SessionChat>
  history: HistoryEntry[]
  /** More sessions exist on disk than `history` holds. */
  historyMore: boolean
  /** Folder → last change, from the server (newest transcript or written file). */
  folders: Record<string, number>
  running: Record<string, boolean>
  start: StartOptions
}

export type ChatAction =
  | { type: 'message'; raw: unknown }
  | { type: 'messages'; raws: unknown[] }
  | { type: 'user'; text: string; images?: string[]; uuid?: string }
  | { type: 'queue'; text: string; images?: string[]; uuid: string }
  /** Stop: queued messages go back to the input instead of running next. */
  | { type: 'unqueue' }
  /** Send now: a queued message goes again under a new uuid. */
  | { type: 'requeue'; from: string; to: string }
  | { type: 'error'; text: string }
  | { type: 'answered'; approval: Approval; choice: ApprovalChoice; summary?: string }
  | { type: 'recap'; away?: number }
  | { type: 'rewound'; userId: string; note: string }
  | { type: 'local'; patch: Parameters<typeof setLocal>[1] }
  | { type: 'pageCommand'; text: string; output: string; isError?: boolean }

export type AppAction =
  | { type: 'chat'; id: string; action: ChatAction }
  | { type: 'view'; id: string | null }
  | {
      type: 'loaded'
      id: string
      messages: unknown[]
      start: number
      workDir?: string
      sshHost?: string
      prepend?: boolean
      rewindPoints?: string[]
      settings?: SessionSettings
      sessionMode?: 'coordinator'
    }
  | { type: 'mode'; id: string; mode: ChatMode; workDir?: string; sshHost?: string }
  | {
      type: 'created'
      id: string
      workDir: string
      sshHost?: string
      title: string
      start: StartOptions
      /** The model the server runs when `start` picks none (`/api/models` `model`), shown until the session's init. */
      runs?: string
      coordinatorMode?: boolean
    }
  | {
      type: 'history'
      entries: HistoryEntry[]
      folders: Record<string, number>
      more: boolean
    }
  | { type: 'running'; ids: string[] }
  | { type: 'exited'; id: string }
  | { type: 'meta'; id: string; patch: Partial<HistoryEntry> }
  | { type: 'removed'; id: string }
  | { type: 'startOptions'; patch: Partial<StartOptions> }

export const initialAppState: AppState = {
  view: null,
  chats: {},
  history: [],
  historyMore: false,
  folders: {},
  running: {},
  start: { mode: 'default' },
}

function emptyChat(mode: ChatMode): SessionChat {
  return { ...initialState, mode, start: 0 }
}

function reduceChat(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'message':
      return reduce(state, action.raw)
    case 'messages':
      return action.raws.reduce(reduce, state)
    case 'user':
      return addUserMessage(state, action.text, action.images, action.uuid)
    case 'queue':
      return queueUserMessage(state, action.text, action.uuid, action.images)
    case 'unqueue':
      return { ...state, queued: [] }
    case 'requeue':
      return { ...state, queued: state.queued.map(q => (q.id === action.from ? { ...q, id: action.to } : q)) }
    case 'error':
      return addError(state, action.text)
    case 'answered':
      return answerApproval(state, action.approval, action.choice, action.summary)
    case 'recap':
      return startRecap(state, action.away)
    case 'rewound':
      return rewindTo(state, action.userId, action.note)
    case 'local':
      return setLocal(state, action.patch)
    case 'pageCommand':
      return addPageCommand(state, action.text, action.output, action.isError)
  }
}

function fold(messages: unknown[]): ChatState {
  return messages.reduce<ChatState>(reduce, initialState)
}

/** Maximum detached, idle, persisted readonly transcripts kept resident in renderer RAM. */
export const MAX_IDLE_CACHED_CHATS = 6

function touchAndEvictChats(
  chats: Record<string, SessionChat>,
  touchId: string | null,
  view: string | null,
  running: Record<string, boolean>,
  history: HistoryEntry[],
): Record<string, SessionChat> {
  let ordered = chats
  if (touchId && chats[touchId]) {
    const { [touchId]: touched, ...rest } = chats
    ordered = { ...rest, [touchId]: touched }
  }
  const onDisk = new Set(history.map(h => h.id))
  const evictable: string[] = []
  for (const [id, chat] of Object.entries(ordered)) {
    if (
      id !== view &&
      chat.mode === 'readonly' &&
      !chat.busy &&
      !running[id] &&
      chat.queued.length === 0 &&
      !chat.coordinatorMode &&
      onDisk.has(id)
    ) {
      evictable.push(id)
    }
  }
  if (evictable.length <= MAX_IDLE_CACHED_CHATS) return ordered
  const drop = new Set(evictable.slice(0, evictable.length - MAX_IDLE_CACHED_CHATS))
  return Object.fromEntries(Object.entries(ordered).filter(([id]) => !drop.has(id)))
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'chat': {
      const chat = state.chats[action.id]
      if (!chat) return state
      const next = reduceChat(chat, action.action)
      return { ...state, chats: { ...state.chats, [action.id]: { ...chat, ...next } } }
    }
    case 'view':
      return {
        ...state,
        view: action.id,
        chats: touchAndEvictChats(state.chats, action.id, action.id, state.running, state.history),
      }
    case 'loaded': {
      const chat = state.chats[action.id] ?? emptyChat('readonly')
      const folded = fold(action.messages)
      const items = action.prepend
        ? [
            ...folded.items.filter(i => !chat.items.some(c => c.id === i.id)),
            ...chat.items,
          ]
        : folded.items
      const nextChats: Record<string, SessionChat> = {
        ...state.chats,
        [action.id]: {
          ...chat,
          items,
          // Picks this page made win; then what the server kept for the session (a reload, a new tab).
          model: chat.model ?? action.settings?.model ?? folded.model,
          effort: chat.effort ?? action.settings?.effort ?? undefined,
          contextWindow: chat.contextWindow !== undefined ? chat.contextWindow : action.settings?.context_window ?? undefined,
          permissionMode: chat.permissionMode ?? action.settings?.permission_mode ?? undefined,
          goal: chat.goal ?? folded.goal,
          startedAt: action.prepend ? (folded.startedAt ?? chat.startedAt) : (chat.startedAt ?? folded.startedAt),
          start: action.start,
          workDir: action.workDir ?? chat.workDir,
          sshHost: action.sshHost ?? chat.sshHost,
          // A live session's own answer wins over what the transcript says a resume would list.
          rewindPoints: chat.mode === 'live' ? chat.rewindPoints : (action.rewindPoints ?? chat.rewindPoints),
          // Task endings the coordinator read, where it read them; an older page keeps the ones shown.
          ...(!action.prepend && { taskNotes: folded.taskNotes, noteKeys: folded.noteKeys }),
          ...(action.sessionMode === 'coordinator' && { coordinatorMode: true }),
        },
      }
      return {
        ...state,
        chats: touchAndEvictChats(nextChats, action.id, state.view, state.running, state.history),
      }
    }
    case 'mode': {
      const chat = state.chats[action.id] ?? emptyChat(action.mode)
      return {
        ...state,
        chats: {
          ...state.chats,
          // Without its socket nothing answers an approval; the server asks again on the next attach.
          [action.id]: {
            ...chat,
            mode: action.mode,
            workDir: action.workDir ?? chat.workDir,
            sshHost: action.sshHost ?? chat.sshHost,
            ...(action.mode !== 'live' && { approvals: [] }),
          },
        },
        running:
          action.mode === 'live'
            ? { ...state.running, [action.id]: true }
            : state.running,
      }
    }
    case 'created': {
      const sshHost = action.sshHost ?? action.start.sshHost
      return {
        ...state,
        view: action.id,
        chats: {
          ...state.chats,
          [action.id]: {
            ...emptyChat('connecting'),
            workDir: action.workDir,
            ...(sshHost && { sshHost }),
            permissionMode: action.start.mode,
            model: action.start.model ?? action.runs,
            ...(action.coordinatorMode && { coordinatorMode: true }),
          },
        },
        running: { ...state.running, [action.id]: true },
        history: [
          {
            id: action.id,
            title: action.title,
            cwd: action.workDir,
            ...(sshHost && { sshHost }),
            lastModified: Date.now(),
          },
          ...state.history.filter(h => h.id !== action.id),
        ],
      }
    }
    case 'history': {
      const mine = new Map(state.history.filter(h => state.chats[h.id]).map(h => [h.id, h]))
      return {
        ...state,
        history: [
          // Keep sessions created in this tab that the disk listing lacks yet.
          ...[...mine.values()].filter(h => !action.entries.some(e => e.id === h.id)),
          // A new transcript is listed before its folder and first prompt are on disk:
          // until then the row keeps the folder and title this tab gave it.
          ...action.entries.map(e => {
            const known = mine.get(e.id)
            if (!known) return e
            const next = e.sshHost || !known.sshHost ? e : { ...e, sshHost: known.sshHost }
            if (next.cwd) return next
            return next.label === 'id'
              ? { ...next, label: undefined, title: known.title, cwd: known.cwd }
              : { ...next, cwd: known.cwd }
          }),
        ],
        folders: action.folders,
        historyMore: action.more,
      }
    }
    case 'running':
      return {
        ...state,
        running: Object.fromEntries(action.ids.map(id => [id, true])),
      }
    case 'exited': {
      const running = Object.fromEntries(Object.entries(state.running).filter(([k]) => k !== action.id))
      const chat = state.chats[action.id]
      return {
        ...state,
        running,
        chats: chat
          ? {
              ...state.chats,
              [action.id]: { ...chat, mode: 'readonly', busy: false, approvals: [] },
            }
          : state.chats,
      }
    }
    case 'meta':
      return {
        ...state,
        history: state.history.map(h => (h.id === action.id ? { ...h, ...action.patch } : h)),
      }
    case 'removed': {
      const { [action.id]: _chat, ...chats } = state.chats
      const { [action.id]: _run, ...running } = state.running
      return {
        ...state,
        chats,
        running,
        history: state.history.filter(h => h.id !== action.id),
      }
    }
    case 'startOptions':
      return { ...state, start: { ...state.start, ...action.patch } }
  }
}

export type LocationKind = 'local' | 'ssh' | 'cloud'

export type FolderGroup = {
  cwd: string
  name: string
  locationKind: LocationKind
  sshHost?: string
  remoteCwd?: string
  lastChange: number
  count: number
  entries: HistoryEntry[]
}

export type SidebarGroups = { pinned: HistoryEntry[]; temporary: HistoryEntry[]; folders: FolderGroup[] }

const newestFirst = (a: HistoryEntry, b: HistoryEntry) => b.lastModified - a.lastModified

export function detectLocationKind(cwd: string, sshHost?: string): LocationKind {
  if (sshHost || /^ssh:/i.test(cwd)) return 'ssh'
  if (/^(?:cloud|remote):/i.test(cwd)) return 'cloud'
  return 'local'
}

/**
 * The sidebar's sections: pinned sessions, project-less / temporary chats
 * (folders under `tempRoot` or sessions with no folder/host) and the rest by
 * location (local folder, `ssh:<host>`, or cloud environment), ordered by
 * their last change. Archived sessions show only while searching; sessions
 * moved into a project show under the project.
 */
export function groupSidebar(
  entries: HistoryEntry[],
  { filter = '', tempRoot, folders = {} }: { filter?: string; tempRoot?: string; folders?: Record<string, number> } = {},
): SidebarGroups {
  const needle = filter.trim().toLowerCase()
  const isTempOrUnassigned = (entry: HistoryEntry) => {
    if (entry.sshHost) return false
    const cwd = (entry.cwd ?? '').trim()
    if (!cwd) return true
    return !!tempRoot && (cwd === tempRoot || cwd.startsWith(`${tempRoot}/`) || cwd.startsWith(`${tempRoot}\\`))
  }
  // Archived sessions and sessions moved into a project show only in a search.
  const listed = entries.filter(e => needle || (!e.projectId && !e.archived)).sort(newestFirst)
  const match = (e: HistoryEntry) => !needle || `${e.title}${e.cwd ?? ''}${e.sshHost ?? ''}`.toLowerCase().includes(needle)
  const groups = new Map<string, HistoryEntry[]>()
  const temporary: HistoryEntry[] = []
  for (const entry of listed) {
    if (isTempOrUnassigned(entry)) {
      if (!entry.pinnedAt && match(entry)) temporary.push(entry)
    } else {
      const key = entry.sshHost ? `ssh:${entry.sshHost}` : (entry.cwd ?? '')
      groups.set(key, [...(groups.get(key) ?? []), entry])
    }
  }
  const sorted = [...groups.entries()]
    .map(([key, list]) => {
      const sshHost = list[0]?.sshHost
      const locationKind = detectLocationKind(key, sshHost)
      const name = sshHost
        ? `SSH · ${sshHost}`
        : locationKind === 'cloud'
          ? key.replace(/^(?:cloud|remote):(?:\/\/)?/i, '') || key
          : (key.split(/[\\/]/).filter(Boolean).at(-1) ?? key)
      return {
        cwd: key,
        name,
        locationKind,
        ...(sshHost && { sshHost, remoteCwd: list[0]?.cwd }),
        lastChange: Math.max(sshHost || locationKind === 'cloud' ? 0 : (folders[key] ?? 0), ...list.map(e => e.lastModified)),
        count: list.filter(e => !e.archived && !e.projectId).length,
        entries: list.filter(e => !e.pinnedAt && match(e)),
      }
    })
    .sort((a, b) => b.lastChange - a.lastChange)
  // Pinned sessions keep the order they have below: temporary chats, then folder by folder.
  const pinned = [...listed.filter(isTempOrUnassigned), ...sorted.flatMap(g => groups.get(g.cwd)!)]
  return {
    pinned: pinned.filter(e => e.pinnedAt && match(e)),
    temporary,
    folders: sorted.filter(g => !needle || g.entries.length),
  }
}
