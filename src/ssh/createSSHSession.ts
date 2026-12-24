import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import {
  type ChildProcess,
  spawn,
} from 'node:child_process'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  rmSync,
  rmdirSync,
} from 'node:fs'
import { chmod, mkdir, mkdtemp, open, rename, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { SettingsJson } from '../utils/settings/types.js'
import {
  getInitialSettings,
  getSettingsForSource,
} from '../utils/settings/settings.js'
import {
  encodeSSHPermissionBootstrap,
  extractEditablePermissionOverlay,
} from './managedSSHPermissions.js'
import { quote } from '../utils/bash/shellQuote.js'
import { isInBundledMode } from '../utils/bundledMode.js'
import { execFileNoThrowWithCwd } from '../utils/execFileNoThrow.js'
import { logForDebugging } from '../utils/debug.js'
import { registerCleanup } from '../utils/cleanupRegistry.js'
import {
  SSHSessionManager,
  type SSHSessionCallbacks,
} from './SSHSessionManager.js'
import {
  startSSHAuthProxy,
  type SSHAuthProxy,
} from './sshAuthProxy.js'
import { attachLocalStdioProxyTunnel } from './sshStdioTunnel.js'

const FORK_RELEASES_URL =
  'https://github.com/Esonhugh/claude-code/releases/download'
const SSH_COMMAND_TIMEOUT_MS = 2 * 60_000
const SSH_DOWNLOAD_TIMEOUT_MS = 5 * 60_000
const SSH_DEPLOY_TIMEOUT_MS = 5 * 60_000
const SSH_DEPLOY_ATTEMPTS = 3
const SSH_DEPLOY_CHUNK_SIZE = 16 * 1024 * 1024
const SSH_CONTROL_STOP_TIMEOUT_MS = 10_000
const SSH_TCP_FALLBACK_PORT_ATTEMPTS = 3
const REMOTE_SOCKET_NAME = 'api.sock'

export type SSHConfig = NonNullable<SettingsJson['sshConfigs']>[number]

export type SSHConnection = {
  host: string
  sshArgs: string[]
  startDirectory: string | undefined
  controlPath?: string
}

export type SSHSession = {
  proc: ChildProcess
  proxy: SSHAuthProxy
  target: string
  remoteCwd: string
  local?: boolean
  sshRemoteToken?: string
  createManager: (callbacks: SSHSessionCallbacks) => SSHSessionManager
  getStderrTail: () => string
}

export type SSHSessionOptions = {
  host: string
  cwd?: string
  localVersion: string
  permissionMode?: string
  dangerouslySkipPermissions?: boolean
  allowDangerouslySkipPermissions?: boolean
  extraCliArgs?: string[]
  extraEnv?: Record<string, string>
  model?: string
}

type LocalSSHSessionOptions = Omit<SSHSessionOptions, 'host' | 'localVersion'> & {
  target?: string
}

export type SSHSessionProgress = {
  onProgress?: (message: string) => void
}

type SpawnProcess = (
  command: string,
  args: string[],
  options: {
    cwd?: string
    env: NodeJS.ProcessEnv
    stdio: ['pipe', 'pipe', 'pipe']
  },
) => ChildProcess

type LocalSSHSessionDeps = {
  startProxy?: () => Promise<SSHAuthProxy>
  spawnProcess?: SpawnProcess
  execPath?: string
  scriptArgs?: string[]
}

export type UnixForwardResult = {
  ok: boolean
  stderr?: string
  noControlMaster?: boolean
}

export type TcpForwardResult = {
  ok: boolean
  remotePort?: number
  stderr?: string
}

export type RemoteSSHSessionDeps = {
  probeRemote?: typeof probeRemote
  ensureRemoteBinary?: typeof ensureRemoteBinary
  startProxy?: () => Promise<SSHAuthProxy>
  spawnProcess?: SpawnProcess
  prepareRemoteSocketDirectory?: typeof prepareRemoteSocketDirectory
  removeRemoteSocketDirectory?: typeof removeRemoteSocketDirectory
  forwardUnixSocket?: (
    connection: SSHConnection,
    remoteSocketPath: string,
    localSocketPath: string,
  ) => Promise<UnixForwardResult>
  forwardTcpPort?: (
    connection: SSHConnection,
    localPort: number,
  ) => Promise<TcpForwardResult>
  stopControlMaster?: typeof stopSSHControlMaster
  registerCleanup?: typeof registerCleanup
  createRemoteSocketDir?: () => string
}

export class SSHSessionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SSHSessionError'
  }
}

const LOCAL_ONLY_CHILD_OPTIONS = new Set([
  '--managed-settings',
  '--setting-sources',
  '--settings',
])

const REMOTE_OPTIONS_WITH_REQUIRED_VALUES = new Set([
  '--advisor',
  '--agent',
  '--agents',
  '--append-system-prompt',
  '--append-system-prompt-file',
  '--effort',
  '--fallback-model',
  '--max-budget-usd',
  '--max-thinking-tokens',
  '--max-turns',
  '--model',
  '--permission-mode',
  '--plugin-dir',
  '--plugin-url',
  '--resume',
  '--resume-session-at',
  '--rewind-files',
  '--session-id',
  '--system-prompt',
  '--system-prompt-file',
  '--task-budget',
  '--thinking',
  '--workload',
])

function assertRemoteChildArgs(args: readonly string[]): void {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === '--') return
    const equals = arg.indexOf('=')
    const name = equals === -1 ? arg : arg.slice(0, equals)
    if (LOCAL_ONLY_CHILD_OPTIONS.has(name)) {
      throw new SSHSessionError(
        'A local-only option cannot be forwarded to an SSH child',
      )
    }
    if (equals === -1 && REMOTE_OPTIONS_WITH_REQUIRED_VALUES.has(name)) index++
  }
}

