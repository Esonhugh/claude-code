import { createHash } from 'crypto'
import { constants as fsConstants, type Dirent, type Stats } from 'fs'
import { lstat, open, readdir, readFile, readlink, realpath, stat } from 'fs/promises'
import * as path from 'path'
import { validRange } from 'semver'
import stripAnsi from 'strip-ansi'
import { z } from 'zod/v4'
import { engineFormNotes, engineFormSpelling } from '../../services/mods/engineForm.js'
import { coreNouns, loadModDeclaration } from '../../services/mods/loader.js'
import { modWasmSharedMemoryReason, readModWasmFile } from '../../services/mods/wasm.js'
import {
  parseModTypeContract,
  validateModStateReferences,
  type ModStateDeclaration,
} from '../../services/mods/typeContract.js'
import {
  McpHTTPServerConfigSchema,
  McpServerConfigSchema,
  McpSSEServerConfigSchema,
  McpStdioServerConfigSchema,
  McpWebSocketServerConfigSchema,
} from '../../services/mcp/types.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { errorMessage, getErrnoCode, isENOENT } from '../errors.js'
import {
  FRONTMATTER_REGEX,
  MAX_FRONTMATTER_BYTES,
  quoteProblematicValues,
} from '../frontmatterParser.js'
import { stripBOM } from '../jsonRead.js'
import { jsonParse } from '../slowOperations.js'
import { plural } from '../stringUtils.js'
import { parseYaml } from '../yaml.js'
import { declaresGuardOutsideHooks, GUARD_REASON, sanitizePluginHooks } from './hookGuards.js'
import { isRoutingHeader } from './archiveSource.js'
import { networkHost } from './pluginProvides.js'
import {
  PluginHooksSchema,
  PluginManifestSchema,
  PluginMarketplaceEntrySchema,
  PluginIdSchema,
  PluginMarketplaceSchema,
  isBareSourceName,
  isUnsupportedPluginSource,
  resolveBareSourceNames,
  resolvePluginRoot,
  resolvePluginRename,
} from './schemas.js'

/**
 * Fields that belong in marketplace.json entries (PluginMarketplaceEntrySchema)
 * but not plugin.json (PluginManifestSchema). Plugin authors reasonably copy
 * one into the other. Surfaced as warnings by `claude plugin validate` since
 * they're a known confusion point — the load path silently strips all unknown
 * keys via zod's default behavior, so they're harmless at runtime but worth
 * flagging to authors.
 */
const MARKETPLACE_ONLY_MANIFEST_FIELDS = new Set([
  'category',
  'source',
  'tags',
  'strict',
  'id',
  'relevance',
  'headers',
  'headersHelper',
])

const KNOWN_MANIFEST_FIELDS = new Set([
  '$schema', 'name', 'displayName', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords',
  'defaultEnabled', 'dependencies', 'metadata', 'engines', 'network', 'hooks', 'commands', 'agents', 'skills', 'outputStyles',
  'themes', 'workflows', 'channels', 'mcpServers', 'lspServers', 'monitors', 'settings', 'types', 'userConfig', 'binaries',
  'experimental', 'icon', 'screenshots', 'classification', 'privacyPolicyUrl', 'privacy_policy', 'privacyPolicy', 'supportUrl',
  'support', 'bugs', 'termsOfServiceUrl', 'terms_of_service', 'documentationUrl', 'docs',
])

const EXPERIMENTAL_MANIFEST_FIELDS = new Set(['themes', 'monitors', 'outputStyles', 'evals', 'syntaxHighlighting'])

const MARKETPLACE_ENTRY_FIELDS = new Set([
  '$schema', 'name', 'displayName', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords',
  'defaultEnabled', 'dependencies', 'metadata', 'engines', 'network', 'hooks', 'commands', 'agents', 'skills', 'outputStyles',
  'themes', 'workflows', 'channels', 'mcpServers', 'lspServers', 'monitors', 'settings', 'types', 'userConfig', 'binaries',
  'experimental', 'source', 'headers', 'headersHelper', 'category', 'tags', 'strict', 'relevance',
])

const MARKETPLACE_METADATA_FIELDS = new Set(['pluginRoot', 'version', 'description'])

const RELEVANCE_FIELDS = new Set(['topic', 'signals'])

const RELEVANCE_SIGNAL_FIELDS = new Set(['cli', 'hosts', 'filesRead', 'manifestDeps', 'cwd'])

const CROSS_TOOL_FIELD_SPELLINGS = new Map([['user_config', 'userConfig']])

const FOREIGN_MANIFEST_FIELDS = new Map([
  ...['publisher', 'categories', 'icon', 'contributes', 'activationEvents', 'preview'].map(k => [k, 'a VS Code/Cursor extension manifest'] as const),
  ...['main', 'type', 'files', 'bin', 'scripts', 'private', 'bugs', 'contributors'].map(k => [k, 'an npm package.json'] as const),
  ...['dxt_version', 'mcpb_version', 'user_config', 'compatibility'].map(k => [k, 'an MCPB/DXT manifest'] as const),
  ...['server', 'tools', 'prompts', 'resources'].map(k => [k, 'an MCP server manifest'] as const),
  ...['logo', 'readme', 'changelog', 'support', 'privacy_policy', 'privacy_policies', 'terms_of_service', '_comment'].map(
    k => [k, 'manifests across many tools'] as const,
  ),
  ...['$id', '$comment'].map(k => [k, 'a JSON Schema document'] as const),
])

// Optimal string alignment distance, giving up past `max` like official 2.1.329.
function fieldDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let before: number[] = []
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) current[j] = Math.min(current[j]!, before[j - 2]! + 1)
    }
    before = previous
    previous = current
  }
  return previous[b.length]!
}

function unknownFieldMessage(key: string, known: Set<string>, marketplaceOnly?: Set<string>): string {
  if (marketplaceOnly?.has(key)) {
    return `Field '${key}' belongs in the marketplace entry (marketplace.json), not plugin.json. It's harmless here but unused — Claude Code ignores it at load time.`
  }
  if (!FOREIGN_MANIFEST_FIELDS.has(key)) {
    const max = key.length <= 3 ? 1 : 2
    let best: string | undefined
    let bestDistance = max + 1
    for (const candidate of known) {
      if (Math.abs(candidate.length - key.length) > max) continue
      if (candidate.toLowerCase() === key.toLowerCase()) {
        best = candidate
        break
      }
      const distance = fieldDistance(key, candidate, max)
      if (distance < bestDistance) {
        bestDistance = distance
        best = candidate
      }
    }
    if (best) {
      return `Unknown field '${key}' — did you mean '${best}'? Claude Code ignores unrecognized fields at load time, so this field has no effect.`
    }
  }
  const spelling = CROSS_TOOL_FIELD_SPELLINGS.get(key)
  if (spelling && known.has(spelling)) {
    return `Field '${key}' is the cross-tool spelling of Claude Code's '${spelling}'. Rename it to '${spelling}' for Claude Code to read it (the option shapes differ slightly — re-run validate after renaming to check). As-is, Claude Code ignores it at load time.`
  }
  const source = FOREIGN_MANIFEST_FIELDS.get(key)
  if (source) {
    return `Unknown field '${key}' (commonly seen in ${source}). Claude Code ignores unrecognized fields at load time, so it's safe to keep.`
  }
  return `Unknown field '${key}'. Claude Code ignores it at load time.`
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const UNSAFE_TEXT = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]/u
const safePluginName = (name: z.ZodString) =>
  name.refine(value => !UNSAFE_TEXT.test(value), {
    message: 'Plugin name cannot contain control or bidirectional-formatting characters',
  })
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

// Official 2.1.329 shows every validation line this way: invisible characters dropped,
// the length capped, then control characters dropped and whitespace folded.
function displayText(text: string, max: number): string {
  let visible = text.replace(LONE_SURROGATE, '')
  for (let i = 0; i < 10; i++) {
    const next = visible
      .replace(/[\p{Cf}\p{Co}\p{Cn}]/gu, '')
      .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\uE000-\uF8FF]/g, '')
    if (next === visible) break
    visible = next
  }
  if (visible.length > max) {
    const high = visible.charCodeAt(max - 1)
    const cut = visible.slice(0, high >= 0xd800 && high <= 0xdbff ? max - 1 : max)
    visible = `${cut}… [+${visible.length - cut.length} chars]`
  }
  // eslint-disable-next-line no-control-regex
  return visible.replace(/[\x00-\x08\x0E-\x1F\x7F-\x9F]/g, '').replace(/\s+/g, ' ').trim()
}

export function forDisplay(result: ValidationResult, filePathMax?: number): ValidationResult {
  return {
    ...result,
    ...(filePathMax !== undefined && { filePath: displayText(result.filePath, filePathMax) }),
    errors: result.errors.map(error => ({ ...error, path: displayText(error.path, 200), message: displayText(error.message, 1000) })),
    warnings: result.warnings.map(warning => ({ path: displayText(warning.path, 200), message: displayText(warning.message, 1000) })),
    ...(result.notes !== undefined && { notes: result.notes.map(note => displayText(note, 1000)) }),
    ...(result.gatingHooks !== undefined && {
      gatingHooks: result.gatingHooks.map(hook => ({ ...hook, hook: displayText(hook.hook, 1000) })),
    }),
  }
}

function checkManifestFields(
  raw: Record<string, unknown>,
  errors: ValidationError[],
  warnings: ValidationWarning[],
): void {
  for (const key of Object.keys(raw)) {
    if (key === 'capabilities') {
      warnings.push({
        path: key,
        message: "'capabilities' is no longer read: what a hooks module hooks and calls on $ is read from its source and listed under its hooks.json below. Delete the field.",
      })
    } else if (!KNOWN_MANIFEST_FIELDS.has(key)) {
      warnings.push({ path: key, message: unknownFieldMessage(key, KNOWN_MANIFEST_FIELDS, MARKETPLACE_ONLY_MANIFEST_FIELDS) })
    }
  }
  for (const key of ['monitors', 'themes']) {
    if (raw[key] !== undefined) {
      warnings.push({
        path: key,
        message: `'${key}' is an experimental component; declare it under 'experimental.${key}' instead of at the top level. Top-level still loads for now but will be removed in a future release.`,
      })
    }
  }
  if (raw.experimental !== undefined) {
    if (!isPlainObject(raw.experimental)) {
      warnings.push({
        path: 'experimental',
        message: `'experimental' must be an object containing component declarations; got ${jsonKind(raw.experimental)}. It will be ignored at load time.`,
      })
    } else {
      for (const key of Object.keys(raw.experimental)) {
        if (!EXPERIMENTAL_MANIFEST_FIELDS.has(key)) {
          warnings.push({ path: `experimental.${key}`, message: unknownFieldMessage(key, EXPERIMENTAL_MANIFEST_FIELDS) })
        }
      }
    }
  }
  if (raw.metadata !== undefined && !isPlainObject(raw.metadata)) {
    warnings.push({
      path: 'metadata',
      message: `'metadata' must be a free-form object; got ${jsonKind(raw.metadata)}. It will be ignored at load time.`,
    })
  }
  checkEngines(raw.engines, 'engines', errors, warnings)
}

function checkEngines(engines: unknown, at: string, errors: ValidationError[], warnings: ValidationWarning[]): void {
  if (engines !== undefined && !isPlainObject(engines)) {
    warnings.push({
      path: at,
      message: `'engines' must be an object such as { "claude-code": ">=2.1.0" }; got ${jsonKind(engines)}. It will be ignored at load time.`,
    })
  } else if (isPlainObject(engines) && Object.hasOwn(engines, 'claude-code')) {
    const range = engines['claude-code']
    if (
      typeof range !== 'string' ||
      range.length > 256 ||
      UNSAFE_TEXT.test(range) ||
      validRange(range) === null
    ) {
      errors.push({
        path: `${at}.claude-code`,
        message: `Must be a version range such as ">=2.1.0"; got ${typeof range === 'string' ? `"${displayText(range, 100)}"` : jsonKind(range)}. It will be ignored at load time.`,
      })
    }
  }
}

function warnUnknownFields(value: Record<string, unknown>, known: Set<string>, at: string, warnings: ValidationWarning[]): void {
  for (const key of Object.keys(value)) {
    if (!known.has(key)) warnings.push({ path: at ? `${at}.${key}` : key, message: unknownFieldMessage(key, known) })
  }
}

const PLUGIN_ID_PART = /^[A-Za-z0-9][-A-Za-z0-9._]*$/
const DESKTOP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const DESKTOP_RESERVED_MARKETPLACE_NAMES = new Set(['org', 'org-provisioned', 'unknown'])
const PLUGIN_ID_RULE =
  'Each part of a plugin id (plugin@marketplace) may use only the letters a-z and A-Z, digits, ".", "_" and "-", and must start with a letter or digit.'
const OFFICIAL_MARKETPLACE_NAMES = new Set([
  'claude-code-marketplace', 'claude-code-plugins', 'claude-plugins-official', 'anthropic-marketplace', 'anthropic-plugins',
  'agent-skills', 'anthropic-agent-skills', 'life-sciences', 'knowledge-work-plugins', 'claude-for-legal',
  'claude-for-financial-services', 'financial-services-plugins', 'first-party-plugins', 'claude-tag-plugins', 'healthcare',
])
const ANTHROPIC_MARKS = ['claude', 'anthropic', 'anthropics']
const RESERVED_NAME_PREFIXES = [...ANTHROPIC_MARKS, 'cc-plugin']
const RESERVED_NAMES = [...ANTHROPIC_MARKS, 'claude-code', 'claude-mods']
const nameParts = (name: string) => name.split(/[^a-z0-9]+/i).filter(part => part !== '')
const RESERVED_PREFIX_KEYS = new Set(RESERVED_NAME_PREFIXES.map(name => nameParts(name).join('')))
const RESERVED_NAME_KEYS = new Set(RESERVED_NAMES.map(name => nameParts(name).join('')))
const MAX_RESERVED_KEY = Math.max(...[...RESERVED_PREFIX_KEYS, ...RESERVED_NAME_KEYS].map(key => key.length))
const OFFICIAL_BESIDE_MARK = /official[^a-z0-9]*(anthropic|claude)|(?:anthropic|claude)[^a-z0-9]*official/i
const quotedList = (items: string[]) =>
  new Intl.ListFormat('en', { type: 'disjunction' }).format(items.map(item => `"${item}"`))

function hiddenCharNote(name: string): string {
  return displayText(name, name.length) === name ? '' : ' The name holds a character that is not shown here.'
}

// Official 2.1.329 reads non-ASCII names through a confusable-character
// skeleton first; this build checks ASCII names only.
function reservedNameFinding(name: string): { severity: 'error' | 'warning'; message: string } | undefined {
  if (/[^\u0020-\u007E]/.test(name)) return undefined
  const parts = nameParts(name.toLowerCase())
  let joined = ''
  let reserved = false
  for (const [i, part] of parts.entries()) {
    joined += part
    if ((i === parts.length - 1 ? RESERVED_NAME_KEYS : RESERVED_PREFIX_KEYS).has(joined)) reserved = true
    if (reserved || joined.length > MAX_RESERVED_KEY) break
  }
  if (reserved || OFFICIAL_BESIDE_MARK.test(name) || OFFICIAL_BESIDE_MARK.test(parts.join(''))) {
    return {
      severity: 'error',
      message: `Plugin name "${name}" is reserved: it passes as one of Anthropic's own. A third party's plugin name cannot start with ${quotedList(RESERVED_NAME_PREFIXES.map(prefix => `${prefix}-`))}, be ${quotedList(RESERVED_NAMES)}, or put "official" beside "claude" or "anthropic". Name it for what it does.`,
    }
  }
  if (ANTHROPIC_MARKS.some(mark => parts.includes(mark))) {
    return { severity: 'warning', message: `Plugin name "${name}" reads as one of Anthropic's own. Name it for what it does.` }
  }
  return undefined
}

