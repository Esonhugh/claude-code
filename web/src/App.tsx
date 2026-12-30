import { type CSSProperties, type DragEvent, Fragment, type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  type AuthProvider,
  createSession,
  deleteTranscript,
  forkSession,
  getInfo,
  getSettings as getWebSettings,
  getUsage,
  listProjects,
  listRunning,
  listSchedules,
  listWorkspaceFiles,
  loadSidebar,
  openLocal,
  loadModels,
  loadTranscript,
  ApiError,
  NeedsTrustError,
  openCoordinator,
  openSessionSocket,
  patchProject,
  patchSettings,
  stopSession,
  type Project,
  type ProjectTask,
  type ScheduleItem,
  type Usage,
  type Daybreak,
  type WebSettings,
} from './api'
import { buildTeam, canChat, isFinished, taskName } from './agents'
import { AccountCard, ApiKeyDialog, LoginGate, useAccount } from './components/Account'
import { type AgentsView, agentTasks } from './components/Agents'
import {
  AskDock,
  ChatComposer,
  chatTools,
  ContextChip,
  GoalMenu,
  type MentionTarget,
  Pins,
} from './components/Composer'
import { type CustomizationTab, CustomizationView, isCustomizationTab } from './components/CustomizationView'
import { Dialog } from './components/Dialog'
import { AppDialog, type Motion, type Palette, type Theme } from './components/Dialogs'
import { PanelLeftIcon } from './components/Icons'
import type { ContextUsage } from './components/Settings'
import { AgentsContext, ChatContext, FilesContext, joinTurns, Message, modelOption, QuoteContext, QuoteOnSelect, replyPrompt, TeamBar } from './components/Message'
import {
  buildPlacedGroups,
  canvasTabMods,
  closeCanvasTab,
  MOD_CLIENT,
  MOD_LAYOUT,
  MOD_SURFACE,
  ModAbovePromptBand,
  ModCanvas,
  ModSite,
  ModSitesProvider,
  type ModThemeBackdropState,
  ModThemeLayer,
  ModToasts,
  ModView,
} from './components/Mods'
import { ImageViewer, Preview } from './components/Preview'
import { type BrowserOpenRequest } from './components/BuiltinBrowser'
import { type McpAppOpenRequest } from './components/McpApp'
import { ProjectDialog } from './components/ProjectDialog'
import { ScheduleView } from './components/ScheduleView'
import { SessionConfigDialog } from './components/SessionConfig'
import { ProjectView } from './components/ProjectView'
import { type DialogKind, Sidebar, type SidebarActivePage, type SidebarProject } from './components/Sidebar'
import { ProjectWorkspacePanel, SidePanel, type SideTab } from './components/SidePanel'
import { StartPage } from './components/StartPage'
import { ColumnDrag, type Columns, columnVars } from './components/ColumnDrag'
import { FootMenu, followScroll, formatElapsed, readStored, scrollToEnd, type T, writeStored } from './components/ui'
import { WebPreview } from './components/WebPreview'
import { chatMarkdown, exportFileName } from './exportChat'
import {
  baseName,
  dataUrlFile,
  filesBase,
  IMAGE_TYPES,
  joinWorkspacePath,
  mentionPath,
  readAsDataUrl,
  sessionFiles,
  setHome,
  tilde,
  uploadFile,
  workspaceRelativePath,
} from './files'
import { initialLang, type Lang, saveLang, translate } from './i18n'
import {
  type Approval,
  type ApprovalChoice,
  type ApprovalExtra,
  controlRequest,
  currentTodos,
  MOD_ANSWERS,
  mergeTaskNotes,
  type ModelOption,
  type ModPane,
  type PromptDecoration,
  newUuid,
  permissionResponse,
  REQUEST_PREFIX,
  type SessionEnv,
  type TaskNote,
  type ChatState,
  taskListTodos,
  teamName,
  type Todo,
  unsupportedControlResponse,
  isCompactCommand,
  isCompactPending,
  isConnectionDrop,
  userMessage,
  usesTaskList,
} from './protocol'
import { agentInputs, finishCoordinatorOpen, messageTarget, notesByItem, taskNoteText, workspaceTreeScope } from './projects'
import { turnSources } from './sources'
import { appReducer, type HistoryEntry, initialAppState, type SessionChat } from './store'
import { nativeCommand, type SlashCommand, withPageCommands } from './commands'
import type { TmuxSelection } from './tmux'
import { previewTarget, WebPreviewContext } from './webPreview'

const HISTORY_PAGE = 200
// About three minutes in all: longer than the server's 120 s WebSocket ping timeout.
const RECONNECT_WAITS = [500, 1000, 2000, 4000, 8000, 15000, 30000, 30000, 30000, 30000, 30000]
/** What the middle column shows: a file or chat image, a web page, or a Mod's pane. */
type Canvas =
  | { sessionId: string; path: string; line?: number; endLine?: number; lineSeq?: number; image?: { src: string; target: string } }
  | { sessionId: string; url: string }
  | { sessionId: string; mod: string }
const MODELS_KEY = 'claude-web-models'
const COMMANDS_KEY = 'claude-web-commands'
const COLUMNS_KEY = 'claude-web-columns'
const ENV_KEY = 'claude-web-env'
const THEME_KEY = 'claude-web-theme'
// The CLI's theme as last seen, the page's theme until one is picked in settings (also read by public/theme-init.js).
const CLI_THEME_KEY = 'claude-web-cli-theme'
const PALETTE_KEY = 'claude-web-palette'
const MOTION_KEY = 'claude-web-motion'
const DEFAULT_UI_NAME = 'EsonClaw'
const VERBS = ['Cogitating', 'Pondering', 'Brewing', 'Crunching']
const GLYPHS = ['·', '✢', '✳', '✶', '✻', '✽']
// The Messages API rejects larger inline images; those are uploaded instead.
const INLINE_IMAGE_BYTES = 5 * 1024 * 1024
// A pointer click on an upload also has a single-click action (open Artifact).
const IMAGE_DOUBLE_CLICK_MS = 500

/** Images go inline as image blocks; other files are uploaded and @-mentioned. */
async function prepareContent(
  sessionId: string,
  text: string,
  files: File[],
): Promise<{ text: string; images: string[] }> {
  const images: string[] = []
  const mentions: string[] = []
  for (const file of files) {
    if (IMAGE_TYPES.has(file.type) && file.size <= INLINE_IMAGE_BYTES) {
      images.push(await readAsDataUrl(file))
    } else {
      mentions.push(mentionPath((await uploadFile(sessionId, file)).path))
    }
  }
  return { text: [text, mentions.join(' ')].filter(Boolean).join('\n\n'), images }
}

const isNarrow = (px: number) => window.matchMedia(`(max-width: ${px}px)`).matches

/** `✻ Cogitating… 12s  esc 中断` while a turn runs. */
function StatusLine({ t, since, retry, onStop }: { t: T; since: number; retry?: ChatState['retry']; onStop: () => void }) {
  const [tick, setTick] = useState(0)
  const verb = useMemo(() => VERBS[Math.floor(Math.random() * VERBS.length)], [since])
  useEffect(() => {
    const id = setInterval(() => setTick(n => n + 1), 120)
    return () => clearInterval(id)
  }, [])
  const spinner = useMemo(() => ({ word: verb, message: null, suffix: '…', mode: 'responding' }), [verb])
  return (
    <ModSite component="Spinner" id="main" props={spinner}>
      {p => (
        <div className="status-line" role="status">
          <span className="glyph">{GLYPHS[tick % GLYPHS.length]}</span>
          <span className="verb shimmer">
            {String(p.message ?? p.word)}
            {String(p.suffix)}
          </span>
          <span className="mono">{formatElapsed(Date.now() - since)}</span>
          {retry && (
            // As the TUI's spinner row: the request failed and is tried again.
            <span className="retry">
              {t('apiRetry', {
                status: retry.status ? ` ${retry.status}` : '',
                s: String(Math.ceil(Math.max(0, retry.delayMs - (Date.now() - retry.at)) / 1000)),
                n: String(retry.attempt),
                max: String(retry.max),
              })}
            </span>
          )}
          <button type="button" onClick={onStop}>
            {t('escInterrupt')}
          </button>
        </div>
      )}
    </ModSite>
  )
}

/** A typeahead row a Mod offered (`prompt.autocomplete`). */
type ModRow = { text: string; label?: string; description?: string }

/** The page draws no session mode labels of its own (the TUI's `focus`, `memory paused`). */
const NO_MODES = { modes: [] }

/** Timestamp when the current turn started; StatusLine ticks elapsed internally. */
function useTurnStart(busy: boolean | undefined, view: string | null): number | undefined {
  const [since, setSince] = useState<number>()
  useEffect(() => setSince(busy ? Date.now() : undefined), [busy, view])
  return since
}

function mergeModelLists(primary: ModelOption[], extra: ModelOption[]): ModelOption[] {
  if (!extra.length) return primary
  const seen = new Set(primary.map(m => m.value))
  return [...primary, ...extra.filter(m => !seen.has(m.value))]
}