export function resolveSSHConnection(
  value: string,
  configs: SSHConfig[] = getInitialSettings().sshConfigs ?? [],
): SSHConnection {
  const config = configs.find(item => item.id === value)
  const host = config?.sshHost ?? value
  const hasInvalidHostCharacter = [...host].some(character => {
    const code = character.charCodeAt(0)
    return code <= 0x20 || code === 0x7f
  })
  if (!host || host.startsWith('-') || hasInvalidHostCharacter) {
    throw new SSHSessionError(`Invalid SSH host or config: ${value}`)
  }

  const sshArgs: string[] = []
  if (config?.sshPort !== undefined) {
    if (
      !Number.isInteger(config.sshPort) ||
      config.sshPort < 1 ||
      config.sshPort > 65535
    ) {
      throw new SSHSessionError(`Invalid SSH port: ${config.sshPort}`)
    }
    sshArgs.push('-p', String(config.sshPort))
  }
  if (config?.sshIdentityFile) {
    sshArgs.push('-i', config.sshIdentityFile)
  }
  return {
    host,
    sshArgs,
    startDirectory: config?.startDirectory,
  }
}

function childArgs(options: {
  permissionMode?: string
  dangerouslySkipPermissions?: boolean
  allowDangerouslySkipPermissions?: boolean
  extraCliArgs?: string[]
}): string[] {
  assertRemoteChildArgs(options.extraCliArgs ?? [])
  return [
    '--print',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--replay-user-messages',
    '--permission-prompt-tool',
    'stdio',
    ...(options.permissionMode
      ? ['--permission-mode', options.permissionMode]
      : []),
    ...(options.dangerouslySkipPermissions
      ? ['--dangerously-skip-permissions']
      : []),
    ...(options.allowDangerouslySkipPermissions
      ? ['--allow-dangerously-skip-permissions']
      : []),
    ...(options.extraCliArgs ?? []),
  ]
}

const AUTH_ENV_VARS_TO_UNSET = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_UNIX_SOCKET',
  'CLAUDE_CODE_CLIENT_CERT',
  'CLAUDE_CODE_CLIENT_KEY',
  'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'OPENAI_AUTH_TOKEN',
  'OPENAI_BASE_URL',
  'GEMINI_API_KEY',
  'GEMINI_BASE_URL',
  'CLAUDE_CODE_OPENAI_UNIX_SOCKET',
  'CLAUDE_CODE_OPENAI_AUTH_MODE',
  'CLAUDE_CODE_GEMINI_UNIX_SOCKET',
  'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST',
  'CLAUDE_CODE_SSH_LOCAL_UI',
  'CLAUDE_CODE_SSH_REMOTE',
  'CLAUDE_CODE_SSH_REMOTE_TOKEN',
  'CLAUDE_CODE_SSH_PROXY_URL',
  'CLAUDE_CODE_SSH_PROXY_TOKEN',
  'CLAUDE_CODE_SSH_STDIO_PROXY',
]

type SSHAuthTarget =
  | { kind: 'unix'; socketPath: string }
  | { kind: 'tcp'; proxyUrl: string; proxyToken: string }
  | { kind: 'stdio' }

function authEnvironment(
  proxy: SSHAuthProxy,
  target: SSHAuthTarget,
  sshRemote: boolean,
  sshRemoteToken?: string,
): string[] {
  const transportEnv =
    target.kind === 'stdio'
      ? [
          'CLAUDE_CODE_SSH_STDIO_PROXY=1',
          ...(proxy.provider === 'openai'
            ? [
                `CLAUDE_CODE_OPENAI_AUTH_MODE=${proxy.openAIAuthMode ?? 'platform'}`,
                'CLAUDE_CODE_OAUTH_TOKEN=ssh-anthropic-placeholder',
              ]
            : proxy.provider === 'gemini'
              ? ['CLAUDE_CODE_OAUTH_TOKEN=ssh-anthropic-placeholder']
              : [
                  'ANTHROPIC_BASE_URL=http://localhost',
                  ...(proxy.authKind === 'oauth'
                    ? ['CLAUDE_CODE_OAUTH_TOKEN=ssh-oauth-placeholder']
                    : ['ANTHROPIC_API_KEY=ssh-api-key-placeholder']),
                ]),
        ]
      : target.kind === 'tcp'
        ? [
            `CLAUDE_CODE_SSH_PROXY_URL=${target.proxyUrl}`,
            `CLAUDE_CODE_SSH_PROXY_TOKEN=${target.proxyToken}`,
            ...(proxy.provider === 'openai'
              ? [
                  `OPENAI_BASE_URL=${target.proxyUrl}`,
                  `OPENAI_API_KEY=${target.proxyToken}`,
                  `CLAUDE_CODE_OPENAI_AUTH_MODE=${proxy.openAIAuthMode ?? 'platform'}`,
                  'CLAUDE_CODE_OAUTH_TOKEN=ssh-anthropic-placeholder',
                ]
              : proxy.provider === 'gemini'
                ? [
                    `GEMINI_BASE_URL=${target.proxyUrl}`,
                    `GEMINI_API_KEY=${target.proxyToken}`,
                    'CLAUDE_CODE_OAUTH_TOKEN=ssh-anthropic-placeholder',
                  ]
                : [
                    `ANTHROPIC_BASE_URL=${target.proxyUrl}`,
                    ...(proxy.authKind === 'oauth'
                      ? [`CLAUDE_CODE_OAUTH_TOKEN=${target.proxyToken}`]
                      : [`ANTHROPIC_API_KEY=${target.proxyToken}`]),
                  ]),
          ]
        : proxy.provider === 'openai'
          ? [
              `CLAUDE_CODE_OPENAI_UNIX_SOCKET=${target.socketPath}`,
              `CLAUDE_CODE_OPENAI_AUTH_MODE=${proxy.openAIAuthMode ?? 'platform'}`,
              'CLAUDE_CODE_OAUTH_TOKEN=ssh-anthropic-placeholder',
            ]
          : proxy.provider === 'gemini'
            ? [
                `CLAUDE_CODE_GEMINI_UNIX_SOCKET=${target.socketPath}`,
                'CLAUDE_CODE_OAUTH_TOKEN=ssh-anthropic-placeholder',
              ]
            : [
                `ANTHROPIC_UNIX_SOCKET=${target.socketPath}`,
                'ANTHROPIC_BASE_URL=http://localhost',
                ...(proxy.authKind === 'oauth'
                  ? ['CLAUDE_CODE_OAUTH_TOKEN=ssh-oauth-placeholder']
                  : ['ANTHROPIC_API_KEY=ssh-api-key-placeholder']),
              ]
  return [
    'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1',
    ...(sshRemote
      ? [
          'CLAUDE_CODE_SSH_REMOTE=1',
          `CLAUDE_CODE_SSH_REMOTE_TOKEN=${sshRemoteToken}`,
          `CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP=${encodeSSHPermissionBootstrap(
            extractEditablePermissionOverlay([
              getSettingsForSource('userSettings'),
              getSettingsForSource('projectSettings'),
              getSettingsForSource('localSettings'),
              getSettingsForSource('flagSettings'),
            ]),
          )}`,
        ]
      : []),
    `CLAUDE_CODE_USE_OPENAI=${proxy.provider === 'openai' ? '1' : '0'}`,
    `CLAUDE_CODE_USE_GEMINI=${proxy.provider === 'gemini' ? '1' : '0'}`,
    'CLAUDE_CODE_USE_BEDROCK=0',
    'CLAUDE_CODE_USE_VERTEX=0',
    'CLAUDE_CODE_USE_FOUNDRY=0',
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
    'DISABLE_AUTOUPDATER=1',
    ...transportEnv,
  ]
}

