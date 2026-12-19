import type { ToolPermissionContext } from '../../Tool.js'
import type { PermissionMode } from '../../types/permissions.js'
import { logForDebugging } from '../../utils/debug.js'
import { permissionRuleValueFromString } from '../../utils/permissions/permissionRuleParser.js'
import {
  getAutoModeUnavailableReason,
  stripDangerousPermissionsForAutoMode,
} from '../../utils/permissions/permissionSetup.js'
import { isPlanModeAvailable, PLAN_MODE_DISABLED_MESSAGE } from '../../utils/planModeV2.js'
import { WEB_FETCH_TOOL_NAME } from '../WebFetchTool/prompt.js'

const AGENT_PERMISSION_MODE_RANK: Record<PermissionMode, number> = {
  plan: 0,
  bubble: 1,
  default: 1,
  dontAsk: 1,
  acceptEdits: 2,
  auto: 3,
  bypassPermissions: 4,
}

export function shouldBubbleAgentPermissionPrompts(
  requestedMode: PermissionMode | undefined,
): boolean {
  return requestedMode === 'bubble'
}

// Official 2.1.292: a definition's permissionMode never replaces a parent in
// bypassPermissions, acceptEdits or auto, never grants bypassPermissions,
// bubble keeps a plan/dontAsk parent's mode, and auto keeps the parent's mode
// while auto mode is unavailable.
export function resolveDeclaredAgentPermissionMode(
  parentMode: PermissionMode,
  declaredMode: PermissionMode | undefined,
): PermissionMode {
  if (
    !declaredMode ||
    parentMode === 'bypassPermissions' ||
    parentMode === 'acceptEdits' ||
    parentMode === 'auto' ||
    declaredMode === 'bypassPermissions' ||
    (declaredMode === 'bubble' &&
      (parentMode === 'plan' || parentMode === 'dontAsk'))
  ) {
    return parentMode
  }
  if (declaredMode === 'auto') {
    const reason = getAutoModeUnavailableReason()
    if (reason !== null) {
      logForDebugging(
        `Subagent definition's permissionMode would put it in auto mode, but auto mode is unavailable to this subagent (reason=${reason}); keeping parent mode '${parentMode}'.`,
        { level: 'warn' },
      )
      return parentMode
    }
  }
  return declaredMode
}

// An explicit Agent/workflow mode is a ceiling: the agent runs in the
// requested mode while the parent's mode ranks at least as high, otherwise in
// the parent's mode. Re-evaluated against the parent's current mode, so the
// agent follows the parent widening (up to the ceiling) and narrowing.
export function capAgentPermissionMode(
  parentMode: PermissionMode,
  requestedMode: PermissionMode,
): PermissionMode {
  if (parentMode === 'auto' && requestedMode === 'acceptEdits') return parentMode
  return AGENT_PERMISSION_MODE_RANK[requestedMode] <=
    AGENT_PERMISSION_MODE_RANK[parentMode]
    ? requestedMode
    : parentMode
}

export function applyRequestedAgentPermissionMode(
  context: ToolPermissionContext,
  requestedMode: PermissionMode,
): ToolPermissionContext {
  const mode = capAgentPermissionMode(context.mode, requestedMode)

  if (mode === 'plan' && context.mode !== 'plan' && !isPlanModeAvailable()) {
    throw new Error(PLAN_MODE_DISABLED_MESSAGE)
  }
  return mode === context.mode ? context : { ...context, mode }
}

// The parent's context in the agent's mode. Like the main session entering
// auto, an agent that runs in auto while its parent does not ignores allow
// rules that would let it skip the classifier.
export function withAgentPermissionMode(
  parent: ToolPermissionContext,
  mode: PermissionMode,
): ToolPermissionContext {
  if (parent.mode === mode) return parent
  const context = { ...parent, mode }
  return mode === 'auto' ? stripDangerousPermissionsForAutoMode(context) : context
}

/**
 * Builds `alwaysAllowRules` for a subagent with an explicit `allowedTools` list.
 * Official 2.1.347 preserves configured `WebFetch(...)` domain allow rules across
 * settings and session sources whenever the subagent's allowed tools include
 * WebFetch, so helper subagents (`claude-code-guide`, web-fetch workers, custom
 * agents with `tools: [..., 'WebFetch']`) inherit domain allow rules instead of
 * losing them when `alwaysAllowRules` is scoped.
 */
export function buildSubagentAlwaysAllowRules(
  parentRules: ToolPermissionContext['alwaysAllowRules'],
  allowedTools: readonly string[],
  commandRules?: readonly string[],
): ToolPermissionContext['alwaysAllowRules'] {
  const hasWebFetch = allowedTools.some(
    spec => permissionRuleValueFromString(spec).toolName === WEB_FETCH_TOOL_NAME,
  )
  type RuleKey = keyof ToolPermissionContext['alwaysAllowRules']
  const preservedBySource: Partial<Record<RuleKey, string[]>> = {
    ...(parentRules.cliArg !== undefined
      ? { cliArg: [...parentRules.cliArg] }
      : {}),
    session: [...allowedTools],
    ...(commandRules && commandRules.length > 0
      ? { command: [...new Set(commandRules)] }
      : {}),
  }
  if (!hasWebFetch) {
    return preservedBySource
  }
  for (const [source, rules] of Object.entries(parentRules) as Array<
    [RuleKey, readonly string[] | undefined]
  >) {
    if (!rules || source === 'cliArg') continue
    const webFetchRules = rules.filter(rule => {
      const parsed = permissionRuleValueFromString(rule)
      return (
        parsed.toolName === WEB_FETCH_TOOL_NAME &&
        (source !== 'session' || parsed.ruleContent !== undefined)
      )
    })
    if (webFetchRules.length === 0) continue
    preservedBySource[source] = [
      ...new Set([...(preservedBySource[source] ?? []), ...webFetchRules]),
    ]
  }
  return preservedBySource
}

