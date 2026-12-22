import { afterEach, describe, expect, test } from 'bun:test'
import {
  Client,
  type JSONRPCMessage,
  type Transport,
} from '@modelcontextprotocol/client'
import {
  getIsNonInteractiveSession,
  setIsInteractive,
} from '../../bootstrap/state.js'
import { buildBackgroundTasksResponse } from '../../cli/hostControlRequests.js'
import { resolveDangerousBackendChildEnv } from '../../server/backends/dangerousBackend.js'
import { getDefaultAppState, type AppState } from '../../state/AppState.js'
import {
  killMonitorMcp,
  killMonitorMcpTasksForAgent,
} from '../../tasks/MonitorMcpTask/MonitorMcpTask.js'
import { getEmptyToolPermissionContext } from '../../Tool.js'
import { MonitorTool } from '../../tools/MonitorTool/MonitorTool.js'
import { resolveMcpMonitorTimeoutMs } from '../../tools/MonitorTool/prompt.js'
import type { AgentId } from '../../types/ids.js'
import * as messageQueue from '../../utils/messageQueueManager.js'
import { zodToJsonSchema } from '../../utils/zodToJsonSchema.js'
import {
  clearFetchToolsCache,
  fetchToolsForClient,
  getServerCacheKey,
  isDesktopMcpSubscriptionEnvironment,
  isMcpTasksEnabled,
} from './client.js'
import type { ConnectedMCPServer, ScopedMcpServerConfig } from './types.js'

class InMemoryPairTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void
  peer?: InMemoryPairTransport

  async start(): Promise<void> {}

  async send(message: JSONRPCMessage): Promise<void> {
    const peer = this.peer
    if (!peer) return
    queueMicrotask(() => {
      peer.onmessage?.(structuredClone(message))
    })
  }

  async close(): Promise<void> {
    this.onclose?.()
  }
}

function createTransportPair(): {
  clientTransport: InMemoryPairTransport
  serverTransport: InMemoryPairTransport
} {
  const clientTransport = new InMemoryPairTransport()
  const serverTransport = new InMemoryPairTransport()
  clientTransport.peer = serverTransport
  serverTransport.peer = clientTransport
  return { clientTransport, serverTransport }
}

const dummyConfig: ScopedMcpServerConfig = {
  type: 'stdio',
  command: 'echo',
  args: [],
  scope: 'local',
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition')
    }
    await new Promise(r => setTimeout(r, 15))
  }
}

const savedEnv: Record<string, string | undefined> = {}
for (const key of [
  'CLAUDE_CODE_DISABLE_MCP_TASKS',
  'CLAUDE_CODE_DESKTOP',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS',
]) {
  savedEnv[key] = process.env[key]
}
const initialInteractive = !getIsNonInteractiveSession()

afterEach(() => {
  messageQueue.resetCommandQueue()
  setIsInteractive(initialInteractive)
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = val
    }
  }
})

