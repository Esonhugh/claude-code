import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'path'
import type { Grader, ToolRef } from './caseSchema.js'
import { baselinePrompt, type Judge, llmPrompt, readBaseline, truncateEvidence } from './judge.js'

export type ToolCall = { name: string; input: unknown }

/** What a finished run left behind, as the rule graders see it. */
export type RunTrace = {
  /** Raw stream-json lines (trace.jsonl). */
  raw: string
  toolCalls: ToolCall[]
  lastMessage: string
  turns: number
  costUsd: number
  /** Set when the child reported an error result. */
  resultError?: string
}

export type GraderResult = {
  name: string
  passed: boolean
  weight: number
  explanation: string
  withOnly: boolean
  scored: boolean
  /** llm/baseline: each judge vote. */
  judgeVotes?: boolean[]
  /** llm: the text the judge saw. */
  evidence?: string
}

/** What the llm/baseline graders need besides the trace. */
export type JudgeContext = {
  judge: Judge
  caseName: string
  caseDir: string
  /** Set when the cost ceiling was crossed before grading: paid graders do not run. */
  skipPaid: boolean
}

type Outcome = { passed: boolean; explanation: string; judgeVotes?: boolean[]; evidence?: string }

/** Folds a stream-json transcript into tool calls, the final text and cost. */
export function parseTrace(raw: string): RunTrace {
  const toolCalls: ToolCall[] = []
  let lastAssistantText = ''
  let result: Record<string, unknown> | undefined
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let event: Record<string, unknown>
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event.type === 'assistant') {
      const content = (event.message as { content?: unknown } | undefined)?.content
      if (!Array.isArray(content)) continue
      const text: string[] = []
      for (const block of content as Record<string, unknown>[]) {
        if (block.type === 'tool_use') toolCalls.push({ name: String(block.name), input: block.input })
        else if (block.type === 'text' && typeof block.text === 'string') text.push(block.text)
      }
      if (text.length > 0) lastAssistantText = text.join('\n')
    } else if (event.type === 'result') {
      result = event
    }
  }
  const resultText = typeof result?.result === 'string' ? result.result : undefined
  return {
    raw,
    toolCalls,
    lastMessage: resultText ?? lastAssistantText,
    turns: typeof result?.num_turns === 'number' ? result.num_turns : 0,
    costUsd: typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : 0,
    resultError: result?.is_error ? (resultText ?? String(result.subtype ?? 'error')) : undefined,
  }
}

async function workspaceFiles(workspace: string): Promise<string[]> {
  const files: string[] = []
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.name === '.git') continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) files.push(path)
    }
  }
  await walk(workspace)
  return files
}

async function workspaceText(workspace: string): Promise<string> {
  const files = await workspaceFiles(workspace)
  return (await Promise.all(files.map(f => readFile(f, 'utf8').catch(() => '')))).join('\n')
}

/** A judge outcome: passes on a majority of PASS votes. */
function verdict(votes: boolean[]): { passed: boolean; explanation: string; judgeVotes: boolean[] } {
  return {
    passed: votes.filter(Boolean).length * 2 > votes.length,
    explanation: `judge votes: ${votes.map(v => (v ? 'PASS' : 'FAIL')).join(' ')}`,
    judgeVotes: votes,
  }
}

function toolRefMatches(ref: ToolRef, call: ToolCall): boolean {
  if (typeof ref === 'string') return call.name === ref
  if (call.name !== ref.tool) return false
  return !ref.input_match || new RegExp(ref.input_match).test(JSON.stringify(call.input ?? {}))
}

function toolRefName(ref: ToolRef): string {
  return typeof ref === 'string' ? ref : ref.tool
}

/** `tool_used: Skill` only says the plugin fired; under with-without it is not scored. */
export function isWithOnly(grader: Grader, ablation: boolean): boolean {
  return ablation && grader.type === 'tool_used' && grader.tool === 'Skill'
}

