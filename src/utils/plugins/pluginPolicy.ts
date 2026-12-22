/**
 * Plugin policy checks backed by managed settings (policySettings).
 *
 * Kept as a leaf module (only imports settings) to avoid circular dependencies
 * — marketplaceHelpers.ts imports marketplaceManager.ts which transitively
 * reaches most of the plugin subsystem.
 */

import { logForDebugging } from '../debug.js'
import { getSettingsForSource } from '../settings/settings.js'

const MAX_PLUGIN_REDIRECT_CHAIN = 16
const REDIRECTABLE_PLUGIN_ID_RE =
  /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$/
const NON_REDIRECTABLE_MARKETPLACES = new Set([
  'builtin',
  'inline',
  'skills-dir',
])

function isValidRedirectPluginId(id: string): boolean {
  if (!REDIRECTABLE_PLUGIN_ID_RE.test(id)) return false
  const at = id.indexOf('@')
  if (at <= 0 || at === id.length - 1) return false
  const marketplace = id.slice(at + 1)
  return !NON_REDIRECTABLE_MARKETPLACES.has(marketplace)
}

/**
 * Check if a plugin is force-disabled by org policy (managed-settings.json).
 * Policy-blocked plugins cannot be installed or enabled by the user at any
 * scope. Used as the single source of truth for policy blocking across the
 * install chokepoint, enable op, and UI filters.
 */
export function isPluginBlockedByPolicy(pluginId: string): boolean {
  const policyEnabled = getSettingsForSource('policySettings')?.enabledPlugins
  return policyEnabled?.[pluginId] === false
}

/**
 * Read managed `pluginRedirects` from policySettings (managed-settings.json).
 * Lower-precedence settings sources (user/project/local/flag) cannot define
 * plugin redirects.
 */
export function getManagedPluginRedirects(): Record<string, string> | null {
  const raw = getSettingsForSource('policySettings')?.pluginRedirects
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw
}

/**
 * Resolve a plugin ID through managed `pluginRedirects`, following chains up to
 * MAX_PLUGIN_REDIRECT_CHAIN and rejecting cycles or invalid IDs safely.
 */
export function resolvePluginRedirect(pluginId: string): {
  targetId: string
  redirected: boolean
} {
  const redirects = getManagedPluginRedirects()
  if (!redirects || !isValidRedirectPluginId(pluginId)) {
    return { targetId: pluginId, redirected: false }
  }

  let current = pluginId
  const visited = new Set<string>([current])
  let steps = 0

  while (Object.hasOwn(redirects, current)) {
    const next = redirects[current]
    if (typeof next !== 'string' || !isValidRedirectPluginId(next)) {
      logForDebugging(
        `pluginRedirects: invalid target "${String(next)}" for "${current}"; ignoring redirect`,
        { level: 'warn' },
      )
      return { targetId: pluginId, redirected: false }
    }
    if (next === current) {
      break
    }
    if (visited.has(next)) {
      logForDebugging(
        `pluginRedirects: cycle detected starting from "${pluginId}" via "${next}"; ignoring redirect`,
        { level: 'warn' },
      )
      return { targetId: pluginId, redirected: false }
    }
    steps++
    if (steps > MAX_PLUGIN_REDIRECT_CHAIN) {
      logForDebugging(
        `pluginRedirects: chain length exceeded ${MAX_PLUGIN_REDIRECT_CHAIN} for "${pluginId}"; ignoring redirect`,
        { level: 'warn' },
      )
      return { targetId: pluginId, redirected: false }
    }
    visited.add(next)
    current = next
  }

  return { targetId: current, redirected: current !== pluginId }
}

export function resolvePluginRedirectId(pluginId: string): string {
  return resolvePluginRedirect(pluginId).targetId
}

/**
 * Return all source plugin IDs in managed `pluginRedirects` whose redirect
 * chain resolves to `targetId` (used for inheriting non-sensitive options).
 */
export function getPluginRedirectSources(targetId: string): string[] {
  const redirects = getManagedPluginRedirects()
  if (!redirects || !isValidRedirectPluginId(targetId)) return []
  const sources: string[] = []
  for (const oldId of Object.keys(redirects)) {
    if (oldId === targetId) continue
    const resolved = resolvePluginRedirect(oldId)
    if (resolved.redirected && resolved.targetId === targetId) {
      sources.push(oldId)
    }
  }
  return sources.sort()
}
