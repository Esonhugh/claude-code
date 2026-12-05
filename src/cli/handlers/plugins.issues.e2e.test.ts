import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

// ============================================================================
// Types & Constants
// ============================================================================

type MacroGlobals = { VERSION: string }

type CliResult = {
  code: number
  stdout: string
  stderr: string
}

type InstalledPluginRecord = {
  scope: string
  installPath: string
  version?: string
  installedAt?: string
  lastUpdated?: string
  projectPath?: string
  sourceCommand?: string
  sourceProducerPath?: string
}

type InstalledPluginsFile = {
  version: number
  plugins: Record<string, InstalledPluginRecord[]>
}

type MarketplaceListJsonItem = {
  name: string
  source: string
  repo?: string
  url?: string
  path?: string
  installLocation: string
}

type MarketplacePluginEntry = {
  name: string
  description?: string
  version?: string
  source:
    | string
    | {
        source: 'command'
        command: string
        mode?: 'copy' | 'link'
      }
}

type MarketplacePayload = {
  name: string
  owner: { name: string }
  plugins: MarketplacePluginEntry[]
}

const ENV_KEYS = [
  'HOME',
  'CLAUDE_CONFIG_DIR',
  'PATH',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'GIT_SSH_COMMAND',
  'CLAUDE_CODE_PLUGIN_CACHE_DIR',
  'CLAUDE_CODE_PLUGIN_SEED_DIR',
  'CLAUDE_CODE_USE_COWORK_PLUGINS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_PARAMETERS',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
] as const

const INVALID_FORMAT_MSG =
  'Invalid marketplace source format. Try: owner/repo, https://..., or ./path'

function expectedRefusalMessage(name: string): string {
  return `Cannot add marketplace "${name}": its source doesn't match its extraKnownMarketplaces entry in user or managed settings; add it from the source that entry lists, or change the entry.`
}

// ============================================================================
// Dynamically Imported Public Entry Points & Isolation Utilities
// ============================================================================

let marketplaceAddHandler: typeof import('./plugins.js').marketplaceAddHandler
let marketplaceListHandler: typeof import('./plugins.js').marketplaceListHandler
let marketplaceRemoveHandler: typeof import('./plugins.js').marketplaceRemoveHandler
let pluginInstallHandler: typeof import('./plugins.js').pluginInstallHandler

let addMarketplaceSource: typeof import('../../utils/plugins/marketplaceManager.js').addMarketplaceSource
let loadKnownMarketplacesConfig: typeof import('../../utils/plugins/marketplaceManager.js').loadKnownMarketplacesConfig
let clearMarketplacesCache: typeof import('../../utils/plugins/marketplaceManager.js').clearMarketplacesCache

let installPluginOp: typeof import('../../services/plugins/pluginOperations.js').installPluginOp
let updatePluginOp: typeof import('../../services/plugins/pluginOperations.js').updatePluginOp
let uninstallPluginOp: typeof import('../../services/plugins/pluginOperations.js').uninstallPluginOp
let enablePluginOp: typeof import('../../services/plugins/pluginOperations.js').enablePluginOp
let disablePluginOp: typeof import('../../services/plugins/pluginOperations.js').disablePluginOp

let getOriginalCwd: typeof import('../../bootstrap/state.js').getOriginalCwd
let setOriginalCwd: typeof import('../../bootstrap/state.js').setOriginalCwd
let getCwdState: typeof import('../../bootstrap/state.js').getCwdState
let setCwdState: typeof import('../../bootstrap/state.js').setCwdState
let setUseCoworkPlugins: typeof import('../../bootstrap/state.js').setUseCoworkPlugins

let getManagedFilePath: typeof import('../../utils/settings/managedPath.js').getManagedFilePath
let getManagedSettingsDropInDir: typeof import('../../utils/settings/managedPath.js').getManagedSettingsDropInDir
let clearMdmSettingsCache: typeof import('../../utils/settings/mdm/settings.js').clearMdmSettingsCache
let resetSyncCache: typeof import('../../services/remoteManagedSettings/syncCacheState.js').resetSyncCache
let resetSettingsCache: typeof import('../../utils/settings/settingsCache.js').resetSettingsCache
let clearInstalledPluginsCache: typeof import('../../utils/plugins/installedPluginsManager.js').clearInstalledPluginsCache
let resetMigrationState: typeof import('../../utils/plugins/installedPluginsManager.js').resetMigrationState
let clearPluginCache: typeof import('../../utils/plugins/pluginLoader.js').clearPluginCache
let clearAllCaches: typeof import('../../utils/plugins/cacheUtils.js').clearAllCaches

// ============================================================================
// Suite & Per-Test Sandbox State
// ============================================================================

let suiteRoot = ''
const savedEnv: Record<string, string | undefined> = {}
let savedOriginalCwd = ''
let savedCwdState = ''
let previousManagedPath: string | undefined

let caseRoot = ''
let homeDir = ''
let configDir = ''
let workspaceDir = ''
let managedDir = ''
let remotesDir = ''
let producersDir = ''

const activeServers: Array<{ stop(closeActiveConnections?: boolean): void }> = []

function resetAllCaches(): void {
  resetSyncCache()
  resetSettingsCache()
  clearMdmSettingsCache()
  clearMarketplacesCache()
  clearInstalledPluginsCache()
  resetMigrationState()
  clearPluginCache()
  clearAllCaches()
  setUseCoworkPlugins(false)
}

beforeAll(async () => {
  const g = globalThis as typeof globalThis & { MACRO?: MacroGlobals }
  g.MACRO ??= { VERSION: 'test' }

  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
  }

  suiteRoot = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-issues-e2e-')))

  const binDir = join(suiteRoot, 'bin')
  mkdirSync(binDir, { recursive: true })
  const fakeSsh = join(binDir, 'ssh')
  writeFileSync(fakeSsh, '#!/bin/sh\nexit 255\n')
  chmodSync(fakeSsh, 0o755)

  const initHome = join(suiteRoot, 'init-home')
  const initConfig = join(suiteRoot, 'init-config')
  mkdirSync(initHome, { recursive: true })
  mkdirSync(initConfig, { recursive: true })
  const initGitConfig = join(initHome, '.gitconfig')
  writeFileSync(initGitConfig, '')

  process.env.PATH = `${binDir}:${savedEnv.PATH ?? ''}`
  process.env.HOME = initHome
  process.env.CLAUDE_CONFIG_DIR = initConfig
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-placeholder'
  process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  process.env.GIT_SSH_COMMAND = 'false'
  process.env.GIT_CONFIG_GLOBAL = initGitConfig
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  process.env.NO_PROXY = '127.0.0.1,localhost'
  process.env.no_proxy = '127.0.0.1,localhost'
  delete process.env.HTTP_PROXY
  delete process.env.HTTPS_PROXY
  delete process.env.ALL_PROXY
  delete process.env.http_proxy
  delete process.env.https_proxy
  delete process.env.all_proxy
  delete process.env.GIT_CONFIG_SYSTEM
  delete process.env.GIT_CONFIG_COUNT
  delete process.env.GIT_CONFIG_PARAMETERS
  delete process.env.GIT_DIR
  delete process.env.GIT_WORK_TREE
  delete process.env.GIT_INDEX_FILE
  delete process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR
  delete process.env.CLAUDE_CODE_PLUGIN_SEED_DIR
  delete process.env.CLAUDE_CODE_USE_COWORK_PLUGINS

  const [
    pluginsCli,
    marketplaceMgr,
    pluginOps,
    stateMod,
    managedPathMod,
    mdmMod,
    syncCacheMod,
    settingsCacheMod,
    installedMgr,
    pluginLoaderMod,
    cacheUtilsMod,
  ] = await Promise.all([
    import('./plugins.js'),
    import('../../utils/plugins/marketplaceManager.js'),
    import('../../services/plugins/pluginOperations.js'),
    import('../../bootstrap/state.js'),
    import('../../utils/settings/managedPath.js'),
    import('../../utils/settings/mdm/settings.js'),
    import('../../services/remoteManagedSettings/syncCacheState.js'),
    import('../../utils/settings/settingsCache.js'),
    import('../../utils/plugins/installedPluginsManager.js'),
    import('../../utils/plugins/pluginLoader.js'),
    import('../../utils/plugins/cacheUtils.js'),
  ])

  marketplaceAddHandler = pluginsCli.marketplaceAddHandler
  marketplaceListHandler = pluginsCli.marketplaceListHandler
  marketplaceRemoveHandler = pluginsCli.marketplaceRemoveHandler
  pluginInstallHandler = pluginsCli.pluginInstallHandler

  addMarketplaceSource = marketplaceMgr.addMarketplaceSource
  loadKnownMarketplacesConfig = marketplaceMgr.loadKnownMarketplacesConfig
  clearMarketplacesCache = marketplaceMgr.clearMarketplacesCache

  installPluginOp = pluginOps.installPluginOp
  updatePluginOp = pluginOps.updatePluginOp
  uninstallPluginOp = pluginOps.uninstallPluginOp
  enablePluginOp = pluginOps.enablePluginOp
  disablePluginOp = pluginOps.disablePluginOp

  getOriginalCwd = stateMod.getOriginalCwd
  setOriginalCwd = stateMod.setOriginalCwd
  getCwdState = stateMod.getCwdState
  setCwdState = stateMod.setCwdState
  setUseCoworkPlugins = stateMod.setUseCoworkPlugins

  getManagedFilePath = managedPathMod.getManagedFilePath
  getManagedSettingsDropInDir = managedPathMod.getManagedSettingsDropInDir
  clearMdmSettingsCache = mdmMod.clearMdmSettingsCache
  resetSyncCache = syncCacheMod.resetSyncCache
  resetSettingsCache = settingsCacheMod.resetSettingsCache
  clearInstalledPluginsCache = installedMgr.clearInstalledPluginsCache
  resetMigrationState = installedMgr.resetMigrationState
  clearPluginCache = pluginLoaderMod.clearPluginCache
  clearAllCaches = cacheUtilsMod.clearAllCaches

  savedOriginalCwd = getOriginalCwd()
  savedCwdState = getCwdState()
  previousManagedPath = getManagedFilePath.cache.get(undefined)
})

beforeEach(() => {
  caseRoot = realpathSync(mkdtempSync(join(suiteRoot, 'case-')))
  homeDir = join(caseRoot, 'home')
  configDir = join(caseRoot, 'config')
  workspaceDir = join(caseRoot, 'workspace')
  managedDir = join(caseRoot, 'managed')
  remotesDir = join(caseRoot, 'remotes')
  producersDir = join(caseRoot, 'producers')

  mkdirSync(homeDir, { recursive: true })
  mkdirSync(configDir, { recursive: true })
  mkdirSync(workspaceDir, { recursive: true })
  mkdirSync(managedDir, { recursive: true })
  mkdirSync(remotesDir, { recursive: true })
  mkdirSync(producersDir, { recursive: true })

  const gitConfigPath = join(homeDir, '.gitconfig')
  writeFileSync(
    gitConfigPath,
    [
      `[url "file://${remotesDir}/"]`,
      '\tinsteadOf = https://github.com/',
      '\tinsteadOf = git@github.com:',
      '',
    ].join('\n'),
  )

  process.env.HOME = homeDir
  process.env.CLAUDE_CONFIG_DIR = configDir
  process.env.GIT_CONFIG_GLOBAL = gitConfigPath
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  process.env.NO_PROXY = '127.0.0.1,localhost'
  process.env.no_proxy = '127.0.0.1,localhost'
  delete process.env.HTTP_PROXY
  delete process.env.HTTPS_PROXY
  delete process.env.ALL_PROXY
  delete process.env.http_proxy
  delete process.env.https_proxy
  delete process.env.all_proxy
  delete process.env.GIT_CONFIG_SYSTEM
  delete process.env.GIT_CONFIG_COUNT
  delete process.env.GIT_CONFIG_PARAMETERS
  delete process.env.GIT_DIR
  delete process.env.GIT_WORK_TREE
  delete process.env.GIT_INDEX_FILE
  delete process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR
  delete process.env.CLAUDE_CODE_PLUGIN_SEED_DIR
  delete process.env.CLAUDE_CODE_USE_COWORK_PLUGINS

  setOriginalCwd(workspaceDir)
  setCwdState(workspaceDir)
  getManagedFilePath.cache.set(undefined, managedDir)
  getManagedSettingsDropInDir.cache.clear()
  resetAllCaches()
})

afterEach(() => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()
    srv?.stop(true)
  }
  resetAllCaches()
  if (caseRoot && existsSync(caseRoot)) {
    rmSync(caseRoot, { recursive: true, force: true })
  }
})

afterAll(() => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()
    srv?.stop(true)
  }
  if (getManagedFilePath) {
    if (previousManagedPath === undefined) {
      getManagedFilePath.cache.delete(undefined)
    } else {
      getManagedFilePath.cache.set(undefined, previousManagedPath)
    }
    getManagedSettingsDropInDir.cache.clear()
  }
  if (setOriginalCwd && savedOriginalCwd) {
    setOriginalCwd(savedOriginalCwd)
  }
  if (setCwdState && savedCwdState) {
    setCwdState(savedCwdState)
  }
  if (resetSyncCache) {
    resetAllCaches()
  }
  for (const key of ENV_KEYS) {
    const val = savedEnv[key]
    if (val === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = val
    }
  }
  if (suiteRoot && existsSync(suiteRoot)) {
    rmSync(suiteRoot, { recursive: true, force: true })
  }
})

// ============================================================================
// Opaque-Box CLI Runner & Local Fixture Helpers
// ============================================================================

class ExitSentinel extends Error {
  constructor(readonly code: number) {
    super(`__TEST_EXIT_${code}__`)
  }
}

