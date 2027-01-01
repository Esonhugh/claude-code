// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
/**
 * Ensure that any model codenames introduced here are also added to
 * scripts/excluded-strings.txt to avoid leaking them.
 */
import { getMainLoopModelOverride } from '../../bootstrap/state.js'
import {
  getAnthropicApiKeyWithSource,
  getOpenAIAuthInfo,
  getSubscriptionType,
  isClaudeAISubscriber,
  isProSubscriber,
} from '../auth.js'
import { getGlobalConfig } from '../config.js'
import {
  has1mContext,
  isNative1MModel,
  is1mContextDisabled,
  modelSupports1M,
} from '../context.js'
import { GEMINI_MODEL_CONFIG, OPENAI_MODEL_CONFIG } from './configs.js'
import { getModelStrings, resolveOverriddenModel } from './modelStrings.js'
import { formatModelPricing, getOpusCostTier } from '../modelCost.js'
import { getSettings_DEPRECATED } from '../settings/settings.js'
import type { PermissionMode } from '../permissions/PermissionMode.js'
import {
  getAPIProvider,
  isFirstPartyAnthropicBaseUrl,
  isFirstPartyOpenAIBaseUrl,
} from './providers.js'
import { LIGHTNING_BOLT } from '../../constants/figures.js'
import { isModelAllowed } from './modelAllowlist.js'
import { getServedDefaultModel } from './servedModelCatalog.js'
import {
  getModelDiscoveryCacheKey,
  getOpenAIServedDefaultModel,
} from './openaiModelOptions.js'
import { type ModelAlias, isModelAlias } from './aliases.js'
import { capitalize } from '../stringUtils.js'
import { isAnt } from 'src/utils/userType.js'


export type ModelShortName = string
export type ModelName = string
export type ModelSetting = ModelName | ModelAlias | null

export function getSmallFastModel(): ModelName {
  if (process.env.ANTHROPIC_SMALL_FAST_MODEL) {
    return process.env.ANTHROPIC_SMALL_FAST_MODEL
  }
  // Official 2.1.311: a first-party session on a custom base URL without a
  // Console API key sends helper requests to the main loop model, because
  // the endpoint may not serve Haiku.
  if (
    getAPIProvider() === 'firstParty' &&
    !process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL &&
    !isFirstPartyAnthropicBaseUrl() &&
    !hasConsoleApiKey()
  ) {
    return getMainLoopModel()
  }
  // On a custom OpenAI-compatible gateway (non-ChatGPT, non-api.openai.com),
  // avoid defaulting helper queries to gpt-5.6-luna which gateways rarely serve.
  if (
    getAPIProvider() === 'openai' &&
    !process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL &&
    !isFirstPartyOpenAIBaseUrl() &&
    !getOpenAIAuthInfo()?.isChatGPT
  ) {
    if (getUserSpecifiedModelSetting()) {
      return getMainLoopModel()
    }
    const config = getGlobalConfig()
    const firstDiscovered =
      config.additionalModelOptionsCacheKey === getModelDiscoveryCacheKey()
        ? config.additionalModelOptionsCache?.find(
            o => typeof o?.value === 'string' && !o.label?.endsWith(' (Hidden)'),
          )?.value
        : undefined
    return firstDiscovered || getMainLoopModel()
  }
  return getDefaultHaikuModel()
}

function hasConsoleApiKey(): boolean {
  if (process.env.ANTHROPIC_AUTH_TOKEN) return false
  const { key, source } = getAnthropicApiKeyWithSource({
    skipRetrievingKeyFromApiKeyHelper: true,
  })
  return (
    !!key && source !== '/login managed key' && key.startsWith('sk-ant-api')
  )
}

export function isNonCustomOpusModel(model: ModelName): boolean {
  return (
    model === getModelStrings().opus40 ||
    model === getModelStrings().opus41 ||
    model === getModelStrings().opus45 ||
    model === getModelStrings().opus46 ||
    model === getModelStrings().opus47 ||
    model === getModelStrings().opus48 ||
    model === getModelStrings().opus50 ||
    model === getModelStrings().opus55
  )
}

