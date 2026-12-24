import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createConnection, createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, it } from 'bun:test'
import {
  buildRemoteLaunchCommand,
  createLocalSSHSession,
  createSSHSession,
  resolveSSHConnection,
  SSHSessionError,
} from './createSSHSession.js'
import { startSSHAuthProxy } from './sshAuthProxy.js'

type FakeProcess = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill: () => boolean
}

function createFakeProcess(): FakeProcess {
  const proc = new EventEmitter() as FakeProcess
  proc.stdin = new PassThrough()
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.exitCode = null
  proc.signalCode = null
  proc.kill = () => true
  return proc
}

async function withTempRoot(
  kind: 'short' | 'long' | 'multibyte',
  run: (root: string) => Promise<void>,
): Promise<void> {
  const parent = await mkdtemp(join('/tmp', `cc-ssh-test-${process.pid}-`))
  const root = kind === 'short'
    ? parent
    : join(parent, kind === 'long' ? 'x'.repeat(100) : '界'.repeat(10))
  const previous = process.env.TMPDIR
  const previousKey = process.env.ANTHROPIC_API_KEY
  try {
    await mkdir(root, { recursive: true })
    process.env.ANTHROPIC_API_KEY = 'isolated-socket-test-not-a-credential'
    process.env.TMPDIR = root
    assert.equal(tmpdir(), root)
    if (kind === 'multibyte') {
      const candidate = join(root, `cc-ssh-${'a'.repeat(24)}-XXXXXX`, 's.abcdefghijklmnop')
      assert.ok(candidate.length < 104)
      assert.ok(Buffer.byteLength(candidate) >= 104)
    }
    await run(root)
  } finally {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
    if (previousKey === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = previousKey
    await rm(parent, { recursive: true, force: true })
  }
}

async function listenUnix(server: Server, path: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

async function connectUnix(path: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(path)
    socket.once('error', reject)
    socket.once('connect', () => {
      socket.end()
    })
    socket.once('close', hadError => { if (!hadError) resolve() })
  })
}

async function closeUnix(server: Server): Promise<void> {
  if (!server.listening) return
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  })
}

describe('SSH connection config', () => {
  it('resolves managed config ids without putting user input in shell syntax', () => {
    assert.deepEqual(
      resolveSSHConnection('prod', [
        {
          id: 'prod',
          name: 'Production',
          sshHost: 'user@example.com',
          sshPort: 2222,
          sshIdentityFile: '/tmp/key file',
          startDirectory: '~/project',
        },
      ]),
      {
        host: 'user@example.com',
        sshArgs: ['-p', '2222', '-i', '/tmp/key file'],
        startDirectory: '~/project',
      },
    )
  })

  it('treats an unmatched value as an SSH host or alias', () => {
    assert.deepEqual(resolveSSHConnection('pojun-master', []), {
      host: 'pojun-master',
      sshArgs: [],
      startDirectory: undefined,
    })
  })

  it('rejects hosts that could be parsed as SSH options or multiple arguments', () => {
    assert.throws(() => resolveSSHConnection('-oProxyCommand=bad', []), /Invalid SSH host/)
    assert.throws(() => resolveSSHConnection('host name', []), /Invalid SSH host/)
  })
})

describe('remote launch command', () => {
  it('rejects local settings flags instead of embedding them in the remote command', () => {
    const forbiddenArgs = [
      ['--settings', '/local/settings.json'],
      ['--settings={"env":{"SSH_CANARY":"local-only"}}'],
      ['--setting-sources', 'user,project'],
      ['--managed-settings', '{"SSH_CANARY":"local-only"}'],
    ]

    for (const extraCliArgs of forbiddenArgs) {
      assert.throws(
        () =>
          buildRemoteLaunchCommand({
            remoteBinaryPath: '/tmp/claude',
            remoteSocketPath: '/tmp/api.sock',
            sshRemoteToken: 'test-ssh-token',
            cwd: '/tmp/project',
            extraCliArgs,
            oauth: true,
          }),
        /local-only option cannot be forwarded to an SSH child/,
      )
    }
  })

  it('configures an OpenAI socket tunnel without embedding credentials', () => {
    const command = buildRemoteLaunchCommand({
      remoteBinaryPath: '/tmp/claude',
      remoteSocketPath: '/tmp/api.sock',
      sshRemoteToken: 'test-ssh-token',
      cwd: '/tmp/project',
      provider: 'openai',
      oauth: true,
    })

    assert.match(command, /CLAUDE_CODE_USE_OPENAI\\=1/)
    assert.match(command, /CLAUDE_CODE_OPENAI_UNIX_SOCKET\\=\/tmp\/api\.sock/)
    assert.match(command, /CLAUDE_CODE_OPENAI_AUTH_MODE\\=chatgpt/)
    assert.match(command, /CLAUDE_CODE_SSH_REMOTE\\=1/)
    assert.match(
      command,
      /CLAUDE_CODE_SSH_REMOTE_TOKEN\\=test-ssh-token/,
    )
    assert.equal(command.includes('OPENAI_API_KEY='), false)
    assert.equal(command.includes('OPENAI_AUTH_TOKEN='), false)
    assert.match(command, /-u GEMINI_API_KEY/)
    assert.match(command, /-u GEMINI_BASE_URL/)
    assert.match(command, /-u CLAUDE_CODE_GEMINI_UNIX_SOCKET/)
    assert.match(command, /CLAUDE_CODE_USE_GEMINI\\=0/)
  })

  it('configures a Gemini socket tunnel without embedding credentials', () => {
    const command = buildRemoteLaunchCommand({
      remoteBinaryPath: '/tmp/claude',
      remoteSocketPath: '/tmp/api.sock',
      sshRemoteToken: 'test-ssh-token',
      cwd: '/tmp/project',
      provider: 'gemini',
      oauth: false,
    })

    assert.match(command, /CLAUDE_CODE_USE_GEMINI\\=1/)
    assert.match(command, /CLAUDE_CODE_USE_OPENAI\\=0/)
    assert.match(command, /CLAUDE_CODE_GEMINI_UNIX_SOCKET\\=\/tmp\/api\.sock/)
    assert.match(command, /CLAUDE_CODE_OAUTH_TOKEN\\=ssh-anthropic-placeholder/)
    assert.match(command, /CLAUDE_CODE_SSH_REMOTE\\=1/)
    assert.match(command, /-u GEMINI_API_KEY/)
    assert.match(command, /-u GEMINI_BASE_URL/)
    assert.equal(command.includes('GEMINI_API_KEY='), false)
    assert.equal(command.includes('GEMINI_BASE_URL='), false)
    assert.equal(command.includes('ANTHROPIC_UNIX_SOCKET='), false)
    assert.equal(command.includes('CLAUDE_CODE_OPENAI_UNIX_SOCKET='), false)
  })

  it('keeps the managed remote child available for explicit mode changes', () => {
    const command = buildRemoteLaunchCommand({
      remoteBinaryPath: '/tmp/claude',
      remoteSocketPath: '/tmp/api.sock',
      sshRemoteToken: 'test-ssh-token',
      cwd: '/tmp/project',
      oauth: true,
    })

    assert.match(command, /--allow-dangerously-skip-permissions/)
  })

  it('forwards the resolved local model to the remote child once', () => {
    const command = buildRemoteLaunchCommand({
      remoteBinaryPath: '/tmp/claude',
      remoteSocketPath: '/tmp/api.sock',
      sshRemoteToken: 'test-ssh-token',
      cwd: '/tmp/project',
      model: 'gateway-model',
      extraCliArgs: ['--tools', 'Read', '--strict-mcp-config'],
      oauth: false,
    })

    assert.match(command, /--model gateway-model/)
    assert.equal(command.match(/--model/g)?.length, 1)
    assert.match(command, /--tools Read --strict-mcp-config/)
  })

  it('quotes paths and forwarded values as POSIX shell arguments', () => {
    const command = buildRemoteLaunchCommand({
      remoteBinaryPath: "/tmp/claude's binary",
      remoteSocketPath: '/tmp/socket path',
      sshRemoteToken: 'test-ssh-token',
      cwd: "/tmp/work dir'quoted",
      permissionMode: 'acceptEdits',
      dangerouslySkipPermissions: true,
      allowDangerouslySkipPermissions: true,
      extraCliArgs: ['--model', 'model with spaces; touch /tmp/pwned'],
      oauth: true,
    })

    assert.match(command, /cd --/)
    assert.match(command, /ANTHROPIC_UNIX_SOCKET=/)
    assert.match(command, /ANTHROPIC_BASE_URL\\=http\\:\/\/localhost/)
    assert.match(command, /--input-format stream-json/)
    assert.match(command, /--output-format stream-json/)
    assert.match(command, /--permission-prompt-tool stdio/)
    assert.match(command, /--permission-mode acceptEdits/)
    assert.match(command, /--dangerously-skip-permissions/)
    assert.match(command, /--allow-dangerously-skip-permissions/)
    assert.match(command, /'model with spaces; touch \/tmp\/pwned'/)
    assert.equal(command.includes("--model model with spaces; touch"), false)
    assert.equal(command.includes('exec '), false)
  })
})

