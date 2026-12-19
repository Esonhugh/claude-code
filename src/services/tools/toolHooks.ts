import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from 'src/services/analytics/index.js'
import { sanitizeToolNameForAnalytics } from 'src/services/analytics/metadata.js'
import type z from 'zod/v4'
import { isDeepStrictEqual } from 'node:util'
import { Stream } from '../../utils/stream.js'
import { getSessionId } from '../../bootstrap/state.js'
import {
  createModClassicAdapter,
  type ClassicPreToolUseResult,
  type ClassicResult,
} from '../mods/classicAdapter.js'
import type { ModInput } from '../mods/types.js'
import { createToolCatalogForContext } from '../mods/toolCatalog.js'
import { createModToolHost } from '../mods/toolHost.js'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import type { AnyObject, Tool, ToolUseContext } from '../../Tool.js'
import { SUBAGENT_HANDBACK_TOOL_NAME } from '../../tools/SubagentHandbackTool/constants.js'
import type { HookProgress } from '../../types/hooks.js'
import type {
  AssistantMessage,
  AttachmentMessage,
  ProgressMessage,
} from '../../types/message.js'
import type { PermissionDecision, PermissionRule, ToolPermissionContext } from '../../types/permissions.js'
import { createAttachmentMessage } from '../../utils/attachments.js'
import { logForDebugging } from '../../utils/debug.js'
import {
  type AggregatedHookResult,
  type HookSourceScope,
  createBaseHookInput,
  executePostToolHooks,
  executePostToolUseFailureHooks,
  executePreToolHooks,
  getPreToolHookBlockingMessage,
} from '../../utils/hooks.js'
import { logError } from '../../utils/log.js'
import { isAbortError } from '../../utils/errors.js'
import {
  getRuleBehaviorDescription,
  requiresExplicitUserApproval,
  type PermissionDecisionReason,
  type PermissionResult,
} from '../../utils/permissions/PermissionResult.js'
import {
  applyPermissionModeToResult,
  checkRuleBasedPermissions,
  createPermissionRequestMessage,
  denyAskWithoutApprovalSurface,
  hasPermissionsToUseTool,
  planModeHoldsWrite,
  toolAlwaysAllowedRule,
} from '../../utils/permissions/permissions.js'
import { permissionRuleValueToString } from '../../utils/permissions/permissionRuleParser.js'
import { checkHookUpdatedInput } from '../../utils/hooks/hookUpdatedInput.js'
import { formatError } from '../../utils/toolErrors.js'
import { isMcpTool } from '../mcp/utils.js'
import type { McpServerType, MessageUpdateLazy } from './toolExecution.js'

export type ModToolCheckResult = {
  decision: 'allow' | 'ask' | 'deny'
  reason?: string
  rule?: string
  hook?: string
  setting?: string
  decider?: 'host'
}

let permissionHost = false

/** Set by a headless host whose own program answers permission asks (SDK callback or prompt tool). */
export function setModToolCheckPermissionHost(isHosted: boolean): void {
  permissionHost = isHosted
}

// Core's ask goes to the host only where a host would be asked: not under dontAsk or no-prompt loops.
function modToolCheckDecider(behavior: PermissionDecision['behavior'], permission?: Pick<ToolPermissionContext, 'mode' | 'shouldAvoidPermissionPrompts' | 'denyInsteadOfPrompting'>): { decider?: 'host' } {
  return behavior === 'ask' && permissionHost && permission !== undefined &&
    permission.mode !== 'dontAsk' && permission.shouldAvoidPermissionPrompts !== true &&
    permission.denyInsteadOfPrompting !== true ? { decider: 'host' } : {}
}

/** Rules, mode and the tool's own check only; no prompt, hooks or mode classifier. */
export async function checkModToolPermission(
  tool: Tool,
  input: Record<string, unknown>,
  context: ToolUseContext,
): Promise<PermissionDecision> {
  context.abortController.signal.throwIfAborted()
  let checked: PermissionResult | undefined
  // Retain the tool check already performed by the rule pipeline, avoiding a
  // second permission probe while preserving its bypass-immune safeguards.
  const rule = await checkRuleBasedPermissions({
    ...tool,
    checkPermissions: async (args, toolContext) => {
      checked = await tool.checkPermissions(args, toolContext)
      return checked
    },
  }, input, context, { planModeWriteFloor: true })
  context.abortController.signal.throwIfAborted()
  if (rule) return rule
  if (checked?.behavior === 'ask' && tool.requiresUserInteraction?.()) return checked
  const permission = context.getAppState().toolPermissionContext
  const updatedInput =
    checked?.behavior === 'allow' || checked?.behavior === 'ask'
      ? checked.updatedInput
      : undefined
  if (permission.mode === 'bypassPermissions' ||
    (permission.mode === 'plan' && permission.isBypassPermissionsModeAvailable))
    return { behavior: 'allow', updatedInput, decisionReason: { type: 'mode', mode: permission.mode } }
  const allow = toolAlwaysAllowedRule(permission, tool)
  if (allow) return { behavior: 'allow', updatedInput, decisionReason: { type: 'rule', rule: allow } }
  if (checked && checked.behavior !== 'passthrough') return checked
  return { ...checked, behavior: 'ask', message: createPermissionRequestMessage(tool.name, checked?.decisionReason) }
}

function modDecisionRule(reason: PermissionDecisionReason | undefined, behavior: PermissionDecision['behavior']): PermissionRule | undefined {
  if (reason?.type !== 'subcommandResults') return undefined
  for (const result of reason.reasons.values()) {
    const why = result.behavior === behavior ? result.decisionReason : undefined
    const rule = why?.type === 'rule' ? why.rule : modDecisionRule(why, behavior)
    if (rule) return rule
  }
  return undefined
}

export function modToolCheckResult(decision: PermissionDecision, hookAskFloor?: string, permission?: Pick<ToolPermissionContext, 'mode' | 'shouldAvoidPermissionPrompts' | 'denyInsteadOfPrompting'>): ModToolCheckResult {
  const why = decision.decisionReason
  const hook = (why?.type === 'hook' && why.hookName !== 'tool.check' ? why.hookName.split(':').at(0) : undefined) || hookAskFloor
  const matchedRule = (why?.type === 'rule' ? why.rule : undefined) ?? modDecisionRule(why, decision.behavior) ??
    (decision.behavior === 'deny' ? undefined : decision.matchedAskRule)
  const reason = decision.behavior === 'allow' ? why && 'reason' in why ? why.reason : undefined : decision.message
  return { decision: decision.behavior, ...(reason ? { reason } : {}), ...(matchedRule ? { rule:permissionRuleValueToString(matchedRule.ruleValue) } : {}), ...(hook ? { hook } : {}), ...modToolCheckDecider(decision.behavior, permission) }
}

