import { describe, expect, mock, spyOn, test } from 'bun:test'
import figures from 'figures'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const childEnv = 'CLAUDE_CODE_MCP_GET_TEST_CHILD'
const stdio = (arg: string) => ({ command: 'echo', args: [arg] })

if (process.env[childEnv] === '1') {
  await runChild()
} else {
  // Fresh process: settings and config are cached per process.
  describe('claude mcp get admission', () => {
    test('passes the isolated suite', async () => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'mcp-get-')))
      try {
        const project = join(root, 'project')
        const config = join(root, 'config')
        await mkdir(join(project, '.claude'), { recursive: true })
        await mkdir(config, { recursive: true })
        await writeFile(
          join(project, '.mcp.json'),
          JSON.stringify({
            mcpServers: {
              pending: stdio('pending'),
              dup: stdio('project-dup'),
              rejected: stdio('rejected'),
              disabled: stdio('disabled'),
              denied: stdio('denied'),
              typeless: stdio('typeless'),
              timed: { ...stdio('timed'), timeout: 500 },
            },
          }),
        )
        await writeFile(
          join(project, '.claude', 'settings.local.json'),
          JSON.stringify({
            enabledMcpjsonServers: ['disabled', 'denied', 'typeless', 'timed'],
            disabledMcpjsonServers: ['rejected'],
          }),
        )
        await writeFile(
          join(config, 'settings.json'),
          JSON.stringify({ deniedMcpServers: [{ serverName: 'denied' }] }),
        )
        const child = Bun.spawn(
          [
            process.execPath,
            'test',
            '--no-env-file',
            '--timeout',
            '30000',
            import.meta.path,
          ],
          {
            cwd: project,
            env: {
              PATH: process.env.PATH,
              HOME: join(root, 'home'),
              CLAUDE_CONFIG_DIR: config,
              TMPDIR: root,
              DISABLE_TELEMETRY: '1',
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
              [childEnv]: '1',
            },
            stdout: 'pipe',
            stderr: 'pipe',
          },
        )
        const [code, out, err] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        if (code !== 0) throw new Error(`child failed (${code})\n${out}\n${err}`)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }, 60_000)
  })
}

