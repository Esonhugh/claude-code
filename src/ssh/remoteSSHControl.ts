import { join } from 'node:path'
import type {
  SDKControlRequest,
  SDKControlSSHFileSuggestionsRequest,
  SDKControlSSHListTreeRequest,
  SDKControlSSHReadFileRequest,
  SDKControlSSHUploadFileRequest,
  StdoutMessage,
} from '../entrypoints/sdk/controlTypes.js'
import type { ToolPermissionContext } from '../Tool.js'
import type { AppState } from '../state/AppState.js'
import {
  SDKControlReplayHistoryRequestSchema,
  SDKControlSSHAgentIssuersRequestSchema,
  SDKControlSSHAgentTranscriptRequestSchema,
  SDKControlSSHFileSuggestionsRequestSchema,
  SDKControlSSHForkSessionRequestSchema,
  SDKControlSSHListTreeRequestSchema,
  SDKControlSSHPermissionsRequestSchema,
  SDKControlSSHReadFileRequestSchema,
  SDKControlSSHUpdatePermissionsRequestSchema,
  SDKControlSSHUploadFileRequestSchema,
} from '../entrypoints/sdk/controlSchemas.js'
import type {
  SDKControlSSHPermissionUpdate,
  SDKControlSSHPermissionsResponse,
  SDKControlSSHUpdatePermissionsRequest,
} from '../entrypoints/sdk/controlTypes.js'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import {
  findAgentIssuers,
  forkSessionWithInfo,
  readAgentTranscript,
  readTranscript,
} from '../web/history.js'
import type { Message } from '../types/message.js'
import { errorMessage } from '../utils/errors.js'
import {
  queryRemoteWorkspaceTree,
  readRemoteFileSlice,
  uploadRemoteFileChunk,
  type RemoteFileAccessDependencies,
} from './remoteFileAccess.js'
import {
  assertManagedSSHCapability,
  queryRemoteFileSuggestions,
  type RemoteFileSuggestionDependencies,
} from './remoteFileSuggestions.js'
import { buildSSHHistoryReplay } from './remoteHistoryReplay.js'
import {
  applySSHPermissionOverlayUpdate,
  readSSHPermissionRuntimeState,
} from './managedSSHPermissions.js'
import {
  applyPermissionUpdate,
} from '../utils/permissions/PermissionUpdate.js'
import {
  addDirHelpMessage,
  validateDirectoryForWorkspace,
} from '../commands/add-dir/validation.js'

type QueryFileSuggestions = (
  request: SDKControlSSHFileSuggestionsRequest,
  dependencies: RemoteFileSuggestionDependencies,
) => ReturnType<typeof queryRemoteFileSuggestions>

type QueryWorkspaceTree = (
  request: SDKControlSSHListTreeRequest,
  dependencies: RemoteFileAccessDependencies,
) => ReturnType<typeof queryRemoteWorkspaceTree>

type ReadFileSlice = (
  request: SDKControlSSHReadFileRequest,
  dependencies: RemoteFileAccessDependencies,
) => ReturnType<typeof readRemoteFileSlice>

type UploadFileChunk = (
  request: SDKControlSSHUploadFileRequest,
  dependencies: RemoteFileAccessDependencies,
) => ReturnType<typeof uploadRemoteFileChunk>

export class ManagedSSHControlService {
  private readonly activeFileRequests = new Map<string, AbortController>()

  constructor(
    private readonly options: {
      environment?: Record<string, string | undefined>
      getHistory: () => readonly Message[]
      getSessionId: () => string
      enqueue: (message: StdoutMessage) => void
      queryFileSuggestions?: QueryFileSuggestions
      queryWorkspaceTree?: QueryWorkspaceTree
      readFileSlice?: ReadFileSlice
      uploadFileChunk?: UploadFileChunk
      getToolPermissionContext?: () => ToolPermissionContext
      setAppState?: (f: (prev: AppState) => AppState) => void
    },
  ) {}

  handleRequest(message: SDKControlRequest): boolean {
    if (message.request.subtype === 'replay_history') {
      this.handleReplayHistory(message)
      return true
    }
    if (message.request.subtype === 'ssh_file_suggestions') {
      this.handleFileSuggestions(message)
      return true
    }
    if (message.request.subtype === 'ssh_list_tree') {
      this.handleListTree(message)
      return true
    }
    if (message.request.subtype === 'ssh_read_file') {
      this.handleReadFile(message)
      return true
    }
    if (message.request.subtype === 'ssh_upload_file') {
      this.handleUploadFile(message)
      return true
    }
    if (message.request.subtype === 'ssh_permissions') {
      this.handlePermissions(message)
      return true
    }
    if (message.request.subtype === 'ssh_update_permissions') {
      this.handleUpdatePermissions(message)
      return true
    }
    if (message.request.subtype === 'ssh_agent_transcript') {
      this.handleAgentTranscript(message)
      return true
    }
    if (message.request.subtype === 'ssh_agent_issuers') {
      this.handleAgentIssuers(message)
      return true
    }
    if (message.request.subtype === 'ssh_fork_session') {
      this.handleForkSession(message)
      return true
    }
    return false
  }

