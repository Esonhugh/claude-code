import { getSdkAgentProgressSummariesEnabled } from '../../bootstrap/state.js'
import {
  OUTPUT_FILE_TAG,
  STATUS_TAG,
  SUMMARY_TAG,
  TASK_ID_TAG,
  TASK_NOTIFICATION_TAG,
  TASK_RUN_ID_TAG,
  TOOL_USE_ID_TAG,
  WORKTREE_BRANCH_TAG,
  WORKTREE_PATH_TAG,
  WORKTREE_TAG,
} from '../../constants/xml.js'
import { abortSpeculation } from '../../services/PromptSuggestion/speculation.js'
import type { AppState } from '../../state/AppState.js'
import type { SetAppState, Task, TaskStateBase } from '../../Task.js'
import { createTaskStateBase } from '../../Task.js'
import type { Tools } from '../../Tool.js'
import { findToolByName } from '../../Tool.js'
import type { AgentToolResult } from '../../tools/AgentTool/agentToolUtils.js'
import type { AgentDefinition } from '../../tools/AgentTool/loadAgentsDir.js'
import type { SubagentKillReason, SubagentOutcome } from '../../tools/AgentTool/subagentStats.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from '../../tools/SyntheticOutputTool/SyntheticOutputTool.js'
import { asAgentId, type AgentId } from '../../types/ids.js'
import type { Message, MessageOrigin } from '../../types/message.js'
import {
  createAbortController,
  createChildAbortController,
} from '../../utils/abortController.js'
import { registerCleanup } from '../../utils/cleanupRegistry.js'
import { getToolSearchOrReadInfo } from '../../utils/collapseReadSearch.js'
import {
  dequeueAllMatching,
  enqueuePendingNotification,
} from '../../utils/messageQueueManager.js'
import { getAgentTranscriptPath, markAgentMetadataStoppedByUser } from '../../utils/sessionStorage.js'
import { logForDebugging } from '../../utils/debug.js'
import { escapeXml } from '../../utils/xml.js'
import {
  evictTaskOutput,
  getTaskOutputPath,
  initTaskOutputAsSymlink,
} from '../../utils/task/diskOutput.js'
import {
  PANEL_GRACE_MS,
  registerTask,
  updateTaskState,
} from '../../utils/task/framework.js'
import { emitTaskProgress } from '../../utils/task/sdkProgress.js'
import { emitTaskTerminatedSdk, getTaskRunId } from '../../utils/sdkEventQueue.js'
import type { SdkHandbackReport } from '../../utils/sdkEventQueue.js'
import type { SubagentHandbackOutcome } from '../../utils/subagentHandback.js'
import type { TaskState } from '../types.js'
import { SEND_MESSAGE_TOOL_NAME } from '../../tools/SendMessageTool/constants.js'

export type ToolActivity = {
  toolName: string
  input: Record<string, unknown>
  /** Pre-computed activity description from the tool, e.g. "Reading src/foo.ts" */
  activityDescription?: string
  /** Pre-computed: true if this is a search operation (Grep, Glob, etc.) */
  isSearch?: boolean
  /** Pre-computed: true if this is a read operation (Read, cat, etc.) */
  isRead?: boolean
}

export type AgentProgress = {
  toolUseCount: number
  tokenCount: number
  lastActivity?: ToolActivity
  recentActivities?: ToolActivity[]
  summary?: string
}

const MAX_RECENT_ACTIVITIES = 5

export type ProgressTracker = {
  toolUseCount: number
  // External token surfaces report the latest complete response context size.
  // Keep the latest assistant message's full usage snapshot; updates to the same
  // UUID replace that snapshot instead of accumulating lifecycle usage.
  latestTokenCount: number
  latestAssistantSequence: number
  assistantMessageSnapshots: Map<
    string,
    { inputTokens: number; outputTokens: number; sequence: number }
  >
  nextAssistantMessageSequence: number
  seenToolUseIds: Set<string>
  recentActivities: ToolActivity[]
}

export function createProgressTracker(): ProgressTracker {
  return {
    toolUseCount: 0,
    latestTokenCount: 0,
    latestAssistantSequence: -1,
    assistantMessageSnapshots: new Map(),
    nextAssistantMessageSequence: 0,
    seenToolUseIds: new Set(),
    recentActivities: [],
  }
}

export function getTokenCountFromTracker(tracker: ProgressTracker): number {
  return tracker.latestTokenCount
}

/**
 * Resolver function that returns a human-readable activity description
 * for a given tool name and input. Used to pre-compute descriptions
 * from Tool.getActivityDescription() at recording time.
 */
export type ActivityDescriptionResolver = (
  toolName: string,
  input: Record<string, unknown>,
) => string | undefined

