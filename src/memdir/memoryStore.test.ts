import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setOriginalCwd } from '../bootstrap/state.js'
import { parseFrontmatter } from '../utils/frontmatterParser.js'
import { buildMemoryIndex, memoryLastUsed, resetMemoryIndexForTesting, searchMemory } from './memoryIndex.js'
import { forgetMemory, memoryExists, memoryFilePath, rememberMemory } from './memoryStore.js'
import { unusedDaysOnUse } from './memoryUse.js'
import { getAutoMemPath, getAutoMemTrashDir, isSqliteMemoryEnabled } from './paths.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'memory-store-')))
const prevConfigDir = process.env.CLAUDE_CONFIG_DIR
const prevMemOverride = process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
const DAY_MS = 86_400_000
let memDir: string

const read = (name: string) => readFileSync(join(memDir, name), 'utf8')
const trash = () => (existsSync(getAutoMemTrashDir()) ? readdirSync(getAutoMemTrashDir()) : [])
const save = (name: string, body: string, description = `about ${name}`) =>
  rememberMemory({ name, description, type: 'project', body })

beforeAll(() => {
  process.env.CLAUDE_CONFIG_DIR = join(root, 'config')
  const cwd = join(root, 'work')
  mkdirSync(cwd, { recursive: true })
  setOriginalCwd(cwd)
  // Never let fixtures land in a real memory directory set by the environment.
  process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = join(root, 'memory')
  getAutoMemPath.cache.clear?.()
  memDir = getAutoMemPath()
  expect(memDir.startsWith(root)).toBe(true)
  expect(getAutoMemTrashDir().startsWith(join(root, 'config', 'memory-trash'))).toBe(true)
  isSqliteMemoryEnabled.cache.set(undefined, true)
})

beforeEach(() => {
  rmSync(memDir, { recursive: true, force: true })
  rmSync(getAutoMemTrashDir(), { recursive: true, force: true })
  mkdirSync(memDir, { recursive: true })
  resetMemoryIndexForTesting(':memory:')
})

afterAll(() => {
  resetMemoryIndexForTesting()
  isSqliteMemoryEnabled.cache.clear?.()
  if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
  if (prevMemOverride === undefined) delete process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
  else process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = prevMemOverride
  getAutoMemPath.cache.clear?.()
  rmSync(root, { recursive: true, force: true })
})

test('remember writes the file, its frontmatter and its MEMORY.md line', async () => {
  const result = await rememberMemory({
    name: 'release-branch',
    description: 'Releases: cut from main, never from dev',
    type: 'project',
    body: 'Releases are cut from main.\n\n**Why:** dev holds unreviewed merges.',
  })
  expect(result.replaced).toBe(false)
  const { frontmatter, content } = parseFrontmatter(read('release-branch.md'), 'release-branch.md')
  expect(frontmatter.name).toBe('release-branch')
  expect(frontmatter.description).toBe('Releases: cut from main, never from dev')
  expect(frontmatter.metadata).toEqual({ type: 'project', updated: new Date().toISOString().slice(0, 10) })
  expect(content.trim()).toStartWith('Releases are cut from main.')
  expect(read('MEMORY.md')).toBe('- [release-branch](release-branch.md) — Releases: cut from main, never from dev\n')
  expect(trash()).toEqual([])
})

test('remember under an existing name replaces it and keeps the old version in the trash', async () => {
  await save('ci', 'CI runs on push.', 'when CI runs')
  await save('other', 'Unrelated.')
  const old = read('ci.md')
  const result = await save('ci', 'CI runs on pull requests only.', 'when CI runs now')
  expect(result.replaced).toBe(true)
  expect(read('ci.md')).toContain('pull requests only')
  expect(read('ci.md')).not.toContain('on push')
  // The line keeps its place and is not repeated.
  expect(read('MEMORY.md')).toBe('- [ci](ci.md) — when CI runs now\n- [other](other.md) — about other\n')
  expect(trash()).toHaveLength(1)
  expect(trash()[0]).toEndWith('-ci.md')
  expect(readFileSync(join(getAutoMemTrashDir(), trash()[0]!), 'utf8')).toBe(old)
})

test('the next replacement prunes trash entries past 30 days', async () => {
  await save('ci', 'CI runs on push.')
  await save('ci', 'CI runs on pull requests.')
  const [old] = trash()
  const stamp = (Date.now() - 31 * DAY_MS) / 1000
  utimesSync(join(getAutoMemTrashDir(), old!), stamp, stamp)
  await save('ci', 'CI runs on tags.')
  expect(trash()).toHaveLength(1)
  expect(trash()[0]).not.toBe(old)
})

