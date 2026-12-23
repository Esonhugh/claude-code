/**
 * Shared helper functions for plugin installation
 *
 * This module contains common utilities used across the plugin installation
 * system to reduce code duplication and improve maintainability.
 */

import { readdir, rename, rm } from 'fs/promises'
import { join, resolve, sep } from 'path'
import { getOriginalCwd } from '../../bootstrap/state.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
  logEvent,
} from '../../services/analytics/index.js'
import { logForDebugging } from '../debug.js'
import { errorMessage, getErrnoCode, toError } from '../errors.js'
import { pathExists, writeFileSyncAndFlush_DEPRECATED } from '../file.js'
import { getEnabledSettingSources } from '../settings/constants.js'
import { resetSettingsCache } from '../settings/settingsCache.js'
import { getFsImplementation } from '../fsOperations.js'
import { logError } from '../log.js'
import type { PluginError } from '../../types/plugin.js'
import {
  getSettingsFilePathForSource,
  getSettingsForSource,
  updateSettingsForSource,
} from '../settings/settings.js'
import { buildPluginTelemetryFields } from '../telemetry/pluginTelemetry.js'
import { commandSourceConsentKey, isCommandPluginSource } from './commandSource.js'
import { clearAllCaches } from './cacheUtils.js'
import {
  dependencyMatchesPlugin,
  formatDependencyCountSuffix,
  getEnabledPluginIdsForScope,
  qualifyDependency,
  type ResolutionResult,
  resolveDependencyClosure,
} from './dependencyResolver.js'
import {
  addInstalledPlugin,
  getGitCommitSha,
  getInstalledPluginsReadRefusal,
  loadInstalledPluginsFromDisk,
} from './installedPluginsManager.js'
import { findPluginFolderCollision, PluginFolderCollisionError } from './pluginFolderCollision.js'
import { getManagedPluginNames } from './managedPlugins.js'
import { isSourceAllowedByPolicy } from './marketplaceHelpers.js'
import {
  getMarketplaceCacheOnly,
  getPluginById,
  loadKnownMarketplacesConfigSafe,
} from './marketplaceManager.js'
import {
  isOfficialMarketplaceName,
  parsePluginIdentifier,
  scopeToSettingSource,
} from './pluginIdentifier.js'
import { markPluginVersionsInUse } from './pluginInUseMarkers.js'
import {
  cachePlugin,
  getPluginCachePath,
  getVersionedCachePath,
  getVersionedZipCachePath,
  installPluginNpmDependencies,
  loadAllPluginsCacheOnly,
  stageLinkModeCommandPluginForZip,
} from './pluginLoader.js'
import { isPluginBlockedByPolicy } from './pluginPolicy.js'
import { calculatePluginVersion } from './pluginVersioning.js'
import {
  isLocalPluginSource,
  PluginIdSchema,
  type PluginManifest,
  type PluginMarketplaceEntry,
  type PluginScope,
  type PluginSource,
} from './schemas.js'
import { isPluginZipCacheEnabled } from './zipCache.js'
import { publishDirectory } from './stagingDirectory.js'

/**
 * Plugin installation metadata for installed_plugins.json
 */
export type PluginInstallationInfo = {
  pluginId: string
  installPath: string
  version?: string
}

/**
 * Get current ISO timestamp
 */
export function getCurrentTimestamp(): string {
  return new Date().toISOString()
}

/**
 * Validate that a resolved path stays within a base directory.
 * Prevents path traversal attacks where malicious paths like './../../../etc/passwd'
 * could escape the expected directory.
 *
 * @param basePath - The base directory that the resolved path must stay within
 * @param relativePath - The relative path to validate
 * @returns The validated absolute path
 * @throws Error if the path would escape the base directory
 */
export function validatePathWithinBase(
  basePath: string,
  relativePath: string,
): string {
  const resolvedPath = resolve(basePath, relativePath)
  const normalizedBase = resolve(basePath) + sep

  // Check if the resolved path starts with the base path
  // Adding sep ensures we don't match partial directory names
  // e.g., /foo/bar should not match /foo/barbaz
  if (
    !resolvedPath.startsWith(normalizedBase) &&
    resolvedPath !== resolve(basePath)
  ) {
    throw new Error(
      `Path traversal detected: "${relativePath}" would escape the base directory`,
    )
  }

  return resolvedPath
}

