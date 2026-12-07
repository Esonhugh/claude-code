import { afterEach, beforeEach, expect, test } from 'bun:test'
import { getIsNonInteractiveSession, setIsInteractive } from '../../bootstrap/state.js'
import { onChangeAppState } from '../../state/onChangeAppState.js'
import { getDefaultAppState, type AppState } from '../../state/AppStateStore.js'
import type { TaskState } from '../../tasks/types.js'
import { drainSdkEvents } from '../sdkEventQueue.js'
import { registerTask, updateTaskState } from './framework.js'

let state: AppState
const wasInteractive = !getIsNonInteractiveSession()
const setAppState = (updater: (prev: AppState) => AppState) => {
  const oldState = state
  state = updater(state)
  if (state !== oldState) onChangeAppState({ newState: state, oldState })
}

const agentTask = {
  id: 'a1',
  type: 'local_agent',
  status: 'running',
  description: 'probe',
  agentType: 'probe-agent',
  toolUseId: 'toolu_1',
  isBackgrounded: true,
  spawnDepth: 1,
  startTime: 1,
  outputFile: '',
  outputOffset: 0,
  notified: false,
} as unknown as TaskState

beforeEach(() => {
  setIsInteractive(false)
  state = getDefaultAppState()
  drainSdkEvents()
})
afterEach(() => {
  drainSdkEvents()
  setIsInteractive(wasInteractive)
})

const events = () =>
  drainSdkEvents().map(({ uuid: _uuid, session_id: _session, ...event }) => event)

test('a background agent reports task_started, task_updated and background_tasks_changed', () => {
  registerTask(agentTask, setAppState)
  const started = events()
  const runId = (started[1] as { run_id?: string }).run_id
  expect(runId).toMatch(/^[0-9a-z]{9}-[0-9a-f]{8}$/)
  expect(started).toEqual([
    {
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'a1', run_id: runId, task_type: 'local_agent', subagent_type: 'probe-agent', description: 'probe' }],
    },
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 'a1',
      run_id: runId,
      tool_use_id: 'toolu_1',
      description: 'probe',
      subagent_type: 'probe-agent',
      is_backgrounded: true,
      spawn_depth: 1,
      task_type: 'local_agent',
      workflow_name: undefined,
      prompt: undefined,
    },
  ])

  updateTaskState<TaskState>('a1', setAppState, task => ({ ...task, status: 'completed', endTime: 5 }) as TaskState)
  expect(events()).toEqual([
    { type: 'system', subtype: 'task_updated', task_id: 'a1', run_id: runId, patch: { status: 'completed', end_time: 5 } },
  ])

  // Like official, the task leaves the background list once its notification is out.
  updateTaskState<TaskState>('a1', setAppState, task => ({ ...task, notified: true }) as TaskState)
  expect(events()).toEqual([{ type: 'system', subtype: 'background_tasks_changed', tasks: [] }])

  // Resuming the finished task opens a new run that sorts after the first.
  registerTask(agentTask, setAppState)
  const resumed = events().find(event => event.subtype === 'background_tasks_changed') as { tasks: { run_id: string }[] }
  expect(resumed.tasks[0]!.run_id > runId!).toBe(true)
})

test('a teammate going idle and back is a task_updated is_idle patch', () => {
  registerTask({ ...agentTask, id: 't1', type: 'in_process_teammate', isIdle: false } as unknown as TaskState, setAppState)
  const runId = (events().find(event => event.subtype === 'task_started') as { run_id?: string } | undefined)?.run_id
  updateTaskState<TaskState>('t1', setAppState, task => ({ ...task, isIdle: true }) as TaskState)
  updateTaskState<TaskState>('t1', setAppState, task => ({ ...task, isIdle: false }) as TaskState)
  expect(events().filter(event => event.subtype === 'task_updated')).toEqual([
    { type: 'system', subtype: 'task_updated', task_id: 't1', run_id: runId, patch: { is_idle: true } },
    { type: 'system', subtype: 'task_updated', task_id: 't1', run_id: runId, patch: { is_idle: false } },
  ])
})

