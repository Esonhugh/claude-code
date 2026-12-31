import { SDKUIInvalidateMessageSchema, SDKUIPlacedMessageSchema, SDKUIPanesMessageSchema, SDKUIScrollMessageSchema, SDKUIFocusMessageSchema } from './modsControlSchemas.js'
/**
 * SDK Core Schemas - Zod schemas for serializable SDK data types.
 *
 * These schemas are the single source of truth for SDK data types.
 * TypeScript types are generated from these schemas and committed for IDE support.
 *
 * @see scripts/generate-sdk-types.ts for type generation
 */

import { z } from 'zod/v4'
import { lazySchema } from '../../utils/lazySchema.js'

// ============================================================================
// Usage & Model Types
// ============================================================================

export const ModelUsageSchema = lazySchema(() =>
  z.object({
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
    thinkingTokens: z.number().int().optional(),
    cacheReadInputTokens: z.number().int(),
    cacheCreationInputTokens: z.number().int(),
    cacheCreationEphemeral5mInputTokens: z.number().int().optional(),
    cacheCreationEphemeral1hInputTokens: z.number().int().optional(),
    webSearchRequests: z.number().int(),
    costUSD: z.number(),
    contextWindow: z.number().int(),
    maxOutputTokens: z.number().int(),
    canonicalModel: z.string().optional(),
    provider: z.string().optional(),
    costBasis: z.enum(['list', 'managed', 'unknown']).optional(),
  }),
)

// ============================================================================
// Output Format Types
// ============================================================================

export const OutputFormatTypeSchema = lazySchema(() => z.literal('json_schema'))

export const BaseOutputFormatSchema = lazySchema(() =>
  z.object({
    type: OutputFormatTypeSchema(),
  }),
)

export const JsonSchemaOutputFormatSchema = lazySchema(() =>
  z.object({
    type: z.literal('json_schema'),
    schema: z.record(z.string(), z.unknown()),
  }),
)

export const OutputFormatSchema = lazySchema(() =>
  JsonSchemaOutputFormatSchema(),
)

// ============================================================================
// Config Types
// ============================================================================

// The CLI's `system` init message carries the `ApiKeySource` values from
// utils/auth.ts, so the schema must accept those too.
export const ApiKeySourceSchema = lazySchema(() =>
  z.enum([
    'user',
    'project',
    'org',
    'temporary',
    'oauth',
    'ANTHROPIC_API_KEY',
    'apiKeyHelper',
    '/login managed key',
    'none',
  ]),
)

export const ConfigScopeSchema = lazySchema(() =>
  z.enum(['local', 'user', 'project']).describe('Config scope for settings.'),
)

export const SdkBetaSchema = lazySchema(() =>
  z.literal('context-1m-2025-08-07'),
)

export const ThinkingAdaptiveSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('adaptive'),
    })
    .describe('Claude decides when and how much to think (Opus 4.6+).'),
)

export const ThinkingEnabledSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('enabled'),
      budgetTokens: z.number().optional(),
    })
    .describe('Fixed thinking token budget (older models)'),
)

export const ThinkingDisabledSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('disabled'),
    })
    .describe('No extended thinking'),
)

export const ThinkingConfigSchema = lazySchema(() =>
  z
    .union([
      ThinkingAdaptiveSchema(),
      ThinkingEnabledSchema(),
      ThinkingDisabledSchema(),
    ])
    .describe(
      "Controls Claude's thinking/reasoning behavior. When set, takes precedence over the deprecated maxThinkingTokens.",
    ),
)

// ============================================================================
// MCP Server Config Types (serializable only)
// ============================================================================

export const McpStdioServerConfigSchema = lazySchema(() =>
  z.object({
    type: z.literal('stdio').optional(), // Optional for backwards compatibility
    command: z.string(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  }),
)

export const McpSSEServerConfigSchema = lazySchema(() =>
  z.object({
    type: z.literal('sse'),
    url: z.string(),
    headers: z.record(z.string(), z.string()).optional(),
  }),
)

export const McpHttpServerConfigSchema = lazySchema(() =>
  z.object({
    type: z.literal('http'),
    url: z.string(),
    headers: z.record(z.string(), z.string()).optional(),
  }),
)

export const McpSdkServerConfigSchema = lazySchema(() =>
  z.object({
    type: z.literal('sdk'),
    name: z.string(),
  }),
)

export const McpServerConfigForProcessTransportSchema = lazySchema(() =>
  z.union([
    McpStdioServerConfigSchema(),
    McpSSEServerConfigSchema(),
    McpHttpServerConfigSchema(),
    McpSdkServerConfigSchema(),
  ]),
)

export const McpClaudeAIProxyServerConfigSchema = lazySchema(() =>
  z.object({
    type: z.literal('claudeai-proxy'),
    url: z.string(),
    id: z.string(),
  }),
)

// Broader config type for status responses (includes claudeai-proxy which is output-only)
export const McpServerStatusConfigSchema = lazySchema(() =>
  z.union([
    McpServerConfigForProcessTransportSchema(),
    McpClaudeAIProxyServerConfigSchema(),
  ]),
)

export const McpServerStatusSchema = lazySchema(() =>
  z
    .object({
      name: z.string().describe('Server name as configured'),
      status: z
        .enum(['connected', 'failed', 'needs-auth', 'pending', 'disabled'])
        .describe('Current connection status'),
      serverInfo: z
        .object({
          name: z.string(),
          version: z.string(),
        })
        .optional()
        .describe('Server information (available when connected)'),
      error: z
        .string()
        .optional()
        .describe("Error message (available when status is 'failed')"),
      config: McpServerStatusConfigSchema()
        .optional()
        .describe('Server configuration (includes URL for HTTP/SSE servers)'),
      scope: z
        .string()
        .optional()
        .describe(
          'Configuration scope (e.g., project, user, local, claudeai, managed)',
        ),
      source: z
        .string()
        .optional()
        .describe('Definition origin: SDK host, plugin, or configuration scope. Use the origin rather than the configured name.'),
      transport: z
        .string()
        .optional()
        .describe(
          "@internal The server's transport as configured (stdio, sse, http, ws, sdk, claudeai-proxy …), reported even where `config` is withheld. Absent on CLIs that predate the field.",
        ),
      tools: z
        .array(
          z.object({
            name: z.string(),
            description: z.string().optional(),
            annotations: z
              .object({
                readOnly: z.boolean().optional(),
                destructive: z.boolean().optional(),
                openWorld: z.boolean().optional(),
              })
              .optional(),
            _meta: z
              .record(z.string(), z.unknown())
              .optional()
              .describe(
                "The MCP Apps (SEP-1865) members of the tool's `_meta`: `ui` (`resourceUri`, a `ui://` string; `visibility`, 'model' | 'app') and the deprecated `ui/resourceUri`, validated. Present only on a tool that declares one, from CLIs that advertise `mcp_tool_ui_meta_v1`.",
              ),
          }),
        )
        .optional()
        .describe('Tools provided by this server (available when connected)'),
      capabilities: z
        .object({
          experimental: z.record(z.string(), z.unknown()).optional(),
        })
        .optional()
        .describe(
          "@internal Server capabilities (available when connected). experimental['claude/channel'] is only present if the server's plugin is on the approved channels allowlist — use its presence to decide whether to show an Enable-channel prompt.",
        ),
    })
    .describe('Status information for an MCP server connection.'),
)

export const McpSetServersResultSchema = lazySchema(() =>
  z
    .object({
      added: z.array(z.string()).describe('Names of servers that were added'),
      removed: z
        .array(z.string())
        .describe('Names of servers that were removed'),
      errors: z
        .record(z.string(), z.string())
        .describe(
          'Map of server names to error messages for servers that failed to connect',
        ),
    })
    .describe('Result of a setMcpServers operation.'),
)

// ============================================================================
// Permission Types
// ============================================================================

export const PermissionUpdateDestinationSchema = lazySchema(() =>
  z.enum([
    'userSettings',
    'projectSettings',
    'localSettings',
    'session',
    'cliArg',
  ]),
)

export const PermissionBehaviorSchema = lazySchema(() =>
  z.enum(['allow', 'deny', 'ask']),
)

export const PermissionRuleValueSchema = lazySchema(() =>
  z.object({
    toolName: z.string(),
    ruleContent: z.string().optional(),
  }),
)

export const PermissionUpdateSchema = lazySchema(() =>
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('addRules'),
      rules: z.array(PermissionRuleValueSchema()),
      behavior: PermissionBehaviorSchema(),
      destination: PermissionUpdateDestinationSchema(),
    }),
    z.object({
      type: z.literal('replaceRules'),
      rules: z.array(PermissionRuleValueSchema()),
      behavior: PermissionBehaviorSchema(),
      destination: PermissionUpdateDestinationSchema(),
    }),
    z.object({
      type: z.literal('removeRules'),
      rules: z.array(PermissionRuleValueSchema()),
      behavior: PermissionBehaviorSchema(),
      destination: PermissionUpdateDestinationSchema(),
    }),
    z.object({
      type: z.literal('setMode'),
      mode: z.lazy(() => PermissionModeSchema()),
      destination: PermissionUpdateDestinationSchema(),
    }),
    z.object({
      type: z.literal('addDirectories'),
      directories: z.array(z.string()),
      destination: PermissionUpdateDestinationSchema(),
    }),
    z.object({
      type: z.literal('removeDirectories'),
      directories: z.array(z.string()),
      destination: PermissionUpdateDestinationSchema(),
    }),
  ]),
)

export const PermissionDecisionClassificationSchema = lazySchema(() =>
  z
    .enum(['user_temporary', 'user_permanent', 'user_reject'])
    .describe(
      'Classification of this permission decision for telemetry. SDK hosts ' +
        'that prompt users (desktop apps, IDEs) should set this to reflect ' +
        'what actually happened: user_temporary for allow-once, user_permanent ' +
        'for always-allow (both the click and later cache hits), user_reject ' +
        'for deny. If unset, the CLI infers conservatively (temporary for ' +
        'allow, reject for deny). The vocabulary matches tool_decision OTel ' +
        'events (monitoring-usage docs).',
    ),
)

export const PermissionResultSchema = lazySchema(() =>
  z.union([
    z.object({
      behavior: z.literal('allow'),
      // Optional - may not be provided if hook sets permission without input modification
      updatedInput: z.record(z.string(), z.unknown()).optional(),
      updatedPermissions: z.array(PermissionUpdateSchema()).optional(),
      toolUseID: z.string().optional(),
      decisionClassification:
        PermissionDecisionClassificationSchema().optional(),
    }),
    z.object({
      behavior: z.literal('deny'),
      message: z.string(),
      interrupt: z.boolean().optional(),
      toolUseID: z.string().optional(),
      decisionClassification:
        PermissionDecisionClassificationSchema().optional(),
    }),
  ]),
)

