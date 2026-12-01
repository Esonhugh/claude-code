/**
 * Eval case schema for `claude plugin eval`, checked by hand so the messages
 * read like official 2.1.332 (`invalid case.yaml:   <path>: <message>`).
 */

import { PROMPT_PLACEHOLDER } from './config.js'

export const GRADER_TYPES = [
  'regex',
  'tool_order',
  'tool_used',
  'file_exists',
  'llm',
  'baseline',
] as const
export type GraderType = (typeof GRADER_TYPES)[number]

/** Graders that call a model and are skipped once the cost ceiling is crossed. */
export const PAID_GRADER_TYPES: readonly GraderType[] = ['llm', 'baseline']

export type ToolRef = string | { tool: string; input_match?: string }

export type GraderConfig =
  | {
      type: 'regex'
      pattern: string
      flags?: string
      match?: string
      target?: 'last_message' | 'trace' | 'files'
    }
  | { type: 'tool_order'; before: ToolRef; after: ToolRef }
  | { type: 'tool_used'; tool: string; min?: number; max?: number }
  | { type: 'file_exists'; path: string; exists?: boolean }
  | { type: 'llm'; criteria: string; focus?: 'last_message' | 'trace' | 'files' }
  | { type: 'baseline'; baseline_file: string; criteria: string }

export type Grader = GraderConfig & { name: string; weight: number }

export type EvalCase = {
  name: string
  /** Case directory relative to the suite root, e.g. `evals/sub/c2`. */
  dir: string
  /** Absolute case directory. */
  path: string
  source: 'case_yaml' | 'prose'
  description?: string
  tags: string[]
  runs?: number
  prompt: string
  maxTurns: number
  timeoutSeconds: number
  model?: string
  allowedTools: string[]
  disallowedTools: string[]
  appendSystemPrompt?: string
  env: Record<string, string>
  plugins: string[]
  graders: Grader[]
}

export const DEFAULT_MAX_TURNS = 10
export const DEFAULT_TIMEOUT_SECONDS = 300
export const DEFAULT_ALLOWED_TOOLS = ['Read', 'Glob', 'Grep', 'Skill']

const REGEX_FLAGS = /^[dgimsuvy]*$/
const MATCH_RE = /^(contains|not_contains|count:\d+)$/
const REGEX_TARGETS = ['last_message', 'trace', 'files']

function typeName(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number' && Number.isNaN(value)) return 'nan'
  return typeof value
}

