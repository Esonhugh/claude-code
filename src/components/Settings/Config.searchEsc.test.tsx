import { afterAll, expect, spyOn, test } from 'bun:test'
import React from 'react'
import { PassThrough } from 'node:stream'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import stripAnsi from 'strip-ansi'

Object.defineProperty(globalThis, 'MACRO', {
  configurable: true,
  value: { VERSION: 'test' },
})
const home = mkdtempSync(join(tmpdir(), 'config-search-esc-'))
const originalEnv = { ...process.env }
const originalCwd = process.cwd()
process.chdir(home)
process.env.HOME = home
process.env.CLAUDE_CONFIG_DIR = home
process.env.NODE_ENV = 'test'
process.env.ANTHROPIC_API_KEY ??= 'test-only-not-a-real-key'
process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'

const bootstrap = await import('../../bootstrap/state.js')
const previousOriginalCwd = bootstrap.getOriginalCwd()
bootstrap.setOriginalCwd(home)
const { resetSettingsCache } = await import('../../utils/settings/settingsCache.js')
resetSettingsCache()
const claudemd = await import('../../utils/claudemd.js')
const tabs = await import('../design-system/Tabs.js')
const mocks = [
  spyOn(claudemd, 'getMemoryFiles').mockReturnValue(Promise.resolve([])),
  spyOn(tabs, 'useTabHeaderFocus').mockReturnValue({
    headerFocused: false,
    focusHeader: () => {},
  } as any),
]

const { render, useStdin } = await import('../../ink.js')
const { KeybindingSetup } = await import('../../keybindings/KeybindingProviderSetup.js')
const { AppStateProvider } = await import('../../state/AppState.js')
const { getGlobalConfig } = await import('../../utils/config.js')
const { Config } = await import('./Config.js')

const settle = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check() && Date.now() < deadline) {
    await settle(15)
  }
}

async function mountConfig() {
  const stdout = Object.assign(new PassThrough(), {
    columns: 140,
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
  const closes: string[] = []
  let emitter: ReturnType<typeof useStdin>['internal_eventEmitter'] | undefined
  function Probe(): null {
    emitter = useStdin().internal_eventEmitter
    return null
  }
  const instance = await render(
    <AppStateProvider>
      <Probe />
      <KeybindingSetup>
        <React.Suspense fallback={null}>
          <Config
            context={{ options: { mcpClients: [] }, messages: [] } as any}
            onClose={result => closes.push(String(result))}
            setTabsHidden={() => {}}
          />
        </React.Suspense>
      </KeybindingSetup>
    </AppStateProvider>,
    {
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
      patchConsole: false,
      exitOnCtrlC: false,
    },
  )
  await waitFor(() => stripAnsi(output).includes('Auto-compact'))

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
    closes,
    text: () => stripAnsi(output),
    sendEsc,
    unmount: () => {
      instance.unmount()
      instance.cleanup()
    },
  }
}

afterAll(() => {
  for (const mock of mocks) mock.mockRestore()
  bootstrap.setOriginalCwd(previousOriginalCwd)
  resetSettingsCache()
  process.env = originalEnv
  process.chdir(originalCwd)
  rmSync(home, { recursive: true, force: true })
})

test('/config closes on 1st Esc when search box is empty without focusing/toggling Auto-compact', async () => {
  const autoCompactBefore = getGlobalConfig().autoCompactEnabled
  const cfg = await mountConfig()
  try {
    expect(cfg.text()).toContain('Esc to close')
    await cfg.sendEsc()
    await waitFor(() => cfg.closes.length === 1)
    expect(cfg.closes).toHaveLength(1)
    expect(getGlobalConfig().autoCompactEnabled).toBe(autoCompactBefore)
  } finally {
    cfg.unmount()
  }
})

test('/config clears non-empty search on 1st Esc and closes on 2nd Esc', async () => {
  const cfg = await mountConfig()
  try {
    cfg.stdin.write('theme')
    await waitFor(() => cfg.text().includes('Esc to clear'))
    expect(cfg.text()).toContain('Esc to clear')
    expect(cfg.closes).toHaveLength(0)

    // 1st Esc clears query, stays open
    await cfg.sendEsc()
    expect(cfg.closes).toHaveLength(0)

    // 2nd Esc immediately closes
    await cfg.sendEsc()
    await waitFor(() => cfg.closes.length === 1)
    expect(cfg.closes).toHaveLength(1)
  } finally {
    cfg.unmount()
  }
})
