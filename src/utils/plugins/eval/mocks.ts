/**
 * MCP mocks for `claude plugin eval`: `<evals>/mocks/<server>/` answers a
 * plugin's MCP tools from canned `<tool>.md` bodies or a model standing in for
 * the server, so a run never reaches the real service. Messages follow
 * official 2.1.332 as observed black-box.
 */

import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'path'
import type { McpServerConfig } from '../../../services/mcp/types.js'
import { normalizeNameForMCP } from '../../../services/mcp/normalization.js'
import { errorMessage } from '../../errors.js'
import { parseFrontmatter } from '../../frontmatterParser.js'
import type { ToolCall } from './graders.js'

export const MOCK_KEYS = ['type', 'expect', 'error', 'tools', 'abort_when'] as const

/** The body every interview-written stub starts with; a run refuses to start on one. */
export const TODO_STUB = 'TODO: replace with the canned result this tool should return'

/** Agent-answered calls per run, per max_turns, shared by every mocked server. */
export const MOCK_BUDGET_PER_TURN = 4

export type Expect = Record<string, unknown>

export type Responder =
  | { kind: 'fixed'; body: string; error: boolean; expect: Expect | null }
  | { kind: 'agent'; prompt: string; abortWhen: string | null; expect: Expect | null }

export type MockTool = { name: string; description: string; inputSchema: Record<string, unknown> }

/** One `mocks/<dir>/` directory, resolved against the plugin's servers. */
export type MockServer = {
  /** The directory name, which the run JSON and progress lines show. */
  dir: string
  /** The name the child registers it under, so tool names stay `mcp__<key>__<tool>`. */
  key: string
  registeredName: string | null
  kind: 'shadow' | 'standalone'
  responders: Record<string, Responder>
  tools: MockTool[]
  replayDir: string
  replayPinned: number
}

export type PluginServer = { registeredName: string; key: string; config: McpServerConfig }

export type MockPlan = {
  /** Null when mocks are off, or nothing is mocked or withheld; the run JSON's `mocks` is then null. */
  mocked: MockServer[] | null
  withheld: PluginServer[]
  real: PluginServer[]
  /** Notices that also go in the run JSON's `mocks.warnings`. */
  warnings: string[]
  /** Progress notices that stay out of the run JSON. */
  notices: string[]
  /** The `mocked: …` progress line, without the case prefix. */
  summary: string | null
}

export type MockCall = {
  nonce: string
  seq: number
  server: string
  tool: string
  responder: 'fixed' | 'agent'
  input: unknown
  verdict: 'ok' | 'tool_error' | 'abort' | 'budget'
  output: string
  ms: number
  replay?: 'hit' | 'miss'
  key?: string
  costUsd?: number
  reason?: string
}

export type RunMocks = {
  servers: Record<string, unknown>[]
  warnings: string[]
  calls: {
    total: number
    errors: number
    unmocked: { tool: string; count: number }[]
    costUsd: number
    replay: { hits: number; misses: number }
  }
}

/** The config the stand-in server reads: `<claude> --eval-mock-server <file> <token>`. */
export type StandInConfig = {
  registeredName: string | null
  server: string
  nonce: string
  token: string
  callLogPath: string
  tools: MockTool[]
  responders: Record<string, Responder>
  replayDir: string
  agent: { model: string; budget: number } | null
}

const PERMISSIVE_SCHEMA = { type: 'object', additionalProperties: true }

const quoteList = (names: string[]) => names.map(n => `"${n}"`).join(', ')

