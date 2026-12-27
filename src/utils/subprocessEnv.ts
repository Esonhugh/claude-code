import { isEnvTruthy } from './envUtils.js'

/**
 * Env vars to strip from subprocess environments when running inside GitHub
 * Actions. This prevents prompt-injection attacks from exfiltrating secrets
 * via shell expansion (e.g., ${ANTHROPIC_API_KEY}) in Bash tool commands.
 *
 * The parent claude process keeps these vars (needed for API calls, lazy
 * credential reads). Only child processes (bash, shell snapshot, MCP stdio, LSP, hooks) are scrubbed.
 *
 * GITHUB_TOKEN / GH_TOKEN are intentionally NOT scrubbed — wrapper scripts
 * (gh.sh) need them to call the GitHub API. That token is job-scoped and
 * expires when the workflow ends.
 */
const GHA_SUBPROCESS_SCRUB = [
  // Anthropic auth — claude re-reads these per-request, subprocesses don't need them
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_CUSTOM_HEADERS',

  // OTLP exporter headers — documented to carry Authorization=Bearer tokens
  // for monitoring backends; read in-process by OTEL SDK, subprocesses never need them
  'OTEL_EXPORTER_OTLP_HEADERS',
  'OTEL_EXPORTER_OTLP_LOGS_HEADERS',
  'OTEL_EXPORTER_OTLP_METRICS_HEADERS',
  'OTEL_EXPORTER_OTLP_TRACES_HEADERS',

  // Cloud provider creds — same pattern (lazy SDK reads)
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AZURE_CLIENT_SECRET',
  'AZURE_CLIENT_CERTIFICATE_PATH',

  // GitHub Actions OIDC — consumed by the action's JS before claude spawns;
  // leaking these allows minting an App installation token → repo takeover
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_URL',

  // GitHub Actions artifact/cache API — cache poisoning → supply-chain pivot
  'ACTIONS_RUNTIME_TOKEN',
  'ACTIONS_RUNTIME_URL',

  // claude-code-action-specific duplicates — action JS consumes these during
  // prepare, before spawning claude. ALL_INPUTS contains anthropic_api_key as JSON.
  'ALL_INPUTS',
  'OVERRIDE_GITHUB_TOKEN',
  'DEFAULT_WORKFLOW_TOKEN',
  'SSH_SIGNING_KEY',
  'CLAUDE_CODE_SSH_REMOTE_TOKEN',
  'CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP',
  'CLAUDE_CODE_SSH_STDIO_PROXY',
  'ANTHROPIC_UNIX_SOCKET',
  'CLAUDE_CODE_OPENAI_UNIX_SOCKET',
  'CLAUDE_CODE_GEMINI_UNIX_SOCKET',
] as const

// SSH remote runtime internals that child tools, hooks, MCP servers, and LSP servers must never inherit.
const ALWAYS_STRIP_SSH_SUBPROCESS_ENV = [
  'CLAUDE_CODE_SSH_REMOTE_TOKEN',
  'CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP',
  'CLAUDE_CODE_SSH_STDIO_PROXY',
  'CLAUDE_CODE_SSH_REMOTE',
  'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST',
  'ANTHROPIC_UNIX_SOCKET',
  'CLAUDE_CODE_OPENAI_UNIX_SOCKET',
  'CLAUDE_CODE_GEMINI_UNIX_SOCKET',
] as const

// Name patterns for credential-looking env vars, after official's scrub for
// repo-supplied commands: a "_"-delimited segment such as TOKEN or API_KEY's
// KEY, a TOKEN/SECRET/PASSWORD suffix glued to a word (GHTOKEN), and
// PWD/PASS/JWT only as a suffix segment so plain PWD survives.
const CREDENTIAL_SEGMENT =
  '(?:TOKEN|SECRETS?|PASSWORDS?|PASSWD|PASSPHRASE|KEYS?|AUTH|COOKIE|PAT|DSN|WEBHOOK|CREDENTIALS?|CREDS|APIKEY|ACCESSKEY|SECRETKEY|ACCOUNTKEY|PRIVATEKEY|AUTHKEY|SSHKEY|SIGNINGKEY|MASTERKEY|DEPLOYKEY|ENCRYPTIONKEY|PGPASSWORD|SSHPASS)'
const CREDENTIAL_ENV_PATTERNS = [
  new RegExp(`^(?:.*_)?${CREDENTIAL_SEGMENT}(?:[_0-9].*)?$`, 'i'),
  /^.*(?:TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE)(?:[_0-9].*)?$/i,
  /^.+_(?:PWD|PASS|JWT)(?:[_0-9].*)?$/i,
  /^(?:CONN|CONNECT|CONNECTION)$/i,
]

/**
 * Returns a copy of env without credential-looking variables, for commands a
 * repository or plugin supplies (e.g. a project .mcp.json headersHelper).
 */
export function withoutCredentialEnv(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const scrubbed = new Set<string>(GHA_SUBPROCESS_SCRUB)
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) =>
        !scrubbed.has(name) &&
        !scrubbed.has(name.replace(/^INPUT_/, '')) &&
        !CREDENTIAL_ENV_PATTERNS.some(pattern => pattern.test(name)),
    ),
  )
}

/**
 * Returns a copy of process.env with sensitive secrets stripped, for use when
 * spawning subprocesses (Bash tool, shell snapshot, MCP stdio servers, LSP
 * servers, shell hooks).
 *
 * Gated on CLAUDE_CODE_SUBPROCESS_ENV_SCRUB. claude-code-action sets this
 * automatically when `allowed_non_write_users` is configured — the flag that
 * exposes a workflow to untrusted content (prompt injection surface).
 */
// Registered by init.ts after the upstreamproxy module is dynamically imported
// in CCR sessions. Stays undefined in non-CCR startups so we never pull in the
// upstreamproxy module graph (upstreamproxy.ts + relay.ts) via a static import.
let _getUpstreamProxyEnv: (() => Record<string, string>) | undefined

/**
 * Called from init.ts to wire up the proxy env function after the upstreamproxy
 * module has been lazily loaded. Must be called before any subprocess is spawned.
 */
export function registerUpstreamProxyEnvFn(
  fn: () => Record<string, string>,
): void {
  _getUpstreamProxyEnv = fn
}

export function subprocessEnv(): NodeJS.ProcessEnv {
  // CCR upstreamproxy: inject HTTPS_PROXY + CA bundle vars so curl/gh/python
  // in agent subprocesses route through the local relay. Returns {} when the
  // proxy is disabled or not registered (non-CCR), so this is a no-op outside
  // CCR containers.
  const proxyEnv = _getUpstreamProxyEnv?.() ?? {}
  const scrubGha = isEnvTruthy(process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB)
  const hasSshInternalVars = ALWAYS_STRIP_SSH_SUBPROCESS_ENV.some(
    key => process.env[key] !== undefined,
  )

  if (!scrubGha && !hasSshInternalVars) {
    return Object.keys(proxyEnv).length > 0
      ? { ...process.env, ...proxyEnv }
      : process.env
  }
  const env = { ...process.env, ...proxyEnv }
  for (const k of ALWAYS_STRIP_SSH_SUBPROCESS_ENV) {
    delete env[k]
  }
  if (scrubGha) {
    for (const k of GHA_SUBPROCESS_SCRUB) {
      delete env[k]
      // GitHub Actions auto-creates INPUT_<NAME> for `with:` inputs, duplicating
      // secrets like INPUT_ANTHROPIC_API_KEY. No-op for vars that aren't action inputs.
      delete env[`INPUT_${k}`]
    }
  }
  return env
}