  cancel(requestId: string): boolean {
    const controller = this.activeFileRequests.get(requestId)
    if (!controller) return false
    this.activeFileRequests.delete(requestId)
    controller.abort()
    return true
  }

  shutdown(): void {
    for (const controller of this.activeFileRequests.values()) {
      controller.abort()
    }
    this.activeFileRequests.clear()
  }

  private handleReplayHistory(message: SDKControlRequest): void {
    try {
      const request = SDKControlReplayHistoryRequestSchema().parse(message.request)
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
      const replay = buildSSHHistoryReplay(this.options.getHistory(), {
        requestId: message.request_id,
        sessionId: this.options.getSessionId(),
      })
      for (const chunk of replay.chunks) this.options.enqueue(chunk)
      this.sendSuccess(message.request_id, replay.response)
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
    }
  }

  private handlePermissions(message: SDKControlRequest): void {
    try {
      const request = SDKControlSSHPermissionsRequestSchema().parse(message.request)
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
      const context = this.options.getToolPermissionContext?.()
      if (!context) throw new Error('Permission state is unavailable')
      this.sendSuccess(
        message.request_id,
        readSSHPermissionRuntimeState(context) as unknown as SDKControlSSHPermissionsResponse,
      )
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
    }
  }

  private handleUpdatePermissions(message: SDKControlRequest): void {
    let request: SDKControlSSHUpdatePermissionsRequest
    try {
      request = SDKControlSSHUpdatePermissionsRequestSchema().parse(
        message.request,
      ) as SDKControlSSHUpdatePermissionsRequest
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
      const getContext = this.options.getToolPermissionContext
      const setAppState = this.options.setAppState
      if (!getContext || !setAppState) throw new Error('Permission state is unavailable')
      if (request.update.type === 'addDirectories') {
        void Promise.all(
          request.update.directories.map(directory =>
            validateDirectoryForWorkspace(directory, getContext()),
          ),
        )
          .then(results => {
            const directories = results.map(result => {
              if (result.resultType !== 'success') {
                throw new Error(addDirHelpMessage(result))
              }
              return result.absolutePath
            })
            this.applyPermissionUpdate(
              message.request_id,
              {
                type: 'addDirectories',
                directories,
              },
              getContext,
              setAppState,
            )
          })
          .catch(error => {
            this.sendError(message.request_id, errorMessage(error))
          })
        return
      }
      this.applyPermissionUpdate(
        message.request_id,
        request.update,
        getContext,
        setAppState,
      )
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
    }
  }

  private applyPermissionUpdate(
    requestId: string,
    update: SDKControlSSHPermissionUpdate,
    getContext: () => ToolPermissionContext,
    setAppState: (f: (prev: AppState) => AppState) => void,
  ): void {
    try {
      const overlay = applySSHPermissionOverlayUpdate(update)
      let nextContext = getContext()
      setAppState(prev => {
        nextContext = applyPermissionUpdate(
          prev.toolPermissionContext,
          overlayUpdateToPermissionUpdate(update),
        )
        return {
          ...prev,
          toolPermissionContext: nextContext,
        }
      })
      this.sendSuccess(requestId, {
        overlay,
        ...readSSHPermissionRuntimeState(nextContext),
      })
    } catch (error) {
      this.sendError(requestId, errorMessage(error))
    }
  }

  private runAsyncRequest(
    requestId: string,
    run: (signal: AbortSignal) => Promise<Record<string, unknown>>,
  ): void {
    const previous = this.activeFileRequests.get(requestId)
    previous?.abort()
    const controller = new AbortController()
    this.activeFileRequests.set(requestId, controller)
    void run(controller.signal)
      .then(response => {
        if (
          controller.signal.aborted ||
          this.activeFileRequests.get(requestId) !== controller
        ) {
          return
        }
        this.sendSuccess(requestId, response)
      })
      .catch(error => {
        if (
          controller.signal.aborted ||
          this.activeFileRequests.get(requestId) !== controller
        ) {
          return
        }
        this.sendError(requestId, errorMessage(error))
      })
      .finally(() => {
        if (this.activeFileRequests.get(requestId) === controller) {
          this.activeFileRequests.delete(requestId)
        }
      })
  }

