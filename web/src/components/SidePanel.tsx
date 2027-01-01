import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { type AgentTask, isFinished } from '../agents'
import { getPeers, getUsage, type Peer } from '../api'
import { type Groups, usedPanes } from '../background'
import { canonicalFileKey, type SessionFile, sessionFiles, tilde, workspaceRelativePath } from '../files'
import { LocateIcon } from '../markdown/richLinks'
import { type Block, isCompactPending, type ModelOption, type ModPane, type Todo } from '../protocol'
import type { SessionChat } from '../store'
import { selectedTmuxTool, tmuxCall, type TmuxSelection } from '../tmux'
import { type AgentInput, type AgentPick, AgentsTab, type AgentsView, agentTasks, WorkflowTab } from './Agents'
import { BackgroundPane, type HostRequest, MonitorPane, TerminalsPane, useBackground } from './BackgroundPanes'
import { shortTokens } from './Composer'
import { ContextPane } from './ContextPane'
import { type DetailTabItem, DetailTabs, useCompactDetailPanel } from './DetailTabs'
import { ModsTab } from './Mods'
import { modelName } from './Message'
import { compactHint, formatElapsed, modeOf, type T } from './ui'
import { type BrowserOpenRequest, BuiltinBrowser } from './BuiltinBrowser'
import { FileIcon } from './FileIcon'
import { loadSessionAppTools, type McpAppOpenRequest, McpAppsPane } from './McpApp'
import { WebTerminal } from './WebTerminal'
import { WorkspaceFiles, workspaceActivityKey } from './WorkspaceFiles'
import type { Control } from './extShared'

export type SideTab =
  | 'status'
  | 'context'
  | 'files'
  | 'workspace'
  | 'agents'
  | 'terminal'
  | 'browser'
  | 'mcp-app'
  | 'workflow'
  | 'terminals'
  | 'monitor'
  | 'bg'
  | 'mods'
  | 'new'

const runningCount = (tasks: AgentTask[]) => tasks.filter(task => !isFinished(task)).length

