import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getAutoMemPath } from '../../memdir/paths.js'
import { RememberTool } from './RememberTool.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'remember-tool-')))
const prevMemOverride = process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE

beforeAll(() => {
  process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = join(root, 'memory')
  getAutoMemPath.cache.clear?.()
  mkdirSync(getAutoMemPath(), { recursive: true })
  writeFileSync(join(getAutoMemPath(), 'ci.md'), 'CI runs on push.')
})

afterAll(() => {
  if (prevMemOverride === undefined) delete process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
  else process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = prevMemOverride
  getAutoMemPath.cache.clear?.()
  rmSync(root, { recursive: true, force: true })
})

const validate = (input: Record<string, unknown>) => RememberTool.validateInput!(input as never)
const fact = { description: 'when CI runs', type: 'project', body: 'CI runs on push.' }
const text = (output: Parameters<typeof RememberTool.mapToolResultToToolResultBlockParam>[0]) =>
  String(RememberTool.mapToolResultToToolResultBlockParam(output, 'toolu_1').content)

test('each action needs its own fields and rejects the other action\'s', async () => {
  expect(await validate({ action: 'remember', name: 'ci', ...fact })).toEqual({ result: true })
  expect(await validate({ action: 'remember', name: 'ci', description: 'when CI runs' })).toMatchObject({
    result: false,
    message: expect.stringContaining('description, type and body'),
  })
  expect(await validate({ action: 'remember', name: 'ci', ...fact, reason: 'x' })).toMatchObject({ result: false })
  expect(await validate({ action: 'forget', name: 'ci', reason: 'wrong' })).toEqual({ result: true })
  expect(await validate({ action: 'forget', name: 'ci' })).toMatchObject({ result: false })
  expect(await validate({ action: 'forget', name: 'ci', reason: 'wrong', body: 'x' })).toMatchObject({ result: false })
  expect(await validate({ action: 'forget', name: 'ci', reason: 'wrong', replacedBy: 'ci' })).toMatchObject({ result: false })
})

test('a name is one file in the memory directory', async () => {
  // The file name is accepted for the name.
  expect(await validate({ action: 'forget', name: 'ci.md', reason: 'wrong' })).toEqual({ result: true })
  for (const name of ['../ci', 'team/ci', 'MEMORY', 'memory', 'Memory', 'mEmOrY', 'memory.md', 'Memory.MD', '', '.hidden']) {
    expect(await validate({ action: 'remember', name, ...fact })).toMatchObject({ result: false })
    expect(await validate({ action: 'forget', name, reason: 'wrong' })).toMatchObject({ result: false })
  }
  expect(await validate({ action: 'forget', name: 'ci', reason: 'wrong', replacedBy: 'memory' })).toMatchObject({ result: false })
  expect(await validate({ action: 'forget', name: 'ci', reason: 'wrong', replacedBy: 'CI' })).toMatchObject({ result: false })
})

test('forgetting a memory this project does not have says where names come from', async () => {
  expect(await validate({ action: 'forget', name: 'nope', reason: 'wrong' })).toMatchObject({
    result: false,
    message: expect.stringContaining('no memory named "nope"'),
  })
})

test('the result tells the model what else to do, without the trash path', () => {
  expect(text({ action: 'remember', name: 'ci', replaced: false, bytes: 200, similar: [] })).toBe('Saved memory `ci`.')
  const replaced = text({ action: 'remember', name: 'ci', replaced: true, bytes: 5000, similar: ['ci-policy'] })
  expect(replaced).toContain('Replaced memory `ci`')
  expect(replaced).toContain('shorten it')
  expect(replaced).toContain('`ci-policy`')
  const forgot = text({ action: 'forget', name: 'ci', replacedBy: 'ci-policy', relinked: ['oncall'], linking: ['deploy'] })
  expect(forgot).toContain('Forgot memory `ci`')
  expect(forgot).toContain('no longer applies')
  expect(forgot).toContain('point to `ci-policy` in: `oncall`')
  expect(forgot).toContain('Still linking to it: `deploy`')
  expect(replaced + forgot).not.toContain('memory-trash')
})

test('only a write: not read-only, so plan mode and read-only agents leave it out', () => {
  expect(RememberTool.isReadOnly({} as never)).toBe(false)
  expect(RememberTool.isConcurrencySafe({} as never)).toBe(false)
})
