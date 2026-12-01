import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { baselineFileAllowed, isPassVote, readBaseline, truncateEvidence } from './judge.js'

describe('judge', () => {
  test('a vote passes on a whole-word PASS without FAIL', () => {
    for (const reply of ['PASS', ' pass', '**PASS**', 'Verdict: PASS', 'not PASS']) expect(isPassVote(reply)).toBe(true)
    for (const reply of ['FAIL', 'PASS FAIL', 'PASSING', 'PASSED', 'xPASS', 'PASS_', '', 'maybe']) {
      expect(isPassVote(reply)).toBe(false)
    }
  })

  test('long evidence keeps 80k head and 20k tail', () => {
    expect(truncateEvidence('short')).toBe('short')
    const text = 'a'.repeat(80_000) + 'b'.repeat(5) + 'c'.repeat(100_000)
    expect(truncateEvidence(text)).toBe(`${'a'.repeat(80_000)}\n[…80005 chars elided…]\n${'c'.repeat(20_000)}`)
  })

  test('baseline files stay inside the case dir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'plugin-eval-baseline-'))
    const caseDir = join(root, 'evals', 'b1')
    await mkdir(caseDir, { recursive: true })
    await writeFile(join(caseDir, 'base.jsonl'), '{"x": 1}\n')
    await writeFile(join(caseDir, 'bad.jsonl'), 'Hello\n')
    expect(baselineFileAllowed(caseDir, 'base.jsonl', [root])).toBe(true)
    expect(baselineFileAllowed(caseDir, '/etc/passwd', [root])).toBe(false)
    expect(baselineFileAllowed(caseDir, '../../../x', [root])).toBe(false)
    expect(await readBaseline('b1', caseDir, '../b1/base.jsonl')).toBe('{"x":1}')
    await expect(readBaseline('b1', caseDir, '../other.jsonl')).rejects.toThrow(
      'case "b1": path "../other.jsonl" escapes the case directory (`..` or an absolute path) — it must name something inside it',
    )
    await expect(readBaseline('b1', caseDir, 'bad.jsonl')).rejects.toThrow(/JSON Parse error/)
  })
})
