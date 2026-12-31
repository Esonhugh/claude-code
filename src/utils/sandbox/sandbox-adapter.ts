/**
 * Adapter layer that wraps @anthropic-ai/sandbox-runtime with Claude CLI-specific integrations.
 * This file provides the bridge between the external sandbox-runtime package and Claude CLI's
 * settings system, tool integration, and additional features.
 */

import type {
  FsReadRestrictionConfig,
  FsWriteRestrictionConfig,
  IgnoreViolationsConfig,
  NetworkHostPattern,
  NetworkRestrictionConfig,
  SandboxAskCallback,
  SandboxDependencyCheck,
  SandboxRuntimeConfig,
  SandboxViolationEvent,
  WrapWithSandboxOptions,
} from '@anthropic-ai/sandbox-runtime'
import {
  SandboxManager as BaseSandboxManager,
  SandboxRuntimeConfigSchema,
  SandboxViolationStore,
  VENDORED_SRT_WIN_EXE,
  getWindowsSandboxUserStatus,
  resolveSrtWin,
} from '@anthropic-ai/sandbox-runtime'
import { checkLinuxDependencies } from '@anthropic-ai/sandbox-runtime/dist/sandbox/linux-sandbox-utils.js'
import { execFileSync } from 'child_process'
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'fs'
import { readFile, writeFile } from 'fs/promises'
import { memoize } from 'lodash-es'
import { homedir, userInfo } from 'os'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from 'path'
import {
  getAdditionalDirectoriesForClaudeMd,
  getCwdState,
  getInlinePlugins,
  getInlinePluginsNoMcp,
  getOriginalCwd,
} from '../../bootstrap/state.js'
import { CACHE_PATHS } from '../cachePaths.js'
import { logForDebugging } from '../debug.js'
import {
  extractEmbeddedBinary,
  readableEmbeddedSource,
} from '../embeddedRipgrep.js'
import { quote, tryParseShellCommand } from '../bash/shellQuote.js'
import { execFileNoThrow } from '../execFileNoThrow.js'
import { expandPath } from '../path.js'
import { getPlatform, type Platform } from '../platform.js'
import { settingsChangeDetector } from '../settings/changeDetector.js'
import {
  isSettingSourceEnabled,
  SETTING_SOURCES,
  type SettingSource,
} from '../settings/constants.js'
import { getManagedSettingsDropInDir } from '../settings/managedPath.js'
import {
  getInitialSettings,
  getSettings_DEPRECATED,
  getSettingsFilePathForSource,
  getSettingsForSource,
  getSettingsRootPathForSource,
  getSharedUserSettingsFilePath,
  updateSettingsForSource,
} from '../settings/settings.js'
import type { SettingsJson } from '../settings/types.js'
import type { ToolPermissionContext } from '../../Tool.js'

// ============================================================================
// Settings Converter
// ============================================================================

import { BASH_TOOL_NAME } from 'src/tools/BashTool/toolName.js'
import { FILE_EDIT_TOOL_NAME } from 'src/tools/FileEditTool/constants.js'
import { FILE_READ_TOOL_NAME } from 'src/tools/FileReadTool/prompt.js'
import { WEB_FETCH_TOOL_NAME } from 'src/tools/WebFetchTool/prompt.js'
import { errorMessage } from '../errors.js'
import {
  getClaudeTempDir,
  getClaudeTempDirName,
  pathInWorkingPath,
} from '../permissions/filesystem.js'
import type { PermissionRuleValue } from '../permissions/PermissionRule.js'
import { ripgrepCommand } from '../ripgrep.js'

// Local copies to avoid circular dependency
// (permissions.ts imports SandboxManager, bashPermissions.ts imports permissions.ts)
function permissionRuleValueFromString(
  ruleString: string,
): PermissionRuleValue {
  const matches = ruleString.match(/^([^(]+)\(([^)]+)\)$/)
  if (!matches) {
    return { toolName: ruleString }
  }
  const toolName = matches[1]
  const ruleContent = matches[2]
  if (!toolName || !ruleContent) {
    return { toolName: ruleString }
  }
  return { toolName, ruleContent }
}

function permissionRuleExtractPrefix(permissionRule: string): string | null {
  const match = permissionRule.match(/^(.+):\*$/)
  return match?.[1] ?? null
}

/**
 * Resolve Claude Code-specific path patterns for sandbox-runtime.
 *
 * Claude Code uses special path prefixes in permission rules:
 * - `//path` → absolute from filesystem root (becomes `/path`)
 * - `/path` → relative to settings file directory (becomes `$SETTINGS_DIR/path`)
 * - `~/path` → passed through (sandbox-runtime handles this)
 * - `./path` or `path` → passed through (sandbox-runtime handles this)
 *
 * This function only handles CC-specific conventions (`//` and `/`).
 * Standard path patterns like `~/` and relative paths are passed through
 * for sandbox-runtime's normalizePathForSandbox to handle.
 *
 * @param pattern The path pattern from a permission rule
 * @param source The settings source this pattern came from (needed to resolve `/path` patterns)
 */
export function resolvePathPatternForSandbox(
  pattern: string,
  source: SettingSource,
): string {
  // Handle // prefix - absolute from root (CC-specific convention)
  if (pattern.startsWith('//')) {
    return pattern.slice(1) // "//.aws/**" → "/.aws/**"
  }

  // Handle / prefix - relative to settings file directory (CC-specific convention)
  // Note: ~/path and relative paths are passed through for sandbox-runtime to handle
  if (pattern.startsWith('/') && !pattern.startsWith('//')) {
    const root = getSettingsRootPathForSource(source)
    // Pattern like "/foo/**" becomes "${root}/foo/**"
    return resolve(root, pattern.slice(1))
  }

  // Other patterns (~/path, ./path, path) pass through as-is
  // sandbox-runtime's normalizePathForSandbox will handle them
  return pattern
}

/**
 * Resolve paths from sandbox.filesystem.* settings (allowWrite, denyWrite, etc).
 *
 * Unlike permission rules (Edit/Read), these settings use standard path semantics:
 * - `/path` → absolute path (as written, NOT settings-relative)
 * - `~/path` → expanded to home directory
 * - `./path` or `path` → relative to settings file directory
 * - `//path` → absolute (legacy permission-rule syntax, accepted for compat)
 *
 * Fix for #30067: resolvePathPatternForSandbox treats `/Users/foo/.cargo` as
 * settings-relative (permission-rule convention). Users reasonably expect
 * absolute paths in sandbox.filesystem.allowWrite to work as-is.
 *
 * Also expands `~` here rather than relying on sandbox-runtime, because
 * sandbox-runtime's getFsWriteConfig() does not call normalizePathForSandbox
 * on allowWrite paths (it only strips trailing glob suffixes).
 */
export function resolveSandboxFilesystemPath(
  pattern: string,
  source: SettingSource,
): string {
  // Legacy permission-rule escape: //path → /path. Kept for compat with
  // users who worked around #30067 by writing //Users/foo/.cargo in config.
  if (pattern.startsWith('//')) return pattern.slice(1)
  return expandPath(pattern, getSettingsRootPathForSource(source))
}

/**
 * Check if only managed sandbox domains should be used.
 * This is true when policySettings has sandbox.network.allowManagedDomainsOnly: true
 */
export function shouldAllowManagedSandboxDomainsOnly(): boolean {
  return (
    getSettingsForSource('policySettings')?.sandbox?.network
      ?.allowManagedDomainsOnly === true
  )
}

// Sources the repo cannot write: settings that loosen the sandbox or hand it
// credentials are only honored from these. Highest priority first.
const TRUSTED_SANDBOX_SOURCES = [
  'policySettings',
  'flagSettings',
  'userSettings',
] as const

function isTrustedSandboxSource(source: SettingSource): boolean {
  return (TRUSTED_SANDBOX_SOURCES as readonly string[]).includes(source)
}

function trustedSandboxValue<T>(
  pick: (sandbox: NonNullable<SettingsJson['sandbox']>) => T | undefined,
): T | undefined {
  for (const source of TRUSTED_SANDBOX_SOURCES.filter(isSettingSourceEnabled)) {
    const sandbox = getSettingsForSource(source)?.sandbox
    const value = sandbox ? pick(sandbox) : undefined
    if (value !== undefined) return value
  }
  return undefined
}

function isUnsandboxedFallbackLocked(): boolean {
  return (['policySettings', 'flagSettings'] as const).some(
    source =>
      getSettingsForSource(source)?.sandbox?.allowUnsandboxedCommands === false,
  )
}

// An admin mandates the sandbox: the repo may not loosen its network or
// exempt commands.
export function isSandboxMandated(): boolean {
  return isUnsandboxedFallbackLocked() || shouldAllowManagedSandboxDomainsOnly()
}

function trustedSandboxSettings(): SettingsJson[] {
  return TRUSTED_SANDBOX_SOURCES.filter(isSettingSourceEnabled).flatMap(
    source => getSettingsForSource(source) ?? [],
  )
}

function trustedSandboxList<T>(
  pick: (sandbox: NonNullable<SettingsJson['sandbox']>) => T[] | undefined,
): T[] {
  return [
    ...new Set(
      trustedSandboxSettings().flatMap(s => (s.sandbox && pick(s.sandbox)) ?? []),
    ),
  ]
}

function webFetchDomains(rules: string[] | undefined): string[] {
  return (rules ?? []).flatMap(ruleString => {
    const rule = permissionRuleValueFromString(ruleString)
    return rule.toolName === WEB_FETCH_TOOL_NAME &&
      rule.ruleContent?.startsWith('domain:')
      ? [rule.ruleContent.substring('domain:'.length)]
      : []
  })
}

/**
 * The configured allowlist is the whole allowlist: allowManagedDomainsOnly
 * or a strict allowlist from a source the repo cannot write.
 */
function isAllowlistClosed(): boolean {
  return (
    shouldAllowManagedSandboxDomainsOnly() ||
    trustedSandboxSettings().some(
      s => s.sandbox?.network?.strictAllowlist === true,
    )
  )
}