function Kv({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/** The whole session id (what `claude --resume` takes) or messaging address, with a copy button. */
export function SessionIdValue({ id, t }: { id: string; t: T }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard?.writeText(id).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <span className="sid-val">
      <span className="mono">{id}</span>
      <button type="button" aria-label={t(copied ? 'copied' : 'copy')} title={t('copy')} onClick={copy}>
        {copied ? '✓' : '⧉'}
      </button>
    </span>
  )
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown) => (typeof v === 'number' ? v : 0)

/** What Status asks the session for: `get_usage`, `get_memory_dialog`, `get_sandbox_dialog` and `get_status`. */
type StatusData = { usage?: Json; memory?: Json; sandbox?: Json; status?: Json }

/** The CLI /status rows that say where requests go; the rest of /status already has its own Status rows. */
const CONNECTION_LABELS = new Set([
  'Anthropic base URL',
  'OpenAI base URL',
  'Gemini base URL',
  'Bedrock base URL',
  'Vertex base URL',
  'Microsoft Foundry base URL',
  'AWS region',
  'GCP project',
  'Default region',
  'Microsoft Foundry resource',
  'Proxy',
  'Additional CA cert(s)',
  'mTLS client cert',
  'mTLS client key',
])

/** The labelled text rows of a `get_status` answer. */
function statusRows(status: Json | undefined): [string, string][] {
  const sections = Array.isArray(status?.sections) ? status.sections.filter(isObj) : []
  return sections.flatMap(section =>
    (Array.isArray(section.rows) ? section.rows.filter(isObj) : []).flatMap(row =>
      typeof row.label === 'string' && typeof row.value === 'string'
        ? [[row.label, row.value] as [string, string]]
        : [],
    ),
  )
}

/** Base URL, proxy and the other connection rows of a `get_status` answer. */
export function connectionRows(status: Json | undefined): [string, string][] {
  return statusRows(status).filter(([label]) => CONNECTION_LABELS.has(label))
}

/** The session's `uds:` messaging address (what SendMessage takes), when it has a socket. */
export function peerAddress(status: Json | undefined): string | undefined {
  const value = statusRows(status).find(([label]) => label === 'Peer address')?.[1]
  return value?.startsWith('uds:') ? value : undefined
}

function useStatusData(
  sessionId: string,
  live: boolean,
  busy: boolean,
  request?: (body: Json) => Promise<Json>,
): StatusData {
  const [data, setData] = useState<StatusData>({})
  useEffect(() => setData({}), [sessionId])
  // A session that is not running has no process to ask; its plan limits are this machine's.
  useEffect(() => {
    if (live) return
    let current = true
    getUsage().then(
      body => current && setData(d => ({ ...d, usage: { subscription_type: body.subscription_type, rate_limits: body.rate_limits } as Json })),
      () => {},
    )
    return () => {
      current = false
    }
  }, [sessionId, live])
  useEffect(() => {
    if (!live || busy || !request) return
    let current = true
    const load = (key: keyof StatusData, subtype: string) =>
      request({ subtype }).then(
        body => current && setData(d => ({ ...d, [key]: body })),
        () => {},
      )
    void load('usage', 'get_usage')
    void load('memory', 'get_memory_dialog')
    void load('sandbox', 'get_sandbox_dialog')
    return () => {
      current = false
    }
  }, [sessionId, live, busy, request])
  // Connection settings are fixed for the life of the session process, so one read is enough.
  useEffect(() => {
    if (!live || !request) return
    let current = true
    request({ subtype: 'get_status' }).then(
      body => current && setData(d => ({ ...d, status: body })),
      () => {},
    )
    return () => {
      current = false
    }
  }, [sessionId, live, request])
  return data
}

/** Other live sessions in `cwd`: read again whenever a turn ends, since sessions come and go. */
function usePeers(cwd: string, busy: boolean, own: string | undefined): Peer[] | undefined {
  const [peers, setPeers] = useState<Peer[]>()
  useEffect(() => {
    if (!cwd || busy) return
    let current = true
    getPeers(cwd).then(
      list => current && setPeers(list),
      () => {},
    )
    return () => {
      current = false
    }
  }, [cwd, busy])
  return peers?.filter(p => p.address !== own)
}

/** `今天 10:02`, or the date for an older session. */
function startedText(at: number, t: T): string {
  const date = new Date(at)
  const time = date.toTimeString().slice(0, 5)
  return date.toDateString() === new Date().toDateString()
    ? t('todayAt', { time })
    : `${date.toLocaleDateString()} ${time}`
}

export function usageRows(t: T, chat: SessionChat, usage: Json | undefined): { rows: [string, ReactNode][]; cost?: string } {
  const session = isObj(usage?.session) ? usage.session : undefined
  const models = isObj(session?.model_usage) ? Object.values(session.model_usage).filter(isObj) : []
  const total = (key: string) => shortTokens(models.reduce((n, m) => n + num(m[key]), 0))
  const subscription = !!usage?.subscription_type
  const cost = typeof session?.total_cost_usd === 'number' ? session.total_cost_usd : chat.costUsd
  const limits = isObj(usage?.rate_limits) ? usage.rate_limits : undefined
  const fiveHour = isObj(limits?.five_hour) ? limits.five_hour : undefined
  const streamed = chat.rateLimits.five_hour
  const quota =
    typeof fiveHour?.utilization === 'number'
      ? { pct: fiveHour.utilization, resets: typeof fiveHour.resets_at === 'string' ? Date.parse(fiveHour.resets_at) : NaN }
      : streamed?.utilization !== undefined
        ? { pct: streamed.utilization * 100, resets: (streamed.resetsAt ?? NaN) * 1000 }
        : undefined
  const sevenDay = isObj(limits?.seven_day) ? limits.seven_day : undefined
  const weekResets = typeof sevenDay?.resets_at === 'string' ? Date.parse(sevenDay.resets_at) : NaN
  const costText = cost === undefined ? undefined : `$${cost.toFixed(2)}`
  const rows: [string, ReactNode][] = [
    ...(models.length
      ? [
          ['tokens', t('tokensValue', { in: total('inputTokens'), out: total('outputTokens') })] as [string, ReactNode],
          [
            t('cacheLabel'),
            t('cacheValue', { read: total('cacheReadInputTokens'), write: total('cacheCreationInputTokens') }),
          ] as [string, ReactNode],
        ]
      : []),
    ...(costText ? [[t(subscription ? 'apiPriceLabel' : 'costLabel'), costText] as [string, ReactNode]] : []),
    ...(typeof session?.total_api_duration_ms === 'number' && session.total_api_duration_ms > 0
      ? [[t('apiDurationLabel'), formatElapsed(session.total_api_duration_ms)] as [string, ReactNode]]
      : []),
    ...(quota
      ? [
          [
            t('quota5hLabel'),
            t('quotaValue', {
              pct: String(Math.round(quota.pct)),
              time: Number.isFinite(quota.resets) ? new Date(quota.resets).toTimeString().slice(0, 5) : '—',
            }),
          ] as [string, ReactNode],
        ]
      : []),
    ...(typeof sevenDay?.utilization === 'number'
      ? [
          [
            t('quotaWeekLabel'),
            t('quotaValue', {
              pct: String(Math.round(sevenDay.utilization)),
              time: Number.isFinite(weekResets)
                ? new Date(weekResets).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
                : '—',
            }),
          ] as [string, ReactNode],
        ]
      : []),
  ]
  return { rows, cost: costText }
}

const PROVIDER_NAMES: Record<string, string> = {
  bedrock: 'Amazon Bedrock',
  vertex: 'Google Vertex AI',
  foundry: 'Microsoft Foundry',
  openai: 'OpenAI',
  gemini: 'Google Gemini',
}

/** The account line: plan and email for a sign-in, else where the key comes from in words. */
export function accountText(t: T, env: SessionChat['env'], webAccountSource?: string): string | undefined {
  const account = env.account
  if (account?.email) return [account.subscriptionType, account.email].filter(Boolean).join(' · ')
  const provider = account?.apiProvider && PROVIDER_NAMES[account.apiProvider]
  if (provider) return provider
  const source = account?.apiKeySource ?? env.apiKeySource
  if (!source || source === 'none') return undefined
  if (source === 'ANTHROPIC_API_KEY') return t('keyFromEnv')
  if (source === 'web' || (source === '/login managed key' && webAccountSource === 'web')) return t('keyFromWeb')
  if (source === '/login managed key') return t('keyFromLogin')
  return `API key · ${source}`
}

/** Status offers `/compact` by itself once the context is this full. */
export const SUGGEST_COMPACT_PERCENT = 60

/** A Status section that folds; `summary` stays visible when folded. */
function Section({ title, summary, open, children }: { title: string; summary?: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="sgroup" open={open}>
      <summary>
        <span>{title}</span>
        {summary && <small>{summary}</small>}
      </summary>
      {children}
    </details>
  )
}

function StatusPane({
  t,
  chat,
  title,
  sessionId,
  models,
  statusText,
  webAccountSource,
  todos,
  request,
  groups,
  onCompact,
  onInspectContext,
}: {
  t: T
  chat: SessionChat
  title: string
  sessionId: string
  models: ModelOption[]
  statusText: string
  webAccountSource?: string
  todos: Todo[]
  request?: (body: Json) => Promise<Json>
  groups: Groups
  onCompact?: () => void
  onInspectContext?: () => void
}) {
  const data = useStatusData(sessionId, chat.mode === 'live', chat.busy, request)
  // The socket lives only as long as the session process.
  const peer = chat.mode === 'live' ? peerAddress(data.status) : undefined
  const cwd = chat.cwd ?? chat.workDir ?? ''
  const allPeers = usePeers(chat.sshHost ? '' : cwd, chat.busy, peer)
  // Until get_status names this session's own socket, the list would still include the session itself.
  const peers = chat.sshHost ? undefined : chat.mode === 'live' && !data.status ? undefined : allPeers
  const rounds = chat.items.filter(i => i.kind === 'user').length
  const compactions = chat.items.filter(i => i.kind === 'compact').length
  const context = chat.context
  const usage = usageRows(t, chat, data.usage)
  const instructions = Array.isArray(data.memory?.files)
    ? data.memory.files.filter(f => isObj(f) && f.exists === true && typeof f.path === 'string').map(f => tilde((f as Json).path as string))
    : undefined
  const autoMemory = isObj(data.memory?.auto_memory) ? data.memory.auto_memory.enabled === true : undefined
  const memories = Array.isArray(data.memory?.memories) ? data.memory.memories.filter(m => isObj(m) && m.name !== 'MEMORY.md').length : 0
  const env = chat.env
  const agents = Object.values(agentTasks(chat.tasks))
  const { terminals, monitors, background } = groups
  const running = runningCount(agents) + runningCount(terminals) + runningCount(monitors) + runningCount(background)
  const pct = chat.contextPercent === undefined ? undefined : Math.round(chat.contextPercent)
  const suggestCompact = !!onCompact && pct !== undefined && pct >= SUGGEST_COMPACT_PERCENT
  const account = accountText(t, env, webAccountSource)
  const mcp = env.mcpServers
  const roundsText = `${t('roundsValue', { n: String(rounds) })}${compactions ? t('compactedTimes', { n: String(compactions) }) : ''}`
  const todosText = todos.length
    ? t('todosDone', { done: String(todos.filter(x => x.status === 'completed').length), total: String(todos.length) })
    : t('none')
  return (
    <div className="status-pane">
      <div className="status-top">
        <div className="st-state">
          <span className={`dot ${chat.busy ? 'running' : 'idle'}`} />
          <b>{statusText}</b>
          <small>{roundsText}</small>
        </div>
        <div className="st-model">
          {[modelName(chat.model, models) ?? '—', chat.effort, t(modeOf(chat.permissionMode).labelKey)].filter(Boolean).join(' · ')}
        </div>
        <div className="usage">
          <div className="ulabel">
            <b>
              {t('contextGroup')} {context ? `${shortTokens(context.total)} / ${shortTokens(context.max)}` : ''}
            </b>
            <span className="mono">{pct === undefined ? '—' : `${pct}%`}</span>
          </div>
          <div className="bar">
            <i style={{ width: `${Math.min(100, pct ?? 0)}%` }} />
          </div>
          {(context || suggestCompact || onInspectContext) && (
            <div className="st-compact">
              {context && (
                <small>
                  {context.autoCompact && context.threshold !== undefined
                    ? compactHint(t, context.total, context.threshold, shortTokens)
                    : `${t('autoCompactLabel')} ${t('off')}`}
                </small>
              )}
              {(suggestCompact || onInspectContext) && (
                <span className="st-compact-btns">
                  {suggestCompact && (
                    <button type="button" className="btn" disabled={isCompactPending(chat)} onClick={onCompact}>
                      {t('compactNow')}
                    </button>
                  )}
                  {onInspectContext && (
                    <button type="button" className="btn" data-inspect-context onClick={onInspectContext}>
                      {t('ctxAnalyzeBtn')}
                    </button>
                  )}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      {usage.rows.length > 0 && (
        <Section title={t('usageGroup')} summary={usage.cost} open>
          <Kv rows={usage.rows} />
        </Section>
      )}
      <Section title={t('backgroundGroup')} summary={running ? t('nRunning', { n: String(running) }) : t('none')} open>
        <table className="utable status-bg-table">
          <thead>
            <tr>
              <th>{t('bgColType')}</th>
              <th>{t('bgColRunning')}</th>
              <th>{t('bgColTotal')}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{t('sideAgents')}</td>
              <td>{runningCount(agents)}</td>
              <td>{agents.length}</td>
            </tr>
            <tr>
              <td>{t('sideTerminals')}</td>
              <td>{runningCount(terminals)}</td>
              <td>{terminals.length}</td>
            </tr>
            <tr>
              <td>{t('sideMonitor')}</td>
              <td>{runningCount(monitors)}</td>
              <td>{monitors.length}</td>
            </tr>
            <tr>
              <td>{t('sideBgShort')}</td>
              <td>{runningCount(background)}</td>
              <td>{background.length}</td>
            </tr>
          </tbody>
        </table>
      </Section>
      <Section title={t('goalsGroup')} summary={chat.goal ? chat.goal.condition : todosText}>
        <Kv
          rows={[
            [
              t('goalLabel'),
              chat.goal ? `${chat.goal.condition} · ${t('nChecks', { n: String(chat.goal.iterations) })}` : t('none'),
            ],
            [t('todosLabel'), todosText],
          ]}
        />
      </Section>
      <Section title={t('sessionGroup')} summary={title}>
        <Kv
          rows={[
            [t('nameLabel'), title],
            ['ID', <SessionIdValue id={sessionId} t={t} />],
            ...(chat.sshHost ? [[t('tipSshHost'), <span className="mono">{chat.sshHost}</span>] as [string, ReactNode]] : []),
            [t('workDir'), <span className="mono">{tilde(cwd)}</span>],
            ...(peer ? [[t('peerAddressLabel'), <SessionIdValue id={peer} t={t} />] as [string, ReactNode]] : []),
            [t('roundsLabel'), roundsText],
            ...(chat.startedAt !== undefined ? [[t('startedLabel'), startedText(chat.startedAt, t)] as [string, ReactNode]] : []),
            ...(context ? [[t('autoCompactLabel'), t(context.autoCompact ? 'on' : 'off')] as [string, ReactNode]] : []),
          ]}
        />
      </Section>
      <Section title={t('envGroup')} summary={account}>
        <Kv
          rows={[
            ...(env.version ? [[t('versionLabel'), <span className="mono">{env.version}</span>] as [string, ReactNode]] : []),
            ...(account ? [[t('accountLabel'), account] as [string, ReactNode]] : []),
            ...(peers
              ? [
                  [
                    t('peersLabel'),
                    peers.length ? (
                      <div className="peers">
                        {peers.map(p => (
                          <div key={p.address}>
                            <span>
                              {p.name} <small>[{p.ref}]{p.status ? ` · ${p.status}` : ''}</small>
                            </span>
                            <SessionIdValue id={p.address} t={t} />
                          </div>
                        ))}
                      </div>
                    ) : (
                      t('none')
                    ),
                  ] as [string, ReactNode],
                ]
              : []),
            ...connectionRows(data.status).map(
              ([label, value]) => [label, <span className="mono">{value}</span>] as [string, ReactNode],
            ),
            ...(mcp
              ? [
                  [
                    'MCP',
                    t('connectedOf', {
                      n: String(mcp.filter(m => m.status === 'connected').length),
                      total: String(mcp.length),
                    }),
                  ] as [string, ReactNode],
                ]
              : []),
            ...(instructions?.length
              ? [[t('instructionsLabel'), instructions.join(' · ')] as [string, ReactNode]]
              : []),
            ...(autoMemory !== undefined
              ? [[t('memoryLabel'), autoMemory ? t('memoryOn', { n: String(memories) }) : t('memoryOff')] as [string, ReactNode]]
              : []),
            ...(data.sandbox
              ? [[t('sandboxLabel'), data.sandbox.enabled === true ? t('sandboxOn') : t('sandboxOff')] as [string, ReactNode]]
              : []),
            ...(env.hooks
              ? [
                  [
                    'Hooks',
                    `${env.hooks.length}${env.hooks.length ? `（${[...new Set(env.hooks.map(h => h.event))].join(', ')}）` : ''}`,
                  ] as [string, ReactNode],
                ]
              : []),
          ]}
        />
      </Section>
    </div>
  )
}

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
const dirName = (path: string) => path.slice(0, Math.max(0, path.length - baseName(path).length - 1))

export function FilesPane({
  t,
  chat,
  files: providedFiles,
  cwd: explicitCwd,
  current,
  onOpen,
  onRevealInWorkspace,
}: {
  t: T
  chat: SessionChat
  files?: SessionFile[]
  cwd?: string
  current?: string
  onOpen: (path: string) => void
  onRevealInWorkspace?: (path: string) => void
}) {
  const cwd = explicitCwd ?? chat.cwd ?? chat.workDir
  const files = useMemo(
    () => providedFiles ?? sessionFiles(chat.items, cwd),
    [providedFiles, chat.items, cwd],
  )
  const currentKey = current ? canonicalFileKey(current) : undefined
  if (!files.length) return <p className="note">{t('noFiles')}</p>
  return (
    <div className="filelist" style={{ maxHeight: 'none' }}>
      {files.map(f => {
        const canLocate = Boolean(onRevealInWorkspace && workspaceRelativePath(f.path, cwd))
        return (
          <div className="filerow-wrap" key={f.path}>
            <button
              type="button"
              className="filerow"
              aria-current={currentKey !== undefined && canonicalFileKey(f.path) === currentKey}
              title={f.path}
              onClick={() => onOpen(f.path)}
            >
              <span className="ficon">
                <FileIcon name={baseName(f.path)} size={18} />
              </span>
              <span className="fn">
                <b>{baseName(f.path)}</b>
                <small className="mono">{dirName(f.path)}</small>
              </span>
              <span className="fmeta">
                <span className={`tag src-${f.source}`}>{t(f.source)}</span>
              </span>
            </button>
            {canLocate && (
              <button
                type="button"
                className="filerow-locate"
                aria-label={t('locateInWorkspace')}
                title={t('locateInWorkspace')}
                onClick={() => onRevealInWorkspace?.(f.path)}
              >
                <LocateIcon size={13} />
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** The right column on desktop and the existing bottom sheet on a phone. */
export function DetailPanel({ t, open, onClose, children }: { t: T; open: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <aside className={`side${open ? ' open' : ''}`} aria-label={t('panel')}>
      <div className="sheet-head">
        <span>{t('panel')}</span>
        <button className="btn" type="button" onClick={onClose}>{t('close')}</button>
      </div>
      {children}
    </aside>
  )
}

/** A selected project has its own root only before a coordinator session is selected. */
export function ProjectWorkspacePanel({
  projectId,
  t,
  open,
  desktopOpen = true,
  onClose,
}: {
  projectId: string
  t: T
  open: boolean
  desktopOpen?: boolean
  onClose: () => void
}) {
  const compact = useCompactDetailPanel()
  const [expanded, setExpanded] = useState(false)
  return (
    <DetailPanel t={t} open={open} onClose={onClose}>
      <div className="pane">
        <details onToggle={event => setExpanded(event.currentTarget.open)}>
          <summary data-workspace-summary>{t('workspaceFilesTab')}</summary>
          <WorkspaceFiles scope={{ kind: 'project', id: projectId }} active={expanded && (compact ? open : desktopOpen)} t={t} />
        </details>
      </div>
    </DetailPanel>
  )
}

export type TabCatalogItem<Id extends string> = {
  id: Id
  icon: string
  label: string
  count?: number
}

export function NewTabPicker<Id extends string>({
  t,
  items,
  openIds,
  onPick,
}: {
  t: T
  items: readonly TabCatalogItem<Id>[]
  openIds: ReadonlySet<string>
  onPick: (id: Id) => void
}) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = q ? items.filter(x => x.label.toLowerCase().includes(q) || x.id.toLowerCase().includes(q)) : items
  return (
    <div className="nt-pane">
      <input
        className="nt-search"
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder={t('searchTabsPh')}
        aria-label={t('searchTabsPh')}
      />
      <div className="nt-list">
        {shown.map(item => (
          <button key={item.id} type="button" className="nt-item" onClick={() => onPick(item.id)}>
            <span className="nt-ico" aria-hidden="true">
              {item.icon}
            </span>
            <span className="nt-lbl">{item.label}</span>
            {!!item.count && <span className="count">{item.count}</span>}
            {openIds.has(item.id) && <small className="nt-open">{t('tabAlreadyOpen')}</small>}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Editable right tabs: Status, Files, Workspace (when supported), Agent/Worker (pinned in coordinator), Terminal, runtime tabs and Mods. */
export function SidePanel({
  t,
  open,
  desktopOpen = true,
  tab: requestedTab,
  tabRequest,
  setTab,
  workspaceTreeSupported,
  previewOrigins,
  fallbackCwd,
  sessionId,
  chat,
  title,
  models,
  statusText,
  webAccountSource,
  currentFile,
  agentsView,
  setAgentsView,
  workflowId,
  setWorkflowId,
  onOpenFile,
  onRevealInWorkspace,
  workspaceReveal,
  browserRequest,
  mcpAppRequest,
  control,
  onMcpSendMessage,
  onMcpUpdateModelContext,
  onStopTask,
  onSendTask,
  agentInput,
  onRequest,
  onStatusRequest,
  onCompact,
  onRefreshContext,
  todos = [],
  onModsRequest,
  onModCanvas,
  canvasMod,
  tmuxSelection,
  sessionFileList,
  onCloseTmux,
  onClose,
}: {
  t: T
  open: boolean
  desktopOpen?: boolean
  tab: SideTab
  tabRequest?: number
  setTab: (tab: SideTab) => void
  workspaceTreeSupported?: boolean
  previewOrigins?: readonly string[]
  fallbackCwd?: string
  sessionId: string
  chat: SessionChat
  title: string
  models: ModelOption[]
  statusText: string
  webAccountSource?: string
  currentFile?: string
  agentsView: AgentsView
  setAgentsView: (view: AgentsView) => void
  workflowId?: string
  setWorkflowId: (id: string | undefined) => void
  onOpenFile: (path: string) => void
  onRevealInWorkspace?: (path: string) => void
  workspaceReveal?: { path: string; seq: number }
  browserRequest?: BrowserOpenRequest
  mcpAppRequest?: McpAppOpenRequest
  control?: Control
  onMcpSendMessage?: (text: string) => void
  onMcpUpdateModelContext?: (key: string, value: string | undefined) => void
  onStopTask: (id: string) => void
  onSendTask: (id: string, text: string, pick: AgentPick) => Promise<void>
  /** The palette, files, mode and model an agent's input box shares with the session's. */
  agentInput: AgentInput
  /** A control request to the session; Status reads usage, memory and sandbox with it. */
  onStatusRequest?: HostRequest
  /** Sends `/compact`; Status shows the button once the context passes SUGGEST_COMPACT_PERCENT. */
  onCompact?: () => void
  onRefreshContext?: () => void
  todos?: Todo[]
  onRequest: HostRequest
  /** The Mods remote UI requests (render, press…) of this session. */
  onModsRequest: HostRequest
  onModCanvas: (pane: ModPane) => void
  /** The pane shown on the canvas now, drawn there instead of here. */
  canvasMod?: string
  tmuxSelection?: TmuxSelection
  sessionFileList?: SessionFile[]
  onCloseTmux: () => void
  onClose: () => void
}) {
  const tmux = useMemo(
    () => selectedTmuxTool(sessionId, chat.items, tmuxSelection),
    [sessionId, chat.items, tmuxSelection],
  )
  const compact = useCompactDetailPanel()
  const [tabStateBySession, setTabStateBySession] = useState<Record<string, { opened: string[]; closed: string[] }>>({})
  const lastReqRef = useRef<{ sessionId: string; req: number }>({ sessionId, req: tabRequest ?? 0 })
  useEffect(() => {
    const req = tabRequest ?? 0
    if (lastReqRef.current.sessionId === sessionId && lastReqRef.current.req === req) return
    lastReqRef.current = { sessionId, req }
    if (requestedTab === 'new') return
    setTabStateBySession(prev => {
      const cur = prev[sessionId] ?? { opened: [], closed: [] }
      const closed = cur.closed.filter(id => id !== requestedTab)
      const opened = cur.opened.includes(requestedTab) ? cur.opened : [...cur.opened, requestedTab]
      if (closed.length === cur.closed.length && opened.length === cur.opened.length) return prev
      return { ...prev, [sessionId]: { opened, closed } }
    })
  }, [sessionId, tabRequest, requestedTab])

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
  const baseTab: SideTab =
    requestedTab === 'workspace' && !workspaceTreeSupported ? 'status' : requestedTab
  const chatCwd = chat.cwd ?? chat.workDir ?? fallbackCwd
  const startupCwd = chat.workDir ?? chat.cwd ?? fallbackCwd
  const resolvedFiles = useMemo(
    () => sessionFileList ?? sessionFiles(chat.items, chatCwd),
    [sessionFileList, chat.items, chatCwd],
  )
  const files = resolvedFiles.length
  const agents = Object.keys(agentTasks(chat.tasks)).length
  const bg = useBackground(sessionId, chat.tasks, ['terminals', 'monitor', 'bg'].includes(baseTab), onRequest)
  const { terminals, monitors, background } = bg.groups
  const used = useMemo(() => usedPanes(chat.tasks, chat.items, bg.groups), [chat.tasks, chat.items, bg.groups])

  const sessState = tabStateBySession[sessionId] ?? { opened: [], closed: [] }
  const closedSet = new Set(sessState.closed)
  const openedSet = new Set(sessState.opened)
  const isCoordinator = chat.coordinatorMode === true
  const modCount = chat.mods.panes.length || Object.keys(chat.mods.status).length

  const rawTabs: (DetailTabItem<SideTab> & { defaultOpen?: boolean; usedOpen?: boolean; icon: string })[] = [
    ...(isCoordinator
      ? [{ id: 'agents' as SideTab, label: t('pvTasks'), count: agents, pinned: true, closable: false, defaultOpen: true, icon: '◈' }]
      : []),
    { id: 'status', label: t('sideStatus'), closable: true, defaultOpen: true, icon: '◎' },
    { id: 'context', label: t('sideContext'), closable: true, icon: '◔' },
    { id: 'files', label: t('sideFiles'), count: files, closable: true, defaultOpen: true, icon: '◫' },
    ...(workspaceTreeSupported
      ? [{ id: 'workspace' as SideTab, label: t('workspaceFilesTab'), closable: true, defaultOpen: true, icon: '⌗' }]
      : []),
    ...(!isCoordinator
      ? [{ id: 'agents' as SideTab, label: t('sideAgents'), count: agents, closable: true, defaultOpen: true, icon: '◈' }]
      : []),
    { id: 'terminal', label: t('sideUserTerminal'), closable: true, icon: '>_' },
    { id: 'browser', label: t('sideBrowser'), closable: true, icon: '⊕' },
    { id: 'mcp-app', label: t('sideMcpApps'), count: mcpAppCount || undefined, closable: true, usedOpen: mcpAppCount > 0, icon: '⊞' },
    { id: 'workflow', label: t('sideWorkflow'), closable: true, usedOpen: used.includes('workflow'), icon: '⇄' },
    { id: 'terminals', label: t('sideTerminals'), count: terminals.length, closable: true, usedOpen: used.includes('terminals'), icon: '▣' },
    { id: 'monitor', label: t('sideMonitor'), count: monitors.length, closable: true, usedOpen: used.includes('monitor'), icon: '◉' },
    { id: 'bg', label: t('sideBg'), count: background.length, closable: true, usedOpen: used.includes('bg'), icon: '⋯' },
    {
      id: 'mods',
      label: t('sideMods'),
      count: modCount || undefined,
      closable: true,
      usedOpen: modCount > 0,
      icon: '⧉',
    },
  ]

  const visibleTabs: DetailTabItem<SideTab>[] = rawTabs
    .filter(x => x.pinned || (!closedSet.has(x.id) && (x.defaultOpen || x.usedOpen || openedSet.has(x.id) || x.id === baseTab)))
    .map(x => ({ id: x.id, label: x.label, count: x.count, closable: x.closable, pinned: x.pinned }))

  const tabs: DetailTabItem<SideTab | 'tmux'>[] = tmux
    ? [...visibleTabs, { id: 'tmux', label: tmux.name, closable: false }]
    : visibleTabs

  const tab: SideTab | 'tmux' = tmux
    ? 'tmux'
    : baseTab === 'new' || tabs.length === 0
      ? 'new'
      : tabs.some(x => x.id === baseTab)
        ? baseTab
        : tabs[0]!.id

  const closeTab = (id: SideTab | 'tmux') => {
    if (id === 'tmux' || id === 'new') return
    if (id === 'agents' && isCoordinator) return
    const idx = visibleTabs.findIndex(x => x.id === id)
    const remaining = visibleTabs.filter(x => x.id !== id)
    setTabStateBySession(prev => {
      const cur = prev[sessionId] ?? { opened: [], closed: [] }
      return {
        ...prev,
        [sessionId]: {
          opened: cur.opened.filter(x => x !== id),
          closed: cur.closed.includes(id) ? cur.closed : [...cur.closed, id],
        },
      }
    })
    if (remaining.length === 0) {
      onClose()
      return
    }
    if (tab === id) {
      setTab(remaining[Math.min(Math.max(0, idx), remaining.length - 1)]!.id)
    }
  }

  const pickTab = (id: SideTab) => {
    if (id === 'new') return
    setTabStateBySession(prev => {
      const cur = prev[sessionId] ?? { opened: [], closed: [] }
      return {
        ...prev,
        [sessionId]: {
          opened: cur.opened.includes(id) ? cur.opened : [...cur.opened, id],
          closed: cur.closed.filter(x => x !== id),
        },
      }
    })
    setTab(id)
    if (id === 'agents') setAgentsView({ kind: 'tree' })
  }

  const catalog: TabCatalogItem<SideTab>[] = rawTabs.map(({ id, icon, label, count }) => ({
    id,
    icon,
    label,
    count,
  }))
  const openIds = new Set<string>(visibleTabs.map(x => x.id))
  const terminalOpen = visibleTabs.some(x => x.id === 'terminal')
  const browserOpen = visibleTabs.some(x => x.id === 'browser')
  const mcpAppOpen = visibleTabs.some(x => x.id === 'mcp-app')
  const modsOpen = visibleTabs.some(x => x.id === 'mods') || chat.mods.panes.length > 0
  const workspaceOpen = visibleTabs.some(x => x.id === 'workspace')

  return (
    <DetailPanel t={t} open={open} onClose={onClose}>
      <div className="side-tabs-bar">
        <DetailTabs
          panelId="chat-details"
          label={t('panel')}
          tabs={tabs}
          selected={tab}
          onSelect={id => {
            if (id === 'tmux') return
            setTab(id)
            if (id === 'agents') setAgentsView({ kind: 'tree' })
          }}
          onCloseTab={closeTab}
          onAddTab={() => setTab('new')}
          closeLabel={name => t('closeTab', { name })}
          addLabel={t('searchTabsPh')}
          addActive={tab === 'new'}
        />
        <button
          type="button"
          className="side-collapse"
          aria-label={t('closePanel')}
          title={t('closePanel')}
          onClick={onClose}
        >
          »
        </button>
      </div>
      <div className="pane" id="chat-details" role="tabpanel" aria-labelledby={`chat-details-${tab}`} tabIndex={0}>
        {tmux && <TmuxDetails key={tmux.id} block={tmux} t={t} onClose={onCloseTmux} />}
        {tab === 'new' && <NewTabPicker t={t} items={catalog} openIds={openIds} onPick={pickTab} />}
        {tab === 'status' && (
          <StatusPane
            t={t}
            chat={chat}
            title={title}
            sessionId={sessionId}
            models={models}
            statusText={statusText}
            webAccountSource={webAccountSource}
            todos={todos}
            request={onStatusRequest}
            groups={bg.groups}
            onCompact={onCompact}
            onInspectContext={() => pickTab('context')}
          />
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
            files={resolvedFiles}
            current={currentFile}
            onOpen={onOpenFile}
            onRevealInWorkspace={onRevealInWorkspace}
          />
        )}
        {workspaceTreeSupported && workspaceOpen && (
          <WorkspaceFiles
            scope={{ kind: 'session', id: sessionId }}
            sessionMode={chat.mode}
            activityKey={workspaceActivityKey(chat)}
            cwd={startupCwd}
            onOpenFile={onOpenFile}
            revealPath={workspaceReveal?.path}
            revealSeq={workspaceReveal?.seq}
            active={tab === 'workspace' && (compact ? open : desktopOpen)}
            t={t}
          />
        )}
        {terminalOpen && (
          <div className="web-term-slot" hidden={tab !== 'terminal'}>
            <WebTerminal
              active={tab === 'terminal' && (compact ? open : desktopOpen)}
              sessionId={sessionId}
              cwd={chatCwd}
              t={t}
            />
          </div>
        )}
        {browserOpen && (
          <div className="builtin-browser-slot" hidden={tab !== 'browser'}>
            <BuiltinBrowser
              id={`side:${sessionId}`}
              active={tab === 'browser' && (compact ? open : desktopOpen)}
              previewOrigins={previewOrigins}
              openRequest={browserRequest}
              t={t}
            />
          </div>
        )}
        {tab === 'agents' && (
          <AgentsTab
            sessionId={sessionId}
            tasks={chat.tasks}
            items={chat.items}
            busy={chat.busy}
            view={agentsView}
            setView={setAgentsView}
            onWorkflow={id => {
              setWorkflowId(id)
              pickTab('workflow')
            }}
            onStop={onStopTask}
            onSend={onSendTask}
            input={agentInput}
            t={t}
          />
        )}
        {tab === 'workflow' && (
          <WorkflowTab
            sessionId={sessionId}
            tasks={chat.tasks}
            selectedId={workflowId}
            setSelectedId={setWorkflowId}
            onStop={onStopTask}
            t={t}
          />
        )}
        {tab === 'terminals' && (
          <TerminalsPane
            t={t}
            tasks={chat.tasks}
            groups={bg.groups}
            details={bg.details}
            screens={bg.screens}
            refreshScreen={bg.refreshScreen}
            request={onRequest}
            onStop={onStopTask}
          />
        )}
        {tab === 'monitor' && (
          <MonitorPane t={t} tasks={chat.tasks} groups={bg.groups} details={bg.details} onStop={onStopTask} />
        )}
        {mcpAppOpen && (
          <div className="mcp-app-slot" hidden={tab !== 'mcp-app'}>
            <McpAppsPane
              sessionId={sessionId}
              active={tab === 'mcp-app' && (compact ? open : desktopOpen)}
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
        {/* Mounted while hidden so Mod clients keep state across tab switches. */}
        {modsOpen && (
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
        {tab === 'bg' && (
          <BackgroundPane t={t} tasks={chat.tasks} groups={bg.groups} details={bg.details} onStop={onStopTask} />
        )}
      </div>
    </DetailPanel>
  )
}

function TmuxDetails({ block, t, onClose }: { block: Extract<Block, { kind: 'tool' }>; t: T; onClose: () => void }) {
  const { action, target, status, snapshot, text, json, sentInput, launch } = tmuxCall(block)
  return (
    <section className="tmux-details" data-tool-use-id={block.id}>
      <header>
        <b>{[action ?? block.name, target].filter(Boolean).join(' · ')}</b>
        <button className="btn" type="button" onClick={onClose}>{t('close')}</button>
      </header>
      {launch && (
        <>
          <div>{t('toolInput')}</div>
          <pre className="tmux-input" tabIndex={0}>{[launch.command, launch.cwd && `cwd: ${launch.cwd}`].filter(Boolean).join('\n')}</pre>
        </>
      )}
      {sentInput && (
        <>
          <div>{t(status === 'sent' ? 'tmuxSentInput' : 'toolInput')}</div>
          <pre className="tmux-input" tabIndex={0}>{sentInput.text}
            {sentInput.text !== undefined && sentInput.keys.length > 0 && '\n'}
            {sentInput.keys.map((key, i) => <kbd key={i}>{i > 0 && ' · '}{key}</kbd>)}
          </pre>
        </>
      )}
      {snapshot ? (
        <>
          <div>{t('tmuxPaneSnapshot')}</div>
          <pre className="screen" tabIndex={0}>{snapshot}</pre>
        </>
      ) : text ? (
        <pre className="screen" tabIndex={0}>{text}</pre>
      ) : <p className="note">{t(block.result === undefined ? 'tmuxNoResult' : 'tmuxNoSnapshot')}</p>}
      {json !== undefined && (
        <details>
          <summary>{t('tmuxResultJson')}</summary>
          <pre className="tmux-json" tabIndex={0}>{json}</pre>
        </details>
      )}
    </section>
  )
}