export function buildRemoteLaunchCommand(options: {
  remoteBinaryPath: string
  remoteSocketPath?: string
  remoteProxyUrl?: string
  sshProxyToken?: string
  stdioProxy?: boolean
  sshRemoteToken: string
  cwd: string
  permissionMode?: string
  dangerouslySkipPermissions?: boolean
  allowDangerouslySkipPermissions?: boolean
  extraCliArgs?: string[]
  extraEnv?: Record<string, string>
  model?: string
  provider?: SSHAuthProxy['provider']
  oauth: boolean
}): string {
  const authKind: SSHAuthProxy['authKind'] = options.oauth ? 'oauth' : 'api-key'
  const provider = options.provider ?? 'anthropic'
  const proxy = {
    provider,
    authKind,
    ...(provider === 'openai'
      ? { openAIAuthMode: options.oauth ? 'chatgpt' : 'platform' }
      : {}),
  } as SSHAuthProxy
  const target: SSHAuthTarget = options.stdioProxy
    ? { kind: 'stdio' }
    : options.remoteProxyUrl
      ? {
          kind: 'tcp',
          proxyUrl: options.remoteProxyUrl,
          proxyToken: options.sshProxyToken ?? '',
        }
      : {
          kind: 'unix',
          socketPath: options.remoteSocketPath ?? '',
        }
  const envArgs = authEnvironment(
    proxy,
    target,
    true,
    options.sshRemoteToken,
  )
  const unsetSet = new Set(AUTH_ENV_VARS_TO_UNSET)
  const extraEnvArgs = Object.entries(options.extraEnv ?? {})
    .filter(([k]) => /^[A-Z_][A-Z0-9_]*$/.test(k) && !unsetSet.has(k) && !k.startsWith('ANTHROPIC_'))
    .map(([k, v]) => `${k}=${v}`)
  const command = [
    'env',
    ...AUTH_ENV_VARS_TO_UNSET.flatMap(key => ['-u', key]),
    ...envArgs,
    ...extraEnvArgs,
    options.remoteBinaryPath,
    ...childArgs({
      ...options,
      // The local TUI is the permission authority. Keep the remote stream-json
      // child capable of accepting an explicit /yolo control request; the
      // user's --allow-* flag still controls whether the local Shift+Tab
      // carousel exposes bypass mode.
      allowDangerouslySkipPermissions: true,
      extraCliArgs: [
        ...(options.model ? ['--model', options.model] : []),
        ...(options.extraCliArgs ?? []),
      ],
    }),
  ]
  return `cd -- ${quote([options.cwd])} && ${quote(command)}`
}

function defaultScriptArgs(): string[] {
  if (isInBundledMode() || !process.argv[1]) return []
  return [process.argv[1]]
}

