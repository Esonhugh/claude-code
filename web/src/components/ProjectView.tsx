import {
  createContext,
  type CSSProperties,
  type Dispatch,
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { listTasks, loadTaskTranscript, type Project, type ProjectTask, reviewTask } from '../api'
import { baseName, mentionPath, sessionFiles, tilde, uploadFile, workspaceRelativePath } from '../files'
import {
  agentInputs,
  messageTarget,
  canMessage,
  coordinatorApprovals,
  coordinatorTaskNotes,
  isLive,
  notesByItem,
  TASK_GROUPS,
  TASK_LANES,
  taskMeta,
  taskModel,
  taskNoteText,
  type TaskState,
  withApprovals,
  workspaceTreeScope,
  workerItems,
  workerTaskNotes,
} from '../projects'
import { type Approval, type ApprovalChoice, type ApprovalExtra, type Block, type ChatState, currentTodos, initialState, type Item, type ModelOption, type ModPane, reduce, type TaskNote } from '../protocol'
import type { HistoryEntry, SessionChat } from '../store'
import { toolMessage } from '../tools'
import { WebPreviewContext } from '../webPreview'
import type { HostRequest } from './BackgroundPanes'
import { AskDock, ChatComposer, chatTools, type ComposerTools } from './Composer'
import { ContextPane } from './ContextPane'
import { type DetailTabItem, DetailTabs, useCompactDetailPanel } from './DetailTabs'
import { Dialog } from './Dialog'
import { AgentConversation, FilesContext, joinTurns, Message, modelName, QuoteContext, QuoteOnSelect, replyPrompt, type SentMessage, useUnread } from './Message'
import { buildPlacedGroups, ModAbovePromptBand, ModsTab, ModToasts, ModView } from './Mods'
import { WORKER_MODELS } from './ProjectDialog'
import { FilesPane, NewTabPicker } from './SidePanel'
import { mergeSkills, useEnabledSkills } from './StartPage'
import { followScroll, readStored, type T, writeStored } from './ui'
import { type BrowserOpenRequest, BuiltinBrowser } from './BuiltinBrowser'
import { loadSessionAppTools, type McpAppOpenRequest, McpAppsPane } from './McpApp'
import { WebTerminal } from './WebTerminal'
import { WorkspaceFiles, workspaceActivityKey } from './WorkspaceFiles'
import type { Control } from './extShared'

type Show = 'chat' | 'tasks'
type ProjectTab = 'tasks' | 'context' | 'workspace' | 'files' | 'terminal' | 'browser' | 'mcp-app' | 'mods' | 'new'

/** The width of the coordinator column, kept per browser. */
const WIDTH_KEY = 'claude-web-pv-width'

/** A model alias or id as the prototype names it (`Opus 5.5`). */
function modelLabel(value: string | null | undefined, models: ModelOption[]): string | undefined {
  if (!value) return undefined
  return WORKER_MODELS.find(m => m.value === value)?.label ?? modelName(value, models) ?? value
}

function TaskCard({
  t,
  task,
  summary,
  meta,
  current,
  sent,
  onOpen,
  onMenu,
}: {
  t: T
  task: Pick<ProjectTask, 'id' | 'title' | 'state'>
  /** A message sent to the task: the line reads "Sent to" and its card shows the message. */
  sent?: boolean
  summary: string
  meta: string
  current: boolean
  onOpen: () => void
  onMenu?: (e: MouseEvent) => void
}) {
  const state = task.state
  return (
    <button
      type="button"
      className="pjcard"
      aria-current={current}
      data-task={task.id}
      onClick={onOpen}
      onContextMenu={onMenu}
    >
      <span className={`dot ${state === 'done' ? '' : state}`} />
      <span className="tt">{task.title}</span>
      <span className={`pjbadge ${state}`}>{t(`taskState_${state}`)}</span>
      <span className="sm">{summary}</span>
      <span className="mt">{meta}</span>
    </button>
  )
}

type TaskPreview = { id: string; focused: boolean } | null
type TaskPreviewAction = { type: 'activate' } | { type: 'focus' | 'hover' | 'leave' | 'close'; id: string }

export function taskPreviewReducer(active: TaskPreview, action: TaskPreviewAction): TaskPreview {
  if (action.type === 'activate') return null
  if (action.type === 'focus') return active?.id === action.id && active.focused ? active : { id: action.id, focused: true }
  if (action.type === 'hover') {
    // A focused preview owns the space until blur, Escape or explicit activation.
    return active?.focused || active?.id === action.id ? active : { id: action.id, focused: false }
  }
  if (active?.id !== action.id || (action.type === 'leave' && active.focused)) return active
  return null
}

const TaskPreviewContext = createContext<{ active: TaskPreview; dispatch: Dispatch<TaskPreviewAction> } | null>(null)

function TaskPreviewScope({ children }: { children: ReactNode }) {
  const [active, dispatch] = useReducer(taskPreviewReducer, null)
  return <TaskPreviewContext.Provider value={{ active, dispatch }}>{children}</TaskPreviewContext.Provider>
}

/** A dispatched task in the coordinator's chat: an inline link with a hover card of its state and latest activity. */
export function TaskLink({
  t,
  task,
  meta,
  activity,
  current,
  sent,
  starting,
  onOpen,
  onMenu,
}: {
  t: T
  task: Pick<ProjectTask, 'id' | 'title' | 'state'>
  meta: string
  activity: string
  current: boolean
  /** A message sent to the task: the line reads "Sent to" and its card shows the message. */
  sent?: boolean
  /** The Agent call has not named its task yet: the title is a placeholder, not an @ mention. */
  starting?: boolean
  onOpen?: () => void
  onMenu?: (e: MouseEvent) => void
}) {
  const state = task.state
  const previewId = useId()
  const chipRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLSpanElement>(null)
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const preview = useContext(TaskPreviewContext)
  const dispatch = preview?.dispatch
  const previewOpen = preview?.active?.id === previewId
  useEffect(() => () => {
    clearTimeout(leaveTimer.current)
    dispatch?.({ type: 'close', id: previewId })
  }, [dispatch, previewId])

  useLayoutEffect(() => {
    if (!previewOpen) return
    const chip = chipRef.current!
    const card = cardRef.current!
    const link = chip.parentElement!
    const feed = link.closest('.feed')
    const place = () => {
      const anchor = link.getBoundingClientRect()
      const bounds = feed?.getBoundingClientRect()
      const { clientWidth, clientHeight } = document.documentElement
      const left = Math.max(0, bounds?.left ?? 0) + 8
      const right = Math.min(clientWidth, bounds?.right ?? clientWidth) - 8
      const top = Math.max(0, bounds?.top ?? 0) + 6
      const bottom = Math.min(clientHeight, bounds?.bottom ?? clientHeight) - 6
      const above = anchor.top - top - 6
      const below = bottom - anchor.bottom - 6
      const space = Math.max(above, below)
      if (anchor.bottom <= top || anchor.top >= bottom || space < 40) return dispatch?.({ type: 'close', id: previewId })
      card.style.setProperty('--tl-width', `${right - left}px`)
      card.style.setProperty('--tl-space', `${space}px`)
      card.style.left = `${Math.max(left, Math.min(anchor.left, right - card.offsetWidth))}px`
      // Stay within the feed, flipping below the link near its top edge.
      card.style.top = above >= below ? '' : `${anchor.bottom + 6}px`
      card.style.bottom = above >= below ? `${clientHeight - anchor.top + 6}px` : ''
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(card)
    if (feed) observer.observe(feed)
    feed?.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      feed?.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [dispatch, previewId, previewOpen])

  const showPreview = (type: 'hover' | 'focus') => {
    clearTimeout(leaveTimer.current)
    dispatch?.({ type, id: previewId })
  }
  const closePreview = (activate = false) => {
    clearTimeout(leaveTimer.current)
    dispatch?.(activate ? { type: 'activate' } : { type: 'close', id: previewId })
  }
  return (
    <span
      className="tasklink"
      onPointerEnter={e => { if (e.pointerType !== 'touch') showPreview('hover') }}
      onPointerLeave={() => {
        // Give the pointer time to cross the gap between the chip and card.
        leaveTimer.current = setTimeout(() => dispatch?.({ type: 'leave', id: previewId }), 180)
      }}
      onFocus={e => {
        if (previewOpen || (e.target === chipRef.current && e.target.matches(':focus-visible'))) showPreview('focus')
      }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) closePreview() }}
      onKeyDown={e => {
        if (!previewOpen || e.key !== 'Escape' || e.defaultPrevented) return
        if (e.target !== chipRef.current && !cardRef.current?.contains(e.target as Node)) return
        e.preventDefault()
        e.stopPropagation()
        if (e.target !== chipRef.current) chipRef.current?.focus({ preventScroll: true })
        closePreview()
      }}
    >
      <span className="g">{sent ? '↗' : '↳'}</span>
      {t(sent ? 'sentTo' : 'handedTo')}
      <button
        ref={chipRef}
        type="button"
        className={`tl-chip ${state}`}
        aria-controls={previewId}
        aria-current={current}
        data-task={task.id}
        onClick={() => { closePreview(true); onOpen?.() }}
        onContextMenu={e => { closePreview(true); onMenu?.(e) }}
      >
        {state === 'running' ? <span className="spin" aria-hidden="true" /> : <span className={`dot ${state === 'done' ? '' : state}`} />}
        <span className="tt">{starting ? '' : '@'}{task.title}</span>
      </button>
      {(() => {
        const cardBody = (
          <>
            <span className="tl-row">
              <span className={`pjbadge ${state}`}>{t(`taskState_${state}`)}</span>
              {meta && <span className="mono">{meta}</span>}
            </span>
            {activity && <span className="tl-act" tabIndex={0} role="region" aria-label={task.title}>{activity}</span>}
          </>
        )
        const cardAttrs = { ref: cardRef, id: previewId, className: 'tl-card', role: 'group' as const, 'aria-label': t('preview'), hidden: !previewOpen }
        return typeof document !== 'undefined'
          ? createPortal(<span {...cardAttrs} className="tl-card">{cardBody}</span>, document.body)
          : <span {...cardAttrs}>{cardBody}</span>
      })()}
    </span>
  )
}

/** The worker's conversation, fetched from its transcript a page of new messages at a time. */
function useWorkerTranscript(projectId: string, task: ProjectTask, followUntil: number): unknown[] {
  const [messages, setMessages] = useState<unknown[]>([])
  const next = useRef(0)
  const [poll, setPoll] = useState(0)
  const live = isLive(task)
  useEffect(() => {
    next.current = 0
    setMessages([])
  }, [task.id])
  useEffect(() => {
    // The worker's last lines can reach its transcript after the task is reported ended.
    const until = live ? 0 : Math.max(followUntil, Date.now() + 6000)
    const timer = setInterval(() => {
      if (live || Date.now() < until) setPoll(n => n + 1)
      else clearInterval(timer)
    }, 1500)
    return () => clearInterval(timer)
  }, [live, followUntil])
  useEffect(() => {
    let current = true
    loadTaskTranscript(projectId, task.id, next.current).then(
      page => {
        if (!current) return
        next.current = page.next
        if (page.reset) setMessages(page.messages)
        else if (page.messages.length) setMessages(prev => [...prev, ...page.messages])
      },
      () => {},
    )
    return () => {
      current = false
    }
  }, [projectId, task.id, task.state, task.tool_uses, task.summary, poll])
  return messages
}

function WorkerConversation({ t, chat, ownerId, history, items, model, models }: {
  t: T
  chat: SessionChat
  ownerId: string
  history: ChatState
  items: Item[]
  model?: string
  models: ModelOption[]
}) {
  const notes = notesByItem(workerTaskNotes(chat, ownerId, history), items)
  const agentCalls = useMemo(() => agentInputs(items), [items])
  const showNotes = (afterId: string) => notes.get(afterId)?.map(note => {
    const child = chat.tasks[note.taskId]
    const call = note.toolUseId ? agentCalls.get(note.toolUseId) : undefined
    const title = child?.title || child?.description || call?.description
    const { key, vars } = taskNoteText(note, title ? { description: title, durationMs: child?.durationMs } : undefined)
    return <Note key={noteKey(note)} text={t(key, vars)} />
  })
  return (
    <>
      {joinTurns(items, id => notes.has(id)).map(({ item, ids }) => (
        <Fragment key={item.id}>
          <Message item={item} t={t} who="worker" fallbackModel={model} models={models} streaming={false} />
          {showNotes(ids.at(-1)!)}
        </Fragment>
      ))}
      {showNotes('')}

    </>
  )
}

/** The open task: checklist, brief, the worker's conversation and its own input box. */
function TaskPane({
  t,
  project,
  task,
  chat,
  model,
  effort,
  models,
  head,
  approvals,
  tools,
  signedOut,
  draft,
  setDraft,
  files,
  setFiles,
  notice,
  followUntil,
  meta,
  pick,
  onPick,
  daybreak,
  sent,
  dropSent,
  onSend,
  onAnswer,
  quote,
  onQuote,
}: {
  t: T
  project: Project
  task: ProjectTask
  chat: SessionChat
  model: string | undefined
  effort: string | undefined
  models: ModelOption[]
  head: ReactNode
  approvals: Approval[]
  /** The coordinator's palette, files and mode; the model row is the task's own. */
  tools: Omit<ComposerTools, 'prompts' | 'model'>
  signedOut?: boolean
  draft: string
  setDraft: (v: string) => void
  files: File[]
  setFiles: (files: File[]) => void
  notice?: string
  followUntil: number
  meta: string
  pick: { model?: string; effort?: string }
  onPick: (pick: { model?: string; effort?: string }) => void
  daybreak?: ComposerTools['model']['daybreak']
  /** What the user sent this task, shown at once until its conversation has it. */
  sent: SentMessage[]
  dropSent: (ids: string[]) => void
  onSend: () => void
  onAnswer: (approval: Approval, choice: ApprovalChoice, extra?: ApprovalExtra) => void
  /** What this box's next message replies to. */
  quote?: string
  onQuote: (taskId: string, quote: string | undefined) => void
}) {
  const quoteHere = useCallback((quote: string | undefined) => onQuote(task.id, quote), [onQuote, task.id])
  const messages = useWorkerTranscript(project.id, task, followUntil)
  const history = useMemo(() => messages.reduce(reduce, initialState), [messages])
  const { items } = history
  const shown = useMemo(() => workerItems(items, task.brief), [items, task.brief])
  const todos = useMemo(() => currentTodos(items), [items])
  const prompts = useMemo(() => items.flatMap(i => (i.kind === 'user' && i.text ? [i.text] : [])), [items])
  const unread = useUnread(items, sent, dropSent)
  const feedRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const feedTop = useRef(0)
  useEffect(() => {
    const feed = feedRef.current
    if (feed && atBottom.current) feed.scrollTop = feed.scrollHeight
  }, [shown.length, unread.length, task.state])
  const parentFiles = useContext(FilesContext)
  const parentWeb = useContext(WebPreviewContext)
  const workerCwd = task.worktree ?? parentWeb.cwd ?? project.cwd
  const workerFilesCtx = useMemo(
    () => (workerCwd === parentFiles.cwd ? parentFiles : { ...parentFiles, cwd: workerCwd }),
    [parentFiles, workerCwd],
  )
  const workerWebCtx = useMemo(() => {
    const workerFiles = sessionFiles(items, workerCwd)
    const map = new Map(parentWeb.knownFiles)
    const baseCounts = new Map<string, number>()
    for (const f of workerFiles) {
      const base = baseName(f.path)
      baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1)
    }
    for (const f of workerFiles) {
      map.set(f.path, f.path)
      const rel = workspaceRelativePath(f.path, workerCwd)
      if (rel) map.set(rel, f.path)
      const base = baseName(f.path)
      if (baseCounts.get(base) === 1) map.set(base, f.path)
    }
    return { ...parentWeb, cwd: workerCwd, knownFiles: map }
  }, [parentWeb, items, workerCwd])
  const live = isLive(task)
  const open = canMessage(task)
  const approval = approvals[0]
  const done = todos.filter(x => x.status === 'completed').length
  return (
    <>
      {head}
      <QuoteOnSelect t={t} feed={feedRef} onQuote={quoteHere} />
      <QuoteContext.Provider value={quoteHere}>
      <FilesContext.Provider value={workerFilesCtx}>
      <WebPreviewContext.Provider value={workerWebCtx}>
      <div className="feed" ref={feedRef} onScroll={e => (atBottom.current = followScroll(e.currentTarget, atBottom.current, feedTop))}>
        <div className="pjcheck">
          <b>{task.title}</b>
          {todos.map((todo, i) => (
            <div key={i} className={`todo-i ${todo.status}`}>
              <span>{todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '◐' : '○'}</span>
              <span>{todo.content}</span>
            </div>
          ))}
          <span className="note">
            {todos.length > 0 && `${done}/${todos.length} · `}
            <span className={`pjbadge ${task.state}`}>{t(`taskState_${task.state}`)}</span>
            {task.worktree && (
              <>
                {' · '}
                <span className="mono">{tilde(task.worktree)}</span>
              </>
            )}
          </span>
        </div>
        {task.brief && (
          <div className="msg">
            <span className="who">{t('taskBrief')}</span>
            <div className="pjbrief">{task.brief}</div>
          </div>
        )}
        <AgentConversation>
          <WorkerConversation t={t} chat={chat} ownerId={task.agent_id} history={history} items={shown} model={model} models={models} />
          {unread.map(m => (
            <Message key={m.id} item={{ kind: 'user', id: m.id, text: m.text }} t={t} streaming={false} />
          ))}
        </AgentConversation>
        {task.state === 'running' && (
          <div className="status-line">
            <span className="glyph">✻</span>
            <span className="verb shimmer">Working…</span>
            <span className="mono">{meta}</span>
          </div>
        )}
      </div>
      </WebPreviewContext.Provider>
      </FilesContext.Provider>
      </QuoteContext.Provider>
      <div className="composer">
        {notice && (
          <div className="notice" role="status">
            {notice}
          </div>
        )}
        {approval && (
          <AskDock
            approval={approval}
            more={approvals.length - 1}
            cwd={task.worktree ?? project.cwd}
            t={t}
            onAnswer={(choice, extra) => onAnswer(approval, choice, extra)}
          />
        )}
        {/* Note (#1800): A worker task box never auto-forwards via `@` (neither `@Coordinator` nor sibling
            workers). `@` here only completes workspace files/apps; messages always stay in this worker. */}
        <ChatComposer
          t={t}
          agent
          busy={false}
          disabled={!open}
          signedOut={signedOut}
          draft={draft}
          setDraft={setDraft}
          onSend={() => {
            atBottom.current = true
            onSend()
          }}
          onStop={() => {}}
          files={files}
          setFiles={setFiles}
          placeholder={t(!open ? 'taskPhStopped' : live ? 'taskPhRunning' : 'taskPhEnded')}
          quote={quote}
          onQuote={quoteHere}
          tools={{
            ...tools,
            prompts,
            model: {
              model: pick.model ?? model,
              effort,
              models,
              // A running worker keeps its model and effort for this run; the pick applies when it resumes.
              heading: live ? t('taskModelAfterRun') : t('taskModelNext'),
              onModel: value => onPick({ ...pick, model: value }),
              onEffort: level => onPick({ ...pick, effort: level }),
              daybreak,
            },
          }}
        />
      </div>
    </>
  )
}

