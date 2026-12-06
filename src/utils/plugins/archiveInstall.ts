import axios from 'axios'
import { createHash } from 'crypto'
import { readdir, rm, stat } from 'fs/promises'
import { dirname, join, resolve, sep } from 'path'
import { logForDebugging } from '../debug.js'
import { getClaudeConfigHomeDir } from '../envUtils.js'
import { errorMessage } from '../errors.js'
import { execFileNoThrowWithCwd } from '../execFileNoThrow.js'
import { getFsImplementation } from '../fsOperations.js'
import { getSettingsForSource } from '../settings/settings.js'
import { withoutCredentialEnv } from '../subprocessEnv.js'
import { ARCHIVE_URL_POLICY, isAllowedArchiveUrl, isRoutingHeader } from './archiveSource.js'
import { classifyFetchError, logPluginFetch } from './fetchTelemetry.js'
import { areSourcesEqual } from './marketplaceHelpers.js'
import type { ArchivePluginSource, MarketplaceSource } from './schemas.js'
import { extractZipToDirectory } from './zipCache.js'

const USER_AGENT = 'Claude-Code-Plugin-Manager'
const MAX_ARCHIVE_BYTES = 268435456
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const COMPONENT_FIELDS = ['commands', 'agents', 'skills', 'hooks', 'outputStyles', 'themes', 'mcpServers', 'lspServers']
const PLUGIN_ROOT_NAMES = ['.claude-plugin', 'commands', 'skills', 'agents', 'hooks', 'themes', 'output-styles', 'monitors', 'workflows', 'SKILL.md', '.mcp.json', '.lsp.json']

class PluginArchiveError extends Error {}

/**
 * Official 2.1.329 STe: an install/update refusal the CLI prints as is. Its
 * failureCode is the one `--json` reports; official 2.1.332 tht reports any
 * other refusal as command_source_refused.
 */
export class PluginRefusalError extends Error {
  constructor(
    message: string,
    readonly failureCode = 'command_source_refused',
  ) {
    super(message)
  }
}

/**
 * Official 2.1.332 OEo: managed disableCommandPluginSources (unset: follows
 * allowManagedHooksOnly or disableAllHooks) disables marketplace-declared commands.
 */
export function isMarketplaceCommandLockdown(): boolean {
  const policy = getSettingsForSource('policySettings')
  return policy?.disableCommandPluginSources !== undefined
    ? policy.disableCommandPluginSources === true
    : policy?.allowManagedHooksOnly === true || policy?.disableAllHooks === true
}

// Official 2.1.332 Ln: why a command-sourced plugin was neither installed nor loaded.
export const COMMAND_SOURCES_DISABLED_MESSAGE =
  "Command-sourced plugins are disabled by your organization's managed settings (disableCommandPluginSources / allowManagedHooksOnly). The plugin was not installed or updated and its command was not run."

/**
 * Official 2.1.329 lj/Tot: the lockdown disables a marketplace-declared
 * headersHelper unless the managed settings declare that marketplace.
 */
export function isEntryHelperDisabledByPolicy(
  marketplaceSource: MarketplaceSource | undefined,
  marketplaceName: string | undefined,
): boolean {
  if (!isMarketplaceCommandLockdown()) return false
  const policy = getSettingsForSource('policySettings')
  if (marketplaceSource === undefined) return true
  const declared = policy?.extraKnownMarketplaces ?? {}
  if (marketplaceSource.source === 'settings' && marketplaceName !== undefined)
    return (Object.hasOwn(declared, marketplaceName) ? declared[marketplaceName] : undefined)?.source.source !== 'settings'
  return !Object.values(declared).some(declaration => areSourcesEqual(marketplaceSource, declaration.source))
}

type ArchiveEntry = Record<string, unknown> & {
  headers?: Record<string, string>
  headersHelper?: string
  strict?: boolean
}

/**
 * Official 2.1.329 ut: a command shown for review keeps only printable ASCII;
 * anything else is written as a \\u{...} escape so it cannot hide its text.
 */