/**
 * Cache a plugin (local or external) and add it to installed_plugins.json
 *
 * This function combines the common pattern of:
 * 1. Caching a plugin to ~/.claude/plugins/cache/
 * 2. Adding it to the installed plugins registry
 *
 * Both local plugins (with string source like "./path") and external plugins
 * (with object source like {source: "github", ...}) are cached to the same
 * location to ensure consistent behavior.
 *
 * @param pluginId - Plugin ID in "plugin@marketplace" format
 * @param entry - Plugin marketplace entry
 * @param scope - Installation scope (user, project, local, or managed). Defaults to 'user'.
 *                'managed' scope is used for plugins installed automatically from managed settings.
 * @param projectPath - Project path (required for project/local scopes)
 * @param localSourcePath - For local plugins, the resolved absolute path to the source directory
 * @returns The installation path and the plugin's manifest
 */
export async function cacheAndRegisterPlugin(
  pluginId: string,
  entry: PluginMarketplaceEntry,
  scope: PluginScope = 'user',
  projectPath?: string,
  localSourcePath?: string,
  // The `command` source string the user reviewed for this plugin.
  commandSourceConsent?: string,
  // Installed because another plugin depends on it, not by name.
  asDependency = false,
  // The `archive` headersHelper the user accepted for this plugin.
  entryHelper?: { command: string; archiveUrl: string },
): Promise<{ path: string; manifest: PluginManifest }> {
  const installedPlugins = loadInstalledPluginsFromDisk().plugins
  const collision = findPluginFolderCollision([pluginId], installedPlugins)
  if (collision) throw new PluginFolderCollisionError(collision, pluginId)
  const source: PluginSource =
    typeof entry.source === 'string' && localSourcePath
      ? (localSourcePath as PluginSource)
      : entry.source
  const cached = await cachePlugin(source, {
    manifest: entry,
    commandSourceConsent,
    pluginId,
    entry,
    entryHelper,
  })
  const errors: unknown[] = []
  let finalPath: string | undefined
  try {
    const pathForGitSha = localSourcePath || cached.path
    const gitCommitSha =
      cached.gitCommitSha ?? (await getGitCommitSha(pathForGitSha))
    const version = await calculatePluginVersion(
      pluginId,
      entry.source,
      cached.manifest,
      pathForGitSha,
      entry.version,
      cached.gitCommitSha,
      cached.contentVersion,
    )
    const now = getCurrentTimestamp()
    const versionedPath = getVersionedCachePath(pluginId, version)
    const zipPath = isPluginZipCacheEnabled()
      ? getVersionedZipCachePath(pluginId, version)
      : undefined
    const publishedPath = zipPath ?? versionedPath
    // Another scope's installation of this version may be in use by a running
    // session; reuse its tree instead of replacing it. Reinstalling at the
    // same scope still republishes.
    const sharedWithOtherInstall = (installedPlugins[pluginId] ?? []).some(
      inst =>
        inst.installPath === publishedPath &&
        !(inst.scope === scope && inst.projectPath === projectPath),
    )
    if (!sharedWithOtherInstall || !(await pathExists(publishedPath))) {
      await publishDirectory(
        versionedPath,
        async staging => {
          if (
            zipPath &&
            isCommandPluginSource(source) &&
            source.mode === 'link'
          ) {
            await stageLinkModeCommandPluginForZip(
              cached.path,
              staging,
              cached.sourceProducerPath,
            )
            await rm(join(staging, '.git'), { recursive: true, force: true })
            await installPluginNpmDependencies(staging)
            const stagedEntries = await readdir(staging)
            if (stagedEntries.length === 0) {
              throw new Error(
                `Failed to cache plugin ${pluginId} as ZIP: staged directory is empty after materializing link source`,
              )
            }
          } else {
            await rename(cached.path, staging)
            // The commit SHA is already read; drop .git like copyPluginToVersionedCache.
            await rm(join(staging, '.git'), { recursive: true, force: true })
            if (!(isCommandPluginSource(source) && source.mode === 'link')) {
              await installPluginNpmDependencies(staging)
            }
          }
        },
        zipPath,
      )
    }
    finalPath = publishedPath
    // As official, the session that publishes a version records itself as its user.
    await markPluginVersionsInUse([finalPath], getPluginCachePath())
    addInstalledPlugin(
      pluginId,
      {
        version,
        installedAt: now,
        lastUpdated: now,
        installPath: finalPath,
        gitCommitSha,
        ...(isCommandPluginSource(source) && {
          sourceCommand: commandSourceConsentKey(source),
          ...(cached.sourceProducerPath && {
            sourceProducerPath: cached.sourceProducerPath,
          }),
        }),
      },
      scope,
      projectPath,
      asDependency,
    )
  } catch (error) {
    errors.push(error)
  }
  // Metadata or publication can fail before the owned download is moved.
  try {
    await rm(cached.path, { recursive: true, force: true })
  } catch (error) {
    errors.push(error)
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1)
    throw new AggregateError(errors, `Plugin installation failed: ${pluginId}`)
  return { path: finalPath!, manifest: cached.manifest }
}

