import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'path'
import { logForDebugging } from '../debug.js'
import { errorMessage, isENOENT } from '../errors.js'
import { getSettingsForSource } from '../settings/settings.js'
import { getBlockedMarketplaces, getStrictKnownMarketplaces } from './marketplaceHelpers.js'
import { getPluginsDirectory } from './pluginDirectories.js'
import { isPluginBlockedByPolicy } from './pluginPolicy.js'
import type { KnownMarketplace, PluginMarketplace, PluginMarketplaceEntry, PluginSource } from './schemas.js'

export const ANTHROPIC_PLUGIN_DIRECTORY_NAME = 'anthropic-plugin-directory'
export const PLUGIN_DIRECTORY_SOURCE = { source: 'pluginDirectory' } as const
export const PLUGIN_DIRECTORY_UNAVAILABLE_MESSAGE =
  'Anthropic Directory is unavailable: it could not be reached; check your network connection'

const PREFS_FILENAME = 'plugin-directory-marketplace.json'
const CACHE_V2_FILENAME = 'plugin-directory-cache-v2.json'

export type PluginDirectoryListStatus = 'on' | 'off' | 'blocked' | 'some-hidden'

type PluginDirectoryPrefs = {
  enabled?: boolean
}

type RawDirectoryListing = {
  id?: unknown
  name?: unknown
  summary?: unknown
  release?: {
    version?: unknown
  } | null
  source?: {
    type?: unknown
    repository?: {
      url?: unknown
      path?: unknown
      reviewed_commit?: unknown
    } | null
  } | null
}

type RawDirectoryCacheV2 = {
  schemaVersion?: unknown
  entryNames?: unknown
  listings?: unknown
}

export function getPluginDirectoryPrefsPath(): string {
  return join(getPluginsDirectory(), PREFS_FILENAME)
}

export function getPluginDirectoryCachePath(): string {
  return join(getPluginsDirectory(), CACHE_V2_FILENAME)
}

export function pluginDirectoryTurnOnCommand(): string {
  return `claude plugin marketplace add ${ANTHROPIC_PLUGIN_DIRECTORY_NAME}`
}

export function pluginDirectoryOffLookupMessage(pluginName: string): string {
  return `Could not look up "${pluginName}": the Anthropic Directory is off. Turn it on: ${pluginDirectoryTurnOnCommand()}`
}

export function pluginDirectoryBlockedLookupMessage(pluginName: string): string {
  return `Could not look up "${pluginName}": Anthropic Directory is blocked by your organization's policy`
}

export function pluginDirectoryUnavailableLookupMessage(pluginName: string): string {
  return `Could not look up "${pluginName}". ${PLUGIN_DIRECTORY_UNAVAILABLE_MESSAGE}`
}

export function isPluginDirectoryAllowedByPolicy(): boolean {
  if (getBlockedMarketplaces()?.some(s => s.source === 'pluginDirectory')) {
    return false
  }
  const strict = getStrictKnownMarketplaces()
  return strict === null || strict.some(s => s.source === 'pluginDirectory')
}

export function hasHiddenPluginDirectoryPlugins(
  cachedMarketplace?: PluginMarketplace | null,
): boolean {
  if (!isPluginDirectoryAllowedByPolicy()) {
    return false
  }
  const suffix = `@${ANTHROPIC_PLUGIN_DIRECTORY_NAME}`
  try {
    // Lazily require via marketplaceHelpers transitive module only if needed;
    // check managed policySettings.enabledPlugins directly if cached list is absent.
    for (const plugin of cachedMarketplace?.plugins ?? []) {
      if (isPluginBlockedByPolicy(`${plugin.name}${suffix}`)) {
        return true
      }
    }
  } catch {
    // Ignore errors and fall through to policy check below
  }
  return false
}

export async function isPluginDirectoryEnabled(): Promise<boolean> {
  try {
    const raw = await readFile(getPluginDirectoryPrefsPath(), 'utf-8')
    const parsed = JSON.parse(raw) as PluginDirectoryPrefs
    return parsed?.enabled !== false
  } catch (error) {
    if (!isENOENT(error)) {
      logForDebugging(
        `Failed to read ${PREFS_FILENAME}: ${errorMessage(error)}`,
      )
    }
    return true
  }
}

export async function setPluginDirectoryEnabled(
  enabled: boolean,
): Promise<{ alreadyInState: boolean }> {
  const wasEnabled = await isPluginDirectoryEnabled()
  const pluginsDir = getPluginsDirectory()
  await mkdir(pluginsDir, { recursive: true })
  await writeFile(
    getPluginDirectoryPrefsPath(),
    JSON.stringify({ enabled }),
    'utf-8',
  )
  return { alreadyInState: wasEnabled === enabled }
}

export async function getPluginDirectoryListStatus(
  policyEnabledPlugins: Record<string, unknown> | undefined = getSettingsForSource(
    'policySettings',
  )?.enabledPlugins,
): Promise<PluginDirectoryListStatus> {
  if (!isPluginDirectoryAllowedByPolicy()) {
    return 'blocked'
  }
  if (!(await isPluginDirectoryEnabled())) {
    return 'off'
  }
  const suffix = `@${ANTHROPIC_PLUGIN_DIRECTORY_NAME}`
  if (policyEnabledPlugins) {
    for (const [id, value] of Object.entries(policyEnabledPlugins)) {
      if (id.endsWith(suffix) && value === false) {
        return 'some-hidden'
      }
    }
  }
  return 'on'
}

