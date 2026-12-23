// Read-only control requests a host app (the VS Code extension, Desktop)
// sends to draw its own /status, /usage, /memory, /skills, /hooks,
// /permissions, /sandbox, /diff, /export and @-mention widgets.
import { feature } from 'bun:bundle'
import { existsSync } from 'fs'
import { join } from 'path'
import stripAnsi from 'strip-ansi'
import {
  getModelUsage,
  getOriginalCwd,
  getPlanSlugCache,
  getSessionId,
  getTotalAPIDuration,
  getTotalCostUSD,
  getTotalDuration,
  getTotalLinesAdded,
  getTotalLinesRemoved,
} from '../bootstrap/state.js'
import { type Command, getCommandName } from '../commands.js'
import { getDefaultExportFilename } from '../commands/export/export.js'
import {
  buildDiagnostics,
  buildPrimarySection,
  buildSecondarySection,
  buildStatusUsage,
} from '../components/Settings/Status.js'
import { formatTotalCost } from '../cost-tracker.js'
import { generateFileSuggestions } from '../hooks/fileSuggestions.js'
import { scanMemoryFiles } from '../memdir/memoryScan.js'
import { getAutoMemPath, isAutoMemoryEnabled } from '../memdir/paths.js'
import {
  fetchUtilization,
  getModelScopedUsageLimits,
  type RateLimit,
  type Utilization,
} from '../services/api/usage.js'
import { usageResetTimestamp } from '../services/api/usage-types.js'
import { isAutoDreamEnabled } from '../services/autoDream/config.js'
import { readLastConsolidatedAt } from '../services/autoDream/consolidationLock.js'
import { estimateSkillFrontmatterTokens } from '../skills/loadSkillsDir.js'
import type { AppState } from '../state/AppState.js'
import { isLocalShellTask } from '../tasks/LocalShellTask/guards.js'
import { isTerminalTask } from '../tasks/TerminalTask.js'
import { getTaskListId, listTasks } from '../utils/tasks.js'
import { getAgentMemoryDir } from '../tools/AgentTool/agentMemory.js'
import { getMonitorEvents } from '../tools/MonitorTool/monitorEvents.js'
import { getTerminalScreen } from '../tools/TerminalTool/TerminalTool.js'
import type { Tools } from '../Tool.js'
import type { Message } from '../types/message.js'
import { getSubscriptionType } from '../utils/auth.js'
import { clearMemoryFileCaches, getMemoryFiles } from '../utils/claudemd.js'
import { getCwd } from '../utils/cwd.js'
import { logForDebugging } from '../utils/debug.js'
import { getClaudeConfigHomeDir, isSafeMode } from '../utils/envUtils.js'
import { errorMessage } from '../utils/errors.js'
import { renderMessagesToPlainText } from '../utils/exportRenderer.js'
import { tailFile } from '../utils/fsOperations.js'
import { formatRelativeTimeAgo } from '../utils/format.js'
import { fetchGitDiff, fetchGitDiffHunks } from '../utils/gitDiff.js'
import {
  getHookEventMetadata,
  getSortedMatchersForEvent,
  groupHooksByEventAndMatcher,
  type HookEventMetadata,
} from '../utils/hooks/hooksConfigManager.js'
import { getHookDisplayText, hookSourceDescriptionDisplayString } from '../utils/hooks/hooksSettings.js'
import { projectIsInGitRepo } from '../utils/memory/versions.js'
import { shouldAllowManagedPermissionRulesOnly } from '../utils/permissions/permissionsLoader.js'
import { getPlan, getPlanFilePath } from '../utils/plans.js'
import { getPlatform } from '../utils/platform.js'
import {
  getConfiguredFilesystemGrants,
  getConfiguredNetworkAllowances,
  isUnsandboxedFallbackClosedByTrustedSource,
  SandboxManager,
  shouldAllowManagedSandboxDomainsOnly,
} from '../utils/sandbox/sandbox-adapter.js'
import { getSettingSourceName } from '../utils/settings/constants.js'
import {
  getSettings_DEPRECATED,
  getSettingsForSource,
} from '../utils/settings/settings.js'
import { renderToString } from '../utils/staticRender.js'
import type { Diagnostic, Property } from '../utils/status.js'
import { getTaskOutputPath } from '../utils/task/diskOutput.js'

