import type { SDKAutocompactStateMessage } from '../../entrypoints/agentSdkTypes.js'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import { hasPermissionsToUseTool } from '../../utils/permissions/permissions.js'
import { feature } from 'bun:bundle'
import {
  getCliAutoCompactWindow,
  getSdkBetas,
  markPostCompaction,
} from 'src/bootstrap/state.js'
import type { QuerySource } from '../../constants/querySource.js'
import type { ToolUseContext } from '../../Tool.js'
import type { Message } from '../../types/message.js'
import { getGlobalConfig } from '../../utils/config.js'
import {
  type ContextWindowSource,
  getContextWindowForModel,
  getContextWindowTiers,
  resolveContextWindow,
} from '../../utils/context.js'
import { createAttachmentMessage } from '../../utils/attachments.js'
import { logForDebugging } from '../../utils/debug.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { errorMessage, hasExactErrorMessage } from '../../utils/errors.js'
import type { CacheSafeParams } from '../../utils/forkedAgent.js'
import { getMessagesAfterCompactBoundary } from '../../utils/messages.js'
import { getCanonicalName } from '../../utils/model/model.js'
import { isModelAllowed } from '../../utils/model/modelAllowlist.js'
import { getEnabledSettingSources } from '../../utils/settings/constants.js'
import { getSettingsForSource } from '../../utils/settings/settings.js'
import { logError } from '../../utils/log.js'
import { getTokenUsage, tokenCountWithEstimation } from '../../utils/tokens.js'
import {
  bytesPerTokenForModel,
  roughTokenCountEstimationForMessages,
} from '../tokenEstimation.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../analytics/growthbook.js'
import { getMaxOutputTokensForModel } from '../api/claude.js'
import { notifyCompaction } from '../api/promptCacheBreakDetection.js'
import { setLastSummarizedMessageId } from '../SessionMemory/sessionMemoryUtils.js'
import {
  CompactionBlockedError,
  type CompactionResult,
  compactConversation,
  ERROR_MESSAGE_USER_ABORT,
  type RecompactionInfo,
  roundsForRecentBudget,
} from './compact.js'
import {
  getCodexCompactOptions,
  getCompactMode,
  getKeepRecentRatio,
} from './compactMode.js'
import { compactConversationCodexStyle } from './codexCompact.js'
import {
  classifierOverflowReminder,
  takeClassifierOverflowCompaction,
} from './classifierOverflow.js'
import { runPostCompactCleanup } from './postCompactCleanup.js'
import { trySessionMemoryCompaction } from './sessionMemoryCompact.js'
import { runModSessionCompact } from '../mods/compactAdapter.js'

// Reserve this many tokens for output during compaction
// Based on p99.99 of compact summary output being 17,387 tokens.
const MAX_OUTPUT_TOKENS_FOR_SUMMARY = 20_000

/** Settings key for per-model values: canonical name without the [1m] suffix. */
export function getAutoCompactWindowModelKey(model: string): string {
  return getCanonicalName(model).replace(/\[1m\]$/i, '')
}

/**
 * Official F9t/Ob: walk settings sources from low to high priority. A
 * source's top-level autoCompactWindow replaces per-model values from lower
 * sources; within a source, modelSettings.<model>.autoCompactWindow wins.
 * Returns undefined for "auto".
 */
export function getConfiguredAutoCompactWindow(
  model: string,
): number | undefined {
  const cli = getCliAutoCompactWindow()
  if (cli !== undefined) return cli === 'auto' ? undefined : cli
  const key = getAutoCompactWindowModelKey(model)
  let topLevel: number | 'auto' | undefined
  let perModel: number | 'auto' | undefined
  for (const source of getEnabledSettingSources()) {
    const settings = getSettingsForSource(source)
    if (!settings) continue
    let sourcePerModel: number | 'auto' | undefined
    for (const [name, value] of Object.entries(settings.modelSettings ?? {})) {
      const window = value?.autoCompactWindow
      if (window === undefined) continue
      if (name === key) {
        sourcePerModel = window
        break
      }
      if (getAutoCompactWindowModelKey(name) === key) sourcePerModel ??= window
    }
    if (settings.autoCompactWindow !== undefined) {
      topLevel = settings.autoCompactWindow
      perModel = sourcePerModel
    } else if (sourcePerModel !== undefined) {
      perModel = sourcePerModel
    }
  }
  const configured = perModel ?? topLevel
  return configured === 'auto' ? undefined : configured
}