/**
 * Register a plugin installation without caching
 *
 * Used for local plugins that are already on disk and don't need remote caching.
 * External plugins should use cacheAndRegisterPlugin() instead.
 *
 * @param info - Plugin installation information
 * @param scope - Installation scope (user, project, local, or managed). Defaults to 'user'.
 *                'managed' scope is used for plugins registered from managed settings.
 * @param projectPath - Project path (required for project/local scopes)
 */
export function registerPluginInstallation(
  info: PluginInstallationInfo,
  scope: PluginScope = 'user',
  projectPath?: string,
): void {
  const now = getCurrentTimestamp()
  addInstalledPlugin(
    info.pluginId,
    {
      version: info.version || 'unknown',
      installedAt: now,
      lastUpdated: now,
      installPath: info.installPath,
    },
    scope,
    projectPath,
  )
}

/**
 * Parse plugin ID into components
 *
 * @param pluginId - Plugin ID in "plugin@marketplace" format
 * @returns Parsed components or null if invalid
 */
export function parsePluginId(
  pluginId: string,
): { name: string; marketplace: string } | null {
  const parts = pluginId.split('@')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null
  }

  return {
    name: parts[0],
    marketplace: parts[1],
  }
}

/**
 * Structured result from the install core. Wrappers format messages and
 * handle analytics/error-catching around this.
 */
export type InstallCoreResult =
  | { ok: true; closure: string[]; depNote: string }
  | { ok: false; reason: 'local-source-no-location'; pluginName: string }
  | { ok: false; reason: 'settings-write-failed'; message: string }
  | {
      ok: false
      reason: 'resolution-failed'
      resolution: ResolutionResult & { ok: false }
    }
  | { ok: false; reason: 'blocked-by-policy'; pluginName: string }
  | {
      ok: false
      reason: 'dependency-blocked-by-policy'
      pluginName: string
      blockedDependency: string
    }

/**
 * Format a failed ResolutionResult into a user-facing message. Unified on
 * the richer CLI messages (the "Is the X marketplace added?" hint is useful
 * for UI users too).
 */
export function formatResolutionError(
  r: ResolutionResult & { ok: false },
): string {
  switch (r.reason) {
    case 'cycle':
      return `Dependency cycle: ${r.chain.join(' → ')}`
    case 'cross-marketplace': {
      const depMkt = parsePluginIdentifier(r.dependency).marketplace
      const where = depMkt
        ? `marketplace "${depMkt}"`
        : 'a different marketplace'
      const hint = depMkt
        ? ` Add "${depMkt}" to allowCrossMarketplaceDependenciesOn in the ROOT marketplace's marketplace.json (the marketplace of the plugin you're installing — only its allowlist applies; no transitive trust).`
        : ''
      return `Dependency "${r.dependency}" (required by ${r.requiredBy}) is in ${where}, which is not in the allowlist — cross-marketplace dependencies are blocked by default. Install it manually first.${hint}`
    }
    case 'not-found': {
      const { marketplace: depMkt } = parsePluginIdentifier(r.missing)
      return depMkt
        ? `Dependency "${r.missing}" (required by ${r.requiredBy}) not found. Is the "${depMkt}" marketplace added?`
        : `Dependency "${r.missing}" (required by ${r.requiredBy}) not found in any configured marketplace`
    }
  }
}

/**
 * Official 2.1.292 install rule for manifest `defaultEnabled`: a member with a
 * value in the target scope keeps it enabled unless it is `false` on a
 * disabled-by-default plugin; otherwise it is enabled when set in any settings
 * source, enabled by default, or (the root) required by an enabled dependent.
 * Dependencies of enabled members are then enabled too.
 */
