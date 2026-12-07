/**
 * Manages plugin installation metadata stored in installed_plugins.json
 *
 * This module separates plugin installation state (global) from enabled/disabled
 * state (per-repository). The installed_plugins.json file tracks:
 * - Which plugins are installed globally
 * - Installation metadata (version, timestamps, paths)
 *
 * The enabled/disabled state remains in .claude/settings.json for per-repo control.
 *
 * Rationale: Installation is global (a plugin is either on disk or not), while
 * enabled/disabled state is per-repository (different projects may want different
 * plugins active).
 */

import { createHash, randomBytes } from 'crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'path'
import { logForDebugging } from '../debug.js'
import { errorMessage, isENOENT, toError } from '../errors.js'
import { getFsImplementation } from '../fsOperations.js'
import { withLockSync } from '../lockfile.js'
import { logError } from '../log.js'
import { jsonParse, jsonStringify } from '../slowOperations.js'
import { getPluginsDirectory } from './pluginDirectories.js'
import { validatePathWithinBase } from './pluginInstallationHelpers.js'
import {
  type InstalledPlugin,
  InstalledPluginsFileSchemaV1,
  InstalledPluginsFileSchemaV2,
  type InstalledPluginsFileV1,
  type InstalledPluginsFileV2,
  type PluginInstallationEntry,
  PluginIdSchema,
  PluginInstallationEntrySchema,
  type PluginScope,
} from './schemas.js'

// Type alias for V2 plugins map
type InstalledPluginsMapV2 = Record<string, PluginInstallationEntry[]>

// Type for persistable scopes (excludes 'flag' which is session-only)
export type PersistableScope = Exclude<PluginScope, never> // All scopes are persistable in the schema

import { getOriginalCwd } from '../../bootstrap/state.js'
import { getHeadForDir } from '../git/gitFilesystem.js'
import type { EditableSettingSource } from '../settings/constants.js'
import {
  getSettings_DEPRECATED,
  getSettingsForSource,
} from '../settings/settings.js'
import { getPluginById } from './marketplaceManager.js'
import {
  parsePluginIdentifier,
  settingSourceToScope,
} from './pluginIdentifier.js'
import { getPluginCachePath, getVersionedCachePath } from './pluginLoader.js'

// Migration state to prevent running migration multiple times per session
let migrationCompleted = false

/**
 * Memoized cache of installed plugins data (V2 format)
 * Cleared by clearInstalledPluginsCache() when file is modified.
 * Prevents repeated filesystem reads within a single CLI session.
 */
let installedPluginsCacheV2: InstalledPluginsFileV2 | null = null

/**
 * Session-level snapshot of installed plugins at startup.
 * This is what the running session uses - it's NOT updated by background operations.
 * Background updates modify the disk file only.
 */
let inMemoryInstalledPlugins: InstalledPluginsFileV2 | null = null

const unreadableStates = new WeakSet<InstalledPluginsFileV2>()
const unreadableKeptName =
  /^installed_plugins\.unreadable\.\d{4}-\d{2}-\d{2}\.[0-9a-f]{12}\.kept$/
const setAsideName =
  /^installed_plugins\.set-aside\.\d{4}-\d{2}-\d{2}\.[0-9a-f]{12}\.json$/

type RegistryInspection = {
  data: InstalledPluginsFileV2
  unreadable: boolean
  refusal?: string
  setAside: Record<string, unknown>
}

function inspectRegistry(raw: {
  version: number
  data: unknown
}): RegistryInspection {
  const data: InstalledPluginsFileV2 = { version: 2, plugins: {} }
  const result: RegistryInspection = {
    data,
    unreadable: false,
    setAside: Object.create(null),
  }
  if (raw.version > 2) {
    result.refusal = `installed_plugins.json is in a format (version ${raw.version}) that this version of Claude Code does not know, so plugins cannot be changed from this version, and some may not load. Update Claude Code on this machine (claude update), or change plugins with the version of Claude Code that wrote ${getInstalledPluginsFilePath()}.`
    return result
  }
  if (raw.version !== 2) {
    const parsed = InstalledPluginsFileSchemaV1().safeParse(raw.data)
    if (parsed.success) result.data = migrateV1ToV2(parsed.data)
    else
      result.unreadable =
        raw.data !== null &&
        !(typeof raw.data === 'object' && Object.keys(raw.data).length === 0)
    return result
  }
  if (
    raw.data === null ||
    typeof raw.data !== 'object' ||
    !('plugins' in raw.data) ||
    raw.data.plugins === null ||
    typeof raw.data.plugins !== 'object' ||
    Array.isArray(raw.data.plugins)
  ) {
    result.unreadable =
      raw.data !== null &&
      !(typeof raw.data === 'object' && Object.keys(raw.data).length === 0)
    return result
  }
  const unparsed: string[] = []
  for (const [id, records] of Object.entries(raw.data.plugins)) {
    if (!PluginIdSchema().safeParse(id).success) {
      result.setAside[id] = records
      continue
    }
    if (!Array.isArray(records)) {
      unparsed.push(id)
      continue
    }
    const entries = records.map((record) =>
      PluginInstallationEntrySchema().safeParse(record),
    )
    if (entries.some((entry) => !entry.success)) unparsed.push(id)
    else
      data.plugins[id] = entries.flatMap((entry) =>
        entry.success ? [entry.data] : [],
      )
  }
  if (unparsed.length > 0) {
    const one = unparsed.length === 1
    const shown = unparsed
      .slice(0, 3)
      .map((id) => jsonStringify(id))
      .join(', ')
    const names =
      shown + (unparsed.length > 3 ? ` and ${unparsed.length - 3} more` : '')
    result.refusal = `installed_plugins.json holds ${one ? 'a record' : 'records'} under ${names} that this version of Claude Code cannot read, so plugins cannot be changed from this version, and some may not load. Update Claude Code on this machine (claude update); or uninstall ${one ? 'that plugin' : 'those plugins'} with the version of Claude Code that wrote ${one ? 'the record' : 'the records'}; or, if neither helps, delete ${one ? 'that record' : 'each of those records'} from ${getInstalledPluginsFilePath()} by hand, then restart or run /reload-plugins.`
  }
  return result
}

function parseRegistry(raw: {
  version: number
  data: unknown
}): InstalledPluginsFileV2 {
  const inspection = inspectRegistry(raw)
  if (inspection.refusal) throw new Error(inspection.refusal)
  if (inspection.unreadable)
    throw new Error('installed_plugins.json is not a list of plugins')
  return inspection.data
}

/** A future format or unrecognized record must be handled by its writer. */
export function getInstalledPluginsReadRefusal(): string | null {
  try {
    const raw = readInstalledPluginsFileRaw()
    return raw ? (inspectRegistry(raw).refusal ?? null) : null
  } catch {
    return null
  }
}

