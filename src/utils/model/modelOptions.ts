// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { getInitialMainLoopModel } from '../../bootstrap/state.js'
import { isClaudeAISubscriber } from '../auth.js'
import { getModelStrings } from './modelStrings.js'
import {
  COST_TIER_3_15,
  COST_HAIKU_35,
  COST_HAIKU_45,
  COST_HAIKU_55,
  formatModelPricing,
  getModelPricingString,
} from '../modelCost.js'
import { getSettings_DEPRECATED } from '../settings/settings.js'
import { checkOpus1mAccess, checkSonnet1mAccess } from './check1mAccess.js'
import { getAPIProvider } from './providers.js'
import { isModelAllowed } from './modelAllowlist.js'
import {
  getCanonicalName,
  getClaudeAiUserDefaultModelDescription,
  getDefaultSonnetModel,
  getDefaultOpusModel,
  getDefaultFableModel,
  getDefaultHaikuModel,
  getDefaultMainLoopModelSetting,
  getMarketingNameForModel,
  getUserSpecifiedModelSetting,
  getOpusPricingSuffix,
  renderDefaultModelSetting,
  type ModelSetting,
} from './model.js'
import { has1mContext } from '../context.js'
import { getGlobalConfig } from '../config.js'
import { isAnt } from 'src/utils/userType.js'
import {
  getGeminiModelDiscoveryCacheKey,
  getGeminiModelOptions,
} from './geminiModelOptions.js'
import {
  getFirstPartyModelCacheKey,
  getGatewayModelOptions,
  getModelDiscoveryCacheKey,
  getOpenAIModelOptions,
} from './openaiModelOptions.js'
import { getServedModelCatalog, type ServedModelRow } from './servedModelCatalog.js'
import type { EffortLevel } from '../effort.js'


// @[MODEL LAUNCH]: Update all the available and default model option strings below.

export type ModelOption = {
  value: ModelSetting
  label: string
  description: string
  descriptionForModel?: string
  disabled?: boolean
  effortOptions?: EffortLevel[]
  defaultEffort?: EffortLevel
  /** ChatGPT catalog input window; maxContextWindow is the ceiling a [1m] opt-in may use. */
  contextWindow?: number
  maxContextWindow?: number
}

export function getDefaultOptionForUser(fastMode = false): ModelOption {
  if (isAnt()) {
    const currentModel = renderDefaultModelSetting(
      getDefaultMainLoopModelSetting(),
    )
    return {
      value: null,
      label: 'Default (recommended)',
      description: `Use the default model for Ants (currently ${currentModel})`,
      descriptionForModel: `Default model (currently ${currentModel})`,
    }
  }

  // Subscribers
  if (isClaudeAISubscriber()) {
    return {
      value: null,
      label: 'Default (recommended)',
      description: getClaudeAiUserDefaultModelDescription(fastMode),
    }
  }

  // PAYG
  const defaultModel = getDefaultMainLoopModelSetting()
  const pricing =
    getAPIProvider() === 'firstParty'
      ? getModelPricingString(defaultModel)
      : undefined
  return {
    value: null,
    label: 'Default (recommended)',
    description: `Use the default model (currently ${renderDefaultModelSetting(defaultModel)})${pricing ? ` · ${pricing}` : ''}`,
  }
}

function getCustomSonnetOption(): ModelOption | undefined {
  const is3P = getAPIProvider() !== 'firstParty'
  const customSonnetModel = process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
  // When a 3P user has a custom sonnet model string, show it directly
  if (is3P && customSonnetModel) {
    const is1m = has1mContext(customSonnetModel)
    return {
      value: 'sonnet',
      label:
        process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME ?? customSonnetModel,
      description:
        process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION ??
        `Custom Sonnet model${is1m ? ' (1M context)' : ''}`,
      descriptionForModel: `${process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION ?? `Custom Sonnet model${is1m ? ' with 1M context' : ''}`} (${customSonnetModel})`,
    }
  }
}