export function updateProgressFromMessage(
  tracker: ProgressTracker,
  message: Message,
  resolveActivityDescription?: ActivityDescriptionResolver,
  tools?: Tools,
): void {
  if (message.type !== 'assistant') {
    return
  }

  const usage = message.message.usage
  const inputTokens =
    usage.input_tokens +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0)
  const outputTokens = usage.output_tokens
  const previousSnapshot = tracker.assistantMessageSnapshots.get(message.uuid)
  const sequence =
    previousSnapshot?.sequence ?? tracker.nextAssistantMessageSequence++

  tracker.assistantMessageSnapshots.set(message.uuid, {
    inputTokens,
    outputTokens,
    sequence,
  })

  if (sequence >= tracker.latestAssistantSequence) {
    tracker.latestAssistantSequence = sequence
    tracker.latestTokenCount = inputTokens + outputTokens
  }

  message.message.content.forEach((content, index) => {
    if (content.type === 'tool_use') {
      const toolUseKey = content.id ?? `${message.uuid}:${index}`
      if (tracker.seenToolUseIds.has(toolUseKey)) {
        return
      }
      tracker.seenToolUseIds.add(toolUseKey)
      tracker.toolUseCount++
      // Omit StructuredOutput from preview - it's an internal tool
      if (content.name !== SYNTHETIC_OUTPUT_TOOL_NAME) {
        const input = content.input as Record<string, unknown>
        const classification = tools
          ? getToolSearchOrReadInfo(content.name, input, tools)
          : undefined
        tracker.recentActivities.push({
          toolName: content.name,
          input,
          activityDescription: resolveActivityDescription?.(
            content.name,
            input,
          ),
          isSearch: classification?.isSearch,
          isRead: classification?.isRead,
        })
      }
    }
  })
  while (tracker.recentActivities.length > MAX_RECENT_ACTIVITIES) {
    tracker.recentActivities.shift()
  }
}

export function getProgressUpdate(tracker: ProgressTracker): AgentProgress {
  return {
    toolUseCount: tracker.toolUseCount,
    tokenCount: getTokenCountFromTracker(tracker),
    lastActivity:
      tracker.recentActivities.length > 0
        ? tracker.recentActivities[tracker.recentActivities.length - 1]
        : undefined,
    recentActivities: [...tracker.recentActivities],
  }
}

export function refreshLastAssistantProgress(
  tracker: ProgressTracker,
  messages: Message[],
  resolveActivityDescription?: ActivityDescriptionResolver,
  tools?: Tools,
): void {
  const lastAssistant = messages.findLast(
    (message): message is Extract<Message, { type: 'assistant' }> =>
      message.type === 'assistant',
  )
  if (!lastAssistant) return
  updateProgressFromMessage(
    tracker,
    lastAssistant,
    resolveActivityDescription,
    tools,
  )
}

/**
 * Creates an ActivityDescriptionResolver from a tools list.
 * Looks up the tool by name and calls getActivityDescription if available.
 */
export function createActivityDescriptionResolver(
  tools: Tools,
): ActivityDescriptionResolver {
  return (toolName, input) => {
    const tool = findToolByName(tools, toolName)
    return tool?.getActivityDescription?.(input) ?? undefined
  }
}

export type LocalAgentTaskState = TaskStateBase & {
  type: 'local_agent'
  /** Set only by an explicit user stop, never by a model/system abort. */
  stoppedByUser?: boolean
  /** Set when a model stopped it with TaskStop. */
  stoppedByParent?: boolean
  agentId: string
  prompt: string
  selectedAgent?: AgentDefinition
  agentType: string
  parentAgentId?: string
  /** Agent whose turn receives this task's notifications; separate from transcript lineage. */
  ownerAgentId?: string
  /** A workflow agent() call awaits this agent and reports it with the workflow. */
  awaitedByCaller?: boolean
  /** Saved fork skill identity corroborates permission scoping on resume. */
  forkedSkillName?: string
  resuming?: boolean
  spawnedBy?: string
  isIdle?: boolean
  finalizing?: boolean
  keepaliveReasons?: Set<string>
  /** The owner was told this run stopped with its own background work still running. */
  waitingNotice?: boolean
  spawnDepth: number
  /** The Agent tool spawn this task counts toward in result.subagent_stats. */
  spawnedSubagent?: SubagentOutcome
  model?: string
  /** Its own directory: a worktree or an explicit cwd; absent when it works in the session's. */
  cwd?: string
  abortController?: AbortController
  unregisterCleanup?: () => void
  error?: string
  warnings?: string[]
  result?: AgentToolResult
  progress?: AgentProgress
  retrieved: boolean
  messages?: Message[]
  // Track what we last reported for computing deltas
  lastReportedToolCount: number
  lastReportedTokenCount: number
  // Whether the task has been backgrounded (false = foreground running, true = backgrounded)
  isBackgrounded: boolean
  // Messages queued mid-turn via SendMessage (strings) or typed by the user
  // into this agent (fromUser), drained at tool-round boundaries
  pendingMessages: PendingMessage[]
  // Typed by the user straight into this agent since its last notification;
  // the notification tells the parent, which never saw them.
  userMessages?: string[]
  // UI is holding this task: blocks eviction, enables stream-append, triggers
  // disk bootstrap. Set by enterTeammateView. Separate from viewingAgentTaskId
  // (which is "what am I LOOKING at") — retain is "what am I HOLDING."
  retain: boolean
  // Bootstrap has read the sidechain JSONL and UUID-merged into messages.
  // One-shot per retain cycle; stream appends from there.
  diskLoaded: boolean
  // Panel visibility deadline. undefined = no deadline (running or retained);
  // timestamp = hide + GC-eligible after this time. Set at terminal transition
  // and on unselect; cleared on retain.
  evictAfter?: number
}