type ClassicToolEvent = 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure'
type ClassicToolResult = ClassicResult &
  Pick<ClassicPreToolUseResult, 'allow' | 'ask' | 'deny' | 'updatedInput'>

/** Invocation-local managed Pre pass; never stored in a tool/agent context. */
export type ManagedPreToolUsePass = {
  input?: ModInput
  equivalentInputs?: ModInput[]
  result?: ClassicToolResult
  observations?: AggregatedHookResult[]
}

// Folded Mods classic rewrites already went through schema + validateInput.
const checkedClassicRewrites = new WeakSet<object>()

/** Bridge one existing executor boundary; raw observations never inject contexts. */
async function* runClassicToolHooks(
  context: ToolUseContext,
  tool: Tool,
  event: ClassicToolEvent,
  input: ModInput,
  fallback: (sourceScope?: HookSourceScope) => AsyncIterable<AggregatedHookResult>,
  sourceScope: HookSourceScope = 'all',
  managedPass?: ManagedPreToolUsePass,
): AsyncGenerator<AggregatedHookResult> {
  if (sourceScope === 'managed' && event !== 'PreToolUse') {
    yield* fallback('managed')
    return
  }
  const ownedSnapshot = context.modsSnapshot
    ? undefined
    : context.mods?.capture({
        toolCatalog: () => createToolCatalogForContext(context),
        toolHost: () => createModToolHost(context, hasPermissionsToUseTool),
      })
  const snapshot = context.modsSnapshot ?? ownedSnapshot
  if (!snapshot) {
    yield* fallback(sourceScope)
    return
  }
  const stream = new Stream<AggregatedHookResult>()
  const observations: AggregatedHookResult[] = []
  const pending: Promise<unknown>[] = []
  const signal = context.abortController.signal
  const callClassic = (sourceScope: HookSourceScope, value: ModInput) => {
    const classic = createModClassicAdapter({
      sourceScope,
      getToolUseContext: () => context,
      getSessionId,
      getMessages: () => context.messages,
      getToolUseID: () => String(input.tool_use_id),
      onHookResult: (_name, result) => {
        observations.push(result)
        // Progress and diagnostics retain their identity. Decisions/contexts are
        // consumed only through the folded answer; Pre's stop is host-only.
        if (
          result.message ||
          (event === 'PreToolUse' && result.preventContinuation)
        ) {
          stream.enqueue({
            message: result.message,
            hook: result.hook,
            hookSource: result.hookSource,
            impossible: result.impossible,
            ...(event === 'PreToolUse' && result.preventContinuation
              ? { preventContinuation: true, stopReason: result.stopReason }
              : {}),
          })
        }
      },
    }).classic
    if (event === 'PreToolUse')
      return classic.PreToolUse(
        value as Parameters<typeof classic.PreToolUse>[0],
      )
    if (event === 'PostToolUse')
      return classic.PostToolUse(
        value as Parameters<typeof classic.PostToolUse>[0],
      )
    return classic.PostToolUseFailure(
      value as Parameters<typeof classic.PostToolUseFailure>[0],
    )
  }
  function validateInput(value: ModInput) {
    const pinned =
      event === 'PreToolUse'
        ? ['tool', 'tool_use_id']
        : [
            'hook_event_name',
            'tool_name',
            'tool_use_id',
            'session_id',
            'transcript_path',
            'cwd',
            'permission_mode',
            'agent_id',
            'agent_type',
          ]
    for (const key of pinned) {
      if (!isDeepStrictEqual(value[key], input[key]))
        throw new Error(`classic.${event} cannot rewrite ${key}`)
    }
  }
  function validateResult(value: unknown): asserts value is ClassicToolResult {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error(`classic.${event} must return an object`)
    const result = value as ClassicToolResult
    for (const key of event === 'PreToolUse'
      ? (['deny', 'ask'] as const)
      : (['block', 'stopReason'] as const)) {
      if (result[key] !== undefined && typeof result[key] !== 'string')
        throw new Error(`classic.${event} ${key} must be a string`)
    }
    if (
      result.additionalContext !== undefined &&
      (!Array.isArray(result.additionalContext) ||
        result.additionalContext.some(item => typeof item !== 'string'))
    )
      throw new Error(`classic.${event} additionalContext must contain strings`)
    if (event === 'PreToolUse') {
      if (result.allow !== undefined && result.allow !== true)
        throw new Error('classic.PreToolUse allow must be true')
      if (
        [result.allow, result.ask, result.deny].filter(
          value => value !== undefined,
        ).length > 1
      )
        throw new Error(
          'classic.PreToolUse must return at most one permission decision',
        )
      if (
        result.updatedInput !== undefined &&
        (!result.updatedInput ||
          typeof result.updatedInput !== 'object' ||
          Array.isArray(result.updatedInput))
      )
        throw new Error('classic.PreToolUse updatedInput must be an object')
    } else if (
      result.preventContinuation !== undefined &&
      result.preventContinuation !== true
    ) {
      throw new Error(`classic.${event} preventContinuation must be true`)
    }
  }
  const execution = (async () => {
    try {
      const reused = event === 'PreToolUse' && managedPass?.result !== undefined &&
        [managedPass.input, ...(managedPass.equivalentInputs ?? [])].some(value =>
          isDeepStrictEqual(value, input),
        )
      const managed: ClassicToolResult = sourceScope === 'non-managed'
        ? {}
        : reused ? managedPass!.result! : await callClassic('managed', input)
      if (reused) observations.push(...(managedPass!.observations ?? []))
      if (event === 'PreToolUse' && sourceScope === 'managed' && managedPass && !reused) {
        managedPass.input = managed.updatedInput === undefined ? input : {
          ...managed.updatedInput, tool: input.tool, tool_use_id: input.tool_use_id,
        }
        managedPass.result = managed
        managedPass.observations = [...observations]
      }
      const managedObservationCount = observations.length
      const passedInput = event === 'PreToolUse' && managed.updatedInput !== undefined
        ? { ...managed.updatedInput, tool: input.tool, tool_use_id: input.tool_use_id }
        : input
      let answer = { ...managed }
      const blocked =
        event === 'PreToolUse'
          ? managed.deny !== undefined
          : managed.block !== undefined || managed.preventContinuation
      if (!blocked && sourceScope !== 'managed') {
        const downstream = await snapshot.dispatch(
          `classic.${event}`,
          passedInput,
          value => {
            validateInput(value)
            const run = callClassic(
              event === 'PreToolUse' && !isDeepStrictEqual(value, passedInput)
                ? 'all' : 'non-managed',
              value,
            )
            pending.push(run)
            return run
          },
          { signal, validateInput, validateResult },
        )
        validateResult(downstream)
        answer = { ...managed, ...downstream }
        if (managed.additionalContext || downstream.additionalContext)
          answer.additionalContext = [
            ...(managed.additionalContext ?? []),
            ...(downstream.additionalContext ?? []),
          ]
        if (event === 'PreToolUse') {
          delete answer.allow
          delete answer.ask
          delete answer.deny
          if (downstream.deny !== undefined) answer.deny = downstream.deny
          else if (managed.ask !== undefined || downstream.ask !== undefined)
            answer.ask = managed.ask ?? downstream.ask
          else {
            const { tool: _tool, tool_use_id: _id, ...passedArgs } = passedInput
            const changed = downstream.updatedInput !== undefined &&
              !isDeepStrictEqual(downstream.updatedInput, passedArgs)
            if (downstream.allow || (managed.allow && !changed)) answer.allow = true
          }
        }
      }
      await Promise.allSettled(pending)
      signal.throwIfAborted()
      if (
        event === 'PreToolUse' &&
        answer.deny === undefined &&
        answer.updatedInput !== undefined
      ) {
        // An invalid rewrite denies the call (official 2.1.300); throwing
        // here would fail the whole hook run and drop its decision.
        const checked = await checkHookUpdatedInput(tool, answer.updatedInput, {
          event: 'PreToolUse',
          context,
          hookSource: observations.findLast(o => o.updatedInput !== undefined)
            ?.hookSource,
        })
        if (checked.deny) {
          delete answer.allow
          delete answer.ask
          delete answer.updatedInput
          answer.deny = checked.deny.message
        } else {
          answer.updatedInput = checked.input
          checkedClassicRewrites.add(checked.input)
          if (sourceScope === 'managed' && managedPass) {
            const strippedManagedInput = {
              ...checked.input,
              tool: input.tool,
              tool_use_id: input.tool_use_id,
            }
            managedPass.equivalentInputs = [
              ...(managedPass.equivalentInputs ?? []),
              strippedManagedInput,
            ]
            if (managedPass.result) {
              managedPass.result = {
                ...managedPass.result,
                updatedInput: checked.input,
              }
            }
          }
        }
      }
      const folded: AggregatedHookResult = {
        additionalContexts: answer.additionalContext,
      }
      if (event === 'PreToolUse') {
        // Like 2.1.311 a continue:false stop does not refuse the call: the
        // tool runs and the turn ends after it (the stop is sent separately).
        folded.permissionBehavior =
          answer.deny !== undefined
            ? 'deny'
            : answer.ask !== undefined
              ? 'ask'
              : answer.allow
                ? 'allow'
                : undefined
        folded.hookPermissionDecisionReason = answer.deny ?? answer.ask
        folded.updatedInput = answer.updatedInput
        const managedWins =
          blocked ||
          (folded.permissionBehavior === 'ask' && managed.ask !== undefined) ||
          (folded.permissionBehavior === 'allow' && managed.allow === true)
        const decisionObservations = managedWins
          ? observations.slice(0, managedObservationCount)
          : observations.slice(managedObservationCount)
        const origin =
          decisionObservations.findLast(
            item =>
              item.permissionBehavior === folded.permissionBehavior &&
              (folded.permissionBehavior === 'allow' ||
                item.hookPermissionDecisionReason ===
                  folded.hookPermissionDecisionReason),
          ) ??
          decisionObservations.findLast(
            item =>
              item.blockingError !== undefined &&
              getPreToolHookBlockingMessage(
                `PreToolUse:${tool.name}`,
                item.blockingError,
              ) === answer.deny,
          )
        folded.hookSource = origin?.hookSource
        // The Mods classic answer has no defer; take it from the hooks' own
        // results. Like official, deny outranks defer and defer the rest.
        const deferred =
          answer.deny === undefined
            ? observations.findLast(item => item.permissionBehavior === 'defer')
            : undefined
        if (deferred) {
          folded.permissionBehavior = 'defer'
          folded.hookPermissionDecisionReason = undefined
          folded.hookSource = deferred.hookSource
        }
      } else {
        if (answer.block !== undefined) {
          const origin = observations.findLast(
            item => item.blockingError?.blockingError === answer.block,
          )
          folded.blockingError = origin?.blockingError ?? {
            blockingError: answer.block,
            command: `classic.${event}`,
          }
          folded.hook = origin?.hook
          folded.hookSource = origin?.hookSource
          folded.impossible = origin?.impossible
        }
        folded.preventContinuation = answer.preventContinuation
        folded.stopReason = answer.stopReason
        if (event === 'PostToolUse') {
          folded.updatedToolOutput = answer.updatedToolOutput
          folded.updatedMCPToolOutput = answer.updatedMCPToolOutput
        }
      }
      // Existing post wrappers stop consuming at preventContinuation; send the
      // already-folded context/output first, then that terminal control item.
      if (event !== 'PreToolUse' && folded.preventContinuation) {
        const { preventContinuation, stopReason, ...beforeStop } = folded
        stream.enqueue(beforeStop)
        stream.enqueue({ preventContinuation, stopReason })
      } else {
        stream.enqueue(folded)
      }
    } finally {
      // A module may call next without awaiting it. Keep the captured realm and
      // observer alive until those executions settle, including on cancellation.
      await Promise.allSettled(pending)
      ownedSnapshot?.release()
    }
  })()
  void execution.then(
    () => stream.done(),
    error => stream.error(error),
  )
  try {
    yield* stream
  } finally {
    await execution
  }
}

