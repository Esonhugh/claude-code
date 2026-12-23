/**
 * Plugin option storage and substitution.
 *
 * Plugins declare user-configurable options in `manifest.userConfig` — a record
 * of field schemas matching `McpbUserConfigurationOption`. At enable time the
 * user is prompted for values. Storage splits by `sensitive`:
 *   - `sensitive: true`  → secureStorage (keychain on macOS, .credentials.json elsewhere)
 *   - everything else    → settings.json `pluginConfigs[pluginId].options`
 *
 * `loadPluginOptions` reads and merges both. The substitution helpers are also
 * here (moved from mcpPluginIntegration.ts) so hooks/LSP/skills don't all
 * import from MCP-specific code.
 */

import { existsSync } from 'fs'
import { join } from 'path'
import memoize from 'lodash-es/memoize.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { logForDebugging } from '../debug.js'
import { getClaudeConfigHomeDir } from '../envUtils.js'
import { logError } from '../log.js'
import { getSecureStorage } from '../secureStorage/index.js'
import {
  getSettings_DEPRECATED,
  getSettingsForSource,
  updateSettingsForSource,
} from '../settings/settings.js'
import {
  getTrustedPluginConfigs,
  type UserConfigSchema,
  type UserConfigValues,
  validateUserConfig,
} from './mcpbHandler.js'
import { getPluginDataDir } from './pluginDirectories.js'

export type PluginOptionValues = UserConfigValues
export type PluginOptionSchema = UserConfigSchema

/** Resolve declared fields, treating stale picker values as unset before defaults. */
export function resolvePluginOptions(
  schema: PluginOptionSchema,
  saved: PluginOptionValues,
): PluginOptionValues {
  const options: PluginOptionValues = {}
  for (const [key, field] of Object.entries(schema)) {
    let value = saved[key]
    if (
      field.type === 'string' &&
      field.options !== undefined &&
      (typeof value !== 'string' || !field.options.includes(value))
    ) {
      value = undefined
    }
    value ??= field.default
    if (value !== undefined) options[key] = value
    else if (!field.required && field.options === undefined) options[key] = ''
  }
  return options
}

/**
 * Canonical storage key for a plugin's options in both `settings.pluginConfigs`
 * and `secureStorage.pluginSecrets`. Today this is `plugin.source` — always
 * `"${name}@${marketplace}"` (pluginLoader.ts:1400). `plugin.repository` is
 * a backward-compat alias that's set to the same string (1401); don't use it
 * for storage. UI code that manually constructs `` `${name}@${marketplace}` ``
 * produces the same key by convention — see PluginOptionsFlow, ManagePlugins.
 *
 * Exists so there's exactly one place to change if the key format ever drifts.
 */
export function getPluginStorageId(plugin: LoadedPlugin): string {
  return plugin.source
}

/**
 * Load sensitive options without importing merged settings into trusted hosts.
 * Memoized per-pluginId because hooks can fire per-tool-call and each call
 * would otherwise do a keychain spawn. Cache cleared via
 * `clearPluginOptionsCache` when settings change or plugins reload.
 */
export const loadPluginSecrets = memoize(
  (pluginId: string): PluginOptionValues => {
    // NOTE: storage.read() spawns `security find-generic-password` on macOS
    // (~50-100ms, synchronous). Mitigated by the memoize above (per-pluginId,
    // session-lifetime) + keychain's own 30s TTL cache — so one blocking spawn
    // per session per plugin-with-options. /reload-plugins clears the memoize
    // and the next hook/MCP-load after that eats a fresh spawn.
    try {
      const storage = getSecureStorage()
      return (
        // @ts-ignore - recovered code
        storage.read()?.pluginSecrets?.[pluginId] ??
        ({} as PluginOptionValues)
      )
    } catch {
      // Backend errors may embed credential payloads; keep the failure retryable.
      throw new Error('Unable to read plugin options from secure storage')
    }
  },
)

