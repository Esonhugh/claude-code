import { describe, expect, test } from 'bun:test'
import {
  builtinPluginSetting,
  canonicalBuiltinPluginId,
  legacyBuiltinPluginIds,
} from './builtinPluginIds.js'

describe('built-in plugin ids', () => {
  test('maps legacy ids to their 2.1.332 names', () => {
    expect(canonicalBuiltinPluginId('agents-md@builtin')).toBe('cc-plugin-agents-md@builtin')
    expect(canonicalBuiltinPluginId('diff@builtin')).toBe('cc-plugin-diff@builtin')
    expect(canonicalBuiltinPluginId('plugin-authoring@builtin')).toBe('cc-plugin-plugin-authoring@builtin')
    expect(canonicalBuiltinPluginId('cc-plugin-agents-md@builtin')).toBe('cc-plugin-agents-md@builtin')
  })

  test('knows no telemetry, privacy or other built-in', () => {
    for (const id of [
      'cc-plugin-telemetry@builtin', 'telemetry@builtin',
      'cc-plugin-privacy@builtin', 'privacy@builtin',
      'nope@builtin', 'cc-plugin-agents-md@official',
    ])
      expect(canonicalBuiltinPluginId(id)).toBeUndefined()
  })

  test('lists only the legacy keys of the named plugin', () => {
    expect(legacyBuiltinPluginIds('cc-plugin-agents-md')).toEqual(['agents-md@builtin'])
    expect(legacyBuiltinPluginIds('cc-plugin-telemetry')).toEqual([])
  })

  test('reads the canonical key ahead of a legacy one', () => {
    expect(builtinPluginSetting({ 'agents-md@builtin': false, 'cc-plugin-agents-md@builtin': true }, 'cc-plugin-agents-md')).toBe(true)
    expect(builtinPluginSetting({ 'agents-md@builtin': false }, 'cc-plugin-agents-md')).toBe(false)
    expect(builtinPluginSetting({ 'diff@builtin': false }, 'diff')).toBe(false)
    expect(builtinPluginSetting({}, 'cc-plugin-agents-md')).toBeUndefined()
    expect(builtinPluginSetting(undefined, 'cc-plugin-agents-md')).toBeUndefined()
  })
})