export function isLocalAgentTask(task: unknown): task is LocalAgentTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    task.type === 'local_agent'
  )
}

export function isLiveLocalAgentTask(task: unknown): task is LocalAgentTaskState {
  return isLocalAgentTask(task) && (task.status === 'running' ||
    task.status === 'completed' && (task.keepaliveReasons?.size ?? 0) > 0)
}

function retainAgentForChild(ownerId: string | undefined, childId: string, setAppState: SetAppState): void {
  if (!ownerId || ownerId === childId) return
  updateTaskState<LocalAgentTaskState>(ownerId, setAppState, task => {
    if (!isLiveLocalAgentTask(task)) return task
    return {...task, keepaliveReasons: new Set(task.keepaliveReasons).add(`agent:${childId}`), evictAfter: undefined}
  })
}

/**
 * A local_agent task that the CoordinatorTaskPanel manages (not main-session).
 * These render in the panel instead of the background-task pill.
 * This is the ONE predicate that all pill/panel filters must agree on — if
 * the gate changes, change it here.
 */
export function isPanelAgentTask(t: unknown): t is LocalAgentTaskState {
  return isLocalAgentTask(t) && t.agentType !== 'main-session' && t.parentAgentId === undefined
}

/**
 * A background subagent that finished cleanly. Official 2.1.311 drops it from
 * the agent panel right away and lists it under /tasks "Completed" until it is
 * evicted.
 */
export function isCompletedBackgroundAgent(t: unknown): t is LocalAgentTaskState {
  return isLocalAgentTask(t) && t.status === 'completed' && t.agentType !== 'main-session' &&
    t.isBackgrounded && (t.keepaliveReasons?.size ?? 0) === 0
}

export type PendingMessage = string | { text: string; fromUser: true } | { text: string; origin: Extract<MessageOrigin, { kind: 'peer' }> }

export const pendingMessageText = (msg: PendingMessage): string => (typeof msg === 'string' ? msg : msg.text)

export function queuePendingMessage(
  taskId: string,
  msg: PendingMessage,
  setAppState: (f: (prev: AppState) => AppState) => void,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => ({
    ...task,
    pendingMessages: [...task.pendingMessages, msg],
  }))
}

/**
 * Append a message to task.messages so it appears in the viewed transcript
 * immediately. Caller constructs the Message (breaks the messages.ts cycle).
 * queuePendingMessage and resumeAgentBackground route the prompt to the
 * agent's API input but don't touch the display.
 */
export function appendMessageToLocalAgent(
  taskId: string,
  message: Message,
  setAppState: (f: (prev: AppState) => AppState) => void,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => ({
    ...task,
    messages: [...(task.messages ?? []), message],
  }))
}

export function drainPendingMessages(
  taskId: string,
  getAppState: () => AppState,
  setAppState: (f: (prev: AppState) => AppState) => void,
): PendingMessage[] {
  const task = getAppState().tasks[taskId]
  if (!isLocalAgentTask(task) || task.pendingMessages.length === 0) {
    return []
  }
  const drained = task.pendingMessages
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, t => ({
    ...t,
    pendingMessages: [],
  }))
  return drained
}

// Task ids whose terminal notification is being enqueued (see enqueueAgentNotification).
const notificationsInFlight = new Set<string>()
const NOTIFICATION_RESULT_MAX_CHARS = 8000

/**
 * Enqueue an agent notification to the message queue.
 */