export type PostToolUseHooksResult<Output> =
  | MessageUpdateLazy<AttachmentMessage | ProgressMessage<HookProgress>>
  | { updatedToolOutput: Output }

export async function* runPostToolUseHooks<Input extends AnyObject, Output>(
  toolUseContext: ToolUseContext,
  tool: Tool<Input, Output>,
  toolUseID: string,
  messageId: string,
  toolInput: Record<string, unknown>,
  toolResponse: Output,
  requestId: string | undefined,
  mcpServerType: McpServerType,
  mcpServerBaseUrl: string | undefined,
  sourceScope: HookSourceScope = 'all',
  durationMs?: number,
): AsyncGenerator<PostToolUseHooksResult<Output>> {
  const postToolStartTime = Date.now()
  try {
    const appState = toolUseContext.getAppState()
    const permissionMode = appState.toolPermissionContext.mode

    let toolOutput = toolResponse
    for await (const result of runClassicToolHooks(
      toolUseContext,
      tool,
      'PostToolUse',
      {
        ...createBaseHookInput(permissionMode, undefined, toolUseContext),
        hook_event_name: 'PostToolUse',
        tool_name: tool.name,
        tool_use_id: toolUseID,
        tool_input: toolInput,
        tool_response: toolOutput,
        duration_ms: durationMs,
      },
      scope =>
        executePostToolHooks(
          tool.name,
          toolUseID,
          toolInput,
          toolOutput,
          toolUseContext,
          permissionMode,
          toolUseContext.abortController.signal,
          undefined,
          scope,
          durationMs,
        ),
      sourceScope,
    )) {
      try {
        // Check if we were aborted during hook execution
        // IMPORTANT: We emit a cancelled event per hook
        if (
          // @ts-ignore - recovered code
          result.message?.type === 'attachment' &&
          // @ts-ignore - recovered code
          result.message.attachment.type === 'hook_cancelled'
        ) {
          logEvent('tengu_post_tool_hooks_cancelled', {
            toolName: sanitizeToolNameForAnalytics(tool.name),

            queryChainId: toolUseContext.queryTracking
              ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            queryDepth: toolUseContext.queryTracking?.depth,
          })
          yield {
            message: createAttachmentMessage({
              type: 'hook_cancelled',
              hookName: `PostToolUse:${tool.name}`,
              toolUseID,
              hookEvent: 'PostToolUse',
            }),
          }
          continue
        }

        // For JSON {decision:"block"} hooks, executeHooks yields two results:
        // {blockingError} and {message: hook_blocking_error attachment}. The
        // blockingError path below creates that same attachment, so skip it
        // here to avoid displaying the block reason twice (#31301). The
        // exit-code-2 path only yields {blockingError}, so it's unaffected.
        if (
          result.message &&
          !(
            (result.message as unknown as AttachmentMessage).type ===
              'attachment' &&
            (result.message as unknown as AttachmentMessage).attachment.type ===
              'hook_blocking_error'
          )
        ) {
          // @ts-ignore - recovered code
          yield { message: result.message }
        }

        if (result.blockingError) {
          yield {
            message: createAttachmentMessage({
              type: 'hook_blocking_error',
              hookName: `PostToolUse:${tool.name}`,
              toolUseID: toolUseID,
              hookEvent: 'PostToolUse',
              blockingError: result.blockingError,
            }),
          }
        }

        // If hook indicated to prevent continuation, yield a stop reason message
        if (result.preventContinuation) {
          yield {
            message: createAttachmentMessage({
              type: 'hook_stopped_continuation',
              message:
                result.stopReason || 'Execution stopped by PostToolUse hook',
              hookName: `PostToolUse:${tool.name}`,
              toolUseID: toolUseID,
              hookEvent: 'PostToolUse',
            }),
          }
          return
        }

        // If hooks provided additional context, add it as a message
        if (result.additionalContexts && result.additionalContexts.length > 0) {
          yield {
            message: createAttachmentMessage({
              type: 'hook_additional_context',
              content: result.additionalContexts,
              hookName: `PostToolUse:${tool.name}`,
              toolUseID: toolUseID,
              hookEvent: 'PostToolUse',
            }),
          }
        }

        // General replacement works for every tool. The legacy MCP field is
        // retained as an MCP-only alias, and wins when both are supplied.
        const replacement =
          result.updatedMCPToolOutput !== undefined && isMcpTool(tool)
            ? result.updatedMCPToolOutput
            : result.updatedToolOutput
        if (replacement !== undefined) {
          toolOutput = replacement as Output
          yield { updatedToolOutput: toolOutput }
        }
      } catch (error) {
        const postToolDurationMs = Date.now() - postToolStartTime
        logEvent('tengu_post_tool_hook_error', {
          messageID:
            messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          toolName: sanitizeToolNameForAnalytics(tool.name),
          isMcp: tool.isMcp ?? false,
          duration: postToolDurationMs,

          queryChainId: toolUseContext.queryTracking
            ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          queryDepth: toolUseContext.queryTracking?.depth,
          ...(mcpServerType
            ? {
                mcpServerType:
                  mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              }
            : {}),
          ...(requestId
            ? {
                requestId:
                  requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              }
            : {}),
        })
        yield {
          message: createAttachmentMessage({
            type: 'hook_error_during_execution',
            content: formatError(error),
            hookName: `PostToolUse:${tool.name}`,
            toolUseID: toolUseID,
            hookEvent: 'PostToolUse',
          }),
        }
      }
    }
  } catch (error) {
    // An interrupt aborts the hooks too; that is not a hook failure.
    if (!isAbortError(error)) logError(error)
  }
}

