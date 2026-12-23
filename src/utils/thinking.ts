// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import type { Theme } from './theme.js'
import { feature } from 'bun:bundle'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../services/analytics/growthbook.js'
import { isEnvTruthy } from './envUtils.js'
import { parseNumericEnvVar } from './envValidation.js'
import { getCanonicalName } from './model/model.js'
import { get3PModelCapabilityOverride } from './model/modelSupportOverrides.js'
import { getAPIProvider } from './model/providers.js'
import { getSettingsWithErrors } from './settings/settings.js'
import { isAnt } from 'src/utils/userType.js'


export const THINKING_DISPLAYS = ['summarized', 'omitted', 'highlights'] as const
export type ThinkingDisplay = (typeof THINKING_DISPLAYS)[number]

export type ThinkingConfig =
  | { type: 'adaptive'; display?: ThinkingDisplay }
  | { type: 'enabled'; budgetTokens: number; display?: ThinkingDisplay }
  // mechanical: a tool-free helper call; like official 2.1.311 the request
  // carries no thinking parameter at all.
  | { type: 'disabled'; mechanical?: true }

/**
 * Applies a set_max_thinking_tokens request. `display` is the session display
 * mode after the request (an explicit null has already cleared it). An omitted
 * max_thinking_tokens keeps the current budget; null goes back to the
 * spawn-time config.
 */
export function applyThinkingRequest(
  current: ThinkingConfig | undefined,
  spawn: ThinkingConfig | undefined,
  maxTokens: number | null | undefined,
  display: ThinkingDisplay | undefined,
): ThinkingConfig | undefined {
  if (maxTokens === 0) return { type: 'disabled' }
  if (typeof maxTokens === 'number') {
    return { type: 'enabled', budgetTokens: maxTokens, display }
  }
  const base = maxTokens === undefined ? current : spawn
  if (base) return base.type === 'disabled' ? base : { ...base, display }
  return display !== undefined && shouldEnableThinkingByDefault()
    ? { type: 'adaptive', display }
    : undefined
}

/**
 * -p text output and non-verbose json show no thinking, so ask the API to
 * omit it unless --thinking-display chose a mode.
 */
export function shouldOmitThinkingByDefault(
  outputFormat: string | undefined,
  verbose: boolean | undefined,
): boolean {
  const format = outputFormat ?? 'text'
  return format === 'text' || (format === 'json' && !verbose)
}

/**
 * Build-time gate (feature) + runtime gate (GrowthBook). The build flag
 * controls code inclusion in external builds; the GB flag controls rollout.
 * CLAUDE_CODE_DISABLE_ULTRATHINK turns the keyword off for the user.
 */
export function isUltrathinkEnabled(): boolean {
  if (!feature('ULTRATHINK')) {
    return false
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_ULTRATHINK)) {
    return false
  }
  return getFeatureValue_CACHED_MAY_BE_STALE('tengu_turtle_carbon', true)
}

/**
 * Check if text contains the "ultrathink" keyword.
 */
export function hasUltrathinkKeyword(text: string): boolean {
  return /\bultrathink\b/i.test(text)
}

/**
 * Find positions of "ultrathink" keyword in text (for UI highlighting/notification)
 */
export function findThinkingTriggerPositions(text: string): Array<{
  word: string
  start: number
  end: number
}> {
  const positions: Array<{ word: string; start: number; end: number }> = []
  // Fresh /g literal each call — String.prototype.matchAll copies lastIndex
  // from the source regex, so a shared instance would leak state from
  // hasUltrathinkKeyword's .test() into this call on the next render.
  const matches = text.matchAll(/\bultrathink\b/gi)

  for (const match of matches) {
    if (match.index !== undefined) {
      positions.push({
        word: match[0],
        start: match.index,
        end: match.index + match[0].length,
      })
    }
  }

  return positions
}

const RAINBOW_COLORS: Array<keyof Theme> = [
  'rainbow_red',
  'rainbow_orange',
  'rainbow_yellow',
  'rainbow_green',
  'rainbow_blue',
  'rainbow_indigo',
  'rainbow_violet',
]

const RAINBOW_SHIMMER_COLORS: Array<keyof Theme> = [
  'rainbow_red_shimmer',
  'rainbow_orange_shimmer',
  'rainbow_yellow_shimmer',
  'rainbow_green_shimmer',
  'rainbow_blue_shimmer',
  'rainbow_indigo_shimmer',
  'rainbow_violet_shimmer',
]

export function getRainbowColor(
  charIndex: number,
  shimmer: boolean = false,
): keyof Theme {
  const colors = shimmer ? RAINBOW_SHIMMER_COLORS : RAINBOW_COLORS
  return colors[charIndex % colors.length]!
}

