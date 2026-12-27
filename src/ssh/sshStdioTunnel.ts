import { randomBytes, randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { chmodSync, rmSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { registerCleanup } from '../utils/cleanupRegistry.js'
import { logForDebugging } from '../utils/debug.js'
import { writeToStdout } from '../utils/process.js'

const MAX_STDIO_PROXY_BODY_BYTES = 32 * 1024 * 1024
const MAX_STDIO_CHUNK_BYTES = 48 * 1024
const MAX_IN_FLIGHT_REQUESTS = 32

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

const REQUEST_MARKER = Buffer.from('"ssh_proxy_request"')
const ABORT_MARKER = Buffer.from('"ssh_proxy_abort"')

type StdioProxyRequestFrame = {
  type: 'ssh_proxy_request'
  id: string
  method: string
  path: string
  headers: Record<string, string | string[]>
  body_base64?: string
}

type StdioProxyAbortFrame = {
  type: 'ssh_proxy_abort'
  id: string
}

type StdioProxyResponseHeadFrame = {
  type: 'ssh_proxy_response_head'
  id: string
  status: number
  statusText: string
  headers: Record<string, string | string[]>
}

type StdioProxyResponseChunkFrame = {
  type: 'ssh_proxy_response_chunk'
  id: string
  chunk_base64: string
}

type StdioProxyResponseEndFrame = {
  type: 'ssh_proxy_response_end'
  id: string
}

type StdioProxyResponseErrorFrame = {
  type: 'ssh_proxy_response_error'
  id: string
  error: string
}

type LocalInboundFrame = StdioProxyRequestFrame | StdioProxyAbortFrame
type RemoteInboundFrame =
  | StdioProxyResponseHeadFrame
  | StdioProxyResponseChunkFrame
  | StdioProxyResponseEndFrame
  | StdioProxyResponseErrorFrame

function sanitizeHeaders(
  raw: IncomingMessage['headers'],
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue
    const lower = name.toLowerCase()
    if (HOP_BY_HOP_HEADERS.has(lower)) continue
    out[lower] = value
  }
  return out
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseLocalInboundFrame(line: string): LocalInboundFrame | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!isRecord(parsed) || typeof parsed.id !== 'string' || !parsed.id) {
    return undefined
  }
  if (
    parsed.type === 'ssh_proxy_request' &&
    typeof parsed.method === 'string' &&
    typeof parsed.path === 'string' &&
    isRecord(parsed.headers)
  ) {
    const headers: Record<string, string | string[]> = {}
    for (const [key, value] of Object.entries(parsed.headers)) {
      if (typeof value === 'string') {
        headers[key] = value
      } else if (
        Array.isArray(value) &&
        value.every(item => typeof item === 'string')
      ) {
        headers[key] = value
      }
    }
    return {
      type: 'ssh_proxy_request',
      id: parsed.id,
      method: parsed.method,
      path: parsed.path,
      headers,
      ...(typeof parsed.body_base64 === 'string'
        ? { body_base64: parsed.body_base64 }
        : {}),
    }
  }
  if (parsed.type === 'ssh_proxy_abort') {
    return { type: 'ssh_proxy_abort', id: parsed.id }
  }
  return undefined
}

function parseRemoteInboundFrame(line: string): RemoteInboundFrame | undefined {
  if (!line.includes('"ssh_proxy_response_')) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!isRecord(parsed) || typeof parsed.id !== 'string' || !parsed.id) {
    return undefined
  }
  if (
    parsed.type === 'ssh_proxy_response_head' &&
    typeof parsed.status === 'number' &&
    isRecord(parsed.headers)
  ) {
    const headers: Record<string, string | string[]> = {}
    for (const [key, value] of Object.entries(parsed.headers)) {
      if (typeof value === 'string') {
        headers[key] = value
      } else if (
        Array.isArray(value) &&
        value.every(item => typeof item === 'string')
      ) {
        headers[key] = value
      }
    }
    return {
      type: 'ssh_proxy_response_head',
      id: parsed.id,
      status: parsed.status,
      statusText: typeof parsed.statusText === 'string' ? parsed.statusText : '',
      headers,
    }
  }
  if (
    parsed.type === 'ssh_proxy_response_chunk' &&
    typeof parsed.chunk_base64 === 'string'
  ) {
    return {
      type: 'ssh_proxy_response_chunk',
      id: parsed.id,
      chunk_base64: parsed.chunk_base64,
    }
  }
  if (parsed.type === 'ssh_proxy_response_end') {
    return { type: 'ssh_proxy_response_end', id: parsed.id }
  }
  if (
    parsed.type === 'ssh_proxy_response_error' &&
    typeof parsed.error === 'string'
  ) {
    return {
      type: 'ssh_proxy_response_error',
      id: parsed.id,
      error: parsed.error,
    }
  }
  return undefined
}

