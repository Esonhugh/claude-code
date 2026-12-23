import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaImageBlockParam,
  BetaJSONOutputFormat,
  BetaMessage,
  BetaMessageDeltaUsage,
  BetaMessageStreamParams,
  BetaOutputConfig,
  BetaRawMessageStreamEvent,
  BetaRequestDocumentBlock,
  BetaStopReason,
  BetaTextBlock,
  BetaToolChoiceAuto,
  BetaToolChoiceTool,
  BetaToolResultBlockParam,
  BetaToolUnion,
  BetaUsage,
  BetaMessageParam as MessageParam,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { TextBlockParam } from '@anthropic-ai/sdk/resources/index.mjs'
import type { Stream } from '@anthropic-ai/sdk/streaming.mjs'
import type { UsageWithOutputTokenDetails } from '../../entrypoints/sdk/sdkUtilityTypes.js'
import { renderModPromptAttachments } from '../mods/promptAttachments.js'
import { randomUUID } from 'crypto'
import {
  getAPIProvider,
  isFirstPartyAnthropicBaseUrl,
  isFirstPartyAnthropicSession,
} from 'src/utils/model/providers.js'
import {
  getAttributionHeader,
  getCLISyspromptPrefix,
} from '../../constants/system.js'
import {
  getEmptyToolPermissionContext,
  type QueryChainTracking,
  type Tool,
  type ToolPermissionContext,
  type Tools,
  toolMatchesName,
} from '../../Tool.js'
import type { AgentDefinition } from '../../tools/AgentTool/loadAgentsDir.js'
import {
  type ConnectorTextBlock,
  type ConnectorTextDelta,
  isConnectorTextBlock,
} from '../../types/connectorText.js'
import type {
  AssistantMessage,
  Message,
  StreamEvent,
  SystemAPIErrorMessage,
  SystemCompactBoundaryMessage,
  UserMessage,
} from '../../types/message.js'
import {
  type CacheScope,
  logAPIPrefix,
  splitSysPromptPrefix,
  toolsToAPISchemas,
  resolveModToolDescriptions,
} from '../../utils/api.js'
import { getOauthAccountInfo } from '../../utils/auth.js'
import {
  getBedrockExtraBodyParamsBetas,
  getMergedBetas,
  getModelBetas,
  modelSupportsThinkingDisplay,
} from '../../utils/betas.js'
import { getOrCreateUserID } from '../../utils/config.js'
import {
  CAPPED_DEFAULT_MAX_TOKENS,
  getModelMaxOutputTokens,
  getSonnet1mExpTreatmentEnabled,
} from '../../utils/context.js'
import {
  type EffortValue,
  modelSupportsEffort,
  resolveAppliedEffort,
} from '../../utils/effort.js'
import { isEnvDefinedFalsy, isEnvTruthy } from '../../utils/envUtils.js'
import { errorMessage, HttpResponseError } from '../../utils/errors.js'
import { computeFingerprintFromMessages } from '../../utils/fingerprint.js'
import { captureAPIRequest, logError } from '../../utils/log.js'
import {
  createAssistantAPIErrorMessage,
  createSystemAPIErrorMessage,
  createUserMessage,
  ensureToolResultPairing,
  getAdvisorStrippedMessageIds,
  normalizeContentFromAPI,
  normalizeMessagesForAPI,
  stripAdvisorBlocks,
  stripCallerFieldFromAssistantMessage,
  stripToolReferenceBlocksFromUserMessage,
  wrapInSystemReminder,
} from '../../utils/messages.js'
import {
  getDefaultOpusModel,
  getDefaultSonnetModel,
  getSmallFastModel,
  isNonCustomOpusModel,
} from '../../utils/model/model.js'
import {
  asSystemPrompt,
  type SystemPrompt,
} from '../../utils/systemPromptType.js'
import { tokenCountFromLastAPIResponse } from '../../utils/tokens.js'
import { getDynamicConfig_BLOCKS_ON_INIT } from '../analytics/growthbook.js'
import {
  currentLimits,
  extractQuotaStatusFromError,
  extractQuotaStatusFromHeaders,
} from '../claudeAiLimits.js'
import { getAPIContextManagement } from '../compact/apiMicrocompact.js'
import { bytesPerTokenForModel, roughTokenCountEstimation } from '../tokenEstimation.js'
import { recordMainThreadCacheUsage } from './promptCacheStats.js'

/* eslint-disable @typescript-eslint/no-require-imports */
const autoModeStateModule = feature('TRANSCRIPT_CLASSIFIER')
  ? (require('../../utils/permissions/autoModeState.js') as typeof import('../../utils/permissions/autoModeState.js'))
  : null

import { feature } from 'bun:bundle'
import type { ClientOptions } from '@anthropic-ai/sdk'
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from '@anthropic-ai/sdk/error'
import {
  getAfkModeHeaderLatched,
  getCacheEditingHeaderLatched,
  getFastModeHeaderLatched,
  getLastApiCompletionTimestamp,
  getPromptCache1hAllowlist,
  getPromptCache1hEligible,
  getSessionId,
  getThinkingClearLatched,
  setAfkModeHeaderLatched,
  setCacheEditingHeaderLatched,
  setFastModeHeaderLatched,
  setLastMainRequestId,
  setPromptCache1hAllowlist,
  setPromptCache1hEligible,
  setThinkingClearLatched,
} from 'src/bootstrap/state.js'
import {
  AFK_MODE_BETA_HEADER,
  CONTEXT_1M_BETA_HEADER,
  CONTEXT_MANAGEMENT_BETA_HEADER,
  EFFORT_BETA_HEADER,
  EXTENDED_CACHE_TTL_BETA_HEADER,
  FAST_MODE_BETA_HEADER,
  PROMPT_CACHING_SCOPE_BETA_HEADER,
  REDACT_THINKING_BETA_HEADER,
  STRUCTURED_OUTPUTS_BETA_HEADER,
  TASK_BUDGETS_BETA_HEADER,
} from 'src/constants/betas.js'
import type { QuerySource } from 'src/constants/querySource.js'
import type { Notification } from 'src/context/notifications.js'
import { addToTotalSessionCost } from 'src/cost-tracker.js'
import { recordAgentRequest } from 'src/utils/agentLastRequest.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from 'src/services/analytics/growthbook.js'
import type { AgentId } from 'src/types/ids.js'
import {
  getAdvisorErrorCode,
  isAdvisorBlock,
  isAdvisorToolAllowed,
  recordAdvisorRefusal,
  resolveAdvisorModelId,
} from 'src/utils/advisor.js'
import { getAgentContext } from 'src/utils/agentContext.js'
import { isClaudeAISubscriber } from 'src/utils/auth.js'
import {
  getToolSearchBetaHeader,
  modelSupportsStructuredOutputs,
  shouldIncludeFirstPartyOnlyBetas,
  shouldUseGlobalCacheScope,
} from 'src/utils/betas.js'
import { getMaxThinkingTokensForModel } from 'src/utils/context.js'
import { logForDebugging } from 'src/utils/debug.js'
import { logForDiagnosticsNoPII } from 'src/utils/diagLogs.js'
import {
  isFastModeAvailable,
  isFastModeCooldown,
  isFastModeEnabled,
  isFastModeSupportedByModel,
} from 'src/utils/fastMode.js'
import { returnValue } from 'src/utils/generators.js'
import { headlessProfilerCheckpoint } from 'src/utils/headlessProfiler.js'
import { calculateUSDCost } from 'src/utils/modelCost.js'
import { endQueryProfile, queryCheckpoint } from 'src/utils/queryProfiler.js'
import {
  requiresAdaptiveThinkingContract,
  requiresAlwaysOnAdaptiveThinking,
  supportsManualThinkingBudget,
  rejectsDisabledThinking,
  modelSupportsAdaptiveThinking,
  modelSupportsThinking,
  shouldEnableThinkingByDefault,
  type ThinkingConfig,
} from 'src/utils/thinking.js'
import {
  DEFERRED_TOOL_PLACEHOLDER,
  extractDiscoveredToolNames,
  getDeferredToolsDelta,
  getDepartedReferencedTools,
  getToolSearchRefusal,
  isDeferredToolsDeltaEnabled,
  isToolSearchEnabled,
  markToolSearchRefused,
  type ToolSearchRefusal,
} from 'src/utils/toolSearch.js'
import { API_MAX_MEDIA_PER_REQUEST } from '../../constants/apiLimits.js'
import {
  ADVISOR_BETA_HEADER,
  MID_CONVERSATION_TOOL_CHANGES_BETA_HEADER,
} from '../../constants/betas.js'
import {
  type AdvisorRefusal,
  classifyAdvisorRefusal,
  classifyToolChangeRejection,
  isAdvisorResultUnprocessableError,
  isUnattributedRequestError,
  isSystemTurnRejection,
  type ToolChangeRejection,
} from './advisorRefusal.js'
import {
  applyToolChangeBetas,
  modelSupportsToolChanges,
  recordSystemTurnRejection,
  recordToolChangeRejection,
  systemNoticesRide,
  type ToolChangeSticky,
} from '../../utils/advisorToolChanges.js'
import { splitSystemTurns } from '../../utils/advisorToolChangeWire.js'
import {
  formatDeferredToolLines,
  isDeferredTool,
  TOOL_SEARCH_TOOL_NAME,
} from '../../tools/ToolSearchTool/prompt.js'
import {
  codeModeHidesTools,
  hideCodeModeOnlyTools,
} from '../../tools/REPLTool/codeModeGate.js'
import { count } from '../../utils/array.js'
import { insertBlockAfterToolResults } from '../../utils/contentArray.js'
import {
  parseNumericEnvVar,
  validateBoundedIntEnvVar,
} from '../../utils/envValidation.js'
import { safeParseJSON } from '../../utils/json.js'
import { getInferenceProfileBackingModel } from '../../utils/model/bedrock.js'
import {
  normalizeModelStringForAPI,
  parseUserSpecifiedModel,
} from '../../utils/model/model.js'
import {
  startSessionActivity,
  stopSessionActivity,
} from '../../utils/sessionActivity.js'
import { sleep } from '../../utils/sleep.js'
import { jsonStringify } from '../../utils/slowOperations.js'
import {
  isBetaTracingEnabled,
  type LLMRequestNewContext,
  startLLMRequestSpan,
} from '../../utils/telemetry/sessionTracing.js'
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../analytics/index.js'
import {
  consumePendingCacheEdits,
  getPinnedCacheEdits,
  markToolsSentToAPIState,
  pinCacheEdits,
} from '../compact/microCompact.js'
import { getInitializationStatus } from '../lsp/manager.js'
import { withStreamingVCR, withVCR } from '../vcr.js'
import { CLIENT_REQUEST_ID_HEADER, getAnthropicClient } from './client.js'
import {
  API_ERROR_MESSAGE_PREFIX,
  CUSTOM_OFF_SWITCH_MESSAGE,
  getAssistantMessageFromError,
  getErrorMessageIfRefusal,
} from './errors.js'
import { extractConnectionErrorDetails } from './errorUtils.js'
import {
  type ApiRequestStatus,
  EMPTY_USAGE,
  type GlobalCacheStrategy,
  logAPIError,
  logAPIQuery,
  logAPISuccessAndDuration,
  logOTelApiRequestEvent,
  type NonNullableUsage,
} from './logging.js'
import {
  CACHE_TTL_1HOUR_MS,
  checkResponseForCacheBreak,
  recordPromptState,
} from './promptCacheBreakDetection.js'
import {
  CannotRetryError,
  FallbackTriggeredError,
  getDefaultMaxRetries,
  getRetryDelay,
  is529Error,
  type RetryContext,
  withRetry,
} from './withRetry.js'
import { isAnt } from 'src/utils/userType.js'


// Define a type that represents valid JSON values
type JsonValue = string | number | boolean | null | JsonObject | JsonArray
type JsonObject = { [key: string]: JsonValue }
type JsonArray = JsonValue[]

/**
 * Assemble the extra body parameters for the API request, based on the
 * CLAUDE_CODE_EXTRA_BODY environment variable if present and on any beta
 * headers (primarily for Bedrock requests).
 *
 * @param betaHeaders - An array of beta headers to include in the request.
 * @returns A JSON object representing the extra body parameters.
 */
export function getExtraBodyParams(betaHeaders?: string[]): JsonObject {
  // Parse user's extra body parameters first
  const extraBodyStr = process.env.CLAUDE_CODE_EXTRA_BODY
  let result: JsonObject = {}

  if (extraBodyStr) {
    try {
      // Parse as JSON, which can be null, boolean, number, string, array or object
      const parsed = safeParseJSON(extraBodyStr)
      // We expect an object with key-value pairs to spread into API parameters
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        // Shallow clone — safeParseJSON is LRU-cached and returns the same
        // object reference for the same string. Mutating `result` below
        // would poison the cache, causing stale values to persist.
        result = { ...(parsed as JsonObject) }
      } else {
        logForDebugging(
          `CLAUDE_CODE_EXTRA_BODY env var must be a JSON object, but was given ${extraBodyStr}`,
          { level: 'error' },
        )
      }
    } catch (error) {
      logForDebugging(
        `Error parsing CLAUDE_CODE_EXTRA_BODY: ${errorMessage(error)}`,
        { level: 'error' },
      )
    }
  }

  // Anti-distillation: send fake_tools opt-in for 1P CLI only
  if (
    feature('ANTI_DISTILLATION_CC')
      ? process.env.CLAUDE_CODE_ENTRYPOINT === 'cli' &&
        shouldIncludeFirstPartyOnlyBetas() &&
        getFeatureValue_CACHED_MAY_BE_STALE(
          'tengu_anti_distill_fake_tool_injection',
          false,
        )
      : false
  ) {
    result.anti_distillation = ['fake_tools']
  }

  // Handle beta headers if provided
  if (betaHeaders && betaHeaders.length > 0) {
    if (result.anthropic_beta && Array.isArray(result.anthropic_beta)) {
      // Add to existing array, avoiding duplicates
      const existingHeaders = result.anthropic_beta as string[]
      const newHeaders = betaHeaders.filter(
        header => !existingHeaders.includes(header),
      )
      result.anthropic_beta = [...existingHeaders, ...newHeaders]
    } else {
      // Create new array with the beta headers
      result.anthropic_beta = betaHeaders
    }
  }

  return result
}

/**
 * Reconcile a `thinking` field inside `CLAUDE_CODE_EXTRA_BODY` with the target
 * model's thinking contract and sub-call constraints (official 2.1.352, #99832):
 * - When `CLAUDE_CODE_EXTRA_BODY` turns thinking off (`{type: "disabled"}` or `null`/`false`)
 *   on a model that allows turning thinking off, returns `forcesThinkingOff: true` so
 *   `context_management` (`clear_thinking_20251015`) is NOT sent alongside disabled thinking.
 * - On models that refuse turning thinking off (always-on adaptive or `rejectsDisabledThinking`),
 *   or on sub-calls (`hook_prompt`, `web_fetch_apply`, `verify_api_key`, `mechanical`, forced
 *   `tool_choice`), or models that reject the requested thinking type, drops/adapts the
 *   incompatible `thinking` override instead of letting `...extraBodyParams` cause HTTP 400.
 */
export function sanitizeExtraBodyForModel(
  extraBodyParams: JsonObject,
  context: {
    model: string
    querySource?: string
    toolChoice?: unknown
    mechanical?: boolean
  },
): {
  sanitizedExtraBody: JsonObject
  forcesThinkingOff: boolean
  extraThinkingOverride?: BetaMessageStreamParams['thinking']
} {
  if (!('thinking' in extraBodyParams)) {
    return { sanitizedExtraBody: extraBodyParams, forcesThinkingOff: false }
  }

  const sanitizedExtraBody: JsonObject = { ...extraBodyParams }
  const rawThinking = sanitizedExtraBody.thinking
  delete sanitizedExtraBody.thinking

  const { model, querySource, toolChoice, mechanical } = context
  const isForcedToolChoice =
    typeof toolChoice === 'object' &&
    toolChoice !== null &&
    'type' in toolChoice &&
    ((toolChoice as { type?: string }).type === 'tool' ||
      (toolChoice as { type?: string }).type === 'any')
  const isProtectedSubCall =
    mechanical === true ||
    isForcedToolChoice ||
    querySource === 'hook_prompt' ||
    querySource === 'web_fetch_apply' ||
    querySource === 'verify_api_key'

  const alwaysOnAdaptive = requiresAlwaysOnAdaptiveThinking(model)
  const rejectsDisabled = rejectsDisabledThinking(model)
  const adaptiveOnly = requiresAdaptiveThinkingContract(model)
  const supportsThinking = modelSupportsThinking(model)
  const isCustomNonClaudeGateway =
    getAPIProvider() === 'firstParty' &&
    !isFirstPartyAnthropicBaseUrl() &&
    !/claude|opus|sonnet|haiku|fable|mythos/i.test(model)

  const wantsDisabled =
    rawThinking === null ||
    rawThinking === false ||
    (typeof rawThinking === 'object' &&
      rawThinking !== null &&
      !Array.isArray(rawThinking) &&
      (rawThinking as { type?: unknown }).type === 'disabled')

  if (wantsDisabled) {
    if (alwaysOnAdaptive || rejectsDisabled) {
      return { sanitizedExtraBody, forcesThinkingOff: false }
    }
    if (!supportsThinking || isCustomNonClaudeGateway || mechanical) {
      return { sanitizedExtraBody, forcesThinkingOff: true }
    }
    return {
      sanitizedExtraBody,
      forcesThinkingOff: true,
      extraThinkingOverride: { type: 'disabled' },
    }
  }

  if (isProtectedSubCall || !supportsThinking || isCustomNonClaudeGateway) {
    return { sanitizedExtraBody, forcesThinkingOff: false }
  }

  if (
    typeof rawThinking === 'object' &&
    rawThinking !== null &&
    !Array.isArray(rawThinking)
  ) {
    const reqType = (rawThinking as { type?: unknown }).type
    if (
      reqType === 'enabled' &&
      adaptiveOnly &&
      !supportsManualThinkingBudget(model)
    ) {
      return {
        sanitizedExtraBody,
        forcesThinkingOff: false,
        extraThinkingOverride: { type: 'adaptive' },
      }
    }
    if (
      reqType === 'adaptive' &&
      !adaptiveOnly &&
      !modelSupportsAdaptiveThinking(model)
    ) {
      return { sanitizedExtraBody, forcesThinkingOff: false }
    }
  }

  sanitizedExtraBody.thinking = rawThinking
  return { sanitizedExtraBody, forcesThinkingOff: false }
}

export function getPromptCachingEnabled(model: string): boolean {
  // Global disable takes precedence
  if (isEnvTruthy(process.env.DISABLE_PROMPT_CACHING)) return false

  // Check if we should disable for small/fast model
  if (isEnvTruthy(process.env.DISABLE_PROMPT_CACHING_HAIKU)) {
    const smallFastModel = getSmallFastModel()
    if (model === smallFastModel) return false
  }

  // Check if we should disable for default Sonnet
  if (isEnvTruthy(process.env.DISABLE_PROMPT_CACHING_SONNET)) {
    const defaultSonnet = getDefaultSonnetModel()
    if (model === defaultSonnet) return false
  }

  // Check if we should disable for default Opus
  if (isEnvTruthy(process.env.DISABLE_PROMPT_CACHING_OPUS)) {
    const defaultOpus = getDefaultOpusModel()
    if (model === defaultOpus) return false
  }

  return true
}

export function getCacheControl({
  scope,
  querySource,
}: {
  scope?: CacheScope
  querySource?: QuerySource
} = {}): {
  type: 'ephemeral'
  ttl?: '1h'
  scope?: CacheScope
} {
  return {
    type: 'ephemeral',
    ...(should1hCacheTTL(querySource) && { ttl: '1h' }),
    ...(scope === 'global' && { scope }),
  }
}

/**
 * Determines if 1h TTL should be used for prompt caching.
 *
 * Only applied when:
 * 1. User is eligible (ant or subscriber within rate limits)
 * 2. The query source matches a pattern in the GrowthBook allowlist
 *
 * GrowthBook config shape: { allowlist: string[] }
 * Patterns support trailing '*' for prefix matching.
 * Examples:
 * - { allowlist: ["repl_main_thread*", "sdk"] } — main thread + SDK only
 * - { allowlist: ["repl_main_thread*", "sdk", "agent:*"] } — also subagents
 * - { allowlist: ["*"] } — all sources
 *
 * The allowlist is cached in STATE for session stability — prevents mixed
 * TTLs when GrowthBook's disk cache updates mid-request.
 */
export function getExtendedCacheTtlEnabled(querySource?: QuerySource): boolean {
  return (
    shouldIncludeFirstPartyOnlyBetas() &&
    should1hCacheTTL(querySource)
  )
}

