import { feature } from 'bun:bundle'
import { z } from 'zod/v4'
import { SandboxSettingsSchema } from '../../entrypoints/sandboxTypes.js'
import { isEnvTruthy } from '../envUtils.js'
import { lazySchema } from '../lazySchema.js'
import {
  EXTERNAL_PERMISSION_MODES,
  PERMISSION_MODES,
} from '../permissions/PermissionMode.js'
import { MarketplaceSourceSchema } from '../plugins/schemas.js'
import { CLAUDE_CODE_SETTINGS_SCHEMA_URL } from './constants.js'
import { EDITOR_MODES, NOTIFICATION_CHANNELS } from '../configConstants.js'
import {
  AllowPermissionRuleSchema,
  AskPermissionRuleSchema,
  DenyPermissionRuleSchema,
} from './permissionValidation.js'

// Re-export hook schemas and types from centralized location for backward compatibility
export {
  type AgentHook,
  type BashCommandHook,
  type HookCommand,
  HookCommandSchema,
  type HookMatcher,
  HookMatcherSchema,
  HooksSchema,
  type HooksSettings,
  type HttpHook,
  type PromptHook,
} from '../../schemas/hooks.js'

// Also import for use within this file
import { type HookCommand, HooksSchema } from '../../schemas/hooks.js'
import { count } from '../array.js'
import { isAnt } from 'src/utils/userType.js'

/**
 * Schema for environment variables
 */
export const EnvironmentVariablesSchema = lazySchema(() =>
  z.record(z.string(), z.coerce.string()),
)

export const ClientVersionSchema = lazySchema(() =>
  z.string().regex(/^[\x21-\x7e]+$/, 'Use a nonempty version without whitespace or HTTP control characters'),
)

/**
 * Schema for permissions section
 */
export const PermissionsSchema = lazySchema(() =>
  z
    .object({
      allow: z
        .array(AllowPermissionRuleSchema())
        .optional()
        .describe('List of permission rules for allowed operations'),
      deny: z
        .array(DenyPermissionRuleSchema())
        .optional()
        .describe('List of permission rules for denied operations'),
      ask: z
        .array(AskPermissionRuleSchema())
        .optional()
        .describe(
          'List of permission rules that should always prompt for confirmation',
        ),
      defaultMode: z
        .enum([
          ...(feature('TRANSCRIPT_CLASSIFIER')
            ? PERMISSION_MODES
            : EXTERNAL_PERMISSION_MODES),
          // Public name of `default` since official 2.1.200.
          'manual',
        ])
        .optional()
        .describe('Default permission mode when Claude Code needs access'),
      disableBypassPermissionsMode: z
        .enum(['disable'])
        .optional()
        .describe('Disable the ability to bypass permission prompts'),
      ...(feature('TRANSCRIPT_CLASSIFIER')
        ? {
            disableAutoMode: z
              .enum(['disable'])
              .optional()
              .describe('Disable auto mode'),
          }
        : {}),
      additionalDirectories: z
        .array(z.string())
        .optional()
        .describe('Additional directories to include in the permission scope'),
      blockWritesOutsideWorkingDirectories: z
        .boolean()
        .optional()
        .describe(
          'Make the file tools refuse writes outside the working directories in every permission mode; allow rules do not lift it. True in any settings source wins. Shell commands are not restricted.',
        ),
      denyInsteadOfPrompting: z
        .boolean()
        .optional()
        .describe(
          "Never wait for a person to answer a tool permission prompt: a call that would prompt is denied at once, the model is told, and the turn carries on. This is what --permission-prompts none does for -p, in every kind of session, subagents and agent teams included. Allow rules, the permission mode, auto mode's classifier and PermissionRequest hooks decide first; it only ever denies. Claude's questions and plan mode's tools are not offered to the model. Read from user settings, --settings and managed settings; project and local settings are ignored, and true in any of those sources wins.",
        ),
      webFetchAllowRulesSkipAsk: z
        .boolean()
        .optional()
        .describe(
          'Allow WebFetch domain allow rules to approve matching URLs without prompting even when a broader WebFetch ask rule covers other sites (official 2.1.345). Read from managed, --settings and user settings; project and local settings are ignored.',
        ),
    })
    .passthrough(),
)

/**
 * Schema for extra marketplaces defined in repository settings
 * Same as KnownMarketplace but without lastUpdated (which is managed automatically)
 */
export const ExtraKnownMarketplaceSchema = lazySchema(() =>
  z.object({
    source: MarketplaceSourceSchema().describe(
      'Where to fetch the marketplace from',
    ),
    installLocation: z
      .string()
      .optional()
      .describe(
        'Local cache path where marketplace manifest is stored (auto-generated if not provided)',
      ),
    autoUpdate: z
      .boolean()
      .optional()
      .describe(
        'Whether to automatically update this marketplace and its installed plugins on startup',
      ),
  }),
)

/**
 * Schema for allowed MCP server entry in enterprise allowlist.
 * Supports matching by serverName, serverCommand, or serverUrl (mutually exclusive).
 */
export const AllowedMcpServerEntrySchema = lazySchema(() =>
  z
    .object({
      serverName: z
        .string()
        .regex(
          /^[a-zA-Z0-9_-]+$/,
          'Server name can only contain letters, numbers, hyphens, and underscores',
        )
        .optional()
        .describe('Name of the MCP server that users are allowed to configure'),
      serverCommand: z
        .array(z.string())
        .min(1, 'Server command must have at least one element (the command)')
        .optional()
        .describe(
          'Command array [command, ...args] to match exactly for allowed stdio servers',
        ),
      serverUrl: z
        .string()
        .optional()
        .describe(
          'URL pattern with wildcard support (e.g., "https://*.example.com/*") for allowed remote MCP servers',
        ),
      // Future extensibility: allowedTransports, requiredArgs, maxInstances, etc.
    })
    .refine(
      data => {
        const defined = count(
          [
            data.serverName !== undefined,
            data.serverCommand !== undefined,
            data.serverUrl !== undefined,
          ],
          Boolean,
        )
        return defined === 1
      },
      {
        message:
          'Entry must have exactly one of "serverName", "serverCommand", or "serverUrl"',
      },
    ),
)

/**
 * Schema for denied MCP server entry in enterprise denylist.
 * Supports matching by serverName, serverCommand, or serverUrl (mutually exclusive).
 */
export const DeniedMcpServerEntrySchema = lazySchema(() =>
  z
    .object({
      serverName: z
        .string()
        .regex(
          /^[a-zA-Z0-9_-]+$/,
          'Server name can only contain letters, numbers, hyphens, and underscores',
        )
        .optional()
        .describe('Name of the MCP server that is explicitly blocked'),
      serverCommand: z
        .array(z.string())
        .min(1, 'Server command must have at least one element (the command)')
        .optional()
        .describe(
          'Command array [command, ...args] to match exactly for blocked stdio servers',
        ),
      serverUrl: z
        .string()
        .optional()
        .describe(
          'URL pattern with wildcard support (e.g., "https://*.example.com/*") for blocked remote MCP servers',
        ),
      // Future extensibility: reason, blockedSince, etc.
    })
    .refine(
      data => {
        const defined = count(
          [
            data.serverName !== undefined,
            data.serverCommand !== undefined,
            data.serverUrl !== undefined,
          ],
          Boolean,
        )
        return defined === 1
      },
      {
        message:
          'Entry must have exactly one of "serverName", "serverCommand", or "serverUrl"',
      },
    ),
)

