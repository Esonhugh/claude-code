import { expect, test } from 'bun:test'
import React from 'react'
import { PassThrough } from 'node:stream'
import stripAnsi from 'strip-ansi'
import { render } from '../ink.js'
import { KeybindingSetup } from '../keybindings/KeybindingProviderSetup.js'
import { AppStateProvider } from '../state/AppState.js'
import {
  ENABLE_GEMINI_OAUTH,
  GeminiAuthFlow,
  getEnabledGeminiAuthMethods,
} from './GeminiAuthFlow.js'

test('GeminiAuthFlow reserves oauth extension slot while hiding it from enabled methods', () => {
  expect(ENABLE_GEMINI_OAUTH).toBe(false)
  const methods = getEnabledGeminiAuthMethods()
  expect(methods.map(m => m.value)).toEqual(['api_key'])
})

test('GeminiAuthFlow shows API key entry without OAuth UI and supports Esc back-step', async () => {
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
  let exited = 0
  const instance = await render(
    <AppStateProvider>
      <KeybindingSetup>
        <GeminiAuthFlow
          onDone={() => {}}
          onExit={() => {
            exited += 1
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
  const waitUntil = async (pred: () => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (pred()) return
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  try {
    // Starts at dedicated method chooser (like OpenAIOAuthFlow), hiding OAuth while ENABLE_GEMINI_OAUTH is false
    await waitUntil(() => stripAnsi(output).includes('Sign in to use Google Gemini'))
    const initial = stripAnsi(output)
    expect(initial).toContain('Sign in to use Google Gemini')
    expect(initial).toContain('Use API key')
    expect(initial).toContain('Exit')
    expect(initial).not.toContain('Google OAuth')

    // Select 1. Use API key -> opens bordered GEMINI_API_KEY input with placeholder
    output = ''
    stdin.write('\r')
    await waitUntil(() => stripAnsi(output).includes('Configure Google Gemini API Key'))
    const apiKeyScreen = stripAnsi(output)
    expect(apiKeyScreen).toContain('GEMINI_API_KEY:')
    expect(apiKeyScreen).toContain('Paste your Gemini API key')
    expect(apiKeyScreen).toContain('Esc to go back')
    expect(exited).toBe(0)

    // Enter API key -> advances to Base URL step
    output = ''
    stdin.write('AIzaTestKey123\r')
    await waitUntil(() => stripAnsi(output).includes('Configure Gemini Base URL'))
    expect(stripAnsi(output)).toContain('Configure Gemini Base URL')
    expect(stripAnsi(output)).toContain('Esc to go back')
    expect(exited).toBe(0)

    // Esc from Base URL returns to API key step without exiting
    output = ''
    stdin.write('\x1b')
    await waitUntil(() => stripAnsi(output).includes('GEMINI_API_KEY:'))
    expect(exited).toBe(0)

    // Esc from API key returns to method chooser without exiting
    output = ''
    stdin.write('\x1b')
    await waitUntil(() => stripAnsi(output).includes('Sign in to use Google Gemini'))
    expect(exited).toBe(0)

    // Esc from method chooser exits cleanly
    stdin.write('\x1b')
    await waitUntil(() => exited === 1)
    expect(exited).toBe(1)
  } finally {
    instance.unmount()
  }
})

test('GeminiAuthFlow rejects query/credentials in Base URL and clears stale GEMINI_* env vars after saving', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { getGeminiAuthInfo } = await import('../utils/auth.js')
  const { clearGeminiAuthCaches, getGeminiAuthPath } = await import('../services/gemini-auth/storage.js')
  const { validateGeminiBaseUrl } = await import('./GeminiAuthFlow.js')

  expect(validateGeminiBaseUrl('https://proxy.example/?q=1').ok).toBe(false)
  expect(validateGeminiBaseUrl('https://user:pw@proxy.example').ok).toBe(false)

  const home = mkdtempSync(join(tmpdir(), 'gemini-flow-save-'))
  const prior = {
    HOME: process.env.HOME,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
  }
  process.env.HOME = home
  process.env.GEMINI_API_KEY = 'AIzaStaleEnvKey'
  process.env.GEMINI_BASE_URL = 'https://stale.example'
  clearGeminiAuthCaches()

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
  let doneCount = 0
  const instance = await render(
    <AppStateProvider>
      <KeybindingSetup>
        <GeminiAuthFlow onDone={() => { doneCount += 1 }} />
      </KeybindingSetup>
    </AppStateProvider>,
    {
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
      patchConsole: false,
      exitOnCtrlC: false,
    },
  )
  const waitUntil = async (pred: () => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (pred()) return
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  try {
    await waitUntil(() => stripAnsi(output).includes('Sign in to use Google Gemini'))
    stdin.write('\r')
    await waitUntil(() => stripAnsi(output).includes('GEMINI_API_KEY:'))
    output = ''
    stdin.write('AIza.New_Key+v1=2\r')
    await waitUntil(() => stripAnsi(output).includes('Configure Gemini Base URL'))
    stdin.write('\x15https://new-gemini-gw.example/\r')
    await waitUntil(() => doneCount === 1)
    expect(doneCount).toBe(1)
    expect(process.env.GEMINI_API_KEY).toBeUndefined()
    expect(process.env.GEMINI_BASE_URL).toBeUndefined()
    expect(JSON.parse(readFileSync(getGeminiAuthPath(home), 'utf8'))).toEqual({
      GEMINI_API_KEY: 'AIza.New_Key+v1=2',
      GEMINI_BASE_URL: 'https://new-gemini-gw.example',
    })
    expect(getGeminiAuthInfo()).toEqual({
      apiKey: 'AIza.New_Key+v1=2',
      baseUrl: 'https://new-gemini-gw.example',
      source: 'file',
      baseUrlSource: 'file',
    })
  } finally {
    instance.unmount()
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    clearGeminiAuthCaches()
    rmSync(home, { recursive: true, force: true })
  }
})