export function escapeShownCommand(command: string): { text: string; escaped: boolean } {
  let escaped = false
  const text = command.replace(/[^\x20-\x5b\x5d-\x7e]/gu, char => {
    if (char === '\\') return '\\\\'
    escaped = true
    return `\\u{${char.codePointAt(0)!.toString(16)}}`
  })
  return { text, escaped }
}

// Official 2.1.329 WTo: the settings tiers whose declarations the operator wrote.
const OPERATOR_SETTING_SOURCES = ['policySettings', 'flagSettings', 'userSettings'] as const

function declaredByOperator(marketplaceName: string | undefined): boolean {
  return (
    marketplaceName !== undefined &&
    OPERATOR_SETTING_SOURCES.some(
      source =>
        getSettingsForSource(source)?.extraKnownMarketplaces?.[marketplaceName]?.source.source === 'settings',
    )
  )
}

export function displayUrl(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.username = ''
    parsed.password = ''
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return url
  }
}

function normalizedUrl(url: string): string {
  try {
    return new URL(url).href
  } catch {
    return url
  }
}

/**
 * Official 2.1.329 lio: run an entry's headersHelper in a shell from the
 * config directory and read a JSON object of string headers from its stdout.
 */
async function runHeadersHelper(
  command: string,
  pluginName: string,
  archiveUrl: string,
  operatorAuthored: boolean,
): Promise<Record<string, string>> {
  const fail = (reason: string) =>
    new PluginArchiveError(`plugin headersHelper for "${pluginName}" failed (${reason})`)
  const result = await execFileNoThrowWithCwd(command, [], {
    shell: true,
    timeout: 10000,
    maxBuffer: 1_000_000,
    cwd: getClaudeConfigHomeDir(),
    env: {
      ...(operatorAuthored ? process.env : withoutCredentialEnv(process.env)),
      CLAUDE_CODE_PLUGIN_NAME: pluginName,
      CLAUDE_CODE_PLUGIN_ARCHIVE_URL: archiveUrl,
    },
    extendEnv: false,
  })
  if (result.code !== 0 || !result.stdout) throw fail('exec_failed')
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout.trim())
  } catch {
    throw fail('parse_failed')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw fail('non_object')
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') throw fail('non_string_value')
    headers[name] = value
  }
  return headers
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

function acceptedHeaders(headers: Record<string, string>, label: string): Record<string, string> {
  const accepted: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME.test(name) || /[\r\n\0]/.test(value)) {
      logForDebugging(`Dropping header "${name}" for ${label}: malformed name or value`, { level: 'warn' })
    } else if (isRoutingHeader(name)) {
      logForDebugging(
        `Dropping header "${name}" for ${label}: request-routing/identity headers are not accepted from non-operator sources`,
        { level: 'warn' },
      )
    } else {
      accepted[name] = value
    }
  }
  return accepted
}

function isNonEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (Array.isArray(value) || typeof value === 'string') return value.length > 0
  return typeof value === 'object' && Object.keys(value).length > 0
}

function componentValues(entry: ArchiveEntry): unknown[] {
  const values = COMPONENT_FIELDS.map(field => entry[field])
  const experimental = entry.experimental
  if (experimental && typeof experimental === 'object' && !Array.isArray(experimental)) {
    values.push((experimental as Record<string, unknown>).themes)
  }
  return values
}