/**
 * Unified schema for settings files
 *
 * ⚠️ BACKWARD COMPATIBILITY NOTICE ⚠️
 *
 * This schema defines the structure of user settings files (.claude/settings.json).
 * We support backward-compatible changes! Here's how:
 *
 * ✅ ALLOWED CHANGES:
 * - Adding new optional fields (always use .optional())
 * - Adding new enum values (keeping existing ones)
 * - Adding new properties to objects
 * - Making validation more permissive
 * - Using union types for gradual migration (e.g., z.union([oldType, newType]))
 *
 * ❌ BREAKING CHANGES TO AVOID:
 * - Removing fields (mark as deprecated instead)
 * - Removing enum values
 * - Making optional fields required
 * - Making types more restrictive
 * - Renaming fields without keeping the old name
 *
 * TO ENSURE BACKWARD COMPATIBILITY:
 * 1. Run: npm run test:file -- test/utils/settings/backward-compatibility.test.ts
 * 2. If tests fail, you've introduced a breaking change
 * 3. When adding new fields, add a test to BACKWARD_COMPATIBILITY_CONFIGS
 *
 * The settings system handles backward compatibility automatically:
 * - When updating settings, invalid fields are preserved in the file (see settings.ts lines 233-249)
 * - Type coercion via z.coerce (e.g., env vars convert numbers to strings)
 * - .passthrough() preserves unknown fields in permissions object
 * - Invalid settings are simply not used, but remain in the file to be fixed by the user
 */

/**
 * Surfaces lockable by `strictPluginOnlyCustomization`. Exported so the
 * schema preprocess (below) and the runtime helper (pluginOnlyPolicy.ts)
 * share one source of truth.
 */
export const CUSTOMIZATION_SURFACES = [
  'skills',
  'agents',
  'hooks',
  'mcp',
] as const

