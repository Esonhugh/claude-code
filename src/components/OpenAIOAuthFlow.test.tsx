import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import React from 'react'
import stripAnsi from 'strip-ansi'
import { render } from '../ink.js'
import { KeybindingSetup } from '../keybindings/KeybindingProviderSetup.js'
import { getOpenAIAuthPath } from '../services/openai-oauth/storage.js'
import { AppStateProvider } from '../state/AppState.js'
import { getChatGPTOAuthInfo, getOpenAIApiKey, getOpenAIAuthInfo } from '../utils/auth.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import { OpenAIOAuthFlow } from './OpenAIOAuthFlow.js'

const waitForText = async (getText: () => string, expected: string, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const text = getText()
    if (text.includes(expected)) return text
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  return getText()
}

test('OpenAIOAuthFlow validates empty API key inline, supports Base URL step + Esc back, and clears stale env credentials', async () => {
  const home = mkdtempSync(join(tmpdir(), 'openai-flow-test-'))
  const configDir = join(home, '.claude')
  const prior = {
    HOME: process.env.HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENAI_AUTH_TOKEN: process.env.OPENAI_AUTH_TOKEN,
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
  }
  process.env.HOME = home
  process.env.CLAUDE_CONFIG_DIR = configDir
  process.env.OPENAI_API_KEY = 'sk-stale-env-key'
  process.env.OPENAI_AUTH_TOKEN = 'stale-env-token'
  delete process.env.OPENAI_BASE_URL
  resetSettingsCache()

  let doneCount = 0
  let exitCount = 0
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
        <OpenAIOAuthFlow
          onDone={() => {
            doneCount += 1
          }}
          onExit={() => {
            exitCount += 1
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

  try {
    await waitForText(() => stripAnsi(output), 'Sign in to use OpenAI')
    // Select 1. Use API key
    output = ''
    stdin.write('\r')
    await waitForText(() => stripAnsi(output), 'OPENAI_API_KEY:')

    // Empty Enter stays on api_key with inline validation error (not error screen / exit)
    output = ''
    stdin.write('\r')
    expect(await waitForText(() => stripAnsi(output), 'OpenAI API key cannot be empty')).toContain('cannot be empty')
    expect(exitCount).toBe(0)
    expect(doneCount).toBe(0)

    // Enter gateway key -> advances to Base URL step
    output = ''
    stdin.write('sk-or.v1_key+abc/123=\r')
    expect(await waitForText(() => stripAnsi(output), 'Configure OpenAI Base URL')).toContain('OPENAI_BASE_URL:')

    // Esc from Base URL returns to API key step with key preserved
    output = ''
    stdin.write('\x1b')
    expect(await waitForText(() => stripAnsi(output), 'OPENAI_API_KEY:')).toContain('OPENAI_API_KEY:')
    output = ''
    stdin.write('\r')
    expect(await waitForText(() => stripAnsi(output), 'Configure OpenAI Base URL')).toContain('OPENAI_BASE_URL:')

    // Invalid URL stays in Base URL step
    output = ''
    stdin.write('https://user:pw@proxy.example/v1\r')
    expect(await waitForText(() => stripAnsi(output), 'OPENAI_BASE_URL must start with')).toContain('http:// or https://')
    expect(doneCount).toBe(0)

    // Clear with Ctrl+U and submit valid Base URL -> saves to ~/.codex/auth.json + settings.json, clears env creds
    output = ''
    stdin.write('\x15http://127.0.0.1:9000/v1/\r')
    await waitForText(() => (doneCount > 0 ? 'DONE' : ''), 'DONE')
    expect(doneCount).toBe(1)
    expect(exitCount).toBe(0)
    expect(process.env.OPENAI_API_KEY).toBeUndefined()
    expect(process.env.OPENAI_AUTH_TOKEN).toBeUndefined()
    expect(process.env.OPENAI_BASE_URL).toBe('http://127.0.0.1:9000/v1')
    expect(JSON.parse(readFileSync(getOpenAIAuthPath(home), 'utf8'))).toEqual({ OPENAI_API_KEY: 'sk-or.v1_key+abc/123=' })
    expect(getOpenAIApiKey()).toBe('sk-or.v1_key+abc/123=')
    const settings = JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')) as {
      env?: Record<string, string>
    }
    expect(settings.env?.OPENAI_BASE_URL).toBe('http://127.0.0.1:9000/v1')
  } finally {
    instance.unmount()
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    getOpenAIAuthInfo.cache.clear?.()
    getChatGPTOAuthInfo.cache.clear?.()
    getOpenAIApiKey.cache.clear?.()
    resetSettingsCache()
    rmSync(home, { recursive: true, force: true })
  }
})
