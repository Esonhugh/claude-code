import { expect, test } from 'bun:test'
import React from 'react'
import { PassThrough } from 'node:stream'
import stripAnsi from 'strip-ansi'
import { render } from '../../ink.js'
import { AppStateProvider } from '../../state/AppState.js'
import { BashTool } from '../../tools/BashTool/BashTool.js'
import { buildMessageLookups } from '../../utils/messages.js'
import { AssistantToolUseMessage } from './AssistantToolUseMessage.js'

const settle = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms))

async function renderBashToolUse(pendingPermissionToolUseIDs: Set<string>) {
  const stdout = Object.assign(new PassThrough(), {
    columns: 120,
    rows: 20,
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
  const toolUseID = 'toolu_bash_perm_1'
  const instance = await render(
    <AppStateProvider>
      <AssistantToolUseMessage
        param={{
          type: 'tool_use',
          id: toolUseID,
          name: BashTool.name,
          input: { command: 'echo hello' },
        }}
        addMargin={false}
        tools={[BashTool]}
        commands={[]}
        verbose={false}
        inProgressToolUseIDs={new Set([toolUseID])}
        pendingPermissionToolUseIDs={pendingPermissionToolUseIDs}
        progressMessagesForMessage={[]}
        shouldAnimate={false}
        shouldShowDot={true}
        lookups={buildMessageLookups([], [])}
      />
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
    return stripAnsi(output)
  } finally {
    instance.unmount()
  }
}

test('AssistantToolUseMessage shows Waiting for permission… while pending approval and Running… once approved', async () => {
  const waitingText = await renderBashToolUse(new Set(['toolu_bash_perm_1']))
  expect(waitingText).toContain('Waiting for permission…')
  expect(waitingText).not.toContain('Running…')

  const runningText = await renderBashToolUse(new Set())
  expect(runningText).toContain('Running…')
  expect(runningText).not.toContain('Waiting for permission…')
})
