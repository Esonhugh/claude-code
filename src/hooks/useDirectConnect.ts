import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  getFlagSettingsInline,
  setFlagSettingsInline,
} from '../bootstrap/state.js'
import type { ToolUseConfirm } from '../components/permissions/PermissionRequest.js'
import { resetCostState } from '../cost-tracker.js'
import { createRemoteToolUseConfirm } from '../remote/remotePermissionBridge.js'
import {
  applyRemoteTaskEvent,
  createRemoteTaskControl,
  setRemoteTaskControl,
} from '../remote/remoteTaskControl.js'
import {
  convertSDKMessage,
  isSessionEndMessage,
} from '../remote/sdkMessageAdapter.js'
import {
  type DirectConnectConfig,
  DirectConnectSessionManager,
} from '../server/directConnectManager.js'
import type { AppState } from '../state/AppStateStore.js'
import type { Tool, ToolUseContext } from '../Tool.js'
import type { Message as MessageType } from '../types/message.js'
import { logForDebugging } from '../utils/debug.js'
import { parseEffortValue } from '../utils/effort.js'
import { gracefulShutdown } from '../utils/gracefulShutdown.js'
import type { PermissionMode } from '../utils/permissions/PermissionMode.js'
import { settingsChangeDetector } from '../utils/settings/changeDetector.js'
import type { RemoteMessageContent } from '../utils/teleport/api.js'

type RemoteSessionControl = NonNullable<ToolUseContext['remoteSessionControl']>

type UseDirectConnectResult = {
  isRemoteMode: boolean
  remoteSessionControl?: RemoteSessionControl
  setPermissionMode: (
    mode: PermissionMode,
  ) => Promise<{ success: true } | { success: false; error: string }>
  sendMessage: (content: RemoteMessageContent) => Promise<boolean>
  cancelRequest: () => void
  disconnect: () => void
}

type UseDirectConnectProps = {
  config: DirectConnectConfig | undefined
  setMessages: React.Dispatch<React.SetStateAction<MessageType[]>>
  setIsLoading: (loading: boolean) => void
  setToolUseConfirmQueue: React.Dispatch<React.SetStateAction<ToolUseConfirm[]>>
  tools: Tool[]
  setAppState?: (f: (prev: AppState) => AppState) => void
}

