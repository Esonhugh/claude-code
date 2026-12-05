import { expect, test } from 'bun:test'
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

if (!process.env.PLUGIN_DIRECTORY_TEST_CHILD) {
  test('anthropic-plugin-directory state, policy, v2 cache, and name reservation (#1674)', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-dir-test-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, '.claude'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          PLUGIN_DIRECTORY_TEST_CHILD: '1',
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
        console.error(stdout, stderr)
      }
      expect(code).toBe(0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 60000)
} else {
  ;(globalThis as Record<string, unknown>).MACRO = { VERSION: 'test' }
  const { mock } = await import('bun:test')

  let policySettings: Record<string, unknown> = {}
  const settingsModule = await import('../../utils/settings/settings.js')
  const origGetSettingsForSource = settingsModule.getSettingsForSource
  mock.module('../../utils/settings/settings.js', () => ({
    ...settingsModule,
    getSettingsForSource: (source: string) =>
      source === 'policySettings'
        ? policySettings
        : origGetSettingsForSource(source as any),
  }))

  const pd = await import('./pluginDirectory.js')
  const { validateOfficialNameSource } = await import('./schemas.js')
  const {
    areSourcesEqual,
    formatSourceForDisplay,
    isSourceAllowedByPolicy,
    isSourceInBlocklist,
  } = await import('./marketplaceHelpers.js')

  test('validateOfficialNameSource reserves anthropic-plugin-directory for pluginDirectory source only', () => {
    expect(
      validateOfficialNameSource('anthropic-plugin-directory', {
        source: 'pluginDirectory',
      }),
    ).toBeNull()
    expect(
      validateOfficialNameSource('anthropic-plugin-directory', {
        source: 'github',
        repo: 'anthropics/claude-plugins-official',
      }),
    ).toContain('reserved')
    expect(
      validateOfficialNameSource('anthropic-plugin-directory', {
        source: 'url',
        url: 'https://example.com/fake.git',
      }),
    ).toContain('reserved')
  })

  test('marketplaceHelpers recognizes pluginDirectory across equality, blocklist, display, and policy checks', () => {
    expect(
      areSourcesEqual(pd.PLUGIN_DIRECTORY_SOURCE, pd.PLUGIN_DIRECTORY_SOURCE),
    ).toBe(true)
    expect(formatSourceForDisplay(pd.PLUGIN_DIRECTORY_SOURCE)).toBe(
      'pluginDirectory',
    )

    policySettings = {}
    expect(isSourceAllowedByPolicy(pd.PLUGIN_DIRECTORY_SOURCE)).toBe(true)
    expect(isSourceInBlocklist(pd.PLUGIN_DIRECTORY_SOURCE)).toBe(false)

    policySettings = { blockedMarketplaces: [pd.PLUGIN_DIRECTORY_SOURCE] }
    expect(isSourceInBlocklist(pd.PLUGIN_DIRECTORY_SOURCE)).toBe(true)
    expect(isSourceAllowedByPolicy(pd.PLUGIN_DIRECTORY_SOURCE)).toBe(false)

    policySettings = {
      strictKnownMarketplaces: [{ source: 'github', repo: 'a/b' }],
    }
    expect(isSourceAllowedByPolicy(pd.PLUGIN_DIRECTORY_SOURCE)).toBe(false)

    policySettings = { strictKnownMarketplaces: [pd.PLUGIN_DIRECTORY_SOURCE] }
    expect(isSourceAllowedByPolicy(pd.PLUGIN_DIRECTORY_SOURCE)).toBe(true)
  })

  test('prefs toggle and 4 list states match official 2.1.337', async () => {
    policySettings = {}
    expect(await pd.isPluginDirectoryEnabled()).toBe(true)
    expect(await pd.getPluginDirectoryListStatus()).toBe('on')
    expect(pd.formatPluginDirectoryListLines('on')).toEqual([
      '  ❯ anthropic-plugin-directory',
      '    Source: Built in (Anthropic Directory)',
    ])

    expect(await pd.setPluginDirectoryEnabled(false)).toEqual({
      alreadyInState: false,
    })
    expect(
      readFileSync(pd.getPluginDirectoryPrefsPath(), 'utf-8'),
    ).toBe('{"enabled":false}')
    expect(await pd.getPluginDirectoryListStatus()).toBe('off')
    expect(pd.formatPluginDirectoryListLines('off')).toEqual([
      '  ❯ anthropic-plugin-directory',
      '    Source: Built in (Anthropic Directory) — off',
      '    Turn it back on: claude plugin marketplace add anthropic-plugin-directory',
    ])

    policySettings = { blockedMarketplaces: [pd.PLUGIN_DIRECTORY_SOURCE] }
    expect(await pd.getPluginDirectoryListStatus()).toBe('blocked')
    expect(pd.formatPluginDirectoryListLines('blocked')).toEqual([
      '  ❯ anthropic-plugin-directory',
      '    Source: Built in (Anthropic Directory) — blocked by your organization',
    ])

    policySettings = {
      enabledPlugins: { 'superpowers@anthropic-plugin-directory': false },
    }
    expect(await pd.setPluginDirectoryEnabled(true)).toEqual({
      alreadyInState: false,
    })
    expect(await pd.setPluginDirectoryEnabled(true)).toEqual({
      alreadyInState: true,
    })
    expect(await pd.getPluginDirectoryListStatus()).toBe('some-hidden')
    expect(pd.formatPluginDirectoryListLines('some-hidden')).toEqual([
      '  ❯ anthropic-plugin-directory',
      "    Source: Built in (Anthropic Directory) — some plugins hidden by your organization's policy",
    ])
  })

  test('readCachedPluginDirectoryCatalog parses v2 cache offline and honors enabled/policy', async () => {
    policySettings = {}
    expect(await pd.readCachedPluginDirectoryCatalog()).toBeNull()

    const cachePath = pd.getPluginDirectoryCachePath()
    mkdirSync(join(process.env.CLAUDE_CONFIG_DIR!, 'plugins'), {
      recursive: true,
    })
    const commitA = '22f0b463e7a5e579904dd6211a520321035526f7'
    const commitB = '0222014ee4c005916dd3662a736fa3d0409b89ab'
    writeFileSync(
      cachePath,
      JSON.stringify({
        schemaVersion: 2,
        fetchedAt: '2026-12-05T00:00:00Z',
        entryNames: {
          plugin_1: 'superpowers',
          plugin_2: 'frontend-design',
        },
        listings: [
          {
            id: 'plugin_1',
            name: 'Superpowers',
            summary: 'Core skills',
            release: { version: '7.0.2' },
            source: {
              type: 'directory',
              repository: {
                url: 'https://github.com/obra/superpowers',
                reviewed_commit: commitA,
              },
            },
          },
          {
            id: 'plugin_2',
            name: 'frontend-design',
            summary: 'UI/UX',
            release: { version: '1.1.1' },
            source: {
              type: 'directory',
              repository: {
                url: 'https://github.com/anthropics/claude-plugins-official',
                path: 'plugins/frontend-design',
                reviewed_commit: commitB,
              },
            },
          },
        ],
      }),
    )

    const catalog = await pd.readCachedPluginDirectoryCatalog()
    expect(catalog).toEqual({
      name: 'anthropic-plugin-directory',
      owner: { name: 'Anthropic' },
      plugins: [
        {
          name: 'superpowers',
          description: 'Core skills',
          version: '7.0.2',
          strict: true,
          source: {
            source: 'url',
            url: 'https://github.com/obra/superpowers.git',
            sha: commitA,
          },
        },
        {
          name: 'frontend-design',
          description: 'UI/UX',
          version: '1.1.1',
          strict: true,
          source: {
            source: 'git-subdir',
            url: 'https://github.com/anthropics/claude-plugins-official',
            path: 'plugins/frontend-design',
            sha: commitB,
          },
        },
      ],
    })

    // Hides policy-blocked individual plugins
    policySettings = {
      enabledPlugins: { 'superpowers@anthropic-plugin-directory': false },
    }
    const filtered = await pd.readCachedPluginDirectoryCatalog()
    expect(filtered?.plugins.map(p => p.name)).toEqual(['frontend-design'])

    // Returns null when directory is off, unless includeOff is set (for installed plugins)
    policySettings = {}
    await pd.setPluginDirectoryEnabled(false)
    expect(await pd.readCachedPluginDirectoryCatalog()).toBeNull()
    const whileOff = await pd.readCachedPluginDirectoryCatalog({
      includeOff: true,
    })
    expect(whileOff?.plugins.map(p => p.name)).toEqual([
      'superpowers',
      'frontend-design',
    ])

    // Policy block overrides includeOff
    policySettings = { blockedMarketplaces: [pd.PLUGIN_DIRECTORY_SOURCE] }
    expect(
      await pd.readCachedPluginDirectoryCatalog({ includeOff: true }),
    ).toBeNull()
  })

  test('CLI handlers toggle directory prefs, list offline, update-unavailable, and expose cached --available', async () => {
    policySettings = {}
    await pd.setPluginDirectoryEnabled(true)

    const state = await import('../../bootstrap/state.js')
    state.setOriginalCwd(process.env.HOME!)
    state.setCwdState(process.env.HOME!)

    // Prevent getInstallCounts() from waiting on a 10s GitHub HTTP timeout in offline tests
    mkdirSync(join(process.env.CLAUDE_CONFIG_DIR!, 'plugins'), {
      recursive: true,
    })
    writeFileSync(
      join(process.env.CLAUDE_CONFIG_DIR!, 'plugins', 'install-counts-cache.json'),
      JSON.stringify({
        version: 1,
        fetchedAt: new Date().toISOString(),
        counts: [],
      }),
    )

    const { spyOn } = await import('bun:test')
    const handlers = await import('../../cli/handlers/plugins.js')
    const ops = await import('../../services/plugins/pluginOperations.js')
    const SENTINEL = Symbol('exit')

    async function runHandler(fn: () => Promise<void>) {
      let out = ''
      let err = ''
      let code: number | undefined
      const writeSpy = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
        if (code === undefined) out += chunk
        return true
      }) as typeof process.stdout.write)
      const logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        if (code === undefined) out += `${args.join(' ')}\n`
      })
      const errSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
        if (code === undefined) err += `${args.join(' ')}\n`
      })
      const exitSpy = spyOn(process, 'exit').mockImplementation(((c: number) => {
        if (code === undefined) code = c
        throw SENTINEL
      }) as typeof process.exit)
      try {
        await fn()
      } catch (e) {
        if (e !== SENTINEL) throw e
      } finally {
        writeSpy.mockRestore()
        logSpy.mockRestore()
        errSpy.mockRestore()
        exitSpy.mockRestore()
      }
      return { code, out, err }
    }

    const listOn = await runHandler(() => handlers.marketplaceListHandler({}))
    expect(listOn).toEqual({
      code: 0,
      err: '',
      out: 'Configured marketplaces:\n\n  ❯ anthropic-plugin-directory\n    Source: Built in (Anthropic Directory)\n\n',
    })
    const listJson = await runHandler(() => handlers.marketplaceListHandler({ json: true }))
    expect(listJson).toEqual({ code: 0, err: '', out: '[]\n' })

    const rem = await runHandler(() =>
      handlers.marketplaceRemoveHandler('anthropic-plugin-directory', {}),
    )
    expect(rem).toEqual({
      code: 0,
      err: '',
      out: '✔ Anthropic Directory is off. Plugins you installed from it stay installed and keep updating. Turn it back on: claude plugin marketplace add anthropic-plugin-directory\n',
    })

    const listOff = await runHandler(() => handlers.marketplaceListHandler({}))
    expect(listOff.out).toContain('Source: Built in (Anthropic Directory) — off')
    expect(listOff.out).toContain(
      'Turn it back on: claude plugin marketplace add anthropic-plugin-directory',
    )

    // Lookup while off produces official off message
    await expect(
      ops.installPluginOp('superpowers@anthropic-plugin-directory', 'user'),
    ).rejects.toThrow(
      'Could not look up "superpowers": the Anthropic Directory is off. Turn it on: claude plugin marketplace add anthropic-plugin-directory',
    )

    const addBack = await runHandler(() =>
      handlers.marketplaceAddHandler('anthropic-plugin-directory', {}),
    )
    expect(addBack).toEqual({
      code: 0,
      err: '',
      out: '✔ Anthropic Directory is on. Its plugins are back in /plugin → Discover.\n',
    })
    const addAlready = await runHandler(() =>
      handlers.marketplaceAddHandler('anthropic-plugin-directory', {}),
    )
    expect(addAlready).toEqual({
      code: 0,
      err: '',
      out: '✔ Anthropic Directory is already on\n',
    })

    const upd = await runHandler(() =>
      handlers.marketplaceUpdateHandler('anthropic-plugin-directory', {}),
    )
    expect(upd.code).toBe(1)
    expect(upd.out).toBe('Updating marketplace: anthropic-plugin-directory...\n')
    expect(upd.err).toContain(pd.PLUGIN_DIRECTORY_UNAVAILABLE_MESSAGE)

    // plugin list --available --json surfaces cached v2 entries offline
    const avail = await runHandler(() =>
      handlers.pluginListHandler({ json: true, available: true }),
    )
    expect(avail.code).toBe(0)
    const parsedAvail = JSON.parse(avail.out)
    expect(
      parsedAvail.available.some(
        (item: { pluginId: string }) =>
          item.pluginId === 'superpowers@anthropic-plugin-directory',
      ),
    ).toBe(true)

    // Remove cache file -> lookup throws unavailable message; blocked policy -> blocked message
    rmSync(pd.getPluginDirectoryCachePath(), { force: true })
    await expect(
      ops.installPluginOp('superpowers@anthropic-plugin-directory', 'user'),
    ).rejects.toThrow(
      `Could not look up "superpowers". ${pd.PLUGIN_DIRECTORY_UNAVAILABLE_MESSAGE}`,
    )

    policySettings = { blockedMarketplaces: [pd.PLUGIN_DIRECTORY_SOURCE] }
    const addBlocked = await runHandler(() =>
      handlers.marketplaceAddHandler('anthropic-plugin-directory', {}),
    )
    expect(addBlocked.code).toBe(1)
    expect(addBlocked.err).toContain('blocked by your organization')
  })
}