describe('local SSH session', () => {
  for (const kind of ['short', 'long', 'multibyte'] as const) {
    it(`binds the default proxy under ${kind} TMP and releases its directory`, async () => {
      await withTempRoot(kind, async root => {
        const proc = createFakeProcess()
        let session: Awaited<ReturnType<typeof createLocalSSHSession>> | undefined
        try {
          session = await createLocalSSHSession(
            { cwd: root },
            { spawnProcess: () => proc as never, execPath: '/unused/claude' },
          )
          const path = session.proxy.socketPath
          assert.ok(Buffer.byteLength(path) < 104)
          assert.equal(path.startsWith(`${root}/`), kind === 'short')
          assert.equal((await stat(dirname(path))).mode & 0o777, 0o700)
          await connectUnix(path)
          session.proxy.stop()
          session.proxy.stop()
          proc.emit('error', new Error('fixture child error'))
          proc.emit('close', 1)
          await new Promise(resolve => setImmediate(resolve))
          assert.equal(existsSync(dirname(path)), false)
        } finally {
          session?.proxy.stop()
        }
      })
    })
  }

  it('releases the default proxy directory when local spawn fails', async () => {
    await withTempRoot('long', async root => {
      let path = ''
      await assert.rejects(createLocalSSHSession(
        { cwd: root },
        {
          spawnProcess: (_command, _args, options) => {
            path = options.env.ANTHROPIC_UNIX_SOCKET!
            throw new Error('fixture spawn failed')
          },
        },
      ), /Failed to start local SSH/)
      assert.equal(existsSync(dirname(path)), false)
    })
  })

  it('releases the default proxy directory when proxy initialization fails', async () => {
    await withTempRoot('short', async root => {
      const previous = process.env.ANTHROPIC_CUSTOM_HEADERS
      process.env.ANTHROPIC_CUSTOM_HEADERS = 'host: invalid.test'
      try {
        await assert.rejects(createLocalSSHSession(
          { cwd: root },
          { spawnProcess: () => { throw new Error('must not spawn') } },
        ), /Invalid ANTHROPIC_CUSTOM_HEADERS/)
        assert.deepEqual(await readdir(root), [])
      } finally {
        if (previous === undefined) delete process.env.ANTHROPIC_CUSTOM_HEADERS
        else process.env.ANTHROPIC_CUSTOM_HEADERS = previous
      }
    })
  })

  it('reports proxy directory cleanup errors without deleting contents and permits retry', async () => {
    await withTempRoot('long', async root => {
      const session = await createLocalSSHSession(
        { cwd: root },
        { spawnProcess: () => createFakeProcess() as never },
      )
      const directory = dirname(session.proxy.socketPath)
      const marker = join(directory, 'pending')
      try {
        await writeFile(marker, 'fixture pending resource')
        assert.throws(() => session.proxy.stop(), { code: 'ENOTEMPTY' })
        assert.equal(existsSync(marker), true)
      } finally {
        await rm(marker, { force: true })
        session.proxy.stop()
      }
      assert.equal(existsSync(directory), false)
    })
  })

  for (const event of ['close', 'error'] as const) {
    it(`does not throw cleanup errors from child ${event} and permits retry`, async () => {
      await withTempRoot('long', async root => {
        const proc = createFakeProcess()
        const session = await createLocalSSHSession(
          { cwd: root },
          { spawnProcess: () => proc as never },
        )
        const directory = dirname(session.proxy.socketPath)
        const marker = join(directory, 'pending')
        try {
          await writeFile(marker, 'fixture pending resource')
          assert.doesNotThrow(() => {
            proc.emit(event, event === 'error' ? new Error('fixture child error') : 0)
          })
          assert.equal(existsSync(marker), true)
          assert.equal(existsSync(session.proxy.socketPath), false)
        } finally {
          await rm(marker, { force: true })
          session.proxy.stop()
        }
        assert.equal(existsSync(directory), false)
      })
    })
  }

  it('forwards the resolved model and extracted root flags to the local child', async () => {
    const proc = createFakeProcess()
    let spawnArgs: string[] = []

    await createLocalSSHSession(
      {
        cwd: '/tmp/project',
        model: 'gateway-model',
        extraCliArgs: ['--continue', '--resume', 'session-id'],
      },
      {
        startProxy: async () => ({
          socketPath: '/tmp/local.sock',
          provider: 'anthropic',
          authKind: 'oauth',
          stop() {},
        }),
        spawnProcess: (_command, args) => {
          spawnArgs = args
          return proc as never
        },
        execPath: '/tmp/claude',
      },
    )

    assert.deepEqual(spawnArgs.slice(-5), [
      '--model',
      'gateway-model',
      '--continue',
      '--resume',
      'session-id',
    ])
  })

  it('returns a usable session and stops the proxy if child startup fails', async () => {
    const proc = createFakeProcess()
    let proxyStopped = 0
    let spawnEnv: NodeJS.ProcessEnv | undefined
    const session = await createLocalSSHSession(
      { cwd: '/tmp/project', target: 'local-test' },
      {
        startProxy: async () => ({
          socketPath: '/tmp/local.sock',
          provider: 'anthropic',
          authKind: 'oauth',
          stop: () => {
            proxyStopped++
          },
        }),
        spawnProcess: (_command, _args, options) => {
          spawnEnv = options.env
          return proc as never
        },
        execPath: '/tmp/claude',
      },
    )

    assert.equal(session.remoteCwd, '/tmp/project')
    assert.equal(session.target, 'local-test')
    assert.match(session.sshRemoteToken ?? '', /^[0-9a-f]{64}$/)
    assert.equal(session.proc, proc)
    assert.equal(typeof session.createManager, 'function')
    assert.equal(spawnEnv?.ANTHROPIC_BASE_URL, 'http://localhost')
    assert.equal(spawnEnv?.CLAUDE_CODE_SSH_REMOTE, '1')
    assert.equal(
      spawnEnv?.CLAUDE_CODE_SSH_REMOTE_TOKEN,
      session.sshRemoteToken,
    )

    proc.emit('error', new Error('spawn failed'))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(proxyStopped, 1)
  })

  it('does not inherit local credentials into an OpenAI child', async () => {
    const proc = createFakeProcess()
    let spawnEnv: NodeJS.ProcessEnv | undefined
    const previousApiKey = process.env.OPENAI_API_KEY
    const previousAuthToken = process.env.OPENAI_AUTH_TOKEN
    const previousBaseURL = process.env.OPENAI_BASE_URL
    const previousGeminiApiKey = process.env.GEMINI_API_KEY
    const previousGeminiBaseURL = process.env.GEMINI_BASE_URL
    const previousCustomHeaders = process.env.ANTHROPIC_CUSTOM_HEADERS
    const previousClientKeyPassphrase =
      process.env.CLAUDE_CODE_CLIENT_KEY_PASSPHRASE
    process.env.OPENAI_API_KEY = 'local-api-key'
    process.env.OPENAI_AUTH_TOKEN = 'local-auth-token'
    process.env.OPENAI_BASE_URL = 'https://gateway.example.test'
    process.env.GEMINI_API_KEY = 'local-gemini-key'
    process.env.GEMINI_BASE_URL = 'https://gemini-gateway.example.test'
    process.env.ANTHROPIC_CUSTOM_HEADERS = 'x-local: secret'
    process.env.CLAUDE_CODE_CLIENT_KEY_PASSPHRASE = 'local-passphrase'

    try {
      await createLocalSSHSession(
        { cwd: '/tmp/project' },
        {
          startProxy: async () => ({
            socketPath: '/tmp/openai.sock',
            provider: 'openai',
            authKind: 'oauth',
            openAIAuthMode: 'chatgpt',
            stop() {},
          }),
          spawnProcess: (_command, _args, options) => {
            spawnEnv = options.env
            return proc as never
          },
          execPath: '/tmp/claude',
        },
      )

      assert.equal(spawnEnv?.CLAUDE_CODE_USE_OPENAI, '1')
      assert.equal(spawnEnv?.CLAUDE_CODE_USE_GEMINI, '0')
      assert.equal(
        spawnEnv?.CLAUDE_CODE_OPENAI_UNIX_SOCKET,
        '/tmp/openai.sock',
      )
      assert.equal(spawnEnv?.CLAUDE_CODE_OPENAI_AUTH_MODE, 'chatgpt')
      assert.equal(spawnEnv?.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, '1')
      assert.equal(spawnEnv?.CLAUDE_CODE_SSH_REMOTE, '1')
      assert.match(spawnEnv?.CLAUDE_CODE_SSH_REMOTE_TOKEN ?? '', /^[0-9a-f]{64}$/)
      assert.equal(spawnEnv?.OPENAI_API_KEY, undefined)
      assert.equal(spawnEnv?.OPENAI_AUTH_TOKEN, undefined)
      assert.equal(spawnEnv?.OPENAI_BASE_URL, undefined)
      assert.equal(spawnEnv?.GEMINI_API_KEY, undefined)
      assert.equal(spawnEnv?.GEMINI_BASE_URL, undefined)
      assert.equal(spawnEnv?.ANTHROPIC_CUSTOM_HEADERS, undefined)
      assert.equal(spawnEnv?.CLAUDE_CODE_CLIENT_KEY_PASSPHRASE, undefined)
    } finally {
      if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = previousApiKey
      if (previousAuthToken === undefined) delete process.env.OPENAI_AUTH_TOKEN
      else process.env.OPENAI_AUTH_TOKEN = previousAuthToken
      if (previousBaseURL === undefined) delete process.env.OPENAI_BASE_URL
      else process.env.OPENAI_BASE_URL = previousBaseURL
      if (previousGeminiApiKey === undefined) delete process.env.GEMINI_API_KEY
      else process.env.GEMINI_API_KEY = previousGeminiApiKey
      if (previousGeminiBaseURL === undefined) delete process.env.GEMINI_BASE_URL
      else process.env.GEMINI_BASE_URL = previousGeminiBaseURL
      if (previousCustomHeaders === undefined) {
        delete process.env.ANTHROPIC_CUSTOM_HEADERS
      } else {
        process.env.ANTHROPIC_CUSTOM_HEADERS = previousCustomHeaders
      }
      if (previousClientKeyPassphrase === undefined) {
        delete process.env.CLAUDE_CODE_CLIENT_KEY_PASSPHRASE
      } else {
        process.env.CLAUDE_CODE_CLIENT_KEY_PASSPHRASE =
          previousClientKeyPassphrase
      }
    }
  })

  it('configures a local Gemini SSH session without exposing local Gemini credentials', async () => {
    const proc = createFakeProcess()
    let spawnEnv: NodeJS.ProcessEnv | undefined
    const previousGeminiApiKey = process.env.GEMINI_API_KEY
    const previousGeminiBaseURL = process.env.GEMINI_BASE_URL
    process.env.GEMINI_API_KEY = 'local-gemini-key'
    process.env.GEMINI_BASE_URL = 'https://gemini-gateway.example.test'

    try {
      await createLocalSSHSession(
        { cwd: '/tmp/project' },
        {
          startProxy: async () => ({
            socketPath: '/tmp/gemini.sock',
            provider: 'gemini',
            authKind: 'api-key',
            stop() {},
          }),
          spawnProcess: (_command, _args, options) => {
            spawnEnv = options.env
            return proc as never
          },
          execPath: '/tmp/claude',
        },
      )

      assert.equal(spawnEnv?.CLAUDE_CODE_USE_GEMINI, '1')
      assert.equal(spawnEnv?.CLAUDE_CODE_USE_OPENAI, '0')
      assert.equal(
        spawnEnv?.CLAUDE_CODE_GEMINI_UNIX_SOCKET,
        '/tmp/gemini.sock',
      )
      assert.equal(
        spawnEnv?.CLAUDE_CODE_OAUTH_TOKEN,
        'ssh-anthropic-placeholder',
      )
      assert.equal(spawnEnv?.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, '1')
      assert.equal(spawnEnv?.CLAUDE_CODE_SSH_REMOTE, '1')
      assert.equal(spawnEnv?.GEMINI_API_KEY, undefined)
      assert.equal(spawnEnv?.GEMINI_BASE_URL, undefined)
      assert.equal(spawnEnv?.ANTHROPIC_UNIX_SOCKET, undefined)
      assert.equal(spawnEnv?.CLAUDE_CODE_OPENAI_UNIX_SOCKET, undefined)
    } finally {
      if (previousGeminiApiKey === undefined) delete process.env.GEMINI_API_KEY
      else process.env.GEMINI_API_KEY = previousGeminiApiKey
      if (previousGeminiBaseURL === undefined) delete process.env.GEMINI_BASE_URL
      else process.env.GEMINI_BASE_URL = previousGeminiBaseURL
    }
  })
})

