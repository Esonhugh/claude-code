import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, listWorkspaceTree, type FileTreeScope, type ProjectTree } from '../api'
import { ancestorDirs, joinWorkspacePath, workspaceRelativePath } from '../files'
import type { ChatState } from '../protocol'
import { FileIcon, FolderIcon } from './FileIcon'
import type { T } from './ui'

export const WORKSPACE_CACHE_TTL_MS = 5_000
export const WORKSPACE_POLL_INTERVAL_MS = 10_000
export const WORKSPACE_REVALIDATE_THROTTLE_MS = 1_000

export type WorkspaceCacheStamp = {
  at: number
  revision: number
}

export function isWorkspaceCacheFresh(
  stamp: WorkspaceCacheStamp | undefined,
  revision: number,
  now = Date.now(),
  ttlMs = WORKSPACE_CACHE_TTL_MS,
): boolean {
  if (!stamp || stamp.revision !== revision) return false
  return now - stamp.at < ttlMs
}

export function sameProjectTree(a: ProjectTree | undefined, b: ProjectTree): boolean {
  if (!a || a.truncated !== b.truncated || a.entries.length !== b.entries.length) return false
  for (let i = 0; i < a.entries.length; i++) {
    if (a.entries[i]!.name !== b.entries[i]!.name || a.entries[i]!.type !== b.entries[i]!.type) return false
  }
  return true
}

export function pruneStaleWorkspaceCache(
  cache: Map<string, ProjectTree>,
  stamps: Map<string, WorkspaceCacheStamp> | undefined,
  dir: string,
  next: ProjectTree,
): void {
  const prefix = dir ? `${dir}/` : ''
  const liveDirs = new Set(
    next.entries.filter(e => e.type === 'directory').map(e => `${prefix}${e.name}`),
  )
  for (const key of [...cache.keys()]) {
    if (!key || (dir && !key.startsWith(prefix))) continue
    const rel = dir ? key.slice(prefix.length) : key
    const top = rel.split('/')[0]!
    if (!liveDirs.has(`${prefix}${top}`)) {
      cache.delete(key)
      stamps?.delete(key)
    }
  }
}

/** Changes whenever tool results arrive, a turn starts or finishes, items rewind, or background tasks report. */
export function workspaceActivityKey(chat?: Pick<ChatState, 'busy' | 'items' | 'taskNotes'>): string {
  if (!chat) return ''
  let toolResults = 0
  for (const item of chat.items) {
    if (item.kind === 'assistant') {
      for (const block of item.blocks) {
        if (block.kind === 'tool' && block.result !== undefined) toolResults++
      }
    }
  }
  const lastId = chat.items.at(-1)?.id ?? ''
  return `${chat.busy ? 1 : 0}:${chat.items.length}:${lastId}:${toolResults}:${chat.taskNotes?.length ?? 0}`
}

type TreeProps = {
  scope: FileTreeScope
  cache: Map<string, ProjectTree>
  stamps?: Map<string, WorkspaceCacheStamp>
  revision?: number
  t: T
  cwd?: string
  onOpenFile?: (path: string) => void
  revealRel?: string
  revealSeq?: number
  expandSet?: ReadonlySet<string>
}

function WorkspaceFileRow({
  name,
  relPath,
  target,
  revealed,
  revealSeq,
  onOpenFile,
}: {
  name: string
  relPath: string
  target?: string
  revealed: boolean
  revealSeq?: number
  onOpenFile?: (path: string) => void
}) {
  const rowRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!revealed) return
    rowRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }, [revealed, revealSeq])
  if (onOpenFile && target) {
    return (
      <li className="workspace-file">
        <button
          ref={rowRef as React.RefObject<HTMLButtonElement>}
          type="button"
          className={revealed ? 'workspace-file-btn revealed' : 'workspace-file-btn'}
          data-revealed={revealed ? 'true' : undefined}
          title={relPath}
          onClick={() => onOpenFile(target)}
        >
          <FileIcon name={name} />
          <bdi>{name}</bdi>
        </button>
      </li>
    )
  }
  return (
    <li
      ref={rowRef as React.RefObject<HTMLLIElement>}
      className={revealed ? 'workspace-file revealed' : 'workspace-file'}
      data-revealed={revealed ? 'true' : undefined}
    >
      <FileIcon name={name} />
      <bdi>{name}</bdi>
    </li>
  )
}

