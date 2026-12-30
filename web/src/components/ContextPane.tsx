import { useEffect, useMemo, useRef, useState } from 'react'
import { isFinished } from '../agents'
import { tilde } from '../files'
import {
  addUsage,
  type ContextDetail,
  type ContextUsage,
  isCompactPending,
  type ModelOption,
  type Usage,
  usageTotal,
} from '../protocol'
import type { SessionChat } from '../store'
import { agentTasks } from './Agents'
import { shortTokens } from './Composer'
import { Dialog } from './Dialog'
import { modelName } from './Message'
import { compactHint, formatElapsed, type T } from './ui'

export type EntityKey = 'system' | 'memory' | 'builtinTools' | 'mcp' | 'skillsAgents' | 'messages'

const ENTITY_COLOR: Record<EntityKey, string> = {
  system: 'var(--s1)',
  messages: 'var(--s2)',
  builtinTools: 'var(--s3)',
  skillsAgents: 'var(--s4)',
  mcp: 'var(--s5)',
  memory: 'var(--s6)',
}

const READ_TOOLS = new Set(['Read', 'FileRead', 'Glob', 'Grep', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'Recall'])
const WRITE_TOOLS = new Set(['Edit', 'FileEdit', 'Write', 'FileWrite', 'NotebookEdit', 'apply_patch', 'Remember'])
const EXEC_TOOLS = new Set(['Bash', 'Tmux', 'Terminal', 'Monitor', 'REPL', 'TaskStop'])

type Slice = {
  key: EntityKey
  label: string
  tokens: number
  pctWindow: number
  pctUsed: number
  color: string
}

type DrillRow = {
  key: string
  name: string
  meta?: string
  badge?: string
  badgeMuted?: boolean
  tokens: number
}

type DrillGroup = {
  key: EntityKey
  label: string
  color: string
  tokens: number
  pctUsed: number
  count?: number
  rows: DrillRow[]
}

type TurnPoint = {
  turn: number
  promptTokens: number
  cacheRead: number
  outputTokens: number
  tools: number
  thinkingMs: number
  compacted?: boolean
}

const fmtPct = (ratio: number) => {
  const pct = ratio * 100
  if (pct <= 0) return '0%'
  if (pct < 1) return `${pct.toFixed(1)}%`
  return `${pct >= 10 ? pct.toFixed(1) : pct.toFixed(1)}%`
}

function summarizeChat(chat: SessionChat) {
  let turns = 0
  let replies = 0
  let steps = 0
  let compactions = 0
  let toolCalls = 0
  let toolErrors = 0
  let thinkingBlocks = 0
  let textBlocks = 0
  let thinkingMs = 0
  let readOps = 0
  let writeOps = 0
  let execOps = 0
  let netOps = 0
  let cumulativeUsage: Usage | undefined
  const toolCounts = new Map<string, number>()
  const trajectory: TurnPoint[] = []
  let pendingCompact = false

  for (const item of chat.items) {
    if (item.kind === 'user') {
      turns += 1
    } else if (item.kind === 'compact') {
      compactions += 1
      pendingCompact = true
    } else if (item.kind === 'assistant') {
      replies += 1
      const u = item.turnUsage ?? item.usage
      cumulativeUsage = addUsage(cumulativeUsage, u)
      let turnTools = 0
      let turnThinkMs = 0
      for (const b of item.blocks) {
        steps += 1
        if (b.kind === 'tool') {
          toolCalls += 1
          turnTools += 1
          if (b.isError) toolErrors += 1
          toolCounts.set(b.name, (toolCounts.get(b.name) ?? 0) + 1)
          if (READ_TOOLS.has(b.name)) readOps += 1
          else if (WRITE_TOOLS.has(b.name)) writeOps += 1
          else if (EXEC_TOOLS.has(b.name)) execOps += 1
          else netOps += 1
        } else if (b.kind === 'thinking') {
          thinkingBlocks += 1
          if (typeof b.ms === 'number' && b.ms > 0) {
            thinkingMs += b.ms
            turnThinkMs += b.ms
          }
        } else if (b.kind === 'text') {
          textBlocks += 1
        }
      }
      if (u || turnTools > 0 || turnThinkMs > 0) {
        trajectory.push({
          turn: Math.max(1, turns || trajectory.length + 1),
          promptTokens: u ? u.input + u.cacheWrite + u.cacheRead : 0,
          cacheRead: u?.cacheRead ?? 0,
          outputTokens: u?.output ?? 0,
          tools: turnTools,
          thinkingMs: turnThinkMs,
          ...(pendingCompact && { compacted: true }),
        })
        pendingCompact = false
      }
    }
  }

  const agents = Object.values(agentTasks(chat.tasks))
  const runningAgents = agents.filter(a => !isFinished(a)).length
  const sortedToolFreq = [...toolCounts.entries()].sort((a, b) => b[1] - a[1])

  return {
    turns,
    replies,
    steps,
    compactions,
    toolCalls,
    toolErrors,
    thinkingBlocks,
    textBlocks,
    thinkingMs,
    readOps,
    writeOps,
    execOps,
    netOps,
    cumulativeUsage,
    toolCounts,
    sortedToolFreq,
    trajectory: trajectory.slice(-24),
    agentTotal: agents.length,
    runningAgents,
  }
}