/**
 * Helper to get the model from /model (including via /config), the --model flag, environment variable,
 * or the saved settings. The returned value can be a model alias if that's what the user specified.
 * Undefined if the user didn't configure anything, in which case we fall back to
 * the default (null).
 *
 * Priority order within this function:
 * 1. Model override during session (from /model command) - highest priority
 * 2. Model override at startup (from --model flag)
 * 3. ANTHROPIC_MODEL environment variable
 * 4. Settings (from user's saved settings)
 */
export function getUserSpecifiedModelSetting(): ModelSetting | undefined {
  let specifiedModel: ModelSetting | undefined

  const modelOverride = getMainLoopModelOverride()
  if (modelOverride !== undefined) {
    specifiedModel = modelOverride
  } else {
    const settings = getSettings_DEPRECATED() || {}
    const provider = getAPIProvider()
    const savedModel =
      provider === 'openai'
        ? settings.openaiModel || settings.model
        : provider === 'gemini'
          ? settings.geminiModel || settings.model
          : settings.model
    specifiedModel = process.env.ANTHROPIC_MODEL || savedModel || undefined
  }

  // Ignore the user-specified model if it's not in the availableModels allowlist.
  if (specifiedModel && !isModelAllowed(specifiedModel)) {
    return undefined
  }

  return specifiedModel
}

/**
 * Get the main loop model to use for the current session.
 *
 * Model Selection Priority Order:
 * 1. Model override during session (from /model command) - highest priority
 * 2. Model override at startup (from --model flag)
 * 3. ANTHROPIC_MODEL environment variable
 * 4. Settings (from user's saved settings)
 * 5. Built-in default
 *
 * @returns The resolved model name to use
 */
export function getMainLoopModel(): ModelName {
  const model = getUserSpecifiedModelSetting()
  if (model !== undefined && model !== null) {
    return parseUserSpecifiedModel(model)
  }
  return getDefaultMainLoopModel()
}

export function getDefaultFableModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_FABLE_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_FABLE_MODEL
  }
  return getAPIProvider() === 'firstParty'
    ? getModelStrings().fable51
    : getDefaultOpusModel()
}

export function getBestModel(): ModelName {
  return getDefaultFableModel()
}

// @[MODEL LAUNCH]: Update the default Opus model (3P providers may lag so keep defaults unchanged).
export function getDefaultOpusModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_OPUS_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  }
  const provider = getAPIProvider()
  if (provider === 'openai') {
    return getOpenAIServedDefaultModel() ?? OPENAI_MODEL_CONFIG.opus
  }
  if (provider === 'gemini') {
    return GEMINI_MODEL_CONFIG.opus
  }
  // Keep established SDK/endpoint defaults for third-party providers.
  return provider === 'firstParty'
    ? getModelStrings().opus55
    : getModelStrings().opus46
}

// @[MODEL LAUNCH]: Update the default Sonnet model (3P providers may lag so keep defaults unchanged).
export function getDefaultSonnetModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_SONNET_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
  }
  const provider = getAPIProvider()
  if (provider === 'openai') return OPENAI_MODEL_CONFIG.sonnet
  if (provider === 'gemini') return GEMINI_MODEL_CONFIG.sonnet
  return provider === 'firstParty'
    ? getModelStrings().sonnet55
    : getModelStrings().sonnet45
}

// @[MODEL LAUNCH]: Update the default Haiku model (3P providers may lag so keep defaults unchanged).
export function getDefaultHaikuModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
  }

  const provider = getAPIProvider()
  if (provider === 'openai') return OPENAI_MODEL_CONFIG.haiku
  if (provider === 'gemini') return GEMINI_MODEL_CONFIG.haiku
  return provider === 'firstParty'
    ? getModelStrings().haiku55
    : getModelStrings().haiku45
}

