import { isRemoteManagedSettingsEligible } from '../services/remoteManagedSettings/syncCache.js'
import { clearCACertsCache } from './caCerts.js'
import { getGlobalConfig } from './config.js'
import { logForDebugging } from './debug.js'
import { isEnvTruthy } from './envUtils.js'
import {
  isHostManagedSessionEnvVar,
  isProjectScopeAllowedEnvValue,
  isProjectScopeBlockedEnvVar,
  isProviderManagedEnvVar,
  SAFE_ENV_VARS,
} from './managedEnvConstants.js'
import { clearMTLSCache } from './mtls.js'
import { clearProxyCache, configureGlobalAgents } from './proxy.js'
import {
  getEnabledSettingSources,
  isSettingSourceEnabled,
  type SettingSource,
} from './settings/constants.js'
import { getSettingsForSource } from './settings/settings.js'

/**
 * `claude ssh` remote: ANTHROPIC_UNIX_SOCKET routes auth through a -R forwarded
 * socket to a local proxy, and the launcher sets a handful of placeholder auth
 * env vars that the remote's ~/.claude settings.env MUST NOT clobber (see
 * isAnthropicAuthEnabled). Strip them from any settings-sourced env object.
 */
function withoutSSHTunnelVars(
  env: Record<string, string> | undefined,
): Record<string, string> {
  if (
    !env ||
    (!process.env.ANTHROPIC_UNIX_SOCKET &&
      !process.env.CLAUDE_CODE_OPENAI_UNIX_SOCKET &&
      !process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET &&
      process.env.CLAUDE_CODE_SSH_STDIO_PROXY !== '1')
  ) {
    return env || {}
  }
  const {
    ANTHROPIC_UNIX_SOCKET: _1,
    ANTHROPIC_BASE_URL: _2,
    ANTHROPIC_API_KEY: _3,
    ANTHROPIC_AUTH_TOKEN: _4,
    CLAUDE_CODE_OAUTH_TOKEN: _5,
    CLAUDE_CODE_OPENAI_UNIX_SOCKET: _6,
    CLAUDE_CODE_OPENAI_AUTH_MODE: _7,
    CLAUDE_CODE_GEMINI_UNIX_SOCKET: _8,
    OPENAI_BASE_URL: _9,
    OPENAI_API_KEY: _10,
    OPENAI_AUTH_TOKEN: _11,
    GEMINI_BASE_URL: _12,
    GEMINI_API_KEY: _13,
    CLAUDE_CODE_SSH_STDIO_PROXY: _14,
    CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP: _15,
    ...rest
  } = env
  return rest
}

/**
 * When the host owns inference routing (sets
 * CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST in spawn env), strip
 * provider-selection / model-default vars from settings-sourced env so a
 * user's ~/.claude/settings.json can't redirect requests away from the
 * host-configured provider.
 */
function withoutHostManagedProviderVars(
  env: Record<string, string> | undefined,
): Record<string, string> {
  if (!env) return {}
  const hostManagesProvider = isEnvTruthy(
    process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST,
  )
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (
      !isHostManagedSessionEnvVar(key) &&
      (!hostManagesProvider || !isProviderManagedEnvVar(key))
    ) {
      out[key] = value
    }
  }
  return out
}

/**
 * Snapshot of env keys present before any settings.env is applied — for CCD,
 * these are the keys the desktop host set to orchestrate the subprocess.
 * Settings must not override them (OTEL_LOGS_EXPORTER=console would corrupt
 * the stdio JSON-RPC transport). Keys added LATER by user/project settings
 * are not in this set, so mid-session settings.json changes still apply.
 * Lazy-captured on first applySafeConfigEnvironmentVariables() call.
 */
let ccdSpawnEnvKeys: Set<string> | null | undefined

function withoutCcdSpawnEnvKeys(
  env: Record<string, string> | undefined,
): Record<string, string> {
  if (!env || !ccdSpawnEnvKeys) return env || {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (!ccdSpawnEnvKeys.has(key)) out[key] = value
  }
  return out
}

/**
 * Compose the strip filters applied to every settings-sourced env object.
 */
function filterSettingsEnv(
  env: Record<string, string> | undefined,
): Record<string, string> {
  return withoutCcdSpawnEnvKeys(
    withoutHostManagedProviderVars(withoutSSHTunnelVars(env)),
  )
}

