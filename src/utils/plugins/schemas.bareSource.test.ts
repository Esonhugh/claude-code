import { expect, test } from 'bun:test'
import { PluginMarketplaceSchema, resolveBareSourceNames } from './schemas.js'

const marketplace = (pluginRoot: unknown) => ({
  name: 'mkt',
  owner: { name: 'o' },
  metadata: { pluginRoot },
  plugins: [
    { name: 'a', source: 'a' },
    { name: 'b', source: './b' },
    { name: 'c', source: 'x..y' },
  ],
})

test('bare plugin sources resolve under metadata.pluginRoot like official 2.1.329', () => {
  const sources = (pluginRoot: unknown) =>
    (resolveBareSourceNames(marketplace(pluginRoot)) as { plugins: { source: unknown }[] }).plugins.map(p => p.source)
  expect(sources('./plugins/')).toEqual(['./plugins/a', './b', 'x..y'])
  expect(sources('plugins/sub')).toEqual(['./plugins/sub/a', './b', 'x..y'])
  expect(sources('.')).toEqual(['./a', './b', 'x..y'])
  for (const outside of ['../x', '/abs', 'a\\b', 'c:x', '', 'a//b', 5]) {
    expect(sources(outside)).toEqual(['a', './b', 'x..y'])
  }
  const parsed = PluginMarketplaceSchema().parse(resolveBareSourceNames(marketplace('./plugins')))
  expect(parsed.plugins[0]?.source).toBe('./plugins/a')
})
