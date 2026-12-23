import { getTaskOutputPath } from '../../utils/task/diskOutput.js'
import { PANEL_GRACE_MS, updateTaskState } from '../../utils/task/framework.js'
import { emitTaskTerminatedSdk, enqueueSdkEvent, startTaskRun } from '../../utils/sdkEventQueue.js'
import type {
  WorkflowArgs,
  WorkflowDryRunPhase,
  WorkflowDryRunPlan,
  WorkflowProgressEvent,
  WorkflowRuntimeSpec,
} from '../../tools/WorkflowTool/workflowSpec.js'
import type { WorkflowScriptMeta } from '../../tools/WorkflowTool/workflowScriptParser.js'
import type { WorkflowUsageLimitWaitStatus } from '../../tools/WorkflowTool/workflowUsageLimitWait.js'
import type { AppState } from '../../state/AppStateStore.js'
import { generateTaskId, type SetAppState, type Task, type TaskStateBase } from '../../Task.js'
import { isTerminalTaskStatus } from '../../taskStatus.js'
import { enqueueStopSweepNotices, enqueueWorkflowPauseNotice } from '../userStopNotice.js'
import { endWorkflowProgressRows } from './workflowProgressRows.js'

const MAX_RECENT_ACTIVITIES = 5
// Progress events are UI/SDK deltas; keep the tail so long runs stay bounded.
export const MAX_WORKFLOW_EVENTS = 200
export const WORKFLOW_AGENT_USER_RETRY_ABORT_REASON = 'user-retry'
export const WORKFLOW_AGENT_SKIPPED_ABORT_REASON = 'user-skip'

function createWorkflowTaskBase(
  id: string,
  description: string,
  toolUseId?: string,
): TaskStateBase {
  return {
    id,
    type: 'local_workflow',
    status: 'pending',
    description,
    toolUseId,
    startTime: Date.now(),
    outputFile: getTaskOutputPath(id),
    outputOffset: 0,
    notified: false,
  }
}

function workflowAgentIsControllable(task: LocalWorkflowTaskState, agentId: string): boolean {
  const controller = task.agentControllers?.[agentId]
  if (!controller) return false
  const phase = task.phases.find(currentPhase => currentPhase.agentIds.includes(agentId))
  if (!phase) return false
  if (
    phase.completedAgentIds.includes(agentId) ||
    phase.failedAgentIds.includes(agentId) ||
    phase.skippedAgentIds.includes(agentId)
  ) return false
  const index = phase.agentIds.indexOf(agentId)
  const result = phase.results.find(currentResult => currentResult.index === index)
  return !result || result.status === 'running'
}

export type WorkflowPhaseStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped'

export type WorkflowAgentErrorKind =
  | 'concurrency_limit'
  | 'stalled'
  | 'timeout'
  | 'network'
  | 'rate_limited'
  | 'service_unavailable'
  | 'prompt_too_long'
  | 'permission_denied'
  | 'agent_failed'

export function classifyWorkflowAgentError(
  error: unknown,
): WorkflowAgentErrorKind {
  const message = error instanceof Error ? error.message : String(error)
  if (/Concurrency limit exceeded for user/i.test(message)) {
    return 'concurrency_limit'
  }
  if (/Prompt is too long/.test(message)) {
    return 'prompt_too_long'
  }
  if (/\b429\b|rate limit|too many requests/i.test(message)) {
    return 'rate_limited'
  }
  if (/\b5\d\d\b|service(?:\s+is)?\s+temporarily unavailable|tool temporarily unavailable/i.test(message)) {
    return 'service_unavailable'
  }
  if (/network|econnreset|enotfound|eai_again|connection reset|socket hang up/i.test(message)) {
    return 'network'
  }
  if (/timeout|timed out/i.test(message)) {
    return 'timeout'
  }
  if (/stalled/i.test(message)) {
    return 'stalled'
  }
  if (/permission denied|not allowed|denied by permission/i.test(message)) {
    return 'permission_denied'
  }
  return 'agent_failed'
}

export function shouldAutomaticallyRetryWorkflowAgent(
  errorKind: WorkflowAgentErrorKind,
): boolean {
  return [
    'stalled',
    'timeout',
    'network',
    'rate_limited',
    'service_unavailable',
  ].includes(errorKind)
}

export type WorkflowAgentResult = {
  phaseId: string
  agentId: string
  index: number
  status: 'completed' | 'failed' | 'skipped' | 'running'
  output?: string
  error?: string
  errorKind?: WorkflowAgentErrorKind
  prompt?: string
  tokenCount?: number
  toolUseCount?: number
  durationMs?: number
}

export type WorkflowAgentAttemptState = {
  attemptId: string
  logicalAgentId: string
  agentId: string
  phaseId: string
  index?: number
  attempt: number
  retryOfAttemptId?: string
  status: 'running' | 'completed' | 'failed' | 'skipped' | 'interrupted'
  error?: string
  errorKind?: WorkflowAgentErrorKind
}

export type WorkflowChildAgentSummary = {
  completed: number
  failed: number
  skipped: number
  running: number
  live: number
  concurrencyBlocked: number
  liveActivities: string[]
}

export type LocalWorkflowPhaseState = {
  id: string
  status: WorkflowPhaseStatus
  agentIds: string[]
  completedAgentIds: string[]
  skippedAgentIds: string[]
  failedAgentIds: string[]
  results: WorkflowAgentResult[]
  error?: string
}

export type WorkflowLiveAgentState = {
  tokenCount: number
  toolUseCount: number
  prompt?: string
  activity?: string
  recentActivities?: string[]
  runtimeAgentId?: string
}

export type WorkflowAgentControllerState = {
  abortController: AbortController
  logicalAgentId?: string
  attempt?: number
  attemptId?: string
  index?: number
  runtimeAgentId?: string
}

export type LocalWorkflowTaskState = TaskStateBase & {
  type: 'local_workflow'
  currentAgentId?: string
  agentControllers?: Record<string, WorkflowAgentControllerState>
  liveAgents?: Record<string, WorkflowLiveAgentState>
  workflowName?: string
  workflowRunId?: string
  scriptPath?: string
  runArgs?: WorkflowArgs
  summary?: string
  agentCount?: number
  plannedMaxAgents?: number
  startedAgentAttempts?: number
  retryCount?: number
  agentAttempts?: WorkflowAgentAttemptState[]
  progressVersion?: number
  defaultModel?: string
  tokenCount?: number
  toolUseCount?: number
  execution?: 'agent' | 'team'
  teamName?: string
  runtime?: WorkflowRuntimeSpec
  meta?: WorkflowScriptMeta
  sourcePath?: string
  runScriptSnapshot?: string
  prompt?: string
  pausedAt?: number
  evictAfter?: number
  abortController?: AbortController
  /** Set while the run waits for a claude.ai usage limit to reset. */
  rateLimitWait?: WorkflowUsageLimitWaitStatus
  phases: LocalWorkflowPhaseState[]
  results: WorkflowAgentResult[]
  events: WorkflowProgressEvent[]
  error?: string
}

