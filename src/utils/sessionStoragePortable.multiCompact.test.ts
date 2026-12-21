import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'bun:test'
import { readTranscriptForLoad } from './sessionStoragePortable.js'
import { loadTranscriptFile } from './sessionStorage.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

test('readTranscriptForLoad truncates earlier compaction segments even when every boundary has preservedSegment (#1762)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cc-multi-compact-'))
  tempDirs.push(dir)
  const filePath = join(dir, 'multi-compact.jsonl')

  const bigPayload = 'x'.repeat(300_000)
  const lines = [
    JSON.stringify({ type: 'custom-title', sessionId: '00000000-0000-4000-8000-000000000001', customTitle: 'Long Session' }),
    JSON.stringify({ type: 'user', uuid: '00000000-0000-4000-8000-000000000101', parentUuid: null, sessionId: '00000000-0000-4000-8000-000000000001', message: { role: 'user', content: bigPayload } }),
    JSON.stringify({ type: 'assistant', uuid: '00000000-0000-4000-8000-000000000102', parentUuid: '00000000-0000-4000-8000-000000000101', sessionId: '00000000-0000-4000-8000-000000000001', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'round 1' }] } }),
    JSON.stringify({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: '00000000-0000-4000-8000-000000000103',
      parentUuid: null,
      sessionId: '00000000-0000-4000-8000-000000000001',
      compactMetadata: {
        trigger: 'auto',
        preTokens: 150000,
        preservedSegment: {
          headUuid: '00000000-0000-4000-8000-000000000102',
          anchorUuid: '00000000-0000-4000-8000-000000000104',
          tailUuid: '00000000-0000-4000-8000-000000000102',
        },
      },
    }),
    JSON.stringify({ type: 'user', isCompactSummary: true, uuid: '00000000-0000-4000-8000-000000000104', parentUuid: '00000000-0000-4000-8000-000000000103', sessionId: '00000000-0000-4000-8000-000000000001', message: { role: 'user', content: 'summary 1' } }),
    JSON.stringify({ type: 'user', uuid: '00000000-0000-4000-8000-000000000201', parentUuid: '00000000-0000-4000-8000-000000000102', sessionId: '00000000-0000-4000-8000-000000000001', message: { role: 'user', content: bigPayload } }),
    // Real headUuid of boundary 2:
    JSON.stringify({ type: 'user', uuid: '00000000-0000-4000-8000-000000000301', parentUuid: '00000000-0000-4000-8000-000000000201', sessionId: '00000000-0000-4000-8000-000000000001', message: { role: 'user', content: 'kept user prompt' } }),
    // Quote headUuid inside a later message string to make sure backwards scan checks top-level parsed.uuid:
    JSON.stringify({ type: 'assistant', uuid: '00000000-0000-4000-8000-000000000302', parentUuid: '00000000-0000-4000-8000-000000000301', sessionId: '00000000-0000-4000-8000-000000000001', message: { id: 'm3', role: 'assistant', content: [{ type: 'text', text: 'quoted {"uuid":"00000000-0000-4000-8000-000000000301"}' }] } }),
    JSON.stringify({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: '00000000-0000-4000-8000-000000000303',
      parentUuid: null,
      sessionId: '00000000-0000-4000-8000-000000000001',
      compactMetadata: {
        trigger: 'auto',
        preTokens: 160000,
        preservedSegment: {
          headUuid: '00000000-0000-4000-8000-000000000301',
          anchorUuid: '00000000-0000-4000-8000-000000000304',
          tailUuid: '00000000-0000-4000-8000-000000000302',
        },
      },
    }),
    JSON.stringify({ type: 'user', isCompactSummary: true, uuid: '00000000-0000-4000-8000-000000000304', parentUuid: '00000000-0000-4000-8000-000000000303', sessionId: '00000000-0000-4000-8000-000000000001', message: { role: 'user', content: 'summary 2' } }),
    JSON.stringify({ type: 'user', uuid: '00000000-0000-4000-8000-000000000305', parentUuid: '00000000-0000-4000-8000-000000000302', sessionId: '00000000-0000-4000-8000-000000000001', message: { role: 'user', content: 'latest prompt' } }),
  ]

  await writeFile(filePath, `${lines.join('\n')}\n`)
  const { size } = await stat(filePath)
  const scan = await readTranscriptForLoad(filePath, size)

  expect(scan.hasPreservedSegment).toBe(true)
  expect(scan.boundaryStartOffset).toBeGreaterThan(0)
  // Both 300KB pre-boundary payloads must have been truncated out of postBoundaryBuf:
  expect(scan.postBoundaryBuf.length).toBeLessThan(10_000)

  const parsedUuids = scan.postBoundaryBuf
    .toString('utf-8')
    .trim()
    .split('\n')
    .map(line => (JSON.parse(line) as { uuid?: string }).uuid)
  expect(parsedUuids).toEqual([
    '00000000-0000-4000-8000-000000000301',
    '00000000-0000-4000-8000-000000000302',
    '00000000-0000-4000-8000-000000000303',
    '00000000-0000-4000-8000-000000000304',
    '00000000-0000-4000-8000-000000000305',
  ])
})

