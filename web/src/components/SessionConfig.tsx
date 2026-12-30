import { useEffect, useState } from 'react'
import {
  createProfile,
  deleteProfile,
  getSessionConfig,
  listProfiles,
  saveSessionConfig,
  type SessionConfig,
  type SessionConfigState,
  type SessionProfile,
  updateProfile,
} from '../api'
import { type ChannelPlugin, ext, type InstalledPlugin } from '../extApi'
import { channelEntries, cleanConfig, configCounts, mcpChoices, overlayConfig, withEntry } from '../sessionConfig'
import { Dialog } from './Dialog'
import type { T } from './ui'

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** One line naming what a config sets ("2 plugins · no channels"), or the global settings. */
export function configSummary(t: T, config: SessionConfig): string {
  const c = configCounts(config)
  const parts = [
    c.plugins > 0 && t('cfgSumPlugins', { n: String(c.plugins) }),
    c.mcp > 0 && t('cfgSumMcp', { n: String(c.mcp) }),
    c.channels !== null && (c.channels ? t('cfgSumChannels', { n: String(c.channels) }) : t('cfgSumNoChannels')),
    c.hooksOff && t('cfgSumHooksOff'),
  ].filter((p): p is string => !!p)
  return parts.length ? parts.join(' · ') : t('cfgSumEmpty')
}

/** Session profiles, reloaded on `reload()`. */
export function useProfiles(): { profiles?: SessionProfile[]; reload: () => void } {
  const [profiles, setProfiles] = useState<SessionProfile[]>()
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let live = true
    listProfiles().then(
      list => live && setProfiles(list),
      () => live && setProfiles([]),
    )
    return () => {
      live = false
    }
  }, [version])
  return { profiles, reload: () => setVersion(v => v + 1) }
}

/** The installed plugins and channel plugins a config can name. */
function useSources(): { plugins?: InstalledPlugin[]; channels?: ChannelPlugin[]; error?: string } {
  const [state, setState] = useState<{ plugins?: InstalledPlugin[]; channels?: ChannelPlugin[]; error?: string }>({})
  useEffect(() => {
    let live = true
    Promise.all([ext.plugins(), ext.channels()]).then(
      ([plugins, channels]) => live && setState({ plugins: plugins.installed, channels }),
      err => live && setState({ error: errorText(err) }),
    )
    return () => {
      live = false
    }
  }, [])
  return state
}