export function enqueueAgentNotification({
  taskId,
  description,
  status,
  error,
  setAppState,
  finalMessage,
  usage,
  toolUseId,
  worktreePath,
  worktreeBranch,
  waiting,
  turnLimit,
  consumed,
  summaryIsReport,
  handback,
  handbackReport,
}: {
  taskId: string
  description: string
  status: 'completed' | 'failed' | 'killed'
  /** agent.report consumed the report for this reason: the parent is not told. */
  consumed?: string
  /** Interim notice: the agent stopped with its own background work still running. */
  waiting?: boolean
  /** The agent stopped at its maxTurns limit; its result is partial. */
  turnLimit?: number
  /** SDK hosts: the result is the report its owner is given, with no review to come. */
  summaryIsReport?: boolean
  /** SDK hosts: how a hand-back's report reached the owner, and the report a 'send' or 'flagged' one delivered. */
  handback?: SubagentHandbackOutcome
  handbackReport?: SdkHandbackReport
  error?: string
  setAppState: SetAppState
  finalMessage?: string
  usage?: {
    totalTokens: number
    toolUses: number
    durationMs: number
  }
  toolUseId?: string
  worktreePath?: string
  worktreeBranch?: string
}): void {
  // Check whether another terminal path already delivered this notification.
  // `notified` is set only after the enqueue settles successfully so a failed
  // enqueue stays retryable; the in-flight set dedupes concurrent terminal
  // paths synchronously while that enqueue is pending.
  let shouldEnqueue = false
  let routedAgentId: AgentId | undefined
  let ownerTaskId: string | undefined
  let runId: string | undefined
  let stoppedBy = ''
  let userMessages: string[] | undefined
  setAppState(prev => {
    const task = prev.tasks[taskId]
    if (!isLocalAgentTask(task) || task.notified || notificationsInFlight.has(taskId)) {
      return prev
    }

    shouldEnqueue = true
    runId = getTaskRunId(taskId)
    userMessages = task.userMessages
    stoppedBy = task.stoppedByUser ? ' by user' : task.stoppedByParent ? ' by Claude' : ''
    ownerTaskId = task.ownerAgentId
    if (ownerTaskId) {
      const parentTask = prev.tasks[ownerTaskId]
      if (isLiveLocalAgentTask(parentTask)) {
        routedAgentId = asAgentId(ownerTaskId)
      }
    }

    return userMessages && consumed === undefined ? { ...prev, tasks: { ...prev.tasks, [taskId]: { ...task, userMessages: undefined } } } : prev
  })

  if (!shouldEnqueue) return
  if (consumed !== undefined) {
    // The parent waits no longer; SDK consumers still see the end, with no output file named.
    // Like official 2.1.329, the summary is the description: the reason is the mod's, for the model.
    // Its report is then only that reason, a harness note, so summary_is_report never holds; a
    // withheld hand-back stays withheld, with no report to render.
    emitTaskTerminatedSdk(taskId, status === 'killed' ? 'stopped' : status, {
      runId,
      toolUseId,
      parentTaskId: ownerTaskId ?? null,
      summary: description,
      ...(status === 'completed' && handback === 'withheld' && { handback }),
      usage: usage && {
        total_tokens: usage.totalTokens,
        tool_uses: usage.toolUses,
        duration_ms: usage.durationMs,
      },
    })
    updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => ({ ...task, notified: true, waitingNotice: undefined }))
    return
  }

  // Abort any active speculation — background task state changed, so speculated
  // results may reference stale task output. The prompt suggestion text is
  // preserved; only the pre-computed response is discarded.
  abortSpeculation(setAppState)

  const summaryText =
    status === 'completed'
      ? `Agent "${description}" ${waiting ? 'is waiting on its own background work' : turnLimit !== undefined ? `stopped at its ${turnLimit}-turn limit (partial result; ${SEND_MESSAGE_TOOL_NAME} to task-id to continue)` : 'finished'}`
      : status === 'failed'
        ? `Agent "${description}" failed: ${error || 'Unknown error'}`
        : `Agent "${description}" was stopped${stoppedBy}`
  const summary = escapeXml(summaryText)

  const outputPath = getTaskOutputPath(taskId)
  const toolUseIdLine = toolUseId
    ? `\n<${TOOL_USE_ID_TAG}>${escapeXml(toolUseId)}</${TOOL_USE_ID_TAG}>`
    : ''
  // A queued report can outlive this run or be rerouted to main. Keep its original identity.
  const runIdLine = runId ? `\n<${TASK_RUN_ID_TAG}>${escapeXml(runId)}</${TASK_RUN_ID_TAG}>` : ''
  const escapedResult = finalMessage ? escapeXml(finalMessage) : ''
  const truncatedResult = escapedResult.length > NOTIFICATION_RESULT_MAX_CHARS
    ? `${escapedResult.slice(0, NOTIFICATION_RESULT_MAX_CHARS)}\n... (truncated ${escapedResult.length - NOTIFICATION_RESULT_MAX_CHARS} chars, full result in ${escapeXml(outputPath)})`
    : escapedResult
  const noteSection = waiting
    ? '\n<note>This agent stopped with background work of its own still running. It may resume on its own when that work completes or reports, and the same task-id notifies again if it does; the result below may be interim.</note>'
    : '\n<note>A task-notification fires each time this agent stops with no live background children of its own. The user can send it another message and resume it, so the same task-id may notify more than once.</note>'
  const resultSection = finalMessage ? `\n<result>${truncatedResult}</result>` : ''
  const userSection = userMessages?.length
    ? `\n<user-messages>Your user typed these messages straight into this agent. They are the user's own words, not yours and not the agent's; you had not seen them:\n${userMessages.map(text => `- ${escapeXml(text)}`).join('\n')}\n</user-messages>`
    : ''
  const usageSection = usage
    ? `\n<usage><subagent_tokens>${usage.totalTokens}</subagent_tokens><tool_uses>${usage.toolUses}</tool_uses><duration_ms>${usage.durationMs}</duration_ms></usage>`
    : ''
  const worktreeSection = worktreePath
    ? `\n<${WORKTREE_TAG}><${WORKTREE_PATH_TAG}>${escapeXml(worktreePath)}</${WORKTREE_PATH_TAG}>${worktreeBranch ? `<${WORKTREE_BRANCH_TAG}>${escapeXml(worktreeBranch)}</${WORKTREE_BRANCH_TAG}>` : ''}</${WORKTREE_TAG}>`
    : ''

  const message = `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${escapeXml(taskId)}</${TASK_ID_TAG}>${runIdLine}${toolUseIdLine}
<${OUTPUT_FILE_TAG}>${escapeXml(outputPath)}</${OUTPUT_FILE_TAG}>
<${STATUS_TAG}>${status}</${STATUS_TAG}>
<${SUMMARY_TAG}>${summary}</${SUMMARY_TAG}>${noteSection}${userSection}${resultSection}${usageSection}${worktreeSection}
</${TASK_NOTIFICATION_TAG}>`

  // Like official 2.1.329, SDK consumers get task_notification as the agent
  // stops, before it leaves background_tasks_changed. A finished agent's
  // summary is its result text and carries its usage; a failed one's is the
  // error it failed on, a stopped one's its description.
  emitTaskTerminatedSdk(taskId, status === 'killed' ? 'stopped' : status, {
    runId,
    toolUseId,
    parentTaskId: ownerTaskId ?? null,
    notificationToMain: ownerTaskId !== undefined && routedAgentId === undefined,
    summary:
      status === 'completed'
        ? !waiting && finalMessage ? finalMessage : summaryText
        : status === 'failed' ? error || 'Unknown error' : description,
    outputFile: outputPath,
    waiting,
    summaryIsReport: status === 'completed' && !waiting && summaryIsReport && !!finalMessage,
    ...(status === 'completed' && handback !== undefined && { handback, handbackReport }),
    usage: status === 'completed' && usage ? {
      total_tokens: usage.totalTokens,
      tool_uses: usage.toolUses,
      duration_ms: usage.durationMs,
    } : undefined,
  })
  const markNotified = () =>
    updateTaskState<LocalAgentTaskState>(taskId, setAppState, task =>
      // A wake can re-register the agent before the interim notice settles; that new run notifies on its own.
      waiting && task.status === 'running' ? task : {
        ...task,
        notified: true,
        waitingNotice: waiting,
      })
  const pending = enqueuePendingNotification({
    value: message,
    mode: 'task-notification',
    // Like official 2.1.311: a running turn picks it up between tool rounds.
    priority: 'next',
    agentId: routedAgentId,
    taskId,
    sdkTaskNotificationSent: true,
  })
  if (!pending) {
    markNotified()
    return
  }
  notificationsInFlight.add(taskId)
  void pending
    .then(markNotified, error => {
      logForDebugging(
        `[AgentLifecycle] notification_enqueue_failed agent_id=${taskId}: ${error}`,
        { level: 'warn' },
      )
    })
    .finally(() => {
      notificationsInFlight.delete(taskId)
    })
}

