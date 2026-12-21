import { getCacheControl } from '../services/api/claude.js'
import type { Message } from '../types/message.js'
import { SYNTHETIC_MODEL } from './messages.js'
import { getCanonicalName, normalizeModelStringForAPI } from './model/model.js'
import {
  getModelCosts,
  lookupConfiguredModelPricing,
  MODEL_COSTS,
} from './modelCost.js'

export type PromptCacheFacts = {
  secondsSinceLastResponse: number
  contextTokens: number
  cacheTtl: '5m' | '1h'
  promptCacheLikelyExpired: boolean
  estimatedCacheWriteUsd: number
}

// What official 2.1.311 reports about re-sending the conversation: the last
// response's whole window (input + cache read + cache write + output), how old
// it is against the cache TTL, and the cost of writing it to the cache again.
export function getPromptCacheFacts(
  messages: readonly Message[],
  model: string | undefined,
  now: number = Date.now(),
): PromptCacheFacts | undefined {
  const last = messages.findLast(
    m =>
      m.type === 'assistant' &&
      m.message.model !== SYNTHETIC_MODEL &&
      m.message.usage !== undefined,
  )
  if (last?.type !== 'assistant') return undefined
  const repliedAt = Date.parse(last.timestamp)
  if (Number.isNaN(repliedAt)) return undefined
  const usage = last.message.usage
  const contextTokens =
    usage.input_tokens +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    usage.output_tokens
  const created = usage.cache_creation
  const cacheTtl: '5m' | '1h' = created?.ephemeral_1h_input_tokens
    ? '1h'
    : created?.ephemeral_5m_input_tokens
      ? '5m'
      : getCacheControl({ querySource: 'repl_main_thread' }).ttl === '1h'
        ? '1h'
        : '5m'
  const secondsSinceLastResponse = Math.max(0, Math.round((now - repliedAt) / 1000))
  return {
    secondsSinceLastResponse,
    contextTokens,
    cacheTtl,
    promptCacheLikelyExpired:
      secondsSinceLastResponse >= (cacheTtl === '1h' ? 3600 : 300),
    estimatedCacheWriteUsd: cacheWriteUsd(
      model ?? last.message.model,
      contextTokens,
      cacheTtl,
      usage,
    ),
  }
}

export type ModelSwitchCacheFacts = {
  promptCacheWarm: boolean
  cacheTtl: '5m' | '1h'
  estimatedCacheWriteUsd: number
  pricing: 'configured' | 'catalog' | 'default'
}

// What official 2.1.329 tells PreModelSwitch/PostModelSwitch hooks: whether the
// current cache is still warm (a switch forfeits it) and the cost of writing
// contextTokens to toModel's cache. There is no managed modelPricing here, so
// pricing is never "configured".
export function getModelSwitchCacheFacts(
  messages: readonly Message[],
  toModel: string,
  contextTokens: number,
  now: number = Date.now(),
): ModelSwitchCacheFacts {
  const facts = getPromptCacheFacts(messages, toModel, now)
  const cacheTtl =
    facts?.cacheTtl ??
    (getCacheControl({ querySource: 'repl_main_thread' }).ttl === '1h'
      ? '1h'
      : '5m')
  const isConfigured = lookupConfiguredModelPricing(toModel) !== undefined
  return {
    promptCacheWarm: facts !== undefined && !facts.promptCacheLikelyExpired,
    cacheTtl,
    estimatedCacheWriteUsd: cacheWriteUsd(toModel, contextTokens, cacheTtl),
    pricing: isConfigured
      ? 'configured'
      : getCanonicalName(normalizeModelStringForAPI(toModel)) in MODEL_COSTS
        ? 'catalog'
        : 'default',
  }
}

function cacheWriteUsd(
  model: string,
  tokens: number,
  cacheTtl: '5m' | '1h',
  usage: object = {},
): number {
  const costs = getModelCosts(model, usage as Parameters<typeof getModelCosts>[1])
  // A 1h cache write uses an explicit 1h rate when configured, otherwise 2x input;
  // the 5m rate is the catalog/configured 5m cache-write price.
  const perMillion =
    cacheTtl === '1h'
      ? (costs.promptCacheWrite1hTokens ?? costs.inputTokens * 2)
      : costs.promptCacheWriteTokens
  return Math.round((tokens / 1_000_000) * perMillion * 1e4) / 1e4
}