// A trusted deny list or strict allowlist: the repo may not replace the
// filtering proxy.
function hasTrustedNetworkFilter(): boolean {
  if (isSandboxMandated() || trustedSandboxValue(sb => sb.network?.strictAllowlist)) {
    return true
  }
  return (['policySettings', 'flagSettings'] as const).some(source => {
    const settings = getSettingsForSource(source)
    return (
      (settings?.sandbox?.network?.deniedDomains?.length ?? 0) > 0 ||
      webFetchDomains(settings?.permissions?.deny).length > 0
    )
  })
}

let loggedDroppedRepoNetwork = false

function repoNetworkKeysSet(keys: readonly string[]): string[] {
  return keys.filter(key =>
    (['projectSettings', 'localSettings'] as const).some(source => {
      if (!isSettingSourceEnabled(source)) return false
      const value = (
        getSettingsForSource(source)?.sandbox?.network as
          | Record<string, unknown>
          | undefined
      )?.[key]
      return value !== undefined && value !== false
    }),
  )
}

/**
 * Check if only managed excludedCommands should be honored (official 2.1.341).
 */
export function shouldAllowManagedExcludedCommandsOnly(): boolean {
  return (
    getSettingsForSource('policySettings')?.sandbox
      ?.allowManagedExcludedCommandsOnly === true
  )
}

const LINUX_SYSTEM_BIN_DIRS = [
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
] as const

/**
 * Official 2.1.341: on Linux/WSL, prefer system-installed bwrap/socat over
 * user-writable PATH entries unless managed policySettings overrides the path.
 */
export function resolveLinuxSandboxBinary(
  name: 'bwrap' | 'socat',
  managedOverride: string | undefined,
  systemDirs: readonly string[] = LINUX_SYSTEM_BIN_DIRS,
): string | undefined {
  if (managedOverride) return managedOverride
  const platform = getPlatform()
  if (platform !== 'linux' && platform !== 'wsl') return undefined
  for (const dir of systemDirs) {
    const candidate = posix.join(dir, name)
    try {
      // eslint-disable-next-line custom-rules/no-sync-fs -- sync sandbox config resolution
      accessSync(candidate, fsConstants.X_OK)
      // eslint-disable-next-line custom-rules/no-sync-fs -- sync sandbox config resolution
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // Try next system directory
    }
  }
  return undefined
}

/**
 * Local SSH, cloud, and identity credential paths hidden by the default
 * `sandbox.credentials.preset` on macOS and Linux/WSL (official 2.1.346).
 * Users/admins may re-open individual paths via `sandbox.filesystem.allowRead`
 * or disable the preset in trusted settings via `sandbox.credentials.preset: "none"`.
 */
export const DEFAULT_CREDENTIAL_PRESET_RELATIVE_PATHS = [
  '.ssh',
  '.aws',
  '.okta',
  '.gnupg',
  '.kube',
  '.azure',
  '.config/gcloud',
  '.config/gh',
  '.docker/config.json',
  '.git-credentials',
  '.netrc',
] as const

export function isCredentialPresetEnabled(): boolean {
  const platform = getPlatform()
  if (platform === 'windows') return false
  return trustedSandboxValue(sb => sb.credentials?.preset) !== 'none'
}

export function getCredentialPresetDenyReadPaths(): string[] {
  if (!isCredentialPresetEnabled()) return []
  const home = process.env.HOME || homedir()
  if (!home) return []
  return DEFAULT_CREDENTIAL_PRESET_RELATIVE_PATHS.map(rel => resolve(home, rel))
}

export function isAllowNewRepositoriesEnabled(
  settings: SettingsJson = getSettings_DEPRECATED(),
): boolean {
  if (settings.sandbox?.allowNewRepositories === false) return false
  if (isSandboxMandated()) {
    return trustedSandboxValue(sb => sb.allowNewRepositories) === true
  }
  return (
    trustedSandboxValue(sb => sb.allowNewRepositories) === true ||
    settings.sandbox?.allowNewRepositories === true
  )
}

function sanitizeLocalPorts(ports: readonly number[] | undefined): number[] | undefined {
  if (!ports || ports.length === 0) return undefined
  const valid = [
    ...new Set(
      ports.filter(
        p => Number.isInteger(p) && p >= 1 && p <= 65535,
      ),
    ),
  ]
  return valid.length > 0 ? valid : undefined
}

/**
 * Socket, binding and proxy-port allowances. A mandated sandbox takes them
 * only from trusted sources; a trusted network filter only pins the proxy
 * ports.
 */
function networkAllowances(
  network: NonNullable<SettingsJson['sandbox']>['network'],
): Pick<
  SandboxRuntimeConfig['network'],
  | 'allowUnixSockets'
  | 'allowAllUnixSockets'
  | 'allowLocalBinding'
  | 'allowMachLookup'
  | 'httpProxyPort'
  | 'socksProxyPort'
> & { allowLocalPorts?: number[] } {
  const mandated = isSandboxMandated()
  const allLocalPorts = sanitizeLocalPorts(
    SETTING_SOURCES.filter(isSettingSourceEnabled).flatMap(
      s => getSettingsForSource(s)?.sandbox?.network?.allowLocalPorts ?? [],
    ),
  ) ?? sanitizeLocalPorts(network?.allowLocalPorts)
  if (!mandated && !hasTrustedNetworkFilter()) {
    return {
      allowUnixSockets: network?.allowUnixSockets,
      allowAllUnixSockets: network?.allowAllUnixSockets,
      allowLocalBinding: network?.allowLocalBinding,
      allowLocalPorts: allLocalPorts,
      allowMachLookup: network?.allowMachLookup,
      httpProxyPort: network?.httpProxyPort,
      socksProxyPort: network?.socksProxyPort,
    }
  }
  if (!loggedDroppedRepoNetwork) {
    loggedDroppedRepoNetwork = true
    const dropped = repoNetworkKeysSet(
      mandated
        ? [
            'allowUnixSockets',
            'allowAllUnixSockets',
            'allowLocalBinding',
            'allowLocalPorts',
            'allowMachLookup',
            'httpProxyPort',
            'socksProxyPort',
          ]
        : ['httpProxyPort', 'socksProxyPort'],
    )
    if (dropped.length > 0) {
      logForDebugging(
        `[sandbox] ${mandated ? 'admin sandbox mandate' : 'trusted network deny list or strict allowlist'}: ignoring sandbox.network.${dropped.join(', ')} from project/local settings`,
      )
    }
  }
  // Under allowManagedDomainsOnly only managed settings may replace the proxy.
  const policyNetwork = getSettingsForSource('policySettings')?.sandbox?.network
  const ports = shouldAllowManagedSandboxDomainsOnly()
    ? {
        httpProxyPort: policyNetwork?.httpProxyPort,
        socksProxyPort: policyNetwork?.socksProxyPort,
      }
    : {
        httpProxyPort: trustedSandboxValue(sb => sb.network?.httpProxyPort),
        socksProxyPort: trustedSandboxValue(sb => sb.network?.socksProxyPort),
      }
  if (!mandated) {
    return {
      allowUnixSockets: network?.allowUnixSockets,
      allowAllUnixSockets: network?.allowAllUnixSockets,
      allowLocalBinding: network?.allowLocalBinding,
      allowLocalPorts: allLocalPorts,
      allowMachLookup: network?.allowMachLookup,
      ...ports,
    }
  }
  // A merged `false` still wins: it can only tighten.
  const trustedFlag = (
    merged: boolean | undefined,
    pick: (sb: NonNullable<SettingsJson['sandbox']>) => boolean | undefined,
  ) => (merged === false ? false : trustedSandboxValue(pick))
  const sockets = trustedSandboxList(sb => sb.network?.allowUnixSockets)
  const mach = trustedSandboxList(sb => sb.network?.allowMachLookup)
  const localPorts = sanitizeLocalPorts(
    trustedSandboxList(sb => sb.network?.allowLocalPorts),
  )
  return {
    allowUnixSockets: sockets.length > 0 ? sockets : undefined,
    allowAllUnixSockets: trustedFlag(
      network?.allowAllUnixSockets,
      sb => sb.network?.allowAllUnixSockets,
    ),
    allowLocalBinding: trustedFlag(
      network?.allowLocalBinding,
      sb => sb.network?.allowLocalBinding,
    ),
    allowLocalPorts: localPorts,
    allowMachLookup: mach.length > 0 ? mach : undefined,
    ...ports,
  }
}

function shouldAllowManagedReadPathsOnly(): boolean {
  return (
    getSettingsForSource('policySettings')?.sandbox?.filesystem
      ?.allowManagedReadPathsOnly === true
  )
}

type FilesystemGrant = { pattern: string; path: string }

function expandStringOrArray(value: string | readonly string[]): string[] {
  return typeof value === 'string' ? [value] : [...value]
}

function filesystemAllowPatterns(
  fs: NonNullable<SettingsJson['sandbox']>['filesystem'],
): string[] {
  const patterns = [...(fs?.allowWrite ?? [])]
  for (const entry of fs?.allow ?? []) {
    patterns.push(
      ...(typeof entry === 'string'
        ? [entry]
        : expandStringOrArray(entry.path)),
    )
  }
  return patterns
}

function filesystemDenyPatterns(
  fs: NonNullable<SettingsJson['sandbox']>['filesystem'],
): { denyRead: string[]; denyWrite: string[] } {
  const denyRead = [...(fs?.denyRead ?? [])]
  const denyWrite = [...(fs?.denyWrite ?? [])]
  for (const entry of fs?.deny ?? []) {
    if (typeof entry === 'string') {
      denyRead.push(entry)
      denyWrite.push(entry)
    } else {
      const paths = expandStringOrArray(entry.path)
      denyWrite.push(...paths)
      if (entry.access !== 'write') {
        denyRead.push(...paths)
      }
    }
  }
  return { denyRead, denyWrite }
}

function networkAllowDomainsFromConfig(
  net: NonNullable<SettingsJson['sandbox']>['network'],
): string[] {
  const domains = [...(net?.allowedDomains ?? [])]
  for (const entry of net?.allow ?? []) {
    if (typeof entry === 'string') {
      domains.push(entry)
    } else if (
      entry.path === undefined &&
      entry.access === undefined &&
      entry.when === undefined
    ) {
      domains.push(...expandStringOrArray(entry.domain))
    }
  }
  return domains
}

