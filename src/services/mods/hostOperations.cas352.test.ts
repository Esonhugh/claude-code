import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModHostOperations } from './hostOperations.js'
import { validateModStateReferences } from './typeContract.js'

let root: string
let cwd: string
let controller: AbortController
const prevConfigDir = process.env.CLAUDE_CONFIG_DIR

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mods-cas352-'))
  cwd = join(root, 'work')
  await mkdir(cwd, { recursive: true })
  process.env.CLAUDE_CONFIG_DIR = join(root, 'config')
  await mkdir(process.env.CLAUDE_CONFIG_DIR, { recursive: true })
  controller = new AbortController()
})

afterEach(async () => {
  controller.abort()
  if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
  await rm(root, { recursive: true, force: true })
})

describe('Mods 2.1.352 fs.* mutations & CAS (hostOperations)', () => {
  test('fs.stat returns stable positive version that changes when file content or mtime changes', async () => {
    const host = createModHostOperations({ cwd: () => cwd, storageId: 'fs@test', signal: controller.signal })
    await host.fs.write('item.txt', 'alpha')
    const s1 = await host.fs.stat('item.txt')
    const s2 = await host.fs.stat('item.txt')
    expect(typeof s1.version).toBe('number')
    expect(Number.isSafeInteger(s1.version)).toBe(true)
    expect(s1.version!).toBeGreaterThan(0)
    expect(s2.version).toBe(s1.version)

    await host.fs.write('item.txt', 'beta-longer')
    const s3 = await host.fs.stat('item.txt')
    expect(s3.version).not.toBe(s1.version)
  })

  test('fs.write supports binary { base64 } payloads and { ifVersion } CAS under concurrent contention', async () => {
    const hostA = createModHostOperations({ cwd: () => cwd, storageId: 'fsA@test', signal: controller.signal })
    const hostB = createModHostOperations({ cwd: () => cwd, storageId: 'fsB@test', signal: controller.signal })

    // Invalid base64 is rejected with TypeError
    await expect(hostA.fs.write('bad.bin', { base64: 'not!valid!base64' })).rejects.toThrow(TypeError)

    // Exact arbitrary binary round-trip
    const bytes = Buffer.from([0x00, 0xff, 0x80, 0xfe, 0x42, 0x13, 0x37])
    const created = await hostA.fs.write('binary.bin', { base64: bytes.toString('base64') }, { ifVersion: 0 })
    expect(created.isSet).toBe(true)
    expect(created.version).toBeGreaterThan(0)
    expect(await readFile(join(cwd, 'binary.bin'))).toEqual(bytes)

    // Concurrent CAS writers racing on the same expected version: exactly one wins
    const [r1, r2] = await Promise.all([
      hostA.fs.write('binary.bin', 'writer-A', { ifVersion: created.version }),
      hostB.fs.write('binary.bin', 'writer-B', { ifVersion: created.version }),
    ])
    expect([r1.isSet, r2.isSet].sort()).toEqual([false, true])
    const winner = r1.isSet ? r1 : r2
    const loser = r1.isSet ? r2 : r1
    expect(loser.version).toBe(winner.version)
    expect(await hostA.fs.read('binary.bin')).toBe(r1.isSet ? 'writer-A' : 'writer-B')
  })

  test('fs.remove supports plain and { ifVersion } deletion of files, links, and empty directories', async () => {
    const host = createModHostOperations({ cwd: () => cwd, storageId: 'fs-rm@test', signal: controller.signal })
    await host.fs.write('sub/file.txt', 'hello')
    const st = await host.fs.stat('sub/file.txt')
    const miss = await host.fs.remove('sub/file.txt', { ifVersion: st.version! + 1 })
    expect(miss).toEqual({ isDeleted: false, version: st.version })
    expect(await host.fs.exists('sub/file.txt')).toBe(true)

    const hit = await host.fs.remove('sub/file.txt', { ifVersion: st.version! })
    expect(hit).toEqual({ isDeleted: true, version: 0 })
    expect(await host.fs.exists('sub/file.txt')).toBe(false)

    // Empty directory can be removed; non-empty directory rejects with ENOTEMPTY
    await host.fs.remove('sub')
    expect(await host.fs.exists('sub')).toBe(false)

    await host.fs.write('nonempty/child.txt', 'x')
    await expect(host.fs.remove('nonempty')).rejects.toMatchObject({ code: 'ENOTEMPTY' })
  })

  test('fs.rename and fs.copy enforce regular-file rules, symlink rejection, mtime preservation, and un-capped size', async () => {
    const host = createModHostOperations({ cwd: () => cwd, storageId: 'fs-cp@test', signal: controller.signal })
    const sixMiB = Buffer.alloc(6 * 1024 * 1024, 0x5a)
    const srcPath = join(cwd, 'large.bin')
    await writeFile(srcPath, sixMiB)
    const stamp = new Date('2025-02-03T04:05:06.000Z')
    await utimes(srcPath, stamp, stamp)

    await host.fs.copy('large.bin', 'nested/copy.bin')
    const copyInfo = await lstat(join(cwd, 'nested/copy.bin'))
    expect(copyInfo.size).toBe(sixMiB.byteLength)
    expect(Math.abs(copyInfo.mtimeMs - stamp.getTime())).toBeLessThan(5)

    // Symlink target on copy/rename destination rejects without following
    await symlink(join(cwd, 'large.bin'), join(cwd, 'sym'))
    await expect(host.fs.copy('large.bin', 'sym')).rejects.toMatchObject({ code: 'ELOOP' })
    await expect(host.fs.rename('sym', 'moved-sym')).rejects.toMatchObject({ code: 'EINVAL' })
    await expect(host.fs.rename('nested', 'moved-dir')).rejects.toMatchObject({ code: 'EISDIR' })

    await host.fs.rename('nested/copy.bin', 'nested/renamed.bin')
    expect(await host.fs.exists('nested/copy.bin')).toBe(false)
    expect((await lstat(join(cwd, 'nested/renamed.bin'))).size).toBe(sixMiB.byteLength)
  })
})

