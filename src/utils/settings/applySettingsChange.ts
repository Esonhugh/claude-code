import { feature } from 'bun:bundle'
import isEqual from 'lodash-es/isEqual.js'
import type { AppState } from '../../state/AppState.js'
import type { ToolPermissionContext } from '../../Tool.js'
import { logForDebugging } from '../debug.js'
import { updateHooksConfigSnapshot } from '../hooks/hooksConfigSnapshot.js'
import {
  applyRestrictivePermissionSettings,
  createDisabledBypassPermissionsContext,
  findOverlyBroadBashPermissions,
  isBypassPermissionsModeDisabled,
  removeDangerousPermissions,
  transitionPlanAutoMode,
  verifyAutoModeGateAccess,
} from '../permissions/permissionSetup.js'
import { syncPermissionRulesFromDisk } from '../permissions/permissions.js'
import {
  loadAllPermissionRulesFromDisk,
  shouldAllowManagedPermissionRulesOnly,
} from '../permissions/permissionsLoader.js'
import type { ToolPermissionRulesBySource } from '../../Tool.js'
import { SETTING_SOURCES, type SettingSource } from './constants.js'
import { getInitialSettings } from './settings.js'
import { isAnt } from 'src/utils/userType.js'

const DISK_RULE_SOURCES: readonly string[] = [...SETTING_SOURCES, 'sshOverlay']

/**
 * Apply a settings change to app state. Re-reads settings from disk,
 * reloads permissions and hooks, and pushes the new state.
 *
 * Used by both the interactive path (AppState.tsx via useSettingsChange) and
 * the headless/SDK path (print.ts direct subscribe) so that managed-settings
 * / policy changes are fully applied in both modes.
 *
 * The settings cache is reset by the notifier (changeDetector.fanOut) before
 * listeners are iterated, so getInitialSettings() here reads fresh disk
 * state. Previously this function reset the cache itself, which — combined
 * with useSettingsChange's own reset — caused N disk reloads per notification
 * for N subscribers.
 *
 * Side-effects like clearing auth caches and applying env vars are handled by
 * `onChangeAppState` which fires when `settings` changes in state.
 */
