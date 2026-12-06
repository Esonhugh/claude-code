import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPluginErrorMessage } from '../../types/plugin.js'
import { createPluginFromPath, loadPluginManifest } from './pluginLoader.js'

test('loads a plugin.json that starts with a UTF-8 BOM', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-bom-'))
  const manifestPath = join(dir, 'plugin.json')
  await writeFile(manifestPath, '\uFEFF' + JSON.stringify({ name: 'bom' }))
  expect(await loadPluginManifest(manifestPath, 'bom', 'test')).toMatchObject({
    name: 'bom',
  })
})

// Official 2.1.332 `claude plugin list` shows such a plugin as failed to load with this error.
test('a hooks.json that starts with a UTF-8 BOM fails the plugin load', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-bom-hooks-'))
  await mkdir(join(dir, '.claude-plugin'))
  await mkdir(join(dir, 'hooks'))
  await writeFile(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'bom-hooks' }))
  await writeFile(join(dir, 'hooks', 'hooks.json'), '\uFEFF' + JSON.stringify({ hooks: {} }))
  const { plugin, errors } = await createPluginFromPath(dir, 'bom-hooks@test', true, 'bom-hooks')
  expect(plugin.hooksConfig).toBeUndefined()
  expect(errors.map(getPluginErrorMessage)).toEqual(['Hook load failed: JSON Parse error: Unrecognized token \u2019 \u2019'])
})

test('a hook load error is written on one line with typographic quotes, like official 2.1.332', () => {
  expect(getPluginErrorMessage({ type: 'hook-load-failed', source: 's', plugin: 'p', hookPath: '/h.json', reason: 'JSON Parse error: Unexpected identifier "x"\n  at \'y\'' }))
    .toBe('Hook load failed: JSON Parse error: Unexpected identifier \u201Dx\u201D at \u2019y\u2019')
})