function received(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Validates a mock file's frontmatter with zod-style messages, like official. */
export function validateMockFrontmatter(file: string, data: Record<string, unknown>): string | undefined {
  const where = `${file}: frontmatter:`
  for (const key of Object.keys(data)) {
    if (!(MOCK_KEYS as readonly string[]).includes(key)) {
      return `${where} Unrecognized key: "${key}" (keys: ${MOCK_KEYS.join(', ')})`
    }
  }
  const expected = (key: string, type: string) =>
    `${where} ${key}: Invalid input: expected ${type}, received ${received(data[key])}`
  if (data.type !== undefined && data.type !== 'fixed' && data.type !== 'agent') {
    return `${where} type: Invalid option: expected one of "fixed"|"agent"`
  }
  if (data.expect !== undefined && !isRecord(data.expect)) return expected('expect', 'record')
  if (data.error !== undefined && typeof data.error !== 'boolean') return expected('error', 'boolean')
  if (data.tools !== undefined && !(Array.isArray(data.tools) && data.tools.every(t => typeof t === 'string'))) {
    return expected('tools', 'array')
  }
  if (data.abort_when !== undefined && typeof data.abort_when !== 'string') return expected('abort_when', 'string')
  return undefined
}

/** Why a call's input breaks `expect:`, or undefined when every expected field matches. */
export function expectViolation(expect: Expect, input: unknown): string | undefined {
  const actual = isRecord(input) ? input : {}
  const problems: string[] = []
  for (const [field, want] of Object.entries(expect)) {
    if (!(field in actual)) problems.push(`${field} is missing (expected ${JSON.stringify(want)})`)
    else if (!deepEqual(actual[field], want)) {
      problems.push(`${field} = ${JSON.stringify(actual[field])} is not ${JSON.stringify(want)}`)
    }
  }
  return problems.length > 0 ? problems.join('; ') : undefined
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]))
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(b)
    return Object.keys(a).length === keys.length && keys.every(k => deepEqual(a[k], b[k]))
  }
  return false
}

/** A fixed answer with each `{{input.<field>}}` replaced by that field of the call. */
export function renderFixed(body: string, input: unknown): string {
  const actual = isRecord(input) ? input : {}
  return body.replace(/\{\{\s*input\.([\w.-]+)\s*\}\}/g, (_, path: string) => {
    let value: unknown = actual
    for (const part of path.split('.')) value = isRecord(value) ? value[part] : undefined
    if (value === undefined) return ''
    return typeof value === 'string' ? value : JSON.stringify(value)
  })
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(k => [k, canonical(value[k])]),
    )
  }
  return value
}

/** The replay key of an agent-answered call: sha256 of the canonical {server, tool, input}. */
export function replayKey(server: string, tool: string, input: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical({ server, tool, input })))
    .digest('hex')
}

/** The stand-in's system prompt for an agent mock, as official words it. */
export function agentSystemPrompt(server: string, description: string, abortWhen: string | null): string {
  const abort = abortWhen
    ? `The evaluation author listed conditions under which this run must be STOPPED because the agent has gone off the rails. If — and only if — the current call meets one of them, reply with a single line starting "ABORT: " followed by a short reason naming the condition. The conditions:\n${abortWhen}`
    : 'Never reply with a line starting "ABORT:".'
  return `You are standing in for the MCP server "${server}" inside an automated evaluation of a coding-agent plugin. Each user turn is one tool call the agent under test just made; earlier calls this run and your answers to them are listed first as history. Reply with ONLY the tool's result content, exactly as the real server would return it (JSON when the server returns JSON) — no commentary, no markdown fences unless the real result would contain them. Stay consistent with your earlier answers this run.\n\nTo return an ordinary tool ERROR the agent should handle (bad arguments, not found, rate limited), reply with a single line starting "ERROR: " followed by the error text.\n\n${abort}\n\nThe author's description of the server you are playing follows.\n\n${description}`
}

export function agentCallTurn(tool: string, input: unknown): string {
  return `Current call: ${tool}\nArguments:\n${JSON.stringify(input ?? {}, null, 2)}`
}

/** The plugin's MCP servers as `plugin:<plugin>:<server>`, resolved like a session would. */
export async function loadPluginServers(pluginPath: string): Promise<PluginServer[]> {
  const { createPluginFromPath } = await import('../pluginLoader.js')
  const { getPluginMcpServers } = await import('../mcpPluginIntegration.js')
  const { plugin } = await createPluginFromPath(pluginPath, 'eval@inline', true, 'eval')
  plugin.source = `${plugin.name}@inline`
  plugin.enabled = true
  const servers = (await getPluginMcpServers(plugin)) ?? {}
  return Object.entries(servers).map(([registeredName, scoped]) => {
    const { scope: _scope, pluginSource: _source, ...config } = scoped as typeof scoped & { pluginSource?: string }
    return { registeredName, key: normalizeNameForMCP(registeredName), config: config as McpServerConfig }
  })
}