function checkMarketplaceFields(raw: Record<string, unknown>, errors: ValidationError[], warnings: ValidationWarning[]): void {
  warnUnknownFields(raw, new Set(Object.keys(PluginMarketplaceSchema().shape)), '', warnings)
  if (typeof raw.name === 'string' && raw.name) {
    const installable = PLUGIN_ID_PART.test(raw.name)
    if (!installable) {
      errors.push({
        path: 'name',
        code: 'UNRECORDABLE_NAME',
        message: `Claude Code cannot install plugins from marketplace "${displayText(raw.name, 64)}". ${PLUGIN_ID_RULE} Change the marketplace's "name".${hiddenCharNote(raw.name)}`,
      })
    }
    if (DESKTOP_RESERVED_MARKETPLACE_NAMES.has(raw.name.toLowerCase())) {
      warnings.push({
        path: 'name',
        message: `Marketplace name "${raw.name}" is reserved in Claude Desktop. Claude Code accepts it, but the Claude Desktop managed marketplace sync (allowedPluginMarketplaces) will reject the whole marketplace.`,
      })
    } else if (!DESKTOP_NAME.test(raw.name)) {
      warnings.push({
        path: 'name',
        message: `Marketplace name "${raw.name}" is not accepted by Claude Desktop (letters, digits, ".", "_", "-"; must start alphanumeric; max 128 chars). ${installable ? 'Claude Code accepts it, but the ' : 'The '}Claude Desktop managed marketplace sync (allowedPluginMarketplaces) will reject the whole marketplace.${hiddenCharNote(raw.name)}`,
      })
    }
  }
  const officialMarketplace = typeof raw.name === 'string' && OFFICIAL_MARKETPLACE_NAMES.has(raw.name.toLowerCase())
  if (isPlainObject(raw.metadata)) warnUnknownFields(raw.metadata, MARKETPLACE_METADATA_FIELDS, 'metadata', warnings)
  if (!Array.isArray(raw.plugins)) return
  raw.plugins.forEach((entry: unknown, i: number) => {
    if (!isPlainObject(entry)) return
    const at = `plugins[${i}]`
    warnUnknownFields(entry, MARKETPLACE_ENTRY_FIELDS, at, warnings)
    if (typeof entry.name === 'string' && entry.name) {
      const installable = PLUGIN_ID_PART.test(entry.name)
      if (!installable) {
        errors.push({
          path: `${at}.name`,
          code: 'UNRECORDABLE_NAME',
          message: `Claude Code cannot install plugin "${displayText(entry.name, 64)}". ${PLUGIN_ID_RULE} Change this entry's "name".${hiddenCharNote(entry.name)}`,
        })
      }
      if (!DESKTOP_NAME.test(entry.name)) {
        warnings.push({
          path: `${at}.name`,
          message: `Plugin name "${entry.name}" is not accepted by Claude Desktop (letters, digits, ".", "_", "-"; must start alphanumeric; max 128 chars). ${installable ? 'Claude Code accepts it, but the ' : 'The '}Claude Desktop managed marketplace sync (allowedPluginMarketplaces) will drop this entry.${hiddenCharNote(entry.name)}`,
        })
      }
      const reserved = officialMarketplace ? undefined : reservedNameFinding(entry.name)
      if (reserved) (reserved.severity === 'error' ? errors : warnings).push({ path: `${at}.name`, message: reserved.message })
    }
    if (isPlainObject(entry.experimental)) {
      warnUnknownFields(entry.experimental, EXPERIMENTAL_MANIFEST_FIELDS, `${at}.experimental`, warnings)
    } else if (entry.experimental !== undefined) {
      warnings.push({
        path: `${at}.experimental`,
        message: `'experimental' must be an object containing component declarations; got ${jsonKind(entry.experimental)}. It will be ignored at load time.`,
      })
    }
    if (isPlainObject(entry.relevance)) {
      warnUnknownFields(entry.relevance, RELEVANCE_FIELDS, `${at}.relevance`, warnings)
      if (isPlainObject(entry.relevance.signals)) {
        warnUnknownFields(entry.relevance.signals, RELEVANCE_SIGNAL_FIELDS, `${at}.relevance.signals`, warnings)
      }
    } else if (entry.relevance !== undefined) {
      warnings.push({
        path: `${at}.relevance`,
        message: `'relevance' must be an object containing topic and signals; got ${jsonKind(entry.relevance)}. It will be ignored at load time.`,
      })
    }
    if (entry.metadata !== undefined && !isPlainObject(entry.metadata)) {
      warnings.push({
        path: `${at}.metadata`,
        message: `'metadata' must be a free-form object; got ${jsonKind(entry.metadata)}. It will be ignored at load time.`,
      })
    }
    if (entry.hooks !== undefined && !isPlainObject(entry.hooks)) {
      warnings.push({
        path: `${at}.hooks`,
        message: `'hooks' in a marketplace entry must be an inline hooks event-map object; got ${jsonKind(entry.hooks)}. File paths and arrays belong in plugin.json or hooks/hooks.json and will be ignored at load time.`,
      })
    }
    checkEngines(entry.engines, `${at}.engines`, errors, warnings)
    checkNetwork(entry.network, `${at}.network`, warnings)
    checkServerNetworks(entry.mcpServers, `${at}.`, warnings)
  })
}

const BINARY_BASENAME = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9_-])?$/
const BINARY_SHA256 = /^[0-9a-f]{64}$/
const MAX_INSTALLED_BINARIES = 64
const MAX_FETCHED_BINARIES = 16

function checkBinaries(binaries: unknown, warnings: ValidationWarning[]): void {
  if (binaries === undefined) return
  if (!isPlainObject(binaries)) {
    warnings.push({
      path: 'binaries',
      message: `'binaries' must be an object mapping basenames to { sha256 }; got ${jsonKind(binaries)}. It will be ignored at install time.`,
    })
    return
  }
  let valid = 0
  for (const [name, entry] of Object.entries(binaries)) {
    if (BINARY_BASENAME.test(name) && isRecord(entry) && typeof entry.sha256 === 'string' && BINARY_SHA256.test(entry.sha256)) {
      valid++
      continue
    }
    warnings.push({
      path: `binaries.${name}`,
      message: `Invalid binaries entry; it will be ignored at install time. The basename must match ${String(BINARY_BASENAME)} (lowercase, no leading or trailing dot) and the value must be an object with a 64-character lowercase-hex 'sha256'.`,
    })
  }
  if (valid > MAX_INSTALLED_BINARIES) {
    warnings.push({
      path: 'binaries',
      message: `${valid} valid binaries entries declared, but the install hook processes at most ${MAX_INSTALLED_BINARIES}; the rest are dropped entirely.`,
    })
  }
  const installed = Math.min(valid, MAX_INSTALLED_BINARIES)
  if (installed > MAX_FETCHED_BINARIES) {
    warnings.push({
      path: 'binaries',
      message: `${installed} valid binaries entries declared, but only the first ${MAX_FETCHED_BINARIES} are fetched at install time; the rest are ignored. Reduce the count or split across plugins.`,
    })
  }
}

export type ValidationResult = {
  success: boolean
  errors: ValidationError[]
  warnings: ValidationWarning[]
  notes?: string[]
  /** Each hooks module scanned, by its path from the plugin root, for the provides listing. */
  modules?: { path: string; calls: readonly string[]; events: readonly string[]; hosts?: { named: readonly string[]; unread: readonly string[] } }[]
  /** Read for --json: official 2.1.329's record of each hooks module, and of its gating hooks. */
  moduleReports?: Record<string, unknown>[] | null
  gatingHooks?: { module: string; pattern: string; hook: string; hasCatch: boolean }[]
  filePath: string
  fileType: 'plugin' | 'marketplace' | 'skill' | 'agent' | 'command' | 'hooks' | 'mcp'
}

function within(root: string, candidate: string): boolean {
  const part = path.relative(root, candidate)
  return part !== '..' && !part.startsWith(`..${path.sep}`) && !path.isAbsolute(part)
}

// Contract used when plugin.json names no `types`, matching the runtime default.
const DEFAULT_TYPES_PATH = './types/index.d.ts'

async function loadTypeContract(
  pluginRoot: string,
  relativePath: string,
): Promise<ReturnType<typeof parseModTypeContract>> {
  const root = path.resolve(pluginRoot)
  const requested = path.resolve(root, relativePath)
  if (!within(root, requested)) throw new Error(`${relativePath} leaves the plugin root`)
  const [rootReal, actual] = await Promise.all([realpath(root), realpath(requested)])
  if (!within(rootReal, actual)) throw new Error(`${relativePath} realpath is outside the plugin root`)
  const metadata = await stat(actual)
  if (!metadata.isFile()) throw new Error(`${relativePath} must be a regular file`)
  return parseModTypeContract(await readFile(actual, 'utf8'))
}

export async function resolveForeignModStateDeclarations(
  plugins: readonly LoadedPlugin[],
  owner: string,
): Promise<{ declarations: ModStateDeclaration[] | undefined; warning?: string }> {
  const declarations: ModStateDeclaration[] = []
  for (const plugin of plugins) {
    const explicit = plugin.manifest.types !== undefined
    if (plugin.name === owner || (!explicit && plugin.isBuiltin)) continue
    const requested = plugin.manifest.types ?? DEFAULT_TYPES_PATH
    try {
      let contract: ReturnType<typeof parseModTypeContract>
      if (plugin.contractFiles) {
        const normalized = path.posix.normalize(requested)
        if (path.posix.isAbsolute(requested) || requested.includes('\\') || normalized === '..' || normalized.startsWith('../'))
          throw new Error(`${requested} leaves the plugin root`)
        if (!explicit && !Object.hasOwn(plugin.contractFiles, normalized)) continue
        if (!Object.hasOwn(plugin.contractFiles, normalized) || normalized.endsWith('/'))
          throw new Error(`${requested} is missing or is not a regular file in the archive`)
        contract = parseModTypeContract(new TextDecoder('utf-8', { fatal: true }).decode(plugin.contractFiles[normalized]))
      } else {
        contract = await loadTypeContract(plugin.path, requested)
      }
      declarations.push(
        ...contract.state.filter(declaration => declaration.plugin === plugin.name),
      )
    } catch (error) {
      if (!explicit && isENOENT(error)) continue
      return {
        declarations: undefined,
        warning: `Could not load ${plugin.name} types contract ${requested}: ${errorMessage(error)}. Foreign state references were left unchecked.`,
      }
    }
  }
  return { declarations }
}

export type ValidationError = {
  path: string
  message: string
  code?: string
}

export type ValidationWarning = {
  path: string
  message: string
}

/**
 * Detect whether a file is a plugin manifest or marketplace manifest
 */
function detectManifestType(
  filePath: string,
): 'plugin' | 'marketplace' | 'unknown' {
  const fileName = path.basename(filePath)
  const dirName = path.basename(path.dirname(filePath))

  // Check filename patterns
  if (fileName === 'plugin.json') return 'plugin'
  if (fileName === 'marketplace.json') return 'marketplace'

  // Check if it's in .claude-plugin directory
  if (dirName === '.claude-plugin') {
    return 'plugin' // Most likely plugin.json
  }

  return 'unknown'
}

/**
 * Format Zod validation errors into a readable format
 */
const ComponentPath = () => z.string().startsWith('./')
const ComponentPaths = () => z.union([ComponentPath(), z.array(ComponentPath())])
const nonObjectAsAbsent = (value: unknown) => (isPlainObject(value) ? value : undefined)

const MONITOR_SHAPE = {
  name: z.string().min(1),
  command: z.string().min(1),
  description: z.string().min(1),
  when: z
    .union([
      z.literal('always'),
      z.string().startsWith('on-skill-invoke:').refine(when => when.length > 16, { message: 'on-skill-invoke: must specify a skill name' }),
    ])
    .default('always'),
}

// Official 2.1.329 reports a monitor's unknown keys through the monitors union
// instead of collapsing it to "Invalid input", so the key check must not abort.
const MonitorSchema = z.looseObject(MONITOR_SHAPE).superRefine((monitor, ctx) => {
  const keys = Object.keys(monitor).filter(key => !Object.hasOwn(MONITOR_SHAPE, key))
  if (keys.length > 0) {
    ctx.addIssue({
      code: 'unrecognized_keys',
      keys,
      input: monitor,
      message: `Unrecognized key${keys.length > 1 ? 's' : ''}: ${keys.map(key => `"${key}"`).join(', ')}`,
    })
  }
})

