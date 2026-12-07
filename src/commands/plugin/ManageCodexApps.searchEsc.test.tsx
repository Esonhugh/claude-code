import { expect, test } from 'bun:test'
import React from 'react'
import { PassThrough } from 'node:stream'
import stripAnsi from 'strip-ansi'
import { render } from '../../ink.js'
import { KeybindingSetup } from '../../keybindings/KeybindingProviderSetup.js'
import { CODEX_APPS_SERVER_NAME } from '../../services/apps/types.js'
import { AppStateProvider } from '../../state/AppState.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { ManageCodexApps } from './ManageCodexApps.js'

const settle = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms))

test('/plugin search box closes on 1st Esc when empty and clears-then-closes on 2 Esc presses when non-empty', async () => {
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
  const baseState = getDefaultAppState()
  const initialState = {
    ...baseState,
    mcp: {
      ...baseState.mcp,
      tools: [
        {
          name: 'mcp__codex_apps__linear_search',
          mcpInfo: { serverName: CODEX_APPS_SERVER_NAME, toolName: 'linear_search' },
          connectorInfo: {
            id: 'linear',
            name: 'Linear',
            description: 'Issue tracker',
          },
        } as never,
      ],
    },
  }
  let closed = 0
  const instance = await render(
    <AppStateProvider initialState={initialState}>
      <KeybindingSetup>
        <ManageCodexApps
          onBack={() => {
            closed += 1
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
    await settle()
    expect(stripAnsi(output)).toContain('Linear')

    // Enter search mode with '/' (empty query) -> 1st Esc immediately closes
    stdin.write('/')
    await settle()
    stdin.write('\x1b')
    await settle()
    expect(closed).toBe(1)

    // Enter search mode with non-empty query -> 1st Esc clears, 2nd Esc closes
    stdin.write('/linear')
    await settle()
    expect(stripAnsi(output)).toContain('Esc to clear')
    stdin.write('\x1b')
    await settle()
    expect(closed).toBe(1)
    stdin.write('\x1b')
    await settle()
    expect(closed).toBe(2)

    // Enter search mode with non-empty query, exit to list with down arrow:
    // 1st Esc clears active filter, 2nd Esc closes
    stdin.write('/linear')
    await settle()
    stdin.write('\x1b[B')
    await settle()
    stdin.write('\x1b')
    await settle()
    expect(closed).toBe(2)
    stdin.write('\x1b')
    await settle()
    expect(closed).toBe(3)
  } finally {
    instance.unmount()
  }
})
