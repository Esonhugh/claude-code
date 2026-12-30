// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { isUltrathinkEnabled } from './thinking.js'
import { getInitialSettings, getSettingsForSource } from './settings/settings.js'
import type { SettingsJson } from './settings/types.js'
import {
  getCanonicalName,
  getDefaultMainLoopModel,
  getMainLoopModel,
  parseUserSpecifiedModel,
} from './model/model.js'
import { isProSubscriber, isMaxSubscriber, isTeamSubscriber } from './auth.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from 'src/services/analytics/growthbook.js'
import { getAPIProvider } from './model/providers.js'
import { get3PModelCapabilityOverride } from './model/modelSupportOverrides.js'
import { getOpenAICatalogEffort } from './model/openaiModelOptions.js'
import { isEnvTruthy } from './envUtils.js'
import { isAnt } from 'src/utils/userType.js'
import { getIsNonInteractiveSession } from 'src/bootstrap/state.js'

export type EffortLevel =
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultra'
  | 'ultracode'

export const EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'ultracode',
] as const

export type OpenAIEffortLevel = 'none' | 'minimal' | 'xhigh' | 'ultra'
export type UltracodeEffortLevel = 'ultracode'
export type EffortValue = EffortLevel | OpenAIEffortLevel | UltracodeEffortLevel | number
export type ConfiguredEffortLevel = Exclude<EffortValue, number | 'ultracode'>

// @[MODEL LAUNCH]: Add the new model to the allowlist if it supports the effort parameter.
export function modelSupportsEffort(model: string): boolean {
  const m = model.toLowerCase()
  if (isEnvTruthy(process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT)) {
    return true
  }
  const supported3P = get3PModelCapabilityOverride(model, 'effort')
  if (supported3P !== undefined) {
    return supported3P
  }
  if (getAPIProvider() === 'openai') {
    return true
  }
  if (getAPIProvider() === 'gemini') {
    return !/^gemini-(?:1\.|2\.0)/i.test(m.replace(/^models\//i, ''))
  }
  // Supported by current Claude effort-capable model families.
  if (
    m.includes('opus-5') ||
    m.includes('fable-5') ||
    m.includes('mythos-5') ||
    m.includes('mythos-preview') ||
    m.includes('opus-4-8') ||
    m.includes('opus-4-7') ||
    m.includes('opus-4-6') ||
    m.includes('sonnet-5') ||
    m.includes('sonnet-4-6') ||
    m.includes('haiku-5')
  ) {
    return true
  }
  // Exclude any other known legacy models (haiku, older opus/sonnet variants)
  if (m.includes('haiku') || m.includes('sonnet') || m.includes('opus')) {
    return false
  }

  // IMPORTANT: Do not change the default effort support without notifying
  // the model launch DRI and research. This is a sensitive setting that can
  // greatly affect model quality and bashing.

  // Default to true for unknown model strings on 1P.
  // Do not default to true for 3P as they have different formats for their
  // model strings (ex. anthropics/claude-code#30795)
  return getAPIProvider() === 'firstParty'
}

// @[MODEL LAUNCH]: Add new models to the max-effort allowlist.
// Max is available on the current Claude 5 families, Mythos Preview, Opus
// 4.6–4.8, and Sonnet 4.6.
export function modelSupportsMaxEffort(model: string): boolean {
  const supported3P = get3PModelCapabilityOverride(model, 'max_effort')
  if (supported3P !== undefined) {
    return supported3P
  }
  if (getAPIProvider() === 'openai') {
    return true
  }
  const m = model.toLowerCase()
  if (
    m.includes('opus-5') ||
    m.includes('fable-5') ||
    m.includes('mythos-5') ||
    m.includes('mythos-preview') ||
    m.includes('opus-4-8') ||
    m.includes('opus-4-7') ||
    m.includes('opus-4-6') ||
    m.includes('sonnet-5') ||
    m.includes('sonnet-4-6') ||
    m.includes('haiku-5-5')
  ) {
    return true
  }
  // @ts-ignore - recovered code
  if (isAnt() && resolveAntModel(model)) {
    return true
  }
  return false
}

export function modelSupportsXHighEffort(model: string): boolean {
  const m = model.toLowerCase()
  return (
    m.includes('opus-5') ||
    m.includes('fable-5') ||
    m.includes('mythos-5') ||
    m.includes('opus-4-8') ||
    m.includes('opus-4-7') ||
    m.includes('sonnet-5') ||
    m.includes('haiku-5-5')
  )
}

export function getSupportedEffortLevelsForModel(
  model: string,
): readonly ConfiguredEffortLevel[] {
  if (getAPIProvider() === 'openai') {
    if (!modelSupportsEffort(model)) return []
    const catalog = getOpenAICatalogEffort(model)
    if (catalog?.effortOptions) {
      return catalog.effortOptions.flatMap(level => (level === 'ultracode' ? [] : [level]))
    }
    return [
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      ...(modelSupportsMaxEffort(model) ? (['max'] as const) : []),
      'ultra',
    ]
  }

  if (getAPIProvider() === 'gemini') {
    if (!modelSupportsEffort(model)) return []
    return ['none', 'minimal', 'low', 'medium', 'high']
  }

  return [
    'minimal',
    'low',
    'medium',
    'high',
    ...(modelSupportsXHighEffort(model) ? (['xhigh'] as const) : []),
    ...(modelSupportsMaxEffort(model) ? (['max'] as const) : []),
  ]
}

export function isEffortLevel(
  value: string,
): value is EffortLevel | OpenAIEffortLevel | UltracodeEffortLevel {
  return (EFFORT_LEVELS as readonly string[]).includes(value)
}

export function parseEffortValue(value: unknown): EffortValue | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined
  }
  if (typeof value === 'number' && isValidNumericEffort(value)) {
    return value
  }
  const str = String(value).toLowerCase()
  if (isEffortLevel(str)) {
    return str
  }
  const numericValue = parseInt(str, 10)
  if (!isNaN(numericValue) && isValidNumericEffort(numericValue)) {
    return numericValue
  }
  return undefined
}

