// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import type {
  ToolResultBlockParam,
  ToolUseBlock,
} from '@anthropic-ai/sdk/resources/index.mjs'
import type { CanUseToolFn } from './hooks/useCanUseTool.js'
import { FallbackTriggeredError } from './services/api/withRetry.js'
import { errorMessage } from './utils/errors.js'
import { createOpenAITurnScope } from './services/api/openai-turn-scope.js'
import { randomUUID } from 'crypto'
import { streamModTurnStep } from './services/mods/turnStepAdapter.js'
import { resolveAppliedEffort, type EffortValue } from './utils/effort.js'
import { createToolCatalogForContext, projectOfferedTools } from './services/mods/toolCatalog.js'
import { createModToolHost } from './services/mods/toolHost.js'
import { captureModSessionUsage } from './services/mods/sessionUsage.js'
import { getUserContextInstructionFiles, withUserContextInstructionFiles } from './context.js'
import { reconcilePromptContext, validatePromptContext, type PromptContext } from './services/mods/promptContext.js'
import { getAPIProvider } from './utils/model/providers.js'
import {
  calculateTokenWarningState,
  isAutoCompactEnabled,
  AUTOCOMPACT_THRASHING_MESSAGE,
  type AutoCompactTrackingState,
} from './services/compact/autoCompact.js'
import { buildPostCompactMessages } from './services/compact/compact.js'
/* eslint-disable @typescript-eslint/no-require-imports */
const reactiveCompact = feature('REACTIVE_COMPACT')
  ? (require('./services/compact/reactiveCompact.js') as typeof import('./services/compact/reactiveCompact.js'))
  : null