/**
 * Resolves the auto-compact window. `ceiling` is an agent definition's
 * autoCompactWindow: it can only lower the window, and the environment
 * override still wins.
 */
export function resolveAutoCompactWindow(
  model: string,
  ceiling?: number,
): ReturnType<typeof resolveContextWindow> {
  const resolved = resolveContextWindow(
    model,
    getConfiguredAutoCompactWindow(model),
  )
  if (
    ceiling === undefined ||
    resolved.source === 'env' ||
    resolved.window <= ceiling
  ) {
    return resolved
  }
  return { window: ceiling, source: 'settings' }
}

// Returns the context window size minus the max output tokens for the model
export function getEffectiveContextWindowSize(
  model: string,
  autoCompactWindowCeiling?: number,
): number {
  const reservedTokensForSummary = Math.min(
    getMaxOutputTokensForModel(model),
    MAX_OUTPUT_TOKENS_FOR_SUMMARY,
  )
  const { window } = resolveAutoCompactWindow(model, autoCompactWindowCeiling)

  return window - reservedTokensForSummary
}

export type AutoCompactTrackingState = {
  compacted: boolean
  turnCounter: number
  // Unique ID per turn
  turnId: string
  // Consecutive autocompact failures. Reset on success.
  // Used as a circuit breaker to stop retrying when the context is
  // irrecoverably over the limit (e.g., prompt_too_long).
  consecutiveFailures?: number
  // Compactions in a row that came within RAPID_REFILL_TURNS of the last one.
  consecutiveRapidRefills?: number
}

/**
 * API rounds a full compaction keeps verbatim: the last one (official), or
 * with `compact.keepRecentRatio` set, the trailing rounds that reach that
 * fraction of the effective window (dsh keeps 0.16). Auto-compaction only;
 * /compact is asked for to shrink and keeps the last round, as dsh does.
 */
function getKeptRounds(
  messages: Message[],
  model: string,
  autoCompactWindowCeiling?: number,
): number {
  const ratio = getKeepRecentRatio()
  if (ratio <= 0) return 1
  return roundsForRecentBudget(
    messages,
    Math.floor(
      getEffectiveContextWindowSize(model, autoCompactWindowCeiling) * ratio,
    ),
  )
}

export const AUTOCOMPACT_BUFFER_TOKENS = 13_000
export const WARNING_THRESHOLD_BUFFER_TOKENS = 20_000
export const ERROR_THRESHOLD_BUFFER_TOKENS = 20_000
export const MANUAL_COMPACT_BUFFER_TOKENS = 3_000

// Stop trying autocompact after this many consecutive failures.
// BQ 2026-03-10: 1,279 sessions had 50+ consecutive failures (up to 3,272)
// in a single session, wasting ~250K API calls/day globally.
const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3

// Official 2.1.319: when the context refills to the threshold within 3 turns
// of the previous compaction 3 times in a row, compacting again cannot help.
const RAPID_REFILL_TURNS = 3
export const AUTOCOMPACT_THRASHING_MESSAGE =
  'Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact, 3 times in a row. A file being read or a tool output is likely too large for the context window. Try reading in smaller chunks, or use /clear to start fresh.'

export function countRapidRefills(
  tracking: AutoCompactTrackingState | undefined,
): number {
  return tracking?.compacted === true &&
    tracking.turnCounter < RAPID_REFILL_TURNS
    ? (tracking.consecutiveRapidRefills ?? 0) + 1
    : 0
}