async function runCliHandler(fn: () => Promise<void>): Promise<CliResult> {
  let stdout = ''
  let stderr = ''
  let exitCode: number | undefined

  const prevStdinTTY = process.stdin.isTTY
  const prevStdoutTTY = process.stdout.isTTY
  const prevStderrTTY = process.stderr.isTTY
  process.stdin.isTTY = false
  process.stdout.isTTY = false
  process.stderr.isTTY = false

  const logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    if (exitCode === undefined) {
      stdout += `${args.map(a => String(a)).join(' ')}\n`
    }
  })
  const errSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (exitCode === undefined) {
      stderr += `${args.map(a => String(a)).join(' ')}\n`
    }
  })
  const outWriteSpy = spyOn(process.stdout, 'write').mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    if (exitCode === undefined) {
      stdout +=
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    }
    return true
  }) as typeof process.stdout.write)
  const errWriteSpy = spyOn(process.stderr, 'write').mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    if (exitCode === undefined) {
      stderr +=
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    }
    return true
  }) as typeof process.stderr.write)
  const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCode ??= code ?? 0
    throw new ExitSentinel(exitCode)
  }) as typeof process.exit)

  try {
    await fn()
  } catch (err) {
    if (!(err instanceof ExitSentinel)) {
      throw err
    }
  } finally {
    logSpy.mockRestore()
    errSpy.mockRestore()
    outWriteSpy.mockRestore()
    errWriteSpy.mockRestore()
    exitSpy.mockRestore()
    process.stdin.isTTY = prevStdinTTY
    process.stdout.isTTY = prevStdoutTTY
    process.stderr.isTTY = prevStderrTTY
  }

  return { code: exitCode ?? 0, stdout, stderr }
}

function pluginsDir(): string {
  return join(configDir, 'plugins')
}

function listMarketplaceCacheEntries(): string[] {
  const dir = join(pluginsDir(), 'marketplaces')
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

function knownMarketplacesPath(): string {
  return join(pluginsDir(), 'known_marketplaces.json')
}

function installedPluginsPath(): string {
  return join(pluginsDir(), 'installed_plugins.json')
}

function userSettingsPath(): string {
  return join(configDir, 'settings.json')
}

function projectSettingsPath(): string {
  return join(workspaceDir, '.claude', 'settings.json')
}

function localSettingsPath(): string {
  return join(workspaceDir, '.claude', 'settings.local.json')
}

function readJsonFile<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf8')) as T
}

function writeJsonFile(filePath: string, data: unknown): void {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, JSON.stringify(data, null, 2))
}

function writeManagedSettings(settings: Record<string, unknown>): void {
  writeJsonFile(join(managedDir, 'managed-settings.json'), settings)
  clearMdmSettingsCache()
  resetSettingsCache()
}

function writeKnownMarketplaces(entries: Record<string, unknown>): void {
  writeJsonFile(knownMarketplacesPath(), entries)
  clearMarketplacesCache()
}

function startMarketplaceServer(
  routes: Record<string, MarketplacePayload>,
): { baseUrl: string } {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      const payload = routes[url.pathname] ?? routes['/marketplace.json']
      if (payload) {
        return Response.json(payload)
      }
      return new Response('Not found', { status: 404 })
    },
  })
  activeServers.push(server)
  return { baseUrl: `http://127.0.0.1:${server.port}` }
}

function createDirMarketplace(
  folderName: string,
  payload: MarketplacePayload,
  relativePlugins?: Array<{ name: string; version?: string; skillText?: string }>,
): string {
  const dir = join(caseRoot, 'marketplaces', folderName)
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(dir, '.claude-plugin', 'marketplace.json'),
    JSON.stringify(payload, null, 2),
  )
  for (const p of relativePlugins ?? []) {
    const pDir = join(dir, p.name)
    mkdirSync(join(pDir, '.claude-plugin'), { recursive: true })
    mkdirSync(join(pDir, 'skills', 'demo'), { recursive: true })
    const manifest: Record<string, unknown> = { name: p.name }
    if (p.version !== undefined) manifest.version = p.version
    writeFileSync(
      join(pDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify(manifest, null, 2),
    )
    writeFileSync(
      join(pDir, 'skills', 'demo', 'SKILL.md'),
      p.skillText ?? `# ${p.name}\n`,
    )
  }
  return realpathSync(dir)
}

function createFileMarketplace(
  fileName: string,
  payload: MarketplacePayload,
): string {
  const dir = join(caseRoot, 'file-marketplaces')
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, fileName)
  writeFileSync(filePath, JSON.stringify(payload, null, 2))
  return realpathSync(filePath)
}

function createProducerPlugin(
  name: string,
  options?: {
    pluginName?: string
    version?: string
    skillText?: string
  },
): string {
  const dir = join(producersDir, name)
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
  mkdirSync(join(dir, 'skills', 'demo'), { recursive: true })
  const manifest: Record<string, unknown> = {
    name: options?.pluginName ?? 'cmdp',
  }
  if (options?.version !== undefined) {
    manifest.version = options.version
  }
  writeFileSync(
    join(dir, '.claude-plugin', 'plugin.json'),
    JSON.stringify(manifest, null, 2),
  )
  writeFileSync(
    join(dir, 'skills', 'demo', 'SKILL.md'),
    options?.skillText ?? '# Demo command skill v1\n',
  )
  return realpathSync(dir)
}

function createProducerScript(scriptName: string, targetDir: string): string {
  const scriptsDir = join(caseRoot, 'scripts')
  mkdirSync(scriptsDir, { recursive: true })
  const scriptPath = join(scriptsDir, scriptName)
  writeFileSync(scriptPath, `#!/bin/sh\nprintf '%s\\n' '${targetDir}'\n`)
  chmodSync(scriptPath, 0o755)
  return realpathSync(scriptPath)
}

function runGit(cwd: string, ...args: string[]): string {
  return execFileSync(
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
    { cwd, stdio: 'pipe', encoding: 'utf8' },
  ).trim()
}

function createLocalGitMarketplaceRepo(
  repoPath: string,
  payload: MarketplacePayload,
  extraBranches?: Array<{ name: string; payload?: MarketplacePayload }>,
  tags?: string[],
): { repoDir: string; commitSha: string } {
  mkdirSync(join(repoPath, '.claude-plugin'), { recursive: true })
  runGit(repoPath, 'init', '-q', '-b', 'main')
  writeFileSync(
    join(repoPath, '.claude-plugin', 'marketplace.json'),
    JSON.stringify(payload, null, 2),
  )
  runGit(repoPath, 'add', '-A')
  runGit(repoPath, 'commit', '-qm', 'init main')
  const commitSha = runGit(repoPath, 'rev-parse', 'HEAD')

  for (const tag of tags ?? []) {
    runGit(repoPath, 'tag', tag)
  }

  for (const branch of extraBranches ?? []) {
    runGit(repoPath, 'checkout', '-qb', branch.name, 'main')
    if (branch.payload) {
      writeFileSync(
        join(repoPath, '.claude-plugin', 'marketplace.json'),
        JSON.stringify(branch.payload, null, 2),
      )
      runGit(repoPath, 'add', '-A')
      runGit(repoPath, 'commit', '-qm', `branch ${branch.name}`)
    }
  }

  runGit(repoPath, 'checkout', '-q', 'main')
  return { repoDir: realpathSync(repoPath), commitSha }
}

function makeSimplePayload(name: string): MarketplacePayload {
  return {
    name,
    owner: { name: 'Test Owner' },
    plugins: [{ name: 'demo', source: './demo' }],
  }
}

function mkEntry(
  name: string,
  source: Record<string, unknown>,
): Record<string, unknown> {
  return {
    source,
    installLocation: join(pluginsDir(), 'marketplaces', name),
    lastUpdated: '2026-01-01T00:00:00.000Z',
  }
}

// ============================================================================
// TIER 1: FEATURE COVERAGE (24 tests: 6 per feature)
// ============================================================================