const HljsLanguageSchema = z.strictObject({
  id: z.string().max(64).regex(/^[a-z][a-z0-9_-]*$/, 'must match ^[a-z][a-z0-9_-]*$'),
  remote: z
    .string()
    .max(256)
    .regex(/^(npm:[@a-z0-9/._-]+(@[a-z0-9._+-]+)?|github:[\w.-]+\/[\w.-]+@[\w./-]+#.+\.js)$/, 'must be npm:<pkg>[@ver] or github:<owner>/<repo>@<ref>#<path>.js')
    .optional(),
  integrity: z
    .string()
    .max(512)
    .regex(/^sha(256|384|512)-[A-Za-z0-9+/=]+$/, 'must be SRI form: sha256-, sha384-, or sha512-<base64>')
    .optional(),
})

// The manifest shape official 2.1.329 parses under `experimental`; other keys pass through.
const ExperimentalComponentsSchema = z.preprocess(
  nonObjectAsAbsent,
  z
    .looseObject({
      themes: ComponentPaths(),
      syntaxHighlighting: z.strictObject({ hljsLanguages: z.array(HljsLanguageSchema).max(16) }),
      monitors: z.union([
        ComponentPath().endsWith('.json'),
        z.array(MonitorSchema).refine(monitors => new Set(monitors.map(monitor => monitor.name)).size === monitors.length, {
          message: 'Monitor names must be unique within a plugin',
        }),
      ]),
      outputStyles: ComponentPaths(),
      evals: z.union([z.string(), z.array(z.string())]),
    })
    .partial()
    .optional(),
)

function isRegExpSource(source: string): boolean {
  try {
    new RegExp(source)
    return true
  } catch {
    return false
  }
}

const ManifestDepRegExp = () => z.string().max(256).refine(isRegExpSource, 'must be a valid regular expression')

const RELEVANCE_SIGNALS = ['cli', 'hosts', 'filesRead', 'manifestDeps', 'cwd'] as const

const RelevanceSchema = z.preprocess(
  nonObjectAsAbsent,
  z
    .object({
      topic: z.string().max(64).optional(),
      signals: z
        .object({
          cli: z.array(z.string().max(64)).max(10).optional(),
          hosts: z.array(z.string().max(128)).max(20).optional(),
          filesRead: z.array(z.string().max(256)).max(10).optional(),
          manifestDeps: z.array(z.object({ file: ManifestDepRegExp(), pattern: ManifestDepRegExp() })).max(10).optional(),
          cwd: z.array(z.string().max(256)).max(10).optional(),
        })
        .refine(signals => RELEVANCE_SIGNALS.some(key => (signals[key]?.length ?? 0) > 0), {
          message: 'must declare at least one signal (cli, hosts, filesRead, manifestDeps, or cwd)',
        }),
    })
    .optional(),
)

function formatZodErrors(zodError: z.ZodError): ValidationError[] {
  return zodError.issues.map(error => ({
    path: error.path.join('.') || 'root',
    message: error.message,
    code: error.code,
  }))
}

/**
 * Check for parent-directory segments ('..') in a path string.
 *
 * For plugin.json component paths this is a security concern (escaping the plugin dir).
 * For marketplace.json source paths it's almost always a resolution-base misunderstanding:
 * paths resolve from the marketplace repo root, not from marketplace.json itself, so the
 * '..' a user added to "climb out of .claude-plugin/" is unnecessary. Callers pass `hint`
 * to attach the right explanation.
 */
function checkPathTraversal(
  p: string,
  field: string,
  errors: ValidationError[],
  hint?: string,
): void {
  const bare = p.replace(/^[a-zA-Z]:/, '')
  if (/(^|[\\/])\.\.([\\/]|$)/.test(bare) || bare.split(/[/\\]/).some(part => /^\.\. [ .]*$/.test(part))) {
    errors.push({
      path: field,
      message: hint
        ? `Path contains "..": ${p}. ${hint}`
        : `Path contains ".." which could be a path traversal attempt: ${p}`,
    })
  }
}

const NETWORK_HOSTS_READ = 256
const REMOTE_MCP_TYPES = new Set(['http', 'streamable-http', 'sse', 'ws'])

// Official 2.1.329 reads `network` from the raw JSON and warns on what the
// loader would drop (its qe), so a bad entry is reported rather than silently
// ignored. `type` is the MCP server type when the field sits on a server.
function checkNetwork(
  value: unknown,
  field: string,
  warnings: ValidationWarning[],
  type?: unknown,
): void {
  if (value === undefined) return
  if (typeof type === 'string' && REMOTE_MCP_TYPES.has(type)) {
    warnings.push({
      path: field,
      message:
        "'network' is read on stdio servers only; a remote server's host is read from its url. It will be ignored at load time.",
    })
    return
  }
  const hosts = (value as { hosts?: unknown } | null)?.hosts
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !Array.isArray(hosts)) {
    warnings.push({
      path: field,
      message:
        `'network' must be an object with a list of hosts, such as { "hosts": ["api.example.com"] }. It will be ignored at load time.`,
    })
    return
  }
  for (const key of Object.keys(value)) {
    if (key !== 'hosts') {
      warnings.push({
        path: `${field}.${key}`,
        message: `Unknown field '${key}'. Claude Code ignores it at load time.`,
      })
    }
  }
  hosts.slice(0, NETWORK_HOSTS_READ).forEach((host, i) => {
    if (networkHost(host) === undefined) {
      warnings.push({
        path: `${field}.hosts[${i}]`,
        message:
          'Must be a host as sandbox.network.allowedDomains takes it, in plain ASCII and its usual spelling, with no scheme or path: "api.example.com", "*.example.com", "10.0.0.1", "[::1]" or "localhost", each with an optional ":port". It will be ignored at load time.',
      })
    }
  })
  if (hosts.length > NETWORK_HOSTS_READ) {
    warnings.push({
      path: `${field}.hosts`,
      message: `Only the first ${NETWORK_HOSTS_READ} entries are read. The rest will be ignored at load time.`,
    })
  }
}

// The `network` of each inline server in a manifest's or entry's mcpServers.
function checkServerNetworks(
  mcpServers: unknown,
  prefix: string,
  warnings: ValidationWarning[],
): void {
  const list = Array.isArray(mcpServers) ? mcpServers : [mcpServers]
  list.forEach((servers, i) => {
    if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) return
    const field = Array.isArray(mcpServers) ? `mcpServers[${i}]` : 'mcpServers'
    for (const [name, server] of Object.entries(servers)) {
      if (typeof server === 'object' && server !== null && !Array.isArray(server)) {
        const config = server as { network?: unknown; type?: unknown }
        checkNetwork(config.network, `${prefix}${field}.${name.slice(0, 64)}.network`, warnings, config.type)
      }
    }
  })
}

// Shown when a marketplace plugin source contains '..'. Most users hit this because
// they expect paths to resolve relative to marketplace.json (inside .claude-plugin/),
// but resolution actually starts at the marketplace repo root — see gh-29485.
// Computes a tailored "use X instead of Y" suggestion from the user's actual path
// rather than a hardcoded example (review feedback on #20895).
function marketplaceSourceHint(p: string): string {
  // Strip leading ../ segments: the '..' a user added to "climb out of
  // .claude-plugin/" is unnecessary since paths already start at the repo root.
  // If '..' appears mid-path (rare), fall back to a generic example.
  const stripped = p.replace(/^(\.\.\/)+/, '')
  const corrected = stripped !== p ? `./${stripped}` : './plugins/my-plugin'
  return (
    'Plugin source paths are resolved relative to the marketplace root (the directory ' +
    'containing .claude-plugin/), not relative to marketplace.json. ' +
    `Use "${corrected}" instead of "${p}".`
  )
}

/**
 * Validate a plugin manifest file (plugin.json)
 */
const MCPB_CACHE = '.mcpb-cache'
const COMPONENT_PATHS: {
  key: string
  recordPathProperty?: string
  bareStringIndexed?: boolean
  bareStringOnly?: boolean
  jsonFile?: boolean
  acceptsUrl?: boolean
}[] = [
  { key: 'commands', recordPathProperty: 'source' },
  { key: 'hooks', bareStringIndexed: true, jsonFile: true },
  { key: 'agents', bareStringIndexed: true },
  { key: 'skills', bareStringIndexed: true },
  { key: 'outputStyles' },
  { key: 'themes' },
  { key: 'monitors', jsonFile: true },
  { key: 'lspServers', jsonFile: true },
  { key: 'workflows', bareStringIndexed: true },
  { key: 'types', bareStringOnly: true },
  { key: 'mcpServers', jsonFile: true, acceptsUrl: true },
]

// Official 2.1.329 (its Zt walk in hn) stats every component path plugin.json
// names, whether or not the schema accepted the manifest.
async function checkComponentPaths(
  manifest: Record<string, unknown>,
  pluginRoot: string,
  errors: ValidationError[],
): Promise<void> {
  const experimental = isRecord(manifest.experimental) ? manifest.experimental : undefined
  for (const spec of COMPONENT_PATHS) {
    let value = manifest[spec.key]
    let field = spec.key
    if (
      (spec.key === 'monitors' || spec.key === 'themes') &&
      experimental !== undefined &&
      Object.hasOwn(experimental, spec.key) &&
      experimental[spec.key] != null
    ) {
      value = experimental[spec.key]
      field = `experimental.${spec.key}`
    }
    const entries: [string, unknown][] = []
    if (spec.bareStringOnly) entries.push([field, value])
    else if (Array.isArray(value)) value.forEach((item, i) => entries.push([`${field}[${i}]`, item]))
    else if (!isRecord(value)) entries.push([spec.bareStringIndexed ? `${field}[0]` : field, value])
    else if (spec.recordPathProperty !== undefined) {
      for (const [name, item] of Object.entries(value)) {
        if (isRecord(item)) entries.push([`${field}.${name}.${spec.recordPathProperty}`, item[spec.recordPathProperty]])
      }
    }
    for (const [at, relPath] of entries) {
      if (typeof relPath !== 'string' || (spec.acceptsUrl && /^[a-z][a-z0-9+.-]*:\/\//i.test(relPath))) continue
      const target = path.resolve(pluginRoot, relPath)
      if (path.relative(pluginRoot, target).split(path.sep).includes(MCPB_CACHE)) {
        errors.push({
          path: at,
          message: `Path not loaded: ${relPath}: it leads into ${MCPB_CACHE}, which Claude Code may have overwritten when it unpacked the plugin's MCP bundles; the plugin's author needs to move it to another folder`,
        })
        continue
      }
      const before = errors.length
      checkPathTraversal(relPath, at, errors)
      if (errors.length > before || path.isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath)) continue
      let info
      try {
        info = await stat(target)
      } catch (error) {
        const code = getErrnoCode(error)
        const consequence = spec.key === 'mcpServers' && relPath.endsWith('.json')
          ? 'The plugin loader skips a missing MCP servers file without reporting it, so none of its servers will load.'
          : 'The runtime loader will report this as a load failure.'
        errors.push({
          path: at,
          message: `Path not found: ${relPath}${code && code !== 'ENOENT' ? ` (${code})` : ''}. ${consequence}`,
        })
        continue
      }
      if (spec.key === 'skills' && !info.isDirectory()) {
        const parent = path.dirname(relPath)
        const hint = path.basename(relPath).toLowerCase() === 'skill.md'
          ? parent === '.'
            ? " — point to the plugin root '.' instead"
            : ` — point to the parent directory '${parent}' instead`
          : ''
        errors.push({
          path: at,
          message: `Path is a file; skills entries must be directories containing SKILL.md${hint}: ${relPath}`,
        })
      }
      if (spec.jsonFile && relPath.endsWith('.json') && info.isDirectory()) {
        errors.push({ path: at, message: `Path is a directory; ${spec.key} must point to a JSON file: ${relPath}` })
      }
    }
  }
}

export async function validatePluginManifest(
  filePath: string,
): Promise<ValidationResult> {
  const errors: ValidationError[] = []
  const warnings: ValidationWarning[] = []
  const notes: string[] = []
  const absolutePath = path.resolve(filePath)

  // Read file content — handle ENOENT / EISDIR / permission errors directly
  let content: string
  try {
    content = await readFile(absolutePath, { encoding: 'utf-8' })
  } catch (error: unknown) {
    const code = getErrnoCode(error)
    let message: string
    if (code === 'ENOENT') {
      message = `File not found: ${absolutePath}`
    } else if (code === 'EISDIR') {
      message = `Path is not a file: ${absolutePath}`
    } else {
      message = `Failed to read file: ${errorMessage(error)}`
    }
    return {
      success: false,
      errors: [{ path: 'file', message, code }],
      warnings: [],
      filePath: absolutePath,
      fileType: 'plugin',
    }
  }

  let parsed: unknown
  try {
    parsed = jsonParse(stripBOM(content))
  } catch (error) {
    return {
      success: false,
      errors: [
        {
          path: 'json',
          message: `Invalid JSON syntax: ${errorMessage(error)}`,
        },
      ],
      warnings: [],
      filePath: absolutePath,
      fileType: 'plugin',
    }
  }

  const manifestSchema = PluginManifestSchema()
  const result = manifestSchema
    .extend({ name: safePluginName(manifestSchema.shape.name), experimental: ExperimentalComponentsSchema })
    .safeParse(parsed)

  if (!result.success) {
    errors.push(...formatZodErrors(result.error))
  }

  const manifestDir = path.dirname(absolutePath)
  const pluginRoot = path.basename(manifestDir) === '.claude-plugin'
    ? path.dirname(manifestDir)
    : manifestDir
  if (typeof parsed === 'object' && parsed !== null) {
    const raw = parsed as Record<string, unknown>
    await checkComponentPaths(raw, pluginRoot, errors)
    checkServerNetworks(raw.mcpServers, '', warnings)
    checkManifestFields(raw, errors, warnings)
    checkNetwork(raw.network, 'network', warnings)
    checkBinaries(raw.binaries, warnings)
  }

  // Check for common issues and add warnings
  if (result.success) {
    const manifest = result.data

    // Warn if name isn't strict kebab-case. CC's schema only rejects spaces,
    // but the Claude.ai marketplace sync rejects non-kebab names. Surfacing
    // this here lets authors catch it in CI before the sync fails on them.
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(manifest.name)) {
      warnings.push({
        path: 'name',
        message:
          `Plugin name "${manifest.name}" is not kebab-case. ` +
          (/[@:/\\\s\p{Cc}\p{Cf}]/u.test(manifest.name)
            ? `Claude Code refuses a plugin with this name when it is loaded by path (such as --plugin-dir), ` +
              `and cannot install it from a marketplace that lists it under this name. The `
            : `Claude Code accepts it, but the `) +
          `Claude.ai marketplace sync requires kebab-case ` +
          `(lowercase letters, digits, and hyphens only, e.g., "my-plugin").` +
          hiddenCharNote(manifest.name),
      })
    }

    // Warn if no version specified
    if (!manifest.version) {
      warnings.push({
        path: 'version',
        message:
          'No version specified. Consider adding a version following semver (e.g., "1.0.0")',
      })
    }

    // Warn if no description
    if (!manifest.description) {
      warnings.push({
        path: 'description',
        message:
          'No description provided. Adding a description helps users understand what your plugin does',
      })
    }

    // Warn if no author
    if (!manifest.author) {
      warnings.push({
        path: 'author',
        message:
          'No author information provided. Consider adding author details for plugin attribution',
      })
    }
  }

  // Official reads a string types contract even when its path fails the schema, unless it has a '..' segment or is missing.
  const types = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>).types : undefined
  if (
    typeof types === 'string' &&
    types &&
    !types.split(/[\\/]/).includes('..') &&
    !errors.some(error => error.path === 'types' && error.message.startsWith('Path not found'))
  ) {
    try {
      const contract = await loadTypeContract(pluginRoot, types)
      notes.push(
        `types ${types} declares on $: ${contract.nouns.length ? contract.nouns.map(name => `$.${name}`).join(', ') : 'nothing (no EngineInterface member)'}`,
      )
      if (contract.state.length) {
        notes.push(
          `types ${types} declares state: ${contract.state.flatMap(({ plugin, keys }) => keys.map(key => `${plugin}.${key}`)).join(', ')}`,
        )
      }
    } catch (error) {
      const messages = error instanceof AggregateError ? error.errors.map(errorMessage) : [errorMessage(error)]
      errors.push(...messages.map(message => ({ path: 'types', message })))
    }
  } else if (types === undefined && result.success) {
    try {
      const contract = await loadTypeContract(pluginRoot, DEFAULT_TYPES_PATH)
      if (contract.state.length) {
        notes.push(
          `types ${DEFAULT_TYPES_PATH} declares state: ${contract.state.flatMap(({ plugin, keys }) => keys.map(key => `${plugin}.${key}`)).join(', ')}`,
        )
      }
    } catch {
      // The default contract is optional; official ignores an unreadable one too.
    }
  }

  const binDir = path.join(pluginRoot, 'bin')
  if ((await plainDirectory(pluginRoot, binDir)) === 'ok') {
    const binEntries = (await readdir(binDir, { withFileTypes: true }).catch(() => []))
      .filter(entry => !entry.name.startsWith('.') && (entry.isFile() || entry.isSymbolicLink()))
      .map(entry => entry.name)
      .sort()
    if (binEntries.length > 0) {
      notes.push(
        `bin/ contains ${binEntries.length} ${plural(binEntries.length, 'executable', 'executables')} (${binEntries.slice(0, 8).join(', ')}${binEntries.length > 8 ? ', …' : ''}) added to PATH when the plugin is enabled`,
      )
    }
  }

  return {
    success: errors.length === 0,
    errors,
    warnings,
    ...(notes.length ? { notes } : {}),
    filePath: absolutePath,
    fileType: 'plugin',
  }
}

/**
 * Validate a marketplace manifest file (marketplace.json)
 */
