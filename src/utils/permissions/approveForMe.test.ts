import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Auto mode is compiled behind TRANSCRIPT_CLASSIFIER; run the assertions in a child with it enabled.
const childFlag = 'CLAUDE_CODE_APPROVE_FOR_ME_TEST_CHILD'

if (process.env[childFlag] !== '1') {
  test('Approve for me gating (TRANSCRIPT_CLASSIFIER child)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-approve-for-me-'))
    const env = Object.fromEntries(Object.entries(process.env).filter(
      ([key]) => !/^(?:ANTHROPIC_|OPENAI_|CLAUDE_CODE_OAUTH_|CLAUDE_CODE_USE_)/.test(key),
    ))
    try {
      const child = Bun.spawn([process.execPath, 'test', '--feature=TRANSCRIPT_CLASSIFIER', import.meta.path], {
        cwd: join(import.meta.dir, '../../..'),
        env: { ...env, [childFlag]: '1', HOME: home, CLAUDE_CONFIG_DIR: home },
        stdout: 'pipe', stderr: 'pipe',
      })
      const [code, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ])
      if (code !== 0) throw new Error(`${stdout}\n${stderr}`)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)
} else {
const React = await import('react')
const { getChatGPTOAuthInfo, getOpenAIAuthInfo } = await import('../auth.js')
const { modelSupportsAutoMode } = await import('../betas.js')
const { getPermissionModeFooterLabel, isApproveForMeAvailable } = await import('./approveForMe.js')
const {
  getAutoModeEnabledState, initialPermissionModeFromCLI, shouldPlanUseAutoMode, shouldShowAutoModeEntryWarning,
  verifyAutoModeGateAccess,
} = await import('./permissionSetup.js')
const { getNextPermissionMode } = await import('./getNextPermissionMode.js')
const { getDefaultAppState } = await import('../../state/AppStateStore.js')
const { AppStoreContext } = await import('../../state/AppState.js')
const { createStore } = await import('../../state/store.js')
const { render } = await import('../../ink.js')
const { useAutoModeUnavailableNotification } = await import('../../hooks/notifs/useAutoModeUnavailableNotification.js')
const growthbook = await import('../../services/analytics/growthbook.js')
const { saveGlobalConfig } = await import('../config.js')
const { resetSettingsCache, setCachedSettingsForSource, setSessionSettingsCache } = await import('../settings/settingsCache.js')
type SettingsJson = import('../settings/types.js').SettingsJson

const saved = {
  HOME: process.env.HOME,
  CLAUDE_CODE_USE_OPENAI: process.env.CLAUDE_CODE_USE_OPENAI,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OPENAI_AUTH_TOKEN: process.env.OPENAI_AUTH_TOKEN,
  CLAUDE_CODE_USE_BEDROCK: process.env.CLAUDE_CODE_USE_BEDROCK,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
  CLAUDE_CODE_REMOTE: process.env.CLAUDE_CODE_REMOTE,
}
let home: string

function useAuthFile(auth: unknown) {
  mkdirSync(join(home, '.codex'), { recursive: true })
  writeFileSync(join(home, '.codex', 'auth.json'), JSON.stringify(auth))
  getOpenAIAuthInfo.cache.clear?.()
  getChatGPTOAuthInfo.cache.clear?.()
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'approve-for-me-'))
  process.env.HOME = home
  delete process.env.OPENAI_API_KEY
  delete process.env.OPENAI_AUTH_TOKEN
  delete process.env.CLAUDE_CODE_USE_OPENAI
  delete process.env.CLAUDE_CODE_USE_BEDROCK
  getOpenAIAuthInfo.cache.clear?.()
  getChatGPTOAuthInfo.cache.clear?.()
})

const sources = ['userSettings', 'projectSettings', 'localSettings', 'flagSettings', 'policySettings'] as const
// Per-source settings plus their merge in precedence order, like getInitialSettings.
function useSettings(bySource: Partial<Record<(typeof sources)[number], SettingsJson>>) {
  const merged: SettingsJson = {}
  for (const source of sources) {
    setCachedSettingsForSource(source, bySource[source] ?? null)
    Object.assign(merged, bySource[source])
  }
  setSessionSettingsCache({ settings: merged, errors: [] })
}

afterEach(() => {
  resetSettingsCache()
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  getOpenAIAuthInfo.cache.clear?.()
  getChatGPTOAuthInfo.cache.clear?.()
  rmSync(home, { recursive: true, force: true })
})

