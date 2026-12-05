import { expect, spyOn, test } from 'bun:test'
import figures from 'figures'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Plugin registry, settings and cache paths are process-wide, so the cases run
// in a child whose HOME and config dir are owned by this test.
const childEnv = 'PLUGIN_MARKETPLACE_REF_TEST_CHILD'
if (!process.env[childEnv]) {
  test('marketplace list displays @ref for github and git sources', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-mkt-ref-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          ANTHROPIC_API_KEY:
            process.env.ANTHROPIC_API_KEY ?? 'sk-ant-test-placeholder',
          [childEnv]: '1',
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
      expect(stderr).toMatch(/(?:^|\n) 7 pass(?:\n|$)/)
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
  const { marketplaceListHandler } = await import('./plugins.js')

  const knownFile = join(config, 'plugins', 'known_marketplaces.json')
  const writeKnown = (
    entries: Record<
      string,
      { source: Record<string, unknown>; installLocation?: string }
    >,
  ) => {
    mkdirSync(join(config, 'plugins'), { recursive: true })
    const data = Object.fromEntries(
      Object.entries(entries).map(([name, entry]) => [
        name,
        {
          source: entry.source,
          installLocation:
            entry.installLocation ?? join(config, 'plugins', 'marketplaces', name),
          lastUpdated: '2026-01-01T00:00:00.000Z',
        },
      ]),
    )
    writeFileSync(knownFile, JSON.stringify(data))
  }

  const expectedListing = (rows: Array<[name: string, sourceLine: string]>) =>
    [
      'Configured marketplaces:\n',
      ...[
        ['anthropic-plugin-directory', 'Built in (Anthropic Directory)'] as const,
        ...rows,
      ].flatMap(([name, sourceLine]) => [
        `  ${figures.pointer} ${name}`,
        `    Source: ${sourceLine}`,
        '',
      ]),
      '',
    ].join('\n')

  async function run(options: { json?: boolean } = {}) {
    let out = ''
    let err = ''
    // The mocked exit throws, which marketplaceListHandler's catch reports again;
    // keep only output emitted before the first exit, as the real process would.
    let code: number | undefined
    const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      if (code === undefined) out += args.join(' ') + '\n'
    })
    const error = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (code === undefined) err += args.join(' ') + '\n'
    })
    const write = spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string,
    ) => {
      if (code === undefined) out += chunk
      return true
    }) as never)
    const exit = spyOn(process, 'exit').mockImplementation(((c?: number) => {
      code ??= c ?? 0
      throw new Error('exit')
    }) as never)
    try {
      await marketplaceListHandler(options).catch(e => {
        if ((e as Error).message !== 'exit') throw e
      })
    } finally {
      log.mockRestore()
      error.mockRestore()
      write.mockRestore()
      exit.mockRestore()
    }
    return { code: code ?? 0, out, err }
  }

  test('github source displays @ref for branch, slash branch, tag, commit SHA, and ignores path/sparsePaths', async () => {
    const sha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
    writeKnown({
      'gh-branch': {
        source: { source: 'github', repo: 'owner/repo', ref: 'main' },
      },
      'gh-slash': {
        source: { source: 'github', repo: 'owner/repo', ref: 'release/v1.0' },
      },
      'gh-tag': {
        source: { source: 'github', repo: 'owner/repo', ref: 'v1.2.3' },
      },
      'gh-sha': {
        source: { source: 'github', repo: 'owner/repo', ref: sha },
      },
      'gh-extra': {
        source: {
          source: 'github',
          repo: 'owner/monorepo',
          ref: 'stable',
          path: 'plugins/marketplace.json',
          sparsePaths: ['plugins/a', 'plugins/b'],
        },
      },
    })

    const res = await run()
    expect(res).toEqual({
      code: 0,
      err: '',
      out: expectedListing([
        ['gh-branch', 'GitHub (owner/repo@main)'],
        ['gh-slash', 'GitHub (owner/repo@release/v1.0)'],
        ['gh-tag', 'GitHub (owner/repo@v1.2.3)'],
        ['gh-sha', `GitHub (owner/repo@${sha})`],
        ['gh-extra', 'GitHub (owner/monorepo@stable)'],
      ]),
    })
  })

  test('github source without ref or with empty-string ref omits @', async () => {
    writeKnown({
      'gh-noref': {
        source: { source: 'github', repo: 'owner/repo' },
      },
      'gh-empty': {
        source: { source: 'github', repo: 'owner/repo', ref: '' },
      },
    })

    const res = await run()
    expect(res).toEqual({
      code: 0,
      err: '',
      out: expectedListing([
        ['gh-noref', 'GitHub (owner/repo)'],
        ['gh-empty', 'GitHub (owner/repo)'],
      ]),
    })
  })

  test('git source displays @ref for HTTPS, non-.git HTTPS, SCP, and ssh:// URLs with branch, slash branch, tag, and SHA', async () => {
    const sha = 'deadbeef1234567890abcdef1234567890abcdef'
    writeKnown({
      'git-https-branch': {
        source: {
          source: 'git',
          url: 'https://example.com/org/repo.git',
          ref: 'main',
        },
      },
      'git-https-slash': {
        source: {
          source: 'git',
          url: 'https://example.com/org/repo.git',
          ref: 'release/v1.0',
        },
      },
      'git-https-tag': {
        source: {
          source: 'git',
          url: 'https://example.com/org/repo.git',
          ref: 'v1.2.3',
        },
      },
      'git-https-sha': {
        source: {
          source: 'git',
          url: 'https://example.com/org/repo.git',
          ref: sha,
        },
      },
      'git-no-dotgit': {
        source: {
          source: 'git',
          url: 'https://dev.azure.com/org/proj/_git/repo',
          ref: 'release/2.0',
        },
      },
      'git-scp': {
        source: {
          source: 'git',
          url: 'git@github.com:org/repo.git',
          ref: 'v2.0.0',
        },
      },
      'git-ssh': {
        source: {
          source: 'git',
          url: 'ssh://git@example.com/org/repo.git',
          ref: 'main',
        },
      },
    })

    const res = await run()
    expect(res).toEqual({
      code: 0,
      err: '',
      out: expectedListing([
        ['git-https-branch', 'Git (https://example.com/org/repo.git@main)'],
        ['git-https-slash', 'Git (https://example.com/org/repo.git@release/v1.0)'],
        ['git-https-tag', 'Git (https://example.com/org/repo.git@v1.2.3)'],
        ['git-https-sha', `Git (https://example.com/org/repo.git@${sha})`],
        ['git-no-dotgit', 'Git (https://dev.azure.com/org/proj/_git/repo@release/2.0)'],
        ['git-scp', 'Git (git@github.com:org/repo.git@v2.0.0)'],
        ['git-ssh', 'Git (ssh://git@example.com/org/repo.git@main)'],
      ]),
    })
  })

  test('git source without ref or with empty-string ref omits @', async () => {
    writeKnown({
      'git-https-noref': {
        source: { source: 'git', url: 'https://example.com/org/repo.git' },
      },
      'git-scp-noref': {
        source: { source: 'git', url: 'git@github.com:org/repo.git' },
      },
      'git-empty': {
        source: {
          source: 'git',
          url: 'https://example.com/org/repo.git',
          ref: '',
        },
      },
    })

    const res = await run()
    expect(res).toEqual({
      code: 0,
      err: '',
      out: expectedListing([
        ['git-https-noref', 'Git (https://example.com/org/repo.git)'],
        ['git-scp-noref', 'Git (git@github.com:org/repo.git)'],
        ['git-empty', 'Git (https://example.com/org/repo.git)'],
      ]),
    })
  })

  test('non-ref sources (url, directory, file) remain unaffected alongside ref-bearing entries', async () => {
    writeKnown({
      'mkt-url': {
        source: { source: 'url', url: 'https://example.com/marketplace.json' },
      },
      'mkt-dir': {
        source: { source: 'directory', path: '/tmp/local-mkt' },
      },
      'mkt-file': {
        source: { source: 'file', path: '/tmp/local-mkt/marketplace.json' },
      },
      'mkt-gh': {
        source: { source: 'github', repo: 'acme/plugins', ref: 'v1.0.0' },
      },
    })

    const res = await run()
    expect(res).toEqual({
      code: 0,
      err: '',
      out: expectedListing([
        ['mkt-url', 'URL (https://example.com/marketplace.json)'],
        ['mkt-dir', 'Folder (/tmp/local-mkt)'],
        ['mkt-file', 'File (/tmp/local-mkt/marketplace.json)'],
        ['mkt-gh', 'GitHub (acme/plugins@v1.0.0)'],
      ]),
    })
  })

  test('--json output preserves raw repo and url fields without appending @ref', async () => {
    writeKnown({
      'z-gh': {
        source: { source: 'github', repo: 'owner/repo', ref: 'main' },
        installLocation: '/tmp/loc/z-gh',
      },
      'a-git': {
        source: {
          source: 'git',
          url: 'https://example.com/org/repo.git',
          ref: 'v1.2.3',
        },
        installLocation: '/tmp/loc/a-git',
      },
      'm-url': {
        source: { source: 'url', url: 'https://example.com/marketplace.json' },
        installLocation: '/tmp/loc/m-url',
      },
      'b-dir': {
        source: { source: 'directory', path: '/tmp/dir' },
        installLocation: '/tmp/loc/b-dir',
      },
      'c-file': {
        source: { source: 'file', path: '/tmp/file.json' },
        installLocation: '/tmp/loc/c-file',
      },
    })

    const res = await run({ json: true })
    expect(res.code).toBe(0)
    expect(res.err).toBe('')
    expect(JSON.parse(res.out)).toEqual([
      {
        name: 'a-git',
        source: 'git',
        url: 'https://example.com/org/repo.git',
        installLocation: '/tmp/loc/a-git',
      },
      {
        name: 'b-dir',
        source: 'directory',
        path: '/tmp/dir',
        installLocation: '/tmp/loc/b-dir',
      },
      {
        name: 'c-file',
        source: 'file',
        path: '/tmp/file.json',
        installLocation: '/tmp/loc/c-file',
      },
      {
        name: 'm-url',
        source: 'url',
        url: 'https://example.com/marketplace.json',
        installLocation: '/tmp/loc/m-url',
      },
      {
        name: 'z-gh',
        source: 'github',
        repo: 'owner/repo',
        installLocation: '/tmp/loc/z-gh',
      },
    ])
  })

  test('mixed github and git entries with and without ref render cleanly in insertion order', async () => {
    writeKnown({
      'gh-with': {
        source: { source: 'github', repo: 'owner/a', ref: 'dev' },
      },
      'gh-without': {
        source: { source: 'github', repo: 'owner/b' },
      },
      'git-with': {
        source: {
          source: 'git',
          url: 'https://example.com/org/c.git',
          ref: 'v3',
        },
      },
      'git-without': {
        source: { source: 'git', url: 'https://example.com/org/d.git' },
      },
    })

    const res = await run()
    expect(res).toEqual({
      code: 0,
      err: '',
      out: expectedListing([
        ['gh-with', 'GitHub (owner/a@dev)'],
        ['gh-without', 'GitHub (owner/b)'],
        ['git-with', 'Git (https://example.com/org/c.git@v3)'],
        ['git-without', 'Git (https://example.com/org/d.git)'],
      ]),
    })
  })
}
