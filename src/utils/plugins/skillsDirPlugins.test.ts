import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { getOriginalCwd, setOriginalCwd } from '../../bootstrap/state.js'
import * as config from '../config.js'
import { createPluginFromPath, mergePluginSources } from './pluginLoader.js'
import { countUntrustedProjectSkillsDirPlugins, loadSkillsDirPlugins, skillsDirScopeOf } from './skillsDirPlugins.js'

let trusted = false
mock.module('../config.js', () => ({ ...config, checkHasTrustDialogAccepted: () => trusted }))

let directory: string
let cwd: string
const configDir = process.env.CLAUDE_CONFIG_DIR
beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'skills-dir-')))
  cwd = getOriginalCwd()
  process.env.CLAUDE_CONFIG_DIR = join(directory, 'config')
  setOriginalCwd(join(directory, 'project'))
  trusted = false
})
afterEach(async () => {
  if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = configDir
  setOriginalCwd(cwd)
  await rm(directory, { recursive: true, force: true })
})

async function folder(root: string, dir: string, manifest?: object): Promise<void> {
  await mkdir(join(root, dir, '.claude-plugin'), { recursive: true })
  await writeFile(join(root, dir, 'SKILL.md'), `---\nname: ${dir}\ndescription: x\n---\n`)
  if (manifest) await writeFile(join(root, dir, '.claude-plugin/plugin.json'), JSON.stringify(manifest))
}

test('a ~/.claude/skills folder with a manifest loads as <name>@skills-dir; a plain skill folder does not', async () => {
  const user = join(directory, 'config/skills')
  await folder(user, 'demo', { name: 'demo', version: '0.1.0' })
  await folder(user, 'off', { name: 'off' })
  await folder(user, 'plain')
  const { plugins, errors } = await loadSkillsDirPlugins(createPluginFromPath, { 'off@skills-dir': false })
  expect(errors).toEqual([])
  expect(plugins.map(p => [p.source, p.enabled, skillsDirScopeOf(p)])).toEqual([
    ['demo@skills-dir', true, 'user'],
    ['off@skills-dir', false, 'user'],
  ])
})

test('./.claude/skills plugins load only once the workspace is trusted', async () => {
  await folder(join(directory, 'project/.claude/skills'), 'proj', { name: 'proj' })
  expect((await loadSkillsDirPlugins(createPluginFromPath, {})).plugins).toEqual([])
  expect(await countUntrustedProjectSkillsDirPlugins()).toBe(1)
  trusted = true
  const { plugins } = await loadSkillsDirPlugins(createPluginFromPath, {})
  expect(plugins.map(p => [p.source, skillsDirScopeOf(p)])).toEqual([['proj@skills-dir', 'project']])
  expect(await countUntrustedProjectSkillsDirPlugins()).toBe(0)
})

test('an installed or session-only plugin keeps its name over a skills-directory copy', async () => {
  const user = join(directory, 'config/skills')
  await folder(user, 'a', { name: 'a' })
  await folder(user, 'b', { name: 'b' })
  await folder(user, 'c', { name: 'c' })
  const [a, b, c] = (await loadSkillsDirPlugins(createPluginFromPath, {})).plugins
  const { plugins, errors } = mergePluginSources({
    session: [{ ...a!, source: 'a@inline' }],
    marketplace: [{ ...b!, source: 'b@market' }],
    skillsDir: [a!, b!, c!],
    builtin: [],
  })
  expect(plugins.map(p => p.source)).toEqual(['a@inline', 'b@market', 'c@skills-dir'])
  expect(errors.map(e => (e as { error: string }).error)).toEqual([
    `Not loaded \u2014 the name "a" is already taken by a session-only plugin (--plugin-dir / --plugin-url), which takes precedence. Give the plugin at ${a!.path} a different "name" (in plugin.json or SKILL.md frontmatter) to load this copy.`,
    `Not loaded \u2014 the name "b" is already taken by an installed plugin (b@market), which takes precedence. Give the plugin at ${b!.path} a different "name" (in plugin.json or SKILL.md frontmatter) to load this copy.`,
  ])
})