export function getAutoCompactThreshold(
  model: string,
  autoCompactWindowCeiling?: number,
): number {
  return thresholdForWindow(
    getEffectiveContextWindowSize(model, autoCompactWindowCeiling),
  )
}

function thresholdForWindow(effectiveContextWindow: number): number {
  const autocompactThreshold =
    effectiveContextWindow - AUTOCOMPACT_BUFFER_TOKENS

  // Override for easier testing of autocompact
  const envPercent = process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE
  if (envPercent) {
    const parsed = parseFloat(envPercent)
    if (!isNaN(parsed) && parsed > 0 && parsed <= 100) {
      const percentageThreshold = Math.floor(
        effectiveContextWindow * (parsed / 100),
      )
      return Math.min(percentageThreshold, autocompactThreshold)
    }
  }

  return autocompactThreshold
}

const MIN_CONVERSATION_HEADROOM_TOKENS = 80_000

/**
 * When a 1M-capable model is using an implicit `model-default` sweet-spot
 * window (not an explicit env/settings/ceiling override), heavy static setups
 * (many MCP servers + large CLAUDE.md) can consume most of the sweet-spot
 * budget before conversation starts. Step up to the smallest model tier that
 * leaves at least MIN_CONVERSATION_HEADROOM_TOKENS above static overhead.
 */
export function resolveSessionAutoCompactWindow(
  messages: Message[],
  model: string,
  autoCompactWindowCeiling?: number,
): { window: number; source: ContextWindowSource; threshold: number } {
  const resolved = resolveAutoCompactWindow(model, autoCompactWindowCeiling)
  const baseThreshold = getAutoCompactThreshold(model, autoCompactWindowCeiling)
  if (
    autoCompactWindowCeiling !== undefined ||
    Boolean(process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE) ||
    resolved.source !== 'model-default'
  ) {
    return { ...resolved, threshold: baseThreshold }
  }
  const physicalMax = getContextWindowForModel(model, getSdkBetas())
  if (physicalMax <= resolved.window) {
    return { ...resolved, threshold: baseThreshold }
  }

  const active = getMessagesAfterCompactBoundary(messages)
  const firstAssistantIndex = active.findIndex(
    m => m.type === 'assistant' && !m.isApiErrorMessage && Boolean(getTokenUsage(m)),
  )
  if (firstAssistantIndex <= 0) {
    return { ...resolved, threshold: baseThreshold }
  }
  const usage = getTokenUsage(active[firstAssistantIndex]!)
  if (!usage) {
    return { ...resolved, threshold: baseThreshold }
  }
  const firstInputTokens =
    usage.input_tokens +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0)
  const firstTurnPayload = roughTokenCountEstimationForMessages(
    active
      .slice(0, firstAssistantIndex)
      .filter(
        m => m.type === 'user' || m.type === 'assistant' || m.type === 'attachment',
      ),
    bytesPerTokenForModel(model),
  )
  const staticOverhead = Math.max(0, firstInputTokens - firstTurnPayload)
  const requiredThreshold = staticOverhead + MIN_CONVERSATION_HEADROOM_TOKENS
  if (requiredThreshold <= baseThreshold) {
    return { ...resolved, threshold: baseThreshold }
  }

  const reservedOutput = Math.min(
    getMaxOutputTokensForModel(model),
    MAX_OUTPUT_TOKENS_FOR_SUMMARY,
  )
  const candidates = [
    ...getContextWindowTiers(model).filter(
      tier => tier > resolved.window && tier <= physicalMax,
    ),
    physicalMax,
  ]
  for (const candidateWindow of candidates) {
    const candidateThreshold = thresholdForWindow(
      candidateWindow - reservedOutput,
    )
    if (candidateThreshold >= requiredThreshold) {
      return {
        window: candidateWindow,
        source: resolved.source,
        threshold: candidateThreshold,
      }
    }
  }
  return {
    window: physicalMax,
    source: resolved.source,
    threshold: thresholdForWindow(physicalMax - reservedOutput),
  }
}

