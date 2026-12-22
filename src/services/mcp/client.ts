import { feature } from 'bun:bundle'
import { prepareChannelTransport } from './channelCapabilities.js'
import type {
  Base64ImageSource,
  ContentBlockParam,
  MessageParam,
} from '@anthropic-ai/sdk/resources/index.mjs'
import {
  Client,
  SSEClientTransport,
  type SSEClientTransportOptions,
  StreamableHTTPClientTransport,
  type StreamableHTTPClientTransportOptions,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  SseError,
  createFetchWithInit,
  type FetchLike,
  type Transport,
  type ElicitRequestURLParams,
  type ElicitResult,
  type JSONRPCMessage,
  type ListPromptsResult,
  type ListResourcesResult,
  type ListToolsResult,
  ProtocolError,
  ProtocolErrorCode,
  type PromptMessage,
  type VersionNegotiationOptions,
  type ResourceLink,
  UnauthorizedError,
} from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import {
  CallToolResultSchema,
  CancelTaskResultSchema,
  CreateTaskResultSchema,
  GetTaskResultSchema,
  JSONRPCMessageSchema,
} from '@modelcontextprotocol/core'
import { z } from 'zod/v4'
import { parseNumericEnvVar } from '../../utils/envValidation.js'
import mapValues from 'lodash-es/mapValues.js'
import memoize from 'lodash-es/memoize.js'
import zipObject from 'lodash-es/zipObject.js'
import pMap from 'p-map'
import { pathToFileURL } from 'url'
import {
  getAdditionalDirectoriesForClaudeMd,
  getOriginalCwd,
  getSessionId,
} from '../../bootstrap/state.js'
import type { Command } from '../../commands.js'
import { getOauthConfig } from '../../constants/oauth.js'
import { PRODUCT_URL } from '../../constants/product.js'
import {
  DEFAULT_MAX_RESULT_SIZE_CHARS,
  MAX_MCP_RESULT_SIZE_CHARS_CEILING,
} from '../../constants/toolLimits.js'
import {
  STATUS_TAG,
  SUMMARY_TAG,
  TASK_ID_TAG,
  TASK_NOTIFICATION_TAG,
  TOOL_USE_ID_TAG,
} from '../../constants/xml.js'
import type { AppState } from '../../state/AppState.js'
import {
  type Tool,
  type ToolCallProgress,
  toolMatchesName,
} from '../../Tool.js'
import { ListMcpResourcesTool } from '../../tools/ListMcpResourcesTool/ListMcpResourcesTool.js'
import { type MCPProgress, MCPTool } from '../../tools/MCPTool/MCPTool.js'
import { createMcpAuthTool } from '../../tools/McpAuthTool/McpAuthTool.js'
import { ReadMcpResourceDirTool } from '../../tools/ReadMcpResourceDirTool/ReadMcpResourceDirTool.js'
import { ReadMcpResourceTool } from '../../tools/ReadMcpResourceTool/ReadMcpResourceTool.js'
import type { AgentId } from '../../types/ids.js'
import { createAbortController } from '../../utils/abortController.js'
import { count } from '../../utils/array.js'
import {
  checkAndRefreshOAuthTokenIfNeeded,
  getClaudeAIOAuthTokens,
  handleOAuth401Error,
} from '../../utils/auth.js'
import { registerCleanup } from '../../utils/cleanupRegistry.js'
import { detectCodeIndexingFromMcpServerName } from '../../utils/codeIndexing.js'
import { logForDebugging } from '../../utils/debug.js'
import { isEnvDefinedFalsy, isEnvTruthy } from '../../utils/envUtils.js'
import {
  errorMessage,
  TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
} from '../../utils/errors.js'
import { getMCPUserAgent } from '../../utils/http.js'
import { maybeNotifyIDEConnected } from '../../utils/ide.js'
import { maybeResizeAndDownsampleImageBuffer } from '../../utils/imageResizer.js'
import { safeParseJSON } from '../../utils/json.js'
import { logMCPDebug, logMCPError } from '../../utils/log.js'
import {
  getBinaryBlobSavedMessage,
  getFormatDescription,
  getLargeOutputInstructions,
  persistBinaryContent,
} from '../../utils/mcpOutputStorage.js'
import {
  getContentSizeEstimate,
  type MCPToolResult,
  mcpContentNeedsTruncation,
  truncateMcpContentIfNeeded,
} from '../../utils/mcpValidation.js'
import { WebSocketTransport } from '../../utils/mcpWebSocketTransport.js'
import { memoizeWithLRU } from '../../utils/memoize.js'
import { enqueuePendingNotification } from '../../utils/messageQueueManager.js'
import { getWebSocketTLSOptions } from '../../utils/mtls.js'
import {
  getProxyFetchOptions,
  getWebSocketProxyAgent,
  getWebSocketProxyUrl,
} from '../../utils/proxy.js'
import { recursivelySanitizeUnicode } from '../../utils/sanitization.js'
import { getSessionIngressAuthToken } from '../../utils/sessionIngressAuth.js'
import { subprocessEnv } from '../../utils/subprocessEnv.js'
import {
  buildLargeToolResultMessage,
  isPersistError,
  persistToolResult,
} from '../../utils/toolResultStorage.js'
import { escapeXml } from '../../utils/xml.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../analytics/index.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../analytics/growthbook.js'
import {
  type ElicitationWaitingState,
  runElicitationHooks,
  runElicitationResultHooks,
} from './elicitationHandler.js'
import { buildMcpToolName } from './mcpStringUtils.js'
import { normalizeNameForMCP } from './normalization.js'
import { validateAndNormalizeMcpToolSchema } from './schemaValidation.js'
import { getLoggingSafeMcpBaseUrl } from './utils.js'
import { prepareMcpWireTransport } from './wireAdapters.js'

/* eslint-disable @typescript-eslint/no-require-imports */
const mcpSkillsModule = feature('MCP_SKILLS')
  ? (require('../../skills/mcpSkills.js') as typeof import('../../skills/mcpSkills.js'))
  : null
const fetchMcpSkillsForClient = mcpSkillsModule?.fetchMcpSkillsForClient ?? null
if (mcpSkillsModule) {
  mcpSkillsModule.registerMcpSkillClientResolver(ensureConnectedClient)
}

import type { AssistantMessage } from 'src/types/message.js'
/* eslint-enable @typescript-eslint/no-require-imports */
import { classifyMcpToolForCollapse } from '../../tools/MCPTool/classifyForCollapse.js'
import { readCodexAppsConnectorInfo } from '../apps/toolMetadata.js'
import {
  recordCodexAppToolCancelled,
  recordCodexAppToolFailure,
  recordCodexAppToolStarted,
  recordCodexAppToolSuccess,
  shouldTrackCodexAppVerification,
} from '../apps/status.js'
import {
  buildCodexAppsModelToolName,
  buildCodexAppsSearchHint,
  normalizeCodexAppsTitle,
} from '../apps/toolNormalization.js'
import { withCodexAppsToolSet } from '../apps/toolSet.js'
import { createCodexAppsTransport } from '../apps/transport.js'
import {
  getHostOwnedCodexAppsKind,
  isHostOwnedCodexAppsConfig,
} from '../apps/trust.js'
import { clearKeychainCache } from '../../utils/secureStorage/macOsKeychainHelpers.js'
import { sleep } from '../../utils/sleep.js'
import { execFileNoThrowWithCwd } from '../../utils/execFileNoThrow.js'
import {
  ClaudeAuthProvider,
  hasMcpDiscoveryButNoToken,
  wrapFetchWithStepUpDetection,
} from './auth.js'
import { markClaudeAiMcpConnected } from './claudeai.js'
import { getAllMcpConfigs, isCcrProxyUrl, isMcpServerDisabled } from './config.js'
import { isChannelAllowlisted } from './channelAllowlist.js'
import {
  isToolHiddenFromModel,
  mcpAppsClientExtensions,
  toolUiMeta,
} from './mcpApps.js'
import { getMcpServerHeaders } from './headersHelper.js'
import { SdkControlClientTransport } from './SdkControlTransport.js'
import type {
  ConnectedMCPServer,
  MCPServerConnection,
  McpHTTPServerConfig,
  McpSdkServerConfig,
  McpSSEServerConfig,
  ScopedMcpServerConfig,
  ServerResource,
} from './types.js'

/**
 * Custom error class to indicate that an MCP tool call failed due to
 * authentication issues (e.g., expired OAuth token returning 401).
 * This error should be caught at the tool execution layer to update
 * the client's status to 'needs-auth'.
 */
export class McpAuthError extends Error {
  serverName: string
  constructor(serverName: string, message: string) {
    super(message)
    this.name = 'McpAuthError'
    this.serverName = serverName
  }
}

/**
 * Thrown when an MCP session has expired and the connection cache has been cleared.
 * The caller should get a fresh client via ensureConnectedClient and retry.
 */
class McpSessionExpiredError extends Error {
  constructor(serverName: string) {
    super(`MCP server "${serverName}" session expired`)
    this.name = 'McpSessionExpiredError'
  }
}

/**
 * Thrown when an MCP tool returns `isError: true`. Carries the result's `_meta`
 * so SDK consumers can still receive it — per the MCP spec, `_meta` is on the
 * base Result type and is valid on error results.
 */
export class McpToolCallError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS extends TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS {
  constructor(
    message: string,
    telemetryMessage: string,
    readonly mcpMeta?: { _meta?: Record<string, unknown> },
  ) {
    super(message, telemetryMessage)
    this.name = 'McpToolCallError'
  }
}

/**
 * Detects whether an error is an MCP "Session not found" error (HTTP 404 + JSON-RPC code -32001).
 * Per the MCP spec, servers return 404 when a session ID is no longer valid.
 * We check both signals to avoid false positives from generic 404s (wrong URL, server gone, etc.).
 */
// Streamable HTTP failures carry the status on SdkHttpError.status; the SSE
// transport's SseError still carries it on the numeric `code`.
function getHttpErrorStatus(error: unknown): number | undefined {
  if (error instanceof SdkHttpError) return error.status
  if (error instanceof SseError) return error.code
  return undefined
}

export function isMcpSessionExpiredError(error: Error): boolean {
  if (getHttpErrorStatus(error) !== 404) {
    return false
  }
  // The SDK embeds the response body text in the error message.
  // MCP servers return: {"error":{"code":-32001,"message":"Session not found"},...}
  // Check for the JSON-RPC error code to distinguish from generic web server 404s.
  return (
    error.message.includes('"code":-32001') ||
    error.message.includes('"code": -32001')
  )
}

/**
 * Default timeout for MCP tool calls (effectively infinite - ~27.8 hours).
 */
const DEFAULT_MCP_TOOL_TIMEOUT_MS = 100_000_000

/**
 * Cap on MCP tool descriptions and server instructions sent to the model.
 * OpenAPI-generated MCP servers have been observed dumping 15-60KB of endpoint
 * docs into tool.description; this caps the p95 tail without losing the intent.
 */
const MAX_MCP_DESCRIPTION_LENGTH = 2048

function getMcpServerInstructions(
  instructions: string | undefined,
  serverName: string,
): string | undefined {
  if (!instructions) return instructions
  const rawLimit = process.env.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH?.trim()
  const parsedLimit = rawLimit !== undefined && /^[+-]?\d+$/.test(rawLimit) ? Number(rawLimit) : NaN
  const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1
    ? parsedLimit
    : MAX_MCP_DESCRIPTION_LENGTH
  if (instructions.length <= limit) return instructions

  logMCPDebug(serverName, `Server instructions truncated from ${instructions.length} to ${limit} chars`)
  const clipped = instructions.slice(0, limit)
  const last = clipped.charCodeAt(clipped.length - 1)
  return (last >= 0xd800 && last <= 0xdbff ? clipped.slice(0, -1) : clipped) + '… [truncated]'
}

/**
 * Gets the timeout for MCP tool calls in milliseconds.
 * A server's own `timeout` (>= 1000ms) wins; otherwise MCP_TOOL_TIMEOUT if set,
 * otherwise defaults to ~27.8 hours.
 */
export function getMcpToolTimeoutMs(config?: ScopedMcpServerConfig): number {
  const envTimeout = parseNumericEnvVar(process.env.MCP_TOOL_TIMEOUT)
  return (
    (config?.timeout !== undefined && config.timeout >= 1000
      ? config.timeout
      : undefined) ??
    (envTimeout > 0 ? envTimeout : DEFAULT_MCP_TOOL_TIMEOUT_MS)
  )
}

import { isClaudeInChromeMCPServer } from '../../utils/claudeInChrome/common.js'

// Lazy: toolRendering.tsx pulls React/ink; only needed when Claude-in-Chrome MCP server is connected
/* eslint-disable @typescript-eslint/no-require-imports */
const claudeInChromeToolRendering =
  (): typeof import('../../utils/claudeInChrome/toolRendering.js') =>
    require('../../utils/claudeInChrome/toolRendering.js')
// Lazy: wrapper.tsx → hostAdapter.ts → executor.ts pulls both native modules
// (@ant/computer-use-input + @ant/computer-use-swift). Runtime-gated by
// GrowthBook tengu_malort_pedway (see gates.ts).
const computerUseWrapper = feature('CHICAGO_MCP')
  ? (): typeof import('../../utils/computerUse/wrapper.js') =>
      require('../../utils/computerUse/wrapper.js')
  : undefined
const isComputerUseMCPServer = feature('CHICAGO_MCP')
  ? (
      require('../../utils/computerUse/common.js') as typeof import('../../utils/computerUse/common.js')
    ).isComputerUseMCPServer
  : undefined

