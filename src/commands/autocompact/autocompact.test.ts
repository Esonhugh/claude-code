import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as api from '../../services/api/claude.js'
import type { ToolUseContext } from '../../Tool.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { contextWindowChoices } from './autocompact.js'
import {
  applyAutoCompactWindow,
  call,
  describeAutoCompactWindow,
} from './autocompact-noninteractive.js'
import { getContextWindowTiers } from '../../utils/context.js'

const envKeys = [
  'HOME',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'DISABLE_COMPACT',
  'DISABLE_AUTO_COMPACT',
  'CLAUDE_CODE_MAX_CONTEXT_TOKENS',
] as const
let root: string
let saved: (string | undefined)[]
let restoreMaxOutput: () => void

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'autocompact-command-'))
  saved = envKeys.map(key => process.env[key])
  process.env.HOME = root
  process.env.CLAUDE_CONFIG_DIR = join(root, 'config')
  for (const key of envKeys.slice(2)) delete process.env[key]
  const maxOutput = spyOn(api, 'getMaxOutputTokensForModel').mockReturnValue(4096)
  restoreMaxOutput = () => maxOutput.mockRestore()
  resetSettingsCache()
})

afterEach(async () => {
  restoreMaxOutput()
  envKeys.forEach((key, i) => {
    if (saved[i] === undefined) delete process.env[key]
    else process.env[key] = saved[i]
  })
  resetSettingsCache()
  await rm(root, { recursive: true, force: true })
})

async function userSettings(): Promise<Record<string, unknown>> {
  return JSON.parse(
    await readFile(join(root, 'config', 'settings.json'), 'utf-8'),
  )
}

test('saves the window per model in user settings', async () => {
  expect(applyAutoCompactWindow('150k', 'claude-haiku-4-5-20251001')).toBe(
    'Auto-compact window for Haiku 4.5 set to 150k tokens',
  )
  expect(await userSettings()).toEqual({
    modelSettings: { 'claude-haiku-4-5': { autoCompactWindow: 150_000 } },
  })
  expect(describeAutoCompactWindow('claude-haiku-4-5-20251001')).toStartWith(
    'Auto-compact window for Haiku 4.5: 150k tokens (from settings)',
  )

  expect(applyAutoCompactWindow('reset', 'claude-haiku-4-5-20251001')).toBe(
    'Auto-compact window for Haiku 4.5 set to auto',
  )
  expect(await userSettings()).toEqual({
    modelSettings: { 'claude-haiku-4-5': { autoCompactWindow: 'auto' } },
  })
  expect(describeAutoCompactWindow('claude-haiku-4-5-20251001')).toStartWith(
    'Auto-compact window for Haiku 4.5: auto\n',
  )
})

test('reports a window larger than the model limit as capped', () => {
  expect(applyAutoCompactWindow('500k', 'claude-haiku-4-5-20251001')).toBe(
    'Auto-compact window for Haiku 4.5 set to 500k tokens (capped to model limit of 200k)',
  )
  expect(describeAutoCompactWindow('claude-haiku-4-5-20251001')).toContain(
    '500k tokens (from settings) · capped to 200k by model',
  )
  // Capped to the model limit, so it is no larger than auto: no usage warning.
  expect(describeAutoCompactWindow('claude-haiku-4-5-20251001')).not.toContain(
    'Overriding auto',
  )
})

test('works for third-party model names and allows selecting up to 1M when window is unknown', () => {
  expect(applyAutoCompactWindow('400k', 'gpt-5.5')).toBe(
    'Auto-compact window for gpt-5.5 set to 400k tokens',
  )
  expect(getContextWindowTiers('gpt-5.5')).toEqual([
    100_000, 128_000, 200_000, 272_000, 320_000, 400_000, 500_000, 1_000_000,
  ])
})

test('warns about token usage only when the window exceeds auto', () => {
  // Sonnet 5 has a 1M physical window and auto-compacts at 400K by default.
  applyAutoCompactWindow('500k', 'claude-sonnet-5')
  expect(describeAutoCompactWindow('claude-sonnet-5')).toContain(
    'Overriding auto may result in high token usage',
  )
  applyAutoCompactWindow('400k', 'claude-sonnet-5')
  expect(describeAutoCompactWindow('claude-sonnet-5')).not.toContain(
    'Overriding auto',
  )
})

test('rejects unparseable values and defers to the environment variable', () => {
  expect(applyAutoCompactWindow('lots', 'claude-haiku-4-5-20251001')).toBe(
    "Couldn't parse 'lots'. Expected 'auto' or 100k–1M tokens (e.g. 500k, 200000, or 200 as shorthand)",
  )
  expect(applyAutoCompactWindow('50k', 'claude-haiku-4-5-20251001')).toStartWith(
    "Couldn't parse '50k'.",
  )
  process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '150000'
  expect(applyAutoCompactWindow('300k', 'claude-haiku-4-5-20251001')).toBe(
    'CLAUDE_CODE_AUTO_COMPACT_WINDOW is set and takes precedence. Unset it to change this setting.',
  )
})