export const PermissionModeSchema = lazySchema(() =>
  z
    .enum(['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'])
    .describe(
      'Permission mode for controlling how tool executions are handled. ' +
        "'default' - Standard behavior, prompts for dangerous operations. " +
        "'acceptEdits' - Auto-accept file edit operations. " +
        "'bypassPermissions' - Bypass all permission checks (requires allowDangerouslySkipPermissions). " +
        "'plan' - Planning mode, no actual tool execution. " +
        "'dontAsk' - Don't prompt for permissions, deny if not pre-approved. " +
        "'auto' - Use a model classifier to approve/deny permission prompts.",
    ),
)


// ============================================================================
// Hook Types
// ============================================================================

export const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'UserPromptSubmit',
  'UserPromptExpansion',
  'SessionStart',
  'SessionEnd',
  'Stop',
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'PreModelSwitch',
  'PostModelSwitch',
  'PermissionRequest',
  'PermissionDenied',
  'Setup',
  'TeammateIdle',
  'TaskCreated',
  'TaskCompleted',
  'Elicitation',
  'ElicitationResult',
  'ConfigChange',
  'WorktreeCreate',
  'WorktreeRemove',
  'InstructionsLoaded',
  'CwdChanged',
  'FileChanged',
  'DirectoryAdded',
  'MessageDisplay',
  'Interrupt',
] as const

export const HookEventSchema = lazySchema(() => z.enum(HOOK_EVENTS))

export const BaseHookInputSchema = lazySchema(() =>
  z.object({
    session_id: z.string(),
    transcript_path: z.string(),
    cwd: z.string(),
    prompt_id: z
      .string()
      .optional()
      .describe(
        'UUID correlating a user prompt with all subsequent events until the next prompt. ' +
          'Same value as the OpenTelemetry `prompt.id` attribute. Absent until the first user input.',
      ),
    permission_mode: z.string().optional(),
    agent_id: z
      .string()
      .optional()
      .describe(
        'Subagent identifier. Present only when the hook fires from within a subagent ' +
          '(e.g., a tool called by an AgentTool worker). Absent for the main thread, ' +
          'even in --agent sessions. Use this field (not agent_type) to distinguish ' +
          'subagent calls from main-thread calls.',
      ),
    agent_type: z
      .string()
      .optional()
      .describe(
        'Agent type name (e.g., "general-purpose", "code-reviewer"). Present when the ' +
          'hook fires from within a subagent (alongside agent_id), or on the main thread ' +
          'of a session started with --agent (without agent_id).',
      ),
    effort: z
      .object({ level: z.string() })
      .optional()
      .describe(
        'Active effort level, when the session model supports effort. Command hooks also get it as $CLAUDE_EFFORT.',
      ),
    model: z
      .string()
      .optional()
      .describe(
        'Active model ID for Tool, Permission, Stop, and Interrupt hook events (official 2.1.345).',
      ),
    context_window: z
      .object({
        context_window_size: z.number(),
      })
      .optional()
      .describe(
        'Context window metadata for Tool, Permission, Stop, and Interrupt hook events (official 2.1.345).',
      ),
  }),
)

// Use .and() instead of .extend() to preserve BaseHookInput & {...} in generated types
export const PreToolUseHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('PreToolUse'),
      tool_name: z.string(),
      tool_input: z.unknown(),
      tool_use_id: z.string(),
      built_in: z
        .boolean()
        .optional()
        .describe(
          'Present on MCP tool calls: true when the MCP server is built in (official 2.1.337).',
        ),
    }),
  ),
)

export const PermissionRequestHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('PermissionRequest'),
      tool_name: z.string(),
      tool_input: z.unknown(),
      permission_suggestions: z.array(PermissionUpdateSchema()).optional(),
      built_in: z.boolean().optional(),
    }),
  ),
)

export const PostToolUseHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('PostToolUse'),
      tool_name: z.string(),
      tool_input: z.unknown(),
      tool_response: z.unknown(),
      tool_use_id: z.string(),
      duration_ms: z
        .number()
        .optional()
        .describe('Tool execution time in milliseconds. Excludes permission-prompt and hook time.'),
      built_in: z.boolean().optional(),
    }),
  ),
)

export const PostToolUseFailureHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('PostToolUseFailure'),
      tool_name: z.string(),
      tool_input: z.unknown(),
      tool_use_id: z.string(),
      error: z.string(),
      is_interrupt: z.boolean().optional(),
      duration_ms: z
        .number()
        .optional()
        .describe('Tool execution time in milliseconds. Excludes permission-prompt and hook time.'),
      built_in: z.boolean().optional(),
    }),
  ),
)

export const PostToolBatchToolCallSchema = lazySchema(() =>
  z.object({
    tool_name: z.string(),
    tool_input: z.unknown(),
    tool_use_id: z.string(),
    tool_response: z.unknown().optional(),
    built_in: z.boolean().optional(),
  }),
)

export const PostToolBatchHookInputSchema = lazySchema(() =>
  BaseHookInputSchema()
    .and(
      z.object({
        hook_event_name: z.literal('PostToolBatch'),
        tool_calls: z.array(PostToolBatchToolCallSchema()),
      }),
    )
    .describe(
      'Hook input for the PostToolBatch event. Fired once after every tool call in a batch has resolved, before the next model request.',
    ),
)

export const PermissionDeniedHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('PermissionDenied'),
      tool_name: z.string(),
      tool_input: z.unknown(),
      tool_use_id: z.string(),
      reason: z.string(),
      built_in: z.boolean().optional(),
    }),
  ),
)

export const NotificationHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('Notification'),
      message: z.string(),
      title: z.string().optional(),
      notification_type: z.string(),
    }),
  ),
)

export const UserPromptSubmitAttachmentSchema = lazySchema(() =>
  z.object({
    type: z.enum(['image', 'document']),
    media_type: z.string().optional(),
    filename: z.string().optional(),
    file_path: z
      .string()
      .optional()
      .describe(
        'Local filesystem path when an image attachment originated from a local file (official 2.1.348).',
      ),
  }),
)

export const UserPromptSubmitHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('UserPromptSubmit'),
      prompt: z.string(),
      session_title: z.string().optional(),
      attachments: z
        .array(UserPromptSubmitAttachmentSchema())
        .optional()
        .describe(
          'Images and documents submitted alongside the prompt (official 2.1.348).',
        ),
    }),
  ),
)

export const UserPromptExpansionHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('UserPromptExpansion'),
      expansion_type: z.enum(['slash_command', 'mcp_prompt']),
      command_name: z.string(),
      command_args: z.string(),
      command_source: z.string().optional(),
      prompt: z.string(),
    }),
  ),
)

export const SessionStartHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('SessionStart'),
      source: z.enum(['startup', 'resume', 'clear', 'compact', 'fork']),
      agent_type: z.string().optional(),
      model: z.string().optional(),
      seconds_since_last_response: z.number().optional(),
      context_tokens: z.number().optional(),
      prompt_cache_likely_expired: z.boolean().optional(),
      estimated_cache_write_usd: z.number().optional(),
    }),
  ),
)

export const SetupHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('Setup'),
      trigger: z.enum(['init', 'maintenance']),
    }),
  ),
)

const StopHookBackgroundTaskSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    type: z
      .string()
      .describe(
        "Friendly task-type label (e.g. 'shell', 'subagent', 'monitor', 'workflow'). " +
          'Falls back to the raw discriminant for unknown types.',
      ),
    status: z.string(),
    description: z
      .string()
      .describe(
        'Free-text description. Capped at 1000 chars; clipped values append an in-string "\u2026 [+N chars]" marker.',
      ),
    command: z
      .string()
      .optional()
      .describe("Shell command line. Only present for 'shell' tasks."),
    agent_type: z
      .string()
      .optional()
      .describe("Subagent type name. Only present for 'subagent' tasks."),
    name: z
      .string()
      .optional()
      .describe("Workflow name. Only present for 'workflow' tasks."),
  }),
)

const StopHookSessionCronSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    schedule: z.string().describe('Cron expression, e.g. "0 9 * * 1-5".'),
    recurring: z
      .boolean()
      .describe(
        'False for one-shot wakeups whose cron field encodes a single fire time; ' +
          'true for tasks that re-fire on every match.',
      ),
    prompt: z
      .string()
      .describe('Prompt text submitted when the cron fires. Capped at 1000 chars.'),
  }),
)

export const StopHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('Stop'),
      stop_hook_active: z.boolean(),
      last_assistant_message: z
        .string()
        .optional()
        .describe(
          'Text content of the last assistant message before stopping. ' +
            'Avoids the need to read and parse the transcript file.',
        ),
      background_tasks: z
        .array(StopHookBackgroundTaskSchema())
        .optional()
        .describe(
          'In-flight background work (running/pending + backgrounded) registered in this session. ' +
            'Lets hooks distinguish "session is done" from "session is paused waiting for background work to wake it". ' +
            'Empty array when nothing is in flight.',
        ),
      session_crons: z
        .array(StopHookSessionCronSchema())
        .optional()
        .describe(
          'Session-scoped cron tasks (CronCreate, ScheduleWakeup, /loop) that will wake this session later. ' +
            'Empty array when none are scheduled.',
        ),
    }),
  ),
)

export const StopFailureHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('StopFailure'),
      error: SDKAssistantMessageErrorSchema(),
      error_details: z.string().optional(),
      last_assistant_message: z.string().optional(),
    }),
  ),
)

export const SubagentStartHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('SubagentStart'),
      agent_id: z.string(),
      agent_type: z.string(),
    }),
  ),
)

export const SubagentStopHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('SubagentStop'),
      stop_hook_active: z.boolean(),
      agent_id: z.string(),
      agent_transcript_path: z.string(),
      agent_type: z.string(),
      last_assistant_message: z
        .string()
        .optional()
        .describe(
          'Text content of the last assistant message before stopping. ' +
            'Avoids the need to read and parse the transcript file.',
        ),
      background_tasks: z
        .array(StopHookBackgroundTaskSchema())
        .optional()
        .describe(
          'In-flight background work (running/pending + backgrounded) registered in this session. ' +
            'Lets hooks distinguish "session is done" from "session is paused waiting for background work to wake it". ' +
            'Empty array when nothing is in flight.',
        ),
      session_crons: z
        .array(StopHookSessionCronSchema())
        .optional()
        .describe(
          'Session-scoped cron tasks (CronCreate, ScheduleWakeup, /loop) that will wake this session later. ' +
            'Empty array when none are scheduled.',
        ),
    }),
  ),
)

