import { createHash, randomBytes, randomUUID } from 'node:crypto'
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
import { homedir, tmpdir } from 'node:os'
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
import { fileHistoryEnabled } from '../utils/fileHistory.js'
import { registerCleanup } from '../utils/cleanupRegistry.js'
import { getProxyFetchOptions } from '../utils/proxy.js'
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
const REMOTE_SOCKET_NAME = 'api.sock'

export type SSHConfig = NonNullable<SettingsJson['sshConfigs']>[number]

export type SSHConnection = {
  host: string
  sshArgs: string[]
  startDirectory: string | undefined
  controlPath?: string
  sshConfigPath?: string
}

export type SSHSession = {
  proc: ChildProcess
  proxy: SSHAuthProxy
  target: string
  remoteCwd: string
  transport?: 'unix' | 'stdio'
  local?: boolean
  noSessionPersistence?: boolean
  sshRemoteToken?: string
  createManager: (callbacks: SSHSessionCallbacks) => SSHSessionManager
  getStderrTail: () => string
  reconnect?: (
    options: {
      resumeSessionId?: string | null
      cwd?: string
      model?: string
      permissionMode?: string
    },
    progress?: SSHSessionProgress,
  ) => Promise<SSHSession>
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
  sshConfigPath?: string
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
  probeDirectUnixForward?: (
    connection: SSHConnection,
    remoteSocketPath: string,
    localSocketPath: string,
  ) => Promise<{ ok: boolean; stderr?: string }>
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
  '--autocompact',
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
  const extraCliArgs = options.extraCliArgs ?? []
  assertRemoteChildArgs(extraCliArgs)
  const hasPartialFlag = extraCliArgs.includes('--include-partial-messages')
  return [
    '--print',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--replay-user-messages',
    ...(hasPartialFlag ? [] : ['--include-partial-messages']),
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
    ...extraCliArgs,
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
  'CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP',
  'CLAUDE_CODE_SSH_REMOTE',
  'CLAUDE_CODE_SSH_REMOTE_TOKEN',
  'CLAUDE_CODE_SSH_STDIO_PROXY',
]

type SSHAuthTarget =
  | { kind: 'unix'; socketPath: string }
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
              getSettingsForSource('localSettings'),
              getSettingsForSource('flagSettings'),
            ]),
          )}`,
          ...(fileHistoryEnabled()
            ? ['CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1']
            : []),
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
    .filter(
      ([k]) =>
        /^[A-Z_][A-Z0-9_]*$/.test(k) &&
        !unsetSet.has(k) &&
        !k.startsWith('ANTHROPIC_') &&
        !k.startsWith('CLAUDE_CODE_SSH_') &&
        !k.startsWith('CLAUDE_CODE_USE_'),
    )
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
  if (process.platform === 'win32') {
    const pipeName = `\\\\.\\pipe\\claude-ssh-${process.pid}-${randomBytes(12).toString('hex')}`
    return startSSHAuthProxy({ socketPath: pipeName })
  }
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

export function buildReconnectExtraCliArgs(
  extraCliArgs: readonly string[] | undefined,
  resumeSessionId: string | null | undefined,
): string[] {
  const filtered: string[] = []
  const args = extraCliArgs ?? []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--continue' || arg === '-c' || arg === '--fork-session') {
      continue
    }
    if (arg === '--resume' || arg === '-r' || arg === '--session-id') {
      if (i + 1 < args.length && !args[i + 1]!.startsWith('-')) i++
      continue
    }
    if (
      arg.startsWith('--resume=') ||
      arg.startsWith('--session-id=')
    ) {
      continue
    }
    filtered.push(arg)
  }
  if (resumeSessionId) filtered.push('--resume', resumeSessionId)
  return filtered
}

function createSession(
  proc: ChildProcess,
  proxy: SSHAuthProxy,
  target: string,
  remoteCwd: string,
  sshRemoteToken?: string,
  noSessionPersistence?: boolean,
  transport: 'unix' | 'stdio' = 'unix',
  reconnect?: SSHSession['reconnect'],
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
    transport,
    ...(noSessionPersistence ? { noSessionPersistence: true } : {}),
    sshRemoteToken,
    createManager: callbacks =>
      new SSHSessionManager(proc, callbacks, sshRemoteToken),
    getStderrTail: () => [...stderrLines, stderrRemainder].filter(Boolean).join('\n'),
    ...(reconnect ? { reconnect } : {}),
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
        options.extraCliArgs?.includes('--no-session-persistence'),
        'unix',
        ({ resumeSessionId, cwd: nextCwd, model: nextModel, permissionMode: nextPermissionMode }) =>
          createLocalSSHSession(
            {
              ...options,
              cwd: nextCwd ?? cwd,
              ...(nextModel !== undefined ? { model: nextModel } : {}),
              ...(nextPermissionMode !== undefined
                ? {
                    permissionMode: nextPermissionMode,
                    ...(nextPermissionMode !== 'bypassPermissions'
                      ? {
                          dangerouslySkipPermissions: false,
                          allowDangerouslySkipPermissions: Boolean(
                            options.dangerouslySkipPermissions ||
                              options.allowDangerouslySkipPermissions,
                          ),
                        }
                      : {}),
                  }
                : {}),
              extraCliArgs: buildReconnectExtraCliArgs(
                options.extraCliArgs,
                resumeSessionId,
              ),
            },
            deps,
          ),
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

function customSSHConfigArgs(connection?: SSHConnection): string[] {
  const customConfig = (connection?.sshConfigPath ?? process.env.CLAUDE_CODE_SSH_CONFIG)?.trim()
  return customConfig && !customConfig.includes('\0') ? ['-F', customConfig] : []
}

function baseSSHArgs(connection: SSHConnection): string[] {
  return [
    ...customSSHConfigArgs(connection),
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

export type RemoteProbe = {
  platform: 'linux-x64' | 'linux-arm64' | 'darwin-arm64' | 'darwin-x64'
  libc?: 'glibc' | 'musl' | 'bsd'
  home: string
  cwd: string
}

type RemoteBinaryTarget =
  | RemoteProbe['platform']
  | 'linux-x64-baseline'
  | 'linux-x64-musl'
  | 'linux-arm64-musl'

const PROBE_SENTINEL = '__CLAUDE_SSH_PROBE__'

export function buildRemoteProbeScript(cwd: string): string {
  return [
    'set -eu',
    `requested=${quote([cwd])}`,
    'case "$requested" in "~") requested="$HOME" ;; "~/"*) requested="$HOME/${requested#\~/}" ;; esac',
    'cd -- "$requested"',
    'os="$(uname -s)"',
    'arch="$(uname -m)"',
    'libc=glibc',
    'if [ "$os" = "Darwin" ]; then libc=bsd; if [ "$arch" = "x86_64" ] && [ "$(sysctl -in hw.optional.arm64 2>/dev/null || echo 0)" = "1" ]; then arch="arm64"; fi; elif (ldd --version 2>&1 || true) | grep -qi musl || [ -e /lib/ld-musl-x86_64.so.1 ] || [ -e /lib/ld-musl-aarch64.so.1 ]; then libc=musl; fi',
    `printf "%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n" ${quote([PROBE_SENTINEL])} "$os" "$arch" "$libc" "$HOME" "$(pwd -P)"`,
  ].join('; ')
}

export function parseRemoteProbeOutput(output: string): RemoteProbe {
  const rawLines = output
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
  const sentinelIdx = rawLines.lastIndexOf(PROBE_SENTINEL)
  const lines = sentinelIdx >= 0 ? rawLines.slice(sentinelIdx + 1) : rawLines
  const hasLibc =
    lines.length >= 5 &&
    (lines[2] === 'glibc' || lines[2] === 'musl' || lines[2] === 'bsd')
  const [os, arch, libcRaw, home, remoteCwd] = hasLibc
    ? [lines[0], lines[1], lines[2] as 'glibc' | 'musl' | 'bsd', lines[3], lines[4]]
    : [lines[0], lines[1], 'glibc' as const, lines[2], lines[3]]
  if (os !== 'Linux' && os !== 'Darwin') {
    throw new SSHSessionError(`Unsupported remote operating system: ${os || 'unknown'}`)
  }
  const platform: RemoteProbe['platform'] | undefined =
    os === 'Darwin'
      ? arch === 'arm64' || arch === 'aarch64'
        ? 'darwin-arm64'
        : arch === 'x86_64' || arch === 'amd64'
          ? 'darwin-x64'
          : undefined
      : arch === 'x86_64' || arch === 'amd64'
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
  return { platform, libc: libcRaw, home, cwd: remoteCwd }
}

async function probeRemote(
  connection: SSHConnection,
  requestedCwd: string | undefined,
): Promise<RemoteProbe> {
  const cwd = requestedCwd ?? connection.startDirectory ?? '~'
  logForDebugging(`[SSH] probe start host=${connection.host} cwd=${cwd}`)
  const probe = parseRemoteProbeOutput(
    await runSSH(connection, buildRemoteProbeScript(cwd)),
  )
  logForDebugging(
    `[SSH] probe complete host=${connection.host} platform=${probe.platform} libc=${probe.libc ?? 'glibc'} home=${probe.home} cwd=${probe.cwd}`,
  )
  return probe
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export function remoteBinaryTarget(probe: RemoteProbe): RemoteBinaryTarget {
  if (probe.platform === 'darwin-arm64' || probe.platform === 'darwin-x64') {
    return probe.platform
  }
  if (probe.libc === 'musl') {
    return probe.platform === 'linux-x64' ? 'linux-x64-musl' : 'linux-arm64-musl'
  }
  return probe.platform === 'linux-x64'
    ? 'linux-x64-baseline'
    : probe.platform
}

export function portableSha256Command(fileVar: string): string {
  return `$(if command -v sha256sum >/dev/null 2>&1; then sha256sum ${fileVar}; elif command -v shasum >/dev/null 2>&1; then shasum -a 256 ${fileVar}; else openssl dgst -sha256 -r ${fileVar}; fi)`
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
      ...getProxyFetchOptions({ url }),
      signal: AbortSignal.timeout(SSH_DOWNLOAD_TIMEOUT_MS),
    } as RequestInit)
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
  const base = join(homedir(), '.cache', 'claude-ssh-binaries', version, target)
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
    // locally-built standalone binary (`linux-{x64,arm64}` or `darwin-{x64,arm64}` or `process.execPath`).
    const sameNativeArch =
      (process.platform === 'linux' &&
        ((process.arch === 'x64' && (target === 'linux-x64-baseline' || target === 'linux-x64')) ||
          (process.arch === 'arm64' && target === 'linux-arm64'))) ||
      (process.platform === 'darwin' &&
        ((process.arch === 'arm64' && target === 'darwin-arm64') ||
          (process.arch === 'x64' && target === 'darwin-x64')))
    if (sameNativeArch) {
      const nativeAsset = releaseAssetName(
        version,
        process.platform === 'darwin'
          ? process.arch === 'arm64'
            ? 'darwin-arm64'
            : 'darwin-x64'
          : process.arch === 'arm64'
            ? 'linux-arm64'
            : 'linux-x64',
      )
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
    if (target === 'darwin-x64') {
      throw new SSHSessionError(
        'Intel macOS (darwin-x64) remote hosts are not published in releases; Apple Silicon (darwin-arm64) or a local darwin-x64 binary is required',
        { cause: err },
      )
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
  await mkdir(base, { recursive: true, mode: 0o700 })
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

      const seekMiB = Math.floor(offset / (1024 * 1024))
      for (let attempt = 1; attempt <= SSH_DEPLOY_ATTEMPTS; attempt++) {
        logForDebugging(
          `[SSH] deploy chunk start host=${connection.host} chunk=${chunk + 1}/${chunkCount} attempt=${attempt}/${SSH_DEPLOY_ATTEMPTS}`,
        )
        const command = `set -eu; chunk=${quote([`${temporary}.chunk`])}; expected=${quote([chunkChecksum])}; trap 'rm -f -- "$chunk"' EXIT HUP INT TERM; cat > "$chunk"; actual=${portableSha256Command('"$chunk"')}; actual=${'${actual%% *}'}; test "$actual" = "$expected"; dd if="$chunk" of=${quote([temporary])} bs=1048576 seek=${seekMiB} conv=notrunc 2>/dev/null; rm -f -- "$chunk"; trap - EXIT HUP INT TERM`
        const proc = spawn(
          'ssh',
          [...baseSSHArgs(connection), '--', connection.host, command],
          { stdio: ['pipe', 'pipe', 'pipe'] },
        )
        let stderr = ''
        proc.stderr?.on('data', data => {
          stderr = `${stderr}${String(data)}`.slice(-4000)
        })
        proc.stdin?.on('error', () => {
          // Handled by child process close/error listeners; avoid unhandled EPIPE.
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
      `set -eu; expected=${quote([expected])}; actual=${portableSha256Command(quote([temporary]))}; actual=${'${actual%% *}'}; test "$actual" = "$expected"; chmod 755 ${quote([temporary])}; mv -f -- ${quote([temporary])} ${quote([remotePath])}`,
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
      '-o',
      'ConnectTimeout=5',
      '-o',
      'ConnectionAttempts=1',
      ...baseSSHArgs(connection),
      '--',
      connection.host,
      `rm -rf -- ${quote([remoteSocketDir])}`,
    ],
    {
      cwd: process.cwd(),
      timeout: SSH_CONTROL_STOP_TIMEOUT_MS,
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
      ...customSSHConfigArgs(connection),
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
      ...customSSHConfigArgs(connection),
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

export function buildDirectUnixForwardProbeArgs(
  connection: SSHConnection,
  remoteSocketPath: string,
  localSocketPath: string,
): string[] {
  const probeSocketPath = `${dirname(remoteSocketPath)}/probe.sock`
  return [
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    ...baseSSHArgs({ ...connection, controlPath: undefined }),
    '-T',
    '-o',
    'ClearAllForwardings=no',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'StreamLocalBindUnlink=yes',
    '-R',
    `${probeSocketPath}:${localSocketPath}`,
    '--',
    connection.host,
    `rm -f -- ${quote([probeSocketPath])}`,
  ]
}

async function probeDirectSSHUnixForward(
  connection: SSHConnection,
  remoteSocketPath: string,
  localSocketPath: string,
): Promise<{ ok: boolean; stderr?: string }> {
  const result = await execFileNoThrowWithCwd(
    'ssh',
    buildDirectUnixForwardProbeArgs(connection, remoteSocketPath, localSocketPath),
    {
      cwd: process.cwd(),
      timeout: SSH_COMMAND_TIMEOUT_MS,
      preserveOutputOnError: true,
      stdin: 'ignore',
    },
  )
  if (result.code === 0) return { ok: true }
  return { ok: false, stderr: result.stderr.trim() || result.error || `exit ${result.code}` }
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
  const reportedLine = check.stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean)
  if (
    check.code === 0 &&
    reportedLine &&
    (reportedLine === version || reportedLine.startsWith(`${version} `))
  ) {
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
  const controlDirectory = process.platform === 'win32' ? undefined : await createSocketDirectory()
  const connection: SSHConnection = {
    ...resolvedConnection,
    ...(controlDirectory ? { controlPath: join(controlDirectory.path, 's') } : {}),
    ...(options.sshConfigPath ? { sshConfigPath: options.sshConfigPath } : {}),
  }
  logForDebugging(
    `[SSH] session start host=${connection.host} requestedCwd=${options.cwd ?? connection.startDirectory ?? '~'} multiplexed=${Boolean(connection.controlPath)}`,
  )
  let unregisterCleanup = () => {}
  let cleanedUp = false
  const stopControlMaster = async (connection: SSHConnection) => {
    await (deps.stopControlMaster ?? stopSSHControlMaster)(connection)
    controlDirectory?.cleanup()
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
    const win32StdioOnly =
      process.platform === 'win32' &&
      !deps.forwardUnixSocket &&
      !deps.prepareRemoteSocketDirectory
    if (!win32StdioOnly) {
      logForDebugging(
        `[SSH] socket directory prepare start host=${connection.host} path=${remoteSocketDir}`,
      )
      await (
        deps.prepareRemoteSocketDirectory ?? prepareRemoteSocketDirectory
      )(connection, remoteSocketDir)
    } else {
      hasRemoteSocketDir = false
    }

    let unixForward: UnixForwardResult = deps.forwardUnixSocket
      ? await deps.forwardUnixSocket(
          connection,
          remoteSocketPath,
          proxy.socketPath,
        )
      : deps.spawnProcess
        ? { ok: false, stderr: '', noControlMaster: true }
        : win32StdioOnly
          ? { ok: false, stderr: 'Windows SSH client uses stdio auth proxy tunnel' }
          : await forwardSSHUnixSocket(
              connection,
              remoteSocketPath,
              proxy.socketPath,
            )

    if (!unixForward.ok && unixForward.noControlMaster && (!deps.spawnProcess || deps.probeDirectUnixForward)) {
      const probeResult = await (deps.probeDirectUnixForward ?? probeDirectSSHUnixForward)(
        connection,
        remoteSocketPath,
        proxy.socketPath,
      )
      if (!probeResult.ok) {
        unixForward = { ok: false, stderr: probeResult.stderr ?? 'direct unix forward rejected' }
      }
    }

    let remoteCommand: string
    let spawnArgs: string[]
    let transport: 'unix' | 'stdio' = 'unix'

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
        `[SSH] unix socket reverse forwarding rejected host=${connection.host} detail=${unixForward.stderr}; falling back to stdio auth proxy tunnel`,
        { level: 'warn' },
      )
      hasRemoteSocketDir = false
      await cleanupRemoteSocketDirectory(connection, remoteSocketDir).catch(
        () => {},
      )
      transport = 'stdio'
      remoteCommand = `set -eu; ${buildRemoteLaunchCommand({
        ...launchBase,
        stdioProxy: true,
      })}`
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
      options.extraCliArgs?.includes('--no-session-persistence'),
      transport,
      ({ resumeSessionId, cwd: nextCwd, model: nextModel, permissionMode: nextPermissionMode }, reconnectProgress) =>
        createSSHSession(
          {
            ...options,
            cwd: nextCwd ?? probe.cwd,
            ...(nextModel !== undefined ? { model: nextModel } : {}),
            ...(nextPermissionMode !== undefined
              ? {
                  permissionMode: nextPermissionMode,
                  ...(nextPermissionMode !== 'bypassPermissions'
                    ? {
                        dangerouslySkipPermissions: false,
                        allowDangerouslySkipPermissions: Boolean(
                          options.dangerouslySkipPermissions ||
                            options.allowDangerouslySkipPermissions,
                        ),
                      }
                    : {}),
                }
              : {}),
            extraCliArgs: buildReconnectExtraCliArgs(
              options.extraCliArgs,
              resumeSessionId,
            ),
          },
          reconnectProgress ?? progress,
          deps,
        ),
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
