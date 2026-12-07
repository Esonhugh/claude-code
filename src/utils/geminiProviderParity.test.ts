import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'bun:test'

import {
  builtInCommandNames,
  clearCommandMemoizationCaches,
} from '../commands.js'
import {
  getLogoutProviderLabel,
  performProviderLogout,
} from '../commands/logout/logout.js'
import {
  clearGeminiAuthCaches,
  getGeminiAuthPath,
  saveGeminiAuth,
} from '../services/gemini-auth/storage.js'
import { withFirstPartyModel } from '../services/mods/fixtures/firstPartyModel.js'
import {
  getOpenAIAuthPath,
  saveOpenAIApiKey,
} from '../services/openai-oauth/storage.js'
import {
  getChatGPTOAuthInfo,
  getGeminiApiKey,
  getOpenAIApiKey,
  getOpenAIAuthInfo,
} from './auth.js'
import { getLogoDisplayData } from './logoV2Utils.js'
import { buildInheritedEnvVars } from './swarm/spawnUtils.js'

const ENV_KEYS = [
  'HOME',
  'DEMO_VERSION',
  'CLAUDE_CODE_USE_GEMINI',
  'CLAUDE_CODE_USE_OPENAI',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'GEMINI_API_KEY',
  'GEMINI_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
] as const

const originalEnv: Record<string, string | undefined> = Object.fromEntries(
  ENV_KEYS.map(key => [key, process.env[key]]),
)

const tempDirs: string[] = []

function clearAllAuthCaches(): void {
  clearGeminiAuthCaches()
  getOpenAIAuthInfo.cache?.clear?.()
  getChatGPTOAuthInfo.cache?.clear?.()
  getOpenAIApiKey.cache?.clear?.()
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    if (key !== 'HOME') delete process.env[key]
  }
  clearCommandMemoizationCaches()
  clearAllAuthCaches()
})

afterEach(async () => {
  for (const key of ENV_KEYS) {
    const prev = originalEnv[key]
    if (prev === undefined) delete process.env[key]
    else process.env[key] = prev
  }
  clearCommandMemoizationCaches()
  clearAllAuthCaches()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('Gemini provider parity', () => {
  test('registers /login and /logout commands in Gemini mode', () => {
    process.env.CLAUDE_CODE_USE_GEMINI = '1'
    clearCommandMemoizationCaches()

    const names = builtInCommandNames()
    assert.equal(names.has('login'), true)
    assert.equal(names.has('logout'), true)
  })

  test('performProviderLogout removes only ~/.gemini/auth.json in Gemini mode', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'cc-gemini-logout-'))
    tempDirs.push(tempHome)
    process.env.HOME = tempHome
    process.env.CLAUDE_CODE_USE_GEMINI = '1'

    const geminiPath = await saveGeminiAuth(
      { apiKey: 'AIza-test-key-1234', baseUrl: 'https://proxy.example.test' },
      { homeDir: tempHome },
    )
    const openaiPath = await saveOpenAIApiKey('sk-openai-keep', {
      homeDir: tempHome,
    })

    assert.equal(geminiPath, getGeminiAuthPath(tempHome))
    assert.equal(openaiPath, getOpenAIAuthPath(tempHome))
    assert.equal(getGeminiApiKey(), 'AIza-test-key-1234')

    const provider = await performProviderLogout()
    assert.equal(provider, 'gemini')
    assert.equal(getLogoutProviderLabel(provider), 'Google Gemini')
    assert.equal(existsSync(geminiPath), false)
    assert.equal(existsSync(openaiPath), true)
    assert.equal(getGeminiApiKey(), null)
  })

  test('performProviderLogout removes only ~/.codex/auth.json in OpenAI mode', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'cc-openai-logout-'))
    tempDirs.push(tempHome)
    process.env.HOME = tempHome
    process.env.CLAUDE_CODE_USE_OPENAI = '1'

    const geminiPath = await saveGeminiAuth(
      { apiKey: 'AIza-keep-gemini' },
      { homeDir: tempHome },
    )
    const openaiPath = await saveOpenAIApiKey('sk-openai-remove', {
      homeDir: tempHome,
    })

    const provider = await performProviderLogout()
    assert.equal(provider, 'openai')
    assert.equal(getLogoutProviderLabel(provider), 'OpenAI')
    assert.equal(existsSync(openaiPath), false)
    assert.equal(existsSync(geminiPath), true)
  })

  test('forwards CLAUDE_CODE_USE_GEMINI and GEMINI_BASE_URL to tmux teammates without leaking API key', () => {
    process.env.CLAUDE_CODE_USE_GEMINI = '1'
    process.env.GEMINI_BASE_URL = 'https://gemini-proxy.example.test/v1beta'
    process.env.GEMINI_API_KEY = 'AIza-secret-should-not-be-in-shell'

    const envStr = buildInheritedEnvVars()
    assert.match(envStr, /\bCLAUDE_CODE_USE_GEMINI=1\b/)
    assert.ok(envStr.includes('GEMINI_BASE_URL='))
    assert.ok(envStr.includes('gemini-proxy.example.test'))
    assert.equal(envStr.includes('GEMINI_API_KEY'), false)
    assert.equal(envStr.includes('AIza-secret-should-not-be-in-shell'), false)
  })

  test('displays Google Gemini billingType in logo welcome banner under Gemini mode', () => {
    process.env.DEMO_VERSION = '2.1.0-test'
    process.env.CLAUDE_CODE_USE_GEMINI = '1'

    const logo = getLogoDisplayData()
    assert.equal(logo.billingType, 'Google Gemini')
  })

  test('withFirstPartyModel strips and restores CLAUDE_CODE_USE_GEMINI', async () => {
    process.env.CLAUDE_CODE_USE_GEMINI = '1'

    let insideValue: string | undefined = 'sentinel'
    await withFirstPartyModel(async () => {
      insideValue = process.env.CLAUDE_CODE_USE_GEMINI
    })

    assert.equal(insideValue, undefined)
    assert.equal(process.env.CLAUDE_CODE_USE_GEMINI, '1')
  })
})
