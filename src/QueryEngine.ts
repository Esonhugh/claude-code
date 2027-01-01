import { NO_CONTENT_MESSAGE } from './constants/messages.js'
import { createModCommandQueue } from './services/mods/commandRunQueue.js'
import { createModMcpConnections } from './services/mods/mcpConnect.js'
import { copyModCallerChain, type ModCallerChain } from './services/mods/callerChain.js'
import { feature } from 'bun:bundle'
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { randomUUID, type UUID } from 'crypto'
import { logForDebugging } from './utils/debug.js'
import last from 'lodash-es/last.js'
import {
  getOriginalCwd,
  getSessionId,
  isSessionPersistenceDisabled,
} from 'src/bootstrap/state.js'
import type {
  PermissionMode,
  SDKCompactBoundaryMessage,
  SDKMessage,
  SDKPermissionDenial,
  SDKUserMessageReplay,
  TerminalReason,
} from 'src/entrypoints/agentSdkTypes.js'
import { accumulateUsage, updateUsage } from 'src/services/api/claude.js'
import type { BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { NonNullableUsage } from 'src/services/api/logging.js'
import { EMPTY_USAGE } from 'src/services/api/logging.js'
import stripAnsi from 'strip-ansi'
import type { Command } from './commands.js'
import { getProactiveSection } from './constants/prompts.js'
import { getSlashCommandToolSkills } from './commands.js'
import {
  COMMAND_NAME_TAG,
  LOCAL_COMMAND_STDERR_TAG,
  LOCAL_COMMAND_STDOUT_TAG,
} from './constants/xml.js'
import {
  getUserContext,
  getUserContextInstructionFiles,
  withUserContextInstructionFiles,
} from './context.js'
import {
  getModelUsage,
  getTotalAPIDuration,
  getTotalCost,
} from './cost-tracker.js'
import type { CanUseToolFn } from './hooks/useCanUseTool.js'
import { loadMemoryPrompt } from './memdir/memdir.js'
import { hasAutoMemPathOverride } from './memdir/paths.js'
import { query } from './query.js'
import { categorizeRetryableAPIError, getSafetyStops } from './services/api/errors.js'
import {
  callMCPToolForMod,
  findMCPConnectionForMod,
} from './services/mcp/client.js'
import type { MCPServerConnection } from './services/mcp/types.js'
import type { AppState } from './state/AppState.js'
import {
  findToolByName,
  type Tools,
  type ToolUseContext,
  toolMatchesName,
} from './Tool.js'
import type { DeferredToolMarker } from './utils/attachments.js'
import type { ModsSession } from './services/mods/session.js'
import { UNSUBMITTED_PROMPT_DROP, type PromptSubmitMetadata } from './services/mods/promptAdapter.js'
import { projectModSessionMessages } from './services/mods/sessionMessages.js'
import { readModBoundAgentMessages } from './services/mods/sessionTranscript.js'
import { countModSessionTurns } from './services/mods/sessionTurns.js'
import { captureModSessionUsage } from './services/mods/sessionUsage.js'
import { getConfigRows } from './components/Settings/configRows.js'
import { getPrintConfigRows } from './cli/configControl.js'
import { createToolCatalogForContext } from './services/mods/toolCatalog.js'
import { createModToolHost } from './services/mods/toolHost.js'
import { sessionAppendEngineMessage } from './services/mods/sessionAppend.js'
import { AGENT_TOOL_NAME } from './tools/AgentTool/constants.js'
import type { AgentDefinition } from './tools/AgentTool/loadAgentsDir.js'
import { subagentStats } from './tools/AgentTool/subagentStats.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from './tools/SyntheticOutputTool/SyntheticOutputTool.js'
import type { AssistantMessage, AttachmentMessage, Message, MessageOrigin, UserMessage } from './types/message.js'
import { formatTeammateMessages } from './utils/teammateMailbox.js'
import type { OrphanedPermission, QueuedCommand } from './types/textInputTypes.js'
import { createAbortController } from './utils/abortController.js'
import { applyCompletedMessageDisplayHooks } from './utils/hooks/messageDisplay.js'
import { getModHttpServices } from './services/mods/hostOperations.js'
import type { AttributionState } from './utils/commitAttribution.js'
import { getGlobalConfig } from './utils/config.js'
import { getCwd } from './utils/cwd.js'
import { isBareMode, isEnvTruthy } from './utils/envUtils.js'
import { getFastModeDisabledReason, getFastModeState } from './utils/fastMode.js'
import { nextThinkingEstimate } from './utils/thinkingTokenEstimate.js'
import {
  type FileHistoryState,
  fileHistoryEnabled,
  fileHistoryMakeSnapshot,
} from './utils/fileHistory.js'
import {
  cloneFileStateCache,
  type FileStateCache,
} from './utils/fileStateCache.js'
import { headlessProfilerCheckpoint } from './utils/headlessProfiler.js'
import { registerStructuredOutputEnforcement } from './utils/hooks/hookHelpers.js'
import { getInMemoryErrors } from './utils/log.js'
import { dequeue, enqueueTracked, remove } from './utils/messageQueueManager.js'
import { countToolCalls, SYNTHETIC_MESSAGES, SYNTHETIC_MODEL } from './utils/messages.js'
import {
  getMainLoopModel,
  parseUserSpecifiedModel,
} from './utils/model/model.js'
import { loadAllPluginsCacheOnly } from './utils/plugins/pluginLoader.js'
import {
  type ProcessUserInputBaseResult,
  type ProcessUserInputContext,
  processUserInput,
} from './utils/processUserInput/processUserInput.js'
import { fetchSystemPromptParts } from './utils/queryContext.js'
import { setCwd } from './utils/Shell.js'
import {
  flushSessionStorage,
  recordTranscript,
} from './utils/sessionStorage.js'
import { concatSystemPrompts } from './utils/systemPromptType.js'
import { resolveThemeSetting } from './utils/systemTheme.js'
import {
  shouldEnableThinkingByDefault,
  type ThinkingConfig,
} from './utils/thinking.js'

// Lazy: MessageSelector.tsx pulls React/ink; only needed for message filtering at query time
/* eslint-disable @typescript-eslint/no-require-imports */
const messageSelector =
  (): typeof import('src/components/MessageSelector.js') =>
    require('src/components/MessageSelector.js')

import {
  hookSystemMessagesToSDK,
  localCommandOutputToSDKAssistantMessage,
  toSDKCompactMetadata,
  toSDKSystemNotice,
} from './utils/messages/mappers.js'
import {
  buildSystemInitMessage,
  SDK_INIT_CAPABILITIES,
  sdkCompatToolName,
} from './utils/messages/systemInit.js'
import {
  getScratchpadDir,
  isScratchpadEnabled,
} from './utils/permissions/filesystem.js'
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  handleDeferredToolResume,
  handleOrphanedPermission,
  isResultSuccessful,
  normalizeMessage,
} from './utils/queryHelpers.js'

// Dead code elimination: conditional import for coordinator mode
/* eslint-disable @typescript-eslint/no-require-imports */
const coordinatorModeModule = feature('COORDINATOR_MODE')
  ? (require('./coordinator/coordinatorMode.js') as typeof import('./coordinator/coordinatorMode.js'))
  : null
const getCoordinatorUserContext: (
  mcpClients: ReadonlyArray<{ name: string }>,
  scratchpadDir?: string,
) => { [k: string]: string } =
  coordinatorModeModule?.getCoordinatorUserContext ?? (() => ({}))
/* eslint-enable @typescript-eslint/no-require-imports */

// Dead code elimination: conditional import for snip compaction
/* eslint-disable @typescript-eslint/no-require-imports */
const snipModule = feature('HISTORY_SNIP')
  ? (require('./services/compact/snipCompact.js') as typeof import('./services/compact/snipCompact.js'))
  : null