export async function* runPostToolUseFailureHooks<Input extends AnyObject>(
  toolUseContext: ToolUseContext,
  tool: Tool<Input, unknown>,
  toolUseID: string,
  messageId: string,
  processedInput: z.infer<Input>,
  error: string,
  isInterrupt: boolean | undefined,
  requestId: string | undefined,
  mcpServerType: McpServerType,
  mcpServerBaseUrl: string | undefined,
  sourceScope: HookSourceScope = 'all',
  durationMs?: number,
): AsyncGenerator<
  MessageUpdateLazy<AttachmentMessage | ProgressMessage<HookProgress>>
> {
  const postToolStartTime = Date.now()
  try {
    const appState = toolUseContext.getAppState()
    const permissionMode = appState.toolPermissionContext.mode

    for await (const result of runClassicToolHooks(
      toolUseContext,
      tool,
      'PostToolUseFailure',
      {
        ...createBaseHookInput(permissionMode, undefined, toolUseContext),
        hook_event_name: 'PostToolUseFailure',
        tool_name: tool.name,
        tool_use_id: toolUseID,
        tool_input: processedInput,
        error,
        is_interrupt: isInterrupt,
        duration_ms: durationMs,
      },
      scope =>
        executePostToolUseFailureHooks(
          tool.name,
          toolUseID,
          processedInput,
          error,
          toolUseContext,
          isInterrupt,
          permissionMode,
          toolUseContext.abortController.signal,
          undefined,
          scope,
          durationMs,
        ),
      sourceScope,
    )) {
      try {
        // Check if we were aborted during hook execution
        if (
          // @ts-ignore - recovered code
          result.message?.type === 'attachment' &&
          // @ts-ignore - recovered code
          result.message.attachment.type === 'hook_cancelled'
        ) {
          logEvent('tengu_post_tool_failure_hooks_cancelled', {
            toolName: sanitizeToolNameForAnalytics(tool.name),
            queryChainId: toolUseContext.queryTracking
              ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            queryDepth: toolUseContext.queryTracking?.depth,
          })
          yield {
            message: createAttachmentMessage({
              type: 'hook_cancelled',
              hookName: `PostToolUseFailure:${tool.name}`,
              toolUseID,
              hookEvent: 'PostToolUseFailure',
            }),
          }
          continue
        }

        // Skip hook_blocking_error in result.message — blockingError path
        // below creates the same attachment (see #31301 / PostToolUse above).
        if (
          result.message &&
          !(
            (result.message as unknown as AttachmentMessage).type ===
              'attachment' &&
            (result.message as unknown as AttachmentMessage).attachment.type ===
              'hook_blocking_error'
          )
        ) {
          // @ts-ignore - recovered code
          yield { message: result.message }
        }

        if (result.blockingError) {
          yield {
            message: createAttachmentMessage({
              type: 'hook_blocking_error',
              hookName: `PostToolUseFailure:${tool.name}`,
              toolUseID: toolUseID,
              hookEvent: 'PostToolUseFailure',
              blockingError: result.blockingError,
            }),
          }
        }

        if (
          result.preventContinuation &&
          (toolUseContext.mods || toolUseContext.modsSnapshot)
        ) {
          yield {
            message: createAttachmentMessage({
              type: 'hook_stopped_continuation',
              message:
                result.stopReason ||
                'Execution stopped by PostToolUseFailure hook',
              hookName: `PostToolUseFailure:${tool.name}`,
              toolUseID,
              hookEvent: 'PostToolUseFailure',
            }),
          }
          return
        }

        // If hooks provided additional context, add it as a message
        if (result.additionalContexts && result.additionalContexts.length > 0) {
          yield {
            message: createAttachmentMessage({
              type: 'hook_additional_context',
              content: result.additionalContexts,
              hookName: `PostToolUseFailure:${tool.name}`,
              toolUseID: toolUseID,
              hookEvent: 'PostToolUseFailure',
            }),
          }
        }
      } catch (hookError) {
        const postToolDurationMs = Date.now() - postToolStartTime
        logEvent('tengu_post_tool_failure_hook_error', {
          messageID:
            messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          toolName: sanitizeToolNameForAnalytics(tool.name),
          isMcp: tool.isMcp ?? false,
          duration: postToolDurationMs,
          queryChainId: toolUseContext.queryTracking
            ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          queryDepth: toolUseContext.queryTracking?.depth,
          ...(mcpServerType
            ? {
                mcpServerType:
                  mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              }
            : {}),
          ...(requestId
            ? {
                requestId:
                  requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              }
            : {}),
        })
        yield {
          message: createAttachmentMessage({
            type: 'hook_error_during_execution',
            content: formatError(hookError),
            hookName: `PostToolUseFailure:${tool.name}`,
            toolUseID: toolUseID,
            hookEvent: 'PostToolUseFailure',
          }),
        }
      }
    }
  } catch (outerError) {
    if (!isAbortError(outerError)) logError(outerError)
  }
}