/**
 * Get the model to use for runtime, depending on the runtime context.
 * @param params Subset of the runtime context to determine the model to use.
 * @returns The model to use
 */
export function getRuntimeMainLoopModel(params: {
  permissionMode: PermissionMode
  mainLoopModel: string
  exceeds200kTokens?: boolean
}): ModelName {
  const { permissionMode, mainLoopModel, exceeds200kTokens = false } = params

  // opusplan uses Opus in plan mode without [1m] suffix.
  if (
    getUserSpecifiedModelSetting() === 'opusplan' &&
    permissionMode === 'plan' &&
    !exceeds200kTokens
  ) {
    return getDefaultOpusModel()
  }

  // sonnetplan by default
  if (getUserSpecifiedModelSetting() === 'haiku' && permissionMode === 'plan') {
    return getDefaultSonnetModel()
  }

  return mainLoopModel
}

/**
 * Provider fallback only; explicit session, environment and settings win.
 * An org-configured served default outranks ANTHROPIC_DEFAULT_MODEL, which in
 * turn outranks the account's served default and the built-in default.
 */
export function getDefaultMainLoopModelSetting(): ModelName | ModelAlias {
  const served = getUsableServedDefaultModel()
  if (served?.orgConfigured) return served.model
  return getEnvDefaultModelSetting() ?? served?.model ?? getDefaultOpusModel()
}

function getEnvDefaultModelSetting(): ModelName | undefined {
  const value = process.env.ANTHROPIC_DEFAULT_MODEL?.trim()
  if (!value) return undefined
  const normalized = value.toLowerCase()
  if (normalized === 'default' || normalized === 'inherit') return undefined
  return isModelAllowed(value) ? value : undefined
}

// Official builds take the served default unless an env override pins the
// default family or the served model is an alias this build cannot vet.
function getUsableServedDefaultModel():
  | { model: ModelName; orgConfigured: boolean }
  | undefined {
  if (getAPIProvider() !== 'firstParty') return undefined
  if (process.env.ANTHROPIC_DEFAULT_OPUS_MODEL) return undefined
  const served = getServedDefaultModel()
  if (!served || isModelAlias(served.model.toLowerCase())) return undefined
  const compiled = new Set<string>(Object.values(getModelStrings()))
  if (!compiled.has(served.model) || !isModelAllowed(served.model)) {
    return undefined
  }
  return served
}

/**
 * Synchronous operation to get the default main loop model to use
 * (bypassing any user-specified values).
 */
export function getDefaultMainLoopModel(): ModelName {
  return parseUserSpecifiedModel(getDefaultMainLoopModelSetting())
}

// @[MODEL LAUNCH]: Add a canonical name mapping for the new model below.
/**
 * Pure string-match that strips date/provider suffixes from a first-party model
 * name. Input must already be a 1P-format ID (e.g. 'claude-3-7-sonnet-20250219',
 * 'us.anthropic.claude-opus-4-6-v1:0'). Does not touch settings, so safe at
 * module top-level (see MODEL_COSTS in modelCost.ts).
 */