function createPhaseState(phase: WorkflowDryRunPhase): LocalWorkflowPhaseState {
  return {
    id: phase.id,
    status: 'pending',
    agentIds: [],
    completedAgentIds: [],
    skippedAgentIds: [],
    failedAgentIds: [],
    results: [],
  }
}

export function registerWorkflowTask({
  plan,
  setAppState,
  toolUseId,
  runArgs,
  teamName,
  workflowRunId,
  scriptPath,
  defaultModel,
  dynamicAgentCount = false,
  taskId = generateTaskId('local_workflow'),
}: {
  plan: WorkflowDryRunPlan
  setAppState: SetAppState
  toolUseId?: string
  runArgs?: WorkflowArgs
  teamName?: string
  workflowRunId?: string
  scriptPath?: string
  defaultModel?: string
  dynamicAgentCount?: boolean
  taskId?: string
}): LocalWorkflowTaskState {
  const taskState: LocalWorkflowTaskState = {
    ...createWorkflowTaskBase(taskId, plan.description, toolUseId),
    type: 'local_workflow',
    status: 'running',
    workflowName: plan.name,
    workflowRunId,
    scriptPath,
    runArgs,
    summary: 'Workflow started',
    agentCount: dynamicAgentCount ? 0 : plan.totalAgents,
    plannedMaxAgents: plan.totalAgents,
    startedAgentAttempts: 0,
    retryCount: 0,
    agentAttempts: [],
    progressVersion: 1,
    defaultModel: plan.defaults.model ?? defaultModel,
    tokenCount: 0,
    toolUseCount: 0,
    execution: plan.defaults.execution,
    teamName,
    runtime: plan.runtime,
    meta: plan.meta,
    sourcePath: plan.sourcePath,
    runScriptSnapshot: plan.runScriptSnapshot,
    prompt: plan.runScriptSnapshot,
    abortController: new AbortController(),
    phases: plan.phases.map(createPhaseState),
    results: [],
    events: [],
  }

  // Before the task lands, so its background_tasks_changed entry has the run id.
  startTaskRun(taskState.id)
  setAppState(prev => ({
    ...prev,
    tasks: {
      ...prev.tasks,
      [taskState.id]: taskState,
    },
  }))
  enqueueSdkEvent({
    type: 'system',
    subtype: 'task_started',
    task_id: taskState.id,
    tool_use_id: taskState.toolUseId,
    description: taskState.description,
    task_type: taskState.type,
    workflow_name: taskState.workflowName,
    prompt: taskState.prompt,
  })
  return taskState
}

function withWorkflowTask(
  taskId: string,
  setAppState: SetAppState,
  updater: (task: LocalWorkflowTaskState) => LocalWorkflowTaskState,
): void {
  setAppState(prev => {
    const task = prev.tasks?.[taskId]
    if (!task || task.type !== 'local_workflow') return prev
    const updated = updater(task)
    if (updated === task) return prev
    return {
      ...prev,
      tasks: {
        ...prev.tasks,
        [taskId]: updated,
      },
    }
  })
}

function bumpProgressVersion(task: LocalWorkflowTaskState): LocalWorkflowTaskState {
  return {
    ...task,
    progressVersion: (task.progressVersion ?? 0) + 1,
  }
}

function withProgressVersion(task: LocalWorkflowTaskState): LocalWorkflowTaskState {
  return bumpProgressVersion(task)
}

function updatePhase(
  task: LocalWorkflowTaskState,
  phaseId: string,
  updater: (phase: LocalWorkflowPhaseState) => LocalWorkflowPhaseState,
): LocalWorkflowTaskState {
  const exists = task.phases.some(phase => phase.id === phaseId)
  const phases = exists
    ? task.phases.map(phase => phase.id === phaseId ? updater(phase) : phase)
    : [...task.phases, updater({
        id: phaseId, status: 'pending', agentIds: [],
        completedAgentIds: [], skippedAgentIds: [], failedAgentIds: [], results: [],
      })]
  return withProgressVersion({ ...task, phases })
}

function addUnique(values: string[], value: string): string[] {
  return values.includes(value) ? values : [...values, value]
}

