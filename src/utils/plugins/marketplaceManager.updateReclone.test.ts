import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Marketplace state lives under process-wide HOME/config paths, so the cases
// run in a child whose HOME, config dir and git config are owned by this test.
if (!process.env.MARKETPLACE_RECLONE_TEST_CHILD) {
  test('git marketplace update re-clones and replaces the clone like official 2.1.332', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'mkt-reclone-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          MARKETPLACE_RECLONE_TEST_CHILD: '1',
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
      expect(stderr).toMatch(/(?:^|\n) 8 pass(?:\n|$)/)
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
  const mm = await import('./marketplaceManager.js')

  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.email=a@b',
        '-c',
        'user.name=n',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd, stdio: 'pipe' },
    ).toString()
  const repo = join(root, 'repo')
  const commit = (note: string) => {
    writeFileSync(join(repo, 'NOTE'), note)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', note)
  }
  mkdirSync(join(repo, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(repo, '.claude-plugin/marketplace.json'),
    JSON.stringify({ name: 'gm', owner: { name: 'x' }, plugins: [] }),
  )
  git(repo, 'init', '-q', '-b', 'main')
  commit('one')
  const url = `file://${repo}`
  await mm.addMarketplaceSource({ source: 'git', url })
  const clone = join(mm.getMarketplacesCacheDir(), 'gm')
  const manifest = join(clone, '.claude-plugin/marketplace.json')
  const marker = join(clone, '.git', 'reclone-marker')

  const refresh = async () => {
    const progress: string[] = []
    await mm.refreshMarketplace('gm', message => progress.push(message), {
      disableCredentialHelper: true,
    })
    return progress
  }
  const commits = () =>
    git(clone, 'rev-list', '--count', 'HEAD').trim()
  const cloned = [
    'Refreshing marketplace cache (timeout: 120s)…',
    `Cloning repository (timeout: 120s): ${url}`,
    'Replacing the existing marketplace clone…',
    'Clone complete, validating marketplace…',
  ]

  test('an up-to-date clone is kept as is', async () => {
    writeFileSync(marker, '')
    expect(await refresh()).toEqual([
      'Refreshing marketplace cache (timeout: 120s)…',
    ])
    expect(existsSync(marker)).toBe(true)
  })

  test('an upstream commit replaces the clone with a fresh one', async () => {
    commit('two')
    expect(await refresh()).toEqual(cloned)
    expect(existsSync(marker)).toBe(false)
    expect(readFileSync(join(clone, 'NOTE'), 'utf-8')).toBe('two')
    expect(commits()).toBe('1')
    expect(readdirSync(mm.getMarketplacesCacheDir())).toEqual(['gm'])
  })

  test('a force-push is picked up by the fresh clone', async () => {
    git(repo, 'reset', '-q', '--hard', 'HEAD~1')
    commit('rewritten')
    expect(await refresh()).toEqual(cloned)
    expect(readFileSync(join(clone, 'NOTE'), 'utf-8')).toBe('rewritten')
  })

  test('a clone without .git is replaced', async () => {
    rmSync(join(clone, '.git'), { recursive: true, force: true })
    expect(await refresh()).toEqual(cloned)
    expect(existsSync(join(clone, '.git'))).toBe(true)
  })

  test('an unreachable remote keeps the existing clone', async () => {
    commit('three')
    renameSync(repo, `${repo}.offline`)
    try {
      await expect(refresh()).rejects.toThrow(
        'Failed to clone marketplace repository',
      )
    } finally {
      renameSync(`${repo}.offline`, repo)
    }
    expect(readFileSync(join(clone, 'NOTE'), 'utf-8')).toBe('rewritten')
    expect(existsSync(manifest)).toBe(true)
    expect(readdirSync(mm.getMarketplacesCacheDir())).toEqual(['gm'])
  })

  test('an invalid marketplace.json names the problem and the remove command', async () => {
    await refresh()
    writeFileSync(manifest, 'junk')
    const error = await refresh().then(
      () => undefined,
      (e: Error) => e,
    )
    expect(error?.message).toBe(
      `Failed to refresh marketplace 'gm': The marketplace.json file is no longer present in this repository.\n\n` +
        `This marketplace may have been deprecated or moved to a new location.\n` +
        `Source: ${url}\n\n` +
        `You can remove this marketplace with: claude plugin marketplace remove gm\n\n` +
        `Details: the repository does have a marketplace.json, but it isn't a valid marketplace file: Invalid JSON in ${manifest}: JSON Parse error: Unexpected identifier "junk"`,
    )
    // Official does not repair a clone that already matches the remote.
    expect(readFileSync(manifest, 'utf-8')).toBe('junk')
  })

  test('an installLocation inside another marketplace is refused, not replaced', async () => {
    writeFileSync(manifest, JSON.stringify({ name: 'gm', owner: { name: 'x' }, plugins: [] }))
    const other = join(root, 'other')
    mkdirSync(join(other, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(other, '.claude-plugin/marketplace.json'),
      JSON.stringify({ name: 'om', owner: { name: 'x' }, plugins: [] }),
    )
    git(other, 'init', '-q', '-b', 'main')
    git(other, 'add', '-A')
    git(other, 'commit', '-qm', 'om')
    await mm.addMarketplaceSource({ source: 'git', url: `file://${other}` })
    const known = join(process.env.CLAUDE_CONFIG_DIR!, 'plugins/known_marketplaces.json')
    const config = JSON.parse(readFileSync(known, 'utf-8'))
    config.om.installLocation = clone
    writeFileSync(known, JSON.stringify(config))
    await expect(mm.refreshMarketplace('om')).rejects.toThrow(
      `Marketplace 'om' has a corrupted installLocation (${clone}) — it belongs to the registered marketplace 'gm'. ` +
        'Run `claude plugin marketplace remove om` and re-add it.',
    )
    expect(JSON.parse(readFileSync(manifest, 'utf-8')).name).toBe('gm')
  })

  test('a missing clone probes as stale and a remote failure as unreachable', async () => {
    expect(
      await mm.probeMarketplaceCheckout(join(root, 'nowhere'), url),
    ).toBe('stale')
    expect(
      await mm.probeMarketplaceCheckout(clone, `file://${root}/missing.git`),
    ).toBe('unreachable')
  })
}
