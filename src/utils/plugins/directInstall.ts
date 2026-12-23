import { join } from 'path'
import isEqual from 'lodash-es/isEqual.js'
import {
  findEntryHelperForInstall,
  installPluginOp,
} from '../../services/plugins/pluginOperations.js'
import { errorMessage } from '../errors.js'
import { getFsImplementation } from '../fsOperations.js'
import { clearAllCaches } from './cacheUtils.js'
import { isCommandPluginSource } from './commandSource.js'
import {
  INVALID_INSTALL_SOURCE_FORMAT,
  PLUGIN_ID_PART,
} from './installFromSource.js'
import { createPluginId } from './marketplaceHelpers.js'
import {
  addMarketplaceSource,
  findKnownMarketplaceBySource,
  getMarketplace,
  getPluginById,
  loadKnownMarketplacesConfig,
  type MarketplaceProgressCallback,
  saveMarketplaceToSettings,
} from './marketplaceManager.js'
import { parseMarketplaceInput } from './parseMarketplaceInput.js'
import { parsePluginIdentifier } from './pluginIdentifier.js'
import { cachePlugin } from './pluginLoader.js'
import { resolvePluginRedirectId } from './pluginPolicy.js'
import {
  ALLOWED_OFFICIAL_MARKETPLACE_NAMES,
  isBlockedOfficialName,
  isLocalMarketplaceSource,
  type MarketplaceSource,
  PluginIdSchema,
  type PluginMarketplaceEntry,
  type PluginSource,
} from './schemas.js'

export type DirectInstallOutcome =
  | {
      outcome: 'installed'
      pluginId: string
      pluginName: string
      marketplaceName: string
      message: string
    }
  | {
      outcome: 'browse-marketplace'
      marketplaceName: string
      targetPlugin?: string
      marketplaceAdded?: boolean
    }
  | {
      outcome: 'failed'
      message: string
    }

function resolvePluginRedirect(pluginId: string): string {
  return resolvePluginRedirectId(pluginId)
}

/**
 * Whether `input` looks like a direct git URL, HTTP(S)/file URL, local path,
 * or GitHub `owner/repo` shorthand (including `#ref` / `@ref`).
 *
 * Must be checked BEFORE naive `target.includes('@')` splitting so
 * `git@github.com:owner/repo.git`, `https://user@host/repo.git`, and
 * `owner/repo@v1.0` are not split as `<plugin>@<marketplace>`.
 */
export function isDirectPluginSourceInput(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed) return false

  // SCP-like SSH git URLs: user@host:path
  if (/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+:.+/.test(trimmed)) {
    return true
  }

  // Explicit URL schemes and local relative/absolute/home/Windows paths
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('ssh://') ||
    trimmed.startsWith('git://') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('~') ||
    trimmed.startsWith('.\\') ||
    trimmed.startsWith('..\\') ||
    /^[a-zA-Z]:[/\\]/.test(trimmed) ||
    trimmed.includes('\\')
  ) {
    return true
  }

  // GitHub shorthand: owner/repo (optionally with #ref or @ref)
  if (
    trimmed.includes('/') &&
    !trimmed.startsWith('@') &&
    !trimmed.includes(':') &&
    !/\s/.test(trimmed)
  ) {
    return true
  }

  return false
}

/**
 * Whether `input` can be installed directly via `/plugin install <spec>` or
 * from the Discover search box (either a direct source URL/path/`owner/repo`,
 * or `<name>@<marketplace>` excluding internal `@builtin` / `@inline` / `@skills-dir`).
 */
export function isDirectInstallSpec(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed) return false
  if (isDirectPluginSourceInput(trimmed)) return true
  if (/\s/.test(trimmed)) return false
  if (
    trimmed.endsWith('@builtin') ||
    trimmed.endsWith('@inline') ||
    trimmed.endsWith('@skills-dir')
  ) {
    return false
  }
  return PluginIdSchema().safeParse(trimmed).success
}