async function createSocketDirectory(): Promise<{
  path: string
  cleanup: () => void
}> {
  const id = randomBytes(12).toString('hex')
  const root = tmpdir()
  const prefix = join(root, `cc-ssh-${id}-`)
  // OpenSSH binds ControlPath + '.' + 16 random characters before renaming it.
  const fits = Buffer.byteLength(join(`${prefix}XXXXXX`, 's.abcdefghijklmnop')) < 104
  const path = await mkdtemp(
    fits ? prefix : join('/tmp', `cc-ssh-${process.pid}-${id}-`),
  )
  return {
    path,
    cleanup: () => {
      try {
        // A successful stop request does not prove the master released its socket.
        rmdirSync(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        logForDebugging(
          `[SSH] socket directory cleanup deferred path=${path} detail=${error instanceof Error ? error.message : String(error)}`,
          { level: 'error' },
        )
        throw error
      }
    },
  }
}

async function defaultProxy(): Promise<SSHAuthProxy> {
  const directory = await createSocketDirectory()
  try {
    const proxy = await startSSHAuthProxy({ socketPath: join(directory.path, 's') })
    return {
      ...proxy,
      stop: () => {
        proxy.stop()
        directory.cleanup()
      },
    }
  } catch (error) {
    directory.cleanup()
    throw error
  }
}

function createSession(
  proc: ChildProcess,
  proxy: SSHAuthProxy,
  target: string,
  remoteCwd: string,
  sshRemoteToken?: string,
): SSHSession {
  const stderrLines: string[] = []
  let stderrRemainder = ''
  proc.stderr?.on('data', chunk => {
    const parts = `${stderrRemainder}${String(chunk)}`.split('\n')
    stderrRemainder = parts.pop() ?? ''
    stderrLines.push(...parts)
    while (stderrLines.length > 20) stderrLines.shift()
  })
  const stopProxy = () => {
    try {
      proxy.stop()
    } catch (error) {
      logForDebugging(
        `[SSH] proxy cleanup failed target=${target} detail=${error instanceof Error ? error.message : String(error)}`,
        { level: 'error' },
      )
    }
  }
  proc.once('error', stopProxy)
  proc.once('close', stopProxy)

  return {
    proc,
    proxy,
    target,
    remoteCwd,
    sshRemoteToken,
    createManager: callbacks =>
      new SSHSessionManager(proc, callbacks, sshRemoteToken),
    getStderrTail: () => [...stderrLines, stderrRemainder].filter(Boolean).join('\n'),
  }
}

export async function createLocalSSHSession(
  options: LocalSSHSessionOptions,
  deps: LocalSSHSessionDeps = {},
): Promise<SSHSession> {
  const startProxy = deps.startProxy ?? defaultProxy
  const spawnProcess = deps.spawnProcess ?? spawn
  const proxy = await startProxy()
  const cwd = options.cwd ?? process.cwd()
  const sshRemoteToken = randomBytes(32).toString('hex')
  const args = [
    ...(deps.scriptArgs ?? defaultScriptArgs()),
    ...childArgs({
      ...options,
      extraCliArgs: [
        ...(options.model ? ['--model', options.model] : []),
        ...(options.extraCliArgs ?? []),
      ],
    }),
  ]
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  }
  for (const key of AUTH_ENV_VARS_TO_UNSET) delete env[key]
  Object.assign(
    env,
    Object.fromEntries(
      authEnvironment(
        proxy,
        { kind: 'unix', socketPath: proxy.socketPath },
        true,
        sshRemoteToken,
      ).map(value => {
        const separator = value.indexOf('=')
        return [value.slice(0, separator), value.slice(separator + 1)]
      }),
    ),
  )

  try {
    const proc = spawnProcess(deps.execPath ?? process.execPath, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    return {
      ...createSession(
        proc,
        proxy,
        options.target ?? 'localhost',
        cwd,
        sshRemoteToken,
      ),
      local: true,
    }
  } catch (error) {
    proxy.stop()
    throw new SSHSessionError('Failed to start local SSH test session', {
      cause: error,
    })
  }
}

function customSSHConfigArgs(): string[] {
  const customConfig = process.env.CLAUDE_CODE_SSH_CONFIG?.trim()
  return customConfig && !customConfig.includes('\0') ? ['-F', customConfig] : []
}

function baseSSHArgs(connection: SSHConnection): string[] {
  return [
    ...customSSHConfigArgs(),
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=30',
    '-o',
    'ConnectionAttempts=3',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    ...(connection.controlPath
      ? [
          '-o',
          'ControlMaster=auto',
          '-o',
          `ControlPath=${connection.controlPath}`,
          '-o',
          'ControlPersist=10m',
        ]
      : []),
    ...connection.sshArgs,
  ]
}

async function runSSH(
  connection: SSHConnection,
  remoteCommand: string,
  timeout = SSH_COMMAND_TIMEOUT_MS,
): Promise<string> {
  logForDebugging(
    `[SSH] command start host=${connection.host} timeoutMs=${timeout} multiplexed=${Boolean(connection.controlPath)}`,
  )
  const startedAt = Date.now()
  const result = await execFileNoThrowWithCwd(
    'ssh',
    [...baseSSHArgs(connection), '--', connection.host, remoteCommand],
    {
      cwd: process.cwd(),
      timeout,
      preserveOutputOnError: true,
      stdin: 'ignore',
    },
  )
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.error || `exit ${result.code}`
    logForDebugging(
      `[SSH] command failed host=${connection.host} durationMs=${Date.now() - startedAt} code=${result.code} detail=${detail}`,
      { level: 'error' },
    )
    throw new SSHSessionError(
      `SSH command failed for ${connection.host}: ${detail}`,
    )
  }
  logForDebugging(
    `[SSH] command complete host=${connection.host} durationMs=${Date.now() - startedAt}`,
  )
  return result.stdout
}

type RemoteProbe = {
  platform: 'linux-x64' | 'linux-arm64'
  home: string
  cwd: string
}

type RemoteBinaryTarget = RemoteProbe['platform'] | 'linux-x64-baseline'

