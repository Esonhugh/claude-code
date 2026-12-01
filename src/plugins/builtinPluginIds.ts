/**
 * Built-in plugin ids. Kept free of runtime imports so settings migrations
 * and the CLI can resolve ids without loading the plugin registry.
 */

export const BUILTIN_MARKETPLACE_NAME = 'builtin'

/**
 * Check if a plugin ID represents a built-in plugin (ends with @builtin).
 */
export function isBuiltinPluginId(pluginId: string): boolean {
  return pluginId.endsWith(`@${BUILTIN_MARKETPLACE_NAME}`)
}

/**
 * Built-in plugins this build can ship. Official 2.1.332 also ships
 * cc-plugin-privacy and cc-plugin-telemetry; this fork ships neither, so both
 * are unknown ids here.
 */
const KNOWN_BUILTIN_PLUGIN_NAMES = new Set([
  'cc-plugin-agents-md',
  'cc-plugin-diff',
  'cc-plugin-plugin-authoring',
])

/** Pre-2.1.332 names that settings may still carry; the canonical key wins. */
const LEGACY_BUILTIN_PLUGIN_NAMES: Readonly<Record<string, string>> = {
  'agents-md': 'cc-plugin-agents-md',
  diff: 'cc-plugin-diff',
  'plugin-authoring': 'cc-plugin-plugin-authoring',
}

/**
 * The canonical `cc-plugin-*@builtin` id for a built-in plugin id or its
 * legacy alias, or undefined when this build ships no such built-in.
 */
export function canonicalBuiltinPluginId(pluginId: string): string | undefined {
  if (!isBuiltinPluginId(pluginId)) return undefined
  const name = pluginId.slice(0, -`@${BUILTIN_MARKETPLACE_NAME}`.length)
  const canonical = LEGACY_BUILTIN_PLUGIN_NAMES[name] ?? name
  return KNOWN_BUILTIN_PLUGIN_NAMES.has(canonical)
    ? `${canonical}@${BUILTIN_MARKETPLACE_NAME}`
    : undefined
}

/** Legacy settings keys that still name this canonical built-in plugin. */
export function legacyBuiltinPluginIds(name: string): string[] {
  return Object.entries(LEGACY_BUILTIN_PLUGIN_NAMES)
    .filter(([, canonical]) => canonical === name)
    .map(([legacy]) => `${legacy}@${BUILTIN_MARKETPLACE_NAME}`)
}

/**
 * A built-in plugin's entry in an id-keyed settings record (enabledPlugins,
 * pluginConfigs): the canonical key, else the first legacy key present.
 */
export function builtinPluginSetting<T>(
  record: Readonly<Record<string, T>> | undefined,
  name: string,
): T | undefined {
  if (!record) return undefined
  const canonical = LEGACY_BUILTIN_PLUGIN_NAMES[name] ?? name
  for (const key of [`${canonical}@${BUILTIN_MARKETPLACE_NAME}`, ...legacyBuiltinPluginIds(canonical)]) {
    if (Object.hasOwn(record, key) && record[key] !== undefined) return record[key]
  }
  return undefined
}
