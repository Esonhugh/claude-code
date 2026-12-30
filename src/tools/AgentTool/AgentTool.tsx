import { parkAgentForChildren } from './backgroundOwner.js'
import { WORKFLOW_SUBAGENT_TYPE } from '../WorkflowTool/constants.js'
import { feature } from 'bun:bundle'
import * as React from 'react'
import { buildTool, type ToolDef, toolMatchesName, type Tools } from 'src/Tool.js'
import { SEND_MESSAGE_TOOL_NAME } from '../SendMessageTool/constants.js'
import type {
  AssistantMessage,
  Message as MessageType,
  NormalizedUserMessage,
} from 'src/types/message.js'
import { getQuerySourceForAgent } from 'src/utils/promptCategory.js'
import { z } from 'zod/v4'
import {
  clearInvokedSkillsForAgent,
  getForwardSubagentText,
  getSdkAgentProgressSummariesEnabled,
  getIsNonInteractiveSession,
} from '../../bootstrap/state.js'
import {
  enhanceSystemPromptWithEnvDetails,
  getSystemPrompt,
} from '../../constants/prompts.js'
import { isCoordinatorMode } from '../../coordinator/coordinatorMode.js'
import { startAgentSummarization } from '../../services/AgentSummary/agentSummary.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../../services/analytics/growthbook.js'
import { restoreModAgentSpawnInput, validateModAgentSpawnInput } from '../../services/mods/agents.js'
import { isAgentOffered, providerForAgent } from '../../services/mods/agentOffer.js'
import type { ModInput } from '../../services/mods/types.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import { clearDumpState } from '../../services/api/dumpPrompts.js'
import {
  addAgentTaskWarning,
  completeAgentTask as completeAsyncAgent,
  createActivityDescriptionResolver,
  createProgressTracker,
  enqueueAgentNotification,
  failAgentTask as failAsyncAgent,
  getProgressUpdate,
  isLocalAgentTask,
  killAsyncAgent,
  publishAgentProgress,
  refreshLastAssistantProgress,
  registerAgentForeground,
  registerAsyncAgent,
  unregisterAgentForeground,
  updateProgressFromMessage,
} from '../../tasks/LocalAgentTask/LocalAgentTask.js'
import {
  checkRemoteAgentEligibility,
  formatPreconditionError,
  getRemoteTaskSessionUrl,
  registerRemoteAgentTask,
} from '../../tasks/RemoteAgentTask/RemoteAgentTask.js'
import { assembleToolPool } from '../../tools.js'
import { asAgentId, toAgentId } from '../../types/ids.js'
import { runWithAgentContext } from '../../utils/agentContext.js'
import { assertSubagentCapacity, takeSubagentConcurrencySlot } from '../../utils/subagentConcurrency.js'
import { isAgentSwarmsEnabled } from '../../utils/agentSwarmsEnabled.js'
import { getCwd, runWithCwdOverride } from '../../utils/cwd.js'
import { logForDebugging } from '../../utils/debug.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { EFFORT_LEVELS, getDefaultEffortForModel, isEffortLevel, type EffortValue } from '../../utils/effort.js'
import { getAPIProvider } from '../../utils/model/providers.js'
import { AbortError, errorMessage, isAbortError, toError } from '../../utils/errors.js'
import type { CacheSafeParams } from '../../utils/forkedAgent.js'
import { lazySchema } from '../../utils/lazySchema.js'
import {
  createUserMessage,
  isSyntheticMessage,
  normalizeMessages,
} from '../../utils/messages.js'
import { frameSubagentHandback, isHandbackProvenanceEnabled } from '../../utils/subagentHandback.js'
import {
  getAgentDefinitionModel,
  getAgentModel,
} from '../../utils/model/agent.js'
import { getRuntimeMainLoopModel } from '../../utils/model/model.js'
import { doesMostRecentAssistantMessageExceed200k } from '../../utils/tokens.js'
import { permissionModeSchema } from '../../utils/permissions/PermissionMode.js'
import {
  isPlanModeAvailable,
  PLAN_MODE_DISABLED_MESSAGE,
} from '../../utils/planModeV2.js'
import type { PermissionResult } from '../../utils/permissions/PermissionResult.js'
import { filterDeniedAgents } from '../../utils/permissions/permissions.js'
import { enqueueSdkEvent, reportTaskOnlyThroughWorkflow } from '../../utils/sdkEventQueue.js'
import { clearAgentMetadataWorktree } from '../../utils/sessionStorage.js'
import { sleep } from '../../utils/sleep.js'
import { ensureSessionTeam } from '../../utils/swarm/sessionTeam.js'
import { readTeamFileAsync } from '../../utils/swarm/teamHelpers.js'
import { buildEffectiveSystemPrompt } from '../../utils/systemPrompt.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import { getTaskOutputPath } from '../../utils/task/diskOutput.js'
import { getParentSessionId, isTeammate } from '../../utils/teammate.js'
import { isInProcessTeammate } from '../../utils/teammateContext.js'
import { teleportToRemote } from '../../utils/teleport.js'
import { getAssistantMessageContentLength } from '../../utils/tokens.js'
import { createAgentId } from '../../utils/uuid.js'
import {
  createAgentWorktree,
  hasWorktreeChanges,
  removeAgentWorktree,
} from '../../utils/worktree.js'
import { BASH_TOOL_NAME } from '../BashTool/toolName.js'
import { BackgroundHint } from '../BashTool/UI.js'
import { FILE_READ_TOOL_NAME } from '../FileReadTool/prompt.js'
import { spawnTeammate } from '../shared/spawnMultiAgent.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from '../SyntheticOutputTool/SyntheticOutputTool.js'
import {
  applyWorkflowBashCommandClamp,
  WORKFLOW_BASH_CLAMP_NO_BASH_MESSAGE,
  workflowPolicyDisallowedTools,
} from '../WorkflowTool/workflowAgentToolPolicy.js'
import { setAgentColor } from './agentColorManager.js'
import {
  agentReportOf,
  type AgentReportTarget,
  agentToolResultSchema,
  applyAgentReport,
  withSubagentToolsUsed,
  agentResultReport,
  backgroundHandoffReview,
  emitTaskProgress,
  extractPartialResult,
  finalizeAgentTool,
  AgentApiError,
  agentApiTerminationText,
  getAgentTerminalError,
  getLastToolUseName,
  notifyAgentEnd,
  parkedAgentEnd,
  reportAgentEnd,
  reportedAgentMessage,
  resolveAgentTools,
  reviewAgentHandoff,
  runAsyncAgentLifecycle,
  reportObservedAgentProgress,
  unreviewedAgentReport,
  withAgentReportSnapshot,
} from './agentToolUtils.js'
import { GENERAL_PURPOSE_AGENT } from './built-in/generalPurposeAgent.js'
import { normalizeAgentType, resolveAgentType } from './agentTypeResolver.js'
import {
  getAvailableMcpServerNames,
  getMissingRequiredMcpServers,
} from './mcpAvailability.js'
import {
  AGENT_TOOL_NAME,
  LEGACY_AGENT_TOOL_NAME,
  ONE_SHOT_BUILTIN_AGENT_TYPES,
} from './constants.js'
import {
  buildForkedMessages,
  buildWorktreeNotice,
  FORK_AGENT,
  getForkAgentAvailability,
  isForkAsyncDefault,
  isForkSubagentEnabled,
  isInForkChild,
} from './forkSubagent.js'
import type { AgentDefinition } from './loadAgentsDir.js'
import {
  filterAgentsByMcpRequirements,
  isBuiltInAgent,
} from './loadAgentsDir.js'
import { getPrompt } from './prompt.js'
import { runAgent } from './runAgent.js'
import {
  applyRequestedAgentPermissionMode,
  resolveDeclaredAgentPermissionMode,
  shouldBubbleAgentPermissionPrompts,
} from './permissionMode.js'
import {
  assertCanSpawnNestedSubagent,
  getCurrentSubagentDepth,
  getNextSubagentDepth,
} from './subagentDepth.js'
import { subagentStats, type SubagentRefusal } from './subagentStats.js'
import {
  renderGroupedAgentToolUse,
  renderToolResultMessage,
  renderToolUseErrorMessage,
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolUseRejectedMessage,
  renderToolUseTag,
  userFacingName,
  userFacingNameBackgroundColor,
} from './UI.js'

/** CLAUDE_CODE_SUBAGENT_EFFORT: the workers' effort when neither the call nor the agent sets one (a `claude web` project's task default). */
function subagentEffortFromEnv(): EffortValue | undefined {
  const value = process.env.CLAUDE_CODE_SUBAGENT_EFFORT?.trim()
  return value && isEffortLevel(value) ? value : undefined
}

/* eslint-disable @typescript-eslint/no-require-imports */
const proactiveModule =
  feature('PROACTIVE') || feature('KAIROS')
    ? (require('../../proactive/index.js') as typeof import('../../proactive/index.js'))
    : null
/* eslint-enable @typescript-eslint/no-require-imports */

// Progress display constants (for showing background hint)
const PROGRESS_THRESHOLD_MS = 2000 // Show background hint after 2 seconds

// Check if background tasks are disabled at module load time
const isBackgroundTasksDisabled =
  // eslint-disable-next-line custom-rules/no-process-env-top-level -- Intentional: schema must be defined at module load
  isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS)

export function normalizeAgentDescription(description: string): string {
  return description.replace(/\s+/g, ' ').trim()
}

export function shouldPreserveAgentToolUseResults({
  isNonInteractiveSession,
}: {
  isNonInteractiveSession: boolean
}): boolean {
  return !isNonInteractiveSession
}

// Auto-background agent tasks after this many ms (0 = disabled)
// Enabled by env var OR GrowthBook gate (checked lazily since GB may not be ready at module load)
function getAutoBackgroundMs(): number {
  if (
    isEnvTruthy(process.env.CLAUDE_AUTO_BACKGROUND_TASKS) ||
    getFeatureValue_CACHED_MAY_BE_STALE('tengu_auto_background_agents', false)
  ) {
    return 120_000
  }
  return 0
}

// Multi-agent type constants are defined inline inside gated blocks to enable dead code elimination

// Base input schema without multi-agent parameters
const baseInputSchema = lazySchema(() =>
  z.object({
    description: z
      .string()
      .describe('A short (3-5 word) description of the task'),
    prompt: z.string().describe('The task for the agent to perform'),
    subagent_type: z
      .string()
      .optional()
      .describe('The type of specialized agent to use for this task'),
    model: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Optional model override: an alias (sonnet, opus, haiku), a full model ID, or inherit. Takes precedence over the agent definition's model frontmatter. CLAUDE_CODE_SUBAGENT_MODEL takes precedence over this override. If omitted, uses the agent definition's model or the default agent/teammate selection.",
      ),
    effort: z
      .union([z.enum(EFFORT_LEVELS), z.number().int()])
      .optional()
      .describe(
        "Optional reasoning effort override. Takes precedence over the agent definition's effort. If omitted, uses the agent definition's effort or inherits the caller's effort. The session effort environment override still applies.",
      ),
    run_in_background: z
      .boolean()
      .optional()
      .describe(
        'Agents run in the background by default. Set to false to wait in the foreground. You will be notified when a background agent completes.',
      ),
  }),
)

// Full schema combining base + multi-agent params + isolation
const fullInputSchema = lazySchema(() => {
  // Multi-agent parameters
  const multiAgentInputSchema = z.object({
    // Same rule as official: resumeInProcessTeammate only restores names in
    // this shape, so spawn refuses the rest. An empty name still means none.
    name: z
      .string()
      .regex(/^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,63})?$/, { message: 'name must start with a letter or digit and contain only letters, digits, underscores, or hyphens (max 64 chars)' })
      .refine(name => !['main', 'team-lead', 'user', 'system'].includes(name.toLowerCase()) && toAgentId(name.toLowerCase()) === null, { message: 'name must not be a reserved name ("main", "team-lead", "user" or "system", in any spelling) or have the shape of an agent id — those already address an agent directly' })
      .optional()
      .describe(
        'Name for the spawned agent. Makes it addressable via SendMessage({to: name}) while running.',
      ),
    team_name: z
      .string()
      .optional()
      .describe('Deprecated; ignored. The session has a single implicit team.'),
    mode: permissionModeSchema()
      .optional()
      .describe(
        'Permission mode for spawned teammate. Omit to inherit the caller mode. A bypassPermissions caller always remains bypassPermissions. Otherwise, use "plan" only when plan approval is required.',
      ),
  })

  return baseInputSchema()
    .merge(multiAgentInputSchema)
    .extend({
      isolation: (isAnt()
        ? z.enum(['', 'worktree', 'remote'])
        : z.enum(['', 'worktree'])
      )
        .optional()
        .describe(
          isAnt()
            ? 'Isolation mode. Use "" for no isolation. "worktree" creates a temporary git worktree so the agent works on an isolated copy of the repo. "remote" launches the agent in a remote cloud environment (always runs in background; availability is gated).'
            : 'Isolation mode. Use "" for no isolation. "worktree" creates a temporary git worktree so the agent works on an isolated copy of the repo.',
        ),
      cwd: z
        .string()
        .optional()
        .describe(
          'Absolute path to run the agent in. Overrides the working directory for all filesystem and shell operations within this agent. Mutually exclusive with isolation: "worktree".',
        ),
    })
})