async function probeRemote(
  connection: SSHConnection,
  requestedCwd: string | undefined,
): Promise<RemoteProbe> {
  const cwd = requestedCwd ?? connection.startDirectory ?? '~'
  logForDebugging(`[SSH] probe start host=${connection.host} cwd=${cwd}`)
  const script = [
    'set -eu',
    `requested=${quote([cwd])}`,
    'case "$requested" in "~") requested="$HOME" ;; "~/"*) requested="$HOME/${requested#\~/}" ;; esac',
    'cd -- "$requested"',
    'printf "%s\\n%s\\n%s\\n%s\\n" "$(uname -s)" "$(uname -m)" "$HOME" "$(pwd -P)"',
  ].join('; ')
  const lines = (await runSSH(connection, script))
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
  const [os, arch, home, remoteCwd] = lines
  if (os !== 'Linux') {
    throw new SSHSessionError(`Unsupported remote operating system: ${os || 'unknown'}`)
  }
  const platform =
    arch === 'x86_64' || arch === 'amd64'
      ? 'linux-x64'
      : arch === 'aarch64' || arch === 'arm64'
        ? 'linux-arm64'
        : undefined
  if (!platform) {
    throw new SSHSessionError(`Unsupported remote architecture: ${arch || 'unknown'}`)
  }
  if (!home?.startsWith('/') || !remoteCwd?.startsWith('/')) {
    throw new SSHSessionError('Remote probe returned invalid HOME or cwd')
  }
  logForDebugging(
    `[SSH] probe complete host=${connection.host} platform=${platform} home=${home} cwd=${remoteCwd}`,
  )
  return { platform, home, cwd: remoteCwd }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

function remoteBinaryTarget(probe: RemoteProbe): RemoteBinaryTarget {
  return probe.platform === 'linux-x64'
    ? 'linux-x64-baseline'
    : probe.platform
}

function releaseAssetName(
  version: string,
  target: RemoteBinaryTarget,
): string {
  return `claude-code-v${version}-${target}`
}

function releaseAssetURL(version: string, name: string): string {
  return `${FORK_RELEASES_URL}/v${version}/${name}`
}

async function fetchWithTimeout(
  url: string,
  message: string,
): Promise<Response> {
  try {
    return await fetch(url, {
      signal: AbortSignal.timeout(SSH_DOWNLOAD_TIMEOUT_MS),
    })
  } catch (error) {
    throw new SSHSessionError(message, { cause: error })
  }
}

async function getReleaseChecksum(
  version: string,
  assetName: string,
): Promise<string> {
  const checksumsResponse = await fetchWithTimeout(
    releaseAssetURL(version, 'SHA256SUMS.txt'),
    `Failed to fetch Claude ${version} checksums`,
  )
  if (!checksumsResponse.ok) {
    throw new SSHSessionError(
      `Failed to fetch Claude ${version} checksums: HTTP ${checksumsResponse.status}`,
    )
  }
  const line = (await checksumsResponse.text())
    .split('\n')
    .find(candidate => candidate.trim().endsWith(`  ${assetName}`))
  const checksum = line?.trim().split(/\s+/)[0]
  if (!checksum || !/^[0-9a-f]{64}$/i.test(checksum)) {
    throw new SSHSessionError(
      `Claude ${version} release does not provide a checksum for ${assetName}`,
    )
  }
  return checksum.toLowerCase()
}

async function ensureLocalRemoteBinary(
  version: string,
  target: RemoteBinaryTarget,
  onProgress?: (message: string) => void,
): Promise<string> {
  const base = join(tmpdir(), 'claude-ssh-binaries', version, target)
  const binary = join(base, 'claude')
  const assetName = releaseAssetName(version, target)
  const execDir = dirname(process.execPath)
  for (const packagedAsset of [
    join(execDir, 'dist', 'release', assetName),
    join(execDir, assetName),
  ]) {
    try {
      if ((await stat(packagedAsset)).isFile()) return packagedAsset
    } catch {
      // Check next local packaged candidate.
    }
  }

  let checksum: string
  try {
    checksum = await getReleaseChecksum(version, assetName)
  } catch (err) {
    // For local/unreleased builds where no GitHub Release exists yet, allow deploying a matching
    // locally-built Linux standalone binary (`linux-x64` or `process.execPath`).
    const sameLinuxArch =
      process.platform === 'linux' &&
      ((process.arch === 'x64' && (target === 'linux-x64-baseline' || target === 'linux-x64')) ||
        (process.arch === 'arm64' && target === 'linux-arm64'))
    if (sameLinuxArch) {
      const nativeAsset = releaseAssetName(version, process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64')
      const localFallbacks = [
        join(execDir, 'dist', 'release', nativeAsset),
        join(execDir, nativeAsset),
        ...(!/(?:^|[\\/])(?:bun|node)(?:\.exe)?$/i.test(process.execPath) ? [process.execPath] : []),
      ]
      for (const candidate of localFallbacks) {
        try {
          if ((await stat(candidate)).isFile()) return candidate
        } catch {
          // Try next fallback.
        }
      }
    }
    throw err
  }
  try {
    if ((await stat(binary)).isFile() && (await sha256File(binary)) === checksum) {
      return binary
    }
  } catch {
    // Download a missing or invalid cache entry below.
  }

  onProgress?.(`Downloading Claude ${version} for ${target}…`)
  await mkdir(base, { recursive: true })
  const temporary = `${binary}.tmp.${process.pid}.${randomUUID()}`
  try {
    const response = await fetchWithTimeout(
      releaseAssetURL(version, assetName),
      `Failed to download Claude ${version} for ${target}`,
    )
    if (!response.ok || !response.body) {
      throw new SSHSessionError(
        `Failed to download Claude ${version} for ${target}: HTTP ${response.status}`,
      )
    }
    await pipeline(
      Readable.fromWeb(response.body as never),
      createWriteStream(temporary, { mode: 0o755 }),
    )
    const actual = await sha256File(temporary)
    if (actual !== checksum) {
      throw new SSHSessionError(
        `Downloaded Claude checksum mismatch: expected ${checksum}, got ${actual}`,
      )
    }
    await chmod(temporary, 0o755)
    await rename(temporary, binary)
    return binary
  } finally {
    rmSync(temporary, { force: true })
  }
}

async function uploadBinary(
  connection: SSHConnection,
  localPath: string,
  remotePath: string,
): Promise<void> {
  const expected = await sha256File(localPath)
  const size = (await stat(localPath)).size
  const chunkCount = Math.ceil(size / SSH_DEPLOY_CHUNK_SIZE)
  const temporary = `${remotePath}.tmp.${randomUUID()}`
  const local = await open(localPath, 'r')

  logForDebugging(
    `[SSH] deploy start host=${connection.host} remotePath=${remotePath} size=${size} sha256=${expected} chunks=${chunkCount}`,
  )
  try {
    await runSSH(
      connection,
      `set -eu; mkdir -p -- ${quote([dirname(remotePath)])}; : > ${quote([temporary])}`,
    )
    for (let chunk = 0; chunk < chunkCount; chunk++) {
      const offset = chunk * SSH_DEPLOY_CHUNK_SIZE
      const length = Math.min(SSH_DEPLOY_CHUNK_SIZE, size - offset)
      const buffer = Buffer.allocUnsafe(length)
      const { bytesRead } = await local.read(buffer, 0, length, offset)
      if (bytesRead !== length) {
        throw new SSHSessionError('Failed to read complete Claude deployment chunk')
      }
      const chunkChecksum = createHash('sha256').update(buffer).digest('hex')
      let lastError: Error | undefined

      for (let attempt = 1; attempt <= SSH_DEPLOY_ATTEMPTS; attempt++) {
        logForDebugging(
          `[SSH] deploy chunk start host=${connection.host} chunk=${chunk + 1}/${chunkCount} attempt=${attempt}/${SSH_DEPLOY_ATTEMPTS}`,
        )
        const command = `set -eu; chunk=${quote([`${temporary}.chunk`])}; expected=${quote([chunkChecksum])}; trap 'rm -f -- "$chunk"' EXIT HUP INT TERM; cat > "$chunk"; actual=$(sha256sum "$chunk"); actual=${'${actual%% *}'}; test "$actual" = "$expected"; cat "$chunk" >> ${quote([temporary])}; rm -f -- "$chunk"; trap - EXIT HUP INT TERM`
        const proc = spawn(
          'ssh',
          [...baseSSHArgs(connection), '--', connection.host, command],
          { stdio: ['pipe', 'pipe', 'pipe'] },
        )
        let stderr = ''
        proc.stderr?.on('data', data => {
          stderr = `${stderr}${String(data)}`.slice(-4000)
        })

        try {
          await new Promise<void>((resolve, reject) => {
            let settled = false
            const finish = (error?: Error) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              if (error) reject(error)
              else resolve()
            }
            const timer = setTimeout(() => {
              proc.kill('SIGTERM')
              finish(new SSHSessionError('Timed out deploying Claude chunk over SSH'))
            }, SSH_DEPLOY_TIMEOUT_MS)
            proc.once('error', error => {
              finish(new SSHSessionError('Failed to start SSH deployment', { cause: error }))
            })
            proc.once('close', code => {
              if (code === 0) finish()
              else {
                finish(
                  new SSHSessionError(
                    `Failed to deploy Claude chunk over SSH: ${stderr.trim() || `exit ${code}`}`,
                  ),
                )
              }
            })
            proc.stdin!.end(buffer)
          })
          logForDebugging(
            `[SSH] deploy chunk complete host=${connection.host} chunk=${chunk + 1}/${chunkCount} attempt=${attempt}/${SSH_DEPLOY_ATTEMPTS}`,
          )
          lastError = undefined
          break
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error))
          logForDebugging(
            `[SSH] deploy chunk failed host=${connection.host} chunk=${chunk + 1}/${chunkCount} attempt=${attempt}/${SSH_DEPLOY_ATTEMPTS} detail=${lastError.message}`,
            { level: 'error' },
          )
        }
      }
      if (lastError) throw lastError
    }

    await runSSH(
      connection,
      `set -eu; expected=${quote([expected])}; actual=$(sha256sum ${quote([temporary])}); actual=${'${actual%% *}'}; test "$actual" = "$expected"; chmod 755 ${quote([temporary])}; mv -f -- ${quote([temporary])} ${quote([remotePath])}`,
    )
    logForDebugging(`[SSH] deploy complete host=${connection.host}`)
  } catch (error) {
    await runSSH(
      connection,
      `rm -f -- ${quote([temporary, `${temporary}.chunk`])}`,
    ).catch(() => {})
    throw error
  } finally {
    await local.close()
  }
}