/* eslint-disable @typescript-eslint/no-require-imports */
const teamMemPaths = feature('TEAMMEM')
  ? (require('../memdir/teamMemPaths.js') as typeof import('../memdir/teamMemPaths.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

// Wide enough that no status value wraps.
const STATUS_TEXT_COLUMNS = 400

async function toText(value: Property['value'] | Diagnostic): Promise<string> {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.join(', ')
  return (await renderToString(value, STATUS_TEXT_COLUMNS)).trim()
}

async function toRows(properties: Property[]) {
  return Promise.all(
    properties.map(async ({ label, value }) => ({
      ...(label === undefined ? {} : { label }),
      value: await toText(value),
    })),
  )
}

export async function buildStatusResponse(appState: AppState) {
  const [usage, diagnostics] = await Promise.all([
    buildStatusUsage(),
    buildDiagnostics(),
  ])
  const sections = [
    { title: 'Session', rows: await toRows(buildPrimarySection(usage)) },
    {
      title: 'Environment',
      rows: await toRows(
        buildSecondarySection({
          mainLoopModel: appState.mainLoopModel,
          mcp: appState.mcp,
          theme: 'dark',
          ideInstallationStatus: null,
        }),
      ),
    },
    {
      title: 'System Diagnostics',
      rows: await Promise.all(diagnostics.map(async d => ({ value: await toText(d) }))),
    },
  ]
  return { sections: sections.filter(section => section.rows.length > 0) }
}

const window = (limit: RateLimit | null | undefined) =>
  limit ? {
    utilization: limit.utilization,
    resets_at: usageResetTimestamp.safeParse(limit.resets_at).data ?? null,
  } : null

// ChatGPT reports its windows as primary/secondary; dev maps them onto
// seven_day/seven_day_sonnet for the Usage tab, so place them by length.
export function chatGPTRateLimits(utilization: Utilization) {
  const windows = [utilization.seven_day, utilization.seven_day_sonnet].filter(
    (w): w is RateLimit => !!w,
  )
  const fiveHour = windows.find(w => w.window_minutes === 300)
  const sevenDay = windows.find(w => w.window_minutes === 7 * 24 * 60)
  return {
    five_hour: window(fiveHour),
    seven_day: window(sevenDay),
    // chatgpt_limits repeats the two windows placed above; keep only the rest.
    model_scoped: (utilization.chatgpt_limits ?? []).filter(
      row => row.limit !== fiveHour && row.limit !== sevenDay,
    ).map(row => ({
      display_name: row.title,
      utilization: row.limit.utilization,
      resets_at: row.limit.resets_at,
    })),
  }
}

function claudeRateLimits(utilization: Utilization) {
  const standardWindow = (
    legacy: RateLimit | null | undefined,
    kind: 'session' | 'weekly_all',
    group: 'session' | 'weekly',
  ) => {
    const legacyUsage = typeof legacy?.utilization === 'number' && Number.isFinite(legacy.utilization)
      ? legacy.utilization : null
    const legacyReset = usageResetTimestamp.safeParse(legacy?.resets_at).data ?? null
    if (legacyUsage !== null && legacyReset !== null) {
      return { utilization: legacyUsage, resets_at: legacyReset }
    }
    const rows = Array.isArray(utilization.limits) ? utilization.limits.filter(row => row?.kind === kind) : []
    // A second row with the same kind makes the fallback ambiguous, even if only one row otherwise matches.
    const row = rows.length === 1 ? rows[0] : undefined
    const fallback = row?.group === group && !Object.values(row.scope ?? {}).some(value => value != null)
      ? row : undefined
    const percent = fallback?.percent
    const reportedUsage = legacyUsage ?? (typeof percent === 'number' && Number.isFinite(percent) ? percent : null)
    const resets_at = legacyReset ?? usageResetTimestamp.safeParse(fallback?.resets_at).data ?? null
    return legacy || reportedUsage !== null || resets_at !== null
      ? { utilization: reportedUsage, resets_at } : null
  }
  return {
    five_hour: standardWindow(utilization.five_hour, 'session', 'session'),
    seven_day: standardWindow(utilization.seven_day, 'weekly_all', 'weekly'),
    seven_day_oauth_apps: window(utilization.seven_day_oauth_apps),
    seven_day_opus: window(utilization.seven_day_opus),
    seven_day_sonnet: window(utilization.seven_day_sonnet),
    ...(utilization.limits
      ? {
          model_scoped: getModelScopedUsageLimits(utilization.limits).map(row => ({
            display_name: row.title,
            model_name: row.modelName,
            utilization: row.limit.utilization,
            resets_at: usageResetTimestamp.safeParse(row.limit.resets_at).data ?? null,
          })),
        }
      : {}),
    extra_usage: utilization.extra_usage ?? null,
  }
}

function chatGPTCreditSummary(credits: Utilization['credits']) {
  if (credits?.unlimited === true) return { unlimited: true as const }
  const reported = credits?.balance
  const balance = typeof reported === 'string' ? reported.trim() : reported
  if (typeof balance === 'number' ? Number.isFinite(balance) && balance >= 0
      : typeof balance === 'string' && /^\d+(?:\.\d+)?$/.test(balance)) {
    return { balance }
  }
  return undefined
}

export async function buildUsageResponse() {
  let utilization: Utilization | null = null
  try {
    utilization = await fetchUtilization()
  } catch (error) {
    logForDebugging(`get_usage: rate limits unavailable: ${errorMessage(error)}`, {
      level: 'warn',
    })
    utilization = null
  }
  const source = utilization?.source
  const isChatGPT = source === 'chatgpt'
  const credits = isChatGPT ? chatGPTCreditSummary(utilization.credits) : undefined
  const resetCount = isChatGPT ? utilization.rate_limit_reset_credits?.available_count : undefined
  return {
    ...(source && { source }),
    ...(credits && { credits }),
    ...(typeof resetCount === 'number' && Number.isSafeInteger(resetCount) && resetCount >= 0 && {
      rate_limit_reset_credits: { available_count: resetCount },
    }),
    session: {
      total_cost_usd: getTotalCostUSD(),
      total_api_duration_ms: getTotalAPIDuration(),
      total_duration_ms: getTotalDuration(),
      total_lines_added: getTotalLinesAdded(),
      total_lines_removed: getTotalLinesRemoved(),
      model_usage: getModelUsage(),
    },
    subscription_type: isChatGPT
      ? (utilization?.plan_type ?? null)
      : getSubscriptionType(),
    rate_limits_available: utilization !== null,
    rate_limits: utilization
      ? isChatGPT
        ? chatGPTRateLimits(utilization)
        : claudeRateLimits(utilization)
      : null,
    // dev has no local transcript behavior scan.
    behaviors: null,
  }
}

export function buildSessionCostResponse() {
  return { text: stripAnsi(formatTotalCost()) }
}

export function buildBinaryVersionResponse() {
  return {
    version: MACRO.VERSION,
    ...(MACRO.BUILD_TIME ? { buildTime: MACRO.BUILD_TIME } : {}),
  }
}

export async function buildFileSuggestionsResponse(query: string) {
  const items = await generateFileSuggestions(query, true)
  return {
    suggestions: items.map(item => {
      const score = (item.metadata as { score?: number } | undefined)?.score
      return {
        path: item.displayText,
        ...(typeof score === 'number' ? { score } : {}),
      }
    }),
    cwd: getCwd(),
  }
}

export function buildPlanResponse() {
  // Never mint a slug: a session that has not planned has none cached.
  if (!getPlanSlugCache().has(getSessionId())) return { exists: false }
  const content = getPlan()
  return content === null
    ? { exists: false }
    : { exists: true, content, path: getPlanFilePath() }
}

export async function buildExportConversationResponse(
  messages: Message[],
  tools: Tools,
) {
  return {
    text: await renderMessagesToPlainText(messages, tools),
    default_filename: getDefaultExportFilename(messages),
  }
}

export async function buildMemoryDialogResponse(appState: AppState) {
  clearMemoryFileCaches()
  const loaded = (await getMemoryFiles()).filter(
    f => f.type !== 'AutoMem' && f.type !== 'TeamMem',
  )
  const userPath = join(getClaudeConfigHomeDir(), 'CLAUDE.md')
  const projectPath = join(getOriginalCwd(), 'CLAUDE.md')
  const projectAltPath = join(getOriginalCwd(), '.claude', 'CLAUDE.md')
  const isGit = projectIsInGitRepo(getOriginalCwd())
  const files = loaded.map(f => {
    const kind =
      f.path === userPath ? 'user'
        : f.path === projectPath ? 'project'
          : f.path === projectAltPath ? 'project-alt'
            : f.type === 'Local' ? 'local'
              : 'other'
    return { kind, path: f.path, parent: f.parent }
  })
  if (!files.some(f => f.kind === 'user')) files.unshift({ kind: 'user', path: userPath, parent: undefined })
  if (!files.some(f => f.kind === 'project')) {
    files.splice(1, 0, { kind: 'project', path: projectPath, parent: undefined })
  }
  const labels: Record<string, string> = {
    user: 'User instructions',
    project: 'Project instructions',
    'project-alt': 'Project instructions (.claude/CLAUDE.md)',
    local: 'Local instructions',
  }
  const descriptions: Record<string, string> = {
    user: 'Saved in ~/.claude/CLAUDE.md',
    project: `${isGit ? 'Checked in at' : 'Saved in'} ./CLAUDE.md`,
    'project-alt': `${isGit ? 'Checked in at' : 'Saved in'} ./.claude/CLAUDE.md`,
    local: 'Saved in ./CLAUDE.local.md',
  }

  const autoMemoryOn = isAutoMemoryEnabled()
  const folders: { kind: 'auto' | 'team' | 'agent'; path: string; label: string; description: string }[] = []
  if (autoMemoryOn) {
    folders.push({ kind: 'auto', path: getAutoMemPath(), label: 'Open auto-memory folder', description: '' })
    if (feature('TEAMMEM') && teamMemPaths!.isTeamMemoryEnabled()) {
      folders.push({ kind: 'team', path: teamMemPaths!.getTeamMemPath(), label: 'Open team memory folder', description: '' })
    }
    for (const agent of appState.agentDefinitions.activeAgents) {
      if (agent.memory) {
        folders.push({
          kind: 'agent',
          path: getAgentMemoryDir(agent.agentType, agent.memory),
          label: `Open ${agent.agentType} agent memory`,
          description: `${agent.memory} scope`,
        })
      }
    }
  }

  let memories
  if (autoMemoryOn) {
    const dir = getAutoMemPath()
    const index = join(dir, 'MEMORY.md')
    const headers = await scanMemoryFiles(dir, new AbortController().signal)
    memories = [
      ...(existsSync(index)
        ? [{ name: 'MEMORY.md', path: index, description: null, type: null, modified_ms: 0 }]
        : []),
      ...headers.map(m => ({
        name: m.filename,
        path: m.filePath,
        description: m.description,
        type: m.type ?? null,
        modified_ms: m.mtimeMs,
      })),
    ]
  }

  const dreamRunning = Object.values(appState.tasks).some(
    t => t.type === 'dream' && t.status === 'running',
  )
  const lastDreamAt = autoMemoryOn && !dreamRunning ? await readLastConsolidatedAt() : null
  const dreamOn = isAutoDreamEnabled()
  return {
    files: files.map(f => ({
      kind: f.kind,
      path: f.path,
      label: labels[f.kind] ?? f.path,
      description: descriptions[f.kind] ?? (f.parent ? '@-imported' : ''),
      exists: existsSync(f.path),
    })),
    folders,
    ...(memories ? { memories } : {}),
    auto_memory: { enabled: autoMemoryOn, toggleable: true, status: autoMemoryOn ? 'on' : 'off' },
    auto_dream: {
      shown: autoMemoryOn,
      enabled: dreamOn,
      toggleable: autoMemoryOn,
      status: dreamOn ? 'on' : 'off',
      detail: dreamRunning
        ? 'running'
        : lastDreamAt === null
          ? ''
          : lastDreamAt === 0
            ? 'never'
            : `last ran ${formatRelativeTimeAgo(new Date(lastDreamAt))}`,
    },
  }
}

const SKILL_LOADERS = new Set(['skills', 'commands_DEPRECATED', 'plugin', 'mcp', 'codex_app'])

export function buildSkillsDialogResponse(commands: Command[]) {
  const skills = commands.filter(
    cmd => cmd.type === 'prompt' && SKILL_LOADERS.has(cmd.loadedFrom ?? ''),
  )
  const sourceLabel = (cmd: Command) =>
    cmd.type !== 'prompt' ? 'unknown'
      : cmd.loadedFrom === 'codex_app' ? 'codex app'
        : cmd.source === 'plugin' || cmd.source === 'mcp' || cmd.source === 'builtin' || cmd.source === 'bundled'
          ? cmd.source
          : getSettingSourceName(cmd.source)
  return {
    skills: skills
      .map(cmd => ({
        name: cmd.name,
        display_name: getCommandName(cmd),
        description: cmd.description,
        source: sourceLabel(cmd),
        tokens: cmd.type === 'prompt' ? estimateSkillFrontmatterTokens(cmd) : 0,
        state: cmd.disableModelInvocation ? 'user-invocable-only' : 'on',
        ...(cmd.disableModelInvocation
          ? { locked_by: 'author' }
          : cmd.type === 'prompt' && cmd.source === 'plugin'
            ? { locked_by: 'plugin' }
            : {}),
        advertised: cmd.userInvocable !== false && !cmd.isHidden,
        handles: {},
      }))
      .sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name)),
  }
}