export function getSessionAutoCompactThreshold(
  messages: Message[],
  model: string,
  autoCompactWindowCeiling?: number,
): number {
  return resolveSessionAutoCompactWindow(
    messages,
    model,
    autoCompactWindowCeiling,
  ).threshold
}

/** Official remote-stream projection; the threshold shares the engine calculation. */
export function getAutoCompactState(
  model: string,
  reactiveCompact: boolean,
): SDKAutocompactStateMessage['value'] {
  const enabled = isAutoCompactEnabled()
  const settingsWindow = getConfiguredAutoCompactWindow(model)
  const { source } = resolveContextWindow(model, settingsWindow)
  const { window } = resolveContextWindow(model, enabled ? settingsWindow : undefined)
  const effectiveWindow = window - Math.min(getMaxOutputTokensForModel(model), MAX_OUTPUT_TOKENS_FOR_SUMMARY)
  return {
    enabled,
    effective_window: effectiveWindow,
    threshold: thresholdForWindow(effectiveWindow),
    enforced: !(reactiveCompact && source === 'auto'),
    source,
  }
}

export function calculateTokenWarningState(
  tokenUsage: number,
  model: string,
  autoCompactWindowCeiling?: number,
): {
  percentLeft: number
  isAboveWarningThreshold: boolean
  isAboveErrorThreshold: boolean
  isAboveAutoCompactThreshold: boolean
  isAtBlockingLimit: boolean
} {
  const autoCompactThreshold = getAutoCompactThreshold(
    model,
    autoCompactWindowCeiling,
  )
  const threshold = isAutoCompactEnabled()
    ? autoCompactThreshold
    : getEffectiveContextWindowSize(model, autoCompactWindowCeiling)

  const percentLeft = Math.max(
    0,
    Math.round(((threshold - tokenUsage) / threshold) * 100),
  )

  const warningThreshold = threshold - WARNING_THRESHOLD_BUFFER_TOKENS
  const errorThreshold = threshold - ERROR_THRESHOLD_BUFFER_TOKENS

  const isAboveWarningThreshold = tokenUsage >= warningThreshold
  const isAboveErrorThreshold = tokenUsage >= errorThreshold

  const isAboveAutoCompactThreshold =
    isAutoCompactEnabled() && tokenUsage >= autoCompactThreshold

  const actualContextWindow = getEffectiveContextWindowSize(
    model,
    autoCompactWindowCeiling,
  )
  const defaultBlockingLimit =
    actualContextWindow - MANUAL_COMPACT_BUFFER_TOKENS

  // Allow override for testing
  const blockingLimitOverride = process.env.CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE
  const parsedOverride = blockingLimitOverride
    ? parseInt(blockingLimitOverride, 10)
    : NaN
  const blockingLimit =
    !isNaN(parsedOverride) && parsedOverride > 0
      ? parsedOverride
      : defaultBlockingLimit

  const isAtBlockingLimit = tokenUsage >= blockingLimit

  return {
    percentLeft,
    isAboveWarningThreshold,
    isAboveErrorThreshold,
    isAboveAutoCompactThreshold,
    isAtBlockingLimit,
  }
}

export function isAutoCompactEnabled(): boolean {
  if (isEnvTruthy(process.env.DISABLE_COMPACT)) {
    return false
  }
  // Allow disabling just auto-compact (keeps manual /compact working)
  if (isEnvTruthy(process.env.DISABLE_AUTO_COMPACT)) {
    return false
  }
  // Check if user has disabled auto-compact in their settings
  const userConfig = getGlobalConfig()
  return userConfig.autoCompactEnabled
}

