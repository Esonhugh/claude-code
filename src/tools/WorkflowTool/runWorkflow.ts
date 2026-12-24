import { dirname } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import type { AssistantMessage, NormalizedUserMessage } from '../../types/message.js'
import type { PermissionMode } from '../../types/permissions.js'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import type { Tool, ToolUseContext } from '../../Tool.js'
import { generateTaskId } from '../../Task.js'
import {
  OUTPUT_FILE_TAG,
  STATUS_TAG,
  SUMMARY_TAG,
  TASK_ID_TAG,
  TASK_NOTIFICATION_TAG,
  TOOL_USE_ID_TAG,
  COMMAND_MESSAGE_TAG,
} from '../../constants/xml.js'
import { getCwd } from '../../utils/cwd.js'
import { createChildAbortController } from '../../utils/abortController.js'
import {
  classifyWorkflowAgentError,
  completeWorkflowAgent,
  completeWorkflowTask,
  failWorkflowAgent,
  failWorkflowTask,
  recordWorkflowAgentController,
  recordWorkflowAgentProgress,
  recordWorkflowAgentStarted,
  recordWorkflowEvent,
  registerWorkflowTask,
  shouldAutomaticallyRetryWorkflowAgent,
  startWorkflowPhase,
  workflowResumeCall,
  WORKFLOW_AGENT_SKIPPED_ABORT_REASON,
  WORKFLOW_AGENT_USER_RETRY_ABORT_REASON,
  type WorkflowAgentResult,
} from '../../tasks/LocalWorkflowTask/LocalWorkflowTask.js'
import type {
  WorkflowArgs,
  WorkflowDryRunPhase,
  WorkflowDryRunPlan,
  WorkflowPermissionMode,
  WorkflowProgressEvent,
} from './workflowSpec.js'
import {
  createWorkflowAgentEvent,
  createWorkflowLogEvent,
  createWorkflowPhaseEvent,
  createWorkflowProgressEvent,
} from './workflowEvents.js'
import {
  appendWorkflowRunEvent,
  completeWorkflowRunSession,
  failWorkflowRunSession,
  loadWorkflowRunSession,
  tryStartWorkflowRunSession,
  updateWorkflowRunSessionProgress,
  updateWorkflowRunSessionStatus,
  type WorkflowRunSession,
} from './workflowRunSessions.js'
import {
  createAgentCallIdentity,
  createWorkflowResumeCursor,
  recordResumeCacheEntry,
  type WorkflowResumeCacheEntry,
} from './workflowResumeCache.js'
import { createWorkflowRunId } from './workflowScriptPersistence.js'
import { workflowErrorMessage } from './workflowScriptParser.js'
import { workflowPhaseExecutionOrder } from './workflowPhaseScheduler.js'
import { getTaskOutputPath } from '../../utils/task/diskOutput.js'
import { emitTaskProgress } from '../../utils/task/sdkProgress.js'
import {
  createProgressTracker,
  isLocalAgentTask,
  killAsyncAgent,
  getProgressUpdate,
  updateProgressFromMessage,
} from '../../tasks/LocalAgentTask/LocalAgentTask.js'
import { enqueuePendingNotification } from '../../utils/messageQueueManager.js'
import { emitTaskTerminatedSdk } from '../../utils/sdkEventQueue.js'
import {
  applyRequestedAgentPermissionMode,
  capAgentPermissionMode,
} from '../AgentTool/permissionMode.js'
import { logForDebugging } from '../../utils/debug.js'
import { workflowRetryDebugMessage } from './workflowDiagnostics.js'
import { sleep } from '../../utils/sleep.js'
import { extractTextContent } from '../../utils/messages.js'
import { AgentApiError, observeAgentProgress } from '../AgentTool/agentToolUtils.js'

const AGENT_TOOL_NAMES = new Set(['Agent', 'Task'])
const TAG_CONTENT_ESCAPE = String.raw`([\s\S]*?)`
const COMMAND_MESSAGE_RE = new RegExp(`<${COMMAND_MESSAGE_TAG}>${TAG_CONTENT_ESCAPE}<\\/${COMMAND_MESSAGE_TAG}>`)

type AgentToolInput = {
  run_in_background: false
  description: string
  prompt: string
  subagent_type?: string
  model?: 'sonnet' | 'opus' | 'haiku'
  mode?: WorkflowPermissionMode
  name?: string
  team_name?: string
}

type AgentToolOutput = {
  status?: string
  content?: Array<{ type: string; text?: string }>
  totalTokens?: number
  totalToolUseCount?: number
  totalDurationMs?: number
}

type WorkflowResumeRuntime = {
  cursor: ReturnType<typeof createWorkflowResumeCursor>
  entries: WorkflowResumeCacheEntry[]
}

type WorkflowAgentRunResult = {
  result: WorkflowAgentResult
  cacheHit: boolean
}

type AgentProgressMetrics = {
  message?: AssistantMessage
  prompt?: string
  activities?: string[]
}

function compactToolInput(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const command = (input as { command?: unknown }).command
  if (typeof command === 'string' && command.trim() !== '') return command.trim()
  const prompt = (input as { prompt?: unknown }).prompt
  if (typeof prompt === 'string' && prompt.trim() !== '') return prompt.trim()
  return ''
}

function toolActivitiesFromAssistant(assistant: AssistantMessage): string[] {
  return assistant.message.content.flatMap(block => {
    if (block.type !== 'tool_use') return []
    const input = compactToolInput(block.input)
    return input ? [`${block.name}(${input})`] : [block.name]
  })
}

function commandActivityFromUser(user: NormalizedUserMessage): string | undefined {
  const text = user.message.content
    .map(block => block.type === 'text' ? block.text : '')
    .join('\n')
  const command = COMMAND_MESSAGE_RE.exec(text)?.[1]?.trim()
  if (!command) return undefined
  return text.includes('<skill-format>true</skill-format>') ? `Skill(${command})` : command
}