// TODO(inigo): add support for probing unknown models via API error detection
// Provider-aware thinking support detection (aligns with modelSupportsISP in betas.ts)
export function modelSupportsThinking(model: string): boolean {
  const supported3P = get3PModelCapabilityOverride(model, 'thinking')
  if (supported3P !== undefined) {
    return supported3P
  }
  if (isAnt()) {
    // @ts-ignore - recovered code
    if (resolveAntModel(model.toLowerCase())) {
      return true
    }
  }
  // IMPORTANT: Do not change thinking support without notifying the model
  // launch DRI and research. This can greatly affect model quality and bashing.
  const canonical = getCanonicalName(model)
  const provider = getAPIProvider()
  if (provider === 'gemini') {
    return !/^gemini-(?:1\.|2\.0)/i.test(
      model.replace(/^models\//i, '').toLowerCase(),
    )
  }
  // 1P and Foundry: all Claude 4+ models (including Haiku 4.5)
  if (provider === 'foundry' || provider === 'firstParty') {
    return !canonical.includes('claude-3-')
  }
  // 3P (Bedrock/Vertex): only Opus 4+ and Sonnet 4+
  return (
    canonical.startsWith('claude-fable-5') ||
    canonical.startsWith('claude-opus-5') ||
    canonical.startsWith('claude-sonnet-5') ||
    canonical === 'claude-haiku-5-5' ||
    canonical.includes('sonnet-4') ||
    canonical.includes('opus-4')
  )
}

// These models reject manual budgets and non-default sampling.
export function requiresAdaptiveThinkingContract(model: string): boolean {
  const canonical = getCanonicalName(model)
  return (
    canonical.startsWith('claude-fable-5') ||
    canonical.startsWith('claude-mythos-5') ||
    canonical.startsWith('claude-opus-5') ||
    canonical.startsWith('claude-sonnet-5') ||
    canonical === 'claude-haiku-5-5'
  )
}

export function requiresAlwaysOnAdaptiveThinking(model: string): boolean {
  const canonical = getCanonicalName(model)
  return (
    canonical.startsWith('claude-fable-5') ||
    canonical.startsWith('claude-mythos-5') ||
    canonical === 'claude-mythos-preview' ||
    canonical === 'claude-opus-5-5'
  )
}

export function supportsManualThinkingBudget(model: string): boolean {
  return getCanonicalName(model) === 'claude-mythos-preview'
}

// The API rejects `thinking: {type: 'disabled'}` on these models; like official,
// a disabled config is sent as adaptive thinking instead.
export function rejectsDisabledThinking(model: string): boolean {
  const canonical = getCanonicalName(model)
  return canonical === 'claude-sonnet-5-5' || canonical === 'claude-haiku-5-5'
}

/**
 * Gemini 2.5 Pro, Gemini 3+ Pro, Gemini 3.8+, and Gemini 4+ models cannot
 * disable thinking entirely:
 * - Gemini 2.5 Pro requires thinkingBudget >= 128 (0 returns HTTP 400).
 * - Only Gemini 3.0/3.1 Flash (`gemini-3-flash*`, `gemini-3.0-flash*`,
 *   `gemini-3.1-flash*`) accept thinkingLevel: 'MINIMAL'; all other Gemini 3+/4+
 *   models (Pro, Gemini 3.8+, and all Gemini 4 models) require thinkingLevel >= 'LOW'.
 * Because Gemini counts thought tokens against maxOutputTokens, short-output
 * callers (such as the Auto Mode XML classifier) need output headroom.
 */
export function isGeminiAlwaysOnThinkingModel(model: string): boolean {
  const normalized = model.replace(/^models\//i, '').toLowerCase()
  if (!normalized.startsWith('gemini-')) return false
  if (/^gemini-(?:1\.|2\.0)/i.test(normalized)) return false
  if (/^gemini-2\.5/i.test(normalized)) {
    return normalized.includes('-pro')
  }
  if (/^gemini-3(?:\.[01])?-flash/i.test(normalized)) {
    return false
  }
  return true
}

// @[MODEL LAUNCH]: Add the new model to the allowlist if it supports adaptive thinking.
export function modelSupportsAdaptiveThinking(model: string): boolean {
  const supported3P = get3PModelCapabilityOverride(model, 'adaptive_thinking')
  if (supported3P !== undefined) {
    return supported3P
  }
  const canonical = getCanonicalName(model)
  // Supported by a subset of Claude 4+ models
  if (
    canonical.startsWith('claude-opus-5') ||
    canonical.startsWith('claude-sonnet-5') ||
    canonical === 'claude-haiku-5-5' ||
    canonical.startsWith('claude-fable-5') ||
    canonical.startsWith('claude-mythos-5') ||
    canonical === 'claude-mythos-preview' ||
    canonical.includes('opus-4-8') ||
    canonical.includes('opus-4-7') ||
    canonical.includes('opus-4-6') ||
    canonical.includes('sonnet-4-6')
  ) {
    return true
  }
  // Exclude any other known legacy models (allowlist above catches 4-6 variants first)
  if (
    canonical.includes('opus') ||
    canonical.includes('sonnet') ||
    canonical.includes('haiku')
  ) {
    return false
  }
  // IMPORTANT: Do not change adaptive thinking support without notifying the
  // model launch DRI and research. This can greatly affect model quality and
  // bashing.

  // Newer models (4.6+) are all trained on adaptive thinking and MUST have it
  // enabled for model testing. DO NOT default to false for first party, otherwise
  // we may silently degrade model quality.

  // Default to true for unknown model strings on 1P and Foundry (because Foundry
  // is a proxy). Do not default to true for other 3P as they have different formats
  // for their model strings.
  const provider = getAPIProvider()
  if (provider === 'gemini') {
    return !/^gemini-(?:1\.|2\.0)/i.test(
      model.replace(/^models\//i, '').toLowerCase(),
    )
  }
  return provider === 'firstParty' || provider === 'foundry'
}

export function shouldEnableThinkingByDefault(): boolean {
  if (process.env.MAX_THINKING_TOKENS) {
    return parseNumericEnvVar(process.env.MAX_THINKING_TOKENS) > 0
  }

  const { settings } = getSettingsWithErrors()
  if (settings.alwaysThinkingEnabled === false) {
    return false
  }

  // IMPORTANT: Do not change default thinking enabled value without notifying
  // the model launch DRI and research. This can greatly affect model quality and
  // bashing.

  // Enable thinking by default unless explicitly disabled.
  return true
}