/**
 * process.env before any settings env is applied: the environment Claude Code
 * was launched with. Lazy-captured on the first apply call.
 */
let launchEnv: Record<string, string | undefined> | undefined
const projectScopeDropWarned = new Set<string>()

/**
 * Drop keys a repository's settings may not set (official 2.1.251 / 2.1.282 /
 * 2.1.290), keeping values that only turn telemetry off.
 */
function withoutProjectScopeBlockedVars(
  source: SettingSource,
  env: Record<string, string> | undefined,
): Record<string, string> {
  if (!env || (source !== 'projectSettings' && source !== 'localSettings')) {
    return env || {}
  }
  let above: Set<string> | undefined
  const isSetAboveProjectSettings = (key: string): boolean => {
    above ??= new Set(
      Object.keys({
        ...launchEnv,
        ...getSettingsForSource('flagSettings')?.env,
        ...getSettingsForSource('policySettings')?.env,
      }).map(name => name.toUpperCase()),
    )
    return above.has(key.toUpperCase())
  }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (
      !isProjectScopeBlockedEnvVar(key) ||
      isProjectScopeAllowedEnvValue(key, value, isSetAboveProjectSettings)
    ) {
      out[key] = value
      continue
    }
    const warnKey = `${source}:${key}`
    if (!projectScopeDropWarned.has(warnKey)) {
      projectScopeDropWarned.add(warnKey)
      const file =
        source === 'localSettings'
          ? '.claude/settings.local.json'
          : '.claude/settings.json'
      logForDebugging(
        `${key} in ${file} is ignored — project-scoped settings can't set this key. Set it in ~/.claude/settings.json or managed settings instead.`,
        { level: 'warn' },
      )
    }
  }
  return out
}

/**
 * Settings env merged in priority order, like getInitialSettings().env, but
 * with project-scoped sources filtered.
 */
function getMergedSettingsEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const source of getEnabledSettingSources()) {
    Object.assign(
      env,
      withoutProjectScopeBlockedVars(source, getSettingsForSource(source)?.env),
    )
  }
  return env
}

/**
 * Trusted setting sources whose env vars can be applied before the trust dialog.
 *
 * - userSettings (~/.claude/settings.json): controlled by the user, not project-specific
 * - flagSettings (--settings CLI flag or SDK inline settings): explicitly passed by the user
 * - policySettings (managed settings from enterprise API or local managed-settings.json):
 *   controlled by IT/admin (highest priority, cannot be overridden)
 *
 * Project-scoped sources (projectSettings, localSettings) are excluded because they live
 * inside the project directory and could be committed by a malicious actor to redirect
 * traffic (e.g., ANTHROPIC_BASE_URL) to an attacker-controlled server.
 */
const TRUSTED_SETTING_SOURCES = [
  'userSettings',
  'flagSettings',
  'policySettings',
] as const

/**
 * Apply environment variables from trusted sources to process.env.
 * Called before the trust dialog so that user/enterprise env vars like
 * ANTHROPIC_BASE_URL take effect during first-run/onboarding.
 *
 * For trusted sources (user settings, managed settings, CLI flags), ALL env vars
 * are applied — including ones like ANTHROPIC_BASE_URL that would be dangerous
 * from project-scoped settings.
 *
 * For project-scoped sources (projectSettings, localSettings), only safe env vars
 * from the SAFE_ENV_VARS allowlist are applied. These are applied after trust is
 * fully established via applyConfigEnvironmentVariables().
 */
const appliedSettingsEnv = new Map<string, string>()

function setSettingsEnvVar(key: string, value: string): void {
  process.env[key] = value
  appliedSettingsEnv.set(key, value)
}

function applySettingsEnvRecord(env: Record<string, string>): void {
  for (const [key, value] of Object.entries(env)) {
    setSettingsEnvVar(key, value)
  }
}