function agentProgressMetrics(progress: unknown): AgentProgressMetrics | undefined {
  if (!progress || typeof progress !== 'object' || !('data' in progress)) return undefined
  const data = (progress as { data?: unknown }).data
  if (!data || typeof data !== 'object' || (data as { type?: unknown }).type !== 'agent_progress') return undefined
  const prompt = (data as { prompt?: unknown }).prompt
  const message = (data as { message?: unknown }).message
  if (!message || typeof message !== 'object') {
    return typeof prompt === 'string' && prompt.trim() !== ''
      ? { prompt: prompt.trim() }
      : undefined
  }
  if ((message as { type?: unknown }).type === 'user') {
    const activity = commandActivityFromUser(message as NormalizedUserMessage)
    return typeof prompt === 'string' && prompt.trim() !== '' || activity
      ? {
          prompt: typeof prompt === 'string' && prompt.trim() !== '' ? prompt.trim() : undefined,
          activities: activity ? [activity] : undefined,
        }
      : undefined
  }
  if ((message as { type?: unknown }).type !== 'assistant') {
    return typeof prompt === 'string' && prompt.trim() !== ''
      ? { prompt: prompt.trim() }
      : undefined
  }
  const assistant = message as AssistantMessage
  return {
    message: assistant,
    prompt: typeof prompt === 'string' && prompt.trim() !== '' ? prompt.trim() : undefined,
    activities: toolActivitiesFromAssistant(assistant),
  }
}

export function findAgentTool(tools: readonly Tool[]): Tool | undefined {
  return tools.find(
    tool => AGENT_TOOL_NAMES.has(tool.name) || tool.aliases?.some(alias => AGENT_TOOL_NAMES.has(alias)),
  )
}

export async function callWorkflowAgent(agentTool: Tool, ...args: Parameters<Tool['call']>): Promise<Awaited<ReturnType<Tool['call']>>> {
  const [input, context, canUseTool, assistantMessage, onProgress] = args
  const signal = context.abortController.signal
  const setTasks = context.setAppStateForTasks ?? context.setAppState
  const owned = new Set<string>()
  let settled = false
  const stop = () => {
    for (const id of owned) {
      const task = context.getAppState().tasks[id]
      if (!isLocalAgentTask(task)) continue
      task.abortController?.abort(signal.reason)
      killAsyncAgent(id, setTasks)
    }
  }
  const callContext: ToolUseContext = {
    ...context,
    workflowAgentCall: true,
    modAgentStarted: launch => {
      setTasks(prev => {
        const task = Object.values(prev.tasks).find(task =>
          isLocalAgentTask(task) && task.agentId === launch.agentId,
        )
        if (!task) return prev
        owned.add(task.id)
        return { ...prev, tasks: { ...prev.tasks, [task.id]: { ...task, notified: true, awaitedByCaller: true } } }
      })
      if (signal.aborted) stop()
      context.modAgentStarted?.(launch)
    },
  }
  // A background worker's failure reaches us only as task.error; its last API error message
  // carries the usage-limit quota the workflow needs to wait for the reset.
  let rateLimitQuota: AssistantMessage['quotaLimits']
  // Its text too, which the agent's row shows as the API said it.
  let apiErrorText: string | undefined
  const removeProgressObserver = observeAgentProgress(callContext, message => {
    if (message.type === 'assistant') {
      apiErrorText = message.isApiErrorMessage ? extractTextContent(message.message.content, '\n').trim() || undefined : undefined
    }
    if (message.type === 'assistant' && message.isApiErrorMessage) {
      rateLimitQuota = message.error === 'rate_limit' ? message.quotaLimits : undefined
    }
    onProgress?.({
      toolUseID: context.toolUseId ?? assistantMessage?.message.id ?? '',
      data: { type: 'agent_progress', message },
    })
  })
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    const result = await agentTool.call(input, callContext, canUseTool, assistantMessage, onProgress)
    signal.throwIfAborted()
    const output = result.data as { status?: string; agentId?: string }
    if (output.status !== 'async_launched') {
      settled = true
      return result
    }
    const id = output.agentId
    const initial = typeof id === 'string' ? Object.values(context.getAppState().tasks).find(task =>
      isLocalAgentTask(task) && task.agentId === id && owned.has(task.id),
    ) : undefined
    if (!initial) throw new Error('Workflow Agent returned an unowned background task')
    logForDebugging(`[WorkflowAgent] awaiting background task=${initial.id} agent=${id}`)
    for (;;) {
      signal.throwIfAborted()
      const task = context.getAppState().tasks[initial.id]
      if (!isLocalAgentTask(task) || task.agentId !== id) throw new Error('Workflow Agent task disappeared')
      if (task.status === 'completed') {
        if (!task.result) throw new Error('Workflow Agent completed without its result')
        settled = true
        logForDebugging(`[WorkflowAgent] completed background task=${task.id} agent=${id} tokens=${task.result.totalTokens}`)
        return { ...result, data: { ...task.result, status: task.status } }
      }
      if (task.status === 'failed' || task.status === 'killed') {
        throw new AgentApiError(
          task.error ?? `Workflow Agent task ${task.status}`,
          task.status === 'failed' ? rateLimitQuota : undefined,
          task.status === 'failed' ? apiErrorText : undefined,
        )
      }
      await sleep(20, signal)
    }
  } finally {
    removeProgressObserver()
    signal.removeEventListener('abort', stop)
    if (!settled) stop()
  }
}

export function snapshotWorkflowAgentContext(
  mode: WorkflowPermissionMode | undefined,
  context: ToolUseContext,
): {
  identityMode: PermissionMode
  inputMode: WorkflowPermissionMode | undefined
  context: ToolUseContext
} {
  const inheritedPermissionContext = context.getAppState().toolPermissionContext
  const requestedMode = mode
  const permissionContext = requestedMode
    ? applyRequestedAgentPermissionMode(inheritedPermissionContext, requestedMode)
    : inheritedPermissionContext
  const effectiveMode = permissionContext.mode
  const inputMode =
    requestedMode && effectiveMode === requestedMode ? requestedMode : undefined
  // Agents keep reading the parent's current mode after launch; a phase mode
  // caps it, like an explicit Agent mode in runAgent.
  return {
    identityMode: effectiveMode,
    inputMode,
    context: requestedMode
      ? {
          ...context,
          getAppState: () => {
            const state = context.getAppState()
            const mode = capAgentPermissionMode(
              state.toolPermissionContext.mode,
              requestedMode,
            )
            return mode === state.toolPermissionContext.mode
              ? state
              : {
                  ...state,
                  toolPermissionContext: { ...state.toolPermissionContext, mode },
                }
          },
        }
      : context,
  }
}