const snipProjection = feature('HISTORY_SNIP')
  ? (require('./services/compact/snipProjection.js') as typeof import('./services/compact/snipProjection.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

/** Replays of the channel messages a turn reads; the model sees them as meta prompts. */
export function channelReplays(messages: readonly Message[]): SDKUserMessageReplay[] {
  return messages.flatMap(msg =>
    msg.type === 'user' && msg.isMeta && msg.origin?.kind === 'channel'
      ? [
          {
            type: 'user',
            message: msg.message,
            session_id: getSessionId(),
            parent_tool_use_id: null,
            uuid: msg.uuid,
            timestamp: msg.timestamp,
            isReplay: true,
          } as SDKUserMessageReplay,
        ]
      : [],
  )
}

/**
 * Replay of the teammate messages a turn read between tool calls, shaped like
 * the prompt that delivers them between turns.
 */
export function teammateMailboxReplays(message: AttachmentMessage): SDKUserMessageReplay[] {
  if (message.attachment.type !== 'teammate_mailbox') return []
  return [
    {
      type: 'user',
      message: { role: 'user', content: formatTeammateMessages(message.attachment.messages) },
      session_id: getSessionId(),
      parent_tool_use_id: null,
      uuid: message.uuid,
      timestamp: message.timestamp,
      isReplay: true,
    } as SDKUserMessageReplay,
  ]
}

/**
 * Like 2.1.311, permission_denials also lists calls a hook refused; those
 * never reach canUseTool, so they are read from the refused tool result.
 */
export function toolDenialsIn(
  message: UserMessage,
  messages: readonly Message[],
  recorded: ReadonlySet<string>,
): SDKPermissionDenial[] {
  const kind = message.toolDenialKind
  // user-rejected denials are recorded by the canUseTool wrapper; one that
  // reaches here is an interrupted call (the streaming executor's reject).
  if (
    !kind ||
    kind === 'interrupted' ||
    kind === 'cancelled' ||
    kind === 'user-rejected'
  )
    return []
  const content = message.message.content
  if (!Array.isArray(content)) return []
  const denials: SDKPermissionDenial[] = []
  for (const block of content) {
    if (block.type !== 'tool_result' || recorded.has(block.tool_use_id)) continue
    for (const prior of messages) {
      if (prior.type !== 'assistant') continue
      const use = prior.message.content.find(
        c => c.type === 'tool_use' && c.id === block.tool_use_id,
      )
      if (use?.type === 'tool_use') {
        denials.push({
          tool_name: sdkCompatToolName(use.name),
          tool_use_id: use.id,
          tool_input: use.input as Record<string, unknown>,
        })
        break
      }
    }
  }
  return denials
}

type UsageTally = {
  total: NonNullableUsage
  /** The request that is streaming: its usage, and whether it is not in `total` yet. */
  current: NonNullableUsage
  messageId: string | null
  open: boolean
}

/**
 * result.usage after `message`. A streamed request counts at message_stop, or
 * once a retry notice or a later request shows its stream was cut (official
 * counts a cut request that was retried, not the one a turn is interrupted in
 * or gives up on). A
 * reply that did not stream (the non-streaming fallback) has no stream events
 * and counts by its own usage.
 */
export function usageAfterMessage(
  tally: UsageTally,
  message: { type: string; message?: unknown; event?: unknown },
): UsageTally {
  const total = tally.open
    ? accumulateUsage(tally.total, tally.current)
    : tally.total
  if (message.type === 'assistant') {
    const reply = (message as AssistantMessage).message
    if (reply.model === SYNTHETIC_MODEL || reply.id === tally.messageId) return tally
    return {
      ...tally,
      messageId: reply.id,
      open: false,
      // @ts-ignore - recovered code
      total: accumulateUsage(total, updateUsage(EMPTY_USAGE, reply.usage)),
    }
  }
  // The notice that a request is sent again: the one it replaces was cut.
  if (
    message.type === 'system' &&
    (message as { subtype?: string }).subtype === 'api_error'
  ) {
    return tally.open ? { ...tally, total, open: false } : tally
  }
  if (message.type !== 'stream_event') return tally
  const event = message.event as BetaRawMessageStreamEvent
  if (event.type === 'message_start') {
    return {
      total,
      current: updateUsage(EMPTY_USAGE, event.message.usage),
      messageId: event.message.id,
      open: true,
    }
  }
  if (event.type === 'message_delta') {
    return { ...tally, current: updateUsage(tally.current, event.usage) }
  }
  if (event.type === 'message_stop') return { ...tally, total, open: false }
  return tally
}

/**
 * Official 2.1.329: when the turn's first message_start and first content
 * frame (content_block_start or content_block_delta) arrived, and when the
 * request that first message_start belongs to was dispatched.
 */
export type StreamTimings = {
  firstStreamAt?: number
  requestSentAt?: number
  firstContentFrameAt?: number
}

export function streamTimingsAfterEvent(
  timings: StreamTimings,
  message: { event?: unknown; requestSentAtMs?: number },
  now: number,
): StreamTimings {
  const { type } = message.event as BetaRawMessageStreamEvent
  if (type === 'message_start') {
    return {
      ...timings,
      firstStreamAt: timings.firstStreamAt ?? now,
      requestSentAt: timings.requestSentAt ?? message.requestSentAtMs,
    }
  }
  if (
    timings.firstContentFrameAt === undefined &&
    (type === 'content_block_start' || type === 'content_block_delta')
  ) {
    return { ...timings, firstContentFrameAt: now }
  }
  return timings
}

// Official 2.1.329 reports these only on a successful result that is not an
// API error and did not stop for a deferred tool.
export function resultStreamTimings(
  timings: StreamTimings,
  startTime: number,
  reported: boolean,
): { ttft_stream_ms?: number; time_to_request_ms?: number; first_content_frame_ms?: number } {
  if (!reported) return {}
  const since = (at: number | undefined) =>
    at === undefined ? undefined : Math.max(0, at - startTime)
  const ttft = since(timings.firstStreamAt)
  const toRequest = since(timings.requestSentAt)
  const firstFrame = since(timings.firstContentFrameAt)
  return {
    ...(ttft !== undefined && { ttft_stream_ms: ttft }),
    ...(toRequest !== undefined && { time_to_request_ms: toRequest }),
    ...(firstFrame !== undefined && { first_content_frame_ms: firstFrame }),
  }
}

// Official 2.1.329 leaves ttft_ms off a result that ends on an API error.
export function resultTtft(
  firstAssistantAt: number | undefined,
  startTime: number,
  isApiError: boolean,
): { ttft_ms?: number } {
  if (isApiError || firstAssistantAt === undefined) return {}
  return { ttft_ms: Math.max(0, firstAssistantAt - startTime) }
}

/**
 * The message the turn's result is read from. Stop hooks append progress,
 * attachments and meta feedback after the assistant reply; a turn that ends
 * on the consecutive Stop-hook block cap ends on that meta feedback, which
 * would make the result text blank. Assistant replies and real user
 * messages (tool results) are the terminal states isResultSuccessful knows.
 */
export function resultMessageOf(messages: readonly Message[]): Message | undefined {
  return messages.findLast(
    m => m.type === 'assistant' || (m.type === 'user' && !m.isMeta),
  )
}

/**
 * The text of the reply the result is read from. A response can end with
 * thinking/redacted_thinking or reasoning items after its text (either inside
 * the same message or as trailing messages sharing the same message id), and
 * may span multiple text blocks around interleaved thinking or server tools.
 */
export function resultTextOf(messages: readonly Message[], result: AssistantMessage): string {
  let replyMessages: AssistantMessage[]
  if (result.message.id) {
    replyMessages = messages.filter(
      (m): m is AssistantMessage =>
        m.type === 'assistant' && m.message.id === result.message.id,
    )
  } else {
    replyMessages = []
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!
      if (m.type !== 'assistant' || m.message.id) break
      replyMessages.unshift(m)
    }
  }
  const blocks = (replyMessages.length > 0 ? replyMessages : [result])
    .flatMap(m => m.message.content)
    .filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking')
  const lastToolUseIdx = blocks.findLastIndex(b => b.type === 'tool_use')
  const tailBlocks = lastToolUseIdx >= 0 ? blocks.slice(lastToolUseIdx + 1) : blocks
  const texts: string[] = []
  for (const b of tailBlocks) {
    if (
      b.type === 'text' &&
      typeof b.text === 'string' &&
      b.text.length > 0 &&
      !SYNTHETIC_MESSAGES.has(b.text)
    ) {
      texts.push(b.text)
    }
  }
  if (texts.length === 0) return ''
  let out = texts[0]!
  for (let i = 1; i < texts.length; i++) {
    const next = texts[i]!
    out += out.endsWith('\n') || next.startsWith('\n') ? next : `\n${next}`
  }
  return out
}

export type QueryEngineConfig = {
  modsSession?: ModsSession
  cwd: string
  tools: Tools
  /** Current tool pool between turns (MCP tools/list_changed, late connects). */
  refreshTools?: () => Tools
  commands: Command[]
  mcpClients: MCPServerConnection[]
  agents: AgentDefinition[]
  /** Agent types the main thread may spawn (`--agent` with `Agent(type, ...)`). */
  allowedAgentTypes?: string[]
  canUseTool: CanUseToolFn
  getAppState: () => AppState
  setAppState: (f: (prev: AppState) => AppState) => void
  initialMessages?: Message[]
  readFileCache: FileStateCache
  customSystemPrompt?: string
  appendSystemPrompt?: string
  userSpecifiedModel?: string
  fallbackModel?: string
  thinkingConfig?: ThinkingConfig
  maxTurns?: number
  maxBudgetUsd?: number
  taskBudget?: { total: number }
  jsonSchema?: Record<string, unknown>
  verbose?: boolean
  replayUserMessages?: boolean
  /** Handler for URL elicitations triggered by MCP tool -32042 errors. */
  handleElicitation?: ToolUseContext['handleElicitation']
  includePartialMessages?: boolean
  setSDKStatus?: ToolUseContext['setSDKStatus']
  abortController?: AbortController
  orphanedPermission?: OrphanedPermission
  /** The call a PreToolUse hook deferred, to run before this turn's prompt. */
  deferredToolUse?: DeferredToolMarker
  /**
   * Snip-boundary handler: receives each yielded system message plus the
   * current mutableMessages store. Returns undefined if the message is not a
   * snip boundary; otherwise returns the replayed snip result. Injected by
   * ask() when HISTORY_SNIP is enabled so feature-gated strings stay inside
   * the gated module (keeps QueryEngine free of excluded strings and testable
   * despite feature() returning false under bun test). SDK-only: the REPL
   * keeps full history for UI scrollback and projects on demand via
   * projectSnippedView; QueryEngine truncates here to bound memory in long
   * headless sessions (no UI to preserve).
   */
  snipReplay?: (
    yieldedSystemMsg: Message,
    store: Message[],
  ) => { messages: Message[]; executed: boolean } | undefined
}

/**
 * QueryEngine owns the query lifecycle and session state for a conversation.
 * It extracts the core logic from ask() into a standalone class that can be
 * used by both the headless/SDK path and (in a future phase) the REPL.
 *
 * One QueryEngine per conversation. Each submitMessage() call starts a new
 * turn within the same conversation. State (messages, file cache, usage, etc.)
 * persists across turns.
 */
export class QueryEngine {
  private config: QueryEngineConfig
  private mutableMessages: Message[]
  private abortController: AbortController
  private permissionDenials: SDKPermissionDenial[]
  private totalUsage: NonNullableUsage
  private hasHandledOrphanedPermission = false
  private hasHandledDeferredToolResume = false
  private readFileState: FileStateCache
  // Turn-scoped skill discovery tracking (feeds was_discovered on
  // tengu_skill_tool_invocation). Must persist across the two
  // processUserInputContext rebuilds inside submitMessage, but is cleared
  // at the start of each submitMessage to avoid unbounded growth across
  // many turns in SDK mode.
  private discoveredSkillNames = new Set<string>()
  private loadedNestedMemoryPaths = new Set<string>()
  private readonly promptSubmitOwner = Symbol('QueryEngine prompt submit owner')
  // Mods input this engine queues is drained only while submitMessage runs.
  private submitting = 0

  constructor(config: QueryEngineConfig) {
    this.config = config
    this.mutableMessages = config.initialMessages ?? []
    this.abortController = config.abortController ?? createAbortController()
    this.permissionDenials = []
    this.readFileState = config.readFileCache
    this.totalUsage = EMPTY_USAGE
  }

  async *submitMessage(
    prompt: string | ContentBlockParam[],
    options?: {
      uuid?: string
      isMeta?: boolean
      origin?: MessageOrigin
      promptSubmitMetadata?: PromptSubmitMetadata
      promptSubmitCallerChain?: ModCallerChain
      onPromptAdmission?: (result: ProcessUserInputBaseResult) => void
      skipSlashCommands?: boolean
      skipAttachments?: boolean
    },
  ): AsyncGenerator<SDKMessage, void, unknown> {
    this.submitting++
    try {
      yield* this.submitQueued(prompt, options)
    } finally {
      this.submitting--
    }
  }

  private async *submitQueued(
    prompt: string | ContentBlockParam[],
    options?: Parameters<QueryEngine['submitMessage']>[1],
  ): AsyncGenerator<SDKMessage, void, unknown> {
    yield* this.submitTurn(prompt, options)

    let command: QueuedCommand | undefined
    while (
      (command = dequeue(
        queued => queued.promptSubmitOwner === this.promptSubmitOwner,
      ))
    ) {
      const queued = command
      if (queued.mode !== 'prompt') {
        const error = new Error('only prompt commands are supported by QueryEngine')
        queued.promptSubmitReceipt?.cancel(error); queued.commandRunReceipt?.cancel(error)
        throw error
      }

      let admitted = false
      try {
        yield* this.submitTurn(queued.value, {
          uuid: queued.uuid,
          isMeta: queued.isMeta,
          origin: queued.origin,
          promptSubmitMetadata: queued.promptSubmitMetadata,
          promptSubmitCallerChain: queued.promptSubmitCallerChain,
          onPromptAdmission: result => {
            if (result.admission) {
              admitted = true
              queued.promptSubmitReceipt?.admit(result.admission)
            }
            queued.commandRunReceipt?.admit(result)
          },
          skipSlashCommands: queued.skipSlashCommands,
          skipAttachments: queued.skipAttachments,
        })
      } catch (error) {
        queued.commandRunReceipt?.cancel(error)
        throw error
      } finally {
        if (!admitted) queued.promptSubmitReceipt?.admit({drop:UNSUBMITTED_PROMPT_DROP})
      }
    }
  }

  /** Queued Mods input runs in this engine's drain, or through its host's wake once the engine is idle. */
  private wakeModsHost(): void | Promise<void> {
    if (this.submitting) return
    const wake = this.config.modsSession?.hostService('wake')
    if (!wake) throw new Error('QueryEngine is idle and its host runs no queued Mods input; queue it from a hook that runs during submitMessage')
    return wake()
  }

  private async *submitTurn(
    prompt: string | ContentBlockParam[],
    options?: {
      uuid?: string
      isMeta?: boolean
      origin?: MessageOrigin
      promptSubmitMetadata?: PromptSubmitMetadata
      promptSubmitCallerChain?: ModCallerChain
      onPromptAdmission?: (result: ProcessUserInputBaseResult) => void
      skipSlashCommands?: boolean
      skipAttachments?: boolean
    },
  ): AsyncGenerator<SDKMessage, void, unknown> {
    const displayTurnId = randomUUID()
    const {
      cwd,
      commands,
      tools,
      mcpClients,
      verbose = false,
      thinkingConfig,
      maxTurns,
      maxBudgetUsd,
      taskBudget,
      canUseTool,
      customSystemPrompt,
      appendSystemPrompt,
      userSpecifiedModel,
      fallbackModel,
      jsonSchema,
      getAppState,
      setAppState,
      replayUserMessages = false,
      includePartialMessages = false,
      agents = [],
      allowedAgentTypes,
      setSDKStatus,
      orphanedPermission,
      deferredToolUse,
    } = this.config

    this.discoveredSkillNames.clear()
    setCwd(cwd)
    const persistSession = !isSessionPersistenceDisabled()
    const startTime = Date.now()

    // Wrap canUseTool to track permission denials
    const wrappedCanUseTool: CanUseToolFn = async (
      tool,
      input,
      toolUseContext,
      assistantMessage,
      toolUseID,
      forceDecision,
    ) => {
      const result = await canUseTool(
        tool,
        input,
        toolUseContext,
        assistantMessage,
        toolUseID,
        forceDecision,
      )

      // Track denials for SDK reporting
      const deniedCall = result.behavior === 'ask' ? undefined : result.deniedCall
      if (result.behavior !== 'allow' || deniedCall) {
        this.permissionDenials.push({
          tool_name: sdkCompatToolName(deniedCall?.toolName ?? tool.name),
          tool_use_id: toolUseID,
          tool_input: deniedCall?.input ?? input,
        })
      }

      return result
    }

    const initialAppState = getAppState()
    const initialMainLoopModel = userSpecifiedModel
      ? parseUserSpecifiedModel(userSpecifiedModel)
      : getMainLoopModel()

    const initialThinkingConfig: ThinkingConfig = thinkingConfig
      ? thinkingConfig
      : shouldEnableThinkingByDefault() !== false
        ? { type: 'adaptive' }
        : { type: 'disabled' }

    headlessProfilerCheckpoint('before_getSystemPrompt')
    // Narrow once so TS tracks the type through the conditionals below.
    const customPrompt =
      typeof customSystemPrompt === 'string' ? customSystemPrompt : undefined
    const {
      defaultSystemPrompt,
      userContext: baseUserContext,
      systemContext,
    } = await fetchSystemPromptParts({
      tools,
      mainLoopModel: initialMainLoopModel,
      additionalWorkingDirectories: Array.from(
        // @ts-ignore - recovered code
        initialAppState.toolPermissionContext.additionalWorkingDirectories.keys(),
      ),
      mcpClients,
      customSystemPrompt: customPrompt,
    })
    headlessProfilerCheckpoint('after_getSystemPrompt')
    const buildUserContext = (base: Record<string, string>) =>
      withUserContextInstructionFiles(
        {
          ...base,
          ...getCoordinatorUserContext(
            mcpClients,
            isScratchpadEnabled() ? getScratchpadDir() : undefined,
          ),
        },
        getUserContextInstructionFiles(base),
      )
    const userContext = buildUserContext(baseUserContext)

    // When an SDK caller provides a custom system prompt AND has set
    // CLAUDE_COWORK_MEMORY_PATH_OVERRIDE, inject the memory-mechanics prompt.
    // The env var is an explicit opt-in signal — the caller has wired up
    // a memory directory and needs Claude to know how to use it (which
    // Write/Edit tools to call, MEMORY.md filename, loading semantics).
    // The caller can layer their own policy text via appendSystemPrompt.
    const memoryMechanicsPrompt =
      customPrompt !== undefined && hasAutoMemPathOverride()
        ? await loadMemoryPrompt()
        : null

    const proactiveInstructions =
      customPrompt !== undefined && !coordinatorModeModule?.isCoordinatorMode()
        ? getProactiveSection()
        : null
    const systemPrompt = concatSystemPrompts(
      customPrompt !== undefined ? [customPrompt] : defaultSystemPrompt,
      proactiveInstructions ? [proactiveInstructions] : [],
      memoryMechanicsPrompt ? [memoryMechanicsPrompt] : [],
      appendSystemPrompt ? [appendSystemPrompt] : [],
    )

    // Register function hook for structured output enforcement
    const hasStructuredOutputTool = tools.some(t =>
      toolMatchesName(t, SYNTHETIC_OUTPUT_TOOL_NAME),
    )
    if (jsonSchema && hasStructuredOutputTool) {
      registerStructuredOutputEnforcement(setAppState, getSessionId())
    }

    let processUserInputContext: ProcessUserInputContext = {
      messages: this.mutableMessages,
      // Slash commands that mutate the message array (e.g. /force-snip)
      // call setMessages(fn).  In interactive mode this writes back to
      // AppState; in print mode we write back to mutableMessages so the
      // rest of the query loop (push at :389, snapshot at :392) sees
      // the result.  The second processUserInputContext below (after
      // slash-command processing) keeps the no-op — nothing else calls
      // setMessages past that point.
      setMessages: fn => {
        const next = fn(this.mutableMessages)
        if (next !== this.mutableMessages) {
          this.mutableMessages.splice(0, this.mutableMessages.length, ...next)
        }
      },
      onChangeAPIKey: () => {},
      handleElicitation: this.config.handleElicitation,
      canUseTool: wrappedCanUseTool,
      mods: this.config.modsSession?.runtime,
      options: {
        commands: this.config.modsSession?.commands.projection(commands) ?? commands,
        debug: false, // we use stdout, so don't want to clobber it
        tools: this.config.modsSession?.tools?.projection(tools) ?? tools,
        verbose,
        mainLoopModel: initialMainLoopModel,
        thinkingConfig: initialThinkingConfig,
        mcpClients,
        mcpResources: {},
        ideInstallationStatus: null,
        isNonInteractiveSession: true,
        customSystemPrompt,
        appendSystemPrompt,
        agentDefinitions: { ...(this.config.modsSession?.runtime?.agents.projection({ activeAgents: agents, allAgents: agents }) ?? { activeAgents: agents, allAgents: agents }), allowedAgentTypes },
        theme: resolveThemeSetting(getGlobalConfig().theme),
        maxBudgetUsd,
      },
      getAppState,
      setAppState,
      abortController: this.abortController,
      readFileState: this.readFileState,
      nestedMemoryAttachmentTriggers: new Set<string>(),
      loadedNestedMemoryPaths: this.loadedNestedMemoryPaths,
      dynamicSkillDirTriggers: new Set<string>(),
      discoveredSkillNames: this.discoveredSkillNames,
      setInProgressToolUseIDs: () => {},
      setResponseLength: () => {},
      updateFileHistoryState: (
        updater: (prev: FileHistoryState) => FileHistoryState,
      ) => {
        setAppState(prev => {
          const updated = updater(prev.fileHistory)
          if (updated === prev.fileHistory) return prev
          return { ...prev, fileHistory: updated }
        })
      },
      updateAttributionState: (
        updater: (prev: AttributionState) => AttributionState,
      ) => {
        setAppState(prev => {
          const updated = updater(prev.attribution)
          if (updated === prev.attribution) return prev
          return { ...prev, attribution: updated }
        })
      },
      setSDKStatus,
    }

    const getModToolContext = (): ToolUseContext => ({
      ...processUserInputContext,
      messages: this.mutableMessages,
      mods: this.config.modsSession?.runtime,
      options: {
        ...processUserInputContext.options,
        tools: this.config.modsSession?.tools?.projection(this.config.tools) ?? this.config.tools,
      },
    })
    const modMcpConnections = this.config.modsSession?.hostService('mcpConnect')
      ? undefined
      : createModMcpConnections({ getState: getAppState, setState: setAppState })
    if (this.config.modsSession) await this.config.modsSession.bind({
      cwd, surface: null, isInteractive: false, sessionId: getSessionId(),
    }, setAppState, {
      messages: () => projectModSessionMessages(this.mutableMessages),
      rawMessages: () => this.mutableMessages,
      appendMessage: row => {
        this.mutableMessages.push(sessionAppendEngineMessage(row))
        void recordTranscript(this.mutableMessages)
      },
      agentMessages: readModBoundAgentMessages,
      captureUsage: () => captureModSessionUsage(getModToolContext()),
      cwd: getCwd,
      root: getOriginalCwd,
      model: () => getModToolContext().options.mainLoopModel,
      turns: () => countModSessionTurns(this.mutableMessages),
      ...getModHttpServices(),
      // print binds first with its output sink and MCP ownership; keep them when present.
      uiLog: this.config.modsSession.hostService('uiLog') ?? ((plugin, text, to) => {
        logForDebugging(`[${plugin}] $.ui.log${to === 'debug' ? ' (to debug)' : ''}: ${text}`)
      }),
      mcpConnect: modMcpConnections?.connect ?? this.config.modsSession.hostService('mcpConnect'),
      mcpRelease: modMcpConnections?.release ?? this.config.modsSession.hostService('mcpRelease'),
      configRows: () => {
        const configContext = {
          getAppState: this.config.getAppState,
          setAppState,
          options: { mcpClients: this.config.mcpClients },
        }
        return getPrintConfigRows(configContext, getConfigRows(configContext))
      },
      commands: () => this.config.commands,
      tasks: () => getAppState().tasks,
      agentNames: () => getAppState().agentNameRegistry,
      tools: () => getModToolContext().options.tools,
      toolCatalog: () => createToolCatalogForContext(getModToolContext()),
      toolHost: () => createModToolHost(getModToolContext(), wrappedCanUseTool),
      mcpCall: (server, tool, args, signal) =>
        callMCPToolForMod(
          findMCPConnectionForMod(this.config.mcpClients, server),
          tool,
          args,
          signal,
        ),
      commandRun: createModCommandQueue({owner:this.promptSubmitOwner,wake:()=>this.wakeModsHost()}),
    submitPrompt: ({ text, attachments, origin, callerChain, signal }) => new Promise((resolve, reject) => {
        const uuid = randomUUID()
        let settled = false
        const finish = (settle: () => void) => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', cancel)
          settle()
        }
        const cancel = () => {
          finish(() => {
            logForDebugging(`[ModsPrompt] settle uuid=${uuid} status=aborted`)
            reject(signal.reason)
          })
          remove([queued])
        }
        const queued = enqueueTracked({
          value: text,
          mode: 'prompt',
          priority: 'later',
          uuid,
          origin,
          promptSubmitOwner: this.promptSubmitOwner,
          promptSubmitCallerChain: copyModCallerChain(callerChain),
          promptSubmitMetadata: {
            origin,
            wait: false,
            ...(attachments === undefined ? {} : { attachments }),
          },
          promptSubmitReceipt: {
            admit: result => finish(() => {
              logForDebugging(`[ModsPrompt] settle uuid=${uuid} status=${result.drop === undefined ? 'admitted' : 'dropped'}`)
              resolve(result)
            }),
            cancel: reason => finish(() => reject(reason)),
          },
        })
        logForDebugging(`[ModsPrompt] enqueue uuid=${uuid} surface=engine asUser=${origin.asUser === true} priority=later callerChain=${JSON.stringify(queued.promptSubmitCallerChain)}`)
        signal.addEventListener('abort', cancel, { once: true })
        const refuse = (reason: unknown) => {
          finish(() => reject(reason))
          remove([queued])
        }
        if (signal.aborted) cancel()
        else
          try {
            void Promise.resolve(this.wakeModsHost()).catch(refuse)
          } catch (error) {
            refuse(error)
          }
      }),
      presentation: () => ({columns:80, isFullscreen:false}),
    })
    if (this.config.modsSession) {
      processUserInputContext = {
        ...processUserInputContext,
        mods: this.config.modsSession.runtime,
        options: {
          ...processUserInputContext.options,
          commands: await this.config.modsSession.commands.describe(commands),
          tools: this.config.modsSession.tools?.projection(tools) ?? tools,
          agentDefinitions: { ...(this.config.modsSession.runtime?.agents.projection({ activeAgents: agents, allAgents: agents }) ?? { activeAgents: agents, allAgents: agents }), allowedAgentTypes },
        },
      }
    }

    // Handle orphaned permission (only once per engine lifetime)
    if (orphanedPermission && !this.hasHandledOrphanedPermission) {
      this.hasHandledOrphanedPermission = true
      for await (const message of handleOrphanedPermission(
        orphanedPermission,
        processUserInputContext.options.tools,
        this.mutableMessages,
        processUserInputContext,
      )) {
        yield message
      }
    }

    // Run the call a PreToolUse hook deferred (only once per engine lifetime)
    if (deferredToolUse && !this.hasHandledDeferredToolResume) {
      this.hasHandledDeferredToolResume = true
      const deferredResult = (
        ended: 'tool_deferred' | 'tool_deferred_unavailable',
        call: DeferredToolMarker,
      ) => ({
        type: 'result' as const,
        subtype: 'success' as const,
        is_error: ended === 'tool_deferred_unavailable',
        duration_ms: Date.now() - startTime,
        duration_api_ms: getTotalAPIDuration(),
        num_turns: this.mutableMessages.length,
        result: '',
        stop_reason: ended,
        session_id: getSessionId(),
        total_cost_usd: getTotalCost(),
        usage: this.totalUsage,
        modelUsage: getModelUsage(),
        permission_denials: this.permissionDenials,
        deferred_tool_use: {
          id: call.toolUseID,
          name: call.toolName,
          input: call.toolInput,
        },
        terminal_reason: ended,
        uuid: randomUUID(),
      })
      if (
        !findToolByName(
          processUserInputContext.options.tools,
          deferredToolUse.toolName,
        )
      ) {
        logForDebugging(
          `Deferred tool resume: tool '${deferredToolUse.toolName}' is no longer available (MCP server disconnected or tool removed)`,
          { level: 'warn' },
        )
        yield deferredResult('tool_deferred_unavailable', deferredToolUse)
        return
      }
      let deferredAgain: DeferredToolMarker | undefined
      for await (const message of handleDeferredToolResume(
        deferredToolUse,
        wrappedCanUseTool,
        this.mutableMessages,
        processUserInputContext,
      )) {
        // Attachments are passed through as SDK messages here.
        const { attachment } = message as { attachment?: DeferredToolMarker }
        if (attachment?.type === 'hook_deferred_tool') {
          deferredAgain = attachment
        }
        yield message
      }
      if (deferredAgain) {
        yield deferredResult('tool_deferred', deferredAgain)
        return
      }
    }

    const { signal } = this.abortController
    const {
      messages: messagesFromUserInput,
      shouldQuery,
      allowedTools,
      model: modelFromUserInput,
      effort,
      resultText,
    } = await processUserInput({
      input: prompt,
      mode: 'prompt',
      setToolJSX: () => {},
      context: {
        ...processUserInputContext,
        messages: this.mutableMessages,
      },
      messages: this.mutableMessages,
      uuid: options?.uuid,
      isMeta: options?.isMeta,
      skipSlashCommands: options?.skipSlashCommands,
      skipAttachments: options?.skipAttachments,
      skipHooks: options?.origin?.kind === 'peer',
      promptSubmitMetadata: options?.promptSubmitMetadata ?? {
        origin: options?.origin?.kind === 'channel' ? { kind: 'channel', server: options.origin.server } :
          options?.origin?.kind === 'plugin' ? options.origin :
          options?.origin && options.origin.kind !== 'human' ? { kind: options.origin.kind } : { kind: 'sdk' },
        wait: false,
      },
      promptSubmitCallerChain: options?.promptSubmitCallerChain,
      onPromptAdmission: options?.onPromptAdmission,
      querySource: 'sdk',
      canUseTool: wrappedCanUseTool,
    }).catch((error: unknown) => {
      if (signal.aborted && error === signal.reason) return undefined
      throw error
    }) ?? {}

    // Interrupted before the prompt was admitted: the turn ends as an interrupted
    // one does, instead of the throw ending the headless session.
    if (!messagesFromUserInput) {
      yield {
        type: 'result',
        subtype: 'error_during_execution',
        duration_ms: Date.now() - startTime,
        duration_api_ms: getTotalAPIDuration(),
        is_error: true,
        num_turns: 0,
        stop_reason: null,
        session_id: getSessionId(),
        total_cost_usd: getTotalCost(),
        usage: this.totalUsage,
        modelUsage: getModelUsage(),
        permission_denials: this.permissionDenials,
        terminal_reason: 'aborted_streaming',
        uuid: randomUUID(),
        errors: [],
      }
      return
    }

    if (options?.origin) {
      for (const message of messagesFromUserInput) {
        if (message.type === 'user') message.origin = options.origin
      }
    }

    // Push new messages, including user input and any attachments
    this.mutableMessages.push(...messagesFromUserInput)
    // A /compact starts the history at its boundary, as a compaction inside the
    // query loop does below. Kept around, the older messages would be written to
    // the transcript again by the next compaction's preserved-tail flush: after a
    // compaction the recorded-uuid set only holds what follows the boundary.
    const isBoundary = (m: Message) => m.type === 'system' && m.subtype === 'compact_boundary'
    if (messagesFromUserInput.some(isBoundary)) {
      this.mutableMessages.splice(0, this.mutableMessages.findLastIndex(isBoundary))
    }

    // Update params to reflect updates from processing /slash commands
    const messages = [...this.mutableMessages]

    // Persist the user's message(s) to transcript BEFORE entering the query
    // loop. The for-await below only calls recordTranscript when ask() yields
    // an assistant/user/compact_boundary message — which doesn't happen until
    // the API responds. If the process is killed before that (e.g. user clicks
    // Stop in cowork seconds after send), the transcript is left with only
    // queue-operation entries; getLastSessionLog filters those out, returns
    // null, and --resume fails with "No conversation found". Writing now makes
    // the transcript resumable from the point the user message was accepted,
    // even if no API response ever arrives.
    //
    // --bare / SIMPLE: fire-and-forget. Scripted calls don't --resume after
    // kill-mid-request. The await is ~4ms on SSD, ~30ms under disk contention
    // — the single largest controllable critical-path cost after module eval.
    // Transcript is still written (for post-hoc debugging); just not blocking.
    if (persistSession && messagesFromUserInput.length > 0) {
      const transcriptPromise = recordTranscript(messages)
      if (isBareMode()) {
        void transcriptPromise
      } else {
        await transcriptPromise
        if (
          isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
          isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
        ) {
          await flushSessionStorage()
        }
      }
    }

    // Filter messages that should be acknowledged after transcript
    const replayableMessages = messagesFromUserInput.filter(
      msg =>
        (msg.type === 'user' &&
          !msg.isMeta && // Skip synthetic caveat messages
          !msg.toolUseResult && // Skip tool results (they'll be acked from query)
          messageSelector().selectableUserMessagesFilter(msg)) || // Skip non-user-authored messages (task notifications, etc.)
        (msg.type === 'system' && msg.subtype === 'compact_boundary'), // Always ack compact boundaries
    )
    const messagesToAck = replayUserMessages ? replayableMessages : []

    // Update the ToolPermissionContext based on user input processing (as necessary)
    setAppState(prev => ({
      ...prev,
      toolPermissionContext: {
        ...prev.toolPermissionContext,
        alwaysAllowRules: {
          ...prev.toolPermissionContext.alwaysAllowRules,
          command: allowedTools,
        },
      },
    }))

    const mainLoopModel = modelFromUserInput ?? initialMainLoopModel

    const describedCommands = this.config.modsSession
      ? await this.config.modsSession.commands.describe(commands)
      : commands

    // Recreate after processing the prompt to pick up updated messages and
    // model (from slash commands).
    processUserInputContext = {
      messages,
      setMessages: () => {},
      onChangeAPIKey: () => {},
      handleElicitation: this.config.handleElicitation,
      canUseTool: wrappedCanUseTool,
      mods: this.config.modsSession?.runtime,
      options: {
        commands: describedCommands,
        debug: false,
        tools: this.config.modsSession?.tools?.projection(tools) ?? tools,
        refreshTools: this.config.refreshTools,
        verbose,
        mainLoopModel,
        thinkingConfig: initialThinkingConfig,
        mcpClients,
        mcpResources: {},
        ideInstallationStatus: null,
        isNonInteractiveSession: true,
        customSystemPrompt,
        appendSystemPrompt,
        theme: resolveThemeSetting(getGlobalConfig().theme),
        agentDefinitions: { ...(this.config.modsSession?.runtime?.agents.projection({ activeAgents: agents, allAgents: agents }) ?? { activeAgents: agents, allAgents: agents }), allowedAgentTypes },
        maxBudgetUsd,
      },
      getAppState,
      setAppState,
      abortController: this.abortController,
      readFileState: this.readFileState,
      nestedMemoryAttachmentTriggers: new Set<string>(),
      loadedNestedMemoryPaths: this.loadedNestedMemoryPaths,
      dynamicSkillDirTriggers: new Set<string>(),
      discoveredSkillNames: this.discoveredSkillNames,
      setInProgressToolUseIDs: () => {},
      setResponseLength: () => {},
      updateFileHistoryState: processUserInputContext.updateFileHistoryState,
      updateAttributionState: processUserInputContext.updateAttributionState,
      setSDKStatus,
    }
    if (effort !== undefined) {
      const previousGetAppState = processUserInputContext.getAppState
      processUserInputContext.getAppState = () => ({
        ...previousGetAppState(),
        effortValue: effort,
      })
    }

    headlessProfilerCheckpoint('before_skills_plugins')
    // Cache-only: headless/SDK/CCR startup must not block on network for
    // ref-tracked plugins. CCR populates the cache via CLAUDE_CODE_SYNC_PLUGIN_INSTALL
    // (headlessPluginInstall) or CLAUDE_CODE_PLUGIN_SEED_DIR before this runs;
    // SDK callers that need fresh source can call /reload-plugins.
    const [skills, { enabled: enabledPlugins }] = await Promise.all([
      getSlashCommandToolSkills(getCwd()),
      loadAllPluginsCacheOnly(),
    ])
    headlessProfilerCheckpoint('after_skills_plugins')

    yield buildSystemInitMessage({
      tools: processUserInputContext.options.tools,
      mcpClients,
      model: mainLoopModel,
      permissionMode: initialAppState.toolPermissionContext
        .mode as PermissionMode, // TODO: avoid the cast
      commands: describedCommands,
      agents,
      skills,
      plugins: enabledPlugins,
      fastMode: initialAppState.fastMode,
      capabilities: SDK_INIT_CAPABILITIES,
      additionalDirectories: Array.from(
        // @ts-ignore - recovered code
        initialAppState.toolPermissionContext.additionalWorkingDirectories.keys(),
      ),
    })

    // Record when system message is yielded for headless latency tracking
    headlessProfilerCheckpoint('system_message_yielded')
    yield* hookSystemMessagesToSDK(messagesFromUserInput)

    // A channel message is meta to the model, but a client that asked for
    // replays shows it, as the TUI does; before the reply, where it was read.
    if (replayUserMessages) {
      yield* channelReplays(messagesFromUserInput)
      // Teammate messages that were unread when the prompt was processed (#1274).
      for (const message of messagesFromUserInput) {
        if (message.type === 'attachment') yield* teammateMailboxReplays(message)
      }
    }

    // Like official 2.1.311, every result carries the fast mode state and,
    // when fast mode is unavailable, why; like 2.1.329, also safety_stops and,
    // with the Agent tool, subagent_stats.
    const hasAgentTool = tools.some(tool => toolMatchesName(tool, AGENT_TOOL_NAME))
    const resultFastMode = () => {
      const reason = getFastModeDisabledReason()
      return {
        fast_mode_state: getFastModeState(
          mainLoopModel,
          initialAppState.fastMode,
        ),
        ...(reason !== null && { fast_mode_disabled_reason: reason }),
        safety_stops: getSafetyStops(),
        ...(hasAgentTool && { subagent_stats: subagentStats().snapshot() }),
      }
    }

    if (!shouldQuery) {
      const localCommand = messagesFromUserInput
        .map(msg =>
          msg.type === 'user' && typeof msg.message.content === 'string'
            ? new RegExp(`<${COMMAND_NAME_TAG}>/?([^<]+)</${COMMAND_NAME_TAG}>`).exec(
                msg.message.content,
              )?.[1]
            : undefined,
        )
        .find(name => name !== undefined)
      // Return the results of local slash commands.
      // Use messagesFromUserInput (not replayableMessages) for command output
      // because selectableUserMessagesFilter excludes local-command-stdout tags.
      for (const msg of messagesFromUserInput) {
        if (
          msg.type === 'user' &&
          typeof msg.message.content === 'string' &&
          (msg.message.content.includes(`<${LOCAL_COMMAND_STDOUT_TAG}>`) ||
            msg.message.content.includes(`<${LOCAL_COMMAND_STDERR_TAG}>`) ||
            msg.isCompactSummary)
        ) {
          yield {
            type: 'user',
            message: {
              ...msg.message,
              content: stripAnsi(msg.message.content),
            },
            session_id: getSessionId(),
            parent_tool_use_id: null,
            uuid: msg.uuid,
            timestamp: msg.timestamp,
            isReplay: !msg.isCompactSummary,
            isSynthetic: msg.isMeta || msg.isVisibleInTranscriptOnly,
          } as SDKUserMessageReplay
        }

        // Local command output — yield as a synthetic assistant message so
        // RC renders it as assistant-style text rather than a user bubble.
        // Emitted as assistant (not the dedicated SDKLocalCommandOutputMessage
        // system subtype) so mobile clients + session-ingress can parse it.
        if (
          msg.type === 'system' &&
          msg.subtype === 'local_command' &&
          typeof msg.content === 'string' &&
          (msg.content.includes(`<${LOCAL_COMMAND_STDOUT_TAG}>`) ||
            msg.content.includes(`<${LOCAL_COMMAND_STDERR_TAG}>`))
        ) {
          // Like official 2.1.329, a command that printed nothing (/clear) sends no reply.
          const reply = localCommandOutputToSDKAssistantMessage(msg.content, msg.uuid)
          const [block] = (reply.message as { content: Array<{ type: string; text?: string }> }).content
          if (block?.text !== NO_CONTENT_MESSAGE) yield reply
        }

        if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
          yield {
            type: 'system',
            subtype: 'compact_boundary' as const,
            session_id: getSessionId(),
            uuid: msg.uuid,
            // @ts-ignore - recovered code
            compact_metadata: toSDKCompactMetadata(msg.compactMetadata),
          } as SDKCompactBoundaryMessage
        }

        if (msg.type === 'system' && msg.subtype === 'informational') {
          yield toSDKSystemNotice(msg)
        }
      }

      if (persistSession) {
        await recordTranscript(messages)
        if (
          isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
          isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
        ) {
          await flushSessionStorage()
        }
      }

      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: Date.now() - startTime,
        duration_api_ms: getTotalAPIDuration(),
        // Local slash commands make no model turns, and like 2.1.311 a
        // /compact result has no text.
        num_turns: 0,
        result: messagesFromUserInput.some(
          msg => msg.type === 'system' && msg.subtype === 'compact_boundary',
        )
          ? ''
          : (resultText ?? ''),
        stop_reason: null,
        session_id: getSessionId(),
        total_cost_usd: getTotalCost(),
        usage: this.totalUsage,
        modelUsage: getModelUsage(),
        permission_denials: this.permissionDenials,
        ...(localCommand !== undefined && { local_command: localCommand }),
        ...resultFastMode(),
        uuid: randomUUID(),
      }
      return
    }

    if (fileHistoryEnabled() && persistSession) {
      messagesFromUserInput
        .filter(messageSelector().selectableUserMessagesFilter)
        .forEach(message => {
          void fileHistoryMakeSnapshot(
            (updater: (prev: FileHistoryState) => FileHistoryState) => {
              setAppState(prev => ({
                ...prev,
                fileHistory: updater(prev.fileHistory),
              }))
            },
            message.uuid,
          )
        })
    }

    // Track current message usage (reset on each message_start)
    let usageTally: UsageTally = {
      total: this.totalUsage,
      current: EMPTY_USAGE,
      messageId: null,
      open: false,
    }
    let turnCount = 1
    let hasAcknowledgedInitialMessages = false
    // Track structured output from StructuredOutput tool calls
    let structuredOutputFromTool: unknown
    // The call a PreToolUse hook deferred this turn, reported on the result
    let deferredToolUseResult:
      | { id: string; name: string; input: Record<string, unknown> }
      | undefined
    // Track the last stop_reason from assistant messages
    let lastStopReason: string | null = null
    // Reference-based watermark so error_during_execution's errors[] is
    // turn-scoped. A length-based index breaks when the 100-entry ring buffer
    // shift()s during the turn — the index slides. If this entry is rotated
    // out, lastIndexOf returns -1 and we include everything (safe fallback).
    const errorLogWatermark = getInMemoryErrors().at(-1)
    // Snapshot count before this query for delta-based retry limiting
    const initialStructuredOutputCalls = jsonSchema
      ? countToolCalls(this.mutableMessages, SYNTHETIC_OUTPUT_TOOL_NAME)
      : 0

    // query() returns why the loop ended; results report it as terminal_reason.
    let terminal: { reason: TerminalReason } | undefined
    async function* trackTerminal<T>(
      loop: AsyncGenerator<T, { reason: TerminalReason } | undefined>,
    ): AsyncGenerator<T> {
      try {
        terminal = yield* loop
      } catch (error) {
        // Mods hooks (e.g. prompt.context) reject with the signal reason when the
        // turn is aborted before its first request; that turn ends interrupted.
        if (!signal.aborted || error !== signal.reason) throw error
        terminal = { reason: 'aborted_streaming' }
      }
    }
    // Official 2.1.311: result ttft_ms is the time to the first assistant
    // message, api_error_status the status of a trailing API error message.
    let firstAssistantAt: number | undefined
    let lastApiErrorStatus: number | null = null
    let lastApiErrorType: string | undefined
    let lastApiErrorCode: string | undefined
    let requestStartedAt: number | undefined
    let streamTimings: StreamTimings = {}
    let thinkingEstimate = 0
    // The API message the stream events being forwarded belong to.
    let apiMessageId: string | undefined

    for await (const message of trackTerminal(query({
      messages,
      systemPrompt,
      userContext,
      refreshUserContext: async () => buildUserContext(await getUserContext()),
      systemContext,
      canUseTool: wrappedCanUseTool,
      toolUseContext: processUserInputContext,
      fallbackModel,
      querySource: 'sdk',
      maxTurns,
      taskBudget,
      publicTurn: {
        text: messagesFromUserInput
          .filter(
            (message): message is UserMessage =>
              message.type === 'user' && !message.isMeta,
          )
          .map(message => {
            const content = message.message.content
            if (typeof content === 'string') return content
            return content
              .filter(block => block.type === 'text' && typeof block.text === 'string')
              .map(block => block.text)
              .join('')
          })
          .filter(text => text !== '')
          .join('\n'),
      },
    }))) {
      // Record assistant, user, and compact boundary messages
      if (
        message.type === 'assistant' ||
        message.type === 'user' ||
        (message.type === 'system' && message.subtype === 'compact_boundary')
      ) {
        // Before writing a compact boundary, flush any in-memory-only
        // messages up through the preservedSegment tail. Attachments and
        // progress are now recorded inline (their switch cases below), but
        // this flush still matters for the preservedSegment tail walk.
        // If the SDK subprocess restarts before then (claude-desktop kills
        // between turns), tailUuid points to a never-written message →
        // applyPreservedSegmentRelinks fails its tail→head walk → returns
        // without pruning → resume loads full pre-compact history.
        let preCompactParentUuid: UUID | undefined
        if (
          message.type === 'system' &&
          message.subtype === 'compact_boundary'
        ) {
          if (persistSession) {
            // @ts-ignore - recovered code
            const tailUuid = message.compactMetadata?.preservedSegment?.tailUuid
            if (tailUuid) {
              const tailIdx = this.mutableMessages.findLastIndex(
                m => m.uuid === tailUuid,
              )
              if (tailIdx !== -1) {
                await recordTranscript(this.mutableMessages.slice(0, tailIdx + 1))
              }
            }
          }
          if (message.compactMetadata) {
            preCompactParentUuid = messages.findLast(
              m =>
                m.type === 'user' ||
                m.type === 'assistant' ||
                m.type === 'attachment' ||
                m.type === 'system',
            )?.uuid as UUID | undefined
            messages.length = 0
          }
        }
        messages.push(message)
        if (persistSession) {
          // Fire-and-forget for assistant messages. claude.ts yields one
          // assistant message per content block, then mutates the last
          // one's message.usage/stop_reason on message_delta — relying on
          // the write queue's 100ms lazy jsonStringify. Awaiting here
          // blocks ask()'s generator, so message_delta can't run until
          // every block is consumed; the drain timer (started at block 1)
          // elapses first. Interactive CC doesn't hit this because
          // useLogMessages.ts fire-and-forgets. enqueueWrite is
          // order-preserving so fire-and-forget here is safe.
          if (message.type === 'assistant') {
            void recordTranscript(messages)
          } else {
            await recordTranscript(messages, undefined, preCompactParentUuid)
          }
        }

        // Acknowledge initial user messages after first transcript recording
        if (!hasAcknowledgedInitialMessages && messagesToAck.length > 0) {
          hasAcknowledgedInitialMessages = true
          for (const msgToAck of messagesToAck) {
            if (msgToAck.type === 'user') {
              yield {
                type: 'user',
                message: msgToAck.message,
                session_id: getSessionId(),
                parent_tool_use_id: null,
                uuid: msgToAck.uuid,
                timestamp: msgToAck.timestamp,
                isReplay: true,
              } as SDKUserMessageReplay
            }
          }
        }
      }

      if (message.type === 'user') {
        turnCount++
      }
      usageTally = usageAfterMessage(usageTally, message)
      this.totalUsage = usageTally.total

      switch (message.type) {
        case 'tombstone':
          // Tombstone messages are control signals for removing messages, skip them
          break
        case 'assistant':
          firstAssistantAt ??= Date.now()
          lastApiErrorStatus = message.isApiErrorMessage
            ? (message.apiErrorStatus ?? null)
            : null
          lastApiErrorType = message.apiErrorType
          lastApiErrorCode = message.apiErrorCode
          // Capture stop_reason if already set (synthetic messages). For
          // streamed responses, this is null at content_block_stop time;
          // the real value arrives via message_delta (handled below).
          if (message.message.stop_reason != null) {
            lastStopReason = message.message.stop_reason
          }
          this.mutableMessages.push(message)
          yield* normalizeMessage(
            await applyCompletedMessageDisplayHooks(message, displayTurnId, this.abortController.signal),
          )
          break
        case 'progress':
          this.mutableMessages.push(message)
          // Record inline so the dedup loop in the next ask() call sees it
          // as already-recorded. Without this, deferred progress interleaves
          // with already-recorded tool_results in mutableMessages, and the
          // dedup walk freezes startingParentUuid at the wrong message —
          // forking the chain and orphaning the conversation on resume.
          if (persistSession) {
            messages.push(message)
            void recordTranscript(messages)
          }
          yield* normalizeMessage(message)
          break
        case 'user':
          lastApiErrorStatus = null
          lastApiErrorType = lastApiErrorCode = undefined
          this.permissionDenials.push(
            ...toolDenialsIn(
              message,
              this.mutableMessages,
              new Set(this.permissionDenials.map(d => d.tool_use_id)),
            ),
          )
          this.mutableMessages.push(message)
          yield* normalizeMessage(message)
          break
        case 'stream_event': {
          streamTimings = streamTimingsAfterEvent(streamTimings, message, Date.now())
          const thinking = nextThinkingEstimate(
            thinkingEstimate,
            // @ts-ignore - recovered code
            message.event,
          )
          thinkingEstimate = thinking.estimate
          if (thinking.emission) {
            yield {
              type: 'system',
              subtype: 'thinking_tokens' as const,
              estimated_tokens: thinking.emission.estimatedTokens,
              estimated_tokens_delta: thinking.emission.estimatedTokensDelta,
              uuid: randomUUID(),
              session_id: getSessionId(),
            }
          }
          // @ts-ignore - recovered code
          if (message.event.type === 'message_start') {
            // @ts-ignore - recovered code
            apiMessageId = message.event.message.id
          }
          // @ts-ignore - recovered code
          if (message.event.type === 'message_delta') {
            // Capture stop_reason from message_delta. The assistant message
            // is yielded at content_block_stop with stop_reason=null; the
            // real value only arrives here (see claude.ts message_delta
            // handler). Without this, result.stop_reason is always null.
            // @ts-ignore - recovered code
            if (message.event.delta.stop_reason != null) {
              // @ts-ignore - recovered code
              lastStopReason = message.event.delta.stop_reason
            }
          }

          if (includePartialMessages) {
            yield {
              type: 'stream_event' as const,
              event: message.event,
              session_id: getSessionId(),
              parent_tool_use_id: null,
              uuid: randomUUID(),
              ...(apiMessageId && { api_message_id: apiMessageId }),
              // @ts-ignore - recovered code
              ...(message.event.type === 'message_start' &&
                requestStartedAt !== undefined && {
                  ttft_ms: Date.now() - requestStartedAt,
                }),
              ...(message.thinkingDisplay !== undefined && {
                thinking_display: message.thinkingDisplay,
              }),
            }
          }

          break
        }
        case 'attachment':
          this.mutableMessages.push(message)
          // Record inline (same reason as progress above).
          if (persistSession) {
            messages.push(message)
            void recordTranscript(messages)
          }

          // Extract structured output from StructuredOutput tool calls
          // @ts-ignore - recovered code
          if (message.attachment.type === 'structured_output') {
            // @ts-ignore - recovered code
            structuredOutputFromTool = message.attachment.data
          }
          // @ts-ignore - recovered code
          else if (message.attachment.type === 'hook_deferred_tool') {
            deferredToolUseResult = {
              // @ts-ignore - recovered code
              id: message.attachment.toolUseID,
              // @ts-ignore - recovered code
              name: message.attachment.toolName,
              // @ts-ignore - recovered code
              input: message.attachment.toolInput,
            }
            lastStopReason = 'tool_deferred'
          }
          // Handle max turns reached signal from query.ts
          // @ts-ignore - recovered code
          else if (message.attachment.type === 'max_turns_reached') {
            if (persistSession) {
              if (
                isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
                isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
              ) {
                await flushSessionStorage()
              }
            }
            yield {
              type: 'result',
              subtype: 'error_max_turns',
              duration_ms: Date.now() - startTime,
              duration_api_ms: getTotalAPIDuration(),
              is_error: true,
              // @ts-ignore - recovered code
              num_turns: message.attachment.turnCount,
              stop_reason: lastStopReason,
              session_id: getSessionId(),
              total_cost_usd: getTotalCost(),
              usage: this.totalUsage,
              modelUsage: getModelUsage(),
              permission_denials: this.permissionDenials,
              ...resultFastMode(),
              terminal_reason: 'max_turns' as const,
              uuid: randomUUID(),
              errors: [
                // @ts-ignore - recovered code
                `Reached maximum number of turns (${message.attachment.maxTurns})`,
              ],
            }
            return
          }
          else if (replayUserMessages && message.attachment.type === 'teammate_mailbox') {
            yield* teammateMailboxReplays(message)
          }
          else if (message.attachment.type === 'hook_system_message') {
            yield* hookSystemMessagesToSDK([message])
          }
          // Yield queued_command attachments as SDK user message replays
          else if (
            replayUserMessages &&
            // @ts-ignore - recovered code
            message.attachment.type === 'queued_command'
          ) {
            yield {
              type: 'user',
              message: {
                role: 'user' as const,
                // @ts-ignore - recovered code
                content: message.attachment.prompt,
              },
              session_id: getSessionId(),
              parent_tool_use_id: null,
              // @ts-ignore - recovered code
              uuid: message.attachment.source_uuid || message.uuid,
              timestamp: message.timestamp,
              isReplay: true,
              // System-injected (a peer message, a cron prompt): not something the user typed.
              // @ts-ignore - recovered code
              ...(message.attachment.isMeta && { isSynthetic: true }),
            } as SDKUserMessageReplay
          }
          break
        case 'stream_request_start':
          requestStartedAt = Date.now()
          if (includePartialMessages) {
            yield {
              type: 'system',
              subtype: 'status' as const,
              status: 'requesting' as const,
              uuid: randomUUID(),
              session_id: getSessionId(),
            }
          }
          break
        case 'system': {
          // Snip boundary: replay on our store to remove zombie messages and
          // stale markers. The yielded boundary is a signal, not data to push —
          // the replay produces its own equivalent boundary. Without this,
          // markers persist and re-trigger on every turn, and mutableMessages
          // never shrinks (memory leak in long SDK sessions). The subtype
          // check lives inside the injected callback so feature-gated strings
          // stay out of this file (excluded-strings check).
          const snipResult = this.config.snipReplay?.(
            // @ts-ignore - recovered code
            message,
            this.mutableMessages,
          )
          if (snipResult !== undefined) {
            if (snipResult.executed) {
              this.mutableMessages.length = 0
              this.mutableMessages.push(...snipResult.messages)
            }
            break
          }
          // @ts-ignore - recovered code
          this.mutableMessages.push(message)
          // Yield compact boundary messages to SDK
          if (
            message.subtype === 'compact_boundary' &&
            message.compactMetadata
          ) {
            // Release pre-compaction messages for GC. The boundary was just
            // pushed so it's the last element. query.ts already uses
            // getMessagesAfterCompactBoundary() internally, so only
            // post-boundary messages are needed going forward.
            const mutableBoundaryIdx = this.mutableMessages.length - 1
            if (mutableBoundaryIdx > 0) {
              this.mutableMessages.splice(0, mutableBoundaryIdx)
            }
            const localBoundaryIdx = messages.length - 1
            if (localBoundaryIdx > 0) {
              messages.splice(0, localBoundaryIdx)
            }

            yield {
              type: 'system',
              subtype: 'compact_boundary' as const,
              session_id: getSessionId(),
              uuid: message.uuid,
              // @ts-ignore - recovered code
              compact_metadata: toSDKCompactMetadata(message.compactMetadata),
            }
          }
          if (message.subtype === 'api_error') {
            yield {
              type: 'system',
              subtype: 'api_retry' as const,
              attempt: message.retryAttempt,
              max_retries: message.maxRetries,
              retry_delay_ms: message.retryInMs,
              // @ts-ignore - recovered code
              error_status: message.error.status ?? null,
              // @ts-ignore - recovered code
              error: categorizeRetryableAPIError(message.error),
              session_id: getSessionId(),
              uuid: message.uuid,
            }
          }
          if (message.subtype === 'informational') {
            yield toSDKSystemNotice(message)
          }
          // Don't yield other system messages in headless mode
          break
        }
        case 'tool_use_summary':
          // Yield tool use summary messages to SDK
          yield {
            type: 'tool_use_summary' as const,
            summary: message.summary,
            // @ts-ignore - recovered code
            preceding_tool_use_ids: message.precedingToolUseIds,
            session_id: getSessionId(),
            uuid: message.uuid,
          }
          break
      }

      // Check if USD budget has been exceeded
      if (maxBudgetUsd !== undefined && getTotalCost() >= maxBudgetUsd) {
        if (persistSession) {
          if (
            isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
            isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
          ) {
            await flushSessionStorage()
          }
        }
        yield {
          type: 'result',
          subtype: 'error_max_budget_usd',
          duration_ms: Date.now() - startTime,
          duration_api_ms: getTotalAPIDuration(),
          is_error: true,
          num_turns: turnCount,
          stop_reason: lastStopReason,
          session_id: getSessionId(),
          total_cost_usd: getTotalCost(),
          usage: this.totalUsage,
          modelUsage: getModelUsage(),
          permission_denials: this.permissionDenials,
          ...resultFastMode(),
          terminal_reason: 'budget_exhausted' as const,
          uuid: randomUUID(),
          errors: [`Reached maximum budget ($${maxBudgetUsd})`],
        }
        return
      }

      // Check if structured output retry limit exceeded (only on user messages)
      if (message.type === 'user' && jsonSchema) {
        const currentCalls = countToolCalls(
          this.mutableMessages,
          SYNTHETIC_OUTPUT_TOOL_NAME,
        )
        const callsThisQuery = currentCalls - initialStructuredOutputCalls
        const maxRetries = parseInt(
          process.env.MAX_STRUCTURED_OUTPUT_RETRIES || '5',
          10,
        )
        if (callsThisQuery >= maxRetries) {
          if (persistSession) {
            if (
              isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
              isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
            ) {
              await flushSessionStorage()
            }
          }
          yield {
            type: 'result',
            subtype: 'error_max_structured_output_retries',
            duration_ms: Date.now() - startTime,
            duration_api_ms: getTotalAPIDuration(),
            is_error: true,
            num_turns: turnCount,
            stop_reason: lastStopReason,
            session_id: getSessionId(),
            total_cost_usd: getTotalCost(),
            usage: this.totalUsage,
            modelUsage: getModelUsage(),
            permission_denials: this.permissionDenials,
            ...resultFastMode(),
            terminal_reason: 'structured_output_retry_exhausted' as const,
            uuid: randomUUID(),
            errors: [
              `Failed to provide valid structured output after ${maxRetries} attempts`,
            ],
          }
          return
        }
      }
    }

    // Stop hooks yield progress/attachment messages AFTER the assistant
    // response (via yield* handleStopHooks in query.ts). Since #23537 pushes
    // those to `messages` inline, last(messages) can be a progress/attachment
    // instead of the assistant — which makes textResult extraction below
    // return '' and -p mode emit a blank line. Allowlist to assistant|user:
    // isResultSuccessful handles both (user with all tool_result blocks is a
    // valid successful terminal state).
    const result = resultMessageOf(messages)
    // Capture for the error_during_execution diagnostic — isResultSuccessful
    // is a type predicate (message is Message), so inside the false branch
    // `result` narrows to never and these accesses don't typecheck.
    const edeResultType = result?.type ?? 'undefined'
    const edeLastContentType =
      result?.type === 'assistant'
        ? (last(result.message.content)?.type ?? 'none')
        : 'n/a'

    // Flush buffered transcript writes before yielding result.
    // The desktop app kills the CLI process immediately after receiving the
    // result message, so any unflushed writes would be lost.
    if (persistSession) {
      if (
        isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
        isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
      ) {
        await flushSessionStorage()
      }
    }

    // A deferred call ends the turn on an open tool_use; that is not a failure.
    if (
      deferredToolUseResult === undefined &&
      !isResultSuccessful(result, lastStopReason)
    ) {
      yield {
        type: 'result',
        subtype: 'error_during_execution',
        duration_ms: Date.now() - startTime,
        duration_api_ms: getTotalAPIDuration(),
        is_error: true,
        num_turns: turnCount,
        stop_reason: lastStopReason,
        session_id: getSessionId(),
        total_cost_usd: getTotalCost(),
        usage: this.totalUsage,
        modelUsage: getModelUsage(),
        permission_denials: this.permissionDenials,
        ...resultFastMode(),
        terminal_reason: terminal?.reason,
        api_error_status: lastApiErrorStatus,
        uuid: randomUUID(),
        // Diagnostic prefix: these are what isResultSuccessful() checks — if
        // the result type isn't assistant-with-text/thinking or user-with-
        // tool_result, and stop_reason isn't end_turn, that's why this fired.
        // errors[] is turn-scoped via the watermark; previously it dumped the
        // entire process's logError buffer (ripgrep timeouts, ENOENT, etc).
        errors: (() => {
          const all = getInMemoryErrors()
          const start = errorLogWatermark
            ? all.lastIndexOf(errorLogWatermark) + 1
            : 0
          return [
            `[ede_diagnostic] result_type=${edeResultType} last_content_type=${edeLastContentType} stop_reason=${lastStopReason}`,
            ...all.slice(start).map(_ => _.error),
          ]
        })(),
      }
      return
    }

    // Extract the text result based on message type
    let textResult = ''
    let isApiError = false

    if (result?.type === 'assistant') {
      textResult = resultTextOf(messages, result)
      isApiError = Boolean(result.isApiErrorMessage)
    }

    yield {
      type: 'result',
      subtype: 'success',
      is_error: isApiError,
      api_error_status: lastApiErrorStatus,
      ...(lastApiErrorCode !== undefined && { api_error_code: lastApiErrorCode }),
      ...(lastApiErrorType !== undefined && { api_error_type: lastApiErrorType }),
      duration_ms: Date.now() - startTime,
      duration_api_ms: getTotalAPIDuration(),
      ...resultTtft(firstAssistantAt, startTime, isApiError),
      ...resultStreamTimings(
        streamTimings,
        startTime,
        !isApiError && !deferredToolUseResult,
      ),
      num_turns: turnCount,
      result: textResult,
      stop_reason: lastStopReason,
      session_id: getSessionId(),
      total_cost_usd: getTotalCost(),
      usage: this.totalUsage,
      modelUsage: getModelUsage(),
      permission_denials: this.permissionDenials,
      structured_output: structuredOutputFromTool,
      ...(deferredToolUseResult && { deferred_tool_use: deferredToolUseResult }),
      ...resultFastMode(),
      terminal_reason: terminal?.reason,
      uuid: randomUUID(),
    }
  }

  interrupt(): void {
    this.abortController.abort()
  }

  getMessages(): readonly Message[] {
    return this.mutableMessages
  }

  getReadFileState(): FileStateCache {
    return this.readFileState
  }

  getSessionId(): string {
    return getSessionId()
  }

  setModel(model: string): void {
    this.config.userSpecifiedModel = model
  }
}

