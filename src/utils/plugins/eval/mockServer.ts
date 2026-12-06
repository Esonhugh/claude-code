/**
 * The stand-in MCP server for `claude plugin eval` mocks, started by the eval
 * child as `<claude> --eval-mock-server <config> <token>`. It answers each
 * call from a canned `<tool>.md`, a pinned replay or a model, and logs every
 * call to the run's mock-calls.jsonl for the harness to count and to stop the
 * run when a call breaks `expect:` or the agent answers ABORT.
 */

import { appendFileSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'path'
import { type CallToolResult, type ListToolsResult, Server } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { errorMessage } from '../../errors.js'
import {
  agentCallTurn,
  agentSystemPrompt,
  expectViolation,
  type MockCall,
  parseCallLog,
  renderFixed,
  replayKey,
  type StandInConfig,
} from './mocks.js'

type Answer = Pick<MockCall, 'verdict' | 'output' | 'replay' | 'key' | 'costUsd' | 'reason'>

/** Answers one call; exported for tests, which pass their own model call. */
export async function answerCall(
  config: StandInConfig,
  tool: string,
  input: unknown,
  ask: (system: string, history: MockCall[], turn: string) => Promise<{ text: string; costUsd: number }>,
): Promise<Answer> {
  const responder = config.responders[tool]
  if (!responder) return { verdict: 'tool_error', output: `No such tool available: ${tool}` }
  const violation = responder.expect ? expectViolation(responder.expect, input) : undefined
  if (violation) {
    const reason = `the model's call violates expect: ${violation}`
    return { verdict: 'abort', output: `aborted: ${reason}`, reason }
  }
  if (responder.kind === 'fixed') {
    return { verdict: responder.error ? 'tool_error' : 'ok', output: renderFixed(responder.body, input) }
  }
  const key = replayKey(config.server, tool, input)
  const pinned = await readFile(join(config.replayDir, `${tool}-${key}.json`), 'utf8').catch(() => undefined)
  if (pinned !== undefined) {
    const saved = JSON.parse(pinned) as { output: string; verdict: Answer['verdict'] }
    return { verdict: saved.verdict, output: saved.output, replay: 'hit', key }
  }
  const log = parseCallLog(readFileSync(config.callLogPath, 'utf8'), config.nonce)
  const asked = log.filter(c => c.responder === 'agent' && c.replay === 'miss').length
  if (!config.agent || asked >= config.agent.budget) {
    return { verdict: 'budget', output: 'ERROR: the mock budget for this run is spent', replay: 'miss', key }
  }
  const history = log.filter(c => c.server === config.server && c.responder === 'agent' && c.verdict !== 'abort')
  const { text, costUsd } = await ask(
    agentSystemPrompt(config.server, responder.prompt, responder.abortWhen),
    history,
    agentCallTurn(tool, input),
  )
  const reply = text.trim()
  if (reply.startsWith('ABORT:')) {
    return { verdict: 'abort', output: reply, reason: reply.slice('ABORT:'.length).trim(), replay: 'miss', key, costUsd }
  }
  if (reply.startsWith('ERROR:')) {
    return { verdict: 'tool_error', output: reply.slice('ERROR:'.length).trim(), replay: 'miss', key, costUsd }
  }
  return { verdict: 'ok', output: reply, replay: 'miss', key, costUsd }
}

async function askModel(model: string, system: string, history: MockCall[], turn: string) {
  const { sideQuery } = await import('../../sideQuery.js')
  const { calculateUSDCost } = await import('../../modelCost.js')
  const reply = await sideQuery({
    model,
    system,
    skipSystemPromptPrefix: true,
    messages: [
      ...history.flatMap(c => [
        { role: 'user' as const, content: agentCallTurn(c.tool, c.input) },
        { role: 'assistant' as const, content: c.verdict === 'tool_error' ? `ERROR: ${c.output}` : c.output || '(empty)' },
      ]),
      { role: 'user', content: turn },
    ],
    max_tokens: 4096,
    thinking: false,
    querySource: 'plugin_eval_mock',
  })
  const text = reply.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
  return { text, costUsd: calculateUSDCost(model, reply.usage as Parameters<typeof calculateUSDCost>[1]) }
}

export async function runEvalMockServer(configPath: string, token: string): Promise<void> {
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as StandInConfig
  // The child passes the token it was given; a config from another run is refused.
  if (config.token !== token) {
    process.stderr.write('eval mock server: token does not match its config\n')
    process.exit(1)
  }
  if (config.agent) {
    const { enableConfigs } = await import('../../config.js')
    enableConfigs()
  }
  const server = new Server({ name: config.server, version: MACRO.VERSION }, { capabilities: { tools: {} } })
  server.setRequestHandler('tools/list', async () => ({ tools: config.tools as ListToolsResult['tools'] }))
  let seq = 0
  server.setRequestHandler('tools/call', async ({ params: { name, arguments: input } }): Promise<CallToolResult> => {
    const started = Date.now()
    let answer: Answer
    try {
      answer = await answerCall(config, name, input ?? {}, (system, history, turn) =>
        askModel(config.agent!.model, system, history, turn),
      )
    } catch (error) {
      answer = { verdict: 'tool_error', output: `mock failed: ${errorMessage(error)}` }
    }
    const responder = config.responders[name]?.kind ?? 'fixed'
    const entry: MockCall = {
      nonce: config.nonce,
      seq: seq++,
      server: config.server,
      tool: name,
      responder,
      input: input ?? {},
      ...answer,
      ms: Date.now() - started,
    }
    appendFileSync(config.callLogPath, `${JSON.stringify(entry)}\n`)
    return {
      content: [{ type: 'text', text: answer.output }],
      ...(answer.verdict === 'ok' ? {} : { isError: true }),
    }
  })
  process.stdin.on('end', () => process.exit(0))
  appendFileSync(config.callLogPath, `${JSON.stringify({ ready: config.nonce, server: config.server })}\n`)
  await server.connect(new StdioServerTransport())
}