test('Approve for me requires OpenAI mode with a ChatGPT OAuth login', () => {
  useAuthFile({ auth_mode: 'chatgpt', tokens: { access_token: 'oauth-access' } })
  expect(isApproveForMeAvailable()).toBe(false)

  process.env.CLAUDE_CODE_USE_OPENAI = '1'
  expect(isApproveForMeAvailable()).toBe(true)
})

test('an OpenAI API key or token is not an OAuth login', () => {
  process.env.CLAUDE_CODE_USE_OPENAI = '1'
  useAuthFile({ OPENAI_API_KEY: 'sk-file' })
  expect(isApproveForMeAvailable()).toBe(false)

  useAuthFile({ auth_mode: 'chatgpt', tokens: { access_token: 'oauth-access' } })
  process.env.OPENAI_API_KEY = 'sk-env'
  getOpenAIAuthInfo.cache.clear?.()
  expect(isApproveForMeAvailable()).toBe(false)
})

test('auto mode model support follows official outside OpenAI mode and Approve for me inside it', () => {
  expect(modelSupportsAutoMode('claude-opus-5-5')).toBe(true)
  expect(modelSupportsAutoMode('claude-opus-4-6')).toBe(true)
  expect(modelSupportsAutoMode('claude-opus-4-5')).toBe(false)
  expect(modelSupportsAutoMode('claude-3-5-sonnet-20241022')).toBe(false)
  for (const model of ['claude-opus-4-20250514', 'claude-sonnet-4-20250514', 'claude-opus-4-0', 'claude-sonnet-4-0'])
    expect(modelSupportsAutoMode(model)).toBe(false)

  process.env.CLAUDE_CODE_USE_BEDROCK = '1'
  expect(modelSupportsAutoMode('us.anthropic.claude-sonnet-4-20250514-v1:0')).toBe(false)
  expect(modelSupportsAutoMode('claude-opus-4-6')).toBe(false)
  expect(modelSupportsAutoMode('claude-haiku-5')).toBe(false)
  expect(modelSupportsAutoMode('claude-opus-4-7')).toBe(true)
  delete process.env.CLAUDE_CODE_USE_BEDROCK

  process.env.CLAUDE_CODE_USE_GEMINI = '1'
  expect(modelSupportsAutoMode('gemini-4-carbon')).toBe(true)
  expect(modelSupportsAutoMode('gemini-3.1-pro-preview')).toBe(true)
  expect(modelSupportsAutoMode('gemini-2.5-pro')).toBe(true)
  expect(modelSupportsAutoMode('gemini-2.5-flash')).toBe(true)
  expect(modelSupportsAutoMode('gemini-2.0-flash')).toBe(false)
  expect(modelSupportsAutoMode('gemini-1.5-pro')).toBe(false)
  delete process.env.CLAUDE_CODE_USE_GEMINI

  process.env.CLAUDE_CODE_USE_OPENAI = '1'
  useAuthFile({ OPENAI_API_KEY: 'sk-file' })
  expect(modelSupportsAutoMode('gpt-5.6-sol')).toBe(true)
  expect(modelSupportsAutoMode('DeepSeek-V4.1-Flash-1214')).toBe(true)
  process.env.OPENAI_API_KEY = 'sk-env'
  getOpenAIAuthInfo.cache.clear?.()
  expect(modelSupportsAutoMode('DeepSeek-V4.1-Flash-1214')).toBe(true)
  delete process.env.OPENAI_API_KEY
  useAuthFile({ auth_mode: 'chatgpt', tokens: { access_token: 'oauth-access' } })
  expect(modelSupportsAutoMode('gpt-5.6-sol')).toBe(true)
})

test('a Claude API key gets auto mode like a Claude login', () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-real'
  expect(modelSupportsAutoMode('claude-opus-5-5')).toBe(true)
  expect(initialPermissionModeFromCLI({ permissionModeCli: 'auto', dangerouslySkipPermissions: false }).mode).toBe('auto')
})

test('Shift+Tab moves from accept edits straight into auto mode, with no opt-in step', () => {
  // A Claude credential; the child runs without the parent's.
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-real'
  const context = { ...getDefaultAppState().toolPermissionContext, mode: 'acceptEdits' as const, isAutoModeAvailable: true }
  expect(getNextPermissionMode(context)).toBe('auto')
  expect(getNextPermissionMode({ ...context, mode: 'auto' })).toBe('default')
})

