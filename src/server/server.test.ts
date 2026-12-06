import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { spawn } from 'child_process'
import { mkdtempSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { SpawnSessionOptions } from './backends/dangerousBackend.js'
import { runConnectHeadless } from './connectHeadless.js'
import {
  createDirectConnectSession,
  deleteDirectConnectSession,
} from './createDirectConnectSession.js'
import { createServerLogger } from './serverLog.js'
import { startServer } from './server.js'
import { SessionManager } from './sessionManager.js'

const TOKEN = 'server-test-token'

// Stands in for `claude -p --input-format stream-json --permission-prompt-tool
// stdio`: a user message triggers a can_use_tool request; the control_response
// produces a result naming the decision and the child's cwd.
const FAKE_CHILD = `
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
let buf = ''
process.stdin.on('data', chunk => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\\n')) !== -1) {
    const msg = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    if (msg.type === 'user') {
      out({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_1' } })
    } else if (msg.type === 'control_response') {
      out({ type: 'result', subtype: 'success', is_error: false, result: msg.response.response.behavior + ' in ' + process.cwd(), stop_reason: 'end_turn', duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, modelUsage: {}, permission_denials: [], uuid: '00000000-0000-4000-8000-000000000003', session_id: 's' })
    }
  }
})
`

type Running = {
  url: string
  manager: SessionManager
  spawns: SpawnSessionOptions[]
  stop: () => Promise<void>
}

let running: Running | undefined
afterEach(async () => {
  await running?.stop()
  running = undefined
})

function start(
  options: { maxSessions?: number; idleTimeoutMs?: number; workspace?: string } = {},
): Running {
  const spawns: SpawnSessionOptions[] = []
  const logs: string[] = []
  const logger = createServerLogger({ write: chunk => logs.push(chunk) })
  const manager = new SessionManager(
    {
      spawn: opts => {
        spawns.push(opts)
        return spawn(process.execPath, ['-e', FAKE_CHILD], {
          cwd: opts.cwd,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      },
    },
    { ...options, logger },
  )
  const server = startServer(
    {
      host: '127.0.0.1',
      port: 0,
      authToken: TOKEN,
      workspace: options.workspace,
    },
    manager,
    logger,
  )
  const result: Running = {
    url: `http://127.0.0.1:${server.port}`,
    manager,
    spawns,
    stop: async () => {
      server.stop(true)
      await manager.destroyAll()
      expect(logs.join('')).not.toContain(TOKEN)
    },
  }
  running = result
  return result
}

function post(url: string, body: unknown, token = TOKEN) {
  return fetch(`${url}/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })
}

async function runHeadless(url: string, cwd: string, allow: boolean) {
  const { config, workDir } = await createDirectConnectSession({
    serverUrl: url,
    authToken: TOKEN,
    cwd,
  })
  const chunks: string[] = []
  const stdout = spyOn(process.stdout, 'write').mockImplementation(((
    chunk: string,
  ) => {
    chunks.push(String(chunk))
    return true
  }) as typeof process.stdout.write)
  try {
    const code = await runConnectHeadless(config, 'hi', 'text', {
      dangerouslySkipPermissions: allow,
    })
    return { code, output: chunks.join(''), workDir, config }
  } finally {
    stdout.mockRestore()
  }
}

const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), 'dc-server-')))

describe('claude server', () => {
  it('rejects requests without the bearer token', async () => {
    const { url, spawns } = start()
    expect((await post(url, { cwd: '/' }, 'wrong')).status).toBe(401)
    const noAuth = await fetch(`${url}/sessions`, { method: 'POST', body: '{}' })
    expect(noAuth.status).toBe(401)
    const ws = await fetch(`${url}/sessions/x/ws`)
    expect(ws.status).toBe(401)
    expect(spawns).toEqual([])
  })

  it('validates the request body', async () => {
    const { url, spawns } = start()
    const badMode = await post(url, { cwd: '/', permission_mode: 'yolo' })
    expect(badMode.status).toBe(400)
    const badCwd = await post(url, { cwd: '/definitely/not/here' })
    expect(badCwd.status).toBe(400)
    expect(await badCwd.text()).toContain('--workspace')
    expect(spawns).toEqual([])
  })

  it('runs a turn end to end, relaying can_use_tool and the client answer', async () => {
    const { url, spawns, manager } = start()
    const dir = tempDir()
    const denied = await runHeadless(url, dir, false)
    expect(denied).toMatchObject({
      code: 0,
      output: `deny in ${dir}\n`,
      workDir: dir,
    })
    const allowed = await runHeadless(url, dir, true)
    expect(allowed.output).toBe(`allow in ${dir}\n`)
    expect(spawns.map(s => s.cwd)).toEqual([dir, dir])
    expect(spawns[0]?.sessionId).toBe(denied.config.sessionId)

    expect(manager.get(allowed.config.sessionId)).toBeDefined()
    await deleteDirectConnectSession(allowed.config)
    expect(manager.get(allowed.config.sessionId)).toBeUndefined()
  })

  it('passes permission_mode through and reuses a session by session_key', async () => {
    const { url, spawns } = start()
    const first = await (
      await post(url, { cwd: '/', permission_mode: 'plan', session_key: 'k' })
    ).json()
    const second = await (await post(url, { cwd: '/', session_key: 'k' })).json()
    expect(second.session_id).toBe(first.session_id)
    expect(first.ws_url).toBe(`${url.replace('http', 'ws')}/sessions/${first.session_id}/ws`)
    expect(spawns).toEqual([
      { sessionId: first.session_id, cwd: '/', permissionMode: 'plan' },
    ])
  })

  it('falls back to --workspace when the client cwd does not exist here', async () => {
    const workspace = tempDir()
    const { url } = start({ workspace })
    const body = await (await post(url, { cwd: '/no/such/dir' })).json()
    expect(body.work_dir).toBe(workspace)
  })

  it('enforces --max-sessions', async () => {
    const { url } = start({ maxSessions: 1 })
    expect((await post(url, { cwd: '/' })).status).toBe(200)
    const second = await post(url, { cwd: '/' })
    expect(second.status).toBe(503)
    expect(await second.text()).toContain('Maximum number of sessions (1)')
  })

  it('allows one attached client per session and deletes sessions', async () => {
    const { url, manager } = start()
    const { session_id: id, ws_url: wsUrl } = await (
      await post(url, { cwd: '/' })
    ).json()
    const ws = new WebSocket(wsUrl, {
      headers: { authorization: `Bearer ${TOKEN}` },
    } as unknown as string[])
    await new Promise(resolve => ws.addEventListener('open', resolve))
    await Bun.sleep(20)
    const busy = await fetch(`${url}/sessions/${id}/ws`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(busy.status).toBe(409)

    const closed = new Promise<number>(resolve =>
      ws.addEventListener('close', event => resolve(event.code)),
    )
    const del = await fetch(`${url}/sessions/${id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(del.status).toBe(204)
    expect(await closed).toBe(1000)
    expect(manager.get(id)).toBeUndefined()
  })

  it('stops detached sessions after the idle timeout', async () => {
    const { url, manager } = start({ idleTimeoutMs: 50 })
    const { session_id: id } = await (await post(url, { cwd: '/' })).json()
    expect(manager.get(id)?.status).toBe('detached')
    for (let i = 0; i < 100 && manager.get(id); i++) await Bun.sleep(20)
    expect(manager.get(id)).toBeUndefined()
  })
})

// Prints a few task events on its first stdin line, then waits.
const TASK_CHILD = `
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
process.stdin.once('data', () => {
  out({ type: 'system', subtype: 'init', permissionMode: 'default', skills: ['s1'] })
  out({ type: 'system', subtype: 'task_started', task_id: 'a1', task_type: 'local_agent' })
  out({ type: 'system', subtype: 'task_progress', task_id: 'a1', summary: 'first' })
  out({ type: 'assistant', message: { id: 'm1', content: [] } })
  out({ type: 'system', subtype: 'task_progress', task_id: 'a1', summary: 'second' })
  out({ type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed' })
  out({ type: 'system', subtype: 'task_started', task_id: 'w1', task_type: 'local_workflow' })
  out({ type: 'system', subtype: 'status', status: null, permissionMode: 'plan' })
})
setInterval(() => {}, 1000)
`

describe('SessionManager task replay', () => {
  async function reattach(replayTasks: boolean) {
    const manager = new SessionManager(
      {
        spawn: opts =>
          spawn(process.execPath, ['-e', TASK_CHILD], {
            cwd: opts.cwd,
            stdio: ['pipe', 'pipe', 'pipe'],
          }),
      },
      { replayTasks },
    )
    const socket = () => {
      const lines: Record<string, unknown>[] = []
      return { lines, send: (data: string) => lines.push(JSON.parse(data)), close: () => {} }
    }
    try {
      const { id } = manager.create({ cwd: '/' })
      const first = socket()
      manager.attach(id, first)
      manager.write(id, '{"type":"user"}\n')
      for (let i = 0; i < 100 && first.lines.length < 8; i++) await Bun.sleep(20)
      expect(first.lines).toHaveLength(8)
      manager.detach(id, first)
      const second = socket()
      manager.attach(id, second)
      return second.lines
    } finally {
      await manager.destroyAll()
    }
  }

  it('replays the init and the task events a reattaching client missed', async () => {
    const lines = await reattach(true)
    // The init first, with the permission mode as it is now.
    expect(lines[0]).toMatchObject({ subtype: 'init', skills: ['s1'], permissionMode: 'plan' })
    expect(lines.slice(1).map(l => [l.task_id, l.subtype, l.summary])).toEqual([
      ['a1', 'task_started', undefined],
      ['a1', 'task_progress', 'second'],
      ['a1', 'task_notification', undefined],
      ['w1', 'task_started', undefined],
    ])
  })

  it('replays nothing unless asked to', async () => {
    expect(await reattach(false)).toEqual([])
  })
})

// Sets, replaces and clears Mod status entries on its first stdin line, then waits.
const STATUS_CHILD = `
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
process.stdin.once('data', () => {
  out({ type: 'system', subtype: 'ui_status', plugin: 'a', text: 'one' })
  out({ type: 'system', subtype: 'ui_status', plugin: 'b', text: 'gone soon' })
  out({ type: 'system', subtype: 'ui_status', plugin: 'a', text: 'two' })
  out({ type: 'system', subtype: 'ui_status', plugin: 'b', text: null })
})
setInterval(() => {}, 1000)
`

describe('SessionManager Mod status replay', () => {
  it('replays each plugin\'s standing status entry to a reattaching client (#933)', async () => {
    const manager = new SessionManager(
      { spawn: opts => spawn(process.execPath, ['-e', STATUS_CHILD], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }) },
      { replayTasks: true },
    )
    const socket = () => {
      const lines: Record<string, unknown>[] = []
      return { lines, send: (data: string) => lines.push(JSON.parse(data)), close: () => {} }
    }
    try {
      const { id } = manager.create({ cwd: '/' })
      const first = socket()
      manager.attach(id, first)
      manager.write(id, '{"type":"user"}\n')
      for (let i = 0; i < 100 && first.lines.length < 4; i++) await Bun.sleep(20)
      expect(first.lines).toHaveLength(4)
      manager.detach(id, first)
      const second = socket()
      manager.attach(id, second)
      expect(second.lines).toEqual([expect.objectContaining({ subtype: 'ui_status', plugin: 'a', text: 'two' })])
    } finally {
      await manager.destroyAll()
    }
  })
})

// A turn that streams part of a reply, waits for a "more" line, then finishes it.
const MIDTURN_CHILD = `
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
const ev = event => out({ type: 'stream_event', event, session_id: 's', parent_tool_use_id: null })
let step = 0
process.stdin.on('data', () => {
  if (step++ === 0) {
    out({ type: 'system', subtype: 'session_state_changed', state: 'running' })
    ev({ type: 'message_start', message: { id: 'm1' } })
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'one ' } })
    out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'sub' } }, session_id: 's', parent_tool_use_id: 'toolu_1' })
    return
  }
  ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'two' } })
  if (step === 3) {
    ev({ type: 'message_stop' })
    out({ type: 'result', subtype: 'success' })
    out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  }
})
setInterval(() => {}, 1000)
`

describe('SessionManager mid-turn replay', () => {
  it('tells a client that attaches mid-turn the turn is running, with the reply streamed so far, once', async () => {
    const manager = new SessionManager(
      { spawn: opts => spawn(process.execPath, ['-e', MIDTURN_CHILD], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }) },
      { replayTasks: true },
    )
    const socket = () => {
      const lines: Record<string, unknown>[] = []
      return { lines, send: (data: string) => lines.push(JSON.parse(data)), close: () => {} }
    }
    const shown = (lines: Record<string, unknown>[]) =>
      lines.map(l => {
        const event = l.event as { type: string; delta?: { text: string }; message?: { id: string } } | undefined
        return l.type === 'stream_event' ? `${event!.type}${event!.delta ? ':' + event!.delta.text : ''}${event!.message ? ':' + event!.message.id : ''}` : `${l.type}:${l.subtype ?? ''}:${l.state ?? ''}`
      })
    try {
      const { id } = manager.create({ cwd: '/' })
      const first = socket()
      manager.attach(id, first)
      manager.write(id, '{"type":"user"}\n')
      for (let i = 0; i < 100 && first.lines.length < 5; i++) await Bun.sleep(20)
      manager.detach(id, first)
      // Streamed while no page was attached: held back, after what the first page already had.
      manager.write(id, '{"type":"user"}\n')
      await Bun.sleep(150)
      const second = socket()
      manager.attach(id, second)
      expect(shown(second.lines)).toEqual([
        'system:session_state_changed:running',
        'message_start:m1',
        'content_block_start',
        'content_block_delta:one ',
        'content_block_delta:two',
      ])
      manager.detach(id, second)
      manager.write(id, '{"type":"user"}\n')
      await Bun.sleep(150)
      // After the turn ended: nothing of it is replayed again, beyond what was held back.
      const third = socket()
      manager.attach(id, third)
      expect(shown(third.lines)).toEqual(['content_block_delta:two', 'message_stop', 'result:success:', 'system:session_state_changed:idle'])
    } finally {
      await manager.destroyAll()
    }
  })
})