function agentIdsByAttemptIndex(
  task: LocalWorkflowTaskState,
  phaseId: string,
  values: string[],
  value: string,
  index?: number,
): string[] {
  if (values.includes(value)) return values
  const indexes = new Map(
    (task.agentAttempts ?? [])
      .filter(attempt => attempt.phaseId === phaseId && attempt.index !== undefined)
      .map(attempt => [attempt.agentId, attempt.index] as const),
  )
  if (index !== undefined) {
    const insertionIndex = values.findIndex(
      current => (indexes.get(current) ?? Number.MAX_SAFE_INTEGER) > index,
    )
    const next = [...values]
    next.splice(insertionIndex < 0 ? next.length : insertionIndex, 0, value)
    return next
  }
  return [...values, value].sort(
    (left, right) =>
      (indexes.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (indexes.get(right) ?? Number.MAX_SAFE_INTEGER),
  )
}

function removeValue(values: string[], value: string): string[] {
  return values.filter(item => item !== value)
}

function removePhaseResultsForIndex(
  results: WorkflowAgentResult[],
  index: number,
): WorkflowAgentResult[] {
  return results.filter(result => result.index !== index)
}

function removeTaskResultsForPhaseIndex(
  results: WorkflowAgentResult[],
  phaseId: string,
  index: number,
): WorkflowAgentResult[] {
  return results.filter(
    result => result.phaseId !== phaseId || result.index !== index,
  )
}

export function workflowPhaseTerminalAgentCount(
  phase: LocalWorkflowPhaseState,
): number {
  const terminalIndexes = new Set<number>()
  for (const result of phase.results) {
    if (
      result.status !== 'completed' &&
      result.status !== 'failed' &&
      result.status !== 'skipped'
    ) continue
    if (result.index >= 0 && result.index < phase.agentIds.length) {
      terminalIndexes.add(result.index)
    }
  }
  for (const agentId of [
    ...phase.completedAgentIds,
    ...phase.failedAgentIds,
    ...phase.skippedAgentIds,
  ]) {
    const index = phase.agentIds.indexOf(agentId)
    if (index >= 0) terminalIndexes.add(index)
  }
  return terminalIndexes.size
}

export function workflowTerminalAgentCount(
  task: LocalWorkflowTaskState,
): number {
  return task.phases.reduce(
    (sum, phase) => sum + workflowPhaseTerminalAgentCount(phase),
    0,
  )
}

function phaseCompleted(phase: LocalWorkflowPhaseState): boolean {
  return (
    phase.agentIds.length > 0 &&
    phase.failedAgentIds.length === 0 &&
    workflowPhaseTerminalAgentCount(phase) >= phase.agentIds.length
  )
}

export function getWorkflowChildAgentSummary(
  task: LocalWorkflowTaskState,
): WorkflowChildAgentSummary {
  const liveAgentIds = new Set(Object.keys(task.liveAgents ?? {}))
  const summary: WorkflowChildAgentSummary = {
    completed: 0,
    failed: 0,
    skipped: 0,
    running: 0,
    live: liveAgentIds.size,
    concurrencyBlocked: 0,
    liveActivities: [],
  }

  for (const result of task.results) {
    if (result.status === 'completed') summary.completed++
    else if (result.status === 'failed') summary.failed++
    else if (result.status === 'skipped') summary.skipped++
    else if (result.status === 'running') summary.running++
    if (result.errorKind === 'concurrency_limit') summary.concurrencyBlocked++
  }

  for (const liveAgent of Object.values(task.liveAgents ?? {})) {
    if (liveAgent.activity) summary.liveActivities.push(liveAgent.activity)
  }

  return summary
}

function appendEvent(
  task: LocalWorkflowTaskState,
  event: WorkflowProgressEvent,
): LocalWorkflowTaskState {
  return withProgressVersion({
    ...task,
    events: [...task.events, event].slice(-MAX_WORKFLOW_EVENTS),
  })
}

function progressEvent(
  task: LocalWorkflowTaskState,
  status: Extract<WorkflowProgressEvent, { type: 'workflow_progress' }>['status'],
): WorkflowProgressEvent {
  return {
    type: 'workflow_progress',
    workflowRunId: task.workflowRunId ?? task.id,
    status,
    completedAgents: workflowTerminalAgentCount(task),
    totalAgents: task.agentCount ?? 0,
    timestamp: Date.now(),
  }
}

function agentEvent(
  task: LocalWorkflowTaskState,
  phaseId: string,
  agentId: string,
  status: Extract<WorkflowProgressEvent, { type: 'workflow_agent' }>['status'],
): WorkflowProgressEvent {
  return {
    type: 'workflow_agent',
    workflowRunId: task.workflowRunId ?? task.id,
    phaseId,
    agentId,
    status,
    timestamp: Date.now(),
  }
}

export function workflowResumeCall(task: LocalWorkflowTaskState): string | undefined {
  if (!task.workflowRunId) return undefined
  const workflowRunId = JSON.stringify(task.workflowRunId)
  if (task.scriptPath?.startsWith('bundled:')) {
    const workflowName = task.scriptPath.slice('bundled:'.length) || task.workflowName
    return `Workflow({name: ${JSON.stringify(workflowName)}, resumeFromRunId: ${workflowRunId}})`
  }
  if (task.scriptPath) {
    return `Workflow({scriptPath: ${JSON.stringify(task.scriptPath)}, resumeFromRunId: ${workflowRunId}})`
  }
  if (task.workflowName) {
    const args = task.runArgs === undefined
      ? ''
      : `, args: ${JSON.stringify(task.runArgs)}`
    return `Workflow({name: ${JSON.stringify(task.workflowName)}${args}, resumeFromRunId: ${workflowRunId}})`
  }
  return undefined
}

function buildResumePrompt(task: LocalWorkflowTaskState): string {
  return `Resume the paused workflow by calling: ${workflowResumeCall(task) ?? 'Workflow resume unavailable'}`
}

export function recordWorkflowEvent({
  taskId,
  event,
  setAppState,
}: {
  taskId: string
  event: WorkflowProgressEvent
  setAppState: SetAppState
}): void {
  withWorkflowTask(taskId, setAppState, task => withProgressVersion({
    ...task,
    events: [...task.events, event].slice(-MAX_WORKFLOW_EVENTS),
  }))
}

export function startWorkflowPhase(
  taskId: string,
  phaseId: string,
  setAppState: SetAppState,
): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    const phase = task.phases.find(current => current.id === phaseId)
    if (phase?.status === 'running') return task
    return updatePhase(task, phaseId, current => ({ ...current, status: 'running' }))
  })
}

