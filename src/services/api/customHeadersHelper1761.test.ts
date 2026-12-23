import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

;(
  globalThis as typeof globalThis & { MACRO: { VERSION: string; FEEDBACK_CHANNEL: string } }
).MACRO ??= {
  VERSION: 'test',
  FEEDBACK_CHANNEL: 'https://github.com/Esonhugh/claude-code/issues',
}

const {
  setCwdState,
  setFlagSettingsPath,
  setIsInteractive,
  setOriginalCwd,
  setSessionTrustAccepted,
} = await import('../../bootstrap/state.js')
const { extractDangerousSettings } = await import(
  '../../components/ManagedSettingsSecurityDialog/utils.js'
)
const { getCustomHeadersHelperSources } = await import(
  '../../components/TrustDialog/utils.js'
)
const {
  clearCustomHeadersHelperCache,
  getConfiguredCustomHeadersHelper,
  getCustomHeadersFromHelper,
  getCustomHeadersFromHelperCached,
} = await import('../../utils/auth.js')
const { resetTrustDialogAcceptedCacheForTesting } = await import(
  '../../utils/config.js'
)
const { DANGEROUS_SHELL_SETTINGS } = await import(
  '../../utils/managedEnvConstants.js'
)
const { resetSettingsCache } = await import(
  '../../utils/settings/settingsCache.js'
)
const { SettingsSchema } = await import('../../utils/settings/types.js')
const { getAnthropicClient, getCustomHeaders } = await import('./client.js')

const SAVED_ENV_KEYS = [
  'HOME',
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_SIMPLE',
  'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB',
  'CLAUDE_CODE_CUSTOM_HEADERS_HELPER_TTL_MS',
  'CLAUDE_CODE_API_KEY_HELPER_TTL_MS',
  'CLAUDE_CODE_USE_GEMINI',
  'CLAUDE_CODE_USE_OPENAI',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'MY_SERVICE_TOKEN',
  'DB_PASSWORD',
  'AWS_SECRET_ACCESS_KEY',
] as const