export async function shouldAutoCompact(
  messages: Message[],
  model: string,
  querySource?: QuerySource,
  // Snip removes messages but the surviving assistant's usage still reflects
  // pre-snip context, so tokenCountWithEstimation can't see the savings.
  // Subtract the rough-delta that snip already computed.
  snipTokensFreed = 0,
  autoCompactWindowCeiling?: number,
): Promise<boolean> {
  // Recursion guards. session_memory and compact are forked agents that
  // would deadlock.
  if (querySource === 'session_memory' || querySource === 'compact') {
    return false
  }
  // marble_origami is the ctx-agent — if ITS context blows up and
  // autocompact fires, runPostCompactCleanup calls resetContextCollapse()
  // which destroys the MAIN thread's committed log (module-level state
  // shared across forks). Inside feature() so the string DCEs from
  // external builds (it's in excluded-strings.txt).
  if (feature('CONTEXT_COLLAPSE')) {
    if (querySource === 'marble_origami') {
      return false
    }
  }

  if (!isAutoCompactEnabled()) {
    return false
  }

  // Reactive-only mode: suppress proactive autocompact, let reactive compact
  // catch the API's prompt-too-long. feature() wrapper keeps the flag string
  // out of external builds (REACTIVE_COMPACT is ant-only).
  // Note: returning false here also means autoCompactIfNeeded never reaches
  // trySessionMemoryCompaction in the query loop — the /compact call site
  // still tries session memory first. Revisit if reactive-only graduates.
  if (feature('REACTIVE_COMPACT')) {
    if (getFeatureValue_CACHED_MAY_BE_STALE('tengu_cobalt_raccoon', false)) {
      return false
    }
  }

  // Context-collapse mode: same suppression. Collapse IS the context
  // management system when it's on — the 90% commit / 95% blocking-spawn
  // flow owns the headroom problem. Autocompact firing at effective-13k
  // (~93% of effective) sits right between collapse's commit-start (90%)
  // and blocking (95%), so it would race collapse and usually win, nuking
  // granular context that collapse was about to save. Gating here rather
  // than in isAutoCompactEnabled() keeps reactiveCompact alive as the 413
  // fallback (it consults isAutoCompactEnabled directly) and leaves
  // sessionMemory + manual /compact working.
  //
  // Consult isContextCollapseEnabled (not the raw gate) so the
  // CLAUDE_CONTEXT_COLLAPSE env override is honored here too. require()
  // inside the block breaks the init-time cycle (this file exports
  // getEffectiveContextWindowSize which collapse's index imports).
  if (feature('CONTEXT_COLLAPSE')) {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { isContextCollapseEnabled } =
      require('../contextCollapse/index.js') as typeof import('../contextCollapse/index.js')
    /* eslint-enable @typescript-eslint/no-require-imports */
    if (isContextCollapseEnabled()) {
      return false
    }
  }

  const tokenCount =
    tokenCountWithEstimation(messages, bytesPerTokenForModel(model)) -
    snipTokensFreed
  const threshold = getSessionAutoCompactThreshold(
    messages,
    model,
    autoCompactWindowCeiling,
  )
  const effectiveWindow = getEffectiveContextWindowSize(
    model,
    autoCompactWindowCeiling,
  )

  logForDebugging(
    `autocompact: tokens=${tokenCount} threshold=${threshold} effectiveWindow=${effectiveWindow}${snipTokensFreed > 0 ? ` snipFreed=${snipTokensFreed}` : ''}`,
  )

  return isAutoCompactEnabled() && tokenCount >= threshold
}

/**
 * Official 2.1.301 (Sqr): after switching to a model with a smaller context
 * window, a conversation already too long for it is summarized by the model
 * that answered last, provided that model has the larger window and is still
 * allowed.
 */
