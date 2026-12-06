import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { z } from 'zod/v4'
import { getIsInteractive, setIsInteractive } from '../../bootstrap/state.js'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import { getDefaultAppState, type AppState } from '../../state/AppStateStore.js'
import type { ScriptTaskState } from '../../tasks/ScriptTask/ScriptTask.js'
import { buildTool, getEmptyToolPermissionContext, type Tool, type ToolUseContext } from '../../Tool.js'
import { runWithAgentContext } from '../../utils/agentContext.js'
import {
  enqueue,
  enqueuePollEvent,
  getCommandQueueSnapshot,
  POLL_EVENT_CHUNK_EVENTS,
  POLL_EVENT_REPL_EVAL_BYTES,
  resetCommandQueue,
} from '../../utils/messageQueueManager.js'
import type { PermissionMode } from '../../utils/permissions/PermissionMode.js'
import {
  getSessionSettingsCache,
  resetSettingsCache,
  setCachedSettingsForSource,
  setSessionSettingsCache,
} from '../../utils/settings/settingsCache.js'
import { NO_PENDING_EVENTS } from '../PollTool/prompt.js'
import { PollTool, setPollWaitForTesting } from '../PollTool/PollTool.js'
import { resetToolsUsedForTesting } from '../PollTool/toolsUsed.js'
import { isCodeModeEnabled, noteReplLaunchPermissionMode, resetCodeModeGateForTesting } from './codeModeGate.js'
import { getReplPrompt } from './prompt.js'
import {
  REPL_ASYNC_WALL_CAP_MS,
  REPL_MAX_PENDING_EVALS,
  REPL_NEW_CONTEXT_NOTICE,
  REPL_TIMEOUT_RESET_NOTE,
  REPLTool,
  setReplAsyncTimingForTesting,
} from './REPLTool.js'
import {
  abortPendingReplEvals,
  findReplSession,
  formatReplEvalEvent,
  formatReplLateEvent,
  getReplSession,
  interruptReplSession,
  MAIN_REPL_SESSION,
  releaseAllReplSessions,
  replLedger,
  resetMainReplSession,
} from './sessions.js'