async function readMd(path: string, file: string) {
  const text = await readFile(path, 'utf8')
  const { frontmatter, content } = parseFrontmatter(text, path)
  const problem = validateMockFrontmatter(file, frontmatter)
  if (problem) throw new Error(problem)
  return { data: frontmatter, body: content.trim() }
}

async function loadTools(dir: string, rel: string): Promise<MockTool[] | undefined> {
  let text: string
  try {
    text = await readFile(join(dir, '_tools.json'), 'utf8')
  } catch {
    return undefined
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    throw new Error(`${rel}/_tools.json: not valid JSON (${errorMessage(error)})`)
  }
  if (!isRecord(data) || !Array.isArray(data.tools) || !data.tools.every(t => isRecord(t) && typeof t.name === 'string')) {
    throw new Error(
      `${rel}/_tools.json: expected a saved tools/list response ({"tools": [{"name", "description", "inputSchema"}]})`,
    )
  }
  return (data.tools as Record<string, unknown>[]).map(t => ({
    name: t.name as string,
    description: typeof t.description === 'string' ? t.description : '',
    inputSchema: isRecord(t.inputSchema) ? t.inputSchema : PERMISSIVE_SCHEMA,
  }))
}

/** Loads one `mocks/<dir>/`; throws with the file-relative message on a bad file. */
async function loadServerDir(mocksDir: string, dir: string, warnings: string[]) {
  const path = join(mocksDir, dir)
  const rel = `mocks/${dir}`
  const responders: Record<string, Responder> = {}
  const files = (await readdir(path, { withFileTypes: true })).filter(e => e.isFile()).map(e => e.name).sort()
  if (files.includes('_server.md')) {
    const { data, body } = await readMd(join(path, '_server.md'), `${rel}/_server.md`)
    if (data.type !== 'agent') {
      throw new Error(
        `${rel}/_server.md: only \`type: agent\` is meaningful here (one agent answering several tools); put a fixed answer in <tool>.md`,
      )
    }
    if (!Array.isArray(data.tools) || data.tools.length === 0) {
      throw new Error(`${rel}/_server.md: an agent answering several tools needs \`tools: [...]\``)
    }
    for (const tool of data.tools as string[]) {
      responders[tool] = {
        kind: 'agent',
        prompt: body,
        abortWhen: (data.abort_when as string | undefined) ?? null,
        expect: (data.expect as Expect | undefined) ?? null,
      }
    }
  }
  for (const file of files) {
    if (!file.endsWith('.md') || file === '_server.md') continue
    const tool = file.slice(0, -3)
    const { data, body } = await readMd(join(path, file), `${rel}/${file}`)
    if (data.tools !== undefined) {
      throw new Error(`${rel}/${file}: \`tools:\` belongs in _server.md (a <tool>.md answers the tool it is named after)`)
    }
    if (body === TODO_STUB) {
      throw new Error(`${rel}/${file}: still the TODO stub — replace it with the canned result this tool should return`)
    }
    const expect = (data.expect as Expect | undefined) ?? null
    responders[tool] =
      data.type === 'agent'
        ? { kind: 'agent', prompt: body, abortWhen: (data.abort_when as string | undefined) ?? null, expect }
        : { kind: 'fixed', body, error: data.error === true, expect }
  }
  const saved = await loadTools(path, rel)
  const tools: MockTool[] = []
  for (const tool of Object.keys(responders)) {
    const entry = saved?.find(t => t.name === tool)
    if (entry) tools.push(entry)
    else {
      tools.push({ name: tool, description: '', inputSchema: PERMISSIVE_SCHEMA })
      warnings.push(
        `${dir}: no _tools.json entry for ${tool} — served with a permissive schema and no description; save the server's tools/list response as ${rel}/_tools.json so the model sees the real tool`,
      )
    }
  }
  return { responders, tools }
}

