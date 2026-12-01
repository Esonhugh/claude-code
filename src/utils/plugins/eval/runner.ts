import { spawn } from 'node:child_process'
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'path'
import { execFileNoThrowWithCwd } from '../../execFileNoThrow.js'
import { type EvalCase, PAID_GRADER_TYPES } from './caseSchema.js'
import { type GraderResult, isWithOnly, parseTrace, runGraders, scoreOf } from './graders.js'
import { baselineFileAllowed, createJudge } from './judge.js'

export type Arm = 'with' | 'without'

export type RunRecord = {
  score: number
  passed: boolean
  turns: number
  costUsd: number
  judgeCostUsd: number
  durationSeconds: number
  startedAt: string
  error: string | null
  tracePath: string | null
  skippedPaidGraders: boolean
  graders: GraderResult[]
  /** Not serialised: whether the error was a credential failure. */
  authFailed?: boolean
}

export type RunSpec = {
  evalCase: EvalCase
  arm: Arm
  /** Plugin root passed with --plugin-dir-no-mcp on the with arm. */
  pluginRoot?: string
  ablation: boolean
  tools: string[]
  allowedTools: string[]
  disallowedTools: string[]
  model?: string
  keepTemp: boolean
  /** Where the run's trace.jsonl is kept once the temp dir is gone. */
  savedTracePath: string
  /** argv prefix that starts this CLI, e.g. [execPath, cli.js]. */
  claudeCommand: string[]
  env: NodeJS.ProcessEnv
  judgeModel: string
  /** Roots a baseline_file may name: the suite and the plugin under test. */
  baselineRoots: string[]
  /** Called with the agent's cost before grading; true skips the paid graders. */
  overBudget: (agentCostUsd: number) => boolean
}

const AUTH_FAILURE = /not logged in|invalid api key|authentication_error|oauth token has expired|please run \/login/i

export function isAuthFailure(message: string): boolean {
  return AUTH_FAILURE.test(message)
}

function emptyRun(startedAt: Date): RunRecord {
  return {
    score: 0,
    passed: false,
    turns: 0,
    costUsd: 0,
    judgeCostUsd: 0,
    durationSeconds: 0,
    startedAt: startedAt.toISOString(),
    error: null,
    tracePath: null,
    skippedPaidGraders: false,
    graders: [],
  }
}

/** Builds the child argv after the CLI prefix. */
export function childArgs(spec: RunSpec): string[] {
  const { evalCase } = spec
  const args = [
    '-p',
    evalCase.prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--max-turns',
    String(evalCase.maxTurns),
    '--tools',
    spec.tools.join(','),
  ]
  if (spec.allowedTools.length > 0) args.push('--allowed-tools', spec.allowedTools.join(','))
  if (spec.disallowedTools.length > 0) args.push('--disallowed-tools', spec.disallowedTools.join(','))
  const model = spec.model ?? evalCase.model
  if (model) args.push('--model', model)
  if (evalCase.appendSystemPrompt) args.push('--append-system-prompt', evalCase.appendSystemPrompt)
  if (spec.arm === 'with' && spec.pluginRoot) args.push('--plugin-dir-no-mcp', spec.pluginRoot)
  return args
}

function runChild(
  command: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; tracePath: string },
): Promise<{ code: number | null; stderr: string; timedOut: boolean; stdout: string }> {
  return new Promise(resolvePromise => {
    const child = spawn(command[0]!, command.slice(1), {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout.on('data', chunk => (stdout += chunk))
    child.stderr.on('data', chunk => (stderr += chunk))
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 5000).unref()
    }, options.timeoutMs)
    child.on('error', error => {
      clearTimeout(timer)
      resolvePromise({ code: 127, stderr: error.message, timedOut, stdout })
    })
    child.on('close', code => {
      clearTimeout(timer)
      void writeFile(options.tracePath, stdout).finally(() =>
        resolvePromise({ code, stderr, timedOut, stdout }),
      )
    })
  })
}

