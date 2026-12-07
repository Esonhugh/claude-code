import { afterEach, describe, expect, test } from 'bun:test'
import { setFlagSettingsInline } from '../../bootstrap/state.js'
import { saveCurrentProjectConfig } from '../../utils/config.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { isMcpServerDisabled } from './config.js'

function flagSettings(settings: Record<string, unknown> | null): void {
  setFlagSettingsInline(settings)
  resetSettingsCache()
}

afterEach(() => {
  flagSettings(null)
  saveCurrentProjectConfig(current => ({ ...current, disabledMcpServers: [] }))
})

describe('sessionMcpServers (claude web per-session MCP)', () => {
  test('turns a globally disabled server on and an enabled one off for this process', () => {
    saveCurrentProjectConfig(current => ({ ...current, disabledMcpServers: ['github'] }))
    expect(isMcpServerDisabled('github')).toBe(true)
    expect(isMcpServerDisabled('linear')).toBe(false)

    flagSettings({ sessionMcpServers: { github: true, linear: false } })
    expect(isMcpServerDisabled('github')).toBe(false)
    expect(isMcpServerDisabled('linear')).toBe(true)
  })

  test('a server it does not list keeps the global state', () => {
    saveCurrentProjectConfig(current => ({ ...current, disabledMcpServers: ['github'] }))
    flagSettings({ sessionMcpServers: { linear: false } })
    expect(isMcpServerDisabled('github')).toBe(true)
    expect(isMcpServerDisabled('slack')).toBe(false)
  })

  test('inherited object keys are not server names', () => {
    flagSettings({ sessionMcpServers: {} })
    expect(isMcpServerDisabled('constructor')).toBe(false)
    expect(isMcpServerDisabled('toString')).toBe(false)
  })
})
