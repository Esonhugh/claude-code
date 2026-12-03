/**
 * Redaction of marketplace source URLs before they are shown to the user or
 * logged. A source URL may carry credentials in its userinfo
 * (`https://user:token@host/...`) or in its query (`?token=...`); the real URL
 * is still what gets fetched and stored on disk.
 *
 * Matches official 2.1.332, which uses three forms:
 * - `stripUrlSecrets`: what a request goes to (download progress, errors).
 * - `redactSourceUrl`: a clone URL, left alone unless it carries a secret.
 * - `formatSourceUrlForDisplay`: a configured source (`marketplace list`,
 *   add/repoint lines), keeping query values that only select content.
 */

export const REDACTED_URL = '[redacted URL]'

// Query keys whose values select content rather than authenticate.
const SHOWN_QUERY_KEYS = new Set([
  'ref',
  'branch',
  'tag',
  'path',
  'file',
  'file_path',
  'version',
  'format',
])

const SSH_SCHEME = /^(?:ssh|git\+ssh|ssh\+git):$/i

function parseHostUrl(url: string): URL | undefined {
  try {
    const parsed = new URL(url)
    return parsed.host ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Drops userinfo, query and fragment. When an "@" outside the authority makes
 * it unclear where the userinfo ends, the whole URL is replaced.
 */
export function stripUrlSecrets(url: string): string {
  const parsed = parseHostUrl(url)
  if (parsed) {
    if (
      (parsed.username || parsed.password) &&
      `${parsed.pathname}${parsed.search}${parsed.hash}`.includes('@')
    ) {
      return REDACTED_URL
    }
    parsed.username = ''
    parsed.password = ''
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/$/, '')
  }
  // scp-style `user@host:path` or other text without a parseable host.
  const end = url.search(/[?#]/)
  const base = end === -1 ? url : url.slice(0, end)
  const at = base.lastIndexOf('@')
  if (at !== -1 && end !== -1 && url.includes('@', end)) return REDACTED_URL
  return at === -1 ? base : base.slice(at + 1)
}

/**
 * Returns the URL unchanged unless it carries something secret: a password,
 * a username on a non-SSH scheme (`ssh://git@host` is a login name, not a
 * token), a query or a fragment.
 */
export function redactSourceUrl(url: string): string {
  const parsed = parseHostUrl(url)
  if (!parsed) {
    const end = url.search(/[?#]/)
    const at = (end === -1 ? url : url.slice(0, end)).lastIndexOf('@')
    const userinfo = at === -1 ? '' : url.slice(0, at)
    return end !== -1 || userinfo.includes(':') ? stripUrlSecrets(url) : url
  }
  const secretUser = parsed.username !== '' && !SSH_SCHEME.test(parsed.protocol)
  return secretUser || parsed.password || parsed.search || parsed.hash
    ? stripUrlSecrets(url)
    : url
}

/**
 * Display form of a configured url/git source: credentials removed, a trailing
 * slash kept, and each query parameter kept only when its key selects content
 * and its value is plain; other parameters become `***`.
 */
export function formatSourceUrlForDisplay(url: string): string {
  const redacted = redactSourceUrl(url)
  const parsed = parseHostUrl(url)
  if (!parsed) {
    if (redacted === url) return url
    const at = url.indexOf('@')
    return at === -1 ||
      (url.indexOf('@', at + 1) === -1 && !url.slice(0, at).includes(':'))
      ? redacted
      : REDACTED_URL
  }
  if (redacted === REDACTED_URL || redacted.includes('?')) return redacted
  const base =
    /\/$/.test(url.split(/[?#]/)[0] ?? '') && !redacted.endsWith('/')
      ? `${redacted}/`
      : redacted
  if (parsed.search === '') return base
  const query = parsed.search
    .slice(1)
    .split('&')
    .map(param => {
      const eq = param.indexOf('=')
      if (eq === -1) return param === '' ? param : '***'
      let key: string
      try {
        key = decodeURIComponent(param.slice(0, eq).replace(/\+/g, ' '))
      } catch {
        key = ''
      }
      return SHOWN_QUERY_KEYS.has(key.toLowerCase()) &&
        /^(?:[\w.~/-]|%2f)*$/i.test(param.slice(eq + 1))
        ? param
        : '***'
    })
    .join('&')
  return `${base}?${query}`
}