/** Inherit / on / off. */
function Tri({
  t,
  label,
  value,
  inherited,
  onChange,
}: {
  t: T
  label: string
  value: boolean | undefined
  /** What Inherit means here, when known. */
  inherited?: boolean
  onChange: (value: boolean | undefined) => void
}) {
  const choices: [boolean | undefined, string][] = [
    [undefined, inherited === undefined ? t('cfgInherit') : t('cfgInheritState', { state: t(inherited ? 'cfgOn' : 'cfgOff') })],
    [true, t('cfgOn')],
    [false, t('cfgOff')],
  ]
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {choices.map(([v, text]) => (
        <button type="button" role="radio" key={String(v)} aria-checked={value === v} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  )
}

/**
 * The plugins, MCP servers, channels and hooks of a profile or of one session's own entries.
 * `base` is what an entry left at Inherit gets (a session's profile); without it, the global settings.
 */
export function ConfigEditor({
  t,
  config,
  onChange,
  base = {},
  mcpServers,
  sshHost,
}: {
  t: T
  config: SessionConfig
  onChange: (config: SessionConfig) => void
  base?: SessionConfig
  /** MCP servers a session reported, offered by name. */
  mcpServers?: { name: string }[]
  /** When set, only channels are forwarded to the SSH remote host. */
  sshHost?: string
}) {
  const sources = useSources()
  const [mcpName, setMcpName] = useState('')
  const set = (patch: Partial<SessionConfig>) => onChange(cleanConfig({ ...config, ...patch }))
  const entries = channelEntries(sources.channels ?? [])
  const inheritedChannels = base.channels
  const addMcp = () => {
    const name = mcpName.trim()
    if (!name) return
    set({ mcp: withEntry(config.mcp, name, false) })
    setMcpName('')
  }
  if (sources.error) return <p className="note">{sources.error}</p>
  const localDisabled = Boolean(sshHost)
  return (
    <div className="cfg-editor">
      {sshHost && (
        <div className="notice" role="status" data-cfg-ssh-notice>
          {t('cfgSshNotice', { host: sshHost })}
        </div>
      )}
      <fieldset disabled={localDisabled} style={{ border: 0, padding: 0, margin: 0, opacity: localDisabled ? 0.55 : undefined }}>
        <div className="grp-h">{t('cfgPlugins')}</div>
        {!sources.plugins ? (
          <p className="note">…</p>
        ) : !sources.plugins.length ? (
          <p className="note">{t('cfgNoPlugins')}</p>
        ) : (
          sources.plugins.map(p => (
            <div className="xrow" key={p.id} data-cfg-plugin={p.id}>
              <div>
                <b>{p.name}</b> <span className="note mono">@{p.marketplace}</span>
                {p.parts.mods ? <span className="note"> · mod</span> : null}
              </div>
              <div className="acts">
                <Tri
                  t={t}
                  label={p.id}
                  value={config.plugins?.[p.id]}
                  inherited={base.plugins?.[p.id] ?? p.on}
                  onChange={v => set({ plugins: withEntry(config.plugins, p.id, v) })}
                />
              </div>
            </div>
          ))
        )}

        <div className="grp-h">{t('cfgMcp')}</div>
        {mcpChoices(mcpServers, { mcp: { ...base.mcp, ...config.mcp } }).map(name => (
          <div className="xrow" key={name} data-cfg-mcp={name}>
            <div>
              <b className="mono">{name}</b>
            </div>
            <div className="acts">
              <Tri
                t={t}
                label={name}
                value={config.mcp?.[name]}
                inherited={base.mcp?.[name]}
                onChange={v => set({ mcp: withEntry(config.mcp, name, v) })}
              />
            </div>
          </div>
        ))}
        {!mcpChoices(mcpServers, { mcp: { ...base.mcp, ...config.mcp } }).length && <p className="note">{t('cfgMcpNone')}</p>}
        <div className="cfg-add">
          <input
            className="mono"
            value={mcpName}
            placeholder={t('cfgMcpAdd')}
            aria-label={t('cfgMcpAdd')}
            maxLength={200}
            onChange={e => setMcpName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addMcp()
              }
            }}
          />
          <button className="btn" type="button" disabled={!mcpName.trim() || localDisabled} onClick={addMcp}>
            {t('cfgAdd')}
          </button>
        </div>
      </fieldset>

      <div className="grp-h">{t('cfgChannels')}</div>
      <div className="xrow">
        <div>
          <small>
            {inheritedChannels
              ? t('cfgInheritState', { state: configSummary(t, { channels: inheritedChannels }) })
              : t('cfgChannelsInherit')}
          </small>
        </div>
        <div className="acts">
          <div className="seg" role="radiogroup" aria-label={t('cfgChannels')}>
            <button type="button" role="radio" aria-checked={!config.channels} onClick={() => set({ channels: undefined })}>
              {t('cfgInherit')}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={!!config.channels}
              onClick={() => set({ channels: config.channels ?? inheritedChannels ?? [] })}
            >
              {t('cfgChannelsPick')}
            </button>
          </div>
        </div>
      </div>
      {config.channels &&
        (entries.length ? (
          entries.map(e => (
            <label className="xrow cfg-check" key={e.entry} data-cfg-channel={e.entry}>
              <div>
                <b className="mono">{e.names.join(', ')}</b> <span className="note mono">{e.plugin}</span>
              </div>
              <input
                type="checkbox"
                checked={config.channels!.includes(e.entry)}
                onChange={ev =>
                  set({
                    channels: ev.target.checked
                      ? [...config.channels!, e.entry]
                      : config.channels!.filter(c => c !== e.entry),
                  })
                }
              />
            </label>
          ))
        ) : (
          <p className="note">{t('cfgNoChannels')}</p>
        ))}

      <fieldset disabled={localDisabled} style={{ border: 0, padding: 0, margin: 0, opacity: localDisabled ? 0.55 : undefined }}>
        <div className="grp-h">{t('cfgHooks')}</div>
        <div className="xrow">
          <div>
            <small>{t('cfgHooksHint')}</small>
          </div>
          <div className="acts">
            <Tri
              t={t}
              label={t('cfgHooks')}
              value={config.hooks}
              inherited={base.hooks ?? true}
              onChange={v => set({ hooks: v })}
            />
          </div>
        </div>
      </fieldset>
    </div>
  )
}

