import { describe, expect, it } from 'bun:test'
import { channelEntries, cleanConfig, configCounts, mcpChoices, overlayConfig, withEntry } from './sessionConfig'

describe('session config helpers', () => {
  it('sets and clears one entry, dropping an emptied map', () => {
    expect(withEntry(undefined, 'a@m', false)).toEqual({ 'a@m': false })
    expect(withEntry({ 'a@m': false }, 'b@m', true)).toEqual({ 'a@m': false, 'b@m': true })
    expect(withEntry({ 'a@m': false }, 'a@m', undefined)).toBeUndefined()
  })

  it('keeps only the fields that are set; empty channels still mean none', () => {
    expect(cleanConfig({ plugins: {}, mcp: undefined, channels: [], hooks: undefined })).toEqual({ channels: [] })
    expect(cleanConfig({ hooks: true })).toEqual({ hooks: true })
  })

  it('lists one --channels entry per plugin', () => {
    expect(
      channelEntries([
        { plugin: 'a@m', name: 'one' },
        { plugin: 'a@m', name: 'two' },
        { plugin: 'b@m', name: 'b' },
      ]),
    ).toEqual([
      { entry: 'plugin:a@m', plugin: 'a@m', names: ['one', 'two'] },
      { entry: 'plugin:b@m', plugin: 'b@m', names: ['b'] },
    ])
  })

  it('offers the reported MCP servers and the ones the config names', () => {
    expect(mcpChoices([{ name: 'github' }, { name: '' }], { mcp: { linear: false } })).toEqual(['github', 'linear'])
    expect(mcpChoices(undefined, {})).toEqual([])
  })

  it('counts what a config sets', () => {
    expect(configCounts({})).toEqual({ plugins: 0, mcp: 0, channels: null, hooksOff: false })
    expect(configCounts({ plugins: { 'a@m': true }, channels: [], hooks: false })).toEqual({ plugins: 1, mcp: 0, channels: 0, hooksOff: true })
  })

  it('overlays a session\'s own entries on its profile like the server', () => {
    expect(overlayConfig({ plugins: { 'a@m': true }, hooks: false }, { plugins: { 'b@m': false }, hooks: true, channels: [] })).toEqual({
      plugins: { 'a@m': true, 'b@m': false },
      channels: [],
      hooks: true,
    })
    expect(overlayConfig(undefined, undefined)).toEqual({})
  })
})
