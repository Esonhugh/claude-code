import { describe, expect, test } from 'bun:test'
import { builtinPluginIdsPatch } from './migrateBuiltinPluginIds.js'

describe('builtinPluginIdsPatch', () => {
  test('moves legacy built-in keys to their 2.1.332 names', () => {
    expect(builtinPluginIdsPatch({
      enabledPlugins: { 'agents-md@builtin': false, 'diff@builtin': true, 'x@market': true },
      pluginConfigs: { 'agents-md@builtin': { options: { instructionFiles: 'claude-md' } } },
    })).toEqual({
      enabledPlugins: {
        'agents-md@builtin': undefined, 'cc-plugin-agents-md@builtin': false,
        'diff@builtin': undefined, 'cc-plugin-diff@builtin': true,
      },
      pluginConfigs: {
        'agents-md@builtin': undefined,
        'cc-plugin-agents-md@builtin': { options: { instructionFiles: 'claude-md' } },
      },
    })
  })

  test('keeps an existing canonical key and still drops the legacy one', () => {
    expect(builtinPluginIdsPatch({
      enabledPlugins: { 'plugin-authoring@builtin': true, 'cc-plugin-plugin-authoring@builtin': false },
    })).toEqual({ enabledPlugins: { 'plugin-authoring@builtin': undefined } })
  })

  test('has nothing to do once migrated, and leaves unknown built-ins alone', () => {
    expect(builtinPluginIdsPatch({
      enabledPlugins: { 'cc-plugin-agents-md@builtin': true, 'cc-plugin-telemetry@builtin': false, 'telemetry@builtin': false },
    })).toBeNull()
    expect(builtinPluginIdsPatch({})).toBeNull()
  })
})
