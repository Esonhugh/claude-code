/**
 * Core plugin operations (install, uninstall, enable, disable, update)
 *
 * This module provides pure library functions that can be used by both:
 * - CLI commands (`claude plugin install/uninstall/enable/disable/update`)
 * - Interactive UI (ManagePlugins.tsx)
 *
 * Functions in this module:
 * - Do NOT call process.exit()
 * - Do NOT write to console
 * - Return result objects indicating success/failure with messages
 * - Can throw errors for unexpected failures
 */
import { dirname, join } from 'path'
import {
  getInlinePluginUrls,
  getInlinePlugins,
  getOriginalCwd,
} from '../../bootstrap/state.js'
import {
  builtinPluginSetting,
  canonicalBuiltinPluginId,
  isBuiltinPluginId,
  legacyBuiltinPluginIds,
} from '../../plugins/builtinPlugins.js'
import type { LoadedPlugin, PluginError, PluginManifest } from '../../types/plugin.js'
import { errorMessage, isENOENT, toError } from '../../utils/errors.js'
import { getFsImplementation } from '../../utils/fsOperations.js'
import { logError } from '../../utils/log.js'
import {
  clearAllCaches,
  markPluginVersionOrphaned,
} from '../../utils/plugins/cacheUtils.js'
import {
  findOrphanedAutoDependencies,
  findReverseDependents,
  findTransitiveReverseDependents,
  formatDependencyCountSuffix,
  formatReverseDependentsSuffix,
  formatUnresolvedDependencySuffix,
  getEnabledPluginIdsForScope,
  resolveEnableClosure,
} from '../../utils/plugins/dependencyResolver.js'
import {
  isInstallationRelevantToCurrentProject,
  loadInstalledPluginsFromDisk,
  loadInstalledPluginsV2,
  markPluginInstallationManual,
  removePluginInstallation,
  updateInstallationPathOnDisk,
} from '../../utils/plugins/installedPluginsManager.js'
import {
  getMarketplace,
  getPluginById,
  loadKnownMarketplacesConfig,
  loadKnownMarketplacesConfigSafe,
} from '../../utils/plugins/marketplaceManager.js'
import {
  COMMAND_SOURCES_DISABLED_MESSAGE,
  isEntryHelperDisabledByPolicy,
  isMarketplaceCommandLockdown,
  PluginRefusalError,
} from '../../utils/plugins/archiveInstall.js'
import { waitForRemoteManagedSettingsToLoad } from '../remoteManagedSettings/index.js'
import { deletePluginDataDir } from '../../utils/plugins/pluginDirectories.js'
import { getPluginIdsForDataCleanup } from '../../utils/plugins/pluginFolderCollision.js'
import {
  parsePluginIdentifier,
  pluginCliCommand,
  scopeToSettingSource,
} from '../../utils/plugins/pluginIdentifier.js'
import { resolvePluginRedirectId } from '../../utils/plugins/pluginPolicy.js'
import {
  formatResolutionError,
  installMissingDependencies,
  installResolvedPlugin,
  validatePathWithinBase,
} from '../../utils/plugins/pluginInstallationHelpers.js'
import {
  cachePlugin,
  copyPluginToVersionedCache,
  getVersionedCachePath,
  getVersionedZipCachePath,
  loadAllPlugins,
  getPluginReadFromFolder,
  loadAllPluginsCacheOnly,
  loadPluginManifest,
} from '../../utils/plugins/pluginLoader.js'
import { deletePluginOptions } from '../../utils/plugins/pluginOptionsStorage.js'
import { getPluginEditableScopes } from '../../utils/plugins/pluginStartupCheck.js'
import { calculatePluginVersion } from '../../utils/plugins/pluginVersioning.js'
import type {
  CommandPluginSource,
  PluginInstallationEntry,
  PluginMarketplaceEntry,
  PluginScope,
} from '../../utils/plugins/schemas.js'
import {
  changedCommandSourceMessage,
  commandSourceConsentKey,
  isCommandPluginSource,
  unreviewedCommandSourceMessage,
} from '../../utils/plugins/commandSource.js'
import {
  getSettingsForSource,
  removeFromOtherAppUserSettings,
  updateSettingsForSource,
} from '../../utils/settings/settings.js'
import { logForDebugging } from '../../utils/debug.js'
import { plural } from '../../utils/stringUtils.js'

/** Valid installable scopes (excludes 'managed' which can only be installed from managed-settings.json) */
export const VALID_INSTALLABLE_SCOPES = ['user', 'project', 'local'] as const

/** Installation scope type derived from VALID_INSTALLABLE_SCOPES */
export type InstallableScope = (typeof VALID_INSTALLABLE_SCOPES)[number]

/** Valid scopes for update operations (includes 'managed' since managed plugins can be updated) */
export const VALID_UPDATE_SCOPES: readonly PluginScope[] = [
  'user',
  'project',
  'local',
  'managed',
] as const

/**
 * Assert that a scope is a valid installable scope at runtime
 * @param scope The scope to validate
 * @throws Error if scope is not a valid installable scope
 */
export function assertInstallableScope(
  scope: string,
): asserts scope is InstallableScope {
  if (!VALID_INSTALLABLE_SCOPES.includes(scope as InstallableScope)) {
    throw new Error(
      `Invalid scope "${scope}". Must be one of: ${VALID_INSTALLABLE_SCOPES.join(', ')}`,
    )
  }
}

/**
 * Type guard to check if a scope is an installable scope (not 'managed').
 * Use this for type narrowing in conditional blocks.
 */
export function isInstallableScope(
  scope: PluginScope,
): scope is InstallableScope {
  return VALID_INSTALLABLE_SCOPES.includes(scope as InstallableScope)
}

/**
 * Get the project path for scopes that are project-specific.
 * Returns the original cwd for 'project' and 'local' scopes, undefined otherwise.
 */
export function getProjectPathForScope(scope: PluginScope): string | undefined {
  return scope === 'project' || scope === 'local' ? getOriginalCwd() : undefined
}

/**
 * Is this plugin enabled (value === true) in .claude/settings.json?
 *
 * Distinct from V2 installed_plugins.json scope: that file tracks where a
 * plugin was *installed from*, but the same plugin can also be enabled at
 * project scope via settings. The uninstall UI needs to check THIS, because
 * a user-scope install with a project-scope enablement means "uninstall"
 * would succeed at removing the user install while leaving the project
 * enablement active — the plugin keeps running.
 */
export function isPluginEnabledAtProjectScope(pluginId: string): boolean {
  return (
    getSettingsForSource('projectSettings')?.enabledPlugins?.[pluginId] === true
  )
}

// ============================================================================
// Result Types
// ============================================================================

/**
 * Result of a plugin operation
 */
export type PluginOperationResult = {
  success: boolean
  message: string
  pluginId?: string
  pluginName?: string
  scope?: PluginScope
  /** Plugins that declare this plugin as a dependency (warning on uninstall/disable) */
  reverseDependents?: string[]
  disableFirst?: string[]
  dependencies?: string[]
  installedVersion?: string
  availableVersion?: string
  installedScope?: PluginScope
  alreadyInGoalState?: boolean
  // The user did not accept a command, so nothing was run.
  aborted?: boolean
  // Official 2.1.332's code for a failure, reported by `--json`.
  failureCode?: string
  /** Non-fatal warnings emitted when saved options or secrets could not be deleted (2.1.346 / 2.1.347) */
  cleanupWarnings?: string[]
}

/**
 * Result of a plugin update operation
 */