export function firstPartyNameToCanonical(name: ModelName): ModelShortName {
  name = name.toLowerCase()
  if (name.includes('claude-fable-5-1')) return 'claude-fable-5-1'
  if (name.includes('claude-fable-5')) return 'claude-fable-5'
  if (name.includes('claude-opus-5-5')) return 'claude-opus-5-5'
  if (name.includes('claude-opus-5')) return 'claude-opus-5'
  if (name.includes('claude-sonnet-5-5')) return 'claude-sonnet-5-5'
  if (name.includes('claude-sonnet-5')) return 'claude-sonnet-5'
  if (name.includes('claude-haiku-5-5')) return 'claude-haiku-5-5'
  if (name.includes('claude-haiku-5')) return 'claude-haiku-5'
  // Special cases for Claude 4+ models to differentiate versions
  // Order matters: check more specific versions first (4-8 before 4)
  if (name.includes('claude-opus-4-8')) {
    return 'claude-opus-4-8'
  }
  if (name.includes('claude-opus-4-7')) {
    return 'claude-opus-4-7'
  }
  if (name.includes('claude-opus-4-6')) {
    return 'claude-opus-4-6'
  }
  if (name.includes('claude-opus-4-5')) {
    return 'claude-opus-4-5'
  }
  if (name.includes('claude-opus-4-1')) {
    return 'claude-opus-4-1'
  }
  if (name.includes('claude-opus-4')) {
    return 'claude-opus-4'
  }
  if (name.includes('claude-sonnet-4-6')) {
    return 'claude-sonnet-4-6'
  }
  if (name.includes('claude-sonnet-4-5')) {
    return 'claude-sonnet-4-5'
  }
  if (name.includes('claude-sonnet-4')) {
    return 'claude-sonnet-4'
  }
  if (name.includes('claude-haiku-4-5')) {
    return 'claude-haiku-4-5'
  }
  if (name.includes('claude-mythos-5-1')) {
    return 'claude-mythos-5-1'
  }
  if (name.includes('claude-mythos-5')) {
    return 'claude-mythos-5'
  }
  if (name.includes('claude-mythos-preview')) {
    return 'claude-mythos-preview'
  }
  // Claude 3.x models use a different naming scheme (claude-3-{family})
  if (name.includes('claude-3-7-sonnet')) {
    return 'claude-3-7-sonnet'
  }
  if (name.includes('claude-3-5-sonnet')) {
    return 'claude-3-5-sonnet'
  }
  if (name.includes('claude-3-5-haiku')) {
    return 'claude-3-5-haiku'
  }
  if (name.includes('claude-3-opus')) {
    return 'claude-3-opus'
  }
  if (name.includes('claude-3-sonnet')) {
    return 'claude-3-sonnet'
  }
  if (name.includes('claude-3-haiku')) {
    return 'claude-3-haiku'
  }
  const match = name.match(/(claude-(\d+-\d+-)?\w+)/)
  if (match && match[1]) {
    return match[1]
  }
  // Fall back to the original name if no pattern matches
  return name
}

// Official 2.1.292 model order for capability cut-offs; unknown and newer models are never older.
// Entries are getCanonicalName results, which name the 4.0 models claude-opus-4 and claude-sonnet-4.
const MODEL_RELEASE_ORDER = ['claude-opus-4', 'claude-sonnet-4', 'claude-opus-4-1', 'claude-sonnet-4-5',
  'claude-haiku-4-5', 'claude-opus-4-5', 'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-opus-4-7', 'claude-opus-4-8']

export function isModelOlderThan(canonical: string, than: string): boolean {
  if (canonical.includes('claude-3-')) return true
  const index = MODEL_RELEASE_ORDER.indexOf(canonical)
  return index !== -1 && index < MODEL_RELEASE_ORDER.indexOf(than)
}

/**
 * Maps a full model string to a shorter canonical version that's unified across 1P and 3P providers.
 * For example, 'claude-3-5-haiku-20241022' and 'us.anthropic.claude-3-5-haiku-20241022-v1:0'
 * would both be mapped to 'claude-3-5-haiku'.
 * @param fullModelName The full model name (e.g., 'claude-3-5-haiku-20241022')
 * @returns The short name (e.g., 'claude-3-5-haiku') if found, or the original name if no mapping exists
 */
export function getCanonicalName(fullModelName: ModelName): ModelShortName {
  // Resolve overridden model IDs (e.g. Bedrock ARNs) back to canonical names.
  // resolved is always a 1P-format ID, so firstPartyNameToCanonical can handle it.
  return firstPartyNameToCanonical(resolveOverriddenModel(fullModelName))
}

