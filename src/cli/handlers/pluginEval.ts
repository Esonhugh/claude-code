import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'path'
import { createInterface } from 'readline/promises'
import { getAnthropicApiKeyWithSource, getClaudeAIOAuthTokens } from '../../utils/auth.js'
import { isInBundledMode } from '../../utils/bundledMode.js'
import { isPathTrusted, savePathTrusted } from '../../utils/config.js'
import { findGitRoot } from '../../utils/git.js'
import { errorMessage } from '../../utils/errors.js'
import {
  CRITERIA_TEMPLATE,
  caseNameProblem,
  DEFAULT_EVAL_DIR,
  DEFAULT_RUNS,
  evalDirProblem,
  isPluginFolder,
  manifestPath,
  MAX_CONCURRENCY,
  PROMPT_TEMPLATE,
  planTools,
  pluginAt,
  resolveEvalDir,
} from '../../utils/plugins/eval/config.js'
import { discoverCases, filterCases } from '../../utils/plugins/eval/discovery.js'
import {
  buildAggregateResult,
  type CaseResult,
  casePassed,
  formatCaseLine,
  formatFooter,
  formatLoadErrors,
  formatRun,
  formatTable,
  type SuiteOptions,
  type SuitePlugin,
} from '../../utils/plugins/eval/report.js'
import { renderHtmlReport } from '../../utils/plugins/eval/htmlReport.js'
import { interviewPrompt } from '../../utils/plugins/eval/interviewPrompt.js'
import { resolveJudgeModel } from '../../utils/plugins/eval/judge.js'
import {
  adoptLines,
  budgetNotice,
  loadPluginServers,
  type MockPlan,
  planMocks,
  type Recording,
  recordingsNotice,
} from '../../utils/plugins/eval/mocks.js'
import { type Arm, executeRun, type RunRecord } from '../../utils/plugins/eval/runner.js'
import { SKILLS_DIR_MARKETPLACE } from '../../utils/plugins/skillsDirPlugins.js'
import { jsonStringify } from '../../utils/slowOperations.js'
import { cliError } from '../exit.js'

export type PluginEvalOptions = {
  ablation?: string
  allowRealServers?: boolean
  allowTools?: string[]
  case?: string
  concurrency?: string
  disallowTools?: string[]
  evalDir?: string
  json?: string | boolean
  judgeModel?: string
  keepTemp?: boolean
  maxCostUsd?: string
  mocks?: string
  model?: string
  publish?: boolean
  scaffold?: boolean
  outputDir?: string
  publishReport?: boolean
  report?: string
  runs?: string
  tag?: string[]
  threshold?: string
  trustPlugin?: boolean
  verbose?: boolean
}


const wholeNumber = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value) : Number.NaN)

/** Option checks run before anything else, in official's order. */
function validateOptions(options: PluginEvalOptions) {
  const runs = options.runs === undefined ? undefined : wholeNumber(options.runs)
  if (runs !== undefined && !(runs > 0)) cliError('Error: --runs must be a whole number above 0')
  const concurrency = options.concurrency === undefined ? 1 : wholeNumber(options.concurrency)
  if (!(concurrency >= 1 && concurrency <= MAX_CONCURRENCY)) {
    cliError('Error: --concurrency must be a whole number from 1 to 8')
  }
  const threshold = options.threshold === undefined ? 1 : Number(options.threshold)
  if (options.threshold?.trim() === '' || !(threshold >= 0 && threshold <= 1)) {
    cliError('Error: --threshold must be between 0 and 1')
  }
  if (options.ablation !== undefined && !['none', 'with-without'].includes(options.ablation)) {
    cliError('--ablation must be "none" or "with-without"')
  }
  if (options.mocks !== undefined && !['record', 'off'].includes(options.mocks)) {
    cliError('Error: --mocks must be record or off')
  }
  const maxCost = options.maxCostUsd === undefined ? undefined : Number(options.maxCostUsd)
  if (maxCost !== undefined && (options.maxCostUsd!.trim() === '' || !(maxCost >= 0))) {
    cliError('Error: --max-cost-usd must be a number, 0 or more')
  }
  if (options.publishReport && options.publish === false) {
    cliError("Error: --no-publish and --publish-report can't be used together.")
  }
  return { runs, concurrency, threshold, maxCost }
}

