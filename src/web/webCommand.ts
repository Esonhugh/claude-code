import { accessSync, constants, mkdirSync } from 'fs'
import { join, resolve } from 'path'
import { getInlinePlugins, setCwdState, setInlinePlugins, setOriginalCwd, setProjectRoot } from '../bootstrap/state.js'
import { getInitialSettings } from '../utils/settings/settings.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import { getWebCodeModeRefusal } from '../tools/REPLTool/codeModeGate.js'
import { initBuiltinPlugins } from '../plugins/bundled/index.js'
import { initBundledSkills } from '../skills/bundled/index.js'
import { DangerousBackend } from '../server/backends/dangerousBackend.js'
import {
  probeRunningServer,
  removeServerLock,
  writeServerLock,
} from '../server/lockfile.js'
import { createServerLogger } from '../server/serverLog.js'
import { SessionManager } from '../server/sessionManager.js'
import { registerCleanup } from '../utils/cleanupRegistry.js'
import { gracefulShutdown } from '../utils/gracefulShutdown.js'
import { shouldRejectRootBypassPermissions } from '../setup.js'
import { getGlobalConfig } from '../utils/config.js'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { execFileNoThrowWithCwd } from '../utils/execFileNoThrow.js'
import { fetchBootstrapData } from '../services/api/bootstrap.js'
import { checkAndInstallOfficialMarketplace } from '../utils/plugins/officialMarketplaceStartupCheck.js'
import { mergePluginDirectories } from '../utils/plugins/pluginDirectories.js'
import { clearPluginCache } from '../utils/plugins/pluginLoader.js'
import { webSessionArgs } from './sessionArgs.js'
import { createWebSecrets, readWebState, writeWebState } from './auth.js'
import { lanInterfaceAddresses, resolveBindHost } from './network.js'
import { webWorkspaceOptions } from './projectTree.js'
import {
  parsePreviewOrigin,
  startWebServer,
  type WebAsset,
} from './webServer.js'

const LOCK_NAME = 'web.lock'
// A Host header value: a DNS name or bracketed IPv6 address, optional port.
const TRUSTED_HOST = /^([a-z0-9-]+(\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(:\d{1,5})?$/i
// Only what a browser launcher needs; API keys and tokens stay out of it.
const BROWSER_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'BROWSER',
  'SystemRoot',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
]

// Commander fills the defaults; its typings still mark them optional.
export type WebCommandOptions = {
  port?: string
  host?: string
  workspace?: string
  open: boolean
  idleTimeout?: string
  maxSessions?: string
  dangerouslyAllowLocalNetwork?: boolean
  trustedHost?: string[]
  tlsCert?: string
  tlsKey?: string
  previewOrigin?: string[]
  pluginDir?: string[]
  stdio?: boolean
}

function urlHost(host: string): string {
  return host.includes(':') ? `[${host}]` : host
}

function browserEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of BROWSER_ENV_KEYS) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return env
}

async function openInBrowser(url: string): Promise<void> {
  const env = browserEnv()
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url,OpenURL', url]]
      : [
          process.env.BROWSER ||
            (process.platform === 'darwin' ? 'open' : 'xdg-open'),
          [url],
        ]
  const { code } = await execFileNoThrowWithCwd(command, args, {
    env,
    extendEnv: false,
    timeout: 10_000,
  })
  if (code !== 0) {
    process.stderr.write('Could not open a browser; open the URL above.\n')
  }
}

function fail(message: string): never {
  process.stderr.write(message + '\n')
  process.exit(1)
}