// @[MODEL LAUNCH]: Update the default model description strings shown to users.
export function getClaudeAiUserDefaultModelDescription(
  fastMode = false,
): string {
  const model = getDefaultMainLoopModel()
  const fastPricing = model === getModelStrings().opus55 && fastMode
    ? getOpusPricingSuffix(true)
    : ''
  if (getUsableServedDefaultModel()?.orgConfigured) {
    return `${renderModelName(model)} · Org default`
  }
  const canonical = getCanonicalName(model)
  const family = canonical.includes('opus')
    ? ' · Best for everyday, complex tasks'
    : canonical.includes('sonnet')
      ? ' · Efficient for routine tasks'
      : ''
  return `${renderModelName(model)}${family}${fastPricing}`
}

export function renderDefaultModelSetting(
  setting: ModelName | ModelAlias,
): string {
  if (setting === 'opusplan') {
    return `${renderModelName(getDefaultOpusModel())} in plan mode, else ${renderModelName(getDefaultSonnetModel())}`
  }
  return renderModelName(parseUserSpecifiedModel(setting))
}

export function getOpusPricingSuffix(fastMode: boolean): string {
  if (getAPIProvider() !== 'firstParty') return ''
  const pricing = formatModelPricing(getOpusCostTier(fastMode))
  const fastModeIndicator = fastMode ? ` (${LIGHTNING_BOLT})` : ''
  return ` ·${fastModeIndicator} ${pricing}`
}

export function isOpus1mMergeEnabled(): boolean {
  if (
    is1mContextDisabled() ||
    isProSubscriber() ||
    getAPIProvider() !== 'firstParty'
  ) {
    return false
  }
  // Fail closed when a subscriber's subscription type is unknown. The VS Code
  // config-loading subprocess can have OAuth tokens with valid scopes but no
  // subscriptionType field (stale or partial refresh). Without this guard,
  // isProSubscriber() returns false for such users and the merge leaks
  // opus[1m] into the model dropdown — the API then rejects it with a
  // misleading "rate limit reached" error.
  if (isClaudeAISubscriber() && getSubscriptionType() === null) {
    return false
  }
  return true
}

export function renderModelSetting(setting: ModelName | ModelAlias): string {
  if (setting === 'opusplan') {
    return 'Opus Plan'
  }
  if (isModelAlias(setting)) {
    return capitalize(setting)
  }
  return renderModelName(setting)
}

// @[MODEL LAUNCH]: Add display name cases for the new model (base + [1m] variant if applicable).
/**
 * Returns a human-readable display name for known public models, or null
 * if the model is not recognized as a public model.
 */
export function getPublicModelDisplayName(model: ModelName): string | null {
  switch (model) {
    case getModelStrings().fable51:
    case getModelStrings().fable51 + '[1m]':
      return 'Fable 5.1'
    case getModelStrings().fable50:
    case getModelStrings().fable50 + '[1m]':
      return 'Fable 5'
    case getModelStrings().mythos51:
    case getModelStrings().mythos51 + '[1m]':
      return 'Mythos 5.1'
    case getModelStrings().mythos50:
    case getModelStrings().mythos50 + '[1m]':
      return 'Mythos 5'
    case 'claude-mythos-preview':
    case 'claude-mythos-preview[1m]':
      return 'Mythos Preview'
    case getModelStrings().opus55:
    case getModelStrings().opus55 + '[1m]':
      return 'Opus 5.5'
    case getModelStrings().sonnet55:
    case getModelStrings().sonnet55 + '[1m]':
      return 'Sonnet 5.5'
    case getModelStrings().opus50:
    case getModelStrings().opus50 + '[1m]':
      return 'Opus 5'
    case getModelStrings().sonnet50:
    case getModelStrings().sonnet50 + '[1m]':
      return 'Sonnet 5'
    case 'claude-haiku-5-5':
    case 'claude-haiku-5-5[1m]':
      return 'Haiku 5.5'
    case getModelStrings().opus48:
    case getModelStrings().opus48 + '[1m]':
      return 'Opus 4.8'
    case getModelStrings().opus47:
    case getModelStrings().opus47 + '[1m]':
      return 'Opus 4.7'
    case getModelStrings().opus46:
      return 'Opus 4.6'
    case getModelStrings().opus46 + '[1m]':
      return 'Opus 4.6 (1M context)'
    case getModelStrings().opus45:
      return 'Opus 4.5'
    case getModelStrings().opus41:
      return 'Opus 4.1'
    case getModelStrings().opus40:
      return 'Opus 4'
    case getModelStrings().sonnet46 + '[1m]':
      return 'Sonnet 4.6 (1M context)'
    case getModelStrings().sonnet46:
      return 'Sonnet 4.6'
    case getModelStrings().sonnet45 + '[1m]':
      return 'Sonnet 4.5 (1M context)'
    case getModelStrings().sonnet45:
      return 'Sonnet 4.5'
    case getModelStrings().sonnet40:
      return 'Sonnet 4'
    case getModelStrings().sonnet40 + '[1m]':
      return 'Sonnet 4 (1M context)'
    case getModelStrings().sonnet37:
      return 'Sonnet 3.7'
    case getModelStrings().sonnet35:
      return 'Sonnet 3.5'
    case getModelStrings().haiku45:
      return 'Haiku 4.5'
    case getModelStrings().haiku35:
      return 'Haiku 3.5'
    default:
      return null
  }
}