async function runChild(): Promise<void> {
  const connected: string[] = []
  const client = await import('../../services/mcp/client.js')
  mock.module('../../services/mcp/client.js', () => ({
    ...client,
    connectToServer: async (name: string) => {
      connected.push(name)
      return name === 'typeless'
        ? { type: 'failed', name, error: 'Connection closed' }
        : { type: 'failed', name }
    },
  }))
  const shutdown = await import('../../utils/gracefulShutdown.js')
  mock.module('../../utils/gracefulShutdown.js', () => ({
    ...shutdown,
    gracefulShutdown: async () => {},
  }))

  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(process.cwd())
  state.setProjectRoot(process.cwd())
  state.setCwdState(process.cwd())
  // `claude mcp get | cat` is non-interactive but not a -p session: no auto-approve.
  state.setIsInteractive(false)
  // The folder is trusted; before that settings.local.json approves nothing.
  state.setSessionTrustAccepted(true)
  const { enableConfigs, saveCurrentProjectConfig, saveGlobalConfig } =
    await import('../../utils/config.js')
  enableConfigs()
  saveGlobalConfig(current => ({
    ...current,
    mcpServers: {
      dup: { type: 'stdio', ...stdio('user-dup') },
      bare: { type: 'stdio', command: 'echo', args: [] },
    },
  }))
  saveCurrentProjectConfig(current => ({
    ...current,
    disabledMcpServers: ['disabled'],
  }))
  const { mcpGetHandler } = await import('./mcp.js')

  async function get(name: string) {
    const lines: string[] = []
    const errors: string[] = []
    const exitCodes: number[] = []
    const log = spyOn(console, 'log').mockImplementation((...args) => {
      lines.push(args.join(' '))
    })
    const error = spyOn(console, 'error').mockImplementation((...args) => {
      errors.push(args.join(' '))
    })
    const exit = spyOn(process, 'exit').mockImplementation(((code: number) => {
      exitCodes.push(code)
    }) as typeof process.exit)
    try {
      await mcpGetHandler(name)
    } finally {
      log.mockRestore()
      error.mockRestore()
      exit.mockRestore()
    }
    return { output: lines.join('\n'), errors: errors.join('\n'), exitCodes }
  }

  test('pending and rejected .mcp.json servers are shown, not connected', async () => {
    const pending = await get('pending')
    expect(pending.output).toContain('Status: ⏸ Pending approval')
    const rejected = await get('rejected')
    expect(rejected.output).toContain(`Status: ${figures.cross} Rejected`)
    expect(connected).toEqual([])
  })

  // Official 2.1.329.
  test('a pending .mcp.json server does not hide the user server of that name', async () => {
    const dup = await get('dup')
    expect(dup.output).toContain('Scope: User config')
    expect(dup.output).toContain('Args: user-dup')
    expect(dup.output).not.toContain('Pending approval')
    expect(connected.splice(0)).toEqual(['dup'])
  })

  test('an empty argument list leaves no trailing space, like 2.1.329', async () => {
    const bare = await get('bare')
    expect(bare.output.split('\n')).toContain('  Args:')
    connected.length = 0
  })

  test('servers disabled for the project are not connected', async () => {
    const disabled = await get('disabled')
    expect(disabled.output).toContain('Status: ⊘ Disabled for this project')
    expect(connected).toEqual([])
  })

  test('policy-denied servers are not found', async () => {
    const denied = await get('denied')
    expect(denied.exitCodes).toEqual([1])
    expect(denied.errors).toContain('No MCP server named "denied". Configured servers: ')
    expect(denied.errors).not.toContain('denied,')
    expect(connected).toEqual([])
  })

  test('stdio servers without a type show command details', async () => {
    const typeless = await get('typeless')
    expect(connected).toEqual(['typeless'])
    expect(typeless.output).toContain('Type: stdio')
    expect(typeless.output).toContain('Command: echo')
    expect(typeless.output).toContain('Args: typeless')
  })

  test('a failed connection shows its reason and an unquoted remove command like 2.1.311', async () => {
    const typeless = await get('typeless')
    expect(typeless.output).toContain(
      `Status: ${figures.cross} Failed to connect\n  Issue: Connection closed`,
    )
    expect(typeless.output).toContain(
      'To remove this server, run: claude mcp remove typeless -s project',
    )
  })

  test('a per-server timeout is shown, flagged when below the minimum', async () => {
    const timed = await get('timed')
    expect(timed.output).toContain(
      'Timeout: 500ms (ignored: below 1000ms minimum)',
    )
    const typeless = await get('typeless')
    expect(typeless.output).not.toContain('Timeout:')
  })

  test('reset-project-choices clears approvals stored in settings.local.json', async () => {
    const { mcpResetChoicesHandler } = await import('./mcp.js')
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const exit = spyOn(process, 'exit').mockImplementation((() => {}) as typeof process.exit)
    try {
      await mcpResetChoicesHandler()
    } finally {
      log.mockRestore()
      exit.mockRestore()
    }
    const local = JSON.parse(
      await readFile(join(process.cwd(), '.claude', 'settings.local.json'), 'utf8'),
    )
    expect(local.enabledMcpjsonServers).toBeUndefined()
    expect(local.disabledMcpjsonServers).toBeUndefined()
  })

  test('masks sensitive headers, credential values, and secret env vars as [REDACTED] while preserving non-secrets and unexpanded ${VAR}', async () => {
    saveGlobalConfig(current => ({
      ...current,
      mcpServers: {
        ...current.mcpServers,
        httpSecrets: {
          type: 'http',
          url: 'https://mcp.example.com/v1',
          headers: {
            Authorization: 'Bearer super-secret-jwt-value',
            'X-Api-Key': 'raw-key-123',
            'X-Trace-Token': '${UNEXPANDED_TRACE_TOKEN}',
            'X-Bearer-Placeholder': 'Bearer ${UNEXPANDED_BEARER}',
            'X-Custom-Embedded': 'sk-ant-api03-1234567890abcdef1234567890',
            Accept: 'application/json',
          },
        },
        stdioSecrets: {
          type: 'stdio',
          command: 'node',
          args: ['server.js'],
          env: {
            GITHUB_TOKEN: 'ghp_123456789012345678901234567890123456',
            DATABASE_PASSWORD: 'hunter2password',
            UNSET_SECRET: '${MY_RUNTIME_SECRET}',
            PLAIN_WITH_CRED: 'AKIA1234567890ABCDEF',
            NODE_ENV: 'production',
          },
        },
      },
    }))

    const httpRes = await get('httpSecrets')
    expect(httpRes.output).toContain('Authorization: [REDACTED]')
    expect(httpRes.output).toContain('X-Api-Key: [REDACTED]')
    expect(httpRes.output).toContain('X-Custom-Embedded: [REDACTED]')
    expect(httpRes.output).toContain(
      'X-Trace-Token: ${UNEXPANDED_TRACE_TOKEN}',
    )
    expect(httpRes.output).toContain(
      'X-Bearer-Placeholder: Bearer ${UNEXPANDED_BEARER}',
    )
    expect(httpRes.output).toContain('Accept: application/json')
    expect(httpRes.output).not.toContain('super-secret-jwt-value')
    expect(httpRes.output).not.toContain('raw-key-123')
    expect(httpRes.output).not.toContain('sk-ant-api03-')

    const stdioRes = await get('stdioSecrets')
    expect(stdioRes.output).toContain('GITHUB_TOKEN=[REDACTED]')
    expect(stdioRes.output).toContain('DATABASE_PASSWORD=[REDACTED]')
    expect(stdioRes.output).toContain('PLAIN_WITH_CRED=[REDACTED]')
    expect(stdioRes.output).toContain('UNSET_SECRET=${MY_RUNTIME_SECRET}')
    expect(stdioRes.output).toContain('NODE_ENV=production')
    expect(stdioRes.output).not.toContain('hunter2password')
    expect(stdioRes.output).not.toContain('AKIA1234567890ABCDEF')

    const { redactMcpEnvValue, redactMcpHeaderValue } = await import(
      '../../services/mcp/redact.js'
    )
    // Plugin stdio/ws servers mask all resolved env and ws header values
    expect(redactMcpEnvValue('NODE_ENV', 'production', true)).toBe('[REDACTED]')
    expect(redactMcpHeaderValue('X-Custom', 'hello', true)).toBe('[REDACTED]')
    expect(redactMcpEnvValue('TOKEN', '${USER_TOKEN}', true)).toBe(
      '${USER_TOKEN}',
    )
  })
}
