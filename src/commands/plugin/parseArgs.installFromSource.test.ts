import { expect, test } from 'bun:test'
import { parsePluginArgs } from './parseArgs.js'

const usage = '/plugin install <plugin> --marketplace <source>'

// As official 2.1.332 /plugin install … --marketplace.
test('install --marketplace names one plugin and a source', () => {
  expect(parsePluginArgs('install hello --marketplace ./mkt')).toEqual({
    type: 'install-from-source',
    plugin: 'hello',
    marketplaceSource: './mkt',
  })
  expect(parsePluginArgs('i --marketplace=owner/repo hello')).toEqual({
    type: 'install-from-source',
    plugin: 'hello',
    marketplaceSource: 'owner/repo',
  })
  // The slash form leaves the plugin name to the marketplace to resolve.
  expect(parsePluginArgs('install @x --marketplace ./mkt')).toMatchObject({
    type: 'install-from-source',
    plugin: '@x',
  })
})

test('install --marketplace usage errors name the slash command', () => {
  expect(parsePluginArgs('install a b --marketplace ./mkt')).toEqual({
    type: 'usage-error',
    message: `--marketplace needs exactly one plugin name. Usage: ${usage}`,
  })
  expect(parsePluginArgs('install hello --marketplace')).toEqual({
    type: 'usage-error',
    message: `--marketplace needs a marketplace source (owner/repo or a URL). Usage: ${usage}`,
  })
  expect(parsePluginArgs('install hello@m --marketplace ./mkt')).toEqual({
    type: 'usage-error',
    message: `Name the marketplace once: <plugin>@<marketplace>, or ${usage}`,
  })
})

test('install without --marketplace is unchanged', () => {
  expect(parsePluginArgs('install hello@m')).toEqual({
    type: 'install',
    plugin: 'hello',
    marketplace: 'm',
  })
})