function maskModelCodename(baseName: string): string {
  // Mask only the first dash-separated segment (the codename), preserve the rest
  // e.g. capybara-v2-fast → cap*****-v2-fast
  const [codename = '', ...rest] = baseName.split('-')
  const masked =
    codename.slice(0, 3) + '*'.repeat(Math.max(0, codename.length - 3))
  return [masked, ...rest].join('-')
}

export function renderModelName(model: ModelName): string {
  const publicName = getPublicModelDisplayName(model)
  if (publicName) {
    return publicName
  }
  if (isAnt()) {
    const resolved = parseUserSpecifiedModel(model)
    // @ts-ignore - recovered code
    const antModel = resolveAntModel(model)
    if (antModel) {
      const baseName = antModel.model.replace(/\[1m\]$/i, '')
      const masked = maskModelCodename(baseName)
      const suffix = has1mContext(resolved) ? '[1m]' : ''
      return masked + suffix
    }
    if (resolved !== model) {
      return `${model} (${resolved})`
    }
    return resolved
  }
  return model
}

/**
 * Returns a safe author name for public display (e.g., in git commit trailers).
 * Returns "Claude {ModelName}" for publicly known models, or "Claude ({model})"
 * for unknown/internal models so the exact model name is preserved.
 *
 * @param model The full model name
 * @returns "Claude {ModelName}" for public models, or "Claude ({model})" for non-public models
 */
export function getPublicModelName(model: ModelName): string {
  const publicName = getPublicModelDisplayName(model)
  if (publicName) {
    return `Claude ${publicName}`
  }
  return `Claude (${model})`
}

/**
 * Returns a full model name for use in this session, possibly after resolving
 * a model alias.
 *
 * This function intentionally does not support version numbers to align with
 * the model switcher.
 *
 * Supports [1m] suffix on any model alias (e.g., haiku[1m], sonnet[1m]) to enable
 * 1M context window without requiring each variant to be in MODEL_ALIASES.
 *
 * @param modelInput The model alias or name provided by the user.
 */
export function parseUserSpecifiedModel(
  modelInput: ModelName | ModelAlias,
): ModelName {
  const model = resolveUserSpecifiedModel(modelInput)
  // Official KJ: [1m] is dropped from a model that is 1M on its own, so it
  // neither sends the context-1m beta nor splits the model's usage key.
  const base = model.replace(/\[1m\]$/i, '')
  return base !== model &&
    !is1mContextDisabled() &&
    isNative1MModel(getCanonicalName(base))
    ? base
    : model
}