function resolveClosureEnabled({
  closure,
  rootId,
  rootRequiredByDependent,
  priorEnabled,
  explicitAnywhere,
  defaultsById,
  dependenciesById,
}: {
  closure: readonly string[]
  rootId: string
  rootRequiredByDependent: boolean
  priorEnabled: Readonly<Record<string, unknown>>
  explicitAnywhere: ReadonlySet<string>
  defaultsById: ReadonlyMap<string, boolean>
  dependenciesById: ReadonlyMap<string, readonly string[]>
}): Map<string, boolean> {
  const members = new Set(closure)
  const enabled = new Set<string>()
  for (const id of closure) {
    const prior = priorEnabled[id]
    const byDefault = defaultsById.get(id) ?? true
    if (prior !== undefined) {
      if (prior !== false || byDefault) enabled.add(id)
      continue
    }
    if (
      explicitAnywhere.has(id) ||
      byDefault ||
      (id === rootId && rootRequiredByDependent)
    )
      enabled.add(id)
  }
  const pending = [...enabled]
  while (pending.length > 0) {
    for (const dep of dependenciesById.get(pending.pop()!) ?? []) {
      if (members.has(dep) && !enabled.has(dep)) {
        enabled.add(dep)
        pending.push(dep)
      }
    }
  }
  return new Map(closure.map(id => [id, enabled.has(id)]))
}

/**
 * Core plugin install logic, shared by the CLI path (`installPluginOp`) and
 * the interactive UI path (`installPluginFromMarketplace`). Given a
 * pre-resolved marketplace entry, this:
 *
 *   1. Guards against local-source plugins without a marketplace install
 *      location (would silently no-op otherwise).
 *   2. Resolves the transitive dependency closure (when PLUGIN_DEPENDENCIES
 *      is on; trivial single-plugin closure otherwise).
 *   3. Validates the source paths of the entire closure.
 *   4. Publishes and registers every closure member, then clears caches.
 *   5. Writes the closure's enabled state (honoring manifest defaultEnabled)
 *      in one settings update, restoring bytes on failure.
 *
 * Returns a structured result. Message formatting, analytics, and top-level
 * error wrapping stay in the caller-specific wrappers.
 *
 * @param marketplaceInstallLocation Pass this if the caller already has it
 *   (from a prior marketplace search) to avoid a redundant lookup.
 */