type CacheControlMessage = {
  content: string | readonly unknown[]
}

function hasOneHourCacheControl(value: unknown): boolean {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('cache_control' in value)
  ) {
    return false
  }
  const cacheControl = value.cache_control
  return (
    typeof cacheControl === 'object' &&
    cacheControl !== null &&
    'ttl' in cacheControl &&
    cacheControl.ttl === '1h'
  )
}

export function hasExtendedCacheTtlMarker({
  system,
  messages,
  tools,
}: {
  system?: readonly unknown[]
  messages: readonly CacheControlMessage[]
  tools?: readonly unknown[]
}): boolean {
  return (
    system?.some(hasOneHourCacheControl) === true ||
    messages.some(
      message =>
        Array.isArray(message.content) &&
        message.content.some(hasOneHourCacheControl),
    ) ||
    tools?.some(hasOneHourCacheControl) === true
  )
}

// Official 2.1.303 default when GrowthBook has no payload.
const DEFAULT_PROMPT_CACHE_1H_ALLOWLIST = [
  'repl_main_thread*',
  'sdk',
  'auto_mode',
  'memdir_relevance',
]

function should1hCacheTTL(querySource?: QuerySource): boolean {
  // Opt-in env vars (official: any provider, or Bedrock only) — the user manages
  // their own billing, so no GrowthBook gating is needed.
  if (
    isEnvTruthy(process.env.ENABLE_PROMPT_CACHING_1H) ||
    (getAPIProvider() === 'bedrock' &&
      isEnvTruthy(process.env.ENABLE_PROMPT_CACHING_1H_BEDROCK))
  ) {
    return true
  }

  // Latch eligibility in bootstrap state for session stability — prevents
  // mid-session overage flips from changing the cache_control TTL, which
  // would bust the server-side prompt cache (~20K tokens per flip).
  let userEligible = getPromptCache1hEligible()
  if (userEligible === null) {
    userEligible =
      isAnt() ||
      (isClaudeAISubscriber() && !currentLimits.isUsingOverage)
    setPromptCache1hEligible(userEligible)
  }
  if (!userEligible) return false

  // Cache allowlist in bootstrap state for session stability — prevents mixed
  // TTLs when GrowthBook's disk cache updates mid-request
  let allowlist = getPromptCache1hAllowlist()
  if (allowlist === null) {
    const config = getFeatureValue_CACHED_MAY_BE_STALE<{
      allowlist?: string[]
    }>('tengu_prompt_cache_1h_config', {
      allowlist: DEFAULT_PROMPT_CACHE_1H_ALLOWLIST,
    })
    allowlist = config.allowlist ?? []
    setPromptCache1hAllowlist(allowlist)
  }

  return (
    querySource !== undefined &&
    allowlist.some(pattern =>
      pattern.endsWith('*')
        ? querySource.startsWith(pattern.slice(0, -1))
        : querySource === pattern,
    )
  )
}

/**
 * Configure effort parameters for API request.
 *
 */
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000

// On for every provider unless CLAUDE_ENABLE_STREAM_WATCHDOG is explicitly
// falsy. Any positive CLAUDE_STREAM_IDLE_TIMEOUT_MS overrides the 5-minute default.
export function getStreamIdleWatchdogConfig(): {
  enabled: boolean
  idleTimeoutMs: number
} {
  const configured = parseNumericEnvVar(process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS)
  return {
    enabled: !isEnvDefinedFalsy(process.env.CLAUDE_ENABLE_STREAM_WATCHDOG),
    idleTimeoutMs:
      configured > 0 ? configured : DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  }
}

export function configureEffortParams(
  effortValue: EffortValue | undefined,
  outputConfig: BetaOutputConfig,
  extraBodyParams: Record<string, unknown>,
  betas: string[],
  model: string,
): void {
  if ('effort' in outputConfig) {
    return
  }
  // Like official, a model that takes no effort parameter gets none; others get the configured value unchanged.
  if (!modelSupportsEffort(model)) {
    return
  }
  if (
    (getAPIProvider() === 'openai' || getAPIProvider() === 'gemini') &&
    typeof effortValue !== 'string'
  ) {
    return
  }

  if (effortValue === undefined) {
    return
  } else if (typeof effortValue === 'string') {
    if (getAPIProvider() === 'openai') {
      ;(outputConfig as { effort?: EffortValue }).effort = effortValue
    } else {
      ;(outputConfig as { effort?: EffortValue }).effort = effortValue
    }
    betas.push(EFFORT_BETA_HEADER)
  } else if (isAnt()) {
    // Numeric effort override - ant-only (uses anthropic_internal)
    const existingInternal =
      (extraBodyParams.anthropic_internal as Record<string, unknown>) || {}
    extraBodyParams.anthropic_internal = {
      ...existingInternal,
      effort_override: effortValue,
    }
  }
}

// output_config.task_budget — API-side token budget awareness for the model.
// Stainless SDK types don't yet include task_budget on BetaOutputConfig, so we
// define the wire shape locally and cast. The API validates on receipt; see
// api/api/schemas/messages/request/output_config.py:12-39 in the monorepo.
// Beta: task-budgets-2026-03-13 (EAP, claude-strudel-eap only as of Mar 2026).
type TaskBudgetParam = {
  type: 'tokens'
  total: number
  remaining?: number
}

export function configureTaskBudgetParams(
  taskBudget: Options['taskBudget'],
  outputConfig: BetaOutputConfig & { task_budget?: TaskBudgetParam },
  betas: string[],
): void {
  if (
    !taskBudget ||
    'task_budget' in outputConfig ||
    !shouldIncludeFirstPartyOnlyBetas()
  ) {
    return
  }
  outputConfig.task_budget = {
    type: 'tokens',
    total: taskBudget.total,
    ...(taskBudget.remaining !== undefined && {
      remaining: taskBudget.remaining,
    }),
  }
  if (!betas.includes(TASK_BUDGETS_BETA_HEADER)) {
    betas.push(TASK_BUDGETS_BETA_HEADER)
  }
}

export function getAPIMetadata() {
  // https://docs.google.com/document/d/1dURO9ycXXQCBS0V4Vhl4poDBRgkelFc5t2BNPoEgH5Q/edit?tab=t.0#heading=h.5g7nec5b09w5
  let extra: JsonObject = {}
  const extraStr = process.env.CLAUDE_CODE_EXTRA_METADATA
  if (extraStr) {
    const parsed = safeParseJSON(extraStr, false)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      extra = parsed as JsonObject
    } else {
      logForDebugging(
        `CLAUDE_CODE_EXTRA_METADATA env var must be a JSON object, but was given ${extraStr}`,
        { level: 'error' },
      )
    }
  }

  // A gateway or cloud provider gets only the session: the device id is
  // permanent and the account is Anthropic's, so neither belongs there.
  if (!isFirstPartyAnthropicSession()) {
    return { user_id: jsonStringify({ ...extra, session_id: getSessionId() }) }
  }
  return {
    user_id: jsonStringify({
      ...extra,
      device_id: getOrCreateUserID(),
      // Only include OAuth account UUID when actively using OAuth authentication
      account_uuid: getOauthAccountInfo()?.accountUuid ?? '',
      session_id: getSessionId(),
    }),
  }
}

export async function verifyApiKey(
  apiKey: string,
  isNonInteractiveSession: boolean,
): Promise<boolean> {
  // Skip API verification if running in print mode (isNonInteractiveSession)
  if (isNonInteractiveSession) {
    return true
  }

  try {
    // WARNING: if you change this to use a non-Haiku model, this request will fail in 1P unless it uses getCLISyspromptPrefix.
    const model = getSmallFastModel()
    const betas = getModelBetas(model)
    return await returnValue(
      withRetry(
        () =>
          getAnthropicClient({
            apiKey,
            maxRetries: 3,
            model,
            source: 'verify_api_key',
          }),
        async anthropic => {
          const messages: MessageParam[] = [{ role: 'user', content: 'test' }]
          const { sanitizedExtraBody } = sanitizeExtraBodyForModel(
            getExtraBodyParams(),
            { model, querySource: 'verify_api_key' },
          )
          const verificationThinking: BetaMessageStreamParams['thinking'] | undefined =
            requiresAlwaysOnAdaptiveThinking(model) ||
            rejectsDisabledThinking(model)
              ? { type: 'adaptive' }
              : requiresAdaptiveThinkingContract(model)
                ? { type: 'disabled' }
                : undefined
          const verifyStart = Date.now()
          // biome-ignore lint/plugin: API key verification is intentionally a minimal direct call
          const verifyResponse = await anthropic.beta.messages.create({
            model,
            max_tokens: 1,
            messages,
            ...(verificationThinking
              ? { thinking: verificationThinking }
              : { temperature: 1 }),
            ...(betas.length > 0 && { betas }),
            metadata: getAPIMetadata(),
            ...sanitizedExtraBody,
          })
          const verifyUsage: NonNullableUsage = {
            ...EMPTY_USAGE,
            input_tokens: verifyResponse?.usage?.input_tokens ?? 0,
            output_tokens: verifyResponse?.usage?.output_tokens ?? 0,
            cache_read_input_tokens:
              verifyResponse?.usage?.cache_read_input_tokens ?? 0,
            cache_creation_input_tokens:
              verifyResponse?.usage?.cache_creation_input_tokens ?? 0,
          }
          logOTelApiRequestEvent({
            model: verifyResponse?.model || model,
            usage: verifyUsage,
            costUSD: calculateUSDCost(model, verifyUsage),
            durationMs: Date.now() - verifyStart,
            requestStatus: 'success',
            querySource: 'verify_api_key',
          })
          return true
        },
        { maxRetries: 2, model, thinkingConfig: { type: 'disabled' } }, // Use fewer retries for API key verification
      ),
    )
  } catch (errorFromRetry) {
    let error = errorFromRetry
    if (errorFromRetry instanceof CannotRetryError) {
      error = errorFromRetry.originalError
    }
    logError(error)
    // Check for authentication error
    if (
      error instanceof Error &&
      error.message.includes(
        '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      )
    ) {
      return false
    }
    throw error
  }
}

export function userMessageToMessageParam(
  message: UserMessage,
  addCache = false,
  enablePromptCaching: boolean,
  querySource?: QuerySource,
): MessageParam {
  if (addCache) {
    if (typeof message.message.content === 'string') {
      return {
        role: 'user',
        content: [
          {
            type: 'text',
            text: message.message.content,
            ...(enablePromptCaching && {
              cache_control: getCacheControl({ querySource }),
            }),
          },
        ],
      }
    } else {
      return {
        role: 'user',
        // @ts-ignore - recovered code
        content: message.message.content.map((_, i) => ({
          ..._,
          ...(i === message.message.content.length - 1
            ? enablePromptCaching
              ? { cache_control: getCacheControl({ querySource }) }
              : {}
            : {}),
        })),
      }
    }
  }
  // Clone array content to prevent in-place mutations (e.g., insertCacheEditsBlock's
  // splice) from contaminating the original message. Without cloning, multiple calls
  // to addCacheBreakpoints share the same array and each splices in duplicate cache_edits.
  return {
    role: 'user',
    // @ts-ignore - recovered code
    content: Array.isArray(message.message.content)
      ? [...message.message.content]
      : message.message.content,
  }
}

export function assistantMessageToMessageParam(
  message: AssistantMessage,
  addCache = false,
  enablePromptCaching: boolean,
  querySource?: QuerySource,
): MessageParam {
  if (addCache) {
    if (typeof message.message.content === 'string') {
      return {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: message.message.content,
            ...(enablePromptCaching && {
              cache_control: getCacheControl({ querySource }),
            }),
          },
        ],
      }
    } else {
      return {
        role: 'assistant',
        // @ts-ignore - recovered code
        content: message.message.content.map((_, i) => ({
          ..._,
          ...(i === message.message.content.length - 1 &&
          _.type !== 'thinking' &&
          _.type !== 'redacted_thinking' &&
          (feature('CONNECTOR_TEXT') ? !isConnectorTextBlock(_) : true)
            ? enablePromptCaching
              ? { cache_control: getCacheControl({ querySource }) }
              : {}
            : {}),
        })),
      }
    }
  }
  return {
    role: 'assistant',
    // @ts-ignore - recovered code
    content: message.message.content,
  }
}

export type Options = {
  getToolPermissionContext: () => Promise<ToolPermissionContext>
  model: string
  toolChoice?: BetaToolChoiceTool | BetaToolChoiceAuto | { type: 'none' } | undefined
  isNonInteractiveSession: boolean
  extraToolSchemas?: BetaToolUnion[]
  maxOutputTokensOverride?: number
  fallbackModel?: string
  onStreamingFallback?: () => void
  querySource: QuerySource
  agents: AgentDefinition[]
  allowedAgentTypes?: string[]
  hasAppendSystemPrompt: boolean
  fetchOverride?: ClientOptions['fetch']
  enablePromptCaching?: boolean
  skipCacheWrite?: boolean
  temperatureOverride?: number
  effortValue?: EffortValue
  /** turn.step already resolved and may have rewritten or removed effort. */
  effortResolved?: boolean
  mcpTools: Tools
  onRequestToolCatalog?: (tools: Tools) => void
  modsSnapshot?: import('../mods/runtime.js').ModSnapshot
  composeSystemPrompt?: (model: string, tools: string[], signal: AbortSignal) => Promise<SystemPrompt>
  hasPendingMcpServers?: boolean
  queryTracking?: QueryChainTracking
  agentId?: AgentId // Only set for subagents
  openAITurnScope?: import('./openai-turn-scope.js').OpenAITurnScope
  outputFormat?: BetaJSONOutputFormat
  fastMode?: boolean
  advisorModel?: string
  addNotification?: (notif: Notification) => void
  // API-side task budget (output_config.task_budget). Distinct from the
  // tokenBudget.ts +500k auto-continue feature — this one is sent to the API
  // so the model can pace itself. `remaining` is computed by the caller
  // (query.ts decrements across the agentic loop).
  taskBudget?: { total: number; remaining?: number }
  /** Internal: this request retries one whose tool search the endpoint refused. */
  toolSearchRefused?: true
  /** Internal: this request is streamed again after its connection dropped; the attempts spent so far and when the first one began. */
  streamCut?: { attempts: number; startedAt: number }
  /** The request continues a parent's prompt as a fork, so it may keep the parent's advisor. */
  forkAdvisor?: true
  /** Called once when the server refused this conversation's advisor, before the retry. */
  onAdvisorRefused?: () => void
  /** Internal: this request retries one whose advisor the server refused. */
  advisorRefused?: true
  /**
   * The tools a retry sends once it leaves the server-side advisor out: the
   * request's tools with the local advisor tool, so it answers in its place.
   */
  advisorRetryTools?: Tools
  /**
   * Called when the server could not process earlier advisor results and the
   * retry left them out, so the caller records that for later requests.
   */
  onAdvisorBlocksStripped?: () => void
  /** Internal: this request retries one without any advisor blocks. */
  advisorBlocksStripped?: true
  /**
   * The advisor entry is declared with defer_loading under the
   * mid-conversation tool-change beta; /advisor adds and removes it with
   * tool_addition and tool_removal. `advisorActive` says whether it is added.
   */
  advisorDeferred?: boolean
  advisorActive?: boolean
  /** The conversation's tool-change beta state; absent, the beta is not sent. */
  toolChanges?: ToolChangeSticky
  /** Called once when the tool-change beta failed, before the retry without it. */
  onToolChangeFallback?: () => void
  /** Internal: this request retries one whose tool-change beta or system turn was rejected. */
  toolChangesStripped?: true
  /** Retries after a failed attempt; absent, the session default (CLAUDE_CODE_MAX_RETRIES). */
  maxRetries?: number
}

export async function queryModelWithoutStreaming({
  messages,
  systemPrompt,
  thinkingConfig,
  tools,
  signal,
  options,
}: {
  messages: Message[]
  systemPrompt: SystemPrompt
  thinkingConfig: ThinkingConfig
  tools: Tools
  signal: AbortSignal
  options: Options
}): Promise<AssistantMessage> {
  // Store the assistant message but continue consuming the generator to ensure
  // logAPISuccessAndDuration gets called (which happens after all yields)
  let assistantMessage: AssistantMessage | undefined
  for await (const message of withStreamingVCR(messages, async function* () {
    yield* queryModel(
      messages,
      systemPrompt,
      thinkingConfig,
      tools,
      signal,
      options,
    )
  })) {
    if (message.type === 'assistant') {
      // @ts-ignore - recovered code
      assistantMessage = message
    }
  }
  if (!assistantMessage) {
    // If the signal was aborted, throw APIUserAbortError instead of a generic error
    // This allows callers to handle abort scenarios gracefully
    if (signal.aborted) {
      throw new APIUserAbortError()
    }
    throw new Error('No assistant message found')
  }
  return assistantMessage
}

export async function* queryModelWithStreaming({
  messages,
  systemPrompt,
  thinkingConfig,
  tools,
  signal,
  options,
}: {
  messages: Message[]
  systemPrompt: SystemPrompt
  thinkingConfig: ThinkingConfig
  tools: Tools
  signal: AbortSignal
  options: Options
}): AsyncGenerator<
  StreamEvent | AssistantMessage | SystemAPIErrorMessage,
  void
> {
  return yield* withStreamingVCR(messages, async function* () {
    yield* queryModel(
      messages,
      systemPrompt,
      thinkingConfig,
      tools,
      signal,
      options,
    )
  })
}

/**
 * Determines if an LSP tool should be deferred (tool appears with defer_loading: true)
 * because LSP initialization is not yet complete.
 */
function shouldDeferLspTool(tool: Tool): boolean {
  if (!('isLsp' in tool) || !tool.isLsp) {
    return false
  }
  const status = getInitializationStatus()
  // Defer when pending or not started
  return status.status === 'pending' || status.status === 'not-started'
}

/**
 * Per-attempt timeout for non-streaming fallback requests, in milliseconds.
 * Reads API_TIMEOUT_MS when set so slow backends and the streaming path
 * share the same ceiling.
 *
 * Remote sessions default to 120s to stay under CCR's container idle-kill
 * (~5min) so a hung fallback to a wedged backend surfaces a clean
 * APIConnectionTimeoutError instead of stalling past SIGKILL.
 *
 * Otherwise defaults to 300s — long enough for slow backends without
 * approaching the API's 10-minute non-streaming boundary.
 */
function getNonstreamingFallbackTimeoutMs(): number {
  const override = parseNumericEnvVar(process.env.API_TIMEOUT_MS)
  if (override > 0) return override
  return isEnvTruthy(process.env.CLAUDE_CODE_REMOTE) ? 120_000 : 300_000
}

/**
 * Helper generator for non-streaming API requests.
 * Encapsulates the common pattern of creating a withRetry generator,
 * iterating to yield system messages, and returning the final BetaMessage.
 */
// Like official: the request that replaces a failed stream has the retries the
// stream left, and counts its attempts from 1 again.
function retriesLeft(maxRetries: number | undefined, attempt: number): number {
  return Math.max(0, (maxRetries ?? getDefaultMaxRetries()) - attempt)
}

