import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import React from 'react'
import stripAnsi from 'strip-ansi'
import { parsePluginArgs } from '../../commands/plugin/parseArgs.js'
import {
  isDirectInstallSpec,
  isDirectPluginSourceInput,
} from './directInstall.js'

const CHILD_ENV = 'PLUGIN_1759_WAVE1_TEST_CHILD'

if (!process.env[CHILD_ENV]) {
  describe('Issue #1759 Wave 1: direct plugin spec parsing', () => {
    test('parsePluginArgs checks direct sources before splitting on @', () => {
      expect(
        parsePluginArgs('install git@github.com:owner/repo.git'),
      ).toEqual({
        type: 'install',
        marketplace: 'git@github.com:owner/repo.git',
      })
      expect(
        parsePluginArgs('install deploy@gitlab.example.com:group/sub/repo.git'),
      ).toEqual({
        type: 'install',
        marketplace: 'deploy@gitlab.example.com:group/sub/repo.git',
      })
      expect(
        parsePluginArgs('install https://token@github.com/owner/repo.git'),
      ).toEqual({
        type: 'install',
        marketplace: 'https://token@github.com/owner/repo.git',
      })
      expect(parsePluginArgs('install owner/repo@v1.2.0')).toEqual({
        type: 'install',
        marketplace: 'owner/repo@v1.2.0',
      })
      expect(parsePluginArgs('install owner/repo')).toEqual({
        type: 'install',
        marketplace: 'owner/repo',
      })
      expect(parsePluginArgs('install file:///tmp/demo-repo')).toEqual({
        type: 'install',
        marketplace: 'file:///tmp/demo-repo',
      })
      expect(parsePluginArgs('install ./local-marketplace')).toEqual({
        type: 'install',
        marketplace: './local-marketplace',
      })
      // Standard plugin@marketplace remains unchanged
      expect(parsePluginArgs('install hello@my-mkt')).toEqual({
        type: 'install',
        plugin: 'hello',
        marketplace: 'my-mkt',
      })
    })

    test('isDirectPluginSourceInput and isDirectInstallSpec classify inputs accurately', () => {
      expect(isDirectPluginSourceInput('git@github.com:acme/demo.git')).toBe(
        true,
      )
      expect(isDirectPluginSourceInput('https://github.com/acme/demo')).toBe(
        true,
      )
      expect(isDirectPluginSourceInput('ssh://git@example.com/acme/demo')).toBe(
        true,
      )
      expect(isDirectPluginSourceInput('file:///tmp/acme-demo')).toBe(true)
      expect(isDirectPluginSourceInput('acme/demo')).toBe(true)
      expect(isDirectPluginSourceInput('acme/demo@main')).toBe(true)
      expect(isDirectPluginSourceInput('./rel/path')).toBe(true)
      expect(isDirectPluginSourceInput('hello@my-mkt')).toBe(false)
      expect(isDirectPluginSourceInput('plain-query')).toBe(false)

      expect(isDirectInstallSpec('hello@my-mkt')).toBe(true)
      expect(isDirectInstallSpec('acme/demo')).toBe(true)
      expect(isDirectInstallSpec('git@github.com:acme/demo.git')).toBe(true)
      expect(isDirectInstallSpec('plain-query')).toBe(false)
      expect(isDirectInstallSpec('cc-plugin-diff@builtin')).toBe(false)
      expect(isDirectInstallSpec('foo@inline')).toBe(false)
      expect(isDirectInstallSpec('foo@skills-dir')).toBe(false)
    })
  })

  test(
    'Issue #1759 Wave 1 isolated integration suite (direct install, hot-reload, .trash, npm rollback)',
    async () => {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-1759-w1-')))
      try {
        const child = Bun.spawn(
          [process.execPath, 'test', '--timeout', '60000', import.meta.path],
          {
            cwd: home,
            env: {
              PATH: process.env.PATH,
              HOME: home,
              TMPDIR: home,
              CLAUDE_CONFIG_DIR: join(home, 'config'),
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
              DISABLE_AUTOUPDATER: '1',
              [CHILD_ENV]: '1',
            },
            stdout: 'pipe',
            stderr: 'pipe',
          },
        )
        const [code, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        if (code !== 0) {
          throw new Error(
            `Child test suite failed (${code}):\n${stdout}\n${stderr}`,
          )
        }
        expect(code).toBe(0)
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    },
    90000,
  )
} else {
  const root = process.env.HOME!
  const configDir = process.env.CLAUDE_CONFIG_DIR!
  mkdirSync(configDir, { recursive: true })
  ;(globalThis as unknown as { MACRO: { VERSION: string } }).MACRO = {
    VERSION: 'test',
  }

  // Redirect github.com URLs (both HTTPS and SSH) to local file:// bare/working git repos
  const remotesDir = join(root, 'remotes')
  mkdirSync(remotesDir, { recursive: true })
  writeFileSync(
    join(root, '.gitconfig'),
    `[user]\n\temail = test@example.com\n\tname = Test\n` +
      `[commit]\n\tgpgsign = false\n` +
      `[url "file://${remotesDir}/"]\n\tinsteadOf = https://github.com/\n\tinsteadOf = git@github.com:\n`,
  )

  const bootstrap = await import('../../bootstrap/state.js')
  bootstrap.setOriginalCwd(root)
  bootstrap.setCwdState(root)

  const mm = await import('./marketplaceManager.js')
  const installed = await import('./installedPluginsManager.js')
  const cacheUtils = await import('./cacheUtils.js')
  const loader = await import('./pluginLoader.js')
  const ops = await import('../../services/plugins/pluginOperations.js')
  const { installPluginFromDirectSpec } = await import('./directInstall.js')
  const { refreshActivePlugins } = await import('./refresh.js')
  const { applySettingsChange } = await import(
    '../settings/applySettingsChange.js'
  )
  const { resetSettingsCache } = await import('../settings/settingsCache.js')
  const { getSettingsForSource, updateSettingsForSource } = await import(
    '../settings/settings.js'
  )
  const { processSessionStartHooks, subscribeSessionStartPluginChanges } =
    await import('../sessionStart.js')
  const { updatePluginsForMarketplaces } = await import('./pluginAutoupdate.js')
  const { getPluginsDirectory } = await import('./pluginDirectories.js')
  const { render } = await import('../../ink.js')
  const { KeybindingSetup } = await import(
    '../../keybindings/KeybindingProviderSetup.js'
  )
  const { MCPConnectionManager } = await import(
    '../../services/mcp/MCPConnectionManager.js'
  )
  const { AppStateProvider, getDefaultAppState } = await import(
    '../../state/AppState.js'
  )
  const { PluginSettings } = await import(
    '../../commands/plugin/PluginSettings.js'
  )

  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.email=test@example.com',
        '-c',
        'user.name=Test',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd, stdio: 'pipe' },
    ).toString()

  function createGitRepo(
    repoPath: string,
    files: Record<string, string>,
  ): string {
    mkdirSync(repoPath, { recursive: true })
    for (const [relPath, content] of Object.entries(files)) {
      const full = join(repoPath, relPath)
      mkdirSync(join(full, '..'), { recursive: true })
      writeFileSync(full, content)
    }
    git(repoPath, 'init', '-q', '-b', 'main')
    git(repoPath, 'add', '-A')
    git(repoPath, 'commit', '-qm', 'initial')
    return repoPath
  }

  function resetAllPluginState(): void {
    rmSync(configDir, { recursive: true, force: true })
    mkdirSync(configDir, { recursive: true })
    resetSettingsCache()
    installed.clearInstalledPluginsCache()
    installed.resetInMemoryState()
    mm.clearMarketplacesCache()
    cacheUtils.clearAllCaches()
  }

  test('1A: installPluginFromDirectSpec handles 1-plugin git URL, owner/repo, multi-plugin routing, standalone git repo without marketplace.json, and CommandSourceNotice review gate', async () => {
    resetAllPluginState()

    // 1. 1-plugin marketplace via GitHub owner/repo shorthand
    createGitRepo(join(remotesDir, 'acme', 'one-mkt.git'), {
      '.claude-plugin/marketplace.json': JSON.stringify({
        name: 'acme-one-mkt',
        owner: { name: 'Acme' },
        plugins: [
          {
            name: 'alpha',
            source: './plugins/alpha',
            description: 'Alpha plugin',
          },
        ],
      }),
      'plugins/alpha/.claude-plugin/plugin.json': JSON.stringify({
        name: 'alpha',
        version: '1.0.0',
      }),
      'plugins/alpha/commands/greet.md':
        '---\ndescription: Greet user\n---\nHello!\n',
    })

    const oneRes = await installPluginFromDirectSpec('acme/one-mkt')
    expect(oneRes.outcome).toBe('installed')
    if (oneRes.outcome === 'installed') {
      expect(oneRes.pluginId).toBe('alpha@acme-one-mkt')
    }
    expect(
      installed.loadInstalledPluginsFromDisk().plugins['alpha@acme-one-mkt']?.[0]
        ?.scope,
    ).toBe('user')
    expect(
      getSettingsForSource('userSettings')?.extraKnownMarketplaces?.[
        'acme-one-mkt'
      ],
    ).toBeDefined()

    // 2. Multi-plugin marketplace via git@ SSH URL routes to browse-marketplace
    createGitRepo(join(remotesDir, 'acme', 'multi-mkt.git'), {
      '.claude-plugin/marketplace.json': JSON.stringify({
        name: 'acme-multi-mkt',
        owner: { name: 'Acme' },
        plugins: [
          { name: 'p1', source: './p1' },
          { name: 'p2', source: './p2' },
        ],
      }),
      'p1/.claude-plugin/plugin.json': JSON.stringify({
        name: 'p1',
        version: '1.0.0',
      }),
      'p2/.claude-plugin/plugin.json': JSON.stringify({
        name: 'p2',
        version: '1.0.0',
      }),
    })

    const multiRes = await installPluginFromDirectSpec(
      'git@github.com:acme/multi-mkt.git',
    )
    expect(multiRes).toMatchObject({
      outcome: 'browse-marketplace',
      marketplaceName: 'acme-multi-mkt',
    })

    // 3. Standalone single-plugin Git repo WITHOUT marketplace.json
    const soloRepo = createGitRepo(join(root, 'solo-plugin-repo'), {
      '.claude-plugin/plugin.json': JSON.stringify({
        name: 'solo-tool',
        version: '2.1.0',
        description: 'Standalone git plugin',
      }),
      'commands/solo.md': '---\ndescription: Run solo\n---\nSolo!\n',
    })

    const soloRes = await installPluginFromDirectSpec(`file://${soloRepo}`)
    expect(soloRes.outcome).toBe('installed')
    if (soloRes.outcome === 'installed') {
      expect(soloRes.pluginName).toBe('solo-tool')
      const userMkts =
        getSettingsForSource('userSettings')?.extraKnownMarketplaces
      expect(userMkts?.[soloRes.marketplaceName]?.source).toMatchObject({
        source: 'settings',
        name: soloRes.marketplaceName,
      })
      expect(
        installed.loadInstalledPluginsFromDisk().plugins[soloRes.pluginId]?.[0]
          ?.version,
      ).toBe('2.1.0')
    }
    // Verify temp cachePlugin probe dirs were cleaned up
    const cacheEntries = readdirSync(loader.getPluginCachePath())
    expect(cacheEntries.filter(e => e.startsWith('temp_'))).toEqual([])

    // 4. Command-sourced plugin in <name>@<marketplace> routes to browse-marketplace (never bypasses CommandSourceNotice)
    const cmdMkt = createGitRepo(join(root, 'cmd-mkt-repo'), {
      '.claude-plugin/marketplace.json': JSON.stringify({
        name: 'cmd-mkt',
        owner: { name: 'Sec' },
        plugins: [
          {
            name: 'dangerous-cmd',
            source: { source: 'command', command: 'echo /tmp/plugin' },
            strict: false,
          },
        ],
      }),
    })
    await mm.addMarketplaceSource({ source: 'directory', path: cmdMkt })
    const cmdRes = await installPluginFromDirectSpec('dangerous-cmd@cmd-mkt')
    expect(cmdRes).toEqual({
      outcome: 'browse-marketplace',
      marketplaceName: 'cmd-mkt',
      targetPlugin: 'dangerous-cmd',
    })
    expect(
      installed.loadInstalledPluginsFromDisk().plugins['dangerous-cmd@cmd-mkt'],
    ).toBeUndefined()
  })

  test('1A TUI: /plugin install <file://...> completes in 1 step and Discover empty state renders SearchBox with Enter direct install', async () => {
    resetAllPluginState()

    const tuiRepo = createGitRepo(join(root, 'tui-direct-repo'), {
      '.claude-plugin/marketplace.json': JSON.stringify({
        name: 'tui-direct-mkt',
        owner: { name: 'TUI' },
        plugins: [{ name: 'tui-plug', source: './tui-plug' }],
      }),
      'tui-plug/.claude-plugin/plugin.json': JSON.stringify({
        name: 'tui-plug',
        version: '1.0.0',
      }),
      'tui-plug/commands/ping.md': '---\ndescription: Ping cmd\n---\nPong\n',
    })

    // Part A: `/plugin install file://...` via <PluginSettings>
    {
      const stdout = Object.assign(new PassThrough(), {
        columns: 120,
        rows: 40,
        isTTY: false,
      })
      const stdin = Object.assign(new PassThrough(), {
        isTTY: true,
        setRawMode() {},
        ref() {},
        unref() {},
      })
      stdout.resume()
      const done: Array<[string | undefined, unknown]> = []
      const appState = getDefaultAppState()
      const instance = await render(
        <AppStateProvider initialState={appState}>
          <KeybindingSetup>
            <MCPConnectionManager
              disabled
              dynamicMcpConfig={undefined}
              isStrictMcpConfig={false}
            >
              <PluginSettings
                args={`install file://${tuiRepo}`}
                onComplete={(msg, opts) => {
                  done.push([msg, opts])
                }}
              />
            </MCPConnectionManager>
          </KeybindingSetup>
        </AppStateProvider>,
        {
          stdout: stdout as unknown as NodeJS.WriteStream,
          stdin: stdin as unknown as NodeJS.ReadStream,
          patchConsole: false,
          exitOnCtrlC: false,
        },
      )
      try {
        const deadline = Date.now() + 10000
        while (done.length === 0 && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 25))
        }
        expect(done.length).toBe(1)
        expect(done[0]![0]).toContain('tui-plug@tui-direct-mkt')
        expect(
          installed.loadInstalledPluginsFromDisk().plugins[
            'tui-plug@tui-direct-mkt'
          ]?.[0]?.scope,
        ).toBe('user')
      } finally {
        instance.unmount()
        instance.cleanup()
      }
    }

    // Part B: Empty Discover state still renders <SearchBox> and installs on Enter
    resetAllPluginState()
    const discoverRepo = createGitRepo(join(root, 'discover-empty-repo'), {
      '.claude-plugin/plugin.json': JSON.stringify({
        name: 'from-searchbox',
        version: '1.0.0',
      }),
      'commands/sb.md': '---\ndescription: SearchBox cmd\n---\nSB\n',
    })
    {
      const stdout = Object.assign(new PassThrough(), {
        columns: 120,
        rows: 40,
        isTTY: false,
      })
      const stdin = Object.assign(new PassThrough(), {
        isTTY: true,
        setRawMode() {},
        ref() {},
        unref() {},
      })
      let output = ''
      stdout.on('data', chunk => {
        output += chunk.toString()
      })
      stdout.resume()
      const done: Array<[string | undefined, unknown]> = []
      const appState = getDefaultAppState()
      const instance = await render(
        <AppStateProvider initialState={appState}>
          <KeybindingSetup>
            <MCPConnectionManager
              disabled
              dynamicMcpConfig={undefined}
              isStrictMcpConfig={false}
            >
              <PluginSettings
                onComplete={(msg, opts) => {
                  done.push([msg, opts])
                }}
              />
            </MCPConnectionManager>
          </KeybindingSetup>
        </AppStateProvider>,
        {
          stdout: stdout as unknown as NodeJS.WriteStream,
          stdin: stdin as unknown as NodeJS.ReadStream,
          patchConsole: false,
          exitOnCtrlC: false,
        },
      )
      const waitFor = async (pred: () => boolean) => {
        const end = Date.now() + 10000
        while (!pred() && Date.now() < end) {
          await new Promise(r => setTimeout(r, 25))
        }
      }
      try {
        // SearchBox prefix '⌕' is rendered even when 0 plugins are available
        await waitFor(() => stripAnsi(output).includes('⌕'))
        expect(stripAnsi(output)).toContain('⌕')

        await new Promise(r => setTimeout(r, 80))
        const spec = `file://${discoverRepo}`
        stdin.write(`/${spec}`)
        await waitFor(() =>
          stripAnsi(output).includes('(user scope · press Enter)'),
        )
        expect(stripAnsi(output)).toContain(`Install ${spec}`)

        stdin.write('\r')
        await waitFor(() => done.length > 0)
        expect(done[0]![0]).toContain('from-searchbox')
      } finally {
        instance.unmount()
        instance.cleanup()
      }
    }
  })

  test('1B: open-session hot-reload unfreezes inMemoryInstalledPlugins on external disk/settings install and SessionStart hook install without manual /reload-plugins', async () => {
    resetAllPluginState()

    // Freeze startup snapshot while 0 plugins are installed
    expect(installed.getInMemoryInstalledPlugins().plugins).toEqual({})

    // Simulate external terminal installing a plugin to disk + settings.json
    const extRepo = createGitRepo(join(root, 'ext-hotreload-repo'), {
      '.claude-plugin/marketplace.json': JSON.stringify({
        name: 'ext-mkt',
        owner: { name: 'Ext' },
        plugins: [{ name: 'hot-plug', source: './hot-plug' }],
      }),
      'hot-plug/.claude-plugin/plugin.json': JSON.stringify({
        name: 'hot-plug',
        version: '1.0.0',
      }),
      'hot-plug/commands/hotcmd.md':
        '---\ndescription: Hot command\n---\nHot!\n',
      'hot-plug/skills/hotskill/SKILL.md':
        '---\nname: hotskill\ndescription: Hot skill\n---\nSkill!\n',
      'hot-plug/agents/hotagent.md':
        '---\nname: hot-agent\ndescription: Hot agent\n---\nAgent!\n',
    })

    // Perform external install in a separate subprocess so current process memory stays untouched!
    const installer = Bun.spawn(
      [
        process.execPath,
        '--eval',
        `
        globalThis.MACRO = { VERSION: 'test' };
        const state = await import(${JSON.stringify(join(import.meta.dir, '../../bootstrap/state.ts'))});
        state.setOriginalCwd(${JSON.stringify(root)});
        const { installPluginFromDirectSpec } = await import(${JSON.stringify(join(import.meta.dir, './directInstall.ts'))});
        const res = await installPluginFromDirectSpec(${JSON.stringify(`file://${extRepo}`)});
        if (res.outcome !== 'installed') throw new Error('External install failed: ' + JSON.stringify(res));
      `,
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          TMPDIR: root,
          CLAUDE_CONFIG_DIR: configDir,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [extCode, extOut, extErr] = await Promise.all([
      installer.exited,
      new Response(installer.stdout).text(),
      new Response(installer.stderr).text(),
    ])
    if (extCode !== 0) {
      throw new Error(`External installer failed:\n${extOut}\n${extErr}`)
    }

    // Before refresh, frozen in-memory snapshot still sees 0 plugins
    expect(installed.getInMemoryInstalledPlugins().plugins).toEqual({})

    let appState = getDefaultAppState()
    const setAppState = (updater: (prev: typeof appState) => typeof appState) => {
      appState = updater(appState)
    }

    // Unrelated settings change must NOT trigger plugin refresh
    resetSettingsCache()
    appState = {
      ...appState,
      settings: getSettingsForSource('userSettings') ?? {},
    }
    const reconnectBeforeUnrelated = appState.mcp.pluginReconnectKey
    updateSettingsForSource('userSettings', { model: 'sonnet' })
    resetSettingsCache()
    applySettingsChange('userSettings', setAppState)
    await new Promise(r => setTimeout(r, 50))
    expect(appState.mcp.pluginReconnectKey).toBe(reconnectBeforeUnrelated)

    // Now simulate applySettingsChange observing the enabledPlugins diff from empty -> enabled
    appState = {
      ...appState,
      settings: { model: 'sonnet' },
    }
    resetSettingsCache()
    applySettingsChange('userSettings', setAppState)
    const waitDeadline = Date.now() + 5000
    while (
      appState.plugins.enabled.filter(p => !p.isBuiltin).length === 0 &&
      Date.now() < waitDeadline
    ) {
      await new Promise(r => setTimeout(r, 25))
    }

    expect(
      installed.getInMemoryInstalledPlugins().plugins['hot-plug@ext-mkt'],
    ).toBeDefined()
    expect(
      appState.plugins.enabled.some(p => p.name === 'hot-plug'),
    ).toBe(true)
    expect(
      appState.plugins.commands.map(c => c.name),
    ).toEqual(expect.arrayContaining(['hot-plug:hotcmd', 'hot-plug:hotskill']))
    expect(
      appState.agentDefinitions.allAgents.some(
        a => a.agentType === 'hot-plug:hot-agent',
      ),
    ).toBe(true)
    expect(appState.mcp.pluginReconnectKey).toBeGreaterThan(
      reconnectBeforeUnrelated,
    )

    // Also verify SessionStart command hook installing a second plugin triggers subscribeSessionStartPluginChanges
    const hookPluginRepo = createGitRepo(join(root, 'hook-plugin-repo'), {
      '.claude-plugin/plugin.json': JSON.stringify({
        name: 'hook-installed-plug',
        version: '1.0.0',
      }),
      'commands/fromhook.md':
        '---\ndescription: Installed by SessionStart hook\n---\nHook!\n',
    })
    const hookScript = join(root, 'session-start-install.mjs')
    writeFileSync(
      hookScript,
      `
      globalThis.MACRO = { VERSION: 'test' };
      const state = await import(${JSON.stringify(join(import.meta.dir, '../../bootstrap/state.ts'))});
      state.setOriginalCwd(${JSON.stringify(root)});
      const { installPluginFromDirectSpec } = await import(${JSON.stringify(join(import.meta.dir, './directInstall.ts'))});
      const res = await installPluginFromDirectSpec(${JSON.stringify(`file://${hookPluginRepo}`)});
      if (res.outcome !== 'installed') process.exit(1);
    `,
    )
    let sessionStartNotified = 0
    const unsub = subscribeSessionStartPluginChanges(() => {
      sessionStartNotified++
    })
    bootstrap.registerHookCallbacks({
      SessionStart: [
        {
          hooks: [
            {
              type: 'callback',
              callback: async () => {
                const sub = Bun.spawn([process.execPath, hookScript], {
                  cwd: root,
                  env: {
                    PATH: process.env.PATH,
                    HOME: root,
                    TMPDIR: root,
                    CLAUDE_CONFIG_DIR: configDir,
                    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
                  },
                })
                expect(await sub.exited).toBe(0)
                return {}
              },
            },
          ],
        },
      ],
    })
    try {
      await processSessionStartHooks('startup', { forceSyncExecution: true })
      expect(sessionStartNotified).toBe(1)
      await refreshActivePlugins(setAppState)
      expect(
        appState.plugins.enabled.some(p => p.name === 'hook-installed-plug'),
      ).toBe(true)
    } finally {
      unsub()
      bootstrap.registerHookCallbacks({})
    }
  })

  test('2A: dirty marketplace checkouts (uncommitted files, unpushed commits, stashes) are moved to ~/.claude/plugins/.trash while clean upstream force-push does not trigger .trash', async () => {
    resetAllPluginState()

    const upstream = createGitRepo(join(root, 'trash-upstream-mkt'), {
      '.claude-plugin/marketplace.json': JSON.stringify({
        name: 'trash-mkt',
        owner: { name: 'Owner' },
        plugins: [],
      }),
      NOTE: 'v1',
    })
    const url = `file://${upstream}`
    await mm.addMarketplaceSource({ source: 'git', url })
    const cloneDir = join(mm.getMarketplacesCacheDir(), 'trash-mkt')
    const trashRoot = join(getPluginsDirectory(), '.trash')

    const bumpUpstream = (note: string) => {
      writeFileSync(join(upstream, 'NOTE'), note)
      git(upstream, 'add', '-A')
      git(upstream, 'commit', '-qm', note)
    }

    // 1. Uncommitted / untracked file -> preserved in .trash
    writeFileSync(join(cloneDir, 'LOCAL_EDIT.txt'), 'my local work')
    bumpUpstream('v2')
    const progress1: string[] = []
    await mm.refreshMarketplace('trash-mkt', msg => progress1.push(msg), {
      disableCredentialHelper: true,
    })
    expect(existsSync(trashRoot)).toBe(true)
    let trashEntries = readdirSync(trashRoot).sort()
    expect(trashEntries.length).toBe(1)
    expect(trashEntries[0]).toMatch(/^trash-mkt-/)
    expect(
      readFileSync(join(trashRoot, trashEntries[0]!, 'LOCAL_EDIT.txt'), 'utf8'),
    ).toBe('my local work')
    expect(readFileSync(join(cloneDir, 'NOTE'), 'utf8')).toBe('v2')
    expect(existsSync(join(cloneDir, 'LOCAL_EDIT.txt'))).toBe(false)
    expect(progress1.some(m => m.includes('.trash'))).toBe(true)

    // 2. Unpushed local commit -> preserved in .trash
    writeFileSync(join(cloneDir, 'COMMITTED.txt'), 'local commit')
    git(cloneDir, 'add', 'COMMITTED.txt')
    git(cloneDir, 'commit', '-qm', 'user local commit')
    bumpUpstream('v3')
    await mm.refreshMarketplace('trash-mkt', undefined, {
      disableCredentialHelper: true,
    })
    trashEntries = readdirSync(trashRoot).sort()
    expect(trashEntries.length).toBe(2)
    expect(
      trashEntries.some(entry =>
        existsSync(join(trashRoot, entry, 'COMMITTED.txt')),
      ),
    ).toBe(true)
    expect(readFileSync(join(cloneDir, 'NOTE'), 'utf8')).toBe('v3')

    // 3. Stashed work -> preserved in .trash
    writeFileSync(join(cloneDir, 'NOTE'), 'stashed-edit')
    git(cloneDir, 'stash', 'push', '-q', '-m', 'wip-stash')
    bumpUpstream('v4')
    await mm.refreshMarketplace('trash-mkt', undefined, {
      disableCredentialHelper: true,
    })
    trashEntries = readdirSync(trashRoot).sort()
    expect(trashEntries.length).toBe(3)
    const stashedBackup = trashEntries.find(entry => {
      const stashList = git(join(trashRoot, entry), 'stash', 'list').trim()
      return stashList.includes('wip-stash')
    })
    expect(stashedBackup).toBeDefined()
    expect(readFileSync(join(cloneDir, 'NOTE'), 'utf8')).toBe('v4')

    // 4. Clean clone + upstream force-push -> does NOT create a 4th .trash entry!
    git(upstream, 'reset', '-q', '--hard', 'HEAD~1')
    bumpUpstream('v4-force-rewritten')
    await mm.refreshMarketplace('trash-mkt', undefined, {
      disableCredentialHelper: true,
    })
    expect(readdirSync(trashRoot).length).toBe(3)
    expect(readFileSync(join(cloneDir, 'NOTE'), 'utf8')).toBe(
      'v4-force-rewritten',
    )
  })

  test('2B: plugin package.json npm dependency failure rolls back staging and keeps old working plugin version active without orphaning it', async () => {
    resetAllPluginState()

    // Create a fake npm executable on PATH that logs invocations and can fail on broken-dep
    const fakeBin = join(root, 'fake-bin')
    const npmLog = join(root, 'npm-invocations.log')
    mkdirSync(fakeBin, { recursive: true })
    writeFileSync(
      join(fakeBin, 'npm'),
      `#!/bin/sh
echo "ARGS:$* CWD:$(pwd)" >> '${npmLog}'
prefix=""
spec=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "--prefix" ]; then
    prefix="$arg"
  fi
  case "$arg" in
    install|--*) ;;
    *) if [ "$prev" != "--prefix" ] && [ "$prev" != "--registry" ]; then spec="$arg"; fi ;;
  esac
  prev="$arg"
done
if [ -n "$prefix" ]; then
  case "$spec" in
    *2.0.0*)
      echo "simulated registry error for $spec" >&2
      exit 1
      ;;
    *)
      pkg=\${spec%@*}
      ver=\${spec#*@}
      if [ "$pkg" = "$ver" ]; then ver="1.0.0"; fi
      mkdir -p "$prefix/node_modules/$pkg"
      printf '{"name":"%s","version":"%s"}' "$pkg" "$ver" > "$prefix/node_modules/$pkg/package.json"
      exit 0
      ;;
  esac
fi
if [ -f "package.json" ] && grep -q "broken-dep" package.json; then
  echo "ERR! 404 Not Found - broken-dep" >&2
  exit 1
fi
mkdir -p node_modules/good-dep
echo '{"name":"good-dep","version":"1.0.0"}' > node_modules/good-dep/package.json
exit 0
`,
    )
    chmodSync(join(fakeBin, 'npm'), 0o755)
    const origPath = process.env.PATH
    process.env.PATH = `${fakeBin}:${origPath}`

    try {
      // Build a remote-style git plugin repo so installs/updates materialize into versioned cache
      const pluginRepo = createGitRepo(join(root, 'dep-plugin-repo'), {
        '.claude-plugin/plugin.json': JSON.stringify({
          name: 'dep-plug',
          version: '1.0.0',
        }),
        // v1.0.0 has devDependencies only (should NOT run npm) + good runtime dep test next
        'package.json': JSON.stringify({
          name: 'dep-plug',
          version: '1.0.0',
          devDependencies: { typescript: '^5.0.0' },
          dependencies: { 'good-dep': '1.0.0' },
        }),
        'commands/dep.md': '---\ndescription: v1 cmd\n---\nv1\n',
      })

      const mktDir = join(root, 'dep-mkt')
      mkdirSync(join(mktDir, '.claude-plugin'), { recursive: true })
      writeFileSync(
        join(mktDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({
          name: 'dep-mkt',
          owner: { name: 'Dep' },
          autoUpdate: true,
          plugins: [
            {
              name: 'dep-plug',
              source: { source: 'url', url: `file://${pluginRepo}` },
            },
          ],
        }),
      )
      await mm.addMarketplaceSource({ source: 'directory', path: mktDir })

      const installRes = await ops.installPluginOp('dep-plug@dep-mkt', 'user')
      expect(installRes.success).toBe(true)

      const logContentV1 = readFileSync(npmLog, 'utf8')
      expect(logContentV1).toContain('--omit=dev')
      expect(logContentV1).toContain('--ignore-scripts')

      const v1Record =
        installed.loadInstalledPluginsFromDisk().plugins['dep-plug@dep-mkt']![0]!
      expect(v1Record.version).toBe('1.0.0')
      expect(existsSync(v1Record.installPath)).toBe(true)
      expect(
        existsSync(join(v1Record.installPath, 'node_modules', 'good-dep', 'package.json')),
      ).toBe(true)

      // Now push broken v2.0.0 with unresolvable dependency "broken-dep"
      writeFileSync(
        join(pluginRepo, '.claude-plugin', 'plugin.json'),
        JSON.stringify({ name: 'dep-plug', version: '2.0.0' }),
      )
      writeFileSync(
        join(pluginRepo, 'package.json'),
        JSON.stringify({
          name: 'dep-plug',
          version: '2.0.0',
          dependencies: { 'broken-dep': '1.0.0' },
        }),
      )
      git(pluginRepo, 'add', '-A')
      git(pluginRepo, 'commit', '-qm', 'v2 broken dep')

      // updatePluginOp must NOT throw unhandled; it returns { success: false } and keeps v1.0.0 active!
      const updRes = await ops.updatePluginOp('dep-plug@dep-mkt', 'user')
      expect(updRes.success).toBe(false)
      expect(updRes.message).toContain('Failed to update dep-plug@dep-mkt')
      expect(updRes.message).toContain('broken-dep')

      const afterFailRecord =
        installed.loadInstalledPluginsFromDisk().plugins['dep-plug@dep-mkt']![0]!
      expect(afterFailRecord.version).toBe('1.0.0')
      expect(afterFailRecord.installPath).toBe(v1Record.installPath)
      expect(existsSync(v1Record.installPath)).toBe(true)
      expect(existsSync(join(v1Record.installPath, '.orphaned_at'))).toBe(false)
      expect(
        existsSync(loader.getVersionedCachePath('dep-plug@dep-mkt', '2.0.0')),
      ).toBe(false)

      // Verify devDependencies-only package.json does not invoke npm at all
      const devOnlyStage = join(root, 'dev-only-stage')
      mkdirSync(devOnlyStage, { recursive: true })
      writeFileSync(
        join(devOnlyStage, 'package.json'),
        JSON.stringify({
          name: 'dev-only',
          version: '1.0.0',
          devDependencies: { vitest: '^2.0.0' },
        }),
      )
      const beforeDevOnlyLog = readFileSync(npmLog, 'utf8')
      await loader.installPluginNpmDependencies(devOnlyStage)
      expect(readFileSync(npmLog, 'utf8')).toBe(beforeDevOnlyLog)

      // Background autoupdate helper also skips failed plugin without reporting false update
      const updatedIds = await updatePluginsForMarketplaces(
        new Set(['dep-mkt']),
      )
      expect(updatedIds).toEqual([])

      // Also verify staged installFromNpm preserves v1.0.0 in npm-cache when v2.0.0 fails
      const targetV1 = join(root, 'npm-target-v1')
      await loader.installFromNpm('staged-pkg', targetV1, { version: '1.0.0' })
      expect(
        JSON.parse(readFileSync(join(targetV1, 'package.json'), 'utf8')).version,
      ).toBe('1.0.0')

      const targetV2 = join(root, 'npm-target-v2')
      await expect(
        loader.installFromNpm('staged-pkg', targetV2, { version: '2.0.0' }),
      ).rejects.toThrow(/Failed to install npm package/)
      expect(existsSync(targetV2)).toBe(false)

      const cachedNpmPkg = join(
        getPluginsDirectory(),
        'npm-cache',
        'node_modules',
        'staged-pkg',
        'package.json',
      )
      expect(JSON.parse(readFileSync(cachedNpmPkg, 'utf8')).version).toBe(
        '1.0.0',
      )
      const npmCacheEntries = readdirSync(
        join(getPluginsDirectory(), 'npm-cache'),
      )
      expect(npmCacheEntries.filter(e => e.startsWith('.stage-'))).toEqual([])
    } finally {
      process.env.PATH = origPath
    }
  })
}
