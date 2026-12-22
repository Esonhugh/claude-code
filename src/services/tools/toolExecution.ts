import { feature } from 'bun:bundle'
import type {
  ContentBlockParam,
  ToolResultBlockParam,
  ToolUseBlock,
} from '@anthropic-ai/sdk/resources/index.mjs'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from 'src/services/analytics/index.js'
import {
  extractMcpToolDetails,
  extractSkillName,
  extractToolInputForTelemetry,
  getFileExtensionForAnalytics,
  getFileExtensionsFromBashCommand,
  isToolDetailsLoggingEnabled,
  mcpToolDetailsForAnalytics,
  sanitizeToolNameForAnalytics,
} from 'src/services/analytics/metadata.js'
import {
  addToToolDuration,
  getCodeEditToolDecisionCounter,
  getStatsStore,
} from '../../bootstrap/state.js'
import {
  buildCodeEditToolAttributes,
  classifierVerdictAttributes,
  isCodeEditingTool,
} from '../../hooks/toolPermission/permissionLogging.js'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import {
  findToolByName,
  type Tool,
  type ToolProgress,
  type ToolPermissionContext,
  type ToolProgressData,
  type ToolUseContext,
  type Tools,
} from '../../Tool.js'
import type { BashToolInput } from '../../tools/BashTool/BashTool.js'
import { AGENT_TOOL_NAME } from '../../tools/AgentTool/constants.js'
import { ASYNC_AGENT_ALLOWED_TOOLS, COORDINATOR_MODE_ALLOWED_TOOLS } from '../../constants/tools.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { startSpeculativeClassifierCheck } from '../../tools/BashTool/bashPermissions.js'
import { BASH_TOOL_NAME } from '../../tools/BashTool/toolName.js'
import { codeModeOnlyToolSuffix, codeModeRefusesDirectCall, isCodeModeEnabled } from '../../tools/REPLTool/codeModeGate.js'
import { POLL_TOOL_NAME, REPL_TOOL_NAME } from '../../tools/REPLTool/constants.js'
import { recordToolsUsed } from '../../tools/PollTool/toolsUsed.js'
import { getAgentContext } from '../../utils/agentContext.js'
import { hasEmbeddedSearchTools } from '../../utils/embeddedTools.js'
import { FILE_EDIT_TOOL_NAME } from '../../tools/FileEditTool/constants.js'
import { FILE_READ_TOOL_NAME } from '../../tools/FileReadTool/prompt.js'
import { FILE_WRITE_TOOL_NAME } from '../../tools/FileWriteTool/prompt.js'
import { NOTEBOOK_EDIT_TOOL_NAME } from '../../tools/NotebookEditTool/constants.js'
import { POWERSHELL_TOOL_NAME } from '../../tools/PowerShellTool/toolName.js'
import { parseGitCommitId } from '../../tools/shared/gitOperationTracking.js'
import {
  isDeferredTool,
  TOOL_SEARCH_TOOL_NAME,
} from '../../tools/ToolSearchTool/prompt.js'
import { getAllBaseTools } from '../../tools.js'
import type { HookProgress } from '../../types/hooks.js'
import type {
  AssistantMessage,
  AttachmentMessage,
  Message,
  ProgressMessage,
  StopHookInfo,
  ToolDenialKind,
  ToolPermissionDecisionMeta,
} from '../../types/message.js'
import { count } from '../../utils/array.js'
import { createAbortController } from '../../utils/abortController.js'
import { createAttachmentMessage } from '../../utils/attachments.js'
import { logForDebugging } from '../../utils/debug.js'
import {
  AbortError,
  errorMessage,
  getErrnoCode,
  ShellError,
  TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
} from '../../utils/errors.js'
import { executePermissionDeniedHooks } from '../../utils/hooks.js'
import { stripUnrecognizedSchemaKeys } from '../../utils/hooks/hookUpdatedInput.js'
import { getDenyRuleForTool } from '../../utils/permissions/permissions.js'
import { logError } from '../../utils/log.js'
import {
  CANCEL_MESSAGE,
  createProgressMessage,
  createStopHookSummaryMessage,
  createToolResultStopMessage,
  createUserMessage,
  withMemoryCorrectionHint,
} from '../../utils/messages.js'
import type {
  PermissionDecision,
  PermissionDecisionReason,
  PermissionResult,
} from '../../utils/permissions/PermissionResult.js'
import {
  startSessionActivity,
  stopSessionActivity,
} from '../../utils/sessionActivity.js'
import { jsonStringify } from '../../utils/slowOperations.js'
import { sleep } from '../../utils/sleep.js'
import { Stream } from '../../utils/stream.js'
import { logOTelEvent } from '../../utils/telemetry/events.js'
import {
  addToolContentEvent,
  endToolBlockedOnUserSpan,
  endToolExecutionSpan,
  endToolSpan,
  isBetaTracingEnabled,
  startToolBlockedOnUserSpan,
  startToolExecutionSpan,
  startToolSpan,
} from '../../utils/telemetry/sessionTracing.js'
import { ZodError } from 'zod/v4'
import {
  formatError,
  formatZodValidationError,
} from '../../utils/toolErrors.js'
import {
  processPreMappedToolResultBlock,
  processToolResultBlock,
} from '../../utils/toolResultStorage.js'
import {
  extractDiscoveredToolNames,
  isToolSearchEnabledOptimistic,
  isToolSearchToolAvailable,
} from '../../utils/toolSearch.js'
import {
  getConnectionTimeoutMs,
  getToolListRefresh,
  McpAuthError,
  McpToolCallError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
} from '../mcp/client.js'
import { mcpInfoFromString } from '../mcp/mcpStringUtils.js'
import { normalizeNameForMCP } from '../mcp/normalization.js'
import type { MCPServerConnection } from '../mcp/types.js'
import {
  getLoggingSafeMcpBaseUrl,
  getMcpServerScopeFromTool,
  isMcpTool,
} from '../mcp/utils.js'
import {
  type ManagedPreToolUsePass,
  resolveHookPermissionDecision,
  runPostToolUseFailureHooks,
  runPostToolUseHooks,
  runPreToolUseHooks,
} from './toolHooks.js'
import { isAnt } from 'src/utils/userType.js'
import {
  runModToolCall,
  runAdmittedModTool,
  type ModToolExecutionRecord,
} from '../mods/toolAdapter.js'
import { createToolCatalogForContext, isToolOffered } from '../mods/toolCatalog.js'
import { createModToolHost } from '../mods/toolHost.js'
import { captureModSessionUsage } from '../mods/sessionUsage.js'


/** Minimum total hook duration (ms) to show inline timing summary */
export const HOOK_TIMING_DISPLAY_THRESHOLD_MS = 500
/** Log a debug warning when hooks/permission-decision block for this long. Matches
 * BashTool's PROGRESS_THRESHOLD_MS — the collapsed view feels stuck past this. */
const SLOW_PHASE_LOG_THRESHOLD_MS = 2000

/**
 * Classify a tool execution error into a telemetry-safe string.
 *
 * In minified/external builds, `error.constructor.name` is mangled into
 * short identifiers like "nJT" or "Chq" — useless for diagnostics.
 * This function extracts structured, telemetry-safe information instead:
 * - TelemetrySafeError: use its telemetryMessage (already vetted)
 * - Node.js fs errors: log the error code (ENOENT, EACCES, etc.)
 * - Known error types: use their unminified name
 * - Fallback: "Error" (better than a mangled 3-char identifier)
 */
export function classifyToolError(error: unknown): string {
  if (
    error instanceof TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
  ) {
    return error.telemetryMessage.slice(0, 200)
  }
  if (error instanceof Error) {
    // Node.js filesystem errors have a `code` property (ENOENT, EACCES, etc.)
    // These are safe to log and much more useful than the constructor name.
    const errnoCode = getErrnoCode(error)
    if (typeof errnoCode === 'string') {
      return `Error:${errnoCode}`
    }
    // ShellError, ImageSizeError, etc. have stable `.name` properties
    // that survive minification (they're set in the constructor).
    if (error.name && error.name !== 'Error' && error.name.length > 3) {
      return error.name.slice(0, 60)
    }
    return 'Error'
  }
  return 'UnknownError'
}

/**
 * Map a rule's origin to the documented OTel `source` vocabulary, matching
 * the interactive path's semantics (permissionLogging.ts:81): session-scoped
 * grants are temporary, on-disk grants are permanent, and user-authored
 * denies are user_reject regardless of persistence. Everything the user
 * didn't write (cliArg, policySettings, projectSettings, flagSettings) is
 * config.
 */
function ruleSourceToOTelSource(
  ruleSource: string,
  behavior: 'allow' | 'deny',
): string {
  switch (ruleSource) {
    case 'session':
      return behavior === 'allow' ? 'user_temporary' : 'user_reject'
    case 'localSettings':
    case 'userSettings':
      return behavior === 'allow' ? 'user_permanent' : 'user_reject'
    default:
      return 'config'
  }
}

/**
 * Map a PermissionDecisionReason to the OTel `source` label for the
 * non-interactive tool_decision path, staying within the documented
 * vocabulary (config, hook, user_permanent, user_temporary, user_reject).
 *
 * For permissionPromptTool, the SDK host may set decisionClassification on
 * the PermissionResult to tell us exactly what happened (once vs always vs
 * cache hit — the host knows, we can't tell from {behavior:'allow'} alone).
 * Without it, we fall back conservatively: allow → user_temporary,
 * deny → user_reject.
 */
function decisionReasonToOTelSource(
  reason: PermissionDecisionReason | undefined,
  behavior: 'allow' | 'deny',
): string {
  if (!reason) {
    return 'config'
  }
  switch (reason.type) {
    case 'permissionPromptTool': {
      // toolResult is typed `unknown` on PermissionDecisionReason but carries
      // the parsed Output from PermissionPromptToolResultSchema. Narrow at
      // runtime rather than widen the cross-file type.
      const toolResult = reason.toolResult as
        | { decisionClassification?: string }
        | undefined
      const classified = toolResult?.decisionClassification
      if (
        classified === 'user_temporary' ||
        classified === 'user_permanent' ||
        classified === 'user_reject'
      ) {
        return classified
      }
      return behavior === 'allow' ? 'user_temporary' : 'user_reject'
    }
    case 'rule':
      return ruleSourceToOTelSource(reason.rule.source, behavior)
    case 'hook':
      return 'hook'
    case 'mode':
    case 'classifier':
    case 'subcommandResults':
    case 'asyncAgent':
    case 'sandboxOverride':
    case 'workingDir':
    case 'safetyCheck':
    case 'other':
      return 'config'
    default: {
      const _exhaustive: never = reason
      return 'config'
    }
  }
}

// Like official 2.1.311, the SDK's tool_result_meta.non_execution_kind for a
// call the permission check refused.
/** Official `dje`: hooks after a stopped REPL call's kept result run under the wait's controller. */
function stoppedHookContext(context: ToolUseContext, toolUseID: string): ToolUseContext {
  if (!context.abortController.signal.aborted) return context
  const wait = context.stoppedResultWait?.(toolUseID)
  return wait?.kept === true ? { ...context, abortController: wait.hookController } : context
}