export function getLargerContextSummaryModel(
  messages: Message[],
  model: string,
  autoCompactWindowCeiling?: number,
  snipTokensFreed = 0,
): string | undefined {
  const lastAssistant = messages.findLast(
    message => message.type === 'assistant' && !message.isApiErrorMessage,
  )
  const previousModel =
    lastAssistant?.type === 'assistant'
      ? lastAssistant.requestedModel
      : undefined
  if (typeof previousModel !== 'string' || previousModel === model) {
    return undefined
  }
  const betas = getSdkBetas()
  if (
    getContextWindowForModel(previousModel, betas) <=
    getContextWindowForModel(model, betas)
  ) {
    return undefined
  }
  const { isAtBlockingLimit } = calculateTokenWarningState(
    tokenCountWithEstimation(messages, bytesPerTokenForModel(model)) -
      snipTokensFreed,
    model,
    autoCompactWindowCeiling,
  )
  if (!isAtBlockingLimit || !isModelAllowed(previousModel)) return undefined
  return previousModel
}

export type AutoCompactFailure = {
  message: string
}

export type AutoCompactResult = {
  wasCompacted: boolean
  compactionResult?: CompactionResult
  consecutiveFailures?: number
  compactionFailure?: AutoCompactFailure
  skip?: string
  consecutiveRapidRefills?: number
  rapidRefillBreakerTripped?: boolean
}