export function applySettingsChange(
  source: SettingSource,
  setAppState: (f: (prev: AppState) => AppState) => void,
): void {
  const newSettings = getInitialSettings()

  logForDebugging(`Settings changed from ${source}, updating app state`)

  const updatedRules = loadAllPermissionRulesFromDisk()
  updateHooksConfigSnapshot()

  let syncedState: Pick<AppState, 'toolPermissionContext' | 'fastMode'> | undefined
  let pluginsSettingsChanged = false
  setAppState(prev => {
    let newContext = applyRestrictivePermissionSettings(
      syncPermissionRulesFromDisk(prev.toolPermissionContext, updatedRules),
    )

    // Ant-only: re-strip overly broad Bash allow rules after settings sync
    if (
      isAnt() &&
      process.env.CLAUDE_CODE_ENTRYPOINT !== 'local-agent'
    ) {
      const overlyBroad = findOverlyBroadBashPermissions(updatedRules, [])
      if (overlyBroad.length > 0) {
        newContext = removeDangerousPermissions(newContext, overlyBroad)
      }
    }

    if (
      newContext.isBypassPermissionsModeAvailable &&
      isBypassPermissionsModeDisabled()
    ) {
      newContext = createDisabledBypassPermissionsContext(newContext)
    }

    // Disk-sourced stash entries were just reloaded from disk; drop them so
    // the re-strip below rebuilds them from what is on disk now and a rule
    // deleted from settings is not restored when auto mode ends.
    if (newContext.strippedDangerousRules) {
      const managedOnly = shouldAllowManagedPermissionRulesOnly()
      const stash: ToolPermissionRulesBySource = {}
      for (const [source, rules] of Object.entries(
        newContext.strippedDangerousRules,
      )) {
        if (DISK_RULE_SOURCES.includes(source)) continue
        // Managed-only clears cliArg and session rules; command rules stay.
        if (managedOnly && source !== 'command') continue
        if (rules) stash[source as keyof ToolPermissionRulesBySource] = [...rules]
      }
      newContext = { ...newContext, strippedDangerousRules: stash }
    }

    newContext = transitionPlanAutoMode(newContext)

    // Sync effortLevel from settings to top-level AppState when it changes
    // (e.g. via applyFlagSettings from IDE). Only propagate if the setting
    // itself changed — otherwise unrelated settings churn (e.g. tips dismissal
    // on startup) would clobber a --effort CLI flag value held in AppState.
    const prevEffort = prev.settings.effortLevel
    const newEffort = newSettings.effortLevel
    const effortChanged = prevEffort !== newEffort

    if (
      !isEqual(prev.settings.enabledPlugins, newSettings.enabledPlugins) ||
      !isEqual(
        prev.settings.extraKnownMarketplaces,
        newSettings.extraKnownMarketplaces,
      ) ||
      !isEqual(prev.settings.pluginRedirects, newSettings.pluginRedirects)
    ) {
      pluginsSettingsChanged = true
    }

    syncedState = { toolPermissionContext: newContext, fastMode: prev.fastMode }
    return {
      ...prev,
      settings: newSettings,
      toolPermissionContext: newContext,
      // Only propagate a defined new value — when the disk key is absent
      // (e.g. /effort max for non-ants writes undefined; --effort CLI flag),
      // prev.settings.effortLevel can be stale (internal writes suppress the
      // watcher that would resync AppState.settings), so effortChanged would
      // be true and we'd wipe a session-scoped value held in effortValue.
      ...(effortChanged && newEffort !== undefined
        ? { effortValue: newEffort }
        : {}),
    }
  })

  if (pluginsSettingsChanged) {
    void import('../plugins/refresh.js')
      .then(({ refreshActivePlugins }) => refreshActivePlugins(setAppState))
      .catch(err => {
        logForDebugging(
          `Failed to hot-reload plugins after settings change: ${err instanceof Error ? err.message : String(err)}`,
          { level: 'warn' },
        )
      })
  }

  // Like official 2.1.251 and 2.1.295, re-check auto mode against the new
  // settings: disableAutoMode added mid-session leaves auto, and removing it
  // offers auto again without a restart.
  if (feature('TRANSCRIPT_CLASSIFIER') && syncedState) {
    void recheckAutoModeGate(
      syncedState.toolPermissionContext,
      syncedState.fastMode,
      setAppState,
    )
  }
}

/** Applies a fresh auto mode gate check to the current state. */
export async function recheckAutoModeGate(
  context: ToolPermissionContext,
  fastMode: boolean | undefined,
  setAppState: (f: (prev: AppState) => AppState) => void,
): Promise<void> {
  const { updateContext, notification } = await verifyAutoModeGateAccess(
    context,
    fastMode,
  )
  setAppState(prev => {
    const nextContext = updateContext(prev.toolPermissionContext)
    const next =
      nextContext === prev.toolPermissionContext
        ? prev
        : { ...prev, toolPermissionContext: nextContext }
    if (!notification) return next
    return {
      ...next,
      notifications: {
        ...next.notifications,
        queue: [
          ...next.notifications.queue,
          {
            key: 'auto-mode-gate-notification',
            text: notification,
            color: 'warning' as const,
            priority: 'high' as const,
          },
        ],
      },
    }
  })
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Recursively merges `incoming` into `existing` for `apply_flag_settings`:
 * - Plain objects are merged recursively so sibling keys survive.
 * - Arrays and primitives replace the target key.
 * - `null` deletes the key at any nesting depth (JSON cannot transmit `undefined`,
 *   and Zod rejects nested `null`s, which would otherwise disable the whole layer).
 */
export function mergeFlagSettingsInline(
  existing: Record<string, unknown> | null | undefined,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  if (isPlainObject(existing)) {
    for (const [key, value] of Object.entries(existing)) {
      if (value === null || value === undefined) continue
      result[key] = isPlainObject(value) ? mergeFlagSettingsInline(value, {}) : value
    }
  }
  for (const [key, value] of Object.entries(incoming)) {
    if (value === null) {
      delete result[key]
      continue
    }
    if (value === undefined) continue
    const prev = result[key]
    if (isPlainObject(value)) {
      result[key] = mergeFlagSettingsInline(
        isPlainObject(prev) ? prev : undefined,
        value,
      )
    } else {
      result[key] = value
    }
  }
  return result
}