export type PluginUpdateResult = {
  success: boolean
  message: string
  pluginId?: string
  newVersion?: string
  oldVersion?: string
  alreadyUpToDate?: boolean
  scope?: PluginScope
  // A command was refused or not accepted, so nothing was run; the CLI
  // prints the message as is.
  aborted?: boolean
  // Official 2.1.332's code for a failure, reported by `--json`.
  failureCode?: string
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Search all editable settings scopes for a plugin ID matching the given input.
 *
 * If `plugin` contains `@`, it's treated as a full pluginId and returned if
 * found in any scope. If `plugin` is a bare name, searches for any key
 * starting with `{plugin}@` in any scope.
 *
 * Returns the most specific scope where the plugin is mentioned (regardless
 * of enabled/disabled state) plus the resolved full pluginId.
 *
 * Precedence: local > project > user (most specific wins).
 */
function getReadOnlyPluginControl(pluginId: string): {
  enabled: boolean
  label: string
} | null {
  for (const [source, label] of [
    ['policySettings', 'organization policy'],
    ['flagSettings', 'command-line settings'],
  ] as const) {
    const value = getSettingsForSource(source)?.enabledPlugins?.[pluginId]
    if (value !== undefined) {
      return { enabled: value === true || Array.isArray(value), label }
    }
  }
  return null
}

function findPluginInSettings(plugin: string): {
  pluginId: string
  scope: InstallableScope
} | null {
  const hasMarketplace = plugin.includes('@')
  // Most specific first — first match wins
  const searchOrder: InstallableScope[] = ['local', 'project', 'user']

  for (const scope of searchOrder) {
    const enabledPlugins = getSettingsForSource(
      scopeToSettingSource(scope),
    )?.enabledPlugins
    if (!enabledPlugins) continue

    for (const key of Object.keys(enabledPlugins)) {
      if (hasMarketplace ? key === plugin : key.startsWith(`${plugin}@`)) {
        return { pluginId: key, scope }
      }
    }
  }
  return null
}

function findAmbiguousPluginIdsInSettings(plugin: string): string[] {
  if (plugin.includes('@')) return []
  const matches = new Set<string>()
  const searchOrder: InstallableScope[] = ['local', 'project', 'user']
  for (const scope of searchOrder) {
    const enabledPlugins = getSettingsForSource(
      scopeToSettingSource(scope),
    )?.enabledPlugins
    if (!enabledPlugins) continue
    for (const key of Object.keys(enabledPlugins)) {
      if (key.startsWith(`${plugin}@`)) {
        matches.add(key)
      }
    }
  }
  return [...matches]
}

/**
 * Helper function to find a plugin from loaded plugins
 */
function findPluginByIdentifier(
  plugin: string,
  plugins: LoadedPlugin[],
): LoadedPlugin | undefined {
  const { name, marketplace } = parsePluginIdentifier(plugin)

  return plugins.find(p => {
    // Check exact name match
    if (p.name === plugin || p.name === name) return true

    // If marketplace specified, check if it matches the source
    if (marketplace && p.source) {
      return p.name === name && p.source.includes(`@${marketplace}`)
    }

    return false
  })
}

/**
 * Resolve a plugin ID from V2 installed plugins data for a plugin that may
 * have been delisted from its marketplace. Returns null if the plugin is not
 * found in V2 data.
 */
function resolveDelistedPluginId(
  plugin: string,
): { pluginId: string; pluginName: string } | null {
  const { name } = parsePluginIdentifier(plugin)
  const installedData = loadInstalledPluginsV2()

  // Try exact match first, then search by name
  if (installedData.plugins[plugin]?.length) {
    return { pluginId: plugin, pluginName: name }
  }

  const matchingKey = Object.keys(installedData.plugins).find(key => {
    const { name: keyName } = parsePluginIdentifier(key)
    return keyName === name && (installedData.plugins[key]?.length ?? 0) > 0
  })

  if (matchingKey) {
    return { pluginId: matchingKey, pluginName: name }
  }

  return null
}

/**
 * Get the most relevant installation for a plugin from V2 data.
 * For project/local scoped plugins, prioritizes installations matching the current project.
 * Priority order: local (matching project) > project (matching project) > user > first available
 */
export function getPluginInstallationFromV2(pluginId: string): {
  scope: PluginScope
  projectPath?: string
} {
  const installedData = loadInstalledPluginsV2()
  const installations = installedData.plugins[pluginId]

  if (!installations || installations.length === 0) {
    return { scope: 'user' }
  }

  const currentProjectPath = getOriginalCwd()

  // Find installations by priority: local > project > user > managed
  const localInstall = installations.find(
    inst => inst.scope === 'local' && inst.projectPath === currentProjectPath,
  )
  if (localInstall) {
    return { scope: localInstall.scope, projectPath: localInstall.projectPath }
  }

  const projectInstall = installations.find(
    inst => inst.scope === 'project' && inst.projectPath === currentProjectPath,
  )
  if (projectInstall) {
    return {
      scope: projectInstall.scope,
      projectPath: projectInstall.projectPath,
    }
  }

  const userInstall = installations.find(inst => inst.scope === 'user')
  if (userInstall) {
    return { scope: userInstall.scope }
  }

  // Fall back to first installation (could be managed)
  return {
    scope: installations[0]!.scope,
    projectPath: installations[0]!.projectPath,
  }
}

// ============================================================================
// Core Operations
// ============================================================================

/**
 * Install a plugin (settings-first).
 *
 * Order of operations:
 *   1. Search materialized marketplaces for the plugin
 *   2. Write settings (THE ACTION — declares intent)
 *   3. Cache plugin + record version hint (materialization)
 *
 * Marketplace reconciliation is NOT this function's responsibility — startup
 * reconcile handles declared-but-not-materialized marketplaces. If the
 * marketplace isn't found, "not found" is the correct error.
 *
 * @param plugin Plugin identifier (name or plugin@marketplace)
 * @param scope Installation scope: user, project, or local (defaults to 'user')
 * @returns Result indicating success/failure
 */
type CommandSourceConfirmation = {
  // Shows a `command` source to the user and returns whether they accept
  // running it. Callers that cannot show it leave this out. An update passes
  // the command accepted at install, which this one replaces.
  confirmCommandSource?: (
    pluginId: string,
    source: CommandPluginSource,
    acceptedCommand?: string,
  ) => Promise<boolean>
  // Shows an `archive` entry's headersHelper and returns whether they accept
  // running it. Without it the helper is not run.
  confirmEntryHelper?: (pluginId: string, helper: EntryHelper) => Promise<boolean>
}

type EntryHelper = { command: string; archiveUrl: string }

// Official 2.1.329 xur: an archive entry's headersHelper that would run for
// this install; a non-settings entry must also be strict:false.
async function entryHelperOf(
  entry: PluginMarketplaceEntry,
  marketplaceName: string,
): Promise<EntryHelper | undefined> {
  const command = (entry as { headersHelper?: unknown }).headersHelper
  if (
    typeof entry.source !== 'object' ||
    entry.source.source !== 'archive' ||
    typeof command !== 'string' ||
    command === ''
  )
    return undefined
  const known = await loadKnownMarketplacesConfigSafe()
  if (entry.strict !== false && known[marketplaceName]?.source.source !== 'settings') return undefined
  await waitForRemoteManagedSettingsToLoad()
  if (isEntryHelperDisabledByPolicy(known[marketplaceName]?.source, marketplaceName)) return undefined
  return { command, archiveUrl: entry.source.url }
}

type DependencyError = Extract<PluginError, { type: 'dependency-unsatisfied' }>

/**
 * Official 2.1.329 `OBs`: the installation that leaves installing `pluginId`
 * at `scope` nothing to do but fetch missing dependencies. The scope's
 * settings enable it, its record there points at files that exist, and the
 * load reports no dependency of it that is anything but not installed.
 * Returns the record and those dependency errors.
 */
async function findInstallationAtScope(
  pluginId: string,
  entry: PluginMarketplaceEntry,
  scope: InstallableScope,
): Promise<{ record: PluginInstallationEntry; dependencyErrors: DependencyError[] } | undefined> {
  const enabled = getEnabledPluginIdsForScope(scopeToSettingSource(scope))
  if (!enabled.has(pluginId)) return undefined
  const projectPath = scope === 'user' ? undefined : getOriginalCwd()
  const record = loadInstalledPluginsFromDisk().plugins[pluginId]?.find(
    inst => inst.scope === scope && inst.projectPath === projectPath,
  )
  if (!record || !getFsImplementation().existsSync(record.installPath)) return undefined
  if (!(await readManifest(record.installPath, entry))) return undefined
  const dependencyErrors = (await loadAllPluginsCacheOnly()).errors.filter(
    (error): error is DependencyError =>
      error.type === 'dependency-unsatisfied' && error.source === pluginId,
  )
  return dependencyErrors.every(error => error.reason === 'not-found')
    ? { record, dependencyErrors }
    : undefined
}

/** Official 2.1.329 `xPt`: install the missing dependencies, and say what was installed and what is still missing. */
async function installMissingDependenciesNote(errors: readonly DependencyError[]): Promise<string> {
  if (errors.length === 0) return ''
  const missing = errors.map(error => error.dependency)
  const installed = await installMissingDependencies(errors)
  const unresolved = missing.filter(dep => !installed.includes(dep))
  const known = unresolved.length > 0 ? await loadKnownMarketplacesConfigSafe() : {}
  const marketplaceMissing = unresolved.filter(dep => {
    const marketplace = parsePluginIdentifier(dep).marketplace
    return marketplace === undefined || !known[marketplace]
  })
  return `${formatDependencyCountSuffix(installed)}${formatUnresolvedDependencySuffix(unresolved, marketplaceMissing)}`
}

async function readManifest(
  pluginPath: string,
  entry: PluginMarketplaceEntry,
): Promise<PluginManifest | undefined> {
  try {
    return await loadPluginManifest(
      join(pluginPath, '.claude-plugin', 'plugin.json'),
      entry.name,
      typeof entry.source === 'string' ? entry.source : 'marketplace',
    )
  } catch {
    return undefined
  }
}

/** Official 2.1.329's suffix for an already-installed plugin read in place from its marketplace folder. */
function inPlaceNote(
  pluginId: string,
  scope: InstallableScope,
  installedVersion: string | undefined,
  folder: string | undefined,
  folderVersion: string | undefined,
): string {
  if (folder === undefined) return ''
  const update = pluginCliCommand('update', pluginId)
  const command = update && (scope === 'user' ? update : `${update} --scope ${scope}`)
  const rerecord =
    command && folderVersion !== undefined && installedVersion !== undefined && folderVersion !== installedVersion
      ? `; \`${command}\` re-records its version, ${installedVersion} to ${folderVersion}`
      : ''
  return ` \u2014 it loads in place from ${folder}, so edits there take effect at the next session start or /reload-plugins${rerecord}`
}

async function findMarketplacePlugin(plugin: string): Promise<
  | { entry: PluginMarketplaceEntry; marketplace: string; installLocation?: string }
  | undefined
> {
  plugin = resolvePluginRedirectId(plugin)
  const { name: pluginName, marketplace: marketplaceName } =
    parsePluginIdentifier(plugin)
  let foundPlugin: PluginMarketplaceEntry | undefined
  let foundMarketplace: string | undefined
  let marketplaceInstallLocation: string | undefined

  if (marketplaceName) {
    // As official 2.1.329 G_n/z_n: a full id reads the registry first, so a corrupted one fails the install.
    await loadKnownMarketplacesConfig()
    const pluginInfo = await getPluginById(plugin)
    if (pluginInfo) {
      foundPlugin = pluginInfo.entry
      foundMarketplace = marketplaceName
      marketplaceInstallLocation = pluginInfo.marketplaceInstallLocation
    }
  } else {
    const marketplaces = await loadKnownMarketplacesConfig()
    for (const [mktName, mktConfig] of Object.entries(marketplaces)) {
      try {
        const marketplace = await getMarketplace(mktName)
        const pluginEntry = marketplace.plugins.find(p => p.name === pluginName)
        if (pluginEntry) {
          const candidateId = `${pluginEntry.name}@${mktName}`
          const redirectedId = resolvePluginRedirectId(candidateId)
          if (redirectedId !== candidateId) {
            return findMarketplacePlugin(redirectedId)
          }
          foundPlugin = pluginEntry
          foundMarketplace = mktName
          marketplaceInstallLocation = mktConfig.installLocation
          break
        }
      } catch (error) {
        logError(toError(error))
        continue
      }
    }
  }

  return foundPlugin && foundMarketplace
    ? { entry: foundPlugin, marketplace: foundMarketplace, installLocation: marketplaceInstallLocation }
    : undefined
}

/**
 * Official 2.1.329 z_n: the headersHelper an explicit install of `plugin`
 * would run, so the CLI can show it before installing. None when the plugin
 * is already installed at `scope`.
 */
export async function findEntryHelperForInstall(
  plugin: string,
  scope: InstallableScope,
): Promise<(EntryHelper & { pluginId: string }) | undefined> {
  const found = await findMarketplacePlugin(plugin)
  if (!found) return undefined
  const pluginId = `${found.entry.name}@${found.marketplace}`
  const helper = await entryHelperOf(found.entry, found.marketplace)
  if (!helper || (await findInstallationAtScope(pluginId, found.entry, scope))) return undefined
  return { ...helper, pluginId }
}

export async function findCommandSourceForInstall(
  plugin: string,
  scope: InstallableScope,
): Promise<{ pluginId: string; source: CommandPluginSource } | undefined> {
  if (isMarketplaceCommandLockdown()) return undefined
  const found = await findMarketplacePlugin(plugin)
  if (!found || !isCommandPluginSource(found.entry.source)) return undefined
  const pluginId = `${found.entry.name}@${found.marketplace}`
  if (await findInstallationAtScope(pluginId, found.entry, scope)) return undefined
  return { pluginId, source: found.entry.source }
}

export async function installPluginOp(
  plugin: string,
  scope: InstallableScope = 'user',
  {
    confirmCommandSource,
    commandSourceApproved,
    entryHelper,
  }: CommandSourceConfirmation & {
    commandSourceApproved?: boolean
    entryHelper?: EntryHelper
  } = {},
): Promise<PluginOperationResult> {
  assertInstallableScope(scope)

  plugin = resolvePluginRedirectId(plugin)
  const { name: pluginName, marketplace: marketplaceName } =
    parsePluginIdentifier(plugin)

  const found = await findMarketplacePlugin(plugin)
  const foundPlugin = found?.entry
  const foundMarketplace = found?.marketplace
  const marketplaceInstallLocation = found?.installLocation

  if (!foundPlugin || !foundMarketplace) {
    const location = marketplaceName
      ? `marketplace "${marketplaceName}"`
      : 'any configured marketplace'
    // As official 2.1.329: a named marketplace's copy may predate the plugin.
    const update = marketplaceName && pluginCliCommand('marketplace update', marketplaceName)
    const stale = marketplaceName
      ? `. Your local copy may be out of date${update ? ` \u2014 try \`${update}\`` : ' \u2014 update it from /plugin > Marketplaces'}.`
      : ''
    return {
      success: false,
      message: `Plugin "${pluginName}" not found in ${location}${stale}`,
      failureCode: 'not_found',
    }
  }

  const entry = foundPlugin
  const pluginId = `${entry.name}@${foundMarketplace}`

  // As official 2.1.329: a plugin already in place at this scope is left as
  // it is, apart from an auto-installed one becoming a manual install.
  const current = await findInstallationAtScope(pluginId, entry, scope)
  if (current) {
    const projectPath = scope === 'user' ? undefined : getOriginalCwd()
    const madeManual = markPluginInstallationManual(pluginId, scope, projectPath)
    const dependencies = await installMissingDependenciesNote(current.dependencyErrors)
    const installedVersion = current.record.version || 'unknown'
    const folder = await getPluginReadFromFolder(pluginId)
    const folderVersion =
      folder !== undefined ? (await readManifest(folder, entry))?.version : undefined
    const availableVersion =
      folder !== undefined && !isCommandPluginSource(entry.source) ? folderVersion : undefined
    return {
      success: true,
      message: `Plugin "${pluginId}" is already installed (scope: ${scope})${madeManual ? ' \u2014 marked as manually installed' : ''}${inPlaceNote(pluginId, scope, current.record.version, folder, folderVersion)}${dependencies}`,
      pluginId,
      pluginName: entry.name,
      scope,
      installedVersion,
      ...(availableVersion !== undefined ? { availableVersion } : {}),
    }
  }

  let commandSourceReviewed = commandSourceApproved === true
  // Under the lockdown the command is not offered; the install refuses it.
  if (
    !commandSourceReviewed &&
    isCommandPluginSource(entry.source) &&
    confirmCommandSource &&
    !isMarketplaceCommandLockdown()
  ) {
    commandSourceReviewed = await confirmCommandSource(pluginId, entry.source)
    if (!commandSourceReviewed) {
      return {
        success: false,
        aborted: true,
        message: unreviewedCommandSourceMessage(pluginId, entry.source),
        failureCode: 'command_source_refused',
      }
    }
  }

  const result = await installResolvedPlugin({
    pluginId,
    entry,
    scope,
    marketplaceInstallLocation,
    commandSourceReviewed,
    entryHelper,
  })

  if (!result.ok) {
    // @ts-ignore - recovered code
    switch (result.reason) {
      case 'local-source-no-location':
        return {
          success: false,
          // @ts-ignore - recovered code
          message: `Cannot install local plugin "${result.pluginName}" without marketplace install location`,
          failureCode: 'local_source_no_location',
        }
      case 'settings-write-failed':
        return {
          success: false,
          // @ts-ignore - recovered code
          message: `Failed to update settings: ${result.message}`,
          failureCode: 'settings_write_failed',
        }
      case 'resolution-failed':
        return {
          success: false,
          // @ts-ignore - recovered code
          message: formatResolutionError(result.resolution),
          failureCode: 'resolution_failed',
        }
      case 'blocked-by-policy':
        return {
          success: false,
          // @ts-ignore - recovered code
          message: `Plugin "${result.pluginName}" is blocked by your organization's policy and cannot be installed`,
          failureCode: 'blocked_by_policy',
        }
      case 'dependency-blocked-by-policy':
        return {
          success: false,
          // @ts-ignore - recovered code
          message: `Plugin "${result.pluginName}" depends on "${result.blockedDependency}", which is blocked by your organization's policy`,
          failureCode: 'dependency_blocked_by_policy',
        }
    }
  }

  return {
    success: true,
    // @ts-ignore - recovered code
    message: `Successfully installed plugin: ${pluginId} (scope: ${scope})${result.depNote}`,
    pluginId,
    pluginName: entry.name,
    scope,
  }
}