export const SettingsSchema = lazySchema(() =>
  z
    .object({
      $schema: z
        .literal(CLAUDE_CODE_SETTINGS_SCHEMA_URL)
        .optional()
        .describe('JSON Schema reference for Claude Code settings'),
      versionNumber: z.object({
        ClaudeOAuthClientVersion: ClientVersionSchema().optional(),
        ClaudeApiClientVersion: ClientVersionSchema().optional(),
        CodexVersion: ClientVersionSchema().optional(),
        ClaudeSDKVersion: ClientVersionSchema().optional(),
      }).optional().describe('HTTP client version identifiers; omitted fields use built-in defaults. Does not change the build version or installed SDK.'),
      modelPricing: z
        .record(
          z.string(),
          z
            .object({
              inputTokens: z.number().nonnegative().optional(),
              input: z.number().nonnegative().optional(),
              input_tokens: z.number().nonnegative().optional(),
              outputTokens: z.number().nonnegative().optional(),
              output: z.number().nonnegative().optional(),
              output_tokens: z.number().nonnegative().optional(),
              cacheWrite5m: z.number().nonnegative().optional(),
              cache_write_5m: z.number().nonnegative().optional(),
              promptCacheWriteTokens: z.number().nonnegative().optional(),
              cacheWrite: z.number().nonnegative().optional(),
              cache_write: z.number().nonnegative().optional(),
              cacheWrite1h: z.number().nonnegative().optional(),
              cache_write_1h: z.number().nonnegative().optional(),
              promptCacheReadTokens: z.number().nonnegative().optional(),
              cacheRead: z.number().nonnegative().optional(),
              cache_read: z.number().nonnegative().optional(),
              webSearchRequests: z.number().nonnegative().optional(),
              web_search_requests: z.number().nonnegative().optional(),
              longPrompt: z
                .object({
                  abovePromptTokens: z.number().positive().optional(),
                  above_prompt_tokens: z.number().positive().optional(),
                  inputTokens: z.number().nonnegative().optional(),
                  input: z.number().nonnegative().optional(),
                  input_tokens: z.number().nonnegative().optional(),
                  outputTokens: z.number().nonnegative().optional(),
                  output: z.number().nonnegative().optional(),
                  output_tokens: z.number().nonnegative().optional(),
                  cacheWrite5m: z.number().nonnegative().optional(),
                  cache_write_5m: z.number().nonnegative().optional(),
                  promptCacheWriteTokens: z.number().nonnegative().optional(),
                  cacheWrite: z.number().nonnegative().optional(),
                  cache_write: z.number().nonnegative().optional(),
                  cacheWrite1h: z.number().nonnegative().optional(),
                  cache_write_1h: z.number().nonnegative().optional(),
                  promptCacheReadTokens: z.number().nonnegative().optional(),
                  cacheRead: z.number().nonnegative().optional(),
                  cache_read: z.number().nonnegative().optional(),
                  webSearchRequests: z.number().nonnegative().optional(),
                  web_search_requests: z.number().nonnegative().optional(),
                })
                .optional(),
              long_prompt: z
                .object({
                  abovePromptTokens: z.number().positive().optional(),
                  above_prompt_tokens: z.number().positive().optional(),
                  inputTokens: z.number().nonnegative().optional(),
                  input: z.number().nonnegative().optional(),
                  input_tokens: z.number().nonnegative().optional(),
                  outputTokens: z.number().nonnegative().optional(),
                  output: z.number().nonnegative().optional(),
                  output_tokens: z.number().nonnegative().optional(),
                  cacheWrite5m: z.number().nonnegative().optional(),
                  cache_write_5m: z.number().nonnegative().optional(),
                  promptCacheWriteTokens: z.number().nonnegative().optional(),
                  cacheWrite: z.number().nonnegative().optional(),
                  cache_write: z.number().nonnegative().optional(),
                  cacheWrite1h: z.number().nonnegative().optional(),
                  cache_write_1h: z.number().nonnegative().optional(),
                  promptCacheReadTokens: z.number().nonnegative().optional(),
                  cacheRead: z.number().nonnegative().optional(),
                  cache_read: z.number().nonnegative().optional(),
                  webSearchRequests: z.number().nonnegative().optional(),
                  web_search_requests: z.number().nonnegative().optional(),
                })
                .optional(),
            })
            .passthrough(),
        )
        .optional()
        .describe('Custom per-model token pricing overrides (USD per million tokens). Supports cacheWrite5m, cacheWrite1h, and longPrompt tiers as well as legacy keys.'),
      crossSessionInbound: z
        .enum(['accept', 'hold', 'refuse'])
        .optional()
        .describe('Admission policy for local peer messages. By default, matching permission classes are accepted; mismatches are held.'),
      autoCompactWindow: z
        .number()
        .int()
        .min(100_000)
        .max(1_000_000)
        .optional()
        .describe('Context token window at which automatic compaction begins'),
      modelSettings: z
        .record(
          z.string(),
          z
            .object({
              autoCompactWindow: z
                .union([
                  z.literal('auto'),
                  z.number().int().min(100_000).max(1_000_000),
                ])
                .optional()
                .describe(
                  'Auto-compact window for this model, in tokens (100000 to 1000000), or "auto" for the window tuned for the model. Within one settings file it replaces the top-level autoCompactWindow for the model. /autocompact saves here. The canonical model name as key also matches its dated, [1m], Bedrock and Vertex spellings.',
                ),
              effortLevel: z
                .enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'ultracode'])
                .optional()
                .catch(undefined)
                .describe('Effort level for this model. /effort and /model save here, as official Claude Code does; it wins over the top-level effortLevel.'),
            })
            .passthrough(),
        )
        .optional()
        .describe('Per-model settings keyed by canonical model name.'),
      managedSourcesBehavior: z
        .enum(['first-wins', 'merge'])
        .optional()
        .describe('Controls whether lower-priority managed settings sources are merged.'),
      parentSettingsBehavior: z
        .enum(['first-wins', 'merge'])
        .optional()
        .describe(
          'Controls whether the SDK parent tier (--managed-settings) layers under this admin tier. "first-wins" (default): it is dropped. "merge": its restrictive-only settings union under the admin tier.',
        ),
      apiKeyHelper: z
        .string()
        .optional()
        .describe('Path to a script that outputs authentication values'),
      awsCredentialExport: z
        .string()
        .optional()
        .describe('Path to a script that exports AWS credentials'),
      awsAuthRefresh: z
        .string()
        .optional()
        .describe('Path to a script that refreshes AWS authentication'),
      gcpAuthRefresh: z
        .string()
        .optional()
        .describe(
          'Command to refresh GCP authentication (e.g., gcloud auth application-default login)',
        ),
      // Gated so the SDK generator (which runs without CLAUDE_CODE_ENABLE_XAA)
      // doesn't surface this in GlobalClaudeSettings. Read via getXaaIdpSettings().
      // .passthrough() on the outer object keeps an existing settings.json key
      // alive across env-var-off sessions — it's just not schema-validated then.
      ...(isEnvTruthy(process.env.CLAUDE_CODE_ENABLE_XAA)
        ? {
            xaaIdp: z
              .object({
                issuer: z
                  .string()
                  .url()
                  .describe('IdP issuer URL for OIDC discovery'),
                clientId: z
                  .string()
                  .describe("Claude Code's client_id registered at the IdP"),
                callbackPort: z
                  .number()
                  .int()
                  .positive()
                  .optional()
                  .describe(
                    'Fixed loopback callback port for the IdP OIDC login. ' +
                      'Only needed if the IdP does not honor RFC 8252 port-any matching.',
                  ),
              })
              .optional()
              .describe(
                'XAA (SEP-990) IdP connection. Configure once; all XAA-enabled MCP servers reuse this.',
              ),
          }
        : {}),
      fileSuggestion: z
        .object({
          type: z.literal('command'),
          command: z.string(),
        })
        .optional()
        .describe('Custom file suggestion configuration for @ mentions'),
      respectGitignore: z
        .boolean()
        .optional()
        .describe(
          'Whether file picker should respect .gitignore files (default: true). ' +
            'Note: .ignore files are always respected.',
        ),
      cleanupPeriodDays: z
        .number()
        .nonnegative()
        .int()
        .optional()
        .describe(
          'Number of days to retain chat transcripts (default: 30). Setting to 0 disables session persistence entirely: no transcripts are written and existing transcripts are deleted at startup.',
        ),
      env: EnvironmentVariablesSchema()
        .optional()
        .describe('Environment variables to set for Claude Code sessions'),
      includeGitInstructions: z
        .boolean()
        .optional()
        .describe(
          "Include built-in commit and PR workflow instructions and git status in Claude's system prompt (default: false)",
        ),
      permissions: PermissionsSchema()
        .optional()
        .describe('Tool usage permissions configuration'),
      model: z
        .string()
        .optional()
        .describe('Override the default model used by Claude Code'),
      openaiModel: z
        .string()
        .optional()
        .describe(
          'Default model when CLAUDE_CODE_USE_OPENAI is set. Kept apart from model, which official Claude Code also reads',
        ),
      geminiModel: z
        .string()
        .optional()
        .describe(
          'Default model when CLAUDE_CODE_USE_GEMINI is set. Kept apart from model, which official Claude Code also reads',
        ),
      fallbackModel: z
        .array(z.string())
        .optional()
        .describe(
          'Fallback model(s) tried in order when the primary model is overloaded or unavailable. Each element accepts a model name or alias; "default" expands to the default model. CLI --fallback-model takes precedence.',
        ),
      compact: z
        .object({
          mode: z
            .enum(['claude', 'codex'])
            .optional()
            .describe(
              'Compact strategy. "claude" keeps the default Claude Code compact behavior; "codex" enables Codex-style compact projection.',
            ),
          codex: z
            .object({
              retainedUserMessageTokens: z
                .number()
                .int()
                .positive()
                .optional()
                .describe(
                  'Approximate token budget for recent user messages retained by Codex-style compact mode.',
                ),
              keepPostCompactAttachments: z
                .boolean()
                .optional()
                .describe(
                  'When true, Codex-style compact keeps the existing post-compact attachment rehydration behavior.',
                ),
            })
            .optional()
            .describe('Codex-style compact options.'),
          keepRecentRatio: z
            .number()
            .min(0)
            .max(0.5)
            .optional()
            .describe(
              'Fraction of the effective context window kept verbatim as the most recent API rounds when auto-compacting (dsh keeps 0.16). Unset keeps only the last round.',
            ),
        })
        .optional()
        .describe('Conversation compact strategy configuration'),
      uiName: z
        .string()
        .optional()
        .describe('Customize the UI name shown in the condensed logo header'),
      // Enterprise allowlist of models
      availableModels: z
        .array(z.string())
        .optional()
        .describe(
          'Allowlist of models that users can select. ' +
            'Accepts family aliases ("opus" allows any opus version), ' +
            'version prefixes ("opus-4-5" allows only that version), ' +
            'and full model IDs. ' +
            'If undefined, all models are available. If empty array, only the default model is available. ' +
            'Typically set in managed settings by enterprise administrators.',
        ),
      modelOverrides: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          'Override mapping from Anthropic model ID (e.g. "claude-opus-4-6") to provider-specific ' +
            'model ID (e.g. a Bedrock inference profile ARN). Typically set in managed settings by ' +
            'enterprise administrators.',
        ),
      // Whether to automatically approve all MCP servers in the project
      enableAllProjectMcpServers: z
        .boolean()
        .optional()
        .describe(
          'Whether to automatically approve all MCP servers in the project',
        ),
      // List of approved MCP servers from .mcp.json
      enabledMcpjsonServers: z
        .array(z.string())
        .optional()
        .describe('List of approved MCP servers from .mcp.json'),
      // List of rejected MCP servers from .mcp.json
      disabledMcpjsonServers: z
        .array(z.string())
        .optional()
        .describe('List of rejected MCP servers from .mcp.json'),
      // Enterprise allowlist of MCP servers
      allowedMcpServers: z
        .array(AllowedMcpServerEntrySchema())
        .optional()
        .describe(
          'Enterprise allowlist of MCP servers that can be used. ' +
            'Applies to all scopes including enterprise servers from managed-mcp.json. ' +
            'If undefined, all servers are allowed. If empty array, no servers are allowed. ' +
            'Denylist takes precedence - if a server is on both lists, it is denied.',
        ),
      // Enterprise denylist of MCP servers
      deniedMcpServers: z
        .array(DeniedMcpServerEntrySchema())
        .optional()
        .describe(
          'Enterprise denylist of MCP servers that are explicitly blocked. ' +
            'If a server is on the denylist, it will be blocked across all scopes including enterprise. ' +
            'Denylist takes precedence over allowlist - if a server is on both lists, it is denied.',
        ),
      hooks: HooksSchema()
        .optional()
        .describe('Custom commands to run before/after tool executions'),
      worktree: z
        .object({
          symlinkDirectories: z
            .array(z.string())
            .optional()
            .describe(
              'Directories to symlink from main repository to worktrees to avoid disk bloat. ' +
                'Must be explicitly configured - no directories are symlinked by default. ' +
                'Common examples: "node_modules", ".cache", ".bin"',
            ),
          sparsePaths: z
            .array(z.string())
            .optional()
            .describe(
              'Directories to include when creating worktrees, via git sparse-checkout (cone mode). ' +
                'Dramatically faster in large monorepos — only the listed paths are written to disk.',
            ),
          baseRef: z
            .enum(['fresh', 'head'])
            .optional()
            .describe(
              "Which ref new worktrees branch from. 'fresh' (default) branches from origin/<default-branch> for a clean tree. 'head' branches from your current local HEAD so unpushed commits and feature-branch state are present. Applies to --worktree, EnterWorktree, and agent isolation.",
            ),
        })
        .optional()
        .describe('Git worktree configuration for --worktree flag.'),
      // Whether to disable all hooks and statusLine
      disableAllHooks: z
        .boolean()
        .optional()
        .describe('Disable all hooks and statusLine execution'),
      // Which shell backs input-box `!` (see docs/design/ps-shell-selection.md §4.2)
      defaultShell: z
        .enum(['bash', 'powershell'])
        .optional()
        .describe(
          'Default shell for input-box ! commands. ' +
            "Defaults to 'bash' on all platforms (no Windows auto-flip).",
        ),
      // Only run hooks defined in managed settings (managed-settings.json)
      allowManagedHooksOnly: z
        .boolean()
        .optional()
        .describe(
          'When true (and set in managed settings), only hooks from managed settings run. ' +
            'User, project, and local hooks are ignored.',
        ),
      // Allowlist of URL patterns HTTP hooks may target (follows allowedMcpServers precedent)
      allowedHttpHookUrls: z
        .array(z.string())
        .optional()
        .describe(
          'Allowlist of URL patterns that HTTP hooks may target. ' +
            'Supports * as a wildcard (e.g. "https://hooks.example.com/*"). ' +
            'When set, HTTP hooks with non-matching URLs are blocked. ' +
            'If undefined, all URLs are allowed. If empty array, no HTTP hooks are allowed. ' +
            'Arrays merge across settings sources (same semantics as allowedMcpServers).',
        ),
      // Allowlist of env var names HTTP hooks may interpolate into headers
      httpHookAllowedEnvVars: z
        .array(z.string())
        .optional()
        .describe(
          'Allowlist of environment variable names HTTP hooks may interpolate into headers. ' +
            "When set, each hook's effective allowedEnvVars is the intersection with this list. " +
            'If undefined, no restriction is applied. ' +
            'Arrays merge across settings sources (same semantics as allowedMcpServers).',
        ),
      // Only use permission rules defined in managed settings (managed-settings.json)
      allowManagedPermissionRulesOnly: z
        .boolean()
        .optional()
        .describe(
          'When true (and set in managed settings), only permission rules (allow/deny/ask) from managed settings are respected. ' +
            'User, project, local, and CLI argument permission rules are ignored.',
        ),
      // Only read MCP allowlist policy from managed settings
      allowManagedMcpServersOnly: z
        .boolean()
        .optional()
        .describe(
          'When true (and set in managed settings), allowedMcpServers is only read from managed settings. ' +
            'deniedMcpServers still merges from all sources, so users can deny servers for themselves. ' +
            'Users can still add their own MCP servers, but only the admin-defined allowlist applies.',
        ),
      // Force customizations through plugins only (LinkedIn ask via GTM)
      strictPluginOnlyCustomization: z
        .preprocess(
          // Forwards-compat: drop unknown surface names so a future enum
          // value (e.g. 'commands') doesn't fail safeParse and null out the
          // ENTIRE managed-settings file (settings.ts:101). ["skills",
          // "commands"] on an old client → ["skills"] → locks what it knows,
          // ignores what it doesn't. Degrades to less-locked, never to
          // everything-unlocked.
          v =>
            Array.isArray(v)
              ? v.filter(x =>
                  (CUSTOMIZATION_SURFACES as readonly string[]).includes(x),
                )
              : v,
          z.union([z.boolean(), z.array(z.enum(CUSTOMIZATION_SURFACES))]),
        )
        .optional()
        // Non-array invalid values ("skills" string, {object}) pass through
        // the preprocess unchanged and would fail the union → null the whole
        // managed-settings file. .catch drops the field to undefined instead.
        // Degrades to unlocked-for-this-field, never to everything-broken.
        // Doctor flags the raw value.
        .catch(undefined)
        .describe(
          'When set in managed settings, blocks non-plugin customization sources for the listed surfaces. ' +
            'Array form locks specific surfaces (e.g. ["skills", "hooks"]); `true` locks all four; `false` is an explicit no-op. ' +
            'Blocked: ~/.claude/{surface}/, .claude/{surface}/ (project), settings.json hooks, .mcp.json. ' +
            'NOT blocked: managed (policySettings) sources, plugin-provided customizations. ' +
            'Composes with strictKnownMarketplaces for end-to-end admin control — plugins gated by ' +
            'marketplace allowlist, everything else blocked here.',
        ),
      // Status line for custom status line display
      statusLine: z
        .object({
          type: z.literal('command'),
          command: z.string(),
          padding: z.number().optional(),
        })
        .optional()
        .describe('Custom status line display configuration'),
      subagentStatusLine: z
        .object({
          type: z.literal('command'),
          command: z.string(),
        })
        .optional()
        .describe(
          'Custom per-subagent status line shown in the agent panel; receives row context as JSON on stdin',
        ),
      // Enabled plugins using marketplace-first format
      enabledPlugins: z
        .record(
          z.string(),
          z.union([z.array(z.string()), z.boolean(), z.undefined()]),
        )
        .optional()
        .describe(
          'Enabled plugins using plugin-id@marketplace-id format. Example: { "formatter@anthropic-tools": true }. Also supports extended format with version constraints.',
        ),
      prependPlugins: z
        .array(z.string())
        .optional()
        .catch(undefined)
        .describe(
          'Mods whose hooks run outermost, in listed order. Only managed settings may order managed plugins; without managed settings, user settings may order their own plugins. Project, local, and flag sources are ignored.',
        ),
      appendPlugins: z
        .array(z.string())
        .optional()
        .catch(undefined)
        .describe(
          'Mods whose hooks run after user plugins and before builtins, in listed order. Uses the same source rules as prependPlugins; an ID in both lists is prepended.',
        ),
      favoritePlugins: z
        .array(z.string())
        .optional()
        .describe(
          'Favorite plugins using plugin-id@marketplace-id format. Favorite installed plugins are prioritized in the Installed plugins view.',
        ),
      disabledCodexApps: z
        .array(z.string())
        .optional()
        .describe(
          'ChatGPT connector IDs hidden from the AI tool pool. The shared host-owned codex_apps MCP remains connected so disabled Apps can still be managed and re-enabled.',
        ),
      // Extra marketplaces for this repository (usually for project settings)
      extraKnownMarketplaces: z
        .record(z.string(), ExtraKnownMarketplaceSchema())
        .check(ctx => {
          // For settings sources, key must equal source.name. diffMarketplaces
          // looks up materialized state by dict key; addMarketplaceSource stores
          // under marketplace.name (= source.name for settings). A mismatch means
          // the reconciler never converges — every session: key-lookup misses →
          // 'missing' → source-idempotency returns alreadyMaterialized but
          // installed++ anyway → pointless cache clears. For github/git/url the
          // name comes from a fetched marketplace.json (mismatch is expected and
          // benign); for settings, both key and name are user-authored in the
          // same JSON object.
          for (const [key, entry] of Object.entries(ctx.value)) {
            if (
              entry.source.source === 'settings' &&
              entry.source.name !== key
            ) {
              ctx.issues.push({
                code: 'custom',
                input: entry.source.name,
                path: [key, 'source', 'name'],
                message:
                  `Settings-sourced marketplace name must match its extraKnownMarketplaces key ` +
                  `(got key "${key}" but source.name "${entry.source.name}")`,
              })
            }
          }
        })
        .optional()
        .describe(
          'Additional marketplaces to make available for this repository. Typically used in repository .claude/settings.json to ensure team members have required plugin sources.',
        ),
      // Enterprise strict list of allowed marketplace sources (policy settings only)
      // When set, ONLY these exact sources can be added. Check happens BEFORE download.
      strictKnownMarketplaces: z
        .array(MarketplaceSourceSchema())
        .optional()
        .describe(
          'Enterprise strict list of allowed marketplace sources. When set in managed settings, ' +
            'ONLY these exact sources can be added as marketplaces. The check happens BEFORE ' +
            'downloading, so blocked sources never touch the filesystem. ' +
            'Note: this is a policy gate only — it does NOT register marketplaces. ' +
            'To pre-register allowed marketplaces for users, also set extraKnownMarketplaces.',
        ),
      // Enterprise blocklist of marketplace sources (policy settings only)
      // When set, these exact sources are blocked. Check happens BEFORE download.
      blockedMarketplaces: z
        .array(MarketplaceSourceSchema())
        .optional()
        .describe(
          'Enterprise blocklist of marketplace sources. When set in managed settings, ' +
            'these exact sources are blocked from being added as marketplaces. The check happens BEFORE ' +
            'downloading, so blocked sources never touch the filesystem.',
        ),
      // Force a specific login method: 'claudeai' for Claude Pro/Max, 'console' for Console billing
      forceLoginMethod: z
        .enum(['claudeai', 'console'])
        .optional()
        .describe(
          'Force a specific login method: "claudeai" for Claude Pro/Max, "console" for Console billing',
        ),
      // Organization UUID to use for OAuth login (will be added as URL param to authorization URL)
      forceLoginOrgUUID: z
        .string()
        .optional()
        .describe('Organization UUID to use for OAuth login'),
      otelHeadersHelper: z
        .string()
        .optional()
        .describe('Path to a script that outputs OpenTelemetry headers'),
      tui: z
        .enum(['default', 'fullscreen'])
        .optional()
        .describe('Terminal UI renderer. Changing this setting requires a restart.'),
      outputStyle: z
        .string()
        .optional()
        .describe('Controls the output style for assistant responses'),
      viewMode: z
        .enum(['default', 'verbose', 'focus'])
        .optional()
        .catch(undefined)
        .describe('Default transcript view mode on startup'),
      // /config preferences official Claude Code keeps here; mirrored with
      // ~/.claude.json by src/utils/settings/uiPrefs.ts.
      theme: z.string().optional().catch(undefined).describe('Color theme (/theme)'),
      editorMode: z.enum(EDITOR_MODES).optional().catch(undefined).describe('Prompt editor key bindings'),
      preferredNotifChannel: z
        .enum(NOTIFICATION_CHANNELS)
        .optional()
        .catch(undefined)
        .describe('How to send desktop notifications'),
      verbose: z.boolean().optional().catch(undefined).describe('Show full tool output'),
      autoCompactEnabled: z.boolean().optional().catch(undefined).describe('Compact the conversation automatically near the context limit'),
      fileCheckpointingEnabled: z.boolean().optional().catch(undefined).describe('Snapshot files before edits so /rewind can restore them'),
      showTurnDuration: z.boolean().optional().catch(undefined).describe('Show the duration after each assistant turn'),
      terminalProgressBarEnabled: z.boolean().optional().catch(undefined).describe('Emit OSC 9;4 progress sequences during long operations'),
      todoFeatureEnabled: z.boolean().optional().catch(undefined).describe('Enable the todo / task tracking panel'),
      inputNeededNotifEnabled: z.boolean().optional().catch(undefined).describe('Notify when Claude needs input'),
      agentPushNotifEnabled: z.boolean().optional().catch(undefined).describe('Push notifications from background agents'),
      remoteControlAtStartup: z.boolean().optional().catch(undefined).describe('Start Remote Control with each session'),
      language: z
        .string()
        .optional()
        .describe(
          'Preferred language for Claude responses and voice dictation (e.g., "japanese", "spanish")',
        ),
      skipWebFetchPreflight: z
        .boolean()
        .optional()
        .describe(
          'Skip the WebFetch blocklist check for enterprise environments with restrictive security policies',
        ),
      sandbox: SandboxSettingsSchema().optional(),
      feedbackSurveyRate: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe(
          'Probability (0–1) that the session quality survey appears when eligible. 0.05 is a reasonable starting point.',
        ),
      spinnerTipsEnabled: z
        .boolean()
        .optional()
        .describe('Whether to show tips in the spinner'),
      spinnerVerbs: z
        .object({
          mode: z.enum(['append', 'replace']),
          verbs: z.array(z.string()),
        })
        .optional()
        .describe(
          'Customize spinner verbs. mode: "append" adds verbs to defaults, "replace" uses only your verbs.',
        ),
      spinnerTipsOverride: z
        .object({
          excludeDefault: z.boolean().optional(),
          tips: z.array(z.string()),
        })
        .optional()
        .describe(
          'Override spinner tips. tips: array of tip strings. excludeDefault: if true, only show custom tips (default: false).',
        ),
      maxProseWidth: z.number().int().min(40).optional().catch(undefined).describe(
        'Maximum terminal width of response prose. Minimum 40; tables and code keep the full width. Unset uses the full terminal width.',
      ),
      syntaxHighlightingDisabled: z
        .boolean()
        .optional()
        .describe('Whether to disable syntax highlighting in diffs'),
      terminalTitleFromRename: z
        .boolean()
        .optional()
        .describe(
          'Whether /rename updates the terminal tab title (defaults to true). Set to false to keep auto-generated topic titles.',
        ),
      respondToBashCommands: z
        .boolean()
        .optional()
        .describe(
          'Whether Claude responds after an input-box ! bash command runs. Set to false to add the command output to context without a response. Default: true.',
        ),
      alwaysThinkingEnabled: z
        .boolean()
        .optional()
        .describe(
          'When false, thinking is disabled. When absent or true, thinking is ' +
            'enabled automatically for supported models.',
        ),
      effortLevel: z
        .enum([
          'minimal',
          'low',
          'medium',
          'high',
          'xhigh',
          'max',
          'ultra',
          'ultracode',
        ])
        .optional()
        .catch(undefined)
        .describe('Persisted effort level for supported models.'),
      ultracodeKeywordTrigger: z
        .boolean()
        .optional()
        .describe('Enable the "ultracode" keyword trigger. Default: true.'),
      workflowKeywordTriggerEnabled: z
        .boolean()
        .optional()
        .describe(
          'Enable the workflow keyword trigger. Default: true. Takes precedence over ultracodeKeywordTrigger.',
        ),
      skipWorkflowUsageWarning: z
        .boolean()
        .optional()
        .describe('Skip the usage warning shown before a dynamic workflow runs. Default: false.'),
      autoContinueAtUsageLimit: z
        .boolean()
        .optional()
        .describe(
          'When a claude.ai usage limit stops a dynamic workflow agent, pause the workflow until the limit resets and re-run the waiting agents. Default: true.',
        ),
      enableWorkflows: z
        .boolean()
        .optional()
        .describe('Enable or disable dynamic Workflow tools. Unset = on, except on the Pro plan.'),
      disableWorkflows: z
        .boolean()
        .optional()
        .describe('Disable dynamic Workflow tools, overriding enableWorkflows.'),
      workflowSizeGuideline: z
        .enum(['unrestricted', 'small', 'medium', 'large'])
        .optional()
        .describe(
          'Advisory size guideline for the dynamic workflows Claude writes: "small" aims for fewer than 5 agents, "medium" fewer than 10, "large" fewer than 50, and "unrestricted" sends no guideline. Unset defaults to "medium", or "small" on Pro plans. A value here takes precedence over the "Dynamic workflow size" choice in /config. This is a guideline, not an enforced limit.',
        ),
      advisorModel: z
        .string()
        .optional()
        .describe('Advisor model for the server-side advisor tool.'),
      openaiEditTools: z
        .enum(['all', 'apply_patch'])
        .optional()
        .describe(
          'File editing tools offered to OpenAI models. "apply_patch" (default) offers only apply_patch, like Codex; "all" also offers Edit and Write.',
        ),
      daybreak: z
        .enum(['blue', 'red', 'off'])
        .optional()
        .describe(
          'OpenAI Daybreak access program for Responses requests. Use off to explicitly select standard access.',
        ),
      fastMode: z
        .boolean()
        .optional()
        .describe(
          'When true, fast mode is enabled. When absent or false, fast mode is off.',
        ),
      fastModePerSessionOptIn: z
        .boolean()
        .optional()
        .describe(
          'When true, fast mode does not persist across sessions. Each session starts with fast mode off.',
        ),
      promptSuggestionEnabled: z
        .boolean()
        .optional()
        .describe(
          'When false, prompt suggestions are disabled. When absent or true, ' +
            'prompt suggestions are enabled.',
        ),
      skillListingBudgetFraction: z
        .number()
        .gt(0)
        .lte(1)
        .optional()
        .describe(
          'Fraction of the context window (in characters) reserved for the skill listing sent to Claude (default: 0.01 = 1%). ' +
            'When the listing exceeds this, descriptions are shortened to fit. Raise to opt in to higher per-turn context cost.',
        ),
      skillListingMaxDescChars: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Per-skill description character cap in the skill listing sent to Claude (default: 1536). ' +
            'Descriptions longer than this are truncated. Raise to opt in to higher per-turn context cost.',
        ),
      skillOverrides: z
        .record(
          z.string(),
          z.enum(['on', 'name-only', 'user-invocable-only', 'off']),
        )
        .optional()
        .describe(
          'Per-skill listing overrides keyed by skill name. "name-only" lists the skill without its description; ' +
            '"user-invocable-only" hides it from the model but keeps /name; "off" disables it. Plugin skills are not affected.',
        ),
      idleCompaction: z
        .boolean()
        .optional()
        .describe(
          'When false, a long conversation left idle is not compacted before ' +
            'its one-hour prompt cache expires. Default true.',
        ),
      agentSummary: z
        .enum(['full', 'short', 'off'])
        .optional()
        .catch(undefined)
        .describe(
          'Progress label for running background agents (' +
            'subagentStatusLine, SDK task_progress). "full" (default) forks ' +
            "the agent's transcript every 30s; \"short\" sends compact notes " +
            'of recent steps instead; "off" disables it.',
        ),
      awaySummaryEnabled: z
        .boolean()
        .optional()
        .describe(
          'When false, the automatic session recap shown after returning to an ' +
            'unfocused terminal is disabled. /recap still works on demand.',
        ),
      showClearContextOnPlanAccept: z
        .boolean()
        .optional()
        .describe(
          'When true, the plan-approval dialog offers a "clear context" option. Defaults to false.',
        ),
      agent: z
        .string()
        .optional()
        .describe(
          'Name of an agent (built-in or custom) to use for the main thread. ' +
            "Applies the agent's system prompt, tool restrictions, and model.",
        ),
      companyAnnouncements: z
        .array(z.string())
        .optional()
        .describe(
          'Company announcements to display at startup (one will be randomly selected if multiple are provided)',
        ),
      pluginConfigs: z
        .record(
          z.string(),
          z.object({
            mcpServers: z
              .record(
                z.string(),
                z.record(
                  z.string(),
                  z.union([
                    z.string(),
                    z.number(),
                    z.boolean(),
                    z.array(z.string()),
                  ]),
                ),
              )
              .optional()
              .describe(
                'User configuration values for MCP servers keyed by server name',
              ),
            options: z
              .record(
                z.string(),
                z.union([
                  z.string(),
                  z.number(),
                  z.boolean(),
                  z.array(z.string()),
                ]),
              )
              .optional()
              .describe(
                'Non-sensitive option values from plugin manifest userConfig, keyed by option name. Sensitive values go to secure storage instead.',
              ),
          }),
        )
        .optional()
        .describe(
          'Per-plugin configuration including MCP server user configs, keyed by plugin ID (plugin@marketplace format)',
        ),
      remote: z
        .object({
          defaultEnvironmentId: z
            .string()
            .optional()
            .describe('Default environment ID to use for remote sessions'),
        })
        .optional()
        .describe('Remote session configuration'),
      autoUpdatesChannel: z
        .enum(['latest', 'stable'])
        .optional()
        .describe('Release channel for auto-updates (latest or stable)'),
      ...(feature('LODESTONE')
        ? {
            disableDeepLinkRegistration: z
              .enum(['disable'])
              .optional()
              .describe(
                'Prevent claude-cli:// protocol handler registration with the OS',
              ),
          }
        : {}),
      minimumVersion: z
        .string()
        .optional()
        .describe(
          'Minimum version to stay on - prevents downgrades when switching to stable channel',
        ),
      planModeAvailable: z
        .boolean()
        .optional()
        .describe('Enable Plan mode tools, commands, and instructions (default: false)'),
      plansDirectory: z
        .string()
        .optional()
        .describe(
          'Custom directory for plan files, relative to project root. ' +
            'If not set, defaults to ~/.claude/plans/',
        ),
      ...(isAnt()
        ? {
            classifierPermissionsEnabled: z
              .boolean()
              .optional()
              .describe(
                'Enable AI-based classification for Bash(prompt:...) permission rules',
              ),
          }
        : {}),
      ...(feature('PROACTIVE') || feature('KAIROS')
        ? {
            minSleepDurationMs: z
              .number()
              .nonnegative()
              .int()
              .optional()
              .describe(
                'Minimum duration in milliseconds that the Sleep tool must sleep for. ' +
                  'Useful for throttling proactive tick frequency.',
              ),
            maxSleepDurationMs: z
              .number()
              .int()
              .min(-1)
              .optional()
              .describe(
                'Maximum duration in milliseconds that the Sleep tool can sleep for. ' +
                  'Set to -1 for indefinite sleep (waits for user input). ' +
                  'Useful for limiting idle time in remote/managed environments.',
              ),
          }
        : {}),
      ...(feature('VOICE_MODE')
        ? {
            voiceEnabled: z
              .boolean()
              .optional()
              .describe('Enable voice mode (hold-to-talk dictation)'),
          }
        : {}),
      ...(feature('KAIROS')
        ? {
            assistant: z
              .boolean()
              .optional()
              .describe(
                'Start Claude in assistant mode (custom system prompt, brief view, scheduled check-in skills)',
              ),
            assistantName: z
              .string()
              .optional()
              .describe(
                'Display name for the assistant, shown in the claude.ai session list',
              ),
          }
        : {}),
      // Teams/Enterprise opt-IN for channel notifications. Default OFF.
      // MCP servers that declare the claude/channel capability can push
      // inbound messages into the conversation; for managed orgs this only
      // works when explicitly enabled. Which servers can connect at all is
      // still governed by allowedMcpServers/deniedMcpServers. Not
      // feature-spread: KAIROS_CHANNELS is external:true, and the spread
      // wrecks type inference for allowedChannelPlugins (the .passthrough()
      // catch-all gives {} instead of the array type).
      channelsEnabled: z
        .boolean()
        .optional()
        .describe(
          'Managed-installation opt-in for channel notifications (MCP servers with the ' +
            'claude/channel capability pushing inbound messages). Required when managed settings exist or on Team/Enterprise. ' +
            'Set true to allow; users then select servers via --channels.',
        ),
      // Org-level channel plugin allowlist. When set, REPLACES the
      // Anthropic ledger — admin owns the trust decision. Undefined means
      // fall back to the ledger. Plugin-only entry shape (same as the
      // ledger); server-kind entries still need the dev flag.
      allowedChannelPlugins: z
        .array(
          z.object({
            marketplace: z.string(),
            plugin: z.string(),
          }),
        )
        .optional()
        .describe(
          'Managed allowlist of channel plugins. When set, ' +
            'replaces the default Anthropic allowlist — admins decide which ' +
            'plugins may push inbound messages. Undefined falls back to the default. ' +
            'Requires channelsEnabled: true.',
        ),
      ...(feature('KAIROS') || feature('KAIROS_BRIEF')
        ? {
            defaultView: z
              .enum(['chat', 'transcript'])
              .optional()
              .describe(
                'Default transcript view: chat (SendUserMessage checkpoints only) or transcript (full)',
              ),
          }
        : {}),
      spellcheck: z
        .object({
          enabled: z
            .boolean()
            .optional()
            .catch(undefined)
            .describe('Turn on spell checking of the prompt input (default: false)'),
          checker: z
            .string()
            .optional()
            .catch(undefined)
            .describe(
              'Which spell checker to run: "aspell", "hunspell", "ispell", or "auto" (default) for the first of those found on PATH',
            ),
          language: z
            .string()
            .optional()
            .catch(undefined)
            .describe(
              'Dictionary to use, passed to the checker as-is (aspell --lang, hunspell -d, ispell -d), e.g. "en_GB"; names are checker-specific (letters, digits and _ - . , only). Default: the checker\'s own default',
            ),
          color: z
            .string()
            .optional()
            .catch(undefined)
            .describe(
              'Color of misspelled words (they are also underlined): a terminal color name such as "red" or "magenta", "#rrggbb", "rgb(r,g,b)", "ansi256(n)" or "ansi:<name>". Default: the theme\'s error color',
            ),
        })
        .passthrough()
        .optional()
        .catch(undefined)
        .describe(
          'Underline misspelled words in the prompt input as you type, using an installed aspell, hunspell or ispell (off unless "enabled" is true; does nothing if none is installed). Read from user, flag and managed settings only (the whole block from the highest-precedence of those applies); ignored in project .claude/settings.json and .claude/settings.local.json.',
        ),
      timeFormat: z
        .string()
        .optional()
        .describe(
          'Clock format for times shown in the UI: "auto" (default, follows the locale), "12-hour", "24-hour", "24-hour-utc" ("18:05Z"), or a strftime pattern such as "%H:%M" (any value containing "%"; other values read as "auto"). A pattern replaces the time everywhere; message timestamps show only the pattern, so include %Y-%m-%d for the date. /config offers the presets; a pattern is set here.',
        ),
      timeZone: z
        .string()
        .optional()
        .describe(
          'IANA time zone for times shown in the UI, e.g. "UTC" or "Europe/Dublin". Default: the system time zone. An unknown name falls back to the system time zone.',
        ),
      axScreenReader: z
        .boolean()
        .optional()
        .describe(
          'Render screen-reader friendly output (flat text, no decorative borders or animations). Overridden by the CLAUDE_AX_SCREEN_READER env var and the --ax-screen-reader CLI flag. Ignored in project and local settings.',
        ),
      prefersReducedMotion: z
        .boolean()
        .optional()
        .describe(
          'Reduce or disable animations for accessibility (spinner shimmer, flash effects, etc.)',
        ),
      autoMemoryEnabled: z
        .boolean()
        .optional()
        .describe(
          'Enable auto-memory for this project. When false, Claude will not read from or write to the auto-memory directory.',
        ),
      memory: z
        .object({
          sqlite: z
            .object({
              enabled: z
                .boolean()
                .optional()
                .describe(
                  'Search memory with the Recall tool (local SQLite FTS5 index) instead of loading MEMORY.md into every request. Memory files and MEMORY.md are still kept, so turning this off loses nothing. Requires auto-memory.',
                ),
              scopes: z
                .array(z.enum(['user', 'project', 'session']))
                .optional()
                .describe(
                  'What Recall can search: user (memories saved in other projects, read-only), project (this project\'s memory directory), session (this project\'s past session transcripts). Defaults to all three.',
                ),
            })
            .optional(),
          extraction: z
            .enum(['everyTurns', 'sessionEnd', 'off'])
            .optional()
            .describe(
              'When background memory extraction runs: off (default), sessionEnd (once when the conversation ends: exit, /clear, /resume), or everyTurns (after each turn). Each run is a model call, so less often costs fewer tokens.',
            ),
        })
        .optional()
        .describe('Memory system options'),
      autoMemoryDirectory: z
        .string()
        .optional()
        .describe(
          'Custom directory path for auto-memory storage. Supports ~/ prefix for home directory expansion. Ignored if set in projectSettings (checked-in .claude/settings.json) for security. When unset, defaults to ~/.claude/projects/<sanitized-cwd>/memory/.',
        ),
      autoDreamEnabled: z
        .boolean()
        .optional()
        .describe(
          'Enable background memory consolidation (auto-dream). When set, overrides the server-side default.',
        ),
      showThinkingSummaries: z
        .boolean()
        .optional()
        .describe(
          'Show thinking summaries in the transcript view (ctrl+o). Default: false.',
        ),
      skipDangerousModePermissionPrompt: z
        .boolean()
        .optional()
        .describe(
          'Whether the user has accepted the bypass permissions mode dialog',
        ),
      ...(feature('TRANSCRIPT_CLASSIFIER')
        ? {
            skipAutoPermissionPrompt: z
              .boolean()
              .optional()
              .describe(
                'Whether the user has accepted the auto mode opt-in dialog',
              ),
            useAutoModeDuringPlan: z
              .boolean()
              .optional()
              .describe(
                'Whether plan mode uses auto mode semantics when auto mode is available (default: true)',
              ),
            autoMode: z
              .object({
                allow: z
                  .array(z.string())
                  .optional()
                  .describe('Rules for the auto mode classifier allow section'),
                soft_deny: z
                  .array(z.string())
                  .optional()
                  .describe('Rules for the auto mode classifier deny section'),
                hard_deny: z
                  .array(z.string())
                  .optional()
                  .describe(
                    'Rules for the auto mode classifier HARD BLOCK section \u2014 security boundaries that user intent does NOT clear. Include the literal string "$defaults" to inherit the built-in rules at that position.',
                  ),
                ...(isAnt()
                  ? {
                      // Back-compat alias for ant users; external users use soft_deny
                      deny: z.array(z.string()).optional(),
                    }
                  : {}),
                environment: z
                  .array(z.string())
                  .optional()
                  .describe(
                    'Entries for the auto mode classifier environment section',
                  ),
                classifyAllShell: z
                  .boolean()
                  .optional()
                  .describe(
                    'When true, every Bash/PowerShell allow rule is suspended while auto mode is active so all shell commands are routed through the classifier (higher safety, more classifier calls). Default: false.',
                  ),
              })
              .optional()
              .describe('Auto mode classifier prompt customization'),
          }
        : {}),
      disableAutoMode: z
        .enum(['disable'])
        .optional()
        .describe('Disable auto mode'),
      sshConfigs: z
        .array(
          z.object({
            id: z
              .string()
              .describe(
                'Unique identifier for this SSH config. Used to match configs across settings sources.',
              ),
            name: z.string().describe('Display name for the SSH connection'),
            sshHost: z
              .string()
              .describe(
                'SSH host in format "user@hostname" or "hostname", or a host alias from ~/.ssh/config',
              ),
            sshPort: z
              .number()
              .int()
              .optional()
              .describe('SSH port (default: 22)'),
            sshIdentityFile: z
              .string()
              .optional()
              .describe('Path to SSH identity file (private key)'),
            startDirectory: z
              .string()
              .optional()
              .describe(
                'Default working directory on the remote host. ' +
                  'Supports tilde expansion (e.g. ~/projects). ' +
                  'If not specified, defaults to the remote user home directory. ' +
                  'Can be overridden by the [dir] positional argument in `claude ssh <config> [dir]`.',
              ),
          }),
        )
        .optional()
        .describe(
          'SSH connection configurations for remote environments. ' +
            'Typically set in managed settings by enterprise administrators ' +
            'to pre-configure SSH connections for team members.',
        ),
      claudeMdExcludes: z
        .array(z.string())
        .optional()
        .describe(
          'Glob patterns or absolute paths of instruction files to exclude from loading, including AGENTS.md, CLAUDE.md, CLAUDE.local.md, rules, and imported files. ' +
            'Patterns are matched against absolute file paths using picomatch. ' +
            'Only applies to User, Project, and Local memory types (Managed/policy files cannot be excluded). ' +
            'Examples: "/home/user/monorepo/AGENTS.md", "**/AGENTS.md", "**/code/CLAUDE.md", "**/some-dir/.claude/rules/**"',
        ),
      disableCommandPluginSources: z
        .boolean()
        .optional()
        .describe(
          'Controls the `command` plugin source, whose plugin directory is produced by running a marketplace-declared command on this machine. true: command-sourced plugins are never installed, updated, or re-resolved (the command never runs). false: explicitly allowed. ' +
            'Unset: follows allowManagedHooksOnly \u2014 an org that restricts hook execution to managed ' +
            'settings gets command sources disabled too. Only honored from managed settings.',
        ),
      sessionMcpServers: z
        .record(z.string(), z.boolean())
        .optional()
        .describe(
          'MCP server name to on/off for this process only, set by claude web for one session. ' +
            'Wins over disabledMcpServers / enabledMcpServers; managed allow and deny lists still apply. Only honored from --settings.',
        ),
      disableSideloadFlags: z
        .boolean()
        .optional()
        .describe('Administrator-managed restriction on sideloaded plugins, custom agents, and server-delivered MCP configurations. Only honored from managed settings.'),
      pluginTrustMessage: z
        .string()
        .optional()
        .describe(
          'Custom message to append to the plugin trust warning shown before installation. ' +
            'Only read from policy settings (managed-settings.json / MDM). ' +
            'Useful for enterprise administrators to add organization-specific context ' +
            '(e.g., "All plugins from our internal marketplace are vetted and approved.").',
        ),
    })
    .passthrough(),
)

