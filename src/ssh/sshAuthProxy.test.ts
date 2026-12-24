import assert from 'node:assert/strict'
import { request } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'bun:test'
import { resolveSSHAuthProxyOptions, startSSHAuthProxy } from './sshAuthProxy.js'
import { saveOpenAIAuth } from '../services/openai-oauth/storage.js'
import {
  getChatGPTOAuthInfo,
  getGeminiApiKey,
  getGeminiAuthInfo,
  getOpenAIAuthInfo,
} from '../utils/auth.js'
import { getSessionSettingsCache, resetSettingsCache, setSessionSettingsCache } from '../utils/settings/settingsCache.js'

function requestUnixSocket(
  socketPath: string,
  headers: Record<string, string>,
  path = '/v1/messages?beta=true',
  body = '{"model":"test"}',
): Promise<{
  statusCode: number
  body: string
  headers: Record<string, string | string[] | undefined>
}> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        method: 'POST',
        path,
        headers,
      },
      res => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', chunk => {
          body += chunk
        })
        res.on('end', () =>
          resolve({
            statusCode: res.statusCode ?? 0,
            body,
            headers: res.headers,
          }),
        )
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

describe('SSH auth proxy', () => {
  it('reads default and updated Codex versions for each proxied request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-versions-'))
    const keys = ['HOME', 'CLAUDE_CODE_USE_OPENAI', 'OPENAI_AUTH_TOKEN', 'OPENAI_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
    const previousEnv = keys.map(key => process.env[key])
    const previousSettings = getSessionSettingsCache()
    let proxy: Awaited<ReturnType<typeof startSSHAuthProxy>> | undefined
    try {
      process.env.HOME = dir
      process.env.CLAUDE_CODE_USE_OPENAI = '1'
      for (const key of keys.slice(2)) delete process.env[key]
      await saveOpenAIAuth({ auth_mode: 'chatgpt', tokens: { access_token: 'fake-token', account_id: 'fake-account' }, last_refresh: new Date().toISOString() }, { homeDir: dir })
      setSessionSettingsCache({ settings: {}, errors: [] })
      const versions: Array<string | null> = []
      proxy = await startSSHAuthProxy({
        ...resolveSSHAuthProxyOptions(), socketPath: join(dir, 'proxy.sock'),
        fetch: async (_input, init) => {
          versions.push(new Headers(init?.headers).get('version'))
          return new Response(null, { status: 204 })
        },
      })
      assert.equal((await requestUnixSocket(proxy.socketPath, {}, '/responses')).statusCode, 204)
      setSessionSettingsCache({ settings: { versionNumber: { CodexVersion: 'ssh-next' } }, errors: [] })
      assert.equal((await requestUnixSocket(proxy.socketPath, {}, '/responses')).statusCode, 204)
      assert.deepEqual(versions, ['0.170.0', 'ssh-next'])
    } finally {
      proxy?.stop()
      for (const [index, key] of keys.entries()) {
        if (previousEnv[index] === undefined) delete process.env[key]
        else process.env[key] = previousEnv[index]
      }
      getOpenAIAuthInfo.cache.clear?.()
      getChatGPTOAuthInfo.cache.clear?.()
      if (previousSettings) setSessionSettingsCache(previousSettings)
      else resetSettingsCache()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('injects validated local gateway headers after stripping remote credentials', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    const previousHeaders = process.env.ANTHROPIC_CUSTOM_HEADERS
    process.env.ANTHROPIC_CUSTOM_HEADERS =
      'x-local-gateway: local-value\nx-client-region: test-region'
    let observedHeaders: Headers | undefined
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      provider: 'anthropic',
      getAuth: () => ({
        kind: 'api-key',
        headers: { 'x-api-key': 'local-key' },
      }),
      fetch: async (_input, init) => {
        observedHeaders = new Headers(init?.headers)
        return new Response(null, { status: 204 })
      },
    })

    try {
      const response = await requestUnixSocket(proxy.socketPath, {
        'x-api-key': 'remote-key',
        cookie: 'remote-cookie',
        'x-local-gateway': 'remote-value',
      })
      assert.equal(response.statusCode, 204, response.body)
      assert.equal(observedHeaders?.get('x-api-key'), 'local-key')
      assert.equal(observedHeaders?.get('x-local-gateway'), 'local-value')
      assert.equal(observedHeaders?.get('x-client-region'), 'test-region')
      assert.equal(observedHeaders?.has('cookie'), false)
    } finally {
      proxy.stop()
      if (previousHeaders === undefined) {
        delete process.env.ANTHROPIC_CUSTOM_HEADERS
      } else {
        process.env.ANTHROPIC_CUSTOM_HEADERS = previousHeaders
      }
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects local custom headers that can override routing or auth', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    const previousHeaders = process.env.ANTHROPIC_CUSTOM_HEADERS
    try {
      for (const value of [
        'authorization: local-override',
        'host: attacker.invalid',
        'connection: close',
        'x-safe: value\rforged: value',
      ]) {
        process.env.ANTHROPIC_CUSTOM_HEADERS = value
        await assert.rejects(
          startSSHAuthProxy({
            socketPath: join(dir, 'proxy.sock'),
            provider: 'anthropic',
            getAuth: () => ({
              kind: 'api-key',
              headers: { 'x-api-key': 'local-key' },
            }),
            fetch: async () => new Response(null, { status: 204 }),
          }).then(unexpectedProxy => {
            unexpectedProxy.stop()
            throw new Error('accepted invalid ANTHROPIC_CUSTOM_HEADERS')
          }),
          /Invalid ANTHROPIC_CUSTOM_HEADERS/,
        )
      }
    } finally {
      if (previousHeaders === undefined) {
        delete process.env.ANTHROPIC_CUSTOM_HEADERS
      } else {
        process.env.ANTHROPIC_CUSTOM_HEADERS = previousHeaders
      }
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('applies explicit local transport options to upstream fetches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    let observedProxy: string | undefined
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      provider: 'anthropic',
      getAuth: () => ({
        kind: 'api-key',
        headers: { 'x-api-key': 'local-key' },
      }),
      getFetchOptions: () => ({ proxy: 'http://local-proxy.test:8080' }),
      fetch: async (_input, init) => {
        observedProxy = (init as RequestInit & { proxy?: string }).proxy
        return new Response(null, { status: 204 })
      },
    })

    try {
      const response = await requestUnixSocket(proxy.socketPath, {})
      assert.equal(response.statusCode, 204, response.body)
      assert.equal(observedProxy, 'http://local-proxy.test:8080')
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('forwards only OpenAI Responses requests with local Platform auth', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    let observedUrl = ''
    let observedHeaders: Headers | undefined
    let fetches = 0
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      provider: 'openai',
      upstream: 'https://api.openai.com/v1',
      getAuth: () => ({
        kind: 'api-key',
        headers: { authorization: 'Bearer local-openai-key' },
      }),
      fetch: async (input, init) => {
        fetches++
        observedUrl = String(input)
        observedHeaders = new Headers(init?.headers)
        return new Response('ok', { status: 200 })
      },
    })

    try {
      const response = await requestUnixSocket(
        proxy.socketPath,
        {
          authorization: 'Bearer remote-token',
          'x-api-key': 'remote-key',
          'chatgpt-account-id': 'remote-account',
          'content-type': 'application/json',
        },
        '/responses',
      )

      assert.equal(response.statusCode, 200, response.body)
      assert.equal(response.body, 'ok')
      assert.equal(observedUrl, 'https://api.openai.com/v1/responses')
      assert.equal(observedHeaders?.get('authorization'), 'Bearer local-openai-key')
      assert.equal(observedHeaders?.has('x-api-key'), false)
      assert.equal(observedHeaders?.has('chatgpt-account-id'), false)
      assert.equal(observedHeaders?.get('host'), 'api.openai.com')

      const rejected = await requestUnixSocket(
        proxy.socketPath,
        { authorization: 'Bearer remote-token' },
        '/v1/files',
      )
      assert.equal(rejected.statusCode, 404, rejected.body)
      assert.equal(fetches, 1)
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('injects local ChatGPT OAuth and account headers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    let observedUrl = ''
    let observedHeaders: Headers | undefined
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      provider: 'openai',
      upstream: 'https://chatgpt.com/backend-api/codex',
      getAuth: () => ({
        kind: 'oauth',
        headers: {
          authorization: 'Bearer local-chatgpt-token',
          'chatgpt-account-id': 'local-account',
          origin: 'https://chatgpt.com',
        },
      }),
      fetch: async (input, init) => {
        observedUrl = String(input)
        observedHeaders = new Headers(init?.headers)
        return new Response(null, { status: 204 })
      },
    })

    try {
      const response = await requestUnixSocket(
        proxy.socketPath,
        {
          authorization: 'Bearer remote-token',
          'chatgpt-account-id': 'remote-account',
          origin: 'https://attacker.invalid',
        },
        '/responses',
      )
      assert.equal(response.statusCode, 204, response.body)
      assert.equal(
        observedUrl,
        'https://chatgpt.com/backend-api/codex/responses',
      )
      assert.equal(
        observedHeaders?.get('authorization'),
        'Bearer local-chatgpt-token',
      )
      assert.equal(observedHeaders?.get('chatgpt-account-id'), 'local-account')
      assert.equal(observedHeaders?.get('origin'), 'https://chatgpt.com')
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects oversized request bodies before authentication or upstream fetch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    let authCalls = 0
    let fetches = 0
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      provider: 'openai',
      upstream: 'https://api.openai.com/v1',
      getAuth: () => {
        authCalls++
        return {
          kind: 'api-key',
          headers: { authorization: 'Bearer local-key' },
        }
      },
      fetch: async () => {
        fetches++
        return new Response(null, { status: 204 })
      },
    })

    try {
      authCalls = 0
      const response = await requestUnixSocket(
        proxy.socketPath,
        { 'content-type': 'application/json' },
        '/responses',
        'x'.repeat(33 * 1024 * 1024),
      )
      assert.equal(response.statusCode, 413, response.body)
      assert.equal(authCalls, 0)
      assert.equal(fetches, 0)
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects non-loopback plaintext OpenAI upstreams', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    try {
      await assert.rejects(
        startSSHAuthProxy({
          socketPath: join(dir, 'proxy.sock'),
          provider: 'openai',
          upstream: 'http://gateway.example.test/v1',
          getAuth: () => ({
            kind: 'api-key',
            headers: { authorization: 'Bearer local-key' },
          }),
        }),
        /requires HTTPS for non-loopback upstreams/,
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('only forwards Anthropic message and token-count requests', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    let authCalls = 0
    const observedUrls: string[] = []
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      provider: 'anthropic',
      getAuth: () => {
        authCalls++
        return {
          kind: 'oauth',
          headers: { authorization: 'Bearer local-token' },
        }
      },
      fetch: async input => {
        observedUrls.push(String(input))
        return new Response(null, { status: 204 })
      },
    })

    try {
      authCalls = 0
      const messages = await requestUnixSocket(
        proxy.socketPath,
        {},
        '/v1/messages?beta=true',
      )
      const countTokens = await requestUnixSocket(
        proxy.socketPath,
        {},
        '/v1/messages/count_tokens?beta=true',
      )
      const files = await requestUnixSocket(
        proxy.socketPath,
        {},
        '/v1/files',
      )
      const arbitrary = await requestUnixSocket(
        proxy.socketPath,
        {},
        '/v1/organizations',
      )

      assert.equal(messages.statusCode, 204, messages.body)
      assert.equal(countTokens.statusCode, 204, countTokens.body)
      assert.equal(files.statusCode, 404, files.body)
      assert.equal(arbitrary.statusCode, 404, arbitrary.body)
      assert.deepEqual(observedUrls, [
        'https://api.anthropic.com/v1/messages?beta=true',
        'https://api.anthropic.com/v1/messages/count_tokens?beta=true',
      ])
      assert.equal(authCalls, 2)
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('strips remote credentials and injects local OAuth auth', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    let observedUrl = ''
    let observedHeaders: Headers | undefined
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      getAuth: () => ({
        kind: 'oauth',
        headers: {
          authorization: 'Bearer local-token',
          'anthropic-beta': 'oauth-beta',
        },
      }),
      fetch: async (input, init) => {
        observedUrl = String(input)
        observedHeaders = new Headers(init?.headers)
        return new Response('ok', {
          status: 201,
          headers: { 'set-cookie': 'local-session=secret' },
        })
      },
    })

    try {
      const response = await requestUnixSocket(proxy.socketPath, {
        host: 'untrusted.example',
        authorization: 'Bearer remote-token',
        'x-api-key': 'remote-key',
        cookie: 'remote-session=untrusted',
        'content-type': 'application/json',
      })

      assert.equal(response.statusCode, 201, response.body)
      assert.equal(response.body, 'ok')
      assert.equal(observedUrl, 'https://api.anthropic.com/v1/messages?beta=true')
      assert.equal(observedHeaders?.get('authorization'), 'Bearer local-token')
      assert.equal(observedHeaders?.has('x-api-key'), false)
      assert.equal(observedHeaders?.has('cookie'), false)
      assert.equal(observedHeaders?.get('host'), 'api.anthropic.com')
      assert.equal(response.headers['set-cookie'], undefined)
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('injects local API key auth', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    let observedHeaders: Headers | undefined
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      getAuth: () => ({
        kind: 'api-key',
        headers: { 'x-api-key': 'local-key' },
      }),
      fetch: async (_input, init) => {
        observedHeaders = new Headers(init?.headers)
        return new Response(null, { status: 204 })
      },
    })

    try {
      const response = await requestUnixSocket(proxy.socketPath, {})
      assert.equal(response.statusCode, 204, response.body)
      assert.equal(observedHeaders?.get('x-api-key'), 'local-key')
      assert.equal(observedHeaders?.has('authorization'), false)
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('forwards to a configured Anthropic gateway with bearer auth', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-proxy-test-'))
    let observedUrl = ''
    let observedHeaders: Headers | undefined
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      upstream: 'https://gateway.example.test/anthropic',
      getAuth: () => ({
        kind: 'api-key',
        headers: { authorization: 'Bearer gateway-token' },
      }),
      fetch: async (input, init) => {
        observedUrl = String(input)
        observedHeaders = new Headers(init?.headers)
        return new Response(null, { status: 204 })
      },
    })

    try {
      const response = await requestUnixSocket(proxy.socketPath, {
        authorization: 'Bearer remote-token',
        'x-api-key': 'remote-key',
      })
      assert.equal(response.statusCode, 204, response.body)
      assert.equal(
        observedUrl,
        'https://gateway.example.test/anthropic/v1/messages?beta=true',
      )
      assert.equal(
        observedHeaders?.get('authorization'),
        'Bearer gateway-token',
      )
      assert.equal(observedHeaders?.has('x-api-key'), false)
      assert.equal(observedHeaders?.get('host'), 'gateway.example.test')
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('forwards Gemini inference routes, strips remote x-goog-api-key and key query param, and injects local key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-gemini-proxy-'))
    const observed: Array<{ url: string; headers: Headers }> = []
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      provider: 'gemini',
      upstream: 'https://generativelanguage.googleapis.com/v1beta',
      getAuth: () => ({
        kind: 'api-key',
        headers: { 'x-goog-api-key': 'local-gemini-key' },
      }),
      fetch: async (input, init) => {
        observed.push({
          url: String(input),
          headers: new Headers(init?.headers),
        })
        return new Response('ok', { status: 200 })
      },
    })

    try {
      const streamRes = await requestUnixSocket(
        proxy.socketPath,
        {
          'x-goog-api-key': 'remote-forged-key',
          authorization: 'Bearer remote-token',
          cookie: 'remote-cookie',
          'content-type': 'application/json',
        },
        '/models/gemini-2.5-pro:streamGenerateContent?alt=sse&key=attacker-key',
      )
      const countRes = await requestUnixSocket(
        proxy.socketPath,
        { 'content-type': 'application/json' },
        '/models/gemini-2.5-pro:countTokens',
      )
      const cacheRes = await requestUnixSocket(
        proxy.socketPath,
        { 'content-type': 'application/json' },
        '/cachedContents',
      )
      const rejectedOther = await requestUnixSocket(
        proxy.socketPath,
        {},
        '/v1/messages',
      )
      const rejectedTraversal = await requestUnixSocket(
        proxy.socketPath,
        {},
        '/models/..:generateContent',
      )

      assert.equal(streamRes.statusCode, 200, streamRes.body)
      assert.equal(countRes.statusCode, 200, countRes.body)
      assert.equal(cacheRes.statusCode, 200, cacheRes.body)
      assert.equal(rejectedOther.statusCode, 404, rejectedOther.body)
      assert.equal(rejectedTraversal.statusCode, 404, rejectedTraversal.body)
      assert.deepEqual(
        observed.map(entry => entry.url),
        [
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse',
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:countTokens',
          'https://generativelanguage.googleapis.com/v1beta/cachedContents',
        ],
      )
      assert.equal(
        observed[0]?.headers.get('x-goog-api-key'),
        'local-gemini-key',
      )
      assert.equal(observed[0]?.headers.has('authorization'), false)
      assert.equal(observed[0]?.headers.has('cookie'), false)
      assert.equal(
        observed[0]?.headers.get('host'),
        'generativelanguage.googleapis.com',
      )
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('resolves Gemini provider options from GEMINI_API_KEY and GEMINI_BASE_URL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-gemini-resolve-'))
    const keys = [
      'HOME',
      'CLAUDE_CODE_USE_GEMINI',
      'CLAUDE_CODE_USE_OPENAI',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_VERTEX',
      'CLAUDE_CODE_USE_FOUNDRY',
      'GEMINI_API_KEY',
      'GEMINI_BASE_URL',
    ]
    const previousEnv = keys.map(key => process.env[key])
    try {
      process.env.HOME = dir
      process.env.CLAUDE_CODE_USE_GEMINI = '1'
      for (const key of keys.slice(2)) delete process.env[key]
      process.env.GEMINI_API_KEY = 'AIza-local-ssh-key'
      process.env.GEMINI_BASE_URL = 'https://gemini-gw.example.test/proxy/'

      const resolved = resolveSSHAuthProxyOptions()
      assert.equal(resolved.provider, 'gemini')
      assert.equal(resolved.upstream, 'https://gemini-gw.example.test/proxy/v1beta')
      const auth = await resolved.getAuth()
      assert.deepEqual(auth, {
        kind: 'api-key',
        headers: { 'x-goog-api-key': 'AIza-local-ssh-key' },
      })

      // Falls back to ~/.gemini/auth.json when env vars are unset
      delete process.env.GEMINI_API_KEY
      delete process.env.GEMINI_BASE_URL
      const { saveGeminiAuth } = await import('../services/gemini-auth/storage.js')
      await saveGeminiAuth(
        {
          apiKey: 'AIza-file-ssh-key',
          baseUrl: 'https://gemini-file.example.test',
        },
        { homeDir: dir },
      )
      const resolvedFromFile = resolveSSHAuthProxyOptions()
      assert.equal(resolvedFromFile.provider, 'gemini')
      assert.equal(
        resolvedFromFile.upstream,
        'https://gemini-file.example.test/v1beta',
      )
      assert.deepEqual(await resolvedFromFile.getAuth(), {
        kind: 'api-key',
        headers: { 'x-goog-api-key': 'AIza-file-ssh-key' },
      })

      // Missing key (no env and no auth.json) throws a clear error
      await rm(join(dir, '.gemini'), { recursive: true, force: true })
      await assert.rejects(resolvedFromFile.getAuth(), /No Gemini API key found/)

      // Rejects plaintext non-loopback Gemini upstream
      process.env.GEMINI_API_KEY = 'AIza-local-ssh-key'
      process.env.GEMINI_BASE_URL = 'http://gemini-gw.example.test'
      assert.throws(
        () => resolveSSHAuthProxyOptions(),
        /requires HTTPS for non-loopback upstreams/,
      )
    } finally {
      for (const [index, key] of keys.entries()) {
        if (previousEnv[index] === undefined) delete process.env[key]
        else process.env[key] = previousEnv[index]
      }
      getGeminiAuthInfo.cache.clear?.()
      getGeminiApiKey.cache.clear?.()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('starts an authenticated loopback TCP listener that rejects missing/invalid tokens and strips proxy tokens upstream', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-tcp-proxy-'))
    const observed: Array<{ url: string; headers: Headers }> = []
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      provider: 'anthropic',
      upstream: 'https://api.anthropic.test',
      getAuth: () => ({
        kind: 'api-key',
        headers: { 'x-api-key': 'real-local-key' },
      }),
      fetch: async (input, init) => {
        observed.push({ url: String(input), headers: new Headers(init?.headers) })
        return new Response('{"ok":true}', { status: 200 })
      },
    })

    try {
      assert.equal(typeof proxy.startTcpListener, 'function')
      const tcp = await proxy.startTcpListener!()
      assert.ok(tcp.port > 0 && tcp.port <= 65535)
      assert.match(tcp.token, /^[0-9a-f]{64}$/)

      const base = `http://127.0.0.1:${tcp.port}`
      const unauth = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        body: '{}',
      })
      assert.equal(unauth.status, 403)
      const wrong = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: { 'x-claude-ssh-proxy-token': '0'.repeat(64) },
        body: '{}',
      })
      assert.equal(wrong.status, 403)
      assert.equal(observed.length, 0)

      // Dedicated proxy token header
      const okHeader = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: {
          'x-claude-ssh-proxy-token': tcp.token,
          'x-api-key': 'placeholder',
        },
        body: '{}',
      })
      assert.equal(okHeader.status, 200)
      assert.equal(observed[0]?.headers.get('x-api-key'), 'real-local-key')
      assert.equal(observed[0]?.headers.get('x-claude-ssh-proxy-token'), null)

      // Placeholder x-api-key carrying the session token also authenticates
      const okKey = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': tcp.token },
        body: '{}',
      })
      assert.equal(okKey.status, 200)
      assert.equal(observed[1]?.headers.get('x-api-key'), 'real-local-key')
    } finally {
      proxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('normalizes /v1/responses and /v1beta/* paths over loopback TCP for OpenAI and Gemini proxies', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-ssh-tcp-routes-'))
    const openaiUrls: string[] = []
    const geminiUrls: string[] = []
    const openaiProxy = await startSSHAuthProxy({
      socketPath: join(dir, 'openai.sock'),
      provider: 'openai',
      upstream: 'https://api.openai.test/v1',
      getAuth: () => ({
        kind: 'api-key',
        headers: { authorization: 'Bearer real-openai' },
      }),
      fetch: async input => {
        openaiUrls.push(String(input))
        return new Response(null, { status: 204 })
      },
    })
    const geminiProxy = await startSSHAuthProxy({
      socketPath: join(dir, 'gemini.sock'),
      provider: 'gemini',
      upstream: 'https://generativelanguage.googleapis.test/v1beta',
      getAuth: () => ({
        kind: 'api-key',
        headers: { 'x-goog-api-key': 'real-gemini' },
      }),
      fetch: async input => {
        geminiUrls.push(String(input))
        return new Response(null, { status: 204 })
      },
    })

    try {
      const openaiTcp = await openaiProxy.startTcpListener!()
      const oRes = await fetch(`http://127.0.0.1:${openaiTcp.port}/v1/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${openaiTcp.token}` },
        body: '{}',
      })
      assert.equal(oRes.status, 204)
      assert.deepEqual(openaiUrls, ['https://api.openai.test/v1/responses'])

      const geminiTcp = await geminiProxy.startTcpListener!()
      const gRes = await fetch(
        `http://127.0.0.1:${geminiTcp.port}/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: { 'x-goog-api-key': geminiTcp.token },
          body: '{}',
        },
      )
      assert.equal(gRes.status, 204)
      assert.deepEqual(geminiUrls, [
        'https://generativelanguage.googleapis.test/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse',
      ])
    } finally {
      openaiProxy.stop()
      geminiProxy.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
