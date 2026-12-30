import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setOriginalCwd } from '../bootstrap/state.js'
import { resetMemoryIndexForTesting } from '../memdir/memoryIndex.js'
import { getAutoMemPath, isSqliteMemoryEnabled } from '../memdir/paths.js'
import type { ToolUseContext } from '../Tool.js'
import type { Message } from '../types/message.js'
import { startRelevantMemoryPrefetch } from './attachments.js'
import { createUserMessage } from './messages.js'
import { resetSettingsCache } from './settings/settingsCache.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'memory-recall-')))
const prev = {
  config: process.env.CLAUDE_CONFIG_DIR,
  mem: process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE,
  auto: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY,
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

beforeAll(() => {
  process.env.CLAUDE_CONFIG_DIR = join(root, 'config')
  // Never let fixtures land in a real memory directory set by the environment.
  process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = join(root, 'memory')
  // Remote sessions turn auto memory off unless the env says otherwise.
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '0'
  mkdirSync(join(root, 'config'), { recursive: true })
  writeFileSync(join(root, 'config', 'settings.json'), JSON.stringify({ memory: { sqlite: { enabled: true, scopes: ['project'] } } }))
  mkdirSync(join(root, 'work'), { recursive: true })
  setOriginalCwd(join(root, 'work'))
  resetSettingsCache()
  isSqliteMemoryEnabled.cache.clear?.()
  getAutoMemPath.cache.clear?.()
  mkdirSync(getAutoMemPath(), { recursive: true })
  writeFileSync(join(getAutoMemPath(), 'build.md'), '---\nname: build\n---\nAlways build the binary with bun package:binary.')
  resetMemoryIndexForTesting(':memory:')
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

const ctx = {
  abortController: new AbortController(),
  options: { agentDefinitions: { activeAgents: [] } },
  readFileState: new Map(),
} as unknown as ToolUseContext

async function recalled(messages: Message[]): Promise<number> {
  using prefetch = startRelevantMemoryPrefetch(messages, ctx)
  const attachments = (await prefetch?.promise) ?? []
  return attachments.flatMap(a => (a.type === 'relevant_memories' ? a.memories : [])).length
}

test('sqlite memory recalls on the first prompt of a session only', async () => {
  expect(isSqliteMemoryEnabled()).toBe(true)
  const first = createUserMessage({ content: 'how do I build the binary' })
  expect(await recalled([first])).toBe(1)
  const later = createUserMessage({ content: 'how do I build the binary again' })
  expect(await recalled([first, later])).toBe(0)
  // A compact summary is not a prompt: the next prompt after /compact recalls again.
  const summary = createUserMessage({ content: 'Summary of the conversation', isCompactSummary: true })
  expect(await recalled([summary, later])).toBe(1)
})

test('a local /compact echo does not count as a prompt', async () => {
  // The real sequence after /compact: the command echo and its stdout are
  // user messages but not prompts; only the summary and the new prompt are.
  const command = createUserMessage({
    content: '<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>',
  })
  const stdout = createUserMessage({
    content: '<local-command-stdout>Compacted </local-command-stdout>',
  })
  const summary = createUserMessage({ content: 'Summary of the conversation', isCompactSummary: true })
  const later = createUserMessage({ content: 'how do I build the binary after compact' })
  const fresh = Object.assign({}, ctx, { readFileState: new Map() })
  using prefetch = startRelevantMemoryPrefetch([command, stdout, summary, later], fresh)
  const attachments = (await prefetch?.promise) ?? []
  expect(attachments.flatMap(a => (a.type === 'relevant_memories' ? a.memories : [])).length).toBe(1)
})

test('a channel message turn after the first prompt does not recall again', async () => {
  const first = createUserMessage({ content: 'how do I build the binary', origin: { kind: 'human' } })
  const channel = createUserMessage({
    content: '<channel source="fakechat">\nanother build question here\n</channel>',
    isMeta: true,
    origin: { kind: 'channel', server: 'fakechat' },
  })
  expect(await recalled([first, channel])).toBe(0)
  // A channel message before the first typed prompt does not use up the recall.
  expect(await recalled([channel, first])).toBe(1)
})

test('recalls on the first human prompt after /compact even when kept tail messages follow the boundary', async () => {
  const { createCompactBoundaryMessage, getMessagesAfterCompactBoundary } = await import('./messages.js')
  const { createAssistantMessage } = await import('./messages.js')
  const turn1 = createUserMessage({ content: 'unrelated earlier question about css' })
  const keptUser = createUserMessage({ content: 'earlier turn kept verbatim across compact' })
  const keptAssistant = createAssistantMessage({ content: 'sure, noted.' })
  const boundary = createCompactBoundaryMessage('manual', 1000)
  ;(boundary as any).compactMetadata = {
    trigger: 'manual',
    preTokens: 1000,
    preservedSegment: {
      headUuid: keptUser.uuid,
      anchorUuid: boundary.uuid,
      tailUuid: keptAssistant.uuid,
    },
    preservedMessages: {
      anchorUuid: boundary.uuid,
      uuids: [keptUser.uuid, keptAssistant.uuid],
    },
  }
  const summary = createUserMessage({ content: 'Summary of the conversation', isCompactSummary: true })
  const afterCompactFirst = createUserMessage({ content: 'how do I build the binary after compact' })
  const afterCompactSecond = createUserMessage({ content: 'how do I build the binary second turn' })
  const channelBeforeNext = createUserMessage({
    content: '<channel source="fakechat">\nbackground ping\n</channel>',
    isMeta: true,
    origin: { kind: 'channel', server: 'fakechat' },
  })

  // Un-sliced full state (what query.ts previously passed) must still be handled when sliced via getMessagesAfterCompactBoundary:
  const postBoundary = getMessagesAfterCompactBoundary([
    turn1,
    boundary,
    summary,
    keptUser,
    keptAssistant,
    afterCompactFirst,
  ])
  expect(await recalled(postBoundary)).toBe(1)

  // Second human prompt after /compact must NOT auto-recall again.
  expect(
    await recalled(getMessagesAfterCompactBoundary([turn1, boundary, summary, keptUser, keptAssistant, afterCompactFirst, afterCompactSecond])),
  ).toBe(0)

  // Meta channel message immediately after /compact before any new human prompt must NOT recall against keptUser.
  expect(
    await recalled(getMessagesAfterCompactBoundary([turn1, boundary, summary, keptUser, keptAssistant, channelBeforeNext])),
  ).toBe(0)
})
