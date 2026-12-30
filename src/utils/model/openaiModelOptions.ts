import { getClientVersions } from '../settings/settings.js'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import axios from 'axios'
import { getIsNonInteractiveSession } from '../../bootstrap/state.js'
import { getCustomHeaders } from '../../services/api/client.js'
import {
  getAnthropicApiKeyWithSource,
  getApiKeyFromApiKeyHelper,
  getApiKeyFromApiKeyHelperCached,
  getConfiguredApiKeyHelper,
  getConfiguredCustomHeadersHelper,
  getCustomHeadersFromHelper,
  getOpenAIAuthInfo,
  isClaudeAISubscriber,
} from '../auth.js'
import { CACHE_PATHS } from '../cachePaths.js'
import { checkHasTrustDialogAccepted, getGlobalConfig } from '../config.js'
import { logForDebugging } from '../debug.js'
import { isBareMode, isEnvDefinedFalsy, isEnvTruthy } from '../envUtils.js'
import { isEssentialTrafficOnly } from '../privacyLevel.js'
import { getClaudeCodeUserAgent } from '../userAgent.js'
import type { EffortLevel } from '../effort.js'
import type { ModelOption } from './modelOptions.js'
import { getAPIProvider, isFirstPartyAnthropicBaseUrl } from './providers.js'
export { getFirstPartyModelCacheKey } from './firstPartyModelCacheKey.js'
import { OPENAI_MODEL_CONFIG } from './configs.js'
import { getModelPricingString } from '../modelCost.js'

const FALLBACK_OPENAI_MODEL_OPTIONS = [
  {
    value: OPENAI_MODEL_CONFIG.default,
    label: 'GPT-5.6 Sol',
    description: 'Recommended default for professional coding.',
  },
  {
    value: 'gpt-6-astra',
    label: 'GPT-6 Astra',
    description: 'High-end option for the hardest coding and reasoning tasks.',
  },
  {
    value: 'gpt-5.6-terra',
    label: 'GPT-5.6 Terra',
    description: 'Balanced performance and cost for everyday work.',
  },
  {
    value: 'gpt-5.6-luna',
    label: 'GPT-5.6 Luna',
    description: 'Fast, low-cost option for simpler tasks.',
  },
] satisfies ModelOption[]

type OpenAIModelsResponse = {
  data?: OpenAIModel[]
  models?: CodexModel[]
}

type OpenAIModel = {
  id?: unknown
  display_name?: unknown
  name?: unknown
  description?: unknown
  visibility?: unknown
  supported_in_api?: unknown
  max_input_tokens?: unknown
  context_window?: unknown
  max_context_window?: unknown
  context_length?: unknown
}

type CodexModel = {
  slug?: unknown
  priority?: unknown
  display_name?: unknown
  name?: unknown
  description?: unknown
  visibility?: unknown
  supported_in_api?: unknown
  default_reasoning_level?: unknown
  supported_reasoning_levels?: unknown
  context_window?: unknown
  max_context_window?: unknown
}