function mapModel(model: string | undefined): 'sonnet' | 'opus' | 'haiku' | undefined {
  if (!model) return undefined
  if (model.includes('haiku')) return 'haiku'
  if (model.includes('opus')) return 'opus'
  if (model.includes('sonnet')) return 'sonnet'
  return undefined
}

export function workflowAbortStatus(reason: unknown): 'paused' | 'killed' | undefined {
  if (reason === 'workflow-paused') return 'paused'
  if (reason === 'workflow-killed') return 'killed'
  return undefined
}

function slug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function workflowTeamName(context: ToolUseContext): string | undefined {
  const state = context.getAppState()
  return state.teamContext?.teamName
}

export function workflowCwd(context: unknown): string {
  if (
    context &&
    typeof context === 'object' &&
    'getCwd' in context &&
    typeof (context as { getCwd?: unknown }).getCwd === 'function'
  ) {
    return (context as { getCwd: () => string }).getCwd()
  }
  return getCwd()
}

export function allocateWorkflowAgentNames(
  plan: WorkflowDryRunPlan,
  phase: WorkflowDryRunPhase,
  assigned = new Set<string>(),
  nextOccurrences = new Map<string, number>(),
): string[] {
  return Array.from({ length: phase.fanout }, (_, index) => {
    const requested = phase.agentLabels?.[index]
      || (phase.displayName && phase.fanout === 1
        ? phase.displayName
        : phase.displayName
          ? `${phase.displayName}-${index + 1}`
          : `${slug(plan.name) || 'workflow'}-${slug(phase.id) || 'phase'}-${index + 1}`)
    let agentId = requested
    let occurrence = nextOccurrences.get(requested) ?? 2
    while (assigned.has(agentId)) {
      agentId = `${requested} [${occurrence}]`
      occurrence++
    }
    nextOccurrences.set(requested, occurrence)
    assigned.add(agentId)
    return agentId
  })
}

function formatUpstreamOutputs(
  phase: WorkflowDryRunPhase,
  resultsByPhase: Map<string, WorkflowAgentResult[]>,
): string {
  if (phase.dependsOn.length === 0) return ''

  const lines = ['Upstream phase outputs:']
  for (const dependencyId of phase.dependsOn) {
    lines.push(`## ${dependencyId}`)
    for (const result of resultsByPhase.get(dependencyId) ?? []) {
      lines.push(`- ${result.agentId}: ${result.output ?? result.error ?? result.status}`)
    }
  }
  return lines.join('\n')
}

function formatRunArgs(runArgs: WorkflowArgs | undefined): string {
  if (runArgs === undefined || runArgs === null) return ''
  if (typeof runArgs === 'string') return runArgs.trim()
  return JSON.stringify(runArgs, null, 2)
}

export async function writeWorkflowResult(taskId: string, resultText: string): Promise<string> {
  const outputFile = getTaskOutputPath(taskId)
  await mkdir(dirname(outputFile), { recursive: true })
  await writeFile(outputFile, resultText)
  return outputFile
}

