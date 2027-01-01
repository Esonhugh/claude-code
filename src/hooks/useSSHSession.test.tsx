#!/usr/bin/env bun
import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { Writable } from 'node:stream'
import React, { act, useState } from 'react'
import type {
  SDKAssistantMessage,
  SDKMessage,
} from '../entrypoints/agentSdkTypes.js'
import type { SpinnerMode } from '../components/Spinner/types.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import type { StreamingToolUse } from '../utils/messages.js'
import type { SSHSessionCallbacks } from '../ssh/SSHSessionManager.js'
import type { SSHSession } from '../ssh/createSSHSession.js'
import type { Message } from '../types/message.js'

;(globalThis as typeof globalThis & { MACRO: MacroGlobals }).MACRO = {
  VERSION: 'test',
}
process.env.NODE_ENV = 'test'

const { render } = await import('../ink.js')

mock.module('../utils/gracefulShutdown.js', () => ({
  gracefulShutdown: async () => {},
  isShuttingDown: () => false,
  registerSSHResumeHintContext: () => () => {},
}))

const { getTotalCost } = await import('../cost-tracker.js')
const { useSSHSession } = await import('./useSSHSession.js')

const remoteSessionId = '11111111-1111-4111-8111-111111111111'
const replayedAssistant: SDKAssistantMessage = {
  type: 'assistant',
  message: {
    role: 'assistant',
    content: [{ type: 'text', text: 'history answer' }],
  },
  parent_tool_use_id: null,
  uuid: '22222222-2222-4222-8222-222222222222',
  session_id: remoteSessionId,
}

let callbacks: SSHSessionCallbacks | undefined
const sentMessages: Array<{ content: unknown; options: unknown }> = []
const fileSuggestionRequests: unknown[] = []
const controlRequests: Array<Record<string, unknown>> = []
const elicitationResponses: Array<{ requestId: string; result: unknown }> = []
const reconnectCalls: Array<{ resumeSessionId?: string; cwd?: string }> = []
let disconnectCount = 0
let proxyStopCount = 0
const manager = {
  connect() {},
  disconnect() {
    disconnectCount++
  },
  async sendMessage(content: unknown, options: unknown) {
    sentMessages.push({ content, options })
    return true
  },
  respondToPermissionRequest() {},
  respondToElicitationRequest(requestId: string, result: unknown) {
    elicitationResponses.push({ requestId, result })
  },
  async sendControlRequest(request: Record<string, unknown>) {
    controlRequests.push(request)
    if (request.subtype === 'mcp_status') {
      return {
        mcpServers: [
          {
            name: 'remote-srv',
            status: 'connected',
            config: { type: 'http', url: 'https://example.test/mcp' },
            tools: [{ name: 'ping' }],
          },
        ],
      }
    }
    if (request.subtype === 'set_cwd') {
      return { status: 'ok', cwd: '/srv/project/sub', changed: true, transcript_relocated: false }
    }
    if (request.subtype === 'get_context_usage') {
      return { percentage: 12, totalTokens: 1200 }
    }
    if (request.subtype === 'get_workspace_diff') {
      return { files: [] }
    }
    if (request.subtype === 'rewind_files') {
      return { canRewind: true }
    }
    if (request.subtype === 'rewind_conversation') {
      return { rewound: true, prefillText: 'prev', precedingAssistantUuid: null }
    }
    if (request.subtype === 'get_settings') {
      return { applied: { model: 'claude-opus-5-5', effort: 'high', autoCompactWindow: 150_000 } }
    }
    return {}
  },
  setPermissionMode: async () => ({ success: true as const }),
  runShellCommand: async () => ({
    stdout: '',
    stderr: '',
    code: 0,
    interrupted: false,
  }),
  sendInterrupt() {},
  async getPermissions() {
    return { overlay: {}, rules: [], additionalDirectories: [] }
  },
  async updatePermissions() {
    return { overlay: {}, rules: [], additionalDirectories: [] }
  },
  async getFileSuggestions(request: { mode?: string }) {
    fileSuggestionRequests.push(request)
    if (request.mode === 'path') {
      return {
        items: [
          { path: '/srv/project/src', kind: 'directory' as const },
          { path: '/srv/project/source.txt', kind: 'file' as const },
        ],
        incomplete: false,
      }
    }
    return {
      items: [{ path: 'src/index.ts', kind: 'file' as const }],
      incomplete: false,
    }
  },
}
const session = {
  target: 'test-host',
  remoteCwd: '/srv/project',
  proxy: {
    stop() {
      proxyStopCount++
    },
  },
  proc: { exitCode: null, signalCode: null, kill() {} },
  createManager(nextCallbacks: SSHSessionCallbacks) {
    callbacks = nextCallbacks
    return manager
  },
  getStderrTail: () => '',
} as unknown as SSHSession

