import { describe, expect, it } from 'bun:test'
import type { ProjectTask } from './api'
import {
  agentInputs,
  canMessage,
  coordinatorApprovals,
  coordinatorTaskNotes,
  messageTarget,
  notesByItem,
  taskElapsed,
  taskMeta,
  taskModel,
  taskNoteText,
  withApprovals,
  workerItems,
  finishCoordinatorOpen,
  workerTaskNotes,
  workspaceTreeScope,
} from './projects'
import { type Approval, type Item, initialState, mergeTaskNotes, reduce } from './protocol'

const sys = (subtype: string, rest: Record<string, unknown>) => ({ type: 'system', subtype, session_id: 's', uuid: 'u', ...rest })

const assistant = (id: string, content: unknown[]) => ({
  type: 'assistant',
  message: { id, role: 'assistant', model: 'claude-opus-5-5', content },
})

const row = (patch: Partial<ProjectTask>): ProjectTask => ({
  id: 'a',
  session_id: 's',
  agent_id: 'a',
  tool_use_id: null,
  title: 'Alpha',
  brief: 'Do alpha',
  subagent_type: 'worker',
  model: null,
  effort: null,
  worktree: null,
  state: 'running',
  stop_reason: null,
  error: null,
  summary: null,
  tokens: 6800,
  tool_uses: 2,
  duration_ms: 41_000,
  last_tool: 'WebFetch',
  approval_id: null,
  created_at: 0,
  started_at: 1_000,
  finished_at: null,
  reviewed_at: null,
  ...patch,
})

