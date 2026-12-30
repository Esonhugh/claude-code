import { getClientVersions } from '../../utils/settings/settings.js'
import axios from 'axios'
import isEqual from 'lodash-es/isEqual.js'
import {
  getAnthropicApiKey,
  getClaudeAIOAuthTokens,
  getOpenAIAuthInfo,
  hasProfileScope,
} from 'src/utils/auth.js'
import { z } from 'zod'
import { getOauthConfig, OAUTH_BETA_HEADER } from '../../constants/oauth.js'
import { getGlobalConfig, saveGlobalConfig } from '../../utils/config.js'
import { logForDebugging } from '../../utils/debug.js'
import { withOAuth401Retry } from '../../utils/http.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { logError } from '../../utils/log.js'
import {
  fetchGeminiModelDiscoveryResult,
  getGeminiModelDiscoveryCacheKey,
} from '../../utils/model/geminiModelOptions.js'
import {
  fetchGatewayModels,
  fetchModelDiscoveryResult,
  getFirstPartyModelCacheKey,
  getModelDiscoveryCacheKey,
  hasCurrentGatewayModelCache,
} from '../../utils/model/openaiModelOptions.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import {
  getAPIProvider,
  isFirstPartyAnthropicBaseUrl,
} from '../../utils/model/providers.js'
import { fetchServedModelCatalog } from '../../utils/model/servedModelCatalog.js'
import { isEssentialTrafficOnly } from '../../utils/privacyLevel.js'
import { createSignal } from '../../utils/signal.js'
import { getClaudeCodeUserAgent } from '../../utils/userAgent.js'

const openAIModelOptionsRefreshed = createSignal()

/**
 * Fires after OpenAI model discovery replaces the cached model list. The
 * account default model (and its default effort) come from that list, so
 * components that resolved them before discovery finished re-resolve.
 */
export const onOpenAIModelOptionsRefresh = openAIModelOptionsRefreshed.subscribe

const bootstrapResponseSchema = lazySchema(() =>
  z.object({
    // @ts-ignore - recovered code
    client_data: z.record(z.string(), z.unknown()).nullish(),
    auto_compact_windows: z.record(z.string(), z.unknown()).nullish(),
    additional_model_options: z
      .array(
        z
          .object({
            model: z.string(),
            name: z.string(),
            description: z.string(),
          })
          .transform(({ model, name, description }) => ({
            value: model,
            label: name,
            description,
          })),
      )
      .nullish(),
  }),
)

type BootstrapResponse = z.infer<ReturnType<typeof bootstrapResponseSchema>>

type BootstrapResult = {
  cacheKey: string
  response: BootstrapResponse
}

async function fetchBootstrapAPI(): Promise<BootstrapResult | null> {
  if (isEssentialTrafficOnly()) {
    logForDebugging('[Bootstrap] Skipped: Nonessential traffic disabled')
    return null
  }

  if (
    getAPIProvider() !== 'firstParty' ||
    !isFirstPartyAnthropicBaseUrl()
  ) {
    logForDebugging('[Bootstrap] Skipped: 3P provider or gateway')
    return null
  }

  // OAuth preferred (requires user:profile scope — service-key OAuth tokens
  // lack it and would 403). Fall back to API key auth for console users.
  let apiKey: string | null = null
  try {
    apiKey = getAnthropicApiKey()
  } catch {
    // getAnthropicApiKey throws under CI/test when no env credential is set.
  }
  const hasUsableOAuth =
    getClaudeAIOAuthTokens()?.accessToken && hasProfileScope()
  if (!hasUsableOAuth && !apiKey) {
    logForDebugging('[Bootstrap] Skipped: no usable OAuth or API key')
    return null
  }

  if (!getFirstPartyModelCacheKey()) return null
  const endpoint = `${getOauthConfig().BASE_API_URL}/api/claude_cli/bootstrap`

  // withOAuth401Retry handles the refresh-and-retry. API key users fail
  // through on 401 (no refresh mechanism — no OAuth token to pass).
  try {
    return await withOAuth401Retry(async () => {
      // Re-read OAuth each call so the retry picks up the refreshed token.
      const token = getClaudeAIOAuthTokens()?.accessToken
      let authHeaders: Record<string, string>
      if (token && hasProfileScope()) {
        authHeaders = {
          Authorization: `Bearer ${token}`,
          'anthropic-beta': OAUTH_BETA_HEADER,
        }
      } else if (apiKey) {
        authHeaders = { 'x-api-key': apiKey }
      } else {
        logForDebugging('[Bootstrap] No auth available on retry, aborting')
        return null
      }

      // Bind the response to the identity whose headers are used for this
      // attempt. A 401 retry recomputes both headers and identity after refresh.
      const cacheKey = getFirstPartyModelCacheKey()
      if (!cacheKey) return null

      logForDebugging('[Bootstrap] Fetching')
      const response = await axios.get<unknown>(endpoint, {
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': getClaudeCodeUserAgent(getClientVersions().ClaudeApiClientVersion),
          ...authHeaders,
        },
        timeout: 5000,
      })
      const parsed = bootstrapResponseSchema().safeParse(response.data)
      if (!parsed.success) {
        logForDebugging(
          `[Bootstrap] Response failed validation: ${parsed.error.message}`,
        )
        return null
      }
      logForDebugging('[Bootstrap] Fetch ok')
      return { cacheKey, response: parsed.data }
    })
  } catch (error) {
    logForDebugging(
      `[Bootstrap] Fetch failed: ${axios.isAxiosError(error) ? (error.response?.status ?? error.code) : 'unknown'}`,
    )
    throw error
  }
}