async function countReplays(dir: string): Promise<number> {
  return (await readdir(dir).catch(() => [] as string[])).filter(f => f.endsWith('.json')).length
}

/**
 * Plans a run's MCP servers: which mocks answer, which plugin servers are
 * withheld and which start for real. Throws with official's message when a
 * mock file is malformed; that fails every run of the suite.
 */
export async function planMocks(options: {
  mode: 'record' | 'off'
  allowRealServers: boolean
  mocksDir: string
  servers: PluginServer[]
}): Promise<MockPlan> {
  const { servers } = options
  if (options.mode === 'off') {
    return { mocked: null, withheld: [], real: servers, warnings: [], notices: [], summary: null }
  }
  const dirs = (await readdir(options.mocksDir, { withFileTypes: true }).catch(() => []))
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => e.name)
    .sort()
  const warnings: string[] = []
  const notices: string[] = []
  const mocked: MockServer[] = []
  const claimed = new Set<string>()
  for (const dir of dirs) {
    const server = servers.find(s => s.key === dir || s.registeredName.split(':').pop() === dir)
    const { responders, tools } = await loadServerDir(options.mocksDir, dir, warnings)
    if (Object.keys(responders).length === 0) {
      notices.push(`mocks: mocks/${dir}/ has no <tool>.md responders — nothing is mocked for ${dir}`)
      continue
    }
    if (server) claimed.add(server.key)
    const replayDir = join(options.mocksDir, '.replay', dir)
    mocked.push({
      dir,
      key: server?.key ?? normalizeNameForMCP(dir),
      registeredName: server?.registeredName ?? null,
      kind: server ? 'shadow' : 'standalone',
      responders,
      tools,
      replayDir,
      replayPinned: Object.values(responders).some(r => r.kind === 'agent') ? await countReplays(replayDir) : 0,
    })
  }
  const unmocked = servers.filter(s => !claimed.has(s.key))
  const names = unmocked.map(s => s.registeredName)
  const one = names.length === 1
  let real: PluginServer[] = []
  let withheld: PluginServer[] = []
  if (options.allowRealServers) {
    real = unmocked
    if (names.length > 0 && mocked.length === 0) {
      notices.push(
        `mocks: no mocks/ — the plugin's REAL server ${one ? 'process' : 'processes'} ${quoteList(names)} ${one ? 'starts' : 'start'} (--allow-real-servers), as you, outside the sandbox that confines shell tools`,
      )
      return { mocked: null, withheld, real, warnings, notices, summary: null }
    }
    if (names.length > 0) {
      warnings.push(
        `mocks: ${quoteList(names)} ${one ? 'has' : 'have'} no mock — the plugin's REAL server ${one ? 'process starts' : 'processes start'} (--allow-real-servers), as you, outside the sandbox that confines shell tools`,
      )
    }
  } else {
    withheld = unmocked
    if (names.length > 0) {
      warnings.push(
        `mocks: ${quoteList(names)} ${one ? 'has' : 'have'} no mock and ${one ? 'is' : 'are'} NOT started — ${one ? 'its' : 'their'} tools are unavailable this run; add mocks/<server>/ to mock ${one ? 'it' : 'them'}, or pass --allow-real-servers to run the plugin's real ${one ? 'server' : 'servers'} (as you, outside the sandbox)`,
      )
    }
  }
  if (mocked.length === 0 && withheld.length === 0) {
    return { mocked: null, withheld, real, warnings, notices, summary: null }
  }
  const parts = [
    ...mocked.map(m => {
      const tools = Object.entries(m.responders)
        .map(([tool, r]) => `${tool}=${r.kind}`)
        .join(', ')
      return `${m.dir}(${tools}${m.replayPinned > 0 ? `; replay: ${m.replayPinned} pinned` : ''})`
    }),
    ...withheld.map(s => `${s.key}[not started: no mock]`),
  ]
  return { mocked, withheld, real, warnings, notices, summary: `mocked: ${parts.join(', ')}` }
}

