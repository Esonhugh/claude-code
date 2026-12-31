import type {
  SDKMessage,
  SDKUserMessage,
  PermissionMode,
  McpServerConfigForProcessTransport,
  McpServerStatus,
  McpSetServersResult,
  RewindFilesResult,
  SlashCommand,
  AgentInfo,
  ModelInfo,
  AccountInfo,
  HookEvent,
  AgentDefinition,
  PermissionUpdate,
  PermissionBehavior,
  PermissionRuleValue,
  FastModeState,
  FastModeDisabledReason,
} from './coreTypes.generated.js'

// Keep alive
export type SDKKeepAliveMessage = {
  type: 'keep_alive'
}

// Environment variables update
export type SDKUpdateEnvironmentVariablesMessage = {
  type: 'update_environment_variables'
  variables: Record<string, string>
}

// Hook callback matcher
export type SDKHookCallbackMatcher = {
  matcher?: string
  hookCallbackIds: string[]
  timeout?: number
  onFailure?: 'continue' | 'block'
}

// Control Request inner types - use `subtype` as discriminant (matches recovered code)
export type SDKLocalPlugin = {
  type: 'local'
  path: string
  skipMcpDiscovery?: boolean
  requiredByOrganization?: boolean
}

export type SDKControlInitializeRequest = {
  subtype: 'initialize'
  /** Launch-scoped; requires --await-initialize to load from stdin. */
  plugins?: SDKLocalPlugin[]
  protocolVersion?: string
  hooks?: Record<string, unknown>
  /** Launch-scoped; requires --await-initialize to load from stdin. */
  mcpServers?: Record<string, McpServerConfigForProcessTransport>
  /** Launch-scoped; requires --await-initialize and --initialize-fields settings. */
  settings?: Record<string, unknown>
  /** Launch-scoped; requires --await-initialize and --managed-settings-in-initialize. */
  managedSettings?: Record<string, unknown>
  /** Launch-scoped; requires --await-initialize and --initialize-fields disallowedTools. */
  disallowedTools?: string[]
  /** Launch-scoped; requires --await-initialize and --initialize-fields additionalDirectories. */
  additionalDirectories?: string[]
  askWhenAutoModeCannotCheck?: boolean
  sdkMcpServers?: unknown[]
  hookCallbackMatchers?: SDKHookCallbackMatcher[]
  agents?: Record<string, AgentDefinition>
  permissionUpdates?: PermissionUpdate[]
  loginWithClaudeAi?: boolean
  promptSuggestions?: boolean
  agentProgressSummaries?: boolean
  forwardSubagentText?: boolean
  [key: string]: unknown
}

export type SDKControlInitializeResponse = {
  /** Whether every listed plugin belongs to the process launch paths. */
  plugins_applied?: boolean
  /** Whether launch-scoped mcpServers were applied on this initialize. */
  mcp_servers_applied?: boolean
  /** Whether launch-scoped settings were applied on this initialize. */
  settings_applied?: boolean
  /** Whether launch-scoped disallowedTools were applied on this initialize. */
  disallowed_tools_applied?: boolean
  /** Whether launch-scoped additionalDirectories were applied on this initialize. */
  additional_directories_applied?: boolean
  /** Whether launch-scoped managedSettings were applied on this initialize. */
  managed_settings_applied?: boolean
  /** Capabilities available on this initialized SDK connection. */
  capabilities?: string[]
  /** Whether onFailure on hook matchers is honored. */
  hook_on_failure_supported?: boolean
  commands: SlashCommand[]
  models: ModelInfo[]
  agents: AgentInfo[]
  account: AccountInfo
  fast_mode_state?: FastModeState
  fast_mode_disabled_reason?: FastModeDisabledReason
  /** The session's state when this reply was sent. */
  session_state?: 'idle' | 'running' | 'requires_action'
}

export type SDKControlInterruptRequest = {
  subtype: 'interrupt'
}

export type SDKControlInterruptResponse = {
  /** UUIDs of this agent's queued messages that survive the interrupt. */
  still_queued: string[]
}

export type SDKControlPermissionRequest = {
  subtype: 'can_use_tool'
  tool_name: string
  input: Record<string, unknown>
  tool_use_id: string
  permission_suggestions?: PermissionUpdate[]
  blocked_path?: string
  decision_reason?: string
  title?: string
  display_name?: string
  agent_id?: string
  description?: string
  [key: string]: unknown
}

export type SDKControlSetPermissionModeRequest = {
  subtype: 'set_permission_mode'
  mode: PermissionMode
}

export type SDKControlRunShellCommandRequest = {
  subtype: 'run_shell_command'
  command: string
  ssh_remote_token: string
}

