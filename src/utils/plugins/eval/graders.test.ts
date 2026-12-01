import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Grader } from './caseSchema.js'
import { parseTrace, runGraders, scoreOf } from './graders.js'

const noJudge = {
  judge: () => Promise.reject(new Error('no judge')),
  caseName: 'c',
  caseDir: '/nonexistent',
  skipPaid: false,
}

const line = (event: unknown) => JSON.stringify(event)
const raw = [
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a' } }] } }),
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'p:hello' } }] } }),
  line({ type: 'assistant', message: { content: [{ type: 'text', text: 'draft' }] } }),
  'not json',
  line({ type: 'result', result: 'Hello world, foo', num_turns: 3, total_cost_usd: 0.25 }),
].join('\n')

describe('parseTrace', () => {
  test('collects tool calls, the result text, turns and cost', () => {
    const trace = parseTrace(raw)
    expect(trace.toolCalls.map(c => c.name)).toEqual(['Read', 'Skill'])
    expect(trace.lastMessage).toBe('Hello world, foo')
    expect(trace.turns).toBe(3)
    expect(trace.costUsd).toBe(0.25)
    expect(trace.resultError).toBeUndefined()
  })

  test('an error result becomes resultError', () => {
    expect(parseTrace(line({ type: 'result', is_error: true, result: 'Invalid API key' })).resultError).toBe(
      'Invalid API key',
    )
  })
})

describe('runGraders', () => {
  test('explains each rule grader like official', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'plugin-eval-ws-'))
    await mkdir(join(workspace, 'out'))
    await writeFile(join(workspace, 'out', 'a.txt'), 'foo foo')
    const g = (grader: Record<string, unknown>) => ({ weight: 1, ...grader }) as Grader
    const results = await runGraders(
      [
        g({ name: 'r1', type: 'regex', pattern: 'Hello' }),
        g({ name: 'r2', type: 'regex', pattern: 'nope' }),
        g({ name: 'r3', type: 'regex', pattern: 'foo', match: 'count:2', target: 'files' }),
        g({ name: 'r4', type: 'regex', pattern: 'nope', match: 'not_contains' }),
        g({ name: 'r5', type: 'regex', pattern: '(' }),
        g({ name: 'u1', type: 'tool_used', tool: 'Skill' }),
        g({ name: 'u2', type: 'tool_used', tool: 'Read', min: 2 }),
        g({ name: 'o1', type: 'tool_order', before: 'Read', after: { tool: 'Skill', input_match: 'hello' } }),
        g({ name: 'o2', type: 'tool_order', before: 'Skill', after: 'Read' }),
        g({ name: 'o3', type: 'tool_order', before: 'Bash', after: 'Read' }),
        g({ name: 'f1', type: 'file_exists', path: 'out/a.txt' }),
        g({ name: 'f2', type: 'file_exists', path: 'b.txt' }),
        g({ name: 'f3', type: 'file_exists', path: '../escape', exists: false }),
      ],
      parseTrace(raw),
      workspace,
      true,
      noJudge,
    )
    expect(results.map(r => [r.name, r.passed, r.explanation])).toEqual([
      ['r1', true, 'matched Hello'],
      ['r2', false, 'pattern not found in last_message'],
      ['r3', true, 'found 2 matches (expected 2)'],
      ['r4', true, 'pattern absent as expected'],
      ['r5', false, expect.stringMatching(/^grader threw: /)],
      ['u1', true, 'Skill called 1x (expected 1..∞)'],
      ['u2', false, 'Read called 1x (expected 2..∞)'],
      ['o1', true, 'Read@0 precedes Skill@1'],
      ['o2', false, 'Skill@1 does NOT precede Read@0'],
      ['o3', false, '"before" tool Bash never called'],
      ['f1', true, 'out/a.txt present as expected'],
      ['f2', false, 'b.txt missing (expected present)'],
      ['f3', true, '../escape absent as expected'],
    ])
    // Under ablation `tool_used: Skill` is a with-only indicator, not part of the score.
    expect(results.find(r => r.name === 'u1')).toMatchObject({ withOnly: true, scored: false })
    expect(results.filter(r => r.withOnly).length).toBe(1)
  })

  test('llm and baseline graders take a majority of three judge votes', async () => {
    const caseDir = await mkdtemp(join(tmpdir(), 'plugin-eval-case-'))
    await writeFile(join(caseDir, 'base.jsonl'), '{ "a": 1 }\n\n{"b":2}\n')
    const prompts: string[] = []
    const replies = [[true, false, true], [false, false, true]]
    const context = {
      ...noJudge,
      caseDir,
      judge: async (prompt: string) => (prompts.push(prompt), replies.shift()!),
    }
    const g = (grader: Record<string, unknown>) => ({ weight: 1, ...grader }) as Grader
    const results = await runGraders(
      [
        g({ name: 'j', type: 'llm', criteria: 'greets' }),
        g({ name: 'b', type: 'baseline', baseline_file: 'base.jsonl', criteria: 'as good' }),
        g({ name: 'm', type: 'baseline', baseline_file: 'gone.jsonl', criteria: 'as good' }),
      ],
      parseTrace(raw),
      caseDir,
      false,
      context,
    )
    expect(results.map(r => [r.name, r.passed, r.explanation])).toEqual([
      ['j', true, 'judge votes: PASS FAIL PASS'],
      ['b', false, 'judge votes: FAIL FAIL PASS'],
      ['m', false, 'failed to read baseline: case "c": path "gone.jsonl" does not exist'],
    ])
    expect(results[0]).toMatchObject({ judgeVotes: [true, false, true], evidence: 'Hello world, foo' })
    expect('evidence' in results[1]!).toBe(false)
    expect(prompts[0]).toContain('Criterion:\ngreets\n\n\nAgent output (last_message):\nHello world, foo\n')
    expect(prompts[1]).toContain('BASELINE trajectory:\n{"a":1}\n{"b":2}\n')

    const skipped = await runGraders([g({ name: 'j', type: 'llm', criteria: 'x' })], parseTrace(raw), caseDir, false, {
      ...context,
      skipPaid: true,
    })
    expect(skipped[0]).toMatchObject({ passed: false, explanation: 'skipped: cost ceiling', scored: true })
  })

  test('scoreOf weighs scored graders only', () => {
    const r = (passed: boolean, weight: number, scored = true) =>
      ({ name: 'x', passed, weight, explanation: '', withOnly: !scored, scored })
    expect(scoreOf([r(true, 3), r(false, 1), r(false, 5, false)])).toBe(0.75)
    expect(scoreOf([r(true, 1, false)])).toBe(0)
  })
})