export async function installResolvedPlugin({
  pluginId,
  entry,
  scope,
  marketplaceInstallLocation,
  collisionSurface = 'cli',
  commandSourceReviewed = false,
  entryHelper,
  asDependency = false,
}: {
  pluginId: string
  entry: PluginMarketplaceEntry
  scope: 'user' | 'project' | 'local'
  // Installed because an enabled plugin needs it, not by name.
  asDependency?: boolean
  marketplaceInstallLocation?: string
  collisionSurface?: 'cli' | 'ui'
  // The user saw and accepted this plugin's `command` source (explicit CLI
  // install, or the /plugin details pane that shows it). Covers the root
  // plugin only: a dependency's command was never shown.
  commandSourceReviewed?: boolean
  // The root plugin's `archive` headersHelper the user accepted.
  entryHelper?: { command: string; archiveUrl: string }
}): Promise<InstallCoreResult> {
  const settingSource = scopeToSettingSource(scope)

  // ── Policy guard ──
  // Org-blocked plugins (managed-settings.json enabledPlugins: false) cannot
  // be installed. Checked here so all install paths (CLI, UI, hint-triggered)
  // are covered in one place.
  if (isPluginBlockedByPolicy(pluginId)) {
    return { ok: false, reason: 'blocked-by-policy', pluginName: entry.name }
  }

  if (!PluginIdSchema().safeParse(pluginId).success) {
    throw new Error(
      `Plugin "${pluginId}" cannot be installed, because its id is invalid: Each part of a plugin id (plugin@marketplace) may use only the letters a-z and A-Z, digits, ".", "_" and "-", and must start with a letter or digit.`,
    )
  }

  const recordRefusal = getInstalledPluginsReadRefusal()
  if (recordRefusal) {
    throw new Error(`Plugin "${pluginId}" was not installed: ${recordRefusal}`)
  }
  const installedPlugins = loadInstalledPluginsFromDisk().plugins
  const rootCollision = findPluginFolderCollision([pluginId], installedPlugins)
  if (rootCollision) throw new PluginFolderCollisionError(rootCollision, pluginId, collisionSurface)

  // ── Resolve dependency closure ──
  // depInfo caches marketplace lookups so the materialize loop doesn't
  // re-fetch. Seed the root if the caller gave us its install location.
  const depInfo = new Map<
    string,
    { entry: PluginMarketplaceEntry; marketplaceInstallLocation: string }
  >()
  // Without this guard, a local-source root with undefined
  // marketplaceInstallLocation falls through: depInfo isn't seeded, the
  // materialize loop's `if (!info) continue` skips the root, and the user
  // sees "Successfully installed" while nothing is cached.
  if (isLocalPluginSource(entry.source) && !marketplaceInstallLocation) {
    return {
      ok: false,
      reason: 'local-source-no-location',
      pluginName: entry.name,
    }
  }
  if (marketplaceInstallLocation) {
    depInfo.set(pluginId, { entry, marketplaceInstallLocation })
  }

  const rootMarketplace = parsePluginIdentifier(pluginId).marketplace
  const allowedCrossMarketplaces = new Set(
    (rootMarketplace
      ? (await getMarketplaceCacheOnly(rootMarketplace))
          ?.allowCrossMarketplaceDependenciesOn
      : undefined) ?? [],
  )
  const resolution = await resolveDependencyClosure(
    pluginId,
    async id => {
      if (depInfo.has(id)) return depInfo.get(id)!.entry
      if (id === pluginId) return entry
      const info = await getPluginById(id)
      if (info) depInfo.set(id, info)
      return info?.entry ?? null
    },
    getEnabledPluginIdsForScope(settingSource),
    allowedCrossMarketplaces,
  )
  if (!resolution.ok) {
    // @ts-ignore - recovered code
    return { ok: false, reason: 'resolution-failed', resolution }
  }
  const collision = findPluginFolderCollision(resolution.closure, installedPlugins)
  if (collision) {
    throw new PluginFolderCollisionError(collision, pluginId, collisionSurface, (installedPlugins[pluginId]?.length ?? 0) > 0)
  }

  // ── Policy guard for transitive dependencies ──
  // The root plugin was already checked above, but any dependency in the
  // closure could also be policy-blocked. Check before writing to settings
  // so a non-blocked plugin can't pull in a blocked dependency.
  for (const id of resolution.closure) {
    if (id !== pluginId && isPluginBlockedByPolicy(id)) {
      return {
        ok: false,
        reason: 'dependency-blocked-by-policy',
        pluginName: entry.name,
        blockedDependency: id,
      }
    }
  }

  // Validate the entire closure before materializing any member.
  type Member = {
    id: string
    entry: PluginMarketplaceEntry
    localSourcePath?: string
  }
  const toMember = async (id: string): Promise<Member> => {
    let info = depInfo.get(id)
    // Root wasn't pre-seeded (caller didn't pass marketplaceInstallLocation
    // for a non-local source). Fetch now; it's needed for the cache write.
    if (!info && id === pluginId) {
      const mktLocation = (await getPluginById(id))?.marketplaceInstallLocation
      info = { entry, marketplaceInstallLocation: mktLocation ?? '' }
    }
    if (!info)
      throw new Error(`Plugin ${id} is no longer available for installation`)

    let localSourcePath: string | undefined
    const { source } = info.entry
    if (isLocalPluginSource(source)) {
      try {
        localSourcePath = validatePathWithinBase(
          info.marketplaceInstallLocation,
          source,
        )
      } catch (error) {
        logForDebugging(
          `[Plugins:install] source path refused for ${id}: ${toError(error).message}`,
          { level: 'warn' },
        )
        throw new Error(
          `Cannot install ${id}: its marketplace entry path does not stay inside the marketplace directory (an absolute, climbing, network-shaped, backslash-containing or link-traversing entry, an entry of a fetched marketplace that resolves or opens outside its tree — or a relative entry in a url-catalog marketplace, which has no local directory)`,
          { cause: error },
        )
      }
    }
    return { id, entry: info.entry, localSourcePath }
  }
  const closure = [...resolution.closure]
  const members: Member[] = []
  for (const id of closure) members.push(await toMember(id))
  // As official 2.1.332, the root is registered first and its dependencies
  // dependents-first (reverse post-order), so installed_plugins.json and the
  // install note list them in that order; settings keep the closure order.
  members.reverse()

  // Same project key that uninstall, update and relevance checks match on.
  const projectPath = scope !== 'user' ? getOriginalCwd() : undefined
  const manifests = new Map<string, PluginManifest>()
  const materialize = async (member: Member): Promise<void> => {
    const { manifest } = await cacheAndRegisterPlugin(
      member.id,
      member.entry,
      scope,
      projectPath,
      member.localSourcePath,
      commandSourceReviewed &&
        member.id === pluginId &&
        isCommandPluginSource(member.entry.source)
        ? commandSourceConsentKey(member.entry.source)
        : undefined,
      asDependency || member.id !== pluginId,
      member.id === pluginId ? entryHelper : undefined,
    )
    manifests.set(member.id, manifest)
  }
  for (const member of members) await materialize(member)

  // plugin.json can declare dependencies its marketplace entry does not list;
  // they are only known once the plugin is on disk. `members` grows as they
  // are installed, so their own dependencies are followed too.
  const alreadyEnabled = getEnabledPluginIdsForScope(settingSource)
  const notFound: string[] = []
  for (let i = 0; i < members.length; i++) {
    const declaringId = members[i]!.id
    for (const rawDep of manifests.get(declaringId)?.dependencies ?? []) {
      const dep = qualifyDependency(rawDep, declaringId)
      if (
        closure.includes(dep) ||
        alreadyEnabled.has(dep) ||
        notFound.includes(dep)
      )
        continue
      const depMarketplace = parsePluginIdentifier(dep).marketplace
      if (
        depMarketplace !== rootMarketplace &&
        !(depMarketplace && allowedCrossMarketplaces.has(depMarketplace))
      ) {
        logForDebugging(
          `${declaringId} plugin.json declares dependency "${dep}" in a different marketplace; not auto-installing — install it manually`,
          { level: 'warn' },
        )
        continue
      }
      if (isPluginBlockedByPolicy(dep)) {
        return {
          ok: false,
          reason: 'dependency-blocked-by-policy',
          pluginName: entry.name,
          blockedDependency: dep,
        }
      }
      const info = await getPluginById(dep)
      if (!info) {
        logForDebugging(
          `${declaringId} plugin.json declares dependency "${dep}" not found in any known marketplace; not auto-installing`,
          { level: 'warn' },
        )
        notFound.push(dep)
        continue
      }
      const depCollision = findPluginFolderCollision(
        [dep],
        loadInstalledPluginsFromDisk().plugins,
      )
      if (depCollision)
        throw new PluginFolderCollisionError(depCollision, pluginId, collisionSurface, true)
      depInfo.set(dep, info)
      closure.push(dep)
      const member = await toMember(dep)
      members.push(member)
      await materialize(member)
    }
  }

  let depNote = formatDependencyCountSuffix(
    members.map(member => member.id).filter(id => id !== pluginId),
  )
  if (notFound.length > 0) {
    const loaded = new Set(
      (await loadAllPluginsCacheOnly()).enabled.map(p => p.source),
    )
    const missing = notFound.filter(id => !loaded.has(id))
    if (missing.length > 0) {
      const shown = missing
        .slice(0, 5)
        .map(
          id =>
            `dependency "${id}" was not installed (no marketplace you have added lists it)`,
        )
      const more = missing.length - shown.length
      depNote += `. Warning: ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}. "${entry.name}" will not load without ${missing.length === 1 ? 'it' : 'them'}`
    }
  }
  const priorEnabled = getSettingsForSource(settingSource)?.enabledPlugins ?? {}
  const mergedEnabled: Record<string, unknown> = {}
  for (const source of getEnabledSettingSources()) {
    Object.assign(mergedEnabled, getSettingsForSource(source)?.enabledPlugins)
  }
  const defaultsById = new Map<string, boolean>()
  const dependenciesById = new Map<string, string[]>()
  for (const member of members) {
    const manifest = manifests.get(member.id)
    defaultsById.set(
      member.id,
      member.entry.defaultEnabled ?? manifest?.defaultEnabled ?? true,
    )
    dependenciesById.set(
      member.id,
      [...(member.entry.dependencies ?? []), ...(manifest?.dependencies ?? [])]
        .map(dep => qualifyDependency(dep, member.id)),
    )
  }
  const explicitAnywhere = new Set(
    Object.keys(mergedEnabled).filter(id => mergedEnabled[id] !== undefined),
  )
  // Only consulted for a disabled-by-default root with no setting anywhere.
  let rootRequiredByDependent = false
  if (!explicitAnywhere.has(pluginId) && defaultsById.get(pluginId) === false) {
    const { enabled, disabled } = await loadAllPluginsCacheOnly()
    rootRequiredByDependent = [...enabled, ...disabled].some(p => {
      if (p.source === pluginId) return false
      const value = mergedEnabled[p.source]
      const active = value !== undefined
        ? value === true || Array.isArray(value)
        : p.manifest.defaultEnabled !== false
      return active && (p.manifest.dependencies ?? []).some(dep =>
        dependencyMatchesPlugin(qualifyDependency(dep, p.source), pluginId))
    })
  }
  const enabledById = resolveClosureEnabled({
    closure,
    rootId: pluginId,
    rootRequiredByDependent,
    priorEnabled,
    explicitAnywhere,
    defaultsById,
    dependenciesById,
  })
  const closureEnabled: Record<string, boolean | string[]> = {}
  for (const id of closure) {
    const prior = priorEnabled[id]
    closureEnabled[id] = Array.isArray(prior) ? prior : enabledById.get(id) ?? true
  }
  // Snapshot immediately around this synchronous write so earlier cache work
  // cannot overwrite unrelated settings changes made while downloads run.
  const settingsPath = getSettingsFilePathForSource(settingSource)
  const fs = getFsImplementation()
  const readSnapshot = (): string | undefined => {
    if (!settingsPath) return undefined
    try {
      return fs.readFileSync(settingsPath, { encoding: 'utf8' })
    } catch (error) {
      if (getErrnoCode(error) === 'ENOENT') return undefined
      throw error
    }
  }
  const snapshot = readSnapshot()
  const restoreSnapshot = (error: unknown): void => {
    try {
      if (settingsPath && readSnapshot() !== snapshot) {
        if (snapshot === undefined) fs.unlinkSync(fs.realpathSync(settingsPath))
        else
          writeFileSyncAndFlush_DEPRECATED(settingsPath, snapshot, {
            encoding: 'utf-8',
            atomicOnly: true,
          })
        if (readSnapshot() !== snapshot)
          throw new Error('Settings snapshot restoration did not persist')
        resetSettingsCache()
      }
    } catch (restoreError) {
      throw new AggregateError(
        [error, restoreError],
        `Plugin settings write and restoration failed: ${pluginId}`,
      )
    }
  }
  const { error } = updateSettingsForSource(
    settingSource,
    {
      enabledPlugins: closureEnabled,
    },
    { atomicOnly: true },
  )
  if (error) {
    restoreSnapshot(error)
    return {
      ok: false,
      reason: 'settings-write-failed',
      message: error.message,
    }
  }

  try {
    clearAllCaches()
  } catch (error) {
    restoreSnapshot(error)
    throw error
  }
  return { ok: true, closure, depNote }
}