export type SDKControlRunShellCommandResponse = {
  stdout: string
  stderr: string
  code: number
  interrupted: boolean
}

export type SDKControlReplayHistoryRequest = {
  subtype: 'replay_history'
  ssh_remote_token: string
}

export type SSHHistoryChunk = {
  type: 'ssh_history_chunk'
  request_id: string
  sequence: number
  messages: SSHHistoryMessage[]
}

export type SSHHistoryMessage = SDKMessage & { timestamp?: string }

/** @internal Sent after each local transcript write when --session-mirror is set. */
export type SDKTranscriptMirrorMessage = {
  type: 'transcript_mirror'
  filePath: string
  entries: unknown[]
}

export type SDKControlReplayHistoryResponse = {
  session_id: string
  count: number
  last_uuid?: string
}

export type SSHFileSuggestionItem = {
  path: string
  kind: 'file' | 'directory'
  score?: number
}

export type SDKControlSSHFileSuggestionsRequest = {
  subtype: 'ssh_file_suggestions'
  version: 1
  query: string
  mode: 'fuzzy' | 'path'
  show_on_empty?: boolean
  limit: number
  ssh_remote_token: string
}

export type SDKControlSSHPermissionsRequest = {
  subtype: 'ssh_permissions'
  ssh_remote_token: string
}

export type SDKControlSSHPermissionsResponse = {
  overlay: Record<string, unknown>
  rules: unknown[]
  additionalDirectories: unknown[]
}

export type SDKControlSSHPermissionUpdate =
  | {
      type: 'addRules' | 'removeRules' | 'replaceRules'
      behavior: PermissionBehavior
      rules: PermissionRuleValue[]
    }
  | { type: 'addDirectories' | 'removeDirectories'; directories: string[] }

export type SDKControlSSHUpdatePermissionsRequest = {
  subtype: 'ssh_update_permissions'
  ssh_remote_token: string
  update: SDKControlSSHPermissionUpdate
}

export type SDKControlSSHFileSuggestionsResponse = {
  items: SSHFileSuggestionItem[]
  incomplete: boolean
}

export type SSHWorkspaceTreeEntry = {
  name: string
  type: 'directory' | 'file'
}

export type SDKControlSSHListTreeRequest = {
  subtype: 'ssh_list_tree'
  version: 1
  dir: string
  ssh_remote_token: string
}

export type SDKControlSSHListTreeResponse = {
  entries: SSHWorkspaceTreeEntry[]
  truncated: boolean
}

export type SDKControlSSHReadFileRequest = {
  subtype: 'ssh_read_file'
  version: 1
  path: string
  offset?: number
  length?: number
  ssh_remote_token: string
}

export type SDKControlSSHReadFileResponse = {
  size: number
  offset: number
  data_base64: string
  eof: boolean
  resolved_path?: string
}

export type SDKControlSSHUploadFileRequest = {
  subtype: 'ssh_upload_file'
  version: 1
  name: string
  chunk_base64: string
  offset: number
  total_size: number
  upload_path?: string
  ssh_remote_token: string
}

export type SDKControlSSHUploadFileResponse = {
  path: string
  name: string
  size: number
}

export type SDKControlSetModelRequest = {
  subtype: 'set_model'
  model: string
}

export type SDKControlSetMaxThinkingTokensRequest = {
  subtype: 'set_max_thinking_tokens'
  max_thinking_tokens?: number | null
  thinking_display?: 'summarized' | 'omitted' | 'highlights' | null
}

export type SDKControlMcpStatusRequest = {
  subtype: 'mcp_status'
}

export type SDKControlMcpStatusResponse = {
  servers: McpServerStatus[]
}

export type SDKControlGetContextUsageRequest = {
  subtype: 'get_context_usage'
}

export type SDKControlGetContextUsageResponse = {
  totalTokens: number
  contextWindow: number
  percentUsed: number
}

export type SDKControlRewindFilesRequest = {
  subtype: 'rewind_files'
  message_uuid?: string
  messageId?: string
}

export type SDKControlRewindFilesResponse = RewindFilesResult

export type SDKControlCancelAsyncMessageRequest = {
  subtype: 'cancel_async_message'
  user_message_id?: string
  messageId?: string
}

export type SDKControlCancelAsyncMessageResponse = {
  success: boolean
}

export type SDKControlSeedReadStateRequest = {
  subtype: 'seed_read_state'
  files: Record<string, string | { content: string; mtime?: number }>
}

export type SDKHookCallbackRequest = {
  subtype: 'hook_callback'
  hookCallbackId: string
  hookEvent: HookEvent
  response: Record<string, unknown>
}

export type SDKControlMcpMessageRequest = {
  subtype: 'mcp_message'
  server_name?: string
  serverName?: string
  message: unknown
}