// @[MODEL LAUNCH]: Update or add model option functions (getSonnetXXOption, getOpusXXOption, etc.)
// with the new model's label and description. These appear in the /model picker.
function getSonnet46Option(): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  return {
    value: getModelStrings().sonnet46,
    label: 'Sonnet',
    description: `Sonnet 4.6 · Best for everyday tasks${is3P ? '' : ` · ${formatModelPricing(COST_TIER_3_15)}`}`,
    descriptionForModel:
      'Sonnet 4.6 - best for everyday tasks. Generally recommended for most coding tasks',
  }
}

function getCustomOpusOption(): ModelOption | undefined {
  const is3P = getAPIProvider() !== 'firstParty'
  const customOpusModel = process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  // When a 3P user has a custom opus model string, show it directly
  if (is3P && customOpusModel) {
    const is1m = has1mContext(customOpusModel)
    return {
      value: 'opus',
      label: process.env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME ?? customOpusModel,
      description:
        process.env.ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION ??
        `Custom Opus model${is1m ? ' (1M context)' : ''}`,
      descriptionForModel: `${process.env.ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION ?? `Custom Opus model${is1m ? ' with 1M context' : ''}`} (${customOpusModel})`,
    }
  }
}

function getOpus41Option(): ModelOption {
  return {
    value: getModelStrings().opus41,
    label: 'Opus 4.1',
    description: `Opus 4.1 · Legacy`,
    descriptionForModel: 'Opus 4.1 - legacy version',
  }
}

function getOpus46Option(fastMode = false): ModelOption {
  return {
    value: getModelStrings().opus46,
    label: 'Opus',
    description: `Opus 4.6 · Most capable for complex work${getOpusPricingSuffix(fastMode)}`,
    descriptionForModel: 'Opus 4.6 - most capable for complex work',
  }
}

export function getSonnet46_1MOption(): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  return {
    value: getModelStrings().sonnet46 + '[1m]',
    label: 'Sonnet (1M context)',
    description: `Sonnet 4.6 for long sessions${is3P ? '' : ` · ${formatModelPricing(COST_TIER_3_15)}`}`,
    descriptionForModel:
      'Sonnet 4.6 with 1M context window - for long sessions with large codebases',
  }
}

export function getOpus46_1MOption(fastMode = false): ModelOption {
  return {
    value: getModelStrings().opus46 + '[1m]',
    label: 'Opus (1M context)',
    description: `Opus 4.6 for long sessions${getOpusPricingSuffix(fastMode)}`,
    descriptionForModel:
      'Opus 4.6 with 1M context window - for long sessions with large codebases',
  }
}

function getCustomHaikuOption(): ModelOption | undefined {
  const customHaikuModel = process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
  if (customHaikuModel) {
    return {
      value: 'haiku',
      label: process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME ?? customHaikuModel,
      description:
        process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION ??
        'Custom Haiku model',
      descriptionForModel: `${process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION ?? 'Custom Haiku model'} (${customHaikuModel})`,
    }
  }
}

function getHaiku45Option(): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  return {
    value: 'haiku',
    label: 'Haiku',
    description: `Haiku 4.5 · Fastest for quick answers${is3P || isClaudeAISubscriber() ? '' : ` · ${formatModelPricing(COST_HAIKU_45)}`}`,
    descriptionForModel:
      'Haiku 4.5 - fastest for quick answers. Lower cost but less capable than Sonnet.',
  }
}

function getHaiku55Option(): ModelOption {
  return {
    value: 'haiku',
    label: 'Haiku',
    description: `Haiku 5.5 · Fastest for quick answers${isClaudeAISubscriber() ? '' : ` · ${formatModelPricing(COST_HAIKU_55)}`}`,
    descriptionForModel:
      'Haiku 5.5 - fastest for quick answers. Lower cost but less capable than Sonnet.',
  }
}

function getHaiku35Option(): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  return {
    value: 'haiku',
    label: 'Haiku',
    description: `Haiku 3.5 for simple tasks${is3P ? '' : ` · ${formatModelPricing(COST_HAIKU_35)}`}`,
    descriptionForModel:
      'Haiku 3.5 - faster and lower cost, but less capable than Sonnet. Use for simple tasks.',
  }
}

