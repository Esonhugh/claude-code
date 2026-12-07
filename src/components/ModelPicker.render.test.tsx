import { expect, test } from 'bun:test'
import React from 'react'
import { PassThrough } from 'node:stream'
import stripAnsi from 'strip-ansi'
import { render } from '../ink.js'
import { KeybindingSetup } from '../keybindings/KeybindingProviderSetup.js'
import { AppStateProvider } from '../state/AppState.js'
import { ModelPicker } from './ModelPicker.js'

test('/model offers "s to use this session only" next to "set as default" (2.1.311)', async () => {
  const stdout = Object.assign(new PassThrough(), { columns: 140, rows: 40, isTTY: false })
  let output = ''
  stdout.on('data', chunk => { output += chunk.toString() })
  stdout.resume()
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} })
  const picks: string[] = []
  const instance = await render(
    <AppStateProvider>
      <KeybindingSetup>
        <ModelPicker
          initial={null}
          onSelect={model => picks.push(`default:${model}`)}
          onSelectForSession={model => picks.push(`session:${model}`)}
          isStandaloneCommand
        />
      </KeybindingSetup>
    </AppStateProvider>,
    { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, patchConsole: false, exitOnCtrlC: false },
  )
  const settle = () => new Promise(resolve => setTimeout(resolve, 60))
  try {
    await settle()
    const text = stripAnsi(output)
    expect(text).toContain('Your pick becomes the default for new sessions.')
    expect(text).toContain('Enter to set as default · s to use this session only · Esc to cancel')
    stdin.write('s')
    await settle()
    expect(picks).toEqual(['session:null'])
  } finally {
    instance.unmount()
  }
})

test('/model supports / search input without triggering s shortcut and selects filtered match', async () => {
  const stdout = Object.assign(new PassThrough(), { columns: 140, rows: 40, isTTY: false })
  let output = ''
  stdout.on('data', chunk => { output += chunk.toString() })
  stdout.resume()
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} })
  const picks: string[] = []
  let cancelled = 0
  const instance = await render(
    <AppStateProvider>
      <KeybindingSetup>
        <ModelPicker
          initial={null}
          onSelect={model => picks.push(`default:${model}`)}
          onSelectForSession={model => picks.push(`session:${model}`)}
          onCancel={() => { cancelled += 1 }}
          isStandaloneCommand
        />
      </KeybindingSetup>
    </AppStateProvider>,
    { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, patchConsole: false, exitOnCtrlC: false },
  )
  const settle = () => new Promise(resolve => setTimeout(resolve, 60))
  try {
    await settle()
    expect(stripAnsi(output)).toContain('Search models… (/)')
    expect(stripAnsi(output)).toContain('/ to search')

    // Press '/' to enter search mode, then type 'sonnet' (starts with 's' — must not trigger session select)
    stdin.write('/')
    await settle()
    stdin.write('sonnet')
    await settle()
    expect(picks).toEqual([])
    expect(stripAnsi(output)).toContain('Enter/↓ to select')

    // Press Enter to leave search mode and focus filtered list (must not pick yet)
    stdin.write('\r')
    await settle()
    expect(picks).toEqual([])

    // Press Enter again to confirm the focused filtered model
    stdin.write('\r')
    await settle()
    expect(picks).toEqual(['default:sonnet'])
    expect(cancelled).toBe(0)
  } finally {
    instance.unmount()
  }
})

test('/model search shows empty state on no matches and Esc clears filter before cancelling', async () => {
  const stdout = Object.assign(new PassThrough(), { columns: 140, rows: 40, isTTY: false })
  let output = ''
  stdout.on('data', chunk => { output += chunk.toString() })
  stdout.resume()
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} })
  let cancelled = 0
  const instance = await render(
    <AppStateProvider>
      <KeybindingSetup>
        <ModelPicker
          initial={null}
          onSelect={() => {}}
          onCancel={() => { cancelled += 1 }}
          isStandaloneCommand
        />
      </KeybindingSetup>
    </AppStateProvider>,
    { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, patchConsole: false, exitOnCtrlC: false },
  )
  const settle = () => new Promise(resolve => setTimeout(resolve, 60))
  try {
    await settle()

    // Search for a non-existent model
    stdin.write('/')
    await settle()
    stdin.write('zzz-no-match')
    await settle()
    expect(stripAnsi(output)).toContain('No models match "zzz-no-match"')

    // Esc in search mode clears query without closing picker
    stdin.write('\x1b')
    await settle()
    expect(cancelled).toBe(0)

    // Type a matching query, exit search mode with down arrow, then Esc clears filter first and second Esc cancels
    stdin.write('haiku')
    await settle()
    stdin.write('\x1b[B')
    await settle()
    expect(cancelled).toBe(0)

    // First Esc in list mode clears active filter
    stdin.write('\x1b')
    await settle()
    expect(cancelled).toBe(0)

    // Second Esc with empty filter cancels picker
    stdin.write('\x1b')
    await settle()
    expect(cancelled).toBe(1)
  } finally {
    instance.unmount()
  }
})

test('/model does not drop characters on fast /haiku input and closes on 1 Esc when empty or 2 Esc when non-empty', async () => {
  const stdout = Object.assign(new PassThrough(), { columns: 140, rows: 40, isTTY: false })
  let output = ''
  stdout.on('data', chunk => { output += chunk.toString() })
  stdout.resume()
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} })
  const picks: string[] = []
  let cancelled = 0
  const instance = await render(
    <AppStateProvider>
      <KeybindingSetup>
        <ModelPicker
          initial={null}
          onSelect={model => picks.push(`default:${model}`)}
          onSelectForSession={model => picks.push(`session:${model}`)}
          onCancel={() => { cancelled += 1 }}
          isStandaloneCommand
        />
      </KeybindingSetup>
    </AppStateProvider>,
    { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, patchConsole: false, exitOnCtrlC: false },
  )
  const settle = () => new Promise(resolve => setTimeout(resolve, 60))
  try {
    await settle()

    // Empty search box: '/' then single Esc immediately closes picker
    stdin.write('/')
    await settle()
    expect(stripAnsi(output)).toContain('Esc to cancel')
    stdin.write('\x1b')
    await settle()
    expect(cancelled).toBe(1)

    // Fast batched '/haiku' input must preserve all characters and not drop 'h'
    stdin.write('/haiku')
    await settle()
    expect(stripAnsi(output)).toContain('haiku')
    expect(picks).toEqual([])

    // Non-empty search box: 1st Esc clears query, 2nd Esc immediately closes (not 3)
    stdin.write('\x1b')
    await settle()
    expect(cancelled).toBe(1)
    stdin.write('\x1b')
    await settle()
    expect(cancelled).toBe(2)

    // Rapid sequential '/' + 's' + 'onnet' without waiting between '/' and 's'
    // must enter search mode and must not trigger session-only pick
    stdin.write('/')
    stdin.write('s')
    stdin.write('onnet')
    await settle()
    expect(picks).toEqual([])
    stdin.write('\r')
    await settle()
    stdin.write('\r')
    await settle()
    expect(picks).toEqual(['default:sonnet'])
  } finally {
    instance.unmount()
  }
})
