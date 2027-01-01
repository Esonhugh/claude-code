import type { Database } from 'bun:sqlite'
import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync } from 'fs'
import { brotliDecompressSync } from 'zlib'
import { rm } from 'fs/promises'
import { homedir } from 'os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'path'
import { z } from 'zod/v4'
import { checkoutNotice } from '../commands/fork/fork.js'
import { addToHistory, getTimestampedHistory } from '../history.js'
import { ensureWebModelDiscovery, fetchBootstrapData } from '../services/api/bootstrap.js'
import { PERMISSION_MODES } from '../types/permissions.js'
import { findGitRoot } from '../utils/git.js'
import { getAPIProvider } from '../utils/model/providers.js'
import { lazySchema } from '../utils/lazySchema.js'
import { MCP_APP_FRAME_CSP, MCP_APP_FRAME_HTML, MCP_APP_FRAME_PATH } from './mcpAppFrame.js'
import { MODS_FRAME_CSP, MODS_FRAME_HTML, MODS_FRAME_PATH } from './modsFrame.js'
import { getMainLoopModel } from '../utils/model/model.js'
import { getModelInfos } from '../utils/model/modelInfos.js'
import { getInitialSettings } from '../utils/settings/settings.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import { getWebCodeModeRefusal } from '../tools/REPLTool/codeModeGate.js'
import { ensureModelStringsInitialized } from '../utils/model/modelStrings.js'
import type { ServerLogger } from '../server/serverLog.js'
import type { SessionInfo } from '../server/types.js'
import {
  type ChannelHold,
  type SessionManager,
  SessionManagerError,
  type SessionSocket,
} from '../server/sessionManager.js'
import { isCoordinatorMode } from '../coordinator/coordinatorMode.js'
import { getFlagSettingsPath } from '../bootstrap/state.js'
import {
  getGlobalConfig,
  isPathTrusted,
  resetGlobalConfigCache,
  savePathTrusted,
} from '../utils/config.js'
import { getSharedGlobalClaudeFile } from '../utils/env.js'
import { getClaudeConfigHomeDir, isEnvTruthy } from '../utils/envUtils.js'
import { normalizePathForConfigKey } from '../utils/path.js'
import { createBunPtyDriver } from '../utils/pty/bunPtyDriver.js'
import { PtySessionManager } from '../utils/pty/PtySessionManager.js'
import { MAX_TERMINAL_SIZE } from '../utils/pty/types.js'
import { formatPeerAddress } from '../utils/peerProtocol.js'
import { SETTINGS_PROFILE_ENV } from '../utils/settingsProfile.js'
import { listAllLiveSessions } from '../utils/udsClient.js'
import { resolveSessionFilePath } from '../utils/sessionStoragePortable.js'
import { defaultTreeWorkspace, identifyTreeRoot, listProjectTree, projectTreePath, projectTreeSupported, type TreeRoot } from './projectTree.js'
import {
  cleanupConvertedPdfs,
  convertToPdf,
  DEFAULT_UPLOAD_LIMITS,
  listWorkspaceFiles,
  resolveAllowedFile,
  saveUpload,
  transcriptFileScope,
  UploadError,
  type UploadLimits,
} from './files.js'
import {
  AGENT_ID,
  findAgentIssuers,
  forkSessionWithInfo,
  listHistory,
  readAgentTranscript,
  readSnippet,
  readTranscript,
  renameSession,
  SESSION_ID,
} from './history.js'
import { type AccountBackend, createAccountApi } from './account.js'
import { coordinatorSpawn } from './coordinator.js'
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  ScheduleError,
  type ScheduleTarget,
  updateSchedule,
} from './schedules.js'
import { createCronScheduler, type CronScheduler } from '../utils/cronScheduler.js'
import { hasCronTasksSync } from '../utils/cronTasks.js'
import {
  coordinatorSessionIds,
  createSessionProfile,
  deleteSessionMeta,
  deleteSessionProfile,
  effectiveSessionConfig,
  getSessionProfile,
  listSessionProfiles,
  openProjectsDb,
  patchSessionMeta,
  patchSessionSettings,
  type Project,
  ProjectStore,
  readFolders,
  readSessionConfig,
  readSessionMeta,
  readSessionSettings,
  readSessionSSH,
  type SessionSettings,
  type StoredSessionConfig,
  touchFolders,
  updateSessionProfile,
  writeSessionConfig,
  writeSessionSSH,
} from './projectsDb.js'
import { quote } from '../utils/bash/shellQuote.js'
import { resolveSSHConnection, SSHSessionError } from '../ssh/createSSHSession.js'
import { checkSSHProviderSupport, discoverSSHHosts } from '../ssh/sshConfigParser.js'
import {
  deleteSSHMirrorTranscript,
  readSSHAgentIssuersCache,
  readSSHAgentTranscriptCache,
  readSSHMirrorSnippet,
  readSSHMirrorTranscript,
  recordSSHMirrorLine,
  type SSHReadyInfo,
  truncateSSHMirrorFromMessage,
  writeSSHAgentIssuersCache,
  writeSSHAgentTranscriptCache,
  writeSSHMirrorMessages,
} from './sshSessionBridge.js'
import { type SessionConfig, sessionConfigSchema, sessionSpawnConfig, withChannelReceivers } from './sessionConfig.js'
import { deleteTranscript, loadSidebar } from './sidebar.js'
import { parseLine, type Task, TaskStore, transcriptTokens } from './tasks.js'
import * as ext from './extensions.js'
import { addressKind, isAllowedPeer, lanHostNames } from './network.js'
import { BRAND_ICON_PATH, loadBrandIcon } from './brandIcon.js'
import { serveStdio, STDIO_HOST } from './stdioTransport.js'
import {
  allowedHosts,
  checkToken,
  COOKIE_NAME,
  cookieHeader,
  readCookie,
  signCookie,
  untrustedReason,
  verifyCookie,
} from './auth.js'

export type WebAsset = { type: string; body: string | Uint8Array }

type WebManifestEntry = { type: string; text?: string; base64?: string }
type CompressedWebManifest = { brotli: string }

export function decodeWebManifest(raw: unknown): Map<string, WebAsset> {
  const entries: Record<string, WebManifestEntry> =
    raw !== null &&
    typeof raw === 'object' &&
    'brotli' in raw &&
    typeof (raw as CompressedWebManifest).brotli === 'string'
      ? (JSON.parse(
          brotliDecompressSync(
            Buffer.from((raw as CompressedWebManifest).brotli, 'base64'),
          ).toString('utf8'),
        ) as Record<string, WebManifestEntry>)
      : (raw as Record<string, WebManifestEntry>)

  const assets = new Map<string, WebAsset>()
  for (const [path, entry] of Object.entries(entries)) {
    assets.set(path, {
      type: entry.type,
      body: entry.text ?? Buffer.from(entry.base64 ?? '', 'base64'),
    })
  }
  return assets
}

export type WebServerConfig = {
  host: string
  port: number
  token: string
  cookieKey: Buffer
  workspace: string
  /** Startup metadata: true only when using the built-in workspace, not --workspace. */
  usesDefaultWorkspace?: boolean
  /** Uploads land in `<uploadsDir>/<session id>/`. */
  uploadsDir: string
  uploadLimits?: UploadLimits
  /** Defaults to the Claude config dir. Only the normalized brand icon can be served from it. */
  configDir?: string
  trustedHosts?: string[]
  /** Also answer to this machine's LAN addresses and `<hostname>.local`. */
  allowLocalNetwork?: boolean
  /** PEM file paths; when set the server speaks https/wss only. */
  tls?: { cert: string; key: string }
  /** Origins from `parsePreviewOrigin` that the page may frame. */
  previewOrigins?: string[]
  /** Folder trust as the TUI's trust dialog records it; replaceable in tests. */
  folderTrust?: { isTrusted: (dir: string) => boolean; save: (dir: string) => void }
  /** Defaults to this machine's credential store and settings (tests pass a fake). */
  account?: AccountBackend
  /** Defaults to `<configDir>/web/projects.sqlite`; tests pass `:memory:`. */
  projectsDb?: string
  /** Opens a file or folder with the OS default app; resolves to an error message. Tests pass a fake. */
  openLocal?: (path: string) => Promise<string | undefined>
  /** Serve over these streams (see `serveStdio`) instead of a port; no sign-in cookie is needed. */
  stdio?: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream }
  /** Automatically discover and await remote provider/gateway models in `/api/models`. Defaults to `!account`. */
  discoverModels?: boolean
  /** Override path to OpenSSH client config (`~/.ssh/config`) for host discovery (tests). */
  sshConfigPath?: string
}

type SocketData = { sessionId: string }

// CSP host sources cannot name IPv6 literals, so `[::1]` is not listed.
const LOOPBACK_FRAME_SOURCES = ['localhost', '127.0.0.1'].flatMap(host => [
  `http://${host}:*`,
  `https://${host}:*`,
])

/** The page's CSP; loopback dev servers and `--preview-origin`s may be framed. */
export function contentSecurityPolicy(previewOrigins: string[] = []): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    ["frame-src 'self' blob:", ...LOOPBACK_FRAME_SOURCES, ...previewOrigins].join(' '),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

/**
 * A `--preview-origin` value as a bare origin (`http://host:port`), or
 * undefined unless it is http(s) with no credentials, path, query, fragment
 * or wildcard. The result goes into the CSP, so nothing else may get through.
 */
export function parsePreviewOrigin(value: string): string | undefined {
  if (/[*?#\s]/.test(value)) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username || url.password || url.pathname !== '/') return undefined
  // WHATWG hosts may still hold `;` or `,`, which would split the CSP, and
  // CSP host sources cannot name IPv6 literals.
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(url.hostname)) {
    return undefined
  }
  return url.origin
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
}

const openBodySchema = lazySchema(() =>
  z.object({ path: z.string().max(4096).optional(), reveal: z.boolean().optional(), resolve_only: z.boolean().optional() }),
)

// A model alias or id, up to 128 characters. It reaches the session as one `--model` argv entry or one
// env value, never through a shell, so gateway ids with spaces or any script ("Opus 5.5") pass.
// Not allowed: a leading `-` (read as a flag), edge whitespace, control and format characters.
const MODEL = /^[^\s\p{C}-](?:[^\p{C}\p{Zl}\p{Zp}]{0,126}[^\s\p{C}])?$/u

const createSessionBodySchema = lazySchema(() =>
  z.object({
    cwd: z.string().optional(),
    // SSH host alias from `~/.ssh/config`, `settings.sshConfigs` id, or `user@host` (#1780).
    ssh_host: z.string().trim().min(1).max(256).optional(),
    // A temporary chat: a fresh empty folder under `<config>/web/temp`.
    temporary: z.boolean().optional(),
    resume: z.string().regex(SESSION_ID).optional(),
    // The user accepted the trust confirmation for `cwd` (the TUI's trust dialog).
    trust: z.boolean().optional(),
    permission_mode: z.enum(PERMISSION_MODES).optional(),
    // A model alias or id; passed to `--model` as one argv entry.
    model: z.string().regex(MODEL).optional(),
    // An effort level, passed to `--effort` (a resumed session keeps the one the page showed).
    effort: z.string().regex(EFFORT).optional(),
    // An auto-compact context window override (null resets to auto) applied on child stdin before turn 1.
    context_window: z.number().int().min(100_000).max(1_000_000).nullable().optional(),
    // A new session's config (#796): a profile and its own entries over it. A resumed session keeps the stored one.
    profile_id: z.string().regex(PROFILE_ID).nullable().optional(),
    config: sessionConfigSchema().optional(),
  }),
)

// A prompt the page sent, kept in the CLI's ↑ history (`history.jsonl`) under its folder.
const promptHistoryBodySchema = lazySchema(() =>
  z.object({
    cwd: z.string().min(1),
    session_id: z.string().regex(SESSION_ID).optional(),
    text: z.string().trim().min(1).max(100_000),
  }),
)

const projectFieldsSchema = lazySchema(() =>
  z.object({
    name: z.string().trim().min(1).max(200),
    instructions: z.string().max(20_000).optional(),
    // A model alias or id for CLAUDE_CODE_SUBAGENT_MODEL; null inherits the coordinator's.
    worker_model: z.string().regex(MODEL).nullable().optional(),
    // CLAUDE_CODE_SUBAGENT_EFFORT; null inherits the coordinator's.
    worker_effort: z.string().regex(EFFORT).nullable().optional(),
    permission_mode: z.enum(PERMISSION_MODES).optional(),
    // The session profile the coordinator starts with; null: none.
    coordinator_profile_id: z.string().regex(PROFILE_ID).nullable().optional(),
  }),
)
const createProjectBodySchema = lazySchema(() =>
  projectFieldsSchema()
    .extend({
      cwd: z.string().min(1).max(4096),
      // The user accepted the trust confirmation for `cwd`.
      trust: z.boolean().optional(),
    })
    .strict(),
)
const patchProjectBodySchema = lazySchema(() =>
  projectFieldsSchema()
    .partial()
    .strict(),
)

const SCHEDULE_ID = /^[A-Za-z0-9_-]{1,64}$/
const createScheduleBodySchema = lazySchema(() =>
  z
    .object({
      cwd: z.string().min(1).max(4096).optional(),
      cron: z.string().min(1).max(200),
      prompt: z.string().min(1).max(8000),
      recurring: z.boolean().optional(),
      trust: z.boolean().optional(),
    })
    .strict(),
)
const patchScheduleBodySchema = lazySchema(() =>
  z
    .object({
      cwd: z.string().min(1).max(4096),
      cron: z.string().min(1).max(200).optional(),
      prompt: z.string().min(1).max(8000).optional(),
      recurring: z.boolean().optional(),
      trust: z.boolean().optional(),
    })
    .strict(),
)

/**
 * The CLI's theme (`/theme`) as the page's light, dark or system: what the page
 * shows until a theme is picked in its own settings. A custom theme and `auto`
 * follow the system.
 */
export function cliWebTheme(setting: string | undefined): 'system' | 'light' | 'dark' {
  if (setting?.startsWith('light')) return 'light'
  if (setting?.startsWith('dark')) return 'dark'
  return 'system'
}

/**
 * A project folder as an absolute, normalized real path: `~` is the home
 * folder, anything else must already be absolute. Undefined unless it is a
 * folder.
 */
export function normalizeProjectDir(input: string, home = homedir()): string | undefined {
  const raw = input.trim()
  const expanded = raw === '~' ? home : /^~[\\/]/.test(raw) ? join(home, raw.slice(2)) : raw
  if (!isAbsolute(expanded) || expanded.includes('\0')) return undefined
  const path = resolve(expanded)
  return isDirectory(path) ? realpathSync(path) : undefined
}

const WS_PATH = /^\/api\/sessions\/([^/]+)\/ws$/
const SESSION_PATH = /^\/api\/sessions\/([^/]+)$/
const OPEN_PATH = /^\/api\/sessions\/([^/]+)\/open$/
const SESSION_META_PATH = /^\/api\/sessions\/([^/]+)\/meta$/
const HISTORY_PATH = /^\/api\/history\/([^/]+)$/
const HISTORY_MESSAGES_PATH = /^\/api\/history\/([^/]+)\/messages$/
const AGENT_MESSAGES_PATH = /^\/api\/history\/([^/]+)\/agents\/([^/]+)\/messages$/
const AGENT_ISSUERS_PATH = /^\/api\/history\/([^/]+)\/agent-issuers$/
const FILES_PATH = /^\/api\/files\/([^/]+)(\/pdf|\/list)?$/
const SNIPPET_PATH = /^\/api\/history\/([^/]+)\/snippet$/
const FORK_PATH = /^\/api\/history\/([^/]+)\/fork$/
const PROJECT_PATH = /^\/api\/projects\/([^/]+)(?:\/(coordinator|tasks|unarchive)(?:\/([^/]+)(?:\/(transcript|review))?)?)?$/
const EFFORT = /^[a-z]{1,20}$/
const PROFILE_ID = /^[\w-]{1,100}$/
const SESSION_CONFIG_PATH = /^\/api\/sessions\/([^/]+)\/config$/
const PROFILE_PATH = /^\/api\/session-profiles(?:\/([^/]+))?$/
const TERMINAL_ID = /^term-\d{1,12}$/
const TERMINALS_PATH = /^\/api\/terminals(?:\/([^/]+)(?:\/(input))?)?$/

const openTerminalBodySchema = lazySchema(() =>
  z
    .strictObject({
      cwd: z.string().min(1).max(4096).optional(),
      session_id: z.string().regex(SESSION_ID).optional(),
      project_id: z.string().regex(SESSION_ID).optional(),
      cols: z.number().int().min(10).max(MAX_TERMINAL_SIZE.cols).optional(),
      rows: z.number().int().min(4).max(MAX_TERMINAL_SIZE.rows).optional(),
    })
    .refine(b => !b.cwd || !b.cwd.includes('\0')),
)

const inputTerminalBodySchema = lazySchema(() =>
  z
    .strictObject({
      data: z.string().max(16_384).optional(),
      signal: z.enum(['SIGINT', 'SIGTERM']).optional(),
      cols: z.number().int().min(10).max(MAX_TERMINAL_SIZE.cols).optional(),
      rows: z.number().int().min(4).max(MAX_TERMINAL_SIZE.rows).optional(),
    })
    .refine(
      b =>
        b.data !== undefined ||
        b.signal !== undefined ||
        (b.cols !== undefined && b.rows !== undefined),
    ),
)

// Served as text so a file from the workspace never runs as a page on this origin.
// Markup and script would run as this origin (with the page's API), so they are shown as text.
// Decided by the served type: Bun maps more extensions to these than any list here (.shtml, .xht, .cjs, .ts…).
const ACTIVE_TYPE = /html|xml|javascript|ecmascript/i

const MEDIA_CONTENT_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
}

function fileContentType(path: string, detectedType: string): string {
  const mediaType = MEDIA_CONTENT_TYPES[extname(path).toLowerCase()]
  if (mediaType) return mediaType
  return ACTIVE_TYPE.test(detectedType)
    ? 'text/plain; charset=utf-8'
    : detectedType || 'application/octet-stream'
}

function fileDisposition(path: string, download: boolean): string {
  return `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(basename(path))}`
}

