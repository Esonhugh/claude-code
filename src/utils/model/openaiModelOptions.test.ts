#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import axios from 'axios'
import { setIsInteractive } from '../../bootstrap/state.js'

;(globalThis as typeof globalThis & { MACRO: MacroGlobals }).MACRO = {
  VERSION: 'test',
}

const originalHome = process.env.HOME
const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
const originalOpenAI = process.env.CLAUDE_CODE_USE_OPENAI
const originalAnthropicModel = process.env.ANTHROPIC_MODEL
const originalNodeEnv = process.env.NODE_ENV
const originalOpenAIBaseURL = process.env.OPENAI_BASE_URL
const originalOpenAIAuthToken = process.env.OPENAI_AUTH_TOKEN
const originalOpenAIApiKey = process.env.OPENAI_API_KEY
const originalAnthropicBaseURL = process.env.ANTHROPIC_BASE_URL
const originalAnthropicApiKey = process.env.ANTHROPIC_API_KEY
const originalAnthropicAuthToken = process.env.ANTHROPIC_AUTH_TOKEN
const originalClaudeCodeOAuthToken = process.env.CLAUDE_CODE_OAUTH_TOKEN
const originalGatewayDiscovery =
  process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY
const originalCustomHeaders = process.env.ANTHROPIC_CUSTOM_HEADERS
const originalAxiosGet = axios.get
const tempHome = mkdtempSync(join(tmpdir(), 'claude-openai-model-options-'))