function getHaikuOption(): ModelOption {
  // Return correct Haiku option based on provider
  const haikuModel = getDefaultHaikuModel()
  return haikuModel === getModelStrings().haiku45
    ? getHaiku45Option()
    : getHaiku35Option()
}

function getFirstPartyOption(
  family: 'fable' | 'opus' | 'sonnet',
  context1m = false,
): ModelOption {
  const model =
    family === 'fable'
      ? getDefaultFableModel()
      : family === 'opus'
        ? getDefaultOpusModel()
        : getDefaultSonnetModel()
  const name = getMarketingNameForModel(model) ?? model
  const pricing = isClaudeAISubscriber() ? undefined : getModelPricingString(model)
  // 2.1.311 wording; the picker labels by family, the description names the model.
  const description =
    family === 'fable'
      ? 'Most capable for your hardest and longest-running tasks'
      : family === 'opus'
        ? 'Best for everyday, complex tasks'
        : 'Efficient for routine tasks'
  const label = family === 'fable' ? 'Fable' : family === 'opus' ? 'Opus' : 'Sonnet'
  return {
    value: context1m ? `${family}[1m]` : family,
    label: `${label}${context1m ? ' (1M context)' : ''}`,
    description: `${name} · ${description}${context1m ? ' · 1M context' : ''}${pricing ? ` · ${pricing}` : ''}`,
    descriptionForModel: `${name} - ${description.toLowerCase()}${family === 'sonnet' ? '. Generally recommended for most coding tasks' : ''}`,
  }
}

function getOpusPlanOption(): ModelOption {
  return {
    value: 'opusplan',
    label: 'Opus Plan Mode',
    description: `Use ${getMarketingNameForModel(getDefaultOpusModel()) ?? getDefaultOpusModel()} in plan mode, ${getMarketingNameForModel(getDefaultSonnetModel()) ?? getDefaultSonnetModel()} otherwise`,
  }
}

// @[MODEL LAUNCH]: Update the model picker lists below to include/reorder options for the new model.
// Each user tier (ant, Max/Team Premium, Pro/Team Standard/Enterprise, PAYG 1P, PAYG 3P) has its own list.
function getCachedModelOptions(): ModelOption[] | undefined {
  const config = getGlobalConfig()
  const provider = getAPIProvider()
  if (provider === 'openai') {
    const cacheKey = getModelDiscoveryCacheKey()
    return config.additionalModelOptionsCacheKey === cacheKey
      ? (config.additionalModelOptionsCache ?? [])
      : undefined
  }
  if (provider === 'gemini') {
    const cacheKey = getGeminiModelDiscoveryCacheKey()
    return cacheKey && config.additionalModelOptionsCacheKey === cacheKey
      ? config.additionalModelOptionsCache
      : undefined
  }
  const cacheKey = getFirstPartyModelCacheKey()
  return cacheKey && config.additionalModelOptionsCacheKey === cacheKey
    ? config.additionalModelOptionsCache
    : undefined
}

const SERVED_EFFORT_LEVELS = new Set<EffortLevel>([
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'ultracode',
])

function getServedEffortMetadata(row: ServedModelRow): Pick<ModelOption, 'effortOptions' | 'defaultEffort'> {
  const effortOptions = row.thinking?.effort_options
    ?.map(option => option.id)
    .filter((id): id is EffortLevel => typeof id === 'string' && SERVED_EFFORT_LEVELS.has(id as EffortLevel))
  if (!effortOptions || effortOptions.length === 0) return {}
  const recommended = row.thinking?.effort_options?.find(option => {
    if (option.recommended) return true
    const badge = option.badge
    return Boolean(
      badge &&
      typeof badge === 'object' &&
      'message' in badge &&
      (badge as { message?: unknown }).message === 'Recommended',
    )
  })?.id
  const runtimeDefault =
    row.runtime && typeof row.runtime === 'object' && 'default_effort' in row.runtime
      ? (row.runtime as { default_effort?: unknown }).default_effort
      : undefined
  const defaultEffort = recommended ?? runtimeDefault
  return {
    effortOptions,
    ...(typeof defaultEffort === 'string' && SERVED_EFFORT_LEVELS.has(defaultEffort as EffortLevel)
      ? { defaultEffort: defaultEffort as EffortLevel }
      : {}),
  }
}