const CODEX_EFFORT_LEVELS = new Set<EffortLevel>(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

const isCodexEffortLevel = (value: unknown): value is EffortLevel =>
  typeof value === 'string' && CODEX_EFFORT_LEVELS.has(value as EffortLevel)

/** The reasoning levels a /codex/models row offers and its default, as the picker's effort metadata. */
function getCodexEffortMetadata(model: CodexModel): Pick<ModelOption, 'effortOptions' | 'defaultEffort'> {
  const levels = Array.isArray(model.supported_reasoning_levels)
    ? model.supported_reasoning_levels
        .map(level => (level && typeof level === 'object' ? (level as { effort?: unknown }).effort : undefined))
        .filter(isCodexEffortLevel)
    : []
  if (levels.length === 0) return {}
  return {
    effortOptions: levels,
    ...(isCodexEffortLevel(model.default_reasoning_level) && levels.includes(model.default_reasoning_level)
      ? { defaultEffort: model.default_reasoning_level }
      : {}),
  }
}

type ModelDiscoveryRequest = {
  cacheKey: string
  endpoint: string
  headers: Record<string, string>
  params?: Record<string, string | number>
  parseOptions?: ParseModelOptions
}

export type ModelDiscoveryResult = {
  cacheKey: string
  options: ModelOption[]
}

type ParseModelOptions = {
  includeUnknownModels?: boolean
}

type GatewayModel = {
  id: string
  display_name?: string
  name?: string
  description?: string
  visibility?: string
  /** The input window the gateway reports for the model. */
  max_input_tokens?: number
}

type GatewayModelCache = {
  cacheKey: string
  fetchedAt: number
  models: GatewayModel[]
}

export function getOpenAIModelOptions(): ModelOption[] {
  return FALLBACK_OPENAI_MODEL_OPTIONS.map(option => {
    const pricing = getModelPricingString(option.value)
    const promotion = option.value === OPENAI_MODEL_CONFIG.default
      ? ' (promotional price, verified 2026-09-19)'
      : ''
    return {
      ...option,
      description: `${option.description}${pricing ? ` · ${pricing}${promotion}` : ''} · Static catalog; availability depends on account and endpoint.`,
    }
  })
}

export function isModelDiscoveryEnabled(): boolean {
  if (getAPIProvider() === 'openai') return true
  return (
    getAPIProvider() === 'firstParty' &&
    // On by default; CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=0 turns it off.
    !isEnvDefinedFalsy(process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY) &&
    // A first-party base URL is served by the bootstrap endpoint, so discovery
    // only applies to an actual gateway.
    !isFirstPartyAnthropicBaseUrl() &&
    Boolean(process.env.ANTHROPIC_BASE_URL)
  )
}

export function getModelDiscoveryCacheKey(): string | null {
  if (getAPIProvider() !== 'openai') return null
  const auth = getOpenAIAuthInfo()
  if (!auth) return null
  if (auth.isChatGPT) {
    return `openai:chatgpt:${auth.accountId?.trim() || credentialIdentity(auth.accessToken)}`
  }
  return `openai:${getModelsBaseURL(process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1')}:api:${credentialIdentity(auth.accessToken)}`
}

/**
 * The ChatGPT account's default model: the first cached /codex/models entry
 * when it is not hidden. API-key and gateway lists have no priority order.
 */
export function getOpenAIServedDefaultModel(): string | undefined {
  if (!getOpenAIAuthInfo()?.isChatGPT) return undefined
  const config = getGlobalConfig()
  if (config.additionalModelOptionsCacheKey !== getModelDiscoveryCacheKey()) {
    return undefined
  }
  const first = config.additionalModelOptionsCache?.[0]
  if (typeof first?.value !== 'string' || first.label.endsWith(' (Hidden)')) {
    return undefined
  }
  return first.value
}

/** The cached ChatGPT /codex/models row for `model`, when the account's catalog describes its effort levels. */
export function getOpenAICatalogEffort(model: string): Pick<ModelOption, 'effortOptions' | 'defaultEffort'> | undefined {
  if (!getOpenAIAuthInfo()?.isChatGPT) return undefined
  const config = getGlobalConfig()
  if (config.additionalModelOptionsCacheKey !== getModelDiscoveryCacheKey()) return undefined
  const option = config.additionalModelOptionsCache?.find(o => o.value === model)
  return option?.effortOptions?.length ? option : undefined
}

/**
 * The cached ChatGPT /codex/models input window for `model`, like Codex:
 * context_window by default, max_context_window for a [1m] opt-in, never above
 * max_context_window.
 */
export function getOpenAICatalogContextWindow(model: string): number | undefined {
  if (getAPIProvider() !== 'openai' || !getOpenAIAuthInfo()) return undefined
  const config = getGlobalConfig()
  if (config.additionalModelOptionsCacheKey !== getModelDiscoveryCacheKey()) return undefined
  const optIn = /\[1m\]$/i.test(model)
  const slug = model.replace(/\[1m\]$/i, '')
  const option = config.additionalModelOptionsCache?.find(o => o.value === slug)
  const window = optIn ? (option?.maxContextWindow ?? option?.contextWindow) : option?.contextWindow
  if (window === undefined) return undefined
  return option?.maxContextWindow === undefined ? window : Math.min(window, option.maxContextWindow)
}

/**
 * Gateway discovery is a second, independent leg next to the first-party
 * bootstrap: it has its own on-disk cache and never writes the bootstrap one.
 */
function isGatewayModelDiscoveryEnabled(): boolean {
  return getAPIProvider() === 'firstParty' && isModelDiscoveryEnabled()
}

type GatewayCredential = {
  credential: string
  kind: 'auth-token' | 'api-key'
}

function getGatewayCredential(): GatewayCredential | null {
  const authToken = process.env.ANTHROPIC_AUTH_TOKEN?.trim()
  if (authToken) return { credential: authToken, kind: 'auth-token' }

  try {
    const { key: apiKey, source } = getAnthropicApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    if (
      (source === 'ANTHROPIC_API_KEY' ||
        (source === '/login managed key' && !isClaudeAISubscriber())) &&
      apiKey?.trim()
    ) {
      return { credential: apiKey.trim(), kind: 'api-key' }
    }
  } catch {
    // getAnthropicApiKeyWithSource throws under NODE_ENV=test when no env credential is set.
  }

  // `claude web` runs non-interactively=false where an unapproved ANTHROPIC_API_KEY
  // env var from settings.json is ignored by getAnthropicApiKeyWithSource() unless approved.
  if (!isBareMode() && process.env.ANTHROPIC_API_KEY?.trim()) {
    return { credential: process.env.ANTHROPIC_API_KEY.trim(), kind: 'api-key' }
  }

  if (getConfiguredApiKeyHelper()) {
    const helperKey = getApiKeyFromApiKeyHelperCached()?.trim()
    if (helperKey) return { credential: helperKey, kind: 'auth-token' }
  }
  return null
}

function getGatewayHeaders(
  credential: GatewayCredential,
): Record<string, string> {
  const headers: Record<string, string> = {
    ...(credential.kind === 'auth-token' && {
      Authorization: `Bearer ${credential.credential}`,
    }),
    ...(credential.kind === 'api-key' && {
      'x-api-key': credential.credential,
    }),
    Accept: 'application/json',
    'anthropic-version': '2023-06-01',
    'User-Agent': getClaudeCodeUserAgent(getClientVersions().ClaudeApiClientVersion),
  }
  for (const [name, value] of Object.entries(getCustomHeaders())) {
    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing]
    }
    headers[name] = value
  }
  return headers
}