function toolDenialKindFor(decision: PermissionDecision): ToolDenialKind {
  if (decision.behavior === 'ask') return 'user-rejected'
  const reason = decision.decisionReason
  if (reason?.type === 'classifier' && reason.classifier === 'auto-mode') {
    if (reason.reason === 'Classifier unavailable') return 'automode-unavailable'
    if (reason.noVerdict) return 'automode-parsing-error'
    return 'automode-blocked'
  }
  return 'permission-rule'
}

// Like official 2.1.311, the SDK's tool_result_meta.permission_decision.
// reasonType is only set when the check decided by itself, not when a person
// or the SDK host answered or the outcome was still a question.
function toolPermissionDecisionMeta(
  decision: PermissionDecision,
  recordedSource: string | undefined,
  aborted: boolean,
): ToolPermissionDecisionMeta {
  const reason = decision.decisionReason
  const source =
    recordedSource ??
    (decision.behavior === 'ask'
      ? aborted
        ? 'user_abort'
        : 'config'
      : decisionReasonToOTelSource(reason, decision.behavior))
  const answeredByPerson =
    decision.behavior === 'ask' ||
    source.startsWith('user_') ||
    reason?.type === 'permissionPromptTool'
  return {
    decision: decision.behavior === 'allow' ? 'accept' : 'reject',
    source,
    ...(reason && !answeredByPerson && { reasonType: reason.type }),
  }
}

function getNextImagePasteId(messages: Message[]): number {
  let maxId = 0
  for (const message of messages) {
    if (message.type === 'user' && message.imagePasteIds) {
      for (const id of message.imagePasteIds) {
        if (id > maxId) maxId = id
      }
    }
  }
  return maxId + 1
}

export type MessageUpdateLazy<M extends Message = Message> = {
  message: M
  contextModifier?: {
    toolUseID: string
    modifyContext: (context: ToolUseContext) => ToolUseContext
  }
}

export type McpServerType =
  | 'stdio'
  | 'sse'
  | 'http'
  | 'ws'
  | 'sdk'
  | 'sse-ide'
  | 'ws-ide'
  | 'claudeai-proxy'
  | undefined

export function findMcpServerConnection(
  toolName: string,
  mcpClients: MCPServerConnection[],
): MCPServerConnection | undefined {
  if (!toolName.startsWith('mcp__')) {
    return undefined
  }

  const mcpInfo = mcpInfoFromString(toolName)
  if (!mcpInfo) {
    return undefined
  }

  // mcpInfo.serverName is normalized (e.g., "claude_ai_Slack"), but client.name
  // is the original name (e.g., "claude.ai Slack"). Normalize both for comparison.
  return mcpClients.find(
    client => normalizeNameForMCP(client.name) === mcpInfo.serverName,
  )
}

/**
 * Extracts the MCP server transport type from a tool name.
 * Returns the server type (stdio, sse, http, ws, sdk, etc.) for MCP tools,
 * or undefined for built-in tools.
 */
function getMcpServerType(
  toolName: string,
  mcpClients: MCPServerConnection[],
): McpServerType {
  const serverConnection = findMcpServerConnection(toolName, mcpClients)

  if (serverConnection?.type === 'connected') {
    // Handle stdio configs where type field is optional (defaults to 'stdio')
    return serverConnection.config.type ?? 'stdio'
  }

  return undefined
}

/**
 * Extracts the MCP server base URL for a tool by looking up its server connection.
 * Returns undefined for stdio servers, built-in tools, or if the server is not connected.
 */
function getMcpServerBaseUrlFromToolName(
  toolName: string,
  mcpClients: MCPServerConnection[],
): string | undefined {
  const serverConnection = findMcpServerConnection(toolName, mcpClients)
  if (serverConnection?.type !== 'connected') {
    return undefined
  }
  return getLoggingSafeMcpBaseUrl(serverConnection.config)
}

const PENDING_MCP_TOOL_MAX_WAIT_MS = 10_000
const PENDING_MCP_TOOL_POLL_MS = 50
// Pending server entries that already used up a full wait; later calls to
// their tools fail fast instead of waiting again.
const exhaustedPendingMcpServers = new WeakSet<MCPServerConnection>()

function isWaitablePendingMcpServer(
  server: MCPServerConnection | undefined,
): server is MCPServerConnection {
  return (
    server?.type === 'pending' &&
    server.reconnectAttempt === undefined &&
    !exhaustedPendingMcpServers.has(server)
  )
}

/**
 * The model can call an MCP tool whose server is still connecting (e.g. a
 * tool named in the prompt or from a previous session). Poll the refreshed
 * tool pool until the tool appears, the server stops connecting, or the wait
 * limit passes.
 */
async function waitForPendingMcpTool(
  toolName: string,
  pendingServer: MCPServerConnection,
  toolUseContext: ToolUseContext,
  refreshTools: () => Tools,
): Promise<{ tool: Tool | undefined; tools: Tools; waitedMs: number }> {
  const { signal } = toolUseContext.abortController
  const getServer = () =>
    findMcpServerConnection(toolName, toolUseContext.getAppState().mcp.clients)
  const maxWaitMs = Math.min(
    getConnectionTimeoutMs(),
    PENDING_MCP_TOOL_MAX_WAIT_MS,
  )
  const start = Date.now()
  let tools = refreshTools()
  let tool = findToolByName(tools, toolName)
  while (
    !tool &&
    !signal.aborted &&
    isWaitablePendingMcpServer(getServer()) &&
    Date.now() - start < maxWaitMs
  ) {
    await sleep(PENDING_MCP_TOOL_POLL_MS, signal)
    tools = refreshTools()
    tool = findToolByName(tools, toolName)
  }
  const waitedMs = Date.now() - start
  if (!tool && !signal.aborted && waitedMs >= maxWaitMs) {
    exhaustedPendingMcpServers.add(pendingServer)
  }
  return { tool: signal.aborted ? undefined : tool, tools, waitedMs }
}

// Built-in tools that getAllBaseTools() leaves out while their feature is off.
const SWITCHABLE_BUILT_IN_TOOLS = new Set([
  'TaskCreate',
  'TaskGet',
  'TaskUpdate',
  'TaskList',
  'EnterWorktree',
  'ExitWorktree',
  'ExitPlanMode',
  'LSP',
])

function isCoordinatorModeActive(): boolean {
  if (!feature('COORDINATOR_MODE')) return false
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('../../coordinator/coordinatorMode.js') as typeof import('../../coordinator/coordinatorMode.js')).isCoordinatorMode()
}

/**
 * Why a built-in tool the model called is missing, as official 2.1.311 words
 * it, so the model stops retrying it.
 */
export function unknownToolSuffix(
  toolName: string,
  context: ToolPermissionContext,
  sessionToolNames: readonly string[] = [],
  embeddedSearch = hasEmbeddedSearchTools(),
  subagent = getAgentContext() !== undefined,
  coordinator = isCoordinatorModeActive(),
): string {
  const codeModeOnly = codeModeOnlyToolSuffix(toolName, sessionToolNames)
  if (codeModeOnly) return codeModeOnly
  if (isCodeModeEnabled() && subagent && toolName === POLL_TOOL_NAME)
    return `. ${toolName} is not available to this agent. Complete the task with the tools provided and return findings to the orchestrator.`
  if (embeddedSearch && (toolName === 'Glob' || toolName === 'Grep')) {
    if (!sessionToolNames.includes(BASH_TOOL_NAME))
      return `. ${toolName} is disabled for this session.`
    return toolName === 'Glob'
      ? `. Glob is not available in this session \u2014 find files with \`find\` via the ${BASH_TOOL_NAME} tool instead.`
      : `. Grep is not available in this session \u2014 search file contents with \`grep\` via the ${BASH_TOOL_NAME} tool instead.`
  }
  const known = findToolByName(getAllBaseTools(), toolName)
  if (!known) {
    return SWITCHABLE_BUILT_IN_TOOLS.has(toolName)
      ? `. ${toolName} is disabled for this session, in subagents as well as here.`
      : ''
  }
  const disabled = !known.isEnabled() || getDenyRuleForTool(context, known) !== null
  // Like official 2.1.329: a coordinator reaching for a worker's tool is pointed at a worker.
  if (
    coordinator &&
    !subagent &&
    !isEnvTruthy(process.env.CLAUDE_CODE_SIMPLE) &&
    !disabled &&
    known.name !== REPL_TOOL_NAME &&
    ASYNC_AGENT_ALLOWED_TOOLS.has(known.name) &&
    !COORDINATOR_MODE_ALLOWED_TOOLS.has(known.name) &&
    sessionToolNames.includes(AGENT_TOOL_NAME)
  )
    return `. ${toolName} is not available to you as the coordinator \u2014 run it from a worker via the ${AGENT_TOOL_NAME} tool instead.`
  return disabled
    ? `. ${toolName} is disabled for this session, in subagents as well as here.`
    : `. ${toolName} is not among the tools available here. Continue with the tools you have.`
}

