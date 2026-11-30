import { expect, test } from 'bun:test'
import { detectDelistedPlugins } from './pluginBlocklist.js'
import type { InstalledPluginsFileV2, PluginMarketplace } from './schemas.js'

test('a plugin the marketplace renamed is not delisted, like official 2.1.329', () => {
  const installed = { version: 2, plugins: { 'old@m': [], 'gone@m': [], 'dropped@m': [] } } as unknown as InstalledPluginsFileV2
  const marketplace = {
    name: 'm',
    owner: { name: 'o' },
    plugins: [{ name: 'new', source: './new' }],
    renames: { old: 'new', dropped: null },
  } as unknown as PluginMarketplace
  expect(detectDelistedPlugins(installed, marketplace, 'm')).toEqual(['gone@m', 'dropped@m'])
})