function buildBreakdown(
  t: T,
  context: ContextUsage | undefined,
  detail: ContextDetail | undefined,
  toolCounts: Map<string, number>,
): {
  slices: Slice[]
  freeTokens: number
  bufferTokens: number
  deferredCount: number
  injectionCount: number
  groups: DrillGroup[]
  topTools: { name: string; callTokens: number; resultTokens: number; total: number; calls: number }[]
} {
  const max = Math.max(1, context?.max ?? 1)
  const cats = detail?.categories ?? []
  const byId = (ids: string[]) =>
    cats
      .filter(c => ids.includes(c.id) && c.kind === 'used' && !c.isDeferred)
      .reduce((s, c) => s + c.tokens, 0)

  const hasCats = cats.some(c => c.kind === 'used')
  const sysTok = hasCats ? byId(['system_prompt']) : (context?.system ?? 0)
  const memTok = hasCats ? byId(['memory_files']) : 0
  const builtinTok = hasCats ? byId(['system_tools']) : (context?.tools ?? 0)
  const mcpTok = hasCats ? byId(['mcp_tools', 'mcp_instructions']) : 0
  const skillAgentTok = hasCats ? byId(['skills', 'custom_agents']) : 0
  const msgTok = hasCats ? byId(['messages']) : (context?.messages ?? 0)

  const usedSum = Math.max(1, sysTok + memTok + builtinTok + mcpTok + skillAgentTok + msgTok)
  const rawBuffer = cats.filter(c => c.kind === 'buffer').reduce((s, c) => s + c.tokens, 0)
  const bufferTokens =
    rawBuffer > 0
      ? rawBuffer
      : context?.autoCompact && context.threshold !== undefined
        ? Math.max(0, context.max - context.threshold)
        : 0
  const rawFree = cats.filter(c => c.kind === 'free').reduce((s, c) => s + c.tokens, 0)
  const freeTokens =
    rawFree > 0 ? rawFree : Math.max(0, (context?.max ?? 0) - (context?.total ?? 0) - bufferTokens)

  const deferredCount =
    (detail?.deferredBuiltinTools.filter(x => !x.isLoaded).length ?? 0) +
    (detail?.mcpTools.filter(x => !x.isLoaded).length ?? 0)
  const injectionCount =
    (detail?.memoryFiles.length ?? 0) +
    (detail?.mcpInstructions.length ?? 0) +
    (detail?.messageBreakdown?.attachmentsByType.length ?? 0)

  const entries: [EntityKey, string, number][] = [
    ['system', t('ctxCatSystem'), sysTok],
    ['memory', t('ctxCatMemory'), memTok],
    ['builtinTools', t('ctxCatBuiltinTools'), builtinTok],
    ['mcp', t('ctxCatMcp'), mcpTok],
    ['skillsAgents', t('ctxCatSkillsAgents'), skillAgentTok],
    ['messages', t('ctxCatMessages'), msgTok],
  ]

  const slices: Slice[] = entries
    .filter(([, , tok]) => tok > 0)
    .map(([key, label, tokens]) => ({
      key,
      label,
      tokens,
      pctWindow: tokens / max,
      pctUsed: tokens / usedSum,
      color: ENTITY_COLOR[key],
    }))

  const sysRows: DrillRow[] = (detail?.systemPromptSections ?? []).map(s => ({
    key: `sp:${s.name}`,
    name: s.name,
    tokens: s.tokens,
  }))

  const memRows: DrillRow[] = (detail?.memoryFiles ?? []).map(m => ({
    key: `mem:${m.path}`,
    name: tilde(m.path),
    meta: m.type || undefined,
    tokens: m.tokens,
  }))

  const builtinRows: DrillRow[] = [
    ...(detail?.systemTools ?? []).map(tool => ({
      key: `st:${tool.name}`,
      name: tool.name,
      badge: t('ctxLoadedBadge'),
      tokens: tool.tokens,
    })),
    ...(detail?.deferredBuiltinTools ?? []).map(tool => ({
      key: `dt:${tool.name}`,
      name: tool.name,
      badge: t(tool.isLoaded ? 'ctxLoadedBadge' : 'ctxDeferredBadge'),
      badgeMuted: !tool.isLoaded,
      tokens: tool.tokens,
    })),
  ].sort((a, b) => b.tokens - a.tokens)

  const mcpRows: DrillRow[] = [
    ...(detail?.mcpInstructions ?? []).map(m => ({
      key: `mcpi:${m.serverName}`,
      name: `${m.serverName} (instructions)`,
      meta: m.serverName,
      tokens: m.tokens,
    })),
    ...(detail?.mcpTools ?? []).map(m => ({
      key: `mcpt:${m.serverName}:${m.name}`,
      name: m.name.replace(/^mcp__[^_]+__/, ''),
      meta: m.serverName,
      badge: t(m.isLoaded ? 'ctxLoadedBadge' : 'ctxDeferredBadge'),
      badgeMuted: !m.isLoaded,
      tokens: m.tokens,
    })),
  ].sort((a, b) => b.tokens - a.tokens)

  const skillAgentRows: DrillRow[] = [
    ...(detail?.agents ?? []).map(a => ({
      key: `ag:${a.agentType}`,
      name: a.agentType,
      meta: `agent · ${a.source}`,
      tokens: a.tokens,
    })),
    ...(detail?.skills?.items ?? []).map(s => ({
      key: `sk:${s.name}`,
      name: s.name,
      meta: s.source,
      tokens: s.tokens,
    })),
  ].sort((a, b) => b.tokens - a.tokens)

  const mb = detail?.messageBreakdown
  const msgRows: DrillRow[] = mb
    ? [
        ...(
          [
            ['user', t('ctxMsgUser'), mb.userMessageTokens],
            ['assistant', t('ctxMsgAssistant'), mb.assistantMessageTokens],
            ['toolCalls', t('ctxMsgToolCalls'), mb.toolCallTokens],
            ['toolResults', t('ctxMsgToolResults'), mb.toolResultTokens],
            ...(mb.attachmentsByType.length === 0
              ? ([['attachments', t('ctxMsgAttachments'), mb.attachmentTokens]] as const)
              : []),
            ['other', t('ctxMsgOther'), mb.unattributedTokens],
          ] as const
        )
          .filter(([, , tok]) => tok > 0)
          .map(([k, name, tokens]) => ({ key: `mb:${k}`, name, tokens })),
        ...mb.attachmentsByType.map(a => ({
          key: `att:${a.name}`,
          name: a.name,
          meta: t('ctxMsgAttachments'),
          tokens: a.tokens,
        })),
      ]
    : []

  const rowMap: Record<EntityKey, { rows: DrillRow[]; count?: number }> = {
    system: { rows: sysRows, count: sysRows.length || undefined },
    memory: { rows: memRows, count: memRows.length || undefined },
    builtinTools: { rows: builtinRows, count: builtinRows.length || undefined },
    mcp: { rows: mcpRows, count: mcpRows.length || undefined },
    skillsAgents: {
      rows: skillAgentRows,
      count: skillAgentRows.length || detail?.skills?.includedSkills || undefined,
    },
    messages: { rows: msgRows, count: msgRows.length || undefined },
  }

  const groups: DrillGroup[] = slices.map(s => ({
    key: s.key,
    label: s.label,
    color: s.color,
    tokens: s.tokens,
    pctUsed: s.pctUsed,
    count: rowMap[s.key].count,
    rows: rowMap[s.key].rows,
  }))

  const topTools = (mb?.toolCallsByType ?? [])
    .map(row => ({
      name: row.name,
      callTokens: row.callTokens,
      resultTokens: row.resultTokens,
      total: row.callTokens + row.resultTokens,
      calls: toolCounts.get(row.name) ?? 0,
    }))
    .filter(row => row.total > 0)
    .slice(0, 6)

  return { slices, freeTokens, bufferTokens, deferredCount, injectionCount, groups, topTools }
}

