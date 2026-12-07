import { expect, spyOn, test } from 'bun:test'
import React from 'react'
import { PassThrough } from 'node:stream'
import stripAnsi from 'strip-ansi'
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

test('ConsoleOAuthFlow offers Anthropic API key and Gemini API key options and supports Esc back from 3rd-party and API key steps', async () => {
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
    expect(menuText).toContain('Google Gemini API key')
    expect(menuText).toContain('3rd-party platform')

    // Move down to Anthropic API key (index 2) and select
    flow.stdin.write('\x1b[B\x1b[B\r')
    expect(await flow.waitFor('ANTHROPIC_API_KEY:')).toContain('ANTHROPIC_API_KEY:')
    expect(flow.text()).toContain('Esc to go back')

    // Esc returns to login menu without cancelling
    flow.resetOutput()
    flow.stdin.write('\x1b')
    expect(await flow.waitFor('Select login method:')).toContain('Select login method:')
    expect(cancelled).toBe(0)

    // Move down to Google Gemini API key (index 3) and select
    flow.resetOutput()
    flow.stdin.write('\x1b[B\x1b[B\x1b[B\r')
    expect(await flow.waitFor('Configure Google Gemini API Key')).toContain(
      'Configure Google Gemini API Key',
    )
    expect(flow.text()).not.toContain('Google OAuth')

    // Esc returns to login menu without cancelling
    flow.resetOutput()
    flow.stdin.write('\x1b')
    expect(await flow.waitFor('Select login method:')).toContain('Select login method:')
    expect(cancelled).toBe(0)

    // Move down to 3rd-party platform (index 4) and select
    flow.resetOutput()
    flow.stdin.write('\x1b[B\x1b[B\x1b[B\x1b[B\r')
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

    // Press Esc -> cleans up OAuth service and returns to login method menu
    flow.resetOutput()
    flow.stdin.write('\x1b')
    expect(await flow.waitFor('Select login method:')).toContain('Select login method:')
    expect(cleanedUp).toBeGreaterThanOrEqual(1)
  } finally {
    flow.unmount()
    startSpy.mockRestore()
    cleanupSpy.mockRestore()
  }
})
