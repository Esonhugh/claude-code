import { logForDebugging } from './debug.js'

export type EnvVarValidationResult = {
  effective: number
  status: 'valid' | 'capped' | 'invalid'
  message?: string
}

/**
 * Parse a numeric environment variable (official 2.1.339).
 * Accepts plain integers, consistently grouped thousands (`200_000`, `200,000`),
 * integer scientific notation (`2e5`, `2.5e5`), and `k`/`K` unit suffixes
 * (`64k` -> 64000). Rejects duration suffixes (`60s`, `500ms`, `5m`) and
 * trailing garbage instead of truncating via `parseInt`.
 */
export function parseNumericEnvVar(value: string | undefined): number {
  if (value === undefined) return NaN
  const normalized = value.trim()
  if (!normalized) return NaN

  if (/^[+-]?\d+$/.test(normalized)) {
    return parseInt(normalized, 10)
  }
  if (
    normalized.length <= 32 &&
    /^[+-]?(\d+(\.\d*)?|\.\d+)[eE][+-]?\d+$/.test(normalized)
  ) {
    const scientific = Number(normalized)
    return Number.isInteger(scientific) ? scientific : NaN
  }
  if (
    normalized.length <= 32 &&
    /^[+-]?\d{1,3}([_,\u00A0\u202F ])\d{3}(?:\1\d{3})*$/.test(normalized)
  ) {
    return parseInt(normalized.replace(/[_,\u00A0\u202F ]/g, ''), 10)
  }
  if (
    normalized.length <= 32 &&
    /^[+-]?(\d+(\.\d+)?|\.\d+)[kK]$/.test(normalized)
  ) {
    const scaled = Number(normalized.slice(0, -1)) * 1_000
    return Number.isFinite(scaled) && Number.isInteger(scaled) ? scaled : NaN
  }
  return NaN
}

export function validateBoundedIntEnvVar(
  name: string,
  value: string | undefined,
  defaultValue: number,
  upperLimit: number,
): EnvVarValidationResult {
  if (!value) {
    return { effective: defaultValue, status: 'valid' }
  }
  const parsed = parseNumericEnvVar(value)
  if (isNaN(parsed) || parsed <= 0) {
    const result: EnvVarValidationResult = {
      effective: defaultValue,
      status: 'invalid',
      message: `Invalid value "${value}" (using default: ${defaultValue})`,
    }
    logForDebugging(`${name} ${result.message}`)
    return result
  }
  if (parsed > upperLimit) {
    const result: EnvVarValidationResult = {
      effective: upperLimit,
      status: 'capped',
      message: `Capped from ${parsed} to ${upperLimit}`,
    }
    logForDebugging(`${name} ${result.message}`)
    return result
  }
  return { effective: parsed, status: 'valid' }
}
