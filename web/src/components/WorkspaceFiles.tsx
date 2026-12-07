import { useEffect, useState } from 'react'
import { ApiError, listWorkspaceTree, type FileTreeScope, type ProjectTree } from '../api'
import { FileIcon, FolderIcon } from './FileIcon'
import type { T } from './ui'

type TreeProps = {
  scope: FileTreeScope
  cache: Map<string, ProjectTree>
  t: T
  cwd?: string
  onOpenFile?: (path: string) => void
}

export function Branch({ scope: { kind, id }, cache, t, cwd, onOpenFile, dir }: TreeProps & { dir: string }) {
  const [page, setPage] = useState(() => cache.get(dir))
  const [error, setError] = useState<'workspaceFilesUnavailable' | 'workspaceFilesError'>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (cache.has(dir)) return
    const abort = new AbortController()
    void listWorkspaceTree({ kind, id }, dir, abort.signal).then(result => {
      if (abort.signal.aborted) return
      cache.set(dir, result)
      setPage(result)
    }, (err: unknown) => {
      if (!abort.signal.aborted) {
        setError(err instanceof ApiError && err.status >= 400 && err.status < 500 && ![408, 429].includes(err.status) ? 'workspaceFilesUnavailable' : 'workspaceFilesError')
      }
    })
    return () => abort.abort()
  }, [kind, id, cache, dir, attempt])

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
              return <Directory key={entry.name} scope={{ kind, id }} cache={cache} t={t} cwd={cwd} onOpenFile={onOpenFile} dir={relPath} name={entry.name} />
            }
            if (onOpenFile && cwd) {
              const target = `${cwd.replace(/[\\/]+$/, '')}/${relPath}`
              return (
                <li className="workspace-file" key={entry.name}>
                  <button type="button" className="workspace-file-btn" title={relPath} onClick={() => onOpenFile(target)}>
                    <FileIcon name={entry.name} />
                    <bdi>{entry.name}</bdi>
                  </button>
                </li>
              )
            }
            return (
              <li className="workspace-file" key={entry.name}>
                <FileIcon name={entry.name} />
                <bdi>{entry.name}</bdi>
              </li>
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
  const [open, setOpen] = useState(false)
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
  cwd,
  onOpenFile,
  t,
}: {
  scope?: FileTreeScope
  active: boolean
  sessionMode?: string
  cwd?: string
  onOpenFile?: (path: string) => void
  t: T
}) {
  if (!scope) return null
  const lifecycle = scope.kind === 'session' ? `:${sessionMode ?? ''}` : ''
  return <ScopedFiles key={`${scope.kind}:${scope.id}${lifecycle}`} scope={scope} active={active} cwd={cwd} onOpenFile={onOpenFile} t={t} />
}

function ScopedFiles({
  scope,
  active,
  cwd,
  onOpenFile,
  t,
}: {
  scope: FileTreeScope
  active: boolean
  cwd?: string
  onOpenFile?: (path: string) => void
  t: T
}) {
  const [cache] = useState(() => new Map<string, ProjectTree>())
  if (!active) return null
  return (
    <div className="workspace-files">
      {scope.kind === 'session' && <p className="workspace-files-note">{t('workspaceTreeStartupCwd')}</p>}
      <Branch scope={scope} cache={cache} t={t} cwd={cwd} onOpenFile={onOpenFile} dir="" />
    </div>
  )
}