function recoveryFiles(pattern: RegExp): string[] {
  try {
    return getFsImplementation()
      .readdirSync(getPluginsDirectory())
      .filter((entry) => entry.isFile() && pattern.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .map((name) => join(getPluginsDirectory(), name))
  } catch {
    return []
  }
}

export function getUnreadableInstalledPluginsNote(): string | null {
  const paths = recoveryFiles(unreadableKeptName)
  return paths.length === 0
    ? null
    : `Note: installed_plugins.json could not be read and was rebuilt. What it held is kept for a while in ${paths.join(', ')}. Plugins it listed may need installing again; look there for what was recorded.`
}

export function getSetAsideInstalledPluginsNote(): string | null {
  const paths = recoveryFiles(setAsideName)
  return paths.length === 0
    ? null
    : `Note: install records under names that no version of Claude Code can use were removed from installed_plugins.json. Their copy is kept for a while in ${paths.join(', ')}. Nothing needs doing about these copies.`
}

/** Publish the complete file without following or truncating the target name. */
function atomicWriteRegistryFile(
  path: string,
  content: string | Buffer,
  mode?: number,
): void {
  const fs = getFsImplementation()
  const temporary = `${path}.tmp.${randomBytes(4).toString('hex')}`
  if (mode === undefined) {
    try {
      const stat = fs.lstatSync(path)
      if (stat.isFile()) mode = stat.mode & 0o777
    } catch (error) {
      if (!isENOENT(error)) throw error
    }
  }
  try {
    writeFileSync(temporary, content, {
      encoding: 'utf-8',
      flag: 'wx',
      flush: true,
      mode,
    })
    fs.renameSync(temporary, path)
  } catch (error) {
    try {
      fs.unlinkSync(temporary)
    } catch (cleanupError) {
      if (!isENOENT(cleanupError)) {
        logForDebugging(
          `Registry publication failed: ${errorMessage(error)}; temporary cleanup failed: ${errorMessage(cleanupError)}`,
          { level: 'error' },
        )
        throw new AggregateError(
          [error, cleanupError],
          'Plugin registry publication and cleanup failed',
        )
      }
    }
    throw error
  }
}

/** Official 2.1.292 only keeps a bounded, unchanged, plain file with one name. */
function readOwnRegistryBytes(expected: Buffer): Buffer | undefined {
  let fd: number | undefined
  try {
    const path = getInstalledPluginsFilePath()
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    const opened = fstatSync(fd, { bigint: true }),
      named = lstatSync(path, { bigint: true })
    if (
      !opened.isFile() ||
      !named.isFile() ||
      opened.nlink !== 1n ||
      named.nlink !== 1n ||
      opened.dev !== named.dev ||
      opened.ino !== named.ino ||
      [0n, -1n, (1n << 64n) - 1n, 1n << 64n].includes(opened.ino) ||
      opened.size > 16777216n
    )
      return
    const buffer = Buffer.allocUnsafe(Number(opened.size) + 1)
    let offset = 0
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, offset)
      if (count === 0) {
        const bytes = Buffer.from(buffer.subarray(0, offset))
        return bytes.equals(expected) ||
          bytes.toString('utf8') === expected.toString('utf8')
          ? bytes
          : undefined
      }
      offset += count
    }
  } catch {
    return
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch (error) {
        logForDebugging(
          `Registry backup read close failed: ${errorMessage(error)}`,
          { level: 'warn' },
        )
      }
    }
  }
}

function writeInstalledPluginsFile(data: InstalledPluginsFileV2): void {
  const fs = getFsImplementation(),
    path = getInstalledPluginsFilePath()
  let original: Buffer | undefined
  try {
    original = fs.readFileBytesSync(path)
  } catch (error) {
    if (!isENOENT(error))
      throw Object.assign(
        new Error(
          `installed_plugins.json was not changed: it could not be read first (${errorMessage(error)}), and a file that cannot be read is not replaced. Make it readable, then try again.`,
          { cause: error },
        ),
        { code: (error as NodeJS.ErrnoException).code },
      )
  }
  if (original !== undefined) {
    let inspection: RegistryInspection
    try {
      const raw = jsonParse(original.toString('utf8'))
      inspection = inspectRegistry({
        version: typeof raw?.version === 'number' ? raw.version : 1,
        data: raw,
      })
    } catch {
      inspection = {
        data: { version: 2, plugins: {} },
        unreadable: original.toString('utf8').trim() !== '',
        setAside: Object.create(null),
      }
    }
    if (inspection.refusal)
      throw new Error(
        `installed_plugins.json was not changed: ${inspection.refusal}`,
      )
    if (inspection.unreadable) {
      const bytes = readOwnRegistryBytes(original)
      if (bytes === undefined)
        logForDebugging(
          'installed_plugins.json could not be read at all, and its bytes are NOT kept: its name is not a plain file of its own (a symbolic link, a second name of another file, too large), or it changed while it was read; this write replaces only the name',
          { level: 'warn' },
        )
      else {
        const sha12 = createHash('sha256')
          .update(bytes)
          .digest('hex')
          .slice(0, 12)
        const kept = join(
          getPluginsDirectory(),
          `installed_plugins.unreadable.${new Date().toISOString().slice(0, 10)}.${sha12}.kept`,
        )
        try {
          atomicWriteRegistryFile(kept, bytes, 0o600)
        } catch (error) {
          throw Object.assign(
            new Error(
              `installed_plugins.json cannot be read, and it was not changed. Before it is rebuilt, its contents are kept in a file beside it, but that file (${kept}) could not be written: ${errorMessage(error)}. Free disk space or make the plugins folder writable, or move installed_plugins.json aside by hand, then try again.`,
              { cause: error },
            ),
            { code: (error as NodeJS.ErrnoException).code },
          )
        }
        logForDebugging(
          `installed_plugins.json could not be read at all (not JSON, or not a list of plugins): its bytes are kept in ${kept} before this write rebuilds it`,
          { level: 'warn' },
        )
      }
    }
    const ids = Object.keys(inspection.setAside).sort()
    if (ids.length > 0) {
      const setAside = Object.fromEntries(
        ids.map((id) => [id, inspection.setAside[id]]),
      )
      const content = jsonStringify(setAside, null, 2)
      const sha12 = createHash('sha256')
        .update(content)
        .digest('hex')
        .slice(0, 12)
      const kept = join(
        getPluginsDirectory(),
        `installed_plugins.set-aside.${new Date().toISOString().slice(0, 10)}.${sha12}.json`,
      )
      try {
        atomicWriteRegistryFile(kept, content, 0o600)
      } catch (error) {
        throw new Error(
          `installed_plugins.json was not changed: it holds records under names that no version of Claude Code can use; they are copied to a side file before they are removed, and that copy could not be written to ${kept} (${errorMessage(error)}). Make that path writable, or move what stands there away, and try again.`,
          { cause: error },
        )
      }
      logForDebugging(
        `installed_plugins.json: copied ${ids.length} set-aside record(s) to ${kept} before this write drops them from installed_plugins.json`,
        { level: 'warn' },
      )
    }
  }
  atomicWriteRegistryFile(path, jsonStringify(data, null, 2))
}