const HOOK_CONTENT_LABELS: Record<string, string> = {
  command: 'Command',
  prompt: 'Prompt',
  agent: 'Prompt',
  http: 'URL',
}

export function buildSandboxDialogResponse() {
  const platformSupported = SandboxManager.isSupportedPlatform()
  const supported = platformSupported && SandboxManager.isPlatformInEnabledList()
  const unsupportedReason = supported
    ? undefined
    : !platformSupported
      ? getPlatform() === 'wsl'
        ? 'wsl1'
        : 'platform'
      : 'excluded_platform'
  const dependencies = supported
    ? SandboxManager.checkDependencies()
    : { errors: [], warnings: [] }
  const enabledInSettings = SandboxManager.isSandboxEnabledInSettings()
  const enabled = SandboxManager.isSandboxingEnabled()
  const unavailableReason = SandboxManager.getSandboxUnavailableReason()
  const locked = SandboxManager.areSandboxSettingsLockedByPolicy()
  const sandbox = getSettings_DEPRECATED()?.sandbox
  const grants = getConfiguredFilesystemGrants()
  const network = getConfiguredNetworkAllowances()
  return {
    supported,
    ...(unsupportedReason !== undefined && { unsupported_reason: unsupportedReason }),
    locked,
    overrides_locked: locked || isUnsandboxedFallbackClosedByTrustedSource(),
    enabled,
    enabled_in_settings: enabledInSettings,
    ...(unavailableReason !== undefined && { unavailable_reason: unavailableReason }),
    mode: !enabledInSettings
      ? 'disabled'
      : SandboxManager.isAutoAllowBashIfSandboxedEnabled()
        ? 'auto-allow'
        : 'regular',
    // Auto-allow works on every platform the sandbox runs on, and no
    // setting forces the sandbox on.
    auto_allow_available: true,
    no_sandbox_allowed: true,
    unsandboxed_fallback: SandboxManager.areUnsandboxedCommandsAllowed(),
    dependencies: { errors: dependencies.errors, warnings: dependencies.warnings },
    excluded_commands: SandboxManager.getExcludedCommands(),
    restrictions: {
      fs_deny_read: sandbox?.filesystem?.denyRead ?? [],
      fs_allow_read: grants.allowRead.map(g => g.pattern),
      fs_allow_write: grants.allowWrite.map(g => g.pattern),
      fs_deny_write: sandbox?.filesystem?.denyWrite ?? [],
      network_allowed_domains: sandbox?.network?.allowedDomains ?? [],
      network_denied_domains: sandbox?.network?.deniedDomains ?? [],
      network_managed: shouldAllowManagedSandboxDomainsOnly(),
      unix_sockets: network.allowUnixSockets ?? [],
      allow_all_unix_sockets: network.allowAllUnixSockets === true,
      ignored_glob_patterns: enabled ? SandboxManager.getLinuxGlobPatternWarnings() : [],
    },
  }
}