export const PreCompactHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('PreCompact'),
      trigger: z.enum(['manual', 'auto']),
      custom_instructions: z.string().nullable(),
    }),
  ),
)

export const PostCompactHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('PostCompact'),
      trigger: z.enum(['manual', 'auto']),
      compact_summary: z
        .string()
        .describe('The conversation summary produced by compaction'),
    }),
  ),
)

export const TeammateIdleHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('TeammateIdle'),
      teammate_name: z.string(),
      team_name: z.string(),
    }),
  ),
)

export const TaskCreatedHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('TaskCreated'),
      task_id: z.string(),
      task_subject: z.string(),
      task_description: z.string().optional(),
      teammate_name: z.string().optional(),
      team_name: z.string().optional(),
    }),
  ),
)

export const TaskCompletedHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('TaskCompleted'),
      task_id: z.string(),
      task_subject: z.string(),
      task_description: z.string().optional(),
      teammate_name: z.string().optional(),
      team_name: z.string().optional(),
    }),
  ),
)

export const ElicitationHookInputSchema = lazySchema(() =>
  BaseHookInputSchema()
    .and(
      z.object({
        hook_event_name: z.literal('Elicitation'),
        mcp_server_name: z.string(),
        built_in: z.boolean().optional(),
        message: z.string(),
        mode: z.enum(['form', 'url']).optional(),
        url: z.string().optional(),
        elicitation_id: z.string().optional(),
        requested_schema: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .describe(
      'Hook input for the Elicitation event. Fired when an MCP server requests user input. Hooks can auto-respond (accept/decline) instead of showing the dialog.',
    ),
)

export const ElicitationResultHookInputSchema = lazySchema(() =>
  BaseHookInputSchema()
    .and(
      z.object({
        hook_event_name: z.literal('ElicitationResult'),
        mcp_server_name: z.string(),
        built_in: z.boolean().optional(),
        elicitation_id: z.string().optional(),
        mode: z.enum(['form', 'url']).optional(),
        action: z.enum(['accept', 'decline', 'cancel']),
        content: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .describe(
      'Hook input for the ElicitationResult event. Fired after the user responds to an MCP elicitation. Hooks can observe or override the response before it is sent to the server.',
    ),
)

export const CONFIG_CHANGE_SOURCES = [
  'user_settings',
  'project_settings',
  'local_settings',
  'policy_settings',
  'skills',
] as const

export const ConfigChangeHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('ConfigChange'),
      source: z.enum(CONFIG_CHANGE_SOURCES),
      file_path: z.string().optional(),
    }),
  ),
)

export const INSTRUCTIONS_LOAD_REASONS = [
  'session_start',
  'nested_traversal',
  'path_glob_match',
  'include',
  'compact',
] as const

export const INSTRUCTIONS_MEMORY_TYPES = [
  'User',
  'Project',
  'Local',
  'Managed',
] as const

export const InstructionsLoadedHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('InstructionsLoaded'),
      file_path: z.string(),
      memory_type: z.enum(INSTRUCTIONS_MEMORY_TYPES),
      load_reason: z.enum(INSTRUCTIONS_LOAD_REASONS),
      globs: z.array(z.string()).optional(),
      trigger_file_path: z.string().optional(),
      parent_file_path: z.string().optional(),
    }),
  ),
)

export const WorktreeCreateHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('WorktreeCreate'),
      name: z.string(),
    }),
  ),
)

export const WorktreeRemoveHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('WorktreeRemove'),
      worktree_path: z.string(),
    }),
  ),
)

export const CwdChangedHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('CwdChanged'),
      old_cwd: z.string(),
      new_cwd: z.string(),
    }),
  ),
)

export const FileChangedHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('FileChanged'),
      file_path: z.string(),
      event: z.enum(['change', 'add', 'unlink']),
    }),
  ),
)

const ModelSwitchFieldsSchema = lazySchema(() =>
  z.object({
    from_model: z
      .string()
      .describe('Resolved model id the session was running before the switch'),
    to_model: z
      .string()
      .describe('Resolved model id the session runs after the switch'),
    requested_model: z
      .string()
      .nullable()
      .describe(
        'What was asked for (alias such as "opus", a full id, or null for "default")',
      ),
    context_tokens: z
      .number()
      .describe(
        "Prompt tokens the next request re-sends: the last main-thread response's input + cache_read + cache_creation + output tokens (0 before the first response)",
      ),
    prompt_cache_warm: z
      .boolean()
      .describe(
        "Whether the current model's prompt cache is likely still warm (a switch then forfeits it)",
      ),
    cache_ttl: z.enum(['5m', '1h']),
    estimated_cache_write_usd: z
      .number()
      .describe(
        'Estimated cost of re-caching context_tokens on to_model at its cache-write rate; excludes the response',
      ),
    pricing: z
      .enum(['configured', 'catalog', 'default'])
      .describe(
        'configured: priced at the managed modelPricing setting; catalog: list price; default: to_model unknown, the default tier was assumed',
      ),
  }),
)

export const PreModelSwitchHookInputSchema = lazySchema(() =>
  BaseHookInputSchema()
    .and(z.object({ hook_event_name: z.literal('PreModelSwitch') }))
    .and(
      ModelSwitchFieldsSchema().extend({
        source: z
          .enum(['command', 'picker', 'sdk'])
          .describe(
            'command: /model <name>; picker: an interactive model picker; sdk: headless set_model',
          ),
      }),
    ),
)

export const PostModelSwitchHookInputSchema = lazySchema(() =>
  BaseHookInputSchema()
    .and(z.object({ hook_event_name: z.literal('PostModelSwitch') }))
    .and(
      ModelSwitchFieldsSchema().extend({
        source: z
          .enum(['command', 'picker', 'sdk', 'auto', 'resume'])
          .describe(
            'command: /model <name>; picker: an interactive model picker; sdk: headless set_model; auto: automatic fallback or other programmatic change; resume: model restored while resuming a session',
          ),
      }),
    ),
)

export const DirectoryAddedHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('DirectoryAdded'),
      directory: z
        .string()
        .describe('Absolute path of the directory that was added.'),
      source: z
        .enum(['slash_command', 'register_repo_root'])
        .describe(
          'How the directory was added: "slash_command" for /add-dir, "register_repo_root" for the SDK control_request.',
        ),
    }),
  ),
)

export const MessageDisplayHookInputSchema = lazySchema(() =>
  BaseHookInputSchema()
    .and(
      z.object({
        hook_event_name: z.literal('MessageDisplay'),
        turn_id: z.string().describe('UUID of the current turn.'),
        message_id: z
          .string()
          .describe(
            'UUID of the assistant message being displayed. Stable across every flush of the same message. Not the API msg_... id.',
          ),
        index: z
          .number()
          .describe(
            'Zero-based index of this delta within the message. Increments by one per flush.',
          ),
        final: z
          .boolean()
          .describe(
            "True on the message's last flush. Exactly one flush per message has it.",
          ),
        delta: z
          .string()
          .describe('The newly completed lines since the prior flush.'),
      }),
    )
    .describe(
      'Hook input for the MessageDisplay event. Display-only: the stored message and what the model sees are untouched.',
    ),
)

export const EXIT_REASONS = [
  'clear',
  'resume',
  'logout',
  'prompt_input_exit',
  'other',
  'bypass_permissions_disabled',
] as const

export const ExitReasonSchema = lazySchema(() => z.enum(EXIT_REASONS))

export const SessionEndHookInputSchema = lazySchema(() =>
  BaseHookInputSchema().and(
    z.object({
      hook_event_name: z.literal('SessionEnd'),
      reason: ExitReasonSchema(),
    }),
  ),
)

export const INTERRUPT_SOURCES = ['user', 'peer', 'system'] as const

export const InterruptHookInputSchema = lazySchema(() =>
  BaseHookInputSchema()
    .and(
      z.object({
        hook_event_name: z.literal('Interrupt'),
        source: z
          .enum(INTERRUPT_SOURCES)
          .describe(
            'Origin of the turn interruption: "user", "peer" (cross-session), or "system".',
          ),
        reason: z.string().optional(),
        during_tool_use: z.boolean().optional(),
      }),
    )
    .describe(
      'Hook input for the Interrupt event (official 2.1.335). Fired when an active turn is interrupted.',
    ),
)

export const HookInputSchema = lazySchema(() =>
  z.union([
    PreToolUseHookInputSchema(),
    PostToolUseHookInputSchema(),
    PostToolUseFailureHookInputSchema(),
    PostToolBatchHookInputSchema(),
    PermissionDeniedHookInputSchema(),
    NotificationHookInputSchema(),
    UserPromptSubmitHookInputSchema(),
    UserPromptExpansionHookInputSchema(),
    SessionStartHookInputSchema(),
    SessionEndHookInputSchema(),
    StopHookInputSchema(),
    StopFailureHookInputSchema(),
    SubagentStartHookInputSchema(),
    SubagentStopHookInputSchema(),
    PreCompactHookInputSchema(),
    PostCompactHookInputSchema(),
    PreModelSwitchHookInputSchema(),
    PostModelSwitchHookInputSchema(),
    PermissionRequestHookInputSchema(),
    SetupHookInputSchema(),
    TeammateIdleHookInputSchema(),
    TaskCreatedHookInputSchema(),
    TaskCompletedHookInputSchema(),
    ElicitationHookInputSchema(),
    ElicitationResultHookInputSchema(),
    ConfigChangeHookInputSchema(),
    InstructionsLoadedHookInputSchema(),
    WorktreeCreateHookInputSchema(),
    WorktreeRemoveHookInputSchema(),
    CwdChangedHookInputSchema(),
    FileChangedHookInputSchema(),
    DirectoryAddedHookInputSchema(),
    MessageDisplayHookInputSchema(),
    InterruptHookInputSchema(),
  ]),
)

export const AsyncHookJSONOutputSchema = lazySchema(() =>
  z.object({
    async: z.literal(true),
    asyncTimeout: z.number().optional(),
  }),
)

export const PreToolUseHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('PreToolUse'),
    permissionDecision: z.enum(['allow', 'deny', 'ask', 'defer']).optional(),
    permissionDecisionReason: z.string().optional(),
    updatedInput: z.record(z.string(), z.unknown()).optional(),
    additionalContext: z.string().optional(),
  }),
)

export const UserPromptSubmitHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('UserPromptSubmit'),
    additionalContext: z.string().optional(),
  }),
)