/**
 * Get the path to the installed_plugins.json file
 */
export function getInstalledPluginsFilePath(): string {
  return join(getPluginsDirectory(), 'installed_plugins.json')
}

/**
 * Get the path to the legacy installed_plugins_v2.json file.
 * Used only during migration to consolidate into single file.
 */
export function getInstalledPluginsV2FilePath(): string {
  return join(getPluginsDirectory(), 'installed_plugins_v2.json')
}

/**
 * Clear the installed plugins cache
 * Call this when the file is modified to force a reload
 *
 * Note: This also clears the in-memory session state (inMemoryInstalledPlugins).
 * In most cases, this is only called during initialization or testing.
 * For background updates, use updateInstallationPathOnDisk() which preserves
 * the in-memory state.
 */
export function clearInstalledPluginsCache(): void {
  installedPluginsCacheV2 = null
  inMemoryInstalledPlugins = null
  logForDebugging('Cleared installed plugins cache')
}

/**
 * Migrate to single plugin file format.
 *
 * This consolidates the V1/V2 dual-file system into a single file:
 * 1. If installed_plugins_v2.json exists: copy to installed_plugins.json (version=2), delete V2 file
 * 2. If only installed_plugins.json exists with version=1: convert to version=2 in-place
 * 3. Clean up legacy non-versioned cache directories
 *
 * This migration runs once per session at startup.
 */
export function migrateToSinglePluginFile(): void {
  if (migrationCompleted) {
    return
  }

  const fs = getFsImplementation()
  const mainFilePath = getInstalledPluginsFilePath()
  const v2FilePath = getInstalledPluginsV2FilePath()

  try {
    // Case 1: Validate and publish legacy V2 before removing its old name.
    try {
      const content = fs.readFileSync(v2FilePath, { encoding: 'utf-8' })
      const parsed = jsonParse(content)
      const data = parseRegistry({
        version: typeof parsed?.version === 'number' ? parsed.version : 1,
        data: parsed,
      })
      writeInstalledPluginsFile(data)
      fs.unlinkSync(v2FilePath)
      installedPluginsCacheV2 = null
      logForDebugging(
        `Renamed installed_plugins_v2.json to installed_plugins.json`,
      )
      // Clean up legacy cache directories
      const v2Data = loadInstalledPluginsV2()
      cleanupLegacyCache(v2Data)
      migrationCompleted = true
      return
    } catch (e) {
      if (!isENOENT(e)) throw e
    }

    // Case 2: v2 absent — try reading main; ENOENT = neither exists (case 3)
    let mainContent: string
    try {
      mainContent = fs.readFileSync(mainFilePath, { encoding: 'utf-8' })
    } catch (e) {
      if (!isENOENT(e)) throw e
      // Case 3: No file exists - nothing to migrate
      migrationCompleted = true
      return
    }

    const mainData = jsonParse(mainContent)
    const version = typeof mainData?.version === 'number' ? mainData.version : 1

    if (version === 1) {
      // Convert V1 to V2 format in-place
      const v1Data = InstalledPluginsFileSchemaV1().parse(mainData)
      const v2Data = migrateV1ToV2(v1Data)

      writeInstalledPluginsFile(v2Data)
      logForDebugging(
        `Converted installed_plugins.json from V1 to V2 format (${Object.keys(v1Data.plugins).length} plugins)`,
      )

      // Clean up legacy cache directories
      cleanupLegacyCache(v2Data)
    }
    // If version=2, already in correct format, no action needed

    migrationCompleted = true
  } catch (error) {
    const errorMsg = errorMessage(error)
    logForDebugging(`Failed to migrate plugin files: ${errorMsg}`, {
      level: 'error',
    })
    logError(toError(error))
    // Mark as completed to avoid retrying failed migration
    migrationCompleted = true
  }
}

/**
 * Clean up legacy non-versioned cache directories.
 *
 * Legacy cache structure: ~/.claude/plugins/cache/{plugin-name}/
 * Versioned cache structure: ~/.claude/plugins/cache/{marketplace}/{plugin}/{version}/
 *
 * This function removes legacy directories that are not referenced by any installation.
 */
function cleanupLegacyCache(v2Data: InstalledPluginsFileV2): void {
  if (unreadableStates.has(v2Data)) {
    logForDebugging(
      'Skipping legacy cache cleanup: installed_plugins.json could not be read, so which flat folders are still referenced is not known',
    )
    return
  }
  const fs = getFsImplementation()
  const cachePath = getPluginCachePath()
  try {
    // Collect all install paths that are referenced
    const referencedPaths = new Set<string>()
    for (const installations of Object.values(v2Data.plugins)) {
      for (const entry of installations) {
        referencedPaths.add(entry.installPath)
      }
    }

    // List top-level directories in cache
    const entries = fs.readdirSync(cachePath)

    for (const dirent of entries) {
      if (!dirent.isDirectory()) {
        continue
      }

      const entry = dirent.name
      const entryPath = join(cachePath, entry)

      // Check if this is a versioned cache (marketplace dir with plugin/version subdirs)
      // or a legacy cache (flat plugin directory)
      const subEntries = fs.readdirSync(entryPath)
      const hasVersionedStructure = subEntries.some((subDirent) => {
        if (!subDirent.isDirectory()) return false
        const subPath = join(entryPath, subDirent.name)
        // Check if subdir contains version directories (semver-like or hash)
        const versionEntries = fs.readdirSync(subPath)
        return versionEntries.some((vDirent) => vDirent.isDirectory())
      })

      if (hasVersionedStructure) {
        // This is a marketplace directory with versioned structure - skip
        continue
      }

      // This is a legacy flat cache directory
      // Check if it's referenced by any installation
      if (!referencedPaths.has(entryPath)) {
        // Not referenced - safe to delete
        fs.rmSync(entryPath, { recursive: true, force: true })
        logForDebugging(`Cleaned up legacy cache directory: ${entry}`)
      }
    }
  } catch (error) {
    const errorMsg = errorMessage(error)
    logForDebugging(`Failed to clean up legacy cache: ${errorMsg}`, {
      level: 'warn',
    })
  }
}

/**
 * Reset migration state (for testing)
 */
export function resetMigrationState(): void {
  migrationCompleted = false
}

/**
 * Read raw file data from installed_plugins.json
 * Returns null if file doesn't exist.
 * Throws error if file exists but can't be parsed.
 */
function readInstalledPluginsFileRaw(): {
  version: number
  data: unknown
} | null {
  const fs = getFsImplementation()
  const filePath = getInstalledPluginsFilePath()

  let fileContent: string
  try {
    fileContent = fs.readFileSync(filePath, { encoding: 'utf-8' })
  } catch (e) {
    if (isENOENT(e)) {
      return null
    }
    throw e
  }
  const data = jsonParse(fileContent)
  const version = typeof data?.version === 'number' ? data.version : 1
  return { version, data }
}

