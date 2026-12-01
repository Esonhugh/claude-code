import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const childFlag = 'CLAUDE_CODE_HEADLESS_INSTALL_TEST_CHILD'

if (process.env[childFlag] === undefined) {
  // Settings, marketplaces and the loader are cached per process, so each
  // case runs in its own child with a fresh config dir.
  const run = async (enabledPlugins: Record<string, boolean>) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'headless-install-')))
    try {
      const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value))
      const market = join(root, 'mkt')
      for (const dir of ['.claude-plugin', 'alpha/.claude-plugin', 'beta/.claude-plugin'])
        mkdirSync(join(market, dir), { recursive: true })
      mkdirSync(join(root, 'config'), { recursive: true })
      mkdirSync(join(root, 'project'), { recursive: true })
      write(join(market, '.claude-plugin', 'marketplace.json'), {
        name: 'lcm',
        owner: { name: 'lab' },
        plugins: [
          { name: 'alpha', source: './alpha', version: '1.0.0' },
          { name: 'beta', source: './beta', version: '1.0.0', dependencies: ['alpha'] },
        ],
      })
      write(join(market, 'alpha', '.claude-plugin', 'plugin.json'), { name: 'alpha', version: '1.0.0' })
      write(join(market, 'beta', '.claude-plugin', 'plugin.json'), { name: 'beta', version: '1.0.0', dependencies: ['alpha'] })
      write(join(root, 'config', 'settings.json'), {
        extraKnownMarketplaces: { lcm: { source: { source: 'directory', path: market } } },
        enabledPlugins,
      })
      const child = Bun.spawn([process.execPath, 'test', '--no-env-file', import.meta.path], {
        cwd: join(root, 'project'),
        env: { PATH: process.env.PATH, [childFlag]: '1', HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'config'),
          TMPDIR: root, DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
        stdout: 'pipe', stderr: 'pipe',
      })
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
      if (code !== 0) throw new Error(`${stdout}\n${stderr}`)
      const installed = join(root, 'config', 'plugins', 'installed_plugins.json')
      return existsSync(installed)
        ? Object.keys((JSON.parse(readFileSync(installed, 'utf8')) as { plugins: Record<string, unknown> }).plugins).sort()
        : []
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // Official 2.1.332: `claude -p` installs the enabled plugins of a settings
  // marketplace on its first run, not only on the next one.
  test('headless install records the enabled plugins of a newly added settings marketplace', async () => {
    expect(await run({ 'alpha@lcm': true, 'beta@lcm': true })).toEqual(['alpha@lcm', 'beta@lcm'])
  }, 120_000)

  test('headless install does not add a dependency that is not enabled', async () => {
    expect(await run({ 'beta@lcm': true })).toEqual(['beta@lcm'])
  }, 120_000)
} else {
  ;(globalThis as typeof globalThis & { MACRO: MacroGlobals }).MACRO = { VERSION: 'test' } as MacroGlobals
  const { setCwdState, setOriginalCwd } = await import('../../bootstrap/state.js')
  const { enableConfigs } = await import('../config.js')
  const { installPluginsForHeadless } = await import('./headlessPluginInstall.js')

  setOriginalCwd(process.cwd())
  setCwdState(process.cwd())
  enableConfigs()

  test('installPluginsForHeadless reports a change', async () => {
    expect(await installPluginsForHeadless()).toBe(true)
  })
}