/**
 * Uninstall a plugin
 *
 * @param plugin Plugin name or plugin@marketplace identifier
 * @param scope Uninstall from scope: user, project, or local (defaults to 'user')
 * @returns Result indicating success/failure
 */
export async function uninstallPluginOp(
  plugin: string,
  scope: InstallableScope = 'user',
  deleteDataDir = true,
): Promise<PluginOperationResult> {
  // Validate scope at runtime for early error detection
  assertInstallableScope(scope)

  const { enabled, disabled } = await loadAllPlugins()
  const allPlugins = [...enabled, ...disabled]

  // Find the plugin. A built-in has no install record to remove.
  const foundPlugin = findPluginByIdentifier(plugin, allPlugins.filter(p => !p.isBuiltin))

  const settingSource = scopeToSettingSource(scope)
  const settings = getSettingsForSource(settingSource)

  let pluginId: string
  let pluginName: string

  if (foundPlugin) {
    // Find the matching settings key for this plugin (may differ from `plugin`
    // if user gave short name but settings has plugin@marketplace)
    pluginId =
      Object.keys(settings?.enabledPlugins ?? {}).find(
        k =>
          k === plugin ||
          k === foundPlugin.name ||
          k.startsWith(`${foundPlugin.name}@`),
      ) ?? (plugin.includes('@') ? plugin : foundPlugin.name)
    pluginName = foundPlugin.name
  } else {
    // Plugin not found via marketplace lookup — it may have been delisted.
    // Fall back to installed_plugins.json (V2) which tracks installations
    // independently of marketplace state.
    const resolved = resolveDelistedPluginId(plugin)
    if (!resolved) {
      return {
        success: false,
        message: `Plugin "${plugin}" not found in installed plugins`,
        failureCode: 'not_installed',
      }
    }
    pluginId = resolved.pluginId
    pluginName = resolved.pluginName
  }

  // Check if the plugin is installed in this scope (in V2 file)
  const projectPath = getProjectPathForScope(scope)
  const installedData = loadInstalledPluginsV2()
  const installations = installedData.plugins[pluginId]
  const scopeInstallation = installations?.find(
    i => i.scope === scope && i.projectPath === projectPath,
  )

  if (!scopeInstallation) {
    // Try to find where the plugin is actually installed to provide a helpful error
    const { scope: actualScope } = getPluginInstallationFromV2(pluginId)
    if (actualScope !== scope && installations && installations.length > 0) {
      // Project scope is special: .claude/settings.json is shared with the team.
      // Point users at the local-override escape hatch instead of --scope project.
      if (actualScope === 'project') {
        return {
          success: false,
          message: `Plugin "${plugin}" is enabled at project scope (.claude/settings.json, shared with your team). To disable just for you: claude plugin disable ${plugin} --scope local`,
          failureCode: 'enabled_at_project_scope',
          installedScope: 'project',
        }
      }
      return {
        success: false,
        message: `Plugin "${plugin}" is installed in ${actualScope} scope, not ${scope}. Use --scope ${actualScope} to uninstall.`,
        failureCode: 'not_installed_at_scope',
        installedScope: actualScope,
      }
    }
    return {
      success: false,
      message: `Plugin "${plugin}" is not installed in ${scope} scope. Use --scope to specify the correct scope.`,
      failureCode: 'not_installed_at_scope',
    }
  }

  const installPath = scopeInstallation.installPath

  // Remove the plugin from the appropriate settings file (delete key entirely)
  // Use undefined to signal deletion via mergeWith in updateSettingsForSource
  const { error } = updateSettingsForSource(settingSource, {
    enabledPlugins: { [pluginId]: undefined },
  })
  if (error) {
    return {
      success: false,
      message: `Failed to uninstall plugin: ${error.message}`,
      failureCode: 'settings_write_failed',
    }
  }

  clearAllCaches()

  // Remove from installed_plugins_v2.json for this scope
  removePluginInstallation(pluginId, scope, projectPath)

  const updatedData = loadInstalledPluginsV2()
  const remainingInstallations = updatedData.plugins[pluginId]
  const isLastScope =
    !remainingInstallations || remainingInstallations.length === 0
  if (isLastScope && installPath) {
    await markPluginVersionOrphaned(installPath)
  }
  // Separate from the `&& installPath` guard above — deletePluginOptions only
  // needs pluginId, not installPath. Last scope removed → wipe stored options
  // and secrets. Before this, uninstalling left orphaned entries in
  // settings.pluginConfigs (including the legacy ungated mcpServers sub-key
  // from the MCPB Configure flow) and keychain pluginSecrets forever. No
  // feature gate: deletePluginOptions no-ops when nothing is stored, and
  // pluginConfigs.mcpServers is written ungated so its cleanup must run
  // ungated too.
  const cleanupWarnings: string[] = []
  if (isLastScope) {
    // Enabled state is kept per app (CLI, web, desktop): a key left in any of
    // them would install the plugin again on that app's next start.
    if (scope !== 'user') {
      updateSettingsForSource('userSettings', existing =>
        existing.enabledPlugins && Object.hasOwn(existing.enabledPlugins, pluginId)
          ? { enabledPlugins: { [pluginId]: undefined } }
          : null,
      )
    }
    removeFromOtherAppUserSettings({ enabledPlugins: key => key === pluginId })
    const cleanup = deletePluginOptions(pluginId)
    if (cleanup?.warning) {
      cleanupWarnings.push(cleanup.warning)
    }
    if (deleteDataDir) {
      await deletePluginDataDir(pluginId, getPluginIdsForDataCleanup())
    }
  }

  // Warn (don't block) if other enabled plugins depend on this one.
  // Blocking creates tombstones — can't tear down a graph with a delisted
  // plugin. Load-time verifyAndDemote catches the fallout.
  const reverseDependents = findReverseDependents(pluginId, allPlugins)
  const depWarn = formatReverseDependentsSuffix(reverseDependents)
  const cleanupWarnSuffix =
    cleanupWarnings.length > 0 ? `\n${cleanupWarnings.join('\n')}` : ''

  return {
    success: true,
    message: `Successfully uninstalled plugin: ${pluginName} (scope: ${scope})${depWarn}${cleanupWarnSuffix}`,
    pluginId,
    pluginName,
    scope,
    reverseDependents:
      reverseDependents.length > 0 ? reverseDependents : undefined,
    ...(cleanupWarnings.length > 0 ? { cleanupWarnings } : {}),
  }
}