/** Profiles: a list, and one being edited (or created). */
export function ProfilesDialog({
  t,
  mcpServers,
  onClose,
  onChanged,
}: {
  t: T
  mcpServers?: { name: string }[]
  onClose: () => void
  /** A profile was created, changed or deleted. */
  onChanged?: () => void
}) {
  const { profiles, reload } = useProfiles()
  const [editing, setEditing] = useState<{ id?: string; name: string; config: SessionConfig }>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError(undefined)
    try {
      await action()
      reload()
      onChanged?.()
      return true
    } catch (err) {
      setError(errorText(err))
      return false
    } finally {
      setBusy(false)
    }
  }
  const save = async () => {
    if (!editing?.name.trim()) return
    const { id, name, config } = editing
    if (await run(() => (id ? updateProfile(id, { name: name.trim(), config }) : createProfile(name.trim(), config)))) {
      setEditing(undefined)
    }
  }
  return (
    <Dialog t={t} title={editing ? (editing.id ? editing.name || t('profiles') : t('newProfile')) : t('profiles')} xl onClose={onClose}>
      {editing ? (
        <form
          className="pjform"
          onSubmit={e => {
            e.preventDefault()
            void save()
          }}
        >
          <div className="setrow">
            <div>
              <b>{t('profileName')}</b>
            </div>
            <input
              id="profile-name"
              value={editing.name}
              required
              maxLength={100}
              autoFocus
              style={{ width: 240 }}
              aria-label={t('profileName')}
              onChange={e => setEditing({ ...editing, name: e.target.value })}
            />
          </div>
          <ConfigEditor t={t} config={editing.config} mcpServers={mcpServers} onChange={config => setEditing({ ...editing, config })} />
          <p className="note">{t('profileEditNote')}</p>
          {error && (
            <p className="note" role="alert">
              {error}
            </p>
          )}
          <div className="btns">
            <button className="btn primary" type="submit" disabled={busy || !editing.name.trim()}>
              {t('save')}
            </button>
            <button className="btn" type="button" onClick={() => setEditing(undefined)}>
              {t('cancel')}
            </button>
          </div>
        </form>
      ) : (
        <div>
          {!profiles ? (
            <p className="note">…</p>
          ) : !profiles.length ? (
            <p className="note">{t('noProfiles')}</p>
          ) : (
            profiles.map(p => (
              <div className="xrow" key={p.id} data-profile={p.name}>
                <div>
                  <b>{p.name}</b>
                  <small>{configSummary(t, p.config)}</small>
                </div>
                <div className="acts">
                  <button className="btn" type="button" onClick={() => setEditing({ id: p.id, name: p.name, config: p.config })}>
                    {t('editProfile')}
                  </button>
                  <button className="btn danger" type="button" disabled={busy} onClick={() => void run(() => deleteProfile(p.id))}>
                    {t('deleteLabel')}
                  </button>
                </div>
              </div>
            ))
          )}
          {error && (
            <p className="note" role="alert">
              {error}
            </p>
          )}
          <div className="btns" style={{ marginTop: 12 }}>
            <button className="btn primary" type="button" onClick={() => setEditing({ name: '', config: {} })}>
              {t('newProfile')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

/** A session's profile and its own entries; saving restarts a running session with --resume. */
export function SessionConfigDialog({
  t,
  sessionId,
  title,
  running,
  sshHost,
  mcpServers,
  onClose,
}: {
  t: T
  sessionId: string
  title: string
  running: boolean
  sshHost?: string
  mcpServers?: { name: string }[]
  onClose: () => void
}) {
  const { profiles, reload } = useProfiles()
  const [state, setState] = useState<SessionConfigState>()
  const [profileId, setProfileId] = useState<string | null>(null)
  const [overrides, setOverrides] = useState<SessionConfig>({})
  const [managing, setManaging] = useState(false)
  const [status, setStatus] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    getSessionConfig(sessionId).then(
      s => {
        setState(s)
        setProfileId(s.profile_id)
        setOverrides(s.overrides)
      },
      err => setError(errorText(err)),
    )
  }, [sessionId])
  const profile = profiles?.find(p => p.id === profileId)
  const save = async (wantRestart: boolean) => {
    setBusy(true)
    setError(undefined)
    setStatus(undefined)
    try {
      const saved = await saveSessionConfig(sessionId, {
        profile_id: profile ? profileId : null,
        overrides,
        restart: wantRestart,
      })
      setState(saved)
      setStatus(t(saved.restart === 'restarted' ? 'cfgRestarted' : saved.restart === 'pending' ? 'cfgPending' : 'cfgSaved'))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Dialog t={t} title={`${t('sessionConfig')} · ${title}`} xl onClose={onClose}>
        {!state ? (
          <p className="note">{error ?? '…'}</p>
        ) : (
          <div className="pjform" id="session-config">
            <p className="note">{t('sessionConfigHint')}</p>
            <div className="setrow">
              <div>
                <b>{t('profile')}</b>
                <small>{profile ? configSummary(t, profile.config) : t('cfgSumEmpty')}</small>
              </div>
              <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <select
                  aria-label={t('profile')}
                  value={profile ? profile.id : ''}
                  onChange={e => setProfileId(e.target.value || null)}
                >
                  <option value="">{t('noProfile')}</option>
                  {profiles?.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button className="btn" type="button" onClick={() => setManaging(true)}>
                  {t('manageProfiles')}
                </button>
              </span>
            </div>
            <div>
              <b>{t('cfgOwnEntries')}</b>
              <small className="note" style={{ display: 'block' }}>
                {t('cfgOwnHint')}
              </small>
            </div>
            <ConfigEditor t={t} config={overrides} base={profile?.config} mcpServers={mcpServers} sshHost={sshHost} onChange={setOverrides} />
            <p className="note" data-cfg-effective>
              {t('cfgEffective', { summary: configSummary(t, overlayConfig(profile?.config, overrides)) })}
            </p>
            {running && <p className="note">{t('cfgManualRestartNote')}</p>}
            {status && (
              <p className="note" role="status">
                {status}
              </p>
            )}
            {error && (
              <p className="note" role="alert">
                {error}
              </p>
            )}
            <div className="btns">
              {running ? (
                <>
                  <button className="btn" type="button" disabled={busy} onClick={() => void save(true)}>
                    {t('saveRestart')}
                  </button>
                  <button className="btn primary" type="button" disabled={busy} onClick={() => void save(false)}>
                    {t('saveNextStart')}
                  </button>
                </>
              ) : (
                <button className="btn primary" type="button" disabled={busy} onClick={() => void save(false)}>
                  {t('save')}
                </button>
              )}
            </div>
          </div>
        )}
      </Dialog>
      {managing && <ProfilesDialog t={t} mcpServers={mcpServers} onClose={() => setManaging(false)} onChanged={reload} />}
    </>
  )
}
