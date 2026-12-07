import { describe, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const childEnv = 'CLAUDE_CODE_AUTH_STATUS_TEST_CHILD'
const modeEnv = 'CLAUDE_CODE_AUTH_STATUS_TEST_MODE'

if (process.env[childEnv] === '1') {
  const mode = process.env[modeEnv] ?? 'anthropic-conflict'
  test(`auth status (${mode})`, async () => {
    const { enableConfigs } = await import('../../utils/config.js')
    enableConfigs()
    const { authStatus } = await import('./auth.js')
    let out = ''
    let exitCode: number | undefined
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      out += chunk
      return true
    }) as typeof process.stdout.write)
    const exit = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exitCode = code
      return undefined as never
    }) as typeof process.exit)
    try {
      await authStatus({})
    } finally {
      write.mockRestore()
      exit.mockRestore()
    }
    const status = JSON.parse(out)
    if (mode === 'openai-empty') {
      expect(exitCode).toBe(1)
      expect(status).toMatchObject({ loggedIn: false, authMethod: 'none', apiProvider: 'openai' })
    } else if (mode === 'openai-key') {
      expect(exitCode).toBe(0)
      expect(status).toMatchObject({
        loggedIn: true,
        authMethod: 'api_key',
        apiProvider: 'openai',
        apiKeySource: '~/.codex/auth.json',
      })
    } else if (mode === 'gemini-empty') {
      expect(exitCode).toBe(1)
      expect(status).toMatchObject({ loggedIn: false, authMethod: 'none', apiProvider: 'gemini' })
    } else if (mode === 'gemini-key') {
      expect(exitCode).toBe(0)
      expect(status).toMatchObject({
        loggedIn: true,
        authMethod: 'api_key',
        apiProvider: 'gemini',
        apiKeySource: '~/.gemini/auth.json',
      })
    } else {
      expect(exitCode).toBe(0)
      expect(status).toMatchObject({
        loggedIn: true,
        authMethod: 'api_key',
        apiKeySource: 'ANTHROPIC_API_KEY',
        configDirectory: process.env.CLAUDE_CONFIG_DIR,
        projectsDirectory: join(process.env.CLAUDE_CONFIG_DIR!, 'projects'),
      })
      expect(typeof status.analyticsDisabled).toBe('boolean')
    }
  })
} else {
  // Fresh process: auth sources and settings are cached per process.
  describe('claude auth status', () => {
    async function runChild(mode: string, extraEnv: Record<string, string>, seed?: (root: string) => Promise<void>) {
      const root = await realpath(await mkdtemp(join(tmpdir(), `auth-status-${mode}-`)))
      try {
        await seed?.(root)
        const child = Bun.spawn([process.execPath, 'test', '--no-env-file', import.meta.path], {
          cwd: root,
          env: {
            PATH: process.env.PATH,
            HOME: root,
            CLAUDE_CONFIG_DIR: join(root, 'config'),
            [childEnv]: '1',
            [modeEnv]: mode,
            ...extraEnv,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        })
        const [code, out, err] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        if (code !== 0) throw new Error(`child (${mode}) failed (${code})\n${out}\n${err}`)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }

    test('passes the isolated suite for Anthropic, OpenAI, and Gemini', async () => {
      await runChild('anthropic-conflict', {
        ANTHROPIC_API_KEY: 'sk-ant-status-placeholder',
        CLAUDE_CODE_OAUTH_TOKEN: 'oauth-status-placeholder',
      })
      await runChild('openai-empty', { CLAUDE_CODE_USE_OPENAI: '1' })
      await runChild(
        'openai-key',
        { CLAUDE_CODE_USE_OPENAI: '1' },
        async root => {
          await mkdir(join(root, '.codex'), { recursive: true })
          await writeFile(join(root, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-proj-status-key' }))
        },
      )
      await runChild('gemini-empty', { CLAUDE_CODE_USE_GEMINI: '1' })
      await runChild(
        'gemini-key',
        { CLAUDE_CODE_USE_GEMINI: '1' },
        async root => {
          await mkdir(join(root, '.gemini'), { recursive: true })
          await writeFile(join(root, '.gemini', 'auth.json'), JSON.stringify({ GEMINI_API_KEY: 'AIza-status-key' }))
        },
      )
    }, 60_000)
  })
}
