import { afterAll, beforeAll, expect, test } from 'bun:test'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setOriginalCwd } from '../bootstrap/state.js'
import { RecallTool } from '../tools/RecallTool/RecallTool.js'
import { RememberTool } from '../tools/RememberTool/RememberTool.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import { loadMemoryPrompt } from './memdir.js'
import { unusedDaysOnUse } from './memoryUse.js'
import { getAutoMemPath, isSqliteMemoryEnabled } from './paths.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'memory-mode-')))
const prev = {
  config: process.env.CLAUDE_CONFIG_DIR,
  mem: process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE,
  auto: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY,
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

function useSettings(settings: Record<string, unknown>): void {
  writeFileSync(join(root, 'config', 'settings.json'), JSON.stringify(settings))
  resetSettingsCache()
  isSqliteMemoryEnabled.cache.clear?.()
  getAutoMemPath.cache.clear?.()
}

beforeAll(() => {
  process.env.CLAUDE_CONFIG_DIR = join(root, 'config')
  process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = join(root, 'memory')
  // Remote sessions turn auto memory off unless the env says otherwise.
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '0'
  mkdirSync(join(root, 'config'), { recursive: true })
  mkdirSync(join(root, 'work'), { recursive: true })
  setOriginalCwd(join(root, 'work'))
  mkdirSync(getAutoMemPath(), { recursive: true })
  writeFileSync(
    join(getAutoMemPath(), 'MEMORY.md'),
    '- [CI](ci.md) — CI runs on push\n',
  )
  writeFileSync(
    join(getAutoMemPath(), 'ci.md'),
    '---\nname: ci\ndescription: when CI runs\ntype: project\n---\nCI runs on push.\n',
  )
})

afterAll(() => {
  restore('CLAUDE_CONFIG_DIR', prev.config)
  restore('CLAUDE_COWORK_MEMORY_PATH_OVERRIDE', prev.mem)
  restore('CLAUDE_CODE_DISABLE_AUTO_MEMORY', prev.auto)
  resetSettingsCache()
  isSqliteMemoryEnabled.cache.clear?.()
  getAutoMemPath.cache.clear?.()
  rmSync(root, { recursive: true, force: true })
})

test('the default Markdown mode has no Recall and Remember tools', async () => {
  useSettings({})
  expect(isSqliteMemoryEnabled()).toBe(false)
  expect(RecallTool.isEnabled()).toBe(false)
  expect(RememberTool.isEnabled()).toBe(false)

  const prompt = await loadMemoryPrompt()
  expect(prompt).not.toBeNull()
  // The file-based instructions stay: write files and index them by hand.
  expect(prompt).toContain('write to it directly with the Write tool')
  expect(prompt).toContain('add a one-line pointer in `MEMORY.md`')
  // Nothing points at a tool that is not in the tool list.
  expect(prompt).not.toContain('Remember tool')
  expect(prompt).not.toContain('`remember`')
})

test('the unused-memory caveat is SQLite-only', () => {
  useSettings({})
  // Its wording points at the Remember tool, and the usage record it needs
  // lives in the SQLite index.
  const old = Date.now() - 90 * 86_400_000
  const memory = { path: join(getAutoMemPath(), 'ci.md'), updatedMs: old }
  expect(unusedDaysOnUse([memory]).size).toBe(0)

  useSettings({ memory: { sqlite: { enabled: true, scopes: ['project'] } } })
  expect(unusedDaysOnUse([memory], false).size).toBe(1)
})

test('SQLite memory mode exposes Recall and Remember and says so', async () => {
  useSettings({ memory: { sqlite: { enabled: true, scopes: ['project'] } } })
  expect(isSqliteMemoryEnabled()).toBe(true)
  expect(RecallTool.isEnabled()).toBe(true)
  expect(RememberTool.isEnabled()).toBe(true)

  const prompt = await loadMemoryPrompt()
  expect(prompt).not.toBeNull()
  expect(prompt).toContain('with the Remember tool')
  expect(prompt).toContain('`forget`')
  // The tool owns the file format and the index line.
  expect(prompt).not.toContain('write to it directly with the Write tool')
  expect(prompt).not.toContain('add a one-line pointer in `MEMORY.md`')
})