type Target =
  | { kind: 'path'; root: string; plugin?: SuitePlugin }
  | { kind: 'installed'; root: string; plugin: SuitePlugin }
  | { kind: 'missing'; path: string }

async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isDirectory() ?? false
}

/** A path, else an installed (even disabled) `name` / `name@marketplace`. */
async function resolveTarget(target: string | undefined): Promise<Target> {
  const path = resolve(target ?? '.')
  if (await isDirectory(path)) {
    const root = await realpath(path)
    const plugin = pluginAt(root)
    return { kind: 'path', root, plugin: plugin && { ...plugin, path: root } }
  }
  if (target && !target.includes('/') && !target.startsWith('@')) {
    const { loadAllPlugins } = await import('../../utils/plugins/pluginLoader.js')
    const { enabled, disabled } = await loadAllPlugins()
    const match = [...enabled, ...disabled].find(
      p => !p.source.endsWith(`@${SKILLS_DIR_MARKETPLACE}`) && (p.source === target || p.name === target),
    )
    if (match && (await isDirectory(match.path))) {
      return {
        kind: 'installed',
        root: match.path,
        plugin: { name: match.name, version: match.manifest.version, path: match.path },
      }
    }
  }
  return { kind: 'missing', path }
}

const TRUST_PROMPT = (dir: string, repo: string | null) =>
  `\`claude plugin eval\` loads this plugin (its skills, hooks and MCP servers) and runs its eval suite - prompts and graders; scaffold scripts only with --scaffold - on this machine, as you. The run is sandboxed where the platform supports it, which limits what a malicious plugin can reach but is not a guarantee against one. A plugin's own suite passing says nothing about whether the plugin is safe.
  Plugin directory: ${dir}${repo ? `\n  Trusting it marks the whole repository as trusted: ${repo}` : ''}
Only evaluate plugins you trust.
Trust this plugin directory? [y/N] `

async function ensureTrusted(dir: string, options: PluginEvalOptions): Promise<void> {
  if (options.trustPlugin || isPathTrusted(dir)) return
  if (!process.stdin.isTTY || !process.stdout.isTTY || options.json !== undefined) {
    cliError(
      `Error: ${dir} is not a trusted plugin directory, and this run cannot stop to ask you about it (no interactive terminal, or --json / CI). \`claude plugin eval\` loads the plugin and runs its eval suite on this machine as you - only evaluate plugins you trust. Run it once in a terminal to trust this directory, or pass --trust-plugin to assert that you trust this plugin's code and eval suite (e.g. in CI).`,
    )
  }
  // Trust is stored for the repository, so the prompt says so.
  const repo = findGitRoot(dir)
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(TRUST_PROMPT(dir, repo))
  rl.close()
  if (!/^y(es)?$/i.test(answer.trim())) cliError(`Not trusted - nothing from ${dir} was loaded or run.`)
  savePathTrusted(repo ?? dir)
}

/** Child env: the parent's, plus the parent's credential when it did not come from the env. */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  const { key, source } = getAnthropicApiKeyWithSource()
  if (key && source !== 'ANTHROPIC_API_KEY') env.ANTHROPIC_API_KEY = key
  else if (!key && !env.CLAUDE_CODE_OAUTH_TOKEN) {
    const token = getClaudeAIOAuthTokens()?.accessToken
    if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token
  }
  return env
}

const FILE_WRITING_TOOLS = ['Write', 'Edit', 'Bash', 'NotebookEdit']

const couldNotLoad = (count: number) => `Couldn't load ${count} case file${count === 1 ? '' : 's'} — see above.`

/** The table and footer of a suite that ran nothing because no case file loaded. */
function printEmptySummary(out: (line?: string) => void, errors: number, suite: SuiteOptions): void {
  out()
  out(formatTable([], false)[0])
  out()
  out(formatFooter([], suite, 0, null))
  out()
  out(couldNotLoad(errors))
}

