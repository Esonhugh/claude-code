import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'path'
import { getOriginalCwd } from '../../bootstrap/state.js'
import type { LoadedPlugin, PluginError } from '../../types/plugin.js'
import { getClaudeConfigHomeDir } from '../envUtils.js'
import { errorMessage } from '../errors.js'
import { pathExists } from '../file.js'
import { getBlockedMarketplaces, getStrictKnownMarketplaces } from './marketplaceHelpers.js'

export const SKILLS_DIR_MARKETPLACE = 'skills-dir'
export type SkillsDirScope = 'user' | 'project'

const scopes = new WeakMap<LoadedPlugin, SkillsDirScope>()
export const skillsDirScopeOf = (plugin: LoadedPlugin): SkillsDirScope => scopes.get(plugin) ?? 'user'
export const isSkillsDirPlugin = (plugin: LoadedPlugin) => plugin.source.endsWith(`@${SKILLS_DIR_MARKETPLACE}`)

/** Folders under a skills directory that carry a plugin manifest; plain skills stay skills. */
async function pluginFolders(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const folders: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue
    const dir = join(root, entry.name)
    if (await pathExists(join(dir, '.claude-plugin', 'plugin.json'))) folders.push(dir)
  }
  return folders.sort()
}

/** `{"source":"skills-dir"}` in blockedMarketplaces turns the scan off; any strictKnownMarketplaces must list it. */
export function isSkillsDirAllowedByPolicy(): boolean {
  if (getBlockedMarketplaces()?.some(s => s.source === SKILLS_DIR_MARKETPLACE)) return false
  const strict = getStrictKnownMarketplaces()
  return strict === null || strict.some(s => s.source === SKILLS_DIR_MARKETPLACE)
}

export function skillsDirBlockedMessage(): string {
  const home = homedir()
  const root = resolve(getClaudeConfigHomeDir(), 'skills')
  const shown = root.startsWith(`${home}/`) ? `~${root.slice(home.length)}` : root
  return `Plugins from ${shown}/ are blocked by your organization's managed settings (strictKnownMarketplaces or blockedMarketplaces). Ask your administrator to add {"source":"skills-dir"} to strictKnownMarketplaces, or remove it from blockedMarketplaces.`
}

function roots(): Array<{ root: string; scope: SkillsDirScope }> {
  const user = resolve(getClaudeConfigHomeDir(), 'skills')
  const project = resolve(getOriginalCwd(), '.claude', 'skills')
  return project === user ? [{ root: user, scope: 'user' }] : [{ root: user, scope: 'user' }, { root: project, scope: 'project' }]
}

/** Project folders not loaded because the workspace is not trusted. */
export async function countUntrustedProjectSkillsDirPlugins(): Promise<number> {
  const { checkHasTrustDialogAccepted } = await import('../config.js')
  if (checkHasTrustDialogAccepted() || !isSkillsDirAllowedByPolicy()) return 0
  const project = roots().find(r => r.scope === 'project')
  return project ? (await pluginFolders(project.root)).length : 0
}

export const untrustedProjectSkillsDirNote = (count: number) =>
  `${count} project-scope ${count === 1 ? 'directory' : 'directories'} under ./.claude/skills/ that may load as ${count === 1 ? 'a plugin' : 'plugins'} ${count === 1 ? 'was' : 'were'} skipped because this workspace was not trusted when plugins were scanned. After accepting the trust dialog, run /reload-plugins (or relaunch) to load what qualifies.`

/**
 * Plugins auto-loaded as `<name>@skills-dir` from ~/.claude/skills/<name>/ and, once the
 * workspace is trusted, ./.claude/skills/<name>/.
 */
export async function loadSkillsDirPlugins(
  createPluginFromPath: (
    path: string,
    source: string,
    enabled: boolean,
    fallbackName: string,
    strict: boolean,
    contractOnly: boolean,
  ) => Promise<{ plugin: LoadedPlugin; errors: PluginError[] }>,
  enabledPlugins: Record<string, unknown> | undefined,
  contractOnly = false,
): Promise<{ plugins: LoadedPlugin[]; errors: PluginError[] }> {
  const { checkHasTrustDialogAccepted } = await import('../config.js')
  const byName = new Map<string, LoadedPlugin>()
  const errors: PluginError[] = []
  if (!isSkillsDirAllowedByPolicy()) return { plugins: [], errors }
  for (const { root, scope } of roots()) {
    if (scope === 'project' && !checkHasTrustDialogAccepted()) continue
    for (const dir of await pluginFolders(root)) {
      const dirName = dir.slice(root.length + 1)
      try {
        const { plugin, errors: pluginErrors } = await createPluginFromPath(
          dir,
          `${dirName}@${SKILLS_DIR_MARKETPLACE}`,
          true,
          dirName,
          true,
          contractOnly,
        )
        errors.push(...pluginErrors)
        if (!plugin.name || /[@:/\\\s\p{Cc}\p{Cf}]/u.test(plugin.name)) {
          errors.push({
            type: 'manifest-validation-error',
            source: `${dirName}@${SKILLS_DIR_MARKETPLACE}`,
            manifestPath: join(dir, '.claude-plugin', 'plugin.json'),
            validationErrors: [
              `name: "${plugin.name}" is not a valid plugin name (must be non-empty and must not contain "@", ":", whitespace, path separators, or invisible/control characters)`,
            ],
          })
          continue
        }
        // The folder's own SKILL.md is already a user or project skill; the plugin adds skills/.
        const rootSkill = await pathExists(join(dir, 'SKILL.md'))
        plugin.skillsPaths = plugin.skillsPaths?.filter(path => !rootSkill || resolve(dir, path) !== dir)
        if (!plugin.skillsPaths?.length) delete plugin.skillsPaths
        if (!plugin.skillsPath && (await pathExists(join(dir, 'skills')))) plugin.skillsPath = join(dir, 'skills')
        plugin.source = `${plugin.name}@${SKILLS_DIR_MARKETPLACE}`
        plugin.repository = plugin.source
        const explicit = enabledPlugins?.[plugin.source]
        plugin.enabled = explicit === undefined ? plugin.manifest.defaultEnabled !== false : explicit !== false
        scopes.set(plugin, scope)
        byName.set(plugin.name, plugin)
      } catch (error) {
        errors.push({
          type: 'generic-error',
          source: `${dirName}@${SKILLS_DIR_MARKETPLACE}`,
          error: `Failed to load skill folder as plugin: ${errorMessage(error)}`,
        })
      }
    }
  }
  return { plugins: [...byName.values()], errors }
}