async function evaluate(
  grader: Grader,
  trace: RunTrace,
  workspace: string,
  context: JudgeContext,
): Promise<Outcome> {
  switch (grader.type) {
    case 'regex': {
      const target = grader.target ?? 'last_message'
      const text =
        target === 'trace' ? trace.raw : target === 'files' ? await workspaceText(workspace) : trace.lastMessage
      const match = grader.match ?? 'contains'
      if (match.startsWith('count:')) {
        const expected = Number(match.slice('count:'.length))
        const flags = (grader.flags ?? '').includes('g') ? grader.flags! : `${grader.flags ?? ''}g`
        const found = text.match(new RegExp(grader.pattern, flags))?.length ?? 0
        return { passed: found === expected, explanation: `found ${found} matches (expected ${expected})` }
      }
      const found = new RegExp(grader.pattern, grader.flags ?? '').test(text)
      if (match === 'not_contains') {
        return found
          ? { passed: false, explanation: 'pattern found (expected absent)' }
          : { passed: true, explanation: 'pattern absent as expected' }
      }
      return found
        ? { passed: true, explanation: `matched ${grader.pattern}` }
        : { passed: false, explanation: `pattern not found in ${target}` }
    }
    case 'tool_used': {
      const count = trace.toolCalls.filter(c => c.name === grader.tool).length
      const min = grader.min ?? 1
      const max = grader.max
      return {
        passed: count >= min && (max === undefined || count <= max),
        explanation: `${grader.tool} called ${count}x (expected ${min}..${max ?? '∞'})`,
      }
    }
    case 'tool_order': {
      const before = trace.toolCalls.findIndex(c => toolRefMatches(grader.before, c))
      const after = trace.toolCalls.findIndex(c => toolRefMatches(grader.after, c))
      const b = toolRefName(grader.before)
      const a = toolRefName(grader.after)
      if (before === -1) return { passed: false, explanation: `"before" tool ${b} never called` }
      if (after === -1) return { passed: false, explanation: `"after" tool ${a} never called` }
      return before < after
        ? { passed: true, explanation: `${b}@${before} precedes ${a}@${after}` }
        : { passed: false, explanation: `${b}@${before} does NOT precede ${a}@${after}` }
    }
    case 'file_exists': {
      const path = resolve(workspace, grader.path)
      const inside = !relative(workspace, path).startsWith('..')
      const present = inside && existsSync(path)
      const expected = grader.exists ?? true
      if (present === expected) {
        return { passed: true, explanation: `${grader.path} ${present ? 'present as expected' : 'absent as expected'}` }
      }
      return {
        passed: false,
        explanation: `${grader.path} ${present ? 'present (expected absent)' : 'missing (expected present)'}`,
      }
    }
    case 'llm': {
      if (context.skipPaid) return { passed: false, explanation: 'skipped: cost ceiling' }
      const focus = grader.focus ?? 'last_message'
      const text =
        focus === 'trace'
          ? trace.raw
          : focus === 'files'
            ? (await workspaceFiles(workspace)).map(f => relative(workspace, f)).sort().join('\n')
            : trace.lastMessage
      const evidence = truncateEvidence(text)
      return { ...verdict(await context.judge(llmPrompt(grader.criteria, focus, evidence))), evidence }
    }
    case 'baseline': {
      if (context.skipPaid) return { passed: false, explanation: 'skipped: cost ceiling' }
      let baseline: string
      try {
        baseline = await readBaseline(context.caseName, context.caseDir, grader.baseline_file)
      } catch (error) {
        return { passed: false, explanation: `failed to read baseline: ${error instanceof Error ? error.message : String(error)}` }
      }
      return verdict(await context.judge(baselinePrompt(grader.criteria, baseline, trace.raw)))
    }
  }
}

export async function runGraders(
  graders: Grader[],
  trace: RunTrace,
  workspace: string,
  ablation: boolean,
  context: JudgeContext,
): Promise<GraderResult[]> {
  const results: GraderResult[] = []
  for (const grader of graders) {
    const withOnly = isWithOnly(grader, ablation)
    let outcome: Outcome
    try {
      outcome = await evaluate(grader, trace, workspace, context)
    } catch (error) {
      outcome = { passed: false, explanation: `grader threw: ${error instanceof Error ? error.message : String(error)}` }
    }
    results.push({
      name: grader.name,
      passed: outcome.passed,
      weight: grader.weight,
      explanation: outcome.explanation,
      withOnly,
      scored: !withOnly,
      ...(outcome.judgeVotes && { judgeVotes: outcome.judgeVotes }),
      ...(outcome.evidence !== undefined && { evidence: outcome.evidence }),
    })
  }
  return results
}

/** Weighted pass fraction of the scored graders; 0 when nothing is scored. */
export function scoreOf(results: GraderResult[]): number {
  const scored = results.filter(r => r.scored)
  const total = scored.reduce((sum, r) => sum + r.weight, 0)
  if (total === 0) return 0
  return scored.reduce((sum, r) => sum + (r.passed ? r.weight : 0), 0) / total
}