/**
 * Hand notifications addressed to a no-longer-live owner to the main thread.
 * Nothing else drains owner-addressed commands once the owner stops.
 */
function rerouteOwnedNotifications(taskId: string): void {
  const owned = dequeueAllMatching(
    cmd => cmd.mode === 'task-notification' && cmd.agentId === taskId,
  )
  for (const command of owned) {
    void enqueuePendingNotification({ ...command, agentId: undefined })
  }
}

/**
 * LocalAgentTask - Handles background agent execution.
 *
 * Replaces the AsyncAgent implementation from src/tools/AgentTool/asyncAgentUtils.ts
 * with a unified Task interface.
 */
export const LocalAgentTask: Task = {
  name: 'LocalAgentTask',
  type: 'local_agent',

  async kill(taskId, setAppState) {
    killAsyncAgent(taskId, setAppState)
  },
}

/**
 * Kill an agent task. No-op if already killed/completed.
 */
export function killAsyncAgent(
  taskId: string,
  setAppState: SetAppState,
  source: 'system' | 'user' | 'parent' = 'system',
  /** The kill reason subagent_stats records, when it is not the source. */
  countAs: SubagentKillReason = source,
): void {
  let killed = false
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (!isLiveLocalAgentTask(task)) {
      return task
    }
    killed = true
    task.spawnedSubagent?.killed(countAs)
    if (source === 'user') {
      void markAgentMetadataStoppedByUser(asAgentId(taskId), task.agentType).catch(error => {
        logForDebugging(`[AgentCancellation] failed to persist user stop agent_id=${taskId}: ${error}`, { level: 'warn' })
      })
      logForDebugging(`[AgentCancellation] user_stopped agent_id=${taskId}`)
    }
    task.abortController?.abort()
    task.unregisterCleanup?.()
    return {
      ...task,
      status: 'killed',
      ...(source === 'user' && { stoppedByUser: true }),
      ...(source === 'parent' && { stoppedByParent: true }),
      endTime: Date.now(),
      evictAfter: task.retain ? undefined : Date.now() + PANEL_GRACE_MS,
      abortController: undefined,
      unregisterCleanup: undefined,
      selectedAgent: undefined,
      keepaliveReasons: new Set(),
    }
  })
  if (killed) {
    void evictTaskOutput(taskId)
  }
  rerouteOwnedNotifications(taskId)
}

