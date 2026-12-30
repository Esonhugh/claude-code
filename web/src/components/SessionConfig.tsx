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
  const [query, setQuery] = useState('')
  const [onlyOverridden, setOnlyOverridden] = useState(false)
  const [sectionTab, setSectionTab] = useState<'all' | 'plugins' | 'mcp' | 'channels' | 'hooks'>('all')
  const [collapsed, setCollapsed] = useState<{ plugins?: boolean; mcp?: boolean; channels?: boolean }>({})
  const set = (patch: Partial<SessionConfig>) => onChange(cleanConfig({ ...config, ...patch }))
  const entries = channelEntries(sources.channels ?? [])
  const inheritedChannels = base.channels
  const mcpList = mcpChoices(mcpServers, { mcp: { ...base.mcp, ...config.mcp } })
  const addMcp = () => {
    const name = mcpName.trim()
    if (!name) return
    set({ mcp: withEntry(config.mcp, name, false) })
    setCollapsed(prev => ({ ...prev, mcp: false }))
    setMcpName('')
  }
  if (sources.error) return <p className="note">{sources.error}</p>
  const localDisabled = Boolean(sshHost)
  const allPlugins = sources.plugins ?? []
  const pluginOverrideCount =
    allPlugins.filter(p => config.plugins?.[p.id] !== undefined).length +
    Object.keys(config.plugins ?? {}).filter(id => !allPlugins.some(p => p.id === id)).length
  const mcpOverrideCount = Object.keys(config.mcp ?? {}).length
  const channelCustomCount = config.channels ? config.channels.length : 0
  const totalCustomized =
    pluginOverrideCount + mcpOverrideCount + (config.channels ? 1 : 0) + (config.hooks !== undefined ? 1 : 0)
  const totalItems = allPlugins.length + mcpList.length + (config.channels ? entries.length : 0)
  const q = query.trim().toLowerCase()
  const visiblePlugins = allPlugins.filter(
    p =>
      (!onlyOverridden || config.plugins?.[p.id] !== undefined) &&
      (!q || `${p.name} ${p.id} ${p.marketplace}`.toLowerCase().includes(q)),
  )
  const visibleMcp = mcpList.filter(
    name => (!onlyOverridden || config.mcp?.[name] !== undefined) && (!q || name.toLowerCase().includes(q)),
  )
  const visibleChannels = entries.filter(
    e =>
      (!onlyOverridden || Boolean(config.channels?.includes(e.entry))) &&
      (!q || `${e.names.join(' ')} ${e.plugin} ${e.entry}`.toLowerCase().includes(q)),
  )
  const allVisibleChannelsSelected =
    visibleChannels.length > 0 && visibleChannels.every(e => Boolean(config.channels?.includes(e.entry)))
  const toggleSection = (key: 'plugins' | 'mcp' | 'channels') =>
    setCollapsed(prev => ({ ...prev, [key]: !prev[key] }))
  const showToolbar = totalItems >= 4 || q !== '' || onlyOverridden
  const scrollClass = `cfg-sec-list cfg-scroll${sectionTab !== 'all' ? ' cfg-scroll-full' : ''}`
  const sectionTabs: { id: 'all' | 'plugins' | 'mcp' | 'channels' | 'hooks'; label: string }[] = [
    { id: 'all', label: t('cfgCatAll') },
    ...(allPlugins.length > 0 ? [{ id: 'plugins' as const, label: `${t('cfgPlugins')} (${allPlugins.length})` }] : []),
    ...(mcpList.length > 0 || sectionTab === 'mcp' ? [{ id: 'mcp' as const, label: `${t('cfgMcp')} (${mcpList.length})` }] : []),
    ...(entries.length > 0 || Boolean(config.channels) || sectionTab === 'channels'
      ? [{ id: 'channels' as const, label: entries.length > 0 ? `${t('cfgChannels')} (${entries.length})` : t('cfgChannels') }]
      : []),
    { id: 'hooks', label: t('cfgHooks') },
  ]
  const pickSection = (id: 'all' | 'plugins' | 'mcp' | 'channels' | 'hooks') => {
    setSectionTab(id)
    if (id === 'plugins' || id === 'mcp' || id === 'channels') {
      setCollapsed(prev => ({ ...prev, [id]: false }))
    }
  }
  return (
    <div className="cfg-editor">
      {sshHost && (
        <div className="notice" role="status" data-cfg-ssh-notice>
          {t('cfgSshNotice', { host: sshHost })}
        </div>
      )}
      {showToolbar && (
        <>
          <div className="cfg-toolbar cfg-editor-toolbar">
            <input
              type="search"
              data-cfg-filter
              value={query}
              placeholder={t('cfgFilterPh')}
              aria-label={t('cfgFilterPh')}
              onChange={e => setQuery(e.target.value)}
            />
            <button
              type="button"
              className="cfg-filter-pill"
              data-cfg-only-overridden
              aria-pressed={onlyOverridden}
              onClick={() => setOnlyOverridden(v => !v)}
            >
              {t('cfgOnlyOverridden', { n: String(totalCustomized) })}
            </button>
          </div>
          <div className="cfg-cats" role="tablist" data-cfg-sec-tabs>
            {sectionTabs.map(tab => (
              <button
                type="button"
                key={tab.id}
                role="tab"
                aria-selected={sectionTab === tab.id}
                aria-pressed={sectionTab === tab.id}
                onClick={() => pickSection(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </>
      )}
      {(sectionTab === 'all' || sectionTab === 'plugins' || sectionTab === 'mcp') && (
        <fieldset className="cfg-fieldset" disabled={localDisabled}>
          {(sectionTab === 'all' || sectionTab === 'plugins') && (
            <section className="cfg-sec">
              <div className="cfg-sec-head">
                <div className="cfg-sec-title-wrap">
                  {allPlugins.length > 0 ? (
                    <button
                      type="button"
                      className="cfg-collapse-btn"
                      aria-expanded={!collapsed.plugins}
                      onClick={() => toggleSection('plugins')}
                    >
                      <span className="cfg-chev" aria-hidden="true">
                        {collapsed.plugins ? '▸' : '▾'}
                      </span>
                      <b>{t('cfgPlugins')}</b>
                    </button>
                  ) : (
                    <b>{t('cfgPlugins')}</b>
                  )}
                  {allPlugins.length > 0 && (
                    <span className={`cfg-count-pill${pluginOverrideCount > 0 ? ' active' : ''}`}>
                      {pluginOverrideCount > 0
                        ? t('cfgCountChanged', { k: String(pluginOverrideCount), total: String(allPlugins.length) })
                        : String(allPlugins.length)}
                    </span>
                  )}
                </div>
                {!sources.plugins ? (
                  <span className="cfg-empty-pill">…</span>
                ) : !allPlugins.length ? (
                  <span className="cfg-empty-pill">{t('cfgNoPlugins')}</span>
                ) : pluginOverrideCount > 0 ? (
                  <button
                    type="button"
                    className="btn cfg-mini-btn"
                    disabled={localDisabled}
                    onClick={() => set({ plugins: undefined })}
                  >
                    {t('cfgResetOverride')}
                  </button>
                ) : null}
              </div>
              {allPlugins.length > 0 && !collapsed.plugins && (
                <div className={scrollClass}>
                  {visiblePlugins.length > 0 ? (
                    visiblePlugins.map(p => (
                      <div
                        className={`xrow${config.plugins?.[p.id] !== undefined ? ' is-overridden' : ''}`}
                        key={p.id}
                        data-cfg-plugin={p.id}
                      >
                        <div className="cfg-item-line">
                          <b className="cfg-item-name" title={p.id}>
                            {p.name}
                          </b>{' '}
                          <span className="note mono cfg-item-sub" title={`@${p.marketplace}`}>
                            @{p.marketplace}
                          </span>
                          {p.parts.mods ? <span className="tag">mod</span> : null}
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
                  ) : (
                    <p className="cfg-empty-note">{t('cfgFilterEmpty')}</p>
                  )}
                </div>
              )}
            </section>
          )}

          {(sectionTab === 'all' || sectionTab === 'mcp') && (
            <section className="cfg-sec">
              <div className="cfg-sec-split">
                <div>
                  <div className="cfg-sec-title-wrap">
                    {mcpList.length > 0 ? (
                      <button
                        type="button"
                        className="cfg-collapse-btn"
                        aria-expanded={!collapsed.mcp}
                        onClick={() => toggleSection('mcp')}
                      >
                        <span className="cfg-chev" aria-hidden="true">
                          {collapsed.mcp ? '▸' : '▾'}
                        </span>
                        <b>{t('cfgMcp')}</b>
                      </button>
                    ) : (
                      <b>{t('cfgMcp')}</b>
                    )}
                    {mcpList.length > 0 && (
                      <span className={`cfg-count-pill${mcpOverrideCount > 0 ? ' active' : ''}`}>
                        {mcpOverrideCount > 0
                          ? t('cfgCountChanged', { k: String(mcpOverrideCount), total: String(mcpList.length) })
                          : String(mcpList.length)}
                      </span>
                    )}
                    {mcpOverrideCount > 0 && (
                      <button
                        type="button"
                        className="btn cfg-mini-btn"
                        disabled={localDisabled}
                        onClick={() => set({ mcp: undefined })}
                      >
                        {t('cfgResetOverride')}
                      </button>
                    )}
                  </div>
                  {!mcpList.length && <small>{t('cfgMcpNone')}</small>}
                </div>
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
              </div>
              {mcpList.length > 0 && !collapsed.mcp && (
                <div className={scrollClass}>
                  {visibleMcp.length > 0 ? (
                    visibleMcp.map(name => (
                      <div
                        className={`xrow${config.mcp?.[name] !== undefined ? ' is-overridden' : ''}`}
                        key={name}
                        data-cfg-mcp={name}
                      >
                        <div className="cfg-item-line">
                          <b className="mono cfg-item-name" title={name}>
                            {name}
                          </b>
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
                    ))
                  ) : (
                    <p className="cfg-empty-note">{t('cfgFilterEmpty')}</p>
                  )}
                </div>
              )}
            </section>
          )}
        </fieldset>
      )}

      {(sectionTab === 'all' || sectionTab === 'channels') && (
        <section className="cfg-sec">
          <div className="cfg-sec-split">
            <div>
              <div className="cfg-sec-title-wrap">
                {config.channels && entries.length > 0 ? (
                  <button
                    type="button"
                    className="cfg-collapse-btn"
                    aria-expanded={!collapsed.channels}
                    onClick={() => toggleSection('channels')}
                  >
                    <span className="cfg-chev" aria-hidden="true">
                      {collapsed.channels ? '▸' : '▾'}
                    </span>
                    <b>{t('cfgChannels')}</b>
                  </button>
                ) : (
                  <b>{t('cfgChannels')}</b>
                )}
                {config.channels && entries.length > 0 && (
                  <span className="cfg-count-pill active">
                    {t('cfgSelectedCount', { k: String(channelCustomCount), total: String(entries.length) })}
                  </span>
                )}
              </div>
              <small>
                {inheritedChannels
                  ? t('cfgInheritState', { state: configSummary(t, { channels: inheritedChannels }) })
                  : t('cfgChannelsInherit')}
              </small>
            </div>
            <div className="acts">
              {config.channels && entries.length > 1 && (
                <>
                  <button
                    type="button"
                    className="btn cfg-mini-btn"
                    disabled={visibleChannels.length === 0 || allVisibleChannelsSelected}
                    onClick={() =>
                      set({ channels: [...new Set([...(config.channels ?? []), ...visibleChannels.map(e => e.entry)])] })
                    }
                  >
                    {t('cfgSelectAll')}
                  </button>
                  <button
                    type="button"
                    className="btn cfg-mini-btn"
                    disabled={config.channels.length === 0}
                    onClick={() => set({ channels: [] })}
                  >
                    {t('cfgClearAll')}
                  </button>
                </>
              )}
              <div className="seg" role="radiogroup" aria-label={t('cfgChannels')}>
                <button type="button" role="radio" aria-checked={!config.channels} onClick={() => set({ channels: undefined })}>
                  {t('cfgInherit')}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!!config.channels}
                  onClick={() => {
                    setCollapsed(prev => ({ ...prev, channels: false }))
                    set({ channels: config.channels ?? inheritedChannels ?? [] })
                  }}
                >
                  {t('cfgChannelsPick')}
                </button>
              </div>
            </div>
          </div>
          {config.channels && !collapsed.channels && (
            !entries.length ? (
              <div className="cfg-sec-list">
                <p className="cfg-empty-note">{t('cfgNoChannels')}</p>
              </div>
            ) : !visibleChannels.length ? (
              <div className="cfg-sec-list">
                <p className="cfg-empty-note">{t('cfgFilterEmpty')}</p>
              </div>
            ) : (
              <div className={`${scrollClass} cfg-channel-grid`}>
                {visibleChannels.map(e => {
                  const checked = config.channels!.includes(e.entry)
                  return (
                    <label
                      className={`xrow cfg-check cfg-channel-card${checked ? ' is-checked' : ''}`}
                      key={e.entry}
                      data-cfg-channel={e.entry}
                    >
                      <div className="cfg-channel-meta">
                        <b className="mono cfg-item-name" title={e.names.join(', ')}>
                          {e.names.join(', ')}
                        </b>
                        <small className="mono cfg-item-sub" title={e.plugin}>
                          {e.plugin}
                        </small>
                      </div>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={ev =>
                          set({
                            channels: ev.target.checked
                              ? [...config.channels!, e.entry]
                              : config.channels!.filter(c => c !== e.entry),
                          })
                        }
                      />
                    </label>
                  )
                })}
              </div>
            )
          )}
        </section>
      )}

      {(sectionTab === 'all' || sectionTab === 'hooks') && (
        <fieldset className="cfg-fieldset" disabled={localDisabled}>
          <section className="cfg-sec">
            <div className="cfg-sec-split">
              <div>
                <b>{t('cfgHooks')}</b>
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
          </section>
        </fieldset>
      )}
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
    <Dialog t={t} title={editing ? (editing.id ? editing.name || t('profiles') : t('newProfile')) : t('profiles')} onClose={onClose}>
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
          <div className="btns cfg-profile-btns">
            <button className="btn" type="button" onClick={() => setEditing(undefined)}>
              {t('cancel')}
            </button>
            <button className="btn primary" type="submit" disabled={busy || !editing.name.trim()}>
              {t('save')}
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
          <div className="btns cfg-profile-btns" style={{ marginTop: 12 }}>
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
  const save = async () => {
    setBusy(true)
    setError(undefined)
    setStatus(undefined)
    try {
      const saved = await saveSessionConfig(sessionId, {
        profile_id: profile ? profileId : null,
        overrides,
      })
      setState(saved)
      setStatus(
        t(
          saved.applied === 'hot_reloaded'
            ? 'cfgHotReloaded'
            : saved.restart === 'restarted'
              ? 'cfgRestarted'
              : saved.restart === 'pending'
                ? 'cfgPending'
                : 'cfgSaved',
        ),
      )
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Dialog t={t} title={`${t('sessionConfig')} · ${title}`} onClose={onClose}>
        {!state ? (
          <p className="note">{error ?? '…'}</p>
        ) : (
          <div className="pjform" id="session-config">
            <p className="note cfg-top-hint">{t('sessionConfigHint')}</p>
            <div className="cfg-profile-bar">
              <div>
                <b>{t('profile')}</b>
                <small>{profile ? configSummary(t, profile.config) : t('cfgSumEmpty')}</small>
              </div>
              <div className="cfg-profile-acts">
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
              </div>
            </div>
            <div className="cfg-own-head">
              <b>{t('cfgOwnEntries')}</b>
              <small>{t('cfgOwnHint')}</small>
            </div>
            <ConfigEditor t={t} config={overrides} base={profile?.config} mcpServers={mcpServers} sshHost={sshHost} onChange={setOverrides} />
            <div className="settings-savebar cfg-savebar">
              <div className="cfg-foot-meta">
                <span className="cfg-eff-badge" data-cfg-effective>
                  {t('cfgEffective', { summary: configSummary(t, overlayConfig(profile?.config, overrides)) })}
                </span>
                {status && (
                  <span className="cfg-status-pill" role="status">
                    {status}
                  </span>
                )}
                {error && (
                  <span className="cfg-err-pill" role="alert">
                    {error}
                  </span>
                )}
              </div>
              <div className="settings-savebar-actions">
                <button className="btn primary" type="button" disabled={busy} onClick={() => void save()}>
                  {t('save')}
                </button>
              </div>
            </div>
          </div>
        )}
      </Dialog>
      {managing && <ProfilesDialog t={t} mcpServers={mcpServers} onClose={() => setManaging(false)} onChanged={reload} />}
    </>
  )
}
