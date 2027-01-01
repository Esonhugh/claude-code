import {
  getAdditionalDirectoriesForClaudeMd,
  getInlinePlugins,
  getInlinePluginsNoMcp,
  setAdditionalDirectoriesForClaudeMd,
  setInlinePlugins,
  setInlinePluginsNoMcp,
  takeModelUsageSinceLastResult,
  trackModelUsageSinceLastResult,
} from '../bootstrap/state.js'
import { setModToolCheckPermissionHost } from '../services/tools/toolHooks.js'
import {
  getInitializeLaunchReceipts,
  getInitializePluginsApplied,
  joinReloadAddPlugins,
} from '../entrypoints/sdk/launchInitialize.js'
import { createSdkStreamState } from './streamState.js'
import { createModCommandQueue } from '../services/mods/commandRunQueue.js'
import { createModMcpConnections } from '../services/mods/mcpConnect.js'
import { createModRemoteUIControl } from '../services/mods/remoteUiControl.js'
import { createModRemoteUiHost, MOD_REMOTE_ASK_TIMEOUT_MS } from '../services/mods/remoteUiAsk.js'
import { SDKControlUIResponseSchemas } from '../entrypoints/sdk/modsControlSchemas.js'
import { copyModCallerChain } from '../services/mods/callerChain.js'
// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { feature } from 'bun:bundle'
import { restoreAgentNames, restoreSendMessagePins } from '../utils/sendMessagePins.js'
import { FAILED_PROMPT_BATCH_DROP, UNSUBMITTED_PROMPT_DROP } from '../services/mods/promptAdapter.js'
import { readFile, stat } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import {
  downloadUserSettings,
  redownloadUserSettings,
} from 'src/services/settingsSync/index.js'
import { waitForRemoteManagedSettingsToLoad } from 'src/services/remoteManagedSettings/index.js'
import { StructuredIO } from 'src/cli/structuredIO.js'
import { RemoteIO } from 'src/cli/remoteIO.js'
import { restoreSessionCosts } from 'src/cost-tracker.js'
import {
  type Command,
  formatDescriptionWithSource,
  getCommandName,
  getSkillToolCommands,
  toSdkSlashCommands,
} from 'src/commands.js'
import { createStreamlinedTransformer } from 'src/utils/streamlinedTransform.js'
import { installStreamJsonStdoutGuard } from 'src/utils/streamJsonStdoutGuard.js'
import { startRemoteStdioProxyBridge } from 'src/ssh/sshStdioTunnel.js'
import type { ToolPermissionContext } from 'src/Tool.js'
import {
  applyThinkingRequest,
  THINKING_DISPLAYS,
  type ThinkingConfig,
  type ThinkingDisplay,
} from 'src/utils/thinking.js'
import { assembleToolPool, filterToolsByDenyRules } from 'src/tools.js'
import uniqBy from 'lodash-es/uniqBy.js'
import { uniq } from 'src/utils/array.js'
import { mergeAndFilterTools } from 'src/utils/toolPool.js'
import {
  logEvent,
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
} from 'src/services/analytics/index.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from 'src/services/analytics/growthbook.js'
import { logForDebugging } from 'src/utils/debug.js'
import {
  logForDiagnosticsNoPII,
  withDiagnosticsTiming,
} from 'src/utils/diagLogs.js'
import { toolMatchesName, type Tool, type Tools, type ToolUseContext } from 'src/Tool.js'
import {
  type AgentDefinition,
  isBuiltInAgent,
  parseAgentsFromJson,
} from 'src/tools/AgentTool/loadAgentsDir.js'
import { resolveAgentTools } from 'src/tools/AgentTool/agentToolUtils.js'
import type { Message, NormalizedUserMessage } from 'src/types/message.js'
import type { QueuedCommand } from 'src/types/textInputTypes.js'
import {
  dequeue,
  dequeueAllMatching,
  enqueue,
  enqueueTracked,
  hasCommandsInQueue,
  isDrainableMainThreadCommand,
  peek,
  remove,
  subscribeToCommandQueue,
  getCommandsByMaxPriority,
  getCommandQueueSnapshot,
} from 'src/utils/messageQueueManager.js'
import { notifyCommandLifecycle } from 'src/utils/commandLifecycle.js'
import { enqueueInboundMessage } from '../utils/inboundMessageQueue.js'
import { getConfigRows } from '../components/Settings/configRows.js'
import {
  batchSetInteractiveConfig,
  type ConfigBatchEntry,
  getPrintConfigRows,
  listInteractiveConfig,
  normalizeConfigScope,
  reloadRuntimeConfigIntoAppState,
  setInteractiveConfig,
} from './configControl.js'
import { createModConfig, type ModConfigValue } from '../services/mods/config.js'
import { createToolCatalogForContext } from '../services/mods/toolCatalog.js'
import { createModToolHost } from '../services/mods/toolHost.js'
import { projectModSessionMessages } from '../services/mods/sessionMessages.js'
import { readModBoundAgentMessages } from '../services/mods/sessionTranscript.js'
import { countModSessionTurns } from '../services/mods/sessionTurns.js'
import { captureModSessionUsage } from '../services/mods/sessionUsage.js'
import {
  getSessionState,
  notifySessionStateChanged,
  notifySessionMetadataChanged,
  setPermissionModeChangedListener,
  type RequiresActionDetails,
  type SessionExternalMetadata,
} from 'src/utils/sessionState.js'
import { externalMetadataToAppState } from 'src/state/onChangeAppState.js'
import { getInMemoryErrors, logError, logMCPDebug } from 'src/utils/log.js'
import {
  writeToStdout,
  registerProcessOutputErrorHandlers,
} from 'src/utils/process.js'
import type { Stream } from 'src/utils/stream.js'
import { EMPTY_USAGE } from 'src/services/api/logging.js'
import {
  loadConversationForResume,
  type TurnInterruptionState,
} from 'src/utils/conversationRecovery.js'
import type { DeferredToolMarker } from '../utils/attachments.js'
import { getMcpServerStatusSource } from 'src/services/mcp/types.js'
import type {
  MCPServerConnection,
  McpSdkServerConfig,
  ScopedMcpServerConfig,
} from 'src/services/mcp/types.js'
import {
  CHANNEL_PERMISSION_METHOD,
  CHANNEL_PERMISSION_REQUEST_METHOD,
  ChannelMessageNotificationSchema,
  ChannelPermissionNotificationSchema,
  type ChannelPermissionRequestParams,
  gateChannelServer,
  parseChannelEntryStrings,
  wrapChannelMessage,
  findChannelEntry,
} from 'src/services/mcp/channelNotification.js'
import {
  createChannelPermissionCallbacks,
  filterPermissionRelayClients,
  isChannelPermissionRelayEnabled,
  sanitizePermissionText,
  shortRequestId,
  truncateForPreview,
} from 'src/services/mcp/channelPermissions.js'
import {
  isChannelAllowlisted,
  isChannelsEnabled,
  isDeferredChannelServer,
} from 'src/services/mcp/channelAllowlist.js'
import { parsePluginIdentifier } from 'src/utils/plugins/pluginIdentifier.js'
import { fromArray } from 'src/utils/generators.js'
import { ask } from 'src/QueryEngine.js'
import type { ModsSession } from '../services/mods/session.js'
import type { PermissionPromptTool } from 'src/utils/queryHelpers.js'
import {
  createFileStateCacheWithSizeLimit,
  mergeFileStateCaches,
  READ_FILE_STATE_CACHE_SIZE,
} from 'src/utils/fileStateCache.js'
import { expandPath } from 'src/utils/path.js'
import { extractReadFilesFromMessages } from 'src/utils/queryHelpers.js'
import { registerHookEventHandler } from 'src/utils/hooks/hookEvents.js'
import { executeFilePersistence } from 'src/utils/filePersistence/filePersistence.js'
import { finalizePendingAsyncHooks } from 'src/utils/hooks/AsyncHookRegistry.js'
import {
  claimPrintSigint,
  gracefulShutdown,
  gracefulShutdownSync,
  isShuttingDown,
} from 'src/utils/gracefulShutdown.js'
import { registerCleanup } from 'src/utils/cleanupRegistry.js'
import { createIdleTimeoutManager } from 'src/utils/idleTimeout.js'
import type {
  ModelInfo,
  SDKMessage,
  SDKUserMessage,
  SDKUserMessageReplay,
  PermissionResult,
  McpServerConfigForProcessTransport,
  McpServerStatus,
  RewindFilesResult,
} from 'src/entrypoints/agentSdkTypes.js'
import type {
  StdoutMessage,
  SDKControlInitializeRequest,
  SDKControlInitializeResponse,
  SDKControlRequest,
  SDKControlInterruptResponse,
  SDKControlResponse,
  SDKControlMcpSetServersResponse,
  SDKControlMcpSetServersRequest,
  SDKControlReloadPluginsResponse,
} from 'src/entrypoints/sdk/controlTypes.js'
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import type { PermissionMode as InternalPermissionMode } from 'src/types/permissions.js'
import { cwd } from 'process'
import { getCwd } from 'src/utils/cwd.js'
import omit from 'lodash-es/omit.js'
import reject from 'lodash-es/reject.js'
import { isPolicyAllowed } from 'src/services/policyLimits/index.js'
import type { ReplBridgeHandle } from 'src/bridge/replBridge.js'
import { getRemoteSessionUrl } from 'src/constants/product.js'
import { areSideloadFlagsDisabled, filterSideloadMcpServers } from 'src/utils/plugins/sideloadPolicy.js'
import { buildBridgeConnectUrl } from 'src/bridge/bridgeStatusUtil.js'
import { extractInboundMessageFields } from 'src/bridge/inboundMessages.js'
import { resolveAndPrepend } from 'src/bridge/inboundAttachments.js'
import type { CanUseToolFn } from 'src/hooks/useCanUseTool.js'
import {
  hasPermissionsToUseTool,
  runPermissionRequestHooksForHeadlessAgent,
  withXargsDirectExecutionHint,
} from 'src/utils/permissions/permissions.js'
import {
  type PermissionDecision,
  requiresExplicitUserApproval,
} from 'src/utils/permissions/PermissionResult.js'
import {
  normalizePermissionModeAlias,
  PERMISSION_MODES,
} from 'src/utils/permissions/PermissionMode.js'
import { safeParseJSON } from 'src/utils/json.js'
import {
  outputSchema as permissionToolOutputSchema,
  permissionPromptToolResultToPermissionDecision,
} from 'src/utils/permissions/PermissionPromptToolResultSchema.js'
import { createAbortController } from 'src/utils/abortController.js'
import { createCombinedAbortSignal } from 'src/utils/combinedAbortSignal.js'
import { generateSessionTitle } from 'src/utils/sessionTitle.js'
import { buildSideQuestionFallbackParams } from 'src/utils/queryContext.js'
import { runSideQuestion } from 'src/utils/sideQuestion.js'
import {
  processSessionStartHooks,
  processSetupHooks,
  takeInitialUserMessage,
} from 'src/utils/sessionStart.js'
import {
  DEFAULT_OUTPUT_STYLE_NAME,
  clearAllOutputStylesCache,
  getAllOutputStyles,
} from 'src/constants/outputStyles.js'
import { clearOutputStyleCaches } from 'src/outputStyles/loadOutputStylesDir.js'
import { FileReadTool } from 'src/tools/FileReadTool/FileReadTool.js'
import {
  allWorkingDirectories,
  checkReadPermissionForTool,
} from 'src/utils/permissions/filesystem.js'
import { isSettingSourceEnabled } from 'src/utils/settings/constants.js'
import { formatPeerPrompt } from 'src/utils/peerProtocol.js'
import { TEAMMATE_MESSAGE_TAG, TICK_TAG } from 'src/constants/xml.js'
import {
  getInitialSettings,
  getSettings_DEPRECATED,
  getSettingsForSource,
  getSettingsWithSources,
  updateSettingsForSource,
} from 'src/utils/settings/settings.js'
import { settingsChangeDetector } from 'src/utils/settings/changeDetector.js'
import {
  applySettingsChange,
  recheckAutoModeGate,
} from 'src/utils/settings/applySettingsChange.js'
import {
  getFastModeDisabledReason,
  isFastModeEnabled,
  getFastModeState,
} from 'src/utils/fastMode.js'
import {
  isAutoModeGateEnabled,
  getAutoModeUnavailableNotification,
  getAutoModeUnavailableReason,
  isBypassPermissionsModeDisabled,
  restorePermissionModeForResume,
  transitionPermissionMode,
} from 'src/utils/permissions/permissionSetup.js'
import { applyPermissionUpdate, logPermissionModeChange } from 'src/utils/permissions/PermissionUpdate.js'
import { parseMcpPermissionModeOverride } from 'src/utils/permissions/mcpPermissionModeOverride.js'
import {
  tryGenerateSuggestion,
  logSuggestionOutcome,
  logSuggestionSuppressed,
  type PromptVariant,
} from 'src/services/PromptSuggestion/promptSuggestion.js'
import { getLastCacheSafeParams } from 'src/utils/forkedAgent.js'
import {
  clearApiKeyHelperCache,
  clearAwsCredentialsCache,
  clearCustomHeadersHelperCache,
  clearGcpCredentialsCache,
  clearOAuthTokenCache,
  getAccountInformation,
  getApiKeyFromConfigOrMacOSKeychain,
  getChatGPTAccountInformation,
  getChatGPTOAuthInfo,
  getClaudeAIOAuthTokens,
  getOpenAIApiKey,
  getOpenAIAuthInfo,
} from 'src/utils/auth.js'
import { OAuthService } from 'src/services/oauth/index.js'
import { installOAuthTokens } from 'src/cli/handlers/auth.js'
import { getAPIProvider } from 'src/utils/model/providers.js'
import type { HookCallbackMatcher } from 'src/types/hooks.js'
import { AwsAuthStatusManager } from 'src/utils/awsAuthStatusManager.js'
import type { HookEvent } from 'src/entrypoints/agentSdkTypes.js'
import {
  registerHookCallbacks,
  setInitJsonSchema,
  getInitJsonSchema,
  setSdkAgentProgressSummariesEnabled,
  setForwardSubagentText,
} from 'src/bootstrap/state.js'
import { createSyntheticOutputTool } from 'src/tools/SyntheticOutputTool/SyntheticOutputTool.js'
import { parseSessionIdentifier } from 'src/utils/sessionUrl.js'
import {
  addSessionMirror,
  hydrateRemoteSession,
  hydrateFromCCRv2InternalEvents,
  resetSessionFilePointer,
  doesMessageExistInSession,
  findUnresolvedToolUse,
  recordAttributionSnapshot,
  saveAgentSetting,
  saveMode,
  savePermissionMode,
  saveAiGeneratedTitle,
  saveCustomTitle,
  getCurrentSessionTitle,
  getTranscriptPath,
  restoreSessionMetadata,
  recordTranscript,
  searchSessionsByCustomTitle,
  getSessionIdFromLog,
  getAgentTranscriptPath,
} from 'src/utils/sessionStorage.js'
import { incrementPromptCount } from 'src/utils/commitAttribution.js'
import { isAnalyticsDisabled } from '../services/analytics/config.js'
import {
  backgroundAll,
  backgroundTaskForToolUse,
  hasBackgroundRequestHandler,
  requestBackgroundForToolUse,
  stopShellTaskAtDeadline,
} from '../tasks/LocalShellTask/LocalShellTask.js'
import { isLocalShellTask } from '../tasks/LocalShellTask/guards.js'
import { isLocalAgentTask, stopBackgroundAgentTasks } from '../tasks/LocalAgentTask/LocalAgentTask.js'
import { stopRunningWorkflowTasks } from '../tasks/LocalWorkflowTask/LocalWorkflowTask.js'
import { enqueueStopSweepNotices } from '../tasks/userStopNotice.js'
import { createSendNow, isSendNowPrompt } from '../utils/sendNow.js'
import {
  setupSdkMcpClients,
  connectToServer,
  clearServerCache,
  fetchToolsForClient,
  areMcpConfigsEqual,
  reconnectMcpServerImpl,
  callMCPToolForMod,
  callMCPToolWithUrlElicitationRetry,
  findMCPConnectionForMod,
} from 'src/services/mcp/client.js'
import {
  filterMcpServersByPolicy,
  getMcpConfigByName,
  isMcpServerDisabled,
  setMcpServerEnabled,
} from 'src/services/mcp/config.js'
import {
  performMCPOAuthFlow,
  revokeServerTokens,
} from 'src/services/mcp/auth.js'
import {
  runElicitationHooks,
  runElicitationResultHooks,
} from 'src/services/mcp/elicitationHandler.js'
import { executeDirectoryAddedHooks, executeNotificationHooks } from 'src/utils/hooks.js'
import { mcpInfoFromString } from 'src/services/mcp/mcpStringUtils.js'
import { normalizeNameForMCP } from 'src/services/mcp/normalization.js'
import {
  commandBelongsToServer,
  filterToolsByServer,
  mcpToolKey,
  isMcpTool,
  isToolOfServer,
} from 'src/services/mcp/utils.js'
import { setupVscodeSdkMcp } from 'src/services/mcp/vscodeSdkMcp.js'
import { getAllMcpConfigs } from 'src/services/mcp/config.js'
import {
  isQualifiedForGrove,
  checkGroveForNonInteractive,
} from 'src/services/api/grove.js'
import {
  toInternalMessages,
  toSDKRateLimitInfo,
} from 'src/utils/messages/mappers.js'
import {
  createModelSwitchBreadcrumbs,
  createScheduledTaskFireMessage,
  createUserMessage,
  formatCronFireTime,
} from 'src/utils/messages.js'
import {
  checkModelSwitch,
  getModelSwitchHookInfo,
  getPostModelSwitchContext,
} from 'src/utils/model/modelSwitchHooks.js'
import { collectContextData } from 'src/commands/context/context-noninteractive.js'
import { LOCAL_COMMAND_STDOUT_TAG } from 'src/constants/xml.js'
import {
  statusListeners,
  type ClaudeAILimits,
} from 'src/services/claudeAiLimits.js'
import {
  getDefaultMainLoopModel,
  getMainLoopModel,
  modelDisplayString,
  parseUserSpecifiedModel,
} from 'src/utils/model/model.js'
import { getModelInfos } from 'src/utils/model/modelInfos.js'
import { ensureWebModelDiscovery } from 'src/services/api/bootstrap.js'
import { getModHttpServices } from '../services/mods/hostOperations.js'
import {
  clearStartupEffort,
  getEffortForModel,
  parseEffortValue,
  resolveAppliedEffort,
  savedEffortPatch,
  toPersistableEffort,
} from 'src/utils/effort.js'
import { mergeFlagSettingsInline } from 'src/utils/settings/applySettingsChange.js'
import { getConfiguredAutoCompactWindow } from 'src/services/compact/autoCompact.js'
import { validateModel } from 'src/utils/model/validateModel.js'
import { ensureModelStringsInitialized } from 'src/utils/model/modelStrings.js'
import {
  getSessionId,
  getOriginalCwd,
  getMainLoopModelOverride,
  setMainLoopModelOverride,
  setMainThreadAgentType,
  switchSession,
  isSessionPersistenceDisabled,
  getIsRemoteMode,
  getFlagSettingsInline,
  setFlagSettingsInline,
  setFlagSettingsPath,
  getMainThreadAgentType,
  getAllowedChannels,
  setAllowedChannels,
  setHasDevChannels,
  type ChannelEntry,
} from 'src/bootstrap/state.js'
import { runWithWorkload, WORKLOAD_CRON } from 'src/utils/workloadContext.js'
import type { UUID } from 'crypto'
import { randomUUID } from 'crypto'
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import type { AppState } from 'src/state/AppStateStore.js'
import {
  fileHistoryRewind,
  fileHistoryCanRestore,
  fileHistoryEnabled,
  fileHistoryGetDiffStats,
} from 'src/utils/fileHistory.js'
import {
  restoreAgentFromSession,
  restoreGoalSessionFromLog,
  restoreSessionStateFromLog,
  restoreWorktreeForResume,
} from 'src/utils/sessionRestore.js'
import { SandboxManager } from 'src/utils/sandbox/sandbox-adapter.js'
import { exec as execShell } from 'src/utils/Shell.js'
import { BashTool } from 'src/tools/BashTool/BashTool.js'
import { processToolResultBlock } from 'src/utils/toolResultStorage.js'
import { createRemoteShellTranscript } from 'src/ssh/remoteShellTranscript.js'
import { ManagedSSHControlService } from 'src/ssh/remoteSSHControl.js'
import {
  ensureSSHPermissionOverlay,
  isManagedSSHRemoteRuntime,
  overlayDirectories,
  overlayToPermissionRules,
} from 'src/ssh/managedSSHPermissions.js'
import {
  assertManagedSSHCapability,
  captureManagedSSHRuntimeEnv,
} from 'src/ssh/remoteFileSuggestions.js'
import { shouldAllowManagedPermissionRulesOnly } from 'src/utils/permissions/permissionsLoader.js'
import {
  headlessProfilerStartTurn,
  headlessProfilerCheckpoint,
  logHeadlessProfilerTurn,
} from 'src/utils/headlessProfiler.js'
import {
  startQueryProfile,
  logQueryProfileReport,
} from 'src/utils/queryProfiler.js'
import { asAgentId, asSessionId } from 'src/types/ids.js'
import { existsSync, writeFileSync } from 'fs'
import { clearGeminiAuthCaches } from '../services/gemini-auth/storage.js'
import { resetGlobalConfigCache } from '../utils/config.js'
import {
  applyConfigEnvironmentVariables,
  syncHostAuthEnv,
} from '../utils/managedEnv.js'
import { clearServedModelCatalogCache } from '../utils/model/servedModelCatalog.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import { generateTempFilePath } from '../utils/tempfile.js'
import { jsonStringify } from '../utils/slowOperations.js'
import { skillChangeDetector } from '../utils/skills/skillChangeDetector.js'
import { getCommands, clearCommandsCache } from '../commands.js'
import { clearMemoryFileCaches } from '../utils/claudemd.js'
import {
  isBareMode,
  isEnvTruthy,
  isEnvDefinedFalsy,
  getClaudeConfigHomeDir,
} from '../utils/envUtils.js'
import { installPluginsForHeadless } from '../utils/plugins/headlessPluginInstall.js'
import { refreshActivePlugins } from '../utils/plugins/refresh.js'
import { loadAllPluginsCacheOnly } from '../utils/plugins/pluginLoader.js'
import {
  isTeamLead,
  hasActiveInProcessTeammates,
  hasOtherTeammates,
  getTeamShutdownGraceMs,
  hasWorkingInProcessTeammates,
  waitForTeammatesToBecomeIdle,
} from '../utils/teammate.js'
import { killInProcessTeammate } from '../utils/swarm/spawnInProcess.js'
import {
  readUnreadMessages,
  markMessagesAsRead,
  isShutdownApproved,
  capIdleResultsInDrain,
} from '../utils/teammateMailbox.js'
import {
  findApprovedTeammateId,
  handleTeammateShutdownApproved,
} from '../utils/swarm/teammateShutdown.js'
import { registerLeaderHeadlessCanUseTool } from '../utils/swarm/leaderPermissionBridge.js'
import { getRunningTasks } from '../utils/task/framework.js'
import { isBackgroundTask } from '../tasks/types.js'
import { formatDuration } from '../utils/format.js'
import { StopTaskError, stopTask } from '../tasks/stopTask.js'
import { deliverTaskMessage } from '../tasks/deliverTaskMessage.js'
import { isInProcessTeammateTask } from '../tasks/InProcessTeammateTask/types.js'
import { isMainSessionTask } from '../tasks/LocalMainSessionTask.js'
import { isTerminalTask } from '../tasks/TerminalTask.js'
import { hostTerminalInputSchema } from '../tools/TerminalTool/actionSchemas.js'
import { askApplyPatchPerFile, isApplyPatchRule } from '../tools/ApplyPatchTool/askPerFile.js'
import { APPLY_PATCH_TOOL_NAME } from '../tools/ApplyPatchTool/prompt.js'
import { isTerminalTaskStatus } from '../taskStatus.js'
import { drainSdkOutput, enqueueSdkEvent, getTaskRunId, setSdkEventListener, taskNotificationSdkEvent } from '../utils/sdkEventQueue.js'
import { initializeGrowthBook } from '../services/analytics/growthbook.js'
import { errorMessage, toError } from '../utils/errors.js'
import { sleep } from '../utils/sleep.js'
import { isExtractModeActive } from '../memdir/paths.js'
import { isAnt } from 'src/utils/userType.js'
import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from '../constants/prompts.js'
import {
  checkResumeDropsTurn,
  RESUME_DROPS_TURN_PREFIX,
} from '../utils/resumeDropsTurn.js'


// Dead code elimination: conditional imports
/* eslint-disable @typescript-eslint/no-require-imports */
const coordinatorModeModule = feature('COORDINATOR_MODE')
  ? (require('../coordinator/coordinatorMode.js') as typeof import('../coordinator/coordinatorMode.js'))
  : null
const proactiveModule =
  feature('PROACTIVE') || feature('KAIROS')
    ? (require('../proactive/index.js') as typeof import('../proactive/index.js'))
    : null
const cronSchedulerModule = feature('AGENT_TRIGGERS')
  ? (require('../utils/cronScheduler.js') as typeof import('../utils/cronScheduler.js'))
  : null
const cronJitterConfigModule = feature('AGENT_TRIGGERS')
  ? (require('../utils/cronJitterConfig.js') as typeof import('../utils/cronJitterConfig.js'))
  : null
const cronGate = feature('AGENT_TRIGGERS')
  ? (require('../tools/ScheduleCronTool/prompt.js') as typeof import('../tools/ScheduleCronTool/prompt.js'))
  : null
const extractMemoriesModule = feature('EXTRACT_MEMORIES')
  ? (require('../services/extractMemories/extractMemories.js') as typeof import('../services/extractMemories/extractMemories.js'))
  : null