try {
  process.env.HOME = tempHome
  process.env.CLAUDE_CONFIG_DIR = tempHome
  process.env.CLAUDE_CODE_USE_OPENAI = '1'
  process.env.NODE_ENV = 'test'
  delete process.env.ANTHROPIC_MODEL
  delete process.env.OPENAI_BASE_URL
  delete process.env.OPENAI_AUTH_TOKEN
  delete process.env.OPENAI_API_KEY

  const authModule = await import('../auth.js')
  const { setInitialMainLoopModel, setMainLoopModelOverride } = await import(
    '../../bootstrap/state.js'
  )
  const { enableConfigs, saveGlobalConfig } = await import('../config.js')
  const { CACHE_PATHS } = await import('../cachePaths.js')
  const { resetSettingsCache } = await import('../settings/settingsCache.js')
  const openAIModelOptions = await import('./openaiModelOptions.js')
  const { getModelOptions } = await import('./modelOptions.js')

  authModule.getOpenAIAuthInfo.cache.clear?.()
  authModule.getChatGPTOAuthInfo.cache.clear?.()
  setInitialMainLoopModel(null)
  setMainLoopModelOverride(undefined)
  resetSettingsCache()

  assert.deepEqual(
    openAIModelOptions.parseOpenAIModelOptions({
      data: [
        { id: 'gpt-5.6', display_name: 'GPT-5.6', description: 'Online' },
        { id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' },
        { id: 'codex-auto-review', visibility: 'hide' },
        { id: 'gpt-disabled', supported_in_api: false },
      ],
    }),
    [
      { value: 'gpt-5.6', label: 'GPT-5.6', description: 'Online' },
      {
        value: 'codex-auto-review',
        label: 'codex-auto-review (Hidden)',
        description: 'Hidden by OpenAI; API support is enabled.',
      },
    ],
  )
  assert.deepEqual(
    openAIModelOptions.parseOpenAIModelOptions({
      models: [
        { slug: 'gpt-5.5', display_name: 'GPT-5.5' },
        {
          slug: 'codex-auto-review',
          visibility: 'hide',
          description: 'Internal review model',
        },
      ],
    }),
    [
      { value: 'gpt-5.5', label: 'GPT-5.5', description: 'OpenAI model' },
      {
        value: 'codex-auto-review',
        label: 'codex-auto-review (Hidden)',
        description:
          'Hidden by OpenAI; API support is enabled. Internal review model',
      },
    ],
  )

  assert.deepEqual(
    getModelOptions().map(option => option.value),
    ['gpt-5.6-sol', 'gpt-6-astra', 'gpt-5.6-terra', 'gpt-5.6-luna'],
  )
  const { getModelPricingString } = await import('../modelCost.js')
  for (const option of openAIModelOptions.getOpenAIModelOptions()) {
    assert.ok(option.description.includes(getModelPricingString(option.value!)!))
    assert.match(option.description, /availability depends on account and endpoint/)
  }
  assert.match(openAIModelOptions.getOpenAIModelOptions()[0]!.description, /promotional.*2026-09-19/)
  assert.equal(getModelOptions().some(option => option.value === 'sonnet'), false)
  assert.equal(getModelOptions().some(option => option.value === 'opus'), false)

  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'cached-api-token',
    isChatGPT: false,
  })
  const cachedDiscoveryKey =
    openAIModelOptions.getModelDiscoveryCacheKey() ?? undefined
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: [],
    additionalModelOptionsCacheKey: cachedDiscoveryKey,
  }))
  assert.deepEqual(getModelOptions(), [])
  setMainLoopModelOverride('gpt-current-custom')
  assert.deepEqual(getModelOptions(), [
    {
      value: 'gpt-current-custom',
      label: 'gpt-current-custom',
      description: 'Custom model',
    },
  ])
  setMainLoopModelOverride('Gateway/MixedCase')
  assert.deepEqual(getModelOptions().map(option => option.value), ['Gateway/MixedCase'])
  setInitialMainLoopModel('claude-opus-4-6')
  setMainLoopModelOverride(undefined)
  assert.equal(getModelOptions()[0]?.value, 'claude-opus-4-6')
  setInitialMainLoopModel(null)
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: [
      { value: 'gpt-online', label: 'GPT Online', description: 'From API' },
    ],
    additionalModelOptionsCacheKey: cachedDiscoveryKey,
  }))
  assert.equal(getModelOptions()[0]?.value, 'gpt-online')

  // ChatGPT: the default follows the account's /codex/models priority, like
  // Codex CLI; hidden models never become the default.
  const { getDefaultMainLoopModelSetting } = await import('./model.js')
  assert.equal(getDefaultMainLoopModelSetting(), 'gpt-5.6-sol')
  const chatgptModels = openAIModelOptions.parseOpenAIModelOptions({
    models: [
      { slug: 'gpt-older', display_name: 'GPT Older', priority: 6 },
      { slug: 'gpt-hidden-top', visibility: 'hide', priority: 0 },
      { slug: 'gpt-newest', display_name: 'GPT Newest', priority: 1 },
    ],
  })
  assert.deepEqual(
    chatgptModels.map(option => option.value),
    ['gpt-newest', 'gpt-older', 'gpt-hidden-top'],
  )
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'chatgpt-token',
    accountId: 'acct-1',
    isChatGPT: true,
  })
  const chatgptDiscoveryKey =
    openAIModelOptions.getModelDiscoveryCacheKey() ?? undefined
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: chatgptModels,
    additionalModelOptionsCacheKey: chatgptDiscoveryKey,
  }))
  assert.equal(getDefaultMainLoopModelSetting(), 'gpt-newest')

  // ChatGPT effort levels and default come from the catalog row, like Codex (#945).
  const { getDefaultEffortForModel, getSupportedEffortLevelsForModel } = await import('../effort.js')
  const reasoningModels = openAIModelOptions.parseOpenAIModelOptions({
    models: [
      {
        slug: 'gpt-reasoning',
        display_name: 'GPT Reasoning',
        default_reasoning_level: 'low',
        supported_reasoning_levels: [
          { effort: 'low' },
          { effort: 'medium' },
          { effort: 'max' },
          { effort: 'ultra' },
          { effort: 'bogus' },
        ],
      },
    ],
  })
  assert.deepEqual(reasoningModels, [
    {
      value: 'gpt-reasoning',
      label: 'GPT Reasoning',
      description: 'OpenAI model',
      effortOptions: ['low', 'medium', 'max', 'ultra'],
      defaultEffort: 'low',
    },
  ])
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: [...reasoningModels, ...chatgptModels],
  }))
  assert.deepEqual(getSupportedEffortLevelsForModel('gpt-reasoning'), ['low', 'medium', 'max', 'ultra'])
  setIsInteractive(true)
  assert.equal(getDefaultEffortForModel('gpt-reasoning'), 'low')
  setIsInteractive(false)
  assert.equal(getDefaultEffortForModel('gpt-reasoning'), 'high')
  setIsInteractive(true)
  // A row without reasoning levels keeps the static list and no default.
  assert.equal(getSupportedEffortLevelsForModel('gpt-older').includes('none'), true)
  assert.equal(getDefaultEffortForModel('gpt-older'), undefined)
  // ChatGPT context windows come from the catalog row; [1m] opts into its max.
  const { getContextWindowForModel } = await import('../context.js')
  const windowModels = openAIModelOptions.parseOpenAIModelOptions({
    models: [
      { slug: 'gpt-6.1-sol', context_window: 500_000, max_context_window: 872_000 },
      { slug: 'gpt-5.6-sol', context_window: 272_000, max_context_window: 872_000 },
      { slug: 'gpt-capped', context_window: 900_000, max_context_window: 400_000 },
    ],
  })
  assert.deepEqual(
    windowModels.map(({ value, contextWindow, maxContextWindow }) => ({ value, contextWindow, maxContextWindow })),
    [
      { value: 'gpt-6.1-sol', contextWindow: 500_000, maxContextWindow: 872_000 },
      { value: 'gpt-5.6-sol', contextWindow: 272_000, maxContextWindow: 872_000 },
      { value: 'gpt-capped', contextWindow: 900_000, maxContextWindow: 400_000 },
    ],
  )
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: [...windowModels, ...chatgptModels],
  }))
  assert.equal(getContextWindowForModel('gpt-6.1-sol'), 500_000)
  assert.equal(getContextWindowForModel('gpt-5.6-sol'), 272_000)
  assert.equal(getContextWindowForModel('gpt-5.6-sol[1m]'), 872_000)
  assert.equal(getContextWindowForModel('gpt-capped'), 400_000)
  // Without a catalog row the built-in values stay.
  assert.equal(getContextWindowForModel('gpt-older'), 200_000)
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: chatgptModels,
  }))
  assert.equal(getContextWindowForModel('gpt-5.6-sol'), 922_000)
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: chatgptModels.slice(2),
  }))
  assert.equal(getDefaultMainLoopModelSetting(), 'gpt-5.6-sol')
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: chatgptModels,
    additionalModelOptionsCacheKey: 'openai:chatgpt:other-account',
  }))
  assert.equal(getDefaultMainLoopModelSetting(), 'gpt-5.6-sol')
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'cached-api-token',
    isChatGPT: false,
  })
  const apiDataModels = openAIModelOptions.parseOpenAIModelOptions(
    {
      data: [
        { id: 'gpt-online', display_name: 'GPT Online', description: 'From API' },
        { id: 'deepseek-r2', context_length: 262_144 },
        { id: 'gpt-gateway', context_window: 320_000, max_context_window: 922_000 },
      ],
    },
    { includeUnknownModels: true },
  )
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: apiDataModels,
    additionalModelOptionsCacheKey: cachedDiscoveryKey,
  }))
  // API-key and gateway lists carry no priority, so the static default stays.
  assert.equal(getDefaultMainLoopModelSetting(), 'gpt-5.6-sol')
  assert.equal(getContextWindowForModel('deepseek-r2'), 262_144)
  assert.equal(getContextWindowForModel('gpt-gateway'), 320_000)
  assert.equal(getContextWindowForModel('gpt-gateway[1m]'), 922_000)

  const requests: Array<{
    url: string
    headers: Record<string, string> | undefined
    params: Record<string, string> | undefined
  }> = []
  axios.get = (async (
    url: string,
    options?: {
      headers?: Record<string, string>
      params?: Record<string, string>
    },
  ) => {
    requests.push({ url, headers: options?.headers, params: options?.params })
    return {
      data: {
        data: options?.headers?.['anthropic-version']
          ? [
              { id: 'anthropic/claude-gateway', name: 'Claude Gateway', max_input_tokens: 1_000_000 },
              {
                id: 'openai/gpt-router',
                name: 'GPT Router',
                context_length: 262_144,
                visibility: 'hide',
                description: 'Internal gateway route',
              },
            ]
          : url.includes('openrouter.ai')
            ? [{ id: 'openai/gpt-router', name: 'GPT Router' }]
            : [{ id: 'gpt-api', display_name: 'GPT API' }],
      },
    }
  }) as typeof axios.get

  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'api-token',
    isChatGPT: false,
  })
  const apiCacheKey = openAIModelOptions.getModelDiscoveryCacheKey()
  assert.match(apiCacheKey ?? '', /^openai:https:\/\/api\.openai\.com\/v1:api:/)
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'different-api-token',
    isChatGPT: false,
  })
  assert.notEqual(openAIModelOptions.getModelDiscoveryCacheKey(), apiCacheKey)
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'api-token',
    isChatGPT: false,
  })
  process.env.OPENAI_BASE_URL = 'https://openrouter.ai/api///'
  const openRouterCacheKey = openAIModelOptions.getModelDiscoveryCacheKey()
  assert.match(
    openRouterCacheKey ?? '',
    /^openai:https:\/\/openrouter\.ai\/api\/v1:api:/,
  )
  process.env.OPENAI_BASE_URL = 'https://openrouter.ai/api/v1/'
  assert.equal(openAIModelOptions.getModelDiscoveryCacheKey(), openRouterCacheKey)
  delete process.env.OPENAI_BASE_URL
  assert.deepEqual(await openAIModelOptions.fetchModelOptions(), [
    { value: 'gpt-api', label: 'GPT API', description: 'OpenAI model' },
  ])
  assert.equal(requests[0]!.url, 'https://api.openai.com/v1/models')
  assert.equal(requests[0]!.headers?.Authorization, 'Bearer api-token')

  requests.length = 0
  process.env.OPENAI_BASE_URL = 'https://openrouter.ai/api'
  assert.deepEqual(await openAIModelOptions.fetchModelOptions(), [
    {
      value: 'openai/gpt-router',
      label: 'GPT Router',
      description: 'OpenAI model',
    },
  ])
  assert.equal(requests[0]!.url, 'https://openrouter.ai/api/v1/models')
  assert.equal(requests[0]!.headers?.Authorization, 'Bearer api-token')
  delete process.env.OPENAI_BASE_URL

  requests.length = 0
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'chatgpt-token',
    accountId: 'account-123',
    isChatGPT: true,
  })
  const chatGPTCacheKey = openAIModelOptions.getModelDiscoveryCacheKey()
  assert.equal(chatGPTCacheKey, 'openai:chatgpt:account-123')
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'chatgpt-token',
    accountId: 'account-456',
    isChatGPT: true,
  })
  assert.equal(
    openAIModelOptions.getModelDiscoveryCacheKey(),
    'openai:chatgpt:account-456',
  )
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'chatgpt-token-without-account',
    isChatGPT: true,
  })
  assert.equal(
    openAIModelOptions.getModelDiscoveryCacheKey(),
    'openai:chatgpt:' +
      createHash('sha256')
        .update('chatgpt-token-without-account')
        .digest('hex')
        .slice(0, 16),
  )
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'chatgpt-token',
    accountId: 'account-123',
    isChatGPT: true,
  })
  await openAIModelOptions.fetchModelOptions()
  assert.equal(requests[0]!.url, 'https://chatgpt.com/backend-api/codex/models')
  assert.equal(requests[0]!.headers?.['chatgpt-account-id'], 'account-123')
  assert.equal(requests[0]!.headers?.version, '0.170.0')
  assert.deepEqual(requests[0]!.params, { client_version: '0.170.0' })

  requests.length = 0
  delete process.env.CLAUDE_CODE_USE_OPENAI
  process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = '1'
  process.env.ANTHROPIC_BASE_URL = 'https://openrouter.ai/api'
  process.env.ANTHROPIC_API_KEY = 'gateway-key'
  delete process.env.ANTHROPIC_AUTH_TOKEN
  process.env.ANTHROPIC_CUSTOM_HEADERS = [
    'authorization: Bearer custom-gateway-token',
    'x-api-key: custom-gateway-key',
  ].join('\n')
  assert.equal(openAIModelOptions.getModelDiscoveryCacheKey(), null)
  await openAIModelOptions.fetchGatewayModels()
  assert.equal(requests[0]!.url, 'https://openrouter.ai/api/v1/models')
  assert.equal(requests[0]!.headers?.['x-api-key'], 'custom-gateway-key')
  assert.equal(
    requests[0]!.headers?.authorization,
    'Bearer custom-gateway-token',
  )
  assert.deepEqual(requests[0]!.params, { limit: 1000 })
  // The window the gateway reports, under either field name; none for unlisted ids.
  assert.equal(openAIModelOptions.getGatewayModelContextWindow('anthropic/claude-gateway'), 1_000_000)
  assert.equal(openAIModelOptions.getGatewayModelContextWindow('openai/gpt-router'), 262_144)
  assert.equal(openAIModelOptions.getGatewayModelContextWindow('other-model'), undefined)
  assert.equal(getContextWindowForModel('openai/gpt-router'), 262_144)
  assert.equal(getContextWindowForModel('other-model'), 200_000)
  assert.deepEqual(openAIModelOptions.getGatewayModelOptions(), [
    {
      value: 'anthropic/claude-gateway',
      label: 'Claude Gateway',
      description: 'From gateway',
    },
    {
      value: 'openai/gpt-router',
      label: 'GPT Router (Hidden)',
      description:
        'Hidden by gateway; API support is enabled. Internal gateway route',
    },
  ])
  process.env.ANTHROPIC_CUSTOM_HEADERS = [
    'Authorization: Bearer different-custom-gateway-token',
    'x-api-key: custom-gateway-key',
  ].join('\n')
  assert.deepEqual(openAIModelOptions.getGatewayModelOptions(), [])
  process.env.ANTHROPIC_CUSTOM_HEADERS = [
    'authorization: Bearer custom-gateway-token',
    'x-api-key: custom-gateway-key',
  ].join('\n')
  assert.equal(openAIModelOptions.getGatewayModelOptions().length, 2)
  const cachedGatewayModels = JSON.parse(
    readFileSync(CACHE_PATHS.gatewayModels(), 'utf8'),
  ) as { cacheKey: string; models: unknown[] }
  assert.match(
    cachedGatewayModels.cacheKey,
    /^anthropic:https:\/\/openrouter\.ai\/api\/v1:auth:/,
  )
  assert.equal(cachedGatewayModels.models.length, 2)
  assert.equal(statSync(CACHE_PATHS.gatewayModels()).mode & 0o777, 0o600)

  process.env.ANTHROPIC_CUSTOM_HEADERS = [
    'authorization: Bearer custom-gateway-token',
    'x-api-key: custom-gateway-key',
    'X-Tenant-ID: tenant-b',
  ].join('\n')
  assert.deepEqual(openAIModelOptions.getGatewayModelOptions(), [])
  process.env.ANTHROPIC_CUSTOM_HEADERS = [
    'authorization: Bearer custom-gateway-token',
    'x-api-key: custom-gateway-key',
  ].join('\n')

  process.env.ANTHROPIC_BASE_URL = 'https://openrouter.ai/api/v1/'
  assert.equal(openAIModelOptions.getGatewayModelOptions().length, 2)
  process.env.ANTHROPIC_BASE_URL = 'https://openrouter.ai/api'
  delete process.env.ANTHROPIC_CUSTOM_HEADERS
  process.env.ANTHROPIC_API_KEY = 'different-gateway-key'
  assert.equal(openAIModelOptions.getModelDiscoveryCacheKey(), null)
  assert.deepEqual(openAIModelOptions.getGatewayModelOptions(), [])
  process.env.ANTHROPIC_API_KEY = 'gateway-key'
  process.env.ANTHROPIC_CUSTOM_HEADERS = [
    'authorization: Bearer custom-gateway-token',
    'x-api-key: custom-gateway-key',
  ].join('\n')
  assert.deepEqual(openAIModelOptions.getGatewayModelOptions(), [
    {
      value: 'anthropic/claude-gateway',
      label: 'Claude Gateway',
      description: 'From gateway',
    },
    {
      value: 'openai/gpt-router',
      label: 'GPT Router (Hidden)',
      description:
        'Hidden by gateway; API support is enabled. Internal gateway route',
    },
  ])
  assert.equal(await openAIModelOptions.fetchModelOptions(), null)

  const gatewayOptions = [
    {
      value: 'anthropic/claude-gateway',
      label: 'Claude Gateway',
      description: 'From gateway',
    },
    {
      value: 'openai/gpt-router',
      label: 'GPT Router (Hidden)',
      description:
        'Hidden by gateway; API support is enabled. Internal gateway route',
    },
  ]
  assert.deepEqual(
    gatewayOptions.every(option =>
      getModelOptions().some(current => current.value === option.value),
    ),
    true,
  )

  // Gateway discovery is on by default; only an explicit 0 turns it off.
  delete process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY
  assert.equal(openAIModelOptions.isModelDiscoveryEnabled(), true)
  requests.length = 0
  // CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC keeps the default-on discovery
  // off the network; an explicit =1 still asks the gateway (as official does).
  const originalNonessential = process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
  process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  await openAIModelOptions.fetchGatewayModels()
  assert.equal(requests.length, 0)
  process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = '1'
  await openAIModelOptions.fetchGatewayModels()
  assert.equal(requests.length, 1)
  delete process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY
  if (originalNonessential === undefined) {
    delete process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
  } else {
    process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = originalNonessential
  }
  requests.length = 0
  process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = '0'
  assert.equal(openAIModelOptions.isModelDiscoveryEnabled(), false)
  assert.equal(await openAIModelOptions.fetchModelOptions(), null)
  assert.equal(requests.length, 0)

  const firstPartyBootstrapOption = {
    value: 'claude-bootstrap-extra',
    label: 'Claude Bootstrap Extra',
    description: 'From first-party bootstrap',
  }
  process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com'
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: [firstPartyBootstrapOption],
    additionalModelOptionsCacheKey:
      openAIModelOptions.getFirstPartyModelCacheKey() ?? undefined,
  }))
  assert.equal(
    getModelOptions().some(
      option => option.value === firstPartyBootstrapOption.value,
    ),
    true,
  )

  process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = '1'
  delete process.env.ANTHROPIC_BASE_URL
  assert.equal(openAIModelOptions.isModelDiscoveryEnabled(), false)
  assert.equal(
    getModelOptions().some(option => option.value === 'anthropic/claude-gateway'),
    false,
  )
  assert.equal(
    getModelOptions().some(option => option.value === 'openai/gpt-router'),
    false,
  )
  assert.equal(await openAIModelOptions.fetchModelOptions(), null)
  assert.equal(requests.length, 0)

  process.env.ANTHROPIC_BASE_URL = 'https://gateway.example'
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_AUTH_TOKEN
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'unsupported-gateway-oauth-token'
  assert.equal(openAIModelOptions.isModelDiscoveryEnabled(), true)
  assert.equal(await openAIModelOptions.fetchModelOptions(), null)
  assert.equal(requests.length, 0)
  // OAuth cannot build a gateway credential, and a first-party bootstrap cache
  // must not leak into a gateway endpoint.
  assert.equal(openAIModelOptions.getModelDiscoveryCacheKey(), null)
  assert.equal(
    getModelOptions().some(
      option => option.value === firstPartyBootstrapOption.value,
    ),
    false,
  )

  // A first-party base URL is served by the bootstrap endpoint; discovery
  // must not take it over.
  process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com'
  assert.equal(openAIModelOptions.isModelDiscoveryEnabled(), false)
  assert.equal(await openAIModelOptions.fetchModelOptions(), null)
  assert.equal(requests.length, 0)
  assert.equal(
    getModelOptions().some(
      option => option.value === firstPartyBootstrapOption.value,
    ),
    false,
  )
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN
  process.env.ANTHROPIC_API_KEY = 'gateway-key'
  assert.equal(
    getModelOptions().some(
      option => option.value === firstPartyBootstrapOption.value,
    ),
    true,
  )
  process.env.ANTHROPIC_BASE_URL = 'https://gateway.example'

  // Managed (/login / Web UI) API key + Bearer fallback when a gateway refuses x-api-key with 401.
  {
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_AUTH_TOKEN
    delete process.env.ANTHROPIC_CUSTOM_HEADERS
    process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = '1'
    process.env.ANTHROPIC_BASE_URL = 'https://managed-gateway.example'
    const savedAxiosGet = axios.get
    const savedNodeEnv = process.env.NODE_ENV
    const savedCi = process.env.CI
    const seenHeaders: Array<Record<string, unknown> | undefined> = []
    try {
      enableConfigs()
      process.env.NODE_ENV = 'production'
      delete process.env.CI
      await authModule.saveApiKey('sk-ant-managed-gateway-key')
      assert.equal(openAIModelOptions.hasCurrentGatewayModelCache(), false)
      axios.get = (async (_url: string, config?: { headers?: Record<string, unknown> }) => {
        seenHeaders.push(config?.headers)
        if (seenHeaders.length === 1) {
          throw new axios.AxiosError(
            'Unauthorized',
            'ERR_BAD_REQUEST',
            undefined,
            undefined,
            { status: 401, data: {}, headers: {}, statusText: 'Unauthorized', config: {} as never },
          )
        }
        return {
          data: { data: [{ id: 'kimi-k3', display_name: 'Kimi K3' }] },
        }
      }) as typeof axios.get
      await openAIModelOptions.fetchGatewayModels()
      assert.equal(seenHeaders.length, 2)
      assert.equal(seenHeaders[0]?.['x-api-key'], 'sk-ant-managed-gateway-key')
      assert.equal(seenHeaders[1]?.['Authorization'], 'Bearer sk-ant-managed-gateway-key')
      assert.equal(openAIModelOptions.hasCurrentGatewayModelCache(), true)
      assert.deepEqual(openAIModelOptions.getGatewayModelOptions(), [
        { value: 'kimi-k3', label: 'Kimi K3', description: 'From gateway' },
      ])

      // Also retry with Bearer when a gateway returns HTTP 200 with a JSON error instead of HTTP 401.
      process.env.ANTHROPIC_BASE_URL = 'https://newapi-200-gateway.example'
      assert.equal(openAIModelOptions.hasCurrentGatewayModelCache(), false)
      seenHeaders.length = 0
      axios.get = (async (_url: string, config?: { headers?: Record<string, unknown> }) => {
        seenHeaders.push(config?.headers)
        if (!config?.headers?.['Authorization']) {
          return { data: { success: false, message: 'token required' } }
        }
        return {
          data: { data: [{ id: 'gpt-6.1-sol-full', display_name: 'gpt-6.1-sol-满血版' }] },
        }
      }) as typeof axios.get
      await openAIModelOptions.fetchGatewayModels()
      assert.equal(seenHeaders.length, 2)
      assert.equal(seenHeaders[0]?.['x-api-key'], 'sk-ant-managed-gateway-key')
      assert.equal(seenHeaders[1]?.['Authorization'], 'Bearer sk-ant-managed-gateway-key')
      assert.equal(openAIModelOptions.hasCurrentGatewayModelCache(), true)
      assert.deepEqual(openAIModelOptions.getGatewayModelOptions(), [
        { value: 'gpt-6.1-sol-full', label: 'gpt-6.1-sol-满血版', description: 'From gateway' },
      ])
    } finally {
      axios.get = savedAxiosGet
      await authModule.removeApiKey()
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = savedNodeEnv
      if (savedCi === undefined) delete process.env.CI
      else process.env.CI = savedCi
      delete process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY
    }
  }

  process.env.CLAUDE_CODE_USE_OPENAI = '1'
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'api-token',
    isChatGPT: false,
  })
  axios.get = (async () => {
    throw new Error('network unavailable')
  }) as typeof axios.get
  assert.equal(await openAIModelOptions.fetchModelOptions(), null)

  // Custom OpenAI-compatible gateways return data.data with context lengths.
  const customModels = openAIModelOptions.parseOpenAIModelOptions(
    {
      data: [
        { id: 'neo/deepseek-flash', max_input_tokens: 1_000_000 },
        { id: 'neo/grok-4.7', context_window: 500_000 },
        { id: 'abliteration/abliterated-model', context_length: 262_144 },
        { id: 'priority/valid', max_input_tokens: 300_000, context_window: 500_000 },
        { id: 'priority/zero', max_input_tokens: 0, context_window: 256_000 },
        { id: 'priority/empty', max_input_tokens: '', context_window: 192_000 },
      ],
    },
    { includeUnknownModels: true },
  )
  assert.deepEqual(
    customModels.map(m => ({ value: m.value, contextWindow: m.contextWindow })),
    [
      { value: 'neo/deepseek-flash', contextWindow: 1_000_000 },
      { value: 'neo/grok-4.7', contextWindow: 500_000 },
      { value: 'abliteration/abliterated-model', contextWindow: 262_144 },
      { value: 'priority/valid', contextWindow: 300_000 },
      { value: 'priority/zero', contextWindow: 256_000 },
      { value: 'priority/empty', contextWindow: 192_000 },
    ],
  )
  authModule.getOpenAIAuthInfo.cache.set(undefined, {
    accessToken: 'custom-api-key',
    isChatGPT: false,
  })
  const customKey = openAIModelOptions.getModelDiscoveryCacheKey() ?? undefined
  saveGlobalConfig(current => ({
    ...current,
    additionalModelOptionsCache: customModels,
    additionalModelOptionsCacheKey: customKey,
  }))
  assert.equal(getContextWindowForModel('neo/deepseek-flash'), 1_000_000)
  assert.equal(getContextWindowForModel('neo/grok-4.7'), 500_000)
  assert.equal(getContextWindowForModel('abliteration/abliterated-model'), 262_144)

  // Gateway discovery must not permanently latch an empty map if queried before credentials/cache exist.
  delete process.env.CLAUDE_CODE_USE_OPENAI
  process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = '1'
  process.env.ANTHROPIC_BASE_URL = 'https://gw-late.example.com'
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_AUTH_TOKEN
  assert.equal(openAIModelOptions.getGatewayModelContextWindow('late/model'), undefined)
  process.env.ANTHROPIC_API_KEY = 'late-gw-key'
  axios.get = (async () => ({
    status: 200,
    data: { data: [{ id: 'late/model', max_input_tokens: 400_000 }] },
  })) as typeof axios.get
  await openAIModelOptions.fetchGatewayModels()
  assert.equal(openAIModelOptions.getGatewayModelContextWindow('late/model'), 400_000)

  // Stale in-flight gateway response must not overwrite cache after baseUrl/key changed.
  process.env.ANTHROPIC_BASE_URL = 'https://gw-slow.example.com'
  process.env.ANTHROPIC_API_KEY = 'slow-gw-key'
  axios.get = (async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://gw-fast.example.com'
    process.env.ANTHROPIC_API_KEY = 'fast-gw-key'
    return {
      status: 200,
      data: { data: [{ id: 'stale/model', max_input_tokens: 999_000 }] },
    }
  }) as typeof axios.get
  await openAIModelOptions.fetchGatewayModels()
  assert.equal(openAIModelOptions.getGatewayModelContextWindow('stale/model'), undefined)
} finally {
  axios.get = originalAxiosGet
  const authModule = await import('../auth.js')
  authModule.getOpenAIAuthInfo.cache.clear?.()
  authModule.getChatGPTOAuthInfo.cache.clear?.()
  const { setInitialMainLoopModel, setMainLoopModelOverride } = await import(
    '../../bootstrap/state.js'
  )
  const { resetSettingsCache } = await import('../settings/settingsCache.js')
  setInitialMainLoopModel(null)
  setMainLoopModelOverride(undefined)
  resetSettingsCache()
  if (originalHome === undefined) delete process.env.HOME
  else process.env.HOME = originalHome
  if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  if (originalOpenAI === undefined) delete process.env.CLAUDE_CODE_USE_OPENAI
  else process.env.CLAUDE_CODE_USE_OPENAI = originalOpenAI
  if (originalAnthropicModel === undefined) delete process.env.ANTHROPIC_MODEL
  else process.env.ANTHROPIC_MODEL = originalAnthropicModel
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = originalNodeEnv
  if (originalOpenAIBaseURL === undefined) delete process.env.OPENAI_BASE_URL
  else process.env.OPENAI_BASE_URL = originalOpenAIBaseURL
  if (originalOpenAIAuthToken === undefined) delete process.env.OPENAI_AUTH_TOKEN
  else process.env.OPENAI_AUTH_TOKEN = originalOpenAIAuthToken
  if (originalOpenAIApiKey === undefined) delete process.env.OPENAI_API_KEY
  else process.env.OPENAI_API_KEY = originalOpenAIApiKey
  if (originalAnthropicBaseURL === undefined) delete process.env.ANTHROPIC_BASE_URL
  else process.env.ANTHROPIC_BASE_URL = originalAnthropicBaseURL
  if (originalAnthropicApiKey === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = originalAnthropicApiKey
  if (originalAnthropicAuthToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN
  else process.env.ANTHROPIC_AUTH_TOKEN = originalAnthropicAuthToken
  if (originalClaudeCodeOAuthToken === undefined) {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN
  } else {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = originalClaudeCodeOAuthToken
  }
  if (originalGatewayDiscovery === undefined) {
    delete process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY
  } else {
    process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY =
      originalGatewayDiscovery
  }
  if (originalCustomHeaders === undefined) {
    delete process.env.ANTHROPIC_CUSTOM_HEADERS
  } else {
    process.env.ANTHROPIC_CUSTOM_HEADERS = originalCustomHeaders
  }
  rmSync(tempHome, { recursive: true, force: true })
}

console.log('openaiModelOptions.test.ts passed')