export function formatPluginDirectoryListLines(
  status: PluginDirectoryListStatus,
): string[] {
  const lines = [`  ❯ ${ANTHROPIC_PLUGIN_DIRECTORY_NAME}`]
  switch (status) {
    case 'on':
      lines.push('    Source: Built in (Anthropic Directory)')
      break
    case 'off':
      lines.push('    Source: Built in (Anthropic Directory) — off')
      lines.push(`    Turn it back on: ${pluginDirectoryTurnOnCommand()}`)
      break
    case 'blocked':
      lines.push(
        '    Source: Built in (Anthropic Directory) — blocked by your organization',
      )
      break
    case 'some-hidden':
      lines.push(
        "    Source: Built in (Anthropic Directory) — some plugins hidden by your organization's policy",
      )
      break
  }
  return lines
}

function listingToPluginSource(
  listing: RawDirectoryListing,
): PluginSource | null {
  const source = listing.source
  if (!source || source.type !== 'directory' || !source.repository) {
    return null
  }
  const { url, path, reviewed_commit } = source.repository
  if (typeof url !== 'string' || url.length === 0) {
    return null
  }
  const sha =
    typeof reviewed_commit === 'string' && /^[a-f0-9]{40}$/.test(reviewed_commit)
      ? reviewed_commit
      : undefined
  if (typeof path === 'string' && path.length > 0) {
    return {
      source: 'git-subdir',
      url,
      path,
      ...(sha ? { sha } : {}),
    }
  }
  const gitUrl = url.endsWith('.git') ? url : `${url}.git`
  return {
    source: 'url',
    url: gitUrl,
    ...(sha ? { sha } : {}),
  }
}

/**
 * Read the local plugin directory cache (`plugin-directory-cache-v2.json`)
 * offline without making any network requests.
 * Returns null if the cache is absent, unreadable, disabled, or blocked.
 */
export async function readCachedPluginDirectoryCatalog(options?: {
  includeHidden?: boolean
  includeOff?: boolean
}): Promise<PluginMarketplace | null> {
  if (!isPluginDirectoryAllowedByPolicy()) {
    return null
  }
  if (!options?.includeOff && !(await isPluginDirectoryEnabled())) {
    return null
  }

  let raw: string
  try {
    raw = await readFile(getPluginDirectoryCachePath(), 'utf-8')
  } catch (error) {
    if (!isENOENT(error)) {
      logForDebugging(
        `Failed to read ${CACHE_V2_FILENAME}: ${errorMessage(error)}`,
      )
    }
    return null
  }

  let parsed: RawDirectoryCacheV2
  try {
    parsed = JSON.parse(raw) as RawDirectoryCacheV2
  } catch (error) {
    logForDebugging(
      `Failed to parse ${CACHE_V2_FILENAME}: ${errorMessage(error)}`,
    )
    return null
  }

  if (parsed?.schemaVersion !== 2 || !Array.isArray(parsed.listings)) {
    return null
  }

  const entryNames =
    parsed.entryNames &&
    typeof parsed.entryNames === 'object' &&
    !Array.isArray(parsed.entryNames)
      ? (parsed.entryNames as Record<string, unknown>)
      : {}

  const plugins: PluginMarketplaceEntry[] = []
  const seenNames = new Set<string>()

  for (const item of parsed.listings) {
    if (!item || typeof item !== 'object') continue
    const listing = item as RawDirectoryListing
    const id = typeof listing.id === 'string' ? listing.id : undefined
    const mappedName =
      id && typeof entryNames[id] === 'string' ? (entryNames[id] as string) : undefined
    const fallbackName =
      typeof listing.name === 'string' && listing.name.length > 0
        ? listing.name
        : undefined
    const name = mappedName || fallbackName
    if (!name || seenNames.has(name)) continue

    const source = listingToPluginSource(listing)
    if (!source) continue

    const pluginId = `${name}@${ANTHROPIC_PLUGIN_DIRECTORY_NAME}`
    if (!options?.includeHidden && isPluginBlockedByPolicy(pluginId)) {
      continue
    }

    seenNames.add(name)
    const entry: PluginMarketplaceEntry = {
      name,
      source,
      strict: true,
      ...(typeof listing.summary === 'string' && listing.summary.length > 0
        ? { description: listing.summary }
        : {}),
      ...(typeof listing.release?.version === 'string' &&
      listing.release.version.length > 0
        ? { version: listing.release.version }
        : {}),
    }
    plugins.push(entry)
  }

  return {
    name: ANTHROPIC_PLUGIN_DIRECTORY_NAME,
    owner: { name: 'Anthropic' },
    plugins,
  }
}

export function buildPluginDirectoryKnownMarketplace(): KnownMarketplace {
  return {
    source: PLUGIN_DIRECTORY_SOURCE,
    installLocation: getPluginDirectoryCachePath(),
    lastUpdated: new Date(0).toISOString(),
  }
}
