import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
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
import type { ComponentType, ReactNode } from 'react'

// Marketplace and settings state live under process-wide HOME/config paths, so
// all cases run in an isolated child process owning HOME, config, and git config.
if (!process.env.MARKETPLACE_DECLARATION_REFUSAL_CHILD) {
  test('plugin marketplace add declaration refusal matrix, managed policy, cache safety, and UI', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'mkt-decl-refusal-')))
    const projectDir = join(home, 'project')
    const binDir = join(home, 'bin')
    const remotesDir = join(home, 'remotes')
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(binDir, { recursive: true })
    mkdirSync(remotesDir, { recursive: true })
    // GitHub source tests must never touch the network: ssh fails fast and
    // github.com URLs rewrite to local repositories under remotesDir.
    writeFileSync(join(binDir, 'ssh'), '#!/bin/sh\nexit 255\n')
    chmodSync(join(binDir, 'ssh'), 0o755)
    writeFileSync(
      join(home, '.gitconfig'),
      `[url "file://${remotesDir}/"]\n\tinsteadOf = https://github.com/\n\tinsteadOf = git@github.com:\n`,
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
          ANTHROPIC_API_KEY: 'sk-ant-test-placeholder',
          MARKETPLACE_DECLARATION_REFUSAL_CHILD: '1',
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
      expect(stderr).toMatch(/(?:^|\n) 18 pass(?:\n|$)/)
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
  ;(globalThis as Record<string, unknown>).MACRO = { VERSION: 'test' }

  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(projectDir)
  state.setCwdState(projectDir)

  const React = await import('react')
  const { default: stripAnsi } = await import('strip-ansi')
  const { render } = await import('../../ink.js')
  const { KeybindingSetup } = await import(
    '../../keybindings/KeybindingProviderSetup.js'
  )
  const { AppStateProvider, getDefaultAppState } = await import(
    '../../state/AppState.js'
  )
  const { AddMarketplace } = await import(
    '../../commands/plugin/AddMarketplace.js'
  )
  const { marketplaceAddHandler } = await import('../../cli/handlers/plugins.js')
  const { clearAllCaches } = await import('./cacheUtils.js')
  const mm = await import('./marketplaceManager.js')
  const { reconcileMarketplaces } = await import('./reconciler.js')
  const { resetTrustDialogAcceptedCacheForTesting } = await import(
    '../config.js'
  )
  const { getManagedFilePath, getManagedSettingsDropInDir } = await import(
    '../settings/managedPath.js'
  )
  const { clearMdmSettingsCache } = await import('../settings/mdm/settings.js')
  const { getSettingsForSource } = await import('../settings/settings.js')
  const { resetSettingsCache } = await import('../settings/settingsCache.js')
  const { SettingsSchema } = await import('../settings/types.js')

  const previousManagedPath = getManagedFilePath.cache.get(undefined)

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
          owner: { name: 'local' },
          plugins: [{ name: pluginName, source: `./${pluginName}` }],
        },
        null,
        2,
      ),
    )
    mkdirSync(join(dir, pluginName), { recursive: true })
  }

  const dirA = join(root, 'dir-a')
  const dirB = join(root, 'dir-b')
  const dirFile = join(root, 'dir-file')
  makeLocalMarketplace(dirA, 'demo', 'plugin-a')
  makeLocalMarketplace(dirB, 'demo', 'plugin-b')
  makeLocalMarketplace(dirFile, 'demo', 'plugin-file')
  const fileA = join(dirFile, '.claude-plugin', 'marketplace.json')

  const receivedHeaders: Array<Record<string, string>> = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const reqUrl = new URL(req.url)
      if (
        reqUrl.pathname === '/marketplace.json' ||
        reqUrl.pathname === '/b/marketplace.json'
      ) {
        const hdrs: Record<string, string> = {}
        req.headers.forEach((value, key) => {
          hdrs[key.toLowerCase()] = value
        })
        receivedHeaders.push(hdrs)
        const isQuery = reqUrl.searchParams.get('x') === '1'
        const pluginName = isQuery ? 'remote-plugin-query' : 'remote-plugin'
        return new Response(
          JSON.stringify({
            name: reqUrl.searchParams.get('name') ?? 'demo',
            owner: { name: isQuery ? 'remote-query' : 'remote' },
            plugins: [{ name: pluginName, source: `./${pluginName}` }],
          }),
          { headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    },
  })
  const remoteUrl = `http://127.0.0.1:${server.port}/marketplace.json`
  const remoteUrlB = `http://127.0.0.1:${server.port}/b/marketplace.json`
  const remoteUrlWithQuery = `${remoteUrl}?x=1`

  const userSettingsPath = join(configDir, 'settings.json')
  const projectSettingsPath = join(projectDir, '.claude', 'settings.json')
  const knownFilePath = join(configDir, 'plugins', 'known_marketplaces.json')
  const managedSettingsPath = join(managedDir, 'managed-settings.json')

  const readFileOrNull = (p: string) =>
    existsSync(p) ? readFileSync(p, 'utf-8') : null

  const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf-8'))

  const cacheEntries = () => {
    const dir = mm.getMarketplacesCacheDir()
    return existsSync(dir) ? readdirSync(dir).sort() : []
  }

  const writeManagedSettings = (settings: Record<string, unknown>) => {
    mkdirSync(managedDir, { recursive: true })
    writeFileSync(managedSettingsPath, JSON.stringify(settings, null, 2))
    clearMdmSettingsCache()
    resetSettingsCache()
  }

  const writeUserSettings = (settings: Record<string, unknown>) => {
    mkdirSync(configDir, { recursive: true })
    writeFileSync(userSettingsPath, JSON.stringify(settings, null, 2))
    resetSettingsCache()
  }

  const writeProjectSettings = (settings: Record<string, unknown>) => {
    mkdirSync(join(projectDir, '.claude'), { recursive: true })
    writeFileSync(projectSettingsPath, JSON.stringify(settings, null, 2))
    resetSettingsCache()
  }

  const resetState = () => {
    rmSync(userSettingsPath, { force: true })
    rmSync(projectSettingsPath, { force: true })
    rmSync(knownFilePath, { force: true })
    rmSync(managedDir, { recursive: true, force: true })
    mkdirSync(managedDir, { recursive: true })
    rmSync(mm.getMarketplacesCacheDir(), { recursive: true, force: true })
    receivedHeaders.length = 0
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
    state.setSessionTrustAccepted(false)
    resetTrustDialogAcceptedCacheForTesting()
    clearMdmSettingsCache()
    resetSettingsCache()
    if (previousManagedPath === undefined) {
      getManagedFilePath.cache.delete(undefined)
    } else {
      getManagedFilePath.cache.set(undefined, previousManagedPath)
    }
    getManagedSettingsDropInDir.cache.clear()
  })

  afterAll(() => {
    server.stop(true)
  })

  const runAdd = async (
    source: string,
    scope: 'user' | 'project' | 'local' = 'user',
  ) => {
    const out: string[] = []
    const err: string[] = []
    let exitCode: number | null = null

    const logSpy = spyOn(console, 'log').mockImplementation((...args) => {
      out.push(args.map(String).join(' '))
    })
    const errSpy = spyOn(console, 'error').mockImplementation((...args) => {
      err.push(args.map(String).join(' '))
    })
    const writeSpy = spyOn(process.stdout, 'write').mockImplementation(
      ((chunk: string | Uint8Array) => {
        out.push(
          typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
        )
        return true
      }) as typeof process.stdout.write,
    )
    const exitSpy = spyOn(process, 'exit').mockImplementation((code => {
      if (exitCode === null) {
        exitCode = typeof code === 'number' ? code : 0
      }
      return undefined as never
    }) as typeof process.exit)

    try {
      await marketplaceAddHandler(source, { scope })
    } finally {
      logSpy.mockRestore()
      errSpy.mockRestore()
      writeSpy.mockRestore()
      exitSpy.mockRestore()
    }

    return {
      exitCode: exitCode ?? 0,
      stdout: out.join('\n'),
      stderr: err.join('\n'),
    }
  }

  const expectedCoreError = (name = 'demo') =>
    `Cannot add marketplace "${name}": its source doesn't match its extraKnownMarketplaces entry in user or managed settings; add it from the source that entry lists, or change the entry.`
  const expectedCliError = (name = 'demo') =>
    `✘ Failed to add marketplace: ${expectedCoreError(name)}`

  test('Row 1: dir A (user) -> URL (user) is refused without mutating disk or leaving temp artifacts', async () => {
    const first = await runAdd(dirA, 'user')
    expect(first.exitCode).toBe(0)

    const knownBefore = readFileOrNull(knownFilePath)
    const userSettingsBefore = readFileOrNull(userSettingsPath)
    const cacheBefore = cacheEntries()

    const second = await runAdd(remoteUrl, 'user')
    expect(second.exitCode).toBe(1)
    expect(second.stderr).toContain(expectedCliError())
    expect(readFileOrNull(knownFilePath)).toBe(knownBefore)
    expect(readFileOrNull(userSettingsPath)).toBe(userSettingsBefore)
    expect(cacheEntries()).toEqual(cacheBefore)
  })

  test('Row 2: dir A (user) -> URL (--scope project) is refused without creating project settings or temp artifacts', async () => {
    const first = await runAdd(dirA, 'user')
    expect(first.exitCode).toBe(0)
    expect(existsSync(projectSettingsPath)).toBe(false)

    const knownBefore = readFileOrNull(knownFilePath)
    const userSettingsBefore = readFileOrNull(userSettingsPath)
    const cacheBefore = cacheEntries()

    const second = await runAdd(remoteUrl, 'project')
    expect(second.exitCode).toBe(1)
    expect(second.stderr).toContain(expectedCliError())
    expect(existsSync(projectSettingsPath)).toBe(false)
    expect(readFileOrNull(knownFilePath)).toBe(knownBefore)
    expect(readFileOrNull(userSettingsPath)).toBe(userSettingsBefore)
    expect(cacheEntries()).toEqual(cacheBefore)
  })

  test('Row 3: URL (user) -> URL?x=1 (user) is refused and preserves cached bytes and settings', async () => {
    const first = await runAdd(remoteUrl, 'user')
    expect(first.exitCode).toBe(0)

    const cachedFilePath = join(mm.getMarketplacesCacheDir(), 'demo')
    expect(existsSync(cachedFilePath)).toBe(true)
    const cachedBytesBefore = readFileSync(cachedFilePath, 'utf-8')
    expect(cachedBytesBefore).toContain('remote-plugin')
    expect(cachedBytesBefore).not.toContain('remote-plugin-query')

    const knownBefore = readFileOrNull(knownFilePath)
    const userSettingsBefore = readFileOrNull(userSettingsPath)
    const cacheBefore = cacheEntries()

    const second = await runAdd(remoteUrlWithQuery, 'user')
    expect(second.exitCode).toBe(1)
    expect(second.stderr).toContain(expectedCliError())
    expect(readFileSync(cachedFilePath, 'utf-8')).toBe(cachedBytesBefore)
    expect(readFileOrNull(knownFilePath)).toBe(knownBefore)
    expect(readFileOrNull(userSettingsPath)).toBe(userSettingsBefore)
    expect(cacheEntries()).toEqual(cacheBefore)
  })

  test('Row 4: dir A (user) -> dir B (user) is allowed and updates known_marketplaces and user settings', async () => {
    const first = await runAdd(dirA, 'user')
    expect(first.exitCode).toBe(0)

    const second = await runAdd(dirB, 'user')
    expect(second.exitCode).toBe(0)
    expect(readJson(knownFilePath).demo.source).toEqual({
      source: 'directory',
      path: dirB,
    })
    expect(readJson(userSettingsPath).extraKnownMarketplaces.demo.source).toEqual(
      { source: 'directory', path: dirB },
    )
  })

  test('Row 5: URL (user) -> dir A (user) is allowed and updates known_marketplaces and user settings', async () => {
    const first = await runAdd(remoteUrl, 'user')
    expect(first.exitCode).toBe(0)

    const second = await runAdd(dirA, 'user')
    expect(second.exitCode).toBe(0)
    expect(readJson(knownFilePath).demo.source).toEqual({
      source: 'directory',
      path: dirA,
    })
    expect(readJson(userSettingsPath).extraKnownMarketplaces.demo.source).toEqual(
      { source: 'directory', path: dirA },
    )
  })

  test('Row 6: dir A (project) -> URL (user) is allowed because project declaration does not block', async () => {
    const first = await runAdd(dirA, 'project')
    expect(first.exitCode).toBe(0)
    expect(
      readJson(projectSettingsPath).extraKnownMarketplaces.demo.source,
    ).toEqual({ source: 'directory', path: dirA })
    expect(existsSync(userSettingsPath)).toBe(false)

    const second = await runAdd(remoteUrl, 'user')
    expect(second.exitCode).toBe(0)
    expect(readJson(knownFilePath).demo.source).toEqual({
      source: 'url',
      url: remoteUrl,
    })
    expect(readJson(userSettingsPath).extraKnownMarketplaces.demo.source).toEqual(
      { source: 'url', url: remoteUrl },
    )
  })

  test('managed (policySettings) refuses different remote source even before known_marketplaces exists and cleans temp', async () => {
    writeManagedSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'directory', path: dirA } },
      },
    })

    await expect(
      mm.addMarketplaceSource({ source: 'url', url: remoteUrl }),
    ).rejects.toThrow(expectedCoreError())

    expect(existsSync(knownFilePath)).toBe(false)
    expect(cacheEntries()).toEqual([])
  })

  test('managed (policySettings) allows matching remote source and allows local directory and file sources', async () => {
    writeManagedSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'url', url: remoteUrl } },
      },
    })

    const matched = await mm.addMarketplaceSource({
      source: 'url',
      url: remoteUrl,
    })
    expect(matched.name).toBe('demo')
    expect(matched.resolvedSource).toEqual({ source: 'url', url: remoteUrl })

    const localDir = await mm.addMarketplaceSource({
      source: 'directory',
      path: dirA,
    })
    expect(localDir.name).toBe('demo')
    expect(localDir.resolvedSource).toEqual({ source: 'directory', path: dirA })

    const localFile = await mm.addMarketplaceSource({
      source: 'file',
      path: fileA,
    })
    expect(localFile.name).toBe('demo')
    expect(localFile.resolvedSource).toEqual({ source: 'file', path: fileA })
  })

  test('policySettings takes precedence over userSettings in both directions', async () => {
    // Direction 1: policy=URL, user=dirA -> URL allowed, URL?x=1 refused
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'directory', path: dirA } },
      },
    })
    writeManagedSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'url', url: remoteUrl } },
      },
    })

    const allowed = await mm.addMarketplaceSource({
      source: 'url',
      url: remoteUrl,
    })
    expect(allowed.name).toBe('demo')

    await expect(
      mm.addMarketplaceSource({ source: 'url', url: remoteUrlWithQuery }),
    ).rejects.toThrow(expectedCoreError())
    expect(cacheEntries()).toEqual(['demo'])

    // Direction 2: policy=dirA, user=URL -> URL refused (even though already cached as URL)
    resetState()
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'url', url: remoteUrl } },
      },
    })
    writeManagedSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'directory', path: dirA } },
      },
    })

    await expect(
      mm.addMarketplaceSource({ source: 'url', url: remoteUrl }),
    ).rejects.toThrow(expectedCoreError())
    expect(existsSync(knownFilePath)).toBe(false)
    expect(cacheEntries()).toEqual([])
  })

  test('source-idempotency early return still enforces declaration refusal and preserves matching idempotency', async () => {
    // Materialize demo as remoteUrl in known_marketplaces.json
    const initial = await mm.addMarketplaceSource({
      source: 'url',
      url: remoteUrl,
    })
    expect(initial.alreadyMaterialized).toBe(false)

    // User settings now declares demo as dirA
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'directory', path: dirA } },
      },
    })
    const userSettingsBefore = readFileOrNull(userSettingsPath)

    // Direct API must refuse rather than short-circuiting alreadyMaterialized: true
    await expect(
      mm.addMarketplaceSource({ source: 'url', url: remoteUrl }),
    ).rejects.toThrow(expectedCoreError())

    // CLI handler must also refuse and NOT overwrite user settings
    const cliResult = await runAdd(remoteUrl, 'user')
    expect(cliResult.exitCode).toBe(1)
    expect(cliResult.stderr).toContain(expectedCliError())
    expect(readFileOrNull(userSettingsPath)).toBe(userSettingsBefore)

    // Positive control: when userSettings matches remoteUrl, idempotency still returns alreadyMaterialized: true
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'url', url: remoteUrl } },
      },
    })
    const idempotent = await mm.addMarketplaceSource({
      source: 'url',
      url: remoteUrl,
    })
    expect(idempotent).toEqual({
      name: 'demo',
      alreadyMaterialized: true,
      resolvedSource: { source: 'url', url: remoteUrl },
    })
  })

  test('settings inline source refusal does not create or overwrite existing cache directory', async () => {
    // First add remoteUrl so cacheDir/demo exists as a file (or cache entry)
    const first = await runAdd(remoteUrl, 'user')
    expect(first.exitCode).toBe(0)

    const cachedPath = join(mm.getMarketplacesCacheDir(), 'demo')
    const cachedBefore = readFileSync(cachedPath, 'utf-8')
    const knownBefore = readFileOrNull(knownFilePath)

    await expect(
      mm.addMarketplaceSource({
        source: 'settings',
        name: 'demo',
        plugins: [
          {
            name: 'inline-plugin',
            source: { source: 'url', url: 'https://example.com/p.git' },
          },
        ],
      }),
    ).rejects.toThrow(expectedCoreError())

    expect(readFileSync(cachedPath, 'utf-8')).toBe(cachedBefore)
    expect(readFileOrNull(knownFilePath)).toBe(knownBefore)
    expect(cacheEntries()).toEqual(['demo'])
  })

  test('github source refusal does not mutate existing owner-repo cache directory or leave temp artifacts', async () => {
    const remoteRepo = join(root, 'remotes', 'acme', 'mkt.git')
    mkdirSync(join(remoteRepo, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(remoteRepo, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'acme-mkt',
        owner: { name: 'acme' },
        plugins: [{ name: 'p-v1', source: './p-v1' }],
      }),
    )
    git(remoteRepo, 'init', '-q', '-b', 'v1')
    git(remoteRepo, 'add', '-A')
    git(remoteRepo, 'commit', '-qm', 'v1')
    git(remoteRepo, 'checkout', '-qb', 'v2')
    writeFileSync(
      join(remoteRepo, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'acme-mkt',
        owner: { name: 'acme' },
        plugins: [{ name: 'p-v2', source: './p-v2' }],
      }),
    )
    git(remoteRepo, 'add', '-A')
    git(remoteRepo, 'commit', '-qm', 'v2')

    const v1Source = { source: 'github' as const, repo: 'acme/mkt', ref: 'v1' }
    await mm.addMarketplaceSource(v1Source)
    mm.saveMarketplaceToSettings('acme-mkt', { source: v1Source }, 'userSettings')

    const liveManifestPath = join(
      mm.getMarketplacesCacheDir(),
      'acme-mkt',
      '.claude-plugin',
      'marketplace.json',
    )
    const liveManifestBefore = readFileSync(liveManifestPath, 'utf-8')
    expect(liveManifestBefore).toContain('p-v1')
    const knownBefore = readFileOrNull(knownFilePath)
    const userSettingsBefore = readFileOrNull(userSettingsPath)

    await expect(
      mm.addMarketplaceSource({ source: 'github', repo: 'acme/mkt', ref: 'v2' }),
    ).rejects.toThrow(expectedCoreError('acme-mkt'))

    expect(readFileSync(liveManifestPath, 'utf-8')).toBe(liveManifestBefore)
    expect(readFileOrNull(knownFilePath)).toBe(knownBefore)
    expect(readFileOrNull(userSettingsPath)).toBe(userSettingsBefore)
    expect(cacheEntries()).toEqual(['acme-mkt'])
  })

  test('/plugin UI AddMarketplace surfaces exact refusal error without mutating disk or navigating', async () => {
    const first = await runAdd(dirA, 'user')
    expect(first.exitCode).toBe(0)

    const knownBefore = readFileOrNull(knownFilePath)
    const userSettingsBefore = readFileOrNull(userSettingsPath)
    const cacheBefore = cacheEntries()

    let observedError: string | null = null
    let viewStateCalls = 0

    function AddMarketplaceHarness() {
      const [inputValue, setInputValue] = React.useState(remoteUrl)
      const [cursorOffset, setCursorOffset] = React.useState(remoteUrl.length)
      const [error, setErrorState] = React.useState<string | null>(null)
      const [result, setResult] = React.useState<string | null>(null)

      const setError = (next: string | null) => {
        observedError = next
        setErrorState(next)
      }

      return React.createElement(AddMarketplace, {
        inputValue,
        setInputValue,
        cursorOffset,
        setCursorOffset,
        error,
        setError,
        result,
        setResult,
        setViewState: () => {
          viewStateCalls += 1
        },
      })
    }

    const stdout = Object.assign(new PassThrough(), {
      columns: 240,
      rows: 30,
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

    const AppStateWrapper = AppStateProvider as ComponentType<{
      initialState: unknown
      children?: ReactNode
    }>
    const KeybindingWrapper = KeybindingSetup as ComponentType<{
      children?: ReactNode
    }>
    const instance = await render(
      React.createElement(
        AppStateWrapper,
        { initialState: getDefaultAppState() },
        React.createElement(
          KeybindingWrapper,
          null,
          React.createElement(AddMarketplaceHarness),
        ),
      ),
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    )

    try {
      const deadline = Date.now() + 10000
      while (observedError === null && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      // Allow Ink one tick to flush the error re-render
      await new Promise(resolve => setTimeout(resolve, 50))

      expect(observedError).toBe(expectedCoreError())
      expect(stripAnsi(output)).toContain(expectedCoreError())
      expect(viewStateCalls).toBe(0)
      expect(readFileOrNull(knownFilePath)).toBe(knownBefore)
      expect(readFileOrNull(userSettingsPath)).toBe(userSettingsBefore)
      expect(cacheEntries()).toEqual(cacheBefore)
    } finally {
      instance.unmount()
      instance.cleanup()
    }
  })

  test('saveMarketplaceToSettings recursively clears removed nested keys (url.headers, settings.owner) without self-refusal', async () => {
    const sibling = { source: { source: 'directory' as const, path: dirB } }
    writeUserSettings({
      extraKnownMarketplaces: {
        other: sibling,
        demo: {
          autoUpdate: true,
          source: {
            source: 'url',
            url: remoteUrl,
            headers: {
              Authorization: 'Bearer old-secret',
              'X-Old': '1',
            },
          },
        },
      },
    })

    // Replace headers { Authorization, X-Old } -> { X-New }
    const newHeaderSource = {
      source: 'url' as const,
      url: remoteUrl,
      headers: { 'X-New': '2' },
    }
    mm.saveMarketplaceToSettings('demo', { source: newHeaderSource }, 'userSettings')
    const afterHeaderReplace = readJson(userSettingsPath)
    expect(afterHeaderReplace.extraKnownMarketplaces.other).toEqual(sibling)
    expect(afterHeaderReplace.extraKnownMarketplaces.demo).toEqual({
      autoUpdate: true,
      source: newHeaderSource,
    })

    // Must NOT self-refuse immediately after saveMarketplaceToSettings
    const added = await mm.addMarketplaceSource(newHeaderSource)
    expect(added.name).toBe('demo')
    expect(added.resolvedSource).toEqual(newHeaderSource)

    // Replace headers { X-New } -> {}
    const emptyHeaderSource = {
      source: 'url' as const,
      url: remoteUrl,
      headers: {},
    }
    mm.saveMarketplaceToSettings(
      'demo',
      { source: emptyHeaderSource },
      'userSettings',
    )
    const afterEmptyHeaders = readJson(userSettingsPath)
    expect(afterEmptyHeaders.extraKnownMarketplaces.demo).toEqual({
      autoUpdate: true,
      source: emptyHeaderSource,
    })
    expect(SettingsSchema().safeParse(afterEmptyHeaders).success).toBe(true)
    const addedEmpty = await mm.addMarketplaceSource(emptyHeaderSource)
    expect(addedEmpty.name).toBe('demo')
    expect(addedEmpty.resolvedSource).toEqual(emptyHeaderSource)

    // Replace headers {} -> omitted headers
    const noHeaderSource = { source: 'url' as const, url: remoteUrl }
    mm.saveMarketplaceToSettings('demo', { source: noHeaderSource }, 'userSettings')
    const afterNoHeaders = readJson(userSettingsPath)
    expect(afterNoHeaders.extraKnownMarketplaces.demo).toEqual({
      autoUpdate: true,
      source: noHeaderSource,
    })
    expect(SettingsSchema().safeParse(afterNoHeaders).success).toBe(true)

    // Replace settings.owner { name, email } -> { name }
    const pluginList = [
      {
        name: 'p1',
        source: { source: 'url' as const, url: 'https://example.com/p1.git' },
      },
    ]
    mm.saveMarketplaceToSettings(
      'demo',
      {
        source: {
          source: 'settings',
          name: 'demo',
          plugins: pluginList,
          owner: { name: 'Alice', email: 'alice@example.com' },
        },
      },
      'userSettings',
    )
    mm.saveMarketplaceToSettings(
      'demo',
      {
        source: {
          source: 'settings',
          name: 'demo',
          plugins: pluginList,
          owner: { name: 'Bob' },
        },
      },
      'userSettings',
    )
    const afterOwnerReplace = readJson(userSettingsPath)
    expect(afterOwnerReplace.extraKnownMarketplaces.other).toEqual(sibling)
    expect(afterOwnerReplace.extraKnownMarketplaces.demo).toEqual({
      autoUpdate: true,
      source: {
        source: 'settings',
        name: 'demo',
        plugins: pluginList,
        owner: { name: 'Bob' },
      },
    })
    expect(SettingsSchema().safeParse(afterOwnerReplace).success).toBe(true)
  })

  test('reconcileMarketplaces succeeds without leaking userSettings path or headers when policySettings overrides demo (untrusted & trusted)', async () => {
    for (const trusted of [false, true]) {
      // Case A: policy=URL B over stale user=dirA (preserves entry-level autoUpdate, drops path)
      resetState()
      state.setSessionTrustAccepted(trusted)
      resetTrustDialogAcceptedCacheForTesting()
      writeUserSettings({
        extraKnownMarketplaces: {
          demo: {
            autoUpdate: true,
            source: { source: 'directory', path: dirA },
          },
        },
      })
      writeManagedSettings({
        extraKnownMarketplaces: {
          demo: { source: { source: 'url', url: remoteUrlB } },
        },
      })

      expect(mm.getTrustedExtraKnownMarketplaces()?.demo).toEqual({
        autoUpdate: true,
        source: { source: 'url', url: remoteUrlB },
      })
      const resA = await reconcileMarketplaces()
      expect(resA.failed).toEqual([])
      expect(resA.installed).toEqual(['demo'])
      expect(readJson(knownFilePath).demo.source).toEqual({
        source: 'url',
        url: remoteUrlB,
      })

      // Case B: policy=URL B over stale user=URL A + secret headers (no leaked headers on disk or HTTP)
      resetState()
      state.setSessionTrustAccepted(trusted)
      resetTrustDialogAcceptedCacheForTesting()
      writeUserSettings({
        extraKnownMarketplaces: {
          demo: {
            source: {
              source: 'url',
              url: remoteUrl,
              headers: { 'X-User-Secret': 'leak' },
            },
          },
        },
      })
      writeManagedSettings({
        extraKnownMarketplaces: {
          demo: { source: { source: 'url', url: remoteUrlB } },
        },
      })

      expect(mm.getTrustedExtraKnownMarketplaces()?.demo?.source).toEqual({
        source: 'url',
        url: remoteUrlB,
      })
      const resB = await reconcileMarketplaces()
      expect(resB.failed).toEqual([])
      expect(resB.installed).toEqual(['demo'])
      expect(readJson(knownFilePath).demo.source).toEqual({
        source: 'url',
        url: remoteUrlB,
      })
      expect(receivedHeaders.length).toBeGreaterThan(0)
      for (const hdrs of receivedHeaders) {
        expect(hdrs['x-user-secret']).toBeUndefined()
      }

      // Case C: policy=URL B over stale user=URL B (same URL!) + secret headers (policy still wins whole-object)
      resetState()
      state.setSessionTrustAccepted(trusted)
      resetTrustDialogAcceptedCacheForTesting()
      writeUserSettings({
        extraKnownMarketplaces: {
          demo: {
            source: {
              source: 'url',
              url: remoteUrlB,
              headers: { 'X-User-Secret': 'leak' },
            },
          },
        },
      })
      writeManagedSettings({
        extraKnownMarketplaces: {
          demo: { source: { source: 'url', url: remoteUrlB } },
        },
      })

      expect(mm.getTrustedExtraKnownMarketplaces()?.demo?.source).toEqual({
        source: 'url',
        url: remoteUrlB,
      })
      const resC = await reconcileMarketplaces()
      expect(resC.failed).toEqual([])
      expect(resC.installed).toEqual(['demo'])
      expect(receivedHeaders.length).toBeGreaterThan(0)
      for (const hdrs of receivedHeaders) {
        expect(hdrs['x-user-secret']).toBeUndefined()
      }
    }
  })

  test('getTrustedExtraKnownMarketplaces avoids Franken-sources and cross-URL header leaks across non-policy scopes while preserving same-repo pins', () => {
    state.setSessionTrustAccepted(true)
    resetTrustDialogAcceptedCacheForTesting()

    // Variant switch across non-policy scopes (directory -> url) must not retain path
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'directory', path: dirA } },
      },
    })
    writeProjectSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'url', url: remoteUrlB } },
      },
    })
    expect(mm.getTrustedExtraKnownMarketplaces()?.demo?.source).toEqual({
      source: 'url',
      url: remoteUrlB,
    })

    // Different URL across non-policy scopes must not leak user headers to new URL
    resetState()
    state.setSessionTrustAccepted(true)
    resetTrustDialogAcceptedCacheForTesting()
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: {
          source: {
            source: 'url',
            url: remoteUrl,
            headers: { 'X-User-Secret': 'leak' },
          },
        },
      },
    })
    writeProjectSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'url', url: remoteUrlB } },
      },
    })
    expect(mm.getTrustedExtraKnownMarketplaces()?.demo?.source).toEqual({
      source: 'url',
      url: remoteUrlB,
    })

    // Different GitHub repo across non-policy scopes must NOT leak ref from lower scope
    resetState()
    state.setSessionTrustAccepted(true)
    resetTrustDialogAcceptedCacheForTesting()
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: {
          source: { source: 'github', repo: 'owner/repo-a', ref: 'v1' },
        },
      },
    })
    writeProjectSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'github', repo: 'owner/repo-b' } },
      },
    })
    expect(mm.getTrustedExtraKnownMarketplaces()?.demo?.source).toEqual({
      source: 'github',
      repo: 'owner/repo-b',
    })
    // Cached userSettings must remain unmutated
    expect(
      getSettingsForSource('userSettings')?.extraKnownMarketplaces?.demo?.source,
    ).toEqual({ source: 'github', repo: 'owner/repo-a', ref: 'v1' })

    // Same GitHub repo across non-policy scopes keeps user-pinned ref, while policy overrides it whole-object
    resetState()
    state.setSessionTrustAccepted(true)
    resetTrustDialogAcceptedCacheForTesting()
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: {
          source: { source: 'github', repo: 'owner/repo', ref: 'pinned' },
        },
      },
    })
    writeProjectSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'github', repo: 'owner/repo' } },
      },
    })
    expect(mm.getTrustedExtraKnownMarketplaces()?.demo?.source).toEqual({
      source: 'github',
      repo: 'owner/repo',
      ref: 'pinned',
    })

    writeManagedSettings({
      extraKnownMarketplaces: {
        demo: { source: { source: 'github', repo: 'owner/repo' } },
      },
    })
    expect(mm.getTrustedExtraKnownMarketplaces()?.demo?.source).toEqual({
      source: 'github',
      repo: 'owner/repo',
    })
    // Cached userSettings must still retain its original pinned ref
    expect(
      getSettingsForSource('userSettings')?.extraKnownMarketplaces?.demo?.source,
    ).toEqual({ source: 'github', repo: 'owner/repo', ref: 'pinned' })
  })

  test('saveMarketplaceToSettings deletes removed Object.prototype-named url.headers keys without self-refusal', async () => {
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: {
          source: {
            source: 'url',
            url: remoteUrl,
            headers: {
              toString: 'Bearer secret-toString',
              constructor: 'Bearer secret-constructor',
              valueOf: 'Bearer secret-valueOf',
              hasOwnProperty: 'Bearer secret-hasOwnProperty',
            },
          },
        },
      },
    })

    // Replace prototype-named headers with { 'X-New': '2' }
    const nextSource = {
      source: 'url' as const,
      url: remoteUrl,
      headers: { 'X-New': '2' },
    }
    mm.saveMarketplaceToSettings('demo', { source: nextSource }, 'userSettings')

    const headersAfterReplace = readJson(userSettingsPath)
      .extraKnownMarketplaces.demo.source.headers as Record<string, string>
    expect(headersAfterReplace).toEqual({ 'X-New': '2' })
    expect(Object.keys(headersAfterReplace)).toEqual(['X-New'])
    for (const protoKey of [
      'toString',
      'constructor',
      'valueOf',
      'hasOwnProperty',
    ]) {
      expect(Object.hasOwn(headersAfterReplace, protoKey)).toBe(false)
    }

    // Immediate addMarketplaceSource(nextSource) must succeed without self-refusal
    const added = await mm.addMarketplaceSource(nextSource)
    expect(added.name).toBe('demo')
    expect(added.resolvedSource).toEqual(nextSource)

    // Replace prototype-named headers with {}
    writeUserSettings({
      extraKnownMarketplaces: {
        demo: {
          source: {
            source: 'url',
            url: remoteUrl,
            headers: {
              toString: 'Bearer leaked-even-when-empty',
              constructor: 'Bearer leaked-constructor',
              valueOf: 'Bearer leaked-valueOf',
              hasOwnProperty: 'Bearer leaked-hasOwnProperty',
            },
          },
        },
      },
    })
    const emptyHeadersSource = {
      source: 'url' as const,
      url: remoteUrl,
      headers: {},
    }
    mm.saveMarketplaceToSettings(
      'demo',
      { source: emptyHeadersSource },
      'userSettings',
    )

    const headersAfterEmpty = readJson(userSettingsPath).extraKnownMarketplaces
      .demo.source.headers as Record<string, string>
    expect(headersAfterEmpty).toEqual({})
    expect(Object.keys(headersAfterEmpty)).toEqual([])
    for (const protoKey of [
      'toString',
      'constructor',
      'valueOf',
      'hasOwnProperty',
    ]) {
      expect(Object.hasOwn(headersAfterEmpty, protoKey)).toBe(false)
    }

    const addedEmpty = await mm.addMarketplaceSource(emptyHeadersSource)
    expect(addedEmpty.name).toBe('demo')
    expect(addedEmpty.resolvedSource).toEqual(emptyHeadersSource)
  })

  test('Object.prototype marketplace names (toString, constructor, valueOf, hasOwnProperty) do not crash declarations, reconcile, add, or cache-only lookups', async () => {
    const protoNames = [
      'toString',
      'constructor',
      'valueOf',
      'hasOwnProperty',
    ] as const

    for (const protoName of protoNames) {
      const protoDirA = join(root, `proto-${protoName}-a`)
      const protoDirB = join(root, `proto-${protoName}-b`)
      makeLocalMarketplace(protoDirA, protoName, 'proto-plugin-a')
      makeLocalMarketplace(protoDirB, protoName, 'proto-plugin-b')
      const protoRemoteUrl = `${remoteUrl}?name=${protoName}`

      try {
        // 1. Cache-only lookups must return null (not crash on Object.prototype) when absent
        resetState()
        mkdirSync(join(configDir, 'plugins'), { recursive: true })
        writeFileSync(
          knownFilePath,
          JSON.stringify({
            other: {
              source: { source: 'directory', path: dirA },
              installLocation: dirA,
              lastUpdated: '2026-01-01T00:00:00.000Z',
            },
          }),
        )
        expect(await mm.getMarketplaceCacheOnly(protoName)).toBeNull()
        expect(
          await mm.getPluginByIdCacheOnly(`proto-plugin-a@${protoName}`),
        ).toBeNull()

        // 2. Declaration readers & reconciler must handle Object.prototype names without TypeError
        resetState()
        writeUserSettings({
          extraKnownMarketplaces: {
            [protoName]: { source: { source: 'directory', path: protoDirA } },
          },
        })
        const trusted = mm.getTrustedExtraKnownMarketplaces()
        expect(trusted && Object.hasOwn(trusted, protoName)).toBe(true)
        expect(trusted?.[protoName]?.source).toEqual({
          source: 'directory',
          path: protoDirA,
        })

        const declared = mm.getDeclaredMarketplaces()
        expect(Object.hasOwn(declared, protoName)).toBe(true)
        expect(declared[protoName]?.source).toEqual({
          source: 'directory',
          path: protoDirA,
        })

        const reconciled = await reconcileMarketplaces()
        expect(reconciled.failed).toEqual([])
        expect([...reconciled.installed, ...reconciled.updated]).toEqual([
          protoName,
        ])
        const loadedKnown = await mm.loadKnownMarketplacesConfig()
        expect(Object.hasOwn(loadedKnown, protoName)).toBe(true)
        expect(loadedKnown[protoName]?.source).toEqual({
          source: 'directory',
          path: protoDirA,
        })

        // Cache-only lookups now resolve the materialized prototype-named marketplace
        const cachedMkt = await mm.getMarketplaceCacheOnly(protoName)
        expect(cachedMkt?.name).toBe(protoName)
        const cachedPlugin = await mm.getPluginByIdCacheOnly(
          `proto-plugin-a@${protoName}`,
        )
        expect(cachedPlugin?.entry.name).toBe('proto-plugin-a')

        // 3. Declaration refusal must refuse mismatched remote source for prototype-named marketplace
        await expect(
          mm.addMarketplaceSource({ source: 'url', url: protoRemoteUrl }),
        ).rejects.toThrow(expectedCoreError(protoName))

        // Policy declaration overriding userSettings for prototype-named marketplace
        writeUserSettings({
          extraKnownMarketplaces: {
            [protoName]: { source: { source: 'url', url: protoRemoteUrl } },
          },
        })
        writeManagedSettings({
          extraKnownMarketplaces: {
            [protoName]: { source: { source: 'directory', path: protoDirA } },
          },
        })
        await expect(
          mm.addMarketplaceSource({ source: 'url', url: protoRemoteUrl }),
        ).rejects.toThrow(expectedCoreError(protoName))

        // 4. addMarketplaceSource with default options when known_marketplaces is empty
        resetState()
        writeUserSettings({
          extraKnownMarketplaces: {
            other: { source: { source: 'directory', path: dirA } },
          },
        })
        const addedDefault = await mm.addMarketplaceSource({
          source: 'directory',
          path: protoDirA,
        })
        expect(addedDefault.name).toBe(protoName)
        expect(addedDefault.alreadyMaterialized).toBe(false)

        // 5. addMarketplaceSource with { refuseNameCollision: true } when absent, then when present
        resetState()
        writeUserSettings({
          extraKnownMarketplaces: {
            other: { source: { source: 'directory', path: dirA } },
          },
        })
        const addedStrict = await mm.addMarketplaceSource(
          { source: 'directory', path: protoDirA },
          undefined,
          { refuseNameCollision: true },
        )
        expect(addedStrict.name).toBe(protoName)
        expect(addedStrict.alreadyMaterialized).toBe(false)

        await expect(
          mm.addMarketplaceSource(
            { source: 'directory', path: protoDirB },
            undefined,
            { refuseNameCollision: true },
          ),
        ).rejects.toThrow(
          `Marketplace "${protoName}" is already added from a different source`,
        )
      } finally {
        rmSync(protoDirA, { recursive: true, force: true })
        rmSync(protoDirB, { recursive: true, force: true })
      }
    }
  })
}