/**
 * Sends a single prompt to the Claude API and returns the response.
 * Assumes that claude is being used non-interactively -- will not
 * ask the user for permissions or further input.
 *
 * Convenience wrapper around QueryEngine for one-shot usage.
 */
export async function* ask({
  commands,
  prompt,
  promptUuid,
  isMeta,
  origin,
  promptSubmitMetadata,
  promptSubmitCallerChain,
  onPromptAdmission,
  skipSlashCommands,
  skipAttachments,
  cwd,
  tools,
  refreshTools,
  mcpClients,
  verbose = false,
  thinkingConfig,
  maxTurns,
  maxBudgetUsd,
  taskBudget,
  canUseTool,
  mutableMessages = [],
  getReadFileCache,
  setReadFileCache,
  customSystemPrompt,
  appendSystemPrompt,
  userSpecifiedModel,
  fallbackModel,
  jsonSchema,
  getAppState,
  setAppState,
  abortController,
  replayUserMessages = false,
  includePartialMessages = false,
  handleElicitation,
  agents = [],
  allowedAgentTypes,
  setSDKStatus,
  orphanedPermission,
  deferredToolUse,
  modsSession,
}: {
  modsSession?: ModsSession
  commands: Command[]
  prompt: string | Array<ContentBlockParam>
  promptUuid?: string
  isMeta?: boolean
  origin?: MessageOrigin
  promptSubmitMetadata?: PromptSubmitMetadata
  promptSubmitCallerChain?: ModCallerChain
  onPromptAdmission?: (result: ProcessUserInputBaseResult) => void
  skipSlashCommands?: boolean
  skipAttachments?: boolean
  cwd: string
  tools: Tools
  refreshTools?: () => Tools
  verbose?: boolean
  mcpClients: MCPServerConnection[]
  thinkingConfig?: ThinkingConfig
  maxTurns?: number
  maxBudgetUsd?: number
  taskBudget?: { total: number }
  canUseTool: CanUseToolFn
  mutableMessages?: Message[]
  customSystemPrompt?: string
  appendSystemPrompt?: string
  userSpecifiedModel?: string
  fallbackModel?: string
  jsonSchema?: Record<string, unknown>
  getAppState: () => AppState
  setAppState: (f: (prev: AppState) => AppState) => void
  getReadFileCache: () => FileStateCache
  setReadFileCache: (cache: FileStateCache) => void
  abortController?: AbortController
  replayUserMessages?: boolean
  includePartialMessages?: boolean
  handleElicitation?: ToolUseContext['handleElicitation']
  agents?: AgentDefinition[]
  allowedAgentTypes?: string[]
  setSDKStatus?: ToolUseContext['setSDKStatus']
  orphanedPermission?: OrphanedPermission
  deferredToolUse?: DeferredToolMarker
}): AsyncGenerator<SDKMessage, void, unknown> {
  // @ts-ignore - recovered code
  const engine = new QueryEngine({
    modsSession,
    cwd,
    tools,
    refreshTools,
    commands,
    mcpClients,
    agents,
    allowedAgentTypes,
    canUseTool,
    getAppState,
    setAppState,
    initialMessages: mutableMessages,
    readFileCache: cloneFileStateCache(getReadFileCache()),
    customSystemPrompt,
    appendSystemPrompt,
    userSpecifiedModel,
    fallbackModel,
    thinkingConfig,
    maxTurns,
    maxBudgetUsd,
    taskBudget,
    jsonSchema,
    verbose,
    handleElicitation,
    replayUserMessages,
    includePartialMessages,
    setSDKStatus,
    abortController,
    orphanedPermission,
    deferredToolUse,
    ...(feature('HISTORY_SNIP')
      ? {
          snipReplay: (yielded: Message, store: Message[]) => {
            if (!snipProjection!.isSnipBoundaryMessage(yielded))
              return undefined
            return snipModule!.snipCompactIfNeeded(store, { force: true })
          },
        }
      : {}),
  })

  try {
    yield* engine.submitMessage(prompt, {
      uuid: promptUuid,
      isMeta,
      origin,
      promptSubmitMetadata,
      promptSubmitCallerChain,
      onPromptAdmission,
      skipSlashCommands,
      skipAttachments,
    })
  } finally {
    setReadFileCache(engine.getReadFileState())
  }
}