export const loadPluginOptions = memoize(
  (pluginId: string): PluginOptionValues => {
    const nonSensitive: PluginOptionValues = Object.assign(
      {},
      ...getTrustedPluginConfigs(pluginId).map(config => config.options),
    )

    // secureStorage wins on collision — schema determines destination so
    // collision shouldn't happen, but if a user hand-edits settings.json we
    // trust the more secure source.
    return { ...nonSensitive, ...loadPluginSecrets(pluginId) }
  },
)

export function clearPluginOptionsCache(): void {
  loadPluginSecrets.cache?.clear?.()
  loadPluginOptions.cache?.clear?.()
}

const optionChangeListeners = new Set<() => void>()

export function subscribePluginOptionsChange(listener: () => void): () => void {
  optionChangeListeners.add(listener)
  return () => { optionChangeListeners.delete(listener) }
}

// Plugins whose configure dialog is open right after install or enable: their
// missing options are not an error yet. Closing the dialog re-checks them.
const pendingOptionFlows = new Set<string>()

export function setPluginOptionsPending(pluginId: string, pending: boolean): void {
  if (pending) pendingOptionFlows.add(pluginId)
  else if (pendingOptionFlows.delete(pluginId)) for (const listener of optionChangeListeners) listener()
}

export function isPluginOptionsPending(pluginId: string): boolean {
  return pendingOptionFlows.has(pluginId)
}

/**
 * Save option values, splitting by `schema[key].sensitive`. Non-sensitive go
 * to userSettings; sensitive go to secureStorage. Writes are skipped if nothing
 * in that category is present.
 *
 * Clears the load cache on success so the next `loadPluginOptions` sees fresh.
 */
export function savePluginOptions(
  pluginId: string,
  values: PluginOptionValues,
  schema: PluginOptionSchema,
): void {
  // Partial reconfiguration must not require fields omitted from this save.
  const submittedSchema = Object.fromEntries(
    Object.entries(schema).filter(([key]) => Object.hasOwn(values, key)),
  )
  const validation = validateUserConfig(values, submittedSchema)
  if (!validation.valid) {
    throw new Error(`Invalid plugin options: ${validation.errors.join('; ')}`)
  }

  const nonSensitive: PluginOptionValues = {}
  const sensitive: PluginOptionValues = {}

  for (const [key, value] of Object.entries(values)) {
    if (schema[key]?.sensitive === true) {
      sensitive[key] = value
    } else {
      nonSensitive[key] = value
    }
  }

  // Scrub sets — see saveMcpServerUserConfig (mcpbHandler.ts) for the
  // rationale. Only keys in THIS save are scrubbed from the other store,
  // so partial reconfigures don't lose data.
  const sensitiveKeysInThisSave = new Set(Object.keys(sensitive))
  const nonSensitiveKeysInThisSave = new Set(Object.keys(nonSensitive))

  // secureStorage FIRST — if keychain fails, throw before touching
  // settings.json so old plaintext (if any) stays as fallback.
  const storage = getSecureStorage()
  const existingInSecureStorage =
    // @ts-ignore - recovered code
    storage.read()?.pluginSecrets?.[pluginId] ?? undefined
  const secureScrubbed = existingInSecureStorage
    ? Object.fromEntries(
        Object.entries(existingInSecureStorage).filter(
          ([k]) => !nonSensitiveKeysInThisSave.has(k),
        ),
      )
    : undefined
  const needSecureScrub =
    secureScrubbed &&
    existingInSecureStorage &&
    Object.keys(secureScrubbed).length !==
      Object.keys(existingInSecureStorage).length
  if (Object.keys(sensitive).length > 0 || needSecureScrub) {
    // @ts-ignore - recovered code
    const existing = storage.read() ?? {}
    // @ts-ignore - recovered code
    if (!existing.pluginSecrets) {
      // @ts-ignore - recovered code
      existing.pluginSecrets = {}
    }
    // @ts-ignore - recovered code
    existing.pluginSecrets[pluginId] = {
      ...secureScrubbed,
      ...sensitive,
    }
    // @ts-ignore - recovered code
    const result = storage.update(existing)
    // @ts-ignore - recovered code
    if (!result.success) {
      const err = new Error(
        `Failed to save sensitive plugin options for ${pluginId} to secure storage`,
      )
      logError(err)
      throw err
    }
    // @ts-ignore - recovered code
    if (result.warning) {
      // @ts-ignore - recovered code
      logForDebugging(`Plugin secrets save warning: ${result.warning}`, {
        level: 'warn',
      })
    }
  }

  // settings.json AFTER secureStorage — scrub sensitive keys via explicit
  // undefined (mergeWith deletion pattern). Only this plugin's entry is
  // written: merged settings would copy project/local keys into user settings.
  const existingInSettings =
    getSettingsForSource('userSettings')?.pluginConfigs?.[pluginId]?.options ??
    {}
  const keysToScrubFromSettings = Object.keys(existingInSettings).filter(k =>
    sensitiveKeysInThisSave.has(k),
  )
  if (
    Object.keys(nonSensitive).length > 0 ||
    keysToScrubFromSettings.length > 0
  ) {
    const scrubbed = Object.fromEntries(
      keysToScrubFromSettings.map(k => [k, undefined]),
    ) as Record<string, undefined>
    const options = {
      ...nonSensitive,
      ...scrubbed,
    } as PluginOptionValues
    const result = updateSettingsForSource('userSettings', {
      pluginConfigs: { [pluginId]: { options } },
    })
    if (result.error) {
      logError(result.error)
      throw new Error(
        `Failed to save plugin options for ${pluginId}: ${result.error.message}`,
      )
    }
  }

  clearPluginOptionsCache()
  for (const listener of optionChangeListeners) listener()
}

