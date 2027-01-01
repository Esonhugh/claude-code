import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import {
  type ChannelPlugin,
  ext,
  type InstallScope,
  type MarketPlugin,
  type Mod,
  type PluginConfig,
  type PluginList,
  type PluginScope,
} from '../extApi'
import { type Control, errorText, type ExtProps, Switch } from './extShared'
import { canPickDirectory, pickDirectory } from './ui'

type McpServer = {
  name: string
  status: string
  /** Why a failed server failed (the engine includes the tail of a stdio server's stderr). */
  error?: string
  transport?: string
  source?: string
  scope?: string
  tools?: unknown[]
  capabilities?: { experimental?: Record<string, unknown> }
  /** A channel server only the allowlist keeps out: it loads as a development channel. */
  devChannel?: boolean
  /** The channel is registered in this session. */
  channelActive?: boolean
  /** An approved channel plugin's server: it starts when the channel is enabled for this session. */
  channelDeferred?: boolean
}

const MCP_STATUS: Record<string, [string, string]> = {
  connected: ['completed', '已连接'],
  'needs-auth': ['idle', '需要登录'],
  failed: ['killed', '连接失败'],
  pending: ['idle', '连接中…'],
  connecting: ['idle', '连接中…'],
  disabled: ['idle', '已停用'],
}

async function mcpStatus(control: Control): Promise<McpServer[]> {
  const body = await control({ subtype: 'mcp_status' })
  return Array.isArray(body.mcpServers) ? (body.mcpServers as McpServer[]) : []
}

function mcpFrom(z: ExtProps['z'], s: McpServer): string {
  switch (s.source ?? s.scope) {
    case 'plugin':
      return `${z('插件')} ${s.name.split(':')[1] ?? s.name}`
    case 'user':
      return `${z('用户')} ~/.claude.json`
    case 'project':
      return `${z('项目')} .mcp.json`
    case 'local':
      return `${z('本地')} ~/.claude.json`
    case 'enterprise':
    case 'managed':
      return z('托管策略')
    case 'claudeai':
      return 'claude.ai'
    default:
      return s.source ?? s.scope ?? ''
  }
}

const isChannel = (s?: McpServer) => !!s?.capabilities?.experimental?.['claude/channel']
const canRelayApproval = (s?: McpServer) => !!s?.capabilities?.experimental?.['claude/channel/permission']

function NoSession({ z }: { z: ExtProps['z'] }) {
  return <p className="note">{z('打开一个运行中的会话后才能查看和管理 MCP 服务器。')}</p>
}