// Strip optional fields from the schema when the backing feature is off so
// the model never sees them. Done via .omit() rather than conditional spread
// inside .extend() because the spread-ternary breaks Zod's type inference
// (field type collapses to `unknown`). The ternary return produces a union
// type, but call() destructures via the explicit AgentToolInput type below
// which always includes all optional fields.
const planEnabledSchema = lazySchema(() => feature('KAIROS')
  ? fullInputSchema()
  : fullInputSchema().omit({ cwd: true }))
const backgroundDisabledInputSchema = lazySchema(() => planEnabledSchema().omit({ run_in_background: true }))
const planDisabledSchema = lazySchema(() => planEnabledSchema().extend({
  mode: permissionModeSchema()
    .exclude(['plan'])
    .optional()
    .describe('Permission mode for spawned teammate. Omit to inherit the caller mode. A bypassPermissions caller always remains bypassPermissions.'),
}))
const planAndBackgroundDisabledInputSchema = lazySchema(() => planDisabledSchema().omit({ run_in_background: true }))
// Cache schema variants, not the startup decision: imports can request the
// schema before CLI bootstrap sets the session's interactive mode.
function planEnabledInputSchema() {
  return isBackgroundTasksDisabled || isForkAsyncDefault()
    ? backgroundDisabledInputSchema()
    : planEnabledSchema()
}
function planDisabledInputSchema() {
  return isBackgroundTasksDisabled || isForkAsyncDefault()
    ? planAndBackgroundDisabledInputSchema()
    : planDisabledSchema()
}

type ProviderInputSchema = ReturnType<typeof planEnabledInputSchema> | ReturnType<typeof planDisabledInputSchema>
function withAnthropicEffort(schema: ProviderInputSchema) {
  return schema.extend({
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max'])
      .optional()
      .describe(baseInputSchema().shape.effort.description!),
  })
}
const anthropicInputSchemas = new WeakMap<ProviderInputSchema, ReturnType<typeof withAnthropicEffort>>()

export function inputSchema() {
  const schema = isPlanModeAvailable()
    ? planEnabledInputSchema()
    : planDisabledInputSchema()
  // Restrict model requests; configured/ inherited effort keeps its wider type.
  if (getAPIProvider() === 'openai') return schema
  let anthropicSchema = anthropicInputSchemas.get(schema)
  if (!anthropicSchema) {
    anthropicSchema = withAnthropicEffort(schema)
    anthropicInputSchemas.set(schema, anthropicSchema)
  }
  return anthropicSchema
}
type InputSchema = ReturnType<typeof inputSchema>

// Explicit type widens the schema inference to always include all optional
// fields even when .omit() strips them for gating (cwd, run_in_background).
// subagent_type is optional and defaults to general-purpose in every mode.
// The synthetic fork is always selected explicitly.
type AgentToolInput = z.infer<ReturnType<typeof baseInputSchema>> & {
  name?: string
  team_name?: string
  mode?: z.infer<ReturnType<typeof permissionModeSchema>>
  isolation?: '' | 'worktree' | 'remote'
  cwd?: string
}

// Output schema - multi-agent spawned schema added dynamically at runtime when enabled
export const outputSchema = lazySchema(() => {
  const syncOutputSchema = agentToolResultSchema().extend({
    status: z.literal('completed'),
    prompt: z.string(),
    canContinueAgent: z.boolean().optional(),
  })

  const asyncOutputSchema = z.object({
    status: z.literal('async_launched'),
    agentId: z.string().describe('The ID of the async agent'),
    description: z.string().describe('The description of the task'),
    resolvedModel: z.string().describe('The resolved model for the agent'),
    prompt: z.string().describe('The prompt for the agent'),
    outputFile: z
      .string()
      .describe('Path to the output file for checking agent progress'),
    canReadOutputFile: z
      .boolean()
      .optional()
      .describe(
        'Whether the calling agent has Read/Bash tools to check progress',
      ),
    canContinueAgent: z.boolean().optional(),
  })

  return z.union([syncOutputSchema, asyncOutputSchema])
})
type OutputSchema = ReturnType<typeof outputSchema>
type Output = z.input<OutputSchema>

export function buildAgentLaunchDebugParams({
  requestedType,
  selectedAgentType,
  matchKind,
  description,
  name,
  model,
  effort,
  permissionMode,
  runInBackground,
  selectedAgentBackground,
  isAsync,
  isolation,
  cwd,
  toolUseId,
  requiredMcpServers,
  availableMcpServers,
  childSubagentDepth,
  availableToolNames,
  agentDepth,
  parentAgentId,
  spawnDepth,
  agentSystemPromptChars,
}: {
  requestedType: string
  selectedAgentType: string
  matchKind: 'fork' | 'exact' | 'normalized'
  description: string
  name?: string
  model: string
  effort?: EffortValue
  permissionMode?: string
  runInBackground: boolean
  selectedAgentBackground: boolean
  isAsync: boolean
  isolation?: string
  cwd?: string
  toolUseId?: string
  requiredMcpServers: readonly string[]
  availableMcpServers: readonly string[]
  childSubagentDepth: number
  availableToolNames: readonly string[]
  agentDepth?: number
  parentAgentId?: string
  spawnDepth: number
  agentSystemPromptChars?: number
}): Record<string, unknown> {
  return {
    requestedType,
    selectedAgentType,
    matchKind,
    hasDescription: description.length > 0,
    descriptionLength: description.length,
    hasName: name !== undefined,
    nameLength: name?.length,
    model,
    ...(effort !== undefined && { effort }),
    permissionMode,
    runInBackground,
    selectedAgentBackground,
    isAsync,
    isolation,
    cwd,
    toolUseId,
    requiredMcpServers,
    availableMcpServers,
    childSubagentDepth,
    availableToolNames,
    agentDepth,
    parentAgentId,
    spawnDepth,
    agentSystemPromptChars,
  }
}

// Private type for teammate spawn results - excluded from exported schema for dead code elimination
// The 'teammate_spawned' status string is only included when ENABLE_AGENT_SWARMS is true
type TeammateSpawnedOutput = {
  status: 'teammate_spawned'
  prompt: string
  teammate_id: string
  agent_id: string
  agent_type?: string
  model?: string
  name: string
  color?: string
  tmux_session_name: string
  tmux_window_name: string
  tmux_pane_id: string
  team_name?: string
  is_splitpane?: boolean
  plan_mode_required?: boolean
}

// Combined output type including both public and internal types
// Note: TeammateSpawnedOutput type is fine - TypeScript types are erased at compile time
// Private type for remote-launched results — excluded from exported schema
// like TeammateSpawnedOutput for dead code elimination purposes. Exported
// for UI.tsx to do proper discriminated-union narrowing instead of ad-hoc casts.
export type RemoteLaunchedOutput = {
  status: 'remote_launched'
  taskId: string
  sessionUrl: string
  description: string
  prompt: string
  outputFile: string
}

type InternalOutput = Output | TeammateSpawnedOutput | RemoteLaunchedOutput

import type { AgentToolProgress, ShellProgress } from '../../types/tools.js'
import { isAnt } from 'src/utils/userType.js'

// AgentTool forwards both its own progress events and shell progress
// events from the sub-agent so the SDK receives tool_progress updates during bash/powershell runs.
export type Progress = AgentToolProgress | ShellProgress