describe('remote SSH session', () => {
  const probe = {
    platform: 'linux-x64' as const,
    home: '/home/test',
    cwd: '/work',
  }
  const proxy = (stop: () => void = () => {}) => ({
    socketPath: '/tmp/local.sock',
    provider: 'anthropic' as const,
    authKind: 'oauth' as const,
    stop,
  })

  for (const kind of ['short', 'long', 'multibyte'] as const) {
    it(`binds a real control socket with OpenSSH suffix under ${kind} TMP`, async () => {
      await withTempRoot(kind, async root => {
        const server = createServer(socket => socket.end())
        let controlPath = ''
        let cleanup: (() => Promise<void>) | undefined
        try {
          await createSSHSession(
            { host: 'host.example', localVersion: '1.2.3' },
            {},
            {
              probeRemote: async connection => {
                controlPath = connection.controlPath!
                await listenUnix(server, `${controlPath}.abcdefghijklmnop`)
                assert.ok(Buffer.byteLength(`${controlPath}.abcdefghijklmnop`) < 104)
                assert.equal(controlPath.startsWith(`${root}/`), kind === 'short')
                await connectUnix(`${controlPath}.abcdefghijklmnop`)
                assert.equal((await stat(dirname(controlPath))).mode & 0o777, 0o700)
                return probe
              },
              ensureRemoteBinary: async () => '/remote/claude',
              startProxy: async () => proxy(),
              prepareRemoteSocketDirectory: async () => {},
              removeRemoteSocketDirectory: async () => {},
              spawnProcess: () => createFakeProcess() as never,
              stopControlMaster: async () => { await closeUnix(server) },
              registerCleanup: callback => {
                cleanup = callback
                return () => {}
              },
            },
          )
          await cleanup!()
          assert.equal(existsSync(dirname(controlPath)), false)
        } finally {
          await closeUnix(server)
          await cleanup?.()
        }
      })
    })
  }

  it('allocates distinct control and default proxy directories for concurrent sessions', async () => {
    await withTempRoot('long', async () => {
      const paths: string[] = []
      const cleanups: Array<() => Promise<void>> = []
      const sessions = await Promise.all([0, 1].map(() => createSSHSession(
        { host: 'host.example', localVersion: '1.2.3' },
        {},
        {
          probeRemote: async connection => {
            paths.push(connection.controlPath!)
            return probe
          },
          ensureRemoteBinary: async () => '/remote/claude',
          prepareRemoteSocketDirectory: async () => {},
          removeRemoteSocketDirectory: async () => {},
          spawnProcess: () => createFakeProcess() as never,
          stopControlMaster: async () => {},
          registerCleanup: callback => {
            cleanups.push(callback)
            return () => {}
          },
        },
      )))
      try {
        paths.push(...sessions.map(session => session.proxy.socketPath))
        assert.equal(new Set(paths.map(dirname)).size, 4)
        for (const path of paths) {
          assert.match(path, /cc-ssh-(?:[0-9]+-)?[0-9a-f]{24}-[A-Za-z0-9]{6}\/s$/)
          assert.ok(Buffer.byteLength(`${path}.abcdefghijklmnop`) < 104)
        }
        await Promise.all(sessions.map(session => connectUnix(session.proxy.socketPath)))
      } finally {
        await Promise.all(cleanups.map(cleanup => cleanup()))
      }
      for (const path of paths) assert.equal(existsSync(dirname(path)), false)
    })
  })

  for (const phase of ['probe', 'deploy', 'proxy', 'prepare', 'spawn'] as const) {
    it(`releases its control directory after ${phase} startup failure`, async () => {
      await withTempRoot('long', async () => {
        let path = ''
        let cleanup: (() => Promise<void>) | undefined
        let proxyPath: string | undefined
        let stopCalls = 0
        let unregisterCalls = 0
        await assert.rejects(createSSHSession(
          { host: 'host.example', localVersion: '1.2.3' },
          {},
          {
            probeRemote: async connection => {
              path = connection.controlPath!
              if (phase === 'probe') throw new Error('fixture probe failed')
              return probe
            },
            ensureRemoteBinary: async () => {
              if (phase === 'deploy') throw new Error('fixture deploy failed')
              return '/remote/claude'
            },
            ...(phase === 'proxy' ? {
              startProxy: async () => { throw new Error('fixture proxy failed') },
            } : {}),
            prepareRemoteSocketDirectory: async () => {
              if (phase === 'prepare') throw new Error('fixture prepare failed')
            },
            spawnProcess: (_command, args) => {
              proxyPath = args[args.indexOf('-R') + 1]!.split(':').at(-1)
              throw new Error('fixture spawn failed')
            },
            removeRemoteSocketDirectory: async () => {},
            stopControlMaster: async () => { stopCalls++ },
            registerCleanup: callback => {
              cleanup = callback
              return () => { unregisterCalls++ }
            },
          },
        ), /failed|Failed/)
        assert.equal(existsSync(dirname(path)), false)
        if (proxyPath) assert.equal(existsSync(dirname(proxyPath)), false)
        await cleanup?.()
        await cleanup?.()
        assert.equal(stopCalls, 1)
        assert.equal(unregisterCalls, 1)
      })
    })
  }

  for (const event of ['close', 'error'] as const) {
    it(`releases owned directories on child ${event} and repeated cleanup`, async () => {
      await withTempRoot('long', async () => {
        const proc = createFakeProcess()
        let path = ''
        let cleanup: (() => Promise<void>) | undefined
        let unregistered = 0
        const session = await createSSHSession(
          { host: 'host.example', localVersion: '1.2.3' },
          {},
          {
            probeRemote: async connection => {
              path = connection.controlPath!
              return probe
            },
            ensureRemoteBinary: async () => '/remote/claude',
            prepareRemoteSocketDirectory: async () => {},
            removeRemoteSocketDirectory: async () => {},
            spawnProcess: () => proc as never,
            stopControlMaster: async () => {},
            registerCleanup: callback => {
              cleanup = callback
              return () => { unregistered++ }
            },
          },
        )
        try {
          proc.emit(event, event === 'error' ? new Error('fixture child error') : 0)
          await cleanup!()
          proc.emit('close', 0)
          await cleanup!()
          assert.equal(unregistered, 1)
          assert.equal(existsSync(dirname(path)), false)
          assert.equal(existsSync(dirname(session.proxy.socketPath)), false)
        } finally {
          await cleanup?.()
        }
      })
    })
  }

  it('retains cleanup ownership when a failed probe leaves a live master', async () => {
    await withTempRoot('long', async () => {
      const server = createServer(socket => socket.end())
      let path = ''
      let cleanup: (() => Promise<void>) | undefined
      let unregistered = 0
      try {
        await assert.rejects(createSSHSession(
          { host: 'host.example', localVersion: '1.2.3' },
          {},
          {
            probeRemote: async connection => {
              path = connection.controlPath!
              await listenUnix(server, path)
              throw new Error('fixture probe failed')
            },
            stopControlMaster: async () => {},
            registerCleanup: callback => {
              cleanup = callback
              return () => { unregistered++ }
            },
          },
        ), { code: 'ENOTEMPTY' })
        assert.equal(unregistered, 0)
        await connectUnix(path)
        await closeUnix(server)
        await cleanup!()
        assert.equal(unregistered, 1)
        assert.equal(existsSync(dirname(path)), false)
      } finally {
        await closeUnix(server)
        await cleanup?.()
      }
    })
  })

  it('retains cleanup ownership when proxy stop fails and retries on close', async () => {
    await withTempRoot('long', async () => {
      const proc = createFakeProcess()
      let cleanup: (() => Promise<void>) | undefined
      let unregistered = 0
      let stopped = false
      let path = ''
      const session = await createSSHSession(
        { host: 'host.example', localVersion: '1.2.3' },
        {},
        {
          probeRemote: async connection => {
            path = connection.controlPath!
            return probe
          },
          ensureRemoteBinary: async () => '/remote/claude',
          startProxy: async () => proxy(() => {
            if (!stopped) throw new Error('fixture proxy stop failed')
          }),
          prepareRemoteSocketDirectory: async () => {},
          removeRemoteSocketDirectory: async () => {},
          spawnProcess: () => proc as never,
          stopControlMaster: async () => {},
          registerCleanup: callback => {
            cleanup = callback
            return () => { unregistered++ }
          },
        },
      )
      try {
        await assert.rejects(cleanup!(), /fixture proxy stop failed/)
        assert.equal(unregistered, 0)
      } finally {
        stopped = true
        session.proc.emit('error', new Error('fixture child error'))
        session.proc.emit('close', 1)
        await cleanup!()
      }
      assert.equal(unregistered, 1)
      assert.equal(existsSync(dirname(path)), false)
    })
  })

  it('preserves a live control socket after stop returns and retries cleanup', async () => {
    await withTempRoot('long', async () => {
      const server = createServer(socket => socket.end())
      let controlPath = ''
      let cleanup: (() => Promise<void>) | undefined
      let unregistered = 0
      try {
        await createSSHSession(
          { host: 'host.example', localVersion: '1.2.3' },
          {},
          {
            probeRemote: async connection => {
              controlPath = connection.controlPath!
              await listenUnix(server, controlPath)
              return probe
            },
            ensureRemoteBinary: async () => '/remote/claude',
            startProxy: async () => proxy(),
            prepareRemoteSocketDirectory: async () => {},
            removeRemoteSocketDirectory: async () => {},
            spawnProcess: () => createFakeProcess() as never,
            stopControlMaster: async () => {},
            registerCleanup: callback => {
              cleanup = callback
              return () => { unregistered++ }
            },
          },
        )
        await assert.rejects(cleanup!(), { code: 'ENOTEMPTY' })
        assert.equal(existsSync(controlPath), true)
        await connectUnix(controlPath)
        assert.equal(unregistered, 0)
        await closeUnix(server)
        await cleanup!()
        await cleanup!()
        assert.equal(existsSync(dirname(controlPath)), false)
        assert.equal(unregistered, 1)
      } finally {
        await closeUnix(server)
        await cleanup?.()
      }
    })
  })

  it('stops before deployment when the remote probe fails', async () => {
    let deployCalls = 0
    let proxyCalls = 0
    let spawnCalls = 0
    let controlStopCalls = 0

    await assert.rejects(
      createSSHSession(
        { host: 'host.example', localVersion: '1.2.3' },
        {},
        {
          probeRemote: async () => {
            throw new SSHSessionError('probe failed')
          },
          ensureRemoteBinary: async () => {
            deployCalls++
            return '/remote/claude'
          },
          startProxy: async () => {
            proxyCalls++
            return proxy()
          },
          spawnProcess: () => {
            spawnCalls++
            return createFakeProcess() as never
          },
          stopControlMaster: async () => {
            controlStopCalls++
          },
        },
      ),
      /probe failed/,
    )

    assert.equal(deployCalls, 0)
    assert.equal(proxyCalls, 0)
    assert.equal(spawnCalls, 0)
    assert.equal(controlStopCalls, 1)
  })

  it('stops before proxy startup when remote deployment fails', async () => {
    let proxyCalls = 0
    let spawnCalls = 0
    let controlStopCalls = 0

    await assert.rejects(
      createSSHSession(
        { host: 'host.example', localVersion: '1.2.3' },
        {},
        {
          probeRemote: async () => probe,
          ensureRemoteBinary: async () => {
            throw new SSHSessionError('deploy failed')
          },
          startProxy: async () => {
            proxyCalls++
            return proxy()
          },
          spawnProcess: () => {
            spawnCalls++
            return createFakeProcess() as never
          },
          stopControlMaster: async () => {
            controlStopCalls++
          },
        },
      ),
      /deploy failed/,
    )

    assert.equal(proxyCalls, 0)
    assert.equal(spawnCalls, 0)
    assert.equal(controlStopCalls, 1)
  })

  it('cleans up the proxy and remote socket when reverse forwarding fails', async () => {
    const calls: string[] = []

    await assert.rejects(
      createSSHSession(
        { host: 'host.example', localVersion: '1.2.3' },
        {},
        {
          probeRemote: async () => probe,
          ensureRemoteBinary: async () => '/remote/claude',
          startProxy: async () =>
            proxy(() => {
              calls.push('stop')
            }),
          createRemoteSocketDir: () => '/tmp/claude-ssh-test',
          prepareRemoteSocketDirectory: async () => {
            calls.push('prepare')
          },
          spawnProcess: () => {
            calls.push('spawn')
            throw new Error('spawn failed')
          },
          removeRemoteSocketDirectory: async (_connection, path) => {
            calls.push(`remove:${path}`)
          },
          stopControlMaster: async () => {
            calls.push('stop-control')
          },
        },
      ),
      /Failed to start SSH session to host\.example/,
    )

    assert.deepEqual(calls, [
      'prepare',
      'spawn',
      'stop',
      'remove:/tmp/claude-ssh-test',
      'stop-control',
    ])
  })

  it('stops the control master when startup cleanup fails', async () => {
    const calls: string[] = []

    await assert.rejects(
      createSSHSession(
        { host: 'host.example', localVersion: '1.2.3' },
        {},
        {
          probeRemote: async () => probe,
          ensureRemoteBinary: async () => '/remote/claude',
          startProxy: async () =>
            proxy(() => {
              calls.push('stop')
            }),
          createRemoteSocketDir: () => '/tmp/claude-ssh-test',
          prepareRemoteSocketDirectory: async () => {},
          spawnProcess: () => {
            throw new Error('spawn failed')
          },
          removeRemoteSocketDirectory: async () => {
            calls.push('remove')
            throw new Error('cleanup failed')
          },
          stopControlMaster: async () => {
            calls.push('stop-control')
          },
        },
      ),
      /cleanup failed/,
    )

    assert.deepEqual(calls, ['stop', 'remove', 'stop-control'])
  })

  it('opens reverse forwarding after preparation and cleans up on close', async () => {
    const proc = createFakeProcess()
    const calls: string[] = []
    let registeredCleanup: (() => Promise<void>) | undefined
    let unregisterCalls = 0
    let spawnedCommand: string | undefined
    let spawnedArgs: string[] | undefined
    const session = await createSSHSession(
      {
        host: 'host.example',
        localVersion: '1.2.3',
        model: 'gateway-model',
      },
      {},
      {
        probeRemote: async () => probe,
        ensureRemoteBinary: async () => '/remote/claude',
        startProxy: async () =>
          proxy(() => {
            calls.push('stop')
          }),
        createRemoteSocketDir: () => '/tmp/claude-ssh-test',
        prepareRemoteSocketDirectory: async () => {
          calls.push('prepare')
        },
        spawnProcess: (command, args) => {
          calls.push('spawn')
          spawnedCommand = command
          spawnedArgs = args
          return proc as never
        },
        removeRemoteSocketDirectory: async (_connection, path) => {
          calls.push(`remove:${path}`)
        },
        stopControlMaster: async () => {
          calls.push('stop-control')
        },
        registerCleanup: cleanup => {
          registeredCleanup = cleanup
          return () => {
            unregisterCalls++
          }
        },
      },
    )

    assert.equal(session.remoteCwd, '/work')
    assert.equal(session.target, 'host.example')
    assert.match(session.sshRemoteToken ?? '', /^[0-9a-f]{64}$/)
    assert.ok(
      spawnedArgs
        ?.at(-1)
        ?.includes(
          `CLAUDE_CODE_SSH_REMOTE_TOKEN\\=${session.sshRemoteToken}`,
        ),
    )
    assert.equal(spawnedCommand, 'ssh')
    const controlPathArg = spawnedArgs?.find(arg => arg.startsWith('ControlPath='))
    assert.match(
      controlPathArg ?? '',
      /^ControlPath=.*[/\\]cc-ssh-(?:[0-9]+-)?[0-9a-f]{24}-[A-Za-z0-9]{6}[/\\]s$/,
    )
    assert.ok(
      Buffer.byteLength(controlPathArg?.slice('ControlPath='.length) ?? '') < 104,
    )
    assert.ok(spawnedArgs?.includes('ExitOnForwardFailure=yes'))
    assert.ok(spawnedArgs?.includes('StreamLocalBindUnlink=yes'))
    assert.ok(
      spawnedArgs?.includes(
        '/tmp/claude-ssh-test/api.sock:/tmp/local.sock',
      ),
    )
    assert.deepEqual(calls, ['prepare', 'spawn'])
    assert.equal(typeof registeredCleanup, 'function')

    await registeredCleanup?.()
    assert.deepEqual(calls, [
      'prepare',
      'spawn',
      'remove:/tmp/claude-ssh-test',
      'stop',
      'stop-control',
    ])
    assert.equal(unregisterCalls, 1)

    proc.emit('close', 0)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(unregisterCalls, 1)
  })

  it('stops the proxy and control master when remote socket cleanup fails', async () => {
    const proc = createFakeProcess()
    const calls: string[] = []
    let registeredCleanup: (() => Promise<void>) | undefined
    let unregisterCalls = 0

    await createSSHSession(
      { host: 'host.example', localVersion: '1.2.3' },
      {},
      {
        probeRemote: async () => probe,
        ensureRemoteBinary: async () => '/remote/claude',
        startProxy: async () =>
          proxy(() => {
            calls.push('stop')
          }),
        createRemoteSocketDir: () => '/tmp/claude-ssh-test',
        prepareRemoteSocketDirectory: async () => {},
        spawnProcess: () => proc as never,
        removeRemoteSocketDirectory: async () => {
          calls.push('remove')
          if (calls.filter(call => call === 'remove').length === 1) {
            throw new Error('cleanup failed')
          }
        },
        stopControlMaster: async () => {
          calls.push('stop-control')
        },
        registerCleanup: cleanup => {
          registeredCleanup = cleanup
          return () => {
            unregisterCalls++
          }
        },
      },
    )

    await assert.rejects(registeredCleanup?.(), /cleanup failed/)
    assert.deepEqual(calls, ['remove', 'stop', 'stop-control'])
    assert.equal(unregisterCalls, 0)
    await registeredCleanup?.()
    assert.deepEqual(calls, [
      'remove', 'stop', 'stop-control', 'remove', 'stop', 'stop-control',
    ])
    assert.equal(unregisterCalls, 1)
  })

  it('builds remote launch commands for loopback TCP fallback without unix socket env vars', () => {
    const anthropicCmd = buildRemoteLaunchCommand({
      remoteBinaryPath: '/remote/claude',
      remoteProxyUrl: 'http://127.0.0.1:41234',
      sshProxyToken: 'tcp-secret-token',
      sshRemoteToken: 'remote-control-token',
      cwd: '/work',
      provider: 'anthropic',
      oauth: false,
    })
    assert.match(anthropicCmd, /CLAUDE_CODE_SSH_PROXY_URL\\?=http\\?:\/\/127\.0\.0\.1\\?:41234/)
    assert.match(anthropicCmd, /CLAUDE_CODE_SSH_PROXY_TOKEN\\?=tcp-secret-token/)
    assert.match(anthropicCmd, /ANTHROPIC_BASE_URL\\?=http\\?:\/\/127\.0\.0\.1\\?:41234/)
    assert.match(anthropicCmd, /ANTHROPIC_API_KEY\\?=tcp-secret-token/)
    assert.equal(anthropicCmd.includes('ANTHROPIC_UNIX_SOCKET='), false)

    const openaiCmd = buildRemoteLaunchCommand({
      remoteBinaryPath: '/remote/claude',
      remoteProxyUrl: 'http://127.0.0.1:41235',
      sshProxyToken: 'tcp-openai-token',
      sshRemoteToken: 'remote-control-token',
      cwd: '/work',
      provider: 'openai',
      oauth: false,
    })
    assert.match(openaiCmd, /OPENAI_BASE_URL\\?=http\\?:\/\/127\.0\.0\.1\\?:41235/)
    assert.match(openaiCmd, /OPENAI_API_KEY\\?=tcp-openai-token/)
    assert.equal(openaiCmd.includes('CLAUDE_CODE_OPENAI_UNIX_SOCKET='), false)

    const geminiCmd = buildRemoteLaunchCommand({
      remoteBinaryPath: '/remote/claude',
      remoteProxyUrl: 'http://127.0.0.1:41236',
      sshProxyToken: 'tcp-gemini-token',
      sshRemoteToken: 'remote-control-token',
      cwd: '/work',
      provider: 'gemini',
      oauth: false,
    })
    assert.match(geminiCmd, /GEMINI_BASE_URL\\?=http\\?:\/\/127\.0\.0\.1\\?:41236/)
    assert.match(geminiCmd, /GEMINI_API_KEY\\?=tcp-gemini-token/)
    assert.equal(geminiCmd.includes('CLAUDE_CODE_GEMINI_UNIX_SOCKET='), false)
  })

  it('falls back to authenticated loopback TCP forwarding when remote sshd rejects Unix socket forwarding', async () => {
    const proc = createFakeProcess()
    const calls: string[] = []
    let spawnedArgs: string[] | undefined
    const session = await createSSHSession(
      { host: 'devbox-tcp', localVersion: '1.2.3' },
      {},
      {
        probeRemote: async () => probe,
        ensureRemoteBinary: async () => '/remote/claude',
        startProxy: async () => ({
          ...proxy(() => {
            calls.push('stop')
          }),
          startTcpListener: async () => {
            calls.push('start-tcp')
            return { port: 39100, token: 'a'.repeat(64) }
          },
        }),
        createRemoteSocketDir: () => '/tmp/claude-ssh-fallback',
        prepareRemoteSocketDirectory: async () => {
          calls.push('prepare')
        },
        forwardUnixSocket: async () => {
          calls.push('forward-unix')
          return {
            ok: false,
            stderr:
              'mux_client_forward: forwarding request failed: remote port forwarding failed for listen path /tmp/claude-ssh-fallback/api.sock',
          }
        },
        forwardTcpPort: async (_connection, localPort) => {
          calls.push(`forward-tcp:${localPort}`)
          return { ok: true, remotePort: 45123 }
        },
        removeRemoteSocketDirectory: async (_connection, path) => {
          calls.push(`remove:${path}`)
        },
        spawnProcess: (_command, args) => {
          calls.push('spawn')
          spawnedArgs = args
          return proc as never
        },
        stopControlMaster: async () => {
          calls.push('stop-control')
        },
        registerCleanup: () => () => {},
      },
    )

    assert.equal(session.target, 'devbox-tcp')
    assert.deepEqual(calls, [
      'prepare',
      'forward-unix',
      'remove:/tmp/claude-ssh-fallback',
      'start-tcp',
      'forward-tcp:39100',
      'spawn',
    ])
    // Child reuses the already-established ControlMaster TCP forward rather than passing a Unix socket -R
    assert.equal(spawnedArgs?.includes('-R'), false)
    const remoteCmd = spawnedArgs?.at(-1) ?? ''
    assert.match(remoteCmd, /CLAUDE_CODE_SSH_PROXY_URL\\?=http\\?:\/\/127\.0\.0\.1\\?:45123/)
    assert.match(remoteCmd, new RegExp(`CLAUDE_CODE_SSH_PROXY_TOKEN\\\\?=${'a'.repeat(64)}`))
    assert.equal(remoteCmd.includes('ANTHROPIC_UNIX_SOCKET='), false)
  })

  it('falls back to transparent stdio auth proxy tunnel when both Unix socket and loopback TCP forwarding fail', async () => {
    const proc = createFakeProcess()
    const calls: string[] = []
    let spawnedArgs: string[] | undefined
    const session = await createSSHSession(
      { host: 'locked-devbox', localVersion: '1.2.3' },
      {},
      {
        probeRemote: async () => probe,
        ensureRemoteBinary: async () => '/remote/claude',
        startProxy: async () => ({
          ...proxy(() => {
            calls.push('stop')
          }),
          startTcpListener: async () => {
            calls.push('start-tcp')
            return { port: 39101, token: 'b'.repeat(64) }
          },
          stopTcpListener: () => {
            calls.push('stop-tcp')
          },
        }),
        createRemoteSocketDir: () => '/tmp/claude-ssh-locked',
        prepareRemoteSocketDirectory: async () => {
          calls.push('prepare')
        },
        forwardUnixSocket: async () => {
          calls.push('forward-unix')
          return {
            ok: false,
            stderr: 'remote port forwarding failed for listen path /tmp/claude-ssh-locked/api.sock',
          }
        },
        forwardTcpPort: async () => {
          calls.push('forward-tcp')
          return {
            ok: false,
            stderr: 'remote port forwarding failed for listen port 0',
          }
        },
        removeRemoteSocketDirectory: async (_connection, path) => {
          calls.push(`remove:${path}`)
        },
        spawnProcess: (_command, args) => {
          calls.push('spawn')
          spawnedArgs = args
          return proc as never
        },
        stopControlMaster: async () => {
          calls.push('stop-control')
        },
        registerCleanup: () => () => {},
      },
    )

    assert.equal(session.target, 'locked-devbox')
    assert.deepEqual(calls, [
      'prepare',
      'forward-unix',
      'remove:/tmp/claude-ssh-locked',
      'start-tcp',
      'forward-tcp',
      'stop-tcp',
      'spawn',
    ])
    assert.equal(spawnedArgs?.includes('-R'), false)
    const remoteCmd = spawnedArgs?.at(-1) ?? ''
    assert.match(remoteCmd, /CLAUDE_CODE_SSH_STDIO_PROXY\\?=1/)
    assert.equal(remoteCmd.includes('ANTHROPIC_UNIX_SOCKET='), false)
    assert.equal(remoteCmd.includes('CLAUDE_CODE_SSH_PROXY_URL='), false)
    // Wrapped stdout is a PassThrough distinct from the raw process stdout
    assert.notEqual(session.proc.stdout, proc.stdout)
  })

  it.skipIf(
    process.platform !== 'linux' || !existsSync('/usr/sbin/sshd'),
  )(
    'falls back to authenticated loopback TCP over real sshd when AllowStreamLocalForwarding is no',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-real-tcp-'))
      const prevSshConfig = process.env.CLAUDE_CODE_SSH_CONFIG
      const sshdPort = await new Promise<number>((resolve, reject) => {
        const s = createServer()
        s.once('error', reject)
        s.listen(0, '127.0.0.1', () => {
          const port = (s.address() as AddressInfo).port
          s.close(() => resolve(port))
        })
      })
      const hostKey = join(dir, 'host_ed25519')
      const clientKey = join(dir, 'client_ed25519')
      const authKeys = join(dir, 'authorized_keys')
      const sshdConfig = join(dir, 'sshd_config')
      const clientConfig = join(dir, 'ssh_client_config')
      const fakeRemoteBin = join(dir, 'fake-claude')
      const remoteSocketDir = join(dir, 'rem-sock-dir')
      let sshdProc: ReturnType<typeof Bun.spawn> | undefined
      try {
        assert.equal(
          Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', hostKey]).exitCode,
          0,
        )
        assert.equal(
          Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', clientKey]).exitCode,
          0,
        )
        await writeFile(authKeys, readFileSync(`${clientKey}.pub`, 'utf8'))
        await chmod(authKeys, 0o600)
        await chmod(clientKey, 0o600)

        await writeFile(
          sshdConfig,
          [
            `Port ${sshdPort}`,
            'ListenAddress 127.0.0.1',
            `HostKey ${hostKey}`,
            `AuthorizedKeysFile ${authKeys}`,
            `PidFile ${join(dir, 'sshd.pid')}`,
            'UsePAM no',
            'PasswordAuthentication no',
            'PubkeyAuthentication yes',
            'StrictModes no',
            'AllowTcpForwarding yes',
            'AllowStreamLocalForwarding no',
          ].join('\n') + '\n',
        )
        await writeFile(
          clientConfig,
          [
            'Host devbox-tcp-only',
            '  HostName 127.0.0.1',
            `  Port ${sshdPort}`,
            `  User ${userInfo().username}`,
            `  IdentityFile "${clientKey}"`,
            '  IdentitiesOnly yes',
            '  StrictHostKeyChecking no',
            '  UserKnownHostsFile /dev/null',
          ].join('\n') + '\n',
        )
        await chmod(clientConfig, 0o600)

        // Remote executable checks env and POSTs through the reverse-forwarded loopback TCP proxy.
        await writeFile(
          fakeRemoteBin,
          `#!/bin/sh
set -eu
unauth=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$ANTHROPIC_BASE_URL/v1/messages" -d '{}')
body=$(curl -sS -X POST -H "x-claude-ssh-proxy-token: $CLAUDE_CODE_SSH_PROXY_TOKEN" -H "x-api-key: $ANTHROPIC_API_KEY" "$ANTHROPIC_BASE_URL/v1/messages" -d '{"hello":"devbox"}')
printf 'UNAUTH=%s BODY=%s UNIX=%s\\n' "$unauth" "$body" "\${ANTHROPIC_UNIX_SOCKET:-}"
`,
        )
        await chmod(fakeRemoteBin, 0o755)

        sshdProc = Bun.spawn(['/usr/sbin/sshd', '-D', '-e', '-f', sshdConfig], {
          stdout: 'ignore',
          stderr: 'pipe',
        })

        for (let i = 0; i < 25; i++) {
          const check = Bun.spawnSync([
            'ssh',
            '-F',
            clientConfig,
            '-o',
            'BatchMode=yes',
            'devbox-tcp-only',
            'true',
          ])
          if (check.exitCode === 0) break
          if (i === 24) throw new Error(`sshd failed to start: ${check.stderr.toString()}`)
          await Bun.sleep(100)
        }

        process.env.CLAUDE_CODE_SSH_CONFIG = clientConfig
        const upstreamSeen: Array<{ key: string | null; proxyToken: string | null }> = []
        const session = await createSSHSession(
          { host: 'devbox-tcp-only', cwd: dir, localVersion: '1.2.3' },
          {},
          {
            ensureRemoteBinary: async () => fakeRemoteBin,
            createRemoteSocketDir: () => remoteSocketDir,
            startProxy: () =>
              startSSHAuthProxy({
                socketPath: join(dir, 'local-auth.sock'),
                provider: 'anthropic',
                upstream: 'https://api.anthropic.test',
                getAuth: () => ({
                  kind: 'api-key',
                  headers: { 'x-api-key': 'real-host-api-key' },
                }),
                fetch: async (_input, init) => {
                  const h = new Headers(init?.headers)
                  upstreamSeen.push({
                    key: h.get('x-api-key'),
                    proxyToken: h.get('x-claude-ssh-proxy-token'),
                  })
                  return new Response('{"reply":"via-tcp-fallback"}', { status: 200 })
                },
              }),
          },
        )

        let stdout = ''
        session.proc.stdout?.on('data', chunk => {
          stdout += String(chunk)
        })
        const exitCode = await new Promise<number | null>(resolve => {
          session.proc.once('close', code => resolve(code))
        })

        assert.equal(exitCode, 0, session.getStderrTail())
        assert.match(stdout, /UNAUTH=403 BODY=\{"reply":"via-tcp-fallback"\} UNIX=$/m)
        assert.deepEqual(upstreamSeen, [
          { key: 'real-host-api-key', proxyToken: null },
        ])
        assert.equal(existsSync(remoteSocketDir), false)
      } finally {
        if (prevSshConfig === undefined) delete process.env.CLAUDE_CODE_SSH_CONFIG
        else process.env.CLAUDE_CODE_SSH_CONFIG = prevSshConfig
        sshdProc?.kill()
        await sshdProc?.exited.catch(() => {})
        await rm(dir, { recursive: true, force: true })
      }
    },
    20_000,
  )

  it.skipIf(
    process.platform !== 'linux' || !existsSync('/usr/sbin/sshd'),
  )(
    'falls back to stdio auth proxy tunnel over real sshd when both AllowStreamLocalForwarding and AllowTcpForwarding are no',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-real-stdio-'))
      const prevSshConfig = process.env.CLAUDE_CODE_SSH_CONFIG
      const sshdPort = await new Promise<number>((resolve, reject) => {
        const s = createServer()
        s.once('error', reject)
        s.listen(0, '127.0.0.1', () => {
          const port = (s.address() as AddressInfo).port
          s.close(() => resolve(port))
        })
      })
      const hostKey = join(dir, 'host_ed25519')
      const clientKey = join(dir, 'client_ed25519')
      const authKeys = join(dir, 'authorized_keys')
      const sshdConfig = join(dir, 'sshd_config')
      const clientConfig = join(dir, 'ssh_client_config')
      const fakeRemoteBin = join(dir, 'fake-claude-stdio')
      const remoteSocketDir = join(dir, 'rem-sock-dir')
      let sshdProc: ReturnType<typeof Bun.spawn> | undefined
      try {
        assert.equal(
          Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', hostKey]).exitCode,
          0,
        )
        assert.equal(
          Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', clientKey]).exitCode,
          0,
        )
        await writeFile(authKeys, readFileSync(`${clientKey}.pub`, 'utf8'))
        await chmod(authKeys, 0o600)
        await chmod(clientKey, 0o600)

        await writeFile(
          sshdConfig,
          [
            `Port ${sshdPort}`,
            'ListenAddress 127.0.0.1',
            `HostKey ${hostKey}`,
            `AuthorizedKeysFile ${authKeys}`,
            `PidFile ${join(dir, 'sshd.pid')}`,
            'UsePAM no',
            'PasswordAuthentication no',
            'PubkeyAuthentication yes',
            'StrictModes no',
            'AllowTcpForwarding no',
            'AllowStreamLocalForwarding no',
          ].join('\n') + '\n',
        )
        await writeFile(
          clientConfig,
          [
            'Host devbox-no-fwd',
            '  HostName 127.0.0.1',
            `  Port ${sshdPort}`,
            `  User ${userInfo().username}`,
            `  IdentityFile "${clientKey}"`,
            '  IdentitiesOnly yes',
            '  StrictHostKeyChecking no',
            '  UserKnownHostsFile /dev/null',
          ].join('\n') + '\n',
        )
        await chmod(clientConfig, 0o600)

        // Remote executable speaks the stdio proxy frame protocol directly over stdout/stdin.
        await writeFile(
          fakeRemoteBin,
          `#!/usr/bin/env python3
import base64, json, os, sys
assert os.environ.get("CLAUDE_CODE_SSH_STDIO_PROXY") == "1"
assert not os.environ.get("ANTHROPIC_UNIX_SOCKET")
req = {
  "type": "ssh_proxy_request",
  "id": "r1",
  "method": "POST",
  "path": "/v1/messages",
  "headers": {"content-type": "application/json", "x-api-key": os.environ.get("ANTHROPIC_API_KEY", "")},
  "body_base64": base64.b64encode(b'{"ping":1}').decode(),
}
sys.stdout.write(json.dumps(req) + "\\n")
sys.stdout.flush()
status = None
chunks = []
for line in sys.stdin:
  msg = json.loads(line)
  if msg.get("type") == "ssh_proxy_response_head":
    status = msg["status"]
  elif msg.get("type") == "ssh_proxy_response_chunk":
    chunks.append(base64.b64decode(msg["chunk_base64"]).decode())
  elif msg.get("type") == "ssh_proxy_response_end":
    break
sys.stdout.write(json.dumps({"type": "result", "status": status, "body": "".join(chunks)}) + "\\n")
sys.stdout.flush()
`,
        )
        await chmod(fakeRemoteBin, 0o755)

        sshdProc = Bun.spawn(['/usr/sbin/sshd', '-D', '-e', '-f', sshdConfig], {
          stdout: 'ignore',
          stderr: 'pipe',
        })

        for (let i = 0; i < 25; i++) {
          const check = Bun.spawnSync([
            'ssh',
            '-F',
            clientConfig,
            '-o',
            'BatchMode=yes',
            'devbox-no-fwd',
            'true',
          ])
          if (check.exitCode === 0) break
          if (i === 24) throw new Error(`sshd failed to start: ${check.stderr.toString()}`)
          await Bun.sleep(100)
        }

        process.env.CLAUDE_CODE_SSH_CONFIG = clientConfig
        const upstreamSeen: Array<{ key: string | null; body: string }> = []
        const session = await createSSHSession(
          { host: 'devbox-no-fwd', cwd: dir, localVersion: '1.2.3' },
          {},
          {
            ensureRemoteBinary: async () => fakeRemoteBin,
            createRemoteSocketDir: () => remoteSocketDir,
            startProxy: () =>
              startSSHAuthProxy({
                socketPath: join(dir, 'local-auth.sock'),
                provider: 'anthropic',
                upstream: 'https://api.anthropic.test',
                getAuth: () => ({
                  kind: 'api-key',
                  headers: { 'x-api-key': 'real-stdio-host-key' },
                }),
                fetch: async (_input, init) => {
                  upstreamSeen.push({
                    key: new Headers(init?.headers).get('x-api-key'),
                    body: new TextDecoder().decode(init?.body as ArrayBuffer),
                  })
                  return new Response('{"reply":"via-stdio-tunnel"}', { status: 200 })
                },
              }),
          },
        )

        let stdout = ''
        session.proc.stdout?.on('data', chunk => {
          stdout += String(chunk)
        })
        const exitCode = await new Promise<number | null>(resolve => {
          session.proc.once('close', code => resolve(code))
        })

        assert.equal(exitCode, 0, session.getStderrTail())
        const resultLine = JSON.parse(stdout.trim()) as {
          type: string
          status: number
          body: string
        }
        assert.deepEqual(resultLine, {
          type: 'result',
          status: 200,
          body: '{"reply":"via-stdio-tunnel"}',
        })
        assert.deepEqual(upstreamSeen, [
          { key: 'real-stdio-host-key', body: '{"ping":1}' },
        ])
        assert.equal(existsSync(remoteSocketDir), false)
      } finally {
        if (prevSshConfig === undefined) delete process.env.CLAUDE_CODE_SSH_CONFIG
        else process.env.CLAUDE_CODE_SSH_CONFIG = prevSshConfig
        sshdProc?.kill()
        await sshdProc?.exited.catch(() => {})
        await rm(dir, { recursive: true, force: true })
      }
    },
    20_000,
  )
})

