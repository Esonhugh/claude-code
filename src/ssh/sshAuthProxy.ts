import { randomBytes, timingSafeEqual } from 'node:crypto'
import { getClientVersions } from '../utils/settings/settings.js'
import { chmodSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname } from 'node:path'
import { mkdir } from 'node:fs/promises'
import {
  checkAndRefreshOAuthTokenIfNeeded,
  DEFAULT_GEMINI_BASE_URL,
  getClaudeAIOAuthTokens,
  getGeminiAuthInfo,
  getGeminiBaseUrl,
  getOpenAIAuthInfo,
} from '../utils/auth.js'
import { getAuthHeaders } from '../utils/http.js'
import { getAPIProvider } from '../utils/model/providers.js'
import { checkAndRefreshOpenAITokenIfNeeded } from '../services/openai-oauth/refresh.js'
import { getProxyFetchOptions } from '../utils/proxy.js'

const DEFAULT_UPSTREAM = 'https://api.anthropic.com'
const DEFAULT_OPENAI_UPSTREAM = 'https://api.openai.com/v1'
const DEFAULT_GEMINI_UPSTREAM = `${DEFAULT_GEMINI_BASE_URL}/v1beta`
const CHATGPT_UPSTREAM = 'https://chatgpt.com/backend-api/codex'
const MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])
const AUTH_HEADERS = new Set([
  'authorization',
  'x-api-key',
  'x-goog-api-key',
  'x-claude-ssh-proxy-token',
  'chatgpt-account-id',
  'cookie',
  'origin',
  'referer',
])
const RESPONSE_HEADERS_TO_STRIP = new Set(['set-cookie', 'set-cookie2'])
const GEMINI_MODEL_ACTION_ROUTE =
  /^\/models\/[A-Za-z0-9._@+-]+:(?:streamGenerateContent|generateContent|countTokens)$/

type SSHProxyProvider = 'anthropic' | 'openai' | 'gemini'
type SSHProxyAuthKind = 'oauth' | 'api-key'

export type SSHProxyAuth = {
  kind: SSHProxyAuthKind
  headers: Record<string, string>
}

export type SSHProxyRouting = {
  provider: SSHProxyProvider
  authKind: SSHProxyAuthKind
  openAIAuthMode?: 'chatgpt' | 'platform'
}