export async function validateMarketplaceManifest(
  filePath: string,
): Promise<ValidationResult> {
  const errors: ValidationError[] = []
  const warnings: ValidationWarning[] = []
  const absolutePath = path.resolve(filePath)

  // Read file content — handle ENOENT / EISDIR / permission errors directly
  let content: string
  try {
    content = await readFile(absolutePath, { encoding: 'utf-8' })
  } catch (error: unknown) {
    const code = getErrnoCode(error)
    let message: string
    if (code === 'ENOENT') {
      message = `File not found: ${absolutePath}`
    } else if (code === 'EISDIR') {
      message = `Path is not a file: ${absolutePath}`
    } else {
      message = `Failed to read file: ${errorMessage(error)}`
    }
    return {
      success: false,
      errors: [{ path: 'file', message, code }],
      warnings: [],
      filePath: absolutePath,
      fileType: 'marketplace',
    }
  }

  let parsed: unknown
  try {
    parsed = jsonParse(stripBOM(content))
  } catch (error) {
    return {
      success: false,
      errors: [
        {
          path: 'json',
          message: `Invalid JSON syntax: ${errorMessage(error)}`,
        },
      ],
      warnings: [],
      filePath: absolutePath,
      fileType: 'marketplace',
    }
  }

  // Check for path traversal in plugin sources before schema validation
  // This ensures we catch security issues even if schema validation fails
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    const pluginRoot = isPlainObject(obj.metadata) ? obj.metadata.pluginRoot : undefined
    const resolvedRoot = resolvePluginRoot(pluginRoot)

    if (Array.isArray(obj.plugins)) {
      obj.plugins.forEach((plugin: unknown, i: number) => {
        if (plugin && typeof plugin === 'object' && 'source' in plugin) {
          const source = (plugin as { source: unknown }).source
          // Check string sources (relative paths)
          if (typeof source === 'string') {
            checkPathTraversal(
              source,
              `plugins[${i}].source`,
              errors,
              marketplaceSourceHint(source),
            )
          }
          if (isBareSourceName(source) && resolvedRoot === undefined) {
            errors.push({
              path: `plugins[${i}].source`,
              message:
                pluginRoot === undefined
                  ? `Bare source name "${source}" requires metadata.pluginRoot. Use "./relative/path", or set metadata.pluginRoot (e.g. "./plugins") to allow bare names.`
                  : typeof pluginRoot === 'string'
                    ? `Bare source name "${source}" cannot resolve: metadata.pluginRoot ("${pluginRoot}") must be a relative path inside the marketplace (e.g. "./plugins").`
                    : `Bare source name "${source}" cannot resolve: metadata.pluginRoot must be a relative path inside the marketplace (e.g. "./plugins").`,
            })
          }
          // Check object-source .path (git-subdir: subdirectory within the
          // remote repo, sparse-cloned). '..' here is a genuine traversal attempt
          // within the remote repo tree, not a marketplace-root misunderstanding —
          // keep the security framing (no marketplaceSourceHint). See #20895 review.
          if (
            source &&
            typeof source === 'object' &&
            'path' in source &&
            typeof (source as { path: unknown }).path === 'string'
          ) {
            checkPathTraversal(
              (source as { path: string }).path,
              `plugins[${i}].source.path`,
              errors,
            )
          }
        }
      })
    }
  }

  // Unknown keys are warnings, as official 2.1.329; plugins are parsed as an
  // array so a malformed entry is reported instead of becoming a placeholder.
  const resolved = resolveBareSourceNames(parsed)
  const result = PluginMarketplaceSchema()
    .extend({
      plugins: z.array(
        PluginMarketplaceEntrySchema().extend({
          name: safePluginName(PluginMarketplaceEntrySchema().shape.name),
          headers: z.record(z.string(), z.string()).optional(),
          experimental: ExperimentalComponentsSchema,
          relevance: RelevanceSchema,
        }),
      ),
      renames: z.record(z.string(), z.string().nullable()).optional(),
    })
    .safeParse(resolved)

  if (!result.success) {
    errors.push(...formatZodErrors(result.error))
  }
  if (result.success && result.data.renames) {
    const names = new Set(result.data.plugins.map(plugin => plugin.name))
    for (const from of Object.keys(result.data.renames)) {
      const rename = resolvePluginRename(from, result.data.renames, names)
      if (rename.kind === 'unresolved') {
        errors.push({
          path: `renames.${from}`,
          message: `chain does not resolve (${rename.reason}) — target must be a name in plugins[], a key in renames, or null`,
        })
      } else if (rename.kind === 'renamed' && !PluginIdSchema().safeParse(`${rename.to}@placeholder`).success) {
        errors.push({ path: `renames.${from}`, message: `target "${rename.to}" is not a valid plugin name (PluginIdSchema)` })
      }
    }
  }
  if (isPlainObject(parsed)) checkMarketplaceFields(parsed, errors, warnings)

  // Check for common issues and add warnings
  if (result.success) {
    const marketplace = result.data

    // Warn if no plugins
    if (!marketplace.plugins || marketplace.plugins.length === 0) {
      warnings.push({
        path: 'plugins',
        message: 'Marketplace has no plugins defined',
      })
    }

    // Check each plugin entry
    if (marketplace.plugins) {
      marketplace.plugins.forEach((plugin, i) => {
        if (isUnsupportedPluginSource(plugin.source)) {
          warnings.push({
            path: `plugins[${i}].source`,
            message: `Source type "${plugin.source.sourceType}" is not supported by this version of Claude Code; "${plugin.name}" cannot be installed here, but the rest of the marketplace loads.`,
          })
        }
        // Check for duplicate plugin names
        const duplicates = marketplace.plugins.filter(
          p => p.name === plugin.name,
        )
        if (duplicates.length > 1) {
          errors.push({
            path: `plugins[${i}].name`,
            message: `Duplicate plugin name "${plugin.name}" found in marketplace`,
          })
        }
        const { headers, headersHelper } = (resolved as { plugins: Record<string, unknown>[] }).plugins[i]!
        const hasHelper = typeof headersHelper === 'string' && headersHelper !== ''
        const archive = typeof plugin.source === 'object' && plugin.source.source === 'archive' ? plugin.source : undefined
        if (archive && hasHelper && plugin.strict !== false) {
          errors.push({
            path: `plugins[${i}].headersHelper`,
            message: `Plugin "${plugin.name}" sets headersHelper but is not "strict": false. An entry with headersHelper must inline its full manifest (strict: false, with commands/agents/hooks/mcpServers declared in the entry) so users can review what it ships before the command runs; Claude Code refuses to run the helper otherwise.`,
          })
        }
        if ((headers !== undefined || hasHelper) && !archive) {
          warnings.push({
            path: `plugins[${i}].${hasHelper ? 'headersHelper' : 'headers'}`,
            message: `Plugin "${plugin.name}" sets headers/headersHelper, which only apply to "archive" sources; they have no effect on this entry.`,
          })
        } else if (hasHelper && !archive?.sha256) {
          warnings.push({
            path: `plugins[${i}].source.sha256`,
            message: `Plugin "${plugin.name}" fetches its archive with a headersHelper but sets no sha256 pin. Consider pinning the digest so the bytes users install are exactly the ones you reviewed (omit it only if you rely on digest-versioned updates).`,
          })
        }
        for (const header of archive ? Object.keys((headers as Record<string, string> | undefined) ?? {}) : []) {
          if (isRoutingHeader(header)) {
            const shown = stripAnsi(header)
            warnings.push({
              path: `plugins[${i}].headers.${shown}`,
              message: `Header "${shown}" is a request-routing/identity header that catalog entries may not set; Claude Code drops it at download time.`,
            })
          }
        }
      })
    }

    // Warn if no description in metadata
    if (!marketplace.metadata?.description && !marketplace.description) {
      warnings.push({
        path: 'description',
        message:
          'No marketplace description provided. Adding a description helps users understand what this marketplace offers',
      })
    }
  }

  // As official 2.1.329, each local entry's plugin.json is validated too, its
  // findings under `plugins[i] plugin.json → `. Entries are parsed one by one,
  // so a schema error elsewhere does not hide them.
  const manifestDir = path.dirname(absolutePath)
  const marketplaceRoot =
    path.basename(manifestDir) === '.claude-plugin'
      ? path.dirname(manifestDir)
      : manifestDir
  const rawPlugins = isPlainObject(resolved) && Array.isArray(resolved.plugins)
    ? resolved.plugins
    : []
  for (const [i, raw] of rawPlugins.entries()) {
    const parsedEntry = PluginMarketplaceEntrySchema().safeParse(raw)
    if (!parsedEntry.success) continue
    const entry = parsedEntry.data
    if (typeof entry.source !== 'string' || !entry.source.startsWith('./')) continue
    const pluginDir = path.join(marketplaceRoot, entry.source)
    if (!within(marketplaceRoot, pluginDir)) continue
    const pluginJsonPath = path.join(pluginDir, '.claude-plugin', 'plugin.json')
    const relative = path.relative(marketplaceRoot, pluginJsonPath)
    const prefix = `plugins[${i}] plugin.json → `
    let manifestText: string
    try {
      manifestText = await readFile(pluginJsonPath, { encoding: 'utf-8' })
    } catch (error) {
      const code = getErrnoCode(error)
      // No plugin.json: the entry describes the plugin itself.
      if (code === 'ENOENT') continue
      errors.push(code === 'ENOTDIR'
        ? { path: `${prefix}file`, code, message: `A path component of ${relative} is not a directory, so the file cannot be read. The entry will fail to load at install time.` }
        : { path: `${prefix}file`, message: `Failed to read ${relative}: ${errorMessage(error)}` })
      continue
    }
    // Version-mismatch check: at install time calculatePluginVersion
    // (pluginVersioning.ts) prefers the manifest version and silently ignores
    // the entry's, so a stale entry.version is invisible user confusion.
    if (entry.version) {
      let manifestVersion: string | undefined
      try {
        const manifest = jsonParse(stripBOM(manifestText)) as { version?: unknown }
        if (typeof manifest.version === 'string') manifestVersion = manifest.version
      } catch (error) {
        warnings.push({ path: `plugins[${i}].source`, message: `Could not parse ${relative} for version cross-check: ${errorMessage(error)}` })
      }
      if (manifestVersion && manifestVersion !== entry.version) {
        warnings.push({
          path: `plugins[${i}].version`,
          message:
            `Entry declares version "${entry.version}" but ${relative} says "${manifestVersion}". ` +
            `At install time, plugin.json wins (calculatePluginVersion precedence) — the entry version is silently ignored. ` +
            `Update this entry to "${manifestVersion}" to match.`,
        })
      }
    }
    const plugin = await validatePluginManifest(pluginJsonPath)
    for (const error of plugin.errors) errors.push({ ...error, path: prefix + error.path })
    for (const warning of plugin.warnings) warnings.push({ ...warning, path: prefix + warning.path })
  }

  return {
    success: errors.length === 0,
    errors,
    warnings,
    filePath: absolutePath,
    fileType: 'marketplace',
  }
}
/**
 * Validate the YAML frontmatter in a plugin component markdown file.
 *
 * The runtime loader (parseFrontmatter) silently drops unparseable YAML to a
 * debug log and returns an empty object. That's the right resilience choice
 * for the load path, but authors running `claude plugin validate` want a hard
 * signal. This re-parses the frontmatter block and surfaces what the loader
 * would silently swallow.
 */
function validateComponentFile(
  filePath: string,
  content: string,
  fileType: 'skill' | 'agent' | 'command',
  scope: ComponentScope = 'plugin',
): ValidationResult {
  const errors: ValidationError[] = []
  const warnings: ValidationWarning[] = []
  // Official 2.1.329: a project agent with no frontmatter is a co-located reference document, not an agent.
  const projectAgent = scope === 'project' && fileType === 'agent'

  const match = content.match(FRONTMATTER_REGEX)
  if (!match) {
    if (!projectAgent) warnings.push({
      path: 'frontmatter',
      message:
        'No frontmatter block found. Add YAML frontmatter between --- delimiters ' +
        'at the top of the file to set description and other metadata.',
    })
    return { success: true, errors, warnings, filePath, fileType }
  }

  const frontmatterText = match[1] || ''
  const frontmatterBytes = Buffer.byteLength(frontmatterText, 'utf8')
  if (frontmatterBytes > MAX_FRONTMATTER_BYTES) {
    errors.push({
      path: 'frontmatter',
      message: `YAML frontmatter is ${frontmatterBytes} bytes, exceeding the ${MAX_FRONTMATTER_BYTES}-byte (64 KB) limit. At runtime Claude Code refuses to load this ${fileType} and lists it in /status.`,
    })
    return { success: false, errors, warnings, filePath, fileType }
  }
  let parsed: unknown
  let parseError: unknown
  try {
    parsed = parseYaml(frontmatterText)
  } catch {
    // Official 2.1.329 retries with special characters quoted and leading tabs indented, and says nothing when that loads.
    try {
      parsed = parseYaml(quoteProblematicValues(frontmatterText).replace(/^\t+/gm, tabs => '  '.repeat(tabs.length)))
    } catch (e) {
      parseError = e
      parsed = undefined
    }
  }
  if (parseError !== undefined && parsed === undefined) {
    errors.push({
      path: 'frontmatter',
      message:
        `YAML frontmatter failed to parse: ${displayText(errorMessage(parseError), 200)}. ` +
        (fileType !== 'agent'
          ? `At runtime this ${fileType} loads with empty metadata (all frontmatter fields silently dropped).`
          : scope === 'project'
            ? 'At runtime this agent does not load at all — with no frontmatter name it is treated as a co-located reference document and skipped.'
            : 'At runtime this agent loads with its name taken from the filename and every other frontmatter field silently dropped.'),
    })
    return { success: false, errors, warnings, filePath, fileType }
  }

  if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) {
    errors.push({
      path: 'frontmatter',
      message:
        'Frontmatter must be a YAML mapping (key: value pairs), got ' +
        `${Array.isArray(parsed) ? 'an array' : typeof parsed}.`,
    })
    return { success: false, errors, warnings, filePath, fileType }
  }

  const fm = (parsed ?? {}) as Record<string, unknown>

  // description: must be scalar. coerceDescriptionToString logs+drops arrays/objects at runtime.
  if (fm.description !== undefined) {
    const d = fm.description
    if (
      typeof d !== 'string' &&
      typeof d !== 'number' &&
      typeof d !== 'boolean' &&
      d !== null
    ) {
      errors.push({
        path: 'description',
        message:
          `description must be a string, got ${Array.isArray(d) ? 'array' : typeof d}. ` +
          `At runtime this value is dropped.`,
      })
    }
  } else if (!projectAgent || typeof fm.name === 'string') {
    warnings.push({
      path: 'description',
      message:
        `No description in frontmatter. A description helps users and Claude ` +
        `understand when to use this ${fileType}.`,
    })
  }

  // name: if present, must be a string (skills/commands use it as displayName;
  // plugin agents use it as the agentType stem — non-strings would stringify to garbage)
  if (
    fm.name !== undefined &&
    fm.name !== null &&
    typeof fm.name !== 'string'
  ) {
    errors.push({
      path: 'name',
      message: `name must be a string, got ${typeof fm.name}.`,
    })
  }

  // allowed-tools: string or array of strings
  const at = fm['allowed-tools']
  if (at !== undefined && at !== null) {
    if (typeof at !== 'string' && !Array.isArray(at)) {
      errors.push({
        path: 'allowed-tools',
        message: `allowed-tools must be a string or array of strings, got ${typeof at}.`,
      })
    } else if (Array.isArray(at) && Array.isArray(at) && at.some(t => typeof t !== 'string')) {
      errors.push({
        path: 'allowed-tools',
        message: 'allowed-tools array must contain only strings.',
      })
    }
  }

  if ((fileType === 'skill' || fileType === 'command') && fm.metadata != null && !isRecord(fm.metadata)) {
    warnings.push({
      path: 'metadata',
      message: `'metadata' must be a mapping (key: value pairs); got ${Array.isArray(fm.metadata) ? 'array' : typeof fm.metadata}. It is dropped at load time.`,
    })
  }

  if (fm.hooks != null && !isRecord(fm.hooks)) {
    warnings.push({
      path: 'hooks',
      message: `'hooks' must be an inline hooks event-map object; got ${Array.isArray(fm.hooks) ? 'array' : typeof fm.hooks}. File paths and arrays are ignored at load time.`,
    })
  }

  // shell: 'bash' | 'powershell' (controls !`cmd` block routing)
  const sh = fm.shell
  if ((fileType === 'skill' || fileType === 'command') && sh !== undefined && sh !== null) {
    if (typeof sh !== 'string') {
      errors.push({
        path: 'shell',
        message: `shell must be a string, got ${typeof sh}.`,
      })
    } else {
      // Normalize to match parseShellFrontmatter() runtime behavior —
      // `shell: PowerShell` should not fail validation but work at runtime.
      const normalized = sh.trim().toLowerCase()
      if (normalized !== 'bash' && normalized !== 'powershell') {
        errors.push({
          path: 'shell',
          message: `shell must be 'bash' or 'powershell', got '${displayText(sh, 64)}'.`,
        })
      }
    }
  }

  return { success: errors.length === 0, errors, warnings, filePath, fileType }
}

