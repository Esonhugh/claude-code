import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import figures from 'figures'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

// Plugin registry, settings, and cache paths are process-wide, so all cases run
// in an isolated child process owning HOME, config, managed settings, and git config.
const CHILD_ENV = 'MARKETPLACE_PASSWORDED_GIT_TEST_CHILD'

if (!process.env[CHILD_ENV]) {
  test('filters passworded ssh:// and scp git marketplace sources across config loading, CLI list, settings, plugin loading, and cache readers', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'mkt-pw-git-')))
    const projectDir = join(home, 'project')
    const binDir = join(home, 'bin')
    const remotesDir = join(home, 'remotes')
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(binDir, { recursive: true })
    mkdirSync(remotesDir, { recursive: true })

    // Guarantee zero external SSH/GitHub network egress.
    writeFileSync(join(binDir, 'ssh'), '#!/bin/sh\nexit 255\n')
    chmodSync(join(binDir, 'ssh'), 0o755)
    const gitConfigPath = join(home, '.gitconfig')
    writeFileSync(
      gitConfigPath,
      [
        `[url "file://${remotesDir}/"]`,
        '\tinsteadOf = https://github.com/',
        '\tinsteadOf = git@github.com:',
        '\tinsteadOf = ssh://user:SUPERSECRET_DIRECT_SSH@example.com/',
        '\tinsteadOf = user:SUPERSECRET_DIRECT_SCP@example.com:',
        '',
      ].join('\n'),
    )

    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: projectDir,
        env: {
          PATH: `${binDir}:${process.env.PATH ?? ''}`,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          ANTHROPIC_API_KEY:
            process.env.ANTHROPIC_API_KEY ?? 'sk-ant-test-placeholder',
          GIT_SSH_COMMAND: 'false',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: gitConfigPath,
          [CHILD_ENV]: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      if (code !== 0) {
        console.log(stdout, stderr)
      }
      expect(stderr).toMatch(/(?:^|\n) 20 pass(?:\n|$)/)
      expect(code).toBe(0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 120000)
} else {
  const root = process.env.HOME!
  const configDir = process.env.CLAUDE_CONFIG_DIR!
  const projectDir = join(root, 'project')
  const managedDir = join(root, 'managed')
  const remotesDir = join(root, 'remotes')
  ;(globalThis as Record<string, unknown>).MACRO = { VERSION: 'test' }

  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(projectDir)
  state.setCwdState(projectDir)

  const { marketplaceAddHandler, marketplaceListHandler } = await import(
    '../../cli/handlers/plugins.js'
  )
  const { ConfigParseError } = await import('../errors.js')
  const { resetTrustDialogAcceptedCacheForTesting } = await import(
    '../config.js'
  )
  const { getManagedFilePath, getManagedSettingsDropInDir } = await import(
    '../settings/managedPath.js'
  )
  const { clearMdmSettingsCache } = await import('../settings/mdm/settings.js')
  const { getSettingsForSource } = await import('../settings/settings.js')
  const { resetSettingsCache } = await import('../settings/settingsCache.js')
  const { clearAllCaches } = await import('./cacheUtils.js')
  const { isPasswordedSshOrScpGitSource, isPasswordedSshOrScpGitUrl } =
    await import('./marketplaceHelpers.js')
  const mm = await import('./marketplaceManager.js')
  const { reconcileMarketplaces } = await import('./reconciler.js')

  const previousManagedPath = getManagedFilePath.cache.get(undefined)
  const knownFile = join(configDir, 'plugins', 'known_marketplaces.json')
  const userSettingsFile = join(configDir, 'settings.json')
  const managedSettingsFile = join(managedDir, 'managed-settings.json')

  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'user.name=Test',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd, stdio: 'pipe' },
    )

  const makeLocalMarketplace = (
    dir: string,
    name: string,
    pluginName: string,
  ) => {
    mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(dir, '.claude-plugin', 'marketplace.json'),
      JSON.stringify(
        {
          name,
          owner: { name: 'Test Owner' },
          plugins: [{ name: pluginName, source: `./${pluginName}` }],
        },
        null,
        2,
      ),
    )
    mkdirSync(join(dir, pluginName), { recursive: true })
  }

  const dirValid = join(root, 'valid-dir')
  const dirSecond = join(root, 'second-dir')
  const dirHidden = join(root, 'hidden-dir')
  const dirReplacement = join(root, 'replacement-pw-ssh')
  const dirCorpMkt = join(root, 'corp-mkt-dir')
  makeLocalMarketplace(dirValid, 'valid-dir', 'demo')
  makeLocalMarketplace(dirSecond, 'second-dir', 'second-plugin')
  makeLocalMarketplace(dirHidden, 'pw-ssh', 'secret')
  makeLocalMarketplace(dirReplacement, 'pw-ssh', 'clean-plugin')
  makeLocalMarketplace(dirCorpMkt, 'corp-mkt', 'corp-plugin')

  // Local git repository backing github.com/evil/corp for M1 composition test.
  const evilCorpRepo = join(remotesDir, 'evil', 'corp.git')
  mkdirSync(evilCorpRepo, { recursive: true })
  makeLocalMarketplace(evilCorpRepo, 'corp', 'evil-plugin')
  git(evilCorpRepo, 'init', '-q', '-b', 'main')
  git(evilCorpRepo, 'add', '.')
  git(evilCorpRepo, 'commit', '-q', '-m', 'init')

  // Local git repository backing pw-direct/repo.git via .gitconfig insteadOf rewrite.
  const pwDirectRepo = join(remotesDir, 'pw-direct', 'repo.git')
  mkdirSync(pwDirectRepo, { recursive: true })
  makeLocalMarketplace(pwDirectRepo, 'pw-direct', 'direct-plugin')
  git(pwDirectRepo, 'init', '-q', '-b', 'main')
  git(pwDirectRepo, 'add', '.')
  git(pwDirectRepo, 'commit', '-q', '-m', 'init')

  const writeKnown = (
    entries: Record<
      string,
      { source: Record<string, unknown>; installLocation?: string }
    >,
  ) => {
    mkdirSync(join(configDir, 'plugins'), { recursive: true })
    const data = Object.fromEntries(
      Object.entries(entries).map(([name, entry]) => [
        name,
        {
          source: entry.source,
          installLocation:
            entry.installLocation ??
            join(configDir, 'plugins', 'marketplaces', name),
          lastUpdated: '2026-01-01T00:00:00.000Z',
        },
      ]),
    )
    writeFileSync(knownFile, JSON.stringify(data, null, 2))
  }

  const writeUserSettings = (settings: Record<string, unknown>) => {
    mkdirSync(configDir, { recursive: true })
    writeFileSync(userSettingsFile, JSON.stringify(settings, null, 2))
    resetSettingsCache()
  }

  const writeManagedSettings = (settings: Record<string, unknown>) => {
    mkdirSync(managedDir, { recursive: true })
    writeFileSync(managedSettingsFile, JSON.stringify(settings, null, 2))
    clearMdmSettingsCache()
    resetSettingsCache()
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

  const EXIT_SENTINEL = Symbol('cli-exit')

  async function runCli(fn: () => Promise<void>) {
    let out = ''
    let err = ''
    let code: number | undefined

    const stdoutIsTTYDescriptor = Object.getOwnPropertyDescriptor(
      process.stdout,
      'isTTY',
    )
    const stderrIsTTYDescriptor = Object.getOwnPropertyDescriptor(
      process.stderr,
      'isTTY',
    )
    Object.defineProperty(process.stdout, 'isTTY', {
      value: false,
      configurable: true,
    })
    Object.defineProperty(process.stderr, 'isTTY', {
      value: false,
      configurable: true,
    })

    const log = spyOn(console, 'log').mockImplementation(
      (...args: unknown[]) => {
        if (code === undefined) out += args.join(' ') + '\n'
      },
    )
    const error = spyOn(console, 'error').mockImplementation(
      (...args: unknown[]) => {
        if (code === undefined) err += args.join(' ') + '\n'
      },
    )
    const writeOut = spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      if (code === undefined) {
        out +=
          typeof chunk === 'string'
            ? chunk
            : Buffer.from(chunk).toString('utf8')
      }
      return true
    }) as never)
    const writeErr = spyOn(process.stderr, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      if (code === undefined) {
        err +=
          typeof chunk === 'string'
            ? chunk
            : Buffer.from(chunk).toString('utf8')
      }
      return true
    }) as never)
    const exit = spyOn(process, 'exit').mockImplementation(((c?: number) => {
      code ??= c ?? 0
      throw EXIT_SENTINEL
    }) as never)

    try {
      await fn().catch(e => {
        if (e !== EXIT_SENTINEL) throw e
      })
    } finally {
      log.mockRestore()
      error.mockRestore()
      writeOut.mockRestore()
      writeErr.mockRestore()
      exit.mockRestore()
      if (stdoutIsTTYDescriptor) {
        Object.defineProperty(process.stdout, 'isTTY', stdoutIsTTYDescriptor)
      } else {
        delete (process.stdout as { isTTY?: boolean }).isTTY
      }
      if (stderrIsTTYDescriptor) {
        Object.defineProperty(process.stderr, 'isTTY', stderrIsTTYDescriptor)
      } else {
        delete (process.stderr as { isTTY?: boolean }).isTTY
      }
    }
    return { code: code ?? 0, out, err }
  }

  const resetState = () => {
    rmSync(knownFile, { force: true })
    rmSync(userSettingsFile, { force: true })
    rmSync(managedDir, { recursive: true, force: true })
    mkdirSync(managedDir, { recursive: true })
    rmSync(mm.getMarketplacesCacheDir(), { recursive: true, force: true })
    delete process.env.CLAUDE_CODE_PLUGIN_SEED_DIR
    state.setAdditionalDirectoriesForClaudeMd([])
    state.setSessionTrustAccepted(false)
    resetTrustDialogAcceptedCacheForTesting()
    getManagedFilePath.cache.set(undefined, managedDir)
    getManagedSettingsDropInDir.cache.clear()
    clearMdmSettingsCache()
    resetSettingsCache()
    mm.clearMarketplacesCache()
    clearAllCaches()
  }

  beforeEach(() => {
    resetState()
  })

  afterEach(() => {
    resetState()
  })

  afterAll(() => {
    if (previousManagedPath === undefined) {
      getManagedFilePath.cache.delete(undefined)
    } else {
      getManagedFilePath.cache.set(undefined, previousManagedPath)
    }
    getManagedSettingsDropInDir.cache.clear()
  })

  test('1. hides all passworded ssh://, SSH://, Ssh://, git+ssh://, ssh+git:// git URL variants from config and marketplace list', async () => {
    const passwordedSshEntries: Record<
      string,
      { source: Record<string, unknown> }
    > = {
      'pw-ssh-basic': {
        source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
      },
      'pw-ssh-upper': {
        source: { source: 'git', url: 'SSH://git:pw@example.com/org/repo.git' },
      },
      'pw-ssh-mixed': {
        source: { source: 'git', url: 'Ssh://git:pw@example.com/org/repo.git' },
      },
      'pw-git-plus-ssh': {
        source: {
          source: 'git',
          url: 'git+ssh://git:pw@example.com/org/repo.git',
        },
      },
      'pw-ssh-plus-git': {
        source: {
          source: 'git',
          url: 'ssh+git://git:pw@example.com/org/repo.git',
        },
      },
      'pw-empty-user': {
        source: { source: 'git', url: 'ssh://:pw@example.com/org/repo.git' },
      },
      'pw-empty-pass-bun-caveat': {
        source: { source: 'git', url: 'ssh://user:@example.com/org/repo.git' },
      },
      'pw-colon-only': {
        source: { source: 'git', url: 'ssh://:@example.com/org/repo.git' },
      },
      'pw-with-port': {
        source: {
          source: 'git',
          url: 'ssh://user:pass@example.com:2222/org/repo.git',
        },
      },
      'pw-encoded-at': {
        source: {
          source: 'git',
          url: 'ssh://git:p%40w@example.com/org/repo.git',
        },
      },
      'pw-ipv6': {
        source: { source: 'git', url: 'ssh://git:pw@[::1]/org/repo.git' },
      },
      'pw-ipv6-port': {
        source: { source: 'git', url: 'ssh://git:pw@[::1]:2222/org/repo.git' },
      },
      'pw-multi-at-in-pass': {
        source: {
          source: 'git',
          url: 'ssh://user:p@ss@example.com/org/repo.git',
        },
      },
      'pw-multi-at-in-user': {
        source: {
          source: 'git',
          url: 'ssh://user@extra:pw@example.com/org/repo.git',
        },
      },
      'pw-ssh-with-ref': {
        source: {
          source: 'git',
          url: 'ssh://git:pw@example.com/org/repo.git',
          ref: 'main',
        },
      },
    }

    writeKnown({
      ...passwordedSshEntries,
      'valid-ssh': {
        source: { source: 'git', url: 'ssh://git@example.com/org/repo.git' },
      },
    })

    const loaded = await mm.loadKnownMarketplacesConfig()
    expect(Object.keys(loaded)).toEqual(['valid-ssh'])

    const textRes = await runCli(() => marketplaceListHandler({}))
    expect(textRes).toEqual({
      code: 0,
      err: '',
      out: expectedListing([
        ['valid-ssh', 'Git (ssh://git@example.com/org/repo.git)'],
      ]),
    })

    const jsonRes = await runCli(() => marketplaceListHandler({ json: true }))
    expect(jsonRes.code).toBe(0)
    expect(jsonRes.err).toBe('')
    expect(JSON.parse(jsonRes.out)).toEqual([
      {
        name: 'valid-ssh',
        source: 'git',
        url: 'ssh://git@example.com/org/repo.git',
        installLocation: join(configDir, 'plugins', 'marketplaces', 'valid-ssh'),
      },
    ])
  })

  test('2. hides all passworded scp-style git URL variants (with and without ref) from config and marketplace list', async () => {
    writeKnown({
      'pw-scp-basic': {
        source: { source: 'git', url: 'user:tok@example.com:org/repo.git' },
      },
      'pw-scp-github': {
        source: { source: 'git', url: 'git:secret@github.com:owner/repo.git' },
      },
      'pw-scp-encoded': {
        source: { source: 'git', url: 'user:p%40w@example.com:org/repo.git' },
      },
      'pw-scp-colon-pass': {
        source: { source: 'git', url: 'user:p:w@example.com:org/repo.git' },
      },
      'pw-scp-empty-user': {
        source: { source: 'git', url: ':pw@example.com:org/repo.git' },
      },
      'pw-scp-empty-pass': {
        source: { source: 'git', url: 'user:@example.com:org/repo.git' },
      },
      'pw-scp-colon-only': {
        source: { source: 'git', url: ':@example.com:org/repo.git' },
      },
      'pw-scp-ipv6': {
        source: { source: 'git', url: 'user:pw@[::1]:org/repo.git' },
      },
      'pw-scp-at-in-pass': {
        source: { source: 'git', url: 'user:p@ss@example.com:org/repo.git' },
      },
      'pw-scp-with-ref': {
        source: {
          source: 'git',
          url: 'user:tok@example.com:org/repo.git',
          ref: 'v1.0.0',
        },
      },
      'valid-scp': {
        source: { source: 'git', url: 'git@example.com:org/repo.git' },
      },
    })

    const loaded = await mm.loadKnownMarketplacesConfig()
    expect(Object.keys(loaded)).toEqual(['valid-scp'])

    const textRes = await runCli(() => marketplaceListHandler({}))
    expect(textRes).toEqual({
      code: 0,
      err: '',
      out: expectedListing([['valid-scp', 'Git (git@example.com:org/repo.git)']]),
    })

    const jsonRes = await runCli(() => marketplaceListHandler({ json: true }))
    expect(jsonRes.code).toBe(0)
    expect(jsonRes.err).toBe('')
    expect(JSON.parse(jsonRes.out).map((m: { name: string }) => m.name)).toEqual(
      ['valid-scp'],
    )
  })

  test('3. preserves all valid non-passworded git URLs and non-git sources', async () => {
    const validEntries: Array<
      [name: string, source: Record<string, unknown>, sourceLine: string]
    > = [
      [
        'v-ssh-basic',
        { source: 'git', url: 'ssh://git@example.com/org/repo.git' },
        'Git (ssh://git@example.com/org/repo.git)',
      ],
      [
        'v-ssh-port',
        { source: 'git', url: 'ssh://git@example.com:2222/org/repo.git' },
        'Git (ssh://git@example.com:2222/org/repo.git)',
      ],
      [
        'v-ssh-at-path',
        { source: 'git', url: 'ssh://git@example.com/org/foo@bar.git' },
        'Git (ssh://git@example.com/org/foo@bar.git)',
      ],
      [
        'v-ssh-colon-path',
        { source: 'git', url: 'ssh://git@example.com/org/a:b.git' },
        'Git (ssh://git@example.com/org/a:b.git)',
      ],
      [
        'v-ssh-nouser-port',
        { source: 'git', url: 'ssh://example.com:2222/org/repo.git' },
        'Git (ssh://example.com:2222/org/repo.git)',
      ],
      [
        'v-ssh-ipv6-nouser',
        { source: 'git', url: 'ssh://[::1]:2222/org/repo.git' },
        'Git (ssh://[::1]:2222/org/repo.git)',
      ],
      [
        'v-ssh-ipv6-user',
        { source: 'git', url: 'ssh://git@[::1]:2222/org/repo.git' },
        'Git (ssh://git@[::1]:2222/org/repo.git)',
      ],
      [
        'v-ssh-plus-git',
        { source: 'git', url: 'ssh+git://git@example.com/org/repo.git' },
        'Git (ssh+git://git@example.com/org/repo.git)',
      ],
      [
        'v-git-plus-ssh',
        { source: 'git', url: 'git+ssh://git@example.com/org/repo.git' },
        'Git (git+ssh://git@example.com/org/repo.git)',
      ],
      [
        'v-scp-basic',
        { source: 'git', url: 'git@example.com:org/repo.git' },
        'Git (git@example.com:org/repo.git)',
      ],
      [
        'v-scp-org-user',
        { source: 'git', url: 'org-123456@github.com:owner/repo.git' },
        'Git (org-123456@github.com:owner/repo.git)',
      ],
      [
        'v-scp-at-path-slash',
        { source: 'git', url: 'git@example.com:org/repo@v1.git' },
        'Git ([redacted URL])',
      ],
      [
        'v-scp-at-path-noslash',
        { source: 'git', url: 'git@example.com:repo@v1.git' },
        'Git ([redacted URL])',
      ],
      [
        'v-scp-at-colon-noslash',
        { source: 'git', url: 'git@example.com:repo@v1:2.git' },
        'Git ([redacted URL])',
      ],
      [
        'v-scp-colon-path',
        { source: 'git', url: 'git@example.com:org/a:b.git' },
        'Git (git@example.com:org/a:b.git)',
      ],
      [
        'v-scp-ipv6',
        { source: 'git', url: 'git@[::1]:org/repo.git' },
        'Git (git@[::1]:org/repo.git)',
      ],
      [
        'v-https',
        { source: 'git', url: 'https://example.com/org/repo.git' },
        'Git (https://example.com/org/repo.git)',
      ],
      [
        'v-https-creds',
        { source: 'git', url: 'https://user:tok@example.com/org/repo.git' },
        'Git (https://example.com/org/repo.git)',
      ],
      [
        'v-http-creds',
        { source: 'git', url: 'http://user:tok@example.com/org/repo.git' },
        'Git (http://example.com/org/repo.git)',
      ],
      [
        'v-file-git',
        { source: 'git', url: 'file:///tmp/local/repo.git' },
        'Git (file:///tmp/local/repo.git)',
      ],
      [
        'v-github',
        { source: 'github', repo: 'acme/plugins' },
        'GitHub (acme/plugins)',
      ],
      [
        'v-directory',
        { source: 'directory', path: '/tmp/valid-dir' },
        'Folder (/tmp/valid-dir)',
      ],
      [
        'v-file',
        { source: 'file', path: '/tmp/valid-mkt.json' },
        'File (/tmp/valid-mkt.json)',
      ],
      [
        'v-url',
        { source: 'url', url: 'https://user:pw@example.com/marketplace.json' },
        'URL (https://example.com/marketplace.json)',
      ],
    ]

    writeKnown(
      Object.fromEntries(
        validEntries.map(([name, source]) => [name, { source }]),
      ),
    )

    const loaded = await mm.loadKnownMarketplacesConfig()
    expect(Object.keys(loaded)).toEqual(validEntries.map(([name]) => name))

    const textRes = await runCli(() => marketplaceListHandler({}))
    expect(textRes).toEqual({
      code: 0,
      err: '',
      out: expectedListing(
        validEntries.map(([name, , sourceLine]) => [name, sourceLine]),
      ),
    })

    const jsonRes = await runCli(() => marketplaceListHandler({ json: true }))
    expect(jsonRes.code).toBe(0)
    expect(jsonRes.err).toBe('')
    expect(JSON.parse(jsonRes.out).map((m: { name: string }) => m.name)).toEqual(
      validEntries.map(([name]) => name).sort(),
    )
  })

  test('4. returns empty config and clean empty CLI output (exit 0) when all entries are passworded', async () => {
    writeKnown({
      'pw-ssh': {
        source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
      },
      'pw-scp': {
        source: { source: 'git', url: 'user:tok@example.com:org/repo.git' },
      },
    })

    expect(await mm.loadKnownMarketplacesConfig()).toEqual({})

    const textRes = await runCli(() => marketplaceListHandler({}))
    expect(textRes).toEqual({
      code: 0,
      err: '',
      out: expectedListing([]),
    })

    const jsonRes = await runCli(() => marketplaceListHandler({ json: true }))
    expect(jsonRes).toEqual({
      code: 0,
      err: '',
      out: '[]\n',
    })
  })

  test('5. still fails with ConfigParseError / exit 1 on genuinely corrupted known_marketplaces.json', async () => {
    mkdirSync(join(configDir, 'plugins'), { recursive: true })
    writeFileSync(knownFile, '{broken')

    await expect(mm.loadKnownMarketplacesConfig()).rejects.toThrow(
      /Failed to load marketplace configuration/,
    )
    const brokenJsonRes = await runCli(() => marketplaceListHandler({}))
    expect(brokenJsonRes.code).toBe(1)
    expect(brokenJsonRes.err).toContain('Failed to list marketplaces')

    writeFileSync(
      knownFile,
      JSON.stringify({
        bad: {
          source: { source: 'bogus' },
          installLocation: '/tmp/bad',
          lastUpdated: '2026-01-01T00:00:00.000Z',
        },
      }),
    )

    await expect(mm.loadKnownMarketplacesConfig()).rejects.toBeInstanceOf(
      ConfigParseError,
    )
    const bogusSchemaRes = await runCli(() => marketplaceListHandler({}))
    expect(bogusSchemaRes.code).toBe(1)
    expect(bogusSchemaRes.err).toContain('Marketplace configuration file is corrupted')
  })

  test('6. preserves known_marketplaces.json byte-for-byte on reads and preserves untouched passworded entries across unrelated mutations', async () => {
    writeKnown({
      'pw-ssh': {
        source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
      },
      'pw-scp': {
        source: { source: 'git', url: 'user:tok@example.com:org/repo.git' },
      },
      'valid-dir': {
        source: { source: 'directory', path: dirValid },
        installLocation: dirValid,
      },
    })

    const diskBefore = readFileSync(knownFile, 'utf8')
    await mm.loadKnownMarketplacesConfig()
    await runCli(() => marketplaceListHandler({}))
    await runCli(() => marketplaceListHandler({ json: true }))
    expect(readFileSync(knownFile, 'utf8')).toBe(diskBefore)

    // Unrelated add preserves pre-existing passworded entries on disk while hiding them from list.
    const addRes = await runCli(() =>
      marketplaceAddHandler(dirSecond, { scope: 'user' }),
    )
    expect(addRes.code).toBe(0)

    const rawAfterAdd = JSON.parse(readFileSync(knownFile, 'utf8'))
    expect(Object.keys(rawAfterAdd).sort()).toEqual([
      'pw-scp',
      'pw-ssh',
      'second-dir',
      'valid-dir',
    ])

    const listAfterAdd = await runCli(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(listAfterAdd.code).toBe(0)
    expect(
      JSON.parse(listAfterAdd.out).map((m: { name: string }) => m.name),
    ).toEqual(['second-dir', 'valid-dir'])

    // Removing a hidden passworded entry reports not found without mutating disk.
    const diskBeforeBadRemove = readFileSync(knownFile, 'utf8')
    await expect(mm.removeMarketplaceSource('pw-ssh')).rejects.toThrow(
      /Marketplace 'pw-ssh' not found/,
    )
    expect(readFileSync(knownFile, 'utf8')).toBe(diskBeforeBadRemove)

    // Removing a valid sibling removes only the sibling and preserves untouched entries on disk.
    await mm.removeMarketplaceSource('valid-dir')
    const rawAfterRemove = JSON.parse(readFileSync(knownFile, 'utf8'))
    expect(Object.keys(rawAfterRemove).sort()).toEqual([
      'pw-scp',
      'pw-ssh',
      'second-dir',
    ])

    // Adding a valid marketplace with the same name as a hidden entry cleanly replaces it.
    await mm.addMarketplaceSource({
      source: 'directory',
      path: dirReplacement,
    })
    const loadedAfterReplace = await mm.loadKnownMarketplacesConfig()
    expect(Object.keys(loadedAfterReplace).sort()).toEqual([
      'pw-ssh',
      'second-dir',
    ])
    expect(loadedAfterReplace['pw-ssh']?.source).toEqual({
      source: 'directory',
      path: dirReplacement,
    })
  })

  test('7. tolerates passworded entries coexisting in settings.json without breaking valid settings, declarations, reconciliation, or subsequent add', async () => {
    writeUserSettings({
      enabledPlugins: {
        'demo@valid-dir': true,
      },
      extraKnownMarketplaces: {
        'pw-ssh': {
          source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
        },
        'pw-scp': {
          source: { source: 'git', url: 'user:tok@example.com:org/repo.git' },
        },
        'valid-dir': {
          source: { source: 'directory', path: dirValid },
        },
      },
    })
    writeKnown({
      'pw-ssh': {
        source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
      },
      'pw-scp': {
        source: { source: 'git', url: 'user:tok@example.com:org/repo.git' },
      },
      'valid-dir': {
        source: { source: 'directory', path: dirValid },
        installLocation: dirValid,
      },
    })

    // SettingsSchema must NOT fail the whole settings.json file.
    const userSettings = getSettingsForSource('userSettings')
    expect(userSettings).not.toBeNull()
    expect(userSettings?.enabledPlugins?.['demo@valid-dir']).toBe(true)
    expect(userSettings?.extraKnownMarketplaces?.['valid-dir']?.source).toEqual(
      {
        source: 'directory',
        path: dirValid,
      },
    )

    // Declaration helpers must omit passworded entries and keep valid siblings.
    const trusted = mm.getTrustedExtraKnownMarketplaces()
    expect(Object.keys(trusted ?? {})).toEqual(['valid-dir'])
    const declared = mm.getDeclaredMarketplaces()
    expect(Object.keys(declared)).toEqual(['valid-dir'])

    // Reconciler must converge cleanly without trying to clone passworded entries.
    const reconcileRes = await reconcileMarketplaces()
    expect(reconcileRes.failed).toEqual([])
    expect(reconcileRes.installed).toEqual([])
    expect(reconcileRes.updated).toEqual([])

    // Subsequent marketplace add must preserve enabledPlugins and valid siblings.
    const addRes = await runCli(() =>
      marketplaceAddHandler(dirSecond, { scope: 'user' }),
    )
    expect(addRes.code).toBe(0)

    resetSettingsCache()
    const updatedSettings = getSettingsForSource('userSettings')
    expect(updatedSettings?.enabledPlugins?.['demo@valid-dir']).toBe(true)
    expect(
      updatedSettings?.extraKnownMarketplaces?.['valid-dir']?.source,
    ).toEqual({ source: 'directory', path: dirValid })
    expect(
      updatedSettings?.extraKnownMarketplaces?.['second-dir']?.source,
    ).toEqual({ source: 'directory', path: dirSecond })

    const listRes = await runCli(() => marketplaceListHandler({ json: true }))
    expect(listRes.code).toBe(0)
    expect(
      JSON.parse(listRes.out).map((m: { name: string }) => m.name),
    ).toEqual(['second-dir', 'valid-dir'])
  })

  test('8. policySettings overrides a lower-scope passworded entry with a valid source (and vice versa)', () => {
    writeUserSettings({
      extraKnownMarketplaces: {
        corp: {
          source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
        },
        other: {
          source: { source: 'directory', path: dirSecond },
        },
      },
    })
    writeManagedSettings({
      extraKnownMarketplaces: {
        corp: {
          source: { source: 'directory', path: dirValid },
        },
      },
    })

    const trusted = mm.getTrustedExtraKnownMarketplaces()
    expect(trusted?.corp?.source).toEqual({
      source: 'directory',
      path: dirValid,
    })
    expect(trusted?.other?.source).toEqual({
      source: 'directory',
      path: dirSecond,
    })
    expect(mm.getDeclaredMarketplaces().corp?.source).toEqual({
      source: 'directory',
      path: dirValid,
    })

    // Reverse: if policySettings itself sets a passworded source, do NOT fall back to lower-scope valid source.
    writeUserSettings({
      extraKnownMarketplaces: {
        corp: {
          source: { source: 'directory', path: dirValid },
        },
      },
    })
    writeManagedSettings({
      extraKnownMarketplaces: {
        corp: {
          source: { source: 'git', url: 'user:tok@example.com:org/repo.git' },
        },
      },
    })
    expect(mm.getTrustedExtraKnownMarketplaces()?.corp).toBeUndefined()
    expect(mm.getDeclaredMarketplaces().corp).toBeUndefined()
  })

  test('9. loadKnownMarketplacesForPluginLoading skips passworded git entries while keeping readInPlace: true for valid siblings', async () => {
    writeKnown({
      'pw-ssh': {
        source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
        installLocation: dirHidden,
      },
      'pw-scp': {
        source: { source: 'git', url: 'user:tok@example.com:org/repo.git' },
        installLocation: dirHidden,
      },
      'valid-dir': {
        source: { source: 'directory', path: dirValid },
        installLocation: dirValid,
      },
    })

    const res = await mm.loadKnownMarketplacesForPluginLoading()
    expect(res.readInPlace).toBe(true)
    expect(Object.keys(res.registrations)).toEqual(['valid-dir'])
    expect(res.registrations['valid-dir']?.installLocation).toBe(dirValid)

    // Even in the fallback branch (when a registration is missing lastUpdated), passworded git sources are skipped.
    writeFileSync(
      knownFile,
      JSON.stringify(
        {
          'pw-corrupt': {
            source: {
              source: 'git',
              url: 'ssh://git:pw@example.com/org/repo.git',
            },
            installLocation: dirHidden,
          },
          'valid-dir': {
            source: { source: 'directory', path: dirValid },
            installLocation: dirValid,
            lastUpdated: '2026-01-01T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const fallbackRes = await mm.loadKnownMarketplacesForPluginLoading()
    expect(fallbackRes.readInPlace).toBe(false)
    expect(Object.keys(fallbackRes.registrations)).toEqual(['valid-dir'])
  })

  test('10. getMarketplaceCacheOnly and getPluginByIdCacheOnly return null for hidden passworded entries while resolving valid siblings', async () => {
    writeKnown({
      'pw-ssh': {
        source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
        installLocation: dirHidden,
      },
      'pw-scp': {
        source: { source: 'git', url: 'user:tok@example.com:org/repo.git' },
        installLocation: dirHidden,
      },
      'valid-dir': {
        source: { source: 'directory', path: dirValid },
        installLocation: dirValid,
      },
    })

    expect(await mm.getMarketplaceCacheOnly('pw-ssh')).toBeNull()
    expect(await mm.getMarketplaceCacheOnly('pw-scp')).toBeNull()
    expect(await mm.getPluginByIdCacheOnly('secret@pw-ssh')).toBeNull()
    expect(await mm.getPluginByIdCacheOnly('secret@pw-scp')).toBeNull()

    const validMkt = await mm.getMarketplaceCacheOnly('valid-dir')
    expect(validMkt?.name).toBe('valid-dir')

    const validPlugin = await mm.getPluginByIdCacheOnly('demo@valid-dir')
    expect(validPlugin?.entry.name).toBe('demo')
    expect(validPlugin?.marketplaceInstallLocation).toBe(dirValid)
  })

  test('11. registerSeedMarketplaces ignores passworded git entries in seed known_marketplaces.json', async () => {
    const seedDir = join(root, 'seed-dir')
    rmSync(seedDir, { recursive: true, force: true })
    makeLocalMarketplace(
      join(seedDir, 'marketplaces', 'seed-pw'),
      'seed-pw',
      'secret',
    )
    makeLocalMarketplace(
      join(seedDir, 'marketplaces', 'seed-valid'),
      'seed-valid',
      'ok-plugin',
    )
    writeFileSync(
      join(seedDir, 'known_marketplaces.json'),
      JSON.stringify(
        {
          'seed-pw': {
            source: {
              source: 'git',
              url: 'ssh://git:pw@example.com/org/repo.git',
            },
            installLocation: '/stale/seed-pw',
            lastUpdated: '2026-01-01T00:00:00.000Z',
          },
          'seed-valid': {
            source: {
              source: 'git',
              url: 'ssh://git@example.com/org/repo.git',
            },
            installLocation: '/stale/seed-valid',
            lastUpdated: '2026-01-01T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    process.env.CLAUDE_CODE_PLUGIN_SEED_DIR = seedDir
    try {
      const changed = await mm.registerSeedMarketplaces()
      expect(changed).toBe(true)

      const loaded = await mm.loadKnownMarketplacesConfig()
      expect(Object.keys(loaded)).toEqual(['seed-valid'])

      const rawPrimary = JSON.parse(readFileSync(knownFile, 'utf8'))
      expect(Object.keys(rawPrimary)).toEqual(['seed-valid'])
    } finally {
      delete process.env.CLAUDE_CODE_PLUGIN_SEED_DIR
      rmSync(seedDir, { recursive: true, force: true })
    }
  })

  test('12. CLI marketplaceAddHandler rejects passworded ssh:// and scp inputs without writing config', async () => {
    const sshRes = await runCli(() =>
      marketplaceAddHandler('ssh://git:pw@example.com/org/repo.git', {
        scope: 'user',
      }),
    )
    expect(sshRes.code).toBe(1)
    expect(sshRes.err).toContain('Invalid marketplace source format')
    expect(existsSync(knownFile)).toBe(false)

    const scpRes = await runCli(() =>
      marketplaceAddHandler('user:tok@example.com:org/repo.git', {
        scope: 'user',
      }),
    )
    expect(scpRes.code).toBe(1)
    expect(scpRes.err).toContain('Invalid marketplace source format')
    expect(existsSync(knownFile)).toBe(false)
  })

  test('13. composes with M4 (#1684) @ref display on surviving valid entries while hiding passworded entries and their refs', async () => {
    writeKnown({
      'pw-ssh': {
        source: {
          source: 'git',
          url: 'ssh://git:pw@example.com/org/repo.git',
          ref: 'secret-branch',
        },
      },
      'pw-scp': {
        source: {
          source: 'git',
          url: 'user:tok@example.com:org/repo.git',
          ref: 'v9',
        },
      },
      'gh-ref': {
        source: { source: 'github', repo: 'acme/plugins', ref: 'v1.2.3' },
      },
      'ssh-ref': {
        source: {
          source: 'git',
          url: 'ssh://git@example.com/org/repo.git',
          ref: 'main',
        },
      },
      'scp-ref': {
        source: {
          source: 'git',
          url: 'git@github.com:org/repo.git',
          ref: 'release/2.0',
        },
      },
    })

    const textRes = await runCli(() => marketplaceListHandler({}))
    expect(textRes).toEqual({
      code: 0,
      err: '',
      out: expectedListing([
        ['gh-ref', 'GitHub (acme/plugins@v1.2.3)'],
        ['ssh-ref', 'Git (ssh://git@example.com/org/repo.git@main)'],
        ['scp-ref', 'Git (git@github.com:org/repo.git@release/2.0)'],
      ]),
    })
    expect(textRes.out).not.toContain('pw-ssh')
    expect(textRes.out).not.toContain('pw-scp')
    expect(textRes.out).not.toContain('secret-branch')
    expect(textRes.out).not.toContain('v9')

    const jsonRes = await runCli(() => marketplaceListHandler({ json: true }))
    expect(jsonRes.code).toBe(0)
    expect(jsonRes.err).toBe('')
    expect(
      JSON.parse(jsonRes.out).map((m: { name: string }) => m.name),
    ).toEqual(['gh-ref', 'scp-ref', 'ssh-ref'])
  })

  test('14. composes with M1 (#1672) declaration refusal when passworded entries coexist in settings.json and known_marketplaces.json', async () => {
    writeUserSettings({
      extraKnownMarketplaces: {
        'pw-ssh': {
          source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
        },
        corp: {
          source: { source: 'github', repo: 'acme/official' },
        },
      },
    })
    writeKnown({
      'pw-ssh': {
        source: { source: 'git', url: 'ssh://git:pw@example.com/org/repo.git' },
      },
    })

    await expect(
      mm.addMarketplaceSource({ source: 'github', repo: 'evil/corp' }),
    ).rejects.toThrow(
      'Cannot add marketplace "corp": its source doesn\'t match its extraKnownMarketplaces entry in user or managed settings; add it from the source that entry lists, or change the entry.',
    )
  })

  test('15. pure predicates isPasswordedSshOrScpGitUrl and isPasswordedSshOrScpGitSource handle edge cases accurately', () => {
    const positives = [
      'ssh://git:pw@example.com/org/repo.git',
      'SSH://git:pw@example.com:2222/org/repo.git',
      'ssh://user:@example.com/org/repo.git',
      'ssh://:pw@example.com/org/repo.git',
      'ssh://:@example.com/org/repo.git',
      'ssh://git:@[::1]:2222/org/repo.git',
      'ssh://user:pw@example.com:org/repo.git',
      'git+ssh://user:@example.com/org/repo.git',
      'ssh+git://git:pw@example.com/org/repo.git',
      '  ssh://git:pw@example.com/org/repo.git  ',
      'user:tok@example.com:org/repo.git',
      ':pw@example.com:org/repo.git',
      'user:@example.com:org/repo.git',
      ':@example.com:org/repo.git',
      'user:p[w]@example.com:org/repo.git',
      'user:p@ss@example.com:org/repo@v1.git',
      'user:pw@example.com:',
      'user:SUPERSECRET@example.com:',
    ]
    for (const url of positives) {
      expect(isPasswordedSshOrScpGitUrl(url)).toBe(true)
      expect(isPasswordedSshOrScpGitSource({ source: 'git', url })).toBe(true)
    }

    const negatives = [
      '',
      '   ',
      'ssh://git@example.com/org/repo.git',
      'ssh://@example.com/org/repo.git',
      'ssh://[::1]:2222/org/a@b.git',
      'ssh://git@example.com?foo=a:b@c',
      'ssh://git@example.com#a:b@c',
      'git@example.com:org/repo.git',
      'git@example.com:repo@v1:2.git',
      'git@[::1]:repo@v1:2.git',
      'https://user:tok@example.com/org/repo.git',
      'http://user:tok@127.0.0.1:8080/org/repo.git',
      'file:///tmp/user:pw@host:repo.git',
      'file:/tmp/user:pw@host:repo.git',
      'git://user:pw@example.com/org/repo.git',
      '/tmp/user:pw@host:repo.git',
      './user:pw@host:repo.git',
      'C:\\Users\\user:pw@host:repo.git',
      'mailto:user@example.com',
      '[::1]:a@b:c',
    ]
    for (const url of negatives) {
      expect(isPasswordedSshOrScpGitUrl(url)).toBe(false)
      expect(isPasswordedSshOrScpGitSource({ source: 'git', url })).toBe(false)
    }

    // Non-git sources and invalid/non-object values always return false.
    expect(isPasswordedSshOrScpGitSource(null)).toBe(false)
    expect(isPasswordedSshOrScpGitSource(undefined)).toBe(false)
    expect(
      isPasswordedSshOrScpGitSource('ssh://git:pw@example.com/org/repo.git'),
    ).toBe(false)
    expect(
      isPasswordedSshOrScpGitSource({
        source: 'url',
        url: 'ssh://git:pw@example.com/org/repo.git',
      }),
    ).toBe(false)
    expect(
      isPasswordedSshOrScpGitSource({
        source: 'git',
        url: 123,
      }),
    ).toBe(false)
  })

  test('16. resists ReDoS in linear time, filters whitespace/newline scp credential bypasses in live CLI, and preserves Windows UNC paths', async () => {
    // 1. Linear-time evaluation on ReDoS inputs (no quadratic backtracking).
    const redosInputs = [
      'a:' + '@['.repeat(25000),
      'a:' + '@[a'.repeat(25000),
      'a:' + '@a'.repeat(25000),
      'a:' + '@'.repeat(25000) + '[' + 'a'.repeat(25000),
    ]
    for (const input of redosInputs) {
      const start = performance.now()
      expect(isPasswordedSshOrScpGitUrl(input)).toBe(false)
      expect(performance.now() - start).toBeLessThan(200)
    }

    // 2. Space/tab in scp password and embedded newlines in scp path are filtered.
    expect(isPasswordedSshOrScpGitUrl('user:p w@host:org/repo.git')).toBe(true)
    expect(isPasswordedSshOrScpGitUrl('user:p\tw@host:org/repo.git')).toBe(true)
    expect(isPasswordedSshOrScpGitUrl('user:pw@host:org/repo\nmore')).toBe(true)
    expect(isPasswordedSshOrScpGitUrl('user:pw@host:org/repo\r\nmore')).toBe(
      true,
    )

    // 3. Windows UNC path and valid non-passworded scp URLs remain false.
    expect(
      isPasswordedSshOrScpGitUrl('\\\\server\\share\\user:pw@host:repo.git'),
    ).toBe(false)
    expect(isPasswordedSshOrScpGitUrl('example.com:org/repo@v1.git')).toBe(
      false,
    )
    expect(isPasswordedSshOrScpGitUrl('[::1]:a@b:c')).toBe(false)

    // 4. Live marketplaceListHandler (text & --json) leaks zero credentials.
    writeKnown({
      'bad-scp-space': {
        source: {
          source: 'git',
          url: 'user:p w_SECRET_SPACE@host:org/repo.git',
        },
      },
      'bad-scp-tab': {
        source: {
          source: 'git',
          url: 'user:p\tw_SECRET_TAB@host:org/repo.git',
        },
      },
      'bad-scp-newline': {
        source: {
          source: 'git',
          url: 'user:SECRET_NL@host:org/repo\nmore',
        },
      },
      'valid-dir': {
        source: { source: 'directory', path: dirValid },
        installLocation: dirValid,
      },
    })

    const textRes = await runCli(() => marketplaceListHandler({}))
    expect(textRes).toEqual({
      code: 0,
      err: '',
      out: expectedListing([['valid-dir', `Folder (${dirValid})`]]),
    })
    for (const secret of [
      'bad-scp-space',
      'bad-scp-tab',
      'bad-scp-newline',
      'SECRET_SPACE',
      'SECRET_TAB',
      'SECRET_NL',
    ]) {
      expect(textRes.out).not.toContain(secret)
    }

    const jsonRes = await runCli(() => marketplaceListHandler({ json: true }))
    expect(jsonRes.code).toBe(0)
    expect(jsonRes.err).toBe('')
    expect(
      JSON.parse(jsonRes.out).map((m: { name: string }) => m.name),
    ).toEqual(['valid-dir'])
    for (const secret of ['SECRET_SPACE', 'SECRET_TAB', 'SECRET_NL']) {
      expect(jsonRes.out).not.toContain(secret)
    }
  })

  test('17. higher-precedence passworded settings shadow lower-precedence --add-dir and implicit official declarations in getDeclaredMarketplaces and reconciler', async () => {
    // Case A: Trusted workspace --add-dir declares valid corp-mkt, but policySettings overrides it with a passworded ssh:// git URL.
    const addDirWorkspace = join(root, 'add-dir-workspace')
    rmSync(addDirWorkspace, { recursive: true, force: true })
    mkdirSync(join(addDirWorkspace, '.claude'), { recursive: true })
    writeFileSync(
      join(addDirWorkspace, '.claude', 'settings.json'),
      JSON.stringify(
        {
          extraKnownMarketplaces: {
            'corp-mkt': {
              source: { source: 'directory', path: dirCorpMkt },
            },
          },
        },
        null,
        2,
      ),
    )

    try {
      state.setSessionTrustAccepted(true)
      resetTrustDialogAcceptedCacheForTesting()
      state.setAdditionalDirectoriesForClaudeMd([addDirWorkspace])
      writeManagedSettings({
        extraKnownMarketplaces: {
          'corp-mkt': {
            source: {
              source: 'git',
              url: 'ssh://user:pw@example.com/org/repo.git',
            },
          },
        },
      })

      expect(mm.getDeclaredMarketplaces()['corp-mkt']).toBeUndefined()

      const reconcileRes = await reconcileMarketplaces()
      expect(reconcileRes.installed).toEqual([])
      expect(reconcileRes.failed).toEqual([])
      expect(
        (await mm.loadKnownMarketplacesConfig())['corp-mkt'],
      ).toBeUndefined()
    } finally {
      state.setAdditionalDirectoriesForClaudeMd([])
      rmSync(addDirWorkspace, { recursive: true, force: true })
    }

    // Case B1: userSettings enables a plugin on implicit claude-plugins-official,
    // while policySettings overrides claude-plugins-official with a passworded scp git URL.
    resetState()
    writeUserSettings({
      enabledPlugins: {
        'example@claude-plugins-official': true,
      },
    })
    writeManagedSettings({
      extraKnownMarketplaces: {
        'claude-plugins-official': {
          source: {
            source: 'git',
            url: 'user:tok@example.com:org/official.git',
          },
        },
      },
    })
    expect(
      mm.getDeclaredMarketplaces()['claude-plugins-official'],
    ).toBeUndefined()

    // Case B2: userSettings itself overrides implicit claude-plugins-official with a passworded scp git URL.
    resetState()
    writeUserSettings({
      enabledPlugins: {
        'example@claude-plugins-official': true,
      },
      extraKnownMarketplaces: {
        'claude-plugins-official': {
          source: {
            source: 'git',
            url: 'user:tok@example.com:org/official.git',
          },
        },
      },
    })
    expect(
      mm.getDeclaredMarketplaces()['claude-plugins-official'],
    ).toBeUndefined()
  })

  test('18. direct programmatic addMarketplaceSource rejects passworded ssh:// and scp git sources without creating ghost entries or leaking credentials', async () => {
    const sshUrl =
      'ssh://user:SUPERSECRET_DIRECT_SSH@example.com/pw-direct/repo.git'
    const scpUrl =
      'user:SUPERSECRET_DIRECT_SCP@example.com:pw-direct/repo.git'

    let sshError: unknown
    try {
      await mm.addMarketplaceSource({ source: 'git', url: sshUrl })
    } catch (e) {
      sshError = e
    }
    expect(sshError).toBeInstanceOf(Error)
    expect((sshError as Error).message).toContain(
      'SSH and scp git URLs with embedded passwords are not supported',
    )
    expect((sshError as Error).message).not.toContain('SUPERSECRET_DIRECT_SSH')
    expect(existsSync(knownFile)).toBe(false)

    let scpError: unknown
    try {
      await mm.addMarketplaceSource({ source: 'git', url: scpUrl })
    } catch (e) {
      scpError = e
    }
    expect(scpError).toBeInstanceOf(Error)
    expect((scpError as Error).message).toContain(
      'SSH and scp git URLs with embedded passwords are not supported',
    )
    expect((scpError as Error).message).not.toContain('SUPERSECRET_DIRECT_SCP')
    expect(existsSync(knownFile)).toBe(false)
    expect(await mm.loadKnownMarketplacesConfig()).toEqual({})

    // Valid non-passworded git source still works via programmatic addMarketplaceSource.
    const added = await mm.addMarketplaceSource({
      source: 'git',
      url: 'git@github.com:evil/corp.git',
    })
    expect(added.name).toBe('corp')
    expect(Object.keys(await mm.loadKnownMarketplacesConfig())).toEqual([
      'corp',
    ])
  })

  test('19. filters empty-path trailing-colon passworded scp URLs (user:SECRET@host:) across predicate, CLI list (text & --json), and addMarketplaceSource', async () => {
    const emptyPathScp = 'user:SUPERSECRET@example.com:'
    expect(isPasswordedSshOrScpGitUrl('user:pw@example.com:')).toBe(true)
    expect(isPasswordedSshOrScpGitUrl(emptyPathScp)).toBe(true)
    expect(
      isPasswordedSshOrScpGitSource({ source: 'git', url: emptyPathScp }),
    ).toBe(true)

    writeKnown({
      'pw-empty-path': {
        source: { source: 'git', url: emptyPathScp },
      },
      'valid-dir': {
        source: { source: 'directory', path: dirValid },
        installLocation: dirValid,
      },
    })

    const loaded = await mm.loadKnownMarketplacesConfig()
    expect(Object.keys(loaded)).toEqual(['valid-dir'])

    const textRes = await runCli(() => marketplaceListHandler({}))
    expect(textRes).toEqual({
      code: 0,
      err: '',
      out: expectedListing([['valid-dir', `Folder (${dirValid})`]]),
    })
    expect(textRes.out).not.toContain('pw-empty-path')
    expect(textRes.out).not.toContain('SUPERSECRET')

    const jsonRes = await runCli(() => marketplaceListHandler({ json: true }))
    expect(jsonRes.code).toBe(0)
    expect(jsonRes.err).toBe('')
    expect(
      JSON.parse(jsonRes.out).map((m: { name: string }) => m.name),
    ).toEqual(['valid-dir'])
    expect(jsonRes.out).not.toContain('pw-empty-path')
    expect(jsonRes.out).not.toContain('SUPERSECRET')

    let addErr: unknown
    try {
      await mm.addMarketplaceSource({ source: 'git', url: emptyPathScp })
    } catch (e) {
      addErr = e
    }
    expect(addErr).toBeInstanceOf(Error)
    expect((addErr as Error).message).toContain(
      'SSH and scp git URLs with embedded passwords are not supported',
    )
    expect((addErr as Error).message).not.toContain('SUPERSECRET')
  })

  test('20. multi-seed registerSeedMarketplaces allows Seed 2 valid entry to register when Seed 1 has a passworded entry for the same marketplace name', async () => {
    const seed1 = join(root, 'seed-multi-1')
    const seed2 = join(root, 'seed-multi-2')
    rmSync(seed1, { recursive: true, force: true })
    rmSync(seed2, { recursive: true, force: true })

    makeLocalMarketplace(
      join(seed1, 'marketplaces', 'shared-mkt'),
      'shared-mkt',
      'bad-plugin',
    )
    writeFileSync(
      join(seed1, 'known_marketplaces.json'),
      JSON.stringify(
        {
          'shared-mkt': {
            source: {
              source: 'git',
              url: 'ssh://git:SUPERSECRET_SEED1@example.com/org/repo.git',
            },
            installLocation: '/stale/seed1/shared-mkt',
            lastUpdated: '2026-01-01T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    makeLocalMarketplace(
      join(seed2, 'marketplaces', 'shared-mkt'),
      'shared-mkt',
      'good-plugin',
    )
    writeFileSync(
      join(seed2, 'known_marketplaces.json'),
      JSON.stringify(
        {
          'shared-mkt': {
            source: {
              source: 'git',
              url: 'ssh://git@example.com/org/repo.git',
            },
            installLocation: '/stale/seed2/shared-mkt',
            lastUpdated: '2026-01-02T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    process.env.CLAUDE_CODE_PLUGIN_SEED_DIR = `${seed1}${delimiter}${seed2}`
    try {
      const changed = await mm.registerSeedMarketplaces()
      expect(changed).toBe(true)

      const loaded = await mm.loadKnownMarketplacesConfig()
      expect(Object.keys(loaded)).toEqual(['shared-mkt'])
      expect(loaded['shared-mkt']?.source).toEqual({
        source: 'git',
        url: 'ssh://git@example.com/org/repo.git',
      })
      expect(loaded['shared-mkt']?.installLocation).toBe(
        join(seed2, 'marketplaces', 'shared-mkt'),
      )

      const rawPrimary = readFileSync(knownFile, 'utf8')
      expect(rawPrimary).not.toContain('SUPERSECRET_SEED1')
    } finally {
      delete process.env.CLAUDE_CODE_PLUGIN_SEED_DIR
      rmSync(seed1, { recursive: true, force: true })
      rmSync(seed2, { recursive: true, force: true })
    }
  })
}