const claudeCommand = () => [process.execPath, ...(isInBundledMode() ? [] : [process.argv[1]!])]

export async function pluginEvalHandler(target: string | undefined, options: PluginEvalOptions): Promise<void> {
  const { runs: runsFlag, concurrency, threshold, maxCost } = validateOptions(options)
  const jsonToStdout = options.json === true
  // With --json the progress stays quiet; warnings and file paths still show.
  const out = (line = '') => {
    if (options.json === undefined) process.stdout.write(`${line}\n`)
  }
  // Like official, everything up to the summary table is progress on stderr.
  const progress = (line = '') => {
    if (options.json === undefined) process.stderr.write(`${line}\n`)
  }
  const warn = (line: string) => process.stderr.write(`${line}\n`)
  const note = (line: string) => (jsonToStdout ? process.stderr : process.stdout).write(`${line}\n`)
  // Publishing uploads to claude.ai; this build keeps every report local.
  const publishUnavailable = (written: boolean) => {
    if (!options.publishReport) return
    warn(
      `Publishing is unavailable: claude.ai artifacts are turned off for this account, provider, or privacy mode. ${written ? 'A local copy is written instead.' : 'Use --report <path> to write the report locally.'}`,
    )
  }
  /** Exits 1 before anything ran, with the publish notice official prints there too. */
  function stopEarly(message?: string): never {
    if (message) warn(message)
    publishUnavailable(false)
    process.exit(1)
  }
  const started = new Date()
  // Like official, the flag only warns: no case field runs a scaffold script yet.
  if (options.scaffold) {
    warn("Note: --scaffold runs each case's scaffold_script as you. Only use it on case files you (or your org) authored.")
  }

  const resolved = await resolveTarget(target)
  if (resolved.kind === 'missing') {
    if (!options.trustPlugin) {
      cliError(`Error: ${resolved.path} could not be found or read - nothing to evaluate (nothing was loaded or run).`)
    }
    progress(`✗ ${resolved.path}: no such file or directory (or not readable)`)
    printEmptySummary(out, 1, { root: resolved.path, ablation: false, threshold, concurrency })
    stopEarly()
  }
  if (resolved.kind === 'path') await ensureTrusted(resolved.root, options)

  const { root, plugin } = resolved
  if (options.evalDir !== undefined) {
    const problem = evalDirProblem(options.evalDir)
    if (problem) cliError(`Error: ${problem}`)
  }
  const evalDir = resolveEvalDir(root, options.evalDir)
  if (evalDir.notice) process.stderr.write(`${evalDir.notice}\n`)
  const evalRoot = join(root, evalDir.dir)
  const all = await discoverCases(root, evalRoot)
  const discovered = filterCases(all, { caseGlob: options.case, tags: options.tag })
  const { cases } = discovered
  if (cases.length === 0 && discovered.errors.length === 0) {
    if (all.cases.length + all.errors.length > 0) {
      const flag = options.case ? `--case "${options.case}"` : `--tag "${options.tag!.join(' ')}"`
      const rerun = options.case ? '--case' : '--tag'
      stopEarly(`No eval cases found matching ${flag} under ${root}.\nRun without ${rerun} to see all cases.`)
    }
    const from =
      evalDir.source === 'flag'
        ? 'from --eval-dir'
        : evalDir.source === 'manifest'
          ? `from ${manifestPath(root)}; pass --eval-dir to override`
          : 'the default'
    const flag = evalDir.source === 'flag' ? ` --eval-dir ${evalDir.dir}` : ''
    stopEarly(
      `No eval cases found under ${root}.\nCases are expected in a ${evalDir.dir}/ directory under ${root} (${from}), each case a directory containing case.yaml or prompt.md.\nRun \`claude plugin eval init${flag}\` for a guided interview, or \`claude plugin eval init --bare <name>${flag}\` to scaffold a blank case.`,
    )
  }

  if (cases.length === 0) {
    for (const line of formatLoadErrors(discovered.errors)) (options.json === undefined ? out : warn)(line)
    printEmptySummary(out, discovered.errors.length, { root, ablation: false, threshold, concurrency })
    stopEarly()
  }

  // Load errors lead the progress output; with --json they join the stderr summary after the notice.
  if (options.json === undefined) for (const line of formatLoadErrors(discovered.errors)) progress(line)
  const ablation = options.ablation ? options.ablation === 'with-without' && !!plugin : !!plugin
  if (!options.ablation && plugin && resolved.kind === 'path') {
    process.stderr.write(
      'Ablation: defaulting to with-without — a plugin resolved from this path, so each case also runs a no-plugin baseline arm (2× runs) and reports Δ; graders marked with-only (including `tool_used: Skill`) become a plugin-fired indicator rather than part of the score. Pass --ablation none for the previous single-arm run and scoring.\n',
    )
  }
  if (options.json !== undefined) for (const line of formatLoadErrors(discovered.errors)) warn(line)
  progress(
    plugin
      ? `Plugin under test: "${plugin.name}" ${plugin.version ? `version "${plugin.version}"` : '(no version)'} at "${plugin.path}"`
      : 'Plugin under test: none resolved — cases run against baseline Claude Code',
  )
  const runsFor = (c: (typeof cases)[number]) => runsFlag ?? c.runs ?? DEFAULT_RUNS
  if (ablation) {
    const total = cases.reduce((sum, c) => sum + runsFor(c), 0) * 2
    progress(`Ablation: 2 arms × ${cases.length} case${cases.length === 1 ? '' : 's'} (${total} runs)`)
  }

  // Installed plugins are read-only: their results land under the cwd.
  const resultsBase =
    resolved.kind === 'installed' ? resolve(options.evalDir ?? DEFAULT_EVAL_DIR) : evalRoot
  const outputDir = options.outputDir
    ? resolve(options.outputDir)
    : join(resultsBase, 'results', started.toISOString().replace(/[:.]/g, '-'))

  // The plugin's MCP servers start only as mocks unless --mocks off or --allow-real-servers says otherwise.
  let mockPlan: MockPlan | undefined
  let mocksError: string | undefined
  if (plugin) {
    try {
      mockPlan = await planMocks({
        mode: options.mocks === 'off' ? 'off' : 'record',
        allowRealServers: !!options.allowRealServers,
        mocksDir: join(evalRoot, 'mocks'),
        servers: await loadPluginServers(plugin.path).catch(() => []),
      })
    } catch (error) {
      mocksError = errorMessage(error)
    }
  }

  type Job = { result: CaseResult; arm: Arm; index: number; plan: ReturnType<typeof planTools> }
  const results: CaseResult[] = []
  const jobs: Job[] = []
  for (const evalCase of cases) {
    const plan = planTools(evalCase.allowedTools, evalCase.disallowedTools, options.allowTools ?? [], options.disallowTools ?? [])
    // Unusable mock files fail the case's with-arm runs; the reason is printed once, in place of the run lines.
    if (mocksError) warn(`  ${evalCase.name}: ${mocksError}`)
    if (mockPlan) {
      // A missing _tools.json entry is only recorded in the run's mocks.warnings, not printed.
      for (const line of [...mockPlan.notices, ...mockPlan.warnings.filter(w => w.startsWith('mocks:'))]) {
        warn(`  ${evalCase.name}: ${line}`)
      }
      if (mockPlan.summary) progress(`  ${evalCase.name}: ${mockPlan.summary}`)
      const budget = budgetNotice(mockPlan, evalCase.maxTurns)
      if (budget) progress(`  ${evalCase.name}: ${budget}`)
    }
    // Mocked tools are allowed without a grant.
    const mockedTools = new Set(
      (mockPlan?.mocked ?? []).flatMap(m => Object.keys(m.responders).map(tool => `mcp__${m.key}__${tool}`)),
    )
    const notGranted = plan.notGranted.filter(tool => !mockedTools.has(tool))
    if (notGranted.length > 0 && !mocksError) {
      progress(`  ${evalCase.name}: not granted (missing --allow-tools grant, or a malformed entry): ${notGranted.join(', ')}`)
    }
    const warnings = evalCase.graders
      .filter(g => g.type === 'file_exists' && g.exists !== false && !plan.tools.some(t => FILE_WRITING_TOOLS.includes(t)))
      .map(
        g =>
          `grader "${g.name}" cannot pass with the granted tools: it checks a file the run creates, but no tool the run may use can create one (a plugin hook still could; a skill's own allowed-tools does not count inside a run) — add Write (or Edit / Bash) to the case's allowed_tools and grant it with --allow-tools`,
      )
    for (const warning of warnings) warn(`⚠ case "${evalCase.name}": ${warning}`)
    const result: CaseResult = { evalCase, runsPerCase: runsFor(evalCase), arms: { with: [], without: [] }, warnings }
    results.push(result)
    // Like official, a case with unusable mock files skips its baseline arm too.
    for (const arm of ablation && !mocksError ? (['with', 'without'] as const) : (['with'] as const)) {
      for (let index = 1; index <= result.runsPerCase; index++) jobs.push({ result, arm, index, plan })
    }
  }

  if (concurrency > 1) {
    progress(
      `Concurrency: up to ${concurrency} runs in flight (all children share your rate limit; progress lines interleave, results keep case order)`,
    )
  }
  const env = childEnv()
  const command = claudeCommand()
  const judgeModel = resolveJudgeModel(options.judgeModel)
  const baselineRoots = [root, ...(plugin ? [plugin.path] : [])]
  let spent = 0
  const recordings: Recording[] = []
  // Agent-mock answers are kept so a later run can pin them under mocks/.replay/.
  async function saveRecordings(run: RunRecord): Promise<void> {
    for (const call of run.mockCalls ?? []) {
      if (call.responder !== 'agent' || call.replay !== 'miss' || !call.key) continue
      if (call.verdict !== 'ok' && call.verdict !== 'tool_error') continue
      const server = mockPlan?.mocked?.find(m => m.dir === call.server)
      if (!server) continue
      const file = join(outputDir, 'mock-recordings', call.server, `${call.tool}-${call.key}.json`)
      const body = `${jsonStringify(
        { input: call.input, output: call.output, verdict: call.verdict, recordedAt: new Date().toISOString(), model: null },
        null,
        2,
      )}\n`
      try {
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, body)
        recordings.push({ file, replayDir: server.replayDir, sha256: createHash('sha256').update(body).digest('hex') })
      } catch (error) {
        warn(`Warning: could not save the mock recording ${file}: ${errorMessage(error)}`)
      }
    }
  }
  let partial: string | null = null
  let next = 0
  // Case lines come out in case order, each once all of that case's runs are in.
  const expected = new Map(results.map(r => [r, jobs.filter(j => j.result === r).length]))
  let printed = 0
  function flushCaseLines(): void {
    while (printed < results.length) {
      const result = results[printed]!
      if (result.arms.with.length + result.arms.without.length < expected.get(result)!) return
      // Cases whose mock files failed to load already printed the reason instead.
      if (!mocksError) progress(formatCaseLine(result, threshold, ablation))
      printed++
    }
  }
  async function worker(): Promise<void> {
    while (next < jobs.length && !partial) {
      if (maxCost !== undefined && spent >= maxCost) {
        partial = 'cost ceiling hit'
        warn(`⚠ cost ceiling $${maxCost} hit; skipping remaining cases`)
        return
      }
      const job = jobs[next++]!
      const { evalCase } = job.result
      const run: RunRecord = await executeRun({
        evalCase,
        arm: job.arm,
        pluginRoot: plugin?.path,
        mocks: mockPlan,
        mocksError,
        ablation,
        tools: job.plan.tools,
        allowedTools: job.plan.allowedTools,
        disallowedTools: job.plan.disallowedTools,
        model: options.model,
        keepTemp: !!options.keepTemp,
        savedTracePath: join(outputDir, 'traces', `${evalCase.name}-${job.arm}-${job.index}.jsonl`),
        claudeCommand: command,
        env,
        judgeModel,
        baselineRoots,
        // Paid graders are skipped once the agent's own cost crosses the ceiling.
        overBudget: agentCost => {
          spent += agentCost
          return maxCost !== undefined && spent > maxCost
        },
      })
      spent += run.judgeCostUsd
      await saveRecordings(run)
      job.result.arms[job.arm].push(run)
      if (!(mocksError && job.arm === 'with')) {
        for (const line of formatRun(evalCase.name, job.index, job.result.runsPerCase, ablation ? job.arm : null, run)) {
          progress(line)
        }
      }
      flushCaseLines()
      if (run.authFailed && !partial) {
        partial = 'stopped: authentication failed'
        warn(
          '⚠ a run could not authenticate — every remaining run would fail the same way, so the suite stops here. Fix the credential above and re-run.',
        )
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker))

  if (maxCost !== undefined && !partial && spent > maxCost) {
    warn(
      `⚠ cost ceiling $${maxCost} exceeded: $${spent.toFixed(2)} spent by runs already in flight when it was crossed; nothing was skipped`,
    )
  }
  const ran = results.filter(r => r.arms.with.length + r.arms.without.length > 0)
  // A partial suite leaves its last case short of runs; report what it has.
  for (const result of ran.slice(printed)) {
    if (!mocksError) progress(formatCaseLine(result, threshold, ablation))
  }
  const durationSeconds = Math.round((Date.now() - started.getTime()) / 1000)
  const suite = { root, ablation, threshold, concurrency, plugin, caseFilter: options.case, tagFilters: options.tag }
  out()
  const showAblation = ablation && ran.some(r => r.arms.without.length > 0)
  for (const line of formatTable(ran, showAblation)) out(line)
  out()
  out(formatFooter(ran, { ...suite, ablation: showAblation }, durationSeconds, partial))
  if (discovered.errors.length > 0) {
    out()
    out(couldNotLoad(discovered.errors.length))
    if (options.json !== undefined) warn(couldNotLoad(discovered.errors.length).replace(' — see above.', ''))
  }
  const passedAll = ran.length === results.length && ran.every(r => casePassed(r, threshold, ablation))
  if (ran.some(r => !casePassed(r, threshold, ablation)) && !options.keepTemp) {
    out()
    out('Re-run with --keep-temp to preserve each run\'s sandbox (workspace + trace.jsonl) for debugging.')
  }

  const aggregate = buildAggregateResult(ran, {
    ...suite,
    claudeVersion: MACRO.VERSION,
    startedAt: started.toISOString(),
    durationSeconds,
    partial: partial !== null,
  })
  const body = `${jsonStringify(aggregate, null, 2)}\n`
  if (jsonToStdout) process.stdout.write(body)
  else if (typeof options.json === 'string') {
    await writeFile(resolve(options.json), body)
    note(`Wrote ${options.json}`)
  }
  // With nothing run there is nothing to report unless --report asks for the file anyway.
  const writeResults = ran.length > 0 || options.report !== undefined
  if (writeResults) {
    try {
      await mkdir(outputDir, { recursive: true })
      await writeFile(join(outputDir, 'aggregate-result.json'), body)
    } catch (error) {
      warn(`Warning: could not write results to ${outputDir}: ${errorMessage(error)}`)
    }
  }
  if (recordings.length > 0) {
    await writeFile(join(outputDir, 'mock-recordings', 'ADOPT.txt'), `${adoptLines(recordings).join('\n')}\n`).catch(
      () => {},
    )
    warn(recordingsNotice(outputDir, recordings))
  }
  publishUnavailable(writeResults)
  if (writeResults) {
    const reportPath = options.report
      ? resolve(options.report)
      : join(options.outputDir ?? outputDir, 'report.html')
    try {
      await mkdir(dirname(resolve(reportPath)), { recursive: true })
      await writeFile(reportPath, renderHtmlReport(aggregate, { judgeModel: options.judgeModel }))
      warn(`Report: ${reportPath}`)
    } catch (error) {
      warn(`Couldn't write the report to ${resolve(reportPath)}: ${errorMessage(error)}`)
    }
  }

  if (partial) process.exit(2)
  process.exit(passedAll && discovered.errors.length === 0 ? 0 : 1)
}

