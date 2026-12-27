/**
 * Shared spawn module for teammate creation.
 * Extracted from TeammateTool to allow reuse by AgentTool.
 */

import React from 'react'
import {
  getSessionId,
} from '../../bootstrap/state.js'
import type { AppState } from '../../state/AppState.js'
import { createTaskStateBase, generateTaskId } from '../../Task.js'
import type { ToolUseContext } from '../../Tool.js'
import type { InProcessTeammateTaskState } from '../../tasks/InProcessTeammateTask/types.js'
import { formatAgentId } from '../../utils/agentId.js'
import { quote } from '../../utils/bash/shellQuote.js'
import { getCwd } from '../../utils/cwd.js'
import { logForDebugging } from '../../utils/debug.js'
import { errorMessage } from '../../utils/errors.js'
import { getDefaultEffortForModel, type EffortValue } from '../../utils/effort.js'
import { execFileNoThrow } from '../../utils/execFileNoThrow.js'
import { getDefaultMainLoopModel } from '../../utils/model/model.js'
import type { PermissionMode } from '../../utils/permissions/PermissionMode.js'
import { isTmuxAvailable } from '../../utils/swarm/backends/detection.js'
import {
  detectAndGetBackend,
  getBackendByType,
  isInProcessEnabled,
  markInProcessFallback,
  resetBackendDetection,
} from '../../utils/swarm/backends/registry.js'
import { getTeammateModeFromSnapshot } from '../../utils/swarm/backends/teammateModeSnapshot.js'
import type { BackendType } from '../../utils/swarm/backends/types.js'
import { isPaneBackend } from '../../utils/swarm/backends/types.js'
import {
  SWARM_SESSION_NAME,
  TEAM_LEAD_NAME,
  TMUX_COMMAND,
} from '../../utils/swarm/constants.js'
import { It2SetupPrompt } from '../../utils/swarm/It2SetupPrompt.js'
import { startInProcessTeammate } from '../../utils/swarm/inProcessRunner.js'
import {
  type InProcessSpawnConfig,
  spawnInProcessTeammate,
} from '../../utils/swarm/spawnInProcess.js'
import {
  buildInheritedCliFlags,
  buildInheritedEnvVars,
  getTeammateCommand,
} from '../../utils/swarm/spawnUtils.js'
import {
  appendOrUpdateTeamMemberAsync,
  readTeamFileAsync,
  sanitizeAgentName,
  sanitizeName,
} from '../../utils/swarm/teamHelpers.js'
import {
  assignTeammateColor,
  createTeammatePaneInSwarmView,
  enablePaneBorderStatus,
  isInsideTmux,
  sendCommandToPane,
} from '../../utils/swarm/teammateLayoutManager.js'
import { resolveTeammateModel } from '../../utils/swarm/teammateModel.js'
import { registerTask } from '../../utils/task/framework.js'
import { writeToMailbox } from '../../utils/teammateMailbox.js'
import type { AgentDefinition } from '../AgentTool/loadAgentsDir.js'

// ============================================================================
// Types
// ============================================================================