function fileResponse(req: Request, path: string, download: boolean): Response {
  const file = Bun.file(path)
  const size = file.size
  const headOnly = req.method === 'HEAD'
  const type = fileContentType(path, file.type)
  const headers: Record<string, string> = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Content-Disposition': fileDisposition(path, download),
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '')
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (start > end || start >= size) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${size}` },
      })
    }
    return new Response(headOnly ? null : file.slice(start, end + 1), {
      status: 206,
      headers: {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': String(end - start + 1),
      },
    })
  }
  return new Response(headOnly ? null : file, {
    headers: { ...headers, 'Content-Length': String(size) },
  })
}

const renameBodySchema = lazySchema(() =>
  z.object({ title: z.string().trim().min(1).max(200) }),
)

// The sidebar's marks on a session; `title: null` drops a rename.
const sessionMetaBodySchema = lazySchema(() =>
  z
    .strictObject({
      title: z.string().trim().min(1).max(200).nullable().optional(),
      pinned: z.boolean().optional(),
      unread: z.boolean().optional(),
      archived: z.boolean().optional(),
      project_id: z.string().regex(/^[\w-]{1,100}$/).nullable().optional(),
    })
    .refine(body => Object.keys(body).length > 0),
)

function intParam(url: URL, name: string, fallback: number, max: number): number {
  const value = Number(url.searchParams.get(name) ?? fallback)
  return Number.isInteger(value) && value >= 0 ? Math.min(value, max) : fallback
}

async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json()
  } catch {
    return undefined
  }
}

function errorResponse(status: number, message: string): Response {
  return Response.json({ error: message }, { status })
}

const EXT_PATH = /^\/api\/ext\/([a-z]+)(?:\/([^/]+))?(?:\/([a-z]+))?$/
const onBodySchema = lazySchema(() => z.object({ on: z.boolean() }))
const pluginBodySchema = lazySchema(() =>
  z.object({
    id: z.string().max(300),
    action: z.enum(['install', 'uninstall', 'enable', 'disable', 'update']),
    scope: z.enum(['user', 'project', 'local']).optional(),
  }),
)
const pluginConfigSchema = lazySchema(() => z.object({ values: z.record(z.string().max(200), z.string()) }))
const marketplaceBodySchema = lazySchema(() =>
  z
    .object({ source: z.string().max(500) })
    .or(z.object({ name: z.string().max(200), action: z.enum(['refresh', 'remove']) }))
    .or(z.object({ action: z.literal('refresh-all') })),
)
const profileBodySchema = lazySchema(() =>
  z.strictObject({ name: z.string().trim().min(1).max(100), config: sessionConfigSchema() }),
)
const patchProfileBodySchema = lazySchema(() =>
  profileBodySchema()
    .partial()
    .refine(body => Object.keys(body).length > 0),
)
const sessionConfigBodySchema = lazySchema(() =>
  z.strictObject({
    profile_id: z.string().regex(PROFILE_ID).nullable(),
    overrides: sessionConfigSchema(),
  }),
)
const channelBodySchema = lazySchema(() => z.object({ plugin: z.string().max(300), on: z.boolean() }))
const memoryToggleSchema = lazySchema(() => z.object({ key: z.enum(['autoMemory', 'sqlite']), on: z.boolean() }))
const memoryCreateSchema = lazySchema(() => z.object({ kind: z.enum(['user', 'project']) }))
const modSourceSchema = lazySchema(() => z.object({ source: z.string().max(512 * 1024) }))
const configScopeSchema = lazySchema(() => z.enum(['user', 'project', 'local']))
const configValueSchema = lazySchema(() =>
  z.union([z.boolean(), z.string(), z.number(), z.array(z.string())]),
)
const configBodySchema = lazySchema(() =>
  z.union([
    z.object({
      scope: configScopeSchema().optional(),
      entries: z
        .array(
          z.object({
            key: z.string().trim().min(1).max(200),
            value: configValueSchema().optional(),
            unset: z.boolean().optional(),
          }),
        )
        .min(1)
        .max(200),
    }),
    z.object({
      scope: configScopeSchema().optional(),
      key: z.string().trim().min(1).max(200),
      value: configValueSchema().optional(),
      unset: z.boolean().optional(),
    }),
  ]),
)

async function parseBody<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await readJson(req))
  if (!parsed.success) throw new ext.ExtError('Invalid request')
  return parsed.data
}

/**
 * The sidebar dialogs' data and actions (see extensions.ts).
 *
 *   GET  /api/ext/skills                 → skills with group, source and on/off
 *   GET  /api/ext/skills/:name           → { content } of its SKILL.md
 *   PUT  /api/ext/skills/:name {on}      → skillOverrides in local settings
 *   GET  /api/ext/plugins                → { installed, builtin, discover, marketplaces, errors, notes }
 *   POST /api/ext/plugins {id, action, scope?} → install/uninstall/enable/disable/update
 *   GET|PUT /api/ext/plugins/:id/config  → userConfig options, as `claude plugin configure`
 *   POST /api/ext/marketplaces {source} | {name, action} | {action: 'refresh-all'}
 *   GET  /api/ext/channels               → channel plugins, their defaults, the sessions listening
 *                                          on each and the one receiving (the last to turn it on)
 *   PUT  /api/ext/channels {plugin, on}  → default `--channels` for new sessions
 *   GET  /api/ext/memory                 → memory files, auto memory, FTS index
 *   GET  /api/ext/memory/search?q=&scope=
 *   PUT  /api/ext/memory {key, on}       → autoMemoryEnabled / memory.sqlite.enabled
 *   GET  /api/ext/hooks                  → hooks by source, disableAllHooks (read-only, like /hooks)
 *   GET  /api/ext/mods                   → plugins with hook modules
 *   GET|PUT /api/ext/mods/:id/source     → entry module source
 *   PUT  /api/ext/mods/:id {on}
 *   GET  /api/ext/stats                  → daily tokens/sessions, streaks, hours
 *
 * A change to plugins reaches every running session (`pluginsChanged`). Local
 * and ssh marketplace sources are taken only from the desktop app (`--stdio`).
 */
async function handleExtApi(
  req: Request,
  url: URL,
  configDir: string,
  {
    desktop,
    pluginsChanged,
    skillsChanged,
    configChanged,
    channelHolds = () => [],
    resolveContextCwd,
    resolveExplicitWorkspace,
  }: {
    desktop: boolean
    pluginsChanged: () => void
    skillsChanged?: () => void
    configChanged?: () => void
    channelHolds?: () => ChannelHold[]
    resolveContextCwd?: (url: URL) => Promise<string | null | undefined>
    resolveExplicitWorkspace?: () => string | undefined
  },
): Promise<Response> {
  const match = EXT_PATH.exec(url.pathname)
  if (!match) return errorResponse(404, 'Not found')
  const [, area, rawArg, sub] = match
  // The dialogs read and edit settings files that sessions, the TUI or the user also change.
  resetSettingsCache()
  resetGlobalConfigCache()
  const arg = rawArg === undefined ? undefined : decodeURIComponent(rawArg)
  const route = `${req.method} ${area}${arg === undefined ? '' : '/:arg'}${sub ? `/${sub}` : ''}`
  const ok = () => new Response(null, { status: 204 })
  try {
    switch (route) {
      case 'GET skills':
        return Response.json(await ext.listSkills())
      case 'GET skills/:arg':
        return Response.json(await ext.skillContent(arg!))
      case 'PUT skills/:arg':
        await ext.setSkillEnabled(arg!, (await parseBody(req, onBodySchema())).on)
        skillsChanged?.()
        configChanged?.()
        return ok()
      case 'GET plugins':
        return Response.json({ ...(await ext.listPlugins()), localSources: desktop })
      case 'POST plugins': {
        const body = await parseBody(req, pluginBodySchema())
        const result = await ext.pluginAction(body.action, body.id, body.scope)
        pluginsChanged()
        return Response.json(result)
      }
      case 'GET plugins/:arg/config':
        return Response.json(await ext.pluginConfig(arg!))
      case 'PUT plugins/:arg/config': {
        const result = await ext.savePluginConfig(arg!, (await parseBody(req, pluginConfigSchema())).values)
        pluginsChanged()
        return Response.json(result)
      }
      case 'POST marketplaces': {
        const body = await parseBody(req, marketplaceBodySchema())
        let result: unknown
        if ('source' in body) result = await ext.addMarketplace(body.source, { local: desktop })
        else if (body.action === 'refresh-all') result = await ext.refreshAllMarketplaces()
        else result = await ext.marketplaceAction(body.action, body.name)
        pluginsChanged()
        return Response.json(result)
      }
      case 'GET channels': {
        return Response.json(withChannelReceivers(await ext.listChannels(configDir), channelHolds()))
      }
      case 'PUT channels': {
        const body = await parseBody(req, channelBodySchema())
        await ext.setDefaultChannel(configDir, body.plugin, body.on)
        return ok()
      }
      case 'GET memory':
        return Response.json(await ext.listMemory((await resolveContextCwd?.(url)) ?? undefined))
      case 'GET memory/:arg':
        if (arg !== 'search') break
        return Response.json(
          await ext.searchMemoryIndex(
            url.searchParams.get('q') ?? '',
            (['memory', 'session'] as const).find(s => s === url.searchParams.get('scope')) ?? 'all',
            (await resolveContextCwd?.(url)) ?? undefined,
          ),
        )
      case 'PUT memory': {
        const body = await parseBody(req, memoryToggleSchema())
        ext.setMemoryToggle(body.key, body.on)
        configChanged?.()
        return ok()
      }
      case 'POST memory': {
        const body = await parseBody(req, memoryCreateSchema())
        return Response.json(await ext.createMemoryFile(body.kind, (await resolveContextCwd?.(url)) ?? undefined))
      }
      case 'GET hooks':
        return Response.json(await ext.listHooks())
      case 'GET mods':
        return Response.json(await ext.listMods())
      case 'PUT mods/:arg': {
        const result = await ext.setModEnabled(arg!, (await parseBody(req, onBodySchema())).on)
        pluginsChanged()
        return Response.json(result)
      }
      case 'GET mods/:arg/source':
        return Response.json(await ext.modSource(arg!))
      case 'PUT mods/:arg/source':
        await ext.saveModSource(arg!, (await parseBody(req, modSourceSchema())).source)
        pluginsChanged()
        return ok()
      case 'GET stats':
        return Response.json(await ext.loadStats())
      case 'GET config': {
        const resolvedCtx = await resolveContextCwd?.(url)
        const configCwd = resolvedCtx === null ? undefined : (resolvedCtx ?? resolveExplicitWorkspace?.())
        const rawScope = url.searchParams.get('scope')
        if (rawScope && rawScope !== 'user' && rawScope !== 'project' && rawScope !== 'local') {
          return errorResponse(400, 'Invalid scope')
        }
        const scope = (rawScope as 'user' | 'project' | 'local' | null) ?? 'user'
        if ((scope === 'project' || scope === 'local') && !configCwd) {
          return errorResponse(400, 'No active project or workspace directory for project/local scope')
        }
        const rows = await ext.listConfig(configCwd, scope)
        return Response.json({
          rows,
          scope,
          ...ext.describeConfigScopes(configCwd, desktop),
        })
      }
      case 'PUT config': {
        const resolvedCtx = await resolveContextCwd?.(url)
        const configCwd = resolvedCtx === null ? undefined : (resolvedCtx ?? resolveExplicitWorkspace?.())
        const body = await parseBody(req, configBodySchema())
        const rawScope = url.searchParams.get('scope') ?? body.scope
        if (rawScope && rawScope !== 'user' && rawScope !== 'project' && rawScope !== 'local') {
          return errorResponse(400, 'Invalid scope')
        }
        const scope = (rawScope as 'user' | 'project' | 'local' | undefined) ?? 'user'
        if ((scope === 'project' || scope === 'local') && !configCwd) {
          return errorResponse(400, 'No active project or workspace directory for project/local scope')
        }
        const result =
          'entries' in body
            ? await ext.batchSetConfig(body.entries, configCwd, scope)
            : await ext.setConfig(body.key, body.value, configCwd, scope, body.unset)
        configChanged?.()
        return Response.json({
          ...result,
          scope,
          ...ext.describeConfigScopes(configCwd, desktop),
        })
      }
    }
  } catch (err) {
    if (err instanceof ext.ExtError) return errorResponse(err.status, err.message)
    return errorResponse(500, err instanceof Error ? err.message : String(err))
  }
  return errorResponse(404, 'Not found')
}

type Listener = ReturnType<typeof Bun.serve>

/**
 * `0.0.0.0` means every interface: bind `::` first (dual-stack on most
 * systems), fall back to IPv4 when there is no IPv6, and add an IPv4 socket
 * on the same port where `::` is IPv6-only.
 */
function listen(
  host: string,
  port: number,
  serve: (hostname: string, port: number) => Listener,
): Listener[] {
  if (host !== '0.0.0.0') return [serve(host, port)]
  let v6: Listener
  try {
    v6 = serve('::', port)
  } catch {
    return [serve('0.0.0.0', port)]
  }
  try {
    return [v6, serve('0.0.0.0', v6.port ?? port)]
  } catch {
    return [v6]
  }
}

function realOr(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * Opens `path` with the OS default app (a folder in the file manager) on this machine.
 * Resolves to an error message, or undefined once the opener exited cleanly or is still
 * running after a moment: some openers stay in the foreground until the window closes.
 */
export function openLocal(path: string): Promise<string | undefined> {
  const win = process.platform === 'win32'
  const command = win ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  return new Promise(done => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, [path], { detached: true, stdio: 'ignore', windowsHide: true })
    } catch (err) {
      done(`${command}: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    const timer = setTimeout(() => {
      child.unref()
      done(undefined)
    }, 3000)
    child.once('error', err => {
      clearTimeout(timer)
      done(`${command}: ${err.message}`)
    })
    child.once('exit', code => {
      clearTimeout(timer)
      // explorer.exe exits 1 even when it opened the window.
      done(code === 0 || win ? undefined : `${command} exited with code ${code}`)
    })
  })
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Browser front end of `claude web`. The page is served only to a browser
 * holding the session cookie, which it gets by opening the printed
 * `/?token=` URL once. `/api` and the WebSocket additionally require the
 * request to come from this server's own origin.
 *
 *   GET    /api/info                    → { workspace, preview_origins, temp_root, home, version, local, workspace_tree, theme, brand_icon? }
 *   GET    /api/brand-icon.png           → optional PNG override (signed-in Web or Desktop pipe)
 *   GET    /api/models                  → { models, model } the model picker lists before any session runs, and the model one started without a pick runs
 *   GET    /api/sessions                → running sessions
 *   POST   /api/sessions                → { session_id, work_dir } (new or resume);
 *                                          409 { needs_trust } for an untrusted folder
 *   GET    /api/sessions/:id/tree?dir=   → bounded names/types under the admitted startup cwd (local only)
 *   GET    /api/sessions/:id/ws         → stream-json relay to the session
 *   DELETE /api/sessions/:id            → stop the session
 *   DELETE /api/sessions/:id?transcript=1 → stop it and delete its transcript
 *   PATCH  /api/sessions/:id/meta       → pin, unread, rename, archive, move to project
 *   GET    /api/sidebar?limit=          → sessions with their marks, folders' last change
 *   GET    /api/prompt-history?cwd=     → { prompts } the folder's ↑ history, newest first (the CLI's too)
 *   POST   /api/prompt-history          → add a prompt the page sent to that history
 *   GET    /api/history                 → transcripts on disk, newest first
 *   GET    /api/history/:id/messages    → a page of one transcript
 *   PATCH  /api/history/:id             → rename (custom title)
 *   GET    /api/history/:id/agents/:agent/messages → a subagent's transcript
 *   GET    /api/history/:id/agent-issuers?tool_use_id= → { [tool use id]: agent id }
 *   GET    /api/history/:id/snippet     → { snippet } first assistant text
 *   GET    /api/folder-files?cwd=&q=    → { files } `@` search in a trusted folder before a session exists
 *   POST   /api/files/:id?name=         → upload into the session's folder
 *   GET    /api/files/:id/list?q=       → { files } for `@` completion
 *   GET    /api/files/:id?path=         → a file the session may show (Range)
 *   GET    /api/files/:id/pdf?path=     → Office document converted to PDF
 *   /api/account*, /api/settings, /api/usage → see createAccountApi
 */