const udsMessagingModule = feature('UDS_INBOX')
  ? (require('../utils/udsMessaging.js') as typeof import('../utils/udsMessaging.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

const SHUTDOWN_TEAM_PROMPT = `<system-reminder>
You are running in non-interactive mode and cannot return a response to the user until your team is shut down.

You MUST shut down your team before preparing your final response:
1. Use SendMessage with a shutdown_request to ask each team member to shut down gracefully
2. Wait for shutdown approvals (the team is cleaned up automatically)
3. Only then provide your final response to the user

The user cannot receive your response until the team is completely shut down.
</system-reminder>

Shut down your team and prepare your final response for the user.`

// Results runHeadless has written to stdout. A SIGINT that aborts a running
// turn waits (bounded) for the next one, so the aborted turn's result is not
// lost to the exit.
let headlessResultsWritten = 0

const PRINT_BG_WAIT_CEILING_MS = 600_000

// 0 waits indefinitely; anything unparsable falls back to the default.
function getPrintBgWaitCeilingMs(): number {
  const raw = process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS
  const value = raw === undefined || raw.trim() === '' ? NaN : Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : PRINT_BG_WAIT_CEILING_MS
}

// Track message UUIDs received during the current session runtime
const MAX_RECEIVED_UUIDS = 10_000
const receivedMessageUuids = new Set<UUID>()
const receivedMessageUuidsOrder: UUID[] = []

function trackReceivedMessageUuid(uuid: UUID): boolean {
  if (receivedMessageUuids.has(uuid)) {
    return false // duplicate
  }
  receivedMessageUuids.add(uuid)
  receivedMessageUuidsOrder.push(uuid)
  // Evict oldest entries when at capacity
  if (receivedMessageUuidsOrder.length > MAX_RECEIVED_UUIDS) {
    const toEvict = receivedMessageUuidsOrder.splice(
      0,
      receivedMessageUuidsOrder.length - MAX_RECEIVED_UUIDS,
    )
    for (const old of toEvict) {
      receivedMessageUuids.delete(old)
    }
  }
  return true // new UUID
}

type PromptValue = string | ContentBlockParam[]

function toBlocks(v: PromptValue): ContentBlockParam[] {
  return typeof v === 'string' ? [{ type: 'text', text: v }] : v
}

// Agent SDK >= 0.3 sends initialize.systemPrompt as string[] ([""] when the
// host sets none, meaning the minimal SDK prompt). customSystemPrompt is a
// single string downstream, so join the parts and drop the cache boundary.
function normalizeSdkSystemPrompt(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return undefined
  return value
    .filter((part): part is string => typeof part === 'string' && part !== SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    .join('\n\n')
}

/**
 * Join prompt values from multiple queued commands into one. Strings are
 * newline-joined; if any value is a block array, all values are normalized
 * to blocks and concatenated.
 */
export function joinPromptValues(values: PromptValue[]): PromptValue {
  if (values.length === 1) return values[0]!
  if (values.every(v => typeof v === 'string')) {
    return values.join('\n')
  }
  return values.flatMap(toBlocks)
}

// Official 2.1.322: a queued slash command runs on its own turn.
function isSlashPromptValue(value: PromptValue): boolean {
  if (typeof value === 'string') return value.trim().startsWith('/')
  const last = value.at(-1)
  return last?.type === 'text' && last.text.trim().startsWith('/')
}

/**
 * Whether `next` can be batched into the same ask() call as `head`. Only
 * prompt-mode commands batch, and only when the workload tag matches (so the
 * combined turn is attributed correctly) and the input-processing flags match.
 * Attributed messages stay separate so each message retains its provenance.
 * Slash commands never batch.
 */
export function canBatchWith(
  head: QueuedCommand,
  next: QueuedCommand | undefined,
): boolean {
  return (
    next !== undefined &&
    next.mode === 'prompt' &&
    head.origin === undefined &&
    next.origin === undefined &&
    head.promptSubmitMetadata === undefined &&
    next.promptSubmitMetadata === undefined &&
    (next.priority ?? 'next') === (head.priority ?? 'next') &&
    next.workload === head.workload &&
    next.isMeta === head.isMeta &&
    next.skipSlashCommands === head.skipSlashCommands &&
    next.skipAttachments === head.skipAttachments &&
    !isSlashPromptValue(head.value) &&
    !isSlashPromptValue(next.value)
  )
}

/**
 * Official 2.1.329: an empty -p prompt is an error, unless --resume or
 * --continue found a tool call that a PreToolUse hook deferred, which then runs.
 */
export function getMissingPromptError(
  inputPrompt: string | AsyncIterable<string>,
  options: {
    resume?: string | boolean
    continue?: boolean
    sdkUrl?: string
    deferredToolUse?: unknown
  },
): string | null {
  if (
    typeof inputPrompt !== 'string' ||
    inputPrompt.trim() !== '' ||
    options.sdkUrl ||
    options.deferredToolUse
  ) {
    return null
  }
  if (inputPrompt !== '') {
    return 'Error: Input contained only whitespace. Provide a prompt with text through stdin or as a prompt argument when using --print\n'
  }
  const resuming =
    (typeof options.resume === 'string' && options.resume.trim().length > 0) ||
    options.continue
  return resuming &&
    !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_DEFERRED_TOOL_RESUME)
    ? 'Error: No deferred tool marker found in the resumed session. Either the session was not deferred, the marker is stale (tool already ran), or it exceeds the tail-scan window. Provide a prompt to continue the conversation.\n'
    : 'Error: Input must be provided either through stdin or as a prompt argument when using --print\n'
}

export async function runHeadless(
  inputPrompt: string | AsyncIterable<string>,
  getAppState: () => AppState,
  setAppState: (f: (prev: AppState) => AppState) => void,
  commands: Command[],
  tools: Tools,
  sdkMcpConfigs: Record<string, McpSdkServerConfig>,
  agents: AgentDefinition[],
  options: {
    modsSession?: ModsSession
    continue: boolean | undefined
    resume: string | boolean | undefined
    resumeSessionAt: string | undefined
    resumeDropsTurn?: string
    sessionMirror?: boolean
    verbose: boolean | undefined
    outputFormat: string | undefined
    jsonSchema: Record<string, unknown> | undefined
    permissionPromptToolName: string | undefined
    permissionPrompts?: 'host' | 'none'
    allowedTools: string[] | undefined
    thinkingConfig: ThinkingConfig | undefined
    maxTurns: number | undefined
    maxBudgetUsd: number | undefined
    taskBudget: { total: number } | undefined
    systemPrompt: string | undefined
    appendSystemPrompt: string | undefined
    userSpecifiedModel: string | undefined
    fallbackModel: string | undefined
    teleport: string | true | null | undefined
    sdkUrl: string | undefined
    replayUserMessages: boolean | undefined
    includePartialMessages: boolean | undefined
    forkSession: boolean | undefined
    rewindFiles: string | undefined
    enableAuthStatus: boolean | undefined
    promptSuggestions?: boolean | undefined
    agent: string | undefined
    workload: string | undefined
    setupTrigger?: 'init' | 'maintenance' | undefined
    sessionStartHooksPromise?: ReturnType<typeof processSessionStartHooks>
    setSDKStatus?: ToolUseContext['setSDKStatus']
  },
): Promise<void> {
  if (
    isAnt() &&
    isEnvTruthy(process.env.CLAUDE_CODE_EXIT_AFTER_FIRST_RENDER)
  ) {
    process.stderr.write(
      `\nStartup time: ${Math.round(process.uptime() * 1000)}ms\n`,
    )
    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(0)
  }

  // Fire user settings download now so it overlaps with the MCP/tool setup
  // below. Managed settings already started in main.tsx preAction; this gives
  // user settings a similar head start. The cached promise is joined in
  // installPluginsAndApplyMcpInBackground before plugin install reads
  // enabledPlugins.
  if (
    feature('DOWNLOAD_USER_SETTINGS') &&
    (isEnvTruthy(process.env.CLAUDE_CODE_REMOTE) || getIsRemoteMode())
  ) {
    void downloadUserSettings()
  }

  let peerPermissionContextActive = Boolean(udsMessagingModule)
  if (udsMessagingModule) {
    const updateAppState = setAppState
    setAppState = updater => {
      const previous = getAppState().toolPermissionContext
      updateAppState(updater)
      const current = getAppState().toolPermissionContext
      if (
        peerPermissionContextActive &&
        (current.mode !== previous.mode ||
          current.isBypassPermissionsModeAvailable !==
            previous.isBypassPermissionsModeAvailable)
      ) {
        udsMessagingModule.refreshPeerInboundPolicy()
      }
    }
    udsMessagingModule.setPeerPermissionContext(
      () => getAppState().toolPermissionContext,
    )
  }

  // In headless mode there is no React tree, so the useSettingsChange hook
  // never runs. Subscribe directly so that settings changes (including
  // managed-settings / policy updates) are fully applied.
  const unsubscribeSettingsChanges = settingsChangeDetector.subscribe(source => {
    applySettingsChange(source, setAppState)
    udsMessagingModule?.refreshPeerInboundPolicy()

    // In headless mode, also sync the denormalized fastMode field from
    // settings. The TUI manages fastMode via the UI so it skips this.
    if (isFastModeEnabled()) {
      setAppState(prev => {
        if (source === 'flagSettings') {
          const inlineFlags = getFlagSettingsInline()
          if (inlineFlags && 'fastMode' in inlineFlags) {
            return { ...prev, fastMode: inlineFlags.fastMode === true }
          }
          return prev
        }
        const s = prev.settings as Record<string, unknown>
        const fastMode = s.fastMode === true && !s.fastModePerSessionOptIn
        return { ...prev, fastMode }
      })
    }
  })
  const unregisterSettingsCleanup = registerCleanup(async () => {
    unsubscribeSettingsChanges()
    peerPermissionContextActive = false
    udsMessagingModule?.setPeerPermissionContext(undefined)
  })

  // Proactive activation is now handled in main.tsx before getTools() so
  // SleepTool passes isEnabled() filtering. This fallback covers the case
  // where CLAUDE_CODE_PROACTIVE is set but main.tsx's check didn't fire
  // (e.g. env was injected by the SDK transport after argv parsing).
  if (
    (feature('PROACTIVE') || feature('KAIROS')) &&
    proactiveModule &&
    !proactiveModule.isProactiveActive() &&
    isEnvTruthy(process.env.CLAUDE_CODE_PROACTIVE)
  ) {
    proactiveModule.activateProactive('command')
  }

  // Periodically force a full GC to keep memory usage in check
  if (typeof Bun !== 'undefined') {
    // @ts-ignore - recovered code
    const gcTimer = setInterval(Bun.gc, 1000)
    gcTimer.unref()
  }

  // Start headless profiler for first turn
  headlessProfilerStartTurn()
  headlessProfilerCheckpoint('runHeadless_entry')

  // Check Grove requirements for non-interactive consumer subscribers
  if (await isQualifiedForGrove()) {
    await checkGroveForNonInteractive()
  }
  headlessProfilerCheckpoint('after_grove_check')

  // Initialize GrowthBook so feature flags take effect in headless mode.
  // Without this, the disk cache is empty and all flags fall back to defaults.
  void initializeGrowthBook()

  if (options.resumeSessionAt && !options.resume) {
    process.stderr.write(`Error: --resume-session-at requires --resume\n`)
    gracefulShutdownSync(1)
    return
  }

  if (options.rewindFiles && !options.resume) {
    process.stderr.write(`Error: --rewind-files requires --resume\n`)
    gracefulShutdownSync(1)
    return
  }

  if (options.rewindFiles && inputPrompt) {
    process.stderr.write(
      `Error: --rewind-files is a standalone operation and cannot be used with a prompt\n`,
    )
    gracefulShutdownSync(1)
    return
  }

  let effectiveInputPrompt = inputPrompt
  if (
    process.env.CLAUDE_CODE_SSH_STDIO_PROXY === '1' &&
    options.outputFormat === 'stream-json' &&
    typeof inputPrompt !== 'string'
  ) {
    installStreamJsonStdoutGuard()
    const bridge = await startRemoteStdioProxyBridge(inputPrompt)
    effectiveInputPrompt = bridge.input
  }
  captureManagedSSHRuntimeEnv()

  const structuredIO = getStructuredIO(effectiveInputPrompt, options)

  // When emitting NDJSON for SDK clients, any stray write to stdout (debug
  // prints, dependency console.log, library banners) breaks the client's
  // line-by-line JSON parser. Install a guard that diverts non-JSON lines to
  // stderr so the stream stays clean. Must run before the first
  // structuredIO.write below.
  if (options.outputFormat === 'stream-json') {
    installStreamJsonStdoutGuard()
  }

  // #34044: if user explicitly set sandbox.enabled=true but deps are missing,
  // isSandboxingEnabled() returns false silently. Surface the reason so users
  // know their security config isn't being enforced.
  const sandboxUnavailableReason = SandboxManager.getSandboxUnavailableReason()
  if (sandboxUnavailableReason) {
    if (SandboxManager.isSandboxRequired()) {
      process.stderr.write(
        `\nError: sandbox required but unavailable: ${sandboxUnavailableReason}\n` +
          `  sandbox.failIfUnavailable is set — refusing to start without a working sandbox.\n\n`,
      )
      gracefulShutdownSync(1)
      return
    }
    process.stderr.write(
      `\n⚠ Sandbox disabled: ${sandboxUnavailableReason}\n` +
        `  Commands will run WITHOUT sandboxing. Network and filesystem restrictions will NOT be enforced.\n\n`,
    )
  } else if (SandboxManager.isSandboxingEnabled()) {
    // Initialize sandbox with a callback that forwards network permission
    // requests to the SDK host via the can_use_tool control_request protocol.
    // This must happen after structuredIO is created so we can send requests.
    try {
      await SandboxManager.initialize(
        structuredIO.createSandboxAskCallback(),
        () => getAppState().toolPermissionContext,
      )
    } catch (err) {
      process.stderr.write(`\n❌ Sandbox Error: ${errorMessage(err)}\n`)
      gracefulShutdownSync(1, 'other')
      return
    }
  }

  if (options.outputFormat === 'stream-json' && options.sessionMirror) {
    addSessionMirror((filePath, entries) => {
      void structuredIO.write({ type: 'transcript_mirror', filePath, entries })
    })
  }

  if (options.outputFormat === 'stream-json' && options.verbose) {
    registerHookEventHandler(event => {
      const message: StdoutMessage = (() => {
        switch (event.type) {
          case 'started':
            return {
              type: 'system' as const,
              subtype: 'hook_started' as const,
              hook_id: event.hookId,
              hook_name: event.hookName,
              hook_event: event.hookEvent,
              uuid: randomUUID(),
              session_id: getSessionId(),
            }
          case 'progress':
            return {
              type: 'system' as const,
              subtype: 'hook_progress' as const,
              hook_id: event.hookId,
              hook_name: event.hookName,
              hook_event: event.hookEvent,
              stdout: event.stdout,
              stderr: event.stderr,
              output: event.output,
              uuid: randomUUID(),
              session_id: getSessionId(),
            }
          case 'response':
            return {
              type: 'system' as const,
              subtype: 'hook_response' as const,
              hook_id: event.hookId,
              hook_name: event.hookName,
              hook_event: event.hookEvent,
              output: event.output,
              stdout: event.stdout,
              stderr: event.stderr,
              exit_code: event.exitCode,
              outcome: event.outcome,
              uuid: randomUUID(),
              session_id: getSessionId(),
            }
        }
      })()
      void structuredIO.write(message)
    })
  }

  if (options.setupTrigger) {
    await processSetupHooks(options.setupTrigger)
  }

  headlessProfilerCheckpoint('before_loadInitialMessages')
  const appState = getAppState()
  const {
    messages: initialMessages,
    turnInterruptionState,
    deferredToolUse,
    agentSetting: resumedAgentSetting,
  } = await loadInitialMessages(setAppState, {
    continue: options.continue,
    teleport: options.teleport,
    resume: options.resume,
    resumeSessionAt: options.resumeSessionAt,
    resumeDropsTurn: options.resumeDropsTurn,
    forkSession: options.forkSession,
    outputFormat: options.outputFormat,
    sessionStartHooksPromise: options.sessionStartHooksPromise,
    restoredWorkerState: structuredIO.restoredWorkerState,
  })

  // Like official 2.1.329, a session that already has a name says so at startup.
  const sessionTitle = getCurrentSessionTitle(getSessionId())
  if (sessionTitle) {
    enqueueSdkEvent({
      type: 'system',
      subtype: 'session_title_changed',
      title: sessionTitle,
    })
  }

  setAppState(prev => ({
    ...prev,
    sendMessagePins: restoreSendMessagePins(initialMessages),
    agentNameRegistry: restoreAgentNames(initialMessages, prev.agentNameRegistry) ?? prev.agentNameRegistry,
  }))

  // SessionStart hooks can emit initialUserMessage — the first user turn for
  // headless orchestrator sessions where stdin is empty and additionalContext
  // alone (an attachment, not a turn) would leave the REPL with nothing to
  // respond to. The hook promise is awaited inside loadInitialMessages, so the
  // module-level pending value is set by the time we get here.
  const hookInitialUserMessage = takeInitialUserMessage()
  if (hookInitialUserMessage) {
    structuredIO.prependUserMessage(hookInitialUserMessage)
  }

  // Restore agent setting from the resumed session (if not overridden by current --agent flag
  // or settings-based agent, which would already have set mainThreadAgentType in main.tsx)
  if (!options.agent && !getMainThreadAgentType() && resumedAgentSetting) {
    const { agentDefinition: restoredAgent } = restoreAgentFromSession(
      resumedAgentSetting,
      undefined,
      { activeAgents: agents, allAgents: agents },
    )
    if (restoredAgent) {
      setAppState(prev => ({ ...prev, agent: restoredAgent.agentType }))
      // Apply the agent's system prompt for non-built-in agents (mirrors main.tsx initial --agent path)
      if (!options.systemPrompt && !isBuiltInAgent(restoredAgent)) {
        const agentSystemPrompt = restoredAgent.getSystemPrompt()
        if (agentSystemPrompt) {
          options.systemPrompt = agentSystemPrompt
        }
      }
      // Re-persist agent setting so future resumes maintain the agent
      saveAgentSetting(restoredAgent.agentType)
    }
  }

  // gracefulShutdownSync schedules an async shutdown and sets process.exitCode.
  // If a loadInitialMessages error path triggered it, bail early to avoid
  // unnecessary work while the process winds down.
  if (initialMessages.length === 0 && process.exitCode !== undefined) {
    return
  }

  // Handle --rewind-files: restore filesystem and exit immediately
  if (options.rewindFiles) {
    // File history snapshots are only created for user messages,
    // so we require the target to be a user message
    const targetMessage = initialMessages.find(
      m => m.uuid === options.rewindFiles,
    )

    if (!targetMessage || targetMessage.type !== 'user') {
      process.stderr.write(
        `Error: --rewind-files requires a user message UUID, but ${options.rewindFiles} is not a user message in this session\n`,
      )
      gracefulShutdownSync(1)
      return
    }

    const currentAppState = getAppState()
    const result = await handleRewindFiles(
      options.rewindFiles as UUID,
      currentAppState,
      setAppState,
      false,
    )
    if (!result.canRewind) {
      process.stderr.write(`Error: ${result.error || 'Unexpected error'}\n`)
      gracefulShutdownSync(1)
      return
    }

    // Rewind complete - exit successfully
    process.stdout.write(
      `Files rewound to state at message ${options.rewindFiles}\n`,
    )
    gracefulShutdownSync(0)
    return
  }

  const missingPromptError = getMissingPromptError(inputPrompt, {
    ...options,
    deferredToolUse,
  })
  if (missingPromptError) {
    process.stderr.write(missingPromptError)
    gracefulShutdownSync(1)
    return
  }

  if (options.outputFormat === 'stream-json' && !options.verbose) {
    process.stderr.write(
      'Error: When using --print, --output-format=stream-json requires --verbose\n',
    )
    gracefulShutdownSync(1)
    return
  }

  // Filter out MCP tools that are in the deny list
  const allowedMcpTools = filterToolsByDenyRules(
    appState.mcp.tools,
    appState.toolPermissionContext,
  )
  let filteredTools = [...tools, ...allowedMcpTools]

  // --permission-prompts none (official 2.1.259): nobody answers prompts, so
  // anything that would prompt is denied locally (PermissionRequest hooks
  // still run) instead of reaching the SDK host or --permission-prompt-tool.
  const permissionPromptsNone = options.permissionPrompts === 'none'
  if (permissionPromptsNone) {
    if (options.sdkUrl || options.permissionPromptToolName) {
      logForDebugging(
        `--permission-prompts none: permission prompts are answered with a local deny; the ${options.sdkUrl ? 'SDK host' : '--permission-prompt-tool'} is not consulted`,
      )
    }
    setAppState(prev => ({
      ...prev,
      toolPermissionContext: {
        ...prev.toolPermissionContext,
        shouldAvoidPermissionPrompts: true,
        denyInsteadOfPrompting: true,
      },
    }))
  }

  // When using SDK URL, always use stdio permission prompting to delegate to the SDK
  const effectivePermissionPromptToolName = permissionPromptsNone
    ? undefined
    : options.sdkUrl
      ? 'stdio'
      : options.permissionPromptToolName

  // Callback for when a permission prompt is shown
  const onPermissionPrompt = (details: RequiresActionDetails) => {
    if (feature('COMMIT_ATTRIBUTION')) {
      setAppState(prev => ({
        ...prev,
        attribution: {
          ...prev.attribution,
          permissionPromptCount: prev.attribution.permissionPromptCount + 1,
        },
      }))
    }
    notifySessionStateChanged('requires_action', details)
  }

  const canUseTool = getCanUseToolFn(
    effectivePermissionPromptToolName,
    structuredIO,
    () => getAppState().mcp.tools,
    onPermissionPrompt,
  )
  registerLeaderHeadlessCanUseTool(canUseTool)
  // tool.check names the host as the decider of core's ask when its program answers asks.
  setModToolCheckPermissionHost(effectivePermissionPromptToolName !== undefined)
  if (options.permissionPromptToolName) {
    // Remove the permission prompt tool from the list of available tools.
    filteredTools = filteredTools.filter(
      tool => !toolMatchesName(tool, options.permissionPromptToolName!),
    )
  }

  // Install errors handlers to gracefully handle broken pipes (e.g., when parent process dies)
  registerProcessOutputErrorHandlers()

  headlessProfilerCheckpoint('after_loadInitialMessages')

  // Ensure model strings are initialized before generating model options.
  // For Bedrock users, this waits for the profile fetch to get correct region strings.
  await ensureModelStringsInitialized()
  headlessProfilerCheckpoint('after_modelStrings')

  // UDS inbox store registration is deferred until after `run` is defined
  // so we can pass `run` as the onEnqueue callback (see below).

  // Only `json` + `verbose` needs the full array (jsonStringify(messages) below).
  // For stream-json (SDK/CCR) and default text output, only the last message is
  // read for the exit code / final result. Avoid accumulating every message in
  // memory for the entire session.
  const needsFullArray = options.outputFormat === 'json' && options.verbose
  const messages: SDKMessage[] = []
  let lastMessage: SDKMessage | undefined
  // A background agent's notification turn adds its own result after the first one.
  const resultTexts: string[] = []
  // Streamlined mode transforms messages when CLAUDE_CODE_STREAMLINED_OUTPUT=true and using stream-json
  // Build flag gates this out of external builds; env var is the runtime opt-in for ant builds
  const transformToStreamlined =
    feature('STREAMLINED_OUTPUT') &&
    isEnvTruthy(process.env.CLAUDE_CODE_STREAMLINED_OUTPUT) &&
    options.outputFormat === 'stream-json'
      ? createStreamlinedTransformer()
      : null

  headlessProfilerCheckpoint('before_runHeadlessStreaming')
  // Like official 2.1.329, a stream-json or SDK host gets each result's
  // per-model usage since the previous result.
  if (options.sdkUrl || options.outputFormat === 'stream-json') {
    trackModelUsageSinceLastResult()
  }
  let resultIndex = 0
  for await (const message of runHeadlessStreaming(
    structuredIO,
    appState.mcp.clients,
    [...commands, ...appState.mcp.commands],
    filteredTools,
    initialMessages,
    canUseTool,
    sdkMcpConfigs,
    getAppState,
    setAppState,
    agents,
    options,
    turnInterruptionState,
    deferredToolUse,
  )) {
    // Like official 2.1.311: each written result is numbered in run order.
    if (message.type === 'result') {
      message.result_index = resultIndex++
      const usageSinceLastResult = takeModelUsageSinceLastResult()
      if (usageSinceLastResult) {
        message.model_usage_since_last_result = usageSinceLastResult
      }
      // User sends still waiting, so a host knows another result follows.
      message.queued_turn_count = getCommandQueueSnapshot().filter(
        command =>
          command.mode === 'prompt' &&
          command.agentId === undefined &&
          !command.isMeta &&
          (command.origin === undefined || command.origin.kind === 'human'),
      ).length
    }
    if (transformToStreamlined) {
      // Streamlined mode: transform messages and stream immediately
      const transformed = transformToStreamlined(message)
      if (transformed) {
        await structuredIO.write(transformed)
      }
    } else if (options.outputFormat === 'stream-json' && options.verbose) {
      await structuredIO.write(message)
    }
    if (message.type === 'result' && options.outputFormat === 'stream-json') {
      headlessResultsWritten++
    }
    // Should not be getting control messages or stream events in non-stream mode.
    // Also filter out streamlined types since they're only produced by the transformer.
    // SDK-only system events are excluded so lastMessage stays at the result
    // (session_state_changed(idle) and any late task_notification drain after
    // result in the finally block).
    if (
      message.type !== 'control_response' &&
      message.type !== 'control_request' &&
      message.type !== 'ssh_history_chunk' &&
      // @ts-ignore - recovered code
      message.type !== 'control_cancel_request' &&
      !(
        message.type === 'system' &&
        (message.subtype === 'session_state_changed' ||
          message.subtype === 'ui_log' ||
          message.subtype === 'ui_toast' ||
          message.subtype === 'ui_notify' ||
          message.subtype === 'ui_notify_cancel' ||
          message.subtype === 'ui_status' ||
          message.subtype === 'ui_invalidate' ||
          message.subtype === 'ui_placed' ||
          message.subtype === 'ui_panes' ||
          message.subtype === 'ui_scroll' ||
          message.subtype === 'ui_focus' ||
          message.subtype === 'task_notification' ||
          message.subtype === 'task_started' ||
          message.subtype === 'task_updated' ||
          message.subtype === 'background_tasks_changed' ||
          message.subtype === 'task_progress' ||
          // @ts-ignore - recovered code
          message.subtype === 'post_turn_summary')
      ) &&
      message.type !== 'active_goal' &&
      message.type !== 'autocompact_state' &&
      message.type !== 'stream_event' &&
      message.type !== 'keep_alive' &&
      message.type !== 'transcript_mirror' &&
      // @ts-ignore - recovered code
      message.type !== 'streamlined_text' &&
      // @ts-ignore - recovered code
      message.type !== 'streamlined_tool_use_summary' &&
      message.type !== 'prompt_suggestion'
    ) {
      if (needsFullArray) {
        messages.push(message)
      }
      if (message.type === 'result' && message.subtype === 'success') {
        resultTexts.push(message.result)
      }
      lastMessage = message
    }
  }

  unsubscribeSettingsChanges()
  unregisterSettingsCleanup()
  peerPermissionContextActive = false
  udsMessagingModule?.setPeerPermissionContext(undefined)

  switch (options.outputFormat) {
    case 'json':
      if (!lastMessage || lastMessage.type !== 'result') {
        throw new Error('No messages returned')
      }
      if (options.verbose) {
        writeToStdout(jsonStringify(messages) + '\n')
        break
      }
      writeToStdout(jsonStringify(lastMessage) + '\n')
      break
    case 'stream-json':
      // already logged above
      break
    default:
      if (!lastMessage || lastMessage.type !== 'result') {
        throw new Error('No messages returned')
      }
      switch (lastMessage.subtype) {
        case 'success': {
          const text = resultTexts.join('\n\n')
          writeToStdout(text.endsWith('\n') ? text : text + '\n')
          break
        }
        case 'error_during_execution':
          writeToStdout(`Execution error`)
          break
        case 'error_max_turns':
          writeToStdout(`Error: Reached max turns (${options.maxTurns})`)
          break
        case 'error_max_budget_usd':
          writeToStdout(`Error: Exceeded USD budget (${options.maxBudgetUsd})`)
          break
        case 'error_max_structured_output_retries':
          writeToStdout(
            `Error: Failed to provide valid structured output after maximum retries`,
          )
      }
  }
  headlessResultsWritten++

  // Log headless latency metrics for the final turn
  logHeadlessProfilerTurn()

  // Drain any in-flight memory extraction before shutdown. The response is
  // already flushed above, so this adds no user-visible latency — it just
  // delays process exit so gracefulShutdownSync's 5s failsafe doesn't kill
  // the forked agent mid-flight. Gated by isExtractModeActive so the
  // tengu_slate_thimble flag controls non-interactive extraction end-to-end.
  if (feature('EXTRACT_MEMORIES') && isExtractModeActive()) {
    await extractMemoriesModule!.drainPendingExtraction()
  }

  gracefulShutdownSync(
    lastMessage?.type === 'result' && lastMessage?.is_error ? 1 : 0,
  )
}

function runHeadlessStreaming(
  structuredIO: StructuredIO,
  mcpClients: MCPServerConnection[],
  commands: Command[],
  tools: Tools,
  initialMessages: Message[],
  canUseTool: CanUseToolFn,
  sdkMcpConfigs: Record<string, McpSdkServerConfig>,
  getAppState: () => AppState,
  setAppState: (f: (prev: AppState) => AppState) => void,
  agents: AgentDefinition[],
  options: {
    modsSession?: ModsSession
    outputFormat?: string
    verbose: boolean | undefined
    jsonSchema: Record<string, unknown> | undefined
    permissionPromptToolName: string | undefined
    permissionPrompts?: 'host' | 'none'
    allowedTools: string[] | undefined
    thinkingConfig: ThinkingConfig | undefined
    maxTurns: number | undefined
    maxBudgetUsd: number | undefined
    taskBudget: { total: number } | undefined
    systemPrompt: string | undefined
    appendSystemPrompt: string | undefined
    userSpecifiedModel: string | undefined
    fallbackModel: string | undefined
    replayUserMessages?: boolean | undefined
    includePartialMessages?: boolean | undefined
    enableAuthStatus?: boolean | undefined
    agent?: string | undefined
    setSDKStatus?: ToolUseContext['setSDKStatus']
    promptSuggestions?: boolean | undefined
    workload?: string | undefined
  },
  turnInterruptionState?: TurnInterruptionState,
  deferredToolUse?: DeferredToolMarker,
): AsyncIterable<StdoutMessage> {
  let running = false
  // Handed to the first turn only; later turns must not run the call again.
  let pendingDeferredToolUse = deferredToolUse
  let runPhase:
    | 'draining_commands'
    | 'waiting_for_agents'
    | 'finally_flush'
    | 'finally_post_flush'
    | undefined
  let inputClosed = false
  // When the session first sat idle with input closed and background tasks
  // still running; reset whenever a turn is about to run.
  let bgWaitIdleSince: number | undefined
  let shutdownPromptInjected = false
  // Set once the shutdown turn left the team quiet; reset by any team activity.
  let teamQuietSince: number | undefined
  // While the team-lead inbox poll runs, it owns the end of input: it asks the
  // lead to shut the team down instead of finishing output under teammates.
  let teamPollActive = false
  let abortController: AbortController | undefined
  let shellAbortController: AbortController | undefined
  let shellCommandRunning = false
  // Same queue sendRequest() enqueues to — one FIFO for everything.
  const output = structuredIO.outbound

  // Ctrl+C in -p mode: abort the in-flight query, then shut down gracefully.
  // gracefulShutdown persists session state and flushes analytics, with a
  // failsafe timer that force-exits if cleanup hangs.
  const sigintHandler = () => {
    logForDiagnosticsNoPII('info', 'shutdown_signal', { signal: 'SIGINT' })
    if (abortController && !abortController.signal.aborted) {
      abortController.abort()
    }
    if (running) {
      const written = headlessResultsWritten
      registerCleanup(async () => {
        for (let t = 0; t < 1000 && headlessResultsWritten === written; t += 20) {
          await sleep(20)
        }
      })
    }
    void gracefulShutdown(0)
  }
  process.on('SIGINT', sigintHandler)
  claimPrintSigint()

  // Dump run()'s state at SIGTERM so a stuck session's healthsweep can name
  // the do/while(waitingForAgents) poll without reading the transcript.
  registerCleanup(async () => {
    const bg: Record<string, number> = {}
    for (const t of getRunningTasks(getAppState())) {
      if (isBackgroundTask(t)) bg[t.type] = (bg[t.type] ?? 0) + 1
    }
    logForDiagnosticsNoPII('info', 'run_state_at_shutdown', {
      run_active: running,
      run_phase: runPhase,
      worker_status: getSessionState(),
      internal_events_pending: structuredIO.internalEventsPending,
      bg_tasks: bg,
    })
  })

  // Wire the central onChangeAppState mode-diff hook to the SDK output stream.
  // This fires whenever ANY code path mutates toolPermissionContext.mode —
  // Shift+Tab, ExitPlanMode dialog, /plan slash command, rewind, bridge
  // set_permission_mode, the query loop, stop_task — rather than the two
  // paths that previously went through a bespoke wrapper.
  // The wrapper's body was fully redundant (it enqueued here AND called
  // notifySessionMetadataChanged, both of which onChangeAppState now covers);
  // keeping it would double-emit status messages.
  setPermissionModeChangedListener(newMode => {
    // Only emit for SDK-exposed modes.
    if (
      newMode === 'default' ||
      newMode === 'acceptEdits' ||
      newMode === 'bypassPermissions' ||
      newMode === 'plan' ||
      newMode === (feature('TRANSCRIPT_CLASSIFIER') && 'auto') ||
      newMode === 'dontAsk'
    ) {
      output.enqueue({
        type: 'system',
        subtype: 'status',
        status: null,
        // @ts-ignore - recovered code
        permissionMode: newMode as PermissionMode,
        uuid: randomUUID(),
        session_id: getSessionId(),
      })
    }
  })

  // Prompt suggestion tracking (push model)
  const suggestionState: {
    abortController: AbortController | null
    inflightPromise: Promise<void> | null
    lastEmitted: {
      text: string
      emittedAt: number
      promptId: PromptVariant
      generationRequestId: string | null
    } | null
  } = {
    abortController: null,
    inflightPromise: null,
    lastEmitted: null,
  }

  // Set up AWS auth status listener if enabled
  let unsubscribeAuthStatus: (() => void) | undefined
  if (options.enableAuthStatus) {
    const authStatusManager = AwsAuthStatusManager.getInstance()
    unsubscribeAuthStatus = authStatusManager.subscribe(status => {
      output.enqueue({
        type: 'auth_status',
        isAuthenticating: status.isAuthenticating,
        output: status.output,
        error: status.error,
        uuid: randomUUID(),
        session_id: getSessionId(),
      })
    })
  }

  // Set up rate limit status listener to emit SDKRateLimitEvent for all status changes.
  // Emitting for all statuses (including 'allowed') ensures consumers can clear warnings
  // when rate limits reset. The upstream emitStatusChange already deduplicates via isEqual.
  const rateLimitListener = (limits: ClaudeAILimits) => {
    const rateLimitInfo = toSDKRateLimitInfo(limits)
    if (rateLimitInfo) {
      output.enqueue({
        type: 'rate_limit_event',
        rate_limit_info: rateLimitInfo,
        uuid: randomUUID(),
        session_id: getSessionId(),
      })
    }
  }
  statusListeners.add(rateLimitListener)

  // Messages for internal tracking, directly mutated by ask(). These messages
  // include Assistant, User, Attachment, and Progress messages.
  // TODO: Clean up this code to avoid passing around a mutable array.
  const mutableMessages: Message[] = initialMessages
  if (isManagedSSHRemoteRuntime()) {
    const overlay = ensureSSHPermissionOverlay([
      getSettingsForSource('userSettings') ?? {},
      getSettingsForSource('localSettings') ?? {},
      getSettingsForSource('flagSettings') ?? {},
    ])
    const overlayRules = shouldAllowManagedPermissionRulesOnly()
      ? []
      : overlayToPermissionRules(overlay)
    const overlayDirs = overlayDirectories(overlay)
    if (overlayRules.length > 0 || overlayDirs.length > 0) {
      setAppState(prev => {
        let next = prev.toolPermissionContext
        for (const behavior of ['allow', 'deny', 'ask'] as const) {
          const rules = overlayRules
            .filter(r => r.ruleBehavior === behavior)
            .map(r => r.ruleValue)
          if (rules.length > 0) {
            next = applyPermissionUpdate(next, {
              type: 'replaceRules',
              behavior,
              rules,
              destination: 'sshOverlay',
            })
          }
        }
        if (overlayDirs.length > 0) {
          next = applyPermissionUpdate(next, {
            type: 'addDirectories',
            directories: overlayDirs.map(d => d.path),
            destination: 'sshOverlay',
          })
        }
        return { ...prev, toolPermissionContext: next }
      })
    }
  }
  const managedSSHControl = new ManagedSSHControlService({
    getHistory: () => mutableMessages,
    getSessionId,
    enqueue: message => output.enqueue(message),
    getToolPermissionContext: () => getAppState().toolPermissionContext,
    setAppState,
  })

  // Seed the readFileState cache from the transcript (content the model saw,
  // with message timestamps) so getChangedFiles can detect external edits.
  // This cache instance must persist across ask() calls, since the edit tool
  // relies on this as a global state.
  let readFileState = extractReadFilesFromMessages(
    initialMessages,
    cwd(),
    READ_FILE_STATE_CACHE_SIZE,
  )

  // Client-supplied readFileState seeds (via seed_read_state control request).
  // The stdin IIFE runs concurrently with ask() — a seed arriving mid-turn
  // would be lost to ask()'s clone-then-replace (QueryEngine.ts finally block)
  // if written directly into readFileState. Instead, seeds land here, merge
  // into getReadFileCache's view (readFileState-wins-ties: seeds fill gaps),
  // and are re-applied then CLEARED in setReadFileCache. One-shot: each seed
  // survives exactly one clone-replace cycle, then becomes a regular
  // readFileState entry subject to compact's clear like everything else.
  const pendingSeeds = createFileStateCacheWithSizeLimit(
    READ_FILE_STATE_CACHE_SIZE,
  )

  // Auto-resume interrupted turns on restart so CC continues from where it
  // left off without requiring the SDK to re-send the prompt.
  const resumeInterruptedTurnEnv =
    process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN
  if (
    turnInterruptionState &&
    turnInterruptionState.kind !== 'none' &&
    resumeInterruptedTurnEnv
  ) {
    logForDebugging(
      `[print.ts] Auto-resuming interrupted turn (kind: ${turnInterruptionState.kind})`,
    )

    // Remove the interrupted message and its sentinel, then re-enqueue so
    // the model sees it exactly once. For mid-turn interruptions, the
    // deserialization layer transforms them into interrupted_prompt by
    // appending a synthetic "Continue from where you left off." message.
    removeInterruptedMessage(mutableMessages, turnInterruptionState.message)
    enqueue({
      mode: 'prompt',
      // @ts-ignore - recovered code
      value: turnInterruptionState.message.message.content,
      uuid: randomUUID(),
    })
  }

  let activeUserSpecifiedModel = options.userSpecifiedModel
  // set_max_thinking_tokens: null resets to the spawn-time config; the
  // session display mode starts from --thinking-display (or its default).
  const spawnThinkingConfig = options.thinkingConfig
  let sessionThinkingDisplay =
    spawnThinkingConfig?.type === 'disabled'
      ? undefined
      : spawnThinkingConfig?.display
  // set_prompt_suggestions_paused: a host whose composer is hidden pauses them.
  let promptSuggestionsPaused = false
  let pendingModelSwitches = Promise.resolve()

  const streamState = createSdkStreamState({
    remote: isEnvTruthy(process.env.CLAUDE_CODE_REMOTE),
    readInputs: () => ({
      goal: getAppState().goalStatus,
      model: activeUserSpecifiedModel ? parseUserSpecifiedModel(activeUserSpecifiedModel) : getMainLoopModel(),
    }),
    enqueue: message => output.enqueue(message),
    configurationReady: isEnvTruthy(process.env.CLAUDE_CODE_REMOTE) ? initializeGrowthBook() : Promise.resolve(),
  })
  const unregisterStreamStateCleanup = registerCleanup(async () => { streamState.dispose() })
  async function finishOutput(): Promise<void> {
    await streamState.ready
    streamState.dispose()
    unregisterStreamStateCleanup()
    output.done()
  }

  function injectModelSwitchBreadcrumbs(
    modelArg: string,
    resolvedModel: string,
  ): void {
    const breadcrumbs = createModelSwitchBreadcrumbs(
      modelArg,
      modelDisplayString(resolvedModel),
    )
    mutableMessages.push(...breadcrumbs)
    for (const crumb of breadcrumbs) {
      if (
        typeof crumb.message.content === 'string' &&
        crumb.message.content.includes(`<${LOCAL_COMMAND_STDOUT_TAG}>`)
      ) {
        output.enqueue({
          type: 'user',
          message: crumb.message,
          session_id: getSessionId(),
          parent_tool_use_id: null,
          uuid: crumb.uuid,
          timestamp: crumb.timestamp,
          isReplay: true,
        } satisfies SDKUserMessageReplay)
      }
    }
  }

  // Cache SDK MCP clients to avoid reconnecting on each run
  let sdkClients: MCPServerConnection[] = []
  let sdkTools: Tools = []

  // Track which MCP clients have had elicitation handlers registered
  const elicitationRegistered = new Set<string>()

  /**
   * Register elicitation request/completion handlers on connected MCP clients
   * that haven't been registered yet. SDK MCP servers are excluded because they
   * route through SdkControlClientTransport. Hooks run first (matching REPL
   * behavior); if no hook responds, the request is forwarded to the SDK
   * consumer via the control protocol.
   */
  function registerElicitationHandlers(clients: MCPServerConnection[]): void {
    for (const connection of clients) {
      if (
        connection.type !== 'connected' ||
        elicitationRegistered.has(connection.name)
      ) {
        continue
      }
      // Skip SDK MCP servers — elicitation flows through SdkControlClientTransport
      if (connection.config.type === 'sdk') {
        continue
      }
      const serverName = connection.name

      // Wrapped in try/catch because setRequestHandler throws if the client wasn't
      // created with elicitation capability declared (e.g., SDK-created clients).
      try {
        connection.client.setRequestHandler(
          'elicitation/create',
          async (request, ctx) => {
            logMCPDebug(
              serverName,
              `Elicitation request received in print mode: ${jsonStringify(request)}`,
            )

            const mode = request.params.mode === 'url' ? 'url' : 'form'

            logEvent('tengu_mcp_elicitation_shown', {
              mode: mode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            })

            // Run elicitation hooks first — they can provide a response programmatically
            const hookResponse = await runElicitationHooks(
              serverName,
              request.params,
              ctx.mcpReq.signal,
            )
            if (hookResponse) {
              logMCPDebug(
                serverName,
                `Elicitation resolved by hook: ${jsonStringify(hookResponse)}`,
              )
              logEvent('tengu_mcp_elicitation_response', {
                mode: mode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
                action:
                  hookResponse.action as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              })
              return hookResponse
            }

            // Delegate to SDK consumer via control protocol
            const url =
              'url' in request.params
                ? (request.params.url as string)
                : undefined
            const requestedSchema =
              'requestedSchema' in request.params
                ? (request.params.requestedSchema as
                    | Record<string, unknown>
                    | undefined)
                : undefined

            const elicitationId =
              'elicitationId' in request.params
                ? (request.params.elicitationId as string | undefined)
                : undefined

            const rawResult = await structuredIO.handleElicitation(
              serverName,
              request.params.message,
              requestedSchema,
              ctx.mcpReq.signal,
              mode,
              url,
              elicitationId,
            )

            const result = await runElicitationResultHooks(
              serverName,
              rawResult,
              ctx.mcpReq.signal,
              mode,
              elicitationId,
            )

            logEvent('tengu_mcp_elicitation_response', {
              mode: mode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              action:
                result.action as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
            })
            return result
          },
        )

        // Surface completion notifications to SDK consumers (URL mode)
        connection.client.setNotificationHandler(
          'notifications/elicitation/complete',
          notification => {
            const { elicitationId } = notification.params
            logMCPDebug(
              serverName,
              `Elicitation completion notification: ${elicitationId}`,
            )
            void executeNotificationHooks({
              message: `MCP server "${serverName}" confirmed elicitation ${elicitationId} complete`,
              notificationType: 'elicitation_complete',
            })
            output.enqueue({
              type: 'system',
              subtype: 'elicitation_complete',
              mcp_server_name: serverName,
              elicitation_id: elicitationId,
              uuid: randomUUID(),
              session_id: getSessionId(),
            })
          },
        )

        elicitationRegistered.add(serverName)
      } catch {
        // setRequestHandler throws if the client wasn't created with
        // elicitation capability — skip silently
      }
    }
  }

  // Coalesce concurrent callers (run(), mcp_status, mcp_set_servers) onto one
  // in-flight setup so the SDK servers are not handshaken twice.
  let sdkMcpUpdateInFlight: Promise<void> | null = null
  function updateSdkMcp(): Promise<void> {
    sdkMcpUpdateInFlight ??= applySdkMcpUpdate().finally(() => {
      sdkMcpUpdateInFlight = null
    })
    return sdkMcpUpdateInFlight
  }

  async function applySdkMcpUpdate() {
    // Check if SDK MCP servers need to be updated (new servers added or removed)
    const currentServerNames = new Set(Object.keys(sdkMcpConfigs))
    const connectedServerNames = new Set(sdkClients.map(c => c.name))

    // Check if there are any differences (additions or removals)
    const hasNewServers = Array.from(currentServerNames).some(
      name => !connectedServerNames.has(name),
    )
    const hasRemovedServers = Array.from(connectedServerNames).some(
      name => !currentServerNames.has(name),
    )
    // Check if any SDK clients are pending and need to be upgraded
    const hasPendingSdkClients = sdkClients.some(c => c.type === 'pending')
    // Check if any SDK clients failed their handshake and need to be retried.
    // Without this, a client that lands in 'failed' (e.g. handshake timeout on
    // a WS reconnect race) stays failed forever — its name satisfies the
    // connectedServerNames diff but it contributes zero tools.
    const hasFailedSdkClients = sdkClients.some(c => c.type === 'failed')

    const haveServersChanged =
      hasNewServers ||
      hasRemovedServers ||
      hasPendingSdkClients ||
      hasFailedSdkClients

    if (haveServersChanged) {
      // Clean up removed servers
      for (const client of sdkClients) {
        if (!currentServerNames.has(client.name)) {
          if (client.type === 'connected') {
            await client.cleanup()
          }
        }
      }

      // Re-initialize all SDK MCP servers with current config
      const sdkSetup = await setupSdkMcpClients(
        sdkMcpConfigs,
        (serverName, message) =>
          structuredIO.sendMcpMessage(serverName, message),
      )
      sdkClients = sdkSetup.clients
      sdkTools = sdkSetup.tools

      // Store SDK MCP tools in appState so subagents can access them via
      // assembleToolPool. Only tools are stored here — SDK clients are already
      // merged separately in the query loop (allMcpClients) and mcp_status handler.
      // Use both old (connectedServerNames) and new (currentServerNames) to remove
      // stale SDK tools when servers are added or removed.
      const allSdkNames = uniq([...connectedServerNames, ...currentServerNames])
      setAppState(prev => ({
        ...prev,
        mcp: {
          ...prev.mcp,
          tools: [
            ...prev.mcp.tools.filter(
              t =>
                !allSdkNames.some(name =>
                  isToolOfServer(t, name),
                ),
            ),
            ...sdkTools,
          ],
        },
      }))

      // Set up the special internal VSCode MCP server if necessary.
      setupVscodeSdkMcp(sdkClients)
    }
  }

  void updateSdkMcp()

  // State for dynamically added MCP servers (via mcp_set_servers control message)
  // These are separate from SDK MCP servers and support all transport types
  let dynamicMcpState: DynamicMcpState = {
    clients: [],
    tools: [],
    configs: {},
  }

  const resolveMainThreadAgentTools = (availableTools: Tools) => {
    const agentType = getMainThreadAgentType()
    const agent = agentType
      ? currentAgents.find(a => a.agentType === agentType)
      : undefined
    return agent ? resolveAgentTools(agent, availableTools, false, true) : undefined
  }
  // Shared tool assembly for ask() and the get_context_usage control request.
  // Closes over the mutable sdkTools/dynamicMcpState bindings so both call
  // sites see late-connecting servers.
  const buildAllTools = (appState: AppState): Tools => {
    const assembledTools = assembleToolPool(
      appState.toolPermissionContext,
      appState.mcp.tools,
    )
    // `tools` holds the MCP tools seen at startup; take MCP tools from
    // appState instead so tools/list_changed and reconnects replace them.
    let allTools = uniqBy(
      mergeAndFilterTools(
        [
          ...tools.filter(tool => !isMcpTool(tool)),
          // These win over `assembledTools` in the merge, so deny rules apply here too.
          ...filterToolsByDenyRules(
            [...sdkTools, ...dynamicMcpState.tools],
            appState.toolPermissionContext,
          ),
        ],
        assembledTools,
        appState.toolPermissionContext.mode,
      ),
      'name',
    )
    // --agent / SDK `agent`: the main thread gets the agent's tools and
    // disallowedTools, like the interactive REPL.
    const mainThreadAgentTools = resolveMainThreadAgentTools(allTools)
    if (mainThreadAgentTools) allTools = mainThreadAgentTools.resolvedTools
    if (options.permissionPromptToolName) {
      allTools = allTools.filter(
        tool => !toolMatchesName(tool, options.permissionPromptToolName!),
      )
    }
    const initJsonSchema = getInitJsonSchema()
    if (initJsonSchema && !options.jsonSchema) {
      const syntheticOutputResult = createSyntheticOutputTool(initJsonSchema)
      if ('tool' in syntheticOutputResult) {
        allTools = [...allTools, syntheticOutputResult.tool]
      }
    }
    return allTools
  }

  // Bridge handle for remote-control (SDK control message).
  // Mirrors the REPL's useReplBridge hook: the handle is created when
  // `remote_control` is enabled and torn down when disabled.
  let bridgeHandle: ReplBridgeHandle | null = null
  // Cursor into mutableMessages — tracks how far we've forwarded.
  // Same index-based diff as useReplBridge's lastWrittenIndexRef.
  let bridgeLastForwardedIndex = 0

  // Forward new messages from mutableMessages to the bridge.
  // Called incrementally during each turn (so claude.ai sees progress
  // and stays alive during permission waits) and again after the turn.
  //
  // writeMessages has its own UUID-based dedup (initialMessageUUIDs,
  // recentPostedUUIDs) — the index cursor here is a pre-filter to avoid
  // O(n) re-scanning of already-sent messages on every call.
  function forwardMessagesToBridge(): void {
    if (!bridgeHandle) return
    // Guard against mutableMessages shrinking (compaction truncates it).
    const startIndex = Math.min(
      bridgeLastForwardedIndex,
      mutableMessages.length,
    )
    const newMessages = mutableMessages
      .slice(startIndex)
      .filter(m => m.type === 'user' || m.type === 'assistant')
    bridgeLastForwardedIndex = mutableMessages.length
    if (newMessages.length > 0) {
      bridgeHandle.writeMessages(newMessages)
    }
  }

  // Helper to apply MCP server changes - used by both mcp_set_servers control message
  // and background plugin installation.
  // NOTE: Nested function required - mutates closure state (sdkMcpConfigs, sdkClients, etc.)
  let mcpChangesPromise: Promise<{
    response: SDKControlMcpSetServersResponse
    sdkServersChanged: boolean
  }> = Promise.resolve({
    response: {
      added: [] as string[],
      removed: [] as string[],
      errors: {} as Record<string, string>,
    },
    sdkServersChanged: false,
  })

  function applyMcpServerChanges(
    servers: Record<string, McpServerConfigForProcessTransport>,
  ): Promise<{
    response: SDKControlMcpSetServersResponse
    sdkServersChanged: boolean
  }> {
    // Serialize calls to prevent race conditions between concurrent callers
    // (background plugin install and mcp_set_servers control messages)
    const doWork = async (): Promise<{
      response: SDKControlMcpSetServersResponse
      sdkServersChanged: boolean
    }> => {
      const oldSdkClientNames = new Set(sdkClients.map(c => c.name))

      const result = await handleMcpSetServers(
        servers,
        { configs: sdkMcpConfigs, clients: sdkClients, tools: sdkTools },
        dynamicMcpState,
        setAppState,
      )

      // Update SDK state (need to mutate sdkMcpConfigs since it's shared)
      for (const key of Object.keys(sdkMcpConfigs)) {
        delete sdkMcpConfigs[key]
      }
      Object.assign(sdkMcpConfigs, result.newSdkState.configs)
      sdkClients = result.newSdkState.clients
      sdkTools = result.newSdkState.tools
      dynamicMcpState = result.newDynamicState

      // Keep appState.mcp.tools in sync so subagents can see SDK MCP tools.
      // Use both old and new SDK client names to remove stale tools.
      if (result.sdkServersChanged) {
        const newSdkClientNames = new Set(sdkClients.map(c => c.name))
        const allSdkNames = uniq([...oldSdkClientNames, ...newSdkClientNames])
        setAppState(prev => ({
          ...prev,
          mcp: {
            ...prev.mcp,
            tools: [
              ...prev.mcp.tools.filter(
                t =>
                  !allSdkNames.some(name =>
                    isToolOfServer(t, name),
                  ),
              ),
              ...sdkTools,
            ],
          },
        }))
      }

      return {
        response: result.response,
        sdkServersChanged: result.sdkServersChanged,
      }
    }

    mcpChangesPromise = mcpChangesPromise.then(doWork, doWork)
    return mcpChangesPromise
  }

  // Config for mcp_reconnect / mcp_toggle (official ownerConfig): the
  // session's active entry wins, except for disk scopes whose file may have
  // been edited since connect.
  function getControlMcpServerConfig(
    serverName: string,
  ): ScopedMcpServerConfig | null {
    const active = [
      ...getAppState().mcp.clients,
      ...dynamicMcpState.clients,
      ...mcpClients,
      ...sdkClients,
    ].find(c => c.name === serverName)
    if (active && !DISK_MCP_SCOPES.has(active.config.scope)) {
      return active.config
    }
    return getMcpConfigByName(serverName) ?? active?.config ?? null
  }

  // Reconnects a server and puts its client, tools, commands and resources in
  // appState so the next turn sees them (mcp_toggle, channel_enable).
  async function connectServerIntoAppState(
    serverName: string,
    config: ScopedMcpServerConfig,
  ): Promise<MCPServerConnection> {
    // @ts-ignore - recovered code
    const result = await reconnectMcpServerImpl(serverName, config)
    // @ts-ignore - recovered code
    setAppState(prev => ({
      ...prev,
      mcp: {
        ...prev.mcp,
        clients: prev.mcp.clients.map(c =>
          c.name === serverName ? result.client : c,
        ),
        tools: [
          ...reject(prev.mcp.tools, t => isToolOfServer(t, serverName)),
          ...result.tools,
        ],
        commands: [
          ...reject(prev.mcp.commands, c =>
            // @ts-ignore - recovered code
            commandBelongsToServer(c, serverName),
          ),
          ...result.commands,
        ],
        resources:
          result.resources && result.resources.length > 0
            // @ts-ignore - recovered code
            ? { ...prev.mcp.resources, [serverName]: result.resources }
            : omit(prev.mcp.resources, serverName),
      },
    }))
    // A server a plugin reload added lives in dynamicMcpState only.
    if (dynamicMcpState.clients.some(c => c.name === serverName)) {
      dynamicMcpState = {
        ...dynamicMcpState,
        clients: dynamicMcpState.clients.map(c =>
          c.name === serverName ? result.client : c,
        ),
        tools: [
          ...dynamicMcpState.tools.filter(t => !isToolOfServer(t, serverName)),
          ...result.tools,
        ],
      }
    }
    if (result.client.type === 'connected') {
      registerElicitationHandlers([result.client])
      reregisterChannelHandlerAfterReconnect(result.client)
    }
    return result.client
  }

  if (feature('KAIROS') || feature('KAIROS_CHANNELS')) {
    structuredIO.channelPermissionRelay = request =>
      relayChannelPermission(
        [...getAppState().mcp.clients, ...sdkClients, ...dynamicMcpState.clients],
        request,
      )
  }

  // Build McpServerStatus[] for control responses. Shared by mcp_status and
  // reload_plugins handlers. Reads closure state: sdkClients, dynamicMcpState.
  function buildMcpServerStatuses(): McpServerStatus[] {
    const currentAppState = getAppState()
    const currentMcpClients = currentAppState.mcp.clients
    // Two servers (or tools) can normalize to one name (`a.b` and `a_b`); each still lists its own.
    const allMcpTools = uniqBy(
      [...currentAppState.mcp.tools, ...dynamicMcpState.tools],
      mcpToolKey,
    )
    const existingNames = new Set([
      ...currentMcpClients.map(c => c.name),
      ...sdkClients.map(c => c.name),
    ])
    return [
      ...currentMcpClients,
      ...sdkClients,
      ...dynamicMcpState.clients.filter(c => !existingNames.has(c.name)),
    ].map(connection => {
      let config
      if (
        connection.config.type === 'sse' ||
        connection.config.type === 'http'
      ) {
        config = {
          type: connection.config.type,
          url: connection.config.url,
          headers: connection.config.headers,
          oauth: connection.config.oauth,
        }
      } else if (connection.config.type === 'claudeai-proxy') {
        config = {
          type: 'claudeai-proxy' as const,
          url: connection.config.url,
          id: connection.config.id,
        }
      } else if (
        connection.config.type === 'stdio' ||
        connection.config.type === undefined
      ) {
        config = {
          type: 'stdio' as const,
          // @ts-ignore - recovered code
          command: connection.config.command,
          // @ts-ignore - recovered code
          args: connection.config.args,
        }
      }
      const serverTools =
        connection.type === 'connected'
          ? filterToolsByServer(allMcpTools, connection.name).map(tool => ({
              name: tool.mcpInfo?.toolName ?? tool.name,
              annotations: {
                readOnly: tool.isReadOnly({}) || undefined,
                destructive: tool.isDestructive?.({}) || undefined,
                openWorld: tool.isOpenWorld?.({}) || undefined,
              },
              ...(tool.mcpInfo?.uiMeta && { _meta: tool.mcpInfo.uiMeta }),
            }))
          : undefined
      // Capabilities passthrough with allowlist pre-filter. The IDE reads
      // experimental['claude/channel'] to decide whether to show the
      // Enable-channel prompt — only echo it if channel_enable would
      // actually pass the allowlist. Not a security boundary (the
      // handler re-runs the full gate); just avoids dead buttons.
      let capabilities: { experimental?: Record<string, unknown> } | undefined
      // Fork: devChannel marks a channel server only the allowlist keeps out
      // (channel_enable with dev: true can load it); channelActive says the
      // gate registers it in this session.
      let devChannel: true | undefined
      let channelActive: boolean | undefined
      if (
        (feature('KAIROS') || feature('KAIROS_CHANNELS')) &&
        connection.type === 'connected' &&
        connection.capabilities.experimental
      ) {
        const exp = { ...connection.capabilities.experimental }
        if (exp['claude/channel']) {
          channelActive =
            gateChannelServer(
              connection.name,
              connection.capabilities,
              connection.config.pluginSource,
            ).action === 'register'
        }
        if (
          exp['claude/channel'] &&
          (!isChannelsEnabled() ||
            !isChannelAllowlisted(connection.config.pluginSource))
        ) {
          if (isChannelsEnabled()) devChannel = true
          delete exp['claude/channel']
        }
        if (Object.keys(exp).length > 0) {
          capabilities = { experimental: exp }
        }
      }
      return {
        name: connection.name,
        status: connection.type,
        serverInfo:
          connection.type === 'connected' ? connection.serverInfo : undefined,
        error: connection.type === 'failed' ? connection.error : undefined,
        config,
        scope: connection.config.scope,
        source: getMcpServerStatusSource(connection.config),
        transport: connection.config.type ?? 'stdio',
        tools: serverTools,
        capabilities,
        devChannel,
        channelActive,
        // Fork: an approved channel plugin's server that starts on channel_enable.
        ...((feature('KAIROS') || feature('KAIROS_CHANNELS'))
          ? connection.type === 'disabled' &&
            isDeferredChannelServer(connection.name) && { channelDeferred: true }
          : {}),
      }
    })
  }

  // NOTE: Nested function required - needs closure access to applyMcpServerChanges and updateSdkMcp
  async function installPluginsAndApplyMcpInBackground(): Promise<void> {
    try {
      // Join point for user settings (fired at runHeadless entry) and managed
      // settings (fired in main.tsx preAction). downloadUserSettings() caches
      // its promise so this awaits the same in-flight request.
      await Promise.all([
        feature('DOWNLOAD_USER_SETTINGS') &&
        (isEnvTruthy(process.env.CLAUDE_CODE_REMOTE) || getIsRemoteMode())
          ? withDiagnosticsTiming('headless_user_settings_download', () =>
              downloadUserSettings(),
            )
          : Promise.resolve(),
        withDiagnosticsTiming('headless_managed_settings_wait', () =>
          waitForRemoteManagedSettingsToLoad(),
        ),
      ])

      const pluginsInstalled = await installPluginsForHeadless()

      if (pluginsInstalled) {
        await applyPluginMcpDiff()
      }
    } catch (error) {
      logError(error)
    }
  }

  // Background plugin installation for all headless users
  // Installs marketplaces from extraKnownMarketplaces and caches the enabled
  // plugins of the ones it added or updated. With
  // CLAUDE_CODE_SYNC_PLUGIN_INSTALL=true this is resolved in run() before the
  // first query, whose refreshPluginState() runs the full loader, so plugins
  // are guaranteed available on the first ask(). Without it only the plugin
  // MCP servers are re-diffed once the install finishes.
  let pluginInstallPromise: Promise<void> | null = null
  // --bare / SIMPLE: skip plugin install. Scripted calls don't add plugins
  // mid-session; the next interactive run reconciles.
  if (!isBareMode()) {
    if (isEnvTruthy(process.env.CLAUDE_CODE_SYNC_PLUGIN_INSTALL)) {
      pluginInstallPromise = installPluginsAndApplyMcpInBackground()
    } else {
      void installPluginsAndApplyMcpInBackground()
    }
  }

  // Idle timeout management
  const idleTimeout = createIdleTimeoutManager(() => !running)

  // Mutable commands and agents for hot reloading
  let currentCommands = commands
  let currentAgents = agents

  // Clear all plugin-related caches, reload commands/agents/hooks.
  // Called after CLAUDE_CODE_SYNC_PLUGIN_INSTALL completes (before first query);
  // the non-sync background install only calls applyPluginMcpDiff().
  // refreshActivePlugins calls clearAllCaches() which is required because
  // loadAllPlugins() may have run during main.tsx startup BEFORE managed
  // settings were fetched. Without clearing, getCommands() would rebuild
  // from a stale plugin list.
  async function refreshPluginState(): Promise<void> {
    // refreshActivePlugins handles the full cache sweep (clearAllCaches),
    // reloads all plugin component loaders, writes AppState.plugins +
    // AppState.agentDefinitions, registers hooks, and bumps mcp.pluginReconnectKey.
    const { agentDefinitions: freshAgentDefs } =
      await refreshActivePlugins(setAppState)

    // Headless-specific: currentCommands/currentAgents are local mutable refs
    // captured by the query loop (REPL uses AppState instead). getCommands is
    // fresh because refreshActivePlugins cleared its cache.
    currentCommands = await getCommands(cwd())

    // Preserve SDK-provided agents (--agents CLI flag or SDK initialize
    // control_request) — both inject via parseAgentsFromJson with
    // source='flagSettings'. loadMarkdownFilesForSubdir never assigns this
    // source, so it cleanly discriminates "injected, not disk-loadable".
    //
    // The previous filter used a negative set-diff (!freshAgentTypes.has(a))
    // which also matched plugin agents that were in the poisoned initial
    // currentAgents but correctly excluded from freshAgentDefs after managed
    // settings applied — leaking policy-blocked agents into the init message.
    // See gh-23085: isBridgeEnabled() at Commander-definition time poisoned
    // the settings cache before setEligibility(true) ran.
    const sdkAgents = currentAgents.filter(a => a.source === 'flagSettings')
    currentAgents = [...freshAgentDefs.allAgents, ...sdkAgents]
  }

  // Re-diff MCP configs after plugin state changes. Filters to
  // process-transport-supported types and carries SDK-mode servers through
  // so applyMcpServerChanges' diff doesn't close their transports.
  // Nested: needs closure access to sdkMcpConfigs, applyMcpServerChanges,
  // updateSdkMcp.
  async function applyPluginMcpDiff(): Promise<void> {
    const { servers: newConfigs } = await getAllMcpConfigs()
    const supportedConfigs: Record<string, McpServerConfigForProcessTransport> =
      {}
    for (const [name, config] of Object.entries(newConfigs)) {
      const type = config.type
      if (
        type === undefined ||
        type === 'stdio' ||
        type === 'sse' ||
        type === 'http' ||
        type === 'sdk'
      ) {
        // @ts-ignore - recovered code
        supportedConfigs[name] = config
      }
    }
    for (const [name, config] of Object.entries(sdkMcpConfigs)) {
      if (config.type === 'sdk' && !(name in supportedConfigs)) {
        supportedConfigs[name] = config
      }
    }
    const { response, sdkServersChanged } =
      await applyMcpServerChanges(supportedConfigs)
    if (sdkServersChanged) {
      void updateSdkMcp()
    }
    logForDebugging(
      `Headless MCP refresh: added=${response.added.length}, removed=${response.removed.length}`,
    )
  }

  // Subscribe to skill changes for hot reloading
  const unsubscribeSkillChanges = skillChangeDetector.subscribe(() => {
    clearCommandsCache()
    void getCommands(cwd()).then(newCommands => {
      currentCommands = newCommands
    })
  })

  // Proactive mode: schedule a tick to keep the model looping autonomously.
  // setTimeout(0) yields to the event loop so pending stdin messages
  // (interrupts, user messages) are processed before the tick fires.
  const scheduleProactiveTick =
    feature('PROACTIVE') || feature('KAIROS')
      ? () => {
          setTimeout(() => {
            if (
              !proactiveModule?.isProactiveActive() ||
              proactiveModule.isProactivePaused() ||
              inputClosed
            ) {
              return
            }
            const tickContent = `<${TICK_TAG}>${new Date().toLocaleTimeString()}</${TICK_TAG}>`
            enqueue({
              mode: 'prompt' as const,
              value: tickContent,
              uuid: randomUUID(),
              priority: 'later',
              isMeta: true,
            })
            void run()
          }, 0)
        }
      : undefined

  // ctrl+enter from claude web, like the TUI's send-now (src/screens/REPL.tsx): a typed
  // 'now' prompt moves a running foreground shell/agent to the background and joins the
  // turn at its next tool boundary, waits out a permission prompt, and cuts the turn only
  // when the model is writing or a tool cannot move. Tool ids come from the turn's messages.
  const sendNowRunningToolUseIds = new Set<string>()
  const sendNow = createSendNow({
    hasPrompt: () => getCommandsByMaxPriority('now').some(isSendNowPrompt),
    readEvidence: () => ({
      turnActive: running && abortController?.signal.aborted === false,
      heldByDialog: structuredIO.getPendingPermissionRequests().length > 0,
      compacting: false,
      runningToolUseIds: sendNowRunningToolUseIds,
      movableToolUseIds: isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS)
        ? []
        : [...sendNowRunningToolUseIds].filter(id =>
            hasBackgroundRequestHandler(id) ||
            Object.values(getAppState().tasks).some(task =>
              (isLocalShellTask(task) || isLocalAgentTask(task)) && task.status === 'running' &&
              !task.isBackgrounded && task.agentId === undefined && task.toolUseId === id)),
      sampling: sendNowRunningToolUseIds.size === 0,
    }),
    moveToBackground: toolUseIds => toolUseIds.filter(id =>
      backgroundTaskForToolUse(id, getAppState, setAppState) || requestBackgroundForToolUse(id)),
    interrupt: () => abortController?.abort('interrupt'),
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    },
  })
  // Interrupt urgent input and wake idle SDK sessions for channel messages.
  const unsubscribeCommandQueue = subscribeToCommandQueue(() => {
    // QueryEngine-owned command receipts can enqueue again while turn.complete is settling.
    // Keep draining them even after stdin closes; their hooks must finish before output closes.
    if (peek(cmd => cmd.agentId === undefined && cmd.commandRunReceipt !== undefined)) void run()
    // A stopped agent notifies once its abort settles, which can be after run() stopped waiting for it.
    if (!inputClosed && peek(cmd => isDrainableMainThreadCommand(cmd) && cmd.mode === 'task-notification')) void run()
    const urgent = getCommandsByMaxPriority('now')
    if (abortController && urgent.length > 0) {
      // Bash and slash commands run only after the turn, so they still cut it.
      if (urgent.every(isSendNowPrompt)) sendNow.request()
      else abortController.abort('interrupt')
    }
    if (
      (feature('KAIROS') || feature('KAIROS_CHANNELS')) &&
      !inputClosed &&
      peek(cmd => cmd.agentId === undefined && cmd.origin?.kind === 'channel')
    ) {
      void run()
    }
  })
  const unregisterCommandQueueCleanup = registerCleanup(async () => {
    sendNow.dispose()
    unsubscribeCommandQueue()
  })

  const run = async () => {
    if (running || shellCommandRunning || isShuttingDown()) {
      return
    }

    running = true
    runPhase = undefined
    // Stream task events and session_state_changed transitions immediately both
    // during ask() tool calls and while waiting on background tasks.
    let sdkFlushScheduled = false
    setSdkEventListener(() => {
      if (sdkFlushScheduled) return
      sdkFlushScheduled = true
      queueMicrotask(() => {
        sdkFlushScheduled = false
        for (const event of drainSdkOutput()) output.enqueue(event)
      })
    })
    notifySessionStateChanged('running')
    udsMessagingModule?.setPeerSessionIdle(false)
    idleTimeout.stop()

    headlessProfilerCheckpoint('run_entry')
    // TODO(custom-tool-refactor): Should move to the init message, like browser

    await updateSdkMcp()
    headlessProfilerCheckpoint('after_updateSdkMcp')

    // Resolve deferred plugin installation (CLAUDE_CODE_SYNC_PLUGIN_INSTALL).
    // The promise was started eagerly so installation overlaps with other init.
    // Awaiting here guarantees plugins are available before the first ask().
    // If CLAUDE_CODE_SYNC_PLUGIN_INSTALL_TIMEOUT_MS is set, races against that
    // deadline and proceeds without plugins on timeout (logging an error).
    if (pluginInstallPromise) {
      const timeoutMs = parseInt(
        process.env.CLAUDE_CODE_SYNC_PLUGIN_INSTALL_TIMEOUT_MS || '',
        10,
      )
      if (timeoutMs > 0) {
        const timeout = sleep(timeoutMs).then(() => 'timeout' as const)
        const result = await Promise.race([pluginInstallPromise, timeout])
        if (result === 'timeout') {
          logError(
            new Error(
              `CLAUDE_CODE_SYNC_PLUGIN_INSTALL: plugin installation timed out after ${timeoutMs}ms`,
            ),
          )
          logEvent('tengu_sync_plugin_install_timeout', {
            timeout_ms: timeoutMs,
          })
        }
      } else {
        await pluginInstallPromise
      }
      pluginInstallPromise = null

      // Refresh commands, agents, and hooks now that plugins are installed
      await refreshPluginState()

      // Set up hot-reload for plugin hooks now that the initial install is done.
      // In sync-install mode, setup.ts skips this to avoid racing with the install.
      const { setupPluginHookHotReload } = await import(
        '../utils/plugins/loadPluginHooks.js'
      )
      setupPluginHookHotReload()
    }

    // Only main-thread commands (agentId===undefined) — subagent
    // notifications are drained by the subagent's mid-turn gate in query.ts.
    // Defined outside the try block so it's accessible in the post-finally
    // queue re-checks at the bottom of run().
    // A passive notice waits for the next prompt's turn instead of starting one.
    const isMainThread = isDrainableMainThreadCommand

    try {
      let command: QueuedCommand | undefined
      let waitingForAgents = false

      // Extract command processing into a named function for the do-while pattern.
      // Drains the queue, batching consecutive prompt-mode commands into one
      // ask() call so messages that queued up during a long turn coalesce
      // into a single follow-up turn instead of N separate turns.
      const drainCommandQueue = async () => {
        // Like official, shutdown (SIGTERM/SIGINT) never starts another model turn,
        // e.g. for the notification of a worker the shutdown itself stopped.
        while (!isShuttingDown() && (command = dequeue(isMainThread))) {
          // Keep stdin controls responsive while queued turns wait for model validation.
          await pendingModelSwitches
          streamState.refresh()
          if (
            command.mode !== 'prompt' &&
            command.mode !== 'orphaned-permission' &&
            command.mode !== 'task-notification'
          ) {
            throw new Error(
              'only prompt commands are supported in streaming mode',
            )
          }

          // Non-prompt commands (task-notification, orphaned-permission) carry
          // side effects or orphanedPermission state, so they process singly.
          // Prompt commands greedily collect followers with matching workload.
          const batch: QueuedCommand[] = [command]
          if (command.mode === 'prompt') {
            while (canBatchWith(command, peek(isMainThread))) {
              batch.push(dequeue(isMainThread)!)
            }
            if (batch.length > 1) {
              command = {
                ...command,
                value: joinPromptValues(batch.map(c => c.value)),
                uuid: batch.findLast(c => c.uuid)?.uuid ?? command.uuid,
              }
            }
          }
          const batchUuids = batch.map(c => c.uuid).filter(u => u !== undefined)

          // QueryEngine will emit a replay for command.uuid (the last uuid in
          // the batch) via its messagesToAck path. Emit replays here for the
          // rest so consumers that track per-uuid delivery (clank's
          // asyncMessages footer, CCR) see an ack for every message they sent,
          // not just the one that survived the merge.
          if (options.replayUserMessages && batch.length > 1) {
            for (const c of batch) {
              if (c.uuid && c.uuid !== command.uuid) {
                output.enqueue({
                  type: 'user',
                  message: { role: 'user', content: c.value },
                  session_id: getSessionId(),
                  parent_tool_use_id: null,
                  uuid: c.uuid,
                  isReplay: true,
                } satisfies SDKUserMessageReplay)
              }
            }
          }

          // QueryEngine acks only user-authored prompts; echo a peer session's message so replay
          // consumers (claude web) show it, as the REPL does.
          if (options.replayUserMessages && command.isMeta && command.origin?.kind === 'peer') {
            for (const c of batch) {
              output.enqueue({
                type: 'user',
                message: { role: 'user', content: c.value },
                session_id: getSessionId(),
                parent_tool_use_id: null,
                uuid: c.uuid ?? randomUUID(),
                isReplay: true,
                isSynthetic: true,
              } satisfies SDKUserMessageReplay)
            }
          }

          // Combine all MCP clients. appState.mcp is populated incrementally
          // per-server by main.tsx (mirrors useManageMCPConnections). Reading
          // fresh per-command means late-connecting servers are visible on the
          // next turn. registerElicitationHandlers is idempotent (tracking set).
          const appState = getAppState()
          const allMcpClients = [
            ...appState.mcp.clients,
            ...sdkClients,
            ...dynamicMcpState.clients,
          ]
          registerElicitationHandlers(allMcpClients)
          // Channel handlers for servers allowlisted via --channels at
          // construction time (or enableChannel() mid-session). Runs every
          // turn like registerElicitationHandlers — idempotent per-client
          // (setNotificationHandler replaces, not stacks) and no-ops for
          // non-allowlisted servers (one feature-flag check).
          for (const client of allMcpClients) {
            reregisterChannelHandlerAfterReconnect(client)
          }

          const allTools = buildAllTools(appState)

          for (const uuid of batchUuids) {
            notifyCommandLifecycle(uuid, 'started')
          }

          // Task notifications arrive when background agents complete.
          // Emit an SDK system event for SDK consumers, then fall through
          // to ask() so the model sees the agent result and can act on it.
          // This matches TUI behavior where useQueueProcessor always feeds
          // notifications to the model regardless of coordinator mode.
          if (command.mode === 'task-notification') {
            // Only emit a task_notification SDK event when a <status> tag is
            // present — that means this is a terminal notification (completed/
            // failed/stopped). Stream events from enqueueStreamEvent carry no
            // <status> (they're progress pings); emitting them here would
            // default to 'completed' and falsely close the task for SDK
            // consumers. Terminal bookends are now emitted directly via
            // emitTaskTerminatedSdk, so skipping statusless events is safe.
            const event = command.sdkTaskNotificationSent
              ? undefined
              : taskNotificationSdkEvent(command.value)
            if (event) {
              output.enqueue({
                ...event,
                run_id: getTaskRunId(event.task_id),
                session_id: getSessionId(),
                uuid: randomUUID(),
              })
            }
            // No continue -- fall through to ask() so the model processes the result
          }

          const input = command.value
          // The REPL's "Running scheduled task" line, kept in the transcript with this turn.
          if (command.workload === WORKLOAD_CRON) {
            mutableMessages.push(createScheduledTaskFireMessage(`Running scheduled task (${formatCronFireTime(new Date())})`))
          }

          if (structuredIO instanceof RemoteIO && command.mode === 'prompt') {
            logEvent('tengu_bridge_message_received', {
              is_repl: false,
            })
          }

          // Abort any in-flight suggestion generation and track acceptance
          suggestionState.abortController?.abort()
          suggestionState.abortController = null
          if (suggestionState.lastEmitted) {
            if (command.mode === 'prompt') {
              // SDK user messages enqueue ContentBlockParam[], not a plain string
              const inputText =
                typeof input === 'string'
                  ? input
                  : (
                      input.find(b => b.type === 'text') as
                        | { type: 'text'; text: string }
                        | undefined
                    )?.text
              if (typeof inputText === 'string') {
                logSuggestionOutcome(
                  suggestionState.lastEmitted.text,
                  inputText,
                  suggestionState.lastEmitted.emittedAt,
                  suggestionState.lastEmitted.promptId,
                  suggestionState.lastEmitted.generationRequestId,
                )
              }
              suggestionState.lastEmitted = null
            }
          }

          abortController = createAbortController()
          const turnStartTime = feature('FILE_PERSISTENCE')
            ? Date.now()
            : undefined

          headlessProfilerCheckpoint('before_ask')
          startQueryProfile()
          // Per-iteration ALS context so bg agents spawned inside ask()
          // inherit workload across their detached awaits. In-process cron
          // stamps cmd.workload; the SDK --workload flag is options.workload.
          // const-capture: TS loses `while ((command = dequeue()))` narrowing
          // inside the closure.
          const cmd = command
          let promptAdmitted = false
          // A headless /model sets the override; it outranks the spawn model.
          const modelOverride = getMainLoopModelOverride()
          if (typeof modelOverride === 'string') {
            activeUserSpecifiedModel = modelOverride
          }
          const deferredToolUseForTurn = pendingDeferredToolUse
          pendingDeferredToolUse = undefined
          try {
            await runWithWorkload(cmd.workload ?? options.workload, async () => {
              for await (const message of ask({
              modsSession: options.modsSession,
              commands: uniqBy(
                [...currentCommands, ...appState.mcp.commands],
                'name',
              ),
              prompt: input,
              promptUuid: cmd.uuid,
              isMeta: cmd.isMeta,
              origin: cmd.origin,
              promptSubmitMetadata: cmd.promptSubmitMetadata ?? (
                cmd.origin ? undefined : {
                  origin: { kind: cmd.mode === 'task-notification' ? 'task-notification' :
                    structuredIO instanceof RemoteIO ? 'bridge' : 'sdk' },
                  wait: false,
                }
              ),
              promptSubmitCallerChain: cmd.promptSubmitCallerChain,
              onPromptAdmission: result => {
                if (result.admission) {
                  promptAdmitted = true
                  cmd.promptSubmitReceipt?.admit(result.admission)
                }
                cmd.commandRunReceipt?.admit(result)
              },
              skipSlashCommands: cmd.skipSlashCommands,
              skipAttachments: cmd.skipAttachments,
              cwd: cwd(),
              tools: allTools,
              refreshTools: () => buildAllTools(getAppState()),
              verbose: options.verbose,
              mcpClients: allMcpClients,
              thinkingConfig: options.thinkingConfig,
              maxTurns: options.maxTurns,
              maxBudgetUsd: options.maxBudgetUsd,
              taskBudget: options.taskBudget,
              canUseTool,
              userSpecifiedModel: activeUserSpecifiedModel,
              fallbackModel: options.fallbackModel,
              jsonSchema: getInitJsonSchema() ?? options.jsonSchema,
              mutableMessages,
              getReadFileCache: () =>
                pendingSeeds.size === 0
                  ? readFileState
                  : mergeFileStateCaches(readFileState, pendingSeeds),
              setReadFileCache: cache => {
                readFileState = cache
                for (const [path, seed] of pendingSeeds.entries()) {
                  const existing = readFileState.get(path)
                  if (!existing || seed.timestamp > existing.timestamp) {
                    readFileState.set(path, seed)
                  }
                }
                pendingSeeds.clear()
              },
              customSystemPrompt: options.systemPrompt,
              appendSystemPrompt: options.appendSystemPrompt,
              getAppState,
              setAppState,
              abortController,
              replayUserMessages: options.replayUserMessages,
              includePartialMessages: options.includePartialMessages,
              handleElicitation: (serverName, params, elicitSignal) =>
                structuredIO.handleElicitation(
                  serverName,
                  params.message,
                  undefined,
                  elicitSignal,
                  params.mode,
                  params.url,
                  'elicitationId' in params ? params.elicitationId : undefined,
                ),
              agents: options.modsSession?.runtime?.agents.projection({ activeAgents: currentAgents, allAgents: currentAgents }).activeAgents ?? currentAgents,
              allowedAgentTypes: resolveMainThreadAgentTools(allTools)?.allowedAgentTypes,
              orphanedPermission: cmd.orphanedPermission,
              deferredToolUse: deferredToolUseForTurn,
              setSDKStatus: (status, compact) => {
                output.enqueue({
                  type: 'system',
                  subtype: 'status',
                  status,
                  ...compact,
                  session_id: getSessionId(),
                  uuid: randomUUID(),
                })
              },
            })) {
              // Forward messages to bridge incrementally (mid-turn) so
              // claude.ai sees progress and the connection stays alive
              // while blocked on permission requests.
              forwardMessagesToBridge()

              if (message.type === 'assistant' || message.type === 'user') {
                const content = (message.message as { content?: unknown }).content
                const blocks = message.parent_tool_use_id === null && Array.isArray(content) ? content as ContentBlockParam[] : []
                for (const block of blocks) {
                  if (block.type === 'tool_use') sendNowRunningToolUseIds.add(block.id)
                  else if (block.type === 'tool_result') sendNowRunningToolUseIds.delete(block.tool_use_id)
                }
              }

              if (message.type === 'result') {
                // Flush pending SDK events so they appear before result on the stream.
                for (const event of drainSdkOutput()) {
                  output.enqueue(event)
                }

                // Like official, a turn's result is not held back for background agents.
                output.enqueue(message)
              } else {
                // Flush SDK events (task_started, task_progress) so background
                // agent progress is streamed in real-time, not batched until result.
                for (const event of drainSdkOutput()) {
                  output.enqueue(event)
                }
                output.enqueue(message)
              }
              }
            }) // end runWithWorkload
          } catch (error) {
            for (const queued of batch) queued.commandRunReceipt?.cancel(error)
            for (const queued of batch.slice(1)) queued.promptSubmitReceipt?.admit({drop:FAILED_PROMPT_BATCH_DROP})
            throw error
          } finally {
            sendNowRunningToolUseIds.clear()
            if (!promptAdmitted) cmd.promptSubmitReceipt?.admit({drop:UNSUBMITTED_PROMPT_DROP})
          }

          for (const uuid of batchUuids) {
            notifyCommandLifecycle(uuid, 'completed')
          }

          // Forward messages to bridge after each turn
          forwardMessagesToBridge()
          bridgeHandle?.sendResult()

          if (feature('FILE_PERSISTENCE') && turnStartTime !== undefined) {
            void executeFilePersistence(
              turnStartTime,
              abortController.signal,
              result => {
                output.enqueue({
                  type: 'system' as const,
                  subtype: 'files_persisted' as const,
                  // @ts-ignore - recovered code
                  files: result.files,
                  failed: result.failed,
                  processed_at: new Date().toISOString(),
                  uuid: randomUUID(),
                  session_id: getSessionId(),
                })
              },
            )
          }

          // Generate and emit prompt suggestion for SDK consumers
          if (
            options.promptSuggestions &&
            !promptSuggestionsPaused &&
            getInitialSettings().promptSuggestionEnabled !== false &&
            !isEnvDefinedFalsy(process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION)
          ) {
            // TS narrows suggestionState to never in the while loop body;
            // cast via unknown to reset narrowing.
            const state = suggestionState as unknown as typeof suggestionState
            state.abortController?.abort()
            const localAbort = new AbortController()
            suggestionState.abortController = localAbort

            const cacheSafeParams = getLastCacheSafeParams()
            if (!cacheSafeParams) {
              logSuggestionSuppressed(
                'sdk_no_params',
                undefined,
                undefined,
                'sdk',
              )
            } else {
              // Use a ref object so the IIFE's finally can compare against its own
              // promise without a self-reference (which upsets TypeScript's flow analysis).
              const ref: { promise: Promise<void> | null } = { promise: null }
              ref.promise = (async () => {
                try {
                  const result = await tryGenerateSuggestion(
                    localAbort,
                    mutableMessages,
                    getAppState,
                    cacheSafeParams,
                    'sdk',
                  )
                  if (!result || localAbort.signal.aborted) return
                  const suggestionMsg = {
                    type: 'prompt_suggestion' as const,
                    suggestion: result.suggestion,
                    uuid: randomUUID(),
                    session_id: getSessionId(),
                  }
                  const lastEmittedEntry = {
                    text: result.suggestion,
                    emittedAt: Date.now(),
                    promptId: result.promptId,
                    generationRequestId: result.generationRequestId,
                  }
                  suggestionState.lastEmitted = lastEmittedEntry
                  output.enqueue(suggestionMsg)
                } catch (error) {
                  if (
                    error instanceof Error &&
                    (error.name === 'AbortError' ||
                      error.name === 'APIUserAbortError')
                  ) {
                    logSuggestionSuppressed(
                      'aborted',
                      undefined,
                      undefined,
                      'sdk',
                    )
                    return
                  }
                  logError(toError(error))
                } finally {
                  if (suggestionState.inflightPromise === ref.promise) {
                    suggestionState.inflightPromise = null
                  }
                }
              })()
              suggestionState.inflightPromise = ref.promise
            }
          }

          // Log headless profiler metrics for this turn and start next turn
          logHeadlessProfilerTurn()
          logQueryProfileReport()
          headlessProfilerStartTurn()
        }
      }

      // Use a do-while loop to drain commands and then wait for any
      // background agents that are still running. When agents complete,
      // their notifications are enqueued and the loop re-drains.
      do {
        // Drain SDK events (task_started, task_progress) before command queue
        // so progress events precede task_notification on the stream.
        if (peek(isMainThread) !== undefined && getSessionState() === 'idle') {
          notifySessionStateChanged('running')
        }
        for (const event of drainSdkOutput()) {
          output.enqueue(event)
        }

        runPhase = 'draining_commands'
        await drainCommandQueue()

        // Check for running background tasks before exiting.
        // Exclude in_process_teammate — teammates are long-lived by design
        // (status: 'running' for their whole lifetime, cleaned up by the
        // shutdown protocol, not by transitioning to 'completed'). Waiting
        // on them here loops forever (gh-30008). Same exclusion already
        // exists at useBackgroundTaskNavigation.ts:55 for the same reason;
        // L1839 above is already narrower (type === 'local_agent') so it
        // doesn't hit this.
        waitingForAgents = false
        {
          const state = getAppState()
          const runningBg = getRunningTasks(state).filter(
            t => isBackgroundTask(t) && t.type !== 'in_process_teammate',
          )
          const hasMainThreadQueued = peek(isMainThread) !== undefined
          if (hasMainThreadQueued || !inputClosed) bgWaitIdleSince = undefined
          if (!isShuttingDown() && (runningBg.length > 0 || hasMainThreadQueued)) {
            waitingForAgents = true
            if (!hasMainThreadQueued) {
              runPhase = 'waiting_for_agents'
              if (
                isEnvDefinedFalsy(process.env.CLAUDE_CODE_BG_TASKS_REPORT_RUNNING) &&
                getSessionState() !== 'idle'
              ) {
                notifySessionStateChanged('idle')
                for (const event of drainSdkOutput()) {
                  output.enqueue(event)
                }
              }
              // Like official 2.1.319: once input is closed, wait at most the
              // ceiling for background tasks (e.g. a shell whose daemon keeps
              // its output pipe open), then stop them. Their notifications
              // start one more turn, then the session ends.
              const now = Date.now()
              if (inputClosed) bgWaitIdleSince ??= now
              const ceilingMs = getPrintBgWaitCeilingMs()
              if (bgWaitIdleSince !== undefined && ceilingMs > 0 && now - bgWaitIdleSince >= ceilingMs) {
                process.stderr.write(
                  `Background tasks still running ${formatDuration(ceilingMs, { hideTrailingZeros: true })} after the last turn (${runningBg.length}); stopping them. Set CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 to wait indefinitely.\n`,
                )
                bgWaitIdleSince = undefined
                for (const task of runningBg) {
                  if (isLocalShellTask(task)) {
                    // The notification reaches the queue asynchronously; wait
                    // for it so the next pass runs the turn instead of ending.
                    await stopShellTaskAtDeadline(task, setAppState)
                  } else {
                    await stopTask(task.id, { getAppState, setAppState }).catch(error => {
                      if (!(error instanceof StopTaskError)) logError(toError(error))
                    })
                    if (task.type === 'local_workflow') {
                      // The workflow's runner enqueues its 'stopped'
                      // notification only after it unwinds.
                      const notifiedBy = Date.now() + 5_000
                      while (
                        Date.now() < notifiedBy &&
                        getAppState().tasks[task.id]?.notified !== true
                      ) {
                        await sleep(50)
                      }
                    }
                  }
                }
                continue
              }
              // No commands ready yet, wait for tasks to complete
              await sleep(100)
            }
            // Loop back to drain any newly queued commands
          }
        }
      } while (waitingForAgents)
    } catch (error) {
      // Emit error result message before shutting down
      // Write directly to structuredIO to ensure immediate delivery
      try {
        await structuredIO.write({
          type: 'result',
          subtype: 'error_during_execution',
          duration_ms: 0,
          duration_api_ms: 0,
          is_error: true,
          num_turns: 0,
          stop_reason: null,
          session_id: getSessionId(),
          total_cost_usd: 0,
          usage: EMPTY_USAGE,
          modelUsage: {},
          permission_denials: [],
          uuid: randomUUID(),
          errors: [
            errorMessage(error),
            ...getInMemoryErrors().map(_ => _.error),
          ],
        })
      } catch {
        // If we can't emit the error result, continue with shutdown anyway
      }
      suggestionState.abortController?.abort()
      gracefulShutdownSync(1)
      return
    } finally {
      runPhase = 'finally_flush'
      // Flush pending internal events before going idle
      await structuredIO.flushInternalEvents()
      runPhase = 'finally_post_flush'
      if (!isShuttingDown()) {
        notifySessionStateChanged('idle')
        udsMessagingModule?.setPeerSessionIdle(true)
        // Drain so the idle session_state_changed SDK event (plus any
        // terminal task_notification bookends emitted during bg-agent
        // teardown) reach the output stream before we block on the next
        // command. The do-while drain above only runs while
        // waitingForAgents; once we're here the next drain would be the
        // top of the next run(), which won't come if input is idle.
        for (const event of drainSdkOutput()) {
          output.enqueue(event)
        }
      }
      setSdkEventListener(undefined)
      running = false
      // Start idle timer when we finish processing and are waiting for input
      idleTimeout.start()
    }

    // Proactive tick: if proactive is active and queue is empty, inject a tick
    if (
      (feature('PROACTIVE') || feature('KAIROS')) &&
      proactiveModule?.isProactiveActive() &&
      !proactiveModule.isProactivePaused()
    ) {
      if (peek(isMainThread) === undefined && !inputClosed) {
        scheduleProactiveTick!()
        return
      }
    }

    // Re-check the queue after releasing the mutex. A message may have
    // arrived (and called run()) between the last dequeue() returning
    // undefined and `running = false` above. In that case the caller
    // saw `running === true` and returned immediately, leaving the
    // message stranded in the queue with no one to process it.
    if (peek(isMainThread) !== undefined) {
      void run()
      return
    }

    // Check for unread teammate messages and process them
    // This mirrors what useInboxPoller does in interactive REPL mode
    // Poll until no more messages (teammates may still be working)
    {
      const currentAppState = getAppState()
      const teamContext = currentAppState.teamContext

      if (teamContext && isTeamLead(teamContext)) {
        const agentName = 'team-lead'

        // Poll for messages while teammates are active
        // This is needed because teammates may send messages while we're waiting
        // Keep polling until the team is shut down
        const POLL_INTERVAL_MS = 500

        teamPollActive = true
        while (true) {
          // Check if teammates are still active
          const refreshedState = getAppState()
          // The leader lists itself in teammates (sessionTeam.ts), so count
          // only the others; otherwise this loop never ends.
          const hasActiveTeammates =
            hasActiveInProcessTeammates(refreshedState) ||
            hasOtherTeammates(refreshedState.teamContext)

          if (!hasActiveTeammates) {
            logForDebugging(
              '[print.ts] No more active teammates, stopping poll',
            )
            break
          }

          const unread = await readUnreadMessages(
            agentName,
            refreshedState.teamContext?.teamName,
          )

          // The model was asked to shut its team down and the team has gone
          // quiet: stop the rest so input end never hangs (-p in CI).
          if (
            shutdownPromptInjected &&
            unread.length === 0 &&
            !hasWorkingInProcessTeammates(refreshedState)
          ) {
            teamQuietSince ??= Date.now()
            if (Date.now() - teamQuietSince >= getTeamShutdownGraceMs()) {
              process.stderr.write(
                'Team members did not shut down after the shutdown request; stopping them.\n',
              )
              for (const [taskId, task] of Object.entries(refreshedState.tasks)) {
                if (task.type === 'in_process_teammate' && task.status === 'running') {
                  killInProcessTeammate(taskId, setAppState)
                }
              }
              const team = getAppState().teamContext
              for (const [teammateId, teammate] of Object.entries(team?.teammates ?? {})) {
                if (teammateId === team!.leadAgentId) continue
                await handleTeammateShutdownApproved({
                  teamName: team!.teamName,
                  teammateId,
                  teammateName: teammate.name,
                  setAppState,
                })
              }
              break
            }
          } else {
            teamQuietSince = undefined
          }

          if (unread.length > 0) {
            logForDebugging(
              `[print.ts] Team-lead found ${unread.length} unread messages`,
            )

            // Mark as read immediately to avoid duplicate processing
            await markMessagesAsRead(
              agentName,
              refreshedState.teamContext?.teamName,
              unread,
            )

            // Process shutdown_approved messages - remove teammates from team file
            // This mirrors what useInboxPoller does in interactive mode (lines 546-606)
            const teamName = refreshedState.teamContext?.teamName
            for (const m of unread) {
              const shutdownApproval = isShutdownApproved(m.text)
              if (shutdownApproval && teamName) {
                const teammateToRemove = shutdownApproval.from
                logForDebugging(
                  `[print.ts] Processing shutdown_approved from ${teammateToRemove}`,
                )

                // Find the teammate ID by name
                const teammateId = findApprovedTeammateId(
                  refreshedState.teamContext?.teammates,
                  teammateToRemove,
                  m.timestamp,
                )

                if (teammateId) {
                  await handleTeammateShutdownApproved({
                    teamName,
                    teammateId,
                    teammateName: teammateToRemove,
                    setAppState,
                  })
                  logForDebugging(
                    `[print.ts] Removed ${teammateToRemove} from team`,
                  )
                }
              }
            }

            // Format messages same as useInboxPoller
            const formatted = capIdleResultsInDrain(unread)
              .map(
                (m: { from: string; text: string; color?: string }) =>
                  `<${TEAMMATE_MESSAGE_TAG} teammate_id="${m.from}"${m.color ? ` color="${m.color}"` : ''}>\n${m.text}\n</${TEAMMATE_MESSAGE_TAG}>`,
              )
              .join('\n\n')

            // Enqueue and process
            const prompt = formatPeerPrompt(formatted)
            const uuid = randomUUID()
            enqueue({ mode: 'prompt', value: prompt, uuid })
            // QueryEngine acks only user-authored prompts, so echo this one
            // here or replay consumers never see what teammates sent.
            if (options.replayUserMessages) {
              output.enqueue({
                type: 'user',
                message: { role: 'user', content: prompt },
                session_id: getSessionId(),
                parent_tool_use_id: null,
                uuid,
                isReplay: true,
              } satisfies SDKUserMessageReplay)
            }
            teamPollActive = false
            void run()
            return // run() will come back here after processing
          }

          // No messages - check if we need to prompt for shutdown
          // If input is closed and teammates are active, inject shutdown prompt once.
          // Wait while any teammate still works: their reports arrive here as a
          // normal lead turn, and a lead told to shut down mid-task cannot see
          // them until its turn ends, so it polls blind.
          if (
            inputClosed &&
            !shutdownPromptInjected &&
            !hasWorkingInProcessTeammates(refreshedState)
          ) {
            shutdownPromptInjected = true
            logForDebugging(
              '[print.ts] Input closed with active teammates, injecting shutdown prompt',
            )
            enqueue({
              mode: 'prompt',
              value: SHUTDOWN_TEAM_PROMPT,
              uuid: randomUUID(),
            })
            teamPollActive = false
            void run()
            return // run() will come back here after processing
          }

          // Wait and check again
          await sleep(POLL_INTERVAL_MS)
        }
        teamPollActive = false
      }
    }

    if (inputClosed) {
      // Check for active swarm that needs shutdown
      const hasActiveSwarm = await (async () => {
        // Wait for any working in-process team members to finish
        const currentAppState = getAppState()
        if (hasWorkingInProcessTeammates(currentAppState)) {
          await waitForTeammatesToBecomeIdle(setAppState, currentAppState)
        }

        // Re-fetch state after potential wait
        const refreshedAppState = getAppState()
        const refreshedTeamContext = refreshedAppState.teamContext
        const hasTeamMembersNotCleanedUp = hasOtherTeammates(
          refreshedTeamContext,
        )

        return (
          hasTeamMembersNotCleanedUp ||
          hasActiveInProcessTeammates(refreshedAppState)
        )
      })()

      if (hasActiveSwarm) {
        // Team members are idle or pane-based - inject prompt to shut down team
        enqueue({
          mode: 'prompt',
          value: SHUTDOWN_TEAM_PROMPT,
          uuid: randomUUID(),
        })
        void run()
      } else {
        // Wait for any in-flight push suggestion before closing the output stream.
        if (suggestionState.inflightPromise) {
          await Promise.race([suggestionState.inflightPromise, sleep(5000)])
        }
        suggestionState.abortController?.abort()
        suggestionState.abortController = null
        // A turn.complete hook may still be waiting on a command it queued; let it settle first.
        await options.modsSession?.runtime?.settleTurns()
        if (running || peek(isMainThread) !== undefined) return
        await finalizePendingAsyncHooks()
        unsubscribeSkillChanges()
        unsubscribeAuthStatus?.()
        sendNow.dispose()
        unsubscribeCommandQueue()
        unregisterCommandQueueCleanup()
        statusListeners.delete(rateLimitListener)
        await finishOutput()
      }
    }
  }

  // Bind before any delivery enters receive, including the first idle peer wake.
  const inboundController = new AbortController()
  const modLoadedNestedMemoryPaths = new Set<string>()
  const modDiscoveredSkillNames = new Set<string>()
  const getModToolContext = (): ToolUseContext => ({
    messages: mutableMessages,
    mods: options.modsSession?.runtime,
    options: {
      commands: currentCommands,
      debug: false,
      tools: buildAllTools(getAppState()),
      verbose: options.verbose ?? false,
      mainLoopModel: activeUserSpecifiedModel
        ? parseUserSpecifiedModel(activeUserSpecifiedModel)
        : getMainLoopModel(),
      thinkingConfig: options.thinkingConfig ?? { type: 'disabled' },
      mcpClients: [
        ...getAppState().mcp.clients,
        ...sdkClients,
        ...dynamicMcpState.clients,
      ],
      mcpResources: {},
      isNonInteractiveSession: true,
      agentDefinitions: options.modsSession?.runtime?.agents.projection({ activeAgents: currentAgents, allAgents: currentAgents }) ?? { activeAgents: currentAgents, allAgents: currentAgents },
      customSystemPrompt: options.systemPrompt,
      appendSystemPrompt: options.appendSystemPrompt,
      maxBudgetUsd: options.maxBudgetUsd,
    },
    getAppState,
    setAppState,
    abortController: inboundController,
    readFileState,
    nestedMemoryAttachmentTriggers: new Set<string>(),
    loadedNestedMemoryPaths: modLoadedNestedMemoryPaths,
    dynamicSkillDirTriggers: new Set<string>(),
    discoveredSkillNames: modDiscoveredSkillNames,
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: updater => {
      setAppState(state => ({ ...state, fileHistory: updater(state.fileHistory) }))
    },
    updateAttributionState: updater => {
      setAppState(state => ({ ...state, attribution: updater(state.attribution) }))
    },
  })
  const modMcpConnections = createModMcpConnections({getState:getAppState,setState:setAppState})
  // Like 2.1.316, only clients on the spawning host's pipes are asked; a remote transport is not.
  const remoteUiHost = options.outputFormat === 'stream-json' && !(structuredIO instanceof RemoteIO)
    ? createModRemoteUiHost({
        clients: (answer, surface) => options.modsSession?.runtime?.remoteClients.answering(answer, surface) ?? [],
        ask: request => structuredIO.sendUiHostRequest(
          request as SDKControlRequest['request'],
          SDKControlUIResponseSchemas[request.subtype](),
          MOD_REMOTE_ASK_TIMEOUT_MS,
        ),
      })
    : undefined
  const inboundBinding = options.modsSession?.bind({
    cwd: cwd(), surface: null, isInteractive: false, sessionId: getSessionId(),
  }, setAppState, {
    messages: () => projectModSessionMessages(mutableMessages),
    rawMessages: () => mutableMessages,
    agentMessages: readModBoundAgentMessages,
    captureUsage: () => captureModSessionUsage(getModToolContext()),
    model: () => activeUserSpecifiedModel ? parseUserSpecifiedModel(activeUserSpecifiedModel) : getMainLoopModel(),
    turns: () => countModSessionTurns(mutableMessages),
    ...getModHttpServices(),
    ...(remoteUiHost ? {
      prompt: () => remoteUiHost.prompt,
      uiSelection: () => remoteUiHost.selection(),
      uiCopy: async ({ text, surface }, plugin) => {
        const result = surface === 'terminal'
          ? { isCopied: false as const, reason: 'no-clipboard' as const }
          : await remoteUiHost.copy(text, surface, plugin)
        const outcome = result.isCopied
          ? 'copied'
          : 'reason' in result && result.reason === 'unanswered'
            ? 'asked but unanswered'
            : 'no client there took it; nothing copied'
        logForDebugging(`[Mods:${plugin}] ui.copy: ${text.length} chars to ${surface}: ${outcome}`)
        return result
      },
    } : {}),
    configRows: () => {
      const configContext = {
        getAppState,
        setAppState,
        options: {
          mcpClients: [
            ...getAppState().mcp.clients,
            ...sdkClients,
            ...dynamicMcpState.clients,
          ],
        },
      }
      return getPrintConfigRows(configContext, getConfigRows(configContext))
    },
    cwd,
    root: getOriginalCwd,
    commands: () => currentCommands,
    tasks: () => getAppState().tasks,
    agentNames: () => getAppState().agentNameRegistry,
    uiLog: (plugin, text, to) => {
      if (text.length > 10000) {
        const end = text.charCodeAt(9999)
        text = Buffer.from(text.slice(0, end >= 0xd800 && end <= 0xdbff ? 9999 : 10000), 'utf16le').toString('utf16le') + '…'
      }
      logForDebugging(`[${plugin}] $.ui.log${to === 'debug' ? ' (to debug)' : ''}: ${text}`)
      if (to === 'transcript' && options.outputFormat === 'stream-json') output.enqueue({
        type: 'system', subtype: 'ui_log', plugin, text,
        uuid: randomUUID(), session_id: getSessionId(),
      })
    },
    // A Mod hook that failed: the TUI draws it as a warning row; a stream-json client (the web page)
    // gets it as a transcript line, and the log keeps it on stderr.
    ...(options.outputFormat === 'stream-json' && {
      uiDiagnostic: (plugin: string, text: string) => {
        process.stderr.write(`[Mods] ${plugin}: ${text}\n`)
        output.enqueue({ type: 'system', subtype: 'ui_log', plugin, text, uuid: randomUUID(), session_id: getSessionId() })
      },
    }),
    // Official 2.1.318 hands toasts and the status entry to the SDK client as system messages.
    uiToast: (plugin, text, timeoutMs) => {
      if (options.outputFormat !== 'stream-json') return logForDebugging(`[${plugin}] $.ui.toast: ${text}`)
      output.enqueue({ type: 'system', subtype: 'ui_toast', plugin, text, timeout_ms: timeoutMs, uuid: randomUUID(), session_id: getSessionId() })
    },
    uiStatus: (plugin, text) => {
      if (options.outputFormat !== 'stream-json') return logForDebugging(`[${plugin}] $.ui.status: ${text ?? '(cleared)'}`)
      output.enqueue({ type: 'system', subtype: 'ui_status', plugin, text: text ?? null, uuid: randomUUID(), session_id: getSessionId() })
    },
    uiNotify: async (notification, frame) => {
      await executeNotificationHooks(notification)
      if (!remoteUiHost || !frame) return 'no_surface'
      output.enqueue({...frame, uuid:randomUUID(), session_id:getSessionId()})
      return 'client'
    },
    uiCancelNotify: frame => {
      if (!remoteUiHost) return false
      output.enqueue({type:'system',subtype:'ui_notify_cancel',...frame,uuid:randomUUID(),session_id:getSessionId()})
      return true
    },
    tools: () => getModToolContext().options.tools,
    toolCatalog: () => createToolCatalogForContext(getModToolContext()),
    toolHost: () => createModToolHost(getModToolContext(), canUseTool),
    mcpConnect: modMcpConnections.connect,
    mcpRelease: modMcpConnections.release,
    mcpCall: (server, tool, args, signal) =>
      callMCPToolForMod(
        findMCPConnectionForMod([
          ...getAppState().mcp.clients,
          ...sdkClients,
          ...dynamicMcpState.clients,
        ], server),
        tool,
        args,
        signal,
      ),
    commandRun: createModCommandQueue({wake:()=>run()}),
    // QueryEngine replaces commandRun/submitPrompt per turn; it calls this for input it queues once idle.
    wake: () => run(),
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
      logForDebugging(`[ModsPrompt] enqueue uuid=${uuid} surface=headless asUser=${origin.asUser === true} priority=later callerChain=${JSON.stringify(queued.promptSubmitCallerChain)}`)
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      else void run()
    }),
    presentation: () => ({ columns: 80, isFullscreen: false }),
  })
  void inboundBinding?.catch(logError)
  registerCleanup(async () => { inboundController.abort() })

  // --channels must receive the first event while idle, before any user turn.
  for (const client of getAppState().mcp.clients) {
    reregisterChannelHandlerAfterReconnect(client)
  }

  // Set up UDS inbox callback so the query loop is kicked off
  // when a message arrives via the UDS socket in headless mode.
  let unregisterPeerWakeCleanup: (() => void) | undefined
  const clearPeerWake = () => {
    udsMessagingModule?.setOnEnqueue(null)
    unregisterPeerWakeCleanup?.()
  }
  if (udsMessagingModule) {
    udsMessagingModule.setOnEnqueue(() => {
      if (!inputClosed) {
        void run()
      }
    })
    unregisterPeerWakeCleanup = registerCleanup(async () => {
      clearPeerWake()
    })
  }

  // Cron scheduler: runs scheduled_tasks.json tasks in SDK/-p mode.
  // Mirrors REPL's useScheduledTasks hook. Fired prompts enqueue + kick
  // off run() directly — unlike REPL, there's no queue subscriber here
  // that drains on enqueue while idle. The run() mutex makes this safe
  // during an active turn: the call no-ops and the post-run recheck at
  // the end of run() picks up the queued command.
  let cronScheduler: import('../utils/cronScheduler.js').CronScheduler | null =
    null
  if (
    feature('AGENT_TRIGGERS') &&
    cronSchedulerModule &&
    cronGate?.isKairosCronEnabled()
  ) {
    cronScheduler = cronSchedulerModule.createCronScheduler({
      onFire: prompt => {
        if (inputClosed) return
        // The REPL's "Running scheduled task" line; the prompt itself is meta.
        if (options.outputFormat === 'stream-json') {
          output.enqueue({ type: 'system', subtype: 'scheduled_task_fire', uuid: randomUUID(), session_id: getSessionId() })
        }
        void enqueueInboundMessage({
          mode: 'prompt',
          value: prompt,
          uuid: randomUUID(),
          priority: 'later',
          // System-generated — matches useScheduledTasks.ts REPL equivalent.
          // Without this, messages.ts metaProp eval is {} → prompt leaks
          // into visible transcript when cron fires mid-turn in -p mode.
          isMeta: true,
          // Threaded to cc_workload= in the billing-header attribution block
          // so the API can serve cron requests at lower QoS. drainCommandQueue
          // reads this per-iteration and hoists it into bootstrap state for
          // the ask() call.
          workload: WORKLOAD_CRON,
        }, { kind: 'scheduled-trigger' }, {
          signal: inboundController.signal,
          enqueue: command => { enqueue(command); void run() },
        }).catch(logError)
      },
      isLoading: () => running || inputClosed,
      getJitterConfig: cronJitterConfigModule?.getCronJitterConfig,
      isKilled: () => !cronGate?.isKairosCronEnabled(),
    })
    cronScheduler.start()
  }

  const sendControlResponseSuccess = function (
    message: SDKControlRequest,
    response?: Record<string, unknown>,
  ) {
    output.enqueue({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: message.request_id,
        response: response,
      },
    })
  }


  const sendControlResponseError = function (
    message: SDKControlRequest,
    errorMessage: string,
    errorCode?: import('../entrypoints/sdk/controlTypes.js').SDKControlErrorCode,
  ) {
    output.enqueue({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: message.request_id,
        error: errorMessage,
        ...(errorCode && { error_code: errorCode }),
      },
    })
  }

  const remoteUIControl = createModRemoteUIControl({
    ready: () => inboundBinding ?? Promise.resolve(),
    runtime: () => options.modsSession?.runtime ?? undefined,
    invalidate: message => output.enqueue({...message, uuid:randomUUID(), session_id:getSessionId()}),
    placed: message => output.enqueue({...message, uuid:randomUUID(), session_id:getSessionId()}),
    panes: message => output.enqueue({...message, uuid:randomUUID(), session_id:getSessionId()}),
    focus: message => output.enqueue({...message, uuid:randomUUID(), session_id:getSessionId()}),
    scroll: message => output.enqueue({...message, uuid:randomUUID(), session_id:getSessionId()}),
    success: sendControlResponseSuccess,
    error: sendControlResponseError,
  })

  void (inboundBinding ?? Promise.resolve()).then(() => remoteUIControl.connect()).catch(logError)

  // Handle unexpected permission responses by looking up the unresolved tool
  // call in the transcript and executing it
  const handledOrphanedToolUseIds = new Set<string>()
  structuredIO.setUnexpectedResponseCallback(async message => {
    await handleOrphanedPermissionResponse({
      message,
      setAppState,
      handledToolUseIds: handledOrphanedToolUseIds,
      onEnqueued: () => {
        // The first message of a session might be the orphaned permission
        // check rather than a user prompt, so kick off the loop.
        void run()
      },
    })
  })

  // Track active OAuth flows per server so we can abort a previous flow
  // when a new mcp_authenticate request arrives for the same server.
  const activeOAuthFlows = new Map<string, AbortController>()
  // Track manual callback URL submit functions for active OAuth flows.
  // Used when localhost is not reachable (e.g., browser-based IDEs).
  const oauthCallbackSubmitters = new Map<
    string,
    (callbackUrl: string) => void
  >()
  // Track servers where the manual callback was actually invoked (so the
  // automatic reconnect path knows to skip — the extension will reconnect).
  const oauthManualCallbackUsed = new Set<string>()
  // Track OAuth auth-only promises so mcp_oauth_callback_url can await
  // token exchange completion. Reconnect is handled separately by the
  // extension via handleAuthDone → mcp_reconnect.
  const oauthAuthPromises = new Map<string, Promise<void>>()

  // In-flight Anthropic OAuth flow (claude_authenticate). Single-slot: a
  // second authenticate request cleans up the first. The service holds the
  // PKCE verifier + localhost listener; the promise settles after
  // installOAuthTokens — after it resolves, the in-process memoized token
  // cache is already cleared and the next API call picks up the new creds.
  let claudeOAuth: {
    service: OAuthService
    flow: Promise<void>
  } | null = null

  // This is essentially spawning a parallel async task- we have two
  // running in parallel- one reading from stdin and adding to the
  // queue to be processed and another reading from the queue,
  // processing and returning the result of the generation.
  // The process is complete when the input stream completes and
  // the last generation of the queue has complete.
  void (async () => {
    let initialized = false
    logForDiagnosticsNoPII('info', 'cli_message_loop_started')
    for await (const message of structuredIO.structuredInput) {
      // Non-user events are handled inline (no queue). started→completed in
      // the same tick carries no information, so only fire completed.
      // control_response is reported by StructuredIO.processLine (which also
      // sees orphans that never yield here).
      const eventId = 'uuid' in message ? message.uuid : undefined
      if (
        eventId &&
        message.type !== 'user' &&
        message.type !== 'control_response'
      ) {
        notifyCommandLifecycle(eventId, 'completed')
      }

      if (message.type === 'control_request') {
        if (remoteUIControl.handleRequest(message)) continue
        if (managedSSHControl.handleRequest(message)) {
          continue
        }
        if (message.request.subtype === 'interrupt') {
          void options.modsSession?.runtime?.notifySessionStop(options.modsSession.runtime.activePublicTurnId !== undefined)
          // Track escapes for attribution (ant-only feature)
          if (feature('COMMIT_ATTRIBUTION')) {
            setAppState(prev => ({
              ...prev,
              attribution: {
                ...prev.attribution,
                escapeCount: prev.attribution.escapeCount + 1,
              },
            }))
          }
          if (abortController) {
            abortController.abort()
          }
          // Like official, an interrupt also stops running background agents and workflows, idle session or not.
          const stoppedForMain = [
            ...stopBackgroundAgentTasks(getAppState().tasks, setAppState),
            ...stopRunningWorkflowTasks(getAppState().tasks, setAppState),
          ]
          shellAbortController?.abort('user-cancel')
          suggestionState.abortController?.abort()
          suggestionState.abortController = null
          suggestionState.lastEmitted = null
          // Snapshot synchronously with the abort, before the next turn drains
          // these messages. The drain installs its controller without yielding
          // after dequeueing, so no unarmed batch is held outside this queue.
          const response = {
            still_queued: getCommandQueueSnapshot()
              .filter(command => command.agentId === undefined)
              .flatMap(command => command.uuid === undefined ? [] : [command.uuid]),
          } satisfies SDKControlInterruptResponse
          logForDebugging(
            `[print.ts] interrupt handled, stillQueued=${response.still_queued.length}`,
          )
          // Like official 2.1.329, the background agents it stopped end ahead of its response.
          for (const event of drainSdkOutput()) output.enqueue(event)
          sendControlResponseSuccess(message, response)
          // The model hears of them with its next prompt, which they don't start.
          enqueueStopSweepNotices(stoppedForMain, 'client')
        } else if (message.request.subtype === 'end_session') {
          logForDebugging(
            `[print.ts] end_session received, reason=${message.request.reason ?? 'unspecified'}`,
          )
          if (message.request.reason === 'restart' && feature('EXTRACT_MEMORIES')) {
            extractMemoriesModule?.clearDeferredExtraction()
          }
          if (abortController) {
            abortController.abort()
          }
          shellAbortController?.abort('user-cancel')
          suggestionState.abortController?.abort()
          suggestionState.abortController = null
          suggestionState.lastEmitted = null
          managedSSHControl.shutdown()
    await remoteUIControl.dispose()
          sendControlResponseSuccess(message)
          break // exits for-await → falls through to inputClosed=true drain below
        } else if (message.request.subtype === 'initialize') {
          // SDK MCP server names from the initialize message
          // Populated by both browser and ProcessTransport sessions
          if (
            !initialized && message.request.sdkMcpServers &&
            // @ts-ignore - recovered code
            message.request.sdkMcpServers.length > 0
          ) {
            // @ts-ignore - recovered code
            for (const serverName of message.request.sdkMcpServers) {
              // Create placeholder config for SDK MCP servers
              // The actual server connection is managed by the SDK Query class
              sdkMcpConfigs[serverName] = {
                type: 'sdk',
                name: serverName,
              }
            }
          }

          await ensureWebModelDiscovery({ timeoutMs: 2500 })
          await handleInitializeRequest(
            // @ts-ignore - recovered code
            message.request,
            message.request_id,
            initialized,
            output,
            commands,
            getModelInfos(),
            structuredIO,
            !!options.enableAuthStatus,
            options,
            agents,
            getAppState,
            () => remoteUIControl.capabilities(),
            options.modsSession && (list => options.modsSession!.commands.describe(list)),
          )

          // Enable prompt suggestions in AppState when SDK consumer opts in.
          // shouldEnablePromptSuggestion() returns false for non-interactive
          // sessions, but the SDK consumer explicitly requested suggestions.
          if (!initialized && message.request.promptSuggestions) {
            setAppState(prev => {
              if (prev.promptSuggestionEnabled) return prev
              return { ...prev, promptSuggestionEnabled: true }
            })
          }

          if (
            !initialized && message.request.agentProgressSummaries &&
            getFeatureValue_CACHED_MAY_BE_STALE('tengu_slate_prism', true)
          ) {
            setSdkAgentProgressSummariesEnabled(true)
          }
          if (!initialized && message.request.forwardSubagentText) {
            setForwardSubagentText(true)
          }

          initialized = true

          // If the auto-resume logic pre-enqueued a command, drain it now
          // that initialize has set up systemPrompt, agents, hooks, etc.
          if (hasCommandsInQueue()) {
            void run()
          }
        } else if (message.request.subtype === 'run_shell_command') {
          let capabilityAuthorized = false
          try {
            assertManagedSSHCapability(
              typeof message.request.ssh_remote_token === 'string'
                ? message.request.ssh_remote_token
                : '',
            )
            capabilityAuthorized = true
          } catch {
            capabilityAuthorized = false
          }
          if (!capabilityAuthorized) {
            logForDebugging(
              '[print.ts] direct SSH shell rejected: missing or invalid managed SSH capability',
            )
            sendControlResponseError(
              message,
              'Direct shell commands are only available in managed SSH sessions',
            )
          } else if (running) {
            logForDebugging(
              '[print.ts] direct SSH shell rejected: model turn running',
            )
            sendControlResponseError(message, 'A model turn is already running')
          } else if (shellAbortController) {
            logForDebugging(
              '[print.ts] direct SSH shell rejected: shell command running',
            )
            sendControlResponseError(message, 'A shell command is already running')
          } else if (typeof message.request.command !== 'string') {
            logForDebugging(
              '[print.ts] direct SSH shell rejected: invalid command',
            )
            sendControlResponseError(message, 'Invalid shell command')
          } else {
            const request = message
            const controller = createAbortController()
            shellAbortController = controller
            shellCommandRunning = true
            logForDebugging(
              `[print.ts] direct SSH shell start requestId=${message.request_id} commandLength=${message.request.command.length}`,
            )
            void (async () => {
              let shellCommand:
                | Awaited<ReturnType<typeof execShell>>
                | undefined
              try {
                shellCommand = await execShell(
                  message.request.command as string,
                  controller.signal,
                  'bash',
                  {
                    shouldUseSandbox: false,
                    shouldAutoBackground: false,
                    onStdout() {},
                  },
                )
                const result = await shellCommand.result
                const response = {
                  stdout: result.stdout,
                  stderr: result.stderr,
                  code: result.code,
                  interrupted: result.interrupted,
                }
                let modelStdout: string | undefined
                try {
                  const mapped = await processToolResultBlock(
                    BashTool,
                    { ...result, stderr: '' },
                    randomUUID(),
                  )
                  modelStdout =
                    typeof mapped.content === 'string'
                      ? mapped.content
                      : undefined
                } catch (error) {
                  logForDebugging(
                    `[print.ts] Failed to persist direct SSH shell output: ${errorMessage(error)}`,
                    { level: 'error' },
                  )
                }
                const transcript = createRemoteShellTranscript(
                  message.request.command as string,
                  response,
                  { modelStdout },
                )
                mutableMessages.push(...transcript)
                if (!isSessionPersistenceDisabled()) {
                  try {
                    await recordTranscript(mutableMessages)
                  } catch (error) {
                    logForDebugging(
                      `[print.ts] Failed to persist direct SSH shell transcript: ${errorMessage(error)}`,
                      { level: 'error' },
                    )
                  }
                }
                logForDebugging(
                  `[print.ts] direct SSH shell complete requestId=${request.request_id} code=${response.code} interrupted=${response.interrupted} stdoutBytes=${Buffer.byteLength(response.stdout)} stderrBytes=${Buffer.byteLength(response.stderr)} transcriptMessages=${transcript.length} persistedOutput=${modelStdout !== undefined}`,
                )
                sendControlResponseSuccess(request, response)
              } catch (error) {
                const message = errorMessage(error)
                const transcript = createRemoteShellTranscript(
                  request.request.command as string,
                  { error: message },
                )
                mutableMessages.push(...transcript)
                if (!isSessionPersistenceDisabled()) {
                  try {
                    await recordTranscript(mutableMessages)
                  } catch (persistError) {
                    logForDebugging(
                      `[print.ts] Failed to persist direct SSH shell failure transcript: ${errorMessage(persistError)}`,
                      { level: 'error' },
                    )
                  }
                }
                logForDebugging(
                  `[print.ts] direct SSH shell failed requestId=${request.request_id} transcriptMessages=${transcript.length}: ${message}`,
                  { level: 'error' },
                )
                sendControlResponseError(request, message)
              } finally {
                shellCommand?.cleanup()
                if (shellAbortController === controller) {
                  shellAbortController = undefined
                  shellCommandRunning = false
                  const hasQueuedPrompt =
                    peek(isDrainableMainThreadCommand) !== undefined
                  logForDebugging(
                    `[print.ts] direct SSH shell lifecycle released requestId=${request.request_id} queuedPrompt=${hasQueuedPrompt} inputClosed=${inputClosed}`,
                  )
                  if (hasQueuedPrompt) {
                    void run()
                  } else if (inputClosed) {
                    await finalizePendingAsyncHooks()
                    unsubscribeSkillChanges()
                    unsubscribeAuthStatus?.()
                    statusListeners.delete(rateLimitListener)
                    await finishOutput()
                  }
                }
              }
            })()
          }
        } else if (message.request.subtype === 'set_permission_mode') {
          const m = message.request // for typescript (TODO: use readonly types to avoid this)
          setAppState(prev => ({
            ...prev,
            toolPermissionContext: handleSetPermissionMode(
              // @ts-ignore - recovered code
              m,
              message.request_id,
              prev.toolPermissionContext,
              output,
            ),
            // @ts-ignore - recovered code
            isUltraplanMode: m.ultraplan ?? prev.isUltraplanMode,
          }))
          // handleSetPermissionMode sends the control_response; the
          // notifySessionMetadataChanged that used to follow here is
          // now fired by onChangeAppState (with externalized mode name).
          structuredIO.recheckPendingPermissions()
        } else if (message.request.subtype === 'set_model') {
          const requestedModel = message.request.model ?? 'default'
          if (typeof requestedModel !== 'string') {
            sendControlResponseError(message, 'set_model: model must be a string', 'invalid_request')
            continue
          }
          pendingModelSwitches = pendingModelSwitches.then(async () => {
            if (!requestedModel.trim()) {
              sendControlResponseError(message,
                'Model "(unrecognized model name)" is not a recognized model id. Run /model to see available models.',
                'catalog_unknown')
              return
            }
            if (requestedModel !== 'default') {
              const result = await validateModel(requestedModel, { deadlineMs: 5000 })
              if (!result.valid) {
                logForDebugging(`[SDK] set_model rejected: ${result.errorCode ?? 'api_error'}: ${result.error}`)
                sendControlResponseError(message, result.error ?? 'set_model failed', result.errorCode)
                return
              }
            }
            const switchInfo = getModelSwitchHookInfo(
              requestedModel === 'default' ? null : requestedModel,
              mutableMessages,
            )
            const verdict = await checkModelSwitch(switchInfo, 'sdk')
            if (verdict.decision !== 'proceed') {
              // Headless set_model has no prompt to confirm an "ask" on.
              sendControlResponseError(
                message,
                verdict.decision === 'ask'
                  ? `PreModelSwitch hook asked for confirmation, which set_model cannot show${verdict.reason ? `: ${verdict.reason}` : ''}`
                  : `Model switch blocked by PreModelSwitch hook: ${verdict.reason ?? 'no reason given'}`,
              )
              return
            }
            const model = requestedModel === 'default' ? getDefaultMainLoopModel() : requestedModel
            activeUserSpecifiedModel = model
            setMainLoopModelOverride(model)
            setAppState(prev => ({ ...prev, effortValue: getEffortForModel(model) }))
            streamState.refresh()
            notifySessionMetadataChanged({ model })
            injectModelSwitchBreadcrumbs(requestedModel, model)
            if (feature('TRANSCRIPT_CLASSIFIER')) {
              // Like official 2.1.299, a model without auto mode support leaves auto.
              const { toolPermissionContext, fastMode } = getAppState()
              await recheckAutoModeGate(toolPermissionContext, fastMode, setAppState)
            }
            for (const content of (await getPostModelSwitchContext(switchInfo, 'sdk')) ?? []) {
              mutableMessages.push(createUserMessage({ content, isMeta: true }))
            }
            sendControlResponseSuccess(message, { model })
          }).catch(error => {
            logError(error)
            sendControlResponseError(message, 'set_model failed')
          })
        } else if (message.request.subtype === 'set_max_thinking_tokens') {
          const { max_thinking_tokens: maxTokens, thinking_display: display } =
            message.request as {
              max_thinking_tokens?: number | null
              thinking_display?: ThinkingDisplay | null
            }
          if (
            (maxTokens != null && !Number.isInteger(maxTokens)) ||
            (display != null && !THINKING_DISPLAYS.includes(display))
          ) {
            sendControlResponseError(
              message,
              `set_max_thinking_tokens: max_thinking_tokens must be an integer or null and thinking_display must be one of ${THINKING_DISPLAYS.join(', ')} or null`,
            )
          } else {
            if (display !== undefined) sessionThinkingDisplay = display ?? undefined
            options.thinkingConfig = applyThinkingRequest(
              options.thinkingConfig,
              spawnThinkingConfig,
              maxTokens,
              sessionThinkingDisplay,
            )
            sendControlResponseSuccess(message)
          }
        } else if (message.request.subtype === 'mcp_status') {
          // Not awaited inline: the SDK server handshake is answered over this
          // same input loop, so blocking here would deadlock.
          void updateSdkMcp()
            .catch(error =>
              logForDebugging(`mcp_status SDK MCP update failed: ${errorMessage(error)}`),
            )
            .then(() =>
              sendControlResponseSuccess(message, {
                mcpServers: buildMcpServerStatuses(),
              }),
            )
        } else if (message.request.subtype === 'get_context_usage') {
          try {
            const appState = getAppState()
            const data = await collectContextData(
              {
                messages: mutableMessages,
                getAppState,
                options: {
                  mainLoopModel: getMainLoopModel(),
                  tools: buildAllTools(appState),
                  agentDefinitions: appState.agentDefinitions,
                  customSystemPrompt: options.systemPrompt,
                  appendSystemPrompt: options.appendSystemPrompt,
                },
              },
              {
                includeDetails:
                  (message.request as { include_details?: boolean })
                    .include_details !== false,
              },
            )
            sendControlResponseSuccess(message, { ...data })
          } catch (error) {
            sendControlResponseError(message, errorMessage(error))
          }
        } else if (message.request.subtype === 'mcp_message') {
          // Handle MCP notifications from SDK servers
          const mcpRequest = message.request
          const sdkClient = sdkClients.find(
            client => client.name === mcpRequest.server_name,
          )
          // Check client exists - dynamically added SDK servers may have
          // placeholder clients with null client until updateSdkMcp() runs
          if (
            sdkClient &&
            sdkClient.type === 'connected' &&
            sdkClient.client?.transport?.onmessage
          ) {
            // @ts-ignore - recovered code
            sdkClient.client.transport.onmessage(mcpRequest.message)
          }
          sendControlResponseSuccess(message)
        } else if (message.request.subtype === 'rewind_files') {
          const appState = getAppState()
          const result = await handleRewindFiles(
            message.request.user_message_id as UUID,
            appState,
            setAppState,
            // @ts-ignore - recovered code
            message.request.dry_run ?? false,
          )
          if (result.canRewind || message.request.dry_run) {
            sendControlResponseSuccess(message, result)
          } else {
            sendControlResponseError(
              message,
              result.error ?? 'Unexpected error',
            )
          }
        } else if (message.request.subtype === 'rewind_points') {
          const { handleRewindPoints } = await import('./sessionControlRequests.js')
          sendControlResponseSuccess(message, handleRewindPoints({ messages: mutableMessages }))
        } else if (message.request.subtype === 'set_cwd' || message.request.subtype === 'rewind_conversation') {
          const { handleSetCwd, handleRewindConversation } = await import('./sessionControlRequests.js')
          const result = message.request.subtype === 'set_cwd'
            ? handleSetCwd(message.request, { busy: running, getAppState, setAppState })
            : handleRewindConversation(message.request, { messages: mutableMessages, busy: running, queued: hasCommandsInQueue(), setAppState })
          if (
            message.request.subtype === 'set_cwd' &&
            'status' in result &&
            result.status === 'ok' &&
            result.changed
          ) {
            const [{ resetSettingsCache }, { getSystemContext, getUserContext }] =
              await Promise.all([
                import('src/utils/settings/settingsCache.js'),
                import('src/context.js'),
              ])
            resetSettingsCache()
            getUserContext.cache?.clear?.()
            getSystemContext.cache?.clear?.()
            currentCommands = await getCommands(result.cwd)
          }
          if ('error' in result && !('reason' in result)) sendControlResponseError(message, result.error)
          else sendControlResponseSuccess(message, result)
        } else if (message.request.subtype === 'cancel_async_message') {
          const targetUuid = message.request.message_uuid
          const removed = dequeueAllMatching(cmd => cmd.uuid === targetUuid)
          sendControlResponseSuccess(message, {
            cancelled: removed.length > 0,
          })
        } else if (message.request.subtype === 'seed_read_state') {
          // Client observed a Read that was later removed from context (e.g.
          // by snip), so transcript-based seeding missed it. Queued into
          // pendingSeeds; applied at the next clone-replace boundary.
          try {
            // expandPath: all other readFileState writers normalize (~, relative,
            // session cwd vs process cwd). FileEditTool looks up by expandPath'd
            // key — a verbatim client path would miss.
            // @ts-ignore - recovered code
            const normalizedPath = expandPath(message.request.path)
            // Check disk mtime before reading content. If the file changed
            // since the client's observation, readFile would return C_current
            // but we'd store it with the client's M_observed — getChangedFiles
            // then sees disk > cache.timestamp, re-reads, diffs C_current vs
            // C_current = empty, emits no attachment, and the model is never
            // told about the C_observed → C_current change. Skipping the seed
            // makes Edit fail "file not read yet" → forces a fresh Read.
            // Math.floor matches FileReadTool and getFileModificationTime.
            const diskMtime = Math.floor((await stat(normalizedPath)).mtimeMs)
            // @ts-ignore - recovered code
            if (diskMtime <= message.request.mtime) {
              const raw = await readFile(normalizedPath, 'utf-8')
              // Strip BOM + normalize CRLF→LF to match readFileInRange and
              // readFileSyncWithMetadata. FileEditTool's content-compare
              // fallback (for Windows mtime bumps without content change)
              // compares against LF-normalized disk reads.
              const content = (
                raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
              ).replaceAll('\r\n', '\n')
              pendingSeeds.set(normalizedPath, {
                content,
                timestamp: diskMtime,
                offset: undefined,
                limit: undefined,
              })
            }
          } catch {
            // ENOENT etc — skip seeding but still succeed
          }
          sendControlResponseSuccess(message)
        } else if (message.request.subtype === 'mcp_set_servers') {
          const remote = isEnvTruthy(process.env.CLAUDE_CODE_REMOTE)
          // The legacy control envelope is open; this subtype has a defined wire request.
          const request = message.request as SDKControlMcpSetServersRequest
          const sideload = filterSideloadMcpServers(request.servers, remote && areSideloadFlagsDisabled())
          // A remote payload with no SDK transports does not replace transports
          // already registered by the host's initialize request.
          const servers = remote && !Object.values(sideload.servers).some(config => config.type === 'sdk')
            ? { ...sdkMcpConfigs, ...sideload.servers } : sideload.servers
          const { response, sdkServersChanged } = await applyMcpServerChanges(servers)
          for (const name of sideload.dropped) {
            response.errors[name] = 'Ignored: managed setting disableSideloadFlags forbids server-delivered MCP servers on this machine'
          }
          sendControlResponseSuccess(message, response)

          // Connect SDK servers AFTER response to avoid deadlock
          if (sdkServersChanged) {
            void updateSdkMcp()
          }
        } else if (message.request.subtype === 'reload_plugins') {
          // Puts the plugin folders back when a reload that added some fails.
          let restoreAddedPlugins: (() => void) | undefined
          try {
            const addPlugins = message.request.add_plugins
            if (addPlugins !== undefined && addPlugins !== null && !(Array.isArray(addPlugins) && addPlugins.length === 0)) {
              const before = { pluginDirs: getInlinePlugins(), pluginDirsNoMcp: getInlinePluginsNoMcp() }
              const joined = joinReloadAddPlugins(addPlugins, before, {
                offMachine: isEnvTruthy(process.env.CLAUDE_CODE_REMOTE) || getIsRemoteMode(),
                sideloadDisabled: areSideloadFlagsDisabled(),
              })
              if (joined.kind === 'refused') throw new Error(joined.message)
              const apply = (dirs: typeof before) => {
                setInlinePlugins(dirs.pluginDirs)
                setInlinePluginsNoMcp(dirs.pluginDirsNoMcp)
                // --plugin-dir code runs outside the sandbox, so its folders are write-denied.
                if (SandboxManager.isSandboxingEnabled()) SandboxManager.refreshConfig()
              }
              restoreAddedPlugins = () => apply(before)
              try {
                apply(joined)
              } catch (error) {
                throw new Error(`reload_plugins add_plugins: ${errorMessage(error)}`)
              }
            }
            if (
              feature('DOWNLOAD_USER_SETTINGS') &&
              (isEnvTruthy(process.env.CLAUDE_CODE_REMOTE) || getIsRemoteMode())
            ) {
              // Re-pull user settings so enabledPlugins pushed from the
              // user's local CLI take effect before the cache sweep.
              const applied = await redownloadUserSettings()
              if (applied) {
                settingsChangeDetector.notifyChange('userSettings')
              }
            }

            const r = await refreshActivePlugins(setAppState)
            restoreAddedPlugins = undefined

            const sdkAgents = currentAgents.filter(
              a => a.source === 'flagSettings',
            )
            currentAgents = [...r.agentDefinitions.allAgents, ...sdkAgents]

            // Reload succeeded — gather response data best-effort so a
            // read failure doesn't mask the successful state change.
            // allSettled so one failure doesn't discard the others.
            // @ts-ignore - recovered code
            let plugins: SDKControlReloadPluginsResponse['plugins'] = []
            const [cmdsR, mcpR, pluginsR] = await Promise.allSettled([
              getCommands(cwd()),
              applyPluginMcpDiff(),
              loadAllPluginsCacheOnly(),
            ])
            if (cmdsR.status === 'fulfilled') {
              currentCommands = cmdsR.value
            } else {
              logError(cmdsR.reason)
            }
            if (mcpR.status === 'rejected') {
              logError(mcpR.reason)
            }
            if (pluginsR.status === 'fulfilled') {
              plugins = pluginsR.value.enabled.map(p => ({
                name: p.name,
                path: p.path,
                source: p.source,
                ...(typeof p.manifest.version === 'string' ? { version: p.manifest.version } : {}),
              }))
            } else {
              logError(pluginsR.reason)
            }

            // Mods' own commands, as initialize lists them; a mod switched on or off here changes them.
            const describedCommands = options.modsSession
              ? await options.modsSession.commands.describe(currentCommands).catch(error => {
                  logError(error)
                  return currentCommands
                })
              : currentCommands
            sendControlResponseSuccess(message, {
              // @ts-ignore - recovered code
              commands: toSdkSlashCommands(describedCommands),
              agents: currentAgents.map(a => ({
                name: a.agentType,
                description: a.whenToUse,
                model: a.model,
              })),
              plugins,
              mcpServers: buildMcpServerStatuses(),
              error_count: r.error_count,
            } satisfies SDKControlReloadPluginsResponse)
          } catch (error) {
            restoreAddedPlugins?.()
            sendControlResponseError(message, errorMessage(error))
          }
        } else if (message.request.subtype === 'reload_skills') {
          try {
            clearCommandsCache()
            currentCommands = await getCommands(cwd())
            const skills = await getSkillToolCommands(cwd())
            sendControlResponseSuccess(message, {
              skills: skills.map(cmd => ({
                name: getCommandName(cmd),
                description: formatDescriptionWithSource(cmd),
                argumentHint: cmd.argumentHint || '',
              })),
            })
          } catch (error) {
            sendControlResponseError(message, errorMessage(error))
          }
        } else if (message.request.subtype === 'reload_output_styles') {
          try {
            clearOutputStyleCaches()
            clearAllOutputStylesCache()
            const styles = await getAllOutputStyles(cwd())
            sendControlResponseSuccess(message, {
              available_output_styles: Object.keys(styles),
            })
          } catch (error) {
            sendControlResponseError(message, errorMessage(error))
          }
        } else if (message.request.subtype === 'read_file') {
          const request = message.request as {
            path?: unknown
            max_bytes?: unknown
            encoding?: unknown
          }
          if (typeof request.path !== 'string' || request.path === '') {
            sendControlResponseError(message, 'read_file: path is required')
            continue
          }
          const absPath = expandPath(request.path)
          // Same gate as the Read tool: anything short of allow is refused.
          const decision = checkReadPermissionForTool(
            FileReadTool,
            { file_path: absPath },
            getAppState().toolPermissionContext,
          )
          if (decision.behavior !== 'allow') {
            sendControlResponseError(message, `read_file: permission denied for ${absPath}`)
            continue
          }
          const maxBytes =
            typeof request.max_bytes === 'number' && request.max_bytes > 0
              ? Math.floor(request.max_bytes)
              : 1024 * 1024
          try {
            const bytes = await readFile(absPath)
            const truncated = bytes.length > maxBytes
            const slice = truncated ? bytes.subarray(0, maxBytes) : bytes
            sendControlResponseSuccess(message, {
              contents: request.encoding === 'base64' ? slice.toString('base64') : slice.toString('utf-8'),
              absPath,
              ...(truncated ? { truncated: true } : {}),
              ...(request.encoding === 'base64' ? { encoding: 'base64' } : {}),
            })
          } catch (error) {
            sendControlResponseError(message, `read_file: ${errorMessage(error)}`)
          }
        } else if (message.request.subtype === 'update_settings') {
          const request = message.request as { source?: unknown; settings?: unknown }
          // Same allowlist as the official writer: /config's outputStyle for the
          // project local file, /effort's effortLevel for the user file.
          const allowedKey =
            request.source === 'localSettings' ? 'outputStyle'
              : request.source === 'userSettings' ? 'effortLevel'
                : undefined
          const settings =
            request.settings && typeof request.settings === 'object' && !Array.isArray(request.settings)
              ? (request.settings as Record<string, unknown>)
              : {}
          const keys = Object.keys(settings)
          const value = allowedKey ? settings[allowedKey] : undefined
          if (!allowedKey) {
            sendControlResponseError(message, 'update_settings: source must be localSettings or userSettings')
          } else if (isEnvTruthy(process.env.CLAUDE_CODE_REMOTE) || getIsRemoteMode()) {
            sendControlResponseError(message, 'update_settings: not available over a remote transport')
          } else if (!isSettingSourceEnabled(request.source as 'localSettings' | 'userSettings')) {
            sendControlResponseError(message, `update_settings: the ${request.source} source is not enabled for this session (--setting-sources)`)
          } else if (keys.length !== 1 || keys[0] !== allowedKey || typeof value !== 'string') {
            sendControlResponseError(message, `update_settings: ${request.source} accepts only a string ${allowedKey}`)
          } else {
            const effort = allowedKey === 'effortLevel' ? toPersistableEffort(parseEffortValue(value)) : undefined
            if (allowedKey === 'effortLevel' && (effort === undefined || effort === 'max')) {
              sendControlResponseError(message, `update_settings: effortLevel ${value} cannot be saved`)
              continue
            }
            const source = request.source as 'localSettings' | 'userSettings'
            // Like official, /effort's level is saved for the current model.
            const result = updateSettingsForSource(
              source,
              effort ? savedEffortPatch(effort) : { [allowedKey]: value },
            )
            if (result.error) {
              sendControlResponseError(message, `update_settings: ${result.error.message}`)
            } else {
              settingsChangeDetector.notifyChange(source)
              sendControlResponseSuccess(message)
            }
          }
        } else if (message.request.subtype === 'set_mcp_permission_mode_override') {
          const parsed = parseMcpPermissionModeOverride(message.request as { serverName?: unknown; mode?: unknown; askForTools?: unknown })
          if ('error' in parsed) {
            sendControlResponseError(message, parsed.error)
            continue
          }
          const { serverName, override } = parsed
          if (override === 'auto' && !(feature('TRANSCRIPT_CLASSIFIER') && isAutoModeGateEnabled())) {
            const reason = feature('TRANSCRIPT_CLASSIFIER') ? getAutoModeUnavailableReason() : null
            sendControlResponseError(message, reason
              ? `Cannot pin MCP server '${serverName}' to auto: ${getAutoModeUnavailableNotification(reason)}`
              : `Cannot pin MCP server '${serverName}' to auto`)
            continue
          }
          const pins = getAppState().toolPermissionContext.mcpPermissionModeOverrides ?? {}
          const hadPin = Object.hasOwn(pins, serverName)
          setAppState(prev => {
            const { [serverName]: _cleared, ...rest } = prev.toolPermissionContext.mcpPermissionModeOverrides ?? {}
            return {
              ...prev,
              toolPermissionContext: {
                ...prev.toolPermissionContext,
                mcpPermissionModeOverrides: override === undefined ? rest : { ...rest, [serverName]: override },
              },
            }
          })
          if (getControlMcpServerConfig(serverName)) {
            sendControlResponseSuccess(message)
          } else {
            sendControlResponseSuccess(message, {
              warning: override === undefined
                ? hadPin
                  ? `MCP server '${serverName}' is not known; its stored override was cleared.`
                  : `MCP server '${serverName}' is not known; no override was present to clear.`
                : `MCP server '${serverName}' is not yet known; override stored but will not apply until a server with that exact name connects.`,
            })
          }
        } else if (message.request.subtype === 'mcp_read_resource') {
          const { serverName, uri } = message.request as { serverName?: unknown; uri?: unknown }
          // Only MCP Apps UI resources from servers this process dialed itself.
          if (typeof uri !== 'string' || !uri.startsWith('ui://')) {
            sendControlResponseError(message, 'mcp_read_resource: uri must use the ui:// scheme')
            continue
          }
          const connection = [...getAppState().mcp.clients, ...dynamicMcpState.clients]
            .find(c => c.name === serverName)
          if (!connection || connection.type !== 'connected' || connection.config.type === 'sdk') {
            sendControlResponseError(message, `mcp_read_resource: no connected server named ${String(serverName)}`)
            continue
          }
          try {
            const result = await connection.client.readResource({ uri })
            sendControlResponseSuccess(message, { contents: result.contents })
          } catch (error) {
            sendControlResponseError(message, `mcp_read_resource: ${errorMessage(error)}`)
          }
        } else if (message.request.subtype === 'mcp_call') {
          // Trusted control channel: no permission check, like official 2.1.311.
          const { tool, arguments: args } = message.request as { tool?: unknown; arguments?: unknown }
          if (typeof tool !== 'string') {
            sendControlResponseError(message, 'mcp_call: tool must be a string')
            continue
          }
          const info = mcpInfoFromString(tool)
          if (!info?.toolName) {
            sendControlResponseError(message, `Not a fully-qualified MCP tool name: ${tool}`)
            continue
          }
          // A known tool names its server exactly; parsing the name splits at the first "__",
          // which picks the wrong server when a server name itself contains "__".
          const owners = uniqBy(
            [...getAppState().mcp.tools, ...dynamicMcpState.tools].filter(t => t.name === tool && t.mcpInfo),
            mcpToolKey,
          )
          // The caller checked one of them; running whichever comes first could be the other.
          if (owners.length > 1) {
            sendControlResponseError(
              message,
              `mcp_call: ${tool} names more than one MCP tool (${owners.map(t => `${t.mcpInfo!.serverName}/${t.mcpInfo!.toolName}`).join(', ')})`,
            )
            continue
          }
          const mcpTool = owners[0]
          const serverName = mcpTool?.mcpInfo?.serverName
          const connection = [...getAppState().mcp.clients, ...dynamicMcpState.clients]
            .find(c => serverName !== undefined ? c.name === serverName : normalizeNameForMCP(c.name) === info.serverName)
          if (connection?.type !== 'connected') {
            sendControlResponseError(message, `MCP server not connected: ${serverName ?? info.serverName}`)
            continue
          }
          if (connection.config.type === 'sdk') {
            sendControlResponseError(message, `mcp_call does not support SDK MCP servers. SDK servers are caller-provided — invoke ${info.serverName} directly.`)
            continue
          }
          const toolName = mcpTool?.mcpInfo?.toolName ?? info.toolName
          void (async () => {
            try {
              const result = await callMCPToolWithUrlElicitationRetry({
                client: connection,
                clientConnection: connection,
                tool: toolName,
                args: args !== null && typeof args === 'object' ? args as Record<string, unknown> : {},
                signal: createAbortController().signal,
                setAppState,
              })
              sendControlResponseSuccess(message, {
                content: result.content,
                structuredContent: result.structuredContent,
                _meta: result._meta,
              })
            } catch (error) {
              sendControlResponseError(message, errorMessage(error))
            }
          })()
        } else if (message.request.subtype === 'register_repo_root') {
          const request = message.request as {
            directory?: unknown
            reload_claude_md?: unknown
            reload_skills?: unknown
            reload_plugins?: unknown
          }
          if (typeof request.directory !== 'string' || request.directory === '') {
            sendControlResponseError(message, 'register_repo_root: directory must be a non-empty string')
            continue
          }
          const directory = resolve(expandPath(request.directory))
          void (async () => {
            try {
              if (!(await stat(directory)).isDirectory()) {
                sendControlResponseError(message, `register_repo_root: ${request.directory} is not a directory`)
                return
              }
              if (allWorkingDirectories(getAppState().toolPermissionContext).has(directory)) {
                sendControlResponseError(message, `register_repo_root: ${request.directory} is already a registered working directory`)
                return
              }
              setAppState(prev => ({
                ...prev,
                toolPermissionContext: applyPermissionUpdate(prev.toolPermissionContext, {
                  type: 'addDirectories',
                  directories: [directory],
                  destination: 'session',
                }),
              }))
              const claudeMdDirs = getAdditionalDirectoriesForClaudeMd()
              if (!claudeMdDirs.includes(directory)) {
                setAdditionalDirectoriesForClaudeMd([...claudeMdDirs, directory])
              }
              SandboxManager.refreshConfig()
              void executeDirectoryAddedHooks(directory, 'register_repo_root', getAppState).catch(logError)
              if (request.reload_claude_md === true) clearMemoryFileCaches()
              if (request.reload_skills === true) {
                clearCommandsCache()
                currentCommands = await getCommands(cwd())
              }
              if (request.reload_plugins === true) {
                await refreshActivePlugins(setAppState)
                await applyPluginMcpDiff()
                currentCommands = await getCommands(cwd())
              }
              sendControlResponseSuccess(message, { directory })
            } catch (error) {
              sendControlResponseError(message, `register_repo_root: ${errorMessage(error)}`)
            }
          })()
        } else if (message.request.subtype === 'mcp_reconnect') {
          const serverName = message.request.serverName as string
          // @ts-ignore - recovered code
          elicitationRegistered.delete(serverName)
          // Config-existence gate must cover the SAME sources as the
          // operations below. SDK-injected servers (query({mcpServers:{...}}))
          // and dynamically-added servers were missing here, so
          // toggleMcpServer/reconnect returned "Server not found" even though
          // the disconnect/reconnect would have worked (gh-31339 / CC-314).
          const config = getControlMcpServerConfig(serverName)
          if (!config) {
            sendControlResponseError(message, `Server not found: ${serverName}`)
          } else {
            // @ts-ignore - recovered code
            const result = await reconnectMcpServerImpl(serverName, config)
            // Update appState.mcp with the new client, tools, commands, and resources
            // @ts-ignore - recovered code
            setAppState(prev => ({
              ...prev,
              mcp: {
                ...prev.mcp,
                clients: prev.mcp.clients.map(c =>
                  c.name === serverName ? result.client : c,
                ),
                tools: [
                  ...reject(prev.mcp.tools, t => isToolOfServer(t, serverName)),
                  ...result.tools,
                ],
                commands: [
                  ...reject(prev.mcp.commands, c =>
                    // @ts-ignore - recovered code
                    commandBelongsToServer(c, serverName),
                  ),
                  ...result.commands,
                ],
                resources:
                  result.resources && result.resources.length > 0
                    // @ts-ignore - recovered code
                    ? { ...prev.mcp.resources, [serverName]: result.resources }
                    : omit(prev.mcp.resources, serverName),
              },
            }))
            // Also update dynamicMcpState so run() picks up the new tools
            // on the next turn (run() reads dynamicMcpState, not appState).
            // Only for mcp_set_servers servers: reconcileMcpServers re-adds
            // every dynamicMcpState client, which would duplicate others.
            if (dynamicMcpState.clients.some(c => c.name === serverName)) {
              dynamicMcpState = {
                ...dynamicMcpState,
                clients: dynamicMcpState.clients.map(c =>
                  c.name === serverName ? result.client : c,
                ),
                tools: [
                  ...dynamicMcpState.tools.filter(
                    t => !isToolOfServer(t, serverName),
                  ),
                  ...result.tools,
                ],
              }
            }
            if (result.client.type === 'connected') {
              registerElicitationHandlers([result.client])
              reregisterChannelHandlerAfterReconnect(result.client)
              sendControlResponseSuccess(message)
            } else {
              const errorMessage =
                result.client.type === 'failed'
                  ? (result.client.error ?? 'Connection failed')
                  : `Server status: ${result.client.type}`
              sendControlResponseError(message, errorMessage)
            }
          }
        } else if (message.request.subtype === 'mcp_toggle') {
          const currentAppState = getAppState()
          const serverName = message.request.serverName as string
          const enabled = message.request.enabled as boolean
          // @ts-ignore - recovered code
          elicitationRegistered.delete(serverName)
          // Gate must match the client-lookup spread below (which
          // includes sdkClients and dynamicMcpState.clients). Same fix as
          // mcp_reconnect above (gh-31339 / CC-314).
          const config = getControlMcpServerConfig(serverName)

          if (!config) {
            sendControlResponseError(message, `Server not found: ${serverName}`)
          } else if (!enabled) {
            // Disabling: persist + disconnect (matches TUI toggleMcpServer behavior)
            // @ts-ignore - recovered code
            setMcpServerEnabled(serverName, false)
            const client = [
              ...mcpClients,
              ...sdkClients,
              ...dynamicMcpState.clients,
              ...currentAppState.mcp.clients,
            ].find(c => c.name === serverName)
            if (client && client.type === 'connected') {
              // @ts-ignore - recovered code
              await clearServerCache(serverName, config)
            }
            // Update appState.mcp to reflect disabled status and remove tools/commands/resources
            // @ts-ignore - recovered code
            setAppState(prev => ({
              ...prev,
              mcp: {
                ...prev.mcp,
                clients: prev.mcp.clients.map(c =>
                  c.name === serverName
                    ? { name: serverName, type: 'disabled' as const, config }
                    : c,
                ),
                tools: reject(prev.mcp.tools, t => isToolOfServer(t, serverName)),
                commands: reject(prev.mcp.commands, c =>
                  // @ts-ignore - recovered code
                  commandBelongsToServer(c, serverName),
                ),
                resources: omit(prev.mcp.resources, serverName),
              },
            }))
            sendControlResponseSuccess(message)
          } else {
            // Enabling: persist + reconnect
            // @ts-ignore - recovered code
            setMcpServerEnabled(serverName, true)
            const client = await connectServerIntoAppState(serverName, config)
            if (client.type === 'connected') {
              sendControlResponseSuccess(message)
            } else {
              const errorMessage =
                client.type === 'failed'
                  ? (client.error ?? 'Connection failed')
                  : `Server status: ${client.type}`
              sendControlResponseError(message, errorMessage)
            }
          }
        } else if (message.request.subtype === 'channel_enable') {
          // @ts-ignore - recovered code
          const serverName = message.request.serverName as string
          // Fork: claude web loads a development channel after its own warning.
          // @ts-ignore - recovered code
          const dev = message.request.dev === true
          // Fork: an approved channel plugin's server waits until a session
          // lists it (isDeferredChannelServer); list it, then start it.
          const config = getControlMcpServerConfig(serverName)
          const plugin = config?.pluginSource
            ? parsePluginIdentifier(config.pluginSource)
            : undefined
          let startError: string | undefined
          // Set when this request started the server, so a refusal stops it again.
          let started: { prior: ChannelEntry[]; config: ScopedMcpServerConfig } | undefined
          if (
            (feature('KAIROS') || feature('KAIROS_CHANNELS')) &&
            config &&
            plugin?.marketplace &&
            isDeferredChannelServer(serverName)
          ) {
            const prior = getAllowedChannels()
            setAllowedChannels([
              ...prior,
              {
                kind: 'plugin',
                name: plugin.name,
                marketplace: plugin.marketplace,
                ...(dev && { dev: true }),
              },
            ])
            const client = await connectServerIntoAppState(serverName, config)
            if (client.type !== 'connected') {
              setAllowedChannels(prior)
              startError =
                client.type === 'failed'
                  ? (client.error ?? 'Connection failed')
                  : `Server status: ${client.type}`
            } else {
              started = { prior, config }
            }
          }
          if (startError) {
            sendControlResponseError(message, startError)
          } else {
            const currentAppState = getAppState()
            const enabled = handleChannelEnable(
              message.request_id,
              serverName,
              dev,
              // Pool spread matches mcp_status — all three client sources.
              [
                ...currentAppState.mcp.clients,
                ...sdkClients,
                ...dynamicMcpState.clients,
              ],
              output,
            )
            // Refused by the gate (e.g. channelsEnabled off): leave the server
            // off as before, or it would hold the bot without delivering.
            if (!enabled && started) {
              setAllowedChannels(started.prior)
              await clearServerCache(serverName, started.config)
              const disabled = { name: serverName, type: 'disabled' as const, config: started.config }
              setAppState(prev => ({
                ...prev,
                mcp: {
                  ...prev.mcp,
                  clients: prev.mcp.clients.map(c => (c.name === serverName ? disabled : c)),
                  tools: reject(prev.mcp.tools, t => isToolOfServer(t, serverName)),
                  commands: reject(prev.mcp.commands, c => commandBelongsToServer(c, serverName)),
                  resources: omit(prev.mcp.resources, serverName),
                },
              }))
              dynamicMcpState = {
                ...dynamicMcpState,
                clients: dynamicMcpState.clients.map(c => (c.name === serverName ? disabled : c)),
                tools: dynamicMcpState.tools.filter(t => !isToolOfServer(t, serverName)),
              }
            }
          }
        } else if (message.request.subtype === 'mcp_authenticate') {
          const serverName = message.request.serverName as string
          const currentAppState = getAppState()
          const config =
            // @ts-ignore - recovered code
            getMcpConfigByName(serverName) ??
            mcpClients.find(c => c.name === serverName)?.config ??
            currentAppState.mcp.clients.find(c => c.name === serverName)
              ?.config ??
            null
          if (!config) {
            sendControlResponseError(message, `Server not found: ${serverName}`)
          } else if (config.type !== 'sse' && config.type !== 'http') {
            sendControlResponseError(
              message,
              `Server type "${config.type}" does not support OAuth authentication`,
            )
          } else {
            try {
              // Abort any previous in-flight OAuth flow for this server
              // @ts-ignore - recovered code
              activeOAuthFlows.get(serverName)?.abort()
              const controller = new AbortController()
              // @ts-ignore - recovered code
              activeOAuthFlows.set(serverName, controller)

              // Capture the auth URL from the callback
              let resolveAuthUrl: (url: string) => void
              const authUrlPromise = new Promise<string>(resolve => {
                resolveAuthUrl = resolve
              })

              // Start the OAuth flow in the background
              const oauthPromise = performMCPOAuthFlow(
                // @ts-ignore - recovered code
                serverName,
                config,
                url => resolveAuthUrl!(url),
                controller.signal,
                {
                  skipBrowserOpen: true,
                  onWaitingForCallback: submit => {
                    // @ts-ignore - recovered code
                    oauthCallbackSubmitters.set(serverName, submit)
                  },
                },
              )

              // Wait for the auth URL (or the flow to complete without needing redirect)
              const authUrl = await Promise.race([
                authUrlPromise,
                oauthPromise.then(() => null as string | null),
              ])

              if (authUrl) {
                sendControlResponseSuccess(message, {
                  authUrl,
                  requiresUserAction: true,
                })
              } else {
                sendControlResponseSuccess(message, {
                  requiresUserAction: false,
                })
              }

              // Store auth-only promise for mcp_oauth_callback_url handler.
              // Don't swallow errors — the callback handler needs to detect
              // auth failures and report them to the caller.
              // @ts-ignore - recovered code
              oauthAuthPromises.set(serverName, oauthPromise)

              // Handle background completion — reconnect after auth.
              // When manual callback is used, skip the reconnect here;
              // the extension's handleAuthDone → mcp_reconnect handles it
              // (which also updates dynamicMcpState for tool registration).
              const fullFlowPromise = oauthPromise
                .then(async () => {
                  // Don't reconnect if the server was disabled during the OAuth flow
                  // @ts-ignore - recovered code
                  if (isMcpServerDisabled(serverName)) {
                    return
                  }
                  // Skip reconnect if the manual callback path was used —
                  // handleAuthDone will do it via mcp_reconnect (which
                  // updates dynamicMcpState for tool registration).
                  // @ts-ignore - recovered code
                  if (oauthManualCallbackUsed.has(serverName)) {
                    return
                  }
                  // Reconnect the server after successful auth
                  const result = await reconnectMcpServerImpl(
                    // @ts-ignore - recovered code
                    serverName,
                    config,
                  )
                  // @ts-ignore - recovered code
                  setAppState(prev => ({
                    ...prev,
                    mcp: {
                      ...prev.mcp,
                      clients: prev.mcp.clients.map(c =>
                        c.name === serverName ? result.client : c,
                      ),
                      tools: [
                        ...reject(prev.mcp.tools, t =>
                          isToolOfServer(t, serverName),
                        ),
                        ...result.tools,
                      ],
                      commands: [
                        ...reject(prev.mcp.commands, c =>
                          // @ts-ignore - recovered code
                          commandBelongsToServer(c, serverName),
                        ),
                        ...result.commands,
                      ],
                      resources:
                        result.resources && result.resources.length > 0
                          ? {
                              ...prev.mcp.resources,
                              // @ts-ignore - recovered code
                              [serverName]: result.resources,
                            }
                          : omit(prev.mcp.resources, serverName),
                    },
                  }))
                  // Also update dynamicMcpState so run() picks up the new tools
                  // on the next turn (run() reads dynamicMcpState, not appState)
                  dynamicMcpState = {
                    ...dynamicMcpState,
                    clients: [
                      ...dynamicMcpState.clients.filter(
                        c => c.name !== serverName,
                      ),
                      result.client,
                    ],
                    tools: [
                      ...dynamicMcpState.tools.filter(
                        t => !isToolOfServer(t, serverName),
                      ),
                      ...result.tools,
                    ],
                  }
                })
                .catch(error => {
                  logForDebugging(
                    `MCP OAuth failed for ${serverName}: ${error}`,
                    { level: 'error' },
                  )
                })
                .finally(() => {
                  // Clean up only if this is still the active flow
                  // @ts-ignore - recovered code
                  if (activeOAuthFlows.get(serverName) === controller) {
                    // @ts-ignore - recovered code
                    activeOAuthFlows.delete(serverName)
                    // @ts-ignore - recovered code
                    oauthCallbackSubmitters.delete(serverName)
                    // @ts-ignore - recovered code
                    oauthManualCallbackUsed.delete(serverName)
                    // @ts-ignore - recovered code
                    oauthAuthPromises.delete(serverName)
                  }
                })
              void fullFlowPromise
            } catch (error) {
              sendControlResponseError(message, errorMessage(error))
            }
          }
        } else if (message.request.subtype === 'mcp_oauth_callback_url') {
          const { serverName, callbackUrl } = message.request
          // @ts-ignore - recovered code
          const submit = oauthCallbackSubmitters.get(serverName)
          if (submit) {
            // Validate the callback URL before submitting. The submit
            // callback in auth.ts silently ignores URLs missing a code
            // param, which would leave the auth promise unresolved and
            // block the control message loop until timeout.
            let hasCodeOrError = false
            try {
              // @ts-ignore - recovered code
              const parsed = new URL(callbackUrl)
              hasCodeOrError =
                parsed.searchParams.has('code') ||
                parsed.searchParams.has('error')
            } catch {
              // Invalid URL
            }
            if (!hasCodeOrError) {
              sendControlResponseError(
                message,
                'Invalid callback URL: missing authorization code. Please paste the full redirect URL including the code parameter.',
              )
            } else {
              // @ts-ignore - recovered code
              oauthManualCallbackUsed.add(serverName)
              // @ts-ignore - recovered code
              submit(callbackUrl)
              // Wait for auth (token exchange) to complete before responding.
              // Reconnect is handled by the extension via handleAuthDone →
              // mcp_reconnect (which updates dynamicMcpState for tools).
              // @ts-ignore - recovered code
              const authPromise = oauthAuthPromises.get(serverName)
              if (authPromise) {
                try {
                  await authPromise
                  sendControlResponseSuccess(message)
                } catch (error) {
                  sendControlResponseError(
                    message,
                    error instanceof Error
                      ? error.message
                      : 'OAuth authentication failed',
                  )
                }
              } else {
                sendControlResponseSuccess(message)
              }
            }
          } else {
            sendControlResponseError(
              message,
              `No active OAuth flow for server: ${serverName}`,
            )
          }
        } else if (message.request.subtype === 'claude_authenticate') {
          // Anthropic OAuth over the control channel. The SDK client owns
          // the user's browser (we're headless in -p mode); we hand back
          // both URLs and wait. Automatic URL → localhost listener catches
          // the redirect if the browser is on this host; manual URL → the
          // success page shows "code#state" for claude_oauth_callback.
          const { loginWithClaudeAi } = message.request

          // Clean up any prior flow. cleanup() closes the localhost listener
          // and nulls the manual resolver. The prior `flow` promise is left
          // pending (AuthCodeListener.close() does not reject) but its object
          // graph becomes unreachable once the server handle is released and
          // is GC'd — no fd or port is held.
          claudeOAuth?.service.cleanup()

          logEvent('tengu_oauth_flow_start', {
            // @ts-ignore - recovered code
            loginWithClaudeAi: loginWithClaudeAi ?? true,
          })

          const service = new OAuthService()
          let urlResolver!: (urls: {
            manualUrl: string
            automaticUrl: string
          }) => void
          const urlPromise = new Promise<{
            manualUrl: string
            automaticUrl: string
          }>(resolve => {
            urlResolver = resolve
          })

          const flow = service
            .startOAuthFlow(
              async (manualUrl, automaticUrl) => {
                // automaticUrl is always defined when skipBrowserOpen is set;
                // the signature is optional only for the existing single-arg callers.
                urlResolver({ manualUrl, automaticUrl: automaticUrl! })
              },
              {
                // @ts-ignore - recovered code
                loginWithClaudeAi: loginWithClaudeAi ?? true,
                skipBrowserOpen: true,
              },
            )
            .then(async tokens => {
              // installOAuthTokens: performLogout (clear stale state) →
              // store profile → saveOAuthTokensIfNeeded → clearOAuthTokenCache
              // → clearAuthRelatedCaches. After this resolves, the memoized
              // getClaudeAIOAuthTokens in this process is invalidated; the
              // next API call re-reads keychain/file and works. No respawn.
              await installOAuthTokens(tokens)
              logEvent('tengu_oauth_success', {
                // @ts-ignore - recovered code
                loginWithClaudeAi: loginWithClaudeAi ?? true,
              })
            })
            .finally(() => {
              service.cleanup()
              if (claudeOAuth?.service === service) {
                claudeOAuth = null
              }
            })

          claudeOAuth = { service, flow }

          // Attach the rejection handler before awaiting so a synchronous
          // startOAuthFlow failure doesn't surface as an unhandled rejection.
          // The claude_oauth_callback handler re-awaits flow for the manual
          // path and surfaces the real error to the client.
          void flow.catch(err =>
            logForDebugging(`claude_authenticate flow ended: ${err}`, {
              level: 'info',
            }),
          )

          try {
            // Race against flow: if startOAuthFlow rejects before calling
            // the authURLHandler (e.g. AuthCodeListener.start() fails with
            // EACCES or fd exhaustion), urlPromise would pend forever and
            // wedge the stdin loop. flow resolving first is unreachable in
            // practice (it's suspended on the same urls we're waiting for).
            const { manualUrl, automaticUrl } = await Promise.race([
              urlPromise,
              flow.then(() => {
                throw new Error(
                  'OAuth flow completed without producing auth URLs',
                )
              }),
            ])
            sendControlResponseSuccess(message, {
              manualUrl,
              automaticUrl,
            })
          } catch (error) {
            sendControlResponseError(message, errorMessage(error))
          }
        } else if (
          message.request.subtype === 'claude_oauth_callback' ||
          message.request.subtype === 'claude_oauth_wait_for_completion'
        ) {
          if (!claudeOAuth) {
            sendControlResponseError(
              message,
              'No active claude_authenticate flow',
            )
          } else {
            // Inject the manual code synchronously — must happen in stdin
            // message order so a subsequent claude_authenticate doesn't
            // replace the service before this code lands.
            if (message.request.subtype === 'claude_oauth_callback') {
              try {
                claudeOAuth.service.handleManualAuthCodeInput({
                  // @ts-ignore - recovered code
                  authorizationCode: message.request.authorizationCode,
                  // @ts-ignore - recovered code
                  state: message.request.state,
                })
              } catch (error) {
                sendControlResponseError(message, errorMessage(error))
                continue
              }
            }
            // Detach the await — the stdin reader is serial and blocking
            // here deadlocks claude_oauth_wait_for_completion: flow may
            // only resolve via a future claude_oauth_callback on stdin,
            // which can't be read while we're parked. Capture the binding;
            // claudeOAuth is nulled in flow's own .finally.
            const { flow } = claudeOAuth
            void flow.then(
              () => {
                const accountInfo = getAccountInformation()
                sendControlResponseSuccess(message, {
                  account: {
                    email: accountInfo?.email,
                    organization: accountInfo?.organization,
                    subscriptionType: accountInfo?.subscription,
                    tokenSource: accountInfo?.tokenSource,
                    apiKeySource: accountInfo?.apiKeySource,
                    apiProvider: getAPIProvider(),
                  },
                })
              },
              (error: unknown) =>
                sendControlResponseError(message, errorMessage(error)),
            )
          }
        } else if (message.request.subtype === 'mcp_clear_auth') {
          const serverName = message.request.serverName as string
          const currentAppState = getAppState()
          const config =
            // @ts-ignore - recovered code
            getMcpConfigByName(serverName) ??
            mcpClients.find(c => c.name === serverName)?.config ??
            currentAppState.mcp.clients.find(c => c.name === serverName)
              ?.config ??
            null
          if (!config) {
            sendControlResponseError(message, `Server not found: ${serverName}`)
          } else if (config.type !== 'sse' && config.type !== 'http') {
            sendControlResponseError(
              message,
              `Cannot clear auth for server type "${config.type}"`,
            )
          } else {
            // @ts-ignore - recovered code
            await revokeServerTokens(serverName, config)
            // @ts-ignore - recovered code
            const result = await reconnectMcpServerImpl(serverName, config)
            // @ts-ignore - recovered code
            setAppState(prev => ({
              ...prev,
              mcp: {
                ...prev.mcp,
                clients: prev.mcp.clients.map(c =>
                  c.name === serverName ? result.client : c,
                ),
                tools: [
                  ...reject(prev.mcp.tools, t => isToolOfServer(t, serverName)),
                  ...result.tools,
                ],
                commands: [
                  ...reject(prev.mcp.commands, c =>
                    // @ts-ignore - recovered code
                    commandBelongsToServer(c, serverName),
                  ),
                  ...result.commands,
                ],
                resources:
                  result.resources && result.resources.length > 0
                    ? {
                        ...prev.mcp.resources,
                        // @ts-ignore - recovered code
                        [serverName]: result.resources,
                      }
                    : omit(prev.mcp.resources, serverName),
              },
            }))
            sendControlResponseSuccess(message, {})
          }
        } else if (message.request.subtype === 'apply_flag_settings') {
          // Snapshot the current model before applying — we need to detect
          // model switches so we can inject breadcrumbs and notify listeners.
          const prevModel = getMainLoopModel()

          // Merge the provided settings into the in-memory flag settings
          const existing = getFlagSettingsInline() ?? {}
          const incoming = message.request.settings
          // Shallow-merge top-level keys; getSettingsForSource handles
          // the deep merge with file-based flag settings via mergeWith.
          // JSON serialization drops `undefined`, so callers use `null`
          // to signal "clear this key". Convert nulls to deletions so
          // SettingsSchema().safeParse() doesn't reject the whole object
          // (z.string().optional() accepts string | undefined, not null).
          // @ts-ignore - recovered code
          const merged = mergeFlagSettingsInline(
            existing as Record<string, unknown>,
            incoming as Record<string, unknown>,
          )
          setFlagSettingsInline(merged)
          // Route through notifyChange so fanOut() resets the settings cache
          // before listeners run. The subscriber at :392 calls
          // applySettingsChange for us. Pre-#20625 this was a direct
          // applySettingsChange() call that relied on its own internal reset —
          // now that the reset is centralized in fanOut, a direct call here
          // would read stale cached settings and silently drop the update.
          // Bonus: going through notifyChange also tells the other subscribers
          // (loadPluginHooks, sandbox-adapter) about the change, which the
          // previous direct call skipped.
          settingsChangeDetector.notifyChange('flagSettings')

          // If the incoming settings include a model change, update the
          // override so getMainLoopModel() reflects it. The override has
          // higher priority than the settings cascade in
          // getUserSpecifiedModelSetting(), so without this update,
          // getMainLoopModel() returns the stale override and the model
          // change is silently ignored (matching set_model at :2811).
          // @ts-ignore - recovered code
          if ('model' in incoming) {
            if (incoming.model != null) {
              setMainLoopModelOverride(String(incoming.model))
            } else {
              setMainLoopModelOverride(undefined)
            }
          }

          // Explicitly sync appState.effortValue when effortLevel is supplied via
          // apply_flag_settings (e.g. Web/Desktop effort menu). Relying solely on
          // prev.settings.effortLevel !== newSettings.effortLevel in applySettingsChange
          // skips updates when disk settings already held the requested level while
          // AppState held a different --effort startup value.
          // @ts-ignore - recovered code
          if ('effortLevel' in incoming) {
            // @ts-ignore - recovered code
            if (incoming.effortLevel === null) {
              clearStartupEffort()
              setAppState(prev => ({
                ...prev,
                effortValue: getEffortForModel(getMainLoopModel()),
              }))
            } else {
              // @ts-ignore - recovered code
              const parsedEffort = parseEffortValue(incoming.effortLevel)
              if (parsedEffort !== undefined) {
                setAppState(prev => ({ ...prev, effortValue: parsedEffort }))
              }
            }
          }

          // If the model changed, inject breadcrumbs so the model sees the
          // mid-conversation switch, and notify metadata listeners (CCR).
          const newModel = getMainLoopModel()
          if (newModel !== prevModel) {
            activeUserSpecifiedModel = newModel
            streamState.refresh()
            // @ts-ignore - recovered code
            const modelArg = incoming.model ? String(incoming.model) : 'default'
            notifySessionMetadataChanged({ model: newModel })
            injectModelSwitchBreadcrumbs(modelArg, newModel)
          }

          sendControlResponseSuccess(message)
        } else if (
          message.request.subtype === 'get_status' ||
          message.request.subtype === 'get_usage' ||
          message.request.subtype === 'get_session_cost' ||
          message.request.subtype === 'get_binary_version' ||
          message.request.subtype === 'file_suggestions' ||
          message.request.subtype === 'get_plan' ||
          message.request.subtype === 'export_conversation' ||
          message.request.subtype === 'get_memory_dialog' ||
          message.request.subtype === 'get_skills_dialog' ||
          message.request.subtype === 'get_sandbox_dialog' ||
          message.request.subtype === 'get_hooks_listing' ||
          message.request.subtype === 'list_permission_rules' ||
          message.request.subtype === 'get_workspace_diff' ||
          message.request.subtype === 'get_task_output' ||
          message.request.subtype === 'get_background_tasks' ||
          message.request.subtype === 'get_task_list'
        ) {
          // Answered off the input loop: /usage and /status fetch from the
          // network, git and the file index may be slow.
          const request = message.request as {
            subtype: string
            query?: unknown
            task_id?: unknown
            format?: unknown
          }
          void import('./hostControlRequests.js')
            .then((host): Promise<object> | object => {
              switch (request.subtype) {
                case 'get_status':
                  return host.buildStatusResponse(getAppState())
                case 'get_usage':
                  return host.buildUsageResponse()
                case 'get_session_cost':
                  return host.buildSessionCostResponse()
                case 'get_binary_version':
                  return host.buildBinaryVersionResponse()
                case 'file_suggestions':
                  if (typeof request.query !== 'string') {
                    throw new Error('file_suggestions: query must be a string')
                  }
                  return host.buildFileSuggestionsResponse(request.query)
                case 'get_plan':
                  return host.buildPlanResponse()
                case 'get_memory_dialog':
                  return host.buildMemoryDialogResponse(getAppState())
                case 'get_skills_dialog':
                  return host.buildSkillsDialogResponse(currentCommands)
                case 'get_sandbox_dialog':
                  return host.buildSandboxDialogResponse()
                case 'get_hooks_listing':
                  return host.buildHooksListingResponse(
                    getAppState(),
                    buildAllTools(getAppState()).map(tool => tool.name),
                  )
                case 'list_permission_rules':
                  return host.buildPermissionRulesResponse(getAppState())
                case 'get_workspace_diff':
                  return host.buildWorkspaceDiffResponse()
                case 'get_task_output':
                  if (typeof request.task_id !== 'string') {
                    throw new Error('get_task_output: task_id must be a string')
                  }
                  if (request.format !== undefined && request.format !== 'screen') {
                    throw new Error('get_task_output: format must be "screen" when given')
                  }
                  return host.buildTaskOutputResponse(getAppState(), request.task_id, request.format as 'screen' | undefined)
                case 'get_background_tasks':
                  return host.buildBackgroundTasksResponse(getAppState())
                case 'get_task_list':
                  return host.buildTaskListResponse()
                default:
                  return host.buildExportConversationResponse(
                    mutableMessages,
                    buildAllTools(getAppState()),
                  )
              }
            })
            .then(
              response =>
                sendControlResponseSuccess(message, response as Record<string, unknown>),
              error => sendControlResponseError(message, errorMessage(error)),
            )
        } else if (message.request.subtype === 'background_tasks') {
          const toolUseId = (message.request as { tool_use_id?: unknown }).tool_use_id
          const backgrounded =
            typeof toolUseId === 'string'
              ? backgroundTaskForToolUse(toolUseId, getAppState, setAppState)
              : (backgroundAll(getAppState, setAppState), undefined)
          // Like official 2.1.329, what the request changed is reported ahead of its response.
          for (const event of drainSdkOutput()) output.enqueue(event)
          sendControlResponseSuccess(message, backgrounded === undefined ? {} : { backgrounded })
        } else if (message.request.subtype === 'message_rated') {
          const request = message.request as {
            messageUuid?: unknown
            sentiment?: unknown
            surface?: unknown
            cleared?: unknown
          }
          if (
            typeof request.messageUuid !== 'string' ||
            (request.sentiment !== 'positive' && request.sentiment !== 'negative') ||
            (request.surface !== undefined &&
              request.surface !== 'tool_use' &&
              request.surface !== 'assistant_text') ||
            (request.cleared !== undefined && typeof request.cleared !== 'boolean')
          ) {
            sendControlResponseError(
              message,
              'message_rated: messageUuid must be a string, sentiment "positive" or "negative", surface "tool_use" or "assistant_text", and cleared a boolean',
            )
          } else {
            logEvent('tengu_message_rated', {
              sentiment: request.sentiment as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              surface: (request.surface ?? 'tool_use') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              cleared: request.cleared === true,
            })
            sendControlResponseSuccess(message, {})
          }
        } else if (message.request.subtype === 'submit_feedback') {
          // This build sends no feedback; say so instead of Unsupported so
          // the host can show it.
          sendControlResponseSuccess(message, {
            feedback_id: null,
            unavailable_reason: 'Feedback is not available in this build',
          })
        } else if (message.request.subtype === 'list_models') {
          sendControlResponseSuccess(message, { models: getModelInfos() })
        } else if (message.request.subtype === 'set_prompt_suggestions_paused') {
          promptSuggestionsPaused =
            (message.request as { paused?: unknown }).paused === true
          sendControlResponseSuccess(message)
        } else if (message.request.subtype === 'list_config') {
          try {
            const request = message.request as { scope?: unknown }
            const scope = normalizeConfigScope(request.scope)
            if (request.scope !== undefined && !scope) {
              sendControlResponseError(message, 'list_config: invalid scope')
            } else {
              const configContext = {
                getAppState,
                setAppState,
                options: {
                  mcpClients: [
                    ...getAppState().mcp.clients,
                    ...sdkClients,
                    ...dynamicMcpState.clients,
                  ],
                },
              }
              reloadRuntimeConfigIntoAppState(configContext)
              const getRawRows = () => getPrintConfigRows(configContext)
              const modConfig =
                options.modsSession?.runtime?.config ??
                createModConfig(getRawRows, async (_event, input, core) =>
                  core(input),
                )
              const rows = await listInteractiveConfig({
                modConfig,
                getRawRows,
                cwd: getCwd(),
                scope,
              })
              sendControlResponseSuccess(message, { rows, ...(scope && { scope }) })
            }
          } catch (error) {
            sendControlResponseError(message, errorMessage(error))
          }
        } else if (message.request.subtype === 'set_config') {
          const request = message.request as {
            key?: unknown
            value?: unknown
            unset?: unknown
            scope?: unknown
            entries?: unknown
          }
          const scope = normalizeConfigScope(request.scope)
          const hasBatch = Array.isArray(request.entries)
          const key = typeof request.key === 'string' ? request.key.trim() : ''
          if (request.scope !== undefined && !scope) {
            sendControlResponseError(message, 'set_config: invalid scope')
          } else if (!hasBatch && !key) {
            sendControlResponseError(message, 'set_config: key must be a non-empty string')
          } else {
            try {
              const configContext = {
                getAppState,
                setAppState,
                options: {
                  mcpClients: [
                    ...getAppState().mcp.clients,
                    ...sdkClients,
                    ...dynamicMcpState.clients,
                  ],
                },
              }
              reloadRuntimeConfigIntoAppState(configContext)
              const getRawRows = () => getPrintConfigRows(configContext)
              const modConfig =
                options.modsSession?.runtime?.config ??
                createModConfig(getRawRows, async (_event, input, core) =>
                  core(input),
                )
              if (hasBatch) {
                const rawEntries = request.entries as unknown[]
                const entries: ConfigBatchEntry[] = []
                let bad = false
                for (const raw of rawEntries) {
                  const obj = raw as { key?: unknown; value?: unknown; unset?: unknown } | null
                  const eKey = typeof obj?.key === 'string' ? obj.key.trim() : ''
                  if (!obj || !eKey) {
                    bad = true
                    break
                  }
                  entries.push({
                    key: eKey,
                    ...(obj.unset === true ? { unset: true } : { value: obj.value as ModConfigValue }),
                  })
                }
                if (bad || entries.length === 0) {
                  sendControlResponseError(message, 'set_config: entries must be a non-empty array with string keys')
                } else {
                  const result = await batchSetInteractiveConfig({
                    entries,
                    scope,
                    modConfig,
                    getRawRows,
                    cwd: getCwd(),
                    context: configContext,
                    origin: { kind: 'bridge' },
                  })
                  if ('error' in result) {
                    sendControlResponseError(message, result.error)
                  } else {
                    if (getInitialSettings().promptSuggestionEnabled === false) {
                      ;(
                        suggestionState as { abortController?: AbortController | null }
                      ).abortController?.abort()
                    }
                    sendControlResponseSuccess(message, {
                      applied: result.applied,
                      rows: result.rows,
                      ...(scope && { scope }),
                    })
                  }
                }
              } else {
                const result = await setInteractiveConfig({
                  key,
                  value: request.value as ModConfigValue,
                  unset: request.unset === true,
                  scope,
                  modConfig,
                  getRawRows,
                  cwd: getCwd(),
                  context: configContext,
                  origin: { kind: 'bridge' },
                })
                if ('error' in result) {
                  sendControlResponseError(message, result.error)
                } else {
                  if (getInitialSettings().promptSuggestionEnabled === false) {
                    ;(
                      suggestionState as { abortController?: AbortController | null }
                    ).abortController?.abort()
                  }
                  sendControlResponseSuccess(message, {
                    value: result.value,
                    rows: result.rows,
                    ...(scope && { scope }),
                  })
                }
              }
            } catch (error) {
              sendControlResponseError(message, errorMessage(error))
            }
          }
        } else if (message.request.subtype === 'sync_config') {
          reloadRuntimeConfigIntoAppState({ getAppState, setAppState })
          if (getInitialSettings().promptSuggestionEnabled === false) {
            ;(
              suggestionState as { abortController?: AbortController | null }
            ).abortController?.abort()
          }
          options.modsSession?.runtime?.config.refresh()
          sendControlResponseSuccess(message, {})
        } else if (message.request.subtype === 'reload_auth') {
          try {
            const request = message.request as {
              env?: Record<string, string | null>
              reset_model?: unknown
            }
            if (request.env && typeof request.env === 'object') {
              syncHostAuthEnv(request.env)
            }
            resetSettingsCache()
            resetGlobalConfigCache()
            applyConfigEnvironmentVariables()
            clearApiKeyHelperCache()
            clearCustomHeadersHelperCache()
            clearAwsCredentialsCache()
            clearGcpCredentialsCache()
            clearOAuthTokenCache()
            getClaudeAIOAuthTokens.cache.clear?.()
            getApiKeyFromConfigOrMacOSKeychain.cache.clear?.()
            getOpenAIAuthInfo.cache.clear?.()
            getChatGPTOAuthInfo.cache.clear?.()
            getOpenAIApiKey.cache.clear?.()
            clearGeminiAuthCaches()
            clearServedModelCatalogCache()
            if (request.reset_model === true) {
              setMainLoopModelOverride(undefined)
              activeUserSpecifiedModel = undefined
              clearStartupEffort()
              const cleaned = mergeFlagSettingsInline(
                (getFlagSettingsInline() ?? {}) as Record<string, unknown>,
                { model: null, effortLevel: null, autoCompactWindow: null },
              )
              setFlagSettingsInline(cleaned)
              settingsChangeDetector.notifyChange('flagSettings')
              delete process.env.CLAUDE_CODE_SUBAGENT_MODEL
              delete process.env.CLAUDE_CODE_SUBAGENT_EFFORT
              reloadRuntimeConfigIntoAppState({ getAppState, setAppState })
              const nextModel = getMainLoopModel()
              setAppState(prev => ({
                ...prev,
                mainLoopModel: nextModel,
                mainLoopModelForSession: null,
                effortValue: getEffortForModel(nextModel),
              }))
              streamState.refresh()
            } else {
              reloadRuntimeConfigIntoAppState({ getAppState, setAppState })
            }
            const accountInfo = getAccountInformation()
            sendControlResponseSuccess(message, {
              provider: getAPIProvider(),
              model: getMainLoopModel(),
              models: getModelInfos(),
              account: {
                email: accountInfo?.email,
                organization: accountInfo?.organization,
                subscriptionType: accountInfo?.subscription,
                tokenSource: accountInfo?.tokenSource,
                apiKeySource: accountInfo?.apiKeySource,
                apiProvider: getAPIProvider(),
              },
            })
          } catch (error) {
            sendControlResponseError(message, errorMessage(error))
          }
        } else if (message.request.subtype === 'apply_session_config') {
          try {
            const request = message.request as {
              settings_json?: unknown
              base_settings_path?: unknown
              channels?: unknown
              coordinator?: {
                append_system_prompt?: unknown
                subagent_model?: unknown
                subagent_effort?: unknown
              }
            }
            if (request.coordinator && typeof request.coordinator === 'object') {
              if ('append_system_prompt' in request.coordinator) {
                const raw = request.coordinator.append_system_prompt
                options.appendSystemPrompt =
                  typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
              }
              if ('subagent_model' in request.coordinator) {
                const raw = request.coordinator.subagent_model
                if (typeof raw === 'string' && raw.trim()) {
                  process.env.CLAUDE_CODE_SUBAGENT_MODEL = raw.trim()
                } else {
                  delete process.env.CLAUDE_CODE_SUBAGENT_MODEL
                }
              }
              if ('subagent_effort' in request.coordinator) {
                const raw = request.coordinator.subagent_effort
                if (typeof raw === 'string' && raw.trim()) {
                  process.env.CLAUDE_CODE_SUBAGENT_EFFORT = raw.trim()
                } else {
                  delete process.env.CLAUDE_CODE_SUBAGENT_EFFORT
                }
              }
            }
            const hasChannels = Array.isArray(request.channels)
            const hasSettings = 'settings_json' in request
            if (hasChannels) {
              const rawChannels = (request.channels as unknown[]).filter(
                (item): item is string => typeof item === 'string',
              )
              if (rawChannels.length > 0) {
                const { entries, bad } = parseChannelEntryStrings(rawChannels)
                if (bad.length > 0) {
                  throw new Error(`Invalid channel entries: ${bad.join(', ')}`)
                }
                setAllowedChannels(entries)
              } else {
                setAllowedChannels([])
              }
            }
            if (hasSettings) {
              if (
                typeof request.settings_json === 'string' &&
                request.settings_json.trim()
              ) {
                const trimmed = request.settings_json.trim()
                const tempPath = generateTempFilePath('claude-settings', '.json', {
                  contentHash: trimmed,
                })
                writeFileSync(tempPath, trimmed, 'utf8')
                setFlagSettingsPath(tempPath)
              } else {
                const basePath =
                  typeof request.base_settings_path === 'string' &&
                  request.base_settings_path
                    ? request.base_settings_path
                    : undefined
                setFlagSettingsPath(basePath)
              }
              const cleaned = mergeFlagSettingsInline(
                (getFlagSettingsInline() ?? {}) as Record<string, unknown>,
                {
                  enabledPlugins: null,
                  sessionMcpServers: null,
                  disableAllHooks: null,
                },
              )
              setFlagSettingsInline(cleaned)
              settingsChangeDetector.notifyChange('flagSettings')
            }
            if (hasSettings || hasChannels) {
              const r = await refreshActivePlugins(setAppState)
              const sdkAgents = currentAgents.filter(
                a => a.source === 'flagSettings',
              )
              currentAgents = [...r.agentDefinitions.allAgents, ...sdkAgents]
              await applyPluginMcpDiff()
              const seen = new Set<string>()
              const clients = [
                ...getAppState().mcp.clients,
                ...dynamicMcpState.clients,
              ].filter(c => {
                if (seen.has(c.name)) return false
                seen.add(c.name)
                return true
              })
              for (const client of clients) {
                if (client.config.type === 'sdk') continue
                const shouldDisable = isMcpServerDisabled(client.name)
                if (shouldDisable && client.type === 'connected') {
                  elicitationRegistered.delete(client.name)
                  await clearServerCache(client.name, client.config)
                  const disabled = {
                    name: client.name,
                    type: 'disabled' as const,
                    config: client.config,
                  }
                  setAppState(prev => ({
                    ...prev,
                    mcp: {
                      ...prev.mcp,
                      clients: prev.mcp.clients.map(c =>
                        c.name === client.name ? disabled : c,
                      ),
                      tools: reject(prev.mcp.tools, t =>
                        isToolOfServer(t, client.name),
                      ),
                      commands: reject(prev.mcp.commands, c =>
                        commandBelongsToServer(c, client.name),
                      ),
                      resources: omit(prev.mcp.resources, client.name),
                    },
                  }))
                  if (dynamicMcpState.clients.some(c => c.name === client.name)) {
                    dynamicMcpState = {
                      ...dynamicMcpState,
                      clients: dynamicMcpState.clients.map(c =>
                        c.name === client.name ? disabled : c,
                      ),
                      tools: dynamicMcpState.tools.filter(
                        t => !isToolOfServer(t, client.name),
                      ),
                    }
                  }
                } else if (!shouldDisable && client.type === 'disabled') {
                  await connectServerIntoAppState(client.name, client.config)
                }
              }
              let plugins: Array<{
                name: string
                path: string
                source: string
                version?: string
              }> = []
              const [cmdsR, pluginsR] = await Promise.allSettled([
                getCommands(cwd()),
                loadAllPluginsCacheOnly(),
              ])
              if (cmdsR.status === 'fulfilled') currentCommands = cmdsR.value
              else logError(cmdsR.reason)
              if (pluginsR.status === 'fulfilled') {
                plugins = pluginsR.value.enabled.map(p => ({
                  name: p.name,
                  path: p.path,
                  source: p.source,
                  ...(typeof p.manifest.version === 'string'
                    ? { version: p.manifest.version }
                    : {}),
                }))
              } else {
                logError(pluginsR.reason)
              }
              const describedCommands = options.modsSession
                ? await options.modsSession.commands
                    .describe(currentCommands)
                    .catch(error => {
                      logError(error)
                      return currentCommands
                    })
                : currentCommands
              sendControlResponseSuccess(message, {
                commands: toSdkSlashCommands(describedCommands),
                agents: currentAgents.map(a => ({
                  name: a.agentType,
                  description: a.whenToUse,
                  model: a.model,
                })),
                plugins,
                mcpServers: buildMcpServerStatuses(),
                error_count: r.error_count,
              })
            } else {
              sendControlResponseSuccess(message, {})
            }
          } catch (error) {
            sendControlResponseError(message, errorMessage(error))
          }
        } else if (message.request.subtype === 'rename_session') {
          const request = message.request as { title?: unknown; session_id?: unknown }
          const title = typeof request.title === 'string' ? request.title.trim() : ''
          if (!title) {
            sendControlResponseError(message, 'rename_session: title must be a non-empty string')
          } else if (
            typeof request.session_id === 'string' &&
            request.session_id !== getSessionId()
          ) {
            sendControlResponseError(
              message,
              'rename_session: this process has moved to another session',
            )
          } else {
            try {
              await saveCustomTitle(getSessionId() as UUID, title, getTranscriptPath())
              // No turn may be running to flush session_title_changed.
              for (const event of drainSdkOutput()) output.enqueue(event)
              sendControlResponseSuccess(message)
            } catch (error) {
              sendControlResponseError(message, errorMessage(error))
            }
          }
        } else if (message.request.subtype === 'get_settings') {
          const currentAppState = getAppState()
          const model = getMainLoopModel()
          const effort = resolveAppliedEffort(model, currentAppState.effortValue)
          sendControlResponseSuccess(message, {
            ...getSettingsWithSources(),
            applied: {
              model,
              // Numeric effort (ant-only) → null; SDK schema is string-level only.
              effort: typeof effort === 'string' ? effort : null,
              autoCompactWindow: getConfiguredAutoCompactWindow(model) ?? null,
            },
          })
        } else if (message.request.subtype === 'stop_task') {
          const { task_id: taskId } = message.request
          if (typeof taskId !== 'string') {
            sendControlResponseError(message, 'stop_task: task_id must be a string')
          } else {
            try {
              await stopTask(taskId, {
                source: 'user',
                getAppState,
                setAppState,
              })
              sendControlResponseSuccess(message, {})
            } catch (error) {
              // Like official: a task that is gone or already finished counts as stopped.
              if (
                error instanceof StopTaskError &&
                (error.code === 'not_found' ||
                  (error.code === 'not_running' &&
                    error.taskStatus !== undefined &&
                    isTerminalTaskStatus(error.taskStatus)))
              ) {
                sendControlResponseSuccess(message, {})
              } else {
                sendControlResponseError(message, errorMessage(error))
              }
            }
          }
        } else if (message.request.subtype === 'send_terminal_input') {
          // Fork-only: the host's user typing into a Terminal tool session.
          const parsed = hostTerminalInputSchema.safeParse(message.request)
          const task = parsed.success ? getAppState().tasks[parsed.data.task_id] : undefined
          if (!parsed.success) {
            sendControlResponseError(
              message,
              'send_terminal_input: task_id must be a non-empty string, with text (at most 4096 characters), a key, or enter: true',
            )
          } else if (!isTerminalTask(task) || task.status !== 'running') {
            sendControlResponseError(message, 'send_terminal_input: no running terminal with that task_id')
          } else {
            const { text, key, enter } = parsed.data
            void import('../tools/TerminalTool/TerminalTool.js')
              .then(terminal => terminal.sendTerminalInputFromHost(task.sessionId, { text, key, enter }, setAppState))
              .then(
                () => sendControlResponseSuccess(message, {}),
                error => sendControlResponseError(message, errorMessage(error)),
              )
          }
        } else if (message.request.subtype === 'codex_apps') {
          // Fork-only: the /plugin Codex apps list, for hosts without the Ink UI.
          const [{ getCodexAppsEligibility }, { buildCodexAppPluginProjections }, { getDisabledCodexAppConnectorIds }] =
            await Promise.all([
              import('../services/apps/auth.js'),
              import('../services/apps/pluginProjection.js'),
              import('../services/apps/preferences.js'),
            ])
          const eligibility = getCodexAppsEligibility()
          const disabled = getDisabledCodexAppConnectorIds()
          sendControlResponseSuccess(message, {
            eligible: eligibility.eligible,
            ...('reason' in eligibility && { reason: eligibility.reason }),
            apps: eligibility.eligible
              ? buildCodexAppPluginProjections(getAppState().mcp.tools).map(app => ({
                  connectorId: app.connectorId,
                  name: app.displayName,
                  mentionName: app.mentionName,
                  ...(app.description && { description: app.description }),
                  tools: app.toolNames.length,
                  enabled: !disabled.has(app.connectorId),
                }))
              : [],
          })
        } else if (message.request.subtype === 'set_codex_app_enabled') {
          const { connector_id: connectorId, enabled } = message.request
          if (typeof connectorId !== 'string' || !connectorId.trim() || typeof enabled !== 'boolean') {
            sendControlResponseError(message, 'set_codex_app_enabled: connector_id and enabled are required')
          } else {
            try {
              const { setCodexAppEnabled, refreshCodexAppToolExposure } = await import('../services/apps/preferences.js')
              setCodexAppEnabled(connectorId, enabled)
              setAppState(prev => ({ ...prev, mcp: { ...prev.mcp, tools: refreshCodexAppToolExposure(prev.mcp.tools) } }))
              sendControlResponseSuccess(message, {})
            } catch (error) {
              sendControlResponseError(message, errorMessage(error))
            }
          }
        } else if (message.request.subtype === 'send_task_message') {
          // Fork-only: typing into a viewed agent (REPL onAgentSubmit) for
          // hosts without the Ink UI.
          const { task_id: taskId, text, model, effort } = message.request
          if (typeof taskId !== 'string' || typeof text !== 'string' || !text.trim()) {
            sendControlResponseError(message, 'send_task_message: task_id and text must be non-empty strings')
          } else {
            const task = getAppState().tasks[taskId]
            // An agent from before a restart is gone from AppState; its transcript can still resume it.
            const fromTranscript =
              task === undefined &&
              /^[\w-]{1,100}$/.test(taskId) &&
              existsSync(getAgentTranscriptPath(asAgentId(taskId)))
            try {
              const delivery = fromTranscript
                ? 'resume'
                : deliverTaskMessage(isMainSessionTask(task) ? undefined : task, text, setAppState)
              if (delivery !== 'resume') {
                // A teammate's transcript is named by its own agent id, not its task id.
                const agentId = isInProcessTeammateTask(task) ? (task.identity.resumableAgentId ?? task.identity.agentId) : undefined
                sendControlResponseSuccess(message, { delivery, ...(agentId && { agent_id: agentId }) })
              } else {
                void import('../tools/AgentTool/resumeAgent.js')
                  .then(({ resumeAgentBackground }) =>
                    resumeAgentBackground({
                      agentId: taskId,
                      prompt: text,
                      fromUser: true,
                      toolUseContext: getModToolContext(),
                      canUseTool,
                      ...(typeof model === 'string' && model && { model }),
                      ...(typeof effort === 'string' && effort && { effort }),
                    }),
                  )
                  .then(
                    () => sendControlResponseSuccess(message, { delivery: 'resumed' }),
                    error => sendControlResponseError(message, `send_task_message: ${errorMessage(error)}`),
                  )
              }
            } catch (error) {
              sendControlResponseError(message, `send_task_message: ${errorMessage(error)}`)
            }
          }
        } else if (message.request.subtype === 'generate_session_title') {
          // Fire-and-forget so the Haiku call does not block the stdin loop
          // (which would delay processing of subsequent user messages /
          // interrupts for the duration of the API roundtrip).
          const { description, persist } = message.request
          // Reuse the live controller only if it has not already been aborted
          // (e.g. by interrupt()); an aborted signal would cause queryHaiku to
          // immediately throw APIUserAbortError → {title: null}.
          const titleSignal = (
            abortController && !abortController.signal.aborted
              ? abortController
              : createAbortController()
          ).signal
          void (async () => {
            try {
              // @ts-ignore - recovered code
              const title = await generateSessionTitle(description, titleSignal)
              if (title && persist) {
                try {
                  saveAiGeneratedTitle(getSessionId() as UUID, title)
                } catch (e) {
                  logError(e)
                }
              }
              sendControlResponseSuccess(message, { title })
            } catch (e) {
              // Unreachable in practice — generateSessionTitle wraps its
              // own body and returns null, saveAiGeneratedTitle is wrapped
              // above. Propagate (not swallow) so unexpected failures are
              // visible to the SDK caller (hostComms.ts catches and logs).
              sendControlResponseError(message, errorMessage(e))
            }
          })()
        } else if (message.request.subtype === 'side_question') {
          // Same fire-and-forget pattern as generate_session_title above —
          // the forked agent's API roundtrip must not block the stdin loop.
          //
          // The snapshot captured by stopHooks (for querySource === 'sdk')
          // holds the exact systemPrompt/userContext/systemContext/messages
          // sent on the last main-thread turn. Reusing them gives a byte-
          // identical prefix → prompt cache hit.
          //
          // Fallback (resume before first turn completes — no snapshot yet):
          // rebuild from scratch. buildSideQuestionFallbackParams mirrors
          // QueryEngine.ts:ask()'s system prompt assembly (including
          // --system-prompt / --append-system-prompt) so the rebuilt prefix
          // matches in the common case. May still miss the cache for
          // coordinator mode or memory-mechanics extras — acceptable, the
          // alternative is the side question failing entirely.
          const { question } = message.request
          void (async () => {
            try {
              const saved = getLastCacheSafeParams()
              const cacheSafeParams = saved
                ? {
                    ...saved,
                    // If the last turn was interrupted, the snapshot holds an
                    // already-aborted controller; createChildAbortController in
                    // createSubagentContext would propagate it and the fork
                    // would die before sending a request. The controller is
                    // not part of the cache key — swapping in a fresh one is
                    // safe. Same guard as generate_session_title above.
                    toolUseContext: {
                      ...saved.toolUseContext,
                      abortController: createAbortController(),
                    },
                  }
                : await buildSideQuestionFallbackParams({
                    tools: buildAllTools(getAppState()),
                    commands: currentCommands,
                    mcpClients: [
                      ...getAppState().mcp.clients,
                      ...sdkClients,
                      ...dynamicMcpState.clients,
                    ],
                    messages: mutableMessages,
                    readFileState,
                    getAppState,
                    setAppState,
                    customSystemPrompt: options.systemPrompt,
                    appendSystemPrompt: options.appendSystemPrompt,
                    thinkingConfig: options.thinkingConfig,
                    agents: options.modsSession?.runtime?.agents.projection({ activeAgents: currentAgents, allAgents: currentAgents }).activeAgents ?? currentAgents,
                    mods: options.modsSession?.runtime,
                  })
              const result = await runSideQuestion({
                // @ts-ignore - recovered code
                question,
                cacheSafeParams,
              })
              sendControlResponseSuccess(message, {
                response: result.response,
                synthetic: result.synthetic,
              })
            } catch (e) {
              sendControlResponseError(message, errorMessage(e))
            }
          })()
        } else if (
          (feature('PROACTIVE') || feature('KAIROS')) &&
          (message.request as { subtype: string }).subtype === 'set_proactive'
        ) {
          const req = message.request as unknown as {
            subtype: string
            enabled: boolean
          }
          if (req.enabled) {
            if (!proactiveModule!.isProactiveActive()) {
              proactiveModule!.activateProactive('command')
              scheduleProactiveTick!()
            }
          } else {
            proactiveModule!.deactivateProactive()
          }
          sendControlResponseSuccess(message)
        } else if (message.request.subtype === 'remote_control') {
          if (message.request.enabled) {
            if (bridgeHandle) {
              // Already connected
              sendControlResponseSuccess(message, {
                session_url: getRemoteSessionUrl(
                  bridgeHandle.bridgeSessionId,
                  bridgeHandle.sessionIngressUrl,
                ),
                connect_url: buildBridgeConnectUrl(
                  bridgeHandle.environmentId,
                  bridgeHandle.sessionIngressUrl,
                ),
                environment_id: bridgeHandle.environmentId,
              })
            } else {
              // initReplBridge surfaces gate-failure reasons via
              // onStateChange('failed', detail) before returning null.
              // Capture so the control-response error is actionable
              // ("/login", "disabled by your organization's policy", etc.)
              // instead of a generic "initialization failed".
              let bridgeFailureDetail: string | undefined
              try {
                const { initReplBridge } = await import(
                  'src/bridge/initReplBridge.js'
                )
                const handle = await initReplBridge({
                  onInboundMessage(msg) {
                    void (async () => {
                      const fields = extractInboundMessageFields(msg)
                      if (!fields) return
                      const value = await resolveAndPrepend(msg, fields.content)
                      await enqueueInboundMessage({
                        value, mode: 'prompt', uuid: fields.uuid,
                        skipSlashCommands: true, bridgeOrigin: fields.origin.kind === 'bridge',
                      }, fields.origin, {
                        signal: inboundController.signal,
                        enqueue: command => { enqueue(command); void run() },
                      })
                    })().catch(logError)
                  },
                  onPermissionResponse(response) {
                    // Forward bridge permission responses into the
                    // stdin processing loop so they resolve pending
                    // permission requests from the SDK consumer.
                    structuredIO.injectControlResponse(response)
                  },
                  onInterrupt() {
                    abortController?.abort()
                  },
                  onSetModel(model) {
                    const resolved =
                      model === 'default' ? getDefaultMainLoopModel() : model
                    activeUserSpecifiedModel = resolved
                    setMainLoopModelOverride(resolved)
                    streamState.refresh()
                  },
                  onSetMaxThinkingTokens(maxTokens) {
                    options.thinkingConfig = applyThinkingRequest(
                      options.thinkingConfig,
                      spawnThinkingConfig,
                      maxTokens,
                      sessionThinkingDisplay,
                    )
                  },
                  onStateChange(state, detail) {
                    if (state === 'failed') {
                      bridgeFailureDetail = detail
                    }
                    logForDebugging(
                      `[bridge:sdk] State change: ${state}${detail ? ` — ${detail}` : ''}`,
                    )
                    output.enqueue({
                      type: 'system' as StdoutMessage['type'],
                      subtype: 'bridge_state' as string,
                      state,
                      detail,
                      uuid: randomUUID(),
                      session_id: getSessionId(),
                    } as StdoutMessage)
                  },
                  initialMessages:
                    mutableMessages.length > 0 ? mutableMessages : undefined,
                })
                if (!handle) {
                  sendControlResponseError(
                    message,
                    bridgeFailureDetail ??
                      'Remote Control initialization failed',
                  )
                } else {
                  bridgeHandle = handle
                  bridgeLastForwardedIndex = mutableMessages.length
                  // Forward permission requests to the bridge
                  structuredIO.setOnControlRequestSent(request => {
                    handle.sendControlRequest(request)
                  })
                  // Cancel stale bridge permission prompts when the SDK
                  // consumer resolves a can_use_tool request first.
                  structuredIO.setOnControlRequestResolved(requestId => {
                    handle.sendControlCancelRequest(requestId)
                  })
                  sendControlResponseSuccess(message, {
                    session_url: getRemoteSessionUrl(
                      handle.bridgeSessionId,
                      handle.sessionIngressUrl,
                    ),
                    connect_url: buildBridgeConnectUrl(
                      handle.environmentId,
                      handle.sessionIngressUrl,
                    ),
                    environment_id: handle.environmentId,
                  })
                }
              } catch (err) {
                sendControlResponseError(message, errorMessage(err))
              }
            }
          } else {
            // Disable
            if (bridgeHandle) {
              structuredIO.setOnControlRequestSent(undefined)
              structuredIO.setOnControlRequestResolved(undefined)
              await bridgeHandle.teardown()
              bridgeHandle = null
            }
            sendControlResponseSuccess(message)
          }
        } else {
          // Unknown control request subtype — send an error response so
          // the caller doesn't hang waiting for a reply that never comes.
          sendControlResponseError(
            message,
            `Unsupported control request subtype: ${(message.request as { subtype: string }).subtype}`,
            'unsupported_request',
          )
        }
        continue
      } else if (message.type === 'control_cancel_request') {
        managedSSHControl.cancel(message.request_id)
        remoteUIControl.cancel(message.request_id)
        continue
      } else if (message.type === 'control_response') {
        // Replay control_response messages when replay mode is enabled
        if (options.replayUserMessages) {
          output.enqueue(message)
        }
        continue
      } else if (message.type === 'keep_alive') {
        // Silently ignore keep-alive messages
        continue
      } else if (message.type === 'update_environment_variables') {
        // Handled in structuredIO.ts, but TypeScript needs the type guard
        continue
      } else if (message.type === 'assistant' || message.type === 'system') {
        // History replay from bridge: inject into mutableMessages as
        // conversation context so the model sees prior turns.
        const internalMsgs = toInternalMessages([message])
        mutableMessages.push(...internalMsgs)
        // Echo assistant messages back so CCR displays them
        if (message.type === 'assistant' && options.replayUserMessages) {
          output.enqueue(message)
        }
        continue
      }
      // After handling control, keep-alive, env-var, assistant, and system
      // messages above, only user messages should remain.
      if (message.type !== 'user') {
        continue
      }

      // First prompt message implicitly initializes if not already done.
      initialized = true

      // Check for duplicate user message - skip if already processed
      if (message.uuid) {
        const sessionId = getSessionId() as UUID
        const existsInSession = await doesMessageExistInSession(
          sessionId,
          // @ts-ignore - recovered code
          message.uuid,
        )

        // Check both historical duplicates (from file) and runtime duplicates (this session)
        // @ts-ignore - recovered code
        if (existsInSession || receivedMessageUuids.has(message.uuid)) {
          logForDebugging(`Skipping duplicate user message: ${message.uuid}`)
          // Send acknowledgment for duplicate message if replay mode is enabled
          if (options.replayUserMessages) {
            logForDebugging(
              `Sending acknowledgment for duplicate user message: ${message.uuid}`,
            )
            output.enqueue({
              type: 'user',
              message: message.message,
              session_id: sessionId,
              parent_tool_use_id: null,
              uuid: message.uuid,
              timestamp: message.timestamp,
              isReplay: true,
            } as SDKUserMessageReplay)
          }
          // Historical dup = transcript already has this turn's output, so it
          // ran but its lifecycle was never closed (interrupted before ack).
          // Runtime dups don't need this — the original enqueue path closes them.
          if (existsInSession) {
            notifyCommandLifecycle(message.uuid, 'completed')
          }
          // Don't enqueue duplicate messages for execution
          continue
        }

        // Track this UUID to prevent runtime duplicates
        // @ts-ignore - recovered code
        trackReceivedMessageUuid(message.uuid)
      }

      const remoteFields = structuredIO instanceof RemoteIO ? extractInboundMessageFields(message) : undefined
      if (structuredIO instanceof RemoteIO && !remoteFields) continue
      // Official 2.1.329: content that is neither a string nor an array is
      // dropped, and null or absent content is an empty prompt.
      // @ts-ignore - recovered code
      const inboundContent = remoteFields?.content ?? message.message.content ?? ''
      if (typeof inboundContent !== 'string' && !Array.isArray(inboundContent)) {
        logForDebugging(`Dropping user message with ${typeof inboundContent} content`, { level: 'warn' })
        continue
      }
      const inboundCommand: QueuedCommand = {
        mode: 'prompt',
        // file_attachments rides the protobuf catchall from the web composer.
        // Same-ref no-op when absent (no 'file_attachments' key).
        value: await resolveAndPrepend(message, inboundContent),
        // @ts-ignore - recovered code
        uuid: message.uuid,
        priority: message.priority,
      }
      if (structuredIO instanceof RemoteIO) {
        let admitted = false
        await enqueueInboundMessage(inboundCommand, remoteFields!.origin, {
          signal: inboundController.signal,
          enqueue: command => { admitted = true; enqueue(command) },
        })
        if (!admitted) continue
      } else {
        // Local SDK/stdin is prompt.submit, not an inbound session.receive.
        enqueue(inboundCommand)
      }
      // Increment prompt count for attribution tracking and save snapshot
      // The snapshot persists promptCount so it survives compaction
      if (feature('COMMIT_ATTRIBUTION')) {
        setAppState(prev => ({
          ...prev,
          attribution: incrementPromptCount(prev.attribution, snapshot => {
            void recordAttributionSnapshot(snapshot).catch(error => {
              logForDebugging(`Attribution: Failed to save snapshot: ${error}`)
            })
          }),
        }))
      }
      void run()
    }
    await pendingModelSwitches
    inputClosed = true
    await remoteUIControl.settle()
    inboundController.abort()
    clearPeerWake()
    managedSSHControl.shutdown()
    await remoteUIControl.dispose()
    shellAbortController?.abort('session-closed')
    cronScheduler?.stop()
    if (!running && !shellCommandRunning && !teamPollActive) {
      // If a push-suggestion is in-flight, wait for it to emit before closing
      // the output stream (5 s safety timeout to prevent hanging).
      if (suggestionState.inflightPromise) {
        await Promise.race([suggestionState.inflightPromise, sleep(5000)])
      }
      suggestionState.abortController?.abort()
      suggestionState.abortController = null
      await options.modsSession?.runtime?.settleTurns()
      if (running || peek(isDrainableMainThreadCommand) !== undefined) return
      await finalizePendingAsyncHooks()
      unsubscribeSkillChanges()
      unsubscribeAuthStatus?.()
      sendNow.dispose()
      unsubscribeCommandQueue()
      unregisterCommandQueueCleanup()
      statusListeners.delete(rateLimitListener)
      await finishOutput()
    }
  })()

  // Like official: a call that a PreToolUse hook deferred runs on resume, and
  // the model is then asked to go on, with or without a prompt of the user's.
  if (deferredToolUse) {
    logForDebugging(
      `[print.ts] Auto-resuming deferred tool: ${deferredToolUse.toolName} (${deferredToolUse.toolUseID})`,
    )
    enqueue({
      mode: 'prompt',
      value: 'Continue from where you left off.',
      uuid: randomUUID(),
      isMeta: true,
    })
    void run()
  }

  // The live permission getter may admit held messages before the wake
  // callback is installed. Drain them once all streaming state is initialized.
  if (
    udsMessagingModule &&
    !inputClosed &&
    peek(isDrainableMainThreadCommand)
  ) {
    void run()
  }

  return output
}