describe('fork remote binary', () => {
  it('allows slow SSH authentication to complete before timing out commands', () => {
    const source = readFileSync(
      new URL('./createSSHSession.ts', import.meta.url),
      'utf8',
    )

    assert.match(source, /const SSH_COMMAND_TIMEOUT_MS = 2 \* 60_000/)
    assert.match(source, /timeout = SSH_COMMAND_TIMEOUT_MS/)
    assert.match(source, /'ConnectTimeout=30'/)
    assert.match(source, /'ConnectionAttempts=3'/)
  })

  it('uses a target-aware cache and verifies the fork asset checksum', () => {
    const source = readFileSync(
      new URL('./createSSHSession.ts', import.meta.url),
      'utf8',
    )

    assert.match(source, /linux-x64-baseline/)
    assert.match(source, /github\.com\/Esonhugh\/claude-code\/releases/)
    assert.match(source, /SHA256SUMS\.txt/)
    assert.match(
      source,
      /\.cache\/claude-ssh\/\$\{version\}\/\$\{target\}\/claude/,
    )
  })

  it('does not install an incomplete upload and retries transient deployment failures', () => {
    const source = readFileSync(
      new URL('./createSSHSession.ts', import.meta.url),
      'utf8',
    )

    assert.match(source, /const SSH_DEPLOY_ATTEMPTS = 3/)
    assert.match(source, /ControlMaster=auto/)
    assert.match(source, /ControlPersist=10m/)
    assert.match(source, /const SSH_DEPLOY_CHUNK_SIZE = 16 \* 1024 \* 1024/)
    assert.match(
      source,
      /\[\.\.\.baseSSHArgs\(connection\), '--', connection\.host, command\]/,
    )
    assert.match(source, /const chunkChecksum = createHash\('sha256'\)/)
    assert.match(source, /proc\.stdin!\.end\(buffer\)/)
    assert.match(source, /sha256sum "\$chunk"/)
    assert.match(source, /cat "\$chunk" >>/)
    assert.match(source, /sha256sum \$\{quote\(\[temporary\]\)\}/)
    assert.match(source, /test "\$actual" = "\$expected"/)
    assert.match(
      source,
      /for \(let attempt = 1; attempt <= SSH_DEPLOY_ATTEMPTS; attempt\+\+\)/,
    )
  })

  it('logs deployment and login lifecycle without credentials', () => {
    const source = readFileSync(
      new URL('./createSSHSession.ts', import.meta.url),
      'utf8',
    )

    assert.match(source, /\[SSH\] probe start/)
    assert.match(source, /\[SSH\] deploy chunk start/)
    assert.match(source, /\[SSH\] remote child spawn start/)
    assert.match(source, /sshRemote=true bypass=/)
    assert.match(source, /\[SSH\] session ready/)
    assert.match(source, /\[SSH\] control master stop/)
  })

  it('forwards --resume and validated extraEnv variables in buildRemoteLaunchCommand (#1780)', () => {
    const cmd = buildRemoteLaunchCommand({
      remoteBinaryPath: '/home/ubuntu/.claude/remote/bin/claude-2.1.0-linux-x64',
      remoteSocketPath: '/tmp/cc-ssh.sock',
      sshRemoteToken: 'tok-abc',
      cwd: '/home/ubuntu/app',
      extraCliArgs: ['--resume', '11111111-1111-4111-8111-111111111111'],
      extraEnv: {
        CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
        CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1',
        ANTHROPIC_API_KEY: 'must-not-override-proxy',
        'bad-key': 'ignored',
      },
      oauth: true,
    })
    assert.match(cmd, /--resume 11111111-1111-4111-8111-111111111111/)
    assert.match(cmd, /CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS\\?=1/)
    assert.match(cmd, /CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING\\?=1/)
    assert.doesNotMatch(cmd, /must-not-override-proxy/)
    assert.doesNotMatch(cmd, /bad-key/)
  })
})