test('the non-interactive command shows the window without arguments', async () => {
  const context = {
    options: { mainLoopModel: 'claude-haiku-4-5-20251001' },
  } as ToolUseContext
  const shown = await call('', context)
  expect(shown.value).toStartWith('Auto-compact window for Haiku 4.5: ')
  expect(shown.value).toContain(
    "The actual threshold is the minimum of this setting and your model's maximum context window.",
  )
  expect((await call(' 120k ', context)).value).toBe(
    'Auto-compact window for Haiku 4.5 set to 120k tokens',
  )
})

test('tiers stop at the model maximum and offer all tiers when no maximum is reported', () => {
  const allTiers = [
    100_000, 128_000, 200_000, 272_000, 320_000, 400_000, 500_000, 1_000_000,
  ]
  expect(getContextWindowTiers('claude-opus-5-5')).toEqual(allTiers)
  expect(getContextWindowTiers('claude-haiku-5-5')).toEqual(allTiers)
  expect(getContextWindowTiers('claude-haiku-4-5-20251001')).toEqual([
    100_000, 128_000, 200_000,
  ])
  expect(getContextWindowTiers('claude-sonnet-4-6[1M]')).toEqual(allTiers)
  expect(getContextWindowTiers('unlisted-gateway-model')).toEqual(allTiers)
  process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = '262144'
  expect(getContextWindowTiers('claude-opus-5-5')).toEqual([
    100_000, 128_000, 200_000, 262_144,
  ])
  process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = '50000'
  expect(getContextWindowTiers('claude-opus-5-5')).toEqual([])
})

test('slider stops keep a saved window that is not a tier', () => {
  const tiers = [200_000, 272_000]
  expect(contextWindowChoices(tiers, undefined)).toEqual({ choices: [0, 200_000, 272_000], index: 0 })
  expect(contextWindowChoices(tiers, 272_000)).toEqual({ choices: [0, 200_000, 272_000], index: 2 })
  expect(contextWindowChoices(tiers, 150_000)).toEqual({ choices: [0, 150_000, 200_000, 272_000], index: 1 })
  expect(contextWindowChoices(tiers, 1_000_000)).toEqual({ choices: [0, 200_000, 272_000], index: 2 })
})

test('clears inline flagSettings autoCompactWindow override and notifies userSettings', async () => {
  const { getFlagSettingsInline, setFlagSettingsInline } = await import(
    '../../bootstrap/state.js'
  )
  const { settingsChangeDetector } = await import(
    '../../utils/settings/changeDetector.js'
  )
  const notifySpy = spyOn(settingsChangeDetector, 'notifyChange')
  setFlagSettingsInline({
    autoCompactWindow: 'auto',
    effortLevel: 'high',
    modelSettings: { 'claude-haiku-4-5': { autoCompactWindow: 200_000 } },
  })
  resetSettingsCache()
  try {
    expect(applyAutoCompactWindow('150k', 'claude-haiku-4-5-20251001')).toBe(
      'Auto-compact window for Haiku 4.5 set to 150k tokens',
    )
    expect(getFlagSettingsInline()).toEqual({ effortLevel: 'high' })
    expect(notifySpy).toHaveBeenCalledWith('userSettings')
  } finally {
    notifySpy.mockRestore()
    setFlagSettingsInline(undefined)
  }
})

test('remote /autocompact forwards to remoteSessionControl without writing local settings.json', async () => {
  const { existsSync } = await import('node:fs')
  const { call: interactiveCall } = await import('./autocompact.js')
  const sent: (number | 'auto')[] = []
  const messages: (string | undefined)[] = []
  const context = {
    options: { mainLoopModel: 'claude-haiku-4-5-20251001' },
    remoteSessionControl: {
      setAutoCompactWindow: async (window: number | 'auto') => {
        sent.push(window)
      },
    },
  } as unknown as Parameters<typeof interactiveCall>[1]
  await interactiveCall(msg => messages.push(msg), context, '150k')
  await interactiveCall(msg => messages.push(msg), context, 'auto')
  expect(sent).toEqual([150_000, 'auto'])
  expect(messages).toEqual([
    'Auto-compact window for Haiku 4.5 set to 150k tokens',
    'Auto-compact window for Haiku 4.5 set to auto',
  ])
  expect(existsSync(join(root, 'config', 'settings.json'))).toBe(false)
})
