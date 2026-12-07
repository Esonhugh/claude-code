#!/usr/bin/env bun
import assert from 'node:assert/strict'
import { mock } from 'bun:test'

;(globalThis as typeof globalThis & { MACRO: MacroGlobals }).MACRO = {
  VERSION: 'test',
}

// Copies: the namespaces follow the mocks, and the real exports go back at the end.
const settingsModule = { ...(await import('../../utils/settings/settings.js')) }
const pluginLoaderModule = {
  ...(await import('../../utils/plugins/pluginLoader.js')),
}
const installedPluginsModule = {
  ...(await import('../../utils/plugins/installedPluginsManager.js')),
}
const cacheModule = { ...(await import('../../utils/plugins/cacheUtils.js')) }
const optionsModule = {
  ...(await import('../../utils/plugins/pluginOptionsStorage.js')),
}
const directoriesModule = {
  ...(await import('../../utils/plugins/pluginDirectories.js')),
}

let settingsError: Error | null = new Error('settings are read-only')
let installationPresent = true
let installationRemoved = false
let cachesCleared = false
let versionOrphaned = false
let optionsDeleted = false
let dataDirDeleted = false
let loadedPlugins: unknown[] = []
const settingsBySource = {
  userSettings: {
    enabledPlugins: { 'example@marketplace': true } as Record<
      string,
      boolean | string[] | undefined
    >,
  },
  projectSettings: { enabledPlugins: {} as Record<string, boolean> },
  localSettings: { enabledPlugins: {} as Record<string, boolean> },
  flagSettings: { enabledPlugins: {} as Record<string, boolean> },
  policySettings: { enabledPlugins: {} as Record<string, boolean> },
}

mock.module('../../utils/settings/settings.js', () => ({
  ...settingsModule,
  getSettingsForSource: (source: keyof typeof settingsBySource) =>
    settingsBySource[source],
  updateSettingsForSource: (
    source: keyof typeof settingsBySource,
    update: { enabledPlugins?: Record<string, boolean | string[] | undefined> },
  ) => {
    if (!settingsError && update.enabledPlugins) {
      // As the real update: merged in, an undefined value deletes its key.
      const merged = { ...settingsBySource[source].enabledPlugins, ...update.enabledPlugins }
      for (const [key, value] of Object.entries(merged)) if (value === undefined) delete merged[key]
      settingsBySource[source].enabledPlugins = merged as never
    }
    return { error: settingsError }
  },
}))
mock.module('../../utils/plugins/pluginLoader.js', () => ({
  ...pluginLoaderModule,
  loadAllPlugins: async () => ({ enabled: loadedPlugins, disabled: [] }),
  loadAllPluginsCacheOnly: async () => ({
    enabled: [{ name: 'url-probe', source: 'url-probe@inline', enabled: true }],
    disabled: [],
    errors: [],
  }),
}))
mock.module('../../utils/plugins/installedPluginsManager.js', () => ({
  ...installedPluginsModule,
  loadInstalledPluginsV2: () => ({
    version: 2,
    plugins: installationPresent
      ? {
          'example@marketplace': [
            { scope: 'user', installPath: '/tmp/example-plugin' },
          ],
        }
      : {},
  }),
  removePluginInstallation: () => {
    installationRemoved = true
    installationPresent = false
  },
}))
mock.module('../../utils/plugins/cacheUtils.js', () => ({
  ...cacheModule,
  clearAllCaches: () => {
    cachesCleared = true
  },
  markPluginVersionOrphaned: async () => {
    versionOrphaned = true
  },
}))
mock.module('../../utils/plugins/pluginOptionsStorage.js', () => ({
  ...optionsModule,
  deletePluginOptions: () => {
    optionsDeleted = true
  },
}))
mock.module('../../utils/plugins/pluginDirectories.js', () => ({
  ...directoriesModule,
  deletePluginDataDir: async () => {
    dataDirDeleted = true
  },
}))

const { setPluginEnabledOp, uninstallPluginOp } = await import(
  './pluginOperations.js'
)
const result = await uninstallPluginOp('example@marketplace')

assert.equal(result.success, false)
assert.match(result.message, /settings are read-only/)
assert.equal(installationRemoved, false)
assert.equal(cachesCleared, false)
assert.equal(versionOrphaned, false)
assert.equal(optionsDeleted, false)
assert.equal(dataDirDeleted, false)

settingsError = null
const successResult = await uninstallPluginOp('example@marketplace')

assert.equal(successResult.success, true)
assert.equal(successResult.pluginId, 'example@marketplace')
assert.equal(successResult.scope, 'user')
assert.equal(installationRemoved, true)
assert.equal(cachesCleared, true)
assert.equal(versionOrphaned, true)
assert.equal(optionsDeleted, true)
assert.equal(dataDirDeleted, true)

settingsBySource.userSettings.enabledPlugins['cc-plugin-agents-md@builtin'] = false
settingsBySource.projectSettings.enabledPlugins['agents-md@builtin'] = false
const overriddenBuiltin = await setPluginEnabledOp(
  'cc-plugin-agents-md@builtin',
  true,
)
assert.equal(overriddenBuiltin.success, false)
assert.match(overriddenBuiltin.message, /project settings/i)
assert.equal(
  settingsBySource.userSettings.enabledPlugins['cc-plugin-agents-md@builtin'],
  false,
)