describe('project tasks', () => {
  it('shows a project worker ending on the coordinator and its internal endings only on their owners', () => {
    const started = (id: string, task_type: string, spawn_depth?: number, parent_task_id?: string) =>
      sys('task_started', { task_id: id, run_id: `run-${id}`, tool_use_id: `toolu_${id}`, description: id, task_type, spawn_depth, parent_task_id })
    const ended = (id: string, status: string, extra: Record<string, unknown> = {}) =>
      sys('task_notification', { uuid: `end-${id}`, run_id: `run-${id}`, task_id: id, tool_use_id: `toolu_${id}`, status, ...extra })
    const log = (id: string, status: string) => ({
      type: 'user', isReplay: true, uuid: `log-${id}`,
      message: { content: `<task-notification><task-id>${id}</task-id><tool-use-id>toolu_${id}</tool-use-id><status>${status}</status></task-notification>` },
    })
    const ids = (notes: { taskId: string; status: string }[]) => notes.map(n => [n.taskId, n.status])
    const worker = 'file-tree-worker'
    const completed = ended('narrow-check', 'completed')
    const stopped = ended('mock-preparation', 'stopped')
    const frames = [
      started(worker, 'local_agent', 1),
      started('other-worker', 'local_agent', 1),
      started('narrow-check', 'local_agent', 2, worker),
      started('mock-preparation', 'local_bash', undefined, worker),
      completed, stopped, ended(worker, 'completed'), completed,
      ended('orphan', 'completed'),
      ended('other-check', 'completed', { parent_task_id: 'other-worker' }),
      ended('deeper-check', 'completed', { parent_task_id: 'narrow-check' }),
    ]
    const chat = frames.reduce(reduce, initialState)
    expect(ids(coordinatorTaskNotes(chat))).toEqual([[worker, 'completed']])
    const history = [assistant('owner-reply', []), log('narrow-check', 'completed')].reduce(reduce, initialState)
    expect(ids(workerTaskNotes(chat, worker, history))).toEqual([
      ['narrow-check', 'completed'], ['mock-preparation', 'stopped'],
    ])
    expect(ids(workerTaskNotes(chat, 'other-worker', initialState))).toEqual([['other-check', 'completed']])
    expect(ids(workerTaskNotes(chat, 'narrow-check', initialState))).toEqual([['deeper-check', 'completed']])
    expect(ids(coordinatorTaskNotes(reduce(chat, log('narrow-check', 'completed'))))).toEqual([
      ['narrow-check', 'completed'], [worker, 'completed'],
    ])
    const fallback = ended('fallback', 'stopped', { parent_task_id: worker, notification_to_main: true })
    const withFallback = reduce(chat, fallback)
    expect(ids(coordinatorTaskNotes(withFallback))).toEqual([[worker, 'completed'], ['fallback', 'stopped']])
    expect(ids(workerTaskNotes(withFallback, worker, history))).toEqual([
      ['narrow-check', 'completed'], ['mock-preparation', 'stopped'],
    ])
    const replayed = [log('fallback', 'killed'), ...frames, fallback, fallback].reduce(reduce, initialState)
    expect(ids(coordinatorTaskNotes(replayed))).toEqual([['fallback', 'killed'], [worker, 'completed']])
  })

  it('binds each ending to its own run, not the latest task owner or status', () => {
    const start = (run_id: string, parent_task_id?: string) => sys('task_started', {
      task_id: 'shared', run_id, parent_task_id, task_type: 'local_agent', spawn_depth: parent_task_id ? 2 : 1,
    })
    const end = (run_id: string, parent_task_id?: string) => sys('task_notification', {
      task_id: 'shared', tool_use_id: `tool-${run_id}`, status: 'completed', run_id, parent_task_id,
    })
    const fold = (...frames: unknown[]) => frames.reduce(reduce, initialState)
    const first = end('shared-run-1', 'a')
    const second = end('shared-run-2', 'b')
    const noteRuns = (chat: ReturnType<typeof fold>, owner: string) => workerTaskNotes(chat, owner, initialState).map(n => n.runId)
    const resumed = fold(start('shared-run-1', 'a'), first, second, second)
    expect(noteRuns(resumed, 'a')).toEqual(['shared-run-1'])
    expect(noteRuns(resumed, 'b')).toEqual(['shared-run-2'])
    expect(coordinatorTaskNotes(resumed)).toEqual([])

    const late = fold(end('shared-run-1'), start('shared-run-1'))
    expect(coordinatorTaskNotes(late).map(n => n.runId)).toEqual(['shared-run-1'])
    expect(late.tasks.shared?.status).toBe('completed')
    const inFlight = fold(start('shared-run-1', 'a'), start('shared-run-2', 'b'), end('shared-run-1'))
    expect(noteRuns(inFlight, 'a')).toEqual(['shared-run-1'])
    expect(noteRuns(inFlight, 'b')).toEqual([])
    expect(inFlight.tasks.shared?.status).toBe('running')
    const unknown = fold(start('shared-run-1', 'a'), end('shared-run-2'))
    expect(noteRuns(unknown, 'a')).toEqual([])
    expect(coordinatorTaskNotes(unknown)).toEqual([])
  })

  it('promotes a late main report once, without consuming an ambiguous unrelated run', () => {
    const end = (run_id: string, parent_task_id: string, tool_use_id = 'tool-shared') => sys('task_notification', {
      task_id: 'shared', run_id, parent_task_id, tool_use_id, status: 'stopped', usage: { duration_ms: 42 },
    })
    const log = (uuid: string, tool = 'tool-shared') => ({ type: 'user', uuid, isReplay: true,
      message: { content: `<task-notification><task-id>shared</task-id><tool-use-id>${tool}</tool-use-id><status>killed</status><usage><duration_ms>42</duration_ms></usage></task-notification>` },
    })
    const fold = (...frames: unknown[]) => frames.reduce(reduce, initialState)
    const first = end('first', 'a')
    const firstHistory = fold(log('worker-log'))
    const mainLog = log('main-log')
    const before = fold(first)
    expect(workerTaskNotes(before, 'a', firstHistory)).toHaveLength(1)
    const after = fold(first, mainLog, first)
    expect(coordinatorTaskNotes(after).map(n => n.runId)).toEqual(['first'])
    expect(workerTaskNotes(after, 'a', firstHistory)).toEqual([])
    expect(workerTaskNotes(after, 'a', initialState)).toEqual([])
    const distinct = fold(first, mainLog, end('second', 'b', 'tool-other'))
    expect(workerTaskNotes(distinct, 'a', firstHistory)).toEqual([])
    expect(workerTaskNotes(distinct, 'b', fold(log('b-log', 'tool-other')))).toHaveLength(1)
    const ambiguous = fold(mainLog, first, end('second', 'b'))
    expect(coordinatorTaskNotes(ambiguous)).toHaveLength(1)
    expect(workerTaskNotes(ambiguous, 'a', initialState).map(n => n.runId)).toEqual(['first'])
    expect(workerTaskNotes(ambiguous, 'b', initialState).map(n => n.runId)).toEqual(['second'])
    const direct = fold(mainLog, { ...first, parent_task_id: null }, { ...end('second', 'b'), parent_task_id: null })
    expect(coordinatorTaskNotes(direct).map(n => n.runId)).toEqual(['first', 'second'])
  })

  it('uses a project row only to corroborate a matching legacy run with no depth', () => {
    const started = (run_id: string, parent_task_id?: string) => sys('task_started', {
      task_id: 'worker', task_type: 'local_agent', run_id, tool_use_id: 'launch-tool', parent_task_id,
    })
    const ended = (run_id: string | undefined, parent_task_id?: string | null) => sys('task_notification', {
      uuid: `end-${run_id}`, task_id: 'worker', run_id, tool_use_id: 'launch-tool', parent_task_id, status: 'completed',
    })
    const projectRows = [row({ id: 'worker', agent_id: 'worker', tool_use_id: 'launch-tool' })]
    const legacy = [started('one'), ended('one')].reduce(reduce, initialState)
    expect(coordinatorTaskNotes(legacy)).toEqual([])
    expect(coordinatorTaskNotes(legacy, projectRows).map(n => n.runId)).toEqual(['one'])
    const unknown = [started('one'), ended(undefined), ended('two')].reduce(reduce, initialState)
    expect(coordinatorTaskNotes(unknown, projectRows)).toEqual([])
    const scoped = [started('one'), ended('one', 'owner')].reduce(reduce, initialState)
    expect(coordinatorTaskNotes(scoped, projectRows)).toEqual([])
    expect(workerTaskNotes(scoped, 'owner', initialState)).toHaveLength(1)
    expect(coordinatorTaskNotes(reduce(initialState, ended('main', null)))).toHaveLength(1)
  })

  it('correlates transcript and SDK copies by run when a worker resumes without a tool call', () => {
    const end = (run_id: string, parent_task_id: string | null) => sys('task_notification', {
      task_id: 'worker', status: 'completed', run_id, parent_task_id,
    })
    const log = (run: string, uuid: string) => ({ type: 'user', isReplay: true, uuid, message: {
      content: `<task-notification><task-id>worker</task-id><run-id>${run}</run-id><status>completed</status></task-notification>`,
    } })
    const fold = (...frames: unknown[]) => frames.reduce(reduce, initialState)
    const direct = end('direct-run', null)
    const directLog = log('direct-run', 'main-direct')
    const owned = end('owned-run', 'owner')
    const ownedLog = log('owned-run', 'worker-owned')
    const ownedHistory = fold(ownedLog)
    for (const chat of [fold(direct, directLog, owned), fold(owned, directLog, direct)]) {
      expect(coordinatorTaskNotes(chat).map(note => note.runId)).toEqual(['direct-run'])
      expect(workerTaskNotes(chat, 'owner', ownedHistory).map(note => note.runId)).toEqual(['owned-run'])
    }
    const rerouted = log('owned-run', 'main-rerouted')
    for (const chat of [fold(owned, rerouted), fold(rerouted, owned), fold(rerouted, log('owned-run', 'main-replayed'))]) {
      expect(coordinatorTaskNotes(chat).map(note => note.runId)).toEqual(['owned-run'])
      expect(workerTaskNotes(chat, 'owner', ownedHistory)).toEqual([])
    }
  })

  it('notes each task that ends after the item last shown, and reads the Agent call input', () => {
    let state = reduce(
      initialState,
      assistant('m1', [
        { type: 'text', text: 'Two tasks.' },
        { type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { description: 'Alpha', prompt: 'Do alpha', model: 'haiku' } },
        { type: 'tool_use', id: 'toolu_b', name: 'Agent', input: { description: 'Beta', prompt: 'Do beta' } },
      ]),
    )
    for (const [id, tool, description] of [['a', 'toolu_a', 'Alpha'], ['b', 'toolu_b', 'Beta']]) {
      state = reduce(state, sys('task_started', { task_id: id, tool_use_id: tool, description, task_type: 'local_agent', spawn_depth: 1 }))
    }
    state = reduce(state, sys('task_notification', { task_id: 'a', status: 'completed', summary: 'done a', usage: { total_tokens: 8100, duration_ms: 95_000 } }))
    // Replayed on reattach: no second note.
    state = reduce(state, sys('task_notification', { task_id: 'a', status: 'completed', summary: 'done a' }))
    state = reduce(state, assistant('m2', [{ type: 'text', text: 'Alpha is done.' }]))
    state = reduce(state, sys('task_notification', { task_id: 'b', status: 'killed' }))

    expect(state.taskNotes).toEqual([
      { taskId: 'a', status: 'completed', afterId: 'm1', n: 1, durationMs: 95_000 },
      { taskId: 'b', status: 'killed', afterId: 'm2', n: 1 },
    ])
    expect(taskNoteText(state.taskNotes[0]!, state.tasks.a)).toEqual({ key: 'taskFinishedNote', vars: { title: 'Alpha', time: '1m35s' } })
    expect(taskNoteText(state.taskNotes[1]!, state.tasks.b)).toEqual({ key: 'taskStoppedNote', vars: { title: 'Beta' } })
    expect(taskNoteText({ taskId: 'x', status: 'failed', n: 1 }, undefined).key).toBe('taskFailedNote')
    expect(agentInputs(state.items).get('toolu_a')).toEqual({ description: 'Alpha', prompt: 'Do alpha', model: 'haiku' })
    const byItem = notesByItem(state.taskNotes, state.items)
    expect(byItem.get('m1')?.map(n => n.taskId)).toEqual(['a'])
    expect(notesByItem([{ taskId: 'z', status: 'completed', afterId: 'gone', n: 1 }], state.items).get('')).toHaveLength(1)
  })

  it('reads the description of an Agent call whose input is still streaming', () => {
    const item = (input: string) => ({ kind: 'assistant', id: 'm1', blocks: [{ kind: 'tool', id: 'toolu_s', name: 'Agent', input }] }) as unknown as Item
    expect(agentInputs([item('{"description": "Create \\"hello\\" file", "prompt": "Wr')]).get('toolu_s')).toEqual({ description: 'Create "hello" file' })
    // Not whole yet: nothing to show.
    expect(agentInputs([item('{"description": "Creat')]).get('toolu_s')).toBeUndefined()
  })

  it('finds whom a SendMessage call addressed, by agent id or by the name its Agent call gave it', () => {
    const state = reduce(
      initialState,
      assistant('m1', [{ type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { description: 'Alpha', prompt: 'p', name: 'alpha' } }]),
    )
    const inputs = agentInputs(state.items)
    expect(messageTarget(JSON.stringify({ to: 'alpha', message: 'hi' }), inputs)).toEqual({ to: 'alpha', toolUseId: 'toolu_a' })
    expect(messageTarget(JSON.stringify({ to: 'a5f4', message: 'hi' }), inputs)).toEqual({ to: 'a5f4' })
    expect(messageTarget('{"to": "al', inputs)).toBeUndefined()
    expect(messageTarget(JSON.stringify({ message: 'hi' }), inputs)).toBeUndefined()
  })

  it('notes a resumed task each time it ends, and after a reload where the coordinator read each ending', () => {
    const notification = (uuid: string, status: string, ms: number) => ({
      type: 'user',
      isReplay: true,
      uuid,
      message: {
        role: 'user',
        content: `<task-notification>\n<task-id>a</task-id>\n<status>${status}</status>\n<summary>x</summary>\n<usage><duration_ms>${ms}</duration_ms></usage>\n</task-notification>`,
      },
    })
    const started = sys('task_started', { task_id: 'a', description: 'Alpha', task_type: 'local_agent', spawn_depth: 1, uuid: 's1' })
    const failed = sys('task_notification', { task_id: 'a', status: 'failed', uuid: 'n1' })
    const resumed = sys('task_started', { task_id: 'a', description: 'Alpha', task_type: 'local_agent', spawn_depth: 1, uuid: 's2' })
    const done = sys('task_notification', { task_id: 'a', status: 'completed', uuid: 'n2' })

    // Live: both endings, each once, though the first is seen twice.
    let live = reduce(initialState, assistant('m1', [{ type: 'text', text: 'Go.' }]))
    for (const line of [started, failed, failed, resumed]) live = reduce(live, line)
    live = reduce(live, assistant('m2', [{ type: 'text', text: 'Retrying.' }]))
    live = reduce(live, done)
    expect(live.taskNotes.map(n => [n.status, n.afterId, n.n])).toEqual([
      ['failed', 'm1', 1],
      ['completed', 'm2', 2],
    ])

    // Reload: the transcript places both, the replayed task lines add nothing.
    let loaded = reduce(initialState, assistant('m1', [{ type: 'text', text: 'Go.' }]))
    loaded = reduce(loaded, notification('u1', 'failed', 10))
    loaded = reduce(loaded, assistant('m2', [{ type: 'text', text: 'Retrying.' }]))
    loaded = reduce(loaded, notification('u2', 'completed', 95_000))
    loaded = reduce(loaded, assistant('m3', [{ type: 'text', text: 'Done.' }]))
    for (const line of [started, failed, resumed, done]) loaded = reduce(loaded, line)
    expect(loaded.items.map(i => i.id)).toEqual(['m1', 'm2', 'm3'])
    expect(mergeTaskNotes(loaded.taskNotes).map(n => [n.status, n.afterId, n.n])).toEqual([
      ['failed', 'm1', 1],
      ['completed', 'm2', 2],
    ])
    expect(taskNoteText(mergeTaskNotes(loaded.taskNotes)[1]!, undefined).vars.time).toBe('1m35s')

    // A resumed session replays only the endings since it restarted; a new ending still shows.
    const usage = (ms: number) => ({ total_tokens: 1, tool_uses: 0, duration_ms: ms })
    let restarted = reduce(initialState, assistant('m1', [{ type: 'text', text: 'Go.' }]))
    restarted = reduce(restarted, notification('u1', 'failed', 10))
    restarted = reduce(restarted, assistant('m2', [{ type: 'text', text: 'Retrying.' }]))
    restarted = reduce(restarted, notification('u2', 'completed', 95_000))
    for (const line of [resumed, sys('task_notification', { task_id: 'a', status: 'completed', usage: usage(95_000), uuid: 'n2' })]) restarted = reduce(restarted, line)
    restarted = reduce(restarted, sys('task_started', { task_id: 'a', description: 'Alpha', task_type: 'local_agent', spawn_depth: 1, uuid: 's3' }))
    restarted = reduce(restarted, assistant('m3', [{ type: 'text', text: 'Again.' }]))
    restarted = reduce(restarted, sys('task_notification', { task_id: 'a', status: 'completed', usage: usage(150_000), uuid: 'n3' }))
    expect(mergeTaskNotes(restarted.taskNotes).map(n => [n.status, n.afterId])).toEqual([
      ['failed', 'm1'],
      ['completed', 'm2'],
      ['completed', 'm3'],
    ])
  })

  it('notes no ending while an agent only waits on its own background work', () => {
    const waitingSummary = 'Agent "Alpha" is waiting on its own background work'
    let live = reduce(initialState, assistant('m1', [{ type: 'text', text: 'Go.' }]))
    live = reduce(live, sys('task_started', { task_id: 'a', description: 'Alpha', task_type: 'local_agent', spawn_depth: 1, uuid: 's1' }))
    live = reduce(live, sys('task_notification', { task_id: 'a', status: 'completed', waiting: true, summary: waitingSummary, uuid: 'n1' }))
    expect(live.tasks.a?.status).toBe('running')
    live = reduce(live, sys('task_notification', { task_id: 'a', status: 'completed', summary: 'done', uuid: 'n2' }))
    expect(live.taskNotes.map(n => [n.status, n.n])).toEqual([['completed', 1]])

    const notification = (uuid: string, summary: string) => ({
      type: 'user',
      isReplay: true,
      uuid,
      message: { role: 'user', content: `<task-notification>\n<task-id>a</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>` },
    })
    let loaded = reduce(initialState, assistant('m1', [{ type: 'text', text: 'Go.' }]))
    loaded = reduce(loaded, notification('u1', waitingSummary))
    loaded = reduce(loaded, assistant('m2', [{ type: 'text', text: 'Waiting.' }]))
    loaded = reduce(loaded, notification('u2', 'Agent "Alpha" finished'))
    expect(mergeTaskNotes(loaded.taskNotes).map(n => [n.afterId, n.n])).toEqual([['m2', 1]])
  })

  it('formats a card meta line, with the running clock and the tool only while running', () => {
    const task = row({})
    expect(taskMeta(task, 'Opus 5.5', 30_000)).toBe('Opus 5.5 · 41s · 6.8k tok · WebFetch')
    // No progress yet: the clock since the run started.
    expect(taskElapsed(row({ duration_ms: 0 }), 96_000)).toBe(95_000)
    expect(taskMeta(row({ duration_ms: 0, tokens: 0 }), undefined, 96_000)).toBe('1m35s · WebFetch')
    expect(taskMeta(row({ state: 'review' }), undefined, 999_000)).toBe('41s · 6.8k tok')
    expect(taskMeta(row({ state: 'review', tokens: 15 }), undefined, 999_000)).toBe('41s · 15 tok')
    expect(taskMeta(row({ state: 'review', tokens: 42_000 }), undefined, 999_000)).toBe('41s · 42k tok')
  })

  it('blocks a task whose worker asks here, picks its model and keeps a user-stopped task stopped', () => {
    const approval: Approval = { requestId: 'r', toolName: 'Bash', input: {}, suggestions: [], agentId: 'a' }
    expect(withApprovals([row({}), row({ id: 'b' })], [approval]).map(r => r.state)).toEqual(['blocked', 'running'])
    expect(taskModel(row({ model: 'sonnet' }), { model: 'haiku' }, 'opus', 'claude-x')).toBe('sonnet')
    expect(taskModel(row({}), { model: 'haiku' }, 'opus', 'claude-x')).toBe('haiku')
    expect(taskModel(row({}), undefined, 'opus', 'claude-x')).toBe('opus')
    expect(taskModel(row({}), undefined, null, 'claude-x')).toBe('claude-x')
    expect(canMessage(row({ state: 'stopped', stop_reason: 'user' }))).toBe(false)
    expect(canMessage(row({ state: 'stopped', stop_reason: 'restart' }))).toBe(true)
    expect(canMessage(row({ state: 'done' }))).toBe(true)
  })

  it('leaves a teammate\'s approval, which no task answers, to the coordinator', () => {
    const ask = (agentId?: string): Approval => ({ requestId: agentId ?? 'own', toolName: 'Bash', input: {}, suggestions: [], ...(agentId && { agentId }) })
    const approvals = [ask(), ask('a'), ask('alice@session-1')]
    expect(coordinatorApprovals([row({})], approvals).map(a => a.requestId)).toEqual(['own', 'alice@session-1'])
  })

  it('drops the worker\'s first prompt, which the task shows as its brief', () => {
    let state = reduce(initialState, { type: 'user', isReplay: true, uuid: 'u1', message: { role: 'user', content: 'Do alpha' } })
    state = reduce(state, assistant('m1', [{ type: 'text', text: 'On it.' }]))
    state = reduce(state, { type: 'user', isReplay: true, uuid: 'u2', message: { role: 'user', content: 'and more' } })
    expect(workerItems(state.items, 'Do alpha').map(i => i.kind)).toEqual(['assistant', 'user'])
    expect(workerItems(state.items, 'Other').map(i => i.kind)).toEqual(['user', 'assistant', 'user'])
  })
})