async function prepareRemoteSocketDirectory(
  connection: SSHConnection,
  remoteSocketDir: string,
): Promise<void> {
  await runSSH(
    connection,
    `mkdir -m 700 -- ${quote([remoteSocketDir])}`,
  )
}

async function removeRemoteSocketDirectory(
  connection: SSHConnection,
  remoteSocketDir: string,
): Promise<void> {
  await execFileNoThrowWithCwd(
    'ssh',
    [
      ...baseSSHArgs(connection),
      '--',
      connection.host,
      `rm -rf -- ${quote([remoteSocketDir])}`,
    ],
    {
      cwd: process.cwd(),
      timeout: SSH_COMMAND_TIMEOUT_MS,
      preserveOutputOnError: true,
      stdin: 'ignore',
    },
  )
}

async function stopSSHControlMaster(connection: SSHConnection): Promise<void> {
  if (!connection.controlPath) return
  const result = await execFileNoThrowWithCwd(
    'ssh',
    [
      '-S',
      connection.controlPath,
      '-O',
      'exit',
      '--',
      connection.host,
    ],
    {
      cwd: process.cwd(),
      timeout: SSH_CONTROL_STOP_TIMEOUT_MS,
      preserveOutputOnError: true,
      stdin: 'ignore',
    },
  )
  logForDebugging(
    `[SSH] control master stop host=${connection.host} code=${result.code}`,
  )
}

function parseAllocatedForwardPort(
  stdout: string,
  stderr: string,
): number | undefined {
  const raw =
    /^\s*(\d+)\s*$/m.exec(stdout)?.[1] ??
    /Allocated port (\d+)/i.exec(stderr)?.[1]
  if (!raw) return undefined
  const port = Number(raw)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined
}

async function forwardSSHUnixSocket(
  connection: SSHConnection,
  remoteSocketPath: string,
  localSocketPath: string,
): Promise<UnixForwardResult> {
  if (!connection.controlPath || !existsSync(connection.controlPath)) {
    return { ok: false, stderr: '', noControlMaster: true }
  }
  const result = await execFileNoThrowWithCwd(
    'ssh',
    [
      ...customSSHConfigArgs(),
      '-o',
      'ClearAllForwardings=no',
      '-o',
      'StreamLocalBindUnlink=yes',
      '-S',
      connection.controlPath,
      '-O',
      'forward',
      '-R',
      `${remoteSocketPath}:${localSocketPath}`,
      '--',
      connection.host,
    ],
    {
      cwd: process.cwd(),
      timeout: SSH_COMMAND_TIMEOUT_MS,
      preserveOutputOnError: true,
      stdin: 'ignore',
    },
  )
  if (result.code === 0) return { ok: true }
  const stderr = result.stderr.trim() || result.error || `exit ${result.code}`
  if (/Control socket connect|mux_client_hello_exchange/i.test(stderr)) {
    return { ok: false, stderr, noControlMaster: true }
  }
  return { ok: false, stderr }
}

