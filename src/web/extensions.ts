/**
 * `/api/ext/*`: the data and actions behind the sidebar's Skills, Plugins,
 * Memory, Hooks, Mods, Channels and Stats dialogs. Everything runs in the
 * `claude web` process through the same modules as `/skills`, `/plugin`,
 * `claude plugin`, `/memory`, `/hooks` and `/stats`; nothing is shelled out.
 * Project scope is the web process's original cwd, which `claude web` sets to
 * its workspace. The browser names things (skill, plugin, hook position);
 * file paths are always looked up here, never taken from a request.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { mkdir, readdir, readFile, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { basename, dirname, join, relative, resolve, sep } from 'path'
import { z } from 'zod/v4'
import { getOriginalCwd } from '../bootstrap/state.js'
import {
  batchSetOfflineInteractiveConfig,
  type ConfigBatchEntry,
  type ConfigScope,
  listOfflineInteractiveConfig,
  setOfflineInteractiveConfig,
} from '../cli/configControl.js'
import { type Command, clearCommandsCache, getCommandName, getCommands } from '../commands.js'
import type { ModConfigValue } from '../services/mods/config.js'
import { listFilesRecursive, scanMemoryFiles } from '../memdir/memoryScan.js'
import { getAutoMemPath, getMemoryBaseDir, isAutoMemoryEnabled } from '../memdir/paths.js'
import type { HookCommand, HookMatcher } from '../schemas/hooks.js'
import { fetchOpenAIActivity } from '../services/api/usage.js'
import { isChannelAllowlisted } from '../services/mcp/channelAllowlist.js'
import { canonicalBuiltinPluginId, isBuiltinPluginId } from '../plugins/builtinPluginIds.js'
import {
  installPluginOp,
  type InstallableScope,
  setPluginEnabledOp,
  uninstallPluginOp,
  updatePluginOp,
} from '../services/plugins/pluginOperations.js'
import { getPluginErrorMessage, type LoadedPlugin, type PluginError } from '../types/plugin.js'
import { clearMemoryFileCaches, getMemoryFiles } from '../utils/claudemd.js'
import { logForDebugging } from '../utils/debug.js'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { errorMessage } from '../utils/errors.js'
import { parseSessionInfoFromLite } from '../utils/listSessionsImpl.js'
import { renderModelName } from '../utils/model/model.js'
import { clearAllCaches } from '../utils/plugins/cacheUtils.js'
import {
  addMarketplaceSource,
  getMarketplaceCacheOnly,
  loadKnownMarketplacesConfig,
  refreshMarketplace,
  removeMarketplaceSource,
  saveMarketplaceToSettings,
} from '../utils/plugins/marketplaceManager.js'
import { ESONHUGH_MARKETPLACE_NAME } from '../utils/plugins/esonhughMarketplace.js'
import { OFFICIAL_MARKETPLACE_NAME } from '../utils/plugins/officialMarketplace.js'
import { parseMarketplaceInput } from '../utils/plugins/parseMarketplaceInput.js'
import { loadPluginMcpServers } from '../utils/plugins/mcpPluginIntegration.js'
import {
  clearInstalledPluginsCache,
  getInstalledPluginsFilePath,
  getInstalledPluginsReadRefusal,
  getSetAsideInstalledPluginsNote,
  getUnreadableInstalledPluginsNote,
  isInstallationRelevantToCurrentProject,
  loadInstalledPluginsV2,
} from '../utils/plugins/installedPluginsManager.js'
import { getTrustedPluginConfigs } from '../utils/plugins/mcpbHandler.js'
import {
  describePluginOptions,
  PluginOptionRefusedError,
  pluginDisplayName,
  preparePluginOptionValues,
  redactOptionValues,
} from '../utils/plugins/pluginConfigure.js'
import { loadAllPlugins } from '../utils/plugins/pluginLoader.js'
import {
  getPluginStorageId,
  loadPluginOptions,
  type PluginOptionSchema,
  savePluginOptions,
} from '../utils/plugins/pluginOptionsStorage.js'
import { getProjectsDir } from '../utils/sessionStorage.js'
import { readSessionLite, sanitizePath } from '../utils/sessionStoragePortable.js'
import type { EditableSettingSource } from '../utils/settings/constants.js'
import {
  getInitialSettings,
  getSettingsFilePathForSource,
  getSettingsForSource,
  updateSettingsForSource,
} from '../utils/settings/settings.js'
import { getSkillOverride, isSkillOverridable } from '../utils/skillOverrides.js'
import { aggregateClaudeCodeStats } from '../utils/stats.js'

export class ExtError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

const MAX_PREVIEW_BYTES = 64 * 1024
// Plugin and marketplace names: what `claude plugin` accepts, no paths.
const NAME = /^[A-Za-z0-9][\w.-]{0,127}$/
const PLUGIN_ID = /^[A-Za-z0-9][\w.-]{0,127}(@[A-Za-z0-9][\w.-]{0,127})?$/
const SKILL_NAME = /^[A-Za-z0-9][\w.:-]{0,199}$/
const CHANNEL_ENTRY = /^plugin:[A-Za-z0-9][\w.-]{0,127}@[A-Za-z0-9][\w.-]{0,127}$/

export function tildify(path: string): string {
  const home = homedir()
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
}

async function readPreview(path: string): Promise<string> {
  try {
    const text = await readFile(path, 'utf8')
    return text.length > MAX_PREVIEW_BYTES ? `${text.slice(0, MAX_PREVIEW_BYTES)}\n…` : text
  } catch {
    return ''
  }
}

/**
 * A marketplace source typed into the page: `owner/repo` or an https URL.
 * Local paths and ssh remotes stay with the CLI, so nothing from the page
 * names a file on this machine.
 */
