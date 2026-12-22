import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { logForDebugging } from '../../utils/debug.js'
import { errorMessage } from '../../utils/errors.js'
import { lock } from '../../utils/lockfile.js'
import { getPluginsDirectory, pluginDataDirPath } from '../../utils/plugins/pluginDirectories.js'
import { atomicWriteToZipCache } from '../../utils/plugins/zipCache.js'
import { appendFileSync, constants } from 'node:fs'
import { access, lstat, mkdir, open, readdir, readlink, rename, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import treeKill from 'tree-kill'
import { execFileNoThrowWithCwd } from '../../utils/execFileNoThrow.js'
import { getInitialSettings, getSettingsForSource } from '../../utils/settings/settings.js'
import { getAdditionalDirectoriesForClaudeMd } from '../../bootstrap/state.js'
import { isBareMode, isEnvTruthy } from '../../utils/envUtils.js'

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

/**
 * Official 2.1.329: the store of a plugin is <plugins>/store/<id>.json, or the
 * id with unsafe characters replaced plus a hash of the id when the id is not
 * a safe file name itself.
 */
export function storeFileName(storageId: string): string {
  if (
    /^[a-z0-9._-]+$/.test(storageId) &&
    !WINDOWS_RESERVED_NAME.test(storageId) &&
    storageId.length <= 64 &&
    storageId !== '.' &&
    storageId !== '..'
  )
    return `${storageId}.json`
  const hash = createHash('sha256').update(storageId).digest('hex').slice(0, 12)
  return `${storageId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'plugin'}-${hash}.json`
}

// Resolve symbolic links component by component. Bun's realpath variants can
// return another hard-link alias; Mods must preserve non-link path spellings.
async function resolveRealPath(path: string, signal: AbortSignal): Promise<string> {
  const split = (value: string) => value.split(sep === '\\' ? /[\\/]/ : /\//)
  let placed = parse(path).root
  let pending = split(path.slice(placed.length))
  let links = 0
  while (pending.length) {
    signal.throwIfAborted()
    const part = pending.shift()!
    if (!part || part === '.') continue
    if (part === '..') {
      placed = dirname(placed)
      continue
    }
    const next = join(placed, part)
    const entry = await lstat(next)
    signal.throwIfAborted()
    if (entry.isSymbolicLink()) {
      if (++links > 40)
        throw Object.assign(new Error(`ELOOP: too many symbolic links encountered, realpath '${path}'`), { code: 'ELOOP', syscall: 'realpath', path })
      const target = await readlink(next)
      signal.throwIfAborted()
      if (isAbsolute(target)) {
        placed = parse(target).root
        pending = [...split(target.slice(placed.length)), ...pending]
      } else {
        pending = [...split(target), ...pending]
      }
    } else {
      if (pending.length && !entry.isDirectory())
        throw Object.assign(new Error(`ENOTDIR: not a directory, realpath '${path}'`), { code: 'ENOTDIR', syscall: 'realpath', path })
      placed = next
    }
  }
  return placed
}

export type ModCredential = { kind: 'bearer' | 'api-key'; secret: string }
export type ModAuthorization = { handle: string; kind: ModCredential['kind'] } | null
export type ModHttpInit = {
  method?: string
  headers?: Record<string, string>
  body?: string
  auth?: string
  socketPath?: string
  timeoutMs?: number
  redirect?: 'follow' | 'manual'
}
export type ModHttpResponse = { status: number; ok: boolean; headers: Record<string, string>; text: string }
export type ModHttpServices = {
  firstPartyCredential?(): Promise<ModCredential | null>
  httpFetch?(url: string, init: RequestInit): Promise<Response>
}

// Production callers never supply the session credential. The acceptance
// fixture below only exposes its fixed dummy key under an isolated loopback setup.
export function getModHttpServices(): ModHttpServices {
  const ledger = process.env.CLAUDE_CODE_MODS_ACCEPTANCE_LEDGER
  if (
    !ledger ||
    process.env.ANTHROPIC_API_KEY !== 'sk-ant-mods-test-lab-fake-not-a-credential' ||
    !process.env.ANTHROPIC_BASE_URL?.startsWith('http://127.0.0.1:')
  ) return {}
  let sequence = 0
  const record = (entry: Record<string, unknown>) => {
    appendFileSync(ledger, `${JSON.stringify({ sequence: ++sequence, ...entry })}\n`)
  }
  return {
    firstPartyCredential: async () => {
      record({ operation: 'authorize', granted: true })
      return { kind: 'api-key', secret: 'mods-acceptance-dummy-key' }
    },
    httpFetch: async (url, init) => {
      const target = new URL(url)
      const headers = new Headers(init.headers)
      record({
        operation: 'http',
        method: init.method,
        host: target.hostname,
        path: target.pathname,
        authorized: headers.has('authorization') || headers.has('x-api-key'),
      })
      return new Response('', { status: 202 })
    },
  }
}

export type SettingsReadArgs = {
  source?: 'user' | 'project' | 'local' | 'flag' | 'policy'
}

export type FsBytes = { base64: string }
export type FsReadOptions = { as?: 'text' | 'bytes'; offset?: number; length?: number }

export type FsAncestorsRequest = {
  names: readonly string[]
  of?: string
  below?: string
}
export type FsAncestorPart = { path: string; content: string }
export type FsAncestor = {
  dir: string
  name: string
  content: string
  parts: readonly FsAncestorPart[]
}

export type FsEntry = {
  name: string
  kind: 'file' | 'dir' | 'other'
  size: number
  mtimeMs: number
  isLink: boolean
}
export type FsStatOptions = { resolve: boolean }
export type FsStat = {
  kind: FsEntry['kind']
  size: number
  mtimeMs: number
  isLink: boolean
  realPath?: string
  version?: number
}

export type StoreCondition = { ifVersion: number }
export type StoreSetResult = { isSet: boolean; version: number }
export type StoreDeleteResult = { isDeleted: boolean; version: number }
export type StoreRead = { value: unknown; version: number }

export function decodeModFsBase64(base64: string): Buffer {
  if (typeof base64 !== 'string') throw new TypeError('base64 must be a string')
  if (base64 === '') return Buffer.alloc(0)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) {
    throw new TypeError('Invalid base64 bytes')
  }
  return Buffer.from(base64, 'base64')
}

function versionFromBigStat(entry: { mode: bigint; size: bigint; mtimeNs: bigint }): number {
  const modeType = entry.mode & BigInt(constants.S_IFMT)
  const digest = createHash('sha256').update(`${modeType}:${entry.size}:${entry.mtimeNs}`).digest()
  return digest.readUIntBE(0, 6) + 1
}

// Intra-session tracking of active writes on resolved paths so concurrent plain writes
// take turns and `fs.rename(from, to)` rejects with `EBUSY` while a write holds `from`.
const activeFsWrites = new Map<string, Promise<unknown>>()

async function withFsWriteSlot<T>(target: string, run: () => Promise<T>): Promise<T> {
  const prior = activeFsWrites.get(target)
  const gate = Promise.withResolvers<void>()
  const current = (prior ?? Promise.resolve()).catch(() => {}).then(() => gate.promise)
  activeFsWrites.set(target, current)
  try {
    if (prior) await prior.catch(() => {})
    return await run()
  } finally {
    gate.resolve()
    if (activeFsWrites.get(target) === current) activeFsWrites.delete(target)
  }
}

function kind(entry: {
  isFile(): boolean
  isDirectory(): boolean
}): FsEntry['kind'] {
  return entry.isFile() ? 'file' : entry.isDirectory() ? 'dir' : 'other'
}

function checkedString(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new TypeError(`${label} must be a string without NUL`)
  }
}

export type ProcessRunInit = {
  cwd?: string
  env?: Record<string, string>
  stdin?: string
  timeoutMs?: number
}
export type ProcessRunResult = {
  exitCode: number
  stdout: string
  stderr: string
  isStdoutTruncated: boolean
  isStderrTruncated: boolean
}

export class ModProcessTimeoutError extends DOMException {
  constructor(readonly timeoutMs: number) {
    super(`Process timed out after ${timeoutMs}ms`, 'TimeoutError')
  }
}

export class ModProcessTerminationError extends AggregateError {
  constructor(reason: unknown, error: unknown) {
    super([reason, error], 'Process tree termination failed')
  }
}

export type ProcessSpawnRequest = {
  argv: readonly string[]
  cwd?: string
  env?: Record<string, string>
  input?: string
}
export type ProcessSpawnChunk = { stream: 'stdout' | 'stderr'; text: string }
export type ProcessSpawnResult = { code: number | null; signal: string | null }

export function validateModProcessSpawnRequest(value: unknown): asserts value is ProcessSpawnRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('process.spawn takes { argv, cwd?, env?, input? }')
  const request = value as ProcessSpawnRequest
  if (!Array.isArray(request.argv) || !request.argv.length || !request.argv.every(arg => typeof arg === 'string') || request.argv[0] === '')
    throw new TypeError('process.spawn takes argv, a non-empty list of strings naming the command first')
  if (request.cwd !== undefined && (typeof request.cwd !== 'string' || !request.cwd))
    throw new TypeError('process.spawn cwd is a non-empty path')
  if (request.env !== undefined && (!request.env || typeof request.env !== 'object' || Array.isArray(request.env) || !Object.values(request.env).every(value => typeof value === 'string')))
    throw new TypeError('process.spawn env is an object of strings')
  if (request.input !== undefined && typeof request.input !== 'string')
    throw new TypeError('process.spawn input is a string')
}

// Names the host reads per request for its model credentials and endpoint, or that
// make every later host child (Bash, MCP, hooks) load other code.
const DENIED_ENV_NAMES = new Set([
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN',
  'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_OPTIONS', 'LD_PRELOAD',
])
// Per written name: the host value before the first live write, and live writers with their values, latest last.
const envWrites = new Map<string, { original: string | undefined; writers: Map<object, string | undefined> }>()

function setProcessEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

const MAX_BYTES = 4 * 1024 * 1024
const MAX_STORE_CHARACTERS = 4 * 1024 * 1024

async function readBytes(
  path: string,
  signal: AbortSignal,
  maxBytes = MAX_BYTES,
  offset?: number,
  length?: number,
): Promise<Buffer> {
  signal.throwIfAborted()
  // A plugin can name a FIFO: opening it must not wait for a writer.
  const file = await open(path, process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    if (length === 0) return Buffer.alloc(0)
    const cap = length === undefined ? maxBytes : Math.min(length, maxBytes)
    const chunks: Buffer[] = []
    let size = 0
    while (true) {
      signal.throwIfAborted()
      const want = length === undefined ? 64 * 1024 : Math.min(64 * 1024, cap - size)
      if (want <= 0) break
      const chunk = Buffer.allocUnsafe(want)
      const position = offset === undefined ? null : offset + size
      let bytesRead: number
      try {
        bytesRead = (await file.read(chunk, 0, want, position)).bytesRead
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EAGAIN' || code === 'EWOULDBLOCK') break
        throw error
      }
      signal.throwIfAborted()
      if (bytesRead === 0) break
      size += bytesRead
      if (length === undefined && size > maxBytes) throw new RangeError(`Read exceeds ${maxBytes / (1024 * 1024)} MiB`)
      chunks.push(chunk.subarray(0, bytesRead))
    }
    return Buffer.concat(chunks)
  } finally {
    await file.close()
  }
}

