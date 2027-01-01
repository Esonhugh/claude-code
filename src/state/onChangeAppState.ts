import {
  getIsNonInteractiveSession,
  setMainLoopModelOverride,
} from '../bootstrap/state.js'
import {
  clearApiKeyHelperCache,
  clearAwsCredentialsCache,
  clearCustomHeadersHelperCache,
  clearGcpCredentialsCache,
  getApiKeyFromConfigOrMacOSKeychain,
  getChatGPTOAuthInfo,
  getClaudeAIOAuthTokens,
  getOpenAIApiKey,
  getOpenAIAuthInfo,
} from '../utils/auth.js'
import { clearGeminiAuthCaches } from '../services/gemini-auth/storage.js'
import { getGlobalConfig, saveGlobalConfig } from '../utils/config.js'
import { toError } from '../utils/errors.js'
import { logError } from '../utils/log.js'
import { applyConfigEnvironmentVariables } from '../utils/managedEnv.js'
import {
  permissionModeFromString,
  toExternalPermissionMode,
} from '../utils/permissions/PermissionMode.js'
import {
  notifyPermissionModeChanged,
  notifySessionInputsChanged,
  notifySessionMetadataChanged,
  type SessionExternalMetadata,
} from '../utils/sessionState.js'
import { savePermissionMode } from '../utils/sessionStorage.js'
import { updateSettingsForSource } from '../utils/settings/settings.js'
import { getAPIProvider } from '../utils/model/providers.js'
import { clearServedModelCatalogCache } from '../utils/model/servedModelCatalog.js'
import type { AppState } from './AppStateStore.js'
import { isAnt } from 'src/utils/userType.js'
import { isTerminalTaskStatus } from '../taskStatus.js'
import { isBackgroundTask } from '../tasks/types.js'
import { enqueueSdkEvent, getTaskRunId } from '../utils/sdkEventQueue.js'


// Inverse of the push below — restore on worker restart.
export function externalMetadataToAppState(
  metadata: SessionExternalMetadata,
): (prev: AppState) => AppState {
  return prev => ({
    ...prev,
    ...(typeof metadata.permission_mode === 'string'
      ? {
          toolPermissionContext: {
            ...prev.toolPermissionContext,
            mode: permissionModeFromString(metadata.permission_mode),
          },
        }
      : {}),
    ...(typeof metadata.is_ultraplan_mode === 'boolean'
      ? { isUltraplanMode: metadata.is_ultraplan_mode }
      : {}),
  })
}

/** The background_tasks_changed list: backgrounded tasks still running or not yet notified. */
export function listSdkBackgroundTasks(state: AppState) {
  return Object.values(state.tasks)
    .filter(
      task =>
        (isTerminalTaskStatus(task.status) &&
          !task.notified &&
          !('isBackgrounded' in task && task.isBackgrounded === false)) ||
        isBackgroundTask(task),
    )
    .map(task => ({
      task_id: task.id,
      ...(getTaskRunId(task.id) ? { run_id: getTaskRunId(task.id) } : {}),
      task_type: task.type,
      ...(task.type === 'local_agent' ? { subagent_type: task.agentType } : {}),
      description: task.description,
    }))
}

// Official Claude Code reads the same `model` key, so an OpenAI or Gemini model
// id saved there would be sent to Anthropic. Each provider keeps its own key.
function savedModelKey(): 'model' | 'openaiModel' | 'geminiModel' {
  const provider = getAPIProvider()
  if (provider === 'openai') return 'openaiModel'
  if (provider === 'gemini') return 'geminiModel'
  return 'model'
}