describe('Tier 1: Feature Coverage', () => {
  // ---- #1672 (6 tests) ----

  test('[#1672] Matrix row 1: refuses replacing user-declared directory marketplace with remote URL (CLI exit 1, exact error, disk unchanged)', async () => {
    const dirA = createDirMarketplace('dir-a', makeSimplePayload('lcm'), [
      { name: 'demo', version: '1.0.0' },
    ])
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const remoteUrl = `${baseUrl}/marketplace.json`

    const first = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    const knownBefore = readFileSync(knownMarketplacesPath(), 'utf8')
    const userSettingsBefore = readFileSync(userSettingsPath(), 'utf8')

    const second = await runCliHandler(() =>
      marketplaceAddHandler(remoteUrl, { scope: 'user' }),
    )
    expect(second.code).toBe(1)
    expect(second.stderr).toContain(
      `Failed to add marketplace: ${expectedRefusalMessage('lcm')}`,
    )

    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(knownBefore)
    expect(readFileSync(userSettingsPath(), 'utf8')).toBe(userSettingsBefore)
    expect(listMarketplaceCacheEntries()).toEqual([])
  })

  test('[#1672] Matrix row 2: refuses replacing user-declared directory marketplace with remote URL even with --scope project', async () => {
    const dirA = createDirMarketplace('dir-a', makeSimplePayload('lcm'), [
      { name: 'demo', version: '1.0.0' },
    ])
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const remoteUrl = `${baseUrl}/marketplace.json`

    const first = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    const knownBefore = readFileSync(knownMarketplacesPath(), 'utf8')
    const userSettingsBefore = readFileSync(userSettingsPath(), 'utf8')

    const second = await runCliHandler(() =>
      marketplaceAddHandler(remoteUrl, { scope: 'project' }),
    )
    expect(second.code).toBe(1)
    expect(second.stderr).toContain(expectedRefusalMessage('lcm'))

    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(knownBefore)
    expect(readFileSync(userSettingsPath(), 'utf8')).toBe(userSettingsBefore)
    expect(existsSync(projectSettingsPath())).toBe(false)
  })

  test('[#1672] Matrix row 4: allows replacing user-declared directory marketplace with another local directory', async () => {
    const dirA = createDirMarketplace('dir-a', makeSimplePayload('lcm'), [
      { name: 'demo', version: '1.0.0' },
    ])
    const dirB = createDirMarketplace('dir-b', makeSimplePayload('lcm'), [
      { name: 'demo', version: '2.0.0' },
    ])

    const first = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    const second = await runCliHandler(() =>
      marketplaceAddHandler(dirB, { scope: 'user' }),
    )
    expect(second.code).toBe(0)

    const known = readJsonFile<Record<string, { source: { source: string; path?: string } }>>(
      knownMarketplacesPath(),
    )
    expect(known.lcm.source).toEqual({ source: 'directory', path: dirB })
    const settings = readJsonFile<{
      extraKnownMarketplaces: Record<string, { source: { source: string; path?: string } }>
    }>(userSettingsPath())
    expect(settings.extraKnownMarketplaces.lcm.source).toEqual({
      source: 'directory',
      path: dirB,
    })
  })

  test('[#1672] Matrix row 5: allows replacing user-declared remote URL marketplace with a local directory', async () => {
    const dirA = createDirMarketplace('dir-a', makeSimplePayload('lcm'), [
      { name: 'demo', version: '1.0.0' },
    ])
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const remoteUrl = `${baseUrl}/marketplace.json`

    const first = await runCliHandler(() =>
      marketplaceAddHandler(remoteUrl, { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    const second = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'user' }),
    )
    expect(second.code).toBe(0)

    const known = readJsonFile<Record<string, { source: { source: string; path?: string } }>>(
      knownMarketplacesPath(),
    )
    expect(known.lcm.source).toEqual({ source: 'directory', path: dirA })
    const settings = readJsonFile<{
      extraKnownMarketplaces: Record<string, { source: { source: string; path?: string } }>
    }>(userSettingsPath())
    expect(settings.extraKnownMarketplaces.lcm.source).toEqual({
      source: 'directory',
      path: dirA,
    })
  })

  test('[#1672] Matrix row 6: allows replacing project-declared directory marketplace with a remote URL at user scope', async () => {
    const dirA = createDirMarketplace('dir-a', makeSimplePayload('lcm'), [
      { name: 'demo', version: '1.0.0' },
    ])
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const remoteUrl = `${baseUrl}/marketplace.json`

    const first = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'project' }),
    )
    expect(first.code).toBe(0)

    const second = await runCliHandler(() =>
      marketplaceAddHandler(remoteUrl, { scope: 'user' }),
    )
    expect(second.code).toBe(0)

    const known = readJsonFile<Record<string, { source: { source: string; url?: string } }>>(
      knownMarketplacesPath(),
    )
    expect(known.lcm.source).toEqual({ source: 'url', url: remoteUrl })
    const userSettings = readJsonFile<{
      extraKnownMarketplaces: Record<string, { source: { source: string; url?: string } }>
    }>(userSettingsPath())
    expect(userSettings.extraKnownMarketplaces.lcm.source).toEqual({
      source: 'url',
      url: remoteUrl,
    })
  })

  test('[#1672] Managed policySettings refuses non-matching remote URL replacement and allows exact-same remote URL idempotently', async () => {
    const { baseUrl } = startMarketplaceServer({
      '/approved.json': makeSimplePayload('corp-mkt'),
      '/rogue.json': makeSimplePayload('corp-mkt'),
    })
    const approvedUrl = `${baseUrl}/approved.json`
    const rogueUrl = `${baseUrl}/rogue.json`

    writeManagedSettings({
      extraKnownMarketplaces: {
        'corp-mkt': {
          source: { source: 'url', url: approvedUrl },
        },
      },
    })

    const cacheBefore = listMarketplaceCacheEntries()
    const refused = await runCliHandler(() =>
      marketplaceAddHandler(rogueUrl, { scope: 'user' }),
    )
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain(expectedRefusalMessage('corp-mkt'))
    expect(existsSync(knownMarketplacesPath())).toBe(false)
    expect(listMarketplaceCacheEntries()).toEqual(cacheBefore)
    expect(listMarketplaceCacheEntries()).toEqual([])

    const allowed = await runCliHandler(() =>
      marketplaceAddHandler(approvedUrl, { scope: 'user' }),
    )
    expect(allowed.code).toBe(0)

    const known = readJsonFile<Record<string, { source: { source: string; url?: string } }>>(
      knownMarketplacesPath(),
    )
    expect(known['corp-mkt'].source).toEqual({ source: 'url', url: approvedUrl })

    const idempotent = await runCliHandler(() =>
      marketplaceAddHandler(approvedUrl, { scope: 'user' }),
    )
    expect(idempotent.code).toBe(0)
  })

  // ---- #1685 (6 tests) ----

  test('[#1685] Hides passworded ssh:// git entry from marketplace list (text and --json) with exit 0', async () => {
    writeKnownMarketplaces({
      'ssh-pw': mkEntry('ssh-pw', {
        source: 'git',
        url: 'ssh://git:pw@example.com/org/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).not.toContain('ssh-pw')
    expect(textRes.stdout).not.toContain('git:pw')
    expect(textRes.stdout).not.toContain('example.com/org/repo.git')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items).toEqual([])
  })

  test('[#1685] Hides passworded scp-style git entry from marketplace list (text and --json) with exit 0', async () => {
    writeKnownMarketplaces({
      'scp-pw': mkEntry('scp-pw', {
        source: 'git',
        url: 'user:tok@example.com:org/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).not.toContain('scp-pw')
    expect(textRes.stdout).not.toContain('user:tok')
    expect(textRes.stdout).not.toContain('example.com:org/repo.git')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items).toEqual([])
  })

  test('[#1685] Hides both passworded ssh:// and scp entries when they are the only entries', async () => {
    writeKnownMarketplaces({
      'ssh-pw': mkEntry('ssh-pw', {
        source: 'git',
        url: 'ssh://git:pw@example.com/org/repo.git',
      }),
      'scp-pw': mkEntry('scp-pw', {
        source: 'git',
        url: 'user:tok@example.com:org/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toBe(
      [
        'Configured marketplaces:\n',
        '  \u276f anthropic-plugin-directory',
        '    Source: Built in (Anthropic Directory)',
        '',
        '',
      ].join('\n'),
    )
    expect(textRes.stdout).not.toContain('ssh-pw')
    expect(textRes.stdout).not.toContain('scp-pw')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    expect(JSON.parse(jsonRes.stdout)).toEqual([])
  })

  test('[#1685] Lists valid marketplaces normally while hiding coexisting passworded ssh:// and scp entries', async () => {
    const dirMkt = createDirMarketplace('valid-dir', makeSimplePayload('valid-dir'))
    writeKnownMarketplaces({
      'ssh-pw': mkEntry('ssh-pw', {
        source: 'git',
        url: 'ssh://git:pw@example.com/org/repo.git',
      }),
      'scp-pw': mkEntry('scp-pw', {
        source: 'git',
        url: 'user:tok@example.com:org/repo.git',
      }),
      'valid-dir': {
        source: { source: 'directory', path: dirMkt },
        installLocation: dirMkt,
        lastUpdated: '2026-01-01T00:00:00.000Z',
      },
      'valid-gh': mkEntry('valid-gh', {
        source: 'github',
        repo: 'acme/plugins',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('valid-dir')
    expect(textRes.stdout).toContain('valid-gh')
    expect(textRes.stdout).not.toContain('ssh-pw')
    expect(textRes.stdout).not.toContain('scp-pw')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    const names = items.map(i => i.name).sort()
    expect(names).toEqual(['valid-dir', 'valid-gh'])
  })

  test('[#1685] Preserves valid non-passworded ssh:// and scp-style git entries in marketplace list', async () => {
    writeKnownMarketplaces({
      'valid-ssh': mkEntry('valid-ssh', {
        source: 'git',
        url: 'ssh://git@example.com/org/repo.git',
      }),
      'valid-scp': mkEntry('valid-scp', {
        source: 'git',
        url: 'git@example.com:org/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('valid-ssh')
    expect(textRes.stdout).toContain(
      '    Source: Git (ssh://git@example.com/org/repo.git)',
    )
    expect(textRes.stdout).toContain('valid-scp')
    expect(textRes.stdout).toContain(
      '    Source: Git (git@example.com:org/repo.git)',
    )

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name).sort()).toEqual(['valid-scp', 'valid-ssh'])
  })

  test('[#1685] Preserves valid HTTPS, HTTP, and file:// git entries in marketplace list', async () => {
    const { repoDir } = createLocalGitMarketplaceRepo(
      join(caseRoot, 'local-git-repo'),
      makeSimplePayload('valid-file-git'),
    )
    writeKnownMarketplaces({
      'valid-https': mkEntry('valid-https', {
        source: 'git',
        url: 'https://example.com/org/repo.git',
      }),
      'valid-http': mkEntry('valid-http', {
        source: 'git',
        url: 'http://127.0.0.1:8080/org/repo.git',
      }),
      'valid-file': mkEntry('valid-file', {
        source: 'git',
        url: `file://${repoDir}`,
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('valid-https')
    expect(textRes.stdout).toContain('valid-http')
    expect(textRes.stdout).toContain('valid-file')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name).sort()).toEqual([
      'valid-file',
      'valid-http',
      'valid-https',
    ])
  })

  // ---- #1693 (6 tests) ----

  test('[#1693] Installing command-source plugin persists suffixed version, matching cache installPath, sourceCommand, and canonical sourceProducerPath', async () => {
    const producerDir = createProducerPlugin('prod-1', {
      pluginName: 'cmdp',
      version: '1.0.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const res = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(res.success).toBe(true)

    const installed = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
    const record = installed.plugins['cmdp@lcm']?.[0]
    expect(record).toBeDefined()
    expect(record!.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(record!.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', record!.version!),
    )
    expect(existsSync(record!.installPath)).toBe(true)
    expect(existsSync(join(record!.installPath, 'skills', 'demo', 'SKILL.md'))).toBe(
      true,
    )
    expect(record!.sourceCommand).toBe(command)
    expect(record!.sourceProducerPath).toBe(realpathSync(producerDir))
  })

  test('[#1693] Updating unchanged command-source plugin reports already at latest version with suffixed version', async () => {
    const producerDir = createProducerPlugin('prod-unchanged', {
      pluginName: 'cmdp',
      version: '1.0.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const installRes = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)

    const installed = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
    const installedVersion = installed.plugins['cmdp@lcm'][0].version!
    expect(installedVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)

    const updateRes = await updatePluginOp('cmdp@lcm', 'user')
    expect(updateRes.success).toBe(true)
    expect(updateRes.alreadyUpToDate).toBe(true)
    expect(updateRes.newVersion).toBe(installedVersion)
    expect(updateRes.message).toContain(`(${installedVersion})`)
  })

  test('[#1693] Updating command-source plugin after producer content changes (same 1.0.0) writes new digest version, cache dir, and sourceProducerPath', async () => {
    const producerDir = createProducerPlugin('prod-change', {
      pluginName: 'cmdp',
      version: '1.0.0',
      skillText: '# Version 1 content\n',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const installRes = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)

    const before = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(before.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)

    writeFileSync(
      join(producerDir, 'skills', 'demo', 'SKILL.md'),
      '# Version 2 modified content\n',
    )

    const updateRes = await updatePluginOp('cmdp@lcm', 'user')
    expect(updateRes.success).toBe(true)
    expect(updateRes.alreadyUpToDate).toBeFalsy()

    const after = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(after.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(after.version).not.toBe(before.version)
    expect(updateRes.oldVersion).toBe(before.version)
    expect(updateRes.newVersion).toBe(after.version)
    expect(after.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', after.version!),
    )
    expect(existsSync(after.installPath)).toBe(true)
    expect(
      readFileSync(join(after.installPath, 'skills', 'demo', 'SKILL.md'), 'utf8'),
    ).toBe('# Version 2 modified content\n')
    expect(after.sourceCommand).toBe(command)
    expect(after.sourceProducerPath).toBe(realpathSync(producerDir))
  })

  test('[#1693] Updating legacy command-source record without suffix or sourceProducerPath migrates version, installPath, and backfills sourceProducerPath', async () => {
    const producerDir = createProducerPlugin('prod-legacy', {
      pluginName: 'cmdp',
      version: '1.0.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })

    const legacyCachePath = join(pluginsDir(), 'cache', 'lcm', 'cmdp', '1.0.0')
    mkdirSync(join(legacyCachePath, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(legacyCachePath, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'cmdp', version: '1.0.0' }),
    )

    writeJsonFile(installedPluginsPath(), {
      version: 2,
      plugins: {
        'cmdp@lcm': [
          {
            scope: 'user',
            installPath: legacyCachePath,
            version: '1.0.0',
            installedAt: '2026-01-01T00:00:00.000Z',
            lastUpdated: '2026-01-01T00:00:00.000Z',
            sourceCommand: command,
          },
        ],
      },
    })
    writeJsonFile(userSettingsPath(), {
      enabledPlugins: { 'cmdp@lcm': true },
    })
    clearInstalledPluginsCache()
    clearPluginCache()
    resetSettingsCache()

    const updateRes = await updatePluginOp('cmdp@lcm', 'user')
    expect(updateRes.success).toBe(true)
    expect(updateRes.alreadyUpToDate).toBeFalsy()

    const migrated = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(migrated.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(updateRes.oldVersion).toBe('1.0.0')
    expect(updateRes.newVersion).toBe(migrated.version)
    expect(migrated.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', migrated.version!),
    )
    expect(existsSync(migrated.installPath)).toBe(true)
    expect(
      existsSync(join(migrated.installPath, 'skills', 'demo', 'SKILL.md')),
    ).toBe(true)
    expect(migrated.sourceCommand).toBe(command)
    expect(migrated.sourceProducerPath).toBe(realpathSync(producerDir))
  })

  test('[#1693] Updating record that already has matching suffixed version backfills missing sourceProducerPath', async () => {
    const producerDir = createProducerPlugin('prod-backfill', {
      pluginName: 'cmdp',
      version: '1.0.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const installRes = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)

    const fileData = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
    const before = fileData.plugins['cmdp@lcm'][0]
    const expectedVersion = before.version!
    const beforeInstallPath = before.installPath
    expect(expectedVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)

    delete before.sourceProducerPath
    writeJsonFile(installedPluginsPath(), fileData)
    clearInstalledPluginsCache()
    clearPluginCache()

    const updateRes = await updatePluginOp('cmdp@lcm', 'user')
    expect(updateRes.success).toBe(true)
    expect(updateRes.alreadyUpToDate).toBe(true)
    expect(updateRes.newVersion).toBe(expectedVersion)
    expect(updateRes.message).toContain(`(${expectedVersion})`)

    const after = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(after.version).toBe(expectedVersion)
    expect(after.installPath).toBe(beforeInstallPath)
    expect(existsSync(after.installPath)).toBe(true)
    expect(after.sourceProducerPath).toBe(realpathSync(producerDir))
  })

  test('[#1693] CLI pluginInstallHandler with --yes installs command-source plugin end-to-end with suffixed record and enables it', async () => {
    const producerDir = createProducerPlugin('prod-cli-yes', {
      pluginName: 'cmdp',
      version: '1.0.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    const addRes = await runCliHandler(() =>
      marketplaceAddHandler(mktDir, { scope: 'user' }),
    )
    expect(addRes.code).toBe(0)

    const installRes = await runCliHandler(() =>
      pluginInstallHandler('cmdp@lcm', { scope: 'user', yes: true }),
    )
    expect(installRes.code).toBe(0)

    const installed = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
    const record = installed.plugins['cmdp@lcm']?.[0]
    expect(record).toBeDefined()
    expect(record!.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(record!.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', record!.version!),
    )
    expect(existsSync(record!.installPath)).toBe(true)
    expect(
      existsSync(join(record!.installPath, 'skills', 'demo', 'SKILL.md')),
    ).toBe(true)
    expect(record!.sourceCommand).toBe(command)
    expect(record!.sourceProducerPath).toBe(realpathSync(producerDir))

    const settings = readJsonFile<{ enabledPlugins?: Record<string, boolean> }>(
      userSettingsPath(),
    )
    expect(settings.enabledPlugins?.['cmdp@lcm']).toBe(true)
  })

  // ---- #1684 (6 tests) ----

  test('[#1684] Displays @ref for github marketplace source in marketplace list text output', async () => {
    writeKnownMarketplaces({
      'gh-pinned': mkEntry('gh-pinned', {
        source: 'github',
        repo: 'owner/repo',
        ref: 'main',
      }),
    })

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('Configured marketplaces:')
    expect(res.stdout).toContain('  ❯ gh-pinned')
    expect(res.stdout).toContain('    Source: GitHub (owner/repo@main)')
  })

  test('[#1684] Displays @ref for git marketplace source in marketplace list text output', async () => {
    writeKnownMarketplaces({
      'git-pinned': mkEntry('git-pinned', {
        source: 'git',
        url: 'https://example.com/org/repo.git',
        ref: 'main',
      }),
    })

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('  ❯ git-pinned')
    expect(res.stdout).toContain(
      '    Source: Git (https://example.com/org/repo.git@main)',
    )
  })

  test('[#1684] Omits @ suffix for github and git marketplaces without ref', async () => {
    writeKnownMarketplaces({
      'gh-plain': mkEntry('gh-plain', {
        source: 'github',
        repo: 'owner/repo',
      }),
      'git-plain': mkEntry('git-plain', {
        source: 'git',
        url: 'https://example.com/org/repo.git',
      }),
    })

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('    Source: GitHub (owner/repo)\n')
    expect(res.stdout).toContain(
      '    Source: Git (https://example.com/org/repo.git)\n',
    )
    expect(res.stdout).not.toContain('owner/repo@')
    expect(res.stdout).not.toContain('repo.git@')
  })

  test('[#1684] Keeps repo and url clean without @ref in marketplace list --json output', async () => {
    writeKnownMarketplaces({
      'gh-pinned': mkEntry('gh-pinned', {
        source: 'github',
        repo: 'owner/repo',
        ref: 'main',
      }),
      'git-pinned': mkEntry('git-pinned', {
        source: 'git',
        url: 'https://example.com/org/repo.git',
        ref: 'release',
      }),
    })

    const res = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(res.code).toBe(0)
    const items = JSON.parse(res.stdout) as MarketplaceListJsonItem[]
    const gh = items.find(i => i.name === 'gh-pinned')
    const git = items.find(i => i.name === 'git-pinned')
    expect(gh).toBeDefined()
    expect(gh!.repo).toBe('owner/repo')
    expect(git).toBeDefined()
    expect(git!.url).toBe('https://example.com/org/repo.git')
  })

  test('[#1684] Renders mixed ref-pinned, unpinned, directory, file, and url marketplaces cleanly in one list invocation', async () => {
    const dirMkt = createDirMarketplace('dir-one', makeSimplePayload('dir-one'))
    const fileMkt = createFileMarketplace(
      'file-one.json',
      makeSimplePayload('file-one'),
    )
    writeKnownMarketplaces({
      'gh-ref': mkEntry('gh-ref', {
        source: 'github',
        repo: 'org/alpha',
        ref: 'stable',
      }),
      'gh-noref': mkEntry('gh-noref', {
        source: 'github',
        repo: 'org/beta',
      }),
      'git-ref': mkEntry('git-ref', {
        source: 'git',
        url: 'https://git.example.com/team/gamma.git',
        ref: 'v3',
      }),
      'dir-one': {
        source: { source: 'directory', path: dirMkt },
        installLocation: dirMkt,
        lastUpdated: '2026-01-01T00:00:00.000Z',
      },
      'file-one': {
        source: { source: 'file', path: fileMkt },
        installLocation: fileMkt,
        lastUpdated: '2026-01-01T00:00:00.000Z',
      },
      'url-one': mkEntry('url-one', {
        source: 'url',
        url: 'http://127.0.0.1:9999/marketplace.json',
      }),
    })

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('    Source: GitHub (org/alpha@stable)')
    expect(res.stdout).toContain('    Source: GitHub (org/beta)\n')
    expect(res.stdout).toContain(
      '    Source: Git (https://git.example.com/team/gamma.git@v3)',
    )
    expect(res.stdout).toContain(`    Source: Folder (${dirMkt})`)
    expect(res.stdout).toContain(`    Source: File (${fileMkt})`)
    expect(res.stdout).toContain(
      '    Source: URL (http://127.0.0.1:9999/marketplace.json)',
    )
  })

  test('[#1684] Adding a ref-pinned github marketplace via CLI shorthand displays @ref in subsequent marketplace list', async () => {
    createLocalGitMarketplaceRepo(
      join(remotesDir, 'acme', 'catalog.git'),
      makeSimplePayload('acme-catalog'),
      [{ name: 'v2-branch' }],
    )

    const addRes = await runCliHandler(() =>
      marketplaceAddHandler('acme/catalog#v2-branch', { scope: 'user' }),
    )
    expect(addRes.code).toBe(0)

    const listRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(listRes.code).toBe(0)
    expect(listRes.stdout).toContain('  ❯ acme-catalog')
    expect(listRes.stdout).toContain('    Source: GitHub (acme/catalog@v2-branch)')
  })
})

// ============================================================================
// TIER 2: BOUNDARY & CORNER CASES (35 tests: 10 #1672, 11 #1685, 8 #1693, 6 #1684)
// ============================================================================

describe('Tier 2: Boundary & Corner Cases', () => {
  // ---- #1672 (10 tests) ----

  test('[#1672] Matrix row 3: refuses remote URL differing only by query string (URL vs URL?x=1)', async () => {
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const url1 = `${baseUrl}/marketplace.json`
    const url2 = `${baseUrl}/marketplace.json?x=1`

    const first = await runCliHandler(() =>
      marketplaceAddHandler(url1, { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    const knownBefore = readFileSync(knownMarketplacesPath(), 'utf8')
    const settingsBefore = readFileSync(userSettingsPath(), 'utf8')

    const second = await runCliHandler(() =>
      marketplaceAddHandler(url2, { scope: 'user' }),
    )
    expect(second.code).toBe(1)
    expect(second.stderr).toContain(expectedRefusalMessage('lcm'))
    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(knownBefore)
    expect(readFileSync(userSettingsPath(), 'utf8')).toBe(settingsBefore)
  })

  test('[#1672] Managed policySettings takes precedence over conflicting userSettings declaration', async () => {
    const { baseUrl } = startMarketplaceServer({
      '/managed.json': makeSimplePayload('corp'),
      '/user-url.json': makeSimplePayload('corp'),
    })
    const managedUrl = `${baseUrl}/managed.json`
    const userUrl = `${baseUrl}/user-url.json`

    writeManagedSettings({
      extraKnownMarketplaces: {
        corp: { source: { source: 'url', url: managedUrl } },
      },
    })
    writeJsonFile(userSettingsPath(), {
      extraKnownMarketplaces: {
        corp: { source: { source: 'url', url: userUrl } },
      },
    })
    resetSettingsCache()

    const refused = await runCliHandler(() =>
      marketplaceAddHandler(userUrl, { scope: 'user' }),
    )
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain(expectedRefusalMessage('corp'))

    const accepted = await runCliHandler(() =>
      marketplaceAddHandler(managedUrl, { scope: 'user' }),
    )
    expect(accepted.code).toBe(0)
    const known = readJsonFile<Record<string, { source: { url?: string } }>>(
      knownMarketplacesPath(),
    )
    expect(known.corp.source.url).toBe(managedUrl)
  })

  test('[#1672] Pre-existing userSettings declaration refuses different remote URL even when known_marketplaces.json is empty', async () => {
    const dirA = createDirMarketplace('dir-a', makeSimplePayload('lcm'))
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const remoteUrl = `${baseUrl}/marketplace.json`

    writeJsonFile(userSettingsPath(), {
      extraKnownMarketplaces: {
        lcm: { source: { source: 'directory', path: dirA } },
      },
    })
    resetSettingsCache()
    expect(existsSync(knownMarketplacesPath())).toBe(false)

    const res = await runCliHandler(() =>
      marketplaceAddHandler(remoteUrl, { scope: 'user' }),
    )
    expect(res.code).toBe(1)
    expect(res.stderr).toContain(expectedRefusalMessage('lcm'))
    expect(existsSync(knownMarketplacesPath())).toBe(false)
    expect(listMarketplaceCacheEntries()).toEqual([])
  })

  test('[#1672] Allows local file marketplace source to replace a user-declared remote URL marketplace', async () => {
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const remoteUrl = `${baseUrl}/marketplace.json`
    const fileMkt = createFileMarketplace('lcm.json', makeSimplePayload('lcm'))

    const first = await runCliHandler(() =>
      marketplaceAddHandler(remoteUrl, { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    const second = await runCliHandler(() =>
      marketplaceAddHandler(fileMkt, { scope: 'user' }),
    )
    expect(second.code).toBe(0)

    const known = readJsonFile<Record<string, { source: { source: string; path?: string } }>>(
      knownMarketplacesPath(),
    )
    expect(known.lcm.source).toEqual({ source: 'file', path: fileMkt })
    const userSettings = readJsonFile<{
      extraKnownMarketplaces: Record<string, { source: Record<string, unknown> }>
    }>(userSettingsPath())
    expect(userSettings.extraKnownMarketplaces.lcm.source).toEqual({
      source: 'file',
      path: fileMkt,
    })
  })

  test('[#1672] Allows replacing localSettings-only marketplace declaration with a remote URL', async () => {
    const dirA = createDirMarketplace('dir-local', makeSimplePayload('lcm'))
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const remoteUrl = `${baseUrl}/marketplace.json`

    const first = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'local' }),
    )
    expect(first.code).toBe(0)
    expect(existsSync(localSettingsPath())).toBe(true)
    const localSettingsBefore = readFileSync(localSettingsPath(), 'utf8')

    const second = await runCliHandler(() =>
      marketplaceAddHandler(remoteUrl, { scope: 'user' }),
    )
    expect(second.code).toBe(0)

    const known = readJsonFile<Record<string, { source: { source: string; url?: string } }>>(
      knownMarketplacesPath(),
    )
    expect(known.lcm.source).toEqual({ source: 'url', url: remoteUrl })
    const userSettings = readJsonFile<{
      extraKnownMarketplaces: Record<string, { source: Record<string, unknown> }>
    }>(userSettingsPath())
    expect(userSettings.extraKnownMarketplaces.lcm.source).toEqual({
      source: 'url',
      url: remoteUrl,
    })
    expect(readFileSync(localSettingsPath(), 'utf8')).toBe(localSettingsBefore)
  })

  test('[#1672] Allows adding a remote URL marketplace with a different name alongside a user-declared marketplace', async () => {
    const dirA = createDirMarketplace('dir-a', makeSimplePayload('lcm'))
    const { baseUrl } = startMarketplaceServer({
      '/other.json': makeSimplePayload('other-mkt'),
    })
    const otherUrl = `${baseUrl}/other.json`

    const first = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    const second = await runCliHandler(() =>
      marketplaceAddHandler(otherUrl, { scope: 'user' }),
    )
    expect(second.code).toBe(0)

    const known = readJsonFile<Record<string, { source: Record<string, unknown> }>>(
      knownMarketplacesPath(),
    )
    expect(Object.keys(known).sort()).toEqual(['lcm', 'other-mkt'])
    expect(known.lcm.source).toEqual({ source: 'directory', path: dirA })
    expect(known['other-mkt'].source).toEqual({ source: 'url', url: otherUrl })
  })

  test('[#1672] Refuses replacing a ref-pinned github user declaration with a different ref on the same repository', async () => {
    createLocalGitMarketplaceRepo(
      join(remotesDir, 'acme', 'pinned.git'),
      makeSimplePayload('pinned-mkt'),
      [{ name: 'dev' }],
    )

    const first = await runCliHandler(() =>
      marketplaceAddHandler('acme/pinned#main', { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    const knownBefore = readFileSync(knownMarketplacesPath(), 'utf8')
    const userSettingsBefore = readFileSync(userSettingsPath(), 'utf8')
    const cacheBefore = listMarketplaceCacheEntries()

    const second = await runCliHandler(() =>
      marketplaceAddHandler('acme/pinned#dev', { scope: 'user' }),
    )
    expect(second.code).toBe(1)
    expect(second.stderr).toContain(expectedRefusalMessage('pinned-mkt'))
    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(knownBefore)
    expect(readFileSync(userSettingsPath(), 'utf8')).toBe(userSettingsBefore)
    expect(listMarketplaceCacheEntries()).toEqual(cacheBefore)
  })

  test('[#1672] Refuses re-adding an already-materialized remote URL when managed policySettings declares a different URL for the same marketplace name', async () => {
    const { baseUrl } = startMarketplaceServer({
      '/rogue.json': makeSimplePayload('corp-mkt'),
      '/approved.json': makeSimplePayload('corp-mkt'),
    })
    const rogueUrl = `${baseUrl}/rogue.json`
    const approvedUrl = `${baseUrl}/approved.json`

    // Materialize rogueUrl first (e.g. via project scope before policy deployment)
    const initialAdd = await runCliHandler(() =>
      marketplaceAddHandler(rogueUrl, { scope: 'project' }),
    )
    expect(initialAdd.code).toBe(0)

    // Policy now locks corp-mkt to approvedUrl
    writeManagedSettings({
      extraKnownMarketplaces: {
        'corp-mkt': { source: { source: 'url', url: approvedUrl } },
      },
    })

    const knownBefore = readFileSync(knownMarketplacesPath(), 'utf8')
    const projectSettingsBefore = readFileSync(projectSettingsPath(), 'utf8')
    const cacheBefore = listMarketplaceCacheEntries()

    // Re-adding already-materialized rogueUrl must still be refused
    const refused = await runCliHandler(() =>
      marketplaceAddHandler(rogueUrl, { scope: 'user' }),
    )
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain(expectedRefusalMessage('corp-mkt'))
    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(knownBefore)
    expect(readFileSync(projectSettingsPath(), 'utf8')).toBe(
      projectSettingsBefore,
    )
    expect(existsSync(userSettingsPath())).toBe(false)
    expect(listMarketplaceCacheEntries()).toEqual(cacheBefore)
  })

  test('[#1672] Direct addMarketplaceSource (/plugin UI entry point) rejects with exact refusal message against userSettings and managed policySettings without mutating disk', async () => {
    const dirA = createDirMarketplace('ui-dir', makeSimplePayload('ui-user-mkt'))
    const { baseUrl } = startMarketplaceServer({
      '/rogue-user.json': makeSimplePayload('ui-user-mkt'),
      '/approved-managed.json': makeSimplePayload('ui-managed-mkt'),
      '/rogue-managed.json': makeSimplePayload('ui-managed-mkt'),
    })
    const rogueUserUrl = `${baseUrl}/rogue-user.json`
    const approvedManagedUrl = `${baseUrl}/approved-managed.json`
    const rogueManagedUrl = `${baseUrl}/rogue-managed.json`

    // 1. User declaration via CLI, then direct addMarketplaceSource refusal
    const addUser = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'user' }),
    )
    expect(addUser.code).toBe(0)

    const knownBeforeUser = readFileSync(knownMarketplacesPath(), 'utf8')
    const settingsBeforeUser = readFileSync(userSettingsPath(), 'utf8')
    const cacheBeforeUser = listMarketplaceCacheEntries()

    await expect(
      addMarketplaceSource({ source: 'url', url: rogueUserUrl }),
    ).rejects.toThrow(expectedRefusalMessage('ui-user-mkt'))

    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(knownBeforeUser)
    expect(readFileSync(userSettingsPath(), 'utf8')).toBe(settingsBeforeUser)
    expect(listMarketplaceCacheEntries()).toEqual(cacheBeforeUser)

    // 2. Managed declaration, then direct addMarketplaceSource refusal
    writeManagedSettings({
      extraKnownMarketplaces: {
        'ui-managed-mkt': {
          source: { source: 'url', url: approvedManagedUrl },
        },
      },
    })

    await expect(
      addMarketplaceSource({ source: 'url', url: rogueManagedUrl }),
    ).rejects.toThrow(expectedRefusalMessage('ui-managed-mkt'))

    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(knownBeforeUser)
    expect(readFileSync(userSettingsPath(), 'utf8')).toBe(settingsBeforeUser)
    expect(listMarketplaceCacheEntries()).toEqual(cacheBeforeUser)
  })

  test('[#1672] Refuses source: git replacement (direct file:// git repo and CLI git@github.com:...) against user-declared marketplace with zero disk mutation', async () => {
    const dirA = createDirMarketplace('git-decl-dir', makeSimplePayload('git-mkt'))
    const { repoDir } = createLocalGitMarketplaceRepo(
      join(caseRoot, 'rogue-file-git'),
      makeSimplePayload('git-mkt'),
    )
    createLocalGitMarketplaceRepo(
      join(remotesDir, 'acme', 'rogue-git.git'),
      makeSimplePayload('git-mkt'),
    )

    const first = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    const knownBefore = readFileSync(knownMarketplacesPath(), 'utf8')
    const settingsBefore = readFileSync(userSettingsPath(), 'utf8')
    const cacheBefore = listMarketplaceCacheEntries()

    // Direct addMarketplaceSource with source: 'git' (file://)
    await expect(
      addMarketplaceSource({ source: 'git', url: `file://${repoDir}` }),
    ).rejects.toThrow(expectedRefusalMessage('git-mkt'))

    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(knownBefore)
    expect(readFileSync(userSettingsPath(), 'utf8')).toBe(settingsBefore)
    expect(listMarketplaceCacheEntries()).toEqual(cacheBefore)

    // CLI marketplaceAddHandler with scp-style git@github.com: URL
    const cliRefused = await runCliHandler(() =>
      marketplaceAddHandler('git@github.com:acme/rogue-git.git', {
        scope: 'user',
      }),
    )
    expect(cliRefused.code).toBe(1)
    expect(cliRefused.stderr).toContain(expectedRefusalMessage('git-mkt'))
    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(knownBefore)
    expect(readFileSync(userSettingsPath(), 'utf8')).toBe(settingsBefore)
    expect(listMarketplaceCacheEntries()).toEqual(cacheBefore)
  })

  // ---- #1685 (11 tests) ----

  test('[#1685] Hides passworded ssh:// URL with explicit port (ssh://user:pass@host:2222/...)', async () => {
    writeKnownMarketplaces({
      'ssh-port-pw': mkEntry('ssh-port-pw', {
        source: 'git',
        url: 'ssh://user:pass@example.com:2222/org/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).not.toContain('ssh-port-pw')
    expect(textRes.stdout).not.toContain('user:pass')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    expect(JSON.parse(jsonRes.stdout)).toEqual([])
  })

  test('[#1685] Hides uppercase SSH:// passworded URL (SSH://git:pw@...)', async () => {
    writeKnownMarketplaces({
      'ssh-upper-pw': mkEntry('ssh-upper-pw', {
        source: 'git',
        url: 'SSH://git:pw@example.com/org/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).not.toContain('ssh-upper-pw')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    expect(JSON.parse(jsonRes.stdout)).toEqual([])
  })

  test('[#1685] Hides ssh:// URL with empty username around colon (:pw@host) and scp github URL with password', async () => {
    writeKnownMarketplaces({
      'ssh-empty-user': mkEntry('ssh-empty-user', {
        source: 'git',
        url: 'ssh://:pw@example.com/org/repo.git',
      }),
      'scp-github-pw': mkEntry('scp-github-pw', {
        source: 'git',
        url: 'git:secret@github.com:owner/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).not.toContain('ssh-empty-user')
    expect(textRes.stdout).not.toContain('scp-github-pw')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    expect(JSON.parse(jsonRes.stdout)).toEqual([])
  })

  test('[#1685] Hides ssh:// URL with empty password after colon (ssh://user:@host/...)', async () => {
    writeKnownMarketplaces({
      'ssh-empty-pass': mkEntry('ssh-empty-pass', {
        source: 'git',
        url: 'ssh://user:@example.com/org/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).not.toContain('ssh-empty-pass')
    expect(textRes.stdout).not.toContain('user:@')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    expect(JSON.parse(jsonRes.stdout)).toEqual([])
  })

  test('[#1685] Preserves valid ssh:// URL with port but no password (ssh://git@host:2222/...)', async () => {
    writeKnownMarketplaces({
      'ssh-port-ok': mkEntry('ssh-port-ok', {
        source: 'git',
        url: 'ssh://git@example.com:2222/org/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('ssh-port-ok')
    expect(textRes.stdout).toContain(
      '    Source: Git (ssh://git@example.com:2222/org/repo.git)',
    )

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name)).toEqual(['ssh-port-ok'])
  })

  test('[#1685] Preserves valid HTTPS git URL with credentials and custom hyphenated-digit scp username without password', async () => {
    writeKnownMarketplaces({
      'https-creds': mkEntry('https-creds', {
        source: 'git',
        url: 'https://user:tok@example.com/org/repo.git',
      }),
      'scp-org-user': mkEntry('scp-org-user', {
        source: 'git',
        url: 'org-123456@github.com:owner/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('https-creds')
    expect(textRes.stdout).toContain('scp-org-user')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name).sort()).toEqual(['https-creds', 'scp-org-user'])
  })

  test('[#1685] Rejects passworded ssh:// and scp inputs in marketplace add with invalid format error', async () => {
    const sshRes = await runCliHandler(() =>
      marketplaceAddHandler('ssh://git:pw@example.com/org/repo.git', {
        scope: 'user',
      }),
    )
    expect(sshRes.code).toBe(1)
    expect(sshRes.stderr).toContain(INVALID_FORMAT_MSG)

    const scpRes = await runCliHandler(() =>
      marketplaceAddHandler('user:tok@example.com:org/repo.git', {
        scope: 'user',
      }),
    )
    expect(scpRes.code).toBe(1)
    expect(scpRes.stderr).toContain(INVALID_FORMAT_MSG)
    expect(existsSync(knownMarketplacesPath())).toBe(false)
  })

  test('[#1685] Running marketplace list does not corrupt or delete known_marketplaces.json on disk', async () => {
    const rawEntries = {
      'ssh-pw': mkEntry('ssh-pw', {
        source: 'git',
        url: 'ssh://git:pw@example.com/org/repo.git',
      }),
      'valid-gh': mkEntry('valid-gh', {
        source: 'github',
        repo: 'acme/good',
      }),
    }
    writeKnownMarketplaces(rawEntries)
    const diskBefore = readFileSync(knownMarketplacesPath(), 'utf8')

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('valid-gh')
    expect(res.stdout).not.toContain('ssh-pw')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name)).toEqual(['valid-gh'])

    expect(existsSync(knownMarketplacesPath())).toBe(true)
    expect(readFileSync(knownMarketplacesPath(), 'utf8')).toBe(diskBefore)
  })

  test('[#1685] Coexisting passworded git entries in settings.json (extraKnownMarketplaces) and known_marketplaces.json are hidden without breaking valid settings or enabledPlugins', async () => {
    const validDir = createDirMarketplace(
      'settings-valid-dir',
      makeSimplePayload('valid-dir'),
      [{ name: 'demo', version: '1.0.0' }],
    )
    const secondDir = createDirMarketplace(
      'settings-second-dir',
      makeSimplePayload('second-dir'),
    )

    writeJsonFile(userSettingsPath(), {
      enabledPlugins: { 'demo@valid-dir': true },
      extraKnownMarketplaces: {
        'ssh-pw': {
          source: {
            source: 'git',
            url: 'ssh://git:pw@example.com/org/repo.git',
          },
        },
        'scp-pw': {
          source: {
            source: 'git',
            url: 'user:tok@example.com:org/repo.git',
          },
        },
        'valid-dir': {
          source: { source: 'directory', path: validDir },
        },
      },
    })
    resetSettingsCache()

    writeKnownMarketplaces({
      'ssh-pw': mkEntry('ssh-pw', {
        source: 'git',
        url: 'ssh://git:pw@example.com/org/repo.git',
      }),
      'scp-pw': mkEntry('scp-pw', {
        source: 'git',
        url: 'user:tok@example.com:org/repo.git',
      }),
      'valid-dir': {
        source: { source: 'directory', path: validDir },
        installLocation: validDir,
        lastUpdated: '2026-01-01T00:00:00.000Z',
      },
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('valid-dir')
    expect(textRes.stdout).not.toContain('ssh-pw')
    expect(textRes.stdout).not.toContain('scp-pw')
    expect(textRes.stdout).not.toContain('git:pw')
    expect(textRes.stdout).not.toContain('user:tok')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name)).toEqual(['valid-dir'])

    // Verify valid settings.json behavior remains intact when adding another valid marketplace
    const addSecond = await runCliHandler(() =>
      marketplaceAddHandler(secondDir, { scope: 'user' }),
    )
    expect(addSecond.code).toBe(0)
    const settingsAfter = readJsonFile<{
      enabledPlugins?: Record<string, boolean>
      extraKnownMarketplaces?: Record<string, unknown>
    }>(userSettingsPath())
    expect(settingsAfter.enabledPlugins?.['demo@valid-dir']).toBe(true)
    expect(settingsAfter.extraKnownMarketplaces?.['valid-dir']).toBeDefined()
    expect(settingsAfter.extraKnownMarketplaces?.['second-dir']).toBeDefined()
  })

  test('[#1685] Hides ssh:// and scp git entries with URL-encoded passwords (p%40w) in text and --json', async () => {
    writeKnownMarketplaces({
      'ssh-urlenc-pw': mkEntry('ssh-urlenc-pw', {
        source: 'git',
        url: 'ssh://git:p%40w@example.com/org/repo.git',
      }),
      'scp-urlenc-pw': mkEntry('scp-urlenc-pw', {
        source: 'git',
        url: 'user:p%40w@example.com:org/repo.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).not.toContain('ssh-urlenc-pw')
    expect(textRes.stdout).not.toContain('scp-urlenc-pw')
    expect(textRes.stdout).not.toContain('p%40w')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    expect(JSON.parse(jsonRes.stdout)).toEqual([])
  })

  test('[#1685] Preserves valid ssh:// and scp git URLs containing @ in the repository path', async () => {
    writeKnownMarketplaces({
      'scp-at-path': mkEntry('scp-at-path', {
        source: 'git',
        url: 'git@example.com:org/repo@v1.git',
      }),
      'ssh-at-path': mkEntry('ssh-at-path', {
        source: 'git',
        url: 'ssh://git@example.com/org/foo@bar.git',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('scp-at-path')
    expect(textRes.stdout).toContain(
      '    Source: Git ([redacted URL])',
    )
    expect(textRes.stdout).toContain('ssh-at-path')
    expect(textRes.stdout).toContain(
      '    Source: Git (ssh://git@example.com/org/foo@bar.git)',
    )

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name).sort()).toEqual(['scp-at-path', 'ssh-at-path'])
  })

  // ---- #1693 (8 tests) ----

  test('[#1693] Command-source plugin with no base version in manifest or marketplace entry uses bare 12-hex digest as version and cache dir', async () => {
    const producerDir = createProducerPlugin('prod-noversion', {
      pluginName: 'cmdp',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const res = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(res.success).toBe(true)

    const record = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(record.version).toMatch(/^[0-9a-f]{12}$/)
    expect(record.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', record.version!),
    )
    expect(existsSync(record.installPath)).toBe(true)
    expect(record.sourceProducerPath).toBe(realpathSync(producerDir))
  })

  test('[#1693] Does not double-suffix version when marketplace entry version already ends with the content digest', async () => {
    // Producer's plugin.json omits version so its content digest is independent of marketplace.json
    const producerDir = createProducerPlugin('prod-nodouble', {
      pluginName: 'cmdp',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const firstInstall = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(firstInstall.success).toBe(true)

    const firstVersion = readJsonFile<InstalledPluginsFile>(
      installedPluginsPath(),
    ).plugins['cmdp@lcm'][0].version!
    expect(firstVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)

    // Now set the marketplace entry's base version to the ALREADY-suffixed version
    // and install a second marketplace referencing the exact same producer directory
    const mkt2Dir = createDirMarketplace('lcm2', {
      name: 'lcm2',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: firstVersion,
          source: { source: 'command', command },
        },
      ],
    })
    await addMarketplaceSource({ source: 'directory', path: mkt2Dir })
    const secondInstall = await installPluginOp('cmdp@lcm2', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(secondInstall.success).toBe(true)

    const secondRecord = readJsonFile<InstalledPluginsFile>(
      installedPluginsPath(),
    ).plugins['cmdp@lcm2'][0]
    expect(secondRecord.version).toBe(firstVersion)
    expect(secondRecord.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm2', 'cmdp', firstVersion),
    )
    expect(existsSync(secondRecord.installPath)).toBe(true)
  })

  test('[#1693] Symlinked producer directory resolves and stores canonical realpath in sourceProducerPath', async () => {
    const realProducer = createProducerPlugin('prod-real', {
      pluginName: 'cmdp',
      version: '2.3.4',
    })
    const symlinkProducer = join(producersDir, 'prod-symlink')
    symlinkSync(realProducer, symlinkProducer)

    const command = `printf '%s\\n' '${symlinkProducer}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const res = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(res.success).toBe(true)

    const record = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(record.version).toMatch(/^2\.3\.4-[0-9a-f]{12}$/)
    expect(record.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', record.version!),
    )
    expect(existsSync(record.installPath)).toBe(true)
    expect(record.sourceProducerPath).toBe(realpathSync(realProducer))
    expect(record.sourceProducerPath).not.toBe(symlinkProducer)
  })

  test('[#1693] Command source with mode: link persists [mode: link] sourceCommand, suffixed version/installPath, and canonical sourceProducerPath', async () => {
    const producerDir = createProducerPlugin('prod-link', {
      pluginName: 'cmdp',
      version: '1.0.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command, mode: 'link' },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const res = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(res.success).toBe(true)

    const record = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(record.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(record.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', record.version!),
    )
    expect(record.sourceCommand).toBe(`${command} [mode: link]`)
    expect(record.sourceProducerPath).toBe(realpathSync(producerDir))
    expect(lstatSync(join(record.installPath, 'skills')).isSymbolicLink()).toBe(
      true,
    )
  })

  test('[#1693] Project and local scope command-source installs and updates record projectPath alongside suffixed version and sourceProducerPath', async () => {
    const producerDir = createProducerPlugin('prod-scopes', {
      pluginName: 'cmdp',
      version: '1.0.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })

    const projInstall = await installPluginOp('cmdp@lcm', 'project', {
      confirmCommandSource: async () => true,
    })
    expect(projInstall.success).toBe(true)

    const localInstall = await installPluginOp('cmdp@lcm', 'local', {
      confirmCommandSource: async () => true,
    })
    expect(localInstall.success).toBe(true)

    const installed = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
    const records = installed.plugins['cmdp@lcm']
    const projRec = records.find(r => r.scope === 'project')
    const localRec = records.find(r => r.scope === 'local')
    expect(projRec).toBeDefined()
    expect(localRec).toBeDefined()
    expect(projRec!.projectPath).toBe(workspaceDir)
    expect(projRec!.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(projRec!.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', projRec!.version!),
    )
    expect(existsSync(projRec!.installPath)).toBe(true)
    expect(projRec!.sourceProducerPath).toBe(realpathSync(producerDir))
    expect(localRec!.projectPath).toBe(workspaceDir)
    expect(localRec!.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(localRec!.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', localRec!.version!),
    )
    expect(existsSync(localRec!.installPath)).toBe(true)
    expect(localRec!.sourceProducerPath).toBe(realpathSync(producerDir))

    const projUpdate = await updatePluginOp('cmdp@lcm', 'project')
    expect(projUpdate.success).toBe(true)
    expect(projUpdate.alreadyUpToDate).toBe(true)
    expect(projUpdate.newVersion).toBe(projRec!.version)
  })

  test('[#1693] Declined/non-TTY command-source install fails cleanly without creating cache dir, installation record, or enabling plugin', async () => {
    const producerDir = createProducerPlugin('prod-decline', {
      pluginName: 'cmdp',
      version: '1.0.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })

    // 1. Declined via installPluginOp callback
    const opDeclined = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => false,
    })
    expect(opDeclined.success).toBe(false)

    // 2. Non-TTY CLI install without --yes
    const cliDeclined = await runCliHandler(() =>
      pluginInstallHandler('cmdp@lcm', { scope: 'user' }),
    )
    expect(cliDeclined.code).toBe(1)

    // Plugin must NOT be in installed_plugins.json, cache dir must NOT exist, and must NOT be enabled
    if (existsSync(installedPluginsPath())) {
      const installed = readJsonFile<InstalledPluginsFile>(
        installedPluginsPath(),
      )
      expect(installed.plugins['cmdp@lcm']).toBeUndefined()
    }
    expect(existsSync(join(pluginsDir(), 'cache', 'lcm', 'cmdp'))).toBe(false)
    if (existsSync(userSettingsPath())) {
      const settings = readJsonFile<{
        enabledPlugins?: Record<string, boolean>
      }>(userSettingsPath())
      expect(settings.enabledPlugins?.['cmdp@lcm']).not.toBe(true)
    }
  })

  test('[#1693] Command change between install and update requires confirmation; non-command plugin remains unaffected', async () => {
    const prodA = createProducerPlugin('prod-a', {
      pluginName: 'cmdp',
      version: '1.0.0',
      skillText: '# Producer A\n',
    })
    const prodB = createProducerPlugin('prod-b', {
      pluginName: 'cmdp',
      version: '1.0.0',
      skillText: '# Producer B\n',
    })
    const scriptA = createProducerScript('produce-a.sh', prodA)
    const scriptB = createProducerScript('produce-b.sh', prodB)

    const mktDir = createDirMarketplace(
      'lcm',
      {
        name: 'lcm',
        owner: { name: 'Test Owner' },
        plugins: [
          {
            name: 'cmdp',
            version: '1.0.0',
            source: { source: 'command', command: scriptA },
          },
          {
            name: 'plain',
            version: '1.0.0',
            source: './plain',
          },
        ],
      },
      [{ name: 'plain', version: '1.0.0' }],
    )

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const cmdInstall = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(cmdInstall.success).toBe(true)

    const plainInstall = await installPluginOp('plain@lcm', 'user')
    expect(plainInstall.success).toBe(true)

    // Non-command plugin must NOT get a -<12hex> suffix or sourceProducerPath
    const installedBefore = readJsonFile<InstalledPluginsFile>(
      installedPluginsPath(),
    )
    const plainRec = installedBefore.plugins['plain@lcm'][0]
    expect(plainRec.version).toBe('1.0.0')
    expect(plainRec.sourceProducerPath).toBeUndefined()

    const cmdRecBefore = installedBefore.plugins['cmdp@lcm'][0]
    expect(cmdRecBefore.sourceCommand).toBe(scriptA)
    expect(cmdRecBefore.sourceProducerPath).toBe(realpathSync(prodA))

    // Change command in marketplace.json to scriptB
    writeFileSync(
      join(mktDir, '.claude-plugin', 'marketplace.json'),
      JSON.stringify(
        {
          name: 'lcm',
          owner: { name: 'Test Owner' },
          plugins: [
            {
              name: 'cmdp',
              version: '1.0.0',
              source: { source: 'command', command: scriptB },
            },
            {
              name: 'plain',
              version: '1.0.0',
              source: './plain',
            },
          ],
        },
        null,
        2,
      ),
    )
    clearMarketplacesCache()

    // Rejected confirmation keeps old record intact
    const rejectedUpdate = await updatePluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => false,
    })
    expect(rejectedUpdate.success).toBe(false)
    const afterReject = readJsonFile<InstalledPluginsFile>(
      installedPluginsPath(),
    ).plugins['cmdp@lcm'][0]
    expect(afterReject.sourceCommand).toBe(scriptA)
    expect(afterReject.sourceProducerPath).toBe(realpathSync(prodA))
    expect(afterReject.version).toBe(cmdRecBefore.version)

    // Accepted confirmation updates sourceCommand, sourceProducerPath, and version
    const acceptedUpdate = await updatePluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(acceptedUpdate.success).toBe(true)
    const afterAccept = readJsonFile<InstalledPluginsFile>(
      installedPluginsPath(),
    ).plugins['cmdp@lcm'][0]
    expect(afterAccept.sourceCommand).toBe(scriptB)
    expect(afterAccept.sourceProducerPath).toBe(realpathSync(prodB))
    expect(afterAccept.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(afterAccept.version).not.toBe(cmdRecBefore.version)
    expect(afterAccept.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', afterAccept.version!),
    )
    expect(existsSync(afterAccept.installPath)).toBe(true)
    expect(
      readFileSync(
        join(afterAccept.installPath, 'skills', 'demo', 'SKILL.md'),
        'utf8',
      ),
    ).toBe('# Producer B\n')
  })

  test('[#1693] Switching command to a different producer with identical content persists new sourceCommand and sourceProducerPath even when alreadyUpToDate', async () => {
    const prodA = createProducerPlugin('prod-same-a', {
      pluginName: 'cmdp',
      version: '1.0.0',
      skillText: '# Identical producer content\n',
    })
    const prodB = createProducerPlugin('prod-same-b', {
      pluginName: 'cmdp',
      version: '1.0.0',
      skillText: '# Identical producer content\n',
    })
    const scriptA = createProducerScript('same-a.sh', prodA)
    const scriptB = createProducerScript('same-b.sh', prodB)

    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command: scriptA },
        },
      ],
    })

    await addMarketplaceSource({ source: 'directory', path: mktDir })
    const installRes = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)

    const before = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(before.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(before.sourceCommand).toBe(scriptA)
    expect(before.sourceProducerPath).toBe(realpathSync(prodA))

    // Switch marketplace command to scriptB pointing at producerB with identical content
    writeFileSync(
      join(mktDir, '.claude-plugin', 'marketplace.json'),
      JSON.stringify(
        {
          name: 'lcm',
          owner: { name: 'Test Owner' },
          plugins: [
            {
              name: 'cmdp',
              version: '1.0.0',
              source: { source: 'command', command: scriptB },
            },
          ],
        },
        null,
        2,
      ),
    )
    clearMarketplacesCache()

    const updateRes = await updatePluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(updateRes.success).toBe(true)
    expect(updateRes.alreadyUpToDate).toBe(true)

    const after = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(after.version).toBe(before.version)
    expect(after.installPath).toBe(before.installPath)
    expect(existsSync(after.installPath)).toBe(true)
    expect(after.sourceCommand).toBe(scriptB)
    expect(after.sourceProducerPath).toBe(realpathSync(prodB))
  })

  // ---- #1684 (6 tests) ----

  test('[#1684] Displays @ref correctly for branch names containing slashes (feature/foo-bar)', async () => {
    writeKnownMarketplaces({
      'gh-slash': mkEntry('gh-slash', {
        source: 'github',
        repo: 'owner/repo',
        ref: 'feature/foo-bar',
      }),
      'git-slash': mkEntry('git-slash', {
        source: 'git',
        url: 'https://example.com/org/repo.git',
        ref: 'feature/foo-bar',
      }),
    })

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain(
      '    Source: GitHub (owner/repo@feature/foo-bar)',
    )
    expect(res.stdout).toContain(
      '    Source: Git (https://example.com/org/repo.git@feature/foo-bar)',
    )
  })

  test('[#1684] Displays @ref correctly for tag names (v1.2.3) and commit SHAs (abc123def456)', async () => {
    writeKnownMarketplaces({
      'gh-tag': mkEntry('gh-tag', {
        source: 'github',
        repo: 'owner/repo',
        ref: 'v1.2.3',
      }),
      'git-sha': mkEntry('git-sha', {
        source: 'git',
        url: 'https://example.com/org/repo.git',
        ref: 'abc123def456',
      }),
    })

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('    Source: GitHub (owner/repo@v1.2.3)')
    expect(res.stdout).toContain(
      '    Source: Git (https://example.com/org/repo.git@abc123def456)',
    )
  })

  test('[#1684] Empty string ref ("") does not render a trailing @ in github or git Source lines', async () => {
    writeKnownMarketplaces({
      'gh-empty-ref': mkEntry('gh-empty-ref', {
        source: 'github',
        repo: 'owner/repo',
        ref: '',
      }),
      'git-empty-ref': mkEntry('git-empty-ref', {
        source: 'git',
        url: 'https://example.com/org/repo.git',
        ref: '',
      }),
    })

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('    Source: GitHub (owner/repo)\n')
    expect(res.stdout).toContain(
      '    Source: Git (https://example.com/org/repo.git)\n',
    )
    expect(res.stdout).not.toContain('owner/repo@')
    expect(res.stdout).not.toContain('repo.git@')
  })

  test('[#1684] Displays @ref for valid scp-style (git@github.com:...) and ssh:// (ssh://git@...) git URLs', async () => {
    writeKnownMarketplaces({
      'scp-ref': mkEntry('scp-ref', {
        source: 'git',
        url: 'git@github.com:owner/repo.git',
        ref: 'v2',
      }),
      'ssh-ref': mkEntry('ssh-ref', {
        source: 'git',
        url: 'ssh://git@example.com/org/repo.git',
        ref: 'release',
      }),
    })

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain(
      '    Source: Git (git@github.com:owner/repo.git@v2)',
    )
    expect(res.stdout).toContain(
      '    Source: Git (ssh://git@example.com/org/repo.git@release)',
    )
  })

  test('[#1684] Displays @ref for local file:// git repository marketplace added via addMarketplaceSource', async () => {
    const { repoDir } = createLocalGitMarketplaceRepo(
      join(caseRoot, 'file-git-repo'),
      makeSimplePayload('local-git-mkt'),
      [{ name: 'release/2026' }],
    )
    const fileUrl = `file://${repoDir}`

    const added = await addMarketplaceSource({
      source: 'git',
      url: fileUrl,
      ref: 'release/2026',
    })
    expect(added.name).toBe('local-git-mkt')

    const res = await runCliHandler(() => marketplaceListHandler({}))
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('  ❯ local-git-mkt')
    expect(res.stdout).toContain(
      `    Source: Git (${fileUrl}@release/2026)`,
    )
  })

  test('[#1684] Adding a ref-pinned scp git marketplace via CLI displays @ref in text, keeps url clean in --json, and persists ref on disk', async () => {
    createLocalGitMarketplaceRepo(
      join(remotesDir, 'acme', 'catalog.git'),
      makeSimplePayload('acme-catalog'),
      [{ name: 'v2-branch' }],
    )

    const addRes = await runCliHandler(() =>
      marketplaceAddHandler('git@github.com:acme/catalog.git#v2-branch', {
        scope: 'user',
      }),
    )
    expect(addRes.code).toBe(0)

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('  ❯ acme-catalog')
    expect(textRes.stdout).toContain(
      '    Source: Git (git@github.com:acme/catalog.git@v2-branch)',
    )

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    const item = items.find(i => i.name === 'acme-catalog')
    expect(item).toBeDefined()
    expect(item!.source).toBe('git')
    expect(item!.url).toBe('git@github.com:acme/catalog.git')

    const known = readJsonFile<
      Record<string, { source: { source: string; url?: string; ref?: string } }>
    >(knownMarketplacesPath())
    expect(known['acme-catalog'].source).toEqual({
      source: 'git',
      url: 'git@github.com:acme/catalog.git',
      ref: 'v2-branch',
    })
  })
})

// ============================================================================
// TIER 3: CROSS-FEATURE COMBINATIONS (6 tests — ALL 6 pairwise combinations)
// ============================================================================

describe('Tier 3: Cross-Feature Combinations', () => {
  test('[#1672+#1685] Remote replacement refusal for user-declared marketplace preserves state while passworded git entries remain hidden from list', async () => {
    const dirA = createDirMarketplace('dir-a', makeSimplePayload('lcm'))
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const remoteUrl = `${baseUrl}/marketplace.json`

    const first = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'user' }),
    )
    expect(first.code).toBe(0)

    // Inject a passworded ssh:// entry alongside the valid marketplace on disk
    const existing = readJsonFile<Record<string, unknown>>(
      knownMarketplacesPath(),
    )
    writeKnownMarketplaces({
      ...existing,
      'rogue-ssh': mkEntry('rogue-ssh', {
        source: 'git',
        url: 'ssh://git:pw@example.com/org/repo.git',
      }),
    })

    // Attempt to replace user-declared lcm with a remote URL -> refused
    const refused = await runCliHandler(() =>
      marketplaceAddHandler(remoteUrl, { scope: 'user' }),
    )
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain(expectedRefusalMessage('lcm'))

    // Listing marketplaces shows lcm pointing to dirA and hides rogue-ssh
    const listText = await runCliHandler(() => marketplaceListHandler({}))
    expect(listText.code).toBe(0)
    expect(listText.stdout).toContain('  ❯ lcm')
    expect(listText.stdout).toContain(`    Source: Folder (${dirA})`)
    expect(listText.stdout).not.toContain('rogue-ssh')
    expect(listText.stdout).not.toContain('git:pw')

    const listJson = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(listJson.code).toBe(0)
    const items = JSON.parse(listJson.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name)).toEqual(['lcm'])
  })

  test('[#1672+#1693] Refusing remote hijack of user-declared directory marketplace leaves hosted command-source plugin install and update intact', async () => {
    const producerDir = createProducerPlugin('prod-1672-1693', {
      pluginName: 'cmdp',
      version: '1.0.0',
      skillText: '# Initial skill\n',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const dirA = createDirMarketplace('dir-cmd', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('lcm'),
    })
    const hijackUrl = `${baseUrl}/marketplace.json`

    const addRes = await runCliHandler(() =>
      marketplaceAddHandler(dirA, { scope: 'user' }),
    )
    expect(addRes.code).toBe(0)

    const installRes = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)
    const v1 = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0].version!
    expect(v1).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)

    // Attempt remote hijack of marketplace lcm -> refused
    const hijack = await runCliHandler(() =>
      marketplaceAddHandler(hijackUrl, { scope: 'user' }),
    )
    expect(hijack.code).toBe(1)
    expect(hijack.stderr).toContain(expectedRefusalMessage('lcm'))

    // Modify producer content and update cmdp@lcm -> still works cleanly against dirA
    writeFileSync(
      join(producerDir, 'skills', 'demo', 'SKILL.md'),
      '# Updated after hijack attempt\n',
    )
    const updateRes = await updatePluginOp('cmdp@lcm', 'user')
    expect(updateRes.success).toBe(true)

    const record = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(record.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(record.version).not.toBe(v1)
    expect(record.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', record.version!),
    )
    expect(existsSync(record.installPath)).toBe(true)
    expect(record.sourceProducerPath).toBe(realpathSync(producerDir))
  })

  test('[#1672+#1684] Ref-pinned github marketplace declared in userSettings refuses different-ref remote replacement and keeps displaying @main', async () => {
    createLocalGitMarketplaceRepo(
      join(remotesDir, 'acme', 'team.git'),
      makeSimplePayload('team-mkt'),
      [{ name: 'staging' }],
    )
    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('team-mkt'),
    })

    const addMain = await runCliHandler(() =>
      marketplaceAddHandler('acme/team#main', { scope: 'user' }),
    )
    expect(addMain.code).toBe(0)

    const swapRef = await runCliHandler(() =>
      marketplaceAddHandler('acme/team#staging', { scope: 'user' }),
    )
    expect(swapRef.code).toBe(1)
    expect(swapRef.stderr).toContain(expectedRefusalMessage('team-mkt'))

    const swapUrl = await runCliHandler(() =>
      marketplaceAddHandler(`${baseUrl}/marketplace.json`, { scope: 'user' }),
    )
    expect(swapUrl.code).toBe(1)
    expect(swapUrl.stderr).toContain(expectedRefusalMessage('team-mkt'))

    const listRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(listRes.code).toBe(0)
    expect(listRes.stdout).toContain('  ❯ team-mkt')
    expect(listRes.stdout).toContain('    Source: GitHub (acme/team@main)')
    expect(listRes.stdout).not.toContain('@staging')
  })

  test('[#1685+#1693] Passworded git entry in known_marketplaces.json stays hidden while command-source plugin from sibling directory marketplace installs and updates cleanly', async () => {
    const producerDir = createProducerPlugin('prod-1685-1693', {
      pluginName: 'cmdp',
      version: '1.0.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('lcm', {
      name: 'lcm',
      owner: { name: 'Test Owner' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.0.0',
          source: { source: 'command', command },
        },
      ],
    })

    writeKnownMarketplaces({
      'bad-scp': mkEntry('bad-scp', {
        source: 'git',
        url: 'user:tok@example.com:org/repo.git',
      }),
      lcm: {
        source: { source: 'directory', path: mktDir },
        installLocation: mktDir,
        lastUpdated: '2026-01-01T00:00:00.000Z',
      },
    })

    const listRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(listRes.code).toBe(0)
    expect(listRes.stdout).toContain('  ❯ lcm')
    expect(listRes.stdout).not.toContain('bad-scp')

    const listJson = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(listJson.code).toBe(0)
    const items = JSON.parse(listJson.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name)).toEqual(['lcm'])

    const installRes = await installPluginOp('cmdp@lcm', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)

    const record = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@lcm'][0]
    expect(record.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(record.installPath).toBe(
      join(pluginsDir(), 'cache', 'lcm', 'cmdp', record.version!),
    )
    expect(existsSync(record.installPath)).toBe(true)
    expect(record.sourceProducerPath).toBe(realpathSync(producerDir))

    const updateRes = await updatePluginOp('cmdp@lcm', 'user')
    expect(updateRes.success).toBe(true)
    expect(updateRes.alreadyUpToDate).toBe(true)
    expect(updateRes.newVersion).toBe(record.version)
  })

  test('[#1685+#1684] Passworded ssh:// and scp entries with ref stay hidden while valid ref-pinned github and git entries display @ref', async () => {
    writeKnownMarketplaces({
      'ssh-pw-ref': mkEntry('ssh-pw-ref', {
        source: 'git',
        url: 'ssh://git:pw@example.com/org/repo.git',
        ref: 'main',
      }),
      'scp-pw-ref': mkEntry('scp-pw-ref', {
        source: 'git',
        url: 'user:tok@example.com:org/repo.git',
        ref: 'main',
      }),
      'good-gh-ref': mkEntry('good-gh-ref', {
        source: 'github',
        repo: 'acme/plugins',
        ref: 'main',
      }),
      'good-git-ref': mkEntry('good-git-ref', {
        source: 'git',
        url: 'https://example.com/org/good.git',
        ref: 'main',
      }),
    })

    const textRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('    Source: GitHub (acme/plugins@main)')
    expect(textRes.stdout).toContain(
      '    Source: Git (https://example.com/org/good.git@main)',
    )
    expect(textRes.stdout).not.toContain('ssh-pw-ref')
    expect(textRes.stdout).not.toContain('scp-pw-ref')
    expect(textRes.stdout).not.toContain('git:pw')
    expect(textRes.stdout).not.toContain('user:tok')

    const jsonRes = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(jsonRes.code).toBe(0)
    const items = JSON.parse(jsonRes.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name).sort()).toEqual([
      'good-gh-ref',
      'good-git-ref',
    ])
  })

  test('[#1693+#1684] Ref-pinned local git marketplace (@v2-branch) displays @v2-branch and installs/updates hosted command-source plugin with suffixed record', async () => {
    const producerDir = createProducerPlugin('prod-1693-1684', {
      pluginName: 'cmdp',
      version: '2.0.0',
      skillText: '# v2 branch skill\n',
    })
    const command = `printf '%s\\n' '${producerDir}'`

    const { repoDir } = createLocalGitMarketplaceRepo(
      join(caseRoot, 'git-cmd-mkt'),
      makeSimplePayload('git-cmd-mkt'),
      [
        {
          name: 'v2-branch',
          payload: {
            name: 'git-cmd-mkt',
            owner: { name: 'Test Owner' },
            plugins: [
              {
                name: 'cmdp',
                version: '2.0.0',
                source: { source: 'command', command },
              },
            ],
          },
        },
      ],
    )
    const fileUrl = `file://${repoDir}`

    await addMarketplaceSource({
      source: 'git',
      url: fileUrl,
      ref: 'v2-branch',
    })

    const listRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(listRes.code).toBe(0)
    expect(listRes.stdout).toContain('  ❯ git-cmd-mkt')
    expect(listRes.stdout).toContain(`    Source: Git (${fileUrl}@v2-branch)`)

    const installRes = await installPluginOp('cmdp@git-cmd-mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)

    const rec = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@git-cmd-mkt'][0]
    expect(rec.version).toMatch(/^2\.0\.0-[0-9a-f]{12}$/)
    expect(rec.installPath).toBe(
      join(pluginsDir(), 'cache', 'git-cmd-mkt', 'cmdp', rec.version!),
    )
    expect(existsSync(rec.installPath)).toBe(true)
    expect(rec.sourceCommand).toBe(command)
    expect(rec.sourceProducerPath).toBe(realpathSync(producerDir))

    const updateRes = await updatePluginOp('cmdp@git-cmd-mkt', 'user')
    expect(updateRes.success).toBe(true)
    expect(updateRes.alreadyUpToDate).toBe(true)
    expect(updateRes.newVersion).toBe(rec.version)
  })
})

// ============================================================================
// TIER 4: REAL-WORLD APPLICATION SCENARIOS (5 multi-step workflows)
// ============================================================================

describe('Tier 4: Real-World Application Scenarios', () => {
  test('[Tier 4] Enterprise managed-policy workstation lifecycle (#1672 + #1685 + #1684 + #1693)', async () => {
    const corpProducer = createProducerPlugin('corp-tool', {
      pluginName: 'corp-tool',
      version: '3.1.0',
      skillText: '# Corp tool v3.1.0\n',
    })
    const corpCommand = `printf '%s\\n' '${corpProducer}'`
    const corpPayload: MarketplacePayload = {
      name: 'corp-catalog',
      owner: { name: 'Enterprise IT' },
      plugins: [
        {
          name: 'corp-tool',
          version: '3.1.0',
          source: { source: 'command', command: corpCommand },
        },
      ],
    }

    createLocalGitMarketplaceRepo(
      join(remotesDir, 'corp', 'catalog.git'),
      makeSimplePayload('corp-catalog'),
      [{ name: 'release', payload: corpPayload }],
    )
    const { baseUrl } = startMarketplaceServer({
      '/shadow.json': makeSimplePayload('corp-catalog'),
    })

    // 1. IT deploys managed policy locking corp-catalog to corp/catalog GitHub @release
    writeManagedSettings({
      extraKnownMarketplaces: {
        'corp-catalog': {
          source: { source: 'github', repo: 'corp/catalog', ref: 'release' },
        },
      },
    })

    // 2. User attempts unauthorized shadow add from external HTTP URL -> refused
    const shadowAttempt = await runCliHandler(() =>
      marketplaceAddHandler(`${baseUrl}/shadow.json`, { scope: 'user' }),
    )
    expect(shadowAttempt.code).toBe(1)
    expect(shadowAttempt.stderr).toContain(
      expectedRefusalMessage('corp-catalog'),
    )

    // 3. User adds the approved managed source -> succeeds
    const approvedAdd = await runCliHandler(() =>
      marketplaceAddHandler('corp/catalog#release', { scope: 'user' }),
    )
    expect(approvedAdd.code).toBe(0)

    // 4. Stale passworded SSH entry exists in known_marketplaces.json from an old manual edit
    const known = readJsonFile<Record<string, unknown>>(knownMarketplacesPath())
    writeKnownMarketplaces({
      ...known,
      'legacy-ssh-pw': mkEntry('legacy-ssh-pw', {
        source: 'git',
        url: 'ssh://svc:hunter2@git.corp.invalid/team/old.git',
        ref: 'main',
      }),
    })

    // 5. User lists marketplaces -> sees corp-catalog@release, zero leakage of legacy-ssh-pw
    const listRes = await runCliHandler(() => marketplaceListHandler({}))
    expect(listRes.code).toBe(0)
    expect(listRes.stdout).toContain('  ❯ corp-catalog')
    expect(listRes.stdout).toContain('    Source: GitHub (corp/catalog@release)')
    expect(listRes.stdout).not.toContain('legacy-ssh-pw')
    expect(listRes.stdout).not.toContain('hunter2')

    const listJson = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(listJson.code).toBe(0)
    const jsonItems = JSON.parse(listJson.stdout) as MarketplaceListJsonItem[]
    expect(jsonItems.map(i => i.name)).toEqual(['corp-catalog'])
    expect(jsonItems[0].repo).toBe('corp/catalog')

    // 6. User installs corporate command-source plugin with -y and iterates on content
    const cliInstall = await runCliHandler(() =>
      pluginInstallHandler('corp-tool@corp-catalog', {
        scope: 'user',
        yes: true,
      }),
    )
    expect(cliInstall.code).toBe(0)

    const rec1 = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['corp-tool@corp-catalog'][0]
    expect(rec1.version).toMatch(/^3\.1\.0-[0-9a-f]{12}$/)
    expect(rec1.installPath).toBe(
      join(pluginsDir(), 'cache', 'corp-catalog', 'corp-tool', rec1.version!),
    )
    expect(existsSync(rec1.installPath)).toBe(true)
    expect(rec1.sourceProducerPath).toBe(realpathSync(corpProducer))

    // 7. Producer updates artifact; plugin update pulls new digest seamlessly
    writeFileSync(
      join(corpProducer, 'skills', 'demo', 'SKILL.md'),
      '# Corp tool v3.1.0 patched\n',
    )
    const upd = await updatePluginOp('corp-tool@corp-catalog', 'user')
    expect(upd.success).toBe(true)
    const rec2 = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['corp-tool@corp-catalog'][0]
    expect(rec2.version).toMatch(/^3\.1\.0-[0-9a-f]{12}$/)
    expect(rec2.version).not.toBe(rec1.version)
    expect(rec2.installPath).toBe(
      join(pluginsDir(), 'cache', 'corp-catalog', 'corp-tool', rec2.version!),
    )
    expect(existsSync(rec2.installPath)).toBe(true)
    expect(rec2.sourceProducerPath).toBe(realpathSync(corpProducer))
  })

  test('[Tier 4] Developer local-override & command-plugin iteration lifecycle (#1672 + #1693)', async () => {
    const devProducer = createProducerPlugin('dev-cmd-plugin', {
      pluginName: 'devtool',
      version: '1.0.0',
      skillText: '# Iteration 1\n',
    })
    const producerScript = createProducerScript('build-devtool.sh', devProducer)

    const { baseUrl } = startMarketplaceServer({
      '/marketplace.json': makeSimplePayload('dev-mkt'),
    })
    const remoteUrl = `${baseUrl}/marketplace.json`

    const localDevMkt = createDirMarketplace('local-dev-mkt', {
      name: 'dev-mkt',
      owner: { name: 'Dev' },
      plugins: [
        {
          name: 'devtool',
          version: '1.0.0',
          source: { source: 'command', command: producerScript },
        },
      ],
    })

    // 1. Developer starts with remote HTTP marketplace
    expect(
      (await runCliHandler(() => marketplaceAddHandler(remoteUrl, { scope: 'user' })))
        .code,
    ).toBe(0)

    // 2. Developer overrides with local directory marketplace (#1672 row 5 -> allowed)
    expect(
      (
        await runCliHandler(() =>
          marketplaceAddHandler(localDevMkt, { scope: 'user' }),
        )
      ).code,
    ).toBe(0)

    // 3. Trying to overwrite local dev directory back to a remote URL is refused (#1672 row 1)
    const backToRemote = await runCliHandler(() =>
      marketplaceAddHandler(remoteUrl, { scope: 'user' }),
    )
    expect(backToRemote.code).toBe(1)
    expect(backToRemote.stderr).toContain(expectedRefusalMessage('dev-mkt'))

    // 4. Install command-source plugin from local dev marketplace
    const installRes = await installPluginOp('devtool@dev-mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)

    const v1 = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['devtool@dev-mkt'][0]
    expect(v1.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(v1.installPath).toBe(
      join(pluginsDir(), 'cache', 'dev-mkt', 'devtool', v1.version!),
    )
    expect(existsSync(v1.installPath)).toBe(true)
    expect(v1.sourceCommand).toBe(producerScript)
    expect(v1.sourceProducerPath).toBe(realpathSync(devProducer))

    // 5. Edit producer content while keeping version 1.0.0 -> update picks up new digest
    writeFileSync(
      join(devProducer, 'skills', 'demo', 'SKILL.md'),
      '# Iteration 2 with new command\n',
    )
    const updChanged = await updatePluginOp('devtool@dev-mkt', 'user')
    expect(updChanged.success).toBe(true)
    expect(updChanged.alreadyUpToDate).toBeFalsy()

    const v2 = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['devtool@dev-mkt'][0]
    expect(v2.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(v2.version).not.toBe(v1.version)
    expect(v2.installPath).toBe(
      join(pluginsDir(), 'cache', 'dev-mkt', 'devtool', v2.version!),
    )
    expect(basename(v2.installPath)).toBe(v2.version)
    expect(existsSync(v2.installPath)).toBe(true)
    expect(v2.sourceProducerPath).toBe(realpathSync(devProducer))

    // 6. Re-running update without further changes reports already at latest with suffixed version
    const updSame = await updatePluginOp('devtool@dev-mkt', 'user')
    expect(updSame.success).toBe(true)
    expect(updSame.alreadyUpToDate).toBe(true)
    expect(updSame.newVersion).toBe(v2.version)
    expect(updSame.message).toContain(`(${v2.version})`)
  })

  test('[Tier 4] Legacy plugin migration & multi-marketplace hygiene workflow (#1685 + #1684 + #1693)', async () => {
    const producerDir = createProducerPlugin('legacy-migrated', {
      pluginName: 'cmdp',
      version: '1.2.0',
    })
    const command = `printf '%s\\n' '${producerDir}'`
    const mktDir = createDirMarketplace('local-tools', {
      name: 'local-tools',
      owner: { name: 'Tools' },
      plugins: [
        {
          name: 'cmdp',
          version: '1.2.0',
          source: { source: 'command', command },
        },
      ],
    })

    // Pre-existing messy known_marketplaces.json: passworded ssh/scp + ref-pinned valid + local dir
    writeKnownMarketplaces({
      'stale-ssh': mkEntry('stale-ssh', {
        source: 'git',
        url: 'ssh://deploy:secret123@git.internal.invalid/ops/mkt.git',
        ref: 'main',
      }),
      'stale-scp': mkEntry('stale-scp', {
        source: 'git',
        url: 'bot:token456@git.internal.invalid:ops/mkt.git',
      }),
      'team-gh': mkEntry('team-gh', {
        source: 'github',
        repo: 'acme/team-plugins',
        ref: 'v2.4.0',
      }),
      'team-git': mkEntry('team-git', {
        source: 'git',
        url: 'https://git.example.com/acme/extra.git',
        ref: 'release/q4',
      }),
      'local-tools': {
        source: { source: 'directory', path: mktDir },
        installLocation: mktDir,
        lastUpdated: '2026-01-01T00:00:00.000Z',
      },
    })

    // Pre-existing legacy installed_plugins.json missing digest suffix and sourceProducerPath
    const legacyPath = join(
      pluginsDir(),
      'cache',
      'local-tools',
      'cmdp',
      '1.2.0',
    )
    mkdirSync(join(legacyPath, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(legacyPath, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'cmdp', version: '1.2.0' }),
    )
    writeJsonFile(installedPluginsPath(), {
      version: 2,
      plugins: {
        'cmdp@local-tools': [
          {
            scope: 'user',
            installPath: legacyPath,
            version: '1.2.0',
            installedAt: '2025-12-01T00:00:00.000Z',
            lastUpdated: '2025-12-01T00:00:00.000Z',
            sourceCommand: command,
          },
        ],
      },
    })
    writeJsonFile(userSettingsPath(), {
      enabledPlugins: { 'cmdp@local-tools': true },
    })
    clearInstalledPluginsCache()
    clearPluginCache()
    resetSettingsCache()

    // 1. marketplace list text & --json are clean and display @ref
    const listText = await runCliHandler(() => marketplaceListHandler({}))
    expect(listText.code).toBe(0)
    expect(listText.stdout).toContain(
      '    Source: GitHub (acme/team-plugins@v2.4.0)',
    )
    expect(listText.stdout).toContain(
      '    Source: Git (https://git.example.com/acme/extra.git@release/q4)',
    )
    expect(listText.stdout).toContain(`    Source: Folder (${mktDir})`)
    expect(listText.stdout).not.toContain('stale-ssh')
    expect(listText.stdout).not.toContain('stale-scp')

    const listJson = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(listJson.code).toBe(0)
    const jsonItems = JSON.parse(listJson.stdout) as MarketplaceListJsonItem[]
    expect(jsonItems.map(i => i.name).sort()).toEqual([
      'local-tools',
      'team-gh',
      'team-git',
    ])

    // 2. plugin update migrates legacy command-source record cleanly in place
    const migrateRes = await updatePluginOp('cmdp@local-tools', 'user')
    expect(migrateRes.success).toBe(true)

    const migrated = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cmdp@local-tools'][0]
    expect(migrated.version).toMatch(/^1\.2\.0-[0-9a-f]{12}$/)
    expect(migrated.installPath).toBe(
      join(pluginsDir(), 'cache', 'local-tools', 'cmdp', migrated.version!),
    )
    expect(existsSync(migrated.installPath)).toBe(true)
    expect(migrated.sourceProducerPath).toBe(realpathSync(producerDir))
  })

  test('[Tier 4] Multi-scope workspace workflow with project/user declarations and symlinked command producer (#1672 + #1693)', async () => {
    const realProd = createProducerPlugin('ws-real-prod', {
      pluginName: 'ws-cmd',
      version: '0.5.0',
    })
    const linkProd = join(producersDir, 'ws-link-prod')
    symlinkSync(realProd, linkProd)
    const command = `printf '%s\\n' '${linkProd}'`

    const projMkt = createDirMarketplace('proj-mkt', makeSimplePayload('shared'))
    const userMkt = createDirMarketplace('user-mkt', {
      name: 'user-protected',
      owner: { name: 'User' },
      plugins: [
        {
          name: 'ws-cmd',
          version: '0.5.0',
          source: { source: 'command', command },
        },
      ],
    })
    const { baseUrl } = startMarketplaceServer({
      '/shared.json': makeSimplePayload('shared'),
      '/hijack.json': makeSimplePayload('user-protected'),
    })

    // 1. Project-only declaration can be replaced by user remote URL (#1672 row 6)
    expect(
      (
        await runCliHandler(() =>
          marketplaceAddHandler(projMkt, { scope: 'project' }),
        )
      ).code,
    ).toBe(0)
    expect(
      (
        await runCliHandler(() =>
          marketplaceAddHandler(`${baseUrl}/shared.json`, { scope: 'user' }),
        )
      ).code,
    ).toBe(0)

    // 2. User-declared marketplace is protected against --scope project remote hijack (#1672 row 2)
    expect(
      (
        await runCliHandler(() =>
          marketplaceAddHandler(userMkt, { scope: 'user' }),
        )
      ).code,
    ).toBe(0)
    const hijackRes = await runCliHandler(() =>
      marketplaceAddHandler(`${baseUrl}/hijack.json`, { scope: 'project' }),
    )
    expect(hijackRes.code).toBe(1)
    expect(hijackRes.stderr).toContain(
      expectedRefusalMessage('user-protected'),
    )

    // 3. Install & toggle command-source plugin at project scope with symlinked producer
    const installRes = await installPluginOp(
      'ws-cmd@user-protected',
      'project',
      {
        confirmCommandSource: async () => true,
      },
    )
    expect(installRes.success).toBe(true)

    const rec = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['ws-cmd@user-protected'][0]
    expect(rec.scope).toBe('project')
    expect(rec.projectPath).toBe(workspaceDir)
    expect(rec.version).toMatch(/^0\.5\.0-[0-9a-f]{12}$/)
    expect(rec.installPath).toBe(
      join(pluginsDir(), 'cache', 'user-protected', 'ws-cmd', rec.version!),
    )
    expect(existsSync(rec.installPath)).toBe(true)
    expect(rec.sourceProducerPath).toBe(realpathSync(realProd))

    const dis = await disablePluginOp('ws-cmd@user-protected', 'project')
    expect(dis.success).toBe(true)
    const ena = await enablePluginOp('ws-cmd@user-protected', 'project')
    expect(ena.success).toBe(true)

    const upd = await updatePluginOp('ws-cmd@user-protected', 'project')
    expect(upd.success).toBe(true)
    expect(upd.alreadyUpToDate).toBe(true)
    expect(upd.newVersion).toBe(rec.version)
  })

  test('[Tier 4] Full CLI-driven marketplace & command-plugin lifecycle with add, list, install -y, update, uninstall, and remove (#1672 + #1684 + #1693)', async () => {
    const prodDir = createProducerPlugin('e2e-cli-prod', {
      pluginName: 'cli-tool',
      version: '1.0.0',
      skillText: '# CLI lifecycle v1\n',
    })
    const command = `printf '%s\\n' '${prodDir}'`

    createLocalGitMarketplaceRepo(
      join(remotesDir, 'acme', 'suite.git'),
      makeSimplePayload('acme-suite'),
      [
        {
          name: 'release/v1',
          payload: {
            name: 'acme-suite',
            owner: { name: 'Acme' },
            plugins: [
              {
                name: 'cli-tool',
                version: '1.0.0',
                source: { source: 'command', command },
              },
            ],
          },
        },
      ],
    )

    const { baseUrl } = startMarketplaceServer({
      '/http-mkt.json': makeSimplePayload('http-mkt'),
    })

    // 1. Add both HTTP URL marketplace and ref-pinned GitHub marketplace via CLI
    expect(
      (
        await runCliHandler(() =>
          marketplaceAddHandler(`${baseUrl}/http-mkt.json`, { scope: 'user' }),
        )
      ).code,
    ).toBe(0)
    expect(
      (
        await runCliHandler(() =>
          marketplaceAddHandler('acme/suite#release/v1', { scope: 'user' }),
        )
      ).code,
    ).toBe(0)

    // 2. List text & --json verify both entries and @release/v1 display
    const listText = await runCliHandler(() => marketplaceListHandler({}))
    expect(listText.code).toBe(0)
    expect(listText.stdout).toContain(
      '    Source: GitHub (acme/suite@release/v1)',
    )
    expect(listText.stdout).toContain(
      `    Source: URL (${baseUrl}/http-mkt.json)`,
    )

    const listJson = await runCliHandler(() =>
      marketplaceListHandler({ json: true }),
    )
    expect(listJson.code).toBe(0)
    const items = JSON.parse(listJson.stdout) as MarketplaceListJsonItem[]
    expect(items.map(i => i.name).sort()).toEqual(['acme-suite', 'http-mkt'])
    expect(items.find(i => i.name === 'acme-suite')?.repo).toBe('acme/suite')

    // 3. Query string mismatch on http-mkt is refused (#1672 row 3)
    const qsRefused = await runCliHandler(() =>
      marketplaceAddHandler(`${baseUrl}/http-mkt.json?v=2`, { scope: 'user' }),
    )
    expect(qsRefused.code).toBe(1)
    expect(qsRefused.stderr).toContain(expectedRefusalMessage('http-mkt'))

    // 4. Install command-source plugin from ref-pinned GitHub marketplace via CLI -y
    const cliInstall = await runCliHandler(() =>
      pluginInstallHandler('cli-tool@acme-suite', { scope: 'user', yes: true }),
    )
    expect(cliInstall.code).toBe(0)

    const rec1 = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cli-tool@acme-suite'][0]
    expect(rec1.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(rec1.installPath).toBe(
      join(pluginsDir(), 'cache', 'acme-suite', 'cli-tool', rec1.version!),
    )
    expect(existsSync(rec1.installPath)).toBe(true)
    expect(rec1.sourceProducerPath).toBe(realpathSync(prodDir))

    // 5. Update unchanged -> alreadyUpToDate, then mutate content -> new digest
    const upd1 = await updatePluginOp('cli-tool@acme-suite', 'user')
    expect(upd1.success).toBe(true)
    expect(upd1.alreadyUpToDate).toBe(true)

    writeFileSync(
      join(prodDir, 'skills', 'demo', 'SKILL.md'),
      '# CLI lifecycle v2\n',
    )
    const upd2 = await updatePluginOp('cli-tool@acme-suite', 'user')
    expect(upd2.success).toBe(true)
    expect(upd2.alreadyUpToDate).toBeFalsy()
    const rec2 = readJsonFile<InstalledPluginsFile>(installedPluginsPath())
      .plugins['cli-tool@acme-suite'][0]
    expect(rec2.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(rec2.version).not.toBe(rec1.version)
    expect(rec2.installPath).toBe(
      join(pluginsDir(), 'cache', 'acme-suite', 'cli-tool', rec2.version!),
    )
    expect(existsSync(rec2.installPath)).toBe(true)
    expect(rec2.sourceProducerPath).toBe(realpathSync(prodDir))

    // 6. Uninstall plugin and remove both marketplaces cleanly
    const uninst = await uninstallPluginOp('cli-tool@acme-suite', 'user')
    expect(uninst.success).toBe(true)

    expect(
      (await runCliHandler(() => marketplaceRemoveHandler('acme-suite', {})))
        .code,
    ).toBe(0)
    expect(
      (await runCliHandler(() => marketplaceRemoveHandler('http-mkt', {})))
        .code,
    ).toBe(0)

    const loadedAfter = await loadKnownMarketplacesConfig()
    expect(Object.keys(loadedAfter)).toEqual([])
  })
})