export function buildHooksListingResponse(appState: AppState, toolNames: string[]) {
  const metadata: Record<string, HookEventMetadata> = getHookEventMetadata(toolNames)
  const grouped = groupHooksByEventAndMatcher(appState, toolNames)
  const eventCatalog = Object.entries(metadata).map(([name, m]) => ({
    name,
    summary: m.summary,
    supportsMatcher: m.matcherMetadata !== undefined,
  }))
  const hooks = eventCatalog.flatMap(({ name }) => {
    const event = name as keyof typeof grouped
    return getSortedMatchersForEvent(grouped, event).flatMap(matcher =>
      (grouped[event][matcher] ?? []).map(hook => {
        const config = hook.config as typeof hook.config & {
          timeout?: number
          statusMessage?: string
          once?: boolean
          async?: boolean
          if?: string
        }
        const commandText = getHookDisplayText({ ...config, statusMessage: undefined } as typeof config)
        return {
          event: name,
          matcher,
          source: hook.source,
          sourceLabel: hookSourceDescriptionDisplayString(hook.source),
          ...(hook.pluginName ? { pluginName: hook.pluginName } : {}),
          type: config.type,
          displayText: getHookDisplayText(config),
          commandText,
          contentLabel: HOOK_CONTENT_LABELS[config.type] ?? 'Command',
          ...(config.if ? { condition: config.if } : {}),
          ...(typeof config.timeout === 'number' ? { timeout: config.timeout } : {}),
          ...(config.statusMessage ? { statusMessage: config.statusMessage } : {}),
          ...(config.once ? { runsOnce: true } : {}),
          ...(config.async ? { runsInBackground: true } : {}),
        }
      }),
    )
  })
  const policy = getSettingsForSource('policySettings')
  const counts = new Map<string, number>()
  for (const hook of hooks) counts.set(hook.event, (counts.get(hook.event) ?? 0) + 1)
  return {
    events: eventCatalog
      .filter(e => counts.has(e.name))
      .map(e => ({ ...e, hookCount: counts.get(e.name)! })),
    hooks,
    eventCatalog,
    policy: {
      disabledByPolicy: policy?.disableAllHooks === true,
      managedOnly: policy?.allowManagedHooksOnly === true,
      pluginOnly: policy?.strictPluginOnlyCustomization !== undefined && policy?.strictPluginOnlyCustomization !== false,
      allDisabled: appState.settings.disableAllHooks === true,
      policyHookCount: Object.values(policy?.hooks ?? {}).flatMap(m => m ?? []).flatMap(m => m.hooks).length,
    },
    ...(isSafeMode()
      ? {
          safeMode: {
            managedHooksStillApply: Object.keys(policy ?? {}).length > 0,
            exitHint: !process.argv.includes('--safe-mode')
              ? 'unset CLAUDE_CODE_SAFE_MODE'
              : process.env.CLAUDE_CODE_SESSION_KIND === 'bg'
                ? 'run /stop, then claude --resume from your shell'
                : 'restart without --safe-mode',
          },
        }
      : {}),
  }
}