export function recordWorkflowAgentStarted({
  taskId,
  phaseId,
  agentId,
  setAppState,
  logicalAgentId = agentId,
  attempt = 0,
  retryOfAttemptId,
  recordAttempt = true,
  index,
}: {
  taskId: string
  phaseId: string
  agentId: string
  setAppState: SetAppState
  logicalAgentId?: string
  attempt?: number
  retryOfAttemptId?: string
  recordAttempt?: boolean
  index?: number
}): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    const hasLogicalAgent = task.agentAttempts?.some(current =>
      current.phaseId === phaseId && current.logicalAgentId === logicalAgentId,
    ) ?? task.phases.some(phase => phase.agentIds.includes(agentId))
    const isNewAgent = !hasLogicalAgent
    const attemptId = `${phaseId}:${logicalAgentId}:attempt:${attempt}`
    const isNewAttempt = recordAttempt && !task.agentAttempts?.some(current => current.attemptId === attemptId)
    const priorAttempt = task.agentAttempts?.findLast(current =>
      current.phaseId === phaseId &&
      current.logicalAgentId === logicalAgentId &&
      current.attempt < attempt,
    )
    const priorAttemptIndex = priorAttempt
      ? priorAttempt.index ?? index ?? task.phases.find(phase => phase.id === phaseId)?.agentIds.indexOf(priorAttempt.agentId)
      : undefined
    const updated = updatePhase(
      {
        ...task,
        currentAgentId: agentId,
        results: priorAttempt && priorAttemptIndex !== undefined && priorAttemptIndex >= 0
          ? removeTaskResultsForPhaseIndex(task.results, phaseId, priorAttemptIndex)
          : task.results,
        agentCount: isNewAgent
          ? Math.max(task.agentCount ?? 0, task.phases.reduce((count, phase) => count + phase.agentIds.length, 0) + 1)
          : task.agentCount,
        startedAgentAttempts: (task.startedAgentAttempts ?? 0) + (isNewAttempt ? 1 : 0),
        retryCount: (task.retryCount ?? 0) + (isNewAttempt && attempt > 0 ? 1 : 0),
        agentAttempts: isNewAttempt
          ? [
              ...(task.agentAttempts ?? []).map(current =>
                current.phaseId === phaseId &&
                current.logicalAgentId === logicalAgentId &&
                current.status === 'running'
                  ? { ...current, status: 'interrupted' as const, error: 'retried' }
                  : current,
              ),
              {
                attemptId,
                logicalAgentId,
                agentId,
                phaseId,
                index,
                attempt,
                retryOfAttemptId,
                status: 'running',
              },
            ]
          : task.agentAttempts,
      },
      phaseId,
      phase => ({
        ...phase,
        status: 'running',
        agentIds: agentIdsByAttemptIndex(
          task,
          phaseId,
          priorAttempt
            ? phase.agentIds.map(current => current === priorAttempt.agentId ? agentId : current)
            : phase.agentIds,
          agentId,
          index,
        ),
        failedAgentIds: priorAttempt
          ? removeValue(phase.failedAgentIds, priorAttempt.agentId)
          : phase.failedAgentIds,
        skippedAgentIds: priorAttempt
          ? removeValue(phase.skippedAgentIds, priorAttempt.agentId)
          : phase.skippedAgentIds,
        completedAgentIds: priorAttempt
          ? removeValue(phase.completedAgentIds, priorAttempt.agentId)
          : phase.completedAgentIds,
        results: priorAttempt
          ? removePhaseResultsForIndex(phase.results, phase.agentIds.indexOf(priorAttempt.agentId))
          : phase.results,
        error: priorAttempt ? undefined : phase.error,
      }),
    )
    const retainedAgentState = priorAttempt
      ? removeLiveAgentState(updated, [priorAttempt.agentId])
      : {
          liveAgents: updated.liveAgents,
          agentControllers: updated.agentControllers,
        }
    // Register a liveAgents entry so the agent shows as 'running' in UI
    return {
      ...updated,
      ...retainedAgentState,
      liveAgents: {
        ...retainedAgentState.liveAgents,
        [agentId]: retainedAgentState.liveAgents?.[agentId] ?? { tokenCount: 0, toolUseCount: 0 },
      },
    }
  })
}

function updateWorkflowAgentAttempt(
  task: LocalWorkflowTaskState,
  agentId: string,
  status: WorkflowAgentAttemptState['status'],
  error?: string,
  errorKind?: WorkflowAgentErrorKind,
  attemptId?: string,
): Pick<LocalWorkflowTaskState, 'agentAttempts'> {
  const agentAttempts = task.agentAttempts ?? []
  const attemptIndex = attemptId
    ? agentAttempts.findIndex(attempt => attempt.attemptId === attemptId && attempt.status === 'running')
    : agentAttempts.findLastIndex(attempt => attempt.agentId === agentId && attempt.status === 'running')
  if (attemptIndex < 0) return { agentAttempts }
  return {
    agentAttempts: agentAttempts.map((attempt, index) =>
      index === attemptIndex
        ? {
            ...attempt,
            status,
            ...(error ? { error } : {}),
            ...(errorKind ? { errorKind } : {}),
          }
        : attempt,
    ),
  }
}

export function interruptWorkflowAgentAttempt({
  taskId,
  agentId,
  error,
  errorKind,
  setAppState,
}: {
  taskId: string
  agentId: string
  error?: string
  errorKind?: WorkflowAgentErrorKind
  setAppState: SetAppState
}): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    return withProgressVersion({
      ...task,
      ...updateWorkflowAgentAttempt(task, agentId, 'interrupted', error, errorKind),
    })
  })
}

export function recordWorkflowAgentController({
  taskId,
  agentId,
  abortController,
  setAppState,
  logicalAgentId,
  attempt,
  attemptId,
  index,
}: {
  taskId: string
  agentId: string
  abortController: AbortController
  setAppState: SetAppState
  logicalAgentId?: string
  attempt?: number
  attemptId?: string
  index?: number
}): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    return withProgressVersion({
      ...task,
      agentControllers: {
        ...task.agentControllers,
        [agentId]: { abortController, logicalAgentId, attempt, attemptId, index },
      },
    })
  })
}

export function recordWorkflowAgentRuntimeId({
  taskId,
  agentId,
  runtimeAgentId,
  setAppState,
}: {
  taskId: string
  agentId: string
  runtimeAgentId: string
  setAppState: SetAppState
}): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    const controller = task.agentControllers?.[agentId]
    const live = task.liveAgents?.[agentId]
    if (!controller && !live) return task
    if (controller?.runtimeAgentId === runtimeAgentId && live?.runtimeAgentId === runtimeAgentId) {
      return task
    }
    return {
      ...task,
      ...(controller && {
        agentControllers: {
          ...task.agentControllers,
          [agentId]: { ...controller, runtimeAgentId },
        },
      }),
      ...(live && {
        liveAgents: {
          ...task.liveAgents,
          [agentId]: { ...live, runtimeAgentId },
        },
      }),
    }
  })
}

/**
 * Resolve a running child agent inside a live local_workflow task by:
 *  - `<workflowTaskId>:<agentId>` or `<workflowTaskId>/<agentId>`
 *  - child subagent `runtimeAgentId` (emitted on SdkWorkflowAgentProgress)
 *  - bare `agentId` / `logicalAgentId` when uniquely running in a workflow
 */