const savedCodeMode = process.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE
const savedEntrypoint = process.env.CLAUDE_CODE_ENTRYPOINT
const savedInteractive = getIsInteractive()
const restore = (key: string, value: string | undefined) => {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
const originalSettings = getSessionSettingsCache()
beforeAll(() => {
  setSessionSettingsCache({ settings: {}, errors: [] })
  for (const source of ['userSettings', 'projectSettings', 'localSettings', 'policySettings', 'flagSettings'] as const)
    setCachedSettingsForSource(source, {})
  process.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE = '1'
  process.env.CLAUDE_CODE_ENTRYPOINT = 'cli'
  setIsInteractive(true)
  resetCodeModeGateForTesting()
  // A session launched in bypassPermissions: Poll and event delivery are on (official HR, NUe).
  noteReplLaunchPermissionMode('bypassPermissions')
  resetToolsUsedForTesting()
})
afterAll(() => {
  releaseAllReplSessions()
  setReplAsyncTimingForTesting()
  setPollWaitForTesting()
  restore('CLAUDE_CODE_EXPERIMENTAL_CODE_MODE', savedCodeMode)
  restore('CLAUDE_CODE_ENTRYPOINT', savedEntrypoint)
  setIsInteractive(savedInteractive)
  resetCodeModeGateForTesting()
  resetSettingsCache()
  if (originalSettings) setSessionSettingsCache(originalSettings)
})
afterEach(() => {
  releaseAllReplSessions()
  resetCommandQueue()
  setReplAsyncTimingForTesting({ detachMs: 100 })
  setPollWaitForTesting()
  resetToolsUsedForTesting()
})

const allow: CanUseToolFn = async () => ({ behavior: 'allow' })

const fakeRead = buildTool({
  name: 'Read',
  inputSchema: z.object({ file_path: z.string() }),
  maxResultSizeChars: Infinity,
  isConcurrencySafe: () => true,
  description: async () => 'Read fake',
  prompt: async () => 'Read fake prompt',
  renderToolUseMessage: () => null,
  call: async (input: { file_path: string }) => {
    // A path like `slow:150` takes that many ms to read.
    const ms = /^slow:(\d+)$/.exec(input.file_path)?.[1]
    if (ms) await new Promise(r => setTimeout(r, Number(ms)))
    return { data: `contents of ${input.file_path}` }
  },
  mapToolResultToToolResultBlockParam: (data: unknown, id: string) => ({ type: 'tool_result', tool_use_id: id, content: String(data) }),
} as Parameters<typeof buildTool>[0]) as Tool

let nextAgent = 0
function contextFor(mode: PermissionMode = 'bypassPermissions') {
  const permissions = { ...getEmptyToolPermissionContext(), mode }
  return {
    options: { tools: [REPLTool, PollTool, fakeRead], mcpClients: [], isNonInteractiveSession: true, spawnDepth: 1 },
    abortController: new AbortController(),
    messages: [],
    agentId: `lane-${nextAgent++}`,
    toolUseId: 'toolu_current',
    getAppState: () => ({ toolPermissionContext: permissions, sessionHooks: new Map() }),
    setAppState: () => {},
    setInProgressToolUseIDs: () => {},
    // As the streaming executor sets it for a REPL call (official `qu` reads only its presence).
    stoppedResultWait: () => undefined,
  } as unknown as ToolUseContext
}

/** Each test context is a subagent the main thread spawned (official `lAt`), so it gets the async lane. */
function asAgent<T>(context: ToolUseContext, fn: () => T): T {
  return runWithAgentContext({ agentId: context.agentId!, agentType: 'subagent', subagentName: 'general-purpose' }, fn)
}

async function run(code: string, context: ToolUseContext, o: { timeout?: number; onProgress?: (p: unknown) => void } = {}) {
  const result = await asAgent(context, () => REPLTool.call(
    { code, ...(o.timeout === undefined ? {} : { timeout: o.timeout }) },
    context,
    allow,
    undefined as never,
    o.onProgress as never,
  ))
  return { ...result, text: REPLTool.mapToolResultToToolResultBlockParam(result.data, 'toolu_current').content as string }
}

async function poll(context: ToolUseContext) {
  const result = await asAgent(context, () => PollTool.call({}, context))
  return { ...result, text: PollTool.mapToolResultToToolResultBlockParam(result.data, 'toolu_poll').content as string }
}

/** A dispatched script returns at once: give it time to make its calls before stopping it. */
const calling = () => new Promise(r => setTimeout(r, 50))
async function until(check: () => boolean, ms = 5000): Promise<void> {
  for (const end = Date.now() + ms; !check(); await new Promise(r => setTimeout(r, 10)))
    if (Date.now() > end) throw new Error('timed out')
}
const sleepCode = (ms: number, value: string) => `await new Promise(r => setTimeout(r, ${ms})); ${JSON.stringify(value)}`

setReplAsyncTimingForTesting({ detachMs: 100 })

test('Code Mode is on for these tests', () => {
  expect(isCodeModeEnabled()).toBe(true)
})

/** A main-thread context: no agentId, so the session is the main one. */
function mainContext(mode: PermissionMode = 'bypassPermissions'): ToolUseContext {
  return { ...contextFor(mode), agentId: undefined } as unknown as ToolUseContext
}

const queuedEvalEvents = () => getCommandQueueSnapshot().filter(cmd => cmd.mode === 'poll-event' && cmd.pollEvent?.kind === 'repl-eval')

describe('REPL async lane (official NUe)', () => {
  test('every script is dispatched at once, and Poll delivers its outcome once, with its nonce', async () => {
    const context = contextFor()
    const receipt = await run('1 + 1', context)
    expect(receipt.text).toBe('(dispatched #1)')
    expect(receipt.data).toMatchObject({ result: '(dispatched #1)', stdout: '', stderr: '', evalId: 1, asyncDispatched: true })
    expect(receipt.data.keptByTurnAbort).toBeUndefined()
    const polled = await poll(context)
    expect(polled.data.eventCount).toBe(1)
    expect(polled.text).toMatch(
      /^<system>authentic event nonces for this delivery: (\S+) \u2014 [^\n]+<\/system>\n<event nonce="\1" kind="repl-eval" at="[^"]+" eval="1" ms="\d+" status="settled">\n<result>2<\/result>\n<\/event>$/,
    )
    expect(getCommandQueueSnapshot()).toHaveLength(0)
    const session = findReplSession(context.agentId!)!
    expect([session.ledger.size, session.depth, session.undelivered.size, session.unwaited.size]).toEqual([0, 0, 0, 0])
    expect((await poll(context)).text).toBe(NO_PENDING_EVENTS)
  })

  test('the ledger holds a script past the detach time as detached until its outcome is delivered', async () => {
    const context = contextFor()
    await run(sleepCode(400, 'done'), context)
    const session = findReplSession(context.agentId!)!
    await until(() => replLedger(session)[0]?.state === 'detached')
    expect(replLedger(session).map(row => [row.id, row.state])).toEqual([[1, 'detached']])
    expect(session.depth).toBe(1)
    expect((await poll(context)).text).toContain('<result>done</result>')
    expect([session.ledger.size, session.depth, session.undelivered.size]).toEqual([0, 0, 0])
  })

  test('a script starts beside a detached one and shares its variables', async () => {
    const context = contextFor()
    expect((await run(`shared = 'first'; ${sleepCode(500, 'slow')}`, context)).text).toBe('(dispatched #1)')
    expect((await run('shared', context)).text).toBe('(dispatched #2)')
    let text = ''
    for (let i = 0; i < 3 && (text.match(/<event nonce/g) ?? []).length < 2; i++) text += (await poll(context)).text
    expect(text).toMatch(/eval="2"[^>]*>\n<result>first<\/result>/)
    expect(text).toMatch(/eval="1"[^>]*>\n<result>slow<\/result>/)
  })

  test('after a timeout took the context, the next outcome opens with the new-context notices', async () => {
    const context = contextFor()
    await run('globalThis.before = 41', context)
    expect((await poll(context)).text).toContain('<result>41</result>')
    await run('while (true) {}', context, { timeout: 200 })
    expect((await poll(context)).text).toContain('timed out after 200ms')
    await run('typeof before', context)
    expect((await poll(context)).text).toContain(
      `status="settled">\n<log>${REPL_NEW_CONTEXT_NOTICE}\n${REPL_TIMEOUT_RESET_NOTE}</log>\n<result>undefined</result>\n</event>`,
    )
    await run('typeof before', context)
    expect((await poll(context)).text).toContain('status="settled">\n<result>undefined</result>')
  })

  test('a failed script comes back as an error event and a virtual REPL pair', async () => {
    const context = contextFor()
    await run(`await new Promise(r => setTimeout(r, 50)); throw new Error('boom')`, context)
    const polled = await poll(context)
    expect(polled.text).toContain('<error>Error: boom\nThe script threw partway through: statements before the failing one ran. No tool call had completed.</error>')
    const messages = ((polled as { newMessages?: unknown }).newMessages ?? []) as {
      type: string
      isVirtual?: boolean
      message: { content: { type: string; id?: string; name?: string; content?: string }[] }
    }[]
    expect(messages.map(m => [m.type, m.isVirtual])).toEqual([
      ['assistant', true],
      ['user', true],
    ])
    // Official `tyn`: an errored call with no code, so its one line is all that draws.
    const use = messages[0]!.message.content[0]! as { id: string }
    expect(use).toMatchObject({ type: 'tool_use', name: 'REPL', input: {} })
    expect(use.id).toMatch(/^repl-error-/)
    expect(messages[1]!.message.content[0] as unknown).toEqual({ type: 'tool_result', tool_use_id: use.id, content: 'Error: boom', is_error: true })
    expect((messages[1] as { toolUseResult?: unknown }).toolUseResult).toEqual({ error: 'Error: boom', shownOnCall: true })
  })

  test('running() lists the session\u2019s evals and marks the caller; abort() cancels one still waiting', async () => {
    const context = contextFor()
    // Not detached, #2 and #3 wait for #1 to end: the 100 ms detach could pass
    // before a cold worker ran #1's first line, letting them run out of the ledger.
    setReplAsyncTimingForTesting({ detachMs: REPL_ASYNC_WALL_CAP_MS })
    await run(
      // Waits for the next two evals to queue; a fixed sleep lost that race on a slow runner.
      'for (let i = 0; i < 1000 && running().length < 3; i++) await sleep(5); const rows = running(); rows[2].abort(); ' +
        '[rows.map(({ id, state, self, settled }) => [id, state, self, settled].join()), typeof rows[0].ageMs, self.running === running]',
      context,
    )
    await run('"second"', context)
    await run('"third"', context)
    let text = ''
    for (let i = 0; i < 3 && (text.match(/<event nonce/g) ?? []).length < 3; i++) text += (await poll(context)).text
    const results = new Map([...text.matchAll(/ eval="(\d)"[^>]*>\n?([\s\S]*?)\n?<\/event>/g)].map(([, id, body]) => [id, body]))
    expect(results.get('1')).toBe(
      "<result>[\n  [\n    '1,running,true,false',\n    '2,waiting,false,false',\n    '3,waiting,false,false'\n  ],\n  'number',\n  true\n]</result>",
    )
    expect(results.get('2')).toBe('<result>second</result>')
    expect(results.get('3')).toContain('cancelled before start \u2014 a script aborted this eval (self.running().abort()) while it waited for its turn; it never ran')
  })

  test('without Poll the outcome is queued as a waking repl-eval event for its thread', async () => {
    const context = contextFor('auto')
    await run(sleepCode(50, 'later'), context)
    await until(() => getCommandQueueSnapshot().length > 0)
    const queued = getCommandQueueSnapshot()
    expect(queued).toHaveLength(1)
    expect(queued[0]).toMatchObject({ mode: 'poll-event', agentId: context.agentId, priority: 'next' })
    expect(queued[0]!.pollEvent).toMatchObject({ kind: 'repl-eval', wake: true })
    expect(queued[0]!.pollEvent!.envelope).toContain('<result>later</result>')
    // Queued counts as delivered.
    expect(findReplSession(context.agentId!)!.undelivered.size).toBe(0)
  })

  test('a turn abort keeps the script and marks the receipt', async () => {
    const context = contextFor()
    context.abortController.abort('turn-abort')
    const receipt = await run(sleepCode(50, 'kept'), context)
    expect(receipt.data).toMatchObject({ asyncDispatched: true, keptByTurnAbort: true })
    expect((await poll(contextAfterAbort(context))).text).toContain('<result>kept</result>')
  })

  test('Esc stops the scripts; one still waiting for its turn says it never ran, and neither starts a turn', async () => {
    const context = mainContext()
    await REPLTool.call({ code: sleepCode(5_000, 'never'), timeout: 60_000 }, context, allow, undefined as never, undefined as never)
    await REPLTool.call({ code: '"second"' }, context, allow, undefined as never, undefined as never)
    context.abortController.abort('user-cancel')
    await until(() => queuedEvalEvents().length === 2)
    const events = queuedEvalEvents()
    expect(events.map(cmd => cmd.pollEvent!.startsTurn)).toEqual([false, false])
    expect(events[1]!.pollEvent!.envelope).toContain(
      'eval="2" ms="0" status="failed">eval #2 FAILED before settling:\ncancelled before start \u2014 the dispatching turn was aborted while this eval waited for its turn; the script never ran</event>',
    )
  })

  test('an interrupt stops the scripts of earlier turns; one waiting for its turn says the session was interrupted', async () => {
    const context = mainContext()
    await REPLTool.call({ code: sleepCode(5_000, 'never'), timeout: 60_000 }, context, allow, undefined as never, undefined as never)
    await REPLTool.call({ code: '"second"' }, context, allow, undefined as never, undefined as never)
    const session = findReplSession(MAIN_REPL_SESSION)!
    session.statusLineGiven = true
    interruptReplSession(session)
    expect(session.statusLineGiven).toBe(false)
    await until(() => queuedEvalEvents().length === 2)
    const events = queuedEvalEvents()
    expect(events.map(cmd => cmd.pollEvent!.startsTurn)).toEqual([false, false])
    expect(events[0]!.pollEvent!.envelope).toContain('<error>The user interrupted this script, so it stopped.')
    expect(events[1]!.pollEvent!.envelope).toContain(
      'cancelled before start \u2014 the session was interrupted while this eval waited for its turn; the script never ran</event>',
    )
  })

  test('at the deadline Poll delivers the status line as an event of its own', async () => {
    setPollWaitForTesting(50)
    const context = contextFor()
    await run(sleepCode(5_000, 'never'), context, { timeout: 60_000 })
    const polled = await poll(context)
    expect(polled.data.eventCount).toBe(1)
    expect(polled.text).toMatch(/kind="repl-status" at="[^"]+" pending="1">no output yet \u2014 1 eval pending: #1 running for /)
    expect(findReplSession(context.agentId!)!.statusLineGiven).toBe(true)
  })
})