const PERSISTENT_RULE_SOURCES = new Set(['userSettings', 'projectSettings', 'localSettings'])
const SESSION_RULE_SOURCES = new Set(['cliArg', 'session'])

export function buildPermissionRulesResponse(appState: AppState) {
  const context = appState.toolPermissionContext
  const managedOnly = shouldAllowManagedPermissionRulesOnly()
  const rules = (
    [
      ['allow', context.alwaysAllowRules],
      ['deny', context.alwaysDenyRules],
      ['ask', context.alwaysAskRules],
    ] as const
  ).flatMap(([behavior, bySource]) =>
    Object.entries(bySource).flatMap(([source, list]) =>
      (list ?? []).map(rule => ({
        behavior,
        source,
        rule,
        editability: PERSISTENT_RULE_SOURCES.has(source)
          ? 'persistent'
          : SESSION_RULE_SOURCES.has(source)
            ? 'session'
            : 'readonly',
      })),
    ),
  )
  return {
    state: {
      rules,
      workspaceDirectories: Array.from(
        context.additionalWorkingDirectories as unknown as ReadonlyMap<string, { source: string }>,
        ([path, dir]) => ({ path, source: dir.source }),
      ),
      originalCwd: getOriginalCwd(),
      managedOnly,
    },
  }
}