/**
 * Kill all live agent tasks, including completed owners parked for children.
 * Used by ESC cancellation in coordinator mode to stop all subagents.
 * Returns the tasks it killed so the caller can report exactly those.
 */
export function killAllRunningAgentTasks(
  tasks: Record<string, TaskState>,
  setAppState: SetAppState,
): LocalAgentTaskState[] {
  const killed = Object.values(tasks).filter(isLiveLocalAgentTask)
  for (const task of killed) {
    killAsyncAgent(task.id, setAppState, 'user')
  }
  return killed
}

/**
 * Stop the live background agents, as official does on a print-mode
 * interrupt: each reports stopped and SDK consumers see it end, but the model
 * gets no notification. The turn's abort stops foreground agents itself.
 */
export function stopBackgroundAgentTasks(
  tasks: Record<string, TaskState>,
  setAppState: SetAppState,
): LocalAgentTaskState[] {
  const stopped = Object.values(tasks).filter(isLiveLocalAgentTask).filter(task => task.isBackgrounded)
  for (const task of stopped) {
    killAsyncAgent(task.id, setAppState, 'user')
    // The sweep's notices go to the main thread (enqueueStopSweepNotices), owned or not.
    emitTaskTerminatedSdk(task.id, 'stopped', {
      toolUseId: task.toolUseId,
      parentTaskId: task.ownerAgentId ?? null,
      notificationToMain: task.ownerAgentId !== undefined,
      summary: task.description,
      outputFile: getTaskOutputPath(task.id),
    })
    markAgentsNotified(task.id, setAppState)
  }
  return stopped
}

/**
 * Mark a task as notified without enqueueing a notification.
 * Used by chat:killAgents bulk kill to suppress per-agent async notifications
 * when a single aggregate message is sent instead.
 */
export function markAgentsNotified(
  taskId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.notified && !task.waitingNotice) {
      return task
    }
    return {
      ...task,
      notified: true,
      waitingNotice: undefined,
    }
  })
}

/**
 * Update progress for an agent task.
 * Preserves the existing summary field so that background summarization
 * results are not clobbered by progress updates from assistant messages.
 */
export function updateAgentProgress(
  taskId: string,
  progress: AgentProgress,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }

    const existingSummary = task.progress?.summary
    return {
      ...task,
      progress: existingSummary
        ? { ...progress, summary: existingSummary }
        : progress,
    }
  })
}

export function publishAgentProgress(
  taskId: string,
  tracker: ProgressTracker,
  setAppState: SetAppState,
): AgentProgress {
  const progress = getProgressUpdate(tracker)
  updateAgentProgress(taskId, progress, setAppState)
  return progress
}

/**
 * Update the background summary for an agent task.
 * Called by the periodic summarization service to store a 1-2 sentence progress summary.
 */
export function updateAgentSummary(
  taskId: string,
  summary: string,
  setAppState: SetAppState,
): void {
  let captured: {
    tokenCount: number
    toolUseCount: number
    startTime: number
    toolUseId: string | undefined
  } | null = null

  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }

    captured = {
      tokenCount: task.progress?.tokenCount ?? 0,
      toolUseCount: task.progress?.toolUseCount ?? 0,
      startTime: task.startTime,
      toolUseId: task.toolUseId,
    }

    return {
      ...task,
      progress: {
        ...task.progress,
        toolUseCount: task.progress?.toolUseCount ?? 0,
        tokenCount: task.progress?.tokenCount ?? 0,
        summary,
      },
    }
  })

  // Emit summary to SDK consumers (e.g. VS Code subagent panel). No-op in TUI.
  // Gate on the SDK option so coordinator-mode sessions without the flag don't
  // leak summary events to consumers who didn't opt in.
  if (captured && getSdkAgentProgressSummariesEnabled()) {
    const { tokenCount, toolUseCount, startTime, toolUseId } = captured
    emitTaskProgress({
      taskId,
      toolUseId,
      description: summary,
      startTime,
      totalTokens: tokenCount,
      toolUses: toolUseCount,
      summary,
    })
  }
}

/**
 * Complete an agent task with result.
 */
