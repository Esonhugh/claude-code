/**
 * Passthrough facade for rate limit header processing.
 * The upstream ANT-only /mock-limits implementation is omitted in this build,
 * while keeping this module seam for callers and tests (e.g. sessionMeasure.test.ts).
 */

import type { APIError } from '@anthropic-ai/sdk'

export function shouldProcessMockLimits(): boolean {
  return false
}

export function processRateLimitHeaders(
  headers: globalThis.Headers,
): globalThis.Headers {
  return headers
}

export function shouldProcessRateLimits(isSubscriber: boolean): boolean {
  return isSubscriber
}

export function checkMockRateLimitError(
  _currentModel: string,
  _isFastModeActive?: boolean,
): APIError | null {
  return null
}

export function isMockRateLimitError(_error: APIError): boolean {
  return false
}