export async function pluginEvalInitHandler(
  name: string | undefined,
  options: { bare?: boolean; evalDir?: string; interactive?: boolean },
): Promise<void> {
  if (!options.bare) {
    if (process.stdin.isTTY && process.stdout.isTTY) return runInterview(name, options)
    if (options.interactive) {
      cliError(
        name
          ? `The authoring interview needs an interactive terminal. Run \`claude plugin eval init\` in a terminal, or drop --interactive to write a blank template for \`${name}\` instead.`
          : 'The authoring interview needs an interactive terminal. Run `claude plugin eval init` in a terminal, or drop --interactive and pass a case name (e.g. `claude plugin eval init my-case`) to write a blank template instead.',
      )
    }
    if (!name) cliError('The interview needs an interactive terminal. Pass a name to write a blank template.')
    process.stderr.write('No TTY available — writing a blank template. Re-run in a terminal for the authoring interview.\n')
  }
  if (!name) {
    cliError('A case name is required for --bare. Run without --bare for the interview, which writes one case per input.')
  }
  const problem = caseNameProblem(name)
  if (problem) cliError(`Error: ${problem}`)
  if (options.evalDir !== undefined) {
    const dirProblem = evalDirProblem(options.evalDir)
    if (dirProblem) cliError(`Error: ${dirProblem}`)
  }
  const cwd = process.cwd()
  requirePluginFolder(cwd, options.evalDir)
  const { dir } = resolveEvalDir(cwd, options.evalDir)
  const caseDir = join(cwd, dir, name)
  try {
    await mkdir(join(cwd, dir), { recursive: true })
    await mkdir(caseDir)
    await mkdir(join(caseDir, 'graders'))
    await writeFile(join(caseDir, 'prompt.md'), PROMPT_TEMPLATE)
    await writeFile(join(caseDir, 'graders', 'criteria.md'), CRITERIA_TEMPLATE)
  } catch (error) {
    cliError(`Error: ${errorMessage(error)}`)
  }
  const rel = `${dir.replace(/\/+$/, '')}/${name}`
  process.stdout.write(`Created ${rel}/prompt.md and ${rel}/graders/criteria.md\n`)
  process.exit(0)
}

