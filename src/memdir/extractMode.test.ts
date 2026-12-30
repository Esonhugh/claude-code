import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
  getAllowedSettingSources,
  setAllowedSettingSources,
  setFlagSettingsInline,
  setIsInteractive,
} from '../bootstrap/state.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import { isExtractModeActive } from './paths.js'

const envKey = 'CLAUDE_CODE_DISABLE_AUTO_MEMORY'
const savedEnv = process.env[envKey]
const savedSettingSources = getAllowedSettingSources()

beforeEach(() => {
  setAllowedSettingSources(['flagSettings'])
  setFlagSettingsInline({})
  resetSettingsCache()
})

afterEach(() => {
  if (savedEnv === undefined) delete process.env[envKey]
  else process.env[envKey] = savedEnv
  setFlagSettingsInline(null)
  setAllowedSettingSources(savedSettingSources)
  resetSettingsCache()
  setIsInteractive(true)
})

test('memory extraction runs in interactive sessions without a remote gate', () => {
  process.env[envKey] = '0'
  setIsInteractive(true)
  expect(isExtractModeActive()).toBe(true)
})

test('CLAUDE_CODE_DISABLE_AUTO_MEMORY turns memory extraction off', () => {
  process.env[envKey] = '1'
  setIsInteractive(true)
  expect(isExtractModeActive()).toBe(false)
})

test('non-interactive sessions keep extraction off by default', () => {
  process.env[envKey] = '0'
  setIsInteractive(false)
  setFlagSettingsInline({})
  resetSettingsCache()
  expect(isExtractModeActive()).toBe(false)
})

test('non-interactive sessions allow explicit memory.extraction settings', () => {
  process.env[envKey] = '0'
  setIsInteractive(false)

  setFlagSettingsInline({ memory: { extraction: 'sessionEnd' } })
  resetSettingsCache()
  expect(isExtractModeActive()).toBe(true)

  setFlagSettingsInline({ memory: { extraction: 'everyTurns' } })
  resetSettingsCache()
  expect(isExtractModeActive()).toBe(true)

  setFlagSettingsInline({ memory: { extraction: 'off' } })
  resetSettingsCache()
  expect(isExtractModeActive()).toBe(false)

  process.env[envKey] = '1'
  setFlagSettingsInline({ memory: { extraction: 'sessionEnd' } })
  resetSettingsCache()
  expect(isExtractModeActive()).toBe(false)
})