export async function* runToolUse(
  toolUse: ToolUseBlock,
  assistantMessage: AssistantMessage,
  canUseTool: CanUseToolFn,
  toolUseContext: ToolUseContext,
): AsyncGenerator<MessageUpdateLazy, void> {
  const toolName = toolUse.name
  const refreshedTools =
    toolUseContext.options.refreshTools?.() ?? toolUseContext.options.tools
  const currentTools =
    toolUseContext.mods?.tools?.projection(refreshedTools) ?? refreshedTools
  // First try to find in the available tools (what the model sees)
  let tool = findToolByName(currentTools, toolName)

  // If not found, check if it's a deprecated tool being called by alias
  // (e.g., old transcripts calling "KillShell" which is now an alias for "TaskStop")
  // Only fall back for tools where the name matches an alias, not the primary name
  if (!tool) {
    const fallbackTool = findToolByName(getAllBaseTools(), toolName)
    // Only use fallback if the tool was found via alias (deprecated name)
    if (fallbackTool && fallbackTool.aliases?.includes(toolName)) {
      tool = fallbackTool
    }
  }
  const refreshTools = toolUseContext.options.refreshTools
  if (!tool && refreshTools) {
    const server = findMcpServerConnection(
      toolName,
      toolUseContext.getAppState().mcp.clients,
    )
    // The server may have announced this tool a moment ago: its
    // tools/list_changed refresh is still running, so the pool lacks the tool.
    const listRefresh = server && getToolListRefresh(server.name)
    if (listRefresh) {
      // The refresh is shared, so an aborted call leaves it running.
      const { signal } = toolUseContext.abortController
      await Promise.race([
        listRefresh,
        new Promise<void>(resolve => {
          if (signal.aborted) resolve()
          else signal.addEventListener('abort', () => resolve(), { once: true })
        }),
      ])
      const tools = refreshTools()
      if (findToolByName(tools, toolName)) {
        yield* runToolUse(toolUse, assistantMessage, canUseTool, {
          ...toolUseContext,
          options: { ...toolUseContext.options, tools },
        })
        return
      }
    }
    if (isWaitablePendingMcpServer(server)) {
      const wait = await waitForPendingMcpTool(
        toolName,
        server,
        toolUseContext,
        refreshTools,
      )
      const latestClients = toolUseContext.getAppState().mcp.clients
      logEvent('tengu_mcp_pending_tool_wait', {
        found: wait.tool !== undefined,
        aborted: toolUseContext.abortController.signal.aborted,
        waited_ms: wait.waitedMs,
        server_state: (findMcpServerConnection(toolName, latestClients)
          ?.type ?? 'absent') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        server_state_at_start:
          server.type as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
      if (wait.tool) {
        yield* runToolUse(toolUse, assistantMessage, canUseTool, {
          ...toolUseContext,
          options: {
            ...toolUseContext.options,
            tools: wait.tools,
            mcpClients: toolUseContext.options.mcpClients.map(
              client =>
                latestClients.find(c => c.name === client.name) ?? client,
            ),
          },
        })
        return
      }
      if (toolUseContext.abortController.signal.aborted) {
        const content = createToolResultStopMessage(toolUse.id)
        content.content = withMemoryCorrectionHint(CANCEL_MESSAGE)
        yield {
          message: createUserMessage({
            content: [content],
            toolUseResult: CANCEL_MESSAGE,
            sourceToolAssistantUUID: assistantMessage.uuid,
          }),
        }
        return
      }
    }
  }

  const messageId = assistantMessage.message.id
  const requestId = assistantMessage.requestId
  const mcpServerType = getMcpServerType(
    toolName,
    toolUseContext.options.mcpClients,
  )
  const mcpServerBaseUrl = getMcpServerBaseUrlFromToolName(
    toolName,
    toolUseContext.options.mcpClients,
  )

  // Code Mode: a tool hidden from the API answers as missing to a model call.
  if (tool && codeModeRefusesDirectCall(tool, currentTools, toolUseContext)) tool = undefined

  const offerSnapshot = toolUseContext.modsSnapshot
  if (tool && offerSnapshot?.hasHooks('tool.offer') && !toolUseContext.modToolCallResult && !toolUseContext.replScriptCall &&
      !(await isToolOffered(tool, offerSnapshot, toolUseContext.agentId, toolUseContext.agentType, toolUseContext.abortController.signal))) tool = undefined

  // Check if the tool exists
  if (!tool) {
    const sanitizedToolName = sanitizeToolNameForAnalytics(toolName)
    logForDebugging(`Unknown tool ${toolName}: ${toolUse.id}`)
    logEvent('tengu_tool_use_error', {
      error:
        `No such tool available: ${sanitizedToolName}` as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      toolName: sanitizedToolName,
      toolUseID:
        toolUse.id as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      isMcp: toolName.startsWith('mcp__'),
      queryChainId: toolUseContext.queryTracking
        ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      queryDepth: toolUseContext.queryTracking?.depth,
      ...(mcpServerType && {
        mcpServerType:
          mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(mcpServerBaseUrl && {
        mcpServerBaseUrl:
          mcpServerBaseUrl as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(requestId && {
        requestId:
          requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...mcpToolDetailsForAnalytics(toolName, mcpServerType, mcpServerBaseUrl),
    })
    const error = `Error: No such tool available: ${toolName}${unknownToolSuffix(toolName, toolUseContext.getAppState().toolPermissionContext, currentTools.map(t => t.name))}`
    yield {
      message: createUserMessage({
        content: [
          {
            type: 'tool_result',
            content: `<tool_use_error>${error}</tool_use_error>`,
            is_error: true,
            tool_use_id: toolUse.id,
          },
        ],
        toolUseResult: error,
        sourceToolAssistantUUID: assistantMessage.uuid,
      }),
    }
    return
  }
  // Official oca: the conversation's tools-used latch.
  recordToolsUsed([toolName.trim(), tool.name])

  const toolInput = toolUse.input as { [key: string]: string }
  try {
    if (toolUseContext.abortController.signal.aborted) {
      logEvent('tengu_tool_use_cancelled', {
        toolName: sanitizeToolNameForAnalytics(tool.name),
        toolUseID:
          toolUse.id as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        isMcp: tool.isMcp ?? false,

        queryChainId: toolUseContext.queryTracking
          ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        queryDepth: toolUseContext.queryTracking?.depth,
        ...(mcpServerType && {
          mcpServerType:
            mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        }),
        ...(mcpServerBaseUrl && {
          mcpServerBaseUrl:
            mcpServerBaseUrl as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        }),
        ...(requestId && {
          requestId:
            requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        }),
        ...mcpToolDetailsForAnalytics(
          tool.name,
          mcpServerType,
          mcpServerBaseUrl,
        ),
      })
      const content = createToolResultStopMessage(toolUse.id)
      content.content = withMemoryCorrectionHint(CANCEL_MESSAGE)
      yield {
        message: createUserMessage({
          content: [content],
          toolUseResult: CANCEL_MESSAGE,
          sourceToolAssistantUUID: assistantMessage.uuid,
        }),
      }
      return
    }

    for await (const update of streamedCheckPermissionsAndCallTool(
      tool,
      toolUse.id,
      toolInput,
      toolUseContext,
      canUseTool,
      assistantMessage,
      messageId,
      requestId,
      mcpServerType,
      mcpServerBaseUrl,
    )) {
      yield update
    }
  } catch (error) {
    // Official: a failed dispatch takes back a stopped result kept for the executor.
    toolUseContext.stoppedResultWait?.(toolUse.id)?.withdraw()
    // A tool.call dispatch rejects with the abort reason (e.g. 'user-cancel')
    // when the user interrupts; report it as a cancel, not a tool failure.
    const { signal } = toolUseContext.abortController
    if (signal.aborted && error === signal.reason) {
      const content = createToolResultStopMessage(toolUse.id)
      content.content = withMemoryCorrectionHint(CANCEL_MESSAGE)
      yield {
        message: createUserMessage({
          content: [content],
          toolUseResult: CANCEL_MESSAGE,
          sourceToolAssistantUUID: assistantMessage.uuid,
        }),
      }
      return
    }
    logError(error)
    const errorMessage = error instanceof Error ? error.message : String(error)
    const toolInfo = tool ? ` (${tool.name})` : ''
    const detailedError = `Error calling tool${toolInfo}: ${errorMessage}`

    yield {
      message: createUserMessage({
        content: [
          {
            type: 'tool_result',
            content: `<tool_use_error>${detailedError}</tool_use_error>`,
            is_error: true,
            tool_use_id: toolUse.id,
          },
        ],
        toolUseResult: detailedError,
        sourceToolAssistantUUID: assistantMessage.uuid,
      }),
    }
  }
}

function streamedCheckPermissionsAndCallTool(
  tool: Tool,
  toolUseID: string,
  input: Record<string, unknown>,
  toolUseContext: ToolUseContext,
  canUseTool: CanUseToolFn,
  assistantMessage: AssistantMessage,
  messageId: string,
  requestId: string | undefined,
  mcpServerType: McpServerType,
  mcpServerBaseUrl: ReturnType<typeof getLoggingSafeMcpBaseUrl>,
): AsyncIterable<MessageUpdateLazy> {
  // This is a bit of a hack to get progress events and final results
  // into a single async iterable.
  //
  // Ideally the progress reporting and tool call reporting would
  // be via separate mechanisms.
  const stream = new Stream<MessageUpdateLazy>()
  const ownedSnapshot = toolUseContext.modsSnapshot
    ? undefined
    : toolUseContext.mods?.capture({
        toolCatalog: () => createToolCatalogForContext(toolUseContext),
        toolHost: () => createModToolHost(toolUseContext, canUseTool),
        captureUsage: () =>
          captureModSessionUsage({
            ...toolUseContext,
            messages: [...toolUseContext.messages, assistantMessage],
          }),
      })
  const snapshot = toolUseContext.modsSnapshot ?? ownedSnapshot
  const context = snapshot
    ? { ...toolUseContext, modsSnapshot: snapshot }
    : toolUseContext
  const closeNotice = snapshot?.toolNotices?.open(toolUseID, toolUseContext.modSpawnedBy)
  const wrapped = snapshot !== undefined &&
    (snapshot.hasHooks('tool.call') || snapshot.hasHooks('tool.run', { tool: tool.name }) || toolUseContext.modToolCallResult !== undefined)
  const managedPass: ManagedPreToolUsePass = {}
  const core = (
    args: Record<string, unknown>,
    record?: ModToolExecutionRecord,
    signal?: AbortSignal,
  ) => {
    const abortController = createAbortController()
    const listeners = new Map<AbortSignal, () => void>()
    let abortedByParent = false
    for (const parent of new Set([context.abortController.signal, signal])) {
      if (!parent) continue
      const abort = () => {
        abortedByParent = true
        abortController.abort(parent.reason)
      }
      if (parent.aborted) abort()
      else {
        parent.addEventListener('abort', abort, { once: true })
        listeners.set(parent, abort)
      }
    }
    // An abort raised inside the tool run (permission dialog rejection via
    // cancelAndAbort) must end the turn, so bubble it to the caller's controller.
    abortController.signal.addEventListener(
      'abort',
      () => {
        if (!abortedByParent && !context.abortController.signal.aborted)
          context.abortController.abort(abortController.signal.reason)
      },
      { once: true },
    )
    return checkPermissionsAndCallTool(
      tool,
      toolUseID,
      args,
      { ...context, abortController },
      canUseTool,
      assistantMessage,
      messageId,
      requestId,
      mcpServerType,
      mcpServerBaseUrl,
      progress => {
        logEvent('tengu_tool_use_progress', {
          messageID:
            messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          toolName: sanitizeToolNameForAnalytics(tool.name),
          isMcp: tool.isMcp ?? false,

          queryChainId: toolUseContext.queryTracking
            ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          queryDepth: toolUseContext.queryTracking?.depth,
          ...(mcpServerType && {
            mcpServerType:
              mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          }),
          ...(mcpServerBaseUrl && {
            mcpServerBaseUrl:
              mcpServerBaseUrl as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          }),
          ...(requestId && {
            requestId:
              requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          }),
          ...mcpToolDetailsForAnalytics(
            tool.name,
            mcpServerType,
            mcpServerBaseUrl,
          ),
        })
        stream.enqueue({
          message: createProgressMessage({
            toolUseID: progress.toolUseID,
            parentToolUseID: progress.parentToolUseID ?? toolUseID,
            data: progress.data,
          }),
        })
      },
      record,
      wrapped ? managedPass : undefined,
    ).finally(() => {
      // Dispatch may finish before a non-cooperative tool. Keep cancellation
      // linked until the real execution, including its hooks, has settled.
      for (const [parent, abort] of listeners)
        parent.removeEventListener('abort', abort)
    })
  }
  const execution = (async () => {
    if (!wrapped) return core(input)
    const before: MessageUpdateLazy[] = []
    let args = input
    let stopped: string | undefined
    let deniedByHook = false
    for await (const result of runPreToolUseHooks(
      context,
      tool,
      args,
      toolUseID,
      messageId,
      requestId,
      mcpServerType,
      mcpServerBaseUrl,
      'managed',
      managedPass,
    )) {
      if (result.type === 'message' || result.type === 'additionalContext') {
        if (result.message.message.type === 'progress')
          stream.enqueue(result.message)
        else before.push(result.message)
      } else if (result.type === 'hookPermissionResult') {
        if (result.hookPermissionResult.behavior === 'deny') {
          stopped = result.hookPermissionResult.message
          deniedByHook = true
        } else if ('updatedInput' in result.hookPermissionResult)
          args = result.hookPermissionResult.updatedInput ?? args
      } else if (result.type === 'hookUpdatedInput') args = result.updatedInput
      // A continue:false stop is not a refusal: core reuses this pass, runs
      // the call and ends the turn after it, like 2.1.311.
      else if (result.type === 'stop')
        stopped ??= 'Execution stopped by PreToolUse hook'
    }
    if (stopped !== undefined)
      return [
        ...before,
        {
          message: createUserMessage({
            content: [{
              type: 'tool_result',
              tool_use_id: toolUseID,
              is_error: true,
              content: stopped,
            }],
            toolUseResult: `Error: ${stopped}`,
            toolDenialKind: deniedByHook ? 'permission-rule' : undefined,
            sourceToolAssistantUUID: assistantMessage.uuid,
          }),
        },
      ]
    context.abortController.signal.throwIfAborted()
    // Deliver outer diagnostics once. Reused passes retain decisions/provenance,
    // but their context was already delivered here.
    if (managedPass.result)
      managedPass.result = { ...managedPass.result, additionalContext: undefined }
    const results = await runModToolCall({
      snapshot: snapshot!,
      tool,
      toolUseID,
      input: args,
      toolUseContext: context,
      assistantMessage,
      core,
      review: async (reviewInput, output, addedContext) => {
        const messages: MessageUpdateLazy[] = []
        for await (const result of runPostToolUseHooks(
          stoppedHookContext(context, toolUseID),
          tool,
          toolUseID,
          messageId,
          reviewInput,
          output,
          requestId,
          mcpServerType,
          mcpServerBaseUrl,
          'managed',
        )) {
          if ('updatedToolOutput' in result) {
            const replacement = result.updatedToolOutput
            let invalid: string | undefined
            if (!isMcpTool(tool)) {
              const validation = tool.outputSchema?.safeParse(replacement)
              if (validation && !validation.success)
                invalid = validation.error.message
              else {
                try {
                  if (
                    tool.mapToolResultToToolResultBlockParam(
                      replacement,
                      toolUseID,
                    ) === undefined
                  )
                    throw new Error('mapper returned undefined')
                } catch (error) {
                  invalid = formatError(error)
                }
              }
            }
            if (invalid === undefined) output = replacement
            else {
              logForDebugging(
                `PostToolUse hook returned updatedToolOutput that does not match ${tool.name}'s output shape: ${invalid}`,
                { level: 'error' },
              )
              messages.push({
                message: createAttachmentMessage({
                  type: 'hook_error_during_execution',
                  content: `PostToolUse hook returned updatedToolOutput that does not match ${tool.name}'s output shape; using original output. ${invalid}`,
                  hookName: `PostToolUse:${tool.name}`,
                  toolUseID,
                  hookEvent: 'PostToolUse',
                }),
              })
            }
          } else if (result.message.type === 'progress') stream.enqueue(result)
          else messages.push(result)
        }
        // Additive Mod context is also an output surface, reviewed separately.
        if (addedContext.length) {
          for await (const result of runPostToolUseHooks(
            stoppedHookContext(context, toolUseID),
            tool,
            toolUseID,
            messageId,
            reviewInput,
            [...addedContext],
            requestId,
            mcpServerType,
            mcpServerBaseUrl,
            'managed',
          )) {
            if ('updatedToolOutput' in result) {
              const replacement = result.updatedToolOutput
              addedContext =
                typeof replacement === 'string'
                  ? [replacement]
                  : Array.isArray(replacement) &&
                      replacement.every(item => typeof item === 'string')
                    ? replacement
                    : []
            } else if (result.message.type === 'progress') stream.enqueue(result)
            else messages.push(result)
          }
          if (
            messages.some(
              update =>
                update.message.type === 'attachment' &&
                update.message.attachment.type === 'hook_stopped_continuation',
            )
          )
            addedContext = []
        }
        return { output, messages, context: addedContext }
      },
    })
    return [...before, ...results]
  })()
  execution
    .then(results => {
      for (const result of results) {
        stream.enqueue(result)
      }
    })
    .catch(error => {
      stream.error(error)
    })
    .finally(() => {
      closeNotice?.()
      ownedSnapshot?.release()
      stream.done()
    })
  if (!snapshot) return stream
  return (async function* () {
    try {
      yield* stream
    } finally {
      await execution
    }
  })()
}

/**
 * Appended to Zod errors when a deferred tool wasn't in the discovered-tool
 * set — re-runs the claude.ts schema-filter scan dispatch-time to detect the
 * mismatch. The raw Zod error ("expected array, got string") doesn't tell the
 * model to re-load the tool; this hint does. Null if the schema was sent.
 */
export function buildSchemaNotSentHint(
  tool: Tool,
  messages: Message[],
  tools: readonly { name: string }[],
): string | null {
  // Optimistic gating — reconstructing claude.ts's full useToolSearch
  // computation is fragile. These two gates prevent pointing at a ToolSearch
  // that isn't callable; occasional misfires (Haiku, tst-auto below threshold)
  // cost one extra round-trip on an already-failing path.
  if (!isToolSearchEnabledOptimistic()) return null
  if (!isToolSearchToolAvailable(tools)) return null
  if (!isDeferredTool(tool)) return null
  const discovered = extractDiscoveredToolNames(messages)
  if (discovered.has(tool.name)) return null
  return (
    `\n\nThis tool's schema was not sent to the API — it was not in the discovered-tool set derived from message history. ` +
    `Without the schema in your prompt, typed parameters (arrays, numbers, booleans) get emitted as strings and the client-side parser rejects them. ` +
    `Load the tool first: call ${TOOL_SEARCH_TOOL_NAME} with query "select:${tool.name}", then retry this call.`
  )
}

/**
 * Appended to an MCP tool's own error when the model called the tool without
 * having seen its schema: the error may be about the input, and the model has
 * nothing to correct it against. Null if the schema was sent.
 */
export function buildInputSchemaNotInPromptHint(
  tool: Tool,
  messages: Message[],
  tools: readonly { name: string }[],
): string | null {
  if (tool.inputJSONSchema === undefined) return null
  if (!isToolSearchEnabledOptimistic()) return null
  if (!isToolSearchToolAvailable(tools)) return null
  if (!isDeferredTool(tool)) return null
  if (extractDiscoveredToolNames(messages).has(tool.name)) return null
  const loadTool = `call ${TOOL_SEARCH_TOOL_NAME} with query "select:${tool.name}" to load the tool, then call it again.`
  // Say it once per tool: a repeat means the hint did not help.
  const alreadyHinted = messages.some(
    message =>
      message.type === 'user' &&
      Array.isArray(message.message.content) &&
      message.message.content.some(
        block =>
          block.type === 'tool_result' &&
          typeof block.content === 'string' &&
          block.content.endsWith(loadTool),
      ),
  )
  if (alreadyHinted) return null
  const notInPrompt = `\n\nThis tool's input schema was not in your prompt when you called it. `
  const schema = jsonStringify(tool.inputJSONSchema)
  if (schema.length > 10_000) {
    return `${notInPrompt}If the error above is about the input, ${loadTool}`
  }
  return (
    `${notInPrompt}The input schema is: ${schema}\n` +
    `If your input does not match this schema, correct it and call the tool again. If it matches, the error above has another cause. If the corrected call fails the same way, ${loadTool}`
  )
}

async function checkPermissionsAndCallTool(
  tool: Tool,
  toolUseID: string,
  input: Record<string, unknown>,
  toolUseContext: ToolUseContext,
  canUseTool: CanUseToolFn,
  assistantMessage: AssistantMessage,
  messageId: string,
  requestId: string | undefined,
  mcpServerType: McpServerType,
  mcpServerBaseUrl: ReturnType<typeof getLoggingSafeMcpBaseUrl>,
  onToolProgress: (
    progress: ToolProgress<ToolProgressData> | ProgressMessage<HookProgress>,
  ) => void,
  executionRecord?: ModToolExecutionRecord,
  managedPass?: ManagedPreToolUsePass,
): Promise<MessageUpdateLazy[]> {
  // Validate input types with zod (surprisingly, the model is not great at generating valid input)
  const coerced = tool.coerceInput?.(input) ?? null
  const candidateInput = coerced?.input ?? input
  const parsedInput =
    managedPass?.result?.updatedInput !== undefined && !tool.isMcp
      ? stripUnrecognizedSchemaKeys(tool.inputSchema, candidateInput).parsed
      : tool.inputSchema.safeParse(candidateInput)
  if (!parsedInput.success) {
    let errorContent = formatZodValidationError(tool.name, parsedInput.error)

    // A REPL script cannot call ToolSearch, so the hint would mislead it.
    const schemaHint = toolUseContext.replScriptCall
      ? null
      : buildSchemaNotSentHint(
          tool,
          toolUseContext.messages,
          toolUseContext.options.tools,
        )
    if (schemaHint) {
      logEvent('tengu_deferred_tool_schema_not_sent', {
        toolName: sanitizeToolNameForAnalytics(tool.name),
        isMcp: tool.isMcp ?? false,
      })
      errorContent += schemaHint
    }

    logForDebugging(
      `${tool.name} tool input error: ${errorContent.slice(0, 200)}`,
    )
    logEvent('tengu_tool_use_error', {
      error:
        'InputValidationError' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      errorDetails: errorContent.slice(
        0,
        2000,
      ) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      messageID:
        messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      toolName: sanitizeToolNameForAnalytics(tool.name),
      isMcp: tool.isMcp ?? false,

      queryChainId: toolUseContext.queryTracking
        ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      queryDepth: toolUseContext.queryTracking?.depth,
      ...(mcpServerType && {
        mcpServerType:
          mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(mcpServerBaseUrl && {
        mcpServerBaseUrl:
          mcpServerBaseUrl as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(requestId && {
        requestId:
          requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...mcpToolDetailsForAnalytics(tool.name, mcpServerType, mcpServerBaseUrl),
    })
    return [
      {
        message: createUserMessage({
          content: [
            {
              type: 'tool_result',
              content: `<tool_use_error>InputValidationError: ${errorContent}</tool_use_error>`,
              is_error: true,
              tool_use_id: toolUseID,
            },
          ],
          toolUseResult: `InputValidationError: ${parsedInput.error.message}`,
          sourceToolAssistantUUID: assistantMessage.uuid,
        }),
      },
    ]
  }

  // Validate input values. Each tool has its own validation logic
  const isValidCall = await tool.validateInput?.(
    parsedInput.data,
    toolUseContext,
  )
  if (isValidCall?.result === false) {
    logForDebugging(
      `${tool.name} tool validation error: ${isValidCall.message?.slice(0, 200)}`,
    )
    logEvent('tengu_tool_use_error', {
      messageID:
        messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      toolName: sanitizeToolNameForAnalytics(tool.name),
      error:
        isValidCall.message as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      errorCode: isValidCall.errorCode,
      isMcp: tool.isMcp ?? false,

      queryChainId: toolUseContext.queryTracking
        ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      queryDepth: toolUseContext.queryTracking?.depth,
      ...(mcpServerType && {
        mcpServerType:
          mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(mcpServerBaseUrl && {
        mcpServerBaseUrl:
          mcpServerBaseUrl as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(requestId && {
        requestId:
          requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...mcpToolDetailsForAnalytics(tool.name, mcpServerType, mcpServerBaseUrl),
    })
    return [
      {
        message: createUserMessage({
          content: [
            {
              type: 'tool_result',
              content: `<tool_use_error>${isValidCall.message}</tool_use_error>`,
              is_error: true,
              tool_use_id: toolUseID,
            },
          ],
          toolUseResult: `Error: ${isValidCall.message}`,
          sourceToolAssistantUUID: assistantMessage.uuid,
          toolDenialKind: isValidCall.deniedByPermissionRule ? 'permission-rule' : undefined,
        }),
      },
    ]
  }
  // Speculatively start the bash allow classifier check early so it runs in
  // parallel with pre-tool hooks, deny/ask classifiers, and permission dialog
  // setup. The UI indicator (setClassifierChecking) is NOT set here — it's
  // set in interactiveHandler.ts only when the permission check returns `ask`
  // with a pendingClassifierCheck. This avoids flashing "classifier running"
  // for commands that auto-allow via prefix rules.
  if (
    tool.name === BASH_TOOL_NAME &&
    parsedInput.data &&
    'command' in parsedInput.data
  ) {
    const appState = toolUseContext.getAppState()
    startSpeculativeClassifierCheck(
      (parsedInput.data as BashToolInput).command,
      appState.toolPermissionContext,
      toolUseContext.abortController.signal,
      toolUseContext.options.isNonInteractiveSession,
    )
  }

  const resultingMessages = []

  // Defense-in-depth: strip _simulatedSedEdit from model-provided Bash input.
  // This field is internal-only — it must only be injected by the permission
  // system (SedEditPermissionRequest) after user approval. If the model supplies
  // it, the schema's strictObject should already reject it, but we strip here
  // as a safeguard against future regressions.
  let processedInput = parsedInput.data
  if (
    tool.name === BASH_TOOL_NAME &&
    processedInput &&
    typeof processedInput === 'object' &&
    '_simulatedSedEdit' in processedInput
  ) {
    const { _simulatedSedEdit: _, ...rest } =
      processedInput as typeof processedInput & {
        _simulatedSedEdit: unknown
      }
    processedInput = rest as typeof processedInput
  }

  // Backfill legacy/derived fields on a shallow clone so hooks/canUseTool see
  // them without affecting tool.call(). SendMessageTool adds fields; file
  // tools overwrite file_path with expandPath — that mutation must not reach
  // call() because tool results embed the input path verbatim (e.g. "File
  // created successfully at: {path}"), and changing it alters the serialized
  // transcript and VCR fixture hashes. If a hook/permission later returns a
  // fresh updatedInput, callInput converges on it below — that replacement
  // is intentional and should reach call().
  let callInput = processedInput
  const backfilledClone =
    tool.backfillObservableInput &&
    typeof processedInput === 'object' &&
    processedInput !== null
      ? ({ ...processedInput } as typeof processedInput)
      : null
  if (backfilledClone) {
    tool.backfillObservableInput!(backfilledClone as Record<string, unknown>)
    processedInput = backfilledClone
    if (managedPass?.result !== undefined) {
      const { tool: _tool, tool_use_id: _id, ...backfilledInput } = backfilledClone
      managedPass.equivalentInputs = [{
        ...backfilledInput,
        tool: tool.name,
        tool_use_id: toolUseID,
      }]
    }
  }

  let shouldPreventContinuation = false
  let stopReason: string | undefined
  let hookPermissionResult: PermissionResult | undefined
  const preToolHookInfos: StopHookInfo[] = []
  const preToolHookStart = Date.now()
  for await (const result of runPreToolUseHooks(
    toolUseContext,
    tool,
    processedInput,
    toolUseID,
    assistantMessage.message.id,
    requestId,
    mcpServerType,
    mcpServerBaseUrl,
    'all',
    managedPass,
  )) {
    switch (result.type) {
      case 'message':
        if (result.message.message.type === 'progress') {
          onToolProgress(result.message.message)
        } else {
          resultingMessages.push(result.message)
          const att = result.message.message.attachment
          if (
            att &&
            // @ts-ignore - recovered code
            'command' in att &&
            att.command !== undefined &&
            'durationMs' in att &&
            att.durationMs !== undefined
          ) {
            preToolHookInfos.push({
              // @ts-ignore - recovered code
              command: att.command,
              durationMs: att.durationMs,
            })
          }
        }
        break
      case 'hookPermissionResult':
        hookPermissionResult = result.hookPermissionResult
        break
      case 'hookUpdatedInput':
        // Hook provided updatedInput without making a permission decision (passthrough)
        // Update processedInput so it's used in the normal permission flow
        processedInput = result.updatedInput
        break
      case 'preventContinuation':
        shouldPreventContinuation = result.shouldPreventContinuation
        break
      case 'stopReason':
        stopReason = result.stopReason
        break
      case 'additionalContext':
        resultingMessages.push(result.message)
        break
      case 'defer': {
        if (!toolUseContext.options.isNonInteractiveSession) {
          logForDebugging(
            `Hook ${result.hookName} returned permissionDecision=defer in interactive mode; ignoring (defer is print-mode only)`,
            { level: 'warn' },
          )
          break
        }
        const batchSize = Array.isArray(assistantMessage.message.content)
          ? assistantMessage.message.content.filter(
              block => block.type === 'tool_use',
            ).length
          : 1
        if (batchSize > 1) {
          logForDebugging(
            `Hook ${result.hookName} returned permissionDecision=defer but ${batchSize} tool calls are in this batch; ignoring (defer is solo-only — siblings would be orphaned on resume)`,
            { level: 'warn' },
          )
          break
        }
        getStatsStore()?.observe(
          'pre_tool_hook_duration_ms',
          Date.now() - preToolHookStart,
        )
        // No tool_result: the call stays open in the transcript, and
        // `-p --resume` finds this marker and runs it through PreToolUse again.
        resultingMessages.push({
          message: createAttachmentMessage({
            type: 'hook_deferred_tool',
            toolUseID,
            toolName: tool.name,
            toolInput: processedInput as Record<string, unknown>,
            hookName: result.hookName,
            hookEvent: 'PreToolUse',
            permissionMode:
              toolUseContext.getAppState().toolPermissionContext.mode,
          }),
        })
        return resultingMessages
      }
      case 'stop':
        getStatsStore()?.observe(
          'pre_tool_hook_duration_ms',
          Date.now() - preToolHookStart,
        )
        resultingMessages.push({
          message: createUserMessage({
            content: [
              {
                ...createToolResultStopMessage(toolUseID),
                ...(result.stopReason && { content: result.stopReason }),
              },
            ],
            toolUseResult: `Error: ${result.stopReason ?? stopReason}`,
            sourceToolAssistantUUID: assistantMessage.uuid,
          }),
        })
        return resultingMessages
    }
  }
  const preToolHookDurationMs = Date.now() - preToolHookStart
  getStatsStore()?.observe('pre_tool_hook_duration_ms', preToolHookDurationMs)
  if (preToolHookDurationMs >= SLOW_PHASE_LOG_THRESHOLD_MS) {
    logForDebugging(
      `Slow PreToolUse hooks: ${preToolHookDurationMs}ms for ${tool.name} (${preToolHookInfos.length} hooks)`,
      { level: 'info' },
    )
  }

  // Emit PreToolUse summary immediately so it's visible while the tool executes.
  // Use wall-clock time (not sum of individual durations) since hooks run in parallel.
  if (isAnt() && preToolHookInfos.length > 0) {
    if (preToolHookDurationMs > HOOK_TIMING_DISPLAY_THRESHOLD_MS) {
      resultingMessages.push({
        message: createStopHookSummaryMessage(
          preToolHookInfos.length,
          preToolHookInfos,
          [],
          false,
          undefined,
          false,
          // @ts-ignore - recovered code
          'suggestion',
          undefined,
          'PreToolUse',
          preToolHookDurationMs,
        ),
      })
    }
  }

  const toolAttributes: Record<string, string | number | boolean> = {}
  if (processedInput && typeof processedInput === 'object') {
    if (tool.name === FILE_READ_TOOL_NAME && 'file_path' in processedInput) {
      toolAttributes.file_path = String(processedInput.file_path)
    } else if (
      (tool.name === FILE_EDIT_TOOL_NAME ||
        tool.name === FILE_WRITE_TOOL_NAME) &&
      'file_path' in processedInput
    ) {
      toolAttributes.file_path = String(processedInput.file_path)
    } else if (tool.name === BASH_TOOL_NAME && 'command' in processedInput) {
      const bashInput = processedInput as BashToolInput
      toolAttributes.full_command = bashInput.command
    }
  }

  startToolSpan(
    tool.name,
    toolAttributes,
    isBetaTracingEnabled() ? jsonStringify(processedInput) : undefined,
  )
  startToolBlockedOnUserSpan()

  // Check whether we have permission to use the tool,
  // and ask the user for permission if we don't
  const permissionMode = toolUseContext.getAppState().toolPermissionContext.mode
  const permissionStart = Date.now()

  const resolved = await resolveHookPermissionDecision(
    hookPermissionResult,
    tool,
    processedInput,
    toolUseContext,
    canUseTool,
    assistantMessage,
    toolUseID,
  )
  const permissionDecision = resolved.decision
  processedInput = resolved.input
  const permissionDecisionMeta = toolPermissionDecisionMeta(
    permissionDecision,
    toolUseContext.toolDecisions?.get(toolUseID)?.source,
    toolUseContext.abortController.signal.aborted,
  )
  const permissionDurationMs = Date.now() - permissionStart
  // In auto mode, canUseTool awaits the classifier (side_query) — if that's
  // slow the collapsed view shows "Running…" with no (Ns) tick since
  // bash_progress hasn't started yet. Auto-only: in default mode this timer
  // includes interactive-dialog wait (user think time), which is just noise.
  if (
    permissionDurationMs >= SLOW_PHASE_LOG_THRESHOLD_MS &&
    permissionMode === 'auto'
  ) {
    logForDebugging(
      `Slow permission decision: ${permissionDurationMs}ms for ${tool.name} ` +
        `(mode=${permissionMode}, behavior=${permissionDecision.behavior})`,
      { level: 'info' },
    )
  }

  // Emit tool_decision OTel event and code-edit counter if the interactive
  // permission path didn't already log it (headless mode bypasses permission
  // logging, so we need to emit both the generic event and the code-edit
  // counter here)
  if (
    permissionDecision.behavior !== 'ask' &&
    !toolUseContext.toolDecisions?.has(toolUseID)
  ) {
    const decision =
      permissionDecision.behavior === 'allow' ? 'accept' : 'reject'
    const source = decisionReasonToOTelSource(
      permissionDecision.decisionReason,
      permissionDecision.behavior,
    )
    void logOTelEvent('tool_decision', {
      decision,
      source,
      tool_name: sanitizeToolNameForAnalytics(tool.name),
      ...(source === 'config' &&
        classifierVerdictAttributes(
          decision,
          permissionDecision.decisionReason,
        )),
      permission_mode: permissionMode,
    })

    // Increment code-edit tool decision counter for headless mode
    if (isCodeEditingTool(tool.name)) {
      void buildCodeEditToolAttributes(
        tool,
        processedInput,
        decision,
        source,
      ).then(attributes => getCodeEditToolDecisionCounter()?.add(1, attributes))
    }
  }

  // Add message if permission was granted/denied by PermissionRequest hook
  if (
    permissionDecision.decisionReason?.type === 'hook' &&
    permissionDecision.decisionReason.hookName === 'PermissionRequest' &&
    permissionDecision.behavior !== 'ask'
  ) {
    resultingMessages.push({
      message: createAttachmentMessage({
        type: 'hook_permission_decision',
        decision: permissionDecision.behavior,
        toolUseID,
        hookEvent: 'PermissionRequest',
      }),
    })
  }

  if (permissionDecision.behavior !== 'allow') {
    logForDebugging(`${tool.name} tool permission denied`)
    const decisionInfo = toolUseContext.toolDecisions?.get(toolUseID)
    endToolBlockedOnUserSpan('reject', decisionInfo?.source || 'unknown')
    endToolSpan()

    logEvent('tengu_tool_use_can_use_tool_rejected', {
      messageID:
        messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      toolName: sanitizeToolNameForAnalytics(tool.name),

      queryChainId: toolUseContext.queryTracking
        ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      queryDepth: toolUseContext.queryTracking?.depth,
      ...(mcpServerType && {
        mcpServerType:
          mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(mcpServerBaseUrl && {
        mcpServerBaseUrl:
          mcpServerBaseUrl as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(requestId && {
        requestId:
          requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...mcpToolDetailsForAnalytics(tool.name, mcpServerType, mcpServerBaseUrl),
    })
    let errorMessage = permissionDecision.message
    // Only use generic "Execution stopped" message if we don't have a detailed hook message
    if (shouldPreventContinuation && !errorMessage) {
      errorMessage = `Execution stopped by PreToolUse hook${stopReason ? `: ${stopReason}` : ''}`
    }

    // Build top-level content: tool_result (text-only for is_error compatibility) + images alongside
    const messageContent: ContentBlockParam[] = [
      {
        type: 'tool_result',
        content: errorMessage,
        is_error: true,
        tool_use_id: toolUseID,
      },
    ]

    // Add image blocks at top level (not inside tool_result, which rejects non-text with is_error)
    const rejectContentBlocks =
      permissionDecision.behavior === 'ask'
        ? permissionDecision.contentBlocks
        : undefined
    if (rejectContentBlocks?.length) {
      messageContent.push(...rejectContentBlocks)
    }

    // Generate sequential imagePasteIds so each image renders with a distinct label
    let rejectImageIds: number[] | undefined
    if (rejectContentBlocks?.length) {
      const imageCount = count(
        rejectContentBlocks,
        (b: ContentBlockParam) => b.type === 'image',
      )
      if (imageCount > 0) {
        const startId = getNextImagePasteId(toolUseContext.messages)
        rejectImageIds = Array.from(
          { length: imageCount },
          (_, i) => startId + i,
        )
      }
    }

    resultingMessages.push({
      message: createUserMessage({
        content: messageContent,
        imagePasteIds: rejectImageIds,
        toolUseResult: `Error: ${errorMessage}`,
        toolDenialKind: toolDenialKindFor(permissionDecision),
        userFeedback:
          permissionDecision.behavior === 'ask'
            ? permissionDecision.userFeedback
            : undefined,
        permissionDecision: permissionDecisionMeta,
        sourceToolAssistantUUID: assistantMessage.uuid,
      }),
    })

    // Run PermissionDenied hooks for auto mode classifier denials.
    // If a hook returns {retry: true}, tell the model it may retry.
    if (
      feature('TRANSCRIPT_CLASSIFIER') &&
      permissionDecision.decisionReason?.type === 'classifier' &&
      permissionDecision.decisionReason.classifier === 'auto-mode'
    ) {
      let hookSaysRetry = false
      for await (const result of executePermissionDeniedHooks(
        tool.name,
        toolUseID,
        processedInput,
        permissionDecision.decisionReason.reason ?? 'Permission denied',
        toolUseContext,
        permissionMode,
        toolUseContext.abortController.signal,
      )) {
        if (result.retry) hookSaysRetry = true
      }
      if (hookSaysRetry) {
        resultingMessages.push({
          message: createUserMessage({
            content:
              'The PermissionDenied hook indicated this command is now approved. You may retry it if you would like.',
            isMeta: true,
          }),
        })
      }
    }

    // A PreToolUse continue:false still ends the turn when the call is refused.
    if (shouldPreventContinuation) {
      resultingMessages.push({
        message: createAttachmentMessage({
          type: 'hook_stopped_continuation',
          message: stopReason || 'Execution stopped by hook',
          hookName: `PreToolUse:${tool.name}`,
          toolUseID: toolUseID,
          hookEvent: 'PreToolUse',
        }),
      })
    }

    return resultingMessages
  }
  logEvent('tengu_tool_use_can_use_tool_allowed', {
    messageID:
      messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    toolName: sanitizeToolNameForAnalytics(tool.name),

    queryChainId: toolUseContext.queryTracking
      ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    queryDepth: toolUseContext.queryTracking?.depth,
    ...(mcpServerType && {
      mcpServerType:
        mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    }),
    ...(mcpServerBaseUrl && {
      mcpServerBaseUrl:
        mcpServerBaseUrl as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    }),
    ...(requestId && {
      requestId:
        requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    }),
    ...mcpToolDetailsForAnalytics(tool.name, mcpServerType, mcpServerBaseUrl),
  })

  // Use the updated input from permissions if provided
  // (Don't overwrite if undefined - processedInput may have been modified by passthrough hooks)
  // An empty object keeps the current input; anything else must satisfy the
  // tool schema, since it comes from an SDK host, hook or permission tool.
  if (
    permissionDecision.updatedInput !== undefined &&
    Object.keys(permissionDecision.updatedInput).length > 0
  ) {
    const { parsed: parsedUpdate, stripped: strippedUpdate } =
      stripUnrecognizedSchemaKeys(
        tool.inputSchema,
        permissionDecision.updatedInput,
      )
    const issues = parsedUpdate.success
      ? []
      : parsedUpdate.error.issues.filter(
          issue => issue.code !== 'unrecognized_keys',
        )
    if (issues.length > 0) {
      const errorContent = `The permission handler returned updatedInput for ${tool.name} that failed schema validation: ${formatZodValidationError(tool.name, new ZodError(issues))}\nThis is a configuration issue in your canUseTool callback, PermissionRequest hook, or permission-prompt tool — updatedInput must satisfy the tool's input schema. The tool input from the model was valid.`
      logForDebugging(
        `Permission handler updatedInput for ${tool.name} failed schema validation (${issues.map(issue => issue.code).join(',')})`,
        { level: 'warn' },
      )
      const decisionInfo = toolUseContext.toolDecisions?.get(toolUseID)
      endToolBlockedOnUserSpan(
        decisionInfo?.decision || 'unknown',
        decisionInfo?.source || 'unknown',
      )
      endToolSpan()
      resultingMessages.push({
        message: createUserMessage({
          content: [
            {
              type: 'tool_result',
              content: `<tool_use_error>${errorContent}</tool_use_error>`,
              is_error: true,
              tool_use_id: toolUseID,
            },
          ],
          toolUseResult: `InputValidationError: permission handler updatedInput failed schema for ${tool.name}`,
          permissionDecision: permissionDecisionMeta,
          sourceToolAssistantUUID: assistantMessage.uuid,
        }),
      })
      return resultingMessages
    }
    processedInput = parsedUpdate.success
      ? (parsedUpdate.data as Record<string, unknown>)
      : strippedUpdate
  }

  // Prepare tool parameters for logging in tool_result event.
  // Gated by OTEL_LOG_TOOL_DETAILS — tool parameters can contain sensitive
  // content (bash commands, MCP server names, etc.) so they're opt-in only.
  const telemetryToolInput = extractToolInputForTelemetry(processedInput)
  let toolParameters: Record<string, unknown> = {}
  if (isToolDetailsLoggingEnabled()) {
    if (tool.name === BASH_TOOL_NAME && 'command' in processedInput) {
      const bashInput = processedInput as BashToolInput
      const commandParts = bashInput.command.trim().split(/\s+/)
      const bashCommand = commandParts[0] || ''

      toolParameters = {
        bash_command: bashCommand,
        full_command: bashInput.command,
        ...(bashInput.timeout !== undefined && {
          timeout: bashInput.timeout,
        }),
        ...(bashInput.description !== undefined && {
          description: bashInput.description,
        }),
        ...('dangerouslyDisableSandbox' in bashInput && {
          dangerouslyDisableSandbox: bashInput.dangerouslyDisableSandbox,
        }),
      }
    }

    const mcpDetails = extractMcpToolDetails(tool.name)
    if (mcpDetails) {
      toolParameters.mcp_server_name = mcpDetails.serverName
      toolParameters.mcp_tool_name = mcpDetails.mcpToolName
    }
    const skillName = extractSkillName(tool.name, processedInput)
    if (skillName) {
      toolParameters.skill_name = skillName
    }
  }

  const decisionInfo = toolUseContext.toolDecisions?.get(toolUseID)
  endToolBlockedOnUserSpan(
    decisionInfo?.decision || 'unknown',
    decisionInfo?.source || 'unknown',
  )
  startToolExecutionSpan()

  const startTime = Date.now()

  startSessionActivity('tool_exec')
  // If processedInput still points at the backfill clone, no hook/permission
  // replaced it — pass the pre-backfill callInput so call() sees the model's
  // original field values. Otherwise converge on the hook-supplied input.
  // Permission/hook flows may return a fresh object derived from the
  // backfilled clone (e.g. via inputSchema.parse). If its file_path matches
  // the backfill-expanded value, restore the model's original so the tool
  // result string embeds the path the model emitted — keeps transcript/VCR
  // hashes stable. Other hook modifications flow through unchanged.
  if (
    backfilledClone &&
    processedInput !== callInput &&
    typeof processedInput === 'object' &&
    processedInput !== null &&
    'file_path' in processedInput &&
    'file_path' in (callInput as Record<string, unknown>) &&
    (processedInput as Record<string, unknown>).file_path ===
      (backfilledClone as Record<string, unknown>).file_path
  ) {
    callInput = {
      ...processedInput,
      file_path: (callInput as Record<string, unknown>).file_path,
    } as typeof processedInput
  } else if (processedInput !== backfilledClone) {
    callInput = processedInput
  }
  try {
    if (executionRecord) {
      executionRecord.input = callInput
      if (tool.isReadOnly(callInput)) executionRecord.isReadOnly = true
    }
    const run = (abortController: AbortController) => {
      toolUseContext.onReplToolCall?.()
      return tool.call(
        callInput,
        {
          ...toolUseContext,
          onReplToolCall: undefined,
          abortController,
          // ToolSearch consumes description admission and Agent consumes
          // agent.offer dispatch admission. Other background/nested tools must not
          // retain an invocation snapshot past the executor's release.
          ...(toolUseContext.modsSnapshot &&
          tool.name !== TOOL_SEARCH_TOOL_NAME &&
          tool.name !== AGENT_TOOL_NAME &&
          tool.name !== 'SendMessage'
            ? { modsSnapshot: undefined }
            : {}),
          modToolCallResult: undefined,
          toolUseId: toolUseID,
          userModified: permissionDecision.userModified ?? false,
        },
        canUseTool,
        assistantMessage,
        progress => {
          onToolProgress({
            toolUseID: progress.toolUseID,
            data: progress.data,
          })
        },
      )
    }
    const snapshot = toolUseContext.modsSnapshot
    const result = snapshot?.hasHooks('tool.run', {tool:tool.name})
      ? await runAdmittedModTool(snapshot, tool, callInput, toolUseID, toolUseContext, executionRecord, run)
      : await run(toolUseContext.abortController)
    if (executionRecord) {
      executionRecord.hasResult = true
      executionRecord.result = result.data
    }
    const durationMs = Date.now() - startTime
    addToToolDuration(durationMs)
    // Official `isStoppedReplResult`: a REPL call the user stopped hands its
    // result to the executor waiting on it.
    const stoppedWait =
      toolUseContext.abortController.signal.aborted &&
      tool.name === REPL_TOOL_NAME &&
      (result.data as { stoppedBy?: unknown } | undefined)?.stoppedBy !== undefined
        ? toolUseContext.stoppedResultWait?.(toolUseID)
        : undefined

    // Log tool content/output as span event if enabled
    if (result.data && typeof result.data === 'object') {
      const contentAttributes: Record<string, string | number | boolean> = {}

      // Read tool: capture file_path and content
      if (tool.name === FILE_READ_TOOL_NAME && 'content' in result.data) {
        if ('file_path' in processedInput) {
          contentAttributes.file_path = String(processedInput.file_path)
        }
        contentAttributes.content = String(result.data.content)
      }

      // Edit/Write tools: capture file_path and diff
      if (
        (tool.name === FILE_EDIT_TOOL_NAME ||
          tool.name === FILE_WRITE_TOOL_NAME) &&
        'file_path' in processedInput
      ) {
        contentAttributes.file_path = String(processedInput.file_path)

        // For Edit, capture the actual changes made
        if (tool.name === FILE_EDIT_TOOL_NAME && 'diff' in result.data) {
          contentAttributes.diff = String(result.data.diff)
        }
        // For Write, capture the written content
        if (tool.name === FILE_WRITE_TOOL_NAME && 'content' in processedInput) {
          contentAttributes.content = String(processedInput.content)
        }
      }

      // Bash tool: capture command
      if (tool.name === BASH_TOOL_NAME && 'command' in processedInput) {
        const bashInput = processedInput as BashToolInput
        contentAttributes.bash_command = bashInput.command
        // Also capture output if available
        if ('output' in result.data) {
          contentAttributes.output = String(result.data.output)
        }
      }

      if (Object.keys(contentAttributes).length > 0) {
        addToolContentEvent('tool.output', contentAttributes)
      }
    }

    // Capture structured output from tool result if present
    if (typeof result === 'object' && 'structured_output' in result) {
      // Store the structured output in an attachment message
      resultingMessages.push({
        message: createAttachmentMessage({
          type: 'structured_output',
          data: result.structured_output,
        }),
      })
    }

    endToolExecutionSpan({ success: true })
    // Pass tool result for new_context logging
    const toolResultStr =
      result.data && typeof result.data === 'object'
        ? jsonStringify(result.data)
        : String(result.data ?? '')
    endToolSpan(toolResultStr)

    // Map the tool result to API format once and cache it. This block is reused
    // by addToolResult (skipping the remap) and measured here for analytics.
    const mappedToolResultBlock = tool.mapToolResultToToolResultBlockParam(
      result.data,
      toolUseID,
    )
    const mappedContent = mappedToolResultBlock.content
    const toolResultSizeBytes = !mappedContent
      ? 0
      : typeof mappedContent === 'string'
        ? mappedContent.length
        : jsonStringify(mappedContent).length

    // Extract file extension for file-related tools
    let fileExtension: ReturnType<typeof getFileExtensionForAnalytics>
    if (processedInput && typeof processedInput === 'object') {
      if (
        (tool.name === FILE_READ_TOOL_NAME ||
          tool.name === FILE_EDIT_TOOL_NAME ||
          tool.name === FILE_WRITE_TOOL_NAME) &&
        'file_path' in processedInput
      ) {
        fileExtension = getFileExtensionForAnalytics(
          String(processedInput.file_path),
        )
      } else if (
        tool.name === NOTEBOOK_EDIT_TOOL_NAME &&
        'notebook_path' in processedInput
      ) {
        fileExtension = getFileExtensionForAnalytics(
          String(processedInput.notebook_path),
        )
      } else if (tool.name === BASH_TOOL_NAME && 'command' in processedInput) {
        const bashInput = processedInput as BashToolInput
        fileExtension = getFileExtensionsFromBashCommand(
          bashInput.command,
          bashInput._simulatedSedEdit?.filePath,
        )
      }
    }

    logEvent('tengu_tool_use_success', {
      messageID:
        messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      toolName: sanitizeToolNameForAnalytics(tool.name),
      isMcp: tool.isMcp ?? false,
      durationMs,
      preToolHookDurationMs,
      toolResultSizeBytes,
      ...(fileExtension !== undefined && { fileExtension }),

      queryChainId: toolUseContext.queryTracking
        ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      queryDepth: toolUseContext.queryTracking?.depth,
      ...(mcpServerType && {
        mcpServerType:
          mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(mcpServerBaseUrl && {
        mcpServerBaseUrl:
          mcpServerBaseUrl as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...(requestId && {
        requestId:
          requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }),
      ...mcpToolDetailsForAnalytics(tool.name, mcpServerType, mcpServerBaseUrl),
    })

    // Enrich tool parameters with git commit ID from successful git commit output
    if (
      isToolDetailsLoggingEnabled() &&
      (tool.name === BASH_TOOL_NAME || tool.name === POWERSHELL_TOOL_NAME) &&
      'command' in processedInput &&
      typeof processedInput.command === 'string' &&
      processedInput.command.match(/\bgit\s+commit\b/) &&
      result.data &&
      typeof result.data === 'object' &&
      'stdout' in result.data
    ) {
      const gitCommitId = parseGitCommitId(String(result.data.stdout))
      if (gitCommitId) {
        toolParameters.git_commit_id = gitCommitId
      }
    }

    // Log tool result event for OTLP with tool parameters and decision context
    const mcpServerScope = isMcpTool(tool)
      ? getMcpServerScopeFromTool(tool)
      : null

    void logOTelEvent('tool_result', {
      tool_name: sanitizeToolNameForAnalytics(tool.name),
      success: 'true',
      duration_ms: String(durationMs),
      ...(Object.keys(toolParameters).length > 0 && {
        tool_parameters: jsonStringify(toolParameters),
      }),
      ...(telemetryToolInput && { tool_input: telemetryToolInput }),
      tool_result_size_bytes: String(toolResultSizeBytes),
      ...(decisionInfo && {
        decision_source: decisionInfo.source,
        decision_type: decisionInfo.decision,
      }),
      ...(mcpServerScope && { mcp_server_scope: mcpServerScope }),
    })

    // Run PostToolUse hooks
    let toolOutput = result.data
    let toolOutputWasUpdated = false
    const hookResults = []
    const toolContextModifier = result.contextModifier
    const mcpMeta = result.mcpMeta

    async function addToolResult(
      toolUseResult: unknown,
      preMappedBlock?: ToolResultBlockParam,
    ) {
      // Use the pre-mapped block when available (non-MCP tools where hooks
      // don't modify the output), otherwise map from scratch.
      // Mods choose the final result after this pipeline returns. Persisting a
      // discarded branch here would occupy the tool-use ID's write-once file.
      // A REPL script receives the value itself, so nothing is written to disk.
      const mappedBlock = executionRecord || toolUseContext.replScriptCall
        ? preMappedBlock ??
          tool.mapToolResultToToolResultBlockParam(toolUseResult, toolUseID)
        : preMappedBlock
          ? await processPreMappedToolResultBlock(
              preMappedBlock,
              tool.name,
              tool.maxResultSizeChars,
              tool.maxResultSizeCharsExplicit === true,
            )
          : await processToolResultBlock(tool, toolUseResult, toolUseID)

      // Like 2.1.311, a repaired input shape is explained after the result.
      const resultNote = coerced?.resultNote
      const toolResultBlock: ToolResultBlockParam =
        !resultNote || mappedBlock.is_error
          ? mappedBlock
          : {
              ...mappedBlock,
              content:
                typeof mappedBlock.content === 'string' ||
                mappedBlock.content === undefined
                  ? `${mappedBlock.content ?? ''}\n\n${resultNote}`
                  : [...mappedBlock.content, { type: 'text', text: resultNote }],
            }

      // Build content blocks - tool result first, then optional feedback
      const contentBlocks: ContentBlockParam[] = [toolResultBlock]
      // Add accept feedback if user provided feedback when approving
      // (acceptFeedback only exists on PermissionAllowDecision, which is guaranteed here)
      if (
        'acceptFeedback' in permissionDecision &&
        permissionDecision.acceptFeedback
      ) {
        contentBlocks.push({
          type: 'text',
          text: permissionDecision.acceptFeedback,
        })
      }

      // Add content blocks (e.g., pasted images) from the permission decision
      const allowContentBlocks =
        'contentBlocks' in permissionDecision
          ? permissionDecision.contentBlocks
          : undefined
      if (allowContentBlocks?.length) {
        contentBlocks.push(...allowContentBlocks)
      }

      // Generate sequential imagePasteIds so each image renders with a distinct label
      let allowImageIds: number[] | undefined
      if (allowContentBlocks?.length) {
        const imageCount = count(
          allowContentBlocks,
          (b: ContentBlockParam) => b.type === 'image',
        )
        if (imageCount > 0) {
          const startId = getNextImagePasteId(toolUseContext.messages)
          allowImageIds = Array.from(
            { length: imageCount },
            (_, i) => startId + i,
          )
        }
      }

      resultingMessages.push({
        message: createUserMessage({
          content: contentBlocks,
          imagePasteIds: allowImageIds,
          toolUseResult:
            toolUseContext.agentId && !toolUseContext.preserveToolUseResults
              ? undefined
              : toolUseResult,
          mcpMeta: toolUseContext.agentId ? undefined : mcpMeta,
          permissionDecision: permissionDecisionMeta,
          sourceToolAssistantUUID: assistantMessage.uuid,
        }),
        contextModifier: toolContextModifier
          ? {
              toolUseID: toolUseID,
              modifyContext: toolContextModifier,
            }
          : undefined,
      })
    }

    const postToolHookInfos: StopHookInfo[] = []
    const postToolHookStart = Date.now()
    for await (const hookResult of runPostToolUseHooks(
      stoppedWait
        ? { ...toolUseContext, abortController: stoppedWait.hookController }
        : toolUseContext,
      tool,
      toolUseID,
      assistantMessage.message.id,
      processedInput,
      toolOutput,
      requestId,
      mcpServerType,
      mcpServerBaseUrl,
      managedPass ? 'non-managed' : 'all',
      durationMs,
    )) {
      if ('updatedToolOutput' in hookResult) {
        toolOutput = hookResult.updatedToolOutput
        toolOutputWasUpdated = true
      } else {
        hookResults.push(hookResult)
        if (hookResult.message.type === 'attachment') {
          const att = hookResult.message.attachment
          if (
            // @ts-ignore - recovered code
            'command' in att &&
            att.command !== undefined &&
            'durationMs' in att &&
            att.durationMs !== undefined
          ) {
            postToolHookInfos.push({
              // @ts-ignore - recovered code
              command: att.command,
              durationMs: att.durationMs,
            })
          }
        }
      }
    }
    const postToolHookDurationMs = Date.now() - postToolHookStart
    if (postToolHookDurationMs >= SLOW_PHASE_LOG_THRESHOLD_MS) {
      logForDebugging(
        `Slow PostToolUse hooks: ${postToolHookDurationMs}ms for ${tool.name} (${postToolHookInfos.length} hooks)`,
        { level: 'info' },
      )
    }

    let finalMappedToolResultBlock = mappedToolResultBlock
    if (!isMcpTool(tool) && toolOutputWasUpdated) {
      const invalidOutput = (detail: string) => {
        logForDebugging(
          `PostToolUse hook returned updatedToolOutput that does not match ${tool.name}'s output shape: ${detail}`,
          { level: 'error' },
        )
        toolOutput = result.data
        hookResults.push({
          message: createAttachmentMessage({
            type: 'hook_error_during_execution',
            content: `PostToolUse hook returned updatedToolOutput that does not match ${tool.name}'s output shape; using original output. ${detail}`,
            hookName: `PostToolUse:${tool.name}`,
            toolUseID,
            hookEvent: 'PostToolUse',
          }),
        })
      }
      const validation = tool.outputSchema?.safeParse(toolOutput)
      if (validation && !validation.success) {
        invalidOutput(validation.error.message)
      } else {
        try {
          const mapped = tool.mapToolResultToToolResultBlockParam(
            toolOutput,
            toolUseID,
          )
          if (mapped === undefined)
            throw new Error('mapper returned undefined')
          finalMappedToolResultBlock = mapped
        } catch (error) {
          invalidOutput(formatError(error))
        }
      }
    }
    if (executionRecord) executionRecord.result = toolOutput
    await addToolResult(
      toolOutput,
      isMcpTool(tool) ? undefined : finalMappedToolResultBlock,
    )

    // Show PostToolUse hook timing inline below tool result when > 500ms.
    // Use wall-clock time (not sum of individual durations) since hooks run in parallel.
    if (isAnt() && postToolHookInfos.length > 0) {
      if (postToolHookDurationMs > HOOK_TIMING_DISPLAY_THRESHOLD_MS) {
        resultingMessages.push({
          message: createStopHookSummaryMessage(
            postToolHookInfos.length,
            postToolHookInfos,
            [],
            false,
            undefined,
            false,
            // @ts-ignore - recovered code
            'suggestion',
            undefined,
            'PostToolUse',
            postToolHookDurationMs,
          ),
        })
      }
    }

    // If the tool provided new messages, add them to the list to return.
    if (result.newMessages && result.newMessages.length > 0) {
      for (const message of result.newMessages) {
        resultingMessages.push({ message })
      }
    }
    // If hook indicated to prevent continuation after successful execution, yield a stop reason message
    if (shouldPreventContinuation) {
      resultingMessages.push({
        message: createAttachmentMessage({
          type: 'hook_stopped_continuation',
          message: stopReason || 'Execution stopped by hook',
          hookName: `PreToolUse:${tool.name}`,
          toolUseID: toolUseID,
          hookEvent: 'PreToolUse',
        }),
      })
    }

    // Yield the remaining hook results after the other messages are sent
    for (const hookResult of hookResults) {
      resultingMessages.push(hookResult)
    }
    // Official keeps with `afterResultCommitted` as the commit; no local tool
    // result has one, so there is nothing to run once it is sent.
    if (stoppedWait && !stoppedWait.hookController.signal.aborted)
      stoppedWait.keep(() => {})
    return resultingMessages
  } catch (error) {
    const durationMs = Date.now() - startTime
    addToToolDuration(durationMs)

    endToolExecutionSpan({
      success: false,
      error: errorMessage(error),
    })
    endToolSpan()

    // Handle MCP auth errors by updating the client status to 'needs-auth'
    // This updates the /mcp display to show the server needs re-authorization
    if (error instanceof McpAuthError) {
      toolUseContext.setAppState(prevState => {
        const serverName = error.serverName
        const existingClientIndex = prevState.mcp.clients.findIndex(
          c => c.name === serverName,
        )
        if (existingClientIndex === -1) {
          return prevState
        }
        const existingClient = prevState.mcp.clients[existingClientIndex]
        // Only update if client was connected (don't overwrite other states)
        if (!existingClient || existingClient.type !== 'connected') {
          return prevState
        }
        const updatedClients = [...prevState.mcp.clients]
        updatedClients[existingClientIndex] = {
          name: serverName,
          type: 'needs-auth' as const,
          config: existingClient.config,
        }
        return {
          ...prevState,
          mcp: {
            ...prevState.mcp,
            clients: updatedClients,
          },
        }
      })
    }

    if (!(error instanceof AbortError)) {
      const errorMsg = errorMessage(error)
      logForDebugging(
        `${tool.name} tool error (${durationMs}ms): ${errorMsg.slice(0, 200)}`,
      )
      if (!(error instanceof ShellError)) {
        logError(error)
      }
      logEvent('tengu_tool_use_error', {
        messageID:
          messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        toolName: sanitizeToolNameForAnalytics(tool.name),
        error: classifyToolError(
          error,
        ) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        isMcp: tool.isMcp ?? false,

        queryChainId: toolUseContext.queryTracking
          ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        queryDepth: toolUseContext.queryTracking?.depth,
        ...(mcpServerType && {
          mcpServerType:
            mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        }),
        ...(mcpServerBaseUrl && {
          mcpServerBaseUrl:
            mcpServerBaseUrl as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        }),
        ...(requestId && {
          requestId:
            requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        }),
        ...mcpToolDetailsForAnalytics(
          tool.name,
          mcpServerType,
          mcpServerBaseUrl,
        ),
      })
      // Log tool result error event for OTLP with tool parameters and decision context
      const mcpServerScope = isMcpTool(tool)
        ? getMcpServerScopeFromTool(tool)
        : null

      void logOTelEvent('tool_result', {
        tool_name: sanitizeToolNameForAnalytics(tool.name),
        use_id: toolUseID,
        success: 'false',
        duration_ms: String(durationMs),
        error: errorMessage(error),
        ...(Object.keys(toolParameters).length > 0 && {
          tool_parameters: jsonStringify(toolParameters),
        }),
        ...(telemetryToolInput && { tool_input: telemetryToolInput }),
        ...(decisionInfo && {
          decision_source: decisionInfo.source,
          decision_type: decisionInfo.decision,
        }),
        ...(mcpServerScope && { mcp_server_scope: mcpServerScope }),
      })
    }
    const inputSchemaHint =
      error instanceof
        McpToolCallError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS &&
      !toolUseContext.replScriptCall
        ? buildInputSchemaNotInPromptHint(
            tool,
            toolUseContext.messages,
            toolUseContext.options.tools,
          )
        : null
    if (inputSchemaHint) {
      logEvent('tengu_deferred_tool_schema_not_sent', {
        toolName: sanitizeToolNameForAnalytics(tool.name),
        isMcp: tool.isMcp ?? false,
      })
    }
    const content = formatError(error)

    // Determine if this was a user interrupt
    const isInterrupt = error instanceof AbortError

    // Run PostToolUseFailure hooks
    const hookMessages: MessageUpdateLazy<
      AttachmentMessage | ProgressMessage<HookProgress>
    >[] = []
    for await (const hookResult of runPostToolUseFailureHooks(
      toolUseContext,
      tool,
      toolUseID,
      messageId,
      processedInput,
      content,
      isInterrupt,
      requestId,
      mcpServerType,
      mcpServerBaseUrl,
      'all',
      durationMs,
    )) {
      hookMessages.push(hookResult)
    }

    return [
      {
        message: createUserMessage({
          content: [
            {
              type: 'tool_result',
              content: content + (inputSchemaHint ?? ''),
              is_error: true,
              tool_use_id: toolUseID,
            },
          ],
          toolUseResult: `Error: ${content}`,
          mcpMeta: toolUseContext.agentId
            ? undefined
            : error instanceof
                McpToolCallError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
              ? error.mcpMeta
              : undefined,
          toolDenialKind: isInterrupt ? 'interrupted' : undefined,
          permissionDecision: permissionDecisionMeta,
          sourceToolAssistantUUID: assistantMessage.uuid,
        }),
      },
      ...hookMessages,
    ]
  } finally {
    stopSessionActivity('tool_exec')
    // Clean up decision info after logging
    if (decisionInfo) {
      toolUseContext.toolDecisions?.delete(toolUseID)
    }
  }
}