export async function buildWorkspaceDiffResponse() {
  const diff = await fetchGitDiff()
  if (!diff) return { diff: null }
  const hunks = await fetchGitDiffHunks()
  return {
    diff: {
      stats: diff.stats,
      perFileStats: [...diff.perFileStats].map(([path, stats]) => ({
        path,
        added: stats.added,
        removed: stats.removed,
        isBinary: stats.isBinary,
        isUntracked: stats.isUntracked === true,
      })),
      skippedLarge: [],
      restricted: [],
      source: { kind: 'working-tree' },
      hunks: [...hunks].map(([path, fileHunks]) => ({
        path,
        hunks: fileHunks.map(h => ({
          oldStart: h.oldStart,
          oldLines: h.oldLines,
          newStart: h.newStart,
          newLines: h.newLines,
          lines: h.lines,
        })),
      })),
    },
  }
}

const TASK_OUTPUT_TAIL_BYTES = 8 * 1024
// A shell task's id (generateTaskId with the local_bash prefix). An ended
// task leaves AppState, so its output stays readable by an id of this shape.
const SHELL_TASK_ID = /^b[0-9a-z]{8}$/

export async function buildTaskOutputResponse(
  appState: AppState,
  taskId: string,
  format?: 'screen',
) {
  const task = appState.tasks[taskId]
  // Fork-only: a Terminal tool session answers with its current screen text,
  // the same preview the TUI's terminal dialog shows. `format: "screen"` adds
  // the screen as rows of colored spans from the emulator's cell buffer; once
  // the PTY session is gone only the plain preview lines are left.
  if (isTerminalTask(task)) {
    const bytes = Buffer.byteLength(task.preview)
    const text = { output: task.preview, total_bytes: bytes, truncated: false }
    if (format !== 'screen') return text
    const screen = getTerminalScreen(task.sessionId) ?? {
      cols: task.cols,
      rows: task.rows,
      lines: task.preview.split('\n').map(line => (line ? [{ text: line }] : [])),
    }
    return { ...text, screen }
  }
  if (task ? !isLocalShellTask(task) : !SHELL_TASK_ID.test(taskId)) {
    throw new Error('get_task_output: no shell or Monitor task with that task_id in this session')
  }
  try {
    const { content, bytesTotal, bytesRead } = await tailFile(
      getTaskOutputPath(taskId),
      TASK_OUTPUT_TAIL_BYTES,
    )
    return { output: content, total_bytes: bytesTotal, truncated: bytesTotal > bytesRead }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { output: '', total_bytes: 0, truncated: false }
    }
    throw error
  }
}