let bootstrapFetchPromise: Promise<void> | undefined

/**
 * Fetch bootstrap data from the API and persist to disk cache.
 */
export async function fetchBootstrapData(): Promise<void> {
  const run = fetchBootstrapDataInner()
  const tracked = run.finally(() => {
    if (bootstrapFetchPromise === tracked) bootstrapFetchPromise = undefined
  })
  bootstrapFetchPromise = tracked
  await tracked
}

async function fetchBootstrapDataInner(): Promise<void> {
  if (getAPIProvider() === 'openai') {
    openAIModelOptionsFetch = fetchOpenAIModelOptions()
    await openAIModelOptionsFetch
    return
  }
  if (getAPIProvider() === 'gemini') {
    await fetchGeminiModelOptions()
    return
  }
  // Gateway discovery keeps its own on-disk cache, so it is an independent leg
  // next to the bootstrap: either one failing must not skip the other.
  const servedCatalogRefresh = fetchServedModelCatalog()
  await Promise.all([
    fetchGatewayModels(),
    fetchBootstrapCaches(),
    waitForServedCatalogStartup(servedCatalogRefresh),
  ])
}

/**
 * Whether model discovery already has a cached result for the active provider,
 * endpoint, and credentials.
 */
export function isModelDiscoveryCacheWarm(): boolean {
  try {
    const provider = getAPIProvider()
    const config = getGlobalConfig()
    if (provider === 'openai') {
      const key = getModelDiscoveryCacheKey()
      return !key || config.additionalModelOptionsCacheKey === key
    }
    if (provider === 'gemini') {
      const key = getGeminiModelDiscoveryCacheKey()
      return !key || config.additionalModelOptionsCacheKey === key
    }
    if (
      provider === 'firstParty' &&
      !isFirstPartyAnthropicBaseUrl() &&
      Boolean(process.env.ANTHROPIC_BASE_URL)
    ) {
      return hasCurrentGatewayModelCache()
    }
  } catch {
    return true
  }
  return true
}

/**
 * Awaits an in-flight bootstrap/model discovery fetch (and starts one if the
 * current provider/endpoint cache is cold when `startIfCold` is enabled),
 * bounded by `timeoutMs` so offline or slow endpoints cannot hang `/api/models`.
 */
export async function ensureWebModelDiscovery(options: {
  timeoutMs?: number
  startIfCold?: boolean
} = {}): Promise<void> {
  const { timeoutMs = 6500, startIfCold = false } = options
  if (
    startIfCold &&
    !bootstrapFetchPromise &&
    !isModelDiscoveryCacheWarm() &&
    (!isEssentialTrafficOnly() ||
      isEnvTruthy(process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY))
  ) {
    void fetchBootstrapData().catch(() => {})
  }
  const pending = bootstrapFetchPromise
  if (!pending) return
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      pending,
      new Promise<void>(resolve => {
        timeout = setTimeout(resolve, timeoutMs)
        timeout.unref?.()
      }),
    ])
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
  }
}

async function waitForServedCatalogStartup(refresh: Promise<unknown>): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      refresh,
      new Promise<void>(resolve => {
        timeout = setTimeout(resolve, 1000)
        timeout.unref?.()
      }),
    ])
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
  }
}