/**
 * Local host side: wraps an SSH child process so that `ssh_proxy_request` /
 * `ssh_proxy_abort` frames emitted on remote stdout are transparently fulfilled
 * against the local `sshAuthProxy` Unix socket and streamed back over stdin
 * without ever interleaving with normal stream-json traffic.
 */
const MAX_STDIO_LINE_BYTES = 64 * 1024 * 1024

class LineBuffer {
  private chunks: Buffer[] = []
  private totalBytes = 0

  push(chunk: Buffer, onLine: (lineWithNewline: Buffer) => void): void {
    let start = 0
    while (start < chunk.length) {
      const nl = chunk.indexOf(0x0a, start)
      if (nl === -1) {
        const tail = start === 0 ? chunk : chunk.subarray(start)
        if (this.totalBytes + tail.length > MAX_STDIO_LINE_BYTES) {
          this.chunks = []
          this.totalBytes = 0
          return
        }
        this.chunks.push(tail)
        this.totalBytes += tail.length
        return
      }
      const part = chunk.subarray(start, nl + 1)
      start = nl + 1
      if (this.totalBytes === 0) {
        onLine(part)
      } else {
        this.chunks.push(part)
        const line = Buffer.concat(this.chunks, this.totalBytes + part.length)
        this.chunks = []
        this.totalBytes = 0
        onLine(line)
      }
    }
  }

  flush(): Buffer | undefined {
    if (this.totalBytes === 0) return undefined
    const buf = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks, this.totalBytes)
    this.chunks = []
    this.totalBytes = 0
    return buf
  }
}