type TaskMenu = { task: ProjectTask; x: number; y: number }

/**
 * A project: its coordinator conversation in the middle, the tasks it
 * dispatched on the right (docs/design/claude-web-project.md section 2).
 * Both input boxes share the project's permission mode.
 */
export function ProjectView({
  t,
  project,
  chat,
  workspaceTreeSupported,
  previewOrigins,
  models,
  menuButton,
  signedOut,
  gate,
  draft,
  setDraft,
  files,
  setFiles,
  onSend,
  onStop,
  onFocus,
  quote,
  onQuote,
  listFiles,
  prompts,
  onMode,
  onModel,
  onEffort,
  onContextWindow,
  onAnswer,
  onSettings,
  onStopTask,
  onSendTask,
  onTasks,
  uploadTo,
  moved,
  onOpenSession,
  onLoadEarlier,
  daybreak,
  onOpenFile,
  onRevealInWorkspace,
  workspaceReveal,
  browserRequest,
  mcpAppRequest,
  control,
  onMcpSendMessage,
  onMcpUpdateModelContext,
  panelTabRequest,
  onModsRequest,
  onModCanvas,
  canvasMod,
  contextTabRequest,
  onRefreshContext,
  onCompact,
}: {
  t: T
  project: Project
  chat: SessionChat
  workspaceTreeSupported?: boolean
  previewOrigins?: readonly string[]
  models: ModelOption[]
  menuButton: ReactNode
  signedOut?: boolean
  gate?: ReactNode
  draft: string
  setDraft: (v: string) => void
  files: File[]
  setFiles: (files: File[]) => void
  onSend: () => void
  onStop: () => void
  onFocus: () => void
  /** What the coordinator box's next message replies to; `onSend` sends it with the draft. */
  quote?: string
  onQuote: (quote: string | undefined) => void
  listFiles: (query: string) => Promise<string[]>
  prompts: string[]
  onMode: (mode: string) => void
  onModel: (model: string) => void
  onEffort: (effort: string) => void
  onContextWindow: (tokens: number | null) => void
  onAnswer: (approval: Approval, choice: ApprovalChoice, extra?: ApprovalExtra) => void
  onSettings: () => void
  /** Rejects when the coordinator is gone or refuses the stop. */
  onStopTask: (taskId: string) => Promise<unknown>
  /** Resolves with the delivery (`queued`, `resumed`…); an ended task resumes on `model` and `effort`. */
  onSendTask: (taskId: string, text: string, pick: { model?: string; effort?: string }) => Promise<void>
  /** The task rows as last fetched, for the sidebar's counts. */
  onTasks: (rows: ProjectTask[]) => void
  /** The coordinator's session id: task attachments are uploaded there. */
  uploadTo: string
  /** Sessions moved into this project from the sidebar; they open as the chats they are. */
  moved: HistoryEntry[]
  onOpenSession: (entry: HistoryEntry) => void
  /** Prepends the transcript page before `chat.start`. */
  onLoadEarlier?: () => void
  /** The Daybreak access program (account-wide), offered under a ChatGPT sign-in. */
  daybreak?: ComposerTools['model']['daybreak']
  onOpenFile?: (path: string) => void
  onRevealInWorkspace?: (path: string) => void
  workspaceReveal?: { path: string; seq: number }
  browserRequest?: BrowserOpenRequest
  mcpAppRequest?: McpAppOpenRequest
  control?: Control
  onMcpSendMessage?: (text: string) => void
  onMcpUpdateModelContext?: (key: string, value: string | undefined) => void
  panelTabRequest?: { tab: 'context' | 'workspace' | 'files' | 'browser' | 'mcp-app' | 'mods'; seq: number }
  onModsRequest?: HostRequest
  onModCanvas?: (pane: ModPane) => void
  canvasMod?: string
  contextTabRequest?: number
  onRefreshContext?: () => void
  onCompact?: () => void
}) {
  const [show, setShow] = useState<Show>('chat')
  const [rightTab, setRightTab] = useState<ProjectTab>('tasks')
  const [tabState, setTabState] = useState<{ opened: string[]; closed: string[] }>({ opened: [], closed: [] })
  const [mcpAppCount, setMcpAppCount] = useState(0)
  const mcpStatusKey = useMemo(
    () => (chat.env?.mcpServers ?? []).map(s => `${s.name}:${s.status}`).join(','),
    [chat.env?.mcpServers],
  )
  useEffect(() => {
    if (!control) {
      setMcpAppCount(0)
      return
    }
    let live = true
    void loadSessionAppTools(control, false, mcpStatusKey).then(list => {
      if (!live) return
      setMcpAppCount(list.filter(item => typeof item.resourceUri === 'string').length)
    })
    return () => {
      live = false
    }
  }, [control, mcpStatusKey])
  const [rows, setRows] = useState<ProjectTask[]>([])
  const compact = useCompactDetailPanel()
  const closedSet = new Set(tabState.closed)
  const openedSet = new Set(tabState.opened)
  const modCount = chat.mods.panes.length || Object.keys(chat.mods.status).length
  const projectFilesCwd = chat.cwd ?? chat.workDir ?? project.cwd
  const projectFiles = useMemo(() => sessionFiles(chat.items, projectFilesCwd), [chat.items, projectFilesCwd])
  const fileCount = projectFiles.length
  const rawTabs: (DetailTabItem<ProjectTab> & { defaultOpen?: boolean; usedOpen?: boolean; icon: string })[] = [
    { id: 'tasks', label: t('pvTasks'), count: rows.length + moved.length, pinned: true, closable: false, defaultOpen: true, icon: '◈' },
    { id: 'context', label: t('sideContext'), closable: true, icon: '◔' },
    ...(workspaceTreeSupported
      ? [{ id: 'workspace' as ProjectTab, label: t('workspaceFilesTab'), closable: true, defaultOpen: true, icon: '⌗' }]
      : []),
    { id: 'files', label: t('sideFiles'), count: fileCount, closable: true, icon: '◫' },
    { id: 'terminal', label: t('sideUserTerminal'), closable: true, icon: '>_' },
    { id: 'browser', label: t('sideBrowser'), closable: true, icon: '⊕' },
    { id: 'mcp-app', label: t('sideMcpApps'), count: mcpAppCount || undefined, closable: true, usedOpen: mcpAppCount > 0, icon: '⊞' },
    { id: 'mods', label: t('sideMods'), count: modCount || undefined, closable: true, usedOpen: modCount > 0, icon: '⧉' },
  ]
  const visibleTabs: DetailTabItem<ProjectTab>[] = rawTabs
    .filter(x => x.pinned || (!closedSet.has(x.id) && (x.defaultOpen || x.usedOpen || openedSet.has(x.id) || x.id === rightTab)))
    .map(x => ({ id: x.id, label: x.label, count: x.count, closable: x.closable, pinned: x.pinned }))
  const tab: ProjectTab =
    rightTab === 'new'
      ? 'new'
      : visibleTabs.some(x => x.id === rightTab)
        ? rightTab
        : visibleTabs[0]!.id
  const tasksSelected = tab === 'tasks'
  const workspaceSelected = !!workspaceTreeSupported && tab === 'workspace'
  const lastModTargetRef = useRef<string | undefined>(undefined)
  const modTarget = chat.mods.focusRequestedId ?? chat.mods.shownId
  useEffect(() => {
    const prev = lastModTargetRef.current
    if (prev && !chat.mods.panes.some(p => p.id === prev)) {
      lastModTargetRef.current = undefined
    }
    if (!modTarget || !chat.mods.panes.some(p => p.id === modTarget)) return
    if (lastModTargetRef.current === modTarget) return
    lastModTargetRef.current = modTarget
    setTabState(cur => ({
      opened: cur.opened.includes('mods') ? cur.opened : [...cur.opened, 'mods'],
      closed: cur.closed.filter(x => x !== 'mods'),
    }))
    setRightTab('mods')
  }, [modTarget, chat.mods.panes])

  const lastContextReqRef = useRef<number>(contextTabRequest ?? 0)
  useEffect(() => {
    const req = contextTabRequest ?? 0
    if (!req || lastContextReqRef.current === req) return
    lastContextReqRef.current = req
    setTabState(cur => ({
      opened: cur.opened.includes('context') ? cur.opened : [...cur.opened, 'context'],
      closed: cur.closed.filter(x => x !== 'context'),
    }))
    setRightTab('context')
  }, [contextTabRequest])

  const lastPanelTabReqRef = useRef<number>(panelTabRequest?.seq ?? 0)
  useEffect(() => {
    if (!panelTabRequest || !panelTabRequest.seq || lastPanelTabReqRef.current === panelTabRequest.seq) return
    lastPanelTabReqRef.current = panelTabRequest.seq
    const target: ProjectTab =
      panelTabRequest.tab === 'workspace' && !workspaceTreeSupported ? 'files' : panelTabRequest.tab
    setTabState(cur => ({
      opened: cur.opened.includes(target) ? cur.opened : [...cur.opened, target],
      closed: cur.closed.filter(x => x !== target),
    }))
    setRightTab(target)
    if (compact) setShow('tasks')
  }, [panelTabRequest, workspaceTreeSupported, compact])

  const closeRightTab = (id: ProjectTab) => {
    if (id === 'tasks' || id === 'new') return
    const idx = visibleTabs.findIndex(x => x.id === id)
    const remaining = visibleTabs.filter(x => x.id !== id)
    setTabState(cur => ({
      opened: cur.opened.filter(x => x !== id),
      closed: cur.closed.includes(id) ? cur.closed : [...cur.closed, id],
    }))
    if (tab === id) {
      setRightTab(remaining[Math.min(Math.max(0, idx), remaining.length - 1)]?.id ?? 'tasks')
    }
  }
  const pickRightTab = (id: ProjectTab) => {
    if (id === 'new') return
    setTabState(cur => ({
      opened: cur.opened.includes(id) ? cur.opened : [...cur.opened, id],
      closed: cur.closed.filter(x => x !== id),
    }))
    setRightTab(id)
  }
  const [wide, setWide] = useState(false)
  const [width, setWidth] = useState<number | undefined>(() => readStored<number | undefined>(WIDTH_KEY, undefined))
  const [openId, setOpenId] = useState<string>()
  const [board, setBoard] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [taskDrafts, setTaskDrafts] = useState<Record<string, string>>({})
  const [taskQuotes, setTaskQuotes] = useState<Record<string, string>>({})
  const setTaskQuote = useCallback(
    (id: string, quote: string | undefined) =>
      setTaskQuotes(q => {
        const { [id]: _, ...rest } = q
        return quote?.trim() ? { ...rest, [id]: quote.trim() } : rest
      }),
    [],
  )
  const [taskFiles, setTaskFiles] = useState<Record<string, File[]>>({})
  const [sentTo, setSentTo] = useState<Record<string, SentMessage[]>>({})
  const dropSent = useCallback(
    (ids: string[]) =>
      setSentTo(s => Object.fromEntries(Object.entries(s).map(([task, sent]) => [task, sent.filter(m => !ids.includes(m.id))]))),
    [],
  )
  const [picks, setPicks] = useState<Record<string, { model?: string; effort?: string }>>({})
  const [taskNotice, setTaskNotice] = useState<string>()
  const [followUntil, setFollowUntil] = useState(0)
  const [menu, setMenu] = useState<TaskMenu | null>(null)
  const [flash, setFlash] = useState<string>()
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const feedRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<HTMLElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const onTasksRef = useRef(onTasks)
  onTasksRef.current = onTasks

  // Refetched whenever the stream reports on a task or an approval comes or goes;
  // the server folds each line into the table before relaying it.
  const streamKey = useMemo(
    () =>
      Object.values(chat.tasks)
        .map(x => `${x.id}:${x.status}:${x.toolUses ?? ''}:${x.summary ?? ''}`)
        .join('|') + `#${chat.approvals.map(a => a.requestId).join(',')}`,
    [chat.tasks, chat.approvals],
  )
  useEffect(() => {
    let current = true
    listTasks(project.id).then(
      next => {
        if (!current) return
        setRows(next)
        onTasksRef.current(next)
      },
      () => {},
    )
    return () => {
      current = false
    }
  }, [project.id, streamKey, refresh])

  const tasks = useMemo(() => withApprovals(rows, chat.approvals), [rows, chat.approvals])
  const anyLive = tasks.some(isLive)
  // The running clock, and a slower refetch for the tokens read from the workers' transcripts.
  useEffect(() => {
    if (!anyLive) return
    let n = 0
    const timer = setInterval(() => {
      setNow(Date.now())
      if (++n % 3 === 0) setRefresh(r => r + 1)
    }, 1000)
    return () => clearInterval(timer)
  }, [anyLive])
  useEffect(() => () => clearTimeout(flashTimer.current), [])

  const inputs = useMemo(() => agentInputs(chat.items), [chat.items])
  const notes = notesByItem(coordinatorTaskNotes(chat, tasks), chat.items)
  const byToolUse = useMemo(() => new Map(tasks.filter(x => x.tool_use_id).map(x => [x.tool_use_id!, x])), [tasks])
  // Until the coordinator's first turn reports them, the model and effort it was started with.
  const chatModel = chat.model ?? project.coordinator_model ?? undefined
  const chatEffort = chat.effort ?? project.coordinator_effort ?? undefined
  const chatContextWindow =
    chat.contextWindow !== undefined ? chat.contextWindow : (project.coordinator_context_window ?? undefined)
  const coordinatorModel =
    !chatModel || chatModel === 'default' ? (models.find(m => m.value === 'default')?.resolvedModel ?? chatModel) : chatModel
  const modelOf = (task: ProjectTask) =>
    picks[task.id]?.model ??
    taskModel(task, task.tool_use_id ? inputs.get(task.tool_use_id) : undefined, project.worker_model, coordinatorModel)
  const metaOf = (task: ProjectTask) => taskMeta(task, modelLabel(modelOf(task), models), now)
  const summaryOf = (task: ProjectTask) =>
    task.state === 'stopped' && task.stop_reason === 'restart'
      ? t('taskStoppedRestart')
      : task.state === 'stopped' && task.stop_reason === 'exited'
        ? t('taskStoppedExited')
        : task.state === 'stopped' && task.stop_reason === 'failed' && task.error
          ? t('taskFailedReason', { error: task.error })
          : (task.summary ?? '')
  const mode = chat.permissionMode ?? project.permission_mode
  const running = tasks.filter(x => x.state === 'running').length
  const blocked = tasks.filter(x => x.state === 'blocked').length
  const open = openId ? tasks.find(x => x.id === openId) : undefined

  // Task rows and the replayed task events land after the chat and grow its cards; follow them while the user is at the bottom.
  const atBottom = useRef(true)
  const feedTop = useRef(0)
  useEffect(() => {
    const feed = feedRef.current
    if (feed && atBottom.current) feed.scrollTop = feed.scrollHeight
  }, [chat.items, chat.taskNotes, chat.busy])
  // An earlier page lands above the reader; keep what they were looking at in place.
  const fromBottom = useRef<number>(undefined)
  useLayoutEffect(() => {
    const feed = feedRef.current
    if (!feed || fromBottom.current === undefined) return
    feed.scrollTop = feed.scrollHeight - fromBottom.current
    fromBottom.current = undefined
  }, [chat.items])
  useEffect(() => {
    const feed = feedRef.current
    if (feed && atBottom.current) feed.scrollTop = feed.scrollHeight
  }, [tasks, chat.tasks])
  // Esc closes the visible open task, as the prototype does.
  useEffect(() => {
    if (!openId || !tasksSelected) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.dialog, .ctxmenu')) setOpenId(undefined)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openId, tasksSelected])

  const say = (text: string) => {
    setFlash(text)
    clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlash(undefined), 2200)
  }
  const stopTask = (id: string) => onStopTask(id).catch((err: unknown) => say(err instanceof Error ? err.message : String(err)))
  const openTask = (id: string) => {
    setMenu(null)
    setOpenId(id)
    setShow('tasks')
    setRightTab('tasks')
    setBoard(false)
    setTaskNotice(undefined)
  }
  const markDone = (task: ProjectTask) =>
    reviewTask(project.id, task.id).then(
      () => setRefresh(r => r + 1),
      err => say(err instanceof Error ? err.message : String(err)),
    )
  const copyBrief = (task: ProjectTask) =>
    navigator.clipboard.writeText(task.brief).then(
      () => say(t('copied')),
      err => say(err instanceof Error ? err.message : String(err)),
    )

  // ---- the task right-click menu ----
  const openMenu = (e: MouseEvent, task: ProjectTask) => {
    e.preventDefault()
    setMenu({ task, x: e.clientX, y: e.clientY })
  }
  const menuAction = (action: 'open' | 'done' | 'stop' | 'copy') => {
    if (!menu) return
    const task = tasks.find(x => x.id === menu.task.id) ?? menu.task
    setMenu(null)
    if (action === 'open') openTask(task.id)
    else if (action === 'done' && task.state === 'review') void markDone(task)
    else if (action === 'stop' && isLive(task)) void stopTask(task.id)
    else if (action === 'copy' && task.brief) void copyBrief(task)
  }
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!menu || !el) return
    el.style.left = `${Math.min(menu.x, innerWidth - el.offsetWidth - 8)}px`
    el.style.top = `${Math.min(menu.y, innerHeight - el.offsetHeight - 8)}px`
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [menu])
  useEffect(() => {
    if (!menu) return
    const click = (e: globalThis.MouseEvent) => {
      if (!e.composedPath().includes(menuRef.current!)) setMenu(null)
    }
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        return setMenu(null)
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const action = ({ o: 'open', d: 'done', s: 'stop', c: 'copy' } as const)[e.key.toLowerCase() as 'o']
      if (!action) return
      e.preventDefault()
      menuAction(action)
    }
    document.addEventListener('click', click)
    addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('click', click)
      removeEventListener('keydown', key, true)
    }
  })

  const card = (task: ProjectTask) => (
    <TaskCard
      key={task.id}
      t={t}
      task={task}
      summary={summaryOf(task)}
      meta={metaOf(task)}
      current={task.id === openId}
      onOpen={() => openTask(task.id)}
      onMenu={e => openMenu(e, task)}
    />
  )
  // An Agent call reads "Handed to <task>" in the chat; before the task is known it is drawn from the call itself.
  const taskCard = (block: Extract<Block, { kind: 'tool' }>) => {
    if (block.name === 'SendMessage' && !block.isError) {
      const target = messageTarget(block.input, inputs)
      const task = target && (tasks.find(x => x.agent_id === target.to) ?? (target.toolUseId ? byToolUse.get(target.toolUseId) : undefined))
      if (!task) return undefined
      return (
        <TaskLink
          t={t}
          task={task}
          sent
          meta=""
          activity={toolMessage(block.name, block.input) ?? ''}
          current={task.id === openId}
          onOpen={() => openTask(task.id)}
          onMenu={e => openMenu(e, task)}
        />
      )
    }
    if (block.name !== 'Agent') return undefined
    const task = byToolUse.get(block.id)
    // A call that failed started no task: it shows as the failed tool call it is.
    if (!task && block.isError) return undefined
    if (!task) {
      const title = inputs.get(block.id)?.description
      const pending = { id: block.id, title: title || t('statusConnecting'), state: 'running' as const }
      return <TaskLink t={t} task={pending} starting={!title} meta="" activity="" current={false} />
    }
    return (
      <TaskLink
        t={t}
        task={task}
        meta={metaOf(task)}
        activity={summaryOf(task)}
        current={task.id === openId}
        onOpen={() => openTask(task.id)}
        onMenu={e => openMenu(e, task)}
      />
    )
  }

  const seg = (
    <span className="seg pv-seg" role="radiogroup" aria-label={t('pvView')}>
      {(['chat', 'tasks'] as const).map(key => (
        <button type="button" role="radio" key={key} aria-checked={show === key} onClick={() => setShow(key)}>
          {t(key === 'chat' ? 'pvChat' : 'pvTasks')}
        </button>
      ))}
    </span>
  )
  const ib = (label: string, glyph: string, onClick: () => void, enabled = true, wideButton = false) => (
    <button
      type="button"
      className="ib"
      aria-label={label}
      title={label}
      disabled={!enabled}
      onClick={onClick}
      {...(wideButton && { 'data-pv-wide': '' })}
    >
      {glyph}
    </button>
  )
  const wideButton = ib(t(wide ? 'restorePane' : 'expandPane'), wide ? '⤡' : '⤢', () => setWide(!wide), true, true)
  const history = useMemo(() => ({ cwd: project.cwd, sessionId: project.coordinator_session_id ?? undefined }), [project.cwd, project.coordinator_session_id])
  // A page that is not attached to the coordinator (open in another tab) never gets its
  // command list, yet its task boxes still send; they offer the enabled skills instead.
  // Its skill names come only with the first turn's init, so until then the same list stands in.
  const enabledSkills = useEnabledSkills(chat.commands.length === 0 || !chat.env.skills)
  const palette = chat.commands.length
    ? chat.env.skills
      ? chat
      : { ...chat, env: { ...chat.env, skills: enabledSkills.map(s => s.name) } }
    : { ...chat, commands: mergeSkills([], enabledSkills), env: { ...chat.env, skills: enabledSkills.map(s => s.name) } }
  const tools = { ...chatTools(palette, listFiles, prompts, history, onMode), mode: { mode, plan: chat.env.planMode, onMode } }

  // ---- the splitter between the columns: drag it, or focus it and use ← →. ----
  const clampWidth = (px: number) => {
    const box = viewRef.current?.getBoundingClientRect()
    return box ? Math.max(320, Math.min(box.width - 360, px)) : px
  }
  const setKeptWidth = (px: number) => {
    setWidth(px)
    writeStored(WIDTH_KEY, px)
  }
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const view = viewRef.current
    if (!view) return
    const box = view.getBoundingClientRect()
    const handle = e.currentTarget
    handle.classList.add('on')
    handle.setPointerCapture(e.pointerId)
    const move = (ev: globalThis.PointerEvent) => setKeptWidth(clampWidth(ev.clientX - box.left))
    const up = () => {
      handle.classList.remove('on')
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
  }
  const dragKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const current = width ?? viewRef.current?.querySelector<HTMLElement>('.pv-chat')?.offsetWidth ?? 0
    setKeptWidth(clampWidth(current + (e.key === 'ArrowLeft' ? -24 : 24)))
  }

  // Messages go out one at a time, in the order typed, even while an earlier one uploads.
  const delivering = useRef<Promise<unknown>>(Promise.resolve())
  const deliver = (task: ProjectTask, text: string, pending: File[], clear: () => void, restore: () => void) => {
    clear()
    const pick = isLive(task) ? {} : (picks[task.id] ?? {})
    const run = delivering.current.catch(() => {}).then(async () => {
      let mentions: string[]
      try {
        mentions = await Promise.all(pending.map(async f => mentionPath((await uploadFile(uploadTo, f)).path)))
      } catch (err) {
        restore()
        throw err
      }
      const message = [text, mentions.join(' ')].filter(Boolean).join('\n\n')
      const id = `sent-${Date.now()}-${Math.random()}`
      setSentTo(s => ({ ...s, [task.id]: [...(s[task.id] ?? []), { id, text: message }] }))
      try {
        await onSendTask(task.id, message, pick)
      } catch (err) {
        dropSent([id])
        throw err
      }
      setFollowUntil(Date.now() + 30_000)
      setRefresh(r => r + 1)
    })
    delivering.current = run
    return run
  }
  // Note (#1800): A worker task box always delivers to this task only — do not add `@Coordinator`
  // or cross-worker forwarding here; users message the coordinator directly in the middle pane.
  const sendTask = async (task: ProjectTask) => {
    const typed = (taskDrafts[task.id] ?? '').trim()
    const pending = taskFiles[task.id] ?? []
    if ((!typed && !pending.length) || !canMessage(task)) return
    const quote = taskQuotes[task.id]
    const text = replyPrompt(quote, typed)
    const clear = () => {
      setTaskDrafts(d => ({ ...d, [task.id]: '' }))
      setTaskQuote(task.id, undefined)
      setTaskFiles(f => ({ ...f, [task.id]: [] }))
      setTaskNotice(undefined)
    }
    const restore = () => {
      // A failed upload gives the message back to an empty box.
      setTaskDrafts(d => ({ ...d, [task.id]: d[task.id] || typed }))
      if (quote) setTaskQuotes(q => (q[task.id] ? q : { ...q, [task.id]: quote }))
      setTaskFiles(f => ({ ...f, [task.id]: f[task.id]?.length ? f[task.id]! : pending }))
    }
    try {
      await deliver(task, text, pending, clear, restore)
    } catch (err) {
      setTaskNotice(err instanceof Error ? err.message : String(err))
    }
  }
  // Note (#1800): Tasks referenced with `@` in the coordinator box are inserted inline at the
  // cursor position and sent to the coordinator to coordinate, never auto-forwarded to workers.
  const targets = tasks.map(x => ({ id: x.id, name: x.title, detail: t(`taskState_${x.state}`), tag: t('targetTag') }))

  const ownApprovals = coordinatorApprovals(tasks, chat.approvals)
  const approval = ownApprovals[0]
  const head = (
    <div className="pv-head pv-project-head">
      {menuButton}
      <b>{project.name}</b>
      <span className="chip">
        {running + blocked > 0 || chat.busy ? (
          <>
            <span className="dot running" />
            <span className="cl">{t('coordinating')}</span>
          </>
        ) : (
          t('coordinatorIdle')
        )}
      </span>
      <span className="chip mono">{tilde(project.cwd)}</span>
      <span className="sp" />
      <div className="pv-head-actions">
        {seg}
        {ib(t('projectSettings'), '⚙', onSettings)}
      </div>
    </div>
  )

  const sideList = (
    <div className="pjlist">
        {TASK_GROUPS.map(group => {
          const list = tasks.filter(x => group.states.includes(x.state))
          return list.length ? (
            <Fragment key={group.key}>
              <div className="grp-h">{t(group.key)}</div>
              {list.map(x => card(x))}
            </Fragment>
          ) : null
        })}
        {moved.length > 0 && (
          <>
            <div className="grp-h">{t('taskMovedGroup')}</div>
            {moved.map(entry => (
              <TaskCard
                key={entry.id}
                t={t}
                task={{ id: entry.id, title: entry.title, state: 'done' }}
                summary={t('taskMovedIn')}
                meta={tilde(entry.cwd ?? '')}
                current={false}
                onOpen={() => onOpenSession(entry)}
              />
            ))}
          </>
        )}
        {!tasks.length && !moved.length && <p className="note">{t('noTasks')}</p>}
    </div>
  )

  const taskHead = (task: ProjectTask) => (
    <div className="pv-head">
      <div className="pv-crumb">
        <button type="button" onClick={() => setOpenId(undefined)}>
          {t('pvTasks')}
        </button>
        <span aria-hidden="true">›</span>
        <span>{task.title}</span>
      </div>
      <span className="sp" />
      {ib(t('markDone'), '✓', () => void markDone(task), task.state === 'review')}
      {ib(t('stop'), '■', () => void stopTask(task.id), isLive(task))}
      {ib(t('close'), '✕', () => setOpenId(undefined))}
    </div>
  )

  const noteText = (note: TaskNote) => {
    // A coordinator that is no longer running replays no task lines; the table still has the title.
    const row = tasks.find(x => x.id === note.taskId)
    const { key, vars } = taskNoteText(note, chat.tasks[note.taskId] ?? (row && { description: row.title, durationMs: row.duration_ms }))
    return t(key, vars)
  }
  // A task notice or placed Mod card under a message ends its turn there.
  const placedGroups = buildPlacedGroups(chat.items, chat.mods.placed, id => notes.has(id))
  const turns = joinTurns(chat.items, placedGroups.splitAfter)
  const placedByAnchor = onModsRequest && chat.mods.placed.length ? placedGroups.group(turns) : undefined
  const renderPlaced = (anchor: string) =>
    onModsRequest &&
    placedByAnchor?.get(anchor)?.map(row => (
      <div key={`placed:${row.requestId}`} className="mod-placed">
        <ModView request={onModsRequest} component="Placed" instanceId={row.requestId} mods={chat.mods} t={t} rows={12} />
      </div>
    ))
  const feed = (
    <>
      {turns.map(({ item, ids }) => {
        const tail = ids.at(-1)!
        return (
          <Fragment key={item.id}>
            <Message
              item={item}
              lastId={tail}
              t={t}
              fallbackModel={chatModel}
              models={models}
              streaming={chat.busy && ids.includes(chat.streamingId ?? '')}
              role={item.kind === 'assistant' ? t('coordinatorRole') : undefined}
              taskCard={taskCard}
            />
            {renderPlaced(tail)}
            {notes.get(tail)?.map(note => <Note key={noteKey(note)} text={noteText(note)} />)}
          </Fragment>
        )
      })}
      {renderPlaced('')}
    </>
  )

  const lanes = TASK_LANES.map(({ key, states }) => {
    const list = tasks.filter(x => (states as readonly TaskState[]).includes(x.state))
    return (
      <div className="lane" key={key}>
        <h3>
          {t(key)}
          <span className="note">{list.length}</span>
        </h3>
        {list.length ? (
          list.map(x => (
            <button
              type="button"
              className="wcard"
              key={x.id}
              data-task={x.id}
              onClick={() => openTask(x.id)}
              onContextMenu={e => openMenu(e, x)}
            >
              <b>{x.title}</b>
              <span>{summaryOf(x)}</span>
              <span className="mono">{metaOf(x)}</span>
            </button>
          ))
        ) : (
          <p>—</p>
        )}
      </div>
    )
  })

  const menuTask = menu && (tasks.find(x => x.id === menu.task.id) ?? menu.task)
  const menuItem = (action: 'open' | 'done' | 'stop' | 'copy', ico: string, label: string, key: string, enabled = true) => (
    <button type="button" className="mi" role="menuitem" disabled={!enabled} onClick={() => menuAction(action)}>
      <span className="ico">{ico}</span>
      {label}
      <kbd>{key}</kbd>
    </button>
  )

  return (
    <section
      ref={viewRef}
      className={`projview${wide ? ' wide' : ''}`}
      id="projview"
      data-show={show}
      aria-label={t('projectsSection')}
      style={width ? ({ '--pvl': `min(${width}px, calc(100% - 320px))` } as CSSProperties) : undefined}
    >
      <div
        className="pv-chat"
        onDragOver={(e: DragEvent) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
        }}
        onDrop={(e: DragEvent) => {
          if (e.defaultPrevented || !e.dataTransfer.files.length) return
          e.preventDefault()
          setFiles([...files, ...e.dataTransfer.files])
        }}
      >
        {head}
        <QuoteOnSelect t={t} feed={feedRef} onQuote={onQuote} />
        <QuoteContext.Provider value={onQuote}>
        <div
          className="feed"
          ref={feedRef}
          aria-busy={chat.busy}
          onScroll={e => (atBottom.current = followScroll(e.currentTarget, atBottom.current, feedTop))}
        >
          {chat.start > 0 && onLoadEarlier && (
            <div className="older-sentinel">
              <button
                type="button"
                onClick={() => {
                  const feed = feedRef.current
                  if (feed) fromBottom.current = feed.scrollHeight - feed.scrollTop
                  onLoadEarlier()
                }}
              >
                {t('loadEarlier')}
              </button>
            </div>
          )}
          <TaskPreviewScope>{feed}</TaskPreviewScope>
          {chat.queued.map(item => (
            <Message key={item.id} item={item} t={t} streaming={false} queued />
          ))}
          {notes.get('')?.map(note => <Note key={noteKey(note)} text={noteText(note)} />)}
          {(chat.busy || running + blocked > 0) && (
            <div className="status-line" role="status">
              <span className="glyph">✻</span>
              <span className="verb shimmer">Coordinating…</span>
              {running + blocked > 0 && (
                <span>
                  {t('waitingTasks', { n: String(running + blocked) })}
                  {blocked > 0 && t('waitingApprovals', { n: String(blocked) })}
                </span>
              )}
            </div>
          )}
        </div>
        </QuoteContext.Provider>
        <div className="composer">
          <ModToasts toasts={chat.mods.toasts} />
          {onModsRequest && (
            <ModAbovePromptBand
              request={onModsRequest}
              mods={chat.mods}
              t={t}
              isWorking={chat.busy}
            />
          )}
          {chat.mode === 'elsewhere' && (
            <div className="notice" role="status">
              {t('openElsewhere')}
            </div>
          )}
          {chat.notice && (
            <div className="notice" role="status">
              {chat.notice}
            </div>
          )}
          {approval && (
            <AskDock
              approval={approval}
              more={ownApprovals.length - 1}
              cwd={chat.cwd ?? chat.workDir}
              t={t}
              onAnswer={(choice, extra) => onAnswer(approval, choice, extra)}
            />
          )}
          {signedOut && gate}
          <ChatComposer
            t={t}
            busy={chat.busy}
            disabled={chat.mode === 'elsewhere'}
            signedOut={signedOut}
            draft={draft}
            setDraft={setDraft}
            onSend={() => {
              if (!draft.trim() && !files.length) return
              atBottom.current = true
              onSend()
            }}
            onStop={onStop}
            onFocus={onFocus}
            quote={quote}
            onQuote={onQuote}
            files={files}
            setFiles={setFiles}
            placeholder={t('coordinatorPlaceholder')}
            targets={targets}
            tools={{
              ...tools,
              prompts,
              model: {
                model: chatModel,
                effort: chatEffort,
                models,
                onModel,
                onEffort,
                daybreak,
                contextWindow: { value: chatContextWindow, onChange: onContextWindow },
              },
            }}
          />
        </div>
      </div>
      {!wide && (
        <div
          className="pv-drag"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t('dragResize')}
          aria-valuenow={width}
          onPointerDown={drag}
          onKeyDown={dragKey}
          onDoubleClick={() => {
            setWidth(undefined)
            writeStored(WIDTH_KEY, undefined)
          }}
        />
      )}
      <aside className="pv-side" aria-label={t('panel')}>
        <div className="pv-tabs-bar">
          {menuButton}
          <DetailTabs<ProjectTab>
            panelId="project-details"
            label={t('panel')}
            tabs={visibleTabs}
            selected={tab}
            onSelect={id => {
              if (id === 'new') return setRightTab('new')
              setRightTab(id)
            }}
            onCloseTab={closeRightTab}
            onAddTab={() => setRightTab('new')}
            closeLabel={name => t('closeTab', { name })}
            addLabel={t('searchTabsPh')}
            addActive={tab === 'new'}
          />
          <div className="pv-tabs-actions">
            {seg}
            {tasksSelected && !open && ib(t('taskBoard'), '▦', () => setBoard(true))}
            {wideButton}
          </div>
        </div>
        <div
          id="project-details"
          role="tabpanel"
          aria-labelledby={`project-details-${tab}`}
          tabIndex={0}
          className="pv-tab-pane"
        >
          <div className="pv-tab-pane" hidden={!tasksSelected}>
            {open ? (
              <TaskPane
                key={open.id}
                t={t}
                project={project}
                task={open}
                chat={chat}
                model={modelOf(open)}
                effort={picks[open.id]?.effort ?? open.effort ?? chatEffort}
                models={models}
                head={taskHead(open)}
                approvals={chat.approvals.filter(a => a.agentId === open.id)}
                tools={tools}
                signedOut={signedOut}
                draft={taskDrafts[open.id] ?? ''}
                setDraft={v => setTaskDrafts(d => ({ ...d, [open.id]: v }))}
                files={taskFiles[open.id] ?? []}
                setFiles={next => setTaskFiles(f => ({ ...f, [open.id]: next }))}
                notice={taskNotice}
                followUntil={followUntil}
                meta={metaOf(open)}
                pick={picks[open.id] ?? {}}
                onPick={pick => setPicks(p => ({ ...p, [open.id]: pick }))}
                daybreak={daybreak}
                sent={sentTo[open.id] ?? []}
                dropSent={dropSent}
                onSend={() => void sendTask(open)}
                onAnswer={onAnswer}
                quote={taskQuotes[open.id]}
                onQuote={setTaskQuote}
              />
            ) : (
              sideList
            )}
          </div>
          <div className="pane" hidden={tasksSelected}>
            {tab === 'new' && (
              <NewTabPicker
                t={t}
                items={rawTabs.map(({ id, icon, label, count }) => ({ id, icon, label, count }))}
                openIds={new Set<string>(visibleTabs.map(x => x.id))}
                onPick={pickRightTab}
              />
            )}
            {workspaceTreeSupported && visibleTabs.some(x => x.id === 'workspace') && (
              <div hidden={!workspaceSelected}>
                <WorkspaceFiles
                  scope={workspaceTreeScope(project.id, uploadTo)}
                  sessionMode={chat.mode}
                  activityKey={`${workspaceActivityKey(chat)}:${project.updated_at}:${moved.length}`}
                  cwd={project.cwd ?? chat.workDir ?? chat.cwd}
                  onOpenFile={onOpenFile}
                  revealPath={workspaceReveal?.path}
                  revealSeq={workspaceReveal?.seq}
                  active={workspaceSelected && (!compact || show === 'tasks')}
                  t={t}
                />
              </div>
            )}
            {tab === 'context' && (
              <ContextPane
                t={t}
                chat={chat}
                models={models}
                onRefresh={onRefreshContext}
                onCompact={onCompact}
              />
            )}
            {tab === 'files' && (
              <FilesPane
                t={t}
                chat={chat}
                files={projectFiles}
                cwd={projectFilesCwd}
                onOpen={onOpenFile ?? (() => {})}
                onRevealInWorkspace={onRevealInWorkspace}
              />
            )}
            {visibleTabs.some(x => x.id === 'terminal') && (
              <div className="web-term-slot" hidden={tab !== 'terminal'}>
                <WebTerminal
                  active={tab === 'terminal' && (!compact || show === 'tasks')}
                  projectId={project.id}
                  cwd={project.cwd}
                  t={t}
                />
              </div>
            )}
            {visibleTabs.some(x => x.id === 'browser') && (
              <div className="builtin-browser-slot" hidden={tab !== 'browser'}>
                <BuiltinBrowser
                  id={`proj:${project.id}`}
                  active={tab === 'browser' && (!compact || show === 'tasks')}
                  previewOrigins={previewOrigins}
                  openRequest={browserRequest}
                  t={t}
                />
              </div>
            )}
            {visibleTabs.some(x => x.id === 'mcp-app') && (
              <div className="mcp-app-slot" hidden={tab !== 'mcp-app'}>
                <McpAppsPane
                  sessionId={project.coordinator_session_id ?? project.id}
                  active={tab === 'mcp-app' && (!compact || show === 'tasks')}
                  control={control}
                  items={chat.items}
                  mcpServers={chat.env?.mcpServers}
                  openRequest={mcpAppRequest}
                  onSendMessage={onMcpSendMessage}
                  onUpdateModelContext={onMcpUpdateModelContext}
                  onCountChange={setMcpAppCount}
                  t={t}
                />
              </div>
            )}
            {(visibleTabs.some(x => x.id === 'mods') || chat.mods.panes.length > 0) && (
              <div className="mods-slot" hidden={tab !== 'mods'}>
                <ModsTab
                  mods={chat.mods}
                  request={onModsRequest}
                  t={t}
                  canvasMod={canvasMod}
                  onModCanvas={onModCanvas}
                />
              </div>
            )}
          </div>
        </div>
      </aside>
      {board && (
        <Dialog t={t} title={t('taskBoardTitle')} xl onClose={() => setBoard(false)}>
          <div className="lanes wfd-lanes">{lanes}</div>
        </Dialog>
      )}
      {menu &&
        menuTask &&
        createPortal(
          <div ref={menuRef} className="pop ctxmenu" role="menu" aria-label={t('taskMenu')}>
            {menuItem('open', '↗', t('taskOpen'), 'O')}
            {menuItem('done', '✓', t('markDone'), 'D', menuTask.state === 'review')}
            {menuItem('stop', '■', t('stop'), 'S', isLive(menuTask))}
            <hr />
            {menuItem('copy', '⧉', t('copyBrief'), 'C', !!menuTask.brief)}
          </div>,
          document.body,
        )}
      {flash &&
        createPortal(
          <div className="flash" role="status" aria-live="polite">
            {flash}
          </div>,
          document.body,
        )}
    </section>
  )
}

function noteKey(note: TaskNote): string {
  return `${note.taskId}-${note.inTranscript ? 'log' : 'sys'}-${note.runId ?? note.n}`
}

function Note({ text }: { text: string }) {
  return (
    <div className="pj-note">
      <span className="g">↳</span>
      <span>{text}</span>
    </div>
  )
}
