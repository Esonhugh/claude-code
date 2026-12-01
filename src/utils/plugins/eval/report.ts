import type { EvalCase } from './caseSchema.js'
import { graderConfig } from './caseSchema.js'
import { DEFAULT_RUNS } from './config.js'
import type { CaseLoadError } from './discovery.js'
import type { Arm, RunRecord } from './runner.js'

export type SuitePlugin = { name: string; version?: string; path: string }

export type CaseResult = {
  evalCase: EvalCase
  /** Runs per arm actually launched (--runs, else case.runs, else 3). */
  runsPerCase: number
  arms: { with: RunRecord[]; without: RunRecord[] }
  /** Why a grader cannot pass with the granted tools; shown as the case's note. */
  warnings?: string[]
}

export type SuiteOptions = {
  root: string
  ablation: boolean
  threshold: number
  concurrency: number
  plugin?: SuitePlugin
  caseFilter?: string
  tagFilters?: string[]
}

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0)
const passRate = (runs: RunRecord[]) => mean(runs.map(r => (r.passed ? 1 : 0)))
export const money = (usd: number) => `$${usd.toFixed(2)}`
const fixed = (n: number) => n.toFixed(2)

export function caseAggregates(
  result: CaseResult,
  ablation: boolean,
): { score: number; passRate: number; scoreWithout?: number; passRateWithout?: number; delta?: number } {
  const score = mean(result.arms.with.map(r => r.score))
  if (!ablation) return { score, passRate: passRate(result.arms.with) }
  const scoreWithout = mean(result.arms.without.map(r => r.score))
  return {
    score,
    passRate: passRate(result.arms.with),
    scoreWithout,
    passRateWithout: passRate(result.arms.without),
    delta: score - scoreWithout,
  }
}

export function allRuns(result: CaseResult): RunRecord[] {
  return [...result.arms.with, ...result.arms.without]
}

/** A run's costUsd already includes its judge calls. */
export const caseCost = (result: CaseResult) => allRuns(result).reduce((sum, r) => sum + r.costUsd, 0)

/** `  c1 run 1/3 [with]: score 1.00  $0.00` plus one line per grader. */
export function formatRun(name: string, index: number, total: number, arm: Arm | null, run: RunRecord): string[] {
  const label = arm ? ` [${arm}]` : ''
  const head = `  ${name} run ${index}/${total}${label}: score ${fixed(run.score)}  ${money(run.costUsd)}`
  return [
    run.aborted
      ? `${head}  aborted by mock ${run.aborted.server}/${run.aborted.tool}: ${run.aborted.reason}`
      : run.error
        ? `${head}  error: ${run.error}`
        : head,
    ...run.graders.map(
      g =>
        `    ${g.passed ? '✓' : '✗'} ${g.name} ${g.withOnly ? '[with-only, not scored]' : `(weight ${g.weight})`}: ${g.explanation}`,
    ),
  ]
}

export function casePassed(result: CaseResult, threshold: number, ablation: boolean): boolean {
  return result.arms.with.length > 0 && caseAggregates(result, ablation).score >= threshold
}

/** `✓ c1  score 1.00  (1 run)  $0.00`, or the with/without/Δ form under ablation. */
export function formatCaseLine(result: CaseResult, threshold: number, suiteAblation: boolean): string {
  // A suite stopped before a case's baseline arm reports that case single-arm.
  const ablation = suiteAblation && result.arms.without.length > 0
  const agg = caseAggregates(result, ablation)
  const runs = allRuns(result).length
  const mark = casePassed(result, threshold, ablation) ? '✓' : '✗'
  const scores = ablation
    ? `with ${fixed(agg.score)}  without ${fixed(agg.scoreWithout ?? 0)}  Δ ${fixed(agg.delta ?? 0)}`
    : `score ${fixed(agg.score)}`
  return `${mark} ${result.evalCase.name}  ${scores}  (${runs} run${runs === 1 ? '' : 's'})  ${money(caseCost(result))}`
}

/** NOTES column: the run error, else the heaviest failing scored grader. */
function caseNote(result: CaseResult): string {
  const runs = result.arms.with
  const errored = runs.find(r => r.error)
  if (errored) return errored.error!
  if (result.warnings?.length) return result.warnings[0]!
  const failing = runs
    .flatMap(r => r.graders)
    .filter(g => g.scored && !g.passed)
    .sort((a, b) => b.weight - a.weight)[0]
  return failing ? `${failing.name}: ${failing.explanation}` : ''
}

