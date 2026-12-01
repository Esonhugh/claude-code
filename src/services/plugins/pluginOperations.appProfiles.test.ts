import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// `claude web` and the desktop app keep their own user settings.json. An
// uninstall or marketplace remove from any of them must clear the plugin in
// all of them, or the CLI's next headless run reinstalls it (#1654). The
// paths are process-wide, so the cases run in a child that owns HOME and the
// config dir.
if (!process.env.PLUGIN_OPS_APP_PROFILES_TEST_CHILD) {
  test('uninstall and marketplace remove clear the plugin in every app profile', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-profiles-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          CLAUDE_CODE_SETTINGS_PROFILE: 'web',
          PLUGIN_OPS_APP_PROFILES_TEST_CHILD: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      console.log(stdout, stderr)
      expect(stderr).toMatch(/(?:^|\n) 6 pass(?:\n|$)/)
      expect(code).toBe(0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 60000)
} else {
  const root = process.env.HOME!
  const config = process.env.CLAUDE_CONFIG_DIR!
  ;(globalThis as any).MACRO = { VERSION: 'test' }
  const project = join(root, 'project')
  mkdirSync(project, { recursive: true })
  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(project)
  state.setCwdState(project)
  const mm = await import('../../utils/plugins/marketplaceManager.js')
  const ops = await import('./pluginOperations.js')
  const installed = await import('../../utils/plugins/installedPluginsManager.js')
  const { clearAllCaches } = await import('../../utils/plugins/cacheUtils.js')
  const { removeFromOtherAppUserSettings } = await import('../../utils/settings/settings.js')
  const settingsCache = await import('../../utils/settings/settingsCache.js')

  const market = join(root, 'mkt')
  mkdirSync(join(market, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(market, '.claude-plugin/marketplace.json'),
    JSON.stringify({
      name: 'mkt',
      owner: { name: 'x' },
      plugins: ['p', 'q'].map(name => ({ name, source: `./${name}` })),
    }),
  )
  for (const name of ['p', 'q']) {
    mkdirSync(join(market, name, '.claude-plugin'), { recursive: true })
    writeFileSync(join(market, name, '.claude-plugin/plugin.json'), JSON.stringify({ name, version: '1.0.0' }))
  }

  const shared = join(config, 'settings.json')
  const web = join(config, 'web/settings.json')
  const desktop = join(config, 'desktop/settings.json')
  const declared = {
    enabledPlugins: { 'p@mkt': true, 'q@mkt': true },
    extraKnownMarketplaces: { mkt: { source: { source: 'directory', path: market } } },
  }
  mkdirSync(join(config, 'desktop'), { recursive: true })
  writeFileSync(shared, JSON.stringify(declared))
  writeFileSync(desktop, JSON.stringify({ ...declared, theme: 'dark' }))
  const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))

  await mm.addMarketplaceSource({ source: 'directory', path: market })
  expect((await ops.installPluginOp('p@mkt', 'user')).success).toBe(true)
  expect((await ops.installPluginOp('q@mkt', 'user')).success).toBe(true)

  const records = (id: string) => {
    installed.clearInstalledPluginsCache()
    return installed.loadInstalledPluginsFromDisk().plugins[id] ?? []
  }
  /** A CLI `-p` startup in its own process: the settings sync, then #1654's re-materialisation. */
  const headlessCliRun = async () => {
    const env: Record<string, string | undefined> = { ...process.env }
    delete env.CLAUDE_CODE_SETTINGS_PROFILE
    delete env.PLUGIN_OPS_APP_PROFILES_TEST_CHILD
    const cli = Bun.spawn(
      [
        process.execPath,
        '-e',
        `globalThis.MACRO = { VERSION: 'test' }
         const state = await import(${JSON.stringify(join(import.meta.dir, '../../bootstrap/state.js'))})
         state.setOriginalCwd(${JSON.stringify(project)})
         state.setCwdState(${JSON.stringify(project)})
         const installed = await import(${JSON.stringify(join(import.meta.dir, '../../utils/plugins/installedPluginsManager.js'))})
         const headless = await import(${JSON.stringify(join(import.meta.dir, '../../utils/plugins/headlessPluginInstall.js'))})
         await installed.initializeVersionedPlugins()
         await headless.installPluginsForHeadless()`,
      ],
      { cwd: project, env, stdout: 'pipe', stderr: 'pipe' },
    )
    const [code, stderr] = await Promise.all([cli.exited, new Response(cli.stderr).text()])
    expect(stderr).toBe('')
    expect(code).toBe(0)
    settingsCache.resetSettingsCache()
    clearAllCaches()
  }

  test('uninstall from web clears the id in the CLI and desktop settings too', async () => {
    expect(read(web).enabledPlugins['p@mkt']).toBe(true)
    expect((await ops.uninstallPluginOp('p@mkt', 'user')).success).toBe(true)
    for (const path of [shared, web, desktop]) {
      expect(read(path).enabledPlugins).toEqual({ 'q@mkt': true })
    }
    expect(read(desktop).theme).toBe('dark')
  })

  test('clearing again changes nothing', () => {
    const before = [shared, desktop].map(path => [readFileSync(path, 'utf8'), statSync(path).mtimeMs])
    expect(removeFromOtherAppUserSettings({ enabledPlugins: key => key === 'p@mkt' })).toEqual([])
    expect([shared, desktop].map(path => [readFileSync(path, 'utf8'), statSync(path).mtimeMs])).toEqual(before)
  })

  test('a profile file that is not JSON is left as it is', () => {
    const good = readFileSync(desktop, 'utf8')
    writeFileSync(desktop, '{"enabledPlugins": {"q@mkt": tru')
    try {
      expect(removeFromOtherAppUserSettings({ enabledPlugins: key => key === 'q@mkt' })).toEqual([shared])
      expect(readFileSync(desktop, 'utf8')).toBe('{"enabledPlugins": {"q@mkt": tru')
    } finally {
      writeFileSync(desktop, good)
      writeFileSync(shared, JSON.stringify({ ...read(shared), enabledPlugins: { 'q@mkt': true } }))
      settingsCache.resetSettingsCache()
    }
  })

  // Each headless CLI run is a cold child process: ~2.5s on CI runners.
  const CLI_RUN_TIMEOUT_MS = 30000

  test('the next headless CLI run does not reinstall the uninstalled plugin', async () => {
    await headlessCliRun()
    expect(records('p@mkt')).toEqual([])
    expect(records('q@mkt').map(r => r.scope)).toEqual(['user'])
    // Control: a key left in the CLI's settings is what brings it back.
    writeFileSync(shared, JSON.stringify({ ...read(shared), enabledPlugins: { 'p@mkt': true, 'q@mkt': true } }))
    await headlessCliRun()
    expect(records('p@mkt').map(r => r.scope)).toEqual(['user'])
    expect((await ops.uninstallPluginOp('p@mkt', 'user')).success).toBe(true)
    expect(read(shared).enabledPlugins).toEqual({ 'q@mkt': true })
  }, CLI_RUN_TIMEOUT_MS)

  test('a project uninstall also clears the id from user settings everywhere', async () => {
    expect((await ops.installPluginOp('p@mkt', 'project')).success).toBe(true)
    for (const path of [shared, desktop]) {
      writeFileSync(path, JSON.stringify({ ...read(path), enabledPlugins: { ...read(path).enabledPlugins, 'p@mkt': true } }))
    }
    settingsCache.resetSettingsCache()
    expect((await ops.uninstallPluginOp('p@mkt', 'project')).success).toBe(true)
    for (const path of [shared, web, desktop]) expect(read(path).enabledPlugins['p@mkt']).toBeUndefined()
    await headlessCliRun()
    expect(records('p@mkt')).toEqual([])
  }, CLI_RUN_TIMEOUT_MS)

  test('marketplace remove clears it everywhere and the CLI does not add it back', async () => {
    expect(await mm.removeMarketplaceSource('mkt')).toEqual({ removedPluginIds: ['q@mkt'] })
    for (const path of [shared, web, desktop]) {
      expect(read(path).extraKnownMarketplaces?.mkt).toBeUndefined()
      expect(read(path).enabledPlugins?.['q@mkt']).toBeUndefined()
    }
    await headlessCliRun()
    expect(Object.keys(await mm.loadKnownMarketplacesConfig())).not.toContain('mkt')
    expect(records('q@mkt')).toEqual([])
  }, CLI_RUN_TIMEOUT_MS)
}