export const UserPromptExpansionHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('UserPromptExpansion'),
    additionalContext: z.string().optional(),
    suppressOriginalPrompt: z
      .boolean()
      .optional()
      .describe('When decision is "block", omit the original prompt from the block message'),
  }),
)

export const SessionStartHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('SessionStart'),
    additionalContext: z.string().optional(),
    initialUserMessage: z.string().optional(),
    sessionTitle: z.string().describe('Set the session title').optional(),
    watchPaths: z.array(z.string()).optional(),
    reloadSkills: z
      .boolean()
      .describe(
        'Re-scan skill and command directories after SessionStart hooks complete, so skills installed by the hook are available in the same session',
      )
      .optional(),
  }),
)

export const SetupHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('Setup'),
    additionalContext: z.string().optional(),
  }),
)

export const SubagentStartHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('SubagentStart'),
    additionalContext: z.string().optional(),
  }),
)

export const PostToolUseHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('PostToolUse'),
    additionalContext: z.string().optional(),
    updatedToolOutput: z.unknown().optional(),
    updatedMCPToolOutput: z.unknown().optional(),
  }),
)

export const PostToolBatchHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('PostToolBatch'),
    additionalContext: z.string().optional(),
  }),
)

export const PostToolUseFailureHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('PostToolUseFailure'),
    additionalContext: z.string().optional(),
  }),
)

export const StopHookSpecificOutputSchema = lazySchema(() =>
  z
    .object({
      hookEventName: z.literal('Stop'),
      additionalContext: z.string().optional(),
    })
    .describe(
      'Hook-specific output for the Stop event. additionalContext is non-error feedback delivered to the model; the conversation continues so the model can act on it.',
    ),
)

export const SubagentStopHookSpecificOutputSchema = lazySchema(() =>
  z
    .object({
      hookEventName: z.literal('SubagentStop'),
      additionalContext: z.string().optional(),
    })
    .describe(
      'Hook-specific output for the SubagentStop event. additionalContext is non-error feedback delivered to the subagent; the subagent continues so it can act on it.',
    ),
)

export const PermissionDeniedHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('PermissionDenied'),
    retry: z.boolean().optional(),
  }),
)

export const NotificationHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('Notification'),
    additionalContext: z.string().optional(),
  }),
)

export const PermissionRequestHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('PermissionRequest'),
    decision: z.union([
      z.object({
        behavior: z.literal('allow'),
        updatedInput: z.record(z.string(), z.unknown()).optional(),
        updatedPermissions: z.array(PermissionUpdateSchema()).optional(),
      }),
      z.object({
        behavior: z.literal('deny'),
        message: z.string().optional(),
        interrupt: z.boolean().optional(),
      }),
    ]),
  }),
)

export const PreModelSwitchHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('PreModelSwitch'),
    permissionDecision: z.enum(['allow', 'deny', 'ask']).optional(),
    permissionDecisionReason: z.string().optional(),
  }),
)

export const PostModelSwitchHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('PostModelSwitch'),
    additionalContext: z.string().optional(),
  }),
)

export const MessageDisplayHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('MessageDisplay'),
    displayContent: z
      .string()
      .describe('Replaces the delta on screen; the stored message is untouched')
      .optional(),
  }),
)

export const InterruptHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('Interrupt'),
    additionalContext: z.string().optional(),
  }),
)

export const CwdChangedHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('CwdChanged'),
    watchPaths: z.array(z.string()).optional(),
  }),
)

export const FileChangedHookSpecificOutputSchema = lazySchema(() =>
  z.object({
    hookEventName: z.literal('FileChanged'),
    watchPaths: z.array(z.string()).optional(),
  }),
)

export const SyncHookJSONOutputSchema = lazySchema(() =>
  z.object({
    continue: z.boolean().optional(),
    suppressOutput: z.boolean().optional(),
    stopReason: z.string().optional(),
    decision: z.enum(['approve', 'block']).optional(),
    systemMessage: z.string().optional(),
    terminalSequence: z
      .string()
      .optional()
      .describe(
        'A terminal escape sequence (e.g. OSC 9 / OSC 777 desktop-notification) for Claude Code to emit on your behalf. Only notification/title OSCs (0, 1, 2, 9, 99, 777) and BEL are permitted; anything else is dropped.',
      ),
    reason: z.string().optional(),
    hookSpecificOutput: z
      .union([
        PreToolUseHookSpecificOutputSchema(),
        UserPromptSubmitHookSpecificOutputSchema(),
        UserPromptExpansionHookSpecificOutputSchema(),
        SessionStartHookSpecificOutputSchema(),
        SetupHookSpecificOutputSchema(),
        SubagentStartHookSpecificOutputSchema(),
        PostToolUseHookSpecificOutputSchema(),
        PostToolUseFailureHookSpecificOutputSchema(),
        PostToolBatchHookSpecificOutputSchema(),
        StopHookSpecificOutputSchema(),
        SubagentStopHookSpecificOutputSchema(),
        PermissionDeniedHookSpecificOutputSchema(),
        NotificationHookSpecificOutputSchema(),
        PermissionRequestHookSpecificOutputSchema(),
        PreModelSwitchHookSpecificOutputSchema(),
        PostModelSwitchHookSpecificOutputSchema(),
        MessageDisplayHookSpecificOutputSchema(),
        InterruptHookSpecificOutputSchema(),
        ElicitationHookSpecificOutputSchema(),
        ElicitationResultHookSpecificOutputSchema(),
        CwdChangedHookSpecificOutputSchema(),
        FileChangedHookSpecificOutputSchema(),
        WorktreeCreateHookSpecificOutputSchema(),
      ])
      .optional(),
  }),
)

export const ElicitationHookSpecificOutputSchema = lazySchema(() =>
  z
    .object({
      hookEventName: z.literal('Elicitation'),
      action: z.enum(['accept', 'decline', 'cancel']).optional(),
      content: z.record(z.string(), z.unknown()).optional(),
    })
    .describe(
      'Hook-specific output for the Elicitation event. Return this to programmatically accept or decline an MCP elicitation request.',
    ),
)

export const ElicitationResultHookSpecificOutputSchema = lazySchema(() =>
  z
    .object({
      hookEventName: z.literal('ElicitationResult'),
      action: z.enum(['accept', 'decline', 'cancel']).optional(),
      content: z.record(z.string(), z.unknown()).optional(),
    })
    .describe(
      'Hook-specific output for the ElicitationResult event. Return this to override the action or content before the response is sent to the MCP server.',
    ),
)

export const WorktreeCreateHookSpecificOutputSchema = lazySchema(() =>
  z
    .object({
      hookEventName: z.literal('WorktreeCreate'),
      worktreePath: z.string(),
    })
    .describe(
      'Hook-specific output for the WorktreeCreate event. Provides the absolute path to the created worktree directory. Command hooks print the path on stdout instead.',
    ),
)

export const HookJSONOutputSchema = lazySchema(() =>
  z.union([AsyncHookJSONOutputSchema(), SyncHookJSONOutputSchema()]),
)

export const PromptRequestOptionSchema = lazySchema(() =>
  z.object({
    key: z
      .string()
      .describe('Unique key for this option, returned in the response'),
    label: z.string().describe('Display text for this option'),
    description: z
      .string()
      .optional()
      .describe('Optional description shown below the label'),
  }),
)

export const PromptRequestSchema = lazySchema(() =>
  z.object({
    prompt: z
      .string()
      .describe(
        'Request ID. Presence of this key marks the line as a prompt request.',
      ),
    message: z.string().describe('The prompt message to display to the user'),
    options: z
      .array(PromptRequestOptionSchema())
      .describe('Available options for the user to choose from'),
  }),
)

export const PromptResponseSchema = lazySchema(() =>
  z.object({
    prompt_response: z
      .string()
      .describe('The request ID from the corresponding prompt request'),
    selected: z.string().describe('The key of the selected option'),
  }),
)

// ============================================================================
// Skill/Command Types
// ============================================================================

export const SlashCommandSchema = lazySchema(() =>
  z
    .object({
      name: z.string().describe('Skill name (without the leading slash)'),
      description: z.string().describe('Description of what the skill does'),
      argumentHint: z
        .string()
        .describe('Hint for skill arguments (e.g., "<file>")'),
      aliases: z
        .array(z.string())
        .optional()
        .describe(
          'Alternate names that resolve to this command (e.g., /cost and /stats both resolve to /usage)',
        ),
      builtin: z
        .boolean()
        .optional()
        .describe(
          "True when the command is Claude Code's own; absent for a command defined by a user, project, plugin or MCP server.",
        ),
    })
    .describe(
      'Information about an available skill (invoked via /command syntax).',
    ),
)

export const AgentInfoSchema = lazySchema(() =>
  z
    .object({
      name: z.string().describe('Agent type identifier (e.g., "Explore")'),
      description: z.string().describe('Description of when to use this agent'),
      model: z
        .string()
        .optional()
        .describe(
          "Model this agent uses: an alias or model ID, or 'inherit' for the parent's model. If omitted, uses the default subagent model when one is configured, else the parent's model",
        ),
    })
    .describe(
      'Information about an available subagent that can be invoked via the Task tool.',
    ),
)

export const ModelInfoSchema = lazySchema(() =>
  z
    .object({
      value: z.string().describe('Model identifier to use in API calls'),
      resolvedModel: z
        .string()
        .optional()
        .describe('The model ID this option currently resolves to'),
      displayName: z.string().describe('Human-readable display name'),
      description: z
        .string()
        .describe("Description of the model's capabilities"),
      supportsEffort: z
        .boolean()
        .optional()
        .describe('Whether this model supports effort levels'),
      supportedEffortLevels: z
        .array(
          z.enum([
            'none',
            'minimal',
            'low',
            'medium',
            'high',
            'xhigh',
            'max',
            'ultra',
          ]),
        )
        .optional()
        .describe('Available effort levels for this model'),
      supportsAdaptiveThinking: z
        .boolean()
        .optional()
        .describe(
          'Whether this model supports adaptive thinking (Claude decides when and how much to think)',
        ),
      supportsFastMode: z
        .boolean()
        .optional()
        .describe('Whether this model supports fast mode'),
      supportsAutoMode: z
        .boolean()
        .optional()
        .describe('Whether this model supports auto mode'),
      supportsThinkingOff: z
        .boolean()
        .optional()
        .describe('Whether thinking can be turned off for this model'),
      contextWindowTiers: z
        .array(z.number())
        .optional()
        .describe(
          'Context windows the picker offers for this model, smallest first; the last is the model maximum',
        ),
    })
    .describe('Information about an available model.'),
)