/**
 * Creates a CanUseToolFn that incorporates a custom permission prompt tool.
 * This function converts the permissionPromptTool into a CanUseToolFn that can be used in ask.tsx
 */
export function createCanUseToolWithPermissionPrompt(
  permissionPromptTool: PermissionPromptTool,
): CanUseToolFn {
  const canUseTool: CanUseToolFn = async (
    tool,
    input,
    toolUseContext,
    assistantMessage,
    toolUseId,
    forceDecision,
  ) => {
    const mainPermissionResult =
      forceDecision ??
      (await hasPermissionsToUseTool(
        tool,
        input,
        toolUseContext,
        assistantMessage,
        toolUseId,
      ))

    // If the tool is allowed or denied, return the result
    if (
      mainPermissionResult.behavior === 'allow' ||
      mainPermissionResult.behavior === 'deny'
    ) {
      return mainPermissionResult
    }

    // The host knows Edit and Write, not patches: ask file by file.
    if (tool.name === APPLY_PATCH_TOOL_NAME && !isApplyPatchRule(mainPermissionResult)) {
      // A hook's ask holds for every file; rules and the mode must not allow it.
      const hookAsk = mainPermissionResult.decisionReason?.type === 'hook' ? mainPermissionResult : undefined
      const perFile = await askApplyPatchPerFile(
        input,
        toolUseContext.options.tools,
        (fileTool, fileInput) =>
          canUseTool(fileTool, fileInput, toolUseContext, assistantMessage, toolUseId, hookAsk),
      )
      if (perFile) return perFile
    }

    const hookDecision = await runPrintPermissionRequestHooks(
      tool,
      input,
      toolUseContext,
      toolUseId,
      mainPermissionResult,
    )
    if (hookDecision) return hookDecision

    // Race the permission prompt tool against the abort signal.
    //
    // Why we need this: The permission prompt tool may block indefinitely waiting
    // for user input (e.g., via stdin or a UI dialog). If the user triggers an
    // interrupt (Ctrl+C), we need to detect it even while the tool is blocked.
    // Without this race, the abort check would only run AFTER the tool completes,
    // which may never happen if the tool is waiting for input that will never come.
    //
    // The second check (combinedSignal.aborted) handles a race condition where
    // abort fires after Promise.race resolves but before we reach this check.
    const { signal: combinedSignal, cleanup: cleanupAbortListener } =
      createCombinedAbortSignal(toolUseContext.abortController.signal)

    // Check if already aborted before starting the race
    if (combinedSignal.aborted) {
      cleanupAbortListener()
      return {
        behavior: 'deny',
        message: 'Permission prompt was aborted.',
        decisionReason: {
          type: 'permissionPromptTool' as const,
          permissionPromptToolName: tool.name,
          toolResult: undefined,
        },
      }
    }

    const abortPromise = new Promise<'aborted'>(resolve => {
      combinedSignal.addEventListener('abort', () => resolve('aborted'), {
        once: true,
      })
    })

    const toolCallPromise = permissionPromptTool.call(
      {
        tool_name: tool.name,
        input,
        tool_use_id: toolUseId,
      },
      toolUseContext,
      canUseTool,
      assistantMessage,
    )

    const raceResult = await Promise.race([toolCallPromise, abortPromise])
    cleanupAbortListener()

    if (raceResult === 'aborted' || combinedSignal.aborted) {
      return {
        behavior: 'deny',
        message: 'Permission prompt was aborted.',
        decisionReason: {
          type: 'permissionPromptTool' as const,
          permissionPromptToolName: tool.name,
          toolResult: undefined,
        },
      }
    }

    // TypeScript narrowing: after the abort check, raceResult must be ToolResult
    const result = raceResult as Awaited<typeof toolCallPromise>

    const permissionToolResultBlockParam =
      permissionPromptTool.mapToolResultToToolResultBlockParam(result.data, '1')
    if (
      !permissionToolResultBlockParam.content ||
      !Array.isArray(permissionToolResultBlockParam.content) ||
      !permissionToolResultBlockParam.content[0] ||
      permissionToolResultBlockParam.content[0].type !== 'text' ||
      typeof permissionToolResultBlockParam.content[0].text !== 'string'
    ) {
      throw new Error(
        'Permission prompt tool returned an invalid result. Expected a single text block param with type="text" and a string text value.',
      )
    }
    return permissionPromptToolResultToPermissionDecision(
      permissionToolOutputSchema().parse(
        safeParseJSON(permissionToolResultBlockParam.content[0].text),
      ),
      permissionPromptTool,
      input,
      toolUseContext,
    )
  }
  return canUseTool
}