/**
 * Auto-installed dependencies at `scope` that no manually installed plugin
 * there still needs.
 */
export async function findPrunablePlugins(scope: InstallableScope) {
  const { enabled, disabled } = await loadAllPlugins()
  return findOrphanedAutoDependencies(
    loadInstalledPluginsFromDisk().plugins,
    [...enabled, ...disabled],
    scope,
    getProjectPathForScope(scope),
  )
}

/**
 * Remove the auto-installed dependencies `findPrunablePlugins` reports.
 * Returns the text to show. Without `yes` it asks through `confirm`, and
 * only describes what it would remove when there is no terminal to ask on.
 */
export async function prunePluginsOp(
  scope: InstallableScope = 'user',
  {
    dryRun = false,
    yes = false,
    deleteDataDir = true,
    confirm,
  }: {
    dryRun?: boolean
    yes?: boolean
    deleteDataDir?: boolean
    confirm?: (listing: string) => Promise<boolean>
  } = {},
): Promise<string> {
  const { orphans, unloadable, autoCount } = await findPrunablePlugins(scope)
  if (unloadable.length > 0) {
    return `Skipped \u2014 cannot determine orphans: ${unloadable.join(', ')} failed to load. Fix or uninstall, then retry.`
  }
  if (orphans.length === 0) {
    return autoCount === 0
      ? `Nothing to prune (no auto-installed plugins at ${scope} scope).`
      : `Nothing to prune (${autoCount} auto-installed ${plural(autoCount, 'plugin')} at ${scope} scope, all still needed).`
  }
  const installed = loadInstalledPluginsFromDisk().plugins
  const projectPath = getProjectPathForScope(scope)
  const listing = `${orphans.length} auto-installed ${plural(orphans.length, 'plugin')} no longer needed at ${scope} scope:\n${orphans
    .map(id => {
      const version = installed[id]?.find(
        i => i.scope === scope && i.projectPath === projectPath,
      )?.version
      return `  ${id}${version ? ` (${version})` : ''}`
    })
    .join('\n')}`
  if (dryRun) return `${listing}\n(dry run \u2014 nothing removed)`
  if (!yes) {
    if (!confirm || !process.stdin.isTTY || !process.stdout.isTTY) {
      return `${listing}\nNot a TTY \u2014 run \`claude plugin prune${scope === 'user' ? '' : ` --scope ${scope}`} -y\` to remove.`
    }
    if (!(await confirm(listing))) return 'Aborted.'
  }
  const removed: string[] = []
  const pruneWarnings: string[] = []
  for (const id of orphans) {
    const result = await uninstallPluginOp(id, scope, deleteDataDir)
    if (result.success) {
      removed.push(id)
      if (result.cleanupWarnings?.length) {
        pruneWarnings.push(...result.cleanupWarnings)
      }
    } else logForDebugging(`plugin prune: ${id} was kept: ${result.message}`)
  }
  const summary = `Removed ${removed.length} auto-installed ${plural(removed.length, 'plugin')}: ${removed.map(id => parsePluginIdentifier(id).name).join(', ')}`
  return pruneWarnings.length > 0
    ? `${summary}\n${pruneWarnings.join('\n')}`
    : summary
}