export const AccountInfoSchema = lazySchema(() =>
  z
    .object({
      email: z.string().optional(),
      organization: z.string().optional(),
      subscriptionType: z.string().optional(),
      tokenSource: z.string().optional(),
      apiKeySource: z.string().optional(),
      apiProvider: z
        .enum(['firstParty', 'bedrock', 'vertex', 'foundry', 'openai', 'gemini'])
        .optional()
        .describe(
          'Active API backend. Anthropic OAuth login only applies when "firstParty"; for 3P providers the other fields are absent and auth is external (AWS creds, gcloud ADC, etc.).',
        ),
    })
    .describe("Information about the logged in user's account."),
)

// ============================================================================
// Agent Definition Types
// ============================================================================

export const AgentMcpServerSpecSchema = lazySchema(() =>
  z.union([
    z.string(),
    z.record(z.string(), McpServerConfigForProcessTransportSchema()),
  ]),
)

export const AgentDefinitionSchema = lazySchema(() =>
  z
    .object({
      description: z
        .string()
        .describe('Natural language description of when to use this agent'),
      tools: z
        .array(z.string())
        .optional()
        .describe(
          'Array of allowed tool names. If omitted, inherits all tools from parent',
        ),
      disallowedTools: z
        .array(z.string())
        .optional()
        .describe('Array of tool names to explicitly disallow for this agent'),
      prompt: z.string().describe("The agent's system prompt"),
      model: z
        .string()
        .optional()
        .describe(
          "Model alias (e.g. 'sonnet', 'opus', 'haiku') or full model ID (e.g. 'claude-opus-4-5'). If omitted or 'inherit', uses the main model",
        ),
      mcpServers: z.array(AgentMcpServerSpecSchema()).optional(),
      criticalSystemReminder_EXPERIMENTAL: z
        .string()
        .optional()
        .describe('Experimental: Critical reminder added to system prompt'),
      skills: z
        .array(z.string())
        .optional()
        .describe('Array of skill names to preload into the agent context'),
      initialPrompt: z
        .string()
        .optional()
        .describe(
          'Auto-submitted as the first user turn when this agent is the main thread agent. Slash commands are processed. Prepended to any user-provided prompt.',
        ),
      maxTurns: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Maximum number of agentic turns (API round-trips) before stopping',
        ),
      background: z
        .boolean()
        .optional()
        .describe(
          'Run this agent as a background task (non-blocking, fire-and-forget) when invoked',
        ),
      memory: z
        .enum(['user', 'project', 'local'])
        .optional()
        .describe(
          "Scope for auto-loading agent memory files. 'user' - ~/.claude/agent-memory/<agentType>/, 'project' - .claude/agent-memory/<agentType>/, 'local' - .claude/agent-memory-local/<agentType>/",
        ),
      effort: z
        .union([
          z.enum([
            'none',
            'minimal',
            'low',
            'medium',
            'high',
            'xhigh',
            'max',
            'ultra',
            'ultracode',
          ]),
          z.number().int(),
        ])
        .optional()
        .describe(
          'Reasoning effort level for this agent. Either a named level or an integer',
        ),
      permissionMode: PermissionModeSchema()
        .optional()
        .describe(
          'Permission mode controlling how tool executions are handled',
        ),
    })
    .describe(
      'Definition for a custom subagent that can be invoked via the Agent tool.',
    ),
)

// ============================================================================
// Settings Types
// ============================================================================

export const SettingSourceSchema = lazySchema(() =>
  z
    .enum(['user', 'project', 'local'])
    .describe(
      'Source for loading filesystem-based settings. ' +
        "'user' - Global user settings (~/.claude/settings.json). " +
        "'project' - Project settings (.claude/settings.json). " +
        "'local' - Local settings (.claude/settings.local.json).",
    ),
)

export const SdkPluginConfigSchema = lazySchema(() =>
  z
    .object({
      type: z
        .literal('local')
        .describe("Plugin type. Currently only 'local' is supported"),
      path: z
        .string()
        .describe('Absolute or relative path to the plugin directory'),
    })
    .describe('Configuration for loading a plugin.'),
)

// ============================================================================
// Rewind Types
// ============================================================================

export const RewindFilesResultSchema = lazySchema(() =>
  z
    .object({
      canRewind: z.boolean(),
      error: z.string().optional(),
      filesChanged: z.array(z.string()).optional(),
      insertions: z.number().optional(),
      deletions: z.number().optional(),
      skippedLinks: z.number().optional().describe(
        'Count of tracked files NOT restored or deleted because a symlink, hard link, or other non-regular file was detected at the tracked path, its parent directory no longer resolves to where it pointed when the checkpoint was taken, or its backup could not be safely read. Only populated by a real (non-dryRun) rewind — on a dryRun response the field is never set and the preview counts do not reflect link-safety refusals. Absent or 0 on a real rewind means no link-safety refusals occurred; other per-file failures (for example a missing backup file) are not counted here; they are reported in telemetry, and when every differing file fails to restore the rewind itself fails (canRewind: false).',
      ),
    })
    .describe('Result of a rewindFiles operation.'),
)

// ============================================================================
// External Type Placeholders
// ============================================================================
//
// These schemas use z.unknown() as placeholders for external types.
// The generation script uses TypeOverrideMap to output the correct TS type references.
// This allows us to define SDK message types in Zod while maintaining proper typing.

/** Placeholder for APIUserMessage from @anthropic-ai/sdk */
export const APIUserMessagePlaceholder = lazySchema(() => z.unknown())

/** Placeholder for APIAssistantMessage from @anthropic-ai/sdk */
export const APIAssistantMessagePlaceholder = lazySchema(() => z.unknown())

/** Placeholder for RawMessageStreamEvent from @anthropic-ai/sdk */
export const RawMessageStreamEventPlaceholder = lazySchema(() => z.unknown())

/** Placeholder for UUID from crypto */
export const UUIDPlaceholder = lazySchema(() => z.string())

/** Placeholder for NonNullableUsage (mapped type over Usage) */
export const NonNullableUsagePlaceholder = lazySchema(() => z.unknown())

// ============================================================================
// SDK Message Types
// ============================================================================

export const SDKAssistantMessageErrorSchema = lazySchema(() =>
  z.enum([
    'authentication_failed',
    'billing_error',
    'rate_limit',
    'overloaded',
    'invalid_request',
    'model_not_found',
    'server_error',
    'unknown',
    'max_output_tokens',
  ]),
)

export const SDKStatusSchema = lazySchema(() =>
  z.union([z.literal('compacting'), z.literal('requesting'), z.null()]),
)

// SDKUserMessage content without uuid/session_id
const SDKUserMessageContentSchema = lazySchema(() =>
  z.object({
    type: z.literal('user'),
    message: APIUserMessagePlaceholder(),
    parent_tool_use_id: z.string().nullable(),
    agent_id: z
      .string()
      .optional()
      .describe(
        'ID of the subagent that produced this message: the `task_id` of its task events, unchanged when the subagent is resumed. Absent on main-thread messages.',
      ),
    subagent_type: z.string().optional(),
    task_description: z
      .string()
      .optional()
      .describe('Description of the subagent task that produced this message.'),
    isSynthetic: z.boolean().optional(),
    refused_message_id: z.string().optional(),
    tool_use_result: z.unknown().optional(),
    tool_result_meta: z
      .array(
        z.object({
          id: z.string(),
          non_execution_kind: z
            .enum([
              'user-rejected',
              'permission-rule',
              'automode-blocked',
              'automode-unavailable',
              'automode-parsing-error',
              'interrupted',
              'cancelled',
            ])
            .optional(),
          user_feedback: z.string().optional(),
          permission_decision: z
            .object({
              decision: z.enum(['accept', 'reject', 'cancelled']),
              source: z.string(),
              reason_type: z.string().optional(),
            })
            .optional(),
        }),
      )
      .optional()
      .describe(
        '@internal Metadata for this message\'s tool_result blocks, keyed by tool_use_id. non_execution_kind is why an is_error result carries no execution output; permission_decision is how the call\'s permission check ended. Subagent messages carry only permission_decision. Never sent to the model.',
      ),
    priority: z.enum(['now', 'next', 'later']).optional(),
    timestamp: z
      .string()
      .optional()
      .describe(
        'ISO timestamp when the message was created on the originating process. Older emitters omit it; consumers should fall back to receive time.',
      ),
  }),
)

export const SDKUserMessageSchema = lazySchema(() =>
  SDKUserMessageContentSchema().extend({
    uuid: UUIDPlaceholder().optional(),
    session_id: z.string().optional(),
  }),
)

export const SDKUserMessageReplaySchema = lazySchema(() =>
  SDKUserMessageContentSchema().extend({
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
    isReplay: z.literal(true),
  }),
)

export const SDKRateLimitInfoSchema = lazySchema(() =>
  z
    .object({
      status: z.enum(['allowed', 'allowed_warning', 'rejected']),
      resetsAt: z.number().optional(),
      rateLimitType: z
        .enum([
          'five_hour',
          'seven_day',
          'seven_day_opus',
          'seven_day_sonnet',
          'seven_day_overage_included',
          'overage',
        ])
        .optional(),
      utilization: z.number().optional(),
      overageStatus: z
        .enum(['allowed', 'allowed_warning', 'rejected'])
        .optional(),
      overageResetsAt: z.number().optional(),
      overageDisabledReason: z
        .enum([
          'overage_not_provisioned',
          'org_level_disabled',
          'org_level_disabled_until',
          'out_of_credits',
          'seat_tier_level_disabled',
          'member_level_disabled',
          'seat_tier_zero_credit_limit',
          'group_zero_credit_limit',
          'member_zero_credit_limit',
          'org_service_level_disabled',
          'org_service_zero_credit_limit',
          'no_limits_configured',
          'unknown',
        ])
        .optional(),
      isUsingOverage: z.boolean().optional(),
      surpassedThreshold: z.number().optional(),
    })
    .describe('Rate limit information for claude.ai subscription users.'),
)

export const SDKAssistantMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('assistant'),
    message: APIAssistantMessagePlaceholder(),
    parent_tool_use_id: z.string().nullable(),
    agent_id: z
      .string()
      .optional()
      .describe(
        'ID of the subagent that produced this message: the `task_id` of its task events, unchanged when the subagent is resumed. Absent on main-thread messages.',
      ),
    subagent_type: z.string().optional(),
    task_description: z
      .string()
      .optional()
      .describe('Description of the subagent task that produced this message.'),
    timestamp: z.string().optional(),
    error: SDKAssistantMessageErrorSchema().optional(),
    is_api_error_message: z.literal(true).optional().describe('Set when the message reports an API error instead of a model response.'),
    api_error_status: z.number().optional(),
    api_error_code: z.string().optional(),
    api_error_type: z.string().optional().describe("The `error.type` of the API error body, such as 'invalid_request_error'."),
    refused_message_id: z.string().optional().describe('On a refusal error: the id of the API message the safety classifier stopped.'),
    thinking_display: z
      .string()
      .optional()
      .describe(
        "@internal The thinking.display Claude Code put in the API request body for the response that streamed this frame's thinking block, as on a stream event. Sent only on a frame whose one content block is a streamed thinking block, and only when the body had a display.",
      ),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
    request_id: z.string().optional(),
  }),
)

