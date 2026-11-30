import { afterEach, expect, spyOn, test } from 'bun:test'
import type { LoadedPlugin } from '../../types/plugin.js'
import * as installedPlugins from '../../utils/plugins/installedPluginsManager.js'
import { pluginsRemovedWithMarketplace } from './ManageMarketplaces.js'

afterEach(() => {
  ;(installedPlugins.loadInstalledPluginsV2 as unknown as { mockRestore?: () => void }).mockRestore?.()
})

test('removing a marketplace lists every plugin its install records hold, loaded or not, like official 2.1.329', () => {
  spyOn(installedPlugins, 'loadInstalledPluginsV2').mockReturnValue({
    version: 2,
    plugins: { 'ok@m': [], 'broken@m': [], 'other@n': [] },
  } as unknown as ReturnType<typeof installedPlugins.loadInstalledPluginsV2>)
  const loaded = [
    { name: 'OK Plugin', source: 'ok@m' },
    { name: 'loose', source: 'loose@m' },
  ] as LoadedPlugin[]
  expect(pluginsRemovedWithMarketplace('m', loaded)).toEqual([
    { id: 'ok@m', name: 'OK Plugin' },
    { id: 'broken@m', name: 'broken' },
    { id: 'loose@m', name: 'loose' },
  ])
})
