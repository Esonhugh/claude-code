import { expect, spyOn, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Plugin registry, settings and cache paths are process-wide, so the cases run
// in a child whose HOME and config dir are owned by this test.
if (!process.env.PLUGIN_LIST_CORRUPT_TEST_CHILD) {
  test('plugin list and uninstall report unreadable plugin state as official 2.1.332', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-list-corrupt-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          PLUGIN_LIST_CORRUPT_TEST_CHILD: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      if (code !== 0) console.log(stdout, stderr)
      expect(stderr).toMatch(/(?:^|\n) 6 pass(?:\n|$)/)
      expect(code).toBe(0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 120000)
} else {
  const root = process.env.HOME!
  ;(globalThis as any).MACRO = { VERSION: 'test' }
  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(root)
  state.setCwdState(root)
  const mm = await import('../../utils/plugins/marketplaceManager.js')
  const ops = await import('../../services/plugins/pluginOperations.js')
  const installed = await import('../../utils/plugins/installedPluginsManager.js')
  const { clearPluginCache } = await import('../../utils/plugins/pluginLoader.js')
  const { resetSettingsCache } = await import('../../utils/settings/settingsCache.js')
  const { pluginErrorDetail, pluginListHandler } = await import('./plugins.js')

  const config = process.env.CLAUDE_CONFIG_DIR!
  const knownFile = join(config, 'plugins', 'known_marketplaces.json')
  const userSettings = join(config, 'settings.json')
  const writeJson = (path: string, content: unknown) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, JSON.stringify(content))
  }
  const marketplace = (dir: string, name: string) => {
    writeJson(join(dir, 'alpha', '.claude-plugin', 'plugin.json'), { name: 'alpha', version: '1.0.0' })
    writeJson(join(dir, '.claude-plugin', 'marketplace.json'), {
      name, owner: { name: 'x' }, plugins: [{ name: 'alpha', source: './alpha' }],
    })
  }
  const setEnabled = (id: string, value: boolean) => {
    const settings = JSON.parse(readFileSync(userSettings, 'utf-8'))
    settings.enabledPlugins[id] = value
    writeFileSync(userSettings, JSON.stringify(settings))
  }
  const reset = () => {
    clearPluginCache()
    installed.clearInstalledPluginsCache()
    resetSettingsCache()
  }

  async function run(handler: () => Promise<unknown>): Promise<string> {
    let out = ''
    const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => { out += args.join(' ') + '\n' })
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { out += chunk; return true }) as never)
    const exit = spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit') }) as never)
    try {
      await handler().catch(error => { if ((error as Error).message !== 'exit') throw error })
    } finally {
      log.mockRestore()
      write.mockRestore()
      exit.mockRestore()
    }
    return out
  }
  const list = async () => { reset(); return run(() => pluginListHandler({})) }
  const listJson = async () => {
    reset()
    return (JSON.parse(await run(() => pluginListHandler({ json: true }))) as Record<string, unknown>[])
      .map(({ id, enabled, readFromFolder, errors, errorDetails }) => ({ id, enabled, readFromFolder, errors, errorDetails }))
  }
  const entry = (id: string, status: string, ...rest: string[]) =>
    [`  \u276f ${id}`, '    Version: 1.0.0', ...rest.filter(line => line.startsWith('    Read from')), '    Scope: user', `    Status: ${status}`, ...rest.filter(line => !line.startsWith('    Read from')), '']

  // A folder marketplace read in place and a git marketplace read from its clone.
  const folder = join(root, 'lcm')
  marketplace(folder, 'lcm')
  const repo = join(root, 'gm-repo')
  marketplace(repo, 'gm')
  execFileSync('sh', ['-c', 'git init -q && git add -A && git -c user.email=a@b -c user.name=n commit -qm init'], { cwd: repo })
  await mm.addMarketplaceSource({ source: 'directory', path: folder })
  await mm.addMarketplaceSource({ source: 'git', url: `file://${repo}` })
  expect((await ops.installPluginOp('alpha@lcm', 'user')).success).toBe(true)
  expect((await ops.installPluginOp('alpha@gm', 'user')).success).toBe(true)
  const known = readFileSync(knownFile, 'utf-8')
  const gmClone = (JSON.parse(known) as Record<string, { installLocation: string }>).gm!.installLocation

  // As official 2.1.332 (/tmp/r1651 h-off-c1): no fallback to the folder's settings declaration.
  test('an unreadable known_marketplaces.json fails every enabled marketplace plugin, and fixing it recovers', async () => {
    writeFileSync(knownFile, '{broken')
    expect(await list()).toBe([
      'Installed plugins:', '',
      ...entry('alpha@gm', '\u2718 failed to load', '    Error: Marketplace gm not found'),
      ...entry('alpha@lcm', '\u2718 failed to load', '    Error: Marketplace lcm not found'),
      '',
    ].join('\n'))
    expect(await listJson()).toEqual([
      { id: 'alpha@gm', enabled: true, readFromFolder: undefined, errors: ['Marketplace gm not found'], errorDetails: [{ type: 'marketplace-not-found', marketplace: 'gm' }] },
      { id: 'alpha@lcm', enabled: true, readFromFolder: undefined, errors: ['Marketplace lcm not found'], errorDetails: [{ type: 'marketplace-not-found', marketplace: 'lcm' }] },
    ])

    writeFileSync(knownFile, known)
    expect(await listJson()).toEqual([
      { id: 'alpha@gm', enabled: true, readFromFolder: undefined, errors: undefined, errorDetails: undefined },
      { id: 'alpha@lcm', enabled: true, readFromFolder: join(folder, 'alpha'), errors: undefined, errorDetails: undefined },
    ])
  })

  // As official 2.1.332 (/tmp/r1651 s-bad, v-noloc, v-srcstr): no plugin is read
  // in place while an entry is invalid; that marketplace still loads from its
  // installLocation, and is not found only without one.
  test('an invalid registration entry stops reading in place and fails only without an installLocation', async () => {
    const entries = JSON.parse(known)
    entries.gm.source = { source: 'bogus' }
    writeFileSync(knownFile, JSON.stringify(entries))
    expect(await listJson()).toEqual([
      { id: 'alpha@gm', enabled: true, readFromFolder: undefined, errors: undefined, errorDetails: undefined },
      { id: 'alpha@lcm', enabled: true, readFromFolder: undefined, errors: undefined, errorDetails: undefined },
    ])
    delete entries.gm.installLocation
    writeFileSync(knownFile, JSON.stringify(entries))
    expect(await listJson()).toEqual([
      { id: 'alpha@gm', enabled: true, readFromFolder: undefined, errors: ['Marketplace gm not found'], errorDetails: [{ type: 'marketplace-not-found', marketplace: 'gm' }] },
      { id: 'alpha@lcm', enabled: true, readFromFolder: undefined, errors: undefined, errorDetails: undefined },
    ])
    writeFileSync(knownFile, known)
  })

  // As official 2.1.332 (h-off-git): the registration reads but its clone is gone.
  test('a missing git marketplace clone is a cache miss until the marketplace is updated', async () => {
    rmSync(gmClone, { recursive: true, force: true })
    expect(await list()).toBe([
      'Installed plugins:', '',
      ...entry('alpha@gm', '\u2718 failed to load', '    Error: Marketplace gm failed to load: cache-miss'),
      ...entry('alpha@lcm', '\u2714 enabled', `    Read from: ${join(folder, 'alpha')}`),
      '',
    ].join('\n'))
    expect((await listJson())[0]!.errorDetails).toEqual([{ type: 'marketplace-load-failed', marketplace: 'gm' }])

    await mm.refreshMarketplace('gm')
    expect((await listJson())[0]!.errors).toBeUndefined()
  })

  // As official 2.1.332 (h-off-kmdis, h-off-gitdis).
  test('a disabled plugin whose marketplace cannot be read is listed as disabled without errors', async () => {
    setEnabled('alpha@lcm', false)
    writeFileSync(knownFile, '{broken')
    expect(await list()).toBe([
      'Installed plugins:', '',
      ...entry('alpha@gm', '\u2718 failed to load', '    Error: Marketplace gm not found'),
      ...entry('alpha@lcm', '\u2718 disabled'),
      '',
    ].join('\n'))
    writeFileSync(knownFile, known)
    setEnabled('alpha@lcm', true)
  })

  // As official 2.1.332 (`plugin list --json` on hook, manifest, catalog and dependency failures).
  test('errorDetails carry the type and the plugin, marketplace, file or dependency, not the message', () => {
    expect(pluginErrorDetail({ type: 'plugin-not-found', source: 'alpha@lcm', pluginId: 'alpha', marketplace: 'lcm' })).toEqual({ type: 'plugin-not-found', plugin: 'alpha', marketplace: 'lcm' })
    expect(pluginErrorDetail({ type: 'marketplace-load-failed', source: 'alpha@lcm', marketplace: 'lcm', reason: 'cache-miss' })).toEqual({ type: 'marketplace-load-failed', marketplace: 'lcm' })
    expect(pluginErrorDetail({ type: 'hook-load-failed', source: 'alpha@lcm', plugin: 'alpha', hookPath: '/m/hooks.json', reason: 'x' })).toEqual({ type: 'hook-load-failed', plugin: 'alpha', path: '/m/hooks.json' })
    expect(pluginErrorDetail({ type: 'manifest-parse-error', source: 'alpha@lcm', plugin: 'alpha', manifestPath: '/m/plugin.json', parseError: 'x' })).toEqual({ type: 'manifest-parse-error', plugin: 'alpha', path: '/m/plugin.json' })
    expect(Object.keys(pluginErrorDetail({ type: 'dependency-unsatisfied', source: 'alpha@lcm', plugin: 'alpha', dependency: 'ghost@lcm', reason: 'not-enabled' } as never))).toEqual(['type', 'plugin', 'dependency'])
  })

  // As official 2.1.332: with both files unreadable nothing is installed, so uninstall does not suggest another scope.
  test('uninstall with unreadable registrations and installs reports the plugin not installed', async () => {
    writeFileSync(knownFile, '{broken')
    writeFileSync(installed.getInstalledPluginsFilePath(), '{broken')
    reset()
    expect((await ops.uninstallPluginOp('alpha@lcm', 'user')).message).toBe('Plugin "alpha@lcm" not found in installed plugins')
  })
}
