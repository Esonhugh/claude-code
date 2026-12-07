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
    await waitUntil(() => stripAnsi(output).includes('Configure Google Gemini API Key'))
    const initial = stripAnsi(output)
    expect(initial).toContain('Configure Google Gemini API Key')
    expect(initial).toContain('GEMINI_API_KEY:')
    expect(initial).not.toContain('Google OAuth')

    // Enter API key -> advances to Base URL step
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

    // Esc from API key step exits
    stdin.write('\x1b')
    await waitUntil(() => exited === 1)
    expect(exited).toBe(1)
  } finally {
    instance.unmount()
  }
})