export type SpawnOutput = {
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

type SpawnResult = { data: SpawnOutput; loopAgentId?: string }

export type SpawnTeammateConfig = {
  name: string
  prompt: string
  team_name?: string
  cwd?: string
  use_splitpane?: boolean
  plan_mode_required?: boolean
  permissionMode?: PermissionMode
  permissions?: string[]
  model?: string
  agent_type?: string
  effort?: EffortValue
  description?: string
  /** request_id of the API call whose response contained the tool_use that
   *  spawned this teammate. Threaded through to TeammateAgentContext for
   *  lineage tracing on tengu_api_* events. */
  invokingRequestId?: string
}

// Internal input type matching TeammateTool's spawn parameters
type SpawnInput = {
  name: string
  prompt: string
  team_name?: string
  cwd?: string
  use_splitpane?: boolean
  plan_mode_required?: boolean
  permissionMode?: PermissionMode
  permissions?: string[]
  model: string
  agent_type?: string
  effort?: EffortValue
  description?: string
  invokingRequestId?: string
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Checks if a tmux session exists
 */
async function hasSession(sessionName: string): Promise<boolean> {
  const result = await execFileNoThrow(TMUX_COMMAND, [
    'has-session',
    '-t',
    sessionName,
  ])
  return result.code === 0
}

/**
 * Creates a new tmux session if it doesn't exist
 */
async function ensureSession(sessionName: string): Promise<void> {
  const exists = await hasSession(sessionName)
  if (!exists) {
    const result = await execFileNoThrow(TMUX_COMMAND, [
      'new-session',
      '-d',
      '-s',
      sessionName,
    ])
    if (result.code !== 0) {
      throw new Error(
        `Failed to create tmux session '${sessionName}': ${result.stderr || 'Unknown error'}`,
      )
    }
  }
}


/**
 * Generates a unique teammate name by checking existing team members.
 * If the name already exists, appends a numeric suffix (e.g., tester-2, tester-3).
 * @internal Exported for testing
 */
function uniqueTeammateName(baseName: string, existingNames: Set<string>): string {
  if (!existingNames.has(baseName.toLowerCase())) return baseName

  let suffix = 2
  while (existingNames.has(`${baseName}-${suffix}`.toLowerCase())) suffix++
  return `${baseName}-${suffix}`
}

export async function generateUniqueTeammateName(
  baseName: string,
  teamName: string | undefined,
): Promise<string> {
  if (!teamName) return baseName
  const teamFile = await readTeamFileAsync(teamName)
  return uniqueTeammateName(
    baseName,
    new Set(teamFile?.members.map(member => member.name.toLowerCase()) ?? []),
  )
}

const pendingTeammateNames = new Map<string, Set<string>>()
let teammateNameReservationQueue = Promise.resolve()

async function reserveUniqueTeammateName(
  baseName: string,
  teamName: string,
): Promise<string> {
  const previous = teammateNameReservationQueue
  let releaseQueue!: () => void
  teammateNameReservationQueue = new Promise(resolve => {
    releaseQueue = resolve
  })
  await previous
  try {
    const teamFile = await readTeamFileAsync(teamName)
    const reserved = pendingTeammateNames.get(teamName) ?? new Set<string>()
    const existingNames = new Set([
      ...(teamFile?.members.map(member => member.name.toLowerCase()) ?? []),
      ...reserved,
    ])
    const uniqueName = uniqueTeammateName(baseName, existingNames)
    reserved.add(uniqueName.toLowerCase())
    pendingTeammateNames.set(teamName, reserved)
    return uniqueName
  } finally {
    releaseQueue()
  }
}

function releaseTeammateName(teamName: string, name: string): void {
  const reserved = pendingTeammateNames.get(teamName)
  if (!reserved) return
  reserved.delete(name.toLowerCase())
  if (reserved.size === 0) pendingTeammateNames.delete(teamName)
}

// ============================================================================
// Spawn Handlers
// ============================================================================

type PreparedSpawnIdentity = {
  appState: AppState
  teamName: string
  effectivePermissionMode: PermissionMode
  sanitizedName: string
  teammateId: string
  model: string
}

async function prepareSpawnIdentity(
  input: SpawnInput,
  context: ToolUseContext,
): Promise<PreparedSpawnIdentity> {
  const { name, prompt, plan_mode_required, permissionMode } = input

  if (!name || !prompt) {
    throw new Error('name and prompt are required for spawn operation')
  }

  // Get team name from input or inherit from leader's team context
  const appState = context.getAppState()
  const teamName = input.team_name || appState.teamContext?.teamName
  const effectivePermissionMode = plan_mode_required
    ? 'plan'
    : permissionMode ?? appState.toolPermissionContext.mode

  if (!teamName) {
    throw new Error(
      'team_name is required for spawn operation. Either provide team_name in input or call spawnTeam first to establish team context.',
    )
  }

  if (!(await readTeamFileAsync(teamName))) {
    throw new Error(
      `Team "${teamName}" does not exist. Call spawnTeam first to create the team.`,
    )
  }

  const uniqueName = await generateUniqueTeammateName(name, teamName)
  // Sanitize the name to prevent @ in agent IDs (would break agentName@teamName format)
  const sanitizedName = sanitizeAgentName(uniqueName)
  // Generate deterministic agent ID from name and team
  const teammateId = formatAgentId(sanitizedName, teamName)

  return {
    appState,
    teamName,
    effectivePermissionMode,
    sanitizedName,
    teammateId,
    model: input.model,
  }
}

function buildOutOfProcessSpawnCommand({
  workingDir,
  teammateId,
  sanitizedName,
  teamName,
  teammateColor,
  planModeRequired,
  agentType,
  effectivePermissionMode,
  permissions,
  model,
  effort,
  toolPermissionContext,
}: {
  workingDir: string
  teammateId: string
  sanitizedName: string
  teamName: string
  teammateColor: string
  planModeRequired?: boolean
  agentType?: string
  effectivePermissionMode: PermissionMode
  permissions?: string[]
  model: string
  effort?: EffortValue
  toolPermissionContext: AppState['toolPermissionContext']
}): string {
  // Note: We spawn without a prompt - initial instructions are sent via mailbox
  const binaryPath = getTeammateCommand()
  // Build teammate identity CLI args (replaces CLAUDE_CODE_* env vars)
  const teammateArgs = [
    `--agent-id ${quote([teammateId])}`,
    `--agent-name ${quote([sanitizedName])}`,
    `--team-name ${quote([teamName])}`,
    `--agent-color ${quote([teammateColor])}`,
    `--parent-session-id ${quote([getSessionId()])}`,
    planModeRequired ? '--plan-mode-required' : '',
    agentType ? `--agent-type ${quote([agentType])}` : '',
  ]
    .filter(Boolean)
    .join(' ')

  // Build CLI flags to propagate to teammate
  // Pass plan_mode_required to prevent inheriting bypass permissions
  const inheritedFlags = buildInheritedCliFlags({
    planModeRequired,
    permissionMode: effectivePermissionMode,
    allowedTools: permissions,
    model,
    effort,
    toolPermissionContext,
  })
  const flagsStr = inheritedFlags ? ` ${inheritedFlags}` : ''
  // Propagate env vars that teammates need but may not inherit from tmux split-window shells.
  // Includes CLAUDECODE, CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS, and API provider vars.
  const envStr = buildInheritedEnvVars()
  return `cd ${quote([workingDir])} && env ${envStr} ${quote([binaryPath])} ${teammateArgs}${flagsStr}`
}

async function writeInitialMailboxInstructions(
  sanitizedName: string,
  prompt: string,
  teamName: string,
  cleanupOnFailure: () => Promise<unknown>,
): Promise<void> {
  // Send initial instructions via mailbox before launching; the teammate's inbox
  // poller submits them as its first turn, so it must not start without them.
  const instructionsWritten = await writeToMailbox(
    sanitizedName,
    {
      from: TEAM_LEAD_NAME,
      text: prompt,
      timestamp: new Date().toISOString(),
    },
    teamName,
  )
  if (!instructionsWritten) {
    await cleanupOnFailure()
    throw new Error(
      `Failed to write initial instructions to ${sanitizedName}'s inbox — spawn aborted`,
    )
  }
}

async function finalizeTeammateRegistration({
  setAppState,
  teamName,
  teammateId,
  sanitizedName,
  agentType,
  model,
  prompt,
  teammateColor,
  planModeRequired,
  effectivePermissionMode,
  sessionName,
  windowName,
  paneId,
  cwd,
  backendType,
  isSplitPane,
  autoSetupLeader = false,
  loopAgentId,
  afterAppStateUpdate,
}: {
  setAppState: (updater: (prev: AppState) => AppState) => void
  teamName: string
  teammateId: string
  sanitizedName: string
  agentType?: string
  model: string
  prompt: string
  teammateColor: string
  planModeRequired?: boolean
  effectivePermissionMode: PermissionMode
  sessionName: string
  windowName: string
  paneId: string
  cwd: string
  backendType: BackendType
  isSplitPane: boolean
  autoSetupLeader?: boolean
  loopAgentId?: string
  afterAppStateUpdate?: () => void
}): Promise<SpawnResult> {
  setAppState(prev => {
    const needsLeaderSetup = autoSetupLeader && !prev.teamContext?.leadAgentId
    const leadAgentId = needsLeaderSetup
      ? formatAgentId(TEAM_LEAD_NAME, teamName)
      : prev.teamContext?.leadAgentId ?? ''
    const leadEntry = needsLeaderSetup
      ? {
          [leadAgentId]: {
            name: TEAM_LEAD_NAME,
            agentType: TEAM_LEAD_NAME,
            color: assignTeammateColor(leadAgentId),
            tmuxSessionName: sessionName,
            tmuxPaneId: 'leader',
            cwd,
            spawnedAt: Date.now(),
          },
        }
      : {}

    return {
      ...prev,
      teamContext: {
        ...prev.teamContext,
        teamName: teamName ?? prev.teamContext?.teamName ?? 'default',
        teamFilePath: prev.teamContext?.teamFilePath ?? '',
        leadAgentId,
        teammates: {
          ...(prev.teamContext?.teammates || {}),
          ...leadEntry,
          [teammateId]: {
            name: sanitizedName,
            agentType,
            color: teammateColor,
            tmuxSessionName: sessionName,
            tmuxPaneId: paneId,
            cwd,
            spawnedAt: Date.now(),
          },
        },
      },
    }
  })

  afterAppStateUpdate?.()

  // Register agent in the team file
  await appendOrUpdateTeamMemberAsync(teamName, {
    agentId: teammateId,
    name: sanitizedName,
    agentType,
    model,
    prompt,
    color: teammateColor,
    planModeRequired,
    mode: effectivePermissionMode,
    joinedAt: Date.now(),
    tmuxPaneId: paneId,
    cwd,
    subscriptions: [],
    backendType,
  })

  return {
    ...(loopAgentId !== undefined ? { loopAgentId } : {}),
    data: {
      teammate_id: teammateId,
      agent_id: teammateId,
      agent_type: agentType,
      model,
      name: sanitizedName,
      color: teammateColor,
      tmux_session_name: sessionName,
      tmux_window_name: windowName,
      tmux_pane_id: paneId,
      team_name: teamName,
      is_splitpane: isSplitPane,
      plan_mode_required: planModeRequired,
    },
  }
}

/**
 * Handle out-of-process teammate spawn using either split-pane view (default)
 * or separate tmux windows (legacy behavior).
 */
async function handleSpawnOutOfProcess(
  input: SpawnInput,
  context: ToolUseContext,
  useSplitPane: boolean,
): Promise<SpawnResult> {
  const { setAppState } = context
  const { prompt, agent_type, cwd, plan_mode_required, permissions } = input
  const {
    appState,
    teamName,
    effectivePermissionMode,
    sanitizedName,
    teammateId,
    model,
  } = await prepareSpawnIdentity(input, context)
  const workingDir = cwd || getCwd()

  let paneId: string
  let sessionName: string
  let windowName: string
  let insideTmux: boolean
  let backendType: BackendType
  let teammateColor: ReturnType<typeof assignTeammateColor>

  if (useSplitPane) {
    // Detect the appropriate backend and check if setup is needed
    let detectionResult = await detectAndGetBackend()

    // If in iTerm2 but it2 isn't set up, prompt the user
    if (detectionResult.needsIt2Setup && context.setToolJSX) {
      const tmuxAvailable = await isTmuxAvailable()

      // Show the setup prompt and wait for user decision
      const setupResult = await new Promise<
        'installed' | 'use-tmux' | 'cancelled'
      >(resolve => {
        context.setToolJSX!({
          jsx: React.createElement(It2SetupPrompt, {
            onDone: resolve,
            tmuxAvailable,
          }),
          shouldHidePromptInput: true,
        })
      })

      context.setToolJSX(null)

      if (setupResult === 'cancelled') {
        throw new Error('Teammate spawn cancelled - iTerm2 setup required')
      }

      // Clear cached detection and re-fetch so detectionResult matches the chosen backend.
      if (setupResult === 'installed' || setupResult === 'use-tmux') {
        resetBackendDetection()
        detectionResult = await detectAndGetBackend()
      }
    }

    insideTmux = await isInsideTmux()
    teammateColor = assignTeammateColor(teammateId)

    // Create a pane in the swarm view (tmux split, iTerm2 split, or external claude-swarm session)
    const paneResult = await createTeammatePaneInSwarmView(
      sanitizedName,
      teammateColor,
    )
    paneId = paneResult.paneId

    // Enable pane border status on first teammate when inside tmux
    if (paneResult.isFirstTeammate && insideTmux) {
      await enablePaneBorderStatus()
    }

    const spawnCommand = buildOutOfProcessSpawnCommand({
      workingDir,
      teammateId,
      sanitizedName,
      teamName,
      teammateColor,
      planModeRequired: plan_mode_required,
      agentType: agent_type,
      effectivePermissionMode,
      permissions,
      model,
      effort: input.effort,
      toolPermissionContext: appState.toolPermissionContext,
    })

    await writeInitialMailboxInstructions(sanitizedName, prompt, teamName, () =>
      detectionResult.backend.killPane(paneId, !insideTmux).catch(() => false),
    )

    // Use swarm socket when running outside tmux (external swarm session)
    await sendCommandToPane(paneId, spawnCommand, !insideTmux)

    sessionName = insideTmux ? 'current' : SWARM_SESSION_NAME
    windowName = insideTmux ? 'current' : 'swarm-view'
    backendType = detectionResult.backend.type
  } else {
    windowName = `teammate-${sanitizeName(sanitizedName)}`
    await ensureSession(SWARM_SESSION_NAME)
    teammateColor = assignTeammateColor(teammateId)

    const createWindowResult = await execFileNoThrow(TMUX_COMMAND, [
      'new-window',
      '-t',
      SWARM_SESSION_NAME,
      '-n',
      windowName,
      '-P',
      '-F',
      '#{pane_id}',
    ])
    if (createWindowResult.code !== 0) {
      throw new Error(
        `Failed to create tmux window: ${createWindowResult.stderr}`,
      )
    }
    paneId = createWindowResult.stdout.trim()

    const spawnCommand = buildOutOfProcessSpawnCommand({
      workingDir,
      teammateId,
      sanitizedName,
      teamName,
      teammateColor,
      planModeRequired: plan_mode_required,
      agentType: agent_type,
      effectivePermissionMode,
      permissions,
      model,
      effort: input.effort,
      toolPermissionContext: appState.toolPermissionContext,
    })

    await writeInitialMailboxInstructions(sanitizedName, prompt, teamName, () =>
      execFileNoThrow(TMUX_COMMAND, [
        'kill-window',
        '-t',
        `${SWARM_SESSION_NAME}:${windowName}`,
      ]),
    )

    const sendKeysResult = await execFileNoThrow(TMUX_COMMAND, [
      'send-keys',
      '-t',
      `${SWARM_SESSION_NAME}:${windowName}`,
      spawnCommand,
      'Enter',
    ])
    if (sendKeysResult.code !== 0) {
      throw new Error(
        `Failed to send command to tmux window: ${sendKeysResult.stderr}`,
      )
    }

    sessionName = SWARM_SESSION_NAME
    insideTmux = false
    backendType = 'tmux'
  }

  return finalizeTeammateRegistration({
    setAppState,
    teamName,
    teammateId,
    sanitizedName,
    agentType: agent_type,
    model,
    prompt,
    teammateColor,
    planModeRequired: plan_mode_required,
    effectivePermissionMode,
    sessionName,
    windowName,
    paneId,
    cwd: workingDir,
    backendType,
    isSplitPane: useSplitPane,
    afterAppStateUpdate: () => {
      // Register background task so teammates appear in the tasks pill/dialog
      registerOutOfProcessTeammateTask(setAppState, {
        teammateId,
        sanitizedName,
        teamName,
        teammateColor,
        prompt,
        model,
        plan_mode_required,
        permissionMode: effectivePermissionMode,
        paneId,
        insideTmux,
        backendType,
        toolUseId: context.toolUseId,
        spawnedWith: {
          description: input.description,
          agentType: agent_type,
          parentAgentId: context.agentId,
        },
        spawnedBy: context.modSpawnedBy,
      })
    },
  })
}

/**
 * Register a background task entry for an out-of-process (tmux/iTerm2) teammate.
 * This makes tmux teammates visible in the background tasks pill and dialog,
 * matching how in-process teammates are tracked.
 */
function registerOutOfProcessTeammateTask(
  setAppState: (updater: (prev: AppState) => AppState) => void,
  {
    teammateId,
    sanitizedName,
    teamName,
    teammateColor,
    prompt,
    model,
    plan_mode_required,
    permissionMode,
    paneId,
    insideTmux,
    backendType,
    toolUseId,
    spawnedWith,
    spawnedBy,
  }: {
    teammateId: string
    sanitizedName: string
    teamName: string
    teammateColor: string
    prompt: string
    model: string
    plan_mode_required?: boolean
    permissionMode: PermissionMode
    paneId: string
    insideTmux: boolean
    backendType: BackendType
    toolUseId?: string
    spawnedWith: NonNullable<InProcessTeammateTaskState['spawnedWith']>
    spawnedBy?: string
  },
): void {
  const taskId = generateTaskId('in_process_teammate')
  const description = `${sanitizedName}: ${prompt.substring(0, 50)}${prompt.length > 50 ? '...' : ''}`

  const abortController = new AbortController()

  const taskState: InProcessTeammateTaskState = {
    ...createTaskStateBase(
      taskId,
      'in_process_teammate',
      description,
      toolUseId,
    ),
    type: 'in_process_teammate',
    spawnedWith,
    ...(spawnedBy === undefined ? {} : { spawnedBy }),
    status: 'running',
    identity: {
      agentId: teammateId,
      agentName: sanitizedName,
      teamName,
      color: teammateColor,
      planModeRequired: plan_mode_required ?? false,
      parentSessionId: getSessionId(),
    },
    prompt,
    model,
    abortController,
    awaitingPlanApproval: false,
    permissionMode: plan_mode_required ? 'plan' : permissionMode,
    isIdle: false,
    shutdownRequested: false,
    lastReportedToolCount: 0,
    lastReportedTokenCount: 0,
    pendingUserMessages: [],
  }

  registerTask(taskState, setAppState)
  logForDebugging(
    `[spawnTeammate] agentId=${teammateId}, taskId=${taskId}, model=${model}`,
  )

  // When abort is signaled, kill the pane using the backend that created it
  // (tmux kill-pane for tmux panes, it2 session close for iTerm2 native panes).
  // SDK task_notification bookend is emitted by killInProcessTeammate (the
  // sole abort trigger for this controller).
  abortController.signal.addEventListener(
    'abort',
    () => {
      if (isPaneBackend(backendType)) {
        void getBackendByType(backendType).killPane(paneId, !insideTmux)
      }
    },
    { once: true },
  )
}

/**
 * Handle spawn operation for in-process teammates.
 * In-process teammates run in the same Node.js process using AsyncLocalStorage.
 */
async function handleSpawnInProcess(
  input: SpawnInput,
  context: ToolUseContext,
): Promise<SpawnResult> {
  const { setAppState } = context
  const { prompt, agent_type, plan_mode_required, permissions } = input
  const {
    teamName,
    effectivePermissionMode,
    sanitizedName,
    teammateId,
    model,
  } = await prepareSpawnIdentity(input, context)
  const teammateColor = assignTeammateColor(teammateId)

  // Look up the complete definition so built-in, plugin, and custom agents
  // all preserve their prompts and tool restrictions in-process.
  let agentDefinition: AgentDefinition | undefined
  if (agent_type) {
    agentDefinition = context.options.agentDefinitions.activeAgents.find(
      agent => agent.agentType === agent_type,
    )
    logForDebugging(
      `[handleSpawnInProcess] agent_type=${agent_type}, found=${!!agentDefinition}`,
    )
  }

  // Spawn in-process teammate
  const config: InProcessSpawnConfig = {
    name: sanitizedName,
    teamName,
    prompt,
    description: input.description,
    agentType: agent_type,
    parentAgentId: context.agentId,
    color: teammateColor,
    planModeRequired: plan_mode_required ?? false,
    permissionMode: effectivePermissionMode,
    model,
  }

  const result = await spawnInProcessTeammate(config, context)

  if (!result.success) {
    throw new Error(result.error ?? 'Failed to spawn in-process teammate')
  }

  logForDebugging(
    `[handleSpawnInProcess] spawn result: agentId=${teammateId}, taskId=${result.taskId}, model=${model}, hasContext=${!!result.teammateContext}, hasAbort=${!!result.abortController}`,
  )

  // Start the agent execution loop (fire-and-forget)
  if (
    result.identity &&
    result.taskId &&
    result.teammateContext &&
    result.abortController
  ) {
    startInProcessTeammate({
      identity: result.identity,
      taskId: result.taskId,
      prompt,
      description: input.description,
      model,
      effort: input.effort,
      agentDefinition,
      teammateContext: result.teammateContext,
      // Strip messages: the teammate never reads toolUseContext.messages
      // (it builds its own history via allMessages in inProcessRunner).
      // Passing the parent's full conversation here would pin it for the
      // teammate's lifetime, surviving /clear and auto-compact.
      toolUseContext: { ...context, messages: [] },
      abortController: result.abortController,
      allowedTools: permissions,
      invokingRequestId: input.invokingRequestId,
    })
    logForDebugging(
      `[handleSpawnInProcess] Started agent execution for ${teammateId}`,
    )
  }

  // Note: Do NOT send the prompt via mailbox for in-process teammates.
  // In-process teammates receive the prompt directly via startInProcessTeammate().
  // The mailbox is only needed for tmux-based teammates which poll for their initial message.
  return finalizeTeammateRegistration({
    setAppState,
    teamName,
    teammateId,
    sanitizedName,
    agentType: agent_type,
    model,
    prompt,
    teammateColor,
    planModeRequired: plan_mode_required,
    effectivePermissionMode,
    sessionName: 'in-process',
    windowName: 'in-process',
    paneId: 'in-process',
    cwd: getCwd(),
    backendType: 'in-process',
    isSplitPane: false,
    autoSetupLeader: true,
    loopAgentId: result.identity?.resumableAgentId,
  })
}

/**
 * Handle spawn operation - creates a new Claude Code instance.
 * Uses in-process mode when enabled, otherwise uses tmux/iTerm2 split-pane view.
 * Falls back to in-process if pane backend detection fails (e.g., iTerm2 without
 * it2 CLI or tmux installed).
 */
async function handleSpawn(
  input: SpawnInput,
  context: ToolUseContext,
): Promise<SpawnResult> {
  // Check if in-process mode is enabled via feature flag
  if (isInProcessEnabled()) {
    return handleSpawnInProcess(input, context)
  }

  // Pre-flight: ensure a pane backend is available before attempting pane-based spawn.
  // This handles auto-mode cases like iTerm2 without it2 or tmux installed, where
  // isInProcessEnabled() returns false but detectAndGetBackend() has no viable backend.
  // Narrowly scoped so user cancellation and other spawn errors propagate normally.
  try {
    await detectAndGetBackend()
  } catch (error) {
    // Only fall back silently in auto mode. If the user explicitly configured
    // teammateMode: 'tmux', let the error propagate so they see the actionable
    // install instructions from getTmuxInstallInstructions().
    if (getTeammateModeFromSnapshot() !== 'auto') {
      throw error
    }
    logForDebugging(
      `[handleSpawn] No pane backend available, falling back to in-process: ${errorMessage(error)}`,
    )
    // Record the fallback so isInProcessEnabled() reflects the actual mode
    // (fixes banner and other UI that would otherwise show tmux attach commands).
    markInProcessFallback()
    return handleSpawnInProcess(input, context)
  }

  // Backend is available (and now cached) - proceed with pane spawning.
  // Any errors here (user cancellation, validation, etc.) propagate to the caller.
  return handleSpawnOutOfProcess(input, context, input.use_splitpane !== false)
}

// ============================================================================
// Main Export
// ============================================================================

/**
 * Spawns a new teammate with the given configuration.
 * This is the main entry point for teammate spawning, used by both TeammateTool and AgentTool.
 */
export async function spawnTeammate(
  config: SpawnTeammateConfig,
  context: ToolUseContext,
): Promise<SpawnResult> {
  const appState = context.getAppState()
  const teamName = config.team_name || appState.teamContext?.teamName
  const definition = context.options.agentDefinitions.activeAgents.find(
    agent => agent.agentType === config.agent_type,
  )
  const input: SpawnInput = {
    ...config,
    effort: config.effort ?? definition?.effort ?? appState.effortValue ??
      getDefaultEffortForModel(context.options.mainLoopModel ?? appState.mainLoopModel ?? getDefaultMainLoopModel()),
    model: resolveTeammateModel(
      config.model,
      context.options.mainLoopModel ??
        appState.mainLoopModel ??
        getDefaultMainLoopModel(),
      definition?.model,
      config.plan_mode_required
        ? 'plan'
        : config.permissionMode ?? appState.toolPermissionContext.mode,
    ),
  }
  logForDebugging(`[spawnTeammate] name=${config.name}, model=${input.model}`)
  if (!teamName || !config.name) return handleSpawn(input, context)

  const reservedName = await reserveUniqueTeammateName(config.name, teamName)
  try {
    return await handleSpawn(
      { ...input, name: reservedName, team_name: teamName },
      context,
    )
  } finally {
    releaseTeammateName(teamName, reservedName)
  }
}
