import { randomUUID } from 'crypto'
import type { Dispatch, SetStateAction } from 'react'
import type { ToolUseConfirm } from '../components/permissions/PermissionRequest.js'
import type { SDKMessage } from '../entrypoints/agentSdkTypes.js'
import type { SDKControlPermissionRequest } from '../entrypoints/sdk/controlTypes.js'
import type { RemotePermissionResponse } from './RemoteSessionManager.js'
import { findToolByName, type Tool } from '../Tool.js'
import { AskUserQuestionTool } from '../tools/AskUserQuestionTool/AskUserQuestionTool.js'
import { BashTool } from '../tools/BashTool/BashTool.js'
import { EnterPlanModeTool } from '../tools/EnterPlanModeTool/EnterPlanModeTool.js'
import { ExitPlanModeV2Tool } from '../tools/ExitPlanModeTool/ExitPlanModeV2Tool.js'
import { FileEditTool } from '../tools/FileEditTool/FileEditTool.js'
import { FileReadTool } from '../tools/FileReadTool/FileReadTool.js'
import { FileWriteTool } from '../tools/FileWriteTool/FileWriteTool.js'
import { GlobTool } from '../tools/GlobTool/GlobTool.js'
import { GrepTool } from '../tools/GrepTool/GrepTool.js'
import { SkillTool } from '../tools/SkillTool/SkillTool.js'
import { WebFetchTool } from '../tools/WebFetchTool/WebFetchTool.js'
import type { AssistantMessage, Message } from '../types/message.js'
import type { PermissionAskDecision } from '../types/permissions.js'
import { isToolResultBlockParam } from '../utils/messages.js'
import { jsonStringify } from '../utils/slowOperations.js'

const REMOTE_CANONICAL_TOOLS: Tool[] = [
  AskUserQuestionTool as unknown as Tool,
  BashTool as unknown as Tool,
  EnterPlanModeTool as unknown as Tool,
  ExitPlanModeV2Tool as unknown as Tool,
  FileEditTool as unknown as Tool,
  FileReadTool as unknown as Tool,
  FileWriteTool as unknown as Tool,
  GlobTool as unknown as Tool,
  GrepTool as unknown as Tool,
  SkillTool as unknown as Tool,
  WebFetchTool as unknown as Tool,
]

/**
 * Create a synthetic AssistantMessage for remote permission requests.
 * The ToolUseConfirm type requires an AssistantMessage, but in remote mode
 * we don't have a real one — the tool use runs on the CCR container.
 */
export function createSyntheticAssistantMessage(
  request: SDKControlPermissionRequest,
  requestId: string,
): AssistantMessage {
  return {
    type: 'assistant',
    uuid: randomUUID(),
    message: {
      id: `remote-${requestId}`,
      type: 'message',
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: request.tool_use_id,
          name: request.tool_name,
          input: request.input,
        },
      ],
      model: '',
      stop_reason: null,
      stop_sequence: null,
      container: null,
      context_management: null,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    } as AssistantMessage['message'],
    requestId: undefined,
    timestamp: new Date().toISOString(),
  }
}

/**
 * Create a minimal Tool stub for tools that aren't loaded locally.
 * This happens when the remote CCR has tools (e.g., MCP tools) that the
 * local CLI doesn't know about. The stub routes to FallbackPermissionRequest.
 */
export function createToolStub(toolName: string): Tool {
  return {
    name: toolName,
    inputSchema: {} as Tool['inputSchema'],
    isEnabled: () => true,
    userFacingName: () => toolName,
    renderToolUseMessage: (input: Record<string, unknown>) => {
      const entries = Object.entries(input)
      if (entries.length === 0) return ''
      return entries
        .slice(0, 3)
        .map(([key, value]) => {
          const valueStr =
            typeof value === 'string' ? value : jsonStringify(value)
          return `${key}: ${valueStr}`
        })
        .join(', ')
    },
    call: async () => ({ data: '' }),
    description: async () => '',
    prompt: () => '',
    isReadOnly: () => false,
    isMcp: false,
    needsPermissions: () => true,
  } as unknown as Tool
}

/**
 * Build a ToolUseConfirm entry for a remote/direct-connect/SSH permission request.
 */
