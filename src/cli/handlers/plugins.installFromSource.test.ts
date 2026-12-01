import { expect, spyOn, test } from 'bun:test'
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
if (!process.env.PLUGIN_INSTALL_FROM_SOURCE_TEST_CHILD) {
  test('plugin install --marketplace adds then installs as official 2.1.332', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-from-source-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          PLUGIN_INSTALL_FROM_SOURCE_TEST_CHILD: '1',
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
  }, 60000)
} else {
  const root = process.env.HOME!
  const config = process.env.CLAUDE_CONFIG_DIR!
  ;(globalThis as any).MACRO = { VERSION: 'test' }
  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(root)
  state.setCwdState(root)
  const { pluginInstallFromSourceHandler } = await import('./plugins.js')

  function marketplace(dir: string, name: string, plugins: string[]): string {
    const path = join(root, dir)
    for (const plugin of plugins) {
      mkdirSync(join(path, plugin, '.claude-plugin'), { recursive: true })
      writeFileSync(
        join(path, plugin, '.claude-plugin/plugin.json'),
        JSON.stringify({ name: plugin, version: '1.0.0' }),
      )
    }
    mkdirSync(join(path, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(path, '.claude-plugin/marketplace.json'),
      JSON.stringify({
        name,
        owner: { name: 'x' },
        plugins: plugins.map(plugin => ({ name: plugin, source: `./${plugin}` })),
      }),
    )
    return path
  }
  const mkt = marketplace('mkt', 'demo-mkt', ['hello'])
  marketplace('mkt2', 'demo-mkt', ['hello'])
  marketplace('bang', 'my!mkt', ['hello'])

  async function run(plugins: string[], source: string | undefined, scope?: string) {
    let out = ''
    let err = ''
    // The mocked exit throws, which an install's own catch reports again; keep
    // only what came before the first exit, as the real process would.
    let code: number | undefined
    const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => { if (code === undefined) out += args.join(' ') + '\n' })
    const error = spyOn(console, 'error').mockImplementation((...args: unknown[]) => { if (code === undefined) err += args.join(' ') + '\n' })
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { if (code === undefined) out += chunk; return true }) as never)
    const exit = spyOn(process, 'exit').mockImplementation(((c: number) => { code ??= c; throw new Error('exit') }) as never)
    try {
      await pluginInstallFromSourceHandler(plugins, source, { scope }).catch(e => { if ((e as Error).message !== 'exit') throw e })
    } finally {
      log.mockRestore()
      error.mockRestore()
      write.mockRestore()
      exit.mockRestore()
    }
    return { code: code ?? 0, out, err }
  }
  const read = (file: string) => JSON.parse(readFileSync(join(config, file), 'utf-8'))

  test('usage, bare name and scope are checked before anything is added', async () => {
    expect(await run(['a', 'b'], './mkt', 'bogus')).toEqual({ code: 1, out: '', err: '\u2718 --marketplace needs exactly one plugin name. Usage: claude plugin install <plugin> --marketplace <source>\n' })
    expect((await run(['he!lo'], './mkt', 'bogus')).err).toStartWith("\u2718 --marketplace needs the plugin's bare name.")
    expect(await run(['hello'], './mkt', 'bogus')).toEqual({ code: 1, out: '', err: 'Unknown scope "bogus". Use one of: user, project, local.\n' })
    expect((await run(['hello'], 'zz')).err).toBe('\u2718 Failed to add marketplace: Invalid marketplace source format. Try: owner/repo, https://..., or ./path (a marketplace already added is named after the plugin instead: <plugin>@<marketplace>)\n')
  })

  test('a new source is added in user settings, then the plugin installed', async () => {
    const result = await run(['hello'], './mkt', 'project')
    expect(result.code).toBe(0)
    expect(result.out).toBe('Adding marketplace\u2026\n\u2714 Successfully added marketplace: demo-mkt (declared in user settings)\nInstalling plugin "hello@demo-mkt"...\u2714 Successfully installed plugin: hello@demo-mkt (scope: project)\n')
    expect(read('plugins/known_marketplaces.json')['demo-mkt'].source).toEqual({ source: 'directory', path: mkt })
    expect(read('settings.json').extraKnownMarketplaces).toEqual({ 'demo-mkt': { source: { source: 'directory', path: mkt } } })
  })

  test('a source already added is not added again', async () => {
    const result = await run(['hello'], `${mkt}/`, 'project')
    expect(result.out).toStartWith("Marketplace 'demo-mkt' is already added\nInstalling plugin \"hello@demo-mkt\"...")
  })

  test('another source under the same name is refused, not re-pointed', async () => {
    const result = await run(['hello'], './mkt2')
    expect(result.code).toBe(1)
    expect(result.out).toBe('Adding marketplace\u2026\n')
    expect(result.err).toBe(`\u2718 Failed to add marketplace: Marketplace "demo-mkt" is already added from a different source (dir:${mkt}). To use this source instead, remove that marketplace first with /plugin marketplace remove demo-mkt.\n`)
    expect(read('plugins/known_marketplaces.json')['demo-mkt'].source.path).toBe(mkt)
  })

  test('a marketplace name that cannot be part of a plugin id is refused', async () => {
    const result = await run(['hello'], './bang')
    expect(result.code).toBe(1)
    expect(result.err).toStartWith('\u2718 Failed to add marketplace: Cannot add marketplace "my!mkt": Claude Code cannot install plugins from a marketplace with this name.')
    expect(read('plugins/known_marketplaces.json')['my!mkt']).toBeUndefined()
  })

  test('a failed install keeps the marketplace it added', async () => {
    rmSync(join(config, 'plugins/known_marketplaces.json'))
    writeFileSync(join(config, 'settings.json'), '{}')
    const { resetSettingsCache } = await import('../../utils/settings/settingsCache.js')
    resetSettingsCache()
    const result = await run(['nothere'], './mkt')
    expect(result.code).toBe(1)
    expect(result.err).toContain('Plugin "nothere" not found in marketplace "demo-mkt"')
    expect(read('plugins/known_marketplaces.json')['demo-mkt']).toBeDefined()
    expect(read('settings.json').extraKnownMarketplaces['demo-mkt']).toBeDefined()
  })
}