export function Branch({
  scope: { kind, id },
  cache,
  stamps,
  revision,
  t,
  cwd,
  onOpenFile,
  revealRel,
  revealSeq,
  expandSet,
  dir,
}: TreeProps & { dir: string }) {
  const [page, setPage] = useState(() => cache.get(dir))
  const [error, setError] = useState<'workspaceFilesUnavailable' | 'workspaceFilesError'>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const rev = revision ?? 0
    const fresh = stamps ? isWorkspaceCacheFresh(stamps.get(dir), rev) : cache.has(dir)
    if (fresh && cache.has(dir)) {
      const hit = cache.get(dir)!
      setPage(prev => (sameProjectTree(prev, hit) ? prev : hit))
      return
    }
    const abort = new AbortController()
    setError(undefined)
    void listWorkspaceTree({ kind, id }, dir, abort.signal).then(result => {
      if (abort.signal.aborted) return
      pruneStaleWorkspaceCache(cache, stamps, dir, result)
      cache.set(dir, result)
      stamps?.set(dir, { at: Date.now(), revision: rev })
      setError(undefined)
      setPage(prev => (sameProjectTree(prev, result) ? prev : result))
    }, (err: unknown) => {
      if (!abort.signal.aborted) {
        cache.delete(dir)
        stamps?.delete(dir)
        setPage(undefined)
        setError(err instanceof ApiError && err.status >= 400 && err.status < 500 && ![408, 429].includes(err.status) ? 'workspaceFilesUnavailable' : 'workspaceFilesError')
      }
    })
    return () => abort.abort()
  }, [kind, id, cache, stamps, dir, revision, attempt])

  if (error) return (
    <div className="workspace-files-note" role="status">
      {t(error)}{' '}
      {error === 'workspaceFilesError' && (
        <button className="footbtn" type="button" onClick={() => { setError(undefined); setAttempt(n => n + 1) }}>{t('retry')}</button>
      )}
    </div>
  )
  if (!page) return <p className="workspace-files-note" role="status">{t('loading')}</p>
  return (
    <>
      {page.entries.length > 0 && (
        <ul>
          {page.entries.map(entry => {
            const relPath = dir ? `${dir}/${entry.name}` : entry.name
            if (entry.type === 'directory') {
              return (
                <Directory
                  key={entry.name}
                  scope={{ kind, id }}
                  cache={cache}
                  stamps={stamps}
                  revision={revision}
                  t={t}
                  cwd={cwd}
                  onOpenFile={onOpenFile}
                  revealRel={revealRel}
                  revealSeq={revealSeq}
                  expandSet={expandSet}
                  dir={relPath}
                  name={entry.name}
                />
              )
            }
            const target = cwd ? joinWorkspacePath(relPath, cwd) : undefined
            const revealed = Boolean(revealRel && relPath === revealRel)
            return (
              <WorkspaceFileRow
                key={entry.name}
                name={entry.name}
                relPath={relPath}
                target={target}
                revealed={revealed}
                revealSeq={revealSeq}
                onOpenFile={onOpenFile}
              />
            )
          })}
        </ul>
      )}
      {page.truncated
        ? <p className="workspace-files-note">{t('workspaceFilesTruncated')}</p>
        : !page.entries.length && <p className="workspace-files-note">{t('workspaceFilesEmpty')}</p>}
    </>
  )
}

function Directory({ name, dir, ...tree }: TreeProps & { name: string; dir: string }) {
  const shouldExpand = Boolean(tree.revealSeq && tree.expandSet?.has(dir))
  const [open, setOpen] = useState(shouldExpand)
  const lastRevealRef = useRef<number | undefined>(tree.revealSeq)
  useEffect(() => {
    if (tree.revealSeq && tree.revealSeq !== lastRevealRef.current && tree.expandSet?.has(dir)) {
      setOpen(true)
    }
    lastRevealRef.current = tree.revealSeq
  }, [tree.revealSeq, tree.expandSet, dir])
  return (
    <li>
      <button type="button" className="workspace-directory" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="workspace-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <FolderIcon name={name} open={open} />
        <bdi>{name}</bdi>
      </button>
      {open && <Branch {...tree} dir={dir} />}
    </li>
  )
}