settingsBySource.projectSettings.enabledPlugins = {}
settingsBySource.policySettings.enabledPlugins['cc-plugin-agents-md@builtin'] = false
const managedBuiltin = await setPluginEnabledOp('agents-md@builtin', true)
assert.equal(managedBuiltin.success, false)
assert.match(managedBuiltin.message, /policy|organization/i)
assert.equal(
  settingsBySource.userSettings.enabledPlugins['cc-plugin-agents-md@builtin'],
  false,
)

settingsBySource.policySettings.enabledPlugins = {}
const enabledBuiltin = await setPluginEnabledOp('cc-plugin-agents-md@builtin', true)
assert.equal(enabledBuiltin.success, true)
assert.equal(enabledBuiltin.message, 'Successfully enabled plugin: cc-plugin-agents-md')
assert.equal(
  settingsBySource.userSettings.enabledPlugins['cc-plugin-agents-md@builtin'],
  true,
)

// A legacy id writes the canonical key and drops only its own legacy key.
settingsBySource.userSettings.enabledPlugins['diff@builtin'] = true
settingsBySource.userSettings.enabledPlugins['agents-md@builtin'] = true
const legacyDisable = await setPluginEnabledOp('agents-md@builtin', false)
assert.equal(legacyDisable.success, true)
assert.equal(legacyDisable.pluginId, 'cc-plugin-agents-md@builtin')
assert.equal(legacyDisable.message, 'Successfully disabled plugin: cc-plugin-agents-md')
assert.equal(settingsBySource.userSettings.enabledPlugins['cc-plugin-agents-md@builtin'], false)
assert.equal('agents-md@builtin' in settingsBySource.userSettings.enabledPlugins, false)
assert.equal(settingsBySource.userSettings.enabledPlugins['diff@builtin'], true)
delete settingsBySource.userSettings.enabledPlugins['diff@builtin']

// Built-ins this build does not ship are unknown ids, and nothing is written.
for (const id of ['cc-plugin-telemetry@builtin', 'telemetry@builtin', 'cc-plugin-privacy@builtin', 'bogus@builtin']) {
  const before = JSON.stringify(settingsBySource.userSettings.enabledPlugins)
  const unknown = await setPluginEnabledOp(id, true)
  assert.equal(unknown.success, false)
  assert.equal(
    unknown.message,
    `Plugin "${id}" is not a built-in plugin. To see them, run \`claude plugin list\`, or /plugin in a session.`,
  )
  assert.equal(JSON.stringify(settingsBySource.userSettings.enabledPlugins), before)
}

settingsBySource.userSettings.enabledPlugins['read-only@marketplace'] = false
settingsBySource.flagSettings.enabledPlugins['read-only@marketplace'] = true
const readOnlyDisable = await setPluginEnabledOp('read-only@marketplace', false)
assert.equal(readOnlyDisable.success, false)
assert.match(readOnlyDisable.message, /command-line settings/i)
assert.equal(
  settingsBySource.userSettings.enabledPlugins['read-only@marketplace'],
  false,
)

settingsBySource.flagSettings.enabledPlugins = {}
settingsBySource.policySettings.enabledPlugins['blocked@marketplace'] = false
const policyEnable = await setPluginEnabledOp('blocked@marketplace', true)
assert.equal(policyEnable.success, false)
assert.match(policyEnable.message, /organization policy/i)

// A --plugin-url session plugin is addressable by its bare name, like --plugin-dir.
const { setInlinePluginUrls } = await import('../../bootstrap/state.js')
setInlinePluginUrls(['https://plugins.test/url-probe.zip'])
const urlDisable = await setPluginEnabledOp('url-probe', false)
setInlinePluginUrls([])
assert.equal(urlDisable.success, true, urlDisable.message)
assert.equal(urlDisable.pluginId, 'url-probe@inline')
assert.equal(
  settingsBySource.userSettings.enabledPlugins['url-probe@inline'],
  false,
)

// As official 2.1.332: a built-in has no install record, so uninstall finds none.
loadedPlugins = [{ name: 'cc-plugin-agents-md', source: 'cc-plugin-agents-md@builtin', isBuiltin: true, enabled: true }]
const builtinUninstall = await uninstallPluginOp('cc-plugin-agents-md@builtin')
loadedPlugins = []
assert.equal(builtinUninstall.success, false)
assert.equal(builtinUninstall.message, 'Plugin "cc-plugin-agents-md@builtin" not found in installed plugins')

// Module mocks outlive this file when test files share one bun test process.
mock.module('../../utils/settings/settings.js', () => settingsModule)
mock.module('../../utils/plugins/pluginLoader.js', () => pluginLoaderModule)
mock.module(
  '../../utils/plugins/installedPluginsManager.js',
  () => installedPluginsModule,
)
mock.module('../../utils/plugins/cacheUtils.js', () => cacheModule)
mock.module('../../utils/plugins/pluginOptionsStorage.js', () => optionsModule)
mock.module('../../utils/plugins/pluginDirectories.js', () => directoriesModule)

console.log('pluginOperations.test.ts passed')