export const AgentTool = buildTool({
  async prompt({
    agents,
    tools,
    getToolPermissionContext,
    allowedAgentTypes,
    modsSnapshot,
    signal,
  }) {
    const toolPermissionContext = await getToolPermissionContext()

    // Get MCP servers that have tools available
    const mcpServersWithTools: string[] = []
    for (const tool of tools) {
      if (tool.name?.startsWith('mcp__')) {
        const parts = tool.name.split('__')
        const serverName = parts[1]
        if (serverName && !mcpServersWithTools.includes(serverName)) {
          mcpServersWithTools.push(serverName)
        }
      }
    }

    // Filter agents: first by MCP requirements, then by permission rules
    const agentsWithMcpRequirementsMet = filterAgentsByMcpRequirements(
      agents,
      mcpServersWithTools,
    )
    const filteredAgents = filterDeniedAgents(
      agentsWithMcpRequirementsMet,
      toolPermissionContext,
      AGENT_TOOL_NAME,
    )

    const isCoordinator = isCoordinatorMode()
    return await getPrompt(filteredAgents, isCoordinator, allowedAgentTypes, {
      snapshot: modsSnapshot,
      signal,
    })
  },
  name: AGENT_TOOL_NAME,
  searchHint: 'delegate work to a subagent',
  aliases: [LEGACY_AGENT_TOOL_NAME],
  maxResultSizeChars: 100_000,
  async description() {
    return 'Launch a new agent'
  },
  get inputSchema(): InputSchema {
    return planEnabledInputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async call(
    {
      prompt,
      subagent_type,
      description,
      model: modelParam,
      effort,
      run_in_background,
      name,
      team_name,
      mode: spawnMode,
      isolation,
      cwd,
    }: AgentToolInput,
    toolUseContext,
    canUseTool,
    assistantMessage,
    onProgress?,
  ) {
    const parentMessage = assistantMessage as AssistantMessage | undefined
    const startTime = Date.now()
    description = normalizeAgentDescription(description)
    // Like official 2.1.329: a coordinator's worker takes the model it asks for, unless the session forces inheritance.
    let model =
      isCoordinatorMode() && isEnvTruthy(process.env.CLAUDE_CODE_COORDINATOR_FORCE_WORKER_INHERIT_MODEL)
        ? undefined
        : modelParam
    // result.subagent_stats counts the model's own Agent calls, not workflow agents.
    const requestedBackground = run_in_background
    const countsInSubagentStats = toolUseContext.workflowAgentSystemPrompt === undefined
    const refusedFor = (reason: SubagentRefusal, check: () => void) => {
      try {
        check()
      } catch (error) {
        if (countsInSubagentStats) subagentStats().recordRefused(reason)
        throw error
      }
    }

    // Get app state for permission mode and agent filtering.
    const appState = toolUseContext.getAppState()
    const requestedPermissionContext =
      spawnMode && appState.toolPermissionContext.mode !== 'bypassPermissions'
        ? applyRequestedAgentPermissionMode(appState.toolPermissionContext, spawnMode)
        : appState.toolPermissionContext
    // In-process teammates get a no-op setAppState; setAppStateForTasks
    // reaches the root store so task registration/progress/kill stay visible.
    const rootSetAppState =
      toolUseContext.setAppStateForTasks ?? toolUseContext.setAppState

    if (!name?.trim()) {
      name = undefined
    }
    if (!team_name?.trim()) {
      team_name = undefined
    }

    // Check if user is trying to use agent teams without access
    if (team_name && !isAgentSwarmsEnabled()) {
      throw new Error('Agent Teams is not yet available on your plan.')
    }

    const isCurrentInProcessTeammate = isInProcessTeammate()

    // Teammates (in-process or tmux) passing `name` would trigger spawnTeammate()
    // below, but TeamFile.members is a flat array with one leadAgentId — nested
    // teammates land in the roster with no provenance and confuse the lead.
    if ((isTeammate() || isCurrentInProcessTeammate) && name) {
      throw new Error(
        'Teammates cannot spawn other teammates — the team roster is flat. To spawn a subagent instead, omit the `name` parameter.',
      )
    }
    // In-process teammates cannot spawn background agents (their lifecycle is
    // tied to the leader's process). Tmux teammates are separate processes and
    // can manage their own background agents.
    if (isCurrentInProcessTeammate && run_in_background === true) {
      throw new Error(
        'In-process teammates cannot spawn background agents. Use run_in_background=false for synchronous subagents.',
      )
    }

    const allAgents = toolUseContext.options.agentDefinitions.activeAgents
    const { allowedAgentTypes } = toolUseContext.options.agentDefinitions
    const effectiveType = subagent_type ?? GENERAL_PURPOSE_AGENT.agentType
    const requestedFork = normalizeAgentType(effectiveType) === FORK_AGENT.agentType
    const forkAvailability = getForkAgentAvailability({
      activeAgents: allAgents, allowedAgentTypes,
      permissionContext: appState.toolPermissionContext,
      innerCall: toolUseContext.innerCall,
    })
    if (requestedFork && forkAvailability.denyRule) {
      throw new Error(`Agent type 'fork' has been denied by permission rule 'Agent(fork)' from ${forkAvailability.denyRule.source}.`)
    }
    const isForkPath = requestedFork && forkAvailability.available

    if (!isForkPath) {
      refusedFor('depth_limit', () => assertCanSpawnNestedSubagent(toolUseContext.options))
    }

    let selectedAgent: AgentDefinition
    let selectedAgentMatchKind: 'fork' | 'exact' | 'normalized'
    if (isForkPath) {
      if (isolation === 'remote') {
        throw new Error('Fork cannot use isolation: "remote" — a remote session cannot inherit the conversation context. Omit isolation (or use "worktree"), or spawn a named agent type for remote work.')
      }
      // Recursive fork guard: fork children keep the Agent tool in their
      // pool for cache-identical tool defs, so reject fork attempts at call
      // time. Primary check is querySource (compaction-resistant — set on
      // context.options at spawn time, survives autocompact's message
      // rewrite). Message-scan fallback catches any path where querySource
      // wasn't threaded.
      if (
        toolUseContext.options.querySource ===
          `agent:builtin:${FORK_AGENT.agentType}` ||
        isInForkChild(toolUseContext.messages)
      ) {
        throw new Error(
          'Fork is not available inside a forked worker. Complete your task directly using your tools.',
        )
      }
      selectedAgent = FORK_AGENT
      selectedAgentMatchKind = 'fork'
    } else {
      if (subagent_type === undefined) {
        const matches = allAgents.filter(agent => normalizeAgentType(agent.agentType) === normalizeAgentType(GENERAL_PURPOSE_AGENT.agentType))
        const exact = matches.find(agent => agent.agentType === GENERAL_PURPOSE_AGENT.agentType)
        const defaultAgent = exact ?? (matches.length === 1 ? matches[0] : undefined)
        if (!defaultAgent || !(allowedAgentTypes?.includes(defaultAgent.agentType) ?? true)) {
          const offered = filterDeniedAgents(allowedAgentTypes ? allAgents.filter(agent => allowedAgentTypes.includes(agent.agentType)) : allAgents, appState.toolPermissionContext, AGENT_TOOL_NAME)
          const available = await Promise.all(offered.map(async agent => await isAgentOffered(agent, { snapshot: toolUseContext.modsSnapshot, signal: toolUseContext.abortController.signal }) ? agent.agentType : undefined))
          const names = available.filter((name): name is string => name !== undefined)
          if (forkAvailability.available && isolation !== 'remote' && toolUseContext.options.querySource !== 'agent:builtin:fork' && !isInForkChild(toolUseContext.messages)) names.unshift(FORK_AGENT.agentType)
          throw new Error(`subagent_type is required: the general-purpose agent is not available in this session. Available agents: ${names.join(', ') || 'none'}`)
        }
      }
      const resolution = resolveAgentType({
        requestedType: effectiveType,
        activeAgents: allAgents,
        allowedAgentTypes,
        permissionContext: appState.toolPermissionContext,
      })
      selectedAgent = resolution.agent
      selectedAgentMatchKind = resolution.matchKind
      if (
        !(await isAgentOffered(selectedAgent, {
          snapshot: toolUseContext.modsSnapshot,
          signal: toolUseContext.abortController.signal,
        }))
      ) {
        throw new Error(`Agent type '${selectedAgent.agentType}' is not offered`)
      }
    }

    // Same lifecycle constraint as the run_in_background guard above, but for
    // agent definitions that force background via `background: true`. Checked
    // here because selectedAgent is only now resolved.
    if (isCurrentInProcessTeammate && selectedAgent.background === true) {
      throw new Error(
        `In-process teammates cannot spawn background agents. Agent '${selectedAgent.agentType}' has background: true in its definition.`,
      )
    }

    const explicitPermissionMode =
      appState.toolPermissionContext.mode !== 'bypassPermissions' &&
      spawnMode &&
      requestedPermissionContext.mode === spawnMode
        ? spawnMode
        : undefined
    const permissionMode =
      explicitPermissionMode ??
      resolveDeclaredAgentPermissionMode(
        appState.toolPermissionContext.mode,
        selectedAgent.permissionMode,
      )
    if (
      permissionMode === 'plan' &&
      appState.toolPermissionContext.mode !== 'plan' &&
      !isPlanModeAvailable()
    ) {
      throw new Error(PLAN_MODE_DISABLED_MESSAGE)
    }
    const wantsTeammate = Boolean(name && !isForkPath && !isolation && !cwd)
    let teamName = appState.teamContext?.teamName
    // Official 2.1.311: with Agent Teams on, a named agent is a teammate of
    // the implicit session team, which is created on first use.
    if (!teamName && wantsTeammate && isAgentSwarmsEnabled()) {
      teamName = await ensureSessionTeam(
        toolUseContext.getAppState,
        toolUseContext.setAppState,
      )
    }
    let shouldSpawnTeammate = Boolean(teamName && wantsTeammate)
    if (teamName && shouldSpawnTeammate) {
      const teamFile = await readTeamFileAsync(teamName)
      if (!teamFile) {
        teamName = undefined
        shouldSpawnTeammate = false
      }
    }

    // Resolve the same mode for execution, telemetry and the agent.spawn hook.
    // Omitted background defaults to async for ordinary callers. In-process
    // teammates retain synchronous children because they share the leader's
    // lifecycle. The built-in web-fetch helper ignores implicit async routing.
    const shouldRunInBackground = () => {
      const forkMode = isForkSubagentEnabled()
      const forkAsyncDefault = isForkAsyncDefault()
      const callerIsHeadlessSubagent = forkMode && toolUseContext.agentId !== undefined && toolUseContext.innerCall !== true && !isCurrentInProcessTeammate && getIsNonInteractiveSession()
      const forceAsync = forkAsyncDefault && !isCurrentInProcessTeammate && !callerIsHeadlessSubagent
      const implicitAsync =
        isCoordinatorMode() && !isCurrentInProcessTeammate ||
        forceAsync ||
        !isCurrentInProcessTeammate && !callerIsHeadlessSubagent && run_in_background !== false ||
        (feature('KAIROS') ? appState.kairosEnabled : false) ||
        (proactiveModule?.isProactiveActive() ?? false)
      const isWebFetchHelper =
        selectedAgent.source === 'built-in' &&
        selectedAgent.agentType === 'web-fetch'
      return (
        !isBackgroundTasksDisabled &&
        (run_in_background === true ||
          selectedAgent.background === true ||
          (!isWebFetchHelper && implicitAsync))
      )
    }

    const started = Promise.withResolvers<{ model: string; agentId: string; teammateId?: string }>()
    let launchNotified = false
    const notifyStarted = (launch: { model: string; agentId: string; teammateId?: string }) => {
      started.resolve(launch)
      if (launchNotified) return
      launchNotified = true
      toolUseContext.modAgentStarted?.(launch)
    }
    // Completion remains owned by AgentTool; middleware observes launch only.
    const execute = async () => {
    const resolvedEffort = effort ?? selectedAgent.effort ?? subagentEffortFromEnv() ?? appState.effortValue ??
      getDefaultEffortForModel(toolUseContext.options.mainLoopModel)
    if (resolvedEffort !== undefined) selectedAgent = { ...selectedAgent, effort: resolvedEffort }
    const workflowFraming = toolUseContext.workflowAgentSystemPrompt
    if (workflowFraming) {
      const baseGetSystemPrompt = selectedAgent.getSystemPrompt
      selectedAgent = {
        ...selectedAgent,
        ...('replace' in workflowFraming ? { agentType: WORKFLOW_SUBAGENT_TYPE } : {}),
        getSystemPrompt: (params?: Parameters<typeof baseGetSystemPrompt>[0]) =>
          'replace' in workflowFraming
            ? workflowFraming.replace
            : baseGetSystemPrompt(params ?? { toolUseContext }) + workflowFraming.append,
      }
    }
    const workflowToolPolicy = toolUseContext.workflowAgentToolPolicy
    if (workflowToolPolicy) {
      selectedAgent = {
        ...selectedAgent,
        disallowedTools: [
          ...(selectedAgent.disallowedTools ?? []),
          ...workflowPolicyDisallowedTools(workflowToolPolicy),
        ],
      }
    }
    const workerPermissionContext = explicitPermissionMode
      ? requestedPermissionContext
      : permissionMode === appState.toolPermissionContext.mode
        ? appState.toolPermissionContext
        : { ...appState.toolPermissionContext, mode: permissionMode }

    // Check if this is a multi-agent spawn request.
    // Match recover 201: named teammates route from live team context, excluding
    // fork, isolation, and cwd paths.
    if (shouldSpawnTeammate) {
      const teammateTools = assembleToolPool(
        workerPermissionContext,
        appState.mcp.tools,
      )
      const resolvedTeammateTools = resolveAgentTools(
        { ...selectedAgent, permissionMode },
        teammateTools,
        false,
      )
      const permissions = resolvedTeammateTools.hasWildcard
        ? undefined
        : resolvedTeammateTools.validTools
      if (selectedAgent.color) {
        setAgentColor(selectedAgent.agentType, selectedAgent.color)
      }
      const result = await spawnTeammate(
        {
          name,
          prompt,
          description,
          team_name: teamName,
          use_splitpane: true,
          plan_mode_required: permissionMode === 'plan',
          permissionMode,
          permissions,
          model,
          effort: selectedAgent.effort,
          agent_type: selectedAgent.agentType,
          invokingRequestId: parentMessage?.requestId,
        },
        toolUseContext,
      )

      const launch = {
        model: result.data.model ?? getAgentModel(getAgentDefinitionModel(selectedAgent, toolUseContext.options.mainLoopModel), toolUseContext.options.mainLoopModel, model, permissionMode, { inWorkflowRun: toolUseContext.workflowAgentSystemPrompt !== undefined }),
        agentId: result.loopAgentId ?? result.data.teammate_id,
        teammateId: result.data.teammate_id,
      }
      notifyStarted(launch)
      // Official reports the resumable agent id, which SendMessage accepts
      // while the teammate runs and can resume from disk after a restart.
      const spawnResult: TeammateSpawnedOutput = {
        status: 'teammate_spawned' as const,
        prompt,
        ...result.data,
        agent_id: launch.agentId,
      }
      return { data: spawnResult } as unknown as { data: Output }
    }

    const effectiveIsolation = isolation === '' ? undefined : (isolation ?? selectedAgent.isolation)
    if (cwd && effectiveIsolation === 'worktree') {
      throw new Error('cwd is mutually exclusive with isolation: "worktree"')
    }

    if (effectiveIsolation !== 'remote') refusedFor('concurrency_limit', () => assertSubagentCapacity(toolUseContext))

    // Capture for type narrowing — `let selectedAgent` prevents TS from
    // narrowing property types across the if-else assignment above.
    const requiredMcpServers = selectedAgent.requiredMcpServers

    // Check if required MCP servers have tools available
    // A server that's connected but not authenticated won't have any tools
    if (requiredMcpServers?.length) {
      // If any required servers are still pending (connecting), wait for them
      // before checking tool availability. This avoids a race condition where
      // the agent is invoked before MCP servers finish connecting.
      const hasPendingRequiredServers = appState.mcp.clients.some(
        c =>
          c.type === 'pending' &&
          requiredMcpServers.some(pattern =>
            c.name.toLowerCase().includes(pattern.toLowerCase()),
          ),
      )

      let currentAppState = appState
      if (hasPendingRequiredServers) {
        const MAX_WAIT_MS = 30_000
        const POLL_INTERVAL_MS = 500
        const deadline = Date.now() + MAX_WAIT_MS

        while (Date.now() < deadline) {
          await sleep(POLL_INTERVAL_MS)
          currentAppState = toolUseContext.getAppState()

          // Early exit: if any required server has already failed, no point
          // waiting for other pending servers — the check will fail regardless.
          const hasFailedRequiredServer = currentAppState.mcp.clients.some(
            c =>
              c.type === 'failed' &&
              requiredMcpServers.some(pattern =>
                c.name.toLowerCase().includes(pattern.toLowerCase()),
              ),
          )
          if (hasFailedRequiredServer) break

          const stillPending = currentAppState.mcp.clients.some(
            c =>
              c.type === 'pending' &&
              requiredMcpServers.some(pattern =>
                c.name.toLowerCase().includes(pattern.toLowerCase()),
              ),
          )
          if (!stillPending) break
        }
      }

      const serversWithTools = getAvailableMcpServerNames({
        appStateMcpTools: currentAppState.mcp.tools,
        currentToolPool: toolUseContext.options.tools,
      })
      const missing = getMissingRequiredMcpServers({
        agent: selectedAgent,
        availableServers: serversWithTools,
      })

      if (missing.length > 0) {
        throw new Error(
          `Agent '${selectedAgent.agentType}' requires MCP servers matching: ${missing.join(', ')}. ` +
            `MCP servers with tools: ${serversWithTools.length > 0 ? serversWithTools.join(', ') : 'none'}. ` +
            `Use /mcp to configure and authenticate the required MCP servers.`,
        )
      }
    }

    // Initialize the color for this agent if it has a predefined one
    if (selectedAgent.color) {
      setAgentColor(selectedAgent.agentType, selectedAgent.color)
    }

    // Snapshot once for logging, task metadata, and execution.
    const resolvedAgentModel = isForkPath
      ? getRuntimeMainLoopModel({
          permissionMode: appState.toolPermissionContext.mode,
          mainLoopModel: toolUseContext.options.mainLoopModel,
          exceeds200kTokens: appState.toolPermissionContext.mode === 'plan' && doesMostRecentAssistantMessageExceed200k(toolUseContext.messages),
        })
      : getAgentModel(getAgentDefinitionModel(selectedAgent, toolUseContext.options.mainLoopModel), toolUseContext.options.mainLoopModel, model, permissionMode, { inWorkflowRun: toolUseContext.workflowAgentSystemPrompt !== undefined })

    const childSubagentDepth = getNextSubagentDepth(toolUseContext.options)
    const parentAgentId =
      getCurrentSubagentDepth(toolUseContext.options) && toolUseContext.agentId
        ? toolUseContext.agentId
        : undefined
    let agentPrompt: string | undefined
    try {
      agentPrompt = selectedAgent.getSystemPrompt({ toolUseContext })
    } catch (error) {
      logForDebugging(
        `Failed to get system prompt for agent ${selectedAgent.agentType}: ${errorMessage(error)}`,
      )
    }
    const agentSystemPromptChars = agentPrompt?.length ?? 0

    logEvent('tengu_agent_tool_selected', {
      agent_type:
        selectedAgent.agentType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      model:
        resolvedAgentModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      source:
        selectedAgent.source as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      color:
        selectedAgent.color as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      is_built_in_agent: isBuiltInAgent(selectedAgent),
      is_resume: false,
      is_async: shouldRunInBackground(),
      is_fork: isForkPath,
      agent_depth: childSubagentDepth,
      agent_system_prompt_chars: agentSystemPromptChars,
    })
    const recordSpawn = () =>
      countsInSubagentStats
        ? subagentStats().recordSpawn({
            agentType: selectedAgent.agentType,
            runInBackground: requestedBackground,
            runsInBackground: shouldRunInBackground(),
            depth: childSubagentDepth,
          })
        : undefined

    // Remote isolation: delegate to CCR. Gated ant-only — the guard enables
    // dead code elimination of the entire block for external builds.
    if (isAnt() && effectiveIsolation === 'remote') {
      recordSpawn()
      const eligibility = await checkRemoteAgentEligibility()
      if (eligibility.eligible === false) {
        const reasons = eligibility.errors
          .map(formatPreconditionError)
          .join('\n')
        throw new Error(`Cannot launch remote agent:\n${reasons}`)
      }

      let bundleFailHint: string | undefined
      const session = await teleportToRemote({
        initialMessage: prompt,
        description,
        signal: toolUseContext.abortController.signal,
        onBundleFail: msg => {
          bundleFailHint = msg
        },
      })
      if (!session) {
        throw new Error(bundleFailHint ?? 'Failed to create remote session')
      }

      const { taskId, sessionId } = registerRemoteAgentTask({
        remoteTaskType: 'remote-agent',
        session: { id: session.id, title: session.title || description },
        command: prompt,
        context: toolUseContext,
        toolUseId: toolUseContext.toolUseId,
      })

      logEvent('tengu_agent_tool_remote_launched', {
        agent_type:
          selectedAgent.agentType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })

      const launch = { model: resolvedAgentModel, agentId: taskId }
      notifyStarted(launch)
      const remoteResult: RemoteLaunchedOutput = {
        status: 'remote_launched',
        taskId,
        sessionUrl: getRemoteTaskSessionUrl(sessionId),
        description,
        prompt,
        outputFile: getTaskOutputPath(taskId),
      }
      return { data: remoteResult } as unknown as { data: Output }
    }
    // System prompt + prompt messages: branch on fork path.
    //
    // Fork path: child inherits the PARENT's system prompt (not FORK_AGENT's)
    // for cache-identical API request prefixes. Prompt messages are built via
    // buildForkedMessages() which clones the parent's full assistant message
    // (all tool_use blocks) + placeholder tool_results + per-child directive.
    //
    // Normal path: build the selected agent's own system prompt with env
    // details, and use a simple user message for the prompt.
    let enhancedSystemPrompt: string[] | undefined
    let forkParentSystemPrompt:
      | ReturnType<typeof buildEffectiveSystemPrompt>
      | undefined
    let promptMessages: MessageType[]

    if (isForkPath) {
      if (toolUseContext.renderedSystemPrompt) {
        forkParentSystemPrompt = toolUseContext.renderedSystemPrompt
      } else {
        // Fallback: recompute. May diverge from parent's cached bytes if
        // GrowthBook state changed between parent turn-start and fork spawn.
        const mainThreadAgentDefinition = appState.agent
          ? appState.agentDefinitions.activeAgents.find(
              a => a.agentType === appState.agent,
            )
          : undefined
        const additionalWorkingDirectories = Array.from(
          (
            appState.toolPermissionContext.additionalWorkingDirectories as unknown as Map<
              string,
              unknown
            >
          ).keys(),
        )
        const defaultSystemPrompt = await getSystemPrompt(
          toolUseContext.options.tools,
          toolUseContext.options.mainLoopModel,
          additionalWorkingDirectories,
          toolUseContext.options.mcpClients,
        )
        forkParentSystemPrompt = buildEffectiveSystemPrompt({
          mainThreadAgentDefinition,
          toolUseContext,
          customSystemPrompt: toolUseContext.options.customSystemPrompt,
          defaultSystemPrompt,
          appendSystemPrompt: toolUseContext.options.appendSystemPrompt,
        })
      }
      if (!parentMessage)
        throw new Error('Fork requires a parent assistant message')
      promptMessages = buildForkedMessages(prompt, parentMessage)
    } else {
      try {
        const additionalWorkingDirectories = Array.from(
          (
            appState.toolPermissionContext.additionalWorkingDirectories as unknown as Map<
              string,
              unknown
            >
          ).keys(),
        )

        // All agents have getSystemPrompt - pass toolUseContext to all
        agentPrompt ??= selectedAgent.getSystemPrompt({ toolUseContext })

        // Log agent memory loaded event for subagents
        if (selectedAgent.memory) {
          logEvent('tengu_agent_memory_loaded', {
            ...(isAnt() && {
              agent_type:
                selectedAgent.agentType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            }),
            scope:
              selectedAgent.memory as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            source:
              'subagent' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          })
        }

        // Apply environment details enhancement
        enhancedSystemPrompt = await enhanceSystemPromptWithEnvDetails(
          [agentPrompt],
          resolvedAgentModel,
          additionalWorkingDirectories,
        )
      } catch (error) {
        logForDebugging(
          `Failed to get system prompt for agent ${selectedAgent.agentType}: ${errorMessage(error)}`,
        )
      }
      promptMessages = [
        ...(toolUseContext.workflowAgentRelayPrompt !== undefined
          ? [createUserMessage({ content: toolUseContext.workflowAgentRelayPrompt })]
          : []),
        createUserMessage({ content: prompt }),
      ]
    }

    const shouldRunAsync = shouldRunInBackground()
    const metadata = {
      prompt,
      resolvedAgentModel,
      isBuiltInAgent: isBuiltInAgent(selectedAgent),
      startTime,
      agentType: selectedAgent.agentType,
      isAsync: shouldRunAsync,
    }
    const isCoordinator = isCoordinatorMode()

    // Assemble the worker's tool pool independently of the parent's.
    // Workers always get their tools from assembleToolPool with their own
    // permission mode, so they aren't affected by the parent's tool
    // restrictions. This is computed here so that runAgent doesn't need to
    // import from tools.ts (which would create a circular dependency).
    const workerTools = [
      ...applyWorkflowBashCommandClamp(
        assembleToolPool(workerPermissionContext, appState.mcp.tools),
        workflowToolPolicy,
      ).filter(tool => !toolMatchesName(tool, SYNTHETIC_OUTPUT_TOOL_NAME)),
      ...toolUseContext.options.tools.filter(
        tool => toolMatchesName(tool, SYNTHETIC_OUTPUT_TOOL_NAME),
      ),
    ].filter(tool => {
      if (!toolUseContext.options.disableNestedAgentTools) return true
      return !tool.name.startsWith('mcp__') &&
        !toolMatchesName(tool, AGENT_TOOL_NAME) &&
        !toolMatchesName(tool, LEGACY_AGENT_TOOL_NAME) &&
        tool.name !== 'Workflow'
    })

    // Official resolves a workflow agent's tools as sync even though it runs in
    // the background, so it keeps tools outside the async allow-list (ListAgents).
    const filterToolsAsAsync = shouldRunAsync && !workflowFraming
    const resolvedAgentTools = isForkPath
      ? undefined
      : resolveAgentTools(
          { ...selectedAgent, permissionMode },
          workerTools,
          filterToolsAsAsync,
        )
    if (
      workflowToolPolicy?.bashCommandClamp?.length &&
      resolvedAgentTools !== undefined &&
      !resolvedAgentTools.resolvedTools.some(tool => toolMatchesName(tool, BASH_TOOL_NAME))
    ) {
      throw new Error(WORKFLOW_BASH_CLAMP_NO_BASH_MESSAGE)
    }
    const allowedTools = resolvedAgentTools?.hasWildcard
      ? undefined
      : resolvedAgentTools?.validTools

    // Create a stable agent ID early so it can be used for worktree slug
    const earlyAgentId = createAgentId()

    // Set up worktree isolation if requested
    let worktreeInfo: {
      worktreePath: string
      worktreeBranch?: string
      headCommit?: string
      gitRoot?: string
      hookBased?: boolean
    } | null = null

    if (effectiveIsolation === 'worktree') {
      const slug = `agent-${earlyAgentId.slice(0, 8)}`
      worktreeInfo = await createAgentWorktree(slug)
    }

    // Fork + worktree: inject a notice telling the child to translate paths
    // and re-read potentially stale files. Appended after the fork directive
    // so it appears as the most recent guidance the child sees.
    if (isForkPath && worktreeInfo) {
      promptMessages.push(
        createUserMessage({
          content: buildWorktreeNotice(getCwd(), worktreeInfo.worktreePath),
        }),
      )
    }

    // Explicit cwd arg (KAIROS) takes precedence over worktree isolation path.
    const cwdOverridePath = cwd ?? worktreeInfo?.worktreePath

    logForDebugging(
      `AgentTool launch params ${JSON.stringify(
        buildAgentLaunchDebugParams({
          requestedType: effectiveType ?? 'fork',
          selectedAgentType: selectedAgent.agentType,
          matchKind: selectedAgentMatchKind,
          description,
          name,
          model: resolvedAgentModel,
          effort: selectedAgent.effort,
          permissionMode,
          runInBackground: run_in_background === true,
          selectedAgentBackground: selectedAgent.background === true,
          isAsync: shouldRunAsync,
          isolation: effectiveIsolation,
          cwd: cwdOverridePath,
          toolUseId: toolUseContext.toolUseId,
          requiredMcpServers: requiredMcpServers ?? [],
          availableMcpServers: getAvailableMcpServerNames({
            appStateMcpTools: appState.mcp.tools,
            currentToolPool: toolUseContext.options.tools,
          }),
          childSubagentDepth,
          availableToolNames: (isForkPath
            ? toolUseContext.options.tools
            : workerTools
          ).map(tool => tool.name),
          agentDepth: childSubagentDepth,
          parentAgentId,
          spawnDepth: childSubagentDepth,
          agentSystemPromptChars,
        }),
      )}`,
    )

    const runAgentParams: Parameters<typeof runAgent>[0] = {
      agentDefinition: selectedAgent,
      promptMessages,
      toolUseContext: {
        ...toolUseContext,
        workflowAgentSystemPrompt: undefined,
        workflowAgentToolPolicy: undefined,
        workflowAgentRelayPrompt: undefined,
        options: {
          ...toolUseContext.options,
          mainLoopModel: resolvedAgentModel,
          subagentDepth: childSubagentDepth,
          spawnDepth: childSubagentDepth,
        },
      },
      canUseTool,
      isAsync: shouldRunAsync,
      filterToolsAsAsync,
      canShowPermissionPrompts: shouldBubbleAgentPermissionPrompts(
        explicitPermissionMode ?? selectedAgent.permissionMode,
      )
        ? true
        : undefined,
      // options.querySource is set only on fork children; a normal agent they
      // spawn must not report itself as a fork.
      querySource:
        (isForkPath ? toolUseContext.options.querySource : undefined) ??
        getQuerySourceForAgent(
          selectedAgent.agentType,
          isBuiltInAgent(selectedAgent),
        ),
      resolvedModel: resolvedAgentModel,
      // Fork path: pass the parent's system prompt and tool array. runAgent
      // preserves every parent tool definition before building the child request.
      // workerTools is rebuilt under permissionMode 'bubble', so its tool-def
      // serialization would diverge earlier. useExactTools also inherits the
      // parent's thinkingConfig and isNonInteractiveSession (see runAgent.ts).
      //
      // Normal path: when a cwd override is in effect (worktree isolation
      // or explicit cwd), skip the pre-built system prompt so runAgent's
      // buildAgentSystemPrompt() runs inside wrapWithCwd where getCwd()
      // returns the override path.
      override: isForkPath
        ? { systemPrompt: forkParentSystemPrompt }
        : enhancedSystemPrompt && !worktreeInfo && !cwd
          ? { systemPrompt: asSystemPrompt(enhancedSystemPrompt) }
          : undefined,
      // A fork from a REPL script inherits the REPL call's tools, not the script's.
      availableTools: isForkPath
        ? (toolUseContext.replSessionTools ?? toolUseContext.options.tools)
        : workerTools,
      // Only an explicit spawn mode is fixed; runAgent resolves the
      // definition's mode against the parent's current mode on every read.
      permissionMode: explicitPermissionMode,
      allowedTools,
      allowedAgentTypes: resolvedAgentTools?.allowedAgentTypes,
      // Pass parent conversation when the fork-subagent path needs full
      // context. useExactTools inherits thinkingConfig (runAgent.ts:624).
      forkContextMessages: isForkPath ? toolUseContext.messages : undefined,
      ...(isForkPath && { useExactTools: true }),
      handback: true,
      worktreePath: worktreeInfo?.worktreePath,
      worktreeBranch: worktreeInfo?.worktreeBranch,
      cwd: cwdOverridePath,
      description,
      name,
      preserveToolUseResults: shouldPreserveAgentToolUseResults({
        isNonInteractiveSession: toolUseContext.options.isNonInteractiveSession,
      }),
      toolUseId: toolUseContext.toolUseId,
      parentAgentId,
      spawnDepth: childSubagentDepth,
      onMcpServersBlocked: (serverNames, reason) => {
        toolUseContext.addNotification?.({
          key: `agent-mcp-blocked-${earlyAgentId}`,
          text: `${selectedAgent.agentType} agent MCP ${serverNames.length === 1 ? 'server' : 'servers'} blocked by ${reason}: ${serverNames.join(', ')}`,
          priority: 'medium',
          color: 'warning',
          timeoutMs: 10000,
        })
      },
    }

    const wrapWithCwd = <T,>(fn: () => T): T =>
      cwdOverridePath ? runWithCwdOverride(cwdOverridePath, fn) : fn()

    // Helper to clean up worktree after agent completes
    const cleanupWorktreeIfNeeded = async (): Promise<{
      worktreePath?: string
      worktreeBranch?: string
    }> => {
      if (!worktreeInfo) return {}
      const { worktreePath, worktreeBranch, headCommit, gitRoot, hookBased } =
        worktreeInfo
      // Null out to make idempotent — guards against double-call if code
      // between cleanup and end of try throws into catch
      worktreeInfo = null
      if (hookBased) {
        // Hook-based worktrees are always kept since we can't detect VCS changes
        logForDebugging(`Hook-based agent worktree kept at: ${worktreePath}`)
        return { worktreePath }
      }
      if (headCommit) {
        const changed = await hasWorktreeChanges(worktreePath, headCommit)
        if (!changed) {
          await removeAgentWorktree(worktreePath, worktreeBranch, gitRoot)
          // Clear worktreePath from metadata so resume doesn't try to use
          // a deleted directory. Fire-and-forget to match runAgent's
          // writeAgentMetadata handling.
          void clearAgentMetadataWorktree(asAgentId(earlyAgentId), {
            agentType: selectedAgent.agentType,
            description,
            effort: selectedAgent.effort,
          }).catch(_err =>
            logForDebugging(`Failed to clear worktree metadata: ${_err}`),
          )
          return {}
        }
      }
      logForDebugging(`Agent worktree has changes, keeping: ${worktreePath}`)
      return { worktreePath, worktreeBranch }
    }

    const resumeOwner = async (nextPrompt: string, promptIsMeta = true) => {
      const { resumeAgentBackground } = await import('./resumeAgent.js')
      return resumeAgentBackground({
        agentId: earlyAgentId,
        prompt: nextPrompt,
        promptIsMeta,
        toolUseContext,
        canUseTool,
        invokingRequestId: parentMessage?.requestId,
        getWorktreeResult: cleanupWorktreeIfNeeded,
      })
    }

    try {
      refusedFor('concurrency_limit', () => assertSubagentCapacity(toolUseContext))
    } catch (error) {
      await cleanupWorktreeIfNeeded()
      throw error
    }
    const spawnedSubagent = recordSpawn()
    const releaseSlot = takeSubagentConcurrencySlot(toolUseContext)
    let ownsSlot = true
    try {
    if (toolUseContext.workflowAgentSystemPrompt !== undefined) reportTaskOnlyThroughWorkflow(earlyAgentId)
    if (shouldRunAsync) {
      const asyncAgentId = earlyAgentId
      const agentBackgroundTask = registerAsyncAgent({
        agentId: asyncAgentId,
        description,
        prompt,
        selectedAgent,
        setAppState: rootSetAppState,
        // Don't link to parent's abort controller -- background agents should
        // survive when the user presses ESC to cancel the main thread.
        // They are killed explicitly via chat:killAgents.
        toolUseId: toolUseContext.toolUseId,
        parentAgentId,
        ownerAgentId: toolUseContext.agentId,
        spawnedBy: toolUseContext.modSpawnedBy,
        spawnDepth: childSubagentDepth,
        spawnedSubagent,
      })

      // Register name → agentId for SendMessage routing. Post-registerAsyncAgent
      // so we don't leave a stale entry if background registration fails.
      if (name) {
        rootSetAppState(prev => {
          const next = new Map(prev.agentNameRegistry)
          next.set(name, asAgentId(asyncAgentId))
          return { ...prev, agentNameRegistry: next }
        })
      }

      // Wrap async agent execution in agent context for analytics attribution
      const asyncAgentContext = {
        agentId: asyncAgentId,
        // For subagents from teammates: use team lead's session
        // For subagents from main REPL: undefined (no parent session)
        parentSessionId: getParentSessionId(),
        agentType: 'subagent' as const,
        subagentName: selectedAgent.agentType,
        isBuiltIn: isBuiltInAgent(selectedAgent),
        invokingRequestId: parentMessage?.requestId,
        invocationKind: 'spawn' as const,
        invocationEmitted: false,
      }

      // Workload propagation: handlePromptSubmit wraps the entire turn in
      // runWithWorkload (AsyncLocalStorage). ALS context is captured at
      // invocation time — when this `void` fires — and survives every await
      // inside. No capture/restore needed; the detached closure sees the
      // parent turn's workload automatically, isolated from its finally.
      void runWithAgentContext(asyncAgentContext, () =>
        wrapWithCwd(() =>
          runAsyncAgentLifecycle({
            taskId: agentBackgroundTask.agentId,
            abortController: agentBackgroundTask.abortController!,
            makeStream: onCacheSafeParams =>
              runAgent({
                ...runAgentParams,
                override: {
                  ...runAgentParams.override,
                  agentId: asAgentId(agentBackgroundTask.agentId),
                  abortController: agentBackgroundTask.abortController!,
                },
                onCacheSafeParams,
                keepBackgroundShells: true,
              }),
            metadata,
            description,
            toolUseContext,
            rootSetAppState,
            agentIdForCleanup: asyncAgentId,
            enableSummarization: getIsNonInteractiveSession()
              ? getSdkAgentProgressSummariesEnabled()
              : isCoordinator || isForkAsyncDefault(),
            getWorktreeResult: cleanupWorktreeIfNeeded,
            onRunSettled: releaseSlot,
            resume: resumeOwner,
            unreported: workflowFraming !== undefined,
          }),
        ),
      )

      ownsSlot = false
      const launch = { model: resolvedAgentModel, agentId: agentBackgroundTask.agentId }
      notifyStarted(launch)
      const canReadOutputFile = toolUseContext.options.tools.some(
        t =>
          toolMatchesName(t, FILE_READ_TOOL_NAME) ||
          toolMatchesName(t, BASH_TOOL_NAME),
      )
      return {
        data: {
          isAsync: true as const,
          status: 'async_launched' as const,
          agentId: agentBackgroundTask.agentId,
          description: description,
          resolvedModel: resolvedAgentModel,
          prompt: prompt,
          outputFile: getTaskOutputPath(agentBackgroundTask.agentId),
          canReadOutputFile,
          canContinueAgent: canContinueAgent(toolUseContext.options.tools),
        },
      }
    } else {
      // Create an explicit agentId for sync agents
      const syncAgentId = asAgentId(earlyAgentId)

      // A synchronous named agent is still addressable after its report,
      // including when the foreground task has already been evicted.
      if (name) {
        rootSetAppState(prev => {
          const names = new Map(prev.agentNameRegistry)
          names.set(name, syncAgentId)
          return { ...prev, agentNameRegistry: names }
        })
      }

      // Set up agent context for sync execution (for analytics attribution)
      const syncAgentContext = {
        agentId: syncAgentId,
        // For subagents from teammates: use team lead's session
        // For subagents from main REPL: undefined (no parent session)
        parentSessionId: getParentSessionId(),
        agentType: 'subagent' as const,
        subagentName: selectedAgent.agentType,
        isBuiltIn: isBuiltInAgent(selectedAgent),
        invokingRequestId: parentMessage?.requestId,
        invocationKind: 'spawn' as const,
        invocationEmitted: false,
      }

      // Wrap entire sync agent execution in context for analytics attribution
      // and optionally in a worktree cwd override for filesystem isolation
      return await runWithAgentContext(syncAgentContext, () =>
        wrapWithCwd(async () => {
          const agentMessages: MessageType[] = []
          const agentStartTime = Date.now()
          const syncTracker = createProgressTracker()
          const syncResolveActivity = createActivityDescriptionResolver(
            toolUseContext.options.tools,
          )

          // Yield initial progress message to carry metadata (prompt)
          if (promptMessages.length > 0) {
            const normalizedPromptMessages = normalizeMessages(promptMessages)
            const normalizedFirstMessage = normalizedPromptMessages.find(
              (m): m is NormalizedUserMessage => m.type === 'user',
            )
            if (
              normalizedFirstMessage &&
              normalizedFirstMessage.type === 'user' &&
              onProgress
            ) {
              onProgress({
                toolUseID: `agent_${parentMessage?.message.id ?? toolUseContext.toolUseId}`,
                data: {
                  message: normalizedFirstMessage,
                  type: 'agent_progress',
                  prompt,
                  agentId: syncAgentId,
                  agentType: selectedAgent.agentType,
                  description,
                  resolvedModel: resolvedAgentModel,
                },
              })
            }
          }

          // Track if the agent was backgrounded (cleanup handled by backgrounded finally)
          let wasBackgrounded = false
          // Register as foreground task immediately so it can be backgrounded at any time
          // Skip registration if background tasks are disabled
          let foregroundTaskId: string | undefined
          let foregroundAbortController: AbortController | undefined
          let removeParentAbortForwarder: (() => void) | undefined
          // Create the background race promise once outside the loop — otherwise
          // each iteration adds a new .then() reaction to the same pending
          // promise, accumulating callbacks for the lifetime of the agent.
          let backgroundPromise: Promise<{ type: 'background' }> | undefined
          let cancelAutoBackground: (() => void) | undefined
          if (!isBackgroundTasksDisabled) {
            const registration = registerAgentForeground({
              agentId: syncAgentId,
              description,
              prompt,
              selectedAgent,
              setAppState: rootSetAppState,
              toolUseId: toolUseContext.toolUseId,
              parentAgentId,
              ownerAgentId: toolUseContext.agentId,
              spawnDepth: childSubagentDepth,
              spawnedSubagent,
              autoBackgroundMs: getAutoBackgroundMs() || undefined,
            })
            foregroundTaskId = registration.taskId
            logForDebugging(
              `[AgentLifecycle] foreground_registered agent_id=${syncAgentId} task_id=${foregroundTaskId}`,
            )
            const foregroundTask = toolUseContext.getAppState().tasks[foregroundTaskId]
            if (isLocalAgentTask(foregroundTask)) {
              foregroundAbortController = foregroundTask.abortController
              const abortForeground = () => {
                const currentTask = foregroundTaskId
                  ? toolUseContext.getAppState().tasks[foregroundTaskId]
                  : undefined
                if (
                  !wasBackgrounded &&
                  !(isLocalAgentTask(currentTask) && currentTask.isBackgrounded)
                ) {
                  foregroundAbortController?.abort()
                }
              }
              toolUseContext.abortController.signal.addEventListener(
                'abort',
                abortForeground,
                { once: true },
              )
              removeParentAbortForwarder = () =>
                toolUseContext.abortController.signal.removeEventListener(
                  'abort',
                  abortForeground,
                )
            }
            backgroundPromise = registration.backgroundSignal.then(() => ({
              type: 'background' as const,
            }))
            cancelAutoBackground = registration.cancelAutoBackground
          }

          // Track if we've shown the background hint UI
          let backgroundHintShown = false
          // Per-scope stop function — NOT shared with the backgrounded closure.
          // idempotent: startAgentSummarization's stop() checks `stopped` flag.
          let stopForegroundSummarization: (() => void) | undefined
          // const capture for sound type narrowing inside the callback below
          const summaryTaskId = foregroundTaskId

          // Get async iterator for the agent
          const agentIterator = runAgent({
            ...runAgentParams,
            override: {
              ...runAgentParams.override,
              agentId: syncAgentId,
              abortController: foregroundAbortController,
            },
            onCacheSafeParams:
              summaryTaskId && getSdkAgentProgressSummariesEnabled()
                ? (params: CacheSafeParams) => {
                    stopForegroundSummarization?.()
                    const { stop } = startAgentSummarization(
                      summaryTaskId,
                      syncAgentId,
                      params,
                      rootSetAppState,
                    )
                    stopForegroundSummarization = stop
                    logForDebugging(
                      `[AgentLifecycle] summarizer_started agent_id=${syncAgentId} task_id=${summaryTaskId}`,
                    )
                  }
                : undefined,
          })[Symbol.asyncIterator]()

          // Track if an error occurred during iteration
          let syncAgentError: Error | undefined
          let wasAborted = false
          // A completed foreground run's SDK notification waits for its report.
          let notifyForegroundEnd: ((report?: string) => void) | undefined
          // A workflow's agent() raises no agent.report.
          const reportTarget: AgentReportTarget | undefined = workflowFraming ? undefined : {
            agent: selectedAgent,
            ...(toolUseContext.agentId && { parentAgentId: toolUseContext.agentId }),
          }
          // An interrupted foreground run is reported stopped; the report may outlive the turn.
          const reportStopped = () => {
            if (wasBackgrounded) return
            void withAgentReportSnapshot(toolUseContext, snapshot =>
              reportAgentEnd(snapshot, reportTarget, syncAgentId, 'stopped', unreviewedAgentReport(extractPartialResult(agentMessages) ?? '', toolUseContext)))
          }
          let worktreeResult: {
            worktreePath?: string
            worktreeBranch?: string
          } = {}

          try {
            while (true) {
              const elapsed = Date.now() - agentStartTime

              // Show background hint after threshold (but task is already registered)
              // Skip if background tasks are disabled
              if (
                !isBackgroundTasksDisabled &&
                !backgroundHintShown &&
                elapsed >= PROGRESS_THRESHOLD_MS &&
                toolUseContext.setToolJSX
              ) {
                backgroundHintShown = true
                toolUseContext.setToolJSX({
                  jsx: <BackgroundHint />,
                  shouldHidePromptInput: false,
                  shouldContinueAnimation: true,
                  showSpinner: true,
                })
              }

              // Race between next message and background signal
              // If background tasks are disabled, just await the next message directly
              const nextMessagePromise = agentIterator.next()
              const launch = { model: resolvedAgentModel, agentId: syncAgentId }
              notifyStarted(launch)
              const raceResult = backgroundPromise
                ? await Promise.race([
                    nextMessagePromise.then(r => ({
                      type: 'message' as const,
                      result: r,
                    })),
                    backgroundPromise,
                  ])
                : {
                    type: 'message' as const,
                    result: await nextMessagePromise,
                  }

              // Check if we were backgrounded via backgroundAll()
              // foregroundTaskId is guaranteed to be defined if raceResult.type is 'background'
              // because backgroundPromise is only defined when foregroundTaskId is defined
              if (raceResult.type === 'background' && foregroundTaskId) {
                const appState = toolUseContext.getAppState()
                const task = appState.tasks[foregroundTaskId]
                if (
                  isLocalAgentTask(task) &&
                  task.status === 'running' &&
                  task.isBackgrounded
                ) {
                  // Capture the taskId for use in the async callback
                  const backgroundedTaskId = foregroundTaskId
                  wasBackgrounded = true
                  logForDebugging(
                    `[AgentLifecycle] foreground_to_background agent_id=${syncAgentId} task_id=${backgroundedTaskId} pending_next=true`,
                  )
                  // Keep the existing summarizer alive while ownership moves to
                  // the background continuation. Its cache-safe params and timer
                  // remain valid for the same underlying agent stream.

                  // Workload: inherited via ALS at `void` invocation time,
                  // same as the async-from-start path above.
                  // Continue agent in background and return async result
                  removeParentAbortForwarder?.()
                  const backgroundIterator = (async function* () {
                    // The foreground loop already requested the next item before
                    // racing the background signal. Preserve that in-flight item
                    // before requesting another one from the same iterator.
                    const pendingResult = await nextMessagePromise
                    if (!pendingResult.done)
                      yield pendingResult.value as MessageType
                    for await (const msg of agentIterator) yield msg
                  })()
                  void runWithAgentContext(syncAgentContext, async () => {
                    const tracker = createProgressTracker()
                    const resolveActivity2 = createActivityDescriptionResolver(
                      toolUseContext.options.tools,
                    )
                    const postProcessingWarning =
                      'Agent post-processing could not complete. Review the agent output before continuing.'
                    try {
                      // Continue the same iterator in the background. Restarting
                      // runAgent here would replay the original prompt and repeat
                      // any tool uses already completed in the foreground.
                      // Initialize progress tracking from existing messages
                      for (const existingMsg of agentMessages) {
                        updateProgressFromMessage(
                          tracker,
                          existingMsg,
                          resolveActivity2,
                          toolUseContext.options.tools,
                        )
                      }
                      refreshLastAssistantProgress(
                        tracker,
                        agentMessages,
                        resolveActivity2,
                        toolUseContext.options.tools,
                      )
                      publishAgentProgress(
                        backgroundedTaskId,
                        tracker,
                        rootSetAppState,
                      )
                      for await (const msg of backgroundIterator) {
                        refreshLastAssistantProgress(
                          tracker,
                          agentMessages,
                          resolveActivity2,
                          toolUseContext.options.tools,
                        )
                        agentMessages.push(msg)
                        // Same retain stream-append as runAsyncAgentLifecycle.
                        rootSetAppState(prev => {
                          const t = prev.tasks[backgroundedTaskId]
                          if (!isLocalAgentTask(t) || !t.retain) return prev
                          return {
                            ...prev,
                            tasks: {
                              ...prev.tasks,
                              [backgroundedTaskId]: {
                                ...t,
                                messages: [...(t.messages ?? []), msg],
                              },
                            },
                          }
                        })

                        // Track progress for backgrounded agents
                        updateProgressFromMessage(
                          tracker,
                          msg,
                          resolveActivity2,
                          toolUseContext.options.tools,
                        )
                        publishAgentProgress(
                          backgroundedTaskId,
                          tracker,
                          rootSetAppState,
                        )
                        reportObservedAgentProgress(toolUseContext, msg)

                        const lastToolName = getLastToolUseName(msg)
                        if (lastToolName) {
                          emitTaskProgress(
                            tracker,
                            backgroundedTaskId,
                            toolUseContext.toolUseId,
                            description,
                            startTime,
                            lastToolName,
                            selectedAgent.agentType,
                          )
                        }
                      }
                      refreshLastAssistantProgress(
                        tracker,
                        agentMessages,
                        resolveActivity2,
                        toolUseContext.options.tools,
                      )
                      const finalProgress = publishAgentProgress(
                        backgroundedTaskId,
                        tracker,
                        rootSetAppState,
                      )

                      const agentResult = finalizeAgentTool(
                        agentMessages,
                        backgroundedTaskId,
                        metadata,
                      )

                      // Mark task completed FIRST so TaskOutput(block=true)
                      // unblocks immediately. classifyHandoffIfNeeded and
                      // cleanupWorktreeIfNeeded can hang — they must not gate
                      // the status transition (gh-20236).
                      releaseSlot()
                      completeAsyncAgent(agentResult, rootSetAppState)
                      const review = backgroundHandoffReview({
                        taskId: backgroundedTaskId,
                        agentMessages,
                        toolUseContext,
                        abortSignal: task.abortController!.signal,
                        subagentType: selectedAgent.agentType,
                        totalToolUseCount: agentResult.totalToolUseCount,
                        setAppState: rootSetAppState,
                        failureWarning: postProcessingWarning,
                      })
                      if (parkAgentForChildren({
                        taskId: backgroundedTaskId,
                        toolUseContext,
                        resume: resumeOwner,
                        getWorktreeResult: cleanupWorktreeIfNeeded,
                        notifyEnd: parkedAgentEnd(toolUseContext, reportTarget, review),
                      })) return
                      logForDebugging(
                        `[AgentLifecycle] background_terminal agent_id=${syncAgentId} task_id=${backgroundedTaskId} status=completed tool_uses=${agentResult.totalToolUseCount}`,
                      )

                      // Clean up worktree before notification so we can include it
                      let worktreeResult: Awaited<
                        ReturnType<typeof cleanupWorktreeIfNeeded>
                      > = {}
                      let worktreeWarning: string | undefined
                      try {
                        worktreeResult = await cleanupWorktreeIfNeeded()
                      } catch (error) {
                        logForDebugging(
                          `Agent worktree post-processing failed after completion: ${errorMessage(error)}`,
                          { level: 'warn' },
                        )
                        addAgentTaskWarning(
                          backgroundedTaskId,
                          postProcessingWarning,
                          rootSetAppState,
                        )
                        worktreeWarning = postProcessingWarning
                      }

                      await notifyAgentEnd(toolUseContext, reportTarget, {
                        taskId: backgroundedTaskId,
                        description,
                        status: 'completed',
                        setAppState: rootSetAppState,
                        turnLimit: agentResult.turnLimit,
                        usage: {
                          totalTokens: finalProgress.tokenCount,
                          toolUses: finalProgress.toolUseCount,
                          durationMs: agentResult.totalDurationMs,
                        },
                        toolUseId: toolUseContext.toolUseId,
                        ...worktreeResult,
                      }, agentReportOf(agentResult, review), answer => reportedAgentMessage(agentResult, answer, worktreeWarning))
                    } catch (error) {
                      releaseSlot()
                      const currentTask =
                        toolUseContext.getAppState().tasks[backgroundedTaskId]
                      if (
                        isLocalAgentTask(currentTask) &&
                        currentTask.status === 'completed'
                      ) {
                        logForDebugging(
                          `Agent post-processing failed after completion: ${errorMessage(error)}`,
                          { level: 'warn' },
                        )
                        addAgentTaskWarning(
                          backgroundedTaskId,
                          postProcessingWarning,
                          rootSetAppState,
                        )
                        enqueueAgentNotification({
                          taskId: backgroundedTaskId,
                          description,
                          status: 'completed',
                          setAppState: rootSetAppState,
                          finalMessage: postProcessingWarning,
                          toolUseId: toolUseContext.toolUseId,
                        })
                        return
                      }
                      refreshLastAssistantProgress(
                        tracker,
                        agentMessages,
                        resolveActivity2,
                        toolUseContext.options.tools,
                      )
                      if (isAbortError(error)) {
                        // Transition status BEFORE worktree cleanup so
                        // TaskOutput unblocks even if git hangs (gh-20236).
                        // Official 2.1.329 counts an abort nothing else claimed as the user's.
                        killAsyncAgent(backgroundedTaskId, rootSetAppState, 'system', 'user')
                        logForDebugging(
                          `[AgentLifecycle] background_terminal agent_id=${syncAgentId} task_id=${backgroundedTaskId} status=killed`,
                        )
                        logEvent('tengu_agent_tool_terminated', {
                          agent_type:
                            metadata.agentType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                          model:
                            metadata.resolvedAgentModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                          duration_ms: Date.now() - metadata.startTime,
                          is_async: true,
                          is_built_in_agent: metadata.isBuiltInAgent,
                          reason:
                            'user_cancel_background' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                        })
                        let worktreeResult: Awaited<
                          ReturnType<typeof cleanupWorktreeIfNeeded>
                        > = {}
                        try {
                          worktreeResult = await cleanupWorktreeIfNeeded()
                        } catch (cleanupError) {
                          logForDebugging(
                            `Agent worktree post-processing failed after kill: ${errorMessage(cleanupError)}`,
                            { level: 'warn' },
                          )
                        }
                        await notifyAgentEnd(toolUseContext, reportTarget, {
                          taskId: backgroundedTaskId,
                          description,
                          status: 'killed',
                          setAppState: rootSetAppState,
                          toolUseId: toolUseContext.toolUseId,
                          // Official 2.1.329 sends a stopped run's notice without <usage>.
                          ...worktreeResult,
                        }, unreviewedAgentReport(extractPartialResult(agentMessages) ?? '', toolUseContext), answer => answer.text || undefined)
                        return
                      }
                      const errMsg = errorMessage(error)
                      failAsyncAgent(
                        backgroundedTaskId,
                        errMsg,
                        rootSetAppState,
                      )
                      logForDebugging(
                        `[AgentLifecycle] background_terminal agent_id=${syncAgentId} task_id=${backgroundedTaskId} status=failed`,
                      )
                      let worktreeResult: Awaited<
                        ReturnType<typeof cleanupWorktreeIfNeeded>
                      > = {}
                      try {
                        worktreeResult = await cleanupWorktreeIfNeeded()
                      } catch (cleanupError) {
                        logForDebugging(
                          `Agent worktree post-processing failed after failure: ${errorMessage(cleanupError)}`,
                          { level: 'warn' },
                        )
                      }
                      await notifyAgentEnd(toolUseContext, reportTarget, {
                        taskId: backgroundedTaskId,
                        description,
                        status: 'failed',
                        error: errMsg,
                        setAppState: rootSetAppState,
                        toolUseId: toolUseContext.toolUseId,
                        // Official 2.1.329 sends a failed run's notice without <usage>.
                        ...worktreeResult,
                      }, unreviewedAgentReport('', toolUseContext), answer => answer.text || undefined)
                    } finally {
                      releaseSlot()
                      if (stopForegroundSummarization) {
                        stopForegroundSummarization()
                        logForDebugging(
                          `[AgentLifecycle] summarizer_stopped agent_id=${syncAgentId} task_id=${backgroundedTaskId} owner=background`,
                        )
                      }
                      clearInvokedSkillsForAgent(syncAgentId)
                      clearDumpState(syncAgentId)
                      // Note: worktree cleanup is done before enqueueAgentNotification
                      // in both try and catch paths so we can include worktree info
                    }
                  })

                  ownsSlot = false
                  // Return async_launched result immediately
                  const canReadOutputFile = toolUseContext.options.tools.some(
                    t =>
                      toolMatchesName(t, FILE_READ_TOOL_NAME) ||
                      toolMatchesName(t, BASH_TOOL_NAME),
                  )
                  return {
                    data: {
                      isAsync: true as const,
                      status: 'async_launched' as const,
                      agentId: backgroundedTaskId,
                      description: description,
                      resolvedModel: resolvedAgentModel,
                      prompt: prompt,
                      outputFile: getTaskOutputPath(backgroundedTaskId),
                      canReadOutputFile,
                      canContinueAgent: canContinueAgent(toolUseContext.options.tools),
                    },
                  }
                }
              }

              // Process the message from the race result
              let result: Awaited<typeof nextMessagePromise>
              if (raceResult.type === 'message') {
                result = raceResult.result
              } else {
                // The signal stays resolved for a task that no longer qualifies:
                // stop racing it and keep the item already in flight.
                backgroundPromise = undefined
                result = await nextMessagePromise
              }
              if (result.done) break
              const message = result.value
              if (!message) continue

              refreshLastAssistantProgress(
                syncTracker,
                agentMessages,
                syncResolveActivity,
                toolUseContext.options.tools,
              )
              agentMessages.push(message)

              // Emit task_progress for the VS Code subagent panel
              updateProgressFromMessage(
                syncTracker,
                message,
                syncResolveActivity,
                toolUseContext.options.tools,
              )
              if (foregroundTaskId) {
                publishAgentProgress(
                  foregroundTaskId,
                  syncTracker,
                  rootSetAppState,
                )

                const lastToolName = getLastToolUseName(message)
                if (lastToolName) {
                  emitTaskProgress(
                    syncTracker,
                    foregroundTaskId,
                    toolUseContext.toolUseId,
                    description,
                    agentStartTime,
                    lastToolName,
                    selectedAgent.agentType,
                  )
                }
              }

              // Like 2.1.311, nested subagent messages reach the SDK only with
              // --forward-subagent-text, still tagged with their own Agent call.
              if (
                message.type === 'progress' &&
                (message.data.type === 'agent_progress' ||
                  message.data.type === 'skill_progress') &&
                getForwardSubagentText() &&
                onProgress
              ) {
                onProgress({
                  toolUseID: message.toolUseID,
                  parentToolUseID: message.parentToolUseID,
                  data: message.data as Progress,
                })
              }

              // Forward bash_progress events from sub-agent to parent so the SDK
              // receives tool_progress events just as it does for the main agent.
              if (
                message.type === 'progress' &&
                (message.data.type === 'bash_progress' ||
                  message.data.type === 'powershell_progress') &&
                onProgress
              ) {
                onProgress({
                  toolUseID: message.toolUseID,
                  data: message.data as Progress,
                })
              }

              if (message.type !== 'assistant' && message.type !== 'user') {
                continue
              }

              // Increment token count in spinner for assistant messages
              // Subagent streaming events are filtered out in runAgent.ts, so we
              // need to count tokens from completed messages here
              if (message.type === 'assistant') {
                const contentLength = getAssistantMessageContentLength(message)
                if (contentLength > 0) {
                  toolUseContext.setResponseLength(len => len + contentLength)
                }
              }

              const normalizedNew = normalizeMessages([message])
              const forwardText = getForwardSubagentText()
              for (const m of normalizedNew) {
                for (const content of m.message.content) {
                  if (
                    !forwardText &&
                    content.type !== 'tool_use' &&
                    content.type !== 'tool_result'
                  ) {
                    continue
                  }

                  // Forward progress updates
                  if (onProgress) {
                    onProgress({
                      toolUseID: `agent_${parentMessage?.message.id ?? toolUseContext.toolUseId}`,
                      data: {
                        message: m,
                        type: 'agent_progress',
                        // prompt only needed on first progress message (UI.tsx:624
                        // reads progressMessages[0]). Omit here to avoid duplication.
                        prompt: '',
                        agentId: syncAgentId,
                        agentType: selectedAgent.agentType,
                        description,
                        resolvedModel: resolvedAgentModel,
                      },
                    })
                  }
                }
              }
            }
          } catch (error) {
            // Handle errors from the sync agent loop
            // AbortError should be re-thrown for proper interruption handling
            if (error instanceof AbortError) {
              wasAborted = true
              if (!wasBackgrounded) spawnedSubagent?.killed('user')
              logEvent('tengu_agent_tool_terminated', {
                agent_type:
                  metadata.agentType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                model:
                  metadata.resolvedAgentModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                duration_ms: Date.now() - metadata.startTime,
                is_async: false,
                is_built_in_agent: metadata.isBuiltInAgent,
                reason:
                  'user_cancel_sync' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              })
              reportStopped()
              throw error
            }

            // Log the error for debugging
            logForDebugging(`Sync agent error: ${errorMessage(error)}`, {
              level: 'error',
            })

            // Store the error to handle after cleanup
            syncAgentError = toError(error)
          } finally {
            if (!wasBackgrounded) releaseSlot()
            removeParentAbortForwarder?.()

            // Clear the background hint UI
            if (toolUseContext.setToolJSX) {
              toolUseContext.setToolJSX(null)
            }

            // The background continuation owns the existing summarizer after
            // handoff and stops it when that continuation reaches a terminal state.
            if (!wasBackgrounded && stopForegroundSummarization) {
              stopForegroundSummarization()
              logForDebugging(
                `[AgentLifecycle] summarizer_stopped agent_id=${syncAgentId} task_id=${foregroundTaskId ?? 'none'} owner=foreground`,
              )
            }

            refreshLastAssistantProgress(
              syncTracker,
              agentMessages,
              syncResolveActivity,
              toolUseContext.options.tools,
            )
            if (foregroundTaskId && !wasBackgrounded) {
              publishAgentProgress(
                foregroundTaskId,
                syncTracker,
                rootSetAppState,
              )
            }

            const terminalAgentError = getAgentTerminalError(agentMessages, metadata.resolvedAgentModel)
            syncAgentError ??= terminalAgentError

            // Unregister foreground task if agent completed without being backgrounded
            if (foregroundTaskId) {
              unregisterAgentForeground(foregroundTaskId, rootSetAppState)
              // Notify SDK consumers (e.g. VS Code subagent panel) that this
              // foreground agent is done. Goes through drainSdkOutput() — does
              // NOT trigger the print.ts XML task_notification parser or the LLM loop.
              if (!wasBackgrounded) {
                const progress = getProgressUpdate(syncTracker)
                const status = syncAgentError
                  ? 'failed'
                  : wasAborted
                    ? 'stopped'
                    : 'completed'
                // Like official 2.1.329, a foreground agent's end also arrives
                // as task_updated. The notification's summary is the report the
                // parent reads (or the error it failed on, or the description
                // when there is none), and output_file names its transcript.
                enqueueSdkEvent({
                  type: 'system',
                  subtype: 'task_updated',
                  task_id: foregroundTaskId,
                  patch: {
                    status: status === 'stopped' ? 'killed' : status,
                    end_time: Date.now(),
                    ...(syncAgentError && { error: syncAgentError.message }),
                  },
                })
                const endTime = Date.now()
                const notify = (report?: string) => enqueueSdkEvent({
                  type: 'system',
                  subtype: 'task_notification',
                  task_id: foregroundTaskId,
                  tool_use_id: toolUseContext.toolUseId,
                  parent_task_id: toolUseContext.agentId ?? null,
                  status,
                  output_file: getTaskOutputPath(foregroundTaskId),
                  summary: syncAgentError?.message ?? (report || description),
                  ...(status === 'completed' && {
                    usage: {
                      total_tokens: progress.tokenCount,
                      tool_uses: progress.toolUseCount,
                      duration_ms: endTime - agentStartTime,
                    },
                  }),
                })
                if (status === 'completed') notifyForegroundEnd = notify
                else notify()
              }
            }

            // Clean up scoped skills and the dumpState entry so they don't
            // accumulate. Skip if backgrounded — the backgrounded agent's
            // finally handles cleanup, and it still needs its skills.
            if (!wasBackgrounded) {
              clearInvokedSkillsForAgent(syncAgentId)
              clearDumpState(syncAgentId)
            }

            // Cancel auto-background timer if agent completed before it fired
            cancelAutoBackground?.()

            // Clean up worktree if applicable (in finally to handle abort/error paths)
            // Skip if backgrounded — the background continuation is still running in it
            if (!wasBackgrounded) {
              worktreeResult = await cleanupWorktreeIfNeeded()
            }
          }

          try {
          // Re-throw abort errors
          // TODO: Find a cleaner way to express this
          const lastMessage = agentMessages.findLast(
            _ => _.type !== 'system' && _.type !== 'progress',
          )
          if (lastMessage && isSyntheticMessage(lastMessage)) {
            logEvent('tengu_agent_tool_terminated', {
              agent_type:
                metadata.agentType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              model:
                metadata.resolvedAgentModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              duration_ms: Date.now() - metadata.startTime,
              is_async: false,
              is_built_in_agent: metadata.isBuiltInAgent,
              reason:
                'user_cancel_sync' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            })
            spawnedSubagent?.cancelledAfterCompletion()
            reportStopped()
            throw new AbortError()
          }

          // If an error occurred during iteration, try to return a result with
          // whatever messages we have. If we have no assistant messages,
          // re-throw the error so it's properly handled by the tool framework.
          if (syncAgentError) {
            // Check if we have any assistant messages to return
            const hasAssistantMessages = agentMessages.some(
              msg => msg.type === 'assistant',
            )

            // A run that ended on an API error has nothing to report: official 2.1.329 reports it
            // failed and the parent reads the API error, as with no messages at all.
            const terminated = agentApiTerminationText(agentMessages, metadata.resolvedAgentModel)
            if (!hasAssistantMessages || terminated !== undefined) {
              // No messages collected, re-throw the error
              spawnedSubagent?.failed()
              const answer = await reportAgentEnd(toolUseContext.modsSnapshot, reportTarget, syncAgentId, 'failed', unreviewedAgentReport('', toolUseContext))
              if ('consumed' in answer) throw new Error(answer.consumed)
              throw terminated === undefined ? syncAgentError : Object.assign(new Error(terminated), {
                name: 'AgentApiErrorTerminationError',
                responseText: syncAgentError instanceof AgentApiError ? syncAgentError.responseText : undefined,
              })
            }

            // We have some messages, try to finalize and return them
            // This allows the parent agent to see partial progress even after an error
            logForDebugging(
              `Sync agent recovering from error with ${agentMessages.length} messages`,
            )
          }

          const agentResult = finalizeAgentTool(
            agentMessages,
            syncAgentId,
            metadata,
          )
          spawnedSubagent?.completed()

          // A partial result after an error is still what the parent reads, so it is reviewed too.
          const report = agentReportOf(agentResult, () => reviewAgentHandoff({
            agentMessages,
            tools: toolUseContext.options.tools,
            toolPermissionContext: toolUseContext.getAppState().toolPermissionContext,
            abortSignal: toolUseContext.abortController.signal,
            subagentType: selectedAgent.agentType,
            totalToolUseCount: agentResult.totalToolUseCount,
          }))
          const answer = await reportAgentEnd(toolUseContext.modsSnapshot, reportTarget, syncAgentId, syncAgentError ? 'failed' : 'completed', report)
          const reported = withSubagentToolsUsed(applyAgentReport(agentResult, report, answer), agentMessages, toolUseContext)
          notifyForegroundEnd?.(agentResultReport(reported))
          notifyForegroundEnd = undefined

          return {
            data: {
              status: 'completed' as const,
              prompt,
              ...reported,
              ...worktreeResult,
              canContinueAgent: canContinueAgent(toolUseContext.options.tools),
            },
          }
          } finally {
            // The result could not be built: consumers still learn the run ended.
            notifyForegroundEnd?.()
          }
        }),
      )
    }
    } finally {
      if (ownsSlot) releaseSlot()
    }
    }

    const snapshot = toolUseContext.modsSnapshot
    if (!snapshot?.hasHooks('agent.spawn')) return execute()
    const input: ModInput = {
      tool_use_id: toolUseContext.toolUseId,
      prompt,
      description,
      subagentType: selectedAgent.agentType,
      provider: providerForAgent(selectedAgent, snapshot),
      parentModel: toolUseContext.options.mainLoopModel,
      permissionMode,
      background: shouldSpawnTeammate || shouldRunInBackground(),
      ...(shouldSpawnTeammate && { isTeammate: true }),
      fork: isForkPath,
      ...(name !== undefined && { name }),
      ...(model !== undefined && { model }),
      ...(effort !== undefined && { effort }),
      ...(cwd !== undefined && { cwd }),
      ...(toolUseContext.agentId !== undefined && { parentAgentId: toolUseContext.agentId }),
    }
    const validateInput = (value: ModInput) => validateModAgentSpawnInput(value, input)
    let completion: ReturnType<typeof execute> | undefined
    const result = await snapshot.dispatch('agent.spawn', input, async value => {
      validateInput(value)
      if (completion) return started.promise
      prompt = value.prompt as string
      description = normalizeAgentDescription(value.description as string)
      model = value.model as string | undefined
      effort = value.effort as EffortValue | undefined
      cwd = value.cwd as string | undefined
      run_in_background = value.background as boolean
      if (!isForkPath && value.subagentType !== selectedAgent.agentType) {
        const resolution = resolveAgentType({
          requestedType: value.subagentType as string,
          activeAgents: toolUseContext.options.agentDefinitions.activeAgents,
          allowedAgentTypes: toolUseContext.options.agentDefinitions.allowedAgentTypes,
          permissionContext: appState.toolPermissionContext,
        })
        selectedAgent = resolution.agent
        selectedAgentMatchKind = resolution.matchKind
        if (!(await isAgentOffered(selectedAgent, {
          snapshot,
          signal: toolUseContext.abortController.signal,
        }))) throw new Error(`Agent type '${selectedAgent.agentType}' is not offered`)
      }
      if (isCurrentInProcessTeammate && run_in_background) {
        throw new Error('In-process teammates cannot spawn background agents.')
      }
      // Explicit middleware background overrides the definition default.
      selectedAgent = { ...selectedAgent, background: run_in_background }
      completion = execute()
      void completion.catch(started.reject)
      return started.promise
    }, { signal: toolUseContext.abortController.signal, validateInput, restoreInput: restoreModAgentSpawnInput }) as { deny?: string }
    if (result.deny !== undefined) throw new Error(result.deny)
    if (!completion) throw new Error('agent.spawn did not start an agent')
    return completion
  },
  isReadOnly() {
    return true // delegates permission checks to its underlying tools
  },
  toAutoClassifierInput(input) {
    const i = input as AgentToolInput
    const tags = [
      i.subagent_type,
      i.mode ? `mode=${i.mode}` : undefined,
    ].filter((t): t is string => t !== undefined)
    const prefix = tags.length > 0 ? `(${tags.join(', ')}): ` : ': '
    return `${prefix}${i.prompt}`
  },
  isConcurrencySafe() {
    return true
  },
  deferUntilStreamComplete(input) {
    return normalizeAgentType(input.subagent_type ?? '') === FORK_AGENT.agentType
  },
  userFacingName,
  userFacingNameBackgroundColor,
  getActivityDescription(input) {
    return input?.description ?? 'Running task'
  },
  async checkPermissions(input, context): Promise<PermissionResult> {
    const appState = context.getAppState()

    // Only route through auto mode classifier when in auto mode
    // In all other modes, auto-approve sub-agent generation
    // Note: isAnt() guard enables dead code elimination for external builds
    if (
      isAnt() &&
      appState.toolPermissionContext.mode === 'auto'
    ) {
      return {
        behavior: 'passthrough',
        message: 'Agent tool requires permission to spawn sub-agents.',
      }
    }

    return { behavior: 'allow', updatedInput: input }
  },
  mapToolResultToToolResultBlockParam(data, toolUseID) {
    // Multi-agent spawn result
    const internalData = data as InternalOutput
    if (
      typeof internalData === 'object' &&
      internalData !== null &&
      'status' in internalData &&
      internalData.status === 'teammate_spawned'
    ) {
      const spawnData = internalData as TeammateSpawnedOutput
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: [
          {
            type: 'text',
            text: `Spawned successfully. (This tool result is internal metadata — never quote or paste any part of it, including the ID below, into a user-facing reply.)
agent_id: ${spawnData.agent_id}
name: ${spawnData.name}
The agent is now running and will receive instructions via mailbox. Its messages are delivered to you automatically. If you have nothing else to do until it reports, end your turn instead of checking on its work.`,
          },
        ],
      }
    }
    if ('status' in internalData && internalData.status === 'remote_launched') {
      const r = internalData
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: [
          {
            type: 'text',
            text: `Remote agent launched in CCR.\ntaskId: ${r.taskId}\nsession_url: ${r.sessionUrl}\noutput_file: ${r.outputFile}\nThe agent is running remotely. You will be notified automatically when it completes.\nBriefly tell the user what you launched and end your response.`,
          },
        ],
      }
    }
    if (data.status === 'async_launched') {
      const prefix = `Async agent launched successfully. (This tool result is internal metadata — never quote or paste any part of it, including the agentId below, into a user-facing reply.)\nagentId: ${data.agentId} (internal ID - do not mention to user.${data.canContinueAgent === false ? '' : ` Use ${SEND_MESSAGE_TOOL_NAME} with to: '${data.agentId}', summary: '<5-10 word recap>' to continue this agent.`})\nThe agent is working in the background. You will be notified automatically when it completes. You know nothing about its results until that notification arrives — do not report, assume, or predict them; continue other work or respond to the user in the meantime.`
      const instructions = data.canReadOutputFile && data.outputFile
        ? `Do not duplicate this agent's work — avoid working with the same files or topics it is using.\noutput_file: ${data.outputFile}\nDo NOT ${FILE_READ_TOOL_NAME} or tail this file via the shell tool — it is the full subagent JSONL transcript and reading it will overflow your context. If the user asks for progress, say the agent is still running; you'll get a completion notification.`
        : `In your own words, briefly tell the user what you launched — do not echo this tool result. Agent results will arrive in a subsequent message. If the user asks for progress, say the agent is still running.`
      const text = `${prefix}\n${instructions}`
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: [
          {
            type: 'text',
            text,
          },
        ],
      }
    }
    if (data.status === 'completed') {
      const worktreeData = data as Record<string, unknown>
      const worktreeInfoText = worktreeData.worktreePath
        ? `\nworktreePath: ${worktreeData.worktreePath}\nworktreeBranch: ${worktreeData.worktreeBranch}`
        : ''
      // If the subagent completes with no content, the tool_result is just the
      // agentId/usage trailer below — a metadata-only block at the prompt tail.
      // Some models read that as "nothing to act on" and end their turn
      // immediately. Say so explicitly so the parent has something to react to.
      const contentOrMarker =
        data.content.length > 0
          ? data.content
          : [
              {
                type: 'text' as const,
                text: '(Subagent completed but returned no output.)',
              },
            ]
      // As official 2.1.329: every finished run reads as a hand-back, the
      // harness notes above the frame and the report indented under it.
      const framed = isHandbackProvenanceEnabled()
        ? [{ type: 'text' as const, text: frameSubagentHandback(contentOrMarker, data.content.length > 0 ? data : undefined) }]
        : undefined
      // One-shot built-ins (Explore, Plan) are never continued via SendMessage
      // — the agentId hint and <usage> block are dead weight (~135 chars ×
      // 34M Explore runs/week ≈ 1-2 Gtok/week). Telemetry doesn't parse this
      // block (it uses logEvent in finalizeAgentTool), so dropping is safe.
      // agentType is optional for resume compat — missing means show trailer.
      if (
        data.agentType &&
        ONE_SHOT_BUILTIN_AGENT_TYPES.has(data.agentType) &&
        !worktreeInfoText
      ) {
        return {
          tool_use_id: toolUseID,
          type: 'tool_result',
          content: framed ?? contentOrMarker,
        }
      }
      const trailer = `agentId: ${data.agentId}${data.canContinueAgent === false ? '' : ` (use ${SEND_MESSAGE_TOOL_NAME} with to: '${data.agentId}', summary: '<5-10 word recap>' to continue this agent)`}${worktreeInfoText}
<usage>subagent_tokens: ${data.totalTokens}
tool_uses: ${data.totalToolUseCount}
duration_ms: ${data.totalDurationMs}</usage>`
      // A framed report and its trailer are one text block.
      if (framed) {
        return {
          tool_use_id: toolUseID,
          type: 'tool_result',
          content: [{ type: 'text', text: `${framed[0]!.text}\n${trailer}` }],
        }
      }
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: [...contentOrMarker, { type: 'text', text: trailer }],
      }
    }
    data satisfies never
    throw new Error(
      `Unexpected agent tool result status: ${(data as { status: string }).status}`,
    )
  },
  renderToolResultMessage,
  renderToolUseMessage,
  renderToolUseTag,
  renderToolUseProgressMessage,
  renderToolUseRejectedMessage,
  renderToolUseErrorMessage,
  renderGroupedToolUse: renderGroupedAgentToolUse,
} satisfies ToolDef<InputSchema, Output, Progress>)

// buildTool spreads the definition; preserve a live schema getter for settings changes.
Object.defineProperty(AgentTool, 'inputSchema', { get: inputSchema })

/** Official 2.1.311: an agent can be continued only when SendMessage is offered. */
function canContinueAgent(tools: Tools): boolean {
  return tools.some(tool => toolMatchesName(tool, SEND_MESSAGE_TOOL_NAME))
}

function resolveTeamName(
  input: { team_name?: string },
  appState: { teamContext?: { teamName: string } },
): string | undefined {
  if (!isAgentSwarmsEnabled()) return undefined
  return input.team_name || appState.teamContext?.teamName
}