export function escapeXmlText(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export async function enqueueWorkflowNotification({
  taskId,
  toolUseId,
  summary,
  outputFile,
  resultText,
  status,
  failures = [],
  usage,
  setAppState,
}: {
  taskId: string
  toolUseId?: string
  summary: string
  outputFile: string
  resultText: string
  status: 'completed' | 'failed' | 'killed'
  failures?: string[]
  usage: { total_tokens: number; tool_uses: number; duration_ms: number }
  setAppState: ToolUseContext['setAppState']
}): Promise<void> {
  let shouldEnqueue = false
  setAppState(prev => {
    const task = prev.tasks[taskId]
    shouldEnqueue = task?.type === 'local_workflow' && !task.notified
    return prev
  })
  if (!shouldEnqueue) return
  const toolUseIdLine = toolUseId
    ? `\n<${TOOL_USE_ID_TAG}>${escapeXmlText(toolUseId)}</${TOOL_USE_ID_TAG}>`
    : ''
  const escapedResult = escapeXmlText(resultText)
  const truncatedResult = escapedResult.length > 8000
    ? `${escapedResult.slice(0, 8000)}\n... (truncated ${escapedResult.length - 8000} chars, full result in ${escapeXmlText(outputFile)})`
    : escapedResult
  const message = `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${escapeXmlText(taskId)}</${TASK_ID_TAG}>${toolUseIdLine}
<${OUTPUT_FILE_TAG}>${escapeXmlText(outputFile)}</${OUTPUT_FILE_TAG}>
<${STATUS_TAG}>${status}</${STATUS_TAG}>
<${SUMMARY_TAG}>${escapeXmlText(summary)}</${SUMMARY_TAG}>
<result>${truncatedResult}</result>${failures.length > 0 ? `\n<failures>${escapeXmlText(failures.join('\n'))}</failures>` : ''}
<usage><subagent_tokens>${usage.total_tokens}</subagent_tokens><tool_uses>${usage.tool_uses}</tool_uses><duration_ms>${usage.duration_ms}</duration_ms></usage>
</${TASK_NOTIFICATION_TAG}>`
  // Like official 2.1.329, SDK hosts get task_notification as the run ends,
  // before it leaves background_tasks_changed.
  emitTaskTerminatedSdk(taskId, status === 'killed' ? 'stopped' : status, { toolUseId, summary, outputFile, usage })
  await enqueuePendingNotification({ value: message, mode: 'task-notification', sdkTaskNotificationSent: true })
  setAppState(prev => {
    const task = prev.tasks[taskId]
    if (task?.type !== 'local_workflow' || task.notified) return prev
    return { ...prev, tasks: { ...prev.tasks, [taskId]: { ...task, notified: true } } }
  })
}

function buildAgentPrompt(
  phase: WorkflowDryRunPhase,
  index: number,
  resultsByPhase: Map<string, WorkflowAgentResult[]>,
  runArgs: WorkflowArgs | undefined,
  injectRunArgsIntoRootPrompt: boolean,
): string {
  const parts = [phase.agentPrompts?.[index] ?? phase.prompt]
  const upstream = formatUpstreamOutputs(phase, resultsByPhase)
  if (upstream) parts.push(upstream)
  // Inject runArgs into prompts for phases with no upstream dependencies
  // (root phases that need the user's input to operate)
  const formattedArgs = formatRunArgs(runArgs)
  if (injectRunArgsIntoRootPrompt && formattedArgs && phase.dependsOn.length === 0) {
    parts.push(`User input:\n${formattedArgs}`)
  }
  return parts.join('\n\n')
}

async function emitWorkflowEvent({
  cwd,
  session,
  taskId,
  event,
  setAppState,
}: {
  cwd: string
  session: WorkflowRunSession
  taskId: string
  event: WorkflowProgressEvent
  setAppState: ToolUseContext['setAppState']
}): Promise<WorkflowRunSession> {
  recordWorkflowEvent({ taskId, event, setAppState })
  return appendWorkflowRunEvent({ cwd, session, event })
}

function latestWorkflowTaskUsage(
  context: ToolUseContext,
  taskId: string,
): Pick<WorkflowRunSession, 'tokenCount' | 'toolUseCount'> {
  const task = context.getAppState().tasks[taskId]
  if (task?.type !== 'local_workflow') return {}
  return {
    tokenCount: task.tokenCount,
    toolUseCount: task.toolUseCount,
  }
}

export function extractAgentOutput(output: AgentToolOutput): string {
  const text = output.content
    ?.map(block => (block.type === 'text' ? block.text ?? '' : ''))
    .filter(Boolean)
    .join('\n')
    .trim()
  return text || output.status || 'completed'
}

function maxRetriesFor(plan: WorkflowDryRunPlan): number {
  return plan.defaults.maxRetries ?? 2
}

function formatAgentDescription(
  plan: WorkflowDryRunPlan,
  phase: WorkflowDryRunPhase,
  index: number,
  attempt: number,
  userRetryAttempt = 0,
): string {
  const base =
    phase.fanout > 1
      ? `${plan.name}: ${phase.id} ${index + 1}/${phase.fanout}`
      : `${plan.name}: ${phase.id}`
  const physicalAttempt = attempt + userRetryAttempt
  if (physicalAttempt === 0) return base
  return userRetryAttempt > 0
    ? `${base} retry ${physicalAttempt}`
    : `${base} retry ${attempt}/${maxRetriesFor(plan)}`
}

function retryAgentId(baseAgentId: string, physicalAttempt: number): string {
  return physicalAttempt > 0 ? `${baseAgentId} (retry ${physicalAttempt})` : baseAgentId
}

async function runPhaseAgentAttempt({
  agentTool,
  phase,
  agentId,
  index,
  attempt,
  plan,
  context,
  canUseTool,
  assistantMessage,
  taskId,
  prompt,
  workflowAbortController,
  permissionMode,
  userRetryAttempt = 0,
}: {
  agentTool: Tool
  phase: WorkflowDryRunPhase
  agentId: string
  index: number
  attempt: number
  plan: WorkflowDryRunPlan
  context: ToolUseContext
  canUseTool: CanUseToolFn
  assistantMessage: AssistantMessage
  taskId: string
  prompt: string
  workflowAbortController: AbortController
  permissionMode: WorkflowPermissionMode | undefined
  userRetryAttempt?: number
}): Promise<WorkflowAgentResult> {
  const description = formatAgentDescription(plan, phase, index, attempt, userRetryAttempt)
  const teamName =
    plan.defaults.execution === 'team' ? workflowTeamName(context) : undefined
  const input: AgentToolInput = {
    run_in_background: false,
    description,
    prompt,
    subagent_type: phase.agentType,
    model: mapModel(phase.model),
    mode: permissionMode,
    ...(teamName
      ? {
          name: agentId,
          team_name: teamName,
        }
      : {}),
  }
  const baseAgentId = agentId
  const physicalAttempt = attempt + userRetryAttempt
  const fallbackAgentId = retryAgentId(baseAgentId, physicalAttempt)
  const taskSetAppState = context.setAppStateForTasks ?? context.setAppState
  const appState = context.getAppState()
  const taskState = appState.tasks[taskId]
  const existingAttempt = taskState?.type === 'local_workflow'
    ? taskState.agentAttempts?.find(current =>
        current.phaseId === phase.id &&
        current.logicalAgentId === baseAgentId &&
        current.attempt === physicalAttempt,
      )
    : undefined
  recordWorkflowAgentStarted({
    taskId,
    phaseId: phase.id,
    agentId: fallbackAgentId,
    logicalAgentId: baseAgentId,
    attempt: physicalAttempt,
    retryOfAttemptId: physicalAttempt > 0
      ? `${phase.id}:${baseAgentId}:attempt:${physicalAttempt - 1}`
      : undefined,
    recordAttempt: !existingAttempt,
    index,
    setAppState: taskSetAppState,
  })
  logForDebugging(
    workflowRetryDebugMessage({
      event: 'workflow_worker_start',
      taskId,
      workflowRunId: taskState?.type === 'local_workflow' ? (taskState.workflowRunId ?? '') : '',
      phaseId: phase.id,
      logicalAgentId: baseAgentId,
      agentId: fallbackAgentId,
      attempt: physicalAttempt,
      workerIndex: index,
    }),
  )
  const progressStartTime = Date.now()
  let progressTokens = 0
  let progressToolUses = 0
  const progressTracker = createProgressTracker()
  emitTaskProgress({
    taskId,
    toolUseId: context.toolUseId,
    description: `${phase.id}: ${fallbackAgentId}`,
    startTime: progressStartTime,
    totalTokens: 0,
    toolUses: 0,
    lastToolName: fallbackAgentId,
    summary: `Workflow agent started: ${fallbackAgentId}`,
  })
  const agentAbortController = createChildAbortController(workflowAbortController)
  const attemptId = `${phase.id}:${baseAgentId}:attempt:${physicalAttempt}`
  recordWorkflowAgentController({
    taskId,
    agentId: fallbackAgentId,
    abortController: agentAbortController,
    setAppState: context.setAppStateForTasks ?? context.setAppState,
    logicalAgentId: baseAgentId,
    attempt: physicalAttempt,
    attemptId,
    index,
  })
  const agentContext = {
    ...context,
    abortController: agentAbortController,
    options: {
      ...context.options,
      disableNestedAgentTools: true,
    },
  }

  const stallMs = context.options.workflowAgentStallMs
  let lastProgress = Date.now()
  const stallTimer =
    stallMs !== undefined && Number.isFinite(stallMs) && stallMs > 0
      ? setInterval(() => {
          if (Date.now() - lastProgress > stallMs) {
            agentAbortController.abort('stalled')
          }
        }, Math.min(stallMs / 2, 30_000))
      : undefined

  let result: Awaited<ReturnType<Tool['call']>>
  try {
    result = await callWorkflowAgent(agentTool, input as never, agentContext, canUseTool, assistantMessage, progress => {
      lastProgress = Date.now()
      const metrics = agentProgressMetrics(progress)
      if (!metrics) return
      const previousTokens = progressTokens
      const previousToolUses = progressToolUses
      if (metrics.message) {
        updateProgressFromMessage(progressTracker, metrics.message)
        const update = getProgressUpdate(progressTracker)
        progressTokens = update.tokenCount
        progressToolUses = update.toolUseCount
      }
      emitTaskProgress({
        taskId,
        toolUseId: context.toolUseId,
        description: `${phase.id}: ${fallbackAgentId}`,
        startTime: progressStartTime,
        totalTokens: progressTokens,
        toolUses: progressToolUses,
        lastToolName: fallbackAgentId,
        summary: `Workflow agent running: ${fallbackAgentId}`,
      })
      const tokenDelta = progressTokens - previousTokens
      const toolUseDelta = progressToolUses - previousToolUses
      const activities = metrics.message
        ? toolUseDelta > 0 ? (metrics.activities?.slice(-toolUseDelta) ?? []) : []
        : (metrics.activities ?? [])
      const updates = activities.length > 0 ? activities : [undefined]
      for (const [activityIndex, activity] of updates.entries()) {
        recordWorkflowAgentProgress({
          taskId,
          agentId: fallbackAgentId,
          tokenCount: activityIndex === 0 ? tokenDelta : 0,
          toolUseCount: activity && metrics.message ? 1 : activityIndex === 0 ? toolUseDelta : 0,
          prompt: metrics.prompt,
          activity,
          setAppState: context.setAppStateForTasks ?? context.setAppState,
        })
      }
    })
  } catch (error) {
    if (agentAbortController.signal.reason === 'stalled') {
      throw new Error('stalled')
    }
    if (agentAbortController.signal.reason === WORKFLOW_AGENT_USER_RETRY_ABORT_REASON) {
      throw new Error(WORKFLOW_AGENT_USER_RETRY_ABORT_REASON)
    }
    if (agentAbortController.signal.reason === WORKFLOW_AGENT_SKIPPED_ABORT_REASON) {
      throw new Error(WORKFLOW_AGENT_SKIPPED_ABORT_REASON)
    }
    throw error
  } finally {
    clearInterval(stallTimer)
  }
  const output = result.data as AgentToolOutput
  if (agentAbortController.signal.reason === WORKFLOW_AGENT_USER_RETRY_ABORT_REASON) {
    throw new Error(WORKFLOW_AGENT_USER_RETRY_ABORT_REASON)
  }
  if (agentAbortController.signal.reason === WORKFLOW_AGENT_SKIPPED_ABORT_REASON) {
    throw new Error(WORKFLOW_AGENT_SKIPPED_ABORT_REASON)
  }
  if (output.status !== 'completed') {
    throw new Error(`Workflow agent returned non-completed status: ${output.status ?? 'unknown'}`)
  }
  emitTaskProgress({
    taskId,
    toolUseId: context.toolUseId,
    description: `${phase.id}: ${fallbackAgentId}`,
    startTime: progressStartTime,
    totalTokens: output.totalTokens ?? progressTokens,
    toolUses: output.totalToolUseCount ?? progressToolUses,
    lastToolName: fallbackAgentId,
    summary: `Workflow agent completed: ${fallbackAgentId}`,
  })
  const workflowResult: WorkflowAgentResult = {
    phaseId: phase.id,
    agentId: fallbackAgentId,
    index,
    status: 'completed',
    output: extractAgentOutput(output),
    tokenCount: output.totalTokens ?? progressTokens,
    toolUseCount: output.totalToolUseCount ?? progressToolUses,
    durationMs: output.totalDurationMs ?? 0,
  }
  completeWorkflowAgent({
    taskId,
    result: workflowResult,
    setAppState: context.setAppStateForTasks ?? context.setAppState,
    attemptId,
  })
  logForDebugging(
    workflowRetryDebugMessage({
      event: 'workflow_worker_terminal',
      taskId,
      workflowRunId: taskState?.type === 'local_workflow' ? (taskState.workflowRunId ?? '') : '',
      phaseId: phase.id,
      logicalAgentId: baseAgentId,
      agentId: fallbackAgentId,
      attempt: physicalAttempt,
      workerIndex: index,
      status: 'completed',
    }),
  )
  return workflowResult
}

async function runPhaseAgent({
  agentTool,
  phase,
  agentId,
  index,
  agentIndex,
  plan,
  context,
  canUseTool,
  assistantMessage,
  taskId,
  workflowAbortController,
  resultsByPhase,
  resumeRuntime,
  runArgs,
  injectRunArgsIntoRootPrompt,
  agentLaunch,
}: {
  agentTool: Tool
  phase: WorkflowDryRunPhase
  agentId: string
  index: number
  agentIndex: number
  plan: WorkflowDryRunPlan
  context: ToolUseContext
  canUseTool: CanUseToolFn
  assistantMessage: AssistantMessage
  taskId: string
  workflowAbortController: AbortController
  resultsByPhase: Map<string, WorkflowAgentResult[]>
  resumeRuntime: WorkflowResumeRuntime
  runArgs?: WorkflowArgs
  injectRunArgsIntoRootPrompt: boolean
  agentLaunch: ReturnType<typeof snapshotWorkflowAgentContext>
}): Promise<WorkflowAgentRunResult> {
  const prompt = buildAgentPrompt(phase, index, resultsByPhase, runArgs, injectRunArgsIntoRootPrompt)
  const identity = createAgentCallIdentity({
    index: agentIndex,
    phase: phase.id,
    prompt,
    opts: {
      label: agentId,
      model: phase.model,
      agentType: phase.agentType,
      permissionMode: agentLaunch.identityMode,
    },
  })
  const cacheLookup = resumeRuntime.cursor.lookup(agentIndex, identity)
  if (
    cacheLookup.cacheHit &&
    cacheLookup.result !== null &&
    typeof cacheLookup.result === 'object' &&
    (cacheLookup.result as { status?: unknown }).status === 'completed'
  ) {
    const cachedResult = cacheLookup.result as WorkflowAgentResult
    const result: WorkflowAgentResult = {
      ...cachedResult,
      phaseId: phase.id,
      agentId,
      index,
    }
    recordWorkflowAgentStarted({
      taskId,
      phaseId: phase.id,
      agentId,
      logicalAgentId: agentId,
      recordAttempt: false,
      index,
      setAppState: context.setAppStateForTasks ?? context.setAppState,
    })
    completeWorkflowAgent({
      taskId,
      result,
      setAppState: context.setAppStateForTasks ?? context.setAppState,
    })
    resumeRuntime.entries.push(recordResumeCacheEntry({
      index: agentIndex,
      identity,
      phase: phase.id,
      label: agentId,
      result,
    }))
    return { result, cacheHit: true }
  }

  let lastError: unknown
  let lastFailedResult: WorkflowAgentResult | undefined
  let userRetryAttempt = 0
  for (let attempt = 0; attempt <= maxRetriesFor(plan); attempt++) {
    try {
      const result = await runPhaseAgentAttempt({
        agentTool,
        phase,
        agentId,
        index,
        attempt,
        plan,
        context: agentLaunch.context,
        canUseTool,
        assistantMessage,
        taskId,
        prompt,
        workflowAbortController,
        permissionMode: agentLaunch.inputMode,
        userRetryAttempt,
      })
      resumeRuntime.entries.push(recordResumeCacheEntry({
        index: agentIndex,
        identity,
        phase: phase.id,
        label: result.agentId,
        result,
      }))
      return { result, cacheHit: false }
    } catch (error) {
      if (workflowAbortController.signal.aborted) throw error
      const baseAgentId = agentId
      const taskForLog = context.getAppState().tasks[taskId]
      const userRetryRequested = error instanceof Error && error.message === WORKFLOW_AGENT_USER_RETRY_ABORT_REASON
      if (userRetryRequested) {
        logForDebugging(
          workflowRetryDebugMessage({
            event: 'workflow_worker_user_retry',
            taskId,
            workflowRunId: taskForLog?.type === 'local_workflow' ? (taskForLog.workflowRunId ?? '') : '',
            phaseId: phase.id,
            logicalAgentId: baseAgentId,
            agentId: retryAgentId(baseAgentId, attempt + userRetryAttempt),
            attempt: attempt + userRetryAttempt,
          }),
        )
        userRetryAttempt += 1
        attempt -= 1
        continue
      }
      const currentTask = context.getAppState().tasks[taskId]
      const physicalAttempt = attempt + userRetryAttempt
      const currentAgentId = currentTask?.type === 'local_workflow'
        ? currentTask.phases.find(currentPhase => currentPhase.id === phase.id)?.agentIds[index]
          ?? retryAgentId(baseAgentId, physicalAttempt)
        : retryAgentId(baseAgentId, physicalAttempt)
      const currentResult = currentTask?.type === 'local_workflow'
        ? currentTask.phases.find(currentPhase => currentPhase.id === phase.id)?.results.find(result => result.index === index)
        : undefined
      if (currentResult?.status === 'skipped') {
        return { result: currentResult, cacheHit: false }
      }
      lastError = error
      const message = error instanceof Error ? error.message : String(error)
      const errorKind = classifyWorkflowAgentError(error)
      const retryable = shouldAutomaticallyRetryWorkflowAgent(errorKind)
      logForDebugging(
        workflowRetryDebugMessage({
          event: 'workflow_worker_fail',
          taskId,
          workflowRunId: currentTask?.type === 'local_workflow' ? (currentTask.workflowRunId ?? '') : '',
          phaseId: phase.id,
          logicalAgentId: baseAgentId,
          agentId: currentAgentId,
          attempt: physicalAttempt,
          workerIndex: index,
          errorKind,
          retryable,
        }),
      )
      const failedAttemptId = `${phase.id}:${baseAgentId}:attempt:${physicalAttempt}`
      failWorkflowAgent({
        taskId,
        phaseId: phase.id,
        agentId: currentAgentId,
        index,
        error: message,
        errorKind,
        setAppState: context.setAppStateForTasks ?? context.setAppState,
        attemptId: failedAttemptId,
      })
      const failedTask = context.getAppState().tasks[taskId]
      lastFailedResult = failedTask?.type === 'local_workflow'
        ? failedTask.results.find(
            result =>
              result.phaseId === phase.id &&
              result.index === index &&
              result.agentId === currentAgentId &&
              result.status === 'failed',
          )
        : undefined
      lastFailedResult ??= {
        phaseId: phase.id,
        agentId: currentAgentId,
        index,
        status: 'failed',
        error: message,
        errorKind,
      }
      if (retryable && attempt < maxRetriesFor(plan)) {
        logForDebugging(
          workflowRetryDebugMessage({
            event: 'workflow_worker_retry_scheduled',
            taskId,
            workflowRunId: currentTask?.type === 'local_workflow' ? (currentTask.workflowRunId ?? '') : '',
            phaseId: phase.id,
            logicalAgentId: baseAgentId,
            agentId: currentAgentId,
            attempt: physicalAttempt,
            workerIndex: index,
            errorKind,
            retryable: true,
            detail: `retry=${attempt + 1}/${maxRetriesFor(plan)}`,
          }),
        )
        continue
      }
      logForDebugging(
        workflowRetryDebugMessage({
          event: 'workflow_worker_terminal',
          taskId,
          workflowRunId: currentTask?.type === 'local_workflow' ? (currentTask.workflowRunId ?? '') : '',
          phaseId: phase.id,
          logicalAgentId: baseAgentId,
          agentId: currentAgentId,
          attempt: physicalAttempt,
          workerIndex: index,
          errorKind,
          retryable,
          status: 'failed',
        }),
      )
    }
  }
  if (lastFailedResult) return { result: lastFailedResult, cacheHit: false }
  throw lastError
}

export async function runWorkflowPlan({
  plan,
  context,
  canUseTool,
  assistantMessage,
  runArgs,
  workflowRunId = createWorkflowRunId(),
  scriptPath = plan.sourcePath,
  resumeFromRunId,
  injectRunArgsIntoRootPrompt = true,
}: {
  plan: WorkflowDryRunPlan
  context: ToolUseContext
  canUseTool: CanUseToolFn
  assistantMessage: AssistantMessage
  runArgs?: WorkflowArgs
  workflowRunId?: string
  scriptPath?: string
  resumeFromRunId?: string
  injectRunArgsIntoRootPrompt?: boolean
}): Promise<string> {
  if (plan.totalAgents === 0 && plan.scriptResult !== undefined) {
    return typeof plan.scriptResult === 'string'
      ? plan.scriptResult
      : JSON.stringify(plan.scriptResult)
  }

  const agentTool = findAgentTool(context.options.tools)
  if (!agentTool) {
    throw new Error('Workflow execution requires the Agent tool')
  }

  const setAppState = context.setAppStateForTasks ?? context.setAppState
  const teamName = plan.defaults.execution === 'team' ? workflowTeamName(context) : undefined
  const cwd = workflowCwd(context)
  const taskId = generateTaskId('local_workflow')
  const startedRun = await tryStartWorkflowRunSession({
    cwd,
    taskId,
    plan,
    runArgs,
    workflowRunId,
    scriptPath,
    resumeFromRunId,
  })
  let runSession = startedRun.session
  if (!startedRun.started) {
    return `Workflow run ${workflowRunId} is already ${runSession.status}. Task ID: ${runSession.taskId}`
  }

  let workflowTask: ReturnType<typeof registerWorkflowTask>
  try {
    workflowTask = registerWorkflowTask({
      plan,
      setAppState,
      toolUseId: context.toolUseId,
      runArgs,
      teamName,
      workflowRunId,
      scriptPath,
      defaultModel: context.options.mainLoopModel,
      taskId,
    })
  } catch (error) {
    await failWorkflowRunSession({
      cwd,
      session: runSession,
      results: [],
      error: workflowErrorMessage(
        error,
        'Workflow task registration failed without error details',
      ),
    })
    throw error
  }
  const priorSession = resumeFromRunId
    ? await loadWorkflowRunSession({ cwd, workflowRunId: resumeFromRunId })
    : undefined
  if (priorSession) {
    logForDebugging(
      workflowRetryDebugMessage({
        event: 'workflow_session_loaded',
        taskId: workflowTask.id,
        workflowRunId,
        phaseId: '-',
        logicalAgentId: '-',
        agentId: '-',
        attempt: 0,
        detail: `resume_entries=${priorSession.resumeCacheEntries.length}`,
      }),
    )
  }
  const resumeRuntime: WorkflowResumeRuntime = {
    cursor: createWorkflowResumeCursor(
      (priorSession?.resumeCacheEntries ?? []).filter(entry =>
        entry.result !== null &&
        typeof entry.result === 'object' &&
        (entry.result as { status?: unknown }).status === 'completed'
      ),
    ),
    entries: [],
  }
  const resultsByPhase = new Map<string, WorkflowAgentResult[]>()
  const assignedAgentIds = new Set<string>()
  const nextAgentLabelOccurrences = new Map<string, number>()
  let globalAgentIndex = 0

  const resumeCall = workflowResumeCall(workflowTask)
  const launchEnvelope = [
    `Workflow launched in background. Task ID: ${workflowTask.id}`,
    `Run ID: ${workflowRunId}`,
    ...(resumeCall
      ? [`To resume after editing the script: ${resumeCall} — completed agents return cached results.`]
      : []),
    'Use /workflows to watch live progress.',
  ].join('\n')

  const emit = async (event: WorkflowProgressEvent): Promise<void> => {
    runSession = await emitWorkflowEvent({
      cwd,
      session: runSession,
      taskId: workflowTask.id,
      event,
      setAppState,
    })
  }

  const workflowRun = (async () => {
    try {
      await emit(createWorkflowProgressEvent({
        workflowRunId,
        status: 'running',
        completedAgents: 0,
        totalAgents: plan.totalAgents,
      }))
    await emit(createWorkflowLogEvent({
      workflowRunId,
      message: `Workflow started: ${plan.name}`,
    }))

    for (const phase of workflowPhaseExecutionOrder(plan.phases)) {
      const phaseAgentIds = allocateWorkflowAgentNames(
        plan,
        phase,
        assignedAgentIds,
        nextAgentLabelOccurrences,
      )
      startWorkflowPhase(workflowTask.id, phase.id, setAppState)
      await emit(createWorkflowPhaseEvent({
        workflowRunId,
        phaseId: phase.id,
        status: 'running',
      }))
      const results: WorkflowAgentResult[] = []
      const batchSize = Math.min(phase.concurrency, plan.defaults.maxConcurrency)
      for (let index = 0; index < phase.fanout; index += batchSize) {
        const batchIndexes = Array.from(
          { length: Math.min(batchSize, phase.fanout - index) },
          (_, offset) => index + offset,
        )
        const batchRuns = batchIndexes.map(batchIndex => ({
          batchIndex,
          agentIndex: globalAgentIndex++,
        }))
        const batchSettled = await Promise.allSettled(
          batchRuns.map(batchRun =>
            runPhaseAgent({
              agentTool,
              phase,
              agentId: phaseAgentIds[batchRun.batchIndex]!,
              index: batchRun.batchIndex,
              agentIndex: batchRun.agentIndex,
              plan,
              context,
              canUseTool,
              assistantMessage,
              taskId: workflowTask.id,
              workflowAbortController: workflowTask.abortController!,
              resultsByPhase,
              resumeRuntime,
              runArgs,
              injectRunArgsIntoRootPrompt,
              agentLaunch: snapshotWorkflowAgentContext(
                phase.permissionMode,
                context,
              ),
            }),
          ),
        )
        if (workflowTask.abortController?.signal.aborted) {
          throw new Error('Workflow aborted')
        }
        const batchResults = batchSettled.flatMap(result =>
          result.status === 'fulfilled' ? [result.value] : [],
        )
        results.push(...batchResults.map(batchResult => batchResult.result))
        for (const batchResult of batchResults) {
          await emit(createWorkflowAgentEvent({
            workflowRunId,
            phaseId: phase.id,
            agentId: batchResult.result.agentId,
            status: batchResult.result.status,
            cacheHit: batchResult.cacheHit || undefined,
          }))
        }
        resultsByPhase.set(phase.id, results)
        runSession = await updateWorkflowRunSessionProgress({
          cwd,
          session: runSession,
          results: [...resultsByPhase.values()].flat(),
          resumeCacheEntries: resumeRuntime.entries,
          ...latestWorkflowTaskUsage(context, workflowTask.id),
        })
        const rejected = batchSettled.find(
          (result): result is PromiseRejectedResult =>
            result.status === 'rejected',
        )
        if (rejected) throw rejected.reason
      }
      const hasFailedResults = results.some(result => result.status === 'failed')
      if (hasFailedResults) {
        await emit(createWorkflowPhaseEvent({
          workflowRunId,
          phaseId: phase.id,
          status: 'failed',
        }))
        logForDebugging(
          workflowRetryDebugMessage({
            event: 'workflow_phase_terminal',
            taskId: workflowTask.id,
            workflowRunId,
            phaseId: phase.id,
            logicalAgentId: '-',
            agentId: '-',
            attempt: 0,
            status: 'failed',
          }),
        )
        throw new Error(`Workflow phase "${phase.id}" failed`)
      }
      await emit(createWorkflowPhaseEvent({
        workflowRunId,
        phaseId: phase.id,
        status: 'completed',
      }))
      logForDebugging(
        workflowRetryDebugMessage({
          event: 'workflow_phase_terminal',
          taskId: workflowTask.id,
          workflowRunId,
          phaseId: phase.id,
          logicalAgentId: '-',
          agentId: '-',
          attempt: 0,
          status: 'completed',
        }),
      )
      await emit(createWorkflowProgressEvent({
        workflowRunId,
        status: 'running',
        completedAgents: [...resultsByPhase.values()].flat().length,
        totalAgents: plan.totalAgents,
      }))
    }
    const allResults = [...resultsByPhase.values()].flat()
    completeWorkflowTask(workflowTask.id, setAppState)
    const workflowTaskUsage = latestWorkflowTaskUsage(context, workflowTask.id)
    await emit(createWorkflowProgressEvent({
      workflowRunId,
      status: 'completed',
      completedAgents: allResults.length,
      totalAgents: plan.totalAgents,
    }))
      await completeWorkflowRunSession({
        cwd,
        session: runSession,
        results: allResults,
        resumeCacheEntries: resumeRuntime.entries,
        ...workflowTaskUsage,
      })
      const resultText = allResults.map(result => `## ${result.agentId}\n${result.output ?? result.error ?? result.status}`).join('\n\n') || `Workflow completed. ${allResults.length} agents.`
      const outputFile = await writeWorkflowResult(
        workflowTask.id,
        resultText,
      )
      const summary = `Dynamic workflow "${plan.description}" completed`
      await enqueueWorkflowNotification({
        taskId: workflowTask.id,
        toolUseId: context.toolUseId,
        summary,
        outputFile,
        resultText,
        status: 'completed',
        setAppState,
        usage: {
          total_tokens: workflowTaskUsage.tokenCount ?? 0,
          tool_uses: workflowTaskUsage.toolUseCount ?? 0,
          duration_ms: Date.now() - workflowTask.startTime,
        },
      })
    } catch (error) {
    const abortStatus = workflowAbortStatus(workflowTask.abortController?.signal.reason)
    const allResults = [...resultsByPhase.values()].flat()
      if (abortStatus) {
        const abortedUsage = latestWorkflowTaskUsage(context, workflowTask.id)
        await updateWorkflowRunSessionProgress({
          cwd,
          session: runSession,
          results: allResults,
          resumeCacheEntries: resumeRuntime.entries,
          ...abortedUsage,
        })
        await updateWorkflowRunSessionStatus({
          cwd,
          workflowRunId,
          status: abortStatus,
          ...(abortStatus === 'paused'
            ? { resumePrompt: workflowResumeCall({ ...workflowTask, workflowRunId, scriptPath }) }
            : {}),
        })
        if (abortStatus === 'killed') {
          const summary = `Dynamic workflow "${plan.description}" stopped`
          const resultText = allResults.map(result => `## ${result.agentId}\n${result.output ?? result.error ?? result.status}`).join('\n\n') || summary
          const outputFile = await writeWorkflowResult(workflowTask.id, resultText)
          await enqueueWorkflowNotification({
            taskId: workflowTask.id, toolUseId: context.toolUseId,
            status: 'killed', summary, resultText, outputFile, setAppState,
            usage: {
              total_tokens: abortedUsage.tokenCount ?? 0,
              tool_uses: abortedUsage.toolUseCount ?? 0,
              duration_ms: Date.now() - workflowTask.startTime,
            },
          })
        }
        return
      }

      // Abort remaining agents on workflow failure
      workflowTask.abortController?.abort()
      const message = error instanceof Error ? error.message : String(error)
      failWorkflowTask(workflowTask.id, message, setAppState)
      const workflowTaskUsage = latestWorkflowTaskUsage(context, workflowTask.id)
      await emit(createWorkflowProgressEvent({
        workflowRunId,
        status: 'failed',
        completedAgents: allResults.length,
        totalAgents: plan.totalAgents,
      }))
      await failWorkflowRunSession({
        cwd,
        session: runSession,
        results: allResults,
        error: message,
        resumeCacheEntries: resumeRuntime.entries,
        ...workflowTaskUsage,
      })
      const resultText = [message, ...allResults.map(result => `## ${result.agentId}\n${result.output ?? result.error ?? result.status}`)].join('\n\n')
      const outputFile = await writeWorkflowResult(workflowTask.id, resultText)
      const summary = `Dynamic workflow "${plan.description}" failed: ${message}`
      await enqueueWorkflowNotification({
        taskId: workflowTask.id, toolUseId: context.toolUseId,
        status: 'failed', summary, resultText, outputFile, setAppState,
        usage: {
          total_tokens: workflowTaskUsage.tokenCount ?? 0,
          tool_uses: workflowTaskUsage.toolUseCount ?? 0,
          duration_ms: Date.now() - workflowTask.startTime,
        },
      })
    }
  })()

  if (context.options.workflowRunInForeground) {
    await workflowRun
  }
  return launchEnvelope
}
