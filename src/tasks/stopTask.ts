// Shared logic for stopping a running task.
// Used by TaskStopTool (LLM-invoked) and SDK stop_task control request.

import type { AppState } from '../state/AppState.js'
import type { TaskStateBase, TaskStatus } from '../Task.js'
import { getTaskByType } from '../tasks.js'
import { isLocalShellTask } from './LocalShellTask/guards.js'
import { findTeammateTaskByAgentId } from './InProcessTeammateTask/InProcessTeammateTask.js'
import { isInProcessTeammateTask } from './InProcessTeammateTask/types.js'
import { isLiveLocalAgentTask, isLocalAgentTask, killAsyncAgent } from './LocalAgentTask/LocalAgentTask.js'
import {
  findRunningWorkflowChildAgent,
  skipWorkflowAgent,
} from './LocalWorkflowTask/LocalWorkflowTask.js'
import { readAgentMetadata } from '../utils/sessionStorage.js'
import { asAgentId } from '../types/ids.js'

export class StopTaskError extends Error {
  constructor(
    message: string,
    public readonly code: 'not_found' | 'not_running' | 'unsupported_type',
    public readonly taskStatus?: TaskStatus,
  ) {
    super(message)
    this.name = 'StopTaskError'
  }
}

/**
 * The status a stop refusal names. A paused workflow is stored as pending with
 * pausedAt; official 2.1.332 reports it as paused.
 */
export function stopRefusalStatus(task: TaskStateBase): string {
  const pausedAt = task.type === 'local_workflow' ? (task as { pausedAt?: number }).pausedAt : undefined
  return task.status === 'pending' && pausedAt !== undefined ? 'paused' : task.status
}

type StopTaskContext = {
  source?: 'model' | 'user'
  getAppState: () => AppState
  setAppState: (f: (prev: AppState) => AppState) => void
}

type StopTaskResult = {
  taskId: string
  taskType: string
  command: string | undefined
}

/**
 * Teammate spawn results report `name@team`, not the task id; accept that or
 * the bare name of a running teammate, like official TaskStop.
 */
export function resolveStopTaskId(id: string, tasks: AppState['tasks']): string {
  if (!tasks || tasks[id]) return id
  const teammate = findTeammateTaskByAgentId(id, tasks) ??
    Object.values(tasks).find(t => isInProcessTeammateTask(t) && t.status === 'running' && t.identity.agentName === id)
  return teammate?.id ?? id
}

/**
 * Look up a task by ID, validate it is running, kill it, and mark it as notified.
 *
 * Throws {@link StopTaskError} when the task cannot be stopped (not found,
 * not running, or unsupported type). Callers can inspect `error.code` to
 * distinguish the failure reason.
 */
export async function stopTask(
  taskId: string,
  context: StopTaskContext,
): Promise<StopTaskResult> {
  const { getAppState, setAppState } = context
  const appState = getAppState()
  const workflowChild = findRunningWorkflowChildAgent(taskId, appState.tasks)
  if (workflowChild) {
    skipWorkflowAgent(workflowChild.workflowTask.id, workflowChild.agentId, setAppState)
    return {
      taskId,
      taskType: 'local_workflow_agent',
      command: `${workflowChild.workflowTask.description} (${workflowChild.agentId})`,
    }
  }
  taskId = resolveStopTaskId(taskId, appState.tasks)
  const task = appState.tasks?.[taskId] as TaskStateBase | undefined

  if (!task) {
    throw new StopTaskError(`No task found with ID: ${taskId}`, 'not_found')
  }

  if (task.status !== 'running' && !isLiveLocalAgentTask(task)) {
    throw new StopTaskError(
      `Task ${taskId} is not running (status: ${stopRefusalStatus(task)})`,
      'not_running',
      task.status,
    )
  }

  const taskImpl = getTaskByType(task.type)
  if (!taskImpl) {
    throw new StopTaskError(
      `Unsupported task type: ${task.type}`,
      'unsupported_type',
    )
  }

  if (context.source === 'user' && isLocalAgentTask(task)) {
    killAsyncAgent(taskId, setAppState, 'user')
    // Ensure the SDK acknowledgment follows durable cancellation.
    await readAgentMetadata(asAgentId(taskId))
  } else if (isLocalAgentTask(task)) {
    killAsyncAgent(taskId, setAppState, 'parent')
  } else {
    await taskImpl.kill(taskId, setAppState)
  }

  // Bash: killTask pre-sets notified (suppresses the "exit code 137" noise)
  // and emits the SDK 'stopped' event itself. Agent tasks: don't suppress —
  // the AbortError catch sends a notification carrying
  // extractPartialResult(agentMessages), which is the payload not noise.

  const command = isLocalShellTask(task) ? task.command : task.description

  return { taskId, taskType: task.type, command }
}
