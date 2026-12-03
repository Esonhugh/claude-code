import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Marketplace state lives under process-wide HOME/config paths, so the cases
// run in a child whose HOME and config dir are owned by this test.
if (!process.env.MARKETPLACE_REPOINT_TEST_CHILD) {
  test('marketplace add reports a re-pointed marketplace like official 2.1.332', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'mkt-repoint-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          MARKETPLACE_REPOINT_TEST_CHILD: '1',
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
  ;(globalThis as any).MACRO = { VERSION: 'test' }
  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(root)
  state.setCwdState(root)
  const mm = await import('./marketplaceManager.js')
  const { marketplaceRepointNotice } = await import('./marketplaceHelpers.js')

  const marketplaceDir = (dir: string) => {
    mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(dir, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({ name: 'lcm', owner: { name: 't' }, plugins: [] }),
    )
    return dir
  }
  const first = marketplaceDir(join(root, 'mkt'))
  const second = marketplaceDir(join(root, 'mkt2'))
  const url = 'http://127.0.0.1:18648/marketplace.json'
  const repointed = (previous: string, current: string) =>
    `Marketplace 'lcm' was already added from ${previous} and now points at ${current}.`
  const stillInstalled = 'Plugins already installed from it now update from the new source.'

  test('a new name and an unchanged source report no previous source', async () => {
    const added = await mm.addMarketplaceSource({ source: 'directory', path: first })
    expect(added.name).toBe('lcm')
    expect(added.replacedSource).toBeUndefined()
    const again = await mm.addMarketplaceSource({ source: 'directory', path: first })
    expect(again.alreadyMaterialized).toBe(true)
    expect(again.replacedSource).toBeUndefined()
  })

  test('a known name from another source reports the source it replaced', async () => {
    const added = await mm.addMarketplaceSource({ source: 'directory', path: second })
    expect(added.alreadyMaterialized).toBe(false)
    expect(added.replacedSource).toEqual({ source: 'directory', path: first })
    expect((await mm.loadKnownMarketplacesConfig()).lcm?.source).toEqual({
      source: 'directory',
      path: second,
    })
  })

  test('no previous source, no notice', () => {
    expect(
      marketplaceRepointNotice({
        name: 'lcm',
        replacedSource: undefined,
        resolvedSource: { source: 'directory', path: second },
        settingSource: 'userSettings',
      }),
    ).toEqual([])
  })

  test('a local previous source is undone by adding it again', () => {
    expect(
      marketplaceRepointNotice({
        name: 'lcm',
        replacedSource: { source: 'directory', path: first },
        resolvedSource: { source: 'url', url },
        settingSource: 'userSettings',
      }),
    ).toEqual([
      repointed(`dir:${first}`, url),
      `${stillInstalled} To undo, add the previous source again.`,
    ])
  })

  test('a remote previous source is first removed from the settings file just written', () => {
    expect(
      marketplaceRepointNotice({
        name: 'lcm',
        replacedSource: { source: 'url', url },
        resolvedSource: { source: 'directory', path: first },
        settingSource: 'projectSettings',
      }),
    ).toEqual([
      repointed(url, `dir:${first}`),
      `${stillInstalled} To undo, remove 'lcm' from extraKnownMarketplaces in .claude/settings.json, then add the previous source again.`,
    ])
    expect(
      marketplaceRepointNotice({
        name: 'lcm',
        replacedSource: { source: 'github', repo: 'acme/mkt' },
        resolvedSource: { source: 'directory', path: first },
        settingSource: 'localSettings',
      })[1],
    ).toBe(
      `${stillInstalled} To undo, remove 'lcm' from extraKnownMarketplaces in .claude/settings.local.json, then add the previous source again.`,
    )
  })

  test('other previous sources get no undo hint, and identical display text is not repeated', () => {
    expect(
      marketplaceRepointNotice({
        name: 'lcm',
        replacedSource: { source: 'npm', package: 'mkt' },
        resolvedSource: { source: 'directory', path: first },
        settingSource: 'userSettings',
      }),
    ).toEqual([repointed('npm:mkt', `dir:${first}`), stillInstalled])
    expect(
      marketplaceRepointNotice({
        name: 'lcm',
        replacedSource: { source: 'github', repo: 'acme/mkt', sparsePaths: ['a'] },
        resolvedSource: { source: 'github', repo: 'acme/mkt' },
        settingSource: 'userSettings',
      })[0],
    ).toBe(
      "Marketplace 'lcm' was already added from a different source and now points at the new one.",
    )
  })
}
