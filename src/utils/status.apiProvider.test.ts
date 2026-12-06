import { afterEach, expect, test } from 'bun:test'
import { clearGeminiAuthCaches } from '../services/gemini-auth/storage.js'
import { DEFAULT_GEMINI_BASE_URL } from './auth.js'
import { buildAPIProviderProperties } from './status.js'

const saved = {
  CLAUDE_CODE_USE_OPENAI: process.env.CLAUDE_CODE_USE_OPENAI,
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
  CLAUDE_CODE_USE_GEMINI: process.env.CLAUDE_CODE_USE_GEMINI,
  GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
}

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  clearGeminiAuthCaches()
})

test('the OpenAI provider shows its custom base URL like the other providers', () => {
  process.env.CLAUDE_CODE_USE_OPENAI = '1'
  process.env.OPENAI_BASE_URL = 'https://gw.example.com/v1'
  expect(buildAPIProviderProperties()).toContainEqual({
    label: 'OpenAI base URL',
    value: 'https://gw.example.com/v1',
  })
})

test('the Gemini provider shows Google Gemini label and default or custom base URL', () => {
  delete process.env.CLAUDE_CODE_USE_OPENAI
  delete process.env.GEMINI_BASE_URL
  process.env.CLAUDE_CODE_USE_GEMINI = '1'
  clearGeminiAuthCaches()

  expect(buildAPIProviderProperties()).toContainEqual({
    label: 'API provider',
    value: 'Google Gemini',
  })
  expect(buildAPIProviderProperties()).toContainEqual({
    label: 'Gemini base URL',
    value: DEFAULT_GEMINI_BASE_URL,
  })

  process.env.GEMINI_BASE_URL = 'https://gemini-proxy.example.com/'
  clearGeminiAuthCaches()
  expect(buildAPIProviderProperties()).toContainEqual({
    label: 'Gemini base URL',
    value: 'https://gemini-proxy.example.com',
  })
})
