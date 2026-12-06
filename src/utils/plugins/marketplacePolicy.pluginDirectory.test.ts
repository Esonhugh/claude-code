import { afterAll, expect, mock, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as settings from '../settings/settings.js'
import { SettingsSchema } from '../settings/types.js'

const config = mkdtempSync(join(tmpdir(), 'mkt-policy-config-'))
mkdirSync(config, { recursive: true })
writeFileSync(join(config, 'settings.json'), JSON.stringify({ enabledPlugins: { 'x@gone': true } }))
const previousConfigDir = process.env.CLAUDE_CONFIG_DIR
process.env.CLAUDE_CONFIG_DIR = config

// The module mock outlives this file: later test files in the same bun
// process import the mocked settings module. With no policy set it falls
// through to the real per-source settings, so their policySettings (e.g.
// setCachedSettingsForSource) still apply.
let policy: Record<string, unknown> | undefined
const { getSettingsForSource } = settings
mock.module('../settings/settings.js', () => ({
  ...settings,
  getSettingsForSource: (source: string) =>
    source === 'policySettings' && policy !== undefined
      ? policy
      : getSettingsForSource(source as never),
}))
const { addMarketplaceSource } = await import('./marketplaceManager.js')
const { formatSourceForDisplay } = await import('./marketplaceHelpers.js')
const { clearPluginCache, loadAllPluginsCacheOnly } = await import('./pluginLoader.js')

afterAll(() => {
  policy = undefined
  clearPluginCache()
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  rmSync(config, { recursive: true, force: true })
})

// Managed settings written for official 2.1.329 may list the built-in
// Directory sentinel; the rest of the list must still be enforced.
test('policy lists keep their entries next to {"source":"pluginDirectory"}', () => {
  const parsed = SettingsSchema().safeParse({
    strictKnownMarketplaces: [{ source: 'pluginDirectory' }, { source: 'github', repo: 'a/b' }],
    blockedMarketplaces: [{ source: 'pluginDirectory' }, { source: 'directory', path: '/m' }],
  })
  expect(parsed.success).toBe(true)
  expect(parsed.data?.strictKnownMarketplaces).toEqual([{ source: 'pluginDirectory' }, { source: 'github', repo: 'a/b' }])
  expect(parsed.data?.blockedMarketplaces).toEqual([{ source: 'pluginDirectory' }, { source: 'directory', path: '/m' }])
})

test.each([
  [[{ source: 'pluginDirectory' }], 'No external marketplaces are allowed.'],
  [[{ source: 'pluginDirectory' }, { source: 'github', repo: 'a/b' }], 'Allowed sources: github:a/b'],
  [[{ source: 'skills-dir' }], 'Allowed sources: skills-dir'],
])('an allowlist of %j refuses a folder with "%s"', async (strictKnownMarketplaces, reason) => {
  policy = { strictKnownMarketplaces }
  const path = mkdtempSync(join(tmpdir(), 'mkt-policy-'))
  await expect(addMarketplaceSource({ source: 'directory', path })).rejects.toThrow(
    `Marketplace source 'dir:${path}' is blocked by enterprise policy. ${reason}`,
  )
})

test('skills-dir is shown by name', () => {
  expect(formatSourceForDisplay({ source: 'skills-dir' })).toBe('skills-dir')
})

test.each([
  [[{ source: 'pluginDirectory' }], false],
  [[{ source: 'skills-dir' }], false],
  [[{ source: 'github', repo: 'q/q' }], true],
])('a blocklist of %j refuses a plugin of an unknown marketplace: %p', async (blockedMarketplaces, refused) => {
  policy = { blockedMarketplaces }
  clearPluginCache()
  const { errors } = await loadAllPluginsCacheOnly()
  expect(errors.some(e => e.type === 'marketplace-blocked-by-policy')).toBe(refused)
})