export const SDKRateLimitEventSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('rate_limit_event'),
      rate_limit_info: SDKRateLimitInfoSchema(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe('Rate limit event emitted when rate limit info changes.'),
)

export const SDKStreamlinedTextMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('streamlined_text'),
      text: z
        .string()
        .describe('Text content preserved from the assistant message'),
      session_id: z.string(),
      uuid: UUIDPlaceholder(),
    })
    .describe(
      '@internal Streamlined text message - replaces SDKAssistantMessage in streamlined output. Text content preserved, thinking and tool_use blocks removed.',
    ),
)

export const SDKStreamlinedToolUseSummaryMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('streamlined_tool_use_summary'),
      tool_summary: z
        .string()
        .describe('Summary of tool calls (e.g., "Read 2 files, wrote 1 file")'),
      session_id: z.string(),
      uuid: UUIDPlaceholder(),
    })
    .describe(
      '@internal Streamlined tool use summary - replaces tool_use blocks in streamlined output with a cumulative summary string.',
    ),
)

export const SDKPermissionDenialSchema = lazySchema(() =>
  z.object({
    tool_name: z.string(),
    tool_use_id: z.string(),
    tool_input: z.record(z.string(), z.unknown()),
  }),
)

export const TerminalReasonSchema = lazySchema(() =>
  z.enum([
    'blocking_limit',
    'rapid_refill_breaker',
    'prompt_too_long',
    'image_error',
    'model_error',
    'api_error',
    'malformed_tool_use_exhausted',
    'aborted_streaming',
    'aborted_tools',
    'stop_hook_prevented',
    'hook_stopped',
    'tool_deferred',
    'max_turns',
    'background_requested',
    'completed',
    'budget_exhausted',
    'structured_output_retry_exhausted',
    'tool_deferred_unavailable',
    'turn_setup_failed',
  ]),
)

export const SDKSubagentStatsSchema = lazySchema(() =>
  z
    .object({
      spawned: z
        .number()
        .int()
        .describe('Subagents actually started; a refused or failed launch is not counted.'),
      requested: z
        .object({ background: z.number().int(), foreground: z.number().int(), unset: z.number().int() })
        .describe(
          'Spawns by the run_in_background value the model passed; unset when the parameter is omitted or not offered.',
        ),
      started_in_background: z
        .number()
        .int()
        .describe('Spawns that started in the background after defaults; the rest blocked the spawning tool call.'),
      by_type: z.record(z.string(), z.number().int()).describe('Spawns by agent type.'),
      max_depth: z
        .number()
        .int()
        .describe('Deepest spawn: 1 = started by the main thread, 2 = by a depth-1 subagent.'),
      spawned_by_subagents: z.number().int().describe('Spawns made from inside another subagent (depth > 1).'),
      completed: z.number().int(),
      failed: z.number().int(),
      killed: z
        .object({ parent: z.number().int(), user: z.number().int(), system: z.number().int() })
        .describe(
          'Stopped before finishing: parent = by another agent through TaskStop; system = by Claude Code itself; user = any other stop, including a foreground subagent cancelled just as it finished (counted here, not as completed).',
        ),
      refused: z
        .object({
          depth_limit: z.number().int(),
          concurrency_limit: z.number().int(),
          budget: z.number().int(),
        })
        .describe('Agent tool calls turned down because one of these limits was reached; other denials are not counted.'),
    })
    .describe(
      '@internal Subagents started through the Agent tool in this session, as running totals (forked skills, workflows, teammates and other internal agents are not counted). Cumulative like modelUsage: a resumed session starts fresh and /clear zeroes it, though a background subagent that outlives the /clear still records its outcome. Omitted by hosts without a local Agent tool; all zeros until the Agent tool starts or refuses a subagent. A remote launch counts as spawned but never reports an outcome.',
    ),
)