function networkDenyDomainsFromConfig(
  net: NonNullable<SettingsJson['sandbox']>['network'],
): string[] {
  const domains = [...(net?.deniedDomains ?? [])]
  for (const entry of net?.deny ?? []) {
    if (typeof entry === 'string') {
      domains.push(entry)
    } else if (entry.path === undefined && entry.access === undefined) {
      domains.push(...expandStringOrArray(entry.domain))
    }
  }
  return domains
}

/**
 * sandbox.filesystem allowRead/allowWrite (and 2.1.358 allow/deny aliases) as
 * the sandbox enforces them, without the built-in grants (cwd, temp dir,
 * --add-dir, Edit rules). Each grant keeps its settings pattern next to the
 * resolved path.
 */
export function getConfiguredFilesystemGrants(): {
  allowRead: FilesystemGrant[]
  allowWrite: FilesystemGrant[]
} {
  const allowWrite: FilesystemGrant[] = []
  const allowRead: FilesystemGrant[] = []
  const repoAllowRead: FilesystemGrant[] = []
  const trustedDenyRead: string[] = [...getCredentialPresetDenyReadPaths()]
  for (const source of SETTING_SOURCES.filter(isSettingSourceEnabled)) {
    const fs = getSettingsForSource(source)?.sandbox?.filesystem
    if (!fs) continue
    const grant = (pattern: string) => ({
      pattern,
      path: resolveSandboxFilesystemPath(pattern, source),
    })
    allowWrite.push(...filesystemAllowPatterns(fs).map(grant))
    if (isTrustedSandboxSource(source)) {
      for (const p of filesystemDenyPatterns(fs).denyRead) {
        trustedDenyRead.push(resolveSandboxFilesystemPath(p, source))
      }
    }
    if (!shouldAllowManagedReadPathsOnly() || source === 'policySettings') {
      const grants = (fs.allowRead || []).map(grant)
      if (isTrustedSandboxSource(source)) allowRead.push(...grants)
      else repoAllowRead.push(...grants)
    }
  }
  // Under a locked sandbox, the repo's allowRead cannot re-open a path that
  // trusted settings deny, nor use globs or network paths to do so; carving
  // out of the repo's own denyRead still works.
  const overlaps = (a: string, b: string) =>
    a === b || a.startsWith(b + sep) || b.startsWith(a + sep)
  allowRead.push(
    ...(isUnsandboxedFallbackLocked()
      ? repoAllowRead.filter(
          ({ path }) =>
            !/[*?[\]{}]/.test(path) &&
            !path.startsWith('//') &&
            !trustedDenyRead.some(d => overlaps(path, d)),
        )
      : repoAllowRead),
  )
  return { allowRead, allowWrite }
}

/** Socket and binding allowances from the merged settings, as enforced. */
export function getConfiguredNetworkAllowances(): ReturnType<
  typeof networkAllowances
> {
  return networkAllowances(getSettings_DEPRECATED()?.sandbox?.network)
}

/**
 * The unsandboxed fallback is held closed (allowUnsandboxedCommands: false)
 * by policy, a --settings file or user settings, so the project cannot
 * reopen it.
 */
export function isUnsandboxedFallbackClosedByTrustedSource(): boolean {
  return TRUSTED_SANDBOX_SOURCES.filter(isSettingSourceEnabled).some(
    source =>
      getSettingsForSource(source)?.sandbox?.allowUnsandboxedCommands === false,
  )
}

/**
 * Convert Claude Code settings format to SandboxRuntimeConfig format
 * (Function exported for testing)
 *
 * @param settings Merged settings (used for sandbox config like network, ripgrep, etc.)
 */