/**
 * Delete all stored option values for a plugin — both the non-sensitive
 * `settings.pluginConfigs[pluginId]` entry and the sensitive
 * `secureStorage.pluginSecrets[pluginId]` entry.
 *
 * Call this when the LAST installation of a plugin is uninstalled (i.e.,
 * alongside `markPluginVersionOrphaned`). Don't call on every uninstall —
 * a plugin can be installed in multiple scopes and the user's config should
 * survive removing it from one scope while it remains in another.
 *
 * Best-effort: keychain write failure is logged but doesn't throw, since
 * the uninstall itself succeeded and we don't want to surface a confusing
 * "uninstall failed" message for a cleanup side-effect.
 */
export type DeletePluginOptionsResult = {
  optionsFailed: boolean
  secretsFailed: boolean
  warning?: string
}

export function deletePluginOptions(
  pluginId: string,
  options?: { storage?: ReturnType<typeof getSecureStorage> },
): DeletePluginOptionsResult {
  // Settings side — also wipes the legacy mcpServers sub-key (same story:
  // orphaned on uninstall, never cleaned up before this PR).
  //
  // Use `undefined` (not `delete`) because `updateSettingsForSource` merges
  // via `mergeWith` — absent keys are ignored, only `undefined` triggers
  // removal.
  let optionsFailed = false
  let secretsFailed = false
  const settings = getSettings_DEPRECATED()
  const userConfigs = getSettingsForSource('userSettings')?.pluginConfigs
  type PluginConfigs = NonNullable<typeof settings.pluginConfigs>
  if (settings.pluginConfigs?.[pluginId] || userConfigs?.[pluginId]) {
    const pluginConfigs: Partial<PluginConfigs> = { [pluginId]: undefined }
    try {
      const { error } = updateSettingsForSource('userSettings', {
        pluginConfigs: pluginConfigs as PluginConfigs,
      })
      if (error) {
        optionsFailed = true
        logForDebugging(
          `deletePluginOptions: failed to clear settings.pluginConfigs[${pluginId}]: ${error.message}`,
          { level: 'warn' },
        )
      }
    } catch (error) {
      optionsFailed = true
      logForDebugging(
        `deletePluginOptions: threw clearing settings.pluginConfigs[${pluginId}]: ${error}`,
        { level: 'warn' },
      )
    }
  }

  // Secure storage side — delete both the top-level pluginSecrets[pluginId]
  // and any per-server composite keys `${pluginId}/${server}`.
  try {
    const storage = options?.storage ?? getSecureStorage()
    const detailed =
      typeof storage.readWithSource === 'function'
        ? (
            storage.readWithSource as () => {
              data: Record<string, unknown> | null
              source: 'primary' | 'secondary' | 'none'
              backendName: string
            }
          )()
        : (() => {
            // @ts-ignore - recovered code
            const data = storage.read() as Record<string, unknown> | null
            return {
              data: data ?? null,
              source: data != null ? ('primary' as const) : ('none' as const),
              backendName: storage.name ?? '',
            }
          })()
    const existing = detailed.data
    if (
      existing === null &&
      detailed.backendName === 'plaintext' &&
      existsSync(join(getClaudeConfigHomeDir(), '.credentials.json'))
    ) {
      secretsFailed = true
      logForDebugging(
        `deletePluginOptions: failed to read/parse .credentials.json while clearing secrets for ${pluginId}`,
        { level: 'warn' },
      )
    }
    // @ts-ignore - recovered code
    if (existing?.pluginSecrets) {
      const prefix = `${pluginId}/`
      // @ts-ignore - recovered code
      const survivingEntries = Object.entries(existing.pluginSecrets).filter(
        ([k]) => k !== pluginId && !k.startsWith(prefix),
      )
      if (
        // @ts-ignore - recovered code
        survivingEntries.length !== Object.keys(existing.pluginSecrets).length
      ) {
        // @ts-ignore - recovered code
        const result = storage.update({
          // @ts-ignore - recovered code
          ...existing,
          pluginSecrets:
            survivingEntries.length > 0
              ? Object.fromEntries(survivingEntries)
              : undefined,
        })
        // @ts-ignore - recovered code
        if (!result?.success) {
          secretsFailed = true
          logForDebugging(
            `deletePluginOptions: failed to clear pluginSecrets for ${pluginId} from keychain`,
            { level: 'warn' },
          )
        }
      }
    }
  } catch (error) {
    secretsFailed = true
    logForDebugging(
      `deletePluginOptions: threw clearing pluginSecrets for ${pluginId}: ${error}`,
      { level: 'warn' },
    )
  }

  clearPluginOptionsCache()
  for (const listener of optionChangeListeners) listener()

  const failedParts = [
    ...(optionsFailed ? ['saved options'] : []),
    ...(secretsFailed ? ['saved secrets'] : []),
  ]
  const warning =
    failedParts.length > 0
      ? `Warning: could not delete ${failedParts.join(' and ')} for ${pluginId}.`
      : undefined
  return { optionsFailed, secretsFailed, ...(warning ? { warning } : {}) }
}