test('a missing rollout value leaves auto mode enabled like official', () => {
  expect(getAutoModeEnabledState()).toBe('enabled')
})

test('--permission-mode auto starts in auto for Claude, OpenAI API key, and ChatGPT OAuth', () => {
  const start = () => initialPermissionModeFromCLI({ permissionModeCli: 'auto', dangerouslySkipPermissions: false }).mode
  expect(start()).toBe('auto')

  process.env.CLAUDE_CODE_USE_OPENAI = '1'
  useAuthFile({ OPENAI_API_KEY: 'sk-file' })
  expect(start()).toBe('auto')

  useAuthFile({ auth_mode: 'chatgpt', tokens: { access_token: 'oauth-access' } })
  expect(start()).toBe('auto')
})

test('the footer names auto mode "auto (Approve for me)" only for ChatGPT OAuth and leaves API keys as "auto mode"', () => {
  expect(getPermissionModeFooterLabel('acceptEdits')).toBe('accept edits')
  expect(getPermissionModeFooterLabel('auto')).toBe('auto mode')

  process.env.CLAUDE_CODE_USE_OPENAI = '1'
  useAuthFile({ OPENAI_API_KEY: 'sk-file' })
  expect(getPermissionModeFooterLabel('auto')).toBe('auto mode')

  useAuthFile({ auth_mode: 'chatgpt', tokens: { access_token: 'oauth-access' } })
  expect(getPermissionModeFooterLabel('auto')).toBe('auto (Approve for me)')
  expect(getPermissionModeFooterLabel('bypassPermissions')).toBe('bypass permissions')
})

// Official 2.1.292 ignores an "auto" defaultMode from project or local settings: both are repo-controllable.
test('only policy, user and flag settings may start a session in auto mode', () => {
  const start = () => initialPermissionModeFromCLI({ permissionModeCli: undefined, dangerouslySkipPermissions: false }).mode
  const auto: SettingsJson = { permissions: { defaultMode: 'auto' } }
  const acceptEdits: SettingsJson = { permissions: { defaultMode: 'acceptEdits' } }
  // Remote sessions restrict settings modes on their own; this is about local sessions.
  delete process.env.CLAUDE_CODE_REMOTE

  useSettings({ projectSettings: auto })
  expect(start()).toBe('default')
  useSettings({ localSettings: auto })
  expect(start()).toBe('default')
  useSettings({ userSettings: acceptEdits, projectSettings: auto })
  expect(start()).toBe('default')

  useSettings({ userSettings: auto })
  expect(start()).toBe('auto')
  useSettings({ flagSettings: auto })
  expect(start()).toBe('auto')
  useSettings({ userSettings: auto, projectSettings: auto })
  expect(start()).toBe('auto')
  // Only the value "auto" is source-restricted; a repo may still pin another mode over the user's auto.
  useSettings({ userSettings: auto, projectSettings: acceptEdits })
  expect(start()).toBe('acceptEdits')
})

test('plan mode keeps auto semantics with no opt-in, and useAutoModeDuringPlan still turns it off', () => {
  process.env.ANTHROPIC_MODEL = 'claude-opus-5-5'
  useSettings({})
  expect(shouldPlanUseAutoMode()).toBe(true)
  useSettings({ userSettings: { useAutoModeDuringPlan: false } })
  expect(shouldPlanUseAutoMode()).toBe(false)
})

test('the Shift+Tab carousel offers auto whenever it can be entered, even in the opt-in rollout', async () => {
  process.env.ANTHROPIC_MODEL = 'claude-opus-5-5'
  useSettings({})
  const original = growthbook.getDynamicConfig_BLOCKS_ON_INIT
  const config = spyOn(growthbook, 'getDynamicConfig_BLOCKS_ON_INIT').mockImplementation((async (key: string, fallback: unknown) =>
    key === 'tengu_auto_mode_config' ? { enabled: 'opt-in' } : original(key, fallback as never)) as typeof original)
  try {
    const context = { ...getDefaultAppState().toolPermissionContext, isAutoModeAvailable: false }
    const { updateContext } = await verifyAutoModeGateAccess(context)
    expect(updateContext(context).isAutoModeAvailable).toBe(true)
  } finally {
    config.mockRestore()
  }
})