export function applySafeConfigEnvironmentVariables(): void {
  launchEnv ??= { ...process.env }
  // Capture CCD spawn-env keys before any settings.env is applied (once).
  if (ccdSpawnEnvKeys === undefined) {
    ccdSpawnEnvKeys =
      process.env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop'
        ? new Set(Object.keys(process.env))
        : null
  }

  // Global config (~/.claude.json) is user-controlled. In CCD mode,
  // filterSettingsEnv strips keys that were in the spawn env snapshot so
  // the desktop host's operational vars (OTEL, etc.) are not overridden.
  applySettingsEnvRecord(filterSettingsEnv(getGlobalConfig().env))

  // Apply ALL env vars from trusted setting sources, policySettings last.
  // Gate on isSettingSourceEnabled so SDK settingSources: [] (isolation mode)
  // doesn't get clobbered by ~/.claude/settings.json env (gh#217). policy/flag
  // sources are always enabled, so this only ever filters userSettings.
  for (const source of TRUSTED_SETTING_SOURCES) {
    if (source === 'policySettings') continue
    if (!isSettingSourceEnabled(source)) continue
    applySettingsEnvRecord(
      filterSettingsEnv(getSettingsForSource(source)?.env),
    )
  }

  // Compute remote-managed-settings eligibility now, with userSettings and
  // flagSettings env applied. Eligibility reads CLAUDE_CODE_USE_BEDROCK,
  // ANTHROPIC_BASE_URL — both settable via settings.env.
  // getSettingsForSource('policySettings') below consults the remote cache,
  // which guards on this. The two-phase structure makes the ordering
  // dependency visible: non-policy env → eligibility → policy env.
  isRemoteManagedSettingsEligible()

  applySettingsEnvRecord(
    filterSettingsEnv(getSettingsForSource('policySettings')?.env),
  )

  // Apply only safe env vars from the fully-merged settings (which includes
  // project-scoped sources). For safe vars that also exist in trusted sources,
  // the merged value (which may come from a higher-priority project source)
  // will overwrite the trusted value — this is acceptable since these vars are
  // in the safe allowlist. Only policySettings values are guaranteed to survive
  // unchanged (it has the highest merge priority in both loops) — except
  // provider-routing vars, which filterSettingsEnv strips from every source
  // when CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST is set.
  const settingsEnv = filterSettingsEnv(getMergedSettingsEnv())
  for (const [key, value] of Object.entries(settingsEnv)) {
    if (SAFE_ENV_VARS.has(key.toUpperCase())) {
      setSettingsEnvVar(key, value)
    }
  }
}

/**
 * Apply environment variables from settings to process.env.
 * This applies ALL environment variables (except provider-routing vars when
 * CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST is set — see filterSettingsEnv) and
 * should only be called after trust is established. This applies potentially
 * dangerous environment variables such as LD_PRELOAD, PATH, etc.
 *
 * Keys previously applied from settings that are no longer present are restored
 * to their launch value (or deleted) only if process.env still holds the value
 * settings applied, so provider switches cleanly roll back removed flags.
 */
export function applyConfigEnvironmentVariables(): void {
  launchEnv ??= { ...process.env }
  const nextEnv: Record<string, string> = {
    ...filterSettingsEnv(getGlobalConfig().env),
    ...filterSettingsEnv(getMergedSettingsEnv()),
  }

  for (const [key, appliedVal] of [...appliedSettingsEnv.entries()]) {
    if (!(key in nextEnv)) {
      if (process.env[key] === appliedVal) {
        const original = launchEnv[key]
        if (original !== undefined) {
          process.env[key] = original
        } else {
          delete process.env[key]
        }
      }
      appliedSettingsEnv.delete(key)
    }
  }

  applySettingsEnvRecord(nextEnv)

  // Clear caches so agents are rebuilt with the new env vars
  clearCACertsCache()
  clearMTLSCache()
  clearProxyCache()

  // Reconfigure proxy/mTLS agents to pick up any proxy env vars from settings
  configureGlobalAgents()
}

/**
 * Applies host-pushed auth/provider routing env updates during in-process hot
 * reload (`reload_auth`), updating both `process.env` and `launchEnv` so
 * subsequent `applyConfigEnvironmentVariables()` runs do not restore stale
 * credentials or provider flags.
 */
export function syncHostAuthEnv(patch: Record<string, string | null>): void {
  launchEnv ??= { ...process.env }
  for (const [key, value] of Object.entries(patch)) {
    ccdSpawnEnvKeys?.delete(key)
    if (value === null || value === '') {
      delete process.env[key]
      delete launchEnv[key]
      appliedSettingsEnv.delete(key)
    } else {
      process.env[key] = value
      launchEnv[key] = value
      appliedSettingsEnv.set(key, value)
    }
  }
  clearCACertsCache()
  clearMTLSCache()
  clearProxyCache()
  configureGlobalAgents()
}