function normalizeOpenAIBaseURL(value: string): string {
  const normalized = value.replace(/\/+$/, '')
  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`
}

function normalizeGeminiBaseURL(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return DEFAULT_GEMINI_UPSTREAM
  if (/\/v1(?:alpha|beta)?$/i.test(trimmed)) return trimmed
  return `${trimmed}/v1beta`
}

function validateUpstream(value: string): string {
  let upstream: URL
  try {
    upstream = new URL(value)
  } catch {
    throw new Error(`Invalid SSH auth proxy upstream: ${value}`)
  }
  if (upstream.protocol !== 'https:' && upstream.protocol !== 'http:') {
    throw new Error(
      `Unsupported SSH auth proxy upstream protocol: ${upstream.protocol}`,
    )
  }
  if (
    upstream.protocol === 'http:' &&
    upstream.hostname !== 'localhost' &&
    upstream.hostname !== '127.0.0.1' &&
    upstream.hostname !== '[::1]'
  ) {
    throw new Error('SSH auth proxy requires HTTPS for non-loopback upstreams')
  }
  upstream.search = ''
  upstream.hash = ''
  return upstream.toString().replace(/\/$/, '')
}

export function resolveSSHAuthProxyOptions(): {
  provider: SSHProxyProvider
  upstream: string
  getAuth: () => Promise<SSHProxyAuth>
} {
  const provider = getAPIProvider()
  if (provider === 'openai') {
    const initialAuth = getOpenAIAuthInfo()
    return {
      provider,
      upstream: initialAuth?.isChatGPT
        ? CHATGPT_UPSTREAM
        : normalizeOpenAIBaseURL(
            process.env.OPENAI_BASE_URL ?? DEFAULT_OPENAI_UPSTREAM,
          ),
      getAuth: async () => {
        await checkAndRefreshOpenAITokenIfNeeded()
        getOpenAIAuthInfo.cache.clear?.()
        const auth = getOpenAIAuthInfo()
        if (!auth) {
          throw new Error(
            'No OpenAI credentials found. Run /login in an interactive session to sign in with OpenAI.',
          )
        }
        return {
          kind: auth.isChatGPT ? 'oauth' : 'api-key',
          headers: auth.isChatGPT
            ? {
                authorization: `Bearer ${auth.accessToken}`,
                accept: 'text/event-stream',
                'accept-language': 'en-US,en;q=0.9',
                referer: 'https://chatgpt.com/',
                origin: 'https://chatgpt.com',
                'sec-fetch-dest': 'empty',
                'sec-fetch-mode': 'cors',
                'sec-fetch-site': 'same-origin',
                'user-agent':
                  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                version: getClientVersions().CodexVersion,
                ...(auth.accountId
                  ? { 'chatgpt-account-id': auth.accountId }
                  : {}),
              }
            : { authorization: `Bearer ${auth.accessToken}` },
        }
      },
    }
  }
  if (provider === 'gemini') {
    getGeminiAuthInfo.cache.clear?.()
    const initialAuth = getGeminiAuthInfo()
    return {
      provider,
      upstream: validateUpstream(
        normalizeGeminiBaseURL(initialAuth?.baseUrl ?? getGeminiBaseUrl()),
      ),
      getAuth: async () => {
        getGeminiAuthInfo.cache.clear?.()
        const auth = getGeminiAuthInfo()
        if (!auth) {
          throw new Error(
            'No Gemini API key found. Set GEMINI_API_KEY or run /login in an interactive session to configure Gemini.',
          )
        }
        return {
          kind: 'api-key',
          headers: { 'x-goog-api-key': auth.apiKey },
        }
      },
    }
  }
  if (provider !== 'firstParty') {
    throw new Error(
      `claude ssh does not support the ${provider} provider; use Anthropic OAuth, OpenAI, Gemini, ANTHROPIC_API_KEY, or an Anthropic-compatible ANTHROPIC_BASE_URL gateway`,
    )
  }

  const upstream = validateUpstream(
    process.env.ANTHROPIC_BASE_URL ?? DEFAULT_UPSTREAM,
  )
  return {
    provider: 'anthropic',
    upstream,
    getAuth: async () => {
      if (process.env.ANTHROPIC_AUTH_TOKEN) {
        return {
          kind: 'api-key',
          headers: {
            authorization: `Bearer ${process.env.ANTHROPIC_AUTH_TOKEN}`,
          },
        }
      }
      if (process.env.ANTHROPIC_API_KEY) {
        return {
          kind: 'api-key',
          headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY },
        }
      }

      await checkAndRefreshOAuthTokenIfNeeded()
      const auth = getAuthHeaders()
      if (auth.error) throw new Error(auth.error)
      return {
        kind: getClaudeAIOAuthTokens()?.accessToken ? 'oauth' : 'api-key',
        headers: auth.headers,
      }
    },
  }
}

export type SSHAuthProxy = SSHProxyRouting & {
  socketPath: string
  startTcpListener?: () => Promise<{ port: number; token: string }>
  stopTcpListener?: () => void
  stop: () => void
}

type ProxyFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

type StartSSHAuthProxyOptions = {
  socketPath: string
  provider?: SSHProxyProvider
  upstream?: string
  getAuth?: () => SSHProxyAuth | Promise<SSHProxyAuth>
  fetch?: ProxyFetch
  getFetchOptions?: () => Record<string, unknown>
}

function parseLocalCustomHeaders(value: string | undefined): Headers {
  const headers = new Headers()
  if (!value) return headers
  for (const line of value.split(/\r?\n/)) {
    if (!line.trim()) continue
    const colon = line.indexOf(':')
    const name = colon === -1 ? '' : line.slice(0, colon).trim()
    const headerValue = colon === -1 ? '' : line.slice(colon + 1).trim()
    const normalized = name.toLowerCase()
    if (
      !name ||
      /[\0\r\n]/.test(line) ||
      normalized === 'host' ||
      HOP_BY_HOP_HEADERS.has(normalized) ||
      AUTH_HEADERS.has(normalized)
    ) {
      throw new Error('Invalid ANTHROPIC_CUSTOM_HEADERS')
    }
    try {
      headers.set(name, headerValue)
    } catch {
      throw new Error('Invalid ANTHROPIC_CUSTOM_HEADERS')
    }
  }
  return headers
}

function requestHeaders(
  req: IncomingMessage,
  customHeaders: Headers,
  authHeaders: Record<string, string>,
  upstream: URL,
): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    const normalized = name.toLowerCase()
    if (
      value === undefined ||
      HOP_BY_HOP_HEADERS.has(normalized) ||
      AUTH_HEADERS.has(normalized) ||
      normalized === 'host'
    ) {
      continue
    }
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item)
    } else {
      headers.set(name, value)
    }
  }
  customHeaders.forEach((value, name) => headers.set(name, value))
  for (const [name, value] of Object.entries(authHeaders)) {
    headers.set(name, value)
  }
  headers.set('host', upstream.host)
  return headers
}

async function readRequestBody(
  req: IncomingMessage,
): Promise<ArrayBuffer | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined
  const declaredLength = Number(req.headers['content-length'])
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_REQUEST_BODY_BYTES
  ) {
    throw new RequestBodyTooLargeError()
  }

  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_REQUEST_BODY_BYTES) {
      throw new RequestBodyTooLargeError()
    }
    chunks.push(buffer)
  }
  return chunks.length > 0
    ? Uint8Array.from(Buffer.concat(chunks, size)).buffer
    : undefined
}

class RequestBodyTooLargeError extends Error {
  constructor() {
    super(`SSH auth proxy request body exceeds ${MAX_REQUEST_BODY_BYTES} bytes`)
  }
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  return (
    providedBuf.length === expectedBuf.length &&
    timingSafeEqual(providedBuf, expectedBuf)
  )
}

function firstHeaderString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function hasValidProxyToken(req: IncomingMessage, expectedToken: string): boolean {
  const candidates: string[] = []
  const explicit = firstHeaderString(req.headers['x-claude-ssh-proxy-token'])?.trim()
  if (explicit) candidates.push(explicit)
  const apiKey = firstHeaderString(req.headers['x-api-key'])?.trim()
  if (apiKey) candidates.push(apiKey)
  const googKey = firstHeaderString(req.headers['x-goog-api-key'])?.trim()
  if (googKey) candidates.push(googKey)
  const auth = firstHeaderString(req.headers['authorization'])?.trim()
  if (auth && /^bearer\s+/i.test(auth)) {
    candidates.push(auth.replace(/^bearer\s+/i, '').trim())
  }
  return candidates.some(candidate =>
    constantTimeTokenMatch(candidate, expectedToken),
  )
}

async function proxyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  opts: Required<
    Pick<
      StartSSHAuthProxyOptions,
      'provider' | 'upstream' | 'getAuth' | 'fetch' | 'getFetchOptions'
    >
  > & { customHeaders: Headers; requiredToken?: string },
): Promise<void> {
  try {
    if (opts.requiredToken && !hasValidProxyToken(req, opts.requiredToken)) {
      res.statusCode = 403
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.end('Forbidden')
      return
    }
    const requested = new URL(req.url || '/', 'http://unix-socket')
    const pathname =
      opts.provider === 'openai' && requested.pathname === '/v1/responses'
        ? '/responses'
        : opts.provider === 'gemini' &&
            (requested.pathname === '/v1beta/cachedContents' ||
              requested.pathname.startsWith('/v1beta/models/'))
          ? requested.pathname.slice('/v1beta'.length)
          : requested.pathname
    const allowedRoute =
      req.method === 'POST' &&
      (opts.provider === 'openai'
        ? pathname === '/responses'
        : opts.provider === 'gemini'
          ? !requested.pathname.includes('..') &&
            (pathname === '/cachedContents' ||
              GEMINI_MODEL_ACTION_ROUTE.test(pathname))
          : pathname === '/v1/messages' ||
            pathname === '/v1/messages/count_tokens')
    if (!allowedRoute) {
      res.statusCode = 404
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.end(`Unsupported SSH ${opts.provider} proxy route`)
      return
    }
    if (opts.provider === 'gemini') {
      requested.searchParams.delete('key')
    }
    const upstreamBase = new URL(`${opts.upstream.replace(/\/$/, '')}/`)
    const upstream = new URL(
      `${pathname.replace(/^\//, '')}${requested.search}`,
      upstreamBase,
    )
    const body = await readRequestBody(req)
    const auth = await opts.getAuth()
    const response = await opts.fetch(upstream, {
      ...opts.getFetchOptions(),
      method: req.method,
      headers: requestHeaders(
        req,
        opts.customHeaders,
        auth.headers,
        upstream,
      ),
      body,
      redirect: 'manual',
    } as RequestInit)

    res.statusCode = response.status
    res.statusMessage = response.statusText
    response.headers.forEach((value, name) => {
      const normalized = name.toLowerCase()
      if (
        !HOP_BY_HOP_HEADERS.has(normalized) &&
        !RESPONSE_HEADERS_TO_STRIP.has(normalized)
      ) {
        res.setHeader(name, value)
      }
    })
    if (!response.body) {
      res.end()
      return
    }
    const reader = response.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!res.write(value)) {
        await new Promise<void>(resolve => res.once('drain', resolve))
      }
    }
    res.end()
  } catch (error) {
    if (!res.headersSent) {
      res.statusCode = error instanceof RequestBodyTooLargeError ? 413 : 502
      res.setHeader('content-type', 'text/plain; charset=utf-8')
    }
    res.end(
      `SSH auth proxy error: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export async function startSSHAuthProxy(
  options: StartSSHAuthProxyOptions,
): Promise<SSHAuthProxy> {
  const defaults = options.getAuth
    ? undefined
    : resolveSSHAuthProxyOptions()
  const provider = options.provider ?? defaults?.provider ?? 'anthropic'
  const getAuth = options.getAuth ?? defaults!.getAuth
  const initialAuth = await getAuth()
  const openAIAuthMode =
    provider === 'openai'
      ? initialAuth.kind === 'oauth'
        ? 'chatgpt'
        : 'platform'
      : undefined
  const upstream = validateUpstream(
    options.upstream ??
      (provider === 'openai' && openAIAuthMode === 'chatgpt'
        ? CHATGPT_UPSTREAM
        : defaults?.upstream) ??
      (provider === 'openai'
        ? DEFAULT_OPENAI_UPSTREAM
        : provider === 'gemini'
          ? DEFAULT_GEMINI_UPSTREAM
          : DEFAULT_UPSTREAM),
  )
  const fetchImpl = options.fetch ?? globalThis.fetch
  const getFetchOptions = options.getFetchOptions ?? getProxyFetchOptions
  const customHeaders =
    provider === 'anthropic'
      ? parseLocalCustomHeaders(process.env.ANTHROPIC_CUSTOM_HEADERS)
      : new Headers()

  await mkdir(dirname(options.socketPath), { recursive: true })
  rmSync(options.socketPath, { force: true })

  const server = createServer((req, res) => {
    void proxyRequest(req, res, {
      provider,
      upstream,
      getAuth,
      fetch: fetchImpl,
      getFetchOptions,
      customHeaders,
    })
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(options.socketPath)
  })
  chmodSync(options.socketPath, 0o600)

  let stopped = false
  let tcpServer: ReturnType<typeof createServer> | undefined
  let tcpListenerPromise: Promise<{ port: number; token: string }> | undefined

  const startTcpListener = (): Promise<{ port: number; token: string }> => {
    if (stopped) {
      return Promise.reject(new Error('SSH auth proxy has already stopped'))
    }
    tcpListenerPromise ??= (async () => {
      const token = randomBytes(32).toString('hex')
      const listener = createServer((req, res) => {
        void proxyRequest(req, res, {
          provider,
          upstream,
          getAuth,
          fetch: fetchImpl,
          getFetchOptions,
          customHeaders,
          requiredToken: token,
        })
      })
      tcpServer = listener
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          listener.off('listening', onListening)
          reject(error)
        }
        const onListening = () => {
          listener.off('error', onError)
          resolve()
        }
        listener.once('error', onError)
        listener.once('listening', onListening)
        listener.listen(0, '127.0.0.1')
      })
      if (stopped) {
        listener.close()
        throw new Error('SSH auth proxy stopped while starting TCP listener')
      }
      const address = listener.address() as AddressInfo | null
      if (!address || typeof address === 'string' || !address.port) {
        listener.close()
        throw new Error('Failed to bind SSH auth proxy loopback TCP listener')
      }
      return { port: address.port, token }
    })().catch(error => {
      tcpListenerPromise = undefined
      throw error
    })
    return tcpListenerPromise
  }

  const stopTcpListener = () => {
    tcpServer?.close()
    tcpServer = undefined
    tcpListenerPromise = undefined
  }

  return {
    socketPath: options.socketPath,
    provider,
    authKind: initialAuth.kind,
    ...(openAIAuthMode ? { openAIAuthMode } : {}),
    startTcpListener,
    stopTcpListener,
    stop: () => {
      if (stopped) return
      stopped = true
      stopTcpListener()
      server.close()
      rmSync(options.socketPath, { force: true })
    },
  }
}