export async function* executeNonStreamingRequest(
  clientOptions: {
    model: string
    fetchOverride?: Options['fetchOverride']
    source: string
    openAITurnScope?: Options['openAITurnScope']
  },
  retryOptions: {
    model: string
    fallbackModel?: string
    thinkingConfig: ThinkingConfig
    fastMode?: boolean
    signal: AbortSignal
    initialConsecutive529Errors?: number
    querySource?: QuerySource
    maxRetries?: number
  },
  paramsFromContext: (context: RetryContext) => BetaMessageStreamParams | Promise<BetaMessageStreamParams>,
  onAttempt: (attempt: number, start: number, maxOutputTokens: number) => void,
  captureRequest: (params: BetaMessageStreamParams) => void,
  /**
   * Request ID of the failed streaming attempt this fallback is recovering
   * from. Emitted in tengu_nonstreaming_fallback_error for funnel correlation.
   */
  originatingRequestId?: string | null,
): AsyncGenerator<SystemAPIErrorMessage, BetaMessage> {
  const fallbackTimeoutMs = getNonstreamingFallbackTimeoutMs()
  let lastFallbackAttemptStart = Date.now()
  const generator = withRetry(
    () =>
      getAnthropicClient({
        maxRetries: 0,
        model: clientOptions.model,
        fetchOverride: clientOptions.fetchOverride,
        source: clientOptions.source,
        openAITurnScope: clientOptions.openAITurnScope,
      }),
    async (anthropic, attempt, context) => {
      if (attempt > 1) {
        logOTelApiRequestEvent({
          model: clientOptions.model,
          usage: EMPTY_USAGE,
          costUSD: 0,
          durationMs: Date.now() - lastFallbackAttemptStart,
          fastMode: context.fastMode ?? false,
          requestStatus: 'retried',
          querySource: retryOptions.querySource,
        })
      }
      const start = Date.now()
      lastFallbackAttemptStart = start
      const retryParams = await paramsFromContext(context)
      captureRequest(retryParams)
      onAttempt(attempt, start, retryParams.max_tokens)

      const adjustedParams = adjustParamsForNonStreaming(
        retryParams,
        MAX_NON_STREAMING_TOKENS,
      )

      try {
        // biome-ignore lint/plugin: non-streaming API call
        return await anthropic.beta.messages.create(
          {
            ...adjustedParams,
            model: normalizeModelStringForAPI(adjustedParams.model),
          },
          {
            signal: retryOptions.signal,
            timeout: fallbackTimeoutMs,
          },
        )
      } catch (err) {
        // User aborts are not errors — re-throw immediately without logging
        if (err instanceof APIUserAbortError) throw err

        // Instrumentation: record when the non-streaming request errors (including
        // timeouts). Lets us distinguish "fallback hung past container kill"
        // (no event) from "fallback hit the bounded timeout" (this event).
        logForDiagnosticsNoPII('error', 'cli_nonstreaming_fallback_error')
        logEvent('tengu_nonstreaming_fallback_error', {
          model:
            clientOptions.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          error:
            err instanceof Error
              ? (err.name as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS)
              : ('unknown' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS),
          attempt,
          timeout_ms: fallbackTimeoutMs,
          request_id: (originatingRequestId ??
            'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        })
        throw err
      }
    },
    {
      model: retryOptions.model,
      fallbackModel: retryOptions.fallbackModel,
      thinkingConfig: retryOptions.thinkingConfig,
      ...(isFastModeEnabled() && { fastMode: retryOptions.fastMode }),
      signal: retryOptions.signal,
      initialConsecutive529Errors: retryOptions.initialConsecutive529Errors,
      isNonStreamingRequest: true,
      querySource: retryOptions.querySource,
      maxRetries: retryOptions.maxRetries,
    },
  )

  let e
  do {
    e = await generator.next()
    if (!e.done && e.value.type === 'system') {
      yield e.value
    }
  } while (!e.done)

  return e.value as BetaMessage
}

/**
 * Extracts the request ID from the most recent assistant message in the
 * conversation. Used to link consecutive API requests in analytics so we can
 * join them for cache-hit-rate analysis and incremental token tracking.
 *
 * Deriving this from the message array (rather than global state) ensures each
 * query chain (main thread, subagent, teammate) tracks its own request chain
 * independently, and rollback/undo naturally updates the value.
 */
function getPreviousRequestIdFromMessages(
  messages: Message[],
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.type === 'assistant' && msg.requestId) {
      return msg.requestId
    }
  }
  return undefined
}

function isMedia(
  block: BetaContentBlockParam,
): block is BetaImageBlockParam | BetaRequestDocumentBlock {
  return block.type === 'image' || block.type === 'document'
}

function isToolResult(
  block: BetaContentBlockParam,
): block is BetaToolResultBlockParam {
  return block.type === 'tool_result'
}

/**
 * Ensures messages contain at most `limit` media items (images + documents).
 * Strips oldest media first to preserve the most recent.
 */
export function stripExcessMediaItems(
  messages: (UserMessage | AssistantMessage)[],
  limit: number,
): (UserMessage | AssistantMessage)[] {
  let toRemove = 0
  for (const msg of messages) {
    if (!Array.isArray(msg.message.content)) continue
    for (const block of msg.message.content) {
      // @ts-ignore - recovered code
      if (isMedia(block)) toRemove++
      // @ts-ignore - recovered code
      if (isToolResult(block) && Array.isArray(block.content)) {
        for (const nested of block.content) {
          // @ts-ignore - recovered code
          if (isMedia(nested)) toRemove++
        }
      }
    }
  }
  toRemove -= limit
  if (toRemove <= 0) return messages

  return messages.map(msg => {
    if (toRemove <= 0) return msg
    const content = msg.message.content
    if (!Array.isArray(content)) return msg

    const before = toRemove
    const stripped = content
      .map(block => {
        if (
          toRemove <= 0 ||
          // @ts-ignore - recovered code
          !isToolResult(block) ||
          !Array.isArray(block.content)
        )
          return block
        const filtered = block.content.filter(n => {
          // @ts-ignore - recovered code
          if (toRemove > 0 && isMedia(n)) {
            toRemove--
            return false
          }
          return true
        })
        return filtered.length === block.content.length
          ? block
          : { ...block, content: filtered }
      })
      .filter(block => {
        // @ts-ignore - recovered code
        if (toRemove > 0 && isMedia(block)) {
          toRemove--
          return false
        }
        return true
      })

    return before === toRemove
      ? msg
      : {
          ...msg,
          message: { ...msg.message, content: stripped },
        }
  }) as (UserMessage | AssistantMessage)[]
}

class AdvisorRefusedError extends Error {
  constructor(
    readonly refusal: APIError,
    readonly kind: AdvisorRefusal,
  ) {
    super('advisor refused', { cause: refusal })
  }
}

/** A request with the advisor failed in words this client cannot attribute. */
class AdvisorUnattributedError extends Error {
  constructor(readonly refusal: APIError) {
    super('advisor request failed', { cause: refusal })
  }
}

/** The server rejected the tool-change beta (`kind`) or a role:"system" turn. */
class ToolChangesRejectedError extends Error {
  constructor(
    readonly refusal: APIError,
    readonly kind: ToolChangeRejection | 'system_turn',
  ) {
    super('tool changes rejected', { cause: refusal })
  }
}

class AdvisorResultUnprocessableError extends Error {
  constructor(readonly refusal: APIError) {
    super('advisor result unprocessable', { cause: refusal })
  }
}

class ToolSearchRefusedError extends Error {
  constructor(
    readonly refusal: APIError,
    readonly kind: ToolSearchRefusal,
  ) {
    super('tool search refused', { cause: refusal })
  }
}

/**
 * Like 2.1.311: when the endpoint refuses a tool-search request, send it again
 * once without deferred tools, and latch tool search off when the error named
 * the beta or the retry is answered.
 */
async function* queryModel(
  messages: Message[],
  systemPrompt: SystemPrompt,
  thinkingConfig: ThinkingConfig,
  tools: Tools,
  signal: AbortSignal,
  options: Options,
): AsyncGenerator<
  StreamEvent | AssistantMessage | SystemAPIErrorMessage,
  void
> {
  let refused: ToolSearchRefusedError
  try {
    return yield* queryModelAdvisorRetry(
      messages,
      systemPrompt,
      thinkingConfig,
      tools,
      signal,
      options,
    )
  } catch (error) {
    if (!(error instanceof ToolSearchRefusedError)) throw error
    refused = error
  }
  logForDebugging(
    `[ToolSearch] HTTP ${refused.refusal.status} ${refused.kind === 'beta' ? 'refusing the tool search beta' : 'on a request that declared deferred tools'}; sending the request again without deferred tools. ENABLE_TOOL_SEARCH=false avoids the refused request`,
    { level: 'warn' },
  )
  if (refused.kind === 'beta') markToolSearchRefused()
  const reminder = createUserMessage({
    content: wrapInSystemReminder(
      `${TOOL_SEARCH_TOOL_NAME} is no longer available. Tools listed earlier as deferred that are still available are declared in full: call them directly.`,
    ),
    isMeta: true,
  })
  for await (const message of queryModelAdvisorRetry(
    [...messages, reminder],
    systemPrompt,
    thinkingConfig,
    tools,
    signal,
    { ...options, toolSearchRefused: true },
  )) {
    if (message.type === 'assistant' && !message.isApiErrorMessage) {
      markToolSearchRefused()
    }
    yield message
  }
}

/**
 * Like 2.1.325: when the server refuses the advisor, send the request again
 * once without it. An organization-wide refusal turns the advisor off for the
 * process, an unknown tool type or beta for the host, anything else only for
 * the conversation (through `onAdvisorRefused`). When the server cannot
 * process an advisor result in the history, send the request again once with
 * the advisor blocks removed, and record that (through
 * `onAdvisorBlocksStripped`) so later requests leave them out too.
 *
 * Not in the official client: a 400 or 422 this client cannot attribute is
 * also sent again once without the advisor. Only an answered retry tells the
 * conversation; a retry that fails too leaves the advisor as it was. Either
 * way the local advisor serves what the server-side one no longer does, from
 * the retry on (`advisorRetryTools`).
 */
async function* queryModelAdvisorRetry(
  messages: Message[],
  systemPrompt: SystemPrompt,
  thinkingConfig: ThinkingConfig,
  tools: Tools,
  signal: AbortSignal,
  options: Options,
): AsyncGenerator<
  StreamEvent | AssistantMessage | SystemAPIErrorMessage,
  void
> {
  let requestOptions = options
  let requestTools = tools
  let unattributed = false
  for (;;) {
    try {
      if (!unattributed) {
        return yield* queryModelRequest(
          messages,
          systemPrompt,
          thinkingConfig,
          requestTools,
          signal,
          requestOptions,
        )
      }
      for await (const message of queryModelRequest(
        messages,
        systemPrompt,
        thinkingConfig,
        requestTools,
        signal,
        requestOptions,
      )) {
        if (
          unattributed &&
          message.type === 'assistant' &&
          !message.isApiErrorMessage
        ) {
          unattributed = false
          options.onAdvisorRefused?.()
          logForDebugging(
            '[advisor] the endpoint answered the request sent without the advisor, so this conversation goes on with the local advisor',
          )
        }
        yield message
      }
      return
    } catch (error) {
      if (error instanceof ToolChangesRejectedError) {
        if (error.kind === 'system_turn') {
          recordSystemTurnRejection(requestOptions.toolChanges)
          logEvent('tengu_mid_conv_system_fallback_retry', {})
        } else {
          recordToolChangeRejection(
            requestOptions.toolChanges,
            error.kind,
            requestOptions.model,
          )
        }
        options.onToolChangeFallback?.()
        requestOptions = { ...requestOptions, toolChangesStripped: true }
        continue
      }
      if (error instanceof AdvisorResultUnprocessableError) {
        requestOptions = {
          ...requestOptions,
          advisorBlocksStripped: true,
        }
        logAdvisorStripRetry(messages, requestOptions)
        continue
      }
      if (error instanceof AdvisorUnattributedError) {
        logForDebugging(
          `[advisor] HTTP ${error.refusal.status} on a request that carried the advisor; sending it again once without the advisor`,
          { level: 'warn' },
        )
        unattributed = true
        requestTools = options.advisorRetryTools ?? requestTools
        requestOptions = {
          ...requestOptions,
          advisorModel: undefined,
          advisorRefused: true,
        }
        continue
      }
      if (!(error instanceof AdvisorRefusedError)) throw error
      const { scope, betaHeader } = error.kind
      if (scope !== 'conversation') recordAdvisorRefusal(scope)
      options.onAdvisorRefused?.()
      logForDebugging(
        `[advisor] the server refused the advisor ${betaHeader ? 'beta header' : 'entry'} (scope: ${scope}); retrying once without the advisor`,
        { level: 'warn' },
      )
      logEvent('tengu_advisor_entry_refused_retry', {
        query_source:
          options.querySource as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        organization_wide: scope === 'process',
        host_wide: scope === 'host',
        beta_header_refused: betaHeader,
      })
      requestTools = options.advisorRetryTools ?? requestTools
      requestOptions = {
        ...requestOptions,
        advisorModel: undefined,
        advisorRefused: true,
      }
    }
  }
}

/** Official `K0o`'s log line and event; records the strip when it removed anything. */
function logAdvisorStripRetry(messages: Message[], options: Options): void {
  const alreadyStripped = getAdvisorStrippedMessageIds(messages)
  const stripped = messages.filter(
    m =>
      m.type === 'assistant' &&
      !alreadyStripped.has(m.message.id) &&
      m.message.content.some(isAdvisorBlock),
  ).length
  const recorded = stripped > 0 && options.onAdvisorBlocksStripped !== undefined
  if (recorded) options.onAdvisorBlocksStripped!()
  logForDebugging(
    stripped === 0
      ? '[advisor] the server could not process an advisor result sent earlier in this conversation; nothing to remove, retrying as sent.'
      : `[advisor] the server could not process an advisor result sent earlier in this conversation; retrying with the advisor blocks removed from ${stripped} message(s)${recorded ? '; recorded, so later requests leave them out too.' : '; not recorded, so the next request sends them again.'}`,
    { level: 'warn' },
  )
  logEvent('tengu_advisor_strip_retry', {
    query_source:
      options.querySource as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    strip_recorded: recorded,
    stripped_message_count: stripped,
    thinking_also_stripped: false,
  })
}

async function* queryModelRequest(
  messages: Message[],
  systemPrompt: SystemPrompt,
  thinkingConfig: ThinkingConfig,
  tools: Tools,
  signal: AbortSignal,
  options: Options,
): AsyncGenerator<
  StreamEvent | AssistantMessage | SystemAPIErrorMessage,
  void
> {
  // Check cheap conditions first — the off-switch await blocks on GrowthBook
  // init (~10ms). For non-Opus models (haiku, sonnet) this skips the await
  // entirely. Subscribers don't hit this path at all.
  if (
    !isClaudeAISubscriber() &&
    isNonCustomOpusModel(options.model) &&
    (
      await getDynamicConfig_BLOCKS_ON_INIT<{ activated: boolean }>(
        'tengu-off-switch',
        {
          activated: false,
        },
      )
    ).activated
  ) {
    logEvent('tengu_off_switch_query', {})
    yield getAssistantMessageFromError(
      new Error(CUSTOM_OFF_SWITCH_MESSAGE),
      options.model,
    )
    return
  }

  // Derive previous request ID from the last assistant message in this query chain.
  // This is scoped per message array (main thread, subagent, teammate each have their own),
  // so concurrent agents don't clobber each other's request chain tracking.
  // Also naturally handles rollback/undo since removed messages won't be in the array.
  const previousRequestId = getPreviousRequestIdFromMessages(messages)

  const resolvedModel =
    getAPIProvider() === 'bedrock' &&
    options.model.includes('application-inference-profile')
      ? ((await getInferenceProfileBackingModel(options.model)) ??
        options.model)
      : options.model

  queryCheckpoint('query_tool_schema_build_start')
  const isAgenticQuery =
    options.querySource.startsWith('repl_main_thread') ||
    options.querySource.startsWith('agent:') ||
    options.querySource === 'sdk' ||
    options.querySource === 'hook_agent' ||
    options.querySource === 'verification_agent'
  const betas = getMergedBetas(options.model, { isAgenticQuery })
  if (options.toolChangesStripped) {
    applyToolChangeBetas(undefined, betas, options.model)
  } else {
    applyToolChangeBetas(options.toolChanges, betas, options.model)
  }

  // Official 2.1.325: the query loop already picked this request's advisor;
  // only main-loop, agent and fork requests carry it.
  let advisorModel =
    (isAgenticQuery || options.forkAdvisor) &&
    options.advisorModel !== undefined &&
    isAdvisorToolAllowed()
      ? resolveAdvisorModelId(options.advisorModel)
      : undefined
  // The beta goes on every request while requests may carry the advisor, so
  // those that do not (compact, side questions) still accept advisor blocks
  // in the history. The local advisor's own request sends a plain transcript.
  if (isAdvisorToolAllowed() && options.querySource !== 'advisor') {
    betas.push(ADVISOR_BETA_HEADER)
  }

  const modDescriptions = await resolveModToolDescriptions(tools, {
    getToolPermissionContext: options.getToolPermissionContext,
    tools,
    agents: options.agents,
    allowedAgentTypes: options.allowedAgentTypes,
    model: options.model,
    modsSnapshot: options.modsSnapshot,
    signal,
  })

  // Code Mode sends only REPL/Poll/StructuredOutput; the rest are called from
  // REPL scripts, so they are neither declared nor deferred behind ToolSearch.
  // `tools` stays the full pool: it is the prompt context REPL describes.
  const codeModeHiding = codeModeHidesTools(tools)
  const apiTools = hideCodeModeOnlyTools(tools)

  // Check if tool search is enabled (checks mode, model support, and threshold for auto mode)
  // This is async because it may need to calculate MCP tool description sizes for TstAuto mode
  let useToolSearch = !codeModeHiding && !options.toolSearchRefused && await isToolSearchEnabled(
    options.model,
    tools,
    options.getToolPermissionContext,
    options.agents,
    'query',
    modDescriptions,
  )

  // Precompute once — isDeferredTool does 2 GrowthBook lookups per call
  const deferredToolNames = new Set<string>()
  if (useToolSearch) {
    for (const t of apiTools) {
      if (isDeferredTool(t, modDescriptions?.get(t)?.isDeferred))
        deferredToolNames.add(t.name)
    }
  }

  const departedTools = useToolSearch
    ? getDepartedReferencedTools(messages, apiTools, deferredToolNames)
    : []
  for (const tool of departedTools) deferredToolNames.add(tool.name)

  // Even if tool search mode is enabled, skip if there are no deferred tools
  // AND no MCP servers are still connecting. When servers are pending, keep
  // ToolSearch available so the model can discover tools after they connect.
  if (
    useToolSearch &&
    deferredToolNames.size === 0 &&
    !options.hasPendingMcpServers
  ) {
    logForDebugging(
      'Tool search disabled: no deferred tools available to search',
    )
    useToolSearch = false
  }

  // Filter out ToolSearchTool if tool search is not enabled for this model
  // ToolSearchTool returns tool_reference blocks which unsupported models can't handle
  let filteredTools: Tools

  if (useToolSearch) {
    // Dynamic tool loading: Only include deferred tools that have been discovered
    // via tool_reference blocks in the message history. This eliminates the need
    // to predeclare all deferred tools upfront and removes limits on tool quantity.
    const discoveredToolNames = extractDiscoveredToolNames(messages)

    filteredTools = apiTools.filter(tool => {
      // Always include non-deferred tools
      if (!deferredToolNames.has(tool.name)) return true
      // Always include ToolSearchTool (so it can discover more tools)
      if (toolMatchesName(tool, TOOL_SEARCH_TOOL_NAME)) return true
      // Only include deferred tools that have been discovered
      return discoveredToolNames.has(tool.name)
    })
    if (departedTools.length > 0) {
      filteredTools = [...filteredTools, ...departedTools]
      logForDebugging(
        `Dynamic tool loading: keeping ${departedTools.length} departed deferred tool(s) declared`,
      )
    }
  } else {
    filteredTools = apiTools.filter(
      t => !toolMatchesName(t, TOOL_SEARCH_TOOL_NAME),
    )
  }

  // Add tool search beta header if enabled - required for defer_loading to be accepted
  // Header differs by provider: 1P/Foundry use advanced-tool-use, Vertex/Bedrock use tool-search-tool
  // For Bedrock, this header must go in extraBodyParams, not the betas array
  const toolSearchHeader = useToolSearch ? getToolSearchBetaHeader() : null
  if (toolSearchHeader && getAPIProvider() !== 'bedrock') {
    if (!betas.includes(toolSearchHeader)) {
      betas.push(toolSearchHeader)
    }
  }

  // Determine if cached microcompact is enabled for this model.
  // Computed once here (in async context) and captured by paramsFromContext.
  // The beta header is also captured here to avoid a top-level import of the
  // ant-only CACHE_EDITING_BETA_HEADER constant.
  let cachedMCEnabled = false
  let cacheEditingBetaHeader = ''
  if (feature('CACHED_MICROCOMPACT')) {
    const {
      // @ts-ignore - recovered code
      isCachedMicrocompactEnabled,
      // @ts-ignore - recovered code
      isModelSupportedForCacheEditing,
      // @ts-ignore - recovered code
      getCachedMCConfig,
    } = await import('../compact/cachedMicrocompact.js')
    const betas = await import('src/constants/betas.js')
    // @ts-ignore - recovered code
    cacheEditingBetaHeader = betas.CACHE_EDITING_BETA_HEADER
    const featureEnabled = isCachedMicrocompactEnabled()
    const modelSupported = isModelSupportedForCacheEditing(options.model)
    cachedMCEnabled = featureEnabled && modelSupported
    const config = getCachedMCConfig()
    logForDebugging(
      `Cached MC gate: enabled=${featureEnabled} modelSupported=${modelSupported} model=${options.model} supportedModels=${jsonStringify(config.supportedModels)}`,
    )
  }

  const useGlobalCacheFeature = shouldUseGlobalCacheScope()
  const willDefer = (t: Tool) =>
    useToolSearch &&
    (modDescriptions?.get(t)?.isDeferred ??
      (deferredToolNames.has(t.name) || shouldDeferLspTool(t)))
  // Pass the full tool set as prompt context, but admit only the tools surviving
  // core/tool-search gating to Mods. A list hook cannot restore a gated tool.
  const catalog = await toolsToAPISchemas(filteredTools, {
    getToolPermissionContext: options.getToolPermissionContext,
    tools,
    agents: options.agents,
    allowedAgentTypes: options.allowedAgentTypes,
    model: options.model,
    modsSnapshot: options.modsSnapshot,
    signal,
    deferLoadingForTool: willDefer,
    modDescriptions,
    allowDeferLoading: useToolSearch,
  })
  filteredTools = catalog.tools
  options.onRequestToolCatalog?.(filteredTools)
  const toolSchemas = catalog.schemas

  // Official 2.1.325: with the tool-change beta the advisor entry is declared
  // deferred, so /advisor turns it on and off without touching the tools
  // prefix. Without the beta an entry not yet added is left out.
  const advisorDeferLoading =
    advisorModel !== undefined &&
    options.advisorDeferred === true &&
    betas.includes(MID_CONVERSATION_TOOL_CHANGES_BETA_HEADER) &&
    [...toolSchemas, ...(options.extraToolSchemas ?? [])].some(
      t => !('defer_loading' in t && t.defer_loading),
    )
  if (
    options.advisorDeferred === true &&
    options.advisorActive === false &&
    !advisorDeferLoading
  ) {
    advisorModel = undefined
  }
  const advisorToolChanges =
    advisorModel !== undefined &&
    options.advisorDeferred === true &&
    betas.includes(MID_CONVERSATION_TOOL_CHANGES_BETA_HEADER) &&
    modelSupportsToolChanges(options.model)
  // A retry after a refused request sends no role:"system" turn.
  const systemNotices =
    !options.toolChangesStripped &&
    systemNoticesRide(options.toolChanges, options.model)

  // MCP tools are per-user → dynamic tool section → the system prompt behind
  // them can't be globally cached, so it falls back to org-scoped markers.
  // Tools never carry cache_control themselves: the system prompt markers
  // already cover the tool prefix, and deferred tools (defer_loading: true)
  // reject cache_control with a 400. Only gate when an MCP tool will actually
  // render (not defer_loading).
  const hasLoadedMcpTools =
    useGlobalCacheFeature &&
    filteredTools.some(t => t.isMcp === true && !willDefer(t))
  const enablePromptCaching =
    options.enablePromptCaching ?? getPromptCachingEnabled(options.model)

  // Ensure prompt_caching_scope beta header is present when global cache is enabled.
  if (
    useGlobalCacheFeature &&
    !betas.includes(PROMPT_CACHING_SCOPE_BETA_HEADER)
  ) {
    betas.push(PROMPT_CACHING_SCOPE_BETA_HEADER)
  }

  // Determine global cache strategy for logging
  const globalCacheStrategy: GlobalCacheStrategy = useGlobalCacheFeature
    ? hasLoadedMcpTools
      ? 'none'
      : 'system_prompt'
    : 'none'

  if (useToolSearch) {
    const includedDeferredTools = count(filteredTools, t =>
      deferredToolNames.has(t.name),
    )
    logForDebugging(
      `Dynamic tool loading: ${includedDeferredTools}/${deferredToolNames.size} deferred tools included`,
    )
  }

  queryCheckpoint('query_tool_schema_build_end')

  // Normalize messages before building system prompt (needed for fingerprinting)
  // Instrumentation: Track message count before normalization
  logEvent('tengu_api_before_normalize', {
    preNormalizedMessageCount: messages.length,
  })

  const openAICompaction =
    getAPIProvider() === 'openai'
      ? messages.findLast(
          (message): message is SystemCompactBoundaryMessage =>
            message.type === 'system' &&
            message.subtype === 'compact_boundary' &&
            Boolean(message.openAICompaction),
        )?.openAICompaction
      : undefined

  queryCheckpoint('query_message_normalization_start')
  // Upstream delta attachments use engine placement. Re-project those entries
  // and fill missing announcements here, without mutating retained history.
  let schemaMessages = messages
  if (!useToolSearch && modDescriptions) {
    schemaMessages = messages.filter(
      message =>
        message.type !== 'attachment' ||
        message.attachment.type !== 'deferred_tools_delta',
    )
  }
  if (useToolSearch && modDescriptions && isDeferredToolsDeltaEnabled()) {
    schemaMessages = messages.map(message => {
      if (
        message.type !== 'attachment' ||
        message.attachment.type !== 'deferred_tools_delta'
      )
        return message
      const attachment = message.attachment
      const addedTools = tools.filter(
        tool =>
          attachment.addedNames.includes(tool.name) &&
          deferredToolNames.has(tool.name),
      )
      return {
        ...message,
        attachment: {
          ...attachment,
          addedNames: addedTools.map(tool => tool.name),
          addedLines: formatDeferredToolLines(addedTools),
        },
      }
    })
    const delta = getDeferredToolsDelta(
      tools,
      schemaMessages,
      undefined,
      modDescriptions,
    )
    if (delta) {
      const { createAttachmentMessage } =
        await import('../../utils/attachments.js')
      schemaMessages = [
        ...schemaMessages,
        createAttachmentMessage({ type: 'deferred_tools_delta', ...delta }),
      ]
    }
  }
  if (options.modsSnapshot?.hasHooks('prompt.attachment')) {
    schemaMessages = await renderModPromptAttachments(
      schemaMessages,
      options.modsSnapshot,
      signal,
      options.agentId,
    )
  }
  // Drop the remote compaction's summary row before normalization merges it
  // into neighbouring user messages; the opaque item replaces it.
  let messagesForAPI = normalizeMessagesForAPI(
    openAICompaction
      ? schemaMessages.filter(
          message => message.type !== 'user' || !message.isCompactSummary,
        )
      : schemaMessages,
    filteredTools,
    { advisorToolChanges, systemNotices },
  )
  queryCheckpoint('query_message_normalization_end')

  // Model-specific post-processing: strip tool-search-specific fields if the
  // selected model doesn't support tool search.
  //
  // Why is this needed in addition to normalizeMessagesForAPI?
  // - normalizeMessagesForAPI uses isToolSearchEnabledNoModelCheck() because it's
  //   called from ~20 places (analytics, feedback, sharing, etc.), many of which
  //   don't have model context. Adding model to its signature would be a large refactor.
  // - This post-processing uses the model-aware isToolSearchEnabled() check
  // - This handles mid-conversation model switching (e.g., Sonnet → Haiku) where
  //   stale tool-search fields from the previous model would cause 400 errors
  //
  // Note: For assistant messages, normalizeMessagesForAPI already normalized the
  // tool inputs, so stripCallerFieldFromAssistantMessage only needs to remove the
  // 'caller' field (not re-normalize inputs).
  if (!useToolSearch) {
    messagesForAPI = messagesForAPI.map(msg => {
      switch (msg.type) {
        case 'user':
          // Strip tool_reference blocks from tool_result content
          return stripToolReferenceBlocksFromUserMessage(msg)
        case 'assistant':
          // Strip 'caller' field from tool_use blocks
          return stripCallerFieldFromAssistantMessage(msg)
        default:
          return msg
      }
    })
  }

  // Repair tool_use/tool_result pairing mismatches that can occur when resuming
  // remote/teleport sessions. Inserts synthetic error tool_results for orphaned
  // tool_uses and strips orphaned tool_results referencing non-existent tool_uses.
  messagesForAPI = ensureToolResultPairing(messagesForAPI)

  // Strip advisor blocks whenever this request does not carry the advisor,
  // or the server could not process them; otherwise only the ones an earlier
  // advisor_stripped attachment recorded.
  messagesForAPI =
    advisorModel === undefined || options.advisorBlocksStripped
      ? stripAdvisorBlocks(messagesForAPI)
      : stripAdvisorBlocks(messagesForAPI, getAdvisorStrippedMessageIds(messages))

  // Strip excess media items before making the API call.
  // The API rejects requests with >100 media items but returns a confusing error.
  // Rather than erroring (which is hard to recover from in Cowork/CCD), we
  // silently drop the oldest media items to stay within the limit.
  messagesForAPI = stripExcessMediaItems(
    messagesForAPI,
    API_MAX_MEDIA_PER_REQUEST,
  )

  // Instrumentation: Track message count after normalization
  logEvent('tengu_api_after_normalize', {
    postNormalizedMessageCount: messagesForAPI.length,
  })

  // Compute fingerprint from first user message for attribution.
  // Must run BEFORE injecting synthetic messages (e.g. deferred tool names)
  // so the fingerprint reflects the actual user input.
  const fingerprint = computeFingerprintFromMessages(messagesForAPI)

  // When the delta attachment is enabled, deferred tools are announced
  // via persisted deferred_tools_delta attachments instead of this
  // ephemeral prepend (which busts cache whenever the pool changes).
  if (useToolSearch && !isDeferredToolsDeltaEnabled()) {
    const deferredToolList = apiTools.filter(t => deferredToolNames.has(t.name))
    const formattedDeferredToolList =
      formatDeferredToolLines(deferredToolList).join('\n')
    if (formattedDeferredToolList) {
      messagesForAPI = [
        createUserMessage({
          content: `<available-deferred-tools>\n${formattedDeferredToolList}\n</available-deferred-tools>`,
          isMeta: true,
        }),
        ...messagesForAPI,
      ]
    }
  }

  const withSystemPrefix = (prompt: SystemPrompt): SystemPrompt => asSystemPrompt(
    [
      getAttributionHeader(fingerprint),
      getCLISyspromptPrefix({
        isNonInteractive: options.isNonInteractiveSession,
        hasAppendSystemPrompt: options.hasAppendSystemPrompt,
      }),
      ...prompt,
    ].filter(Boolean),
  )

  systemPrompt = withSystemPrefix(systemPrompt)
  // Prepend system prompt block for easy API identification
  logAPIPrefix(systemPrompt)

  let system = buildSystemPromptBlocks(systemPrompt, enablePromptCaching, {
    skipGlobalCacheForSystemPrompt: hasLoadedMcpTools,
    querySource: options.querySource,
  })
  // Build minimal context for detailed tracing (when beta tracing is enabled)
  // Note: The actual new_context message extraction is done in sessionTracing.ts using
  // hash-based tracking per querySource (agent) from the messagesForAPI array
  const extraToolSchemas = [...(options.extraToolSchemas ?? [])]
  if (advisorModel) {
    // Server tools must be in the tools array by API contract. Appended after
    // toolSchemas so toggling /advisor only churns the small suffix, not the
    // cached prefix.
    extraToolSchemas.push({
      type: 'advisor_20260301',
      name: 'advisor',
      model: advisorModel,
      ...(advisorDeferLoading && { defer_loading: true }),
    } as unknown as BetaToolUnion)
  }
  const allTools = [
    ...toolSchemas,
    ...(useToolSearch ? [DEFERRED_TOOL_PLACEHOLDER as BetaToolUnion] : []),
    ...extraToolSchemas,
  ]
  // Consume once because request params are assembled repeatedly for logging and retries.
  const consumedCacheEdits = cachedMCEnabled ? consumePendingCacheEdits() : null
  const consumedPinnedEdits = cachedMCEnabled ? getPinnedCacheEdits() : []
  // Advisor tool changes and stop notices ride as role:"system" turns
  // (no-op without them).
  const messagesWithCacheBreakpoints = splitSystemTurns(addCacheBreakpoints(
    messagesForAPI,
    enablePromptCaching,
    options.querySource,
    cachedMCEnabled &&
      getAPIProvider() === 'firstParty' &&
      options.querySource === 'repl_main_thread',
    consumedCacheEdits,
    consumedPinnedEdits,
    options.skipCacheWrite,
  )) as MessageParam[]
  if (
    enablePromptCaching &&
    getExtendedCacheTtlEnabled(options.querySource) &&
    hasExtendedCacheTtlMarker({
      system,
      messages: messagesWithCacheBreakpoints,
      tools: allTools,
    }) &&
    !betas.includes(EXTENDED_CACHE_TTL_BETA_HEADER)
  ) {
    betas.push(EXTENDED_CACHE_TTL_BETA_HEADER)
  }
  const useBetas = betas.length > 0

  const isFastMode =
    isFastModeEnabled() &&
    isFastModeAvailable() &&
    !isFastModeCooldown() &&
    isFastModeSupportedByModel(options.model) &&
    !!options.fastMode
  const isAnthropicFastMode =
    getAPIProvider() === 'firstParty' && isFastMode

  // Sticky-on latches for dynamic beta headers. Each header, once first
  // sent, keeps being sent for the rest of the session so mid-session
  // toggles don't change the server-side cache key and bust ~50-70K tokens.
  // Latches are cleared on /clear and /compact via clearBetaHeaderLatches().
  // Per-call gates (isAgenticQuery, querySource===repl_main_thread) stay
  // per-call so non-agentic queries keep their own stable header set.

  let afkHeaderLatched = getAfkModeHeaderLatched() === true
  if (feature('TRANSCRIPT_CLASSIFIER')) {
    if (
      !afkHeaderLatched &&
      isAgenticQuery &&
      shouldIncludeFirstPartyOnlyBetas() &&
      (autoModeStateModule?.isAutoModeActive() ?? false)
    ) {
      afkHeaderLatched = true
      setAfkModeHeaderLatched(true)
    }
  }

  let fastModeHeaderLatched = getFastModeHeaderLatched() === true
  if (!fastModeHeaderLatched && isAnthropicFastMode) {
    fastModeHeaderLatched = true
    setFastModeHeaderLatched(true)
  }

  let cacheEditingHeaderLatched = getCacheEditingHeaderLatched() === true
  if (feature('CACHED_MICROCOMPACT')) {
    if (
      !cacheEditingHeaderLatched &&
      cachedMCEnabled &&
      getAPIProvider() === 'firstParty' &&
      options.querySource === 'repl_main_thread'
    ) {
      cacheEditingHeaderLatched = true
      setCacheEditingHeaderLatched(true)
    }
  }

  // Only latch from agentic queries on first-party endpoints so a classifier
  // call doesn't flip context_management mid-turn and custom-named gateway
  // sessions keep historical thinking & prompt cache across resume (2.1.346).
  let thinkingClearLatched = getThinkingClearLatched() === true
  if (
    !thinkingClearLatched &&
    isAgenticQuery &&
    isFirstPartyAnthropicBaseUrl()
  ) {
    const lastCompletion = getLastApiCompletionTimestamp()
    if (
      lastCompletion !== null &&
      Date.now() - lastCompletion > CACHE_TTL_1HOUR_MS
    ) {
      thinkingClearLatched = true
      setThinkingClearLatched(true)
    }
  }

  const effort = options.effortResolved ? options.effortValue : resolveAppliedEffort(options.model, options.effortValue)

  if (feature('PROMPT_CACHE_BREAK_DETECTION')) {
    // Exclude defer_loading tools from the hash -- the API strips them from the
    // prompt, so they never affect the actual cache key. Including them creates
    // false-positive "tool schemas changed" breaks when tools are discovered or
    // MCP servers reconnect.
    const toolsForCacheDetection = allTools.filter(
      t => !('defer_loading' in t && t.defer_loading),
    )
    // Capture everything that could affect the server-side cache key.
    // Pass latched header values (not live state) so break detection
    // reflects what we actually send, not what the user toggled.
    recordPromptState({
      system,
      toolSchemas: toolsForCacheDetection,
      querySource: options.querySource,
      model: options.model,
      agentId: options.agentId,
      fastMode: fastModeHeaderLatched,
      globalCacheStrategy,
      betas,
      autoModeActive: afkHeaderLatched,
      isUsingOverage: currentLimits.isUsingOverage ?? false,
      cachedMCEnabled: cacheEditingHeaderLatched,
      effortValue: effort,
      extraBodyParams: getExtraBodyParams(),
    })
  }

  const newContext: LLMRequestNewContext | undefined = isBetaTracingEnabled()
    ? {
        systemPrompt: systemPrompt.join('\n\n'),
        querySource: options.querySource,
        tools: jsonStringify(allTools),
      }
    : undefined

  // Capture the span so we can pass it to endLLMRequestSpan later
  // This ensures responses are matched to the correct request when multiple requests run in parallel
  const llmSpan = startLLMRequestSpan(
    options.model,
    newContext,
    messagesForAPI,
    isFastMode,
  )

  const startIncludingRetries = options.streamCut?.startedAt ?? Date.now()
  let start = Date.now()
  let sentEffort: EffortValue | undefined
  let attemptNumber = 0
  const attemptStartTimes: number[] = []
  let stream: Stream<BetaRawMessageStreamEvent> | undefined = undefined
  let streamRequestId: string | null | undefined = undefined
  let clientRequestId: string | undefined = undefined
  // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins -- Response is available in Node 18+ and is used by the SDK
  let streamResponse: Response | undefined = undefined
  let cleanupAttemptAbortListener: (() => void) | null = null

  // Release all stream resources to prevent native memory leaks.
  // The Response object holds native TLS/socket buffers that live outside the
  // V8 heap (observed on the Node.js/npm path; see GH #32920), so we must
  // explicitly cancel and release it regardless of how the generator exits.
  function releaseStreamResources(): void {
    cleanupAttemptAbortListener?.()
    cleanupAttemptAbortListener = null
    cleanupStream(stream)
    stream = undefined
    if (streamResponse) {
      streamResponse.body?.cancel().catch(() => {})
      streamResponse = undefined
    }
  }

  // Capture the betas sent in the last API request, including the ones that
  // were dynamically added, so we can log and send it to telemetry.
  let lastRequestBetas: string[] | undefined

  const paramsFromContext = (retryContext: RetryContext) => {
    const betasParams = [...betas]

    // Append 1M beta dynamically for the Sonnet 1M experiment.
    if (
      !betasParams.includes(CONTEXT_1M_BETA_HEADER) &&
      getSonnet1mExpTreatmentEnabled(retryContext.model)
    ) {
      betasParams.push(CONTEXT_1M_BETA_HEADER)
    }

    // For Bedrock, include both model-based betas and dynamically-added tool search header
    const bedrockBetas =
      getAPIProvider() === 'bedrock'
        ? [
            ...getBedrockExtraBodyParamsBetas(retryContext.model),
            ...(toolSearchHeader ? [toolSearchHeader] : []),
          ]
        : []
    const rawExtraBodyParams = getExtraBodyParams(bedrockBetas)

    const outputConfig: BetaOutputConfig = {
      ...((rawExtraBodyParams.output_config as BetaOutputConfig) ?? {}),
    }

    configureEffortParams(
      effort,
      outputConfig,
      rawExtraBodyParams,
      betasParams,
      options.model,
    )

    configureTaskBudgetParams(
      options.taskBudget,
      outputConfig as BetaOutputConfig & { task_budget?: TaskBudgetParam },
      betasParams,
    )

    // Merge outputFormat into extraBodyParams.output_config alongside effort
    // Requires structured-outputs beta header per SDK (see parse() in messages.mjs)
    if (options.outputFormat && !('format' in outputConfig)) {
      outputConfig.format = options.outputFormat as BetaJSONOutputFormat
      // Add beta header if not already present and provider supports it
      if (
        modelSupportsStructuredOutputs(options.model) &&
        !betasParams.includes(STRUCTURED_OUTPUTS_BETA_HEADER)
      ) {
        betasParams.push(STRUCTURED_OUTPUTS_BETA_HEADER)
      }
    }

    // Retry context gets preference because it tries to course correct if we exceed the context window limit
    const maxOutputTokens =
      retryContext?.maxTokensOverride ||
      options.maxOutputTokensOverride ||
      getMaxOutputTokensForModel(options.model)

    const adaptiveOnly = requiresAdaptiveThinkingContract(options.model)
    const alwaysOnAdaptive = requiresAlwaysOnAdaptiveThinking(options.model)
    const manualThinkingBudget = supportsManualThinkingBudget(options.model)
    const rejectsDisabled = rejectsDisabledThinking(options.model)
    const adaptiveDisabled = isEnvTruthy(
      process.env.CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING,
    )
    const mechanical =
      thinkingConfig.type === 'disabled' && thinkingConfig.mechanical === true
    const {
      sanitizedExtraBody: extraBodyParams,
      forcesThinkingOff: extraBodyDisablesThinking,
      extraThinkingOverride,
    } = sanitizeExtraBodyForModel(rawExtraBodyParams, {
      model: options.model,
      querySource: options.querySource,
      toolChoice: options.toolChoice,
      mechanical,
    })
    const thinkingDisabled =
      extraBodyDisablesThinking ||
      thinkingConfig.type === 'disabled' ||
      isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_THINKING) ||
      (adaptiveOnly && adaptiveDisabled)
    const hasThinking =
      !mechanical &&
      !extraBodyDisablesThinking &&
      (alwaysOnAdaptive || rejectsDisabled || !thinkingDisabled)
    let thinking: BetaMessageStreamParams['thinking'] | undefined =
      extraThinkingOverride !== undefined
        ? extraThinkingOverride
        : mechanical
          ? undefined
          : alwaysOnAdaptive || (rejectsDisabled && thinkingDisabled)
            ? { type: 'adaptive' }
            : adaptiveOnly && !hasThinking
              ? { type: 'disabled' }
              : undefined

    // IMPORTANT: Do not change the adaptive-vs-budget thinking selection below
    // without notifying the model launch DRI and research. This is a sensitive
    // setting that can greatly affect model quality and bashing.
    if (
      extraThinkingOverride === undefined &&
      hasThinking &&
      modelSupportsThinking(options.model)
    ) {
      if (
        !adaptiveDisabled &&
        (!manualThinkingBudget || thinkingConfig.type !== 'enabled') &&
        (adaptiveOnly || modelSupportsAdaptiveThinking(options.model))
      ) {
        // For models that support adaptive thinking, always use adaptive
        // thinking without a budget.
        thinking = {
          type: 'adaptive',
        } satisfies BetaMessageStreamParams['thinking']
      } else {
        // For models that do not support adaptive thinking, use the default
        // thinking budget unless explicitly specified.
        let thinkingBudget = getMaxThinkingTokensForModel(options.model)
        if (
          thinkingConfig.type === 'enabled' &&
          thinkingConfig.budgetTokens !== undefined
        ) {
          thinkingBudget = thinkingConfig.budgetTokens
        }
        thinkingBudget = Math.min(maxOutputTokens - 1, thinkingBudget)
        thinking = {
          budget_tokens: thinkingBudget,
          type: 'enabled',
        } satisfies BetaMessageStreamParams['thinking']
      }
      if (
        thinkingConfig.type !== 'disabled' &&
        thinkingConfig.display &&
        modelSupportsThinkingDisplay(options.model)
      ) {
        // 'highlights' is newer than the SDK's display union.
        thinking = {
          ...thinking,
          display: thinkingConfig.display,
        } as BetaMessageStreamParams['thinking']
      }
    }

    // Get API context management strategies if enabled
    const contextManagement = getAPIContextManagement({
      hasThinking,
      isRedactThinkingActive: betasParams.includes(REDACT_THINKING_BETA_HEADER),
      clearAllThinking: thinkingClearLatched,
    })

    const enablePromptCaching =
      options.enablePromptCaching ?? getPromptCachingEnabled(retryContext.model)

    // Fast mode: header is latched session-stable (cache-safe), but
    // `speed='fast'` stays dynamic so cooldown still suppresses the actual
    // fast-mode request without changing the cache key.
    let speed: BetaMessageStreamParams['speed']
    const isFastModeForRetry =
      isFastModeEnabled() &&
      isFastModeAvailable() &&
      !isFastModeCooldown() &&
      isFastModeSupportedByModel(options.model) &&
      !!retryContext.fastMode
    if (isFastModeForRetry) {
      speed = 'fast'
    }
    if (
      getAPIProvider() === 'firstParty' &&
      fastModeHeaderLatched &&
      !betasParams.includes(FAST_MODE_BETA_HEADER)
    ) {
      betasParams.push(FAST_MODE_BETA_HEADER)
    }

    // AFK mode beta: latched once auto mode is first activated. Still gated
    // by isAgenticQuery per-call so classifiers/compaction don't get it.
    if (feature('TRANSCRIPT_CLASSIFIER')) {
      if (
        afkHeaderLatched &&
        shouldIncludeFirstPartyOnlyBetas() &&
        isAgenticQuery &&
        !betasParams.includes(AFK_MODE_BETA_HEADER)
      ) {
        betasParams.push(AFK_MODE_BETA_HEADER)
      }
    }

    // Cache editing beta: header is latched session-stable; useCachedMC
    // (controls cache_edits body behavior) stays live so edits stop when
    // the feature disables but the header doesn't flip.
    if (
      cacheEditingHeaderLatched &&
      getAPIProvider() === 'firstParty' &&
      options.querySource === 'repl_main_thread' &&
      !betasParams.includes(cacheEditingBetaHeader)
    ) {
      betasParams.push(cacheEditingBetaHeader)
      logForDebugging(
        'Cache editing beta header enabled for cached microcompact',
      )
    }

    // New models reject non-default sampling, including internal temperature overrides.
    // Explicit user extra-body parameters are still applied below without rewriting them.
    const temperature = !hasThinking && !adaptiveOnly
      ? (options.temperatureOverride ?? 1)
      : undefined

    lastRequestBetas = betasParams

    return {
      model: normalizeModelStringForAPI(options.model),
      messages: messagesWithCacheBreakpoints,
      ...(openAICompaction && { openai_compaction: openAICompaction }),
      system,
      tools: allTools,
      tool_choice: options.toolChoice,
      ...(useBetas && { betas: betasParams }),
      metadata: getAPIMetadata(),
      max_tokens: maxOutputTokens,
      thinking,
      ...(temperature !== undefined && { temperature }),
      ...(contextManagement &&
        useBetas &&
        betasParams.includes(CONTEXT_MANAGEMENT_BETA_HEADER) && {
          context_management: contextManagement,
        }),
      ...extraBodyParams,
      ...(Object.keys(outputConfig).length > 0 && {
        output_config: outputConfig,
      }),
      ...(speed !== undefined && { speed }),
    }
  }

  // Compose only for actual attempts, not the logging-only params calculation.
  const paramsForAttempt = async (context: RetryContext) => {
    if (options.composeSystemPrompt) {
      const prompt = await options.composeSystemPrompt(
        context.model,
        filteredTools.map(tool => tool.name),
        signal,
      )
      systemPrompt = withSystemPrefix(prompt)
      system = buildSystemPromptBlocks(systemPrompt, enablePromptCaching, {
        skipGlobalCacheForSystemPrompt: hasLoadedMcpTools,
        querySource: options.querySource,
      })
    }
    return paramsFromContext(context)
  }

  // Compute log scalars synchronously so the fire-and-forget .then() closure
  // captures only primitives instead of paramsFromContext's full closure scope
  // (messagesForAPI, system, allTools, betas — the entire request-building
  // context), which would otherwise be pinned until the promise resolves.
  {
    const queryParams = paramsFromContext({
      model: options.model,
      thinkingConfig,
    })
    const logMessagesLength = queryParams.messages.length
    const logBetas = useBetas ? (queryParams.betas ?? []) : []
    const logThinkingType = queryParams.thinking?.type ?? 'disabled'
    const logEffortValue = queryParams.output_config?.effort
    void options.getToolPermissionContext().then(permissionContext => {
      logAPIQuery({
        model: options.model,
        messagesLength: logMessagesLength,
        temperature: options.temperatureOverride ?? 1,
        betas: logBetas,
        permissionMode: permissionContext.mode,
        querySource: options.querySource,
        queryTracking: options.queryTracking,
        thinkingType: logThinkingType,
        effortValue: logEffortValue,
        fastMode: isFastMode,
        previousRequestId,
      })
    })
  }

  const newMessages: AssistantMessage[] = []
  let ttftMs = 0
  let thinkingDisplay: string | undefined
  // Official 2.1.329: when the first attempt's request was dispatched, carried
  // on message_start for the result's time_to_request_ms.
  let requestSentAt: number | undefined
  let partialMessage: BetaMessage | undefined = undefined
  const contentBlocks: (BetaContentBlock | ConnectorTextBlock)[] = []
  const stoppedBlockIndexes = new Set<number>()
  const initialThinkingBlockIndexes = new Set<number>()
  let usage: NonNullableUsage = EMPTY_USAGE
  let costUSD = 0
  let usageBilled = false
  let attemptApiRequestLogged = false
  let reachedNormalCompletion = false
  // A subagent's requests, and side work run inside its context, are its own spend.
  const creditedAgentId = options.agentId ?? getAgentContext()?.agentId
  const agentCredit = (answeredModel: string | undefined) =>
    creditedAgentId === undefined ? undefined : { agentId: creditedAgentId, answeredModel }
  const isAgentLoopRequest =
    options.querySource.startsWith('repl_main_thread') ||
    options.querySource.startsWith('agent:') ||
    options.querySource === 'sdk'
  // Like official 2.1.349: a request cut before message_delta (abort, dropped
  // stream, retry) already read its prompt and wrote what streamed, so it is
  // billed once with its own api_request event and request_status, without
  // carrying its cost into a subsequent retry's cost_usd.
  const billCutRequest = (statusHint?: Exclude<ApiRequestStatus, 'success'>) => {
    if (!partialMessage || usageBilled) return
    usageBilled = true
    const streamed = contentBlocks
      .map(block =>
        block?.type === 'text'
          ? block.text
          : block?.type === 'thinking'
            ? block.thinking
            : block?.type === 'tool_use' || block?.type === 'server_tool_use'
              ? block.name + (typeof block.input === 'string' ? block.input : jsonStringify(block.input))
              : '',
      )
      .join('')
    const cutUsage: NonNullableUsage = {
      ...usage,
      output_tokens: Math.max(
        usage.output_tokens,
        roughTokenCountEstimation(streamed, bytesPerTokenForModel(options.model)),
      ),
    }
    const cutCostUSD = addToTotalSessionCost(
      // @ts-ignore - recovered code
      calculateUSDCost(resolvedModel, cutUsage),
      cutUsage,
      options.model,
      agentCredit(partialMessage.model),
    )
    const requestStatus: ApiRequestStatus =
      statusHint ?? (signal.aborted ? 'interrupted' : 'error')
    logOTelApiRequestEvent({
      model: partialMessage.model || options.model,
      usage: cutUsage,
      costUSD: cutCostUSD,
      durationMs: Date.now() - start,
      fastMode: isFastModeRequest,
      requestStatus,
      querySource: options.querySource,
    })
    attemptApiRequestLogged = true
  }
  let stopReason: BetaStopReason | null = null
  let didFallBackToNonStreaming = false
  let streamedAgain = false
  let fallbackMessage: AssistantMessage | undefined
  let maxOutputTokens = 0
  let responseHeaders: globalThis.Headers | undefined = undefined
  let research: unknown = undefined
  let isFastModeRequest = isFastMode // Keep separate state as it may change if falling back
  let isAdvisorInProgress = false

  try {
    queryCheckpoint('query_client_creation_start')
    const generator = withRetry(
      () =>
        getAnthropicClient({
          maxRetries: 0, // Disabled auto-retry in favor of manual implementation
          model: options.model,
          fetchOverride: options.fetchOverride,
          source: options.querySource,
          openAITurnScope: options.openAITurnScope,
        }),
      async (anthropic, attempt, context) => {
        if (attempt > 1 && !attemptApiRequestLogged) {
          logOTelApiRequestEvent({
            model: options.model,
            usage: EMPTY_USAGE,
            costUSD: 0,
            durationMs: Date.now() - start,
            fastMode: isFastModeRequest,
            requestStatus: 'retried',
            querySource: options.querySource,
          })
        }
        attemptNumber = attempt
        costUSD = 0
        attemptApiRequestLogged = false
        isFastModeRequest = context.fastMode ?? false
        start = Date.now()
        attemptStartTimes.push(start)
        // Client has been created by withRetry's getClient() call. This fires
        // once per attempt; on retries the client is usually cached (withRetry
        // only calls getClient() again after auth errors), so the delta from
        // client_creation_start is meaningful on attempt 1.
        queryCheckpoint('query_client_creation_end')

        const params = await paramsForAttempt(context)
        sentEffort = params.output_config?.effort as EffortValue | undefined
        captureAPIRequest(params, options.querySource) // Capture for bug reports
        thinkingDisplay = thinkingDisplayOf(params.thinking)

        maxOutputTokens = params.max_tokens

        // Fire immediately before the fetch is dispatched. .withResponse() below
        // awaits until response headers arrive, so this MUST be before the await
        // or the "Network TTFB" phase measurement is wrong.
        queryCheckpoint('query_api_request_sent')
        if (!options.agentId) {
          headlessProfilerCheckpoint('api_request_sent')
          if (attempt === 1) requestSentAt ??= Date.now()
        }

        // Generate and track client request ID so timeouts (which return no
        // server request ID) can still be correlated with server logs.
        // First-party only — 3P providers don't log it (inc-4029 class).
        clientRequestId =
          getAPIProvider() === 'firstParty' && isFirstPartyAnthropicBaseUrl()
            ? randomUUID()
            : undefined

        // Official 2.1.347: cap wait for first response on custom base URLs,
        // gateways, Bedrock, Vertex and Foundry at 5 minutes (configurable via
        // CLAUDE_STREAM_IDLE_TIMEOUT_MS), even when proxies buffer headers.
        const firstResponseWatchdog = getStreamIdleWatchdogConfig()
        const enforceFirstResponseTimeout =
          firstResponseWatchdog.enabled &&
          (!isFirstPartyAnthropicBaseUrl() || getAPIProvider() !== 'firstParty')
        let firstResponseTimedOut = false
        let firstResponseTimer: ReturnType<typeof setTimeout> | null = null
        const attemptAbort = enforceFirstResponseTimeout
          ? new AbortController()
          : null
        const onOuterAbort = () => attemptAbort?.abort(signal.reason)
        cleanupAttemptAbortListener?.()
        cleanupAttemptAbortListener = null
        if (attemptAbort) {
          if (signal.aborted) {
            attemptAbort.abort(signal.reason)
          } else {
            signal.addEventListener('abort', onOuterAbort, { once: true })
            cleanupAttemptAbortListener = () =>
              signal.removeEventListener('abort', onOuterAbort)
            firstResponseTimer = setTimeout(() => {
              firstResponseTimedOut = true
              logForDebugging(
                `Streaming first-response timeout: no response received for ${firstResponseWatchdog.idleTimeoutMs / 1000}s`,
                { level: 'error' },
              )
              attemptAbort.abort()
            }, firstResponseWatchdog.idleTimeoutMs)
          }
        }

        try {
          // Use raw stream instead of BetaMessageStream to avoid O(n²) partial JSON parsing
          // BetaMessageStream calls partialParse() on every input_json_delta, which we don't need
          // since we handle tool input accumulation ourselves
          // biome-ignore lint/plugin: main conversation loop handles attribution separately
          const result = await anthropic.beta.messages
            .create(
              { ...params, stream: true },
              {
                signal: attemptAbort ? attemptAbort.signal : signal,
                ...(clientRequestId && {
                  headers: { [CLIENT_REQUEST_ID_HEADER]: clientRequestId },
                }),
              },
            )
            .withResponse()
          queryCheckpoint('query_response_headers_received')
          streamRequestId = result.request_id
          streamResponse = result.response
          return result.data
        } catch (err) {
          cleanupAttemptAbortListener?.()
          cleanupAttemptAbortListener = null
          if (firstResponseTimedOut && !signal.aborted) {
            throw new APIConnectionTimeoutError({
              message: `Request timed out waiting for first response (${firstResponseWatchdog.idleTimeoutMs / 1000}s; set CLAUDE_STREAM_IDLE_TIMEOUT_MS to wait longer)`,
            })
          }
          throw err
        } finally {
          if (firstResponseTimer !== null) {
            clearTimeout(firstResponseTimer)
          }
        }
      },
      {
        model: options.model,
        fallbackModel: options.fallbackModel,
        thinkingConfig,
        ...(isFastModeEnabled() ? { fastMode: isFastMode } : false),
        signal,
        querySource: options.querySource,
        maxRetries: options.maxRetries,
      },
    )

    let e
    do {
      e = await generator.next()

      // yield API error messages (the stream has a 'controller' property, error messages don't)
      if (!('controller' in e.value)) {
        yield e.value
      }
    } while (!e.done)
    stream = e.value as Stream<BetaRawMessageStreamEvent>

    // reset state
    newMessages.length = 0
    ttftMs = 0
    partialMessage = undefined
    contentBlocks.length = 0
    stoppedBlockIndexes.clear()
    usage = EMPTY_USAGE
    usageBilled = false
    stopReason = null
    isAdvisorInProgress = false

    // Streaming idle timeout watchdog: abort the stream if no chunks arrive
    // for STREAM_IDLE_TIMEOUT_MS. Unlike the stall detection below (which only
    // fires when the *next* chunk arrives), this uses setTimeout to actively
    // kill hung streams. Without this, a silently dropped connection can hang
    // the session indefinitely since the SDK's request timeout only covers the
    // initial fetch(), not the streaming body.
    const {
      enabled: streamWatchdogEnabled,
      idleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
    } = getStreamIdleWatchdogConfig()
    const STREAM_IDLE_WARNING_MS = STREAM_IDLE_TIMEOUT_MS / 2
    let streamIdleAborted = false
    // performance.now() snapshot when watchdog fires, for measuring abort propagation delay
    let streamWatchdogFiredAt: number | null = null
    let streamIdleWarningTimer: ReturnType<typeof setTimeout> | null = null
    let streamIdleTimer: ReturnType<typeof setTimeout> | null = null
    function clearStreamIdleTimers(): void {
      if (streamIdleWarningTimer !== null) {
        clearTimeout(streamIdleWarningTimer)
        streamIdleWarningTimer = null
      }
      if (streamIdleTimer !== null) {
        clearTimeout(streamIdleTimer)
        streamIdleTimer = null
      }
    }
    function resetStreamIdleTimer(): void {
      clearStreamIdleTimers()
      if (!streamWatchdogEnabled) {
        return
      }
      streamIdleWarningTimer = setTimeout(
        warnMs => {
          logForDebugging(
            `Streaming idle warning: no chunks received for ${warnMs / 1000}s`,
            { level: 'warn' },
          )
          logForDiagnosticsNoPII('warn', 'cli_streaming_idle_warning')
        },
        STREAM_IDLE_WARNING_MS,
        STREAM_IDLE_WARNING_MS,
      )
      streamIdleTimer = setTimeout(() => {
        streamIdleAborted = true
        streamWatchdogFiredAt = performance.now()
        logForDebugging(
          `Streaming idle timeout: no chunks received for ${STREAM_IDLE_TIMEOUT_MS / 1000}s, aborting stream`,
          { level: 'error' },
        )
        logForDiagnosticsNoPII('error', 'cli_streaming_idle_timeout')
        logEvent('tengu_streaming_idle_timeout', {
          model:
            options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          request_id: (streamRequestId ??
            'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          timeout_ms: STREAM_IDLE_TIMEOUT_MS,
        })
        releaseStreamResources()
      }, STREAM_IDLE_TIMEOUT_MS)
    }
    resetStreamIdleTimer()

    startSessionActivity('api_call')
    try {
      // stream in and accumulate state
      let isFirstChunk = true
      let lastEventTime: number | null = null // Set after first chunk to avoid measuring TTFB as a stall
      const STALL_THRESHOLD_MS = 30_000 // 30 seconds
      let totalStallTime = 0
      let stallCount = 0

      for await (const part of stream) {
        resetStreamIdleTimer()
        const now = Date.now()

        // Detect and log streaming stalls (only after first event to avoid counting TTFB)
        if (lastEventTime !== null) {
          const timeSinceLastEvent = now - lastEventTime
          if (timeSinceLastEvent > STALL_THRESHOLD_MS) {
            stallCount++
            totalStallTime += timeSinceLastEvent
            logForDebugging(
              `Streaming stall detected: ${(timeSinceLastEvent / 1000).toFixed(1)}s gap between events (stall #${stallCount})`,
              { level: 'warn' },
            )
            logEvent('tengu_streaming_stall', {
              stall_duration_ms: timeSinceLastEvent,
              stall_count: stallCount,
              total_stall_time_ms: totalStallTime,
              event_type:
                part.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              model:
                options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              request_id: (streamRequestId ??
                'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            })
          }
        }
        lastEventTime = now

        if (isFirstChunk) {
          logForDebugging('Stream started - received first chunk')
          queryCheckpoint('query_first_chunk_received')
          if (!options.agentId) {
            headlessProfilerCheckpoint('first_chunk')
          }
          endQueryProfile()
          isFirstChunk = false
        }

        switch (part.type) {
          case 'message_start': {
            partialMessage = part.message?.id
              ? part.message
              : ({
                  ...part.message,
                  id: `msg_${randomUUID()}`,
                } as BetaMessage)
            ttftMs = Date.now() - start
            usage = updateUsage(usage, part.message?.usage)
            if (options.agentId && isAgentLoopRequest)
              recordAgentRequest(options.agentId, {
                at: start,
                model: part.message?.model || options.model,
                effort: sentEffort,
                usage: part.message?.usage,
              })
            // Capture research from message_start if available (internal only).
            // Always overwrite with the latest value.
            if (
              isAnt() &&
              'research' in (part.message as unknown as Record<string, unknown>)
            ) {
              research = (part.message as unknown as Record<string, unknown>)
                .research
            }
            break
          }
          case 'content_block_start':
            switch (part.content_block.type) {
              case 'tool_use': {
                // Compatible gateways may send the entire tool input object at
                // once in content_block_start without subsequent input_json_delta
                // chunks (official 2.1.352, anthropics/claude-code#117301).
                // Preserve a non-empty initial input unless real delta JSON arrives.
                const rawInput = part.content_block.input as unknown
                const hasInitialObject =
                  rawInput !== null &&
                  typeof rawInput === 'object' &&
                  !Array.isArray(rawInput) &&
                  Object.keys(rawInput).length > 0
                const initialInput =
                  typeof rawInput === 'string' && rawInput.length > 0
                    ? rawInput
                    : hasInitialObject
                      ? rawInput
                      : ''
                contentBlocks[part.index] = {
                  ...part.content_block,
                  input: initialInput,
                }
                break
              }
              case 'server_tool_use': {
                const rawInput = part.content_block.input as unknown
                const hasInitialObject =
                  rawInput !== null &&
                  typeof rawInput === 'object' &&
                  !Array.isArray(rawInput) &&
                  Object.keys(rawInput).length > 0
                const initialInput =
                  typeof rawInput === 'string' && rawInput.length > 0
                    ? rawInput
                    : hasInitialObject
                      ? rawInput
                      : ''
                contentBlocks[part.index] = {
                  ...part.content_block,
                  input: initialInput as { [key: string]: unknown },
                }
                if ((part.content_block.name as string) === 'advisor') {
                  isAdvisorInProgress = true
                  logForDebugging(`[AdvisorTool] Advisor tool called`)
                  logEvent('tengu_advisor_tool_call', {
                    model:
                      options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    advisor_model: (advisorModel ??
                      'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                  })
                }
                break
              }
              case 'text':
                contentBlocks[part.index] = {
                  ...part.content_block,
                  // awkwardly, the sdk sometimes returns text as part of a
                  // content_block_start message, then returns the same text
                  // again in a content_block_delta message. we ignore it here
                  // since there doesn't seem to be a way to detect when a
                  // content_block_delta message duplicates the text.
                  text: '',
                }
                break
              case 'thinking': {
                const initialThinking =
                  typeof part.content_block.thinking === 'string'
                    ? part.content_block.thinking
                    : ''
                const initialSignature =
                  typeof part.content_block.signature === 'string'
                    ? part.content_block.signature
                    : ''
                if (initialThinking.length > 0) {
                  initialThinkingBlockIndexes.add(part.index)
                }
                contentBlocks[part.index] = {
                  ...part.content_block,
                  thinking: initialThinking,
                  // initialize signature to ensure field exists even if signature_delta never arrives
                  signature: initialSignature,
                }
                break
              }
              default:
                // even more awkwardly, the sdk mutates the contents of text blocks
                // as it works. we want the blocks to be immutable, so that we can
                // accumulate state ourselves.
                contentBlocks[part.index] = { ...part.content_block }
                if (
                  (part.content_block.type as string) === 'advisor_tool_result'
                ) {
                  isAdvisorInProgress = false
                  logForDebugging(`[AdvisorTool] Advisor tool result received`)
                  const errorCode = getAdvisorErrorCode(part.content_block)
                  const eventModels = {
                    model:
                      options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    advisor_model: (advisorModel ??
                      'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    query_source:
                      options.querySource as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                  }
                  if (errorCode !== undefined) {
                    logForDebugging(
                      `[AdvisorTool] Advisor tool result error: ${errorCode}`,
                    )
                    logEvent('tengu_advisor_tool_error', {
                      ...eventModels,
                      error_code:
                        errorCode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    })
                  } else {
                    const stopReason = (
                      part.content_block as { content?: { stop_reason?: unknown } }
                    ).content?.stop_reason
                    logEvent('tengu_advisor_tool_result', {
                      ...eventModels,
                      stop_reason: (typeof stopReason === 'string'
                        ? stopReason
                        : 'none') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    })
                  }
                }
                break
            }
            break
          case 'content_block_delta': {
            const contentBlock = contentBlocks[part.index]
            const delta = part.delta as typeof part.delta | ConnectorTextDelta
            if (!contentBlock) {
              logEvent('tengu_streaming_error', {
                error_type:
                  'content_block_not_found_delta' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                part_type:
                  part.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                part_index: part.index,
              })
              throw new RangeError('Content block not found')
            }
            if (
              feature('CONNECTOR_TEXT') &&
              delta.type === 'connector_text_delta'
            ) {
              if (contentBlock.type !== 'connector_text') {
                logEvent('tengu_streaming_error', {
                  error_type:
                    'content_block_type_mismatch_connector_text' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                  expected_type:
                    'connector_text' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                  actual_type:
                    contentBlock.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                })
                throw new Error('Content block is not a connector_text block')
              }
              contentBlock.connector_text += delta.connector_text
            } else {
              switch (delta.type) {
                case 'citations_delta':
                  // TODO: handle citations
                  break
                case 'input_json_delta':
                  if (
                    contentBlock.type !== 'tool_use' &&
                    contentBlock.type !== 'server_tool_use'
                  ) {
                    logEvent('tengu_streaming_error', {
                      error_type:
                        'content_block_type_mismatch_input_json' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                      expected_type:
                        'tool_use' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                      actual_type:
                        contentBlock.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    })
                    throw new Error('Content block is not a input_json block')
                  }
                  if (typeof contentBlock.input !== 'string') {
                    if (
                      contentBlock.input !== null &&
                      typeof contentBlock.input === 'object' &&
                      !Array.isArray(contentBlock.input)
                    ) {
                      if (!delta.partial_json) {
                        break
                      }
                      contentBlock.input = delta.partial_json
                      break
                    }
                    logEvent('tengu_streaming_error', {
                      error_type:
                        'content_block_input_not_string' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                      input_type:
                        typeof contentBlock.input as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    })
                    throw new Error('Content block input is not a string')
                  }
                  contentBlock.input += delta.partial_json
                  break
                case 'text_delta':
                  if (contentBlock.type !== 'text') {
                    logEvent('tengu_streaming_error', {
                      error_type:
                        'content_block_type_mismatch_text' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                      expected_type:
                        'text' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                      actual_type:
                        contentBlock.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    })
                    throw new Error('Content block is not a text block')
                  }
                  contentBlock.text += delta.text
                  break
                case 'signature_delta':
                  if (
                    feature('CONNECTOR_TEXT') &&
                    contentBlock.type === 'connector_text'
                  ) {
                    contentBlock.signature = delta.signature
                    break
                  }
                  if (contentBlock.type !== 'thinking') {
                    logEvent('tengu_streaming_error', {
                      error_type:
                        'content_block_type_mismatch_thinking_signature' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                      expected_type:
                        'thinking' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                      actual_type:
                        contentBlock.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    })
                    throw new Error('Content block is not a thinking block')
                  }
                  contentBlock.signature = delta.signature
                  break
                case 'thinking_delta':
                  if (contentBlock.type !== 'thinking') {
                    logEvent('tengu_streaming_error', {
                      error_type:
                        'content_block_type_mismatch_thinking_delta' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                      expected_type:
                        'thinking' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                      actual_type:
                        contentBlock.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                    })
                    throw new Error('Content block is not a thinking block')
                  }
                  if (initialThinkingBlockIndexes.delete(part.index)) {
                    contentBlock.thinking = delta.thinking
                  } else {
                    contentBlock.thinking += delta.thinking
                  }
                  break
              }
            }
            // Capture research from content_block_delta if available (internal only).
            // Always overwrite with the latest value.
            if (isAnt() && 'research' in part) {
              research = (part as { research: unknown }).research
            }
            break
          }
          case 'content_block_stop': {
            const contentBlock = contentBlocks[part.index]
            if (!contentBlock) {
              logEvent('tengu_streaming_error', {
                error_type:
                  'content_block_not_found_stop' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                part_type:
                  part.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                part_index: part.index,
              })
              throw new RangeError('Content block not found')
            }
            if (!partialMessage) {
              logEvent('tengu_streaming_error', {
                error_type:
                  'partial_message_not_found' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                part_type:
                  part.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              })
              throw new Error('Message not found')
            }
            stoppedBlockIndexes.add(part.index)
            const blockDisplay = blockThinkingDisplay(contentBlock, thinkingDisplay)
            const m: AssistantMessage = {
              message: {
                ...partialMessage,
                // @ts-ignore - recovered code
                content: normalizeContentFromAPI(
                  [contentBlock] as BetaContentBlock[],
                  tools,
                  options.agentId,
                ),
              },
              requestId: streamRequestId ?? undefined,
              type: 'assistant',
              uuid: randomUUID(),
              timestamp: new Date().toISOString(),
              requestedModel: options.model,
              ...(isAnt() &&
                research !== undefined && { research }),
              ...(advisorModel && { advisorModel }),
              ...(blockDisplay !== undefined && { thinkingDisplay: blockDisplay }),
            }
            newMessages.push(m)
            yield m
            break
          }
          case 'message_delta': {
            usage = updateUsage(usage, part.usage)
            // Capture research from message_delta if available (internal only).
            // Always overwrite with the latest value. Also write back to
            // already-yielded messages since message_delta arrives after
            // content_block_stop.
            if (
              isAnt() &&
              'research' in (part as unknown as Record<string, unknown>)
            ) {
              research = (part as unknown as Record<string, unknown>).research
              for (const msg of newMessages) {
                // @ts-ignore - recovered code
                msg.research = research
              }
            }

            // Write final usage and stop_reason back to the last yielded
            // message. Messages are created at content_block_stop from
            // partialMessage, which was set at message_start before any tokens
            // were generated (output_tokens: 0, stop_reason: null).
            // message_delta arrives after content_block_stop with the real
            // values.
            //
            // IMPORTANT: Use direct property mutation, not object replacement.
            // The transcript write queue holds a reference to message.message
            // and serializes it lazily (100ms flush interval). Object
            // replacement ({ ...lastMsg.message, usage }) would disconnect
            // the queued reference; direct mutation ensures the transcript
            // captures the final values.
            stopReason = part.delta.stop_reason

            const lastMsg = newMessages.at(-1)
            if (lastMsg) {
              lastMsg.message.usage = usage
              lastMsg.message.stop_reason = stopReason
            }

            // Update cost (strictly this attempt's cost; earlier cut attempts
            // already logged their own api_request event via billCutRequest).
            usageBilled = true
            // @ts-ignore - recovered code
            const costUSDForPart = calculateUSDCost(resolvedModel, usage)
            costUSD = addToTotalSessionCost(
              costUSDForPart,
              // @ts-ignore - recovered code
              usage,
              options.model,
              agentCredit(partialMessage?.model),
            )

            const refusalMessage = getErrorMessageIfRefusal(
              part.delta.stop_reason,
              options.model,
              partialMessage?.id,
              (part.delta as { stop_details?: { category?: string | null; explanation?: string | null } | null }).stop_details,
              streamRequestId,
            )
            if (refusalMessage) {
              yield refusalMessage
            }

            if (stopReason === 'max_tokens') {
              logEvent('tengu_max_tokens_reached', {
                max_tokens: maxOutputTokens,
              })
              yield createAssistantAPIErrorMessage({
                content: `${API_ERROR_MESSAGE_PREFIX}: Claude's response exceeded the ${
                  maxOutputTokens
                } output token maximum. To configure this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable.`,
                // @ts-ignore - recovered code
                apiError: 'max_output_tokens',
                error: 'max_output_tokens',
              })
            }

            if (stopReason === 'model_context_window_exceeded') {
              logEvent('tengu_context_window_exceeded', {
                max_tokens: maxOutputTokens,
                output_tokens: usage.output_tokens,
              })
              // Reuse the max_output_tokens recovery path — from the model's
              // perspective, both mean "response was cut off, continue from
              // where you left off."
              yield createAssistantAPIErrorMessage({
                content: `${API_ERROR_MESSAGE_PREFIX}: The model has reached its context window limit.`,
                // @ts-ignore - recovered code
                apiError: 'max_output_tokens',
                error: 'max_output_tokens',
              })
            }
            break
          }
          case 'message_stop':
            break
        }

        const display = streamEventThinkingDisplay(part, thinkingDisplay)
        yield {
          type: 'stream_event',
          event: part,
          ...(part.type === 'message_start'
            ? { ttftMs, ...(requestSentAt !== undefined && { requestSentAtMs: requestSentAt }) }
            : undefined),
          ...(display !== undefined ? { thinkingDisplay: display } : undefined),
        }
      }
      // Clear the idle timeout watchdog now that the stream loop has exited
      clearStreamIdleTimers()

      // If the stream was aborted by our idle timeout watchdog, fall back to
      // non-streaming retry rather than treating it as a completed stream.
      if (streamIdleAborted) {
        // Instrumentation: proves the for-await exited after the watchdog fired
        // (vs. hung forever). exit_delay_ms measures abort propagation latency:
        // 0-10ms = abort worked; >>1000ms = something else woke the loop.
        const exitDelayMs =
          streamWatchdogFiredAt !== null
            ? Math.round(performance.now() - streamWatchdogFiredAt)
            : -1
        logForDiagnosticsNoPII(
          'info',
          'cli_stream_loop_exited_after_watchdog_clean',
        )
        logEvent('tengu_stream_loop_exited_after_watchdog', {
          request_id: (streamRequestId ??
            'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          exit_delay_ms: exitDelayMs,
          exit_path:
            'clean' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          model:
            options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        })
        // Prevent double-emit: this throw lands in the catch block below,
        // whose exit_path='error' probe guards on streamWatchdogFiredAt.
        streamWatchdogFiredAt = null
        throw new Error('Stream idle timeout - no chunks received')
      }

      // Detect when the stream completed without producing any assistant messages.
      // This covers two proxy failure modes:
      // 1. No events at all (!partialMessage): proxy returned 200 with non-SSE body
      // 2. Partial events (partialMessage set but no content blocks completed AND
      //    no stop_reason received): proxy returned message_start but stream ended
      //    before content_block_stop and before message_delta with stop_reason
      // BetaMessageStream had the first check in _endRequest() but the raw Stream
      // does not - without it the generator silently returns no assistant messages,
      // causing "Execution error" in -p mode.
      // Note: We must check stopReason to avoid false positives. For example, with
      // structured output (--json-schema), the model calls a StructuredOutput tool
      // on turn 1, then on turn 2 responds with end_turn and no content blocks.
      // That's a legitimate empty response, not an incomplete stream.
      if (!partialMessage || (newMessages.length === 0 && !stopReason)) {
        logForDebugging(
          !partialMessage
            ? 'Stream completed without receiving message_start event - triggering non-streaming fallback'
            : 'Stream completed with message_start but no content blocks completed - triggering non-streaming fallback',
          { level: 'error' },
        )
        logEvent('tengu_stream_no_events', {
          model:
            options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          request_id: (streamRequestId ??
            'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        })
        throw new Error('Stream ended without receiving any events')
      }

      // Log summary if any stalls occurred during streaming
      if (stallCount > 0) {
        logForDebugging(
          `Streaming completed with ${stallCount} stall(s), total stall time: ${(totalStallTime / 1000).toFixed(1)}s`,
          { level: 'warn' },
        )
        logEvent('tengu_streaming_stall_summary', {
          stall_count: stallCount,
          total_stall_time_ms: totalStallTime,
          model:
            options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          request_id: (streamRequestId ??
            'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        })
      }

      if (
        !options.agentId &&
        (options.querySource.startsWith('repl_main_thread') ||
          options.querySource === 'sdk')
      ) {
        recordMainThreadCacheUsage(
          usage,
          should1hCacheTTL(options.querySource) ? '1h' : '5m',
        )
      }

      // Check if the cache actually broke based on response tokens
      if (feature('PROMPT_CACHE_BREAK_DETECTION')) {
        void checkResponseForCacheBreak(
          options.querySource,
          usage.cache_read_input_tokens,
          usage.cache_creation_input_tokens,
          messages,
          options.agentId,
          streamRequestId,
        )
      }

      // Process fallback percentage header and quota status if available
      // streamResponse is set when the stream is created in the withRetry callback above
      // TypeScript's control flow analysis can't track that streamResponse is set in the callback
      // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
      const resp = streamResponse as unknown as Response | undefined
      if (resp) {
        extractQuotaStatusFromHeaders(resp.headers)
        // Store headers for gateway detection
        responseHeaders = resp.headers
      }
      reachedNormalCompletion = true
    } catch (streamingError) {
      // Clear the idle timeout watchdog on error path too
      clearStreamIdleTimers()
      const connectionDropped =
        extractConnectionErrorDetails(streamingError) !== null
      // Like official: an error the API itself sent down the stream is not billed.
      if (streamingError instanceof APIError && !connectionDropped) {
        usageBilled = true
      }
      const isUserAbort =
        signal.aborted ||
        (streamingError instanceof APIUserAbortError && signal.aborted)
      const hasYieldedToolUse = newMessages.some(m =>
        m.message.content.some(block => block.type === 'tool_use'),
      )
      const fallbackDisabled =
        isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK) ||
        getFeatureValue_CACHED_MAY_BE_STALE(
          'tengu_disable_streaming_to_non_streaming_fallback',
          false,
        )
      const maxRetriesForCut = options.maxRetries ?? getDefaultMaxRetries()
      const willRetryStreamOrFallback =
        !isUserAbort &&
        !hasYieldedToolUse &&
        !(streamingError instanceof APIUserAbortError) &&
        ((connectionDropped &&
          newMessages.length === 0 &&
          attemptNumber <= maxRetriesForCut) ||
          !fallbackDisabled)
      billCutRequest(
        isUserAbort
          ? 'interrupted'
          : willRetryStreamOrFallback
            ? 'retried'
            : 'error',
      )

      // Instrumentation: if the watchdog had already fired and the for-await
      // threw (rather than exiting cleanly), record that the loop DID exit and
      // how long after the watchdog. Distinguishes true hangs from error exits.
      if (streamIdleAborted && streamWatchdogFiredAt !== null) {
        const exitDelayMs = Math.round(
          performance.now() - streamWatchdogFiredAt,
        )
        logForDiagnosticsNoPII(
          'info',
          'cli_stream_loop_exited_after_watchdog_error',
        )
        logEvent('tengu_stream_loop_exited_after_watchdog', {
          request_id: (streamRequestId ??
            'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          exit_delay_ms: exitDelayMs,
          exit_path:
            'error' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          error_name:
            streamingError instanceof Error
              ? (streamingError.name as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS)
              : ('unknown' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS),
          model:
            options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        })
      }

      // Send-now cuts the reply to deliver a queued message. Like official,
      // keep the text the model already wrote so the next request carries it.
      // Headless has no streaming-text row to keep the reply from, so like
      // official every abort of an sdk request keeps it.
      const partialText = signal.aborted && (signal.reason === 'interrupt' || options.querySource === 'sdk') && partialMessage
        ? contentBlocks.filter((block, index): block is BetaTextBlock =>
            !stoppedBlockIndexes.has(index) && block?.type === 'text' && block.text.trim() !== '')
        : []
      if (partialMessage && partialText.length > 0) {
        const m: AssistantMessage = {
          message: {
            ...partialMessage,
            content: partialText.map(block => ({ type: 'text' as const, text: block.text })),
          },
          requestId: streamRequestId ?? undefined,
          type: 'assistant',
          uuid: randomUUID(),
          timestamp: new Date().toISOString(),
          requestedModel: options.model,
          ...(advisorModel && { advisorModel }),
        }
        newMessages.push(m)
        yield m
      }

      // A provider that is not the Anthropic SDK (OpenAI compat) rejects an aborted request
      // with the signal's reason, not APIUserAbortError: it is still the user's abort, not a
      // reason to retry without streaming (whose own retry then logs the abort as an error).
      if (signal.aborted && !(streamingError instanceof APIUserAbortError)) {
        logForDebugging(`Streaming aborted by user: ${errorMessage(streamingError)}`)
        throw new APIUserAbortError()
      }
      if (streamingError instanceof APIUserAbortError) {
        // Check if the abort signal was triggered by the user (ESC key)
        // If the signal is aborted, it's a user-initiated abort
        // If not, it's likely a timeout from the SDK
        if (signal.aborted) {
          // This is a real user abort (ESC key was pressed)
          logForDebugging(
            `Streaming aborted by user: ${errorMessage(streamingError)}`,
          )

          if (isAdvisorInProgress) {
            logEvent('tengu_advisor_tool_interrupted', {
              model:
                options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              advisor_model: (advisorModel ??
                'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            })
          }
          throw streamingError
        } else {
          // The SDK threw APIUserAbortError but our signal wasn't aborted
          // This means it's a timeout from the SDK's internal timeout
          logForDebugging(
            `Streaming timeout (SDK abort): ${streamingError.message}`,
            { level: 'error' },
          )
          // Throw a more specific error for timeout
          throw new APIConnectionTimeoutError({ message: 'Request timed out' })
        }
      }

      // A tool_use that already streamed may already be running (streaming tool
      // execution), and a non-streaming retry would return it again and run it a
      // second time. Like official, keep the partial response and say it was cut.
      if (hasYieldedToolUse) {
        if (!attemptApiRequestLogged) {
          logOTelApiRequestEvent({
            model: partialMessage?.model || options.model,
            usage: EMPTY_USAGE,
            costUSD: 0,
            durationMs: Date.now() - start,
            fastMode: isFastModeRequest,
            requestStatus: 'error',
            querySource: options.querySource,
          })
          attemptApiRequestLogged = true
        }
        logForDebugging(
          `Stream error after ${newMessages.length} block(s) yielded, finalizing partial response: ${errorMessage(streamingError)}`,
          { level: 'warn' },
        )
        stopReason = 'tool_use'
        for (const m of newMessages) m.message.stop_reason = stopReason
        yield createAssistantAPIErrorMessage({
          content: `${API_ERROR_MESSAGE_PREFIX}: Connection lost mid-response. The response above may be incomplete.`,
          error: 'server_error',
        })
        return
      }

      // When the flag is enabled, skip the non-streaming fallback and let the
      // error propagate to withRetry. The mid-stream fallback causes double tool
      // execution when streaming tool execution is active: the partial stream
      // starts a tool, then the non-streaming retry produces the same tool_use
      // and runs it again. See inc-4258.
      const disableFallback = fallbackDisabled

      // Like official: a connection that drops before any block finished left
      // nothing to keep, so the request is streamed again with the retries
      // that remain. An error the API sent, or a stream without events, is not.
      const maxRetries = maxRetriesForCut
      const spentAttempts = options.streamCut?.attempts ?? 0
      if (
        connectionDropped &&
        newMessages.length === 0 &&
        attemptNumber <= maxRetries
      ) {
        if (!attemptApiRequestLogged) {
          logOTelApiRequestEvent({
            model: partialMessage?.model || options.model,
            usage: EMPTY_USAGE,
            costUSD: 0,
            durationMs: Date.now() - start,
            fastMode: isFastModeRequest,
            requestStatus: 'retried',
            querySource: options.querySource,
          })
          attemptApiRequestLogged = true
        }
        const delayMs = getRetryDelay(attemptNumber)
        logForDebugging(
          `Stream connection error — retrying streaming (${spentAttempts + attemptNumber}/${spentAttempts + maxRetries}): ${errorMessage(streamingError)}`,
          { level: 'warn' },
        )
        releaseStreamResources()
        yield createSystemAPIErrorMessage(
          streamingError instanceof APIError
            ? streamingError
            : new APIConnectionError({
                cause: streamingError instanceof Error ? streamingError : undefined,
              }),
          delayMs,
          spentAttempts + attemptNumber,
          spentAttempts + maxRetries,
        )
        await sleep(delayMs, signal, { abortError: () => new APIUserAbortError() })
        streamedAgain = true
        yield* queryModelRequest(
          messages,
          systemPrompt,
          thinkingConfig,
          tools,
          signal,
          {
            ...options,
            maxRetries: retriesLeft(maxRetries, attemptNumber),
            streamCut: {
              attempts: spentAttempts + attemptNumber,
              startedAt: startIncludingRetries,
            },
          },
        )
        return
      }

      if (disableFallback) {
        logForDebugging(
          `Error streaming (non-streaming fallback disabled): ${errorMessage(streamingError)}`,
          { level: 'error' },
        )
        logEvent('tengu_streaming_fallback_to_non_streaming', {
          model:
            options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          error:
            streamingError instanceof Error
              ? (streamingError.name as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS)
              : (String(
                  streamingError,
                ) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS),
          attemptNumber,
          maxOutputTokens,
          thinkingType:
            thinkingConfig.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          fallback_disabled: true,
          request_id: (streamRequestId ??
            'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          fallback_cause: (streamIdleAborted
            ? 'watchdog'
            : 'other') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        })
        throw streamingError
      }

      logForDebugging(
        `Error streaming, falling back to non-streaming mode: ${errorMessage(streamingError)}`,
        { level: 'error' },
      )
      didFallBackToNonStreaming = true
      if (options.onStreamingFallback) {
        options.onStreamingFallback()
      }

      logEvent('tengu_streaming_fallback_to_non_streaming', {
        model:
          options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        error:
          streamingError instanceof Error
            ? (streamingError.name as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS)
            : (String(
                streamingError,
              ) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS),
        attemptNumber,
        maxOutputTokens,
        thinkingType:
          thinkingConfig.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        fallback_disabled: false,
        request_id: (streamRequestId ??
          'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        fallback_cause: (streamIdleAborted
          ? 'watchdog'
          : 'other') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })

      // Fall back to non-streaming mode with retries.
      // If the streaming failure was itself a 529, count it toward the
      // consecutive-529 budget so total 529s-before-model-fallback is the
      // same whether the overload was hit in streaming or non-streaming mode.
      // This is a speculative fix for https://github.com/anthropics/claude-code/issues/1513
      // Instrumentation: proves executeNonStreamingRequest was entered (vs. the
      // fallback event firing but the call itself hanging at dispatch).
      logForDiagnosticsNoPII('info', 'cli_nonstreaming_fallback_started')
      logEvent('tengu_nonstreaming_fallback_started', {
        request_id: (streamRequestId ??
          'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        model:
          options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        fallback_cause: (streamIdleAborted
          ? 'watchdog'
          : 'other') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
      if (!attemptApiRequestLogged) {
        logOTelApiRequestEvent({
          model: partialMessage?.model || options.model,
          usage: EMPTY_USAGE,
          costUSD: 0,
          durationMs: Date.now() - start,
          fastMode: isFastModeRequest,
          requestStatus: 'retried',
          querySource: options.querySource,
        })
      }
      partialMessage = undefined
      contentBlocks.length = 0
      costUSD = 0
      usageBilled = false
      attemptApiRequestLogged = false
      const result = yield* executeNonStreamingRequest(
        {
          model: options.model,
          source: options.querySource,
          openAITurnScope: options.openAITurnScope,
        },
        {
          model: options.model,
          fallbackModel: options.fallbackModel,
          thinkingConfig,
          ...(isFastModeEnabled() && { fastMode: isFastMode }),
          signal,
          initialConsecutive529Errors: is529Error(streamingError) ? 1 : 0,
          querySource: options.querySource,
          maxRetries: retriesLeft(options.maxRetries, attemptNumber),
        },
        paramsForAttempt,
        (attempt, startTime, tokens) => {
          attemptNumber = attempt
          start = startTime
          maxOutputTokens = tokens
        },
        params => captureAPIRequest(params, options.querySource),
        streamRequestId,
      )

      const m: AssistantMessage = {
        message: {
          ...result,
          // @ts-ignore - recovered code
          content: normalizeContentFromAPI(
            result.content,
            tools,
            options.agentId,
          ),
        },
        requestId: streamRequestId ?? undefined,
        type: 'assistant',
        uuid: randomUUID(),
        timestamp: new Date().toISOString(),
        requestedModel: options.model,
        ...(isAnt() &&
          research !== undefined && {
            research,
          }),
        ...(advisorModel && {
          advisorModel,
        }),
      }
      newMessages.push(m)
      fallbackMessage = m
      yield m
      reachedNormalCompletion = true
    } finally {
      clearStreamIdleTimers()
    }
  } catch (errorFromRetry) {
    // FallbackTriggeredError must propagate to query.ts, which performs the
    // actual model switch. Swallowing it here would turn the fallback into a
    // no-op — the user would just see "Model fallback triggered: X -> Y" as
    // an error message with no actual retry on the fallback model.
    // The request streamed again has reported its own failures; what it
    // throws (a recovery queryModel performs) is for the caller as well.
    if (errorFromRetry instanceof FallbackTriggeredError || streamedAgain) {
      throw errorFromRetry
    }

    // Check if this is a 404 error during stream creation that should trigger
    // non-streaming fallback. This handles gateways that return 404 for streaming
    // endpoints but work fine with non-streaming. Before v2.1.8, BetaMessageStream
    // threw 404s during iteration (caught by inner catch with fallback), but now
    // with raw streams, 404s are thrown during creation (caught here).
    const is404StreamCreationError =
      !didFallBackToNonStreaming &&
      errorFromRetry instanceof CannotRetryError &&
      errorFromRetry.originalError instanceof APIError &&
      errorFromRetry.originalError.status === 404

    if (is404StreamCreationError) {
      // 404 is thrown at .withResponse() before streamRequestId is assigned,
      // and CannotRetryError means every retry failed — so grab the failed
      // request's ID from the error header instead.
      const failedRequestId =
        (errorFromRetry.originalError as APIError).requestID ?? 'unknown'
      logForDebugging(
        'Streaming endpoint returned 404, falling back to non-streaming mode',
        { level: 'warn' },
      )
      didFallBackToNonStreaming = true
      if (options.onStreamingFallback) {
        options.onStreamingFallback()
      }

      logEvent('tengu_streaming_fallback_to_non_streaming', {
        model:
          options.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        error:
          '404_stream_creation' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        attemptNumber,
        maxOutputTokens,
        thinkingType:
          thinkingConfig.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        request_id:
          failedRequestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        fallback_cause:
          '404_stream_creation' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })

      if (!attemptApiRequestLogged) {
        logOTelApiRequestEvent({
          model: options.model,
          usage: EMPTY_USAGE,
          costUSD: 0,
          durationMs: Date.now() - start,
          fastMode: isFastModeRequest,
          requestStatus: 'retried',
          querySource: options.querySource,
        })
      }
      costUSD = 0
      usageBilled = false
      attemptApiRequestLogged = false

      try {
        // Fall back to non-streaming mode
        const result = yield* executeNonStreamingRequest(
          {
            model: options.model,
            source: options.querySource,
            openAITurnScope: options.openAITurnScope,
          },
          {
            model: options.model,
            fallbackModel: options.fallbackModel,
            thinkingConfig,
            ...(isFastModeEnabled() && { fastMode: isFastMode }),
            signal,
            querySource: options.querySource,
            maxRetries: retriesLeft(options.maxRetries, attemptNumber),
          },
          paramsForAttempt,
          (attempt, startTime, tokens) => {
            attemptNumber = attempt
            start = startTime
            maxOutputTokens = tokens
          },
          params => captureAPIRequest(params, options.querySource),
          failedRequestId,
        )

        const m: AssistantMessage = {
          message: {
            ...result,
            // @ts-ignore - recovered code
            content: normalizeContentFromAPI(
              result.content,
              tools,
              options.agentId,
            ),
          },
          requestId: streamRequestId ?? undefined,
          type: 'assistant',
          uuid: randomUUID(),
          timestamp: new Date().toISOString(),
          requestedModel: options.model,
          ...(isAnt() &&
            research !== undefined && { research }),
          ...(advisorModel && { advisorModel }),
        }
        newMessages.push(m)
        fallbackMessage = m
        yield m
        reachedNormalCompletion = true

        // Continue to success logging below
      } catch (fallbackError) {
        // Propagate model-fallback signal to query.ts (see comment above).
        if (fallbackError instanceof FallbackTriggeredError) {
          throw fallbackError
        }

        // Fallback also failed, handle as normal error
        logForDebugging(
          `Non-streaming fallback also failed: ${errorMessage(fallbackError)}`,
          { level: 'error' },
        )

        let error = fallbackError
        let errorModel = options.model
        if (fallbackError instanceof CannotRetryError) {
          if (fallbackError.lastResortFallback) {
            throw fallbackError.lastResortFallback
          }
          error = fallbackError.originalError
          errorModel = fallbackError.retryContext.model
        }

        if (error instanceof APIError || error instanceof HttpResponseError) {
          extractQuotaStatusFromError(error)
        }

        const requestId =
          streamRequestId ||
          (error instanceof APIError ? error.requestID : undefined) ||
          (error instanceof APIError
            ? (error.error as { request_id?: string })?.request_id
            : undefined)

        if (!attemptApiRequestLogged) {
          logOTelApiRequestEvent({
            model: errorModel,
            usage: EMPTY_USAGE,
            costUSD: 0,
            durationMs: Date.now() - start,
            fastMode: isFastModeRequest,
            requestStatus:
              error instanceof APIUserAbortError ? 'interrupted' : 'error',
            querySource: options.querySource,
          })
          attemptApiRequestLogged = true
        }

        logAPIError({
          error,
          model: errorModel,
          messageCount: messagesForAPI.length,
          messageTokens: tokenCountFromLastAPIResponse(messagesForAPI),
          durationMs: Date.now() - start,
          durationMsIncludingRetries: Date.now() - startIncludingRetries,
          attempt: attemptNumber,
          requestId,
          clientRequestId,
          didFallBackToNonStreaming,
          queryTracking: options.queryTracking,
          querySource: options.querySource,
          llmSpan,
          fastMode: isFastModeRequest,
          previousRequestId,
        })

        if (error instanceof APIUserAbortError) {
          releaseStreamResources()
          return
        }

        yield getAssistantMessageFromError(error, errorModel, {
          messages,
          messagesForAPI,
        })
        releaseStreamResources()
        return
      }
    } else {
      // Original error handling for non-404 errors
      logForDebugging(`Error in API request: ${errorMessage(errorFromRetry)}`, {
        level: 'error',
      })

      let error = errorFromRetry
      let errorModel = options.model
      if (errorFromRetry instanceof CannotRetryError) {
        error = errorFromRetry.originalError
        errorModel = errorFromRetry.retryContext.model
      }

      const toolChangeHeader = betas.includes(
        MID_CONVERSATION_TOOL_CHANGES_BETA_HEADER,
      )
      const sentSystemNotice =
        systemNotices &&
        messagesWithCacheBreakpoints.some(
          m => (m as { role: string }).role === 'system',
        )
      if (
        !options.toolChangesStripped &&
        (toolChangeHeader || sentSystemNotice)
      ) {
        const kind = isSystemTurnRejection(error)
          ? 'system_turn'
          : toolChangeHeader
            ? classifyToolChangeRejection(error)
            : undefined
        if (kind !== undefined) {
          throw new ToolChangesRejectedError(error as APIError, kind)
        }
      }

      if (
        !options.advisorBlocksStripped &&
        isAdvisorResultUnprocessableError(error)
      ) {
        throw new AdvisorResultUnprocessableError(error as APIError)
      }

      const advisorRefusal =
        !options.advisorRefused &&
        (advisorModel !== undefined || betas.includes(ADVISOR_BETA_HEADER))
          ? classifyAdvisorRefusal(error, betas)
          : undefined
      if (
        advisorRefusal &&
        (advisorModel !== undefined || advisorRefusal.betaHeader)
      ) {
        throw new AdvisorRefusedError(error as APIError, advisorRefusal)
      }
      // Before the tool search check: that one retries without deferred
      // tools and would latch tool search off for an error the advisor caused.
      if (
        advisorModel !== undefined &&
        !options.advisorRefused &&
        isUnattributedRequestError(error)
      ) {
        throw new AdvisorUnattributedError(error)
      }

      const toolSearchRefusal =
        useToolSearch && !options.toolSearchRefused
          ? getToolSearchRefusal(error)
          : null
      if (toolSearchRefusal) {
        throw new ToolSearchRefusedError(error as APIError, toolSearchRefusal)
      }

      // Only once no recovery above applies does the fallback model take over.
      if (
        errorFromRetry instanceof CannotRetryError &&
        errorFromRetry.lastResortFallback
      ) {
        throw errorFromRetry.lastResortFallback
      }

      // Extract quota status from error headers if it's a rate limit error
      if (error instanceof APIError || error instanceof HttpResponseError) {
        extractQuotaStatusFromError(error)
      }

      // Extract requestId from stream, error header, or error body
      const requestId =
        streamRequestId ||
        (error instanceof APIError ? error.requestID : undefined) ||
        (error instanceof APIError
          ? (error.error as { request_id?: string })?.request_id
          : undefined)

      if (!attemptApiRequestLogged) {
        logOTelApiRequestEvent({
          model: errorModel,
          usage: EMPTY_USAGE,
          costUSD: 0,
          durationMs: Date.now() - start,
          fastMode: isFastModeRequest,
          requestStatus:
            error instanceof APIUserAbortError ? 'interrupted' : 'error',
          querySource: options.querySource,
        })
        attemptApiRequestLogged = true
      }

      logAPIError({
        error,
        model: errorModel,
        messageCount: messagesForAPI.length,
        messageTokens: tokenCountFromLastAPIResponse(messagesForAPI),
        durationMs: Date.now() - start,
        durationMsIncludingRetries: Date.now() - startIncludingRetries,
        attempt: attemptNumber,
        requestId,
        clientRequestId,
        didFallBackToNonStreaming,
        queryTracking: options.queryTracking,
        querySource: options.querySource,
        llmSpan,
        fastMode: isFastModeRequest,
        previousRequestId,
      })

      // Don't yield an assistant error message for user aborts
      // The interruption message is handled in query.ts
      if (error instanceof APIUserAbortError) {
        releaseStreamResources()
        return
      }

      yield getAssistantMessageFromError(error, errorModel, {
        messages,
        messagesForAPI,
      })
      releaseStreamResources()
      return
    }
  } finally {
    stopSessionActivity('api_call')
    // Must be in the finally block: if the generator is terminated early
    // via .return() (e.g. consumer breaks out of for-await-of, or query.ts
    // encounters an abort), code after the try/finally never executes.
    // Without this, the Response object's native TLS/socket buffers leak
    // until the generator itself is GC'd (see GH #32920).
    releaseStreamResources()
    billCutRequest()

    // Non-streaming fallback cost: the streaming path tracks cost in the
    // message_delta handler before any yield. Fallback pushes to newMessages
    // then yields, so tracking must be here to survive .return() at the yield.
    if (fallbackMessage) {
      const fallbackUsage = fallbackMessage.message.usage
      // @ts-ignore - recovered code
      usage = updateUsage(EMPTY_USAGE, fallbackUsage)
      // @ts-ignore - recovered code
      stopReason = fallbackMessage.message.stop_reason
      // Use the normalized `usage` (never undefined) rather than the raw
      // fallbackUsage, matching the streaming path. A fallback response can
      // omit usage, which would otherwise crash cost calculation.
      // @ts-ignore - recovered code
      const fallbackCost = calculateUSDCost(resolvedModel, usage)
      // Strictly assign this attempt's cost (never += onto an earlier cut attempt).
      // @ts-ignore - recovered code
      costUSD = addToTotalSessionCost(fallbackCost, usage, options.model, agentCredit(fallbackMessage.message.model))
    }

    // If the consumer terminated the generator early via .return() after tokens
    // were already billed, logAPISuccessAndDuration below will not run — emit
    // this attempt's api_request event so it is never lost.
    if (
      !reachedNormalCompletion &&
      !attemptApiRequestLogged &&
      (fallbackMessage !== undefined || usageBilled)
    ) {
      logOTelApiRequestEvent({
        model:
          fallbackMessage?.message.model ??
          newMessages[0]?.message.model ??
          partialMessage?.model ??
          options.model,
        usage,
        costUSD,
        durationMs: Date.now() - start,
        fastMode: isFastModeRequest,
        requestStatus: 'interrupted',
        querySource: options.querySource,
      })
      attemptApiRequestLogged = true
    }
  }

  // Mark all registered tools as sent to API so they become eligible for deletion
  if (feature('CACHED_MICROCOMPACT') && cachedMCEnabled) {
    markToolsSentToAPIState()
  }

  // Track the last requestId for the main conversation chain so shutdown
  // can send a cache eviction hint to inference. Exclude backgrounded
  // sessions (Ctrl+B) which share the repl_main_thread querySource but
  // run inside an agent context — they are independent conversation chains
  // whose cache should not be evicted when the foreground session clears.
  if (
    streamRequestId &&
    !getAgentContext() &&
    (options.querySource.startsWith('repl_main_thread') ||
      options.querySource === 'sdk')
  ) {
    setLastMainRequestId(streamRequestId)
  }

  // Precompute scalars so the fire-and-forget .then() closure doesn't pin the
  // full messagesForAPI array (the entire conversation up to the context window
  // limit) until getToolPermissionContext() resolves.
  const logMessageCount = messagesForAPI.length
  const logMessageTokens = tokenCountFromLastAPIResponse(messagesForAPI)
  void options.getToolPermissionContext().then(permissionContext => {
    logAPISuccessAndDuration({
      model:
        newMessages[0]?.message.model ?? partialMessage?.model ?? options.model,
      preNormalizedModel: options.model,
      usage,
      start,
      startIncludingRetries,
      attempt: attemptNumber,
      messageCount: logMessageCount,
      messageTokens: logMessageTokens,
      requestId: streamRequestId ?? null,
      stopReason,
      ttftMs,
      didFallBackToNonStreaming,
      querySource: options.querySource,
      headers: responseHeaders,
      costUSD,
      queryTracking: options.queryTracking,
      permissionMode: permissionContext.mode,
      // Pass newMessages for beta tracing - extraction happens in logging.ts
      // only when beta tracing is enabled
      newMessages,
      llmSpan,
      globalCacheStrategy,
      requestSetupMs: start - startIncludingRetries,
      attemptStartTimes,
      fastMode: isFastModeRequest,
      previousRequestId,
      betas: lastRequestBetas,
    })
  })

  // Defensive: also release on normal completion (no-op if finally already ran).
  releaseStreamResources()
}

// Official 2.1.329: the thinking.display put in the request body.
function thinkingDisplayOf(thinking: unknown): string | undefined {
  if (typeof thinking !== 'object' || thinking === null || !('display' in thinking)) return undefined
  return typeof thinking.display === 'string' ? thinking.display : undefined
}

// Official 2.1.329 carries the request's display on message_start, on a
// thinking block's content_block_start and on thinking_delta events only.
export function streamEventThinkingDisplay(
  event: BetaRawMessageStreamEvent,
  display: string | undefined,
): string | undefined {
  if (display === undefined) return undefined
  return event.type === 'message_start' ||
    (event.type === 'content_block_start' && event.content_block.type === 'thinking') ||
    (event.type === 'content_block_delta' && event.delta.type === 'thinking_delta')
    ? display
    : undefined
}

// Official 2.1.329 keeps the request's display on the assistant message of a
// streamed thinking block only (redacted thinking has none).
export function blockThinkingDisplay(
  block: { type: string },
  display: string | undefined,
): string | undefined {
  return block.type === 'thinking' ? display : undefined
}

/**
 * Cleans up stream resources to prevent memory leaks.
 * @internal Exported for testing
 */
export function cleanupStream(
  stream: Stream<BetaRawMessageStreamEvent> | undefined,
): void {
  if (!stream) {
    return
  }
  try {
    // Abort the stream via its controller if not already aborted
    if (!stream.controller.signal.aborted) {
      stream.controller.abort()
    }
  } catch {
    // Ignore - stream may already be closed
  }
}

/**
 * Updates usage statistics with new values from streaming API events.
 * Note: Anthropic's streaming API provides cumulative usage totals, not incremental deltas.
 * Each event contains the complete usage up to that point in the stream.
 *
 * Input-related tokens (input_tokens, cache_creation_input_tokens, cache_read_input_tokens)
 * are typically set in message_start and remain constant. message_delta events may send
 * explicit 0 values for these fields, which should not overwrite the values from message_start.
 * We only update these fields if they have a non-null, non-zero value.
 */
export function updateUsage(
  usage: Readonly<NonNullableUsage>,
  partUsage: (BetaMessageDeltaUsage & Pick<UsageWithOutputTokenDetails, 'output_tokens_details'>) | undefined,
): NonNullableUsage {
  if (!partUsage) {
    return { ...usage }
  }
  // @ts-ignore - recovered code
  return {
    input_tokens:
      partUsage.input_tokens !== null && partUsage.input_tokens > 0
        ? partUsage.input_tokens
        : usage.input_tokens,
    cache_creation_input_tokens:
      partUsage.cache_creation_input_tokens !== null &&
      partUsage.cache_creation_input_tokens > 0
        ? partUsage.cache_creation_input_tokens
        : usage.cache_creation_input_tokens,
    cache_read_input_tokens:
      partUsage.cache_read_input_tokens !== null &&
      partUsage.cache_read_input_tokens > 0
        ? partUsage.cache_read_input_tokens
        : usage.cache_read_input_tokens,
    output_tokens: partUsage.output_tokens ?? usage.output_tokens,
    output_tokens_details: {
      thinking_tokens: partUsage.output_tokens_details?.thinking_tokens ?? usage.output_tokens_details.thinking_tokens,
    },
    server_tool_use: {
      web_search_requests:
        partUsage.server_tool_use?.web_search_requests ??
        // @ts-ignore - recovered code
        usage.server_tool_use.web_search_requests,
      web_fetch_requests:
        partUsage.server_tool_use?.web_fetch_requests ??
        // @ts-ignore - recovered code
        usage.server_tool_use.web_fetch_requests,
    },
    service_tier: usage.service_tier,
    cache_creation: {
      // SDK type BetaMessageDeltaUsage is missing cache_creation, but it's real!
      ephemeral_1h_input_tokens:
        (partUsage as BetaUsage).cache_creation?.ephemeral_1h_input_tokens ??
        // @ts-ignore - recovered code
        usage.cache_creation.ephemeral_1h_input_tokens,
      ephemeral_5m_input_tokens:
        (partUsage as BetaUsage).cache_creation?.ephemeral_5m_input_tokens ??
        // @ts-ignore - recovered code
        usage.cache_creation.ephemeral_5m_input_tokens,
    },
    // cache_deleted_input_tokens: returned by the API when cache editing
    // deletes KV cache content, but not in SDK types. Kept off NonNullableUsage
    // so the string is eliminated from external builds by dead code elimination.
    // Uses the same > 0 guard as other token fields to prevent message_delta
    // from overwriting the real value with 0.
    ...(feature('CACHED_MICROCOMPACT')
      ? {
          cache_deleted_input_tokens:
            (partUsage as unknown as { cache_deleted_input_tokens?: number })
              .cache_deleted_input_tokens != null &&
            (partUsage as unknown as { cache_deleted_input_tokens: number })
              .cache_deleted_input_tokens > 0
              ? (partUsage as unknown as { cache_deleted_input_tokens: number })
                  .cache_deleted_input_tokens
              : ((usage as unknown as { cache_deleted_input_tokens?: number })
                  .cache_deleted_input_tokens ?? 0),
        }
      : {}),
    inference_geo: usage.inference_geo,
    iterations: partUsage.iterations ?? usage.iterations,
    speed: (partUsage as BetaUsage).speed ?? usage.speed,
    fallback_credit:
      (partUsage as { fallback_credit?: unknown }).fallback_credit ??
      usage.fallback_credit,
  }
}

/**
 * Accumulates usage from one message into a total usage object.
 * Used to track cumulative usage across multiple assistant turns.
 */
export function accumulateUsage(
  totalUsage: Readonly<NonNullableUsage>,
  messageUsage: Readonly<NonNullableUsage>,
): NonNullableUsage {
  // @ts-ignore - recovered code
  return {
    input_tokens: totalUsage.input_tokens + messageUsage.input_tokens,
    cache_creation_input_tokens:
      totalUsage.cache_creation_input_tokens +
      messageUsage.cache_creation_input_tokens,
    cache_read_input_tokens:
      totalUsage.cache_read_input_tokens + messageUsage.cache_read_input_tokens,
    output_tokens: totalUsage.output_tokens + messageUsage.output_tokens,
    output_tokens_details: {
      thinking_tokens: totalUsage.output_tokens_details.thinking_tokens + messageUsage.output_tokens_details.thinking_tokens,
    },
    server_tool_use: {
      web_search_requests:
        // @ts-ignore - recovered code
        totalUsage.server_tool_use.web_search_requests +
        // @ts-ignore - recovered code
        messageUsage.server_tool_use.web_search_requests,
      web_fetch_requests:
        // @ts-ignore - recovered code
        totalUsage.server_tool_use.web_fetch_requests +
        // @ts-ignore - recovered code
        messageUsage.server_tool_use.web_fetch_requests,
    },
    service_tier: messageUsage.service_tier, // Use the most recent service tier
    cache_creation: {
      ephemeral_1h_input_tokens:
        // @ts-ignore - recovered code
        totalUsage.cache_creation.ephemeral_1h_input_tokens +
        // @ts-ignore - recovered code
        messageUsage.cache_creation.ephemeral_1h_input_tokens,
      ephemeral_5m_input_tokens:
        // @ts-ignore - recovered code
        totalUsage.cache_creation.ephemeral_5m_input_tokens +
        // @ts-ignore - recovered code
        messageUsage.cache_creation.ephemeral_5m_input_tokens,
    },
    // See comment in updateUsage — field is not on NonNullableUsage to keep
    // the string out of external builds.
    ...(feature('CACHED_MICROCOMPACT')
      ? {
          cache_deleted_input_tokens:
            ((totalUsage as unknown as { cache_deleted_input_tokens?: number })
              .cache_deleted_input_tokens ?? 0) +
            ((
              messageUsage as unknown as { cache_deleted_input_tokens?: number }
            ).cache_deleted_input_tokens ?? 0),
        }
      : {}),
    inference_geo: messageUsage.inference_geo, // Use the most recent
    iterations: messageUsage.iterations, // Use the most recent
    speed: messageUsage.speed, // Use the most recent
    fallback_credit: messageUsage.fallback_credit ?? totalUsage.fallback_credit,
  }
}

function isToolResultBlock(
  block: unknown,
): block is { type: 'tool_result'; tool_use_id: string } {
  return (
    block !== null &&
    typeof block === 'object' &&
    'type' in block &&
    (block as { type: string }).type === 'tool_result' &&
    'tool_use_id' in block
  )
}

type CachedMCEditsBlock = {
  type: 'cache_edits'
  edits: { type: 'delete'; cache_reference: string }[]
}

type CachedMCPinnedEdits = {
  userMessageIndex: number
  block: CachedMCEditsBlock
}

// Exported for testing cache_reference placement constraints
export function addCacheBreakpoints(
  messages: (UserMessage | AssistantMessage)[],
  enablePromptCaching: boolean,
  querySource?: QuerySource,
  useCachedMC = false,
  newCacheEdits?: CachedMCEditsBlock | null,
  pinnedEdits?: CachedMCPinnedEdits[],
  skipCacheWrite = false,
): MessageParam[] {
  logEvent('tengu_api_cache_breakpoints', {
    totalMessageCount: messages.length,
    cachingEnabled: enablePromptCaching,
    skipCacheWrite,
  })

  // Exactly one message-level cache_control marker per request. Mycro's
  // turn-to-turn eviction (page_manager/index.rs: Index::insert) frees
  // local-attention KV pages at any cached prefix position NOT in
  // cache_store_int_token_boundaries. With two markers the second-to-last
  // position is protected and its locals survive an extra turn even though
  // nothing will ever resume from there — with one marker they're freed
  // immediately. For fire-and-forget forks (skipCacheWrite) we shift the
  // marker to the second-to-last message: that's the last shared-prefix
  // point, so the write is a no-op merge on mycro (entry already exists)
  // and the fork doesn't leave its own tail in the KVCC. Dense pages are
  // refcounted and survive via the new hash either way.
  const markerIndex = skipCacheWrite ? messages.length - 2 : messages.length - 1
  const result = messages.map((msg, index) => {
    const addCache = index === markerIndex
    if (msg.type === 'user') {
      return userMessageToMessageParam(
        msg,
        addCache,
        enablePromptCaching,
        querySource,
      )
    }
    return assistantMessageToMessageParam(
      msg,
      addCache,
      enablePromptCaching,
      querySource,
    )
  })

  if (!useCachedMC) {
    return result
  }

  // Track all cache_references being deleted to prevent duplicates across blocks.
  const seenDeleteRefs = new Set<string>()

  // Helper to deduplicate a cache_edits block against already-seen deletions
  const deduplicateEdits = (block: CachedMCEditsBlock): CachedMCEditsBlock => {
    const uniqueEdits = block.edits.filter(edit => {
      if (seenDeleteRefs.has(edit.cache_reference)) {
        return false
      }
      seenDeleteRefs.add(edit.cache_reference)
      return true
    })
    return { ...block, edits: uniqueEdits }
  }

  // Re-insert all previously-pinned cache_edits at their original positions
  for (const pinned of pinnedEdits ?? []) {
    const msg = result[pinned.userMessageIndex]
    if (msg && msg.role === 'user') {
      if (!Array.isArray(msg.content)) {
        msg.content = [{ type: 'text', text: msg.content as string }]
      }
      const dedupedBlock = deduplicateEdits(pinned.block)
      if (dedupedBlock.edits.length > 0) {
        insertBlockAfterToolResults(msg.content, dedupedBlock)
      }
    }
  }

  // Insert new cache_edits into the last user message and pin them
  if (newCacheEdits && result.length > 0) {
    const dedupedNewEdits = deduplicateEdits(newCacheEdits)
    if (dedupedNewEdits.edits.length > 0) {
      for (let i = result.length - 1; i >= 0; i--) {
        const msg = result[i]
        if (msg && msg.role === 'user') {
          if (!Array.isArray(msg.content)) {
            msg.content = [{ type: 'text', text: msg.content as string }]
          }
          insertBlockAfterToolResults(msg.content, dedupedNewEdits)
          // Pin so this block is re-sent at the same position in future calls
          pinCacheEdits(i, newCacheEdits)

          logForDebugging(
            `Added cache_edits block with ${dedupedNewEdits.edits.length} deletion(s) to message[${i}]: ${dedupedNewEdits.edits.map(e => e.cache_reference).join(', ')}`,
          )
          break
        }
      }
    }
  }

  // Add cache_reference to tool_result blocks that are within the cached prefix.
  // Must be done AFTER cache_edits insertion since that modifies content arrays.
  if (enablePromptCaching) {
    // Find the last message containing a cache_control marker
    let lastCCMsg = -1
    for (let i = 0; i < result.length; i++) {
      const msg = result[i]!
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block && typeof block === 'object' && 'cache_control' in block) {
            lastCCMsg = i
          }
        }
      }
    }

    // Add cache_reference to tool_result blocks that are strictly before
    // the last cache_control marker. The API requires cache_reference to
    // appear "before or on" the last cache_control — we use strict "before"
    // to avoid edge cases where cache_edits splicing shifts block indices.
    //
    // Create new objects instead of mutating in-place to avoid contaminating
    // blocks reused by secondary queries that use models without cache_editing support.
    if (lastCCMsg >= 0) {
      for (let i = 0; i < lastCCMsg; i++) {
        const msg = result[i]!
        if (msg.role !== 'user' || !Array.isArray(msg.content)) {
          continue
        }
        let cloned = false
        for (let j = 0; j < msg.content.length; j++) {
          const block = msg.content[j]
          if (block && isToolResultBlock(block)) {
            if (!cloned) {
              msg.content = [...msg.content]
              cloned = true
            }
            msg.content[j] = Object.assign({}, block, {
              cache_reference: block.tool_use_id,
            })
          }
        }
      }
    }
  }

  return result
}

export function buildSystemPromptBlocks(
  systemPrompt: SystemPrompt,
  enablePromptCaching: boolean,
  options?: {
    skipGlobalCacheForSystemPrompt?: boolean
    querySource?: QuerySource
  },
): TextBlockParam[] {
  // IMPORTANT: Do not add any more blocks for caching or you will get a 400
  return splitSysPromptPrefix(systemPrompt, {
    skipGlobalCacheForSystemPrompt: options?.skipGlobalCacheForSystemPrompt,
  }).map(block => {
    return {
      type: 'text' as const,
      text: block.text,
      ...(enablePromptCaching &&
        block.cacheScope !== null && {
          cache_control: getCacheControl({
            scope: block.cacheScope,
            querySource: options?.querySource,
          }),
        }),
    }
  })
}

type HaikuOptions = Omit<Options, 'model' | 'getToolPermissionContext'>

export async function queryHaiku({
  systemPrompt = asSystemPrompt([]),
  userPrompt,
  outputFormat,
  signal,
  options,
}: {
  systemPrompt: SystemPrompt
  userPrompt: string
  outputFormat?: BetaJSONOutputFormat
  signal: AbortSignal
  options: HaikuOptions
}): Promise<AssistantMessage> {
  const result = await withVCR(
    [
      createUserMessage({
        content: systemPrompt.map(text => ({ type: 'text', text })),
      }),
      createUserMessage({
        content: userPrompt,
      }),
    ],
    async () => {
      const messages = [
        createUserMessage({
          content: userPrompt,
        }),
      ]

      const model = getSmallFastModel()
      const result = await queryModelWithoutStreaming({
        messages,
        systemPrompt,
        thinkingConfig: { type: 'disabled', mechanical: true },
        tools: [],
        signal,
        options: {
          ...options,
          model,
          enablePromptCaching: options.enablePromptCaching ?? false,
          outputFormat,
          async getToolPermissionContext() {
            return getEmptyToolPermissionContext()
          },
        },
      })
      return [result]
    },
  )
  // We don't use streaming for Haiku so this is safe
  return result[0]! as AssistantMessage
}

type QueryWithModelOptions = Omit<Options, 'getToolPermissionContext'>

/**
 * Query a specific model through the Claude Code infrastructure.
 * This goes through the full query pipeline including proper authentication,
 * betas, and headers - unlike direct API calls.
 */
export async function queryWithModel({
  systemPrompt = asSystemPrompt([]),
  userPrompt,
  outputFormat,
  signal,
  options,
}: {
  systemPrompt: SystemPrompt
  userPrompt: string
  outputFormat?: BetaJSONOutputFormat
  signal: AbortSignal
  options: QueryWithModelOptions
}): Promise<AssistantMessage> {
  const result = await withVCR(
    [
      createUserMessage({
        content: systemPrompt.map(text => ({ type: 'text', text })),
      }),
      createUserMessage({
        content: userPrompt,
      }),
    ],
    async () => {
      const messages = [
        createUserMessage({
          content: userPrompt,
        }),
      ]

      const result = await queryModelWithoutStreaming({
        messages,
        systemPrompt,
        thinkingConfig: {
          type:
            requiresAdaptiveThinkingContract(options.model) && shouldEnableThinkingByDefault()
              ? 'adaptive'
              : 'disabled',
        },
        tools: [],
        signal,
        options: {
          ...options,
          enablePromptCaching: options.enablePromptCaching ?? false,
          outputFormat,
          async getToolPermissionContext() {
            return getEmptyToolPermissionContext()
          },
        },
      })
      return [result]
    },
  )
  return result[0]! as AssistantMessage
}

// Non-streaming requests have a 10min max per the docs:
// https://platform.claude.com/docs/en/api/errors#long-requests
// The SDK's 21333-token cap is derived from 10min × 128k tokens/hour, but we
// bypass it by setting a client-level timeout, so we can cap higher.
export const MAX_NON_STREAMING_TOKENS = 64_000

/**
 * Adjusts thinking budget when max_tokens is capped for non-streaming fallback.
 * Ensures the API constraint: max_tokens > thinking.budget_tokens
 *
 * @param params - The parameters that will be sent to the API
 * @param maxTokensCap - The maximum allowed tokens (MAX_NON_STREAMING_TOKENS)
 * @returns Adjusted parameters with thinking budget capped if needed
 */
export function adjustParamsForNonStreaming<
  T extends {
    max_tokens: number
    thinking?: BetaMessageStreamParams['thinking']
  },
>(params: T, maxTokensCap: number): T {
  const cappedMaxTokens = Math.min(params.max_tokens, maxTokensCap)

  // Adjust thinking budget if it would exceed capped max_tokens
  // to maintain the constraint: max_tokens > thinking.budget_tokens
  const adjustedParams = { ...params }
  if (
    adjustedParams.thinking?.type === 'enabled' &&
    adjustedParams.thinking.budget_tokens
  ) {
    adjustedParams.thinking = {
      ...adjustedParams.thinking,
      budget_tokens: Math.min(
        adjustedParams.thinking.budget_tokens,
        cappedMaxTokens - 1, // Must be at least 1 less than max_tokens
      ),
    }
  }

  return {
    ...adjustedParams,
    max_tokens: cappedMaxTokens,
  }
}

function isMaxTokensCapEnabled(): boolean {
  // 3P default: false (not validated on Bedrock/Vertex)
  return getFeatureValue_CACHED_MAY_BE_STALE('tengu_otk_slot_v1', false)
}

export function getMaxOutputTokensForModel(model: string): number {
  const maxOutputTokens = getModelMaxOutputTokens(model)

  // Slot-reservation cap: drop default to 8k for all models. BQ p99 output
  // = 4,911 tokens; 32k/64k defaults over-reserve 8-16× slot capacity.
  // Requests hitting the cap get one clean retry at 64k (query.ts
  // max_output_tokens_escalate). Math.min keeps models with lower native
  // defaults (e.g. claude-3-opus at 4k) at their native value. Applied
  // before the env-var override so CLAUDE_CODE_MAX_OUTPUT_TOKENS still wins.
  const defaultTokens = isMaxTokensCapEnabled()
    ? Math.min(maxOutputTokens.default, CAPPED_DEFAULT_MAX_TOKENS)
    : maxOutputTokens.default

  const result = validateBoundedIntEnvVar(
    'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
    process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS,
    defaultTokens,
    maxOutputTokens.upperLimit,
  )
  return result.effective
}