function getServedDescription(row: ServedModelRow, compiled: boolean): string {
  if (!compiled) return 'Update Claude Code to use this model'
  if (row.description) return row.description
  const id = row.id.toLowerCase()
  if (id.includes('haiku-4-5')) return 'Fastest for quick answers'
  if (id.includes('sonnet-')) return 'Efficient for routine tasks'
  if (id.includes('fable-5')) return 'Most capable for your hardest and longest-running tasks'
  if (id.includes('opus-')) return 'Best for everyday, complex tasks'
  return ''
}

function getServedModelOptions(fastMode = false): ModelOption[] | undefined {
  const catalog = getServedModelCatalog()
  if (!catalog) return undefined

  // The server can advertise a model before this binary can run it. Official
  // builds show compiled rows first and retain newer/uncompiled rows at the end.
  const compiledIds = new Set(Object.values(getModelStrings()).map(model => model.replace(/\[(?:1|2)m\]$/i, '')))
  const isCompiled = (row: ServedModelRow): boolean => compiledIds.has(row.id)
  const rows = [
    ...catalog.config.models.filter(row => row.section === 'main' && isCompiled(row)),
    ...catalog.config.models.filter(row => row.section !== 'main' && isCompiled(row)),
    ...catalog.config.models.filter(row => !isCompiled(row)),
  ]

  return [
    getDefaultOptionForUser(fastMode),
    ...rows.map(row => {
      const compiled = isCompiled(row)
      const effort = getServedEffortMetadata(row)
      return {
        value: row.id,
        label: row.name,
        description: getServedDescription(row, compiled),
        descriptionForModel: row.description ?? row.name,
        ...(compiled ? effort : {}),
        ...(!compiled ? { disabled: true } : {}),
      }
    }),
  ]
}

function resolveServedModelAlias(model: ModelSetting): ModelSetting {
  if (getAPIProvider() !== 'firstParty' || !getServedModelCatalog()) {
    return model
  }
  switch (model) {
    case 'opus':
      return getDefaultOpusModel()
    case 'opus[1m]':
      return `${getDefaultOpusModel()}[1m]`
    case 'sonnet':
      return getDefaultSonnetModel()
    case 'sonnet[1m]':
      return `${getDefaultSonnetModel()}[1m]`
    case 'haiku':
      return getDefaultHaikuModel()
    case 'fable':
      return getDefaultFableModel()
    case 'fable[1m]':
      return `${getDefaultFableModel()}[1m]`
    default:
      return model
  }
}

export function resolveServedModelAliasForPersistence(
  model: ModelSetting,
): ModelSetting {
  if (model === null) return model
  const catalog = getServedModelCatalog()
  if (!catalog) return model
  for (const alias of ['opus', 'sonnet', 'haiku', 'fable'] as const) {
    if (
      resolveServedModelAlias(alias) === model &&
      catalog.config.models.some(row => row.id === model)
    ) {
      return alias
    }
  }
  return model
}

function getModelOptionsBase(fastMode = false): ModelOption[] {
  const options = getProviderModelOptions(fastMode)
  if (getAPIProvider() === 'firstParty' && getServedModelCatalog()) return options
  // Gateway discovery has its own cache, so its models are appended to the
  // picker instead of replacing whatever the provider already offers.
  const gatewayOptions = getGatewayModelOptions()
  if (gatewayOptions.length === 0) return options
  const combined = [...options]
  // A gateway that also serves a built-in model (`claude-opus-5-5` behind `opus`) adds no second row.
  const aliases: Record<string, () => string> = {
    opus: getDefaultOpusModel,
    sonnet: getDefaultSonnetModel,
    haiku: getDefaultHaikuModel,
    fable: getDefaultFableModel,
  }
  const served = new Set(
    options.flatMap(o => (o.value === null ? [] : [o.value, aliases[o.value]?.() ?? o.value])),
  )
  for (const option of gatewayOptions) {
    if (option.value !== null && !served.has(option.value)) {
      served.add(option.value)
      combined.push(option)
    }
  }
  return combined
}