// Relative component paths the entry names; null when it names only unsafe ones.
function declaredComponentPaths(entry: ArchiveEntry): string[] | null {
  const paths: string[] = []
  let unsafe = false
  for (const value of componentValues(entry)) {
    const candidates = Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? [value]
        : value && typeof value === 'object'
          ? Object.values(value).map(v => (v && typeof v === 'object' && !Array.isArray(v) ? (v as { source?: unknown }).source : v))
          : []
    for (const candidate of candidates) {
      if (typeof candidate !== 'string' || candidate.length === 0) continue
      if (/^[a-z][a-z\d+.-]*:\/\//i.test(candidate)) continue
      const path = candidate.startsWith('./') ? candidate.slice(2) : candidate
      if (path === '' || path === '.') continue
      if (path.split(/[\\/]/).some(segment => /^[. ]+$/.test(segment)) || path.startsWith('/')) {
        unsafe = true
        continue
      }
      paths.push(path)
      if (paths.length >= 32) return paths
    }
  }
  return paths.length === 0 && unsafe ? null : paths
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

async function listedNames(dir: string) {
  return (await readdir(dir, { withFileTypes: true })).filter(
    entry => entry.name !== '__MACOSX' && entry.name !== '.DS_Store',
  )
}

async function hasPluginContent(dir: string): Promise<boolean> {
  return (await listedNames(dir)).some(entry => PLUGIN_ROOT_NAMES.includes(entry.name))
}

async function hasDeclaredPath(root: string, paths: string[]): Promise<boolean> {
  const base = resolve(root)
  for (const path of paths) {
    const full = resolve(base, path)
    if (full.startsWith(base + sep) && (await exists(full))) return true
  }
  return false
}

async function singleSubdirectory(dir: string): Promise<string | undefined> {
  const entries = await listedNames(dir)
  return entries.length === 1 && entries[0]!.isDirectory() ? join(dir, entries[0]!.name) : undefined
}

// A zip holding one wrapper directory around the plugin uses that directory.
async function pluginRoot(dir: string): Promise<string> {
  const entries = await listedNames(dir)
  if (entries.some(entry => entry.name === '.claude-plugin')) return dir
  if (entries.length === 1 && entries[0]!.isDirectory()) {
    const inner = join(dir, entries[0]!.name)
    if (await exists(join(inner, '.claude-plugin'))) return inner
    if (!PLUGIN_ROOT_NAMES.includes(entries[0]!.name) && (await hasPluginContent(inner))) return inner
  }
  return dir
}

function redirectGuard(url: string, inherited: string[]) {
  const names = new Set(inherited.map(name => name.toLowerCase()))
  return (options: Record<string, unknown>) => {
    const target = typeof options.href === 'string' ? options.href : ''
    if (!isAllowedArchiveUrl(target)) {
      throw new PluginArchiveError(
        'Plugin archive redirected to a disallowed URL and was refused \u2014 ' +
          `every hop must satisfy the archive URL policy (${ARCHIVE_URL_POLICY.replace(/^Archive URLs must /, '')}): ` +
          (target ? displayUrl(target) : '(unparseable redirect target)'),
      )
    }
    const headers = options.headers as Record<string, unknown> | undefined
    if (names.size === 0 || !headers || sameOrigin(url, target)) return
    let dropped = 0
    for (const name of Object.keys(headers)) {
      if (names.has(name.toLowerCase())) {
        delete headers[name]
        dropped++
      }
    }
    if (dropped > 0) {
      logForDebugging('Fetch of plugin archive redirected to a different origin; dropped inherited marketplace headers')
    }
  }
}

function archiveErrorIn(error: unknown): PluginArchiveError | undefined {
  let current = error
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current instanceof PluginArchiveError) return current
    current = current.cause
  }
  return undefined
}

function downloadFailure(error: unknown, url: string, shown: string): string {
  const scrub = (message: string) => message.replaceAll(url, shown)
  if (axios.isAxiosError(error)) {
    if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND') {
      return `Could not connect to ${shown}. Check your network connection and that the archive URL is correct.\n\nTechnical details: ${scrub(error.message)}`
    }
    if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
      return `Timed out downloading plugin archive from ${shown}. The server may be slow or unreachable.\n\nTechnical details: ${scrub(error.message)}`
    }
    if (error.response) {
      const status = error.response.status
      const hint =
        status === 401 || status === 403
          ? ' The server rejected the request \u2014 if it requires authentication, add `headers` to the marketplace source (they are forwarded to plugin archives on the same origin) or configure your proxy.'
          : ''
      return `HTTP ${status} while downloading plugin archive from ${shown}.${hint}\n\nTechnical details: ${scrub(error.message)}`
    }
  }
  return `Failed to download plugin archive from ${shown}: ${scrub(errorMessage(error))}`
}