export function onChangeAppState({
  newState,
  oldState,
}: {
  newState: AppState
  oldState: AppState
}) {
  // toolPermissionContext.mode — single choke point for CCR/SDK mode sync.
  //
  // Prior to this block, mode changes were relayed to CCR by only 2 of 8+
  // mutation paths: a bespoke setAppState wrapper in print.ts (headless/SDK
  // mode only) and a manual notify in the set_permission_mode handler.
  // Every other path — Shift+Tab cycling, ExitPlanModePermissionRequest
  // dialog options, the /plan slash command, rewind, the REPL bridge's
  // onSetPermissionMode — mutated AppState without telling
  // CCR, leaving external_metadata.permission_mode stale and the web UI out
  // of sync with the CLI's actual mode.
  //
  // Hooking the diff here means ANY setAppState call that changes the mode
  // notifies CCR (via notifySessionMetadataChanged → ccrClient.reportMetadata)
  // and the SDK status stream (via notifyPermissionModeChanged → registered
  // in print.ts). The scattered callsites above need zero changes.
  const prevMode = oldState.toolPermissionContext.mode
  const newMode = newState.toolPermissionContext.mode
  if (prevMode !== newMode) {
    // CCR external_metadata must not receive internal-only mode names
    // (bubble, ungated auto). Externalize first — and skip
    // the CCR notify if the EXTERNAL mode didn't change (e.g.,
    // default→bubble→default is noise from CCR's POV since both
    // externalize to 'default'). The SDK channel (notifyPermissionModeChanged)
    // passes raw mode; its listener in print.ts applies its own filter.
    const prevExternal = toExternalPermissionMode(prevMode)
    const newExternal = toExternalPermissionMode(newMode)
    if (prevExternal !== newExternal) {
      // Ultraplan = first plan cycle only. The initial control_request
      // sets mode and isUltraplanMode atomically, so the flag's
      // transition gates it. null per RFC 7396 (removes the key).
      const isUltraplan =
        newExternal === 'plan' &&
        newState.isUltraplanMode &&
        !oldState.isUltraplanMode
          ? true
          : null
      notifySessionMetadataChanged({
        permission_mode: newExternal,
        is_ultraplan_mode: isUltraplan,
      })
    }
    notifyPermissionModeChanged(newMode)
    // Transcript record so --resume/--continue can restore the mode.
    savePermissionMode(newMode)
  }

  // Additional working directories are MCP roots; tell connected servers.
  const additionalDirectories = newState.toolPermissionContext
    .additionalWorkingDirectories as unknown as ReadonlyMap<string, unknown>
  if (
    additionalDirectories !==
    (oldState.toolPermissionContext
      .additionalWorkingDirectories as unknown as ReadonlyMap<string, unknown>)
  ) {
    void import('../services/mcp/client.js')
      .then(({ notifyMcpRootsListChanged }) =>
        notifyMcpRootsListChanged([...additionalDirectories.keys()]),
      )
      .catch(error => {
        logError(toError(error))
      })
  }

  // mainLoopModel: remove it from settings?
  if (
    newState.mainLoopModel !== oldState.mainLoopModel &&
    newState.mainLoopModel === null
  ) {
    // Remove from settings
    updateSettingsForSource('userSettings', { [savedModelKey()]: undefined })
    setMainLoopModelOverride(null)
  }

  // mainLoopModel: add it to settings?
  if (
    newState.mainLoopModel !== oldState.mainLoopModel &&
    newState.mainLoopModel !== null
  ) {
    // Save to settings
    updateSettingsForSource('userSettings', {
      [savedModelKey()]: newState.mainLoopModel,
    })
    setMainLoopModelOverride(newState.mainLoopModel)
  }

  // expandedView → persist as showExpandedTodos for backwards compat
  if (newState.expandedView !== oldState.expandedView) {
    const showExpandedTodos = newState.expandedView === 'tasks'
    if (getGlobalConfig().showExpandedTodos !== showExpandedTodos) {
      saveGlobalConfig(current => ({
        ...current,
        showExpandedTodos,
      }))
    }
  }

  // verbose
  if (
    newState.verbose !== oldState.verbose &&
    getGlobalConfig().verbose !== newState.verbose
  ) {
    const verbose = newState.verbose
    saveGlobalConfig(current => ({
      ...current,
      verbose,
    }))
  }

  // tungstenPanelVisible (ant-only tmux panel sticky toggle)
  if (isAnt()) {
    if (
      newState.tungstenPanelVisible !== oldState.tungstenPanelVisible &&
      newState.tungstenPanelVisible !== undefined &&
      getGlobalConfig().tungstenPanelVisible !== newState.tungstenPanelVisible
    ) {
      const tungstenPanelVisible = newState.tungstenPanelVisible
      saveGlobalConfig(current => ({ ...current, tungstenPanelVisible }))
    }
  }

  // settings: clear auth-related caches when settings change
  // This ensures apiKeyHelper and AWS/GCP credential changes take effect immediately
  if (newState.settings !== oldState.settings) {
    try {
      clearApiKeyHelperCache()
      clearCustomHeadersHelperCache()
      clearAwsCredentialsCache()
      clearGcpCredentialsCache()
      getClaudeAIOAuthTokens.cache.clear?.()
      getApiKeyFromConfigOrMacOSKeychain.cache.clear?.()
      getOpenAIAuthInfo.cache.clear?.()
      getChatGPTOAuthInfo.cache.clear?.()
      getOpenAIApiKey.cache.clear?.()
      clearGeminiAuthCaches()
      clearServedModelCatalogCache()

      // Re-apply environment variables when settings.env changes
      // Removed keys previously applied from settings are restored to launchEnv
      if (newState.settings.env !== oldState.settings.env) {
        applyConfigEnvironmentVariables()
      }
    } catch (error) {
      logError(toError(error))
    }
  }
  if (newState.goalStatus !== oldState.goalStatus ||
      newState.mainLoopModel !== oldState.mainLoopModel ||
      newState.mainLoopModelForSession !== oldState.mainLoopModelForSession ||
      newState.settings !== oldState.settings) {
    notifySessionInputsChanged()
  }

  if (newState.tasks !== oldState.tasks && getIsNonInteractiveSession()) {
    const before = listSdkBackgroundTasks(oldState)
    const after = listSdkBackgroundTasks(newState)
    if (
      before.length !== after.length ||
      after.some((task, i) => task.task_id !== before[i]?.task_id || task.description !== before[i]?.description)
    ) {
      enqueueSdkEvent({ type: 'system', subtype: 'background_tasks_changed', tasks: after })
    }
  }
}