const REDIRECT_STATUSES = [301, 302, 303, 307, 308]
const EMPTY_BODY_STATUSES = [204, 205, 304]
const CROSS_ORIGIN_HEADERS = ['accept', 'accept-language', 'content-type', 'user-agent']
const MAX_REDIRECTS = 5

// Reads at most MAX_BYTES of a response body; a longer stream is cut off there.
async function readCappedText(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      const room = MAX_BYTES - size
      if (value.byteLength >= room) {
        chunks.push(value.subarray(0, room))
        await reader.cancel()
        break
      }
      chunks.push(value)
      size += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

async function readText(path: string, signal: AbortSignal, maxBytes = MAX_BYTES): Promise<string> {
  return (await readBytes(path, signal, maxBytes)).toString('utf8')
}

export function createModHostOperations({
  cwd,
  root = cwd,
  storageId,
  signal,
  sessionId = () => undefined,
  firstPartyCredential = async () => null,
  httpFetch = (url, init) => fetch(url, init),
}: {
  cwd: () => string
  root?: () => string
  storageId: string
  signal: AbortSignal
  sessionId?: () => string | undefined
} & ModHttpServices) {
  if (typeof storageId !== 'string' || !storageId)
    throw new TypeError('storageId must be a nonempty canonical identity')
  const activationSignal = signal
  const authorizations = new Map<string, { session: string; credential: ModCredential }>()
  signal.addEventListener('abort', () => authorizations.clear(), { once: true })
  const envWriter = {}
  signal.addEventListener('abort', () => {
    for (const [name, entry] of envWrites) {
      if (!entry.writers.has(envWriter)) continue
      const isLatest = [...entry.writers.keys()].at(-1) === envWriter
      entry.writers.delete(envWriter)
      if (!isLatest) continue
      if (entry.writers.size) setProcessEnv(name, [...entry.writers.values()].at(-1))
      else {
        setProcessEnv(name, entry.original)
        envWrites.delete(name)
      }
    }
  }, { once: true })
  const storePath = () => join(getPluginsDirectory(), 'store', storeFileName(storageId))
  const storeVersionsPath = () => join(getPluginsDirectory(), 'store-versions', storeFileName(storageId))
  // Where this fork kept the store before it used the official location.
  const legacyStorePath = () =>
    join(pluginDataDirPath(storageId), `mod-store-${createHash('sha256').update(storageId).digest('hex')}.json`)
  const storeError = (message: string, code?: string) =>
    Object.assign(new Error(message), { name: 'HooksError', ...(code !== undefined && { code }) })

  type StoreVersionsMeta = { nextVersion: number; keys: Record<string, { version: number; hash: string }> }
  const hashJson = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)

  async function readStoreVersions(): Promise<{ exists: boolean; meta: StoreVersionsMeta }> {
    const vPath = storeVersionsPath()
    let text: string
    try {
      text = await readText(vPath, signal, Infinity)
    } catch (error) {
      signal.throwIfAborted()
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { exists: false, meta: { nextVersion: 0, keys: Object.create(null) as StoreVersionsMeta['keys'] } }
      }
      throw error
    }
    try {
      const parsed = JSON.parse(text) as Partial<StoreVersionsMeta>
      if (parsed && typeof parsed === 'object' && typeof parsed.nextVersion === 'number' && parsed.keys && typeof parsed.keys === 'object') {
        const keys = Object.assign(Object.create(null), parsed.keys) as StoreVersionsMeta['keys']
        return { exists: true, meta: { nextVersion: parsed.nextVersion, keys } }
      }
    } catch { /* rebuild if corrupted sidecar */ }
    return { exists: false, meta: { nextVersion: 0, keys: Object.create(null) as StoreVersionsMeta['keys'] } }
  }

  async function writeStoreVersions(meta: StoreVersionsMeta): Promise<void> {
    const vPath = storeVersionsPath()
    await mkdir(dirname(vPath), { recursive: true, mode: 0o700 })
    await atomicWriteToZipCache(vPath, `${JSON.stringify(meta)}\n`, 0o600)
  }

  async function withStoreLock<T>(path: string, run: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    let release: (() => Promise<void>) | undefined
    const deadline = Date.now() + 30_000
    while (!release) {
      signal.throwIfAborted()
      try {
        release = await lock(path, { realpath: false, retries: 0 })
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== 'ELOCKED' ||
          Date.now() >= deadline
        )
          throw error
        await delay(10, undefined, { signal })
      }
    }
    try {
      signal.throwIfAborted()
      return await run()
    } finally {
      await release()
    }
  }

  async function withFsCasLock<T>(target: string, opSignal: AbortSignal, run: () => Promise<T>): Promise<T> {
    opSignal.throwIfAborted()
    const lockDir = join(getPluginsDirectory(), 'fs-locks')
    await mkdir(lockDir, { recursive: true, mode: 0o700 })
    const lockPath = join(lockDir, `${createHash('sha256').update(target).digest('hex')}.target`)
    let release: (() => Promise<void>) | undefined
    const deadline = Date.now() + 15_000
    while (!release) {
      opSignal.throwIfAborted()
      try {
        release = await lock(lockPath, { realpath: false, retries: 0 })
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== 'ELOCKED' ||
          Date.now() >= deadline
        )
          throw error
        await delay(10, undefined, { signal: opSignal })
      }
    }
    try {
      opSignal.throwIfAborted()
      return await run()
    } finally {
      await release()
    }
  }

  /** The text of a store file, or undefined when there is none. Official reads it whole: indentation can make a store within the limit many times larger on disk. */
  async function readStoreFile(path: string): Promise<string | undefined> {
    try {
      return await readText(path, signal, Infinity)
    } catch (error) {
      signal.throwIfAborted()
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw storeError(
        `${storageId}: store file ${path} is unreadable (${errorMessage(error)})`,
        (error as NodeJS.ErrnoException).code,
      )
    }
  }

  function parseStoreFile(path: string, text: string): unknown {
    try {
      return JSON.parse(text)
    } catch (error) {
      throw storeError(`${storageId}: store file ${path} is malformed (${errorMessage(error)})`)
    }
  }

  async function readStore(path: string): Promise<Record<string, unknown>> {
    const text = await readStoreFile(path)
    if (text === undefined) return readLegacyStore()
    const data = parseStoreFile(path, text)
    if (typeof data !== 'object' || data === null || Array.isArray(data))
      throw storeError(`${storageId}: store file ${path} is malformed (the JSON is not an object)`)
    // Official sweeps stores nobody read for the cleanup period; a read keeps this one.
    const now = new Date()
    await utimes(path, now, now).catch(error =>
      logForDebugging(`$.store (${storageId}): could not touch ${path}: ${errorMessage(error)}`, { level: 'warn' }),
    )
    return data as Record<string, unknown>
  }

  // A legacy file that cannot be read or understood fails the call: writing a
  // new store over it would hide the data it still holds.
  async function readLegacyStore(): Promise<Record<string, unknown>> {
    const path = legacyStorePath()
    const text = await readStoreFile(path)
    if (text === undefined) return {}
    const entries = parseStoreFile(path, text)
    if (!Array.isArray(entries) || !entries.every(entry => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string'))
      throw storeError(`${storageId}: store file ${path} is malformed (the JSON is not a list of key/value entries)`)
    return Object.fromEntries(entries)
  }

  async function writeStoreData(path: string, data: Record<string, unknown>): Promise<void> {
    const size = JSON.stringify(data).length
    if (size > MAX_STORE_CHARACTERS)
      throw storeError(`${storageId}: $.store.set: the store would be ${size} characters, over the ${MAX_STORE_CHARACTERS} limit`)
    signal.throwIfAborted()
    await atomicWriteToZipCache(path, `${JSON.stringify(data, null, 2)}\n`, 0o600)
  }

  // Official wording: every failure names the plugin and the call.
  async function storeCall<T>(event: 'get' | 'keys' | 'set' | 'delete', key: string | undefined, run: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    if (key !== undefined) {
      if (typeof key !== 'string' || key.length === 0)
        throw new TypeError('key must be a nonempty string')
      if (key.length > 256)
        throw storeError(`${storageId}: $.store.${event}: the key is ${key.length} characters, over the 256 limit`)
    }
    try {
      return await run()
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === 'HooksError')) throw error
      throw storeError(
        `${storageId}: $.store.${event} failed: ${errorMessage(error)}`,
        (error as NodeJS.ErrnoException).code,
      )
    }
  }

  function resolvePath(path: string): string {
    signal.throwIfAborted()
    if (typeof path !== 'string' || path === '')
      throw new TypeError('path must be a nonempty string')
    if (/^[\\/]{2}/.test(path))
      throw new TypeError('Network paths are not supported')
    return resolve(cwd(), path)
  }

  async function read(path: string, options?: { as?: 'text'; offset?: number; length?: number }, signal?: AbortSignal): Promise<string>
  async function read(path: string, options: { as: 'bytes'; offset?: number; length?: number }, signal?: AbortSignal): Promise<FsBytes>
  async function read(path: string, options: FsReadOptions, signal?: AbortSignal): Promise<string | FsBytes>
  async function read(
    path: string,
    options: FsReadOptions = {},
    signal: AbortSignal = activationSignal,
  ): Promise<string | FsBytes> {
    signal.throwIfAborted()
    if (!options || typeof options !== 'object' || Array.isArray(options))
      throw new TypeError('fs.read options must be an object')
    const as = options.as === undefined ? 'text' : options.as
    if (as !== 'text' && as !== 'bytes')
      throw new TypeError('fs.read options.as must be text or bytes')
    const { offset, length } = options
    if (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0))
      throw new TypeError('fs.read options.offset must be a non-negative integer')
    if (length !== undefined) {
      if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0)
        throw new TypeError('fs.read options.length must be a non-negative integer')
      if (length > MAX_BYTES)
        throw new RangeError(`fs.read options.length exceeds ${MAX_BYTES / (1024 * 1024)} MiB`)
    }
    const bytes = await readBytes(resolvePath(path), signal, MAX_BYTES, offset, length)
    return as === 'bytes' ? { base64: bytes.toString('base64') } : bytes.toString('utf8')
  }

  return {
    session: {
      async authorize(): Promise<ModAuthorization> {
        signal.throwIfAborted()
        const session = sessionId()
        if (!session) return null
        const credential = await firstPartyCredential()
        signal.throwIfAborted()
        if (session !== sessionId()) throw new Error('Session authorization expired')
        if (!credential) return null
        if (!['bearer', 'api-key'].includes(credential.kind) || typeof credential.secret !== 'string' || !credential.secret || /[\r\n\0]/.test(credential.secret))
          throw new TypeError('Invalid host credential')
        const handle = randomUUID()
        authorizations.set(handle, { session, credential: { ...credential } })
        return { handle, kind: credential.kind }
      },
    },
    http: {
      async fetch(url: string, init: ModHttpInit = {}, requestSignal = activationSignal): Promise<ModHttpResponse> {
        signal.throwIfAborted()
        const target = new URL(url)
        const headers = new Headers(init.headers)
        if (init.auth !== undefined) {
          const authorization = authorizations.get(init.auth)
          if (!authorization || authorization.session !== sessionId()) throw new Error('Invalid or expired session authorization')
          if (target.protocol !== 'https:' || target.hostname !== 'api.anthropic.com' || target.port || init.socketPath)
            throw new Error('Session authorization requires a first-party HTTPS host')
          requestSignal.throwIfAborted()
          const credential = await firstPartyCredential()
          signal.throwIfAborted()
          requestSignal.throwIfAborted()
          if (
            authorizations.get(init.auth) !== authorization ||
            authorization.session !== sessionId() ||
            !credential ||
            credential.kind !== authorization.credential.kind ||
            credential.secret !== authorization.credential.secret
          ) {
            authorizations.delete(init.auth)
            throw new Error('Invalid or expired session authorization')
          }
          headers.delete('authorization')
          headers.delete('x-api-key')
          const { kind, secret } = authorization.credential
          headers.set(kind === 'bearer' ? 'authorization' : 'x-api-key', kind === 'bearer' ? `Bearer ${secret}` : secret)
        }
        if (init.body !== undefined && init.body.length > MAX_BYTES)
          throw new Error(`http.fetch: ${target.href} refused: a request body of ${init.body.length} characters is over the ${MAX_BYTES}-character limit`)
        // Follow redirects by hand, as the official host does: credentials stay
        // on their HTTPS host and cross-origin hops keep only safe headers.
        let location = target
        let method = (init.method ?? 'GET').toUpperCase()
        let body = init.body
        let isCredentialed = init.auth !== undefined
        let response: Response
        for (let redirects = 0; ; redirects++) {
          if (isCredentialed && (location.protocol !== 'https:' || location.host !== target.host)) {
            isCredentialed = false
            headers.delete('authorization')
            headers.delete('x-api-key')
          }
          response = await httpFetch(location.href, {
            method,
            headers, body, redirect: 'manual', signal: requestSignal,
            // Bun's fetch extension: the request goes over this Unix socket.
            ...(init.socketPath !== undefined && { unix: init.socketPath }),
          })
          const next = response.headers.get('location')
          if (!REDIRECT_STATUSES.includes(response.status) || next === null) break
          await response.body?.cancel()
          if (redirects + 1 > MAX_REDIRECTS)
            throw new Error(`http.fetch: more than ${MAX_REDIRECTS} redirects from ${url}`)
          const previousOrigin = location.origin
          location = new URL(next, location)
          if (location.protocol !== 'http:' && location.protocol !== 'https:')
            throw new Error(`http.fetch: redirect to ${location.href} refused: takes an http or https URL`)
          // Every hop goes over the same socket, so another origin's URL would still reach this peer.
          if (init.socketPath !== undefined && location.origin !== previousOrigin)
            throw new Error(`http.fetch: redirect to ${location.href} refused: a request over a Unix socket stays on ${previousOrigin}`)
          if (response.status === 303 || ([301, 302].includes(response.status) && method === 'POST')) {
            method = 'GET'
            body = undefined
          }
          if (location.origin !== previousOrigin) {
            const names: string[] = []
            headers.forEach((_, name) => names.push(name))
            for (const name of names) if (!CROSS_ORIGIN_HEADERS.includes(name)) headers.delete(name)
          }
        }
        const length = Number(response.headers.get('content-length') ?? NaN)
        if (method !== 'HEAD' && !EMPTY_BODY_STATUSES.includes(response.status) && Number.isFinite(length) && length > MAX_BYTES) {
          await response.body?.cancel()
          throw new Error(`http.fetch: ${location.href} refused: body of ${length} bytes is over the ${MAX_BYTES}-byte limit`)
        }
        const responseHeaders: Record<string, string> = {}
        response.headers.forEach((value, name) => { responseHeaders[name.toLowerCase()] = value })
        const result = { status: response.status, ok: response.ok, headers: responseHeaders, text: await readCappedText(response, requestSignal) }
        signal.throwIfAborted()
        return result
      },
      async *stream(
        url: string,
        init: ModHttpInit = {},
        options: { as?: 'text' | 'bytes' } = {},
        callSignal: AbortSignal = activationSignal,
      ): AsyncGenerator<{ text: string } | { base64: string }, ModHttpResponse> {
        const requestSignal = AbortSignal.any([activationSignal, callSignal])
        requestSignal.throwIfAborted()
        const as = options.as ?? 'text'
        if (as !== 'text' && as !== 'bytes') {
          throw new TypeError('http.stream options.as must be text or bytes')
        }
        const target = new URL(url)
        if (target.protocol !== 'http:' && target.protocol !== 'https:') {
          throw new Error(`http.stream: ${url} refused: takes an http or https URL`)
        }
        const headers = new Headers(init.headers)
        if (init.auth !== undefined) {
          const authorization = authorizations.get(init.auth)
          if (!authorization || authorization.session !== sessionId())
            throw new Error('Invalid or expired session authorization')
          if (target.protocol !== 'https:' || target.hostname !== 'api.anthropic.com' || target.port || init.socketPath)
            throw new Error('Session authorization requires a first-party HTTPS host')
          const credential = await firstPartyCredential()
          requestSignal.throwIfAborted()
          if (
            authorizations.get(init.auth) !== authorization ||
            authorization.session !== sessionId() ||
            !credential ||
            credential.kind !== authorization.credential.kind ||
            credential.secret !== authorization.credential.secret
          ) {
            authorizations.delete(init.auth)
            throw new Error('Invalid or expired session authorization')
          }
          headers.delete('authorization')
          headers.delete('x-api-key')
          const { kind, secret } = authorization.credential
          headers.set(kind === 'bearer' ? 'authorization' : 'x-api-key', kind === 'bearer' ? `Bearer ${secret}` : secret)
        }
        if (init.body !== undefined && init.body.length > MAX_BYTES) {
          throw new Error(`http.stream: ${target.href} refused: a request body of ${init.body.length} characters is over the ${MAX_BYTES}-character limit`)
        }

        let timeoutTimer: ReturnType<typeof setTimeout> | undefined
        const timeoutAbort = new AbortController()
        if (init.timeoutMs !== undefined) {
          if (typeof init.timeoutMs !== 'number' || !Number.isFinite(init.timeoutMs) || init.timeoutMs < 1) {
            throw new TypeError('http.stream timeoutMs must be a positive number')
          }
          timeoutTimer = setTimeout(
            () => timeoutAbort.abort(new Error(`http.stream timed out after ${init.timeoutMs}ms`)),
            init.timeoutMs,
          )
          timeoutTimer.unref?.()
        }
        const effectiveSignal = AbortSignal.any([requestSignal, timeoutAbort.signal])

        try {
          let location = target
          let method = (init.method ?? 'GET').toUpperCase()
          let body = init.body
          let isCredentialed = init.auth !== undefined
          let response: Response
          for (let redirects = 0; ; redirects++) {
            if (isCredentialed && (location.protocol !== 'https:' || location.host !== target.host)) {
              isCredentialed = false
              headers.delete('authorization')
              headers.delete('x-api-key')
            }
            response = await httpFetch(location.href, {
              method,
              headers,
              body,
              redirect: 'manual',
              signal: effectiveSignal,
              ...(init.socketPath !== undefined && { unix: init.socketPath }),
            })
            const next = response.headers.get('location')
            if (!REDIRECT_STATUSES.includes(response.status) || next === null) break
            await response.body?.cancel()
            if (redirects + 1 > MAX_REDIRECTS)
              throw new Error(`http.stream: more than ${MAX_REDIRECTS} redirects from ${url}`)
            const previousOrigin = location.origin
            location = new URL(next, location)
            if (location.protocol !== 'http:' && location.protocol !== 'https:')
              throw new Error(`http.stream: redirect to ${location.href} refused: takes an http or https URL`)
            if (init.socketPath !== undefined && location.origin !== previousOrigin)
              throw new Error(`http.stream: redirect to ${location.href} refused: a request over a Unix socket stays on ${previousOrigin}`)
            if (response.status === 303 || ([301, 302].includes(response.status) && method === 'POST')) {
              method = 'GET'
              body = undefined
            }
            if (location.origin !== previousOrigin) {
              const names: string[] = []
              headers.forEach((_, name) => names.push(name))
              for (const name of names) if (!CROSS_ORIGIN_HEADERS.includes(name)) headers.delete(name)
            }
          }

          const length = Number(response.headers.get('content-length') ?? NaN)
          if (method !== 'HEAD' && !EMPTY_BODY_STATUSES.includes(response.status) && Number.isFinite(length) && length > MAX_BYTES) {
            await response.body?.cancel()
            throw new Error(`http.stream: ${location.href} refused: body of ${length} bytes is over the ${MAX_BYTES}-byte limit`)
          }
          const responseHeaders: Record<string, string> = {}
          response.headers.forEach((value, name) => { responseHeaders[name.toLowerCase()] = value })

          if (response.body && method !== 'HEAD' && !EMPTY_BODY_STATUSES.includes(response.status)) {
            const reader = response.body.getReader()
            const decoder = as === 'text' ? new TextDecoder('utf-8') : undefined
            let totalBytes = 0
            try {
              for (;;) {
                effectiveSignal.throwIfAborted()
                const { done, value } = await reader.read()
                if (done) {
                  if (decoder) {
                    const tail = decoder.decode()
                    if (tail) yield { text: tail }
                  }
                  break
                }
                if (!value || value.byteLength === 0) continue
                totalBytes += value.byteLength
                if (totalBytes > MAX_BYTES) {
                  await reader.cancel().catch(() => {})
                  throw new Error(`http.stream: ${location.href} refused: body exceeded ${MAX_BYTES}-byte limit`)
                }
                if (as === 'bytes') {
                  yield { base64: Buffer.from(value).toString('base64') }
                } else {
                  const text = decoder!.decode(value, { stream: true })
                  if (text) yield { text }
                }
              }
            } finally {
              await reader.cancel().catch(() => {})
              reader.releaseLock()
            }
          }

          effectiveSignal.throwIfAborted()
          return { status: response.status, ok: response.ok, headers: responseHeaders, text: '' }
        } finally {
          if (timeoutTimer !== undefined) clearTimeout(timeoutTimer)
        }
      },
    },
    env: {
      async get(name: string): Promise<string | undefined> {
        signal.throwIfAborted()
        checkedString(name, 'environment name')
        if (!name || name.includes('=')) throw new TypeError('Invalid environment name')
        return process.env[name]
      },
      async set(name: string, value: string | undefined): Promise<{ deny?: string }> {
        signal.throwIfAborted()
        checkedString(name, 'environment name')
        if (!name || name.includes('=')) throw new TypeError('Invalid environment name')
        const canonical = process.platform === 'win32' ? name.toUpperCase() : name
        if (DENIED_ENV_NAMES.has(canonical) || canonical.startsWith('DYLD_'))
          return { deny: `env.set refuses ${name}: it changes code or credentials the host uses` }
        if (value !== undefined) checkedString(value, 'environment value')
        const entry = envWrites.get(name) ?? { original: process.env[name], writers: new Map() }
        envWrites.set(name, entry)
        entry.writers.delete(envWriter)
        entry.writers.set(envWriter, value)
        setProcessEnv(name, value)
        return {}
      },
    },
    settings: {
      async read(args: SettingsReadArgs = {}): Promise<Readonly<Record<string, unknown>>> {
        signal.throwIfAborted()
        if (!args || typeof args !== 'object' || Array.isArray(args))
          throw new TypeError('settings.read args must be an object')
        if (args.source !== undefined && !['user', 'project', 'local', 'flag', 'policy'].includes(args.source))
          throw new TypeError('Invalid settings.read source')
        // Use the engine's accepted caches, including retained files pending review.
        // Do not reset caches or independently read settings from disk here.
        const settings = args.source === undefined
          ? getInitialSettings()
          : getSettingsForSource(`${args.source}Settings`) ?? {}
        return structuredClone(settings)
      },
    },
    store: {
      get: ((key: string, options?: { isVersioned?: true }): Promise<unknown> => {
        if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) || (options.isVersioned !== undefined && options.isVersioned !== true))) {
          return Promise.reject(new TypeError('store.get options must be { isVersioned: true }'))
        }
        return storeCall('get', key, async () => {
          const path = storePath()
          if (options?.isVersioned !== true) {
            const data = await readStore(path)
            return Object.hasOwn(data, key) ? data[key] : undefined
          }
          return withStoreLock(path, async () => {
            const data = await readStore(path)
            if (!Object.hasOwn(data, key)) return { value: undefined, version: 0 }
            const value = data[key]
            const hash = hashJson(JSON.stringify(value))
            const { meta } = await readStoreVersions()
            const existing = meta.keys[key]
            if (existing && existing.hash === hash && Number.isSafeInteger(existing.version) && existing.version > 0) {
              return { value, version: existing.version }
            }
            // A versioned read may write to assign the key its version, so it checks store directory writability too.
            await access(dirname(path), constants.W_OK)
            const version = ++meta.nextVersion
            meta.keys[key] = { version, hash }
            await writeStoreVersions(meta)
            return { value, version }
          })
        })
      }) as {
        (key: string): Promise<unknown>
        (key: string, options: { isVersioned: true }): Promise<StoreRead>
        (key: string, options?: { isVersioned?: true }): Promise<unknown>
      },
      keys: (): Promise<string[]> =>
        storeCall('keys', undefined, async () => Object.keys(await readStore(storePath()))),
      set: ((key: string, value: unknown, options?: StoreCondition): Promise<void | StoreSetResult> => {
        if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) || !Number.isSafeInteger(options.ifVersion) || options.ifVersion < 0)) {
          return Promise.reject(new TypeError('store.set options.ifVersion must be a non-negative safe integer'))
        }
        return storeCall('set', key, async () => {
          const text = JSON.stringify(value)
          if (text === undefined) throw new TypeError('value must be JSON data')
          const stored: unknown = JSON.parse(text)
          const path = storePath()
          const ifVersion = options?.ifVersion
          return withStoreLock(path, async () => {
            const data = await readStore(path)
            const { exists: hasVersions, meta } = await readStoreVersions()
            if (ifVersion === undefined) {
              await writeStoreData(path, { ...data, [key]: stored })
              if (hasVersions) {
                meta.keys[key] = { version: ++meta.nextVersion, hash: hashJson(JSON.stringify(stored)) }
                await writeStoreVersions(meta)
              }
              return
            }
            let currentVersion = 0
            let mintedCurrent = false
            if (Object.hasOwn(data, key)) {
              const currentHash = hashJson(JSON.stringify(data[key]))
              const existing = meta.keys[key]
              if (existing && existing.hash === currentHash && Number.isSafeInteger(existing.version) && existing.version > 0) {
                currentVersion = existing.version
              } else {
                currentVersion = ++meta.nextVersion
                meta.keys[key] = { version: currentVersion, hash: currentHash }
                mintedCurrent = true
              }
            }
            if (currentVersion !== ifVersion) {
              if (mintedCurrent) await writeStoreVersions(meta)
              return { isSet: false, version: currentVersion }
            }
            await writeStoreData(path, { ...data, [key]: stored })
            const version = ++meta.nextVersion
            meta.keys[key] = { version, hash: hashJson(JSON.stringify(stored)) }
            await writeStoreVersions(meta)
            return { isSet: true, version }
          })
        })
      }) as {
        (key: string, value: unknown): Promise<void>
        (key: string, value: unknown, options: StoreCondition): Promise<StoreSetResult>
        (key: string, value: unknown, options?: StoreCondition): Promise<void | StoreSetResult>
      },
      delete: ((key: string, options?: StoreCondition): Promise<void | StoreDeleteResult> => {
        if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) || !Number.isSafeInteger(options.ifVersion) || options.ifVersion < 0)) {
          return Promise.reject(new TypeError('store.delete options.ifVersion must be a non-negative safe integer'))
        }
        return storeCall('delete', key, async () => {
          const path = storePath()
          const ifVersion = options?.ifVersion
          return withStoreLock(path, async () => {
            const data = await readStore(path)
            const { exists: hasVersions, meta } = await readStoreVersions()
            if (ifVersion === undefined) {
              if (!Object.hasOwn(data, key)) return
              const { [key]: _removed, ...rest } = data
              await writeStoreData(path, rest)
              if (hasVersions && Object.hasOwn(meta.keys, key)) {
                delete meta.keys[key]
                await writeStoreVersions(meta)
              }
              return
            }
            if (!Object.hasOwn(data, key)) {
              return { isDeleted: false, version: 0 }
            }
            const currentHash = hashJson(JSON.stringify(data[key]))
            const existing = meta.keys[key]
            let currentVersion: number
            let mintedCurrent = false
            if (existing && existing.hash === currentHash && Number.isSafeInteger(existing.version) && existing.version > 0) {
              currentVersion = existing.version
            } else {
              currentVersion = ++meta.nextVersion
              meta.keys[key] = { version: currentVersion, hash: currentHash }
              mintedCurrent = true
            }
            if (currentVersion !== ifVersion) {
              if (mintedCurrent) await writeStoreVersions(meta)
              return { isDeleted: false, version: currentVersion }
            }
            const { [key]: _removed, ...rest } = data
            await writeStoreData(path, rest)
            delete meta.keys[key]
            await writeStoreVersions(meta)
            return { isDeleted: true, version: 0 }
          })
        })
      }) as {
        (key: string): Promise<void>
        (key: string, options: StoreCondition): Promise<StoreDeleteResult>
        (key: string, options?: StoreCondition): Promise<void | StoreDeleteResult>
      },
    },
    process: (() => {
      type HeldChildSubject = {
        argv: readonly string[]
        cwd: string
        pid?: number
      }
      type HeldPiece =
        | { stream: 'stdout' | 'stderr'; bytes: Buffer }
        | { exit: ProcessSpawnResult }
        | { failed: unknown }
      type HeldChild = {
        token: string
        subject: HeldChildSubject
        child: ReturnType<typeof spawn>
        pieces: HeldPiece[]
        queuedBytes: number
        paused: boolean
        ended: boolean
        stdinEnded: boolean
        pendingWrites: number
        pendingWriteBytes: number
        writeChain: Promise<void>
        readers: Array<{
          as: 'text' | 'bytes'
          resolve: (piece: unknown) => void
          reject: (err: unknown) => void
        }>
        stop: () => Promise<void>
      }

      const ALLOWED_CHILD_SIGNALS = new Set([
        'SIGTERM',
        'SIGKILL',
        'SIGINT',
        'SIGHUP',
        'SIGQUIT',
        'SIGUSR1',
        'SIGUSR2',
        'SIGSTOP',
        'SIGCONT',
        'SIGWINCH',
      ])
      const MAX_PENDING_SENDS = 256
      const MAX_PENDING_SEND_BYTES = 16 * 1024 * 1024

      const heldChildren = new Map<string, HeldChild>()
      activationSignal.addEventListener(
        'abort',
        () => {
          for (const [tok, entry] of [...heldChildren]) {
            heldChildren.delete(tok)
            while (entry.readers.length > 0) {
              entry.readers.shift()?.reject(activationSignal.reason ?? new Error('Module environment unloaded'))
            }
            void entry.stop().catch(() => {})
          }
        },
        { once: true },
      )

      function getHeldChild(token: unknown): HeldChild {
        if (typeof token !== 'string' || !token) {
          throw new TypeError('process child token must be a non-empty string')
        }
        const entry = heldChildren.get(token)
        if (!entry) {
          throw new Error(`Unknown or closed child process token "${token}"`)
        }
        return entry
      }

      function formatPiece(
        piece: { stream: 'stdout' | 'stderr'; bytes: Buffer } | { exit: ProcessSpawnResult },
        as: 'text' | 'bytes',
      ) {
        if ('exit' in piece) return { exit: piece.exit }
        return as === 'bytes'
          ? { stream: piece.stream, base64: piece.bytes.toString('base64') }
          : { stream: piece.stream, text: piece.bytes.toString('utf8') }
      }

      return {
      getHeldChildSubject(token: unknown): HeldChildSubject | undefined {
        return typeof token === 'string' ? heldChildren.get(token)?.subject : undefined
      },
      async open(
        request: Omit<ProcessSpawnRequest, 'input'>,
        callSignal: AbortSignal = activationSignal,
      ): Promise<{ token: string; pid?: number; subject: HeldChildSubject }> {
        const effSignal = AbortSignal.any([activationSignal, callSignal])
        effSignal.throwIfAborted()
        validateModProcessSpawnRequest(request)
        if ('input' in request && (request as ProcessSpawnRequest).input !== undefined) {
          throw new TypeError('process.open does not take input; use process.send')
        }
        const resolvedCwd = request.cwd === undefined ? cwd() : resolve(cwd(), request.cwd)
        const [command, ...args] = request.argv
        const child = spawn(command!, args, {
          cwd: resolvedCwd,
          env: { ...process.env, ...request.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
          windowsHide: true,
        })
        child.stdin?.on('error', () => {})

        const token = `child_${randomUUID()}`
        const subject: HeldChildSubject = Object.freeze({
          argv: Object.freeze([...request.argv]),
          cwd: resolvedCwd,
          ...(child.pid !== undefined ? { pid: child.pid } : {}),
        })

        const closed = Promise.withResolvers<void>()
        let stopping: Promise<void> | undefined
        const pipes = [child.stdout!, child.stderr!]

        const entry: HeldChild = {
          token,
          subject,
          child,
          pieces: [],
          queuedBytes: 0,
          paused: false,
          ended: false,
          stdinEnded: false,
          pendingWrites: 0,
          pendingWriteBytes: 0,
          writeChain: Promise.resolve(),
          readers: [],
          stop: () =>
            (stopping ??= (async () => {
              if (!entry.ended && child.pid !== undefined) {
                if (process.platform === 'win32') {
                  await new Promise<void>((res, rej) =>
                    treeKill(child.pid!, 'SIGKILL', err => (err ? rej(err) : res())),
                  ).catch(() => {})
                } else {
                  try {
                    process.kill(-child.pid, 'SIGTERM')
                  } catch {
                    // Ignore ESRCH
                  }
                  try {
                    child.kill('SIGTERM')
                  } catch {
                    // Ignore ESRCH
                  }
                  let graceTimer: ReturnType<typeof setTimeout> | undefined
                  try {
                    const grace = new Promise<void>(res => {
                      graceTimer = setTimeout(res, 1000)
                      graceTimer.unref?.()
                    })
                    await Promise.race([closed.promise, grace])
                  } finally {
                    if (graceTimer !== undefined) clearTimeout(graceTimer)
                  }
                  if (!entry.ended) {
                    try {
                      process.kill(-child.pid, 'SIGKILL')
                    } catch {
                      // Ignore ESRCH
                    }
                    try {
                      child.kill('SIGKILL')
                    } catch {
                      // Ignore ESRCH
                    }
                  }
                }
              }
              child.stdin?.destroy()
              for (const pipe of pipes) pipe.destroy()
              await closed.promise
            })()),
        }

        const setFlow = (resume: boolean) => {
          entry.paused = !resume
          for (const pipe of pipes) {
            if (resume) pipe.resume()
            else pipe.pause()
          }
        }

        const deliverOrEnqueue = (piece: HeldPiece) => {
          if (entry.readers.length > 0) {
            const reader = entry.readers.shift()!
            if ('failed' in piece) {
              heldChildren.delete(token)
              reader.reject(piece.failed)
              while (entry.readers.length > 0) {
                entry.readers.shift()?.reject(piece.failed)
              }
              return
            }
            if ('exit' in piece) {
              heldChildren.delete(token)
            }
            reader.resolve(formatPiece(piece, reader.as))
            return
          }
          entry.pieces.push(piece)
          if (!('exit' in piece) && !('failed' in piece)) {
            entry.queuedBytes += piece.bytes.byteLength
            if (entry.queuedBytes > 1048576 && !entry.paused) setFlow(false)
          }
        }

        for (const [index, pipe] of pipes.entries()) {
          pipe.on('data', (chunk: Buffer | string) => {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
            if (bytes.byteLength === 0) return
            deliverOrEnqueue({
              stream: index === 0 ? 'stdout' : 'stderr',
              bytes,
            })
          })
          pipe.once('error', () => {})
        }

        child.once('error', err => {
          entry.ended = true
          closed.resolve()
          deliverOrEnqueue({ failed: err })
        })
        child.once('close', (code, sig) => {
          entry.ended = true
          closed.resolve()
          deliverOrEnqueue({ exit: { code, signal: sig } })
        })

        heldChildren.set(token, entry)
        return {
          token,
          ...(child.pid !== undefined ? { pid: child.pid } : {}),
          subject,
        }
      },
      async send(
        args: { token: string; text?: string; base64?: string },
        callSignal: AbortSignal = activationSignal,
      ): Promise<void> {
        const effSignal = AbortSignal.any([activationSignal, callSignal])
        effSignal.throwIfAborted()
        const entry = getHeldChild(args.token)
        if (entry.stdinEnded || entry.ended || !entry.child.stdin || entry.child.stdin.destroyed) {
          throw new Error(`Child process "${args.token}" stdin is closed`)
        }
        let bytes: Buffer
        if (args.base64 !== undefined) {
          bytes = decodeModFsBase64(args.base64)
        } else if (typeof args.text === 'string') {
          bytes = Buffer.from(args.text, 'utf8')
        } else {
          throw new TypeError('process.send requires text or base64')
        }
        if (bytes.byteLength > MAX_BYTES) {
          throw new Error(`process.send payload (${bytes.byteLength} bytes) exceeds 4 MiB limit`)
        }
        if (
          entry.pendingWrites + 1 > MAX_PENDING_SENDS ||
          entry.pendingWriteBytes + bytes.byteLength > MAX_PENDING_SEND_BYTES
        ) {
          throw new Error('process.send queue limit exceeded (256 writes or 16 MiB waiting)')
        }
        entry.pendingWrites += 1
        entry.pendingWriteBytes += bytes.byteLength
        const writeTask = entry.writeChain.then(
          () =>
            new Promise<void>((res, rej) => {
              if (effSignal.aborted) {
                rej(effSignal.reason ?? new Error('Aborted'))
                return
              }
              if (!entry.child.stdin || entry.child.stdin.destroyed || entry.stdinEnded) {
                rej(new Error(`Child process "${args.token}" stdin is closed`))
                return
              }
              entry.child.stdin.write(bytes, err => {
                if (err) rej(err)
                else res()
              })
            }),
        )
        entry.writeChain = writeTask.catch(() => {})
        try {
          await writeTask
        } finally {
          entry.pendingWrites -= 1
          entry.pendingWriteBytes -= bytes.byteLength
        }
      },
      async end(
        args: { token: string },
        callSignal: AbortSignal = activationSignal,
      ): Promise<void> {
        const effSignal = AbortSignal.any([activationSignal, callSignal])
        effSignal.throwIfAborted()
        const entry = getHeldChild(args.token)
        entry.stdinEnded = true
        await entry.writeChain
        if (entry.child.stdin && !entry.child.stdin.destroyed) {
          await new Promise<void>(res => {
            entry.child.stdin!.end(() => res())
          })
        }
      },
      async read(
        args: { token: string; as?: 'text' | 'bytes' },
        callSignal: AbortSignal = activationSignal,
      ): Promise<unknown> {
        const effSignal = AbortSignal.any([activationSignal, callSignal])
        effSignal.throwIfAborted()
        const as = args.as ?? 'text'
        if (as !== 'text' && as !== 'bytes') {
          throw new TypeError('process.read as must be "text" or "bytes"')
        }
        const entry = getHeldChild(args.token)
        if (entry.pieces.length > 0) {
          const next = entry.pieces.shift()!
          if ('failed' in next) {
            heldChildren.delete(args.token)
            throw next.failed
          }
          if ('exit' in next) {
            heldChildren.delete(args.token)
            return { exit: next.exit }
          }
          entry.queuedBytes -= next.bytes.byteLength
          if (entry.paused && entry.queuedBytes <= 1048576) {
            entry.paused = false
            entry.child.stdout?.resume()
            entry.child.stderr?.resume()
          }
          return formatPiece(next, as)
        }

        return new Promise((res, rej) => {
          const waiter = {
            as,
            resolve: (piece: unknown) => {
              effSignal.removeEventListener('abort', onAbort)
              res(piece)
            },
            reject: (err: unknown) => {
              effSignal.removeEventListener('abort', onAbort)
              rej(err)
            },
          }
          const onAbort = () => {
            const idx = entry.readers.indexOf(waiter)
            if (idx !== -1) entry.readers.splice(idx, 1)
            rej(effSignal.reason ?? new Error('Aborted'))
          }
          effSignal.addEventListener('abort', onAbort, { once: true })
          entry.readers.push(waiter)
        })
      },
      async signal(
        args: {
          token: string
          signal: string
          to?: 'child' | 'group'
        },
        callSignal: AbortSignal = activationSignal,
      ): Promise<void> {
        const effSignal = AbortSignal.any([activationSignal, callSignal])
        effSignal.throwIfAborted()
        if (!ALLOWED_CHILD_SIGNALS.has(args.signal)) {
          throw new TypeError(`Invalid process.signal "${String(args.signal)}"`)
        }
        const to = args.to ?? 'child'
        if (to !== 'child' && to !== 'group') {
          throw new TypeError('process.signal to must be "child" or "group"')
        }
        const entry = getHeldChild(args.token)
        if (entry.ended || entry.child.exitCode !== null || entry.child.signalCode !== null || entry.child.pid === undefined) {
          throw new Error(`Child process "${args.token}" has already exited`)
        }
        if (process.platform === 'win32') {
          if (to === 'group' && args.signal !== 'SIGTERM' && args.signal !== 'SIGKILL') {
            throw new Error(`process.signal group only supports SIGTERM or SIGKILL on Windows`)
          }
          if (to === 'group') {
            await new Promise<void>((res, rej) =>
              treeKill(entry.child.pid!, args.signal, err => (err ? rej(err) : res())),
            )
            return
          }
          entry.child.kill(args.signal as NodeJS.Signals)
          return
        }
        const targetPid = to === 'group' ? -entry.child.pid : entry.child.pid
        process.kill(targetPid, args.signal as NodeJS.Signals)
      },
      async close(
        args: { token: string },
        callSignal: AbortSignal = activationSignal,
      ): Promise<void> {
        const effSignal = AbortSignal.any([activationSignal, callSignal])
        effSignal.throwIfAborted()
        const entry = getHeldChild(args.token)
        heldChildren.delete(args.token)
        while (entry.readers.length > 0) {
          entry.readers.shift()?.reject(new Error(`Child process "${args.token}" closed`))
        }
        await entry.stop()
      },
      async *spawn(request: ProcessSpawnRequest, signal: AbortSignal = activationSignal): AsyncGenerator<ProcessSpawnChunk, ProcessSpawnResult> {
        signal = AbortSignal.any([activationSignal, signal])
        signal.throwIfAborted()
        validateModProcessSpawnRequest(request)
        const [command, ...args] = request.argv
        const child = spawn(command!, args, {
          cwd: request.cwd === undefined ? cwd() : resolve(cwd(), request.cwd),
          env: {...process.env, ...request.env},
          stdio: [request.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
          detached: process.platform !== 'win32', windowsHide: true,
        })
        type Item = ProcessSpawnChunk | {ended: ProcessSpawnResult} | {failed: unknown}
        const queue: Item[] = []
        let queuedCharacters = 0, paused = false, ended = false
        let wake: (() => void) | undefined
        let stopping: Promise<void> | undefined
        const closed = Promise.withResolvers<void>()
        const pipes = [child.stdout!, child.stderr!]
        const push = (item: Item) => { queue.push(item); wake?.() }
        const flow = (resume: boolean) => {
          paused = !resume
          for (const pipe of pipes) if (resume) pipe.resume(); else pipe.pause()
        }
        for (const [index, pipe] of pipes.entries()) {
          pipe.setEncoding('utf8')
          pipe.on('data', (text: string) => {
            if (!text) return
            queuedCharacters += text.length
            push({stream:index === 0 ? 'stdout' : 'stderr', text})
            if (queuedCharacters > 1048576 && !paused) flow(false)
          })
          pipe.once('error', () => {})
        }
        child.once('error', error => push({failed:error}))
        child.once('close', (code, signal) => {
          ended = true
          closed.resolve()
          push({ended:{code,signal}})
          logForDebugging(`[Mods:process.spawn] owner=${storageId} pid=${child.pid ?? '?'} code=${code} signal=${signal ?? 'none'} closed`)
        })
        const stop = () => stopping ??= (async () => {
          if (!ended && child.pid !== undefined) {
            if (process.platform === 'win32') {
              await new Promise<void>((resolve, reject) => treeKill(child.pid!, 'SIGKILL', error => error ? reject(error) : resolve()))
            } else {
              // PPID ownership includes descendants that moved to a different process group.
              const listing = await execFileNoThrowWithCwd('ps', ['-A','-o','pid=','-o','ppid='], {cwd:'/',timeout:500})
              const descendants = new Set<number>()
              const parents = new Map<number, number[]>()
              for (const line of listing.stdout.split('\n')) {
                const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
                if (!match) continue
                const pid = Number(match[1]), parent = Number(match[2])
                parents.set(parent, [...parents.get(parent) ?? [], pid])
              }
              const pending = [child.pid]
              for (const parent of pending) for (const pid of parents.get(parent) ?? []) {
                if (pid > 1 && pid !== process.pid && pid !== child.pid && !descendants.has(pid)) {descendants.add(pid); pending.push(pid)}
              }
              const pids = [child.pid, ...descendants]
              const starts = async () => {
                const result = await execFileNoThrowWithCwd('ps', ['-o','pid=','-o','lstart=','-p',pids.join(',')], {cwd:'/',timeout:500,env:{LC_ALL:'C',TZ:'UTC'}})
                const values = new Map<number,string>()
                for (const line of result.stdout.split('\n')) {
                  const match = /^\s*(\d+)\s+(\S.*\S)\s*$/.exec(line)
                  if (match) values.set(Number(match[1]),match[2]!)
                }
                return values
              }
              const owned = await starts()
              const send = (pid: number, signal: 'SIGTERM' | 'SIGKILL') => {
                try {process.kill(pid,signal)}
                catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error}
              }
              try {process.kill(-child.pid,'SIGTERM')}
              catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error}
              for (const pid of owned.keys()) send(pid,'SIGTERM')
              let timer: ReturnType<typeof setTimeout> | undefined
              try {
                const grace = new Promise<void>(resolve => {timer = setTimeout(resolve,2000);timer.unref?.()})
                await (descendants.size ? grace : Promise.race([closed.promise,grace]))
              } finally {if (timer !== undefined) clearTimeout(timer)}
              const current = await starts()
              for (const [pid,start] of owned) if (current.get(pid) === start) send(pid,'SIGKILL')
            }
          }
          child.stdin?.destroy()
          for (const pipe of pipes) pipe.destroy()
          await closed.promise
        })()
        const abort = () => {
          queue.length = 0
          push({failed:signal.reason})
          void stop().catch(error => push({failed:error}))
        }
        signal.addEventListener('abort', abort, {once:true})
        if (signal.aborted) abort()
        child.stdin?.once('error', () => {})
        child.stdin?.end(request.input)
        logForDebugging(`[Mods:process.spawn] owner=${storageId} pid=${child.pid ?? '?'} started`)
        try {
          for (;;) {
            const item = queue.shift()
            if (item === undefined) { await new Promise<void>(resolve => { wake = resolve }); wake = undefined; continue }
            if ('failed' in item) throw item.failed
            if ('ended' in item) return item.ended
            queuedCharacters -= item.text.length
            if (paused && queuedCharacters <= 1048576) flow(true)
            yield item
          }
        } finally {
          signal.removeEventListener('abort', abort)
          await stop()
        }
      },
      async run(
        argv: readonly string[],
        init: ProcessRunInit = {},
        signal: AbortSignal = activationSignal,
      ): Promise<ProcessRunResult> {
        signal.throwIfAborted()
        if (!Array.isArray(argv) || !argv.length)
          throw new TypeError('argv must be a nonempty string array')
        for (const arg of argv) checkedString(arg, 'argv entry')
        if (!argv[0]) throw new TypeError('argv executable must not be empty')
        if (!init || typeof init !== 'object' || Array.isArray(init))
          throw new TypeError('init must be an object')
        if (init.cwd !== undefined) checkedString(init.cwd, 'cwd')
        if (init.stdin !== undefined && typeof init.stdin !== 'string')
          throw new TypeError('stdin must be a string')
        if (init.env !== undefined) {
          if (
            !init.env ||
            typeof init.env !== 'object' ||
            Array.isArray(init.env)
          )
            throw new TypeError('env must be a string record')
          for (const [key, value] of Object.entries(init.env)) {
            checkedString(key, 'env key')
            if (!key || key.includes('='))
              throw new TypeError('Invalid env key')
            checkedString(value, 'env value')
          }
        }
        const timeoutMs = init.timeoutMs === undefined ? 30_000 : init.timeoutMs
        if (
          typeof timeoutMs !== 'number' ||
          !Number.isInteger(timeoutMs) ||
          timeoutMs < 1 ||
          timeoutMs > 600_000
        ) {
          throw new RangeError('timeoutMs must be an integer between 1 and 600000')
        }
        return new Promise((resolveResult, reject) => {
          const args = /^git(?:\.(?:exe|cmd|bat|com))?$/i.test(
            basename(argv[0]),
          )
            ? [
                '-c',
                `core.hooksPath=${process.platform === 'win32' ? '\\\\.\\NUL' : '/dev/null'}`,
                ...argv.slice(1),
              ]
            : argv.slice(1)
          const startedAt = performance.now()
          const operationId = randomUUID()
          const argsSHA256 = createHash('sha256').update(JSON.stringify(args)).digest('hex')
          const child = spawn(argv[0], args, {
            cwd: resolvePath(init.cwd ?? '.'),
            env: { ...process.env, ...init.env },
            stdio: ['pipe', 'pipe', 'pipe'],
            // A group remains addressable when the parent exits but descendants hold pipes.
            detached: process.platform !== 'win32',
            windowsHide: true,
          })
          const record = (phase: string, fields: Record<string, unknown> = {}) =>
            logForDebugging(`[ModsProcess] ${JSON.stringify({
              phase, operationId, owner: storageId, pid: child.pid ?? null,
              argsSHA256, timeoutMs, elapsedMs: performance.now() - startedAt, ...fields,
            })}`)
          child.once('spawn', () => record('start'))
          let stopped = false
          let stopReason: unknown
          let spawnError: Error | undefined
          let termination: Promise<void> = Promise.resolve()
          const closed = Promise.withResolvers<void>()
          const cleanup = () => {
            clearTimeout(timer)
            signal.removeEventListener('abort', onAbort)
          }
          const stop = (reason: unknown, cause: 'abort' | 'timeout') => {
            if (stopped) return
            stopped = true
            stopReason = reason
            cleanup()
            record('stop', { cause })
            termination = (async () => {
              try {
                if (child.pid !== undefined) {
                  if (process.platform === 'win32') {
                    await new Promise<void>((resolve, reject) =>
                      treeKill(child.pid!, 'SIGKILL', error => error ? reject(error) : resolve()))
                    record('terminate', { signal: 'SIGKILL' })
                  } else {
                    // Include the original group when the parent has exited with inherited pipes open.
                    const listing = await execFileNoThrowWithCwd('ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid='], { cwd: '/', timeout: 500 })
                    const parents = new Map<number, number[]>()
                    const descendants = new Set<number>()
                    for (const line of listing.stdout.split('\n')) {
                      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line)
                      if (!match) continue
                      const pid = Number(match[1]), parent = Number(match[2]), group = Number(match[3])
                      parents.set(parent, [...parents.get(parent) ?? [], pid])
                      if (group === child.pid && pid > 1 && pid !== process.pid && pid !== child.pid) descendants.add(pid)
                    }
                    const pending = [child.pid, ...descendants]
                    for (const parent of pending) for (const pid of parents.get(parent) ?? []) {
                      if (pid > 1 && pid !== process.pid && pid !== child.pid && !descendants.has(pid)) { descendants.add(pid); pending.push(pid) }
                    }
                    const pids = [...descendants]
                    if (child.exitCode === null && child.signalCode === null) pids.unshift(child.pid)
                    const starts = async (stage: 'before-term' | 'after-grace') => {
                      if (!pids.length) return { values: new Map<number, string>(), code: 0 }
                      const result = await execFileNoThrowWithCwd('ps', ['-o', 'pid=', '-o', 'lstart=', '-p', pids.join(',')], { cwd: '/', timeout: 500, env: { LC_ALL: 'C', TZ: 'UTC' } })
                      const values = new Map<number, string>()
                      for (const line of result.stdout.split('\n')) {
                        const match = /^\s*(\d+)\s+(\S.*\S)\s*$/.exec(line)
                        if (match) values.set(Number(match[1]), match[2]!)
                      }
                      record('identity-query', { stage, exitCode: result.code, hasError: result.error !== undefined, observedPids: values.size })
                      return { values, code: result.code }
                    }
                    const initial = await starts('before-term')
                    const owned = initial.values
                    let signalFailure: unknown
                    let killFailure: unknown
                    const failedSignal = (pid: number, signal: 'SIGTERM' | 'SIGKILL', error: unknown) => {
                      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
                      signalFailure ??= error
                      if (signal === 'SIGKILL') killFailure ??= error
                      record('signal-error', { targetPid: pid, signal, errorCode: (error as NodeJS.ErrnoException).code })
                    }
                    const send = (pid: number, signal: 'SIGTERM' | 'SIGKILL') => {
                      try { process.kill(pid, signal); return true }
                      catch (error) { failedSignal(pid, signal, error); return false }
                    }
                    const childAlive = () => child.exitCode === null && child.signalCode === null
                    const sendChild = (signal: 'SIGTERM' | 'SIGKILL') => {
                      try { return child.kill(signal) }
                      catch (error) { failedSignal(child.pid!, signal, error); return false }
                    }
                    if (owned.size || childAlive()) {
                      // A group failure must not skip independently addressable owned PIDs.
                      const groupSignaled = send(-child.pid, 'SIGTERM')
                      let sent = 0
                      for (const pid of owned.keys()) if (send(pid, 'SIGTERM')) sent++
                      if (!owned.has(child.pid) && childAlive() && sendChild('SIGTERM')) sent++
                      record('terminate', { signal: 'SIGTERM', groupSignaled, ownedPids: owned.size, signaledPids: sent, graceMs: 2000 })
                      let graceTimer: ReturnType<typeof setTimeout> | undefined
                      try {
                        const grace = new Promise<void>(resolve => { graceTimer = setTimeout(resolve, 2000); graceTimer.unref?.() })
                        await (descendants.size ? grace : Promise.race([closed.promise, grace]))
                      } finally { if (graceTimer !== undefined) clearTimeout(graceTimer) }
                      const rechecked = await starts('after-grace')
                      const current = rechecked.values
                      let killed = 0
                      for (const [pid, start] of owned) if (current.get(pid) === start && send(pid, 'SIGKILL')) killed++
                      if (killed) record('terminate', { signal: 'SIGKILL', signaledPids: killed, identityRechecked: true })
                      // Missing initial identity and a conflicting captured identity are different cases.
                      if (childAlive() && owned.has(child.pid) && current.has(child.pid) && owned.get(child.pid) !== current.get(child.pid)) {
                        throw new Error('Owned child process identity changed during termination')
                      }
                      if (childAlive() && (!owned.has(child.pid) || !current.has(child.pid))) {
                        if (sendChild('SIGKILL')) {
                          record('terminate', { signal: 'SIGKILL', identityMethod: 'owned-live-child-handle' })
                        } else if (childAlive()) {
                          throw signalFailure ?? new Error('Unable to signal the owned live child process')
                        }
                      }
                      if (killFailure !== undefined) throw killFailure
                      for (const pid of descendants) {
                        if (owned.has(pid) && current.get(pid) === owned.get(pid)) continue
                        if (!current.has(pid)) {
                          // A missing query row is not proof of exit; only an actual ESRCH is.
                          try { process.kill(pid, 0) }
                          catch (error) {
                            if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue
                          }
                        }
                        record('identity-unresolved', { targetPid: pid, queryExitCode: rechecked.code })
                        throw signalFailure ?? Object.assign(new Error('Unable to verify descendant process identity during termination'), { code: 'ERR_MOD_PROCESS_IDENTITY_UNVERIFIED', queryExitCode: rechecked.code })
                      }
                    }
                  }
                }
              } catch (error) {
                stopReason = new ModProcessTerminationError(reason, error)
                record('error', { stage: 'terminate', errorCode: (error as NodeJS.ErrnoException).code })
                reject(stopReason)
                return
              } finally {
                child.stdin.destroy()
                child.stdout.destroy()
                child.stderr.destroy()
              }
              await closed.promise
            })()
          }
          const onAbort = () => stop(signal.reason, 'abort')
          const timer = setTimeout(
            () =>
              stop(
                new ModProcessTimeoutError(timeoutMs),
                'timeout',
              ),
            timeoutMs,
          )
          signal.addEventListener('abort', onAbort, { once: true })
          if (signal.aborted) onAbort()
          const stdout: Buffer[] = []
          const stderr: Buffer[] = []
          let stdoutSize = 0
          let stderrSize = 0
          let stdoutBytes = 0, stderrBytes = 0
          let isStdoutTruncated = false, isStderrTruncated = false
          const stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
          child.stdout.on('data', (chunk: Buffer) => {
            stdoutBytes += chunk.length
            stdoutHash.update(chunk)
            const kept = chunk.subarray(0, MAX_BYTES - stdoutSize)
            if (kept.length < chunk.length) isStdoutTruncated = true
            if (kept.length) stdout.push(kept)
            stdoutSize += kept.length
          })
          child.stderr.on('data', (chunk: Buffer) => {
            stderrBytes += chunk.length
            stderrHash.update(chunk)
            const kept = chunk.subarray(0, MAX_BYTES - stderrSize)
            if (kept.length < chunk.length) isStderrTruncated = true
            if (kept.length) stderr.push(kept)
            stderrSize += kept.length
          })
          child.once('error', (error) => {
            cleanup()
            spawnError = error
            record('error', { stage: 'spawn', errorCode: (error as NodeJS.ErrnoException).code })
          })
          child.once('close', async (code, exitSignal) => {
            closed.resolve()
            cleanup()
            await termination
            record('close', { exitCode: code ?? 1, signal: exitSignal, stopped,
              stdoutBytes, stderrBytes, stdoutRetainedBytes: stdoutSize, stderrRetainedBytes: stderrSize,
              stdoutSHA256: stdoutHash.digest('hex'), stderrSHA256: stderrHash.digest('hex'),
              isStdoutTruncated, isStderrTruncated })
            if (stopped) reject(stopReason)
            else if (spawnError) reject(spawnError)
            else {
              const decode = (chunks: Buffer[], truncated: boolean) => {
                const bytes = Buffer.concat(chunks)
                return truncated ? new TextDecoder().decode(bytes, { stream: true }) : bytes.toString('utf8')
              }
              resolveResult({
                exitCode: code ?? 1,
                stdout: decode(stdout, isStdoutTruncated),
                stderr: decode(stderr, isStderrTruncated),
                isStdoutTruncated,
                isStderrTruncated,
              })
            }
          })
          child.stdin.on('error', () => {})
          child.stdin.end(init.stdin)
        })
      },
      }
    })(),
    fs: {
      read,
      async ancestors(
        request: FsAncestorsRequest,
        signal: AbortSignal = activationSignal,
      ): Promise<readonly FsAncestor[]> {
        signal = AbortSignal.any([activationSignal, signal])
        signal.throwIfAborted()
        if (
          !request || typeof request !== 'object' || Array.isArray(request) ||
          !Array.isArray(request.names)
        )
          throw new TypeError('fs.ancestors request.names must be a string array')
        for (const name of request.names) {
          checkedString(name, 'fs.ancestors name')
          if (
            !name.endsWith('.md') || /^[\\/]/.test(name) ||
            /^[A-Za-z]:/.test(name) || name.split(/[\\/]/).includes('..')
          )
            throw new TypeError('fs.ancestors names must be relative .md file names without ..')
        }
        for (const path of [request.of, request.below]) {
          if (path === undefined) continue
          checkedString(path, 'fs.ancestors path')
          if (!path || /^[\\/]{2}/.test(path))
            throw new TypeError('fs.ancestors paths must be nonempty local paths')
        }
        if (
          isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS) ||
          (isBareMode() && getAdditionalDirectoriesForClaudeMd().length === 0)
        )
          return []
        const projectRoot = resolve(root())
        const end = request.of === undefined ? projectRoot : dirname(resolvePath(request.of))
        const below = request.below === undefined ? undefined : resolvePath(request.below)
        if (below !== undefined) {
          const child = relative(below, end)
          if (!child || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) return []
        }
        const dirs: string[] = []
        for (let dir = end; dir !== below; dir = dirname(dir)) {
          dirs.push(dir)
          if (dir === dirname(dir)) break
        }
        const result: FsAncestor[] = []
        let bytes = 0
        for (const dir of dirs.reverse()) {
          for (const name of request.names) {
            signal.throwIfAborted()
            const path = join(dir, name)
            let entry: Awaited<ReturnType<typeof stat>>
            try {
              entry = await stat(path)
            } catch (error) {
              const code = (error as NodeJS.ErrnoException).code
              if (code === 'ENOENT' || code === 'ENOTDIR') continue
              throw error
            }
            signal.throwIfAborted()
            if (!entry.isFile()) continue
            if (bytes + entry.size > MAX_BYTES) throw new RangeError('Read exceeds 4 MiB')
            // Basic FS and store calls must not eagerly load the query services.
            const { processMemoryFile } = await import('../../utils/claudemd.js')
            const { getCurrentProjectConfig } = await import('../../utils/config.js')
            signal.throwIfAborted()
            const includeExternal = getCurrentProjectConfig().hasClaudeMdExternalIncludesApproved ?? false
            const files = await new Promise<Awaited<ReturnType<typeof processMemoryFile>>>((resolveFiles, reject) => {
              const abort = () => reject(signal.reason)
              signal.addEventListener('abort', abort, { once: true })
              // The memory loader has no signal parameter; revoke the caller's wait,
              // without replacing its global filesystem implementation.
              void processMemoryFile(path, 'Project', new Set(), includeExternal, 0, undefined, projectRoot).then(
                files => {
                  signal.removeEventListener('abort', abort)
                  resolveFiles(files)
                },
                error => {
                  signal.removeEventListener('abort', abort)
                  reject(error)
                },
              )
            })
            signal.throwIfAborted()
            if (!files.length) continue
            for (const file of files) {
              bytes += Buffer.byteLength(file.rawContent ?? file.content, 'utf8')
              if (bytes > MAX_BYTES) throw new RangeError('Read exceeds 4 MiB')
            }
            const parts = files.map(({ path, content }) => ({ path, content }))
            result.push({ dir, name, content: parts.map(part => part.content).join('\n\n'), parts })
          }
        }
        signal.throwIfAborted()
        return result
      },
      write: (async (
        path: string,
        data: string | FsBytes,
        optionsOrSignal?: StoreCondition | AbortSignal,
        explicitSignal?: AbortSignal,
      ): Promise<void | StoreSetResult> => {
        const isSignalArg = optionsOrSignal !== undefined && typeof optionsOrSignal === 'object' && optionsOrSignal !== null && 'aborted' in optionsOrSignal
        const options = isSignalArg ? undefined : (optionsOrSignal as StoreCondition | undefined)
        const opSignal = isSignalArg ? (optionsOrSignal as AbortSignal) : (explicitSignal ?? activationSignal)
        opSignal.throwIfAborted()
        const target = resolvePath(path)
        let bytes: Buffer
        if (typeof data === 'string') {
          bytes = Buffer.from(data, 'utf8')
        } else if (data && typeof data === 'object' && !Array.isArray(data) && typeof (data as FsBytes).base64 === 'string') {
          bytes = decodeModFsBase64((data as FsBytes).base64)
        } else {
          throw new TypeError('data must be a string or { base64 }')
        }
        if (bytes.byteLength > MAX_BYTES)
          throw new RangeError('Write exceeds 4 MiB')
        if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) || !Number.isSafeInteger(options.ifVersion) || options.ifVersion < 0)) {
          throw new TypeError('fs.write options.ifVersion must be a non-negative safe integer')
        }
        const ifVersion = options?.ifVersion
        return withFsWriteSlot(target, async () => {
          if (ifVersion === undefined) {
            await mkdir(dirname(target), { recursive: true })
            opSignal.throwIfAborted()
            await writeFile(target, bytes, { signal: opSignal })
            return
          }
          return withFsCasLock(target, opSignal, async () => {
            let existing: Awaited<ReturnType<typeof lstat>> & { mode: bigint; size: bigint; mtimeNs: bigint } | undefined
            try {
              existing = await lstat(target, { bigint: true }) as Awaited<ReturnType<typeof lstat>> & { mode: bigint; size: bigint; mtimeNs: bigint }
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
            }
            opSignal.throwIfAborted()
            if (existing) {
              if (existing.isSymbolicLink()) {
                throw Object.assign(new Error(`ELOOP: symbolic link not followed, open '${target}'`), { code: 'ELOOP' })
              }
              if (existing.isDirectory()) {
                throw Object.assign(new Error(`EISDIR: illegal operation on a directory, open '${target}'`), { code: 'EISDIR' })
              }
            }
            const currentVersion = existing ? versionFromBigStat(existing) : 0
            if (currentVersion !== ifVersion) {
              return { isSet: false, version: currentVersion }
            }
            if (ifVersion === 0) {
              await mkdir(dirname(target), { recursive: true })
              opSignal.throwIfAborted()
              let handle: Awaited<ReturnType<typeof open>>
              try {
                handle = await open(target, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                  const raced = await lstat(target, { bigint: true }) as { mode: bigint; size: bigint; mtimeNs: bigint }
                  return { isSet: false, version: versionFromBigStat(raced) }
                }
                throw error
              }
              try {
                await handle.writeFile(bytes, { signal: opSignal })
              } finally {
                await handle.close()
              }
              const created = await lstat(target, { bigint: true }) as { mode: bigint; size: bigint; mtimeNs: bigint }
              return { isSet: true, version: versionFromBigStat(created) }
            }
            const noFollow = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0
            const handle = await open(target, constants.O_WRONLY | constants.O_TRUNC | noFollow)
            try {
              await handle.writeFile(bytes, { signal: opSignal })
            } finally {
              await handle.close()
            }
            let updated = await lstat(target, { bigint: true }) as { mode: bigint; size: bigint; mtimeNs: bigint; mtimeMs: bigint }
            let newVersion = versionFromBigStat(updated)
            if (newVersion === currentVersion) {
              const bumped = new Date(Number(updated.mtimeMs) + 2)
              await utimes(target, bumped, bumped)
              updated = await lstat(target, { bigint: true }) as { mode: bigint; size: bigint; mtimeNs: bigint; mtimeMs: bigint }
              newVersion = versionFromBigStat(updated)
            }
            return { isSet: true, version: newVersion }
          })
        })
      }) as {
        (path: string, data: string | FsBytes, signal?: AbortSignal): Promise<void>
        (path: string, data: string | FsBytes, options: StoreCondition, signal?: AbortSignal): Promise<StoreSetResult>
        (path: string, data: string | FsBytes, options?: StoreCondition, signal?: AbortSignal): Promise<void | StoreSetResult>
      },
      remove: (async (
        path: string,
        optionsOrSignal?: StoreCondition | AbortSignal,
        explicitSignal?: AbortSignal,
      ): Promise<void | StoreDeleteResult> => {
        const isSignalArg = optionsOrSignal !== undefined && typeof optionsOrSignal === 'object' && optionsOrSignal !== null && 'aborted' in optionsOrSignal
        const options = isSignalArg ? undefined : (optionsOrSignal as StoreCondition | undefined)
        const opSignal = isSignalArg ? (optionsOrSignal as AbortSignal) : (explicitSignal ?? activationSignal)
        opSignal.throwIfAborted()
        const target = resolvePath(path)
        if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) || !Number.isSafeInteger(options.ifVersion) || options.ifVersion < 0)) {
          throw new TypeError('fs.remove options.ifVersion must be a non-negative safe integer')
        }
        const ifVersion = options?.ifVersion
        return withFsWriteSlot(target, async () => {
          if (ifVersion === undefined) {
            const entry = await lstat(target)
            opSignal.throwIfAborted()
            if (entry.isDirectory() && !entry.isSymbolicLink()) await rmdir(target)
            else await unlink(target)
            return
          }
          return withFsCasLock(target, opSignal, async () => {
            let existing: Awaited<ReturnType<typeof lstat>> & { mode: bigint; size: bigint; mtimeNs: bigint } | undefined
            try {
              existing = await lstat(target, { bigint: true }) as Awaited<ReturnType<typeof lstat>> & { mode: bigint; size: bigint; mtimeNs: bigint }
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
            }
            opSignal.throwIfAborted()
            if (!existing) return { isDeleted: false, version: 0 }
            const currentVersion = versionFromBigStat(existing)
            if (currentVersion !== ifVersion) return { isDeleted: false, version: currentVersion }
            if (existing.isDirectory() && !existing.isSymbolicLink()) await rmdir(target)
            else await unlink(target)
            return { isDeleted: true, version: 0 }
          })
        })
      }) as {
        (path: string, signal?: AbortSignal): Promise<void>
        (path: string, options: StoreCondition, signal?: AbortSignal): Promise<StoreDeleteResult>
        (path: string, options?: StoreCondition, signal?: AbortSignal): Promise<void | StoreDeleteResult>
      },
      async rename(from: string, to: string, opSignal: AbortSignal = activationSignal): Promise<void> {
        opSignal.throwIfAborted()
        const fromTarget = resolvePath(from)
        const toTarget = resolvePath(to)
        if (activeFsWrites.has(fromTarget)) {
          throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${fromTarget}' -> '${toTarget}'`), { code: 'EBUSY' })
        }
        const fromEntry = await lstat(fromTarget)
        opSignal.throwIfAborted()
        if (fromEntry.isSymbolicLink() || !fromEntry.isFile()) {
          const code = fromEntry.isDirectory() ? 'EISDIR' : 'EINVAL'
          throw Object.assign(new Error(`${code}: fs.rename moves only a regular file, rename '${fromTarget}'`), { code })
        }
        let toEntry: Awaited<ReturnType<typeof lstat>> | undefined
        try {
          toEntry = await lstat(toTarget)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        opSignal.throwIfAborted()
        if (toEntry && (toEntry.isSymbolicLink() || !toEntry.isFile())) {
          const code = toEntry.isDirectory() ? 'EISDIR' : 'EINVAL'
          throw Object.assign(new Error(`${code}: fs.rename replaces only a regular file, rename '${toTarget}'`), { code })
        }
        return withFsWriteSlot(toTarget, async () => {
          await mkdir(dirname(toTarget), { recursive: true })
          opSignal.throwIfAborted()
          await rename(fromTarget, toTarget)
        })
      },
      async copy(from: string, to: string, opSignal: AbortSignal = activationSignal): Promise<void> {
        opSignal.throwIfAborted()
        const fromTarget = resolvePath(from)
        const toTarget = resolvePath(to)
        const fromInfo = await stat(fromTarget)
        opSignal.throwIfAborted()
        if (!fromInfo.isFile()) {
          const code = fromInfo.isDirectory() ? 'EISDIR' : 'EINVAL'
          throw Object.assign(new Error(`${code}: fs.copy copies only a regular file, copy '${fromTarget}'`), { code })
        }
        let toEntry: Awaited<ReturnType<typeof lstat>> | undefined
        try {
          toEntry = await lstat(toTarget)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        opSignal.throwIfAborted()
        if (toEntry && (toEntry.isDirectory() || toEntry.isSymbolicLink())) {
          const code = toEntry.isDirectory() ? 'EISDIR' : 'ELOOP'
          throw Object.assign(new Error(`${code}: fs.copy cannot overwrite directory or symbolic link '${toTarget}'`), { code })
        }
        return withFsWriteSlot(toTarget, async () => {
          await mkdir(dirname(toTarget), { recursive: true })
          opSignal.throwIfAborted()
          if (fromTarget === toTarget) return
          const noFollow = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0
          const src = await open(fromTarget, constants.O_RDONLY)
          try {
            const dst = await open(toTarget, constants.O_CREAT | constants.O_TRUNC | constants.O_WRONLY | noFollow, 0o600)
            try {
              const buffer = Buffer.allocUnsafe(64 * 1024)
              for (;;) {
                opSignal.throwIfAborted()
                const { bytesRead } = await src.read(buffer, 0, buffer.byteLength, null)
                if (bytesRead === 0) break
                opSignal.throwIfAborted()
                let written = 0
                while (written < bytesRead) {
                  const res = await dst.write(buffer, written, bytesRead - written)
                  written += res.bytesWritten
                }
              }
            } finally {
              await dst.close()
            }
          } finally {
            await src.close()
          }
          await utimes(toTarget, fromInfo.atime, fromInfo.mtime)
        })
      },
      async list(path = '.', signal: AbortSignal = activationSignal): Promise<FsEntry[]> {
        signal.throwIfAborted()
        const target = resolvePath(path)
        const entries = await readdir(target, { withFileTypes: true })
        signal.throwIfAborted()
        const result = await Promise.all(
          entries.map(async (entry) => {
            const metadata = entry.isFile()
              ? await stat(resolve(target, entry.name)).catch(() => undefined)
              : undefined
            return {
              name: entry.name,
              kind: kind(entry),
              size: metadata?.size ?? 0,
              mtimeMs: metadata?.mtimeMs ?? 0,
              isLink: entry.isSymbolicLink(),
            }
          }),
        )
        signal.throwIfAborted()
        return result.sort((a, b) => a.name.localeCompare(b.name))
      },
      async exists(path: string, signal: AbortSignal = activationSignal): Promise<boolean> {
        signal.throwIfAborted()
        const target = resolvePath(path)
        const exists = await stat(target).then(() => true, () => false)
        signal.throwIfAborted()
        return exists
      },
      async stat(
        path: string,
        options: FsStatOptions = { resolve: false },
        signal: AbortSignal = activationSignal,
      ): Promise<FsStat> {
        signal.throwIfAborted()
        if (!options || typeof options !== 'object' || Array.isArray(options) ||
            typeof options.resolve !== 'boolean')
          throw new TypeError('fs.stat options.resolve must be a boolean')
        const target = resolvePath(path)
        const [entry, bigEntry] = await Promise.all([
          lstat(target),
          lstat(target, { bigint: true }) as Promise<{ mode: bigint; size: bigint; mtimeNs: bigint }>,
        ])
        signal.throwIfAborted()
        const isLink = entry.isSymbolicLink()
        let info = entry
        let canResolve = true
        if (isLink) {
          try {
            info = await stat(target)
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'ELOOP') throw error
            canResolve = false
          }
          signal.throwIfAborted()
        }
        const result: FsStat = {
          kind: kind(info),
          size: info.size,
          mtimeMs: info.mtimeMs,
          isLink,
          version: versionFromBigStat(bigEntry),
        }
        if (options.resolve && canResolve) {
          try {
            result.realPath = await resolveRealPath(target, signal)
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
          }
          signal.throwIfAborted()
        }
        return result
      },
    },
  }
}
