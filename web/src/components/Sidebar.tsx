import { Fragment, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  deleteTranscript,
  getPeers,
  patchSessionMeta,
  patchProject,
  type Project,
  removeProject,
  type SessionMetaPatch,
  stopSession,
  unarchiveProject,
} from '../api'
import { tilde } from '../files'
import type { Lang } from '../i18n'
import type { SessionEnv } from '../protocol'
import { detectLocationKind, type FolderGroup, groupSidebar, type HistoryEntry, type LocationKind } from '../store'
import {
  BriefcaseIcon,
  ClockIcon,
  CloudIcon,
  CoordinatorGridIcon,
  FolderIcon,
  FolderOpenIcon,
  GearIcon,
  MessageIcon,
  PanelLeftIcon,
  PlusCircleIcon,
  SearchIcon,
  ServerIcon,
  ToolboxIcon,
} from './Icons'
import { ChevronIcon, Clawd, isDesktop, readStored, SessionChatIcon, type T, writeStored } from './ui'

const COLLAPSED_KEY = 'claude-web-collapsed'
// Folders after the first few start collapsed until the user opens them.
const OPEN_FOLDERS = 2

/** A project row, with the counts its coordinator's chat has when it is loaded. */
export type SidebarProject = Project & { tasks?: number; tasksRunning?: number; needsYou?: number }

export type SidebarActivePage = 'new' | 'schedule' | 'customize' | 'session' | 'project'

export type DialogKind =
  | 'mcp'
  | 'skills'
  | 'plugins'
  | 'memory'
  | 'hooks'
  | 'settings'
  | 'stats'
  | 'keys'

/** A hover card: a title and the fields that are known; `mono` marks the id. A session's card also names its id and folder, to look up its messaging address while it is live. */
type Tip = { t: string; rows: { k: string; v: string; mono?: boolean }[]; sid?: string; cwd?: string }

const LOCALES: Record<Lang, string> = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', en: 'en-US' }

/** "11:02" today ("Today 11:02" with `today`), "Yesterday", "Oct 30" this year, "Oct 30, 2025" before. */
function when(ts: number, lang: Lang, t: T, today = false): string {
  const date = new Date(ts)
  const now = new Date()
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(now) - day(date)) / 864e5)
  const time = date.toTimeString().slice(0, 5)
  if (days === 0) return today ? t('todayAt', { time }) : time
  if (days === 1) return t('yesterday')
  return new Intl.DateTimeFormat(LOCALES[lang], {
    month: lang === 'en' ? 'short' : 'long',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  }).format(date)
}

type Menu = { x: number; y: number; step: 'main' | 'move' | 'confirm' } & (
  | { kind: 'sess'; entry: HistoryEntry }
  | { kind: 'pj'; project: SidebarProject }
  | { kind: 'folder-add'; cwd: string; name: string }
)

/**
 * Left column (#1807): brand + search/collapse, primary workbench nav
 * (New Conversation, Schedule, Customization), pinned sessions, collapsible
 * Projects (location-grouped local/SSH/cloud folders with Coordinator projects
 * distinguished by four-squares icon vs chat-bubble icon), collapsible Recent
 * Conversation (project-less/temporary), and the Account + Settings footer.
 */