async function parseDirectSourceInput(
  spec: string,
): Promise<MarketplaceSource | { error: string } | null> {
  const trimmed = spec.trim()
  if (
    trimmed.startsWith('file://') ||
    trimmed.startsWith('ssh://') ||
    trimmed.startsWith('git://')
  ) {
    const fragmentMatch = trimmed.match(/^([^#]+)(?:#(.+))?$/)
    const url = fragmentMatch?.[1] || trimmed
    const ref = fragmentMatch?.[2]
    return ref ? { source: 'git', url, ref } : { source: 'git', url }
  }
  return parseMarketplaceInput(trimmed)
}

async function requiresInteractiveCommandReview(
  pluginId: string,
  entry: PluginMarketplaceEntry,
): Promise<boolean> {
  if (isCommandPluginSource(entry.source) || Boolean(entry.headersHelper)) {
    return true
  }
  const helper = await findEntryHelperForInstall(pluginId, 'user')
  return helper !== undefined
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await getFsImplementation().stat(filePath)
    return true
  } catch {
    return false
  }
}

function sanitizeMarketplaceIdPart(raw: string): string {
  const cleaned = raw
    .replace(/\.git$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .replace(/-+/g, '-')
    .replace(/[-._]+$/, '')
  const candidate = cleaned || 'standalone-plugin'
  if (
    ALLOWED_OFFICIAL_MARKETPLACE_NAMES.has(candidate.toLowerCase()) ||
    isBlockedOfficialName(candidate) ||
    !PLUGIN_ID_PART.test(candidate)
  ) {
    return `standalone-${candidate.replace(/[^A-Za-z0-9._-]+/g, '-')}`
  }
  return candidate
}

function deriveStandaloneMarketplaceBaseName(
  parsed: Extract<MarketplaceSource, { source: 'github' | 'git' }>,
  manifestName: string,
): string {
  if (parsed.source === 'github') {
    return sanitizeMarketplaceIdPart(parsed.repo.replace('/', '-'))
  }
  const rawUrl = parsed.url.replace(/\.git$/i, '').replace(/\/+$/, '')
  const scpMatch = rawUrl.match(/^[a-zA-Z0-9._-]+@[^:]+:(.+)$/)
  if (scpMatch?.[1]) {
    const segments = scpMatch[1].split('/').filter(Boolean).slice(-2)
    if (segments.length > 0) {
      return sanitizeMarketplaceIdPart(segments.join('-'))
    }
  }
  try {
    const parsedUrl = new URL(rawUrl)
    const segments = parsedUrl.pathname.split('/').filter(Boolean)
    const tail =
      parsedUrl.protocol === 'file:' ? segments.slice(-1) : segments.slice(-2)
    if (tail.length > 0) {
      return sanitizeMarketplaceIdPart(tail.join('-'))
    }
  } catch {
    // Fall back to manifest name below.
  }
  return sanitizeMarketplaceIdPart(manifestName)
}

async function installStandaloneSinglePluginRepo(
  parsed: Extract<MarketplaceSource, { source: 'github' | 'git' }>,
  originalError: unknown,
  onProgress?: MarketplaceProgressCallback,
): Promise<DirectInstallOutcome> {
  const pluginSource: PluginSource =
    parsed.source === 'github'
      ? {
          source: 'github',
          repo: parsed.repo,
          ...(parsed.ref ? { ref: parsed.ref } : {}),
        }
      : {
          source: 'url',
          url: parsed.url,
          ...(parsed.ref ? { ref: parsed.ref } : {}),
        }

  onProgress?.('Checking repository for standalone plugin manifest…')
  const cached = await cachePlugin(pluginSource)
  try {
    const hasManifest =
      (await pathExists(join(cached.path, '.claude-plugin', 'plugin.json'))) ||
      (await pathExists(join(cached.path, 'plugin.json')))
    if (!hasManifest) {
      throw originalError
    }

    const baseName = deriveStandaloneMarketplaceBaseName(
      parsed,
      cached.manifest.name,
    )
    const known = await loadKnownMarketplacesConfig()
    let derivedName = baseName
    let suffix = 2
    while (Object.hasOwn(known, derivedName)) {
      const existing = known[derivedName]?.source
      if (
        existing?.source === 'settings' &&
        existing.plugins.length === 1 &&
        isEqual(existing.plugins[0]?.source, pluginSource)
      ) {
        break
      }
      derivedName = `${baseName}-${suffix++}`
    }

    const settingsSource: MarketplaceSource = {
      source: 'settings',
      name: derivedName,
      plugins: [
        {
          name: cached.manifest.name,
          source: pluginSource,
          ...(cached.manifest.version
            ? { version: cached.manifest.version }
            : {}),
          ...(cached.manifest.description
            ? { description: cached.manifest.description }
            : {}),
        },
      ],
    }

    saveMarketplaceToSettings(derivedName, { source: settingsSource })
    await addMarketplaceSource(settingsSource, onProgress, {
      refuseInvalidName: true,
    })
    clearAllCaches()

    const pluginId = createPluginId(cached.manifest.name, derivedName)
    onProgress?.(`Installing ${pluginId}…`)
    const opResult = await installPluginOp(pluginId, 'user')
    clearAllCaches()
    if (!opResult.success) {
      return { outcome: 'failed', message: opResult.message }
    }
    return {
      outcome: 'installed',
      pluginId,
      pluginName: cached.manifest.name,
      marketplaceName: derivedName,
      message: opResult.message,
    }
  } finally {
    await getFsImplementation().rm(cached.path, {
      recursive: true,
      force: true,
    })
  }
}

/**
 * Install a plugin in one step at `user` scope from a direct spec:
 * - `<name>@<marketplace>` (resolving redirect & respecting CommandSourceNotice gate)
 * - Git URL (`git@...`, `https://...`, `ssh://...`, `file://...`), GitHub `owner/repo`, or local path:
 *   - 1-plugin marketplace -> installs at `user` scope in one step
 *   - multi-plugin marketplace -> routes to `browse-marketplace`
 *   - standalone single-plugin Git repo (no `marketplace.json`) -> synthesizes a
 *     `settings` marketplace entry in `userSettings.extraKnownMarketplaces` and installs
 */
export async function installPluginFromDirectSpec(
  rawSpec: string,
  options: { onProgress?: MarketplaceProgressCallback } = {},
): Promise<DirectInstallOutcome> {
  const spec = rawSpec.trim()
  const { onProgress } = options

  if (!spec) {
    return { outcome: 'failed', message: INVALID_INSTALL_SOURCE_FORMAT }
  }

  // Branch 1: <name>@<marketplace>
  if (!isDirectPluginSourceInput(spec)) {
    if (!isDirectInstallSpec(spec)) {
      return { outcome: 'failed', message: INVALID_INSTALL_SOURCE_FORMAT }
    }
    const redirected = resolvePluginRedirect(spec)
    const { name: targetPlugin, marketplace: marketplaceName } =
      parsePluginIdentifier(redirected)
    if (!marketplaceName) {
      return { outcome: 'failed', message: INVALID_INSTALL_SOURCE_FORMAT }
    }

    const found = await getPluginById(redirected)
    if (
      found &&
      (await requiresInteractiveCommandReview(redirected, found.entry))
    ) {
      return {
        outcome: 'browse-marketplace',
        marketplaceName,
        targetPlugin: found.entry.name,
      }
    }

    onProgress?.(`Installing ${redirected}…`)
    const opResult = await installPluginOp(redirected, 'user')
    clearAllCaches()
    if (!opResult.success) {
      return { outcome: 'failed', message: opResult.message }
    }
    return {
      outcome: 'installed',
      pluginId: opResult.pluginId ?? redirected,
      pluginName: opResult.pluginName ?? targetPlugin,
      marketplaceName,
      message: opResult.message,
    }
  }

  // Branch 2: Direct source (git@, https://, owner/repo, file://, ./path)
  const parsed = await parseDirectSourceInput(spec)
  if (!parsed) {
    return { outcome: 'failed', message: INVALID_INSTALL_SOURCE_FORMAT }
  }
  if ('error' in parsed) {
    return { outcome: 'failed', message: parsed.error }
  }

  let marketplaceName = await findKnownMarketplaceBySource(parsed)
  let marketplaceAdded = false

  if (!marketplaceName) {
    try {
      const added = await addMarketplaceSource(parsed, onProgress, {
        refuseInvalidName: true,
      })
      marketplaceName = added.name
      marketplaceAdded = !added.alreadyMaterialized
      if (!isLocalMarketplaceSource(added.resolvedSource)) {
        saveMarketplaceToSettings(marketplaceName, {
          source: added.resolvedSource,
        })
      }
      clearAllCaches()
    } catch (err) {
      const msg = errorMessage(err)
      if (
        msg.includes('Marketplace file not found at') &&
        (parsed.source === 'github' || parsed.source === 'git')
      ) {
        try {
          return await installStandaloneSinglePluginRepo(
            parsed,
            err,
            onProgress,
          )
        } catch (fallbackErr) {
          return { outcome: 'failed', message: errorMessage(fallbackErr) }
        }
      }
      return { outcome: 'failed', message: msg }
    }
  }

  let marketplace
  try {
    marketplace = await getMarketplace(marketplaceName)
  } catch (err) {
    return { outcome: 'failed', message: errorMessage(err) }
  }

  if (marketplace.plugins.length === 0) {
    return {
      outcome: 'failed',
      message: `Marketplace "${marketplaceName}" does not contain any plugins.`,
    }
  }

  if (marketplace.plugins.length > 1) {
    return {
      outcome: 'browse-marketplace',
      marketplaceName,
      marketplaceAdded,
    }
  }

  const entry = marketplace.plugins[0]!
  const pluginId = resolvePluginRedirect(
    createPluginId(entry.name, marketplaceName),
  )
  if (await requiresInteractiveCommandReview(pluginId, entry)) {
    return {
      outcome: 'browse-marketplace',
      marketplaceName,
      targetPlugin: entry.name,
      marketplaceAdded,
    }
  }

  onProgress?.(`Installing ${pluginId}…`)
  const opResult = await installPluginOp(pluginId, 'user')
  clearAllCaches()
  if (!opResult.success) {
    return { outcome: 'failed', message: opResult.message }
  }
  return {
    outcome: 'installed',
    pluginId: opResult.pluginId ?? pluginId,
    pluginName: opResult.pluginName ?? entry.name,
    marketplaceName,
    message: opResult.message,
  }
}