describe('REPL async lane limits', () => {
  test(`at most ${REPL_MAX_PENDING_EVALS} dispatched scripts per context`, async () => {
    const context = contextFor()
    for (let i = 1; i <= REPL_MAX_PENDING_EVALS; i++)
      expect((await run(sleepCode(20_000, 'x'), context, { timeout: 60_000 })).text).toBe(`(dispatched #${i})`)
    const refused = await run('1', context)
    expect(refused.data.error).toBe(
      `async REPL dispatch rejected: ${REPL_MAX_PENDING_EVALS} evals already waiting or running \u2014 wait for their settles (Poll) before dispatching more`,
    )
    expect(refused.data.asyncDispatched).toBe(true)
    expect(findReplSession(context.agentId!)?.pending.size).toBe(REPL_MAX_PENDING_EVALS)
    // Official 2.1.329: the refusal is a plain error result, not a <repl-output>.
    expect(REPLTool.mapToolResultToToolResultBlockParam(refused.data, 'toolu_current')).toEqual({
      tool_use_id: 'toolu_current',
      type: 'tool_result',
      content: `error: ${refused.data.error}`,
      is_error: true,
    })
  })

  test('the wall-clock cap stops a dispatched script', async () => {
    setReplAsyncTimingForTesting({ wallCapMs: 300 })
    const context = contextFor()
    expect((await run(sleepCode(5_000, 'never'), context, { timeout: 60_000 })).text).toBe('(dispatched #1)')
    const polled = await poll(context)
    expect(polled.text).toContain('hard wall-clock limit of 300ms')
  })

  test('Esc and backgrounding the turn stop dispatched scripts; a turn abort keeps them', async () => {
    const escContext = contextFor()
    await run(sleepCode(5_000, 'never'), escContext, { timeout: 60_000 })
    escContext.abortController.abort('user-cancel')
    const stopped = await poll(contextAfterAbort(escContext))
    // Official `qu`: a "user-cancel" stop gets the user-stop report, not `Ju()`.
    expect(stopped.text).toContain('<error>The user interrupted this script, so it stopped. STOP what you are doing')

    const bgContext = contextFor()
    await run(sleepCode(5_000, 'never'), bgContext, { timeout: 60_000 })
    bgContext.abortController.abort('background')
    expect((await poll(contextAfterAbort(bgContext))).text).toContain('<error>Error: REPL execution interrupted\nThe script was stopped partway through: statements before the stop ran. No tool call had completed.</error>')

    const turnContext = contextFor()
    await run(sleepCode(400, 'kept'), turnContext)
    turnContext.abortController.abort('turn-abort')
    expect((await poll(contextAfterAbort(turnContext))).text).toContain('<result>kept</result>')
  })

  test('a stopped dispatched script passes the abort reason to its inner calls', async () => {
    const reasons: unknown[] = []
    let entered = () => {}
    /** Resolves once a script has reached its Waiter call. */
    const waiterEntered = () =>
      new Promise<void>(resolve => {
        entered = resolve
      })
    const waiter = buildTool({
      ...(fakeRead as object),
      name: 'Waiter',
      inputSchema: z.object({}),
      call: (_input: unknown, inner: ToolUseContext) =>
        new Promise(resolve => {
          inner.abortController.signal.addEventListener('abort', () => {
            reasons.push(inner.abortController.signal.reason)
            resolve({ data: 'stopped' })
          })
          entered()
        }),
    } as unknown as Parameters<typeof buildTool>[0]) as Tool
    const between = contextFor()
    ;(between.options as unknown as { tools: Tool[] }).tools = [REPLTool, PollTool, waiter]
    const first = waiterEntered()
    expect((await run('await Waiter({})', between)).text).toBe('(dispatched #1)')
    await first
    // Esc between turns (official `kge.abort` stops the eval with "user-cancel").
    abortPendingReplEvals(findReplSession(between.agentId!)!, 'user-cancel')
    await poll(contextAfterAbort(between))

    const interrupted = contextFor()
    ;(interrupted.options as unknown as { tools: Tool[] }).tools = [REPLTool, PollTool, waiter]
    const second = waiterEntered()
    expect((await run('await Waiter({})', interrupted)).text).toBe('(dispatched #1)')
    await second
    interrupted.abortController.abort('background')
    await poll(contextAfterAbort(interrupted))
    expect(reasons).toEqual(['user-cancel', 'background'])
  })

  test('a dispatched script the user stops lists the tool calls it started', async () => {
    let entered = () => {}
    /** Resolves once the script has reached its Waiter call. */
    const waiterEntered = new Promise<void>(resolve => {
      entered = resolve
    })
    const waiter = buildTool({
      ...(fakeRead as object),
      name: 'Waiter',
      inputSchema: z.object({}),
      call: (_input: unknown, inner: ToolUseContext) =>
        new Promise(resolve => {
          inner.abortController.signal.addEventListener('abort', () => resolve({ data: 'stopped' }))
          entered()
        }),
    } as unknown as Parameters<typeof buildTool>[0]) as Tool
    const context = contextFor()
    ;(context.options as unknown as { tools: Tool[] }).tools = [REPLTool, PollTool, fakeRead, waiter]
    expect((await run(`await Read({file_path: 'a'}); await Waiter({})`, context)).text).toBe('(dispatched #1)')
    await waiterEntered
    abortPendingReplEvals(findReplSession(context.agentId!)!, 'user-cancel')
    const { text } = await poll(contextAfterAbort(context))
    expect(text).toContain(
      [
        '<error>The user interrupted this script, so it stopped. STOP what you are doing and wait for the user to tell you how to proceed.',
        'Tool calls the script started, in order:',
        '1. Read({"file_path":"a"}) finished. It returned:',
        '  contents of a',
        '2. Waiter({}) was still running when the script stopped. The script got no result, and the call may have run in part or in full.',
        'That is every tool call the script started.</error>',
      ].join('\n'),
    )
  })

  test('a user stop outside the executor wait gets the plain interrupted error', async () => {
    const context = { ...contextFor(), stoppedResultWait: undefined } as ToolUseContext
    expect((await run(`await new Promise(() => {})`, context)).text).toBe('(dispatched #1)')
    abortPendingReplEvals(findReplSession(context.agentId!)!, 'user-cancel')
    const { text } = await poll(contextAfterAbort(context))
    expect(text).toContain('<error>Error: REPL execution interrupted\nThe script was stopped partway through: statements before the stop ran. No tool call had completed.</error>')
  })

  test('a Poll wait with nothing to deliver ends in a status line', async () => {
    setPollWaitForTesting(250)
    const context = contextFor()
    await run(sleepCode(5_000, 'never'), context, { timeout: 60_000 })
    const polled = await poll(context)
    expect(polled.data).toMatchObject({ eventCount: 1, remainingWakeCount: 0 })
    expect(polled.text).toMatch(
      /\n<event nonce="[^"]+" kind="repl-status" at="[^"]+" pending="1">no output yet \u2014 1 eval pending: #1 running for \d+s \(detached: later evals run beside it\)\. Poll again to keep waiting\.<\/event>$/,
    )
  })

  test('Poll with no context, or nothing running, returns at once', async () => {
    const context = contextFor()
    expect((await poll(context)).text).toBe(NO_PENDING_EVENTS)
    await run('1', context)
    expect((await poll(context)).text).toContain('<result>1</result>')
    const started = Date.now()
    expect((await poll(context)).text).toBe(NO_PENDING_EVENTS)
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  test('a message from the user ends a Poll wait', async () => {
    const context = contextFor()
    await run(sleepCode(5_000, 'never'), context, { timeout: 60_000 })
    const waiting = poll(context)
    setTimeout(() => enqueue({ value: 'hi', mode: 'prompt', agentId: context.agentId as never }), 50)
    const started = Date.now()
    expect((await waiting).text).toBe(NO_PENDING_EVENTS)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  test('a dispatched script reports no progress: its call has already returned', async () => {
    const context = contextFor()
    const progress: unknown[] = []
    await run(`await Read({file_path: 'a'}); await Read({file_path: 'b'}); 'ok'`, context, { onProgress: p => progress.push(p) })
    expect((await poll(context)).text).toContain('<result>ok</result>')
    expect(progress).toHaveLength(0)
  })

  test('run_in_background is refused for inner shell calls', async () => {
    const context = contextFor()
    const bash = buildTool({
      ...(fakeRead as object),
      name: 'Bash',
      inputSchema: z.object({ command: z.string(), run_in_background: z.boolean().optional() }),
    } as Parameters<typeof buildTool>[0]) as Tool
    ;(context.options as unknown as { tools: Tool[] }).tools = [REPLTool, PollTool, bash]
    await run(`await Bash({command: 'ls', run_in_background: true})`, context)
    expect((await poll(context)).text).toContain('run_in_background is not available in the async REPL')
  })

  test('inner shell timeouts default to the shell max and cap at the async wall cap', async () => {
    const context = contextFor()
    const seen: unknown[] = []
    const bash = buildTool({
      ...(fakeRead as object),
      name: 'Bash',
      inputSchema: z.object({ command: z.string(), timeout: z.number().optional() }),
      validateInput: async (_input: unknown, inner: { shellWallCapMs?: number }) => {
        caps.push(inner.shellWallCapMs)
        return { result: true }
      },
      call: async (input: { timeout?: number }) => {
        seen.push(input.timeout)
        return { data: 'ok' }
      },
    } as unknown as Parameters<typeof buildTool>[0]) as Tool
    const caps: unknown[] = []
    ;(context.options as unknown as { tools: Tool[] }).tools = [REPLTool, PollTool, bash]
    await run(`await Bash({command: 'a'}); await Bash({command: 'b', timeout: 9e6}); await Bash({command: 'c', timeout: 5})`, context)
    await poll(context)
    expect(seen).toEqual([600_000, REPL_ASYNC_WALL_CAP_MS, 5])
    // Official passes shellWallCapMs to the inner call's validateInput (it lifts the leading-sleep block).
    expect(caps).toEqual([REPL_ASYNC_WALL_CAP_MS, REPL_ASYNC_WALL_CAP_MS, REPL_ASYNC_WALL_CAP_MS])
  })

  test('Poll refuses an agent without the async lane', async () => {
    const nested = contextFor()
    ;(nested.options as unknown as { spawnDepth: number }).spawnDepth = 2
    await expect(poll(nested)).rejects.toThrow(
      "Poll isn't available here and isn't needed: each REPL call you make here waits for its script to finish and returns the result.",
    )
    const nestedRun = await run(sleepCode(200, 'waited'), nested)
    expect(nestedRun.data.asyncDispatched).toBeUndefined()
  })

  test('a second Poll while one waits returns at once', async () => {
    const context = contextFor()
    await run(sleepCode(5_000, 'never'), context, { timeout: 60_000 })
    setPollWaitForTesting(300)
    const first = poll(context)
    const second = await poll(context)
    expect(second.data).toEqual({ content: NO_PENDING_EVENTS, eventCount: 0, remainingWakeCount: 0 })
    expect((await first).data.eventCount).toBe(1)
  })

  test('Poll delivers at most 20 events at a time and says how many follow', async () => {
    const context = contextFor()
    getReplSession(context.agentId!)
    const element = (id: number) => `<event kind="repl-eval" at="2026-01-01T00:00:00.000Z" eval="${id}">e${id}</event>`
    for (let id = 1; id <= POLL_EVENT_CHUNK_EVENTS + 3; id++)
      void enqueuePollEvent({ kind: 'repl-eval', element: element(id), agentId: context.agentId as never })
    const first = await poll(context)
    expect(first.data).toMatchObject({ eventCount: POLL_EVENT_CHUNK_EVENTS, remainingWakeCount: 3 })
    expect(first.text.endsWith(
      '<system>delivery chunked: 3 more queued event(s) follow in the next delivery, oldest first; nothing was dropped.</system>',
    )).toBe(true)
    const rest = await poll(context)
    expect(rest.data).toMatchObject({ eventCount: 3, remainingWakeCount: 0 })
    expect([...rest.text.matchAll(/eval="(\d+)">e\1<\/event>/g)].map(([, id]) => Number(id))).toEqual([21, 22, 23])
  })

  test('a host-side failure is an escaped failed event', () => {
    const at = new Date('2026-01-01T00:00:00.000Z')
    expect(formatReplEvalEvent(4, 12.4, 'worker <gone>', at, 'failed')).toBe(
      '<event kind="repl-eval" at="2026-01-01T00:00:00.000Z" eval="4" ms="12" status="failed">eval #4 FAILED before settling:\nworker &lt;gone&gt;</event>',
    )
  })
})

describe('outside the async lane', () => {
  for (const mode of ['default', 'acceptEdits', 'plan', 'dontAsk'] as PermissionMode[])
    test(`${mode} mode waits for the script and never dispatches`, async () => {
      const context = contextFor(mode)
      const { text, data } = await run(sleepCode(200, 'waited'), context)
      expect(text).toBe('<repl-output>\n<result>waited</result>\n</repl-output>')
      expect(data.asyncDispatched).toBeUndefined()
    })
})

describe('calls left running at script end', () => {
  const savedConcurrency = process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY
  afterEach(() => restore('CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY', savedConcurrency))

  test('the async lane says they run on, and what they then log comes as a late event (official 2.1.329)', async () => {
    const context = contextFor('bypassPermissions')
    await run(`void Read({file_path: 'slow:150'}).then(text => self.log('late:' + text)); 'ok'`, context)
    expect((await poll(context)).text).toContain(
      "status=\"settled\">\n<log>[stderr] \u26a0 1 tool call(s) still running at script end (Read) \u2014 they run on and their effects happen; what a .then(self.log) logs arrives as late output, anything else is not in this result. Do not re-issue them; await a call whose result the script needs. You will be told when they have ended. A loop left running ends at its next sleep() or timer, or when none of its calls is running.</log>\n<result>ok</result>\n</event>",
    )
    const session = findReplSession(context.agentId!)!
    expect(replLedger(session).map(row => [row.id, row.state])).toEqual([[1, 'late']])
    // running()[i].abort() can still stop the calls it left running.
    expect(session.pending.has(1)).toBe(true)
    expect((await poll(context)).text).toMatch(
      /\n<event nonce="[^"]+" kind="repl-eval" at="[^"]+" eval="1" status="late">\n<log>\[late output from eval #1 \(settled earlier\) \u2014 delivered below\.\]<\/log>\n<log>late:contents of slow:150\nThe tool calls that this script left running have ended\. Completed since it returned: Read\.<\/log>\n<\/event>$/,
    )
    expect(session.ledger.size).toBe(0)
    expect(session.pending.has(1)).toBe(false)
    expect((await poll(context)).text).toBe(NO_PENDING_EVENTS)
  })

  test.each(['x', '漢', '😀', '&'])('a late event of %s too long for the poll queue is elided, not dropped', char => {
    const text = formatReplLateEvent(1, `<${char.repeat(400_000)}tail>`)
    expect(Buffer.byteLength(text)).toBeLessThan(POLL_EVENT_REPL_EVAL_BYTES - 200)
    expect(text).toContain('chars elided')
    expect(text.endsWith('tail&gt;</log>\n</event>')).toBe(true)
  })

  test('a script whose calls had all ended has no late event', async () => {
    const context = contextFor('bypassPermissions')
    await run(`await Read({file_path: 'a'}); 'ok'`, context)
    expect((await poll(context)).text).toContain('<result>ok</result>')
    expect(findReplSession(context.agentId!)!.ledger.size).toBe(0)
    expect((await poll(context)).text).toBe(NO_PENDING_EVENTS)
  })

  test('the sync lane waits for a running call and does not start one still queued', async () => {
    process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY = '1'
    const context = contextFor('default')
    const startedAt = Date.now()
    const { text } = await run(`Read({file_path: 'slow:150'}); Read({file_path: 'queued'}); 'ok'`, context)
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(140)
    expect(text).toBe(
      "<repl-output>\n<log>[stderr] \u26a0 1 tool call(s) had not started when the script ended, and did not run: Read. Add 'await'.\n\u26a0 1 tool call(s) were still running when the script ended. They ran to their end, but the script ended before their results came: Read. Do not make them again. Add 'await' next time.</log>\n<result>ok</result>\n</repl-output>",
    )
  })

  test('the sync lane refuses a call made after the script ended', async () => {
    const context = contextFor('default')
    // The chain's call comes after the script's end, while the end waits for the running Read.
    await run(
      `Read({file_path: 'slow:150'}); globalThis.later = (async () => { for (let i = 0; i < 1000; i++) await null; return Read({file_path: 'x'}) })(); 'ok'`,
      context,
    )
    expect((await run('await later', context)).text).toContain(
      "This tool call did not run. The piece of code that it belongs to had already finished, and a timer or promise that finished code leaves running can't make tool calls.",
    )
  })
})

describe('async-lane prompt', () => {
  const fakeBash = buildTool({
    name: 'Bash',
    inputSchema: z.object({ command: z.string(), run_in_background: z.boolean().optional() }),
    maxResultSizeChars: Infinity,
    isConcurrencySafe: () => true,
    description: async () => 'Bash fake',
    prompt: async () => 'Bash fake prompt',
    renderToolUseMessage: () => null,
    call: async () => ({ data: '' }),
    mapToolResultToToolResultBlockParam: (data: unknown, id: string) => ({ type: 'tool_result', tool_use_id: id, content: String(data) }),
  } as Parameters<typeof buildTool>[0]) as Tool
  const promptFor = (mode: PermissionMode) =>
    getReplPrompt([REPLTool, PollTool, fakeRead, fakeBash], { ...getEmptyToolPermissionContext(), mode })
  afterAll(() => resetCodeModeGateForTesting())

  test('a session launched in auto or bypassPermissions gets the async text and the mode-change note, in every mode', () => {
    resetCodeModeGateForTesting()
    noteReplLaunchPermissionMode('auto')
    for (const mode of ['default', 'bypassPermissions'] as PermissionMode[]) {
      const prompt = promptFor(mode)
      expect(prompt).toContain('Your two tools are `REPL` and `Poll`; there are no other tools.')
      expect(prompt).toContain('A `REPL` call only dispatches its script and returns `(dispatched #N)` at once.')
      expect(prompt).toContain('comes back in the `Poll` result of your reply')
      expect(prompt).toContain('The user can change the permission mode at any time.')
      expect(prompt).not.toContain("A call's result is a `<repl-output>` element")
      expect(prompt).toContain("\nHow output arrives: after your reply's tool calls, if a script you sent in it is still running")
      expect(prompt).toContain('declare function running(): {\n    id: number;')
      expect(prompt).toContain('    abort(): true;\n}[];\n')
      expect(prompt).toContain('A command with no timeout of its own is awaited for up to 600000 ms; give it a longer one (at most 7200000 ms)')
      expect(prompt).not.toContain('Timeouts cap at 600000 ms')
      // Official Vl: with Poll in the list, interface Tools drops run_in_background from the shell tools.
      expect(prompt).toContain('Bash(input: {')
      expect(prompt).not.toContain('run_in_background')
    }
  })

  test('a session launched in another mode gets the sync text, even after a switch to auto', () => {
    resetCodeModeGateForTesting()
    noteReplLaunchPermissionMode('default')
    for (const mode of ['default', 'auto'] as PermissionMode[]) {
      const prompt = promptFor(mode)
      expect(prompt).toContain('Your one tool is `REPL`; there are no other tools.')
      expect(prompt).toContain("\nA call's result is a `<repl-output>` element: `<log>` lines, then the `<result>` (or `<error>`).\n")
      expect(prompt).not.toContain('dispatched #')
      expect(prompt).not.toContain('The user can change the permission mode at any time.')
      expect(prompt).toContain('A script is stopped 600000 ms after it starts, counting the time spent waiting on permission prompts')
      expect(prompt).not.toContain('Timeouts cap at 600000 ms')
      expect(prompt).toContain('run_in_background')
    }
  })

  test('the MCP line names up to 40 servers', () => {
    resetCodeModeGateForTesting()
    noteReplLaunchPermissionMode('default')
    const mcp = Array.from({ length: 41 }, (_, i) => ({
      ...fakeRead,
      name: `mcp__s${i}__t`,
      isMcp: true,
      mcpInfo: { serverName: `s${i}`, toolName: 't' },
    }))
    const prompt = getReplPrompt([REPLTool, PollTool, fakeRead, ...mcp], { ...getEmptyToolPermissionContext(), mode: 'default' })
    expect(prompt).toContain('s38, s39 and 1 more. Find a tool with `searchTools`')
  })

  test('Code Mode drops unsandboxedRetry from ShellOutput in both lanes', () => {
    for (const launch of ['default', 'auto'] as PermissionMode[]) {
      resetCodeModeGateForTesting()
      noteReplLaunchPermissionMode(launch)
      const prompt = promptFor('default')
      expect(prompt).not.toContain('unsandboxedRetry')
      expect(prompt).not.toContain('the sandbox blocked the command')
      expect(prompt).toMatch(/ {4}error\?: string;\n {4}note\?: string;\n\}\n/)
    }
  })
})

/** The next turn's context: the same thread, a fresh abort controller. */
function contextAfterAbort(context: ToolUseContext): ToolUseContext {
  return { ...context, abortController: new AbortController() }
}

describe('a dispatched script as a background task (official 2.1.325 registerScriptTask)', () => {
  /** An interactive main-thread context whose tasks land in a real AppState. */
  function interactiveContext() {
    let state: AppState = { ...getDefaultAppState(), toolPermissionContext: { ...getEmptyToolPermissionContext(), mode: 'bypassPermissions' } }
    const base = mainContext()
    const context = {
      ...base,
      options: { ...base.options, isNonInteractiveSession: false },
      getAppState: () => state,
      setAppState: (f: (prev: AppState) => AppState) => void (state = f(state)),
    } as unknown as ToolUseContext
    const scripts = () => Object.values(state.tasks).filter((task): task is ScriptTaskState => task.type === 'local_script')
    return { context, scripts }
  }
  const dispatch = (code: string, context: ToolUseContext) =>
    REPLTool.call({ code, description: 'Run the slow build' }, context, allow, undefined as never, undefined as never)

  test('it runs as a task labelled with the description and completes when the script ends', async () => {
    const { context, scripts } = interactiveContext()
    await dispatch(sleepCode(100, 'built'), context)
    expect(scripts()).toMatchObject([{ status: 'running', description: 'Run the slow build', toolUseId: 'toolu_current' }])
    await until(() => scripts()[0]?.status === 'completed')
    expect(scripts()).toMatchObject([{ status: 'completed', notified: true }])
  })

  test('stopping the script kills the task, and stopping the task stops the script', async () => {
    const { context, scripts } = interactiveContext()
    await dispatch(sleepCode(5_000, 'never'), context)
    await calling()
    abortPendingReplEvals(getReplSession(MAIN_REPL_SESSION), 'user-cancel')
    expect(scripts()).toMatchObject([{ status: 'killed' }])

    await dispatch(sleepCode(5_000, 'never'), context)
    await calling()
    const running = scripts().find(task => task.status === 'running')!
    const { ScriptTask } = await import('../../tasks/ScriptTask/ScriptTask.js')
    await ScriptTask.kill(running.id, context.setAppState)
    expect(scripts().find(task => task.id === running.id)!.status).toBe('killed')
    await until(() => findReplSession(MAIN_REPL_SESSION)?.ledger.size === 0)
    expect(findReplSession(MAIN_REPL_SESSION)!.ledger.size).toBe(0)
  })

  test('a conversation reset stops the script with its running, queued and permission-pending calls', async () => {
    const { context, scripts } = interactiveContext()
    const entered: string[] = []
    const stopped: string[] = []
    const waiter = buildTool({
      ...(fakeRead as object),
      name: 'Waiter',
      inputSchema: z.object({ id: z.string() }),
      call: ({ id }: { id: string }, inner: ToolUseContext) =>
        new Promise(resolve => {
          entered.push(id)
          inner.abortController.signal.addEventListener('abort', () => stopped.push(id))
          setTimeout(() => resolve({ data: id }), 150)
        }),
    } as unknown as Parameters<typeof buildTool>[0]) as Tool
    ;(context.options as unknown as { tools: Tool[] }).tools = [REPLTool, PollTool, waiter]
    const concurrency = process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY
    process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY = '1'
    try {
      await dispatch("await Promise.all([Waiter({ id: 'running' }), Waiter({ id: 'queued' })])", context)
      await until(() => entered.length > 0)
      await calling()
      expect(entered).toEqual(['running'])
      resetMainReplSession()
      expect(stopped).toEqual(['running'])
      expect(scripts()).toMatchObject([{ status: 'killed' }])
      await new Promise(r => setTimeout(r, 300))
      expect(entered).toEqual(['running'])
      expect(scripts()).toMatchObject([{ status: 'killed' }])
    } finally {
      if (concurrency === undefined) delete process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY
      else process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY = concurrency
    }

    // A call waiting on its permission prompt is withdrawn with the script.
    let asking: AbortSignal | undefined
    const prompt: CanUseToolFn = (_tool, _input, inner) =>
      new Promise(resolve => {
        asking = inner.abortController.signal
        asking.addEventListener('abort', () => resolve({ behavior: 'deny', message: 'withdrawn', decisionReason: { type: 'other', reason: 'withdrawn' } }))
      })
    await REPLTool.call({ code: "await Waiter({ id: 'asked' })" }, context, prompt, undefined as never, undefined as never)
    await until(() => asking !== undefined)
    expect(asking?.aborted).toBe(false)
    resetMainReplSession()
    expect(asking?.aborted).toBe(true)
    await new Promise(r => setTimeout(r, 50))
    expect(entered).toEqual(['running'])
  })

  test('a non-interactive session registers no task', async () => {
    const { context, scripts } = interactiveContext()
    await dispatch('1', { ...context, options: { ...context.options, isNonInteractiveSession: true } } as ToolUseContext)
    expect(scripts()).toEqual([])
  })
})
