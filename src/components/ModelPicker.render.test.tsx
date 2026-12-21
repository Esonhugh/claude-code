import { afterEach, beforeEach, expect, test } from 'bun:test'
import React from 'react'
import { PassThrough } from 'node:stream'
import stripAnsi from 'strip-ansi'
import { render, useStdin } from '../ink.js'
import { KeybindingSetup } from '../keybindings/KeybindingProviderSetup.js'
import { AppStateProvider } from '../state/AppState.js'
import { ModelPicker } from './ModelPicker.js'

const PROVIDER_ENV_KEYS = [
  'CLAUDE_CODE_USE_GEMINI',
  'CLAUDE_CODE_USE_OPENAI',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
] as const
const savedProviderEnv = new Map<string, string | undefined>()

beforeEach(() => {
  for (const key of PROVIDER_ENV_KEYS) {
    savedProviderEnv.set(key, process.env[key])
    delete process.env[key]
  }
})

afterEach(() => {
  for (const [key, val] of savedProviderEnv) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
})

const settle = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check() && Date.now() < deadline) {
    await settle(15)
  }
}

async function mountModelPicker(opts?: { withSessionPick?: boolean }) {
  const stdout = Object.assign(new PassThrough(), { columns: 140, rows: 40, isTTY: false })
  let output = ''
  stdout.on('data', chunk => { output += chunk.toString() })
  stdout.resume()
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} })
  const picks: string[] = []
  let cancelled = 0
  let emitter: ReturnType<typeof useStdin>['internal_eventEmitter'] | undefined
  function Probe(): null {
    emitter = useStdin().internal_eventEmitter
    return null
  }
  const instance = await render(
    <AppStateProvider>
      <Probe />
      <KeybindingSetup>
        <ModelPicker
          initial={null}
          onSelect={model => picks.push(`default:${model}`)}
          onSelectForSession={
            opts?.withSessionPick === false
              ? undefined
              : model => picks.push(`session:${model}`)
          }
          onCancel={() => { cancelled += 1 }}
          isStandaloneCommand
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

  const text = () => stripAnsi(output)
  await waitFor(() => text().includes('Esc to cancel'))

  // A lone ESC waits on Ink App's 50ms incompleteEscapeTimer; await the actual
  // 'input' dispatch event before flushing React state so CI CPU contention
  // cannot race a fixed sleep against the 50ms flush timer.
  async function sendEsc(): Promise<void> {
    let listener!: (event: { key: { escape: boolean } }) => void
    let timer: ReturnType<typeof setTimeout> | undefined
    const dispatched = new Promise<boolean>(resolve => {
      listener = event => {
        if (event.key.escape) resolve(true)
      }
      emitter!.prependListener('input', listener)
      timer = setTimeout(() => resolve(false), 2000)
    })
    stdin.write('\x1b')
    try {
      expect(await dispatched).toBe(true)
    } finally {
      if (timer) clearTimeout(timer)
      emitter!.removeListener('input', listener)
    }
    await settle()
  }

  return {
    stdin,
    picks,
    getCancelled: () => cancelled,
    text,
    resetOutput: () => { output = '' },
    sendEsc,
    unmount: () => {
      instance.unmount()
      instance.cleanup()
    },
  }
}

test('/model offers "s to use this session only" next to "set as default" (2.1.311)', async () => {
  const picker = await mountModelPicker()
  try {
    const text = picker.text()
    expect(text).toContain('Your pick becomes the default for new sessions.')
    expect(text).toContain('Enter to set as default · s to use this session only · Esc to cancel')
    picker.stdin.write('s')
    await waitFor(() => picker.picks.length > 0)
    expect(picker.picks).toEqual(['session:null'])
  } finally {
    picker.unmount()
  }
})

