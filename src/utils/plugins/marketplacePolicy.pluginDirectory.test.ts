import { expect, mock, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as settings from '../settings/settings.js'
import { SettingsSchema } from '../settings/types.js'

let policy: Record<string, unknown> = {}
mock.module('../settings/settings.js', () => ({
  ...settings,
  getSettingsForSource: (source: string) =>
    source === 'policySettings' ? policy : settings.getSettingsForSource(source as never),
}))
const { addMarketplaceSource } = await import('./marketplaceManager.js')
const { formatSourceForDisplay } = await import('./marketplaceHelpers.js')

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