/**
 * Resolve a PreToolUse hook's permission result into a final PermissionDecision.
 *
 * Encapsulates the invariant that hook 'allow' does NOT bypass settings.json
 * deny/ask rules — checkRuleBasedPermissions still applies (inc-4788 analog).
 * Also handles the requiresUserInteraction/requireCanUseTool guards and the
 * 'ask' forceDecision passthrough.
 *
 * Shared by toolExecution.ts (main query loop) and REPLTool/toolWrappers.ts
 * (REPL inner calls) so the permission semantics stay in lockstep.
 */
export async function resolveHookPermissionDecision(
  hookPermissionResult: PermissionResult | undefined,
  tool: Tool,
  input: Record<string, unknown>,
  toolUseContext: ToolUseContext,
  canUseTool: CanUseToolFn,
  assistantMessage: AssistantMessage,
  toolUseID: string,
  // False for the pass that feeds tool.check: it keeps the hook's ask and its
  // source, and the caller settles it after the plugin verdict.
  settleHookAsk = true,
): Promise<{
  decision: PermissionDecision
  input: Record<string, unknown>
}> {
  const requiresInteraction = tool.requiresUserInteraction?.()
  // A hook allow cannot stand in for auto mode's review of a hand-back.
  const requireCanUseTool =
    toolUseContext.requireCanUseTool || tool.name === SUBAGENT_HANDBACK_TOOL_NAME
  const snapshot = toolUseContext.modsSnapshot
  if (snapshot?.hasHooks('tool.check', { tool: tool.name, agentId: toolUseContext.agentId })) {
    const declarative = await resolveHookPermissionDecision(
      hookPermissionResult, tool, input,
      { ...toolUseContext, modsSnapshot: undefined },
      async (checkedTool, args, context, _assistant, _id, forced) =>
        forced ?? checkModToolPermission(checkedTool, args, context),
      assistantMessage, toolUseID, false,
    )
    const core = declarative.decision
    const why = core.decisionReason
    // Managed policy and bypass-immune safety requirements remain outside the
    // plugin verdict, as they are outside classic Pre's user-tier overrides.
    const protectedDecision =
      (why?.type === 'rule' && ['policySettings', 'flagSettings'].includes(why.rule.source)) ||
      (why?.type === 'hook' && ['policySettings', 'flagSettings'].includes(why.hookSource ?? '')) ||
      why?.type === 'safetyCheck' || requiresExplicitUserApproval(why)
    if (protectedDecision && core.behavior === 'deny') return declarative
    const event = { tool: tool.name, input: structuredClone(declarative.input), tool_use_id: toolUseID,
      ...(toolUseContext.agentId === undefined ? {} : { agentId: toolUseContext.agentId }),
    }
    logForDebugging(`[ModsToolCheck] tool=${tool.name} toolUseId=${toolUseID} agentId=${toolUseContext.agentId ?? 'none'} phase=dispatch`)
    const pinned = structuredClone(event)
    const validateInput = (value: ModInput) => {
      for (const key of ['tool', 'input', 'tool_use_id', 'agentId'] as const)
        if (!isDeepStrictEqual(value[key], pinned[key]))
          throw new Error(`tool.check cannot rewrite ${key}`)
    }
    function validateResult(value: unknown): asserts value is ModToolCheckResult {
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
        !('decision' in value) || typeof value.decision !== 'string' ||
        !['allow', 'ask', 'deny'].includes(value.decision) ||
        ('reason' in value && value.reason !== undefined && typeof value.reason !== 'string') ||
        ('rule' in value && value.rule !== undefined && typeof value.rule !== 'string') ||
        ('hook' in value && value.hook !== undefined && typeof value.hook !== 'string') ||
        ('setting' in value && value.setting !== undefined && typeof value.setting !== 'string') ||
        ('decider' in value && value.decider !== undefined && value.decider !== 'host'))
        throw new Error('tool.check must return a decision and optional string reason/rule/hook/setting and decider host')
    }
    const projected = modToolCheckResult(core, toolUseContext.hookAskFloor === true ? 'PreToolUse' : undefined, toolUseContext.getAppState().toolPermissionContext)
    let coreWasCalled = false
    let hooked: readonly string[] = []
    const verdict = await snapshot.dispatch('tool.check', event, async value => {
      validateInput(value)
      coreWasCalled = true
      return { ...projected }
    }, { signal: toolUseContext.abortController.signal, validateInput, validateResult,
      onHooks: hooks => { hooked = hooks.map(hook => hook.plugin) },
    })
    toolUseContext.abortController.signal.throwIfAborted()
    validateResult(verdict)
    let decision: PermissionDecision
    if (coreWasCalled && verdict.decision === core.behavior) {
      // A reason rewrite does not replace the evaluated permission source.
      decision = core.behavior === 'allow' || !verdict.reason ? core : { ...core, message: verdict.reason }
    } else {
      const plugins = `${hooked.length === 1 ? 'plugin' : 'plugins'} ${hooked.join(', ')}`
      const reason = verdict.reason === undefined ? '' : `: ${verdict.reason}`
      const decisionReason: PermissionDecisionReason = {
        type: 'hook', hookName: 'tool.check', hookSource: `plugin:${hooked.join('+')}`, reason: verdict.reason,
      }
      const updatedInput = coreWasCalled && core.behavior !== 'deny'
        ? core.updatedInput ?? declarative.input : declarative.input
      switch (verdict.decision) {
        case 'allow': decision = { behavior: 'allow', updatedInput, decisionReason }; break
        case 'deny': decision = { behavior: 'deny', message: `Permission to use ${tool.name} denied by ${plugins}${reason}`, decisionReason }; break
        case 'ask': decision = { behavior: 'ask', message: `${tool.name} needs approval (asked by ${plugins}${reason})`, updatedInput, decisionReason }; break
      }
      logForDebugging(`[ModsToolCheck] tool=${tool.name} toolUseId=${toolUseID} agentId=${toolUseContext.agentId ?? 'none'} previous=${coreWasCalled ? core.behavior : 'unevaluated'} hookDecision=${verdict.decision} plugins=${JSON.stringify(hooked)}`)
    }
    if (protectedDecision && core.behavior === 'ask' &&
      (decision.behavior === 'allow' ||
        (decision.behavior === 'ask' && requiresExplicitUserApproval(why)))) decision = core
    // A tool.check allow does not lift plan mode's write floor either.
    if (decision.behavior === 'allow' && core.behavior !== 'allow' &&
      planModeHoldsWrite(tool, declarative.input, toolUseContext.getAppState().toolPermissionContext)) decision = core
    if (hookPermissionResult && decision.behavior !== 'deny') {
      // Pre's deny/ask short-circuits the ordinary rules. An override must not
      // erase a managed rule or safety prompt that that short-circuit hid.
      const rules = await checkRuleBasedPermissions(tool, declarative.input, toolUseContext)
      const reason = rules?.decisionReason
      if (rules && ((reason?.type === 'rule' &&
        ['policySettings', 'flagSettings'].includes(reason.rule.source)) || reason?.type === 'safetyCheck' ||
        requiresExplicitUserApproval(reason)))
        decision = rules
    }
    if (decision.behavior === 'ask' && requiresExplicitUserApproval(decision.decisionReason)) {
      decision = await hasPermissionsToUseTool(
        tool, declarative.input, toolUseContext, assistantMessage, toolUseID,
      )
    } else if (decision.behavior === 'ask' && hookPermissionResult?.behavior !== 'ask') {
      // An ask left open by core or a plugin still meets the session's mode
      // (dontAsk, auto, no-prompt contexts); a PreToolUse ask keeps its dialog.
      decision = await applyPermissionModeToResult(
        decision, tool, declarative.input, toolUseContext, assistantMessage, toolUseID,
      )
    }
    // A PreToolUse ask has no dialog to keep under denyInsteadOfPrompting.
    decision = await denyAskWithoutApprovalSurface(decision, tool, declarative.input, toolUseContext, toolUseID)
    if (decision.behavior === 'ask' || (decision.behavior === 'allow' &&
      (requireCanUseTool || (requiresInteraction &&
        !(hookPermissionResult?.behavior === 'allow' && hookPermissionResult.updatedInput !== undefined))))) {
      decision = await canUseTool(tool, declarative.input, toolUseContext, assistantMessage, toolUseID,
        decision.behavior === 'ask' ? decision : undefined)
    }
    return { decision, input: declarative.input }
  }

  if (hookPermissionResult?.behavior === 'allow') {
    const hookInput = hookPermissionResult.updatedInput ?? input

    // Hook provided updatedInput for an interactive tool — the hook IS the
    // user interaction (e.g. headless wrapper that collected AskUserQuestion
    // answers). Treat as non-interactive for the rule-check path.
    const interactionSatisfied =
      requiresInteraction && hookPermissionResult.updatedInput !== undefined

    if ((requiresInteraction && !interactionSatisfied) || requireCanUseTool) {
      logForDebugging(
        `Hook approved tool use for ${tool.name}, but canUseTool is required`,
      )
      return {
        decision: await canUseTool(
          tool,
          hookInput,
          toolUseContext,
          assistantMessage,
          toolUseID,
        ),
        input: hookInput,
      }
    }

    // Hook allow skips the interactive prompt, but deny/ask rules still apply.
    const ruleCheck = await checkRuleBasedPermissions(
      tool,
      hookInput,
      toolUseContext,
      { planModeWriteFloor: true },
    )
    if (ruleCheck === null) {
      logForDebugging(
        interactionSatisfied
          ? `Hook satisfied user interaction for ${tool.name} via updatedInput`
          : `Hook approved tool use for ${tool.name}, bypassing permission prompt`,
      )
      return { decision: hookPermissionResult, input: hookInput }
    }
    if (ruleCheck.behavior === 'deny') {
      logForDebugging(
        `Hook approved tool use for ${tool.name}, but deny rule overrides: ${ruleCheck.message}`,
      )
      return { decision: ruleCheck, input: hookInput }
    }
    const forceDecision = requiresExplicitUserApproval(ruleCheck.decisionReason)
      ? await hasPermissionsToUseTool(tool, hookInput, toolUseContext, assistantMessage, toolUseID)
      : undefined
    if (forceDecision?.behavior === 'deny') {
      return { decision: forceDecision, input: hookInput }
    }
    // ask rule — dialog required despite hook approval
    logForDebugging(
      `Hook approved tool use for ${tool.name}, but ask rule requires prompt`,
    )
    return {
      decision: await canUseTool(
        tool,
        hookInput,
        toolUseContext,
        assistantMessage,
        toolUseID,
        forceDecision,
      ),
      input: hookInput,
    }
  }

  if (hookPermissionResult?.behavior === 'deny') {
    logForDebugging(`Hook denied tool use for ${tool.name}`)
    return { decision: hookPermissionResult, input }
  }

  // No hook decision or 'ask' — normal permission flow, possibly with
  // forceDecision so the dialog shows the hook's ask message.
  let forceDecision: PermissionDecision | undefined =
    hookPermissionResult?.behavior === 'ask' ? hookPermissionResult : undefined
  const askInput =
    hookPermissionResult?.behavior === 'ask' &&
    hookPermissionResult.updatedInput
      ? hookPermissionResult.updatedInput
      : input
  if (forceDecision) {
    const ruleCheck = await checkRuleBasedPermissions(tool, askInput, toolUseContext)
    if (ruleCheck?.behavior === 'deny') {
      return { decision: ruleCheck, input: askInput }
    }
    if (requiresExplicitUserApproval(ruleCheck?.decisionReason)) {
      forceDecision = await hasPermissionsToUseTool(
        tool, askInput, toolUseContext, assistantMessage, toolUseID,
      )
    }
    // A PreToolUse ask has no dialog to keep under denyInsteadOfPrompting.
    const settled = settleHookAsk
      ? await denyAskWithoutApprovalSurface(forceDecision, tool, askInput, toolUseContext, toolUseID)
      : forceDecision
    if (settled !== forceDecision) {
      return { decision: settled, input: askInput }
    }
  }
  return {
    decision: await canUseTool(
      tool,
      askInput,
      toolUseContext,
      assistantMessage,
      toolUseID,
      forceDecision,
    ),
    input: askInput,
  }
}