/**
 * Migrate V1 data to V2 format.
 * All V1 plugins are migrated to 'user' scope since V1 had no scope concept.
 */
function migrateV1ToV2(v1Data: InstalledPluginsFileV1): InstalledPluginsFileV2 {
  const v2Plugins: InstalledPluginsMapV2 = {}

  for (const [pluginId, plugin] of Object.entries(v1Data.plugins)) {
    // V2 format uses versioned cache path: ~/.claude/plugins/cache/{marketplace}/{plugin}/{version}
    // Compute it from pluginId and version instead of using the V1 installPath
    const versionedCachePath = getVersionedCachePath(pluginId, plugin.version)

    v2Plugins[pluginId] = [
      {
        scope: 'user', // Default all existing installs to user scope
        installPath: versionedCachePath,
        version: plugin.version,
        installedAt: plugin.installedAt,
        lastUpdated: plugin.lastUpdated,
        gitCommitSha: plugin.gitCommitSha,
      },
    ]
  }

  return { version: 2, plugins: v2Plugins }
}

/** Fresh read without migration writes or cached error-to-empty fallback. */
export function readInstalledPluginsForContractValidation(): InstalledPluginsFileV2 {
  const raw = readInstalledPluginsFileRaw()
  if (!raw) return { version: 2, plugins: {} }
  return raw.version === 2
    ? InstalledPluginsFileSchemaV2().parse(raw.data)
    : migrateV1ToV2(InstalledPluginsFileSchemaV1().parse(raw.data))
}

/**
 * Load installed plugins in V2 format.
 *
 * Reads from installed_plugins.json. If file has version=1,
 * converts to V2 format in memory.
 *
 * @returns V2 format data with array-per-plugin structure
 */
export function loadInstalledPluginsV2(): InstalledPluginsFileV2 {
  // Return cached V2 data if available
  if (installedPluginsCacheV2 !== null) {
    return installedPluginsCacheV2
  }

  const filePath = getInstalledPluginsFilePath()

  try {
    const rawData = readInstalledPluginsFileRaw()

    if (rawData) {
      const data = parseRegistry(rawData)
      installedPluginsCacheV2 = data
      logForDebugging(
        `Loaded ${Object.keys(data.plugins).length} installed plugins from ${filePath}`,
      )
      return data
    }

    // File doesn't exist - return empty V2
    logForDebugging(
      `installed_plugins.json doesn't exist, returning empty V2 object`,
    )
    installedPluginsCacheV2 = { version: 2, plugins: {} }
    return installedPluginsCacheV2
  } catch (error) {
    const errorMsg = errorMessage(error)
    logForDebugging(
      `Failed to load installed_plugins.json: ${errorMsg}. Starting with empty state.`,
      { level: 'error' },
    )
    logError(toError(error))

    installedPluginsCacheV2 = { version: 2, plugins: {} }
    unreadableStates.add(installedPluginsCacheV2)
    return installedPluginsCacheV2
  }
}

/**
 * Save installed plugins in V2 format to installed_plugins.json.
 * This is the single source of truth after V1/V2 consolidation.
 */
function saveInstalledPluginsV2(data: InstalledPluginsFileV2): void {
  const fs = getFsImplementation()
  const filePath = getInstalledPluginsFilePath()

  try {
    fs.mkdirSync(getPluginsDirectory())

    writeInstalledPluginsFile(data)

    // Update cache
    installedPluginsCacheV2 = data

    logForDebugging(
      `Saved ${Object.keys(data.plugins).length} installed plugins to ${filePath}`,
    )
  } catch (error) {
    const _errorMsg = errorMessage(error)
    logError(toError(error))
    throw error
  }
}

/**
 * Runs a read-modify-write of installed_plugins.json under a cross-process
 * lock, so that parallel CLIs (e.g. `plugin install` runs) don't drop each
 * other's entries.
 */
function withRegistryLock<T>(run: () => T): T {
  try {
    getFsImplementation().mkdirSync(getPluginsDirectory())
  } catch {
    // The lock then fails too and `run` goes ahead unlocked, as before.
  }
  return withLockSync(getInstalledPluginsFilePath(), run, reason =>
    logForDebugging(`installed_plugins.json write ran unlocked: ${reason}`),
  )
}

/**
 * Add or update a plugin installation entry at a specific scope.
 * Used for V2 format where each plugin has an array of installations.
 *
 * @param pluginId - Plugin ID in "plugin@marketplace" format
 * @param scope - Installation scope (managed/user/project/local)
 * @param installPath - Path to versioned plugin directory
 * @param metadata - Additional installation metadata
 * @param projectPath - Project path (required for project/local scopes)
 */
export function addPluginInstallation(
  pluginId: string,
  scope: PersistableScope,
  installPath: string,
  metadata: Partial<PluginInstallationEntry>,
  projectPath?: string,
): void {
  return withRegistryLock(() => {
    const data = loadInstalledPluginsFromDisk()

    // Get or create array for this plugin
    const installations = data.plugins[pluginId] || []

    // Find existing entry for this scope+projectPath
    const existingIndex = installations.findIndex(
      entry => entry.scope === scope && entry.projectPath === projectPath,
    )

    const newEntry: PluginInstallationEntry = {
      scope,
      installPath,
      version: metadata.version,
      installedAt: metadata.installedAt || new Date().toISOString(),
      lastUpdated: new Date().toISOString(),
      gitCommitSha: metadata.gitCommitSha,
      ...(projectPath && { projectPath }),
    }

    if (existingIndex >= 0) {
      installations[existingIndex] = newEntry
      logForDebugging(`Updated installation for ${pluginId} at scope ${scope}`)
    } else {
      installations.push(newEntry)
      logForDebugging(`Added installation for ${pluginId} at scope ${scope}`)
    }

    data.plugins[pluginId] = installations
    saveInstalledPluginsV2(data)
  })
}

/**
 * Remove a plugin installation entry from a specific scope.
 *
 * @param pluginId - Plugin ID in "plugin@marketplace" format
 * @param scope - Installation scope to remove
 * @param projectPath - Project path (for project/local scopes)
 */
export function removePluginInstallation(
  pluginId: string,
  scope: PersistableScope,
  projectPath?: string,
): void {
  return withRegistryLock(() => {
    const data = loadInstalledPluginsFromDisk()
    const installations = data.plugins[pluginId]

    if (!installations) {
      return
    }

    data.plugins[pluginId] = installations.filter(
      entry => !(entry.scope === scope && entry.projectPath === projectPath),
    )

    // Remove plugin entirely if no installations left
    if (data.plugins[pluginId].length === 0) {
      delete data.plugins[pluginId]
    }

    saveInstalledPluginsV2(data)
    logForDebugging(`Removed installation for ${pluginId} at scope ${scope}`)
  })
}