/**
 * Validate a plugin's hooks.json file. Unlike frontmatter, this one HARD-ERRORS
 * at runtime (pluginLoader uses .parse() not .safeParse()) — a bad hooks.json
 * breaks the whole plugin. Surfacing it here is essential.
 */
async function validateHooksJson(
  filePath: string,
  pluginRoot: string,
  foreignDeclarations?: readonly ModStateDeclaration[],
  namingModules?: string[],
): Promise<ValidationResult> {
  const unreadFile = (reason: string): ValidationResult => ({
    success: true,
    errors: [],
    warnings: [{
      path: 'directory',
      message: `${reason} — hooks are read without following symlinks and are capped at ${JSON_FILE_CAP} bytes. The plugin loader has neither limit and fails the whole plugin on bad hook config, so validate the real file separately.`,
    }],
    filePath,
    fileType: 'hooks',
    moduleReports: null,
  })
  let content: string
  try {
    const directory = await plainDirectory(pluginRoot, path.dirname(filePath))
    if (directory === 'refused') return unreadFile('The hooks directory is a link (a symlink or a Windows junction) and was not read')
    const stats = directory === 'ok' ? await lstat(filePath) : undefined
    if (stats === undefined) return { success: true, errors: [], warnings: [], filePath, fileType: 'hooks' }
    if (!stats.isFile()) return unreadFile('hooks.json is not a regular file (a symlink, a FIFO, a directory)')
    if (stats.size > JSON_FILE_CAP) return unreadFile('hooks.json is past the size cap and was not read')
    content = await readFile(filePath, { encoding: 'utf-8' })
  } catch (e: unknown) {
    const code = getErrnoCode(e)
    // ENOENT is fine — hooks are optional
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return {
        success: true,
        errors: [],
        warnings: [],
        filePath,
        fileType: 'hooks',
      }
    }
    return {
      success: false,
      errors: [
        { path: 'file', message: `Failed to read file: ${errorMessage(e)}` },
      ],
      warnings: [],
      filePath,
      fileType: 'hooks',
      moduleReports: null,
    }
  }

  let parsed: unknown
  try {
    parsed = jsonParse(content)
  } catch (e) {
    return {
      success: false,
      errors: [
        {
          path: 'json',
          message:
            `Invalid JSON syntax: ${errorMessage(e).replaceAll('\uFEFF', '')}. ` +
            `At runtime this breaks the entire plugin load.`,
        },
      ],
      warnings: [],
      filePath,
      fileType: 'hooks',
      moduleReports: null,
    }
  }

  if (declaresGuardOutsideHooks(parsed))
    return {
      success: false,
      errors: [{ path: 'hooks', message: `PreToolUse/PermissionRequest is declared at the top level, outside the "hooks" object — ${GUARD_REASON}` }],
      warnings: [],
      filePath,
      fileType: 'hooks',
      moduleReports: null,
    }
  const sanitized = parsed && typeof parsed === 'object' && 'hooks' in parsed ? sanitizePluginHooks(parsed.hooks) : { notes: [], unloadableGuards: [] }
  const runtimeNotes = sanitized.notes.map(note => ({ path: 'hooks', message: `${note} at runtime` }))
  if (sanitized.unloadableGuards.length > 0)
    return {
      success: false,
      errors: sanitized.unloadableGuards.map(guard => ({ path: 'hooks', message: `${guard} — ${GUARD_REASON}` })),
      warnings: runtimeNotes,
      filePath,
      fileType: 'hooks',
      moduleReports: null,
    }
  const result = PluginHooksSchema().safeParse(parsed)
  if (!result.success) {
    return {
      success: false,
      errors: formatZodErrors(result.error),
      warnings: runtimeNotes,
      filePath,
      fileType: 'hooks',
      moduleReports: null,
    }
  }

  const errors: ValidationError[] = []
  const warnings: ValidationWarning[] = [...runtimeNotes]
  const notes: string[] = []
  const scanned: NonNullable<ValidationResult['modules']> = []
  const moduleReports: NonNullable<ValidationResult['moduleReports']> = []
  const gatingHooks: NonNullable<ValidationResult['gatingHooks']> = []
  let unread = false
  // Official 2.1.329 names the plugin by its directory in a module's refusals and owns state by the manifest name.
  const directory = path.basename(pluginRoot)
  let owner = directory
  let declared: ModStateDeclaration[] = []
  try {
    const manifestPath = path.join(pluginRoot, '.claude-plugin', 'plugin.json')
    const manifest = jsonParse(stripBOM(await readFile(manifestPath, 'utf8'))) as Record<string, unknown>
    if (typeof manifest.name === 'string') owner = manifest.name
    declared = (await loadTypeContract(pluginRoot, typeof manifest.types === 'string' ? manifest.types : DEFAULT_TYPES_PATH)).state
  } catch {
    // Manifest validation reports unreadable or invalid contracts separately.
  }

  if (result.data.modules?.length) namingModules?.push(filePath)
  const trace = { tried: new Set<string>(), specifiers: [] as string[] }
  for (const modulePath of result.data.modules ?? []) {
    const resolved = path.join(path.dirname(filePath), modulePath)
    trace.tried.add(resolved)
    trace.specifiers.push(modulePath)
    try {
      const declaration = await loadModDeclaration({
        trace,
        readsEngineForm: true,
        name: directory,
        storageId: owner,
        pluginRoot,
        entrypoints: [resolved],
      })
      scanned.push({ path: path.relative(pluginRoot, resolved).split(path.sep).join('/'), calls: declaration.calls, events: declaration.events, ...(declaration.hosts && { hosts: declaration.hosts }) })
      moduleReports.push({
        module: modulePath,
        uses: {
          events: declaration.events,
          calls: declaration.calls,
          env: declaration.env ?? { reads: [], writes: [] },
          state: declaration.state ?? { reads: [], writes: [] },
          hosts: declaration.hosts ?? { named: [], unread: [] },
        },
        hooks: declaration.validation?.hooks ?? [],
        nextTo: declaration.nextTiers,
        telemetry: declaration.validation?.telemetry ?? [],
        clients: (declaration.clients ?? []).map(({ module }) => module),
        breaksPromptCache: false,
        nouns: { adds: [], addsUnlessThere: [], withholds: [], replaces: [] },
        shaders: [],
      })
      gatingHooks.push(...(declaration.validation?.gates ?? []).map(({ pattern, registration, hasCatch }) => ({ module: modulePath, pattern, hook: registration, hasCatch })))
      const form = declaration.validation?.engineForm
      const calls = [
        ...declaration.calls.map(call => {
          const via = declaration.validation?.helperCalls[call]
          return `$.${call}${via === undefined ? '' : ` (via ${via.join(', ')})`}`
        }),
        ...declaration.nextTiers.map(tier => `next.to:${tier}`),
      ]
      const registrations = declaration.validation?.registrations ?? declaration.events
      notes.push(
        ...noteLines(modulePath, 'hooks', registrations.length ? registrations : ['nothing']),
        ...(declaration.validation?.gates ?? []).map(({ registration, hasCatch }) => `${modulePath} gating hook ${hasCatch ? 'with' : 'without'} .catch: ${registration}`),
        ...noteLines(modulePath, 'calls', calls.length ? calls : ['nothing on $']),
        ...(declaration.events.includes('engine.create') && form?.isInForm !== false ? engineFormNotes(form, coreNouns).map(line => `${modulePath} ${line}`) : []),
      )
      if (form?.isInForm === false) {
        errors.push({
          path: `modules.${modulePath}`,
          message: `${path.relative(pluginRoot, form.file) || form.file}${form.at ?? ''}: this engine.create hook is outside its form: ${form.part}. ${engineFormSpelling}`,
        })
      } else if (form === undefined && declaration.validation?.engineSpelling) {
        errors.push({ path: `modules.${modulePath}`, message: `${directory}: ${declaration.validation.engineSpelling}` })
      }
      warnings.push(...(declaration.validation?.renderWarnings ?? []).map(message => ({ path: `modules.${modulePath}`, message })))
      notes.push(...(declaration.validation?.renderAdvice ?? []).map(advice => `${modulePath} advice: ${advice}`))
      // Official 2.1.329 lists env, then state, then each wasm file.
      if (declaration.env && (declaration.env.writes.length || declaration.env.reads.length)) {
        notes.push(
          ...noteLines(modulePath, 'env writes', declaration.env.writes.length ? declaration.env.writes : ['nothing']),
          ...noteLines(modulePath, 'env reads', declaration.env.reads.length ? declaration.env.reads : ['nothing']),
        )
      }
      if (declaration.events.some(event => event.startsWith('telemetry.')))
        notes.push(`${modulePath} hooks telemetry for: ${declaration.validation?.telemetry?.join(', ') || 'nothing'}`)
      if (declaration.validation?.telemetryRefusal)
        errors.push({ path: `modules.${modulePath}`, message: declaration.validation.telemetryRefusal })
      if (declaration.state && (declaration.state.writes.length || declaration.state.reads.length)) {
      for (const direction of ['writes', 'reads'] as const) {
        const references = declaration.state[direction].map(({ plugin, key }) => `${plugin}.${key}`)
        notes.push(...noteLines(modulePath, `state ${direction}`, references.length ? references : ['nothing']))
      }
      const state = validateModStateReferences({
        owner,
        references: declaration.state,
        declared,
        others: foreignDeclarations ? [...foreignDeclarations] : undefined,
      })
      errors.push(...state.problems.map(message => ({
        path: `modules.${modulePath}`,
        message,
      })))
      if (state.unchecked.length) {
        notes.push(
          `${modulePath} state of other plugins, not checked (run validate in a session with them enabled): ${state.unchecked.join(', ')}`,
        )
      }
      }
      // Each listed binary is read and compiled as $.wasm.compile would; one that fails is an error.
      for (const file of declaration.wasm?.files ?? []) {
        const fail = (message: string) => errors.push({ path: `modules.${modulePath}`, message })
        let bytes: Buffer
        try {
          bytes = Buffer.from(await readModWasmFile(pluginRoot, file.path, directory), 'base64')
        } catch (error) {
          fail(errorMessage(error))
          continue
        }
        let module: WebAssembly.Module
        try {
          module = await WebAssembly.compile(bytes)
        } catch (error) {
          fail(`${file.path}: ${errorMessage(error)}`)
          continue
        }
        const shared = modWasmSharedMemoryReason(bytes)
        if (shared) {
          fail(`${file.path}: ${directory}: $.wasm.compile: ${shared}`)
          continue
        }
        notes.push(
          `${modulePath} wasm ${file.path}: ${bytes.length} bytes, sha256 ${createHash('sha256').update(bytes).digest('hex')}`,
          `${modulePath} wasm ${file.path} imports: ${WebAssembly.Module.imports(module).map(entry => `${entry.module}.${entry.name} (${entry.kind})`).join(', ') || 'nothing'}`,
          `${modulePath} wasm ${file.path} exports: ${WebAssembly.Module.exports(module).map(entry => `${entry.name} (${entry.kind})`).join(', ') || 'nothing'}`,
        )
      }
      if (declaration.wasm?.isMadeAtRunTime) notes.push(`${modulePath} wasm: bytes made at run time`)
    } catch (error) {
      if (!moduleReports.some(report => report.module === modulePath)) unread = true
      errors.push({
        path: `modules.${modulePath}`,
        message: errorMessage(error),
      })
    }
  }
  // Official 2.1.329 checks every spelling a module names, then every file it tried to load, and lists the
  // errors of the later findings first.
  const listed = new Map<string, Map<string, Dirent[]> | null | undefined>()
  const findings = trace.specifiers.map(specifier => windowsAlias('modules', specifier))
  for (const file of [...trace.tried].sort()) findings.push(caseFinding(await walkCase(pluginRoot, listed, file, 'follow')))
  const reported = new Set<string>()
  for (const finding of findings) {
    if (finding === undefined) continue
    unread = true
    const key = foldName(JSON.stringify(finding))
    if (reported.has(key)) continue
    reported.add(key)
    errors.unshift(...finding.errors)
    warnings.push(...finding.warnings)
  }

  return {
    success: errors.length === 0,
    errors,
    warnings,
    ...(notes.length ? { notes } : {}),
    ...(scanned.length ? { modules: scanned } : {}),
    moduleReports: unread ? null : moduleReports,
    ...(gatingHooks.length ? { gatingHooks } : {}),
    filePath,
    fileType: 'hooks',
  }
}

/**
 * Recursively collect .md files under a directory. Uses withFileTypes to
 * avoid a stat per entry. Returns absolute paths so error messages stay
 * readable.
 */
type ComponentScope = 'plugin' | 'project'
type ComponentType = 'skill' | 'agent' | 'command'
const COMPONENT_DIRS: [string, ComponentType][] = [['skills', 'skill'], ['agents', 'agent'], ['commands', 'command']]
const NO_MANIFEST = 'NO_MANIFEST'
const LINKED_TARGET = 'LINKED_TARGET'

// Official 2.1.329 lists component files without following links, counting the links it skips.
async function listComponentFiles(dir: string, isSkillsDir: boolean): Promise<{ files: string[]; skippedSymlinks: number }> {
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (e: unknown) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT' || code === 'ENOTDIR') return { files: [], skippedSymlinks: 0 }
    throw e
  }
  let skippedSymlinks = entries.filter(entry => entry.isSymbolicLink()).length
  if (isSkillsDir) {
    return { files: entries.filter(entry => entry.isDirectory()).map(entry => path.join(dir, entry.name, 'SKILL.md')), skippedSymlinks }
  }
  const files: string[] = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = await listComponentFiles(full, false)
      files.push(...nested.files)
      skippedSymlinks += nested.skippedSymlinks
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      files.push(full)
    }
  }
  return { files, skippedSymlinks }
}