let snapshot:
  | {
      messages: Message[]
      appState: ReturnType<typeof getDefaultAppState>
      isReady: boolean
      waitForReady: (signal?: AbortSignal) => Promise<boolean>
      remoteSessionId: string | null
      remoteFileSuggestionProvider: ReturnType<typeof useSSHSession>['remoteFileSuggestionProvider']
      managedSSHRemotePermissions: ReturnType<typeof useSSHSession>['managedSSHRemotePermissions']
      remoteSessionControl: ReturnType<typeof useSSHSession>['remoteSessionControl']
      streamMode: SpinnerMode
      streamingToolUses: StreamingToolUse[]
      inProgressToolUseIDs: Set<string>
      permissionQueueSize: number
      responseLength: number
      streamingText: string | null
      remoteBackgroundTaskCount: number
      remoteTaskIds: string[]
      remoteTaskSummary: string | undefined
      remoteTaskLastToolName: string | undefined
      goalActive: boolean
      goalId: string | undefined
      sendMessage: (
        content: string,
        options: { uuid: string },
      ) => Promise<boolean>
      disconnect: () => void
    }
  | undefined

const setIsLoading = () => {}

function Harness(): null {
  const [messages, setMessages] = useState<Message[]>([])
  const [appState, setAppState] = useState(getDefaultAppState())
  const [permissionQueue, setToolUseConfirmQueue] = useState<
    import('../components/permissions/PermissionRequest.js').ToolUseConfirm[]
  >([])
  const [responseLength, setResponseLength] = useState(0)
  const [streamingText, setStreamingText] = useState<string | null>(null)
  const [streamMode, setStreamMode] = useState<SpinnerMode>('responding')
  const [streamingToolUses, setStreamingToolUses] = useState<
    StreamingToolUse[]
  >([])
  const [inProgressToolUseIDs, setInProgressToolUseIDs] = useState<Set<string>>(
    new Set(),
  )
  const ssh = useSSHSession({
    session,
    setMessages,
    setIsLoading,
    setAppState,
    setToolUseConfirmQueue,
    tools: [],
    setStreamMode,
    setStreamingToolUses,
    setInProgressToolUseIDs,
    setResponseLength,
    onStreamingText: setStreamingText,
  })
  snapshot = {
    messages,
    appState,
    isReady: ssh.isReady,
    waitForReady: ssh.waitForReady,
    remoteSessionId: ssh.remoteSessionId,
    remoteFileSuggestionProvider: ssh.remoteFileSuggestionProvider,
    managedSSHRemotePermissions: ssh.managedSSHRemotePermissions,
    remoteSessionControl: ssh.remoteSessionControl,
    streamMode,
    streamingToolUses,
    inProgressToolUseIDs,
    permissionQueueSize: permissionQueue.length,
    responseLength,
    streamingText,
    remoteBackgroundTaskCount: appState.remoteBackgroundTaskCount,
    remoteTaskIds: Object.keys(appState.remoteTasks),
    remoteTaskSummary: appState.remoteTasks['task-1']?.summary,
    remoteTaskLastToolName: appState.remoteTasks['task-1']?.lastToolName,
    goalActive: appState.goalStatus.active,
    goalId: appState.goalStatus.active ? appState.goalStatus.id : undefined,
    sendMessage: ssh.sendMessage,
    disconnect: ssh.disconnect,
  }
  return null
}