  private fileAccessDependencies(signal: AbortSignal): RemoteFileAccessDependencies {
    return {
      signal,
      sessionId: this.options.getSessionId(),
      getHistory: this.options.getHistory,
      getToolPermissionContext: this.options.getToolPermissionContext,
    }
  }

  private handleFileSuggestions(message: SDKControlRequest): void {
    let request: SDKControlSSHFileSuggestionsRequest
    try {
      request = SDKControlSSHFileSuggestionsRequestSchema().parse(message.request)
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
      return
    }
    const query = this.options.queryFileSuggestions ?? queryRemoteFileSuggestions
    this.runAsyncRequest(message.request_id, signal => query(request, { signal }))
  }

  private handleListTree(message: SDKControlRequest): void {
    let request: SDKControlSSHListTreeRequest
    try {
      request = SDKControlSSHListTreeRequestSchema().parse(message.request)
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
      return
    }
    const query = this.options.queryWorkspaceTree ?? queryRemoteWorkspaceTree
    this.runAsyncRequest(message.request_id, signal =>
      query(request, this.fileAccessDependencies(signal)),
    )
  }

  private handleReadFile(message: SDKControlRequest): void {
    let request: SDKControlSSHReadFileRequest
    try {
      request = SDKControlSSHReadFileRequestSchema().parse(message.request)
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
      return
    }
    const readSlice = this.options.readFileSlice ?? readRemoteFileSlice
    this.runAsyncRequest(message.request_id, signal =>
      readSlice(request, this.fileAccessDependencies(signal)),
    )
  }

  private handleUploadFile(message: SDKControlRequest): void {
    let request: SDKControlSSHUploadFileRequest
    try {
      request = SDKControlSSHUploadFileRequestSchema().parse(message.request)
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
      return
    }
    const uploadChunk = this.options.uploadFileChunk ?? uploadRemoteFileChunk
    this.runAsyncRequest(message.request_id, signal =>
      uploadChunk(request, this.fileAccessDependencies(signal)),
    )
  }

  private handleAgentTranscript(message: SDKControlRequest): void {
    try {
      const request = SDKControlSSHAgentTranscriptRequestSchema().parse(message.request)
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
      this.runAsyncRequest(message.request_id, async () => {
        const page = await readAgentTranscript(this.options.getSessionId(), request.agent_id)
        return {
          found: Boolean(page),
          messages: page?.messages ?? [],
        }
      })
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
    }
  }

  private handleAgentIssuers(message: SDKControlRequest): void {
    try {
      const request = SDKControlSSHAgentIssuersRequestSchema().parse(message.request)
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
      this.runAsyncRequest(message.request_id, async () => {
        const issuers = await findAgentIssuers(this.options.getSessionId(), request.tool_use_ids)
        return { issuers }
      })
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
    }
  }

  private handleForkSession(message: SDKControlRequest): void {
    try {
      const request = SDKControlSSHForkSessionRequestSchema().parse(message.request)
      assertManagedSSHCapability(
        request.ssh_remote_token,
        this.options.environment,
      )
      this.runAsyncRequest(message.request_id, async () => {
        const uploadsDir = join(getClaudeConfigHomeDir(), 'web-uploads')
        const forked = await forkSessionWithInfo(
          this.options.getSessionId(),
          request.message_id,
          uploadsDir,
          {
            title: request.title,
            baseTitle: request.base_title,
            existingTitles: request.existing_titles ? new Set(request.existing_titles) : undefined,
            mode: request.mode,
            prompt: request.prompt,
          },
        )
        if (!forked) return { forked: false }
        const page = await readTranscript(forked.sessionId, undefined, 500).catch(() => undefined)
        return {
          forked: true,
          session_id: forked.sessionId,
          ...(forked.title ? { title: forked.title } : {}),
          ...(forked.cwd ? { cwd: forked.cwd } : {}),
          messages: page?.messages ?? [],
        }
      })
    } catch (error) {
      this.sendError(message.request_id, errorMessage(error))
    }
  }

  private sendSuccess(
    requestId: string,
    response: Record<string, unknown>,
  ): void {
    this.options.enqueue({
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response },
    })
  }

  private sendError(requestId: string, error: string): void {
    this.options.enqueue({
      type: 'control_response',
      response: { subtype: 'error', request_id: requestId, error },
    })
  }
}

function overlayUpdateToPermissionUpdate(update: SDKControlSSHPermissionUpdate) {
  return {
    ...update,
    destination: 'sshOverlay' as const,
  }
}