// One whole turn on each stdin line: the prompt's echo, a subagent's line, the reply, the result.
const TURN_CHILD = `
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
let turn = 0
process.stdin.on('data', () => {
  const n = ++turn
  out({ type: 'system', subtype: 'session_state_changed', state: 'running' })
  out({ type: 'user', message: { role: 'user', content: 'q' + n }, parent_tool_use_id: null, uuid: 'u' + n, isReplay: true })
  out({ type: 'assistant', message: { id: 'sub' + n, content: [] }, parent_tool_use_id: 'toolu_1', uuid: 's' + n })
  out({ type: 'assistant', message: { id: 'm' + n, content: [] }, parent_tool_use_id: null, uuid: 'a' + n })
  out({ type: 'result', subtype: 'success' })
  out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
})
setInterval(() => {}, 1000)
`

describe('SessionManager finished-turn replay', () => {
  it('gives a client that attaches right after a turn its messages again: the transcript may not have them yet', async () => {
    const manager = new SessionManager(
      { spawn: opts => spawn(process.execPath, ['-e', TURN_CHILD], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }) },
      { replayTasks: true },
    )
    const socket = () => {
      const lines: Record<string, unknown>[] = []
      return { lines, send: (data: string) => lines.push(JSON.parse(data)), close: () => {} }
    }
    const uuids = (lines: Record<string, unknown>[]) => lines.map(l => l.uuid ?? l.type)
    const realNow = Date.now
    try {
      const { id } = manager.create({ cwd: '/' })
      const first = socket()
      manager.attach(id, first)
      manager.write(id, '{"type":"user"}\n')
      for (let i = 0; i < 100 && first.lines.length < 6; i++) await Bun.sleep(20)
      expect(first.lines).toHaveLength(6)
      manager.detach(id, first)
      // A reload: the page reads the transcript, then attaches.
      const second = socket()
      manager.attach(id, second)
      expect(uuids(second.lines)).toEqual(['u1', 'a1'])
      manager.detach(id, second)
      // A turn with no page attached is held back whole, and given once.
      manager.write(id, '{"type":"user"}\n')
      await Bun.sleep(150)
      const third = socket()
      manager.attach(id, third)
      expect(uuids(third.lines)).toEqual(['u1', 'a1', 'system', 'u2', 's2', 'a2', 'result', 'system'])
      manager.detach(id, third)
      // Long after the turn, the transcript has it all.
      Date.now = () => realNow() + 60_000
      const fourth = socket()
      manager.attach(id, fourth)
      expect(fourth.lines).toEqual([])
    } finally {
      Date.now = realNow
      await manager.destroyAll()
    }
  })
})

