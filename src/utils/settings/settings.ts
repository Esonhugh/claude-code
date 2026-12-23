import { feature } from 'bun:bundle'
import get from 'lodash-es/get.js'
import mergeWith from 'lodash-es/mergeWith.js'
import set from 'lodash-es/set.js'
import { dirname, join, resolve } from 'path'
import { z } from 'zod/v4'
import {
  getFlagSettingsInline,
  getFlagSettingsPath,
  getOriginalCwd,
  getParentManagedSettings,
  getProjectConfigRoot,
  getUseCoworkPlugins,
} from '../../bootstrap/state.js'
import { getRemoteManagedSettingsSyncFromCache, isRemoteManagedSettingsVerified } from '../../services/remoteManagedSettings/syncCacheState.js'
import { uniq } from '../array.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import { logForDebugging } from '../debug.js'
import { logForDiagnosticsNoPII } from '../diagLogs.js'
import { getClaudeConfigHomeDir, isEnvTruthy } from '../envUtils.js'
import { getErrnoCode, isENOENT } from '../errors.js'
import { writeFileSyncAndFlush_DEPRECATED } from '../file.js'
import { readFileSync } from '../fileRead.js'
import { getFsImplementation, safeResolvePath } from '../fsOperations.js'
import { addFileGlobRuleToGitignore } from '../git/gitignore.js'
import { safeParseJSON } from '../json.js'
import { logError } from '../log.js'
import { withLockSync } from '../lockfile.js'
import { getPlatform } from '../platform.js'
import { APP_SETTINGS_PROFILES, getSettingsProfileDir, seedSettingsProfileFile } from '../settingsProfile.js'
import { clone, jsonStringify } from '../slowOperations.js'
import { profileCheckpoint } from '../startupProfiler.js'
import {
  type EditableSettingSource,
  getEnabledSettingSources,
  type SettingSource,
} from './constants.js'
import { markInternalWrite, settingsContentIdentity } from './internalWrites.js'
import {
  getManagedFilePath,
  getManagedSettingsDropInDir,
} from './managedPath.js'
import { getHkcuSettings, getMdmSettings } from './mdm/settings.js'
import {
  acceptSettingsFile,
  areOutsideEditsReviewed,
  getCachedParsedFile,
  getCachedSettingsForSource,
  getPluginSettingsBase,
  getSessionSettingsCache,
  isBlockedSettingsCandidate,
  isSettingsFileRetained,
  type ParsedSettings,
  resetSettingsCache,
  retainSettingsSnapshot,
  setCachedParsedFile,
  setCachedSettingsForSource,
  setSessionSettingsCache,
} from './settingsCache.js'
import { type SettingsJson, SettingsSchema } from './types.js'
import {
  filterInvalidHooks,
  filterInvalidPermissionRules,
  filterInvalidVersionNumber,
  formatZodError,
  type SettingsWithErrors,
  type ValidationError,
} from './validation.js'
import { isAnt } from 'src/utils/userType.js'
import { DEFAULT_CLIENT_VERSIONS } from '../../constants/clientVersions.js'


/**
 * Get the path to the managed settings file based on the current platform
 */
function getManagedSettingsFilePath(): string {
  return join(getManagedFilePath(), 'managed-settings.json')
}

/**
 * Load file-based managed settings: managed-settings.json + managed-settings.d/*.json.
 *
 * managed-settings.json is merged first (lowest precedence / base), then drop-in
 * files are sorted alphabetically and merged on top (higher precedence, later
 * files win). This matches the systemd/sudoers drop-in convention: the base
 * file provides defaults, drop-ins customize. Separate teams can ship
 * independent policy fragments (e.g. 10-otel.json, 20-security.json) without
 * coordinating edits to a single admin-owned file.
 *
 * Exported for testing.
 */