export function findRunningWorkflowChildAgent(
  selector: string,
  tasks: AppState['tasks'] | undefined,
): { workflowTask: LocalWorkflowTaskState; agentId: string } | undefined {
  if (!tasks || !selector) return undefined
  const runningWorkflows = Object.values(tasks).filter(
    (t): t is LocalWorkflowTaskState => t.type === 'local_workflow' && t.status === 'running',
  )
  if (runningWorkflows.length === 0) return undefined

  for (const sep of [':', '/']) {
    const idx = selector.indexOf(sep)
    if (idx > 0) {
      const wfId = selector.slice(0, idx)
      const subId = selector.slice(idx + 1)
      const wf = runningWorkflows.find(w => w.id === wfId || w.workflowRunId === wfId)
      if (wf) {
        const direct = Object.entries(wf.agentControllers ?? {}).find(
          ([aid, ctrl]) =>
            aid === subId || ctrl.logicalAgentId === subId || ctrl.runtimeAgentId === subId,
        )
        if (direct && workflowAgentIsControllable(wf, direct[0])) {
          return { workflowTask: wf, agentId: direct[0] }
        }
      }
    }
  }

  // Match by runtimeAgentId first (never collides with workflow task IDs, and
  // intercepts foreground subagent IDs so TaskStop skips only the workflow child).
  for (const wf of runningWorkflows) {
    for (const [aid, ctrl] of Object.entries(wf.agentControllers ?? {})) {
      if (ctrl.runtimeAgentId === selector && workflowAgentIsControllable(wf, aid)) {
        return { workflowTask: wf, agentId: aid }
      }
    }
    for (const [aid, live] of Object.entries(wf.liveAgents ?? {})) {
      if (live.runtimeAgentId === selector && workflowAgentIsControllable(wf, aid)) {
        return { workflowTask: wf, agentId: aid }
      }
    }
  }

  // If selector is not a top-level task ID, match a unique running workflow agent label.
  if (!tasks[selector]) {
    const matches: Array<{ workflowTask: LocalWorkflowTaskState; agentId: string }> = []
    for (const wf of runningWorkflows) {
      for (const [aid, ctrl] of Object.entries(wf.agentControllers ?? {})) {
        if ((aid === selector || ctrl.logicalAgentId === selector) && workflowAgentIsControllable(wf, aid)) {
          matches.push({ workflowTask: wf, agentId: aid })
        }
      }
    }
    if (matches.length === 1) return matches[0]
  }

  return undefined
}

export function recordWorkflowAgentProgress({
  taskId,
  agentId,
  tokenCount,
  toolUseCount,
  prompt,
  activity,
  setAppState,
}: {
  taskId: string
  agentId: string
  tokenCount: number
  toolUseCount: number
  prompt?: string
  activity?: string
  setAppState: SetAppState
}): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    const current = task.liveAgents?.[agentId]
    return withProgressVersion({
      ...task,
      liveAgents: {
        ...task.liveAgents,
        [agentId]: {
          tokenCount: (current?.tokenCount ?? 0) + tokenCount,
          toolUseCount: (current?.toolUseCount ?? 0) + toolUseCount,
          ...(prompt ?? current?.prompt ? { prompt: prompt ?? current?.prompt } : {}),
          ...(activity ?? current?.activity ? { activity: activity ?? current?.activity } : {}),
          ...(activity
            ? { recentActivities: [...(current?.recentActivities ?? []), activity].slice(-MAX_RECENT_ACTIVITIES) }
            : current?.recentActivities ? { recentActivities: current.recentActivities } : {}),
        },
      },
    })
  })
}

function registeredAgentIdsForResult(
  task: LocalWorkflowTaskState,
  result: WorkflowAgentResult,
): string[] {
  const phase = task.phases.find(item => item.id === result.phaseId)
  const indexedAgentId = phase?.agentIds[result.index]
  return [result.agentId, indexedAgentId].filter(
    (agentId, index, agentIds): agentId is string => Boolean(agentId) && agentIds.indexOf(agentId) === index,
  )
}

function resultWithProgressMetrics(
  task: LocalWorkflowTaskState,
  registeredAgentIds: string[],
  result: WorkflowAgentResult,
): WorkflowAgentResult {
  const liveProgress = registeredAgentIds
    .map(agentId => task.liveAgents?.[agentId])
    .find(Boolean)
  if (!liveProgress) return result
  return {
    ...result,
    tokenCount: result.tokenCount ?? liveProgress.tokenCount,
    toolUseCount: result.toolUseCount ?? liveProgress.toolUseCount,
  }
}

function solidifyLiveAgentUsage(
  task: LocalWorkflowTaskState,
  agentIds: string[],
): LocalWorkflowTaskState {
  let tokenCount = 0
  let toolUseCount = 0
  for (const agentId of new Set(agentIds)) {
    const liveAgent = task.liveAgents?.[agentId]
    if (!liveAgent) continue
    tokenCount += liveAgent.tokenCount
    toolUseCount += liveAgent.toolUseCount
  }
  if (tokenCount === 0 && toolUseCount === 0) return task
  return {
    ...task,
    tokenCount: (task.tokenCount ?? 0) + tokenCount,
    toolUseCount: (task.toolUseCount ?? 0) + toolUseCount,
  }
}

function removeLiveAgentState(
  task: LocalWorkflowTaskState,
  agentIds: string[],
): Pick<LocalWorkflowTaskState, 'agentControllers' | 'liveAgents'> {
  const agentIdsToRemove = new Set(agentIds)
  return {
    liveAgents: Object.fromEntries(
      Object.entries(task.liveAgents ?? {}).filter(([agentId]) => !agentIdsToRemove.has(agentId)),
    ),
    agentControllers: Object.fromEntries(
      Object.entries(task.agentControllers ?? {}).filter(([agentId]) => !agentIdsToRemove.has(agentId)),
    ),
  }
}

function abortWorkflowControllers(task: LocalWorkflowTaskState, reason: string): void {
  task.abortController?.abort(reason)
  for (const controller of Object.values(task.agentControllers ?? {})) {
    controller.abortController.abort(reason)
  }
}

