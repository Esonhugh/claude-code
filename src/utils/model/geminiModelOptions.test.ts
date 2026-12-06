import { afterEach, describe, expect, test } from 'bun:test'
import { clearGeminiAuthCaches } from '../../services/gemini-auth/storage.js'
import { getContextWindowForModel } from '../context.js'
import { calculateUSDCost, getModelPricingString } from '../modelCost.js'
import { modelSupportsToolReference } from '../toolSearch.js'
import { GEMINI_MODEL_CONFIG } from './configs.js'
import {
  fetchGeminiModelDiscoveryResult,
  getGeminiModelDiscoveryCacheKey,
  getGeminiModelOptions,
  parseGeminiModelsList,
} from './geminiModelOptions.js'
import {
  getDefaultHaikuModel,
  getDefaultOpusModel,
  getDefaultSonnetModel,
} from './model.js'
import { getAPIProvider } from './providers.js'

const savedEnv = {
  CLAUDE_CODE_USE_GEMINI: process.env.CLAUDE_CODE_USE_GEMINI,
  CLAUDE_CODE_USE_OPENAI: process.env.CLAUDE_CODE_USE_OPENAI,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
  CLAUDE_CODE_DISABLE_1M_CONTEXT: process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT,
  ENABLE_TOOL_SEARCH: process.env.ENABLE_TOOL_SEARCH,
  ANTHROPIC_DEFAULT_OPUS_MODEL: process.env.ANTHROPIC_DEFAULT_OPUS_MODEL,
  ANTHROPIC_DEFAULT_SONNET_MODEL: process.env.ANTHROPIC_DEFAULT_SONNET_MODEL,
  ANTHROPIC_DEFAULT_HAIKU_MODEL: process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
}

afterEach(() => {
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
  clearGeminiAuthCaches()
})

describe('Gemini provider model discovery, defaults, context, pricing, and caching guards', () => {
  test('detects gemini provider and maps model aliases to GEMINI_MODEL_CONFIG', () => {
    delete process.env.CLAUDE_CODE_USE_OPENAI
    delete process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
    delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
    delete process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
    process.env.CLAUDE_CODE_USE_GEMINI = '1'

    expect(getAPIProvider()).toBe('gemini')
    expect(getDefaultOpusModel()).toBe(GEMINI_MODEL_CONFIG.opus)
    expect(getDefaultSonnetModel()).toBe(GEMINI_MODEL_CONFIG.sonnet)
    expect(getDefaultHaikuModel()).toBe(GEMINI_MODEL_CONFIG.haiku)
  })

  test('disables tool search by default on Gemini to keep tools prefix cache-stable', () => {
    delete process.env.ENABLE_TOOL_SEARCH
    delete process.env.CLAUDE_CODE_USE_OPENAI
    process.env.CLAUDE_CODE_USE_GEMINI = '1'
    expect(modelSupportsToolReference('gemini-4-carbon')).toBe(false)
  })

  test('parses and ranks Gemini /models payloads while filtering non-chat models', () => {
    const options = parseGeminiModelsList([
      {
        name: 'models/text-embedding-004',
        displayName: 'Text Embedding',
        supportedGenerationMethods: ['embedContent'],
      },
      {
        name: 'models/imagen-3.0-generate-002',
        displayName: 'Imagen 3',
        supportedGenerationMethods: ['predict'],
      },
      {
        name: 'models/gemini-2.5-flash',
        displayName: 'Gemini 2.5 Flash',
        description: 'Fast model',
        inputTokenLimit: 1_048_576,
        supportedGenerationMethods: ['generateContent', 'countTokens'],
      },
      {
        name: 'models/gemini-4-carbon',
        displayName: 'Gemini 4 Carbon',
        description: 'Flagship coding model',
        inputTokenLimit: 1_000_000,
        supportedGenerationMethods: ['generateContent'],
      },
    ])

    expect(options.map(o => o.value)).toEqual([
      'gemini-4-carbon',
      'gemini-2.5-flash',
    ])
    expect(options[0]!.contextWindow).toBe(1_000_000)
    expect(options[0]!.description).toContain('$4/$20 per Mtok')
  })

  test('fetches paginated /models with x-goog-api-key header', async () => {
    delete process.env.CLAUDE_CODE_USE_OPENAI
    process.env.CLAUDE_CODE_USE_GEMINI = '1'
    process.env.GEMINI_API_KEY = 'AIzaDiscoveryKey'
    process.env.GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com'
    clearGeminiAuthCaches()

    const requestedUrls: string[] = []
    const fetchMock: typeof fetch = (async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      requestedUrls.push(url)
      expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(
        'AIzaDiscoveryKey',
      )
      if (!url.includes('pageToken=')) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-4-neon',
                displayName: 'Gemini 4 Neon',
                inputTokenLimit: 1_000_000,
                supportedGenerationMethods: ['generateContent'],
              },
            ],
            nextPageToken: 'page-2',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-4-carbon',
              displayName: 'Gemini 4 Carbon',
              inputTokenLimit: 1_000_000,
              supportedGenerationMethods: ['generateContent'],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch

    const result = await fetchGeminiModelDiscoveryResult(fetchMock)
    expect(requestedUrls).toHaveLength(2)
    expect(result?.cacheKey).toBe(getGeminiModelDiscoveryCacheKey()!)
    expect(result?.options.map(o => o.value)).toEqual([
      'gemini-4-carbon',
      'gemini-4-neon',
    ])
  })

  test('provides static fallback catalog, 1M context window, and accurate Gemini cache pricing', () => {
    const fallback = getGeminiModelOptions()
    expect(fallback.length).toBeGreaterThanOrEqual(5)
    expect(fallback[0]!.value).toBe('gemini-4-carbon')
    expect(fallback[0]!.description).toContain('$4/$20 per Mtok')

    delete process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT
    expect(getContextWindowForModel('gemini-4-carbon')).toBe(1_000_000)
    expect(getContextWindowForModel('gemini-2.5-pro')).toBe(1_000_000)
    process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT = '1'
    expect(getContextWindowForModel('gemini-4-carbon')).toBe(200_000)

    expect(getModelPricingString('gemini-2.5-pro-preview-06-05')).toContain(
      '$1.25/$10 per Mtok',
    )
    // Gemini 4 Carbon: $4/M input, $0.20/M cache read (95% discount), $20/M output
    const cost = calculateUSDCost('gemini-4-carbon', {
      input_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
      cache_creation_input_tokens: 0,
      output_tokens: 1_000_000,
    } as any)
    expect(cost).toBeCloseTo(24.2, 6)
  })
})