// PermissionRequest hooks answer a --print prompt before it is rejected or
// handed to --permission-prompt-tool (official 2.1.268). A prompt that needs
// a real user skips them, as in the SDK host path.
function runPrintPermissionRequestHooks(
  tool: Tool,
  input: Record<string, unknown>,
  toolUseContext: ToolUseContext,
  toolUseId: string,
  decision: PermissionDecision,
): Promise<PermissionDecision | null> {
  if (
    decision.behavior !== 'ask' ||
    requiresExplicitUserApproval(decision.decisionReason)
  ) {
    return Promise.resolve(null)
  }
  return runPermissionRequestHooksForHeadlessAgent(
    tool,
    input,
    toolUseId,
    toolUseContext,
    toolUseContext.getAppState().toolPermissionContext.mode,
    decision.suggestions,
  )
}

// Exported for testing — regression: this used to crash at construction when
// getMcpTools() was empty (before per-server connects populated appState).
export function getCanUseToolFn(
  permissionPromptToolName: string | undefined,
  structuredIO: StructuredIO,
  getMcpTools: () => Tool[],
  onPermissionPrompt?: (details: RequiresActionDetails) => void,
): CanUseToolFn {
  if (permissionPromptToolName === 'stdio') {
    return structuredIO.createCanUseTool(onPermissionPrompt)
  }
  if (!permissionPromptToolName) {
    return async (
      tool,
      input,
      toolUseContext,
      assistantMessage,
      toolUseId,
      forceDecision,
    ) => {
      const decision =
        forceDecision ??
        (await hasPermissionsToUseTool(
          tool,
          input,
          toolUseContext,
          assistantMessage,
          toolUseId,
        ))
      const hooked =
        decision.behavior === 'ask'
          ? ((await runPrintPermissionRequestHooks(
              tool,
              input,
              toolUseContext,
              toolUseId,
              decision,
            )) ?? decision)
          : decision
      const final =
        hooked.behavior === 'ask'
          ? withXargsDirectExecutionHint(
              hooked,
              tool,
              input,
              toolUseContext.getAppState().toolPermissionContext,
            )
          : hooked
      // No prompt can be shown here, so an unanswered ask is refused too.
      structuredIO.emitPermissionDenied(
        tool.name,
        toolUseId,
        toolUseContext.agentId,
        final,
      )
      return final
    }
  }
  // Lazy lookup: MCP connects are per-server incremental in print mode, so
  // the tool may not be in appState yet at init time. Resolve on first call
  // (first permission prompt), by which point connects have had time to finish.
  let resolved: CanUseToolFn | null = null
  return async (
    tool,
    input,
    toolUseContext,
    assistantMessage,
    toolUseId,
    forceDecision,
  ) => {
    if (!resolved) {
      const mcpTools = getMcpTools()
      const permissionPromptTool = mcpTools.find(t =>
        toolMatchesName(t, permissionPromptToolName),
      ) as PermissionPromptTool | undefined
      if (!permissionPromptTool) {
        const error = `Error: MCP tool ${permissionPromptToolName} (passed via --permission-prompt-tool) not found. Available MCP tools: ${mcpTools.map(t => t.name).join(', ') || 'none'}`
        process.stderr.write(`${error}\n`)
        gracefulShutdownSync(1)
        throw new Error(error)
      }
      if (!permissionPromptTool.inputJSONSchema) {
        const error = `Error: tool ${permissionPromptToolName} (passed via --permission-prompt-tool) must be an MCP tool`
        process.stderr.write(`${error}\n`)
        gracefulShutdownSync(1)
        throw new Error(error)
      }
      resolved = createCanUseToolWithPermissionPrompt(permissionPromptTool)
    }
    return resolved(
      tool,
      input,
      toolUseContext,
      assistantMessage,
      toolUseId,
      forceDecision,
    )
  }
}