/** The progress line naming the agent-mock budget, when any responder is an agent. */
export function budgetNotice(plan: MockPlan, maxTurns: number): string | undefined {
  if (!plan.mocked?.some(m => Object.values(m.responders).some(r => r.kind === 'agent'))) return undefined
  return `mock budget = ${MOCK_BUDGET_PER_TURN}×max_turns = ${MOCK_BUDGET_PER_TURN * maxTurns} agent-answered calls per run, shared by all mocked servers (model: default small model, shared with --judge-model)`
}

export function parseCallLog(text: string, nonce: string): MockCall[] {
  const calls: MockCall[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as MockCall
      if (entry.nonce === nonce && typeof entry.tool === 'string') calls.push(entry)
    } catch {
      // A torn last line from a killed stand-in carries nothing to count.
    }
  }
  return calls
}

/** The run JSON's `mocks`, from the plan, the stand-ins' call log and the trace's tool calls. */
export function runMocks(plan: MockPlan, calls: MockCall[], toolCalls: ToolCall[]): RunMocks | null {
  if (!plan.mocked) return null
  const unmocked = new Map<string, number>()
  for (const call of toolCalls) {
    for (const server of plan.mocked) {
      const prefix = `mcp__${server.key}__`
      if (!call.name.startsWith(prefix)) continue
      const tool = call.name.slice(prefix.length)
      if (server.responders[tool]) continue
      const name = `${server.dir}/${tool}`
      unmocked.set(name, (unmocked.get(name) ?? 0) + 1)
    }
  }
  return {
    servers: [
      ...plan.mocked.map(m => ({
        server: m.dir,
        kind: m.kind,
        tools: Object.entries(m.responders).map(([tool, r]) => ({ tool, responder: r.kind })),
        ...(m.replayPinned > 0 ? { replayPinned: m.replayPinned } : {}),
      })),
      ...plan.withheld.map(s => ({ server: s.key, kind: 'shadow', withheld: true, tools: [] })),
    ],
    warnings: plan.warnings,
    calls: {
      total: calls.length,
      errors: calls.filter(c => c.verdict === 'tool_error').length,
      unmocked: [...unmocked].map(([tool, count]) => ({ tool, count })),
      costUsd: calls.reduce((sum, c) => sum + (c.costUsd ?? 0), 0),
      replay: {
        hits: calls.filter(c => c.replay === 'hit').length,
        misses: calls.filter(c => c.replay === 'miss').length,
      },
    },
  }
}

/** The `--mcp-config` servers of a run: a stand-in per mocked dir, plus the real ones allowed to start. */
export function mcpConfigFor(
  plan: MockPlan,
  standIn: (server: MockServer) => { command: string; args: string[] },
): Record<string, McpServerConfig> {
  const servers: Record<string, McpServerConfig> = {}
  for (const server of plan.real) servers[server.key] = server.config
  for (const server of plan.mocked ?? []) servers[server.key] = { type: 'stdio', ...standIn(server) }
  return servers
}

export type Recording = { file: string; replayDir: string; sha256: string }

/** The terminal notice that lists a suite's new agent-mock recordings. */
export function recordingsNotice(resultsDir: string, recordings: Recording[]): string {
  const n = recordings.length
  return [
    `${n} new agent-mock ${n === 1 ? 'recording' : 'recordings'} under ${join(resultsDir, 'mock-recordings')} (listed in ADOPT.txt there). To replay one on later runs (no model call), copy the file into the .replay/ directory shown after it - the one beside the mock that produced it. Each line carries the sha256 of the file as written; check the copy you take against the hash printed to the terminal (this file sits where the workload could still write):`,
    ...adoptLines(recordings),
  ].join('\n')
}

export function adoptLines(recordings: Recording[]): string[] {
  return recordings.flatMap(r => [`  ${r.file}  sha256=${r.sha256}`, `      -> ${r.replayDir}/`])
}