export function convertToSandboxRuntimeConfig(
  settings: SettingsJson,
): SandboxRuntimeConfig {
  const permissions = settings.permissions || {}

  // Extract network domains from WebFetch rules
  const allowedDomains: string[] = []
  const deniedDomains: string[] = []

  // When allowManagedSandboxDomainsOnly is enabled, only use domains from policy settings
  if (shouldAllowManagedSandboxDomainsOnly()) {
    const policySettings = getSettingsForSource('policySettings')
    allowedDomains.push(
      ...networkAllowDomainsFromConfig(policySettings?.sandbox?.network),
      ...webFetchDomains(policySettings?.permissions?.allow),
    )
  } else if (
    isSandboxMandated() ||
    trustedSandboxValue(sb => sb.network?.strictAllowlist)
  ) {
    // The repo's own settings cannot extend a mandated sandbox or a strict
    // allowlist.
    allowedDomains.push(
      ...trustedSandboxList(sb => networkAllowDomainsFromConfig(sb.network)),
      ...new Set(
        trustedSandboxSettings().flatMap(s =>
          webFetchDomains(s.permissions?.allow),
        ),
      ),
    )
  } else {
    for (const source of SETTING_SOURCES.filter(isSettingSourceEnabled)) {
      allowedDomains.push(
        ...networkAllowDomainsFromConfig(
          getSettingsForSource(source)?.sandbox?.network,
        ),
      )
    }
    allowedDomains.push(...webFetchDomains(permissions.allow))
  }

  deniedDomains.push(...webFetchDomains(permissions.deny))
  deniedDomains.push(...networkDenyDomainsFromConfig(settings.sandbox?.network))

  // Extract filesystem paths from Edit and Read rules
  // Always include current directory and Claude temp directory as writable
  // The temp directory is needed for Shell.ts cwd tracking files
  const allowWrite: string[] = ['.', getClaudeTempDir()]
  // srt-win drops a write grant on a path that does not exist yet.
  if (getPlatform() === 'windows') {
    try {
      mkdirSync(getClaudeTempDir(), { recursive: true })
    } catch (error) {
      logForDebugging(`Failed to create ${getClaudeTempDir()}: ${error}`)
    }
  }
  const denyWrite: string[] = []
  const denyRead: string[] = [...getCredentialPresetDenyReadPaths()]
  const allowRead: string[] = []

  // Always deny writes to settings.json files to prevent sandbox escape
  // This blocks settings in the original working directory (where Claude Code started)
  const settingsPaths = SETTING_SOURCES.map(source =>
    getSettingsFilePathForSource(source),
  ).filter((p): p is string => p !== undefined)
  denyWrite.push(...settingsPaths)
  const sharedUserSettings = getSharedUserSettingsFilePath()
  if (sharedUserSettings) denyWrite.push(sharedUserSettings)
  denyWrite.push(getManagedSettingsDropInDir())

  // Also block settings files in the current working directory if it differs from original
  // This handles the case where the user has cd'd to a different directory
  const cwd = getCwdState()
  const originalCwd = getOriginalCwd()
  if (cwd !== originalCwd) {
    denyWrite.push(resolve(cwd, '.claude', 'settings.json'))
    denyWrite.push(resolve(cwd, '.claude', 'settings.local.json'))
  }

  // Block writes to .claude/skills in both original and current working directories.
  // The sandbox-runtime's getDangerousDirectories() protects .claude/commands and
  // .claude/agents but not .claude/skills. Skills have the same privilege level
  // (auto-discovered, auto-loaded, full Claude capabilities) so they need the
  // same OS-level sandbox protection.
  denyWrite.push(resolve(originalCwd, '.claude', 'skills'))
  if (cwd !== originalCwd) {
    denyWrite.push(resolve(cwd, '.claude', 'skills'))
  }

  // --plugin-dir code is reloaded and run outside the sandbox.
  for (const dir of [...getInlinePlugins(), ...getInlinePluginsNoMcp()]) {
    denyWrite.push(resolve(originalCwd, dir))
  }

  // SECURITY: Git's is_git_directory() treats cwd as a bare repo if it has
  // HEAD + objects/ + refs/. An attacker planting these (plus a config with
  // core.fsmonitor) escapes the sandbox when Claude's unsandboxed git runs.
  //
  // Unconditionally denying these paths makes sandbox-runtime mount
  // /dev/null at non-existent ones, which (a) leaves a 0-byte HEAD stub on
  // the host and (b) breaks `git log HEAD` inside bwrap ("ambiguous argument").
  // So: if a file exists, denyWrite (ro-bind in place, no stub). If not, scrub
  // it post-command in scrubBareGitRepoFiles() — planted files are gone before
  // unsandboxed git runs; inside the command, git is itself sandboxed.
  // Outside an existing bare-repo layout, project folders named `hooks/` or
  // `config/` stay writable and a planted bare repo is broken by scrubbing
  // only the HEAD/objects/refs it added.
  bareGitRepoScrubDirs.length = 0
  const bareGitRepoFiles = ['HEAD', 'objects', 'refs', 'hooks', 'config']
  for (const dir of cwd === originalCwd ? [originalCwd] : [originalCwd, cwd]) {
    // eslint-disable-next-line custom-rules/no-sync-fs -- refreshConfig() must be sync
    const isBareRepo = BARE_GIT_REPO_MARKERS.every(f => existsSync(resolve(dir, f)))
    const planted: string[] = []
    for (const gitFile of bareGitRepoFiles) {
      const p = resolve(dir, gitFile)
      let stat
      try {
        // eslint-disable-next-line custom-rules/no-sync-fs -- refreshConfig() must be sync
        stat = statSync(p)
      } catch {
        if (isBareRepo || BARE_GIT_REPO_MARKERS.includes(gitFile)) {
          planted.push(p)
        }
        continue
      }
      if (
        isBareRepo ||
        BARE_GIT_REPO_MARKERS.includes(gitFile) ||
        (gitFile === 'config' && !stat.isDirectory())
      ) {
        denyWrite.push(p)
      }
    }
    bareGitRepoScrubDirs.push({ dir, planted })
  }

  // If we detected a git worktree during initialize(), the main repo path is
  // cached in worktreeMainRepoPath. Git operations in a worktree need write
  // access to the main repo's .git directory for index.lock etc.
  // This is resolved once at init time (worktree status doesn't change mid-session).
  // Only the shared .git is opened, and its hooks and config stay read-only
  // because unsandboxed git runs them.
  if (worktreeMainRepoPath && worktreeMainRepoPath !== cwd) {
    const gitDir = join(worktreeMainRepoPath, '.git')
    allowWrite.push(gitDir)
    denyWrite.push(join(gitDir, 'hooks'), join(gitDir, 'config'))
  }

  // Include directories added via --add-dir CLI flag or /add-dir command.
  // These must be in allowWrite so that Bash commands (which run inside the
  // sandbox) can access them — not just file tools, which check permissions
  // at the app level via pathInAllowedWorkingPath().
  // Two sources: persisted in settings, and session-only in bootstrap state.
  const additionalDirs = new Set([
    ...(settings.permissions?.additionalDirectories || []),
    ...getAdditionalDirectoriesForClaudeMd(),
  ])
  allowWrite.push(...additionalDirs)

  // Iterate through each settings source to resolve paths correctly
  // Path patterns like `/foo` are relative to the settings file directory,
  // so we need to know which source each rule came from
  for (const source of SETTING_SOURCES.filter(isSettingSourceEnabled)) {
    const sourceSettings = getSettingsForSource(source)

    // Extract filesystem paths from permission rules
    if (sourceSettings?.permissions) {
      for (const ruleString of sourceSettings.permissions.allow || []) {
        const rule = permissionRuleValueFromString(ruleString)
        if (rule.toolName === FILE_EDIT_TOOL_NAME && rule.ruleContent) {
          allowWrite.push(
            resolvePathPatternForSandbox(rule.ruleContent, source),
          )
        }
      }

      for (const ruleString of sourceSettings.permissions.deny || []) {
        const rule = permissionRuleValueFromString(ruleString)
        if (rule.toolName === FILE_EDIT_TOOL_NAME && rule.ruleContent) {
          denyWrite.push(resolvePathPatternForSandbox(rule.ruleContent, source))
        }
        if (rule.toolName === FILE_READ_TOOL_NAME && rule.ruleContent) {
          denyRead.push(resolvePathPatternForSandbox(rule.ruleContent, source))
        }
      }
    }

    // Extract filesystem paths from sandbox.filesystem settings
    // sandbox.filesystem.* uses standard path semantics (/path = absolute),
    // NOT the permission-rule convention (/path = settings-relative). #30067
    const fs = sourceSettings?.sandbox?.filesystem
    if (fs) {
      const normalizedDeny = filesystemDenyPatterns(fs)
      for (const p of normalizedDeny.denyWrite) {
        denyWrite.push(resolveSandboxFilesystemPath(p, source))
      }
      for (const p of normalizedDeny.denyRead) {
        denyRead.push(resolveSandboxFilesystemPath(p, source))
      }
    }
  }
  const grants = getConfiguredFilesystemGrants()
  allowWrite.push(...grants.allowWrite.map(g => g.path))
  allowRead.push(...grants.allowRead.map(g => g.path))
  // Ripgrep config for sandbox. User settings take priority; otherwise pass our rg.
  // In embedded mode (argv0='rg' dispatch), sandbox-runtime spawns with argv0 set.
  // Project settings cannot swap the binary the sandbox runs.
  const { rgPath, rgArgs, argv0 } = ripgrepCommand()
  const ripgrepConfig = trustedSandboxValue(sb => sb.ripgrep) ?? {
    command: rgPath,
    args: rgArgs,
    argv0,
  }

  // An admin who deployed filesystem restrictions must not have them switched
  // off by a user-writable file.
  const policySandbox = getSettingsForSource('policySettings')?.sandbox
  const filesystemDisabled =
    policySandbox?.filesystem !== undefined ||
    policySandbox?.credentials?.files?.some(f => f.mode === 'deny')
      ? policySandbox?.filesystem?.disabled
      : trustedSandboxValue(
          sb =>
            sb.filesystem?.disabled ??
            (sb.limits === 'network' ? true : undefined),
        )

  const credentialFiles: NonNullable<
    NonNullable<SandboxRuntimeConfig['credentials']>['files']
  > = []
  const credentialEnvVars: NonNullable<
    NonNullable<SandboxRuntimeConfig['credentials']>['envVars']
  > = []
  // The repo may add deny entries; mask entries (real values injected at the
  // proxy) only come from trusted sources.
  for (const source of SETTING_SOURCES.filter(isSettingSourceEnabled)) {
    const trusted = isTrustedSandboxSource(source)
    const credentials = getSettingsForSource(source)?.sandbox?.credentials
    for (const file of credentials?.files ?? []) {
      if (trusted || file.mode === 'deny') {
        credentialFiles.push({
          ...file,
          path: resolveSandboxFilesystemPath(file.path, source),
        })
      }
    }
    credentialEnvVars.push(
      ...(credentials?.envVars ?? []).filter(v => trusted || v.mode === 'deny'),
    )
  }
  const hasCredentials =
    credentialFiles.length > 0 || credentialEnvVars.length > 0

  const { allowLocalPorts: _allowLocalPorts, ...runtimeNetworkAllowances } =
    networkAllowances(settings.sandbox?.network)
  const resolvedBwrapPath = resolveLinuxSandboxBinary(
    'bwrap',
    policySandbox?.bwrapPath,
  )
  const resolvedSocatPath = resolveLinuxSandboxBinary(
    'socat',
    policySandbox?.socatPath,
  )

  return {
    network: {
      allowedDomains,
      deniedDomains,
      ...runtimeNetworkAllowances,
      strictAllowlist: trustedSandboxValue(sb => sb.network?.strictAllowlist),
      tlsTerminate: trustedSandboxValue(sb => sb.network?.tlsTerminate),
    },
    filesystem: {
      denyRead: [...new Set(denyRead)],
      allowRead,
      allowWrite,
      denyWrite:
        getPlatform() === 'windows'
          ? denyWrite.filter(p => isInsideWindowsWriteGrant(p, allowWrite))
          : denyWrite,
      disabled: filesystemDisabled,
    },
    ...(hasCredentials && {
      credentials: {
        files: credentialFiles,
        envVars: credentialEnvVars,
        allowPlaintextInject: trustedSandboxValue(
          sb => sb.credentials?.allowPlaintextInject,
        ),
        awsPairs: trustedSandboxValue(sb => sb.credentials?.awsPairs),
        sigv4: trustedSandboxValue(sb => sb.credentials?.sigv4),
      },
    }),
    ignoreViolations: settings.sandbox?.ignoreViolations,
    enableWeakerNestedSandbox: settings.sandbox?.enableWeakerNestedSandbox,
    // Only a trusted source may turn it on; a merged `false` still wins.
    allowNestedUserNamespaces:
      settings.sandbox?.allowNestedUserNamespaces === false
        ? false
        : trustedSandboxValue(sb => sb.allowNestedUserNamespaces),
    enableWeakerNetworkIsolation:
      settings.sandbox?.enableWeakerNetworkIsolation,
    allowAppleEvents: settings.sandbox?.allowAppleEvents,
    ripgrep: ripgrepConfig,
    bwrapPath: resolvedBwrapPath,
    socatPath: resolvedSocatPath,
    ...((getPlatform() === 'linux' || getPlatform() === 'wsl') &&
      getApplySeccompPath() && {
        seccomp: { applyPath: getApplySeccompPath()! },
      }),
    ...(getPlatform() === 'windows' &&
      getSrtWinPath() && {
        windows: {
          sandboxUser: WINDOWS_SANDBOX_USER,
          srtWin: { path: getSrtWinPath()! },
        },
      }),
  }
}

/**
 * The Windows sandbox user can write only where it is granted, so a write
 * deny outside every grant changes nothing. srt-win still stamps each one,
 * and stamping under the user's profile or Program Files is slow or fails.
 */
function isInsideWindowsWriteGrant(
  path: string,
  allowWrite: string[],
): boolean {
  // Compare long names: a grant and a deny may spell one folder in 8.3 form.
  const longPath = (p: string): string => {
    const rest: string[] = []
    for (let dir = resolve(getCwdState(), p); ; ) {
      try {
        return join(realpathSync.native(dir), ...rest)
      } catch {
        const parent = dirname(dir)
        if (parent === dir) return resolve(getCwdState(), p)
        rest.unshift(basename(dir))
        dir = parent
      }
    }
  }
  const target = longPath(path)
  return allowWrite.some(root => pathInWorkingPath(target, longPath(root)))
}

/**
 * apply-seccomp, which the Linux sandbox spawns to block unix sockets. The
 * compiled binary embeds it; a source checkout lets the runtime find its
 * vendored copy.
 */
export const getApplySeccompPath = memoize((): string | undefined => {
  const sourcePath = readableEmbeddedSource(
    'CLAUDE_CODE_EMBEDDED_APPLY_SECCOMP_PATH',
  )
  const version = process.env.CLAUDE_CODE_EMBEDDED_APPLY_SECCOMP_VERSION
  if (!sourcePath || !version) return undefined
  return extractEmbeddedBinary(
    sourcePath,
    join(CACHE_PATHS.applySeccomp(), `${version}-${process.arch}`, 'apply-seccomp'),
  )
})

/**
 * srt-win.exe, which the Windows sandbox spawns. The compiled binary embeds
 * it; a source checkout uses the runtime's vendored copy.
 */
export const getSrtWinPath = memoize((): string | undefined => {
  const sourcePath = readableEmbeddedSource(
    'CLAUDE_CODE_EMBEDDED_SRT_WIN_PATH',
  )
  const version = process.env.CLAUDE_CODE_EMBEDDED_SRT_WIN_VERSION
  if (sourcePath && version) {
    return extractEmbeddedBinary(
      sourcePath,
      join(CACHE_PATHS.srtWin(), `${version}-${process.arch}`, 'srt-win.exe'),
    )
  }
  return existsSync(VENDORED_SRT_WIN_EXE) ? VENDORED_SRT_WIN_EXE : undefined
})

// ============================================================================
// Claude CLI-specific state
// ============================================================================

let initializationPromise: Promise<void> | undefined
let settingsSubscriptionCleanup: (() => void) | undefined

// Cached main repo path for git worktrees, resolved once during initialize().
// In a worktree, .git is a file containing "gitdir: /path/to/main/repo/.git/worktrees/name".
// undefined = not yet resolved; null = not a worktree or detection failed.
let worktreeMainRepoPath: string | null | undefined

// Git treats a folder holding all of these as a bare repo.
const BARE_GIT_REPO_MARKERS = ['HEAD', 'objects', 'refs']