export const SDKResultSuccessSchema = lazySchema(() =>
  z.object({
    type: z.literal('result'),
    subtype: z.literal('success'),
    duration_ms: z.number(),
    duration_api_ms: z.number(),
    ttft_ms: z.number().optional(),
    ttft_stream_ms: z
      .number()
      .optional()
      .describe('Milliseconds from the turn start to the first message_start.'),
    time_to_request_ms: z
      .number()
      .optional()
      .describe(
        "Milliseconds from the turn start to dispatching that message_start's request.",
      ),
    first_content_frame_ms: z
      .number()
      .optional()
      .describe(
        'Milliseconds from the turn start to the first content_block_start or content_block_delta.',
      ),
    is_error: z.boolean(),
    api_error_status: z.number().nullable().optional(),
    api_error_code: z.string().optional(),
    api_error_type: z.string().optional(),
    num_turns: z.number(),
    result: z.string(),
    stop_reason: z.string().nullable(),
    total_cost_usd: z.number(),
    usage: NonNullableUsagePlaceholder(),
    modelUsage: z.record(z.string(), ModelUsageSchema()),
    permission_denials: z.array(SDKPermissionDenialSchema()),
    structured_output: z.unknown().optional(),
    deferred_tool_use: z
      .object({
        id: z.string(),
        name: z.string(),
        input: z.record(z.string(), z.unknown()),
      })
      .optional(),
    fast_mode_state: FastModeStateSchema().optional(),
    terminal_reason: TerminalReasonSchema().optional(),
    result_index: z.number().int().optional(),
    model_usage_since_last_result: z
      .record(z.string(), ModelUsageSchema())
      .optional()
      .describe(
        '@internal Per-model usage since the previous result, in the shape of modelUsage. Sent to stream-json and SDK hosts.',
      ),
    queued_turn_count: z.number().int().optional(),
    safety_stops: z.number().int().nonnegative().optional(),
    subagent_stats: SDKSubagentStatsSchema().optional(),
    fast_mode_disabled_reason: FastModeDisabledReasonSchema().optional(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKResultErrorSchema = lazySchema(() =>
  z.object({
    type: z.literal('result'),
    subtype: z.enum([
      'error_during_execution',
      'error_max_turns',
      'error_max_budget_usd',
      'error_max_structured_output_retries',
    ]),
    duration_ms: z.number(),
    duration_api_ms: z.number(),
    is_error: z.boolean(),
    num_turns: z.number(),
    stop_reason: z.string().nullable(),
    total_cost_usd: z.number(),
    usage: NonNullableUsagePlaceholder(),
    modelUsage: z.record(z.string(), ModelUsageSchema()),
    permission_denials: z.array(SDKPermissionDenialSchema()),
    api_error_status: z.number().nullable().optional(),
    errors: z.array(z.string()),
    fast_mode_state: FastModeStateSchema().optional(),
    terminal_reason: TerminalReasonSchema().optional(),
    result_index: z.number().int().optional(),
    model_usage_since_last_result: z
      .record(z.string(), ModelUsageSchema())
      .optional()
      .describe(
        '@internal Per-model usage since the previous result, in the shape of modelUsage. Sent to stream-json and SDK hosts.',
      ),
    queued_turn_count: z.number().int().optional(),
    safety_stops: z.number().int().nonnegative().optional(),
    subagent_stats: SDKSubagentStatsSchema().optional(),
    fast_mode_disabled_reason: FastModeDisabledReasonSchema().optional(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKResultMessageSchema = lazySchema(() =>
  z.union([SDKResultSuccessSchema(), SDKResultErrorSchema()]),
)

export const SDKSystemMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('init'),
    agents: z.array(z.string()).optional(),
    apiKeySource: ApiKeySourceSchema(),
    betas: z.array(z.string()).optional(),
    claude_code_version: z.string(),
    cwd: z.string(),
    tools: z.array(z.string()),
    mcp_servers: z.array(
      z.object({
        name: z.string(),
        status: z.string(),
        source: z.string().optional(),
      }),
    ),
    model: z.string(),
    permissionMode: PermissionModeSchema(),
    slash_commands: z.array(z.string()),
    terminal_slash_commands: z
      .array(z.string())
      .optional()
      .describe(
        'Subset of slash_commands whose UX is bound to the local terminal (e.g. exit, statusline). Phone/remote UIs should hide these from command menus; desktop surfaces may keep them. Present only when non-empty.',
      ),
    output_style: z.string(),
    skills: z.array(z.string()),
    plugins: z.array(
      z.object({
        name: z.string(),
        path: z.string(),
        source: z
          .string()
          .optional()
          .describe(
            '@internal Plugin source identifier in "name\\@marketplace" format. Sentinels: "name\\@inline" for --plugin-dir, "name\\@builtin" for built-in plugins.',
          ),
        version: z
          .string()
          .optional()
          .describe(
            "The plugin's version as declared in its plugin.json manifest, emitted verbatim. Omitted when the manifest declares no version.",
          ),
      }),
    ),
    capabilities: z
      .array(z.string())
      .optional()
      .describe(
        'Protocol capabilities this CLI supports, so SDK consumers can feature-detect instead of version-sniffing. Open set: ignore unknown values.',
      ),
    fast_mode_state: FastModeStateSchema().optional(),
    fast_mode_disabled_reason: FastModeDisabledReasonSchema().optional(),
    memory_paths: z
      .object({ auto: z.string().optional() })
      .optional()
      .describe('@internal Absolute directory path of the auto-memory store.'),
    original_cwd: z
      .string()
      .optional()
      .describe('@internal Working directory the session started in.'),
    additional_directories: z.array(z.string()).optional(),
    per_turn_effort_active: z.boolean().optional(),
    ultrathink_available: z
      .boolean()
      .optional()
      .describe(
        "@internal True when typing `ultrathink` runs the turn at xhigh effort on this frame's `model`.",
      ),
    ultrathink_typed_raises: z
      .boolean()
      .optional()
      .describe(
        "@internal True when a user message that carries `ultrathink_typed: true` runs its turn at xhigh effort on this frame's `model`.",
      ),
    view_mode: z.enum(['focus', 'default']).optional(),
    analytics_disabled: z.boolean().optional(),
    product_feedback_disabled: z.boolean().optional(),
    served_by_anthropic: z
      .boolean()
      .optional()
      .describe(
        "@internal True when this session's model requests go to Anthropic's own API: the first-party provider, with no other base URL or socket. Absent where the process can't tell (an SSH child).",
      ),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKUILogMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('ui_log'),
    plugin: z.string(),
    text: z.string(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKUINotifyMessageSchema = lazySchema(() => z.object({
  type: z.literal('system'), subtype: z.literal('ui_notify'), plugin: z.string(), source: z.string(),
  text: z.string(), title: z.string(), rewritten: z.boolean(), key: z.string().optional(),
  delay_ms: z.number().int().optional(), at: z.number().int().optional(), until_back: z.boolean().optional(),
  uuid: UUIDPlaceholder(), session_id: z.string(),
}))
export const SDKUINotifyCancelMessageSchema = lazySchema(() => z.object({
  type: z.literal('system'), subtype: z.literal('ui_notify_cancel'), plugin: z.string(), source: z.string(),
  key: z.string().optional(), uuid: UUIDPlaceholder(), session_id: z.string(),
}))

export const SDKInformationalMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('informational'),
      content: z.string(),
      level: z
        .enum(['info', 'notice', 'warning', 'error', 'suggestion'])
        .optional(),
      tool_use_id: z.string().optional(),
      prevent_continuation: z.boolean().optional(),
      prompt_submit_outcome: z
        .object({
          kind: z.literal('blocked_by_hook'),
          prompt_kept: z.boolean(),
          reason: z.string().optional(),
        })
        .optional(),
      tag: z.literal('hook_no_verdict').optional(),
      hook_no_verdict: z
        .object({
          hook_event: z.literal('PreToolUse'),
          tool_use_id: z.string(),
          timed_out: z.boolean(),
        })
        .optional(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe('An informational line of the conversation, such as a hook notice.'),
)

export const SDKModelFallbackMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('model_fallback'),
      trigger: z.enum(['overloaded', 'server_error', 'model_not_found', 'last_resort']),
      original_model: z.string(),
      fallback_model: z.string(),
      content: z.string().optional(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe('The turn switched to the fallback model.'),
)

export const SDKConversationResetMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('conversation_reset'),
      new_conversation_id: z.string(),
      uuid: UUIDPlaceholder(),
      trigger: z.literal('clear'),
      user_message_uuid: z.string().optional(),
      timestamp: z.string(),
      session_id: z.string(),
    })
    .describe('/clear began a new conversation; session_id is the session it left.'),
)

export const SDKModelRefusalNoFallbackMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('model_refusal_no_fallback'),
      original_model: z.string(),
      request_id: z.string().nullable(),
      api_refusal_category: z.string().nullable(),
      api_refusal_explanation: z.string().nullable(),
      refused_user_message_uuid: z.string().optional(),
      content: z.string(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe('The safety classifier stopped the response and no other model is tried; the error follows.'),
)

export const SDKNotificationMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('notification'),
      key: z.string(),
      text: z.string(),
      priority: z.enum(['immediate', 'high']),
      color: z.literal('warning').optional(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe('A notice the terminal UI shows in its footer.'),
)

export const SDKSessionTitleChangedMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('session_title_changed'),
      title: z.string(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe('The session name, sent at startup when set and on each rename.'),
)

export const SDKUIToastMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('ui_toast'),
      plugin: z.string(),
      text: z.string(),
      timeout_ms: z.number(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe('A Mod toast ($.ui.toast) for the client to show (official 2.1.318).'),
)

export const SDKUIStatusMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('ui_status'),
      plugin: z.string(),
      text: z.string().nullable(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe("A Mod's status line entry ($.ui.status); null clears it (official 2.1.318)."),
)

export const SDKScheduledTaskFireMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('scheduled_task_fire'),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe('Fork-only. A scheduled task (cron) fired; its prompt follows as a turn, as the REPL\'s "Running scheduled task" line.'),
)

export const SDKPartialAssistantMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('stream_event'),
    event: RawMessageStreamEventPlaceholder(),
    parent_tool_use_id: z.string().nullable(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
    ttft_ms: z.number().optional(),
    thinking_display: z
      .string()
      .optional()
      .describe(
        '@internal The thinking.display Claude Code put in the API request body for the response this event belongs to. Set on `message_start`, on a thinking block\'s `content_block_start` and on `thinking_delta` events when the body had a display; absent on every other event.',
      ),
    api_message_id: z.string().optional(),
  }),
)

export const SDKThinkingTokensMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('thinking_tokens'),
      estimated_tokens: z.number(),
      estimated_tokens_delta: z.number(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe(
      'Live thinking-token estimate for the current thinking block, from thinking_delta.estimated_tokens.',
    ),
)

export const SDKPermissionDeniedMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('permission_denied'),
      tool_name: z.string(),
      tool_use_id: z.string(),
      agent_id: z.string().optional(),
      decision_reason_type: z.string().optional(),
      decision_reason: z.string().optional(),
      message: z.string(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe(
      'A tool call was refused before any permission prompt was shown.',
    ),
)

export const SDKCompactBoundaryMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('compact_boundary'),
    compact_metadata: z.object({
      trigger: z.enum(['manual', 'auto']),
      pre_tokens: z.number(),
      post_tokens: z.number().optional(),
      duration_ms: z.number().optional(),
      preserved_segment: z
        .object({
          head_uuid: UUIDPlaceholder(),
          anchor_uuid: UUIDPlaceholder(),
          tail_uuid: UUIDPlaceholder(),
        })
        .optional()
        .describe(
          'Relink info for messagesToKeep. Loaders splice the preserved ' +
            'segment at anchor_uuid (summary for suffix-preserving, ' +
            'boundary for prefix-preserving partial compact) so resume ' +
            'includes preserved content. Unset when compaction summarizes ' +
            'everything (no messagesToKeep).',
        ),
      preserved_messages: z
        .object({
          anchor_uuid: UUIDPlaceholder(),
          uuids: z.array(UUIDPlaceholder()),
        })
        .optional()
        .describe(
          'Ordered messagesToKeep UUIDs. Supersedes preserved_segment: ' +
            'readers relink uuids[i] to uuids[i-1] (uuids[0] to anchor_uuid).',
        ),
    }),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKStatusMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('status'),
    status: SDKStatusSchema(),
    permissionMode: PermissionModeSchema().optional(),
    compact_result: z.enum(['success', 'failed']).optional(),
    compact_error: z.string().optional(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKPostTurnSummaryMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('post_turn_summary'),
      summarizes_uuid: z.string(),
      status_category: z.enum([
        'blocked',
        'waiting',
        'completed',
        'review_ready',
        'failed',
      ]),
      status_detail: z.string(),
      is_noteworthy: z.boolean(),
      title: z.string(),
      description: z.string(),
      recent_action: z.string(),
      needs_action: z.string(),
      artifact_urls: z.array(z.string()),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe(
      '@internal Background post-turn summary emitted after each assistant turn. summarizes_uuid points to the assistant message this summarizes.',
    ),
)

export const SDKAPIRetryMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('api_retry'),
      attempt: z.number(),
      max_retries: z.number(),
      retry_delay_ms: z.number(),
      error_status: z.number().nullable(),
      error: SDKAssistantMessageErrorSchema(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe(
      'Emitted when an API request fails with a retryable error and will be retried after a delay. error_status is null for connection errors (e.g. timeouts) that had no HTTP response.',
    ),
)

export const SDKLocalCommandOutputMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('local_command_output'),
      content: z.string(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe(
      'Output from a local slash command (e.g. /voice, /cost). Displayed as assistant-style text in the transcript.',
    ),
)

export const SDKHookStartedMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('hook_started'),
    hook_id: z.string(),
    hook_name: z.string(),
    hook_event: z.string(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKHookProgressMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('hook_progress'),
    hook_id: z.string(),
    hook_name: z.string(),
    hook_event: z.string(),
    stdout: z.string(),
    stderr: z.string(),
    output: z.string(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKHookResponseMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('hook_response'),
    hook_id: z.string(),
    hook_name: z.string(),
    hook_event: z.string(),
    output: z.string(),
    stdout: z.string(),
    stderr: z.string(),
    exit_code: z.number().optional(),
    outcome: z.enum(['success', 'error', 'cancelled']),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKToolProgressMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('tool_progress'),
    tool_use_id: z.string(),
    tool_name: z.string(),
    parent_tool_use_id: z.string().nullable(),
    elapsed_time_seconds: z.number(),
    task_id: z.string().optional(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKAuthStatusMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('auth_status'),
    isAuthenticating: z.boolean(),
    output: z.array(z.string()),
    error: z.string().optional(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKFilesPersistedEventSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('files_persisted'),
    files: z.array(
      z.object({
        filename: z.string(),
        file_id: z.string(),
      }),
    ),
    failed: z.array(
      z.object({
        filename: z.string(),
        error: z.string(),
      }),
    ),
    processed_at: z.string(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKTaskNotificationMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('task_notification'),
    task_id: z.string(),
    run_id: z.string().optional().describe('Id of one run of the task; a resumed task keeps its task_id and gets a new run_id.'),
    tool_use_id: z.string().optional(),
    status: z.enum(['completed', 'failed', 'stopped']),
    output_file: z.string(),
    summary: z.string(),
    summary_is_report: z.boolean().optional().describe("@internal `summary` is the report of a subagent that nothing waits for, as its owner is given it, with the harness's notes on it if any, and no review of it is to come: show it as the report. A later notification for the same task_id replaces it. Absent otherwise: the summary can be a description or an interim text, its review can be still to come, or, under `handback`, the report is in `handback_report`. Always absent for a subagent whose owner is in auto mode."),
    usage: z
      .object({
        total_tokens: z.number(),
        tool_uses: z.number(),
        duration_ms: z.number(),
      })
      .optional(),
    handback: z.enum(['send', 'flagged', 'withheld']).optional().describe("@internal Present on a 'completed' notification of a subagent that reports through the SubagentHandback tool: how its report reached its caller. Left out when the subagent failed, was stopped, or is waiting on its own background work with nothing delivered yet; for such a subagent, `summary` is then not a report. When present, `summary` holds harness notes written for the model. A later notification for the same task_id replaces what an earlier one showed."),
    handback_report: z
      .object({
        text: z.string().describe("The subagent's whole report, never truncated, with a backslash inserted into text that imitates harness markup"),
        warning: z.string().optional().describe("Auto mode's warning to show above `text`: a SECURITY WARNING, or a note that the review could not run"),
        toolUseId: z.string().optional().describe("Id of the subagent's own SubagentHandback tool_use block that sent the report, not of the call that started the agent. Copies of one report repeat it. Show the report even when no such block is loaded"),
      })
      .optional()
      .describe("@internal The report a 'send' or 'flagged' hand-back delivered: when present, render it instead of `summary`, with its `warning`, if it has one, above its `text`. Absent for 'withheld'; if it is absent for another value too, show `summary`."),
    waiting: z.boolean().optional().describe('Fork-only. The agent stopped with its own background work still running and resumes when that work reports; the task is not over.'),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKTaskStartedMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('task_started'),
    task_id: z.string(),
    run_id: z.string().optional().describe('Id of one run of the task; a resumed task keeps its task_id and gets a new run_id.'),
    tool_use_id: z.string().optional(),
    description: z.string(),
    subagent_type: z.string().optional(),
    is_backgrounded: z.boolean().optional(),
    spawn_depth: z.number().int().optional(),
    parent_task_id: z
      .string()
      .optional()
      .describe('task_id of the subagent task whose agent launched this one; absent when launched by the main thread.'),
    task_type: z.string().optional(),
    workflow_name: z
      .string()
      .optional()
      .describe(
        "meta.name from the workflow script (e.g. 'spec'). Only set when task_type is 'local_workflow'.",
      ),
    prompt: z.string().optional(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKTaskUpdatedMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('task_updated'),
    task_id: z.string(),
    run_id: z.string().optional().describe('Id of one run of the task; a resumed task keeps its task_id and gets a new run_id.'),
    patch: z.object({
      status: z.string().optional(),
      description: z.string().optional(),
      end_time: z.number().optional(),
      total_paused_ms: z.number().optional(),
      error: z.string().optional(),
      is_backgrounded: z.boolean().optional(),
      is_idle: z.boolean().optional().describe('An in-process teammate waiting for its next message (true) or working again (false).'),
    }),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKBackgroundTasksChangedMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('background_tasks_changed'),
    tasks: z.array(
      z.object({
        task_id: z.string(),
        run_id: z.string().optional(),
        task_type: z.string(),
        subagent_type: z.string().optional(),
        description: z.string(),
      }),
    ),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKSessionStateChangedMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('session_state_changed'),
      state: z.enum(['idle', 'running', 'requires_action']),
      sdk_host_only: z.boolean().optional(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe(
      "Mirrors notifySessionStateChanged. 'idle' fires after the bg-agent do-while exits — authoritative turn-over signal.",
    ),
)


export const SDKActiveGoalMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('active_goal'),
    value: z.object({
      condition: z.string(),
      iterations: z.number(),
      set_at: z.number(),
      tokens_at_start: z.number().optional(),
      last_reason: z.string().optional(),
    }).nullable(),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKAutocompactStateMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('autocompact_state'),
    value: z.object({
      enabled: z.boolean(),
      effective_window: z.number(),
      threshold: z.number(),
      enforced: z.boolean(),
      source: z.enum(['env', 'settings', 'clientdata', 'experiment', 'model-default', 'unknown-model', 'auto']),
    }),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKGoalStateChangedMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('goal_state_changed'),
    goal: z.object({
      type: z.literal('goal_status'),
      id: z.string(),
      condition: z.string(),
      status: z.enum(['active', 'met', 'cleared', 'failed']),
      sentinel: z.literal(true).optional(),
      met: z.boolean().optional(),
      failed: z.boolean().optional(),
      iterations: z.number().optional(),
      setAt: z.number().optional(),
      tokensAtStart: z.number().optional(),
      durationMs: z.number().optional(),
      tokens: z.number().optional(),
      reason: z.string().optional(),
    }),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKTaskProgressMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('task_progress'),
    task_id: z.string(),
    run_id: z.string().optional().describe('Id of one run of the task; a resumed task keeps its task_id and gets a new run_id.'),
    tool_use_id: z.string().optional(),
    description: z.string(),
    subagent_type: z.string().optional(),
    usage: z.object({
      total_tokens: z.number(),
      tool_uses: z.number(),
      duration_ms: z.number(),
    }),
    last_tool_name: z.string().optional(),
    summary: z.string().optional(),
    workflow_progress: z
      .array(
        z.union([
          z.object({
            type: z.literal('workflow_agent'),
            index: z.number(),
            label: z.string(),
            phaseIndex: z.number().optional(),
            phaseTitle: z.string().optional(),
            agentId: z.string().optional(),
            agentType: z.string().optional(),
            isolation: z.string().optional(),
            model: z.string().optional(),
            fallbackModel: z.string().optional(),
            state: z.enum(['start', 'progress', 'done', 'error']),
            startedAt: z.number().optional(),
            queuedAt: z.number().optional(),
            attempt: z.number().optional(),
            lastAttemptReason: z.string().optional(),
            lastToolName: z.string().optional(),
            lastToolSummary: z.string().optional(),
            promptPreview: z.string().optional(),
            promptFramed: z.boolean().optional(),
            lastProgressAt: z.number().optional(),
            tokens: z.number().optional(),
            toolCalls: z.number().optional(),
            durationMs: z.number().optional(),
            resultPreview: z.string().optional(),
            error: z.string().optional(),
            endedWithRun: z.string().optional(),
            skipped: z.boolean().optional(),
            blocked: z.boolean().optional(),
            cached: z.boolean().optional(),
          }),
          z.object({
            type: z.literal('workflow_phase'),
            index: z.number(),
            title: z.string(),
            kind: z.string().optional(),
          }),
        ]),
      )
      .optional()
      .describe('Every agent and phase row of the workflow so far; left out when only agent activity changed.'),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKToolUseSummaryMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('tool_use_summary'),
    summary: z.string(),
    preceding_tool_use_ids: z.array(z.string()),
    uuid: UUIDPlaceholder(),
    session_id: z.string(),
  }),
)

export const SDKElicitationCompleteMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('system'),
      subtype: z.literal('elicitation_complete'),
      mcp_server_name: z.string(),
      elicitation_id: z.string(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe(
      'Emitted when an MCP server confirms that a URL-mode elicitation is complete.',
    ),
)

/** @internal */
export const SDKPromptSuggestionMessageSchema = lazySchema(() =>
  z
    .object({
      type: z.literal('prompt_suggestion'),
      suggestion: z.string(),
      uuid: UUIDPlaceholder(),
      session_id: z.string(),
    })
    .describe(
      'Predicted next user prompt, emitted after each turn when promptSuggestions is enabled.',
    ),
)

// ============================================================================
// Session Listing Types
// ============================================================================

export const SDKSessionInfoSchema = lazySchema(() =>
  z
    .object({
      sessionId: z.string().describe('Unique session identifier (UUID).'),
      summary: z
        .string()
        .describe(
          'Display title for the session: custom title, auto-generated summary, or first prompt.',
        ),
      lastModified: z
        .number()
        .describe('Last modified time in milliseconds since epoch.'),
      fileSize: z
        .number()
        .optional()
        .describe(
          'File size in bytes. Only populated for local JSONL storage.',
        ),
      customTitle: z
        .string()
        .optional()
        .describe('User-set session title via /rename.'),
      firstPrompt: z
        .string()
        .optional()
        .describe('First meaningful user prompt in the session.'),
      gitBranch: z
        .string()
        .optional()
        .describe('Git branch at the end of the session.'),
      cwd: z.string().optional().describe('Working directory for the session.'),
      tag: z.string().optional().describe('User-set session tag.'),
      createdAt: z
        .number()
        .optional()
        .describe(
          "Creation time in milliseconds since epoch, extracted from the first entry's timestamp.",
        ),
    })
    .describe('Session metadata returned by listSessions and getSessionInfo.'),
)

export const SDKMessageSchema = lazySchema(() =>
  z.union([
    SDKAssistantMessageSchema(),
    SDKUserMessageSchema(),
    SDKUserMessageReplaySchema(),
    SDKResultMessageSchema(),
    SDKSystemMessageSchema(),
    SDKUILogMessageSchema(),
    SDKUINotifyMessageSchema(),
    SDKUINotifyCancelMessageSchema(),
    SDKInformationalMessageSchema(),
    SDKModelFallbackMessageSchema(),
    SDKModelRefusalNoFallbackMessageSchema(),
    SDKConversationResetMessageSchema(),
    SDKNotificationMessageSchema(),
    SDKSessionTitleChangedMessageSchema(),
    SDKUIToastMessageSchema(),
    SDKUIStatusMessageSchema(),
    SDKScheduledTaskFireMessageSchema(),
    SDKUIInvalidateMessageSchema(),
    SDKUIPanesMessageSchema(),
    SDKUIPlacedMessageSchema(),
    SDKUIScrollMessageSchema(),
    SDKUIFocusMessageSchema(),
    SDKPartialAssistantMessageSchema(),
    SDKThinkingTokensMessageSchema(),
    SDKPermissionDeniedMessageSchema(),
    SDKCompactBoundaryMessageSchema(),
    SDKStatusMessageSchema(),
    SDKAPIRetryMessageSchema(),
    SDKLocalCommandOutputMessageSchema(),
    SDKHookStartedMessageSchema(),
    SDKHookProgressMessageSchema(),
    SDKHookResponseMessageSchema(),
    SDKToolProgressMessageSchema(),
    SDKAuthStatusMessageSchema(),
    SDKTaskNotificationMessageSchema(),
    SDKTaskStartedMessageSchema(),
    SDKTaskUpdatedMessageSchema(),
    SDKBackgroundTasksChangedMessageSchema(),
    SDKTaskProgressMessageSchema(),
    SDKSessionStateChangedMessageSchema(),
    SDKGoalStateChangedMessageSchema(),
    SDKActiveGoalMessageSchema(),
    SDKAutocompactStateMessageSchema(),
    SDKFilesPersistedEventSchema(),
    SDKToolUseSummaryMessageSchema(),
    SDKRateLimitEventSchema(),
    SDKElicitationCompleteMessageSchema(),
    SDKPromptSuggestionMessageSchema(),
  ]),
)

export const FastModeStateSchema = lazySchema(() =>
  z
    .enum(['off', 'cooldown', 'on'])
    .describe(
      'Fast mode state: off, in cooldown after rate limit, or actively enabled.',
    ),
)

export const FastModeDisabledReasonSchema = lazySchema(() =>
  z
    .enum([
      'free',
      'preference',
      'extra_usage_disabled',
      'network_error',
      'unknown',
      'not_first_party',
      'disabled_by_env',
      'model_not_allowed',
      'sdk_opt_in_required',
      'pending',
    ])
    .describe(
      "Why fast mode can't serve right now. Absent when nothing blocks it (a request may still choose standard speed). A paused-after-rate-limit run is not here; it rides fast_mode_state as 'cooldown'.",
    ),
)