test('loadTranscriptFile >5MB multi-compaction recovers metadata and drops pre-headUuid tool bloat (#1762)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cc-multi-compact-5mb-'))
  tempDirs.push(dir)
  const filePath = join(dir, 'large-multi-compact.jsonl')
  const sessionId = '00000000-0000-4000-8000-000000000099'
  const hugeToolResult = 'T'.repeat(2_800_000)

  const lines = [
    JSON.stringify({ type: 'custom-title', sessionId, customTitle: 'Recovered Title' }),
    JSON.stringify({ type: 'user', uuid: '00000000-0000-4000-8000-000000001001', parentUuid: null, sessionId, message: { role: 'user', content: hugeToolResult } }),
    JSON.stringify({ type: 'user', uuid: '00000000-0000-4000-8000-000000001002', parentUuid: '00000000-0000-4000-8000-000000001001', sessionId, message: { role: 'user', content: hugeToolResult } }),
    JSON.stringify({ type: 'user', uuid: '00000000-0000-4000-8000-000000001003', parentUuid: '00000000-0000-4000-8000-000000001002', sessionId, message: { role: 'user', content: 'preserved head' } }),
    JSON.stringify({ type: 'assistant', uuid: '00000000-0000-4000-8000-000000001004', parentUuid: '00000000-0000-4000-8000-000000001003', sessionId, message: { id: 'm_last', role: 'assistant', content: [{ type: 'text', text: 'preserved tail' }] } }),
    JSON.stringify({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: '00000000-0000-4000-8000-000000001005',
      parentUuid: null,
      sessionId,
      compactMetadata: {
        trigger: 'auto',
        preTokens: 180000,
        preservedSegment: {
          headUuid: '00000000-0000-4000-8000-000000001003',
          anchorUuid: '00000000-0000-4000-8000-000000001006',
          tailUuid: '00000000-0000-4000-8000-000000001004',
        },
      },
    }),
    JSON.stringify({ type: 'user', isCompactSummary: true, uuid: '00000000-0000-4000-8000-000000001006', parentUuid: '00000000-0000-4000-8000-000000001005', sessionId, message: { role: 'user', content: 'compact summary' } }),
    JSON.stringify({ type: 'user', uuid: '00000000-0000-4000-8000-000000001007', parentUuid: '00000000-0000-4000-8000-000000001004', sessionId, message: { role: 'user', content: 'after compact' } }),
  ]

  await writeFile(filePath, `${lines.join('\n')}\n`)
  const loaded = await loadTranscriptFile(filePath)

  expect(loaded.customTitles.get(sessionId as never)).toBe('Recovered Title')
  expect(loaded.messages.has('00000000-0000-4000-8000-000000001001' as never)).toBe(false)
  expect(loaded.messages.has('00000000-0000-4000-8000-000000001002' as never)).toBe(false)
  expect(loaded.messages.has('00000000-0000-4000-8000-000000001003' as never)).toBe(true)
  expect(loaded.messages.has('00000000-0000-4000-8000-000000001007' as never)).toBe(true)
  // applyPreservedSegmentRelinks relinked preserved head onto compact summary anchor:
  expect(loaded.messages.get('00000000-0000-4000-8000-000000001003' as never)?.parentUuid).toBe(
    '00000000-0000-4000-8000-000000001006' as never,
  )
})