export const PRE_TOOL_HOOK_TIMEOUT_MESSAGE =
  'PreToolUse hook did not respond before its timeout (host client may be unreachable). The tool call was not executed; other configured hooks may not have completed.'

export async function* runPreToolUseHooks(
  toolUseContext: ToolUseContext,
  tool: Tool,
  processedInput: Record<string, unknown>,
  toolUseID: string,
  messageId: string,
  requestId: string | undefined,
  mcpServerType: McpServerType,
  mcpServerBaseUrl: string | undefined,
  sourceScope: HookSourceScope = 'all',
  managedPass?: ManagedPreToolUsePass,
): AsyncGenerator<
  | {
      type: 'message'
      message: MessageUpdateLazy<
        AttachmentMessage | ProgressMessage<HookProgress>
      >
    }
  | { type: 'hookPermissionResult'; hookPermissionResult: PermissionResult }
  | { type: 'hookUpdatedInput'; updatedInput: Record<string, unknown> }
  | { type: 'preventContinuation'; shouldPreventContinuation: boolean }
  | { type: 'stopReason'; stopReason: string }
  | {
      type: 'additionalContext'
      message: MessageUpdateLazy<AttachmentMessage>
    }
  // the call is left open for `-p --resume`
  | { type: 'defer'; hookName: string }
  // stop execution
  | { type: 'stop'; stopReason?: string }
