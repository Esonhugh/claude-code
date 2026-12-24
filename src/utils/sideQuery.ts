import type Anthropic from '@anthropic-ai/sdk'
import type { BetaToolUnion } from '@anthropic-ai/sdk/resources/beta/messages.js'
import {
  getLastApiCompletionTimestamp,
  setLastApiCompletionTimestamp,
} from '../bootstrap/state.js'
import {
  EXTENDED_CACHE_TTL_BETA_HEADER,
  STRUCTURED_OUTPUTS_BETA_HEADER,
} from '../constants/betas.js'
import type { QuerySource } from '../constants/querySource.js'
import {
  getAttributionHeader,
  getCLISyspromptPrefix,
} from '../constants/system.js'
import { logEvent } from '../services/analytics/index.js'
import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from '../services/analytics/metadata.js'
import {
  getAPIMetadata,
  getExtendedCacheTtlEnabled,
  hasExtendedCacheTtlMarker,
  getPromptCachingEnabled,
  configureEffortParams,
} from '../services/api/claude.js'
import { getAnthropicClient } from '../services/api/client.js'
import {
  EMPTY_USAGE,
  logOTelApiRequestEvent,
  type NonNullableUsage,
} from '../services/api/logging.js'
import { getModelBetas, modelSupportsStructuredOutputs } from './betas.js'
import { computeFingerprint } from './fingerprint.js'
import { getCanonicalName, isModelOlderThan, normalizeModelStringForAPI } from './model/model.js'
import { getAPIProvider, isFirstPartyAnthropicBaseUrl } from './model/providers.js'
import { calculateUSDCost } from './modelCost.js'
import { isClaudeAISubscriber } from './auth.js'
import {
  modelSupportsThinking,
  rejectsDisabledThinking,
  requiresAlwaysOnAdaptiveThinking,
} from './thinking.js'

type MessageParam = Anthropic.MessageParam
type TextBlockParam = Anthropic.TextBlockParam
type Tool = Anthropic.Tool
type ToolChoice = Anthropic.ToolChoice
type BetaMessage = Anthropic.Beta.Messages.BetaMessage
type BetaJSONOutputFormat = Anthropic.Beta.Messages.BetaJSONOutputFormat
type BetaThinkingConfigParam = Anthropic.Beta.Messages.BetaThinkingConfigParam

export type SideQueryOptions = {
  /** Model to use for the query */
  model: string
  /**
   * System prompt - string or array of text blocks (will be prefixed with CLI attribution).
   *
   * The attribution header is always placed in its own TextBlockParam block to ensure
   * server-side parsing correctly extracts the cc_entrypoint value without including
   * system prompt content.
   */
  system?: string | TextBlockParam[]
  /** Messages to send (supports cache_control on content blocks) */
  messages: MessageParam[]
  /** Optional tools (supports both standard Tool[] and BetaToolUnion[] for custom tool types) */
  tools?: Tool[] | BetaToolUnion[]
  /** Optional tool choice (use { type: 'tool', name: 'x' } for forced output) */
  tool_choice?: ToolChoice
  /** Optional JSON output format for structured responses */
  output_format?: BetaJSONOutputFormat
  /** Max tokens (default: 1024) */
  max_tokens?: number
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  /** Max retries (default: 2) */
  maxRetries?: number
  /** Abort signal */
  signal?: AbortSignal
  /** Skip CLI system prompt prefix (keeps attribution header for OAuth). For internal classifiers that provide their own prompt. */
  skipSystemPromptPrefix?: boolean
  /**
   * Keep the attribution header even when CLAUDE_CODE_ATTRIBUTION_HEADER opts out, for first-party
   * OAuth requests that carry no CLI prefix either; like official, the server rejects those.
   */
  forceAttributionHeader?: boolean
  /** Honor provider/model cache settings for explicitly marked author blocks. */
  dropCacheControlWhenCachingDisabled?: boolean
  /** Temperature override */
  temperature?: number
  /** Thinking budget (enables thinking), or `false` to turn thinking off with the model's accepted form. */
  thinking?: number | false
  /** Stop sequences — generation stops when any of these strings is emitted */
  stop_sequences?: string[]
  /** Attributes this call in tengu_api_success for COGS joining against reporting.sampling_calls. */
  querySource: QuerySource
}