export function createRemoteToolUseConfirm({
  request,
  requestId,
  tools,
  respond,
  setToolUseConfirmQueue,
  setIsLoading,
  onResolved,
  interruptOnAbort,
  resumeLoadingOnReject,
}: {
  request: SDKControlPermissionRequest
  requestId: string
  tools: Tool[]
  respond: (requestId: string, response: RemotePermissionResponse) => void
  setToolUseConfirmQueue: Dispatch<SetStateAction<ToolUseConfirm[]>>
  setIsLoading: (loading: boolean) => void
  onResolved?: (toolUseId: string) => void
  interruptOnAbort?: boolean
  resumeLoadingOnReject?: boolean
}): ToolUseConfirm {
  const tool =
    findToolByName(tools, request.tool_name) ??
    findToolByName(REMOTE_CANONICAL_TOOLS, request.tool_name) ??
    createToolStub(request.tool_name)
  const syntheticMessage = createSyntheticAssistantMessage(request, requestId)
  const description =
    // @ts-ignore - recovered code
    request.description ?? `${request.tool_name} requires permission`

  const permissionResult: PermissionAskDecision = {
    behavior: 'ask',
    message: description,
    // @ts-ignore - recovered code
    suggestions: request.permission_suggestions,
    // @ts-ignore - recovered code
    blockedPath: request.blocked_path,
  }

  const removeFromQueue = () => {
    onResolved?.(request.tool_use_id)
    setToolUseConfirmQueue(queue =>
      queue.filter(item => item.toolUseID !== request.tool_use_id),
    )
  }

  return {
    assistantMessage: syntheticMessage,
    tool,
    description,
    // @ts-ignore - recovered code
    input: request.input,
    toolUseContext: {} as ToolUseConfirm['toolUseContext'],
    toolUseID: request.tool_use_id,
    permissionResult,
    permissionPromptStartTimeMs: Date.now(),
    isRemote: true,
    onUserInteraction() {
      // No-op for remote
    },
    onAbort() {
      respond(requestId, {
        behavior: 'deny',
        message: 'User aborted',
        ...(interruptOnAbort ? { interrupt: true } : {}),
      })
      removeFromQueue()
    },
    onAllow(updatedInput, permissionUpdates) {
      respond(requestId, {
        behavior: 'allow',
        updatedInput,
        ...(permissionUpdates.length > 0
          ? { updatedPermissions: permissionUpdates }
          : {}),
      })
      removeFromQueue()
      setIsLoading(true)
    },
    onReject(feedback?: string) {
      respond(requestId, {
        behavior: 'deny',
        message: feedback ?? 'User denied permission',
      })
      removeFromQueue()
      if (resumeLoadingOnReject) {
        setIsLoading(true)
      }
    },
    async recheckPermission() {
      // No-op for remote
    },
  }
}

/**
 * Remove completed tool_use IDs when their tool_result blocks arrive on a raw SDK user message.
 */
export function clearCompletedToolUseIdsFromSdkMessage(
  sdkMessage: SDKMessage,
  setInProgressToolUseIDs?: (f: (prev: Set<string>) => Set<string>) => void,
): void {
  if (!setInProgressToolUseIDs || sdkMessage.type !== 'user') return
  const content = (sdkMessage.message as { content?: unknown } | undefined)
    ?.content
  if (!Array.isArray(content)) return
  const resultIds = content
    .filter(isToolResultBlockParam)
    .map(block => block.tool_use_id)
  if (resultIds.length === 0) return
  setInProgressToolUseIDs(prev => {
    const next = new Set(prev)
    for (const id of resultIds) next.delete(id)
    return next.size === prev.size ? prev : next
  })
}

/**
 * Mark tool_use block IDs from a converted assistant message as in-progress.
 */
export function trackAssistantToolUseIds(
  message: Message,
  setInProgressToolUseIDs?: (f: (prev: Set<string>) => Set<string>) => void,
): void {
  if (!setInProgressToolUseIDs || message.type !== 'assistant') return
  const toolUseIds = message.message.content
    .filter(block => block.type === 'tool_use')
    .map(block => block.id)
  if (toolUseIds.length === 0) return
  setInProgressToolUseIDs(prev => {
    const next = new Set(prev)
    for (const id of toolUseIds) {
      // @ts-ignore - recovered code
      next.add(id)
    }
    return next.size === prev.size ? prev : next
  })
}
