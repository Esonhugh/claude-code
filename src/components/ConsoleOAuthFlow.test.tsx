import { expect, spyOn, test } from 'bun:test'
import React from 'react'
import { PassThrough } from 'node:stream'
import stripAnsi from 'strip-ansi'
import * as osc from '../ink/termio/osc.js'
import { render } from '../ink.js'
import { KeybindingSetup } from '../keybindings/KeybindingProviderSetup.js'
import { OAuthService } from '../services/oauth/index.js'
import { AppStateProvider } from '../state/AppState.js'
import { ConsoleOAuthFlow } from './ConsoleOAuthFlow.js'

const settle = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms))

async function waitForText(
  getText: () => string,
  expected: string,
  timeoutMs = 2000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const text = getText()
    if (text.includes(expected)) return text
    await settle(25)
  }
  return getText()
}

async function renderFlow(opts?: { onCancel?: () => void }) {
  const stdout = Object.assign(new PassThrough(), {
    columns: 120,
    rows: 40,
    isTTY: false,
  })
  let output = ''
  stdout.on('data', chunk => {
    output += chunk.toString()
  })
  stdout.resume()
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode() {},
    ref() {},
    unref() {},
  })
  const instance = await render(
    <AppStateProvider>
      <KeybindingSetup>
        <ConsoleOAuthFlow onDone={() => {}} onCancel={opts?.onCancel} />
      </KeybindingSetup>
    </AppStateProvider>,
    {
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
      patchConsole: false,
      exitOnCtrlC: false,
    },
  )
  await waitForText(() => stripAnsi(output), 'Select login method:')
  return {
    stdin,
    text: () => stripAnsi(output),
    waitFor: (expected: string) => waitForText(() => stripAnsi(output), expected),
    resetOutput: () => {
      output = ''
    },
    unmount: () => instance.unmount(),
  }
}

test('ConsoleOAuthFlow offers Anthropic API key without Gemini in Claude mode and supports Esc back', async () => {
  let cancelled = 0
  const flow = await renderFlow({
    onCancel: () => {
      cancelled += 1
    },
  })
  try {
    const menuText = flow.text()
    expect(menuText).toContain('Claude account with subscription')
    expect(menuText).toContain('Anthropic Console account')
    expect(menuText).toContain('Anthropic API key')
    expect(menuText).toContain('3rd-party platform')
    expect(menuText).not.toContain('Google Gemini API key')

    // Move down to Anthropic API key (index 2) and select
    flow.stdin.write('\x1b[B\x1b[B\r')
    expect(await flow.waitFor('ANTHROPIC_API_KEY:')).toContain('ANTHROPIC_API_KEY:')
    expect(flow.text()).toContain('Paste your Anthropic API key')
    expect(flow.text()).toContain('Esc to go back')

    // Esc returns to login menu without cancelling
    flow.resetOutput()
    flow.stdin.write('\x1b')
    expect(await flow.waitFor('Select login method:')).toContain('Select login method:')
    expect(cancelled).toBe(0)

    // Move down to 3rd-party platform (index 3) and select
    flow.resetOutput()
    flow.stdin.write('\x1b[B\x1b[B\x1b[B\r')
    expect(await flow.waitFor('Using 3rd-party platforms')).toContain(
      'Using 3rd-party platforms',
    )
    expect(flow.text()).toContain('Press Enter or Esc to go back to login options.')

    // Esc returns to login menu without cancelling
    flow.resetOutput()
    flow.stdin.write('\x1b')
    expect(await flow.waitFor('Select login method:')).toContain('Select login method:')
    expect(cancelled).toBe(0)
  } finally {
    flow.unmount()
  }
})

test('ConsoleOAuthFlow OAuth waiting screen shows c-to-copy feedback and Esc goes back cleanly', async () => {
  let cleanedUp = 0
  const copiedUrls: string[] = []
  const clipboardSpy = spyOn(osc, 'setClipboard').mockImplementation(async text => {
    copiedUrls.push(text)
    return ''
  })
  const startSpy = spyOn(OAuthService.prototype, 'startOAuthFlow').mockImplementation(
    async authURLHandler => {
      await authURLHandler('https://claude.ai/oauth/authorize?state=test')
      return await new Promise(() => {})
    },
  )
  const cleanupSpy = spyOn(OAuthService.prototype, 'cleanup').mockImplementation(() => {
    cleanedUp += 1
  })
  const flow = await renderFlow()
  try {
    // Select first option (Claude account with subscription)
    flow.resetOutput()
    flow.stdin.write('\r')
    expect(await flow.waitFor('Opening browser to sign in…')).toContain(
      'Opening browser to sign in…',
    )
    expect(flow.text()).toContain('c to copy URL · Esc to go back')

    // Press 'c' to copy OAuth URL -> displays clear clipboard feedback
    flow.resetOutput()
    flow.stdin.write('c')
    expect(await flow.waitFor('Copied URL to clipboard')).toContain(
      'Copied URL to clipboard',
    )
    expect(copiedUrls).toEqual(['https://claude.ai/oauth/authorize?state=test'])

    // Press Esc -> cleans up OAuth service and returns to login method menu
    flow.resetOutput()
    flow.stdin.write('\x1b')
    expect(await flow.waitFor('Select login method:')).toContain('Select login method:')
    expect(cleanedUp).toBeGreaterThanOrEqual(1)
  } finally {
    flow.unmount()
    clipboardSpy.mockRestore()
    startSpy.mockRestore()
    cleanupSpy.mockRestore()
  }
})