export type SDKControlMcpSetServersRequest = {
  subtype: 'mcp_set_servers'
  servers: Record<string, McpServerConfigForProcessTransport>
}

export type SDKControlMcpSetServersResponse = McpSetServersResult

export type SDKControlReloadPluginsRequest = {
  subtype: 'reload_plugins'
  add_plugins?: Array<{ type: 'local'; path: string; skipMcpDiscovery?: boolean }>
}

export type SDKControlReloadPluginsResponse = {
  success: boolean
}

export type SDKControlMcpReconnectRequest = {
  subtype: 'mcp_reconnect'
  server_name?: string
  serverName?: string
}

export type SDKControlMcpToggleRequest = {
  subtype: 'mcp_toggle'
  server_name?: string
  serverName?: string
  enabled: boolean
}

export type SDKControlStopTaskRequest = {
  subtype: 'stop_task'
  task_id: string
}

export type SDKControlSendTaskMessageRequest = {
  subtype: 'send_task_message'
  task_id: string
  text: string
  model?: string
  effort?: string
}

export type SDKControlCodexAppsRequest = {
  subtype: 'codex_apps'
}

export type SDKControlSetCodexAppEnabledRequest = {
  subtype: 'set_codex_app_enabled'
  connector_id: string
  enabled: boolean
}

export type SDKControlSetCwdRequest = {
  subtype: 'set_cwd'
  path: string
  trust_accepted?: boolean
  trusted_directory?: string
}

export type SDKControlRewindConversationRequest = {
  subtype: 'rewind_conversation'
  target_message_uuid: string
  last_seen_user_message_uuid: string
}

export type SDKControlRewindPointsRequest = {
  subtype: 'rewind_points'
}

export type SDKControlApplyFlagSettingsRequest = {
  subtype: 'apply_flag_settings'
  settings: Record<string, unknown>
}

export type SDKControlGetSettingsRequest = {
  subtype: 'get_settings'
}

export type SDKControlGetSettingsResponse = {
  settings: Record<string, unknown>
}

export type SDKControlElicitationRequest = {
  subtype: 'elicitation'
  elicitationId: string
  action: 'accept' | 'decline' | 'cancel'
  content?: Record<string, unknown>
}

export type SDKControlElicitationResponse = {
  success: boolean
}

export type * from './modsControlTypes.js'

// Legacy envelope remains open for recovered non-UI controls.
// Mods consumers use the finite SDKControlUIRequest family and typed response map.
export type SDKControlRequestInner = {
  subtype: string
  [key: string]: unknown
}

// Control Request/Response wrappers
export type SDKControlRequest = {
  type: 'control_request'
  request_id: string
  request: SDKControlRequestInner
}

export type ControlResponse = {
  subtype: 'success'
  request_id: string
  response?: Record<string, unknown>
}

export const SDK_CONTROL_ERROR_CODES = [
  'invalid_request',
  'catalog_unknown',
  'restricted_by_org',
  'unavailable_for_account',
  'not_offered',
  'alias_1m_disabled',
  'alias_1m_unsupported',
  'blocked_by_hook',
  'check_failed',
  'auth_failed',
  'invalid_mode',
  'bypass_restricted',
  'bypass_disabled',
  'bypass_not_launched',
  'auto_mode_settings',
  'auto_mode_circuit_breaker',
  'auto_mode_fast_mode',
  'auto_mode_model',
  'auto_mode_unavailable',
  'remote_control_auth',
  'remote_control_terminal',
  'remote_control_ended_elsewhere',
  'remote_control_policy_disabled',
  'workspace_diff_pending',
  'stale_worker_epoch',
  'invalid_worker_epoch',
  'unsupported_request',
] as const
export type SDKControlErrorCode = (typeof SDK_CONTROL_ERROR_CODES)[number]

export type ControlErrorResponse = {
  subtype: 'error'
  request_id: string
  error: string
  error_code?: SDKControlErrorCode
}

export type SDKControlResponse = {
  type: 'control_response'
  response: ControlResponse | ControlErrorResponse
}

export type SDKControlCancelRequest = {
  type: 'control_cancel_request'
  request_id: string
}

// Composite message types for stdio transport
export type StdoutMessage = SDKMessage | SDKControlResponse | SDKControlRequest | SDKControlCancelRequest | SDKKeepAliveMessage | SSHHistoryChunk | SDKTranscriptMirrorMessage
export type StdinMessage = SDKUserMessage | SDKControlRequest | SDKControlResponse | SDKKeepAliveMessage | SDKUpdateEnvironmentVariablesMessage | SDKControlCancelRequest

// Partial assistant message (streaming chunks)
export interface SDKPartialAssistantMessage {
  type: string
  [key: string]: unknown
}
