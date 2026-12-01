import { describe, expect, test } from 'bun:test'
import type { EvalCase } from './caseSchema.js'
import {
  buildAggregateResult,
  type CaseResult,
  formatCaseLine,
  formatFooter,
  formatRun,
  formatTable,
} from './report.js'
import type { RunRecord } from './runner.js'

const evalCase = (name: string): EvalCase => ({
  name,
  dir: `evals/${name}`,
  path: `/p/evals/${name}`,
  source: 'case_yaml',
  tags: [],
  prompt: 'hi',
  maxTurns: 10,
  timeoutSeconds: 300,
  allowedTools: ['Read'],
  disallowedTools: [],
  env: {},
  plugins: [],
  graders: [{ name: 'x', type: 'regex', pattern: 'Hello', weight: 2 }],
})

const run = (score: number, extra: Partial<RunRecord> = {}): RunRecord => ({
  score,
  passed: score === 1,
  turns: 1,
  costUsd: 0.5,
  judgeCostUsd: 0,
  durationSeconds: 1,
  startedAt: 'T',
  error: null,
  tracePath: null,
  skippedPaidGraders: false,
  mocks: null,
  graders: [
    { name: 'x', passed: score === 1, weight: 2, explanation: score === 1 ? 'matched Hello' : 'pattern not found in last_message', withOnly: false, scored: true },
  ],
  authFailed: false,
  ...extra,
})

const result = (name: string, withRuns: RunRecord[], without: RunRecord[] = []): CaseResult => ({
  evalCase: evalCase(name),
  runsPerCase: withRuns.length,
  arms: { with: withRuns, without },
})

const suite = { root: '/p', ablation: false, threshold: 1, concurrency: 1 }

describe('formatting', () => {
  test('run, case line, table and footer without ablation', () => {
    const r = result('c1', [run(1)])
    expect(formatRun('c1', 1, 1, null, r.arms.with[0]!)).toEqual([
      '  c1 run 1/1: score 1.00  $0.50',
      '    ✓ x (weight 2): matched Hello',
    ])
    expect(formatCaseLine(r, 1, false)).toBe('✓ c1  score 1.00  (1 run)  $0.50')
    const failing = result('long-name', [run(0), run(0, { error: 'exit 1: boom' })])
    expect(formatTable([r, failing], false)).toEqual([
      'CASE       SCORE PASS% RUNS COST    NOTES',
      'c1         1.00  100%  1    $0.50   ',
      'long-name  0.00  0%    2    $1.00   exit 1: boom',
    ])
    expect(formatFooter([r, failing], suite, 3.4, null)).toBe('2 case(s) · 3s · $1.50')
    expect(formatFooter([r], suite, 0, 'cost ceiling hit')).toBe('1 case(s) · 0s · $0.50 · ⚠ partial (cost ceiling hit)')
  })

  test('ablation shows with / without / Δ', () => {
    const r = result('c1', [run(1)], [run(0)])
    expect(formatRun('c1', 1, 1, 'without', r.arms.without[0]!)[0]).toBe('  c1 run 1/1 [without]: score 0.00  $0.50')
    expect(formatCaseLine(r, 1, true)).toBe('✓ c1  with 1.00  without 0.00  Δ 1.00  (2 runs)  $1.00')
    expect(formatTable([r], true)[1]).toBe('c1    1.00  0.00  1.00   2    $1.00   ')
    expect(formatFooter([r], { ...suite, ablation: true }, 1, null)).toBe('1 case(s) · mean Δ 1.00 · 1s · $1.00')
  })
})

describe('buildAggregateResult', () => {
  const meta = { claudeVersion: '9.9.9', startedAt: 'T', durationSeconds: 1, partial: false }

  test('single-arm results carry no ablation fields', () => {
    const json = buildAggregateResult([result('c1', [run(1)])], { ...suite, ...meta, caseFilter: 'c*' })
    expect(json.suite).toMatchObject({ ablation: 'none', caseFilter: 'c*', plugins: [] })
    expect(json.aggregates).toEqual({ casesTotal: 1, casesPassed: 1, overallScore: 1, overallPassRate: 1 })
    const c = json.cases[0]!
    expect(Object.keys(c.arms)).toEqual(['with'])
    expect(c.aggregates).toEqual({ score: 1, passRate: 1 })
    expect(c.runsPerCase).toBe(3)
    expect(c.graders).toEqual([
      { name: 'x', type: 'regex', weight: 2, config: { target: 'last_message', pattern: 'Hello', flags: '', match: 'contains' } },
    ])
    expect('authFailed' in c.arms.with[0]!).toBe(false)
  })

  test('ablation adds the baseline arm and Δ', () => {
    const json = buildAggregateResult([result('c1', [run(1)], [run(0)])], {
      ...suite,
      ...meta,
      ablation: true,
      plugin: { name: 'p', path: '/p' },
    })
    expect(json.suite.plugins).toEqual([{ name: 'p', version: null, path: '/p' }])
    expect(json.cases[0]!.aggregates).toEqual({ score: 1, passRate: 1, scoreWithout: 0, passRateWithout: 0, delta: 1 })
    expect(json.aggregates.meanDelta).toBe(1)
  })
})