/**
 * Result of a plugin installation operation
 */
/**
 * Install the dependencies the load reported as missing, at the scope where
 * a plugin that declares them is enabled. Returns the plugin ids installed.
 * A dependency in another marketplace is installed only when a declaring
 * plugin's marketplace allows it.
 */
export async function installMissingDependencies(
  errors: readonly PluginError[],
): Promise<string[]> {
  const declaredBy = new Map<string, Set<string>>()
  for (const error of errors) {
    if (error.type !== 'dependency-unsatisfied' || error.reason !== 'not-found')
      continue
    const sources = declaredBy.get(error.dependency) ?? new Set()
    declaredBy.set(error.dependency, sources.add(error.source))
  }
  if (declaredBy.size === 0) return []

  const known = await loadKnownMarketplacesConfigSafe()
  const scopes = (['user', 'project', 'local'] as const).map(
    scope =>
      [scope, getEnabledPluginIdsForScope(scopeToSettingSource(scope))] as const,
  )
  const installed: string[] = []
  for (const [dependency, sources] of declaredBy) {
    const skip = (why: string) =>
      logForDebugging(
        `installMissingDependencies: skipping "${dependency}" \u2014 ${why}`,
      )
    const marketplace = parsePluginIdentifier(dependency).marketplace
    const marketplaceSource = marketplace && known[marketplace]?.source
    if (!marketplaceSource) {
      skip('its marketplace is not added')
      continue
    }
    if (!isSourceAllowedByPolicy(marketplaceSource)) {
      skip(`marketplace "${marketplace}" is blocked by enterprise policy`)
      continue
    }
    let allowed = false
    for (const source of sources) {
      const declaring = parsePluginIdentifier(source).marketplace
      if (
        declaring === marketplace ||
        (declaring &&
          (
            await getMarketplaceCacheOnly(declaring)
          )?.allowCrossMarketplaceDependenciesOn?.includes(marketplace))
      ) {
        allowed = true
        break
      }
    }
    if (!allowed) {
      skip("no declaring plugin's marketplace allows this cross-marketplace dependency")
      continue
    }
    try {
      const info = await getPluginById(dependency)
      if (!info) {
        skip('its marketplace does not list it')
        continue
      }
      const result = await installResolvedPlugin({
        pluginId: dependency,
        entry: info.entry,
        scope:
          scopes.find(([, enabled]) =>
            [...sources].some(id => enabled.has(id)),
          )?.[0] ?? 'user',
        marketplaceInstallLocation: info.marketplaceInstallLocation,
        asDependency: true,
      })
      // `in` narrows the result; without strict null checks `ok` does not.
      if ('closure' in result) {
        for (const id of result.closure) {
          if (!installed.includes(id)) installed.push(id)
        }
      } else {
        skip(`install did not complete (${result.reason})`)
      }
    } catch (error) {
      skip(`install failed: ${errorMessage(error)}`)
    }
  }
  return installed
}