export function completeWorkflowAgent({
  taskId,
  result,
  setAppState,
  attemptId,
}: {
  taskId: string
  result: WorkflowAgentResult
  setAppState: SetAppState
  attemptId?: string
}): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    if (attemptId) {
      const attempt = task.agentAttempts?.find(current => current.attemptId === attemptId)
      if (!attempt || attempt.status !== 'running') return task
    } else {
      const activeAttempt = task.agentAttempts?.findLast(current =>
        current.phaseId === result.phaseId &&
        current.index === result.index &&
        current.status === 'running',
      )
      if (activeAttempt && activeAttempt.agentId !== result.agentId) return task
    }
    const registeredAgentIds = registeredAgentIdsForResult(task, result)
    const completedResult = resultWithProgressMetrics(task, registeredAgentIds, result)
    const nextTask = updatePhase(task, completedResult.phaseId, phase => {
      const priorResultsForIndex = phase.results.filter(
        phaseResult => phaseResult.index === result.index,
      )
      const priorAgentIdsForIndex = [
        ...(completedResult.status === 'skipped' ? [phase.agentIds[result.index]] : []),
        result.agentId,
        ...priorResultsForIndex.map(phaseResult => phaseResult.agentId),
      ].filter(
        (agentId, index, agentIds): agentId is string => Boolean(agentId) && agentIds.indexOf(agentId) === index,
      )
      const nextPhase = {
        ...phase,
        completedAgentIds: addUnique(
          phase.completedAgentIds.filter(
            agentId => !priorAgentIdsForIndex.includes(agentId),
          ),
          completedResult.agentId,
        ),
        failedAgentIds: phase.failedAgentIds.filter(
          agentId =>
            !priorAgentIdsForIndex.includes(agentId) &&
            !registeredAgentIds.includes(agentId),
        ),
        skippedAgentIds: completedResult.status === 'skipped'
          ? addUnique(
              phase.skippedAgentIds.filter(
                agentId => !priorAgentIdsForIndex.includes(agentId),
              ),
              completedResult.agentId,
            )
          : phase.skippedAgentIds.filter(
              agentId => !priorAgentIdsForIndex.includes(agentId),
            ),
        agentIds: completedResult.status === 'skipped' && phase.agentIds[completedResult.index]
          ? phase.agentIds
              .map((agentId, agentIndex) => agentIndex === completedResult.index ? completedResult.agentId : agentId)
              .filter((agentId, agentIndex, agentIds) => agentIds.indexOf(agentId) === agentIndex)
          : phase.agentIds,
        results: [...phase.results.filter(phaseResult => !priorAgentIdsForIndex.includes(phaseResult.agentId)), completedResult],
        error: undefined,
      }
      return {
        ...nextPhase,
        status: phaseCompleted(nextPhase) ? 'completed' : nextPhase.status,
      }
    })
    const liveState = removeLiveAgentState(nextTask, registeredAgentIds)
    const attemptState = updateWorkflowAgentAttempt(
      nextTask,
      registeredAgentIds.find(agentId => nextTask.agentAttempts?.some(attempt => attempt.agentId === agentId && attempt.status === 'running')) ?? completedResult.agentId,
      completedResult.status === 'skipped' ? 'skipped' : 'completed',
    )
    return {
      ...nextTask,
      ...liveState,
      ...attemptState,
      results: [
        ...nextTask.results.filter(
          taskResult => taskResult.phaseId !== completedResult.phaseId || taskResult.index !== completedResult.index,
        ),
        completedResult,
      ],
      summary: `Completed ${completedResult.phaseId} agent ${completedResult.index + 1}`,
      tokenCount: (nextTask.tokenCount ?? 0) + (completedResult.tokenCount ?? 0),
      toolUseCount: (nextTask.toolUseCount ?? 0) + (completedResult.toolUseCount ?? 0),
      error: undefined,
    }
  })
}

export function failWorkflowAgent({
  taskId,
  phaseId,
  agentId,
  index,
  error,
  errorKind,
  setAppState,
  attemptId,
  prompt,
}: {
  taskId: string
  phaseId: string
  agentId: string
  index?: number
  error: string
  errorKind?: WorkflowAgentErrorKind
  setAppState: SetAppState
  attemptId?: string
  prompt?: string
}): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    const phase = task.phases.find(item => item.id === phaseId)
    const resultIndex = index ?? Math.max(phase?.agentIds.indexOf(agentId) ?? -1, 0)
    if (attemptId) {
      const attempt = task.agentAttempts?.find(current => current.attemptId === attemptId)
      if (!attempt || attempt.status !== 'running') return task
    } else {
      const activeAttempt = task.agentAttempts?.findLast(current =>
        current.phaseId === phaseId &&
        current.index === resultIndex &&
        current.status === 'running',
      )
      if (activeAttempt && activeAttempt.agentId !== agentId) return task
    }
    const failedResult = resultWithProgressMetrics(
      task,
      registeredAgentIdsForResult(task, {
        phaseId,
        agentId,
        index: resultIndex,
        status: 'failed',
      }),
      {
        phaseId,
        agentId,
        index: resultIndex,
        status: 'failed',
        error,
        errorKind,
        prompt,
      },
    )
    const registeredAgentIds = registeredAgentIdsForResult(task, failedResult)
    const nextTask = updatePhase(
      { ...task, summary: `Workflow agent failed: ${error}` },
      phaseId,
      phase => ({
        ...phase,
        status: 'failed',
        failedAgentIds: addUnique(phase.failedAgentIds, failedResult.agentId),
        results: [...removePhaseResultsForIndex(phase.results, failedResult.index), failedResult],
        error,
      }),
    )
    const attemptState = updateWorkflowAgentAttempt(
      nextTask,
      registeredAgentIds.find(currentAgentId => nextTask.agentAttempts?.some(
        attempt => attempt.agentId === currentAgentId && attempt.status === 'running',
      )) ?? failedResult.agentId,
      'failed',
      error,
      errorKind,
      attemptId,
    )
    return {
      ...nextTask,
      ...removeLiveAgentState(nextTask, registeredAgentIds),
      ...attemptState,
      results: [
        ...removeTaskResultsForPhaseIndex(
          nextTask.results,
          failedResult.phaseId,
          failedResult.index,
        ),
        failedResult,
      ],
      tokenCount: (nextTask.tokenCount ?? 0) + (failedResult.tokenCount ?? 0),
      toolUseCount: (nextTask.toolUseCount ?? 0) + (failedResult.toolUseCount ?? 0),
    }
  })
}

export function completeWorkflowTask(
  taskId: string,
  setAppState: SetAppState,
): void {
  // Through updateTaskState, so SDK hosts get the task_updated that says so.
  updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, task => {
    if (task.type !== 'local_workflow' || isTerminalTaskStatus(task.status)) return task
    endWorkflowProgressRows(taskId, 'completed')
    const endTime = Date.now()
    return {
      ...task,
      status: 'completed',
      summary: 'Workflow completed',
      endTime,
      evictAfter: endTime + PANEL_GRACE_MS,
      rateLimitWait: undefined,
      abortController: undefined,
      currentAgentId: undefined,
      agentControllers: undefined,
      liveAgents: undefined,
    }
  })
}

export function failWorkflowTask(
  taskId: string,
  error: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, task => {
    if (task.type !== 'local_workflow' || task.status !== 'running') return task
    endWorkflowProgressRows(taskId, 'failed')
    abortWorkflowControllers(task, 'workflow-failed')
    const solidifiedTask = solidifyLiveAgentUsage(task, Object.keys(task.liveAgents ?? {}))
    const endTime = Date.now()
    return {
      ...solidifiedTask,
      status: 'failed',
      summary: `Workflow failed: ${error}`,
      error,
      endTime,
      evictAfter: endTime + PANEL_GRACE_MS,
      rateLimitWait: undefined,
      abortController: undefined,
      currentAgentId: undefined,
      agentControllers: undefined,
      liveAgents: undefined,
    }
  })
}