// =============================================================================
// In-Memory vs Disk State Management (for non-in-place updates)
// =============================================================================

/**
 * Get the in-memory installed plugins (session state).
 * This snapshot is loaded at startup and used for the entire session.
 * It is NOT updated by background operations.
 *
 * @returns V2 format data representing the session's view of installed plugins
 */
export function getInMemoryInstalledPlugins(): InstalledPluginsFileV2 {
  if (inMemoryInstalledPlugins === null) {
    inMemoryInstalledPlugins = loadInstalledPluginsV2()
  }
  return inMemoryInstalledPlugins
}

/**
 * Load installed plugins directly from disk, bypassing all caches.
 * Used by background updater to check for changes without affecting
 * the running session's view.
 *
 * @returns V2 format data read fresh from disk
 */
export function loadInstalledPluginsFromDisk(): InstalledPluginsFileV2 {
  try {
    // Read from main file
    const rawData = readInstalledPluginsFileRaw()

    if (rawData) {
      return parseRegistry(rawData)
    }

    return { version: 2, plugins: {} }
  } catch (error) {
    const errorMsg = errorMessage(error)
    logForDebugging(`Failed to load installed plugins from disk: ${errorMsg}`, {
      level: 'error',
    })
    const empty: InstalledPluginsFileV2 = { version: 2, plugins: {} }
    unreadableStates.add(empty)
    return empty
  }
}

/**
 * Update a plugin's install path on disk only, without modifying in-memory state.
 * Used by background updater to record new version on disk while session
 * continues using the old version.
 *
 * @param pluginId - Plugin ID in "plugin@marketplace" format
 * @param scope - Installation scope
 * @param projectPath - Project path (for project/local scopes)
 * @param newPath - New install path (to new version directory)
 * @param newVersion - New version string
 */
export function updateInstallationPathOnDisk(
  pluginId: string,
  scope: PersistableScope,
  projectPath: string | undefined,
  newPath: string,
  newVersion: string,
  gitCommitSha?: string,
  sourceCommand?: string,
  sourceProducerPath?: string,
): void {
  return withRegistryLock(() => {
    const diskData = loadInstalledPluginsFromDisk()
    const installations = diskData.plugins[pluginId]

    if (!installations) {
      logForDebugging(
        `Cannot update ${pluginId} on disk: plugin not found in installed plugins`,
      )
      return
    }

    const entry = installations.find(
      e => e.scope === scope && e.projectPath === projectPath,
    )

    if (entry) {
      entry.installPath = newPath
      entry.version = newVersion
      entry.lastUpdated = new Date().toISOString()
      if (gitCommitSha !== undefined) {
        entry.gitCommitSha = gitCommitSha
      }
      if (sourceCommand !== undefined) {
        entry.sourceCommand = sourceCommand
      }
      if (sourceProducerPath !== undefined) {
        entry.sourceProducerPath = sourceProducerPath
      }

      // Write to single file (V2 format with version=2)
      writeInstalledPluginsFile(diskData)

      // Clear cache since disk changed, but do NOT update inMemoryInstalledPlugins
      installedPluginsCacheV2 = null

      logForDebugging(
        `Updated ${pluginId} on disk to version ${newVersion} at ${newPath}`,
      )
    } else {
      logForDebugging(
        `Cannot update ${pluginId} on disk: no installation for scope ${scope}`,
      )
    }
    // Note: inMemoryInstalledPlugins is NOT updated
  })
}

/**
 * Check if there are pending updates (disk differs from memory).
 * This happens when background updater has downloaded new versions.
 *
 * @returns true if any plugin has a different install path on disk vs memory
 */
export function hasPendingUpdates(): boolean {
  const memoryState = getInMemoryInstalledPlugins()
  const diskState = loadInstalledPluginsFromDisk()

  for (const [pluginId, diskInstallations] of Object.entries(
    diskState.plugins,
  )) {
    const memoryInstallations = memoryState.plugins[pluginId]
    if (!memoryInstallations) continue

    for (const diskEntry of diskInstallations) {
      const memoryEntry = memoryInstallations.find(
        m =>
          m.scope === diskEntry.scope &&
          m.projectPath === diskEntry.projectPath,
      )
      if (memoryEntry && memoryEntry.installPath !== diskEntry.installPath) {
        return true // Disk has different version than memory
      }
    }
  }

  return false
}

/**
 * Get the count of pending updates (installations where disk differs from memory).
 *
 * @returns Number of installations with pending updates
 */
export function getPendingUpdateCount(): number {
  let count = 0
  const memoryState = getInMemoryInstalledPlugins()
  const diskState = loadInstalledPluginsFromDisk()

  for (const [pluginId, diskInstallations] of Object.entries(
    diskState.plugins,
  )) {
    const memoryInstallations = memoryState.plugins[pluginId]
    if (!memoryInstallations) continue

    for (const diskEntry of diskInstallations) {
      const memoryEntry = memoryInstallations.find(
        m =>
          m.scope === diskEntry.scope &&
          m.projectPath === diskEntry.projectPath,
      )
      if (memoryEntry && memoryEntry.installPath !== diskEntry.installPath) {
        count++
      }
    }
  }

  return count
}

/**
 * Get details about pending updates for display.
 *
 * @returns Array of objects with pluginId, scope, oldVersion, newVersion
 */
export function getPendingUpdatesDetails(): Array<{
  pluginId: string
  scope: string
  oldVersion: string
  newVersion: string
}> {
  const updates: Array<{
    pluginId: string
    scope: string
    oldVersion: string
    newVersion: string
  }> = []

  const memoryState = getInMemoryInstalledPlugins()
  const diskState = loadInstalledPluginsFromDisk()

  for (const [pluginId, diskInstallations] of Object.entries(
    diskState.plugins,
  )) {
    const memoryInstallations = memoryState.plugins[pluginId]
    if (!memoryInstallations) continue

    for (const diskEntry of diskInstallations) {
      const memoryEntry = memoryInstallations.find(
        m =>
          m.scope === diskEntry.scope &&
          m.projectPath === diskEntry.projectPath,
      )
      if (memoryEntry && memoryEntry.installPath !== diskEntry.installPath) {
        updates.push({
          pluginId,
          scope: diskEntry.scope,
          oldVersion: memoryEntry.version || 'unknown',
          newVersion: diskEntry.version || 'unknown',
        })
      }
    }
  }

  return updates
}

/**
 * Reset the in-memory session state.
 * This should only be called at startup or for testing.
 */
export function resetInMemoryState(): void {
  inMemoryInstalledPlugins = null
}

/**
 * Initialize the versioned plugins system.
 * This triggers V1→V2 migration and initializes the in-memory session state.
 *
 * This should be called early during startup in all modes (REPL and headless).
 *
 * @returns Promise that resolves when initialization is complete
 */
