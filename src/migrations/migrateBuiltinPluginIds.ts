import {
  canonicalBuiltinPluginId,
  isBuiltinPluginId,
} from '../plugins/builtinPluginIds.js'
import type { SettingsJson } from '../utils/settings/types.js'
import { updateSettingsForSource } from '../utils/settings/settings.js'

const MIGRATED_KEYS = ['enabledPlugins', 'pluginConfigs'] as const

/**
 * The settings patch that moves legacy built-in plugin keys (`agents-md@builtin`,
 * `diff@builtin`, `plugin-authoring@builtin`) to their `cc-plugin-*@builtin`
 * names, or null when there are none. An existing canonical key is kept, as
 * official 2.1.332 reads it ahead of the legacy one; the legacy key goes either way.
 */
export function builtinPluginIdsPatch(settings: SettingsJson): SettingsJson | null {
  const patch: Record<string, Record<string, unknown>> = {}
  for (const field of MIGRATED_KEYS) {
    const record = settings[field] as Record<string, unknown> | undefined
    if (!record || typeof record !== 'object') continue
    for (const [key, value] of Object.entries(record)) {
      if (!isBuiltinPluginId(key)) continue
      const canonical = canonicalBuiltinPluginId(key)
      if (!canonical || canonical === key) continue
      const changes = (patch[field] ??= {})
      changes[key] = undefined
      if (record[canonical] === undefined && changes[canonical] === undefined)
        changes[canonical] = value
    }
  }
  return Object.keys(patch).length > 0 ? (patch as SettingsJson) : null
}

/** Renames legacy built-in plugin keys in user settings. Safe to run again. */
export function migrateBuiltinPluginIds(): void {
  updateSettingsForSource('userSettings', builtinPluginIdsPatch)
}
