/**
 * REPL integration hook for `claude ssh` sessions.
 *
 * Sibling to useDirectConnect — same shape (isRemoteMode/sendMessage/
 * cancelRequest/disconnect), same REPL wiring, but drives an SSH child
 * process instead of a WebSocket. Kept separate rather than generalizing
 * useDirectConnect because the lifecycle differs: the ssh process and auth
 * proxy are created BEFORE this hook runs (during startup, in main.tsx) and
 * handed in; useDirectConnect creates its WebSocket inside the effect.
 */

import { randomUUID } from 'crypto'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  getFlagSettingsInline,
  setCostStateForRestore,
  setFlagSettingsInline,
} from '../bootstrap/state.js'
import { applyGoalStatusAttachment } from '../commands/goal/restore.js'
import { resetCostState } from '../cost-tracker.js'
import type { ToolUseConfirm } from '../components/permissions/PermissionRequest.js'
import type { SpinnerMode } from '../components/Spinner/types.js'
import type { ModelUsage } from '../entrypoints/agentSdkTypes.js'
import type { RemoteFileSuggestionProvider } from './remoteFileSuggestions.js'
import {
  clearCompletedToolUseIdsFromSdkMessage,
  createRemoteToolUseConfirm,
  trackAssistantToolUseIds,
} from '../remote/remotePermissionBridge.js'
import {
  BoundedMessageUuidSet,
  convertSDKHistory,
  convertSDKMessage,
  isSessionEndMessage,
} from '../remote/sdkMessageAdapter.js'
import {
  applyRemoteTaskEvent,
  createRemoteTaskControl,
  setRemoteTaskControl,
} from '../remote/remoteTaskControl.js'
import type { ElicitationRequestEvent } from '../services/mcp/elicitationHandler.js'
import type {
  MCPServerConnection,
  ScopedMcpServerConfig,
} from '../services/mcp/types.js'
import type { SSHSession } from '../ssh/createSSHSession.js'
import type {
  SSHControlElicitationRequest,
  SSHSessionManager,
} from '../ssh/SSHSessionManager.js'
import type { AppState } from '../state/AppStateStore.js'
import type {
  ManagedSSHRemotePermissions,
  RemoteShellCommandResult,
  Tool,
  ToolUseContext,
} from '../Tool.js'
import type { Message as MessageType } from '../types/message.js'
import type {
  PermissionMode,
  PermissionModeChangeResult,
} from '../types/permissions.js'
import { logForDebugging } from '../utils/debug.js'
import { parseEffortValue } from '../utils/effort.js'
import {
  gracefulShutdown,
  isShuttingDown,
  registerSSHResumeHintContext,
} from '../utils/gracefulShutdown.js'
import {
  createSystemMessage,
  handleMessageFromStream,
  type StreamingToolUse,
} from '../utils/messages.js'
import { settingsChangeDetector } from '../utils/settings/changeDetector.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import type { RemoteMessageContent } from '../utils/teleport/api.js'

const SSH_RECONNECT_BACKOFF_MS = [1000, 3000, 6000] as const

type RemoteSessionControl = NonNullable<ToolUseContext['remoteSessionControl']>

type UseSSHSessionResult = {
  isRemoteMode: boolean
  isReady: boolean
  waitForReady: (signal?: AbortSignal) => Promise<boolean>
  remoteSessionId: string | null
  remoteFileSuggestionProvider?: RemoteFileSuggestionProvider
  managedSSHRemotePermissions?: ManagedSSHRemotePermissions
  remoteSessionControl?: RemoteSessionControl
  sendMessage: (
    content: RemoteMessageContent,
    options: { uuid: string },
  ) => Promise<boolean>
  setPermissionMode: (
    mode: PermissionMode,
  ) => Promise<PermissionModeChangeResult>
  runShellCommand: (
    command: string,
    signal: AbortSignal,
  ) => Promise<RemoteShellCommandResult>
  cancelRequest: () => void
  disconnect: () => void
  permissionMode: PermissionMode | undefined
  permissionModeRevision: number
  getPermissionMode: () => PermissionMode | undefined
  getPermissionModeRevision: () => number
}

type UseSSHSessionProps = {
  session: SSHSession | undefined
  setMessages: React.Dispatch<React.SetStateAction<MessageType[]>>
  setIsLoading: (loading: boolean) => void
  setAppState?: React.Dispatch<React.SetStateAction<AppState>>
  setToolUseConfirmQueue: React.Dispatch<React.SetStateAction<ToolUseConfirm[]>>
  tools: Tool[]
  setStreamingToolUses?: React.Dispatch<
    React.SetStateAction<StreamingToolUse[]>
  >
  setStreamMode?: React.Dispatch<React.SetStateAction<SpinnerMode>>
  setInProgressToolUseIDs?: (f: (prev: Set<string>) => Set<string>) => void
  setResponseLength?: (f: (prev: number) => number) => void
  onStreamingText?: (f: (current: string | null) => string | null) => void
}