/**
 * Extract text from first user message for fingerprint computation.
 */
function extractFirstUserMessageText(messages: MessageParam[]): string {
  const firstUserMessage = messages.find(m => m.role === 'user')
  if (!firstUserMessage) return ''

  const content = firstUserMessage.content
  if (typeof content === 'string') return content

  // Array of content blocks - find first text block
  const textBlock = content.find(block => block.type === 'text')
  return textBlock?.type === 'text' ? textBlock.text : ''
}

/**
 * Lightweight API wrapper for "side queries" outside the main conversation loop.
 *
 * Use this instead of direct client.beta.messages.create() calls to ensure
 * proper OAuth token validation with fingerprint attribution headers.
 *
 * This handles:
 * - Fingerprint computation for OAuth validation
 * - Attribution header injection
 * - CLI system prompt prefix
 * - Proper betas for the model
 * - API metadata
 * - Model string normalization (strips [1m] suffix for API)
 *
 * @example
 * // Permission explainer
 * await sideQuery({ querySource: 'permission_explainer', model, system: SYSTEM_PROMPT, messages, tools, tool_choice })
 *
 * @example
 * // Session search
 * await sideQuery({ querySource: 'session_search', model, system: SEARCH_PROMPT, messages })
 *
 * @example
 * // Model validation
 * await sideQuery({ querySource: 'model_validation', model, max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] })
 */