it('does not commit delayed coordinator success or error after navigation supersedes it', async () => {
  for (const outcome of ['success', 'error'] as const) {
    const opening = Promise.withResolvers<string>()
    const projectA = {}
    let current = projectA
    let view: string | null = null
    let project: string | undefined = 'a'
    let notice: unknown
    const attached: string[] = []
    const run = finishCoordinatorOpen(() => current === projectA, {
      open: () => opening.promise,
      select: id => { view = id },
      prepare: async () => {},
      attach: async id => { attached.push(id) },
      fail: err => { view = null; notice = err },
    })
    current = {}
    if (outcome === 'success') {
      project = 'b'
      opening.resolve('coordinator-a')
    } else {
      project = undefined
      view = 'ordinary-chat'
      opening.reject(new Error('old coordinator failed'))
    }
    await run
    expect(notice).toBeUndefined()
    expect(attached).toEqual([])
    expect(workspaceTreeScope(project, view)).toEqual(outcome === 'success'
      ? { kind: 'project', id: 'b' }
      : { kind: 'session', id: 'ordinary-chat' })
  }
})

it('drops late preparation and retains the explicitly selected coordinator on current attachment failure', async () => {
  const preparing = Promise.withResolvers<void>()
  const selected = Promise.withResolvers<void>()
  let current = true
  let view: string | null = null
  const attached: string[] = []
  const errors: unknown[] = []
  const fail = (err: unknown) => { errors.push(err) }
  const a = finishCoordinatorOpen(() => current, {
    open: async () => 'coordinator-a',
    select: id => { view = id; selected.resolve() },
    prepare: () => preparing.promise,
    attach: async id => { attached.push(id) },
    fail,
  })
  await selected.promise
  current = false
  view = 'cold-chat'
  preparing.resolve()
  await a
  expect(attached).toEqual([])
  expect(workspaceTreeScope(undefined, view)).toEqual({ kind: 'session', id: 'cold-chat' })
  await finishCoordinatorOpen(() => true, {
    open: async () => 'cold-coordinator',
    select: id => { view = id },
    prepare: async () => {},
    attach: async () => { throw new Error('disconnected') },
    fail,
  })
  expect(errors).toHaveLength(1)
  expect(workspaceTreeScope('b', view)).toEqual({ kind: 'session', id: 'cold-coordinator' })
})
