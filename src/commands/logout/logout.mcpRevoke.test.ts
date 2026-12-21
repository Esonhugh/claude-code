import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import axios from 'axios'
import { revokeRecentMcpTokensOnLogout } from '../../services/mcp/auth.js'
import * as secureStorageModule from '../../utils/secureStorage/index.js'
import {
  formatUnrevokedMcpServersWarning,
  performLogout,
  performProviderLogout,
} from './logout.js'

describe('Issue #1760 Item 4.3: /logout & claude auth logout MCP OAuth revocation', () => {
  let storedBlob: Record<string, unknown> | undefined
  let deleteCalledCount = 0
  let revokedCalls: Array<{
    endpoint: string
    token: string
    hint: string
    timeout?: number
  }> = []

  let storageSpy: ReturnType<typeof spyOn>
  let fetchSpy: ReturnType<typeof spyOn>
  let axiosPostSpy: ReturnType<typeof spyOn>

  beforeEach(() => {
    deleteCalledCount = 0
    revokedCalls = []
    storedBlob = undefined

    const fakeStorage = {
      name: 'memory-test',
      read: () => storedBlob,
      readAsync: async () => storedBlob,
      update: (next: Record<string, unknown>) => {
        storedBlob = next
      },
      delete: () => {
        deleteCalledCount++
        storedBlob = undefined
      },
    }
    storageSpy = spyOn(
      secureStorageModule,
      'getSecureStorage',
    ).mockReturnValue(fakeStorage as never)
  })

  afterEach(() => {
    storageSpy?.mockRestore()
    fetchSpy?.mockRestore()
    axiosPostSpy?.mockRestore()
  })

  test('revokes active tokens concurrently before wiping storage, skips discovery-only and expired refresh-less entries, and warns on unrevoked servers', async () => {
    const now = Date.now()
    storedBlob = {
      mcpOAuth: {
        // 1. Healthy server supporting RFC 7009 revocation
        'good-srv|1111': {
          serverName: 'good-srv',
          serverUrl: 'https://good.example.test/mcp',
          accessToken: 'good-access',
          refreshToken: 'good-refresh',
          clientId: 'cid-good',
          expiresAt: now + 3600_000,
          updatedAt: now - 1000,
          discoveryState: {
            authorizationServerUrl: 'https://auth.good.example.test',
          },
        },
        // 2. Server whose AS metadata lacks revocation_endpoint -> warn!
        'no-revoke-srv|2222': {
          serverName: 'no-revoke-srv',
          serverUrl: 'https://norevoke.example.test/mcp',
          accessToken: 'nr-access',
          refreshToken: 'nr-refresh',
          clientId: 'cid-nr',
          expiresAt: now + 3600_000,
          updatedAt: now - 1000,
          discoveryState: {
            authorizationServerUrl: 'https://auth.norevoke.example.test',
          },
        },
        // 3. Server whose revocation endpoint returns 500 -> warn!
        'failing-srv|3333': {
          serverName: 'failing-srv',
          serverUrl: 'https://fail.example.test/mcp',
          accessToken: 'fail-access',
          clientId: 'cid-fail',
          expiresAt: now + 3600_000,
          updatedAt: now - 1000,
          discoveryState: {
            authorizationServerUrl: 'https://auth.fail.example.test',
          },
        },
        // 4. Discovery-only placeholder ({ accessToken: '', expiresAt: 0 }) -> must skip silently!
        'discovery-only|4444': {
          serverName: 'discovery-only',
          serverUrl: 'https://disc.example.test/mcp',
          accessToken: '',
          expiresAt: 0,
        },
        // 5. Expired access-only token without refreshToken -> must skip silently!
        'expired-only|5555': {
          serverName: 'expired-only',
          serverUrl: 'https://expired.example.test/mcp',
          accessToken: 'old-expired-access',
          expiresAt: now - 60_000,
        },
      },
    }

    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
      input: string | URL | Request,
    ) => {
      const url = String(input)
      if (url.includes('auth.good.example.test')) {
        if (url.includes('oauth-protected-resource')) {
          return new Response('not found', { status: 404 })
        }
        return new Response(
          JSON.stringify({
            issuer: 'https://auth.good.example.test',
            authorization_endpoint: 'https://auth.good.example.test/authorize',
            token_endpoint: 'https://auth.good.example.test/token',
            revocation_endpoint: 'https://auth.good.example.test/revoke',
            response_types_supported: ['code'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('auth.norevoke.example.test')) {
        if (url.includes('oauth-protected-resource')) {
          return new Response('not found', { status: 404 })
        }
        return new Response(
          JSON.stringify({
            issuer: 'https://auth.norevoke.example.test',
            authorization_endpoint:
              'https://auth.norevoke.example.test/authorize',
            token_endpoint: 'https://auth.norevoke.example.test/token',
            response_types_supported: ['code'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('auth.fail.example.test')) {
        if (url.includes('oauth-protected-resource')) {
          return new Response('not found', { status: 404 })
        }
        return new Response(
          JSON.stringify({
            issuer: 'https://auth.fail.example.test',
            authorization_endpoint: 'https://auth.fail.example.test/authorize',
            token_endpoint: 'https://auth.fail.example.test/token',
            revocation_endpoint: 'https://auth.fail.example.test/revoke',
            response_types_supported: ['code'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('unexpected host', { status: 500 })
    }) as unknown as typeof fetch)

    axiosPostSpy = spyOn(axios, 'post').mockImplementation((async (
      endpoint: string,
      data: URLSearchParams,
      config?: { timeout?: number },
    ) => {
      if (endpoint.includes('auth.fail.example.test')) {
        throw new Error('HTTP 503 Service Unavailable')
      }
      // Storage must NOT have been wiped yet while revocation runs!
      expect(deleteCalledCount).toBe(0)
      revokedCalls.push({
        endpoint,
        token: data.get('token') ?? '',
        hint: data.get('token_type_hint') ?? '',
        timeout: config?.timeout,
      })
      return { status: 200, data: {} }
    }) as typeof axios.post)

    const prevGemini = process.env.CLAUDE_CODE_USE_GEMINI
    const prevOpenAI = process.env.CLAUDE_CODE_USE_OPENAI
    delete process.env.CLAUDE_CODE_USE_GEMINI
    delete process.env.CLAUDE_CODE_USE_OPENAI
    try {
      let unrevoked: string[] = []
      const provider = await performProviderLogout({
        clearOnboarding: false,
        revokeMcpTokens: true,
        onMcpRevocationResult: r => {
          unrevoked = r.unrevokedServerNames
        },
      })
      expect(provider).toBe('anthropic')
      expect(deleteCalledCount).toBe(1)

      // good-srv revoked refresh_token first, then access_token, each with 5000ms timeout
      expect(revokedCalls).toEqual([
        {
          endpoint: 'https://auth.good.example.test/revoke',
          token: 'good-refresh',
          hint: 'refresh_token',
          timeout: 5000,
        },
        {
          endpoint: 'https://auth.good.example.test/revoke',
          token: 'good-access',
          hint: 'access_token',
          timeout: 5000,
        },
      ])

      // Only failing-srv and no-revoke-srv are reported as unrevoked (never discovery-only or expired-only!)
      expect(unrevoked).toEqual(['failing-srv', 'no-revoke-srv'])
      const warning = formatUnrevokedMcpServersWarning(unrevoked)
      expect(warning).toContain('failing-srv, no-revoke-srv')
    } finally {
      if (prevGemini !== undefined) process.env.CLAUDE_CODE_USE_GEMINI = prevGemini
      if (prevOpenAI !== undefined) process.env.CLAUDE_CODE_USE_OPENAI = prevOpenAI
    }
  })

  test('performLogout without revokeMcpTokens (used by installOAuthTokens during login) NEVER revokes MCP tokens', async () => {
    storedBlob = {
      mcpOAuth: {
        'active-srv|1111': {
          serverName: 'active-srv',
          serverUrl: 'https://active.example.test/mcp',
          accessToken: 'live-access',
          refreshToken: 'live-refresh',
          expiresAt: Date.now() + 3600_000,
        },
      },
    }

    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((() => {
      throw new Error('fetch should not be called during login performLogout')
    }) as unknown as typeof fetch)
    axiosPostSpy = spyOn(axios, 'post').mockImplementation((() => {
      throw new Error('axios.post should not be called during login performLogout')
    }) as typeof axios.post)

    await performLogout({ clearOnboarding: false })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(axiosPostSpy).not.toHaveBeenCalled()
    expect(deleteCalledCount).toBe(1)

    // And when storage is empty, revokeRecentMcpTokensOnLogout returns empty list cleanly
    expect(await revokeRecentMcpTokensOnLogout()).toEqual({
      unrevokedServerNames: [],
    })
  })
})