class Issues {
  readonly list: string[] = []
  add(path: string, message: string): void {
    this.list.push(`${path}: ${message}`)
  }
  string(obj: Record<string, unknown>, key: string, path: string, required = false): void {
    const v = obj[key]
    if (v === undefined) {
      if (required) this.add(path, 'Required')
    } else if (typeof v !== 'string') {
      this.add(path, `Expected string, received ${typeName(v)}`)
    }
  }
  number(
    obj: Record<string, unknown>,
    key: string,
    path: string,
    opts: { int?: boolean; positive?: boolean; nonNegative?: boolean } = {},
  ): void {
    const v = obj[key]
    if (v === undefined) return
    if (typeof v !== 'number') {
      this.add(path, `Expected ${opts.int ? 'integer' : 'number'}, received ${typeName(v)}`)
    } else if (opts.int && !Number.isInteger(v)) {
      this.add(path, 'Expected integer, received float')
    } else if (opts.positive && v <= 0) {
      this.add(path, 'Number must be greater than 0')
    } else if (opts.nonNegative && v < 0) {
      this.add(path, 'Number must be greater than or equal to 0')
    }
  }
  boolean(obj: Record<string, unknown>, key: string, path: string): void {
    const v = obj[key]
    if (v !== undefined && typeof v !== 'boolean') {
      this.add(path, `Expected boolean, received ${typeName(v)}`)
    }
  }
  stringArray(obj: Record<string, unknown>, key: string, path: string): void {
    const v = obj[key]
    if (v === undefined) return
    if (!Array.isArray(v)) {
      this.add(path, `Expected array, received ${typeName(v)}`)
      return
    }
    v.forEach((item, i) => {
      if (typeof item !== 'string') {
        this.add(`${path}.${i}`, `Expected string, received ${typeName(item)}`)
      }
    })
  }
  strict(obj: Record<string, unknown>, known: string[], path: string): void {
    const extra = Object.keys(obj).filter(k => !known.includes(k))
    if (extra.length > 0) {
      this.add(path, `Unrecognized key(s) in object: ${extra.map(k => `'${k}'`).join(', ')}`)
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isToolRef(value: unknown, issues: Issues, path: string): void {
  if (typeof value === 'string') return
  if (!isRecord(value) || typeof value.tool !== 'string') {
    issues.add(path, 'Invalid input')
    return
  }
  issues.strict(value, ['tool', 'input_match'], path)
}

const GRADER_KEYS: Record<GraderType, string[]> = {
  regex: ['pattern', 'flags', 'match', 'target'],
  tool_order: ['before', 'after'],
  tool_used: ['tool', 'min', 'max'],
  file_exists: ['path', 'exists'],
  llm: ['criteria', 'focus'],
  baseline: ['baseline_file', 'criteria'],
}

function checkGrader(raw: unknown, path: string, issues: Issues, named: boolean): void {
  if (!isRecord(raw)) {
    issues.add(path, `Expected object, received ${typeName(raw)}`)
    return
  }
  if (!GRADER_TYPES.includes(raw.type as GraderType)) {
    issues.add(
      `${path}.type`,
      `Invalid discriminator value. Expected ${GRADER_TYPES.map(t => `'${t}'`).join(' | ')}`,
    )
    return
  }
  const type = raw.type as GraderType
  if (!named) issues.string(raw, 'name', `${path}.name`, true)
  switch (type) {
    case 'regex':
      issues.string(raw, 'pattern', `${path}.pattern`, true)
      issues.string(raw, 'flags', `${path}.flags`)
      if (typeof raw.flags === 'string' && !REGEX_FLAGS.test(raw.flags)) {
        issues.add(`${path}.flags`, 'must be JS RegExp flags (d g i m s u v y)')
      }
      if (raw.target !== undefined && !REGEX_TARGETS.includes(raw.target as string)) {
        issues.add(`${path}.target`, 'Invalid input')
      }
      if (raw.match !== undefined && (typeof raw.match !== 'string' || !MATCH_RE.test(raw.match))) {
        issues.add(`${path}.match`, 'must be contains | not_contains | count:N')
      }
      break
    case 'tool_order':
      isToolRef(raw.before, issues, `${path}.before`)
      isToolRef(raw.after, issues, `${path}.after`)
      break
    case 'tool_used':
      issues.string(raw, 'tool', `${path}.tool`, true)
      issues.number(raw, 'min', `${path}.min`, { int: true, nonNegative: true })
      issues.number(raw, 'max', `${path}.max`, { int: true, nonNegative: true })
      break
    case 'file_exists':
      issues.string(raw, 'path', `${path}.path`, true)
      issues.boolean(raw, 'exists', `${path}.exists`)
      break
    case 'llm':
      issues.string(raw, 'criteria', `${path}.criteria`, true)
      if (raw.focus !== undefined && !REGEX_TARGETS.includes(raw.focus as string)) {
        issues.add(`${path}.focus`, 'Invalid input')
      }
      break
    case 'baseline':
      issues.string(raw, 'baseline_file', `${path}.baseline_file`, true)
      issues.string(raw, 'criteria', `${path}.criteria`, true)
      break
  }
  issues.number(raw, 'weight', `${path}.weight`, { positive: true })
  issues.strict(raw, ['name', 'type', 'weight', ...GRADER_KEYS[type]], path)
}

export type CaseInput = {
  /** case.yaml contents, or for prose cases the prompt.md frontmatter folded into the same shape. */
  data: Record<string, unknown>
  source: 'case_yaml' | 'prose'
  /** Graders from graders/*.md, already named after their file. */
  namedGraders?: Record<string, unknown>[]
}

/** Returns the case, or the message official prints after `✗ <file>: `. */
export function validateCase(
  input: CaseInput,
  where: { name: string; dir: string; path: string },
): { ok: true; case: EvalCase } | { ok: false; error: string } {
  const { data, source } = input
  if (source === 'case_yaml' && typeof data.schema_version !== 'string') {
    return { ok: false, error: 'missing required field schema_version (e.g. "1.0")' }
  }
  const issues = new Issues()
  const execution = data.execution
  // Issues come out in schema field order, like official's.
  if (source === 'case_yaml') issues.string(data, 'name', 'name', true)
  issues.string(data, 'description', 'description')
  issues.stringArray(data, 'tags', 'tags')
  const exec = isRecord(execution) ? execution : {}
  if (execution === undefined) {
    if (source === 'case_yaml') issues.add('execution', 'Required')
  } else if (!isRecord(execution)) {
    issues.add('execution', `Expected object, received ${typeName(execution)}`)
  }
  issues.string(exec, 'prompt', 'execution.prompt')
  issues.number(exec, 'max_turns', 'execution.max_turns', { int: true, positive: true })
  issues.number(exec, 'timeout_seconds', 'execution.timeout_seconds', { positive: true })
  issues.string(exec, 'model', 'execution.model')
  issues.stringArray(exec, 'allowed_tools', 'execution.allowed_tools')
  issues.stringArray(exec, 'disallowed_tools', 'execution.disallowed_tools')
  issues.string(exec, 'append_system_prompt', 'execution.append_system_prompt')
  if (exec.env !== undefined && !isRecord(exec.env)) {
    issues.add('execution.env', `Expected object, received ${typeName(exec.env)}`)
  }
  issues.number(data, 'runs', 'runs', { int: true, positive: true })
  issues.stringArray(data, 'plugins', 'plugins')
  const graders = input.namedGraders ?? data.graders
  if (graders === undefined || (input.namedGraders && input.namedGraders.length === 0)) {
    issues.add('graders', 'Required')
  } else if (!Array.isArray(graders)) {
    issues.add('graders', `Expected array, received ${typeName(graders)}`)
  } else {
    graders.forEach((g, i) => checkGrader(g, `graders.${i}`, issues, input.namedGraders !== undefined))
  }
  if (issues.list.length > 0) {
    return { ok: false, error: `invalid case.yaml:   ${issues.list.join('   ')}` }
  }
  const prompt = typeof exec.prompt === 'string' ? exec.prompt.trim() : ''
  if (!prompt) {
    return {
      ok: false,
      error: 'execution.prompt is required (a prompt.md body, or execution.prompt in case.yaml)',
    }
  }
  if (prompt.includes(PROMPT_PLACEHOLDER)) {
    return {
      ok: false,
      error: `the prompt is still the blank \`init\` template — replace the "${PROMPT_PLACEHOLDER}" line with the user prompt to test (in prompt.md, or in execution.prompt if the case is written in case.yaml)`,
    }
  }
  return {
    ok: true,
    case: {
      name: source === 'case_yaml' ? (data.name as string) : where.name,
      dir: where.dir,
      path: where.path,
      source,
      description: data.description as string | undefined,
      tags: (data.tags as string[] | undefined) ?? [],
      runs: data.runs as number | undefined,
      prompt,
      maxTurns: (exec.max_turns as number | undefined) ?? DEFAULT_MAX_TURNS,
      timeoutSeconds: (exec.timeout_seconds as number | undefined) ?? DEFAULT_TIMEOUT_SECONDS,
      model: exec.model as string | undefined,
      allowedTools: (exec.allowed_tools as string[] | undefined) ?? DEFAULT_ALLOWED_TOOLS,
      disallowedTools: (exec.disallowed_tools as string[] | undefined) ?? [],
      appendSystemPrompt: exec.append_system_prompt as string | undefined,
      env: Object.fromEntries(
        Object.entries((exec.env as Record<string, unknown> | undefined) ?? {}).map(([k, v]) => [k, String(v)]),
      ),
      plugins: (data.plugins as string[] | undefined) ?? [],
      graders: (graders as Record<string, unknown>[]).map(g => ({
        ...(g as GraderConfig),
        name: g.name as string,
        weight: (g.weight as number | undefined) ?? 1,
      })),
    },
  }
}

/** The grader `config` object written to aggregate-result.json, with defaults filled in like official. */
export function graderConfig(grader: Grader): Record<string, unknown> {
  const { name: _name, weight: _weight, type, ...config } = grader
  if (type === 'regex') {
    const regex = grader as Extract<Grader, { type: 'regex' }>
    return {
      target: regex.target ?? 'last_message',
      pattern: regex.pattern,
      flags: regex.flags ?? '',
      match: regex.match ?? 'contains',
    }
  }
  if (type === 'tool_order') {
    const order = grader as Extract<Grader, { type: 'tool_order' }>
    const ref = (r: ToolRef) => (typeof r === 'string' ? { tool: r } : r)
    return { before: ref(order.before), after: ref(order.after) }
  }
  if (type === 'llm') return { criteria: grader.criteria, focus: grader.focus ?? 'last_message' }
  return config
}