async function handleInitializeRequest(
  request: SDKControlInitializeRequest,
  requestId: string,
  initialized: boolean,
  output: Stream<StdoutMessage>,
  commands: Command[],
  modelInfos: ModelInfo[],
  structuredIO: StructuredIO,
  enableAuthStatus: boolean,
  options: {
    systemPrompt: string | undefined
    appendSystemPrompt: string | undefined
    agent?: string | undefined
    userSpecifiedModel?: string | undefined
    [key: string]: unknown
  },
  agents: AgentDefinition[],
  getAppState: () => AppState,
  getCapabilities: () => Promise<string[]>,
  describeCommands?: (commands: Command[]) => Promise<Command[]>,
): Promise<void> {
  if (!initialized) {
    // Apply systemPrompt/appendSystemPrompt from stdin to avoid ARG_MAX limits
    if (request.systemPrompt !== undefined) {
      options.systemPrompt = normalizeSdkSystemPrompt(request.systemPrompt)
    }
    if (request.appendSystemPrompt !== undefined) {
      // @ts-ignore - recovered code
      options.appendSystemPrompt = request.appendSystemPrompt
    }
    if (request.promptSuggestions !== undefined) {
      options.promptSuggestions = request.promptSuggestions
    }

    // Merge agents from stdin to avoid ARG_MAX limits
    if (request.agents) {
      const stdinAgents = parseAgentsFromJson(request.agents, 'flagSettings')
      agents.push(...stdinAgents)
    }

    // Re-evaluate main thread agent after SDK agents are merged
    // This allows --agent to reference agents defined via SDK
    if (options.agent) {
      // If main.tsx already found this agent (filesystem-defined), it already
      // applied systemPrompt/model/initialPrompt. Skip to avoid double-apply.
      const alreadyResolved = getMainThreadAgentType() === options.agent
      const mainThreadAgent = agents.find(a => a.agentType === options.agent)
      if (mainThreadAgent && !alreadyResolved) {
        // Update the main thread agent type in bootstrap state
        setMainThreadAgentType(mainThreadAgent.agentType)

        // Apply the agent's system prompt if user hasn't specified a custom one
        // SDK agents are always custom agents (not built-in), so getSystemPrompt() takes no args
        if (!options.systemPrompt && !isBuiltInAgent(mainThreadAgent)) {
          const agentSystemPrompt = mainThreadAgent.getSystemPrompt()
          if (agentSystemPrompt) {
            options.systemPrompt = agentSystemPrompt
          }
        }

        // Apply the agent's model if user didn't specify one and agent has a model
        if (
          !options.userSpecifiedModel &&
          mainThreadAgent.model &&
          mainThreadAgent.model !== 'inherit'
        ) {
          const agentModel = parseUserSpecifiedModel(mainThreadAgent.model)
          setMainLoopModelOverride(agentModel)
        }

        // SDK-defined agents arrive via init, so main.tsx's lookup missed them.
        if (mainThreadAgent.initialPrompt) {
          structuredIO.prependUserMessage(mainThreadAgent.initialPrompt)
        }
      } else if (mainThreadAgent?.initialPrompt) {
        // Filesystem-defined agent (alreadyResolved by main.tsx). main.tsx
        // handles initialPrompt for the string inputPrompt case, but when
        // inputPrompt is an AsyncIterable (SDK stream-json), it can't
        // concatenate — fall back to prependUserMessage here.
        structuredIO.prependUserMessage(mainThreadAgent.initialPrompt)
      }
    }

  }

  const settings = getSettings_DEPRECATED()
  const outputStyle = settings?.outputStyle || DEFAULT_OUTPUT_STYLE_NAME
  const availableOutputStyles = await getAllOutputStyles(getCwd())

  // Get account information
  const accountInfo = getAccountInformation()
  const chatGPTAccount = getChatGPTAccountInformation()
  if (!initialized && request.hooks) {
    const hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {}
    for (const [event, matchers] of Object.entries(request.hooks)) {
      // @ts-ignore - recovered code
      hooks[event as HookEvent] = matchers.map(matcher => {
        const callbacks = matcher.hookCallbackIds.map(callbackId => {
          return structuredIO.createHookCallback(
            callbackId,
            matcher.timeout,
            matcher.onFailure,
          )
        })
        return {
          matcher: matcher.matcher,
          hooks: callbacks,
        }
      })
    }
    registerHookCallbacks(hooks)
  }
  if (!initialized && request.jsonSchema) {
    // @ts-ignore - recovered code
    setInitJsonSchema(request.jsonSchema)
  }
  const capabilities = await getCapabilities()
  logForDebugging(`[ModsUI] initialize capabilities=${capabilities.join(',') || 'none'}`)
  const pluginsApplied = getInitializePluginsApplied(request.plugins, getInlinePlugins(), getInlinePluginsNoMcp())
  const launchReceipts = getInitializeLaunchReceipts(request, !initialized)
  const initResponse: SDKControlInitializeResponse = {
    ...(pluginsApplied === undefined ? {} : { plugins_applied: pluginsApplied }),
    ...launchReceipts,
    ...(capabilities.length ? { capabilities } : {}),
    hook_on_failure_supported: true,
    // Mods' own commands join the list once they have loaded, as official 2.1.318 lists them.
    commands: toSdkSlashCommands(describeCommands ? await describeCommands(commands) : commands),
    agents: [...agents]
      .sort((a, b) => a.agentType.localeCompare(b.agentType))
      .map(agent => ({
        name: agent.agentType,
        description: agent.whenToUse,
        model: agent.model,
      })),
    // @ts-ignore - recovered code
    output_style: outputStyle,
    available_output_styles: Object.keys(availableOutputStyles),
    models: modelInfos,
    account: chatGPTAccount
      ? {
          email: chatGPTAccount.email,
          organization: chatGPTAccount.organization,
          subscriptionType: chatGPTAccount.subscription,
        }
      : {
          email: accountInfo?.email,
          organization: accountInfo?.organization,
          subscriptionType: accountInfo?.subscription,
          tokenSource: accountInfo?.tokenSource,
          apiKeySource: accountInfo?.apiKeySource,
          // getAccountInformation() returns undefined under 3P providers, so the
          // other fields are all absent. apiProvider disambiguates "not logged
          // in" (firstParty + tokenSource:none) from "3P, login not applicable".
          apiProvider: getAPIProvider(),
        },
    pid: process.pid,
    claude_code_version: MACRO.VERSION,
    current_permission_mode: getAppState().toolPermissionContext.mode,
    user_output_styles_dir: join(getClaudeConfigHomeDir(), 'output-styles'),
    analytics_disabled: isAnalyticsDisabled(),
    // This build answers a host's submit_feedback without sending a report.
    feedback_mode: { kind: 'disabled' },
  }

  initResponse.fast_mode_state = getFastModeState(
    options.userSpecifiedModel ?? null,
    getAppState().fastMode,
  )
  const fastModeDisabledReason = getFastModeDisabledReason()
  if (fastModeDisabledReason !== null) {
    initResponse.fast_mode_disabled_reason = fastModeDisabledReason
  }
  initResponse.session_state = getSessionState()

  output.enqueue({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: requestId,
      response: initResponse,
    },
  })

  // After the initialize message, check the auth status-
  // This will get notified of changes, but we also want to send the
  // initial state.
  if (enableAuthStatus) {
    const authStatusManager = AwsAuthStatusManager.getInstance()
    const status = authStatusManager.getStatus()
    if (status) {
      output.enqueue({
        type: 'auth_status',
        isAuthenticating: status.isAuthenticating,
        output: status.output,
        error: status.error,
        uuid: randomUUID(),
        session_id: getSessionId(),
      })
    }
  }
}