function getProviderModelOptions(fastMode: boolean): ModelOption[] {
  const discoveredModelOptions = getCachedModelOptions()
  if (getAPIProvider() === 'openai') {
    return discoveredModelOptions ?? getOpenAIModelOptions()
  }
  if (getAPIProvider() === 'gemini') {
    return discoveredModelOptions && discoveredModelOptions.length > 0
      ? discoveredModelOptions
      : getGeminiModelOptions()
  }

  if (isAnt()) {
    // Build options from antModels config
    // @ts-ignore - recovered code
    const antModelOptions: ModelOption[] = getAntModels().map(m => ({
      value: m.alias,
      label: m.label,
      description: m.description ?? `[ANT-ONLY] ${m.label} (${m.model})`,
    }))

    const options = [
      getDefaultOptionForUser(),
      ...antModelOptions,
      getFirstPartyOption('opus', true),
      getFirstPartyOption('sonnet'),
      getFirstPartyOption('sonnet', true),
      getHaiku45Option(),
    ]
    for (const option of discoveredModelOptions ?? []) {
      if (!options.some(existing => existing.value === option.value)) {
        options.push(option)
      }
    }
    return options
  }

  if (getAPIProvider() === 'firstParty') {
    const servedOptions = getServedModelOptions(fastMode)
    if (servedOptions) return servedOptions

    const options = [
      getDefaultOptionForUser(fastMode),
      getFirstPartyOption('opus'),
      getFirstPartyOption('fable'),
      getFirstPartyOption('sonnet'),
      getCustomHaikuOption() ?? getHaiku55Option(),
    ]
    for (const option of discoveredModelOptions ?? []) {
      if (!options.some(existing => existing.value === option.value)) {
        options.push(option)
      }
    }
    return options
  }

  // Third-party providers retain their existing supported model versions.
  const payg3pOptions = [getDefaultOptionForUser(fastMode)]

  const customSonnet = getCustomSonnetOption()
  if (customSonnet !== undefined) {
    payg3pOptions.push(customSonnet)
  } else {
    // Offer the existing backend Sonnet version explicitly.
    payg3pOptions.push(getSonnet46Option())
    if (checkSonnet1mAccess()) {
      payg3pOptions.push(getSonnet46_1MOption())
    }
  }

  const customOpus = getCustomOpusOption()
  if (customOpus !== undefined) {
    payg3pOptions.push(customOpus)
  } else {
    // Add Opus 4.1, Opus 4.6 and Opus 4.6 1M
    payg3pOptions.push(getOpus41Option())
    payg3pOptions.push(getOpus46Option(fastMode))
    if (checkOpus1mAccess()) {
      payg3pOptions.push(getOpus46_1MOption(fastMode))
    }
  }
  const customHaiku = getCustomHaikuOption()
  if (customHaiku !== undefined) {
    payg3pOptions.push(customHaiku)
  } else {
    payg3pOptions.push(getHaikuOption())
  }
  return payg3pOptions
}

// @[MODEL LAUNCH]: Add the new model ID to the appropriate family pattern below
// so the "newer version available" hint works correctly.
/**
 * Map a full model name to its family alias and the marketing name of the
 * version the alias currently resolves to. Used to detect when a user has
 * a specific older version pinned and a newer one is available.
 */
function getModelFamilyInfo(
  model: string,
): { alias: string; currentVersionName: string } | null {
  const canonical = getCanonicalName(model)

  // Sonnet family
  if (
    canonical.includes('claude-sonnet-5') ||
    canonical.includes('claude-sonnet-4-6') ||
    canonical.includes('claude-sonnet-4-5') ||
    canonical.includes('claude-sonnet-4-') ||
    canonical.includes('claude-3-7-sonnet') ||
    canonical.includes('claude-3-5-sonnet')
  ) {
    const currentName = getMarketingNameForModel(getDefaultSonnetModel())
    if (currentName) {
      return { alias: 'Sonnet', currentVersionName: currentName }
    }
  }

  // Opus family
  if (canonical.includes('claude-opus-4') || canonical.includes('claude-opus-5')) {
    const currentName = getMarketingNameForModel(getDefaultOpusModel())
    if (currentName) {
      return { alias: 'Opus', currentVersionName: currentName }
    }
  }

  // Haiku family
  if (
    canonical.includes('claude-haiku') ||
    canonical.includes('claude-3-5-haiku')
  ) {
    const currentName = getMarketingNameForModel(getDefaultHaikuModel())
    if (currentName) {
      return { alias: 'Haiku', currentVersionName: currentName }
    }
  }

  return null
}