test('subagent messages and task_progress name the subagent like official', async () => {
  const { normalizeMessage, normalizeSubagentMessage } = await import('../queryHelpers.js')
  const { createAssistantMessage, createUserMessage } = await import('../messages.js')
  const { emitTaskProgress } = await import('./sdkProgress.js')
  const agent = { agentId: 'a1', agentType: 'probe-agent', description: 'probe' }
  const named = { agent_id: 'a1', subagent_type: 'probe-agent', task_description: 'probe' }

  const assistant = createAssistantMessage({ content: 'hi' })
  expect([...normalizeSubagentMessage(assistant, 'toolu_1', agent)][0]).toMatchObject({
    type: 'assistant', parent_tool_use_id: 'toolu_1', ...named, timestamp: assistant.timestamp,
  })
  const user = createUserMessage({ content: 'result' })
  expect([...normalizeSubagentMessage(user, 'toolu_1', agent)][0]).toMatchObject({
    type: 'user', parent_tool_use_id: 'toolu_1', ...named,
  })
  // A foreground agent's messages arrive as agent_progress.
  const progress = {
    type: 'progress',
    toolUseID: 'agent_x',
    parentToolUseID: 'toolu_1',
    data: { type: 'agent_progress', message: assistant, prompt: '', agentId: 'a1', agentType: 'probe-agent', description: 'probe' },
    uuid: 'u1',
    timestamp: assistant.timestamp,
  }
  expect([...normalizeMessage(progress as never)][0]).toMatchObject(named)

  emitTaskProgress({ taskId: 'a1', toolUseId: 'toolu_1', description: 'Reading x', startTime: Date.now(), totalTokens: 1, toolUses: 1, subagentType: 'probe-agent' })
  expect(events()[0]).toMatchObject({ subtype: 'task_progress', subagent_type: 'probe-agent' })
})

test('a finished subagent sends task_notification, with its result text, before leaving background_tasks_changed', async () => {
  const { enqueueAgentNotification } = await import('../../tasks/LocalAgentTask/LocalAgentTask.js')
  registerTask(agentTask, setAppState)
  updateTaskState(agentTask.id, setAppState, task => ({ ...task, status: 'completed' }))
  drainSdkEvents()
  await enqueueAgentNotification({ taskId: 'a1', description: 'probe', status: 'completed', setAppState, finalMessage: 'FAKE_DONE', toolUseId: 'toolu_1' })
  await new Promise(resolve => setTimeout(resolve, 0))
  const events = drainSdkEvents().filter(e => e.subtype !== 'task_updated')
  expect(events.map(e => e.subtype)).toEqual(['task_notification', 'background_tasks_changed'])
  expect(events[0]).toMatchObject({ task_id: 'a1', tool_use_id: 'toolu_1', status: 'completed', summary: 'FAKE_DONE' })
  expect(events[1]).toMatchObject({ tasks: [] })
})

// Like official 2.1.329: a failed agent's summary is its error, a stopped one's
// its description, and only a completed one reports usage.
test('a failed or stopped subagent sends its error or description as the summary, without usage', async () => {
  const { enqueueAgentNotification } = await import('../../tasks/LocalAgentTask/LocalAgentTask.js')
  const usage = { totalTokens: 7, toolUses: 1, durationMs: 9 }
  for (const [id, status, summary] of [['f1', 'failed', 'Agent terminated early due to an API error: boom'], ['k1', 'killed', 'probe']] as const) {
    registerTask({ ...agentTask, id } as unknown as TaskState, setAppState)
    updateTaskState(id, setAppState, task => ({ ...task, status }))
    drainSdkEvents()
    enqueueAgentNotification({ taskId: id, description: 'probe', status, error: summary, setAppState, finalMessage: 'PARTIAL', usage, toolUseId: 'toolu_1' })
    await new Promise(resolve => setTimeout(resolve, 0))
    const notification = drainSdkEvents().find(e => e.subtype === 'task_notification') as Record<string, unknown>
    expect(notification).toMatchObject({ task_id: id, status: status === 'killed' ? 'stopped' : 'failed', summary })
    expect(notification.output_file).toEqual(expect.stringContaining(`${id}.output`))
    expect(notification.usage).toBeUndefined()
  }
})