// Runs the first prompt until told to "flush": the prompts written meanwhile wait, and can be cancelled.
const QUEUE_CHILD = `
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
let held = []
let started = false
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  if (m.type === 'control_request') {
    held = held.filter(h => h.uuid !== m.request.message_uuid)
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { cancelled: true } } })
  } else if (!started) {
    started = true
    out({ type: 'system', subtype: 'session_state_changed', state: 'running' })
    out({ ...m, isReplay: true })
  } else if (m.uuid === 'flush') {
    out({ type: 'result', subtype: 'success' })
    // Run as one prompt: each is echoed, the last with the text of all.
    const all = held.map(h => h.message.content).join('\\n')
    held.forEach((h, i) => out({ ...h, isReplay: true, ...(i === held.length - 1 && { message: { role: 'user', content: all } }) }))
    out({ type: 'result', subtype: 'success' })
    out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  } else held.push(m)
})
`

describe('SessionManager queued prompts', () => {
  it('tells a client that attaches mid-turn which prompts still wait behind the turn', async () => {
    const manager = new SessionManager(
      { spawn: opts => spawn(process.execPath, ['-e', QUEUE_CHILD], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }) },
      { replayTasks: true },
    )
    const socket = () => {
      const lines: Record<string, unknown>[] = []
      return { lines, send: (data: string) => lines.push(JSON.parse(data)), close: () => {} }
    }
    const user = (uuid: string) =>
      JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: uuid }, parent_tool_use_id: null }) + '\n'
    const waiting = (lines: Record<string, unknown>[]) => lines.filter(l => l.isQueued).map(l => l.uuid)
    try {
      const { id } = manager.create({ cwd: '/' })
      const first = socket()
      manager.attach(id, first)
      manager.write(id, user('u1'))
      for (let i = 0; i < 100 && first.lines.length < 2; i++) await Bun.sleep(20)
      manager.write(id, user('u2') + user('u3') + user('u4'))
      manager.write(
        id,
        JSON.stringify({ type: 'control_request', request_id: 'c1', request: { subtype: 'cancel_async_message', message_uuid: 'u3' } }) + '\n',
      )
      for (let i = 0; i < 100 && first.lines.length < 3; i++) await Bun.sleep(20)
      expect(waiting(first.lines)).toEqual([])
      manager.detach(id, first)
      const second = socket()
      manager.attach(id, second)
      // The running prompt was echoed and the cancelled one is gone.
      expect(waiting(second.lines)).toEqual(['u2', 'u4'])
      expect(second.lines.at(-1)).toMatchObject({ type: 'user', message: { content: 'u4' } })
      manager.write(id, user('flush'))
      for (let i = 0; i < 100 && second.lines.length < 8; i++) await Bun.sleep(20)
      manager.detach(id, second)
      const third = socket()
      manager.attach(id, third)
      expect(waiting(third.lines)).toEqual([])
      // Of the prompts run as one, the transcript has the last only: the others' echoes are not given again.
      expect(third.lines.map(l => [l.uuid, (l.message as { content: string }).content])).toEqual([['u1', 'u1'], ['u4', 'u2\nu4']])
    } finally {
      await manager.destroyAll()
    }
  })
})