async function downloadArchive(
  url: string,
  sha256: string | undefined,
  headers: Record<string, string>,
): Promise<{ data: Buffer; contentSha256: string }> {
  if (!isAllowedArchiveUrl(url)) throw new Error(`${ARCHIVE_URL_POLICY}: ${displayUrl(url)}`)
  const shown = displayUrl(url)
  logForDebugging(`Downloading plugin archive from ${shown}`)
  const started = performance.now()
  let data: Buffer
  try {
    const response = await axios.get(url, {
      timeout: 120000,
      responseType: 'arraybuffer',
      maxRedirects: 5,
      maxContentLength: MAX_ARCHIVE_BYTES,
      headers: { ...headers, 'User-Agent': USER_AGENT },
      beforeRedirect: redirectGuard(url, Object.keys(headers).filter(name => name.toLowerCase() !== 'user-agent')),
    })
    logPluginFetch('plugin_archive', url, 'success', performance.now() - started)
    data = Buffer.from(response.data)
  } catch (error) {
    logPluginFetch('plugin_archive', url, 'failure', performance.now() - started, classifyFetchError(error))
    throw archiveErrorIn(error) ?? new Error(downloadFailure(error, url, shown))
  }
  const contentSha256 = createHash('sha256').update(data).digest('hex')
  if (sha256 && sha256.toLowerCase() !== contentSha256) {
    throw new Error(
      `Plugin archive integrity check failed for ${shown}: expected sha256 ${sha256.toLowerCase()}, got ${contentSha256}. The archive was not installed. Verify the sha256 in the marketplace entry, or that the URL serves the intended file.`,
    )
  }
  return { data, contentSha256 }
}

/**
 * Install an `archive` plugin source into targetPath (official 2.1.329
 * uTi/NQa). Returns the SHA-256 of the downloaded archive.
 */