export function startWebServer(
  config: WebServerConfig,
  sessionManager: SessionManager,
  assets: Map<string, WebAsset>,
  logger: ServerLogger,
): { port: number; stop: (force?: boolean) => void } {
  const extraHosts = [
    ...(config.trustedHosts ?? []),
    ...(config.allowLocalNetwork ? lanHostNames() : []),
  ]
  let hosts = allowedHosts(config.port, extraHosts)
  const previewOrigins = config.previewOrigins ?? []
  const configDir = config.configDir ?? getClaudeConfigHomeDir()
  const tempRoot = join(configDir, 'web', 'temp')
  // Load once, only after the first authenticated request that needs branding.
  let brandIcon: ReturnType<typeof loadBrandIcon> | undefined
  const getBrandIcon = () => brandIcon ??= loadBrandIcon(configDir, config.stdio ? 'desktop' : 'web')
  let defaultWorkspace = config.usesDefaultWorkspace ? defaultTreeWorkspace(configDir, config.workspace) : undefined
  let defaultWorkspaceObserved = defaultWorkspace !== undefined
  const getDefaultWorkspace = (): TreeRoot | undefined => {
    if (!config.usesDefaultWorkspace) return undefined
    if (!defaultWorkspaceObserved) {
      defaultWorkspace = defaultTreeWorkspace(configDir, config.workspace)
      if (defaultWorkspace) defaultWorkspaceObserved = true
    }
    if (defaultWorkspace) {
      const current = identifyTreeRoot(defaultWorkspace.path)
      if (!current || current.dev !== defaultWorkspace.dev || current.ino !== defaultWorkspace.ino) {
        defaultWorkspace = undefined
      }
    }
    return defaultWorkspace
  }
  const ensureDefaultWorkspace = (): string => {
    let missing = false
    try {
      lstatSync(config.workspace)
    } catch (err) {
      missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
    }
    mkdirSync(config.workspace, { recursive: true })
    if (config.usesDefaultWorkspace && (missing || !defaultWorkspaceObserved)) {
      defaultWorkspace = defaultTreeWorkspace(configDir, config.workspace)
      defaultWorkspaceObserved = defaultWorkspace !== undefined
    }
    return realOr(config.workspace)
  }
  const treeAvailable = (local: boolean) => local && projectTreeSupported()
  // Object keys isolate reused IDs, with no ID-based exit callback to clear a newer binding.
  const sessionTreeRoots = new WeakMap<SessionInfo, { root: TreeRoot; projectId?: string }>()
  const csp = contentSecurityPolicy(previewOrigins)
  const withHeaders = (res: Response): Response => {
    res.headers.set('Content-Security-Policy', csp)
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
      res.headers.set(key, value)
    }
    return res
  }
  const discoverModels = config.discoverModels ?? !config.account
  const uploadLimits = config.uploadLimits ?? DEFAULT_UPLOAD_LIMITS
  let accountApi: ReturnType<typeof createAccountApi> | undefined
  const handleAccount = async (req: Request, url: URL) => {
    accountApi ??= createAccountApi(
      config.account ?? (await import('./accountBackend.js')).localAccountBackend(),
      {
        allowLocalNetwork: config.allowLocalNetwork === true,
        onAuthChanged: () => {
          hotReloadAuthEverywhere()
        },
        onSettingsChanged: () => {
          syncConfigEverywhere()
        },
      },
    )
    return accountApi(req, url)
  }

  function isSharedCliPathTrusted(dir: string): boolean {
    if (!process.env[SETTINGS_PROFILE_ENV] || (config.configDir && config.configDir !== getClaudeConfigHomeDir())) {
      return false
    }
    const sharedFile = getSharedGlobalClaudeFile()
    if (!existsSync(sharedFile)) return false
    try {
      const parsed = JSON.parse(readFileSync(sharedFile, 'utf8')) as {
        projects?: Record<string, { hasTrustDialogAccepted?: unknown }>
      }
      if (!parsed?.projects || typeof parsed.projects !== 'object') return false
      let currentPath = normalizePathForConfigKey(resolve(dir))
      while (true) {
        if (parsed.projects[currentPath]?.hasTrustDialogAccepted) return true
        const parentPath = normalizePathForConfigKey(resolve(currentPath, '..'))
        if (parentPath === currentPath) return false
        currentPath = parentPath
      }
    } catch {
      return false
    }
  }
  const defaultFolderTrust = {
    isTrusted: (dir: string) => isPathTrusted(dir) || isSharedCliPathTrusted(dir),
    save: savePathTrusted,
  }
  const resolvedFolderTrust = () => config.folderTrust ?? defaultFolderTrust

  function projectCwdForSession(id: string): string | undefined {
    const coordProject = db()
      .query('SELECT cwd, archived_at FROM projects WHERE coordinator_session_id = ?')
      .get(id) as { cwd: string; archived_at: number | null } | null
    const metaProject = db()
      .query(
        'SELECT p.cwd, p.archived_at FROM session_meta m JOIN projects p ON p.id = m.project_id WHERE m.session_id = ? AND m.archived_at IS NULL',
      )
      .get(id) as { cwd: string; archived_at: number | null } | null
    const raw =
      coordProject && coordProject.archived_at === null
        ? coordProject.cwd
        : metaProject && metaProject.archived_at === null
          ? metaProject.cwd
          : undefined
    return raw && isDirectory(raw) && treeRootTrusted(realOr(raw)) ? realOr(raw) : undefined
  }

  const sshSessionTokens = new Map<string, string>()
  const sshSeenUserUuids = new Map<string, Set<string>>()
  type SSHReadyWaiter = {
    promise: Promise<boolean>
    resolve: (ready: boolean) => void
  }
  const sshReadyWaiters = new Map<string, SSHReadyWaiter>()
  type PendingSSHControl = {
    sessionId: string
    resolve: (response: Record<string, unknown>) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  }
  const sshControlRequests = new Map<string, PendingSSHControl>()
  let sshControlReqSeq = 0

  function ensureSSHReadyWaiter(sessionId: string): SSHReadyWaiter {
    let waiter = sshReadyWaiters.get(sessionId)
    if (!waiter) {
      let resolveFn!: (ready: boolean) => void
      const promise = new Promise<boolean>(resolve => {
        resolveFn = resolve
      })
      waiter = { promise, resolve: resolveFn }
      sshReadyWaiters.set(sessionId, waiter)
    }
    return waiter
  }

  function settleSSHReadyWaiter(sessionId: string, ready: boolean): void {
    const waiter = sshReadyWaiters.get(sessionId)
    if (!waiter) return
    sshReadyWaiters.delete(sessionId)
    waiter.resolve(ready)
  }

  function rejectPendingSSHControlRequests(sessionId: string, reason: string): void {
    for (const [reqId, pending] of [...sshControlRequests.entries()]) {
      if (pending.sessionId !== sessionId) continue
      sshControlRequests.delete(reqId)
      pending.reject(new Error(reason))
    }
  }

  function sessionSSH(id: string): { sshHost: string; remoteCwd: string | null } | undefined {
    const running = sessionManager.get(id)
    if (running?.sshHost) {
      return { sshHost: running.sshHost, remoteCwd: running.workDir || null }
    }
    const stored = readSessionSSH(db(), id)
    return stored ? { sshHost: stored.sshHost, remoteCwd: stored.remoteCwd } : undefined
  }

  function hasLiveSSHControl(sessionId: string): boolean {
    const active = sessionManager.get(sessionId)
    return Boolean(sshSessionTokens.get(sessionId) && active && active.status !== 'stopping')
  }

  async function waitForSSHReady(
    sessionId: string,
    signal?: AbortSignal,
    timeoutMs = 30_000,
  ): Promise<boolean> {
    if (hasLiveSSHControl(sessionId)) return true
    const active = sessionManager.get(sessionId)
    if (!active || active.status === 'stopping' || !active.sshHost) return false
    if (signal?.aborted) return false
    const waiter = ensureSSHReadyWaiter(sessionId)
    return new Promise<boolean>(resolve => {
      let settled = false
      const done = (ready: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve(ready && hasLiveSSHControl(sessionId))
      }
      const onAbort = () => done(false)
      const timer = setTimeout(() => done(false), timeoutMs)
      timer.unref?.()
      signal?.addEventListener('abort', onAbort, { once: true })
      void waiter.promise.then(ready => done(ready))
    })
  }

  function classifySSHFileError(err: unknown): Response {
    const msg = err instanceof Error ? err.message : String(err)
    if (/offline|restarting/i.test(msg)) return errorResponse(503, 'SSH session is offline')
    if (/timed out/i.test(msg)) return errorResponse(504, 'SSH file request timed out')
    if (/aborted/i.test(msg)) return errorResponse(499, 'Request aborted')
    if (
      /not found|enoent|no such file|outside|denied|not allowed|not a regular|invalid path|hidden|directory|symlink/i.test(
        msg,
      )
    ) {
      return errorResponse(404, 'File not found')
    }
    return errorResponse(502, msg || 'Remote SSH file request failed')
  }

  function sendSSHControlRequest<T extends Record<string, unknown>>(
    sessionId: string,
    prefix: string,
    payload: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<T> {
    const token = sshSessionTokens.get(sessionId)
    const active = sessionManager.get(sessionId)
    if (!token || !active || active.status === 'stopping') {
      return Promise.reject(new Error('SSH session is offline'))
    }
    if (signal?.aborted) {
      return Promise.reject(new Error('Request aborted'))
    }
    const reqId = `server-ssh-${prefix}-${++sshControlReqSeq}`
    return new Promise<T>((resolveReq, rejectReq) => {
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (!sshControlRequests.delete(reqId)) return
        cleanup()
        sessionManager.write(
          sessionId,
          JSON.stringify({ type: 'control_cancel_request', request_id: reqId }),
        )
        rejectReq(new Error('Request aborted'))
      }
      const timer = setTimeout(() => {
        if (!sshControlRequests.delete(reqId)) return
        cleanup()
        sessionManager.write(
          sessionId,
          JSON.stringify({ type: 'control_cancel_request', request_id: reqId }),
        )
        rejectReq(new Error('SSH control request timed out'))
      }, timeoutMs)
      timer.unref?.()
      signal?.addEventListener('abort', onAbort, { once: true })
      sshControlRequests.set(reqId, {
        sessionId,
        timer,
        resolve: response => {
          cleanup()
          resolveReq(response as T)
        },
        reject: err => {
          cleanup()
          rejectReq(err)
        },
      })
      sessionManager.write(
        sessionId,
        JSON.stringify({
          type: 'control_request',
          request_id: reqId,
          request: {
            ...payload,
            ssh_remote_token: token,
          },
        }),
      )
    })
  }

  async function queryRemoteSSHFiles(sessionId: string, query: string): Promise<string[]> {
    const trimmed = query.slice(0, 200)
    if (trimmed.includes('\0')) return []
    if (!hasLiveSSHControl(sessionId) && !(await waitForSSHReady(sessionId, undefined, 5_000))) {
      return []
    }
    try {
      const res = await sendSSHControlRequest<{ items?: { path?: unknown }[] }>(
        sessionId,
        'files',
        {
          subtype: 'ssh_file_suggestions',
          version: 1,
          query: trimmed,
          limit: 30,
          mode: trimmed.includes('/') ? 'path' : 'fuzzy',
          show_on_empty: true,
        },
        2_000,
      )
      return Array.isArray(res.items)
        ? res.items.flatMap(item => (typeof item?.path === 'string' ? [item.path] : []))
        : []
    } catch {
      return []
    }
  }

  async function queryRemoteSSHTree(
    sessionId: string,
    dir: string,
    signal?: AbortSignal,
  ): Promise<{ entries: { name: string; type: 'directory' | 'file' }[]; truncated: boolean } | undefined> {
    if (!hasLiveSSHControl(sessionId)) return undefined
    try {
      const res = await sendSSHControlRequest<{
        entries?: { name?: unknown; type?: unknown }[]
        truncated?: unknown
      }>(
        sessionId,
        'tree',
        { subtype: 'ssh_list_tree', version: 1, dir },
        10_000,
        signal,
      )
      if (!Array.isArray(res.entries)) return undefined
      const entries = res.entries.flatMap(e =>
        typeof e?.name === 'string' && (e.type === 'directory' || e.type === 'file')
          ? [{ name: e.name, type: e.type as 'directory' | 'file' }]
          : [],
      )
      return { entries, truncated: res.truncated === true }
    } catch {
      return undefined
    }
  }

  const REMOTE_SSH_READ_INITIAL_BYTES = 1024 * 1024
  const REMOTE_SSH_READ_STREAM_CHUNK = 512 * 1024
  const REMOTE_SSH_UPLOAD_CHUNK = 512 * 1024

  type RemoteFileSlice = {
    size: number
    offset: number
    data_base64: string
    eof: boolean
    resolved_path?: string
  }

  function readRemoteSSHFileSlice(
    sessionId: string,
    path: string,
    offset: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<RemoteFileSlice> {
    return sendSSHControlRequest<RemoteFileSlice>(
      sessionId,
      'read',
      { subtype: 'ssh_read_file', version: 1, path, offset, length },
      15_000,
      signal,
    )
  }

  async function remoteSSHFileResponse(
    req: Request,
    sessionId: string,
    rawPath: string,
    download: boolean,
  ): Promise<Response> {
    if (!hasLiveSSHControl(sessionId) && !(await waitForSSHReady(sessionId, req.signal, 15_000))) {
      return errorResponse(503, 'SSH session is offline')
    }
    const headOnly = req.method === 'HEAD'
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '')
    const hasRange = Boolean(range && (range[1] || range[2]))
    const isSuffixRange = Boolean(hasRange && !range![1] && range![2])

    let first: RemoteFileSlice
    let start: number
    let end: number
    try {
      if (headOnly || isSuffixRange) {
        first = await readRemoteSSHFileSlice(sessionId, rawPath, 0, 0, req.signal)
      } else {
        const reqStart = hasRange ? Number(range![1]) : 0
        const reqEnd = hasRange && range![2] ? Number(range![2]) : undefined
        const reqLen =
          reqEnd !== undefined
            ? Math.max(0, Math.min(reqEnd - reqStart + 1, REMOTE_SSH_READ_INITIAL_BYTES))
            : REMOTE_SSH_READ_INITIAL_BYTES
        first = await readRemoteSSHFileSlice(sessionId, rawPath, reqStart, reqLen, req.signal)
      }
    } catch (err) {
      return classifySSHFileError(err)
    }

    const size = first.size
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 0) {
      return errorResponse(404, 'File not found')
    }
    const displayPath = first.resolved_path || rawPath
    const headers: Record<string, string> = {
      'Content-Type': fileContentType(displayPath, Bun.file(displayPath).type),
      'Accept-Ranges': 'bytes',
      'Content-Disposition': fileDisposition(displayPath, download),
    }

    if (hasRange) {
      start = range![1] ? Number(range![1]) : Math.max(0, size - Number(range![2]))
      end = range![1] && range![2] ? Math.min(Number(range![2]), size - 1) : size - 1
      if (start > end || start >= size) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${size}` },
        })
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`
    } else {
      start = 0
      end = size - 1
    }

    const contentLength = Math.max(0, end - start + 1)
    headers['Content-Length'] = String(contentLength)
    const status = hasRange ? 206 : 200
    if (headOnly || contentLength === 0) {
      return new Response(null, { status, headers })
    }

    let initialBuf: Buffer
    if (isSuffixRange || first.offset !== start) {
      try {
        const slice = await readRemoteSSHFileSlice(
          sessionId,
          rawPath,
          start,
          Math.min(contentLength, REMOTE_SSH_READ_INITIAL_BYTES),
          req.signal,
        )
        initialBuf = slice.data_base64 ? Buffer.from(slice.data_base64, 'base64') : Buffer.alloc(0)
      } catch (err) {
        return classifySSHFileError(err)
      }
    } else {
      initialBuf = first.data_base64 ? Buffer.from(first.data_base64, 'base64') : Buffer.alloc(0)
    }

    if (initialBuf.byteLength >= contentLength) {
      return new Response(new Uint8Array(initialBuf.subarray(0, contentLength)), { status, headers })
    }

    let nextOffset = start + initialBuf.byteLength
    let sentInitial = false
    const streamAbort = new AbortController()
    const onReqAbort = () => streamAbort.abort()
    req.signal.addEventListener('abort', onReqAbort, { once: true })

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!sentInitial) {
          sentInitial = true
          if (initialBuf.byteLength > 0) {
            controller.enqueue(new Uint8Array(initialBuf))
            if (nextOffset > end) {
              req.signal.removeEventListener('abort', onReqAbort)
              controller.close()
            }
            return
          }
        }
        const remaining = end - nextOffset + 1
        if (remaining <= 0) {
          req.signal.removeEventListener('abort', onReqAbort)
          controller.close()
          return
        }
        try {
          const slice = await readRemoteSSHFileSlice(
            sessionId,
            rawPath,
            nextOffset,
            Math.min(REMOTE_SSH_READ_STREAM_CHUNK, remaining),
            streamAbort.signal,
          )
          const buf = slice.data_base64 ? Buffer.from(slice.data_base64, 'base64') : Buffer.alloc(0)
          if (buf.byteLength === 0) {
            req.signal.removeEventListener('abort', onReqAbort)
            controller.close()
            return
          }
          const emit = buf.byteLength > remaining ? buf.subarray(0, remaining) : buf
          nextOffset += emit.byteLength
          controller.enqueue(new Uint8Array(emit))
          if (nextOffset > end || slice.eof) {
            req.signal.removeEventListener('abort', onReqAbort)
            controller.close()
          }
        } catch (err) {
          req.signal.removeEventListener('abort', onReqAbort)
          controller.error(err)
        }
      },
      cancel() {
        req.signal.removeEventListener('abort', onReqAbort)
        streamAbort.abort()
      },
    })
    return new Response(stream, { status, headers })
  }

  async function uploadRemoteSSHFile(
    sessionId: string,
    name: string,
    body: ArrayBuffer,
    signal?: AbortSignal,
  ): Promise<{ path: string; name: string; size: number }> {
    const raw = Buffer.from(body)
    const totalSize = raw.byteLength
    if (totalSize > uploadLimits.fileBytes) {
      throw new UploadError(413, 'File is larger than the upload limit')
    }
    let uploadPath: string | undefined
    let savedName = name
    let offset = 0
    do {
      const slice = raw.subarray(offset, offset + REMOTE_SSH_UPLOAD_CHUNK)
      const res = await sendSSHControlRequest<{ path: string; name: string; size: number }>(
        sessionId,
        'upload',
        {
          subtype: 'ssh_upload_file',
          version: 1,
          name,
          chunk_base64: slice.toString('base64'),
          offset,
          total_size: totalSize,
          ...(uploadPath ? { upload_path: uploadPath } : {}),
        },
        15_000,
        signal,
      )
      uploadPath = res.path
      savedName = res.name
      offset += slice.byteLength
    } while (offset < totalSize)
    return { path: uploadPath!, name: savedName, size: totalSize }
  }

  async function sessionCwd(id: string): Promise<string | undefined> {
    if (sessionSSH(id)) return undefined
    const running = sessionManager.get(id)
    return (
      running?.workDir ??
      (await transcriptFileScope(id)).cwd ??
      (running ? sessionTreeRoots.get(running)?.root.path : (await confirmedTranscriptTreeRoot(id))?.path) ??
      projectCwdForSession(id)
    )
  }

  async function sessionFile(id: string, path: string): Promise<string | undefined> {
    if (!path) return undefined
    const configDir = config.configDir ?? getClaudeConfigHomeDir()
    if (sessionSSH(id)) {
      if (!isAbsolute(path)) return undefined
      return resolveAllowedFile(path, {
        roots: [join(config.uploadsDir, id)],
        files: [],
        configDir,
      })
    }
    const running = sessionManager.get(id)
    const liveTreeRoot = running ? sessionTreeRoots.get(running)?.root.path : undefined
    const projectCwd = projectCwdForSession(id)
    const fastCwd = running?.workDir ?? liveTreeRoot ?? projectCwd
    if (fastCwd) {
      const fastCandidate = isAbsolute(path) ? path : resolve(fastCwd, path)
      const fastAllowed = await resolveAllowedFile(fastCandidate, {
        roots: [
          join(config.uploadsDir, id),
          fastCwd,
          ...(liveTreeRoot ? [liveTreeRoot] : []),
          ...(projectCwd ? [projectCwd] : []),
        ],
        files: [],
        configDir,
      })
      if (fastAllowed) return fastAllowed
    }
    const transcript = await transcriptFileScope(id)
    const treeRoot = running
      ? liveTreeRoot
      : (await confirmedTranscriptTreeRoot(id))?.path
    const cwd = running?.workDir ?? transcript.cwd ?? treeRoot ?? projectCwd
    const candidate = isAbsolute(path) ? path : cwd ? resolve(cwd, path) : undefined
    if (!candidate) return undefined
    const extraCwds = (transcript.cwds ?? []).filter(d => isDirectory(d) && treeRootTrusted(realOr(d)))
    return resolveAllowedFile(candidate, {
      roots: [
        join(config.uploadsDir, id),
        ...(cwd ? [cwd] : []),
        ...(treeRoot ? [treeRoot] : []),
        ...(projectCwd ? [projectCwd] : []),
        ...extraCwds,
      ],
      files: transcript.files,
      configDir,
    })
  }

  async function readBoundedUploadBody(req: Request, maxBytes: number): Promise<ArrayBuffer> {
    const header = req.headers.get('content-length')
    if (header !== null && header.trim() !== '') {
      const trimmed = header.trim()
      if (!/^\d+$/.test(trimmed)) {
        throw new UploadError(400, 'Invalid Content-Length')
      }
      const declared = Number(trimmed)
      if (!Number.isSafeInteger(declared) || declared > maxBytes) {
        throw new UploadError(413, 'File is larger than the upload limit')
      }
    }
    if (!req.body) return new ArrayBuffer(0)
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new UploadError(413, 'File is larger than the upload limit')
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    if (chunks.length === 0) return new ArrayBuffer(0)
    if (chunks.length === 1) {
      const only = chunks[0]!
      if (
        only.buffer instanceof ArrayBuffer &&
        only.byteOffset === 0 &&
        only.byteLength === only.buffer.byteLength
      ) {
        return only.buffer
      }
      return only.slice().buffer
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return merged.buffer
  }

  async function handleFiles(
    req: Request,
    url: URL,
    id: string,
    kind: string | undefined,
  ): Promise<Response> {
    if (!SESSION_ID.test(id)) return errorResponse(400, 'Invalid session id')
    const pdf = kind === '/pdf'
    if (kind === '/list') {
      if (req.method !== 'GET') return errorResponse(405, 'Method not allowed')
      if (sessionSSH(id)) {
        const files = await queryRemoteSSHFiles(id, url.searchParams.get('q') ?? '')
        return Response.json({ files })
      }
      const cwd = await sessionCwd(id)
      const files = cwd
        ? await listWorkspaceFiles(cwd, (url.searchParams.get('q') ?? '').slice(0, 200), {
            configDir: config.configDir ?? getClaudeConfigHomeDir(),
          })
        : []
      return Response.json({ files })
    }
    if (req.method === 'POST' && !pdf) {
      try {
        const body = await readBoundedUploadBody(req, uploadLimits.fileBytes)
        const uploadName = url.searchParams.get('name')?.trim() || 'upload'
        if (sessionSSH(id)) {
          if (!hasLiveSSHControl(id) && !(await waitForSSHReady(id, req.signal, 30_000))) {
            return errorResponse(503, 'SSH session is offline')
          }
          const saved = await uploadRemoteSSHFile(id, uploadName, body, req.signal)
          return Response.json(saved)
        }
        const saved = await saveUpload(
          config.uploadsDir,
          id,
          uploadName,
          body,
          uploadLimits,
        )
        return Response.json(saved)
      } catch (err) {
        if (err instanceof UploadError) return errorResponse(err.status, err.message)
        if (sessionSSH(id)) {
          const msg = err instanceof Error ? err.message : String(err)
          if (/offline|restarting/i.test(msg)) return errorResponse(503, 'SSH session is offline')
          if (/timed out/i.test(msg)) return errorResponse(504, 'SSH upload timed out')
          if (/limit/i.test(msg)) return errorResponse(413, msg)
          return errorResponse(502, msg)
        }
        throw err
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return errorResponse(405, 'Method not allowed')
    }
    const rawPath = url.searchParams.get('path') ?? ''
    const download = url.searchParams.has('download')
    const file = await sessionFile(id, rawPath)
    if (!file) {
      if (rawPath && sessionSSH(id)) {
        if (pdf) return errorResponse(501, 'No converter available for this file')
        if (!hasLiveSSHControl(id) && !(await waitForSSHReady(id, req.signal, 15_000))) {
          return errorResponse(503, 'SSH session is offline')
        }
        if (config.stdio && url.searchParams.get('resolve_only') === '1') {
          return Response.json({ file: null, remote: true })
        }
        return remoteSSHFileResponse(req, id, rawPath, download)
      }
      return errorResponse(404, 'File not found')
    }
    const target = pdf ? await convertToPdf(file) : file
    if (!target) return errorResponse(501, 'No converter available for this file')
    if (config.stdio && url.searchParams.get('resolve_only') === '1') {
      const bunFile = Bun.file(target)
      return Response.json({
        file: target,
        contentType: fileContentType(target, bunFile.type),
        disposition: fileDisposition(target, !pdf && download),
        size: bunFile.size,
      })
    }
    return fileResponse(req, target, !pdf && download)
  }

  /** A 409 asking the page to confirm trust in `directory`, unless it is trusted (or now accepted). */
  function checkTrust(directory: string, accepted: boolean | undefined): Response | undefined {
    const folderTrust = resolvedFolderTrust()
    if (directory === realOr(config.workspace) || folderTrust.isTrusted(directory)) return undefined
    if (!accepted) return Response.json({ error: 'Folder not trusted', needs_trust: directory }, { status: 409 })
    folderTrust.save(directory)
    return undefined
  }

  let projectsDb: Database | undefined
  let taskStore: TaskStore | undefined
  const db = () => {
    if (projectsDb) return projectsDb
    projectsDb = openProjectsDb(
      config.projectsDb ?? join(config.configDir ?? getClaudeConfigHomeDir(), 'web', 'projects.sqlite'),
    )
    // Workers that were running died with the previous server.
    taskStore = new TaskStore(projectsDb)
    taskStore.stopLive('restart')
    return projectsDb
  }
  const tasks = () => (db(), taskStore!)
  let projectStore: ProjectStore | undefined
  const projects = () => (projectStore ??= new ProjectStore(db()))
  const projectJson = (p: Project, counts = tasks().counts()) => {
    const count = counts.get(p.id)
    return {
      ...p,
      running: !!p.coordinator_session_id && !!sessionManager.get(p.coordinator_session_id),
      task_count: count?.tasks ?? 0,
      running_tasks: count?.running ?? 0,
      needs_you: count?.needsYou ?? 0,
    }
  }

  /** The `--channels` and `--settings` a session starts with for its config (#796); `{}` changes nothing. */
  const spawnConfig = (sessionConfig: SessionConfig) =>
    sessionSpawnConfig(sessionConfig, {
      defaultChannels: ext.readDefaultChannels(config.configDir ?? getClaudeConfigHomeDir()),
      baseSettingsPath: getFlagSettingsPath(),
      warn: message => logger.warn(message),
    })
  /** A coordinator's: its project's coordinator profile. The tasks it runs share its process. */
  const coordinatorConfig = (project: Project) =>
    spawnConfig((project.coordinator_profile_id && getSessionProfile(db(), project.coordinator_profile_id)?.config) || {})
  const unknownProfile = (id: string | null | undefined) => !!id && !getSessionProfile(db(), id)

  // `/reload-plugins` in every running session after the Plugins dialog changed something.
  // The `web-ext-` id lets an attached page take the session's new commands from the answer.
  let reloadRequests = 0
  const reloadPluginsEverywhere = () => {
    for (const session of sessionManager.list()) {
      if (session.status === 'stopping') continue
      const request = { subtype: 'reload_plugins' }
      sessionManager.write(
        session.id,
        JSON.stringify({ type: 'control_request', request_id: `web-ext-reload-${++reloadRequests}`, request }),
      )
    }
  }

  const reloadSkillsEverywhere = () => {
    for (const session of sessionManager.list()) {
      if (session.status === 'stopping' || sessionSSH(session.id)) continue
      sessionManager.write(
        session.id,
        JSON.stringify({
          type: 'control_request',
          request_id: `web-ext-skills-${++reloadRequests}`,
          request: { subtype: 'reload_skills' },
        }),
      )
    }
  }

  const AUTH_SYNC_ENV_KEYS = [
    'CLAUDE_CODE_USE_OPENAI',
    'CLAUDE_CODE_USE_GEMINI',
    'ANTHROPIC_BASE_URL',
    'OPENAI_BASE_URL',
    'GEMINI_BASE_URL',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'OPENAI_API_KEY',
    'OPENAI_AUTH_TOKEN',
    'GEMINI_API_KEY',
  ] as const

  const hotReloadAuthEverywhere = () => {
    resetSettingsCache()
    resetGlobalConfigCache()
    const nextProvider = getAPIProvider()
    const envPatch: Record<string, string | null> = Object.fromEntries(
      AUTH_SYNC_ENV_KEYS.map(key => [key, process.env[key] ?? null]),
    )
    for (const session of sessionManager.list()) {
      if (session.status === 'stopping' || sessionSSH(session.id)) continue
      const prevProvider = sessionProviders.get(session.id)
      const crossProvider = prevProvider !== undefined && prevProvider !== nextProvider
      sessionProviders.set(session.id, nextProvider)
      if (crossProvider) {
        const row = readSessionSettings(db(), session.id)
        patchSessionSettings(db(), session.id, nextProvider, {
          ...(row?.permission_mode && { permission_mode: row.permission_mode }),
        })
        const projectId = coordinators.get(session.id)
        if (projectId) {
          projects().update(projectId, {
            coordinator_model: null,
            coordinator_effort: null,
            coordinator_context_window: null,
          })
        }
      }
      sessionManager.write(
        session.id,
        JSON.stringify({
          type: 'control_request',
          request_id: `web-ext-auth-${++reloadRequests}`,
          request: {
            subtype: 'reload_auth',
            env: envPatch,
            reset_model: crossProvider,
          },
        }),
      )
    }
    sessionManager.broadcast({ type: 'system', subtype: 'config_changed' })
    if (discoverModels) {
      void fetchBootstrapData().then(
        () => sessionManager.broadcast({ type: 'system', subtype: 'config_changed' }),
        () => {},
      )
    }
  }

  const hotReloadSessionConfig = (
    sessionId: string,
    cfg?: { channels: string[]; settings?: string },
    coordinator?: {
      append_system_prompt: string | null
      subagent_model: string | null
      subagent_effort: string | null
    },
  ) => {
    if (cfg) sessionManager.setChannelHolds(sessionId, cfg.channels)
    sessionManager.write(
      sessionId,
      JSON.stringify({
        type: 'control_request',
        request_id: `web-ext-session-cfg-${++reloadRequests}`,
        request: {
          subtype: 'apply_session_config',
          ...(cfg && {
            settings_json: cfg.settings ?? null,
            base_settings_path: getFlagSettingsPath() ?? null,
            channels: cfg.channels,
          }),
          ...(coordinator && { coordinator }),
        },
      }),
    )
    sessionManager.broadcast({ type: 'system', subtype: 'config_changed' }, sid => sid === sessionId)
  }

  let configSyncSeq = 0
  const syncConfigEverywhere = (exceptSessionId?: string, notifyExceptSocket = true) => {
    resetSettingsCache()
    resetGlobalConfigCache()
    for (const session of sessionManager.list()) {
      if (session.status === 'stopping' || sessionSSH(session.id) || session.id === exceptSessionId) continue
      sessionManager.write(
        session.id,
        JSON.stringify({
          type: 'control_request',
          request_id: `ws-config-sync-${++configSyncSeq}`,
          request: { subtype: 'sync_config' },
        }),
      )
    }
    sessionManager.broadcast(
      { type: 'system', subtype: 'config_changed' },
      !notifyExceptSocket && exceptSessionId ? id => id !== exceptSessionId : undefined,
    )
  }

  // Coordinator session id → its project, for the lines the session manager relays.
  const coordinators = new Map<string, string>()
  // The coordinator's own set_model / effort requests in flight, kept once it accepts them.
  // Keyed by `<session id>:<request id>`: each page numbers its requests from 1.
  const settingRequests = new Map<string, { projectId: string; patch: Partial<Pick<Project, 'coordinator_model' | 'coordinator_effort' | 'coordinator_context_window'>> }>()
  // Messages the page sent a session's agent or teammate (queued, resuming it, or
  // injected for a teammate's next turn), shown in
  // the agent's conversation from the moment they are sent until its transcript
  // has them (`withQueued`). A resumed agent writes its prompt up to 100 ms later,
  // so without it a message queued right after would show above that prompt.
  const agentSends = new Map<string, { taskId: string; text: string; ts: number }>()
  const agentQueued = new Map<string, { id: number; ts: number; text: string }[]>()
  let agentQueuedId = 0
  const watchAgentSend = (sessionId: string, line: string, from: 'child' | 'client') => {
    if (from === 'client') {
      if (!line.includes('"send_task_message"')) return
      const msg = parseLine(line)
      const request = (msg?.request ?? {}) as Record<string, unknown>
      if (
        msg?.type === 'control_request' &&
        request.subtype === 'send_task_message' &&
        typeof msg.request_id === 'string' &&
        typeof request.task_id === 'string' &&
        typeof request.text === 'string'
      ) {
        agentSends.set(`${sessionId}:${msg.request_id}`, { taskId: request.task_id, text: request.text, ts: Date.now() })
      }
      return
    }
    if (!agentSends.size || !line.includes('"control_response"')) return
    const response = parseLine(line)?.response as { request_id?: unknown; subtype?: unknown; response?: { delivery?: unknown; agent_id?: unknown } } | undefined
    const key = `${sessionId}:${String(response?.request_id)}`
    const sent = agentSends.get(key)
    if (!sent) return
    agentSends.delete(key)
    const delivery = response!.response?.delivery
    if (response!.subtype !== 'success' || (delivery !== 'queued' && delivery !== 'resumed' && delivery !== 'injected')) return
    // A teammate answers with the agent id its transcript is read by.
    const agentId = typeof response!.response?.agent_id === 'string' ? response!.response.agent_id : sent.taskId
    const queued = agentQueued.get(`${sessionId}:${agentId}`) ?? []
    agentQueued.set(`${sessionId}:${agentId}`, [...queued, { id: ++agentQueuedId, ts: sent.ts, text: sent.text }])
  }
  // Each session's model, effort, context window and permission mode, kept once the session accepts them,
  // for a page that opens it again after its process is gone. Keyed by `<session id>:<request id>`.
  const sessionSettingRequests = new Map<string, Partial<Omit<SessionSettings, 'provider'>>>()
  // Sessions that just ran `/effort ...`, `/model ...`, `/autocompact ...`, or `/context-window ...` so the next `get_settings` syncs applied values to SQLite.
  const pendingCommandSync = new Map<string, { effort: boolean; model: boolean; contextWindow: boolean }>()
  const getSettingsSyncRequests = new Map<string, { effort: boolean; model: boolean; contextWindow: boolean }>()
  const pendingSetConfigRequests = new Set<string>()
  const pendingConfigCommandSessions = new Set<string>()
  // The provider each session's process started under (an account switch since does not change it).
  const sessionProviders = new Map<string, string>()
  const saveSessionSettings = (sessionId: string, patch: Partial<Omit<SessionSettings, 'provider'>>) =>
    patchSessionSettings(db(), sessionId, sessionProviders.get(sessionId) ?? getAPIProvider(), patch)
  const extractUserText = (msg: Record<string, unknown> | undefined): string => {
    const content = (msg?.message as { content?: unknown } | undefined)?.content
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return ''
    return (content as { type?: unknown; text?: unknown }[])
      .flatMap(block => (block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
      .join('\n')
  }
  const watchSessionSettings = (sessionId: string, line: string, from: 'child' | 'client') => {
    if (
      from === 'client' &&
      line.includes('"type":"user"') &&
      (line.includes('/effort') || line.includes('/model') || line.includes('/autocompact') || line.includes('/context-window') || line.includes('/config'))
    ) {
      const text = extractUserText(parseLine(line)).trim()
      const cur = pendingCommandSync.get(sessionId)
      if (/^\/effort(?:\s+\S|$)/.test(text)) {
        pendingCommandSync.set(sessionId, { effort: true, model: cur?.model ?? false, contextWindow: cur?.contextWindow ?? false })
      } else if (/^\/model\s+\S/.test(text)) {
        pendingCommandSync.set(sessionId, { effort: true, model: true, contextWindow: true })
      } else if (/^\/(?:autocompact|context-window)(?:\s+\S|$)/.test(text)) {
        pendingCommandSync.set(sessionId, { effort: cur?.effort ?? false, model: cur?.model ?? false, contextWindow: true })
      } else if (!sessionSSH(sessionId) && /^\/config\s+\S*=/.test(text)) {
        pendingConfigCommandSessions.add(sessionId)
      }
      return
    }
    if (from === 'child' && pendingConfigCommandSessions.has(sessionId) && line.includes('"type":"result"')) {
      pendingConfigCommandSessions.delete(sessionId)
      syncConfigEverywhere(sessionId)
      return
    }
    if (from === 'child' && line.includes('"subtype":"status"') && line.includes('"permissionMode"')) {
      const msg = parseLine(line)
      if (
        msg?.type === 'system' &&
        msg.subtype === 'status' &&
        (PERMISSION_MODES as readonly unknown[]).includes(msg.permissionMode)
      ) {
        const mode = msg.permissionMode as string
        saveSessionSettings(sessionId, { permission_mode: mode })
        const projectId = coordinators.get(sessionId)
        if (projectId) {
          projects().update(projectId, { permission_mode: mode as Project['permission_mode'] })
        }
      }
      return
    }
    if (!line.includes('"control_')) return
    if (from === 'child') {
      if (
        (!sessionSettingRequests.size &&
          !getSettingsSyncRequests.size &&
          !pendingSetConfigRequests.size) ||
        !line.includes('"type":"control_response"')
      ) return
      const response = parseLine(line)?.response as {
        request_id?: unknown
        subtype?: unknown
        response?: { applied?: { model?: unknown; effort?: unknown; autoCompactWindow?: unknown } }
      } | undefined
      const key = `${sessionId}:${String(response?.request_id)}`
      if (pendingSetConfigRequests.delete(key)) {
        if (response?.subtype === 'success') syncConfigEverywhere(sessionId, false)
        return
      }
      const patch = sessionSettingRequests.get(key)
      if (patch) {
        sessionSettingRequests.delete(key)
        if (response!.subtype === 'success') saveSessionSettings(sessionId, patch)
        return
      }
      const sync = getSettingsSyncRequests.get(key)
      if (sync) {
        getSettingsSyncRequests.delete(key)
        if (response?.subtype !== 'success') return
        const applied = response.response?.applied
        if (!applied) return
        const effortPatch =
          sync.effort && applied.effort === null
            ? { effort: null }
            : sync.effort && typeof applied.effort === 'string' && EFFORT.test(applied.effort)
              ? { effort: applied.effort }
              : {}
        const modelPatch =
          sync.model && typeof applied.model === 'string' && MODEL.test(applied.model)
            ? { model: applied.model }
            : {}
        const contextPatch =
          sync.contextWindow && applied.autoCompactWindow === null
            ? { context_window: null }
            : sync.contextWindow && typeof applied.autoCompactWindow === 'number' && Number.isFinite(applied.autoCompactWindow)
              ? { context_window: applied.autoCompactWindow }
              : {}
        const combined = { ...modelPatch, ...effortPatch, ...contextPatch }
        if (Object.keys(combined).length) {
          saveSessionSettings(sessionId, combined)
          const projectId = coordinators.get(sessionId)
          if (projectId) {
            projects().update(projectId, {
              ...('model' in modelPatch && { coordinator_model: modelPatch.model }),
              ...('effort' in effortPatch && { coordinator_effort: effortPatch.effort }),
              ...('context_window' in contextPatch && { coordinator_context_window: contextPatch.context_window }),
            })
          }
        }
      }
      return
    }
    if (!line.includes('"type":"control_request"')) return
    const msg = parseLine(line)
    const request = (msg?.request ?? {}) as Record<string, unknown>
    if (typeof msg?.request_id !== 'string') return
    if (request.subtype === 'set_config' && !sessionSSH(sessionId)) {
      pendingSetConfigRequests.add(`${sessionId}:${msg.request_id}`)
      return
    }
    if (request.subtype === 'get_settings') {
      const sync = pendingCommandSync.get(sessionId)
      if (sync) {
        pendingCommandSync.delete(sessionId)
        getSettingsSyncRequests.set(`${sessionId}:${msg.request_id}`, sync)
      }
      return
    }
    let patch: Partial<Omit<SessionSettings, 'provider'>> | undefined
    if (request.subtype === 'set_model' && typeof request.model === 'string') {
      // A model switch also resets the effort to the new model's own.
      patch = { model: request.model === 'default' || !MODEL.test(request.model) ? null : request.model, effort: null }
    } else if (request.subtype === 'set_permission_mode' && (PERMISSION_MODES as readonly unknown[]).includes(request.mode)) {
      patch = { permission_mode: request.mode as string }
    } else if (request.subtype === 'apply_flag_settings') {
      const settings = (request.settings ?? {}) as { effortLevel?: unknown; autoCompactWindow?: unknown }
      patch = {
        ...(typeof settings.effortLevel === 'string' && EFFORT.test(settings.effortLevel) && { effort: settings.effortLevel }),
        ...(settings.effortLevel === null && { effort: null }),
        ...(typeof settings.autoCompactWindow === 'number' && { context_window: settings.autoCompactWindow }),
        ...(settings.autoCompactWindow === 'auto' && { context_window: null }),
      }
    }
    if (patch && Object.keys(patch).length) sessionSettingRequests.set(`${sessionId}:${msg.request_id}`, patch)
  }
  sessionManager.observe({
    line(sessionId, line, from) {
      if (from === 'child' && line.includes('"request_id":"ws-config-sync-')) {
        return true
      }
      if (sessionManager.get(sessionId) && sessionSSH(sessionId)) {
        let seen = sshSeenUserUuids.get(sessionId)
        if (!seen) {
          seen = new Set()
          sshSeenUserUuids.set(sessionId, seen)
        }
        recordSSHMirrorLine(configDir, sessionId, line, from, seen)
        if (from === 'child' && line.includes('"subtype":"init"')) {
          const msg = parseLine(line)
          if (msg?.type === 'system' && msg.subtype === 'init' && typeof msg.cwd === 'string' && msg.cwd) {
            const ssh = sessionSSH(sessionId)
            if (ssh) writeSessionSSH(db(), sessionId, ssh.sshHost, msg.cwd)
          }
        }
        if (from === 'child' && line.includes('"rewound":true')) {
          const resp = parseLine(line)?.response as {
            subtype?: unknown
            response?: { rewound?: unknown; targetMessageUuid?: unknown }
          } | undefined
          const targetUuid =
            resp?.subtype === 'success' &&
            resp.response?.rewound === true &&
            typeof resp.response.targetMessageUuid === 'string'
              ? resp.response.targetMessageUuid
              : undefined
          if (targetUuid) {
            void truncateSSHMirrorFromMessage(configDir, sessionId, targetUuid)
          }
        }
      }
      if (from === 'child' && sshControlRequests.size && line.includes('"type":"control_response"')) {
        const response = parseLine(line)?.response as {
          request_id?: unknown
          subtype?: unknown
          response?: Record<string, unknown>
          error?: unknown
        } | undefined
        const reqId = typeof response?.request_id === 'string' ? response.request_id : undefined
        const pending = reqId ? sshControlRequests.get(reqId) : undefined
        if (reqId && pending) {
          sshControlRequests.delete(reqId)
          if (response?.subtype === 'success') {
            pending.resolve(response.response ?? {})
          } else {
            const detail = typeof response?.error === 'string' && response.error ? response.error : 'SSH control request failed'
            pending.reject(new Error(detail))
          }
          return true
        }
      }
      watchAgentSend(sessionId, line, from)
      watchSessionSettings(sessionId, line, from)
      if (from === 'child' && line.includes('"subtype":"scheduled_task_fire"')) {
        const live = sessionManager.list().find(s => s.id === sessionId)
        if (!live?.attached) patchSessionMeta(db(), sessionId, { unread: true })
      }
      const projectId = coordinators.get(sessionId)
      if (!projectId) return
      if (from === 'child') {
        tasks().fromChild(projectId, sessionId, line)
        if (settingRequests.size && line.includes('"type":"control_response"')) {
          const response = parseLine(line)?.response as { request_id?: unknown; subtype?: unknown } | undefined
          const key = `${sessionId}:${String(response?.request_id)}`
          const pending = settingRequests.get(key)
          if (pending) {
            settingRequests.delete(key)
            if (response!.subtype === 'success') projects().update(pending.projectId, pending.patch)
          }
        }
        return
      }
      tasks().fromClient(projectId, line)
      if (!line.includes('"type":"control_request"')) return
      const msg = parseLine(line)
      const request = (msg?.request ?? {}) as Record<string, unknown>
      const requestId = typeof msg?.request_id === 'string' ? msg.request_id : undefined
      if (!requestId) return
      const key = `${sessionId}:${requestId}`
      if (request.subtype === 'set_model' && typeof request.model === 'string') {
        // A model switch also resets the effort to the new model's own, as the session does.
        const model = request.model === 'default' || !MODEL.test(request.model) ? null : request.model
        settingRequests.set(key, { projectId, patch: { coordinator_model: model, coordinator_effort: null } })
      }
      if (request.subtype === 'apply_flag_settings') {
        const { effortLevel: effort, autoCompactWindow: window } = (request.settings ?? {}) as { effortLevel?: unknown; autoCompactWindow?: unknown }
        const patch = {
          ...(typeof effort === 'string' && EFFORT.test(effort) && { coordinator_effort: effort }),
          ...(effort === null && { coordinator_effort: null }),
          ...(typeof window === 'number' && { coordinator_context_window: window }),
          ...(window === 'auto' && { coordinator_context_window: null }),
        }
        if (Object.keys(patch).length) settingRequests.set(key, { projectId, patch })
      }
    },
    onRespawn(sessionId) {
      sshSessionTokens.delete(sessionId)
      rejectPendingSSHControlRequests(sessionId, 'SSH session is restarting')
      settleSSHReadyWaiter(sessionId, false)
      if (sessionManager.get(sessionId)?.sshHost) {
        ensureSSHReadyWaiter(sessionId)
      }
    },
    exit(sessionId) {
      pendingCommandSync.delete(sessionId)
      sessionProviders.delete(sessionId)
      sshSessionTokens.delete(sessionId)
      sshSeenUserUuids.delete(sessionId)
      settleSSHReadyWaiter(sessionId, false)
      rejectPendingSSHControlRequests(sessionId, 'SSH session is offline')
      for (const key of [...agentSends.keys(), ...agentQueued.keys(), ...sessionSettingRequests.keys(), ...settingRequests.keys()]) {
        if (!key.startsWith(`${sessionId}:`)) continue
        agentSends.delete(key)
        agentQueued.delete(key)
        sessionSettingRequests.delete(key)
        settingRequests.delete(key)
      }
      const projectId = coordinators.get(sessionId)
      if (!projectId) return
      coordinators.delete(sessionId)
      tasks().stopLive('exited', projectId)
    },
  })

  /**
   * The worker's transcript with the messages the user sent it while it ran,
   * each before the first message written after it was sent. They were sent
   * after the page had what came before, so the page's paging stays in step.
   */
  function withQueued(transcript: Record<string, unknown>[], queued: { id: number; ts: number; text: string }[]): Record<string, unknown>[] {
    if (!queued.length) return transcript
    // Once the worker reads one, its transcript has it too (a `queued_command`):
    // that copy goes, so the one shown since it was sent keeps its place.
    const copies = new Set<Record<string, unknown>>()
    for (const m of queued) {
      const copy = transcript.find(
        x =>
          !copies.has(x) &&
          x.type === 'user' &&
          (x.message as { content?: unknown } | undefined)?.content === m.text &&
          typeof x.timestamp === 'string' &&
          Date.parse(x.timestamp) >= m.ts,
      )
      if (copy) copies.add(copy)
    }
    const messages = copies.size ? transcript.filter(x => !copies.has(x)) : transcript
    const out: Record<string, unknown>[] = []
    let q = 0
    const user = (m: { id: number; ts: number; text: string }) => ({
      type: 'user',
      uuid: `queued-${m.id}`,
      timestamp: new Date(m.ts).toISOString(),
      parent_tool_use_id: null,
      isReplay: true,
      message: { role: 'user', content: m.text },
    })
    for (const message of messages) {
      const at = typeof message.timestamp === 'string' ? Date.parse(message.timestamp) : NaN
      while (q < queued.length && Number.isFinite(at) && queued[q]!.ts <= at) out.push(user(queued[q++]!))
      out.push(message)
    }
    while (q < queued.length) out.push(user(queued[q++]!))
    return out
  }

  /** A task with its tokens read from the worker's transcript while its progress has none yet. */
  async function taskJson(task: Task): Promise<Task> {
    if (task.tokens || (task.state !== 'running' && task.state !== 'blocked')) return task
    const page = await readAgentTranscript(task.session_id, task.agent_id).catch(() => undefined)
    return page ? { ...task, tokens: transcriptTokens(page.messages) } : task
  }

  let activeProjectTrees = 0
  function treeRootTrusted(path: string): boolean {
    return path === realOr(config.workspace) || resolvedFolderTrust().isTrusted(path)
  }

  async function confirmedTranscriptTreeRoot(
    sessionId: string,
    expectedCwd?: string,
  ): Promise<TreeRoot | undefined> {
    const scope = await transcriptFileScope(sessionId)
    const candidates = scope.cwds?.length ? scope.cwds : scope.cwd ? [scope.cwd] : []
    if (!candidates.length) return undefined
    const realCandidates = [...new Set(candidates.map(realOr))]
    const realTemp = realOr(tempRoot)
    const target = expectedCwd ? realOr(expectedCwd) : scope.cwd ? realOr(scope.cwd) : realCandidates.at(-1)!
    if (expectedCwd && !realCandidates.includes(target)) return undefined
    if (!isDirectory(target)) return undefined
    if (target === realTemp || target.startsWith(realTemp + sep)) return undefined
    if (!treeRootTrusted(target)) return undefined
    return identifyTreeRoot(target)
  }

  async function handleWorkspaceTree(req: Request, url: URL, id: string, local: boolean, scope: 'project' | 'session'): Promise<Response> {
    const uncached = (res: Response) => {
      res.headers.set('Cache-Control', 'no-store')
      return res
    }
    const unavailable = () => uncached(errorResponse(404, 'Workspace Files unavailable'))
    if (!treeAvailable(local)) return unavailable()
    if (req.method !== 'GET') return uncached(errorResponse(405, 'Method not allowed'))
    if (!SESSION_ID.test(id)) return uncached(errorResponse(400, 'Invalid scope id'))
    if (url.searchParams.getAll('dir').length > 1 || [...url.searchParams.keys()].some(key => key !== 'dir')) {
      return uncached(errorResponse(400, 'Invalid directory'))
    }
    const parts = projectTreePath(url.searchParams.get('dir') ?? '')
    if (!parts) return uncached(errorResponse(400, 'Invalid directory'))
    if (activeProjectTrees >= 4) return uncached(errorResponse(503, 'Workspace Files busy'))
    activeProjectTrees++
    try {
      if (scope === 'session' && sessionSSH(id)) {
        const mark = db().query('SELECT archived_at FROM session_meta WHERE session_id = ?').get(id) as {
          archived_at: number | null
        } | null
        if (mark && mark.archived_at !== null) return unavailable()
        if (!hasLiveSSHControl(id) && !(await waitForSSHReady(id, req.signal, 15_000))) {
          return uncached(errorResponse(503, 'SSH session is offline'))
        }
        const tree = await queryRemoteSSHTree(id, parts.join('/'), req.signal)
        if (tree && !req.signal.aborted && hasLiveSSHControl(id)) {
          return uncached(Response.json(tree))
        }
        if (!hasLiveSSHControl(id)) return uncached(errorResponse(503, 'SSH session is offline'))
        return uncached(errorResponse(502, 'Failed to load remote workspace files'))
      }
      const session = scope === 'session' ? sessionManager.get(id) : undefined
      const binding = session && sessionTreeRoots.get(session)
      const coldRoot = scope === 'session' && !session ? await confirmedTranscriptTreeRoot(id) : undefined
      const sessionRoot = binding?.root ?? coldRoot
      const path = scope === 'project' ? projects().get(id)?.cwd : sessionRoot?.path
      const authorized = () => {
        if (scope === 'project') return projects().get(id)?.archived_at === null
        const mark = db().query('SELECT archived_at, project_id FROM session_meta WHERE session_id = ?').get(id) as {
          archived_at: number | null
          project_id: string | null
        } | null
        if (mark && mark.archived_at !== null) return false
        const projectId = binding?.projectId ?? mark?.project_id ?? undefined
        if (projectId && projects().get(projectId)?.archived_at !== null) return false
        const coordProject = db().query('SELECT archived_at FROM projects WHERE coordinator_session_id = ?').get(id) as {
          archived_at: number | null
        } | null
        if (coordProject && coordProject.archived_at !== null) return false
        if (session) {
          return Boolean(
            binding &&
              sessionManager.get(id) === session &&
              session.status !== 'stopping' &&
              session.process &&
              (!session.process.killed || Array.isArray((session as { queued?: unknown }).queued)) &&
              (session.status === 'running' || session.status === 'detached'),
          )
        }
        return Boolean(coldRoot && !sessionManager.get(id))
      }
      if (!path || !authorized() || !treeRootTrusted(path)) return unavailable()
      const tree = await listProjectTree(path, parts, { configDir, uploadsDir: config.uploadsDir, defaultWorkspace: getDefaultWorkspace(), sessionRoot }, req.signal)
      if (tree && !req.signal.aborted && authorized() && treeRootTrusted(path)) {
        return uncached(Response.json(tree))
      }
      return unavailable()
    } catch (err) {
      if (req.signal.aborted) return unavailable()
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') return unavailable()
      return uncached(errorResponse(500, 'Could not list directory'))
    } finally {
      activeProjectTrees--
    }
  }

  function scheduleTargets(): ScheduleTarget[] {
    const out: ScheduleTarget[] = []
    const seen = new Set<string>()
    const push = (t: ScheduleTarget) => {
      if (!t.cwd || seen.has(t.cwd) || !isDirectory(t.cwd)) return
      seen.add(t.cwd)
      out.push(t)
    }
    for (const p of projects().list(false)) {
      const cwd = realOr(p.cwd)
      if (!treeRootTrusted(cwd)) continue
      push({ cwd, label: p.name, projectId: p.id, projectName: p.name })
    }
    const ws = realOr(config.workspace)
    push({ cwd: ws, label: ws.split(/[\\/]/).filter(Boolean).at(-1) ?? ws })
    for (const s of sessionManager.list()) {
      if (s.sshHost || !s.workDir) continue
      const cwd = realOr(s.workDir)
      if (!treeRootTrusted(cwd)) continue
      push({ cwd, label: cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd })
    }
    for (const rawCwd of readFolders(db()).keys()) {
      const cwd = realOr(rawCwd)
      if (!treeRootTrusted(cwd)) continue
      push({ cwd, label: cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd })
    }
    return out
  }

  function scheduleTargetForCwd(cwd: string): ScheduleTarget {
    const match = scheduleTargets().find(t => t.cwd === cwd)
    return match ?? { cwd, label: cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd }
  }

  const serverCronId = randomUUID()
  const cronSchedulers = new Map<string, CronScheduler>()
  let serverStopped = false

  async function deliverScheduledTask(cwd: string, prompt: string): Promise<void> {
    if (serverStopped || !isDirectory(cwd) || !treeRootTrusted(cwd)) return
    const userLine = JSON.stringify({
      type: 'user',
      session_id: '',
      parent_tool_use_id: null,
      uuid: randomUUID(),
      message: { role: 'user', content: [{ type: 'text', text: prompt }] },
    })
    try {
      const project = projects().list(false).find(p => realOr(p.cwd) === cwd)
      if (project) {
        const { session } = await ensureCoordinatorSession(project)
        sessionManager.write(session.id, userLine)
        if (!sessionManager.list().find(s => s.id === session.id)?.attached) {
          patchSessionMeta(db(), session.id, { unread: true })
        }
        return
      }
      const existing = sessionManager
        .list()
        .find(
          s =>
            !s.sshHost &&
            !coordinators.has(s.id) &&
            s.status !== 'stopping' &&
            s.workDir &&
            realOr(s.workDir) === cwd,
        )
      const session =
        existing ??
        sessionManager.create({
          cwd,
          ...spawnConfig({}),
          onCreated: created => {
            const root = treeRootTrusted(cwd) ? identifyTreeRoot(cwd) : undefined
            if (root) sessionTreeRoots.set(created, { root })
          },
        })
      if (!existing) sessionProviders.set(session.id, getAPIProvider())
      touchFolders(db(), new Map([[cwd, Date.now()]]))
      sessionManager.write(session.id, userLine)
      if (!sessionManager.list().find(s => s.id === session.id)?.attached) {
        patchSessionMeta(db(), session.id, { unread: true })
      }
    } catch (err) {
      logger.warn(`scheduled task delivery failed in ${cwd}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  function syncWebCronSchedulers(): void {
    if (serverStopped) return
    const activeTargets = new Set<string>()
    for (const target of scheduleTargets()) {
      if (!treeRootTrusted(target.cwd) || !hasCronTasksSync(target.cwd)) continue
      activeTargets.add(target.cwd)
      if (cronSchedulers.has(target.cwd)) continue
      const scheduler = createCronScheduler({
        dir: target.cwd,
        lockIdentity: `${serverCronId}:${target.cwd}`,
        isLoading: () => false,
        onFire: () => {},
        onFireTask: task => {
          void deliverScheduledTask(target.cwd, task.prompt)
        },
        onMissed: () => {},
      })
      cronSchedulers.set(target.cwd, scheduler)
      scheduler.start()
    }
    for (const [cwd, scheduler] of cronSchedulers) {
      if (!activeTargets.has(cwd)) {
        scheduler.stop()
        cronSchedulers.delete(cwd)
      }
    }
  }

  const stopWebCronSchedulers = (): void => {
    serverStopped = true
    clearTimeout(cronInitTimer)
    clearInterval(cronSyncTimer)
    for (const scheduler of cronSchedulers.values()) scheduler.stop()
    cronSchedulers.clear()
  }

  const cronInitTimer = setTimeout(syncWebCronSchedulers, 50)
  cronInitTimer.unref?.()
  const cronSyncTimer = setInterval(syncWebCronSchedulers, 15_000)
  cronSyncTimer.unref?.()

  /**
   *   GET    /api/schedules           → { schedules, targets } aggregated across workspace & projects
   *   POST   /api/schedules           → create a scheduled task in cwd (409 needs_trust if untrusted)
   *   PATCH  /api/schedules/:id       → update cron/prompt/recurring on a task in cwd
   *   DELETE /api/schedules/:id?cwd=  → delete a task in cwd
   */
  async function handleSchedules(req: Request, url: URL): Promise<Response> {
    const { pathname } = url
    try {
      if (pathname === '/api/schedules') {
        if (req.method === 'GET') {
          const targets = scheduleTargets()
          const schedules = await listSchedules(targets)
          return Response.json({ schedules, targets }, { headers: { 'cache-control': 'no-store' } })
        }
        if (req.method !== 'POST') return errorResponse(405, 'Method not allowed')
        const parsed = createScheduleBodySchema().safeParse(await readJson(req))
        if (!parsed.success) return errorResponse(400, 'Invalid schedule request')
        const body = parsed.data
        const cwd = normalizeProjectDir(body.cwd ?? config.workspace)
        if (!cwd) return errorResponse(400, 'Not a directory')
        const refused = checkTrust(cwd, body.trust)
        if (refused) return refused
        touchFolders(db(), new Map([[cwd, Date.now()]]))
        const created = await createSchedule(scheduleTargetForCwd(cwd), {
          cron: body.cron,
          prompt: body.prompt,
          recurring: body.recurring,
        })
        syncWebCronSchedulers()
        return Response.json(created, { status: 201 })
      }
      const idMatch = /^\/api\/schedules\/([^/]+)$/.exec(pathname)
      if (!idMatch) return errorResponse(404, 'Not found')
      const id = decodeURIComponent(idMatch[1]!)
      if (!SCHEDULE_ID.test(id)) return errorResponse(400, 'Invalid schedule id')
      if (req.method === 'PATCH') {
        const parsed = patchScheduleBodySchema().safeParse(await readJson(req))
        if (!parsed.success) return errorResponse(400, 'Invalid schedule update')
        const body = parsed.data
        const cwd = normalizeProjectDir(body.cwd)
        if (!cwd) return errorResponse(400, 'Not a directory')
        const refused = checkTrust(cwd, body.trust)
        if (refused) return refused
        touchFolders(db(), new Map([[cwd, Date.now()]]))
        const updated = await updateSchedule(scheduleTargetForCwd(cwd), id, {
          cron: body.cron,
          prompt: body.prompt,
          recurring: body.recurring,
        })
        syncWebCronSchedulers()
        return Response.json(updated)
      }
      if (req.method === 'DELETE') {
        const rawCwd = url.searchParams.get('cwd') ?? config.workspace
        const cwd = normalizeProjectDir(rawCwd)
        if (!cwd) return errorResponse(400, 'Not a directory')
        const refused = checkTrust(cwd, false)
        if (refused) return refused
        await deleteSchedule(cwd, id)
        syncWebCronSchedulers()
        return new Response(null, { status: 204 })
      }
      return errorResponse(405, 'Method not allowed')
    } catch (err) {
      if (err instanceof ScheduleError) return errorResponse(err.status, err.message)
      throw err
    }
  }

  /**
   *   GET    /api/projects                  → projects, newest change first; ?archived=1 adds the archived ones
   *   POST   /api/projects                  → create; 409 { needs_trust } for an untrusted folder
   *   PATCH  /api/projects/:id              → name, instructions, worker_model, worker_effort, permission_mode,
   *                                           coordinator_profile_id
   *   DELETE /api/projects/:id              → archive and stop its coordinator
   *   DELETE /api/projects/:id?purge=1      → also delete it; its sessions go back to their folders
   *   POST   /api/projects/:id/coordinator  → { session_id, work_dir }: start or resume the coordinator
   *   GET    /api/projects/:id/tree?dir=    → bounded names/types of one directory (local only)
   *   POST   /api/projects/:id/unarchive    → the archived project, listed again
   */
  async function handleProjects(req: Request, url: URL, local: boolean): Promise<Response> {
    const { pathname } = url
    const tree = /^\/api\/projects\/([^/]+)\/tree$/.exec(pathname)
    if (tree) return handleWorkspaceTree(req, url, decodeURIComponent(tree[1]!), local, 'project')
    if (pathname === '/api/projects') {
      if (req.method === 'GET') {
        const counts = tasks().counts()
        const archived = new URL(req.url).searchParams.get('archived') === '1'
        return Response.json(projects().list(archived).map(p => projectJson(p, counts)))
      }
      if (req.method !== 'POST') return errorResponse(405, 'Method not allowed')
      const parsed = createProjectBodySchema().safeParse(await readJson(req))
      if (!parsed.success) return errorResponse(400, 'Invalid request')
      const body = parsed.data
      const cwd = normalizeProjectDir(body.cwd)
      if (!cwd) return errorResponse(400, 'Not a directory')
      if (unknownProfile(body.coordinator_profile_id)) return errorResponse(400, 'Unknown profile')
      const refused = checkTrust(cwd, body.trust)
      if (refused) return refused
      const created = projects().create({
        name: body.name,
        cwd,
        instructions: body.instructions ?? '',
        worker_model: body.worker_model ?? null,
        worker_effort: body.worker_effort ?? null,
        permission_mode: body.permission_mode ?? 'default',
      })
      const project = body.coordinator_profile_id
        ? projects().update(created.id, { coordinator_profile_id: body.coordinator_profile_id })!
        : created
      return Response.json(projectJson(project), { status: 201 })
    }
    const match = PROJECT_PATH.exec(pathname)
    const id = match && decodeURIComponent(match[1]!)
    if (!id || !SESSION_ID.test(id)) return errorResponse(400, 'Invalid project id')
    if (match![2] === 'unarchive') {
      if (req.method !== 'POST') return errorResponse(405, 'Method not allowed')
      const restored = projects().unarchive(id)
      return restored ? Response.json(projectJson(restored)) : errorResponse(404, 'Project not found')
    }
    const project = projects().get(id)
    if (!project || project.archived_at !== null) return errorResponse(404, 'Project not found')
    if (match![2] === 'coordinator') {
      if (req.method !== 'POST') return errorResponse(405, 'Method not allowed')
      return openCoordinator(project)
    }
    if (match![2] === 'tasks') return handleTasks(req, project, match![3], match![4])
    if (req.method === 'PATCH') {
      const parsed = patchProjectBodySchema().safeParse(await readJson(req))
      if (!parsed.success) return errorResponse(400, 'Invalid request')
      if (unknownProfile(parsed.data.coordinator_profile_id)) return errorResponse(400, 'Unknown profile')
      const updated = projects().update(id, parsed.data)!
      const coordPromptChanged =
        updated.instructions !== project.instructions ||
        updated.worker_model !== project.worker_model ||
        updated.worker_effort !== project.worker_effort
      const profileChanged = updated.coordinator_profile_id !== project.coordinator_profile_id
      if ((coordPromptChanged || profileChanged) && updated.coordinator_session_id && sessionManager.get(updated.coordinator_session_id)) {
        hotReloadSessionConfig(
          updated.coordinator_session_id,
          profileChanged ? coordinatorConfig(updated) : undefined,
          coordPromptChanged
            ? {
                append_system_prompt: updated.instructions.trim() || null,
                subagent_model: updated.worker_model ?? null,
                subagent_effort: updated.worker_effort ?? null,
              }
            : undefined,
        )
      }
      return Response.json(projectJson(updated))
    }
    if (req.method === 'DELETE') {
      if (new URL(req.url).searchParams.get('purge') === '1') projects().remove(id)
      else projects().archive(id)
      if (project.coordinator_session_id) await sessionManager.destroy(project.coordinator_session_id)
      return new Response(null, { status: 204 })
    }
    return errorResponse(405, 'Method not allowed')
  }

  /**
   *   GET  /api/projects/:id/tasks                       → the project's tasks, oldest first
   *   GET  /api/projects/:id/tasks/:task/transcript?after= → { messages, next }: the worker's
   *                                                          conversation from message `after` on
   *   POST /api/projects/:id/tasks/:task/review          → mark a finished task done
   */
  async function handleTasks(
    req: Request,
    project: Project,
    rawTaskId: string | undefined,
    action: string | undefined,
  ): Promise<Response> {
    if (rawTaskId === undefined) {
      if (req.method !== 'GET') return errorResponse(405, 'Method not allowed')
      return Response.json(await Promise.all(tasks().list(project.id).map(taskJson)))
    }
    const taskId = decodeURIComponent(rawTaskId)
    if (!AGENT_ID.test(taskId)) return errorResponse(400, 'Invalid task id')
    const task = tasks().get(project.id, taskId)
    if (!task) return errorResponse(404, 'Task not found')
    if (action === 'review') {
      if (req.method !== 'POST') return errorResponse(405, 'Method not allowed')
      return Response.json(tasks().review(project.id, taskId))
    }
    if (action === 'transcript' && req.method === 'GET') {
      const url = new URL(req.url)
      const page = await readAgentTranscript(task.session_id, task.agent_id)
      const messages = withQueued(page?.messages ?? [], tasks().queuedMessages(task.id))
      const after = intParam(url, 'after', 0, Number.MAX_SAFE_INTEGER)
      // A transcript shorter than what the page has was rewritten: send it whole.
      const from = after > messages.length ? 0 : after
      return Response.json({ messages: messages.slice(from), next: messages.length, reset: from !== after, tokens: transcriptTokens(messages) })
    }
    if (action === undefined && req.method === 'GET') return Response.json(await taskJson(task))
    return errorResponse(405, 'Method not allowed')
  }

  /**
   * The running coordinator, else its transcript resumed, else a new one recorded on the project.
   * A coordinator that never ran a turn has no transcript: the new one keeps its id, so a page
   * attached to it reconnects, and a second open at the same time gets the same process.
   */
  async function ensureCoordinatorSession(project: Project): Promise<{ session: SessionInfo; fresh: boolean }> {
    const previous = project.coordinator_session_id
    const resume =
      previous && (sessionManager.get(previous) || (await resolveSessionFilePath(previous))) ? previous : undefined
    const root = treeRootTrusted(project.cwd)
      ? !resume
        ? identifyTreeRoot(project.cwd)
        : await confirmedTranscriptTreeRoot(resume, project.cwd)
      : undefined
    let fresh = false
    const session = sessionManager.create({
      cwd: project.cwd,
      permissionMode: project.permission_mode,
      ...(project.coordinator_model && { model: project.coordinator_model }),
      ...(project.coordinator_effort && { effort: project.coordinator_effort }),
      ...(project.coordinator_context_window && { autoCompactWindow: project.coordinator_context_window }),
      resume,
      ...(!resume && previous && { sessionId: previous }),
      ...coordinatorConfig(project),
      coordinator: coordinatorSpawn(project),
      onCreated: created => {
        fresh = !resume
        sessionProviders.set(created.id, getAPIProvider())
        if (root) sessionTreeRoots.set(created, { root, projectId: project.id })
      },
    })
    coordinators.set(session.id, project.id)
    if (session.id !== previous) projects().update(project.id, { coordinator_session_id: session.id })
    return { session, fresh }
  }

  async function openCoordinator(project: Project): Promise<Response> {
    if (!isDirectory(project.cwd)) return errorResponse(400, 'Not a directory')
    try {
      const { session, fresh } = await ensureCoordinatorSession(project)
      // `fresh`: a new coordinator, with no transcript to load yet.
      return Response.json({ session_id: session.id, work_dir: session.workDir, ...(fresh ? { fresh: true } : {}) })
    } catch (err) {
      if (err instanceof SessionManagerError) return errorResponse(err.status, err.message)
      throw err
    }
  }

  /**
   * Session profiles (#796): named session configs a new session or a coordinator starts with.
   * An edit reaches a session the next time its process starts.
   *
   *   GET    /api/session-profiles          → profiles by name
   *   POST   /api/session-profiles          → create { name, config }
   *   PATCH  /api/session-profiles/:id      → { name?, config? }
   *   DELETE /api/session-profiles/:id      → sessions and coordinators using it keep only their own entries
   */
  async function handleProfiles(req: Request, id: string | undefined): Promise<Response> {
    if (id === undefined) {
      if (req.method === 'GET') return Response.json(listSessionProfiles(db()))
      if (req.method !== 'POST') return errorResponse(405, 'Method not allowed')
      const parsed = profileBodySchema().safeParse(await readJson(req))
      if (!parsed.success) return errorResponse(400, 'Invalid request')
      return Response.json(createSessionProfile(db(), parsed.data.name, parsed.data.config), { status: 201 })
    }
    if (!PROFILE_ID.test(id)) return errorResponse(400, 'Invalid profile id')
    const snapshotAffected = () => {
      const affected: Array<
        { kind: 'coordinator'; sessionId: string; projectId: string } | { kind: 'session'; sessionId: string }
      > = []
      for (const s of sessionManager.list()) {
        if (s.status === 'stopping' || sessionSSH(s.id)) continue
        const pid = coordinators.get(s.id)
        if (pid) {
          if (projects().get(pid)?.coordinator_profile_id === id) {
            affected.push({ kind: 'coordinator', sessionId: s.id, projectId: pid })
          }
        } else if (readSessionConfig(db(), s.id)?.profile_id === id) {
          affected.push({ kind: 'session', sessionId: s.id })
        }
      }
      return affected
    }
    const reloadAffected = (
      affected: Array<
        { kind: 'coordinator'; sessionId: string; projectId: string } | { kind: 'session'; sessionId: string }
      >,
    ) => {
      for (const target of affected) {
        if (target.kind === 'coordinator') {
          const proj = projects().get(target.projectId)
          if (proj) hotReloadSessionConfig(target.sessionId, coordinatorConfig(proj))
        } else {
          hotReloadSessionConfig(
            target.sessionId,
            spawnConfig(effectiveSessionConfig(db(), readSessionConfig(db(), target.sessionId))),
          )
        }
      }
    }
    if (req.method === 'PATCH') {
      const parsed = patchProfileBodySchema().safeParse(await readJson(req))
      if (!parsed.success) return errorResponse(400, 'Invalid request')
      const affected = parsed.data.config !== undefined ? snapshotAffected() : []
      const profile = updateSessionProfile(db(), id, parsed.data)
      if (!profile) return errorResponse(404, 'Profile not found')
      reloadAffected(affected)
      return Response.json(profile)
    }
    if (req.method === 'DELETE') {
      const affected = snapshotAffected()
      if (!deleteSessionProfile(db(), id)) return errorResponse(404, 'Profile not found')
      reloadAffected(affected)
      return new Response(null, { status: 204 })
    }
    return errorResponse(405, 'Method not allowed')
  }

  const MAX_USER_TERMINALS = 16
  let ptyManager: PtySessionManager | undefined
  const terminalDisplayCwds = new Map<string, string>()
  const userTerminals = () => (ptyManager ??= new PtySessionManager({ driver: createBunPtyDriver() }))
  const terminalSnapshot = (mgr: PtySessionManager, id: string) => {
    const status = mgr.status(id)
    return {
      id: status.sessionId,
      cwd: terminalDisplayCwds.get(id) ?? status.cwd,
      command: status.command,
      cols: status.cols,
      rows: status.rows,
      state: status.state,
      exit_code: status.exitCode ?? null,
      signal: status.signal ?? null,
      screen: mgr.getRenderedScreen(id),
    }
  }
  const terminalError = (err: unknown): Response => {
    const message = err instanceof Error ? err.message : String(err)
    if (message.startsWith('Unknown PTY session:')) return errorResponse(404, 'Terminal not found')
    if (message.startsWith('SESSION_ALREADY_CLOSED:')) return errorResponse(409, 'Terminal session closed')
    if (message.startsWith('Invalid terminal ')) return errorResponse(400, message)
    throw err
  }

  async function handleTerminals(req: Request, pathname: string, local: boolean): Promise<Response> {
    if (pathname === '/api/terminals') {
      if (req.method === 'GET') {
        return Response.json({
          terminals: userTerminals()
            .list()
            .map(t => ({ ...t, cwd: terminalDisplayCwds.get(t.sessionId) ?? t.cwd })),
        })
      }
      if (req.method !== 'POST') return errorResponse(405, 'Method not allowed')
      const parsed = openTerminalBodySchema().safeParse(await readJson(req))
      if (!parsed.success) return errorResponse(400, 'Invalid request')
      const { cwd: rawCwd, session_id: sessionId, project_id: projectId, cols, rows } = parsed.data
      let targetDir: string | undefined
      let displayCwd: string | undefined
      let sshCommand: { command: string; args: string[] } | undefined
      const sshSession = !projectId && sessionId ? sessionSSH(sessionId) : undefined
      if (sshSession) {
        if (!local) return errorResponse(403, 'SSH terminals are only available from this machine')
        resetSettingsCache()
        let conn: ReturnType<typeof resolveSSHConnection>
        try {
          conn = resolveSSHConnection(sshSession.sshHost)
        } catch (err) {
          return errorResponse(400, err instanceof Error ? err.message : String(err))
        }
        const remoteDir = rawCwd?.trim() || sshSession.remoteCwd || conn.startDirectory
        const shellExec = 'exec "${SHELL:-/bin/sh}" -l'
        let remoteInit = shellExec
        if (remoteDir) {
          let cdTarget: string
          if (remoteDir === '~' || remoteDir === '~/') {
            cdTarget = '"$HOME"'
          } else if (remoteDir.startsWith('~/')) {
            cdTarget = `"$HOME"/${quote([remoteDir.slice(2)])}`
          } else {
            cdTarget = quote([remoteDir])
          }
          remoteInit = `cd -- ${cdTarget} 2>/dev/null; ${shellExec}`
        }
        targetDir = ensureDefaultWorkspace()
        displayCwd = `ssh://${sshSession.sshHost}${remoteDir ? (remoteDir.startsWith('/') ? remoteDir : `/${remoteDir}`) : '/~'}`
        const customSshCfg = config.sshConfigPath ?? process.env.CLAUDE_CODE_SSH_CONFIG?.trim()
        sshCommand = {
          command: 'ssh',
          args: [
            ...(customSshCfg && !customSshCfg.includes('\0') ? ['-F', customSshCfg] : []),
            ...conn.sshArgs,
            '-t',
            '--',
            conn.host,
            remoteInit,
          ],
        }
      } else if (projectId) {
        const proj = projects().get(projectId)
        if (!proj || proj.archived_at !== null) return errorResponse(404, 'Project not found')
        targetDir = normalizeProjectDir(proj.cwd)
        if (!targetDir) return errorResponse(400, 'Not a directory')
        if (!treeRootTrusted(targetDir)) return errorResponse(403, 'Folder not trusted')
      } else if (sessionId) {
        const known = sessionManager.get(sessionId)?.workDir ?? (await transcriptFileScope(sessionId)).cwd
        const candidate = rawCwd ?? known
        if (candidate) {
          const normalized = normalizeProjectDir(candidate)
          if (!normalized) return errorResponse(400, 'Not a directory')
          const realTemp = realOr(tempRoot)
          const matchesSession = !!known && realOr(known) === normalized
          const inTemp = matchesSession && (normalized === realTemp || normalized.startsWith(realTemp + sep))
          if (!inTemp && !treeRootTrusted(normalized)) return errorResponse(403, 'Folder not trusted')
          targetDir = normalized
        }
      } else if (rawCwd) {
        const normalized = normalizeProjectDir(rawCwd)
        if (!normalized) return errorResponse(400, 'Not a directory')
        if (!treeRootTrusted(normalized)) return errorResponse(403, 'Folder not trusted')
        targetDir = normalized
      }
      if (!targetDir) {
        targetDir = ensureDefaultWorkspace()
      }
      const mgr = userTerminals()
      const activeCount = mgr.list().filter(s => s.state === 'running' || s.state === 'starting').length
      if (activeCount >= MAX_USER_TERMINALS) return errorResponse(429, 'Too many open terminals')
      try {
        const record = mgr.open({
          cwd: targetDir,
          cols,
          rows,
          ...(sshCommand && { command: sshCommand.command, args: sshCommand.args }),
        })
        if (displayCwd) terminalDisplayCwds.set(record.sessionId, displayCwd)
        return Response.json(terminalSnapshot(mgr, record.sessionId), { status: 201 })
      } catch (err) {
        return terminalError(err)
      }
    }
    const match = TERMINALS_PATH.exec(pathname)
    const id = match?.[1] ? decodeURIComponent(match[1]) : undefined
    if (!id || !TERMINAL_ID.test(id)) return errorResponse(400, 'Invalid terminal id')
    const action = match?.[2]
    const mgr = userTerminals()
    if (action === 'input') {
      if (req.method !== 'POST') return errorResponse(405, 'Method not allowed')
      const parsed = inputTerminalBodySchema().safeParse(await readJson(req))
      if (!parsed.success) return errorResponse(400, 'Invalid request')
      try {
        if (parsed.data.cols !== undefined && parsed.data.rows !== undefined) {
          mgr.resize(id, parsed.data.cols, parsed.data.rows)
        }
        if (parsed.data.data !== undefined && parsed.data.data.length > 0) {
          mgr.write(id, parsed.data.data)
        }
        if (parsed.data.signal !== undefined) {
          mgr.signal(id, parsed.data.signal)
        }
        return Response.json(terminalSnapshot(mgr, id))
      } catch (err) {
        return terminalError(err)
      }
    }
    if (req.method === 'GET') {
      try {
        return Response.json(terminalSnapshot(mgr, id))
      } catch (err) {
        return terminalError(err)
      }
    }
    if (req.method === 'DELETE') {
      try {
        mgr.close(id)
        terminalDisplayCwds.delete(id)
        return new Response(null, { status: 204 })
      } catch (err) {
        return terminalError(err)
      }
    }
    return errorResponse(405, 'Method not allowed')
  }

  /**
   *   GET /api/sessions/:id/config → { profile_id, overrides, effective }
   *   PUT /api/sessions/:id/config { profile_id, overrides } → saved; a running local session hot-reloads
   *       in-process; a running SSH session restarts with --resume so remote flags take effect
   *
   * A coordinator's config is its project's coordinator profile, so it has none of its own.
   */
  async function handleSessionConfig(req: Request, id: string): Promise<Response> {
    if (!SESSION_ID.test(id)) return errorResponse(400, 'Invalid session id')
    const json = (stored: StoredSessionConfig | undefined, extra: Record<string, unknown> = {}) =>
      Response.json({
        profile_id: stored?.profile_id ?? null,
        overrides: stored?.overrides ?? {},
        effective: effectiveSessionConfig(db(), stored),
        ...extra,
      })
    if (req.method === 'GET') return json(readSessionConfig(db(), id))
    if (req.method !== 'PUT') return errorResponse(405, 'Method not allowed')
    if (coordinators.has(id) || coordinatorSessionIds(db()).has(id)) {
      return errorResponse(400, "A coordinator runs with its project's coordinator profile")
    }
    const parsed = sessionConfigBodySchema().safeParse(await readJson(req))
    if (!parsed.success) return errorResponse(400, 'Invalid request')
    if (unknownProfile(parsed.data.profile_id)) return errorResponse(400, 'Unknown profile')
    const stored: StoredSessionConfig = { profile_id: parsed.data.profile_id ?? null, overrides: parsed.data.overrides }
    writeSessionConfig(db(), id, stored)
    if (!sessionManager.get(id)) return json(stored, { applied: 'saved', restart: null })
    if (!sessionSSH(id)) {
      hotReloadSessionConfig(id, spawnConfig(effectiveSessionConfig(db(), stored)))
      return json(stored, { applied: 'hot_reloaded', restart: null })
    }
    // Remote SSH sessions still restart so remote `--channels` flags are applied.
    const nextProvider = getAPIProvider()
    const prevProvider = sessionProviders.get(id) ?? nextProvider
    const sameProvider = prevProvider === nextProvider
    sessionProviders.set(id, nextProvider)
    const row = readSessionSettings(db(), id)
    const kept: Partial<Omit<SessionSettings, 'provider'>> =
      sameProvider && row?.provider === nextProvider ? row : {}
    const permissionMode = row?.permission_mode ?? undefined
    if (!sameProvider && row) {
      patchSessionSettings(db(), id, nextProvider, {
        ...(permissionMode && { permission_mode: permissionMode }),
      })
    }
    const restart = sessionManager.restart(id, {
      ...(permissionMode && { permissionMode }),
      ...(kept.model && { model: kept.model }),
      ...(kept.effort && { effort: kept.effort }),
      ...(kept.context_window && { autoCompactWindow: kept.context_window }),
      config: spawnConfig(effectiveSessionConfig(db(), stored)),
    })
    return json(stored, { applied: 'saved', restart: restart ?? null })
  }

  async function createSession(req: Request, local: boolean): Promise<Response> {
    let raw: unknown
    try {
      raw = await req.json()
    } catch {
      return errorResponse(400, 'Request body must be JSON')
    }
    const parsed = createSessionBodySchema().safeParse(raw)
    if (!parsed.success) {
      return errorResponse(400, `Invalid request: ${parsed.error.message}`)
    }
    const {
      cwd,
      ssh_host: requestedSSHHost,
      temporary,
      resume,
      permission_mode: permissionMode,
      model,
      effort,
      context_window: contextWindow,
      trust,
      profile_id: profileId,
      config: overrides,
    } = parsed.data
    const codeModeRefusal = getWebCodeModeRefusal(
      process.env,
      getInitialSettings().env,
    )
    if (codeModeRefusal) return errorResponse(400, codeModeRefusal)
    if (!resume && unknownProfile(profileId)) return errorResponse(400, 'Unknown profile')

    const storedSSH = resume ? readSessionSSH(db(), resume) : undefined
    const effectiveSSHHost = requestedSSHHost ?? storedSSH?.sshHost
    if (effectiveSSHHost) {
      if (!local) return errorResponse(403, 'SSH sessions can only be started from this machine')
      if (temporary) return errorResponse(400, 'Temporary chats are not supported with SSH hosts')
      resetSettingsCache()
      let resolvedConn: ReturnType<typeof resolveSSHConnection>
      try {
        resolvedConn = resolveSSHConnection(effectiveSSHHost)
      } catch (err) {
        return errorResponse(400, err instanceof SSHSessionError ? err.message : String(err))
      }
      const support = checkSSHProviderSupport(getAPIProvider())
      if (!support.supported) {
        return errorResponse(400, support.reason ?? 'Current provider is not supported with claude ssh')
      }
      const remoteCwd = cwd?.trim() || storedSSH?.remoteCwd || resolvedConn.startDirectory || ''
      if (remoteCwd.includes('\0')) return errorResponse(400, 'Invalid remote directory')
      try {
        const spawned = !resume || !sessionManager.get(resume)
        const stored: StoredSessionConfig | undefined = resume
          ? readSessionConfig(db(), resume)
          : profileId || overrides
            ? { profile_id: profileId ?? null, overrides: overrides ?? {} }
            : undefined
        const sshBox: { session?: SessionInfo; pendingReady?: SSHReadyInfo } = {}
        const applySSHReady = (target: SessionInfo, info: SSHReadyInfo) => {
          const active = sessionManager.get(target.id)
          if (active !== target || active.status === 'stopping' || active.status === 'stopped') return
          if (info.sshRemoteToken) sshSessionTokens.set(target.id, info.sshRemoteToken)
          writeSessionSSH(db(), target.id, effectiveSSHHost, info.remoteCwd || remoteCwd || null)
          settleSSHReadyWaiter(target.id, Boolean(info.sshRemoteToken))
        }
        const effectiveSSHModel = model || (!resume ? getMainLoopModel() : undefined)
        const session = sessionManager.create({
          cwd: remoteCwd,
          sshHost: effectiveSSHHost,
          ...(config.sshConfigPath && { sshConfigPath: config.sshConfigPath }),
          onSSHReady: info => {
            if (!sshBox.session) {
              sshBox.pendingReady = info
              return
            }
            applySSHReady(sshBox.session, info)
          },
          permissionMode,
          model: effectiveSSHModel,
          effort,
          ...(contextWindow !== undefined && { autoCompactWindow: contextWindow ?? 'auto' }),
          resume,
          ...spawnConfig(effectiveSessionConfig(db(), stored)),
        })
        if (spawned) {
          sshBox.session = session
          writeSessionSSH(
            db(),
            session.id,
            effectiveSSHHost,
            sshBox.pendingReady?.remoteCwd || remoteCwd || null,
          )
          if (sshBox.pendingReady) {
            applySSHReady(session, sshBox.pendingReady)
            sshBox.pendingReady = undefined
          } else if (!hasLiveSSHControl(session.id)) {
            ensureSSHReadyWaiter(session.id)
          }
          sessionProviders.set(session.id, getAPIProvider())
          if (!resume && stored) writeSessionConfig(db(), session.id, stored)
          if (effectiveSSHModel || effort || contextWindow !== undefined || permissionMode) {
            const persistedSSHModel = effectiveSSHModel && effectiveSSHModel !== 'default' ? effectiveSSHModel : undefined
            if (persistedSSHModel || effort || contextWindow !== undefined || permissionMode) {
              saveSessionSettings(session.id, {
                ...(persistedSSHModel && { model: persistedSSHModel }),
                ...(effort && { effort }),
                ...(contextWindow !== undefined && { context_window: contextWindow }),
                ...(permissionMode && { permission_mode: permissionMode }),
              })
            }
          }
        }
        return Response.json({
          session_id: session.id,
          work_dir: session.workDir,
          ssh_host: effectiveSSHHost,
        })
      } catch (err) {
        if (err instanceof SessionManagerError) {
          return errorResponse(err.status, err.message)
        }
        throw err
      }
    }

    let workDir = config.workspace
    let treeRoot: TreeRoot | undefined
    if (temporary && !cwd && !resume) {
      mkdirSync(tempRoot, { recursive: true })
      workDir = mkdtempSync(join(tempRoot, 'chat-'))
    } else if (cwd) {
      if (!isAbsolute(cwd) || !isDirectory(cwd)) {
        return errorResponse(400, `Not a directory: ${cwd}`)
      }
      // A folder other than the workspace needs the trust the TUI asks for;
      // `claude -p` skips that dialog, so the page asks instead.
      if (!resume) {
        workDir = realpathSync(cwd)
        const refused = checkTrust(workDir, trust)
        if (refused) return refused
        treeRoot = identifyTreeRoot(workDir)
      } else {
        treeRoot = await confirmedTranscriptTreeRoot(resume, cwd)
        workDir = treeRoot ? treeRoot.path : cwd
      }
    } else {
      const resolvedWorkspace = ensureDefaultWorkspace()
      if (!resume) {
        workDir = resolvedWorkspace
        treeRoot = identifyTreeRoot(workDir)
      } else {
        treeRoot = await confirmedTranscriptTreeRoot(resume)
      }
    }
    try {
      const spawned = !resume || !sessionManager.get(resume)
      // A session without a config row starts as every session did before #796.
      const stored: StoredSessionConfig | undefined = resume
        ? readSessionConfig(db(), resume)
        : profileId || overrides
          ? { profile_id: profileId ?? null, overrides: overrides ?? {} }
          : undefined
      const session = sessionManager.create({
        cwd: workDir,
        permissionMode,
        model,
        effort,
        ...(contextWindow !== undefined && { autoCompactWindow: contextWindow ?? 'auto' }),
        resume,
        ...spawnConfig(effectiveSessionConfig(db(), stored)),
        onCreated: session => {
          if (treeRoot) sessionTreeRoots.set(session, { root: treeRoot })
        },
      })
      if (spawned) {
        sessionProviders.set(session.id, getAPIProvider())
        if (!resume && stored) writeSessionConfig(db(), session.id, stored)
        if (model || effort || contextWindow !== undefined || permissionMode) {
          const persistedModel = model && model !== 'default' ? model : undefined
          if (persistedModel || effort || contextWindow !== undefined || permissionMode) {
            saveSessionSettings(session.id, {
              ...(persistedModel && { model: persistedModel }),
              ...(effort && { effort }),
              ...(contextWindow !== undefined && { context_window: contextWindow }),
              ...(permissionMode && { permission_mode: permissionMode }),
            })
          }
        }
      }
      return Response.json({
        session_id: session.id,
        work_dir: session.workDir,
      })
    } catch (err) {
      if (err instanceof SessionManagerError) {
        return errorResponse(err.status, err.message)
      }
      throw err
    }
  }

  async function handleApi(
    req: Request,
    url: URL,
    srv: { upgrade: (req: Request, opts: { data: SocketData }) => boolean },
    local: boolean,
  ): Promise<Response | undefined> {
    const { pathname } = url
    if (pathname === '/api/info' && req.method === 'GET') {
      return Response.json({
        workspace: config.workspace,
        preview_origins: previewOrigins,
        temp_root: tempRoot,
        home: homedir(),
        version: MACRO.VERSION,
        brand_icon: (await getBrandIcon())?.url,
        // The browser runs on this machine, so it may open files there.
        local,
        workspace_tree: treeAvailable(local),
        // Read each time: `/theme` or `/config` in a session may have changed them.
        theme: cliWebTheme(getGlobalConfig().theme),
        prefers_reduced_motion: (resetSettingsCache(), getInitialSettings().prefersReducedMotion === true),
        ...((isCoordinatorMode() || isEnvTruthy(process.env.CLAUDE_CODE_COORDINATOR_MODE)) && {
          coordinator_mode: true,
        }),
      }, { headers: { 'Cache-Control': 'no-store' } })
    }
    if (pathname === BRAND_ICON_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      const icon = await getBrandIcon()
      if (!icon) return errorResponse(404, 'Not found')
      return new Response(req.method === 'HEAD' ? null : new Uint8Array(icon.body), {
        headers: { 'Content-Type': 'image/png', 'Cross-Origin-Resource-Policy': 'same-origin' },
      })
    }
    if (pathname === '/api/models' && req.method === 'GET') {
      await ensureModelStringsInitialized()
      // `model`: what a session started without a pick runs (the saved model, else the default),
      // read fresh because a session or the TUI may have saved another model since.
      resetSettingsCache()
      await ensureWebModelDiscovery({ startIfCold: discoverModels })
      return Response.json(
        { models: getModelInfos(), model: getMainLoopModel() },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }
    if (pathname === '/api/folder-files' && req.method === 'GET') {
      // The start page's `@` search, before a session exists: only folders a session may already use.
      const cwd = url.searchParams.get('cwd') ?? ''
      if (!isAbsolute(cwd) || !isDirectory(cwd)) return errorResponse(400, 'Not a directory')
      const folderTrust = resolvedFolderTrust()
      const dir = realpathSync(cwd)
      if (dir !== realOr(config.workspace) && !folderTrust.isTrusted(dir)) return Response.json({ files: [] })
      const files = await listWorkspaceFiles(dir, (url.searchParams.get('q') ?? '').slice(0, 200), {
        configDir: config.configDir ?? getClaudeConfigHomeDir(),
      })
      return Response.json({ files })
    }
    if (pathname === '/api/peers' && req.method === 'GET') {
      // Live Claude sessions with a messaging socket in this folder (what ListAgents/SendMessage see).
      const cwd = url.searchParams.get('cwd') ?? ''
      if (!isAbsolute(cwd)) return errorResponse(400, 'Not a directory')
      const dir = realOr(cwd)
      const peers = (await listAllLiveSessions()).filter(peer => peer.cwd && realOr(peer.cwd) === dir)
      return Response.json({
        peers: peers.map(peer => ({
          name: peer.name,
          ref: peer.ref,
          session_id: peer.sessionId,
          pid: peer.pid,
          kind: peer.kind ?? null,
          status: peer.status ?? null,
          address: formatPeerAddress(peer.messagingSocketPath),
        })),
      })
    }
    if (pathname === '/api/ssh/hosts' && req.method === 'GET') {
      if (!local) return errorResponse(403, 'SSH hosts are only available from this machine')
      resetSettingsCache()
      const hosts = discoverSSHHosts({ sshConfigPath: config.sshConfigPath })
      const support = checkSSHProviderSupport(getAPIProvider())
      return Response.json(
        {
          hosts,
          supported: support.supported,
          ...(support.reason && { unsupported_reason: support.reason }),
        },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }
    if (pathname === '/api/sessions' && req.method === 'POST') {
      return createSession(req, local)
    }
    if (pathname === '/api/sessions' && req.method === 'GET') {
      return Response.json(
        sessionManager.list().map(s => ({
          id: s.id,
          work_dir: s.workDir,
          ...(s.sshHost && { ssh_host: s.sshHost }),
          status: s.status,
          attached: s.attached,
        })),
      )
    }
    if (pathname === '/api/prompt-history' && req.method === 'GET') {
      const project = normalizeProjectDir(url.searchParams.get('cwd') ?? '')
      if (!project) return errorResponse(400, 'Invalid folder')
      const prompts: string[] = []
      for await (const entry of getTimestampedHistory(project.normalize('NFC'))) prompts.push(entry.display)
      return Response.json({ prompts })
    }
    if (pathname === '/api/prompt-history' && req.method === 'POST') {
      const parsed = promptHistoryBodySchema().safeParse(await readJson(req))
      const project = parsed.success ? normalizeProjectDir(parsed.data.cwd) : undefined
      if (!parsed.success || !project) return errorResponse(400, 'Invalid request')
      addToHistory(parsed.data.text, { project: project.normalize('NFC'), sessionId: parsed.data.session_id ?? '' })
      return Response.json({})
    }
    if (pathname === '/api/sidebar' && req.method === 'GET') {
      return Response.json(await loadSidebar(db(), intParam(url, 'limit', 200, 2000) || 200, configDir))
    }
    const profileMatch = PROFILE_PATH.exec(pathname)
    if (profileMatch) return handleProfiles(req, profileMatch[1] && decodeURIComponent(profileMatch[1]))
    const configMatch = SESSION_CONFIG_PATH.exec(pathname)
    if (configMatch) return handleSessionConfig(req, decodeURIComponent(configMatch[1]!))
    const metaMatch = SESSION_META_PATH.exec(pathname)
    if (metaMatch && req.method === 'PATCH') {
      const id = decodeURIComponent(metaMatch[1]!)
      if (!SESSION_ID.test(id)) return errorResponse(400, 'Invalid session id')
      const parsed = sessionMetaBodySchema().safeParse(await readJson(req))
      if (!parsed.success) return errorResponse(400, 'Invalid request')
      const projectId = parsed.data.project_id
      if (projectId && sessionSSH(id)) return errorResponse(400, 'SSH sessions cannot be moved into a local project')
      if (projectId && projects().get(projectId)?.archived_at !== null) return errorResponse(400, 'Unknown project')
      return Response.json(patchSessionMeta(db(), id, parsed.data))
    }
    const openMatch = OPEN_PATH.exec(pathname)
    if (openMatch && req.method === 'POST') {
      // The opener runs on this machine, so only a browser on it may ask.
      if (!local) return errorResponse(403, 'Only a browser on the machine running claude web can open local files')
      const id = decodeURIComponent(openMatch[1]!)
      if (!SESSION_ID.test(id)) return errorResponse(400, 'Invalid session id')
      const parsed = openBodySchema().safeParse((await readJson(req)) ?? {})
      if (!parsed.success) return errorResponse(400, 'Invalid request')
      const { path, reveal, resolve_only: resolveOnly } = parsed.data
      const cwd = await sessionCwd(id)
      if (!cwd) return errorResponse(404, 'Session not found')
      let target = realOr(cwd)
      let resolvedFile: string | undefined
      if (path && !isAbsolute(path)) return errorResponse(400, 'Not an absolute path')
      if (path && isDirectory(path)) {
        // A folder: the session's own or one inside it (a worktree).
        const dir = realOr(path)
        const rel = relative(target, dir)
        if (rel.startsWith('..') || isAbsolute(rel)) return errorResponse(403, 'Only the session folder can be opened')
        target = dir
      } else if (path) {
        // A file the session may show in its preview, or the folder holding it.
        const file = await sessionFile(id, path)
        if (!file) return errorResponse(404, 'File not found')
        resolvedFile = file
        target = reveal ? dirname(file) : file
      }
      if (!path && !isDirectory(target)) return errorResponse(404, 'Folder not found')
      if (config.stdio && resolveOnly) {
        return Response.json({
          target,
          file: resolvedFile ?? null,
          reveal: Boolean(reveal && resolvedFile),
        })
      }
      const error = await (config.openLocal ?? openLocal)(target)
      return error ? errorResponse(500, error) : new Response(null, { status: 204 })
    }
    if (pathname === '/api/history' && req.method === 'GET') {
      return Response.json(
        await listHistory(
          intParam(url, 'offset', 0, 100_000),
          intParam(url, 'limit', 50, 200),
        ),
      )
    }
    const messagesMatch = HISTORY_MESSAGES_PATH.exec(pathname)
    if (messagesMatch && req.method === 'GET') {
      const id = decodeURIComponent(messagesMatch[1]!)
      if (!SESSION_ID.test(id)) return errorResponse(400, 'Invalid session id')
      const before = url.searchParams.has('before')
        ? intParam(url, 'before', 0, Number.MAX_SAFE_INTEGER)
        : undefined
      const pageLimit = intParam(url, 'limit', 200, 500)
      const ssh = readSessionSSH(db(), id)
      const localPage = await readTranscript(id, before, pageLimit)
      const page = localPage
        ? ssh
          ? { ...localPage, ssh_host: ssh.sshHost, ...(ssh.remoteCwd ? { cwd: ssh.remoteCwd } : {}) }
          : localPage
        : ssh
          ? await readSSHMirrorTranscript(configDir, id, before, pageLimit, {
              ...ssh,
              title: readSessionMeta(db()).get(id)?.title,
            })
          : undefined
      if (!page) return errorResponse(404, 'Session not found')
      // What the session last ran with, for a page that opens it while its process is gone;
      // picks made under another provider (an account switch since) do not apply.
      const { provider, ...settings } = (before === undefined && readSessionSettings(db(), id)) || {}
      return Response.json(provider === getAPIProvider() ? { ...page, settings } : page)
    }
    const agentMatch = AGENT_MESSAGES_PATH.exec(pathname)
    if (agentMatch && req.method === 'GET') {
      const id = decodeURIComponent(agentMatch[1]!)
      const agentId = decodeURIComponent(agentMatch[2]!)
      if (!SESSION_ID.test(id) || !AGENT_ID.test(agentId)) {
        return errorResponse(400, 'Invalid id')
      }
      const page = await readAgentTranscript(id, agentId)
      if (page) {
        return Response.json({ messages: withQueued(page.messages, agentQueued.get(`${id}:${agentId}`) ?? []) })
      }
      if (sessionSSH(id)) {
        if (await waitForSSHReady(id, req.signal, 10_000)) {
          try {
            const remote = await sendSSHControlRequest<{ found?: boolean; messages?: Record<string, unknown>[] }>(
              id,
              'agent',
              { subtype: 'ssh_agent_transcript', version: 1, agent_id: agentId },
              15_000,
              req.signal,
            )
            if (remote.found && Array.isArray(remote.messages)) {
              await writeSSHAgentTranscriptCache(configDir, id, agentId, remote.messages)
              return Response.json({ messages: withQueued(remote.messages, agentQueued.get(`${id}:${agentId}`) ?? []) })
            }
          } catch {
            // Fall through to offline cache.
          }
        }
        const cached = await readSSHAgentTranscriptCache(configDir, id, agentId)
        if (cached) {
          return Response.json({ messages: withQueued(cached, agentQueued.get(`${id}:${agentId}`) ?? []) })
        }
      }
      return errorResponse(404, 'Agent not found')
    }
    const issuersMatch = AGENT_ISSUERS_PATH.exec(pathname)
    if (issuersMatch && req.method === 'GET') {
      const id = decodeURIComponent(issuersMatch[1]!)
      const toolUseIds = url.searchParams.getAll('tool_use_id')
      if (!SESSION_ID.test(id) || toolUseIds.length > 100 || !toolUseIds.every(t => AGENT_ID.test(t))) {
        return errorResponse(400, 'Invalid id')
      }
      if (sessionSSH(id)) {
        if (await waitForSSHReady(id, req.signal, 10_000)) {
          try {
            const remote = await sendSSHControlRequest<{ issuers?: Record<string, string> }>(
              id,
              'issuers',
              { subtype: 'ssh_agent_issuers', version: 1, tool_use_ids: toolUseIds },
              15_000,
              req.signal,
            )
            const issuers = remote.issuers && typeof remote.issuers === 'object' ? remote.issuers : {}
            if (Object.keys(issuers).length > 0) {
              await writeSSHAgentIssuersCache(configDir, id, issuers)
            }
            return Response.json(issuers)
          } catch {
            // Fall through to offline cache.
          }
        }
        const cached = (await readSSHAgentIssuersCache(configDir, id)) ?? {}
        const picked: Record<string, string> = {}
        for (const tid of toolUseIds) {
          if (cached[tid]) picked[tid] = cached[tid]!
        }
        return Response.json(picked)
      }
      return Response.json(await findAgentIssuers(id, toolUseIds))
    }
    const snippetMatch = SNIPPET_PATH.exec(pathname)
    if (snippetMatch && req.method === 'GET') {
      const id = decodeURIComponent(snippetMatch[1]!)
      if (!SESSION_ID.test(id)) return errorResponse(400, 'Invalid session id')
      const localSnippet = await readSnippet(id)
      const snippet =
        localSnippet !== undefined
          ? localSnippet
          : readSessionSSH(db(), id)
            ? ((await readSSHMirrorSnippet(configDir, id)) ?? '')
            : undefined
      return snippet === undefined ? errorResponse(404, 'Session not found') : Response.json({ snippet })
    }
    // `{ message_id?, title?, background?, prompt? }` → `{ session_id, title?, cwd?, running? }`.
    const forkMatch = FORK_PATH.exec(pathname)
    if (forkMatch && req.method === 'POST') {
      const id = decodeURIComponent(forkMatch[1]!)
      const rawBody = await readJson(req)
      const body =
        rawBody && typeof rawBody === 'object'
          ? (rawBody as { message_id?: unknown; title?: unknown; background?: unknown; prompt?: unknown })
          : undefined
      const rawMessageId = body?.message_id
      const rawTitle = body?.title
      const rawBackground = body?.background
      const rawPrompt = body?.prompt
      const messageId = typeof rawMessageId === 'string' ? rawMessageId : undefined
      const title = typeof rawTitle === 'string' ? rawTitle : undefined
      const background = rawBackground === true
      const prompt = typeof rawPrompt === 'string' ? rawPrompt : undefined
      if (!SESSION_ID.test(id) || (rawMessageId !== undefined && (!messageId || !/^[\w-]{1,128}$/.test(messageId)))) {
        return errorResponse(400, 'Invalid id')
      }
      if (rawTitle !== undefined && (title === undefined || title.trim().length > 200)) {
        return errorResponse(400, 'Invalid title')
      }
      if (rawBackground !== undefined && typeof rawBackground !== 'boolean') {
        return errorResponse(400, 'Invalid request')
      }
      if (rawPrompt !== undefined && prompt === undefined) {
        return errorResponse(400, 'Invalid prompt')
      }
      const allMeta = readSessionMeta(db())
      const parentMeta = allMeta.get(id)
      const coordProject = db()
        .query('SELECT name FROM projects WHERE coordinator_session_id = ?')
        .get(id) as { name: string } | null
      const recent = await listHistory(0, 200).catch(() => [])
      const existingTitles = new Set<string>([
        ...[...allMeta.values()].flatMap(m => (m.title ? [m.title] : [])),
        ...recent.map(h => h.title),
      ])
      const baseTitle = parentMeta?.title || coordProject?.name || recent.find(h => h.id === id)?.title
      const ssh = sessionSSH(id)
      if (ssh) {
        const parentSettings = readSessionSettings(db(), id)
        const parentConfig = readSessionConfig(db(), id)
        const sameProvider = !parentSettings || parentSettings.provider === getAPIProvider()
        const permissionMode = (sameProvider ? parentSettings?.permission_mode : undefined) ?? undefined
        const model = (sameProvider ? parentSettings?.model : undefined) ?? undefined
        const effort = (sameProvider ? parentSettings?.effort : undefined) ?? undefined
        const autoCompactWindow = (sameProvider ? parentSettings?.context_window : undefined) ?? undefined
        const attachForkSSHReady = (fallbackCwd?: string | null) => {
          const box: { session?: SessionInfo; pendingReady?: SSHReadyInfo } = {}
          const apply = (target: SessionInfo, info: SSHReadyInfo) => {
            const active = sessionManager.get(target.id)
            if (active !== target || active.status === 'stopping' || active.status === 'stopped') return
            if (info.sshRemoteToken) sshSessionTokens.set(target.id, info.sshRemoteToken)
            writeSessionSSH(db(), target.id, ssh.sshHost, info.remoteCwd || fallbackCwd || null)
            settleSSHReadyWaiter(target.id, Boolean(info.sshRemoteToken))
          }
          return {
            box,
            apply,
            onSSHReady: (info: SSHReadyInfo) => {
              if (!box.session) {
                box.pendingReady = info
                return
              }
              apply(box.session, info)
            },
          }
        }
        let spawnedTemp = false
        if (!sessionManager.get(id)) {
          try {
            const tempReady = attachForkSSHReady(ssh.remoteCwd)
            const tempSession = sessionManager.create({
              cwd: ssh.remoteCwd ?? '',
              sshHost: ssh.sshHost,
              ...(config.sshConfigPath && { sshConfigPath: config.sshConfigPath }),
              onSSHReady: tempReady.onSSHReady,
              resume: id,
              ...(permissionMode && { permissionMode }),
              ...(model && { model }),
              ...(effort && { effort }),
              ...(typeof autoCompactWindow === 'number' && { autoCompactWindow }),
              ...spawnConfig(effectiveSessionConfig(db(), parentConfig)),
            })
            tempReady.box.session = tempSession
            if (tempReady.box.pendingReady) {
              tempReady.apply(tempSession, tempReady.box.pendingReady)
              tempReady.box.pendingReady = undefined
            } else if (!hasLiveSSHControl(id)) {
              ensureSSHReadyWaiter(id)
            }
            spawnedTemp = true
          } catch (err) {
            if (err instanceof SessionManagerError) return errorResponse(err.status, err.message)
            throw err
          }
        }
        try {
          const ready = await waitForSSHReady(id, req.signal, 30_000)
          if (!ready) return errorResponse(503, 'SSH session is offline')
          const res = await sendSSHControlRequest<{
            forked?: boolean
            session_id?: string
            title?: string
            cwd?: string
            messages?: Record<string, unknown>[]
          }>(
            id,
            'fork',
            {
              subtype: 'ssh_fork_session',
              version: 1,
              ...(messageId && { message_id: messageId }),
              ...(title && { title }),
              ...(baseTitle && { base_title: baseTitle }),
              existing_titles: [...existingTitles].slice(0, 500),
              mode: background ? 'fork' : 'branch',
              ...(prompt !== undefined && { prompt }),
            },
            30_000,
            req.signal,
          )
          if (!res.forked || typeof res.session_id !== 'string' || !SESSION_ID.test(res.session_id)) {
            return errorResponse(404, messageId ? 'Message not found' : 'Session not found')
          }
          const forkedId = res.session_id
          const forkedCwd = typeof res.cwd === 'string' && res.cwd ? res.cwd : ssh.remoteCwd
          writeSessionSSH(db(), forkedId, ssh.sshHost, forkedCwd)
          if (Array.isArray(res.messages)) {
            await writeSSHMirrorMessages(configDir, forkedId, res.messages)
          }
          if (typeof res.title === 'string' && res.title) {
            patchSessionMeta(db(), forkedId, { title: res.title })
          }
          if (parentSettings) {
            const { provider, ...rest } = parentSettings
            patchSessionSettings(db(), forkedId, provider, rest)
          }
          if (parentConfig) writeSessionConfig(db(), forkedId, parentConfig)
          if (parentMeta?.projectId && projects().get(parentMeta.projectId)?.archived_at === null) {
            patchSessionMeta(db(), forkedId, { project_id: parentMeta.projectId })
          }
          if (background) {
            try {
              const childReady = attachForkSSHReady(forkedCwd)
              const childSession = sessionManager.create({
                cwd: forkedCwd ?? '',
                sshHost: ssh.sshHost,
                ...(config.sshConfigPath && { sshConfigPath: config.sshConfigPath }),
                onSSHReady: childReady.onSSHReady,
                resume: forkedId,
                ...(permissionMode && { permissionMode }),
                ...(model && { model }),
                ...(effort && { effort }),
                ...(typeof autoCompactWindow === 'number' && { autoCompactWindow }),
                ...spawnConfig(effectiveSessionConfig(db(), parentConfig)),
              })
              childReady.box.session = childSession
              if (childReady.box.pendingReady) {
                childReady.apply(childSession, childReady.box.pendingReady)
                childReady.box.pendingReady = undefined
              } else if (!hasLiveSSHControl(forkedId)) {
                ensureSSHReadyWaiter(forkedId)
              }
            } catch (err) {
              if (err instanceof SessionManagerError) return errorResponse(err.status, err.message)
              throw err
            }
            sessionProviders.set(forkedId, getAPIProvider())
            const initialPrompt = prompt?.trim()
            if (initialPrompt) {
              sessionManager.write(
                forkedId,
                JSON.stringify({
                  type: 'user',
                  uuid: randomUUID(),
                  session_id: '',
                  parent_tool_use_id: null,
                  message: { role: 'user', content: [{ type: 'text', text: initialPrompt }] },
                }),
              )
            }
          }
          return Response.json({
            session_id: forkedId,
            ...(res.title && { title: res.title }),
            ...(forkedCwd && { cwd: forkedCwd }),
            ...(background && { running: true }),
          })
        } catch (err) {
          return classifySSHFileError(err)
        } finally {
          if (spawnedTemp && sessionManager.canAttach(id)) {
            void sessionManager.destroy(id)
          }
        }
      }
      const tryFork = () =>
        forkSessionWithInfo(id, messageId, config.uploadsDir, {
          title,
          baseTitle,
          existingTitles,
          mode: background ? 'fork' : 'branch',
          prompt,
        })
      let forked = await tryFork()
      for (let attempt = 0; !forked && attempt < 3 && sessionManager.get(id); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 60))
        forked = await tryFork()
      }
      if (!forked) {
        return errorResponse(404, messageId ? 'Message not found' : 'Session not found')
      }
      const parentSettings = readSessionSettings(db(), id)
      if (parentSettings) {
        const { provider, ...rest } = parentSettings
        patchSessionSettings(db(), forked.sessionId, provider, rest)
      }
      const parentConfig = readSessionConfig(db(), id)
      if (parentConfig) writeSessionConfig(db(), forked.sessionId, parentConfig)
      if (parentMeta?.projectId && projects().get(parentMeta.projectId)?.archived_at === null) {
        patchSessionMeta(db(), forked.sessionId, { project_id: parentMeta.projectId })
      }
      if (background) {
        const treeRoot = await confirmedTranscriptTreeRoot(forked.sessionId)
        const activeParent = sessionManager.get(id)
        const scope = treeRoot ? undefined : await transcriptFileScope(forked.sessionId)
        const workDir =
          treeRoot?.path ??
          activeParent?.workDir ??
          (scope?.cwd && isDirectory(scope.cwd) ? realOr(scope.cwd) : realOr(config.workspace))
        const sameProvider = !parentSettings || parentSettings.provider === getAPIProvider()
        const permissionMode = (sameProvider ? parentSettings?.permission_mode : undefined) ?? undefined
        const model = (sameProvider ? parentSettings?.model : undefined) ?? undefined
        const effort = (sameProvider ? parentSettings?.effort : undefined) ?? undefined
        const autoCompactWindow = (sameProvider ? parentSettings?.context_window : undefined) ?? undefined
        const gitRoot = findGitRoot(workDir)
        try {
          sessionManager.create({
            cwd: workDir,
            resume: forked.sessionId,
            ...(permissionMode && { permissionMode }),
            ...(model && { model }),
            ...(effort && { effort }),
            ...(typeof autoCompactWindow === 'number' && { autoCompactWindow }),
            ...spawnConfig(effectiveSessionConfig(db(), parentConfig)),
            ...(gitRoot && { coordinator: { appendSystemPrompt: checkoutNotice(workDir) } }),
            onCreated: session => {
              if (treeRoot) sessionTreeRoots.set(session, { root: treeRoot })
            },
          })
        } catch (err) {
          await deleteTranscript(forked.sessionId).catch(() => {})
          await rm(join(config.uploadsDir, forked.sessionId), { recursive: true, force: true }).catch(() => {})
          deleteSessionMeta(db(), forked.sessionId)
          if (err instanceof SessionManagerError) return errorResponse(err.status, err.message)
          throw err
        }
        sessionProviders.set(forked.sessionId, getAPIProvider())
        const initialPrompt = prompt?.trim()
        if (initialPrompt) {
          sessionManager.write(
            forked.sessionId,
            JSON.stringify({
              type: 'user',
              uuid: randomUUID(),
              session_id: '',
              parent_tool_use_id: null,
              message: { role: 'user', content: [{ type: 'text', text: initialPrompt }] },
            }),
          )
        }
      }
      return Response.json({
        session_id: forked.sessionId,
        ...(forked.title && { title: forked.title }),
        ...(forked.cwd && { cwd: forked.cwd }),
        ...(background && { running: true }),
      })
    }
    const historyMatch = HISTORY_PATH.exec(pathname)
    if (historyMatch && req.method === 'PATCH') {
      const id = decodeURIComponent(historyMatch[1]!)
      if (!SESSION_ID.test(id)) return errorResponse(400, 'Invalid session id')
      const parsed = renameBodySchema().safeParse(await readJson(req))
      if (!parsed.success) return errorResponse(400, 'Invalid title')
      if (await renameSession(id, parsed.data.title)) {
        return new Response(null, { status: 204 })
      }
      if (readSessionSSH(db(), id)) {
        patchSessionMeta(db(), id, { title: parsed.data.title })
        return new Response(null, { status: 204 })
      }
      return errorResponse(404, 'Session not found')
    }
    if (pathname === '/api/projects' || pathname.startsWith('/api/projects/')) {
      return handleProjects(req, url, local)
    }
    if (pathname === '/api/schedules' || pathname.startsWith('/api/schedules/')) {
      return handleSchedules(req, url)
    }
    if (pathname.startsWith('/api/ext/')) {
      return handleExtApi(req, url, config.configDir ?? getClaudeConfigHomeDir(), {
        desktop: !!config.stdio,
        pluginsChanged: reloadPluginsEverywhere,
        skillsChanged: reloadSkillsEverywhere,
        configChanged: () => syncConfigEverywhere(),
        channelHolds: () => sessionManager.channelHolds(),
        resolveContextCwd: async reqUrl => {
          const projectId = reqUrl.searchParams.get('project')
          if (projectId) {
            const p = projects().get(projectId)
            if (p && p.archived_at === null && isDirectory(p.cwd)) return p.cwd
          }
          const sessionId = reqUrl.searchParams.get('session')
          if (sessionId && SESSION_ID.test(sessionId)) {
            if (sessionSSH(sessionId)) return null
            const active = sessionManager.get(sessionId)
            const root = active && sessionTreeRoots.get(active)?.root.path
            if (root && treeRootTrusted(root)) return root
            const cold = await confirmedTranscriptTreeRoot(sessionId)
            if (cold) return cold.path
          }
          return undefined
        },
        resolveExplicitWorkspace: () =>
          !config.usesDefaultWorkspace && isDirectory(config.workspace)
            ? realOr(config.workspace)
            : undefined,
      })
    }
    if (
      pathname.startsWith('/api/account') ||
      pathname === '/api/settings' ||
      pathname === '/api/usage'
    ) {
      if (pathname === '/api/settings') resetSettingsCache()
      const res = await handleAccount(req, url)
      if (res) return res
    }
    const sessionTree = /^\/api\/sessions\/([^/]+)\/tree$/.exec(pathname)
    if (sessionTree) return handleWorkspaceTree(req, url, decodeURIComponent(sessionTree[1]!), local, 'session')
    const filesMatch = FILES_PATH.exec(pathname)
    if (filesMatch) {
      return handleFiles(req, url, decodeURIComponent(filesMatch[1]!), filesMatch[2])
    }
    const wsMatch = WS_PATH.exec(pathname)
    if (wsMatch && req.method === 'GET') {
      const sessionId = decodeURIComponent(wsMatch[1]!)
      if (!sessionManager.get(sessionId)) {
        return errorResponse(404, 'Session not found')
      }
      if (!sessionManager.canAttach(sessionId)) {
        return errorResponse(409, 'Session is open in another tab')
      }
      if (srv.upgrade(req, { data: { sessionId } })) return undefined
      return errorResponse(400, 'Expected a WebSocket upgrade')
    }
    if (pathname === '/api/terminals' || pathname.startsWith('/api/terminals/')) {
      return handleTerminals(req, pathname, local)
    }
    const sessionMatch = SESSION_PATH.exec(pathname)
    if (sessionMatch && req.method === 'DELETE') {
      const id = decodeURIComponent(sessionMatch[1]!)
      if (url.searchParams.get('transcript') === '1') {
        if (!SESSION_ID.test(id)) return errorResponse(400, 'Invalid session id')
        await sessionManager.destroy(id)
        // Its uploads go too, also for a session that never wrote a transcript.
        await rm(join(config.uploadsDir, id), { recursive: true, force: true })
        const hadLocal = await deleteTranscript(id)
        const hadSSHMirror = await deleteSSHMirrorTranscript(configDir, id)
        const hadSSHMeta = Boolean(readSessionSSH(db(), id))
        if (!hadLocal && !hadSSHMirror && !hadSSHMeta) return errorResponse(404, 'Session not found')
        deleteSessionMeta(db(), id)
        return new Response(null, { status: 204 })
      }
      const found = await sessionManager.destroy(id)
      return found
        ? new Response(null, { status: 204 })
        : errorResponse(404, 'Session not found')
    }
    return errorResponse(404, 'Not found')
  }

  type Srv = {
    requestIP: (req: Request) => { address: string } | null
    upgrade: (req: Request, opts: { data: SocketData }) => boolean
  }
  const handleRequest = async (req: Request, srv: Srv): Promise<Response | undefined> => {
    // Before anything else: only loopback and LAN peers are served.
    const peer = srv.requestIP(req)?.address
    if (!isAllowedPeer(peer)) {
      logger.warn(`rejected a connection from ${peer ?? 'an unknown address'}`)
      return new Response(null, { status: 403 })
    }
    const url = new URL(req.url)
    const { pathname } = url
    const isApi = pathname === '/api' || pathname.startsWith('/api/')
    // Same-origin GETs and page loads may omit Origin; anything that can
    // change state (and every WebSocket handshake) must carry it.
    const requireOrigin =
      (req.method !== 'GET' && req.method !== 'HEAD') ||
      req.headers.get('upgrade')?.toLowerCase() === 'websocket'
    const reason = untrustedReason(req, hosts, { requireOrigin })
    if (reason) {
      logger.warn(`rejected ${req.method} ${pathname} (untrusted ${reason})`)
      return withHeaders(errorResponse(403, 'Forbidden'))
    }

    if (pathname === '/' && url.searchParams.has('token')) {
      if (!checkToken(config.token, url.searchParams.get('token'))) {
        logger.warn('rejected an invalid token')
        return withHeaders(errorResponse(401, 'Invalid token'))
      }
      return withHeaders(
        new Response(null, {
          status: 302,
          headers: {
            Location: '/',
            'Set-Cookie': cookieHeader(
              signCookie(config.cookieKey),
              config.tls !== undefined,
            ),
          },
        }),
      )
    }

    if (!config.stdio && !verifyCookie(config.cookieKey, readCookie(req, COOKIE_NAME))) {
      return withHeaders(
        isApi
          ? errorResponse(401, 'Unauthorized')
          : new Response(
              'Open the URL printed by `claude web` in the terminal to sign in.\n',
              {
                status: 401,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
              },
            ),
      )
    }

    if (isApi) {
      let res: Response | undefined
      try {
        res = await handleApi(req, url, srv, addressKind(peer!) === 'loopback')
      } catch (err) {
        // A malformed %-escape in a path segment.
        if (err instanceof URIError) return withHeaders(errorResponse(400, 'Malformed URL'))
        throw err
      }
      return res && withHeaders(res)
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return withHeaders(errorResponse(405, 'Method not allowed'))
    }
    if (pathname === MODS_FRAME_PATH) {
      const res = new Response(MODS_FRAME_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.headers.set(key, value)
      res.headers.set('Content-Security-Policy', MODS_FRAME_CSP)
      return res
    }
    if (pathname === MCP_APP_FRAME_PATH) {
      const res = new Response(MCP_APP_FRAME_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.headers.set(key, value)
      res.headers.set('Content-Security-Policy', MCP_APP_FRAME_CSP)
      return res
    }
    const asset = assets.get(pathname) ?? assets.get('/index.html')
    if (!asset) return withHeaders(errorResponse(404, 'Not found'))
    return withHeaders(
      new Response(asset.body as BodyInit, { headers: { 'Content-Type': asset.type } }),
    )
  }

  // Without this, Bun answers an uncaught error with its debug page (source lines and paths).
  const error = (err: Error) => {
    logger.warn(`request failed: ${err.message}`)
    return withHeaders(errorResponse(500, 'Internal error'))
  }
  const websocket = {
    open(ws: SessionSocket & { data: SocketData }) {
      if (!sessionManager.attach(ws.data.sessionId, ws)) {
        ws.close(1008, 'Session unavailable')
      }
    },
    message(ws: SessionSocket & { data: SocketData }, message: string | Buffer) {
      sessionManager.write(ws.data.sessionId, message.toString())
    },
    close(ws: SessionSocket & { data: SocketData }) {
      sessionManager.detach(ws.data.sessionId, ws)
    },
  }

  if (config.stdio) {
    hosts = new Set([STDIO_HOST])
    const stopStdio = serveStdio(config.stdio, { fetch: handleRequest, error, websocket }, logger)
    logger.info('serving over stdio')
    return {
      port: 0,
      stop: () => {
        stopWebCronSchedulers()
        taskStore?.stopLive('restart')
        ptyManager?.closeAll()
        void cleanupConvertedPdfs()
        stopStdio()
      },
    }
  }

  const serve = (hostname: string, port: number) =>
    Bun.serve<SocketData, never>({
      hostname,
      port,
      tls: config.tls && {
        cert: Bun.file(config.tls.cert),
        key: Bun.file(config.tls.key),
      },
      fetch: handleRequest,
      error,
      websocket,
    })

  const servers = listen(config.host, config.port, serve)
  const port = servers[0]!.port ?? config.port
  hosts = allowedHosts(port, extraHosts)
  logger.info(
    `listening on ${config.tls ? 'https' : 'http'}://${servers.map(s => s.hostname).join(', ')} port ${port}`,
  )
  return {
    port,
    stop: force => {
      stopWebCronSchedulers()
      // Before the coordinators go: their workers stop because the server does.
      taskStore?.stopLive('restart')
      ptyManager?.closeAll()
      void cleanupConvertedPdfs()
      for (const server of servers) void server.stop(force)
    },
  }
}