async function forwardSSHTcpPort(
  connection: SSHConnection,
  localPort: number,
): Promise<TcpForwardResult> {
  if (!connection.controlPath) {
    return {
      ok: false,
      stderr: 'No SSH control socket available for TCP forwarding',
    }
  }
  const runForward = (remoteSpec: string) =>
    execFileNoThrowWithCwd(
      'ssh',
      [
        ...customSSHConfigArgs(),
        '-o',
        'ClearAllForwardings=no',
        '-S',
        connection.controlPath!,
        '-O',
        'forward',
        '-R',
        `${remoteSpec}:127.0.0.1:${localPort}`,
        '--',
        connection.host,
      ],
      {
        cwd: process.cwd(),
        timeout: SSH_COMMAND_TIMEOUT_MS,
        preserveOutputOnError: true,
        stdin: 'ignore',
      },
    )

  const dynamicResult = await runForward('127.0.0.1:0')
  if (dynamicResult.code === 0) {
    const allocated = parseAllocatedForwardPort(
      dynamicResult.stdout,
      dynamicResult.stderr,
    )
    if (allocated !== undefined) {
      return { ok: true, remotePort: allocated }
    }
  }
  let lastStderr =
    dynamicResult.stderr.trim() ||
    dynamicResult.error ||
    `exit ${dynamicResult.code}`

  // Some custom SSH servers implement tcpip-forward but reject dynamic port 0.
  const tried = new Set<number>()
  for (let attempt = 0; attempt < SSH_TCP_FALLBACK_PORT_ATTEMPTS; attempt++) {
    let candidate = 40000 + randomInt(20000)
    while (tried.has(candidate)) candidate = 40000 + randomInt(20000)
    tried.add(candidate)
    const explicitResult = await runForward(`127.0.0.1:${candidate}`)
    if (explicitResult.code === 0) {
      return { ok: true, remotePort: candidate }
    }
    lastStderr =
      explicitResult.stderr.trim() ||
      explicitResult.error ||
      `exit ${explicitResult.code}`
  }

  return { ok: false, stderr: lastStderr }
}

async function ensureRemoteBinary(
  connection: SSHConnection,
  probe: RemoteProbe,
  version: string,
  onProgress?: (message: string) => void,
): Promise<string> {
  const target = remoteBinaryTarget(probe)
  const remotePath = `${probe.home}/.cache/claude-ssh/${version}/${target}/claude`
  logForDebugging(
    `[SSH] remote binary check start host=${connection.host} version=${version} target=${target} path=${remotePath}`,
  )
  const check = await execFileNoThrowWithCwd(
    'ssh',
    [
      ...baseSSHArgs(connection),
      '--',
      connection.host,
      `test -x ${quote([remotePath])} && ${quote([remotePath])} --version`,
    ],
    { timeout: SSH_COMMAND_TIMEOUT_MS, preserveOutputOnError: true },
  )
  if (check.code === 0 && check.stdout.includes(version)) {
    logForDebugging(
      `[SSH] remote binary cache hit host=${connection.host} version=${version} target=${target}`,
    )
    return remotePath
  }
  logForDebugging(
    `[SSH] remote binary cache miss host=${connection.host} version=${version} target=${target} code=${check.code} detail=${check.stderr.trim() || check.error || 'version mismatch'}`,
  )

  const localPath = await ensureLocalRemoteBinary(
    version,
    target,
    onProgress,
  )
  onProgress?.(`Deploying Claude ${version} ${target} to ${connection.host}…`)
  await uploadBinary(connection, localPath, remotePath)
  return remotePath
}