/** MCP servers of the open session, with login (OAuth in a new tab), reconnect and on/off. */
export function McpBody({ z, flash, control }: ExtProps) {
  const [servers, setServers] = useState<McpServer[]>()
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string>()
  const alive = useRef(true)
  const refresh = () =>
    control
      ? mcpStatus(control).then(
          s => alive.current && setServers(s),
          e => alive.current && setError(errorText(e)),
        )
      : Promise.resolve()
  useEffect(() => {
    alive.current = true
    void refresh()
    return () => {
      alive.current = false
    }
  }, [control])
  if (!control) return <NoSession z={z} />
  if (error) return <p className="note">{error}</p>
  if (!servers) return <p className="note">{z('加载中…')}</p>
  if (!servers.length) return <p className="note">{z('还没有配置 MCP 服务器。')}</p>

  const mark = (name: string, on: boolean) => setBusy(b => ({ ...b, [name]: on }))
  const waitConnected = async (name: string) => {
    for (let i = 0; i < 60 && alive.current; i++) {
      await new Promise(r => setTimeout(r, 2000))
      const next = await mcpStatus(control).catch(() => undefined)
      if (!next || !alive.current) continue
      setServers(next)
      if (next.find(s => s.name === name)?.status === 'connected') {
        flash(z(`${name} 已连接`))
        return
      }
    }
  }
  const login = async (name: string) => {
    // Opened inside the click so the browser allows it; pointed at the login page once known.
    const tab = window.open('about:blank', '_blank')
    mark(name, true)
    try {
      const body = await control({ subtype: 'mcp_authenticate', serverName: name })
      const url = typeof body.authUrl === 'string' && /^https?:\/\//.test(body.authUrl) ? body.authUrl : undefined
      if (url && tab) {
        tab.opener = null
        tab.location.href = url
        flash(z(`已在新标签页打开 ${name} 的登录页`))
      } else {
        tab?.close()
      }
      await waitConnected(name)
    } catch (e) {
      tab?.close()
      flash(errorText(e))
    } finally {
      mark(name, false)
    }
  }
  const act = async (name: string, body: Record<string, unknown>, done: string) => {
    mark(name, true)
    try {
      await control(body)
      flash(z(done))
    } catch (e) {
      flash(errorText(e))
    } finally {
      mark(name, false)
      await refresh()
    }
  }
  const q = query.trim().toLowerCase()
  const shown = q
    ? servers.filter(x => `${x.name} ${x.transport ?? ''} ${x.source ?? ''} ${x.plugin ?? ''}`.toLowerCase().includes(q))
    : servers
  return (
    <div>
      {(servers.length > 4 || q !== '') && (
        <div className="memsearch" style={{ marginBottom: 6 }}>
          <input
            type="search"
            placeholder={z('搜索 MCP 服务器')}
            aria-label={z('搜索 MCP 服务器')}
            autoComplete="off"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </div>
      )}
      {!shown.length && <p className="note">{z('没有匹配的 MCP 服务器。')}</p>}
      {shown.map(x => {
        const st = busy[x.name] ? 'connecting' : x.status
        const [cls, label] = x.channelDeferred ? ['idle', '启用 channel 后启动'] : (MCP_STATUS[st] ?? ['idle', st])
        const tools = x.tools?.length ?? 0
        return (
          <div className="xrow" key={x.name}>
            <div>
              <b className="mono">{x.source === 'plugin' ? x.name.split(':').at(-1) : x.name}</b>{' '}
              <span className="note">{x.transport ?? 'stdio'}</span>
              {(isChannel(x) || x.devChannel || x.channelDeferred) && (
                <>
                  {' '}
                  <span className="tag src-upload">
                    {z(x.devChannel ? '开发版 channel' : canRelayApproval(x) ? 'channel · 可转发审批' : 'channel')}
                  </span>
                </>
              )}
              <small>
                {mcpFrom(z, x)}
                {tools > 0 && z(` · ${tools} 个工具`)}
              </small>
              {st === 'failed' && x.error && <small className="err">{x.error}</small>}
            </div>
            <div className="acts">
              <span className={`badge ${cls}`}>{z(label)}</span>
              {st === 'needs-auth' && (
                <button className="btn" type="button" data-mcp-auth={x.name} onClick={() => void login(x.name)}>
                  {z('登录')}
                </button>
              )}
              {st === 'failed' && (
                <button
                  className="btn"
                  type="button"
                  data-mcp-reconnect={x.name}
                  onClick={() => void act(x.name, { subtype: 'mcp_reconnect', serverName: x.name }, `${x.name} 已连接`)}
                >
                  {z('重连')}
                </button>
              )}
              {st === 'disabled' && !x.channelDeferred && (
                <button
                  className="btn"
                  type="button"
                  data-mcp-enable={x.name}
                  onClick={() =>
                    void act(x.name, { subtype: 'mcp_toggle', serverName: x.name, enabled: true }, `已启用 ${x.name}`)
                  }
                >
                  {z('启用')}
                </button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** Channels: plugin MCP servers that push messages in; enable for this session or by default (`--channels`). */
export function ChannelsBody({ z, flash, control, sessionId, sessionTitle }: ExtProps) {
  const [channels, setChannels] = useState<ChannelPlugin[]>()
  const [market, setMarket] = useState<MarketPlugin[]>([])
  const [servers, setServers] = useState<McpServer[]>([])
  const [query, setQuery] = useState('')
  const [enabled, setEnabled] = useState<Partial<Record<string, 'enabling' | 'active'>>>({})
  const [confirmDev, setConfirmDev] = useState<string>()
  const [installing, setInstalling] = useState<string>()
  const [error, setError] = useState<string>()
  const load = async () => {
    try {
      const [list, plugins] = await Promise.all([ext.channels(), ext.plugins()])
      setChannels(list)
      setMarket(plugins.discover.filter(p => p.channel))
      if (control) setServers(await mcpStatus(control).catch(() => []))
    } catch (e) {
      setError(errorText(e))
    }
  }
  useEffect(() => {
    void load()
  }, [control])
  if (error) return <p className="note">{error}</p>
  if (!channels) return <p className="note">{z('加载中…')}</p>

  const enable = async (server: string, name: string, dev: boolean) => {
    if (!control) return
    setConfirmDev(undefined)
    setEnabled(e => ({ ...e, [server]: 'enabling' }))
    try {
      await control({ subtype: 'channel_enable', serverName: server, ...(dev && { dev: true }) })
      setEnabled(e => ({ ...e, [server]: 'active' }))
      flash(z(`已在本会话启用 ${name}`))
      setServers(await mcpStatus(control).catch(() => servers))
    } catch (err) {
      setEnabled(e => {
        const next = { ...e }
        delete next[server]
        return next
      })
      flash(errorText(err))
      // The row shows why its server failed to start, not that it would start on enable.
      setServers(await mcpStatus(control).catch(() => servers))
    }
  }
  const setDefault = async (c: ChannelPlugin) => {
    try {
      await ext.setDefaultChannel(c.plugin, !c.def)
      await load()
      flash(z(!c.def ? `新会话会默认启用 ${c.name}` : `新会话不再默认启用 ${c.name}`))
    } catch (e) {
      flash(errorText(e))
    }
  }
  const install = async (m: MarketPlugin) => {
    setInstalling(m.id)
    try {
      await ext.plugin(m.id, 'install')
      await ext.setDefaultChannel(m.id, true)
      await control?.({ subtype: 'reload_plugins' }).catch(() => undefined)
      await load()
      flash(z('已重新加载插件'))
    } catch (e) {
      flash(errorText(e))
    } finally {
      setInstalling(undefined)
    }
  }
  // A channel row: an installed channel plugin, or a plain MCP server that loads only as a development channel.
  const row = (key: string, name: string, from: string, server: McpServer | undefined, c?: ChannelPlugin) => {
    const connected = server?.status === 'connected'
    const dev = !!server?.devChannel
    const st =
      enabled[key] ?? (server?.channelActive ? 'active' : connected || server?.channelDeferred ? 'available' : 'off')
    const perm = canRelayApproval(server)
    const sub =
      st === 'active'
        ? perm
          ? z('可以远程批准权限请求')
          : ''
        : c && !c.pluginEnabled
          ? z('插件已停用')
          : !control
            ? z('打开一个运行中的会话后才能在本会话启用')
            : server?.channelDeferred
              ? z('启用后才在本会话启动它的 MCP 服务器')
              : !connected
                ? server?.status === 'failed' && server.error
                  ? server.error
                  : z('MCP 服务器未连接')
              : dev
                ? z('不在允许列表上，只能作为开发版 channel 在本会话启用')
                : perm
                  ? z('声明了审批能力，启用后权限请求也会推送过去')
                  : ''
    return (
      <div className="xrow" key={key} style={confirmDev === key ? { flexWrap: 'wrap' } : undefined}>
        <div>
          <b className="mono">{name}</b> <span className="note mono">{from}</span>
          {dev && (
            <>
              {' '}
              <span className="tag src-upload">{z('开发版 channel')}</span>
            </>
          )}
          <small>{sub}</small>
          {c?.receiver && (
            <small data-ch-receiver={c.receiver}>
              {c.receiver === sessionId ? z('本会话正在接收消息') : z(`由「${sessionTitle?.(c.receiver) ?? c.receiver.slice(0, 8)}」接收消息`)}
              {(c.sessions?.length ?? 0) > 1 && ` · ${z(`${c.sessions!.length} 个会话已启用`)}`}
            </small>
          )}
        </div>
        <div className="acts">
          {st === 'active' ? (
            <span className="badge completed">{z('本会话已启用')}</span>
          ) : st === 'enabling' ? (
            <span className="badge idle">{z('启用中…')}</span>
          ) : (
            <span className="badge idle">{z('未启用')}</span>
          )}
          {st === 'available' && confirmDev !== key && (
            <button
              className="btn"
              type="button"
              data-ch-on={name}
              onClick={() => (dev ? setConfirmDev(key) : void enable(key, name, false))}
            >
              {z('在本会话启用')}
            </button>
          )}
          {c && !dev && (
            <label className="note" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <Switch on={c.def} label={z('新会话默认启用')} onToggle={() => void setDefault(c)} />
              {z('新会话默认')}
            </label>
          )}
        </div>
        {confirmDev === key && (
          <div className="rw-confirm" role="alertdialog" data-ch-dev-confirm={name}>
            <b>{z('开发版 channel')}</b>
            <span>{z('仅用于本地开发 channel。不要用它运行从网上下载的 channel：它发来的消息会直接进入对话。')}</span>
            <div className="btns">
              <button className="btn" type="button" data-ch-dev-accept={name} onClick={() => void enable(key, name, true)}>
                {z('我是在本地开发，启用')}
              </button>
              <button className="btn" type="button" onClick={() => setConfirmDev(undefined)}>
                {z('取消')}
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }
  const pluginServers = new Set(channels.map(c => c.server))
  const devServers = servers.filter(s => s.devChannel && !pluginServers.has(s.name))
  const q = query.trim().toLowerCase()
  const shownChannels = q
    ? channels.filter(c => `${c.name} ${c.plugin} ${c.server}`.toLowerCase().includes(q))
    : channels
  const shownDev = q
    ? devServers.filter(s => `${s.name} ${s.plugin ?? ''} ${mcpFrom(z, s)}`.toLowerCase().includes(q))
    : devServers
  const shownMarket = q
    ? market.filter(m => `${m.name} ${m.marketplace} ${m.description ?? ''}`.toLowerCase().includes(q))
    : market
  return (
    <>
      {(channels.length + devServers.length + market.length > 4 || q !== '') && (
        <div className="memsearch" style={{ marginBottom: 6 }}>
          <input
            type="search"
            placeholder={z('搜索 channel')}
            aria-label={z('搜索 channel')}
            autoComplete="off"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </div>
      )}
      {shownChannels.map(c => row(c.server, c.name, c.plugin, servers.find(s => s.name === c.server), c))}
      {shownDev.map(s => row(s.name, s.source === 'plugin' ? (s.name.split(':').at(-1) ?? s.name) : s.name, mcpFrom(z, s), s))}
      {!channels.length && !devServers.length && !q && <p className="note">{z('还没有安装提供 channel 的插件。')}</p>}
      {q !== '' && !shownChannels.length && !shownDev.length && !shownMarket.length && (
        <p className="note">{z('没有匹配的 channel。')}</p>
      )}
      {shownMarket.length > 0 && (
        <div className="grp-h" style={{ marginTop: 10 }}>
          {z('添加 channel')}
        </div>
      )}
      {shownMarket.map(m => (
        <div className="xrow" key={m.id}>
          <div>
            <b>{m.name}</b> <span className="note mono">@{m.marketplace}</span>
            <small>{m.description}</small>
          </div>
          <div className="acts">
            {m.installed ? (
              <span className="badge completed">{z('已安装')}</span>
            ) : (
              <button
                className="btn"
                type="button"
                data-ch-install={m.id}
                disabled={installing === m.id}
                onClick={() => void install(m)}
              >
                {z(installing === m.id ? '安装中…' : '安装并启用')}
              </button>
            )}
          </div>
        </div>
      ))}
    </>
  )
}

const PART_LABELS: Record<string, [string, string]> = {
  skills: ['skill', 'skills'],
  commands: ['command', 'commands'],
  agents: ['agent', 'agents'],
  hooks: ['hook', 'hooks'],
  mcp: ['MCP', 'MCP'],
  mods: ['mod', 'mods'],
}

export function partTags(parts: Record<string, number>): string[] {
  return Object.entries(parts).map(([k, n]) => {
    const [one, many] = PART_LABELS[k] ?? [k, k]
    return `${n} ${n === 1 ? one : many}`
  })
}

function Tags({ list }: { list: string[] }) {
  if (!list.length) return null
  return (
    <span className="tags">
      {list.map(t => (
        <span className="tag" key={t}>
          {t}
        </span>
      ))}
    </span>
  )
}

type CodexApp = { connectorId: string; name: string; description?: string; tools: number; enabled: boolean }
type CodexApps = { eligible: boolean; reason?: string; apps: CodexApp[] }

/** The ChatGPT apps (Codex apps) of the open session, as /plugin lists them. */
function CodexAppsRows({ z, flash, control }: ExtProps) {
  const [data, setData] = useState<CodexApps>()
  const [busy, setBusy] = useState<string>()
  const load = () =>
    control?.({ subtype: 'codex_apps' }).then(
      r => setData(r as unknown as CodexApps),
      () => setData({ eligible: false, apps: [] }),
    )
  useEffect(() => {
    void load()
  }, [control])
  if (!control) return <p className="note">{z('打开一个运行中的会话，才能查看和管理 ChatGPT 应用。')}</p>
  if (!data) return <p className="note">{z('加载中…')}</p>
  if (!data.eligible) return <p className="note">{z('用 ChatGPT 账号登录后，这里会列出你在 ChatGPT 里连好的应用；API key 用不了。')}</p>
  if (!data.apps.length) return <p className="note">{z('ChatGPT 里还没有连好的应用。')}</p>
  return (
    <>
      {data.apps.map(app => (
        <div className="xrow" key={app.connectorId}>
          <div>
            <b>{app.name}</b> <span className="note mono">{z(`${app.tools} 个工具`)}</span>
            {app.description && <small>{app.description}</small>}
          </div>
          <div className="acts">
            <Switch
              on={app.enabled}
              label={z('启用')}
              disabled={!!busy}
              onToggle={() => {
                setBusy(app.connectorId)
                control({ subtype: 'set_codex_app_enabled', connector_id: app.connectorId, enabled: !app.enabled })
                  .then(load, e => flash(errorText(e)))
                  .finally(() => setBusy(undefined))
              }}
            />
          </div>
        </div>
      ))}
    </>
  )
}

const SCOPE_LABELS: Record<PluginScope, string> = {
  user: '用户',
  project: '项目',
  local: '本地',
  managed: '托管',
  session: '本会话（--plugin-dir）',
}

const INSTALL_SCOPES: [InstallScope, string][] = [
  ['user', '用户（所有项目）'],
  ['project', '项目（共享）'],
  ['local', '本地（仅自己）'],
]

/** A plugin's userConfig options, as `/plugin configure`. A secret is never shown; blank keeps it. */
function PluginConfigForm({ z, flash, id, done }: Pick<ExtProps, 'z' | 'flash'> & { id: string; done: () => void }) {
  const [config, setConfig] = useState<PluginConfig>()
  const [values, setValues] = useState<Record<string, string>>({})
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    ext.pluginConfig(id).then(c => {
      setConfig(c)
      setValues(c.inputs)
    }, e => setError(errorText(e)))
  }, [id])
  if (error) return <p className="note">{error}</p>
  if (!config) return <p className="note">{z('加载中…')}</p>
  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await ext.savePluginConfig(id, values)
      flash(z('已保存配置'))
      done()
    } catch (err) {
      flash(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const keys = Object.keys(config.schema)
  return (
    <form data-plug-config={id} onSubmit={save}>
      <div className="xrow" style={{ border: 0, paddingTop: 0 }}>
        <div>
          <b>{config.displayName}</b> <span className="note mono">{config.pluginId}</span>
        </div>
      </div>
      {!keys.length && <p className="note">{z('这个插件没有可设置的选项。')}</p>}
      <div>
        {keys.map(key => {
          const field = config.schema[key]!
          const set = config.configured.includes(key)
          const choices = config.choices[key]
          const input = choices ? (
            <select name={key} value={values[key] ?? ''} onChange={e => setValues({ ...values, [key]: e.target.value })}>
              {choices.map(c => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          ) : (
            <input
              name={key}
              type={field.sensitive ? 'password' : field.type === 'number' ? 'number' : 'text'}
              autoComplete="off"
              placeholder={field.sensitive && set ? z('已设置，留空保持不变') : ''}
              value={values[key] ?? ''}
              onChange={e => setValues({ ...values, [key]: e.target.value })}
            />
          )
          return (
            <label className="xrow" key={key}>
              <div>
                <b>{field.title || key}</b>
                {field.required && <span className="note"> {z('必填')}</span>}
                {field.description && <small>{field.description}</small>}
              </div>
              <div className="acts">{input}</div>
            </label>
          )
        })}
      </div>
      <div className="btns form-btns">
        <button className="btn" type="button" onClick={done}>
          {z('取消')}
        </button>
        {!!keys.length && (
          <button className="btn primary" type="submit" disabled={busy}>
            {z('保存配置')}
          </button>
        )}
      </div>
    </form>
  )
}

function Problems({ z, data }: { z: ExtProps['z']; data: PluginList }) {
  if (!data.errors.length && !data.notes.length) return null
  return (
    <div data-plug-errors>
      {data.errors.map(e => (
        <p className="note" key={`${e.source}:${e.message}`}>
          <b className="mono">{e.source}</b> {e.message}
        </p>
      ))}
      {data.notes.map(n => (
        <p className="note" key={n}>
          {n}
        </p>
      ))}
    </div>
  )
}

/** Inline confirmation card shown before removing a marketplace across CLI, web and desktop. */
export function MarketplaceRemoveConfirm({
  z,
  name,
  affected,
  busy = false,
  onAccept,
  onCancel,
}: {
  z: ExtProps['z']
  name: string
  affected: string[]
  busy?: boolean
  onAccept: () => void
  onCancel: () => void
}) {
  return (
    <div className="rw-confirm" role="alertdialog" data-mk-remove-confirm={name}>
      <b>{z(`移除市场源 ${name}？`)}</b>
      <span>
        {affected.length
          ? z(`将同时从命令行、网页版和桌面版移除此市场源及其已安装插件（${affected.join(', ')}），此操作不可撤销。`)
          : z('将同时从命令行、网页版和桌面版移除此市场源，此操作不可撤销。')}
      </span>
      <div className="btns">
        <button className="btn danger" type="button" data-mk-remove-accept={name} disabled={busy} onClick={onAccept}>
          {z('确认移除')}
        </button>
        <button className="btn" type="button" onClick={onCancel}>
          {z('取消')}
        </button>
      </div>
    </div>
  )
}

/** Plugins: installed and built-in / discover / marketplaces, plus Codex apps under the OpenAI provider. */
export function PluginsBody({ z, flash, control, lang, openai }: ExtProps & { openai?: boolean }) {
  const [tab, setTab] = useState<'installed' | 'discover' | 'markets' | 'codex'>('installed')
  const [data, setData] = useState<PluginList>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('')
  const [scope, setScope] = useState<InstallScope>('user')
  const [configuring, setConfiguring] = useState<string>()
  const [confirmRemove, setConfirmRemove] = useState<string>()
  const load = () => ext.plugins().then(setData, e => setError(errorText(e)))
  useEffect(() => {
    void load()
  }, [])
  // The server reloads plugins in every running session after a change.
  const run = async (key: string, action: () => Promise<unknown>, done?: string | ((result: unknown) => string)) => {
    setBusy(key)
    try {
      const result = await action()
      await load()
      flash(typeof done === 'function' ? done(result) : z(done ?? '已重新加载插件'))
    } catch (e) {
      flash(errorText(e))
    } finally {
      setBusy(undefined)
    }
  }
  const tabs = [
    ['installed', '已安装'],
    ['discover', '发现'],
    ...(openai ? ([['codex', 'ChatGPT 应用']] as const) : []),
    ['markets', '市场源'],
  ] as const
  const configure = (id: string) => (
    <button className="btn" type="button" data-plug-configure={id} disabled={!!busy} onClick={() => setConfiguring(id)}>
      {z('配置')}
    </button>
  )
  let rows: ReactNode
  let tabAction: ReactNode = null
  if (error) rows = <p className="note">{error}</p>
  else if (!data) rows = <p className="note">{z('加载中…')}</p>
  else if (configuring) {
    rows = (
      <PluginConfigForm
        z={z}
        flash={flash}
        id={configuring}
        done={() => {
          setConfiguring(undefined)
          void load()
        }}
      />
    )
  } else if (tab === 'installed') {
    rows = (
      <>
        <Problems z={z} data={data} />
        {data.installed.map(x => (
          <div className="xrow" key={x.id} data-plug-row={x.id}>
            <div>
              <b>{x.name}</b>{' '}
              <span className="note mono">
                {x.marketplace && `@${x.marketplace}`}
                {x.version && `${x.marketplace ? ' · ' : ''}v${x.version}`}
                {` · ${z(SCOPE_LABELS[x.scope])}`}
              </span>
              <small>{x.description}</small>
              {x.errors.map(e => (
                <small className="note" key={e}>
                  {z('加载失败：')}
                  {e}
                </small>
              ))}
              <Tags list={partTags(x.parts)} />
            </div>
            <div className="acts">
              {x.update && (
                <button className="btn" type="button" data-plug-update={x.id} disabled={!!busy} onClick={() => void run(x.id, () => ext.plugin(x.id, 'update'))}>
                  {z(`更新到 v${x.update}`)}
                </button>
              )}
              {x.configurable && configure(x.id)}
              {x.removable && (
                <button
                  className="btn"
                  type="button"
                  data-plug-remove={x.id}
                  title={z('卸载会同时从命令行、网页版和桌面版移除这个插件')}
                  disabled={!!busy}
                  onClick={() => void run(x.id, () => ext.plugin(x.id, 'uninstall'), z(`已在所有应用中卸载 ${x.name}`))}
                >
                  {z('卸载')}
                </button>
              )}
              <Switch
                on={x.on}
                label={z('启用')}
                disabled={!!busy}
                onToggle={() => void run(x.id, () => ext.plugin(x.id, x.on ? 'disable' : 'enable'))}
              />
            </div>
          </div>
        ))}
        {!data.installed.length && <p className="note">{z('还没有安装插件。')}</p>}
        {!!data.builtin.length && <h4 data-plug-builtin>{z('内置插件')}</h4>}
        {data.builtin.map(x => (
          <div className="xrow" key={x.id} data-plug-row={x.id}>
            <div>
              <b>{x.name}</b> <span className="note mono">@builtin</span>
              <small>{x.description}</small>
              <Tags list={partTags(x.parts)} />
            </div>
            <div className="acts">
              {x.configurable && configure(x.id)}
              <Switch
                on={x.on}
                label={z('启用')}
                disabled={!!busy}
                onToggle={() => void run(x.id, () => ext.plugin(x.id, x.on ? 'disable' : 'enable'))}
              />
            </div>
          </div>
        ))}
      </>
    )
  } else if (tab === 'codex' && openai) {
    rows = <CodexAppsRows z={z} flash={flash} control={control} lang={lang} />
  } else if (tab === 'discover') {
    const q = query.trim().toLowerCase()
    rows = (
      <>
        <div className="memsearch" style={{ marginBottom: 6 }}>
          <input id="plug-q" placeholder={z('搜索插件市场')} autoComplete="off" value={query} onChange={e => setQuery(e.target.value)} />
          <select id="plug-scope" aria-label={z('安装到')} value={scope} onChange={e => setScope(e.target.value as InstallScope)}>
            {INSTALL_SCOPES.map(([value, label]) => (
              <option key={value} value={value}>
                {z(`安装到${label}`)}
              </option>
            ))}
          </select>
        </div>
        {data.discover
          .filter(x => !q || `${x.name} ${x.description}`.toLowerCase().includes(q))
          .map(x => (
            <div className="xrow" key={x.id}>
              <div>
                <b>{x.name}</b> <span className="note mono">@{x.marketplace}</span>
                <small>{x.description}</small>
              </div>
              <div className="acts">
                {x.installed ? (
                  <span className="badge completed">{z('已安装')}</span>
                ) : (
                  <button
                    className="btn primary"
                    type="button"
                    data-plug-install={x.id}
                    disabled={!!busy}
                    onClick={() => void run(x.id, () => ext.plugin(x.id, 'install', scope))}
                  >
                    {z(busy === x.id ? '安装中…' : '安装')}
                  </button>
                )}
              </div>
            </div>
          ))}
        {!data.discover.length && <p className="note">{z('市场源里还没有插件。')}</p>}
      </>
    )
  } else {
    const add = (e: FormEvent) => {
      e.preventDefault()
      const value = source.trim()
      if (!value) return
      void run('mk-add', async () => {
        await ext.addMarketplace(value)
        setSource('')
      }, '已添加市场源')
    }
    const removed = (name: string) => (result: unknown) => {
      const ids = (result as { removedPluginIds?: string[] } | undefined)?.removedPluginIds ?? []
      return z(`已在所有应用中移除 ${name}`) + (ids.length ? z(`，同时卸载了：${ids.join(', ')}`) : '')
    }
    const refreshedAll = (result: unknown) => {
      const { failed } = result as { failed: { name: string; error: string }[] }
      return failed.length
        ? failed.map(f => z(`刷新失败：${f.name}: ${f.error}`)).join('\n')
        : z('已刷新全部市场源')
    }
    if (data.marketplaces.length > 1) {
      tabAction = (
        <button
          className="settab-act"
          type="button"
          data-mk-refresh-all
          disabled={!!busy}
          onClick={() => void run('mk-all', () => ext.refreshMarketplaces(), refreshedAll)}
        >
          {z(busy === 'mk-all' ? '刷新中…' : '全部刷新')}
        </button>
      )
    }
    rows = (
      <>
        <Problems z={z} data={{ ...data, errors: data.errors.filter(e => e.source === 'known_marketplaces.json'), notes: [] }} />
        <div>
          {data.marketplaces.map(m => {
            const affected = data.installed.filter(p => p.marketplace === m.name).map(p => p.name)
            return (
              <div className="xrow" key={m.name}>
                <div>
                  <b>{m.name}</b> {m.official && <span className="badge completed">{z('官方')}</span>}
                  <small className="mono">{m.url}</small>
                </div>
                <div className="acts">
                  <button
                    className="btn"
                    type="button"
                    data-mk-refresh={m.name}
                    disabled={!!busy}
                    onClick={() => void run(m.name, () => ext.marketplace(m.name, 'refresh'), `已刷新 ${m.name}`)}
                  >
                    {z('刷新')}
                  </button>
                  {!m.official && confirmRemove !== m.name && (
                    <button
                      className="btn"
                      type="button"
                      data-mk-remove={m.name}
                      title={z('移除会同时从命令行、网页版和桌面版移除这个市场源及其插件')}
                      disabled={!!busy}
                      onClick={() => setConfirmRemove(m.name)}
                    >
                      {z('移除')}
                    </button>
                  )}
                </div>
                {confirmRemove === m.name && (
                  <MarketplaceRemoveConfirm
                    z={z}
                    name={m.name}
                    affected={affected}
                    busy={!!busy}
                    onAccept={() => {
                      setConfirmRemove(undefined)
                      void run(m.name, () => ext.marketplace(m.name, 'remove'), removed(m.name))
                    }}
                    onCancel={() => setConfirmRemove(undefined)}
                  />
                )}
              </div>
            )
          })}
        </div>
        <form className="memsearch mk-add" id="mk-add" onSubmit={add}>
          <input
            id="mk-src"
            placeholder={z(data.localSources ? '添加市场源：owner/repo、git URL、ssh 地址或本地路径' : '添加市场源：owner/repo 或 git URL')}
            autoComplete="off"
            required
            value={source}
            onChange={e => setSource(e.target.value)}
          />
          {data.localSources && canPickDirectory() && (
            <button
              className="btn"
              type="button"
              data-mk-pick-dir
              disabled={!!busy}
              onClick={() => {
                void pickDirectory(source.trim() || undefined).then(dir => {
                  if (dir) setSource(dir)
                })
              }}
            >
              {z('浏览…')}
            </button>
          )}
          <button className="btn" type="submit" disabled={!!busy}>
            {z(busy === 'mk-add' ? '添加中…' : '添加')}
          </button>
        </form>
      </>
    )
  }
  return (
    <>
      <div className="settabs">
        {tabs.map(([k, l]) => (
          <button
            type="button"
            key={k}
            data-plugtab={k}
            aria-pressed={k === tab}
            onClick={() => {
              setConfiguring(undefined)
              setConfirmRemove(undefined)
              setTab(k)
            }}
          >
            {z(l)}
          </button>
        ))}
        {tabAction}
      </div>
      <div>{rows}</div>
    </>
  )
}

const SURFACES: Record<string, string> = { Pane: '右侧面板' }

/** Mods: plugins with hook modules; on/off, reload, and the entry module's source. */
export function ModsBody({ z, lang, flash, control }: ExtProps) {
  const [mods, setMods] = useState<Mod[]>()
  const [error, setError] = useState<string>()
  const [edit, setEdit] = useState<{ mod: Mod; source: string }>()
  const [busy, setBusy] = useState(false)
  const load = () => ext.mods().then(setMods, e => setError(errorText(e)))
  useEffect(() => {
    void load()
  }, [])
  if (error) return <p className="note">{error}</p>
  if (!mods) return <p className="note">{z('加载中…')}</p>
  const reload = () => control?.({ subtype: 'reload_plugins' }).catch(() => undefined)
  if (edit) {
    const m = edit.mod
    const save = async () => {
      setBusy(true)
      try {
        await ext.saveModSource(m.id, edit.source)
        await reload()
        setEdit(undefined)
        await load()
        flash(z(`已保存并重新加载 ${m.id}`))
      } catch (e) {
        flash(errorText(e))
      } finally {
        setBusy(false)
      }
    }
    return (
      <>
        <div className="xrow" style={{ border: 0, paddingTop: 0 }}>
          <div>
            <b className="mono">{m.id}</b>
            <small>
              {m.plugin} · {m.file}
            </small>
          </div>
        </div>
        <textarea
          className="modsrc"
          id="mod-src"
          spellCheck={false}
          readOnly={!m.editable}
          value={edit.source}
          onChange={e => setEdit({ mod: m, source: e.target.value })}
        />
        <div className="btns form-btns">
          <button className="btn" type="button" data-mod-cancel onClick={() => setEdit(undefined)}>
            {z('取消')}
          </button>
          <button className="btn primary" type="button" data-mod-save={m.id} disabled={!m.editable || busy} onClick={() => void save()}>
            {z('保存并重新加载')}
          </button>
        </div>
      </>
    )
  }
  const open = async (m: Mod) => {
    try {
      setEdit({ mod: m, source: (await ext.modSource(m.id)).source })
    } catch (e) {
      flash(errorText(e))
    }
  }
  return (
    <>
      {mods.map(m => (
        <div className="xrow" key={m.plugin}>
          <div>
            <b className="mono">{m.id}</b> <span className="note mono">{m.plugin}</span>
            <small className="clamp" title={m.description}>
              {m.description}
            </small>
            <small className="clamp">
              {z('界面：')}
              {m.surfaces.length ? m.surfaces.map(s => z(SURFACES[s] ?? s)).join(lang === 'en' ? ', ' : '、') : '—'}
              {' · '}
              {z('事件：')}
              <span className="mono">{m.events.length ? m.events.join(', ') : '—'}</span>
            </small>
          </div>
          <div className="acts">
            <button className="btn" type="button" data-mod-edit={m.id} onClick={() => void open(m)}>
              {z('编辑')}
            </button>
            <button
              className="btn"
              type="button"
              data-mod-reload={m.id}
              onClick={async () => {
                await reload()
                flash(z(`已重新加载 ${m.id}`))
              }}
            >
              {z('重新加载')}
            </button>
            <Switch
              on={m.on}
              label={z('启用')}
              onToggle={async () => {
                try {
                  await ext.setMod(m.id, !m.on)
                  await load()
                  await reload()
                  flash(z(!m.on ? `已启用 ${m.id}` : `已停用 ${m.id}`))
                } catch (e) {
                  flash(errorText(e))
                }
              }}
            />
          </div>
        </div>
      ))}
      {!mods.length && <p className="note">{z('还没有安装 mod。')}</p>}
    </>
  )
}
