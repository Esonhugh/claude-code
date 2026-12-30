import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from '../../services/analytics/index.js'
import { isEnvTruthy } from '../envUtils.js'
import { isAnt } from 'src/utils/userType.js'


export type APIProvider =
  | 'firstParty'
  | 'bedrock'
  | 'vertex'
  | 'foundry'
  | 'openai'
  | 'gemini'

export function getAPIProvider(): APIProvider {
  return isEnvTruthy(process.env.CLAUDE_CODE_USE_GEMINI)
    ? 'gemini'
    : isEnvTruthy(process.env.CLAUDE_CODE_USE_OPENAI)
      ? 'openai'
      : isEnvTruthy(process.env.CLAUDE_CODE_USE_BEDROCK)
        ? 'bedrock'
        : isEnvTruthy(process.env.CLAUDE_CODE_USE_VERTEX)
          ? 'vertex'
          : isEnvTruthy(process.env.CLAUDE_CODE_USE_FOUNDRY)
            ? 'foundry'
            : 'firstParty'
}

export function getAPIProviderForStatsig(): AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS {
  return getAPIProvider() as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
}

/**
 * Check if ANTHROPIC_BASE_URL is a first-party Anthropic API URL.
 * Returns true if not set (default API) or points to api.anthropic.com
 * (or api-staging.anthropic.com for ant users).
 */
export function isFirstPartyAnthropicBaseUrl(): boolean {
  if (isEnvTruthy(process.env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL)) {
    return true
  }

  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (!baseUrl) {
    return true
  }
  try {
    const host = new URL(baseUrl).host
    const allowedHosts = ['api.anthropic.com']
    if (isAnt()) {
      allowedHosts.push('api-staging.anthropic.com')
    }
    return allowedHosts.includes(host)
  } catch {
    return false
  }
}

/**
 * The session talks to Anthropic's own API: the first-party provider and a
 * first-party base URL. Data collection and server-delivered config that only
 * apply to Anthropic accounts check this before calling Anthropic.
 */
export function isFirstPartyAnthropicSession(): boolean {
  return getAPIProvider() === 'firstParty' && isFirstPartyAnthropicBaseUrl()
}

/**
 * Returns true when OPENAI_BASE_URL is unset or points at OpenAI/ChatGPT's
 * own endpoints, and false for custom third-party OpenAI-compatible gateways.
 */
export function isFirstPartyOpenAIBaseUrl(): boolean {
  const baseUrl = process.env.OPENAI_BASE_URL?.trim()
  if (!baseUrl) {
    return true
  }
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase()
    return hostname === 'api.openai.com' || hostname === 'chatgpt.com'
  } catch {
    return false
  }
}