test('forget moves the memory out, drops its index line and redirects links', async () => {
  await save('old-deploy', 'Deploy with make ship.')
  await save('new-deploy', 'Deploy with make release. Supersedes [[old-deploy]].')
  await save('oncall', 'Before paging, see [[old-deploy]].')
  const result = await forgetMemory({ name: 'old-deploy', reason: 'make ship: removed', replacedBy: 'new-deploy' })
  expect(existsSync(memoryFilePath('old-deploy'))).toBe(false)
  expect(read('MEMORY.md')).not.toContain('old-deploy')
  expect(read('oncall.md')).toContain('[[new-deploy]]')
  // The replacement is not pointed at itself.
  expect(read('new-deploy.md')).toContain('[[old-deploy]]')
  expect(result).toEqual({ relinked: ['oncall'], linking: ['new-deploy'] })
  const kept = parseFrontmatter(readFileSync(join(getAutoMemTrashDir(), trash()[0]!), 'utf8'), 'trash')
  expect(kept.frontmatter.reason).toBe('make ship: removed')
  expect(kept.frontmatter.replacedBy).toBe('new-deploy')
  expect(kept.frontmatter.name).toBe('old-deploy')
  expect(kept.content).toContain('Deploy with make ship.')
})

test('forget without a replacement reports the links it leaves', async () => {
  await save('gone', 'Wrong.')
  await save('keeper', 'See [[gone]].')
  expect(await forgetMemory({ name: 'gone', reason: 'wrong' })).toEqual({ relinked: [], linking: ['keeper'] })
  expect(read('keeper.md')).toContain('[[gone]]')
})

test('forget keeps a memory that has no frontmatter', async () => {
  writeFileSync(join(memDir, 'legacy.md'), 'The user never uses worktrees.\n')
  await forgetMemory({ name: 'legacy', reason: 'seven worktrees exist' })
  const kept = readFileSync(join(getAutoMemTrashDir(), trash()[0]!), 'utf8')
  expect(kept).toStartWith('---\nforgotten: ')
  expect(kept).toEndWith('---\n\nThe user never uses worktrees.\n')
})

test('a forgotten memory is out of reach of search', async () => {
  await save('quokka', 'The staging host is quokka-17.')
  expect(await searchMemory({ query: 'quokka-17', scopes: ['project', 'user'], limit: 5 })).toHaveLength(1)
  await forgetMemory({ name: 'quokka', reason: 'host retired' })
  expect(await searchMemory({ query: 'quokka-17', scopes: ['project', 'user'], limit: 5 })).toEqual([])
  expect(getAutoMemTrashDir().startsWith(memDir)).toBe(false)
})

test('remember lists memories that share distinctive words', async () => {
  await save('deploy-steps', 'Run make release on the bastion.', 'How to deploy a release')
  await save('editor', 'The user edits with helix.', 'Editor preference')
  const result = await save('release-howto', 'Run make release.', 'How a release is deployed from the bastion')
  expect(result.similar).toEqual(['deploy-steps'])
})

test('a memory is flagged only when neither updated nor used for long', async () => {
  const old = Date.now() - 90 * DAY_MS
  const recent = Date.now() - 5 * DAY_MS
  const memories = [
    { path: join(memDir, 'old.md'), updatedMs: old },
    { path: join(memDir, 'fresh.md'), updatedMs: recent },
  ]
  // No record yet: the update date stands in for the last use, and a background read leaves no record.
  expect([...unusedDaysOnUse(memories, false)]).toEqual([[join(memDir, 'old.md'), 90]])
  expect(memoryLastUsed(memories.map(m => m.path)).size).toBe(0)
  // This use is judged on the record before it, then recorded.
  expect(unusedDaysOnUse(memories).size).toBe(1)
  expect(unusedDaysOnUse(memories).size).toBe(0)
})

test('the usage record outlives an index rebuild and goes with a forgotten memory', async () => {
  await save('kept', 'Kept fact.')
  await save('dropped', 'Dropped fact.')
  await searchMemory({ query: 'fact', scopes: ['project'], limit: 5 })
  const paths = [memoryFilePath('kept'), memoryFilePath('dropped')]
  unusedDaysOnUse(paths.map(path => ({ path, updatedMs: Date.now() })))
  await buildMemoryIndex(['project'])
  expect(memoryLastUsed(paths).size).toBe(2)
  await forgetMemory({ name: 'dropped', reason: 'wrong' })
  await searchMemory({ query: 'fact', scopes: ['project'], limit: 5 })
  expect([...memoryLastUsed(paths).keys()]).toEqual([memoryFilePath('kept')])
})

test('store refuses MEMORY in any case so MEMORY.md is never overwritten or deleted on case-insensitive filesystems', async () => {
  await save('release-branch', 'Releases are cut from main.')
  const indexBefore = read('MEMORY.md')
  for (const bad of ['MEMORY', 'memory', 'Memory', 'mEmOrY', 'memory.md']) {
    expect(await memoryExists(bad)).toBe(false)
    await expect(save(bad, 'Should never overwrite index.')).rejects.toThrow('reserved')
    await expect(forgetMemory({ name: bad, reason: 'wrong' })).rejects.toThrow('reserved')
    await expect(forgetMemory({ name: 'release-branch', reason: 'wrong', replacedBy: bad })).rejects.toThrow('reserved')
  }
  expect(read('MEMORY.md')).toBe(indexBefore)
  expect(existsSync(memoryFilePath('release-branch'))).toBe(true)
  expect(trash()).toEqual([])
})
