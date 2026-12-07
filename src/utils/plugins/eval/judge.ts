import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'path'
import { getMaxOutputTokensForModel } from '../../../services/api/claude.js'
import { getAssistantMessageFromError } from '../../../services/api/errors.js'
import { errorMessage } from '../../errors.js'
import { getSmallFastModel, parseUserSpecifiedModel } from '../../model/model.js'
import { calculateUSDCost } from '../../modelCost.js'
import { sideQuery } from '../../sideQuery.js'

/** Each llm/baseline grader asks the judge this many times; a majority passes. */
export const JUDGE_VOTES = 3

const JUDGE_SYSTEM = [
  "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
  'You are a strict, terse evaluation judge for coding-agent traces.',
]

const EVIDENCE_LIMIT = 100_000
const EVIDENCE_HEAD = 80_000
const EVIDENCE_TAIL = 20_000

/** Long evidence keeps its head and tail, like official. */
export function truncateEvidence(text: string): string {
  if (text.length <= EVIDENCE_LIMIT) return text
  const elided = text.length - EVIDENCE_LIMIT
  return `${text.slice(0, EVIDENCE_HEAD)}\n[…${elided} chars elided…]\n${text.slice(-EVIDENCE_TAIL)}`
}

export function llmPrompt(criteria: string, focus: string, evidence: string): string {
  return `You are grading the output of a coding agent against a criterion.\n\nCriterion:\n${criteria}\n\n\nAgent output (${focus}):\n${evidence}\n\n\nRespond with exactly one word: PASS or FAIL.`
}

export function baselinePrompt(criteria: string, baseline: string, trace: string): string {
  return `You are comparing a NEW coding-agent trajectory against a BASELINE.\n\nCriterion:\n${criteria}\n\n\nBASELINE trajectory:\n${baseline}\n\n\nNEW trajectory:\n${trace}\n\n\nDoes the NEW trajectory satisfy the criterion at least as well as the BASELINE?\n\nRespond with exactly one word: PASS or FAIL.`
}

/** A vote passes when the reply says PASS and never FAIL, as whole words. */
export function isPassVote(reply: string): boolean {
  return /\bPASS\b/i.test(reply) && !/\bFAIL\b/i.test(reply)
}

/** --judge-model, else the small fast model (the main model on a custom endpoint). */
export function resolveJudgeModel(judgeModel: string | undefined): string {
  return judgeModel ? parseUserSpecifiedModel(judgeModel) : getSmallFastModel()
}

export type Judge = (prompt: string) => Promise<boolean[]>

/**
 * A judge for one run: asks {@link JUDGE_VOTES} times in sequence and adds
 * every answered call to `cost.usd`, so a failed vote keeps the earlier cost.
 */
export function createJudge(model: string, cost: { usd: number }): Judge {
  return async prompt => {
    const votes: boolean[] = []
    for (let i = 0; i < JUDGE_VOTES; i++) {
      let reply
      try {
        reply = await sideQuery({
          model,
          system: JUDGE_SYSTEM.map(text => ({ type: 'text' as const, text })),
          skipSystemPromptPrefix: true,
          messages: [{ role: 'user', content: prompt }],
          max_tokens: getMaxOutputTokensForModel(model),
          effort: 'medium',
          thinking: false,
          querySource: 'plugin_eval_judge',
          // Official retries a failing judge call 10 times before giving up on the grader.
          maxRetries: 10,
        })
      } catch (error) {
        const content = getAssistantMessageFromError(error, model).message.content
        const text = Array.isArray(content) && content[0]?.type === 'text' ? content[0].text : errorMessage(error)
        throw new Error(`judge call failed: ${text}`)
      }
      cost.usd += calculateUSDCost(model, reply.usage as Parameters<typeof calculateUSDCost>[1])
      const text = reply.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
      votes.push(isPassVote(text))
    }
    return votes
  }
}

/** Whether a baseline_file stays inside the suite or the plugin under test. */
export function baselineFileAllowed(caseDir: string, file: string, roots: string[]): boolean {
  if (isAbsolute(file)) return false
  const path = resolve(caseDir, file)
  return roots.some(root => !relative(root, path).startsWith('..'))
}

/** The baseline trajectory: a JSONL file inside the case dir, re-serialised line by line. */
export async function readBaseline(caseName: string, caseDir: string, file: string): Promise<string> {
  const path = resolve(caseDir, file)
  const inside = (p: string, dir: string) => !isAbsolute(file) && !relative(dir, p).startsWith('..')
  if (!inside(path, caseDir)) {
    throw new Error(
      `case "${caseName}": path "${file}" escapes the case directory (\`..\` or an absolute path) — it must name something inside it`,
    )
  }
  const real = await realpath(path).catch(() => undefined)
  if (!real) throw new Error(`case "${caseName}": path "${file}" does not exist`)
  if (!inside(real, await realpath(caseDir))) {
    throw new Error(
      `case "${caseName}": path "${file}" escapes the case directory (\`..\` or an absolute path) — it must name something inside it`,
    )
  }
  const text = await readFile(real, 'utf8')
  return text
    .split('\n')
    .filter(line => line.trim())
    .map(line => JSON.stringify(JSON.parse(line)))
    .join('\n')
}