describe('Issue #1760 Wave 2: MCP Server event subscriptions & Desktop timeout exemption', () => {
  test('MonitorTool inputSchema converts cleanly to JSON Schema object and validates command vs mcp_server', () => {
    const jsonSchema = zodToJsonSchema(MonitorTool.inputSchema)
    expect(jsonSchema.type).toBe('object')

    // Mutually exclusive: neither or both fail
    expect(
      MonitorTool.inputSchema.safeParse({ description: 'x' }).success,
    ).toBe(false)
    expect(
      MonitorTool.inputSchema.safeParse({
        description: 'x',
        command: 'echo hi',
        mcp_server: 'srv',
      }).success,
    ).toBe(false)

    // mcp_server without timeout_ms leaves timeout_ms undefined so Desktop can default to null
    const parsedMcp = MonitorTool.inputSchema.parse({
      description: 'watch mcp',
      mcp_server: 'srv',
      resource_uris: ['file:///a.txt'],
    })
    expect(parsedMcp.timeout_ms).toBeUndefined()
  })

  test('Desktop environment runs MCP event subscriptions without 30-minute timeout cutoff (2.1.352)', () => {
    delete process.env.CLAUDE_CODE_DESKTOP
    delete process.env.CLAUDE_CODE_ENTRYPOINT
    expect(isDesktopMcpSubscriptionEnvironment()).toBe(false)

    // Interactive CLI caps 60m to 30m (1_800_000) and non-interactive (-p) caps to 10m (600_000)
    setIsInteractive(true)
    expect(resolveMcpMonitorTimeoutMs(undefined)).toBe(300_000)
    expect(resolveMcpMonitorTimeoutMs(3_600_000)).toBe(1_800_000)

    setIsInteractive(false)
    expect(resolveMcpMonitorTimeoutMs(3_600_000)).toBe(600_000)

    // Desktop via CLAUDE_CODE_DESKTOP=1 or CLAUDE_CODE_ENTRYPOINT=claude-desktop:
    // even under headless -p (claude web --stdio child), no 30m/10m cutoff applies!
    process.env.CLAUDE_CODE_DESKTOP = '1'
    expect(isDesktopMcpSubscriptionEnvironment()).toBe(true)
    expect(resolveMcpMonitorTimeoutMs(undefined)).toBeNull()
    expect(resolveMcpMonitorTimeoutMs(3_600_000)).toBe(3_600_000)

    delete process.env.CLAUDE_CODE_DESKTOP
    process.env.CLAUDE_CODE_ENTRYPOINT = 'claude-desktop'
    expect(isDesktopMcpSubscriptionEnvironment()).toBe(true)
    expect(resolveMcpMonitorTimeoutMs(undefined)).toBeNull()
  })

  test('DangerousBackend propagates CLAUDE_CODE_DESKTOP=1 to spawned child sessions when launched from Desktop', () => {
    const fromEntrypoint = resolveDangerousBackendChildEnv(
      { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' },
      {},
    )
    expect(fromEntrypoint.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
    expect(fromEntrypoint.CLAUDE_CODE_DESKTOP).toBe('1')

    const fromStdioOption = resolveDangerousBackendChildEnv(
      {},
      { desktop: true },
    )
    expect(fromStdioOption.CLAUDE_CODE_DESKTOP).toBe('1')

    const nonDesktop = resolveDangerousBackendChildEnv({}, { desktop: false })
    expect(nonDesktop.CLAUDE_CODE_DESKTOP).toBeUndefined()
  })

  test('subscribes to legacy (2025-11-25) MCP server events with ref-counted subscribeResource, preserves existing setNotificationHandler, and delivers role:user task-notifications', async () => {
    const { clientTransport, serverTransport } = createTransportPair()
    const subscribed: string[] = []
    const unsubscribed: string[] = []

    serverTransport.onmessage = msg => {
      if (!('id' in msg) || !('method' in msg)) return
      if (msg.method === 'initialize') {
        void serverTransport.send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: {
              resources: { subscribe: true, listChanged: true },
              tools: { listChanged: true },
              logging: {},
            },
            serverInfo: { name: 'events-srv', version: '1.0.0' },
          },
        })
      } else if (msg.method === 'resources/subscribe') {
        subscribed.push((msg.params as { uri: string }).uri)
        void serverTransport.send({ jsonrpc: '2.0', id: msg.id, result: {} })
      } else if (msg.method === 'resources/unsubscribe') {
        unsubscribed.push((msg.params as { uri: string }).uri)
        void serverTransport.send({ jsonrpc: '2.0', id: msg.id, result: {} })
      }
    }

    const client = new Client(
      { name: 'test-client', version: '1.0.0' },
      { capabilities: {} },
    )
    await client.connect(clientTransport)

    // Register a primary notification handler (simulating useManageMCPConnections)
    let primaryToolsListChangedCalls = 0
    client.setNotificationHandler(
      'notifications/tools/list_changed' as never,
      (() => {
        primaryToolsListChangedCalls++
      }) as never,
    )

    const conn: ConnectedMCPServer = {
      type: 'connected',
      name: 'events-srv',
      client,
      capabilities: client.getServerCapabilities() ?? {},
      config: dummyConfig,
      cleanup: async () => client.close(),
    }

    process.env.CLAUDE_CODE_DESKTOP = '1'
    let state = {
      ...getDefaultAppState(),
      toolPermissionContext: getEmptyToolPermissionContext(),
      mcp: {
        ...getDefaultAppState().mcp,
        clients: [conn],
      },
    } as AppState

    const makeCtx = (agentId: string) => ({
      abortController: new AbortController(),
      getAppState: () => state,
      setAppState: (fn: (prev: AppState) => AppState) => {
        state = fn(state)
      },
      toolUseId: `toolu_${agentId}`,
      agentId: agentId as AgentId,
    })

    // Monitor 1 & Monitor 2 subscribe to overlapping resource 'file:///watched.txt'
    const m1 = await MonitorTool.call(
      {
        description: 'watch resource 1',
        mcp_server: 'events-srv',
        resource_uris: ['file:///watched.txt'],
        events: ['resources/updated', 'tools/list_changed'],
      },
      makeCtx('agent-1') as never,
    )
    expect(m1.data.timeoutMs).toBeNull()
    expect(subscribed).toEqual(['file:///watched.txt'])

    const m2 = await MonitorTool.call(
      {
        description: 'watch resource 2',
        mcp_server: 'events-srv',
        resource_uris: ['file:///watched.txt'],
        events: ['resources/updated'],
      },
      makeCtx('agent-2') as never,
    )
    // Ref-counted: no duplicate resources/subscribe wire call
    expect(subscribed).toEqual(['file:///watched.txt'])

    // Emit matching + non-matching resource updates and tools/list_changed
    await serverTransport.send({
      jsonrpc: '2.0',
      method: 'notifications/resources/updated',
      params: { uri: 'file:///unwatched.txt' },
    })
    await serverTransport.send({
      jsonrpc: '2.0',
      method: 'notifications/resources/updated',
      params: { uri: 'file:///watched.txt' },
    })
    await serverTransport.send({
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
    })

    await waitFor(() => messageQueue.getCommandQueue().length >= 2)
    expect(primaryToolsListChangedCalls).toBe(1)

    const queued = messageQueue.getCommandQueue()
    expect(
      queued.every(
        item => item.mode === 'task-notification' && item.priority === 'next',
      ),
    ).toBe(true)
    const agent1Text = queued
      .filter(q => q.agentId === ('agent-1' as AgentId))
      .map(q => String(q.value))
      .join('\n')
    expect(agent1Text).toContain(
      '[events-srv] resources/updated: file:///watched.txt',
    )
    expect(agent1Text).toContain('[events-srv] tools/list_changed')
    expect(agent1Text).not.toContain('unwatched.txt')

    // Host control get_background_tasks reports monitor_mcp metadata & events
    const bgTasks = await buildBackgroundTasksResponse(state)
    const mcpBg = bgTasks.tasks.find(t => t.task_id === m1.data.taskId)
    expect(mcpBg).toMatchObject({
      task_id: m1.data.taskId,
      task_type: 'monitor_mcp',
      server_name: 'events-srv',
      resource_uris: ['file:///watched.txt'],
      timeout_ms: null,
    })

    // Killing m1 decrements ref-count to 1 (does not unsubscribe yet)
    killMonitorMcp(m1.data.taskId, fn => {
      state = fn(state)
    })
    expect(state.tasks[m1.data.taskId]?.status).toBe('killed')
    await new Promise(r => setTimeout(r, 30))
    expect(unsubscribed).toEqual([])

    // Killing agent-2's tasks decrements ref-count to 0 and sends resources/unsubscribe
    killMonitorMcpTasksForAgent(
      'agent-2' as AgentId,
      () => state,
      fn => {
        state = fn(state)
      },
    )
    await waitFor(() => unsubscribed.length === 1)
    expect(unsubscribed).toEqual(['file:///watched.txt'])
    expect(state.tasks[m2.data.taskId]?.status).toBe('killed')

    await client.close()
  })

  test('subscribes to modern (2026-07-28) MCP server events via subscriptions/listen', async () => {
    const { clientTransport, serverTransport } = createTransportPair()
    let listenParams: Record<string, unknown> | undefined
    let listenId: string | number | undefined
    let cancelledListenId: unknown

    serverTransport.onmessage = msg => {
      if ('method' in msg && msg.method === 'notifications/cancelled') {
        cancelledListenId = (msg.params as { requestId?: unknown })?.requestId
        return
      }
      if (!('id' in msg) || !('method' in msg)) return
      if (msg.method === 'server/discover') {
        void serverTransport.send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            supportedVersions: ['2026-07-28'],
            capabilities: {
              resources: { subscribe: true, listChanged: true },
              tools: { listChanged: true },
            },
            _meta: {
              'io.modelcontextprotocol/serverInfo': {
                name: 'modern-srv',
                version: '2.0.0',
              },
            },
          },
        } as unknown as JSONRPCMessage)
      } else if (msg.method === 'initialize') {
        void serverTransport.send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: '2026-07-28',
            capabilities: {
              resources: { subscribe: true, listChanged: true },
              tools: { listChanged: true },
            },
            serverInfo: { name: 'modern-srv', version: '2.0.0' },
          },
        })
      } else if (msg.method === 'subscriptions/listen') {
        listenId = msg.id
        listenParams = msg.params as Record<string, unknown>
        void serverTransport.send({
          jsonrpc: '2.0',
          method: 'notifications/subscriptions/acknowledged',
          params: {
            _meta: { 'io.modelcontextprotocol/subscriptionId': msg.id },
            notifications:
              (
                msg.params as {
                  notifications?: Record<string, unknown>
                }
              )?.notifications ?? {},
          },
        })
      }
    }

    const client = new Client(
      { name: 'test-modern', version: '1.0.0' },
      {
        capabilities: {},
        versionNegotiation: { mode: 'auto' },
      },
    )
    await client.connect(clientTransport)
    expect(client.getProtocolEra()).toBe('modern')

    const conn: ConnectedMCPServer = {
      type: 'connected',
      name: 'modern-srv',
      client,
      capabilities: client.getServerCapabilities() ?? {},
      config: dummyConfig,
      cleanup: async () => client.close(),
    }

    let state = {
      ...getDefaultAppState(),
      toolPermissionContext: getEmptyToolPermissionContext(),
      mcp: { ...getDefaultAppState().mcp, clients: [conn] },
    } as AppState

    const res = await MonitorTool.call(
      {
        description: 'modern watch',
        mcp_server: 'modern-srv',
        resource_uris: ['file:///modern.txt'],
        timeout_ms: 30_000,
      },
      {
        abortController: new AbortController(),
        getAppState: () => state,
        setAppState: (fn: (prev: AppState) => AppState) => {
          state = fn(state)
        },
        toolUseId: 'toolu_modern',
        agentId: 'modern-agent' as AgentId,
      } as never,
    )

    expect(listenParams).toMatchObject({
      notifications: {
        resourceSubscriptions: ['file:///modern.txt'],
        resourcesListChanged: true,
      },
    })

    await serverTransport.send({
      jsonrpc: '2.0',
      method: 'notifications/resources/updated',
      params: { uri: 'file:///modern.txt' },
    })

    await waitFor(() => messageQueue.getCommandQueue().length >= 1)
    expect(String(messageQueue.getCommandQueue()[0]?.value)).toContain(
      '[modern-srv] resources/updated: file:///modern.txt',
    )

    killMonitorMcp(res.data.taskId, fn => {
      state = fn(state)
    })
    await waitFor(() => cancelledListenId === listenId)
    await client.close()
  })
})