export type InstallPluginResult =
  | { readonly success: true; readonly message: string }
  | { readonly success: false; readonly error: string }

/**
 * Parameters for installing a plugin from marketplace
 */
export type InstallPluginParams = {
  pluginId: string
  entry: PluginMarketplaceEntry
  marketplaceName: string
  scope?: 'user' | 'project' | 'local'
  trigger?: 'hint' | 'user'
  commandSourceReviewed?: boolean
}

/**
 * Install a single plugin from a marketplace with the specified scope.
 * Interactive-UI wrapper around `installResolvedPlugin` — adds try/catch,
 * analytics, and UI-style message formatting.
 */
export async function installPluginFromMarketplace({
  pluginId,
  entry,
  marketplaceName,
  scope = 'user',
  trigger = 'user',
  commandSourceReviewed = false,
}: InstallPluginParams): Promise<InstallPluginResult> {
  try {
    // Look up the marketplace install location for local-source plugins.
    // Without this, plugins with relative-path sources fail from the
    // interactive UI path (/plugin install) even though the CLI path works.
    const pluginInfo = await getPluginById(pluginId)
    const marketplaceInstallLocation = pluginInfo?.marketplaceInstallLocation

    const result = await installResolvedPlugin({
      pluginId,
      entry,
      scope,
      marketplaceInstallLocation,
      collisionSurface: 'ui',
      commandSourceReviewed: trigger === 'user' && commandSourceReviewed,
    })

    if (!result.ok) {
      // @ts-ignore - recovered code
      switch (result.reason) {
        case 'local-source-no-location':
          return {
            success: false,
            // @ts-ignore - recovered code
            error: `Cannot install local plugin "${result.pluginName}" without marketplace install location`,
          }
        case 'settings-write-failed':
          return {
            success: false,
            // @ts-ignore - recovered code
            error: `Failed to update settings: ${result.message}`,
          }
        case 'resolution-failed':
          return {
            success: false,
            // @ts-ignore - recovered code
            error: formatResolutionError(result.resolution),
          }
        case 'blocked-by-policy':
          return {
            success: false,
            // @ts-ignore - recovered code
            error: `Plugin "${result.pluginName}" is blocked by your organization's policy and cannot be installed`,
          }
        case 'dependency-blocked-by-policy':
          return {
            success: false,
            // @ts-ignore - recovered code
            error: `Cannot install "${result.pluginName}": dependency "${result.blockedDependency}" is blocked by your organization's policy`,
          }
      }
    }

    // _PROTO_* routes to PII-tagged plugin_name/marketplace_name BQ columns.
    // plugin_id kept in additional_metadata (redacted to 'third-party' for
    // non-official) because dbt external_claude_code_plugin_installs.sql
    // extracts $.plugin_id for official-marketplace install tracking. Other
    // plugin lifecycle events drop the blob key — no downstream consumers.
    logEvent('tengu_plugin_installed', {
      _PROTO_plugin_name:
        entry.name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      _PROTO_marketplace_name:
        marketplaceName as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      plugin_id: (isOfficialMarketplaceName(marketplaceName)
        ? pluginId
        : 'third-party') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      trigger:
        trigger as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      install_source: (trigger === 'hint'
        ? 'ui-suggestion'
        : 'ui-discover') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      ...buildPluginTelemetryFields(
        entry.name,
        marketplaceName,
        getManagedPluginNames(),
      ),
      ...(entry.version && {
        version:
          entry.version as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
    })

    return {
      success: true,
      // @ts-ignore - recovered code
      message: `✓ Installed ${entry.name}${result.depNote}.`,
    }
  } catch (err) {
    if (err instanceof PluginFolderCollisionError) {
      logForDebugging(`Plugin installation refused for ${pluginId}: ${err.message}`, { level: 'warn' })
      return { success: false, error: err.message }
    }
    const errorMessage = err instanceof Error ? err.message : String(err)
    logError(toError(err))
    return { success: false, error: `Failed to install: ${errorMessage}` }
  }
}
