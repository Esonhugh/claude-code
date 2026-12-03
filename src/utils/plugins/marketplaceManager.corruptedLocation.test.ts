import { expect, test } from 'bun:test'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// known_marketplaces.json lives under the process-wide config dir, so the
// cases run in a child whose HOME and config dir belong to this test.
if (!process.env.MARKETPLACE_CORRUPTED_TEST_CHILD) {
  test('a corrupted installLocation names the remove command like official 2.1.332', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'mkt-corrupt-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          MARKETPLACE_CORRUPTED_TEST_CHILD: '1',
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
      expect(stderr).toMatch(/(?:^|\n) 2 pass(?:\n|$)/)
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
  const mm = await import('./marketplaceManager.js')
  const outside = join(root, 'project')

  const register = (name: string) => {
    const plugins = join(process.env.CLAUDE_CONFIG_DIR!, 'plugins')
    mkdirSync(plugins, { recursive: true })
    writeFileSync(
      join(plugins, 'known_marketplaces.json'),
      JSON.stringify({
        [name]: {
          source: { source: 'git', url: 'https://example.invalid/m.git' },
          installLocation: outside,
          lastUpdated: new Date(0).toISOString(),
        },
      }),
    )
  }
  const prefix = (name: string) =>
    `Failed to refresh marketplace '${name}': Marketplace '${name}' has a corrupted installLocation ` +
    `(${outside}) — expected a path inside ${mm.getMarketplacesCacheDir()}. ` +
    `This can happen after cross-platform path writes or manual edits to known_marketplaces.json. `

  test('a pasteable name gets the unquoted command in backticks', async () => {
    register('lcm')
    await expect(mm.refreshMarketplace('lcm')).rejects.toThrow(
      prefix('lcm') + 'Run `claude plugin marketplace remove lcm` and re-add it.',
    )
  })

  test('a name that is not safe to paste is not turned into a command', async () => {
    register('a b')
    await expect(mm.refreshMarketplace('a b')).rejects.toThrow(
      prefix('a b') + 'Remove the entry and re-add it.',
    )
  })
}