function getGatewayModelCacheKey(
  credential: GatewayCredential,
): string | null {
  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (!baseUrl) return null
  const headers = getGatewayHeaders(credential)
  const identityHeaders = Object.entries(headers)
    .filter(([name]) =>
      !['accept', 'anthropic-version', 'user-agent'].includes(name.toLowerCase()),
    )
    .sort(([left], [right]) => left.toLowerCase().localeCompare(right.toLowerCase()))
    .map(([name, value]) => `${name.toLowerCase()}:${value}`)
    .join('\n')
  return `anthropic:${getModelsBaseURL(baseUrl)}:auth:${credentialIdentity(identityHeaders)}`
}

function readGatewayModelCache(): GatewayModelCache | null {
  let raw: string
  try {
    raw = readFileSync(CACHE_PATHS.gatewayModels(), { encoding: 'utf8' })
  } catch {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const { cacheKey, fetchedAt, models } = parsed as Partial<GatewayModelCache>
    if (typeof cacheKey !== 'string' || !Array.isArray(models)) return null
    return {
      cacheKey,
      fetchedAt: typeof fetchedAt === 'number' ? fetchedAt : 0,
      models: models
        .filter(
          (model): model is GatewayModel =>
            typeof model?.id === 'string' && model.id.length > 0,
        )
        .map(model => ({
          id: model.id,
          ...(typeof model.display_name === 'string'
            ? { display_name: model.display_name }
            : {}),
          ...(typeof model.name === 'string' ? { name: model.name } : {}),
          ...(typeof model.description === 'string'
            ? { description: model.description }
            : {}),
          ...(typeof model.visibility === 'string'
            ? { visibility: model.visibility }
            : {}),
          ...(isTokenCount(model.max_input_tokens)
            ? { max_input_tokens: model.max_input_tokens }
            : {}),
        })),
    }
  } catch {
    logForDebugging('[Gateway discovery] Ignoring unreadable cache')
    return null
  }
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** The cached gateway list, when it was written for this gateway and credential. */
function readCurrentGatewayModels(): GatewayModel[] {
  if (!isGatewayModelDiscoveryEnabled()) return []
  try {
    const credential = getGatewayCredential()
    if (!credential) return []
    const cache = readGatewayModelCache()
    // A cache written for another gateway or credential says nothing about this one.
    if (!cache || cache.cacheKey !== getGatewayModelCacheKey(credential)) return []
    return cache.models
  } catch (error) {
    // Context sizing asks on every turn. When the credential or the cache key
    // cannot be worked out, nothing is known about this gateway.
    logForDebugging(
      `[Gateway discovery] Cache not checked: ${error instanceof Error ? error.name : 'unknown'}`,
    )
    return []
  }
}

/** Whether the on-disk gateway cache already matches the current gateway and credential. */
export function hasCurrentGatewayModelCache(): boolean {
  if (!isGatewayModelDiscoveryEnabled()) return true
  try {
    const credential = getGatewayCredential()
    if (!credential) return true
    const cacheKey = getGatewayModelCacheKey(credential)
    if (!cacheKey) return true
    return readGatewayModelCache()?.cacheKey === cacheKey
  } catch {
    return true
  }
}

// Cached per matching gateway cacheKey (context sizing runs on every turn); a new fetch resets it.
let gatewayWindows: Map<string, number> | undefined
let gatewayWindowsCacheKey: string | undefined

/** The input window a discovered gateway model reports, if the gateway listed one. */
export function getGatewayModelContextWindow(model: string): number | undefined {
  if (!isGatewayModelDiscoveryEnabled()) return undefined
  try {
    const credential = getGatewayCredential()
    if (!credential) return undefined
    const cacheKey = getGatewayModelCacheKey(credential)
    if (!cacheKey) return undefined
    if (!gatewayWindows || gatewayWindowsCacheKey !== cacheKey) {
      const cache = readGatewayModelCache()
      if (!cache || cache.cacheKey !== cacheKey) return undefined
      gatewayWindows = new Map(
        cache.models
          .filter(entry => entry.max_input_tokens)
          .map(entry => [entry.id.toLowerCase(), entry.max_input_tokens!]),
      )
      gatewayWindowsCacheKey = cacheKey
    }
    return gatewayWindows.get(model.toLowerCase())
  } catch (error) {
    logForDebugging(
      `[Gateway discovery] Cache not checked: ${error instanceof Error ? error.name : 'unknown'}`,
    )
    return undefined
  }
}

export function getGatewayModelOptions(): ModelOption[] {
  return readCurrentGatewayModels().map(model => {
    const label = model.display_name || model.name || model.id
    const hasDescription = Boolean(model.description)
    return {
      value: model.id,
      label: model.visibility === 'hide' ? `${label} (Hidden)` : label,
      description:
        model.visibility === 'hide'
          ? `Hidden by gateway; API support is enabled.${hasDescription ? ` ${model.description}` : ''}`
          : (model.description ?? 'From gateway'),
    }
  })
}

/** Fetch the gateway model list and persist it to its own disk cache. */
export async function fetchGatewayModels(): Promise<void> {
  if (!isGatewayModelDiscoveryEnabled()) {
    logForDebugging('[Gateway discovery] Skipped: not enabled')
    return
  }
  // Like official, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC leaves only an
  // explicitly requested discovery; the default-on one is not essential.
  if (
    isEssentialTrafficOnly() &&
    !isEnvTruthy(process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY)
  ) {
    logForDebugging('[Gateway discovery] Skipped: nonessential traffic disabled')
    return
  }
  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (!baseUrl) return

  const isTrusted = checkHasTrustDialogAccepted()
  if (!process.env.ANTHROPIC_AUTH_TOKEN && getConfiguredApiKeyHelper() && isTrusted) {
    await getApiKeyFromApiKeyHelper(getIsNonInteractiveSession())
  }
  if (getConfiguredCustomHeadersHelper()) {
    await getCustomHeadersFromHelper(getIsNonInteractiveSession())
  }
  const credential = getGatewayCredential()
  if (!credential) {
    logForDebugging(
      isTrusted
        ? '[Gateway discovery] Skipped: no credential (ANTHROPIC_AUTH_TOKEN, apiKeyHelper, or API key)'
        : '[Gateway discovery] Skipped: apiKeyHelper requires workspace trust',
    )
    return
  }
  const cacheKey = getGatewayModelCacheKey(credential)
  if (!cacheKey) return

  const headers = getGatewayHeaders(credential)

  const timeoutMs = Number(
    process.env.CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS,
  )
  const requestOptions = {
    headers,
    // A gateway lists every model it proxies, so page past the default 20.
    params: { limit: 1000 },
    timeout:
      Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : 3000,
  }
  const extractGatewayModelItems = (payload: unknown): OpenAIModel[] | null => {
    if (!payload || typeof payload !== 'object') return null
    const record = payload as { data?: unknown; models?: unknown }
    if (Array.isArray(record.data)) return record.data as OpenAIModel[]
    if (Array.isArray(record.models)) return record.models as OpenAIModel[]
    return null
  }
  const hasAuthHeader = Object.keys(headers).some(
    k => k.toLowerCase() === 'authorization',
  )
  const canRetryWithBearer = credential.kind === 'api-key' && !hasAuthHeader
  const fetchWithBearer = () =>
    axios.get<OpenAIModelsResponse>(getModelsEndpoint(baseUrl), {
      ...requestOptions,
      headers: {
        ...headers,
        Authorization: `Bearer ${credential.credential}`,
      },
    })

  try {
    let items: OpenAIModel[] | null = null
    try {
      const response = await axios.get<OpenAIModelsResponse>(
        getModelsEndpoint(baseUrl),
        requestOptions,
      )
      items = extractGatewayModelItems(response.data)
      // Some gateways (e.g. OneAPI/NewAPI) return HTTP 200 `{ success: false }` or `{ data: [] }`
      // when `/v1/models` requires `Authorization: Bearer` instead of `x-api-key`.
      if (canRetryWithBearer && (!items || items.length === 0)) {
        try {
          const retryResponse = await fetchWithBearer()
          const retryItems = extractGatewayModelItems(retryResponse.data)
          if (retryItems && (retryItems.length > 0 || items === null)) {
            items = retryItems
          }
        } catch {
          // Keep initial response outcome if Bearer retry fails.
        }
      }
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined
      if (canRetryWithBearer && (status === 401 || status === 403)) {
        const retryResponse = await fetchWithBearer()
        items = extractGatewayModelItems(retryResponse.data)
      } else {
        throw error
      }
    }
    if (!items) {
      logForDebugging('[Gateway discovery] Fetch failed: invalid response')
      return
    }
    const models: GatewayModel[] = items
      .filter(model => typeof model.id === 'string' && model.id.length > 0)
      .filter(model => model.supported_in_api !== false)
      .map(model => {
        // Anthropic lists max_input_tokens; OpenRouter-style gateways context_length.
        const window = model.max_input_tokens ?? model.context_window ?? model.context_length
        return {
          id: model.id as string,
          ...(typeof model.display_name === 'string'
            ? { display_name: model.display_name }
            : {}),
          ...(typeof model.name === 'string' ? { name: model.name } : {}),
          ...(typeof model.description === 'string'
            ? { description: model.description }
            : {}),
          ...(typeof model.visibility === 'string'
            ? { visibility: model.visibility }
            : {}),
          ...(isTokenCount(window) ? { max_input_tokens: window } : {}),
        }
      })
    const currentCredential = getGatewayCredential()
    if (!currentCredential || getGatewayModelCacheKey(currentCredential) !== cacheKey) {
      logForDebugging('[Gateway discovery] Discarding stale response after auth/baseUrl change')
      return
    }
    writeGatewayModelCache({ cacheKey, fetchedAt: Date.now(), models })
    logForDebugging(`[Gateway discovery] Cached ${models.length} models`)
  } catch (error) {
    logForDebugging(
      `[Gateway discovery] Fetch failed: ${axios.isAxiosError(error) ? (error.response?.status ?? error.code) : 'unknown'}`,
    )
  }
}

function writeGatewayModelCache(cache: GatewayModelCache): void {
  gatewayWindows = undefined
  gatewayWindowsCacheKey = undefined
  const path = CACHE_PATHS.gatewayModels()
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(cache), { encoding: 'utf8', mode: 0o600 })
    chmodSync(path, 0o600)
  } catch (error) {
    logForDebugging(
      `[Gateway discovery] Cache write failed: ${error instanceof Error ? error.message : 'unknown'}`,
    )
  }
}