export async function initializeVersionedPlugins(): Promise<void> {
  // Step 1: Migrate to single file format (consolidates V1/V2 files, cleans up legacy cache)
  migrateToSinglePluginFile()

  // Step 2: Sync enabledPlugins from settings.json to installed_plugins.json
  // This must complete before CLI exits (especially in headless mode)
  try {
    await migrateFromEnabledPlugins()
  } catch (error) {
    logError(error)
  }

  // Step 3: Initialize in-memory session state
  // Calling getInMemoryInstalledPlugins triggers:
  // 1. Loading from disk
  // 2. Caching in inMemoryInstalledPlugins for session state
  const data = getInMemoryInstalledPlugins()
  logForDebugging(
    `Initialized versioned plugins system with ${Object.keys(data.plugins).length} plugins`,
  )
}

/**
 * Remove all plugin entries belonging to a specific marketplace from installed_plugins.json.
 *
 * Loads V2 data once, finds all plugin IDs matching the `@{marketplaceName}` suffix,
 * collects their install paths, removes the entries, and saves once.
 *
 * @param marketplaceName - The marketplace name (matched against `@{name}` suffix)
 * @returns orphanedPaths (for markPluginVersionOrphaned) and removedPluginIds
 *   (for deletePluginOptions) from the removed entries
 */
export function removeAllPluginsForMarketplace(marketplaceName: string): {
  orphanedPaths: string[]
  removedPluginIds: string[]
} {
  if (!marketplaceName) {
    return { orphanedPaths: [], removedPluginIds: [] }
  }

  const data = loadInstalledPluginsFromDisk()
  const suffix = `@${marketplaceName}`
  const orphanedPaths = new Set<string>()
  const removedPluginIds: string[] = []

  for (const pluginId of Object.keys(data.plugins)) {
    if (!pluginId.endsWith(suffix)) {
      continue
    }

    for (const entry of data.plugins[pluginId] ?? []) {
      if (entry.installPath) {
        orphanedPaths.add(entry.installPath)
      }
    }

    delete data.plugins[pluginId]
    removedPluginIds.push(pluginId)
    logForDebugging(
      `Removed installed plugin for marketplace removal: ${pluginId}`,
    )
  }

  if (removedPluginIds.length > 0) {
    saveInstalledPluginsV2(data)
  }

  return { orphanedPaths: Array.from(orphanedPaths), removedPluginIds }
}

/**
 * Drop the install records of plugins a marketplace renamed, keeping managed
 * ones, as official 2.1.329 does; the new name installs on its own.
 */
export function removeRenamedPluginInstallations(
  renames: readonly { oldId: string }[],
): void {
  const data = loadInstalledPluginsFromDisk()
  let changed = false
  for (const { oldId } of renames) {
    const entries = data.plugins[oldId]
    if (!entries) continue
    const managed = entries.filter(entry => entry.scope === 'managed')
    if (managed.length === entries.length) continue
    if (managed.length > 0) data.plugins[oldId] = managed
    else delete data.plugins[oldId]
    changed = true
  }
  if (changed) saveInstalledPluginsV2(data)
}

/**
 * Predicate: is this installation relevant to the current project context?
 *
 * V2 installed_plugins.json may contain project-scoped entries from OTHER
 * projects (a single user-level file tracks all scopes). Callers asking
 * "is this plugin installed" almost always mean "installed in a way that's
 * active here" — not "installed anywhere on this machine". See #29608:
 * DiscoverPlugins.tsx was hiding plugins that were only installed in an
 * unrelated project.
 *
 * - user/managed scopes: always relevant (global)
 * - project/local scopes: only if projectPath matches the current project
 *
 * getOriginalCwd() (not getCwd()) because "current project" is where Claude
 * Code was launched from, not wherever the working directory has drifted to.
 */
export function isInstallationRelevantToCurrentProject(
  inst: PluginInstallationEntry,
): boolean {
  return withRegistryLock(() => {
    return (
      inst.scope === 'user' ||
      inst.scope === 'managed' ||
      inst.projectPath === getOriginalCwd()
    )
  })
}

/**
 * Check if a plugin is installed in a way relevant to the current project.
 *
 * @param pluginId - Plugin ID in "plugin@marketplace" format
 * @returns True if the plugin has a user/managed-scoped installation, OR a
 *   project/local-scoped installation whose projectPath matches the current
 *   project. Returns false for plugins only installed in other projects.
 */
export function isPluginInstalled(pluginId: string): boolean {
  const v2Data = loadInstalledPluginsV2()
  const installations = v2Data.plugins[pluginId]
  if (!installations || installations.length === 0) {
    return false
  }
  if (!installations.some(isInstallationRelevantToCurrentProject)) {
    return false
  }
  // Plugins are loaded from settings.enabledPlugins
  // If settings.enabledPlugins and installed_plugins.json diverge
  // (via settings.json clobber), return false
  return getSettings_DEPRECATED().enabledPlugins?.[pluginId] !== undefined
}

/**
 * True only if the plugin has a USER or MANAGED scope installation.
 *
 * Use this in UI flows that decide whether to offer installation at all.
 * A user/managed-scope install means the plugin is available everywhere —
 * there's nothing the user can add. A project/local-scope install means the
 * user might still want to install at user scope to make it global.
 *
 * gh-29997 / gh-29240 / gh-29392: the browse UI was blocking on
 * isPluginInstalled() which returns true for project-scope installs,
 * preventing users from adding a user-scope entry for the same plugin.
 * The backend (installPluginOp → addInstalledPlugin) already supports
 * multiple scope entries per plugin — only the UI gate was wrong.
 *
 * @param pluginId - Plugin ID in "plugin@marketplace" format
 */
export function isPluginGloballyInstalled(pluginId: string): boolean {
  const v2Data = loadInstalledPluginsV2()
  const installations = v2Data.plugins[pluginId]
  if (!installations || installations.length === 0) {
    return false
  }
  const hasGlobalEntry = installations.some(
    entry => entry.scope === 'user' || entry.scope === 'managed',
  )
  if (!hasGlobalEntry) return false
  // Same settings divergence guard as isPluginInstalled — if enabledPlugins
  // was clobbered, treat as not-installed so the user can re-enable.
  return getSettings_DEPRECATED().enabledPlugins?.[pluginId] !== undefined
}

/**
 * Add or update a plugin's installation metadata
 *
 * Implements double-write: updates both V1 and V2 files.
 *
 * @param pluginId - Plugin ID in "plugin@marketplace" format
 * @param metadata - Installation metadata
 * @param scope - Installation scope (defaults to 'user' for backward compatibility)
 * @param projectPath - Project path (for project/local scopes)
 */