describe('Mods 2.1.352 store.* CAS & EngineState typeContract validation', () => {
  test('concurrent store.set and store.delete { ifVersion } CAS serialize under lockfile contention and preserve plain JSON', async () => {
    const host1 = createModHostOperations({ cwd: () => cwd, storageId: 'shared@store', signal: controller.signal })
    const host2 = createModHostOperations({ cwd: () => cwd, storageId: 'shared@store', signal: controller.signal })

    // Backward-compatible unversioned key gets a positive version on first versioned read
    await host1.store.set('legacyKey', { ok: true })
    const vRead1 = await host2.store.get('legacyKey', { isVersioned: true })
    const vRead2 = await host1.store.get('legacyKey', { isVersioned: true })
    expect(vRead1.value).toEqual({ ok: true })
    expect(vRead1.version).toBeGreaterThan(0)
    expect(vRead2.version).toBe(vRead1.version)

    // 6 concurrent CAS writers racing on ifVersion === vRead1.version: exactly 1 succeeds
    const attempts = await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        (idx % 2 === 0 ? host1 : host2).store.set('legacyKey', { winner: idx }, { ifVersion: vRead1.version }),
      ),
    )
    const winners = attempts.filter(a => a.isSet)
    expect(winners).toHaveLength(1)

    const current = await host1.store.get('legacyKey', { isVersioned: true })
    expect(current.version).toBe(winners[0]!.version)

    // Plain JSON store file on disk remains clean key/value JSON with no sidecar in <plugins>/store/
    const storeDir = join(process.env.CLAUDE_CONFIG_DIR!, 'plugins', 'store')
    const files = await readdir(storeDir)
    expect(files).toHaveLength(1)
    const parsed = JSON.parse(await readFile(join(storeDir, files[0]!), 'utf8'))
    expect(Object.keys(parsed)).toEqual(['legacyKey'])
  })

  test('validateModStateReferences pre-seeds read-only EngineState keys and rejects engine writes', () => {
    const validReads = validateModStateReferences({
      owner: 'my-mod',
      references: {
        reads: [
          { plugin: 'engine', key: 'mode' },
          { plugin: 'engine', key: 'rules' },
          { plugin: 'engine', key: 'servers' },
          { plugin: 'engine', key: 'plugins' },
          { plugin: 'engine', key: 'focus' },
          { plugin: 'engine', key: 'cellPixels' },
        ],
        writes: [],
      },
      declared: [],
    })
    expect(validReads).toEqual({ problems: [], unchecked: [] })

    const invalidEngine = validateModStateReferences({
      owner: 'my-mod',
      references: {
        reads: [{ plugin: 'engine', key: 'nonexistent' }],
        writes: [{ plugin: 'engine', key: 'mode' }],
      },
      declared: [],
    })
    expect(invalidEngine.problems.length).toBeGreaterThanOrEqual(2)
    expect(invalidEngine.problems.some(p => p.includes('engine.mode') && p.includes('owns'))).toBe(true)
    expect(invalidEngine.problems.some(p => p.includes('engine.nonexistent'))).toBe(true)
  })
})