export async function runWebCommand(opts: WebCommandOptions): Promise<void> {
  const codeModeRefusal = getWebCodeModeRefusal(process.env)
  if (codeModeRefusal) {
    fail(codeModeRefusal)
  }
  if (typeof Bun === 'undefined') {
    fail(
      'claude web requires the Bun runtime; run it from the packaged claude binary.',
    )
  }
  // `claude web` and Desktop (`--stdio`) manage credentials in the UI/store and
  // clear env vars on switch, so a host CI=true env must not disable stored keys.
  process.env.CLAUDE_CODE_WEB_MANAGED_AUTH = '1'
  const allowLocalNetwork = opts.dangerouslyAllowLocalNetwork === true
  const bind = resolveBindHost(opts.host, allowLocalNetwork)
  if ('error' in bind) fail(bind.error)
  const trustedHosts = opts.trustedHost ?? []
  for (const host of trustedHosts) {
    if (!TRUSTED_HOST.test(host)) fail(`Invalid --trusted-host: ${host}`)
  }
  const previewOrigins = [
    ...new Set(
      (opts.previewOrigin ?? []).map(
        value =>
          parsePreviewOrigin(value) ??
          fail(
            `Invalid --preview-origin: ${value} (expected an http(s) origin such as http://dev.internal:8080, with no path)`,
          ),
      ),
    ),
  ]
  if (!opts.tlsCert !== !opts.tlsKey) {
    fail('--tls-cert and --tls-key must be given together.')
  }
  const tls =
    opts.tlsCert && opts.tlsKey
      ? { cert: opts.tlsCert, key: opts.tlsKey }
      : undefined
  for (const file of tls ? [tls.cert, tls.key] : []) {
    try {
      accessSync(file, constants.R_OK)
    } catch {
      fail(`Cannot read TLS file: ${file}`)
    }
  }
  const port = Number(opts.port ?? 0)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    fail(`Invalid --port: ${opts.port}`)
  }
  const shouldOpen =
    opts.open && !opts.stdio && !process.env.SSH_CONNECTION && !process.env.SSH_TTY

  // Over stdio this process belongs to the desktop app and can run beside another `claude web`.
  const existing = opts.stdio ? undefined : await probeRunningServer(LOCK_NAME)
  if (existing) {
    process.stdout.write(
      `claude web is already running (pid ${existing.pid}) at ${existing.httpUrl}\n`,
    )
    if (shouldOpen) await openInBrowser(existing.httpUrl)
    process.exit(0)
  }

  let assets: Map<string, WebAsset>
  try {
    assets = (await import('./assets.js')).loadWebAssets()
  } catch {
    fail(
      'The web UI is not built into this binary. From a source checkout run `bun run build:web` first.',
    )
  }

  const workspaceOptions = webWorkspaceOptions(getClaudeConfigHomeDir(), opts.workspace)
  const { workspace } = workspaceOptions
  mkdirSync(workspace, { recursive: true })
  // The dialogs' project-scope settings (hooks, skills, memory) are the
  // workspace's, where sessions start by default.
  setOriginalCwd(workspace)
  setProjectRoot(workspace)
  setCwdState(workspace)
  resetSettingsCache()
  const settingsCodeModeRefusal = getWebCodeModeRefusal(
    process.env,
    getInitialSettings().env,
  )
  if (settingsCodeModeRefusal) {
    fail(settingsCodeModeRefusal)
  }
  if (opts.pluginDir?.length) {
    setInlinePlugins(mergePluginDirectories(getInlinePlugins(), opts.pluginDir.map(dir => resolve(dir))))
    clearPluginCache('claude web --plugin-dir')
  }
  // The Skills and Mods dialogs list built-in skills and plugins like a session does.
  await initBuiltinPlugins()
  initBundledSkills()
  const uploadsDir = join(getClaudeConfigHomeDir(), 'web', 'uploads')
  mkdirSync(uploadsDir, { recursive: true })

  const logger = createServerLogger()
  const sessionManager = new SessionManager(
    new DangerousBackend({
      includePartialMessages: true,
      // Root sessions refuse the flag at startup, so only offer it elsewhere.
      allowBypassPermissions: !shouldRejectRootBypassPermissions(),
      // Uploaded files are referenced by path; Read them without a prompt.
      addDirs: [uploadsDir],
      // Teammate messages to the lead reach the page only as replayed prompts.
      replayUserMessages: true,
      // The page shows a hook that blocked a tool or failed, as the TUI does.
      includeHookEvents: true,
      // The page's "restore files" rewind needs checkpoints; the /config toggle still turns them off.
      fileCheckpointing: getGlobalConfig().fileCheckpointingEnabled !== false,
      // A reloaded page learns that a turn is still running.
      emitSessionState: true,
      // The page renders MCP Apps (ui:// resources) in a sandboxed frame.
      mcpAppsHost: true,
      // `--stdio` is the Claude Desktop bridge; Desktop MCP subscriptions run without a 30m cutoff.
      desktop: Boolean(opts.stdio),
      // Plugin and settings flags given to `claude web` load in each session too.
      sessionArgs: webSessionArgs(),
    }),
    {
      idleTimeoutMs: Number(opts.idleTimeout ?? 600_000),
      maxSessions: Number(opts.maxSessions ?? 8),
      logger,
      replayTasks: true,
    },
  )
  const stateFile = join(getClaudeConfigHomeDir(), 'web', 'server.json')
  const saved = readWebState(stateFile)
  const secrets = createWebSecrets()
  const { token } = secrets
  const cookieKey = saved.cookieKey ?? secrets.cookieKey
  const start = (listenPort: number, stdio?: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream }) =>
    startWebServer(
      {
        host: bind.host,
        port: listenPort,
        token,
        cookieKey,
        ...workspaceOptions,
        uploadsDir,
        trustedHosts,
        allowLocalNetwork,
        tls,
        previewOrigins,
        stdio,
      },
      sessionManager,
      assets,
      logger,
    )
  if (opts.stdio) {
    const server = start(0, { input: process.stdin, output: process.stdout })
    void fetchBootstrapData().catch(() => {})
    void checkAndInstallOfficialMarketplace().catch(() => {})
    registerCleanup(async () => {
      server.stop(true)
      await sessionManager.destroyAll()
    })
    // The app closing the pipe is how it stops this process on every platform.
    process.stdin.once('end', () => void gracefulShutdown(0))
    return
  }
  let server: ReturnType<typeof startWebServer>
  try {
    // Without --port, the last run's port, so open tabs reach the restarted server.
    const reuse = opts.port === undefined ? saved.port : undefined
    try {
      server = start(reuse ?? port)
    } catch (err) {
      if (reuse === undefined) throw err
      server = start(port)
    }
  } catch (err) {
    fail(`Could not start the web server: ${(err as Error).message}`)
  }
  try {
    writeWebState(stateFile, { cookieKey, port: server.port, createdAt: saved.createdAt ?? Date.now() })
  } catch (err) {
    logger.warn(`could not save ${stateFile}: ${(err as Error).message}`)
  }

  // Sessions snapshot their model list when they start; warming the gateway /
  // bootstrap model caches here gives the first session the discovered models.
  void fetchBootstrapData().catch(() => {})
  // The REPL's first-run marketplace install, so Plugins › Discover is not empty for web-only users.
  void checkAndInstallOfficialMarketplace().catch(() => {})

  const scheme = tls ? 'https' : 'http'
  const primaryHost = bind.host === '0.0.0.0' ? '127.0.0.1' : bind.host
  const baseUrl = `${scheme}://${urlHost(primaryHost)}:${server.port}/`
  await writeServerLock(
    {
      pid: process.pid,
      port: server.port,
      host: bind.host,
      httpUrl: baseUrl,
      startedAt: Date.now(),
    },
    LOCK_NAME,
  )
  const signInUrl = `${baseUrl}?token=${token}`
  const lanAddresses =
    bind.host === '0.0.0.0' ? lanInterfaceAddresses() : []
  process.stdout.write(
    [
      `Claude web UI: ${signInUrl}`,
      ...lanAddresses.map(
        address =>
          `  on your network: ${scheme}://${urlHost(address)}:${server.port}/?token=${token}`,
      ),
      `Sessions start in ${workspace} and run with your local credentials and full access to this machine. Press Ctrl+C to stop.`,
      '',
    ].join('\n'),
  )
  if (allowLocalNetwork) {
    process.stderr.write(
      [
        '',
        'WARNING: --dangerously-allow-local-network is on.',
        'Anyone on your local network who gets the URL above can run commands on this machine as you.',
        'Connections from loopback, private (RFC 1918), link-local, CGNAT and ULA addresses are accepted; others are refused.',
        ...(tls
          ? []
          : [
              'Traffic is plaintext HTTP: others on the same network can read it, including the token. Use --tls-cert/--tls-key to encrypt it.',
            ]),
        '',
      ].join('\n'),
    )
  }

  registerCleanup(async () => {
    await removeServerLock(LOCK_NAME)
    server.stop(true)
    await sessionManager.destroyAll()
  })

  if (shouldOpen) await openInBrowser(signInUrl)
}
