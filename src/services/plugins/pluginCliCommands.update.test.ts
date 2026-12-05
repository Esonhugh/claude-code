import { expect, mock, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Plugin registry, settings and cache paths are process-wide, so the cases run
// in a child whose HOME and config dir are owned by this test.
if (!process.env.PLUGIN_CLI_UPDATE_TEST_CHILD) {
  test('plugin update of a plugin read from its folder', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-cli-update-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          PLUGIN_CLI_UPDATE_TEST_CHILD: '1',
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
      expect(stderr).toMatch(/(?:^|\n) 1 pass(?:\n|$)/)
      expect(code).toBe(0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 60000)
} else {
  const root = process.env.HOME!
  ;(globalThis as any).MACRO = { VERSION: 'test' }
  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(root)
  state.setCwdState(root)
  const shutdown = await import('../../utils/gracefulShutdown.js')
  mock.module('../../utils/gracefulShutdown.js', () => ({
    ...shutdown,
    gracefulShutdown: async () => {},
  }))
  const mm = await import('../../utils/plugins/marketplaceManager.js')
  const ops = await import('./pluginOperations.js')
  const { updatePluginCli } = await import('./pluginCliCommands.js')
  const loader = await import('../../utils/plugins/pluginLoader.js')

  const market = join(root, 'mk')
  const folder = join(market, 'plugins', 'alpha')
  const writePlugin = (version: string, entryVersion = version) => {
    mkdirSync(join(folder, '.claude-plugin'), { recursive: true })
    writeFileSync(join(folder, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'alpha', version }))
    mkdirSync(join(market, '.claude-plugin'), { recursive: true })
    writeFileSync(join(market, '.claude-plugin/marketplace.json'), JSON.stringify({
      name: 'mk',
      owner: { name: 'x' },
      plugins: [{ name: 'alpha', source: './plugins/alpha', version: entryVersion }],
    }))
  }
  const update = async () => {
    loader.clearPluginCache()
    let out = ''
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      out += chunk
      return true
    }) as typeof process.stdout.write)
    try {
      await updatePluginCli('alpha@mk', undefined)
    } finally {
      write.mockRestore()
    }
    return out
  }

  test('only an update with nothing to fetch says the plugin is read from its folder', async () => {
    writePlugin('1.0.0')
    await mm.addMarketplaceSource({ source: 'directory', path: market })
    expect((await ops.installPluginOp('alpha@mk', 'user')).success).toBe(true)

    const readFromFolder = `alpha is read from its folder, ${folder}: nothing to update. Edits there take effect at the next session start or /reload-plugins.\n`
    const upToDate = await update()
    expect(upToDate).toStartWith(`Checking for updates for plugin "alpha@mk"…\n${readFromFolder}✔ `)
    expect(upToDate).toContain('already at the latest version')

    // A newer entry version over an unchanged plugin.json is still up to date.
    writePlugin('1.0.0', '1.2.0')
    await mm.refreshMarketplace('mk')
    expect(await update()).toContain(readFromFolder)

    writePlugin('1.3.0')
    await mm.refreshMarketplace('mk')
    const updated = await update()
    expect(updated).toContain('1.3.0')
    expect(updated).not.toContain('is read from its folder')
  })
}
