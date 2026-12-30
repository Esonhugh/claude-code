import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usageResetTimestamp } from '../../../src/services/api/usage-types'
import type { Account, FeatureKey, Usage, UsageWindow, WebSettings } from '../api'
import { type ConfigRow, ext } from '../extApi'
import { type Lang, LANGS } from '../i18n'
import type { ModelOption } from '../protocol'
import { keyName } from './Account'
import type { Control } from './extShared'
import { modelName } from './Message'
import { compactHint, formatElapsed, isDesktop, type T } from './ui'

export type SettingsTab = 'general' | 'usage' | 'features' | 'config'

export type Theme = 'system' | 'light' | 'dark'
export type Palette = 'default' | 'clay' | 'mono'
export type Motion = 'system' | 'reduce'

const PALETTES: [Palette, 'paletteDefault' | 'paletteClay' | 'paletteMono', string, string][] = [
  ['clay', 'paletteClay', '#b0573a', '#faf9f5'],
  ['default', 'paletteDefault', '#3a56c8', '#f3f4f7'],
  ['mono', 'paletteMono', '#111111', '#ffffff'],
]

function normalizeSettingsTab(tab?: SettingsTab): Exclude<SettingsTab, 'features'> {
  if (!tab) return 'general'
  return tab === 'features' ? 'config' : tab
}

export type ContextUsage = {
  totalTokens?: number
  maxTokens?: number
  autoCompactThreshold?: number
  isAutoCompactEnabled?: boolean
}

/** What the Usage tab reads from the open session, when there is one. */
export type UsageSource = {
  usage: () => Promise<Usage>
  context?: () => Promise<ContextUsage>
  /** Tool calls in the transcript, by tool name. */
  tools: Record<string, number>
  /** Agent tasks of the session, as the Agents tab counts them. */
  subagents: { total: number; running: number }
  live: boolean
}