let openAIModelOptionsFetch: Promise<void> | undefined

/**
 * Print mode sends its first request right away. The ChatGPT account's default
 * model, effort levels and context windows all come from its /codex/models
 * catalog, so until one is cached for this account wait briefly for discovery
 * rather than send the builtin fallbacks.
 */
export async function waitForOpenAIModelCatalog(timeoutMs = 3000): Promise<void> {
  if (
    !openAIModelOptionsFetch ||
    !getOpenAIAuthInfo()?.isChatGPT ||
    getGlobalConfig().additionalModelOptionsCacheKey ===
      getModelDiscoveryCacheKey()
  ) {
    return
  }
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      openAIModelOptionsFetch,
      new Promise<void>(resolve => {
        timeout = setTimeout(resolve, timeoutMs)
        timeout.unref?.()
      }),
    ])
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
  }
}

/**
 * OpenAI has no bootstrap endpoint: model discovery is the only source, and it
 * owns the keyed `additionalModelOptionsCache` slot. A failed or stale-identity
 * discovery keeps the previous cache.
 */
async function fetchOpenAIModelOptions(): Promise<void> {
  try {
    const discovery = await fetchModelDiscoveryResult()
    if (!discovery || discovery.cacheKey !== getModelDiscoveryCacheKey()) return

    const config = getGlobalConfig()
    const additionalModelOptionsCacheKey =
      getModelDiscoveryCacheKey() ?? undefined
    if (
      isEqual(config.additionalModelOptionsCache, discovery.options) &&
      config.additionalModelOptionsCacheKey === additionalModelOptionsCacheKey
    ) {
      logForDebugging('[Bootstrap] Cache unchanged, skipping write')
      return
    }

    logForDebugging('[Bootstrap] Cache updated, persisting to disk')
    saveGlobalConfig(current => ({
      ...current,
      additionalModelOptionsCache: discovery.options,
      additionalModelOptionsCacheKey,
    }))
    openAIModelOptionsRefreshed.emit()
  } catch (error) {
    logError(error)
  }
}

async function fetchGeminiModelOptions(): Promise<void> {
  try {
    const discovery = await fetchGeminiModelDiscoveryResult()
    if (!discovery || discovery.cacheKey !== getGeminiModelDiscoveryCacheKey()) {
      return
    }

    const config = getGlobalConfig()
    const additionalModelOptionsCacheKey =
      getGeminiModelDiscoveryCacheKey() ?? undefined
    if (
      isEqual(config.additionalModelOptionsCache, discovery.options) &&
      config.additionalModelOptionsCacheKey === additionalModelOptionsCacheKey
    ) {
      logForDebugging('[Bootstrap] Gemini model cache unchanged, skipping write')
      return
    }

    logForDebugging('[Bootstrap] Gemini model cache updated, persisting to disk')
    saveGlobalConfig(current => ({
      ...current,
      additionalModelOptionsCache: discovery.options,
      additionalModelOptionsCacheKey,
    }))
    openAIModelOptionsRefreshed.emit()
  } catch (error) {
    logError(error)
  }
}

async function fetchBootstrapCaches(): Promise<void> {
  try {
    const result = await fetchBootstrapAPI()
    if (!result || result.cacheKey !== getFirstPartyModelCacheKey()) return

    const { cacheKey, response } = result
    const config = getGlobalConfig()
    const clientData = response.client_data ?? null
    const autoCompactWindows = response.auto_compact_windows ?? null
    const additionalModelOptions = response.additional_model_options ?? []

    // Only persist if data actually changed — avoids a config write on every startup.
    if (
      isEqual(config.clientDataCache, clientData) &&
      isEqual(config.autoCompactWindowsCache, autoCompactWindows) &&
      config.bootstrapCacheKey === cacheKey &&
      isEqual(config.additionalModelOptionsCache, additionalModelOptions) &&
      config.additionalModelOptionsCacheKey === cacheKey
    ) {
      logForDebugging('[Bootstrap] Cache unchanged, skipping write')
      return
    }

    logForDebugging('[Bootstrap] Cache updated, persisting to disk')
    saveGlobalConfig(current => ({
      ...current,
      clientDataCache: clientData,
      autoCompactWindowsCache: autoCompactWindows,
      bootstrapCacheKey: cacheKey,
      additionalModelOptionsCache: additionalModelOptions,
      additionalModelOptionsCacheKey: cacheKey,
    }))
  } catch (error) {
    logError(error)
  }
}
