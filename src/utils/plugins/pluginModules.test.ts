import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PluginHooksSchema } from './schemas.js'
import {
  checkEnabledPlugins,
  getPluginEditableScopes,
} from './pluginStartupCheck.js'
import {
  getAllowedSettingSources,
  getFlagSettingsInline,
  setAllowedSettingSources,
  setFlagSettingsInline,
} from '../../bootstrap/state.js'
import { resetSettingsCache } from '../settings/settingsCache.js'

const childFlag = 'CLAUDE_CODE_INLINE_PLUGIN_TEST_CHILD'

if (!process.env[childFlag]) {
  test('inline plugin settings and commands agree across reloads', async () => {
    const root = mkdtempSync(join(tmpdir(), 'inline-plugin-toggle-'))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          CLAUDE_CONFIG_DIR: join(root, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_AUTOUPDATER: '1',
          [childFlag]: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      if (code !== 0) throw new Error(`${stdout}\n${stderr}`)
      expect(code).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)
} else {
  ;(globalThis as typeof globalThis & { MACRO: MacroGlobals }).MACRO = {
    VERSION: 'test',
  }
  test('persists inline disable/enable without treating inline as a marketplace', async () => {
    const root = process.env.HOME!
    const plugin = join(root, 'plugin')
    mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
    mkdirSync(join(plugin, 'hooks'))
    writeFileSync(join(plugin, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'toggle-fixture' }))
    writeFileSync(join(plugin, 'hooks/hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    writeFileSync(join(plugin, 'hooks/register.ts'), 'export function register() {}')
    const { setOriginalCwd, setInlinePlugins } = await import('../../bootstrap/state.js')
    const { loadAllPluginsCacheOnly, clearPluginCache } = await import('./pluginLoader.js')
    const { getSettingsForSource, updateSettingsForSource } = await import('../settings/settings.js')
    const { disablePluginOp, enablePluginOp } = await import('../../services/plugins/pluginOperations.js')
    setOriginalCwd(root)
    setInlinePlugins([plugin])
    const id = 'toggle-fixture@inline'
    const load = async () => {
      clearPluginCache()
      const result = await loadAllPluginsCacheOnly()
      expect(result.errors).toEqual([])
      return result
    }
    expect((await load()).enabled.map(p => p.source)).toEqual([id])
    expect(updateSettingsForSource('userSettings', { enabledPlugins: { [id]: false } }).error).toBeNull()
    expect((await load()).disabled.map(p => p.source)).toEqual([id])
    expect((await enablePluginOp(id)).success).toBe(true)
    expect((await load()).enabled.map(p => p.source)).toEqual([id])
    // --plugin-dir enables by default even before an editable settings entry exists.
    expect(updateSettingsForSource('userSettings', { enabledPlugins: { [id]: undefined } }).error).toBeNull()
    expect((await load()).enabled.map(p => p.source)).toEqual([id])
    expect((await disablePluginOp('toggle-fixture')).success).toBe(true)
    expect(getSettingsForSource('userSettings')?.enabledPlugins?.[id]).toBe(false)
    expect((await load()).disabled.map(p => p.source)).toEqual([id])
    expect((await disablePluginOp(id)).message).toContain('already disabled')
    expect((await enablePluginOp('toggle-fixture')).success).toBe(true)
    expect((await load()).enabled.map(p => p.source)).toEqual([id])
    expect((await disablePluginOp(id, 'local')).success).toBe(true)
    expect(getSettingsForSource('localSettings')?.enabledPlugins?.[id]).toBe(false)
    expect((await load()).disabled.map(p => p.source)).toEqual([id])
    expect((await enablePluginOp(id)).scope).toBe('local')
    expect((await load()).enabled.map(p => p.source)).toEqual([id])
    setInlinePlugins([])
    expect((await load()).enabled).toEqual([])
    expect((await load()).disabled).toEqual([])
  })
}

describe('enabled plugin settings', () => {
  test('treats version constraint arrays as enabled', async () => {
    const allowedSources = getAllowedSettingSources()
    const flagSettings = getFlagSettingsInline()
    try {
      setAllowedSettingSources(['flagSettings'])
      setFlagSettingsInline({
        enabledPlugins: { 'pinned@marketplace': ['^1.0.0'] },
      })
      resetSettingsCache()
      expect(await checkEnabledPlugins()).toContain('pinned@marketplace')
      expect(getPluginEditableScopes().get('pinned@marketplace')).toBe('flag')
    } finally {
      // Later test files in the same process read user settings again.
      setAllowedSettingSources(allowedSources)
      setFlagSettingsInline(flagSettings)
      resetSettingsCache()
    }
  })
})

describe('plugin module declarations', () => {
  test('retains modules-only declarations', () => {
    expect(PluginHooksSchema().parse({ modules: ['./register.ts'] })).toEqual({ modules: ['./register.ts'] })
  })
  test('keeps classic hooks and module declarations together', () => {
    const input = { hooks: {}, modules: ['./register.ts'] }
    expect(PluginHooksSchema().parse(input)).toEqual(input)
    expect(PluginHooksSchema().parse({ hooks: {} })).toEqual({ hooks: {} })
  })
  test.each(['register.ts', 'nested/register.ts'])('accepts a relative filename without a dot prefix: %s', path => {
    expect(PluginHooksSchema().parse({ modules: [path] })).toEqual({ modules: [path] })
  })
  test.each(['/outside.ts', 'node:fs'])('retains a path string for directory-aware module validation: %s', path => {
    // Official 2.1.292 declares string paths; module loading checks their resolved directory.
    expect(PluginHooksSchema().parse({ modules: [path] })).toEqual({ modules: [path] })
  })
  test('rejects an empty declaration and more than one module', () => {
    expect(PluginHooksSchema().safeParse({}).success).toBe(false)
    expect(PluginHooksSchema().safeParse({ modules: ['./first.ts', './second.ts'] }).success).toBe(false)
  })
  test('rejects modules: [] unless hooks is also declared', () => {
    // Official 2.1.329 keeps the loaded version rather than reading an empty list as "unload".
    const empty = PluginHooksSchema().safeParse({ modules: [] })
    expect(empty.success).toBe(false)
    expect(empty.error?.issues[0]?.message).toBe(
      'hooks.json must have `hooks` (the hook matchers) or `modules` (hooks modules), or both',
    )
    expect(PluginHooksSchema().safeParse({ hooks: {}, modules: [] }).success).toBe(true)
  })
  test('refuses a surface key and drops $schema like official 2.1.329', () => {
    const surface = PluginHooksSchema().safeParse({ hooks: {}, surface: 'board' })
    expect(surface.error?.issues.map(issue => [issue.path.join('.'), issue.message])).toEqual([
      ['surface', 'hooks.json `surface` is gone: name the module in the Client element, `Client({ module: "./board.tsx", key })`, a path relative to the file that builds it'],
    ])
    expect(PluginHooksSchema().parse({ $schema: 'https://x.example/s.json', hooks: {} })).toEqual({ $schema: 'https://x.example/s.json', hooks: {} })
    expect(PluginHooksSchema().parse({ $schema: 1, hooks: {} })).toEqual({ hooks: {} })
  })
})