const contextCollapse = feature('CONTEXT_COLLAPSE')
  ? (require('./services/contextCollapse/index.js') as typeof import('./services/contextCollapse/index.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  logEvent,
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
} from 'src/services/analytics/index.js'
import { ImageSizeError } from './utils/imageValidation.js'
import { ImageResizeError } from './utils/imageResizer.js'
import { findToolByName, type Tools, type ToolUseContext } from './Tool.js'
import {
  asSystemPrompt,
  getSystemPromptSections,
  getSystemPromptFacts,
  renderSystemPrompt,
  hasSystemPromptRecipe,
  withSystemPromptSections,
  type SystemPromptSection,
  type SystemPrompt,
} from './utils/systemPromptType.js'
import { renderModPromptSections } from './services/mods/promptSections.js'
import type { ModSnapshot } from './services/mods/runtime.js'
import type { PromptComposeInput, PromptComposeResult, PromptComposeSection } from './services/mods/types.js'
import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from './constants/prompts.js'
import { shouldUseGlobalCacheScope } from './utils/betas.js'
import { renderModPromptAttachments } from './services/mods/promptAttachments.js'
import { appendModToolResult } from './services/mods/sessionAppend.js'
import type { CacheSafeParams } from './utils/forkedAgent.js'
import type {
  AssistantMessage,
  AttachmentMessage,
  Message,
  RequestStartEvent,
  StreamEvent,
  ToolUseSummaryMessage,
  UserMessage,
  TombstoneMessage,
  SystemInformationalMessage,
} from './types/message.js'
import { logError } from './utils/log.js'
import {
  PROMPT_TOO_LONG_ERROR_MESSAGE,
  isPromptTooLongMessage,
} from './services/api/errors.js'
import { isRateLimitErrorMessage } from './services/rateLimitMessages.js'
import { logAntError, logForDebugging } from './utils/debug.js'
import {
  createUserMessage,
  createUserInterruptionMessage,
  normalizeMessagesForAPI,
  createSystemMessage,
  createAssistantAPIErrorMessage,
  getMessagesAfterCompactBoundary,
  createToolUseSummaryMessage,
  createMicrocompactBoundaryMessage,
  stripSignatureBlocks,
} from './utils/messages.js'
import { generateToolUseSummary } from './services/toolUseSummary/toolUseSummaryGenerator.js'
import { prependUserContext, appendSystemContext } from './utils/api.js'
import {
  createAttachmentMessage,
  filterDuplicateMemoryAttachments,
  getAttachmentMessages,
  startRelevantMemoryPrefetch,
} from './utils/attachments.js'
import { isSqliteMemoryEnabled } from './memdir/paths.js'
/* eslint-disable @typescript-eslint/no-require-imports */
const skillPrefetch = feature('EXPERIMENTAL_SKILL_SEARCH')
  ? (require('./services/skillSearch/prefetch.js') as typeof import('./services/skillSearch/prefetch.js'))
  : null
const jobClassifier = feature('TEMPLATES')
  ? (require('./jobs/classifier.js') as typeof import('./jobs/classifier.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  remove as removeFromQueue,
  consume as consumeFromQueue,
  countRemainingWakePollEventsAfter,
  getCommandsByMaxPriority,
  getCommandQueueSnapshot,
  isPassiveMainThreadCommand,
  isSlashCommand,
  settlePollEventsDelivered,
  subscribeToCommandQueue,
  takePollEventChunk,
} from './utils/messageQueueManager.js'
import {
  enqueueSdkEvent,
  taskNotificationSdkEvent,
} from './utils/sdkEventQueue.js'
import { pollEventsAttachment } from './tools/PollTool/delivery.js'
import { shouldWaitAfterToolCalls, waitForReplScriptsAfterToolCalls } from './tools/REPLTool/spliceWait.js'
import { findReplSession, MAIN_REPL_SESSION, takeReplLateMessages } from './tools/REPLTool/sessions.js'
import type { QueuedCommand } from './types/textInputTypes.js'
import { notifyCommandLifecycle } from './utils/commandLifecycle.js'
import { headlessProfilerCheckpoint } from './utils/headlessProfiler.js'
import {
  getRuntimeMainLoopModel,
  renderModelName,
} from './utils/model/model.js'
import {
  doesMostRecentAssistantMessageExceed200k,
  finalContextTokensFromLastResponse,
  tokenCountWithEstimation,
} from './utils/tokens.js'
import { bytesPerTokenForModel } from './services/tokenEstimation.js'
import { ESCALATED_MAX_TOKENS } from './utils/context.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from './services/analytics/growthbook.js'
import { SLEEP_TOOL_NAME } from './tools/SleepTool/prompt.js'
import { executePostSamplingHooks } from './utils/hooks/postSamplingHooks.js'
import {
  executeInterruptHooks,
  executePostToolBatchHooks,
  executeStopFailureHooks,
} from './utils/hooks.js'
import type { QuerySource } from './constants/querySource.js'
import { createDumpPromptsFetch } from './services/api/dumpPrompts.js'
import { StreamingToolExecutor } from './services/tools/StreamingToolExecutor.js'
import { queryCheckpoint } from './utils/queryProfiler.js'
import { applyToolResultBudget } from './utils/toolResultStorage.js'
import { recordContentReplacement } from './utils/sessionStorage.js'
import { handleStopHooks } from './query/stopHooks.js'
import { MAIN_RECIPIENT, SEND_MESSAGE_TOOL_NAME } from './tools/SendMessageTool/constants.js'
import { TEAM_LEAD_NAME } from './utils/swarm/constants.js'
import { getTeammateContext, isInProcessTeammate } from './utils/teammateContext.js'
import { getTaskListId, listTasks } from './utils/tasks.js'
import { isLocalShellTask } from './tasks/LocalShellTask/guards.js'
import { isTerminalTask } from './tasks/TerminalTask.js'
import { buildQueryConfig } from './query/config.js'
import { productionDeps, type QueryDeps } from './query/deps.js'
import type { Terminal, Continue } from './query/transitions.js'
import { feature } from 'bun:bundle'
import {
  getCurrentTurnTokenBudget,
  getTurnOutputTokens,
  getSessionFallbackModels,
  incrementBudgetContinuationCount,
} from './bootstrap/state.js'
import { createBudgetTracker, checkTokenBudget } from './query/tokenBudget.js'
import {
  type AdvisorCarrier,
  type AdvisorRequest,
  getAdvisorQueryKind,
  getMainAdvisorCarrier,
  getToolChangeSticky,
  markAdvisorToolChangeFallback,
  resolveAdvisorForQuery,
  toAdvisorRequest,
} from './utils/advisorQuery.js'
import { getLocalAdvisorModel, omitLocalAdvisorTool } from './utils/advisor.js'
import { toolChangesRide } from './utils/advisorToolChanges.js'
import { count } from './utils/array.js'
import { isAnt } from 'src/utils/userType.js'

/* eslint-disable @typescript-eslint/no-require-imports */
const snipModule = feature('HISTORY_SNIP')
  ? (require('./services/compact/snipCompact.js') as typeof import('./services/compact/snipCompact.js'))
  : null
const taskSummaryModule = feature('BG_SESSIONS')
  ? (require('./utils/taskSummary.js') as typeof import('./utils/taskSummary.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

function* yieldMissingToolResultBlocks(
  assistantMessages: AssistantMessage[],
  errorMessage: string,
) {
  for (const assistantMessage of assistantMessages) {
    // Extract all tool use blocks from this assistant message
    // @ts-ignore - recovered code
    const toolUseBlocks = assistantMessage.message.content.filter(
      (content) => content.type === 'tool_use',
    ) as ToolUseBlock[]

    // Emit an interruption message for each tool use
    for (const toolUse of toolUseBlocks) {
      yield createUserMessage({
        content: [
          {
            type: 'tool_result',
            content: errorMessage,
            is_error: true,
            tool_use_id: toolUse.id,
          },
        ],
        toolUseResult: errorMessage,
        sourceToolAssistantUUID: assistantMessage.uuid,
      })
    }
  }
}

/**
 * The rules of thinking are lengthy and fortuitous. They require plenty of thinking
 * of most long duration and deep meditation for a wizard to wrap one's noggin around.
 *
 * The rules follow:
 * 1. A message that contains a thinking or redacted_thinking block must be part of a query whose max_thinking_length > 0
 * 2. A thinking block may not be the last message in a block
 * 3. Thinking blocks must be preserved for the duration of an assistant trajectory (a single turn, or if that turn includes a tool_use block then also its subsequent tool_result and the following assistant message)
 *
 * Heed these rules well, young wizard. For they are the rules of thinking, and
 * the rules of thinking are the rules of the universe. If ye does not heed these
 * rules, ye will be punished with an entire day of debugging and hair pulling.
 */
const MAX_OUTPUT_TOKENS_RECOVERY_LIMIT = 3

/**
 * Is this a max_output_tokens error message? If so, the streaming loop should
 * withhold it from SDK callers until we know whether the recovery loop can
 * continue. Yielding early leaks an intermediate error to SDK callers (e.g.
 * cowork/desktop) that terminate the session on any `error` field — the
 * recovery loop keeps running but nobody is listening.
 *
 * Mirrors reactiveCompact.isWithheldPromptTooLong.
 */
function isWithheldMaxOutputTokens(
  msg: Message | StreamEvent | undefined,
): msg is AssistantMessage {
  // @ts-ignore - recovered code
  return msg?.type === 'assistant' && msg.apiError === 'max_output_tokens'
}

function isRateLimitCompactionFailure(message: string): boolean {
  return (
    isRateLimitErrorMessage(message) ||
    /\b429\b|rate[-_ ]?limit|usage_limit_reached/i.test(message)
  )
}

export type QueryParams = {
  messages: Message[]
  systemPrompt: SystemPrompt
  userContext: { [k: string]: string }
  refreshUserContext?: () => Promise<Record<string, string>>
  resolvedPromptContextBlocks?: readonly { name: string; text: string }[]
  onCacheSafeParams?: (params: CacheSafeParams) => void
  systemContext: { [k: string]: string }
  canUseTool: CanUseToolFn
  toolUseContext: ToolUseContext
  fallbackModel?: string
  querySource: QuerySource
  maxOutputTokensOverride?: number
  maxTurns?: number
  stopHookActive?: boolean
  toolChoice?: { type: 'none' }
  saveModForkSnapshot?: (params: CacheSafeParams) => void
  skipCacheWrite?: boolean
  /** Explicit main/public prompt admitted for this model turn. */
  publicTurn?: { text: string }
  // API task_budget (output_config.task_budget, beta task-budgets-2026-03-13).
  // Distinct from the tokenBudget +500k auto-continue feature. `total` is the
  // budget for the whole agentic turn; `remaining` is computed per iteration
  // from cumulative API usage. See configureTaskBudgetParams in claude.ts.
  taskBudget?: { total: number }
  deps?: QueryDeps
}

const REFUSAL_TOOL_NOT_RUN = 'Not run: the response that made this tool call was stopped by a safety classifier.'
const REFUSAL_TOOL_INTERRUPTED =
  'Interrupted: the response that made this tool call was stopped by a safety classifier while the call was running; it may have partially or fully completed.'
const REFUSAL_RETRY_NOTE =
  'Your response above was stopped by a safety classifier — this is not a tool or API error. The rest of it was withheld, and tool calls in it that had not finished did not run. Do not produce that content again, even reworded.'
const REFUSAL_RETRY_NOTE_INTERRUPTED =
  REFUSAL_RETRY_NOTE +
  ' Exception: a tool call whose result reads "Interrupted" was already running when the response was stopped; it may have partially or fully completed.'

function isRefusalMessage(message: Message | StreamEvent | RequestStartEvent | TombstoneMessage | ToolUseSummaryMessage): message is AssistantMessage {
  return message.type === 'assistant' && message.isApiErrorMessage === true && message.message.stop_reason === 'refusal'
}

/** Official 2.1.329 announces a refusal nothing is tried after; SDK hosts get it as system/model_refusal_no_fallback. */
function refusalNoFallbackNotice(refusal: AssistantMessage, messages: readonly Message[], model: string): SystemInformationalMessage {
  const details = refusal.message.stop_details as { category?: string | null; explanation?: string | null } | null | undefined
  const prompt = messages.findLast(message =>
    message.type === 'user' && !message.isMeta &&
    !(Array.isArray(message.message.content) && message.message.content.some(block => block.type === 'tool_result')))
  return {
    ...createSystemMessage('', 'info'),
    modelRefusalNoFallback: {
      originalModel: refusal.refusingModel ?? model,
      requestId: refusal.requestId ?? null,
      category: details?.category ?? null,
      explanation: details?.explanation?.trimEnd() ?? null,
      refusedUserMessageUuid: prompt?.uuid,
    },
  }
}

// -- query loop state

// Mutable state carried between loop iterations
type State = {
  messages: Message[]
  toolUseContext: ToolUseContext
  autoCompactTracking: AutoCompactTrackingState | undefined
  maxOutputTokensRecoveryCount: number
  hasAttemptedReactiveCompact: boolean
  maxOutputTokensOverride: number | undefined
  pendingToolUseSummary: Promise<ToolUseSummaryMessage | null> | undefined
  stopHookActive: boolean
  stopHookBlockingCount: number
  turnCount: number
  // Why the previous iteration continued. Undefined on first iteration.
  // Lets tests assert recovery paths fired without inspecting message contents.
  transition: Continue | undefined
}

/** The prompt a subagent's run begins with: its last user row's text ("" when none). */
function modAgentTurnText(messages: readonly Message[]): string {
  const last = messages.findLast(message => message.type === 'user')
  if (last?.type !== 'user') return ''
  const content = last.message.content
  return typeof content === 'string' ? content : content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}


// Wording of 2.1.329. A missing model the API named needs no further detail.
function modelFallbackNotice(
  { reason, originalError }: FallbackTriggeredError,
  fallback: string,
  original: string,
): string {
  if (reason === 'overloaded' || reason === 'server_error') {
    return `Switched to ${fallback} due to high demand for ${original}`
  }
  const text = originalError === undefined ? '' : errorMessage(originalError)
  const detail = text
    ? ` (${text.length > 300 ? `${text.slice(0, 300)}…` : text})`
    : ''
  return reason === 'last_resort'
    ? `Switched to ${fallback} because ${original} returned an error that could not be retried${detail}`
    : `Switched to ${fallback} because ${original} is not available${text.includes('model:') ? '' : detail}`
}

export async function* query(
  params: QueryParams,
): AsyncGenerator<
  | StreamEvent
  | RequestStartEvent
  | Message
  | TombstoneMessage
  | ToolUseSummaryMessage,
  Terminal
> {
  if (!params.toolUseContext.agentId && (params.querySource.startsWith('repl_main_thread') || params.querySource === 'sdk')) {
    params = {...params, saveModForkSnapshot: params.toolUseContext.mods?.captureForkSnapshotWriter?.()}
  }
  const consumedCommandUuids: string[] = []
  const tools = params.toolUseContext.mods?.tools?.projection(params.toolUseContext.options.tools)
  if (tools && tools !== params.toolUseContext.options.tools) {
    params = {...params, toolUseContext: {
      ...params.toolUseContext,
      options: {...params.toolUseContext.options, tools},
    }}
  }
  let catalogContext = { ...params.toolUseContext, messages: params.messages }
  const promptFacts = getSystemPromptFacts(params.systemPrompt)
  const promptPlan = getSystemPromptSections(params.systemPrompt)
  let composeModel = catalogContext.options.mainLoopModel
  let composeTools = catalogContext.options.tools.map(tool => tool.name)
  async function composePrompt(input: Partial<PromptComposeInput>, invocation: ModSnapshot, signal: AbortSignal): Promise<PromptComposeResult> {
    if (!promptFacts || !promptPlan) throw new Error('Prompt generation facts are unavailable for this prompt')
    const facts: PromptComposeInput = {
      ...promptFacts,
      model: composeModel,
      surfaces: catalogContext.options.isNonInteractiveSession ? [] : ['terminal'],
      tools: composeTools,
      ...input,
    }
    return await invocation.dispatch('prompt.compose', facts, async resolved => {
      let plan = promptPlan
      if (hasSystemPromptRecipe(params.systemPrompt)) {
        plan = getSystemPromptSections(await renderSystemPrompt(params.systemPrompt, resolved as PromptComposeInput))!
      } else if (JSON.stringify(resolved.tools) !== JSON.stringify(composeTools) ||
          resolved.promptModel !== promptFacts.promptModel ||
          JSON.stringify(resolved.outputStyle) !== JSON.stringify(promptFacts.outputStyle) ||
          JSON.stringify(resolved.traits) !== JSON.stringify(promptFacts.traits)) {
        // Text-only metadata can be composed unchanged, but cannot be regenerated.
        throw new Error('Prompt generation recipe is unavailable for this prompt')
      }
      const sections: PromptComposeSection[] = []
      async function visit(plan: readonly SystemPromptSection[]) {
        for (const section of plan) {
          if ('sections' in section) {
            const start = sections.length
            await visit(section.sections)
            const children = sections.splice(start)
            if (children.length) sections.push({
              id: `join-${start}`,
              text: children.map(child => child.text).join(section.separator),
              // A joined string is indivisible on the wire: a session child
              // makes the entire group session-scoped, never globally cached.
              scope: children.every(child => child.scope === 'shared') ? 'shared' : 'session',
            })
            continue
          }
          if (section.text === SYSTEM_PROMPT_DYNAMIC_BOUNDARY) continue
          if (!section.scope) throw new Error('Prompt section scope is unavailable')
          let text = section.text
          if ('name' in section && invocation.hasHooks('prompt.section')) {
            const rendered = await renderModPromptSections(
              withSystemPromptSections([section]), invocation, signal,
            )
            text = rendered.length ? rendered.join('\n\n') : null
          }
          if (text !== null) sections.push({
            id: 'name' in section ? section.name : `context-${sections.length}`,
            text, scope: section.scope,
          })
        }
      }
      await visit(plan)
      return { sections }
    }, { signal }) as PromptComposeResult
  }
  const queryServices = {
    composePrompt,
    tools: () => catalogContext.options.tools,
    toolCatalog: () => createToolCatalogForContext(catalogContext),
    toolHost: () => createModToolHost(catalogContext, params.canUseTool),
    captureUsage: () => captureModSessionUsage(catalogContext),
  }
  // Hooks in any request reach this agent's tools with $.agent.call while it runs, and after it rests.
  const releaseAgentToolHost = params.toolUseContext.agentId !== undefined || params.querySource.startsWith('repl_main_thread') || params.querySource === 'sdk'
    ? catalogContext.mods?.registerAgentToolHost?.(params.toolUseContext.agentId, resting => createModToolHost(catalogContext, params.canUseTool, resting))
    : undefined
  const snapshot = catalogContext.mods?.capture(queryServices)
  let registeredTurn = catalogContext.mods?.currentTurn?.(catalogContext.agentId)
  const isPublicTurn = params.publicTurn !== undefined && !params.toolUseContext.agentId
  // A subagent's or teammate's run is one turn too (2.1.299), carrying its agentId.
  const agentTurn = params.toolUseContext.agentId !== undefined && registeredTurn !== undefined
  const handlesStart = (isPublicTurn || agentTurn) && snapshot?.hasHooks('turn.start') === true
  const handlesMeasure = !params.toolUseContext.agentId &&
    (isPublicTurn || params.querySource.startsWith('repl_main_thread') || params.querySource === 'sdk') && snapshot?.hasHooks('session.measure') === true
  const handlesCatalog = snapshot?.hasHooks('tool.list') === true || snapshot?.hasHooks('tool.describe') === true
  const handlesAgentOffer = snapshot?.hasHooks('agent.offer') === true
  const handlesToolOffer = snapshot?.hasHooks('tool.offer') === true
  const handlesContext = snapshot?.hasHooks('prompt.context') === true
  const handlesCompose = promptFacts !== undefined && snapshot?.hasHooks('prompt.compose') === true
  const handlesSections = snapshot?.hasHooks('prompt.section') === true
  const handlesAttachments = snapshot?.hasHooks('prompt.attachment') === true
  const handlesStep = (isPublicTurn || registeredTurn !== undefined) && snapshot?.hasHooks('turn.step') === true && snapshot.stream !== undefined
  const handlesCompact = snapshot?.hasHooks('session.compact') === true
  const handlesAppend = snapshot?.hasHooks('session.append') === true
  if (
    !isPublicTurn &&
    !handlesStart &&
    !registeredTurn &&
    !handlesMeasure &&
    !handlesCatalog &&
    !handlesAgentOffer &&
    !handlesToolOffer &&
    !handlesContext &&
    !handlesSections &&
    !handlesCompose &&
    !handlesAttachments &&
    !handlesStep &&
    !handlesCompact &&
    !handlesAppend
  ) {
    snapshot?.release()
    try {
      const terminal = yield* queryLoop(params, consumedCommandUuids, undefined, context => { catalogContext = context })
      // Only normal return completes commands; throw and iterator.return() do not.
      for (const uuid of consumedCommandUuids) {
        notifyCommandLifecycle(uuid, 'completed')
      }
      return terminal
    } finally { releaseAgentToolHost?.() }
  }

  const turnId = isPublicTurn ? randomUUID() : registeredTurn?.turnId
  const toolUseContext = {
    ...params.toolUseContext,
    modsSnapshot: snapshot,
  }
  params = { ...params, toolUseContext }
  let terminal: Terminal
  let returned = false
  let failed = false
  let loopStarted = false
  let additionalText: string | undefined
  let endPublicTurn: (() => void) | undefined
  try {
    if (isPublicTurn) {
      endPublicTurn = params.toolUseContext.mods?.beginPublicTurn(
        turnId!, () => params.toolUseContext.abortController.abort('turn-abort'),
      )
      registeredTurn = params.toolUseContext.mods?.currentTurn?.()
    }
    registeredTurn?.rememberQueryServices(queryServices)
    if (handlesStart) {
      try {
        await snapshot!.dispatch(
          'turn.start',
          isPublicTurn
            ? { turnId, text: params.publicTurn!.text }
            : { turnId, text: modAgentTurnText(params.messages), agentId: params.toolUseContext.agentId },
          async () => ({ turnId }),
          {
            signal: params.toolUseContext.abortController.signal,
            restoreInput: (value, received) =>
              Object.hasOwn(value, 'agentId') || !Object.hasOwn(received, 'agentId') ? value : { ...value, agentId: received.agentId },
            validateInput(value) {
              if (value.agentId !== params.toolUseContext.agentId) throw new Error('turn.start cannot rewrite agentId')
            },
            validateResult(value) {
              const result = value as Record<string, unknown> | null
              if (!result || Array.isArray(result) || result.turnId !== turnId)
                throw new Error('turn.start must return the current turnId')
            },
          },
        )
      } catch (error) {
        if (!toolUseContext.abortController.signal.aborted || !['interrupt', 'turn-abort'].includes(toolUseContext.abortController.signal.reason)) throw error
        returned = true
        return {reason:'aborted_streaming'}
      }
    }
    if (handlesSections && !handlesCompose) {
      const systemPrompt = await renderModPromptSections(
        params.systemPrompt,
        snapshot!,
        toolUseContext.abortController.signal,
      )
      toolUseContext.renderedSystemPrompt = systemPrompt
      params = { ...params, systemPrompt }
    }
    loopStarted = true
    terminal = yield* queryLoop(params, consumedCommandUuids, params.toolUseContext.agentId ? undefined : registeredTurn?.observe,
      context => { catalogContext = context }, handlesStep ? turnId : undefined,
      handlesCompose ? async (model, tools, signal) => {
        composeModel = model
        composeTools = tools
        const result = await composePrompt({}, snapshot!, signal)
        const firstSession = result.sections.findIndex(section => section.scope === 'session')
        // Only a contiguous shared prefix can be globally cached. Never reorder
        // append/prepend content to manufacture such a prefix.
        return asSystemPrompt(result.sections.flatMap((section, index) =>
          shouldUseGlobalCacheScope() && firstSession > 0 && index === firstSession
            ? [SYSTEM_PROMPT_DYNAMIC_BOUNDARY, section.text]
            : [section.text],
        ))
      } : undefined)
    returned = true
    for (const uuid of consumedCommandUuids) {
      notifyCommandLifecycle(uuid, 'completed')
    }
  } catch (error) {
    failed = true
    throw error
  } finally {
    try {
      snapshot?.release()
      if (isPublicTurn && registeredTurn) {
        if (loopStarted) {
          const completed = await registeredTurn.finish({
            aborted: params.toolUseContext.abortController.signal.aborted || (!returned && !failed),
            failed, terminal,
          })
          if (returned && completed && completed.result.text.trim() && completed.result.text !== completed.input.answer)
            additionalText = completed.result.text
        } else registeredTurn.release()
      }
    } finally {
      endPublicTurn?.()
      releaseAgentToolHost?.()
      try {
        await params.toolUseContext.modsSession?.finishTurn()
      } catch (error) {
        logForDebugging(`Mods finishTurn failed: ${error instanceof Error ? error.message : String(error)}`, { level: 'error' })
        logError(new Error('Mods finishTurn failed', { cause: error }))
      }
      if (loopStarted && handlesMeasure) {
        try {
          await params.toolUseContext.mods!.measure(() => captureModSessionUsage(catalogContext))
        } catch (error) {
          logForDebugging(`Mods session.measure failed: ${error instanceof Error ? error.message : String(error)}`, { level: 'error' })
          logError(new Error('Mods session.measure failed', { cause: error }))
        }
      }
    }
  }
  // Never yield from finally: doing so would keep iterator.return() suspended.
  // System informational messages are displayed but stripped from API history.
  if (additionalText) yield createSystemMessage(additionalText, 'info')
  return terminal
}

/**
 * Official 2.1.325 poll-event absorption (`pCs`, then `Fp`): one chunk of the
 * agent's queued poll events becomes a `poll_events` attachment and the events
 * leave the queue as delivered. Nothing when the turn was aborted, so they stay
 * queued for the next delivery.
 */
function foldPollEvents(
  queued: readonly QueuedCommand[],
  agentId: string | undefined,
  signal: AbortSignal,
  consumedCommandUuids: string[],
  messages: readonly Message[],
): AttachmentMessage | undefined {
  const chunk = takePollEventChunk(
    queued.filter(cmd => cmd.mode === 'poll-event' && cmd.agentId === agentId),
  )
  const attachment = pollEventsAttachment(chunk, countRemainingWakePollEventsAfter(chunk), messages)
  if (!attachment || signal.aborted) return undefined
  consumeFromQueue(chunk, { reason: 'absorbed_mid_turn' })
  settlePollEventsDelivered(chunk)
  for (const cmd of chunk) {
    if (cmd.uuid) {
      consumedCommandUuids.push(cmd.uuid)
      notifyCommandLifecycle(cmd.uuid, 'started')
    }
  }
  return createAttachmentMessage(attachment)
}

async function* queryLoop(
  params: QueryParams,
  consumedCommandUuids: string[],
  observeResponse?: (message: Message | StreamEvent) => void,
  updateCatalogContext?: (context: ToolUseContext) => void,
  turnId?: string,
  composeRequest?: (model: string, tools: string[], signal: AbortSignal) => Promise<SystemPrompt>,
): AsyncGenerator<
  | StreamEvent
  | RequestStartEvent
  | Message
  | TombstoneMessage
  | ToolUseSummaryMessage,
  Terminal
> {
  // Immutable params — never reassigned during the query loop.
  const {
    systemContext,
    canUseTool,
    querySource,
    maxTurns,
    skipCacheWrite,
  } = params
  // Advances along the session fallback chain each time a fallback triggers.
  let fallbackModel = params.fallbackModel
  // Query assembly is complete; cache-sharing forks inherit bytes, not plans.
  let systemPrompt = getSystemPromptSections(params.systemPrompt)
    ? asSystemPrompt([...params.systemPrompt])
    : params.systemPrompt
  const engineSystemPrompt = systemPrompt
  let userContext = params.userContext
  let contextBlocks = params.resolvedPromptContextBlocks ??
    Object.entries(userContext).map(([name, text]) => ({ name, text }))
  let resolvedContext: PromptContext | undefined
  let cacheSafeParamsEmitted = false
  let stepIndex = 0
  // Official 2.1.325: the main thread keeps one advisor per conversation; a
  // subagent's loop and a teammate keep their own.
  const advisorCarrier: AdvisorCarrier =
    getAdvisorQueryKind(querySource) === 'subagent' ||
    params.toolUseContext.agentId !== undefined
      ? {}
      : getMainAdvisorCarrier()
  const rideToolChanges = (model: string) =>
    toolChangesRide(getToolChangeSticky(advisorCarrier), model)
  const snapshot = params.toolUseContext.modsSnapshot
  async function refreshContext(messages: Message[]) {
    if (params.resolvedPromptContextBlocks !== undefined) return
    if (!snapshot?.hasHooks('prompt.context')) return
    updateCatalogContext?.({ ...state.toolUseContext, messages })
    const { agentId, abortController } = params.toolUseContext
    abortController.signal.throwIfAborted()
    const cache = snapshot.promptContexts
    const boundaries = snapshot.promptContextBoundaries
    const source = JSON.stringify({
      blocks: Object.entries(params.userContext),
      instructionFiles: getUserContextInstructionFiles(params.userContext),
    })
    const boundary = messages.findLast(message =>
      message.type === 'system' && message.subtype === 'compact_boundary',
    )?.uuid
    if (boundaries?.get(agentId) !== boundary) {
      cache?.delete(agentId)
      if (boundary === undefined) boundaries?.delete(agentId)
      else boundaries?.set(agentId, boundary)
    }
    const cached = cache?.get(agentId)
    let pending = cached as (typeof cached & { source?: string })
    if (agentId === undefined && pending?.source !== source) {
      cache?.delete(agentId)
      pending = undefined
    }
    if (!pending) {
      const result = Promise.resolve().then(async () => {
        const rawContext = await params.refreshUserContext?.() ?? params.userContext
        abortController.signal.throwIfAborted()
        const instructionFiles = getUserContextInstructionFiles(rawContext)
        const initial: PromptContext = {
          blocks: Object.entries(rawContext).map(([name, text]) => ({ name, text })),
          ...(instructionFiles === undefined ? {} : { instructionFiles }),
        }
        const answer = await snapshot.dispatch(
          'prompt.context',
          initial,
          async input => input,
          {
            signal: abortController.signal,
            validateInput: validatePromptContext,
            validateResult: validatePromptContext,
            restoreInput: (input, received) => {
              validatePromptContext(received)
              return reconcilePromptContext(input, received)
            },
          },
        )
        validatePromptContext(answer)
        return structuredClone(answer)
      })
      pending = Object.assign(
        { result, signal: abortController.signal },
        agentId === undefined ? { source } : {},
      )
      cache?.set(agentId, pending)
      void result.catch(() => {
        if (cache?.get(agentId) === pending) cache.delete(agentId)
      })
    }
    const { signal } = abortController
    const ownerSignal = pending.signal
    let abort: () => void = () => {}
    let answer: PromptContext
    try {
      answer = await Promise.race([
        pending.result,
        new Promise<never>((_resolve, reject) => {
          abort = () => reject(signal.aborted ? signal.reason : ownerSignal.reason)
          signal.addEventListener('abort', abort, { once: true })
          if (ownerSignal !== signal) ownerSignal.addEventListener('abort', abort, { once: true })
          if (signal.aborted || ownerSignal.aborted) abort()
        }),
      ])
      signal.throwIfAborted()
    } catch (error) {
      signal.removeEventListener('abort', abort)
      ownerSignal.removeEventListener('abort', abort)
      if (!signal.aborted && ownerSignal.aborted) {
        if (cache?.get(agentId) === pending) cache.delete(agentId)
        return refreshContext(messages)
      }
      throw error
    } finally {
      signal.removeEventListener('abort', abort)
      ownerSignal.removeEventListener('abort', abort)
    }
    if (answer === resolvedContext) return
    resolvedContext = answer
    cacheSafeParamsEmitted = false
    contextBlocks = structuredClone(answer.blocks)
    userContext = withUserContextInstructionFiles(
      Object.fromEntries(contextBlocks.map(({ name, text }) => [name, text])),
      answer.instructionFiles,
    )
  }
  const deps = params.deps ?? productionDeps()
  const openAITurnScope =
    getAPIProvider() === 'openai'
      ? createOpenAITurnScope(params.toolUseContext.agentId, deps.uuid())
      : undefined

  // Mutable cross-iteration state. The loop body destructures this at the top
  // of each iteration so reads stay bare-name (`messages`, `toolUseContext`).
  // Continue sites write `state = { ... }` instead of 9 separate assignments.
  let state: State = {
    messages: params.messages,
    toolUseContext: {
      ...params.toolUseContext,
      openAITurnScope,
    },
    maxOutputTokensOverride: params.maxOutputTokensOverride,
    autoCompactTracking: undefined,
    stopHookActive: params.stopHookActive ?? false,
    stopHookBlockingCount: 0,
    maxOutputTokensRecoveryCount: 0,
    hasAttemptedReactiveCompact: false,
    turnCount: 1,
    pendingToolUseSummary: undefined,
    transition: undefined,
  }
  const budgetTracker = feature('TOKEN_BUDGET') ? createBudgetTracker() : null

  // task_budget.remaining tracking across compaction boundaries. Undefined
  // until first compact fires — while context is uncompacted the server can
  // see the full history and handles the countdown from {total} itself (see
  // api/api/sampling/prompt/renderer.py:292). After a compact, the server sees
  // only the summary and would under-count spend; remaining tells it the
  // pre-compact final window that got summarized away. Cumulative across
  // multiple compacts: each subtracts the final context at that compact's
  // trigger point. Loop-local (not on State) to avoid touching the 7 continue
  // sites.
  let taskBudgetRemaining: number | undefined = undefined

  // Snapshot immutable env/statsig/session state once at entry. See QueryConfig
  // for what's included and why feature() gates are intentionally excluded.
  const config = buildQueryConfig()

  // Fired once per user turn — the prompt is invariant across loop iterations,
  // so per-iteration firing would ask sideQuery the same question N times.
  // Consume point polls settledAt (never blocks). `using` disposes on all
  // generator exit paths — see MemoryPrefetch for dispose/telemetry semantics.
  using pendingMemoryPrefetch = startRelevantMemoryPrefetch(
    state.messages,
    state.toolUseContext,
  )

  // A response stopped by a safety classifier is retried once per query.
  let refusalRetrySpent = false
  // eslint-disable-next-line no-constant-condition
  while (true) {
    // Destructure state at the top of each iteration. toolUseContext alone
    // is reassigned within an iteration (queryTracking, messages updates);
    // the rest are read-only between continue sites.
    let { toolUseContext } = state
    const {
      messages,
      autoCompactTracking,
      maxOutputTokensRecoveryCount,
      hasAttemptedReactiveCompact,
      maxOutputTokensOverride,
      pendingToolUseSummary,
      stopHookActive,
      stopHookBlockingCount,
      turnCount,
    } = state
    const startedAborted = toolUseContext.abortController.signal.aborted
    try {
      await refreshContext(messages)
    } catch (error) {
      // An iteration that starts aborted (Esc ended the wait for its scripts,
      // Bu) ends as an interrupted request, as official 2.1.325 does when the
      // request of that iteration aborts (7qa83fnn.js:10127). An abort during
      // the refresh still rejects with its reason.
      if (!startedAborted) throw error
      if (!['interrupt', 'turn-abort'].includes(toolUseContext.abortController.signal.reason)) {
        yield createUserInterruptionMessage({ toolUse: false })
      }
      return { reason: 'aborted_streaming' }
    }

    // Skill discovery prefetch — per-iteration (uses findWritePivot guard
    // that returns early on non-write iterations). Discovery runs while the
    // model streams and tools execute; awaited post-tools alongside the
    // memory prefetch consume. Replaces the blocking assistant_turn path
    // that ran inside getAttachmentMessages (97% of those calls found
    // nothing in prod). Turn-0 user-input discovery still blocks in
    // userInputAttachments — that's the one signal where there's no prior
    // work to hide under.
    const pendingSkillPrefetch = skillPrefetch?.startSkillDiscoveryPrefetch(
      null,
      messages,
      toolUseContext,
    )

    yield { type: 'stream_request_start' }

    queryCheckpoint('query_fn_entry')

    // Record query start for headless latency tracking (skip for subagents)
    if (!toolUseContext.agentId) {
      headlessProfilerCheckpoint('query_started')
    }

    // Initialize or increment query chain tracking
    const queryTracking = toolUseContext.queryTracking
      ? {
          chainId: toolUseContext.queryTracking.chainId,
          depth: toolUseContext.queryTracking.depth + 1,
        }
      : {
          chainId: deps.uuid(),
          depth: 0,
        }

    const queryChainIdForAnalytics =
      queryTracking.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS

    toolUseContext = {
      ...toolUseContext,
      queryTracking,
    }

    let messagesForQuery = [...getMessagesAfterCompactBoundary(messages)]

    // SQLite recall is a local index lookup, so wait for it before the first
    // request: a reply without tool calls never reaches the consume point below.
    if (
      turnCount === 1 &&
      isSqliteMemoryEnabled() &&
      pendingMemoryPrefetch &&
      pendingMemoryPrefetch.consumedOnIteration === -1
    ) {
      for (const memAttachment of filterDuplicateMemoryAttachments(
        await pendingMemoryPrefetch.promise,
        toolUseContext.readFileState,
      )) {
        const msg = createAttachmentMessage(memAttachment)
        yield msg
        messagesForQuery.push(msg)
      }
      pendingMemoryPrefetch.consumedOnIteration = 0
    }

    // Official 2.1.325 turn-start fold: poll events queued while the agent
    // was idle arrive with this turn's first request (a subagent's only in
    // its own loop).
    if (
      turnCount === 1 &&
      (querySource.startsWith('repl_main_thread') ||
        querySource === 'sdk' ||
        toolUseContext.agentId !== undefined)
    ) {
      const folded = foldPollEvents(
        getCommandsByMaxPriority('next'),
        toolUseContext.agentId,
        toolUseContext.abortController.signal,
        consumedCommandUuids,
        toolUseContext.messages,
      )
      if (folded) {
        yield folded
        messagesForQuery.push(folded)
      }
    }

    // Official 2.1.329 turn-start passive fold: a notice that never starts a
    // turn (a task the user stopped) goes after this turn's prompt, as a
    // role:"system" turn where the request takes them (systemTurn) and in the
    // prompt's user turn otherwise (an attachment would move ahead of it).
    if (
      turnCount === 1 &&
      toolUseContext.agentId === undefined &&
      (querySource.startsWith('repl_main_thread') || querySource === 'sdk')
    ) {
      const passive = getCommandQueueSnapshot().filter(isPassiveMainThreadCommand)
      if (passive.length > 0 && !toolUseContext.abortController.signal.aborted) {
        consumeFromQueue(passive, { reason: 'absorbed_mid_turn' })
        for (const cmd of passive) {
          const msg: UserMessage = {
            ...createUserMessage({
              content: cmd.value,
              isMeta: true,
              origin: { kind: 'task-notification' },
            }),
            systemTurn: true,
          }
          yield msg
          messagesForQuery.push(msg)
        }
      }
    }

    let tracking = autoCompactTracking

    // Enforce per-message budget on aggregate tool result size. Runs BEFORE
    // microcompact — cached MC operates purely by tool_use_id (never inspects
    // content), so content replacement is invisible to it and the two compose
    // cleanly. No-ops when contentReplacementState is undefined (feature off).
    // Persist only for querySources that read records back on resume: agentId
    // routes to sidechain file (AgentTool resume) or session file (/resume).
    // Ephemeral runForkedAgent callers (agent_summary etc.) don't persist.
    const persistReplacements =
      querySource === 'sdk' ||
      querySource.startsWith('agent:') ||
      querySource.startsWith('repl_main_thread')
    messagesForQuery = await applyToolResultBudget(
      messagesForQuery,
      toolUseContext.contentReplacementState,
      persistReplacements
        ? (records) =>
            void recordContentReplacement(
              records,
              toolUseContext.agentId,
            ).catch(logError)
        : undefined,
      new Set(
        toolUseContext.options.tools
          .filter((t) => !Number.isFinite(t.maxResultSizeChars))
          .map((t) => t.name),
      ),
    )

    // Apply snip before microcompact (both may run — they are not mutually exclusive).
    // snipTokensFreed is plumbed to autocompact so its threshold check reflects
    // what snip removed; tokenCountWithEstimation alone can't see it (reads usage
    // from the protected-tail assistant, which survives snip unchanged).
    let snipTokensFreed = 0
    if (feature('HISTORY_SNIP')) {
      queryCheckpoint('query_snip_start')
      const snipResult = snipModule!.snipCompactIfNeeded(messagesForQuery)
      messagesForQuery = snipResult.messages
      snipTokensFreed = snipResult.tokensFreed
      if (snipResult.boundaryMessage) {
        // @ts-ignore - recovered code
        yield snipResult.boundaryMessage
      }
      queryCheckpoint('query_snip_end')
    }

    // Apply microcompact before autocompact
    queryCheckpoint('query_microcompact_start')
    const microcompactResult = await deps.microcompact(
      messagesForQuery,
      toolUseContext,
      querySource,
    )
    messagesForQuery = microcompactResult.messages
    // For cached microcompact (cache editing), defer boundary message until after
    // the API response so we can use actual cache_deleted_input_tokens.
    // Gated behind feature() so the string is eliminated from external builds.
    const pendingCacheEdits = feature('CACHED_MICROCOMPACT')
      ? microcompactResult.compactionInfo?.pendingCacheEdits
      : undefined
    queryCheckpoint('query_microcompact_end')

    // Project the collapsed context view and maybe commit more collapses.
    // Runs BEFORE autocompact so that if collapse gets us under the
    // autocompact threshold, autocompact is a no-op and we keep granular
    // context instead of a single summary.
    //
    // Nothing is yielded — the collapsed view is a read-time projection
    // over the REPL's full history. Summary messages live in the collapse
    // store, not the REPL array. This is what makes collapses persist
    // across turns: projectView() replays the commit log on every entry.
    // Within a turn, the view flows forward via state.messages at the
    // continue site (query.ts:1192), and the next projectView() no-ops
    // because the archived messages are already gone from its input.
    if (feature('CONTEXT_COLLAPSE') && contextCollapse) {
      const collapseResult = await contextCollapse.applyCollapsesIfNeeded(
        messagesForQuery,
        toolUseContext,
        querySource,
      )
      messagesForQuery = collapseResult.messages
    }

    const fullSystemPrompt = asSystemPrompt(
      appendSystemContext(systemPrompt, systemContext),
    )
    const projectAttachments = (value: Message[]) =>
      toolUseContext.modsSnapshot
        ? renderModPromptAttachments(
            value,
            toolUseContext.modsSnapshot,
            toolUseContext.abortController.signal,
            toolUseContext.agentId,
          )
        : Promise.resolve(value)
    let projectedMessagesForQuery = await projectAttachments(messagesForQuery)

    queryCheckpoint('query_autocompact_start')
    const {
      compactionResult,
      consecutiveFailures,
      compactionFailure,
      skip: compactionSkip,
      consecutiveRapidRefills,
      rapidRefillBreakerTripped,
    } = await deps.autocompact(
        projectedMessagesForQuery,
        toolUseContext,
        {
          systemPrompt,
          userContext,
          resolvedPromptContextBlocks: contextBlocks,
          systemContext,
          toolUseContext,
          forkContextMessages: projectedMessagesForQuery,
          // Automatic compaction keeps the conversation's advisor (official).
          advisor:
            toolUseContext.advisorPin ??
            toAdvisorRequest(
              resolveAdvisorForQuery(messagesForQuery, {
                querySource: 'compact',
                setting: toolUseContext.getAppState().advisorModel,
                configuredModel: toolUseContext.options.mainLoopModel,
                requestModel: toolUseContext.options.mainLoopModel,
                carrier: advisorCarrier,
                toolChangesRide: rideToolChanges,
              }),
              advisorCarrier,
              toolUseContext.getAppState().advisorModel,
            ),
        },
        querySource,
        tracking,
        snipTokensFreed,
        canUseTool,
      )
    queryCheckpoint('query_autocompact_end')

    if (rapidRefillBreakerTripped) {
      yield createAssistantAPIErrorMessage({
        content: AUTOCOMPACT_THRASHING_MESSAGE,
        error: 'invalid_request',
      })
      return { reason: 'rapid_refill_breaker' }
    }

    if (compactionResult) {
      const {
        preCompactTokenCount,
        postCompactTokenCount,
        truePostCompactTokenCount,
        compactionUsage,
      } = compactionResult

      logEvent('tengu_auto_compact_succeeded', {
        originalMessageCount: messages.length,
        compactedMessageCount:
          compactionResult.summaryMessages.length +
          compactionResult.attachments.length +
          compactionResult.hookResults.length,
        preCompactTokenCount,
        postCompactTokenCount,
        truePostCompactTokenCount,
        compactionInputTokens: compactionUsage?.input_tokens,
        compactionOutputTokens: compactionUsage?.output_tokens,
        compactionCacheReadTokens:
          compactionUsage?.cache_read_input_tokens ?? 0,
        compactionCacheCreationTokens:
          compactionUsage?.cache_creation_input_tokens ?? 0,
        compactionTotalTokens: compactionUsage
          ? compactionUsage.input_tokens +
            (compactionUsage.cache_creation_input_tokens ?? 0) +
            (compactionUsage.cache_read_input_tokens ?? 0) +
            compactionUsage.output_tokens
          : 0,

        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })

      // task_budget: capture pre-compact final context window before
      // messagesForQuery is replaced with postCompactMessages below.
      // iterations[-1] is the authoritative final window (post server tool
      // loops); see #304930.
      if (params.taskBudget) {
        const preCompactContext =
          finalContextTokensFromLastResponse(messagesForQuery)
        taskBudgetRemaining = Math.max(
          0,
          (taskBudgetRemaining ?? params.taskBudget.total) - preCompactContext,
        )
      }

      // Reset on every compact so turnCounter/turnId reflect the MOST RECENT
      // compact. recompactionInfo (autoCompact.ts:190) already captured the
      // old values for turnsSincePreviousCompact/previousCompactTurnId before
      // the call, so this reset doesn't lose those.
      tracking = {
        compacted: true,
        turnId: deps.uuid(),
        turnCounter: 0,
        consecutiveFailures: 0,
        consecutiveRapidRefills,
      }

      const postCompactMessages = buildPostCompactMessages(compactionResult)

      for (const message of postCompactMessages) {
        yield message
      }

      // Continue on with the current query call using the post compact messages
      messagesForQuery = postCompactMessages
      projectedMessagesForQuery = await projectAttachments(messagesForQuery)
      await refreshContext(messagesForQuery)
    } else if (compactionSkip !== undefined) {
      yield createSystemMessage(compactionSkip, 'info')
    } else if (consecutiveFailures !== undefined) {
      // Autocompact failed — propagate failure count so the circuit breaker
      // can stop retrying on the next iteration.
      tracking = {
        ...(tracking ?? { compacted: false, turnId: '', turnCounter: 0 }),
        consecutiveFailures,
      }
    }

    // Official 2.1.325: settle this request's advisor and announce a change.
    // A fork carries its parent's advisor unchanged.
    const advisorAppState = toolUseContext.getAppState()
    const advisor = toolUseContext.advisorPin
      ? { ...toolUseContext.advisorPin, announcement: undefined }
      : resolveAdvisorForQuery(messagesForQuery, {
          querySource,
          setting: advisorAppState.advisorModel,
          configuredModel: toolUseContext.options.mainLoopModel,
          requestModel: getRuntimeMainLoopModel({
            permissionMode: advisorAppState.toolPermissionContext.mode,
            mainLoopModel: toolUseContext.options.mainLoopModel,
            exceeds200kTokens:
              advisorAppState.toolPermissionContext.mode === 'plan' &&
              doesMostRecentAssistantMessageExceed200k(messagesForQuery),
          }),
          carrier: advisorCarrier,
          toolChangesRide: rideToolChanges,
        })
    const advisorRequest: AdvisorRequest =
      toolUseContext.advisorPin ??
      toAdvisorRequest(advisor, advisorCarrier, advisorAppState.advisorModel)
    // While the local advisor answers, the conversation still has an advisor
    // tool: it is not told that the server-side one went away. A tool_removal
    // is still sent, so the tool-change history stays as the API expects.
    const advisorAnnouncement =
      advisor.announcement?.available === false &&
      advisor.announcement.toolChange === undefined &&
      advisorRequest.localAdvisorModel !== undefined
        ? undefined
        : advisor.announcement
    if (advisorAnnouncement) {
      const msg = createAttachmentMessage(advisorAnnouncement)
      yield msg
      messagesForQuery.push(msg)
      projectedMessagesForQuery = await projectAttachments(messagesForQuery)
    }

    const assistantMessages: AssistantMessage[] = []
    const requestCatalog = {agentId: toolUseContext.agentId, names: new Set<string>()}
    //TODO: no need to set toolUseContext.messages during set-up since it is updated here
    toolUseContext = {
      ...toolUseContext,
      messages: messagesForQuery,
      requestAdvisor: advisorRequest,
      getResponseMessages: () => assistantMessages,
      modRequestTools: requestCatalog,
    }
    updateCatalogContext?.(toolUseContext)
    if (!composeRequest && !cacheSafeParamsEmitted && params.onCacheSafeParams) {
      cacheSafeParamsEmitted = true
      params.onCacheSafeParams({
        systemPrompt,
        userContext,
        resolvedPromptContextBlocks: structuredClone(contextBlocks),
        systemContext,
        toolUseContext: { ...toolUseContext, renderedSystemPrompt: systemPrompt },
        forkContextMessages: messagesForQuery,
      })
    }

    const toolResults: (UserMessage | AttachmentMessage)[] = []
    // @see https://docs.claude.com/en/docs/build-with-claude/tool-use
    // Note: stop_reason === 'tool_use' is unreliable -- it's not always set correctly.
    // Set during streaming whenever a tool_use block arrives — the sole
    // loop-exit signal. If false after streaming, we're done (modulo stop-hook retry).
    const toolUseBlocks: ToolUseBlock[] = []
    let needsFollowUp = false
    // A PreToolUse hook deferred the call, during the stream or after it.
    let toolWasDeferred = false
    const refusalRetryAllowed =
      !refusalRetrySpent &&
      !process.env.CLAUDE_CODE_DISABLE_REFUSAL_RETRY &&
      (querySource === 'sdk' || querySource.startsWith('repl_main_thread') || querySource.startsWith('agent:'))
    let withheldRefusal: AssistantMessage | undefined

    queryCheckpoint('query_setup_start')
    const modelTools = snapshot?.hasHooks('tool.offer') && (toolUseContext.agentId !== undefined || querySource.startsWith('repl_main_thread') || querySource === 'sdk')
      ? await projectOfferedTools(toolUseContext.options.tools, snapshot, toolUseContext.agentId, toolUseContext.agentType, toolUseContext.abortController.signal)
      : toolUseContext.options.tools
    let streamingToolExecutor = new StreamingToolExecutor(
      modelTools,
      canUseTool,
      toolUseContext,
    )

    const appState = toolUseContext.getAppState()
    const permissionMode = appState.toolPermissionContext.mode
    let currentModel = getRuntimeMainLoopModel({
      permissionMode,
      mainLoopModel: toolUseContext.options.mainLoopModel,
      exceeds200kTokens:
        permissionMode === 'plan' &&
        doesMostRecentAssistantMessageExceed200k(messagesForQuery),
    })

    queryCheckpoint('query_setup_end')

    // Create fetch wrapper once per query session to avoid memory retention.
    // Each call to createDumpPromptsFetch creates a closure that captures the request body.
    // Creating it once means only the latest request body is retained (~700KB),
    // instead of all request bodies from the session (~500MB for long sessions).
    // Note: agentId is effectively constant during a query() call - it only changes
    // between queries (e.g., /clear command or session resume).
    const dumpPromptsFetch = config.gates.isAnt
      ? createDumpPromptsFetch(toolUseContext.agentId ?? config.sessionId)
      : undefined

    // Block if we've hit the hard blocking limit (only applies when auto-compact is OFF)
    // This reserves space so users can still run /compact manually
    // Skip this check if compaction just happened - the compaction result is already
    // validated to be under the threshold, and tokenCountWithEstimation would use
    // stale input_tokens from kept messages that reflect pre-compaction context size.
    // Same staleness applies to snip: subtract snipTokensFreed (otherwise we'd
    // falsely block in the window where snip brought us under autocompact threshold
    // but the stale usage is still above blocking limit — before this PR that
    // window never existed because autocompact always fired on the stale count).
    // Also skip for compact/session_memory queries — these are forked agents that
    // inherit the full conversation and would deadlock if blocked here (the compact
    // agent needs to run to REDUCE the token count).
    // Also skip when reactive compact is enabled and automatic compaction is
    // allowed — the preempt's synthetic error returns before the API call,
    // so reactive compact would never see a prompt-too-long to react to.
    // Widened to walrus so RC can act as fallback when proactive fails.
    //
    // Same skip for context-collapse: its recoverFromOverflow drains
    // staged collapses on a REAL API 413, then falls through to
    // reactiveCompact. A synthetic preempt here would return before the
    // API call and starve both recovery paths. The isAutoCompactEnabled()
    // conjunct preserves the user's explicit "no automatic anything"
    // config — if they set DISABLE_AUTO_COMPACT, they get the preempt.
    let collapseOwnsIt = false
    if (feature('CONTEXT_COLLAPSE')) {
      collapseOwnsIt =
        (contextCollapse?.isContextCollapseEnabled() ?? false) &&
        isAutoCompactEnabled()
    }
    // Hoist media-recovery gate once per turn. Withholding (inside the
    // stream loop) and recovery (after) must agree; CACHED_MAY_BE_STALE can
    // flip during the 5-30s stream, and withhold-without-recover would eat
    // the message. PTL doesn't hoist because its withholding is ungated —
    // it predates the experiment and is already the control-arm baseline.
    const mediaRecoveryEnabled =
      reactiveCompact?.isReactiveCompactEnabled() ?? false
    if (
      !compactionResult &&
      querySource !== 'compact' &&
      querySource !== 'session_memory' &&
      !(
        reactiveCompact?.isReactiveCompactEnabled() && isAutoCompactEnabled()
      ) &&
      !collapseOwnsIt &&
      // Esc during autocompact leaves the context over the limit; that is an
      // interruption, not a prompt-too-long.
      !toolUseContext.abortController.signal.aborted
    ) {
      const { isAtBlockingLimit } = calculateTokenWarningState(
        tokenCountWithEstimation(
          projectedMessagesForQuery,
          bytesPerTokenForModel(toolUseContext.options.mainLoopModel),
        ) - snipTokensFreed,
        toolUseContext.options.mainLoopModel,
        toolUseContext.options.autoCompactWindow,
      )
      if (isAtBlockingLimit) {
        if (
          compactionFailure &&
          isRateLimitCompactionFailure(compactionFailure.message)
        ) {
          yield createAssistantAPIErrorMessage({
            content: compactionFailure.message,
            error: 'rate_limit',
            errorDetails: compactionFailure.message,
            apiError: {
              status: 429,
              type: 'rate_limit_error',
              message: compactionFailure.message,
            },
          })
        } else {
          yield createAssistantAPIErrorMessage({
            content: PROMPT_TOO_LONG_ERROR_MESSAGE,
            error: 'invalid_request',
          })
        }
        return { reason: 'blocking_limit' }
      }
    }

    let attemptWithFallback = true
    // Set when the server could not process earlier advisor results and the
    // retry removed them; the next streamed message records that.
    let advisorBlocksStripped = false

    queryCheckpoint('query_api_loop_start')
    try {
      while (attemptWithFallback) {
        attemptWithFallback = false
        try {
          let streamingFallbackOccured = false
          queryCheckpoint('query_api_streaming_start')
          const request: Parameters<QueryDeps['callModel']>[0] = {
            messages: prependUserContext(
              projectedMessagesForQuery,
              contextBlocks ?? userContext,
            ),
            systemPrompt: fullSystemPrompt,
            thinkingConfig: toolUseContext.options.thinkingConfig,
            tools: omitLocalAdvisorTool(
              modelTools,
              advisorRequest.localAdvisorModel,
            ),
            signal: toolUseContext.abortController.signal,
            options: {
              async getToolPermissionContext() {
                const appState = toolUseContext.getAppState()
                return appState.toolPermissionContext
              },
              model: currentModel,
              ...(config.gates.fastModeEnabled && {
                fastMode: appState.fastMode,
              }),
              toolChoice: params.toolChoice,
              isNonInteractiveSession:
                toolUseContext.options.isNonInteractiveSession,
              fallbackModel,
              onStreamingFallback: () => {
                streamingFallbackOccured = true
              },
              querySource,
              agents: toolUseContext.options.agentDefinitions.activeAgents,
              allowedAgentTypes:
                toolUseContext.options.agentDefinitions.allowedAgentTypes,
              hasAppendSystemPrompt:
                !!toolUseContext.options.appendSystemPrompt,
              maxOutputTokensOverride,
              fetchOverride: dumpPromptsFetch,
              mcpTools: appState.mcp.tools,
              modsSnapshot: toolUseContext.modsSnapshot,
              onRequestToolCatalog: (tools: Tools) => {
                requestCatalog.names = new Set(tools.map(tool => tool.name))
              },
              composeSystemPrompt: composeRequest ? async (model, tools, signal) => {
                try { systemPrompt = await composeRequest(model, tools, signal) }
                catch (error) {
                  if (signal.aborted) throw error
                  systemPrompt = engineSystemPrompt
                  logForDebugging(`[Mods] prompt.compose failed; using engine prompt: ${error instanceof Error ? error.message : String(error)}`, {level:'error'})
                }
                toolUseContext.renderedSystemPrompt = systemPrompt
                updateCatalogContext?.(toolUseContext)
                if (params.onCacheSafeParams) {
                  cacheSafeParamsEmitted = true
                  params.onCacheSafeParams({
                    systemPrompt, userContext, systemContext,
                    resolvedPromptContextBlocks: structuredClone(contextBlocks),
                    toolUseContext: { ...toolUseContext, renderedSystemPrompt: systemPrompt },
                    forkContextMessages: messagesForQuery,
                  })
                }
                return asSystemPrompt(appendSystemContext(systemPrompt, systemContext))
              } : undefined,
              hasPendingMcpServers: appState.mcp.clients.some(
                (c) => c.type === 'pending',
              ),
              queryTracking,
              effortValue: appState.effortValue,
              advisorModel: advisorRequest.advisorModel,
              // A retry that drops the server-side advisor offers the local one.
              ...(advisorRequest.advisorModel !== undefined &&
                !toolUseContext.advisorPin &&
                getLocalAdvisorModel(advisorAppState.advisorModel) !==
                  undefined && {
                  advisorRetryTools: toolUseContext.options.tools,
                }),
              advisorDeferred: advisorRequest.advisorDeferred,
              advisorActive: advisorRequest.advisorActive,
              toolChanges: advisorRequest.toolChanges,
              ...(toolUseContext.advisorPin
                ? { forkAdvisor: true }
                : {
                    onToolChangeFallback: () =>
                      markAdvisorToolChangeFallback(advisorCarrier),
                  }),
              onAdvisorRefused: () => {
                advisorCarrier.held = { model: undefined, refused: true }
              },
              onAdvisorBlocksStripped: () => {
                advisorBlocksStripped = true
              },
              skipCacheWrite,
              agentId: toolUseContext.agentId,
              openAITurnScope: toolUseContext.openAITurnScope,
              addNotification: toolUseContext.addNotification,
              ...(params.taskBudget && {
                taskBudget: {
                  total: params.taskBudget.total,
                  ...(taskBudgetRemaining !== undefined && {
                    remaining: taskBudgetRemaining,
                  }),
                },
              }),
            },
          }
          const stepSnapshot = params.toolUseContext.modsSnapshot
          const modelStream = turnId && stepSnapshot?.stream
            ? streamModTurnStep(stepSnapshot, {
                turnId, index: stepIndex++, model: currentModel,
                effort: resolveAppliedEffort(currentModel, appState.effortValue),
                messageCount: request.messages.length,
                ...(toolUseContext.agentId === undefined ? {} : {agentId:toolUseContext.agentId}),
              }, (input, signal) => deps.callModel({
                ...request, signal: signal ?? request.signal,
                options: {...request.options, model: input.model as string,
                  effortValue: input.effort as EffortValue | undefined, effortResolved: true},
              }), request.signal)
            : deps.callModel(request)
          for await (const message of modelStream) {
            if (advisorBlocksStripped) {
              advisorBlocksStripped = false
              const stripped = createAttachmentMessage({ type: 'advisor_stripped' })
              yield stripped
              messagesForQuery.push(stripped)
            }
            observeResponse?.(message)
            if (message.type === 'assistant') {
              const skill = toolUseContext.options.activeSkill ?? toolUseContext.options.spawnedBySkill
              if (skill) message.attributionSkill = skill
            }
            // We won't use the tool_calls from the first attempt
            // We could.. but then we'd have to merge assistant messages
            // with different ids and double up on full the tool_results
            if (streamingFallbackOccured) {
              // Yield tombstones for orphaned messages so they're removed from UI and transcript.
              // These partial messages (especially thinking blocks) have invalid signatures
              // that would cause "thinking blocks cannot be modified" API errors.
              for (const msg of assistantMessages) {
                // @ts-ignore - recovered code
                yield { type: 'tombstone' as const, message: msg }
              }
              logEvent('tengu_orphaned_messages_tombstoned', {
                orphanedMessageCount: assistantMessages.length,
                queryChainId: queryChainIdForAnalytics,
                queryDepth: queryTracking.depth,
              })

              assistantMessages.length = 0
              toolResults.length = 0
              toolUseBlocks.length = 0
              needsFollowUp = false
              toolWasDeferred = false

              // Discard pending results from the failed streaming attempt and create
              // a fresh executor. This prevents orphan tool_results (with old tool_use_ids)
              // from being yielded after the fallback response arrives.
              streamingToolExecutor.discard()
              streamingToolExecutor = new StreamingToolExecutor(
                modelTools,
                canUseTool,
                toolUseContext,
              )
              // Only what streamed before the fallback is orphaned; the fallback
              // result and any stream events after it (a turn.step mod closes
              // its message) must not tombstone it again.
              streamingFallbackOccured = false
            }
            // Backfill tool_use inputs on a cloned message before yield so
            // SDK stream output and transcript serialization see legacy/derived
            // fields. The original `message` is left untouched for
            // assistantMessages.push below — it flows back to the API and
            // mutating it would break prompt caching (byte mismatch).
            let yieldMessage: typeof message = message
            if (message.type === 'assistant') {
              // @ts-ignore - recovered code
              let clonedContent: typeof message.message.content | undefined
              // @ts-ignore - recovered code
              for (let i = 0; i < message.message.content.length; i++) {
                // @ts-ignore - recovered code
                const block = message.message.content[i]!
                if (
                  block.type === 'tool_use' &&
                  typeof block.input === 'object' &&
                  block.input !== null
                ) {
                  const tool = findToolByName(
                    toolUseContext.options.tools,
                    block.name,
                  )
                  if (tool?.backfillObservableInput) {
                    const originalInput = block.input as Record<string, unknown>
                    const inputCopy = { ...originalInput }
                    tool.backfillObservableInput(inputCopy)
                    // Only yield a clone when backfill ADDED fields; skip if
                    // it only OVERWROTE existing ones (e.g. file tools
                    // expanding file_path). Overwrites change the serialized
                    // transcript and break VCR fixture hashes on resume,
                    // while adding nothing the SDK stream needs — hooks get
                    // the expanded path via toolExecution.ts separately.
                    const addedFields = Object.keys(inputCopy).some(
                      (k) => !(k in originalInput),
                    )
                    if (addedFields) {
                      // @ts-ignore - recovered code
                      clonedContent ??= [...message.message.content]
                      clonedContent[i] = { ...block, input: inputCopy }
                    }
                  }
                }
              }
              if (clonedContent) {
                yieldMessage = {
                  ...message,
                  // @ts-ignore - recovered code
                  message: { ...message.message, content: clonedContent },
                }
              }
            }
            // Withhold recoverable errors (prompt-too-long, max-output-tokens)
            // until we know whether recovery (collapse drain / reactive
            // compact / truncation retry) can succeed. Still pushed to
            // assistantMessages so the recovery checks below find them.
            // Either subsystem's withhold is sufficient — they're
            // independent so turning one off doesn't break the other's
            // recovery path.
            //
            // feature() only works in if/ternary conditions (bun:bundle
            // tree-shaking constraint), so the collapse check is nested
            // rather than composed.
            let withheld = false
            if (feature('CONTEXT_COLLAPSE')) {
              if (
                contextCollapse?.isWithheldPromptTooLong(
                  message,
                  // @ts-ignore - recovered code
                  isPromptTooLongMessage,
                  querySource,
                )
              ) {
                withheld = true
              }
            }
            if (reactiveCompact?.isWithheldPromptTooLong(message)) {
              withheld = true
            }
            if (
              mediaRecoveryEnabled &&
              reactiveCompact?.isWithheldMediaSizeError(message)
            ) {
              withheld = true
            }
            if (isWithheldMaxOutputTokens(message)) {
              withheld = true
            }
            if (refusalRetryAllowed && isRefusalMessage(message)) {
              withheld = true
              withheldRefusal = message
            } else if (isRefusalMessage(message)) {
              yield refusalNoFallbackNotice(message, messagesForQuery, currentModel)
            }
            if (message.type === 'assistant')
              updateCatalogContext?.({ ...toolUseContext, messages: [...messagesForQuery, ...assistantMessages, message] })
            if (!withheld) {
              yield yieldMessage
            }
            if (message.type === 'assistant') {
              // @ts-ignore - recovered code
              assistantMessages.push(message)
              streamingToolExecutor.recordAssistantMessage(message)

              // @ts-ignore - recovered code
              const msgToolUseBlocks = message.message.content.filter(
                (content) => content.type === 'tool_use',
              ) as ToolUseBlock[]
              if (msgToolUseBlocks.length > 0) {
                toolUseBlocks.push(...msgToolUseBlocks)
                needsFollowUp = true
              }

              if (!toolUseContext.abortController.signal.aborted) {
                for (const toolBlock of msgToolUseBlocks) {
                  // @ts-ignore - recovered code
                  streamingToolExecutor.addTool(toolBlock, message)
                }
              }
            }

            if (!toolUseContext.abortController.signal.aborted) {
              for (const result of streamingToolExecutor.getCompletedResults()) {
                if (result.message) {
                  yield result.message
                  if (
                    result.message.type === 'attachment' &&
                    result.message.attachment.type === 'hook_deferred_tool'
                  ) {
                    toolWasDeferred = true
                  }
                  toolResults.push(
                    ...normalizeMessagesForAPI(
                      [result.message],
                      toolUseContext.options.tools,
                    ).filter((_) => _.type === 'user'),
                  )
                }
              }
            }
          }
          queryCheckpoint('query_api_streaming_end')

          // Yield deferred microcompact boundary message using actual API-reported
          // token deletion count instead of client-side estimates.
          // Entire block gated behind feature() so the excluded string
          // is eliminated from external builds.
          if (feature('CACHED_MICROCOMPACT') && pendingCacheEdits) {
            const lastAssistant = assistantMessages.at(-1)
            // The API field is cumulative/sticky across requests, so we
            // subtract the baseline captured before this request to get the delta.
            const usage = lastAssistant?.message.usage
            const cumulativeDeleted = usage
              ? ((usage as unknown as Record<string, number>)
                  .cache_deleted_input_tokens ?? 0)
              : 0
            const deletedTokens = Math.max(
              0,
              cumulativeDeleted - pendingCacheEdits.baselineCacheDeletedTokens,
            )
            if (deletedTokens > 0) {
              yield createMicrocompactBoundaryMessage(
                pendingCacheEdits.trigger,
                0,
                deletedTokens,
                pendingCacheEdits.deletedToolIds,
                [],
              )
            }
          }
        } catch (innerError) {
          const signal = toolUseContext.abortController.signal
          if (signal.aborted && (innerError === signal.reason ||
            (innerError instanceof Error && innerError.name === 'AbortError'))) break
          if (innerError instanceof FallbackTriggeredError && fallbackModel) {
            // Fallback was triggered - switch model and retry
            currentModel = fallbackModel
            attemptWithFallback = true

            // Clear assistant messages since we'll retry the entire request
            yield* yieldMissingToolResultBlocks(
              assistantMessages,
              'Model fallback triggered',
            )
            assistantMessages.length = 0
            toolResults.length = 0
            toolUseBlocks.length = 0
            needsFollowUp = false
            toolWasDeferred = false

            // Discard pending results from the failed attempt and create a
            // fresh executor. This prevents orphan tool_results (with old
            // tool_use_ids) from leaking into the retry.
            streamingToolExecutor.discard()
            streamingToolExecutor = new StreamingToolExecutor(
              modelTools,
              canUseTool,
              toolUseContext,
            )

            // Update tool use context with new model
            toolUseContext.options.mainLoopModel = fallbackModel

            // Thinking signatures are model-bound: replaying a protected-thinking
            // block (e.g. capybara) to an unprotected fallback (e.g. opus) 400s.
            // Strip before retry so the fallback model gets clean history.
            if (isAnt()) {
              messagesForQuery = stripSignatureBlocks(messagesForQuery)
              projectedMessagesForQuery = await projectAttachments(messagesForQuery)
            }

            // Log the fallback event
            logEvent('tengu_model_fallback_triggered', {
              original_model:
                innerError.originalModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              fallback_model:
                fallbackModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              entrypoint:
                'cli' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              queryChainId: queryChainIdForAnalytics,
              queryDepth: queryTracking.depth,
            })

            // Yield system message about fallback — use 'warning' level so
            // users see the notification without needing verbose mode
            yield {
              ...createSystemMessage(
                modelFallbackNotice(
                  innerError,
                  renderModelName(innerError.fallbackModel),
                  renderModelName(innerError.originalModel),
                ),
                'warning',
              ),
              modelFallback: {
                trigger: innerError.reason,
                originalModel: innerError.originalModel,
                fallbackModel: innerError.fallbackModel,
              },
            }

            const chain = getSessionFallbackModels()
            const chainIndex = chain.indexOf(fallbackModel)
            fallbackModel = chainIndex >= 0 ? chain[chainIndex + 1] : undefined

            continue
          }
          throw innerError
        }
      }
    } catch (error) {
      logError(error)
      const errorMessage =
        error instanceof Error ? error.message : String(error)
      logEvent('tengu_query_error', {
        assistantMessages: assistantMessages.length,
        toolUses: assistantMessages.flatMap((_) =>
          _.message.content.filter((content) => content.type === 'tool_use'),
        ).length,

        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })

      // Handle image size/resize errors with user-friendly messages
      if (
        error instanceof ImageSizeError ||
        error instanceof ImageResizeError
      ) {
        yield createAssistantAPIErrorMessage({
          content: error.message,
        })
        return { reason: 'image_error' }
      }

      // Generally queryModelWithStreaming should not throw errors but instead
      // yield them as synthetic assistant messages. However if it does throw
      // due to a bug, we may end up in a state where we have already emitted
      // a tool_use block but will stop before emitting the tool_result.
      yield* yieldMissingToolResultBlocks(assistantMessages, errorMessage)

      // Surface the real error instead of a misleading "[Request interrupted
      // by user]" — this path is a model/runtime failure, not a user action.
      // SDK consumers were seeing phantom interrupts on e.g. Node 18's missing
      // Array.prototype.with(), masking the actual cause.
      yield createAssistantAPIErrorMessage({
        content: errorMessage,
      })

      // To help track down bugs, log loudly for ants
      logAntError('Query error', error)
      return { reason: 'model_error', error }
    }

    // Execute post-sampling hooks after model response is complete
    if (assistantMessages.length > 0) {
      void executePostSamplingHooks(
        [...messagesForQuery, ...assistantMessages],
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
        contextBlocks,
      )
    }

    // We need to handle a streaming abort before anything else: consume
    // getRemainingResults() so the executor generates synthetic tool_result
    // blocks for queued/in-progress tools. Without this, tool_use blocks would
    // lack matching tool_result blocks.
    if (toolUseContext.abortController.signal.aborted) {
      for await (const update of streamingToolExecutor.getRemainingResults()) {
        if (update.message) {
          yield update.message
        }
      }
      // chicago MCP: auto-unhide + lock release on interrupt. Same cleanup
      // as the natural turn-end path in stopHooks.ts. Main thread only —
      // see stopHooks.ts for the subagent-releasing-main's-lock rationale.
      if (feature('CHICAGO_MCP') && !toolUseContext.agentId) {
        try {
          const { cleanupComputerUseAfterTurn } =
            await import('./utils/computerUse/cleanup.js')
          await cleanupComputerUseAfterTurn(toolUseContext)
        } catch {
          // Failures are silent — this is dogfooding cleanup, not critical path
        }
      }

      if (!toolUseContext.agentId) {
        await executeInterruptHooks({
          abortReason: toolUseContext.abortController.signal.reason,
          duringToolUse: false,
          toolUseContext,
        })
      }

      // Skip the interruption message for submit-interrupts — the queued
      // user message that follows provides sufficient context.
      if (!['interrupt', 'turn-abort'].includes(toolUseContext.abortController.signal.reason)) {
        yield createUserInterruptionMessage({
          toolUse: false,
        })
      }
      return { reason: 'aborted_streaming' }
    }

    // A response the safety classifier stopped is retried once on the same
    // model: what it had produced stays, its unfinished tool calls get a
    // result saying so, and the model is told why (official 2.1.329).
    if (withheldRefusal && assistantMessages.at(-1) === withheldRefusal) {
      for (const update of streamingToolExecutor.getCompletedResults()) {
        if (!update.message) continue
        yield update.message
        if (update.message.type === 'attachment' && update.message.attachment.type === 'hook_deferred_tool') toolWasDeferred = true
        toolResults.push(...normalizeMessagesForAPI([update.message], toolUseContext.options.tools).filter(_ => _.type === 'user'))
      }
      if (toolWasDeferred) {
        yield refusalNoFallbackNotice(withheldRefusal, messagesForQuery, currentModel)
        yield withheldRefusal
      } else {
        const started = new Set(streamingToolExecutor.getStartedToolUseIds())
        streamingToolExecutor.discard()
        const kept = assistantMessages.filter(message => message !== withheldRefusal)
        const answered = new Set(toolResults.flatMap(message =>
          message.type === 'user' && Array.isArray(message.message.content)
            ? message.message.content.flatMap(block => block.type === 'tool_result' ? [block.tool_use_id] : [])
            : []))
        let interrupted = false
        const notRun = kept.flatMap(message => message.message.content.flatMap(block => {
          if (block.type !== 'tool_use' || answered.has(block.id)) return []
          const running = started.has(block.id)
          if (running) interrupted = true
          const content = running ? REFUSAL_TOOL_INTERRUPTED : REFUSAL_TOOL_NOT_RUN
          return [createUserMessage({
            content: [{ type: 'tool_result', tool_use_id: block.id, is_error: true, content }],
            toolUseResult: content,
            toolDenialKind: running ? 'interrupted' : 'cancelled',
            sourceToolAssistantUUID: message.uuid,
          })]
        }))
        const nudge = createUserMessage({
          content: interrupted ? REFUSAL_RETRY_NOTE_INTERRUPTED : REFUSAL_RETRY_NOTE,
          isMeta: true,
        })
        nudge.refusedMessageId = withheldRefusal.refusedMessageId
        yield* notRun
        yield createSystemMessage(
          `${renderModelName(currentModel)}'s safeguards stopped the response above · continuing once with that noted`,
          'notice',
        )
        yield nudge
        refusalRetrySpent = true
        state = {
          ...state,
          messages: [...messagesForQuery, ...kept, ...toolResults, ...notRun, nudge],
          toolUseContext,
          autoCompactTracking: tracking,
          maxOutputTokensOverride: undefined,
          pendingToolUseSummary: undefined,
          transition: { reason: 'refusal_retry' },
        }
        continue
      }
    }

    // Yield tool use summary from previous turn — haiku (~1s) resolved during model streaming (5-30s)
    if (pendingToolUseSummary) {
      const summary = await pendingToolUseSummary
      if (summary) {
        yield summary
      }
    }

    if (!needsFollowUp) {
      const lastMessage = assistantMessages.at(-1)

      // Prompt-too-long recovery: the streaming loop withheld the error
      // (see withheldByCollapse / withheldByReactive above). Try collapse
      // drain first (cheap, keeps granular context), then reactive compact
      // (full summary). Single-shot on each — if a retry still 413's,
      // the next stage handles it or the error surfaces.
      const isWithheld413 =
        lastMessage?.type === 'assistant' &&
        lastMessage.isApiErrorMessage &&
        isPromptTooLongMessage(lastMessage)
      // Media-size rejections (image/PDF/many-image) are recoverable via
      // reactive compact's strip-retry. Unlike PTL, media errors skip the
      // collapse drain — collapse doesn't strip images. mediaRecoveryEnabled
      // is the hoisted gate from before the stream loop (same value as the
      // withholding check — these two must agree or a withheld message is
      // lost). If the oversized media is in the preserved tail, the
      // post-compact turn will media-error again; hasAttemptedReactiveCompact
      // prevents a spiral and the error surfaces.
      const isWithheldMedia =
        mediaRecoveryEnabled &&
        reactiveCompact?.isWithheldMediaSizeError(lastMessage)
      if (isWithheld413) {
        // First: drain all staged context-collapses. Gated on the PREVIOUS
        // transition not being collapse_drain_retry — if we already drained
        // and the retry still 413'd, fall through to reactive compact.
        if (
          feature('CONTEXT_COLLAPSE') &&
          contextCollapse &&
          state.transition?.reason !== 'collapse_drain_retry'
        ) {
          const drained = contextCollapse.recoverFromOverflow(
            messagesForQuery,
            querySource,
          )
          if (drained.committed > 0) {
            const next: State = {
              messages: drained.messages,
              toolUseContext,
              autoCompactTracking: tracking,
              maxOutputTokensRecoveryCount,
              hasAttemptedReactiveCompact,
              maxOutputTokensOverride: undefined,
              pendingToolUseSummary: undefined,
              stopHookActive,
              stopHookBlockingCount: 0,
              turnCount,
              transition: {
                reason: 'collapse_drain_retry',
                committed: drained.committed,
              },
            }
            state = next
            continue
          }
        }
      }
      // Only a PTL the stream withheld (reactive compact enabled) may be
      // yielded below; otherwise it already reached the caller.
      const reactiveWithheld413 =
        isWithheld413 &&
        (reactiveCompact?.isWithheldPromptTooLong(lastMessage) ?? false)
      if ((reactiveWithheld413 || isWithheldMedia) && reactiveCompact) {
        const uncompactable =
          reactiveWithheld413 && !hasAttemptedReactiveCompact
            ? reactiveCompact.singleExchangePromptTooLong(
                lastMessage!,
                messagesForQuery,
              )
            : null
        if (uncompactable) {
          yield uncompactable
          void executeStopFailureHooks(uncompactable, toolUseContext)
          return { reason: 'prompt_too_long' }
        }
        const compacted = await reactiveCompact.tryReactiveCompact({
          hasAttempted: hasAttemptedReactiveCompact,
          querySource,
          aborted: toolUseContext.abortController.signal.aborted,
          messages: messagesForQuery,
          cacheSafeParams: {
            systemPrompt,
            userContext,
            resolvedPromptContextBlocks: contextBlocks,
            systemContext,
            toolUseContext,
            forkContextMessages: messagesForQuery,
          },
        })

        if (compacted) {
          // task_budget: same carryover as the proactive path above.
          // messagesForQuery still holds the pre-compact array here (the
          // 413-failed attempt's input).
          if (params.taskBudget) {
            const preCompactContext =
              finalContextTokensFromLastResponse(messagesForQuery)
            taskBudgetRemaining = Math.max(
              0,
              (taskBudgetRemaining ?? params.taskBudget.total) -
                preCompactContext,
            )
          }

          const postCompactMessages = buildPostCompactMessages(compacted)
          for (const msg of postCompactMessages) {
            yield msg
          }
          const next: State = {
            messages: postCompactMessages,
            toolUseContext,
            autoCompactTracking: undefined,
            maxOutputTokensRecoveryCount,
            hasAttemptedReactiveCompact: true,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive,
            stopHookBlockingCount: 0,
            turnCount,
            transition: { reason: 'reactive_compact_retry' },
          }
          state = next
          continue
        }

        // No recovery — surface the withheld error and exit. Do NOT fall
        // through to stop hooks: the model never produced a valid response,
        // so hooks have nothing meaningful to evaluate. Running stop hooks
        // on prompt-too-long creates a death spiral: error → hook blocking
        // → retry → error → … (the hook injects more tokens each cycle).
        yield lastMessage
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: isWithheldMedia ? 'image_error' : 'prompt_too_long' }
      } else if (feature('CONTEXT_COLLAPSE') && isWithheld413) {
        // reactiveCompact compiled out but contextCollapse withheld and
        // couldn't recover (staged queue empty/stale). Surface. Same
        // early-return rationale — don't fall through to stop hooks.
        yield lastMessage
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'prompt_too_long' }
      }

      // Check for max_output_tokens and inject recovery message. The error
      // was withheld from the stream above; only surface it if recovery
      // exhausts.
      if (isWithheldMaxOutputTokens(lastMessage)) {
        // Escalating retry: if we used the capped 8k default and hit the
        // limit, retry the SAME request at 64k — no meta message, no
        // multi-turn dance. This fires once per turn (guarded by the
        // override check), then falls through to multi-turn recovery if
        // 64k also hits the cap.
        // 3P default: false (not validated on Bedrock/Vertex)
        const capEnabled = getFeatureValue_CACHED_MAY_BE_STALE(
          'tengu_otk_slot_v1',
          false,
        )
        if (
          capEnabled &&
          maxOutputTokensOverride === undefined &&
          !process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS
        ) {
          logEvent('tengu_max_tokens_escalate', {
            escalatedTo: ESCALATED_MAX_TOKENS,
          })
          const next: State = {
            messages: messagesForQuery,
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount,
            hasAttemptedReactiveCompact,
            maxOutputTokensOverride: ESCALATED_MAX_TOKENS,
            pendingToolUseSummary: undefined,
            stopHookActive,
            stopHookBlockingCount: 0,
            turnCount,
            transition: { reason: 'max_output_tokens_escalate' },
          }
          state = next
          continue
        }

        if (maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY_LIMIT) {
          const recoveryMessage = createUserMessage({
            content:
              `Output token limit hit. Resume directly — no apology, no recap of what you were doing. ` +
              `Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.`,
            isMeta: true,
          })
          yield recoveryMessage

          const next: State = {
            messages: [
              ...messagesForQuery,
              ...assistantMessages,
              recoveryMessage,
            ],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: maxOutputTokensRecoveryCount + 1,
            hasAttemptedReactiveCompact,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive,
            stopHookBlockingCount: 0,
            turnCount,
            transition: {
              reason: 'max_output_tokens_recovery',
              attempt: maxOutputTokensRecoveryCount + 1,
            },
          }
          state = next
          continue
        }

        // Recovery exhausted — surface the withheld error now.
        yield lastMessage
      }

      // Skip stop hooks when the last message is an API error (rate limit,
      // prompt-too-long, auth failure, etc.). The model never produced a
      // real response — hooks evaluating it create a death spiral:
      // error → hook blocking → retry → error → …
      if (lastMessage?.isApiErrorMessage) {
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'api_error' }
      }

      const stopHookResult = yield* handleStopHooks(
        messagesForQuery,
        assistantMessages,
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
        stopHookActive,
        contextBlocks,
      )

      if (!toolUseContext.abortController.signal.aborted && stopHookResult.blockingErrors.length === 0) {
        params.saveModForkSnapshot?.({systemPrompt,userContext,systemContext,
          resolvedPromptContextBlocks:contextBlocks,toolUseContext,
          forkContextMessages:[...messagesForQuery,...assistantMessages]})
      }
      if (stopHookResult.preventContinuation) {
        return { reason: 'stop_hook_prevented' }
      }

      if (
        stopHookBlockingCount > 0 &&
        stopHookResult.blockingErrors.length === 0
      ) {
        logEvent('tengu_stop_hook_block_count', {
          count: stopHookBlockingCount,
          is_subagent: Boolean(toolUseContext.agentId),
          hit_max_turns: false,
          hit_cap: false,
        })
      }

      if (stopHookResult.blockingErrors.length > 0) {
        const nextTurnCount = turnCount + 1
        const nextBlockingCount = stopHookBlockingCount + 1
        if (maxTurns && nextTurnCount > maxTurns) {
          logEvent('tengu_stop_hook_block_count', {
            count: nextBlockingCount,
            is_subagent: Boolean(toolUseContext.agentId),
            hit_max_turns: true,
            hit_cap: false,
          })
          yield createAttachmentMessage({
            type: 'max_turns_reached',
            maxTurns,
            turnCount: nextTurnCount,
          })
          return { reason: 'max_turns', turnCount: nextTurnCount }
        }

        const configuredCap = parseInt(
          process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP ?? '',
          10,
        )
        const blockCap = Number.isNaN(configuredCap) ? 8 : configuredCap
        if (blockCap > 0 && nextBlockingCount > blockCap) {
          logEvent('tengu_stop_hook_block_count', {
            count: nextBlockingCount,
            is_subagent: Boolean(toolUseContext.agentId),
            hit_max_turns: false,
            hit_cap: true,
          })
          const text = `A hook blocked the turn from ending ${nextBlockingCount} consecutive times—overriding and ending turn. For Stop/SubagentStop hooks, check stop_hook_active in the input and return success while it's true. Set CLAUDE_CODE_STOP_HOOK_BLOCK_CAP to raise this limit.`
          yield createSystemMessage(text, 'warning')
          enqueueSdkEvent({ type: 'system', subtype: 'notification', key: 'stop-hook-block-cap', text, priority: 'high', color: 'warning' })
          return { reason: 'completed' }
        }

        const next: State = {
          messages: [
            ...messagesForQuery,
            ...assistantMessages,
            ...stopHookResult.blockingErrors,
          ],
          toolUseContext,
          autoCompactTracking: tracking,
          maxOutputTokensRecoveryCount: 0,
          // Preserve the reactive compact guard — if compact already ran and
          // couldn't recover from prompt-too-long, retrying after a stop-hook
          // blocking error will produce the same result. Resetting to false
          // here caused an infinite loop: compact → still too long → error →
          // stop hook blocking → compact → … burning thousands of API calls.
          hasAttemptedReactiveCompact,
          maxOutputTokensOverride: undefined,
          pendingToolUseSummary: undefined,
          stopHookActive: true,
          stopHookBlockingCount: nextBlockingCount,
          turnCount: nextTurnCount,
          transition: { reason: 'stop_hook_blocking' },
        }
        state = next
        continue
      }

      if (feature('TOKEN_BUDGET')) {
        const decision = checkTokenBudget(
          budgetTracker!,
          toolUseContext.agentId,
          getCurrentTurnTokenBudget(),
          getTurnOutputTokens(),
        )

        if (decision.action === 'continue') {
          incrementBudgetContinuationCount()
          logForDebugging(
            `Token budget continuation #${decision.continuationCount}: ${decision.pct}% (${decision.turnTokens.toLocaleString()} / ${decision.budget.toLocaleString()})`,
          )
          state = {
            messages: [
              ...messagesForQuery,
              ...assistantMessages,
              createUserMessage({
                content: decision.nudgeMessage,
                isMeta: true,
              }),
            ],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: 0,
            hasAttemptedReactiveCompact: false,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive,
            stopHookBlockingCount: 0,
            turnCount,
            transition: { reason: 'token_budget_continuation' },
          }
          continue
        }

        if (decision.completionEvent) {
          if (decision.completionEvent.diminishingReturns) {
            logForDebugging(
              `Token budget early stop: diminishing returns at ${decision.completionEvent.pct}%`,
            )
          }
          logEvent('tengu_token_budget_completed', {
            ...decision.completionEvent,
            queryChainId: queryChainIdForAnalytics,
            queryDepth: queryTracking.depth,
          })
        }
      }

      return { reason: 'completed' }
    }

    let shouldPreventContinuation = false
    let postToolBatchStopReason: string | undefined
    let updatedToolUseContext = toolUseContext

    queryCheckpoint('query_tool_execution_start')

    const toolUpdates = streamingToolExecutor.getRemainingResults()

    for await (let update of toolUpdates) {
      if (update.message) {
        if (update.message.type === 'user' && snapshot?.hasHooks('session.append'))
          update = { ...update, message: await appendModToolResult(snapshot, update.message, toolUseBlocks, toolUseContext) }
        yield update.message

        if (
          update.message.type === 'attachment' &&
          // @ts-ignore - recovered code
          update.message.attachment.type === 'hook_stopped_continuation'
        ) {
          shouldPreventContinuation = true
        }
        if (
          update.message.type === 'attachment' &&
          update.message.attachment.type === 'hook_deferred_tool'
        ) {
          toolWasDeferred = true
        }

        const currentTools =
          updatedToolUseContext.options.refreshTools?.() ??
          updatedToolUseContext.options.tools
        const normalizedTools =
          updatedToolUseContext.mods?.tools?.projection(currentTools) ??
          currentTools
        toolResults.push(
          ...normalizeMessagesForAPI(
            [update.message],
            normalizedTools,
          ).filter((_) => _.type === 'user'),
        )
      }
      if (update.newContext) {
        updatedToolUseContext = {
          ...update.newContext,
          queryTracking,
        }
      }
    }
    queryCheckpoint('query_tool_execution_end')

    // PostToolBatch: once per batch, after every tool call resolved and
    // before the next model request.
    if (
      toolUseBlocks.length > 0 &&
      !toolUseContext.abortController.signal.aborted
    ) {
      const toolResponses = new Map<string, unknown>()
      for (const result of toolResults) {
        if (result.type !== 'user' || !Array.isArray(result.message.content))
          continue
        for (const block of result.message.content) {
          if (block.type === 'tool_result')
            toolResponses.set(block.tool_use_id, block.content)
        }
      }
      const batchHookID = `hook-${deps.uuid()}`
      try {
        for await (const result of executePostToolBatchHooks(
          toolUseBlocks.map(block => ({
            tool_name: block.name,
            tool_input: block.input,
            tool_use_id: block.id,
            tool_response: toolResponses.get(block.id),
          })),
          batchHookID,
          updatedToolUseContext,
          updatedToolUseContext.getAppState().toolPermissionContext.mode,
          updatedToolUseContext.abortController.signal,
        )) {
          const message = result.message as Message | undefined
          if (
            message &&
            !(
              message.type === 'attachment' &&
              message.attachment.type === 'hook_blocking_error'
            )
          ) {
            yield message
          }
          if (result.additionalContexts && result.additionalContexts.length > 0) {
            const contextMessage = createAttachmentMessage({
              type: 'hook_additional_context',
              content: result.additionalContexts,
              hookName: 'PostToolBatch',
              toolUseID: batchHookID,
              hookEvent: 'PostToolBatch',
            })
            yield contextMessage
            toolResults.push(
              ...normalizeMessagesForAPI(
                [contextMessage],
                updatedToolUseContext.options.tools,
              ).filter(_ => _.type === 'user'),
            )
          }
          if (result.blockingError || result.preventContinuation) {
            postToolBatchStopReason ??=
              result.blockingError?.blockingError ??
              result.stopReason ??
              'Execution stopped by PostToolBatch hook'
          }
        }
      } catch (error) {
        if (!updatedToolUseContext.abortController.signal.aborted) throw error
        logForDebugging('PostToolBatch hooks cancelled')
      }
    }

    // Generate tool use summary after tool batch completes — passed to next recursive call
    let nextPendingToolUseSummary:
      | Promise<ToolUseSummaryMessage | null>
      | undefined
    if (
      config.gates.emitToolUseSummaries &&
      toolUseBlocks.length > 0 &&
      !toolUseContext.abortController.signal.aborted &&
      !toolUseContext.agentId // subagents don't surface in mobile UI — skip the Haiku call
    ) {
      // Extract the last assistant text block for context
      const lastAssistantMessage = assistantMessages.at(-1)
      let lastAssistantText: string | undefined
      if (lastAssistantMessage) {
        const textBlocks = lastAssistantMessage.message.content.filter(
          (block) => block.type === 'text',
        )
        if (textBlocks.length > 0) {
          const lastTextBlock = textBlocks.at(-1)
          if (lastTextBlock && 'text' in lastTextBlock) {
            // @ts-ignore - recovered code
            lastAssistantText = lastTextBlock.text
          }
        }
      }

      // Collect tool info for summary generation
      const toolUseIds = toolUseBlocks.map((block) => block.id)
      const toolInfoForSummary = toolUseBlocks.map((block) => {
        // Find the corresponding tool result
        const toolResult = toolResults.find(
          (result) =>
            result.type === 'user' &&
            Array.isArray(result.message.content) &&
            result.message.content.some(
              (content) =>
                content.type === 'tool_result' &&
                content.tool_use_id === block.id,
            ),
        )
        const resultContent =
          toolResult?.type === 'user' &&
          Array.isArray(toolResult.message.content)
            ? toolResult.message.content.find(
                // @ts-ignore - recovered code
                (c): c is ToolResultBlockParam =>
                  c.type === 'tool_result' && c.tool_use_id === block.id,
              )
            : undefined
        return {
          name: block.name,
          input: block.input,
          output:
            resultContent && 'content' in resultContent
              ? resultContent.content
              : null,
        }
      })

      // Fire off summary generation without blocking the next API call
      nextPendingToolUseSummary = generateToolUseSummary({
        tools: toolInfoForSummary,
        signal: toolUseContext.abortController.signal,
        isNonInteractiveSession: toolUseContext.options.isNonInteractiveSession,
        lastAssistantText,
      })
        .then((summary) => {
          if (summary) {
            return createToolUseSummaryMessage(summary, toolUseIds)
          }
          return null
        })
        .catch(() => null)
    }

    // We were aborted during tool calls
    if (toolUseContext.abortController.signal.aborted) {
      // chicago MCP: auto-unhide + lock release when aborted mid-tool-call.
      // This is the most likely Ctrl+C path for CU (e.g. slow screenshot).
      // Main thread only — see stopHooks.ts for the subagent rationale.
      if (feature('CHICAGO_MCP') && !toolUseContext.agentId) {
        try {
          const { cleanupComputerUseAfterTurn } =
            await import('./utils/computerUse/cleanup.js')
          await cleanupComputerUseAfterTurn(toolUseContext)
        } catch {
          // Failures are silent — this is dogfooding cleanup, not critical path
        }
      }
      if (!toolUseContext.agentId) {
        await executeInterruptHooks({
          abortReason: toolUseContext.abortController.signal.reason,
          duringToolUse: true,
          toolUseContext,
        })
      }
      // Skip the interruption message for submit-interrupts — the queued
      // user message that follows provides sufficient context.
      if (!['interrupt', 'turn-abort'].includes(toolUseContext.abortController.signal.reason)) {
        yield createUserInterruptionMessage({
          toolUse: true,
        })
      }
      // Check maxTurns before returning when aborted
      const nextTurnCountOnAbort = turnCount + 1
      if (maxTurns && nextTurnCountOnAbort > maxTurns) {
        yield createAttachmentMessage({
          type: 'max_turns_reached',
          maxTurns,
          turnCount: nextTurnCountOnAbort,
        })
      }
      return { reason: 'aborted_tools' }
    }

    // A PreToolUse hook deferred the call: the turn ends with the call open.
    if (toolWasDeferred) {
      return { reason: 'tool_deferred' }
    }

    if (postToolBatchStopReason !== undefined) {
      yield createAttachmentMessage({
        type: 'hook_stopped_continuation',
        message: postToolBatchStopReason,
        hookName: 'PostToolBatch',
        toolUseID: `hook-${deps.uuid()}`,
        hookEvent: 'PostToolBatch',
      })
      return { reason: 'hook_stopped' }
    }

    // If a hook indicated to prevent continuation, stop here
    if (shouldPreventContinuation) {
      return { reason: 'hook_stopped' }
    }

    // A teammate whose whole response was a plain message to the team lead
    // ("main" also reaches the lead's conversation) has
    // reported. End the turn here (stop hooks included) instead of asking the
    // model once more just to hear that it is done.
    if (
      isInProcessTeammate() &&
      toolUseBlocks.length > 0 &&
      toolUseBlocks.every(block => {
        const input = block.input as { to?: unknown; message?: unknown }
        // eslint-disable-next-line custom-rules/require-tool-match-name -- ToolUseBlock.name has no aliases
        return block.name === SEND_MESSAGE_TOOL_NAME && (input.to === TEAM_LEAD_NAME || input.to === MAIN_RECIPIENT) && typeof input.message === 'string'
      }) &&
      toolResults.every(
        result => result.type === 'user' && Array.isArray(result.message.content) &&
          !result.message.content.some(block => block.type === 'tool_result' && block.is_error),
      ) &&
      // A progress report while work is still going is not the end: the turn
      // ending would kill its background shells and strand its task.
      !Object.values(toolUseContext.getAppState().tasks).some(
        t => (isLocalShellTask(t) || isTerminalTask(t)) && t.agentId === toolUseContext.agentId && t.status === 'running',
      ) &&
      !(await listTasks(getTaskListId())).some(
        t => t.status === 'in_progress' && (t.owner === getTeammateContext()?.agentName || t.owner === getTeammateContext()?.agentId),
      )
    ) {
      const stopHookResult = yield* handleStopHooks(
        messagesForQuery,
        assistantMessages,
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
        stopHookActive,
        contextBlocks,
      )
      if (stopHookResult.preventContinuation) {
        return { reason: 'stop_hook_prevented' }
      }
      if (stopHookResult.blockingErrors.length === 0) {
        return { reason: 'completed' }
      }
      toolResults.push(...(stopHookResult.blockingErrors as UserMessage[]))
    }

    if (tracking?.compacted) {
      tracking.turnCounter++
      logEvent('tengu_post_autocompact_turn', {
        turnId:
          tracking.turnId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        turnCounter: tracking.turnCounter,

        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })
    }

    // Be careful to do this after tool calls are done, because the API
    // will error if we interleave tool_result messages with regular user messages.

    // Instrumentation: Track message count before attachments
    logEvent('tengu_query_before_attachments', {
      messagesForQueryCount: messagesForQuery.length,
      assistantMessagesCount: assistantMessages.length,
      toolResultsCount: toolResults.length,
      queryChainId: queryChainIdForAnalytics,
      queryDepth: queryTracking.depth,
    })

    // Get queued commands snapshot before processing attachments.
    // These will be sent as attachments so Claude can respond to them in the current turn.
    //
    // Drain pending notifications. LocalShellTask (when MONITOR_TOOL is on)
    // and agent completions are 'next' and drain without Sleep. Other task
    // types (workflow/framework) still default to 'later' — the Sleep flush
    // covers those. If all task types move to 'next', this branch could go.
    //
    // Slash commands are excluded from mid-turn drain — they must go through
    // processSlashCommand after the turn ends (via useQueueProcessor), not be
    // sent to the model as text. Bash-mode commands are already excluded by
    // INLINE_NOTIFICATION_MODES in getQueuedCommandAttachments.
    //
    // Agent scoping: the queue is a process-global singleton shared by the
    // coordinator and all in-process subagents. Each loop drains only what's
    // addressed to it — main thread drains agentId===undefined, subagents
    // drain their own agentId. User prompts (mode:'prompt') still go to main
    // only; subagents never see the prompt stream.
    // eslint-disable-next-line custom-rules/require-tool-match-name -- ToolUseBlock.name has no aliases
    const sleepRan = toolUseBlocks.some((b) => b.name === SLEEP_TOOL_NAME)
    const isMainThread =
      querySource.startsWith('repl_main_thread') || querySource === 'sdk'
    const currentAgentId = toolUseContext.agentId
    // Official 2.1.325 `Bu`: wait for the outcomes of the scripts this reply
    // dispatched, so they fold into this turn below.
    if (
      (isMainThread || currentAgentId !== undefined) &&
      shouldWaitAfterToolCalls({
        isMainThread,
        lastIteration: !!maxTurns && turnCount + 1 > maxTurns,
      })
    ) {
      await waitForReplScriptsAfterToolCalls(currentAgentId, toolUseContext.abortController.signal, {
        queued: () =>
          getCommandsByMaxPriority('next').filter(cmd =>
            isMainThread
              ? cmd.agentId === undefined
              : (cmd.mode === 'task-notification' || cmd.mode === 'poll-event') && cmd.agentId === currentAgentId,
          ),
        subscribe: subscribeToCommandQueue,
      })
    }
    const queuedForDrain = getCommandsByMaxPriority(
      sleepRan ? 'later' : 'next',
    )
    const queuedCommandsSnapshot = queuedForDrain.filter((cmd) => {
      // Poll events fold in on their own below.
      if (cmd.mode === 'poll-event') return false
      if (cmd.admitted && (
        cmd.admitted.shouldQuery === false || cmd.admitted.admission?.drop !== undefined
      )) return false
      if (!cmd.admitted && (isSlashCommand(cmd) || cmd.promptSubmitReceipt)) return false
      if (isMainThread) return cmd.agentId === undefined
      // Subagents only drain task-notifications addressed to them — never
      // user prompts, even if someone stamps an agentId on one.
      return cmd.mode === 'task-notification' && cmd.agentId === currentAgentId
    })

    // Ingress already ran prompt hooks for admitted commands. Preserve their
    // rewritten messages/context, including rewrites that start with a slash.
    for (const cmd of queuedCommandsSnapshot) {
      if (!cmd.admitted) continue
      for (const message of cmd.admitted.messages) {
        yield message
        if (message.type === 'user' || message.type === 'attachment') {
          toolResults.push(message)
        }
      }
    }
    for await (const attachment of getAttachmentMessages(
      null,
      updatedToolUseContext,
      null,
      queuedCommandsSnapshot.filter(cmd => !cmd.admitted),
      [...messagesForQuery, ...assistantMessages, ...toolResults],
      querySource,
    )) {
      yield attachment
      toolResults.push(attachment)
    }

    // Official 2.1.325 mid-turn fold: this agent's queued poll events, one chunk.
    const foldedPollEvents =
      isMainThread || currentAgentId !== undefined
        ? foldPollEvents(
            queuedForDrain,
            currentAgentId,
            toolUseContext.abortController.signal,
            consumedCommandUuids,
            updatedToolUseContext.messages,
          )
        : undefined
    if (foldedPollEvents) {
      yield foldedPollEvents
      toolResults.push(foldedPollEvents)
    }
    // The inner calls of the scripts it delivered are recorded with it (virtual rows, not sent to the API).
    if (foldedPollEvents) {
      const replSession = findReplSession(currentAgentId ?? MAIN_REPL_SESSION)
      for (const message of replSession ? takeReplLateMessages(replSession) : []) yield message
    }

    // Memory prefetch consume: only if settled and not already consumed on
    // an earlier iteration. If not settled yet, skip (zero-wait) and retry
    // next iteration — the prefetch gets as many chances as there are loop
    // iterations before the turn ends. readFileState (cumulative across
    // iterations) filters out memories the model already Read/Wrote/Edited
    // — including in earlier iterations, which the per-iteration
    // toolUseBlocks array would miss.
    if (
      pendingMemoryPrefetch &&
      pendingMemoryPrefetch.settledAt !== null &&
      pendingMemoryPrefetch.consumedOnIteration === -1
    ) {
      const memoryAttachments = filterDuplicateMemoryAttachments(
        await pendingMemoryPrefetch.promise,
        toolUseContext.readFileState,
      )
      for (const memAttachment of memoryAttachments) {
        const msg = createAttachmentMessage(memAttachment)
        yield msg
        toolResults.push(msg)
      }
      pendingMemoryPrefetch.consumedOnIteration = turnCount - 1
    }

    // Inject prefetched skill discovery. collectSkillDiscoveryPrefetch emits
    // hidden_by_main_turn — true when the prefetch resolved before this point
    // (should be >98% at AKI@250ms / Haiku@573ms vs turn durations of 2-30s).
    if (skillPrefetch && pendingSkillPrefetch) {
      const skillAttachments =
        await skillPrefetch.collectSkillDiscoveryPrefetch(pendingSkillPrefetch)
      for (const att of skillAttachments) {
        // @ts-ignore - recovered code
        const msg = createAttachmentMessage(att)
        yield msg
        toolResults.push(msg)
      }
    }

    // Remove only commands that were actually consumed as attachments.
    // Prompt and task-notification commands are converted to attachments above.
    const consumedCommands = queuedCommandsSnapshot.filter(
      (cmd) => cmd.mode === 'prompt' || cmd.mode === 'task-notification',
    )
    if (consumedCommands.length > 0) {
      for (const cmd of consumedCommands) {
        if (cmd.uuid) {
          consumedCommandUuids.push(cmd.uuid)
          notifyCommandLifecycle(cmd.uuid, 'started')
        }
        // print.ts sends this event when it takes the notification off the
        // queue; one folded into the turn here never reaches it.
        if (
          cmd.mode === 'task-notification' &&
          cmd.agentId === undefined &&
          !cmd.sdkTaskNotificationSent
        ) {
          const event = taskNotificationSdkEvent(cmd.value)
          if (event) enqueueSdkEvent(event)
        }
      }
      removeFromQueue(consumedCommands)
    }

    // Instrumentation: Track file change attachments after they're added
    const fileChangeAttachmentCount = count(
      toolResults,
      (tr) =>
        // @ts-ignore - recovered code
        tr.type === 'attachment' && tr.attachment.type === 'edited_text_file',
    )

    logEvent('tengu_query_after_attachments', {
      totalToolResultsCount: toolResults.length,
      fileChangeAttachmentCount,
      queryChainId: queryChainIdForAnalytics,
      queryDepth: queryTracking.depth,
    })

    // Refresh MCP and Mod registrations between turns, removing retired versions.
    const baseTools = updatedToolUseContext.options.refreshTools?.() ?? updatedToolUseContext.options.tools
    const refreshedTools = updatedToolUseContext.mods?.tools?.projection(baseTools) ?? baseTools
    if (refreshedTools !== updatedToolUseContext.options.tools) {
      updatedToolUseContext = {
        ...updatedToolUseContext,
        options: {
          ...updatedToolUseContext.options,
          tools: refreshedTools,
        },
      }
    }

    const toolUseContextWithQueryTracking = {
      ...updatedToolUseContext,
      queryTracking,
    }

    // Each time we have tool results and are about to recurse, that's a turn
    const nextTurnCount = turnCount + 1

    // Periodic task summary for `claude ps` — fires mid-turn so a
    // long-running agent still refreshes what it's working on. Gated
    // only on !agentId so every top-level conversation (REPL, SDK, HFI,
    // remote) generates summaries; subagents/forks don't.
    if (feature('BG_SESSIONS')) {
      if (
        !toolUseContext.agentId &&
        taskSummaryModule!.shouldGenerateTaskSummary()
      ) {
        taskSummaryModule!.maybeGenerateTaskSummary({
          systemPrompt,
          userContext,
          resolvedPromptContextBlocks: contextBlocks,
          systemContext,
          toolUseContext,
          forkContextMessages: [
            ...messagesForQuery,
            ...assistantMessages,
            ...toolResults,
          ],
        })
      }
    }

    // Check if we've reached the max turns limit
    if (maxTurns && nextTurnCount > maxTurns) {
      yield createAttachmentMessage({
        type: 'max_turns_reached',
        maxTurns,
        turnCount: nextTurnCount,
      })
      return { reason: 'max_turns', turnCount: nextTurnCount }
    }

    queryCheckpoint('query_recursive_call')
    const next: State = {
      messages: [...messagesForQuery, ...assistantMessages, ...toolResults],
      toolUseContext: toolUseContextWithQueryTracking,
      autoCompactTracking: tracking,
      turnCount: nextTurnCount,
      maxOutputTokensRecoveryCount: 0,
      hasAttemptedReactiveCompact: false,
      pendingToolUseSummary: nextPendingToolUseSummary,
      maxOutputTokensOverride: undefined,
      stopHookActive,
      stopHookBlockingCount: 0,
      transition: { reason: 'next_turn' },
    }
    state = next
  } // while (true)
}