export async function fetchModelOptions(): Promise<ModelOption[] | null> {
  const result = await fetchModelDiscoveryResult()
  return result?.options ?? null
}

export async function fetchModelDiscoveryResult(): Promise<ModelDiscoveryResult | null> {
  const request = getModelDiscoveryRequest()
  if (!request) return null

  try {
    const response = await axios.get<OpenAIModelsResponse>(request.endpoint, {
      headers: request.headers,
      params: request.params,
      timeout: 5000,
    })

    if (
      !Array.isArray(response.data.data) &&
      !Array.isArray(response.data.models)
    ) {
      logForDebugging('[Model discovery] Fetch failed: invalid response')
      return null
    }
    const options = parseOpenAIModelOptions(response.data, request.parseOptions)
    logForDebugging(`[Model discovery] Fetched ${options.length} options`)
    return { cacheKey: request.cacheKey, options }
  } catch (error) {
    logForDebugging(
      `[Model discovery] Fetch failed: ${axios.isAxiosError(error) ? (error.response?.status ?? error.code) : 'unknown'}`,
    )
    return null
  }
}

function getModelDiscoveryRequest(): ModelDiscoveryRequest | null {
  if (getAPIProvider() !== 'openai') return null
  const auth = getOpenAIAuthInfo()
  if (!auth) {
    logForDebugging('[Model discovery] Skipped: no OpenAI auth')
    return null
  }

  const customBaseURL = process.env.OPENAI_BASE_URL
  return {
    cacheKey: auth.isChatGPT
      ? `openai:chatgpt:${auth.accountId?.trim() || credentialIdentity(auth.accessToken)}`
      : `openai:${getModelsBaseURL(customBaseURL ?? 'https://api.openai.com/v1')}:api:${credentialIdentity(auth.accessToken)}`,
    endpoint: auth.isChatGPT
      ? 'https://chatgpt.com/backend-api/codex/models'
      : getModelsEndpoint(customBaseURL ?? 'https://api.openai.com/v1'),
    headers: {
      Authorization: `Bearer ${auth.accessToken}`,
      Accept: 'application/json',
      'User-Agent': getClaudeCodeUserAgent(getClientVersions().ClaudeApiClientVersion),
      ...(auth.isChatGPT
        ? {
            Referer: 'https://chatgpt.com/',
            Origin: 'https://chatgpt.com',
            version: getClientVersions().CodexVersion,
            ...(auth.accountId ? { 'chatgpt-account-id': auth.accountId } : {}),
          }
        : {}),
    },
    ...(auth.isChatGPT ? { params: { client_version: getClientVersions().CodexVersion } } : {}),
    parseOptions: {
      includeUnknownModels: !auth.isChatGPT && Boolean(customBaseURL),
    },
  }
}