test('/model supports / search input without triggering s shortcut and selects filtered match', async () => {
  const picker = await mountModelPicker()
  try {
    expect(picker.text()).toContain('Search models… (/)')
    expect(picker.text()).toContain('/ to search')

    // Press '/' to enter search mode, then type 'sonnet' (starts with 's' — must not trigger session select)
    picker.stdin.write('/')
    await waitFor(() => picker.text().includes('Enter/↓ to select'))
    picker.stdin.write('sonnet')
    await waitFor(() => picker.text().includes('sonnet'))
    await settle()
    expect(picker.picks).toEqual([])
    expect(picker.text()).toContain('Enter/↓ to select')

    // Press Enter to leave search mode and focus filtered list (must not pick yet)
    picker.resetOutput()
    picker.stdin.write('\r')
    await waitFor(() => picker.text().includes('Enter to set as default'))
    expect(picker.picks).toEqual([])

    // Press Enter again to confirm the focused filtered model
    picker.stdin.write('\r')
    await waitFor(() => picker.picks.length > 0)
    expect(picker.picks).toEqual(['default:sonnet'])
    expect(picker.getCancelled()).toBe(0)
  } finally {
    picker.unmount()
  }
})

test('/model search shows empty state on no matches and Esc clears filter before cancelling', async () => {
  const picker = await mountModelPicker({ withSessionPick: false })
  try {
    // Search for a non-existent model
    picker.stdin.write('/')
    await waitFor(() => picker.text().includes('Enter/↓ to select'))
    picker.stdin.write('zzz-no-match')
    await waitFor(() => picker.text().includes('No models match "zzz-no-match"'))
    expect(picker.text()).toContain('No models match "zzz-no-match"')

    // Esc in search mode clears query without closing picker
    await picker.sendEsc()
    expect(picker.getCancelled()).toBe(0)

    // Type a matching query, exit search mode with down arrow, then Esc clears filter first and second Esc cancels
    picker.resetOutput()
    picker.stdin.write('haiku')
    await waitFor(() => picker.text().includes('haiku'))
    picker.resetOutput()
    picker.stdin.write('\x1b[B')
    await waitFor(() => picker.text().includes('Esc to clear'))
    expect(picker.getCancelled()).toBe(0)

    // First Esc in list mode clears active filter
    await picker.sendEsc()
    expect(picker.getCancelled()).toBe(0)

    // Second Esc with empty filter cancels picker
    await picker.sendEsc()
    await waitFor(() => picker.getCancelled() === 1)
    expect(picker.getCancelled()).toBe(1)
  } finally {
    picker.unmount()
  }
})

test('/model does not drop characters on fast /haiku input and closes on 1 Esc when empty or 2 Esc when non-empty', async () => {
  const picker = await mountModelPicker()
  try {
    // Empty search box: '/' then single Esc immediately closes picker
    picker.resetOutput()
    picker.stdin.write('/')
    await waitFor(() => picker.text().includes('Esc to cancel'))
    expect(picker.text()).toContain('Esc to cancel')
    await picker.sendEsc()
    await waitFor(() => picker.getCancelled() === 1)
    expect(picker.getCancelled()).toBe(1)

    // Fast batched '/haiku' input must preserve all characters and not drop 'h'
    picker.resetOutput()
    picker.stdin.write('/haiku')
    await waitFor(() => picker.text().includes('haiku'))
    await settle()
    expect(picker.text()).toContain('haiku')
    expect(picker.picks).toEqual([])

    // Non-empty search box: 1st Esc clears query, 2nd Esc immediately closes (not 3)
    await picker.sendEsc()
    expect(picker.getCancelled()).toBe(1)
    await picker.sendEsc()
    await waitFor(() => picker.getCancelled() === 2)
    expect(picker.getCancelled()).toBe(2)

    // Rapid sequential '/' + 's' + 'onnet' without waiting between '/' and 's'
    // must enter search mode and must not trigger session-only pick
    picker.resetOutput()
    picker.stdin.write('/')
    picker.stdin.write('s')
    picker.stdin.write('onnet')
    await waitFor(() => picker.text().includes('sonnet'))
    await settle()
    expect(picker.picks).toEqual([])
    picker.resetOutput()
    picker.stdin.write('\r')
    await waitFor(() => picker.text().includes('Enter to set as default'))
    picker.stdin.write('\r')
    await waitFor(() => picker.picks.length > 0)
    expect(picker.picks).toEqual(['default:sonnet'])
  } finally {
    picker.unmount()
  }
})