/**
 * Find option keys whose saved values don't satisfy the schema — i.e., what to
 * prompt for. Returns the schema slice for those keys, or empty if everything
 * validates. Empty manifest.userConfig → empty result.
 *
 * Used by PluginOptionsFlow to decide whether to show the prompt after enable.
 */
export function getUnconfiguredOptions(
  plugin: LoadedPlugin,
): PluginOptionSchema {
  const manifestSchema = plugin.manifest.userConfig
  if (!manifestSchema || Object.keys(manifestSchema).length === 0) {
    return {}
  }

  const saved = resolvePluginOptions(
    manifestSchema,
    loadPluginOptions(getPluginStorageId(plugin)),
  )
  const validation = validateUserConfig(saved, manifestSchema)
  if (validation.valid) {
    return {}
  }

  // Return only the fields that failed. validateUserConfig reports errors as
  // strings keyed by title/key — simpler to just re-check each field here than
  // parse error strings.
  const unconfigured: PluginOptionSchema = {}
  for (const [key, fieldSchema] of Object.entries(manifestSchema)) {
    const single = validateUserConfig(
      { [key]: saved[key] } as PluginOptionValues,
      { [key]: fieldSchema },
    )
    if (!single.valid) {
      unconfigured[key] = fieldSchema
    }
  }
  return unconfigured
}