export function parseWebMarketplaceSource(input: string): string | undefined {
  const value = input.trim()
  if (value.length > 500 || /\s/.test(value)) return undefined
  if (/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*(#[\w./-]+)?$/.test(value)) return value
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return undefined
    return value
  } catch {
    return undefined
  }
}

// ---- skills (as /skills) ----

type SkillCommand = Extract<Command, { type: 'prompt' }>

const SKILL_LOADERS = new Set(['skills', 'commands_DEPRECATED', 'plugin', 'bundled'])

export type SkillGroup = 'project' | 'user' | 'plugin' | 'builtin'

function skillGroup(cmd: SkillCommand): SkillGroup {
  if (cmd.source === 'plugin') return 'plugin'
  if (cmd.source === 'bundled' || cmd.source === 'builtin' || cmd.loadedFrom === 'bundled') return 'builtin'
  if (cmd.source === 'userSettings') return 'user'
  return 'project'
}

async function skillCommands(): Promise<SkillCommand[]> {
  const commands = await getCommands(getOriginalCwd())
  return commands.filter(
    (cmd): cmd is SkillCommand => cmd.type === 'prompt' && SKILL_LOADERS.has(cmd.loadedFrom ?? '') && !cmd.isHidden,
  )
}

export async function listSkills() {
  clearCommandsCache()
  const overrides = getInitialSettings().skillOverrides
  return (await skillCommands()).map(cmd => {
    const group = skillGroup(cmd)
    return {
      name: cmd.name,
      display: getCommandName(cmd),
      group,
      where:
        group === 'plugin'
          ? (cmd.pluginInfo?.repository ?? 'plugin')
          : group === 'builtin'
            ? ''
            : tildify(cmd.skillRoot ?? (cmd.skillFile ? dirname(cmd.skillFile.path) : '')),
      description: cmd.description ?? '',
      on: getSkillOverride(cmd, overrides) !== 'off',
      toggleable: isSkillOverridable(cmd),
    }
  })
}

async function findSkill(name: string): Promise<SkillCommand> {
  if (!SKILL_NAME.test(name)) throw new ExtError('Invalid skill name')
  const skill = (await skillCommands()).find(cmd => cmd.name === name)
  if (!skill) throw new ExtError('Skill not found', 404)
  return skill
}

export async function skillContent(name: string): Promise<{ content: string; file?: string }> {
  const skill = await findSkill(name)
  const file = skill.skillFile?.path
  return file ? { content: await readPreview(file), file: tildify(file) } : { content: '' }
}

/** Same write as the /skills menu: `skillOverrides` in local settings, "on" removes the entry. */
export async function setSkillEnabled(name: string, on: boolean): Promise<void> {
  const skill = await findSkill(name)
  if (!isSkillOverridable(skill)) throw new ExtError('This skill is turned off with its plugin')
  const { error } = updateSettingsForSource('localSettings', {
    skillOverrides: { [skill.name]: on ? undefined : 'off' },
  })
  if (error) throw new ExtError(error.message, 500)
  clearCommandsCache()
}

// ---- plugins (as /plugin and `claude plugin`) ----

function countEntries(dirs: (string | undefined)[], match: (dir: string, name: string) => boolean): number {
  let n = 0
  for (const dir of dirs) {
    if (!dir) continue
    try {
      n += readdirSync(dir).filter(name => match(dir, name)).length
    } catch {
      // Missing component folder.
    }
  }
  return n
}

/** What a plugin brings, for the tags under each row: `{ skills: 4, mcp: 1 }`. */
export function pluginParts(plugin: LoadedPlugin): Record<string, number> {
  const skills = countEntries([plugin.skillsPath, ...(plugin.skillsPaths ?? [])], (dir, name) =>
    existsSync(join(dir, name, 'SKILL.md')),
  )
  const commands = countEntries([plugin.commandsPath, ...(plugin.commandsPaths ?? [])], (_, name) => name.endsWith('.md'))
  const agents = countEntries([plugin.agentsPath, ...(plugin.agentsPaths ?? [])], (_, name) => name.endsWith('.md'))
  const hooks = Object.values(plugin.hooksConfig ?? {}).flatMap(m => m ?? []).flatMap(m => m.hooks).length
  const parts: Record<string, number> = {
    skills,
    commands,
    agents,
    hooks,
    mcp: Object.keys(
      plugin.mcpServers ?? (typeof plugin.manifest.mcpServers === 'object' && !Array.isArray(plugin.manifest.mcpServers) ? plugin.manifest.mcpServers : {}),
    ).length,
    mods: plugin.hookModules?.length ? 1 : 0,
  }
  return Object.fromEntries(Object.entries(parts).filter(([, n]) => n > 0))
}

async function allPlugins(): Promise<LoadedPlugin[]> {
  const { enabled, disabled } = await loadAllPlugins()
  return [...enabled, ...disabled]
}

function marketplaceUrl(source: { source: string; repo?: string; url?: string; path?: string } | undefined): string {
  if (!source) return ''
  if (source.source === 'github' && source.repo) return `github.com/${source.repo}`
  return source.url ?? (source.path ? tildify(source.path) : source.source)
}

/** Where a plugin is installed: `session` for `--plugin-dir`, which nothing here can remove. */
export type PluginScope = InstallableScope | 'managed' | 'session'

// The installation `/plugin` acts on when a plugin is installed more than once.
const SCOPE_ORDER = ['local', 'project', 'user', 'managed'] as const

/** The scope of the installation of `id` that applies here, from installed_plugins.json. */
function installedScope(id: string): InstallableScope | 'managed' | undefined {
  const scopes: string[] = (loadInstalledPluginsV2().plugins[id] ?? [])
    .filter(isInstallationRelevantToCurrentProject)
    .map(i => i.scope)
  return SCOPE_ORDER.find(scope => scopes.includes(scope))
}

/** Why installed_plugins.json can't be used, or undefined when it can (or doesn't exist). */
function installedRegistryError(): string | undefined {
  const refusal = getInstalledPluginsReadRefusal()
  if (refusal) return refusal
  const path = getInstalledPluginsFilePath()
  try {
    JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    return `${tildify(path)} could not be read, so installed plugins are not shown: ${errorMessage(error)}`
  }
  return undefined
}

function readManifest(installPath: string): { version?: string; description?: string } {
  try {
    const manifest = JSON.parse(readFileSync(join(installPath, '.claude-plugin', 'plugin.json'), 'utf8'))
    return typeof manifest === 'object' && manifest ? manifest : {}
  } catch {
    return {}
  }
}

const isConfigurable = (plugin: LoadedPlugin | undefined) => Object.keys(plugin?.manifest.userConfig ?? {}).length > 0

/**
 * The Plugins dialog: what installed_plugins.json records (as `claude plugin
 * list`), with this app's on/off, the built-ins, the marketplaces' plugins
 * and the problems found on the way. Caches are dropped first, so changes
 * made by the CLI or another app show.
 */
export async function listPlugins() {
  clearAllCaches()
  clearInstalledPluginsCache()
  const errors: { source: string; message: string }[] = []
  let loaded: LoadedPlugin[] = []
  let loadErrors: PluginError[] = []
  try {
    const result = await loadAllPlugins()
    loaded = [...result.enabled, ...result.disabled]
    loadErrors = result.errors
  } catch (error) {
    errors.push({ source: 'plugins', message: errorMessage(error) })
  }
  const byId = new Map(loaded.filter(p => !p.isBuiltin).map(p => [getPluginStorageId(p), p]))
  const registryError = installedRegistryError()
  if (registryError) errors.push({ source: 'installed_plugins.json', message: registryError })
  const notes = [getSetAsideInstalledPluginsNote(), getUnreadableInstalledPluginsNote()].filter(
    (note): note is string => note !== null,
  )

  let known: Awaited<ReturnType<typeof loadKnownMarketplacesConfig>> = {}
  try {
    known = await loadKnownMarketplacesConfig()
  } catch (error) {
    errors.push({ source: 'known_marketplaces.json', message: errorMessage(error) })
  }
  // The fork's own marketplace first, then Anthropic's, then the rest as added.
  const rank = (name: string) => [ESONHUGH_MARKETPLACE_NAME, OFFICIAL_MARKETPLACE_NAME].indexOf(name) >>> 0
  const marketplaces = await Promise.all(
    Object.entries(known)
      .sort(([a], [b]) => rank(a) - rank(b))
      .map(async ([name, entry]) => ({
        name,
        url: marketplaceUrl(entry?.source as { source: string; repo?: string; url?: string; path?: string }),
        official: name === OFFICIAL_MARKETPLACE_NAME || name === ESONHUGH_MARKETPLACE_NAME,
        data: await getMarketplaceCacheOnly(name).catch(() => null),
      })),
  )
  const latest = new Map<string, string>()
  for (const m of marketplaces) {
    for (const entry of m.data?.plugins ?? []) if (entry.version) latest.set(`${entry.name}@${m.name}`, entry.version)
  }

  const enabledSetting = getInitialSettings().enabledPlugins ?? {}
  const errorPlugin = (e: PluginError) => ('plugin' in e ? e.plugin : undefined)
  const errorsFor = (id: string) => loadErrors.filter(e => e.source === id || errorPlugin(e) === id).map(getPluginErrorMessage)
  const row = (id: string, scope: PluginScope, plugin: LoadedPlugin | undefined, installPath?: string) => {
    const manifest = plugin?.manifest ?? (installPath ? readManifest(installPath) : {})
    const version = typeof manifest.version === 'string' ? manifest.version : ''
    const newest = latest.get(id)
    const setting = enabledSetting[id]
    const at = id.indexOf('@')
    return {
      id,
      name: plugin?.name ?? (at === -1 ? id : id.slice(0, at)),
      marketplace: at === -1 ? '' : id.slice(at + 1),
      version,
      description: typeof manifest.description === 'string' ? manifest.description : '',
      on: plugin ? plugin.enabled !== false : setting !== undefined && setting !== false,
      parts: plugin ? pluginParts(plugin) : {},
      scope,
      removable: scope !== 'managed' && scope !== 'session',
      configurable: isConfigurable(plugin),
      errors: errorsFor(id),
      ...(newest && version && newest !== version && { update: newest }),
    }
  }
  const installed: ReturnType<typeof row>[] = []
  for (const [id, records] of Object.entries(registryError ? {} : loadInstalledPluginsV2().plugins)) {
    const scope = installedScope(id)
    if (!scope) continue
    installed.push(row(id, scope, byId.get(id), records.find(r => r.scope === scope)?.installPath))
    byId.delete(id)
  }
  // Loaded without an install record: `--plugin-dir`, skills folders, managed.
  // With no readable registry every plugin would look like that, so only the
  // session ones are listed then.
  for (const [id, plugin] of byId) {
    const session = id.endsWith('@inline')
    if (registryError && !session) continue
    installed.push(row(id, session ? 'session' : 'managed', plugin))
  }
  const installedIds = new Set(installed.map(p => p.id))
  // Errors with no row of their own: a plugin or marketplace that didn't load.
  for (const e of loadErrors) {
    const plugin = errorPlugin(e)
    if (installedIds.has(e.source) || (plugin && installedIds.has(plugin))) continue
    errors.push({ source: e.source, message: getPluginErrorMessage(e) })
  }

  const builtin = loaded
    .filter(p => p.isBuiltin && canonicalBuiltinPluginId(getPluginStorageId(p)) === getPluginStorageId(p))
    .map(p => ({
      id: getPluginStorageId(p),
      name: p.name,
      description: p.manifest.description ?? '',
      on: p.enabled !== false,
      parts: pluginParts(p),
      configurable: isConfigurable(p),
    }))

  const discover = marketplaces.flatMap(m =>
    (m.data?.plugins ?? []).map(entry => {
      const id = `${entry.name}@${m.name}`
      const record = entry as Record<string, unknown>
      return {
        id,
        name: entry.name,
        marketplace: m.name,
        description: entry.description ?? '',
        installed: installedIds.has(id),
        channel: (Array.isArray(record.channels) && record.channels.length > 0) || isChannelAllowlisted(id),
      }
    }),
  )
  return {
    installed,
    builtin,
    discover,
    marketplaces: marketplaces.map(({ name, url, official }) => ({ name, url, official })),
    errors,
    notes,
  }
}

function checkPluginId(id: string): string {
  if (!PLUGIN_ID.test(id)) throw new ExtError('Invalid plugin id')
  return id
}

function opResult(result: { success: boolean; message: string }): { message: string } {
  clearAllCaches()
  if (!result.success) throw new ExtError(result.message, 422)
  return { message: result.message }
}

/**
 * `/plugin`'s actions. Install goes to `scope` (user by default); uninstall
 * and update act on the installation that applies here, wherever it is.
 * Uninstall also drops the plugin from every app's settings (see
 * uninstallPluginOp), so the CLI, web and desktop don't install it again.
 */
export async function pluginAction(
  action: 'install' | 'uninstall' | 'enable' | 'disable' | 'update',
  id: string,
  scope: InstallableScope = 'user',
): Promise<{ message: string }> {
  checkPluginId(id)
  clearInstalledPluginsCache()
  if (isBuiltinPluginId(id) && action !== 'enable' && action !== 'disable') {
    throw new ExtError('Built-in plugins can only be turned on or off', 422)
  }
  switch (action) {
    case 'install':
      return opResult(await installPluginOp(id, scope))
    case 'enable':
    case 'disable':
      return opResult(await setPluginEnabledOp(id, action === 'enable'))
    case 'uninstall':
    case 'update': {
      const installedAt = installedScope(id)
      if (!installedAt) {
        const session = (await allPlugins()).some(p => getPluginStorageId(p) === id && id.endsWith('@inline'))
        throw new ExtError(
          session ? `${id} was loaded for this session with --plugin-dir; it isn't installed` : `${id} is not installed`,
          422,
        )
      }
      if (installedAt === 'managed') throw new ExtError(`${id} is managed by your organization`, 422)
      return opResult(
        action === 'uninstall' ? await uninstallPluginOp(id, installedAt) : await updatePluginOp(id, installedAt),
      )
    }
  }
}

async function findPlugin(id: string): Promise<LoadedPlugin> {
  checkPluginId(id)
  const plugin = (await allPlugins()).find(p => getPluginStorageId(p) === id)
  if (!plugin) throw new ExtError('Plugin not found', 404)
  return plugin
}

/** `claude plugin configure <plugin> --json`: the options, and what is set (never a secret). */
export async function pluginConfig(id: string) {
  const plugin = await findPlugin(id)
  const pluginId = getPluginStorageId(plugin)
  const schema: PluginOptionSchema = plugin.manifest.userConfig ?? {}
  return {
    pluginId,
    displayName: pluginDisplayName(plugin.manifest),
    schema,
    ...describePluginOptions(
      schema,
      loadPluginOptions(pluginId),
      Object.assign({}, ...getTrustedPluginConfigs(pluginId).map(config => config.options)),
    ),
  }
}

/**
 * `claude plugin configure <plugin> --values-stdin`: the same checks, and
 * sensitive values go to secure storage. A blank keeps a saved secret.
 */
export async function savePluginConfig(id: string, values: Record<string, string>): Promise<{ saved: string[] }> {
  const plugin = await findPlugin(id)
  const pluginId = getPluginStorageId(plugin)
  const schema: PluginOptionSchema = plugin.manifest.userConfig ?? {}
  try {
    const final = preparePluginOptionValues(schema, values, loadPluginOptions(pluginId))
    const saved = Object.keys(final)
    if (saved.length > 0) {
      // A cleared option is saved as '', which is not one of its choices.
      savePluginOptions(
        pluginId,
        final,
        Object.fromEntries(
          Object.entries(schema).map(([key, field]) => [key, final[key] === '' ? { ...field, options: undefined } : field]),
        ),
      )
    }
    clearAllCaches()
    return { saved }
  } catch (error) {
    const refused = error instanceof PluginOptionRefusedError
    throw new ExtError(
      redactOptionValues(schema, values, refused ? error.message : `Failed to save configuration: ${errorMessage(error)}`),
      refused ? 422 : 500,
    )
  }
}

/**
 * `claude plugin marketplace add <source>` at user scope. The page may only
 * name `owner/repo` or an https URL; the desktop app, which nothing else can
 * reach, may also name a folder, a file or an ssh remote, as the CLI does.
 */
export async function addMarketplace(input: string, { local = false } = {}): Promise<{ name: string }> {
  let parsed: Awaited<ReturnType<typeof parseMarketplaceInput>>
  if (local) {
    const value = input.trim()
    if (!value || value.length > 500 || value.startsWith('-')) throw new ExtError('Invalid marketplace source')
    parsed = await parseMarketplaceInput(value)
    if (!parsed) throw new ExtError('Use owner/repo, a URL, an ssh remote or a local path')
    if ('error' in parsed) throw new ExtError(String(parsed.error))
  } else {
    const source = parseWebMarketplaceSource(input)
    if (!source) throw new ExtError('Use owner/repo or an https URL')
    parsed = await parseMarketplaceInput(source)
    if (!parsed) throw new ExtError('Invalid marketplace source')
    if ('error' in parsed) throw new ExtError(String(parsed.error))
    if (parsed.source !== 'github' && parsed.source !== 'git' && parsed.source !== 'url') {
      throw new ExtError('Use owner/repo or an https URL')
    }
  }
  let added: Awaited<ReturnType<typeof addMarketplaceSource>>
  try {
    // Refused like `claude plugin marketplace add`, rather than re-pointing a marketplace.
    added = await addMarketplaceSource(parsed, undefined, { refuseNameCollision: true, refuseInvalidName: true })
  } catch (error) {
    // A name taken by another marketplace, an invalid name, a failed fetch.
    throw new ExtError(errorMessage(error), 422)
  }
  saveMarketplaceToSettings(added.name, { source: added.resolvedSource }, 'userSettings')
  clearAllCaches()
  return { name: added.name }
}

async function knownMarketplaces() {
  try {
    return await loadKnownMarketplacesConfig()
  } catch (error) {
    throw new ExtError(errorMessage(error), 422)
  }
}

/**
 * Refresh or remove one marketplace. Remove also uninstalls its plugins and
 * drops it and them from every app's settings (see removeMarketplaceSource).
 */
export async function marketplaceAction(
  action: 'refresh' | 'remove',
  name: string,
): Promise<{ removedPluginIds?: string[] }> {
  if (!NAME.test(name)) throw new ExtError('Invalid marketplace name')
  if (!(name in (await knownMarketplaces()))) throw new ExtError('Marketplace not found', 404)
  try {
    if (action === 'refresh') {
      await refreshMarketplace(name)
      return {}
    }
    const { removedPluginIds } = await removeMarketplaceSource(name)
    return { removedPluginIds }
  } catch (error) {
    throw new ExtError(errorMessage(error), 422)
  } finally {
    clearAllCaches()
  }
}

/** `claude plugin marketplace update` with no name: each one, the failures reported. */
export async function refreshAllMarketplaces(): Promise<{ refreshed: string[]; failed: { name: string; error: string }[] }> {
  const refreshed: string[] = []
  const failed: { name: string; error: string }[] = []
  for (const name of Object.keys(await knownMarketplaces())) {
    try {
      await refreshMarketplace(name)
      refreshed.push(name)
    } catch (error) {
      failed.push({ name, error: errorMessage(error) })
    }
  }
  clearAllCaches()
  return { refreshed, failed }
}

// ---- channels (plugins that declare `channels`; defaults become --channels) ----

function channelsFile(configDir: string): string {
  return join(configDir, 'web', 'channels.json')
}

/** `plugin:<name>@<marketplace>` entries every new web session gets as `--channels`. */
export function readDefaultChannels(configDir: string): string[] {
  try {
    const raw = JSON.parse(readFileSync(channelsFile(configDir), 'utf8')) as { channels?: unknown }
    return Array.isArray(raw.channels)
      ? raw.channels.filter((c): c is string => typeof c === 'string' && CHANNEL_ENTRY.test(c))
      : []
  } catch {
    return []
  }
}

/**
 * Channel plugins: those that declare `channels`, and the approved ones (the
 * official telegram/discord/imessage/fakechat declare none), whose every MCP
 * server is a channel.
 */
export async function listChannels(configDir: string) {
  const defaults = new Set(readDefaultChannels(configDir))
  const plugins = (await allPlugins()).filter(p => !p.isBuiltin)
  const rows = await Promise.all(
    plugins.map(async p => {
      const id = getPluginStorageId(p)
      const declared = p.manifest.channels ?? []
      const channels = declared.length
        ? declared
        : isChannelAllowlisted(id)
          ? Object.keys(p.mcpServers ?? (await loadPluginMcpServers(p)) ?? {}).map(server => ({
              server,
              displayName: undefined,
            }))
          : []
      return channels.map(channel => ({
        name: channel.server,
        displayName: channel.displayName ?? channel.server,
        plugin: id,
        // The runtime name a plugin's MCP server connects under.
        server: `plugin:${p.name}:${channel.server}`,
        pluginEnabled: p.enabled !== false,
        def: defaults.has(`plugin:${id}`),
      }))
    }),
  )
  return rows.flat()
}

export async function setDefaultChannel(configDir: string, plugin: string, on: boolean): Promise<void> {
  const entry = `plugin:${checkPluginId(plugin)}`
  if (!CHANNEL_ENTRY.test(entry)) throw new ExtError('A channel plugin needs plugin@marketplace')
  const next = new Set(readDefaultChannels(configDir))
  if (on) next.add(entry)
  else next.delete(entry)
  await mkdir(join(configDir, 'web'), { recursive: true })
  await writeFile(channelsFile(configDir), JSON.stringify({ channels: [...next] }, null, 2) + '\n')
}

// ---- memory (as /memory; search through the memory.sqlite FTS index) ----

type MemoryEntry = { id: string; kind: string; title: string; where: string; path: string; modified?: number; missing?: boolean }

async function memoryEntries(contextCwd?: string): Promise<MemoryEntry[]> {
  clearMemoryFileCaches()
  const originalCwd = getOriginalCwd()
  const cwd = contextCwd ? resolve(contextCwd) : originalCwd
  const useOriginalCwd = resolve(cwd) === resolve(originalCwd)
  const userPath = join(getClaudeConfigHomeDir(), 'CLAUDE.md')
  const projectPath = join(cwd, 'CLAUDE.md')
  const loaded = (await getMemoryFiles()).filter(f =>
    useOriginalCwd ? f.type !== 'AutoMem' && f.type !== 'TeamMem' : f.type === 'Managed' || f.type === 'User',
  )
  const contextRuleFiles = useOriginalCwd
    ? []
    : await listFilesRecursive(join(cwd, '.claude', 'rules'))
        .then(names => names.filter(f => f.endsWith('.md')).map(f => join(cwd, '.claude', 'rules', f)))
        .catch(() => [])
  const paths = [
    userPath,
    projectPath,
    ...(useOriginalCwd
      ? []
      : [join(cwd, '.claude', 'CLAUDE.md'), join(cwd, 'CLAUDE.local.md'), ...contextRuleFiles]),
    ...loaded.map(f => f.path),
  ]
  const seen = new Set<string>()
  const entries: MemoryEntry[] = []
  const resolvedUser = resolve(userPath)
  const resolvedProject = resolve(projectPath)
  const resolvedDotProject = resolve(join(cwd, '.claude', 'CLAUDE.md'))
  for (const path of paths) {
    const key = resolve(path)
    if (seen.has(key)) continue
    seen.add(key)
    const missing = !existsSync(path)
    if (key !== resolvedUser && key !== resolvedProject && missing) continue
    const kind =
      key === resolvedUser
        ? 'user'
        : key === resolvedProject || key === resolvedDotProject
          ? 'project'
          : basename(path) === 'CLAUDE.local.md'
            ? 'local'
            : 'other'
    // The user and project files are listed even before they exist, so they can be created.
    entries.push({ id: `f${entries.length}`, kind, title: basename(path), where: tildify(path), path, ...(missing && { missing }) })
  }
  if (isAutoMemoryEnabled()) {
    const signal = new AbortController().signal
    const autoDirs: string[] = [getAutoMemPath()]
    const memProjectsDir = join(getMemoryBaseDir(), 'projects')
    const storageProjectsDir = getProjectsDir()
    if (!useOriginalCwd && !process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE) {
      autoDirs.push(join(memProjectsDir, sanitizePath(cwd), 'memory'))
    }
    for (const base of [memProjectsDir, storageProjectsDir]) {
      for (const dir of await readdir(base).catch(() => [])) {
        autoDirs.push(join(base, dir, 'memory'))
      }
    }
    const seenAutoDirs = new Set<string>()
    const seenAutoFiles = new Set<string>()
    const allHeaders = []
    for (const dir of autoDirs) {
      const resolvedDir = resolve(dir)
      if (seenAutoDirs.has(resolvedDir)) continue
      seenAutoDirs.add(resolvedDir)
      // Every file, not the newest 200 that recall prompts list, so the page can show and search all of them.
      for (const header of await scanMemoryFiles(dir, signal, Infinity)) {
        const fileKey = resolve(header.filePath)
        if (seenAutoFiles.has(fileKey)) continue
        seenAutoFiles.add(fileKey)
        allHeaders.push(header)
      }
    }
    for (const m of allHeaders.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      entries.push({
        id: `a${entries.length}`,
        kind: 'auto',
        title: m.filename.replace(/\.md$/, ''),
        where: tildify(m.filePath),
        path: m.filePath,
        modified: m.mtimeMs,
      })
    }
  }
  return entries
}

function sqliteEnabled(): boolean {
  return getInitialSettings().memory?.sqlite?.enabled === true
}

export async function listMemory(contextCwd?: string) {
  const entries = await memoryEntries(contextCwd)
  const sqlite = sqliteEnabled()
  let index: { path: string; files: number; chunks: number; builtAt?: number } | undefined
  if (sqlite && typeof Bun !== 'undefined') {
    const { getMemoryIndexStatus } = await import('../memdir/memoryIndex.js')
    const status = getMemoryIndexStatus()
    index = { path: tildify(status.path), files: status.files, chunks: status.chunks, builtAt: status.builtAt }
  }
  return {
    files: await Promise.all(
      entries.map(async ({ path, ...entry }) => ({ ...entry, body: await readPreview(path) })),
    ),
    autoMemory: isAutoMemoryEnabled(),
    sqlite,
    ...(index && { index }),
  }
}

/** Creates a missing user or project CLAUDE.md without overwriting an existing file. */
export async function createMemoryFile(
  kind: 'user' | 'project',
  contextCwd?: string,
): Promise<{ path: string }> {
  const originalCwd = getOriginalCwd()
  const cwd = contextCwd ? resolve(contextCwd) : originalCwd
  const target = kind === 'user' ? join(getClaudeConfigHomeDir(), 'CLAUDE.md') : join(cwd, 'CLAUDE.md')
  await mkdir(dirname(target), { recursive: true })
  try {
    await writeFile(target, '# CLAUDE.md\n\n', { encoding: 'utf8', flag: 'wx' })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
  clearMemoryFileCaches()
  return { path: tildify(target) }
}

export type MemorySearchResult = {
  memory: { id: string; snippet: string; match?: [number, number] }[]
  sessions: { session: string; title?: string; snippet: string; match?: [number, number] }[]
}

export async function searchMemoryIndex(
  query: string,
  scope: 'all' | 'memory' | 'session',
  contextCwd?: string,
): Promise<MemorySearchResult> {
  const q = query.trim().slice(0, 200)
  if (q.length < 2 || !sqliteEnabled() || typeof Bun === 'undefined') return { memory: [], sessions: [] }
  const entries = await memoryEntries(contextCwd)
  const extraMemoryFiles = entries.filter(e => !e.missing && e.kind !== 'auto').map(e => e.path)
  const { searchMemory } = await import('../memdir/memoryIndex.js')
  // Separate searches, so transcript chunks cannot take every slot from memory files.
  // One row per file, so a long session cannot fill the slots and hide other sessions.
  const [memoryHits, sessionHits] = await Promise.all([
    scope === 'session'
      ? []
      : searchMemory({
          query: q,
          scopes: ['user', 'project'],
          limit: 1000,
          onePerFile: true,
          extraMemoryFiles,
        }),
    scope === 'memory'
      ? []
      : searchMemory({ query: q, scopes: ['session'], limit: 1000, onePerFile: true, allSessions: true }),
  ])
  const byPath = new Map(entries.map(e => [resolve(e.path), e.id]))
  const enrichLimit = 200
  const enrichedHead = await Promise.all(
    sessionHits.slice(0, enrichLimit).map(async (h): Promise<MemorySearchResult['sessions']> => {
      const session = basename(h.path, '.jsonl')
      const lite = await readSessionLite(h.path).catch(() => null)
      if (lite) {
        const firstNewline = lite.head.indexOf('\n')
        const firstLine = firstNewline >= 0 ? lite.head.slice(0, firstNewline) : lite.head
        if (firstLine.includes('"isSidechain":true') || firstLine.includes('"isSidechain": true')) {
          return []
        }
        const info = parseSessionInfoFromLite(session, lite)
        const title = info?.customTitle || info?.summary || info?.firstPrompt
        return [{ session, ...(title && { title }), snippet: h.snippet, match: h.match }]
      }
      return [{ session, snippet: h.snippet, match: h.match }]
    }),
  )
  const remainingSessions: MemorySearchResult['sessions'] = sessionHits.slice(enrichLimit).map(h => ({
    session: basename(h.path, '.jsonl'),
    snippet: h.snippet,
    match: h.match,
  }))
  return {
    memory: memoryHits.flatMap(h => {
      const id = h.kind === 'memory' ? byPath.get(resolve(h.path)) : undefined
      return id ? [{ id, snippet: h.snippet, match: h.match }] : []
    }),
    sessions: [...enrichedHead.flat(), ...remainingSessions],
  }
}

export function setMemoryToggle(key: 'autoMemory' | 'sqlite', on: boolean): void {
  const { error } = updateSettingsForSource(
    'userSettings',
    key === 'autoMemory' ? { autoMemoryEnabled: on } : { memory: { sqlite: { enabled: on } } },
  )
  if (error) throw new ExtError(error.message, 500)
}

// ---- hooks (read-only, like the TUI's /hooks: edit settings.json or ask Claude) ----

const EDITABLE: EditableSettingSource[] = ['userSettings', 'projectSettings', 'localSettings']

function settingsHooks(source: EditableSettingSource): Partial<Record<string, HookMatcher[]>> {
  return (getSettingsForSource(source)?.hooks ?? {}) as Partial<Record<string, HookMatcher[]>>
}

export async function listHooks() {
  const seen = new Set<string>()
  const rows: {
    event: string
    matcher: string
    command: string
    timeout?: number
    source: string
    label: string
  }[] = []
  for (const source of EDITABLE) {
    const file = getSettingsFilePathForSource(source)
    if (!file || seen.has(resolve(file))) continue
    seen.add(resolve(file))
    for (const [event, matchers] of Object.entries(settingsHooks(source))) {
      ;(matchers ?? []).forEach(m =>
        m.hooks.forEach(h =>
          rows.push({
            event,
            matcher: m.matcher ?? '',
            command: hookText(h),
            ...(typeof h.timeout === 'number' && { timeout: h.timeout }),
            source: source === 'userSettings' ? 'user' : source === 'projectSettings' ? 'project' : 'local',
            label: tildify(file),
          }),
        ),
      )
    }
  }
  for (const [event, matchers] of Object.entries(getSettingsForSource('policySettings')?.hooks ?? {})) {
    for (const m of matchers ?? []) {
      for (const h of m.hooks) {
        rows.push({ event, matcher: m.matcher ?? '', command: hookText(h), source: 'policy', label: '' })
      }
    }
  }
  for (const plugin of (await loadAllPlugins()).enabled) {
    for (const [event, matchers] of Object.entries(plugin.hooksConfig ?? {}) as [string, HookMatcher[] | undefined][]) {
      for (const m of matchers ?? []) {
        for (const h of m.hooks) {
          rows.push({
            event,
            matcher: m.matcher ?? '',
            command: hookText(h),
            ...(typeof h.timeout === 'number' && { timeout: h.timeout }),
            source: 'plugin',
            label: plugin.name,
          })
        }
      }
    }
  }
  return { disabled: getInitialSettings().disableAllHooks === true, hooks: rows }
}

function hookText(h: HookCommand): string {
  switch (h.type) {
    case 'command':
      return h.command
    case 'http':
      return h.url
    default:
      return h.prompt
  }
}

// ---- mods (plugins with hook modules) ----

/** Events and UI surfaces a mod's source registers, for the list's second line. */
export function scanModSource(source: string): { events: string[]; surfaces: string[] } {
  const events = new Set<string>()
  const surfaces = new Set<string>()
  for (const m of source.matchAll(/\$\.on\(\s*['"]([\w.]+)['"]/g)) events.add(m[1]!)
  for (const m of source.matchAll(/component:\s*['"](\w+)['"]/g)) surfaces.add(m[1]!)
  if (/\$\.command\.register\(/.test(source)) events.add('command.run')
  return { events: [...events], surfaces: [...surfaces] }
}

function modEntry(plugin: LoadedPlugin): string | undefined {
  const group = plugin.hookModules?.[0]
  const path = group?.paths[0]
  return group && path ? resolve(dirname(group.configPath), path) : undefined
}

function isInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), path)
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel)
}

export async function listMods() {
  const mods = (await allPlugins()).filter(p => (p.hookModules?.length ?? 0) > 0)
  return Promise.all(
    mods.map(async p => {
      const entry = modEntry(p)
      const source = entry ? await readPreview(entry) : ''
      return {
        id: p.name,
        plugin: getPluginStorageId(p),
        on: p.enabled !== false,
        description: p.manifest.description ?? '',
        file: entry ? relative(p.path, entry) : '',
        editable: !p.isBuiltin && !!entry && isInside(p.path, entry),
        ...scanModSource(source),
      }
    }),
  )
}

async function findMod(id: string): Promise<{ plugin: LoadedPlugin; entry: string }> {
  if (!NAME.test(id)) throw new ExtError('Invalid mod name')
  const plugin = (await allPlugins()).find(p => p.name === id && (p.hookModules?.length ?? 0) > 0)
  const entry = plugin && modEntry(plugin)
  if (!plugin || !entry) throw new ExtError('Mod not found', 404)
  return { plugin, entry }
}

export async function modSource(id: string): Promise<{ source: string }> {
  const { entry } = await findMod(id)
  return { source: await readPreview(entry) }
}

export async function saveModSource(id: string, source: string): Promise<void> {
  const { plugin, entry } = await findMod(id)
  if (plugin.isBuiltin || !isInside(plugin.path, entry)) throw new ExtError('This mod is read-only', 403)
  if (source.length > 512 * 1024) throw new ExtError('Source is too large', 413)
  if (!existsSync(entry) || !statSync(entry).isFile()) throw new ExtError('Mod file not found', 404)
  writeFileSync(entry, source)
}

export async function setModEnabled(id: string, on: boolean): Promise<{ message: string }> {
  const { plugin } = await findMod(id)
  return opResult(await setPluginEnabledOp(getPluginStorageId(plugin), on))
}

// ---- stats (as /stats) ----

export async function loadStats() {
  // The ChatGPT account's Codex activity, as the OpenAI tab of /stats; null when not signed in with ChatGPT.
  const [stats, codex] = await Promise.all([
    aggregateClaudeCodeStats(),
    fetchOpenAIActivity().catch(error => {
      logForDebugging(`stats: ChatGPT activity unavailable: ${errorMessage(error)}`, { level: 'warn' })
      return null
    }),
  ])
  const names = new Map<string, string>()
  const name = (id: string) => {
    if (!names.has(id)) names.set(id, renderModelName(id))
    return names.get(id)!
  }
  return {
    days: stats.dailyActivity.map(d => ({ date: d.date, sessions: d.sessionCount, messages: d.messageCount })),
    tokens: stats.dailyModelTokens.map(d => ({
      date: d.date,
      byModel: Object.fromEntries(
        Object.entries(d.tokensByModel).reduce<[string, number][]>((acc, [id, n]) => {
          const label = name(id)
          const found = acc.find(([k]) => k === label)
          if (found) found[1] += n
          else acc.push([label, n])
          return acc
        }, []),
      ),
    })),
    streaks: { current: stats.streaks.currentStreak, longest: stats.streaks.longestStreak },
    longestSessionMs: stats.longestSession?.duration ?? 0,
    hours: Array.from({ length: 24 }, (_, h) => stats.hourCounts?.[h] ?? 0),
    totalSessions: stats.totalSessions,
    codex: codex && {
      lifetimeTokens: codex.lifetime_tokens ?? null,
      peakDailyTokens: codex.peak_daily_tokens ?? null,
      currentStreakDays: codex.current_streak_days ?? null,
      longestStreakDays: codex.longest_streak_days ?? null,
      longestTurnSec: codex.longest_running_turn_sec ?? null,
      daily: (codex.daily_usage_buckets ?? []).map(b => ({ date: b.start_date, tokens: b.tokens })),
    },
  }
}

// ---- interactive /config ----

export function describeConfigScopes(
  contextCwd?: string,
  desktop = false,
): {
  profile: 'web' | 'desktop'
  hasProjectScope: boolean
  projectCwd: string | null
  scopePaths: { user: string; project: string | null; local: string | null }
} {
  const userFile = getSettingsFilePathForSource('userSettings')
  const hasProjectScope = Boolean(contextCwd)
  const resolvedProject = contextCwd ? resolve(contextCwd) : null
  return {
    profile: desktop ? 'desktop' : 'web',
    hasProjectScope,
    projectCwd: resolvedProject,
    scopePaths: {
      user: userFile ? tildify(userFile) : desktop ? '~/.claude/desktop/settings.json' : '~/.claude/web/settings.json',
      project: resolvedProject ? tildify(join(resolvedProject, '.claude', 'settings.json')) : null,
      local: resolvedProject ? tildify(join(resolvedProject, '.claude', 'settings.local.json')) : null,
    },
  }
}

export async function listConfig(contextCwd?: string, scope?: ConfigScope) {
  return listOfflineInteractiveConfig(contextCwd, scope)
}

export async function setConfig(
  key: string,
  value: ModConfigValue | undefined,
  contextCwd?: string,
  scope?: ConfigScope,
  unset?: boolean,
) {
  const result = await setOfflineInteractiveConfig(key, value, contextCwd, scope, unset)
  if ('error' in result) throw new ExtError(result.error, 400)
  return { value: result.value, rows: result.rows }
}

export async function batchSetConfig(
  entries: readonly ConfigBatchEntry[],
  contextCwd?: string,
  scope?: ConfigScope,
) {
  const result = await batchSetOfflineInteractiveConfig(entries, contextCwd, scope)
  if ('error' in result) throw new ExtError(result.error, 400)
  return { applied: result.applied, rows: result.rows }
}