export function addInstalledPlugin(
  pluginId: string,
  metadata: InstalledPlugin,
  scope: PersistableScope = 'user',
  projectPath?: string,
  // Installed because another plugin depends on it. An installation the user
  // asked for by name stays a manual one.
  asDependency = false,
): void {
  return withRegistryLock(() => {
    const v2Data = loadInstalledPluginsFromDisk()
    const previous = v2Data.plugins[pluginId]?.find(
      entry => entry.scope === scope && entry.projectPath === projectPath,
    )
    const v2Entry: PluginInstallationEntry = {
      scope,
      installPath: metadata.installPath,
      version: metadata.version,
      installedAt: metadata.installedAt,
      lastUpdated: metadata.lastUpdated,
      gitCommitSha: metadata.gitCommitSha,
      ...(metadata.sourceCommand && { sourceCommand: metadata.sourceCommand }),
      ...(metadata.sourceProducerPath && {
        sourceProducerPath: metadata.sourceProducerPath,
      }),
      ...(projectPath && { projectPath }),
      ...(asDependency && (!previous || previous.auto === true) && { auto: true }),
    }

    // Get or create array for this plugin (preserves other scope installations)
    const installations = v2Data.plugins[pluginId] || []

    // Find existing entry for this scope+projectPath
    const existingIndex = installations.findIndex(
      entry => entry.scope === scope && entry.projectPath === projectPath,
    )

    const isUpdate = existingIndex >= 0
    if (isUpdate) {
      installations[existingIndex] = v2Entry
    } else {
      installations.push(v2Entry)
    }

    v2Data.plugins[pluginId] = installations
    saveInstalledPluginsV2(v2Data)

    logForDebugging(
      `${isUpdate ? 'Updated' : 'Added'} installed plugin: ${pluginId} (scope: ${scope})`,
    )
  })
}

/**
 * Mark an auto-installed dependency as one the user asked for by name.
 * Returns whether the record changed; the rest of the record is kept.
 */
export function markPluginInstallationManual(
  pluginId: string,
  scope: PersistableScope,
  projectPath?: string,
): boolean {
  return withRegistryLock(() => {
    const v2Data = loadInstalledPluginsFromDisk()
    const entry = v2Data.plugins[pluginId]?.find(
      inst => inst.scope === scope && inst.projectPath === projectPath,
    )
    if (entry?.auto !== true) return false
    delete entry.auto
    saveInstalledPluginsV2(v2Data)
    return true
  })
}

/**
 * Remove a plugin from the installed plugins registry
 * This should be called when a plugin is uninstalled.
 *
 * Note: This function only updates the registry file. To fully uninstall,
 * call deletePluginCache() afterward to remove the physical files.
 *
 * @param pluginId - Plugin ID in "plugin@marketplace" format
 * @returns The removed plugin metadata, or undefined if it wasn't installed
 */
export function removeInstalledPlugin(
  pluginId: string,
): InstalledPlugin | undefined {
  return withRegistryLock(() => {
    const v2Data = loadInstalledPluginsFromDisk()
    const installations = v2Data.plugins[pluginId]

    if (!installations || installations.length === 0) {
      return undefined
    }

    // Extract V1-compatible metadata from first installation for return value
    const firstInstall = installations[0]
    const metadata: InstalledPlugin | undefined = firstInstall
      ? {
          version: firstInstall.version || 'unknown',
          installedAt: firstInstall.installedAt || new Date().toISOString(),
          lastUpdated: firstInstall.lastUpdated,
          installPath: firstInstall.installPath,
          gitCommitSha: firstInstall.gitCommitSha,
        }
      : undefined

    delete v2Data.plugins[pluginId]
    saveInstalledPluginsV2(v2Data)

    logForDebugging(`Removed installed plugin: ${pluginId}`)

    return metadata
  })
}

/**
 * Delete a plugin's cache directory
 * This physically removes the plugin files from disk
 *
 * @param installPath - Absolute path to the plugin's cache directory
 */
/**
 * Export getGitCommitSha for use by pluginInstallationHelpers
 */
export { getGitCommitSha }

export function deletePluginCache(installPath: string): void {
  const fs = getFsImplementation()

  try {
    fs.rmSync(installPath, { recursive: true, force: true })
    logForDebugging(`Deleted plugin cache at ${installPath}`)

    // Clean up empty parent plugin directory (cache/{marketplace}/{plugin})
    // Versioned paths have structure: cache/{marketplace}/{plugin}/{version}
    const cachePath = getPluginCachePath()
    if (installPath.includes('/cache/') && installPath.startsWith(cachePath)) {
      const pluginDir = dirname(installPath) // e.g., cache/{marketplace}/{plugin}
      if (pluginDir !== cachePath && pluginDir.startsWith(cachePath)) {
        try {
          const contents = fs.readdirSync(pluginDir)
          if (contents.length === 0) {
            fs.rmdirSync(pluginDir)
            logForDebugging(`Deleted empty plugin directory at ${pluginDir}`)
          }
        } catch {
          // Parent dir doesn't exist or isn't readable — skip cleanup
        }
      }
    }
  } catch (error) {
    const errorMsg = errorMessage(error)
    logError(toError(error))
    throw new Error(
      `Failed to delete plugin cache at ${installPath}: ${errorMsg}`,
    )
  }
}

/**
 * Get the git commit SHA from a git repository directory
 * Returns undefined if not a git repo or if operation fails
 */
async function getGitCommitSha(dirPath: string): Promise<string | undefined> {
  const sha = await getHeadForDir(dirPath)
  return sha ?? undefined
}

/**
 * Try to read version from plugin manifest
 */
function getPluginVersionFromManifest(
  pluginCachePath: string,
  pluginId: string,
): string {
  const fs = getFsImplementation()
  const manifestPath = join(pluginCachePath, '.claude-plugin', 'plugin.json')

  try {
    const manifestContent = fs.readFileSync(manifestPath, { encoding: 'utf-8' })
    const manifest = jsonParse(manifestContent)
    return manifest.version || 'unknown'
  } catch {
    logForDebugging(`Could not read version from manifest for ${pluginId}`)
    return 'unknown'
  }
}

/**
 * Sync installed_plugins.json with enabledPlugins from settings
 *
 * Checks the schema version and only updates if:
 * - File doesn't exist (version 0 → current)
 * - Schema version is outdated (old version → current)
 * - New plugins appear in enabledPlugins
 *
 * This version-based approach makes it easy to add new fields in the future:
 * 1. Increment CURRENT_SCHEMA_VERSION
 * 2. Add migration logic for the new version
 * 3. File is automatically updated on next startup
 *
 * For each plugin in enabledPlugins that's not in installed_plugins.json:
 * - Queries marketplace to get actual install path
 * - Extracts version from manifest if available
 * - Captures git commit SHA for git-based plugins
 *
 * Being present in enabledPlugins (whether true or false) indicates the plugin
 * has been installed. The enabled/disabled state remains in settings.json.
 */