/**
 * Substitute ${CLAUDE_PLUGIN_ROOT} and ${CLAUDE_PLUGIN_DATA} with their paths.
 * On Windows, normalizes backslashes to forward slashes so shell commands
 * don't interpret them as escape characters.
 *
 * ${CLAUDE_PLUGIN_ROOT} — version-scoped install dir (recreated on update)
 * ${CLAUDE_PLUGIN_DATA} — persistent state dir (survives updates)
 *
 * Both patterns use the function-replacement form of .replace(): ROOT so
 * `$`-patterns in NTFS paths ($$, $', $`, $&) aren't interpreted; DATA so
 * getPluginDataDir (which lazily mkdirs) only runs when actually present.
 *
 * Used in MCP/LSP server command/args/env, hook commands, skill/agent content.
 */
export function substitutePluginVariables(
  value: string,
  plugin: { path: string; source?: string },
): string {
  const normalize = (p: string) =>
    process.platform === 'win32' ? p.replace(/\\/g, '/') : p
  let out = value.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, () =>
    normalize(plugin.path),
  )
  // source can be absent (e.g. hooks where pluginRoot is a skill root without
  // a plugin context). In that case ${CLAUDE_PLUGIN_DATA} is left literal.
  if (plugin.source) {
    const source = plugin.source
    out = out.replace(/\$\{CLAUDE_PLUGIN_DATA\}/g, () =>
      normalize(getPluginDataDir(source)),
    )
  }
  return out
}

/**
 * Substitute ${user_config.KEY} with saved option values.
 *
 * Throws on missing keys — callers pass this only after `validateUserConfig`
 * succeeded, so a miss here means a plugin references a key it never declared
 * in its schema. That's a plugin authoring bug; failing loud surfaces it.
 *
 * Use `substituteUserConfigInContent` for skill/agent prose — it handles
 * missing keys and sensitive-filtering instead of throwing.
 */
export function substituteUserConfigVariables(
  value: string,
  userConfig: PluginOptionValues,
): string {
  return value.replace(/\$\{user_config\.([^}]+)\}/g, (_match, key) => {
    const configValue = userConfig[key]
    if (configValue === undefined) {
      throw new Error(
        `Missing required user configuration value: ${key}. ` +
          `This should have been validated before variable substitution.`,
      )
    }
    return String(configValue)
  })
}

/**
 * Content-safe variant for skill/agent prose. Differences from
 * `substituteUserConfigVariables`:
 *
 *   - Sensitive-marked keys substitute to a descriptive placeholder instead of
 *     the actual value — skill/agent content goes to the model prompt, and
 *     we don't put secrets in the model's context.
 *   - Unknown keys stay literal (no throw) — matches how `${VAR}` env refs
 *     behave today when the var is unset.
 *
 * A ref to a sensitive key produces obvious-looking output so plugin authors
 * notice and move the ref into a hook/MCP env instead.
 */
export function substituteUserConfigInContent(
  content: string,
  options: PluginOptionValues,
  schema: PluginOptionSchema,
): string {
  return content.replace(/\$\{user_config\.([^}]+)\}/g, (match, key) => {
    if (schema[key]?.sensitive === true) {
      return `[sensitive option '${key}' not available in skill content]`
    }
    const value = options[key]
    if (value === undefined) {
      return match
    }
    return String(value)
  })
}