function projectRemoteMcpServers(
  mcpServers: Array<Record<string, unknown>>,
): { clients: MCPServerConnection[]; tools: Tool[] } {
  const clients: MCPServerConnection[] = []
  const tools: Tool[] = []
  for (const raw of mcpServers) {
    const name = typeof raw.name === 'string' ? raw.name : ''
    if (!name) continue
    const status = raw.status
    const rawConfig =
      typeof raw.config === 'object' && raw.config !== null
        ? (raw.config as Record<string, unknown>)
        : {}
    const configType = rawConfig.type
    const baseConfig =
      configType === 'sse' || configType === 'http'
        ? {
            type: configType,
            url: typeof rawConfig.url === 'string' ? rawConfig.url : '',
            scope: 'dynamic' as const,
            isRemoteSSH: true,
          }
        : configType === 'claudeai-proxy'
          ? {
              type: 'claudeai-proxy' as const,
              url: typeof rawConfig.url === 'string' ? rawConfig.url : '',
              id: typeof rawConfig.id === 'string' ? rawConfig.id : name,
              scope: 'dynamic' as const,
              isRemoteSSH: true,
            }
          : {
              type: 'stdio' as const,
              command:
                typeof rawConfig.command === 'string'
                  ? rawConfig.command
                  : 'remote',
              args: Array.isArray(rawConfig.args)
                ? rawConfig.args.filter(
                    (a): a is string => typeof a === 'string',
                  )
                : [],
              scope: 'dynamic' as const,
              isRemoteSSH: true,
            }
    const config = baseConfig as ScopedMcpServerConfig & { isRemoteSSH: true }
    if (status === 'connected') {
      clients.push({
        name,
        type: 'connected',
        capabilities: {},
        client: null as never,
        config,
        cleanup: async () => {},
      })
      if (Array.isArray(raw.tools)) {
        for (const t of raw.tools) {
          if (typeof t !== 'object' || t === null) continue
          const toolName =
            'name' in t && typeof t.name === 'string' ? t.name : ''
          if (!toolName) continue
          const annotations =
            'annotations' in t &&
            typeof t.annotations === 'object' &&
            t.annotations !== null
              ? (t.annotations as Record<string, unknown>)
              : {}
          tools.push({
            name: `mcp__${name}__${toolName}`,
            isMcp: true,
            mcpInfo: { serverName: name, toolName },
            userFacingName: () => toolName,
            description: async () => '',
            prompt: () => '',
            inputSchema: {} as Tool['inputSchema'],
            isEnabled: () => true,
            isReadOnly: () => Boolean(annotations.readOnly),
            isDestructive: () => Boolean(annotations.destructive),
            isOpenWorld: () => Boolean(annotations.openWorld),
            renderToolUseMessage: () => '',
            call: async () => ({ data: '' }),
            needsPermissions: () => true,
          } as unknown as Tool)
        }
      }
    } else if (status === 'failed') {
      clients.push({
        name,
        type: 'failed',
        config,
        ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
      })
    } else if (status === 'needs-auth') {
      clients.push({ name, type: 'needs-auth', config })
    } else if (status === 'disabled') {
      clients.push({ name, type: 'disabled', config })
    } else {
      clients.push({ name, type: 'pending', config })
    }
  }
  return { clients, tools }
}