/** Remount on scope or session lifecycle changes, discarding names and pending requests. */
export function WorkspaceFiles({
  scope,
  active,
  sessionMode,
  activityKey,
  cwd,
  onOpenFile,
  revealPath,
  revealSeq,
  t,
}: {
  scope?: FileTreeScope
  active: boolean
  sessionMode?: string
  activityKey?: string
  cwd?: string
  onOpenFile?: (path: string) => void
  /** Absolute or workspace-relative file path to expand, highlight, and scroll into view. */
  revealPath?: string
  revealSeq?: number
  t: T
}) {
  if (!scope) return null
  const lifecycle = scope.kind === 'session' ? `:${sessionMode ?? ''}` : ''
  return (
    <ScopedFiles
      key={`${scope.kind}:${scope.id}${lifecycle}`}
      scope={scope}
      active={active}
      activityKey={activityKey}
      cwd={cwd}
      onOpenFile={onOpenFile}
      revealPath={revealPath}
      revealSeq={revealSeq}
      t={t}
    />
  )
}

function ScopedFiles({
  scope,
  active,
  activityKey,
  cwd,
  onOpenFile,
  revealPath,
  revealSeq,
  t,
}: {
  scope: FileTreeScope
  active: boolean
  activityKey?: string
  cwd?: string
  onOpenFile?: (path: string) => void
  revealPath?: string
  revealSeq?: number
  t: T
}) {
  const [cache] = useState(() => new Map<string, ProjectTree>())
  const [stamps] = useState(() => new Map<string, WorkspaceCacheStamp>())
  const [revision, setRevision] = useState(0)
  const lastBumpRef = useRef(0)
  const wasActiveRef = useRef(active)
  const prevActivityRef = useRef(activityKey)
  const dirtyWhileInactiveRef = useRef(false)

  const revealRel = useMemo(
    () => (revealPath ? workspaceRelativePath(revealPath, cwd) : undefined),
    [revealPath, cwd],
  )
  const expandSet = useMemo(
    () => (revealRel ? new Set(ancestorDirs(revealRel)) : undefined),
    [revealRel],
  )

  useEffect(() => {
    const becameActive = !wasActiveRef.current && active
    wasActiveRef.current = active
    if (!becameActive || cache.size === 0) return
    if (dirtyWhileInactiveRef.current || !isWorkspaceCacheFresh(stamps.get(''), revision)) {
      dirtyWhileInactiveRef.current = false
      lastBumpRef.current = Date.now()
      setRevision(r => r + 1)
    }
  }, [active, cache, stamps, revision])

  useEffect(() => {
    if (prevActivityRef.current === activityKey) return
    const prev = prevActivityRef.current
    prevActivityRef.current = activityKey
    if (prev === undefined) return
    if (!active) {
      dirtyWhileInactiveRef.current = true
      return
    }
    const finishedTurn = prev.startsWith('1:') && Boolean(activityKey?.startsWith('0:'))
    const timer = setTimeout(
      () => {
        lastBumpRef.current = Date.now()
        dirtyWhileInactiveRef.current = false
        setRevision(r => r + 1)
      },
      finishedTurn ? 0 : 250,
    )
    return () => clearTimeout(timer)
  }, [activityKey, active])

  useEffect(() => {
    if (!active || typeof window === 'undefined') return
    const onFocusOrVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (cache.size === 0) return
      const now = Date.now()
      if (now - lastBumpRef.current < WORKSPACE_REVALIDATE_THROTTLE_MS) return
      lastBumpRef.current = now
      setRevision(r => r + 1)
    }
    window.addEventListener?.('focus', onFocusOrVisible)
    if (typeof document !== 'undefined') {
      document.addEventListener?.('visibilitychange', onFocusOrVisible)
    }
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (cache.size === 0) return
      lastBumpRef.current = Date.now()
      setRevision(r => r + 1)
    }, WORKSPACE_POLL_INTERVAL_MS)
    return () => {
      window.removeEventListener?.('focus', onFocusOrVisible)
      if (typeof document !== 'undefined') {
        document.removeEventListener?.('visibilitychange', onFocusOrVisible)
      }
      clearInterval(interval)
    }
  }, [active, cache])

  if (!active) return null
  return (
    <div className="workspace-files">
      <div className="workspace-files-head">
        {scope.kind === 'session' && <p className="workspace-files-note">{t('workspaceTreeStartupCwd')}</p>}
        <button
          type="button"
          className="footbtn workspace-refresh-btn"
          aria-label={t('reload')}
          title={t('reload')}
          onClick={() => {
            lastBumpRef.current = Date.now()
            dirtyWhileInactiveRef.current = false
            setRevision(r => r + 1)
          }}
        >
          ↻
        </button>
      </div>
      <Branch
        scope={scope}
        cache={cache}
        stamps={stamps}
        revision={revision}
        t={t}
        cwd={cwd}
        onOpenFile={onOpenFile}
        revealRel={revealRel}
        revealSeq={revealSeq}
        expandSet={expandSet}
        dir=""
      />
    </div>
  )
}