const BACKGROUND_TAIL_BYTES = 2048

async function lastOutputLine(taskId: string): Promise<string> {
  try {
    const { content } = await tailFile(getTaskOutputPath(taskId), BACKGROUND_TAIL_BYTES)
    const lines = stripAnsi(content).replace(/\r\n/g, '\n').split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!.split('\r').at(-1)!.trim()
      if (line) return line
    }
    return ''
  } catch {
    return ''
  }
}

/**
 * Fork-only `get_background_tasks`: what a host's Terminals, Monitor and
 * Background Tasks panes show beyond the task_* events, which carry no
 * command, size, exit code, output or monitor events.
 */
export async function buildBackgroundTasksResponse(appState: AppState, now = Date.now()) {
  const tasks = await Promise.all(
    Object.values(appState.tasks).map(async task => {
      const base = {
        task_id: task.id,
        task_type: task.type,
        description: task.description,
        status: task.status,
        duration_ms: Math.max(0, (task.endTime ?? now) - task.startTime - (task.totalPausedMs ?? 0)),
      }
      if (isTerminalTask(task)) {
        return {
          ...base,
          command: task.requestedCommand ?? [task.command, ...task.args].join(' '),
          cols: task.cols,
          rows: task.rows,
          ...(task.exitCode !== undefined && task.exitCode !== null && { exit_code: task.exitCode }),
          ...(task.agentId && { agent_id: task.agentId }),
        }
      }
      if (isLocalShellTask(task)) {
        const kind = task.kind ?? 'bash'
        return {
          ...base,
          kind,
          command: task.command,
          ...(task.result && { exit_code: task.result.code }),
          ...(task.agentId && { agent_id: task.agentId }),
          ...(kind === 'monitor'
            ? { events: getMonitorEvents(task.id) }
            : { tail: await lastOutputLine(task.id) }),
        }
      }
      if (task.type === 'monitor_mcp') {
        return {
          ...base,
          kind: 'monitor_mcp' as const,
          ...(task.serverName && { server_name: task.serverName }),
          ...(task.resourceUris && { resource_uris: task.resourceUris }),
          ...(task.events && { subscribed_events: task.events }),
          ...(task.timeoutMs !== undefined && { timeout_ms: task.timeoutMs }),
          ...(task.agentId && { agent_id: task.agentId }),
          events: getMonitorEvents(task.id),
        }
      }
      return task.type === 'dream' ? base : undefined
    }),
  )
  return { tasks: tasks.filter(task => task !== undefined) }
}

/**
 * Fork-only `get_task_list`: the shared task list (TaskCreate / TaskUpdate),
 * which teammates and workers change outside the lead's transcript.
 */
export async function buildTaskListResponse() {
  const tasks = await listTasks(getTaskListId())
  return {
    tasks: tasks.map(task => ({
      id: task.id,
      subject: task.subject,
      status: task.status,
      ...(task.activeForm && { activeForm: task.activeForm }),
    })),
  }
}