function DonutChart({
  items,
  totalLabel,
  subLabel,
  hovered,
  onHover,
}: {
  items: { key: string; label: string; value: number; share: number; color: string }[]
  totalLabel: string
  subLabel: string
  hovered?: string
  onHover?: (key: string | undefined) => void
}) {
  const r = 44
  const c = 2 * Math.PI * r
  const gap = items.length > 1 ? 2.2 : 0
  let offset = 0

  return (
    <svg className="ctx-donut-svg" viewBox="0 0 112 112" role="img" aria-label={`${totalLabel} ${subLabel}`}>
      <circle cx="56" cy="56" r={r} fill="none" stroke="var(--sunken)" strokeWidth="12" />
      {items.map(s => {
        const rawLen = s.share * c
        const len = Math.max(1.5, rawLen - gap)
        const dashOffset = -offset
        offset += rawLen
        const dimmed = hovered !== undefined && hovered !== s.key
        return (
          <circle
            key={s.key}
            cx="56"
            cy="56"
            r={r}
            fill="none"
            stroke={s.color}
            strokeWidth={hovered === s.key ? 14 : 12}
            strokeDasharray={`${len} ${Math.max(0, c - len)}`}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 56 56)"
            style={{ opacity: dimmed ? 0.35 : 1, transition: 'opacity .15s, stroke-width .15s', cursor: onHover ? 'pointer' : 'default' }}
            onMouseEnter={() => onHover?.(s.key)}
            onMouseLeave={() => onHover?.(undefined)}
          >
            <title>{`${s.label}: ${shortTokens(s.value)} (${fmtPct(s.share)})`}</title>
          </circle>
        )
      })}
      <text x="56" y="53" textAnchor="middle" className="ctx-donut-val">
        {totalLabel}
      </text>
      <text x="56" y="68" textAnchor="middle" className="ctx-donut-sub">
        {subLabel}
      </text>
    </svg>
  )
}

