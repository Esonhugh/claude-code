import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, it } from 'bun:test'
import { startSSHAuthProxy } from './sshAuthProxy.js'
import {
  attachLocalStdioProxyTunnel,
  startRemoteStdioProxyBridge,
} from './sshStdioTunnel.js'

function createFakeChild() {
  const proc = new EventEmitter() as EventEmitter & {
    stdin: PassThrough
    stdout: PassThrough
    stderr: PassThrough
    stdio: [PassThrough, PassThrough, PassThrough, null, null]
    exitCode: number | null
    signalCode: NodeJS.Signals | null
    killed: boolean
    kill: () => boolean
  }
  proc.stdin = new PassThrough()
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.stdio = [proc.stdin, proc.stdout, proc.stderr, null, null]
  proc.exitCode = null
  proc.signalCode = null
  proc.killed = false
  proc.kill = () => true
  return proc
}

function postUnix(
  socketPath: string,
  path: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { socketPath, method: 'POST', path, headers },
      res => {
        const chunks: Buffer[] = []
        res.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
          }),
        )
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

async function* readableToStrings(stream: PassThrough): AsyncGenerator<string> {
  stream.setEncoding('utf8')
  for await (const chunk of stream) {
    yield String(chunk)
  }
}

describe('SSH stdio auth proxy tunnel', () => {
  it('tunnels streaming HTTP requests over stdio while passing normal stream-json traffic through untouched', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-stdio-tunnel-'))
    const observedHeaders: Headers[] = []
    const observedBodies: string[] = []
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'local-auth.sock'),
      provider: 'anthropic',
      upstream: 'https://api.anthropic.test',
      getAuth: () => ({
        kind: 'api-key',
        headers: { 'x-api-key': 'host-secret-key' },
      }),
      fetch: async (_input, init) => {
        observedHeaders.push(new Headers(init?.headers))
        observedBodies.push(new TextDecoder().decode(init?.body as ArrayBuffer))
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: ping\ndata: {"n":1}\n\n'))
            controller.enqueue(new TextEncoder().encode('event: text\ndata: {"text":"你好🌍"}\n\n'))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      },
    })

    const rawProc = createFakeChild()
    const wrappedProc = attachLocalStdioProxyTunnel(rawProc as never, proxy.socketPath)
    const bridge = await startRemoteStdioProxyBridge(readableToStrings(rawProc.stdin), {
      writeLine: line => rawProc.stdout.write(`${line}\n`),
      setProviderEnv: false,
      registerExitCleanup: false,
    })

    try {
      const localSeenStdout: string[] = []
      wrappedProc.stdout?.on('data', chunk => {
        localSeenStdout.push(String(chunk))
      })

      // 1. User message written to wrapped stdin arrives on remote filtered input intact
      //    even when split across partial chunks while an HTTP proxy request runs concurrently.
      const userLine = JSON.stringify({ type: 'user', text: 'hello 你好' }) + '\n'
      wrappedProc.stdin?.write(userLine.slice(0, 12))

      const httpPromise = postUnix(
        bridge.socketPath,
        '/v1/messages?beta=true',
        { 'x-api-key': 'ssh-api-key-placeholder', 'content-type': 'application/json' },
        '{"model":"claude-test","messages":[{"role":"user","content":"hi"}]}',
      )

      wrappedProc.stdin?.write(userLine.slice(12))

      // 2. Normal assistant output (including literal text mentioning "ssh_proxy_request" and
      //    multi-byte CJK split mid-character across stdout chunks) passes straight through.
      const normalOut = Buffer.from(
        JSON.stringify({ type: 'assistant', text: '讨论 "ssh_proxy_request" 排布修复 🚀' }) + '\n',
        'utf8',
      )
      rawProc.stdout.write(normalOut.subarray(0, 20))
      rawProc.stdout.write(normalOut.subarray(20))

      const res = await httpPromise
      assert.equal(res.status, 200)
      assert.equal(res.headers['content-type'], 'text/event-stream')
      assert.equal(
        res.body,
        'event: ping\ndata: {"n":1}\n\nevent: text\ndata: {"text":"你好🌍"}\n\n',
      )
      assert.equal(observedHeaders.length, 1)
      assert.equal(observedHeaders[0]?.get('x-api-key'), 'host-secret-key')
      assert.equal(
        observedBodies[0],
        '{"model":"claude-test","messages":[{"role":"user","content":"hi"}]}',
      )

      // Verify remote consumer receives ONLY the user message (no ssh_proxy_response_* leak)
      const iter = bridge.input[Symbol.asyncIterator]()
      const firstRemote = await iter.next()
      assert.equal(firstRemote.done, false)
      assert.equal(firstRemote.value, userLine)

      // Verify local consumer receives ONLY the normal assistant message (no ssh_proxy_request leak)
      assert.equal(localSeenStdout.join(''), normalOut.toString('utf8'))
    } finally {
      bridge.stop()
      wrappedProc.stdin?.end()
      rawProc.stdout.end()
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('returns 502 cleanly when the stdio stream closes before a proxy response arrives', async () => {
    const stdin = new PassThrough()
    const bridge = await startRemoteStdioProxyBridge(readableToStrings(stdin), {
      writeLine: () => {
        // Close stdin immediately after receiving the request without sending a response.
        stdin.end()
      },
      setProviderEnv: false,
      registerExitCleanup: false,
    })

    try {
      const res = await postUnix(bridge.socketPath, '/v1/messages', {}, '{}')
      assert.equal(res.status, 502)
      assert.match(res.body, /stream closed/)
    } finally {
      bridge.stop()
    }
  })

  it('clears CLAUDE_CODE_SSH_STDIO_PROXY on bridge start so nested child processes do not inherit it', async () => {
    const prevProxy = process.env.CLAUDE_CODE_SSH_STDIO_PROXY
    const prevSocket = process.env.ANTHROPIC_UNIX_SOCKET
    process.env.CLAUDE_CODE_SSH_STDIO_PROXY = '1'
    const stdin = new PassThrough()
    const bridge = await startRemoteStdioProxyBridge(readableToStrings(stdin), {
      writeLine: () => {},
      registerExitCleanup: false,
    })
    try {
      assert.equal(process.env.CLAUDE_CODE_SSH_STDIO_PROXY, undefined)
      assert.equal(process.env.ANTHROPIC_UNIX_SOCKET, bridge.socketPath)
    } finally {
      bridge.stop()
      stdin.end()
      if (prevProxy === undefined) delete process.env.CLAUDE_CODE_SSH_STDIO_PROXY
      else process.env.CLAUDE_CODE_SSH_STDIO_PROXY = prevProxy
      if (prevSocket === undefined) delete process.env.ANTHROPIC_UNIX_SOCKET
      else process.env.ANTHROPIC_UNIX_SOCKET = prevSocket
    }
  })
})
