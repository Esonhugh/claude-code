/**
 * Sensitive header and environment variable masking for `claude mcp get`.
 *
 * Scoped strictly to `claude mcp get` terminal output — custom MCP headers in
 * `--debug` logs intentionally remain unredacted (see official-divergences.md #1348).
 */

const REDACTED = '[REDACTED]'

const SENSITIVE_MCP_HEADER_RE =
  /authorization|cookie|token|secret|password|passwd|credential|api[-_]?key|private[-_]?key|access[-_]?key|client[-_]?secret|session|bearer|x-auth|auth[-_]?header|connection[-_]?string|[-_]key$/i

const SENSITIVE_MCP_ENV_KEY_RE =
  /(?:^|[_-])(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CLIENT_SECRET|AUTH|BEARER|COOKIE|SESSION|JWT|PAT|CONNECTION_STRING)(?:$|[_-])|_KEY$/i

const AUTH_SCHEME_VALUE_RE = /^(?:Bearer|Basic|Token|Bot|Digest|ApiKey)\s+\S+/i

const CREDENTIAL_VALUE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[opsur]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /(?:^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/,
]

function matchesCredentialValue(value: string): boolean {
  if (AUTH_SCHEME_VALUE_RE.test(value)) {
    return true
  }
  return CREDENTIAL_VALUE_PATTERNS.some(pattern => pattern.test(value))
}

/**
 * True when `value` consists solely of unexpanded `${VAR}` references (with an
 * optional auth-scheme prefix like `Bearer ${TOKEN}`) and carries no non-empty
 * `:-default` fallback or literal credential material.
 */
export function isUnexpandedEnvReference(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  const matches = [...trimmed.matchAll(/\$\{([^}]+)\}/g)]
  if (matches.length === 0) return false

  for (const match of matches) {
    const varContent = match[1] ?? ''
    const defaultSepIndex = varContent.indexOf(':-')
    if (defaultSepIndex !== -1) {
      const defaultValue = varContent.slice(defaultSepIndex + 2)
      if (defaultValue.length > 0) {
        return false
      }
    }
  }

  const withoutRefs = trimmed.replace(/\$\{[^}]+\}/g, '').trim()
  const afterScheme = withoutRefs
    .replace(/^(?:Bearer|Basic|Token|Bot|Digest|ApiKey)$/i, '')
    .trim()
  return afterScheme === ''
}

export function redactMcpHeaderValue(
  key: string,
  value: string,
  maskAllForPlugin = false,
): string {
  if (value === '' || isUnexpandedEnvReference(value)) {
    return value
  }
  if (
    maskAllForPlugin ||
    SENSITIVE_MCP_HEADER_RE.test(key.trim()) ||
    matchesCredentialValue(value)
  ) {
    return REDACTED
  }
  return value
}

export function redactMcpEnvValue(
  key: string,
  value: string,
  maskAllForPlugin = false,
): string {
  if (value === '' || isUnexpandedEnvReference(value)) {
    return value
  }
  if (
    maskAllForPlugin ||
    SENSITIVE_MCP_ENV_KEY_RE.test(key.trim()) ||
    matchesCredentialValue(value)
  ) {
    return REDACTED
  }
  return value
}