function ContextDashboardBody({
  t,
  chat,
  models,
  onRefresh,
  onCompact,
  onExpand,
}: {
  t: T
  chat: SessionChat
  models: ModelOption[]
  onRefresh?: () => void
  onCompact?: () => void
  onExpand?: () => void
}) {
  const [hovered, setHovered] = useState<EntityKey>()
  const [filter, setFilter] = useState('')
  const requestedDetailRef = useRef<unknown>(Symbol())
  const context = chat.context
  const detail = chat.contextDetail

  useEffect(() => {
    if (
      chat.mode === 'live' &&
      detail?.hasDetails !== true &&
      (chat.items.length > 0 || context !== undefined) &&
      requestedDetailRef.current !== detail
    ) {
      requestedDetailRef.current = detail
      onRefresh?.()
    }
  }, [chat.mode, detail, context, chat.items.length, onRefresh])

  const stats = useMemo(() => summarizeChat(chat), [chat.items, chat.tasks])
  const { slices, freeTokens, bufferTokens, deferredCount, injectionCount, groups, topTools } = useMemo(
    () => buildBreakdown(t, context, detail, stats.toolCounts),
    [t, context, detail, stats.toolCounts],
  )

  const sessionUsage = stats.cumulativeUsage ?? detail?.apiUsage
  const latestApi = detail?.apiUsage
  const promptTotal = sessionUsage ? sessionUsage.input + sessionUsage.cacheWrite + sessionUsage.cacheRead : 0
  const cacheHitPct = promptTotal > 0 && sessionUsage ? (sessionUsage.cacheRead / promptTotal) * 100 : undefined
  const totalSessionTokens = sessionUsage ? usageTotal(sessionUsage) : context?.total ?? 0

  const activeModel = modelName(detail?.model ?? chat.model, models) ?? detail?.model ?? chat.model ?? '—'
  const pct = context ? context.percent : chat.contextPercent
  const activeSlice = hovered ? slices.find(s => s.key === hovered) : undefined
  const maxToolTokens = Math.max(1, topTools[0]?.total ?? 1)
  const skillsVal = detail?.skills
    ? `${detail.skills.includedSkills}/${detail.skills.totalSkills}`
    : String(chat.commands.length)

  const blockTotal = Math.max(1, stats.thinkingBlocks + stats.textBlocks + stats.toolCalls)
  const activityItems = [
    { key: 'think', label: t('ctxThinkingBlocks', { n: String(stats.thinkingBlocks) }), value: stats.thinkingBlocks, share: stats.thinkingBlocks / blockTotal, color: 'var(--s6)' },
    { key: 'reply', label: t('ctxReplyBlocks', { n: String(stats.textBlocks) }), value: stats.textBlocks, share: stats.textBlocks / blockTotal, color: 'var(--s5)' },
    {
      key: 'tools',
      label: t('ctxToolBlocks', { ok: String(Math.max(0, stats.toolCalls - stats.toolErrors)), err: String(stats.toolErrors) }),
      value: stats.toolCalls,
      share: stats.toolCalls / blockTotal,
      color: 'var(--s3)',
    },
  ].filter(x => x.value > 0)

  const maxTurnTok = Math.max(1, ...stats.trajectory.map(pt => pt.promptTokens + pt.outputTokens))
  const needle = filter.trim().toLowerCase()
  const filteredGroups = useMemo(() => {
    if (!needle) return groups
    return groups
      .map(g => {
        const groupMatch = g.label.toLowerCase().includes(needle)
        const rows = groupMatch
          ? g.rows
          : g.rows.filter(r => r.name.toLowerCase().includes(needle) || r.meta?.toLowerCase().includes(needle))
        return groupMatch || rows.length > 0 ? { ...g, rows } : null
      })
      .filter((g): g is DrillGroup => g !== null)
  }, [groups, needle])

  const latestApiPrompt = latestApi ? latestApi.input + latestApi.cacheWrite + latestApi.cacheRead : 0

  return (
    <div className="ctx-host" data-context-inspector>
      <div className="ctx-pane">
        {/* Card 1: Top Overview KPIs + I/O Activity + Tool Frequency + Agent Formation */}
      <section className="ctx-card ctx-span-all">
        <header className="ctx-card-h">
          <b>{t('ctxOverview')}</b>
          <span className="ctx-head-meta">
            <span className="mono">{activeModel}</span>
            {chat.mode === 'live' && onRefresh && (
              <button type="button" className="ctx-mini-btn" onClick={onRefresh} title={t('ctxRefresh')} aria-label={t('ctxRefresh')}>
                ↻
              </button>
            )}
            {onExpand && (
              <button type="button" className="ctx-mini-btn" onClick={onExpand} title={t('ctxExpand')} aria-label={t('ctxExpand')}>
                ⤢
              </button>
            )}
          </span>
        </header>

        <div className="ctx-kpis">
          <div className="ctx-kpi">
            <span className="ctx-kpi-v">{stats.turns}</span>
            <span className="ctx-kpi-l">{t('ctxTurns')}</span>
          </div>
          <div className="ctx-kpi">
            <span className="ctx-kpi-v">{stats.steps}</span>
            <span className="ctx-kpi-l">{t('ctxSteps')}</span>
          </div>
          <div className="ctx-kpi">
            <span className="ctx-kpi-v">{skillsVal}</span>
            <span className="ctx-kpi-l">{t('ctxSkillsLoaded')}</span>
          </div>
          <div className="ctx-kpi">
            <span className="ctx-kpi-v">{stats.replies}</span>
            <span className="ctx-kpi-l">{t('ctxReplies')}</span>
          </div>
          <div className="ctx-kpi ctx-kpi-events">
            <span className="ctx-kpi-l">{t('ctxEvents')}</span>
            <span className="ctx-ev-row">
              <em className="ev-ok">{t('ctxEvInject', { n: String(injectionCount) })}</em>
              <i>/</i>
              <em className="ev-warn">{t('ctxEvCompact', { n: String(stats.compactions) })}</em>
              <i>/</i>
              <em className="ev-accent">{t('ctxEvDefer', { n: String(deferredCount) })}</em>
            </span>
          </div>
        </div>

        <div className="ctx-subgrid">
          <div className="ctx-subbox">
            <div className="ctx-sub-h">
              <span>{t('ctxIoTitle')}</span>
              <b className="ctx-num">{stats.turns + stats.toolCalls}</b>
            </div>
            <div className="ctx-pills">
              <span className="ctx-pill">
                <i className="ctx-dot" style={{ background: 'var(--s2)' }} />
                {t('ctxIoUser')} <b>{stats.turns}</b>
              </span>
              <span className="ctx-pill">
                <i className="ctx-dot" style={{ background: 'var(--s1)' }} />
                {t('ctxIoRead')} <b>{stats.readOps}</b>
              </span>
              <span className="ctx-pill">
                <i className="ctx-dot" style={{ background: 'var(--s3)' }} />
                {t('ctxIoWrite')} <b>{stats.writeOps}</b>
              </span>
              <span className="ctx-pill">
                <i className="ctx-dot" style={{ background: 'var(--s6)' }} />
                {t('ctxIoExec')} <b>{stats.execOps}</b>
              </span>
              {stats.netOps > 0 && (
                <span className="ctx-pill">
                  <i className="ctx-dot" style={{ background: 'var(--s5)' }} />
                  {t('ctxIoNet')} <b>{stats.netOps}</b>
                </span>
              )}
            </div>
          </div>

          <div className="ctx-subbox">
            <div className="ctx-sub-h">
              <span>{t('ctxToolCalls')}</span>
              <b className="ctx-num">{stats.toolCalls}</b>
            </div>
            {stats.sortedToolFreq.length > 0 ? (
              <div className="ctx-pills">
                {stats.sortedToolFreq.slice(0, 8).map(([name, count]) => (
                  <span key={name} className="ctx-pill mono">
                    <i className="ctx-dot" style={{ background: 'var(--s3)' }} />
                    {name.replace(/^mcp__([^_]+)__/, '$1:')} <b>{count}</b>
                  </span>
                ))}
              </div>
            ) : (
              <span className="note">—</span>
            )}
          </div>

          <div className="ctx-subbox">
            <div className="ctx-sub-h">
              <span>{t('ctxFormation')}</span>
              <b className="ctx-num">{totalSessionTokens > 0 ? shortTokens(totalSessionTokens) : '—'}</b>
            </div>
            <div className="ctx-form-rows">
              <div>
                <span>{t('ctxMainAgent')}</span>
                <span className="ctx-num">{context ? `${shortTokens(context.total)} / ${shortTokens(context.max)}` : '—'}</span>
              </div>
              <div>
                <span>{t('ctxSubAgents', { n: String(stats.agentTotal) })}</span>
                <span className="ctx-num">
                  {stats.agentTotal > 0 ? (stats.runningAgents > 0 ? `${stats.runningAgents} running` : 'done') : '— / —'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {!context ? (
        <section className="ctx-card ctx-span-all">
          <p className="note" style={{ margin: 0 }}>
            {t('ctxNoData')}
          </p>
        </section>
      ) : (
        <>
          {/* Card 2: Token Breakdown Donut + Cache Hit Meter */}
          {slices.length > 0 && (
            <section className="ctx-card">
              <header className="ctx-card-h">
                <b>{t('ctxTokenShare')}</b>
                {cacheHitPct !== undefined && (
                  <span className="ctx-head-meta">
                    {t('ctxCacheHit')} <b className="ctx-num">{cacheHitPct.toFixed(2)}%</b>
                  </span>
                )}
              </header>
              <div className="ctx-donut-wrap">
                <DonutChart
                  items={slices.map(s => ({ key: s.key, label: s.label, value: s.tokens, share: s.pctUsed, color: s.color }))}
                  totalLabel={shortTokens(context.total)}
                  subLabel={t('ctxTotalUsed')}
                  hovered={hovered}
                  onHover={k => setHovered(k as EntityKey | undefined)}
                />
                <div className="ctx-share-list">
                  {slices.map(s => (
                    <div
                      key={s.key}
                      className={`ctx-share-row${hovered === s.key ? ' is-active' : ''}`}
                      onMouseEnter={() => setHovered(s.key)}
                      onMouseLeave={() => setHovered(undefined)}
                    >
                      <i className="ctx-dot" style={{ background: s.color }} />
                      <span className="ctx-share-lbl">{s.label}</span>
                      <span className="ctx-num">≈{shortTokens(s.tokens)}</span>
                      <span className="ctx-pct">{fmtPct(s.pctUsed)}</span>
                    </div>
                  ))}
                </div>
              </div>

              {sessionUsage && promptTotal > 0 && (
                <div className="ctx-cache-box">
                  <div className="ctx-stack-bar ctx-cache-bar">
                    {sessionUsage.cacheRead > 0 && (
                      <span
                        className="ctx-seg"
                        style={{ flex: `${sessionUsage.cacheRead} 0 0%`, background: 'var(--s3)' }}
                        title={`${t('ctxCacheRead')}: ${shortTokens(sessionUsage.cacheRead)}`}
                      />
                    )}
                    {sessionUsage.cacheWrite > 0 && (
                      <span
                        className="ctx-seg"
                        style={{ flex: `${sessionUsage.cacheWrite} 0 0%`, background: 'var(--s4)' }}
                        title={`${t('ctxCacheWrite')}: ${shortTokens(sessionUsage.cacheWrite)}`}
                      />
                    )}
                    {sessionUsage.input > 0 && (
                      <span
                        className="ctx-seg"
                        style={{ flex: `${sessionUsage.input} 0 0%`, background: 'var(--s1)' }}
                        title={`${t('ctxUncached')}: ${shortTokens(sessionUsage.input)}`}
                      />
                    )}
                  </div>
                  <div className="ctx-cache-leg">
                    <span>
                      <i className="ctx-dot" style={{ background: 'var(--s3)' }} />
                      {t('ctxCacheRead')} <b className="ctx-num">{shortTokens(sessionUsage.cacheRead)}</b>
                    </span>
                    <span>
                      <i className="ctx-dot" style={{ background: 'var(--s4)' }} />
                      {t('ctxCacheWrite')} <b className="ctx-num">{shortTokens(sessionUsage.cacheWrite)}</b>
                    </span>
                    <span>
                      <i className="ctx-dot" style={{ background: 'var(--s1)' }} />
                      {t('ctxUncached')} <b className="ctx-num">{shortTokens(sessionUsage.input)}</b>
                    </span>
                    <span>
                      <i className="ctx-dot" style={{ background: 'var(--s2)' }} />
                      {t('ctxOutputTok')} <b className="ctx-num">{shortTokens(sessionUsage.output)}</b>
                    </span>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Card 3: Activity Ring + Turn-by-Turn Context Trajectory */}
          <section className="ctx-card">
            <header className="ctx-card-h">
              <b>{t('ctxTrajectory')}</b>
              <span className="ctx-head-meta">
                {stats.thinkingMs >= 500
                  ? `${t('ctxThinkingTime')} ${formatElapsed(Math.round(stats.thinkingMs / 1000))}`
                  : `${stats.steps} ${t('ctxSteps')}`}
              </span>
            </header>

            {activityItems.length > 0 && (
              <div className="ctx-donut-wrap">
                <DonutChart
                  items={activityItems}
                  totalLabel={stats.thinkingMs >= 1000 ? formatElapsed(Math.round(stats.thinkingMs / 1000)) : String(stats.steps)}
                  subLabel={stats.thinkingMs >= 1000 ? t('ctxThinkingTime') : t('ctxSteps')}
                />
                <div className="ctx-share-list">
                  {activityItems.map(a => (
                    <div key={a.key} className="ctx-share-row">
                      <i className="ctx-dot" style={{ background: a.color }} />
                      <span className="ctx-share-lbl">{a.label}</span>
                      <span className="ctx-num">{a.value}</span>
                      <span className="ctx-pct">{fmtPct(a.share)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {stats.trajectory.length > 0 && (
              <div className="ctx-traj">
                <div className="ctx-traj-bars" role="img" aria-label={t('ctxTrajectory')}>
                  {stats.trajectory.map((pt, i) => {
                    const tot = pt.promptTokens + pt.outputTokens
                    const h = Math.max(10, Math.round((tot / maxTurnTok) * 100))
                    const cacheRatio = tot > 0 ? (pt.cacheRead / tot) * 100 : 0
                    return (
                      <div
                        key={i}
                        className={`ctx-traj-col${pt.compacted ? ' is-compacted' : ''}`}
                        title={`${t('ctxTurnN', { n: String(pt.turn) })}: ${shortTokens(pt.promptTokens)} in (${shortTokens(pt.cacheRead)} cached) · ${shortTokens(pt.outputTokens)} out${pt.tools ? ` · ${pt.tools} tools` : ''}${pt.thinkingMs >= 500 ? ` · ${formatElapsed(Math.round(pt.thinkingMs / 1000))}` : ''}`}
                      >
                        <div className="ctx-traj-bar" style={{ height: `${h}%` }}>
                          <i className="ctx-traj-cached" style={{ height: `${cacheRatio}%` }} />
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="ctx-traj-axis">
                  <span>{t('ctxTurnN', { n: String(stats.trajectory[0]!.turn) })}</span>
                  {stats.trajectory.length > 1 && (
                    <span>{t('ctxTurnN', { n: String(stats.trajectory.at(-1)!.turn) })}</span>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Card 4: Current Context Window + Tool Token Footprint */}
          <section className="ctx-card">
            <header className="ctx-card-h">
              <b>{t('ctxWindowTitle')}</b>
              <span className="ctx-head-meta">
                {latestApiPrompt > 0 && (
                  <span>{t('ctxEstVsApi', { est: shortTokens(context.total), api: shortTokens(latestApiPrompt) })}</span>
                )}
                {onCompact && (
                  <button
                    type="button"
                    className="btn ctx-compact-btn"
                    disabled={isCompactPending(chat)}
                    onClick={onCompact}
                  >
                    {t('compactNow')}
                  </button>
                )}
              </span>
            </header>

            <div className="ctx-hero-row">
              <div className="ctx-hero-num">
                <strong>{shortTokens(context.total)}</strong>
                <span>/ {shortTokens(context.max)} tokens</span>
              </div>
              <div className="ctx-hero-pct">
                <strong>{pct !== undefined ? `${pct.toFixed(pct < 10 ? 1 : 0)}%` : '0%'}</strong>
                <span>{t('ctxUsedLabel', { pct: String(Math.round(pct ?? 0)) })}</span>
              </div>
            </div>

            <div className="ctx-stack-bar" role="img" aria-label={`${shortTokens(context.total)} / ${shortTokens(context.max)}`}>
              {slices.map(s => {
                const w = Math.max(0.6, s.pctWindow * 100)
                const dimmed = hovered !== undefined && hovered !== s.key
                return (
                  <span
                    key={s.key}
                    className="ctx-seg"
                    style={{
                      flex: `${w} 0 0%`,
                      background: s.color,
                      opacity: dimmed ? 0.35 : 1,
                    }}
                    title={`${s.label}: ${shortTokens(s.tokens)} (${fmtPct(s.pctWindow)})`}
                    onMouseEnter={() => setHovered(s.key)}
                    onMouseLeave={() => setHovered(undefined)}
                  />
                )
              })}
              {freeTokens > 0 && (
                <span
                  className="ctx-seg ctx-seg-free"
                  style={{ flex: `${Math.max(0.6, (freeTokens / context.max) * 100)} 0 0%` }}
                  title={`${t('ctxFreeSpace')}: ${shortTokens(freeTokens)} (${fmtPct(freeTokens / context.max)})`}
                />
              )}
              {bufferTokens > 0 && (
                <span
                  className="ctx-seg ctx-seg-buf"
                  style={{ flex: `${Math.max(0.6, (bufferTokens / context.max) * 100)} 0 0%` }}
                  title={`${t('ctxAutoBuffer')}: ${shortTokens(bufferTokens)} (${fmtPct(bufferTokens / context.max)})`}
                />
              )}
            </div>

            <div className="ctx-win-grid">
              {slices.map(s => (
                <div
                  key={s.key}
                  className={`ctx-win-item${hovered === s.key ? ' is-active' : ''}`}
                  onMouseEnter={() => setHovered(s.key)}
                  onMouseLeave={() => setHovered(undefined)}
                >
                  <i className="ctx-dot" style={{ background: s.color }} />
                  <span className="ctx-win-lbl">{s.label}</span>
                  <span className="ctx-win-num">
                    ≈{shortTokens(s.tokens)} <em>{fmtPct(s.pctWindow)}</em>
                  </span>
                </div>
              ))}
              {freeTokens > 0 && (
                <div className="ctx-win-item">
                  <i className="ctx-dot ctx-dot-free" />
                  <span className="ctx-win-lbl">{t('ctxFreeSpace')}</span>
                  <span className="ctx-win-num">
                    {shortTokens(freeTokens)} <em>{fmtPct(freeTokens / context.max)}</em>
                  </span>
                </div>
              )}
              {bufferTokens > 0 && (
                <div className="ctx-win-item">
                  <i className="ctx-dot ctx-dot-buf" />
                  <span className="ctx-win-lbl">{t('ctxAutoBuffer')}</span>
                  <span className="ctx-win-num">
                    {shortTokens(bufferTokens)} <em>{fmtPct(bufferTokens / context.max)}</em>
                  </span>
                </div>
              )}
            </div>

            <div className="ctx-foot-note">
              {activeSlice
                ? `${activeSlice.label} · ≈${shortTokens(activeSlice.tokens)} tokens (${fmtPct(activeSlice.pctWindow)})`
                : context.autoCompact && context.threshold !== undefined
                  ? compactHint(t, context.total, context.threshold, shortTokens)
                  : t('ctxNoAuto')}
            </div>

            {topTools.length > 0 && (
              <div className="ctx-tools-sub">
                <div className="ctx-sub-h">
                  <b>{t('ctxTopTools')}</b>
                </div>
                <div className="ctx-tool-bars">
                  {topTools.map(tool => (
                    <div key={tool.name} className="ctx-tbar-row">
                      <div className="ctx-tbar-top">
                        <span className="ctx-tbar-name mono">
                          {tool.name.replace(/^mcp__([^_]+)__/, '$1:')}
                          {tool.calls > 0 && <small>{t('ctxCallsCount', { n: String(tool.calls) })}</small>}
                        </span>
                        <span className="ctx-num">
                          ≈{shortTokens(tool.total)}
                          <small>
                            {t('ctxInOut', {
                              inTok: shortTokens(tool.callTokens),
                              outTok: shortTokens(tool.resultTokens),
                            })}
                          </small>
                        </span>
                      </div>
                      <div className="ctx-tbar-track">
                        <i style={{ width: `${Math.max(3, (tool.total / maxToolTokens) * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Card 5: Context Browser (DNA Request Bar + Search Filter + Tinted Expandable Categories) */}
          {groups.length > 0 && (
            <section className="ctx-card">
              <header className="ctx-card-h">
                <b>{t('ctxBrowser')}</b>
                <span className="ctx-head-meta">{t('ctxNextReq')}</span>
              </header>

              <div className="ctx-stack-bar ctx-dna-bar">
                {slices.map(s => (
                  <span
                    key={s.key}
                    className="ctx-seg"
                    style={{ flex: `${Math.max(1, s.pctUsed * 100)} 0 0%`, background: s.color }}
                    title={`${s.label}: ≈${shortTokens(s.tokens)} (${fmtPct(s.pctUsed)})`}
                  />
                ))}
              </div>

              <input
                type="search"
                className="ctx-filter-in"
                value={filter}
                onChange={e => setFilter(e.target.value)}
                placeholder={t('ctxFilterPh')}
                aria-label={t('ctxFilterPh')}
              />

              <div className="ctx-browser">
                {filteredGroups.map((g, idx) => {
                  const maxRowTok = Math.max(1, g.rows[0]?.tokens ?? g.tokens)
                  return (
                    <details
                      key={g.key}
                      className="ctx-acc"
                      open={needle.length > 0 || (idx === 0 && g.rows.length > 0 && g.rows.length <= 6)}
                    >
                      <summary
                        className="ctx-acc-sum"
                        style={{
                          background: `linear-gradient(90deg, color-mix(in srgb, ${g.color} 11%, var(--surface)) ${Math.min(100, Math.max(6, g.pctUsed * 100)).toFixed(1)}%, color-mix(in srgb, var(--bg) 50%, var(--surface)) 0%)`,
                        }}
                      >
                        <span className="ctx-caret" aria-hidden="true">
                          ›
                        </span>
                        <i className="ctx-dot" style={{ background: g.color }} />
                        <span className="ctx-acc-lbl">{g.label}</span>
                        {g.count !== undefined && (
                          <small className="ctx-cnt">{t('ctxItemsCount', { n: String(g.count) })}</small>
                        )}
                        <span className="ctx-acc-num">
                          ≈{shortTokens(g.tokens)} <em>{fmtPct(g.pctUsed)}</em>
                        </span>
                      </summary>
                      {g.rows.length > 0 && (
                        <div className="ctx-acc-rows">
                          {g.rows.map(r => (
                            <div key={r.key} className="ctx-drow">
                              <span className="ctx-drow-main">
                                <span className="ctx-drow-name" title={r.name}>
                                  {r.name}
                                </span>
                                {r.meta && <small className="ctx-drow-meta">{r.meta}</small>}
                                {r.badge && (
                                  <span className={`ctx-badge${r.badgeMuted ? ' is-muted' : ''}`}>{r.badge}</span>
                                )}
                              </span>
                              <span className="ctx-drow-bar">
                                <i style={{ width: `${Math.max(4, (r.tokens / maxRowTok) * 100)}%`, background: g.color }} />
                              </span>
                              <span className="ctx-num">≈{shortTokens(r.tokens)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </details>
                  )
                })}
              </div>
            </section>
          )}
        </>
      )}
      </div>
    </div>
  )
}

export function ContextPane({
  t,
  chat,
  models,
  onRefresh,
  onCompact,
}: {
  t: T
  chat: SessionChat
  models: ModelOption[]
  onRefresh?: () => void
  onCompact?: () => void
}) {
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (chat.mode === 'live') onRefresh?.()
  }, [chat.mode, chat.items.length, onRefresh])

  return (
    <>
      <ContextDashboardBody
        t={t}
        chat={chat}
        models={models}
        onRefresh={onRefresh}
        onCompact={onCompact}
        onExpand={() => setExpanded(true)}
      />
      {expanded && (
        <Dialog t={t} xl title={t('sideContext')} onClose={() => setExpanded(false)}>
          <ContextDashboardBody
            t={t}
            chat={chat}
            models={models}
            onRefresh={onRefresh}
            onCompact={onCompact}
          />
        </Dialog>
      )}
    </>
  )
}