export function formatTable(results: CaseResult[], ablation: boolean): string[] {
  const width = Math.max(4, ...results.map(r => r.evalCase.name.length)) + 2
  const header = ablation
    ? ['CASE'.padEnd(width), 'WITH'.padEnd(6), 'W/OUT'.padEnd(6), 'Δ'.padEnd(7), 'RUNS'.padEnd(5), 'COST'.padEnd(8), 'NOTES']
    : ['CASE'.padEnd(width), 'SCORE'.padEnd(6), 'PASS%'.padEnd(6), 'RUNS'.padEnd(5), 'COST'.padEnd(8), 'NOTES']
  const rows = results.map(result => {
    const agg = caseAggregates(result, ablation)
    const runs = String(allRuns(result).length).padEnd(5)
    const cost = money(caseCost(result)).padEnd(8)
    const cells = ablation
      ? [fixed(agg.score).padEnd(6), fixed(agg.scoreWithout ?? 0).padEnd(6), fixed(agg.delta ?? 0).padEnd(7)]
      : [fixed(agg.score).padEnd(6), `${Math.round(agg.passRate * 100)}%`.padEnd(6)]
    return [result.evalCase.name.padEnd(width), ...cells, runs, cost, caseNote(result)].join('')
  })
  return [header.join(''), ...rows]
}

export function suiteAggregates(results: CaseResult[], options: SuiteOptions) {
  const scores = results.map(r => caseAggregates(r, options.ablation))
  const deltas = scores.map(s => s.delta).filter((d): d is number => d !== undefined)
  return {
    casesTotal: results.length,
    casesPassed: results.filter(r => casePassed(r, options.threshold, options.ablation)).length,
    overallScore: mean(scores.map(s => s.score)),
    overallPassRate: mean(scores.map(s => s.passRate)),
    ...(options.ablation ? { meanDelta: mean(deltas) } : {}),
  }
}

export function formatFooter(
  results: CaseResult[],
  options: SuiteOptions,
  durationSeconds: number,
  partial: string | null,
): string {
  const cost = results.reduce((sum, r) => sum + caseCost(r), 0)
  const parts = [`${results.length} case(s)`]
  if (options.ablation) parts.push(`mean Δ ${fixed(suiteAggregates(results, options).meanDelta ?? 0)}`)
  parts.push(`${Math.round(durationSeconds)}s`, money(cost))
  if (partial) parts.push(`⚠ partial (${partial})`)
  return parts.join(' · ')
}

const serialiseRun = ({ authFailed: _authFailed, mockCalls: _mockCalls, ...run }: RunRecord) => run

export function buildAggregateResult(
  results: CaseResult[],
  options: SuiteOptions & { claudeVersion: string; startedAt: string; durationSeconds: number; partial: boolean },
) {
  return {
    schemaVersion: 1,
    claudeVersion: options.claudeVersion,
    startedAt: options.startedAt,
    durationSeconds: options.durationSeconds,
    costUsd: results.reduce((sum, r) => sum + caseCost(r), 0),
    partial: options.partial,
    suite: {
      root: options.root,
      ablation: options.ablation ? 'with-without' : 'none',
      ...(options.caseFilter ? { caseFilter: options.caseFilter } : {}),
      ...(options.tagFilters?.length ? { tagFilters: options.tagFilters } : {}),
      threshold: options.threshold,
      concurrency: options.concurrency,
      plugins: options.plugin
        ? [{ name: options.plugin.name, version: options.plugin.version ?? null, path: options.plugin.path }]
        : [],
    },
    cases: results.map(result => ({
      name: result.evalCase.name,
      dir: result.evalCase.dir,
      source: result.evalCase.source,
      promptMarkdown: result.evalCase.prompt,
      // The case's own setting, not a --runs override, like official.
      runsPerCase: result.evalCase.runs ?? DEFAULT_RUNS,
      timeoutSeconds: result.evalCase.timeoutSeconds,
      maxTurns: result.evalCase.maxTurns,
      graders: result.evalCase.graders.map(
        (g): Record<string, unknown> => ({
          name: g.name,
          type: g.type,
          weight: g.weight,
          ...((g.type === 'llm' || g.type === 'baseline') && { graderMarkdown: g.criteria }),
          config: graderConfig(g),
        }),
      ),
      arms: {
        with: result.arms.with.map(serialiseRun),
        ...(options.ablation ? { without: result.arms.without.map(serialiseRun) } : {}),
      },
      aggregates: caseAggregates(result, options.ablation),
    })),
    aggregates: suiteAggregates(results, options),
  }
}

export function formatLoadErrors(errors: CaseLoadError[]): string[] {
  return errors.map(e => `✗ ${e.file}: ${e.message}`)
}
