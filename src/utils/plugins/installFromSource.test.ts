import { expect, test } from 'bun:test'
import {
  checkBarePluginName,
  checkInstallFromSourceArgs,
  CLI_INSTALL_FROM_SOURCE,
  marketplaceNotNameableMessage,
} from './installFromSource.js'

const usage = 'Usage: claude plugin install <plugin> --marketplace <source>'
const check = (plugins: string[], source?: string) =>
  checkInstallFromSourceArgs(plugins, source, CLI_INSTALL_FROM_SOURCE)

// As official 2.1.332 claude plugin install … --marketplace.
test('the source is checked before the plugin names', () => {
  expect(check(['a', 'b'], '-x')).toBe(
    `--marketplace needs a marketplace source (owner/repo or a URL). ${usage}`,
  )
  expect(check(['a'], '')).toContain('needs a marketplace source')
  expect(check(['a', 'b'], './m')).toBe(
    `--marketplace needs exactly one plugin name. ${usage}`,
  )
  expect(check([''], './m')).toContain('exactly one plugin name')
  expect(check(['a@b'], './m')).toBe(
    `Name the marketplace once: <plugin>@<marketplace>, or claude plugin install <plugin> --marketplace <source>`,
  )
  expect(check(['@x'], './m')).toBeNull()
  expect(check(['hello'], './m')).toBeNull()
})

test('the CLI wants a bare plugin name', () => {
  expect(checkBarePluginName('hello.v2_x-y')).toBeNull()
  expect(checkBarePluginName('@x')).toBe(
    `--marketplace needs the plugin's bare name. Each part of a plugin id (plugin@marketplace) may use only the letters a-z and A-Z, digits, ".", "_" and "-", and must start with a letter or digit. ${usage}`,
  )
})

test('a marketplace that cannot be named says whether it was added', () => {
  expect(marketplaceNotNameableMessage('a b', false)).toBe(
    `Marketplace "a b" can't be named after a plugin as <plugin>@<marketplace>, so nothing was installed from it.`,
  )
  expect(marketplaceNotNameableMessage('a b', true)).toEndWith(
    ' The marketplace itself was added, and is declared in user settings.',
  )
})