function endWorkflowTask(
  taskId: string,
  status: LocalWorkflowTaskState['status'],
) {
  return (prev: AppState): AppState => {
    const task = prev.tasks?.[taskId]
    if (!task || task.type !== 'local_workflow') {
      return prev
    }

    if (isTerminalTaskStatus(task.status)) {
      return prev
    }

    return {
      ...prev,
      tasks: {
        ...prev.tasks,
        [taskId]: endedWorkflowTask(task, status),
      },
    }
  }
}

function endedWorkflowTask(
  task: LocalWorkflowTaskState,
  status: LocalWorkflowTaskState['status'],
): LocalWorkflowTaskState {
  if (status === 'killed' || status === 'completed' || status === 'failed') {
    endWorkflowProgressRows(task.id, status)
  }
  abortWorkflowControllers(task, `workflow-${status}`)
  const solidifiedTask = solidifyLiveAgentUsage(task, Object.keys(task.liveAgents ?? {}))
  const endTime = Date.now()
  return {
    ...solidifiedTask,
    status,
    summary: `Workflow ${status}`,
    endTime,
    evictAfter: endTime + PANEL_GRACE_MS,
    rateLimitWait: undefined,
    abortController: undefined,
    currentAgentId: undefined,
    agentControllers: undefined,
    liveAgents: undefined,
  }
}

export const LocalWorkflowTask: Task = {
  name: 'LocalWorkflowTask',
  type: 'local_workflow',
  async kill(taskId, setAppState) {
    setAppState(endWorkflowTask(taskId, 'killed'))
  },
}

// Like official 2.1.303, the wait shows only while the run is running.
export function setWorkflowRateLimitWait(
  taskId: string,
  status: WorkflowUsageLimitWaitStatus | undefined,
  setAppState: SetAppState,
): void {
  withWorkflowTask(taskId, setAppState, task => {
    const next = task.status === 'running' ? status : undefined
    if (
      task.rateLimitWait?.resetsAt === next?.resetsAt &&
      task.rateLimitWait?.resumeAtMs === next?.resumeAtMs &&
      task.rateLimitWait?.waitingAgents === next?.waitingAgents
    ) {
      return task
    }
    return { ...task, rateLimitWait: next }
  })
}

export function pauseWorkflowTask(
  taskId: string,
  setAppState: SetAppState,
): void {
  let paused: LocalWorkflowTaskState | undefined
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    paused = task
    endWorkflowProgressRows(taskId, 'paused')
    abortWorkflowControllers(task, 'workflow-paused')
    const solidifiedTask = solidifyLiveAgentUsage(task, Object.keys(task.liveAgents ?? {}))
    const pausedTask = {
      ...solidifiedTask,
      status: 'pending' as const,
      pausedAt: Date.now(),
      summary: `Workflow paused. ${buildResumePrompt(task)}`,
      rateLimitWait: undefined,
      abortController: undefined,
      currentAgentId: undefined,
      agentControllers: {},
      liveAgents: {},
    }
    return appendEvent(pausedTask, progressEvent(pausedTask, 'paused'))
  })
  // Like official 2.1.332, the model hears of the pause with the next prompt.
  if (paused) enqueueWorkflowPauseNotice(paused)
}

/**
 * The user stopping a workflow from the panel or /workflows. Like official
 * 2.1.329, the model hears of it with its next prompt, which the stop doesn't
 * start; the run's own stop notification is not queued.
 */
export function killWorkflowTask(
  taskId: string,
  setAppState: SetAppState,
): void {
  let stopped: LocalWorkflowTaskState | undefined
  setAppState(prev => {
    const task = prev.tasks?.[taskId]
    if (task?.type !== 'local_workflow' || task.status !== 'running') return endWorkflowTask(taskId, 'killed')(prev)
    stopped = task
    // Notified before the run sees its abort, so its own stop notification is not queued.
    return { ...prev, tasks: { ...prev.tasks, [taskId]: { ...endedWorkflowTask(task, 'killed'), notified: true } } }
  })
  if (!stopped) return
  // The run's notification would have told SDK hosts; this says it instead.
  emitTaskTerminatedSdk(stopped.id, 'stopped', { toolUseId: stopped.toolUseId, summary: stopped.description, outputFile: getTaskOutputPath(stopped.id) })
  enqueueStopSweepNotices([stopped], 'user')
}

/**
 * Drop a finished workflow from the panel at once, as official 2.1.329's
 * footer `x` does (gge): no grace period, unlike timed eviction. Its finished
 * agents go with it; the panel hides them only while the workflow is listed.
 */
export function dismissWorkflowTask(
  taskId: string,
  setAppState: SetAppState,
): void {
  setAppState(prev => {
    const task = prev.tasks[taskId]
    if (task?.type !== 'local_workflow' || !isTerminalTaskStatus(task.status)) {
      return prev
    }
    const tasks = Object.fromEntries(
      Object.entries(prev.tasks).filter(
        ([id, t]) =>
          id !== taskId &&
          !(
            task.toolUseId &&
            t.type === 'local_agent' &&
            t.toolUseId === task.toolUseId &&
            isTerminalTaskStatus(t.status)
          ),
      ),
    )
    return { ...prev, tasks }
  })
}

/**
 * Stop the running workflows, as official 2.1.329 does on a print-mode
 * interrupt: each ends stopped for SDK consumers, and the run's own stop
 * notification is not queued for the model.
 */
export function stopRunningWorkflowTasks(
  tasks: AppState['tasks'],
  setAppState: SetAppState,
): LocalWorkflowTaskState[] {
  const stopped = Object.values(tasks).filter(
    (task): task is LocalWorkflowTaskState => task.type === 'local_workflow' && task.status === 'running',
  )
  for (const task of stopped) {
    // Through updateTaskState, so SDK hosts get the task_updated that says so.
    updateTaskState<LocalWorkflowTaskState>(task.id, setAppState, current =>
      isTerminalTaskStatus(current.status) ? current : endedWorkflowTask(current, 'killed'),
    )
    emitTaskTerminatedSdk(task.id, 'stopped', { toolUseId: task.toolUseId, summary: task.description, outputFile: getTaskOutputPath(task.id) })
    // Notified before the run sees its abort, so its own stop notification is not queued for the model.
    withWorkflowTask(task.id, setAppState, current => current.notified ? current : { ...current, notified: true })
  }
  return stopped
}