// Bare-repo files at cwd that didn't exist at config time and should be
// scrubbed if they complete a bare-repo layout after a sandboxed command:
// the missing markers, or hooks/config when the layout already existed.
// See anthropics/claude-code#29316.
const bareGitRepoScrubDirs: Array<{ dir: string; planted: string[] }> = []

/**
 * Delete bare-repo files planted at cwd during a sandboxed command, before
 * Claude's unsandboxed git calls can see them. See the SECURITY block above
 * bareGitRepoFiles. anthropics/claude-code#29316.
 */
function scrubBareGitRepoFiles(): void {
  for (const { dir, planted } of bareGitRepoScrubDirs) {
    // eslint-disable-next-line custom-rules/no-sync-fs -- cleanupAfterCommand must be sync (Shell.ts:367)
    if (!BARE_GIT_REPO_MARKERS.every(f => existsSync(resolve(dir, f)))) {
      continue
    }
    for (const p of planted) {
      try {
        // eslint-disable-next-line custom-rules/no-sync-fs -- cleanupAfterCommand must be sync (Shell.ts:367)
        rmSync(p, { recursive: true })
        logForDebugging(`[Sandbox] scrubbed planted bare-repo file: ${p}`)
      } catch {
        // ENOENT: this one was not planted
      }
    }
  }
}

/**
 * Detect if cwd is a git worktree and resolve the main repo path.
 * Called once during initialize() and cached for the session.
 * In a worktree, .git is a file (not a directory) containing "gitdir: ...".
 * If .git is a directory, readFile throws EISDIR and we return null.
 */
async function detectWorktreeMainRepoPath(cwd: string): Promise<string | null> {
  const gitPath = join(cwd, '.git')
  try {
    const gitContent = await readFile(gitPath, { encoding: 'utf8' })
    const gitdirMatch = gitContent.match(/^gitdir:\s*(.+)$/m)
    if (!gitdirMatch?.[1]) {
      return null
    }
    // gitdir may be relative (rare, but git accepts it) — resolve against cwd
    const gitdir = resolve(cwd, gitdirMatch[1].trim())
    // gitdir format: /path/to/main/repo/.git/worktrees/worktree-name
    // Match the /.git/worktrees/ segment specifically — indexOf('.git') alone
    // would false-match paths like /home/user/.github-projects/...
    const marker = `${sep}.git${sep}worktrees${sep}`
    const markerIndex = gitdir.lastIndexOf(marker)
    if (markerIndex > 0) {
      return gitdir.substring(0, markerIndex)
    }
    return null
  } catch {
    // Not in a worktree, .git is a directory (EISDIR), or can't read .git file
    return null
  }
}

/**
 * Check if dependencies are available (memoized)
 * Returns { errors, warnings } - errors mean sandbox cannot run
 */
const checkDependencies = memoize((): SandboxDependencyCheck => {
  if (getPlatform() === 'windows') return checkWindowsDependencies()
  const { rgPath, rgArgs } = ripgrepCommand()
  const result = BaseSandboxManager.checkDependencies({
    command: rgPath,
    args: rgArgs,
  })
  const { bwrapPath, socatPath } =
    getSettingsForSource('policySettings')?.sandbox ?? {}
  const platform = getPlatform()
  const applyPath = getApplySeccompPath()
  if (
    (!bwrapPath && !socatPath && !applyPath) ||
    (platform !== 'linux' && platform !== 'wsl')
  ) {
    return result
  }
  // The runtime only reads binary overrides from an initialized config, so
  // swap its default findings for ones against the overrides.
  const onPath = checkLinuxDependencies({})
  const overridden = checkLinuxDependencies({
    bwrapPath,
    socatPath,
    seccompConfig: applyPath ? { applyPath } : undefined,
  })
  return {
    errors: [
      ...result.errors.filter(e => !onPath.errors.includes(e)),
      ...overridden.errors,
    ],
    warnings: [
      ...result.warnings.filter(w => !onPath.warnings.includes(w)),
      ...overridden.warnings,
    ],
  }
})

// Official's account name: both builds then share one install (srt-win refuses
// a second install under another name).
export const WINDOWS_SANDBOX_USER = 'ClaudeCodeSandbox'

/**
 * The runtime only finds srt-win through an initialized config, so probe the
 * install here. srt-win starts the command as the sandbox user, which
 * needs read and execute on srt-win.exe itself; the extracted copy lives in
 * the user's profile, which that user cannot read.
 */
function checkWindowsDependencies(): SandboxDependencyCheck {
  const path = getSrtWinPath()
  if (!path) {
    return { errors: ['srt-win.exe not found'], warnings: [] }
  }
  let sid: string | undefined
  let groupSid: string | undefined
  try {
    const user = getWindowsSandboxUserStatus({
      srtWin: resolveSrtWin({ path }),
    })
    if (user.provisioned && user.credPresent) {
      sid = user.sid
      groupSid = user.groupSid
    }
  } catch (error) {
    return {
      errors: [`srt-win user status failed: ${errorMessage(error)}`],
      warnings: [],
    }
  }
  if (!sid) {
    return {
      errors: [
        'the Windows sandbox is not installed (run `claude sandbox install`, one UAC prompt)',
      ],
      warnings: [],
    }
  }
  try {
    execFileSync('icacls', [path, '/grant', `*${sid}:RX`], {
      stdio: 'ignore',
      windowsHide: true,
    })
  } catch (error) {
    return {
      errors: [`could not let the sandbox user run ${path}: ${errorMessage(error)}`],
      warnings: [],
    }
  }
  grantWindowsParentFolders(groupSid ?? sid)
  return { errors: [], warnings: [] }
}

/**
 * The sandbox user cannot read the attributes of the folders in the user's
 * profile, so a sandboxed process cannot take a project there as its working
 * directory: PowerShell starts in the drive root. Grant that right on each
 * folder between the profile and the project, and only synchronize on the
 * profile itself.
 */
function grantWindowsParentFolders(sid: string): void {
  try {
    const home = realpathSync.native(userInfo().homedir)
    const project = realpathSync.native(getOriginalCwd())
    const rel = relative(home, project)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return
    const parts = rel.split(sep)
    for (let i = 0; i < parts.length; i++) {
      const folder = join(home, ...parts.slice(0, i))
      execFileSync(
        'icacls',
        [folder, '/grant', `*${sid}:${i === 0 ? '(S)' : '(RA,S)'}`],
        { stdio: 'ignore', windowsHide: true },
      )
    }
  } catch (error) {
    logForDebugging(
      `[sandbox] could not let the sandbox user reach the project folder: ${errorMessage(error)}`,
      { level: 'warn' },
    )
  }
}

function getSandboxEnabledSetting(): boolean {
  try {
    const settings = getSettings_DEPRECATED()
    return settings?.sandbox?.enabled ?? false
  } catch (error) {
    logForDebugging(`Failed to get settings for sandbox check: ${error}`)
    return false
  }
}

function isAutoAllowBashIfSandboxedEnabled(): boolean {
  const settings = getSettings_DEPRECATED()
  return settings?.sandbox?.autoAllowBashIfSandboxed ?? true
}

function areUnsandboxedCommandsAllowed(): boolean {
  const settings = getSettings_DEPRECATED()
  return settings?.sandbox?.allowUnsandboxedCommands ?? true
}

function isSandboxRequired(): boolean {
  const settings = getSettings_DEPRECATED()
  return (
    getSandboxEnabledSetting() &&
    (settings?.sandbox?.failIfUnavailable ?? false)
  )
}

/**
 * Check if the current platform is supported for sandboxing (memoized)
 * Supports: macOS, Linux, and WSL2+ (WSL1 is not supported)
 */
const isSupportedPlatform = memoize((): boolean => {
  return BaseSandboxManager.isSupportedPlatform()
})

/**
 * Check if the current platform is in the enabledPlatforms list.
 *
 * This is an undocumented setting that allows restricting sandbox to specific platforms.
 * When enabledPlatforms is not set, all supported platforms are allowed.
 *
 * Added to unblock NVIDIA enterprise rollout: they want to enable autoAllowBashIfSandboxed
 * but only on macOS initially, since Linux/WSL sandbox support is newer. This allows
 * setting enabledPlatforms: ["macos"] to disable sandbox (and auto-allow) on other platforms.
 */
function isPlatformInEnabledList(): boolean {
  try {
    const settings = getInitialSettings()
    const enabledPlatforms = (
      settings?.sandbox as { enabledPlatforms?: Platform[] } | undefined
    )?.enabledPlatforms

    if (enabledPlatforms === undefined) {
      return true
    }

    if (enabledPlatforms.length === 0) {
      return false
    }

    const currentPlatform = getPlatform()
    return enabledPlatforms.includes(currentPlatform)
  } catch (error) {
    logForDebugging(`Failed to check enabledPlatforms: ${error}`)
    return true // Default to enabled if we can't read settings
  }
}

/**
 * Check if sandboxing is enabled
 * This checks the user's enabled setting, platform support, and enabledPlatforms restriction
 */
function isSandboxingEnabled(): boolean {
  // Settings first: the dependency probe spawns processes, so skip it for
  // the default (sandbox off) case.
  if (!getSandboxEnabledSetting()) {
    return false
  }

  if (!isSupportedPlatform()) {
    return false
  }

  if (checkDependencies().errors.length > 0) {
    return false
  }

  // Check if current platform is in the enabledPlatforms list (undocumented setting)
  if (!isPlatformInEnabledList()) {
    return false
  }

  return true
}

/**
 * If the user explicitly enabled sandbox (sandbox.enabled: true in settings)
 * but it cannot actually run, return a human-readable reason. Otherwise
 * return undefined.
 *
 * Fix for #34044: previously isSandboxingEnabled() silently returned false
 * when dependencies were missing, giving users zero feedback that their
 * explicit security setting was being ignored. This is a security footgun —
 * users configure allowedDomains expecting enforcement, get none.
 *
 * Call this once at startup (REPL/print) and surface the reason if present.
 * Does not cover the case where the user never enabled sandbox (no noise).
 */
