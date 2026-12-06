import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateGeminiBaseUrl } from '../../components/GeminiAuthFlow.js'
import {
  DEFAULT_GEMINI_BASE_URL,
  getGeminiApiKey,
  getGeminiAuthInfo,
  getGeminiBaseUrl,
} from '../../utils/auth.js'
import { shouldShowGeminiAutoLogin } from '../../utils/geminiAutoLogin.js'
import {
  clearGeminiAuthCaches,
  getGeminiAuthPath,
  saveGeminiAuth,
} from './storage.js'

const savedEnv = {
  CLAUDE_CODE_USE_GEMINI: process.env.CLAUDE_CODE_USE_GEMINI,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
  HOME: process.env.HOME,
}

let tempHome: string

beforeEach(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'claude-gemini-auth-'))
  process.env.HOME = tempHome
  delete process.env.CLAUDE_CODE_USE_GEMINI
  delete process.env.GEMINI_API_KEY
  delete process.env.GEMINI_BASE_URL
  clearGeminiAuthCaches()
})

afterEach(() => {
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
  clearGeminiAuthCaches()
  rmSync(tempHome, { recursive: true, force: true })
})

describe('Gemini auth storage, precedence, and proactive setup', () => {
  test('triggers proactive auto-login when CLAUDE_CODE_USE_GEMINI=1 and no API key exists', () => {
    expect(shouldShowGeminiAutoLogin()).toBe(false)

    process.env.CLAUDE_CODE_USE_GEMINI = '1'
    expect(shouldShowGeminiAutoLogin()).toBe(true)
    expect(getGeminiBaseUrl()).toBe(DEFAULT_GEMINI_BASE_URL)
  })

  test('saves GEMINI_API_KEY and GEMINI_BASE_URL to ~/.gemini/auth.json with mode 0600', async () => {
    process.env.CLAUDE_CODE_USE_GEMINI = '1'
    const authPath = await saveGeminiAuth({
      apiKey: 'AIzaSavedKey',
      baseUrl: 'https://my-gemini-proxy.example.com/',
    })

    expect(authPath).toBe(getGeminiAuthPath())
    expect(authPath).toBe(join(tempHome, '.gemini', 'auth.json'))
    expect(statSync(authPath).mode & 0o777).toBe(0o600)

    expect(getGeminiApiKey()).toBe('AIzaSavedKey')
    expect(getGeminiBaseUrl()).toBe('https://my-gemini-proxy.example.com')
    expect(getGeminiAuthInfo()).toEqual({
      apiKey: 'AIzaSavedKey',
      baseUrl: 'https://my-gemini-proxy.example.com',
      source: 'file',
      baseUrlSource: 'file',
    })
    expect(shouldShowGeminiAutoLogin()).toBe(false)
  })

  test('defaults GEMINI_BASE_URL to Google API when omitted on save and prefers env vars over file', async () => {
    await saveGeminiAuth({ apiKey: 'AIzaFileKey' })
    expect(getGeminiBaseUrl()).toBe(DEFAULT_GEMINI_BASE_URL)
    expect(getGeminiAuthInfo()?.baseUrl).toBe(DEFAULT_GEMINI_BASE_URL)

    process.env.GEMINI_API_KEY = 'AIzaEnvKey'
    process.env.GEMINI_BASE_URL = 'https://env-proxy.example.com/v1beta/'
    clearGeminiAuthCaches()

    expect(getGeminiAuthInfo()).toEqual({
      apiKey: 'AIzaEnvKey',
      baseUrl: 'https://env-proxy.example.com/v1beta',
      source: 'env',
      baseUrlSource: 'env',
    })
  })

  test('validates GEMINI_BASE_URL input cleanly', () => {
    expect(validateGeminiBaseUrl('')).toEqual({
      ok: true,
      value: DEFAULT_GEMINI_BASE_URL,
    })
    expect(
      validateGeminiBaseUrl('https://proxy.example.com/gemini///'),
    ).toEqual({
      ok: true,
      value: 'https://proxy.example.com/gemini',
    })
    expect(validateGeminiBaseUrl('ftp://invalid.example.com').ok).toBe(false)
    expect(validateGeminiBaseUrl('not a url').ok).toBe(false)
  })
})