export function useDirectConnect({
  config,
  setMessages,
  setIsLoading,
  setToolUseConfirmQueue,
  tools,
  setAppState,
}: UseDirectConnectProps): UseDirectConnectResult {
  const isRemoteMode = !!config

  const managerRef = useRef<DirectConnectSessionManager | null>(null)
  const hasReceivedInitRef = useRef(false)
  const isConnectedRef = useRef(false)
  const remoteTasksRef = useRef<AppState['remoteTasks']>({})
  const hadRemoteAutoCompactOverrideRef = useRef(false)
  const setAppStateRef = useRef(setAppState)
  setAppStateRef.current = setAppState

  const applyLocalRemoteAutoCompactWindow = useCallback(
    (window: number | 'auto' | null) => {
      const current = getFlagSettingsInline()
      if (window === null) {
        if (!hadRemoteAutoCompactOverrideRef.current || !current) return
        const next = { ...current }
        delete next.autoCompactWindow
        setFlagSettingsInline(Object.keys(next).length > 0 ? next : null)
        hadRemoteAutoCompactOverrideRef.current = false
        settingsChangeDetector.notifyChange('flagSettings')
        return
      }
      if (current?.autoCompactWindow === window) {
        hadRemoteAutoCompactOverrideRef.current = true
        return
      }
      setFlagSettingsInline({ ...(current ?? {}), autoCompactWindow: window })
      hadRemoteAutoCompactOverrideRef.current = true
      settingsChangeDetector.notifyChange('flagSettings')
    },
    [],
  )

  const clearRemoteAutoCompactOverride = useCallback(() => {
    if (!hadRemoteAutoCompactOverrideRef.current) return
    const current = getFlagSettingsInline()
    hadRemoteAutoCompactOverrideRef.current = false
    if (!current || !('autoCompactWindow' in current)) return
    const next = { ...current }
    delete next.autoCompactWindow
    setFlagSettingsInline(Object.keys(next).length > 0 ? next : null)
    settingsChangeDetector.notifyChange('flagSettings')
  }, [])

  // Keep a ref to tools so the WebSocket callback doesn't go stale
  const toolsRef = useRef(tools)
  useEffect(() => {
    toolsRef.current = tools
  }, [tools])

  useEffect(() => {
    if (!config) {
      return
    }

    hasReceivedInitRef.current = false
    logForDebugging(`[useDirectConnect] Connecting to ${config.wsUrl}`)

    const manager = new DirectConnectSessionManager(config, {
      onMessage: sdkMessage => {
        if ((sdkMessage as { type?: string }).type === 'conversation_reset') {
          setMessages(() => [])
          remoteTasksRef.current = {}
          setAppStateRef.current?.(prev => ({
            ...prev,
            remoteTasks: {},
            remoteBackgroundTaskCount: 0,
            ...(prev.goalStatus.active ? { goalStatus: { active: false } } : {}),
          }))
          return
        }

        if (isSessionEndMessage(sdkMessage)) {
          setIsLoading(false)
        }

        if (sdkMessage.type === 'system' && sdkMessage.subtype === 'init') {
          if (
            'model' in sdkMessage &&
            typeof sdkMessage.model === 'string' &&
            sdkMessage.model
          ) {
            const remoteModel = sdkMessage.model
            setAppStateRef.current?.(prev =>
              prev.mainLoopModelForSession === remoteModel
                ? prev
                : { ...prev, mainLoopModelForSession: remoteModel },
            )
          }
          // Skip duplicate init messages (server sends one per turn)
          if (hasReceivedInitRef.current) {
            return
          }
          hasReceivedInitRef.current = true
        }

        if (
          sdkMessage.type === 'system' &&
          sdkMessage.subtype === 'status' &&
          sdkMessage.permissionMode
        ) {
          const nextMode = sdkMessage.permissionMode
          setAppStateRef.current?.(prev =>
            prev.toolPermissionContext.mode === nextMode
              ? prev
              : {
                  ...prev,
                  toolPermissionContext: {
                    ...prev.toolPermissionContext,
                    mode: nextMode,
                  },
                },
          )
        }

        const remoteTasks = applyRemoteTaskEvent(remoteTasksRef.current, sdkMessage)
        if (remoteTasks !== remoteTasksRef.current) {
          remoteTasksRef.current = remoteTasks
          setAppStateRef.current?.(prev => ({
            ...prev,
            remoteTasks,
            remoteBackgroundTaskCount: Object.keys(remoteTasks).length,
          }))
          return
        }

        const converted = convertSDKMessage(sdkMessage, {
          convertToolResults: true,
        })
        if (converted.type === 'message') {
          setMessages(prev => [...prev, converted.message])
        }
      },
      onPermissionRequest: (request, requestId) => {
        logForDebugging(
          `[useDirectConnect] Permission request for tool: ${request.tool_name}`,
        )

        const toolUseConfirm = createRemoteToolUseConfirm({
          request,
          requestId,
          tools: toolsRef.current,
          respond: (id, response) => manager.respondToPermissionRequest(id, response),
          setToolUseConfirmQueue,
          setIsLoading,
          interruptOnAbort: true,
          resumeLoadingOnReject: true,
        })

        setToolUseConfirmQueue(queue => [...queue, toolUseConfirm])
        setIsLoading(false)
      },
      onPermissionCancelled: (requestId, toolUseId) => {
        logForDebugging(
          `[useDirectConnect] Permission request cancelled: ${requestId}`,
        )
        const idToRemove = toolUseId ?? requestId
        setToolUseConfirmQueue(queue =>
          queue.filter(item => item.toolUseID !== idToRemove),
        )
        setIsLoading(true)
      },
      onConnected: () => {
        logForDebugging('[useDirectConnect] Connected')
        isConnectedRef.current = true
        setRemoteTaskControl(
          createRemoteTaskControl(request => manager.sendTaskControlRequest(request)),
        )
      },
      onDisconnected: () => {
        logForDebugging('[useDirectConnect] Disconnected')
        setRemoteTaskControl(null)
        clearRemoteAutoCompactOverride()
        if (!isConnectedRef.current) {
          // Never connected — connection failure (e.g. auth rejected)
          process.stderr.write(
            `\nFailed to connect to server at ${config.wsUrl}\n`,
          )
        } else {
          // Was connected then lost — server process exited or network dropped
          process.stderr.write('\nServer disconnected.\n')
        }
        isConnectedRef.current = false
        void gracefulShutdown(1)
        setIsLoading(false)
      },
      onError: error => {
        logForDebugging(`[useDirectConnect] Error: ${error.message}`)
      },
    })

    managerRef.current = manager
    manager.connect()

    return () => {
      logForDebugging('[useDirectConnect] Cleanup - disconnecting')
      setRemoteTaskControl(null)
      clearRemoteAutoCompactOverride()
      manager.disconnect()
      managerRef.current = null
    }
  }, [
    config,
    clearRemoteAutoCompactOverride,
    setMessages,
    setIsLoading,
    setToolUseConfirmQueue,
  ])

  const sendMessage = useCallback(
    async (content: RemoteMessageContent): Promise<boolean> => {
      const manager = managerRef.current
      if (!manager) {
        return false
      }

      setIsLoading(true)

      return manager.sendMessage(content)
    },
    [setIsLoading],
  )

  const setPermissionMode = useCallback(
    async (
      mode: PermissionMode,
    ): Promise<{ success: true } | { success: false; error: string }> => {
      const manager = managerRef.current
      if (!manager) {
        return {
          success: false,
          error: 'Direct Connect session is not connected',
        }
      }
      try {
        await manager.sendTaskControlRequest({
          subtype: 'set_permission_mode',
          mode,
        })
        return { success: true }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
    [],
  )

  // Cancel the current request
  const cancelRequest = useCallback(() => {
    // Send interrupt signal to the server
    managerRef.current?.sendInterrupt()

    setIsLoading(false)
  }, [setIsLoading])

  const disconnect = useCallback(() => {
    setRemoteTaskControl(null)
    clearRemoteAutoCompactOverride()
    managerRef.current?.disconnect()
    managerRef.current = null
    isConnectedRef.current = false
  }, [clearRemoteAutoCompactOverride])

  const remoteSessionControl = useMemo<RemoteSessionControl | undefined>(() => {
    if (!config) return undefined
    const requireManager = () => {
      const manager = managerRef.current
      if (!manager) {
        throw new Error('Direct Connect session is not connected')
      }
      return manager
    }
    const call = async <T,>(request: Record<string, unknown>): Promise<T> =>
      (await requireManager().sendTaskControlRequest(request)) as T
    return {
      async setModel(model, effort) {
        const res = await call<{ model?: string }>({
          subtype: 'set_model',
          model: model ?? 'default',
        })
        if (effort !== undefined) {
          await call({
            subtype: 'apply_flag_settings',
            settings: { effortLevel: effort },
          })
        }
        return res
      },
      async setEffort(effort) {
        await call({
          subtype: 'apply_flag_settings',
          settings: { effortLevel: effort },
        })
        setAppStateRef.current?.(prev => ({
          ...prev,
          effortValue:
            effort === null ? undefined : parseEffortValue(effort),
        }))
      },
      async setAutoCompactWindow(window) {
        await call({
          subtype: 'apply_flag_settings',
          settings: { autoCompactWindow: window },
        })
        applyLocalRemoteAutoCompactWindow(window)
      },
      async getMcpStatus() {
        return call<{ mcpServers?: Array<Record<string, unknown>> }>({
          subtype: 'mcp_status',
        })
      },
      async reconnectMcpServer(serverName) {
        await call({ subtype: 'mcp_reconnect', serverName })
      },
      async toggleMcpServer(serverName, enabled) {
        await call({ subtype: 'mcp_toggle', serverName, enabled })
      },
      async getContextUsage(includeDetails = true) {
        return call<import('../utils/analyzeContext.js').ContextData>({
          subtype: 'get_context_usage',
          include_details: includeDetails,
        })
      },
      async rewindFiles(userMessageId, dryRun = false) {
        return call({
          subtype: 'rewind_files',
          user_message_id: userMessageId,
          dry_run: dryRun,
        })
      },
      async rewindConversation(targetMessageUuid, lastSeenUserMessageUuid) {
        return call({
          subtype: 'rewind_conversation',
          target_message_uuid: targetMessageUuid,
          last_seen_user_message_uuid: lastSeenUserMessageUuid,
        })
      },
      async getWorkspaceDiff() {
        return call({ subtype: 'get_workspace_diff' })
      },
      async setCwd(path, options) {
        return call<Awaited<ReturnType<RemoteSessionControl['setCwd']>>>({
          subtype: 'set_cwd',
          path,
          ...(options?.trustAccepted
            ? {
                trust_accepted: true,
                trusted_directory: options.trustedDirectory,
              }
            : {}),
        })
      },
      async clearConversation(name) {
        const manager = requireManager()
        const cmd = name ? `/clear ${name}` : '/clear'
        const sent = manager.sendMessage(cmd)
        if (!sent) throw new Error('Direct Connect session is not ready')
        setMessages(() => [])
        remoteTasksRef.current = {}
        setAppStateRef.current?.(prev => ({
          ...prev,
          remoteTasks: {},
          remoteBackgroundTaskCount: 0,
          ...(prev.goalStatus.active ? { goalStatus: { active: false } } : {}),
        }))
        resetCostState()
      },
      async reconnect() {
        return {
          ok: false,
          message: 'Reconnect is not supported for Direct Connect sessions.',
        }
      },
    }
  }, [config, applyLocalRemoteAutoCompactWindow, setMessages])

  // Same stability concern as useRemoteSession — memoize so consumers
  // that depend on the result object don't see a fresh reference per render.
  return useMemo(
    () => ({
      isRemoteMode,
      remoteSessionControl,
      setPermissionMode,
      sendMessage,
      cancelRequest,
      disconnect,
    }),
    [
      isRemoteMode,
      remoteSessionControl,
      setPermissionMode,
      sendMessage,
      cancelRequest,
      disconnect,
    ],
  )
}