> {
  const hookStartTime = Date.now()
  // A deny (a hook's decision, its blocking error, or a rewrite that fails
  // validation) stands: later hook results in the same run, and the allow
  // executeHooks repeats after each of them, must not replace it.
  let hookDeny: PermissionResult | undefined
  let deferHook: string | undefined
  try {
    const appState = toolUseContext.getAppState()

    for await (const result of runClassicToolHooks(
      toolUseContext,
      tool,
      'PreToolUse',
      { ...processedInput, tool: tool.name, tool_use_id: toolUseID },
      scope =>
        executePreToolHooks(
          tool.name,
          toolUseID,
          processedInput,
          toolUseContext,
          appState.toolPermissionContext.mode,
          toolUseContext.abortController.signal,
          undefined, // timeoutMs - use default
          toolUseContext.requestPrompt,
          tool.getToolUseSummary?.(processedInput),
          scope,
        ),
      sourceScope,
      managedPass,
    )) {
      try {
        // Like 2.1.311, a block reaches the model only as the tool result,
        // not also as a hook_blocking_error reminder.
        if (
          result.message &&
          !(
            (result.message as unknown as AttachmentMessage).type ===
              'attachment' &&
            (result.message as unknown as AttachmentMessage).attachment.type ===
              'hook_blocking_error'
          )
        ) {
          // @ts-ignore - recovered code
          yield { type: 'message', message: { message: result.message } }
        }
        if (result.blockingError) {
          const denialMessage = getPreToolHookBlockingMessage(
            `PreToolUse:${tool.name}`,
            result.blockingError,
          )
          hookDeny = {
            behavior: 'deny',
            message: denialMessage,
            decisionReason: {
              type: 'hook',
              hookName: `PreToolUse:${tool.name}`,
              reason: denialMessage,
            },
          }
          yield { type: 'hookPermissionResult', hookPermissionResult: hookDeny }
        }
        let updatedInput = result.updatedInput
        if (
          updatedInput !== undefined &&
          result.permissionBehavior !== 'deny' &&
          !checkedClassicRewrites.has(updatedInput)
        ) {
          const checked = await checkHookUpdatedInput(tool, updatedInput, {
            event: 'PreToolUse',
            context: toolUseContext,
            hookSource: result.hookSource,
          })
          if (checked.deny) {
            hookDeny = checked.deny
            yield { type: 'hookPermissionResult', hookPermissionResult: hookDeny }
            continue
          }
          updatedInput = checked.input
        }
        // Check if hook wants to prevent continuation
        if (result.preventContinuation) {
          yield {
            type: 'preventContinuation',
            shouldPreventContinuation: true,
          }
          if (result.stopReason) {
            yield { type: 'stopReason', stopReason: result.stopReason }
          }
        }
        // Check for hook-defined permission behavior
        if (result.permissionBehavior !== undefined) {
          logForDebugging(
            `Hook result has permissionBehavior=${result.permissionBehavior}`,
          )
          const decisionReason: PermissionDecisionReason = {
            type: 'hook',
            hookName: `PreToolUse:${tool.name}`,
            hookSource: result.hookSource,
            reason: result.hookPermissionDecisionReason,
          }
          if (result.permissionBehavior === 'defer') {
            deferHook = result.hookSource || `PreToolUse:${tool.name}`
          } else if (result.permissionBehavior === 'allow') {
            yield {
              type: 'hookPermissionResult',
              hookPermissionResult: hookDeny ?? {
                behavior: 'allow',
                updatedInput,
                decisionReason,
              },
            }
          } else if (result.permissionBehavior === 'ask') {
            yield {
              type: 'hookPermissionResult',
              hookPermissionResult: hookDeny ?? {
                behavior: 'ask',
                updatedInput,
                message:
                  result.hookPermissionDecisionReason ||
                  `Hook PreToolUse:${tool.name} ${getRuleBehaviorDescription(result.permissionBehavior)} this tool`,
                decisionReason,
              },
            }
          } else {
            // deny - updatedInput is irrelevant since tool won't run
            hookDeny = {
              behavior: result.permissionBehavior,
              message:
                result.hookPermissionDecisionReason ||
                `Hook PreToolUse:${tool.name} ${getRuleBehaviorDescription(result.permissionBehavior)} this tool`,
              decisionReason,
            }
            yield { type: 'hookPermissionResult', hookPermissionResult: hookDeny }
          }
        }

        // Yield updatedInput for passthrough case (no permission decision)
        // This allows hooks to modify input while letting normal permission flow continue
        if (updatedInput && result.permissionBehavior === undefined) {
          yield {
            type: 'hookUpdatedInput',
            updatedInput,
          }
        }

        // If hooks provided additional context, add it as a message
        if (result.additionalContexts && result.additionalContexts.length > 0) {
          yield {
            type: 'additionalContext',
            message: {
              message: createAttachmentMessage({
                type: 'hook_additional_context',
                content: result.additionalContexts,
                hookName: `PreToolUse:${tool.name}`,
                toolUseID,
                hookEvent: 'PreToolUse',
              }),
            },
          }
        }

        // Check if we were aborted during hook execution
        if (toolUseContext.abortController.signal.aborted) {
          logEvent('tengu_pre_tool_hooks_cancelled', {
            toolName: sanitizeToolNameForAnalytics(tool.name),

            queryChainId: toolUseContext.queryTracking
              ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            queryDepth: toolUseContext.queryTracking?.depth,
          })
          yield {
            type: 'message',
            message: {
              message: createAttachmentMessage({
                type: 'hook_cancelled',
                hookName: `PreToolUse:${tool.name}`,
                toolUseID,
                hookEvent: 'PreToolUse',
              }),
            },
          }
          yield { type: 'stop' }
          return
        }
      } catch (error) {
        logError(error)
        const durationMs = Date.now() - hookStartTime
        logEvent('tengu_pre_tool_hook_error', {
          messageID:
            messageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          toolName: sanitizeToolNameForAnalytics(tool.name),
          isMcp: tool.isMcp ?? false,
          duration: durationMs,

          queryChainId: toolUseContext.queryTracking
            ?.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          queryDepth: toolUseContext.queryTracking?.depth,
          ...(mcpServerType
            ? {
                mcpServerType:
                  mcpServerType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              }
            : {}),
          ...(requestId
            ? {
                requestId:
                  requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              }
            : {}),
        })
        yield {
          type: 'message',
          message: {
            message: createAttachmentMessage({
              type: 'hook_error_during_execution',
              content: formatError(error),
              hookName: `PreToolUse:${tool.name}`,
              toolUseID: toolUseID,
              hookEvent: 'PreToolUse',
            }),
          },
        }
        yield { type: 'stop' }
      }
    }
  } catch (error) {
    // The turn was not interrupted, so the abort is a hook's own timeout: an
    // SDK callback its host never answered. The call must not go ahead.
    if (isAbortError(error) && !toolUseContext.abortController.signal.aborted) {
      logForDebugging('PreToolUse hook timed out (per-hook abort)')
      if (hookDeny) {
        yield { type: 'hookPermissionResult', hookPermissionResult: hookDeny }
      } else {
        yield { type: 'stop', stopReason: PRE_TOOL_HOOK_TIMEOUT_MESSAGE }
      }
      return
    }
    // An interrupt aborts the hooks too; that is not a hook failure.
    if (!isAbortError(error)) logError(error)
    yield { type: 'stop' }
    return
  }
  if (deferHook && !hookDeny) {
    yield { type: 'defer', hookName: deferHook }
  }
}