/**
 * Set plugin enabled/disabled status (settings-first).
 *
 * Resolves the plugin ID and scope from settings — does NOT pre-gate on
 * installed_plugins.json. Settings declares intent; if the plugin isn't
 * cached yet, the next load will cache it.
 *
 * @param plugin Plugin name or plugin@marketplace identifier
 * @param enabled true to enable, false to disable
 * @param scope Optional scope. If not provided, auto-detects the most specific
 *   scope where the plugin is mentioned in settings.
 * @returns Result indicating success/failure
 */
export async function setPluginEnabledOp(
  plugin: string,
  enabled: boolean,
  scope?: InstallableScope,
  options?: { bypassDependentsBlock?: boolean },
): Promise<PluginOperationResult> {
  const operation = enabled ? 'enable' : 'disable'

  // Built-in plugins are persisted at user scope because they have no install
  // record. A higher-precedence source still wins, so don't report a user write
  // as successful when it cannot change the effective state.
  if (isBuiltinPluginId(plugin)) {
    // A legacy id (agents-md@builtin) names its cc-plugin-* successor; the
    // write lands on the canonical key and drops that plugin's legacy keys.
    const pluginId = canonicalBuiltinPluginId(plugin)
    if (!pluginId) {
      return {
        success: false,
        message: `Plugin "${plugin}" is not a built-in plugin. To see them, run \`claude plugin list\`, or /plugin in a session.`,
        failureCode: 'not_found',
      }
    }
    const { name: pluginName } = parsePluginIdentifier(pluginId)
    for (const [source, label] of [
      ['policySettings', 'organization policy'],
      ['flagSettings', 'command-line settings'],
    ] as const) {
      if (builtinPluginSetting(getSettingsForSource(source)?.enabledPlugins, pluginName) !== undefined) {
        return {
          success: false,
          message: `Built-in plugin "${pluginId}" is controlled by ${label} and cannot be ${operation}d in user settings`,
          failureCode:
            source === 'policySettings'
              ? 'controlled_by_policy'
              : 'controlled_by_flags',
        }
      }
    }
    const editableOverride = [
      ['localSettings', 'local project settings'],
      ['projectSettings', 'project settings'],
    ] as const
    const override = editableOverride.find(
      ([source]) =>
        builtinPluginSetting(getSettingsForSource(source)?.enabledPlugins, pluginName) !== undefined,
    )
    if (override) {
      return {
        success: false,
        message: `Built-in plugin "${pluginId}" is controlled by ${override[1]}; change that setting instead of user settings`,
        failureCode: 'controlled_by_override',
      }
    }
    const { error } = updateSettingsForSource('userSettings', {
      enabledPlugins: {
        [pluginId]: enabled,
        ...Object.fromEntries(legacyBuiltinPluginIds(pluginName).map(id => [id, undefined])),
      },
    })
    if (error) {
      return {
        success: false,
        message: `Failed to ${operation} built-in plugin: ${error.message}`,
        failureCode: 'settings_write_failed',
      }
    }
    clearAllCaches()
    return {
      success: true,
      message: `Successfully ${operation}d plugin: ${pluginName}`,
      pluginId,
      pluginName,
      scope: 'user',
    }
  }

  if (scope) {
    assertInstallableScope(scope)
  }

  // ── Resolve pluginId and scope from settings ──
  // Search across editable scopes for any mention (enabled or disabled) of
  // this plugin. Does NOT pre-gate on installed_plugins.json.
  let pluginId: string
  let resolvedScope: InstallableScope

  let inlinePlugin: LoadedPlugin | undefined
  if (getInlinePlugins().length > 0 || getInlinePluginUrls().length > 0) {
    const loaded = await loadAllPluginsCacheOnly()
    inlinePlugin = [...loaded.enabled, ...loaded.disabled].find(
      candidate => candidate.source.endsWith('@inline') &&
        (candidate.source === plugin || candidate.name === plugin),
    )
  }
  // A skills-directory plugin is named by its full id, like an installed one.
  if (!inlinePlugin && plugin.endsWith('@skills-dir')) {
    const loaded = await loadAllPluginsCacheOnly()
    inlinePlugin = [...loaded.enabled, ...loaded.disabled].find(candidate => candidate.source === plugin)
  }
  if (!inlinePlugin && !plugin.includes('@')) {
    const matchingIds = findAmbiguousPluginIdsInSettings(plugin)
    if (matchingIds.length > 1) {
      return {
        success: false,
        message: `Plugin "${plugin}" matches multiple marketplaces (${matchingIds.join(', ')}). Specify plugin@marketplace.`,
        failureCode: 'ambiguous_marketplace',
      }
    }
  }
  const found = findPluginInSettings(inlinePlugin?.source ?? plugin)

  if (scope) {
    // Explicit scope: use it. Resolve pluginId from settings if possible,
    // otherwise require a full plugin@marketplace identifier.
    resolvedScope = scope
    if (found) {
      pluginId = found.pluginId
    } else if (inlinePlugin) {
      pluginId = inlinePlugin.source
    } else if (plugin.includes('@')) {
      pluginId = plugin
    } else {
      return {
        success: false,
        message: `Plugin "${plugin}" not found in settings. Use plugin@marketplace format.`,
        failureCode: 'not_found',
      }
    }
  } else if (found) {
    // Auto-detect scope: use the most specific scope where the plugin is
    // mentioned in settings.
    pluginId = found.pluginId
    resolvedScope = found.scope
  } else if (inlinePlugin) {
    pluginId = inlinePlugin.source
    resolvedScope = 'user'
  } else if (plugin.includes('@')) {
    // Not in any settings scope, but full pluginId given — default to user
    // scope (matches install default). This allows enabling a plugin that
    // was cached but never declared.
    pluginId = plugin
    resolvedScope = 'user'
  } else {
    return {
      success: false,
      message: `Plugin "${plugin}" not found in any editable settings scope. Use plugin@marketplace format.`,
      failureCode: 'not_found',
    }
  }

  // ── Read-only source guard ──
  // Policy and --settings/SDK flag values outrank editable scopes. A write to
  // user/project/local settings cannot change the effective state while one is
  // present, so report the controlling source instead of a false success.
  const readOnlyControl = getReadOnlyPluginControl(pluginId)
  if (readOnlyControl) {
    return {
      success: false,
      message: `Plugin "${pluginId}" is controlled by ${readOnlyControl.label} and cannot be ${operation}d in editable settings`,
      failureCode:
        readOnlyControl.label === 'organization policy'
          ? 'controlled_by_policy'
          : 'controlled_by_flags',
    }
  }

  const settingSource = scopeToSettingSource(resolvedScope)
  const scopeSettingsValue =
    getSettingsForSource(settingSource)?.enabledPlugins?.[pluginId]

  // ── Cross-scope hint: explicit scope given but plugin is elsewhere ──
  // If the plugin is absent from the requested scope but present at a
  // different scope, guide the user to the right --scope — UNLESS they're
  // writing to a higher-precedence scope to override a lower one
  // (e.g. `disable --scope local` to override a project-enabled plugin
  // without touching the shared .claude/settings.json).
  const SCOPE_PRECEDENCE: Record<InstallableScope, number> = {
    user: 0,
    project: 1,
    local: 2,
  }
  const isOverride =
    scope && found && SCOPE_PRECEDENCE[scope] > SCOPE_PRECEDENCE[found.scope]
  if (
    scope &&
    scopeSettingsValue === undefined &&
    found &&
    found.scope !== scope &&
    !isOverride
  ) {
    return {
      success: false,
      message: `Plugin "${plugin}" is installed at ${found.scope} scope, not ${scope}. Use --scope ${found.scope} or omit --scope to auto-detect.`,
      failureCode: 'not_installed_at_scope',
      installedScope: found.scope,
    }
  }

  // ── Check current state (for idempotency messaging) ──
  // When explicit scope given: check that scope's settings value directly
  // (merged state can be wrong if plugin is enabled elsewhere but disabled here).
  // When auto-detected: use merged effective state.
  // When overriding a lower scope: check merged state — scopeSettingsValue is
  // undefined (plugin not in this scope yet), which would read as "already
  // disabled", but the whole point of the override is to write an explicit
  // `false` that masks the lower scope's `true`.
  const isCurrentlyEnabled =
    scope && !isOverride
      ? (scopeSettingsValue === undefined && inlinePlugin
          ? inlinePlugin.enabled
          : scopeSettingsValue === true || Array.isArray(scopeSettingsValue))
      : (inlinePlugin?.enabled ?? getPluginEditableScopes().has(pluginId))
  if (enabled === isCurrentlyEnabled) {
    return {
      success: false,
      message: `Plugin "${plugin}" is already ${enabled ? 'enabled' : 'disabled'}${scope ? ` at ${scope} scope` : ''}`,
      failureCode: 'already_in_goal_state',
      alreadyInGoalState: true,
    }
  }

  const { name: pluginName } = parsePluginIdentifier(pluginId)
  const loaded = await loadAllPlugins()
  const allPlugins = [...loaded.enabled, ...loaded.disabled]

  // On disable: reverse dependents come from the PRE-disable snapshot, before
  // we write settings and clear the memoized plugin cache. A plugin that
  // enabled plugins still need is not disabled on its own.
  let reverseDependents: string[] | undefined
  const alsoEnabled: string[] = []
  if (!enabled) {
    const rdeps = findReverseDependents(pluginId, allPlugins)
    if (rdeps.length > 0 && !options?.bypassDependentsBlock) {
      const disableFirst = findTransitiveReverseDependents(pluginId, allPlugins)
      const commands = [...disableFirst, pluginId].map(id =>
        pluginCliCommand('disable', id),
      )
      return {
        success: false,
        message: `${pluginName} is still required by ${rdeps.join(', ')}. Disable ${plural(rdeps.length, 'that plugin', 'those plugins')} first${
          commands.every(command => command !== null)
            ? `, or disable everything together: ${commands.join(' && ')}`
            : ', or disable them together in /plugin.'
        }`,
        reverseDependents: rdeps,
        disableFirst,
        failureCode: 'required_by_dependents',
      }
    }
    if (rdeps.length > 0) reverseDependents = rdeps
  } else {
    // On enable: the plugin does not load without its dependencies, so the
    // installed ones are enabled with it.
    const { closure, missing } = resolveEnableClosure(pluginId, allPlugins)
    if (missing.length > 0) {
      const commands = missing.map(id => pluginCliCommand('install', id))
      return {
        success: false,
        message: `${pluginName} depends on ${missing.join(', ')}, which ${plural(missing.length, 'is', 'are')} not installed. Install ${plural(missing.length, 'it', 'them')} first${
          commands.every(command => command !== null)
            ? `: ${commands.join(' && ')}`
            : ' from /plugin.'
        }`,
        failureCode: 'dependency_missing',
        dependencies: missing,
      }
    }
    const disabledInHigherScope = closure.flatMap(dep => {
      for (const candidateScope of ['local', 'project', 'user'] as const) {
        const val = getSettingsForSource(scopeToSettingSource(candidateScope))
          ?.enabledPlugins?.[dep]
        if (val !== undefined) {
          if (
            val === false &&
            SCOPE_PRECEDENCE[candidateScope] > SCOPE_PRECEDENCE[resolvedScope]
          ) {
            return [{ dep, scope: candidateScope }]
          }
          break
        }
      }
      return []
    })
    if (disabledInHigherScope.length > 0) {
      const blockingScope = disabledInHigherScope[0]!.scope
      const blockedDeps = disabledInHigherScope
        .filter(d => d.scope === blockingScope)
        .map(d => d.dep)
      return {
        success: false,
        message: `${pluginName} depends on ${blockedDeps.join(', ')} (${blockingScope} scope), which is disabled there. Enable it at that scope, or use --scope ${blockingScope} to write where the override lives.`,
        failureCode: 'dependency_disabled',
        dependencies: blockedDeps,
      }
    }
    const enabledAtScope = getEnabledPluginIdsForScope(settingSource)
    alsoEnabled.push(
      ...closure.filter(
        id => !id.endsWith('@inline') && !enabledAtScope.has(id),
      ),
    )
  }

  // ── ACTION: write settings ──
  // Only the keys this operation changes: the write merges them onto the file
  // as it is on disk, keeping what other processes changed since this one
  // read it.
  const { error } = updateSettingsForSource(settingSource, {
    enabledPlugins: {
      [pluginId]: enabled,
      ...Object.fromEntries(alsoEnabled.map(id => [id, true])),
    },
  })
  if (error) {
    return {
      success: false,
      message: `Failed to ${operation} plugin: ${error.message}`,
      failureCode: 'settings_write_failed',
    }
  }

  clearAllCaches()

  const depWarn = formatReverseDependentsSuffix(reverseDependents)
  const alsoNote =
    alsoEnabled.length > 0
      ? ` (also enabled ${alsoEnabled.length} ${plural(alsoEnabled.length, 'dependency', 'dependencies')}: ${alsoEnabled.map(id => parsePluginIdentifier(id).name).join(', ')})`
      : ''
  return {
    success: true,
    message: `Successfully ${operation}d plugin: ${pluginName}${pluginId.endsWith('@skills-dir') ? '' : ` (scope: ${resolvedScope})`}${depWarn}${alsoNote}`,
    pluginId,
    pluginName,
    scope: resolvedScope,
    reverseDependents,
  }
}

