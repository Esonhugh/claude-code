/**
 * Shared utilities for spawning teammates across different backends.
 */

import {
  getChromeFlagOverride,
  getFlagSettingsPath,
  getInlineMcpConfigs,
  getInlinePlugins,
  getInlinePluginsNoMcp,
  getInlinePluginUrls,
  getMainLoopModelOverride,
  getSessionBypassPermissionsMode,
  getStrictMcpConfig,
} from '../../bootstrap/state.js'
import { quote } from '../bash/shellQuote.js'
import type { EffortValue } from '../effort.js'
import { isInBundledMode } from '../bundledMode.js'
import type { PermissionMode } from '../permissions/PermissionMode.js'
import type { ToolPermissionContext } from '../../Tool.js'
import { getTeammateModeFromSnapshot } from './backends/teammateModeSnapshot.js'
import { TEAMMATE_COMMAND_ENV_VAR } from './constants.js'

/**
 * Gets the command to use for spawning teammate processes.
 * Uses TEAMMATE_COMMAND_ENV_VAR if set, otherwise falls back to the
 * current process executable path.
 */
export function getTeammateCommand(): string {
  if (process.env[TEAMMATE_COMMAND_ENV_VAR]) {
    return process.env[TEAMMATE_COMMAND_ENV_VAR]
  }
  return isInBundledMode() ? process.execPath : process.argv[1]!
}

/**
 * Builds CLI flags to propagate from the current session to spawned teammates.
 * This ensures teammates inherit important settings like permission mode,
 * model selection, and plugin configuration from their parent.
 *
 * @param options.planModeRequired - If true, don't inherit bypass permissions (plan mode takes precedence)
 * @param options.permissionMode - Permission mode to propagate
 */
export function buildInheritedCliFlags(options?: {
  planModeRequired?: boolean
  permissionMode?: PermissionMode
  allowedTools?: string[]
  model?: string
  effort?: EffortValue
  toolPermissionContext?: Pick<
    ToolPermissionContext,
    'alwaysAllowRules' | 'alwaysDenyRules'
  >
}): string {
  const flags: string[] = []
  const { planModeRequired, permissionMode, allowedTools } = options || {}

  // An explicit effective mode always wins. The session bypass flag is only a
  // fallback for legacy callers that do not provide a mode.
  if (planModeRequired) {
    flags.push('--permission-mode plan')
  } else if (permissionMode === 'bypassPermissions') {
    flags.push('--dangerously-skip-permissions')
  } else if (permissionMode && permissionMode !== 'bubble') {
    flags.push(`--permission-mode ${permissionMode}`)
  } else if (permissionMode === undefined && getSessionBypassPermissionsMode()) {
    flags.push('--dangerously-skip-permissions')
  }

  // Pane teammates are separate processes: replay the leader's CLI rules.
  const allowRules = [
    ...new Set([
      ...(allowedTools ?? []),
      ...(options?.toolPermissionContext?.alwaysAllowRules.cliArg ?? []),
    ]),
  ]
  if (allowRules.length) {
    flags.push(`--allowedTools ${quote([allowRules.join(',')])}`)
  }
  const denyRules =
    options?.toolPermissionContext?.alwaysDenyRules.cliArg ?? []
  if (denyRules.length) {
    flags.push(`--disallowedTools ${quote([denyRules.join(',')])}`)
  }

  // Spawn callers supply the resolved snapshot, replacing the parent override.
  const modelOverride = options?.model ?? getMainLoopModelOverride()
  if (modelOverride) {
    flags.push(`--model ${quote([modelOverride])}`)
  }
  if (options?.effort !== undefined) {
    flags.push(`--effort ${quote([String(options.effort)])}`)
  }

  // Propagate --settings if set via CLI
  const settingsPath = getFlagSettingsPath()
  if (settingsPath) {
    flags.push(`--settings ${quote([settingsPath])}`)
  }

  // Propagate --plugin-dir for each inline plugin
  const inlinePlugins = getInlinePlugins()
  for (const pluginDir of inlinePlugins) {
    flags.push(`--plugin-dir ${quote([pluginDir])}`)
  }
  for (const pluginUrl of getInlinePluginUrls()) {
    flags.push(`--plugin-url ${quote([pluginUrl])}`)
  }
  for (const pluginDir of getInlinePluginsNoMcp()) {
    flags.push(`--plugin-dir-no-mcp ${quote([pluginDir])}`)
  }

  // Pane teammates are separate processes: give them the leader's MCP servers.
  for (const config of getInlineMcpConfigs()) {
    flags.push(`--mcp-config ${quote([config])}`)
  }
  if (getStrictMcpConfig()) {
    flags.push('--strict-mcp-config')
  }

  // Propagate --teammate-mode so tmux teammates use the same mode as leader
  const sessionMode = getTeammateModeFromSnapshot()
  flags.push(`--teammate-mode ${sessionMode}`)

  // Propagate --chrome / --no-chrome if explicitly set on the CLI
  const chromeFlagOverride = getChromeFlagOverride()
  if (chromeFlagOverride === true) {
    flags.push('--chrome')
  } else if (chromeFlagOverride === false) {
    flags.push('--no-chrome')
  }

  return flags.join(' ')
}

/**
 * Environment variables that must be explicitly forwarded to tmux-spawned
 * teammates. Tmux may start a new login shell that doesn't inherit the
 * parent's env, so we forward any that are set in the current process.
 */
const TEAMMATE_ENV_VARS = [
  // API provider selection — without these, teammates default to firstParty
  // and send requests to the wrong endpoint (GitHub issue #23561)
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_OPENAI',
  'CLAUDE_CODE_USE_GEMINI',
  'CLAUDE_CODE_EFFORT_LEVEL',
  // Custom API endpoints (credentials are never forwarded in shell commands)
  'ANTHROPIC_BASE_URL',
  'OPENAI_BASE_URL',
  'GEMINI_BASE_URL',
  // Preserve role aliases for any children spawned by the teammate.
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  // Config directory override
  'CLAUDE_CONFIG_DIR',
  // CCR marker — teammates need this for CCR-aware code paths. Auth finds
  // its own way via /home/claude/.claude/remote/.oauth_token regardless;
  // the FD env var wouldn't help (pipe FDs don't cross tmux).
  'CLAUDE_CODE_REMOTE',
  // Auto-memory gate (memdir/paths.ts) checks REMOTE && !MEMORY_DIR to
  // disable memory on ephemeral CCR filesystems. Forwarding REMOTE alone
  // would flip teammates to memory-off when the parent has it on.
  'CLAUDE_CODE_REMOTE_MEMORY_DIR',
  // Upstream proxy — the parent's MITM relay is reachable from teammates
  // (same container network). Forward the proxy vars so teammates route
  // customer-configured upstream traffic through the relay for credential
  // injection. Without these, teammates bypass the proxy entirely.
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'NO_PROXY',
  'no_proxy',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
] as const

/**
 * Builds the `env KEY=VALUE ...` string for teammate spawn commands.
 * Always includes CLAUDECODE=1 and CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1,
 * plus any provider/config env vars that are set in the current process.
 */
export function buildInheritedEnvVars(): string {
  const envVars = ['CLAUDECODE=1', 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1']

  for (const key of TEAMMATE_ENV_VARS) {
    const value = process.env[key]
    if (value !== undefined && value !== '') {
      envVars.push(`${key}=${quote([value])}`)
    }
  }

  return envVars.join(' ')
}