export function useSSHSession({
  session,
  setMessages,
  setIsLoading,
  setAppState,
  setToolUseConfirmQueue,
  tools,
  setStreamingToolUses,
  setStreamMode,
  setInProgressToolUseIDs,
  setResponseLength,
  onStreamingText,
}: UseSSHSessionProps): UseSSHSessionResult {
  const isRemoteMode = !!session

  const managerRef = useRef<SSHSessionManager | null>(null)
  const currentSessionRef = useRef<SSHSession | undefined>(session)
  const remoteSessionIdRef = useRef<string | null>(null)
  const remoteCwdRef = useRef<string | undefined>(session?.remoteCwd)
  const hadBootstrappedRef = useRef(false)
  const manualDisconnectRef = useRef(false)
  const reconnectingRef = useRef(false)
  const activeRef = useRef(false)
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const permissionToolUseIdsRef = useRef(new Set<string>())
  const elicitationAbortRef = useRef(new Map<string, AbortController>())
  const remoteTasksRef = useRef<AppState['remoteTasks']>({})
  const hasReceivedInitRef = useRef(false)
  const isConnectedRef = useRef(false)
  const isReadyRef = useRef(false)
  const readyWaitersRef = useRef(new Set<(ready: boolean) => void>())
  const messageUuidCacheRef = useRef(new BoundedMessageUuidSet())
  const clearResumeHintRef = useRef<(() => void) | null>(null)
  const permissionModeRevisionRef = useRef(0)
  const permissionModeRef = useRef<PermissionMode | undefined>(undefined)
  const remoteModelRef = useRef<string | undefined>(undefined)
  const remoteEffortRef = useRef<string | null | undefined>(undefined)
  const remoteAutoCompactWindowRef = useRef<number | 'auto' | undefined>(
    undefined,
  )
  const hadRemoteAutoCompactOverrideRef = useRef(false)
  const pendingPostClearSessionSyncRef = useRef(false)
  const [permissionMode, setPermissionModeState] = useState<PermissionMode>()
  const [permissionModeRevision, setPermissionModeRevision] = useState(0)
  const [isReady, setIsReady] = useState(false)
  const [remoteSessionId, setRemoteSessionId] = useState<string | null>(null)

  const resolveReadyWaiters = useCallback((ready: boolean) => {
    if (readyWaitersRef.current.size === 0) return
    const waiters = [...readyWaitersRef.current]
    readyWaitersRef.current.clear()
    for (const resolve of waiters) resolve(ready)
  }, [])

  const toolsRef = useRef(tools)
  useEffect(() => {
    toolsRef.current = tools
  }, [tools])

  const appendNotice = useCallback(
    (text: string, level: 'info' | 'warning' = 'info') => {
      setMessages(prev => [...prev, createSystemMessage(text, level)])
    },
    [setMessages],
  )

  const updateRemoteTasks = useCallback(
    (update: (tasks: AppState['remoteTasks']) => AppState['remoteTasks']) => {
      const remoteTasks = update(remoteTasksRef.current)
      if (remoteTasks === remoteTasksRef.current) return
      remoteTasksRef.current = remoteTasks
      setAppState?.(prev => ({
        ...prev,
        remoteTasks,
        remoteBackgroundTaskCount: Object.keys(remoteTasks).length,
      }))
    },
    [setAppState],
  )

  const clearToolRuntimeState = useCallback(() => {
    setStreamingToolUses?.(prev => (prev.length > 0 ? [] : prev))
    setInProgressToolUseIDs?.(prev => (prev.size > 0 ? new Set() : prev))
    onStreamingText?.(() => null)
  }, [onStreamingText, setInProgressToolUseIDs, setStreamingToolUses])

  const clearPermissionRequests = useCallback(() => {
    if (permissionToolUseIdsRef.current.size === 0) return
    const ids = permissionToolUseIdsRef.current
    permissionToolUseIdsRef.current = new Set()
    setToolUseConfirmQueue(queue =>
      queue.filter(item => !ids.has(item.toolUseID)),
    )
  }, [setToolUseConfirmQueue])

  const clearElicitationRequests = useCallback(() => {
    if (elicitationAbortRef.current.size === 0) return
    const ids = new Set(elicitationAbortRef.current.keys())
    for (const controller of elicitationAbortRef.current.values()) {
      controller.abort()
    }
    elicitationAbortRef.current.clear()
    setAppState?.(prev => ({
      ...prev,
      elicitation: {
        queue: prev.elicitation.queue.filter(
          item => !ids.has(String(item.requestId)),
        ),
      },
    }))
  }, [setAppState])

  const clearRemoteRuntimeState = useCallback(() => {
    updateRemoteTasks(tasks =>
      Object.keys(tasks).length === 0 ? tasks : {},
    )
    clearElicitationRequests()
    clearToolRuntimeState()
  }, [clearElicitationRequests, clearToolRuntimeState, updateRemoteTasks])

  const registerResumeHint = useCallback(
    (targetSession: SSHSession, sessionId: string) => {
      const target = targetSession.target
      const cwd = remoteCwdRef.current ?? targetSession.remoteCwd
      if (target && cwd && !targetSession.noSessionPersistence) {
        try {
          clearResumeHintRef.current?.()
          clearResumeHintRef.current = registerSSHResumeHintContext({
            target,
            remoteCwd: cwd,
            remoteSessionId: sessionId,
            local: targetSession.local,
          })
        } catch (error) {
          logForDebugging(
            `[useSSHSession] invalid SSH resume context: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
    },
    [],
  )

  const refreshMcpStatusFromManager = useCallback(
    async (manager: SSHSessionManager) => {
      try {
        const res = await manager.sendControlRequest<{
          mcpServers?: Array<Record<string, unknown>>
        }>({ subtype: 'mcp_status' })
        if (!Array.isArray(res.mcpServers) || !setAppState) return res
        const projected = projectRemoteMcpServers(res.mcpServers)
        setAppState(prev => ({
          ...prev,
          mcp: {
            ...prev.mcp,
            clients: projected.clients,
            tools: projected.tools,
          },
        }))
        return res
      } catch (error) {
        logForDebugging(
          `[useSSHSession] remote mcp_status failed: ${error instanceof Error ? error.message : String(error)}`,
        )
        return { mcpServers: [] }
      }
    },
    [setAppState],
  )

  const applyLocalRemoteAutoCompactWindow = useCallback(
    (window: number | 'auto') => {
      const current = getFlagSettingsInline() ?? {}
      setFlagSettingsInline({ ...current, autoCompactWindow: window })
      hadRemoteAutoCompactOverrideRef.current = true
      resetSettingsCache()
      settingsChangeDetector.notifyChange('flagSettings')
    },
    [],
  )

  const clearRemoteAutoCompactOverride = useCallback(() => {
    if (!hadRemoteAutoCompactOverrideRef.current) return
    hadRemoteAutoCompactOverrideRef.current = false
    const current = getFlagSettingsInline()
    if (current && 'autoCompactWindow' in current) {
      const next = { ...current }
      delete next.autoCompactWindow
      setFlagSettingsInline(Object.keys(next).length > 0 ? next : undefined)
      resetSettingsCache()
      settingsChangeDetector.notifyChange('flagSettings')
    }
  }, [])

  const refreshRemoteSettingsFromManager = useCallback(
    async (manager: SSHSessionManager) => {
      try {
        const res = await manager.sendControlRequest<{
          applied?: {
            model?: unknown
            effort?: unknown
            autoCompactWindow?: unknown
          }
        }>({ subtype: 'get_settings' })
        const applied = res?.applied
        if (!applied || typeof applied !== 'object') return
        if (typeof applied.autoCompactWindow === 'number') {
          applyLocalRemoteAutoCompactWindow(applied.autoCompactWindow)
        } else if (applied.autoCompactWindow === null) {
          applyLocalRemoteAutoCompactWindow('auto')
        }
        if (setAppState) {
          setAppState(prev => {
            const nextModel =
              typeof applied.model === 'string' && applied.model
                ? applied.model
                : prev.mainLoopModelForSession
            const nextEffort =
              remoteEffortRef.current === null || applied.effort === null
                ? undefined
                : applied.effort !== undefined
                  ? (parseEffortValue(applied.effort) ?? prev.effortValue)
                  : prev.effortValue
            if (
              nextModel === prev.mainLoopModelForSession &&
              nextEffort === prev.effortValue
            ) {
              return prev
            }
            return {
              ...prev,
              mainLoopModelForSession: nextModel,
              effortValue: nextEffort,
            }
          })
        }
      } catch (error) {
        logForDebugging(
          `[useSSHSession] remote get_settings failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    },
    [applyLocalRemoteAutoCompactWindow, setAppState],
  )

  const wireSessionRef = useRef<(targetSession: SSHSession) => void>(() => {})

  const attemptReconnect = useCallback(
    async (
      targetSession: SSHSession,
      options?: { silent?: boolean; maxAttempts?: number },
    ): Promise<{ ok: boolean; message: string }> => {
      if (!targetSession.reconnect) {
        return {
          ok: false,
          message: 'This SSH session does not support reconnecting.',
        }
      }
      if (reconnectingRef.current) {
        return { ok: false, message: 'Reconnect is already in progress.' }
      }
      reconnectingRef.current = true
      const delays =
        options?.maxAttempts === 1
          ? [0]
          : SSH_RECONNECT_BACKOFF_MS.slice(
              0,
              options?.maxAttempts ?? SSH_RECONNECT_BACKOFF_MS.length,
            )
      let lastError = 'unknown error'
      try {
        for (let attempt = 0; attempt < delays.length; attempt++) {
          if (!activeRef.current || manualDisconnectRef.current) {
            return { ok: false, message: 'Reconnect cancelled.' }
          }
          const delay = delays[attempt]!
          if (delay > 0) {
            await new Promise<void>(resolve => {
              const timer = setTimeout(() => {
                reconnectTimerRef.current = null
                resolve()
              }, delay)
              timer.unref?.()
              reconnectTimerRef.current = timer
            })
            if (!activeRef.current || manualDisconnectRef.current) {
              return { ok: false, message: 'Reconnect cancelled.' }
            }
          }
          try {
            const nextSession = await targetSession.reconnect({
              resumeSessionId: remoteSessionIdRef.current ?? undefined,
              cwd: remoteCwdRef.current ?? undefined,
              ...(remoteModelRef.current !== undefined
                ? { model: remoteModelRef.current }
                : {}),
              ...(permissionModeRef.current !== undefined
                ? { permissionMode: permissionModeRef.current }
                : {}),
            })
            if (!activeRef.current || manualDisconnectRef.current) {
              nextSession.proxy.stop()
              nextSession.proc.kill('SIGTERM')
              return { ok: false, message: 'Reconnect cancelled.' }
            }
            const previous = currentSessionRef.current
            if (previous && previous !== nextSession) {
              previous.proxy.stop()
            }
            currentSessionRef.current = nextSession
            remoteCwdRef.current = nextSession.remoteCwd
            wireSessionRef.current(nextSession)
            if (!options?.silent) {
              appendNotice('Reconnected to SSH remote session.', 'info')
            }
            return { ok: true, message: 'Reconnected to SSH remote session.' }
          } catch (error) {
            lastError =
              error instanceof Error ? error.message : String(error)
            logForDebugging(
              `[useSSHSession] reconnect attempt ${attempt + 1}/${delays.length} failed: ${lastError}`,
            )
          }
        }
        return {
          ok: false,
          message: `Failed to reconnect to SSH session after ${delays.length} attempt${delays.length === 1 ? '' : 's'} (${lastError}). Run /reconnect to try again or /exit to quit.`,
        }
      } finally {
        reconnectingRef.current = false
      }
    },
    [appendNotice],
  )

  useEffect(() => {
    if (!session) {
      activeRef.current = false
      currentSessionRef.current = undefined
      isReadyRef.current = false
      resolveReadyWaiters(false)
      setIsReady(false)
      setRemoteSessionId(null)
      return
    }

    activeRef.current = true
    manualDisconnectRef.current = false
    reconnectingRef.current = false
    hadBootstrappedRef.current = false
    currentSessionRef.current = session
    remoteSessionIdRef.current = null
    remoteCwdRef.current = session.remoteCwd
    hasReceivedInitRef.current = false
    isReadyRef.current = false
    messageUuidCacheRef.current.clear()
    clearResumeHintRef.current?.()
    clearResumeHintRef.current = null
    setIsReady(false)
    setRemoteSessionId(null)
    permissionModeRevisionRef.current = 0
    permissionModeRef.current = undefined
    remoteModelRef.current = undefined
    remoteEffortRef.current = undefined
    remoteAutoCompactWindowRef.current = undefined
    setPermissionModeState(undefined)
    setPermissionModeRevision(0)
    logForDebugging('[useSSHSession] wiring SSH session manager')

    const wireSession = (targetSession: SSHSession) => {
      hasReceivedInitRef.current = false
      isConnectedRef.current = false
      isReadyRef.current = false
      const manager = targetSession.createManager({
        onBootstrap: bootstrap => {
          if (!activeRef.current || currentSessionRef.current !== targetSession) {
            return
          }
          if (setAppState) {
            const lastGoalMessage = bootstrap.history.findLast(
              historyMessage =>
                historyMessage.type === 'system' &&
                historyMessage.subtype === 'goal_state_changed',
            )
            if (lastGoalMessage) {
              applyGoalStatusAttachment(
                lastGoalMessage.goal,
                setAppState,
                Date.now,
                { hydrateTerminal: true },
              )
            } else {
              setAppState(prev =>
                prev.goalStatus.active
                  ? { ...prev, goalStatus: { active: false } }
                  : prev,
              )
            }
          }
          const convertedHistory = convertSDKHistory(bootstrap.history)
          for (const message of convertedHistory) {
            messageUuidCacheRef.current.remember(message.uuid)
          }
          setMessages(previousMessages => {
            const existingUuids = new Set(
              previousMessages.map(message => message.uuid),
            )
            const uniqueHistory = convertedHistory.filter(
              message => !existingUuids.has(message.uuid),
            )
            return uniqueHistory.length === 0
              ? previousMessages
              : [...previousMessages, ...uniqueHistory]
          })

          hadBootstrappedRef.current = true
          remoteSessionIdRef.current = bootstrap.sessionId
          registerResumeHint(targetSession, bootstrap.sessionId)
          isReadyRef.current = true
          resolveReadyWaiters(true)
          setRemoteSessionId(bootstrap.sessionId)
          setIsReady(true)
          void refreshMcpStatusFromManager(manager)
          const pendingEffort = remoteEffortRef.current
          const pendingWindow = remoteAutoCompactWindowRef.current
          if (pendingEffort !== undefined || pendingWindow !== undefined) {
            void manager
              .sendControlRequest({
                subtype: 'apply_flag_settings',
                settings: {
                  ...(pendingEffort !== undefined
                    ? { effortLevel: pendingEffort }
                    : {}),
                  ...(pendingWindow !== undefined
                    ? { autoCompactWindow: pendingWindow }
                    : {}),
                },
              })
              .catch(() => {})
              .finally(() => {
                if (
                  activeRef.current &&
                  currentSessionRef.current === targetSession
                ) {
                  void refreshRemoteSettingsFromManager(manager)
                }
              })
          } else {
            void refreshRemoteSettingsFromManager(manager)
          }
        },
        onMessage: sdkMessage => {
          if (!activeRef.current || currentSessionRef.current !== targetSession) {
            return
          }
          if ((sdkMessage as { type?: string }).type === 'conversation_reset') {
            setMessages(() => [])
            messageUuidCacheRef.current.clear()
            remoteCwdRef.current = targetSession.remoteCwd
            setAppState?.(prev =>
              prev.goalStatus.active
                ? { ...prev, goalStatus: { active: false } }
                : prev,
            )
            resetCostState()
            pendingPostClearSessionSyncRef.current = true
            return
          }
          if (
            pendingPostClearSessionSyncRef.current &&
            'session_id' in sdkMessage &&
            typeof sdkMessage.session_id === 'string' &&
            sdkMessage.session_id &&
            sdkMessage.session_id !== remoteSessionIdRef.current
          ) {
            pendingPostClearSessionSyncRef.current = false
            remoteSessionIdRef.current = sdkMessage.session_id
            setRemoteSessionId(sdkMessage.session_id)
            registerResumeHint(targetSession, sdkMessage.session_id)
          }
          if (isSessionEndMessage(sdkMessage)) {
            setIsLoading(false)
            clearPermissionRequests()
            clearToolRuntimeState()
          }

          if (sdkMessage.type === 'result') {
            const result = sdkMessage as {
              total_cost_usd?: unknown
              duration_api_ms?: unknown
              duration_ms?: unknown
              modelUsage?: unknown
            }
            const modelUsage =
              result.modelUsage && typeof result.modelUsage === 'object'
                ? (result.modelUsage as Record<string, ModelUsage>)
                : undefined
            const apiDuration =
              typeof result.duration_api_ms === 'number'
                ? result.duration_api_ms
                : 0
            setCostStateForRestore({
              totalCostUSD:
                typeof result.total_cost_usd === 'number'
                  ? result.total_cost_usd
                  : 0,
              totalAPIDuration: apiDuration,
              totalAPIDurationWithoutRetries: apiDuration,
              totalToolDuration: 0,
              totalLinesAdded: 0,
              totalLinesRemoved: 0,
              lastDuration:
                typeof result.duration_ms === 'number'
                  ? result.duration_ms
                  : undefined,
              modelUsage,
            })
          }

          if (sdkMessage.type === 'system') {
            if (
              sdkMessage.subtype === 'task_started' ||
              sdkMessage.subtype === 'task_notification' ||
              sdkMessage.subtype === 'task_progress'
            ) {
              updateRemoteTasks(tasks => applyRemoteTaskEvent(tasks, sdkMessage))
              return
            }
            if (sdkMessage.subtype === 'goal_state_changed') {
              if (setAppState) {
                applyGoalStatusAttachment(sdkMessage.goal, setAppState)
              }
              return
            }
            if ((sdkMessage as { subtype?: string }).subtype === 'conversation_reset') {
              const resetId =
                'session_id' in sdkMessage &&
                typeof sdkMessage.session_id === 'string' &&
                sdkMessage.session_id
                  ? sdkMessage.session_id
                  : null
              messageUuidCacheRef.current.clear()
              if (resetId) {
                remoteSessionIdRef.current = resetId
                setRemoteSessionId(resetId)
                registerResumeHint(targetSession, resetId)
              }
              return
            }
            if ((sdkMessage as { subtype?: string }).subtype === 'elicitation_complete') {
              const event = sdkMessage as {
                mcp_server_name?: unknown
                elicitation_id?: unknown
              }
              const elicitationId =
                typeof event.elicitation_id === 'string'
                  ? event.elicitation_id
                  : ''
              const serverName =
                typeof event.mcp_server_name === 'string'
                  ? event.mcp_server_name
                  : ''
              if (elicitationId) {
                setAppState?.(prev => ({
                  ...prev,
                  elicitation: {
                    queue: prev.elicitation.queue.map(item =>
                      item.serverName === serverName &&
                      item.params.mode === 'url' &&
                      'elicitationId' in item.params &&
                      item.params.elicitationId === elicitationId
                        ? { ...item, completed: true }
                        : item,
                    ),
                  },
                }))
              }
              return
            }
          }

          clearCompletedToolUseIdsFromSdkMessage(
            sdkMessage,
            setInProgressToolUseIDs,
          )

          if (
            sdkMessage.type === 'system' &&
            (sdkMessage.subtype === 'init' || sdkMessage.subtype === 'status') &&
            sdkMessage.permissionMode
          ) {
            permissionModeRevisionRef.current++
            permissionModeRef.current = sdkMessage.permissionMode
            setPermissionModeState(sdkMessage.permissionMode)
            setPermissionModeRevision(permissionModeRevisionRef.current)
          }

          // Skip duplicate init messages (one per turn from stream-json mode).
          if (sdkMessage.type === 'system' && sdkMessage.subtype === 'init') {
            if (hasReceivedInitRef.current) return
            hasReceivedInitRef.current = true
          }

          const converted = convertSDKMessage(sdkMessage, {
            convertToolResults: true,
          })
          if (converted.type === 'message') {
            setStreamingToolUses?.(prev => (prev.length > 0 ? [] : prev))
            onStreamingText?.(() => null)

            trackAssistantToolUseIds(converted.message, setInProgressToolUseIDs)

            if (messageUuidCacheRef.current.remember(converted.message.uuid)) {
              setMessages(prev =>
                prev.some(message => message.uuid === converted.message.uuid)
                  ? prev
                  : [...prev, converted.message],
              )
            }
          } else if (converted.type === 'stream_event') {
            if (setStreamingToolUses && setStreamMode) {
              handleMessageFromStream(
                converted.event,
                message => setMessages(prev => [...prev, message]),
                newContent =>
                  setResponseLength?.(length => length + newContent.length),
                setStreamMode,
                setStreamingToolUses,
                undefined,
                undefined,
                undefined,
                onStreamingText,
              )
            }
          }
        },
        onPermissionRequest: (request, requestId) => {
          if (!activeRef.current || currentSessionRef.current !== targetSession) {
            return
          }
          logForDebugging(
            `[useSSHSession] permission request: ${request.tool_name}`,
          )

          const toolUseConfirm = createRemoteToolUseConfirm({
            request,
            requestId,
            tools: toolsRef.current,
            respond: (id, response) =>
              manager.respondToPermissionRequest(id, response),
            setToolUseConfirmQueue,
            setIsLoading,
            onResolved: toolUseId =>
              permissionToolUseIdsRef.current.delete(toolUseId),
            interruptOnAbort: true,
            resumeLoadingOnReject: true,
          })

          permissionToolUseIdsRef.current.add(request.tool_use_id)
          setToolUseConfirmQueue(q => [...q, toolUseConfirm])
          setIsLoading(false)
        },
        onPermissionCancelled: (requestId, toolUseId) => {
          if (!activeRef.current || currentSessionRef.current !== targetSession) {
            return
          }
          logForDebugging(
            `[useSSHSession] permission request cancelled: ${requestId}`,
          )
          if (toolUseId) {
            permissionToolUseIdsRef.current.delete(toolUseId)
            setToolUseConfirmQueue(queue =>
              queue.filter(item => item.toolUseID !== toolUseId),
            )
          }
          setIsLoading(true)
        },
        onElicitationRequest: (
          request: SSHControlElicitationRequest,
          requestId: string,
        ) => {
          if (!activeRef.current || currentSessionRef.current !== targetSession) {
            return
          }
          if (!setAppState) {
            manager.respondToElicitationRequest(requestId, { action: 'cancel' })
            return
          }
          const abortController = new AbortController()
          elicitationAbortRef.current.set(requestId, abortController)
          const params: ElicitationRequestEvent['params'] =
            request.mode === 'url'
              ? {
                  mode: 'url',
                  message: request.message,
                  url: request.url ?? '',
                  elicitationId: request.elicitation_id ?? requestId,
                }
              : {
                  mode: 'form',
                  message: request.message,
                  requestedSchema: (request.requested_schema ?? {
                    type: 'object',
                    properties: {},
                  }) as Extract<
                    ElicitationRequestEvent['params'],
                    { mode?: 'form' }
                  >['requestedSchema'],
                }
          const event: ElicitationRequestEvent = {
            serverName: request.mcp_server_name,
            requestId,
            params,
            signal: abortController.signal,
            respond: result => {
              elicitationAbortRef.current.delete(requestId)
              manager.respondToElicitationRequest(requestId, {
                action: result.action,
                ...(result.content ? { content: result.content } : {}),
              })
            },
            onWaitingDismiss: action => {
              elicitationAbortRef.current.delete(requestId)
              manager.respondToElicitationRequest(requestId, {
                action: action === 'cancel' ? 'cancel' : 'decline',
              })
            },
          }
          setAppState(prev => ({
            ...prev,
            elicitation: {
              queue: [...prev.elicitation.queue, event],
            },
          }))
        },
        onElicitationCancelled: requestId => {
          if (!activeRef.current || currentSessionRef.current !== targetSession) {
            return
          }
          const controller = elicitationAbortRef.current.get(requestId)
          controller?.abort()
          elicitationAbortRef.current.delete(requestId)
          setAppState?.(prev => ({
            ...prev,
            elicitation: {
              queue: prev.elicitation.queue.filter(
                item => String(item.requestId) !== requestId,
              ),
            },
          }))
        },
        onConnected: () => {
          if (!activeRef.current || currentSessionRef.current !== targetSession) {
            return
          }
          logForDebugging('[useSSHSession] connected')
          isConnectedRef.current = true
          if (!hadBootstrappedRef.current && targetSession.sshRemoteToken === undefined) {
            void refreshMcpStatusFromManager(manager)
          }
        },
        onDisconnected: reason => {
          if (!activeRef.current || currentSessionRef.current !== targetSession) {
            return
          }
          const stderr = targetSession.getStderrTail().trim()
          const connected = isConnectedRef.current
          const exitCode = targetSession.proc.exitCode
          isConnectedRef.current = false
          isReadyRef.current = false
          resolveReadyWaiters(false)
          setIsReady(false)
          setIsLoading(false)
          clearPermissionRequests()
          clearRemoteRuntimeState()

          const canAutoReconnect =
            !manualDisconnectRef.current &&
            Boolean(targetSession.reconnect) &&
            !targetSession.noSessionPersistence &&
            hadBootstrappedRef.current &&
            exitCode !== 0

          if (canAutoReconnect) {
            logForDebugging(
              '[useSSHSession] unexpected SSH disconnect; starting auto-reconnect',
            )
            targetSession.proxy.stop()
            appendNotice(
              `SSH connection lost${reason ? ` (${reason})` : ''} — attempting to reconnect…`,
              'warning',
            )
            void attemptReconnect(targetSession).then(result => {
              if (!result.ok && activeRef.current && !manualDisconnectRef.current) {
                appendNotice(result.message, 'warning')
              }
            })
            return
          }

          logForDebugging('[useSSHSession] ssh process exited (giving up)')
          setRemoteSessionId(null)
          let msg = reason
            ? `SSH session disconnected: ${reason}`
            : connected
              ? 'Remote session ended.'
              : 'SSH session failed before connecting.'
          // Surface remote stderr if it looks like an error (pre-connect always,
          // post-connect only on nonzero exit — normal --verbose noise otherwise).
          if (stderr && (!connected || exitCode !== 0)) {
            msg += `\nRemote stderr (exit ${exitCode ?? 'signal ' + targetSession.proc.signalCode}):\n${stderr}`
          }
          void gracefulShutdown(1, 'other', { finalMessage: msg })
        },
        onError: error => {
          if (!activeRef.current || currentSessionRef.current !== targetSession) {
            return
          }
          logForDebugging(`[useSSHSession] error: ${error.message}`)
        },
      })

      managerRef.current = manager
      manager.connect()
    }

    wireSessionRef.current = wireSession
    wireSession(session)

    return () => {
      logForDebugging('[useSSHSession] cleanup')
      activeRef.current = false
      manualDisconnectRef.current = true
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current)
        reconnectTimerRef.current = null
      }
      managerRef.current?.disconnect()
      currentSessionRef.current?.proxy.stop()
      clearPermissionRequests()
      clearRemoteRuntimeState()
      clearRemoteAutoCompactOverride()
      managerRef.current = null
      isReadyRef.current = false
      resolveReadyWaiters(false)
      if (!isShuttingDown()) {
        clearResumeHintRef.current?.()
        clearResumeHintRef.current = null
      }
    }
  }, [
    session,
    setMessages,
    setIsLoading,
    setAppState,
    setToolUseConfirmQueue,
    setStreamingToolUses,
    setStreamMode,
    setInProgressToolUseIDs,
    setResponseLength,
    onStreamingText,
    clearToolRuntimeState,
    clearPermissionRequests,
    clearRemoteRuntimeState,
    clearRemoteAutoCompactOverride,
    resolveReadyWaiters,
    updateRemoteTasks,
    registerResumeHint,
    refreshMcpStatusFromManager,
    refreshRemoteSettingsFromManager,
    appendNotice,
    attemptReconnect,
  ])

  const waitForReady = useCallback(
    (signal?: AbortSignal): Promise<boolean> => {
      if (!session || !managerRef.current) return Promise.resolve(false)
      if (isReadyRef.current) return Promise.resolve(true)
      if (signal?.aborted) return Promise.resolve(false)
      return new Promise(resolve => {
        let settled = false
        const done = (ready: boolean) => {
          if (settled) return
          settled = true
          readyWaitersRef.current.delete(done)
          signal?.removeEventListener('abort', onAbort)
          resolve(ready)
        }
        const onAbort = () => done(false)
        readyWaitersRef.current.add(done)
        signal?.addEventListener('abort', onAbort, { once: true })
        if (isReadyRef.current) done(true)
      })
    },
    [session],
  )

  const sendMessage = useCallback(
    async (
      content: RemoteMessageContent,
      options: { uuid: string },
    ): Promise<boolean> => {
      const m = managerRef.current
      if (!m || !isReadyRef.current) return false
      messageUuidCacheRef.current.remember(options.uuid)
      setIsLoading(true)
      const sent = await m.sendMessage(content, options)
      if (!sent) setIsLoading(false)
      return sent
    },
    [setIsLoading],
  )

  const setPermissionMode = useCallback(
    async (mode: PermissionMode): Promise<PermissionModeChangeResult> => {
      const manager = managerRef.current
      if (!manager) {
        return { success: false, error: 'SSH session is not connected' }
      }
      const res = await manager.setPermissionMode(mode)
      if (res.success) {
        permissionModeRef.current = mode
      }
      return res
    },
    [],
  )

  const runShellCommand = useCallback(
    (
      command: string,
      signal: AbortSignal,
    ): Promise<RemoteShellCommandResult> => {
      const manager = managerRef.current
      if (!manager) {
        return Promise.reject(new Error('SSH session is not connected'))
      }
      return manager.runShellCommand(command, signal)
    },
    [],
  )

  const cancelRequest = useCallback(() => {
    managerRef.current?.sendInterrupt()
    setIsLoading(false)
    clearToolRuntimeState()
  }, [clearToolRuntimeState, setIsLoading])

  const disconnect = useCallback(() => {
    manualDisconnectRef.current = true
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current)
      reconnectTimerRef.current = null
    }
    managerRef.current?.disconnect()
    currentSessionRef.current?.proxy.stop()
    managerRef.current = null
    isConnectedRef.current = false
    isReadyRef.current = false
    remoteModelRef.current = undefined
    remoteEffortRef.current = undefined
    remoteAutoCompactWindowRef.current = undefined
    resolveReadyWaiters(false)
    setIsReady(false)
    setIsLoading(false)
    setRemoteSessionId(null)
    clearPermissionRequests()
    clearRemoteRuntimeState()
    clearRemoteAutoCompactOverride()
  }, [
    clearPermissionRequests,
    clearRemoteRuntimeState,
    clearRemoteAutoCompactOverride,
    resolveReadyWaiters,
    setIsLoading,
  ])

  useEffect(() => {
    if (!session || !isReady) return
    setRemoteTaskControl(
      createRemoteTaskControl(request => {
        const manager = managerRef.current
        if (!manager) {
          return Promise.reject(new Error('SSH session is not connected'))
        }
        return manager.sendTaskControlRequest(request)
      }),
    )
    return () => setRemoteTaskControl(null)
  }, [session, isReady])

  const getPermissionMode = useCallback(() => permissionModeRef.current, [])

  const getPermissionModeRevision = useCallback(
    () => permissionModeRevisionRef.current,
    [],
  )

  const remoteFileSuggestionProvider = useMemo<
    RemoteFileSuggestionProvider | undefined
  >(() => {
    if (!session || !isReady) return undefined
    return (request, signal) => {
      const manager = managerRef.current
      if (!manager) {
        return Promise.reject(new Error('SSH session is not connected'))
      }
      return manager.getFileSuggestions(request, signal)
    }
  }, [session, isReady])

  const managedSSHRemotePermissions = useMemo<
    ManagedSSHRemotePermissions | undefined
  >(() => {
    if (!session || !isReady) return undefined
    return {
      async getDirectorySuggestions(query, signal) {
        const manager = managerRef.current
        if (!manager) {
          return Promise.reject(new Error('SSH session is not connected'))
        }
        const response = await manager.getFileSuggestions(
          { query, mode: 'path', limit: 10 },
          signal,
        )
        return response.items.filter(item => item.kind === 'directory')
      },
      getPermissions() {
        const manager = managerRef.current
        if (!manager) {
          return Promise.reject(new Error('SSH session is not connected'))
        }
        return manager.getPermissions()
      },
      updatePermissions(update) {
        const manager = managerRef.current
        if (!manager) {
          return Promise.reject(new Error('SSH session is not connected'))
        }
        return manager.updatePermissions(update)
      },
    }
  }, [session, isReady])

  const remoteSessionControl = useMemo<RemoteSessionControl | undefined>(() => {
    if (!session) return undefined
    const requireManager = () => {
      const manager = managerRef.current
      if (!manager) throw new Error('SSH session is not connected')
      return manager
    }
    return {
      async setModel(model, effort) {
        const manager = requireManager()
        const res = await manager.sendControlRequest<{ model?: string }>({
          subtype: 'set_model',
          model: model ?? 'default',
        })
        remoteModelRef.current =
          model === null || model === 'default'
            ? 'default'
            : (res.model ?? model)
        if (effort !== undefined) {
          await manager.sendControlRequest({
            subtype: 'apply_flag_settings',
            settings: { effortLevel: effort },
          })
          remoteEffortRef.current = effort
        }
        void refreshRemoteSettingsFromManager(manager)
        return res
      },
      async setEffort(effort) {
        const manager = requireManager()
        await manager.sendControlRequest({
          subtype: 'apply_flag_settings',
          settings: { effortLevel: effort },
        })
        remoteEffortRef.current = effort
        setAppState?.(prev => ({
          ...prev,
          effortValue:
            effort === null ? undefined : parseEffortValue(effort),
        }))
      },
      async setAutoCompactWindow(window) {
        const manager = requireManager()
        await manager.sendControlRequest({
          subtype: 'apply_flag_settings',
          settings: { autoCompactWindow: window },
        })
        remoteAutoCompactWindowRef.current = window
        applyLocalRemoteAutoCompactWindow(window)
      },
      async getMcpStatus() {
        return refreshMcpStatusFromManager(requireManager())
      },
      async reconnectMcpServer(serverName) {
        const manager = requireManager()
        await manager.sendControlRequest({
          subtype: 'mcp_reconnect',
          serverName,
        })
        await refreshMcpStatusFromManager(manager)
      },
      async toggleMcpServer(serverName, enabled) {
        const manager = requireManager()
        await manager.sendControlRequest({
          subtype: 'mcp_toggle',
          serverName,
          enabled,
        })
        await refreshMcpStatusFromManager(manager)
      },
      async getContextUsage(includeDetails = true) {
        return requireManager().sendControlRequest<
          import('../utils/analyzeContext.js').ContextData
        >({
          subtype: 'get_context_usage',
          include_details: includeDetails,
        })
      },
      async rewindFiles(userMessageId, dryRun = false) {
        return requireManager().sendControlRequest({
          subtype: 'rewind_files',
          user_message_id: userMessageId,
          dry_run: dryRun,
        })
      },
      async rewindConversation(targetMessageUuid, lastSeenUserMessageUuid) {
        return requireManager().sendControlRequest({
          subtype: 'rewind_conversation',
          target_message_uuid: targetMessageUuid,
          last_seen_user_message_uuid: lastSeenUserMessageUuid,
        })
      },
      async getWorkspaceDiff() {
        return requireManager().sendControlRequest({
          subtype: 'get_workspace_diff',
        })
      },
      async setCwd(path, options) {
        const res = await requireManager().sendControlRequest<
          Awaited<ReturnType<RemoteSessionControl['setCwd']>>
        >({
          subtype: 'set_cwd',
          path,
          ...(options?.trustAccepted
            ? {
                trust_accepted: true,
                trusted_directory: options.trustedDirectory,
              }
            : {}),
        })
        if (res.status === 'ok') {
          remoteCwdRef.current = res.cwd
          if (currentSessionRef.current && remoteSessionIdRef.current) {
            registerResumeHint(
              currentSessionRef.current,
              remoteSessionIdRef.current,
            )
          }
        }
        return res
      },
      async clearConversation(name) {
        const manager = requireManager()
        const cmd = name ? `/clear ${name}` : '/clear'
        const sent = await manager.sendMessage(cmd, { uuid: randomUUID() })
        if (!sent) throw new Error('SSH session is not ready')
        setMessages(() => [])
        messageUuidCacheRef.current.clear()
        remoteCwdRef.current = currentSessionRef.current?.remoteCwd
        setAppState?.(prev =>
          prev.goalStatus.active
            ? { ...prev, goalStatus: { active: false } }
            : prev,
        )
        resetCostState()
      },
      async reconnect() {
        const current = currentSessionRef.current
        if (!current) {
          return { ok: false, message: 'No SSH session to reconnect.' }
        }
        managerRef.current?.disconnect()
        current.proxy.stop()
        return attemptReconnect(current, { maxAttempts: 1 })
      },
    }
  }, [
    session,
    applyLocalRemoteAutoCompactWindow,
    refreshMcpStatusFromManager,
    refreshRemoteSettingsFromManager,
    registerResumeHint,
    setAppState,
    setMessages,
    attemptReconnect,
  ])

  return useMemo(
    () => ({
      isRemoteMode,
      isReady,
      waitForReady,
      remoteSessionId,
      remoteFileSuggestionProvider,
      managedSSHRemotePermissions,
      remoteSessionControl,
      sendMessage,
      setPermissionMode,
      runShellCommand,
      cancelRequest,
      disconnect,
      permissionMode,
      permissionModeRevision,
      getPermissionMode,
      getPermissionModeRevision,
    }),
    [
      isRemoteMode,
      isReady,
      waitForReady,
      remoteSessionId,
      remoteFileSuggestionProvider,
      managedSSHRemotePermissions,
      remoteSessionControl,
      sendMessage,
      setPermissionMode,
      runShellCommand,
      cancelRequest,
      disconnect,
      permissionMode,
      permissionModeRevision,
      getPermissionMode,
      getPermissionModeRevision,
    ],
  )
}