export function attachLocalStdioProxyTunnel(
  proc: ChildProcess,
  localProxySocketPath: string,
): ChildProcess {
  const userStdin = new PassThrough()
  const userStdout = new PassThrough()
  const inFlight = new Map<string, () => void>()

  let realStdinEnded = false
  const writeRawLineToRemote = (lineWithNewline: Buffer | string): boolean => {
    if (realStdinEnded || !proc.stdin || proc.stdin.destroyed) return true
    return proc.stdin.write(lineWithNewline)
  }

  const writeProxyFrame = (frame: RemoteInboundFrame): boolean => {
    return writeRawLineToRemote(`${JSON.stringify(frame)}\n`)
  }

  // Buffer caller writes on newline boundaries so proxy response frames can
  // never interleave mid-line with user / control JSON messages.
  const pendingStdin = new LineBuffer()
  userStdin.on('data', (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    pendingStdin.push(buf, line => {
      writeRawLineToRemote(line)
    })
  })
  userStdin.on('end', () => {
    const tail = pendingStdin.flush()
    if (tail && tail.length > 0) {
      writeRawLineToRemote(tail)
    }
    realStdinEnded = true
    proc.stdin?.end()
  })

  const handleProxyRequest = (frame: StdioProxyRequestFrame) => {
    // Cancel any pre-existing request with the same ID so inFlight cannot leak.
    inFlight.get(frame.id)?.()
    if (inFlight.size >= MAX_IN_FLIGHT_REQUESTS) {
      writeProxyFrame({
        type: 'ssh_proxy_response_error',
        id: frame.id,
        error: 'Too many concurrent SSH stdio proxy requests',
      })
      return
    }
    if (frame.body_base64 && frame.body_base64.length > Math.ceil((MAX_STDIO_PROXY_BODY_BYTES * 4) / 3) + 4) {
      writeProxyFrame({
        type: 'ssh_proxy_response_error',
        id: frame.id,
        error: `SSH stdio proxy request body exceeds ${MAX_STDIO_PROXY_BODY_BYTES} bytes`,
      })
      return
    }
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      inFlight.delete(frame.id)
    }
    const headers: Record<string, string | string[]> = {}
    for (const [key, value] of Object.entries(frame.headers)) {
      const lower = key.toLowerCase()
      if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'content-length') continue
      headers[lower] = value
    }
    const body = frame.body_base64
      ? Buffer.from(frame.body_base64, 'base64')
      : undefined
    if (body !== undefined) {
      if (body.length > MAX_STDIO_PROXY_BODY_BYTES) {
        writeProxyFrame({
          type: 'ssh_proxy_response_error',
          id: frame.id,
          error: `SSH stdio proxy request body exceeds ${MAX_STDIO_PROXY_BODY_BYTES} bytes`,
        })
        return
      }
      headers['content-length'] = String(body.length)
    }
    const req = httpRequest(
      {
        socketPath: localProxySocketPath,
        method: frame.method,
        path: frame.path,
        headers,
      },
      res => {
        writeProxyFrame({
          type: 'ssh_proxy_response_head',
          id: frame.id,
          status: res.statusCode ?? 502,
          statusText: res.statusMessage ?? '',
          headers: sanitizeHeaders(res.headers),
        })
        res.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          let needDrain = false
          for (let offset = 0; offset < buf.length; offset += MAX_STDIO_CHUNK_BYTES) {
            const slice = buf.subarray(offset, offset + MAX_STDIO_CHUNK_BYTES)
            if (
              !writeProxyFrame({
                type: 'ssh_proxy_response_chunk',
                id: frame.id,
                chunk_base64: slice.toString('base64'),
              })
            ) {
              needDrain = true
            }
          }
          if (needDrain && proc.stdin && !proc.stdin.destroyed) {
            res.pause()
            const resume = () => {
              if (!settled && !res.destroyed) res.resume()
            }
            proc.stdin.once('drain', resume)
            proc.stdin.once('close', resume)
          }
        })
        res.on('end', () => {
          if (settled) return
          finish()
          writeProxyFrame({ type: 'ssh_proxy_response_end', id: frame.id })
        })
        res.on('error', err => {
          if (settled) return
          finish()
          writeProxyFrame({
            type: 'ssh_proxy_response_error',
            id: frame.id,
            error: err.message,
          })
        })
      },
    )
    inFlight.set(frame.id, () => {
      finish()
      req.destroy()
    })
    req.on('error', err => {
      if (settled) return
      finish()
      writeProxyFrame({
        type: 'ssh_proxy_response_error',
        id: frame.id,
        error: err.message,
      })
    })
    if (body) req.end(body)
    else req.end()
  }

  const pendingStdout = new LineBuffer()
  const dispatchStdoutLine = (lineWithNewline: Buffer) => {
    const hasMarker =
      lineWithNewline.includes(REQUEST_MARKER) ||
      lineWithNewline.includes(ABORT_MARKER)
    if (!hasMarker) {
      userStdout.write(lineWithNewline)
      return
    }
    const frame = parseLocalInboundFrame(lineWithNewline.toString('utf8'))
    if (!frame) {
      userStdout.write(lineWithNewline)
      return
    }
    if (frame.type === 'ssh_proxy_abort') {
      inFlight.get(frame.id)?.()
      return
    }
    handleProxyRequest(frame)
  }

  proc.stdout?.on('data', (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    pendingStdout.push(buf, dispatchStdoutLine)
  })

  const cancelAllInFlight = () => {
    for (const cancel of inFlight.values()) cancel()
    inFlight.clear()
  }

  proc.stdout?.on('end', () => {
    const tail = pendingStdout.flush()
    if (tail && tail.length > 0) dispatchStdoutLine(tail)
    cancelAllInFlight()
    userStdout.end()
  })
  proc.once('close', cancelAllInFlight)
  proc.once('error', cancelAllInFlight)

  const wrappedStdio: ChildProcess['stdio'] = [
    userStdin,
    userStdout,
    proc.stderr,
    null,
    null,
  ]

  return new Proxy(proc, {
    get(target, prop) {
      if (prop === 'stdin') return userStdin
      if (prop === 'stdout') return userStdout
      if (prop === 'stdio') return wrappedStdio
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

async function createRemoteBridgeSocketDir(): Promise<string> {
  const id = randomBytes(12).toString('hex')
  const root = tmpdir()
  const prefix = join(root, `cc-stdio-${id}-`)
  const fits = Buffer.byteLength(join(`${prefix}XXXXXX`, 's')) < 104
  return mkdtemp(fits ? prefix : join('/tmp', `cc-stdio-${process.pid}-${id}-`))
}

export type RemoteStdioProxyBridge = {
  socketPath: string
  input: AsyncIterable<string>
  stop: () => void
}

/**
 * Remote child side: binds a private local Unix socket (`0700` dir, `0600`
 * socket) and bridges incoming HTTP requests over NDJSON stdout/stdin frames
 * back to the local host's `sshAuthProxy`.
 */
export async function startRemoteStdioProxyBridge(
  sourceInput: AsyncIterable<string>,
  options: {
    writeLine?: (line: string) => void
    setProviderEnv?: boolean
    registerExitCleanup?: boolean
  } = {},
): Promise<RemoteStdioProxyBridge> {
  const writeLine = options.writeLine ?? (line => writeToStdout(`${line}\n`))
  const dir = await createRemoteBridgeSocketDir()
  const socketPath = join(dir, 's')
  const pending = new Map<string, ServerResponse>()

  let inputEnded = false
  let inputError: unknown
  const queuedLines: string[] = []
  let waitingResolver:
    | { resolve: (result: IteratorResult<string>) => void; reject: (err: unknown) => void }
    | undefined

  const pushUserLine = (line: string) => {
    if (waitingResolver) {
      const r = waitingResolver
      waitingResolver = undefined
      r.resolve({ value: line, done: false })
    } else {
      queuedLines.push(line)
    }
  }

  const finishInput = (err?: unknown) => {
    if (inputEnded) return
    inputEnded = true
    inputError = err
    for (const [id, res] of pending) {
      pending.delete(id)
      if (!res.headersSent) {
        res.statusCode = 502
        res.setHeader('content-type', 'text/plain; charset=utf-8')
      }
      if (!res.writableEnded) {
        res.end('SSH stdio auth proxy stream closed')
      }
    }
    if (waitingResolver) {
      const r = waitingResolver
      waitingResolver = undefined
      if (err !== undefined) r.reject(err)
      else r.resolve({ value: undefined, done: true })
    }
  }

  const handleInboundFrame = (frame: RemoteInboundFrame) => {
    const res = pending.get(frame.id)
    if (!res) return
    if (frame.type === 'ssh_proxy_response_head') {
      if (!res.headersSent) {
        res.writeHead(frame.status, frame.statusText, frame.headers)
      }
      return
    }
    if (frame.type === 'ssh_proxy_response_chunk') {
      if (!res.writableEnded) {
        res.write(Buffer.from(frame.chunk_base64, 'base64'))
      }
      return
    }
    if (frame.type === 'ssh_proxy_response_end') {
      pending.delete(frame.id)
      if (!res.writableEnded) res.end()
      return
    }
    if (frame.type === 'ssh_proxy_response_error') {
      pending.delete(frame.id)
      if (!res.headersSent) {
        res.statusCode = 502
        res.setHeader('content-type', 'text/plain; charset=utf-8')
      }
      if (!res.writableEnded) {
        res.end(`SSH stdio auth proxy error: ${frame.error}`)
      }
    }
  }

  // Pump stdin immediately in the background so proxy responses are delivered
  // even while the SDK consumer is awaiting an HTTP request.
  void (async () => {
    let buffer = ''
    try {
      for await (const block of sourceInput) {
        buffer += block
        let nl = buffer.indexOf('\n')
        while (nl !== -1) {
          const line = buffer.slice(0, nl)
          buffer = buffer.slice(nl + 1)
          const frame = parseRemoteInboundFrame(line)
          if (frame) handleInboundFrame(frame)
          else pushUserLine(`${line}\n`)
          nl = buffer.indexOf('\n')
        }
      }
      if (buffer.length > 0) {
        const frame = parseRemoteInboundFrame(buffer)
        if (frame) handleInboundFrame(frame)
        else pushUserLine(buffer)
      }
      finishInput()
    } catch (err) {
      finishInput(err)
    }
  })()

  const filteredInput: AsyncIterable<string> = {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<string>> {
          if (queuedLines.length > 0) {
            return Promise.resolve({ value: queuedLines.shift()!, done: false })
          }
          if (inputEnded) {
            if (inputError !== undefined) return Promise.reject(inputError)
            return Promise.resolve({ value: undefined, done: true })
          }
          return new Promise<IteratorResult<string>>((resolve, reject) => {
            waitingResolver = { resolve, reject }
          })
        },
      }
    },
  }

  const server = createServer((req, res) => {
    const id = randomUUID()
    const chunks: Buffer[] = []
    let size = 0
    let tooLarge = false

    req.on('data', (chunk: Buffer | string) => {
      if (tooLarge) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > MAX_STDIO_PROXY_BODY_BYTES) {
        tooLarge = true
        res.statusCode = 413
        res.setHeader('content-type', 'text/plain; charset=utf-8')
        res.end(`SSH stdio proxy request body exceeds ${MAX_STDIO_PROXY_BODY_BYTES} bytes`)
        return
      }
      chunks.push(buf)
    })

    req.on('end', () => {
      if (tooLarge || res.writableEnded) return
      if (inputEnded) {
        res.statusCode = 502
        res.setHeader('content-type', 'text/plain; charset=utf-8')
        res.end('SSH stdio auth proxy stream closed')
        return
      }
      pending.set(id, res)
      res.on('close', () => {
        if (!res.writableEnded && pending.delete(id)) {
          writeLine(JSON.stringify({ type: 'ssh_proxy_abort', id }))
        }
      })
      const bodyBuf = chunks.length > 0 ? Buffer.concat(chunks, size) : undefined
      const frame: StdioProxyRequestFrame = {
        type: 'ssh_proxy_request',
        id,
        method: req.method ?? 'POST',
        path: req.url || '/',
        headers: sanitizeHeaders(req.headers),
        ...(bodyBuf && bodyBuf.length > 0
          ? { body_base64: bodyBuf.toString('base64') }
          : {}),
      }
      writeLine(JSON.stringify(frame))
    })
  })

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening)
        reject(err)
      }
      const onListening = () => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(socketPath)
    })
    chmodSync(socketPath, 0o600)
  } catch (err) {
    rmSync(dir, { recursive: true, force: true })
    throw err
  }

  if (options.setProviderEnv !== false) {
    // Clear so any nested stream-json child `claude` spawned by tools/hooks
    // does not start a second orphaned stdio bridge and deadlock.
    delete process.env.CLAUDE_CODE_SSH_STDIO_PROXY
    if (process.env.CLAUDE_CODE_USE_OPENAI === '1') {
      process.env.CLAUDE_CODE_OPENAI_UNIX_SOCKET = socketPath
    } else if (process.env.CLAUDE_CODE_USE_GEMINI === '1') {
      process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET = socketPath
    } else {
      process.env.ANTHROPIC_UNIX_SOCKET = socketPath
    }
  }

  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    for (const [id, res] of pending) {
      pending.delete(id)
      if (!res.writableEnded) res.end()
    }
    server.close()
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch (err) {
      logForDebugging(
        `[SSH] stdio bridge cleanup failed path=${dir} detail=${err instanceof Error ? err.message : String(err)}`,
        { level: 'error' },
      )
    }
  }

  if (options.registerExitCleanup !== false) {
    registerCleanup(async () => {
      stop()
    })
  }

  logForDebugging(`[SSH] remote stdio proxy bridge ready socketPath=${socketPath}`)
  return { socketPath, input: filteredInput, stop }
}