export function completeAgentTask(
  result: AgentToolResult,
  setAppState: SetAppState,
): void {
  const taskId = result.agentId
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }

    const waiting = task.isBackgrounded && (task.keepaliveReasons?.size ?? 0) > 0
    if (!waiting) task.unregisterCleanup?.()
    task.spawnedSubagent?.completed()

    return {
      ...task,
      status: 'completed',
      result,
      endTime: Date.now(),
      evictAfter: task.retain || waiting ? undefined : Date.now() + PANEL_GRACE_MS,
      abortController: waiting ? task.abortController : undefined,
      unregisterCleanup: waiting ? task.unregisterCleanup : undefined,
      selectedAgent: waiting ? task.selectedAgent : undefined,
    }
  })
  // Keep the output cache available while owned work can resume this task.
  let waiting = false
  setAppState(prev => { waiting = isLiveLocalAgentTask(prev.tasks[taskId]); return prev })
  if (!waiting) void evictTaskOutput(taskId)
  // Note: Notification is sent by AgentTool via enqueueAgentNotification
}

/**
 * Fail an agent task with error.
 */
export function addAgentTaskWarning(
  taskId: string,
  warning: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task =>
    task.warnings?.includes(warning)
      ? task
      : {
          ...task,
          warnings: [...(task.warnings ?? []), warning],
        },
  )
}

export function failAgentTask(
  taskId: string,
  error: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }

    task.unregisterCleanup?.()
    task.spawnedSubagent?.failed()

    return {
      ...task,
      status: 'failed',
      keepaliveReasons: new Set(),
      error,
      endTime: Date.now(),
      evictAfter: task.retain ? undefined : Date.now() + PANEL_GRACE_MS,
      abortController: undefined,
      unregisterCleanup: undefined,
      selectedAgent: undefined,
    }
  })
  void evictTaskOutput(taskId)
  rerouteOwnedNotifications(taskId)
  // Note: Notification is sent by AgentTool via enqueueAgentNotification
}

/**
 * Register an agent task.
 * Called by AgentTool to create a new background agent.
 *
 * @param parentAbortController - Optional parent abort controller. If provided,
 *   the agent's abort controller will be a child that auto-aborts when parent aborts.
 *   This ensures subagents are aborted when their parent (e.g., in-process teammate) aborts.
 */
export function registerAsyncAgent({
  agentId,
  description,
  prompt,
  selectedAgent,
  setAppState,
  parentAbortController,
  toolUseId,
  parentAgentId,
  ownerAgentId,
  spawnedBy,
  forkedSkillName,
  spawnDepth,
  spawnedSubagent,
}: {
  agentId: string
  description: string
  prompt: string
  selectedAgent: AgentDefinition
  setAppState: SetAppState
  parentAbortController?: AbortController
  toolUseId?: string
  parentAgentId?: string
  ownerAgentId?: string
  spawnedBy?: string
  forkedSkillName?: string
  spawnDepth: number
  spawnedSubagent?: SubagentOutcome
}): LocalAgentTaskState {
  void initTaskOutputAsSymlink(
    agentId,
    getAgentTranscriptPath(asAgentId(agentId)),
  )

  // Create abort controller - if parent provided, create child that auto-aborts with parent
  const abortController = parentAbortController
    ? createChildAbortController(parentAbortController)
    : createAbortController()

  const taskState: LocalAgentTaskState = {
    ...createTaskStateBase(agentId, 'local_agent', description, toolUseId),
    type: 'local_agent',
    status: 'running',
    agentId,
    prompt,
    selectedAgent,
    agentType: selectedAgent.agentType ?? 'general-purpose',
    parentAgentId,
    ownerAgentId,
    spawnedBy,
    forkedSkillName,
    spawnDepth,
    spawnedSubagent,
    abortController,
    retrieved: false,
    lastReportedToolCount: 0,
    lastReportedTokenCount: 0,
    isBackgrounded: true, // registerAsyncAgent immediately backgrounds
    pendingMessages: [],
    retain: false,
    diskLoaded: false,
    keepaliveReasons: new Set(),
  }

  // Register cleanup handler
  const unregisterCleanup = registerCleanup(async () => {
    killAsyncAgent(agentId, setAppState)
  })

  taskState.unregisterCleanup = unregisterCleanup

  // Register task in AppState
  registerTask(taskState, setAppState)
  retainAgentForChild(ownerAgentId, agentId, setAppState)

  return taskState
}

// Map of taskId -> resolve function for background signals
// When backgroundAgentTask is called, it resolves the corresponding promise
const backgroundSignalResolvers = new Map<string, () => void>()

/**
 * Register a foreground agent task that could be backgrounded later.
 * Called when an agent has been running long enough to show the BackgroundHint.
 * @returns object with taskId and backgroundSignal promise
 */
