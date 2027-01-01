import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type Daybreak, listFolderFiles, listSSHHosts, loadSnippet, type SSHHostOption } from '../api'
import type { SlashCommand } from '../commands'
import { ext } from '../extApi'
import { tilde } from '../files'
import type { ModelOption, SessionEnv } from '../protocol'
import type { HistoryEntry, StartOptions } from '../store'
import { InputBox, ModeItems, ModelMenu, modelButtonLabel } from './Composer'
import { FolderIcon, MessageIcon } from './Icons'
import { modelOption } from './Message'
import { configSummary, ProfilesDialog, useProfiles } from './SessionConfig'
import { canPickDirectory, Clawd, FootMenu, modeOf, nextMode, pickDirectory, type T } from './ui'

function greeting(t: T): string {
  const hr = new Date().getHours()
  return t(
    hr < 5
      ? 'greetLate'
      : hr < 11
        ? 'greetMorning'
        : hr < 13
          ? 'greetNoon'
          : hr < 18
            ? 'greetAfternoon'
            : 'greetEvening',
  )
}

const folderName = (dir: string) => dir.split(/[\\/]/).filter(Boolean).at(-1) ?? dir

export function isValidSSHTarget(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 256 || trimmed.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(trimmed)) return false
  if (/^ssh:\/\//i.test(trimmed)) {
    return /^ssh:\/\/([A-Za-z0-9._-]+@)?(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(:\d{1,5})?$/.test(trimmed)
  }
  return /^([A-Za-z0-9._-]+@)?(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)$/.test(trimmed)
}

export function formatSSHHostDetail(host: SSHHostOption): string {
  const target = [
    host.user ? `${host.user}@${host.hostName ?? host.sshHost}` : host.hostName,
    host.port ? `:${host.port}` : '',
  ]
    .filter(Boolean)
    .join('')
  const parts: string[] = []
  if (target && target !== host.name) parts.push(target)
  if (host.startDirectory) parts.push(host.startDirectory)
  return parts.join(' · ')
}

export function filterSSHHosts(hosts: SSHHostOption[], query: string): SSHHostOption[] {
  const q = query.trim().toLowerCase()
  if (!q) return hosts
  return hosts.filter(h =>
    [h.id, h.name, h.sshHost, h.hostName ?? '', h.user ?? '', h.startDirectory ?? ''].some(field =>
      field.toLowerCase().includes(q),
    ),
  )
}

export function localFoldersForStart(
  workspace: string | undefined,
  history: HistoryEntry[],
  tempRoot?: string,
): string[] {
  const isTemp = (dir?: string) => !!tempRoot && !!dir?.startsWith(tempRoot)
  return [
    ...new Set(
      [workspace, ...history.filter(h => !h.sshHost).map(h => h.cwd)].filter(
        (d): d is string => !!d && !isTemp(d),
      ),
    ),
  ]
}

export function recentSessionsForStart(
  history: HistoryEntry[],
  options: StartOptions,
  cwd: string | undefined,
  tempRoot?: string,
): HistoryEntry[] {
  if (options.sshHost) {
    const remoteDir = options.remoteCwd?.trim()
    return history
      .filter(h => h.sshHost === options.sshHost && (!remoteDir || (h.cwd ?? '') === remoteDir))
      .slice(0, 3)
  }
  const isTemp = (dir?: string) => !!tempRoot && !!dir?.startsWith(tempRoot)
  return history
    .filter(h => !h.sshHost && (options.temporary ? isTemp(h.cwd) : (h.cwd ?? '') === (cwd ?? '')))
    .slice(0, 3)
}