/**
 * Numeric values are model-default only and not persisted.
 * Write sites call this before saving to settings so the Zod schema
 * never rejects a write.
 */
export function toPersistableEffort(
  value: EffortValue | undefined,
): EffortLevel | undefined {
  if (
    value === 'minimal' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max' ||
    value === 'ultra' ||
    value === 'ultracode'
  ) {
    return value
  }
  return undefined
}

/** Settings key for per-model values: canonical name without the [1m] suffix. */
function effortModelKey(model: string): string {
  return getCanonicalName(model).replace(/\[1m\]$/i, '')
}

/**
 * The effort saved for `model`, as official Claude Code keeps it: per model
 * under modelSettings.<model>.effortLevel.
 */
export function getSavedEffort(
  settings: SettingsJson | null | undefined,
  model: string,
): EffortLevel | undefined {
  const key = effortModelKey(model)
  const byModel = settings?.modelSettings ?? {}
  return toPersistableEffort(
    byModel[key]?.effortLevel ??
      Object.entries(byModel).find(([name]) => effortModelKey(name) === key)?.[1]
        ?.effortLevel,
  )
}

/** Saves `level` (undefined clears it) as `model`'s effort, where official /effort does. */
export function savedEffortPatch(
  level: EffortLevel | undefined,
  model: string = getMainLoopModel(),
): SettingsJson {
  return { modelSettings: { [effortModelKey(model)]: { effortLevel: level } } }
}

// --effort from the command line: it holds across /model switches.
let cliEffort: EffortValue | undefined

/** The session's starting effort: --effort, else the level saved for the model. */
export function getStartupEffort(flag: unknown): EffortValue | undefined {
  cliEffort = parseEffortValue(flag)
  return cliEffort ?? getInitialEffortSetting()
}

/** Clears a startup --effort override so resetting effort to default/auto can take effect. */
export function clearStartupEffort(): void {
  cliEffort = undefined
}

/**
 * The effort a switch to `model` (null: the default model) lands on, as in
 * official Claude Code: --effort or a flag-settings effortLevel (the web's
 * effort menu), else the level saved for that model, else undefined (the
 * model's own default).
 */
export function getEffortForModel(model: string | null): EffortValue | undefined {
  return (
    parseEffortValue(getSettingsForSource('flagSettings')?.effortLevel) ??
    cliEffort ??
    getInitialEffortSetting(
      model === null ? getDefaultMainLoopModel() : parseUserSpecifiedModel(model),
    )
  )
}

export function getInitialEffortSetting(
  model: string = getMainLoopModel(),
): EffortLevel | undefined {
  // The user file's top-level effortLevel is not read (official ignores it
  // too); project, local, managed and flag settings may still set one.
  const topLevel = (
    ['flagSettings', 'policySettings', 'localSettings', 'projectSettings'] as const
  )
    .map(source => getSettingsForSource(source)?.effortLevel)
    .find(level => level !== undefined)
  return getSavedEffort(getInitialSettings(), model) ?? toPersistableEffort(topLevel)
}