async function handleRewindFiles(
  userMessageId: UUID,
  appState: AppState,
  setAppState: (updater: (prev: AppState) => AppState) => void,
  dryRun: boolean,
): Promise<RewindFilesResult> {
  if (!fileHistoryEnabled()) {
    return { canRewind: false, error: 'File rewinding is not enabled.' }
  }
  if (!fileHistoryCanRestore(appState.fileHistory, userMessageId)) {
    return {
      canRewind: false,
      error: 'No file checkpoint found for this message.',
    }
  }

  if (dryRun) {
    const diffStats = await fileHistoryGetDiffStats(
      appState.fileHistory,
      userMessageId,
    )
    return {
      canRewind: true,
      filesChanged: diffStats?.filesChanged,
      insertions: diffStats?.insertions,
      deletions: diffStats?.deletions,
    }
  }

  let rewound
  try {
    rewound = await fileHistoryRewind(
      updater =>
        setAppState(prev => ({
          ...prev,
          fileHistory: updater(prev.fileHistory),
        })),
      userMessageId,
    )
  } catch (error) {
    return {
      canRewind: false,
      error: `Failed to rewind: ${errorMessage(error)}`,
    }
  }

  return { canRewind: true, skippedLinks: rewound?.skippedLinks }
}

function handleSetPermissionMode(
  request: { mode: InternalPermissionMode },
  requestId: string,
  toolPermissionContext: ToolPermissionContext,
  output: Stream<StdoutMessage>,
): ToolPermissionContext {
  request = {
    ...request,
    mode: normalizePermissionModeAlias(request.mode) as InternalPermissionMode,
  }
  if (!(PERMISSION_MODES as readonly string[]).includes(request.mode)) {
    output.enqueue({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: requestId,
        error: `Cannot set permission mode: must be one of ${[...PERMISSION_MODES].sort().join(', ')}`,
        error_code: 'invalid_mode',
      },
    })
    return toolPermissionContext
  }
  // Check if trying to switch to bypassPermissions mode
  if (request.mode === 'bypassPermissions') {
    if (isBypassPermissionsModeDisabled()) {
      output.enqueue({
        type: 'control_response',
        response: {
          subtype: 'error',
          request_id: requestId,
          error:
            'Cannot set permission mode to bypassPermissions because it is disabled by settings or configuration',
          error_code: 'bypass_disabled',
        },
      })
      return toolPermissionContext
    }
    if (!toolPermissionContext.isBypassPermissionsModeAvailable) {
      output.enqueue({
        type: 'control_response',
        response: {
          subtype: 'error',
          request_id: requestId,
          error:
            'Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions',
          error_code: 'bypass_not_launched',
        },
      })
      return toolPermissionContext
    }
  }

  // Check if trying to switch to auto mode without the classifier gate
  if (
    feature('TRANSCRIPT_CLASSIFIER') &&
    request.mode === 'auto' &&
    !isAutoModeGateEnabled()
  ) {
    const reason = getAutoModeUnavailableReason()
    output.enqueue({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: requestId,
        error: reason
          ? `Cannot set permission mode to auto: ${getAutoModeUnavailableNotification(reason)}`
          : 'Cannot set permission mode to auto',
        error_code:
          reason === 'settings'
            ? 'auto_mode_settings'
            : reason === 'circuit-breaker'
              ? 'auto_mode_circuit_breaker'
              : reason === 'model'
                ? 'auto_mode_model'
                : 'auto_mode_unavailable',
      },
    })
    return toolPermissionContext
  }

  let next: ToolPermissionContext
  try {
    next = transitionPermissionMode(
      toolPermissionContext.mode,
      request.mode,
      toolPermissionContext,
    )
  } catch (error) {
    output.enqueue({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: requestId,
        error: errorMessage(error),
      },
    })
    return toolPermissionContext
  }

  output.enqueue({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: requestId,
      response: {
        mode: request.mode,
      },
    },
  })

  logPermissionModeChange('sdk', toolPermissionContext.mode, request.mode, 'set_permission_mode')
  return { ...next, mode: request.mode }
}