function credentialIdentity(credential: string): string {
  return createHash('sha256').update(credential).digest('hex').slice(0, 16)
}

function getModelsBaseURL(baseURL: string): string {
  const normalized = baseURL.replace(/\/+$/, '')
  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`
}

function getModelsEndpoint(baseURL: string): string {
  return `${getModelsBaseURL(baseURL)}/models`
}

export function parseOpenAIModelOptions(
  data: OpenAIModelsResponse,
  options: ParseModelOptions = {},
): ModelOption[] {
  if (Array.isArray(data.models)) {
    // Codex CLI order: listed models by priority, hidden ones last. The first
    // entry is the account's default (see getOpenAIServedDefaultModel).
    const priority = (model: CodexModel) =>
      typeof model.priority === 'number' ? model.priority : Infinity
    return [...data.models]
      .sort(
        (a, b) =>
          Number(a.visibility === 'hide') - Number(b.visibility === 'hide') ||
          priority(a) - priority(b),
      )
      .filter(model => model.supported_in_api !== false)
      .filter(model => typeof model.slug === 'string' && model.slug.length > 0)
      .filter(
        model =>
          options.includeUnknownModels ||
          isOpenAIListableModel(model.slug as string),
      )
      .map(model => {
        const label =
          typeof model.display_name === 'string'
            ? model.display_name
            : typeof model.name === 'string'
              ? model.name
              : (model.slug as string)
        const hasDescription = typeof model.description === 'string'
        const description = hasDescription
          ? (model.description as string)
          : 'OpenAI model'
        const isHidden = model.visibility === 'hide'
        return {
          value: model.slug as string,
          label: isHidden ? `${label} (Hidden)` : label,
          description: isHidden
            ? `Hidden by OpenAI; API support is enabled.${hasDescription ? ` ${description}` : ''}`
            : description,
          ...getCodexEffortMetadata(model),
          ...(isTokenCount(model.context_window) ? { contextWindow: model.context_window } : {}),
          ...(isTokenCount(model.max_context_window) ? { maxContextWindow: model.max_context_window } : {}),
        }
      })
  }

  if (!Array.isArray(data.data)) {
    return []
  }

  return data.data
    .filter(model => typeof model.id === 'string' && model.id.length > 0)
    .filter(model => model.supported_in_api !== false)
    .filter(
      model =>
        options.includeUnknownModels || isOpenAIListableModel(model.id as string),
    )
    .map(model => {
      const label =
        typeof model.display_name === 'string'
          ? model.display_name
          : typeof model.name === 'string'
            ? model.name
            : (model.id as string)
      const hasDescription = typeof model.description === 'string'
      const description = hasDescription
        ? (model.description as string)
        : 'OpenAI model'
      const isHidden = model.visibility === 'hide'
      const contextWindow = isTokenCount(model.context_window)
        ? model.context_window
        : isTokenCount(model.max_input_tokens)
          ? model.max_input_tokens
          : isTokenCount(model.context_length)
            ? model.context_length
            : undefined
      const maxContextWindow = isTokenCount(model.max_context_window)
        ? model.max_context_window
        : undefined
      return {
        value: model.id as string,
        label: isHidden ? `${label} (Hidden)` : label,
        description: isHidden
          ? `Hidden by OpenAI; API support is enabled.${hasDescription ? ` ${description}` : ''}`
          : description,
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxContextWindow !== undefined ? { maxContextWindow } : {}),
      }
    })
}

function isOpenAIListableModel(model: string): boolean {
  const normalized = model.toLowerCase()
  return (
    normalized.startsWith('gpt-') ||
    normalized.startsWith('o') ||
    normalized.startsWith('codex')
  )
}