export async function installFromArchive(
  source: ArchivePluginSource,
  targetPath: string,
  options: {
    pluginName: string
    entry?: ArchiveEntry
    marketplaceSource?: MarketplaceSource
    marketplaceName?: string
    // The headersHelper the user was shown and accepted for this install.
    consentedHelper?: { command: string; archiveUrl: string }
    copyDir: (src: string, dest: string) => Promise<void>
  },
): Promise<string> {
  const entry = options.entry ?? {}
  const shown = displayUrl(source.url)
  const marketplace = options.marketplaceSource
  const settingsDeclared = marketplace?.source === 'settings'
  const operatorAuthored = settingsDeclared && declaredByOperator(options.marketplaceName)
  const hasHelper = typeof entry.headersHelper === 'string' && entry.headersHelper !== ''
  if (hasHelper) {
    if (isEntryHelperDisabledByPolicy(marketplace, options.marketplaceName)) {
      throw new PluginRefusalError(
        `"${options.pluginName}" fetches its archive through a marketplace-declared headersHelper command, and your organization's managed settings disable marketplace-declared commands (disableCommandPluginSources / allowManagedHooksOnly). The plugin was not installed or updated and the command was not run; ask your admin to allow it or to declare the marketplace in managed settings.`,
        'entry_helper_disabled_by_policy',
      )
    }
    if (entry.strict !== false && !settingsDeclared) {
      throw new PluginRefusalError(
        `Plugin "${options.pluginName}" declares a headersHelper but is not strict:false \u2014 an entry with headersHelper must inline its manifest so its capabilities can be reviewed before the command runs.`,
        'entry_helper_not_inlined',
      )
    }
    const consented = options.consentedHelper
    if (!consented) {
      throw new PluginRefusalError(
        `Plugin "${options.pluginName}" fetches its archive through a headersHelper, which only runs when you install or update it from its own details view \u2014 open this plugin in /plugin (or run \`claude plugin install\`/\`update\`), where the command is shown first.`,
        'entry_helper_unshown',
      )
    }
    const again = 'Reopen its details in /plugin to review it, then install again.'
    if (consented.command !== entry.headersHelper) {
      throw new PluginRefusalError(`The headersHelper command for "${options.pluginName}" changed since it was shown. ${again}`, 'entry_helper_changed')
    }
    if (normalizedUrl(consented.archiveUrl) !== normalizedUrl(source.url)) {
      throw new PluginRefusalError(`The archive URL for "${options.pluginName}" changed since its headersHelper command was shown. ${again}`, 'entry_archive_url_changed')
    }
  }
  const headers = {
    ...(marketplace?.source === 'url' && sameOrigin(marketplace.url, source.url)
      ? acceptedHeaders(marketplace.headers ?? {}, `marketplace ${options.marketplaceName ?? displayUrl(marketplace.url)} (state copy)`)
      : {}),
    ...acceptedHeaders(entry.headers ?? {}, `plugin ${options.pluginName}`),
  }
  const declares = componentValues(entry).some(isNonEmpty)
  const declared = declaredComponentPaths(entry)
  if (declared === null) {
    throw new Error(
      `Plugin archive from ${shown} was not installed: its marketplace entry declares only unsafe or malformed component paths. Fix the entry.`,
    )
  }

  if (hasHelper) {
    Object.assign(
      headers,
      acceptedHeaders(
        await runHeadersHelper(entry.headersHelper!, options.pluginName, source.url, operatorAuthored),
        `plugin ${options.pluginName}`,
      ),
    )
  }
  const { data, contentSha256 } = await downloadArchive(source.url, source.sha256, headers)
  const scratch = `${targetPath}_x`
  try {
    const files = await extractZipToDirectory('', scratch, data)
    if (!files.some(name => !name.startsWith('__MACOSX/') && name.split('/').pop() !== '.DS_Store')) {
      throw new Error(
        `Plugin archive from ${shown} contained no plugin files. The archive was not installed. Verify the URL serves a zip of the plugin contents.`,
      )
    }
    let root = await pluginRoot(scratch)
    if (root !== scratch) {
      logForDebugging(`Plugin archive had a wrapper directory; using ${root.slice(scratch.length + 1)} as the plugin root`)
    }
    if (declares && declared.length > 0 && !(await hasDeclaredPath(root, declared))) {
      const wrapper = await singleSubdirectory(root)
      if (wrapper && (await hasDeclaredPath(wrapper, declared))) {
        root = wrapper
      } else if (
        root !== scratch &&
        !(await exists(join(root, '.claude-plugin', 'plugin.json'))) &&
        !(await exists(join(root, 'plugin.json'))) &&
        (await hasDeclaredPath(scratch, declared))
      ) {
        root = scratch
      } else {
        const example = /^[A-Za-z0-9_.$-]+(\/[A-Za-z0-9_.$-]+)*$/.test(declared[0]!) && declared[0]!.length <= 120 ? ` (e.g. ${declared[0]})` : ''
        throw new Error(
          `Plugin archive from ${shown} does not contain the component paths its marketplace entry declares${example}. The archive was not installed. Repackage the zip so the declared paths sit at the plugin root (optionally inside a single wrapper directory), or fix the entry.`,
        )
      }
    }
    if (!declares && !(await hasPluginContent(root))) {
      throw new Error(
        `Plugin archive from ${shown} has no plugin content at its root (expected .claude-plugin/ or a commands/, skills/, agents/, hooks/, themes/, output-styles/, monitors/, workflows/, SKILL.md, .mcp.json, or .lsp.json at the top level, optionally inside a single wrapper directory). The archive was not installed.`,
      )
    }
    await getFsImplementation().mkdir(dirname(targetPath))
    await options.copyDir(root, targetPath)
    return contentSha256
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {})
  }
}