/**
 * IDE-triggered channel enable. Derives the ChannelEntry from the connection's
 * pluginSource (IDE can't spoof kind/marketplace — we only take the server
 * name), appends it to session allowedChannels, and runs the full gate. On
 * gate failure, rolls back the append. On success, registers a notification
 * handler that enqueues channel messages at priority:'next' — drainCommandQueue
 * picks them up between turns.
 *
 * Fork: also registers the claude/channel/permission handler, so a channel's
 * answer races the SDK host's can_use_tool prompt (relayChannelPermission).
 */
function handleChannelEnable(
  requestId: string,
  serverName: string,
  dev: boolean,
  connectionPool: readonly MCPServerConnection[],
  output: Stream<StdoutMessage>,
): boolean {
  const respondError = (error: string) => {
    output.enqueue({
      type: 'control_response',
      response: { subtype: 'error', request_id: requestId, error },
    })
    return false
  }

  if (!(feature('KAIROS') || feature('KAIROS_CHANNELS'))) {
    return respondError('channels feature not available in this build')
  }

  // Only a 'connected' client has .capabilities and .client to register the
  // handler on. The pool spread at the call site matches mcp_status.
  const connection = connectionPool.find(
    c => c.name === serverName && c.type === 'connected',
  )
  if (!connection || connection.type !== 'connected') {
    return respondError(`server ${serverName} is not connected`)
  }

  const pluginSource = connection.config.pluginSource
  const parsed = pluginSource ? parsePluginIdentifier(pluginSource) : undefined
  // A development channel may be a plain MCP server, as with
  // --dangerously-load-development-channels server:<name>.
  if (!parsed?.marketplace && !dev) {
    // No pluginSource or @-less source — can never pass the {plugin,
    // marketplace}-keyed allowlist. Short-circuit with the same reason the
    // gate would produce.
    return respondError(
      `server ${serverName} is not plugin-sourced; channel_enable requires a marketplace plugin`,
    )
  }

  const entry: ChannelEntry = parsed?.marketplace
    ? { kind: 'plugin', name: parsed.name, marketplace: parsed.marketplace }
    : { kind: 'server', name: serverName }
  if (dev) entry.dev = true
  const prior = getAllowedChannels()
  const same = (e: ChannelEntry) =>
    e.kind === entry.kind &&
    e.name === entry.name &&
    (e.kind === 'server' ||
      (entry.kind === 'plugin' && e.marketplace === entry.marketplace))
  // Idempotency: don't double-append on repeat enable; a dev enable upgrades
  // an entry that only came from --channels.
  const already = prior.find(same)
  if (!already) setAllowedChannels([...prior, entry])
  else if (dev && !already.dev)
    setAllowedChannels(prior.map(e => (e === already ? entry : e)))

  const gate = gateChannelServer(
    serverName,
    connection.capabilities,
    pluginSource,
  )
  if (gate.action === 'skip') {
    // Rollback to the entries before this request.
    setAllowedChannels(prior)
    return respondError(gate.reason)
  }
  if (dev) setHasDevChannels(true)

  const pluginId = (
    entry.kind === 'plugin' ? `${entry.name}@${entry.marketplace}` : undefined
  ) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS | undefined
  logMCPDebug(serverName, 'Channel notifications registered')
  logEvent('tengu_mcp_channel_enable', { plugin: pluginId })

  // Identical enqueue shape to the interactive register block in
  // useManageMCPConnections. drainCommandQueue processes it between turns —
  // channel messages queue at priority 'next' and are seen by the model on
  // the turn after they arrive.
  connection.client.setNotificationHandler(
    'notifications/claude/channel',
    { params: ChannelMessageNotificationSchema().shape.params },
    async ({ content, meta }) => {
      logMCPDebug(
        serverName,
        `notifications/claude/channel: ${content.slice(0, 80)}`,
      )
      logEvent('tengu_mcp_channel_message', {
        content_length: content.length,
        meta_key_count: Object.keys(meta ?? {}).length,
        entry_kind:
          entry.kind as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        is_dev: dev,
        plugin: pluginId,
      })
      enqueue({
        mode: 'prompt',
        value: wrapChannelMessage(serverName, content, meta),
        priority: 'next',
        isMeta: true,
        // @ts-ignore - recovered code
        origin: { kind: 'channel', server: serverName },
        skipSlashCommands: true,
        skipAttachments: true,
      })
    },
  )

  registerChannelPermissionHandler(connection)

  output.enqueue({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: requestId,
      response: undefined,
    },
  })
  return true
}