/**
 * Enable a plugin
 *
 * @param plugin Plugin name or plugin@marketplace identifier
 * @param scope Optional scope. If not provided, finds the most specific scope for the current project.
 * @returns Result indicating success/failure
 */
export async function enablePluginOp(
  plugin: string,
  scope?: InstallableScope,
): Promise<PluginOperationResult> {
  return setPluginEnabledOp(plugin, true, scope)
}

/**
 * Disable a plugin
 *
 * @param plugin Plugin name or plugin@marketplace identifier
 * @param scope Optional scope. If not provided, finds the most specific scope for the current project.
 * @returns Result indicating success/failure
 */
export async function disablePluginOp(
  plugin: string,
  scope?: InstallableScope,
): Promise<PluginOperationResult> {
  return setPluginEnabledOp(plugin, false, scope)
}

/**
 * Disable all enabled plugins
 *
 * @returns Result indicating success/failure with count of disabled plugins
 */
export async function disableAllPluginsOp(): Promise<PluginOperationResult> {
  const enabledPlugins = getPluginEditableScopes()

  if (enabledPlugins.size === 0) {
    return { success: true, message: 'No enabled plugins to disable' }
  }

  const disabled: string[] = []
  const errors: string[] = []

  for (const [pluginId] of enabledPlugins) {
    const result = await setPluginEnabledOp(pluginId, false, undefined, {
      bypassDependentsBlock: true,
    })
    if (result.success) {
      disabled.push(pluginId)
    } else {
      errors.push(`${pluginId}: ${result.message}`)
    }
  }

  if (errors.length > 0) {
    return {
      success: false,
      message: `Disabled ${disabled.length} ${plural(disabled.length, 'plugin')}, ${errors.length} failed:\n${errors.join('\n')}`,
    }
  }

  return {
    success: true,
    message: `Disabled ${disabled.length} ${plural(disabled.length, 'plugin')}`,
  }
}