test('ConsoleOAuthFlow configures gateway key and Base URL, validates URLs, preserves key on Esc, and clears stale env credentials', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { enableConfigs, getGlobalConfig, saveGlobalConfig } = await import('../utils/config.js')
  const authModule = await import('../utils/auth.js')
  const secureStorageModule = await import('../utils/secureStorage/index.js')
  const { resetSettingsCache } = await import('../utils/settings/settingsCache.js')

  let storedCredentials: Record<string, unknown> = {
    claudeAiOauth: { accessToken: 'stale-oauth-token' },
  }
  const storageSpy = spyOn(secureStorageModule, 'getSecureStorage').mockReturnValue({
    name: 'test-memory',
    read: () => storedCredentials,
    update: (data: Record<string, unknown>) => {
      storedCredentials = data
      return { success: true }
    },
    delete: () => {
      storedCredentials = {}
      return true
    },
  } as unknown as ReturnType<typeof secureStorageModule.getSecureStorage>)
  const saveApiKeySpy = spyOn(authModule, 'saveApiKey').mockImplementation(async (key: string) => {
    saveGlobalConfig(current => ({ ...current, primaryApiKey: key }))
  })

  const root = mkdtempSync(join(tmpdir(), 'console-oauth-test-'))
  const configDir = join(root, 'config')
  const prior = {
    HOME: process.env.HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
  }
  process.env.HOME = root
  process.env.CLAUDE_CONFIG_DIR = configDir
  process.env.ANTHROPIC_API_KEY = 'sk-ant-stale-env'
  process.env.ANTHROPIC_AUTH_TOKEN = 'stale-auth-token'
  delete process.env.ANTHROPIC_BASE_URL
  enableConfigs()
  resetSettingsCache()

  let doneCount = 0
  let canceled = 0
  const stdout = Object.assign(new PassThrough(), { columns: 120, rows: 40, isTTY: false })
  let output = ''
  stdout.on('data', chunk => {
    output += chunk.toString()
  })
  stdout.resume()
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode() {},
    ref() {},
    unref() {},
  })
  const instance = await render(
    <AppStateProvider>
      <KeybindingSetup>
        <ConsoleOAuthFlow
          onDone={() => {
            doneCount += 1
          }}
          onCancel={() => {
            canceled += 1
          }}
        />
      </KeybindingSetup>
    </AppStateProvider>,
    {
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
      patchConsole: false,
      exitOnCtrlC: false,
    },
  )
  const waitFor = (expected: string) => waitForText(() => stripAnsi(output), expected)

  try {
    await waitFor('Select login method:')
    // Move down to Anthropic API key (index 2) and select
    output = ''
    stdin.write('\x1b[B\x1b[B\r')
    await waitFor('ANTHROPIC_API_KEY:')

    // Empty Enter shows inline validation error without exiting
    output = ''
    stdin.write('\r')
    expect(await waitFor('Anthropic API key cannot be empty')).toContain('Anthropic API key cannot be empty')
    expect(doneCount).toBe(0)
    expect(canceled).toBe(0)

    // Enter gateway token68 API key -> advances to Base URL step
    output = ''
    stdin.write('gw.key_01:sec+v1/ab=\r')
    expect(await waitFor('Configure Anthropic Base URL')).toContain('Configure Anthropic Base URL')

    // Esc back to API key step preserves entered key so user can directly Enter again
    output = ''
    stdin.write('\x1b')
    expect(await waitFor('ANTHROPIC_API_KEY:')).toContain('ANTHROPIC_API_KEY:')
    output = ''
    stdin.write('\r')
    expect(await waitFor('Configure Anthropic Base URL')).toContain('Configure Anthropic Base URL')

    // Invalid Base URL shows inline error
    output = ''
    stdin.write('ftp://invalid-gw.example\r')
    expect(await waitFor('ANTHROPIC_BASE_URL must start with http:// or https://')).toContain('http:// or https://')
    expect(doneCount).toBe(0)

    // Clear line with Ctrl+U and submit valid Base URL -> saves key + Base URL and clears stale env tokens
    output = ''
    stdin.write('\x15http://127.0.0.1:8787/\r')
    await waitForText(() => (doneCount > 0 ? 'DONE' : ''), 'DONE')
    expect(doneCount).toBe(1)
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(process.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8787')
    const settings = JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')) as {
      env?: Record<string, string>
    }
    expect(settings.env?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8787')
    expect(getGlobalConfig().primaryApiKey).toBe('gw.key_01:sec+v1/ab=')
    expect(storedCredentials.claudeAiOauth).toBeUndefined()
  } finally {
    instance.unmount()
    saveApiKeySpy.mockRestore()
    storageSpy.mockRestore()
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    resetSettingsCache()
    rmSync(root, { recursive: true, force: true })
  }
})
