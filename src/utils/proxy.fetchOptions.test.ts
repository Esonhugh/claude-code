import { afterEach, expect, test } from 'bun:test'
import { getProxyFetchOptions } from './proxy.js'

const keys = [
  'https_proxy',
  'HTTPS_PROXY',
  'http_proxy',
  'HTTP_PROXY',
  'no_proxy',
  'NO_PROXY',
  'CLAUDE_CODE_SSH_PROXY_URL',
]
const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]))
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

// Official 2.1.292 fetch options take the target URL and skip the proxy for NO_PROXY hosts.
test('fetch options omit the proxy only for a target URL covered by NO_PROXY', () => {
  for (const key of keys) delete process.env[key]
  process.env.HTTPS_PROXY = 'http://proxy.test:3128'
  process.env.NO_PROXY = 'plugins.internal.test'
  expect(getProxyFetchOptions({ url: 'https://plugins.internal.test/p.zip' }).proxy).toBeUndefined()
  expect(getProxyFetchOptions({ url: 'https://public.test/p.zip' }).proxy).toBe('http://proxy.test:3128')
  expect(getProxyFetchOptions().proxy).toBe('http://proxy.test:3128')
})

test('fetch options bypass HTTP_PROXY for model API calls when CLAUDE_CODE_SSH_PROXY_URL is set', () => {
  for (const key of keys) delete process.env[key]
  process.env.HTTPS_PROXY = 'http://proxy.test:3128'
  process.env.CLAUDE_CODE_SSH_PROXY_URL = 'http://127.0.0.1:45123'
  expect(getProxyFetchOptions({ forAnthropicAPI: true }).proxy).toBeUndefined()
  expect(getProxyFetchOptions({ forOpenAIAPI: true }).proxy).toBeUndefined()
  expect(getProxyFetchOptions({ forGeminiAPI: true }).proxy).toBeUndefined()
  expect(getProxyFetchOptions({ url: 'https://public.test/p.zip' }).proxy).toBe('http://proxy.test:3128')
})