function getSandboxUnavailableReason(): string | undefined {
  // Only warn if user explicitly asked for sandbox. If they didn't enable
  // it, missing deps are irrelevant.
  if (!getSandboxEnabledSetting()) {
    return undefined
  }

  if (!isSupportedPlatform()) {
    const platform = getPlatform()
    if (platform === 'wsl') {
      return 'sandbox.enabled is set but WSL1 is not supported (requires WSL2)'
    }
    return `sandbox.enabled is set but ${platform} is not supported (requires macOS, Linux, WSL2, or Windows)`
  }

  if (!isPlatformInEnabledList()) {
    return `sandbox.enabled is set but ${getPlatform()} is not in sandbox.enabledPlatforms`
  }

  const deps = checkDependencies()
  if (deps.errors.length > 0) {
    const platform = getPlatform()
    const hint =
      platform === 'macos' || platform === 'windows'
        ? 'run /sandbox or /doctor for details'
        : 'install missing tools (e.g. apt install bubblewrap socat) or run /sandbox for details'
    return `sandbox.enabled is set but dependencies are missing: ${deps.errors.join(', ')} · ${hint}`
  }

  return undefined
}

/**
 * Get glob patterns that won't work fully on Linux/WSL
 */
function getLinuxGlobPatternWarnings(): string[] {
  // Only return warnings on Linux/WSL (bubblewrap doesn't support globs)
  const platform = getPlatform()
  if (platform !== 'linux' && platform !== 'wsl') {
    return []
  }

  try {
    const settings = getSettings_DEPRECATED()

    // Only return warnings when sandboxing is enabled (check settings directly, not cached value)
    if (!settings?.sandbox?.enabled) {
      return []
    }

    const permissions = settings?.permissions || {}
    const warnings: string[] = []

    // Helper to check if a path has glob characters (excluding trailing /**)
    const hasGlobs = (path: string): boolean => {
      const stripped = path.replace(/\/\*\*$/, '')
      return /[*?[\]]/.test(stripped)
    }

    // Check all permission rules
    for (const ruleString of [
      ...(permissions.allow || []),
      ...(permissions.deny || []),
    ]) {
      const rule = permissionRuleValueFromString(ruleString)
      if (
        (rule.toolName === FILE_EDIT_TOOL_NAME ||
          rule.toolName === FILE_READ_TOOL_NAME) &&
        rule.ruleContent &&
        hasGlobs(rule.ruleContent)
      ) {
        warnings.push(ruleString)
      }
    }

    return warnings
  } catch (error) {
    logForDebugging(`Failed to get Linux glob pattern warnings: ${error}`)
    return []
  }
}

/**
 * Check if sandbox settings are locked by policy
 */
function areSandboxSettingsLockedByPolicy(): boolean {
  // Check if sandbox settings are explicitly set in any source that overrides localSettings
  // These sources have higher priority than localSettings and would make local changes ineffective
  const overridingSources = ['flagSettings', 'policySettings'] as const

  for (const source of overridingSources) {
    const settings = getSettingsForSource(source)
    if (
      settings?.sandbox?.enabled !== undefined ||
      settings?.sandbox?.autoAllowBashIfSandboxed !== undefined ||
      settings?.sandbox?.allowUnsandboxedCommands !== undefined
    ) {
      return true
    }
  }

  return false
}

/**
 * Set sandbox settings
 */
async function setSandboxSettings(options: {
  enabled?: boolean
  autoAllowBashIfSandboxed?: boolean
  allowUnsandboxedCommands?: boolean
}): Promise<void> {
  const existingSettings = getSettingsForSource('localSettings')

  // Note: Memoized caches auto-invalidate when settings change because they use
  // the settings object as the cache key (new settings object = cache miss)

  updateSettingsForSource('localSettings', {
    sandbox: {
      ...existingSettings?.sandbox,
      ...(options.enabled !== undefined && { enabled: options.enabled }),
      ...(options.autoAllowBashIfSandboxed !== undefined && {
        autoAllowBashIfSandboxed: options.autoAllowBashIfSandboxed,
      }),
      ...(options.allowUnsandboxedCommands !== undefined && {
        allowUnsandboxedCommands: options.allowUnsandboxedCommands,
      }),
    },
  })
}

/**
 * Get excluded commands (commands that should not be sandboxed)
 */
function getExcludedCommands(): string[] {
  if (shouldAllowManagedExcludedCommandsOnly()) {
    return [
      ...(getSettingsForSource('policySettings')?.sandbox?.excludedCommands ??
        []),
    ]
  }
  const settings = getSettings_DEPRECATED()
  const excluded = settings?.sandbox?.excludedCommands ?? []
  // Under an admin-locked sandbox the repo's own settings cannot exempt commands.
  if (!isSandboxMandated()) {
    return excluded
  }
  const trusted = new Set(
    (['userSettings', 'flagSettings', 'policySettings'] as const)
      .filter(isSettingSourceEnabled)
      .flatMap(
        source => getSettingsForSource(source)?.sandbox?.excludedCommands ?? [],
      ),
  )
  return excluded.filter(command => trusted.has(command))
}

/**
 * macOS: /etc/ssl/cert.pem is a stale OpenBSD bundle. Apple's curl falls back to
 * the keychain through com.apple.TrustEvaluationAgent, which Seatbelt blocks, so
 * sandboxed curl rejects sites with newer roots (e.g. example.com since
 * 2026-11). Export the keychain's roots and admin-trusted CAs once and point
 * CURL_CA_BUNDLE and SSL_CERT_FILE at them, unless the user set either.
 */
const exportMacosTrustBundle = memoize(async (dir: string): Promise<string | undefined> => {
  const { stdout, code } = await execFileNoThrow('/usr/bin/security', [
    'find-certificate',
    '-a',
    '-p',
    '/System/Library/Keychains/SystemRootCertificates.keychain',
    '/Library/Keychains/System.keychain',
  ])
  if (code !== 0 || !stdout.includes('BEGIN CERTIFICATE')) return undefined
  const path = posix.join(dir, 'macos-trust-bundle.pem')
  mkdirSync(dir, { recursive: true })
  await writeFile(path, stdout, { mode: 0o644 })
  return path
})

export async function withMacosTrustBundle(wrapped: string, dir: string): Promise<string> {
  if (getPlatform() !== 'macos' || process.env.CURL_CA_BUNDLE || process.env.SSL_CERT_FILE) return wrapped
  const bundle = await exportMacosTrustBundle(dir)
  if (!bundle) return wrapped
  const q = quote([bundle])
  return `CURL_CA_BUNDLE=${q} SSL_CERT_FILE=${q} ${wrapped}`
}

function escapeSbplRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function tryRealpath(p: string): string {
  try {
    // eslint-disable-next-line custom-rules/no-sync-fs -- sync sandbox profile generation
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

function collectPreexistingGitDirs(rootDir: string, maxDepth = 3): string[] {
  const found = new Set<string>()
  const walk = (dir: string, depth: number) => {
    const dotGit = join(dir, '.git')
    try {
      // eslint-disable-next-line custom-rules/no-sync-fs -- sync sandbox profile generation
      if (existsSync(dotGit)) {
        found.add(tryRealpath(dotGit))
        found.add(resolve(dotGit))
      }
    } catch {
      // ignore unreadable entry
    }
    if (depth >= maxDepth) return
    let entries
    try {
      // eslint-disable-next-line custom-rules/no-sync-fs -- sync sandbox profile generation
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (
        !ent.isDirectory() ||
        ent.name === '.git' ||
        ent.name === 'node_modules' ||
        ent.name === 'target' ||
        ent.name === 'dist'
      ) {
        continue
      }
      walk(join(dir, ent.name), depth + 1)
    }
  }
  walk(rootDir, 0)
  return [...found]
}

export function buildMacosSeatbeltProfileAdditions(options: {
  allowLocalPorts?: readonly number[]
  allowNewRepositories?: boolean
  roots?: readonly string[]
  extraExistingGitDirs?: readonly string[]
}): string {
  const lines: string[] = []
  const ports = sanitizeLocalPorts(options.allowLocalPorts)
  if (ports && ports.length > 0) {
    lines.push('; allowLocalPorts (official 2.1.352)')
    for (const port of ports) {
      lines.push(`(allow network-outbound (remote ip "localhost:${port}"))`)
    }
  }

  if (options.allowNewRepositories && options.roots && options.roots.length > 0) {
    lines.push('; allowNewRepositories (official 2.1.346)')
    const canonicalRoots = [
      ...new Set(options.roots.flatMap(r => [resolve(r), tryRealpath(r)])),
    ]
    const existingGitDirs = new Set<string>(
      (options.extraExistingGitDirs ?? []).flatMap(g => [
        resolve(g),
        tryRealpath(g),
      ]),
    )
    for (const root of canonicalRoots) {
      for (const g of collectPreexistingGitDirs(root)) {
        existingGitDirs.add(g)
      }
    }

    for (const root of canonicalRoots) {
      const escapedRoot = escapeSbplRegexLiteral(root.replace(/\/+$/, ''))
      const rootHasGit =
        existingGitDirs.has(join(root, '.git')) ||
        existingGitDirs.has(tryRealpath(join(root, '.git')))
      const newGitPattern = rootHasGit
        ? `^${escapedRoot}/.+\\.git(/|$)`
        : `^${escapedRoot}/(\\.git|.+/\\.git)(/|$)`
      lines.push(
        '(allow file-write* file-write-create file-write-unlink',
        `  (regex ${JSON.stringify(newGitPattern)}))`,
      )
      // Keep active non-.sample hook scripts denied even inside newly created .git/hooks
      const anyHooksChild = `^${escapedRoot}/(\\.git|.+/\\.git)/hooks/.+$`
      const sampleHookOnly = `^${escapedRoot}/(\\.git|.+/\\.git)/hooks/[^/]+\\.sample$`
      lines.push(
        '(deny file-write* file-write-create file-write-unlink',
        '  (require-all',
        `    (regex ${JSON.stringify(anyHooksChild)})`,
        `    (require-not (regex ${JSON.stringify(sampleHookOnly)}))))`,
      )
    }

    // Re-lock every preexisting .git/hooks and .git/config so existing repos remain immutable
    for (const gitDir of existingGitDirs) {
      const cleanGit = gitDir.replace(/\/+$/, '')
      const escapedGit = escapeSbplRegexLiteral(cleanGit)
      lines.push(
        '(deny file-write* file-write-create file-write-unlink',
        `  (subpath ${JSON.stringify(`${cleanGit}/hooks`)})`,
        `  (literal ${JSON.stringify(`${cleanGit}/config`)})`,
        `  (regex ${JSON.stringify(`^${escapedGit}/config\\.lock.*$`)}))`,
      )
    }
  }

  return lines.join('\n')
}

export function withMacosSeatbeltEnhancements(
  wrapped: string,
  additions: string,
): string {
  if (!additions) return wrapped
  const parsed = tryParseShellCommand(wrapped)
  if (!parsed.success || !parsed.tokens.every(t => typeof t === 'string')) {
    return wrapped
  }
  const tokens = [...(parsed.tokens as string[])]
  const sbIdx = tokens.findIndex(
    (tok, i) =>
      (tok === 'sandbox-exec' || tok.endsWith('/sandbox-exec')) &&
      tokens[i + 1] === '-p' &&
      typeof tokens[i + 2] === 'string',
  )
  if (sbIdx === -1) return wrapped
  tokens[sbIdx + 2] = `${tokens[sbIdx + 2]}\n${additions}`
  return quote(tokens)
}

/**
 * Official 2.1.345: on Linux/WSL, remount hidden `denyRead` tmpfs directories
 * (such as `~/.ssh`, `~/.aws`, `~/.okta`) read-only after any `allowRead` /
 * `allowWrite` carve-outs so writes inside hidden credential directories error
 * with EROFS instead of silently succeeding into ephemeral tmpfs and vanishing.
 */
export function withLinuxReadOnlyDenyTmpfs(
  wrapped: string,
  denyReadPaths: readonly string[],
  allowWritePaths: readonly string[] = [],
): string {
  if (denyReadPaths.length === 0) return wrapped
  const parsed = tryParseShellCommand(wrapped)
  if (!parsed.success || !parsed.tokens.every(t => typeof t === 'string')) {
    return wrapped
  }
  const tokens = parsed.tokens as string[]
  const first = tokens[0]
  if (!first || !(first === 'bwrap' || first.endsWith('/bwrap'))) {
    return wrapped
  }

  const writableSet = new Set(
    allowWritePaths.flatMap(p => {
      const resolved = resolve(getCwdState(), p)
      return [p, resolved, tryRealpath(resolved)]
    }),
  )
  const denySet = new Set(
    denyReadPaths
      .flatMap(p => [p, resolve(p), tryRealpath(p)])
      .filter(p => !writableSet.has(p)),
  )
  if (denySet.size === 0) return wrapped

  const out: string[] = []
  let changed = false
  let i = 0
  while (i < tokens.length) {
    const tok = tokens[i]!
    if (tok === '--') {
      out.push(...tokens.slice(i))
      break
    }
    if (tok === '--tmpfs' && i + 1 < tokens.length && denySet.has(tokens[i + 1]!)) {
      const landing = tokens[i + 1]!
      out.push(tok, landing)
      i += 2
      // Keep any carve-out binds under `landing/...` before `--remount-ro landing`
      while (
        i + 2 < tokens.length &&
        (tokens[i] === '--bind' || tokens[i] === '--ro-bind') &&
        (tokens[i + 2] === landing || tokens[i + 2]!.startsWith(`${landing}/`))
      ) {
        out.push(tokens[i]!, tokens[i + 1]!, tokens[i + 2]!)
        i += 3
      }
      if (!(tokens[i] === '--remount-ro' && tokens[i + 1] === landing)) {
        out.push('--remount-ro', landing)
        changed = true
      }
      continue
    }
    out.push(tok)
    i++
  }

  return changed ? quote(out) : wrapped
}

/**
 * Wrap command with sandbox, optionally specifying the shell to use
 */
async function wrapWithSandbox(
  command: string,
  binShell?: string,
  customConfig?: Partial<SandboxRuntimeConfig>,
  abortSignal?: AbortSignal,
  options?: WrapWithSandboxOptions,
): Promise<string> {
  // If sandboxing is enabled, ensure initialization is complete
  if (isSandboxingEnabled()) {
    if (initializationPromise) {
      await initializationPromise
    } else {
      throw new Error('Sandbox failed to initialize. ')
    }
  }

  // sandbox-runtime sets TMPDIR inside the sandbox from CLAUDE_TMPDIR (default
  // /tmp/claude); point it at the per-user dir Shell.ts creates and allows.
  process.env.CLAUDE_TMPDIR = posix.join(
    process.env.CLAUDE_CODE_TMPDIR || '/tmp',
    getClaudeTempDirName(),
  )
  let wrapped = await BaseSandboxManager.wrapWithSandbox(
    command,
    binShell,
    customConfig,
    abortSignal,
    options,
  )
  if (wrapped === command) {
    return wrapped
  }
  const platform = getPlatform()
  if (platform === 'macos') {
    const settings = getSettings_DEPRECATED()
    const allowances = getConfiguredNetworkAllowances()
    const allowNewRepos = isAllowNewRepositoriesEnabled(settings)
    if (
      (allowances.allowLocalPorts?.length ?? 0) > 0 ||
      allowNewRepos
    ) {
      const roots = [
        getCwdState(),
        getOriginalCwd(),
        ...(settings.permissions?.additionalDirectories ?? []),
        ...getAdditionalDirectoriesForClaudeMd(),
        ...getConfiguredFilesystemGrants().allowWrite.map(g => g.path),
      ]
      const extraExistingGitDirs = worktreeMainRepoPath
        ? [join(worktreeMainRepoPath, '.git')]
        : []
      wrapped = withMacosSeatbeltEnhancements(
        wrapped,
        buildMacosSeatbeltProfileAdditions({
          allowLocalPorts: allowances.allowLocalPorts,
          allowNewRepositories: allowNewRepos,
          roots,
          extraExistingGitDirs,
        }),
      )
    }
    return withMacosTrustBundle(wrapped, process.env.CLAUDE_TMPDIR)
  }
  if (platform === 'linux' || platform === 'wsl') {
    const runtimeCfg = convertToSandboxRuntimeConfig(getSettings_DEPRECATED())
    const toPathString = (e: string | { path: string }) =>
      typeof e === 'string' ? e : e.path
    return withLinuxReadOnlyDenyTmpfs(
      wrapped,
      runtimeCfg.filesystem.denyRead.map(toPathString),
      runtimeCfg.filesystem.allowWrite.map(toPathString),
    )
  }
  return wrapped
}

/**
 * Wrap command with sandbox as an argv to spawn with `shell: false`. This is
 * the only form the runtime supports on Windows.
 */
async function wrapWithSandboxArgv(
  command: string,
  binShell: string,
  cwd: string,
  abortSignal?: AbortSignal,
  options?: WrapWithSandboxOptions,
): Promise<{ argv: string[]; env: NodeJS.ProcessEnv }> {
  if (isSandboxingEnabled()) {
    if (initializationPromise) {
      await initializationPromise
    } else {
      throw new Error('Sandbox failed to initialize. ')
    }
  }
  return BaseSandboxManager.wrapWithSandboxArgv(
    command,
    binShell,
    undefined,
    abortSignal,
    cwd,
    options,
  )
}

const NOT_IN_ALLOWED_DOMAINS = {
  allow: false as const,
  reason:
    "not in this command's allowed_domains — re-run the command with this host listed if it needs it",
}

/**
 * Whether Bash, PowerShell and Monitor offer `allowed_domains`: a host list
 * registered with the runtime for one command.
 */
function areCommandNetworkListsOffered(): boolean {
  return (
    isSandboxingEnabled() &&
    typeof BaseSandboxManager.registerCommandNetworkLists === 'function'
  )
}

/**
 * Answers a network ask the way the permission mode answers a tool ask:
 * bypass allows, dontAsk denies, auto mode points the model at
 * `allowed_domains`; the other modes ask. allowManagedDomainsOnly denies.
 */
export function wrapSandboxAskCallback(
  sandboxAskCallback: SandboxAskCallback,
  getPermissionContext?: () => Pick<ToolPermissionContext, 'mode'>,
): SandboxAskCallback {
  return async (hostPattern: NetworkHostPattern) => {
    if (shouldAllowManagedSandboxDomainsOnly()) {
      logForDebugging(
        `[sandbox] Blocked network request to ${hostPattern.host} (allowManagedDomainsOnly)`,
      )
      return false
    }
    switch (getPermissionContext?.().mode) {
      case 'bypassPermissions':
        return true
      case 'dontAsk':
        return false
      case 'auto':
        if (areCommandNetworkListsOffered()) {
          return BaseSandboxManager.askCallbackDenyReason
            ? NOT_IN_ALLOWED_DOMAINS
            : false
        }
    }
    return sandboxAskCallback(hostPattern)
  }
}

/**
 * Initialize sandbox with log monitoring enabled by default
 */
async function initialize(
  sandboxAskCallback?: SandboxAskCallback,
  getPermissionContext?: () => Pick<ToolPermissionContext, 'mode'>,
): Promise<void> {
  // If already initializing or initialized, return the promise
  if (initializationPromise) {
    return initializationPromise
  }

  // Check if sandboxing is enabled in settings
  if (!isSandboxingEnabled()) {
    return
  }

  const wrappedCallback = sandboxAskCallback
    ? wrapSandboxAskCallback(sandboxAskCallback, getPermissionContext)
    : undefined

  // Create the initialization promise synchronously (before any await) to prevent
  // race conditions where wrapWithSandbox() is called before the promise is assigned.
  initializationPromise = (async () => {
    try {
      // Resolve worktree main repo path once before building config.
      // Worktree status doesn't change mid-session, so this is cached for all
      // subsequent refreshConfig() calls (which must be synchronous to avoid
      // race conditions where pending requests slip through with stale config).
      if (worktreeMainRepoPath === undefined) {
        worktreeMainRepoPath = await detectWorktreeMainRepoPath(getCwdState())
      }

      const settings = getSettings_DEPRECATED()
      const runtimeConfig = convertToSandboxRuntimeConfig(settings)

      // Log monitor is automatically enabled for macOS
      await BaseSandboxManager.initialize(runtimeConfig, wrappedCallback)

      // Subscribe to settings changes to update sandbox config dynamically
      settingsSubscriptionCleanup = settingsChangeDetector.subscribe(() => {
        const settings = getSettings_DEPRECATED()
        const newConfig = convertToSandboxRuntimeConfig(settings)
        BaseSandboxManager.updateConfig(newConfig)
        logForDebugging('Sandbox configuration updated from settings change')
      })
    } catch (error) {
      // Clear the promise on error so initialization can be retried
      initializationPromise = undefined

      // Log error but don't throw - let sandboxing fail gracefully
      logForDebugging(`Failed to initialize sandbox: ${errorMessage(error)}`)
    }
  })()

  return initializationPromise
}

/**
 * Refresh sandbox config from current settings immediately
 * Call this after updating permissions to avoid race conditions
 */
function refreshConfig(): void {
  if (!isSandboxingEnabled()) return
  const settings = getSettings_DEPRECATED()
  const newConfig = convertToSandboxRuntimeConfig(settings)
  BaseSandboxManager.updateConfig(newConfig)
}

/**
 * Reset sandbox state and clear memoized values
 */
async function reset(): Promise<void> {
  // Clean up settings subscription
  settingsSubscriptionCleanup?.()
  settingsSubscriptionCleanup = undefined
  worktreeMainRepoPath = undefined
  bareGitRepoScrubDirs.length = 0

  // Clear memoized caches
  checkDependencies.cache.clear?.()
  isSupportedPlatform.cache.clear?.()
  initializationPromise = undefined

  // Reset the base sandbox manager
  return BaseSandboxManager.reset()
}

/**
 * Add a command to the excluded commands list (commands that should not be sandboxed)
 * This is a Claude CLI-specific function that updates local settings.
 */
export function addToExcludedCommands(
  command: string,
  permissionUpdates?: Array<{
    type: string
    rules: Array<{ toolName: string; ruleContent?: string }>
  }>,
): string {
  const existingSettings = getSettingsForSource('localSettings')
  const existingExcludedCommands =
    existingSettings?.sandbox?.excludedCommands || []

  // Determine the command pattern to add
  // If there are suggestions with Bash rules, extract the pattern (e.g., "npm run test" from "npm run test:*")
  // Otherwise use the exact command
  let commandPattern: string = command

  if (permissionUpdates) {
    const bashSuggestions = permissionUpdates.filter(
      update =>
        update.type === 'addRules' &&
        update.rules.some(rule => rule.toolName === BASH_TOOL_NAME),
    )

    if (bashSuggestions.length > 0 && bashSuggestions[0]!.type === 'addRules') {
      const firstBashRule = bashSuggestions[0]!.rules.find(
        rule => rule.toolName === BASH_TOOL_NAME,
      )
      if (firstBashRule?.ruleContent) {
        // Extract pattern from Bash(command) or Bash(command:*) format
        const prefix = permissionRuleExtractPrefix(firstBashRule.ruleContent)
        commandPattern = prefix || firstBashRule.ruleContent
      }
    }
  }

  // Add to excludedCommands if not already present
  if (!existingExcludedCommands.includes(commandPattern)) {
    updateSettingsForSource('localSettings', {
      sandbox: {
        ...existingSettings?.sandbox,
        excludedCommands: [...existingExcludedCommands, commandPattern],
      },
    })
  }

  return commandPattern
}

// ============================================================================
// Export interface and implementation
// ============================================================================

const NODE_DIRECT_NET_ERROR_RE =
  /fetch failed|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ERR_SOCKET_CONNECTION_TIMEOUT|ConnectTimeoutError|UND_ERR_CONNECT_TIMEOUT|(?:connect|socket).*(?:EACCES|EPERM)/i

export function annotateStderrWithSandboxFailures(
  command: string,
  stderr: string,
): string {
  const annotated = BaseSandboxManager.annotateStderrWithSandboxFailures(
    command,
    stderr,
  )
  if (
    !stderr ||
    !/\bnode\b/.test(command) ||
    /\bNODE_USE_ENV_PROXY\s*=\s*['"]?1\b/.test(command) ||
    !NODE_DIRECT_NET_ERROR_RE.test(stderr)
  ) {
    return annotated
  }
  const hint =
    'Hint: Node.js built-in fetch/https ignores HTTP_PROXY/HTTPS_PROXY inside the sandbox by default. Retry with NODE_USE_ENV_PROXY=1 if the target domain is allowed.'
  if (annotated.includes('NODE_USE_ENV_PROXY=1')) return annotated
  return `${annotated}\n${hint}`
}

export interface ISandboxManager {
  initialize(
    sandboxAskCallback?: SandboxAskCallback,
    getPermissionContext?: () => Pick<ToolPermissionContext, 'mode'>,
  ): Promise<void>
  areCommandNetworkListsOffered(): boolean
  isAllowlistClosed(): boolean
  isSupportedPlatform(): boolean
  isPlatformInEnabledList(): boolean
  getSandboxUnavailableReason(): string | undefined
  isSandboxingEnabled(): boolean
  isSandboxEnabledInSettings(): boolean
  checkDependencies(): SandboxDependencyCheck
  isAutoAllowBashIfSandboxedEnabled(): boolean
  areUnsandboxedCommandsAllowed(): boolean
  isSandboxRequired(): boolean
  areSandboxSettingsLockedByPolicy(): boolean
  setSandboxSettings(options: {
    enabled?: boolean
    autoAllowBashIfSandboxed?: boolean
    allowUnsandboxedCommands?: boolean
  }): Promise<void>
  getFsReadConfig(): FsReadRestrictionConfig
  getFsWriteConfig(): FsWriteRestrictionConfig
  getNetworkRestrictionConfig(): NetworkRestrictionConfig
  getAllowUnixSockets(): string[] | undefined
  getAllowLocalBinding(): boolean | undefined
  getIgnoreViolations(): IgnoreViolationsConfig | undefined
  getEnableWeakerNestedSandbox(): boolean | undefined
  getExcludedCommands(): string[]
  getProxyPort(): number | undefined
  getSocksProxyPort(): number | undefined
  getLinuxHttpSocketPath(): string | undefined
  getLinuxSocksSocketPath(): string | undefined
  waitForNetworkInitialization(): Promise<boolean>
  wrapWithSandbox(
    command: string,
    binShell?: string,
    customConfig?: Partial<SandboxRuntimeConfig>,
    abortSignal?: AbortSignal,
    options?: WrapWithSandboxOptions,
  ): Promise<string>
  wrapWithSandboxArgv(
    command: string,
    binShell: string,
    cwd: string,
    abortSignal?: AbortSignal,
    options?: WrapWithSandboxOptions,
  ): Promise<{ argv: string[]; env: NodeJS.ProcessEnv }>
  registerCommandNetworkLists(
    commandId: string,
    lists: { allowedDomains?: string[] },
  ): void
  unregisterCommandNetworkLists(commandId: string): void
  cleanupAfterCommand(): void
  getSandboxViolationStore(): SandboxViolationStore
  annotateStderrWithSandboxFailures(command: string, stderr: string): string
  getLinuxGlobPatternWarnings(): string[]
  refreshConfig(): void
  reset(): Promise<void>
}

/**
 * Claude CLI sandbox manager - wraps sandbox-runtime with Claude-specific features
 */
export const SandboxManager: ISandboxManager = {
  // Custom implementations
  initialize,
  areCommandNetworkListsOffered,
  isAllowlistClosed,
  isSandboxingEnabled,
  isSandboxEnabledInSettings: getSandboxEnabledSetting,
  isPlatformInEnabledList,
  getSandboxUnavailableReason,
  isAutoAllowBashIfSandboxedEnabled,
  areUnsandboxedCommandsAllowed,
  isSandboxRequired,
  areSandboxSettingsLockedByPolicy,
  setSandboxSettings,
  getExcludedCommands,
  wrapWithSandbox,
  wrapWithSandboxArgv,
  refreshConfig,
  reset,
  checkDependencies,

  // Forward to base sandbox manager
  getFsReadConfig: BaseSandboxManager.getFsReadConfig,
  getFsWriteConfig: BaseSandboxManager.getFsWriteConfig,
  getNetworkRestrictionConfig: BaseSandboxManager.getNetworkRestrictionConfig,
  getIgnoreViolations: BaseSandboxManager.getIgnoreViolations,
  getLinuxGlobPatternWarnings,
  isSupportedPlatform,
  getAllowUnixSockets: BaseSandboxManager.getAllowUnixSockets,
  getAllowLocalBinding: BaseSandboxManager.getAllowLocalBinding,
  getEnableWeakerNestedSandbox: BaseSandboxManager.getEnableWeakerNestedSandbox,
  getProxyPort: BaseSandboxManager.getProxyPort,
  getSocksProxyPort: BaseSandboxManager.getSocksProxyPort,
  getLinuxHttpSocketPath: BaseSandboxManager.getLinuxHttpSocketPath,
  getLinuxSocksSocketPath: BaseSandboxManager.getLinuxSocksSocketPath,
  waitForNetworkInitialization: BaseSandboxManager.waitForNetworkInitialization,
  getSandboxViolationStore: BaseSandboxManager.getSandboxViolationStore,
  registerCommandNetworkLists: (commandId, lists) =>
    BaseSandboxManager.registerCommandNetworkLists(commandId, lists),
  unregisterCommandNetworkLists: commandId =>
    BaseSandboxManager.unregisterCommandNetworkLists(commandId),
  annotateStderrWithSandboxFailures,
  cleanupAfterCommand: (): void => {
    BaseSandboxManager.cleanupAfterCommand()
    scrubBareGitRepoFiles()
  },
}

// ============================================================================
// Re-export types from sandbox-runtime
// ============================================================================

export type {
  SandboxAskCallback,
  SandboxDependencyCheck,
  FsReadRestrictionConfig,
  FsWriteRestrictionConfig,
  NetworkRestrictionConfig,
  NetworkHostPattern,
  SandboxViolationEvent,
  SandboxRuntimeConfig,
  IgnoreViolationsConfig,
}

export { SandboxViolationStore, SandboxRuntimeConfigSchema }
