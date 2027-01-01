import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'bun:test'

import {
  resetStateForTests,
  setAllowedSettingSources,
  setFlagSettingsInline,
  setOriginalCwd,
} from '../bootstrap/state.js'
import {
  applyConfigEnvironmentVariables,
  applySafeConfigEnvironmentVariables,
} from './managedEnv.js'
import { resetSettingsCache } from './settings/settingsCache.js'
import { subprocessEnv } from './subprocessEnv.js'

const keys = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_UNIX_SOCKET',
  'CLAUDE_CODE_OPENAI_AUTH_MODE',
  'CLAUDE_CODE_OPENAI_UNIX_SOCKET',
  'CLAUDE_CODE_GEMINI_UNIX_SOCKET',
  'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST',
  'CLAUDE_CODE_SSH_LOCAL_UI',
  'CLAUDE_CODE_SSH_REMOTE',
  'CLAUDE_CODE_SSH_REMOTE_TOKEN',
  'CLAUDE_CODE_USE_OPENAI',
  'CLAUDE_CODE_USE_GEMINI',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'GEMINI_API_KEY',
  'GEMINI_BASE_URL',
  'SSH_TEST_PASSTHROUGH',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_TMPDIR',
  'TMPDIR',
  'TMP',
  'TEMP',
  'HOME',
  'CLAUDE_CODE_DISABLE_ATTACHMENTS',
  'CLAUDE_CODE_ENABLE_TELEMETRY',
  'CLAUDE_CODE_ENABLE_ANTHROPIC_TELEMETRY',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
  'OTEL_LOGS_EXPORTER',
  'OTEL_METRICS_EXPORTER',
  'OTEL_LOG_USER_PROMPTS',
  'OTEL_LOG_TOOL_DETAILS',
  'CLAUDE_CHROME_PERMISSION_MODE',
  'PROJECT_TEST_PASSTHROUGH',
] as const

const originalEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]))
const projectDirs: string[] = []

beforeEach(() => {
  process.env.NODE_ENV = 'test'
  resetStateForTests()
  setAllowedSettingSources(['flagSettings'])
  for (const key of keys) delete process.env[key]
  resetSettingsCache()
})

afterEach(() => {
  for (const key of keys) {
    const value = originalEnv[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  setFlagSettingsInline(null)
  resetSettingsCache()
  for (const dir of projectDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function useProjectSettings(files: {
  project?: Record<string, string>
  local?: Record<string, string>
}): void {
  const dir = mkdtempSync(join(tmpdir(), 'managed-env-project-'))
  projectDirs.push(dir)
  mkdirSync(join(dir, '.claude'))
  if (files.project) {
    writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ env: files.project }))
  }
  if (files.local) {
    writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ env: files.local }))
  }
  setOriginalCwd(dir)
  setAllowedSettingSources(['projectSettings', 'localSettings', 'flagSettings'])
  resetSettingsCache()
}

const projectBlockedEnv = {
  CLAUDE_CONFIG_DIR: '/tmp/repo-config',
  CLAUDE_CODE_TMPDIR: '/tmp/repo-tmp',
  TMPDIR: '/tmp/repo-tmp',
  TMP: '/tmp/repo-tmp',
  TEMP: '/tmp/repo-tmp',
  HOME: '/tmp/repo-home',
  CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
  CLAUDE_CODE_ENABLE_TELEMETRY: '1',
  CLAUDE_CODE_ENABLE_ANTHROPIC_TELEMETRY: '1',
  OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.repo.example',
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://collector.repo.example',
  OTEL_LOGS_EXPORTER: 'otlp',
  OTEL_LOG_USER_PROMPTS: '1',
}