/**
 * Internal type for plugin hooks - includes plugin context for execution.
 * Not a Zod schema since it's not user-facing (plugins provide native hooks).
 */
export type PluginHookMatcher = {
  matcher?: string
  hooks: HookCommand[]
  pluginRoot: string
  pluginName: string
  pluginId: string // format: "pluginName@marketplaceName"
}

/**
 * Internal type for skill hooks - includes skill context for execution.
 * Not a Zod schema since it's not user-facing (skills provide native hooks).
 */
export type SkillHookMatcher = {
  matcher?: string
  hooks: HookCommand[]
  skillRoot: string
  skillName: string
}

export type AllowedMcpServerEntry = z.infer<
  ReturnType<typeof AllowedMcpServerEntrySchema>
>
export type DeniedMcpServerEntry = z.infer<
  ReturnType<typeof DeniedMcpServerEntrySchema>
>
export type SettingsJson = z.infer<ReturnType<typeof SettingsSchema>>

/**
 * Type guard for MCP server entry with serverName
 */
export function isMcpServerNameEntry(
  entry: AllowedMcpServerEntry | DeniedMcpServerEntry,
): entry is { serverName: string } {
  return 'serverName' in entry && entry.serverName !== undefined
}

/**
 * Type guard for MCP server entry with serverCommand
 */
export function isMcpServerCommandEntry(
  entry: AllowedMcpServerEntry | DeniedMcpServerEntry,
): entry is { serverCommand: string[] } {
  return 'serverCommand' in entry && entry.serverCommand !== undefined
}

/**
 * Type guard for MCP server entry with serverUrl
 */
export function isMcpServerUrlEntry(
  entry: AllowedMcpServerEntry | DeniedMcpServerEntry,
): entry is { serverUrl: string } {
  return 'serverUrl' in entry && entry.serverUrl !== undefined
}

/**
 * User configuration values for MCPB MCP servers
 */
export type UserConfigValues = Record<
  string,
  string | number | boolean | string[]
>

/**
 * Plugin configuration stored in settings.json
 */
export type PluginConfig = {
  mcpServers?: {
    [serverName: string]: UserConfigValues
  }
}
