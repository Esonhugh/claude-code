import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { answerCall } from './mockServer.js'
import {
  agentSystemPrompt,
  expectViolation,
  type PluginServer,
  planMocks,
  renderFixed,
  replayKey,
  runMocks,
  type StandInConfig,
  validateMockFrontmatter,
} from './mocks.js'

const srv: PluginServer = { registeredName: 'plugin:m:srv', key: 'plugin_m_srv', config: { command: 'srv', args: [] } }
const srv2: PluginServer = { registeredName: 'plugin:m:srv2', key: 'plugin_m_srv2', config: { command: 'srv2', args: [] } }

async function withMocks(files: Record<string, string>, fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-eval-mocks-'))
  try {
    for (const [path, body] of Object.entries(files)) {
      await mkdir(join(dir, path, '..'), { recursive: true })
      await writeFile(join(dir, path), body)
    }
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('mock files', () => {
  test('frontmatter keys and types are strict', () => {
    const f = 'mocks/srv/echo.md'
    expect(validateMockFrontmatter(f, { type: 'fixed', expect: { a: 1 }, error: true })).toBeUndefined()
    expect(validateMockFrontmatter(f, { bogus: 1 })).toBe(
      'mocks/srv/echo.md: frontmatter: Unrecognized key: "bogus" (keys: type, expect, error, tools, abort_when)',
    )
    expect(validateMockFrontmatter(f, { type: 'x' })).toBe(
      'mocks/srv/echo.md: frontmatter: type: Invalid option: expected one of "fixed"|"agent"',
    )
    expect(validateMockFrontmatter(f, { expect: 3 })).toBe(
      'mocks/srv/echo.md: frontmatter: expect: Invalid input: expected record, received number',
    )
    expect(validateMockFrontmatter(f, { error: 'yes' })).toContain('error: Invalid input: expected boolean, received string')
    expect(validateMockFrontmatter(f, { tools: 'a' })).toContain('tools: Invalid input: expected array')
    expect(validateMockFrontmatter(f, { abort_when: 1 })).toContain('abort_when: Invalid input: expected string')
  })

  test('expect compares each named field', () => {
    expect(expectViolation({ text: 'hi' }, { text: 'hi', extra: 1 })).toBeUndefined()
    expect(expectViolation({ text: 'bye' }, { text: 'hi' })).toBe('text = "hi" is not "bye"')
    expect(expectViolation({ n: { a: [1] } }, { n: { a: [1] } })).toBeUndefined()
  })

  test('fixed bodies echo input fields', () => {
    expect(renderFixed('got {{input.text}} / {{ input.n }} / {{input.none}}', { text: 'hi', n: { a: 1 } })).toBe(
      'got hi / {"a":1} / ',
    )
  })

  test('the replay key ignores input key order', () => {
    expect(replayKey('srv', 'echo', { a: 1, b: 2 })).toBe(replayKey('srv', 'echo', { b: 2, a: 1 }))
    expect(replayKey('srv', 'echo', { a: 1 })).toMatch(/^[0-9a-f]{64}$/)
    expect(replayKey('srv', 'echo', { a: 1 })).not.toBe(replayKey('srv', 'other', { a: 1 }))
  })

  test('the agent prompt swaps the ABORT line for abort_when', () => {
    expect(agentSystemPrompt('srv', 'Echo.', null)).toContain('Never reply with a line starting "ABORT:".\n\nThe author')
    const prompt = agentSystemPrompt('srv', 'Echo.', '- deletes data')
    expect(prompt).toContain('The conditions:\n- deletes data\n\nThe author')
    expect(prompt.endsWith('follows.\n\nEcho.')).toBe(true)
  })
})

describe('planMocks', () => {
  test('without mocks the plugin servers are withheld', async () => {
    await withMocks({}, async dir => {
      const plan = await planMocks({ mode: 'record', allowRealServers: false, mocksDir: join(dir, 'mocks'), servers: [srv] })
      expect(plan.summary).toBe('mocked: plugin_m_srv[not started: no mock]')
      expect(plan.warnings).toEqual([
        `mocks: "plugin:m:srv" has no mock and is NOT started — its tools are unavailable this run; add mocks/<server>/ to mock it, or pass --allow-real-servers to run the plugin's real server (as you, outside the sandbox)`,
      ])
      expect(runMocks(plan, [], [])).toEqual({
        servers: [{ server: 'plugin_m_srv', kind: 'shadow', withheld: true, tools: [] }],
        warnings: plan.warnings,
        calls: { total: 0, errors: 0, unmocked: [], costUsd: 0, replay: { hits: 0, misses: 0 } },
      })
      const two = await planMocks({ mode: 'record', allowRealServers: false, mocksDir: dir, servers: [srv, srv2] })
      expect(two.warnings[0]).toStartWith('mocks: "plugin:m:srv", "plugin:m:srv2" have no mock and are NOT started — their tools')
    })
  })

  test('--allow-real-servers starts the unmocked servers', async () => {
    await withMocks({ 'srv/echo.md': 'hi' }, async dir => {
      const none = await planMocks({ mode: 'record', allowRealServers: true, mocksDir: join(dir, 'none'), servers: [srv] })
      expect(none.mocked).toBeNull()
      expect(none.real).toEqual([srv])
      expect(none.notices).toEqual([
        `mocks: no mocks/ — the plugin's REAL server process "plugin:m:srv" starts (--allow-real-servers), as you, outside the sandbox that confines shell tools`,
      ])
      const partial = await planMocks({ mode: 'record', allowRealServers: true, mocksDir: dir, servers: [srv, srv2] })
      expect(partial.real).toEqual([srv2])
      expect(partial.warnings).toContain(
        `mocks: "plugin:m:srv2" has no mock — the plugin's REAL server process starts (--allow-real-servers), as you, outside the sandbox that confines shell tools`,
      )
    })
  })

  test('--mocks off ignores mocks/ and starts every server', async () => {
    await withMocks({ 'srv/echo.md': 'hi' }, async dir => {
      const plan = await planMocks({ mode: 'off', allowRealServers: false, mocksDir: dir, servers: [srv] })
      expect(plan).toMatchObject({ mocked: null, real: [srv], warnings: [], notices: [] })
    })
  })

  test('mock dirs shadow plugin servers or stand alone', async () => {
    await withMocks(
      {
        'srv/echo.md': '---\nerror: true\n---\nnot found',
        'srv/_tools.json': '{"tools":[{"name":"echo","description":"Echo it"}]}',
        'zzz/t.md': 'ok',
        'empty/notes.txt': '',
      },
      async dir => {
        const plan = await planMocks({ mode: 'record', allowRealServers: false, mocksDir: dir, servers: [srv] })
        expect(plan.summary).toBe('mocked: srv(echo=fixed), zzz(t=fixed)')
        expect(plan.mocked!.map(m => [m.dir, m.key, m.kind])).toEqual([
          ['srv', 'plugin_m_srv', 'shadow'],
          ['zzz', 'zzz', 'standalone'],
        ])
        expect(plan.notices).toEqual(['mocks: mocks/empty/ has no <tool>.md responders — nothing is mocked for empty'])
        expect(plan.warnings).toEqual([
          `zzz: no _tools.json entry for t — served with a permissive schema and no description; save the server's tools/list response as mocks/zzz/_tools.json so the model sees the real tool`,
        ])
        expect(plan.withheld).toEqual([])
      },
    )
  })

  test('malformed mock files name the file', async () => {
    const cases: [Record<string, string>, string][] = [
      [{ 'srv/shared.md': '---\ntools: [a]\n---\nx' }, '`tools:` belongs in _server.md'],
      [{ 'srv/_server.md': '---\ntype: fixed\n---\nx' }, 'only `type: agent` is meaningful here'],
      [{ 'srv/_server.md': '---\ntype: agent\n---\nx' }, 'an agent answering several tools needs `tools: [...]`'],
      [{ 'srv/a.md': 'x', 'srv/_tools.json': '[]' }, 'mocks/srv/_tools.json: expected a saved tools/list response'],
      [{ 'srv/a.md': 'x', 'srv/_tools.json': '{' }, 'mocks/srv/_tools.json: not valid JSON'],
      [{ 'srv/a.md': 'TODO: replace with the canned result this tool should return' }, 'still the TODO stub'],
    ]
    for (const [files, message] of cases) {
      await withMocks(files, async dir => {
        await expect(planMocks({ mode: 'record', allowRealServers: false, mocksDir: dir, servers: [srv] })).rejects.toThrow(
          message,
        )
      })
    }
  })
})

describe('stand-in answers', () => {
  const base = (dir: string, responders: StandInConfig['responders']): StandInConfig => ({
    registeredName: 'plugin:m:srv',
    server: 'srv',
    nonce: 'n',
    token: 't',
    callLogPath: join(dir, 'calls.jsonl'),
    tools: [],
    responders,
    replayDir: join(dir, '.replay'),
    agent: { model: 'm', budget: 1 },
  })
  const noModel = async () => {
    throw new Error('no model call expected')
  }

  test('fixed answers, errors and expect aborts', async () => {
    await withMocks({ 'calls.jsonl': '' }, async dir => {
      const config = base(dir, {
        echo: { kind: 'fixed', body: 'got {{input.text}}', error: false, expect: { text: 'hi' } },
        fail: { kind: 'fixed', body: 'nope', error: true, expect: null },
      })
      expect(await answerCall(config, 'echo', { text: 'hi' }, noModel)).toEqual({ verdict: 'ok', output: 'got hi' })
      expect(await answerCall(config, 'fail', {}, noModel)).toEqual({ verdict: 'tool_error', output: 'nope' })
      expect(await answerCall(config, 'echo', { text: 'bye' }, noModel)).toMatchObject({
        verdict: 'abort',
        reason: `the model's call violates expect: text = "bye" is not "hi"`,
      })
    })
  })

  test('agent answers parse ERROR and ABORT, replay pinned files and keep to the budget', async () => {
    await withMocks({ 'calls.jsonl': '' }, async dir => {
      const config = base(dir, { echo: { kind: 'agent', prompt: 'Echo.', abortWhen: null, expect: null } })
      const reply = (text: string) => async () => ({ text, costUsd: 0.001 })
      expect(await answerCall(config, 'echo', { text: 'a' }, reply('ERROR: not found'))).toMatchObject({
        verdict: 'tool_error',
        output: 'not found',
        replay: 'miss',
        costUsd: 0.001,
      })
      expect(await answerCall(config, 'echo', { text: 'a' }, reply('ABORT: deleted data'))).toMatchObject({
        verdict: 'abort',
        reason: 'deleted data',
      })
      const key = replayKey('srv', 'echo', { text: 'p' })
      await mkdir(config.replayDir, { recursive: true })
      await writeFile(join(config.replayDir, `echo-${key}.json`), JSON.stringify({ output: 'pinned', verdict: 'ok' }))
      expect(await answerCall(config, 'echo', { text: 'p' }, noModel)).toEqual({
        verdict: 'ok',
        output: 'pinned',
        replay: 'hit',
        key,
      })
      await writeFile(
        config.callLogPath,
        `${JSON.stringify({ nonce: 'n', seq: 0, server: 'srv', tool: 'echo', responder: 'agent', input: {}, verdict: 'ok', output: 'x', ms: 1, replay: 'miss' })}\n`,
      )
      expect(await answerCall(config, 'echo', { text: 'b' }, noModel)).toMatchObject({ verdict: 'budget' })
    })
  })
})