async function readComponentFile(file: string): Promise<{ kind: 'ok'; content: string } | { kind: 'absent' | 'refused' | 'too-large' }> {
  let stats: Stats
  try {
    stats = await lstat(file)
  } catch (e: unknown) {
    if (['ENOENT', 'ENOTDIR'].includes(getErrnoCode(e) ?? '')) return { kind: 'absent' }
    throw e
  }
  if (!stats.isFile()) return { kind: 'refused' }
  if (stats.size > JSON_FILE_CAP) return { kind: 'too-large' }
  return { kind: 'ok', content: await readFile(file, { encoding: 'utf-8' }) }
}

// Official 2.1.329 leaves modules null in --json for the warnings about links it did not follow, and [] for the rest.
function directoryWarning(filePath: string, fileType: ValidationResult['fileType'], message: string, link = true): ValidationResult {
  return { success: true, errors: [], warnings: [{ path: 'directory', message }], filePath, fileType, ...(link && { moduleReports: null }) }
}

async function componentDirectories(root: string) {
  const dirs = COMPONENT_DIRS.map(([name, type]) => [type, path.join(root, name)] as [ComponentType, string])
  const kinds = await Promise.all(dirs.map(([, dir]) => plainDirectory(root, dir)))
  return { dirs: dirs.filter((_, i) => kinds[i] === 'ok'), refused: dirs.filter((_, i) => kinds[i] === 'refused') }
}

async function validateComponents(
  { dirs, refused }: { dirs: [ComponentType, string][]; refused: [ComponentType, string][] },
  scope: ComponentScope,
): Promise<{ results: ValidationResult[]; scanned: number; skipped: number }> {
  const results: ValidationResult[] = []
  let scanned = 0
  let skipped = refused.length
  for (const [type, dir] of refused)
    results.push(directoryWarning(dir, type, scope === 'plugin'
      ? "This directory is a symlink, so the validator read nothing in it. An installed plugin loads it only if it points inside the plugin's installed folder, or, for a plugin read in place from a local marketplace folder, inside that folder; a project's .claude/skills plugin, only if it points inside the folder holding that .claude. Otherwise replace the link with a copy of the folder. To check its files, validate the folder it points to."
      : 'This directory is a symlink and nothing in it was read — component directories are read without following symlinks. A session loading this project does follow it, so validate the real directory separately.'))
  for (const [type, dir] of dirs) {
    const counted = scope === 'project' || type === 'skill'
    const listing = await listComponentFiles(dir, type === 'skill')
    const links = counted ? listing.skippedSymlinks : 0
    let notRegular = 0
    let tooLarge = 0
    for (const file of listing.files) {
      let read: Awaited<ReturnType<typeof readComponentFile>>
      try {
        read = await readComponentFile(file)
      } catch (e: unknown) {
        results.push({ success: false, errors: [{ path: 'file', message: `Failed to read: ${displayText(errorMessage(e), 200)}` }], warnings: [], filePath: file, fileType: type })
        continue
      }
      if (read.kind !== 'ok') {
        if (read.kind === 'refused' && counted) notRegular++
        else if (read.kind === 'too-large') tooLarge++
        continue
      }
      scanned++
      const result = validateComponentFile(file, read.content, type, scope)
      if (result.errors.length > 0 || result.warnings.length > 0) results.push(result)
    }
    skipped += links + notRegular + tooLarge
    const follow = scope === 'plugin'
      ? "A session started with --plugin-dir on this plugin follows a symlink here. An installed plugin follows one only if it points inside the plugin's installed folder, or, for a plugin read in place from a local marketplace folder, inside that folder; a project's .claude/skills plugin, only if it points inside the folder holding that .claude. To check what a symlink points to, validate that path."
      : 'A session loading this directory does follow them, so validate the real paths separately.'
    if (links > 0)
      results.push(directoryWarning(dir, type, `${links} ${plural(links, 'entry', 'entries')} here ${links === 1 ? 'is' : 'are'} ${links === 1 ? 'a symlink' : 'symlinks'} and ${links === 1 ? 'was' : 'were'} not read — components are read without following symlinks. ${follow}`))
    if (notRegular > 0)
      results.push(directoryWarning(dir, type, `${notRegular} ${plural(notRegular, 'component')} here ${notRegular === 1 ? 'was' : 'were'} not read — the path is not a regular file (a symlink, a FIFO, a directory). ${scope === 'plugin' ? 'A FIFO or a directory is never read. ' : ''}${follow}`, false))
    if (tooLarge > 0)
      results.push(directoryWarning(dir, type, `${tooLarge} ${plural(tooLarge, 'file')} here ${tooLarge === 1 ? 'is' : 'are'} larger than ${JSON_FILE_CAP} bytes and ${tooLarge === 1 ? 'was' : 'were'} not validated.`, false))
  }
  return { results, scanned, skipped }
}

async function realDirectory(dir: string): Promise<boolean> {
  return lstat(dir).then(stats => stats.isDirectory(), () => false)
}

// Official 2.1.329 reads a folder's top-level components only when a .claude-plugin directory or a skills tree marks it as a plugin checkout.
async function marksPluginCheckout(dir: string): Promise<boolean> {
  if ((await plainDirectory(dir, path.join(dir, '.claude-plugin'))) === 'ok') return true
  const skills = path.join(dir, 'skills')
  const kind = await plainDirectory(dir, skills)
  if (kind !== 'ok') return kind === 'refused'
  for (const file of (await listComponentFiles(skills, true)).files) {
    const found = await stat(file).then(() => true, (e: unknown) => !['ENOENT', 'ENOTDIR'].includes(getErrnoCode(e) ?? ''))
    if (found) return true
  }
  return false
}

/**
 * Validate the skills, agents and commands of a directory with no manifest, like official 2.1.329: a directory
 * named skills, agents or commands validates its own; a .claude directory the ones inside it; any other directory
 * the ones under its .claude, plus its top-level ones when it is a plugin checkout. Null when there is nothing to validate.
 */
export async function validateComponentsDirectory(target: string): Promise<{ components: boolean; results: ValidationResult[] } | null> {
  const dir = path.resolve(target)
  const own = COMPONENT_DIRS.find(([name]) => name === path.basename(dir))?.[1]
  if (own) {
    const why = path.basename(path.dirname(dir)) === '.claude' && !(await realDirectory(path.dirname(dir)))
      ? 'The enclosing .claude directory is a link (a symlink or a Windows junction).'
      : !(await realDirectory(dir)) ? 'This path is a link (a symlink or a Windows junction).' : undefined
    if (why)
      return { components: true, results: [{ success: false, errors: [{ path: 'directory', code: LINKED_TARGET, message: `${why} Component directories are read without following links, so nothing here was validated. Pass the real directory instead.` }], warnings: [], filePath: dir, fileType: own }] }
    const ownResults = (await validateComponents({ dirs: [[own, dir]], refused: [] }, 'project')).results
    return withFolderHooks(dir, ownResults)
  }
  const claudeDir = path.join(dir, '.claude')
  const isClaude = path.basename(dir) === '.claude'
  const [claudeKind, marked] = await Promise.all([plainDirectory(dir, claudeDir), isClaude ? false : marksPluginCheckout(dir)])
  const none = { dirs: [], refused: [] }
  const [top, project] = await Promise.all([
    validateComponents(isClaude || marked ? await componentDirectories(dir) : none, isClaude ? 'project' : 'plugin'),
    validateComponents(claudeKind === 'ok' ? await componentDirectories(claudeDir) : none, 'project'),
  ])
  const results = [...top.results, ...project.results]
  if (claudeKind === 'refused')
    results.push(directoryWarning(claudeDir, 'plugin', 'This directory is a link (a symlink or a Windows junction) and nothing in it was read — .claude is read without following links. A session loading this project does follow it, so validate the real directory separately.'))
  const components = top.scanned + project.scanned + top.skipped + project.skipped > 0 || results.length > 0 ? results : null
  return withFolderHooks(dir, components)
}

const PLUGIN_MANIFEST = path.join('.claude-plugin', 'plugin.json')
const MARKETPLACE_MANIFEST = path.join('.claude-plugin', 'marketplace.json')
const COMPONENT_FOLDERS = ['commands', 'skills', 'agents', 'hooks', 'themes', 'output-styles', 'monitors', 'workflows']
const PLUGIN_ENTRIES = ['.claude-plugin', ...COMPONENT_FOLDERS, 'SKILL.md', '.mcp.json', '.lsp.json']

async function probeFile(file: string): Promise<'there' | 'absent' | 'unsure'> {
  try {
    await (await open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0))).close()
    return 'there'
  } catch (e) {
    return ['ENOENT', 'ENOTDIR'].includes(getErrnoCode(e) ?? '') ? 'absent' : 'unsure'
  }
}

async function throughLink(root: string, relative: string): Promise<boolean> {
  let current = root
  let linked = false
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    const stats = await lstat(current).catch(() => undefined)
    if (!stats) return false
    linked ||= stats.isSymbolicLink()
  }
  return linked
}

// Official 2.1.329 reads hooks in a folder with no manifest and in the plugin folders it holds: the children of a
// collection, or every child when the folder's own plugin marker clashes by letter case.
async function hooksFolders(dir: string, listing: Map<string, Map<string, Dirent[]> | null | undefined>): Promise<string[]> {
  const children = (await readdir(dir).catch(() => [] as string[])).filter(name => !name.startsWith('.'))
  const probes = [PLUGIN_MANIFEST, MARKETPLACE_MANIFEST, ...children.map(child => path.join(child, PLUGIN_MANIFEST))]
  if ((await Promise.all(probes.map(probe => throughLink(dir, probe)))).some(Boolean)) return [dir, ...children.map(child => path.join(dir, child))]
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return [dir]
  }
  const marketRoot = entries.some(entry => entry.name === '.claude-plugin') &&
    (await probeFile(path.join(dir, PLUGIN_MANIFEST))) === 'absent' &&
    (await probeFile(path.join(dir, MARKETPLACE_MANIFEST))) === 'there'
  const considered = marketRoot ? entries.filter(entry => entry.name !== '.claude-plugin') : entries
  let names = considered.map(entry => entry.name).filter(name => PLUGIN_ENTRIES.includes(name))
  if (names.includes('.mcp.json') && await lstat(path.join(dir, '.mcp.json')).then(stats => stats.isFile() && stats.size === 0, (e: unknown) => isENOENT(e)))
    names = names.filter(name => name !== '.mcp.json')
  let marker = names.find(name => !COMPONENT_FOLDERS.includes(name))
  if (marker === undefined) {
    const kinds = await Promise.all(names.map(name => probeFile(path.join(dir, name, PLUGIN_MANIFEST))))
    marker = names.find((_, i) => kinds[i] === 'absent')
  }
  const found: string[] = []
  let everyChild = true
  if (marker !== undefined) {
    const walk = await walkCase(dir, listing, path.join(dir, marker, PLUGIN_MANIFEST), 'follow')
    everyChild = (walk.clash ?? walk.unsure) !== undefined
  } else {
    const folders = considered.filter(entry => entry.isDirectory() || entry.isSymbolicLink()).map(entry => entry.name).filter(name => !name.startsWith('.')).sort()
    const kinds = await Promise.all(folders.map(name => probeFile(path.join(dir, name, PLUGIN_MANIFEST))))
    found.push(...folders.filter((_, i) => kinds[i] !== 'absent'))
  }
  if (everyChild) {
    const top = await realpath(dir).catch(() => path.resolve(dir))
    for (const child of children) {
      const folder = path.join(dir, child)
      const own = await walkCase(folder, listing, path.join(folder, PLUGIN_MANIFEST), 'follow')
      const real = path.resolve(top, await realpath(folder).catch(() => child))
      const inside = real.startsWith(top + path.sep)
        ? await walkCase(dir, listing, path.join(dir, path.relative(top, real), PLUGIN_MANIFEST), 'follow')
        : own
      if ([inside, own].some(walk => walk.files.length > 0 || walk.unsure)) found.push(child)
    }
  }
  return [dir, ...found.map(child => path.join(dir, child))]
}

async function withFolderHooks(dir: string, components: ValidationResult[] | null): Promise<{ components: boolean; results: ValidationResult[] } | null> {
  const listing = new Map<string, Map<string, Dirent[]> | null | undefined>()
  const folders = await hooksFolders(dir, listing)
  for (const skills of [path.join(dir, '.claude', 'skills'), path.join(dir, 'skills'), ...(path.basename(dir) === 'skills' ? [dir] : [])]) {
    const walk = await walkCase(dir, listing, skills, 'stop')
    const read = [...((await plainDirectory(dir, skills)) === 'ok' ? [skills] : []), ...(walk.clash ? walk.folders : [])]
    const lists = await Promise.all(read.map(folder => readdir(folder, { withFileTypes: true }).catch(() => undefined)))
    if (walk.unsure || read.length === 0 || lists.includes(undefined)) folders.push(skills)
    for (const entry of lists.flatMap(list => list ?? [])) {
      if (entry.isFile()) continue
      const skill = path.join(skills, entry.name)
      const marker = path.join(skill, '.claude-plugin')
      const markerWalk = await walkCase(dir, listing, marker, 'stop')
      if (markerWalk.unsure || markerWalk.files.length + markerWalk.folders.length > 0 || (await plainDirectory(skills, marker)) !== 'absent') folders.push(skill)
    }
  }
  const results = [...(components ?? [])]
  for (const hooks of await validateFolderHooks(dir, folders, listing)) {
    const at = path.basename(hooks.filePath) === 'SKILL.md' ? path.dirname(hooks.filePath) : hooks.filePath
    // Official 2.1.329 folds a link warning on a folder it already validated as a component into that component.
    const shown = hooks.warnings[0]?.path === 'directory' && folders.includes(at)
      ? components?.find(result => [hooks.filePath, at, path.dirname(at)].includes(result.filePath))
      : undefined
    if (shown) shown.moduleReports = null
    else results.push(hooks)
  }
  return components || results.length > 0 ? { components: components !== null, results } : null
}

// Official 2.1.329 validates the hooks of each folder, comparing every name from the root by letter case.
async function validateFolderHooks(
  root: string,
  folders: string[],
  listing: Map<string, Map<string, Dirent[]> | null | undefined>,
): Promise<ValidationResult[]> {
  const results: ValidationResult[] = []
  for (const folder of [...new Set(folders)]) {
    const walk = await walkCase(root, listing, folder, 'stop')
    const kind = await plainDirectory(root, folder)
    const finding = caseFinding(walk, 'directory', false)
    if (finding)
      results.push({ success: finding.errors.length === 0, errors: finding.errors, warnings: finding.warnings, filePath: path.join(root, displayText(finding.at, 200)), fileType: 'hooks', moduleReports: null })
    if (kind === 'ok' || (walk.clash && !walk.unsure && kind !== 'refused'))
      results.push(...(await validatePluginHooks(folder, undefined, { root, listing })))
    else if (kind === 'refused')
      results.push(directoryWarning(folder, 'hooks', 'This path was not read for hooks files: it is or goes through a link (a symlink or a Windows junction), or could not be opened. The plugin loader can still take it as a plugin, so a hooks module there loads without being listed here. Validate the real directory separately.'))
  }
  const seen = new Set<string>()
  return results.filter(result => {
    const key = JSON.stringify([result.filePath, result.errors, result.warnings])
    return seen.has(key) ? false : (seen.add(key), true)
  })
}