function resolveUserSpecifiedModel(
  modelInput: ModelName | ModelAlias,
): ModelName {
  const modelInputTrimmed = modelInput.trim()
  const normalizedModel = modelInputTrimmed.toLowerCase()

  const has1mTag = has1mContext(normalizedModel)
  const modelString = has1mTag
    ? normalizedModel.replace(/\[1m]$/i, '').trim()
    : normalizedModel

  if (isModelAlias(modelString)) {
    switch (modelString) {
      case 'opusplan':
        return getDefaultSonnetModel() + (has1mTag ? '[1m]' : '') // Sonnet is default, Opus in plan mode
      case 'sonnet':
        return getDefaultSonnetModel() + (has1mTag ? '[1m]' : '')
      case 'haiku':
        return getDefaultHaikuModel() + (has1mTag ? '[1m]' : '')
      case 'opus':
        return getDefaultOpusModel() + (has1mTag ? '[1m]' : '')
      case 'fable':
        return getDefaultFableModel() + (has1mTag ? '[1m]' : '')
      case 'best':
        return getBestModel()
      default:
    }
  }

  if (isAnt()) {
    const has1mAntTag = has1mContext(normalizedModel)
    const baseAntModel = normalizedModel.replace(/\[1m]$/i, '').trim()

    // @ts-ignore - recovered code
    const antModel = resolveAntModel(baseAntModel)
    if (antModel) {
      const suffix = has1mAntTag ? '[1m]' : ''
      return antModel.model + suffix
    }

    // Fall through to the alias string if we cannot load the config. The API calls
    // will fail with this string, but we should hear about it through feedback and
    // can tell the user to restart/wait for flag cache refresh to get the latest values.
  }

  // Preserve original case for custom model names (e.g., Azure Foundry deployment IDs)
  // Only strip [1m] suffix if present, maintaining case of the base model
  if (has1mTag) {
    return modelInputTrimmed.replace(/\[1m\]$/i, '').trim() + '[1m]'
  }
  return modelInputTrimmed
}

const MAX_FALLBACK_MODELS = 3

/**
 * Ordered fallback chain: --fallback-model (comma-separated) wins over the
 * fallbackModel setting. Entries are resolved like --model ("default" expands
 * to the default model), de-duplicated, filtered by the availableModels
 * allowlist and capped at three.
 */
export function resolveFallbackModels(
  cliValue: string | undefined,
  settingsValue: unknown,
): string[] {
  const raw =
    cliValue !== undefined
      ? cliValue.split(',')
      : Array.isArray(settingsValue)
        ? settingsValue
        : []
  const models: string[] = []
  for (const entry of raw) {
    const trimmed = typeof entry === 'string' ? entry.trim() : ''
    if (!trimmed) continue
    const model =
      trimmed === 'default'
        ? getDefaultMainLoopModel()
        : parseUserSpecifiedModel(trimmed)
    if (models.includes(model) || !isModelAllowed(model)) continue
    models.push(model)
    if (models.length === MAX_FALLBACK_MODELS) break
  }
  return models
}

/**
 * Resolves a skill's `model:` frontmatter against the current model, carrying
 * the `[1m]` suffix over when the target family supports it.
 *
 * A skill author writing `model: opus` means "use opus-class reasoning" — not
 * "downgrade to 200K". If the user is on opus[1m] at 230K tokens and invokes a
 * skill with `model: opus`, passing the bare alias through drops the effective
 * context window from 1M to 200K, which trips autocompact at 23% apparent usage
 * and surfaces "Context limit reached" even though nothing overflowed.
 *
 * We only carry [1m] when the target actually supports it (sonnet/opus). A skill
 * with `model: haiku` on a 1M session still downgrades — haiku has no 1M variant,
 * so the autocompact that follows is correct. Skills that already specify [1m]
 * are left untouched.
 */