// Like official 2.1.329, an interrupt's stopped tasks end, then leave the background list.
test('an interrupt stops background agents and workflows, each ending before it leaves the background list', async () => {
  const { stopBackgroundAgentTasks } = await import('../../tasks/LocalAgentTask/LocalAgentTask.js')
  const { stopRunningWorkflowTasks } = await import('../../tasks/LocalWorkflowTask/LocalWorkflowTask.js')
  const workflowAbort = new AbortController()
  registerTask(agentTask, setAppState)
  registerTask({ ...agentTask, id: 'a2', isBackgrounded: false } as unknown as TaskState, setAppState)
  registerTask({
    id: 'w1', type: 'local_workflow', status: 'running', description: 'probe workflow', toolUseId: 'toolu_2',
    startTime: 1, outputFile: '', outputOffset: 0, notified: false, abortController: workflowAbort, phases: [], results: [], events: [],
  } as unknown as TaskState, setAppState)
  drainSdkEvents()

  expect(stopBackgroundAgentTasks(state.tasks, setAppState).map(task => task.id)).toEqual(['a1'])
  expect(stopRunningWorkflowTasks(state.tasks, setAppState).map(task => task.id)).toEqual(['w1'])
  const ended = events()
  expect(ended.map(e => [e.subtype, 'task_id' in e ? e.task_id : undefined])).toEqual([
    ['task_updated', 'a1'],
    ['task_notification', 'a1'],
    ['background_tasks_changed', undefined],
    ['task_updated', 'w1'],
    ['task_notification', 'w1'],
    ['background_tasks_changed', undefined],
  ])
  expect(ended[1]).toMatchObject({ status: 'stopped', summary: 'probe', tool_use_id: 'toolu_1', output_file: expect.stringContaining('a1.output') })
  expect(ended[4]).toMatchObject({ status: 'stopped', summary: 'probe workflow', tool_use_id: 'toolu_2', output_file: expect.stringContaining('w1.output') })
  expect(ended[5]).toMatchObject({ tasks: [] })
  expect(workflowAbort.signal.aborted).toBe(true)
  expect(state.tasks.a2?.status).toBe('running')
  expect(state.tasks.w1).toMatchObject({ status: 'killed', notified: true })
})

// The sweep tells the main thread of every agent it stopped, nested ones included.
test('an interrupt marks a stopped nested agent notification as going to the main thread', async () => {
  const { stopBackgroundAgentTasks } = await import('../../tasks/LocalAgentTask/LocalAgentTask.js')
  registerTask(agentTask, setAppState)
  registerTask({ ...agentTask, id: 'a2', spawnDepth: 2, ownerAgentId: 'a1' } as unknown as TaskState, setAppState)
  drainSdkEvents()
  stopBackgroundAgentTasks(state.tasks, setAppState)
  const ended = events().filter(e => e.subtype === 'task_notification') as { task_id: string; parent_task_id?: string | null; notification_to_main?: true }[]
  expect(ended.map(e => [e.task_id, e.parent_task_id, e.notification_to_main])).toEqual([
    ['a1', null, undefined],
    ['a2', 'a1', true],
  ])
})

// Like official 2.1.318: a subagent launched from inside another agent names
// that agent's task; one launched by the main thread or an untracked launcher
// carries no parent_task_id.
test('a nested agent reports its launching agent as parent_task_id', () => {
  registerTask(agentTask, setAppState)
  registerTask({ ...agentTask, id: 'a2', spawnDepth: 2, ownerAgentId: 'a1' } as unknown as TaskState, setAppState)
  registerTask({ ...agentTask, id: 'a3', ownerAgentId: 'teammate-x' } as unknown as TaskState, setAppState)
  const started = events().filter(e => e.subtype === 'task_started') as { task_id: string; parent_task_id?: string }[]
  expect(started.map(e => [e.task_id, e.parent_task_id])).toEqual([
    ['a1', undefined],
    ['a2', 'a1'],
    ['a3', undefined],
  ])
})