import { mkdir, readFile, unlink, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
/* eslint-enable @typescript-eslint/no-require-imports */
import { jsonParse, jsonStringify } from '../../utils/slowOperations.js'

const MCP_AUTH_CACHE_TTL_MS = 15 * 60 * 1000 // 15 min

type McpAuthCacheData = Record<string, { timestamp: number }>

function getMcpAuthCachePath(): string {
  return join(getClaudeConfigHomeDir(), 'mcp-needs-auth-cache.json')
}

// Memoized so N concurrent isMcpAuthCached() calls during batched connection
// share a single file read instead of N reads of the same file. Invalidated
// on write (setMcpAuthCacheEntry) and clear (clearMcpAuthCache). Not using
// lodash memoize because we need to null out the cache, not delete by key.
let authCachePromise: Promise<McpAuthCacheData> | null = null

function getMcpAuthCache(): Promise<McpAuthCacheData> {
  if (!authCachePromise) {
    authCachePromise = readFile(getMcpAuthCachePath(), 'utf-8')
      .then(data => jsonParse(data) as McpAuthCacheData)
      .catch(() => ({}))
  }
  return authCachePromise
}

async function isMcpAuthCached(serverId: string): Promise<boolean> {
  const cache = await getMcpAuthCache()
  const entry = cache[serverId]
  if (!entry) {
    return false
  }
  return Date.now() - entry.timestamp < MCP_AUTH_CACHE_TTL_MS
}

// Serialize cache writes through a promise chain to prevent concurrent
// read-modify-write races when multiple servers return 401 in the same batch
let writeChain = Promise.resolve()

function setMcpAuthCacheEntry(serverId: string): void {
  writeChain = writeChain
    .then(async () => {
      const cache = await getMcpAuthCache()
      cache[serverId] = { timestamp: Date.now() }
      const cachePath = getMcpAuthCachePath()
      await mkdir(dirname(cachePath), { recursive: true })
      await writeFile(cachePath, jsonStringify(cache))
      // Invalidate the read cache so subsequent reads see the new entry.
      // Safe because writeChain serializes writes: the next write's
      // getMcpAuthCache() call will re-read the file with this entry present.
      authCachePromise = null
    })
    .catch(() => {
      // Best-effort cache write
    })
}

export function clearMcpAuthCache(): void {
  authCachePromise = null
  void unlink(getMcpAuthCachePath()).catch(() => {
    // Cache file may not exist
  })
}

export function shouldUseSharedMcpAuth(
  config: ScopedMcpServerConfig,
): boolean {
  return (
    !isHostOwnedCodexAppsConfig(config) &&
    (config.type === 'claudeai-proxy' ||
      config.type === 'http' ||
      config.type === 'sse')
  )
}

/**
 * Spread-ready analytics field for the server's base URL. Calls
 * getLoggingSafeMcpBaseUrl once (not twice like the inline ternary it replaces).
 * Typed as AnalyticsMetadata since the URL is query-stripped and safe to log.
 */
function mcpBaseUrlAnalytics(serverRef: ScopedMcpServerConfig): {
  mcpServerBaseUrl?: AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
} {
  const url = getLoggingSafeMcpBaseUrl(serverRef)
  return url
    ? {
        mcpServerBaseUrl:
          url as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      }
    : {}
}

/**
 * Shared handler for sse/http/claudeai-proxy auth failures during connect:
 * emits tengu_mcp_server_needs_auth, caches the needs-auth entry, and returns
 * the needs-auth connection result.
 */
function handleRemoteAuthFailure(
  name: string,
  serverRef: ScopedMcpServerConfig,
  transportType: 'sse' | 'http' | 'claudeai-proxy',
): MCPServerConnection {
  logEvent('tengu_mcp_server_needs_auth', {
    transportType:
      transportType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    ...mcpBaseUrlAnalytics(serverRef),
  })
  const label: Record<typeof transportType, string> = {
    sse: 'SSE',
    http: 'HTTP',
    'claudeai-proxy': 'claude.ai proxy',
  }
  logMCPDebug(
    name,
    `Authentication required for ${label[transportType]} server`,
  )
  setMcpAuthCacheEntry(name)
  return { name, type: 'needs-auth', config: serverRef }
}

/**
 * Fetch wrapper for claude.ai proxy connections. Attaches the OAuth bearer
 * token and retries once on 401 via handleOAuth401Error (force-refresh).
 *
 * The Anthropic API path has this retry (withRetry.ts, grove.ts) to handle
 * memoize-cache staleness and clock drift. Without the same here, a single
 * stale token mass-401s every claude.ai connector and sticks them all in the
 * 15-min needs-auth cache.
 */
export function createClaudeAiProxyFetch(innerFetch: FetchLike): FetchLike {
  return async (url, init) => {
    const doRequest = async () => {
      await checkAndRefreshOAuthTokenIfNeeded()
      const currentTokens = getClaudeAIOAuthTokens()
      if (!currentTokens) {
        throw new Error('No claude.ai OAuth token available')
      }
      // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
      const headers = new Headers(init?.headers)
      headers.set('Authorization', `Bearer ${currentTokens.accessToken}`)
      const response = await innerFetch(url, { ...init, headers })
      // Return the exact token that was sent. Reading getClaudeAIOAuthTokens()
      // again after the request is wrong under concurrent 401s: another
      // connector's handleOAuth401Error clears the memoize cache, so we'd read
      // the NEW token from keychain, pass it to handleOAuth401Error, which
      // finds same-as-keychain → returns false → skips retry. Same pattern as
      // bridgeApi.ts withOAuthRetry (token passed as fn param).
      return { response, sentToken: currentTokens.accessToken }
    }

    const { response, sentToken } = await doRequest()
    if (response.status !== 401) {
      return response
    }
    // handleOAuth401Error returns true only if the token actually changed
    // (keychain had a newer one, or force-refresh succeeded). Gate retry on
    // that — otherwise we double round-trip time for every connector whose
    // downstream service genuinely needs auth (the common case: 30+ servers
    // with "MCP server requires authentication but no OAuth token configured").
    const tokenChanged = await handleOAuth401Error(sentToken).catch(() => false)
    logEvent('tengu_mcp_claudeai_proxy_401', {
      tokenChanged:
        tokenChanged as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    if (!tokenChanged) {
      // ELOCKED contention: another connector may have won the lockfile and refreshed — check if token changed underneath us
      const now = getClaudeAIOAuthTokens()?.accessToken
      if (!now || now === sentToken) {
        return response
      }
    }
    try {
      return (await doRequest()).response
    } catch {
      // Retry itself failed (network error). Return the original 401 so the
      // outer handler can classify it.
      return response
    }
  }
}

// Minimal interface for WebSocket instances passed to mcpWebSocketTransport
type WsClientLike = {
  readonly readyState: number
  close(): void
  send(data: string): void
}

/**
 * Create a ws.WebSocket client with the MCP protocol.
 * Bun's ws shim types lack the 3-arg constructor (url, protocols, options)
 * that the real ws package supports, so we cast the constructor here.
 */
async function createNodeWsClient(
  url: string,
  options: Record<string, unknown>,
): Promise<WsClientLike> {
  const wsModule = await import('ws')
  const WS = wsModule.default as unknown as new (
    url: string,
    protocols: string[],
    options: Record<string, unknown>,
  ) => WsClientLike
  return new WS(url, ['mcp'], options)
}

const IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
])

export function getConnectionTimeoutMs(): number {
  const envTimeout = parseNumericEnvVar(process.env.MCP_TIMEOUT)
  return envTimeout > 0 ? envTimeout : 30000
}

// A StdioClientTransport subclass makes the SDK probe server/discover on the
// server process itself instead of a throwaway sibling, so a stdio server
// starts once, as in official 2.1.322; a server that exits on the probe is
// started again with the legacy handshake (see connectToServer).
class InBandProbeStdioTransport extends StdioClientTransport {}

// Clients that completed initialize and have not closed; they receive
// notifications/roots/list_changed.
const liveMcpClients = new Set<Client>()
// stderr a stdio server wrote after connecting, to say why it went away.
const stdioStderrAfterConnect = new WeakMap<Client, () => string>()

/** Why a stdio server's connection closed: the last lines of its stderr. */
export function stdioCloseReason(client: Client): string | undefined {
  const stderr = stdioStderrAfterConnect.get(client)?.()
  return (stderr && stderrFailureReason(stderr)) || undefined
}
// Additional working directories reported in roots/list. Published by
// notifyMcpRootsListChanged when the permission context changes; until then
// the --add-dir directories from startup apply.
let mcpRootsAdditionalDirectories: readonly string[] | undefined

function getMcpRoots(): { roots: Array<{ uri: string }> } {
  const additionalDirectories =
    mcpRootsAdditionalDirectories ?? getAdditionalDirectoriesForClaudeMd()
  const directories = [getOriginalCwd(), ...additionalDirectories]
  const uris = new Set(directories.map(dir => pathToFileURL(dir).href))
  return { roots: [...uris].map(uri => ({ uri })) }
}

export function notifyMcpRootsListChanged(
  additionalDirectories: readonly string[],
): void {
  mcpRootsAdditionalDirectories = additionalDirectories
  for (const client of liveMcpClients) {
    client.sendRootsListChanged().catch(error => {
      logForDebugging(
        `MCP: failed to send roots/list_changed: ${errorMessage(error)}`,
      )
    })
  }
}

// Java MCP SDK <= 0.17.0 (Spring AI) has a field-less
// ClientCapabilities.Elicitation class and rejects {form, url} at initialize.
const LEGACY_ELICITATION_REJECTION =
  /Unrecognized field \\?"(?:form|url)\\?" \(class [\w.$]*ClientCapabilities\$Elicitation\)/

function isServerDenylisted(
  flag: string,
  serverRef: ScopedMcpServerConfig,
): boolean {
  const denylist = getFeatureValue_CACHED_MAY_BE_STALE<unknown>(flag, [])
  if (!Array.isArray(denylist) || denylist.length === 0) return false
  if (denylist.includes('*')) return true
  if (!('url' in serverRef) || typeof serverRef.url !== 'string') return false
  try {
    const hostname = new URL(serverRef.url).hostname.toLowerCase()
    return denylist.some(entry => {
      if (typeof entry !== 'string' || entry === '') return false
      const host = entry.toLowerCase()
      return hostname === host || hostname.endsWith(`.${host}`)
    })
  } catch {
    return false
  }
}

function isUrlElicitationDenylisted(
  serverRef: ScopedMcpServerConfig,
): boolean {
  return isServerDenylisted(
    'tengu_mcp_legacy_url_elicitation_server_denylist',
    serverRef,
  )
}

// 'legacy-only' covers sse, ws, IDE and SDK servers, which never negotiate.
type McpNegotiationTransport =
  | 'stdio'
  | 'http'
  | 'claudeai-proxy'
  | 'in-process'
  | 'legacy-only'

const HTTP_NEGOTIATION_PROBE_TIMEOUT_MS = 5000
const STDIO_NEGOTIATION_PROBE_TIMEOUT_MS = 3000

/**
 * MCP 2026-07-28 protocol negotiation, as in official 2.1.303: stdio, http and
 * claude.ai proxy connections probe with server/discover and fall back to the
 * legacy initialize handshake. MCP_PROTOCOL_NEGOTIATION=legacy opts out,
 * =auto skips the per-transport flags and the server denylist.
 */
/**
 * The last stderr paragraph, minus stack frames and the "Bun v1.4.4 (macOS arm64)"
 * or "Node.js v22" banner a crashing runtime prints last; from the error line on.
 */
export function stderrFailureReason(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .filter(line => !/^\s+at\s/.test(line) && !/^(Bun|Node\.js) v\d\S*( \(.*\))?$/.test(line.trim()))
  const paragraph = lines.join('\n').trim().split(/\n\s*\n/).at(-1) ?? ''
  const errorLine = paragraph.split('\n').findLastIndex(line => /^(error|\w*Error)\b/.test(line))
  return (errorLine > 0 ? paragraph.split('\n').slice(errorLine).join('\n') : paragraph).slice(-500)
}

async function listDescendantPids(rootPid: number): Promise<number[]> {
  if (process.platform === 'win32') return []
  const listing = await execFileNoThrowWithCwd(
    'ps',
    ['-A', '-o', 'pid=', '-o', 'ppid='],
    { cwd: '/', timeout: 500 },
  )
  const children = new Map<number, number[]>()
  for (const line of listing.stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (!match) continue
    const parent = Number(match[2])
    children.set(parent, [...(children.get(parent) ?? []), Number(match[1])])
  }
  const found: number[] = []
  for (let i = -1; i < found.length; i++) {
    for (const pid of children.get(i < 0 ? rootPid : found[i]!) ?? []) {
      if (pid !== process.pid && !found.includes(pid)) found.push(pid)
    }
  }
  return found
}

export function getMcpVersionNegotiation(
  transport: McpNegotiationTransport,
  serverRef?: ScopedMcpServerConfig,
): VersionNegotiationOptions {
  const env = process.env.MCP_PROTOCOL_NEGOTIATION
  const override = env === 'legacy' || env === 'auto' ? env : undefined
  if (env !== undefined && override === undefined) {
    logForDebugging(
      `MCP_PROTOCOL_NEGOTIATION=${env} is invalid; expected 'legacy' or 'auto' — ignoring`,
      { level: 'warn' },
    )
  }
  if (override === 'legacy') return { mode: 'legacy' }
  let flag: string
  switch (transport) {
    case 'stdio':
      flag = 'tengu_mcp_protocol_negotiation_stdio'
      break
    case 'http':
      flag = 'tengu_mcp_protocol_negotiation_http'
      break
    case 'claudeai-proxy':
      flag = 'tengu_mcp_protocol_negotiation_claudeai'
      break
    default:
      return { mode: 'legacy' }
  }
  const auto: VersionNegotiationOptions = {
    mode: 'auto',
    probe: {
      timeoutMs: Math.min(
        transport === 'stdio'
          ? STDIO_NEGOTIATION_PROBE_TIMEOUT_MS
          : HTTP_NEGOTIATION_PROBE_TIMEOUT_MS,
        Math.floor(getConnectionTimeoutMs() / 3),
      ),
    },
  }
  if (override === 'auto') return auto
  if (!getFeatureValue_CACHED_MAY_BE_STALE(flag, true)) {
    return { mode: 'legacy' }
  }
  if (
    serverRef &&
    isServerDenylisted('tengu_mcp_negotiation_server_denylist', serverRef)
  ) {
    logForDebugging(
      'MCP era negotiation denylist matched; the legacy handshake applies',
    )
    return { mode: 'legacy' }
  }
  // Fork: an approved channel plugin (fakechat, telegram) skips the probe, so a
  // server that exits on it is never started twice for its port or bot poll.
  if (transport === 'stdio' && isChannelAllowlisted(serverRef?.pluginSource)) {
    return { mode: 'legacy' }
  }
  return auto
}

function getMcpClientCapabilities(
  serverRef: ScopedMcpServerConfig,
  bareElicitation: boolean,
) {
  const extensions = mcpAppsClientExtensions()
  const capabilities = {
    roots: { listChanged: true },
    elicitation: {},
    ...(extensions && { extensions }),
  }
  const type = serverRef.type
  if (
    bareElicitation ||
    !getFeatureValue_CACHED_MAY_BE_STALE(
      'tengu_mcp_legacy_url_elicitation',
      true,
    ) ||
    !getFeatureValue_CACHED_MAY_BE_STALE('tengu_mcp_url_elicitation', true) ||
    !(
      type === undefined ||
      type === 'stdio' ||
      type === 'sse' ||
      type === 'http' ||
      type === 'ws'
    ) ||
    ('bareElicitationCapability' in serverRef &&
      serverRef.bareElicitationCapability === true) ||
    isUrlElicitationDenylisted(serverRef)
  ) {
    return capabilities
  }
  return { ...capabilities, elicitation: { form: {}, url: {} } }
}

const POST_ERROR_PREFIX = 'Error POSTing to endpoint: '

function getPostErrorBody(error: SdkHttpError): string | undefined {
  return error.message.startsWith(POST_ERROR_PREFIX)
    ? error.message.slice(POST_ERROR_PREFIX.length)
    : undefined
}

function isElicitationCapabilityRejection(error: unknown): boolean {
  if (
    (error instanceof ProtocolError || error instanceof SdkHttpError) &&
    LEGACY_ELICITATION_REJECTION.test(error.message)
  ) {
    return true
  }
  if (!(error instanceof SdkHttpError) || error.status !== 400) {
    return false
  }
  // Java's HTTP transports answer 400 with a serialized exception instead.
  const body = getPostErrorBody(error)
  if (body === undefined || body.length > 262144) return false
  const parsed = safeParseJSON(body, false) as {
    message?: unknown
    stackTrace?: unknown
  } | null
  return (
    parsed?.message === 'Invalid message format' &&
    Array.isArray(parsed.stackTrace) &&
    parsed.stackTrace.some(
      frame =>
        typeof frame?.className === 'string' &&
        frame.className.startsWith('io.modelcontextprotocol.server.transport.'),
    )
  )
}

// A 4xx answer to the initialize POST that is not a JSON-RPC message means the
// endpoint does not speak Streamable HTTP; it may be a legacy HTTP+SSE server.
function isLegacySseFallbackError(
  error: unknown,
): error is SdkHttpError {
  if (!(error instanceof SdkHttpError)) {
    return false
  }
  const status = error.status
  if (
    status < 400 ||
    status >= 500 ||
    status === 401 ||
    status === 403 ||
    status === 429
  ) {
    return false
  }
  const body = getPostErrorBody(error)
  if (body === undefined) return true
  const dataLine = body.split(/\r?\n/).find(line => line.startsWith('data:'))
  const parsed = safeParseJSON(
    dataLine === undefined ? body : dataLine.slice(5),
    false,
  )
  const message =
    parsed && typeof parsed === 'object' && 'id' in parsed && parsed.id === null
      ? { ...parsed, id: undefined }
      : parsed
  return !JSONRPCMessageSchema.safeParse(message).success
}

/**
 * Default timeout for individual MCP requests (auth, tool calls, etc.)
 */
const MCP_REQUEST_TIMEOUT_MS = 60000

/**
 * MCP Streamable HTTP spec requires clients to advertise acceptance of both
 * JSON and SSE on every POST. Servers that enforce this strictly reject
 * requests without it (HTTP 406).
 * https://modelcontextprotocol.io/specification/2025-03-26/basic/transports#sending-messages-to-the-server
 */
const MCP_STREAMABLE_HTTP_ACCEPT = 'application/json, text/event-stream'

/**
 * Wraps a fetch function to apply a fresh timeout signal to each request.
 * This avoids the bug where a single AbortSignal.timeout() created at connection
 * time becomes stale after 60 seconds, causing all subsequent requests to fail
 * immediately with "The operation timed out." Uses a 60-second timeout.
 *
 * Also ensures the Accept header required by the MCP Streamable HTTP spec is
 * present on POSTs. The MCP SDK sets this inside StreamableHTTPClientTransport.send(),
 * but it is attached to a Headers instance that passes through an object spread here,
 * and some runtimes/agents have been observed dropping it before it reaches the wire.
 * See https://github.com/anthropics/claude-agent-sdk-typescript/issues/202.
 * Normalizing here (the last wrapper before fetch()) guarantees it is sent.
 *
 * GET requests are excluded from the timeout since, for MCP transports, they are
 * long-lived SSE streams meant to stay open indefinitely. (Auth-related GETs use
 * a separate fetch wrapper with its own timeout in auth.ts.)
 *
 * @param baseFetch - The fetch function to wrap
 */
export function wrapFetchWithTimeout(baseFetch: FetchLike): FetchLike {
  return async (url: string | URL, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase()

    // Skip timeout for GET requests - in MCP transports, these are long-lived SSE streams.
    // (OAuth discovery GETs in auth.ts use a separate createAuthFetch() with its own timeout.)
    if (method === 'GET') {
      return baseFetch(url, init)
    }

    // Normalize headers and guarantee the Streamable-HTTP Accept value. new Headers()
    // accepts HeadersInit | undefined and copies from plain objects, tuple arrays,
    // and existing Headers instances — so whatever shape the SDK handed us, the
    // Accept value survives the spread below as an own property of a concrete object.
    // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
    const headers = new Headers(init?.headers)
    if (!headers.has('accept')) {
      headers.set('accept', MCP_STREAMABLE_HTTP_ACCEPT)
    }

    // Use setTimeout instead of AbortSignal.timeout() so we can clearTimeout on
    // completion. AbortSignal.timeout's internal timer is only released when the
    // signal is GC'd, which in Bun is lazy — ~2.4KB of native memory per request
    // lingers for the full 60s even when the request completes in milliseconds.
    const controller = new AbortController()
    const timer = setTimeout(
      c =>
        c.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      MCP_REQUEST_TIMEOUT_MS,
      controller,
    )
    timer.unref?.()

    const parentSignal = init?.signal
    const abort = () => controller.abort(parentSignal?.reason)
    parentSignal?.addEventListener('abort', abort)
    if (parentSignal?.aborted) {
      controller.abort(parentSignal.reason)
    }

    const cleanup = () => {
      clearTimeout(timer)
      parentSignal?.removeEventListener('abort', abort)
    }

    try {
      const response = await baseFetch(url, {
        ...init,
        headers,
        signal: controller.signal,
      })
      cleanup()
      return response
    } catch (error) {
      cleanup()
      throw error
    }
  }
}

export function getMcpServerConnectionBatchSize(): number {
  return parseInt(process.env.MCP_SERVER_CONNECTION_BATCH_SIZE || '', 10) || 3
}

function getRemoteMcpServerConnectionBatchSize(): number {
  return (
    parseInt(process.env.MCP_REMOTE_SERVER_CONNECTION_BATCH_SIZE || '', 10) ||
    20
  )
}

function isLocalMcpServer(config: ScopedMcpServerConfig): boolean {
  return !config.type || config.type === 'stdio' || config.type === 'sdk'
}

// For the IDE MCP servers, we only include specific tools
const ALLOWED_IDE_TOOLS = ['mcp__ide__executeCode', 'mcp__ide__getDiagnostics']
function isIncludedMcpTool(tool: Tool): boolean {
  return (
    !tool.name.startsWith('mcp__ide__') || ALLOWED_IDE_TOOLS.includes(tool.name)
  )
}

export type McpToolTaskSupport = 'required' | 'optional' | 'forbidden'

export type McpServerEventName =
  | 'resources/updated'
  | 'resources/list_changed'
  | 'tools/list_changed'
  | 'prompts/list_changed'
  | 'message'

export const ALL_MCP_SERVER_EVENTS: readonly McpServerEventName[] = [
  'resources/updated',
  'resources/list_changed',
  'tools/list_changed',
  'prompts/list_changed',
  'message',
]

const DESKTOP_MCP_ENTRYPOINTS = new Set([
  'claude-desktop',
  'claude-desktop-3p',
  'local-agent',
  'local_agent',
  'desktop',
])

export function isMcpTasksEnabled(): boolean {
  return !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_MCP_TASKS)
}

export function isDesktopMcpSubscriptionEnvironment(): boolean {
  return (
    isEnvTruthy(process.env.CLAUDE_CODE_DESKTOP) ||
    DESKTOP_MCP_ENTRYPOINTS.has(process.env.CLAUDE_CODE_ENTRYPOINT ?? '')
  )
}

type McpNotificationListener = (
  params: Record<string, unknown> | undefined,
) => void

const clientNotificationListeners = new WeakMap<
  Client,
  Map<string, Set<McpNotificationListener>>
>()

export function addMcpNotificationListener(
  client: Client,
  method: string,
  listener: McpNotificationListener,
): () => void {
  let methodMap = clientNotificationListeners.get(client)
  const anyClient = client as unknown as {
    _onnotification?: (
      raw: { method: string; params?: Record<string, unknown> },
      extra?: unknown,
    ) => unknown
  }
  if (!methodMap) {
    methodMap = new Map()
    clientNotificationListeners.set(client, methodMap)
    if (typeof anyClient._onnotification === 'function') {
      const orig = anyClient._onnotification
      const mapRef = methodMap
      anyClient._onnotification = function (
        this: Client,
        raw: { method: string; params?: Record<string, unknown> },
        extra?: unknown,
      ) {
        try {
          return orig.call(this, raw, extra)
        } finally {
          const listeners = mapRef.get(raw.method)
          if (listeners && listeners.size > 0) {
            for (const fn of [...listeners]) {
              try {
                fn(raw.params)
              } catch {
                // Listener exceptions must never disrupt MCP protocol dispatch
              }
            }
          }
        }
      }
    }
  }

  let set = methodMap.get(method)
  if (!set) {
    set = new Set()
    methodMap.set(method, set)
    if (
      typeof anyClient._onnotification !== 'function' &&
      typeof client.setNotificationHandler === 'function'
    ) {
      const setRef = set
      client.setNotificationHandler(
        method as never,
        ((notification: { params?: Record<string, unknown> }) => {
          for (const fn of [...setRef]) {
            try {
              fn(notification?.params)
            } catch {
              // Ignore listener errors
            }
          }
        }) as never,
      )
    }
  }

  set.add(listener)
  return () => {
    set.delete(listener)
  }
}

const clientCloseListeners = new WeakMap<Client, Set<() => void>>()