export async function autoCompactIfNeeded(
  messages: Message[],
  toolUseContext: ToolUseContext,
  cacheSafeParams: CacheSafeParams,
  querySource?: QuerySource,
  tracking?: AutoCompactTrackingState,
  snipTokensFreed?: number,
  canUseTool: CanUseToolFn = hasPermissionsToUseTool,
  // The API already rejected the request as too long (reactiveCompact.ts).
  force = false,
): Promise<AutoCompactResult> {
  if (isEnvTruthy(process.env.DISABLE_COMPACT)) {
    return { wasCompacted: false }
  }

  // Circuit breaker: stop retrying after N consecutive failures.
  // Without this, sessions where context is irrecoverably over the limit
  // hammer the API with doomed compaction attempts on every turn.
  if (
    tracking?.consecutiveFailures !== undefined &&
    tracking.consecutiveFailures >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES
  ) {
    return { wasCompacted: false }
  }

  // Auto mode's classifier overflowed on this transcript: compact even below
  // the usual threshold so the denied tool calls can be reviewed again.
  const classifierOverflow = takeClassifierOverflowCompaction(
    toolUseContext.agentId,
  )
  const model = toolUseContext.options.mainLoopModel
  const autoCompactWindowCeiling = toolUseContext.options.autoCompactWindow
  const shouldCompact =
    force ||
    classifierOverflow !== undefined ||
    (await shouldAutoCompact(
      messages,
      model,
      querySource,
      snipTokensFreed,
      autoCompactWindowCeiling,
    ))

  if (!shouldCompact) {
    return { wasCompacted: false }
  }

  // A forced (prompt-too-long) compaction is not a threshold refill.
  const consecutiveRapidRefills = force ? 0 : countRapidRefills(tracking)
  if (consecutiveRapidRefills >= RAPID_REFILL_TURNS) {
    logForDebugging(
      `autocompact: rapid-refill breaker tripped after ${consecutiveRapidRefills} refills within ${RAPID_REFILL_TURNS} turns each`,
      { level: 'warn' },
    )
    return { wasCompacted: false, rapidRefillBreakerTripped: true }
  }

  const recompactionInfo: RecompactionInfo = {
    isRecompactionInChain: tracking?.compacted === true,
    turnsSincePreviousCompact: tracking?.turnCounter ?? -1,
    previousCompactTurnId: tracking?.turnId,
    autoCompactThreshold: getSessionAutoCompactThreshold(
      messages,
      model,
      autoCompactWindowCeiling,
    ),
    querySource,
  }

  const summaryModel =
    (tracking?.consecutiveFailures ?? 0) > 0
      ? undefined
      : getLargerContextSummaryModel(
          messages,
          model,
          autoCompactWindowCeiling,
          snipTokensFreed,
        )

  const runCompaction = (context: ToolUseContext) =>
    runModSessionCompact(
      context,
      'auto',
      messages,
      undefined,
      async (compactMessages, instructions, compactContext) => {
        const compactParams = {
          ...cacheSafeParams,
          toolUseContext: compactContext,
          forkContextMessages: compactMessages,
        }
        const compactMode = getCompactMode()
        if (compactMode === 'claude' && !instructions) {
          const sessionMemoryResult = await trySessionMemoryCompaction(
            compactMessages,
            compactContext.agentId,
            recompactionInfo.autoCompactThreshold,
          )
          if (sessionMemoryResult) {
            if (feature('PROMPT_CACHE_BREAK_DETECTION')) {
              notifyCompaction(
                querySource ?? 'compact',
                compactContext.agentId,
              )
            }
            markPostCompaction()
            return sessionMemoryResult
          }
        }

        logForDebugging(`autocompact: running ${compactMode}-style compact`)
        return compactMode === 'codex'
          ? compactConversationCodexStyle(
              compactMessages,
              compactContext,
              compactParams,
              true,
              instructions,
              true,
              getCodexCompactOptions(),
              recompactionInfo,
            )
          : compactConversation(
              compactMessages,
              compactContext,
              compactParams,
              true,
              instructions,
              true,
              recompactionInfo,
              undefined,
              // Refilling fast: summarize everything, keep no round verbatim.
              consecutiveRapidRefills > 0
                ? 0
                : getKeptRounds(compactMessages, model, autoCompactWindowCeiling),
            )
      },
      canUseTool,
    )

  try {
    let outcome: Awaited<ReturnType<typeof runCompaction>> | undefined
    if (summaryModel !== undefined) {
      try {
        outcome = await runCompaction({
          ...toolUseContext,
          options: { ...toolUseContext.options, mainLoopModel: summaryModel },
        })
      } catch (error) {
        if (toolUseContext.abortController.signal.aborted) throw error
        logForDebugging(
          `autocompact: summary by ${summaryModel} failed (${errorMessage(error)}); retrying with ${model}`,
          { level: 'warn' },
        )
      }
    }
    outcome ??= await runCompaction(toolUseContext)
    if (outcome.skip !== undefined) {
      return { wasCompacted: false, skip: outcome.skip }
    }
    const compactionResult = outcome.compactionResult
    if (classifierOverflow && compactionResult) {
      logForDebugging(
        'autocompact: compacted after auto mode classifier transcript overflow',
      )
      compactionResult.attachments = [
        ...compactionResult.attachments,
        createAttachmentMessage({
          type: 'critical_system_reminder',
          content: classifierOverflowReminder(
            classifierOverflow.deniedToolNames,
          ),
        }),
      ]
    }

    // Reset lastSummarizedMessageId since legacy compaction replaces all messages
    // and the old message UUID will no longer exist in the new messages array
    setLastSummarizedMessageId(undefined)
    runPostCompactCleanup(querySource, toolUseContext.agentId)

    return {
      wasCompacted: true,
      compactionResult,
      // Reset failure count on success
      consecutiveFailures: 0,
      consecutiveRapidRefills,
    }
  } catch (error) {
    const isUserAbort =
      toolUseContext.abortController.signal.aborted ||
      hasExactErrorMessage(error, ERROR_MESSAGE_USER_ABORT)
    if (!isUserAbort && !(error instanceof CompactionBlockedError)) {
      logError(error)
    }
    // Increment consecutive failure count for circuit breaker.
    // The caller threads this through autoCompactTracking so the
    // next query loop iteration can skip futile retry attempts.
    const prevFailures = tracking?.consecutiveFailures ?? 0
    const nextFailures = prevFailures + 1
    if (nextFailures >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES) {
      logForDebugging(
        `autocompact: circuit breaker tripped after ${nextFailures} consecutive failures — skipping future attempts this session`,
        { level: 'warn' },
      )
    }
    return {
      wasCompacted: false,
      consecutiveFailures: nextFailures,
      ...(isUserAbort
        ? {}
        : { compactionFailure: { message: errorMessage(error) } }),
    }
  }
}