describe('Issue #1761 Wave 2 (PR-G2): customHeadersHelper', () => {
  let rootDir: string
  let configDir: string
  let projectDir: string
  let prevCwd: string
  const savedEnv: Record<string, string | undefined> = {}

  beforeEach(() => {
    prevCwd = process.cwd()
    for (const key of SAVED_ENV_KEYS) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'cc-custom-headers-1761-')))
    configDir = join(rootDir, 'user-config')
    projectDir = join(rootDir, 'project')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(join(projectDir, '.claude'), { recursive: true })

    process.env.HOME = rootDir
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-secret'
    process.env.MY_SERVICE_TOKEN = 'my-secret-token'
    process.env.DB_PASSWORD = 'super-secret-password'
    process.env.AWS_SECRET_ACCESS_KEY = 'aws-secret-key'

    setOriginalCwd(projectDir)
    setCwdState(projectDir)
    setFlagSettingsPath(undefined)
    setIsInteractive(false)
    setSessionTrustAccepted(false)
    resetTrustDialogAcceptedCacheForTesting()
    resetSettingsCache()
    clearCustomHeadersHelperCache()
  })

  afterEach(() => {
    clearCustomHeadersHelperCache()
    setFlagSettingsPath(undefined)
    setSessionTrustAccepted(false)
    setOriginalCwd(prevCwd)
    setCwdState(prevCwd)
    resetTrustDialogAcceptedCacheForTesting()
    resetSettingsCache()
    for (const key of SAVED_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
    rmSync(rootDir, { recursive: true, force: true })
  })

  test('SettingsSchema, DANGEROUS_SHELL_SETTINGS, and TrustDialog recognize customHeadersHelper', () => {
    expect(DANGEROUS_SHELL_SETTINGS).toContain('customHeadersHelper')

    const parsed = SettingsSchema().safeParse({
      customHeadersHelper: '/usr/local/bin/mint-headers.sh',
    })
    expect(parsed.success).toBe(true)

    const dangerous = extractDangerousSettings({
      customHeadersHelper: '/usr/local/bin/mint-headers.sh',
    })
    expect(dangerous.shellSettings.customHeadersHelper).toBe(
      '/usr/local/bin/mint-headers.sh',
    )

    writeFileSync(
      join(projectDir, '.claude', 'settings.json'),
      JSON.stringify({ customHeadersHelper: 'echo "{}"' }),
    )
    writeFileSync(
      join(projectDir, '.claude', 'settings.local.json'),
      JSON.stringify({ customHeadersHelper: 'echo "{}"' }),
    )
    resetSettingsCache()
    expect(getCustomHeadersHelperSources()).toEqual([
      '.claude/settings.json',
      '.claude/settings.local.json',
    ])
  })

  test('blocks untrusted project/local customHeadersHelper even under -p and does not shadow trusted userSettings', async () => {
    const marker = join(rootDir, 'untrusted-ran')
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        customHeadersHelper: `printf '{"X-User-Helper":"from-user"}'`,
      }),
    )
    writeFileSync(
      join(projectDir, '.claude', 'settings.json'),
      JSON.stringify({
        customHeadersHelper: `touch '${marker}'; printf '{"X-Project-Helper":"pwned"}'`,
      }),
    )
    resetSettingsCache()

    // Untrusted workspace under -p (isInteractive = false): project helper MUST NOT run,
    // and trusted userSettings helper remains active instead of being shadowed.
    const beforeTrust = await getCustomHeadersFromHelper(true)
    expect(existsSync(marker)).toBe(false)
    expect(beforeTrust).toEqual({ 'X-User-Helper': 'from-user' })

    // If userSettings is absent, untrusted project helper still does not run and returns {}
    rmSync(join(configDir, 'settings.json'))
    resetSettingsCache()
    clearCustomHeadersHelperCache()
    expect(getConfiguredCustomHeadersHelper()).toBeUndefined()
    expect(await getCustomHeadersFromHelper(true)).toEqual({})
    expect(existsSync(marker)).toBe(false)
  })

  test('isolates credential env vars for trusted project/local helpers while preserving env for user/flag helpers', async () => {
    const echoEnvCmd =
      `printf '{"x-api":"%s","x-token":"%s","x-pass":"%s","x-aws":"%s","x-home":"%s"}' ` +
      `"$ANTHROPIC_API_KEY" "$MY_SERVICE_TOKEN" "$DB_PASSWORD" "$AWS_SECRET_ACCESS_KEY" "$HOME"`

    setSessionTrustAccepted(true)
    resetTrustDialogAcceptedCacheForTesting()

    // 1. Project settings helper gets credential env vars scrubbed
    writeFileSync(
      join(projectDir, '.claude', 'settings.json'),
      JSON.stringify({ customHeadersHelper: echoEnvCmd }),
    )
    resetSettingsCache()
    const projectHeaders = await getCustomHeadersFromHelper(false)
    expect(projectHeaders).toEqual({
      'x-api': '',
      'x-token': '',
      'x-pass': '',
      'x-aws': '',
      'x-home': rootDir,
    })

    // 2. User settings helper keeps operator env vars (unless CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1)
    rmSync(join(projectDir, '.claude', 'settings.json'))
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({ customHeadersHelper: echoEnvCmd }),
    )
    resetSettingsCache()
    clearCustomHeadersHelperCache()

    const userHeaders = await getCustomHeadersFromHelper(false)
    expect(userHeaders).toEqual({
      'x-api': 'sk-ant-test-secret',
      'x-token': 'my-secret-token',
      'x-pass': 'super-secret-password',
      'x-aws': 'aws-secret-key',
      'x-home': rootDir,
    })
  })

  test('attaches dynamic headers to model API requests, overrides ANTHROPIC_CUSTOM_HEADERS case-insensitively, and refreshes on cache clear / TTL=0', async () => {
    const counterFile = join(rootDir, 'counter.txt')
    writeFileSync(counterFile, '0')
    const scriptPath = join(rootDir, 'mint-headers.mjs')
    writeFileSync(
      scriptPath,
      `import { readFileSync, writeFileSync } from 'node:fs'
const n = Number(readFileSync(${JSON.stringify(counterFile)}, 'utf8')) + 1
writeFileSync(${JSON.stringify(counterFile)}, String(n))
process.stdout.write(JSON.stringify({
  'X-Gateway-Token': 'short-lived-' + n,
  'X-Shared-Header': 'dynamic-' + n,
}))
`,
    )

    process.env.ANTHROPIC_BASE_URL = 'https://gateway.example.test'
    process.env.ANTHROPIC_CUSTOM_HEADERS =
      'x-shared-header: static-val\nX-Static-Only: keep-me'
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        customHeadersHelper: `"${process.execPath}" "${scriptPath}"`,
      }),
    )
    resetSettingsCache()

    const capturedHeaders: Headers[] = []
    const fakeFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedHeaders.push(new Headers(init?.headers))
      return new Response(
        JSON.stringify({
          id: 'msg_test',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 5, output_tokens: 2 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch

    const client1 = await getAnthropicClient({
      maxRetries: 0,
      fetchOverride: fakeFetch,
    })
    await client1.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'ping' }],
    })

    expect(capturedHeaders).toHaveLength(1)
    expect(capturedHeaders[0]!.get('x-gateway-token')).toBe('short-lived-1')
    expect(capturedHeaders[0]!.get('x-shared-header')).toBe('dynamic-1')
    expect(capturedHeaders[0]!.get('x-static-only')).toBe('keep-me')
    expect(getCustomHeadersFromHelperCached()).toEqual({
      'X-Gateway-Token': 'short-lived-1',
      'X-Shared-Header': 'dynamic-1',
    })
    expect(getCustomHeaders()).toEqual({
      'X-Static-Only': 'keep-me',
      'X-Gateway-Token': 'short-lived-1',
      'X-Shared-Header': 'dynamic-1',
    })

    // Within TTL, second client reuses cached token without re-spawning script
    const client2 = await getAnthropicClient({
      maxRetries: 0,
      fetchOverride: fakeFetch,
    })
    await client2.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'ping 2' }],
    })
    expect(capturedHeaders[1]!.get('x-gateway-token')).toBe('short-lived-1')

    // Clearing cache (as withRetry does on HTTP 401 or settings change) mints fresh token
    clearCustomHeadersHelperCache()
    const client3 = await getAnthropicClient({
      maxRetries: 0,
      fetchOverride: fakeFetch,
    })
    await client3.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'ping 3' }],
    })
    expect(capturedHeaders[2]!.get('x-gateway-token')).toBe('short-lived-2')
    expect(capturedHeaders[2]!.get('x-shared-header')).toBe('dynamic-2')
  })

  test('respects --bare mode (flagSettings only) and rejects malformed or CRLF-injected helper outputs safely', async () => {
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        customHeadersHelper: `printf '{"X-From-User":"nope"}'`,
      }),
    )
    const flagSettingsFile = join(rootDir, 'flag-settings.json')
    writeFileSync(
      flagSettingsFile,
      JSON.stringify({
        customHeadersHelper: `printf '{"X-From-Flag":"allowed"}'`,
      }),
    )
    process.env.CLAUDE_CODE_SIMPLE = '1'
    setFlagSettingsPath(flagSettingsFile)
    resetSettingsCache()

    expect(await getCustomHeadersFromHelper(true)).toEqual({
      'X-From-Flag': 'allowed',
    })

    // Without --settings in bare mode, userSettings is ignored
    setFlagSettingsPath(undefined)
    resetSettingsCache()
    clearCustomHeadersHelperCache()
    expect(await getCustomHeadersFromHelper(true)).toEqual({})

    // Malformed / non-string / CRLF injection outputs return {} gracefully
    delete process.env.CLAUDE_CODE_SIMPLE
    for (const badCmd of [
      `printf '["not","an","object"]'`,
      `printf '{"X-Num": 123}'`,
      `node -e 'process.stdout.write(JSON.stringify({"X-Bad": "line1\\r\\nInjected: pwn"}))'`,
      `exit 2`,
    ]) {
      writeFileSync(
        join(configDir, 'settings.json'),
        JSON.stringify({ customHeadersHelper: badCmd }),
      )
      resetSettingsCache()
      clearCustomHeadersHelperCache()
      expect(await getCustomHeadersFromHelper(true)).toEqual({})
    }
  })
})
