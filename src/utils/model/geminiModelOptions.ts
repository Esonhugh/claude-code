import { createHash } from 'node:crypto'
import { getGeminiApiBaseURL } from '../../services/api/gemini-compat.js'
import { getGeminiAuthInfo } from '../auth.js'
import { getGlobalConfig } from '../config.js'
import { logForDebugging } from '../debug.js'
import { getModelPricingString } from '../modelCost.js'
import { isEssentialTrafficOnly } from '../privacyLevel.js'
import { getProxyFetchOptions } from '../proxy.js'
import { GEMINI_MODEL_CONFIG } from './configs.js'
import type { ModelOption } from './modelOptions.js'
import type { ModelDiscoveryResult } from './openaiModelOptions.js'
import { getAPIProvider } from './providers.js'

const FALLBACK_GEMINI_MODEL_OPTIONS = [
  {
    value: GEMINI_MODEL_CONFIG.default,
    label: 'Gemini 4 Carbon',
    description: 'Recommended default for complex coding and reasoning.',
  },
  {
    value: GEMINI_MODEL_CONFIG.sonnet,
    label: 'Gemini 4 Neon',
    description: 'Balanced performance and cost for everyday coding.',
  },
  {
    value: GEMINI_MODEL_CONFIG.haiku,
    label: 'Gemini 4 Hydrogen',
    description: 'Fast, cost-efficient model for routine tasks.',
  },
  {
    value: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    description: 'High-speed agentic workhorse model.',
  },
  {
    value: 'gemini-3.1-pro',
    label: 'Gemini 3.1 Pro',
    description: 'Capable Gemini 3 pro model for coding and reasoning.',
  },
  {
    value: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    description: 'Stable Gemini 2.5 pro model with thinking budget control.',
  },
  {
    value: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    description: 'Fast Gemini 2.5 model for lightweight tasks.',
  },
] satisfies ModelOption[]

const PREFERRED_GEMINI_ORDER = [
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-4-neon',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.1-pro',
  'gemini-3.1-flash-lite',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
]

export type GeminiRawModel = {
  name?: unknown
  displayName?: unknown
  description?: unknown
  inputTokenLimit?: unknown
  outputTokenLimit?: unknown
  supportedGenerationMethods?: unknown
}

type GeminiModelsListResponse = {
  models?: GeminiRawModel[]
  nextPageToken?: unknown
}

function credentialIdentity(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 16)
}

export function getGeminiModelOptions(): ModelOption[] {
  return FALLBACK_GEMINI_MODEL_OPTIONS.map(option => {
    const pricing = getModelPricingString(option.value)
    return {
      ...option,
      description: `${option.description}${pricing ? ` · ${pricing}` : ''} · Static catalog; availability depends on API key and endpoint.`,
    }
  })
}

export function getGeminiModelDiscoveryCacheKey(): string | null {
  if (getAPIProvider() !== 'gemini') return null
  const auth = getGeminiAuthInfo()
  if (!auth) return null
  return `gemini:${getGeminiApiBaseURL(auth.baseUrl)}:api:${credentialIdentity(auth.apiKey)}`
}