export async function sideQuery(opts: SideQueryOptions): Promise<BetaMessage> {
  const {
    model,
    system,
    messages,
    tools,
    tool_choice,
    output_format,
    max_tokens = 1024,
    maxRetries = 2,
    signal,
    skipSystemPromptPrefix,
    forceAttributionHeader,
    temperature,
    thinking,
    stop_sequences,
    effort,
  } = opts

  const client = await getAnthropicClient({
    maxRetries,
    model,
    source: 'side_query',
  })
  const dropMarks = opts.dropCacheControlWhenCachingDisabled === true && !getPromptCachingEnabled(model)
  const stripMark = <T extends object>(block: T): T => {
    if (!('cache_control' in block)) return block
    const {cache_control: _mark, ...plain} = block
    return plain as T
  }
  const requestMessages = dropMarks ? messages.map(message => typeof message.content === 'string' ? message : ({...message, content: message.content.map(stripMark)})) : messages
  const requestSystem = dropMarks && Array.isArray(system) ? system.map(stripMark) : system
  const betas = [...getModelBetas(model)]
  // Add structured-outputs beta if using output_format and provider supports it
  if (
    output_format &&
    modelSupportsStructuredOutputs(model) &&
    !betas.includes(STRUCTURED_OUTPUTS_BETA_HEADER)
  ) {
    betas.push(STRUCTURED_OUTPUTS_BETA_HEADER)
  }

  // Extract first user message text for fingerprint
  const messageText = extractFirstUserMessageText(messages)

  // Compute fingerprint for OAuth attribution
  const fingerprint = computeFingerprint(messageText, MACRO.VERSION)
  const attributionHeader = getAttributionHeader(fingerprint, forceAttributionHeader === true &&
    getAPIProvider() === 'firstParty' && isClaudeAISubscriber() && !process.env.ANTHROPIC_UNIX_SOCKET && !process.env.CLAUDE_CODE_SSH_PROXY_URL)

  // Build system as array to keep attribution header in its own block
  // (prevents server-side parsing from including system content in cc_entrypoint)
  const systemBlocks: TextBlockParam[] = [
    attributionHeader ? { type: 'text', text: attributionHeader } : null,
    // Skip CLI system prompt prefix for internal classifiers that provide their own prompt
    ...(skipSystemPromptPrefix
      ? []
      : [
          {
            type: 'text' as const,
            text: getCLISyspromptPrefix({
              isNonInteractive: false,
              hasAppendSystemPrompt: false,
            }),
          },
        ]),
    ...(Array.isArray(requestSystem)
      ? requestSystem
      : requestSystem
        ? [{ type: 'text' as const, text: requestSystem }]
        : []),
  ].filter((block): block is TextBlockParam => block !== null)

  if (
    getExtendedCacheTtlEnabled(opts.querySource) &&
    hasExtendedCacheTtlMarker({
      system: systemBlocks,
      messages: requestMessages,
      tools,
    }) &&
    !betas.includes(EXTENDED_CACHE_TTL_BETA_HEADER)
  ) {
    betas.push(EXTENDED_CACHE_TTL_BETA_HEADER)
  }

  let thinkingConfig: BetaThinkingConfigParam | undefined
  const isCustomNonClaudeGateway =
    getAPIProvider() === 'firstParty' &&
    !isFirstPartyAnthropicBaseUrl() &&
    !/claude|opus|sonnet|haiku|fable|mythos/i.test(model)
  const isForcedToolChoice =
    tool_choice?.type === 'tool' || tool_choice?.type === 'any'
  if (thinking === false) {
    // Same as the main loop: models that reject disabled thinking, and
    // always-on models, think adaptively; models that do not accept a
    // thinking parameter (e.g. Claude 3 or non-Claude gateway models used
    // by WebFetch / hook_prompt) omit `thinking` altogether (official 2.1.352).
    if (
      !isForcedToolChoice &&
      (requiresAlwaysOnAdaptiveThinking(model) || rejectsDisabledThinking(model))
    ) {
      thinkingConfig = { type: 'adaptive' }
    } else if (!isCustomNonClaudeGateway && modelSupportsThinking(model)) {
      thinkingConfig = { type: 'disabled' }
    }
  } else if (
    thinking !== undefined &&
    !isForcedToolChoice &&
    !isCustomNonClaudeGateway &&
    modelSupportsThinking(model)
  ) {
    thinkingConfig = {
      type: 'enabled',
      budget_tokens: Math.min(thinking, max_tokens - 1),
    }
  }

  const normalizedModel = normalizeModelStringForAPI(model)
  const outputConfig: Parameters<typeof configureEffortParams>[1] = output_format ? {format:output_format} : {}
  configureEffortParams(effort, outputConfig, {}, betas, model)
  const start = Date.now()
  // biome-ignore lint/plugin: this IS the wrapper that handles OAuth attribution
  const response = await client.beta.messages.create(
    {
      model: normalizedModel,
      max_tokens,
      system: systemBlocks,
      messages: requestMessages,
      ...(tools && { tools }),
      ...(tool_choice && { tool_choice }),
      ...(Object.keys(outputConfig).length > 0 && { output_config: outputConfig }),
      // Like official 2.1.292, only models older than claude-opus-4-7 accept a sampling temperature.
      ...(temperature !== undefined && isModelOlderThan(getCanonicalName(model), 'claude-opus-4-7') && { temperature }),
      ...(stop_sequences && { stop_sequences }),
      ...(thinkingConfig && { thinking: thinkingConfig }),
      ...(betas.length > 0 && { betas }),
      metadata: getAPIMetadata(),
    },
    { signal },
  )

  const requestId =
    (response as { _request_id?: string | null })._request_id ?? undefined
  const now = Date.now()
  const durationMs = now - start
  const lastCompletion = getLastApiCompletionTimestamp()
  logEvent('tengu_api_success', {
    requestId:
      requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    querySource:
      opts.querySource as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    model:
      normalizedModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    // Some third-party gateways answer non-streaming requests without usage.
    inputTokens: response.usage?.input_tokens,
    outputTokens: response.usage?.output_tokens,
    cachedInputTokens: response.usage?.cache_read_input_tokens ?? 0,
    uncachedInputTokens: response.usage?.cache_creation_input_tokens ?? 0,
    durationMsIncludingRetries: durationMs,
    timeSinceLastApiCallMs:
      lastCompletion !== null ? now - lastCompletion : undefined,
  })
  const sideUsage: NonNullableUsage = {
    ...EMPTY_USAGE,
    input_tokens: response.usage?.input_tokens ?? 0,
    output_tokens: response.usage?.output_tokens ?? 0,
    cache_read_input_tokens: response.usage?.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: response.usage?.cache_creation_input_tokens ?? 0,
  }
  logOTelApiRequestEvent({
    model: response.model || normalizedModel,
    usage: sideUsage,
    costUSD: calculateUSDCost(normalizedModel, sideUsage),
    durationMs,
    requestStatus: 'success',
    querySource: opts.querySource,
  })
  setLastApiCompletionTimestamp(now)

  return response
}