function Seg<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: V
  options: { value: V; label: ReactNode }[]
  onChange: (v: V) => void
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(o => (
        <button type="button" role="radio" key={o.value} aria-checked={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function fmtTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

function resetTime(lang: Lang, iso?: string | null): string | undefined {
  const { data } = usageResetTimestamp.safeParse(iso)
  if (data === undefined) return undefined
  const at = new Date(data)
  const sameDay = at.toDateString() === new Date().toDateString()
  return new Intl.DateTimeFormat(lang, {
    ...(sameDay ? {} : { month: 'short', day: 'numeric', weekday: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at)
}

function Meter({ label, pct, sub }: { label: string; pct: number | null; sub?: string }) {
  const p = pct !== null && Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : null
  if (p === null && !sub) return null
  return (
    <div className="usage">
      <div className="ulabel">
        <b>{label}</b>
        {p !== null && <span className="mono">{p}%</span>}
      </div>
      {p !== null && <div className="bar">
        <i style={{ width: `${p}%`, ...(p >= 80 && { background: '#c2410c' }) }} />
      </div>}
      {sub && <small>{sub}</small>}
    </div>
  )
}

export function PlanLimits({ t, lang, usage, account, cost }: {
  t: T
  lang: Lang
  usage?: Usage
  account?: Account
  cost?: string
}) {
  const limits = usage?.rate_limits
  const chatgpt = usage?.source === 'chatgpt'
  const scoped = new Map<string, NonNullable<NonNullable<Usage['rate_limits']>['model_scoped']>[number]>()
  const extraWindows = limits?.model_scoped ?? []
  for (const row of chatgpt ? [] : extraWindows) {
    const key = (row.model_name ?? row.display_name).toLowerCase()
    const previous = scoped.get(key)
    if (!previous || (!resetTime(lang, previous.resets_at) && resetTime(lang, row.resets_at))) scoped.set(key, row)
  }
  const windows: [string, UsageWindow | null | undefined][] = [
    [t('window5h'), limits?.five_hour],
    [t('weekAll'), limits?.seven_day],
  ]
  if (!chatgpt) {
    windows.push([t('weekOAuthApps'), limits?.seven_day_oauth_apps])
    for (const [name, legacy] of [['Opus', limits?.seven_day_opus], ['Sonnet', limits?.seven_day_sonnet]] as const) {
      const key = name.toLowerCase()
      const row = scoped.get(key)
      scoped.delete(key)
      // Prefer the scoped weekly reading, but keep a valid legacy reset when the scoped row lacks one.
      windows.push([t('weekScoped', { name }), row ? {
        utilization: Number.isFinite(row.utilization) ? row.utilization : legacy?.utilization ?? null,
        resets_at: resetTime(lang, row.resets_at) ? row.resets_at : legacy?.resets_at,
      } : legacy])
    }
  }
  for (const row of chatgpt ? extraWindows : scoped.values()) {
    windows.push([!chatgpt && row.model_name ? t('weekScoped', { name: row.model_name }) : row.display_name, row])
  }
  const meters = windows.flatMap(([label, w], index) => {
    if (!w) return []
    const time = resetTime(lang, w.resets_at)
    return time || Number.isFinite(w.utilization)
      ? [<Meter key={`${index}:${label}`} label={label} pct={w.utilization} sub={time && t('resetsAt', { time })} />]
      : []
  })
  const extraUsage = chatgpt ? undefined : limits?.extra_usage?.is_enabled
  const hasExtraUsage = typeof extraUsage === 'boolean'
  if (!usage?.source && !meters.length && !hasExtraUsage && account?.kind === 'apikey') {
    return (
      <div className="usegroup">
        <h4>
          {t('costTitle')}{' '}
          <small>
            {keyName(account.provider)} · {t('payAsYouGo')}
          </small>
        </h4>
        <dl className="kv">
          <dt>{t('thisSession')}</dt>
          <dd>{cost ?? '—'}</dd>
        </dl>
      </div>
    )
  }
  const credits = chatgpt ? usage.credits : undefined
  const balance = credits?.unlimited === true ? t('creditsUnlimited') : credits?.balance
  const resetCount = chatgpt ? usage.rate_limit_reset_credits?.available_count : undefined
  return (
    <div className="usegroup">
      <h4>{t('planLimits')}</h4>
      {meters}
      {!meters.length && <small className="note">{t('limitsUnavailable')}</small>}
      {hasExtraUsage && (
        <small className="note">{t(extraUsage ? 'extraUsageOn' : 'extraUsageOff')}</small>
      )}
      {(balance !== undefined || resetCount !== undefined) && (
        <dl className="kv">
          {balance !== undefined && <><dt>{t('creditBalance')}</dt><dd>{balance}</dd></>}
          {resetCount !== undefined && <><dt>{t('resetCreditCount')}</dt><dd>{resetCount}</dd></>}
        </dl>
      )}
    </div>
  )
}

type ModelUsage = NonNullable<NonNullable<Usage['session']>['model_usage']>[string]

/** Rows per model as CLI `/cost` groups them: by canonical model, so `opus` and `claude-opus-5-5` are one row. */
export function usageByModel(modelUsage: Record<string, ModelUsage> | undefined): [string, ModelUsage][] {
  const rows = new Map<string, ModelUsage>()
  for (const [id, u] of Object.entries(modelUsage ?? {})) {
    const key = u.canonicalModel || id
    const row = rows.get(key) ?? {}
    rows.set(key, {
      inputTokens: (row.inputTokens ?? 0) + (u.inputTokens ?? 0),
      outputTokens: (row.outputTokens ?? 0) + (u.outputTokens ?? 0),
      cacheReadInputTokens: (row.cacheReadInputTokens ?? 0) + (u.cacheReadInputTokens ?? 0),
      cacheCreationInputTokens: (row.cacheCreationInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0),
      costUSD: (row.costUSD ?? 0) + (u.costUSD ?? 0),
    })
  }
  return [...rows]
}

function UsageTab({
  t,
  lang,
  account,
  source,
  models,
}: {
  t: T
  lang: Lang
  account?: Account
  source: UsageSource
  models: ModelOption[]
}) {
  const [usage, setUsage] = useState<Usage>()
  const [failed, setFailed] = useState(false)
  const [context, setContext] = useState<ContextUsage>()
  // Read once when the tab opens; the page re-renders while a turn streams.
  const first = useRef(source)
  useEffect(() => {
    first.current.usage().then(setUsage, () => setFailed(true))
    first.current.context?.().then(setContext, () => {})
  }, [])
  if (!usage && !failed) return <p className="note">{t('loading')}</p>
  const apikey = !usage?.source && account?.kind === 'apikey'
  const session = source.live ? usage?.session : undefined
  const rows = usageByModel(session?.model_usage)
  const sum = (pick: (u: (typeof rows)[number][1]) => number | undefined) => rows.reduce((n, [, u]) => n + (pick(u) ?? 0), 0)
  const input = sum(u => u.inputTokens)
  const cacheRead = sum(u => u.cacheReadInputTokens)
  const cacheWrite = sum(u => u.cacheCreationInputTokens)
  const allInput = input + cacheRead + cacheWrite
  const cost = `$${(session?.total_cost_usd ?? 0).toFixed(2)}`
  const tools = Object.entries(source.tools).sort((a, b) => b[1] - a[1])
  const toolTotal = tools.reduce((n, [, c]) => n + c, 0)
  const ctxPct = context?.totalTokens !== undefined && context.maxTokens ? (context.totalTokens / context.maxTokens) * 100 : undefined
  return (
    <div>
      <PlanLimits t={t} lang={lang} usage={usage} account={account} cost={session ? cost : undefined} />
      <div className="usegroup">
        <h4>{t('thisSession')}</h4>
        {session ? (
          <>
            <table className="utable">
              <thead>
                <tr>
                  <th>{t('colModel')}</th>
                  <th>{t('colInput')}</th>
                  <th>{t('colOutput')}</th>
                  <th>{t('colCacheRead')}</th>
                  <th>{t('colCacheWrite')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([id, u]) => (
                  <tr key={id}>
                    <td>{modelName(id, models) ?? id}</td>
                    <td>{fmtTokens(u.inputTokens ?? 0)}</td>
                    <td>{fmtTokens(u.outputTokens ?? 0)}</td>
                    <td>{fmtTokens(u.cacheReadInputTokens ?? 0)}</td>
                    <td>{fmtTokens(u.cacheCreationInputTokens ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <small className="note">
              {apikey ? t('costExact', { cost }) : t('costApprox', { cost })} ·{' '}
              {t('apiDuration', { time: formatElapsed(session.total_api_duration_ms ?? 0) })} ·{' '}
              {t('wallClock', { time: formatElapsed(session.total_duration_ms ?? 0) })}
            </small>
          </>
        ) : (
          <small className="note">{t('noLiveSession')}</small>
        )}
      </div>
      {session && (
        <div className="usegroup">
          <h4>
            {t('metrics')} <small>{t('thisSession')}</small>
          </h4>
          <div className="mgrid">
            <div>
              <small>{t('cacheHit')}</small>
              <b>{allInput ? `${Math.round((cacheRead / allInput) * 100)}%` : '—'}</b>
              <small>{t('cacheHitSub', { read: fmtTokens(cacheRead), input: fmtTokens(allInput) })}</small>
            </div>
            <div>
              <small>{t('toolCalls')}</small>
              <b>{toolTotal}</b>
              <small>{tools.slice(0, 3).map(([name, c]) => `${name} ${c}`).join(' · ') || '—'}</small>
            </div>
            <div>
              <small>{t('linesChanged')}</small>
              <b>
                +{session.total_lines_added ?? 0} −{session.total_lines_removed ?? 0}
              </b>
            </div>
            <div>
              <small>{t('subagentsLabel')}</small>
              <b>{source.subagents.total}</b>
              <small>{t('nRunning', { n: String(source.subagents.running) })}</small>
            </div>
          </div>
        </div>
      )}
      {ctxPct !== undefined && context?.maxTokens && (
        <div className="usegroup">
          <h4>{t('contextGroup')}</h4>
          <Meter
            label={t('currentConversation')}
            pct={ctxPct}
            sub={[
              `${fmtTokens(context.totalTokens!)} / ${fmtTokens(context.maxTokens)}`,
              context.isAutoCompactEnabled !== false &&
                context.autoCompactThreshold !== undefined &&
                compactHint(t, context.totalTokens!, context.autoCompactThreshold, fmtTokens),
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        </div>
      )}
    </div>
  )
}

type MsgKey = Parameters<T>[0]
type ConfigCategory = 'all' | 'ai' | 'workflow' | 'ui' | 'mods'

const CONFIG_AI_KEYS = new Set([
  'autoCompact',
  'idleCompaction',
  'thinkingEnabled',
  'fastMode',
  'promptSuggestionEnabled',
  'memoryExtraction',
  'gitInstructions',
  'agentSummary',
  'outputStyle',
  'language',
  'model',
  'recap',
  'speculationEnabled',
])

const CONFIG_WORKFLOW_KEYS = new Set([
  'defaultPermissionMode',
  'useAutoModeDuringPlan',
  'workflows',
  'workflowKeywordTriggerEnabled',
  'workflowSizeGuideline',
  'fileCheckpointingEnabled',
  'worktreeBaseRef',
  'teammateMode',
  'teammateDefaultModel',
  'crossSessionInbound',
  'remoteControlAtStartup',
  'autoContinueAtUsageLimit',
  'respectGitignore',
  'apiKey',
  'showExternalIncludesDialog',
])

const CONFIG_COPY: Record<string, [MsgKey, MsgKey]> = {
  autoCompact: ['cfgKeyAutoCompact', 'cfgHintAutoCompact'],
  idleCompaction: ['cfgKeyIdleCompaction', 'cfgHintIdleCompaction'],
  autoContinueAtUsageLimit: ['cfgKeyAutoContinueAtUsageLimit', 'cfgHintAutoContinueAtUsageLimit'],
  agentSummary: ['cfgKeyAgentSummary', 'cfgHintAgentSummary'],
  tips: ['cfgKeyTips', 'cfgHintTips'],
  prefersReducedMotion: ['cfgKeyPrefersReducedMotion', 'cfgHintPrefersReducedMotion'],
  thinkingEnabled: ['cfgKeyThinkingEnabled', 'cfgHintThinkingEnabled'],
  fastMode: ['cfgKeyFastMode', 'cfgHintFastMode'],
  promptSuggestionEnabled: ['cfgKeyPromptSuggestionEnabled', 'cfgHintPromptSuggestionEnabled'],
  memoryExtraction: ['cfgKeyMemoryExtraction', 'cfgHintMemoryExtraction'],
  gitInstructions: ['cfgKeyGitInstructions', 'cfgHintGitInstructions'],
  recap: ['cfgKeyRecap', 'cfgHintRecap'],
  speculationEnabled: ['cfgKeySpeculationEnabled', 'cfgHintSpeculationEnabled'],
  fileCheckpointingEnabled: ['cfgKeyFileCheckpointingEnabled', 'cfgHintFileCheckpointingEnabled'],
  workflows: ['cfgKeyWorkflows', 'cfgHintWorkflows'],
  workflowKeywordTriggerEnabled: ['cfgKeyWorkflowKeywordTriggerEnabled', 'cfgHintWorkflowKeywordTriggerEnabled'],
  workflowSizeGuideline: ['cfgKeyWorkflowSizeGuideline', 'cfgHintWorkflowSizeGuideline'],
  verbose: ['cfgKeyVerbose', 'cfgHintVerbose'],
  terminalProgressBarEnabled: ['cfgKeyTerminalProgressBarEnabled', 'cfgHintTerminalProgressBarEnabled'],
  showStatusInTerminalTab: ['cfgKeyShowStatusInTerminalTab', 'cfgHintShowStatusInTerminalTab'],
  showTurnDuration: ['cfgKeyShowTurnDuration', 'cfgHintShowTurnDuration'],
  timeFormat: ['cfgKeyTimeFormat', 'cfgHintTimeFormat'],
  defaultPermissionMode: ['cfgKeyDefaultPermissionMode', 'cfgHintDefaultPermissionMode'],
  worktreeBaseRef: ['cfgKeyWorktreeBaseRef', 'cfgHintWorktreeBaseRef'],
  useAutoModeDuringPlan: ['cfgKeyUseAutoModeDuringPlan', 'cfgHintUseAutoModeDuringPlan'],
  respectGitignore: ['cfgKeyRespectGitignore', 'cfgHintRespectGitignore'],
  copyFullResponse: ['cfgKeyCopyFullResponse', 'cfgHintCopyFullResponse'],
  copyOnSelect: ['cfgKeyCopyOnSelect', 'cfgHintCopyOnSelect'],
  defaultToAgentsView: ['cfgKeyDefaultToAgentsView', 'cfgHintDefaultToAgentsView'],
  leftArrowOpensAgents: ['cfgKeyLeftArrowOpensAgents', 'cfgHintLeftArrowOpensAgents'],
  theme: ['cfgKeyTheme', 'cfgHintTheme'],
  notifChannel: ['cfgKeyNotifChannel', 'cfgHintNotifChannel'],
  taskCompleteNotifEnabled: ['cfgKeyTaskCompleteNotifEnabled', 'cfgHintTaskCompleteNotifEnabled'],
  inputNeededNotifEnabled: ['cfgKeyInputNeededNotifEnabled', 'cfgHintInputNeededNotifEnabled'],
  agentPushNotifEnabled: ['cfgKeyAgentPushNotifEnabled', 'cfgHintAgentPushNotifEnabled'],
  outputStyle: ['cfgKeyOutputStyle', 'cfgHintOutputStyle'],
  defaultView: ['cfgKeyDefaultView', 'cfgHintDefaultView'],
  language: ['cfgKeyLanguage', 'cfgHintLanguage'],
  editorMode: ['cfgKeyEditorMode', 'cfgHintEditorMode'],
  externalEditorContext: ['cfgKeyExternalEditorContext', 'cfgHintExternalEditorContext'],
  prStatusFooterEnabled: ['cfgKeyPrStatusFooterEnabled', 'cfgHintPrStatusFooterEnabled'],
  model: ['cfgKeyModel', 'cfgHintModel'],
  diffTool: ['cfgKeyDiffTool', 'cfgHintDiffTool'],
  autoInstallIdeExtension: ['cfgKeyAutoInstallIdeExtension', 'cfgHintAutoInstallIdeExtension'],
  autoConnectIde: ['cfgKeyAutoConnectIde', 'cfgHintAutoConnectIde'],
  claudeInChromeDefaultEnabled: ['cfgKeyClaudeInChromeDefaultEnabled', 'cfgHintClaudeInChromeDefaultEnabled'],
  teammateMode: ['cfgKeyTeammateMode', 'cfgHintTeammateMode'],
  teammateDefaultModel: ['cfgKeyTeammateDefaultModel', 'cfgHintTeammateDefaultModel'],
  remoteControlAtStartup: ['cfgKeyRemoteControlAtStartup', 'cfgHintRemoteControlAtStartup'],
  crossSessionInbound: ['cfgKeyCrossSessionInbound', 'cfgHintCrossSessionInbound'],
  showExternalIncludesDialog: ['cfgKeyShowExternalIncludesDialog', 'cfgHintShowExternalIncludesDialog'],
  apiKey: ['cfgKeyApiKey', 'cfgHintApiKey'],
}

const ENGINE_CHOICE_OPTION_KEYS: Record<string, Record<string, MsgKey>> = {
  agentSummary: { full: 'cfgOptFull', short: 'cfgOptShort', off: 'cfgOptOff' },
  memoryExtraction: { off: 'cfgOptOff', sessionEnd: 'cfgOptSessionEnd', everyTurns: 'cfgOptEveryTurns' },
  workflowSizeGuideline: {
    unrestricted: 'cfgOptUnrestricted',
    small: 'cfgOptSmall',
    medium: 'cfgOptMedium',
    large: 'cfgOptLarge',
  },
  timeFormat: {
    auto: 'cfgOptTimeAuto',
    '12-hour': 'cfgOpt12Hour',
    '24-hour': 'cfgOpt24Hour',
    '24-hour-utc': 'cfgOpt24HourUtc',
  },
  defaultPermissionMode: {
    default: 'cfgOptPermDefault',
    plan: 'cfgOptPermPlan',
    acceptEdits: 'cfgOptPermAcceptEdits',
    dontAsk: 'cfgOptPermDontAsk',
    auto: 'cfgOptPermAuto',
    bypassPermissions: 'cfgOptPermBypass',
  },
  worktreeBaseRef: { fresh: 'cfgOptWorktreeFresh', head: 'cfgOptWorktreeHead' },
  theme: {
    auto: 'cfgOptThemeAuto',
    dark: 'cfgOptThemeDark',
    light: 'cfgOptThemeLight',
    'dark-daltonized': 'cfgOptThemeDarkDaltonized',
    'light-daltonized': 'cfgOptThemeLightDaltonized',
    'dark-ansi': 'cfgOptThemeDarkAnsi',
    'light-ansi': 'cfgOptThemeLightAnsi',
  },
  notifChannel: {
    auto: 'cfgOptAuto',
    terminal_bell: 'cfgOptNotifBell',
    iterm2_with_bell: 'cfgOptNotifIterm2Bell',
    notifications_disabled: 'cfgOptNotifDisabled',
  },
  outputStyle: {
    default: 'cfgOptDefault',
    Proactive: 'cfgOptStyleProactive',
    Concise: 'cfgOptStyleConcise',
    Explanatory: 'cfgOptStyleExplanatory',
    Learning: 'cfgOptStyleLearning',
  },
  defaultView: { default: 'cfgOptDefault', transcript: 'cfgOptViewTranscript', chat: 'cfgOptViewChat' },
  editorMode: { normal: 'cfgOptEditorNormal', vim: 'cfgOptEditorVim' },
  diffTool: { auto: 'cfgOptAuto', terminal: 'cfgOptDiffTerminal' },
  teammateMode: { auto: 'cfgOptAuto', 'in-process': 'cfgOptTeammateInProcess' },
  remoteControlAtStartup: { default: 'cfgOptDefault', true: 'cfgOptAlwaysEnabled', false: 'cfgOptDisabled' },
  crossSessionInbound: {
    default: 'cfgOptDefault',
    accept: 'cfgOptInboundAccept',
    hold: 'cfgOptInboundHold',
    refuse: 'cfgOptInboundRefuse',
  },
}

function formatEngineConfigTitle(t: T, row: ConfigRow, isMod: boolean): string {
  if (isMod) return row.label
  const copy = CONFIG_COPY[row.key]
  if (!copy) return row.label
  const base = t(copy[0])
  if (row.key === 'apiKey') {
    const colonIdx = row.label.indexOf(':')
    if (colonIdx >= 0) return `${base}${row.label.slice(colonIdx)}`
  }
  if (row.key === 'teammateMode') {
    const overrideIdx = row.label.indexOf(' [overridden:')
    if (overrideIdx >= 0) return `${base}${row.label.slice(overrideIdx)}`
  }
  return base
}

export function formatEngineChoiceOption(t: T, key: string, opt: string): string {
  if (key === 'theme' && opt.startsWith('custom:')) {
    return t('cfgOptThemeCustomPrefix', { name: opt.slice('custom:'.length) })
  }
  const msgKey = ENGINE_CHOICE_OPTION_KEYS[key]?.[opt]
  return msgKey ? t(msgKey) : opt
}

export function parseConfigArrayDraft(raw: string): string[] | { error: string } {
  const trimmed = raw.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (!Array.isArray(parsed) || !parsed.every(item => typeof item === 'string')) {
        return { error: 'Expected a JSON array of strings' }
      }
      return parsed
    } catch {
      return { error: 'Invalid JSON array' }
    }
  }
  return raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
}

export const LANGUAGE_PRESETS = ['English', '简体中文', '繁體中文', '日本語', '한국어', 'Français', 'Deutsch', 'Español'] as const
export const CUSTOM_LANG_VALUE = '__custom__'

export function resolveLanguageControlState(
  committedText: string,
  customOpen: boolean,
): { isKnownPreset: boolean; showCustomInput: boolean; selectValue: string } {
  const isKnownPreset = committedText === '' || (LANGUAGE_PRESETS as readonly string[]).includes(committedText)
  const showCustomInput = customOpen || !isKnownPreset
  return {
    isKnownPreset,
    showCustomInput,
    selectValue: showCustomInput ? CUSTOM_LANG_VALUE : committedText,
  }
}

function configCategory(row: ConfigRow): Exclude<ConfigCategory, 'all'> {
  if (row.provider.plugin !== 'engine') return 'mods'
  if (CONFIG_AI_KEYS.has(row.key)) return 'ai'
  if (CONFIG_WORKFLOW_KEYS.has(row.key)) return 'workflow'
  return 'ui'
}

function formatConfigDraft(value: ConfigRow['value']): string {
  if (Array.isArray(value)) return value.join(', ')
  return value === undefined || value === null ? '' : String(value)
}

function ConfigTab({
  t,
  control,
  sessionId,
  projectId,
  flash,
  configRevision = 0,
  onConfigSynced,
}: {
  t: T
  control?: Control
  sessionId?: string
  projectId?: string
  flash?: (text: string) => void
  configRevision?: number
  onConfigSynced?: (key?: string, value?: unknown) => void
}) {
  const [rows, setRows] = useState<ConfigRow[]>()
  const [sourceMode, setSourceMode] = useState<'live' | 'workspace'>(control ? 'live' : 'workspace')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [busyKey, setBusyKey] = useState<string>()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<ConfigCategory>('all')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [customLangOpen, setCustomLangOpen] = useState(false)
  const customLangInputRef = useRef<HTMLInputElement | null>(null)
  const focusedKeyRef = useRef<string | undefined>(undefined)
  const loadSeq = useRef(0)

  const ctx = useMemo(
    () => (sessionId || projectId ? { sessionId, projectId } : undefined),
    [sessionId, projectId],
  )

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setLoading(true)
    setError(undefined)
    try {
      if (control) {
        try {
          const body = await control({ subtype: 'list_config' })
          if (seq !== loadSeq.current) return
          const next = Array.isArray(body.rows) ? (body.rows as ConfigRow[]) : []
          setRows(next)
          setSourceMode('live')
          if (focusedKeyRef.current !== 'language') {
            const langRow = next.find(r => r.key === 'language')
            if (langRow && resolveLanguageControlState(formatConfigDraft(langRow.value), false).isKnownPreset) {
              setCustomLangOpen(false)
            }
          }
          setDrafts(prev => {
            const focused = focusedKeyRef.current
            if (!focused || !(focused in prev)) return {}
            return { [focused]: prev[focused]! }
          })
          return
        } catch {
          // Older remote SSH binaries may not implement list_config; fall back to server config API.
        }
      }
      const body = await ext.config(ctx)
      if (seq !== loadSeq.current) return
      setRows(body.rows)
      setSourceMode('workspace')
      if (focusedKeyRef.current !== 'language') {
        const langRow = body.rows.find(r => r.key === 'language')
        if (langRow && resolveLanguageControlState(formatConfigDraft(langRow.value), false).isKnownPreset) {
          setCustomLangOpen(false)
        }
      }
      setDrafts(prev => {
        const focused = focusedKeyRef.current
        if (!focused || !(focused in prev)) return {}
        return { [focused]: prev[focused]! }
      })
    } catch (err) {
      if (seq !== loadSeq.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [control, ctx])

  useEffect(() => {
    void load()
  }, [load, configRevision])

  const save = async (row: ConfigRow, value: ConfigRow['value']) => {
    setBusyKey(row.key)
    setError(undefined)
    try {
      const result =
        sourceMode === 'live' && control
          ? ((await control({ subtype: 'set_config', key: row.key, value })) as {
              value: ConfigRow['value']
              rows?: ConfigRow[]
            })
          : await ext.setConfig(row.key, value, ctx)
      if (Array.isArray(result.rows)) setRows(result.rows)
      else await load()
      if (
        row.key === 'language' &&
        (value === '' || (typeof value === 'string' && (LANGUAGE_PRESETS as readonly string[]).includes(value)))
      ) {
        setCustomLangOpen(false)
      }
      setDrafts(prev => {
        if (!(row.key in prev)) return prev
        const next = { ...prev }
        delete next[row.key]
        return next
      })
      flash?.(`${row.key} = ${JSON.stringify(result.value)}`)
      onConfigSynced?.(row.key, result.value)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyKey(undefined)
    }
  }

  const counts = useMemo(() => {
    const out: Record<ConfigCategory, number> = { all: 0, ai: 0, workflow: 0, ui: 0, mods: 0 }
    for (const row of rows ?? []) {
      out.all += 1
      out[configCategory(row)] += 1
    }
    return out
  }, [rows])

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return (rows ?? []).filter(row => {
      if (category !== 'all' && configCategory(row) !== category) return false
      if (!needle) return true
      const isMod = row.provider.plugin !== 'engine'
      const title = formatEngineConfigTitle(t, row, isMod)
      const copy = isMod ? undefined : CONFIG_COPY[row.key]
      const hint = copy ? t(copy[1]) : (row.description ?? '')
      const optionLabels =
        !isMod && row.kind === 'choice' && row.options
          ? row.options.map(opt => `${opt} ${formatEngineChoiceOption(t, row.key, opt)}`).join(' ')
          : ''
      const hay = `${row.key} ${row.label} ${title} ${hint} ${optionLabels} ${row.provider.plugin} ${formatConfigDraft(row.value)}`.toLowerCase()
      return hay.includes(needle)
    })
  }, [rows, category, query, t])

  const categories: [ConfigCategory, MsgKey][] = [
    ['all', 'cfgCatAll'],
    ['ai', 'cfgCatAi'],
    ['workflow', 'cfgCatWorkflow'],
    ['ui', 'cfgCatUi'],
    ['mods', 'cfgCatMods'],
  ]

  const commitInline = (row: ConfigRow) => {
    const raw = drafts[row.key] ?? formatConfigDraft(row.value)
    if (Array.isArray(row.value)) {
      const parsed = parseConfigArrayDraft(raw)
      if (!Array.isArray(parsed)) {
        setError(`${parsed.error} for ${row.key}`)
        return
      }
      void save(row, parsed)
      return
    }
    if (row.kind === 'number') {
      const parsed = Number(raw.trim())
      if (!raw.trim() || !Number.isFinite(parsed)) {
        setError(`Invalid number for ${row.key}`)
        return
      }
      void save(row, parsed)
      return
    }
    void save(row, raw.trim())
  }

  return (
    <div className="cfg-pane">
      <div className="cfg-toolbar">
        <input
          type="search"
          value={query}
          placeholder={t('cfgSearchPh')}
          aria-label={t('cfgSearchPh')}
          onChange={e => setQuery(e.target.value)}
        />
        <span className={`badge ${sourceMode === 'live' ? 'completed' : 'idle'}`}>
          {t(sourceMode === 'live' ? 'cfgScopeLive' : 'cfgScopeWorkspace')}
        </span>
        <button type="button" className="btn" disabled={loading} onClick={() => void load()}>
          {t('cfgRefresh')}
        </button>
      </div>
      <div className="cfg-cats" role="tablist" aria-label={t('configTab')}>
        {categories.map(([id, label]) =>
          id !== 'all' && counts[id] === 0 ? null : (
            <button
              type="button"
              key={id}
              aria-pressed={category === id}
              onClick={() => setCategory(id)}
            >
              {t(label)} ({counts[id]})
            </button>
          ),
        )}
      </div>
      {error && (
        <div className="cfg-error" role="alert">
          {error}
        </div>
      )}
      {!rows && loading ? (
        <p className="note">{t('loading')}</p>
      ) : visible.length === 0 ? (
        <p className="note">{t('cfgEmpty')}</p>
      ) : (
        <div className="cfg-list">
          {visible.map(row => {
            const isMod = row.provider.plugin !== 'engine'
            const isSensitiveMod = isMod && !row.isLocked && !row.editable
            const copy = isMod ? undefined : CONFIG_COPY[row.key]
            const title = formatEngineConfigTitle(t, row, isMod)
            const hint = row.isLocked
              ? t('cfgLockedHint')
              : isSensitiveMod
                ? t('cfgSensitiveHint')
                : row.key === 'model'
                  ? t('cfgModelHint')
                  : row.key === 'teammateDefaultModel'
                    ? t('cfgTeammateModelHint')
                    : copy
                      ? t(copy[1])
                      : (row.description ?? '')
            const disabled = busyKey === row.key || row.isLocked || !row.editable
            const currentDraft = drafts[row.key]
            const committedText = formatConfigDraft(row.value)
            const draftValue = currentDraft ?? committedText
            const isDirty = currentDraft !== undefined && currentDraft !== committedText
            const readonlyText =
              row.key === 'model' && committedText === 'Default (recommended)'
                ? t('cfgModelDefault')
                : row.key === 'teammateDefaultModel' && committedText.startsWith('Auto (')
                  ? t('cfgTeammateAuto')
                  : row.key === 'teammateDefaultModel' && committedText === "Inherit leader's model"
                    ? t('cfgTeammateInherit')
                    : committedText || (row.key === 'language' ? t('cfgLangDefault') : '—')
            return (
              <div className="setrow cfg-row" key={row.key} data-config-key={row.key}>
                <div>
                  <div className="cfg-meta">
                    <b>{title}</b>
                    {isMod && <span className="badge idle">{row.provider.plugin}</span>}
                    {row.isLocked && <span className="badge idle">{t('cfgLocked')}</span>}
                    {isSensitiveMod ? (
                      <span className="badge idle">{t('cfgSensitive')}</span>
                    ) : (
                      !row.isLocked && !row.editable && <span className="badge idle">{t('cfgReadonly')}</span>
                    )}
                  </div>
                  <small>
                    {hint}
                    <code className="cfg-key">{row.key}</code>
                  </small>
                </div>
                <div className="cfg-control">
                  {row.kind === 'boolean' ? (
                    <button
                      className="switch"
                      type="button"
                      role="switch"
                      aria-checked={Boolean(row.value)}
                      aria-label={title}
                      disabled={disabled}
                      onClick={() => void save(row, !row.value)}
                    />
                  ) : Array.isArray(row.value) && row.editable && !row.isLocked ? (
                    <div className="cfg-inline-edit">
                      <input
                        type="text"
                        aria-label={title}
                        placeholder={t('cfgArrayPh')}
                        value={draftValue}
                        disabled={busyKey === row.key}
                        onFocus={() => {
                          focusedKeyRef.current = row.key
                        }}
                        onBlur={() => {
                          if (focusedKeyRef.current === row.key) focusedKeyRef.current = undefined
                        }}
                        onChange={e => {
                          const v = e.target.value
                          setDrafts(prev => ({ ...prev, [row.key]: v }))
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            if (isDirty) commitInline(row)
                          } else if (e.key === 'Escape') {
                            e.stopPropagation()
                            setDrafts(prev => {
                              const next = { ...prev }
                              delete next[row.key]
                              return next
                            })
                          }
                        }}
                      />
                      <button
                        type="button"
                        className={isDirty ? 'btn dirty' : 'btn'}
                        disabled={busyKey === row.key || !isDirty}
                        onClick={() => commitInline(row)}
                      >
                        {t('save')}
                      </button>
                    </div>
                  ) : row.kind === 'choice' && row.editable && !row.isLocked ? (
                    <select
                      aria-label={title}
                      value={String(row.value)}
                      disabled={disabled}
                      onChange={e => void save(row, e.target.value)}
                    >
                      {(row.options ?? []).map(opt => (
                        <option key={opt} value={opt}>
                          {isMod ? opt : formatEngineChoiceOption(t, row.key, opt)}
                        </option>
                      ))}
                    </select>
                  ) : row.key === 'language' && row.editable && !row.isLocked ? (() => {
                    const langState = resolveLanguageControlState(committedText, customLangOpen)
                    const customValue =
                      currentDraft !== undefined
                        ? currentDraft
                        : langState.isKnownPreset
                          ? ''
                          : committedText
                    const trimmedCustom = customValue.trim()
                    const showSaveCustom =
                      langState.showCustomInput &&
                      trimmedCustom.length > 0 &&
                      trimmedCustom !== committedText
                    return (
                      <div className="cfg-inline-edit">
                        <select
                          aria-label={title}
                          value={langState.selectValue}
                          disabled={disabled}
                          onChange={e => {
                            const next = e.target.value
                            if (next === CUSTOM_LANG_VALUE) {
                              setCustomLangOpen(true)
                              setDrafts(prev => ({
                                ...prev,
                                [row.key]: langState.isKnownPreset ? '' : committedText,
                              }))
                              queueMicrotask(() => customLangInputRef.current?.focus())
                              return
                            }
                            setCustomLangOpen(false)
                            setDrafts(prev => {
                              if (!(row.key in prev)) return prev
                              const copyDrafts = { ...prev }
                              delete copyDrafts[row.key]
                              return copyDrafts
                            })
                            if (next !== committedText) void save(row, next)
                          }}
                        >
                          <option value="">{t('cfgLangDefault')}</option>
                          {LANGUAGE_PRESETS.map(preset => (
                            <option key={preset} value={preset}>
                              {preset}
                            </option>
                          ))}
                          <option value={CUSTOM_LANG_VALUE}>{t('cfgLangCustom')}</option>
                        </select>
                        {langState.showCustomInput && (
                          <>
                            <input
                              ref={customLangInputRef}
                              type="text"
                              className="cfg-lang-custom"
                              aria-label={`${title} (${t('cfgLangCustom')})`}
                              placeholder={t('cfgLangPh')}
                              value={customValue}
                              disabled={busyKey === row.key}
                              onFocus={() => {
                                focusedKeyRef.current = row.key
                              }}
                              onBlur={() => {
                                if (focusedKeyRef.current === row.key) focusedKeyRef.current = undefined
                              }}
                              onChange={e => {
                                const v = e.target.value
                                setDrafts(prev => ({ ...prev, [row.key]: v }))
                              }}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  if (!trimmedCustom) {
                                    setCustomLangOpen(false)
                                    setDrafts(prev => {
                                      const next = { ...prev }
                                      delete next[row.key]
                                      return next
                                    })
                                    if (!langState.isKnownPreset) void save(row, '')
                                  } else if (trimmedCustom !== committedText) {
                                    void save(row, trimmedCustom)
                                  }
                                } else if (e.key === 'Escape') {
                                  e.stopPropagation()
                                  setDrafts(prev => {
                                    const next = { ...prev }
                                    delete next[row.key]
                                    return next
                                  })
                                  if (langState.isKnownPreset) setCustomLangOpen(false)
                                }
                              }}
                            />
                            <button
                              type="button"
                              className={showSaveCustom ? 'btn dirty' : 'btn'}
                              disabled={busyKey === row.key || !showSaveCustom}
                              onClick={() => void save(row, trimmedCustom)}
                            >
                              {t('save')}
                            </button>
                          </>
                        )}
                      </div>
                    )
                  })() : (row.kind === 'text' || row.kind === 'number') && row.editable && !row.isLocked ? (
                    <div className="cfg-inline-edit">
                      <input
                        type={row.kind === 'number' ? 'number' : 'text'}
                        aria-label={title}
                        value={draftValue}
                        disabled={busyKey === row.key}
                        onFocus={() => {
                          focusedKeyRef.current = row.key
                        }}
                        onBlur={() => {
                          if (focusedKeyRef.current === row.key) focusedKeyRef.current = undefined
                        }}
                        onChange={e => {
                          const v = e.target.value
                          setDrafts(prev => ({ ...prev, [row.key]: v }))
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            if (isDirty) commitInline(row)
                          } else if (e.key === 'Escape') {
                            e.stopPropagation()
                            setDrafts(prev => {
                              const next = { ...prev }
                              delete next[row.key]
                              return next
                            })
                          }
                        }}
                      />
                      <button
                        type="button"
                        className={isDirty ? 'btn dirty' : 'btn'}
                        disabled={busyKey === row.key || !isDirty}
                        onClick={() => commitInline(row)}
                      >
                        {t('save')}
                      </button>
                    </div>
                  ) : isSensitiveMod ? (
                    <span className="badge idle cfg-readonly">{t('cfgConfigureInPlugins')}</span>
                  ) : (
                    <span className="mono badge idle cfg-readonly" title={readonlyText}>
                      {readonlyText}
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Settings pane: General, Usage, and interactive /config tabs. */
export function SettingsBody({
  t,
  lang,
  setLang,
  theme,
  setTheme,
  palette,
  setPalette,
  motion,
  setMotion,
  initialTab,
  workspace,
  settings,
  onSettings,
  account,
  usage,
  models,
  control,
  sessionId,
  projectId,
  flash,
  configRevision,
  onConfigSynced,
}: {
  t: T
  lang: Lang
  setLang: (lang: Lang) => void
  theme: Theme
  setTheme: (theme: Theme) => void
  palette: Palette
  setPalette: (palette: Palette) => void
  motion: Motion
  setMotion: (motion: Motion) => void
  /** The tab to open on (`/usage` opens Usage, `/config` opens Config). */
  initialTab?: SettingsTab
  workspace?: string
  settings?: WebSettings
  onSettings: (patch: { uiName?: string; features?: Partial<Record<FeatureKey, boolean>> }) => void
  account?: Account
  usage: UsageSource
  models: ModelOption[]
  control?: Control
  sessionId?: string
  projectId?: string
  flash?: (text: string) => void
  configRevision?: number
  onConfigSynced?: (key?: string, value?: unknown) => void
}) {
  const [tab, setTab] = useState<Exclude<SettingsTab, 'features'>>(() => normalizeSettingsTab(initialTab))
  useEffect(() => {
    if (initialTab) setTab(normalizeSettingsTab(initialTab))
  }, [initialTab])
  const [uiName, setUiName] = useState(settings?.uiName ?? '')
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined)
  const loadedName = settings?.uiName
  useEffect(() => {
    if (loadedName !== undefined && !typing.current) setUiName(loadedName)
  }, [loadedName])
  const changeName = (value: string) => {
    setUiName(value)
    clearTimeout(typing.current)
    typing.current = setTimeout(() => {
      typing.current = undefined
      onSettings({ uiName: value.trim() })
    }, 400)
  }
  const desktop = isDesktop()
  const tabs = [
    ['general', t('general')],
    ['usage', t('usageTab')],
    ['config', t('configTab')],
  ] as const
  return (
    <>
      <div className="settabs">
        {tabs.map(([key, label]) => (
          <button type="button" key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'general' && (
        <div>
          <div className="setrow">
            <div>
              <b>{t('uiLanguage')}</b>
              <small>{t(desktop ? 'uiLanguageHintDesktop' : 'uiLanguageHint')}</small>
            </div>
            <Seg label="Language" value={lang} options={LANGS.map(l => ({ value: l.id, label: l.label }))} onChange={setLang} />
          </div>
          <div className="setrow">
            <div>
              <b>{t('uiName')}</b>
              <small>{t(desktop ? 'uiNameHintDesktop' : 'uiNameHint')}</small>
            </div>
            <input
              id="ui-name-input"
              className="mono"
              maxLength={32}
              value={uiName}
              placeholder="EsonClaw"
              aria-label="uiName"
              disabled={!settings}
              onChange={e => changeName(e.target.value)}
            />
          </div>
          <div className="setrow">
            <div>
              <b>{t('appearance')}</b>
              <small>{t(desktop ? 'appearanceHintDesktop' : 'appearanceHint')}</small>
            </div>
            <Seg
              label={t('appearance')}
              value={theme}
              options={[
                { value: 'system', label: t('themeSystem') },
                { value: 'light', label: t('themeLight') },
                { value: 'dark', label: t('themeDark') },
              ]}
              onChange={setTheme}
            />
          </div>
          <div className="setrow">
            <div>
              <b>{t('palette')}</b>
              <small>{t('paletteHint')}</small>
            </div>
            <Seg
              label={t('palette')}
              value={palette}
              options={PALETTES.map(([value, key, a, b]) => ({
                value,
                label: (
                  <>
                    <span className="swatch" aria-hidden="true">
                      <i style={{ background: a }} />
                      <i style={{ background: b }} />
                    </span>
                    {t(key)}
                  </>
                ),
              }))}
              onChange={setPalette}
            />
          </div>
          <div className="setrow">
            <div>
              <b>{t('motion')}</b>
              <small>{t(desktop ? 'motionHintDesktop' : 'motionHint')}</small>
            </div>
            <Seg
              label={t('motion')}
              value={motion}
              options={[
                { value: 'system', label: t('motionSystem') },
                { value: 'reduce', label: t('motionReduce') },
              ]}
              onChange={setMotion}
            />
          </div>
          {workspace && (
            <div className="setrow">
              <div>
                <b>{t('workDir')}</b>
                <small>{t('workDirHint')}</small>
              </div>
              <span className="mono">{workspace}</span>
            </div>
          )}
          {desktop ? (
            <div className="setrow" data-desktop-config>
              <div>
                <b>{t('desktopDataDir')}</b>
                <small>{t('desktopDataDirHint')}</small>
              </div>
              <span className="mono">~/.claude/desktop/</span>
            </div>
          ) : (
            <>
              <div className="setrow">
                <div>
                  <b>{t('accessAddress')}</b>
                  <small>{t('accessAddressHint')}</small>
                </div>
                <span className="mono">{typeof location !== 'undefined' ? location.host : ''}</span>
              </div>
              <div className="setrow">
                <div>
                  <b>{t('lanAccess')}</b>
                  <small>{t('lanAccessHint')}</small>
                </div>
                <span className={`badge ${settings?.allow_local_network ? 'completed' : 'idle'}`}>
                  {t(settings?.allow_local_network ? 'lanOn' : 'lanOff')}
                </span>
              </div>
            </>
          )}
        </div>
      )}
      {tab === 'usage' && <UsageTab t={t} lang={lang} account={account} source={usage} models={models} />}
      {tab === 'config' && (
        <ConfigTab
          t={t}
          control={control}
          sessionId={sessionId}
          projectId={projectId}
          flash={flash}
          configRevision={configRevision}
          onConfigSynced={onConfigSynced}
        />
      )}
    </>
  )
}