/**
 * Decide what effort level (if any) to persist when the user selects a model
 * in ModelPicker. Keeps an explicit prior /effort choice sticky even when it
 * matches the picked model's default, while letting purely-default and
 * session-ephemeral effort (CLI --effort, EffortCallout default) fall through
 * to undefined so it follows future model-default changes.
 *
 * priorPersisted must come from userSettings on disk
 * (getSettingsForSource('userSettings')?.effortLevel), NOT merged settings
 * (project/policy layers would leak into the user's global settings.json)
 * and NOT AppState.effortValue (includes session-scoped sources that
 * deliberately do not write to settings.json).
 */
export function resolvePickerEffortPersistence(
  picked: EffortLevel | undefined,
  modelDefault: EffortLevel,
  priorPersisted: EffortLevel | undefined,
  toggledInPicker: boolean,
): EffortLevel | undefined {
  const hadExplicit = priorPersisted !== undefined || toggledInPicker
  return hadExplicit || picked !== modelDefault ? picked : undefined
}

export function getEffortEnvOverride(): EffortValue | null | undefined {
  const envOverride = process.env.CLAUDE_CODE_EFFORT_LEVEL
  return envOverride?.toLowerCase() === 'unset' ||
    envOverride?.toLowerCase() === 'auto'
    ? null
    : parseEffortValue(envOverride)
}

/**
 * Resolve the effort value that will actually be sent to the API for a given
 * model, following the full precedence chain:
 *   env CLAUDE_CODE_EFFORT_LEVEL → appState.effortValue → model default
 *
 * Returns undefined when no effort parameter should be sent (env set to
 * 'unset', or no default exists for the model). Configured values are not
 * downgraded based on model capability.
 */
export function resolveAppliedEffort(
  model: string,
  appStateEffortValue: EffortValue | undefined,
): EffortValue | undefined {
  const envOverride = getEffortEnvOverride()
  if (envOverride === null) {
    return undefined
  }
  const resolved =
    envOverride ?? appStateEffortValue ?? getDefaultEffortForModel(model)
  return resolved === 'ultracode' ? 'xhigh' : resolved
}

/**
 * Resolve the effort level to show the user. Wraps resolveAppliedEffort
 * with the 'high' fallback (what the API uses when no effort param is sent).
 * Single source of truth for the status bar and /effort output (CC-1088).
 */
export function getDisplayedEffortLevel(
  model: string,
  appStateEffort: EffortValue | undefined,
): EffortLevel {
  const resolved = resolveAppliedEffort(model, appStateEffort) ?? 'high'
  return convertEffortValueToLevel(resolved)
}

/**
 * Build the ` with {level} effort` suffix shown in Logo/Spinner.
 * Returns empty string if the user hasn't explicitly set an effort value.
 * Delegates to resolveAppliedEffort() so the displayed level matches what
 * the API actually receives.
 */
export function getEffortSuffix(
  model: string,
  effortValue: EffortValue | undefined,
): string {
  if (effortValue === undefined) return ''
  const resolved = resolveAppliedEffort(model, effortValue)
  if (resolved === undefined) return ''
  return ` with ${resolved} effort`
}

export function isValidNumericEffort(value: number): boolean {
  return Number.isInteger(value)
}

export function convertEffortValueToLevel(value: EffortValue): EffortLevel {
  if (typeof value === 'string') {
    if (value === 'none') return 'low'
    if (value === 'xhigh' || value === 'ultra' || value === 'ultracode')
      return 'high'
    // Runtime guard: value may come from remote config (GrowthBook) where
    // TypeScript types can't help us. Coerce unknown strings to 'high'
    // rather than passing them through unchecked.
    return isEffortLevel(value) ? value : 'high'
  }
  if (isAnt() && typeof value === 'number') {
    if (value <= 50) return 'low'
    if (value <= 85) return 'medium'
    if (value <= 100) return 'high'
    return 'max'
  }
  return 'high'
}

/**
 * Get user-facing description for effort levels
 *
 * @param level The effort level to describe
 * @returns Human-readable description
 */
export function getEffortLevelDescription(level: EffortLevel | OpenAIEffortLevel | UltracodeEffortLevel): string {
  switch (level) {
    case 'minimal':
      return 'Minimal reasoning effort'
    case 'low':
      return 'Quick, straightforward implementation with minimal overhead'
    case 'medium':
      return 'Balanced approach with standard implementation and testing'
    case 'high':
      return 'Comprehensive implementation with extensive testing and documentation'
    case 'max':
      return 'Maximum capability with deepest reasoning'
    case 'none':
      return 'No reasoning for latency-critical OpenAI tasks'
    case 'xhigh':
      return 'Extended capability for long-horizon work'
    case 'ultra':
      return 'Ultra effort'
    case 'ultracode':
      return 'xhigh + dynamic workflow orchestration'
  }
}