// Fork: pending channel permission prompts of this headless session.
const channelPermissionCallbacks = createChannelPermissionCallbacks()

/** A relaying channel's {request_id, behavior} answers a pending prompt. */
function registerChannelPermissionHandler(
  connection: MCPServerConnection & { type: 'connected' },
): void {
  if (
    !isChannelPermissionRelayEnabled() ||
    !connection.capabilities?.experimental?.['claude/channel/permission']
  ) {
    return
  }
  connection.client.setNotificationHandler(
    CHANNEL_PERMISSION_METHOD,
    { params: ChannelPermissionNotificationSchema().shape.params },
    async ({ request_id, behavior }) => {
      const resolved = channelPermissionCallbacks.resolve(
        request_id,
        behavior,
        connection.name,
      )
      logMCPDebug(
        connection.name,
        `notifications/claude/channel/permission: ${request_id} → ${behavior} (${resolved ? 'matched pending' : 'no pending entry — stale or unknown ID'})`,
      )
    },
  )
}

/**
 * Fork: sends a permission prompt to the admitted channels that relay
 * approvals, as interactiveHandler does in the REPL. Resolves with the first
 * channel answer; never resolves once `signal` aborts.
 */
function relayChannelPermission(
  clients: readonly MCPServerConnection[],
  {
    tool,
    input,
    toolUseContext,
    toolUseID,
    signal,
  }: Parameters<NonNullable<StructuredIO['channelPermissionRelay']>>[0],
): Promise<{ behavior: 'allow' | 'deny'; fromServer: string }> | undefined {
  if (!isChannelPermissionRelayEnabled()) return undefined
  const targets = filterPermissionRelayClients(
    clients,
    client =>
      client.type === 'connected' &&
      gateChannelServer(
        client.name,
        client.capabilities,
        client.config.pluginSource,
      ).action === 'register',
  )
  if (targets.length === 0) return undefined
  const requestId = shortRequestId(toolUseID)
  return new Promise(resolve => {
    const unsubscribe = channelPermissionCallbacks.onResponse(
      requestId,
      response => {
        signal.removeEventListener('abort', unsubscribe)
        resolve(response)
      },
    )
    signal.addEventListener('abort', unsubscribe, { once: true })
    void (async () => {
      const description = await tool.description(input as never, {
        isNonInteractiveSession: true,
        toolPermissionContext:
          toolUseContext.getAppState().toolPermissionContext,
        tools: toolUseContext.options.tools,
      })
      const params: ChannelPermissionRequestParams = {
        request_id: requestId,
        tool_name: tool.name,
        description: sanitizePermissionText(description),
        input_preview: truncateForPreview(input),
      }
      for (const client of targets) {
        void client.client
          .notification({ method: CHANNEL_PERMISSION_REQUEST_METHOD, params })
          .catch(e =>
            logMCPDebug(
              client.name,
              `Channel permission_request failed: ${errorMessage(e)}`,
            ),
          )
      }
    })().catch(e => logMCPDebug('channels', `permission relay: ${errorMessage(e)}`))
  })
}

// Scopes whose config is read from a settings file and may change after connect.
const DISK_MCP_SCOPES: ReadonlySet<string> = new Set([
  'enterprise',
  'managed',
  'local',
  'user',
  'project',
])

/**
 * Re-register the channel notification handler after mcp_reconnect /
 * mcp_toggle creates a new client. handleChannelEnable bound the handler to
 * the OLD client object; allowedChannels survives the reconnect but the
 * handler binding does not. Without this, channel messages silently drop
 * after a reconnect while the IDE still believes the channel is live.
 *
 * Mirrors the interactive CLI's onConnectionAttempt in
 * useManageMCPConnections, which re-gates on every new connection. Paired
 * with registerElicitationHandlers at the same call sites.
 *
 * No-op if the server was never channel-enabled: gateChannelServer calls
 * findChannelEntry internally and returns skip/session for an unlisted
 * server, so reconnecting a non-channel MCP server costs one feature-flag
 * check.
 */
function reregisterChannelHandlerAfterReconnect(
  connection: MCPServerConnection,
): void {
  if (!(feature('KAIROS') || feature('KAIROS_CHANNELS'))) return
  if (connection.type !== 'connected') return

  const gate = gateChannelServer(
    connection.name,
    connection.capabilities,
    connection.config.pluginSource,
  )
  if (gate.action !== 'register') return

  const entry = findChannelEntry(connection.name, getAllowedChannels())
  const pluginId =
    entry?.kind === 'plugin'
      ? (`${entry.name}@${entry.marketplace}` as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS)
      : undefined

  logMCPDebug(
    connection.name,
    'Channel notifications re-registered after reconnect',
  )
  connection.client.setNotificationHandler(
    'notifications/claude/channel',
    { params: ChannelMessageNotificationSchema().shape.params },
    async ({ content, meta }) => {
      logMCPDebug(
        connection.name,
        `notifications/claude/channel: ${content.slice(0, 80)}`,
      )
      logEvent('tengu_mcp_channel_message', {
        content_length: content.length,
        meta_key_count: Object.keys(meta ?? {}).length,
        entry_kind:
          entry?.kind as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        is_dev: entry?.dev ?? false,
        plugin: pluginId,
      })
      enqueue({
        mode: 'prompt',
        value: wrapChannelMessage(connection.name, content, meta),
        priority: 'next',
        isMeta: true,
        // @ts-ignore - recovered code
        origin: { kind: 'channel', server: connection.name },
        skipSlashCommands: true,
        skipAttachments: true,
      })
    },
  )
  registerChannelPermissionHandler(connection)
}

/**
 * Emits an error message in the correct format based on outputFormat.
 * When using stream-json, writes JSON to stdout; otherwise writes plain text to stderr.
 */
function emitLoadError(
  message: string,
  outputFormat: string | undefined,
): void {
  if (outputFormat === 'stream-json') {
    const errorResult = {
      type: 'result',
      subtype: 'error_during_execution',
      duration_ms: 0,
      duration_api_ms: 0,
      is_error: true,
      num_turns: 0,
      stop_reason: null,
      session_id: getSessionId(),
      total_cost_usd: 0,
      usage: EMPTY_USAGE,
      modelUsage: {},
      permission_denials: [],
      uuid: randomUUID(),
      errors: [message],
    }
    process.stdout.write(jsonStringify(errorResult) + '\n')
  } else {
    process.stderr.write(message + '\n')
  }
}

/**
 * Removes an interrupted user message and its synthetic assistant sentinel
 * from the message array. Used during gateway-triggered restarts to clean up
 * the message history before re-enqueuing the interrupted prompt.
 *
 * @internal Exported for testing
 */
export function removeInterruptedMessage(
  messages: Message[],
  interruptedUserMessage: NormalizedUserMessage,
): void {
  const idx = messages.findIndex(m => m.uuid === interruptedUserMessage.uuid)
  if (idx !== -1) {
    // Remove the user message and the sentinel that immediately follows it.
    // splice safely handles the case where idx is the last element.
    messages.splice(idx, 2)
  }
}

type LoadInitialMessagesResult = {
  messages: Message[]
  turnInterruptionState?: TurnInterruptionState
  deferredToolUse?: DeferredToolMarker
  agentSetting?: string
}

// exported for testing
export async function loadInitialMessages(
  setAppState: (f: (prev: AppState) => AppState) => void,
  options: {
    continue: boolean | undefined
    teleport: string | true | null | undefined
    resume: string | boolean | undefined
    resumeSessionAt: string | undefined
    resumeDropsTurn?: string
    forkSession: boolean | undefined
    outputFormat: string | undefined
    sessionStartHooksPromise?: ReturnType<typeof processSessionStartHooks>
    restoredWorkerState: Promise<SessionExternalMetadata | null>
  },
): Promise<LoadInitialMessagesResult> {
  const persistSession = !isSessionPersistenceDisabled()
  // Handle continue in print mode
  if (options.continue) {
    try {
      logEvent('tengu_continue_print', {})

      const result = await loadConversationForResume(
        undefined /* sessionId */,
        undefined /* file path */,
        !!options.forkSession,
      )
      if (result) {
        // Match coordinator mode to the resumed session's mode
        if (feature('COORDINATOR_MODE') && coordinatorModeModule) {
          const warning = coordinatorModeModule.matchSessionMode(result.mode)
          if (warning) {
            process.stderr.write(warning + '\n')
            // Refresh agent definitions to reflect the mode switch
            const {
              getAgentDefinitionsWithOverrides,
              getActiveAgentsFromList,
            } =
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              require('../tools/AgentTool/loadAgentsDir.js') as typeof import('../tools/AgentTool/loadAgentsDir.js')
            getAgentDefinitionsWithOverrides.cache.clear?.()
            const freshAgentDefs = await getAgentDefinitionsWithOverrides(
              getCwd(),
            )

            setAppState(prev => ({
              ...prev,
              agentDefinitions: {
                ...freshAgentDefs,
                allAgents: freshAgentDefs.allAgents,
                activeAgents: getActiveAgentsFromList(freshAgentDefs.allAgents),
              },
            }))
          }
        }

        // Reuse the resumed session's ID
        if (!options.forkSession) {
          if (result.sessionId) {
            switchSession(
              asSessionId(result.sessionId),
              result.fullPath ? dirname(result.fullPath) : null,
            )
            if (persistSession) {
              await resetSessionFilePointer()
            }
          }
        }
        restoreSessionStateFromLog(result, setAppState)

        // Restore session metadata so it's re-appended on exit via reAppendSessionMetadata
        restoreSessionMetadata(
          options.forkSession
            ? { ...result, sessionId: getSessionId(), worktreeSession: undefined }
            : result,
        )
        if (!options.forkSession) {
          restoreWorktreeForResume(result.worktreeSession)
        }
        restoreSessionCosts(result, { forkSession: options.forkSession })
        setAppState(prev => {
          const toolPermissionContext = restorePermissionModeForResume(
            prev.toolPermissionContext,
            result.permissionMode,
          )
          savePermissionMode(toolPermissionContext.mode)
          return { ...prev, toolPermissionContext }
        })
        restoreGoalSessionFromLog(result.messages, setAppState)

        // Write mode entry for the resumed session
        if (feature('COORDINATOR_MODE') && coordinatorModeModule) {
          saveMode(
            coordinatorModeModule.isCoordinatorMode()
              ? 'coordinator'
              : 'normal',
          )
        }

        return {
          messages: result.messages,
          turnInterruptionState: result.turnInterruptionState,
          deferredToolUse: result.deferredToolUse,
          agentSetting: result.agentSetting,
        }
      }
    } catch (error) {
      logError(error)
      gracefulShutdownSync(1)
      return { messages: [] }
    }
  }

  // Handle teleport in print mode
  if (options.teleport) {
    try {
      if (!isPolicyAllowed('allow_remote_sessions')) {
        throw new Error(
          "Remote sessions are disabled by your organization's policy.",
        )
      }

      logEvent('tengu_teleport_print', {})

      if (typeof options.teleport !== 'string') {
        throw new Error('No session ID provided for teleport')
      }

      const {
        checkOutTeleportedSessionBranch,
        processMessagesForTeleportResume,
        teleportResumeCodeSession,
        validateGitState,
      } = await import('src/utils/teleport.js')
      await validateGitState()
      const teleportResult = await teleportResumeCodeSession(options.teleport)
      const { branchError } = await checkOutTeleportedSessionBranch(
        teleportResult.branch,
      )
      return {
        messages: processMessagesForTeleportResume(
          teleportResult.log,
          branchError,
        ),
      }
    } catch (error) {
      logError(error)
      gracefulShutdownSync(1)
      return { messages: [] }
    }
  }

  // Handle resume in print mode (accepts session ID or URL)
  // URLs are [ANT-ONLY]
  if (options.resume) {
    try {
      logEvent('tengu_resume_print', {})

      // In print mode - we require a session ID, JSONL file, URL or an exact session title
      const resumeArg =
        typeof options.resume === 'string' ? options.resume.trim() : ''
      let parsedSessionId = parseSessionIdentifier(resumeArg)
      if (!parsedSessionId && resumeArg) {
        const matches = await searchSessionsByCustomTitle(resumeArg, {
          exact: true,
        })
        if (matches.length > 1) {
          const choices = matches
            .map(log => `  ${getSessionIdFromLog(log) ?? '(unknown)'}  (modified ${log.modified.toISOString()})`)
            .join('\n')
          emitLoadError(
            `Error: --resume "${resumeArg}" matches ${matches.length} sessions. Pass one of these session IDs to disambiguate:\n${choices}`,
            options.outputFormat,
          )
          gracefulShutdownSync(1)
          return { messages: [] }
        }
        const matchedId = matches[0] && getSessionIdFromLog(matches[0])
        if (matchedId) parsedSessionId = parseSessionIdentifier(matchedId)
      }
      if (!parsedSessionId) {
        let errorMessage =
          'Error: --resume requires a valid session ID or session title when used with --print. Usage: claude -p --resume <session-id|title>'
        if (resumeArg) {
          errorMessage += `. Provided value "${resumeArg}" is not a UUID and does not match any session title.`
        }
        emitLoadError(errorMessage, options.outputFormat)
        gracefulShutdownSync(1)
        return { messages: [] }
      }

      // Hydrate local transcript from remote before loading
      if (isEnvTruthy(process.env.CLAUDE_CODE_USE_CCR_V2)) {
        // Await restore alongside hydration so SSE catchup lands on
        // restored state, not a fresh default.
        const [, metadata] = await Promise.all([
          hydrateFromCCRv2InternalEvents(parsedSessionId.sessionId),
          options.restoredWorkerState,
        ])
        if (metadata) {
          setAppState(externalMetadataToAppState(metadata))
          if (typeof metadata.model === 'string') {
            setMainLoopModelOverride(metadata.model)
          }
        }
      } else if (
        parsedSessionId.isUrl &&
        parsedSessionId.ingressUrl &&
        isEnvTruthy(process.env.ENABLE_SESSION_PERSISTENCE)
      ) {
        // v1: fetch session logs from Session Ingress
        await hydrateRemoteSession(
          parsedSessionId.sessionId,
          parsedSessionId.ingressUrl,
        )
      }

      // Load the conversation with the specified session ID
      const result = await loadConversationForResume(
        parsedSessionId.sessionId,
        parsedSessionId.jsonlFile || undefined,
        !!options.forkSession,
      )

      // hydrateFromCCRv2InternalEvents writes an empty transcript file for
      // fresh sessions (writeFile(sessionFile, '') with zero events), so
      // loadConversationForResume returns {messages: []} not null. Treat
      // empty the same as null so SessionStart still fires.
      if (!result || result.messages.length === 0) {
        // For URL-based or CCR v2 resume, start with empty session (it was hydrated but empty)
        if (
          parsedSessionId.isUrl ||
          isEnvTruthy(process.env.CLAUDE_CODE_USE_CCR_V2)
        ) {
          // Execute SessionStart hooks for startup since we're starting a new session
          return {
            messages: await (options.sessionStartHooksPromise ??
              processSessionStartHooks('startup')),
          }
        } else {
          emitLoadError(
            `No conversation found with session ID: ${parsedSessionId.sessionId}`,
            options.outputFormat,
          )
          gracefulShutdownSync(1)
          return { messages: [] }
        }
      }

      // Handle resumeSessionAt feature
      if (options.resumeSessionAt) {
        const index = result.messages.findIndex(
          m => m.uuid === options.resumeSessionAt,
        )
        if (index < 0) {
          emitLoadError(
            `No message found with message.uuid of: ${options.resumeSessionAt}`,
            options.outputFormat,
          )
          gracefulShutdownSync(1)
          return { messages: [] }
        }

        if (options.resumeDropsTurn) {
          const reason = checkResumeDropsTurn(
            result.messages.slice(index + 1),
            options.resumeDropsTurn,
          )
          if (reason) {
            emitLoadError(
              `${RESUME_DROPS_TURN_PREFIX} ${reason}`,
              options.outputFormat,
            )
            gracefulShutdownSync(1)
            return { messages: [] }
          }
        }

        result.messages = index >= 0 ? result.messages.slice(0, index + 1) : []
      }

      // Match coordinator mode to the resumed session's mode
      if (feature('COORDINATOR_MODE') && coordinatorModeModule) {
        const warning = coordinatorModeModule.matchSessionMode(result.mode)
        if (warning) {
          process.stderr.write(warning + '\n')
          // Refresh agent definitions to reflect the mode switch
          const { getAgentDefinitionsWithOverrides, getActiveAgentsFromList } =
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            require('../tools/AgentTool/loadAgentsDir.js') as typeof import('../tools/AgentTool/loadAgentsDir.js')
          getAgentDefinitionsWithOverrides.cache.clear?.()
          const freshAgentDefs = await getAgentDefinitionsWithOverrides(
            getCwd(),
          )

          setAppState(prev => ({
            ...prev,
            agentDefinitions: {
              ...freshAgentDefs,
              allAgents: freshAgentDefs.allAgents,
              activeAgents: getActiveAgentsFromList(freshAgentDefs.allAgents),
            },
          }))
        }
      }

      // Reuse the resumed session's ID
      if (!options.forkSession && result.sessionId) {
        switchSession(
          asSessionId(result.sessionId),
          result.fullPath ? dirname(result.fullPath) : null,
        )
        if (persistSession) {
          await resetSessionFilePointer()
        }
      }
      restoreSessionStateFromLog(result, setAppState)

      // Restore session metadata so it's re-appended on exit via reAppendSessionMetadata
      restoreSessionMetadata(
        options.forkSession
          ? { ...result, sessionId: getSessionId(), worktreeSession: undefined }
          : result,
      )
      if (!options.forkSession) {
        restoreWorktreeForResume(result.worktreeSession)
      }
      restoreSessionCosts(result, { forkSession: options.forkSession })
      setAppState(prev => {
        const toolPermissionContext = restorePermissionModeForResume(
          prev.toolPermissionContext,
          result.permissionMode,
        )
        savePermissionMode(toolPermissionContext.mode)
        return { ...prev, toolPermissionContext }
      })
      restoreGoalSessionFromLog(result.messages, setAppState)

      // Write mode entry for the resumed session
      if (feature('COORDINATOR_MODE') && coordinatorModeModule) {
        saveMode(
          coordinatorModeModule.isCoordinatorMode() ? 'coordinator' : 'normal',
        )
      }

      return {
        messages: result.messages,
        turnInterruptionState: result.turnInterruptionState,
        deferredToolUse: result.deferredToolUse,
        agentSetting: result.agentSetting,
      }
    } catch (error) {
      logError(error)
      const errorMessage =
        error instanceof Error
          ? `Failed to resume session: ${error.message}`
          : 'Failed to resume session with --print mode'
      emitLoadError(errorMessage, options.outputFormat)
      gracefulShutdownSync(1)
      return { messages: [] }
    }
  }

  // Join the SessionStart hooks promise kicked in main.tsx (or run fresh if
  // it wasn't kicked — e.g. --continue with no prior session falls through
  // here with sessionStartHooksPromise undefined because main.tsx guards on continue)
  return {
    messages: await (options.sessionStartHooksPromise ??
      processSessionStartHooks('startup')),
  }
}

function getStructuredIO(
  inputPrompt: string | AsyncIterable<string>,
  options: {
    sdkUrl: string | undefined
    replayUserMessages?: boolean
  },
): StructuredIO {
  let inputStream: AsyncIterable<string>
  if (typeof inputPrompt === 'string') {
    if (inputPrompt.trim() !== '') {
      // Normalize to a streaming input.
      inputStream = fromArray([
        jsonStringify({
          type: 'user',
          session_id: '',
          message: {
            role: 'user',
            content: inputPrompt,
          },
          parent_tool_use_id: null,
        } satisfies SDKUserMessage),
      ])
    } else {
      // Empty string - create empty stream
      inputStream = fromArray([])
    }
  } else {
    inputStream = inputPrompt
  }

  // Use RemoteIO if sdkUrl is provided, otherwise use regular StructuredIO
  return options.sdkUrl
    ? new RemoteIO(options.sdkUrl, inputStream, options.replayUserMessages)
    : new StructuredIO(inputStream, options.replayUserMessages)
}

/**
 * Handles unexpected permission responses by looking up the unresolved tool
 * call in the transcript and enqueuing it for execution.
 *
 * Returns true if a permission was enqueued, false otherwise.
 */
export async function handleOrphanedPermissionResponse({
  message,
  setAppState,
  onEnqueued,
  handledToolUseIds,
}: {
  message: SDKControlResponse
  setAppState: (f: (prev: AppState) => AppState) => void
  onEnqueued?: () => void
  handledToolUseIds: Set<string>
}): Promise<boolean> {
  if (
    message.response.subtype === 'success' &&
    message.response.response?.toolUseID &&
    typeof message.response.response.toolUseID === 'string'
  ) {
    const permissionResult = message.response.response as PermissionResult
    const { toolUseID } = permissionResult
    if (!toolUseID) {
      return false
    }

    logForDebugging(
      `handleOrphanedPermissionResponse: received orphaned control_response for toolUseID=${toolUseID} request_id=${message.response.request_id}`,
    )

    // Prevent re-processing the same orphaned tool_use. Without this guard,
    // duplicate control_response deliveries (e.g. from WebSocket reconnect)
    // cause the same tool to be executed multiple times, producing duplicate
    // tool_use IDs in the messages array and a 400 error from the API.
    // Once corrupted, every retry accumulates more duplicates.
    if (handledToolUseIds.has(toolUseID)) {
      logForDebugging(
        `handleOrphanedPermissionResponse: skipping duplicate orphaned permission for toolUseID=${toolUseID} (already handled)`,
      )
      return false
    }

    const assistantMessage = await findUnresolvedToolUse(toolUseID)
    if (!assistantMessage) {
      logForDebugging(
        `handleOrphanedPermissionResponse: no unresolved tool_use found for toolUseID=${toolUseID} (already resolved in transcript)`,
      )
      return false
    }

    handledToolUseIds.add(toolUseID)
    logForDebugging(
      `handleOrphanedPermissionResponse: enqueuing orphaned permission for toolUseID=${toolUseID} messageID=${assistantMessage.message.id}`,
    )
    enqueue({
      mode: 'orphaned-permission' as const,
      value: [],
      orphanedPermission: {
        permissionResult,
        assistantMessage,
      },
    })

    onEnqueued?.()
    return true
  }
  return false
}

export type DynamicMcpState = {
  clients: MCPServerConnection[]
  tools: Tools
  configs: Record<string, ScopedMcpServerConfig>
}

/**
 * Converts a process transport config to a scoped config.
 * The types are structurally compatible, so we just add the scope.
 */
function toScopedConfig(
  config: McpServerConfigForProcessTransport,
): ScopedMcpServerConfig {
  // McpServerConfigForProcessTransport is a subset of McpServerConfig
  // (it excludes IDE-specific types like sse-ide and ws-ide)
  // Adding scope makes it a valid ScopedMcpServerConfig
  return { ...config, scope: 'dynamic' } as ScopedMcpServerConfig
}

/**
 * State for SDK MCP servers that run in the SDK process.
 */
export type SdkMcpState = {
  configs: Record<string, McpSdkServerConfig>
  clients: MCPServerConnection[]
  tools: Tools
}

/**
 * Result of handleMcpSetServers - contains new state and response data.
 */
export type McpSetServersResult = {
  response: SDKControlMcpSetServersResponse
  newSdkState: SdkMcpState
  newDynamicState: DynamicMcpState
  sdkServersChanged: boolean
}

/**
 * Handles mcp_set_servers requests by processing both SDK and process-based servers.
 * SDK servers run in the SDK process; process-based servers are spawned by the CLI.
 *
 * Applies enterprise allowedMcpServers/deniedMcpServers policy — same filter as
 * --mcp-config (see filterMcpServersByPolicy call in main.tsx). Without this,
 * SDK V2 Query.setMcpServers() was a second policy bypass vector. Blocked servers
 * are reported in response.errors so the SDK consumer knows why they weren't added.
 */
export async function handleMcpSetServers(
  servers: Record<string, McpServerConfigForProcessTransport>,
  sdkState: SdkMcpState,
  dynamicState: DynamicMcpState,
  setAppState: (f: (prev: AppState) => AppState) => void,
): Promise<McpSetServersResult> {
  // Enforce enterprise MCP policy on process-based servers (stdio/http/sse).
  // Mirrors the --mcp-config filter in main.tsx — both user-controlled injection
  // paths must have the same gate. type:'sdk' servers are exempt (SDK-managed,
  // CLI never spawns/connects for them — see filterMcpServersByPolicy jsdoc).
  // Blocked servers go into response.errors so the SDK caller sees why.
  const { allowed: allowedServers, blocked } = filterMcpServersByPolicy(servers)
  const policyErrors: Record<string, string> = {}
  for (const name of blocked) {
    policyErrors[name] =
      'Blocked by enterprise policy (allowedMcpServers/deniedMcpServers)'
  }

  // Separate SDK servers from process-based servers
  const sdkServers: Record<string, McpSdkServerConfig> = {}
  const processServers: Record<string, McpServerConfigForProcessTransport> = {}

  for (const [name, config] of Object.entries(allowedServers)) {
    if (config.type === 'sdk') {
      sdkServers[name] = config
    } else {
      processServers[name] = config
    }
  }

  // Handle SDK servers
  const currentSdkNames = new Set(Object.keys(sdkState.configs))
  const newSdkNames = new Set(Object.keys(sdkServers))
  const sdkAdded: string[] = []
  const sdkRemoved: string[] = []

  const newSdkConfigs = { ...sdkState.configs }
  let newSdkClients = [...sdkState.clients]
  let newSdkTools = [...sdkState.tools]

  // Remove SDK servers no longer in desired state
  for (const name of currentSdkNames) {
    if (!newSdkNames.has(name)) {
      const client = newSdkClients.find(c => c.name === name)
      if (client && client.type === 'connected') {
        await client.cleanup()
      }
      newSdkClients = newSdkClients.filter(c => c.name !== name)
      newSdkTools = newSdkTools.filter(t => !isToolOfServer(t, name))
      delete newSdkConfigs[name]
      sdkRemoved.push(name)
    }
  }

  // Add new SDK servers as pending - they'll be upgraded to connected
  // when updateSdkMcp() runs on the next query
  for (const [name, config] of Object.entries(sdkServers)) {
    if (!currentSdkNames.has(name)) {
      newSdkConfigs[name] = config
      const pendingClient: MCPServerConnection = {
        type: 'pending',
        name,
        config: { ...config, scope: 'dynamic' as const },
      }
      newSdkClients = [...newSdkClients, pendingClient]
      sdkAdded.push(name)
    }
  }

  // Handle process-based servers
  const processResult = await reconcileMcpServers(
    processServers,
    dynamicState,
    setAppState,
  )

  return {
    response: {
      added: [...sdkAdded, ...processResult.response.added],
      removed: [...sdkRemoved, ...processResult.response.removed],
      errors: { ...policyErrors, ...processResult.response.errors },
    },
    newSdkState: {
      configs: newSdkConfigs,
      clients: newSdkClients,
      tools: newSdkTools,
    },
    newDynamicState: processResult.newState,
    sdkServersChanged: sdkAdded.length > 0 || sdkRemoved.length > 0,
  }
}

/**
 * Reconciles the current set of dynamic MCP servers with a new desired state.
 * Handles additions, removals, and config changes.
 */
export async function reconcileMcpServers(
  desiredConfigs: Record<string, McpServerConfigForProcessTransport>,
  currentState: DynamicMcpState,
  setAppState: (f: (prev: AppState) => AppState) => void,
): Promise<{
  response: SDKControlMcpSetServersResponse
  newState: DynamicMcpState
}> {
  const currentNames = new Set(Object.keys(currentState.configs))
  const desiredNames = new Set(Object.keys(desiredConfigs))

  const toRemove = [...currentNames].filter(n => !desiredNames.has(n))
  const toAdd = [...desiredNames].filter(n => !currentNames.has(n))

  // Check for config changes (same name, different config)
  const toCheck = [...currentNames].filter(n => desiredNames.has(n))
  const toReplace = toCheck.filter(name => {
    const currentConfig = currentState.configs[name]
    const desiredConfigRaw = desiredConfigs[name]
    if (!currentConfig || !desiredConfigRaw) return true
    const desiredConfig = toScopedConfig(desiredConfigRaw)
    return !areMcpConfigsEqual(currentConfig, desiredConfig)
  })

  const removed: string[] = []
  const added: string[] = []
  const errors: Record<string, string> = {}

  let newClients = [...currentState.clients]
  let newTools = [...currentState.tools]

  // Remove old servers (including ones being replaced)
  for (const name of [...toRemove, ...toReplace]) {
    const client = newClients.find(c => c.name === name)
    const config = currentState.configs[name]
    if (client && config) {
      if (client.type === 'connected') {
        try {
          await client.cleanup()
        } catch (e) {
          logError(e)
        }
      }
      // Clear the memoization cache
      await clearServerCache(name, config)
    }

    // Remove tools from this server
    newTools = newTools.filter(t => !isToolOfServer(t, name))

    // Remove from clients list
    newClients = newClients.filter(c => c.name !== name)

    // Track removal (only for actually removed, not replaced)
    if (toRemove.includes(name)) {
      removed.push(name)
    }
  }

  // Add new servers (including replacements)
  for (const name of [...toAdd, ...toReplace]) {
    const config = desiredConfigs[name]
    if (!config) continue
    const scopedConfig = toScopedConfig(config)

    // SDK servers are managed by the SDK process, not the CLI.
    // Just track them without trying to connect.
    if (config.type === 'sdk') {
      added.push(name)
      continue
    }

    // Disabled, or a channel plugin this session has not enabled: listed like
    // at startup, so it can be turned on later, but not started.
    if (isMcpServerDisabled(name)) {
      newClients.push({ name, type: 'disabled', config: scopedConfig })
      added.push(name)
      continue
    }

    try {
      const client = await connectToServer(name, scopedConfig)
      newClients.push(client)

      if (client.type === 'connected') {
        const serverTools = await fetchToolsForClient(client)
        newTools.push(...serverTools)
      } else if (client.type === 'failed') {
        errors[name] = client.error || 'Connection failed'
      }

      added.push(name)
    } catch (e) {
      const err = toError(e)
      errors[name] = err.message
      logError(err)
    }
  }

  // Build new configs
  const newConfigs: Record<string, ScopedMcpServerConfig> = {}
  for (const name of desiredNames) {
    const config = desiredConfigs[name]
    if (config) {
      newConfigs[name] = toScopedConfig(config)
    }
  }

  const newState: DynamicMcpState = {
    clients: newClients,
    tools: newTools,
    configs: newConfigs,
  }

  // Update AppState with the new tools
  setAppState(prev => {
    // Get all dynamic server names (current + new)
    const allDynamicServerNames = new Set([
      ...Object.keys(currentState.configs),
      ...Object.keys(newConfigs),
    ])

    // Remove old dynamic tools
    const nonDynamicTools = prev.mcp.tools.filter(t => {
      for (const serverName of allDynamicServerNames) {
        if (isToolOfServer(t, serverName)) {
          return false
        }
      }
      return true
    })

    // Remove old dynamic clients
    const nonDynamicClients = prev.mcp.clients.filter(c => {
      return !allDynamicServerNames.has(c.name)
    })

    return {
      ...prev,
      mcp: {
        ...prev.mcp,
        tools: [...nonDynamicTools, ...newTools],
        clients: [...nonDynamicClients, ...newClients],
      },
    }
  })

  return {
    response: { added, removed, errors },
    newState,
  }
}