export function loadManagedFileSettings(): {
  settings: SettingsJson | null
  errors: ValidationError[]
} {
  const errors: ValidationError[] = []
  let merged: SettingsJson = {}
  let found = false

  const { settings, errors: baseErrors } = parseSettingsFile(
    getManagedSettingsFilePath(),
  )
  errors.push(...baseErrors)
  if (settings && Object.keys(settings).length > 0) {
    merged = mergeWith(merged, settings, settingsMergeCustomizer)
    found = true
  }

  const dropInDir = getManagedSettingsDropInDir()
  try {
    const entries = getFsImplementation()
      .readdirSync(dropInDir)
      .filter(
        d =>
          (d.isFile() || d.isSymbolicLink()) &&
          d.name.endsWith('.json') &&
          !d.name.startsWith('.'),
      )
      .map(d => d.name)
      .sort()
    for (const name of entries) {
      const { settings, errors: fileErrors } = parseSettingsFile(
        join(dropInDir, name),
      )
      errors.push(...fileErrors)
      if (settings && Object.keys(settings).length > 0) {
        merged = mergeWith(merged, settings, settingsMergeCustomizer)
        found = true
      }
    }
  } catch (e) {
    const code = getErrnoCode(e)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      logError(e)
      errors.push({
        file: dropInDir,
        path: '',
        message: `Failed to read managed settings directory: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
  }

  return { settings: found ? merged : null, errors }
}

/**
 * Check which file-based managed settings sources are present.
 * Used by /status to show "(file)", "(drop-ins)", or "(file + drop-ins)".
 */
export function getManagedFileSettingsPresence(): {
  hasBase: boolean
  hasDropIns: boolean
} {
  const { settings: base } = parseSettingsFile(getManagedSettingsFilePath())
  const hasBase = !!base && Object.keys(base).length > 0

  let hasDropIns = false
  const dropInDir = getManagedSettingsDropInDir()
  try {
    hasDropIns = getFsImplementation()
      .readdirSync(dropInDir)
      .some(
        d =>
          (d.isFile() || d.isSymbolicLink()) &&
          d.name.endsWith('.json') &&
          !d.name.startsWith('.'),
      )
  } catch {
    // dir doesn't exist
  }

  return { hasBase, hasDropIns }
}

/**
 * Handles file system errors appropriately
 * @param error The error to handle
 * @param path The file path that caused the error
 */
function handleFileSystemError(error: unknown, path: string): void {
  if (
    typeof error === 'object' &&
    error &&
    'code' in error &&
    error.code === 'ENOENT'
  ) {
    logForDebugging(
      `Broken symlink or missing file encountered for settings.json at path: ${path}`,
    )
  } else {
    logError(error)
  }
}

/**
 * Parses a settings file into a structured format
 * @param path The path to the permissions file
 * @param source The source of the settings (optional, for error reporting)
 * @returns Parsed settings data and validation errors
 */
export function parseSettingsFile(path: string): {
  settings: SettingsJson | null
  errors: ValidationError[]
} {
  const cached = getCachedParsedFile(path)
  if (cached) {
    // Clone so callers (e.g. mergeWith in getSettingsForSourceUncached,
    // updateSettingsForSource) can't mutate the cached entry.
    return {
      settings: cached.settings ? clone(cached.settings) : null,
      errors: cached.errors,
    }
  }
  let result: ParsedSettings
  try {
    result = readSettingsFile(path)
  } catch (error) {
    return {
      settings: null,
      errors: [
        {
          file: path,
          path: '',
          message: `Failed to read settings file: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    }
  }
  setCachedParsedFile(path, result)
  // Clone the first return too — the caller may mutate before
  // another caller reads the same cache entry.
  return {
    settings: result.settings ? clone(result.settings) : null,
    errors: result.errors,
  }
}

/** Read and validate a candidate without publishing it into the effective cache. */
export function readSettingsFile(
  path: string,
  writtenBytes?: Buffer,
): ParsedSettings {
  let identity: string | null = null
  try {
    const fs = getFsImplementation()
    const { resolvedPath } = safeResolvePath(fs, path)
    const bytes = writtenBytes ?? fs.readFileBytesSync(resolvedPath)
    identity = settingsContentIdentity(bytes)
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8'
    const content = bytes.toString(encoding).replaceAll('\r\n', '\n')

    if (content.trim() === '') {
      return { settings: {}, errors: [], identity }
    }

    // The filters below edit the object in place; clone it so the shared JSON
    // parse cache keeps the original and a re-read reports the same warnings.
    const data = clone(safeParseJSON(content, false))

    // Filter invalid permission rules before schema validation so one bad
    // rule doesn't cause the entire settings file to be rejected.
    const ruleWarnings = [
      ...filterInvalidPermissionRules(data, path),
      ...filterInvalidHooks(data, path),
      ...filterInvalidVersionNumber(data, path),
    ].map(warning => ({ ...warning, severity: 'warning' as const }))

    const result = SettingsSchema().safeParse(data)

    if (!result.success) {
      const errors = formatZodError(result.error, path)
      return { settings: null, errors: [...ruleWarnings, ...errors], identity }
    }

    return { settings: result.data, errors: ruleWarnings, identity }
  } catch (error) {
    handleFileSystemError(error, path)
    if (!isENOENT(error)) throw error
    return { settings: null, errors: [], identity }
  }
}

/**
 * Get the absolute path to the associated file root for a given settings source
 * (e.g. for $PROJ_DIR/.claude/settings.json, returns $PROJ_DIR)
 * @param source The source of the settings
 * @returns The root path of the settings file
 */
export function getSettingsRootPathForSource(source: SettingSource): string {
  switch (source) {
    case 'userSettings':
      return resolve(getClaudeConfigHomeDir())
    case 'policySettings':
      return resolve(getOriginalCwd())
    case 'projectSettings':
    case 'localSettings': {
      return resolve(getProjectConfigRoot() ?? getOriginalCwd())
    }
    case 'flagSettings': {
      const path = getFlagSettingsPath()
      return path ? dirname(resolve(path)) : resolve(getOriginalCwd())
    }
  }
}

/**
 * Get the user settings filename based on cowork mode.
 * Returns 'cowork_settings.json' when in cowork mode, 'settings.json' otherwise.
 *
 * Priority:
 * 1. Session state (set by CLI flag --cowork)
 * 2. Environment variable CLAUDE_CODE_USE_COWORK_PLUGINS
 * 3. Default: 'settings.json'
 */
function getUserSettingsFilePath(): string {
  if (
    getUseCoworkPlugins() ||
    isEnvTruthy(process.env.CLAUDE_CODE_USE_COWORK_PLUGINS)
  ) {
    return 'cowork_settings.json'
  }
  return 'settings.json'
}

/**
 * Under a settings profile, the user settings.json the terminal CLI reads.
 * Still guarded like a settings file: a write to it lands in every CLI session.
 */
export function getSharedUserSettingsFilePath(): string | undefined {
  if (!getSettingsProfileDir()) return undefined
  return join(getSettingsRootPathForSource('userSettings'), getUserSettingsFilePath())
}

/**
 * The user settings files of the other apps: the terminal CLI's shared file
 * and the `web` and `desktop` profiles' copies, less the one this process
 * reads. Only files that exist.
 */
export function getOtherAppUserSettingsFilePaths(): string[] {
  const root = getSettingsRootPathForSource('userSettings')
  const name = getUserSettingsFilePath()
  const own = resolve(getSettingsFilePathForSource('userSettings')!)
  return uniq([join(root, name), ...APP_SETTINGS_PROFILES.map(profile => join(root, profile, name))]).filter(
    path => path !== own && getFsImplementation().existsSync(path),
  )
}

type RecordSettingsKey = 'enabledPlugins' | 'extraKnownMarketplaces'

/**
 * Drops the keys `remove` picks from record fields of the other apps' user
 * settings (see getOtherAppUserSettingsFilePaths), so an uninstall or a
 * removed marketplace isn't declared back by the CLI, web or desktop. Each
 * file is edited under the same lock as updateSettingsForSource and written
 * only when something changed; one that doesn't parse is left alone. Returns
 * the files it changed.
 */
export function removeFromOtherAppUserSettings(
  remove: Partial<Record<RecordSettingsKey, (key: string) => boolean>>,
): string[] {
  const changed: string[] = []
  for (const path of getOtherAppUserSettingsFilePaths()) {
    try {
      withLockSync(
        path,
        () => {
          let content: string
          try {
            content = readFileSync(path)
          } catch (e) {
            if (isENOENT(e)) return
            throw e
          }
          // A copy: safeParseJSON hands out its cached object.
          const data = clone(safeParseJSON(content))
          if (!data || typeof data !== 'object' || Array.isArray(data)) return
          const settings = data as Record<string, unknown>
          let dirty = false
          for (const [field, pick] of Object.entries(remove) as [RecordSettingsKey, (key: string) => boolean][]) {
            const record = settings[field]
            if (!record || typeof record !== 'object' || Array.isArray(record)) continue
            for (const key of Object.keys(record)) {
              if (!pick(key)) continue
              delete (record as Record<string, unknown>)[key]
              dirty = true
            }
          }
          if (!dirty) return
          const next = jsonStringify(settings, null, 2) + '\n'
          writeFileSyncAndFlush_DEPRECATED(path, next, { encoding: 'utf-8' })
          markInternalWrite(path, next)
          changed.push(path)
        },
        reason => logForDebugging(`Settings write to ${path} ran unlocked: ${reason}`),
      )
    } catch (error) {
      logError(error)
    }
  }
  if (changed.length > 0) resetSettingsCache()
  return changed
}

export function getSettingsFilePathForSource(
  source: SettingSource,
): string | undefined {
  switch (source) {
    case 'userSettings': {
      const shared = join(getSettingsRootPathForSource(source), getUserSettingsFilePath())
      // The root stays the config dir, so relative paths in the copy resolve as before.
      const profileDir = getSettingsProfileDir()
      if (!profileDir) return shared
      const path = join(profileDir, getUserSettingsFilePath())
      seedSettingsProfileFile(path, shared)
      return path
    }
    case 'projectSettings':
    case 'localSettings': {
      return join(
        getSettingsRootPathForSource(source),
        getRelativeSettingsFilePathForSource(source),
      )
    }
    case 'policySettings':
      return getManagedSettingsFilePath()
    case 'flagSettings': {
      return getFlagSettingsPath()
    }
  }
}

export function getRelativeSettingsFilePathForSource(
  source: 'projectSettings' | 'localSettings',
): string {
  switch (source) {
    case 'projectSettings':
      return join('.claude', 'settings.json')
    case 'localSettings':
      return join('.claude', 'settings.local.json')
  }
}

export function getSettingsForSource(
  source: SettingSource,
): SettingsJson | null {
  const cached = getCachedSettingsForSource(source)
  if (cached !== undefined) return cached
  const result = getSettingsForSourceUncached(source)
  setCachedSettingsForSource(source, result)
  return result
}

function hasSettings(settings: SettingsJson | null): settings is SettingsJson {
  return settings !== null &&
    Object.keys(settings).some(key => key !== 'managedSourcesBehavior')
}

function getValidatedRemotePolicySettings(): {
  settings: SettingsJson | null
  errors: ValidationError[]
} {
  const remoteSettings = getRemoteManagedSettingsSyncFromCache()
  if (remoteSettings === null) return { settings: null, errors: [] }

  const result = SettingsSchema().safeParse(remoteSettings)
  if (!result.success) {
    return {
      settings: null,
      errors: formatZodError(result.error, 'remote managed settings'),
    }
  }
  return { settings: result.data, errors: [] }
}

// Allowlists from --managed-settings apply only where the admin tier sets none.
const PARENT_ONLY_LISTED_KEYS = ['allowedMcpServers', 'availableModels', 'strictKnownMarketplaces'] as const

/**
 * --managed-settings (the SDK's managedSettings option) filtered to what may only
 * restrict: deny/ask rules, denylists, only-listed allowlists and the restrictive
 * value of each RESTRICTIVE_SETTING_PATHS key. Everything else is dropped.
 */
function loadParentPolicySettings(): SettingsJson | null {
  const raw = getParentManagedSettings()
  if (!raw) return null
  const parsed = SettingsSchema().safeParse(raw)
  if (!parsed.success) return null
  const parent = parsed.data
  const filtered: SettingsJson = {}
  for (const { path, restrictive } of RESTRICTIVE_SETTING_PATHS) {
    const value = get(parent, path)
    if ((Array.isArray(restrictive) ? restrictive : [restrictive]).includes(value as never)) set(filtered, path, value)
  }
  for (const path of [
    ['permissions', 'deny'],
    ['permissions', 'ask'],
    ['deniedMcpServers'],
    ['blockedMarketplaces'],
    ['sandbox', 'network', 'deniedDomains'],
    ['sandbox', 'filesystem', 'denyRead'],
    ['sandbox', 'filesystem', 'denyWrite'],
    ...PARENT_ONLY_LISTED_KEYS.map(key => [key]),
  ]) {
    const value = get(parent, path)
    if (value !== undefined) set(filtered, path, value)
  }
  return hasSettings(filtered) ? filtered : null
}

function loadPolicySettings(
  remoteSettings = getValidatedRemotePolicySettings().settings,
  includeUserWritable = true,
): SettingsJson | null {
  const mdmSettings = getMdmSettings().settings
  const fileSettings = loadManagedFileSettings().settings
  const hkcuSettings = includeUserWritable ? getHkcuSettings().settings : null
  const parentSettings = loadParentPolicySettings()
  const admin = [remoteSettings, mdmSettings, fileSettings].find(hasSettings)
  if (admin && parentSettings && admin.parentSettingsBehavior === 'merge') {
    const policy = loadPolicySettingsFromTiers([remoteSettings, mdmSettings, fileSettings, hkcuSettings])!
    const parent = structuredClone(parentSettings)
    for (const key of PARENT_ONLY_LISTED_KEYS) if (policy[key] !== undefined) delete parent[key]
    const merged = mergeWith(parent, policy, settingsMergeCustomizer) as SettingsJson
    applyRestrictiveSettings(merged, [policy, parent])
    return merged
  }
  return loadPolicySettingsFromTiers(
    admin
      ? [remoteSettings, mdmSettings, fileSettings, hkcuSettings]
      : [parentSettings, hkcuSettings],
  )
}

function loadPolicySettingsFromTiers(sources: (SettingsJson | null)[]): SettingsJson | null {
  const behavior = sources.find(
    settings => settings !== null &&
      (settings.managedSourcesBehavior !== undefined || hasSettings(settings)),
  )?.managedSourcesBehavior
  const tiers = sources.filter(hasSettings)
  const highest = tiers[0]
  if (!highest) return null
  if (behavior !== 'merge') return highest
  const merged: SettingsJson = {}
  for (const settings of [...tiers].reverse())
    mergeWith(merged, settings, settingsMergeCustomizer)
  applyRestrictiveSettings(merged, tiers)
  delete merged.managedSourcesBehavior
  return merged
}

// Like official 2.1.292: when managed tiers compose with managedSourcesBehavior
// "merge", these keys keep the most restrictive value any tier sets (listed values
// are ordered most restrictive first), and a lower tier cannot set a permissive
// value the highest tier leaves unset. Only keys in this schema are listed.
const RESTRICTIVE_SETTING_PATHS: {
  path: string[]
  restrictive: boolean | string | string[]
}[] = [
  { path: ['allowManagedPermissionRulesOnly'], restrictive: true },
  { path: ['allowManagedHooksOnly'], restrictive: true },
  { path: ['allowManagedMcpServersOnly'], restrictive: true },
  { path: ['disableAllHooks'], restrictive: true },
  { path: ['disableCommandPluginSources'], restrictive: true },
  { path: ['disableSideloadFlags'], restrictive: true },
  { path: ['disableWorkflows'], restrictive: true },
  { path: ['fastModePerSessionOptIn'], restrictive: true },
  { path: ['strictPluginOnlyCustomization'], restrictive: true },
  { path: ['disableAutoMode'], restrictive: 'disable' },
  { path: ['disableDeepLinkRegistration'], restrictive: 'disable' },
  { path: ['permissions', 'disableBypassPermissionsMode'], restrictive: 'disable' },
  { path: ['permissions', 'disableAutoMode'], restrictive: 'disable' },
  { path: ['permissions', 'blockWritesOutsideWorkingDirectories'], restrictive: true },
  { path: ['permissions', 'denyInsteadOfPrompting'], restrictive: true },
  { path: ['permissions', 'webFetchAllowRulesSkipAsk'], restrictive: false },
  { path: ['autoMode', 'classifyAllShell'], restrictive: true },
  { path: ['enableWorkflows'], restrictive: false },
  { path: ['useAutoModeDuringPlan'], restrictive: false },
  { path: ['skipDangerousModePermissionPrompt'], restrictive: false },
  { path: ['skipAutoPermissionPrompt'], restrictive: false },
  { path: ['enableAllProjectMcpServers'], restrictive: false },
  { path: ['channelsEnabled'], restrictive: false },
  { path: ['skipWebFetchPreflight'], restrictive: false },
  { path: ['skipWorkflowUsageWarning'], restrictive: false },
  { path: ['autoContinueAtUsageLimit'], restrictive: false },
  { path: ['crossSessionInbound'], restrictive: ['refuse', 'hold'] },
  { path: ['sandbox', 'enabled'], restrictive: true },
  { path: ['sandbox', 'failIfUnavailable'], restrictive: true },
  { path: ['sandbox', 'autoAllowBashIfSandboxed'], restrictive: false },
  { path: ['sandbox', 'allowUnsandboxedCommands'], restrictive: false },
  { path: ['sandbox', 'allowNewRepositories'], restrictive: false },
  { path: ['sandbox', 'allowManagedExcludedCommandsOnly'], restrictive: true },
  { path: ['sandbox', 'enableWeakerNestedSandbox'], restrictive: false },
  { path: ['sandbox', 'allowNestedUserNamespaces'], restrictive: false },
  { path: ['sandbox', 'enableWeakerNetworkIsolation'], restrictive: false },
  { path: ['sandbox', 'network', 'allowManagedDomainsOnly'], restrictive: true },
  { path: ['sandbox', 'network', 'allowAllUnixSockets'], restrictive: false },
  { path: ['sandbox', 'network', 'allowLocalBinding'], restrictive: false },
  { path: ['sandbox', 'filesystem', 'allowManagedReadPathsOnly'], restrictive: true },
]

function unsetPath(settings: SettingsJson, path: string[]): void {
  const parents: Record<string, unknown>[] = [settings]
  for (const key of path.slice(0, -1)) {
    const next = parents.at(-1)![key]
    if (next === null || typeof next !== 'object') return
    parents.push(next as Record<string, unknown>)
  }
  delete parents.at(-1)![path.at(-1)!]
  // Drop parents the deletion left empty so `sandbox: {}` is not reported as set.
  for (let i = parents.length - 1; i > 0; i--) {
    if (Object.keys(parents[i]!).length > 0) break
    delete parents[i - 1]![path[i - 1]!]
  }
}

/**
 * Applies RESTRICTIVE_SETTING_PATHS to `merged`, the plain merge of `tiers`
 * (highest priority first). Exported for testing.
 */
export function applyRestrictiveSettings(
  merged: SettingsJson,
  tiers: SettingsJson[],
): void {
  const highest = tiers[0] ?? {}
  for (const { path, restrictive } of RESTRICTIVE_SETTING_PATHS) {
    const order = Array.isArray(restrictive) ? restrictive : [restrictive]
    const ranks = tiers
      .map(tier => order.indexOf(get(tier, path) as never))
      .filter(rank => rank !== -1)
    if (ranks.length > 0) {
      set(merged, path, order[Math.min(...ranks)])
    } else if (get(highest, path) === undefined && get(merged, path) !== undefined) {
      unsetPath(merged, path)
    }
  }
}

/** Native guard ordering is authored by an admin or verified by the server. */
export function getVouchedPolicySettings(): SettingsJson | null {
  const remote = getValidatedRemotePolicySettings().settings
  return loadPolicySettings(isRemoteManagedSettingsVerified() ? remote : null, false)
}

function getSettingsForSourceUncached(
  source: SettingSource,
): SettingsJson | null {
  if (source === 'policySettings') return loadPolicySettings()

  const settingsFilePath = getSettingsFilePathForSource(source)
  const { settings: fileSettings } = settingsFilePath
    ? parseSettingsFile(settingsFilePath)
    : { settings: null }

  // For flagSettings, merge in any inline settings set via the SDK
  if (source === 'flagSettings') {
    const inlineSettings = getFlagSettingsInline()
    if (inlineSettings) {
      const parsed = SettingsSchema().safeParse(inlineSettings)
      if (parsed.success) {
        return mergeWith(
          fileSettings || {},
          parsed.data,
          settingsMergeCustomizer,
        ) as SettingsJson
      }
    }
  }

  return fileSettings
}

/**
 * Get the origin of the highest-priority active policy settings source.
 * Uses "first source wins" — returns the first source that has content.
 * Priority: remote > plist/hklm > file (managed-settings.json) > hkcu
 */
export function getPolicySettingsOrigin():
  | 'remote'
  | 'plist'
  | 'hklm'
  | 'file'
  | 'hkcu'
  | null {
  // 1. Remote (highest)
  const remoteSettings = getValidatedRemotePolicySettings().settings
  if (remoteSettings && Object.keys(remoteSettings).length > 0) {
    return 'remote'
  }

  // 2. Admin-only MDM (HKLM / macOS plist)
  const mdmResult = getMdmSettings()
  if (Object.keys(mdmResult.settings).length > 0) {
    return getPlatform() === 'macos' ? 'plist' : 'hklm'
  }

  // 3. managed-settings.json + managed-settings.d/ (file-based, requires admin)
  const { settings: fileSettings } = loadManagedFileSettings()
  if (fileSettings) {
    return 'file'
  }

  // 4. HKCU (lowest — user-writable)
  const hkcu = getHkcuSettings()
  if (Object.keys(hkcu.settings).length > 0) {
    return 'hkcu'
  }

  return null
}

/**
 * Merges `settings` into the existing settings for `source` using lodash mergeWith.
 *
 * To delete a key from a record field (e.g. enabledPlugins, extraKnownMarketplaces),
 * set it to `undefined` — do NOT use `delete`. mergeWith only detects deletion when
 * the key is present with an explicit `undefined` value.
 */
export function updateSettingsForSource(
  source: EditableSettingSource,
  // An updater is called under the lock with the current settings, for
  // changes computed from them (e.g. adding to a rule list). It returns null
  // when there is nothing to write.
  settings: SettingsJson | ((existing: SettingsJson) => SettingsJson | null),
  options?: { atomicOnly?: boolean },
): { error: Error | null } {
  if (
    (source as unknown) === 'policySettings' ||
    (source as unknown) === 'flagSettings'
  ) {
    return { error: null }
  }

  // Create the folder if needed
  const filePath = getSettingsFilePathForSource(source)
  if (!filePath) {
    return { error: null }
  }

  try {
    getFsImplementation().mkdirSync(dirname(filePath))

    // Hold a cross-process lock from the read to the write, so that two CLIs
    // updating the same file (e.g. parallel `plugin install`) don't drop each
    // other's keys.
    const lockedError = withLockSync(
      filePath,
      () => {
        // Merge onto the file as it is on disk now, not this session's parse
        // of it: another process may have written it since.
        const accepted = getCachedParsedFile(filePath)
        const onDisk = readSettingsFile(filePath)
        // An outside edit this session has not accepted: one the watcher will
        // review, or one under ConfigChange review right now.
        const outsideEdit =
          accepted !== undefined &&
          accepted.identity !== onDisk.identity &&
          (isSettingsFileRetained(filePath) || areOutsideEditsReviewed())
        // A candidate its ConfigChange hook blocked is dropped: the write
        // builds on the accepted snapshot instead.
        const dropOutsideEdit =
          outsideEdit && isBlockedSettingsCandidate(filePath, onDisk.identity)
        let existingSettings = dropOutsideEdit
          ? getSettingsForSourceUncached(source)
          : onDisk.settings

        // If validation failed, check if file exists with a JSON syntax error
        if (!existingSettings && !dropOutsideEdit) {
          let content: string | null = null
          try {
            content = readFileSync(filePath)
          } catch (e) {
            if (!isENOENT(e)) {
              throw e
            }
            // File doesn't exist — fall through to merge with empty settings
          }
          if (content !== null) {
            const rawData = safeParseJSON(content)
            if (rawData === null) {
              // JSON syntax error - return validation error instead of overwriting
              // safeParseJSON will already log the error, so we'll just return the error here
              return new Error(
                `Invalid JSON syntax in settings file at ${filePath}`,
              )
            }
            if (rawData && typeof rawData === 'object') {
              existingSettings = rawData as SettingsJson
              logForDebugging(
                `Using raw settings from ${filePath} due to validation failure`,
              )
            }
          }
        }

        const mergeUpdate = (
          _objValue: unknown,
          srcValue: unknown,
          key: string | number | symbol,
          object: Record<string | number | symbol, unknown>,
        ) => {
          // Handle undefined as deletion
          if (srcValue === undefined && object && typeof key === 'string') {
            delete object[key]
            return undefined
          }
          // For arrays, always replace with the provided array
          // This puts the responsibility on the caller to compute the desired final state
          if (Array.isArray(srcValue)) {
            return srcValue
          }
          // For non-arrays, let lodash handle the default merge behavior
          return undefined
        }
        const update = (base: SettingsJson) =>
          typeof settings === 'function' ? settings(clone(base)) : settings
        const base = existingSettings || {}
        const changes = update(base)
        if (changes === null) return null
        const updatedSettings = mergeWith(base, changes, mergeUpdate)

        const content = jsonStringify(updatedSettings, null, 2) + '\n'
        writeFileSyncAndFlush_DEPRECATED(filePath, content, {
          encoding: 'utf-8',
          atomicOnly: options?.atomicOnly,
        })
        if (outsideEdit && !dropOutsideEdit) {
          // The detector reviews the merged file like any outside edit. Until
          // then the session sees its accepted settings plus this update.
          retainSettingsSnapshot(filePath, {
            ...accepted,
            settings: mergeWith(
              clone(accepted.settings ?? {}),
              update(accepted.settings ?? {}) ?? {},
              mergeUpdate,
            ),
          })
          return null
        }
        // The synchronous write has completed before a watcher callback can run.
        markInternalWrite(filePath, content)

        resetSettingsCache()
        acceptSettingsFile(filePath, readSettingsFile(filePath, Buffer.from(content)))
        return null
      },
      reason =>
        logForDebugging(`Settings write to ${filePath} ran unlocked: ${reason}`),
    )
    if (lockedError) {
      return { error: lockedError }
    }

    if (source === 'localSettings') {
      // Okay to add to gitignore async without awaiting
      void addFileGlobRuleToGitignore(
        getRelativeSettingsFilePathForSource('localSettings'),
        getOriginalCwd(),
      )
    }
  } catch (e) {
    const error = new Error(
      `Failed to read raw settings from ${filePath}: ${e}`,
    )
    logError(error)
    return { error }
  }

  return { error: null }
}

/**
 * Custom merge function for arrays - concatenate and deduplicate
 */
function mergeArrays<T>(targetArray: T[], sourceArray: T[]): T[] {
  return uniq([...targetArray, ...sourceArray])
}

/**
 * Custom merge function for lodash mergeWith when merging settings.
 * Arrays are concatenated and deduplicated; other values use default lodash merge behavior.
 * Exported for testing.
 */
export function settingsMergeCustomizer(
  objValue: unknown,
  srcValue: unknown,
): unknown {
  if (Array.isArray(objValue) && Array.isArray(srcValue)) {
    return mergeArrays(objValue, srcValue)
  }
  // Return undefined to let lodash handle default merge behavior
  return undefined
}

/**
 * Get a list of setting keys from managed settings for logging purposes.
 * For certain nested settings (permissions, sandbox, hooks), expands to show
 * one level of nesting (e.g., "permissions.allow"). For other settings,
 * returns only the top-level key.
 *
 * @param settings The settings object to extract keys from
 * @returns Sorted array of key paths
 */
export function getManagedSettingsKeysForLogging(
  settings: SettingsJson,
): string[] {
  // Use .strip() to get only valid schema keys
  const validSettings = SettingsSchema().strip().parse(settings) as Record<
    string,
    unknown
  >
  const keysToExpand = ['permissions', 'sandbox', 'hooks']
  const allKeys: string[] = []

  // Define valid nested keys for each nested setting we expand
  const validNestedKeys: Record<string, Set<string>> = {
    permissions: new Set([
      'allow',
      'deny',
      'ask',
      'defaultMode',
      'disableBypassPermissionsMode',
      ...(feature('TRANSCRIPT_CLASSIFIER') ? ['disableAutoMode'] : []),
      'additionalDirectories',
      'blockWritesOutsideWorkingDirectories',
      'denyInsteadOfPrompting',
      'webFetchAllowRulesSkipAsk',
    ]),
    sandbox: new Set([
      'enabled',
      'failIfUnavailable',
      'allowUnsandboxedCommands',
      'allowNewRepositories',
      'allowManagedExcludedCommandsOnly',
      'credentials',
      'network',
      'filesystem',
      'ignoreViolations',
      'excludedCommands',
      'autoAllowBashIfSandboxed',
      'enableWeakerNestedSandbox',
      'allowNestedUserNamespaces',
      'enableWeakerNetworkIsolation',
      'ripgrep',
    ]),
    // For hooks, we use z.record with enum keys, so we validate separately
    hooks: new Set([
      'PreToolUse',
      'PostToolUse',
      'Notification',
      'UserPromptSubmit',
      'SessionStart',
      'SessionEnd',
      'Stop',
      'SubagentStop',
      'PreCompact',
      'PostCompact',
      'TeammateIdle',
      'TaskCreated',
      'TaskCompleted',
      'Interrupt',
    ]),
  }

  for (const key of Object.keys(validSettings)) {
    if (
      keysToExpand.includes(key) &&
      validSettings[key] &&
      typeof validSettings[key] === 'object'
    ) {
      // Expand nested keys for these special settings (one level deep only)
      const nestedObj = validSettings[key] as Record<string, unknown>
      const validKeys = validNestedKeys[key]

      if (validKeys) {
        for (const nestedKey of Object.keys(nestedObj)) {
          // Only include known valid nested keys
          if (validKeys.has(nestedKey)) {
            allKeys.push(`${key}.${nestedKey}`)
          }
        }
      }
    } else {
      // For other settings, just use the top-level key
      allKeys.push(key)
    }
  }

  return allKeys.sort()
}

// Flag to prevent infinite recursion when loading settings
let isLoadingSettings = false

/**
 * Load settings from disk without using cache
 * This is the original implementation that actually reads from files
 */
function loadSettingsFromDisk(): SettingsWithErrors {
  // Prevent recursive calls to loadSettingsFromDisk
  if (isLoadingSettings) {
    return { settings: {}, errors: [] }
  }

  const startTime = Date.now()
  profileCheckpoint('loadSettingsFromDisk_start')
  logForDiagnosticsNoPII('info', 'settings_load_started')

  isLoadingSettings = true
  try {
    // Start with plugin settings as the lowest priority base.
    // All file-based sources (user, project, local, flag, policy) override these.
    // Plugin settings only contain allowlisted keys (e.g., agent) that are valid SettingsJson fields.
    const pluginSettings = getPluginSettingsBase()
    let mergedSettings: SettingsJson = {}
    if (pluginSettings) {
      mergedSettings = mergeWith(
        mergedSettings,
        pluginSettings,
        settingsMergeCustomizer,
      )
    }
    const allErrors: ValidationError[] = []
    const seenErrors = new Set<string>()
    const seenFiles = new Set<string>()

    // Merge settings from each source in priority order with deep merging
    for (const source of getEnabledSettingSources()) {
      if (source === 'policySettings') {
        const remotePolicy = getValidatedRemotePolicySettings()
        const policyErrors: ValidationError[] = [
          ...remotePolicy.errors,
          ...getMdmSettings().errors,
          ...loadManagedFileSettings().errors,
          ...getHkcuSettings().errors,
        ]
        const policySettings = loadPolicySettings(remotePolicy.settings)
        if (policySettings) {
          mergedSettings = mergeWith(
            mergedSettings,
            policySettings,
            settingsMergeCustomizer,
          )
        }
        for (const error of policyErrors) {
          const errorKey = `${error.file}:${error.path}:${error.message}`
          if (!seenErrors.has(errorKey)) {
            seenErrors.add(errorKey)
            allErrors.push(error)
          }
        }

        continue
      }

      const filePath = getSettingsFilePathForSource(source)
      if (filePath) {
        const resolvedPath = resolve(filePath)

        // Skip if we've already loaded this file from another source
        if (!seenFiles.has(resolvedPath)) {
          seenFiles.add(resolvedPath)

          const { settings, errors } = parseSettingsFile(filePath)

          // Add unique errors (deduplication)
          for (const error of errors) {
            const errorKey = `${error.file}:${error.path}:${error.message}`
            if (!seenErrors.has(errorKey)) {
              seenErrors.add(errorKey)
              allErrors.push(error)
            }
          }

          if (settings) {
            mergedSettings = mergeWith(
              mergedSettings,
              settings,
              settingsMergeCustomizer,
            )
          }
        }
      }

      // For flagSettings, also merge any inline settings set via the SDK
      if (source === 'flagSettings') {
        const inlineSettings = getFlagSettingsInline()
        if (inlineSettings) {
          const parsed = SettingsSchema().safeParse(inlineSettings)
          if (parsed.success) {
            mergedSettings = mergeWith(
              mergedSettings,
              parsed.data,
              settingsMergeCustomizer,
            )
          }
        }
      }
    }

    logForDiagnosticsNoPII('info', 'settings_load_completed', {
      duration_ms: Date.now() - startTime,
      source_count: seenFiles.size,
      error_count: allErrors.length,
    })

    return { settings: mergedSettings, errors: allErrors }
  } finally {
    isLoadingSettings = false
  }
}

/**
 * Get merged settings from all sources in priority order
 * Settings are merged from lowest to highest priority:
 * userSettings -> projectSettings -> localSettings -> policySettings
 *
 * This function returns a snapshot of settings at the time of call.
 * For React components, prefer using useSettings() hook for reactive updates
 * when settings change on disk.
 *
 * Uses session-level caching to avoid repeated file I/O.
 * Cache is invalidated when settings files change via resetSettingsCache().
 *
 * @returns Merged settings from all available sources (always returns at least empty object)
 */
export function getInitialSettings(): SettingsJson {
  const { settings } = getSettingsWithErrors()
  return settings || {}
}

export function getClientVersions(): typeof DEFAULT_CLIENT_VERSIONS {
  const configured = getInitialSettings().versionNumber
  return {
    ClaudeOAuthClientVersion: configured?.ClaudeOAuthClientVersion ?? DEFAULT_CLIENT_VERSIONS.ClaudeOAuthClientVersion,
    ClaudeApiClientVersion: configured?.ClaudeApiClientVersion ?? DEFAULT_CLIENT_VERSIONS.ClaudeApiClientVersion,
    CodexVersion: configured?.CodexVersion ?? DEFAULT_CLIENT_VERSIONS.CodexVersion,
    ClaudeSDKVersion: configured?.ClaudeSDKVersion ?? DEFAULT_CLIENT_VERSIONS.ClaudeSDKVersion,
  }
}

/**
 * @deprecated Use getInitialSettings() instead. This alias exists for backwards compatibility.
 */
export const getSettings_DEPRECATED = getInitialSettings

export type SettingsWithSources = {
  effective: SettingsJson
  /** Ordered low-to-high priority — later entries override earlier ones. */
  sources: Array<{ source: SettingSource; settings: SettingsJson }>
}

/**
 * Get the effective merged settings alongside the raw per-source settings,
 * in merge-priority order. Only includes sources that are enabled and have
 * non-empty content.
 *
 * Always reads fresh from disk — resets the session cache so that `effective`
 * and `sources` are consistent even if the change detector hasn't fired yet.
 */
export function getSettingsWithSources(): SettingsWithSources {
  // Reset both caches so getSettingsForSource (per-source cache) and
  // getInitialSettings (session cache) agree on the current disk state.
  resetSettingsCache()
  const sources: SettingsWithSources['sources'] = []
  for (const source of getEnabledSettingSources()) {
    const settings = getSettingsForSource(source)
    if (settings && Object.keys(settings).length > 0) {
      sources.push({ source, settings })
    }
  }
  return { effective: getInitialSettings(), sources }
}

/**
 * Get merged settings and validation errors from all sources
 * This function now uses session-level caching to avoid repeated file I/O.
 * Settings changes require Claude Code restart, so cache is valid for entire session.
 * @returns Merged settings and all validation errors encountered
 */
export function getSettingsWithErrors(): SettingsWithErrors {
  // Use cached result if available
  const cached = getSessionSettingsCache()
  if (cached !== null) {
    return cached
  }

  // Load from disk and cache the result
  const result = loadSettingsFromDisk()
  profileCheckpoint('loadSettingsFromDisk_end')
  setSessionSettingsCache(result)
  return result
}

/**
 * Check if any raw settings file contains a specific key, regardless of validation.
 * This is useful for detecting user intent even when settings validation fails.
 * For example, if a user set cleanupPeriodDays but has validation errors elsewhere,
 * we can detect they explicitly configured cleanup and skip cleanup rather than
 * falling back to defaults.
 */
/**
 * Returns true if any trusted settings source has accepted the bypass
 * permissions mode dialog. projectSettings is intentionally excluded —
 * a malicious project could otherwise auto-bypass the dialog (RCE risk).
 */
export function hasSkipDangerousModePermissionPrompt(): boolean {
  return !!(
    getSettingsForSource('userSettings')?.skipDangerousModePermissionPrompt ||
    getSettingsForSource('localSettings')?.skipDangerousModePermissionPrompt ||
    getSettingsForSource('flagSettings')?.skipDangerousModePermissionPrompt ||
    getSettingsForSource('policySettings')?.skipDangerousModePermissionPrompt
  )
}

/**
 * permissions.denyInsteadOfPrompting (official 2.1.329). projectSettings and
 * localSettings are excluded: a project must not be able to take the
 * permission prompt away.
 */
export function isDenyInsteadOfPromptingEnabled(): boolean {
  return getEnabledSettingSources().some(
    source =>
      source !== 'projectSettings' &&
      source !== 'localSettings' &&
      getSettingsForSource(source)?.permissions?.denyInsteadOfPrompting ===
        true,
  )
}

/**
 * permissions.webFetchAllowRulesSkipAsk (official 2.1.345). projectSettings
 * and localSettings are excluded so an untrusted repository cannot weaken a
 * user's or admin's WebFetch ask rule.
 */
export function isWebFetchAllowRulesSkipAskEnabled(): boolean {
  return getEnabledSettingSources().some(
    source =>
      source !== 'projectSettings' &&
      source !== 'localSettings' &&
      getSettingsForSource(source)?.permissions?.webFetchAllowRulesSkipAsk ===
        true,
  )
}

/**
 * Returns whether plan mode should use auto mode semantics. Default true
 * (opt-out). Returns false if any trusted source explicitly sets false.
 * projectSettings is excluded so a malicious project can't control this.
 */
export function getUseAutoModeDuringPlan(): boolean {
  if (feature('TRANSCRIPT_CLASSIFIER')) {
    return (
      getSettingsForSource('policySettings')?.useAutoModeDuringPlan !== false &&
      getSettingsForSource('flagSettings')?.useAutoModeDuringPlan !== false &&
      getSettingsForSource('userSettings')?.useAutoModeDuringPlan !== false &&
      getSettingsForSource('localSettings')?.useAutoModeDuringPlan !== false
    )
  }
  return true
}

let autoModeUntrustedSourceWarned = false

/**
 * Returns the merged autoMode config from trusted settings sources.
 * Only available when TRANSCRIPT_CLASSIFIER is active; returns undefined otherwise.
 * Like official, projectSettings and localSettings are excluded — a repo could
 * otherwise inject classifier allow/environment rules (RCE risk).
 */
export function getAutoModeConfig():
  | {
      allow?: string[]
      soft_deny?: string[]
      hard_deny?: string[]
      environment?: string[]
    }
  | undefined {
  if (feature('TRANSCRIPT_CLASSIFIER')) {
    const schema = z.object({
      allow: z.array(z.string()).optional(),
      soft_deny: z.array(z.string()).optional(),
      hard_deny: z.array(z.string()).optional(),
      deny: z.array(z.string()).optional(),
      environment: z.array(z.string()).optional(),
    })

    if (!autoModeUntrustedSourceWarned) {
      for (const source of ['projectSettings', 'localSettings'] as const) {
        // In the home directory the project settings file is the user's own.
        if (
          source === 'projectSettings' &&
          getSettingsFilePathForSource('projectSettings') ===
            getSettingsFilePathForSource('userSettings')
        ) {
          continue
        }
        const autoMode = (
          getSettingsForSource(source) as Record<string, unknown> | null
        )?.autoMode
        if (autoMode && schema.safeParse(autoMode).success) {
          autoModeUntrustedSourceWarned = true
          logForDebugging(
            `settings autoMode in ${source} ignored \u2014 only user/flag/managed settings may set classifier rules (projectSettings and localSettings are repo-controllable)`,
            { level: 'warn' },
          )
          logEvent('tengu_settings_auto_mode_rules_untrusted_source_ignored', {
            source:
              source as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          })
        }
      }
    }

    const allow: string[] = []
    const soft_deny: string[] = []
    const hard_deny: string[] = []
    const environment: string[] = []

    for (const source of [
      'userSettings',
      'flagSettings',
      'policySettings',
    ] as const) {
      const settings = getSettingsForSource(source)
      if (!settings) continue
      const result = schema.safeParse(
        (settings as Record<string, unknown>).autoMode,
      )
      if (result.success) {
        if (result.data.allow) allow.push(...result.data.allow)
        if (result.data.soft_deny) soft_deny.push(...result.data.soft_deny)
        if (result.data.hard_deny) hard_deny.push(...result.data.hard_deny)
        if (isAnt()) {
          if (result.data.deny) soft_deny.push(...result.data.deny)
        }
        if (result.data.environment)
          environment.push(...result.data.environment)
      }
    }

    if (
      allow.length > 0 ||
      soft_deny.length > 0 ||
      hard_deny.length > 0 ||
      environment.length > 0
    ) {
      return {
        ...(allow.length > 0 && { allow }),
        ...(soft_deny.length > 0 && { soft_deny }),
        ...(hard_deny.length > 0 && { hard_deny }),
        ...(environment.length > 0 && { environment }),
      }
    }
  }
  return undefined
}

/**
 * autoMode.classifyAllShell: while auto mode is active, every Bash/PowerShell
 * allow rule is suspended so all shell commands reach the classifier. Like
 * official, only user, flag and policy settings can turn it on.
 */
export function isAutoModeClassifyAllShellEnabled(): boolean {
  return (['userSettings', 'flagSettings', 'policySettings'] as const).some(
    source => getSettingsForSource(source)?.autoMode?.classifyAllShell === true,
  )
}

export function rawSettingsContainsKey(key: string): boolean {
  for (const source of getEnabledSettingSources()) {
    // Skip policySettings - we only care about user-configured settings
    if (source === 'policySettings') {
      continue
    }

    const filePath = getSettingsFilePathForSource(source)
    if (!filePath) {
      continue
    }

    try {
      const { resolvedPath } = safeResolvePath(getFsImplementation(), filePath)
      const content = readFileSync(resolvedPath)
      if (!content.trim()) {
        continue
      }

      const rawData = safeParseJSON(content, false)
      if (rawData && typeof rawData === 'object' && key in rawData) {
        return true
      }
    } catch (error) {
      // File not found is expected - not all settings files exist
      // Other errors (permissions, I/O) should be tracked
      handleFileSystemError(error, filePath)
    }
  }

  return false
}
