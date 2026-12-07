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