/**
 * Update a plugin to the latest version.
 *
 * This function performs a NON-INPLACE update:
 * 1. Gets the plugin info from the marketplace
 * 2. For remote plugins: downloads to temp dir and calculates version
 * 3. For local plugins: calculates version from marketplace source
 * 4. If version differs from currently installed, copies to new versioned cache directory
 * 5. Updates installation in V2 file (memory stays unchanged until restart)
 * 6. Cleans up old version if no longer referenced by any installation
 *
 * @param plugin Plugin name or plugin@marketplace identifier
 * @param scope Scope to update. Unlike install/uninstall/enable/disable, managed scope IS allowed.
 * @returns Result indicating success/failure with version info
 */
export async function updatePluginOp(
  plugin: string,
  scope: PluginScope | undefined,
  // Without a confirmation, only the command recorded at install is re-run.
  { confirmCommandSource, confirmEntryHelper }: CommandSourceConfirmation = {},
): Promise<PluginUpdateResult> {
  // A bare name resolves to the installed plugin@marketplace it names
  const identifier = parsePluginIdentifier(plugin).marketplace
    ? plugin
    : (resolveDelistedPluginId(plugin)?.pluginId ?? plugin)
  // Parse the plugin identifier to get the full plugin ID
  const { name: pluginName, marketplace: marketplaceName } =
    parsePluginIdentifier(identifier)
  const pluginId = marketplaceName
    ? `${pluginName}@${marketplaceName}`
    : identifier

  // Get plugin info from marketplace
  const pluginInfo = await getPluginById(identifier)
  if (!pluginInfo) {
    return {
      success: false,
      message: `Plugin "${pluginName}" not found`,
      pluginId,
      scope,
      failureCode: 'not_found',
    }
  }

  const { entry, marketplaceInstallLocation } = pluginInfo

  // Get installations from disk
  const diskData = loadInstalledPluginsFromDisk()
  const installations = diskData.plugins[pluginId]

  if (!installations || installations.length === 0) {
    return {
      success: false,
      message: `Plugin "${pluginName}" is not installed`,
      pluginId,
      scope,
      failureCode: 'not_installed',
    }
  }

  if (scope === undefined) {
    const relevant = installations.filter(isInstallationRelevantToCurrentProject)
    const pool = relevant.length > 0 ? relevant : installations
    scope =
      (['local', 'project', 'user'] as const).find(s =>
        pool.some(inst => inst.scope === s),
      ) ?? 'managed'
  }

  // Determine projectPath based on scope
  const projectPath = getProjectPathForScope(scope)

  // Find the installation for this scope
  const installation = installations.find(
    inst => inst.scope === scope && inst.projectPath === projectPath,
  )
  if (!installation) {
    const scopeDesc = projectPath ? `${scope} (${projectPath})` : scope
    return {
      success: false,
      message: `Plugin "${pluginName}" is not installed at scope ${scopeDesc}`,
      pluginId,
      scope,
      failureCode: 'not_installed_at_scope',
    }
  }

  // Official 2.1.332: under the lockdown a command-sourced plugin is not updated.
  if (isCommandPluginSource(entry.source) && isMarketplaceCommandLockdown()) {
    return {
      success: false,
      message: COMMAND_SOURCES_DISABLED_MESSAGE,
      aborted: true,
      pluginId,
      scope,
      failureCode: 'command_source_inactive',
    }
  }

  let commandSourceConsent = installation.sourceCommand
  if (
    isCommandPluginSource(entry.source) &&
    commandSourceConsentKey(entry.source) !== commandSourceConsent &&
    confirmCommandSource
  ) {
    if (!(await confirmCommandSource(pluginId, entry.source, installation.sourceCommand))) {
      return {
        success: false,
        aborted: true,
        message: changedCommandSourceMessage(pluginId, entry.source),
        pluginId,
        scope,
        failureCode: 'command_source_refused',
      }
    }
    commandSourceConsent = commandSourceConsentKey(entry.source)
  }

  const entryHelper =
    confirmEntryHelper && marketplaceName ? await entryHelperOf(entry, marketplaceName) : undefined
  if (entryHelper && !(await confirmEntryHelper!(pluginId, entryHelper))) {
    return {
      success: false,
      message: 'Aborted \u2014 the headersHelper command was not confirmed, so it was not run.',
      aborted: true,
      pluginId,
      scope,
    }
  }

  try {
    return await performPluginUpdate({
      commandSourceConsent,
      entryHelper,
      pluginId,
      pluginName,
      entry,
      marketplaceInstallLocation,
      installation,
      scope,
      projectPath,
    })
  } catch (err) {
    if (err instanceof PluginRefusalError) {
      throw err
    }
    const msg = errorMessage(err)
    logForDebugging(`Failed to update plugin ${pluginId}: ${msg}`, {
      level: 'error',
    })
    return {
      success: false,
      message: `Failed to update ${pluginId}: ${msg}`,
      pluginId,
      scope,
    }
  }
}

/**
 * Perform the actual plugin update: fetch source, calculate version, copy to cache, update disk.
 * This is the core update execution extracted from updatePluginOp.
 */