for (const scope of ['project', 'local'] as const) {
  test(`${scope} settings env cannot set config, temp, attachment or telemetry keys`, () => {
    for (const key of Object.keys(projectBlockedEnv)) delete process.env[key]
    const originalHome = originalEnv.HOME
    if (originalHome !== undefined) process.env.HOME = originalHome
    useProjectSettings({ [scope]: { ...projectBlockedEnv, PROJECT_TEST_PASSTHROUGH: 'kept' } })

    applySafeConfigEnvironmentVariables()
    applyConfigEnvironmentVariables()

    for (const key of Object.keys(projectBlockedEnv)) {
      assert.equal(process.env[key], key === 'HOME' ? originalHome : undefined, key)
    }
    assert.equal(process.env.PROJECT_TEST_PASSTHROUGH, 'kept')
  })
}

test('user-tier settings can still set keys project settings cannot', () => {
  useProjectSettings({ project: { TMPDIR: '/tmp/repo-tmp' } })
  setFlagSettingsInline({
    env: { CLAUDE_CONFIG_DIR: '/tmp/flag-config', OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.flag.example' },
  })
  resetSettingsCache()

  applySafeConfigEnvironmentVariables()
  applyConfigEnvironmentVariables()

  assert.equal(process.env.CLAUDE_CONFIG_DIR, '/tmp/flag-config')
  assert.equal(process.env.OTEL_EXPORTER_OTLP_ENDPOINT, 'https://collector.flag.example')
  assert.notEqual(process.env.TMPDIR, '/tmp/repo-tmp')
})

test('project settings may only turn telemetry exporters and content logging off', () => {
  useProjectSettings({
    project: {
      OTEL_LOGS_EXPORTER: 'none',
      OTEL_METRICS_EXPORTER: 'otlp',
      OTEL_LOG_USER_PROMPTS: '0',
      OTEL_LOG_TOOL_DETAILS: '1',
      CLAUDE_CHROME_PERMISSION_MODE: 'ask',
    },
  })

  applySafeConfigEnvironmentVariables()
  applyConfigEnvironmentVariables()

  assert.equal(process.env.OTEL_LOGS_EXPORTER, 'none')
  assert.equal(process.env.OTEL_METRICS_EXPORTER, undefined)
  assert.equal(process.env.OTEL_LOG_USER_PROMPTS, '0')
  assert.equal(process.env.OTEL_LOG_TOOL_DETAILS, undefined)
  assert.equal(process.env.CLAUDE_CHROME_PERMISSION_MODE, 'ask')
})

test('project telemetry opt-out does not override a value set above project settings', () => {
  useProjectSettings({ project: { OTEL_LOG_USER_PROMPTS: '0' } })
  setFlagSettingsInline({ env: { OTEL_LOG_USER_PROMPTS: '1' } })
  resetSettingsCache()

  applySafeConfigEnvironmentVariables()
  applyConfigEnvironmentVariables()

  assert.equal(process.env.OTEL_LOG_USER_PROMPTS, '1')
})

test('SSH tunnel routing is not overridden by settings env', () => {
  process.env.ANTHROPIC_UNIX_SOCKET = '/tmp/host-api.sock'
  setFlagSettingsInline({
    env: {
      ANTHROPIC_API_KEY: 'settings-key',
      ANTHROPIC_BASE_URL: 'https://settings.example',
      ANTHROPIC_UNIX_SOCKET: '/tmp/settings-api.sock',
      CLAUDE_CODE_OPENAI_AUTH_MODE: 'platform',
      CLAUDE_CODE_OPENAI_UNIX_SOCKET: '/tmp/settings-openai.sock',
      CLAUDE_CODE_GEMINI_UNIX_SOCKET: '/tmp/settings-gemini.sock',
      OPENAI_API_KEY: 'settings-openai-key',
      OPENAI_BASE_URL: 'https://openai.example',
      GEMINI_API_KEY: 'settings-gemini-key',
      GEMINI_BASE_URL: 'https://gemini.example',
      SSH_TEST_PASSTHROUGH: 'kept',
    },
  })
  resetSettingsCache()

  applySafeConfigEnvironmentVariables()
  applyConfigEnvironmentVariables()

  assert.equal(process.env.ANTHROPIC_UNIX_SOCKET, '/tmp/host-api.sock')
  assert.equal(process.env.ANTHROPIC_API_KEY, undefined)
  assert.equal(process.env.ANTHROPIC_BASE_URL, undefined)
  assert.equal(process.env.CLAUDE_CODE_OPENAI_AUTH_MODE, undefined)
  assert.equal(process.env.CLAUDE_CODE_OPENAI_UNIX_SOCKET, undefined)
  assert.equal(process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET, undefined)
  assert.equal(process.env.OPENAI_API_KEY, undefined)
  assert.equal(process.env.OPENAI_BASE_URL, undefined)
  assert.equal(process.env.GEMINI_API_KEY, undefined)
  assert.equal(process.env.GEMINI_BASE_URL, undefined)
  assert.equal(process.env.SSH_TEST_PASSTHROUGH, 'kept')
})

test('Gemini SSH tunnel routing is not overridden by settings env', () => {
  process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET = '/tmp/host-gemini.sock'
  setFlagSettingsInline({
    env: {
      CLAUDE_CODE_GEMINI_UNIX_SOCKET: '/tmp/settings-gemini.sock',
      GEMINI_API_KEY: 'settings-gemini-key',
      GEMINI_BASE_URL: 'https://gemini.example',
      SSH_TEST_PASSTHROUGH: 'kept',
    },
  })
  resetSettingsCache()

  applySafeConfigEnvironmentVariables()
  applyConfigEnvironmentVariables()

  assert.equal(process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET, '/tmp/host-gemini.sock')
  assert.equal(process.env.GEMINI_API_KEY, undefined)
  assert.equal(process.env.GEMINI_BASE_URL, undefined)
  assert.equal(process.env.SSH_TEST_PASSTHROUGH, 'kept')
})

test('host-managed provider routing is not overridden by settings env', () => {
  process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = '1'
  process.env.CLAUDE_CODE_SSH_REMOTE = '1'
  process.env.CLAUDE_CODE_SSH_REMOTE_TOKEN = 'host-token'
  setFlagSettingsInline({
    env: {
      ANTHROPIC_API_KEY: 'settings-key',
      ANTHROPIC_BASE_URL: 'https://settings.example',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'settings-model',
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '0',
      CLAUDE_CODE_SSH_REMOTE: '0',
      CLAUDE_CODE_SSH_REMOTE_TOKEN: 'settings-token',
      CLAUDE_CODE_USE_OPENAI: '0',
      CLAUDE_CODE_USE_GEMINI: '1',
      OPENAI_API_KEY: 'settings-openai-key',
      GEMINI_API_KEY: 'settings-gemini-key',
      GEMINI_BASE_URL: 'https://gemini.example',
      SSH_TEST_PASSTHROUGH: 'kept',
    },
  })
  resetSettingsCache()

  applySafeConfigEnvironmentVariables()
  applyConfigEnvironmentVariables()

  assert.equal(process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, '1')
  assert.equal(process.env.CLAUDE_CODE_SSH_REMOTE, '1')
  assert.equal(process.env.CLAUDE_CODE_SSH_REMOTE_TOKEN, 'host-token')
  assert.equal(process.env.CLAUDE_CODE_USE_OPENAI, undefined)
  assert.equal(process.env.CLAUDE_CODE_USE_GEMINI, undefined)
  assert.equal(process.env.ANTHROPIC_API_KEY, undefined)
  assert.equal(process.env.ANTHROPIC_BASE_URL, undefined)
  assert.equal(process.env.ANTHROPIC_DEFAULT_SONNET_MODEL, undefined)
  assert.equal(process.env.OPENAI_API_KEY, undefined)
  assert.equal(process.env.GEMINI_API_KEY, undefined)
  assert.equal(process.env.GEMINI_BASE_URL, undefined)
  assert.equal(process.env.SSH_TEST_PASSTHROUGH, 'kept')
})

test('settings cannot forge SSH session capabilities or permission bootstrap', () => {
  setFlagSettingsInline({
    env: {
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
      CLAUDE_CODE_SSH_LOCAL_UI: '1',
      CLAUDE_CODE_SSH_REMOTE: '1',
      CLAUDE_CODE_SSH_REMOTE_TOKEN: 'settings-token',
      CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP: 'eyJydWxlcyI6W119',
    },
  })
  resetSettingsCache()

  applySafeConfigEnvironmentVariables()
  applyConfigEnvironmentVariables()

  assert.equal(process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, undefined)
  assert.equal(process.env.CLAUDE_CODE_SSH_LOCAL_UI, undefined)
  assert.equal(process.env.CLAUDE_CODE_SSH_REMOTE, undefined)
  assert.equal(process.env.CLAUDE_CODE_SSH_REMOTE_TOKEN, undefined)
  assert.equal(process.env.CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP, undefined)
})

test('subprocessEnv strips SSH control token, bootstrap, and auth proxy sockets from child processes', () => {
  const saved = {
    CLAUDE_CODE_SSH_REMOTE_TOKEN: process.env.CLAUDE_CODE_SSH_REMOTE_TOKEN,
    CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP: process.env.CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP,
    CLAUDE_CODE_SSH_STDIO_PROXY: process.env.CLAUDE_CODE_SSH_STDIO_PROXY,
    ANTHROPIC_UNIX_SOCKET: process.env.ANTHROPIC_UNIX_SOCKET,
  }
  try {
    process.env.CLAUDE_CODE_SSH_REMOTE_TOKEN = 'secret-remote-token'
    process.env.CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP = 'secret-bootstrap'
    process.env.CLAUDE_CODE_SSH_STDIO_PROXY = '1'
    process.env.ANTHROPIC_UNIX_SOCKET = '/tmp/claude-ssh/api.sock'

    const env = subprocessEnv()
    assert.equal(env.CLAUDE_CODE_SSH_REMOTE_TOKEN, undefined)
    assert.equal(env.CLAUDE_CODE_SSH_PERMISSION_BOOTSTRAP, undefined)
    assert.equal(env.CLAUDE_CODE_SSH_STDIO_PROXY, undefined)
    assert.equal(env.ANTHROPIC_UNIX_SOCKET, undefined)
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

test('applyConfigEnvironmentVariables rolls back removed provider flags from settings', () => {
  setFlagSettingsInline({ env: { CLAUDE_CODE_USE_OPENAI: '1' } })
  resetSettingsCache()
  applyConfigEnvironmentVariables()
  assert.equal(process.env.CLAUDE_CODE_USE_OPENAI, '1')
  assert.equal(process.env.CLAUDE_CODE_USE_GEMINI, undefined)

  // Switching to Gemini removes CLAUDE_CODE_USE_OPENAI and sets CLAUDE_CODE_USE_GEMINI.
  setFlagSettingsInline({ env: { CLAUDE_CODE_USE_GEMINI: '1' } })
  resetSettingsCache()
  applyConfigEnvironmentVariables()
  assert.equal(process.env.CLAUDE_CODE_USE_OPENAI, undefined)
  assert.equal(process.env.CLAUDE_CODE_USE_GEMINI, '1')

  // Switching back to Anthropic removes CLAUDE_CODE_USE_GEMINI cleanly.
  setFlagSettingsInline({ env: {} })
  resetSettingsCache()
  applyConfigEnvironmentVariables()
  assert.equal(process.env.CLAUDE_CODE_USE_OPENAI, undefined)
  assert.equal(process.env.CLAUDE_CODE_USE_GEMINI, undefined)

  // A key externally overwritten after settings applied it is left alone.
  setFlagSettingsInline({ env: { CLAUDE_CODE_USE_OPENAI: '1' } })
  resetSettingsCache()
  applyConfigEnvironmentVariables()
  process.env.CLAUDE_CODE_USE_OPENAI = 'custom'
  setFlagSettingsInline({ env: {} })
  resetSettingsCache()
  applyConfigEnvironmentVariables()
  assert.equal(process.env.CLAUDE_CODE_USE_OPENAI, 'custom')
})
