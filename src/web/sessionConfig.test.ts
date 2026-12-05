import { describe, expect, it } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { overlayConfig, parseStoredConfig, sessionConfigSchema, sessionSpawnConfig, withChannelReceivers } from './sessionConfig.js'

const defaults = { defaultChannels: ['plugin:telegram@claude-plugins-official'] }

describe('sessionConfigSchema', () => {
  it('accepts plugin ids, channel entries and MCP names, and nothing else', () => {
    const schema = sessionConfigSchema()
    expect(schema.safeParse({ plugins: { 'a@m': true }, mcp: { 'my server': false }, channels: ['plugin:fakechat@lab'], hooks: false }).success).toBe(true)
    expect(schema.safeParse({ plugins: { '../x@m': true } }).success).toBe(false)
    expect(schema.safeParse({ channels: ['server:fakechat'] }).success).toBe(false)
    expect(schema.safeParse({ mcp: { 'a\nb': true } }).success).toBe(false)
    expect(schema.safeParse({ unknown: 1 }).success).toBe(false)
  })

  it('parses a stored row to {} when it is not a config', () => {
    expect(parseStoredConfig(null)).toEqual({})
    expect(parseStoredConfig('[1]')).toEqual({})
    expect(parseStoredConfig('{"hooks":false}')).toEqual({ hooks: false })
  })
})

describe('overlayConfig', () => {
  it('merges plugins and MCP per entry and takes channels and hooks whole', () => {
    expect(
      overlayConfig(
        { plugins: { 'a@m': true, 'b@m': true }, mcp: { x: false }, channels: ['plugin:a@m'], hooks: false },
        { plugins: { 'b@m': false }, channels: [], hooks: true },
      ),
    ).toEqual({ plugins: { 'a@m': true, 'b@m': false }, mcp: { x: false }, channels: [], hooks: true })
  })

  it('is empty for no profile and no overrides, and dedupes channels', () => {
    expect(overlayConfig()).toEqual({})
    expect(overlayConfig({ channels: ['plugin:a@m', 'plugin:a@m'] })).toEqual({ channels: ['plugin:a@m'] })
  })
})

describe('sessionSpawnConfig', () => {
  it('changes nothing for a session without a config: default channels, no --settings', () => {
    expect(sessionSpawnConfig({}, defaults)).toEqual({ channels: defaults.defaultChannels })
    expect(sessionSpawnConfig({ hooks: true }, defaults)).toEqual({ channels: defaults.defaultChannels })
  })

  it('uses the config\'s channels in place of the defaults, even none', () => {
    expect(sessionSpawnConfig({ channels: [] }, defaults)).toEqual({ channels: [] })
  })

  it('writes plugins, MCP and hooks into one --settings over the web\'s own --settings file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-sc-'))
    const base = join(dir, 'settings.json')
    writeFileSync(base, JSON.stringify({ model: 'opus', enabledPlugins: { 'a@m': true, 'c@m': true } }))
    const { settings } = sessionSpawnConfig(
      { plugins: { 'a@m': false }, mcp: { github: false }, hooks: false },
      { ...defaults, baseSettingsPath: base },
    )
    expect(JSON.parse(settings!)).toEqual({
      model: 'opus',
      enabledPlugins: { 'a@m': false, 'c@m': true },
      sessionMcpServers: { github: false },
      disableAllHooks: true,
    })
  })

  it('warns and goes on without a base file it cannot use', () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-sc-'))
    const notObject = join(dir, 'array.json')
    writeFileSync(notObject, '[]')
    const warnings: string[] = []
    const warn = (m: string) => warnings.push(m)
    for (const baseSettingsPath of [notObject, join(dir, 'missing.json')]) {
      const { settings } = sessionSpawnConfig({ hooks: false }, { ...defaults, baseSettingsPath, warn })
      expect(JSON.parse(settings!)).toEqual({ disableAllHooks: true })
    }
    expect(warnings).toHaveLength(2)
  })
})

describe('withChannelReceivers', () => {
  const rows = [
    { plugin: 'telegram@official', server: 'plugin:telegram:telegram' },
    { plugin: 'fakechat@lab', server: 'plugin:fakechat:fakechat' },
  ]

  it('names the sessions on each channel and the last one to turn it on as the receiver', () => {
    expect(
      withChannelReceivers(rows, [
        { sessionId: 'a', channel: 'plugin:telegram@official', since: 1 },
        { sessionId: 'b', channel: 'plugin:telegram:telegram', since: 2 },
        { sessionId: 'a', channel: 'plugin:fakechat:fakechat', since: 3 },
      ]).map(r => [r.sessions, r.receiver]),
    ).toEqual([
      [['b', 'a'], 'b'],
      [['a'], 'a'],
    ])
  })

  it('has no receiver for a channel no session listens on', () => {
    expect(withChannelReceivers(rows, [])[0]).toMatchObject({ sessions: [], receiver: null })
  })
})
