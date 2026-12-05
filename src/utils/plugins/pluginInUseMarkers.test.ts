import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getProcessStartMetadata } from '../genericProcessUtils.js'
import {
  isCachedPluginVersionPath,
  isPluginVersionInUse,
  markPluginVersionsInUse,
  removeOwnPluginInUseMarkers,
  resetPluginInUseMarkersForTesting,
} from './pluginInUseMarkers.js'

let cache: string
const versionDir = (name: string) => {
  const path = join(cache, 'mkt', name, '1.0.0')
  mkdirSync(path, { recursive: true })
  return path
}
const marker = (path: string, name = String(process.pid)) => join(path, '.in_use', name)

beforeEach(() => {
  cache = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-in-use-')))
})
afterEach(() => {
  resetPluginInUseMarkersForTesting()
  rmSync(cache, { recursive: true, force: true })
})

test('only cache/<marketplace>/<plugin>/<version> paths get markers', () => {
  expect(isCachedPluginVersionPath(join(cache, 'mkt/alpha/1.0.0'), cache)).toBe(true)
  expect(isCachedPluginVersionPath(join(cache, 'mkt/alpha'), cache)).toBe(false)
  expect(isCachedPluginVersionPath(join(cache, 'mkt/alpha/1.0.0/sub'), cache)).toBe(false)
  expect(isCachedPluginVersionPath(join(cache, 'mkt/alpha/1.0.0.zip'), cache)).toBe(false)
  expect(isCachedPluginVersionPath(join(cache, '../elsewhere/alpha/1.0.0'), cache)).toBe(false)
})

test('a loaded version holds {pid, procStart} until exit; the .in_use directory stays', async () => {
  const alpha = versionDir('alpha')
  await markPluginVersionsInUse([alpha, alpha, join(cache, 'mkt/alpha'), '/not/in/cache/a/b/c'], cache)
  expect(readdirSync(join(alpha, '.in_use'))).toEqual([String(process.pid)])
  expect(JSON.parse(readFileSync(marker(alpha), 'utf-8'))).toEqual({
    pid: process.pid,
    ...(await getProcessStartMetadata(process.pid)),
  })
  expect(existsSync(join(cache, 'mkt/alpha/.in_use'))).toBe(false)
  expect(await isPluginVersionInUse(alpha)).toBe(true)

  removeOwnPluginInUseMarkers()
  expect(readdirSync(join(alpha, '.in_use'))).toEqual([])
  expect(await isPluginVersionInUse(alpha)).toBe(false)
})

test('a version reached through a symlink is not marked', async () => {
  const target = versionDir('alpha')
  const linked = join(cache, 'mkt', 'beta', '1.0.0')
  mkdirSync(join(cache, 'mkt', 'beta'))
  symlinkSync(target, linked)
  await markPluginVersionsInUse([linked], cache)
  expect(existsSync(join(target, '.in_use'))).toBe(false)
})

test('markers of dead or reused pids are stale and removed', async () => {
  const alpha = versionDir('alpha')
  mkdirSync(join(alpha, '.in_use'))
  // A reused pid: this process, but a different start time.
  writeFileSync(marker(alpha), JSON.stringify({ pid: process.pid, procStart: 'Thu Jan  1 00:00:00 1970' }))
  writeFileSync(marker(alpha, 'garbage'), 'not json')
  expect(await isPluginVersionInUse(alpha)).toBe(false)
  expect(readdirSync(join(alpha, '.in_use'))).toEqual([])
})

test('an empty marker counts as live for ten minutes', async () => {
  const alpha = versionDir('alpha')
  mkdirSync(join(alpha, '.in_use'))
  writeFileSync(marker(alpha, '1'), '')
  expect(await isPluginVersionInUse(alpha)).toBe(true)
  const old = (Date.now() - 11 * 60 * 1000) / 1000
  utimesSync(marker(alpha, '1'), old, old)
  expect(await isPluginVersionInUse(alpha)).toBe(false)
  expect(existsSync(marker(alpha, '1'))).toBe(false)
})

test('a version without markers is not in use', async () => {
  expect(await isPluginVersionInUse(versionDir('alpha'))).toBe(false)
})

test('markers are removed when the process exits through process.exit', async () => {
  const alpha = versionDir('alpha')
  const script = `const m = await import(${JSON.stringify(join(import.meta.dir, 'pluginInUseMarkers.ts'))})
await m.markPluginVersionsInUse([${JSON.stringify(alpha)}], ${JSON.stringify(cache)})
console.log(require('fs').readdirSync(${JSON.stringify(join(alpha, '.in_use'))}).length)
process.exit(0)`
  const child = Bun.spawnSync([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' })
  expect(child.stdout.toString().trim()).toBe('1')
  expect(child.exitCode).toBe(0)
  expect(readdirSync(join(alpha, '.in_use'))).toEqual([])
})
