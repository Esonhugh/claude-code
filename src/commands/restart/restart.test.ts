import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import * as state from '../../bootstrap/state.js'
import * as concurrent from '../../utils/concurrentSessions.js'
import * as tuiRestart from '../../utils/tuiRestart.js'
import restart from './index.js'
import { call } from './restart.js'

const context = (appState: Record<string, unknown> = {}) =>
  ({
    messages: [],
    getAppState: () => ({ tasks: {}, replBridgeConnected: false, ...appState }),
  }) as never

const value = async (ctx = context()) => {
  const result = await call('', ctx)
  return result.type === 'text' ? result.value : result.type
}

const spies: { mockRestore(): void }[] = []
const spy = <T extends object, K extends keyof T>(obj: T, key: K, impl: T[K]) => {
  const s = spyOn(obj, key as never).mockImplementation(impl as never)
  spies.push(s)
  return s
}
const argv = process.argv
const tty = [process.stdin.isTTY, process.stdout.isTTY]
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore()
  process.argv = argv
  ;[process.stdin.isTTY, process.stdout.isTTY] = tty as [boolean, boolean]
})

describe('/restart', () => {
  test('is a local command aliased /update like official 2.1.329', () => {
    expect(restart.type).toBe('local')
    expect(restart.name).toBe('restart')
    expect(restart.aliases).toEqual(['update'])
    expect(restart.description).toBe('Restart Claude Code and keep this session')
    expect(restart.type === 'local' && restart.supportsNonInteractive).toBe(false)
  })

  test('is enabled in a terminal session that is not a background session, with no flag or native install', () => {
    spy(concurrent, 'isBgSession', () => false)
    process.stdin.isTTY = true
    process.stdout.isTTY = true
    expect(restart.isEnabled?.()).toBe(['darwin', 'linux'].includes(process.platform))
    process.stdout.isTTY = false
    expect(restart.isEnabled?.()).toBe(false)
    process.stdout.isTTY = true
    spy(concurrent, 'isBgSession', () => true)
    expect(restart.isEnabled?.()).toBe(false)
  })

  test('refuses while background work is running', async () => {
    expect(
      await value(context({ tasks: { a: { status: 'running' } } })),
    ).toBe(
      "Can't restart while work is running in the background. Wait for it to finish or stop it in /tasks, then try again.",
    )
  })

  test('refuses when the session is not saved to disk', async () => {
    spy(state, 'isSessionPersistenceDisabled', () => true)
    expect(await value()).toBe(
      "Can't restart this session. It isn't saved to disk, so a restart would lose it. Nothing was changed. To use the installed version, exit and start Claude Code again. You may not be able to resume this session.",
    )
  })

  test('refuses when a --settings file it was started with cannot be read', async () => {
    process.argv = [...argv.slice(0, 2), '--settings', '/nonexistent/restart-settings.json']
    expect(await value()).toBe(
      "Can't restart this session. It was started with /nonexistent/restart-settings.json, which can't be read now. Nothing was changed. To use the installed version, exit and start Claude Code again, then run /resume.",
    )
  })

  test.each([
    [['--settings=/nonexistent/restart-settings.json']],
    [['--mcp-config', '{"mcpServers":{}}', '/nonexistent/restart-settings.json']],
  ])('refuses when a launch file in %p cannot be read', async (flags: string[]) => {
    process.argv = [...argv.slice(0, 2), ...flags]
    expect(await value()).toBe(
      "Can't restart this session. It was started with /nonexistent/restart-settings.json, which can't be read now. Nothing was changed. To use the installed version, exit and start Claude Code again, then run /resume.",
    )
  })

  test('refuses while Remote Control is connected', async () => {
    expect(await value(context({ replBridgeConnected: true }))).toBe(
      "Can't restart while Remote Control is connected. To use the installed version, exit and start Claude Code again, then run /resume.",
    )
  })

  test('restarts the session with the command recorded', async () => {
    spy(tuiRestart, 'canRestartTui', () => true)
    const run = spy(tuiRestart, 'restartTui', async () => {})
    expect(await value()).toBe('skip')
    const messages = run.mock.calls[0]![0] as { message?: { content?: unknown } }[]
    expect(JSON.stringify(messages.at(-1))).toContain('restart')
  })

  test('reports a failed restart', async () => {
    spy(tuiRestart, 'canRestartTui', () => true)
    spy(tuiRestart, 'restartTui', async () => {
      throw new Error('boom')
    })
    expect(await value()).toBe("Couldn't restart Claude Code: boom.")
  })
})