export function addMcpCloseListener(
  client: Client,
  listener: () => void,
): () => void {
  let listeners = clientCloseListeners.get(client)
  if (!listeners) {
    listeners = new Set()
    clientCloseListeners.set(client, listeners)
    const setRef = listeners
    const anyClient = client as unknown as {
      _onclose?: () => unknown
    }
    if (typeof anyClient._onclose === 'function') {
      const orig = anyClient._onclose
      anyClient._onclose = function (this: Client) {
        try {
          return orig.call(this)
        } finally {
          for (const fn of [...setRef]) {
            try {
              fn()
            } catch {
              // Ignore close listener errors
            }
          }
        }
      }
    } else {
      const prevOnClose = client.onclose
      client.onclose = () => {
        try {
          prevOnClose?.()
        } finally {
          for (const fn of [...setRef]) {
            try {
              fn()
            } catch {
              // Ignore close listener errors
            }
          }
        }
      }
    }
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const legacyResourceSubscriptions = new WeakMap<Client, Map<string, number>>()

export function canSubscribeMcpServerEvents(
  conn: MCPServerConnection,
): conn is ConnectedMCPServer {
  if (conn.type !== 'connected') return false
  if (conn.client.getProtocolEra?.() === 'modern') return true
  const caps = conn.capabilities
  return Boolean(
    caps?.resources?.subscribe ||
      caps?.resources?.listChanged ||
      caps?.tools?.listChanged ||
      caps?.prompts?.listChanged ||
      caps?.logging,
  )
}

export async function subscribeToMcpServerEvents(
  conn: ConnectedMCPServer,
  options: {
    resourceUris?: readonly string[]
    events?: readonly McpServerEventName[]
    signal?: AbortSignal
    onEvent: (event: {
      event: McpServerEventName
      params?: Record<string, unknown>
      formatted: string
    }) => void
    onDisconnect?: (reason?: string) => void
  },
): Promise<{ close: () => Promise<void> }> {
  const uniqueUris = options.resourceUris?.length
    ? [...new Set(options.resourceUris.map(u => u.trim()).filter(Boolean))]
    : []
  const uriFilter = uniqueUris.length > 0 ? new Set(uniqueUris) : undefined
  const activeEvents = new Set<McpServerEventName>(
    options.events && options.events.length > 0
      ? options.events
      : uniqueUris.length > 0
        ? ['resources/updated', 'resources/list_changed']
        : ALL_MCP_SERVER_EVENTS,
  )

  let closed = false
  const disposers: Array<() => void> = []
  const cleanupListeners = () => {
    while (disposers.length > 0) {
      disposers.pop()?.()
    }
  }

  const registerEvent = (
    eventName: McpServerEventName,
    wireMethod: string,
    format: (params: Record<string, unknown> | undefined) => string | undefined,
  ) => {
    if (!activeEvents.has(eventName)) return
    disposers.push(
      addMcpNotificationListener(conn.client, wireMethod, params => {
        if (closed) return
        const formatted = format(params)
        if (!formatted) return
        options.onEvent({ event: eventName, params, formatted })
      }),
    )
  }

  registerEvent(
    'resources/updated',
    'notifications/resources/updated',
    params => {
      const uri = typeof params?.uri === 'string' ? params.uri : undefined
      if (uriFilter && (!uri || !uriFilter.has(uri))) return undefined
      return `[${conn.name}] resources/updated${uri ? `: ${uri}` : ''}`
    },
  )
  registerEvent(
    'resources/list_changed',
    'notifications/resources/list_changed',
    () => `[${conn.name}] resources/list_changed`,
  )
  registerEvent(
    'tools/list_changed',
    'notifications/tools/list_changed',
    () => `[${conn.name}] tools/list_changed`,
  )
  registerEvent(
    'prompts/list_changed',
    'notifications/prompts/list_changed',
    () => `[${conn.name}] prompts/list_changed`,
  )
  registerEvent('message', 'notifications/message', params => {
    const level = typeof params?.level === 'string' ? params.level : 'info'
    const logger =
      typeof params?.logger === 'string' && params.logger
        ? ` (${params.logger})`
        : ''
    const data =
      typeof params?.data === 'string'
        ? params.data
        : params?.data !== undefined
          ? jsonStringify(params.data)
          : ''
    return `[${conn.name}] message[${level}]${logger}${data ? `: ${data}` : ''}`
  })

  disposers.push(
    addMcpCloseListener(conn.client, () => {
      if (closed) return
      closed = true
      cleanupListeners()
      options.onDisconnect?.('connection closed')
    }),
  )

  const era = conn.client.getProtocolEra?.() ?? 'legacy'
  let modernSub:
    | {
        close: () => Promise<void>
        closed: Promise<'local' | 'remote' | 'graceful'>
      }
    | undefined
  const legacySubscribedUris: string[] = []

  try {
    if (era === 'modern' && typeof conn.client.listen === 'function') {
      const filter: {
        resourceSubscriptions?: string[]
        resourcesListChanged?: boolean
        toolsListChanged?: boolean
        promptsListChanged?: boolean
      } = {}
      if (uniqueUris.length > 0) {
        filter.resourceSubscriptions = uniqueUris
      }
      if (activeEvents.has('resources/list_changed')) {
        filter.resourcesListChanged = true
      }
      if (activeEvents.has('tools/list_changed')) {
        filter.toolsListChanged = true
      }
      if (activeEvents.has('prompts/list_changed')) {
        filter.promptsListChanged = true
      }
      if (Object.keys(filter).length > 0) {
        modernSub = await conn.client.listen(
          filter,
          options.signal ? { signal: options.signal } : undefined,
        )
        void modernSub.closed.then(
          cause => {
            if (closed || cause === 'local') return
            closed = true
            cleanupListeners()
            options.onDisconnect?.(`subscription closed (${cause})`)
          },
          err => {
            if (closed) return
            closed = true
            cleanupListeners()
            options.onDisconnect?.(errorMessage(err))
          },
        )
      }
    } else if (uniqueUris.length > 0) {
      if (!conn.capabilities?.resources?.subscribe) {
        throw new Error(
          `MCP server "${conn.name}" does not support resource subscriptions (capabilities.resources.subscribe).`,
        )
      }
      let refMap = legacyResourceSubscriptions.get(conn.client)
      if (!refMap) {
        refMap = new Map()
        legacyResourceSubscriptions.set(conn.client, refMap)
      }
      for (const uri of uniqueUris) {
        const count = refMap.get(uri) ?? 0
        if (count === 0) {
          await conn.client.subscribeResource(
            { uri },
            options.signal ? { signal: options.signal } : undefined,
          )
        }
        refMap.set(uri, count + 1)
        legacySubscribedUris.push(uri)
      }
    }
  } catch (err) {
    closed = true
    cleanupListeners()
    const refMap = legacyResourceSubscriptions.get(conn.client)
    if (refMap) {
      for (const uri of legacySubscribedUris) {
        const next = (refMap.get(uri) ?? 1) - 1
        if (next <= 0) {
          refMap.delete(uri)
          await conn.client.unsubscribeResource({ uri }).catch(() => {})
        } else {
          refMap.set(uri, next)
        }
      }
    }
    throw err
  }

  return {
    async close() {
      if (closed) return
      closed = true
      cleanupListeners()
      if (modernSub) {
        await modernSub.close().catch(() => {})
      }
      if (legacySubscribedUris.length > 0) {
        const refMap = legacyResourceSubscriptions.get(conn.client)
        if (refMap) {
          for (const uri of legacySubscribedUris) {
            const next = (refMap.get(uri) ?? 1) - 1
            if (next <= 0) {
              refMap.delete(uri)
              await conn.client.unsubscribeResource({ uri }).catch(() => {})
            } else {
              refMap.set(uri, next)
            }
          }
        }
      }
    },
  }
}

/**
 * Generates the cache key for a server connection
 * @param name Server name
 * @param serverRef Server configuration
 * @returns Cache key string
 */
export function getServerCacheKey(
  name: string,
  serverRef: ScopedMcpServerConfig,
): string {
  const trust = isHostOwnedCodexAppsConfig(serverRef) ? 'host-owned' : 'normal'
  const tasksSuffix = isMcpTasksEnabled() ? '' : '-notasks'
  return `${name}-${trust}${tasksSuffix}-${jsonStringify(serverRef)}`
}

// Also used for the legacy HTTP+SSE fallback of `http` servers.
async function createSSETransport(
  name: string,
  serverRef: McpSSEServerConfig | McpHTTPServerConfig,
): Promise<SSEClientTransport> {
  // Create an auth provider for this server
  const authProvider = new ClaudeAuthProvider(name, serverRef)

  // Get combined headers (static + dynamic)
  const combinedHeaders = await getMcpServerHeaders(name, serverRef)

  // Use the auth provider with SSEClientTransport
  const transportOptions: SSEClientTransportOptions = {
    authProvider,
    // Use fresh timeout per request to avoid stale AbortSignal bug.
    // Step-up detection wraps innermost so the 403 is seen before the
    // SDK's handler calls auth() → tokens().
    fetch: wrapFetchWithTimeout(
      wrapFetchWithStepUpDetection(createFetchWithInit(), authProvider),
    ),
    requestInit: {
      headers: {
        'User-Agent': getMCPUserAgent(),
        ...combinedHeaders,
      },
    },
  }

  // IMPORTANT: Always set eventSourceInit with a fetch that does NOT use the
  // timeout wrapper. The EventSource connection is long-lived (stays open indefinitely
  // to receive server-sent events), so applying a 60-second timeout would kill it.
  // The timeout is only meant for individual API requests (POST, auth refresh), not
  // the persistent SSE stream.
  transportOptions.eventSourceInit = {
    fetch: async (url: string | URL, init?: RequestInit) => {
      // Get auth headers from the auth provider
      const authHeaders: Record<string, string> = {}
      const tokens = await authProvider.tokens()
      if (tokens) {
        authHeaders.Authorization = `Bearer ${tokens.access_token}`
      }

      const proxyOptions = getProxyFetchOptions()
      // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
      return fetch(url, {
        ...init,
        ...proxyOptions,
        headers: {
          'User-Agent': getMCPUserAgent(),
          ...authHeaders,
          ...init?.headers,
          ...combinedHeaders,
          Accept: 'text/event-stream',
        },
      })
    },
  }

  return new SSEClientTransport(new URL(serverRef.url), transportOptions)
}

/**
 * TODO (ollie): The memoization here increases complexity by a lot, and im not sure it really improves performance
 * Attempts to connect to a single MCP server
 * @param name Server name
 * @param serverRef Scoped server configuration
 * @returns A wrapped client (either connected or failed)
 */
export const connectToServer = memoize(
  async (
    name: string,
    serverRef: ScopedMcpServerConfig,
    serverStats?: {
      totalServers: number
      stdioCount: number
      sseCount: number
      httpCount: number
      sseIdeCount: number
      wsIdeCount: number
    },
    // Internal: set on the single reconnect after a server rejected the
    // {form, url} elicitation capability at initialize.
    options: { bareElicitation?: boolean; legacyHandshake?: boolean } = {},
  ): Promise<MCPServerConnection> => {
    const connectStartTime = Date.now()
    let inProcessServer:
      | { connect(t: Transport): Promise<void>; close(): Promise<void> }
      | undefined
    if (
      'url' in serverRef &&
      typeof serverRef.url === 'string' &&
      !URL.canParse(serverRef.url)
    ) {
      return {
        name,
        type: 'failed' as const,
        config: serverRef,
        error:
          "'url' is not a valid URL. Update the server's config and reconnect.",
      }
    }
    try {
      let transport

      // The session ingress JWT authenticates to the CCR proxy only; any other
      // server (a repo's .mcp.json, say) must never receive it.
      const sessionIngressToken =
        'url' in serverRef && typeof serverRef.url === 'string' && isCcrProxyUrl(serverRef.url)
          ? getSessionIngressAuthToken()
          : null

      if (isHostOwnedCodexAppsConfig(serverRef)) {
        transport = createCodexAppsTransport(serverRef)
        logMCPDebug(name, `Host-owned Codex Apps transport initialized`)
      } else if (serverRef.type === 'sse') {
        transport = await createSSETransport(name, serverRef)
        logMCPDebug(name, `SSE transport initialized, awaiting connection`)
      } else if (serverRef.type === 'sse-ide') {
        logMCPDebug(name, `Setting up SSE-IDE transport to ${serverRef.url}`)
        // IDE servers don't need authentication
        // TODO: Use the auth token provided in the lockfile
        const proxyOptions = getProxyFetchOptions()
        const transportOptions: SSEClientTransportOptions =
          proxyOptions.dispatcher
            ? {
                eventSourceInit: {
                  fetch: async (url: string | URL, init?: RequestInit) => {
                    // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
                    return fetch(url, {
                      ...init,
                      ...proxyOptions,
                      headers: {
                        'User-Agent': getMCPUserAgent(),
                        ...init?.headers,
                      },
                    })
                  },
                },
              }
            : {}

        transport = new SSEClientTransport(
          new URL(serverRef.url),
          Object.keys(transportOptions).length > 0
            ? transportOptions
            : undefined,
        )
      } else if (serverRef.type === 'ws-ide') {
        const tlsOptions = getWebSocketTLSOptions()
        const wsHeaders = {
          'User-Agent': getMCPUserAgent(),
          ...(serverRef.authToken && {
            'X-Claude-Code-Ide-Authorization': serverRef.authToken,
          }),
        }

        let wsClient: WsClientLike
        if (typeof Bun !== 'undefined') {
          // Bun's WebSocket supports headers/proxy/tls options but the DOM typings don't
          // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
          wsClient = new globalThis.WebSocket(serverRef.url, {
            protocols: ['mcp'],
            headers: wsHeaders,
            proxy: getWebSocketProxyUrl(serverRef.url),
            tls: tlsOptions || undefined,
          } as unknown as string[])
        } else {
          wsClient = await createNodeWsClient(serverRef.url, {
            headers: wsHeaders,
            agent: getWebSocketProxyAgent(serverRef.url),
            ...(tlsOptions || {}),
          })
        }
        transport = new WebSocketTransport(wsClient)
      } else if (serverRef.type === 'ws') {
        logMCPDebug(
          name,
          `Initializing WebSocket transport to ${serverRef.url}`,
        )

        const combinedHeaders = await getMcpServerHeaders(name, serverRef)

        const tlsOptions = getWebSocketTLSOptions()
        const wsHeaders = {
          'User-Agent': getMCPUserAgent(),
          ...(sessionIngressToken && {
            Authorization: `Bearer ${sessionIngressToken}`,
          }),
          ...combinedHeaders,
        }

        // Redact sensitive headers before logging
        const wsHeadersForLogging = mapValues(wsHeaders, (value, key) =>
          key.toLowerCase() === 'authorization' ? '[REDACTED]' : value,
        )

        logMCPDebug(
          name,
          `WebSocket transport options: ${jsonStringify({
            url: serverRef.url,
            headers: wsHeadersForLogging,
            hasSessionAuth: !!sessionIngressToken,
          })}`,
        )

        let wsClient: WsClientLike
        if (typeof Bun !== 'undefined') {
          // Bun's WebSocket supports headers/proxy/tls options but the DOM typings don't
          // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
          wsClient = new globalThis.WebSocket(serverRef.url, {
            protocols: ['mcp'],
            headers: wsHeaders,
            proxy: getWebSocketProxyUrl(serverRef.url),
            tls: tlsOptions || undefined,
          } as unknown as string[])
        } else {
          wsClient = await createNodeWsClient(serverRef.url, {
            headers: wsHeaders,
            agent: getWebSocketProxyAgent(serverRef.url),
            ...(tlsOptions || {}),
          })
        }
        transport = new WebSocketTransport(wsClient)
      } else if (serverRef.type === 'http') {
        logMCPDebug(name, `Initializing HTTP transport to ${serverRef.url}`)
        logMCPDebug(
          name,
          `Node version: ${process.version}, Platform: ${process.platform}`,
        )
        logMCPDebug(
          name,
          `Environment: ${jsonStringify({
            NODE_OPTIONS: process.env.NODE_OPTIONS || 'not set',
            UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || 'default',
            HTTP_PROXY: process.env.HTTP_PROXY || 'not set',
            HTTPS_PROXY: process.env.HTTPS_PROXY || 'not set',
            NO_PROXY: process.env.NO_PROXY || 'not set',
          })}`,
        )

        // Create an auth provider for this server
        const authProvider = new ClaudeAuthProvider(name, serverRef)

        // Get combined headers (static + dynamic)
        const combinedHeaders = await getMcpServerHeaders(name, serverRef)

        // Check if this server has stored OAuth tokens. If so, the SDK's
        // authProvider will set Authorization — don't override with the
        // session ingress token (SDK merges requestInit AFTER authProvider).
        // CCR proxy URLs (ccr_shttp_mcp) have no stored OAuth, so they still
        // get the ingress token. See PR #24454 discussion.
        const hasOAuthTokens = !!(await authProvider.tokens())

        // Use the auth provider with StreamableHTTPClientTransport
        const proxyOptions = getProxyFetchOptions()
        logMCPDebug(
          name,
          `Proxy options: ${proxyOptions.dispatcher ? 'custom dispatcher' : 'default'}`,
        )

        const transportOptions: StreamableHTTPClientTransportOptions = {
          authProvider,
          // Use fresh timeout per request to avoid stale AbortSignal bug.
          // Step-up detection wraps innermost so the 403 is seen before the
          // SDK's handler calls auth() → tokens().
          fetch: wrapFetchWithTimeout(
            wrapFetchWithStepUpDetection(createFetchWithInit(), authProvider),
          ),
          requestInit: {
            ...proxyOptions,
            headers: {
              'User-Agent': getMCPUserAgent(),
              ...(sessionIngressToken &&
                !hasOAuthTokens && {
                  Authorization: `Bearer ${sessionIngressToken}`,
                }),
              ...combinedHeaders,
            },
          },
        }

        // Redact sensitive headers before logging
        const headersForLogging = transportOptions.requestInit?.headers
          ? mapValues(
              transportOptions.requestInit.headers as Record<string, string>,
              (value, key) =>
                key.toLowerCase() === 'authorization' ? '[REDACTED]' : value,
            )
          : undefined

        logMCPDebug(
          name,
          `HTTP transport options: ${jsonStringify({
            url: serverRef.url,
            headers: headersForLogging,
            hasAuthProvider: !!authProvider,
            timeoutMs: MCP_REQUEST_TIMEOUT_MS,
          })}`,
        )

        transport = new StreamableHTTPClientTransport(
          new URL(serverRef.url),
          transportOptions,
        )
        logMCPDebug(name, `HTTP transport created successfully`)
      } else if (serverRef.type === 'sdk') {
        throw new Error('SDK servers should be handled in print.ts')
      } else if (serverRef.type === 'claudeai-proxy') {
        logMCPDebug(
          name,
          `Initializing claude.ai proxy transport for server ${serverRef.id}`,
        )

        const tokens = getClaudeAIOAuthTokens()
        if (!tokens) {
          throw new Error('No claude.ai OAuth token found')
        }

        const oauthConfig = getOauthConfig()
        const proxyUrl = `${oauthConfig.MCP_PROXY_URL}${oauthConfig.MCP_PROXY_PATH.replace('{server_id}', serverRef.id)}`

        logMCPDebug(name, `Using claude.ai proxy at ${proxyUrl}`)

        // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
        const fetchWithAuth = createClaudeAiProxyFetch(globalThis.fetch)

        const proxyOptions = getProxyFetchOptions()
        const transportOptions: StreamableHTTPClientTransportOptions = {
          // Wrap fetchWithAuth with fresh timeout per request
          fetch: wrapFetchWithTimeout(fetchWithAuth),
          requestInit: {
            ...proxyOptions,
            headers: {
              'User-Agent': getMCPUserAgent(),
              'X-Mcp-Client-Session-Id': getSessionId(),
            },
          },
        }

        transport = new StreamableHTTPClientTransport(
          new URL(proxyUrl),
          transportOptions,
        )
        logMCPDebug(name, `claude.ai proxy transport created successfully`)
      } else if (
        // @ts-ignore - recovered code
        (serverRef.type === 'stdio' || !serverRef.type) &&
        isClaudeInChromeMCPServer(name)
      ) {
        // Run the Chrome MCP server in-process to avoid spawning a ~325 MB subprocess
        const { createChromeContext } = await import(
          '../../utils/claudeInChrome/mcpServer.js'
        )
        const { createClaudeForChromeMcpServer } = await import(
          '@ant/claude-for-chrome-mcp'
        )
        const { createLinkedTransportPair } = await import(
          './InProcessTransport.js'
        )
        const context = createChromeContext(serverRef.env)
        // @ts-ignore - recovered code
        inProcessServer = createClaudeForChromeMcpServer(context)
        const [clientTransport, serverTransport] = createLinkedTransportPair()
        await inProcessServer.connect(serverTransport)
        transport = clientTransport
        logMCPDebug(name, `In-process Chrome MCP server started`)
      } else if (
        feature('CHICAGO_MCP') &&
        // @ts-ignore - recovered code
        (serverRef.type === 'stdio' || !serverRef.type) &&
        isComputerUseMCPServer!(name)
      ) {
        // Run the Computer Use MCP server in-process — same rationale as
        // Chrome above. The package's CallTool handler is a stub; real
        // dispatch goes through wrapper.tsx's .call() override.
        const { createComputerUseMcpServerForCli } = await import(
          '../../utils/computerUse/mcpServer.js'
        )
        const { createLinkedTransportPair } = await import(
          './InProcessTransport.js'
        )
        // @ts-ignore - recovered code
        inProcessServer = await createComputerUseMcpServerForCli()
        const [clientTransport, serverTransport] = createLinkedTransportPair()
        await inProcessServer.connect(serverTransport)
        transport = clientTransport
        logMCPDebug(name, `In-process Computer Use MCP server started`)
      // @ts-ignore - recovered code
      } else if (serverRef.type === 'stdio' || !serverRef.type) {
        const finalCommand =
          process.env.CLAUDE_CODE_SHELL_PREFIX || serverRef.command
        const finalArgs = process.env.CLAUDE_CODE_SHELL_PREFIX
          ? [[serverRef.command, ...serverRef.args].join(' ')]
          : [...serverRef.args]
        transport = new InBandProbeStdioTransport({
          command: finalCommand,
          args: finalArgs,
          env: {
            ...subprocessEnv(),
            ...serverRef.env,
          } as Record<string, string>,
          stderr: 'pipe', // prevents error output from the MCP server from printing to the UI
        })
      } else {
        // @ts-ignore - recovered code
        throw new Error(`Unsupported server type: ${serverRef.type}`)
      }

      // Set up stderr logging for stdio transport before connecting in case there are any stderr
      // outputs emitted during the connection start (this can be useful for debugging failed connections).
      // Store handler reference for cleanup to prevent memory leaks
      let stderrHandler: ((data: Buffer) => void) | undefined
      let stderrOutput = ''
      if (serverRef.type === 'stdio' || !serverRef.type) {
        const stdioTransport = transport as StdioClientTransport
        if (stdioTransport.stderr) {
          stderrHandler = (data: Buffer) => {
            // Cap stderr accumulation to prevent unbounded memory growth
            if (stderrOutput.length < 64 * 1024 * 1024) {
              try {
                stderrOutput += data.toString()
              } catch {
                // Ignore errors from exceeding max string length
              }
            }
          }
          stdioTransport.stderr.on('data', stderrHandler)
        }
      }

      const createClient = (
        negotiationTransport: McpNegotiationTransport = inProcessServer
          ? 'in-process'
          : serverRef.type === 'stdio' || !serverRef.type
            ? 'stdio'
            : serverRef.type === 'http' || serverRef.type === 'claudeai-proxy'
              ? serverRef.type
              : 'legacy-only',
      ) => {
        const newClient = new Client(
          {
            name: 'claude-code',
            title: 'Claude Code',
            version: MACRO.VERSION ?? 'unknown',
            description: "Anthropic's agentic coding tool",
            websiteUrl: PRODUCT_URL,
          },
          {
            capabilities: getMcpClientCapabilities(
              serverRef,
              options.bareElicitation === true,
            ),
            versionNegotiation: options.legacyHandshake
              ? { mode: 'legacy' }
              : getMcpVersionNegotiation(negotiationTransport, serverRef),
          },
        )
        newClient.setRequestHandler('roots/list', async () => {
          logMCPDebug(name, `Received ListRoots request from server`)
          return getMcpRoots()
        })
        return newClient
      }
      let client = createClient()

      // Add debug logging for client events if available
      if (serverRef.type === 'http') {
        logMCPDebug(name, `Client created, setting up request handler`)
      }

      // Add a timeout to connection attempts to prevent tests from hanging indefinitely
      logMCPDebug(
        name,
        `Starting connection with timeout of ${getConnectionTimeoutMs()}ms`,
      )

      // For HTTP transport, try a basic connectivity test first
      if (serverRef.type === 'http') {
        logMCPDebug(name, `Testing basic HTTP connectivity to ${serverRef.url}`)
        try {
          const testUrl = new URL(serverRef.url)
          logMCPDebug(
            name,
            `Parsed URL: host=${testUrl.hostname}, port=${testUrl.port || 'default'}, protocol=${testUrl.protocol}`,
          )

          // Log DNS resolution attempt
          if (
            testUrl.hostname === '127.0.0.1' ||
            testUrl.hostname === 'localhost'
          ) {
            logMCPDebug(name, `Using loopback address: ${testUrl.hostname}`)
          }
        } catch (urlError) {
          logMCPDebug(name, `Failed to parse URL: ${urlError}`)
        }
      }

      const connectWithTimeout = (timeoutMs: number) => {
        prepareMcpWireTransport(transport, name)
        if (feature('KAIROS') || feature('KAIROS_CHANNELS')) {
          prepareChannelTransport(transport)
        }
        const connectPromise = client.connect(transport)
        const timeoutPromise = new Promise<never>((_, reject) => {
          const timeoutId = setTimeout(() => {
            const elapsed = Date.now() - connectStartTime
            logMCPDebug(
              name,
              `Connection timeout triggered after ${elapsed}ms (limit: ${getConnectionTimeoutMs()}ms)`,
            )
            if (inProcessServer) {
              inProcessServer.close().catch(() => {})
            }
            transport.close().catch(() => {})
            reject(
              new TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS(
                `MCP server "${name}" connection timed out after ${getConnectionTimeoutMs()}ms`,
                'MCP connection timeout',
              ),
            )
          }, timeoutMs)

          // Clean up timeout if connect resolves or rejects
          connectPromise.then(
            () => {
              clearTimeout(timeoutId)
            },
            _error => {
              clearTimeout(timeoutId)
            },
          )
        })
        return Promise.race([connectPromise, timeoutPromise])
      }

      try {
        try {
          await connectWithTimeout(getConnectionTimeoutMs())
        } catch (error) {
          if (
            serverRef.type !== 'http' ||
            !isLegacySseFallbackError(error) ||
            isElicitationCapabilityRejection(error) ||
            !getFeatureValue_CACHED_MAY_BE_STALE(
              'tengu_mcp_legacy_sse_fallback',
              true,
            )
          ) {
            throw error
          }
          logMCPDebug(
            name,
            `initialize POST rejected (${errorMessage(error)}); trying legacy HTTP+SSE`,
          )
          await transport.close().catch(() => {})
          transport = await createSSETransport(name, serverRef)
          client = createClient('legacy-only')
          try {
            await connectWithTimeout(
              Math.max(
                1000,
                getConnectionTimeoutMs() - (Date.now() - connectStartTime),
              ),
            )
          } catch (sseError) {
            // A server that refused the POST outright (405) and then asks for
            // auth on its SSE stream needs auth; otherwise the POST failure is
            // the more useful error.
            if (sseError instanceof UnauthorizedError && error.status === 405) {
              throw sseError
            }
            logMCPDebug(
              name,
              `legacy HTTP+SSE not confirmed (${errorMessage(sseError)}); surfacing the POST failure`,
            )
            throw error
          }
          logMCPDebug(name, 'connected over legacy HTTP+SSE')
        }
        if (stderrOutput) {
          logMCPError(name, `Server stderr: ${stderrOutput}`)
          stderrOutput = '' // Release accumulated string to prevent memory growth
        }
        const elapsed = Date.now() - connectStartTime
        logMCPDebug(
          name,
          `Successfully connected (transport: ${serverRef.type || 'stdio'}, protocol: ${client.getNegotiatedProtocolVersion()}) in ${elapsed}ms`,
        )
      } catch (error) {
        const elapsed = Date.now() - connectStartTime
        // SSE-specific error logging
        if (serverRef.type === 'sse' && error instanceof Error) {
          logMCPDebug(
            name,
            `SSE Connection failed after ${elapsed}ms: ${jsonStringify({
              url: serverRef.url,
              error: error.message,
              errorType: error.constructor.name,
              stack: error.stack,
            })}`,
          )
          logMCPError(name, error)

          if (error instanceof UnauthorizedError) {
            return handleRemoteAuthFailure(name, serverRef, 'sse')
          }
        } else if (serverRef.type === 'http' && error instanceof Error) {
          const errorObj = error as Error & {
            cause?: unknown
            code?: string
            errno?: string | number
            syscall?: string
          }
          logMCPDebug(
            name,
            `HTTP Connection failed after ${elapsed}ms: ${error.message} (code: ${errorObj.code || 'none'}, errno: ${errorObj.errno || 'none'})`,
          )
          logMCPError(name, error)

          if (error instanceof UnauthorizedError) {
            return handleRemoteAuthFailure(name, serverRef, 'http')
          }
        } else if (
          serverRef.type === 'claudeai-proxy' &&
          error instanceof Error
        ) {
          logMCPDebug(
            name,
            `claude.ai proxy connection failed after ${elapsed}ms: ${error.message}`,
          )
          logMCPError(name, error)

          if (getHttpErrorStatus(error) === 401) {
            return handleRemoteAuthFailure(name, serverRef, 'claudeai-proxy')
          }
        } else if (
          serverRef.type === 'sse-ide' ||
          serverRef.type === 'ws-ide'
        ) {
          logEvent('tengu_mcp_ide_server_connection_failed', {
            connectionDurationMs: elapsed,
          })
        }
        if (inProcessServer) {
          inProcessServer.close().catch(() => {})
        }
        transport.close().catch(() => {})
        if (stderrOutput) {
          logMCPError(name, `Server stderr: ${stderrOutput}`)
        }
        if (
          !options.bareElicitation &&
          isElicitationCapabilityRejection(error) &&
          'url' in getMcpClientCapabilities(serverRef, false).elicitation
        ) {
          logMCPDebug(
            name,
            'server rejected elicitation form and url at initialize (Java MCP SDK 0.17.0 or older); reconnecting once without elicitation form and url',
          )
          connectToServer.cache.delete(getServerCacheKey(name, serverRef))
          return connectToServer(name, serverRef, serverStats, {
            ...options,
            bareElicitation: true,
          })
        }
        if (
          !options.legacyHandshake &&
          transport instanceof InBandProbeStdioTransport &&
          error instanceof SdkError &&
          (error.code === SdkErrorCode.EraNegotiationFailed ||
            error.code === SdkErrorCode.ConnectionClosed)
        ) {
          logMCPDebug(
            name,
            'server exited after the server/discover probe; starting it again with the legacy handshake',
          )
          connectToServer.cache.delete(getServerCacheKey(name, serverRef))
          return connectToServer(name, serverRef, serverStats, {
            ...options,
            legacyHandshake: true,
          })
        }
        // "Connection closed" alone hides why a stdio server died (e.g. a
        // missing token); carry the last stderr lines into the status error.
        const reason = stderrOutput && stderrFailureReason(stderrOutput)
        if (reason && error instanceof Error) {
          error.message = `${error.message}: ${reason}`
        }
        throw error
      }

      liveMcpClients.add(client)
      if (stderrHandler) stdioStderrAfterConnect.set(client, () => stderrOutput)
      const capabilities = client.getServerCapabilities()
      const serverVersion = client.getServerVersion()
      const instructions = getMcpServerInstructions(client.getInstructions(), name)

      // Log successful connection details
      logMCPDebug(
        name,
        `Connection established with capabilities: ${jsonStringify({
          hasTools: !!capabilities?.tools,
          hasPrompts: !!capabilities?.prompts,
          hasResources: !!capabilities?.resources,
          hasResourceSubscribe: !!capabilities?.resources?.subscribe,
          serverVersion: serverVersion || 'unknown',
        })}`,
      )
      logForDebugging(
        `[MCP] Server "${name}" connected with subscribe=${!!capabilities?.resources?.subscribe}`,
      )

      // Register default elicitation handler that returns cancel during the
      // window before registerElicitationHandler overwrites it in
      // onConnectionAttempt (useManageMCPConnections).
      client.setRequestHandler('elicitation/create', async request => {
        logMCPDebug(
          name,
          `Elicitation request received during initialization: ${jsonStringify(request)}`,
        )
        return { action: 'cancel' as const }
      })

      if (serverRef.type === 'sse-ide' || serverRef.type === 'ws-ide') {
        const ideConnectionDurationMs = Date.now() - connectStartTime
        logEvent('tengu_mcp_ide_server_connection_succeeded', {
          connectionDurationMs: ideConnectionDurationMs,
          serverVersion:
            serverVersion as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        })
        try {
          void maybeNotifyIDEConnected(client)
        } catch (error) {
          logMCPError(
            name,
            `Failed to send ide_connected notification: ${error}`,
          )
        }
      }

      // Enhanced connection drop detection and logging for all transport types
      const connectionStartTime = Date.now()
      let hasErrorOccurred = false

      // Store original handlers
      const originalOnerror = client.onerror
      const originalOnclose = client.onclose

      // The SDK's transport calls onerror on connection failures but doesn't call onclose,
      // which CC uses to trigger reconnection. We bridge this gap by tracking consecutive
      // terminal errors and manually closing after MAX_ERRORS_BEFORE_RECONNECT failures.
      let consecutiveConnectionErrors = 0
      const MAX_ERRORS_BEFORE_RECONNECT = 3

      // Guard against re-entry: close() aborts in-flight streams which may fire
      // onerror again before the close chain completes.
      let hasTriggeredClose = false

      // client.close() → transport.close() → transport.onclose → SDK's _onclose():
      // rejects all pending request handlers (so hung callTool() promises fail with
      // SdkError ConnectionClosed) and then invokes our client.onclose
      // handler below (which clears the memo cache so the next call reconnects).
      // Calling client.onclose?.() directly would only clear the cache — pending
      // tool calls would stay hung.
      const closeTransportAndRejectPending = (reason: string) => {
        if (hasTriggeredClose) return
        hasTriggeredClose = true
        logMCPDebug(name, `Closing transport (${reason})`)
        void client.close().catch(e => {
          logMCPDebug(name, `Error during close: ${errorMessage(e)}`)
        })
      }

      const isTerminalConnectionError = (msg: string): boolean => {
        return (
          msg.includes('ECONNRESET') ||
          msg.includes('ETIMEDOUT') ||
          msg.includes('EPIPE') ||
          msg.includes('EHOSTUNREACH') ||
          msg.includes('ECONNREFUSED') ||
          msg.includes('Body Timeout Error') ||
          msg.includes('terminated') ||
          // SDK SSE reconnection intermediate errors — may be wrapped around the
          // actual network error, so the substrings above won't match
          msg.includes('SSE stream disconnected') ||
          msg.includes('Failed to reconnect SSE stream')
        )
      }

      // Enhanced error handler with detailed logging
      client.onerror = (error: Error) => {
        const uptime = Date.now() - connectionStartTime
        hasErrorOccurred = true
        const transportType = serverRef.type || 'stdio'

        // Log the connection drop with context
        logMCPDebug(
          name,
          `${transportType.toUpperCase()} connection dropped after ${Math.floor(uptime / 1000)}s uptime`,
        )

        // Log specific error details for debugging
        if (error.message) {
          if (error.message.includes('ECONNRESET')) {
            logMCPDebug(
              name,
              `Connection reset - server may have crashed or restarted`,
            )
          } else if (error.message.includes('ETIMEDOUT')) {
            logMCPDebug(
              name,
              `Connection timeout - network issue or server unresponsive`,
            )
          } else if (error.message.includes('ECONNREFUSED')) {
            logMCPDebug(name, `Connection refused - server may be down`)
          } else if (error.message.includes('EPIPE')) {
            logMCPDebug(
              name,
              `Broken pipe - server closed connection unexpectedly`,
            )
          } else if (error.message.includes('EHOSTUNREACH')) {
            logMCPDebug(name, `Host unreachable - network connectivity issue`)
          } else if (error.message.includes('ESRCH')) {
            logMCPDebug(
              name,
              `Process not found - stdio server process terminated`,
            )
          } else if (error.message.includes('spawn')) {
            logMCPDebug(
              name,
              `Failed to spawn process - check command and permissions`,
            )
          } else {
            logMCPDebug(name, `Connection error: ${error.message}`)
          }
        }

        // For HTTP transports, detect session expiry (404 + JSON-RPC -32001)
        // and close the transport so pending tool calls reject and the next
        // call reconnects with a fresh session ID.
        if (
          (transportType === 'http' || transportType === 'claudeai-proxy') &&
          isMcpSessionExpiredError(error)
        ) {
          logMCPDebug(
            name,
            `MCP session expired (server returned 404 with session-not-found), triggering reconnection`,
          )
          closeTransportAndRejectPending('session expired')
          if (originalOnerror) {
            originalOnerror(error)
          }
          return
        }

        // For remote transports (SSE/HTTP), track terminal connection errors
        // and trigger reconnection via close if we see repeated failures.
        if (
          transportType === 'sse' ||
          transportType === 'http' ||
          transportType === 'claudeai-proxy'
        ) {
          // The SDK's StreamableHTTP transport fires this after exhausting its
          // own SSE reconnect attempts (default maxRetries: 2) — but it never
          // calls onclose, so pending callTool() promises hang indefinitely.
          // This is the definitive "transport gave up" signal.
          if (error.message.includes('Maximum reconnection attempts')) {
            closeTransportAndRejectPending('SSE reconnection exhausted')
            if (originalOnerror) {
              originalOnerror(error)
            }
            return
          }

          if (isTerminalConnectionError(error.message)) {
            consecutiveConnectionErrors++
            logMCPDebug(
              name,
              `Terminal connection error ${consecutiveConnectionErrors}/${MAX_ERRORS_BEFORE_RECONNECT}`,
            )

            if (consecutiveConnectionErrors >= MAX_ERRORS_BEFORE_RECONNECT) {
              consecutiveConnectionErrors = 0
              closeTransportAndRejectPending('max consecutive terminal errors')
            }
          } else {
            // Non-terminal error (e.g., transient issue), reset counter
            consecutiveConnectionErrors = 0
          }
        }

        // Call original handler
        if (originalOnerror) {
          originalOnerror(error)
        }
      }

      // Enhanced close handler with connection drop context
      client.onclose = () => {
        liveMcpClients.delete(client)
        const uptime = Date.now() - connectionStartTime
        const transportType = serverRef.type ?? 'unknown'

        logMCPDebug(
          name,
          `${transportType.toUpperCase()} connection closed after ${Math.floor(uptime / 1000)}s (${hasErrorOccurred ? 'with errors' : 'cleanly'})`,
        )

        // Clear the memoization cache so next operation reconnects
        const key = getServerCacheKey(name, serverRef)

        // Also clear fetch caches (keyed by server name). Reconnection
        // creates a new connection object; without clearing, the next
        // fetch would return stale tools/resources from the old connection.
        clearFetchToolsCache(name)
        clearFetchResourcesCache(name)
        fetchCommandsForClient.cache.delete(name)
        if (feature('MCP_SKILLS')) {
          fetchMcpSkillsForClient!.clearCacheForServer(name)
        }

        connectToServer.cache.delete(key)
        logMCPDebug(name, `Cleared connection cache for reconnection`)

        if (originalOnclose) {
          originalOnclose()
        }
      }

      const cleanup = async () => {
        // In-process servers (e.g. Chrome MCP) don't have child processes or stderr
        if (inProcessServer) {
          try {
            await inProcessServer.close()
          } catch (error) {
            logMCPDebug(name, `Error closing in-process server: ${error}`)
          }
          try {
            await client.close()
          } catch (error) {
            logMCPDebug(name, `Error closing client: ${error}`)
          }
          return
        }

        // Remove stderr event listener to prevent memory leaks
        if (stderrHandler && (serverRef.type === 'stdio' || !serverRef.type)) {
          const stdioTransport = transport as StdioClientTransport
          stdioTransport.stderr?.off('data', stderrHandler)
        }

        // For stdio transports (type omitted defaults to stdio), explicitly terminate the child.
        // StdioClientTransport.close() ends stdin, waits 2s, sends SIGTERM, waits 2s, then
        // SIGKILL — too slow to finish before CLI exit, and many servers (especially Docker
        // containers) need SIGINT to shut down gracefully.
        if (serverRef.type === 'stdio' || !serverRef.type) {
          try {
            const stdioTransport = transport as StdioClientTransport
            const childPid = stdioTransport.pid

            if (childPid) {
              // Launchers like `bun run` (fakechat, telegram) do not pass signals on, so
              // signal the processes they started too, as Ctrl+C reaches a whole job.
              const descendants = await listDescendantPids(childPid)
              const signalDescendants = (signal: NodeJS.Signals) => {
                for (const pid of descendants) {
                  try {
                    process.kill(pid, signal)
                  } catch {
                    // Already exited
                  }
                }
              }
              logMCPDebug(name, 'Sending SIGINT to MCP server process')

              // First try SIGINT (like Ctrl+C)
              try {
                process.kill(childPid, 'SIGINT')
                signalDescendants('SIGINT')
              } catch (error) {
                logMCPDebug(name, `Error sending SIGINT: ${error}`)
                return
              }

              // Wait for graceful shutdown with rapid escalation (total 500ms to keep CLI responsive)
              await new Promise<void>(async resolve => {
                let resolved = false

                // Set up a timer to check if process still exists
                const checkInterval = setInterval(() => {
                  try {
                    // process.kill(pid, 0) checks if process exists without killing it
                    process.kill(childPid, 0)
                  } catch {
                    // Process no longer exists
                    if (!resolved) {
                      resolved = true
                      clearInterval(checkInterval)
                      clearTimeout(failsafeTimeout)
                      logMCPDebug(name, 'MCP server process exited cleanly')
                      resolve()
                    }
                  }
                }, 50)

                // Absolute failsafe: clear interval after 600ms no matter what
                const failsafeTimeout = setTimeout(() => {
                  if (!resolved) {
                    resolved = true
                    clearInterval(checkInterval)
                    logMCPDebug(
                      name,
                      'Cleanup timeout reached, stopping process monitoring',
                    )
                    resolve()
                  }
                }, 600)

                try {
                  // Wait 100ms for SIGINT to work (usually much faster)
                  await sleep(100)

                  if (!resolved) {
                    // Check if process still exists
                    try {
                      process.kill(childPid, 0)
                      // Process still exists, SIGINT failed, try SIGTERM
                      logMCPDebug(
                        name,
                        'SIGINT failed, sending SIGTERM to MCP server process',
                      )
                      try {
                        process.kill(childPid, 'SIGTERM')
                        signalDescendants('SIGTERM')
                      } catch (termError) {
                        logMCPDebug(name, `Error sending SIGTERM: ${termError}`)
                        resolved = true
                        clearInterval(checkInterval)
                        clearTimeout(failsafeTimeout)
                        resolve()
                        return
                      }
                    } catch {
                      // Process already exited
                      resolved = true
                      clearInterval(checkInterval)
                      clearTimeout(failsafeTimeout)
                      resolve()
                      return
                    }

                    // Wait 400ms for SIGTERM to work (slower than SIGINT, often used for cleanup)
                    await sleep(400)

                    if (!resolved) {
                      // Check if process still exists
                      try {
                        process.kill(childPid, 0)
                        // Process still exists, SIGTERM failed, force kill with SIGKILL
                        logMCPDebug(
                          name,
                          'SIGTERM failed, sending SIGKILL to MCP server process',
                        )
                        try {
                          process.kill(childPid, 'SIGKILL')
                          signalDescendants('SIGKILL')
                        } catch (killError) {
                          logMCPDebug(
                            name,
                            `Error sending SIGKILL: ${killError}`,
                          )
                        }
                      } catch {
                        // Process already exited
                        resolved = true
                        clearInterval(checkInterval)
                        clearTimeout(failsafeTimeout)
                        resolve()
                      }
                    }
                  }

                  // Final timeout - always resolve after 500ms max (total cleanup time)
                  if (!resolved) {
                    resolved = true
                    clearInterval(checkInterval)
                    clearTimeout(failsafeTimeout)
                    resolve()
                  }
                } catch {
                  // Handle any errors in the escalation sequence
                  if (!resolved) {
                    resolved = true
                    clearInterval(checkInterval)
                    clearTimeout(failsafeTimeout)
                    resolve()
                  }
                }
              })
            }
          } catch (processError) {
            logMCPDebug(name, `Error terminating process: ${processError}`)
          }
        }

        // Close the client connection (which also closes the transport)
        try {
          await client.close()
        } catch (error) {
          logMCPDebug(name, `Error closing client: ${error}`)
        }
      }

      // Register cleanup for all transport types - even network transports might need cleanup
      // This ensures all MCP servers get properly terminated, not just stdio ones
      const cleanupUnregister = registerCleanup(cleanup)

      // Create the wrapped cleanup that includes unregistering
      const wrappedCleanup = async () => {
        cleanupUnregister?.()
        await cleanup()
      }

      const connectionDurationMs = Date.now() - connectStartTime
      logEvent('tengu_mcp_server_connection_succeeded', {
        connectionDurationMs,
        transportType: (serverRef.type ??
          'stdio') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        totalServers: serverStats?.totalServers,
        stdioCount: serverStats?.stdioCount,
        sseCount: serverStats?.sseCount,
        httpCount: serverStats?.httpCount,
        sseIdeCount: serverStats?.sseIdeCount,
        wsIdeCount: serverStats?.wsIdeCount,
        ...mcpBaseUrlAnalytics(serverRef),
      })
      return {
        name,
        client,
        type: 'connected' as const,
        capabilities: capabilities ?? {},
        serverInfo: serverVersion,
        instructions,
        config: serverRef,
        cleanup: wrappedCleanup,
      }
    } catch (error) {
      const connectionDurationMs = Date.now() - connectStartTime
      logEvent('tengu_mcp_server_connection_failed', {
        connectionDurationMs,
        totalServers: serverStats?.totalServers || 1,
        stdioCount:
          serverStats?.stdioCount || (serverRef.type === 'stdio' ? 1 : 0),
        sseCount: serverStats?.sseCount || (serverRef.type === 'sse' ? 1 : 0),
        httpCount:
          serverStats?.httpCount || (serverRef.type === 'http' ? 1 : 0),
        sseIdeCount:
          serverStats?.sseIdeCount || (serverRef.type === 'sse-ide' ? 1 : 0),
        wsIdeCount:
          serverStats?.wsIdeCount || (serverRef.type === 'ws-ide' ? 1 : 0),
        transportType: (serverRef.type ??
          'stdio') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        ...mcpBaseUrlAnalytics(serverRef),
      })
      logMCPDebug(
        name,
        `Connection failed after ${connectionDurationMs}ms: ${errorMessage(error)}`,
      )
      logMCPError(name, `Connection failed: ${errorMessage(error)}`)

      if (inProcessServer) {
        inProcessServer.close().catch(() => {})
      }
      let message = errorMessage(error)
      if (error instanceof SdkHttpError) {
        // Official 2.1.329 wording for these two answers to the first POST.
        if (serverRef.type === 'http' && error.status === 404) {
          message = `MCP endpoint not found at ${new URL(serverRef.url).origin}. Check the URL in your MCP config.`
        } else if (error.code === SdkErrorCode.EraNegotiationFailed) {
          message = `HTTP ${error.status}: ${POST_ERROR_PREFIX}${error.data.text ?? ''}`
        }
      }
      return {
        name,
        type: 'failed' as const,
        config: serverRef,
        // Official 2.1.292 exposes the server's message, retaining its own text.
        error: message,
      }
    }
  },
  getServerCacheKey,
)

/**
 * Clears the memoize cache for a specific server
 * @param name Server name
 * @param serverRef Server configuration
 */
export async function clearServerCache(
  name: string,
  serverRef: ScopedMcpServerConfig,
): Promise<void> {
  const key = getServerCacheKey(name, serverRef)

  try {
    const wrappedClient = await connectToServer.cache.get(key)

    if (wrappedClient?.type === 'connected') {
      await wrappedClient.cleanup()
    }
  } catch {
    // Ignore errors - server might have failed to connect
  }

  // Clear from cache (both connection and fetch caches so reconnect
  // fetches fresh tools/resources/commands instead of stale ones)
  connectToServer.cache.delete(key)
  clearFetchToolsCache(name)
  clearFetchResourcesCache(name)
  fetchCommandsForClient.cache.delete(name)
  if (feature('MCP_SKILLS')) {
    fetchMcpSkillsForClient!.clearCacheForServer(name)
  }
}

/**
 * Ensures a valid connected client for an MCP server.
 * For most server types, uses the memoization cache if available, or reconnects
 * if the cache was cleared (e.g., after onclose). This ensures tool/resource
 * calls always use a valid connection.
 *
 * SDK MCP servers run in-process and are handled separately via setupSdkMcpClients,
 * so they are returned as-is without going through connectToServer.
 *
 * @param client The connected MCP server client
 * @returns Connected MCP server client (same or reconnected)
 * @throws Error if server cannot be connected
 */
export async function ensureConnectedClient(
  client: ConnectedMCPServer,
): Promise<ConnectedMCPServer> {
  // SDK MCP servers run in-process and are handled separately via setupSdkMcpClients
  if (client.config.type === 'sdk') {
    return client
  }

  const connectedClient = await connectToServer(client.name, client.config)
  if (connectedClient.type !== 'connected') {
    throw new TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS(
      `MCP server "${client.name}" is not connected`,
      'MCP server not connected',
    )
  }
  return connectedClient
}

export function findMCPConnectionForMod(
  connections: readonly MCPServerConnection[],
  server: string,
): MCPServerConnection {
  const exact = connections.find(connection => connection.name === server)
  if (exact) return exact
  const normalized = normalizeNameForMCP(server)
  const matches = connections.filter(connection =>
    normalizeNameForMCP(connection.name) === normalized,
  )
  if (matches.length > 1)
    throw new Error(`Ambiguous MCP server "${server}": ${matches.map(connection => connection.name).join(', ')}`)
  if (matches[0]) return matches[0]
  const available = connections.map(connection => connection.name).join(', ')
  throw new Error(`Unknown MCP server "${server}"${available ? `; available servers: ${available}` : ''}`)
}

export async function callMCPToolForMod(
  connection: MCPServerConnection,
  tool: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{ content: Awaited<ReturnType<Client['callTool']>>['content']; isError: boolean; structuredContent?: unknown }> {
  signal.throwIfAborted()
  if (connection.type === 'disabled' || connection.type === 'needs-auth' || connection.type === 'failed')
    throw new Error(`MCP server "${connection.name}" is ${connection.type}`)
  const connected = connection.type === 'connected'
    ? await ensureConnectedClient(connection)
    : connection.config.type === 'sdk'
      ? await connectToServer.cache.get(getServerCacheKey(connection.name, connection.config))
      : await connectToServer(connection.name, connection.config)
  signal.throwIfAborted()
  if (connected?.type !== 'connected')
    throw new Error(`MCP server "${connection.name}" is ${connection.type}`)
  const result = await connected.client.callTool(
    { name: tool, arguments: args },
    { signal, timeout: getMcpToolTimeoutMs(connected.config) },
  )
  return {
    content: result.content,
    isError: result.isError === true,
    ...(!Object.hasOwn(result, 'structuredContent') ? {} : { structuredContent: result.structuredContent }),
  }
}

/**
 * Compares two MCP server configurations to determine if they are equivalent.
 * Used to detect when a server needs to be reconnected due to config changes.
 */
export function areMcpConfigsEqual(
  a: ScopedMcpServerConfig,
  b: ScopedMcpServerConfig,
): boolean {
  // Quick type check first
  if (a.type !== b.type) return false
  if (
    isHostOwnedCodexAppsConfig(a) !== isHostOwnedCodexAppsConfig(b)
  ) {
    return false
  }

  // Compare by serializing - this handles all config variations
  // We exclude 'scope' from comparison since it's metadata, not connection config
  const { scope: _scopeA, ...configA } = a
  const { scope: _scopeB, ...configB } = b
  return jsonStringify(configA) === jsonStringify(configB)
}

// Max cache size for fetch* caches. Keyed by server name (stable across
// reconnects), bounded to prevent unbounded growth with many MCP servers.
const MCP_FETCH_CACHE_SIZE = 20

const MAX_MCP_LIST_PAGES = 20

async function requestAllPages<Page extends { nextCursor?: string }, Item>(
  client: Client,
  serverName: string,
  method: 'tools/list' | 'resources/list' | 'prompts/list',
  pickItems: (page: Page) => Item[] | undefined,
): Promise<Item[]> {
  const items: Item[] = []
  let cursor: string | undefined
  let pageCount = 0
  const logPaginated = (outcome: 'complete' | 'capped' | 'error') =>
    logEvent('tengu_mcp_list_paginated', {
      method:
        method as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      pageCount,
      itemCount: items.length,
      outcome:
        outcome as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
  try {
    do {
      const page = (await client.request(
        { method, ...(cursor && { params: { cursor } }) },
      )) as unknown as Page
      pageCount++
      items.push(...(pickItems(page) ?? []))
      cursor = page.nextCursor
    } while (cursor && pageCount < MAX_MCP_LIST_PAGES)
  } catch (error) {
    if (pageCount > 0) logPaginated('error')
    throw error
  }
  if (cursor) {
    logMCPDebug(
      serverName,
      `${method} still returning nextCursor after ${MAX_MCP_LIST_PAGES} pages; stopping`,
    )
  }
  if (pageCount > 1) logPaginated(cursor ? 'capped' : 'complete')
  return items
}

const CODEX_APPS_FETCH_CACHE_SUFFIX = '#host-owned-codex-apps'

export function getFetchToolsCacheKey(client: MCPServerConnection): string {
  return client.type === 'connected' && isHostOwnedCodexAppsConfig(client.config)
    ? `${client.name}${CODEX_APPS_FETCH_CACHE_SUFFIX}`
    : client.name
}

// tools/list_changed refreshes that have started but not yet reached app state.
const toolListRefreshes = new Map<string, Promise<void>>()

/**
 * Remembers a tools/list_changed refresh while it runs, so a call to a tool
 * the server has just announced can wait for it instead of failing.
 */
export function trackToolListRefresh(
  serverName: string,
  refresh: Promise<void>,
): Promise<void> {
  toolListRefreshes.set(serverName, refresh)
  void refresh.finally(() => {
    if (toolListRefreshes.get(serverName) === refresh) {
      toolListRefreshes.delete(serverName)
    }
  })
  return refresh
}

export function getToolListRefresh(
  serverName: string,
): Promise<void> | undefined {
  return toolListRefreshes.get(serverName)
}

export function clearFetchToolsCache(name: string): void {
  fetchToolsForClient.cache.delete(name)
  fetchToolsForClient.cache.delete(
    `${name}${CODEX_APPS_FETCH_CACHE_SUFFIX}`,
  )
}

function getFetchResourcesCacheKey(client: MCPServerConnection): string {
  return client.type === 'connected' && isHostOwnedCodexAppsConfig(client.config)
    ? `${client.name}${CODEX_APPS_FETCH_CACHE_SUFFIX}`
    : client.name
}

export function clearFetchResourcesCache(name: string): void {
  fetchResourcesForClient.cache.delete(name)
  fetchResourcesForClient.cache.delete(
    `${name}${CODEX_APPS_FETCH_CACHE_SUFFIX}`,
  )
}

/**
 * Encode MCP tool input for the auto-mode security classifier.
 * Exported so the auto-mode eval scripts can mirror production encoding
 * for `mcp__*` tool stubs without duplicating this logic.
 */
export function mcpToolInputToAutoClassifierInput(
  input: Record<string, unknown>,
  toolName: string,
): string {
  const keys = Object.keys(input)
  return keys.length > 0
    ? keys.map(k => `${k}=${String(input[k])}`).join(' ')
    : toolName
}

export function parseMcpToolMaxResultSizeChars(
  meta?: Record<string, unknown>,
): { maxResultSizeChars: number; explicit: boolean } {
  const rawMaxChars = meta?.['anthropic/maxResultSizeChars']
  if (
    typeof rawMaxChars === 'number' &&
    Number.isFinite(rawMaxChars) &&
    rawMaxChars >= 1
  ) {
    return {
      maxResultSizeChars: Math.min(
        Math.floor(rawMaxChars),
        MAX_MCP_RESULT_SIZE_CHARS_CEILING,
      ),
      explicit: true,
    }
  }
  return {
    maxResultSizeChars: DEFAULT_MAX_RESULT_SIZE_CHARS,
    explicit: false,
  }
}

function getConfiguredAutoBackgroundMs(): number | undefined {
  const raw = process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS
  if (!raw || raw === '0') return undefined
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

export const fetchToolsForClient = memoizeWithLRU(
  async (client: MCPServerConnection): Promise<Tool[]> => {
    if (client.type !== 'connected') return []
    if (getHostOwnedCodexAppsKind(client.config) === 'plugins') return []

    try {
      if (!client.capabilities?.tools) {
        return []
      }

      const tools = await requestAllPages(
        client.client,
        client.name,
        'tools/list',
        (page: ListToolsResult) => page.tools,
      )

      // Sanitize tool data from MCP server
      const toolsToProcess = recursivelySanitizeUnicode(tools)

      // Check if we should skip the mcp__ prefix for SDK MCP servers
      const skipPrefix =
        client.config.type === 'sdk' &&
        isEnvTruthy(process.env.CLAUDE_AGENT_SDK_MCP_NO_PREFIX)

      // Convert MCP tools to our Tool format, isolating individual malformed schemas
      return toolsToProcess
        .flatMap((tool): Tool[] => {
          const connectorInfo =
            getHostOwnedCodexAppsKind(client.config) === 'connectors'
              ? readCodexAppsConnectorInfo(tool._meta)
              : undefined
          const appsNames = connectorInfo
            ? buildCodexAppsModelToolName(tool.name, connectorInfo)
            : undefined
          const fullyQualifiedName =
            appsNames?.name ?? buildMcpToolName(client.name, tool.name)
          const modelToolName = skipPrefix ? tool.name : fullyQualifiedName

          const validated = validateAndNormalizeMcpToolSchema({
            serverName: client.name,
            toolName: tool.name,
            modelToolName,
            fullyQualifiedName,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })
          if (!validated) {
            return []
          }

          const uiMeta = toolUiMeta(tool._meta)
          const parsedMaxResultSize = parseMcpToolMaxResultSizeChars(tool._meta)
          const explicitMaxResultSizeChars = parsedMaxResultSize.explicit
            ? parsedMaxResultSize.maxResultSizeChars
            : undefined
          const toolTaskSupport = (
            tool as { execution?: { taskSupport?: McpToolTaskSupport } }
          ).execution?.taskSupport
          const normalizedDescription = validated.description ?? ''

          return [
            {
              ...MCPTool,
              // In skip-prefix mode, use the original name for model invocation so MCP tools
              // can override builtins by name. mcpInfo is used for permission checking.
              name: modelToolName,
              maxResultSizeChars: parsedMaxResultSize.maxResultSizeChars,
              ...(parsedMaxResultSize.explicit && {
                maxResultSizeCharsExplicit: true,
              }),
              mcpInfo: {
                serverName: client.name,
                scope: client.config.scope,
                ...(client.config.pluginSource && {
                  pluginSource: client.config.pluginSource,
                }),
                toolName: tool.name,
                ...(appsNames && {
                  permissionToolName: appsNames.permissionToolName,
                }),
                ...(uiMeta && { uiMeta }),
                ...(isToolHiddenFromModel(tool._meta) && {
                  hiddenFromModel: true,
                }),
              },
              ...(connectorInfo && { connectorInfo }),
              isMcp: true,
              // Collapse whitespace: _meta is open to external MCP servers, and
              // a newline here would inject orphan lines into the deferred-tool
              // list (formatDeferredToolLines joins on '\n').
              searchHint: connectorInfo
                ? buildCodexAppsSearchHint(
                    connectorInfo,
                    typeof tool._meta?.['anthropic/searchHint'] === 'string'
                      ? tool._meta['anthropic/searchHint']
                      : undefined,
                  )
                : typeof tool._meta?.['anthropic/searchHint'] === 'string'
                  ? tool._meta['anthropic/searchHint']
                      .replace(/\s+/g, ' ')
                      .trim() || undefined
                  : undefined,
              // Server-level alwaysLoad: false defers every tool; true loads every
              // tool, except one a dynamic (--mcp-config/SDK/plugin) server's
              // tool opts out of via _meta.
              alwaysLoad:
                client.config.alwaysLoad !== false &&
                ((client.config.alwaysLoad === true &&
                  !(
                    client.config.scope === 'dynamic' &&
                    tool._meta?.['anthropic/alwaysLoad'] === false
                  )) ||
                  tool._meta?.['anthropic/alwaysLoad'] === true),
              async description() {
                return normalizedDescription
              },
              async prompt() {
                return normalizedDescription.length > MAX_MCP_DESCRIPTION_LENGTH
                  ? normalizedDescription.slice(0, MAX_MCP_DESCRIPTION_LENGTH) +
                      '… [truncated]'
                  : normalizedDescription
              },
              isConcurrencySafe() {
                return tool.annotations?.readOnlyHint ?? false
              },
              isReadOnly() {
                return tool.annotations?.readOnlyHint ?? false
              },
              toAutoClassifierInput(input) {
                return mcpToolInputToAutoClassifierInput(input, tool.name)
              },
              isDestructive() {
                return tool.annotations?.destructiveHint ?? false
              },
              isOpenWorld() {
                return tool.annotations?.openWorldHint ?? false
              },
              isSearchOrReadCommand() {
                return classifyMcpToolForCollapse(client.name, tool.name)
              },
              inputJSONSchema:
                validated.inputSchema as Tool['inputJSONSchema'],
              async checkPermissions() {
                return {
                  behavior: 'passthrough' as const,
                  message: 'MCPTool requires permission.',
                  suggestions: [
                    {
                      type: 'addRules' as const,
                      rules: [
                        {
                          toolName: fullyQualifiedName,
                          ruleContent: undefined,
                        },
                      ],
                      behavior: 'allow' as const,
                      destination: 'localSettings' as const,
                    },
                  ],
                }
              },
              async call(
                args: Record<string, unknown>,
                context,
                _canUseTool,
                parentMessage,
                onProgress?: ToolCallProgress<MCPProgress>,
              ) {
                const toolUseId = extractToolUseId(parentMessage)
                const meta = toolUseId
                  ? { 'claudecode/toolUseId': toolUseId }
                  : {}

                // Emit progress when tool starts
                if (onProgress && toolUseId) {
                  onProgress({
                    toolUseID: toolUseId,
                    data: {
                      type: 'mcp_progress',
                      // @ts-ignore - recovered code
                      status: 'started',
                      serverName: client.name,
                      toolName: tool.name,
                    },
                  })
                }

                const startTime = Date.now()
                const MAX_SESSION_RETRIES = 1
                const isReadOnlyVerification = shouldTrackCodexAppVerification(
                  tool.annotations?.readOnlyHint,
                )
                if (connectorInfo?.id && isReadOnlyVerification) {
                  recordCodexAppToolStarted(connectorInfo.id)
                }

                const autoBgMs =
                  !context.replScriptCall &&
                  !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS)
                    ? getConfiguredAutoBackgroundMs()
                    : undefined

                for (let attempt = 0; ; attempt++) {
                  try {
                    const connectedClient = await ensureConnectedClient(client)
                    const callPromise = callMCPToolWithUrlElicitationRetry({
                      client: connectedClient,
                      clientConnection: client,
                      tool: tool.name,
                      args,
                      meta,
                      signal: context.abortController.signal,
                      setAppState: context.setAppState,
                      maxResultSizeChars: explicitMaxResultSizeChars,
                      taskSupport: toolTaskSupport,
                      onProgress:
                        onProgress && toolUseId
                          ? progressData => {
                              onProgress({
                                toolUseID: toolUseId,
                                data: progressData,
                              })
                            }
                          : undefined,
                      handleElicitation: context.handleElicitation,
                    })

                    if (autoBgMs !== undefined) {
                      let bgTimer: ReturnType<typeof setTimeout> | undefined
                      const raced = await Promise.race([
                        callPromise.then(res => ({
                          kind: 'completed' as const,
                          res,
                        })),
                        new Promise<{ kind: 'backgrounded' }>(resolve => {
                          bgTimer = setTimeout(
                            () => resolve({ kind: 'backgrounded' }),
                            autoBgMs,
                          )
                          bgTimer.unref?.()
                        }),
                      ]).finally(() => {
                        if (bgTimer !== undefined) {
                          clearTimeout(bgTimer)
                        }
                      })

                      if (raced.kind === 'backgrounded') {
                        const bgId =
                          toolUseId ??
                          `mcp-bg-${normalizeNameForMCP(client.name)}-${normalizeNameForMCP(tool.name)}-${Date.now()}`
                        void callPromise.then(
                          bgRes => {
                            if (connectorInfo?.id && isReadOnlyVerification) {
                              recordCodexAppToolSuccess(connectorInfo.id)
                            }
                            void enqueueBackgroundMcpResultNotification({
                              taskId: bgId,
                              toolUseId,
                              serverName: client.name,
                              toolName: tool.name,
                              status: 'completed',
                              content: bgRes.content,
                              effectiveMaxChars:
                                parsedMaxResultSize.maxResultSizeChars,
                              agentId: context.agentId,
                            })
                          },
                          bgErr => {
                            if (
                              bgErr instanceof Error &&
                              bgErr.name === 'AbortError'
                            ) {
                              return
                            }
                            void enqueueBackgroundMcpResultNotification({
                              taskId: bgId,
                              toolUseId,
                              serverName: client.name,
                              toolName: tool.name,
                              status: 'failed',
                              errorText: errorMessage(bgErr),
                              effectiveMaxChars:
                                parsedMaxResultSize.maxResultSizeChars,
                              agentId: context.agentId,
                            })
                          },
                        )

                        return {
                          data: `MCP tool "${client.name}/${tool.name}" moved to the background (id: ${bgId}). You will receive a <task-notification> when it finishes.`,
                        }
                      }

                      const mcpResult = raced.res
                      if (connectorInfo?.id && isReadOnlyVerification) {
                        recordCodexAppToolSuccess(connectorInfo.id)
                      }
                      if (onProgress && toolUseId) {
                        onProgress({
                          toolUseID: toolUseId,
                          data: {
                            type: 'mcp_progress',
                            // @ts-ignore - recovered code
                            status: 'completed',
                            serverName: client.name,
                            toolName: tool.name,
                            elapsedTimeMs: Date.now() - startTime,
                          },
                        })
                      }
                      return {
                        data: mcpResult.content,
                        ...((mcpResult._meta || mcpResult.structuredContent) && {
                          mcpMeta: {
                            ...(mcpResult._meta && {
                              _meta: mcpResult._meta,
                            }),
                            ...(mcpResult.structuredContent && {
                              structuredContent: mcpResult.structuredContent,
                            }),
                          },
                        }),
                      }
                    }

                    const mcpResult = await callPromise

                    if (connectorInfo?.id && isReadOnlyVerification) {
                      recordCodexAppToolSuccess(connectorInfo.id)
                    }

                    // Emit progress when tool completes successfully
                    if (onProgress && toolUseId) {
                      onProgress({
                        toolUseID: toolUseId,
                        data: {
                          type: 'mcp_progress',
                          // @ts-ignore - recovered code
                          status: 'completed',
                          serverName: client.name,
                          toolName: tool.name,
                          elapsedTimeMs: Date.now() - startTime,
                        },
                      })
                    }

                    return {
                      data: mcpResult.content,
                      ...((mcpResult._meta || mcpResult.structuredContent) && {
                        mcpMeta: {
                          ...(mcpResult._meta && {
                            _meta: mcpResult._meta,
                          }),
                          ...(mcpResult.structuredContent && {
                            structuredContent: mcpResult.structuredContent,
                          }),
                        },
                      }),
                    }
                  } catch (error) {
                    // Session expired — the connection cache has been
                    // cleared, so retry with a fresh client.
                    if (
                      error instanceof McpSessionExpiredError &&
                      attempt < MAX_SESSION_RETRIES
                    ) {
                      logMCPDebug(
                        client.name,
                        `Retrying tool '${tool.name}' after session recovery`,
                      )
                      continue
                    }

                    if (connectorInfo?.id && isReadOnlyVerification) {
                      if (
                        error instanceof Error &&
                        error.name === 'AbortError'
                      ) {
                        recordCodexAppToolCancelled(connectorInfo.id)
                      } else {
                        recordCodexAppToolFailure(
                          connectorInfo.id,
                          error instanceof
                            McpToolCallError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
                            ? error.mcpMeta?._meta
                            : undefined,
                        )
                      }
                    }

                    // Emit progress when tool fails
                    if (onProgress && toolUseId) {
                      onProgress({
                        toolUseID: toolUseId,
                        data: {
                          type: 'mcp_progress',
                          // @ts-ignore - recovered code
                          status: 'failed',
                          serverName: client.name,
                          toolName: tool.name,
                          elapsedTimeMs: Date.now() - startTime,
                        },
                      })
                    }
                    // Wrap MCP SDK errors so telemetry gets useful context
                    // instead of just "Error" or "ProtocolError" (the constructor
                    // name). MCP SDK errors are protocol-level messages and
                    // don't contain user file paths or code.
                    if (
                      error instanceof Error &&
                      !(
                        error instanceof
                        TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
                      )
                    ) {
                      const name = error.constructor.name
                      if (name === 'Error') {
                        throw new TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS(
                          error.message,
                          error.message.slice(0, 200),
                        )
                      }
                      // ProtocolError carries the numeric JSON-RPC error code;
                      // SdkError a local code (e.g. ConnectionClosed, RequestTimeout)
                      if (
                        error instanceof ProtocolError ||
                        error instanceof SdkError
                      ) {
                        throw new TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS(
                          error.message,
                          `${name} ${error.code}`,
                        )
                      }
                    }
                    throw error
                  }
                }
              },
              userFacingName() {
                // Prefer title annotation if available, otherwise use tool name
                const displayName = tool.annotations?.title || tool.name
                const normalizedDisplayName = connectorInfo
                  ? normalizeCodexAppsTitle(displayName, connectorInfo)
                  : displayName
                const serverDisplayName = connectorInfo?.name ?? client.name
                return `${serverDisplayName} - ${normalizedDisplayName} (MCP)`
              },
              ...(isClaudeInChromeMCPServer(client.name) &&
              (client.config.type === 'stdio' || !client.config.type)
                ? claudeInChromeToolRendering().getClaudeInChromeMCPToolOverrides(
                    tool.name,
                  )
                : {}),
              ...(feature('CHICAGO_MCP') &&
              (client.config.type === 'stdio' || !client.config.type) &&
              isComputerUseMCPServer!(client.name)
                ? computerUseWrapper!().getComputerUseMCPToolOverrides(tool.name)
                : {}),
            },
          ]
        })
        .filter(isIncludedMcpTool)
    } catch (error) {
      logMCPError(client.name, `Failed to fetch tools: ${errorMessage(error)}`)
      return []
    }
  },
  getFetchToolsCacheKey,
  MCP_FETCH_CACHE_SIZE,
)

export const fetchResourcesForClient = memoizeWithLRU(
  async (client: MCPServerConnection): Promise<ServerResource[]> => {
    if (client.type !== 'connected') return []
    if (getHostOwnedCodexAppsKind(client.config) === 'plugins') return []

    try {
      if (!client.capabilities?.resources) {
        return []
      }

      const resources = await requestAllPages(
        client.client,
        client.name,
        'resources/list',
        (page: ListResourcesResult) => page.resources,
      )

      // Add server name to each resource
      return resources.map(resource => ({
        ...resource,
        server: client.name,
      }))
    } catch (error) {
      logMCPError(
        client.name,
        `Failed to fetch resources: ${errorMessage(error)}`,
      )
      return []
    }
  },
  getFetchResourcesCacheKey,
  MCP_FETCH_CACHE_SIZE,
)

export const fetchCommandsForClient = memoizeWithLRU(
  async (client: MCPServerConnection): Promise<Command[]> => {
    if (client.type !== 'connected') return []

    try {
      if (!client.capabilities?.prompts) {
        return []
      }

      // Request prompts list from client
      const prompts = await requestAllPages(
        client.client,
        client.name,
        'prompts/list',
        (page: ListPromptsResult) => page.prompts,
      )

      // Sanitize prompt data from MCP server
      const promptsToProcess = recursivelySanitizeUnicode(prompts)

      // Convert MCP prompts to our Command format
      return promptsToProcess.map(prompt => {
        const argNames = Object.values(prompt.arguments ?? {}).map(k => k.name)
        return {
          type: 'prompt' as const,
          name: 'mcp__' + normalizeNameForMCP(client.name) + '__' + prompt.name,
          description: prompt.description ?? '',
          hasUserSpecifiedDescription: !!prompt.description,
          contentLength: 0, // Dynamic MCP content
          isEnabled: () => true,
          isHidden: false,
          isMcp: true,
          progressMessage: 'running',
          userFacingName() {
            // Use prompt.name (programmatic identifier) not prompt.title (display name)
            // to avoid spaces breaking slash command parsing
            return `${client.name}:${prompt.name} (MCP)`
          },
          argNames,
          source: 'mcp',
          async getPromptForCommand(args: string) {
            const argsArray = args.split(' ')
            try {
              const connectedClient = await ensureConnectedClient(client)
              const result = await connectedClient.client.getPrompt({
                name: prompt.name,
                arguments: zipObject(argNames, argsArray),
              })
              const transformed = await Promise.all(
                result.messages.map(message =>
                  transformResultContent(message.content, connectedClient.name),
                ),
              )
              return transformed.flat()
            } catch (error) {
              logMCPError(
                client.name,
                `Error running command '${prompt.name}': ${errorMessage(error)}`,
              )
              throw error
            }
          },
        }
      })
    } catch (error) {
      logMCPError(
        client.name,
        `Failed to fetch commands: ${errorMessage(error)}`,
      )
      return []
    }
  },
  (client: MCPServerConnection) => client.name,
  MCP_FETCH_CACHE_SIZE,
)

/**
 * Call an IDE tool directly as an RPC
 * @param toolName The name of the tool to call
 * @param args The arguments to pass to the tool
 * @param client The IDE client to use for the RPC call
 * @returns The result of the tool call
 */
export async function callIdeRpc(
  toolName: string,
  args: Record<string, unknown>,
  client: ConnectedMCPServer,
): Promise<string | ContentBlockParam[] | undefined> {
  const result = await callMCPTool({
    client,
    tool: toolName,
    args,
    signal: createAbortController().signal,
  })
  return result.content
}

// A function, not a module-level array: the resource tools import this module,
// so they are not initialized yet while it evaluates.
function getMcpResourceTools() {
  return [ListMcpResourcesTool, ReadMcpResourceTool, ReadMcpResourceDirTool]
}

/**
 * The resource helper tools carry no mcp__<server>__ prefix, so per-server
 * tool replacement never removes them. Strip every copy and add a single one
 * back when at least one connected server offers generic resources.
 */
export function syncMcpResourceTools(
  clients: readonly MCPServerConnection[],
  tools: readonly Tool[],
): Tool[] {
  const resourceTools = getMcpResourceTools()
  const serverTools = tools.filter(
    tool =>
      !resourceTools.some(resourceTool =>
        toolMatchesName(tool, resourceTool.name),
      ),
  )
  const supportsResources = clients.some(
    client =>
      client.type === 'connected' &&
      !!client.capabilities?.resources &&
      getHostOwnedCodexAppsKind(client.config) !== 'plugins',
  )
  return supportsResources
    ? [...serverTools, ...resourceTools]
    : serverTools
}

/**
 * Note: This should not be called by UI components directly, they should use the reconnectMcpServer
 * function from useManageMcpConnections.
 * @param name Server name
 * @param config Server configuration
 * @returns Object containing the client connection and its resources
 */
export async function reconnectMcpServerImpl(
  name: string,
  config: ScopedMcpServerConfig,
): Promise<{
  client: MCPServerConnection
  tools: Tool[]
  commands: Command[]
  resources?: ServerResource[]
}> {
  try {
    // Invalidate the keychain cache so we read fresh credentials from disk.
    // This is necessary when another process (e.g. the VS Code extension host)
    // has modified stored tokens (cleared auth, saved new OAuth tokens) and then
    // asks the CLI subprocess to reconnect.  Without this, the subprocess would
    // use stale cached data and never notice the tokens were removed.
    clearKeychainCache()

    await clearServerCache(name, config)
    const client = await connectToServer(name, config)

    if (client.type !== 'connected') {
      return {
        client,
        tools: [],
        commands: [],
      }
    }

    if (config.type === 'claudeai-proxy') {
      markClaudeAiMcpConnected(name)
    }

    const supportsResources = !!client.capabilities?.resources
    const supportsGenericResources =
      supportsResources &&
      getHostOwnedCodexAppsKind(client.config) !== 'plugins'

    const [tools, mcpCommands, mcpSkills, resources] = await Promise.all([
      fetchToolsForClient(client),
      fetchCommandsForClient(client),
      feature('MCP_SKILLS') && supportsResources
        ? fetchMcpSkillsForClient!(client)
        : Promise.resolve([]),
      supportsGenericResources
        ? fetchResourcesForClient(client)
        : Promise.resolve([]),
    ])
    const commands = [...mcpCommands, ...mcpSkills]

    return {
      client,
      // Callers merge these into a pool shared with other servers; the merge
      // must run syncMcpResourceTools over all clients to keep a single copy.
      tools: syncMcpResourceTools([client], tools),
      commands,
      resources: resources.length > 0 ? resources : undefined,
    }
  } catch (error) {
    // Handle errors gracefully - connection might have closed during fetch
    logMCPError(name, `Error during reconnection: ${errorMessage(error)}`)

    // Return with failed status
    return {
      client: { name, type: 'failed' as const, config },
      tools: [],
      commands: [],
    }
  }
}

// Replaced 2026-03: previous implementation ran fixed-size sequential batches
// (await batch 1 fully, then start batch 2). That meant one slow server in
// batch N held up ALL servers in batch N+1, even if the other 19 slots were
// idle. pMap frees each slot as soon as its server completes, so a single
// slow server only occupies one slot instead of blocking an entire batch
// boundary. Same concurrency ceiling, same results, better scheduling.
async function processBatched<T>(
  items: T[],
  concurrency: number,
  processor: (item: T) => Promise<void>,
): Promise<void> {
  await pMap(items, processor, { concurrency })
}

export async function getMcpToolsCommandsAndResources(
  onConnectionAttempt: (params: {
    client: MCPServerConnection
    tools: Tool[]
    commands: Command[]
    resources?: ServerResource[]
  }) => void,
  mcpConfigs?: Record<string, ScopedMcpServerConfig>,
  options: { includeCodexApps?: boolean } = {},
): Promise<void> {
  let resourceToolsAdded = false

  const sourceConfigs = mcpConfigs ?? (await getAllMcpConfigs()).servers
  const effectiveConfigs = withCodexAppsToolSet(sourceConfigs, {
    include: options.includeCodexApps !== false,
  })
  const allConfigEntries = Object.entries(
    effectiveConfigs,
  )

  // Partition into disabled and active entries — disabled servers should
  // never generate HTTP connections or flow through batch processing
  const configEntries: typeof allConfigEntries = []
  for (const entry of allConfigEntries) {
    if (isMcpServerDisabled(entry[0])) {
      onConnectionAttempt({
        client: { name: entry[0], type: 'disabled', config: entry[1] },
        tools: [],
        commands: [],
      })
    } else {
      configEntries.push(entry)
    }
  }

  // Calculate transport counts for logging
  const totalServers = configEntries.length
  const stdioCount = count(configEntries, ([_, c]) => c.type === 'stdio')
  const sseCount = count(configEntries, ([_, c]) => c.type === 'sse')
  const httpCount = count(configEntries, ([_, c]) => c.type === 'http')
  const sseIdeCount = count(configEntries, ([_, c]) => c.type === 'sse-ide')
  const wsIdeCount = count(configEntries, ([_, c]) => c.type === 'ws-ide')

  // Split servers by type: local (stdio/sdk) need lower concurrency due to
  // process spawning, remote servers can connect with higher concurrency
  const localServers = configEntries.filter(([_, config]) =>
    isLocalMcpServer(config),
  )
  const remoteServers = configEntries.filter(
    ([_, config]) => !isLocalMcpServer(config),
  )

  const serverStats = {
    totalServers,
    stdioCount,
    sseCount,
    httpCount,
    sseIdeCount,
    wsIdeCount,
  }

  const processServer = async ([name, config]: [
    string,
    ScopedMcpServerConfig,
  ]): Promise<void> => {
    try {
      // Check if server is disabled - if so, just add it to state without connecting
      if (isMcpServerDisabled(name)) {
        onConnectionAttempt({
          client: {
            name,
            type: 'disabled',
            config,
          },
          tools: [],
          commands: [],
        })
        return
      }

      // Skip connection for servers that recently returned 401 (15min TTL),
      // or that we have probed before but hold no token for. The second
      // check closes the gap the TTL leaves open: without it, every 15min
      // we re-probe servers that cannot succeed until the user runs /mcp.
      // Each probe is a network round-trip for connect-401 plus OAuth
      // discovery, and print mode awaits the whole batch (main.tsx:3503).
      if (
        shouldUseSharedMcpAuth(config) &&
        ((await isMcpAuthCached(name)) ||
          ((config.type === 'http' || config.type === 'sse') &&
            hasMcpDiscoveryButNoToken(name, config)))
      ) {
        logMCPDebug(name, `Skipping connection (cached needs-auth)`)
        onConnectionAttempt({
          client: { name, type: 'needs-auth' as const, config },
          tools: [createMcpAuthTool(name, config)],
          commands: [],
        })
        return
      }

      const client = await connectToServer(name, config, serverStats)

      if (client.type !== 'connected') {
        onConnectionAttempt({
          client,
          tools:
            client.type === 'needs-auth'
              ? [createMcpAuthTool(name, config)]
              : [],
          commands: [],
        })
        return
      }

      if (config.type === 'claudeai-proxy') {
        markClaudeAiMcpConnected(name)
      }

      const supportsResources = !!client.capabilities?.resources
      const supportsGenericResources =
        supportsResources && getHostOwnedCodexAppsKind(client.config) !== 'plugins'

      const [tools, mcpCommands, mcpSkills, resources] = await Promise.all([
        fetchToolsForClient(client),
        fetchCommandsForClient(client),
        // Discover skills from skill:// resources
        feature('MCP_SKILLS') && supportsResources
          ? fetchMcpSkillsForClient!(client)
          : Promise.resolve([]),
        // Fetch resources if supported
        supportsGenericResources
          ? fetchResourcesForClient(client)
          : Promise.resolve([]),
      ])
      const commands = [...mcpCommands, ...mcpSkills]

      // If this server resources and we haven't added resource tools yet,
      // include our resource tools with this client's tools
      const resourceTools: Tool[] = []
      if (supportsGenericResources && !resourceToolsAdded) {
        resourceToolsAdded = true
        resourceTools.push(
          ListMcpResourcesTool,
          ReadMcpResourceTool,
          ReadMcpResourceDirTool,
        )
      }

      onConnectionAttempt({
        client,
        tools: [...tools, ...resourceTools],
        commands,
        resources: resources.length > 0 ? resources : undefined,
      })
    } catch (error) {
      // Handle errors gracefully - connection might have closed during fetch
      logMCPError(
        name,
        `Error fetching tools/commands/resources: ${errorMessage(error)}`,
      )

      // Still update with the client but no tools/commands
      onConnectionAttempt({
        client: { name, type: 'failed' as const, config },
        tools: [],
        commands: [],
      })
    }
  }

  // Process both groups concurrently, each with their own concurrency limits:
  // - Local servers (stdio/sdk): lower concurrency to avoid process spawning resource contention
  // - Remote servers: higher concurrency since they're just network connections
  await Promise.all([
    processBatched(
      localServers,
      getMcpServerConnectionBatchSize(),
      processServer,
    ),
    processBatched(
      remoteServers,
      getRemoteMcpServerConnectionBatchSize(),
      processServer,
    ),
  ])
}

// Not memoized: called only 2-3 times at startup/reconfig. The inner work
// (connectToServer, fetch*ForClient) is already cached. Memoizing here by
// mcpConfigs object ref leaked — main.tsx creates fresh config objects each call.
export function prefetchAllMcpResources(
  mcpConfigs: Record<string, ScopedMcpServerConfig>,
  options: { includeCodexApps?: boolean } = {},
): Promise<{
  clients: MCPServerConnection[]
  tools: Tool[]
  commands: Command[]
}> {
  return new Promise(resolve => {
    let pendingCount = 0
    let completedCount = 0

    const effectiveConfigs = withCodexAppsToolSet(mcpConfigs, {
      include: options.includeCodexApps !== false,
    })
    pendingCount = Object.keys(effectiveConfigs).length

    if (pendingCount === 0) {
      void resolve({
        clients: [],
        tools: [],
        commands: [],
      })
      return
    }

    const clients: MCPServerConnection[] = []
    const tools: Tool[] = []
    const commands: Command[] = []

    getMcpToolsCommandsAndResources(result => {
      clients.push(result.client)
      tools.push(...result.tools)
      commands.push(...result.commands)

      completedCount++
      if (completedCount >= pendingCount) {
        const commandsMetadataLength = commands.reduce((sum, command) => {
          const commandMetadataLength =
            command.name.length +
            (command.description ?? '').length +
            (command.argumentHint ?? '').length
          return sum + commandMetadataLength
        }, 0)
        logEvent('tengu_mcp_tools_commands_loaded', {
          tools_count: tools.length,
          commands_count: commands.length,
          commands_metadata_length: commandsMetadataLength,
        })

        void resolve({
          clients,
          tools,
          commands,
        })
      }
    }, effectiveConfigs, { includeCodexApps: false }).catch(error => {
      logMCPError(
        'prefetchAllMcpResources',
        `Failed to get MCP resources: ${errorMessage(error)}`,
      )
      // Still resolve with empty results
      void resolve({
        clients: [],
        tools: [],
        commands: [],
      })
    })
  })
}

/**
 * Transform result content from an MCP tool or MCP prompt into message blocks
 */
export async function transformResultContent(
  resultContent: PromptMessage['content'],
  serverName: string,
): Promise<Array<ContentBlockParam>> {
  switch (resultContent.type) {
    case 'text':
      return [
        {
          type: 'text',
          text: resultContent.text,
        },
      ]
    case 'audio': {
      const audioData = resultContent as {
        type: 'audio'
        data: string
        mimeType?: string
      }
      return await persistBlobToTextBlock(
        Buffer.from(audioData.data, 'base64'),
        audioData.mimeType,
        serverName,
        `[Audio from ${serverName}] `,
      )
    }
    case 'image': {
      // Resize and compress image data, enforcing API dimension limits
      const imageBuffer = Buffer.from(String(resultContent.data), 'base64')
      const ext = resultContent.mimeType?.split('/')[1] || 'png'
      const resized = await maybeResizeAndDownsampleImageBuffer(
        imageBuffer,
        imageBuffer.length,
        ext,
      )
      return [
        {
          type: 'image',
          source: {
            data: resized.buffer.toString('base64'),
            media_type:
              `image/${resized.mediaType}` as Base64ImageSource['media_type'],
            type: 'base64',
          },
        },
      ]
    }
    case 'resource': {
      const resource = resultContent.resource
      const prefix = `[Resource from ${serverName} at ${resource.uri}] `

      if ('text' in resource) {
        return [
          {
            type: 'text',
            text: `${prefix}${resource.text}`,
          },
        ]
      } else if ('blob' in resource) {
        const isImage = IMAGE_MIME_TYPES.has(resource.mimeType ?? '')

        if (isImage) {
          // Resize and compress image blob, enforcing API dimension limits
          const imageBuffer = Buffer.from(resource.blob, 'base64')
          const ext = resource.mimeType?.split('/')[1] || 'png'
          const resized = await maybeResizeAndDownsampleImageBuffer(
            imageBuffer,
            imageBuffer.length,
            ext,
          )
          const content: MessageParam['content'] = []
          if (prefix) {
            content.push({
              type: 'text',
              text: prefix,
            })
          }
          content.push({
            type: 'image',
            source: {
              data: resized.buffer.toString('base64'),
              media_type:
                `image/${resized.mediaType}` as Base64ImageSource['media_type'],
              type: 'base64',
            },
          })
          return content
        } else {
          return await persistBlobToTextBlock(
            Buffer.from(resource.blob, 'base64'),
            resource.mimeType,
            serverName,
            prefix,
          )
        }
      }
      return []
    }
    case 'resource_link': {
      const resourceLink = resultContent as ResourceLink
      let text = `[Resource link: ${resourceLink.name}] ${resourceLink.uri}`
      if (resourceLink.description) {
        text += ` (${resourceLink.description})`
      }
      return [
        {
          type: 'text',
          text,
        },
      ]
    }
    default:
      return []
  }
}

/**
 * Decode base64 binary content, write it to disk with the proper extension,
 * and return a small text block with the file path. Replaces the old behavior
 * of dumping raw base64 into the context.
 */
async function persistBlobToTextBlock(
  bytes: Buffer,
  mimeType: string | undefined,
  serverName: string,
  sourceDescription: string,
): Promise<Array<ContentBlockParam>> {
  const persistId = `mcp-${normalizeNameForMCP(serverName)}-blob-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const result = await persistBinaryContent(bytes, mimeType, persistId)

  if ('error' in result) {
    return [
      {
        type: 'text',
        text: `${sourceDescription}Binary content (${mimeType || 'unknown type'}, ${bytes.length} bytes) could not be saved to disk: ${result.error}`,
      },
    ]
  }

  return [
    {
      type: 'text',
      text: getBinaryBlobSavedMessage(
        result.filepath,
        mimeType,
        result.size,
        sourceDescription,
      ),
    },
  ]
}

/**
 * Processes MCP tool result into a normalized format.
 */
export type MCPResultType = 'toolResult' | 'structuredContent' | 'contentArray'

export type TransformedMCPResult = {
  content: MCPToolResult
  type: MCPResultType
  schema?: string
}

/**
 * Generates a compact, jq-friendly type signature for a value.
 * e.g. "{title: string, items: [{id: number, name: string}]}"
 */
export function inferCompactSchema(value: unknown, depth = 2): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    return `[${inferCompactSchema(value[0], depth - 1)}]`
  }
  if (typeof value === 'object') {
    if (depth <= 0) return '{...}'
    const entries = Object.entries(value).slice(0, 10)
    const props = entries.map(
      ([k, v]) => `${k}: ${inferCompactSchema(v, depth - 1)}`,
    )
    const suffix = Object.keys(value).length > 10 ? ', ...' : ''
    return `{${props.join(', ')}${suffix}}`
  }
  return typeof value
}

export async function transformMCPResult(
  result: unknown,
  tool: string, // Tool name for validation (e.g., "search")
  name: string, // Server name for transformation (e.g., "slack")
): Promise<TransformedMCPResult> {
  if (result && typeof result === 'object') {
    if ('toolResult' in result) {
      return {
        content: String(result.toolResult),
        type: 'toolResult',
      }
    }

    if (
      'structuredContent' in result &&
      result.structuredContent !== undefined
    ) {
      const structuredText = jsonStringify(result.structuredContent)
      // Text blocks duplicate the structured content, but images/resources
      // would be lost; keep them and append the structured JSON.
      if ('content' in result && Array.isArray(result.content)) {
        const nonTextContent = (
          await Promise.all(
            result.content
              .filter(
                item =>
                  item && typeof item === 'object' && item.type !== 'text',
              )
              .map(item => transformResultContent(item, name)),
          )
        ).flat()
        if (nonTextContent.length > 0) {
          const content: ContentBlockParam[] = [
            ...nonTextContent,
            { type: 'text', text: structuredText },
          ]
          return {
            content,
            type: 'contentArray',
            schema: inferCompactSchema(content),
          }
        }
      }
      return {
        content: structuredText,
        type: 'structuredContent',
        schema: inferCompactSchema(result.structuredContent),
      }
    }

    if ('content' in result && Array.isArray(result.content)) {
      const transformedContent = (
        await Promise.all(
          result.content.map(item => transformResultContent(item, name)),
        )
      ).flat()
      return {
        content: transformedContent,
        type: 'contentArray',
        schema: inferCompactSchema(transformedContent),
      }
    }
  }

  const errorMessage = `MCP server "${name}" tool "${tool}": unexpected response format`
  logMCPError(name, errorMessage)
  throw new TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS(
    errorMessage,
    'MCP tool unexpected response format',
  )
}

/**
 * Check if MCP content contains any image blocks.
 * Used to decide whether to persist to file (images should use truncation instead
 * to preserve image compression and viewability).
 */
function contentContainsImages(content: MCPToolResult): boolean {
  if (!content || typeof content === 'string') {
    return false
  }
  return content.some(block => block.type === 'image')
}

function extractLonePlainTextBlock(content: MCPToolResult): string | undefined {
  return typeof content !== 'string' &&
    Array.isArray(content) &&
    content.length === 1 &&
    content[0]!.type === 'text' &&
    !('annotations' in content[0]!) &&
    !('_meta' in content[0]!)
    ? content[0]!.text
    : undefined
}

function getMcpTextCharLength(content: MCPToolResult): number {
  if (!content) return 0
  if (typeof content === 'string') return content.length
  const loneText = extractLonePlainTextBlock(content)
  if (loneText !== undefined) return loneText.length
  return jsonStringify(content, null, 2).length
}

/**
 * Offloads background MCP / MCP Task completions exceeding `effectiveMaxChars`
 * (default 50,000, or explicit `_meta['anthropic/maxResultSizeChars']` up to
 * 500,000) to `tool-results/` before building a `<task-notification>` message.
 */
export async function persistBackgroundMcpResultIfLarge(
  content: MCPToolResult,
  persistId: string,
  effectiveMaxChars: number = DEFAULT_MAX_RESULT_SIZE_CHARS,
): Promise<string> {
  if (!content) return ''

  const threshold = Math.min(
    Math.max(1, Math.floor(effectiveMaxChars)),
    MAX_MCP_RESULT_SIZE_CHARS_CEILING,
  )
  const safeId =
    persistId.replace(/[^a-zA-Z0-9._-]/g, '_') || `mcp-bg-${Date.now()}`

  const loneText = extractLonePlainTextBlock(content)
  const hasImages = contentContainsImages(content)

  if (typeof content === 'string' || loneText !== undefined) {
    const plainText = typeof content === 'string' ? content : loneText!
    if (plainText.length <= threshold) {
      return plainText
    }
    const persisted = await persistToolResult(plainText, safeId)
    return isPersistError(persisted)
      ? plainText
      : buildLargeToolResultMessage(persisted)
  }

  if (hasImages) {
    const textOnly = content
      .filter(
        (block): block is Extract<ContentBlockParam, { type: 'text' }> =>
          block.type === 'text',
      )
      .map(block => block.text)
      .join('\n')
    if (textOnly.length <= threshold) {
      return textOnly
    }
    const persisted = await persistToolResult(textOnly, safeId)
    return isPersistError(persisted)
      ? textOnly
      : buildLargeToolResultMessage(persisted)
  }

  const textBlocks = content.filter(
    (block): block is Extract<ContentBlockParam, { type: 'text' }> =>
      block.type === 'text',
  )
  const serialized = jsonStringify(textBlocks, null, 2)
  if (serialized.length <= threshold) {
    return serialized
  }
  const persisted = await persistToolResult(textBlocks, safeId)
  return isPersistError(persisted)
    ? serialized
    : buildLargeToolResultMessage(persisted)
}

export async function enqueueBackgroundMcpResultNotification({
  taskId,
  toolUseId,
  serverName,
  toolName,
  status,
  content,
  errorText,
  effectiveMaxChars = DEFAULT_MAX_RESULT_SIZE_CHARS,
  agentId,
}: {
  taskId: string
  toolUseId?: string
  serverName: string
  toolName: string
  status: 'completed' | 'failed' | 'killed'
  content?: MCPToolResult
  errorText?: string
  effectiveMaxChars?: number
  agentId?: AgentId
}): Promise<void> {
  const summary =
    status === 'completed'
      ? `Background MCP tool "${serverName}/${toolName}" completed`
      : status === 'killed'
        ? `Background MCP tool "${serverName}/${toolName}" was stopped`
        : `Background MCP tool "${serverName}/${toolName}" failed${errorText ? `: ${errorText}` : ''}`

  const bodyText =
    status === 'completed'
      ? await persistBackgroundMcpResultIfLarge(
          content,
          taskId,
          effectiveMaxChars,
        )
      : (errorText ?? '')

  const safeResultBody = bodyText
    .replaceAll('</result>', '&lt;/result&gt;')
    .replaceAll('<task-notification>', '&lt;task-notification&gt;')
    .replaceAll('</task-notification>', '&lt;/task-notification&gt;')

  const toolUseIdLine = toolUseId
    ? `\n<${TOOL_USE_ID_TAG}>${escapeXml(toolUseId)}</${TOOL_USE_ID_TAG}>`
    : ''
  const resultLine = safeResultBody
    ? `\n<result>${safeResultBody}</result>`
    : ''

  const message = `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${escapeXml(taskId)}</${TASK_ID_TAG}>${toolUseIdLine}
<${STATUS_TAG}>${status}</${STATUS_TAG}>
<${SUMMARY_TAG}>${escapeXml(summary)}</${SUMMARY_TAG}>${resultLine}
</${TASK_NOTIFICATION_TAG}>`

  await enqueuePendingNotification({
    value: message,
    mode: 'task-notification',
    priority: 'next',
    agentId,
  })
}

export async function processMCPResult(
  result: unknown,
  tool: string, // Tool name for validation (e.g., "search")
  name: string, // Server name for IDE check and transformation (e.g., "slack")
  maxResultSizeChars?: number,
): Promise<MCPToolResult> {
  const { content, type, schema } = await transformMCPResult(result, tool, name)

  // IDE tools are not going to the model directly, so we don't need to
  // handle large output.
  if (name === 'ide') {
    return content
  }

  const hasImages = contentContainsImages(content)
  const effectiveExplicitMaxChars =
    typeof maxResultSizeChars === 'number' &&
    Number.isFinite(maxResultSizeChars) &&
    maxResultSizeChars > 0
      ? Math.min(
          Math.floor(maxResultSizeChars),
          MAX_MCP_RESULT_SIZE_CHARS_CEILING,
        )
      : undefined

  // For text-only results with an explicit `_meta['anthropic/maxResultSizeChars']`
  // override, evaluate character length against that threshold instead of the
  // default MAX_MCP_OUTPUT_TOKENS token cap; image results still enforce
  // mcpContentNeedsTruncation.
  const needsLargeResultHandling =
    !hasImages && effectiveExplicitMaxChars !== undefined
      ? getMcpTextCharLength(content) > effectiveExplicitMaxChars
      : await mcpContentNeedsTruncation(content)

  if (!needsLargeResultHandling) {
    return content
  }

  const sizeEstimateTokens = getContentSizeEstimate(content)

  // If large output files feature is disabled, fall back to old truncation behavior
  if (isEnvDefinedFalsy(process.env.ENABLE_MCP_LARGE_OUTPUT_FILES)) {
    logEvent('tengu_mcp_large_result_handled', {
      outcome: 'truncated',
      reason: 'env_disabled',
      sizeEstimateTokens,
    } as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS)
    return await truncateMcpContentIfNeeded(content)
  }

  // Save large output to file and return instructions for reading it
  if (!content) {
    return content
  }

  // If content contains images, fall back to truncation - persisting images as JSON
  // defeats the image compression logic and makes them non-viewable
  if (hasImages) {
    logEvent('tengu_mcp_large_result_handled', {
      outcome: 'truncated',
      reason: 'contains_images',
      sizeEstimateTokens,
    } as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS)
    return await truncateMcpContentIfNeeded(content)
  }

  // Generate a unique ID for the persisted file (server__tool-timestamp)
  const timestamp = Date.now()
  const persistId = `mcp-${normalizeNameForMCP(name)}-${normalizeNameForMCP(tool)}-${timestamp}-${Math.random().toString(36).slice(2, 8)}`
  // A lone text block is saved as its text, not as a JSON array (official 2.1.329).
  const loneText = extractLonePlainTextBlock(content)
  // Convert to string for persistence (persistToolResult expects string or specific block types)
  const contentStr =
    typeof content === 'string'
      ? content
      : (loneText ?? jsonStringify(content, null, 2))
  const isPlainText = type === 'toolResult' || loneText !== undefined
  const persistResult = await persistToolResult(contentStr, persistId)

  if (isPersistError(persistResult)) {
    // If file save failed, fall back to returning truncated content info
    const contentLength = contentStr.length
    logEvent('tengu_mcp_large_result_handled', {
      outcome: 'truncated',
      reason: 'persist_failed',
      sizeEstimateTokens,
    } as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS)
    return `Error: result (${contentLength.toLocaleString()} characters) exceeds maximum allowed tokens. Failed to save output to file: ${persistResult.error}. If this MCP server provides pagination or filtering tools, use them to retrieve specific portions of the data.`
  }

  logEvent('tengu_mcp_large_result_handled', {
    outcome: 'persisted',
    reason: 'file_saved',
    sizeEstimateTokens,
    persistedSizeChars: persistResult.originalSize,
  } as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS)

  const formatDescription = isPlainText
    ? getFormatDescription('toolResult')
    : getFormatDescription(type, schema)
  let lines: { count: number; maxLen: number } | undefined
  if (isPlainText) {
    const textLines = contentStr.split('\n')
    if (textLines.length > 1 && textLines.at(-1) === '') textLines.pop()
    lines = {
      count: textLines.length,
      maxLen: textLines.reduce((max, line) => Math.max(max, line.length), 0),
    }
  }
  return getLargeOutputInstructions(
    persistResult.filepath,
    persistResult.originalSize,
    formatDescription,
    undefined,
    lines,
  )
}

/**
 * Call an MCP tool, handling UrlElicitationRequiredError (-32042) by
 * displaying the URL elicitation to the user, waiting for the completion
 * notification, and retrying the tool call.
 */
type MCPToolCallResult = {
  content: MCPToolResult
  _meta?: Record<string, unknown>
  structuredContent?: Record<string, unknown>
}

/** @internal Exported for testing. */
export async function callMCPToolWithUrlElicitationRetry({
  client: connectedClient,
  clientConnection,
  tool,
  args,
  meta,
  signal,
  setAppState,
  onProgress,
  maxResultSizeChars,
  taskSupport,
  callToolFn = callMCPTool,
  handleElicitation,
}: {
  client: ConnectedMCPServer
  clientConnection: MCPServerConnection
  tool: string
  args: Record<string, unknown>
  meta?: Record<string, unknown>
  signal: AbortSignal
  setAppState: (f: (prev: AppState) => AppState) => void
  onProgress?: (data: MCPProgress) => void
  maxResultSizeChars?: number
  taskSupport?: McpToolTaskSupport
  /** Injectable for testing. Defaults to callMCPTool. */
  callToolFn?: (opts: {
    client: ConnectedMCPServer
    tool: string
    args: Record<string, unknown>
    meta?: Record<string, unknown>
    signal: AbortSignal
    onProgress?: (data: MCPProgress) => void
    maxResultSizeChars?: number
    taskSupport?: McpToolTaskSupport
  }) => Promise<MCPToolCallResult>
  /** Handler for URL elicitations when no hook handles them.
   * In print/SDK mode, delegates to structuredIO. In REPL, falls back to queue. */
  handleElicitation?: (
    serverName: string,
    params: ElicitRequestURLParams,
    signal: AbortSignal,
  ) => Promise<ElicitResult>
}): Promise<MCPToolCallResult> {
  const MAX_URL_ELICITATION_RETRIES = 3
  for (let attempt = 0; ; attempt++) {
    try {
      return await callToolFn({
        client: connectedClient,
        tool,
        args,
        meta,
        signal,
        onProgress,
        maxResultSizeChars,
        taskSupport,
      })
    } catch (error) {
      // The MCP SDK's Protocol may create a plain ProtocolError (not
      // UrlElicitationRequiredError) for error responses, so check the code.
      if (
        !(error instanceof ProtocolError) ||
        error.code !== ProtocolErrorCode.UrlElicitationRequired
      ) {
        throw error
      }

      // Limit the number of URL elicitation retries
      if (attempt >= MAX_URL_ELICITATION_RETRIES) {
        throw error
      }

      const errorData = error.data
      const rawElicitations =
        errorData != null &&
        typeof errorData === 'object' &&
        'elicitations' in errorData &&
        Array.isArray(errorData.elicitations)
          ? (errorData.elicitations as unknown[])
          : []

      // Validate each element has the required fields for ElicitRequestURLParams
      const elicitations = rawElicitations.filter(
        (e): e is ElicitRequestURLParams => {
          if (e == null || typeof e !== 'object') return false
          const obj = e as Record<string, unknown>
          return (
            obj.mode === 'url' &&
            typeof obj.url === 'string' &&
            typeof obj.elicitationId === 'string' &&
            typeof obj.message === 'string'
          )
        },
      )

      const serverName =
        clientConnection.type === 'connected'
          ? clientConnection.name
          : 'unknown'

      if (elicitations.length === 0) {
        logMCPDebug(
          serverName,
          `Tool '${tool}' returned -32042 but no valid elicitations in error data`,
        )
        throw error
      }

      logMCPDebug(
        serverName,
        `Tool '${tool}' requires URL elicitation (error -32042, attempt ${attempt + 1}), processing ${elicitations.length} elicitation(s)`,
      )

      // Process each URL elicitation from the error.
      // The completion notification handler (in registerElicitationHandler) sets
      // `completed: true` on the matching queue event; the dialog reacts to this flag.
      for (const elicitation of elicitations) {
        const { elicitationId } = elicitation

        // Run elicitation hooks — they can resolve URL elicitations programmatically
        const hookResponse = await runElicitationHooks(
          serverName,
          elicitation,
          signal,
        )
        if (hookResponse) {
          logMCPDebug(
            serverName,
            `URL elicitation ${elicitationId} resolved by hook: ${jsonStringify(hookResponse)}`,
          )
          if (hookResponse.action !== 'accept') {
            return {
              content: `URL elicitation was ${hookResponse.action === 'decline' ? 'declined' : hookResponse.action + 'ed'} by a hook. The tool "${tool}" could not complete because it requires the user to open a URL.`,
            }
          }
          // Hook accepted — skip the UI and proceed to retry
          continue
        }

        // Resolve the URL elicitation via callback (print/SDK mode) or queue (REPL mode).
        let userResult: ElicitResult
        if (handleElicitation) {
          // Print/SDK mode: delegate to structuredIO which sends a control request
          userResult = await handleElicitation(serverName, elicitation, signal)
        } else {
          // REPL mode: queue for ElicitationDialog with two-phase consent/waiting flow
          const waitingState: ElicitationWaitingState = {
            actionLabel: 'Retry now',
            showCancel: true,
          }
          userResult = await new Promise<ElicitResult>(resolve => {
            const onAbort = () => {
              void resolve({ action: 'cancel' })
            }
            if (signal.aborted) {
              onAbort()
              return
            }
            signal.addEventListener('abort', onAbort, { once: true })

            setAppState(prev => ({
              ...prev,
              elicitation: {
                queue: [
                  ...prev.elicitation.queue,
                  {
                    serverName,
                    requestId: `error-elicit-${elicitationId}`,
                    params: elicitation,
                    signal,
                    waitingState,
                    respond: result => {
                      // Phase 1 consent: accept is a no-op (doesn't resolve retry Promise)
                      if (result.action === 'accept') {
                        return
                      }
                      // Decline or cancel: resolve the retry Promise
                      signal.removeEventListener('abort', onAbort)
                      void resolve(result)
                    },
                    onWaitingDismiss: action => {
                      signal.removeEventListener('abort', onAbort)
                      if (action === 'retry') {
                        void resolve({ action: 'accept' })
                      } else {
                        void resolve({ action: 'cancel' })
                      }
                    },
                  },
                ],
              },
            }))
          })
        }

        // Run ElicitationResult hooks — they can modify or block the response
        const finalResult = await runElicitationResultHooks(
          serverName,
          userResult,
          signal,
          'url',
          elicitationId,
        )

        if (finalResult.action !== 'accept') {
          logMCPDebug(
            serverName,
            `User ${finalResult.action === 'decline' ? 'declined' : finalResult.action + 'ed'} URL elicitation ${elicitationId}`,
          )
          return {
            content: `URL elicitation was ${finalResult.action === 'decline' ? 'declined' : finalResult.action + 'ed'} by the user. The tool "${tool}" could not complete because it requires the user to open a URL.`,
          }
        }

        logMCPDebug(
          serverName,
          `Elicitation ${elicitationId} completed, retrying tool call`,
        )
      }

      // Loop back to retry the tool call
    }
  }
}

function createMcpAbortError(): Error {
  const err = new Error('The operation was aborted.')
  err.name = 'AbortError'
  return err
}

function clampMcpTaskPollIntervalMs(pollInterval?: number): number {
  if (typeof pollInterval !== 'number' || !Number.isFinite(pollInterval)) {
    return 1000
  }
  return Math.max(50, Math.min(Math.floor(pollInterval), 30_000))
}

function shouldUseMcpTask(
  connectedServer: ConnectedMCPServer,
  taskSupport?: McpToolTaskSupport,
): boolean {
  if (!isMcpTasksEnabled()) return false
  if (!taskSupport || taskSupport === 'forbidden') return false
  if (taskSupport === 'required') return true
  const rawCaps = (connectedServer.capabilities ??
    connectedServer.client.getServerCapabilities?.()) as
    | {
        tasks?: {
          requests?: {
            tools?: {
              call?: unknown
            }
          }
        }
      }
    | undefined
  return Boolean(
    rawCaps?.tasks?.requests?.tools?.call !== undefined ||
      rawCaps?.tasks !== undefined,
  )
}

async function executeTaskAugmentedMcpToolCall({
  connectedServer,
  tool,
  args,
  meta,
  signal,
  rpcTimeoutMs,
  onProgress,
}: {
  connectedServer: ConnectedMCPServer
  tool: string
  args: Record<string, unknown>
  meta?: Record<string, unknown>
  signal: AbortSignal
  rpcTimeoutMs: number
  onProgress?: (data: MCPProgress) => void
}): Promise<z.infer<typeof CallToolResultSchema>> {
  const { client, name } = connectedServer
  if (signal.aborted) {
    throw createMcpAbortError()
  }

  const sdkOnProgress = onProgress
    ? (sdkProgress: {
        progress: number
        total?: number
        message?: string
      }) => {
        onProgress({
          type: 'mcp_progress',
          // @ts-ignore - recovered code
          status: 'progress',
          serverName: name,
          toolName: tool,
          progress: sdkProgress.progress,
          total: sdkProgress.total,
          progressMessage: sdkProgress.message,
        })
      }
    : undefined

  const initial = await client.request(
    {
      method: 'tools/call',
      params: {
        name: tool,
        arguments: args,
        ...(meta && Object.keys(meta).length > 0 ? { _meta: meta } : {}),
        task: {},
      },
    },
    z.union([CreateTaskResultSchema, CallToolResultSchema]),
    {
      signal,
      timeout: rpcTimeoutMs,
      onprogress: sdkOnProgress,
    },
  )

  const createdTask = CreateTaskResultSchema.safeParse(initial)
  if (!createdTask.success) {
    return CallToolResultSchema.parse(initial)
  }

  const { task: created } = createdTask.data
  const { taskId } = created
  let status = created.status
  let statusMessage = created.statusMessage
  let pollIntervalMs = clampMcpTaskPollIntervalMs(created.pollInterval)
  const deadlineAt =
    typeof created.ttl === 'number' &&
    Number.isFinite(created.ttl) &&
    created.ttl > 0
      ? Date.now() + created.ttl + rpcTimeoutMs
      : undefined

  const emitTaskStatusProgress = (msg?: string) => {
    if (!onProgress) return
    onProgress({
      type: 'mcp_progress',
      // @ts-ignore - recovered code
      status: 'progress',
      serverName: name,
      toolName: tool,
      progress: 0,
      progressMessage: msg ?? `Task ${taskId}: ${status}`,
    })
  }
  emitTaskStatusProgress(statusMessage)

  const isTerminal = (s: string) =>
    s === 'completed' || s === 'failed' || s === 'cancelled'

  let wakeWaiter: (() => void) | undefined
  let notifiedUpdate = false

  const removeStatusListener = addMcpNotificationListener(
    client,
    'notifications/tasks/status',
    params => {
      if (!params || params.taskId !== taskId) return
      if (typeof params.status === 'string') {
        status = params.status as typeof status
      }
      if (typeof params.statusMessage === 'string') {
        statusMessage = params.statusMessage
      }
      if (typeof params.pollInterval === 'number') {
        pollIntervalMs = clampMcpTaskPollIntervalMs(params.pollInterval)
      }
      notifiedUpdate = true
      emitTaskStatusProgress(statusMessage)
      wakeWaiter?.()
    },
  )

  let cancelSent = false
  const sendCancelOnce = () => {
    if (cancelSent || isTerminal(status)) return
    cancelSent = true
    void client
      .request(
        { method: 'tasks/cancel', params: { taskId } },
        CancelTaskResultSchema,
      )
      .catch(() => {})
  }

  const onAbort = () => {
    sendCancelOnce()
    wakeWaiter?.()
  }
  signal.addEventListener('abort', onAbort, { once: true })

  try {
    while (!isTerminal(status)) {
      if (signal.aborted) {
        sendCancelOnce()
        throw createMcpAbortError()
      }
      if (deadlineAt !== undefined && Date.now() > deadlineAt) {
        sendCancelOnce()
        throw new TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS(
          `MCP server "${name}" task "${taskId}" for tool "${tool}" exceeded TTL`,
          'MCP task TTL exceeded',
        )
      }

      notifiedUpdate = false
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          wakeWaiter = undefined
          resolve()
        }, pollIntervalMs)
        timer.unref?.()
        wakeWaiter = () => {
          clearTimeout(timer)
          wakeWaiter = undefined
          resolve()
        }
      })

      if (signal.aborted) {
        sendCancelOnce()
        throw createMcpAbortError()
      }
      if (isTerminal(status)) {
        break
      }
      if (!notifiedUpdate || !isTerminal(status)) {
        const latest = await client.request(
          { method: 'tasks/get', params: { taskId } },
          GetTaskResultSchema,
          { signal, timeout: rpcTimeoutMs },
        )
        const prevMsg = statusMessage
        const prevStatus = status
        status = latest.status
        statusMessage = latest.statusMessage
        if (typeof latest.pollInterval === 'number') {
          pollIntervalMs = clampMcpTaskPollIntervalMs(latest.pollInterval)
        }
        if (statusMessage !== prevMsg || status !== prevStatus) {
          emitTaskStatusProgress(statusMessage)
        }
      }
    }

    if (signal.aborted) {
      throw createMcpAbortError()
    }
    if (status === 'cancelled') {
      throw new TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS(
        statusMessage
          ? `MCP server "${name}" task "${taskId}" was cancelled: ${statusMessage}`
          : `MCP server "${name}" task "${taskId}" was cancelled`,
        'MCP task cancelled',
      )
    }

    return await client.request(
      { method: 'tasks/result', params: { taskId } },
      CallToolResultSchema,
      { signal, timeout: rpcTimeoutMs },
    )
  } finally {
    removeStatusListener()
    signal.removeEventListener('abort', onAbort)
  }
}

async function callMCPTool({
  client: connectedServer,
  tool,
  args,
  meta,
  signal,
  onProgress,
  maxResultSizeChars,
  taskSupport,
}: {
  client: ConnectedMCPServer
  tool: string
  args: Record<string, unknown>
  meta?: Record<string, unknown>
  signal: AbortSignal
  onProgress?: (data: MCPProgress) => void
  maxResultSizeChars?: number
  taskSupport?: McpToolTaskSupport
}): Promise<{
  content: MCPToolResult
  _meta?: Record<string, unknown>
  structuredContent?: Record<string, unknown>
}> {
  const { client, name, config } = connectedServer
  const toolStartTime = Date.now()
  let progressInterval: NodeJS.Timeout | undefined

  try {
    logMCPDebug(name, `Calling MCP tool: ${tool}`)

    // Set up progress logging for long-running tools (every 30 seconds)
    progressInterval = setInterval(
      (startTime, name, tool) => {
        const elapsed = Date.now() - startTime
        const elapsedSeconds = Math.floor(elapsed / 1000)
        const duration = `${elapsedSeconds}s`
        logMCPDebug(name, `Tool '${tool}' still running (${duration} elapsed)`)
      },
      30000, // Log every 30 seconds
      toolStartTime,
      name,
      tool,
    )

    const timeoutMs = getMcpToolTimeoutMs(config)
    const useMcpTask = shouldUseMcpTask(connectedServer, taskSupport)

    let result: Awaited<ReturnType<Client['callTool']>>
    if (useMcpTask) {
      result = await executeTaskAugmentedMcpToolCall({
        connectedServer,
        tool,
        args,
        meta,
        signal,
        rpcTimeoutMs: timeoutMs,
        onProgress,
      })
    } else {
      // Use Promise.race with our own timeout to handle cases where SDK's
      // internal timeout doesn't work (e.g., SSE stream breaks mid-request)
      let timeoutId: NodeJS.Timeout | undefined

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          (reject, name, tool, timeoutMs) => {
            reject(
              new TelemetrySafeError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS(
                `MCP server "${name}" tool "${tool}" timed out after ${Math.floor(timeoutMs / 1000)}s`,
                'MCP tool timeout',
              ),
            )
          },
          timeoutMs,
          reject,
          name,
          tool,
          timeoutMs,
        )
      })

      result = await Promise.race([
        client.callTool(
          {
            name: tool,
            arguments: args,
            _meta: meta,
          },
          {
            signal,
            timeout: timeoutMs,
            onprogress: onProgress
              ? sdkProgress => {
                  onProgress({
                    type: 'mcp_progress',
                    // @ts-ignore - recovered code
                    status: 'progress',
                    serverName: name,
                    toolName: tool,
                    progress: sdkProgress.progress,
                    total: sdkProgress.total,
                    progressMessage: sdkProgress.message,
                  })
                }
              : undefined,
          },
        ),
        timeoutPromise,
      ]).finally(() => {
        if (timeoutId) {
          clearTimeout(timeoutId)
        }
      })
    }

    if ('isError' in result && result.isError) {
      let errorDetails = 'Unknown error'
      if (
        'content' in result &&
        Array.isArray(result.content) &&
        result.content.length > 0
      ) {
        const details = result.content.flatMap(item => {
          if (!item || typeof item !== 'object') return []
          if ('text' in item) return [String(item.text)]
          if (item.type === 'resource_link') {
            const link = `[Resource link: ${item.name}] ${item.uri}`
            return [item.description ? `${link} (${item.description})` : link]
          }
          return []
        })
        if (details.length > 0) {
          errorDetails = details.join('\n')
        }
      } else if ('error' in result) {
        // Fallback for legacy error format
        errorDetails = String(result.error)
      }
      logMCPError(name, errorDetails)
      throw new McpToolCallError_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS(
        errorDetails,
        'MCP tool returned error',
        '_meta' in result && result._meta ? { _meta: result._meta } : undefined,
      )
    }
    const elapsed = Date.now() - toolStartTime
    const duration =
      elapsed < 1000
        ? `${elapsed}ms`
        : elapsed < 60000
          ? `${Math.floor(elapsed / 1000)}s`
          : `${Math.floor(elapsed / 60000)}m ${Math.floor((elapsed % 60000) / 1000)}s`

    logMCPDebug(name, `Tool '${tool}' completed successfully in ${duration}`)

    // Log code indexing tool usage
    const codeIndexingTool = detectCodeIndexingFromMcpServerName(name)
    if (codeIndexingTool) {
      logEvent('tengu_code_indexing_tool_used', {
        tool: codeIndexingTool as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        source:
          'mcp' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        success: true,
      })
    }

    const content = await processMCPResult(
      result,
      tool,
      name,
      maxResultSizeChars,
    )
    return {
      content,
      _meta: result._meta as Record<string, unknown> | undefined,
      structuredContent: result.structuredContent as
        | Record<string, unknown>
        | undefined,
    }
  } catch (e) {
    // Clear intervals on error
    if (progressInterval !== undefined) {
      clearInterval(progressInterval)
    }

    const elapsed = Date.now() - toolStartTime

    if (e instanceof Error && e.name !== 'AbortError') {
      logMCPDebug(
        name,
        `Tool '${tool}' failed after ${Math.floor(elapsed / 1000)}s: ${e.message}`,
      )
    }

    // Check for 401 errors indicating expired/invalid OAuth tokens
    if (e instanceof Error) {
      if (getHttpErrorStatus(e) === 401 || e instanceof UnauthorizedError) {
        logMCPDebug(
          name,
          `Tool call returned 401 Unauthorized - token may have expired`,
        )
        logEvent('tengu_mcp_tool_call_auth_error', {})
        throw new McpAuthError(
          name,
          `MCP server "${name}" requires re-authorization (token expired)`,
        )
      }

      // Check for session expiry — two error shapes can surface here:
      // 1. Direct 404 + JSON-RPC -32001 from the server (SdkHttpError)
      // 2. SdkError ConnectionClosed — the SDK closes the transport
      //    after the onerror handler fires, so the pending callTool() rejects
      //    with this derived error instead of the original 404.
      // In both cases, clear the connection cache so the next tool call
      // creates a fresh session.
      const isSessionExpired = isMcpSessionExpiredError(e)
      const isConnectionClosedOnHttp =
        e instanceof SdkError &&
        e.code === SdkErrorCode.ConnectionClosed &&
        (config.type === 'http' || config.type === 'claudeai-proxy')
      if (isSessionExpired || isConnectionClosedOnHttp) {
        logMCPDebug(
          name,
          `MCP session expired during tool call (${isSessionExpired ? '404/-32001' : 'connection closed'}), clearing connection cache for re-initialization`,
        )
        logEvent('tengu_mcp_session_expired', {})
        await clearServerCache(name, config)
        throw new McpSessionExpiredError(name)
      }
    }

    // When the users hits esc, avoid logspew
    if (!(e instanceof Error) || e.name !== 'AbortError') {
      throw e
    }
    return { content: undefined }
  } finally {
    // Always clear intervals
    if (progressInterval !== undefined) {
      clearInterval(progressInterval)
    }
  }
}

function extractToolUseId(message: AssistantMessage): string | undefined {
  if (message.message.content[0]?.type !== 'tool_use') {
    return undefined
  }
  // @ts-ignore - recovered code
  return message.message.content[0].id
}

/**
 * Sets up SDK MCP clients by creating transports and connecting them.
 * This is used for SDK MCP servers that run in the same process as the SDK.
 *
 * @param sdkMcpConfigs - The SDK MCP server configurations
 * @param sendMcpMessage - Callback to send MCP messages through the control channel
 * @returns Connected clients, their tools, and transport map for message routing
 */
export async function setupSdkMcpClients(
  sdkMcpConfigs: Record<string, McpSdkServerConfig>,
  sendMcpMessage: (
    serverName: string,
    message: JSONRPCMessage,
  ) => Promise<JSONRPCMessage>,
): Promise<{
  clients: MCPServerConnection[]
  tools: Tool[]
}> {
  const clients: MCPServerConnection[] = []
  const tools: Tool[] = []

  // Connect to all servers in parallel
  const results = await Promise.allSettled(
    Object.entries(sdkMcpConfigs).map(async ([name, config]) => {
      const transport = new SdkControlClientTransport(name, sendMcpMessage)

      const client = new Client(
        {
          name: 'claude-code',
          title: 'Claude Code',
          version: MACRO.VERSION ?? 'unknown',
          description: "Anthropic's agentic coding tool",
          websiteUrl: PRODUCT_URL,
        },
        {
          capabilities: {},
        },
      )

      try {
        // Connect the client
        prepareMcpWireTransport(transport, name)
        if (feature('KAIROS') || feature('KAIROS_CHANNELS')) {
          prepareChannelTransport(transport)
        }
        await client.connect(transport)

        // Get capabilities from the server
        const capabilities = client.getServerCapabilities()

        // Create the connected client object
        const connectedClient: MCPServerConnection = {
          type: 'connected',
          name,
          capabilities: capabilities || {},
          serverInfo: client.getServerVersion(),
          instructions: getMcpServerInstructions(client.getInstructions(), name),
          client,
          config: { ...config, scope: 'dynamic' as const },
          cleanup: async () => {
            await client.close()
          },
        }

        // Fetch tools if the server has them
        const serverTools: Tool[] = []
        if (capabilities?.tools) {
          const sdkTools = await fetchToolsForClient(connectedClient)
          serverTools.push(...sdkTools)
        }

        return {
          client: connectedClient,
          tools: serverTools,
        }
      } catch (error) {
        // If connection fails, return failed server
        logMCPError(name, `Failed to connect SDK MCP server: ${error}`)
        return {
          client: {
            type: 'failed' as const,
            name,
            config: { ...config, scope: 'user' as const },
          },
          tools: [],
        }
      }
    }),
  )

  // Process results and collect clients and tools
  for (const result of results) {
    if (result.status === 'fulfilled') {
      clients.push(result.value.client)
      tools.push(...result.value.tools)
    }
    // If rejected (unexpected), the error was already logged inside the promise
  }

  return { clients, tools }
}