/**
 * Validate the content files inside a plugin directory — skills, agents,
 * commands, and hooks.json. Scans the default component directories (the
 * manifest can declare custom paths but the default layout covers the vast
 * majority of plugins; this is a linter, not a loader).
 *
 * Returns one ValidationResult per file that has errors, warnings or author
 * notes. Files with no diagnostics are omitted.
 */
// Official 2.1.329 splits a note so each line holds at most 700 characters after its label.
type CaseWalk = {
  files: string[]
  folders: string[]
  clash?: { at: string; others: string[] }
  unsure?: { at: string; why: 'link' | 'unlisted' }
}
type CaseFinding = { at: string; errors: ValidationError[]; warnings: ValidationWarning[] }

const foldName = (name: string) =>
  name.replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, '').replace(/\u1e9e/g, '\xDF').normalize('NFD').toUpperCase().toLowerCase()

// Official 2.1.329 walks each file hooks code loads from the plugin root, comparing every name on the way by
// letter case and Unicode form, so a path macOS or Windows would open differently from Linux is reported.
const pathParts = path.sep === '\\' ? /[\\/]+/ : /\/+/

async function walkCase(
  root: string,
  listed: Map<string, Map<string, Dirent[]> | null | undefined>,
  target: string,
  mode: 'stop' | 'follow',
): Promise<CaseWalk> {
  const top = await realpath(root).catch(() => path.resolve(root))
  const walk: CaseWalk = { files: [], folders: [] }
  const queue = [{ dir: top, ahead: path.relative(root, target).split(pathParts).filter(Boolean) }]
  const seen = new Set<string>()
  let links = 0
  let followed: string | undefined
  for (let step = queue.pop(); step !== undefined; step = queue.pop()) {
    const { dir } = step
    const key = `${links}:${step.ahead.length}:${dir}`
    if (seen.has(key)) continue
    if (seen.add(key).size > 4096) {
      walk.unsure ??= { at: followed ?? '', why: 'link' }
      break
    }
    const [next, ...rest] = step.ahead
    if (next === '..') {
      if (dir !== top) queue.push({ dir: path.dirname(dir), ahead: rest })
      else if (followed !== undefined) walk.unsure ??= { at: followed, why: 'link' }
      continue
    }
    if (!listed.has(dir))
      listed.set(dir, await readdir(dir, { withFileTypes: true }).then(
        entries => {
          const byName = new Map<string, Dirent[]>()
          for (const entry of entries) byName.set(foldName(entry.name), [...(byName.get(foldName(entry.name)) ?? []), entry])
          return byName
        },
        error => (['ENOENT', 'ENOTDIR'].includes(getErrnoCode(error) ?? '') ? null : undefined),
      ))
    const listing = listed.get(dir)
    const at = path.relative(top, dir)
    if (listing === undefined && (next !== undefined || walk.clash)) {
      walk.unsure ??= { at, why: 'unlisted' }
      continue
    }
    if (next === undefined) {
      walk[listing === null ? 'files' : 'folders'].push(dir)
      continue
    }
    const spelled = path.join(at, next)
    const matches = listing?.get(foldName(next)) ?? []
    const others = matches.map(entry => entry.name).filter(name => name !== next).sort()
    if (others.length > 0) walk.clash ??= { at: spelled, others }
    for (const entry of matches) {
      const entryPath = path.join(dir, entry.name)
      const link = await readlink(entryPath).catch(() => undefined)
      if (link === undefined && !entry.isSymbolicLink()) queue.push({ dir: entryPath, ahead: rest })
      else if (link === undefined || walk.clash !== undefined || (mode === 'follow' && (path.isAbsolute(link) || ++links > 32)))
        walk.unsure ??= { at: spelled, why: 'link' }
      else if (mode === 'follow') {
        followed = spelled
        queue.push({ dir, ahead: [...link.split(pathParts).filter(part => part !== '' && part !== '.'), ...rest] })
      }
    }
  }
  return walk
}

function caseFinding(
  walk: CaseWalk,
  warningPath = 'modules',
  reportClash = walk.files.length > 0 || walk.unsure !== undefined,
): CaseFinding | undefined {
  const finding = walk.clash !== undefined && reportClash ? walk.clash : walk.unsure
  if (finding === undefined) return undefined
  const at = displayText(finding.at, 200) || '.'
  if ('why' in finding) {
    const where = finding.why === 'link' ? `${at} is a link that was not followed to its end` : `The directory ${at} could not be listed`
    return {
      at: finding.at,
      errors: [],
      warnings: [{ path: warningPath, message: `${where}, so names on the way were not compared by letter case. On macOS or Windows hooks code there can load without being listed here.` }],
    }
  }
  const [spelled, ...others] = [path.basename(finding.at), ...finding.others].map(
    name => `"${displayText(JSON.stringify(name).slice(1, -1).replace(/[^\x20-\x7e]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`), 100)}"`,
  )
  return {
    at: finding.at,
    errors: [{ path: at, message: `${others.join(', ')} and ${spelled} differ only by letter case or Unicode form. macOS or Windows can open one for the other and Linux does not, so hooks can load that are not listed here. Rename so that ${spelled} is the one spelling, or the names are unalike.` }],
    warnings: [],
  }
}

function windowsAlias(field: string, spelled: string): CaseFinding | undefined {
  if (!/[\\:]|~\d|(^|\/)(?!\.\.?(\/|$))[^/]*[. ](\/|$)/.test(spelled)) return undefined
  return {
    at: spelled,
    errors: [{ path: `${field}.${displayText(spelled, 200)}`, message: 'Windows can open this path as another file, so hooks can load that are not listed here. Spell it without a backslash, a colon, a name ending in a dot or a space, or a short name such as NAME~1.' }],
    warnings: [],
  }
}

function noteLines(modulePath: string, label: string, items: readonly string[]): string[] {
  const limit = 700 - label.length
  const lines: string[] = []
  for (const item of items) {
    const last = lines.at(-1)
    if (last === undefined || last.length + item.length + 2 > limit) lines.push(item)
    else lines[lines.length - 1] = `${last}, ${item}`
  }
  return lines.map(line => `${modulePath} ${label}: ${line}`)
}

export async function validatePluginContents(
  pluginDir: string,
  foreignDeclarations?: readonly ModStateDeclaration[],
): Promise<ValidationResult[]> {
  const results = (await validateComponents(await componentDirectories(pluginDir), 'plugin')).results
  results.push(...(await validatePluginHooks(pluginDir, foreignDeclarations)))
  results.push(...(await validateMcpServerFiles(pluginDir)))
  return results
}

/** The hooks files of a plugin folder, validated like official 2.1.329. */
async function validatePluginHooks(
  pluginDir: string,
  foreignDeclarations?: readonly ModStateDeclaration[],
  context?: { root: string; listing: Map<string, Map<string, Dirent[]> | null | undefined> },
): Promise<ValidationResult[]> {
  const results: ValidationResult[] = []
  // Official 2.1.329 validates hooks/hooks.json and each hooks file plugin.json names inside the plugin. It compares
  // the plugin.json path by letter case and reads plugin.json without following links before taking that list.
  const hooksFiles = [path.join(pluginDir, 'hooks', 'hooks.json')]
  const caseListing = context?.listing ?? new Map<string, Map<string, Dirent[]> | null | undefined>()
  const caseRoot = context?.root ?? pluginDir
  const manifestDir = path.join(pluginDir, '.claude-plugin')
  const manifestPath = path.join(manifestDir, 'plugin.json')
  const manifestWalk = await walkCase(caseRoot, caseListing, manifestPath, 'stop')
  const clashAt = manifestWalk.clash?.at ?? ''
  const manifestFinding = caseFinding(
    manifestWalk,
    'directory',
    [clashAt, path.dirname(clashAt)].some(at => foldName(path.basename(at)) === '.claude-plugin') || manifestWalk.unsure !== undefined,
  )
  if (manifestFinding) {
    results.push({
      success: manifestFinding.errors.length === 0,
      errors: manifestFinding.errors,
      warnings: manifestFinding.warnings,
      filePath: path.join(caseRoot, displayText(manifestFinding.at, 200)),
      fileType: 'hooks',
      moduleReports: null,
    })
  }
  let listed: unknown
  if (!manifestFinding?.errors.length) {
    let manifest: string | null | undefined
    try {
      if ((await plainDirectory(pluginDir, manifestDir)) !== 'refused') {
        const stats = await lstat(manifestPath)
        if (stats.isFile() && stats.size <= JSON_FILE_CAP) manifest = await readFile(manifestPath, 'utf-8')
      }
    } catch (e) {
      if (['ENOENT', 'ENOTDIR'].includes(getErrnoCode(e) ?? '')) manifest = null
    }
    if (manifest === undefined) {
      results.push({
        success: true,
        errors: [],
        warnings: [{
          path: 'directory',
          message: `plugin.json was not read for the hooks files it names: it is a link (a symlink or a Windows junction) or in a linked directory, is not a regular file, could not be opened, or is over ${JSON_FILE_CAP} bytes. The plugin loader can still read it, so a hooks module named through it loads without being listed here. Validate a copy of the plugin that holds the real file.`,
        }],
        filePath: manifestPath,
        fileType: 'hooks',
        moduleReports: null,
      })
    } else if (manifest !== null) {
      try {
        const parsed = jsonParse(stripBOM(manifest))
        if (isRecord(parsed)) listed = parsed.hooks
      } catch {
        // The manifest's own result reports an unparseable plugin.json.
      }
    }
  }
  for (const entry of Array.isArray(listed) ? listed : [listed]) {
    if (typeof entry !== 'string') continue
    const alias = windowsAlias('hooks', entry)
    if (alias) {
      results.push({ success: false, errors: alias.errors, warnings: [], filePath: path.join(pluginDir, displayText(entry, 128)), fileType: 'hooks', moduleReports: null })
      continue
    }
    const resolved = path.resolve(pluginDir, entry)
    const rootPrefix = path.resolve(pluginDir) + path.sep
    if (!resolved.startsWith(rootPrefix) && foldName(resolved).startsWith(foldName(rootPrefix))) {
      // The path leaves the plugin only by spelling a folder on the way with other letter case.
      const rootParts = rootPrefix.split(path.sep)
      const parts = resolved.split(path.sep)
      const index = rootParts.findIndex((part, i) => part !== parts[i])
      const finding = caseFinding({ files: [], folders: [], clash: { at: rootParts[index] ?? '', others: parts.slice(index, index + 1) } }, 'directory', true)!
      results.push({
        success: false,
        errors: finding.errors,
        warnings: [],
        filePath: path.join(rootParts.slice(0, index).join(path.sep) + path.sep, displayText(finding.at, 200)),
        fileType: 'hooks',
        moduleReports: null,
      })
      continue
    }
    const relative = path.relative(pluginDir, resolved)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue
    if (!hooksFiles.some(file => path.resolve(file) === resolved)) hooksFiles.push(resolved)
  }
  const namingModules: string[] = []
  for (const hooksFile of hooksFiles) {
    // Official 2.1.329 compares each name on the way to a hooks file by letter case and skips the file on a clash.
    const finding = caseFinding(await walkCase(caseRoot, caseListing, hooksFile, 'stop'), 'directory')
    if (finding) {
      results.push({
        success: finding.errors.length === 0,
        errors: finding.errors,
        warnings: finding.warnings,
        filePath: path.join(caseRoot, displayText(finding.at, 200)),
        fileType: 'hooks',
        moduleReports: null,
      })
      if (finding.errors.length > 0) continue
    }
    const hooksResult = await validateHooksJson(hooksFile, pluginDir, foreignDeclarations, namingModules)
    if (
      hooksResult.errors.length > 0 ||
      hooksResult.warnings.length > 0 ||
      hooksResult.notes?.length
    ) {
      results.push(hooksResult)
    }
  }
  if (namingModules.length > 1) {
    results.push({
      success: false,
      errors: [{
        path: 'modules',
        message: `The plugin names one hooks module per plugin, but ${namingModules.map(file => path.relative(pluginDir, file)).join(' and ')} each name one; the loader refuses both`,
      }],
      warnings: [],
      filePath: namingModules[1]!,
      fileType: 'hooks',
    })
  }

  return results
}

const JSON_FILE_CAP = 1048576
const MCP_FILES_READ = 16
const MCP_SERVER_TYPES = new Set(['stdio', 'http', 'streamable-http', 'sse', 'ws', 'sdk', 'sse-ide', 'ws-ide', 'claudeai-proxy'])
const USER_CONFIG_REFERENCE = /\$\{user_config\.([^}$]+)\}/g
const VARIABLE_REFERENCE = /\$\{[^}$]+\}/
const CREDENTIAL_VALUES = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[opsur]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /(?:^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/,
]
const CREDENTIAL_HEADER = /authorization|api[-_]?key|token|secret|password|credential/i
const PLACEHOLDER_VALUE = /your[-_ ]|replace|example|changeme|placeholder|dummy|redacted|xxx|[<>]|\*\*\*/i
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function jsonKind(value: unknown): string {
  return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
}

function isRemoteMcpType(type: unknown): boolean {
  return typeof type === 'string' && REMOTE_MCP_TYPES.has(type)
}

function entropy(value: string): number {
  const counts = new Map<string, number>()
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1)
  let bits = 0
  for (const count of counts.values()) {
    const share = count / value.length
    bits -= share * Math.log2(share)
  }
  return bits
}

function looksLikeCredential(header: string, value: string): boolean {
  if (value.length > 8192 || VARIABLE_REFERENCE.test(value) || PLACEHOLDER_VALUE.test(value)) return false
  const trimmed = value.trim()
  if (CREDENTIAL_VALUES.some(pattern => pattern.test(trimmed))) return true
  if (!CREDENTIAL_HEADER.test(header)) return false
  const token = trimmed.match(/^(?:Bearer|Basic|Token|Bot)\s+(\S+)$/i)?.[1] ?? trimmed
  return token.length >= 20 && !/\s/.test(token) && entropy(token) >= 3
}

function cleartextUrlWarning(url: string): string | undefined {
  const parse = (fill: string) => URL.parse(url.replace(/\$\{[^}$]+\}/g, fill)) ?? undefined
  const a = parse('probe-a.invalid') ?? parse('1')
  const b = parse('probe-b.invalid') ?? parse('2')
  if (!a || !b || a.hostname !== b.hostname) return undefined
  const scheme = a.protocol === 'http:' ? 'http' : a.protocol === 'ws:' ? 'ws' : undefined
  if (scheme === undefined || LOOPBACK_HOSTS.has(a.hostname) || a.hostname.endsWith('.localhost')) return undefined
  return `url uses ${scheme}:// to a non-loopback host — requests, headers and any credentials travel in cleartext. Use ${scheme === 'http' ? 'https' : 'wss'}://; plugin directories may reject insecure remote server urls.`
}