export function Sidebar({
  t,
  lang,
  open,
  uiName,
  brandIcon,
  onBrandIconError,
  env,
  history,
  historyMore,
  folders,
  running,
  coordinatorSessions,
  view,
  activePage,
  scheduleCount,
  tempRoot,
  searchRef,
  onNew,
  onSchedule,
  onCustomize,
  onCollapseSidebar,
  onOpen,
  onPatched,
  onDeleted,
  onExited,
  onMore,
  onDialog,
  account,
  projects,
  projectId,
  onProject,
  onNewProject,
  onProjectSettings,
  onProjectChanged,
  onProjectExited,
  archivedProjects,
  onProjectRestored,
  onSessionConfig,
  onBranch,
}: {
  t: T
  lang: Lang
  open: boolean
  uiName: string
  brandIcon?: string
  onBrandIconError: () => void
  env: SessionEnv
  history: HistoryEntry[]
  historyMore: boolean
  folders: Record<string, number>
  running: Record<string, boolean>
  coordinatorSessions?: Record<string, boolean>
  view: string | null
  activePage?: SidebarActivePage
  scheduleCount?: number
  tempRoot?: string
  searchRef: RefObject<HTMLInputElement | null>
  onNew: (start?: { cwd?: string; sshHost?: string; remoteCwd?: string; temporary?: boolean }) => void
  onSchedule?: () => void
  onCustomize?: () => void
  onCollapseSidebar?: () => void
  onOpen: (entry: HistoryEntry) => void
  /** A session's marks changed on the server. */
  onPatched: (id: string, patch: Partial<HistoryEntry>) => void
  onDeleted: (id: string) => void
  onExited?: (id: string) => void
  onMore: () => void
  onDialog: (kind: DialogKind) => void
  /** Opens a session's config (plugins, MCP, channels, hooks). */
  onSessionConfig: (entry: HistoryEntry) => void
  /** Creates and opens a branch of a session from its context menu. */
  onBranch?: (entry: HistoryEntry) => Promise<void>
  /** The account card (Account.tsx). */
  account: ReactNode
  projects: SidebarProject[]
  /** The project shown, if any. */
  projectId?: string
  onProject: (project: Project) => void
  onNewProject: (cwd?: string) => void
  onProjectSettings: (project: Project) => void
  /** A project was renamed (`project`), or archived or deleted (none). */
  onProjectChanged: (id: string, project?: Project) => void
  /** A running project coordinator process was stopped without archiving or deleting the project. */
  onProjectExited?: (projectId: string, sessionId: string) => void
  /** Listed only while searching, where they can be unarchived. */
  archivedProjects: Project[]
  onProjectRestored: (project: Project) => void
}) {
  const [filter, setFilter] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => readStored(COLLAPSED_KEY, {}))
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [flashText, setFlashText] = useState<string>()
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const asideRef = useRef<HTMLElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const q = filter.trim().toLowerCase()
  const groups = groupSidebar(history, { filter, tempRoot, folders })
  const activeEntry = history.find(h => h.id === view)
  const activeProject = projects.find(p => p.id === projectId)
  const activeCwd = activeEntry?.sshHost ? `ssh:${activeEntry.sshHost}` : (activeEntry?.cwd ?? activeProject?.cwd)

  useEffect(() => () => clearTimeout(flashTimer.current), [])
  // Opening a session or project expands its folder once; the folder can still be collapsed after.
  useEffect(() => {
    if (activeCwd !== undefined) setCollapsed(c => (c[activeCwd] === false ? c : { ...c, [activeCwd]: false }))
  }, [view, projectId, activeCwd])

  const flash = (text: string) => {
    setFlashText(text)
    clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlashText(undefined), 2200)
  }
  const fail = (err: unknown) => flash(err instanceof Error ? err.message : String(err))

  const isOpen = (key: string, byDefault: boolean) => !(collapsed[key] ?? !byDefault)
  const toggle = (key: string, byDefault: boolean) => {
    const next = { ...collapsed, [key]: isOpen(key, byDefault) }
    setCollapsed(next)
    writeStored(COLLAPSED_KEY, next)
  }

  const patch = (entry: HistoryEntry, body: SessionMetaPatch, local: Partial<HistoryEntry>) =>
    patchSessionMeta(entry.id, body).then(() => onPatched(entry.id, local))

  // ---- hover card ----
  const [tip, setTip] = useState<(Tip & { key: string; top: number }) | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const tipTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const tipKey = useRef<string | null>(null)
  const tipSkip = useRef<string | null>(null)
  const [peerAddress, setPeerAddress] = useState<Record<string, string | undefined>>({})
  const showTip = (el: HTMLElement) => {
    const key = el.dataset.tip!
    tipKey.current = key
    const next = JSON.parse(key) as Tip
    setTip({ key, ...next, top: el.getBoundingClientRect().top })
    const { sid, cwd } = next
    if (sid && cwd)
      getPeers(cwd).then(
        peers => setPeerAddress(map => ({ ...map, [sid]: peers.find(peer => peer.session_id === sid)?.address })),
        () => {},
      )
  }
  const hideTip = (delay = 250) => {
    clearTimeout(tipTimer.current)
    tipTimer.current = setTimeout(() => {
      tipKey.current = null
      setTip(null)
    }, delay)
  }
  useEffect(() => {
    const aside = asideRef.current!
    const over = (e: MouseEvent) => {
      const el = (e.target as Element).closest<HTMLElement>('[data-tip]')
      if (!el) return hideTip()
      const key = el.dataset.tip!
      // After a click the row re-renders under the pointer; its card stays closed until another row.
      if (key === tipSkip.current) return
      tipSkip.current = null
      clearTimeout(tipTimer.current)
      if (tipKey.current === key) return
      // While a card is open, wait before switching so a diagonal move onto the card keeps it.
      if (tipKey.current) tipTimer.current = setTimeout(() => showTip(el), 180)
      else showTip(el)
    }
    // Moving onto the card (rendered outside the column) keeps it.
    const leave = (e: MouseEvent) => {
      if (!tipRef.current?.contains(e.relatedTarget as Node | null)) hideTip()
    }
    const down = (e: MouseEvent) => {
      tipSkip.current = (e.target as Element).closest<HTMLElement>('[data-tip]')?.dataset.tip ?? null
      hideTip(0)
    }
    const scroll = () => hideTip(0)
    const list = historyRef.current!
    aside.addEventListener('mouseover', over)
    aside.addEventListener('mouseleave', leave)
    aside.addEventListener('mousedown', down)
    list.addEventListener('scroll', scroll)
    return () => {
      clearTimeout(tipTimer.current)
      aside.removeEventListener('mouseover', over)
      aside.removeEventListener('mouseleave', leave)
      aside.removeEventListener('mousedown', down)
      list.removeEventListener('scroll', scroll)
    }
  }, [])
  useLayoutEffect(() => {
    const card = tipRef.current
    if (!tip || !card) return
    const side = asideRef.current!.getBoundingClientRect()
    // Measured where it would sit, so on a narrow screen it wraps instead of overflowing.
    card.style.left = `${side.right + 6}px`
    card.style.left = `${Math.min(side.right + 6, innerWidth - card.offsetWidth - 8)}px`
    card.style.top = `${Math.min(tip.top, innerHeight - card.offsetHeight - 8)}px`
  }, [tip, peerAddress])

  // ---- right-click / actions menu ----
  const closeMenu = () => setMenu(null)
  const openMenu = (
    e: ReactMouseEvent,
    target: Pick<Menu, 'kind'> & Partial<Menu>,
    anchor?: { x: number; y: number },
  ) => {
    e.preventDefault()
    hideTip(0)
    const x = anchor?.x ?? e.clientX
    const y = anchor?.y ?? e.clientY
    setMenu({ ...target, x, y, step: 'main' } as Menu)
  }
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!menu || !el) return
    el.style.left = `${Math.min(menu.x, innerWidth - el.offsetWidth - 8)}px`
    el.style.top = `${Math.min(menu.y, innerHeight - el.offsetHeight - 8)}px`
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [menu])

  const sessionAction = (entry: HistoryEntry, action: string) => {
    closeMenu()
    if (action === 'unread') {
      patch(entry, { unread: !entry.unread }, { unread: !entry.unread }).catch(fail)
    } else if (action === 'pin') {
      const pinned = !entry.pinnedAt
      patch(entry, { pinned }, { pinnedAt: pinned ? Date.now() : undefined }).catch(fail)
    } else if (action === 'rename') {
      setRenaming(entry.id)
    } else if (action === 'config') {
      onSessionConfig(entry)
    } else if (action === 'branch') {
      if (!entry.sshHost) onBranch?.(entry).catch(fail)
    } else if (action === 'exit') {
      stopSession(entry.id).then(() => {
        onExited?.(entry.id)
        flash(t('flashExited', { name: entry.title }))
      }, fail)
    } else if (action === 'archive') {
      patch(entry, { archived: true, pinned: false }, { archived: true, pinnedAt: undefined }).then(
        () => flash(t('flashArchived', { name: entry.title })),
        fail,
      )
    } else if (action === 'unarchive') {
      patch(entry, { archived: false }, { archived: undefined }).then(
        () => flash(t('flashUnarchived', { name: entry.title })),
        fail,
      )
    } else if (action === 'really-delete') {
      deleteTranscript(entry.id).then(() => {
        onDeleted(entry.id)
        flash(t('flashDeleted', { name: entry.title }))
      }, fail)
    }
  }
  const moveTo = (entry: HistoryEntry, project: Project) => {
    closeMenu()
    patch(entry, { project_id: project.id, pinned: false }, { projectId: project.id, pinnedAt: undefined }).then(
      () => flash(t('flashMoved', { name: project.name })),
      fail,
    )
  }
  const isProjectRunning = (p: SidebarProject) =>
    Boolean(p.running || (p.coordinator_session_id && running[p.coordinator_session_id]) || (p.tasksRunning ?? 0) > 0)
  const projectAction = (project: SidebarProject, action: string) => {
    closeMenu()
    if (action === 'rename') setRenaming(project.id)
    else if (action === 'settings') onProjectSettings(project)
    else if (action === 'exit') {
      const sid = project.coordinator_session_id
      if (!sid) return
      stopSession(sid).then(() => {
        onProjectExited?.(project.id, sid)
        flash(t('flashExited', { name: project.name }))
      }, fail)
    } else if (action === 'unarchive') {
      unarchiveProject(project.id).then(restored => {
        onProjectRestored(restored)
        flash(t('flashUnarchived', { name: project.name }))
      }, fail)
    } else if (action === 'archive' || action === 'really-delete') {
      const purge = action === 'really-delete'
      removeProject(project.id, purge).then(() => {
        onProjectChanged(project.id)
        flash(t(purge ? 'flashProjectDeleted' : 'flashProjectArchived', { name: project.name }))
      }, fail)
    }
  }
  const menuAction = (action: string) => {
    if (!menu) return
    if (menu.kind === 'folder-add') {
      const cwd = menu.cwd
      closeMenu()
      if (action === 'new-chat') onNew({ cwd, sshHost: undefined, remoteCwd: undefined })
      else if (action === 'new-coord') onNewProject(cwd)
      return
    }
    if (action === 'back' || action === 'cancel') return setMenu({ ...menu, step: 'main' })
    if (action === 'move' || action === 'delete') return setMenu({ ...menu, step: action === 'move' ? 'move' : 'confirm' })
    if (menu.kind === 'pj') projectAction(menu.project, action)
    else sessionAction(menu.entry, action)
  }
  useEffect(() => {
    if (!menu) return
    const click = (e: MouseEvent) => {
      if (!e.composedPath().includes(menuRef.current!)) setMenu(null)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        return setMenu(null)
      }
      if (menu.step !== 'main' || e.metaKey || e.ctrlKey || e.altKey) return
      const keys: Record<string, string> =
        menu.kind === 'folder-add'
          ? { n: 'new-chat', c: 'new-coord' }
          : menu.kind === 'pj'
            ? menu.project.archived_at
              ? { a: 'unarchive' }
              : {
                  r: 'rename',
                  s: 'settings',
                  ...(isProjectRunning(menu.project) && menu.project.coordinator_session_id ? { e: 'exit' } : {}),
                  a: 'archive',
                  d: 'delete',
                }
            : {
                u: 'unread',
                p: 'pin',
                r: 'rename',
                c: 'config',
                ...(onBranch && !menu.entry.sshHost ? { b: 'branch' } : {}),
                ...(running[menu.entry.id] ? { e: 'exit' } : {}),
                a: menu.entry.archived ? 'unarchive' : 'archive',
                d: 'delete',
              }
      const action = keys[e.key.toLowerCase()]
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

  // ---- rows ----
  const tipAttr = (o: Tip) => ({ 'data-tip': JSON.stringify(o) })
  const renameInput = (value: string, commit: (title: string) => void) => {
    let done = false
    const finish = (input: HTMLInputElement, ok: boolean) => {
      if (done) return
      done = true
      const next = input.value.trim()
      setRenaming(null)
      if (ok && next && next !== value) commit(next)
    }
    return (
      <input
        className="ren"
        defaultValue={value}
        aria-label={t('newName')}
        autoFocus
        onFocus={e => e.currentTarget.select()}
        onClick={e => e.stopPropagation()}
        onBlur={e => finish(e.currentTarget, true)}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault()
            finish(e.currentTarget, true)
          }
          if (e.key === 'Escape') {
            e.stopPropagation()
            finish(e.currentTarget, false)
          }
        }}
      />
    )
  }

  const sessRow = (entry: HistoryEntry, temp: boolean, pinned = false) => {
    const live = running[entry.id]
    const tipRows: Tip['rows'] = [
      { k: t('tipLastModified'), v: live ? t('justNow') : when(entry.lastModified, lang, t) },
      { k: entry.sshHost ? t('tipSshHost') : '', v: entry.sshHost ?? '' },
      { k: temp ? '' : t('tipFolder'), v: temp || !entry.cwd ? '' : tilde(entry.cwd) },
      { k: t('tipStatus'), v: live ? t('statusRunning') : entry.unread ? t('tipUnread') : '' },
      { k: t('tipChanges'), v: entry.files ? t('tipFiles', { n: String(entry.files) }) : '' },
      { k: 'ID', v: entry.id, mono: true },
    ]
    const label = entry.label === 'id' ? ' mono sid' : entry.label === 'message' ? ' untitled' : ''
    const isCoord = !!coordinatorSessions?.[entry.id]
    const leadIcon = isCoord ? <CoordinatorGridIcon size={13} className="pjico-svg" /> : <SessionChatIcon />
    const pinLabel = pinned ? t('unpinSession') : t('pinSession')
    return (
      <div className="srow" key={entry.id}>
        {renaming === entry.id ? (
          <div className={`sess session-row${entry.unread ? ' unread' : ''}`} aria-current={entry.id === view}>
            <span className="t session-title">
              {renameInput(entry.title, title => patch(entry, { title }, { title, label: 'title' }).catch(fail))}
            </span>
          </div>
        ) : (
          <button
            className={`sess session-row${entry.unread ? ' unread' : ''}`}
            type="button"
            aria-current={entry.id === view}
            {...tipAttr({ t: entry.title, rows: tipRows.filter(r => r.k && r.v), sid: entry.id, cwd: entry.cwd })}
            onClick={() => {
              if (entry.unread) patch(entry, { unread: false }, { unread: false }).catch(fail)
              onOpen(entry)
            }}
            onContextMenu={e => openMenu(e, { kind: 'sess', entry })}
          >
            <span className={`t session-title${label}`}>
              <span className="lead" aria-hidden="true">{leadIcon}</span>
              <span className="sess-text">{entry.title}</span>
            </span>
            {(live || entry.unread) && (
              <span className="sess-trail" aria-hidden="true">
                {entry.unread && <span className="ud" />}
                {live && <span className="live" />}
              </span>
            )}
          </button>
        )}
        {renaming !== entry.id && (
          <>
            <button
              type="button"
              className="pin-b"
              aria-label={pinLabel}
              title={pinLabel}
              onClick={() => {
                const next = !entry.pinnedAt
                patch(entry, { pinned: next }, { pinnedAt: next ? Date.now() : undefined }).catch(fail)
              }}
            >
              {pinned ? '✕' : '⇡'}
            </button>
            <button
              type="button"
              className="more"
              aria-label={t('sessionActions')}
              title={t('sessionActions')}
              aria-haspopup="menu"
              onClick={e => {
                // The menu's own outside-click listener must not see this click.
                e.stopPropagation()
                const r = e.currentTarget.getBoundingClientRect()
                openMenu(e, { kind: 'sess', entry }, { x: r.right, y: r.bottom + 2 })
              }}
            >
              ⋯
            </button>
          </>
        )}
      </div>
    )
  }

  const projectRow = (p: SidebarProject) => {
    const needs = p.needsYou ?? 0
    const run = p.tasksRunning ?? 0
    const rows: Tip['rows'] = [
      { k: t('tipFolder'), v: tilde(p.cwd) },
      {
        k: t('tipTasks'),
        v:
          p.tasks === undefined
            ? ''
            : run
              ? t('tipTaskRunning', { n: String(p.tasks), r: String(run) })
              : t('tipTaskCount', { n: String(p.tasks) }),
      },
      { k: t('tipNeedsYou'), v: needs ? t('tipTaskCount', { n: String(needs) }) : '' },
      { k: t('tipStarted'), v: when(p.created_at, lang, t, true) },
    ]
    return (
      <div className="srow" key={p.id}>
        {renaming === p.id ? (
          <div className="sess pjrow">
            <span className="t">
              {renameInput(p.name, name =>
                patchProject(p.id, { name }).then(saved => onProjectChanged(p.id, saved), fail),
              )}
            </span>
          </div>
        ) : (
          <button
            className="sess pjrow"
            type="button"
            data-pj={p.id}
            aria-current={p.id === projectId}
            {...tipAttr({ t: p.name, rows: rows.filter(r => r.v) })}
            onClick={() => onProject(p)}
            onContextMenu={e => openMenu(e, { kind: 'pj', project: p })}
          >
            <span className="t">
              <span className="lead" aria-hidden="true">
                <CoordinatorGridIcon size={13} className="pjico-svg" />
              </span>
              <span className="sess-text">{p.name}</span>
            </span>
            {isProjectRunning(p) && <span className="live pj-live" aria-hidden="true" />}
            {needs > 0 && (
              <span className="pjn" title={t('tipNeedsYou')}>
                {needs}
              </span>
            )}
          </button>
        )}
      </div>
    )
  }

  /** An archived project cannot be opened: its row only offers to bring it back. */
  const archivedRow = (p: Project) => (
    <div className="srow" key={p.id}>
      <button
        className="sess pjrow archived"
        type="button"
        data-pj={p.id}
        {...tipAttr({ t: p.name, rows: [{ k: t('tipFolder'), v: tilde(p.cwd) }] })}
        onClick={e => {
          // The menu's own outside-click listener must not see this click.
          e.stopPropagation()
          openMenu(e, { kind: 'pj', project: p })
        }}
        onContextMenu={e => openMenu(e, { kind: 'pj', project: p })}
      >
        <span className="t">
          <span className="lead" aria-hidden="true">
            <CoordinatorGridIcon size={13} className="pjico-svg" />
          </span>
          <span className="sess-text">{p.name}</span>
        </span>
      </button>
    </div>
  )

  const locationIcon = (kind: LocationKind, isOpenOrActive = false) =>
    kind === 'ssh' ? (
      <ServerIcon size={13} className="loc-ico" />
    ) : kind === 'cloud' ? (
      <CloudIcon size={13} className="loc-ico" />
    ) : isOpenOrActive ? (
      <FolderOpenIcon size={13} className="loc-ico" />
    ) : (
      <FolderIcon size={13} className="loc-ico" />
    )

  const section = (
    key: string,
    label: string,
    body: ReactNode,
    opts?: { extra?: ReactNode; icon?: ReactNode; sub?: boolean },
  ) => {
    const opened = !!q || isOpen(`#${key}`, true)
    return (
      <div className={opts?.sub ? 'sb-sub' : 'sb-sec'} data-section={key}>
        <div className="sb-h">
          <button type="button" aria-expanded={opened} onClick={() => toggle(`#${key}`, true)}>
            <span className="caret" aria-hidden="true">
              <ChevronIcon open={opened} />
            </span>
            {opts?.icon && <span className="sb-h-ico" aria-hidden="true">{opts.icon}</span>}
            <span>{label}</span>
          </button>
          {opts?.extra}
        </div>
        {opened && <div className="sb-body">{body}</div>}
      </div>
    )
  }

  const normCwd = (cwd: string) => cwd.replace(/[\\/]+$/, '') || cwd
  const folderLabelOf = (cwd: string, locationKind: LocationKind) =>
    locationKind === 'cloud'
      ? cwd.replace(/^(?:cloud|remote):(?:\/\/)?/i, '') || cwd
      : (cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd)

  const pins = groups.pinned.map(e => sessRow(e, !!tempRoot && !!e.cwd?.startsWith(tempRoot), true))
  const tempRows = groups.temporary.map(e => sessRow(e, true))
  const matchingProjects = projects.filter(p => !q || `${p.name}${p.cwd}`.toLowerCase().includes(q))
  const matchingArchivedProjects = q ? archivedProjects.filter(p => `${p.name}${p.cwd}`.toLowerCase().includes(q)) : []

  type MergedLocationGroup = FolderGroup & {
    projects: SidebarProject[]
    archivedProjects: Project[]
  }
  const mergedMap = new Map<string, MergedLocationGroup>()
  for (const g of groups.folders) {
    const k = g.sshHost ? g.cwd : normCwd(g.cwd)
    mergedMap.set(k, { ...g, projects: [], archivedProjects: [] })
  }
  const ensureGroupForCwd = (rawCwd: string, createdAt: number): MergedLocationGroup => {
    const key = normCwd(rawCwd)
    const existing = mergedMap.get(key)
    if (existing) return existing
    const locationKind = detectLocationKind(rawCwd)
    const created: MergedLocationGroup = {
      cwd: rawCwd,
      name: folderLabelOf(rawCwd, locationKind),
      locationKind,
      lastChange: Math.max(folders[rawCwd] ?? 0, createdAt),
      count: 0,
      entries: [],
      projects: [],
      archivedProjects: [],
    }
    mergedMap.set(key, created)
    return created
  }
  for (const p of matchingProjects) {
    const g = ensureGroupForCwd(p.cwd, p.created_at)
    g.projects.push(p)
    g.lastChange = Math.max(g.lastChange, p.created_at)
  }
  for (const p of matchingArchivedProjects) {
    const g = ensureGroupForCwd(p.cwd, p.created_at)
    g.archivedProjects.push(p)
  }
  const mergedGroups = [...mergedMap.values()].sort((a, b) => b.lastChange - a.lastChange)

  const projectLocationGroups = mergedGroups.map((g, i) => {
    const hasProjects = g.projects.length > 0 || g.archivedProjects.length > 0
    const opened = !!q || isOpen(g.cwd, i < OPEN_FOLDERS || hasProjects)
    const hasRunning =
      g.entries.some(e => running[e.id]) || g.projects.some(isProjectRunning)
    const isCurrentGroup =
      (!!view && g.entries.some(e => e.id === view)) || (!!projectId && g.projects.some(p => p.id === projectId))
    const name = g.name || g.cwd
    const totalCount = g.projects.length + g.count
    const tip: Tip = {
      t: name,
      rows: [
        ...(g.sshHost
          ? [
              { k: t('tipSshHost'), v: g.sshHost },
              ...(g.remoteCwd ? [{ k: t('tipFolder'), v: g.remoteCwd }] : []),
            ]
          : [{ k: t('tipFolder'), v: tilde(g.cwd) }]),
        { k: t('tipLastModified'), v: when(g.lastChange, lang, t) },
        { k: t('tipSessions'), v: t('tipSessionCount', { n: String(totalCount) }) },
      ],
    }
    return (
      <div className="proj" key={g.cwd} data-location-kind={g.locationKind}>
        <div className="proj-h">
          <button
            type="button"
            className={`proj-t${hasRunning ? ' live-loc' : isCurrentGroup ? ' active-loc' : ''}`}
            aria-expanded={opened}
            data-live={hasRunning ? 'true' : undefined}
            data-active={isCurrentGroup ? 'true' : undefined}
            {...tipAttr(tip)}
            onClick={() => toggle(g.cwd, i < OPEN_FOLDERS || hasProjects)}
          >
            <span className="caret" aria-hidden="true">
              <ChevronIcon open={opened} />
            </span>
            <span
              className={`proj-loc-ico${hasRunning ? ' live' : isCurrentGroup ? ' active' : ''}`}
              aria-hidden="true"
            >
              {locationIcon(g.locationKind, opened || hasRunning || isCurrentGroup)}
            </span>
            <b>{name}</b>
            <span className="cnt">{totalCount}</span>
          </button>
          <button
            type="button"
            className="proj-new"
            aria-label={t('newInFolder', { name })}
            title={t('newInThisFolder')}
            aria-haspopup={g.locationKind === 'local' ? 'menu' : undefined}
            onClick={e => {
              if (g.locationKind === 'local' && g.cwd) {
                e.stopPropagation()
                const r = e.currentTarget.getBoundingClientRect()
                openMenu(e, { kind: 'folder-add', cwd: g.cwd, name }, { x: r.right, y: r.bottom + 4 })
                return
              }
              onNew(
                g.sshHost
                  ? { sshHost: g.sshHost, remoteCwd: g.remoteCwd, temporary: false }
                  : { cwd: g.cwd || undefined, sshHost: undefined, remoteCwd: undefined },
              )
            }}
          >
            +
          </button>
        </div>
        {opened && (
          <div className="proj-entries">
            {g.projects.map(projectRow)}
            {g.archivedProjects.map(archivedRow)}
            {g.entries.map(e => sessRow(e, false))}
          </div>
        )}
      </div>
    )
  })

  const empty = !pins.length && !tempRows.length && !projectLocationGroups.length

  const menuItem = (action: string, ico: string, label: string, key: string, bad = false) => (
    <button type="button" className={`mi${bad ? ' bad' : ''}`} role="menuitem" onClick={() => menuAction(action)}>
      <span className="ico">{ico}</span>
      {label}
      <kbd>{key}</kbd>
    </button>
  )
  const menuBody = () => {
    if (!menu) return null
    if (menu.kind === 'folder-add') {
      return (
        <>
          <button type="button" className="mi" role="menuitem" onClick={() => menuAction('new-chat')}>
            <span className="ico-svg" aria-hidden="true">
              <MessageIcon size={13} />
            </span>
            {t('newChatInFolder')}
            <kbd>N</kbd>
          </button>
          <button type="button" className="mi" role="menuitem" onClick={() => menuAction('new-coord')}>
            <span className="ico-svg" aria-hidden="true">
              <CoordinatorGridIcon size={13} />
            </span>
            {t('newCoordinatorInFolder')}
            <kbd>C</kbd>
          </button>
        </>
      )
    }
    const name = menu.kind === 'pj' ? menu.project.name : menu.entry.title
    if (menu.step === 'confirm') {
      return (
        <>
          <div className="ctxq">{t('deleteConfirm', { name })}</div>
          <div className="btns" style={{ padding: '4px 8px 6px' }}>
            <button type="button" className="btn" onClick={() => menuAction('cancel')}>
              {t('cancel')}
            </button>
            <button type="button" className="btn danger" onClick={() => menuAction('really-delete')}>
              {t('deleteLabel')}
            </button>
          </div>
        </>
      )
    }
    if (menu.kind === 'sess' && menu.step === 'move') {
      const entry = menu.entry
      return (
        <>
          <button type="button" className="mi" onClick={() => menuAction('back')}>
            <span className="ico">‹</span>
            {t('moveToProject')}
          </button>
          <hr />
          {projects.map(p => (
            <button type="button" className="mi" key={p.id} onClick={() => moveTo(entry, p)}>
              <span className="ico">⌗</span>
              <span>{p.name}</span>
            </button>
          ))}
        </>
      )
    }
    if (menu.kind === 'pj') {
      if (menu.project.archived_at) return menuItem('unarchive', '▣', t('unarchive'), 'A')
      return (
        <>
          {menuItem('rename', '✎', t('renameLabel'), 'R')}
          {menuItem('settings', '⚙', t('projectSettings'), 'S')}
          <hr />
          {isProjectRunning(menu.project) && menu.project.coordinator_session_id && menuItem('exit', '⏻', t('exitSession'), 'E')}
          {menuItem('archive', '▣', t('archive'), 'A')}
          {menuItem('delete', '⌫', t('deleteLabel'), 'D', true)}
        </>
      )
    }
    const entry = menu.entry
    return (
      <>
        {menuItem('unread', entry.unread ? '●' : '○', entry.unread ? t('markRead') : t('markUnread'), 'U')}
        {menuItem('pin', '⇡', entry.pinnedAt ? t('unpinSession') : t('pinSession'), 'P')}
        {menuItem('rename', '✎', t('renameLabel'), 'R')}
        {menuItem('config', '⚙', t('sessionConfig'), 'C')}
        {onBranch && !menu.entry.sshHost && menuItem('branch', '⑂', t('branchSession'), 'B')}
        <button
          type="button"
          className="mi"
          role="menuitem"
          disabled={!projects.length}
          onClick={() => menuAction('move')}
        >
          <span className="ico">⌗</span>
          {t('moveToProject')}
          <span className="chev">›</span>
        </button>
        <hr />
        {running[entry.id] && menuItem('exit', '⏻', t('exitSession'), 'E')}
        {entry.archived ? menuItem('unarchive', '▣', t('unarchive'), 'A') : menuItem('archive', '▣', t('archive'), 'A')}
        {menuItem('delete', '⌫', t('deleteLabel'), 'D', true)}
      </>
    )
  }

  const appLabel = isDesktop() ? 'claude desktop' : 'claude web'
  const shortAppLabel = isDesktop() ? 'desktop' : 'web'
  const fullSubtitle = env.version ? `v${env.version} · ${appLabel}` : appLabel
  const compactSubtitle = env.version ? `v${env.version} · ${shortAppLabel}` : appLabel
  const showSearchInput = searchOpen || filter.length > 0
  const effectivePage: SidebarActivePage =
    activePage ?? (projectId ? 'project' : view ? 'session' : 'new')

  const projectsBody = (
    <div className="sb-projects-list">
      {projectLocationGroups.length > 0 ? (
        projectLocationGroups
      ) : (
        <p className="note sb-empty-sub">{t('noSessionsInFolder')}</p>
      )}
    </div>
  )

  return (
    <aside ref={asideRef} className={`sessions sidebar${open ? ' open' : ''}`} id="sessions" aria-label={t('sessionGroup')}>
      <div className="head">
        {brandIcon ? (
          <span className="clawd brand-icon">
            <img src={brandIcon} alt="" onError={onBrandIconError} />
          </span>
        ) : (
          <Clawd />
        )}
        <div className="wordmark">
          <b>{uiName}</b>
          <small title={fullSubtitle}>{compactSubtitle}</small>
        </div>
        <div className="head-acts">
          <button
            type="button"
            className={`head-ico-btn${showSearchInput ? ' on' : ''}`}
            aria-label={t('searchToggle')}
            title={`${t('searchToggle')} (Ctrl+K)`}
            onClick={() => {
              if (showSearchInput && !filter) {
                setSearchOpen(false)
              } else {
                setSearchOpen(true)
                requestAnimationFrame(() => searchRef.current?.focus())
              }
            }}
          >
            <SearchIcon size={14} />
          </button>
          {onCollapseSidebar && (
            <button
              type="button"
              className="head-ico-btn sb-collapse-btn"
              aria-label={t('collapseSidebar')}
              title={t('collapseSidebar')}
              onClick={onCollapseSidebar}
            >
              <PanelLeftIcon size={14} />
            </button>
          )}
        </div>
      </div>

      <div className={`sb-search-wrap${showSearchInput ? ' open' : ''}`}>
        <input
          ref={searchRef}
          className="search"
          placeholder={t('searchSessionsPh')}
          aria-label={t('searchSessions')}
          autoComplete="off"
          value={filter}
          onFocus={() => setSearchOpen(true)}
          onBlur={() => {
            if (!filter) setSearchOpen(false)
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              setFilter('')
              setSearchOpen(false)
              e.currentTarget.blur()
            }
          }}
          onChange={e => setFilter(e.target.value)}
        />
      </div>

      <nav className="snav" aria-label={t('extensions')}>
        <button
          type="button"
          className="snav-item new-chat"
          data-nav="new"
          aria-current={effectivePage === 'new' ? 'page' : undefined}
          onClick={() => onNew()}
        >
          <span className="ico">
            <PlusCircleIcon size={15} />
          </span>
          <span className="snav-label">{t('navNewConversation')}</span>
        </button>
        <button
          type="button"
          className="snav-item"
          data-nav="schedule"
          aria-current={effectivePage === 'schedule' ? 'page' : undefined}
          onClick={() => onSchedule?.()}
        >
          <span className="ico">
            <ClockIcon size={15} />
          </span>
          <span className="snav-label">{t('navSchedule')}</span>
          {typeof scheduleCount === 'number' && scheduleCount > 0 && (
            <span className="snav-badge">{scheduleCount}</span>
          )}
        </button>
        <button
          type="button"
          className="snav-item"
          data-nav="customize"
          aria-current={effectivePage === 'customize' ? 'page' : undefined}
          onClick={() => (onCustomize ? onCustomize() : onDialog('plugins'))}
        >
          <span className="ico">
            <ToolboxIcon size={15} />
          </span>
          <span className="snav-label">{t('navCustomization')}</span>
        </button>
      </nav>

      <div className="history" ref={historyRef} role="navigation" aria-label={t('sessionGroup')}>
        {pins.length > 0 && section('pin', t('sbPinned'), pins)}
        {(projectLocationGroups.length > 0 || !q) &&
          section('pj', t('navProjects'), projectsBody, {
            icon: <BriefcaseIcon size={13} />,
            extra: (
              <button
                type="button"
                className="proj-new"
                aria-label={t('newProject')}
                title={t('newProject')}
                onClick={() => onNewProject()}
              >
                +
              </button>
            ),
          })}
        {(tempRows.length > 0 || !q) &&
          section(
            'temp',
            t('navRecentConversations'),
            tempRows.length > 0 ? tempRows : <p className="note sb-empty-sub">{t('noSessionsInFolder')}</p>,
            {
              icon: <MessageIcon size={13} />,
              extra: (
                <button
                  type="button"
                  className="proj-new"
                  aria-label={t('newTempChat')}
                  title={t('newTempChat')}
                  onClick={() => onNew({ temporary: true })}
                >
                  +
                </button>
              ),
            },
          )}
        {empty && q && <p className="note">{t('noMatchingSessions')}</p>}
        {historyMore && !q && (
          <button type="button" className="more" onClick={onMore}>
            {t('loadMore')}
          </button>
        )}
      </div>

      <div className="foot">
        <div className="foot-main">{account}</div>
        <button
          type="button"
          className="foot-settings"
          aria-label={t('settings')}
          title={t('settings')}
          onClick={() => onDialog('settings')}
        >
          <GearIcon size={15} />
        </button>
      </div>
      {tip &&
        createPortal(
          <div
            ref={tipRef}
            className="stip sbtip"
            role="tooltip"
            onMouseEnter={() => clearTimeout(tipTimer.current)}
            onMouseLeave={() => hideTip()}
          >
            <b>{tip.t}</b>
            {[
              ...tip.rows,
              ...(tip.sid && peerAddress[tip.sid] ? [{ k: t('peerAddressLabel'), v: peerAddress[tip.sid]!, mono: true }] : []),
            ].map(r => (
              <span key={r.k}>
                <em>{r.k}</em>{' '}
                {/* A long folder wraps after a slash rather than mid-name. */}
                <i className={r.mono ? 'mono' : undefined}>
                  {r.v.split('/').map((part, i) => (
                    <Fragment key={i}>
                      {i > 0 && (
                        <>
                          /<wbr />
                        </>
                      )}
                      {part}
                    </Fragment>
                  ))}
                </i>
              </span>
            ))}
          </div>,
          document.body,
        )}
      {menu &&
        createPortal(
          <div ref={menuRef} className="pop ctxmenu" role="menu">
            {menuBody()}
          </div>,
          document.body,
        )}
      {flashText &&
        createPortal(
          <div className="flash" role="status" aria-live="polite">
            {flashText}
          </div>,
          document.body,
        )}
    </aside>
  )
}