export function App() {
  const [state, dispatch] = useReducer(appReducer, initialAppState)
  const [lang, setLangState] = useState<Lang>(initialLang)
  const [theme, setThemeState] = useState<Theme>(() => readStored(THEME_KEY, readStored<Theme>(CLI_THEME_KEY, 'system')))
  const [palette, setPaletteState] = useState<Palette>(() => readStored(PALETTE_KEY, 'clay'))
  const [motion, setMotionState] = useState<Motion>(() => readStored(MOTION_KEY, 'system'))
  const [columns, setColumnsState] = useState<Columns>(() => readStored(COLUMNS_KEY, {}))
  const setColumns = (next: Columns) => {
    setColumnsState(next)
    writeStored(COLUMNS_KEY, next)
  }
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [quotes, setQuotes] = useState<Record<string, string>>({})
  const [attachments, setAttachments] = useState<Record<string, File[]>>({})
  const [preview, setPreview] = useState<Canvas>()
  const [chatImage, setChatImage] = useState<{
    sessionId: string; src: string; alt: string; opener: HTMLElement; menu?: { x: number; y: number }
  }>()
  const imageMenuRef = useRef<HTMLDivElement>(null)
  const imageClick = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Per session: the Mod panes put on the canvas (tabs beside the file shown there), and that file.
  const [canvasMods, setCanvasMods] = useState<Record<string, string[]>>({})
  const [canvasFile, setCanvasFile] = useState<Record<string, Exclude<Canvas, { mod: string }>>>({})
  const [info, setInfo] = useState<{ workspace?: string; tempRoot?: string; previewOrigins: string[]; version?: string; local?: boolean; brandIcon?: string; workspaceTree?: boolean; coordinatorMode?: boolean }>({
    previewOrigins: [],
  })
  const [brandIcon, setBrandIcon] = useState<string>()
  const [dragging, setDragging] = useState(false)
  const [sideTab, setSideTab] = useState<SideTab>('status')
  const [sideTabReq, setSideTabReq] = useState(0)
  const [tmuxSelection, setTmuxSelection] = useState<TmuxSelection>()
  const selectSideTab = useCallback((tab: SideTab) => {
    setTmuxSelection(undefined)
    setSideTab(tab)
    setSideTabReq(n => n + 1)
  }, [])
  const [sheetOpen, setSheetOpen] = useState(false)
  const [sideOpen, setSideOpen] = useState(() => !isNarrow(1080))
  const contextTabOpenRef = useRef(false)
  contextTabOpenRef.current = sideTab === 'context' && (sheetOpen || sideOpen)
  const refreshHistoryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(refreshHistoryTimer.current), [])
  const sideManual = useRef(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1080px)')
    const onChange = () => {
      if (!sideManual.current) setSideOpen(!mq.matches)
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  const openPanel = useCallback(() => {
    setPreview(undefined)
    if (isNarrow(760)) setSheetOpen(true)
    else {
      sideManual.current = true
      setSideOpen(true)
    }
  }, [])
  const closePanel = useCallback(() => {
    if (isNarrow(760)) setSheetOpen(false)
    else {
      sideManual.current = true
      setSideOpen(false)
    }
  }, [])
  const [agentsView, setAgentsView] = useState<AgentsView>({ kind: 'tree' })
  const [workflowId, setWorkflowId] = useState<string>()
  const [dialog, setDialog] = useState<DialogKind>()
  const [settingsTab, setSettingsTab] = useState<'general' | 'usage' | 'features' | 'config'>()
  const [configRevision, setConfigRevision] = useState(0)
  const [startError, setStartError] = useState<string>()
  const [trustDir, setTrustDir] = useState<string>()
  const [rewindTarget, setRewindTarget] = useState<string>()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => readStored('claude-web-sidebar-collapsed', false))
  const [workbenchPage, setWorkbenchPage] = useState<null | 'schedule' | { kind: 'customize'; tab: CustomizationTab }>(() => {
    if (typeof location === 'undefined') return null
    if (location.hash === '#schedule') return 'schedule'
    const cust = /^#customize(?:\/([a-z]+))?$/.exec(location.hash)
    if (cust) return { kind: 'customize', tab: isCustomizationTab(cust[1]) ? cust[1] : 'plugins' }
    return null
  })
  const [lastCustomizeTab, setLastCustomizeTab] = useState<CustomizationTab>('plugins')
  const [scheduleCount, setScheduleCount] = useState<number>(0)
  const [keyDialog, setKeyDialog] = useState<AuthProvider>()
  const [webSettings, setWebSettings] = useState<WebSettings>()
  const webSettingsRef = useRef<WebSettings | undefined>(undefined)
  webSettingsRef.current = webSettings
  const [projects, setProjects] = useState<Project[]>([])
  const [archivedProjects, setArchivedProjects] = useState<Project[]>([])
  const projectsRef = useRef(projects)
  projectsRef.current = projects
  // The project shown in place of the chat; its coordinator is `state.view`.
  const [projectId, setProjectId] = useState<string>()
  const navigation = useRef<{ sequence: number; projectId?: string }>({ sequence: 0 })
  const locationTarget = () => /^#([sp])=([\w-]+)$/.exec(location.hash)
  const parseWorkbenchHash = (hash: string): null | 'schedule' | { kind: 'customize'; tab: CustomizationTab } => {
    if (hash === '#schedule') return 'schedule'
    const cust = /^#customize(?:\/([a-z]+))?$/.exec(hash)
    if (cust) return { kind: 'customize', tab: isCustomizationTab(cust[1]) ? cust[1] : 'plugins' }
    return null
  }
  const restoreTo = useRef(locationTarget())
  const beginNavigation = (projectId?: string) => {
    restoreTo.current = null
    return (navigation.current = { sequence: navigation.current.sequence + 1, projectId })
  }
  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed(prev => {
      const next = !prev
      writeStored('claude-web-sidebar-collapsed', next)
      return next
    })
  }, [])
  useEffect(() => {
    listSchedules()
      .then(data => setScheduleCount(data.schedules.length))
      .catch(() => {})
  }, [])
  const [projectDialog, setProjectDialog] = useState<{ kind: 'new'; cwd?: string } | Project>()
  const [sessionConfigFor, setSessionConfigFor] = useState<HistoryEntry>()
  const pendingRequests = useRef(new Map<string, { id: string; settle: (response: Record<string, unknown>) => void }>())
  // The last session's models, with the provider they came from: another provider's list is stale.
  const [knownModels, setKnownModels] = useState<{ provider?: string; models: ModelOption[] }>(() => {
    const stored = readStored<unknown>(MODELS_KEY, [])
    return Array.isArray(stored) ? { models: stored as ModelOption[] } : (stored as { provider?: string; models: ModelOption[] })
  })
  const [knownCommands, setKnownCommands] = useState<SlashCommand[]>(() => readStored(COMMANDS_KEY, []))
  const [knownEnv, setKnownEnv] = useState<SessionEnv>(() => readStored(ENV_KEY, {}))
  const sockets = useRef(new Map<string, WebSocket>())
  const sshAutoRetried = useRef(new Set<string>())
  const requestSeq = useRef(0)
  const feedRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLButtonElement>(null)
  const stickToBottom = useRef(true)
  const feedTop = useRef(0)
  const [scrollTick, setScrollTick] = useState(0)
  const stateRef = useRef(state)
  stateRef.current = state

  const t: T = useCallback((key, vars) => translate(lang, key, vars), [lang])
  const account = useAccount(t)
  const signedOut = !!account.account && !account.account.kind
  const setLang = (next: Lang) => {
    setLangState(next)
    saveLang(next)
  }
  const setTheme = (next: Theme) => {
    setThemeState(next)
    writeStored(THEME_KEY, next)
  }
  const setPalette = (next: Palette) => {
    setPaletteState(next)
    writeStored(PALETTE_KEY, next)
  }
  const setMotion = (next: Motion) => {
    setMotionState(next)
    writeStored(MOTION_KEY, next)
  }

  const chat: SessionChat | undefined = state.view ? state.chats[state.view] : undefined
  // The session's own chat opens the page commands too (a project's boxes send everything to the session).
  const pagePalette = useMemo(() => {
    if (!chat) return {}
    const palette = withPageCommands(chat.commands, chat.terminalCommands, key => t(key))
    return { commands: palette.commands, hiddenCommands: palette.hidden }
  }, [chat?.commands, chat?.terminalCommands, t])
  const project = projects.find(p => p.id === projectId)
  const inProject = !workbenchPage && !!project && !!chat && project.coordinator_session_id === state.view
  const view = state.view
  useLayoutEffect(() => {
    setChatImage(undefined)
    return () => clearTimeout(imageClick.current)
  }, [view, inProject])
  const imageMenu = chatImage?.menu
  useLayoutEffect(() => {
    const el = imageMenuRef.current
    if (!el || !imageMenu) return
    el.style.left = `${Math.max(0, Math.min(imageMenu.x, innerWidth - el.offsetWidth - 8))}px`
    el.style.top = `${Math.max(0, Math.min(imageMenu.y, innerHeight - el.offsetHeight - 8))}px`
    el.querySelector('button')?.focus({ preventScroll: true })
    const dismiss = (e: PointerEvent) => {
      if (!e.composedPath().includes(el)) setChatImage(undefined)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [imageMenu])

  const showChatImage = (e: MouseEvent<HTMLDivElement>) => {
    const img = e.target
    if (!view || e.defaultPrevented || !(img instanceof HTMLImageElement) || !img.hasAttribute('data-chat-image') || !img.complete || !img.naturalWidth) return
    const src = img.getAttribute('src')
    if (!src) return
    const link = img.closest<HTMLAnchorElement>('a[href]')
    const rightClick = e.type === 'contextmenu'
    if (!rightClick && (link || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)) return
    e.preventDefault()
    e.stopPropagation()
    clearTimeout(imageClick.current)
    const opener = link ?? img.closest('button') ?? img
    if (opener === img) img.tabIndex = -1
    if (!rightClick) opener.focus({ preventScroll: true })
    setChatImage({ sessionId: view, src, alt: img.alt, opener, menu: rightClick ? { x: e.clientX, y: e.clientY } : undefined })
  }
  const treeScope = !workbenchPage && info.workspaceTree ? workspaceTreeScope(project?.id, view) : undefined
  const projectWorkspace = treeScope?.kind === 'project' ? treeScope.id : undefined
  const draftKey = view ?? ''
  const draft = drafts[draftKey] ?? ''
  const setDraft = (value: string) => setDrafts(d => ({ ...d, [draftKey]: value }))
  const files = attachments[draftKey] ?? []
  const setFiles = (next: File[]) => setAttachments(a => ({ ...a, [draftKey]: next }))
  const quote = quotes[draftKey]
  // What Mods did to a session's prompt box: a dim suggestion, marks on the text, typeahead rows.
  const [modPrompt, setModPrompt] = useState<
    Record<
      string,
      {
        suggestion?: string
        decorations?: PromptDecoration[]
        paint?: Record<string, PromptDecoration[]>
        rows?: ModRow[]
        for?: string
        start?: number
        end?: number
      }
    >
  >({})
  const [themeBackdrop, setThemeBackdrop] = useState<ModThemeBackdropState | null>(null)
  const draftsRef = useRef(drafts)
  draftsRef.current = drafts
  // The value the person typed last, so the edit the draft makes next is told to Mods as theirs.
  const typed = useRef<string | undefined>(undefined)
  const setDraftByPerson = (value: string) => {
    typed.current = value
    setDraft(value)
  }
  // Stable, so the messages that offer Reply do not draw again on every render.
  const quoteInChat = useCallback((text: string | undefined) => {
    const id = stateRef.current.view
    if (!id) return
    setQuotes(q => {
      const { [id]: _, ...rest } = q
      return text?.trim() ? { ...rest, [id]: text.trim() } : rest
    })
  }, [])
  // The server's own version until a session reports one (the start page has no session).
  const shownEnv = chat && Object.keys(chat.env).length ? chat.env : knownEnv
  const env: SessionEnv = useMemo(
    () => (info.version && !shownEnv.version ? { ...shownEnv, version: info.version } : shownEnv),
    [shownEnv, info.version],
  )
  const authProviderOf = (raw?: string) =>
    raw === 'openai' || raw === 'gemini' ? raw : 'anthropic'
  const chatApiProvider = chat?.env.account?.apiProvider
  const modelListProviderRef = useRef(new WeakMap<readonly unknown[], string>())
  if (chat?.models.length && account.account?.provider && !chatApiProvider) {
    if (!modelListProviderRef.current.has(chat.models)) {
      modelListProviderRef.current.set(chat.models, account.account.provider)
    }
  }
  const chatModelsProvider = chat?.models.length
    ? chatApiProvider
      ? authProviderOf(chatApiProvider)
      : modelListProviderRef.current.get(chat.models)
    : undefined
  const chatModelsMatchProvider =
    !chatModelsProvider ||
    !account.account?.provider ||
    chatModelsProvider === account.account.provider
  const sameProviderKnown = useMemo(
    () => (!knownModels.provider || knownModels.provider === account.account?.provider ? knownModels.models : []),
    [knownModels, account.account?.provider],
  )
  const models = useMemo(
    () =>
      chat?.models.length && chatModelsMatchProvider
        ? mergeModelLists(chat.models, sameProviderKnown)
        : sameProviderKnown,
    [chat?.models, chatModelsMatchProvider, sameProviderKnown],
  )
  const uiName = (webSettings ? webSettings.uiName : env.uiName) || DEFAULT_UI_NAME
  // /daybreak's access program applies to the ChatGPT (Codex) sign-in only, not an OpenAI API key.
  const daybreak =
    account.account?.kind === 'chatgpt' && webSettings
      ? {
          value: webSettings.daybreak ?? 'off',
          onChange: (value: Daybreak) => void patchSettings({ daybreak: value }).then(setWebSettings, () => {}),
        }
      : undefined
  const previewing = !!preview && preview.sessionId === view
  const since = useTurnStart(chat?.busy, view)

  const historyEntry = view ? state.history.find(h => h.id === view) : undefined
  const historyCwd = historyEntry?.cwd
  const chatSshHost = chat?.sshHost ?? historyEntry?.sshHost
  const chatCwd = chat?.cwd ?? chat?.workDir ?? project?.cwd ?? historyCwd
  const [workspaceReveal, setWorkspaceReveal] = useState<{ sessionId: string; path: string; seq: number }>()
  const [browserRequest, setBrowserRequest] = useState<(BrowserOpenRequest & { sessionId: string })>()
  const [mcpAppRequest, setMcpAppRequest] = useState<(McpAppOpenRequest & { sessionId: string })>()
  const mcpModelContextRef = useRef<Record<string, Record<string, string>>>({})
  const [projectTabReq, setProjectTabReq] = useState<{ tab: 'context' | 'workspace' | 'files' | 'browser' | 'mcp-app' | 'mods'; seq: number }>()

  const openFile = useCallback(
    (path: string, line?: number, endLine?: number) => {
      if (!view) return
      const target = joinWorkspacePath(path, chatCwd)
      setPreview(prev => ({
        sessionId: view,
        path: target,
        ...(line && { line }),
        ...(endLine && { endLine }),
        ...(line && { lineSeq: (prev && 'lineSeq' in prev ? prev.lineSeq ?? 0 : 0) + 1 }),
      }))
      setSheetOpen(false)
    },
    [view, chatCwd],
  )
  const canUseWorkspaceTree = Boolean(info.workspaceTree && (inProject || !chatSshHost || chat?.mode === 'live'))
  const revealInWorkspace = useCallback(
    (path: string) => {
      if (!view) return
      const target = joinWorkspacePath(path, chatCwd)
      const rel = workspaceRelativePath(target, chatCwd)
      const destTab: 'workspace' | 'files' = canUseWorkspaceTree && rel ? 'workspace' : 'files'
      setPreview(undefined)
      if (destTab === 'workspace') {
        setWorkspaceReveal(prev => ({ sessionId: view, path: target, seq: (prev?.seq ?? 0) + 1 }))
      }
      if (inProject) {
        setProjectTabReq(prev => ({ tab: destTab, seq: (prev?.seq ?? 0) + 1 }))
      } else {
        selectSideTab(destTab)
        openPanel()
      }
    },
    [view, chatCwd, canUseWorkspaceTree, inProject, selectSideTab, openPanel],
  )
  const isDesktopBrowser =
    typeof window !== 'undefined' &&
    Boolean((window as { claudeDesktop?: { browser?: unknown } }).claudeDesktop?.browser)
  const openInBrowser = useCallback(
    (url: string, opts?: { newTab?: boolean }) => {
      if (!view) return
      // Clear preview overlay so the native Electron WebContentsView is never obstructed.
      setPreview(undefined)
      setBrowserRequest(prev => ({ sessionId: view, url, newTab: opts?.newTab, seq: (prev?.seq ?? 0) + 1 }))
      if (inProject) {
        setProjectTabReq(prev => ({ tab: 'browser', seq: (prev?.seq ?? 0) + 1 }))
      } else {
        selectSideTab('browser')
        openPanel()
      }
    },
    [view, inProject, selectSideTab, openPanel],
  )
  const openInMcpApps = useCallback(
    (block: Extract<import('./protocol').Block, { kind: 'tool' }>) => {
      if (!view) return
      setPreview(undefined)
      setMcpAppRequest(prev => ({ sessionId: view, block, seq: (prev?.seq ?? 0) + 1 }))
      if (inProject) {
        setProjectTabReq(prev => ({ tab: 'mcp-app', seq: (prev?.seq ?? 0) + 1 }))
      } else {
        selectSideTab('mcp-app')
        openPanel()
      }
    },
    [view, inProject, selectSideTab, openPanel],
  )

  const chatItems = chat?.items
  const chatFiles = useMemo(() => (chatItems ? sessionFiles(chatItems, chatCwd) : []), [chatItems, chatCwd])
  const knownFiles = useMemo(() => {
    const map = new Map<string, string>()
    const baseCounts = new Map<string, number>()
    for (const f of chatFiles) {
      const base = baseName(f.path)
      baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1)
    }
    for (const f of chatFiles) {
      map.set(f.path, f.path)
      const rel = workspaceRelativePath(f.path, chatCwd)
      if (rel) map.set(rel, f.path)
      const base = baseName(f.path)
      if (baseCounts.get(base) === 1 && !map.has(base)) map.set(base, f.path)
    }
    return map
  }, [chatFiles, chatCwd])
  const filesValue = useMemo(
    () =>
      view
        ? {
            open: openFile,
            openImage: (src: string, n: number, target: string, clickCount: number) => {
              clearTimeout(imageClick.current)
              const open = () => {
                setPreview({ sessionId: view, path: t('chatImage', { n: String(n) }), image: { src, target } })
                setSheetOpen(false)
              }
              if (inProject || clickCount === 0) open()
              else if (clickCount === 1) imageClick.current = setTimeout(open, IMAGE_DOUBLE_CLICK_MS)
            },
            base: filesBase(view),
            cwd: chatCwd,
            revealInWorkspace: canUseWorkspaceTree ? revealInWorkspace : undefined,
            showFiles: () => {
              if (inProject) {
                setProjectTabReq(prev => ({ tab: 'files', seq: (prev?.seq ?? 0) + 1 }))
              } else {
                selectSideTab('files')
                openPanel()
              }
            },
          }
        : {},
    [view, openFile, chatCwd, canUseWorkspaceTree, revealInWorkspace, selectSideTab, openPanel, t, inProject],
  )
  const webPreviewValue = useMemo(() => {
    const target = (href: string) => previewTarget(href, { uiOrigin: location.origin, origins: info.previewOrigins })
    // Only Desktop has an unrestricted isolated WebContentsView Built-in Browser.
    // In Web mode, frameable loopback/--preview-origin links keep their inline `.link-preview` button
    // opening the dedicated `<WebPreview>` frame, while external links open in a new browser tab.
    const browserCanOpen = (href: string) => {
      if (!isDesktopBrowser) return false
      try {
        const u = new URL(href)
        return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== location.origin
      } catch {
        return false
      }
    }
    return {
      target,
      open: (url: string) => {
        const href = target(url)
        if (!view || !href) return
        if (isDesktopBrowser) openInBrowser(href)
        else setPreview({ sessionId: view, url: href })
      },
      label: t('preview'),
      openInBrowser: view ? openInBrowser : undefined,
      browserCanOpen,
      openFile: view ? openFile : undefined,
      revealInWorkspace: view && canUseWorkspaceTree ? revealInWorkspace : undefined,
      cwd: chatCwd,
      knownFiles,
      openInBrowserLabel: t('openInBrowser'),
      revealInWorkspaceLabel: t('locateInWorkspace'),
      openExternalLabel: t('openExternal'),
    }
  }, [view, info.previewOrigins, isDesktopBrowser, openInBrowser, openFile, canUseWorkspaceTree, revealInWorkspace, chatCwd, knownFiles, t])
  useEffect(() => {
    if (preview && !('mod' in preview)) setCanvasFile(f => ({ ...f, [preview.sessionId]: preview }))
  }, [preview])
  const openModCanvas = useCallback(
    (pane: ModPane) => {
      if (!view) return
      setCanvasMods(m => ({ ...m, [view]: [...(m[view] ?? []).filter(id => id !== pane.id), pane.id] }))
      setPreview({ sessionId: view, mod: pane.id })
      setSheetOpen(false)
    },
    [view],
  )
  const lastFocusedModPane = useRef<Record<string, string | undefined>>({})
  const modFocusTarget = chat?.mods.focusRequestedId ?? chat?.mods.shownId
  const modPanes = chat?.mods.panes
  useEffect(() => {
    const activeSession = state.view
    if (!activeSession || !modPanes || inProject) return
    const tracked = lastFocusedModPane.current[activeSession]
    if (tracked && !modPanes.some(p => p.id === tracked)) {
      delete lastFocusedModPane.current[activeSession]
    }
    if (!modFocusTarget || !modPanes.some(p => p.id === modFocusTarget)) return
    if (lastFocusedModPane.current[activeSession] === modFocusTarget) return
    lastFocusedModPane.current[activeSession] = modFocusTarget
    openPanel()
    selectSideTab('mods')
  }, [state.view, inProject, modFocusTarget, modPanes, openPanel, selectSideTab])

  const closeCanvas = (sessionId: string, closing: { mod: string } | 'file') => {
    const file = canvasFile[sessionId]
    const next = closeCanvasTab(canvasMods[sessionId] ?? [], !!file, closing)
    setCanvasMods(m => ({ ...m, [sessionId]: next.mods }))
    if (!next.keepFile) setCanvasFile(({ [sessionId]: _, ...rest }) => rest)
    setPreview(next.show === 'file' ? file : next.show && { sessionId, mod: next.show.mod })
    if (typeof closing === 'object' && 'mod' in closing) {
      if (lastFocusedModPane.current[sessionId] === closing.mod) {
        delete lastFocusedModPane.current[sessionId]
      }
      void requestAsync(sessionId, REQUEST_PREFIX.mods, {
        subtype: 'ui_close',
        id: closing.mod,
        client_id: MOD_CLIENT,
      }).catch(() => {})
    }
  }
  const tasks = chat?.tasks
  // The names Agent calls gave their agents, as a string so streaming does not rebuild the context.
  const agentNames = useMemo(
    () =>
      [...agentInputs(chat?.items ?? [])]
        .filter(([, input]) => input.name)
        .map(([id, input]) => `${id}\t${input.name}`)
        .join('\n'),
    [chat?.items],
  )
  const agentsValue = useMemo(() => {
    const byToolUse = new Map(
      Object.values(tasks ?? {})
        .filter(task => task.toolUseId)
        .map(task => [task.toolUseId!, task]),
    )
    const names = new Map(
      agentNames
        .split('\n')
        .filter(Boolean)
        .map(line => {
          const [id, name] = line.split('\t') as [string, string]
          return [id, { name }]
        }),
    )
    return {
      byToolUse,
      sentTo: (input: string) => {
        const target = messageTarget(input, names)
        return target && (tasks?.[target.to] ?? (target.toolUseId ? byToolUse.get(target.toolUseId) : undefined))
      },
      open: (taskId: string) => {
        const task = tasks?.[taskId]
        if (task?.type === 'local_workflow') {
          setWorkflowId(taskId)
          selectSideTab('workflow')
        } else {
          selectSideTab('agents')
          setAgentsView({ kind: 'task', id: taskId })
        }
        openPanel()
      },
    }
  }, [tasks, agentNames, selectSideTab, openPanel])
  useEffect(() => {
    setAgentsView({ kind: 'tree' })
    setWorkflowId(undefined)
    setTmuxSelection(undefined)
    setSheetOpen(false)
  }, [view, inProject, projectWorkspace])
  const items = chat?.items
  // An agent the main conversation started that handed back its report or ended, under the turn it ended in.
  const agentNotes = useMemo(
    () =>
      notesByItem(
        mergeTaskNotes(chat?.taskNotes ?? []).filter(note => {
          const task = tasks?.[note.taskId]
          return task !== undefined && (canChat(task) || task.type === 'local_bash' || task.type === 'local_workflow') && task.depth <= 1
        }),
        items ?? [],
      ),
    [chat?.taskNotes, tasks, items],
  )
  const agentNote = (note: TaskNote) => {
    const task = tasks?.[note.taskId]
    const { key, vars } = taskNoteText(note, task && { description: task.title ?? task.description, durationMs: task.durationMs })
    const done = key === 'taskFinishedNote'
    const kind = task?.type === 'local_bash' ? 'bash' : task?.type === 'local_workflow' ? 'workflow' : 'agent'
    const text = (
      {
        agent: { done: 'agentReturnedNote', failed: 'agentFailedNote', stopped: 'agentExitedNote' },
        bash: { done: 'bashDoneNote', failed: 'bashFailedNote', stopped: 'bashStoppedNote' },
        workflow: { done: 'workflowDoneNote', failed: 'workflowFailedNote', stopped: 'workflowStoppedNote' },
      } as const
    )[kind][done ? 'done' : key === 'taskFailedNote' ? 'failed' : 'stopped']
    return (
      <div className="pj-note agent-note" key={`${note.taskId}-${note.n}`}>
        <span className="g">{done ? '↩' : '■'}</span>
        <button type="button" onClick={() => agentsValue.open(note.taskId)}>
          {t(text, vars)} ›
        </button>
      </div>
    )
  }
  const sourcesById = useMemo(() => turnSources(items ?? [], agentsValue.byToolUse), [items, agentsValue])
  const chatTitle = state.history.find(h => h.id === view)?.title ?? 'Claude'

  const exportMarkdown = () => {
    if (!chat) return
    const text = chatMarkdown(chatTitle, chat.items, sourcesById, { you: t('you'), sources: t('sources') }, chat.model)
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = exportFileName(chatTitle, 'md')
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const exportPdf = () => {
    // The print dialog offers the document title as the PDF file name.
    const previous = document.title
    document.title = exportFileName(chatTitle, 'pdf').slice(0, -'.pdf'.length)
    window.print()
    document.title = previous
  }

  const historyLimit = useRef(HISTORY_PAGE)
  const [sidebarLoaded, setSidebarLoaded] = useState(false)
  const untitledRetries = useRef({ ids: '', count: 0 })
  // Bumped by each sidebar change made here (archive, pin, delete…): a listing
  // read before one would put the row back as it was, so it is read again.
  const sidebarEdits = useRef(0)
  const refreshHistory = useCallback(async (more = false) => {
    if (more) historyLimit.current += HISTORY_PAGE
    try {
      const edits = sidebarEdits.current
      const [data, running] = await Promise.all([loadSidebar(historyLimit.current), listRunning()])
      if (edits !== sidebarEdits.current) return refreshHistory()
      dispatch({ type: 'history', entries: data.sessions, folders: data.folders, more: data.more })
      dispatch({ type: 'running', ids: running.map(r => r.id) })
      // A running session listed by its id has no turn in its transcript yet. A page that is not
      // attached to it (e.g. reloaded just after its reply) gets no result to refresh on, so look
      // again a few times, backing off, until the CLI has written the turn. The retries are per
      // set of such sessions: a worker that only ever receives peer prompts stays listed by its
      // id for its whole run and must not use them up for the next reload.
      const untitled = data.sessions
        .filter(s => s.label === 'id' && running.some(r => r.id === s.id))
        .map(s => s.id)
        .sort()
        .join(',')
      if (untitled !== untitledRetries.current.ids) untitledRetries.current = { ids: untitled, count: 0 }
      if (untitled && untitledRetries.current.count < 5) {
        setTimeout(() => void refreshHistory(), 500 * 2 ** untitledRetries.current.count++)
      }
      const all = await listProjects()
      setProjects(all.filter(p => !p.archived_at))
      setArchivedProjects(all.filter(p => p.archived_at))
      setSidebarLoaded(true)
    } catch {
      // The sidebar keeps what it has; the next refresh retries.
    }
  }, [])

  useEffect(() => {
    document.documentElement.lang = lang
  }, [lang])
  useEffect(() => {
    const root = document.documentElement
    if (theme === 'system') delete root.dataset.theme
    else root.dataset.theme = theme
    if (palette === 'default') delete root.dataset.palette
    else root.dataset.palette = palette
    if (motion === 'reduce') root.dataset.motion = motion
    else delete root.dataset.motion
  }, [theme, palette, motion])
  useEffect(() => {
    // In the desktop app, its window's native appearance (title bar, menus, scroll bars) follows.
    const desktop = (window as { claudeDesktop?: { setTheme?: (mode: Theme) => void } }).claudeDesktop
    desktop?.setTheme?.(theme)
  }, [theme])
  useEffect(() => {
    document.title = uiName
  }, [uiName])
  useEffect(() => {
    document.body.classList.toggle('nosess', !!workbenchPage || (!chat && !projectWorkspace))
    document.body.classList.toggle('art', !workbenchPage && previewing)
    document.body.classList.toggle('proj', inProject)
    document.body.classList.toggle('side-closed', !sideOpen)
  }, [workbenchPage, chat, previewing, inProject, projectWorkspace, sideOpen])

  useEffect(() => {
    void refreshHistory()
    getWebSettings().then(setWebSettings, () => {})
    getInfo().then(
      res => {
        setHome(res.home)
        if (res.theme) {
          writeStored(CLI_THEME_KEY, res.theme)
          if (readStored<Theme | undefined>(THEME_KEY, undefined) === undefined) setThemeState(res.theme)
        }
        setInfo({ workspace: res.workspace, tempRoot: res.temp_root, previewOrigins: res.preview_origins ?? [], version: res.version, local: res.local, brandIcon: res.brand_icon, workspaceTree: res.workspace_tree, coordinatorMode: res.coordinator_mode })
      },
      () => {},
    )
    const map = sockets.current
    return () => {
      for (const socket of map.values()) socket.close()
    }
  }, [refreshHistory])

  useEffect(() => {
    if (dialog !== 'settings') return
    getWebSettings().then(setWebSettings, () => {})
  }, [dialog])

  const promptSuggestionsEnabled = webSettings?.features.promptSuggestions
  useEffect(() => {
    if (promptSuggestionsEnabled === undefined) return
    const paused = !promptSuggestionsEnabled
    for (const id of sockets.current.keys()) {
      requestSeq.current += 1
      sockets.current.get(id)?.send(
        JSON.stringify(
          controlRequest(`${REQUEST_PREFIX.promptSuggestions}${requestSeq.current}`, {
            subtype: 'set_prompt_suggestions_paused',
            paused,
          }),
        ) + '\n',
      )
    }
    if (paused) {
      for (const [id, c] of Object.entries(stateRef.current.chats)) {
        if (c.suggestion) {
          dispatch({ type: 'chat', id, action: { type: 'local', patch: { suggestion: undefined } } })
        }
      }
    }
  }, [promptSuggestionsEnabled])

  useEffect(() => {
    const url = info.brandIcon
    if (!url) return
    let active = true
    const image = new Image()
    image.src = url
    // Switch both marks only once the replacement is usable in this renderer.
    image.decode().then(() => { if (active) setBrandIcon(url) }, () => {})
    return () => { active = false }
  }, [info.brandIcon])

  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!link || !brandIcon) return
    const { href, type } = link
    link.type = 'image/png'
    link.href = brandIcon
    return () => {
      link.type = type
      link.href = href
    }
  }, [brandIcon])

  // Messages that arrived while the reader was scrolled up, for the "↓ N new messages" button.
  const [newBelow, setNewBelow] = useState(0)
  const shownTurns = useRef<{ view?: string | null; n: number }>({ n: 0 })
  // An earlier page lands above the reader; keep what they were looking at in place.
  const fromBottom = useRef<number>(undefined)
  const pinToBottom = useCallback(() => {
    stickToBottom.current = true
    setNewBelow(0)
    const feed = feedRef.current
    if (feed) {
      feed.style.overflowAnchor = 'none'
      scrollToEnd(feed, feedTop)
    }
    setScrollTick(n => n + 1)
  }, [])
  useLayoutEffect(() => {
    const feed = feedRef.current
    if (!feed || fromBottom.current === undefined) return
    feed.scrollTop = feed.scrollHeight - fromBottom.current
    feedTop.current = feed.scrollTop
    fromBottom.current = undefined
  }, [chat?.items])
  useLayoutEffect(() => {
    const feed = feedRef.current
    const n = chat?.items.length ?? 0
    const seen = shownTurns.current
    if (seen.view !== view) feedTop.current = 0
    if (seen.view === view && n > seen.n && !stickToBottom.current) setNewBelow(k => k + n - seen.n)
    if (seen.view !== view || stickToBottom.current) setNewBelow(0)
    shownTurns.current = { view, n }
    if (!feed || !stickToBottom.current || fromBottom.current !== undefined) return
    // Pinned to the bottom, the page follows the end itself; scroll anchoring would instead move
    // the view up when a reply laid out late is shorter than its estimate, which reads as the
    // reader scrolling up. A reader who scrolled up gets anchoring back (onScroll below).
    feed.style.overflowAnchor = 'none'
    scrollToEnd(feed, feedTop)
    // Replies off screen are laid out only when scrolled to (content-visibility), and queued
    // bubbles + Send now render on the next paint; follow until the height holds for two frames.
    let height = feed.scrollHeight
    let same = 0
    let frames = 0
    let frame = requestAnimationFrame(function settle() {
      if (!stickToBottom.current) return
      scrollToEnd(feed, feedTop)
      same = feed.scrollHeight === height ? same + 1 : 0
      height = feed.scrollHeight
      if (same < 2 && ++frames < 20) frame = requestAnimationFrame(settle)
    })
    return () => cancelAnimationFrame(frame)
  }, [chat?.items, chat?.queued, chat?.approvals, chat?.busy, chat?.taskNotes, view, scrollTick])
  const hasFeed = Boolean(chat && !inProject)
  useEffect(() => {
    const feed = feedRef.current
    if (!feed || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (!stickToBottom.current) return
      feed.style.overflowAnchor = 'none'
      scrollToEnd(feed, feedTop)
    })
    ro.observe(feed)
    return () => ro.disconnect()
  }, [view, hasFeed])

  // The server's own list, so a new browser or the first session already has the discovered models.
  const provider = account.account?.provider
  const prevProviderRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!provider) return
    if (prevProviderRef.current && prevProviderRef.current !== provider) {
      dispatch({ type: 'startOptions', patch: { model: undefined, effort: undefined } })
    }
    prevProviderRef.current = provider
  }, [provider])
  const activeProviderKey = provider ? account.account?.keys.find(k => k.provider === provider) : undefined
  const accountSignature = account.account
    ? `${account.account.provider}:${account.account.kind ?? ''}:${account.account.source ?? ''}:${activeProviderKey?.source ?? ''}:${activeProviderKey?.tail ?? ''}:${activeProviderKey?.base_url ?? ''}:${account.revision}`
    : ''
  // Asked again on each return to the start page: a session may have saved another model.
  const [startModel, setStartModel] = useState<string>()
  const onStartPage = state.view === null
  const lastFetchedSig = useRef<string>('')
  useEffect(() => {
    const authChanged = Boolean(accountSignature) && accountSignature !== lastFetchedSig.current
    if (!onStartPage && !authChanged) return
    if (accountSignature) lastFetchedSig.current = accountSignature
    let cancelled = false
    loadModels().then(
      ({ models, model }) => {
        if (cancelled) return
        setStartModel(model)
        if (!models.length) return
        const known = { provider, models }
        setKnownModels(known)
        writeStored(MODELS_KEY, known)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [accountSignature, onStartPage, provider])
  useEffect(() => {
    if (chat?.models.length && chatModelsMatchProvider) {
      setKnownModels(prev => {
        const extra = !prev.provider || prev.provider === account.account?.provider ? prev.models : []
        const known = { provider: account.account?.provider, models: mergeModelLists(chat.models, extra) }
        writeStored(MODELS_KEY, known)
        return known
      })
    }
  }, [chat?.models, chatModelsMatchProvider, account.account?.provider])
  useEffect(() => {
    if (chat?.commands.length) {
      setKnownCommands(chat.commands)
      writeStored(COMMANDS_KEY, chat.commands)
    }
  }, [chat?.commands])
  const chatEnv = chat?.env
  useEffect(() => {
    if (chatEnv && Object.keys(chatEnv).length) {
      setKnownEnv(chatEnv)
      writeStored(ENV_KEY, chatEnv)
    }
  }, [chatEnv])

  const send = (id: string, msg: unknown) => {
    sockets.current.get(id)?.send(JSON.stringify(msg) + '\n')
  }

  const request = (id: string, prefix: string, body: Record<string, unknown>) => {
    requestSeq.current += 1
    const requestId = `${prefix}${requestSeq.current}`
    send(id, controlRequest(requestId, body))
    return requestId
  }

  /** Sends a control request and resolves with its success body. */
  const requestAsync = (id: string, prefix: string, body: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (!sockets.current.has(id)) {
        reject(new Error(t('statusIdle')))
        return
      }
      const requestId = request(id, prefix, body)
      pendingRequests.current.set(requestId, {
        id,
        settle: response => {
          if (response.subtype === 'error') reject(new Error(String(response.error ?? 'error')))
          else resolve((response.response ?? {}) as Record<string, unknown>)
        },
      })
    })

  const requestAsyncRef = useRef(requestAsync)
  requestAsyncRef.current = requestAsync
  // Stable per session so the dialogs do not refetch on every render.
  const control = useMemo(
    () =>
      view && chat?.mode === 'live'
        ? (body: Record<string, unknown>) => requestAsyncRef.current(view, REQUEST_PREFIX.ext, body)
        : undefined,
    [view, chat?.mode],
  )

  const stopTask = (id: string, taskId: string) =>
    request(id, REQUEST_PREFIX.stopTask, { subtype: 'stop_task', task_id: taskId })

  const sendToTask = async (
    id: string,
    taskId: string,
    text: string,
    pick: { model?: string; effort?: string } = {},
  ): Promise<void> => {
    await requestAsync(id, REQUEST_PREFIX.taskMessage, {
      subtype: 'send_task_message',
      task_id: taskId,
      text,
      ...pick,
    })
  }

  const getSettings = (id: string) => request(id, REQUEST_PREFIX.settings, { subtype: 'get_settings' })

  const bootstrapLiveSession = (id: string) => {
    request(id, REQUEST_PREFIX.initialize, {
      subtype: 'initialize',
      promptSuggestions: true,
      agentProgressSummaries: true,
    })
    if (webSettingsRef.current?.features.promptSuggestions === false) {
      request(id, REQUEST_PREFIX.promptSuggestions, {
        subtype: 'set_prompt_suggestions_paused',
        paused: true,
      })
    }
    // This page draws Mods' panes, band, themes and toasts (the session refuses when it runs no Mods).
    request(id, REQUEST_PREFIX.mods, {
      subtype: 'ui_attach',
      surface: MOD_SURFACE,
      client_id: MOD_CLIENT,
      viewport: MOD_LAYOUT,
      answers: MOD_ANSWERS,
      draws: ['Theme'],
    })
    request(id, REQUEST_PREFIX.mods, { subtype: 'ui_panes', client_id: MOD_CLIENT })
    request(id, REQUEST_PREFIX.rewindPoints, { subtype: 'rewind_points' })
    getSettings(id)
    request(id, REQUEST_PREFIX.apps, { subtype: 'codex_apps' })
    // A session picked up mid-life has had turns already; a new one has nothing to count yet.
    if (stateRef.current.chats[id]?.items.length) request(id, REQUEST_PREFIX.context, { subtype: 'get_context_usage' })
  }
  const bootstrapLiveSessionRef = useRef(bootstrapLiveSession)
  bootstrapLiveSessionRef.current = bootstrapLiveSession

  const syncFrontendAfterConfigChange = (key?: string, value?: unknown, fromConfigTab = false) => {
    getWebSettings().then(setWebSettings, () => {})
    if (!fromConfigTab) setConfigRevision(v => v + 1)
    for (const sid of sockets.current.keys()) {
      getSettings(sid)
      request(sid, REQUEST_PREFIX.context, {
        subtype: 'get_context_usage',
        ...(contextTabOpenRef.current ? {} : { include_details: false }),
      })
    }
    if (key === 'prefersReducedMotion' && typeof value === 'boolean') {
      setMotion(value ? 'reduce' : 'system')
    }
    if (key === 'theme' && typeof value === 'string') {
      setTheme(value.startsWith('light') ? 'light' : value.startsWith('dark') ? 'dark' : 'system')
    }
  }
  const syncFrontendAfterConfigChangeRef = useRef(syncFrontendAfterConfigChange)
  syncFrontendAfterConfigChangeRef.current = syncFrontendAfterConfigChange

  const attach = async (id: string, current = () => true): Promise<void> => {
    // Stream deltas come many times a frame; they are drawn once per frame.
    // Anything else draws the deltas before it first, so the order holds.
    let deltas: unknown[] = []
    let frame = 0
    const flush = () => {
      cancelAnimationFrame(frame)
      frame = 0
      if (!deltas.length) return
      const raws = deltas
      deltas = []
      dispatch({ type: 'chat', id, action: { type: 'messages', raws } })
    }
    let accepted = false
    const socket = await openSessionSocket(id, raw => {
      if (!accepted && !current()) return
      if ((raw as { type?: string }).type === 'stream_event') {
        deltas.push(raw)
        frame ||= requestAnimationFrame(flush)
        return
      }
      flush()
      const msg = raw as { type?: string; subtype?: string; response?: Record<string, unknown> }
      if (msg.type === 'system' && msg.subtype === 'session_respawned') {
        bootstrapLiveSessionRef.current(id)
        return
      }
      if (msg.type === 'system' && msg.subtype === 'config_changed') {
        syncFrontendAfterConfigChangeRef.current()
        return
      }
      const requestId = msg.type === 'control_response' ? msg.response?.request_id : undefined
      const pending = typeof requestId === 'string' && pendingRequests.current.get(requestId)
      if (pending) {
        pendingRequests.current.delete(requestId as string)
        pending.settle(msg.response!)
      }
      dispatch({ type: 'chat', id, action: { type: 'message', raw } })
      const reply = unsupportedControlResponse(raw)
      if (reply) socket.send(JSON.stringify(reply) + '\n')
      const ask = raw as { type?: string; request_id?: unknown; request?: Record<string, unknown> }
      if (ask.type === 'control_request' && typeof ask.request_id === 'string' && (MOD_ANSWERS as readonly unknown[]).includes(ask.request?.subtype)) {
        void modAnswer.current(id, ask.request!).then(response =>
          socket.send(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: ask.request_id, response } }) + '\n'),
        )
      }
      if (
        typeof requestId === 'string' &&
        (requestId.startsWith(REQUEST_PREFIX.effort) ||
          (requestId.startsWith(REQUEST_PREFIX.model) && msg.response?.subtype === 'success'))
      ) {
        getSettings(id)
        if (requestId.startsWith(REQUEST_PREFIX.model)) {
          request(id, REQUEST_PREFIX.context, {
            subtype: 'get_context_usage',
            ...(contextTabOpenRef.current ? {} : { include_details: false }),
          })
        }
      }
      if ((raw as { type?: string }).type === 'result') {
        getSettings(id)
        request(id, REQUEST_PREFIX.context, {
          subtype: 'get_context_usage',
          ...(contextTabOpenRef.current ? {} : { include_details: false }),
        })
        request(id, REQUEST_PREFIX.rewindPoints, { subtype: 'rewind_points' })
        request(id, REQUEST_PREFIX.apps, { subtype: 'codex_apps' })
        // The CLI flushes the turn to the transcript up to ~100 ms after its result; coalesce into one scan.
        clearTimeout(refreshHistoryTimer.current)
        refreshHistoryTimer.current = setTimeout(() => void refreshHistory(), 250)
      }
    })
    if (!current()) {
      socket.close()
      return
    }
    accepted = true
    socket.addEventListener('close', event => {
      flush()
      if (sockets.current.get(id) !== socket) return
      sockets.current.delete(id)
      // 1011: the session process failed; the reason carries its exit code and last stderr line.
      const ended = event.code === 1011 && event.reason ? t('sessionEndedReason', { reason: event.reason }) : t('sessionEnded')
      // Nothing will answer the requests still in flight on this socket.
      for (const [requestId, pending] of pendingRequests.current) {
        if (pending.id !== id) continue
        pendingRequests.current.delete(requestId)
        pending.settle({ subtype: 'error', error: ended })
      }
      if (isConnectionDrop(event.code)) {
        void openOnce(`r:${id}`, () => reconnect(id))
        return
      }
      const chatNow = stateRef.current.chats[id]
      const transientSSHDrop =
        event.code === 1011 &&
        Boolean(chatNow?.sshHost) &&
        Boolean(chatNow?.items.length) &&
        /exit 255\b|Connection (?:closed|reset)|Broken pipe|Operation timed out/i.test(event.reason)
      if (transientSSHDrop && !sshAutoRetried.current.has(id)) {
        sshAutoRetried.current.add(id)
        dispatch({ type: 'mode', id, mode: 'connecting' })
        setTimeout(() => {
          if (stateRef.current.chats[id]?.mode === 'connecting') {
            void resume(id)
          }
        }, 1500)
        return
      }
      sshAutoRetried.current.delete(id)
      dispatch({ type: 'mode', id, mode: 'readonly' })
      const lastItem = stateRef.current.chats[id]?.items.at(-1)
      const duplicateError =
        lastItem?.kind === 'error' &&
        Boolean(event.reason) &&
        (lastItem.text.includes(event.reason.replace(/… \(exit \d+\)$/, '').replace(/ \(exit \d+\)$/, '')) ||
          ended.includes(lastItem.text))
      if (!duplicateError) {
        dispatch({ type: 'chat', id, action: { type: 'error', text: ended } })
      }
      void refreshHistory()
    })
    sockets.current.set(id, socket)
    dispatch({ type: 'mode', id, mode: 'live' })
    bootstrapLiveSession(id)
  }

  /**
   * The connection dropped while the session may still run: attach again, waiting while the
   * server still counts the dead socket as attached (it notices within its ping timeout).
   */
  const reconnect = async (id: string) => {
    dispatch({ type: 'mode', id, mode: 'connecting' })
    for (const wait of RECONNECT_WAITS) {
      await new Promise(resolve => setTimeout(resolve, wait))
      if (sockets.current.has(id) || !stateRef.current.chats[id]) return
      const running = await listRunning().catch(() => undefined)
      if (!running) continue
      const live = running.find(r => r.id === id)
      if (!live) break
      if (live.attached) continue
      try {
        await attach(id)
        return
      } catch {
        // Taken by another tab or gone in the meantime: look again.
      }
    }
    // Not running any more, or unreachable: a send resumes it.
    dispatch({ type: 'mode', id, mode: 'readonly' })
    dispatch({ type: 'chat', id, action: { type: 'local', patch: { notice: t('sessionDisconnected') } } })
    void refreshHistory()
  }

  const loadInto = async (id: string, before?: number, current = () => true) => {
    const page = await loadTranscript(id, before)
    if (!current()) return
    dispatch({
      type: 'loaded',
      id,
      messages: page.messages,
      start: page.start,
      workDir: page.cwd,
      sshHost: page.ssh_host,
      prepend: before !== undefined,
      rewindPoints: page.rewindPoints,
      settings: page.settings,
      sessionMode: page.sessionMode,
    })
    if (before === undefined && (page.sessionMode === 'coordinator' || info.coordinatorMode)) {
      setSideTab('agents')
    }
  }

  // A reload reopens the session or project in the address while a click on its row may open
  // it too: both opens would attach, and the server refuses the second socket, which then ends
  // the first one's view. Overlapping opens of one target share the first.
  const opening = useRef(new Map<string, Promise<void>>())
  const openOnce = (key: string, open: () => Promise<void>) => {
    const pending = opening.current.get(key)
    if (pending) return pending
    const run = open().finally(() => opening.current.delete(key))
    opening.current.set(key, run)
    return run
  }

  const openSession = (entry: HistoryEntry): Promise<void> => {
    beginNavigation()
    setWorkbenchPage(null)
    setProjectId(undefined)
    stickToBottom.current = true
    feedTop.current = 0
    if (info.coordinatorMode || stateRef.current.chats[entry.id]?.coordinatorMode) {
      setSideTab('agents')
    }
    dispatch({ type: 'view', id: entry.id })
    return openOnce(`s:${entry.id}`, () => loadSession(entry))
  }
  const loadSession = async (entry: HistoryEntry) => {
    if (stateRef.current.chats[entry.id]) return reclaim(entry.id)
    dispatch({ type: 'mode', id: entry.id, mode: 'readonly', workDir: entry.cwd, sshHost: entry.sshHost })
    const findLive = async () => (await listRunning().catch(() => [])).find(r => r.id === entry.id)
    for (let wait = 200; ; wait *= 2) {
      try {
        await loadInto(entry.id)
        break
      } catch (err) {
        // A running session's turn reaches its transcript up to 100 ms after the reply, so a
        // reload right after one can find nothing yet; read again before giving up. Any other
        // error (a failed read, the server gone) is shown at once.
        const notWrittenYet = err instanceof ApiError && err.status === 404
        const live = notWrittenYet ? await findLive() : undefined
        if (live) {
          if (wait <= 1600) {
            await new Promise(resolve => setTimeout(resolve, wait))
            continue
          }
          // Still running with nothing to read (a worker fed only peer prompts never writes a
          // visible turn): open it empty and attach below rather than report it missing.
          dispatch({
            type: 'loaded',
            id: entry.id,
            messages: [],
            start: 0,
            workDir: live.work_dir,
            sshHost: live.ssh_host ?? entry.sshHost,
          })
          break
        }
        dispatch({
          type: 'chat',
          id: entry.id,
          action: { type: 'error', text: err instanceof Error ? err.message : String(err) },
        })
        return
      }
    }
    // A session still running with no tab attached is picked up directly.
    const live = await findLive()
    if (live?.attached) {
      dispatch({
        type: 'mode',
        id: entry.id,
        mode: 'elsewhere',
        workDir: live.work_dir,
        sshHost: live.ssh_host ?? entry.sshHost,
      })
    } else if (live) {
      dispatch({
        type: 'mode',
        id: entry.id,
        mode: 'connecting',
        workDir: live.work_dir,
        sshHost: live.ssh_host ?? entry.sshHost,
      })
      await attach(entry.id).catch(() => {})
    }
  }

  /** A chat open in another tab: once that tab lets go, this one takes the session (or its transcript). */
  const reclaim = async (id: string) => {
    if (stateRef.current.chats[id]?.mode !== 'elsewhere') return
    const live = (await listRunning().catch(() => undefined))?.find(r => r.id === id)
    if (live?.attached || stateRef.current.chats[id]?.mode !== 'elsewhere') return
    if (live) {
      dispatch({ type: 'mode', id, mode: 'connecting', workDir: live.work_dir, sshHost: live.ssh_host })
      await attach(id).catch(() => {})
    } else dispatch({ type: 'mode', id, mode: 'readonly' })
  }
  // Back from the other tab (where it was closed): try again.
  useEffect(() => {
    const onFocus = () => {
      const id = stateRef.current.view
      if (id && stateRef.current.chats[id]?.mode === 'elsewhere') void openOnce(`s:${id}`, () => reclaim(id))
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  })

  /**
   * Shows a project: attaches if its coordinator is already running, starts the initial
   * coordinator for a brand-new project, or opens a stopped project read-only until the user
   * focuses the composer or sends a message (matching normal sessions).
   */
  const openProject = (p: Project): Promise<void> => {
    const previous = navigation.current
    const pending = previous.projectId === p.id && opening.current.get(`p:${previous.sequence}`)
    if (pending) return pending
    const target = beginNavigation(p.id)
    const current = () => navigation.current === target
    setWorkbenchPage(null)
    setSidebarOpen(false)
    setPreview(undefined)
    setStartError(undefined)
    setProjectId(p.id)
    // Reselecting the open project keeps its view (and the task drafts in it) mounted.
    if (previous.projectId !== p.id) dispatch({ type: 'view', id: null })
    const existingId = p.coordinator_session_id
    if (existingId) {
      return openOnce(`p:${target.sequence}`, async () => {
        const live = (await listRunning().catch(() => [])).find(r => r.id === existingId)
        if (!current()) return
        setProjects(list => list.map(x => (x.id === p.id ? { ...x, running: !!live } : x)))
        dispatch({ type: 'view', id: existingId })
        const existingChat = stateRef.current.chats[existingId]
        const empty = () => {
          if (current()) dispatch({ type: 'loaded', id: existingId, messages: [], start: 0, workDir: p.cwd })
        }
        if (!existingChat || existingChat.mode === 'connecting') {
          dispatch({ type: 'mode', id: existingId, mode: live ? 'connecting' : 'readonly', workDir: p.cwd })
          await loadInto(existingId, undefined, current).catch(empty)
        } else if (!live && existingChat.mode !== 'readonly') {
          dispatch({ type: 'mode', id: existingId, mode: 'readonly', workDir: p.cwd })
        }
        if (!current() || !live) return
        if (sockets.current.has(existingId)) return
        if (live.attached) {
          dispatch({ type: 'mode', id: existingId, mode: 'elsewhere' })
          return
        }
        dispatch({ type: 'mode', id: existingId, mode: 'connecting', workDir: live.work_dir })
        await attach(existingId, current).catch(err => {
          if (!current()) return
          dispatch({ type: 'mode', id: existingId, mode: 'readonly' })
          setStartError(t('connectFailed', { error: err instanceof Error ? err.message : String(err) }))
        })
      })
    }
    let selected: string | undefined
    return openOnce(`p:${target.sequence}`, () => finishCoordinatorOpen(current, {
      open: () => openCoordinator(p.id),
      select: created => {
        selected = created.session_id
        const id = selected
        setProjects(list => list.map(x => (x.id === p.id ? { ...x, coordinator_session_id: id, running: true } : x)))
        dispatch({ type: 'view', id })
      },
      prepare: async created => {
        const id = created.session_id
        const existing = stateRef.current.chats[id]
        if (existing && existing.mode !== 'connecting') return
        dispatch({ type: 'mode', id, mode: 'connecting' })
        const empty = () => {
          if (current()) dispatch({ type: 'loaded', id, messages: [], start: 0, workDir: created.work_dir })
        }
        if (created.fresh) empty()
        else await loadInto(id, undefined, current).catch(empty)
      },
      attach: async ({ session_id: id }) => {
        if (sockets.current.has(id)) return
        const running = await listRunning().catch(() => [])
        if (!current()) return
        if (running.find(r => r.id === id)?.attached) {
          dispatch({ type: 'mode', id, mode: 'elsewhere' })
          return
        }
        await attach(id, current)
      },
      fail: err => {
        // Keep the selected session, even if it has no verified tree root.
        if (selected) dispatch({ type: 'mode', id: selected, mode: 'readonly' })
        setStartError(t('connectFailed', { error: err instanceof Error ? err.message : String(err) }))
      },
    }))
  }

  const openSchedule = useCallback(() => {
    setSidebarOpen(false)
    setPreview(undefined)
    setWorkbenchPage('schedule')
  }, [])

  const openCustomize = useCallback(
    (tab?: CustomizationTab) => {
      setSidebarOpen(false)
      setPreview(undefined)
      const nextTab = tab ?? lastCustomizeTab
      setLastCustomizeTab(nextTab)
      setWorkbenchPage({ kind: 'customize', tab: nextTab })
    },
    [lastCustomizeTab],
  )

  // Reload and browser navigation use the same selection paths as the sidebar.
  const hashTarget =
    workbenchPage === 'schedule'
      ? '#schedule'
      : workbenchPage?.kind === 'customize'
        ? `#customize/${workbenchPage.tab}`
        : projectId
          ? `#p=${projectId}`
          : view
            ? `#s=${view}`
            : ''
  useEffect(() => {
    if (restoreTo.current) return
    if (location.hash !== hashTarget) history.replaceState(null, '', hashTarget || location.pathname + location.search)
  }, [hashTarget])
  useEffect(() => {
    const restore = (want: RegExpExecArray) => {
      const [, kind, id] = want
      const p = kind === 'p' ? projectsRef.current.find(x => x.id === id) : undefined
      const entry = kind === 's' ? stateRef.current.history.find(h => h.id === id) : undefined
      if (p) void openProject(p)
      else if (entry) void openSession(entry)
      // Older than the sidebar's first page: keep the selected ID, even if its transcript fails.
      else if (kind === 's') void openSession({ id, title: id, lastModified: 0 })
      else {
        newChat()
        history.replaceState(null, '', location.pathname + location.search)
      }
    }
    if (!sidebarLoaded) return
    if (restoreTo.current) {
      const want = restoreTo.current
      restoreTo.current = null
      restore(want)
    }
    const onHashChange = () => {
      const wb = parseWorkbenchHash(location.hash)
      if (wb) {
        if (wb !== 'schedule') setLastCustomizeTab(wb.tab)
        setWorkbenchPage(wb)
        return
      }
      const want = locationTarget()
      if (want) restore(want)
      else newChat()
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [sidebarLoaded])

  /** The project keeps a permission mode only once the live coordinator accepted it. */
  const changeProjectMode = async (p: Project, id: string, mode: string) => {
    if (sockets.current.has(id)) {
      try {
        await requestAsync(id, REQUEST_PREFIX.mode, { subtype: 'set_permission_mode', mode })
      } catch {
        // The reducer shows the refusal as the chat notice.
        return
      }
    } else {
      changeMode(id, mode)
    }
    setProjects(list => list.map(x => (x.id === p.id ? { ...x, permission_mode: mode } : x)))
    patchProject(p.id, { permission_mode: mode }).catch(() => {})
  }

  // A resume under way per session: a send right after the focus prewarm waits for it.
  const resuming = useRef(new Map<string, Promise<boolean>>())
  // Picks made while a chat has no socket: a process still running hears of them only on resume.
  const offlinePicks = useRef(new Map<string, { model?: string; effort?: string; contextWindow?: number | null; mode?: string }>())
  const pickOffline = (id: string, pick: { model?: string; effort?: string; contextWindow?: number | null; mode?: string }) =>
    offlinePicks.current.set(id, { ...offlinePicks.current.get(id), ...pick })
  /** Starts the process for a read-only transcript (prewarm on focus). */
  const resume = (id: string): Promise<boolean> => {
    const running = resuming.current.get(id)
    if (running) return running
    const run = resumeOnce(id).finally(() => resuming.current.delete(id))
    resuming.current.set(id, run)
    return run
  }
  const resumeOnce = async (id: string): Promise<boolean> => {
    // A session reopened a moment ago (a reload, a click on its row) shows its box read-only while
    // this page still reads its transcript and attaches. A resume started then (the prewarm on
    // focus, a message sent at once) waits for that open: asking for the session itself, it would
    // find this page's own socket and take it for another tab (#1383).
    await opening.current.get(`s:${id}`)?.catch(() => {})
    const ownerPre = projectsRef.current.find(p => p.coordinator_session_id === id)
    if (ownerPre && navigation.current.projectId === ownerPre.id) {
      await opening.current.get(`p:${navigation.current.sequence}`)?.catch(() => {})
    }
    if (sockets.current.has(id)) return true
    const current = stateRef.current.chats[id]
    if (!current || current.mode === 'live') return true
    // A project or session opened a moment ago shows its box while it still attaches: a message
    // sent then waits for that instead of being turned away.
    if (current.mode === 'connecting') {
      await Promise.all([...opening.current.values()])
      return sockets.current.has(id)
    }
    if (current.mode === 'elsewhere') return false
    dispatch({ type: 'mode', id, mode: 'connecting' })
    try {
      const running = (await listRunning()).find(r => r.id === id)
      if (running?.attached) {
        dispatch({ type: 'mode', id, mode: 'elsewhere' })
        return false
      }
      const entry = stateRef.current.history.find(h => h.id === id)
      // A coordinator restarts through its project, with its prompt and settings.
      const owner = projectsRef.current.find(p => p.coordinator_session_id === id)
      // The model and effort shown go to a new process, unless they belong to the other provider (an account switch since).
      const chatProvider = current.env.account?.apiProvider
      const provider = account.account?.provider
      const chatAuthProvider =
        chatProvider === 'openai' || chatProvider === 'gemini' ? chatProvider : 'anthropic'
      const carry = !chatProvider || !provider || chatAuthProvider === provider
      const picks = offlinePicks.current.get(id)
      const hasOfflineContextPick = Boolean(
        picks && 'contextWindow' in picks && picks.contextWindow !== undefined,
      )
      const spawnedContextWindow = owner
        ? hasOfflineContextPick
          ? picks!.contextWindow
          : undefined
        : hasOfflineContextPick
          ? picks!.contextWindow
          : current.contextWindow
      const spawned = !running && !owner
      if (owner) {
        await openCoordinator(owner.id)
        setProjects(list => list.map(x => (x.id === owner.id ? { ...x, running: true } : x)))
      } else {
        const resumeSshHost = current.sshHost ?? entry?.sshHost
        await createSession({
          resume: id,
          cwd: current.cwd ?? current.workDir ?? entry?.cwd,
          ...(resumeSshHost && { ssh_host: resumeSshHost }),
          ...(current.permissionMode && { permission_mode: current.permissionMode }),
          // The picker's own value (`sonnet`, not its id), so the new process lists no extra row for it.
          ...(spawned && carry && current.model && { model: modelOption(current.model, current.models)?.value ?? current.model }),
          ...(spawned && carry && current.effort && { effort: current.effort }),
          ...(spawned && spawnedContextWindow !== undefined && { context_window: spawnedContextWindow }),
        })
      }
      await attach(id)
      offlinePicks.current.delete(id)
      if (!spawned && picks) {
        if (picks.model) changeModel(id, picks.model)
        if (picks.effort) changeEffort(id, picks.effort)
        if (picks.mode && !owner) changeMode(id, picks.mode)
      }
      if ((running || owner) && hasOfflineContextPick) {
        changeContextWindow(id, picks!.contextWindow!)
      }
      return true
    } catch (err) {
      dispatch({ type: 'mode', id, mode: 'readonly' })
      dispatch({
        type: 'chat',
        id,
        action: {
          type: 'local',
          patch: { notice: t('resumeFailed', { error: err instanceof Error ? err.message : String(err) }) },
        },
      })
      return false
    }
  }

  /** Sends a prompt the page writes itself (`/compact`, `/goal clear`, a retry); `recap` sends `/recap` with no bubble. */
  const sendPrompt = async (id: string, text: string, recap?: { away?: number }, images?: string[]) => {
    const current = stateRef.current.chats[id]
    if (!current || current.mode === 'elsewhere' || (recap && current.busy)) return
    if (isCompactCommand(text) && isCompactPending(current)) return
    if (current.mode !== 'live' && !(await resume(id))) return
    pinToBottom()
    const uuid = newUuid()
    const busy = stateRef.current.chats[id]?.busy
    dispatch({
      type: 'chat',
      id,
      action: recap ? { type: 'recap', away: recap.away } : { type: busy ? 'queue' : 'user', text, images, uuid },
    })
    send(id, userMessage(text, images, uuid))
  }

  /** `/reload-plugins` as the plugins panel runs it, so the session's commands, agents and MCP servers follow. */
  const reloadPlugins = async (id: string, text: string) => {
    const current = stateRef.current.chats[id]
    if (!current || current.mode === 'elsewhere') return
    if (current.mode !== 'live' && !(await resume(id))) return
    pinToBottom()
    const done = (output: string, isError?: boolean) =>
      dispatch({ type: 'chat', id, action: { type: 'pageCommand', text, output, isError } })
    try {
      const body = await requestAsync(id, REQUEST_PREFIX.ext, { subtype: 'reload_plugins' })
      const plugins = Array.isArray(body.plugins) ? body.plugins : []
      const names = plugins.map(p => String((p as { name?: unknown }).name ?? '').trim()).filter(Boolean)
      const errors = typeof body.error_count === 'number' ? body.error_count : 0
      const counts = [
        `${plugins.length} ${plugins.length === 1 ? 'plugin' : 'plugins'}`,
        ...(Array.isArray(body.commands) ? [`${body.commands.length} ${body.commands.length === 1 ? 'command' : 'commands'}`] : []),
        ...(Array.isArray(body.agents) ? [`${body.agents.length} ${body.agents.length === 1 ? 'agent' : 'agents'}`] : []),
        ...(Array.isArray(body.mcpServers)
          ? [`${body.mcpServers.length} ${body.mcpServers.length === 1 ? 'MCP server' : 'MCP servers'}`]
          : []),
      ]
      const lines = [
        counts.length > 1
          ? `Reloaded: ${counts.join(' · ')}`
          : names.length
            ? t('reloadedPlugins', { n: String(names.length), names: names.join(', ') })
            : t('reloadedNoPlugins'),
        ...(counts.length > 1 && names.length > 0 ? [`Plugins: ${names.join(', ')}`] : []),
        ...(errors > 0 ? [t('reloadErrors', { n: String(errors) })] : []),
      ]
      done(lines.join('\n'))
    } catch (error) {
      done(error instanceof Error ? error.message : String(error), true)
    }
  }

  /** A bare `/stats`, `/config`, … or `/branch [name]`, `/fork [prompt]` runs locally instead of going to `-p`. */
  const openNative = (text: string, key: string) => {
    const trimmed = text.trim().toLowerCase()
    if (trimmed === '/schedule' || trimmed === '/schedules') {
      setDrafts(d => ({ ...d, [key]: '' }))
      openSchedule()
      return true
    }
    const native = nativeCommand(text)
    if (!native) return false
    if ('branch' in native || 'fork' in native) {
      const current = stateRef.current.chats[key]
      if (!current) {
        setStartError(t('nothingToFork'))
        return true
      }
      if (current.busy) {
        dispatch({ type: 'chat', id: key, action: { type: 'local', patch: { notice: t('forkWhileBusy') } } })
        return true
      }
      const lastId = lastAssistantIdOf(key)
      if (!lastId) {
        dispatch({ type: 'chat', id: key, action: { type: 'local', patch: { notice: t('nothingToFork') } } })
        return true
      }
      setDrafts(d => ({ ...d, [key]: '' }))
      if ('branch' in native) {
        void forkTurn(key, lastId, native.title)
      } else {
        void forkInBackground(key, text.trim(), native.prompt)
      }
      return true
    }
    // These act on the session the page shows; the start page has none.
    if (('reload' in native || 'panel' in native || 'export' in native) && !stateRef.current.chats[key]) return false
    setDrafts(d => ({ ...d, [key]: '' }))
    if ('reload' in native) {
      void reloadPlugins(key, text.trim())
      return true
    }
    if ('panel' in native) {
      if (native.panel === 'context' && sockets.current.has(key)) {
        request(key, REQUEST_PREFIX.context, { subtype: 'get_context_usage' })
      }
      selectSideTab(native.panel)
      openPanel()
      return true
    }
    if ('search' in native) {
      setTimeout(focusSearch)
      return true
    }
    if ('export' in native) {
      exportMarkdown()
      return true
    }
    if ('clear' in native) {
      const current = stateRef.current.chats[key]
      if (!current) return true
      if (projectsRef.current.some(p => p.coordinator_session_id === key)) {
        dispatch({ type: 'chat', id: key, action: { type: 'local', patch: { notice: t('clearInProject') } } })
        return true
      }
      // A new session in this chat's folder, with what it runs, in place of the CLI's in-place /clear.
      dispatch({
        type: 'startOptions',
        patch: {
          mode: current.permissionMode,
          model: current.model ? (modelOption(current.model, current.models)?.value ?? current.model) : undefined,
          effort: current.effort,
          contextWindow: current.contextWindow,
          profileId: undefined,
        },
      })
      newChat(
        current.sshHost
          ? { sshHost: current.sshHost, remoteCwd: current.cwd ?? current.workDir }
          : { cwd: current.workDir },
      )
      return true
    }
    if ('menu' in native) {
      // The model menu under the input box (it holds the effort levels too).
      const scope = projectId ? '.pv-chat' : view ? '.main' : '.welcome'
      const button = document.querySelector<HTMLElement>(`${scope} .footbtn[aria-label="${t('model')}"]`)
      if (!button) return false
      setTimeout(() => button.click())
      return true
    }
    if (isCustomizationTab(native.dialog)) {
      openCustomize(native.dialog)
      return true
    }
    setSettingsTab(native.tab)
    setDialog(native.dialog)
    return true
  }

  // A chat's messages go out one at a time, in the order typed, even while an earlier one uploads.
  const chatSends = useRef<Promise<void>>(Promise.resolve())
  const sendInChat = async (now = false) => {
    const id = state.view
    const text = draft.trim()
    const pending = files
    if (!id || !chat || (!text && !pending.length)) return
    if (!pending.length && openNative(text, id)) return
    if (text === '/recap' && !pending.length) {
      if (chat.busy) return
      setDrafts(d => ({ ...d, [id]: '' }))
      await sendPrompt(id, text, {})
      return
    }
    const replyTo = text.startsWith('/') ? undefined : quotes[id]
    const prompt = replyPrompt(replyTo, text)
    setDrafts(d => ({ ...d, [id]: '' }))
    setAttachments(a => ({ ...a, [id]: [] }))
    if (replyTo) setQuotes(({ [id]: _, ...rest }) => rest)
    // A message that could not go out returns to an empty box.
    const restore = () => {
      if (replyTo) setQuotes(q => (q[id] ? q : { ...q, [id]: replyTo }))
      setDrafts(d => (d[id] ? d : { ...d, [id]: text }))
      setAttachments(a => (a[id]?.length ? a : { ...a, [id]: pending }))
    }
    const run = chatSends.current.then(async () => {
      if (chat.mode !== 'live' && !(await resume(id))) return restore()
      let content: { text: string; images: string[] }
      try {
        content = await prepareContent(id, prompt, pending)
      } catch (err) {
        restore()
        dispatch({
          type: 'chat',
          id,
          action: {
            type: 'local',
            patch: { notice: t('uploadFailed', { error: err instanceof Error ? err.message : String(err) }) },
          },
        })
        return
      }
      pinToBottom()
      if (chat.notice) dispatch({ type: 'chat', id, action: { type: 'local', patch: { notice: undefined } } })
      const uuid = newUuid()
      // The turn may have started or ended while the content was prepared: read busy now.
      const busy = stateRef.current.chats[id]?.busy ?? chat.busy
      dispatch({ type: 'chat', id, action: { type: busy ? 'queue' : 'user', ...content, uuid } })
      // 'now' gets in front of the model without waiting for the turn, like the TUI's ctrl+enter.
      const extraCtx = !content.text.startsWith('/') ? Object.values(mcpModelContextRef.current[id] ?? {}) : []
      const wireText =
        extraCtx.length > 0
          ? `<mcp-app-context>\n${extraCtx.join('\n\n')}\n</mcp-app-context>\n\n${content.text}`
          : content.text
      if (extraCtx.length > 0) delete mcpModelContextRef.current[id]
      send(id, { ...userMessage(wireText, content.images, uuid), ...(now && { priority: 'now' }) })
    })
    chatSends.current = run.catch(() => {})
    await run
  }

  /** A comment pinned on the file preview goes out as its own message; the draft stays. */
  const sendComment = async (id: string, text: string) => {
    const current = stateRef.current.chats[id]
    if (!current || current.mode === 'elsewhere') return
    if (current.mode !== 'live' && !(await resume(id))) return
    pinToBottom()
    const uuid = newUuid()
    dispatch({ type: 'chat', id, action: { type: stateRef.current.chats[id]?.busy ? 'queue' : 'user', text, uuid } })
    send(id, userMessage(text, undefined, uuid))
  }

  const startChat = async (trust = false) => {
    const text = (drafts[''] ?? '').trim()
    const pending = attachments[''] ?? []
    if (!text && !pending.length) return
    if (!pending.length && openNative(text, '')) return
    const target = beginNavigation()
    const current = () => navigation.current === target
    const { cwd, sshHost, remoteCwd, mode, model, temporary, effort, contextWindow, profileId } = state.start
    setTrustDir(undefined)
    let createdId: string | undefined
    try {
      const created = await createSession({
        ...(sshHost
          ? { ssh_host: sshHost, ...(remoteCwd?.trim() && { cwd: remoteCwd.trim() }) }
          : temporary
            ? { temporary: true }
            : cwd && { cwd, ...(trust && { trust }) }),
        ...(mode !== 'default' && { permission_mode: mode }),
        ...(model && { model }),
        ...(effort && { effort }),
        ...(contextWindow !== undefined && { context_window: contextWindow }),
        ...(profileId && { profile_id: profileId }),
      })
      const id = created.session_id
      createdId = id
      if (!current()) {
        void deleteTranscript(id).catch(() => {})
        return
      }
      const content = await prepareContent(id, text, pending)
      if (!current()) {
        void deleteTranscript(id).catch(() => {})
        return
      }
      setProjectId(undefined)
      setDrafts(d => ({ ...d, '': '' }))
      setAttachments(a => ({ ...a, '': [] }))
      feedTop.current = 0
      pinToBottom()
      dispatch({
        type: 'created',
        id,
        workDir: created.work_dir,
        sshHost: created.ssh_host ?? sshHost,
        title: (text || pending[0]!.name).split('\n')[0]!.slice(0, 80),
        start: state.start,
        runs: startModel,
        coordinatorMode: info.coordinatorMode,
      })
      if (info.coordinatorMode) setSideTab('agents')
      await attach(id)
      const uuid = newUuid()
      dispatch({ type: 'chat', id, action: { type: 'user', ...content, uuid } })
      send(id, userMessage(content.text, content.images, uuid))
    } catch (err) {
      const connectErr = t('connectFailed', { error: err instanceof Error ? err.message : String(err) })
      if (current()) {
        if (err instanceof NeedsTrustError) setTrustDir(err.directory)
        else setStartError(connectErr)
      }
      // The session was created but its socket never opened: a chat left 'connecting' can be
      // neither sent to nor resumed, so let the user resume it from read-only.
      if (createdId && stateRef.current.chats[createdId]) {
        if (stateRef.current.chats[createdId]?.mode === 'connecting') {
          dispatch({ type: 'mode', id: createdId, mode: 'readonly' })
        }
        if (!(err instanceof NeedsTrustError)) {
          dispatch({ type: 'chat', id: createdId, action: { type: 'error', text: connectErr } })
        }
      }
      // Its files could not be prepared, so the session never reached the page: stop it,
      // or it keeps running where nothing lists it.
      if (createdId && !stateRef.current.chats[createdId]) void deleteTranscript(createdId).catch(() => {})
    }
  }

  /** Launches a scheduled task immediately in its project coordinator or a new live session. */
  const runScheduleNow = async (item: ScheduleItem) => {
    const prompt = item.prompt.trim()
    if (!prompt) return
    if (signedOut) {
      setKeyDialog(account.account?.provider ?? 'anthropic')
      return
    }
    const owner = item.projectId
      ? projectsRef.current.find(p => p.id === item.projectId && !p.archived_at)
      : undefined
    if (owner) {
      const target = beginNavigation(owner.id)
      const current = () => navigation.current === target
      setWorkbenchPage(null)
      setSidebarOpen(false)
      setPreview(undefined)
      setProjectId(owner.id)
      setStartError(undefined)
      setTrustDir(undefined)
      try {
        const opened = await openCoordinator(owner.id)
        if (!current()) return
        const id = opened.session_id
        setProjects(list => list.map(x => (x.id === owner.id ? { ...x, coordinator_session_id: id, running: true } : x)))
        dispatch({ type: 'view', id })
        const existingChat = stateRef.current.chats[id]
        if (!existingChat || existingChat.mode === 'connecting') {
          dispatch({ type: 'mode', id, mode: 'connecting', workDir: opened.work_dir })
          if (opened.fresh) dispatch({ type: 'loaded', id, messages: [], start: 0, workDir: opened.work_dir })
          else await loadInto(id, undefined, current).catch(() => {
            if (current()) dispatch({ type: 'loaded', id, messages: [], start: 0, workDir: opened.work_dir })
          })
        }
        if (!current()) return
        if (!sockets.current.has(id)) await attach(id, current)
        if (!current()) return
        const uuid = newUuid()
        dispatch({ type: 'chat', id, action: { type: 'user', text: prompt, images: [], uuid } })
        send(id, userMessage(prompt, [], uuid))
      } catch (err) {
        if (current()) setStartError(t('connectFailed', { error: err instanceof Error ? err.message : String(err) }))
      }
      return
    }
    const target = beginNavigation()
    const current = () => navigation.current === target
    const { mode, model, effort, contextWindow, profileId } = state.start
    setWorkbenchPage(null)
    setProjectId(undefined)
    setStartError(undefined)
    setTrustDir(undefined)
    let createdId: string | undefined
    try {
      const created = await createSession({
        cwd: item.cwd,
        trust: true,
        ...(mode !== 'default' && { permission_mode: mode }),
        ...(model && { model }),
        ...(effort && { effort }),
        ...(contextWindow !== undefined && { context_window: contextWindow }),
        ...(profileId && { profile_id: profileId }),
      })
      const id = created.session_id
      createdId = id
      if (!current()) {
        void deleteTranscript(id).catch(() => {})
        return
      }
      feedTop.current = 0
      pinToBottom()
      dispatch({
        type: 'created',
        id,
        workDir: created.work_dir,
        title: prompt.split('\n')[0]!.slice(0, 80),
        start: { ...state.start, cwd: item.cwd, sshHost: undefined, remoteCwd: undefined, temporary: false },
        runs: startModel,
        coordinatorMode: info.coordinatorMode,
      })
      if (info.coordinatorMode) setSideTab('agents')
      await attach(id)
      const uuid = newUuid()
      dispatch({ type: 'chat', id, action: { type: 'user', text: prompt, images: [], uuid } })
      send(id, userMessage(prompt, [], uuid))
    } catch (err) {
      const connectErr = t('connectFailed', { error: err instanceof Error ? err.message : String(err) })
      if (current()) {
        newChat({ cwd: item.cwd })
        setDrafts(d => ({ ...d, '': prompt }))
        setStartError(connectErr)
      }
      if (createdId && stateRef.current.chats[createdId]) {
        if (stateRef.current.chats[createdId]?.mode === 'connecting') {
          dispatch({ type: 'mode', id: createdId, mode: 'readonly' })
        }
        dispatch({ type: 'chat', id: createdId, action: { type: 'error', text: connectErr } })
      }
      if (createdId && !stateRef.current.chats[createdId]) void deleteTranscript(createdId).catch(() => {})
    }
  }

  // Back after five minutes or more away: a one-line `/recap` (the TUI's away
  // summary), unless a turn is running or the last thing shown is already one.
  useEffect(() => {
    let hiddenAt = 0
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now()
        return
      }
      const away = Math.floor((Date.now() - hiddenAt) / 60_000)
      const id = stateRef.current.view
      const current = id ? stateRef.current.chats[id] : undefined
      if (!hiddenAt || away < 5 || !id || !current || current.busy || current.mode !== 'live') return
      if (current.items.findLast(i => i.kind === 'user' || i.kind === 'recap')?.kind !== 'user') return
      void sendPrompt(id, '/recap', { away })
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  })

  /** Drops a prompt and everything after it (`rewind_conversation`), optionally restoring files first. */
  const rewindChat = async (id: string, userId: string, withFiles: boolean): Promise<boolean> => {
    setRewindTarget(undefined)
    const current = stateRef.current.chats[id]
    if (!current || (current.mode !== 'live' && !(await resume(id)))) return false
    try {
      // The prompts the engine holds now: a resume can drop what a compaction summarized.
      const { uuids } = await requestAsync(id, REQUEST_PREFIX.rewindPoints, { subtype: 'rewind_points' })
      const points = Array.isArray(uuids) ? uuids : []
      if (!points.includes(userId)) throw new Error(t('rewindGone'))
      const lastSeen = points.at(-1)
      let restored = 0
      if (withFiles) {
        // Only a dry run reports which files differ; the restore itself does not.
        const preview = await requestAsync(id, REQUEST_PREFIX.rewind, { subtype: 'rewind_files', user_message_id: userId, dry_run: true })
        restored = Array.isArray(preview.filesChanged) ? preview.filesChanged.length : 0
        await requestAsync(id, REQUEST_PREFIX.rewind, { subtype: 'rewind_files', user_message_id: userId })
      }
      const result = await requestAsync(id, REQUEST_PREFIX.rewind, {
        subtype: 'rewind_conversation',
        target_message_uuid: userId,
        last_seen_user_message_uuid: lastSeen,
      })
      if (result.rewound !== true) throw new Error(String(result.reason ?? result.error ?? 'refused'))
      const note = withFiles ? t('rewoundFiles', { n: String(restored) }) : t('rewound')
      dispatch({ type: 'chat', id, action: { type: 'rewound', userId, note } })
      setDrafts(d => ({ ...d, [id]: typeof result.prefillText === 'string' ? result.prefillText : '' }))
      setTimeout(() => document.querySelector<HTMLTextAreaElement>('.cbox textarea')?.focus())
      return true
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      dispatch({ type: 'chat', id, action: { type: 'local', patch: { notice: t('rewindFailed', { error }) } } })
      return false
    }
  }

  /** The prompt a reply answered and the reply's last API message id, by the reply's first id. */
  const turnOf = (id: string, firstId: string) => {
    const items = stateRef.current.chats[id]?.items ?? []
    const turn = joinTurns(items).find(x => x.item.id === firstId)
    const at = items.findIndex(i => i.id === firstId)
    const user = items.slice(0, at).findLast(i => i.kind === 'user')
    const points = stateRef.current.chats[id]?.rewindPoints
    return {
      user: user?.kind === 'user' && points?.includes(user.id) ? user : undefined,
      last: turn?.ids.at(-1),
    }
  }

  /** Asks the same prompt again: rewinds to it, then sends it. */
  const retryTurn = async (id: string, firstId: string) => {
    const { user } = turnOf(id, firstId)
    if (!user || !(await rewindChat(id, user.id, false))) return
    setDrafts(d => ({ ...d, [id]: '' }))
    await sendPrompt(id, user.text, undefined, user.images)
  }

  /** Opens on the machine running `claude web`; a failure shows as the chat notice. */
  const openOnMachine = (id: string, path?: string, reveal?: boolean) => {
    openLocal(id, path, reveal).catch((err: unknown) => {
      const error = err instanceof Error ? err.message : String(err)
      dispatch({ type: 'chat', id, action: { type: 'local', patch: { notice: t('openLocalFailed', { error }) } } })
    })
  }

  const lastAssistantIdOf = (id: string) =>
    stateRef.current.chats[id]?.items.findLast(i => i.kind === 'assistant')?.id

  /** Opens a new branched session holding the conversation up to `targetMessageId` (or full session). */
  const forkTurn = async (id: string, targetMessageId?: string, title?: string, rethrow = false) => {
    const target = navigation.current
    try {
      const res = await forkSession(id, {
        ...(targetMessageId && { messageId: targetMessageId }),
        ...(title && { title }),
      })
      await refreshHistory()
      if (navigation.current !== target) return
      const parentEntry = stateRef.current.history.find(h => h.id === id)
      const parentSshHost = stateRef.current.chats[id]?.sshHost ?? parentEntry?.sshHost
      const entry =
        stateRef.current.history.find(h => h.id === res.session_id) ?? {
          id: res.session_id,
          title: res.title ?? parentEntry?.title ?? res.session_id,
          cwd: res.cwd ?? stateRef.current.chats[id]?.workDir ?? parentEntry?.cwd,
          ...(parentSshHost && { sshHost: parentSshHost }),
          lastModified: Date.now(),
        }
      await openSession(entry)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      if (stateRef.current.chats[id]) {
        dispatch({ type: 'chat', id, action: { type: 'local', patch: { notice: t('forkFailed', { error }) } } })
      }
      if (rethrow) throw err
    }
  }

  /** Copies this conversation into a new background session and stays in the current chat (`/fork`). */
  const forkInBackground = async (id: string, rawCommand: string, prompt?: string) => {
    const lastId = lastAssistantIdOf(id)
    if (!lastId) {
      dispatch({ type: 'chat', id, action: { type: 'local', patch: { notice: t('nothingToFork') } } })
      return
    }
    pinToBottom()
    try {
      const res = await forkSession(id, {
        messageId: lastId,
        background: true,
        ...(prompt && { prompt }),
      })
      await refreshHistory()
      if (prompt) setTimeout(() => void refreshHistory(), 1000)
      const status = t(prompt ? 'forkSessionRunning' : 'forkSessionWaiting')
      const output = [status, res.title, res.session_id].filter(Boolean).join(' · ')
      dispatch({ type: 'chat', id, action: { type: 'pageCommand', text: rawCommand, output } })
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      dispatch({
        type: 'chat',
        id,
        action: { type: 'pageCommand', text: rawCommand, output: t('forkFailed', { error }), isError: true },
      })
    }
  }

  // The drawer's search box can take focus only once the drawer is open.
  const searchOnOpen = useRef(false)
  const focusSearch = () => {
    if (isNarrow(1100) && !sidebarOpen) {
      searchOnOpen.current = true
      setSidebarOpen(true)
    } else if (!isNarrow(1100) && sidebarCollapsed) {
      setSidebarCollapsed(false)
      writeStored('claude-web-sidebar-collapsed', false)
      requestAnimationFrame(() => searchRef.current?.focus())
    } else searchRef.current?.focus()
  }
  // The sessions drawer (≤1100px) takes focus when it opens and gives it back
  // to the menu button when it closes; Esc closes it.
  useEffect(() => {
    if (!sidebarOpen) return
    if (searchOnOpen.current) {
      searchOnOpen.current = false
      searchRef.current?.focus()
    } else document.querySelector<HTMLElement>('.sessions .new-chat')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      const active = document.activeElement
      if (!active || active === document.body || active.closest('.sessions')) menuRef.current?.focus()
    }
  }, [sidebarOpen])

  // The phone's bottom sheet likewise takes focus and returns it to the panel button.
  useEffect(() => {
    if (!sheetOpen) return
    document.querySelector<HTMLElement>('.side [role=tab][aria-selected=true], .side [data-workspace-summary]')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSheetOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      const active = document.activeElement
      if (!active || active === document.body || active.closest('.side')) {
        document.querySelector<HTMLElement>('#panel-btn')?.focus()
      }
    }
  }, [sheetOpen])

  const openStatus = () => {
    selectSideTab('status')
    openPanel()
  }
  // Page shortcuts: Ctrl+K search, Ctrl+Shift+O new session, Ctrl+. Status, ? help.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const typing = (e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]')
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        focusSearch()
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        newChat()
      } else if (mod && e.key === '.') {
        e.preventDefault()
        if (stateRef.current.view) openStatus()
      } else if (e.key === '?' && !mod && !typing && !dialog) {
        e.preventDefault()
        setDialog('keys')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  /** ctrl+enter on an empty box or "Send now": queued messages interrupt the turn and run now. */
  const sendQueuedNow = (id: string) => {
    pinToBottom()
    for (const q of stateRef.current.chats[id]?.queued ?? []) {
      void requestAsync(id, REQUEST_PREFIX.cancelQueued, { subtype: 'cancel_async_message', message_uuid: q.id }).then(
        r => {
          // Not cancelled: the model already read it.
          if (r.cancelled !== true) return
          // A uuid the engine has seen is dropped as a duplicate, so it goes again under a new one.
          const uuid = newUuid()
          dispatch({ type: 'chat', id, action: { type: 'requeue', from: q.id, to: uuid } })
          send(id, { ...userMessage(q.text, q.images, uuid), priority: 'now' })
        },
        () => {},
      )
    }
  }
  const sendNowInChat = () => {
    const id = stateRef.current.view
    if (!id) return
    if (draft.trim() || files.length) void sendInChat(true)
    else sendQueuedNow(id)
  }

  /** Interrupts the turn; like the TUI, messages still queued go back into the input box. */
  const stop = (id: string) => {
    const queued = stateRef.current.chats[id]?.queued ?? []
    if (queued.length) {
      dispatch({ type: 'chat', id, action: { type: 'unqueue' } })
      // Sent before the interrupt, which would otherwise run them as the next turn.
      const cancels = queued.map(q =>
        requestAsync(id, REQUEST_PREFIX.cancelQueued, { subtype: 'cancel_async_message', message_uuid: q.id }).then(
          r => r.cancelled === true,
          () => false,
        ),
      )
      void Promise.all(cancels).then(results => {
        // One the model already read (not cancelled) shows up through its echo.
        const back = queued.filter((_, i) => results[i])
        if (!back.length) return
        setDrafts(d => ({ ...d, [id]: [...back.map(q => q.text), d[id] ?? ''].filter(Boolean).join('\n') }))
        const images = back
          .flatMap(q => q.images ?? [])
          .flatMap((url, i) => dataUrlFile(url, `image-${i + 1}`) ?? [])
        if (images.length) setAttachments(a => ({ ...a, [id]: [...(a[id] ?? []), ...images] }))
      })
    }
    request(id, REQUEST_PREFIX.interrupt, { subtype: 'interrupt' })
  }

  const answer = (id: string, approval: Approval, choice: ApprovalChoice, extra?: ApprovalExtra) => {
    send(id, permissionResponse(approval, choice, extra))
    dispatch({ type: 'chat', id, action: { type: 'answered', approval, choice, summary: extra?.summary } })
    // "Deny and tell Claude what to do": the answer goes in the input box.
    if (choice === 'deny') {
      const sel = approval.agentId ? '.pv-side .cbox textarea, .cbox textarea' : '.cbox textarea'
      document.querySelector<HTMLTextAreaElement>(sel)?.focus()
    }
  }

  const changeMode = (id: string, mode: string) => {
    if (sockets.current.has(id)) {
      request(id, REQUEST_PREFIX.mode, { subtype: 'set_permission_mode', mode })
    } else {
      dispatch({ type: 'chat', id, action: { type: 'local', patch: { permissionMode: mode } } })
      pickOffline(id, { mode })
    }
  }

  const changeModel = (id: string, model: string) => {
    const current = stateRef.current.chats[id]
    const hadEffort = Boolean(current?.effort || offlinePicks.current.get(id)?.effort)
    dispatch({
      type: 'chat',
      id,
      action: {
        type: 'local',
        patch: { model: model === 'default' ? undefined : model, effort: undefined, notice: undefined },
      },
    })
    if (sockets.current.has(id)) {
      request(id, REQUEST_PREFIX.model, { subtype: 'set_model', model })
      if (hadEffort) {
        request(id, REQUEST_PREFIX.effort, {
          subtype: 'apply_flag_settings',
          settings: { effortLevel: null },
        })
      }
    } else {
      pickOffline(id, { model, effort: undefined })
    }
  }

  function changeEffort(id: string, effort: string) {
    dispatch({ type: 'chat', id, action: { type: 'local', patch: { effort, notice: undefined } } })
    if (sockets.current.has(id)) {
      request(id, REQUEST_PREFIX.effort, { subtype: 'apply_flag_settings', settings: { effortLevel: effort } })
    } else pickOffline(id, { effort })
  }

  /** A session-only override, like effort; null goes back to auto. */
  function changeContextWindow(id: string, tokens: number | null) {
    dispatch({ type: 'chat', id, action: { type: 'local', patch: { contextWindow: tokens, notice: undefined } } })
    if (!sockets.current.has(id)) {
      pickOffline(id, { contextWindow: tokens })
      return
    }
    void requestAsync(id, REQUEST_PREFIX.effort, {
      subtype: 'apply_flag_settings',
      settings: { autoCompactWindow: tokens ?? 'auto' },
    }).then(
      () => request(id, REQUEST_PREFIX.context, { subtype: 'get_context_usage' }),
      () => undefined, // The failed response shows as the chat's notice.
    )
  }

  function newChat({
    cwd,
    sshHost,
    remoteCwd,
    temporary = false,
  }: {
    cwd?: string
    sshHost?: string
    remoteCwd?: string
    temporary?: boolean
  } = {}) {
    beginNavigation()
    setWorkbenchPage(null)
    setProjectId(undefined)
    setStartError(undefined)
    setSidebarOpen(false)
    dispatch({ type: 'startOptions', patch: { cwd, sshHost, remoteCwd, temporary } })
    dispatch({ type: 'view', id: null })
  }

  const useSkill = (name: string) => {
    setDialog(undefined)
    setWorkbenchPage(null)
    setDraft(`/${name} `)
    setTimeout(() => document.querySelector<HTMLTextAreaElement>('.cbox textarea, .wl-box textarea')?.focus())
  }

  // Settings > Usage: the open session's /usage, or this machine's plan limits.
  const live = !!view && chat?.mode === 'live'
  const chatAgents = Object.values(agentTasks(chat?.tasks ?? {}))
  const toolUsageCounts = useMemo(
    () =>
      (chatItems ?? []).reduce<Record<string, number>>((acc, item) => {
        if (item.kind === 'assistant') for (const b of item.blocks) if (b.kind === 'tool') acc[b.name] = (acc[b.name] ?? 0) + 1
        return acc
      }, {}),
    [chatItems],
  )
  const usageSource = {
    usage: () => (live ? (requestAsync(view, REQUEST_PREFIX.usage, { subtype: 'get_usage' }) as Promise<Usage>) : getUsage()),
    context: live
      ? () => requestAsync(view, REQUEST_PREFIX.context, { subtype: 'get_context_usage' }) as Promise<ContextUsage>
      : undefined,
    tools: toolUsageCounts,
    subagents: { total: chatAgents.length, running: chatAgents.filter(task => !isFinished(task)).length },
    live,
  }

  const menuButton = (
    <>
      {sidebarCollapsed && (
        <button
          type="button"
          className="sb-expand-btn"
          aria-label={t('expandSidebar')}
          title={t('expandSidebar')}
          onClick={toggleSidebarCollapsed}
        >
          <PanelLeftIcon size={15} />
        </button>
      )}
      <button
        type="button"
        ref={menuRef}
        className="menu-btn"
        aria-label={t('openSessions')}
        aria-controls="sessions"
        aria-expanded={sidebarOpen}
        onClick={() => setSidebarOpen(true)}
      >
        ☰
      </button>
    </>
  )

  // Coordinators are reached through their project, not the folder list.
  const projectSessions = new Set(projects.flatMap(p => (p.coordinator_session_id ? [p.coordinator_session_id] : [])))
  // Task counts come from the server's tasks table.
  const sidebarProjects = projects.map(
    (p): SidebarProject => ({ ...p, tasks: p.task_count, tasksRunning: p.running_tasks, needsYou: p.needs_you }),
  )
  /** The open project's rows as its view last fetched them, fresher than the project list. */
  const countTasks = (projectId: string, rows: ProjectTask[]) =>
    setProjects(list =>
      list.map(x =>
        x.id === projectId
          ? {
              ...x,
              task_count: rows.length,
              running_tasks: rows.filter(r => r.state === 'running' || r.state === 'blocked').length,
              needs_you: rows.filter(r => r.state === 'blocked' || r.state === 'review').length,
            }
          : x,
      ),
    )

  const sshProgress = chat?.mods.status['claude-ssh']?.trim()
  const statusText = chat
    ? sshProgress
      ? sshProgress
      : chat.busy && chat.mode === 'live' && since !== undefined
        ? t('elapsedRunning', { time: formatElapsed(Date.now() - since) })
        : t(
            chat.mode === 'live'
              ? chat.busy
                ? 'statusLive'
                : 'statusReady'
              : chat.mode === 'elsewhere'
                ? 'statusElsewhere'
                : chat.mode === 'connecting'
                  ? 'statusConnecting'
                  : 'statusIdle',
          )
    : ''
  const approval = chat?.approvals[0]
  const listFiles = useCallback((query: string) => (view ? listWorkspaceFiles(view, query) : Promise.resolve([])), [view])
  const statusRequest = useCallback(
    (body: Record<string, unknown>) => (view ? requestAsync(view, REQUEST_PREFIX.status, body) : Promise.resolve({})),
    [view],
  )
  const modsRequest = useCallback(
    (body: Record<string, unknown>) =>
      view ? requestAsync(view, REQUEST_PREFIX.mods, body) : Promise.reject(new Error(t('statusIdle'))),
    [view, t],
  )
  // A session's Mods ask about the prompt box, the clipboard and the selection (official 2.1.316 answers).
  const modAnswer = useRef<(id: string, request: Record<string, unknown>) => Promise<Record<string, unknown>>>(
    async () => ({}),
  )
  modAnswer.current = async (id, request) => {
    const text = draftsRef.current[id] ?? ''
    const box = id === view ? document.querySelector<HTMLTextAreaElement>('.cbox textarea') : null
    const cursor = Math.min(box?.selectionStart ?? text.length, text.length)
    switch (request.subtype) {
      case 'ui_prompt_read':
        return { text, cursor }
      case 'ui_prompt_fill': {
        const fill = String(request.text ?? '')
        const next =
          request.mode === 'append' ? text + fill : request.mode === 'insert' ? text.slice(0, cursor) + fill + text.slice(cursor) : fill
        setDrafts(d => ({ ...d, [id]: next }))
        const decorations = Array.isArray(request.decorations) ? (request.decorations as PromptDecoration[]) : undefined
        setModPrompt(m => ({ ...m, [id]: { ...m[id], decorations, suggestion: undefined } }))
        return { filled: true }
      }
      case 'ui_prompt_suggest': {
        // As the terminal: only an empty box shows one (drawn once the turn is over).
        if (text.trim()) return { shown: false }
        const suggestion = String(request.text ?? '')
        setModPrompt(m => ({ ...m, [id]: { ...m[id], suggestion: suggestion || undefined } }))
        return { shown: suggestion !== '' }
      }
      case 'ui_copy': {
        const copied = await navigator.clipboard?.writeText(String(request.text ?? '')).then(
          () => true,
          () => false,
        )
        return { copied: copied === true }
      }
      case 'ui_prompt_paint': {
        const layer = typeof request.layer === 'string' ? request.layer : ''
        if (!layer) return { painted: false }
        if (typeof request.text === 'string' && request.text !== text) return { painted: false }
        const list = Array.isArray(request.decorations) ? (request.decorations as PromptDecoration[]) : []
        setModPrompt(m => {
          const cur = m[id]
          const nextPaint = { ...(cur?.paint ?? {}) }
          if (list.length > 0) {
            nextPaint[layer] = list
          } else {
            if (!cur?.paint || !(layer in cur.paint)) return m
            delete nextPaint[layer]
          }
          return { ...m, [id]: { ...cur, paint: nextPaint } }
        })
        return { painted: true }
      }
      case 'ui_read_selection':
        return selection.current ? { text: selection.current } : {}
    }
    return {}
  }
  // What the person selected last on the page, kept while they type a command into the box, as the
  // terminal keeps it until they select again or dismiss it.
  const selection = useRef('')
  useEffect(() => {
    const seen = () => {
      const text = window.getSelection()?.toString() ?? ''
      const active = document.activeElement
      // Typing in a box moves the caret, not the selection the person made on the page.
      if (!text && (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement)) return
      selection.current = text
    }
    document.addEventListener('selectionchange', seen)
    return () => document.removeEventListener('selectionchange', seen)
  }, [])
  const modsAttached = live && chat?.mods.attached === true
  const lastEdit = useRef(0)
  // Each change of the draft goes to Mods (`prompt.edit`): theirs may rewrite it or mark it, and
  // `prompt.autocomplete` offers rows for the word being typed.
  useEffect(() => {
    if (!view || !modsAttached) return
    const person = typed.current === draft
    typed.current = undefined
    const mine = ++lastEdit.current
    const at = () => {
      const box = document.querySelector<HTMLTextAreaElement>('.cbox textarea')
      return Math.min(box?.selectionStart ?? draft.length, draft.length)
    }
    const send = () => {
      const cursor = at()
      const route = { surface: MOD_SURFACE, client_id: MOD_CLIENT }
      modsRequest({ subtype: 'ui_prompt_edit', ...route, text: draft, cursor, by: person ? 'person' : 'app' }).then(
        res => {
          if (mine !== lastEdit.current || res.superseded) return
          const decorations = Array.isArray(res.decorations) && res.decorations.length ? (res.decorations as PromptDecoration[]) : undefined
          // The page's own change (a Mod's rewrite or fill coming back) keeps the marks it came with.
          if (person || decorations || !draft) setModPrompt(m => ({ ...m, [view]: { ...m[view], decorations } }))
          if (typeof res.text === 'string' && res.text !== draft) {
            const text = res.text
            // The caret goes in with the text: a frame later could land after the person's next edit.
            flushSync(() => setDrafts(d => (d[view] === draft ? { ...d, [view]: text } : d)))
            const box = document.querySelector<HTMLTextAreaElement>('.cbox textarea')
            const caret = typeof res.cursor === 'number' ? res.cursor : text.length
            if (box?.value === text) box.setSelectionRange(caret, caret)
          }
        },
        () => {},
      )
      if (!person) return
      modsRequest({ subtype: 'ui_prompt_autocomplete', ...route, text: draft, cursor }).then(
        res => {
          if (mine !== lastEdit.current || res.superseded) return
          const rows = Array.isArray(res.suggestions) ? (res.suggestions as ModRow[]).filter(r => typeof r?.text === 'string') : []
          const start = typeof res.start === 'number' ? res.start : cursor
          setModPrompt(m => ({ ...m, [view]: { ...m[view], rows: rows.length ? rows : undefined, for: draft, start, end: cursor } }))
        },
        () => {},
      )
    }
    if (!person) {
      if (!draft) setModPrompt(m => (m[view]?.rows ? { ...m, [view]: { ...m[view], rows: undefined } } : m))
      send()
      return
    }
    const timer = setTimeout(send, 80)
    return () => clearTimeout(timer)
  }, [draft, view, modsAttached, modsRequest])
  const modBox = view ? modPrompt[view] : undefined
  // Rows answer one draft; a token already completed to a row offers nothing, so Enter sends.
  const modRows =
    draft && modBox?.for === draft && !modBox.rows?.some(r => r.text === draft.slice(modBox.start, modBox.end))
      ? modBox.rows
      : undefined
  const takeModRow = (row: ModRow) => {
    if (!view) return
    const box = document.querySelector<HTMLTextAreaElement>('.cbox textarea')
    // The rows are for the token the edit that asked for them ended in.
    const cursor = Math.min(modBox?.end ?? draft.length, draft.length)
    const from = Math.min(modBox?.start ?? cursor, cursor)
    const next = draft.slice(0, from) + row.text + draft.slice(cursor)
    setModPrompt(m => ({ ...m, [view]: { ...m[view], rows: undefined } }))
    flushSync(() => setDraftByPerson(next))
    const caret = from + row.text.length
    box?.focus()
    box?.setSelectionRange(caret, caret)
  }
  const prompts = useMemo(
    () => (chatItems ?? []).flatMap(i => (i.kind === 'user' && i.text ? [i.text] : [])),
    [chatItems],
  )
  // Teammates and workers update the shared task list outside this transcript, so a live session reads it back.
  const [taskList, setTaskList] = useState<{ view: string; todos: Todo[] }>()
  const planned = useMemo(() => usesTaskList(chatItems ?? []), [chatItems])
  const itemCount = chatItems?.length ?? 0
  useEffect(() => {
    if (!view || !planned || !live) return
    let current = true
    statusRequest({ subtype: 'get_task_list' }).then(body => {
      const todos = taskListTodos(body)
      if (current && todos?.length) setTaskList({ view, todos })
    }, () => {})
    return () => {
      current = false
    }
  }, [view, planned, live, itemCount, chat?.busy, statusRequest])
  const derivedTodos = useMemo(() => currentTodos(chatItems ?? []), [chatItems])
  const todos = taskList?.view === view ? taskList.todos : derivedTodos
  // The session's folder for the shared ↑ history; a temporary or remote SSH chat has none on this host.
  const historyDir = chat?.workDir ?? chat?.cwd
  const historyScope = useMemo(
    () =>
      view && historyDir && !chatSshHost && !(info.tempRoot && historyDir.startsWith(info.tempRoot))
        ? { cwd: historyDir, sessionId: view }
        : undefined,
    [view, historyDir, chatSshHost, info.tempRoot],
  )
  const chatTasks = chat?.tasks
  const team = useMemo(() => (chatTasks && chatItems ? buildTeam(chatTasks, chatItems) : undefined), [chatTasks, chatItems])
  const currentTeamName = useMemo(() => (team && chatItems ? teamName(chatItems) : undefined), [team, chatItems])
  const agentMentions: MentionTarget[] = chatAgents.map(task => ({
    id: task.id,
    name: team?.members.find(m => m.task.id === task.id)?.name ?? (task.description || taskName(task)),
    detail: task.status,
    tag: t('agentTag'),
  }))
  // Every message reads this context, so it changes only when what it offers does, not on each streamed delta.
  const latest = useRef({ items: chatItems, rewindChat, retryTurn, forkTurn, turnOf })
  latest.current = { items: chatItems, rewindChat, retryTurn, forkTurn, turnOf }
  const canRewind = !!view && !!chat && !chat.busy && chat.mode !== 'elsewhere'
  const decisions = chat?.decisions
  const rewindPoints = chat?.rewindPoints
  const sendCommentRef = useRef(sendComment)
  sendCommentRef.current = sendComment
  const sendMcpMessage = useCallback(
    (text: string) => {
      if (view) void sendCommentRef.current(view, text)
    },
    [view],
  )
  const updateMcpModelContext = useCallback(
    (key: string, value: string | undefined) => {
      if (!view) return
      const cur = { ...(mcpModelContextRef.current[view] ?? {}) }
      if (value) cur[key] = value
      else delete cur[key]
      if (Object.keys(cur).length > 0) mcpModelContextRef.current[view] = cur
      else delete mcpModelContextRef.current[view]
    },
    [view],
  )
  const chatValue = useMemo(
    () => ({
      decisions,
      rewind:
        view && canRewind
          ? {
              target: rewindTarget,
              points: new Set(rewindPoints),
              turnsAfter: (id: string) => (rewindPoints ? rewindPoints.length - rewindPoints.indexOf(id) : 0),
              ask: setRewindTarget,
              go: (id: string, withFiles: boolean) => void latest.current.rewindChat(view, id, withFiles),
            }
          : undefined,
      turn:
        view && canRewind
          ? {
              hasPrompt: (firstId: string) => !!latest.current.turnOf(view, firstId).user,
              retry: (firstId: string) => void latest.current.retryTurn(view, firstId),
              fork: (firstId: string) => void latest.current.forkTurn(view, firstId),
              rewind: (firstId: string) => {
                const { user } = latest.current.turnOf(view, firstId)
                if (user) setRewindTarget(user.id)
              },
            }
          : undefined,
      control,
      openTmux: view && !inProject
        ? (toolUseId: string) => {
            setTmuxSelection({ sessionId: view, toolUseId })
            openPanel()
          }
        : undefined,
      openMcpApp: view ? openInMcpApps : undefined,
      sendMcpMessage: view ? sendMcpMessage : undefined,
      updateMcpModelContext: view ? updateMcpModelContext : undefined,
    }),
    [decisions, canRewind, chatSshHost, inProject, view, rewindTarget, rewindPoints, control, openPanel, openInMcpApps, sendMcpMessage, updateMcpModelContext],
  )

  const withChat = (node: ReactNode) => (
    <AgentsContext.Provider value={agentsValue}>
      <FilesContext.Provider value={filesValue}>
        <ChatContext.Provider value={chatValue}>
          <WebPreviewContext.Provider value={webPreviewValue}>{node}</WebPreviewContext.Provider>
        </ChatContext.Provider>
      </FilesContext.Provider>
    </AgentsContext.Provider>
  )

  const panelShown = isNarrow(760) ? sheetOpen : sideOpen && !previewing
  const togglePanel = () => {
    if (isNarrow(760)) {
      if (!sheetOpen) setPreview(undefined)
      setSheetOpen(v => !v)
    } else if (previewing) {
      setPreview(undefined)
      sideManual.current = true
      setSideOpen(true)
    } else {
      sideManual.current = true
      setSideOpen(v => !v)
    }
  }
  const panelButton = (
    <button
      type="button"
      className="menu-btn panel-btn"
      id="panel-btn"
      aria-label={t(panelShown ? 'closePanel' : 'openPanel')}
      title={t(panelShown ? 'closePanel' : 'openPanel')}
      aria-expanded={panelShown}
      onClick={togglePanel}
    >
      ▤
    </button>
  )

  const modPlaced = chat?.mods.placed
  const feedLayout = useMemo(() => {
    if (!chatItems) return { turns: [] as ReturnType<typeof joinTurns>, placedByAnchor: undefined }
    const helper = buildPlacedGroups(chatItems, modPlaced ?? [], id => agentNotes.has(id))
    const turns = joinTurns(chatItems, helper.splitAfter)
    const placedByAnchor = live && view && modPlaced?.length ? helper.group(turns) : undefined
    return { turns, placedByAnchor }
  }, [chatItems, modPlaced, agentNotes, live, view])

  const main =
    workbenchPage === 'schedule' ? (
      <ScheduleView
        t={t}
        lang={lang}
        workspace={info.workspace}
        menuButton={menuButton}
        onRunNow={item => void runScheduleNow(item)}
        onCountChange={setScheduleCount}
      />
    ) : workbenchPage?.kind === 'customize' ? (
      <CustomizationView
        t={t}
        lang={lang}
        tab={workbenchPage.tab}
        onTab={next => openCustomize(next)}
        control={control}
        sessionId={state.view ?? undefined}
        projectId={project?.id}
        sessionTitle={id => state.history.find(h => h.id === id)?.title}
        openai={account.account?.provider === 'openai'}
        menuButton={menuButton}
        onUseSkill={useSkill}
        onOpenSession={id => {
          const entry = state.history.find(h => h.id === id) ?? { id, title: id, lastModified: Date.now() }
          void openSession(entry)
        }}
      />
    ) : inProject ? null : !chat ? (
    <StartPage
      t={t}
      env={env}
      local={info.local}
      options={state.start}
      setOptions={patch => dispatch({ type: 'startOptions', patch })}
      workspace={info.workspace}
      history={state.history.filter(h => !h.archived && !h.projectId)}
      tempRoot={info.tempRoot}
      models={models}
      defaultModel={startModel}
      commands={knownCommands}
      daybreak={daybreak}
      draft={drafts[''] ?? ''}
      setDraft={v => setDrafts(d => ({ ...d, '': v }))}
      files={attachments[''] ?? []}
      setFiles={next => setAttachments(a => ({ ...a, '': next }))}
      error={startError}
      trustDir={trustDir}
      onTrust={() => void startChat(true)}
      onCancelTrust={() => setTrustDir(undefined)}
      onStart={() => void startChat()}
      onOpen={entry => void openSession(entry)}
      onViewAll={focusSearch}
      menuButton={projectWorkspace ? <>{menuButton}{panelButton}</> : menuButton}
      gate={<LoginGate t={t} api={account} onKeyDialog={setKeyDialog} />}
      signedOut={signedOut}
    />
  ) : (
    withChat(
        <ModSitesProvider on={modsAttached} request={modsRequest} mods={chat.mods} box={feedRef} t={t}>
          <div className="meta">
            {menuButton}
            <span className={`chip status status-${chat.mode}`} role="status">
              <span className={`dot ${chat.busy || sshProgress ? 'running' : chat.mode === 'live' ? 'completed' : 'idle'}`} />
              {statusText}
            </span>
            {chatSshHost ? (
              <>
                <span
                  className="chip mono ssh-chip"
                  title={`${t('tipSshHost')}: ${chatSshHost}${chatCwd ? ` (${chatCwd})` : ''}`}
                >
                  {`SSH · ${chatSshHost}${chatCwd ? `:${chatCwd}` : ''}`}
                </span>
                {view && (chat.mode === 'connecting' || Boolean(sshProgress)) && (
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      sshAutoRetried.current.add(view)
                      sockets.current.get(view)?.close()
                      sockets.current.delete(view)
                      void stopSession(view).catch(() => {})
                      dispatch({
                        type: 'chat',
                        id: view,
                        action: {
                          type: 'message',
                          raw: { type: 'system', subtype: 'ui_status', plugin: 'claude-ssh', text: null },
                        },
                      })
                      dispatch({ type: 'mode', id: view, mode: 'readonly' })
                    }}
                  >
                    {t('cancel')}
                  </button>
                )}
                {view && chat.mode === 'readonly' && (
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      sshAutoRetried.current.delete(view)
                      void resume(view)
                    }}
                  >
                    {t('retry')}
                  </button>
                )}
              </>
            ) : info.local ? (
              <button
                type="button"
                className="chip mono cwd"
                title={t('openInFileManager', { path: chatCwd ?? '' })}
                onClick={() => view && openOnMachine(view, chatCwd)}
              >
                {tilde(chatCwd ?? '')}
              </button>
            ) : (
              <span className="chip mono" title={chatCwd}>
                {tilde(chatCwd ?? '')}
              </span>
            )}
            {chat.contextPercent !== undefined && (
              <ContextChip
                t={t}
                percent={chat.contextPercent}
                context={chat.context}
                onOpen={() => view && sockets.current.has(view) && request(view, REQUEST_PREFIX.context, { subtype: 'get_context_usage' })}
                onCompact={chat.mode === 'elsewhere' ? undefined : () => view && void sendPrompt(view, '/compact')}
                compactDisabled={isCompactPending(chat)}
                onInspect={() => {
                  if (view && sockets.current.has(view)) {
                    request(view, REQUEST_PREFIX.context, { subtype: 'get_context_usage' })
                  }
                  selectSideTab('context')
                  openPanel()
                }}
              />
            )}
            <span className="sp" />
            {view && (
              <button
                type="button"
                className="chip session-cfg-btn"
                aria-label={t('sessionConfig')}
                title={t('sessionConfig')}
                onClick={() => {
                  const entry = state.history.find(h => h.id === view) ?? { id: view, title: chatTitle, lastModified: Date.now() }
                  setSessionConfigFor(entry)
                }}
              >
                <span aria-hidden="true">⚙</span>
                <span className="cfg-lbl">{t('sessionConfig')}</span>
              </button>
            )}
            {chat.items.length > 0 && (
              <div className="export">
                <FootMenu fixed right menuClass="pop footmenu export-menu" button={t('export')}>
                  {close => (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          close()
                          exportMarkdown()
                        }}
                      >
                        {t('exportMarkdown')}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          close()
                          exportPdf()
                        }}
                      >
                        {t('exportPdf')}
                      </button>
                    </>
                  )}
                </FootMenu>
              </div>
            )}
            {panelButton}
          </div>
          {team && <TeamBar t={t} team={team} name={currentTeamName} onOpen={agentsValue.open} />}
          <QuoteOnSelect t={t} feed={feedRef} onQuote={quoteInChat} />
          <QuoteContext.Provider value={quoteInChat}>
          <div
            className="feed"
            ref={feedRef}
            aria-busy={chat.busy}
            onDoubleClick={showChatImage}
            onContextMenu={showChatImage}
            onClick={e => {
              if (
                !live ||
                !view ||
                !themeBackdrop?.active ||
                !themeBackdrop.hearsPointer ||
                !themeBackdrop.plugin ||
                e.target !== e.currentTarget ||
                window.getSelection()?.toString()
              ) {
                return
              }
              void modsRequest({
                subtype: 'ui_message',
                surface: MOD_SURFACE,
                client_id: MOD_CLIENT,
                plugin: themeBackdrop.plugin,
                component: 'Theme',
                instance_id: 'backdrop',
                client: 'backdrop',
                module: 'theme',
                data: {
                  type: 'click',
                  x: Math.max(0, Math.min(1, e.clientX / Math.max(1, window.innerWidth))),
                  y: Math.max(0, Math.min(1, e.clientY / Math.max(1, window.innerHeight))),
                },
              }).catch(() => {})
            }}
            onScroll={e => {
              stickToBottom.current = followScroll(e.currentTarget, stickToBottom.current, feedTop)
              e.currentTarget.style.overflowAnchor = stickToBottom.current ? 'none' : ''
              if (stickToBottom.current && newBelow) setNewBelow(0)
            }}
          >
            {chat.start > 0 && (
              <div className="older-sentinel">
                <button
                  type="button"
                  onClick={() => {
                    const feed = feedRef.current
                    if (feed) fromBottom.current = feed.scrollHeight - feed.scrollTop
                    if (view) void loadInto(view, chat.start)
                  }}
                >
                  {t('loadEarlier')}
                </button>
              </div>
            )}
            {(() => {
              const { turns, placedByAnchor } = feedLayout
              const renderPlaced = (anchor: string) =>
                placedByAnchor?.get(anchor)?.map(row => (
                  <div key={`placed:${row.requestId}`} className="mod-placed">
                    <ModView
                      request={modsRequest}
                      component="Placed"
                      instanceId={row.requestId}
                      mods={chat.mods}
                      t={t}
                      rows={12}
                    />
                  </div>
                ))
              return (
                <>
                  {turns.map(({ item, ids }, turnIdx) => {
                    const tail = ids.at(-1)!
                    return (
                      <Fragment key={item.id}>
                        <Message
                          item={item}
                          lastId={tail}
                          t={t}
                          fallbackModel={chat.model}
                          models={models}
                          streaming={chat.busy && ids.includes(chat.streamingId ?? '')}
                          sources={ids.map(id => sourcesById.get(id)).find(Boolean)}
                          autoOpenDiffs={turnIdx >= turns.length - 6}
                        />
                        {renderPlaced(tail)}
                        {agentNotes.get(tail)?.map(agentNote)}
                      </Fragment>
                    )
                  })}
                  {renderPlaced('')}
                  {agentNotes.get('')?.map(agentNote)}
                </>
              )
            })()}
            {chat.queued.map(item => (
              <Message key={item.id} item={item} t={t} streaming={false} queued />
            ))}
            {chat.queued.length > 0 && view && (
              <div className="queued-now">
                <button type="button" onClick={() => sendQueuedNow(view)}>
                  {t('sendNow')}
                </button>
                <span className="sub">{t('sendNowHint')}</span>
              </div>
            )}
            {chat.approvals.map(a => (
              <div className="ask-ref" key={a.requestId}>
                <span className="spin" aria-hidden="true" />
                {t('askRef', { tool: a.toolName })}
              </div>
            ))}
            {chat.busy && since !== undefined && <StatusLine t={t} since={since} retry={chat.retry} onStop={() => view && stop(view)} />}
            {newBelow > 0 && (
              <button
                type="button"
                className="new-below"
                onClick={() => {
                  const feed = feedRef.current
                  stickToBottom.current = true
                  setNewBelow(0)
                  if (feed) {
                    feed.style.overflowAnchor = 'none'
                    feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' })
                    feedTop.current = feed.scrollTop
                  }
                }}
              >
                ↓ {t('newMessages', { n: String(newBelow) })}
              </button>
            )}
          </div>
          </QuoteContext.Provider>
          <div className="composer">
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
            <LoginGate t={t} api={account} onKeyDialog={setKeyDialog} />
            {approval && view && (
              <ModSite
                component="AskUserQuestion"
                id={approval.toolUseId ?? approval.requestId}
                off={approval.toolName !== 'AskUserQuestion'}
                props={{
                  tool: approval.toolName,
                  questions: Array.isArray(approval.input.questions) ? approval.input.questions : [],
                }}
              >
                {p => (
                  <AskDock
                    approval={approval}
                    more={chat.approvals.length - 1}
                    cwd={chat.cwd ?? chat.workDir}
                    t={t}
                    questionsOverride={p.questions}
                    onAnswer={(choice, extra) => answer(view, approval, choice, extra)}
                  />
                )}
              </ModSite>
            )}
            <Pins t={t} todos={todos} />
            {live && view && (
              <ModAbovePromptBand
                key={view}
                request={modsRequest}
                mods={chat.mods}
                t={t}
                rows={6}
                isWorking={chat.busy}
              />
            )}
            <ModToasts toasts={chat.mods.toasts} />
            {(() => {
              const activeSuggestion =
                modBox?.suggestion ??
                (webSettings?.features.promptSuggestions !== false ? chat.suggestion : undefined)
              if (!activeSuggestion || draft.trim() || chat.busy) return null
              return (
                <div className="mod-suggest">
                  <button
                    type="button"
                    className="btn"
                    title={t('modSuggestTake')}
                    onClick={() => {
                      if (modBox?.suggestion) {
                        setModPrompt(m => ({ ...m, [view!]: { ...m[view!], suggestion: undefined } }))
                      } else if (chat.suggestion && view) {
                        dispatch({ type: 'chat', id: view, action: { type: 'local', patch: { suggestion: undefined } } })
                      }
                      setDraftByPerson(activeSuggestion)
                    }}
                  >
                    {activeSuggestion}
                  </button>
                </div>
              )
            })()}
            <ChatComposer
              t={t}
              busy={chat.busy}
              disabled={chat.mode === 'elsewhere'}
              signedOut={signedOut}
              draft={draft}
              setDraft={setDraftByPerson}
              decorations={
                modBox?.paint && Object.keys(modBox.paint).length
                  ? [...(modBox.decorations ?? []), ...Object.values(modBox.paint).flat()]
                  : modBox?.decorations
              }
              modRows={modRows}
              onModRow={takeModRow}
              onSend={() => void sendInChat()}
              onSendNow={sendNowInChat}
              quote={quote}
              onQuote={quoteInChat}
              onStop={() => view && stop(view)}
              onFocus={() => view && chat.mode === 'readonly' && void resume(view)}
              files={files}
              setFiles={setFiles}
              targets={agentMentions}
              tools={{
                ...chatTools(chat, listFiles, prompts, historyScope, mode => view && changeMode(view, mode)),
                ...pagePalette,
                model: {
                  model: chat.model,
                  effort: chat.effort,
                  models,
                  onModel: model => view && changeModel(view, model),
                  onEffort: effort => view && changeEffort(view, effort),
                  daybreak,
                  contextWindow: { value: chat.contextWindow, onChange: tokens => view && changeContextWindow(view, tokens) },
                },
              }}
              extra={chat.goal && <GoalMenu t={t} goal={chat.goal} onClear={() => view && void sendPrompt(view, '/goal clear')} />}
            />
            <div className="mod-foot">
              <ModSite component="SessionMode" id="main" props={NO_MODES}>
                {p => (Array.isArray(p.modes) && p.modes.length ? <span>{p.modes.join(' & ')}</span> : null)}
              </ModSite>
              <ModSite component="PromptHint" id="main" props={{ isDraft: draft.trim() !== '', isWorking: !!chat.busy, hint: '' }}>
                {p => (p.hint || p.tail ? <span>{[p.hint, p.tail].filter(Boolean).join(' ')}</span> : null)}
              </ModSite>
            </div>
          </div>
        </ModSitesProvider>,
    )
  )

  const backdropActive = Boolean(!workbenchPage && live && view && themeBackdrop?.active)
  const modScheme = !workbenchPage && live && view ? themeBackdrop?.overrideColorScheme : undefined
  const modGlassVars = backdropActive ? themeBackdrop?.vars : undefined
  useEffect(() => {
    const root = document.documentElement
    if (modScheme) root.dataset.modScheme = modScheme
    else delete root.dataset.modScheme
    root.classList.toggle('has-mod-backdrop', backdropActive)
    const keys = modGlassVars ? Object.keys(modGlassVars) : []
    for (const k of keys) root.style.setProperty(k, modGlassVars![k]!)
    return () => {
      delete root.dataset.modScheme
      root.classList.remove('has-mod-backdrop')
      for (const k of keys) root.style.removeProperty(k)
    }
  }, [backdropActive, modScheme, modGlassVars])
  const isWorkbenchFull = Boolean(workbenchPage || (!inProject && !chat))
  const sidebarActivePage: SidebarActivePage =
    workbenchPage === 'schedule'
      ? 'schedule'
      : workbenchPage?.kind === 'customize'
        ? 'customize'
        : inProject
          ? 'project'
          : chat && view
            ? 'session'
            : 'new'

  return (
    <div
      className={`app wb-floating${sidebarCollapsed ? ' sidebar-collapsed' : ''}${isWorkbenchFull ? ' workbench-full' : ''}${backdropActive ? ' has-mod-backdrop' : ''}`}
      data-mod-scheme={modScheme}
      style={{ ...columnVars(columns), ...(backdropActive ? themeBackdrop!.vars : {}) } as CSSProperties}
    >
      {!workbenchPage && live && view && chat && (
        <ModThemeLayer
          key={`theme:${view}`}
          request={modsRequest}
          mods={chat.mods}
          t={t}
          onBackdropChange={setThemeBackdrop}
        />
      )}
      {!sidebarCollapsed && <ColumnDrag side="left" label={t('resizeSessions')} columns={columns} onChange={setColumns} />}
      {!workbenchPage && chat && view && !inProject && (
        <ColumnDrag side="right" label={t('resizePanel')} columns={columns} onChange={setColumns} />
      )}
      {!workbenchPage && previewing && !inProject && <ColumnDrag side="chat" label={t('resizeChat')} columns={columns} onChange={setColumns} />}
      <Sidebar
        t={t}
        lang={lang}
        open={sidebarOpen}
        uiName={uiName}
        brandIcon={brandIcon}
        onBrandIconError={() => setBrandIcon(undefined)}
        env={env}
        history={projectSessions.size ? state.history.filter(h => !projectSessions.has(h.id)) : state.history}
        historyMore={state.historyMore}
        folders={state.folders}
        running={state.running}
        coordinatorSessions={Object.fromEntries(
          Object.entries(state.chats)
            .filter(([, c]) => c.coordinatorMode)
            .map(([id]) => [id, true]),
        )}
        view={workbenchPage ? null : view}
        activePage={sidebarActivePage}
        scheduleCount={scheduleCount}
        tempRoot={info.tempRoot}
        searchRef={searchRef}
        onNew={start => newChat(start)}
        onSchedule={openSchedule}
        onCustomize={() => openCustomize()}
        onCollapseSidebar={toggleSidebarCollapsed}
        onOpen={entry => {
          setSidebarOpen(false)
          void openSession(entry)
        }}
        onPatched={(id, patch) => {
          sidebarEdits.current++
          dispatch({ type: 'meta', id, patch })
        }}
        onDeleted={id => {
          sidebarEdits.current++
          sockets.current.get(id)?.close()
          sockets.current.delete(id)
          dispatch({ type: 'removed', id })
          if (stateRef.current.view === id) newChat()
        }}
        onExited={id => {
          const sock = sockets.current.get(id)
          sockets.current.delete(id)
          sock?.close()
          for (const [requestId, pending] of pendingRequests.current) {
            if (pending.id !== id) continue
            pendingRequests.current.delete(requestId)
            pending.settle({ subtype: 'error', error: t('sessionEnded') })
          }
          dispatch({ type: 'exited', id })
          void refreshHistory()
        }}
        onMore={() => void refreshHistory(true)}
        onDialog={kind => {
          setSidebarOpen(false)
          setDialog(kind)
        }}
        onSessionConfig={entry => {
          setSidebarOpen(false)
          setSessionConfigFor(entry)
        }}
        onBranch={entry =>
          forkTurn(
            entry.id,
            entry.id === stateRef.current.view ? lastAssistantIdOf(entry.id) : undefined,
            undefined,
            entry.id !== stateRef.current.view,
          )
        }
        projects={sidebarProjects}
        projectId={workbenchPage ? undefined : project?.id}
        onProject={p => void openProject(p)}
        onNewProject={cwd => {
          setSidebarOpen(false)
          setProjectDialog({ kind: 'new', cwd })
        }}
        onProjectSettings={p => {
          setSidebarOpen(false)
          setProjectDialog(p)
        }}
        archivedProjects={archivedProjects}
        onProjectRestored={restored => {
          setArchivedProjects(list => list.filter(x => x.id !== restored.id))
          setProjects(list => [restored, ...list])
        }}
        onProjectChanged={(id, changed) => {
          setProjects(list => (changed ? list.map(x => (x.id === id ? changed : x)) : list.filter(x => x.id !== id)))
          if (!changed && id === projectId) newChat()
          if (!changed) void refreshHistory()
        }}
        onProjectExited={(pid, sid) => {
          const sock = sockets.current.get(sid)
          sockets.current.delete(sid)
          sock?.close()
          for (const [requestId, pending] of pendingRequests.current) {
            if (pending.id !== sid) continue
            pendingRequests.current.delete(requestId)
            pending.settle({ subtype: 'error', error: t('sessionEnded') })
          }
          dispatch({ type: 'exited', id: sid })
          setProjects(list => list.map(x => (x.id === pid ? { ...x, running: false, running_tasks: 0 } : x)))
          void listProjects()
            .then(all => {
              setProjects(all.filter(x => x.archived_at === null))
              setArchivedProjects(all.filter(x => x.archived_at !== null))
            })
            .catch(() => {})
        }}
        account={
          <AccountCard
            t={t}
            api={account}
            onKeyDialog={setKeyDialog}
            onDialog={kind => {
              setSidebarOpen(false)
              setDialog(kind)
            }}
          />
        }
      />
      {!workbenchPage && previewing && preview && (
        <section className="artview" aria-label={t('artifact')}>
          <WebPreviewContext.Provider value={webPreviewValue}>
            {view && (canvasMods[view]?.length ?? 0) > 0 && (
              <div className="canvas-tabs" role="tablist">
                {canvasFile[view] && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!('mod' in preview)}
                    onClick={() => setPreview(canvasFile[view])}
                  >
                    {'url' in canvasFile[view]! ? t('preview') : baseName(canvasFile[view]!.path)}
                  </button>
                )}
                {canvasMods[view]!.map(id => {
                  const pane = chat?.mods.panes.find(p => p.id === id)
                  return (
                    <button
                      type="button"
                      role="tab"
                      key={id}
                      aria-selected={'mod' in preview && preview.mod === id}
                      onClick={() => setPreview({ sessionId: view, mod: id })}
                    >
                      {pane?.title ?? id}
                    </button>
                  )
                })}
              </div>
            )}
            {/* Mod tabs stay mounted while another tab shows, so their Client keeps its state. */}
            {canvasTabMods(canvasMods[preview.sessionId], preview).map(id => (
              <div key={id} style={{ display: 'mod' in preview && preview.mod === id ? 'contents' : 'none' }}>
                <ModCanvas
                  pane={chat?.mods.panes.find(p => p.id === id)}
                  id={id}
                  mods={chat?.mods}
                  request={modsRequest}
                  t={t}
                  onClose={() => closeCanvas(preview.sessionId, { mod: id })}
                />
              </div>
            ))}
            {'mod' in preview ? null : 'url' in preview ? (
              <WebPreview url={preview.url} t={t} onClose={() => closeCanvas(preview.sessionId, 'file')} />
            ) : (
              <Preview
                sessionId={preview.sessionId}
                path={preview.path}
                line={preview.line}
                endLine={preview.endLine}
                lineSeq={preview.lineSeq}
                cwd={chatCwd}
                t={t}
                onClose={() => closeCanvas(preview.sessionId, 'file')}
                files={chatFiles}
                onOpen={openFile}
                onRevealInWorkspace={canUseWorkspaceTree ? revealInWorkspace : undefined}
                onOpenLocal={
                  info.local && !chatSshHost
                    ? reveal => openOnMachine(preview.sessionId, preview.path, reveal)
                    : undefined
                }
                image={preview.image}
                onComment={signedOut ? undefined : text => void sendComment(preview.sessionId, text)}
              />
            )}
          </WebPreviewContext.Provider>
        </section>
      )}
      {inProject &&
        view &&
        withChat(
          <ProjectView
            key={project.id}
            t={t}
            project={project}
            chat={chat}
            workspaceTreeSupported={info.workspaceTree}
            previewOrigins={info.previewOrigins}
            models={models}
            menuButton={menuButton}
            signedOut={signedOut}
            gate={signedOut ? <LoginGate t={t} api={account} onKeyDialog={setKeyDialog} /> : undefined}
            draft={draft}
            setDraft={setDraft}
            files={files}
            setFiles={setFiles}
            onSend={() => void sendInChat()}
            onStop={() => stop(view)}
            onFocus={() => chat.mode === 'readonly' && void resume(view)}
            quote={quote}
            onQuote={quoteInChat}
            listFiles={listFiles}
            prompts={prompts}
            onMode={mode => void changeProjectMode(project, view, mode)}
            onModel={model => changeModel(view, model)}
            onEffort={effort => changeEffort(view, effort)}
            onContextWindow={tokens => changeContextWindow(view, tokens)}
            onAnswer={(approval, choice, extra) => answer(view, approval, choice, extra)}
            onSettings={() => setProjectDialog(project)}
            onStopTask={taskId => requestAsync(view, REQUEST_PREFIX.stopTask, { subtype: 'stop_task', task_id: taskId })}
            onSendTask={async (taskId, text, pick) => {
              // A coordinator that stopped (or a server that restarted) is resumed first.
              if (chat.mode !== 'live' && !(await resume(view))) throw new Error(t('statusIdle'))
              return sendToTask(view, taskId, text, pick)
            }}
            onTasks={rows => countTasks(project.id, rows)}
            uploadTo={view}
            moved={state.history.filter(h => h.projectId === project.id)}
            onOpenSession={entry => void openSession(entry)}
            onLoadEarlier={() => void loadInto(view, chat.start)}
            daybreak={daybreak}
            onOpenFile={openFile}
            onRevealInWorkspace={canUseWorkspaceTree ? revealInWorkspace : undefined}
            workspaceReveal={workspaceReveal?.sessionId === view ? workspaceReveal : undefined}
            browserRequest={browserRequest?.sessionId === view ? browserRequest : undefined}
            mcpAppRequest={mcpAppRequest?.sessionId === view ? mcpAppRequest : undefined}
            control={control}
            onMcpSendMessage={sendMcpMessage}
            onMcpUpdateModelContext={updateMcpModelContext}
            panelTabRequest={projectTabReq}
            onModsRequest={modsRequest}
            onModCanvas={openModCanvas}
            canvasMod={previewing && preview && 'mod' in preview ? preview.mod : undefined}
            contextTabRequest={sideTab === 'context' ? sideTabReq : 0}
            onRefreshContext={() => {
              if (sockets.current.has(view)) request(view, REQUEST_PREFIX.context, { subtype: 'get_context_usage' })
            }}
            onCompact={chat.mode === 'elsewhere' ? undefined : () => void sendPrompt(view, '/compact')}
          />,
        )}
      <main
        className={`main${approval ? ' asking' : ''}${dragging ? ' dragging' : ''}`}
        onDragOver={(e: DragEvent) => {
          if (!e.dataTransfer.types.includes('Files') || chat?.mode === 'elsewhere') return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e: DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(e: DragEvent) => {
          setDragging(false)
          if (e.defaultPrevented || !e.dataTransfer.files.length || chat?.mode === 'elsewhere') return
          e.preventDefault()
          setFiles([...files, ...e.dataTransfer.files])
        }}
      >
        {main}
      </main>
      {!workbenchPage && chat && view && !inProject && (
        <SidePanel
          t={t}
          open={sheetOpen}
          desktopOpen={sideOpen}
          tab={sideTab}
          tabRequest={sideTabReq}
          setTab={selectSideTab}
          workspaceTreeSupported={canUseWorkspaceTree}
          previewOrigins={info.previewOrigins}
          fallbackCwd={historyCwd}
          sessionId={view}
          chat={chat}
          title={chatTitle}
          models={models}
          statusText={statusText}
          webAccountSource={account.account?.kind === 'apikey' ? account.account.source : undefined}
          currentFile={preview && 'path' in preview ? preview.path : undefined}
          onModsRequest={modsRequest}
          onModCanvas={openModCanvas}
          canvasMod={previewing && preview && 'mod' in preview ? preview.mod : undefined}
          agentsView={agentsView}
          setAgentsView={setAgentsView}
          workflowId={workflowId}
          setWorkflowId={setWorkflowId}
          onOpenFile={openFile}
          onRevealInWorkspace={canUseWorkspaceTree ? revealInWorkspace : undefined}
          workspaceReveal={workspaceReveal?.sessionId === view ? workspaceReveal : undefined}
          browserRequest={browserRequest?.sessionId === view ? browserRequest : undefined}
          mcpAppRequest={mcpAppRequest?.sessionId === view ? mcpAppRequest : undefined}
          control={control}
          onMcpSendMessage={sendMcpMessage}
          onMcpUpdateModelContext={updateMcpModelContext}
          onStopTask={taskId => stopTask(view, taskId)}
          onStatusRequest={statusRequest}
          onCompact={chat.mode === 'elsewhere' ? undefined : () => void sendPrompt(view, '/compact')}
          onRefreshContext={() => {
            if (sockets.current.has(view)) request(view, REQUEST_PREFIX.context, { subtype: 'get_context_usage' })
          }}
          todos={todos}
          onSendTask={(taskId, text, pick) => sendToTask(view, taskId, text, pick)}
          agentInput={{
            tools: chatTools(chat, listFiles, [], historyScope, mode => changeMode(view, mode)),
            model: chat.model,
            effort: chat.effort,
            models,
            signedOut,
          }}
          onRequest={body => requestAsync(view, REQUEST_PREFIX.background, body)}
          tmuxSelection={tmuxSelection}
          sessionFileList={chatFiles}
          onCloseTmux={() => setTmuxSelection(undefined)}
          onClose={closePanel}
        />
      )}
      {projectWorkspace && (
        <ProjectWorkspacePanel key={projectWorkspace} projectId={projectWorkspace} t={t} open={sheetOpen} desktopOpen={sideOpen} onClose={closePanel} />
      )}
      {sidebarOpen && <div className="scrim" aria-hidden="true" onClick={() => setSidebarOpen(false)} />}
      {sheetOpen && (
        <div className="scrim sheet-scrim" style={{ zIndex: 26 }} aria-hidden="true" onClick={() => setSheetOpen(false)} />
      )}
      {chatImage && chatImage.sessionId === view && !inProject && (chatImage.menu ? (
        createPortal(
          <div className="pop ctxmenu chat-image-menu" ref={imageMenuRef} role="menu" aria-label={t('enlargeImage')}>
            <button
              className="mi"
              type="button"
              role="menuitem"
              onKeyDown={e => {
                if (e.key !== 'Escape' && e.key !== 'Tab') return
                e.stopPropagation()
                chatImage.opener.focus({ preventScroll: true })
                setChatImage(undefined)
              }}
              onClick={() => {
                chatImage.opener.focus({ preventScroll: true })
                setChatImage({ ...chatImage, menu: undefined })
              }}
            >
              {t('enlargeImage')}
            </button>
          </div>,
          document.body,
        )
      ) : (
        <Dialog t={t} xl title={t('enlargeImage')} onClose={() => setChatImage(undefined)}>
          <ImageViewer className="dialog-img-viewer" src={chatImage.src} alt={chatImage.alt} t={t} />
        </Dialog>
      ))}
      {dialog && (
        <AppDialog
          kind={dialog}
          t={t}
          lang={lang}
          control={control}
          sessionId={state.view ?? undefined}
          projectId={project?.id}
          sessionTitle={id => state.history.find(h => h.id === id)?.title}
          onClose={() => {
            setDialog(undefined)
            setSettingsTab(undefined)
          }}
          onUseSkill={useSkill}
          onOpenSession={id => {
            const entry = state.history.find(h => h.id === id) ?? { id, title: id, lastModified: Date.now() }
            setDialog(undefined)
            void openSession(entry)
          }}
          settings={{
            lang,
            setLang,
            theme,
            setTheme,
            palette,
            setPalette,
            motion,
            setMotion,
            initialTab: settingsTab,
            workspace: info.workspace,
            settings: webSettings,
            onSettings: patch => {
              patchSettings(patch).then(
                next => {
                  setWebSettings(next)
                  setConfigRevision(v => v + 1)
                  if (patch.features?.autoCompact !== undefined) {
                    for (const sid of sockets.current.keys()) {
                      request(sid, REQUEST_PREFIX.context, {
                        subtype: 'get_context_usage',
                        ...(contextTabOpenRef.current ? {} : { include_details: false }),
                      })
                    }
                  }
                },
                () => {},
              )
            },
            configRevision,
            onConfigSynced: (key, value) => syncFrontendAfterConfigChange(key, value, true),
            account: account.account,
            usage: usageSource,
            models,
          }}
        />
      )}
      {sessionConfigFor && (
        <SessionConfigDialog
          t={t}
          sessionId={sessionConfigFor.id}
          title={sessionConfigFor.title}
          running={!!state.running[sessionConfigFor.id]}
          sshHost={sessionConfigFor.sshHost}
          mcpServers={state.chats[sessionConfigFor.id]?.env.mcpServers ?? env.mcpServers}
          onClose={() => setSessionConfigFor(undefined)}
        />
      )}
      {projectDialog && (
        <ProjectDialog
          t={t}
          project={'kind' in projectDialog ? undefined : projectDialog}
          workspace={'kind' in projectDialog ? (projectDialog.cwd ?? info.workspace) : info.workspace}
          models={models}
          inheritModel={
            'kind' in projectDialog
              ? undefined
              : ((inProject && project?.id === projectDialog.id ? chat?.model : undefined) ?? projectDialog.coordinator_model ?? undefined)
          }
          onClose={() => setProjectDialog(undefined)}
          onSaved={saved => {
            const wasNew = 'kind' in projectDialog
            setProjectDialog(undefined)
            setProjects(list => [saved, ...list.filter(x => x.id !== saved.id)])
            // A new project starts with the coordinator's input box focused.
            if (wasNew) {
              const opened = openProject(saved)
              const target = navigation.current
              void opened.then(() => requestAnimationFrame(() => {
                if (navigation.current === target) document.querySelector<HTMLTextAreaElement>('#projview .pv-chat textarea')?.focus()
              }))
            }
          }}
        />
      )}
      {keyDialog && <ApiKeyDialog t={t} api={account} provider={keyDialog} onClose={() => setKeyDialog(undefined)} />}
    </div>
  )
}