/**
 * One agent run: a fresh temp dir (`home/` is the git-initialised workspace and
 * cwd, `config/` the child's CLAUDE_CONFIG_DIR, `out/trace.jsonl` the
 * transcript), a `claude -p` child, then the rule graders over what it left.
 */
export async function executeRun(spec: RunSpec): Promise<RunRecord> {
  const startedAt = new Date()
  const { evalCase } = spec
  const outsideBaseline = evalCase.graders.some(
    g => g.type === 'baseline' && !baselineFileAllowed(evalCase.path, g.baseline_file, spec.baselineRoots),
  )
  if (outsideBaseline) {
    return {
      ...emptyRun(startedAt),
      error: `case "${JSON.stringify(evalCase.name)}": a baseline grader's baseline_file must be a relative path inside the suite or the plugin under test`,
    }
  }

  const temp = await mkdtemp(join(tmpdir(), 'e-'))
  const home = join(temp, 'home')
  const config = join(temp, 'config')
  const out = join(temp, 'out')
  await Promise.all([mkdir(home), mkdir(config), mkdir(out)])
  const tracePath = join(out, 'trace.jsonl')
  await execFileNoThrowWithCwd('git', ['init', '-q'], { cwd: home })
  await execFileNoThrowWithCwd('git', ['config', 'user.name', 'Plugin Eval'], { cwd: home })
  await execFileNoThrowWithCwd('git', ['config', 'user.email', 'plugin-eval@localhost'], { cwd: home })

  const env: NodeJS.ProcessEnv = {
    ...spec.env,
    ...spec.evalCase.env,
    CLAUDE_CONFIG_DIR: config,
    CLAUDE_CODE_ENTRYPOINT: 'sdk-cli',
  }
  delete env.CLAUDECODE
  const child = await runChild([...spec.claudeCommand, ...childArgs(spec)], {
    cwd: home,
    env,
    timeoutMs: spec.evalCase.timeoutSeconds * 1000,
    tracePath,
  })
  const trace = parseTrace(child.stdout || (await readFile(tracePath, 'utf8').catch(() => '')))

  let error: string | null = null
  if (child.timedOut) {
    error = `timed out after ${spec.evalCase.timeoutSeconds}s`
  } else if (child.code !== 0 || trace.resultError) {
    const detail = trace.resultError ?? child.stderr.trim().split('\n').pop() ?? ''
    error = `exit ${child.code ?? 'signal'}: ${detail}`.trim()
  }

  // A with-only grader says whether the plugin fired; the no-plugin arm skips it.
  const caseGraders =
    spec.arm === 'without'
      ? spec.evalCase.graders.filter(g => !isWithOnly(g, spec.ablation))
      : spec.evalCase.graders
  // A failed run is still graded on whatever it left behind.
  const skipPaid = spec.overBudget(trace.costUsd)
  const judgeCost = { usd: 0 }
  const graders = await runGraders(caseGraders, trace, home, spec.ablation, {
    judge: createJudge(spec.judgeModel, judgeCost),
    caseName: evalCase.name,
    caseDir: evalCase.path,
    skipPaid,
  })
  const score = scoreOf(graders)
  const passed = !error && graders.filter(g => g.scored).every(g => g.passed)
  // The results dir keeps the trace, so tracePath stays valid after cleanup.
  let savedTrace: string | null = spec.savedTracePath
  try {
    await mkdir(dirname(savedTrace), { recursive: true })
    await copyFile(tracePath, savedTrace)
  } catch {
    savedTrace = spec.keepTemp ? tracePath : null
  }
  if (!spec.keepTemp) await rm(temp, { recursive: true, force: true })
  return {
    score,
    passed,
    turns: trace.turns,
    costUsd: trace.costUsd + judgeCost.usd,
    judgeCostUsd: judgeCost.usd,
    durationSeconds: Math.round((Date.now() - startedAt.getTime()) / 1000),
    startedAt: startedAt.toISOString(),
    error,
    tracePath: savedTrace,
    skippedPaidGraders: skipPaid && caseGraders.some(g => PAID_GRADER_TYPES.includes(g.type)),
    graders,
    authFailed: error ? isAuthFailure(error) : false,
  }
}