export function skipWorkflowAgent(
  taskId: string,
  agentId: string,
  setAppState: SetAppState,
): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running' || !workflowAgentIsControllable(task, agentId)) return task
    const skippedPhase = task.phases.find(phase => phase.agentIds.includes(agentId))
    const skippedController = task.agentControllers?.[agentId]
    const skippedIndex = skippedController?.index ?? skippedPhase?.agentIds.indexOf(agentId) ?? -1
    if (!skippedPhase || skippedIndex < 0) return task

    skippedController?.abortController.abort(WORKFLOW_AGENT_SKIPPED_ABORT_REASON)
    const solidifiedTask = solidifyLiveAgentUsage(task, [agentId])
    const { [agentId]: _skippedController, ...agentControllers } = solidifiedTask.agentControllers ?? {}
    const { [agentId]: _skippedLiveAgent, ...liveAgents } = solidifiedTask.liveAgents ?? {}
    const priorResultsForIndex = skippedPhase.results.filter(
      phaseResult => phaseResult.index === skippedIndex,
    )
    const priorAgentIdsForIndex = [
      skippedPhase.agentIds[skippedIndex],
      ...priorResultsForIndex.map(phaseResult => phaseResult.agentId),
    ].filter(
      (currentAgentId, index, agentIds): currentAgentId is string => Boolean(currentAgentId) && agentIds.indexOf(currentAgentId) === index,
    )
    const skippedResult = resultWithProgressMetrics(
      task,
      [agentId],
      {
        phaseId: skippedPhase.id,
        agentId,
        index: skippedIndex,
        status: 'skipped' as const,
      },
    )
    const skippedTask = {
      ...solidifiedTask,
      ...updateWorkflowAgentAttempt(solidifiedTask, agentId, 'skipped'),
      agentControllers,
      liveAgents,
      summary: `Workflow agent skipped by user: ${agentId}`,
      phases: solidifiedTask.phases.map(phase => {
        if (phase.id !== skippedPhase.id) return phase
        const nextPhase = {
          ...phase,
          failedAgentIds: phase.failedAgentIds.filter(
            currentAgentId => !priorAgentIdsForIndex.includes(currentAgentId) && currentAgentId !== agentId,
          ),
          skippedAgentIds: addUnique(
            phase.skippedAgentIds.filter(
              currentAgentId => !priorAgentIdsForIndex.includes(currentAgentId),
            ),
            agentId,
          ),
          completedAgentIds: addUnique(
            phase.completedAgentIds.filter(
              currentAgentId => !priorAgentIdsForIndex.includes(currentAgentId),
            ),
            agentId,
          ),
          agentIds: phase.agentIds[skippedIndex]
            ? phase.agentIds
                .map((currentAgentId, agentIndex) => agentIndex === skippedIndex ? agentId : currentAgentId)
                .filter((currentAgentId, agentIndex, agentIds) => agentIds.indexOf(currentAgentId) === agentIndex)
            : phase.agentIds,
          results: [...removePhaseResultsForIndex(phase.results, skippedIndex), skippedResult],
        }
        return {
          ...nextPhase,
          status: phaseCompleted(nextPhase) ? 'completed' as const : nextPhase.status,
          error: phaseCompleted(nextPhase) ? undefined : nextPhase.error,
        }
      }),
      results: [
        ...removeTaskResultsForPhaseIndex(solidifiedTask.results, skippedResult.phaseId, skippedResult.index),
        skippedResult,
      ],
    }
    return appendEvent(skippedTask, agentEvent(skippedTask, skippedPhase.id, agentId, 'skipped'))
  })
}

export function retryWorkflowAgent(
  taskId: string,
  agentId: string,
  setAppState: SetAppState,
): void {
  withWorkflowTask(taskId, setAppState, task => {
    if (task.status !== 'running' || !workflowAgentIsControllable(task, agentId)) return task
    let retryPhaseId: string | undefined
    let retryAgentId: string | undefined
    const controller = task.agentControllers?.[agentId]
    const activeAttempt = controller?.attemptId
      ? task.agentAttempts?.find(attempt => attempt.attemptId === controller.attemptId)
      : task.agentAttempts?.findLast(attempt => attempt.agentId === agentId && attempt.status === 'running')
    const logicalAgentId = controller?.logicalAgentId ?? activeAttempt?.logicalAgentId ?? agentId
    const retryAttempt = (controller?.attempt ?? activeAttempt?.attempt ?? 0) + 1
    const nextAgentId = `${logicalAgentId} (retry ${retryAttempt})`
    controller?.abortController.abort(WORKFLOW_AGENT_USER_RETRY_ABORT_REASON)
    const solidifiedTask = solidifyLiveAgentUsage(task, [agentId])
    const { [agentId]: _retriedController, ...agentControllers } = solidifiedTask.agentControllers ?? {}
    const { [agentId]: _retriedLiveAgent, ...liveAgents } = solidifiedTask.liveAgents ?? {}
    const retryTask = {
      ...solidifiedTask,
      agentControllers,
      liveAgents,
      currentAgentId: nextAgentId,
      summary: `Workflow agent retry requested by user: ${agentId}`,
      agentAttempts: (solidifiedTask.agentAttempts ?? []).map(attempt =>
        attempt.agentId === agentId && attempt.status === 'running'
          ? { ...attempt, status: 'interrupted' as const, error: WORKFLOW_AGENT_USER_RETRY_ABORT_REASON }
          : attempt,
      ),
      phases: solidifiedTask.phases.map(phase => {
        if (!phase.agentIds.includes(agentId)) return phase
        retryPhaseId = phase.id
        retryAgentId = nextAgentId
        const agentIndex = phase.agentIds.indexOf(agentId)
        const agentIds = phase.agentIds.map(current => current === agentId ? nextAgentId : current)
        return {
          ...phase,
          status: 'running' as const,
          agentIds,
          completedAgentIds: removeValue(phase.completedAgentIds, agentId),
          skippedAgentIds: removeValue(phase.skippedAgentIds, agentId),
          failedAgentIds: removeValue(phase.failedAgentIds, agentId),
          results: [
            ...phase.results.filter(result => result.agentId !== agentId),
            { phaseId: phase.id, agentId: nextAgentId, index: agentIndex, status: 'running' as const },
          ],
          error: undefined,
        }
      }),
      results: solidifiedTask.results.filter(result => result.agentId !== agentId),
      error: undefined,
    }
    return retryPhaseId && retryAgentId
      ? appendEvent(retryTask, agentEvent(retryTask, retryPhaseId, retryAgentId, 'running'))
      : task
  })
}