describe('SessionManager approvals', () => {
  it('replays an unanswered permission request to a reattaching client, once', async () => {
    const manager = new SessionManager({
      spawn: opts => spawn(process.execPath, ['-e', FAKE_CHILD], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    const socket = () => {
      const lines: Record<string, unknown>[] = []
      return { lines, send: (data: string) => lines.push(JSON.parse(data)), close: () => {} }
    }
    const kinds = (lines: Record<string, unknown>[]) => lines.map(l => [l.type, l.request_id])
    try {
      const { id } = manager.create({ cwd: '/' })
      const first = socket()
      manager.attach(id, first)
      manager.write(id, '{"type":"user"}\n')
      for (let i = 0; i < 100 && !first.lines.length; i++) await Bun.sleep(20)
      expect(kinds(first.lines)).toEqual([['control_request', 'perm-1']])
      manager.detach(id, first)
      const second = socket()
      manager.attach(id, second)
      expect(kinds(second.lines)).toEqual([['control_request', 'perm-1']])

      manager.write(id, JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'perm-1', response: { behavior: 'allow' } } }) + '\n')
      for (let i = 0; i < 100 && second.lines.length < 2; i++) await Bun.sleep(20)
      expect(second.lines.at(-1)?.type).toBe('result')
      manager.detach(id, second)
      const third = socket()
      manager.attach(id, third)
      expect(third.lines).toEqual([])
    } finally {
      await manager.destroyAll()
    }
  })
})