function ComputerIcon() {
  return (
    <svg className="env-ico" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="8.5" rx="1.5" stroke="currentColor" strokeWidth="1.35" />
      <path d="M5.5 13.5h5M8 11v2.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}

function SSHHostIcon() {
  return (
    <svg className="env-ico" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
      <rect x="1.75" y="2.5" width="12.5" height="11" rx="1.8" stroke="currentColor" strokeWidth="1.35" />
      <path
        d="M4.5 6.2L6.9 8L4.5 9.8M8.1 9.8h3.2"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg className="env-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="4.3" stroke="currentColor" strokeWidth="1.35" />
      <path d="M10.3 10.3L13.5 13.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}

function SSHHostFlyout({
  t,
  hosts,
  selectedHost,
  supported,
  unsupportedReason,
  onSelect,
}: {
  t: T
  hosts: SSHHostOption[]
  selectedHost?: string
  supported: boolean
  unsupportedReason?: string
  onSelect: (sshHost: string, startDirectory?: string) => void
}) {
  const [hostQuery, setHostQuery] = useState('')
  const [customOpen, setCustomOpen] = useState(false)
  const [customValue, setCustomValue] = useState('')
  const [customError, setCustomError] = useState(false)
  const flyoutRef = useRef<HTMLDivElement>(null)
  const [flyoutStyle, setFlyoutStyle] = useState<CSSProperties>()
  const filtered = filterSSHHosts(hosts, hostQuery)

  useLayoutEffect(() => {
    const el = flyoutRef.current
    if (!el || typeof window === 'undefined' || window.innerWidth <= 640) {
      setFlyoutStyle(undefined)
      return
    }
    const r = el.getBoundingClientRect()
    const next: CSSProperties = {}
    if (r.right > window.innerWidth - 8) {
      next.left = 'auto'
      next.right = 'calc(100% + 6px)'
    }
    if (r.bottom > window.innerHeight - 8) {
      const shift = Math.min(r.top - 8, r.bottom - (window.innerHeight - 8))
      if (shift > 0) next.top = `${-4 - shift}px`
    }
    setFlyoutStyle(Object.keys(next).length ? next : undefined)
  }, [filtered.length, customOpen])

  const submitCustom = (raw: string) => {
    const trimmed = raw.trim()
    if (!isValidSSHTarget(trimmed)) {
      setCustomError(true)
      return false
    }
    setCustomError(false)
    const match = hosts.find(h => h.id === trimmed || h.sshHost === trimmed || h.name === trimmed)
    onSelect(match ? match.id : trimmed, match?.startDirectory)
    return true
  }

  return (
    <div className="pop wl-ssh-flyout" ref={flyoutRef} style={flyoutStyle} role="menu" aria-label={t('envSshHost')}>
      <div className="wl-ssh-search">
        <SearchIcon />
        <input
          placeholder={t('envSearchHosts')}
          aria-label={t('envSearchHosts')}
          autoComplete="off"
          autoFocus
          value={hostQuery}
          onChange={e => setHostQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter') return
            const q = hostQuery.trim().toLowerCase()
            if (!q) return
            const exact = filtered.find(
              h => h.id.toLowerCase() === q || h.name.toLowerCase() === q || h.sshHost.toLowerCase() === q,
            )
            if (exact) {
              onSelect(exact.id, exact.startDirectory)
              return
            }
            if (filtered.length === 1) {
              onSelect(filtered[0]!.id, filtered[0]!.startDirectory)
              return
            }
            submitCustom(hostQuery)
          }}
        />
      </div>
      {!supported && unsupportedReason && <div className="wl-ssh-warn">{unsupportedReason}</div>}
      <div className="wl-ssh-sec">{t('envSshConfigSection')}</div>
      <div className="wl-ssh-list">
        {filtered.length > 0 ? (
          filtered.map(host => {
            const detail = formatSSHHostDetail(host)
            const checked =
              selectedHost === host.id || selectedHost === host.sshHost || selectedHost === host.name
            return (
              <button
                type="button"
                role="menuitemradio"
                key={host.id}
                aria-checked={checked}
                className="wl-env-item"
                onClick={() => onSelect(host.id, host.startDirectory)}
              >
                <SSHHostIcon />
                <span className="wl-env-lbl">
                  <span>{host.name}</span>
                  {detail && <small>{detail}</small>}
                </span>
                <span className="wl-env-mark" aria-hidden="true">
                  {checked ? '✓' : ''}
                </span>
              </button>
            )
          })
        ) : (
          <div className="wl-ssh-empty">{t('envNoSshHosts')}</div>
        )}
      </div>
      <div className="wl-ssh-foot">
        {customOpen ? (
          <>
            <input
              className="wl-ssh-custom-in"
              placeholder={t('envCustomHostPh')}
              aria-label={t('envConnectSshHost')}
              aria-invalid={customError || undefined}
              autoComplete="off"
              autoFocus
              value={customValue}
              onChange={e => {
                setCustomValue(e.target.value)
                if (customError) setCustomError(false)
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submitCustom(customValue)
                } else if (e.key === 'Escape') {
                  e.stopPropagation()
                  setCustomOpen(false)
                  setCustomError(false)
                }
              }}
            />
            {customError && <div className="wl-ssh-warn">{t('envCustomHostPh')}</div>}
          </>
        ) : (
          <button
            type="button"
            className="wl-env-item wl-ssh-connect"
            onClick={() => {
              if (hostQuery.trim() && submitCustom(hostQuery)) return
              setCustomValue(hostQuery.trim())
              setCustomError(false)
              setCustomOpen(true)
            }}
          >
            <span className="mono">+</span>
            <span className="wl-env-lbl">{t('envConnectSshHost')}</span>
          </button>
        )}
      </div>
    </div>
  )
}

const snippetCache = new Map<string, string>()

/** The recent cards' snippets (first assistant text), fetched once per session id. */
function useSnippets(ids: string[]): Record<string, string> {
  const [, setVersion] = useState(0)
  const key = ids.join(',')
  useEffect(() => {
    let live = true
    for (const id of key ? key.split(',') : []) {
      if (snippetCache.has(id)) continue
      snippetCache.set(id, '')
      loadSnippet(id).then(
        text => {
          snippetCache.set(id, text)
          if (live) setVersion(v => v + 1)
        },
        () => {},
      )
    }
    return () => {
      live = false
    }
  }, [key])
  return Object.fromEntries(ids.map(id => [id, snippetCache.get(id) ?? '']))
}

/** Enabled skills from the server, so `/` lists them before (or without) a session's own list. */
export function useEnabledSkills(load = true): { name: string; description: string }[] {
  const [skills, setSkills] = useState<{ name: string; description: string }[]>([])
  useEffect(() => {
    if (!load) return
    ext.skills().then(
      list => setSkills(list.filter(x => x.on).map(x => ({ name: x.name, description: x.description }))),
      () => {},
    )
  }, [load])
  return skills
}

/** The cached commands plus any enabled skill they lack. */
export function mergeSkills(commands: SlashCommand[], skills: { name: string; description: string }[]): SlashCommand[] {
  const known = new Set(commands.map(c => c.name))
  return [
    ...commands,
    ...skills.filter(x => !known.has(x.name)).map(x => ({ name: x.name, description: x.description, argumentHint: '' })),
  ]
}

function EnvironmentMenuBody({
  t,
  options,
  setOptions,
  hosts,
  supported,
  unsupportedReason,
  onReload,
  close,
}: {
  t: T
  options: StartOptions
  setOptions: (patch: Partial<StartOptions>) => void
  hosts: SSHHostOption[]
  supported: boolean
  unsupportedReason?: string
  onReload: () => void
  close: () => void
}) {
  const [flyoutOpen, setFlyoutOpen] = useState(() => Boolean(options.sshHost))
  useEffect(() => {
    onReload()
  }, [onReload])

  return (
    <>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={!options.sshHost}
        className="wl-env-item"
        onMouseEnter={() => {
          if (!options.sshHost) setFlyoutOpen(false)
        }}
        onClick={() => {
          setOptions({ sshHost: undefined, remoteCwd: undefined })
          close()
        }}
      >
        <ComputerIcon />
        <span className="wl-env-lbl">
          <span>{t('envThisComputer')}</span>
          <small>{t('envThisComputerHint')}</small>
        </span>
        <span className="wl-env-mark" aria-hidden="true">
          {!options.sshHost ? '✓' : ''}
        </span>
      </button>
      <hr />
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={flyoutOpen}
        className="wl-env-item"
        onMouseEnter={() => setFlyoutOpen(true)}
        onClick={() => setFlyoutOpen(true)}
      >
        <SSHHostIcon />
        <span className="wl-env-lbl">
          <span>{t('envSshHost')}</span>
        </span>
        <span className="wl-env-mark wl-env-chev" aria-hidden="true">
          ›
        </span>
      </button>
      {flyoutOpen && (
        <SSHHostFlyout
          t={t}
          hosts={hosts}
          selectedHost={options.sshHost}
          supported={supported}
          unsupportedReason={unsupportedReason}
          onSelect={(sshHost, startDirectory) => {
            setOptions({
              sshHost,
              remoteCwd: startDirectory,
              temporary: false,
            })
            close()
          }}
        />
      )}
    </>
  )
}

/** The new-session page: greeting, big input, environment / folder / mode / model, recent sessions. */
export function StartPage({
  t,
  env,
  local = true,
  options,
  setOptions,
  workspace,
  history,
  tempRoot,
  models,
  defaultModel,
  commands,
  daybreak,
  draft,
  setDraft,
  files,
  setFiles,
  error,
  trustDir,
  onTrust,
  onCancelTrust,
  onStart,
  onOpen,
  onViewAll,
  menuButton,
  gate,
  signedOut,
}: {
  t: T
  env: SessionEnv
  /** Whether the session runs on the local machine (enables `~/.ssh/config` SSH Host picker). */
  local?: boolean
  options: StartOptions
  setOptions: (patch: Partial<StartOptions>) => void
  workspace?: string
  history: HistoryEntry[]
  tempRoot?: string
  models: ModelOption[]
  /** The model a session started without a pick runs (the saved model setting, else the default). */
  defaultModel?: string
  /** The last session's `/` commands; the start page has no session to ask. */
  commands: SlashCommand[]
  daybreak?: { value: string; onChange: (value: Daybreak) => void }
  draft: string
  setDraft: (v: string) => void
  files: File[]
  setFiles: (f: File[]) => void
  error?: string
  /** A folder waiting for the trust confirmation before the session starts. */
  trustDir?: string
  onTrust: () => void
  onCancelTrust: () => void
  onStart: () => void
  onOpen: (entry: HistoryEntry) => void
  onViewAll: () => void
  menuButton: ReactNode
  /** The sign-in gate, shown above the input while signed out. */
  gate?: ReactNode
  signedOut?: boolean
}) {
  const [query, setQuery] = useState('')
  const [remoteDirQuery, setRemoteDirQuery] = useState('')
  const [sshHosts, setSshHosts] = useState<SSHHostOption[]>([])
  const [sshSupported, setSshSupported] = useState(true)
  const [sshUnsupportedReason, setSshUnsupportedReason] = useState<string | undefined>()
  const folderInput = useRef<HTMLInputElement>(null)

  const reloadSSHHosts = useCallback(() => {
    if (!local || typeof fetch !== 'function') return
    listSSHHosts().then(
      res => {
        setSshHosts(res.hosts)
        setSshSupported(res.supported)
        setSshUnsupportedReason(res.unsupported_reason)
      },
      () => {},
    )
  }, [local])

  useEffect(() => {
    reloadSSHHosts()
  }, [reloadSSHHosts])

  const openTyped = (close: () => void) => {
    const path = query.trim()
    if (!/^(\/|[A-Za-z]:[\\/])/.test(path)) return false
    setOptions({ cwd: path, temporary: false })
    setQuery('')
    close()
    return true
  }
  const dirs = localFoldersForStart(workspace, history, tempRoot)
  const cwd = options.cwd ?? workspace
  const shown = dirs.filter(d => !query || d.toLowerCase().includes(query.toLowerCase())).slice(0, 12)
  const recent = recentSessionsForStart(history, options, cwd, tempRoot)
  const selectedSSHHost = options.sshHost
    ? sshHosts.find(h => h.id === options.sshHost || h.sshHost === options.sshHost || h.name === options.sshHost)
    : undefined
  const activeRemoteDir = options.remoteCwd?.trim() || selectedSSHHost?.startDirectory || '~'
  const recentRemoteDirs = options.sshHost
    ? [...new Set(history.filter(h => h.sshHost === options.sshHost && h.cwd && h.cwd !== '~').map(h => h.cwd!))].slice(0, 8)
    : []
  const name = env.account?.email?.split('@')[0]
  const snippets = useSnippets(recent.map(h => h.id))
  const greet = greeting(t)
  const skills = useEnabledSkills()
  const palette = mergeSkills(commands, skills)
  const listFiles = useCallback((q: string) => (cwd ? listFolderFiles(cwd, q) : Promise.resolve([])), [cwd])
  const { profiles, reload: reloadProfiles } = useProfiles()
  const [managingProfiles, setManagingProfiles] = useState(false)
  const profile = profiles?.find(p => p.id === options.profileId)
  // A deleted profile is no longer picked.
  useEffect(() => {
    if (profiles && options.profileId && !profile) setOptions({ profileId: undefined })
  }, [profiles, options.profileId, profile])
  return (
    <section className="welcome" aria-label={t('newSession').replace(/^\+\s*/, '')}>
      <div className="wl-dots" aria-hidden="true" />
      {menuButton}
      <div className="wl-col">
        <div className="wl-hi">
          <Clawd />
          <span>{name ? t('greetName', { greet, name }) : greet}</span>
        </div>
        {gate}
        {trustDir && (
          <div className="gate" role="alertdialog" aria-label={t('trustTitle')}>
            <b>{t('trustTitle')}</b>
            <span className="note">{t('trustNote', { dir: tilde(trustDir) })}</span>
            <div className="gopts">
              <button className="btn primary" type="button" onClick={onTrust}>
                {t('trustAccept')}
              </button>
              <button className="btn" type="button" onClick={onCancelTrust}>
                {t('cancel')}
              </button>
            </div>
          </div>
        )}
        <div className="wl-composer-card">
          <InputBox
            t={t}
            start
            busy={false}
            signedOut={signedOut}
            draft={draft}
            setDraft={setDraft}
            onSend={onStart}
            onStop={() => {}}
            files={files}
            setFiles={setFiles}
            commands={palette}
            skills={skills.map(x => x.name)}
            listFiles={options.temporary || options.sshHost ? undefined : listFiles}
            onShiftTab={() => {
              const auto = (modelOption(options.model ?? 'default', models) ?? models.find(m => m.value === 'default'))?.supportsAutoMode !== false
              setOptions({ mode: nextMode(options.mode, env.planMode, auto) })
            }}
            history={options.temporary || options.sshHost || !cwd ? undefined : { cwd }}
          />
          <div className="wl-bar">
          <span className="wl-bar-left">
            {local && (
              <FootMenu
                menuClass="pop wl-pick wl-env-pick"
                fixed
                label={options.sshHost ? t('envSshHost') : t('envThisComputer')}
                buttonProps={{
                  title: options.sshHost ? (selectedSSHHost?.name ?? options.sshHost) : t('envThisComputer'),
                }}
                button={
                  options.sshHost ? (
                    <>
                      <SSHHostIcon /> <span>{selectedSSHHost?.name ?? options.sshHost}</span>
                    </>
                  ) : (
                    <>
                      <ComputerIcon /> <span>{t('envThisComputer')}</span>
                    </>
                  )
                }
              >
                {close => (
                  <EnvironmentMenuBody
                    t={t}
                    options={options}
                    setOptions={setOptions}
                    hosts={sshHosts}
                    supported={sshSupported}
                    unsupportedReason={sshUnsupportedReason}
                    onReload={reloadSSHHosts}
                    close={close}
                  />
                )}
              </FootMenu>
            )}
            {options.sshHost ? (
              <FootMenu
                menuClass="pop wl-pick"
                fixed
                label={t('envRemoteDir')}
                buttonProps={{ title: activeRemoteDir }}
                button={
                  <>
                    <span className="mono">⌂</span> <span>{activeRemoteDir}</span>
                  </>
                }
              >
                {close => (
                  <>
                    <input
                      placeholder={t('envRemoteDirPh')}
                      aria-label={t('envRemoteDir')}
                      autoComplete="off"
                      value={remoteDirQuery}
                      autoFocus
                      onChange={e => setRemoteDirQuery(e.target.value)}
                      onKeyDown={e => {
                        if (e.key !== 'Enter') return
                        const path = remoteDirQuery.trim()
                        setOptions({ remoteCwd: path || undefined })
                        setRemoteDirQuery('')
                        close()
                      }}
                    />
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={!options.remoteCwd?.trim()}
                      onClick={() => {
                        setOptions({ remoteCwd: undefined })
                        setRemoteDirQuery('')
                        close()
                      }}
                    >
                      <span className="mono">⌂</span>
                      <span>
                        {selectedSSHHost?.startDirectory ?? '~'}
                        <small>{t('envRemoteHomeHint')}</small>
                      </span>
                    </button>
                    {recentRemoteDirs.map(dir => (
                      <button
                        type="button"
                        role="menuitemradio"
                        key={dir}
                        aria-checked={options.remoteCwd?.trim() === dir}
                        onClick={() => {
                          setOptions({ remoteCwd: dir })
                          setRemoteDirQuery('')
                          close()
                        }}
                      >
                        <span className="mono">⌂</span>
                        <span>
                          {folderName(dir)}
                          <small>{dir}</small>
                        </span>
                      </button>
                    ))}
                  </>
                )}
              </FootMenu>
            ) : (
              <FootMenu
                menuClass="pop wl-pick"
                fixed
                buttonProps={{
                  title: options.temporary ? t('temporaryChats') : (cwd ?? ''),
                  'data-picker': 'folder',
                } as Record<string, string>}
                button={
                  <>
                    {options.temporary ? <MessageIcon size={13} className="env-ico" /> : <FolderIcon size={13} className="env-ico" />}{' '}
                    <span>{options.temporary ? t('temporaryChats') : folderName(cwd ?? '')}</span>
                  </>
                }
              >
                {close => (
                  <>
                    <input
                      ref={folderInput}
                      placeholder={t('searchOrOpenFolder')}
                      aria-label={t('searchFolder')}
                      autoComplete="off"
                      value={query}
                      autoFocus
                      onChange={e => setQuery(e.target.value)}
                      onKeyDown={e => {
                        // An absolute path opens that folder.
                        if (e.key === 'Enter') openTyped(close)
                      }}
                    />
                    {tempRoot && (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={!!options.temporary}
                        onClick={() => {
                          setOptions({ cwd: undefined, temporary: true })
                          close()
                        }}
                      >
                        <span className="mono">◌</span>
                        <span>
                          {t('temporaryChats')}
                          <small>{t('noFolderHint')}</small>
                        </span>
                      </button>
                    )}
                    {shown.map(dir => (
                      <button
                        type="button"
                        role="menuitemradio"
                        key={dir}
                        aria-checked={!options.temporary && dir === cwd}
                        onClick={() => {
                          setOptions({ cwd: dir, temporary: false })
                          close()
                        }}
                      >
                        <span className="mono">⌂</span>
                        <span>
                          {folderName(dir)}
                          <small>{tilde(dir)}</small>
                        </span>
                      </button>
                    ))}
                    <hr />
                    <button
                      type="button"
                      data-open-folder
                      onClick={() => {
                        if (openTyped(close)) return
                        if (canPickDirectory()) {
                          void pickDirectory(cwd).then(dir => {
                            if (!dir) return
                            setOptions({ cwd: dir, temporary: false })
                            setQuery('')
                            close()
                          })
                          return
                        }
                        folderInput.current?.focus()
                      }}
                    >
                      <span className="mono">+</span>
                      <span>
                        {t('openFolder')}
                        <small>{t('openFolderHint')}</small>
                      </span>
                    </button>
                  </>
                )}
              </FootMenu>
            )}
          </span>
          <span className="wl-bar-right">
            <FootMenu
              menuClass="pop wl-pick wl-profiles"
              right
              fixed
              label={t('profile')}
              buttonProps={{ title: profile?.name ?? t('profile') }}
              button={
                <>
                  <span className="mono">◇</span> <span>{profile?.name ?? t('profile')}</span>
                </>
              }
            >
              {close => (
                <>
                  {[undefined, ...(profiles ?? [])].map(p => (
                    <button
                      type="button"
                      role="menuitemradio"
                      key={p?.id ?? ''}
                      aria-checked={(p?.id ?? undefined) === (profile?.id ?? undefined)}
                      onClick={() => {
                        setOptions({ profileId: p?.id })
                        close()
                      }}
                    >
                      <span className="mono">◇</span>
                      <span>
                        {p ? p.name : t('noProfile')}
                        <small>{configSummary(t, p?.config ?? {})}</small>
                      </span>
                    </button>
                  ))}
                  <hr />
                  <button
                    type="button"
                    onClick={() => {
                      setManagingProfiles(true)
                      close()
                    }}
                  >
                    <span className="mono">⚙</span>
                    <span>{t('manageProfiles')}</span>
                  </button>
                </>
              )}
            </FootMenu>
            {(() => {
              const currentMode = modeOf(options.mode)
              const modeTitle = t(currentMode.labelKey)
              const auto = (modelOption(options.model ?? 'default', models) ?? models.find(m => m.value === 'default'))?.supportsAutoMode !== false
              return (
                <FootMenu
                  menuClass="pop wl-pick wl-modes"
                  buttonClass="perm"
                  label={modeTitle}
                  buttonProps={{ 'data-mode': currentMode.key, title: modeTitle }}
                  right
                  fixed
                  button={
                    <>
                      <span className="pmark" aria-hidden="true">
                        {currentMode.mark}
                      </span>
                      <span>{t(currentMode.shortKey)}</span>
                    </>
                  }
                >
                  {close => (
                    <ModeItems
                      t={t}
                      mode={options.mode}
                      plan={env.planMode}
                      auto={auto}
                      onMode={mode => setOptions({ mode })}
                      close={close}
                    />
                  )}
                </FootMenu>
              )
            })()}
            {(() => {
              const modelLabel = modelButtonLabel(options.model ?? 'default', options.effort, models, t, defaultModel)
              return (
                <FootMenu
                  menuClass="pop wl-pick wl-models"
                  fixed
                  label={t('model')}
                  buttonProps={{ title: modelLabel }}
                  right
                  button={<span className="ml">{modelLabel}</span>}
                >
                  {close => (
                    <ModelMenu
                      t={t}
                      model={options.model ?? defaultModel ?? 'default'}
                      effort={options.effort}
                      defaultEffort="high"
                      models={models}
                      onModel={model => setOptions({ model })}
                      onEffort={effort => setOptions({ effort })}
                      contextWindow={{ value: options.contextWindow, onChange: contextWindow => setOptions({ contextWindow }) }}
                      daybreak={daybreak}
                      close={close}
                    />
                  )}
                </FootMenu>
              )
            })()}
          </span>
        </div>
        </div>
        {error && (
          <div className="notice" role="alert">
            {error}
          </div>
        )}
        <div className="wl-recent">
          <div className="rh">
            <span>
              {options.sshHost
                ? t('recentIn', {
                    path: `SSH · ${selectedSSHHost?.name ?? options.sshHost}${options.remoteCwd?.trim() ? `:${options.remoteCwd.trim()}` : ''}`,
                  })
                : options.temporary
                  ? t('recentTemporary')
                  : t('recentIn', { path: tilde(cwd ?? '') })}
            </span>
            <button type="button" onClick={onViewAll}>
              {t('viewAll')}
            </button>
          </div>
          {recent.length ? (
            <div className="wl-cards">
              {recent.map(entry => (
                <button type="button" key={entry.id} className="wl-card recent-card" onClick={() => onOpen(entry)}>
                  <span className="sn">{snippets[entry.id] || '…'}</span>
                  <b>{entry.title}</b>
                  <small>
                    {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
                      entry.lastModified,
                    )}
                  </small>
                </button>
              ))}
            </div>
          ) : (
            <p className="note">{t('noSessionsInFolder')}</p>
          )}
        </div>
      </div>
      {managingProfiles && (
        <ProfilesDialog t={t} mcpServers={env.mcpServers} onClose={() => setManagingProfiles(false)} onChanged={reloadProfiles} />
      )}
    </section>
  )
}