export function resolveSkillModelOverride(
  skillModel: string,
  currentModel: string,
): string {
  if (has1mContext(skillModel) || !has1mContext(currentModel)) {
    return skillModel
  }
  // modelSupports1M matches on canonical IDs ('claude-opus-4-6', 'claude-sonnet-4');
  // a bare 'opus' alias falls through getCanonicalName unmatched. Resolve first.
  if (modelSupports1M(parseUserSpecifiedModel(skillModel))) {
    return skillModel + '[1m]'
  }
  return skillModel
}

export function modelDisplayString(model: ModelSetting): string {
  if (model === null) {
    if (isAnt()) {
      return `Default for Ants (${renderDefaultModelSetting(getDefaultMainLoopModelSetting())})`
    } else if (isClaudeAISubscriber()) {
      return `Default (${getClaudeAiUserDefaultModelDescription()})`
    }
    return `Default (${getDefaultMainLoopModel()})`
  }
  const resolvedModel = parseUserSpecifiedModel(model)
  return model === resolvedModel ? resolvedModel : `${model} (${resolvedModel})`
}

// @[MODEL LAUNCH]: Add a marketing name mapping for the new model below.
export function getMarketingNameForModel(modelId: string): string | undefined {
  if (getAPIProvider() === 'foundry') {
    // deployment ID is user-defined in Foundry, so it may have no relation to the actual model
    return undefined
  }

  const has1m = modelId.toLowerCase().includes('[1m]')
  const canonical = getCanonicalName(modelId)

  if (canonical === 'claude-fable-5-1') return 'Fable 5.1'
  if (canonical === 'claude-fable-5') return 'Fable 5'
  if (canonical === 'claude-mythos-5-1') return 'Mythos 5.1'
  if (canonical === 'claude-mythos-5') return 'Mythos 5'
  if (canonical === 'claude-mythos-preview') return 'Mythos Preview'
  if (canonical === 'claude-opus-5-5') return 'Opus 5.5'
  if (canonical === 'claude-opus-5') return 'Opus 5'
  if (canonical === 'claude-sonnet-5-5') return 'Sonnet 5.5'
  if (canonical === 'claude-sonnet-5') return 'Sonnet 5'
  if (canonical === 'claude-haiku-5-5') return 'Haiku 5.5'
  if (canonical.includes('claude-opus-4-8')) {
    return has1m ? 'Opus 4.8 (with 1M context)' : 'Opus 4.8'
  }
  if (canonical.includes('claude-opus-4-7')) {
    return has1m ? 'Opus 4.7 (with 1M context)' : 'Opus 4.7'
  }
  if (canonical.includes('claude-opus-4-6')) {
    return has1m ? 'Opus 4.6 (with 1M context)' : 'Opus 4.6'
  }
  if (canonical.includes('claude-opus-4-5')) {
    return 'Opus 4.5'
  }
  if (canonical.includes('claude-opus-4-1')) {
    return 'Opus 4.1'
  }
  if (canonical.includes('claude-opus-4')) {
    return 'Opus 4'
  }
  if (canonical.includes('claude-sonnet-4-6')) {
    return has1m ? 'Sonnet 4.6 (with 1M context)' : 'Sonnet 4.6'
  }
  if (canonical.includes('claude-sonnet-4-5')) {
    return has1m ? 'Sonnet 4.5 (with 1M context)' : 'Sonnet 4.5'
  }
  if (canonical.includes('claude-sonnet-4')) {
    return has1m ? 'Sonnet 4 (with 1M context)' : 'Sonnet 4'
  }
  if (canonical.includes('claude-3-7-sonnet')) {
    return 'Claude 3.7 Sonnet'
  }
  if (canonical.includes('claude-3-5-sonnet')) {
    return 'Claude 3.5 Sonnet'
  }
  if (canonical.includes('claude-haiku-4-5')) {
    return 'Haiku 4.5'
  }
  if (canonical.includes('claude-3-5-haiku')) {
    return 'Claude 3.5 Haiku'
  }

  return undefined
}

export function normalizeModelStringForAPI(model: string): string {
  return model.replace(/\[(1|2)m\]/gi, '')
}