/**
 * Returns a ModelOption for a known Anthropic model with a human-readable
 * label, and an upgrade hint if a newer version is available via the alias.
 * Returns null if the model is not recognized.
 */
function getKnownModelOption(model: string): ModelOption | null {
  const marketingName = getMarketingNameForModel(model)
  if (!marketingName) return null

  const familyInfo = getModelFamilyInfo(model)
  if (!familyInfo) {
    return {
      value: model,
      label: marketingName,
      description: model,
    }
  }

  // Check if the alias currently resolves to a different (newer) version
  if (marketingName !== familyInfo.currentVersionName) {
    return {
      value: model,
      label: marketingName,
      description: `Newer version available · select ${familyInfo.alias} for ${familyInfo.currentVersionName}`,
    }
  }

  // Same version as the alias — just show the friendly name
  return {
    value: model,
    label: marketingName,
    description: model,
  }
}

export function getModelOptions(fastMode = false): ModelOption[] {
  const options = [...getModelOptionsBase(fastMode)]

  // Add the custom model from the ANTHROPIC_CUSTOM_MODEL_OPTION env var
  const envCustomModel = process.env.ANTHROPIC_CUSTOM_MODEL_OPTION
  if (
    envCustomModel &&
    !options.some(existing => existing.value === envCustomModel)
  ) {
    options.push({
      value: envCustomModel,
      label: process.env.ANTHROPIC_CUSTOM_MODEL_OPTION_NAME ?? envCustomModel,
      description:
        process.env.ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION ??
        `Custom model (${envCustomModel})`,
    })
  }

  // Add custom model from either the current model value or the initial one
  // if it is not already in the options.
  let customModel: ModelSetting = null
  const currentMainLoopModel = getUserSpecifiedModelSetting()
  const initialMainLoopModel = getInitialMainLoopModel()
  if (currentMainLoopModel !== undefined && currentMainLoopModel !== null) {
    customModel = currentMainLoopModel
  } else if (initialMainLoopModel !== null) {
    customModel = initialMainLoopModel
  }
  const modelToMatch = resolveServedModelAlias(customModel)
  if (customModel === null || options.some(opt => opt.value === modelToMatch)) {
    return filterModelOptionsByAllowlist(options)
  } else if (customModel === 'opusplan') {
    return filterModelOptionsByAllowlist([...options, getOpusPlanOption()])
  } else if (customModel === 'opus' && getAPIProvider() === 'firstParty') {
    return filterModelOptionsByAllowlist([
      ...options,
      getFirstPartyOption('opus'),
    ])
  } else if (customModel === 'opus[1m]' && getAPIProvider() === 'firstParty') {
    return filterModelOptionsByAllowlist([
      ...options,
      getFirstPartyOption('opus', true),
    ])
  } else {
    // Try to show a human-readable label for known Anthropic models, with an
    // upgrade hint if the alias now resolves to a newer version.
    const knownOption = getKnownModelOption(customModel)
    if (knownOption) {
      options.push(knownOption)
    } else {
      options.push({
        value: customModel,
        label: customModel,
        description: 'Custom model',
      })
    }
    return filterModelOptionsByAllowlist(options)
  }
}

/**
 * Filter model options by the availableModels allowlist.
 * Always preserves the "Default" option (value: null).
 */
function filterModelOptionsByAllowlist(options: ModelOption[]): ModelOption[] {
  const settings = getSettings_DEPRECATED() || {}
  if (!settings.availableModels) {
    return options // No restrictions
  }
  return options.filter(
    opt =>
      opt.value === null || (opt.value !== null && isModelAllowed(opt.value)),
  )
}
