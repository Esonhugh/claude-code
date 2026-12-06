import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupStaleBuiltinModTrees } from './index.js'
import { OFFICIAL_ARCHIVE_SHA256 } from '../builtinMods.js'
import { TRUSTED_DIFF_ARCHIVE_SHA256S } from '../builtinShippedMods.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function cache(entries: Record<string, Date>): string {
  const root = mkdtempSync(join(tmpdir(), 'builtin-mods-gc-'))
  roots.push(root)
  for (const [name, mtime] of Object.entries(entries)) {
    mkdirSync(join(root, name))
    writeFileSync(join(root, name, 'f'), '')
    utimesSync(join(root, name), mtime, mtime)
  }
  return root
}

const old = new Date('2026-01-01T00:00:00Z')
const cutoff = new Date('2026-06-01T00:00:00Z')
const recent = new Date('2026-11-01T00:00:00Z')
const other = 'a'.repeat(64)

test('removes trees and declaration caches of archives this build does not ship once unused past the cutoff', async () => {
  const root = cache({
    [other]: old,
    [`${other}.declarations`]: old,
    ['b'.repeat(64)]: recent,
  })
  expect(await cleanupStaleBuiltinModTrees(cutoff, root)).toBe(2)
  expect(readdirSync(root)).toEqual(['b'.repeat(64)])
})

test('keeps the trees this build loads however old, and drops their interrupted leftovers', async () => {
  const diff = TRUSTED_DIFF_ARCHIVE_SHA256S[0]!
  const root = cache({
    [OFFICIAL_ARCHIVE_SHA256]: old,
    [`${OFFICIAL_ARCHIVE_SHA256}.declarations`]: old,
    [diff]: old,
    [`${diff}.tmp.123.uuid`]: old,
    [`${diff}.stale.123.uuid`]: recent,
  })
  expect(await cleanupStaleBuiltinModTrees(cutoff, root)).toBe(1)
  expect(readdirSync(root).sort()).toEqual([
    OFFICIAL_ARCHIVE_SHA256, `${OFFICIAL_ARCHIVE_SHA256}.declarations`, diff, `${diff}.stale.123.uuid`,
  ].sort())
})

test('a missing cache root and a repeat run are no-ops', async () => {
  expect(await cleanupStaleBuiltinModTrees(cutoff, join(tmpdir(), 'builtin-mods-gc-missing'))).toBe(0)
  const root = cache({ [other]: old })
  expect(await cleanupStaleBuiltinModTrees(cutoff, root)).toBe(1)
  expect(await cleanupStaleBuiltinModTrees(cutoff, root)).toBe(0)
  expect(existsSync(join(root, other))).toBe(false)
})