export async function createSSHSession(
  options: SSHSessionOptions,
  progress: SSHSessionProgress = {},
  deps: RemoteSSHSessionDeps = {},
): Promise<SSHSession> {
  const resolvedConnection = resolveSSHConnection(options.host)
  const controlDirectory = await createSocketDirectory()
  const connection = {
    ...resolvedConnection,
    controlPath: join(controlDirectory.path, 's'),
  }
  logForDebugging(
    `[SSH] session start host=${connection.host} requestedCwd=${options.cwd ?? connection.startDirectory ?? '~'} multiplexed=true`,
  )
  let unregisterCleanup = () => {}
  let cleanedUp = false
  const stopControlMaster = async (connection: SSHConnection) => {
    await (deps.stopControlMaster ?? stopSSHControlMaster)(connection)
    controlDirectory.cleanup()
  }
  let cleanup = async () => {
    if (cleanedUp) return
    await stopControlMaster(connection)
    cleanedUp = true
    unregisterCleanup()
  }
  unregisterCleanup = (deps.registerCleanup ?? registerCleanup)(() => cleanup())
  let probe: RemoteProbe
  let remoteBinaryPath: string
  let proxy: SSHAuthProxy
  try {
    progress.onProgress?.(`Probing ${connection.host}…`)
    probe = await (deps.probeRemote ?? probeRemote)(connection, options.cwd)
    remoteBinaryPath = await (
      deps.ensureRemoteBinary ?? ensureRemoteBinary
    )(
      connection,
      probe,
      options.localVersion,
      progress.onProgress,
    )
    proxy = await (deps.startProxy ?? defaultProxy)()
  } catch (error) {
    logForDebugging(
      `[SSH] session start failed host=${connection.host} detail=${error instanceof Error ? error.message : String(error)}`,
      { level: 'error' },
    )
    await cleanup()
    throw error
  }

  const remoteSocketDir =
    deps.createRemoteSocketDir?.() ?? `/tmp/claude-ssh-${randomUUID()}`
  const remoteSocketPath = `${remoteSocketDir}/${REMOTE_SOCKET_NAME}`
  const sshRemoteToken = randomBytes(32).toString('hex')
  const cleanupRemoteSocketDirectory =
    deps.removeRemoteSocketDirectory ?? removeRemoteSocketDirectory
  let hasRemoteSocketDir = true
  cleanup = async () => {
    if (cleanedUp) return
    try {
      proxy.stop()
    } finally {
      try {
        if (hasRemoteSocketDir) {
          await cleanupRemoteSocketDirectory(connection, remoteSocketDir)
        }
      } finally {
        await stopControlMaster(connection)
      }
    }
    cleanedUp = true
    unregisterCleanup()
  }

  try {
    const launchBase = {
      remoteBinaryPath,
      sshRemoteToken,
      cwd: probe.cwd,
      permissionMode: options.permissionMode,
      dangerouslySkipPermissions: options.dangerouslySkipPermissions,
      allowDangerouslySkipPermissions: options.allowDangerouslySkipPermissions,
      extraCliArgs: options.extraCliArgs,
      extraEnv: options.extraEnv,
      model: options.model,
      provider: proxy.provider,
      oauth: proxy.authKind === 'oauth',
    }
    logForDebugging(
      `[SSH] socket directory prepare start host=${connection.host} path=${remoteSocketDir}`,
    )
    await (
      deps.prepareRemoteSocketDirectory ?? prepareRemoteSocketDirectory
    )(connection, remoteSocketDir)

    const unixForward: UnixForwardResult = deps.forwardUnixSocket
      ? await deps.forwardUnixSocket(
          connection,
          remoteSocketPath,
          proxy.socketPath,
        )
      : deps.spawnProcess
        ? { ok: false, stderr: '', noControlMaster: true }
        : await forwardSSHUnixSocket(
            connection,
            remoteSocketPath,
            proxy.socketPath,
          )

    let remoteCommand: string
    let spawnArgs: string[]
    let transport: 'unix' | 'tcp' | 'stdio' = 'unix'

    if (unixForward.ok) {
      remoteCommand = `set -eu; trap ${quote([`rm -rf -- ${remoteSocketDir}`])} EXIT HUP INT TERM; ${buildRemoteLaunchCommand({
        ...launchBase,
        remoteSocketPath,
      })}`
      spawnArgs = [
        ...baseSSHArgs(connection),
        '-T',
        '--',
        connection.host,
        remoteCommand,
      ]
    } else if (unixForward.noControlMaster) {
      remoteCommand = `set -eu; trap ${quote([`rm -rf -- ${remoteSocketDir}`])} EXIT HUP INT TERM; ${buildRemoteLaunchCommand({
        ...launchBase,
        remoteSocketPath,
      })}`
      spawnArgs = [
        ...baseSSHArgs(connection),
        '-T',
        '-o',
        'ClearAllForwardings=no',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'StreamLocalBindUnlink=yes',
        '-R',
        `${remoteSocketPath}:${proxy.socketPath}`,
        '--',
        connection.host,
        remoteCommand,
      ]
    } else {
      logForDebugging(
        `[SSH] unix socket reverse forwarding rejected host=${connection.host} detail=${unixForward.stderr}; falling back to loopback TCP`,
        { level: 'warn' },
      )
      hasRemoteSocketDir = false
      await cleanupRemoteSocketDirectory(connection, remoteSocketDir).catch(
        () => {},
      )
      let tcpForward: TcpForwardResult = {
        ok: false,
        stderr: 'loopback TCP listener unavailable',
      }
      let tcp: { port: number; token: string } | undefined
      if (proxy.startTcpListener) {
        tcp = await proxy.startTcpListener()
        tcpForward = await (deps.forwardTcpPort ?? forwardSSHTcpPort)(
          connection,
          tcp.port,
        )
      }
      if (tcp && tcpForward.ok && tcpForward.remotePort) {
        transport = 'tcp'
        const remoteProxyUrl = `http://127.0.0.1:${tcpForward.remotePort}`
        remoteCommand = `set -eu; ${buildRemoteLaunchCommand({
          ...launchBase,
          remoteProxyUrl,
          sshProxyToken: tcp.token,
        })}`
      } else {
        proxy.stopTcpListener?.()
        logForDebugging(
          `[SSH] loopback TCP reverse forwarding rejected host=${connection.host} detail=${tcpForward.stderr ?? 'rejected'}; falling back to stdio auth proxy tunnel`,
          { level: 'warn' },
        )
        transport = 'stdio'
        remoteCommand = `set -eu; ${buildRemoteLaunchCommand({
          ...launchBase,
          stdioProxy: true,
        })}`
      }
      spawnArgs = [
        ...baseSSHArgs(connection),
        '-T',
        '--',
        connection.host,
        remoteCommand,
      ]
    }

    logForDebugging(
      `[SSH] remote child spawn start host=${connection.host} cwd=${probe.cwd} provider=${proxy.provider} transport=${transport} sshRemote=true bypass=${options.permissionMode === 'bypassPermissions' || options.dangerouslySkipPermissions === true}`,
    )
    const proc = (deps.spawnProcess ?? spawn)('ssh', spawnArgs, {
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let cleanupPromise: Promise<void> | undefined
    cleanup = () => {
      cleanupPromise ??= (async () => {
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill('SIGTERM')
        }
        try {
          if (hasRemoteSocketDir) {
            await cleanupRemoteSocketDirectory(connection, remoteSocketDir)
          }
        } finally {
          try {
            proxy.stop()
          } finally {
            await stopControlMaster(connection)
          }
        }
        unregisterCleanup()
      })().catch(error => {
        cleanupPromise = undefined
        logForDebugging(
          `[SSH] session cleanup failed host=${connection.host} detail=${error instanceof Error ? error.message : String(error)}`,
          { level: 'error' },
        )
        throw error
      })
      return cleanupPromise
    }
    proc.once('close', code => {
      logForDebugging(
        `[SSH] remote child closed host=${connection.host} code=${code ?? 'null'}`,
      )
      // The cleanup logs failures and stays registered while its socket is live.
      void cleanup().catch(() => {})
    })
    proc.once('error', error => {
      logForDebugging(
        `[SSH] remote child error host=${connection.host} detail=${error.message}`,
        { level: 'error' },
      )
      // The cleanup logs failures and stays registered while its socket is live.
      void cleanup().catch(() => {})
    })
    const sessionProc =
      transport === 'stdio'
        ? attachLocalStdioProxyTunnel(proc, proxy.socketPath)
        : proc
    logForDebugging(`[SSH] session ready host=${connection.host} cwd=${probe.cwd}`)
    return createSession(
      sessionProc,
      proxy,
      options.host,
      probe.cwd,
      sshRemoteToken,
    )
  } catch (error) {
    logForDebugging(
      `[SSH] session start failed host=${connection.host} detail=${error instanceof Error ? error.message : String(error)}`,
      { level: 'error' },
    )
    await cleanup()
    if (error instanceof SSHSessionError) throw error
    throw new SSHSessionError(`Failed to start SSH session to ${connection.host}`, {
      cause: error,
    })
  }
}
