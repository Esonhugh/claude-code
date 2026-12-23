import {
  createTaskStateBase,
  generateTaskId,
  type SetAppState,
  type Task,
  type TaskStateBase,
} from '../../Task.js'
import {
  subscribeToMcpServerEvents,
  type McpServerEventName,
} from '../../services/mcp/client.js'
import type { ConnectedMCPServer } from '../../services/mcp/types.js'
import type { AppState } from '../../state/AppState.js'
import { createMonitorEventStream } from '../../tools/MonitorTool/monitorEvents.js'
import { buildMonitorExpiryMessage } from '../../tools/MonitorTool/prompt.js'
import type { AgentId } from '../../types/ids.js'

export type MonitorMcpTaskState = TaskStateBase & {
  type: 'monitor_mcp'
  agentId?: AgentId
  serverName?: string
  resourceUris?: string[]
  events?: McpServerEventName[]
  timeoutMs?: number | null
}

type ActiveMcpMonitorEntry = {
  agentId?: AgentId
  teardown: (
    status: MonitorMcpTaskState['status'],
    finalNotice?: string,
  ) => void
}

const activeMcpMonitors = new Map<string, ActiveMcpMonitorEntry>()

function endMonitorTask(
  taskId: string,
  status: MonitorMcpTaskState['status'],
) {
  return (prev: AppState): AppState => {
    const task = prev.tasks?.[taskId]
    if (!task || task.type !== 'monitor_mcp') {
      return prev
    }
    if (
      task.status === 'completed' ||
      task.status === 'failed' ||
      task.status === 'killed'
    ) {
      return prev
    }

    return {
      ...prev,
      tasks: {
        ...prev.tasks,
        [taskId]: {
          ...task,
          status,
          endTime: Date.now(),
        },
      },
    }
  }
}

export async function spawnMonitorMcpTask(
  options: {
    connection: ConnectedMCPServer
    description: string
    resourceUris?: readonly string[]
    events?: readonly McpServerEventName[]
    timeoutMs: number | null
    toolUseId?: string
    agentId?: AgentId
    signal?: AbortSignal
  },
  context: {
    setAppState: SetAppState
  },
): Promise<{ taskId: string; timeoutMs: number | null }> {
  const {
    connection,
    description,
    resourceUris,
    events: eventFilter,
    timeoutMs,
    toolUseId,
    agentId,
    signal,
  } = options
  const { setAppState } = context

  const taskId = generateTaskId('monitor_mcp')
  const taskRef: { id?: string } = { id: taskId }
  let settled = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  let closeSub: (() => Promise<void>) | undefined

  const finish = (
    status: MonitorMcpTaskState['status'],
    finalNotice?: string,
  ) => {
    if (settled) return
    settled = true
    activeMcpMonitors.delete(taskId)
    if (deadline !== undefined) {
      clearTimeout(deadline)
      deadline = undefined
    }
    if (!stream.isClosed()) {
      stream.flush(true)
      if (finalNotice && !stream.isClosed()) {
        stream.notice(finalNotice)
      }
      stream.close()
    }
    void closeSub?.()
    setAppState(endMonitorTask(taskId, status))
  }

  const stream = createMonitorEventStream({
    taskRef,
    description,
    agentId,
    killTask: () => {
      if (settled) return false
      finish('killed')
      return true
    },
  })

  try {
    const subscription = await subscribeToMcpServerEvents(connection, {
      resourceUris,
      events: eventFilter,
      signal,
      onEvent: ({ formatted }) => {
        stream.onData(`${formatted}\n`)
      },
      onDisconnect: reason => {
        const suffix = reason ? ` (${reason})` : ''
        finish(
          'completed',
          `[MCP server "${connection.name}" disconnected${suffix}; event subscription ended.]`,
        )
      },
    })
    closeSub = subscription.close
  } catch (err) {
    stream.close()
    throw err
  }

  if (settled) {
    await closeSub?.()
    return { taskId, timeoutMs }
  }

  const taskState: MonitorMcpTaskState = {
    ...createTaskStateBase(taskId, 'monitor_mcp', description, toolUseId),
    type: 'monitor_mcp',
    status: 'running',
    ...(agentId && { agentId }),
    serverName: connection.name,
    ...(resourceUris &&
      resourceUris.length > 0 && { resourceUris: [...resourceUris] }),
    ...(eventFilter &&
      eventFilter.length > 0 && { events: [...eventFilter] }),
    timeoutMs,
  }

  activeMcpMonitors.set(taskId, {
    agentId,
    teardown: finish,
  })

  setAppState(prev => ({
    ...prev,
    tasks: {
      ...prev.tasks,
      [taskId]: taskState,
    },
  }))

  // On Desktop, timeoutMs is null by default (no 30-minute timeout cutoff).
  if (timeoutMs !== null) {
    deadline = setTimeout(() => {
      if (settled) return
      stream.flush(true)
      const delivered = stream.eventCount()
      finish('killed', buildMonitorExpiryMessage(timeoutMs, delivered))
    }, timeoutMs)
    deadline.unref?.()
  }

  return { taskId, timeoutMs }
}

export const MonitorMcpTask: Task = {
  name: 'MonitorMcpTask',
  type: 'monitor_mcp',
  async kill(taskId, setAppState) {
    killMonitorMcp(taskId, setAppState)
  },
}

export function killMonitorMcp(
  taskId: string,
  setAppState: SetAppState,
): void {
  const active = activeMcpMonitors.get(taskId)
  if (active) {
    active.teardown('killed')
    return
  }
  setAppState(endMonitorTask(taskId, 'killed'))
}

export function killMonitorMcpTasksForAgent(
  agentId: AgentId,
  getAppStateOrSetAppState: (() => AppState) | SetAppState,
  maybeSetAppState?: SetAppState,
): void {
  const setAppState: SetAppState =
    maybeSetAppState ?? (getAppStateOrSetAppState as SetAppState)

  for (const [, entry] of [...activeMcpMonitors]) {
    if (entry.agentId === agentId) {
      entry.teardown('killed')
    }
  }

  setAppState(prev => {
    const tasks = prev.tasks
    if (!tasks) return prev
    let changed = false
    const nextTasks = { ...tasks }
    for (const [id, task] of Object.entries(tasks)) {
      if (
        task &&
        task.type === 'monitor_mcp' &&
        task.agentId === agentId &&
        task.status === 'running'
      ) {
        activeMcpMonitors.get(id)?.teardown('killed')
        nextTasks[id] = {
          ...task,
          status: 'killed',
          endTime: Date.now(),
        }
        changed = true
      }
    }
    return changed ? { ...prev, tasks: nextTasks } : prev
  })
}