test('like official 2.1.295, removing disableAutoMode lets auto mode back in without a restart', async () => {
  const { isAutoModeGateEnabled } = await import('./permissionSetup.js')
  process.env.ANTHROPIC_MODEL = 'claude-opus-5-5'
  useSettings({ userSettings: { permissions: { disableAutoMode: 'disable' } } })
  const context = { ...getDefaultAppState().toolPermissionContext, mode: 'auto' as const, isAutoModeAvailable: true }
  const kicked = (await verifyAutoModeGateAccess(context)).updateContext(context)
  expect(kicked.mode).toBe('default')
  expect(kicked.isAutoModeAvailable).toBe(false)
  expect(isAutoModeGateEnabled()).toBe(false)

  useSettings({})
  expect(isAutoModeGateEnabled()).toBe(true)
  expect((await verifyAutoModeGateAccess(kicked)).updateContext(kicked).isAutoModeAvailable).toBe(true)
})

test('like official 2.1.251, disableAutoMode added mid-session leaves auto mode, and removing it offers auto again', async () => {
  const { applySettingsChange } = await import('../settings/applySettingsChange.js')
  process.env.ANTHROPIC_MODEL = 'claude-opus-5-5'
  useSettings({})
  const initial = getDefaultAppState()
  const store = createStore<typeof initial>({
    ...initial,
    toolPermissionContext: { ...initial.toolPermissionContext, mode: 'auto', isAutoModeAvailable: true },
  })
  const settle = () => new Promise(resolve => setTimeout(resolve, 20))

  useSettings({ policySettings: { permissions: { disableAutoMode: 'disable' } } })
  applySettingsChange('policySettings', store.setState)
  await settle()
  expect(store.getState().toolPermissionContext.mode).toBe('default')
  expect(store.getState().toolPermissionContext.isAutoModeAvailable).toBe(false)
  expect(store.getState().notifications.queue.map(notification => notification.key)).toContain('auto-mode-gate-notification')

  useSettings({})
  applySettingsChange('policySettings', store.setState)
  await settle()
  expect(store.getState().toolPermissionContext.isAutoModeAvailable).toBe(true)
  expect(store.getState().toolPermissionContext.mode).toBe('default')
})

test('cycling past an unavailable auto mode says why, with no opt-in', async () => {
  useSettings({ userSettings: { permissions: { disableAutoMode: 'disable' } } })
  const initial = getDefaultAppState()
  const store = createStore<typeof initial>({
    ...initial,
    toolPermissionContext: { ...initial.toolPermissionContext, mode: 'acceptEdits', isAutoModeAvailable: false },
  })
  function Probe() {
    useAutoModeUnavailableNotification()
    return null
  }
  const { Readable, Writable } = await import('node:stream')
  const stdin = Object.assign(new Readable({ read() {} }), { isTTY: true, setRawMode() { return stdin }, ref() { return stdin }, unref() { return stdin } })
  const stdout = Object.assign(new Writable({ write(_chunk, _encoding, done) { done() } }), { columns: 80, rows: 24, isTTY: false })
  const instance = await render(React.createElement(AppStoreContext, { value: store }, React.createElement(Probe)), {
    stdin: stdin as never, stdout: stdout as never, patchConsole: false, exitOnCtrlC: false,
  })
  try {
    store.setState(prev => ({ ...prev, toolPermissionContext: { ...prev.toolPermissionContext, mode: 'default' } }))
    await new Promise(resolve => setTimeout(resolve, 50))
    const { current, queue } = store.getState().notifications
    expect([current, ...queue].map(notification => notification?.key)).toContain('auto-mode-unavailable')
  } finally {
    instance.unmount()
    instance.cleanup()
  }
})

test('the auto mode description shows once, unless policy, user or flag settings skip it', () => {
  useSettings({})
  expect(shouldShowAutoModeEntryWarning()).toBe(true)
  useSettings({ localSettings: { skipAutoPermissionPrompt: true }, projectSettings: { skipAutoPermissionPrompt: true } })
  expect(shouldShowAutoModeEntryWarning()).toBe(true)
  for (const source of ['userSettings', 'flagSettings', 'policySettings'] as const) {
    useSettings({ [source]: { skipAutoPermissionPrompt: true } })
    expect(shouldShowAutoModeEntryWarning()).toBe(false)
  }

  useSettings({})
  saveGlobalConfig(current => ({ ...current, hasSeenAutoModeEntryWarning: true }))
  expect(shouldShowAutoModeEntryWarning()).toBe(false)
})
}