async function performPluginUpdate({
  pluginId,
  pluginName,
  entry,
  marketplaceInstallLocation,
  installation,
  scope,
  projectPath,
  commandSourceConsent,
  entryHelper,
}: {
  entryHelper?: EntryHelper
  pluginId: string
  pluginName: string
  entry: PluginMarketplaceEntry
  marketplaceInstallLocation: string
  installation: {
    version?: string
    installPath: string
    sourceCommand?: string
    sourceProducerPath?: string
  }
  scope: PluginScope
  projectPath: string | undefined
  commandSourceConsent: string | undefined
}): Promise<PluginUpdateResult> {
  const fs = getFsImplementation()
  const oldVersion = installation.version

  let sourcePath: string
  let newVersion: string
  let shouldCleanupSource = false
  let gitCommitSha: string | undefined
  let sourceProducerPath: string | undefined

  // Handle remote vs local plugins
  if (typeof entry.source !== 'string') {
    // Remote plugin: download to temp directory first
    const cacheResult = await cachePlugin(entry.source, {
      manifest: { name: entry.name },
      commandSourceConsent,
      pluginId,
      entry,
      entryHelper,
    })
    sourcePath = cacheResult.path
    shouldCleanupSource = true
    gitCommitSha = cacheResult.gitCommitSha
    sourceProducerPath = cacheResult.sourceProducerPath

    // Calculate version from downloaded plugin. For git-subdir sources,
    // cachePlugin captured the commit SHA before discarding the ephemeral
    // clone (the extracted subdir has no .git, so the installPath-based
    // fallback in calculatePluginVersion can't recover it).
    try {
      newVersion = await calculatePluginVersion(
        pluginId,
        entry.source,
        cacheResult.manifest,
        cacheResult.path,
        entry.version,
        cacheResult.gitCommitSha,
        cacheResult.contentVersion,
      )
    } catch (error) {
      // The cleanup in the finally below has not been reached yet. Keep the
      // versioning error; the startup sweep removes a download left behind.
      await fs
        .rm(sourcePath, { recursive: true, force: true })
        .catch(cleanupError =>
          logForDebugging(`Failed to remove ${sourcePath}: ${cleanupError}`),
        )
      throw error
    }
  } else {
    // Local plugin: use path from marketplace
    // Stat directly — handle ENOENT inline rather than pre-checking existence
    let marketplaceStats
    try {
      marketplaceStats = await fs.stat(marketplaceInstallLocation)
    } catch (e: unknown) {
      if (isENOENT(e)) {
        return {
          success: false,
          message: `Marketplace directory not found at ${marketplaceInstallLocation}`,
          pluginId,
          scope,
        }
      }
      throw e
    }
    const marketplaceDir = marketplaceStats.isDirectory()
      ? marketplaceInstallLocation
      : dirname(marketplaceInstallLocation)
    try {
      sourcePath = validatePathWithinBase(marketplaceDir, entry.source)
    } catch {
      return {
        success: false,
        message: `Plugin source path refused: ${entry.source} does not stay inside its marketplace directory. Check that the marketplace entry has a plain relative path.`,
        pluginId,
        scope,
      }
    }

    // Verify sourcePath exists. This stat is required — neither downstream
    // op reliably surfaces ENOENT:
    //   1. calculatePluginVersion → findGitRoot walks UP past a missing dir
    //      to the marketplace .git, returning the same SHA as install-time →
    //      silent false-positive {success: true, alreadyUpToDate: true}.
    //   2. copyPluginToVersionedCache (when versions differ) throws a raw
    //      ENOENT with no friendly message.
    // TOCTOU is negligible for a user-managed local dir.
    try {
      await fs.stat(sourcePath)
    } catch (e: unknown) {
      if (isENOENT(e)) {
        return {
          success: false,
          message: `Plugin source not found at ${sourcePath}`,
          pluginId,
          scope,
        }
      }
      throw e
    }

    // Try to load manifest from plugin directory (for version info)
    let pluginManifest: PluginManifest | undefined
    const manifestPath = join(sourcePath, '.claude-plugin', 'plugin.json')
    try {
      pluginManifest = await loadPluginManifest(
        manifestPath,
        entry.name,
        entry.source,
      )
    } catch {
      // Failed to load - will use other version sources
    }

    // Calculate version from plugin source path
    newVersion = await calculatePluginVersion(
      pluginId,
      entry.source,
      pluginManifest,
      sourcePath,
      entry.version,
    )
  }

  // Use try/finally to ensure temp directory cleanup on any error
  try {
    // Check if this version already exists in cache
    let versionedPath = getVersionedCachePath(pluginId, newVersion)

    // Check if installation is already at the new version
    const zipPath = getVersionedZipCachePath(pluginId, newVersion)
    const isUpToDate =
      installation.version === newVersion ||
      installation.installPath === versionedPath ||
      installation.installPath === zipPath
    if (isUpToDate) {
      // Leave a cached version that is already present alone: a running
      // session may be reading it. Only restore it when it is missing or
      // empty, e.g. after the cache was cleaned out from under the record.
      if (
        installation.installPath === versionedPath ||
        installation.installPath === zipPath
      ) {
        await copyPluginToVersionedCache(
          sourcePath,
          pluginId,
          newVersion,
          entry,
          undefined,
          { sourceProducerPath },
        )
      }
      // A newly accepted command, resolved producer path, or normalized version
      // must be recorded even when the output is unchanged (heals/backfills
      // legacy records and avoids re-prompting on the next update).
      if (
        isCommandPluginSource(entry.source) &&
        (installation.version !== newVersion ||
          commandSourceConsent !== installation.sourceCommand ||
          (sourceProducerPath !== undefined &&
            sourceProducerPath !== installation.sourceProducerPath))
      ) {
        updateInstallationPathOnDisk(
          pluginId,
          scope,
          projectPath,
          installation.installPath,
          newVersion,
          undefined,
          commandSourceConsent,
          sourceProducerPath,
        )
      }
      return {
        success: true,
        message: `${pluginName} is already at the latest version (${newVersion}).`,
        pluginId,
        newVersion,
        oldVersion,
        alreadyUpToDate: true,
        scope,
      }
    }

    // Copy to versioned cache (returns actual path, which may be .zip)
    versionedPath = await copyPluginToVersionedCache(
      sourcePath,
      pluginId,
      newVersion,
      entry,
      undefined,
      { replaceExisting: true, sourceProducerPath },
    )

    // Store old version path for potential cleanup
    const oldVersionPath = installation.installPath

    // Update disk JSON file for this installation
    // (memory stays unchanged until restart)
    updateInstallationPathOnDisk(
      pluginId,
      scope,
      projectPath,
      versionedPath,
      newVersion,
      gitCommitSha,
      isCommandPluginSource(entry.source)
        ? commandSourceConsentKey(entry.source)
        : undefined,
      isCommandPluginSource(entry.source) ? sourceProducerPath : undefined,
    )

    if (oldVersionPath && oldVersionPath !== versionedPath) {
      const updatedDiskData = loadInstalledPluginsFromDisk()
      const isOldVersionStillReferenced = Object.values(
        updatedDiskData.plugins,
      ).some(pluginInstallations =>
        pluginInstallations.some(inst => inst.installPath === oldVersionPath),
      )

      if (!isOldVersionStillReferenced) {
        await markPluginVersionOrphaned(oldVersionPath)
      }
    }

    const scopeDesc = projectPath ? `${scope} (${projectPath})` : scope
    const message = `Plugin "${pluginName}" updated from ${oldVersion || 'unknown'} to ${newVersion} for scope ${scopeDesc}. Restart to apply changes.`

    return {
      success: true,
      message,
      pluginId,
      newVersion,
      oldVersion,
      scope,
    }
  } finally {
    // Clean up temp source if it was a remote download
    if (
      shouldCleanupSource &&
      sourcePath !== getVersionedCachePath(pluginId, newVersion)
    ) {
      await fs.rm(sourcePath, { recursive: true, force: true })
    }
  }
}
