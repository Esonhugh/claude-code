import assert from 'node:assert/strict'

process.env.NODE_ENV ??= 'test'
const { buildStatusLineCommandInput } = await import('./StatusLine.js')

const activeInput = buildStatusLineCommandInput(
  'default',
  false,
  {},
  [],
  [],
  'claude-sonnet-4-6',
  { active: true },
)

assert.deepEqual(activeInput.goal, { active: true })

const clearedInput = buildStatusLineCommandInput(
  'default',
  false,
  {},
  [],
  [],
  'claude-sonnet-4-6',
  { active: false },
)

assert.deepEqual(clearedInput.goal, { active: false })

const { setFlagSettingsInline } = await import('../bootstrap/state.js')
const { resetSettingsCache } = await import('../utils/settings/settingsCache.js')
try {
  setFlagSettingsInline({ autoCompactWindow: 128_000 })
  resetSettingsCache()
  const sizedInput = buildStatusLineCommandInput(
    'default',
    false,
    {},
    [],
    [],
    'claude-sonnet-4-6',
    { active: false },
  )
  assert.equal(sizedInput.context_window.context_window_size, 128_000)
} finally {
  setFlagSettingsInline(undefined)
  resetSettingsCache()
}

console.log('StatusLine.test.ts passed')