describe('Issue #1760 Wave 2: MCP Tasks in forks/subagents (2.1.347) & CLAUDE_CODE_DISABLE_MCP_TASKS', () => {
  test('executes concurrent task-augmented tools/call across fork and subagent contexts and cancels on abort', async () => {
    const { clientTransport, serverTransport } = createTransportPair()
    const seenToolCalls: Array<{
      args: Record<string, unknown>
      hasTask: boolean
    }> = []
    const cancelledTaskIds: string[] = []
    const taskResults = new Map<string, string>()
    const taskStatuses = new Map<
      string,
      'working' | 'completed' | 'cancelled'
    >()
    let seq = 0

    serverTransport.onmessage = msg => {
      if (!('id' in msg) || !('method' in msg)) return
      if (msg.method === 'initialize') {
        void serverTransport.send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: {
              tools: {},
              tasks: { requests: { tools: { call: {} } } },
            },
            serverInfo: { name: 'tasks-srv', version: '1.0.0' },
          },
        })
      } else if (msg.method === 'tools/list') {
        void serverTransport.send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            tools: [
              {
                name: 'long_job',
                description: 'Runs a task-augmented job',
                inputSchema: {
                  type: 'object',
                  properties: { label: { type: 'string' } },
                },
                execution: { taskSupport: 'optional' },
              },
            ],
          },
        })
      } else if (msg.method === 'tools/call') {
        const params = msg.params as {
          arguments: { label: string }
          task?: Record<string, unknown>
        }
        seenToolCalls.push({
          args: params.arguments,
          hasTask: params.task !== undefined,
        })
        if (!params.task) {
          void serverTransport.send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [
                { type: 'text', text: `sync:${params.arguments.label}` },
              ],
            },
          })
          return
        }
        const taskId = `task_${++seq}_${params.arguments.label}`
        taskStatuses.set(taskId, 'working')
        taskResults.set(taskId, `async-done:${params.arguments.label}`)
        const nowIso = new Date().toISOString()
        void serverTransport.send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            task: {
              taskId,
              status: 'working',
              ttl: 60_000,
              createdAt: nowIso,
              lastUpdatedAt: nowIso,
              pollInterval: 100,
              statusMessage: `Running ${params.arguments.label}`,
            },
          },
        })
        if (params.arguments.label !== 'hang-for-cancel') {
          setTimeout(() => {
            if (taskStatuses.get(taskId) !== 'working') return
            taskStatuses.set(taskId, 'completed')
            void serverTransport.send({
              jsonrpc: '2.0',
              method: 'notifications/tasks/status',
              params: {
                taskId,
                status: 'completed',
                ttl: 60_000,
                createdAt: nowIso,
                lastUpdatedAt: new Date().toISOString(),
                statusMessage: 'Finished',
              },
            })
          }, 40)
        }
      } else if (msg.method === 'tasks/get') {
        const { taskId } = msg.params as { taskId: string }
        const nowIso = new Date().toISOString()
        void serverTransport.send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            taskId,
            status: taskStatuses.get(taskId) ?? 'completed',
            ttl: 60_000,
            createdAt: nowIso,
            lastUpdatedAt: nowIso,
            pollInterval: 100,
          },
        })
      } else if (msg.method === 'tasks/result') {
        const { taskId } = msg.params as { taskId: string }
        void serverTransport.send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [
              { type: 'text', text: taskResults.get(taskId) ?? 'unknown' },
            ],
          },
        })
      } else if (msg.method === 'tasks/cancel') {
        const { taskId } = msg.params as { taskId: string }
        cancelledTaskIds.push(taskId)
        taskStatuses.set(taskId, 'cancelled')
        const nowIso = new Date().toISOString()
        void serverTransport.send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            taskId,
            status: 'cancelled',
            ttl: 60_000,
            createdAt: nowIso,
            lastUpdatedAt: nowIso,
          },
        })
      }
    }

    const client = new Client(
      { name: 'tasks-client', version: '1.0.0' },
      { capabilities: {} },
    )
    await client.connect(clientTransport)

    const serverName = `tasks-srv-${Date.now()}`
    const sdkConfig: ScopedMcpServerConfig = {
      type: 'sdk',
      name: serverName,
      scope: 'dynamic',
    }
    const conn: ConnectedMCPServer = {
      type: 'connected',
      name: serverName,
      client,
      capabilities: client.getServerCapabilities() ?? {},
      config: sdkConfig,
      cleanup: async () => client.close(),
    }

    clearFetchToolsCache(serverName)
    const tools = await fetchToolsForClient(conn)
    expect(tools).toHaveLength(1)
    const longJobTool = tools[0]!

    const makeSubagentCtx = (
      agentId: string,
      abortController = new AbortController(),
    ) => ({
      abortController,
      agentId: agentId as AgentId,
      getAppState: () => getDefaultAppState(),
      setAppState: () => {},
    })

    // 1. Concurrent task-augmented execution across fork + subagent sharing one MCP Client
    const [forkRes, subagentRes] = await Promise.all([
      longJobTool.call(
        { label: 'fork-worker' },
        makeSubagentCtx('fork-agent-1') as never,
        async () => ({ behavior: 'allow', updatedInput: {} }) as never,
        {
          message: { content: [{ type: 'tool_use', id: 'toolu_fork_1' }] },
        } as never,
      ),
      longJobTool.call(
        { label: 'subagent-worker' },
        makeSubagentCtx('subagent-2') as never,
        async () => ({ behavior: 'allow', updatedInput: {} }) as never,
        {
          message: { content: [{ type: 'tool_use', id: 'toolu_sub_2' }] },
        } as never,
      ),
    ])

    expect(JSON.stringify(forkRes.data)).toContain('async-done:fork-worker')
    expect(JSON.stringify(subagentRes.data)).toContain(
      'async-done:subagent-worker',
    )
    expect(seenToolCalls.slice(0, 2).every(c => c.hasTask)).toBe(true)

    // 2. Abort in subagent sends tasks/cancel on the server
    const cancelAbort = new AbortController()
    const cancelPromise = longJobTool.call(
      { label: 'hang-for-cancel' },
      makeSubagentCtx('subagent-cancel', cancelAbort) as never,
      async () => ({ behavior: 'allow', updatedInput: {} }) as never,
      {
        message: { content: [{ type: 'tool_use', id: 'toolu_cancel' }] },
      } as never,
    )
    await waitFor(() => seenToolCalls.length === 3)
    cancelAbort.abort()
    await cancelPromise
    await waitFor(() => cancelledTaskIds.length === 1)
    expect(cancelledTaskIds[0]).toContain('hang-for-cancel')

    // 3. CLAUDE_CODE_DISABLE_MCP_TASKS=1 disables task augmentation and separates server cache key
    const enabledKey = getServerCacheKey(serverName, dummyConfig)
    process.env.CLAUDE_CODE_DISABLE_MCP_TASKS = '1'
    expect(isMcpTasksEnabled()).toBe(false)
    expect(getServerCacheKey(serverName, dummyConfig)).not.toBe(enabledKey)

    const disabledRes = await longJobTool.call(
      { label: 'disabled-sync' },
      makeSubagentCtx('fork-agent-disabled') as never,
      async () => ({ behavior: 'allow', updatedInput: {} }) as never,
      {
        message: { content: [{ type: 'tool_use', id: 'toolu_disabled' }] },
      } as never,
    )
    expect(JSON.stringify(disabledRes.data)).toContain('sync:disabled-sync')
    expect(seenToolCalls[3]).toEqual({
      args: { label: 'disabled-sync' },
      hasTask: false,
    })

    clearFetchToolsCache(serverName)
    await client.close()
  })
})