class TestStdout extends Writable {
  columns = 120
  rows = 40
  isTTY = false

  _write(
    _chunk: string | Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ) {
    callback()
  }
}

const actEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean
}
const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
let instance: Awaited<ReturnType<typeof render>> | undefined
try {
  await act(async () => {
    instance = await render(React.createElement(Harness), {
      stdout: new TestStdout() as unknown as NodeJS.WriteStream,
      patchConsole: false,
    })
  })

  assert.ok(snapshot)
  assert.equal(snapshot.isReady, false)
  assert.equal(snapshot.remoteFileSuggestionProvider, undefined)
  assert.equal(
    await snapshot.sendMessage('too early', {
      uuid: '33333333-3333-4333-8333-333333333333',
    }),
    false,
  )
  assert.equal(sentMessages.length, 0)

  const abortCtrl = new AbortController()
  const abortedWait = snapshot.waitForReady(abortCtrl.signal)
  abortCtrl.abort('user-cancel')
  assert.equal(await abortedWait, false)

  const pendingReady = snapshot.waitForReady()

  assert.ok(
    callbacks,
    'SSH manager callbacks must be installed before bootstrap',
  )
  const { onBootstrap, onMessage, onPermissionRequest, onDisconnected } =
    callbacks
  assert.ok(onBootstrap, 'SSH bootstrap callback must be installed')
  assert.ok(onPermissionRequest)
  assert.ok(onDisconnected)
  await act(() =>
    onBootstrap({
      sessionId: remoteSessionId,
      history: [
        {
          type: 'system',
          subtype: 'goal_state_changed',
          goal: {
            type: 'goal_status',
            id: 'bootstrap-goal',
            condition: 'resume it',
            status: 'active',
            sentinel: true,
          },
          uuid: '32323232-3232-4232-8232-323232323232',
          session_id: remoteSessionId,
        },
        replayedAssistant,
      ],
    }),
  )

  assert.ok(snapshot)
  assert.equal(await pendingReady, true)
  assert.equal(await snapshot.waitForReady(), true)
  assert.equal(snapshot.isReady, true)
  assert.equal(snapshot.remoteSessionId, remoteSessionId)
  assert.equal(snapshot.goalActive, true)
  assert.equal(snapshot.goalId, 'bootstrap-goal')
  assert.ok(snapshot.remoteFileSuggestionProvider)
  assert.ok(snapshot.managedSSHRemotePermissions)
  assert.deepEqual(
    snapshot.messages.map(message => message.uuid),
    [replayedAssistant.uuid],
  )

  await act(() => onMessage(replayedAssistant))
  assert.deepEqual(
    snapshot.messages.map(message => message.uuid),
    [replayedAssistant.uuid],
    'a live message already present in bootstrap history must be suppressed',
  )

  const emit = (message: SDKMessage) => act(() => onMessage(message))
  await emit({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    parent_tool_use_id: null,
    uuid: '34343434-3434-4434-8434-343434343434',
    session_id: remoteSessionId,
  })
  for (const [text, uuid] of [
    ['streamed ', '45454545-4545-4545-8545-454545454545'],
    ['text\n', '46464646-4646-4646-8646-464646464646'],
  ] as const) {
    await emit({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      },
      parent_tool_use_id: null,
      uuid,
      session_id: remoteSessionId,
    })
  }
  assert.equal(snapshot.responseLength, 'streamed text\n'.length)
  assert.equal(snapshot.streamingText, 'streamed text\n')

  await emit({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: 'tool-1',
        name: 'Read',
        input: {},
      },
    },
    parent_tool_use_id: null,
    uuid: '55555555-5555-4555-8555-555555555555',
    session_id: remoteSessionId,
  })
  assert.equal(snapshot.streamMode, 'tool-input')
  assert.equal(snapshot.streamingToolUses.length, 1)
  assert.equal(snapshot.streamingToolUses[0]?.contentBlock.id, 'tool-1')

  await emit({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: {} }],
    },
    parent_tool_use_id: null,
    uuid: '66666666-6666-4666-8666-666666666666',
    session_id: remoteSessionId,
  })
  assert.equal(snapshot.streamingToolUses.length, 0)
  assert.equal(snapshot.streamingText, null)
  assert.equal(snapshot.inProgressToolUseIDs.has('tool-1'), true)

  await emit({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'done' }],
    },
    parent_tool_use_id: null,
    uuid: '77777777-7777-4777-8777-777777777777',
    session_id: remoteSessionId,
  })
  assert.equal(snapshot.inProgressToolUseIDs.has('tool-1'), false)

  await act(() =>
    onPermissionRequest(
      {
        subtype: 'can_use_tool',
        tool_name: 'Read',
        input: { file_path: '/tmp/test' },
        tool_use_id: 'permission-tool-1',
      },
      'permission-request-1',
    ),
  )
  assert.equal(snapshot.permissionQueueSize, 1)

  await emit({
    type: 'result',
    subtype: 'success',
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: false,
    num_turns: 1,
    result: 'done',
    stop_reason: 'end_turn',
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
    uuid: '78787878-7878-4878-8878-787878787878',
    session_id: remoteSessionId,
  })
  assert.equal(
    snapshot.permissionQueueSize,
    0,
    'a terminal result must clear SSH-owned permission prompts',
  )

  for (const [taskId, uuid] of [
    ['task-1', '88888888-8888-4888-8888-888888888888'],
    ['task-2', '99999999-9999-4999-8999-999999999999'],
  ] as const) {
    await emit({
      type: 'system',
      subtype: 'task_started',
      task_id: taskId,
      description: taskId,
      uuid,
      session_id: remoteSessionId,
    })
  }
  assert.deepEqual(snapshot.remoteTaskIds, ['task-1', 'task-2'])
  assert.equal(snapshot.remoteBackgroundTaskCount, 2)

  await emit({
    type: 'system',
    subtype: 'task_started',
    task_id: 'task-1',
    description: 'task-1',
    uuid: '89898989-8989-4989-8989-898989898989',
    session_id: remoteSessionId,
  })
  await emit({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'unknown-task',
    status: 'completed',
    output_file: '/tmp/unknown-task',
    summary: 'done',
    uuid: '90909090-9090-4090-8090-909090909090',
    session_id: remoteSessionId,
  })
  assert.deepEqual(snapshot.remoteTaskIds, ['task-1', 'task-2'])
  assert.equal(snapshot.remoteBackgroundTaskCount, 2)

  await emit({
    type: 'system',
    subtype: 'task_progress',
    task_id: 'task-1',
    description: 'checking',
    usage: { total_tokens: 12, tool_uses: 1, duration_ms: 50 },
    last_tool_name: 'Read',
    summary: 'read one file',
    uuid: 'abababab-abab-4bab-8bab-abababababab',
    session_id: remoteSessionId,
  })
  assert.equal(snapshot.remoteTaskSummary, 'read one file')
  assert.equal(snapshot.remoteTaskLastToolName, 'Read')

  await emit({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'task-2',
    status: 'stopped',
    output_file: '/tmp/task-2',
    summary: 'cancelled',
    uuid: 'a9a9a9a9-a9a9-49a9-89a9-a9a9a9a9a9a9',
    session_id: remoteSessionId,
  })
  assert.equal(snapshot.remoteTaskIds.includes('task-2'), false)
  assert.equal(snapshot.remoteBackgroundTaskCount, 1)

  await emit({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'task-1',
    status: 'completed',
    output_file: '/tmp/task-1',
    summary: 'done',
    uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    session_id: remoteSessionId,
  })
  assert.equal(snapshot.remoteBackgroundTaskCount, 0)
  assert.equal(snapshot.remoteTaskIds.includes('task-1'), false)

  await emit({
    type: 'system',
    subtype: 'goal_state_changed',
    goal: {
      type: 'goal_status',
      id: 'goal-1',
      condition: 'ship it',
      status: 'active',
      sentinel: true,
    },
    uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    session_id: remoteSessionId,
  })
  assert.equal(snapshot.goalActive, true)
  assert.equal(snapshot.goalId, 'goal-1')

  await emit({
    type: 'system',
    subtype: 'goal_state_changed',
    goal: {
      type: 'goal_status',
      id: 'stale-goal',
      condition: 'old',
      status: 'met',
      sentinel: true,
    },
    uuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    session_id: remoteSessionId,
  })
  assert.equal(snapshot.goalActive, true)
  assert.equal(snapshot.goalId, 'goal-1')

  await emit({
    type: 'system',
    subtype: 'goal_state_changed',
    goal: {
      type: 'goal_status',
      id: 'goal-1',
      condition: 'ship it',
      status: 'met',
      sentinel: true,
    },
    uuid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    session_id: remoteSessionId,
  })
  assert.equal(snapshot.goalActive, false)

  const localUuid = '44444444-4444-4444-8444-444444444444'
  assert.equal(await snapshot.sendMessage('next', { uuid: localUuid }), true)
  assert.deepEqual(sentMessages, [
    { content: 'next', options: { uuid: localUuid } },
  ])
  const suggestions = await snapshot.remoteFileSuggestionProvider(
    { query: 'src', mode: 'fuzzy', limit: 20 },
    new AbortController().signal,
  )
  assert.deepEqual(suggestions.items, [{ path: 'src/index.ts', kind: 'file' }])
  assert.deepEqual(
    await snapshot.managedSSHRemotePermissions.getDirectorySuggestions(
      '/srv/project/s',
      new AbortController().signal,
    ),
    [{ path: '/srv/project/src', kind: 'directory' }],
  )
  assert.deepEqual(fileSuggestionRequests, [
    { query: 'src', mode: 'fuzzy', limit: 20 },
    { query: '/srv/project/s', mode: 'path', limit: 10 },
  ])

  // P2 (#1805): remote result cost restoration
  await act(() =>
    onMessage({
      type: 'result',
      subtype: 'success',
      is_error: false,
      num_turns: 1,
      duration_ms: 1200,
      duration_api_ms: 900,
      result: 'done',
      total_cost_usd: 0.0123,
      usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      modelUsage: {
        'claude-opus-5-5': {
          inputTokens: 100,
          outputTokens: 50,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          webSearchRequests: 0,
          costUSD: 0.0123,
          contextWindow: 200000,
        },
      },
      uuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      session_id: remoteSessionId,
    } as unknown as SDKMessage),
  )
  assert.equal(getTotalCost(), 0.0123)

  // P2 (#1805): mcp_status projection marks clients as isRemoteSSH: true
  assert.ok(snapshot.remoteSessionControl)
  await act(async () => {
    await snapshot!.remoteSessionControl!.getMcpStatus()
  })
  assert.equal(snapshot.appState.mcp.clients.length, 1)
  assert.equal(snapshot.appState.mcp.clients[0]?.name, 'remote-srv')
  assert.equal(
    (snapshot.appState.mcp.clients[0]?.config as { isRemoteSSH?: boolean } | undefined)?.isRemoteSSH,
    true,
  )

  // P2 (#1805): elicitation queue, respond, elicitation_complete, and cancel removal
  const { onElicitationRequest, onElicitationCancelled } = callbacks
  assert.ok(onElicitationRequest)
  assert.ok(onElicitationCancelled)
  await act(() =>
    onElicitationRequest(
      {
        subtype: 'elicitation',
        mcp_server_name: 'remote-srv',
        mode: 'url',
        message: 'Sign in remotely',
        url: 'https://example.test/auth',
        elicitation_id: 'elicit-1',
      },
      'req-elicit-1',
    ),
  )
  assert.equal(snapshot.appState.elicitation.queue.length, 1)
  await act(() =>
    onMessage({
      type: 'system',
      subtype: 'elicitation_complete',
      mcp_server_name: 'remote-srv',
      elicitation_id: 'elicit-1',
      uuid: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      session_id: remoteSessionId,
    } as unknown as SDKMessage),
  )
  assert.equal(
    (snapshot.appState.elicitation.queue[0] as { completed?: boolean } | undefined)?.completed,
    true,
  )
  snapshot.appState.elicitation.queue[0]!.respond({ action: 'accept', content: { ok: true } })
  assert.deepEqual(elicitationResponses, [
    { requestId: 'req-elicit-1', result: { action: 'accept', content: { ok: true } } },
  ])
  await act(() => onElicitationCancelled('req-elicit-1'))
  assert.equal(snapshot.appState.elicitation.queue.length, 0)

  // P2 (#1805): conversation_reset updates remoteSessionId
  const resetSessionId = '99999999-9999-4999-8999-999999999999'
  await act(() =>
    onMessage({
      type: 'system',
      subtype: 'conversation_reset',
      uuid: '12121212-1212-4212-8212-121212121212',
      session_id: resetSessionId,
    } as unknown as SDKMessage),
  )
  assert.equal(snapshot.remoteSessionId, resetSessionId)

  // Real top-level conversation_reset clears cwd/goal and picks up the new session_id from the next message
  const topResetSessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  await act(() =>
    onMessage({
      type: 'conversation_reset',
      new_conversation_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      trigger: 'clear',
      timestamp: new Date().toISOString(),
      session_id: resetSessionId,
    } as unknown as SDKMessage),
  )
  assert.equal(snapshot.messages.length, 0)
  await act(() =>
    onMessage({
      type: 'system',
      subtype: 'init',
      uuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      session_id: topResetSessionId,
      cwd: '/srv/project',
      tools: [],
      mcp_servers: [],
      model: 'claude-sonnet-4-6',
      permissionMode: 'default',
    } as unknown as SDKMessage),
  )
  assert.equal(snapshot.remoteSessionId, topResetSessionId)

  // P2 (#1805): remoteSessionControl RPC forwarding
  const cwdRes = await snapshot.remoteSessionControl.setCwd('sub')
  assert.deepEqual(cwdRes, { status: 'ok', cwd: '/srv/project/sub', changed: true, transcript_relocated: false })
  assert.deepEqual(await snapshot.remoteSessionControl.getContextUsage(true), { percentage: 12, totalTokens: 1200 })
  assert.deepEqual(await snapshot.remoteSessionControl.getWorkspaceDiff(), { files: [] })
  assert.deepEqual(await snapshot.remoteSessionControl.rewindFiles('u1', true), { canRewind: true })
  assert.deepEqual(await snapshot.remoteSessionControl.rewindConversation('u1', 'u2'), {
    rewound: true,
    prefillText: 'prev',
    precedingAssistantUuid: null,
  })
  assert.equal(controlRequests.some(r => r.subtype === 'set_cwd' && r.path === 'sub'), true)
  assert.equal(controlRequests.some(r => r.subtype === 'get_context_usage'), true)
  assert.equal(controlRequests.some(r => r.subtype === 'get_workspace_diff'), true)
  assert.equal(controlRequests.some(r => r.subtype === 'rewind_files' && r.dry_run === true), true)
  assert.equal(
    controlRequests.some(r => r.subtype === 'rewind_conversation' && r.target_message_uuid === 'u1'),
    true,
  )

  await act(() =>
    onPermissionRequest(
      {
        subtype: 'can_use_tool',
        tool_name: 'Read',
        input: { file_path: '/tmp/disconnect' },
        tool_use_id: 'disconnect-permission-tool',
      },
      'disconnect-permission-request',
    ),
  )
  assert.equal(snapshot.permissionQueueSize, 1)
  await act(() => onDisconnected())
  assert.equal(snapshot.permissionQueueSize, 0)
  assert.equal(snapshot.remoteSessionId, null)
  assert.equal(snapshot.isReady, false)
  assert.equal(snapshot.remoteBackgroundTaskCount, 0)
  assert.deepEqual(snapshot.remoteTaskIds, [])
  assert.equal(snapshot.inProgressToolUseIDs.size, 0)

  // P2 (#1805): remoteSessionControl RPC forwarding & [Fix-8c/8d] state sync
  const { getFlagSettingsInline } = await import('../bootstrap/state.js')
  assert.equal(getFlagSettingsInline()?.autoCompactWindow, 150_000)
  await act(async () => {
    await snapshot!.remoteSessionControl!.setModel('claude-sonnet-4-6')
    await snapshot!.remoteSessionControl!.setEffort!('low')
    await snapshot!.remoteSessionControl!.setAutoCompactWindow!(128_000)
  })
  assert.equal(getFlagSettingsInline()?.autoCompactWindow, 128_000)
  assert.equal(snapshot.appState.effortValue, 'low')
  assert.equal(
    controlRequests.some(
      r =>
        r.subtype === 'apply_flag_settings' &&
        (r.settings as Record<string, unknown> | undefined)?.autoCompactWindow === 128_000,
    ),
    true,
  )
  assert.equal(
    controlRequests.some(
      r =>
        r.subtype === 'apply_flag_settings' &&
        (r.settings as Record<string, unknown> | undefined)?.effortLevel === 'low',
    ),
    true,
  )

  // P2 (#1805): manual reconnect() wires new session with cwd, model, and permissionMode hints
  ;(session as { reconnect?: unknown }).reconnect = async (opts: {
    resumeSessionId?: string
    cwd?: string
    model?: string
    permissionMode?: string
  }) => {
    reconnectCalls.push(opts)
    return session
  }
  const reconnectOutcome = await act(() => snapshot!.remoteSessionControl!.reconnect())
  assert.equal(reconnectOutcome.ok, true)
  assert.equal(reconnectCalls.length, 1)
  assert.equal(reconnectCalls[0]?.cwd, '/srv/project/sub')
  assert.equal((reconnectCalls[0] as { model?: string })?.model, 'claude-sonnet-4-6')

  // Bootstrap after reconnect re-applies mid-session effort & autoCompactWindow overrides
  const reqCountBeforeRebootstrap = controlRequests.length
  await act(() =>
    onBootstrap({
      sessionId: resetSessionId,
      history: [],
    }),
  )
  const rebootstrapReqs = controlRequests.slice(reqCountBeforeRebootstrap)
  assert.equal(
    rebootstrapReqs.some(
      r =>
        r.subtype === 'apply_flag_settings' &&
        (r.settings as Record<string, unknown> | undefined)?.effortLevel === 'low' &&
        (r.settings as Record<string, unknown> | undefined)?.autoCompactWindow === 128_000,
    ),
    true,
  )

  const disconnectsBeforeManual = disconnectCount
  const stopsBeforeManual = proxyStopCount
  const { disconnect } = snapshot
  await act(() => disconnect())
  assert.equal(getFlagSettingsInline()?.autoCompactWindow, undefined)
  assert.equal(disconnectCount, disconnectsBeforeManual + 1)
  assert.equal(proxyStopCount, stopsBeforeManual + 1)
  assert.equal(snapshot.permissionQueueSize, 0)
  assert.equal(snapshot.isReady, false)
  assert.equal(snapshot.remoteSessionId, null)
  assert.equal(snapshot.remoteFileSuggestionProvider, undefined)
  assert.equal(snapshot.remoteBackgroundTaskCount, 0)
  assert.deepEqual(snapshot.remoteTaskIds, [])
  assert.equal(snapshot.inProgressToolUseIDs.size, 0)
} finally {
  try {
    await act(() => instance?.unmount())
  } finally {
    instance?.cleanup()
    if (previousActEnvironment === undefined) {
      delete actEnvironment.IS_REACT_ACT_ENVIRONMENT
    } else {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment
    }
  }
}

console.log('useSSHSession.test.tsx passed')
