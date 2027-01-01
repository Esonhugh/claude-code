import { isClaudeAISubscriber } from '../auth.js'
import { getGlobalConfig } from '../config.js'
import { is1mContextDisabled } from '../context.js'

/**
 * Check if extra usage is enabled based on the cached disabled reason.
 * Extra usage is considered enabled if there's no disabled reason (null),
 * or if credits are simply depleted ('out_of_credits'). Undefined means no cache yet.
 */
function isExtraUsageEnabled(): boolean {
  const reason = getGlobalConfig().cachedExtraUsageDisabledReason
  return reason === null || reason === 'out_of_credits'
}

function check1mAccess(): boolean {
  if (is1mContextDisabled()) {
    return false
  }
  // Subscribers need extra usage enabled; non-subscribers (API/PAYG) have access.
  return isClaudeAISubscriber() ? isExtraUsageEnabled() : true
}

// @[MODEL LAUNCH]: Add check if the new model supports 1M context
export const checkOpus1mAccess = check1mAccess
export const checkSonnet1mAccess = check1mAccess