export async function migrateFromEnabledPlugins(): Promise<void> {
  // Use merged settings for shouldSkipSync check
  const settings = getSettings_DEPRECATED()
  const enabledPlugins = settings.enabledPlugins || {}

  // No plugins in settings = nothing to sync
  if (Object.keys(enabledPlugins).length === 0) {
    return
  }

  // Check if main file exists and has V2 format
  const rawFileData = readInstalledPluginsFileRaw()
  const fileExists = rawFileData !== null
  const isV2Format = fileExists && rawFileData?.version === 2

  // If file exists with V2 format, check if we can skip the expensive migration
  if (isV2Format && rawFileData) {
    // Check if all plugins from settings already exist
    // (The expensive getPluginById/getGitCommitSha only runs for missing plugins)
    const existingData = InstalledPluginsFileSchemaV2().safeParse(
      rawFileData.data,
    )

    if (existingData?.success) {
      const plugins = existingData.data.plugins
      const allPluginsExist = Object.keys(enabledPlugins)
        .filter(id => id.includes('@'))
        .every(id => {
          const installations = plugins[id]
          return installations && installations.length > 0
        })

      if (allPluginsExist) {
        logForDebugging('All plugins already exist, skipping migration')
        return
      }
    }
  }

  logForDebugging(
    fileExists
      ? 'Syncing installed_plugins.json with enabledPlugins from all settings.json files'
      : 'Creating installed_plugins.json from settings.json files',
  )

  const now = new Date().toISOString()
  const projectPath = getOriginalCwd()

  // Step 1: Build a map of pluginId -> scope from all settings.json files
  // Settings.json is the source of truth for scope
  const pluginScopeFromSettings = new Map<
    string,
    {
      scope: 'user' | 'project' | 'local'
      projectPath: string | undefined
    }
  >()

  // Iterate through each editable settings source (order matters: user first)
  const settingSources: EditableSettingSource[] = [
    'userSettings',
    'projectSettings',
    'localSettings',
  ]

  for (const source of settingSources) {
    const sourceSettings = getSettingsForSource(source)
    const sourceEnabledPlugins = sourceSettings?.enabledPlugins || {}

    for (const pluginId of Object.keys(sourceEnabledPlugins)) {
      // Skip non-standard plugin IDs
      if (!pluginId.includes('@')) continue

      // Settings.json is source of truth - always update scope
      // Use the most specific scope (last one wins: local > project > user)
      const scope = settingSourceToScope(source)
      pluginScopeFromSettings.set(pluginId, {
        scope,
        projectPath: scope === 'user' ? undefined : projectPath,
      })
    }
  }

  // Step 2: Start with existing data (or start empty if no file exists)
  let v2Plugins: InstalledPluginsMapV2 = {}

  if (fileExists) {
    // File exists - load existing data
    const existingData = loadInstalledPluginsV2()
    v2Plugins = { ...existingData.plugins }
  }

  // Step 3: Update V2 scopes based on settings.json (settings is source of truth)
  let updatedCount = 0
  let addedCount = 0

  for (const [pluginId, scopeInfo] of pluginScopeFromSettings) {
    const existingInstallations = v2Plugins[pluginId]

    if (existingInstallations && existingInstallations.length > 0) {
      // Plugin exists in V2 - update scope if different (settings is source of truth)
      const existingEntry = existingInstallations[0]
      if (
        existingEntry &&
        (existingEntry.scope !== scopeInfo.scope ||
          existingEntry.projectPath !== scopeInfo.projectPath)
      ) {
        existingEntry.scope = scopeInfo.scope
        if (scopeInfo.projectPath) {
          existingEntry.projectPath = scopeInfo.projectPath
        } else {
          delete existingEntry.projectPath
        }
        existingEntry.lastUpdated = now
        updatedCount++
        logForDebugging(
          `Updated ${pluginId} scope to ${scopeInfo.scope} (settings.json is source of truth)`,
        )
      }
    } else {
      // Plugin not in V2 - try to add it by looking up in marketplace
      const { name: pluginName, marketplace } = parsePluginIdentifier(pluginId)

      if (!pluginName || !marketplace) {
        continue
      }

      try {
        logForDebugging(
          `Looking up plugin ${pluginId} in marketplace ${marketplace}`,
        )
        const pluginInfo = await getPluginById(pluginId)
        if (!pluginInfo) {
          logForDebugging(
            `Plugin ${pluginId} not found in any marketplace, skipping`,
          )
          continue
        }

        const { entry, marketplaceInstallLocation } = pluginInfo

        let installPath: string
        let version = 'unknown'
        let gitCommitSha: string | undefined = undefined

        if (typeof entry.source === 'string') {
          // Throws for a source outside the marketplace; caught below.
          installPath = validatePathWithinBase(
            marketplaceInstallLocation,
            entry.source,
          )
          version = getPluginVersionFromManifest(installPath, pluginId)
          gitCommitSha = await getGitCommitSha(installPath)
        } else {
          const cachePath = getPluginCachePath()
          const sanitizedName = pluginName.replace(/[^a-zA-Z0-9-_]/g, '-')
          const pluginCachePath = join(cachePath, sanitizedName)

          // Read the cache directory directly — readdir is the first real
          // operation, not a pre-check. Its ENOENT tells us the cache
          // doesn't exist; its result gates the manifest read below.
          // Not a TOCTOU — downstream operations handle ENOENT gracefully,
          // so a race (dir removed between readdir and read) degrades to
          // version='unknown', not a crash.
          let dirEntries: string[]
          try {
            dirEntries = (
              await getFsImplementation().readdir(pluginCachePath)
            ).map(e => (typeof e === 'string' ? e : e.name))
          } catch (e) {
            if (!isENOENT(e)) throw e
            logForDebugging(
              `External plugin ${pluginId} not in cache, skipping`,
            )
            continue
          }

          installPath = pluginCachePath

          // Only read manifest if the .claude-plugin dir is present
          if (dirEntries.includes('.claude-plugin')) {
            version = getPluginVersionFromManifest(pluginCachePath, pluginId)
          }

          gitCommitSha = await getGitCommitSha(pluginCachePath)
        }

        if (version === 'unknown' && entry.version) {
          version = entry.version
        }
        if (version === 'unknown' && gitCommitSha) {
          version = gitCommitSha.substring(0, 12)
        }

        v2Plugins[pluginId] = [
          {
            scope: scopeInfo.scope,
            installPath: getVersionedCachePath(pluginId, version),
            version,
            installedAt: now,
            lastUpdated: now,
            gitCommitSha,
            ...(scopeInfo.projectPath && {
              projectPath: scopeInfo.projectPath,
            }),
          },
        ]

        addedCount++
        logForDebugging(`Added ${pluginId} with scope ${scopeInfo.scope}`)
      } catch (error) {
        logForDebugging(`Failed to add plugin ${pluginId}: ${error}`)
      }
    }
  }

  // Step 4: Save to single file (V2 format)
  if (!fileExists || updatedCount > 0 || addedCount > 0) {
    const v2Data: InstalledPluginsFileV2 = { version: 2, plugins: v2Plugins }
    saveInstalledPluginsV2(v2Data)
    logForDebugging(
      `Sync completed: ${addedCount} added, ${updatedCount} updated in installed_plugins.json`,
    )
  }
}