// The string fields of a server the loader substitutes ${user_config.*} into (official 2.1.329's Lo).
function substitutedFields(server: Record<string, unknown>): { field: string; value: string }[] {
  const fields: { field: string; value: string }[] = []
  const names: string[] = []
  let map: string | undefined
  if (server.type === undefined || server.type === 'stdio') {
    names.push('command')
    map = 'env'
    if (Array.isArray(server.args)) {
      server.args.forEach((value, i) => {
        if (typeof value === 'string') fields.push({ field: `args[${i}]`, value })
      })
    }
  } else if (isRemoteMcpType(server.type)) {
    names.push('url', 'headersHelper')
    map = 'headers'
  }
  for (const name of names) {
    const value = server[name]
    if (typeof value === 'string') fields.push({ field: name, value })
  }
  const values = map === undefined ? undefined : server[map]
  if (map !== undefined && isRecord(values)) {
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === 'string') fields.push({ field: `${map}.${key}`, value })
    }
  }
  return fields
}

function checkMcpServer(
  field: string,
  server: Record<string, unknown>,
  options: ReadonlySet<string> | null,
): { errors: ValidationError[]; warnings: ValidationWarning[] } {
  const errors: ValidationError[] = []
  const warnings: ValidationWarning[] = []
  checkNetwork(server.network, `${field}.network`, warnings, server.type)
  for (const { field: name, value } of substitutedFields(server)) {
    const keys = new Set([...value.matchAll(USER_CONFIG_REFERENCE)].map(match => match[1]))
    if (keys.size === 0) continue
    const at = `${field}.${name}`
    if (name === 'headersHelper') {
      errors.push({
        path: at,
        message:
          'headersHelper references ${user_config.*}. Options are never substituted into headersHelper: the plugin loader refuses the server when the plugin declares any options (the value would be spliced into a shell command), and otherwise the literal text reaches the shell. Read the value inside the helper script instead (for example from a variable set in the server\'s "env" block).',
      })
      continue
    }
    if (options === null) continue
    for (const key of keys) {
      if (key !== undefined && !options.has(key)) {
        errors.push({
          path: at,
          message: `references \${user_config.${key}}, which plugin.json does not declare under "userConfig" (or in this server's "channels" entry), so on a fresh install it cannot resolve: the loader drops the server or passes the literal text through. Declare the option or fix the key.`,
        })
      }
    }
  }
  if (isRemoteMcpType(server.type) && typeof server.url === 'string') {
    if (server.url.trim() === '') {
      if (typeof server.directory === 'string' && server.directory !== '') {
        warnings.push({
          path: `${field}.directory`,
          message:
            '"directory" is set but url is empty. The key names a directory entry and counts only when this server\'s url is that entry\'s url, so plugin directories may reject this plugin. Set url to that entry\'s url, or remove the "directory" key.',
        })
      }
    } else if (!VARIABLE_REFERENCE.test(server.url) && !URL.canParse(server.url)) {
      errors.push({
        path: `${field}.url`,
        message:
          'url is not a valid absolute URL (for example "https://host/path"). The plugin loader marks this server as invalid config and it never connects.',
      })
    } else {
      const warning = cleartextUrlWarning(server.url)
      if (warning) warnings.push({ path: `${field}.url`, message: warning })
    }
  }
  if (isRemoteMcpType(server.type) && isRecord(server.headers)) {
    for (const [header, value] of Object.entries(server.headers)) {
      if (typeof value === 'string' && looksLikeCredential(header, value)) {
        warnings.push({
          path: `${field}.headers.${header}`,
          message:
            'header value looks like a literal credential. Everything shipped in a plugin is readable by everyone who installs it; reference a sensitive userConfig option (${user_config.KEY}) or an environment variable (${VAR}) instead of committing the value.',
        })
      }
    }
  }
  return { errors, warnings }
}

// Why a server entry fails the loader's schema, against the schema of the type it names.
function mcpServerSchemaErrors(field: string, server: unknown, unionError: z.ZodError): ValidationError[] {
  if (!isRecord(server)) {
    return [{ path: field, message: `server config must be an object (got ${jsonKind(server)}). The plugin loader silently drops this server at load.` }]
  }
  const type = server.type
  if (type === undefined && !('command' in server) && 'url' in server) {
    return [{
      path: `${field}.type`,
      message:
        'server has a "url" but no "type". Remote servers must set "type" to "http" (or "sse" / "ws"); without it the entry is parsed as a stdio server, fails for lacking "command", and is silently dropped at load.',
    }]
  }
  if (type !== undefined && (typeof type !== 'string' || !MCP_SERVER_TYPES.has(type))) {
    const named = typeof type === 'string' ? `"${type}"` : jsonKind(type)
    return [{
      path: `${field}.type`,
      message: `unknown server type ${named} — expected "stdio" (or no type) for a local command, or "http", "sse", "ws" for a remote server. The plugin loader silently drops this server at load.`,
    }]
  }
  const schema = type === undefined || type === 'stdio'
    ? McpStdioServerConfigSchema()
    : type === 'http' || type === 'streamable-http'
      ? McpHTTPServerConfigSchema()
      : type === 'sse'
        ? McpSSEServerConfigSchema()
        : type === 'ws'
          ? McpWebSocketServerConfigSchema()
          : undefined
  const parsed = schema?.safeParse(server)
  if (!parsed) {
    return [{
      path: field,
      message: `is not a valid "${String(type)}" server config (${unionError.issues[0]?.message ?? 'invalid'}). The plugin loader silently drops this server at load.`,
    }]
  }
  return formatZodErrors(parsed.success ? unionError : parsed.error).map(error => ({
    ...error,
    path: error.path === 'root' ? field : `${field}.${error.path}`,
    message: `${error.message}. The plugin loader silently drops this server at load.`,
  }))
}

function unreadMcpFile(filePath: string, message: string): ValidationResult {
  return { success: true, errors: [], warnings: [{ path: 'directory', message }], filePath, fileType: 'mcp' }
}

async function validateMcpServerFile(
  filePath: string,
  shownPath: string,
  optionsFor: (server: string) => ReadonlySet<string> | null,
): Promise<ValidationResult | null> {
  const unread = (reason: string) => unreadMcpFile(
    shownPath,
    `${reason} — MCP server files are read without following symlinks and are capped at ${JSON_FILE_CAP} bytes. The plugin loader has neither limit, so validate the real file separately.`,
  )
  let content: string
  try {
    const stats = await lstat(filePath)
    if (!stats.isFile()) return unread('The file is not a regular file (a symlink, a FIFO, a directory) and was not read')
    if (stats.size > JSON_FILE_CAP) return unread('The file is past the size cap and was not read')
    content = await readFile(filePath, 'utf-8')
  } catch (e) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    return { success: false, errors: [{ path: 'file', message: `Failed to read file: ${errorMessage(e)}` }], warnings: [], filePath: shownPath, fileType: 'mcp' }
  }
  let parsed: unknown
  try {
    parsed = jsonParse(content)
  } catch (e) {
    const reason = content.startsWith('\uFEFF')
      ? 'the file starts with a UTF-8 byte-order mark (BOM), which this file (unlike plugin.json) must not have — re-save it as UTF-8 without BOM'
      : errorMessage(e)
    return {
      success: false,
      errors: [{ path: 'json', message: `Invalid JSON syntax: ${reason}. The plugin loader logs this at debug level and loads no servers from the file.` }],
      warnings: [],
      filePath: shownPath,
      fileType: 'mcp',
    }
  }
  const errors: ValidationError[] = []
  const warnings: ValidationWarning[] = []
  const wrapped = isRecord(parsed) && Boolean(parsed.mcpServers)
  const servers = wrapped ? (parsed as Record<string, unknown>).mcpServers : parsed
  const at = wrapped ? 'mcpServers' : 'root'
  let entries: [string, unknown][]
  if (isRecord(servers)) {
    entries = Object.entries(servers)
  } else if (Array.isArray(servers)) {
    entries = servers.map((server, i) => [String(i), server])
    if (servers.length > 0) {
      warnings.push({
        path: at,
        message:
          'is an array; the plugin loader keys its servers by array index ("0", "1", ...), and review tooling has misread this shape as \'no servers\'. Use an object keyed by server name.',
      })
    }
  } else {
    return {
      success: false,
      errors: [{ path: at, message: `must be an object mapping server names to server configs (got ${jsonKind(servers)}). No servers load from this file.` }],
      warnings: [],
      filePath: shownPath,
      fileType: 'mcp',
    }
  }
  for (const [name, server] of entries) {
    const field = wrapped ? `mcpServers.${name}` : name
    const result = McpServerConfigSchema().safeParse(server)
    if (!result.success) {
      errors.push(...mcpServerSchemaErrors(field, server, result.error))
      continue
    }
    const type = result.data.type
    if (type === 'sdk' || type === 'sse-ide' || type === 'ws-ide') {
      errors.push({
        path: `${field}.type`,
        message: `type "${type}" servers are registered by the host application at runtime and cannot be declared by a plugin. The plugin loader drops this server at load.`,
      })
      continue
    }
    if (type === 'claudeai-proxy') {
      errors.push({
        path: `${field}.type`,
        message:
          'type "claudeai-proxy" is used only by claude.ai connectors and cannot be declared by a plugin — declare the server with type "http" instead. The plugin loader drops this server at load.',
      })
      continue
    }
    const checked = checkMcpServer(field, server as Record<string, unknown>, optionsFor(name))
    errors.push(...checked.errors)
    warnings.push(...checked.warnings)
  }
  return { success: errors.length === 0, errors, warnings, filePath: shownPath, fileType: 'mcp' }
}

// Whether every directory from the plugin root down to `dir` is a real directory, not a link.
async function plainDirectory(root: string, dir: string): Promise<'ok' | 'refused' | 'absent'> {
  let current = root
  for (const part of path.relative(root, dir).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    try {
      const stats = await lstat(current)
      if (stats.isSymbolicLink()) return 'refused'
      if (!stats.isDirectory()) return 'absent'
    } catch {
      return 'absent'
    }
  }
  return 'ok'
}

// The userConfig keys a server's ${user_config.*} may name: the plugin's, plus its channel's.
function userConfigOptions(manifest: Record<string, unknown>): (server: string) => ReadonlySet<string> {
  const options = new Set(isRecord(manifest.userConfig) ? Object.keys(manifest.userConfig) : [])
  const channels = new Map<string, Set<string>>()
  if (Array.isArray(manifest.channels)) {
    for (const channel of manifest.channels) {
      if (isRecord(channel) && typeof channel.server === 'string' && !channels.has(channel.server)) {
        channels.set(channel.server, new Set(isRecord(channel.userConfig) ? Object.keys(channel.userConfig) : []))
      }
    }
  }
  return server => {
    const own = channels.get(server)
    return own === undefined ? options : new Set([...options, ...own])
  }
}

/**
 * Validate the plugin's .mcp.json and the MCP server files plugin.json names, as official
 * 2.1.329 does. Returns the files with errors or warnings.
 */
async function validateMcpServerFiles(pluginDir: string): Promise<ValidationResult[]> {
  const manifestPath = path.join(pluginDir, '.claude-plugin', 'plugin.json')
  let manifest: Record<string, unknown> | undefined
  try {
    const parsed = jsonParse(stripBOM(await readFile(manifestPath, 'utf-8')))
    if (isRecord(parsed)) manifest = parsed
  } catch {
    // The manifest's own result reports an unreadable plugin.json.
  }
  const options = manifest ? userConfigOptions(manifest) : undefined
  const optionsFor = (server: string) => options ? options(server) : null
  const results: ValidationResult[] = []
  const defaultFile = path.join(pluginDir, '.mcp.json')
  const first = await validateMcpServerFile(defaultFile, defaultFile, optionsFor)
  if (first) results.push(first)
  const seen = new Set([path.resolve(defaultFile)])
  const listed = manifest?.mcpServers === undefined ? [] : Array.isArray(manifest.mcpServers) ? manifest.mcpServers : [manifest.mcpServers]
  let budget = MCP_FILES_READ
  let skipped = 0
  for (const entry of listed) {
    if (typeof entry !== 'string' || !entry.startsWith('./') || !entry.endsWith('.json') || entry.includes('..')) continue
    const filePath = path.join(pluginDir, entry)
    const resolved = path.resolve(filePath)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    if (budget <= 0) {
      skipped++
      continue
    }
    budget--
    const directory = await plainDirectory(pluginDir, path.dirname(filePath))
    if (directory === 'refused') {
      results.push(unreadMcpFile(
        filePath,
        'A directory on the way to this MCP servers file is a link (a symlink or a Windows junction) or escapes the plugin, and the file was not read — the plugin loader follows it, so validate the real file separately.',
      ))
      continue
    }
    if (directory !== 'ok') continue
    const result = await validateMcpServerFile(filePath, filePath, optionsFor)
    if (result) results.push(result)
  }
  if (skipped > 0) {
    results.push(unreadMcpFile(
      manifestPath,
      `plugin.json names more than ${MCP_FILES_READ} MCP server files; ${skipped} ${plural(skipped, 'file')} past that limit were not examined. The plugin loader reads them all, so validate those files separately.`,
    ))
  }
  return results.filter(result => result.errors.length > 0 || result.warnings.length > 0)
}

/**
 * Validate a manifest file or directory (auto-detects type)
 */
export async function validateManifest(
  filePath: string,
): Promise<ValidationResult> {
  const absolutePath = path.resolve(filePath)

  // Stat path to check if it's a directory — handle ENOENT inline
  let stats: Stats | null = null
  try {
    stats = await stat(absolutePath)
  } catch (e: unknown) {
    if (!isENOENT(e)) {
      throw e
    }
  }

  if (stats?.isDirectory()) {
    // Look for manifest files in .claude-plugin directory
    // Prefer marketplace.json over plugin.json
    const marketplacePath = path.join(
      absolutePath,
      '.claude-plugin',
      'marketplace.json',
    )
    const marketplaceResult = await validateMarketplaceManifest(marketplacePath)
    // Only fall through if the marketplace file was not found (ENOENT)
    if (marketplaceResult.errors[0]?.code !== 'ENOENT') {
      return marketplaceResult
    }

    const pluginPath = path.join(absolutePath, '.claude-plugin', 'plugin.json')
    const pluginResult = await validatePluginManifest(pluginPath)
    if (pluginResult.errors[0]?.code !== 'ENOENT') {
      return pluginResult
    }

    return {
      success: false,
      errors: [
        {
          path: 'directory',
          code: NO_MANIFEST,
          message: `No manifest found in directory. Expected .claude-plugin/marketplace.json or .claude-plugin/plugin.json`,
        },
      ],
      warnings: [],
      filePath: absolutePath,
      fileType: 'plugin',
    }
  }

  const manifestType = detectManifestType(filePath)

  switch (manifestType) {
    case 'plugin':
      return validatePluginManifest(filePath)
    case 'marketplace':
      return validateMarketplaceManifest(filePath)
    case 'unknown': {
      // Try to parse and guess based on content
      try {
        const content = await readFile(absolutePath, { encoding: 'utf-8' })
        const parsed = jsonParse(stripBOM(content)) as Record<string, unknown>

        // Heuristic: if it has a "plugins" array, it's probably a marketplace
        if (Array.isArray(parsed.plugins)) {
          return validateMarketplaceManifest(filePath)
        }
      } catch (e: unknown) {
        const code = getErrnoCode(e)
        if (code === 'ENOENT') {
          return {
            success: false,
            errors: [
              {
                path: 'file',
                message: `File not found: ${absolutePath}`,
              },
            ],
            warnings: [],
            filePath: absolutePath,
            fileType: 'plugin', // Default to plugin for error reporting
          }
        }
        // Fall through to default validation for other errors (e.g., JSON parse)
      }

      // Default: validate as plugin manifest
      return validatePluginManifest(filePath)
    }
  }
}