export function getGeminiCatalogContextWindow(
  model: string,
): number | undefined {
  const cacheKey = getGeminiModelDiscoveryCacheKey()
  if (!cacheKey) return undefined
  const config = getGlobalConfig()
  if (config.additionalModelOptionsCacheKey !== cacheKey) return undefined
  const slug = model.replace(/^models\//i, '').replace(/\[1m\]$/i, '')
  const option = config.additionalModelOptionsCache?.find(
    o => o.value === slug,
  )
  return option?.contextWindow
}

function isSupportedGeminiChatModel(
  id: string,
  methods: unknown,
): boolean {
  const lower = id.toLowerCase()
  // Exclude non-chat models (embeddings, image/video/audio generation, AQA)
  if (
    lower.includes('embedding') ||
    lower.startsWith('aqa') ||
    lower.startsWith('imagen') ||
    lower.startsWith('veo') ||
    lower.startsWith('lyria') ||
    lower.includes('-tts')
  ) {
    return false
  }
  if (Array.isArray(methods) && methods.length > 0) {
    return methods.some(m => m === 'generateContent')
  }
  return true
}

function preferredRank(id: string): number {
  const lower = id.toLowerCase()
  const exact = PREFERRED_GEMINI_ORDER.indexOf(lower)
  if (exact !== -1) return exact
  const prefix = PREFERRED_GEMINI_ORDER.findIndex(p =>
    lower.startsWith(`${p}-`),
  )
  if (prefix !== -1) return prefix + 0.5
  return Number.POSITIVE_INFINITY
}

export function parseGeminiModelsList(models: GeminiRawModel[]): ModelOption[] {
  const seen = new Set<string>()
  const parsed: ModelOption[] = []

  for (const raw of models) {
    if (!raw || typeof raw !== 'object') continue
    if (typeof raw.name !== 'string') continue
    const id = raw.name.replace(/^models\//i, '').trim()
    if (!id || seen.has(id)) continue
    if (!isSupportedGeminiChatModel(id, raw.supportedGenerationMethods)) {
      continue
    }
    seen.add(id)

    const label =
      typeof raw.displayName === 'string' && raw.displayName.trim()
        ? raw.displayName.trim()
        : id
    const baseDesc =
      typeof raw.description === 'string' && raw.description.trim()
        ? raw.description.trim()
        : id
    const pricing = getModelPricingString(id)
    const contextWindow =
      typeof raw.inputTokenLimit === 'number' &&
      Number.isFinite(raw.inputTokenLimit) &&
      raw.inputTokenLimit > 0
        ? Math.floor(raw.inputTokenLimit)
        : undefined

    parsed.push({
      value: id,
      label,
      description: pricing ? `${baseDesc} · ${pricing}` : baseDesc,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
    })
  }

  parsed.sort((a, b) => {
    const ra = preferredRank(String(a.value ?? ''))
    const rb = preferredRank(String(b.value ?? ''))
    if (ra !== rb) return ra - rb
    return String(a.value ?? '').localeCompare(String(b.value ?? ''))
  })

  return parsed
}

export async function fetchGeminiModelDiscoveryResult(
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<ModelDiscoveryResult | null> {
  if (isEssentialTrafficOnly()) {
    logForDebugging('[Gemini Models] Skipped: Nonessential traffic disabled')
    return null
  }
  if (getAPIProvider() !== 'gemini') return null
  const auth = getGeminiAuthInfo()
  const cacheKey = getGeminiModelDiscoveryCacheKey()
  if (!auth || !cacheKey) return null

  const apiBase = getGeminiApiBaseURL(auth.baseUrl)
  const collected: GeminiRawModel[] = []
  let pageToken: string | undefined

  try {
    for (let page = 0; page < 5; page++) {
      const url = new URL(`${apiBase}/models`)
      url.searchParams.set('pageSize', '100')
      if (pageToken) {
        url.searchParams.set('pageToken', pageToken)
      }

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 5000)
      let resp: Response
      try {
        resp = await fetchImpl(url.toString(), {
          ...getProxyFetchOptions(),
          method: 'GET',
          headers: {
            'x-goog-api-key': auth.apiKey,
            Accept: 'application/json',
          },
          signal: controller.signal,
        })
      } finally {
        clearTimeout(timeoutId)
      }

      if (!resp.ok) {
        logForDebugging(
          `[Gemini Models] Discovery request failed: HTTP ${resp.status}`,
        )
        return null
      }

      const data = (await resp.json()) as GeminiModelsListResponse
      if (Array.isArray(data.models)) {
        collected.push(...data.models)
      }
      if (typeof data.nextPageToken === 'string' && data.nextPageToken) {
        pageToken = data.nextPageToken
      } else {
        break
      }
    }
  } catch (error) {
    logForDebugging(
      `[Gemini Models] Discovery error: ${error instanceof Error ? error.message : String(error)}`,
    )
    return null
  }

  const options = parseGeminiModelsList(collected)
  if (options.length === 0) return null
  return { cacheKey, options }
}