export function registerAgentForeground({
  agentId,
  description,
  prompt,
  selectedAgent,
  setAppState,
  autoBackgroundMs,
  toolUseId,
  parentAgentId,
  ownerAgentId,
  spawnDepth,
  spawnedSubagent,
}: {
  agentId: string
  description: string
  prompt: string
  selectedAgent: AgentDefinition
  setAppState: SetAppState
  autoBackgroundMs?: number
  toolUseId?: string
  parentAgentId?: string
  ownerAgentId?: string
  spawnDepth: number
  spawnedSubagent?: SubagentOutcome
}): {
  taskId: string
  backgroundSignal: Promise<void>
  cancelAutoBackground?: () => void
} {
  void initTaskOutputAsSymlink(
    agentId,
    getAgentTranscriptPath(asAgentId(agentId)),
  )

  const abortController = createAbortController()

  const unregisterCleanup = registerCleanup(async () => {
    killAsyncAgent(agentId, setAppState)
  })

  const taskState: LocalAgentTaskState = {
    ...createTaskStateBase(agentId, 'local_agent', description, toolUseId),
    type: 'local_agent',
    status: 'running',
    agentId,
    prompt,
    selectedAgent,
    agentType: selectedAgent.agentType ?? 'general-purpose',
    parentAgentId,
    ownerAgentId,
    spawnDepth,
    spawnedSubagent,
    abortController,
    unregisterCleanup,
    retrieved: false,
    lastReportedToolCount: 0,
    lastReportedTokenCount: 0,
    isBackgrounded: false, // Not yet backgrounded - running in foreground
    pendingMessages: [],
    retain: false,
    diskLoaded: false,
    keepaliveReasons: new Set(),
  }

  // Create background signal promise
  let resolveBackgroundSignal: () => void
  const backgroundSignal = new Promise<void>(resolve => {
    resolveBackgroundSignal = resolve
  })
  backgroundSignalResolvers.set(agentId, resolveBackgroundSignal!)

  registerTask(taskState, setAppState)

  // Auto-background after timeout if configured
  let cancelAutoBackground: (() => void) | undefined
  if (autoBackgroundMs !== undefined && autoBackgroundMs > 0) {
    const timer = setTimeout(
      (setAppState, agentId) => {
        // Mark task as backgrounded and resolve the signal
        setAppState(prev => {
          const prevTask = prev.tasks[agentId]
          if (!isLocalAgentTask(prevTask) || prevTask.isBackgrounded) {
            return prev
          }
          return {
            ...prev,
            tasks: {
              ...prev.tasks,
              [agentId]: { ...prevTask, isBackgrounded: true },
            },
          }
        })
        retainAgentForChild(ownerAgentId, agentId, setAppState)
        const resolver = backgroundSignalResolvers.get(agentId)
        if (resolver) {
          resolver()
          backgroundSignalResolvers.delete(agentId)
        }
      },
      autoBackgroundMs,
      setAppState,
      agentId,
    )
    cancelAutoBackground = () => clearTimeout(timer)
  }

  return { taskId: agentId, backgroundSignal, cancelAutoBackground }
}

/**
 * Background a specific foreground agent task.
 * @returns true if backgrounded successfully, false otherwise
 */
export function backgroundAgentTask(
  taskId: string,
  getAppState: () => AppState,
  setAppState: SetAppState,
): boolean {
  const state = getAppState()
  const task = state.tasks[taskId]
  if (
    !isLocalAgentTask(task) ||
    task.status !== 'running' ||
    task.isBackgrounded
  ) {
    return false
  }

  // Update state to mark as backgrounded
  setAppState(prev => {
    const prevTask = prev.tasks[taskId]
    if (!isLocalAgentTask(prevTask)) {
      return prev
    }
    return {
      ...prev,
      tasks: {
        ...prev.tasks,
        [taskId]: { ...prevTask, isBackgrounded: true },
      },
    }
  })

  retainAgentForChild(task.ownerAgentId, taskId, setAppState)

  // Resolve the background signal to interrupt the agent loop
  const resolver = backgroundSignalResolvers.get(taskId)
  if (resolver) {
    resolver()
    backgroundSignalResolvers.delete(taskId)
  }

  return true
}

/**
 * Unregister a foreground agent task when the agent completes without being backgrounded.
 */
export function unregisterAgentForeground(
  taskId: string,
  setAppState: SetAppState,
): void {
  // Clean up the background signal resolver
  backgroundSignalResolvers.delete(taskId)

  let cleanupFn: (() => void) | undefined
  let wasRemoved = false

  setAppState(prev => {
    const task = prev.tasks[taskId]
    // Only remove if it's a foreground task (not backgrounded)
    if (!isLocalAgentTask(task) || task.isBackgrounded) {
      return prev
    }

    // Capture cleanup function to call outside of updater
    cleanupFn = task.unregisterCleanup
    wasRemoved = true

    const { [taskId]: removed, ...rest } = prev.tasks
    return { ...prev, tasks: rest }
  })

  // Call cleanup outside of the state updater (avoid side effects in updater)
  cleanupFn?.()
  // Background children it owned route their notifications to it while it
  // is live; nothing drains them once it is gone, so hand them to the main
  // thread (the kill/fail paths do the same). A task that was backgrounded
  // instead keeps running and keeps its own notifications.
  if (wasRemoved) rerouteOwnedNotifications(taskId)
}