/**
 * Get user-facing description for effort values (both string and numeric)
 *
 * @param value The effort value to describe
 * @returns Human-readable description
 */
export function getEffortValueDescription(value: EffortValue): string {
  if (isAnt() && typeof value === 'number') {
    return `[ANT-ONLY] Numeric effort value of ${value}`
  }

  if (typeof value === 'string') {
    return getEffortLevelDescription(value)
  }
  return 'Balanced approach with standard implementation and testing'
}

export type OpusDefaultEffortConfig = {
  enabled: boolean
  dialogTitle: string
  dialogDescription: string
}

const OPUS_DEFAULT_EFFORT_CONFIG_DEFAULT: OpusDefaultEffortConfig = {
  enabled: true,
  dialogTitle: 'We recommend medium effort for Opus',
  dialogDescription:
    'Effort determines how long Claude thinks for when completing your task. We recommend medium effort for most tasks to balance speed and intelligence and maximize rate limits. Use ultrathink to trigger high effort when needed.',
}

export function getOpusDefaultEffortConfig(): OpusDefaultEffortConfig {
  const config = getFeatureValue_CACHED_MAY_BE_STALE(
    'tengu_grey_step2',
    OPUS_DEFAULT_EFFORT_CONFIG_DEFAULT,
  )
  return {
    ...OPUS_DEFAULT_EFFORT_CONFIG_DEFAULT,
    ...config,
  }
}

// @[MODEL LAUNCH]: Update the default effort levels for new models
export function getDefaultEffortForModel(
  model: string,
): EffortValue | undefined {
  if (isAnt()) {
    // @ts-ignore - recovered code
    const config = getAntModelOverrideConfig()
    const isDefaultModel =
      config?.defaultModel !== undefined &&
      model.toLowerCase() === config.defaultModel.toLowerCase()
    if (isDefaultModel && config?.defaultModelEffortLevel) {
      return config.defaultModelEffortLevel
    }
    // @ts-ignore - recovered code
    const antModel = resolveAntModel(model)
    if (antModel) {
      if (antModel.defaultEffortLevel) {
        return antModel.defaultEffortLevel
      }
      if (antModel.defaultEffortValue !== undefined) {
        return antModel.defaultEffortValue
      }
    }
    // Always default ants to undefined/high
    return undefined
  }

  // IMPORTANT: Do not change the default effort level without notifying
  // the model launch DRI and research. Default effort is a sensitive setting
  // that can greatly affect model quality and bashing.

  // Fork: headless runs (-p, SDK) default to high; on the public bench the
  // extra effort went into running tests and verifying before finishing.
  if (getIsNonInteractiveSession() && modelSupportsEffort(model)) {
    return 'high'
  }

  // ChatGPT: the account's catalog default, which Codex sends explicitly.
  if (getAPIProvider() === 'openai') {
    const catalogDefault = getOpenAICatalogEffort(model)?.defaultEffort
    if (catalogDefault) return catalogDefault
  }

  const normalizedModel = model.toLowerCase()
  // Official 2.1.311 model catalog: default_effort medium for the 5.5 models.
  if (
    normalizedModel.includes('opus-5-5') ||
    normalizedModel.includes('sonnet-5-5') ||
    normalizedModel.includes('haiku-5-5')
  ) {
    return 'medium'
  }
  if (
    normalizedModel.includes('fable-5') ||
    normalizedModel.includes('mythos-5') ||
    normalizedModel.includes('mythos-preview')
  ) {
    return 'high'
  }

  // Default effort on Opus 4.6 to medium for Pro.
  // Max/Team also get medium when the tengu_grey_step2 config is enabled.
  if (model.toLowerCase().includes('opus-4-6')) {
    if (isProSubscriber()) {
      return 'medium'
    }
    if (
      getOpusDefaultEffortConfig().enabled &&
      (isMaxSubscriber() || isTeamSubscriber())
    ) {
      return 'medium'
    }
  }

  // When ultrathink feature is on, default effort to medium (ultrathink bumps to high)
  if (isUltrathinkEnabled() && modelSupportsEffort(model)) {
    return 'medium'
  }

  // Fallback to undefined, which means we don't set an effort level. This
  // should resolve to high effort level in the API.
  return undefined
}