describe('SessionManager exit', () => {
  it('closes the socket with the exit code and the last stderr line when the process fails', async () => {
    const child = `process.stderr.write('starting\\n--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons\\n'); process.exit(1)`
    const manager = new SessionManager({
      spawn: opts => spawn(process.execPath, ['-e', child], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    const closes: [number?, string?][] = []
    const { id } = manager.create({ cwd: '/' })
    manager.attach(id, { send: () => {}, close: (code, reason) => closes.push([code, reason]) })
    for (let i = 0; i < 100 && !closes.length; i++) await Bun.sleep(20)
    expect(closes).toEqual([
      [1011, '--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons (exit 1)'],
    ])
  })

  it('fits a long stderr line into a WebSocket close reason', async () => {
    const child = `process.stderr.write('é'.repeat(200) + '\\n'); process.exit(3)`
    const manager = new SessionManager({
      spawn: opts => spawn(process.execPath, ['-e', child], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    const closes: [number?, string?][] = []
    const { id } = manager.create({ cwd: '/' })
    manager.attach(id, { send: () => {}, close: (code, reason) => closes.push([code, reason]) })
    for (let i = 0; i < 100 && !closes.length; i++) await Bun.sleep(20)
    const reason = closes[0]![1]!
    expect(Buffer.byteLength(reason)).toBeLessThanOrEqual(123)
    expect(reason).toEndWith('… (exit 3)')
  })

  it('names the exit code when the process printed nothing', async () => {
    const manager = new SessionManager({
      spawn: opts => spawn(process.execPath, ['-e', 'process.exit(2)'], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    const closes: [number?, string?][] = []
    const { id } = manager.create({ cwd: '/' })
    manager.attach(id, { send: () => {}, close: (code, reason) => closes.push([code, reason]) })
    for (let i = 0; i < 100 && !closes.length; i++) await Bun.sleep(20)
    expect(closes).toEqual([[1011, 'exit 2']])
  })
})

// Answers channel_enable like the engine does.
const CHANNEL_CHILD = `
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  if (m.request?.subtype === 'channel_enable')
    process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } }) + '\\n')
})
`

describe('SessionManager idle timeout with channels', () => {
  it('keeps the session that last turned a channel on, so the bot stays reachable', async () => {
    const manager = new SessionManager(
      { spawn: opts => spawn(process.execPath, ['-e', CHANNEL_CHILD], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }) },
      { idleTimeoutMs: 50 },
    )
    const gone = async (id: string) => {
      for (let i = 0; i < 100 && manager.get(id); i++) await Bun.sleep(20)
      return !manager.get(id)
    }
    try {
      const plain = manager.create({ cwd: '/' })
      const a = manager.create({ cwd: '/', channels: ['plugin:telegram@claude-plugins-official'] })
      expect(await gone(plain.id)).toBe(true)
      expect(manager.get(a.id)).toBeDefined()

      // Enabling a channel in another session moves the bot there.
      const b = manager.create({ cwd: '/' })
      manager.write(b.id, JSON.stringify({ type: 'control_request', request_id: 'ch-1', request: { subtype: 'channel_enable', serverName: 'plugin:telegram:telegram' } }) + '\n')
      expect(await gone(a.id)).toBe(true)
      await Bun.sleep(200)
      expect(manager.get(b.id)).toBeDefined()
    } finally {
      await manager.destroyAll()
    }
  })

  it('keeps a session while its channel_enable is unanswered', async () => {
    // The child answers well after the idle timeout, like a cold engine start.
    const slow = CHANNEL_CHILD.replace('process.stdout.write(', 'setTimeout(() => process.stdout.write(').replace("+ '\\n')", "+ '\\n'), 400)")
    const manager = new SessionManager(
      { spawn: opts => spawn(process.execPath, ['-e', slow], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }) },
      { idleTimeoutMs: 50 },
    )
    try {
      const a = manager.create({ cwd: '/' })
      manager.write(a.id, JSON.stringify({ type: 'control_request', request_id: 'ch-1', request: { subtype: 'channel_enable', serverName: 'plugin:telegram:telegram' } }) + '\n')
      await Bun.sleep(1000)
      expect(manager.get(a.id)).toBeDefined()
    } finally {
      await manager.destroyAll()
    }
  })
})

describe('SessionManager session config (#796)', () => {
  const managerWith = (spawns: SpawnSessionOptions[]) =>
    new SessionManager({
      spawn: opts => {
        spawns.push(opts)
        return spawn(process.execPath, ['-e', CHANNEL_CHILD], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
      },
    })
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(20)
    return check()
  }

  it('lists the channels each session listens on: its --channels, then each channel_enable that succeeded', async () => {
    const manager = managerWith([])
    try {
      const a = manager.create({ cwd: '/', channels: ['plugin:telegram@claude-plugins-official'] })
      const b = manager.create({ cwd: '/' })
      expect(manager.channelHolds().map(h => [h.sessionId, h.channel])).toEqual([[a.id, 'plugin:telegram@claude-plugins-official']])
      manager.write(b.id, JSON.stringify({ type: 'control_request', request_id: 'ch-1', request: { subtype: 'channel_enable', serverName: 'plugin:fakechat:fakechat' } }) + '\n')
      expect(await until(() => manager.channelHolds().length === 2)).toBe(true)
      expect(manager.channelHolds().find(h => h.sessionId === b.id)?.channel).toBe('plugin:fakechat:fakechat')
    } finally {
      await manager.destroyAll()
    }
  })

  it('restarts with a new config\'s --channels and --settings, and keeps them when a restart has none', async () => {
    const spawns: SpawnSessionOptions[] = []
    const manager = managerWith(spawns)
    try {
      const s = manager.create({ cwd: '/', channels: ['plugin:telegram@claude-plugins-official'], settings: '{"disableAllHooks":true}' })
      expect(spawns[0]).toMatchObject({ channels: ['plugin:telegram@claude-plugins-official'], settings: '{"disableAllHooks":true}' })

      expect(manager.restart(s.id, { config: { channels: ['plugin:fakechat@lab'] } })).toBe('restarted')
      expect(await until(() => spawns.length === 2)).toBe(true)
      expect(spawns[1]!.channels).toEqual(['plugin:fakechat@lab'])
      expect(spawns[1]!.settings).toBeUndefined()
      expect(manager.channelHolds().map(h => h.channel)).toEqual(['plugin:fakechat@lab'])

      manager.restart(s.id, { model: 'opus' })
      expect(await until(() => spawns.length === 3)).toBe(true)
      expect(spawns[2]).toMatchObject({ channels: ['plugin:fakechat@lab'], model: 'opus' })
    } finally {
      await manager.destroyAll()
    }
  })

  it('keeps a coordinator\'s prompt flags when a restart does not name them', async () => {
    const spawns: SpawnSessionOptions[] = []
    const manager = managerWith(spawns)
    try {
      const s = manager.create({ cwd: '/', coordinator: { systemPrompt: 'lead', env: { CLAUDE_CODE_COORDINATOR_MODE: '1' } } })
      manager.restart(s.id, { config: { settings: '{"enabledPlugins":{"a@m":false}}' } })
      expect(await until(() => spawns.length === 2)).toBe(true)
      expect(spawns[1]).toMatchObject({ systemPrompt: 'lead', env: { CLAUDE_CODE_COORDINATOR_MODE: '1' }, settings: '{"enabledPlugins":{"a@m":false}}' })
    } finally {
      await manager.destroyAll()
    }
  })
})