function requirePluginFolder(cwd: string, evalDir: string | undefined): void {
  if (evalDir === undefined && !isPluginFolder(cwd)) {
    cliError(
      `Error: ${cwd} is not a plugin or skill folder — run \`claude plugin eval init\` from the plugin's root folder, or pass --eval-dir to scaffold here on purpose.`,
    )
  }
}

/**
 * The authoring interview: an interactive session in the plugin root with the
 * interview prompt appended. The model reads the plugin and writes the cases.
 */
async function runInterview(name: string | undefined, options: { evalDir?: string }): Promise<void> {
  if (options.evalDir !== undefined) {
    const problem = evalDirProblem(options.evalDir)
    if (problem) cliError(`Error: ${problem}`)
  }
  const cwd = await realpath(process.cwd())
  requirePluginFolder(cwd, options.evalDir)
  await ensureTrusted(cwd, {})
  const evalDir = resolveEvalDir(cwd, options.evalDir)
  const prompt = interviewPrompt(cwd, {
    name,
    evalDir: evalDir.dir === DEFAULT_EVAL_DIR ? undefined : evalDir.dir,
  })
  const [command, ...prefix] = claudeCommand()
  const child = spawn(
    command!,
    [...prefix, '--append-system-prompt', prompt, '--strict-mcp-config', '--', "Let's set up evals for this plugin."],
    {
      cwd,
      stdio: 'inherit',
      env: { ...process.env, CLAUDE_CODE_EVAL_INTERVIEW_SESSION: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' },
    },
  )
  const code = await new Promise<number>(resolvePromise => {
    child.on('error', () => resolvePromise(1))
    child.on('close', exitCode => resolvePromise(exitCode ?? 1))
  })
  process.exit(code)
}
