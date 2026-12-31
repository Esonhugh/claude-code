import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { spawn, type ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { homedir, hostname, networkInterfaces, tmpdir } from 'os'
import { delimiter, join } from 'path'
import sharp from 'sharp'
import type { SpawnSessionOptions } from '../server/backends/dangerousBackend.js'
import { createServerLogger } from '../server/serverLog.js'
import { SessionManager } from '../server/sessionManager.js'
import { getGlobalConfig, saveGlobalConfig } from '../utils/config.js'
import { sanitizePath } from '../utils/sessionStoragePortable.js'
import type { AccountBackend } from './account.js'
import { COOKIE_NAME, signCookie } from './auth.js'
import { addressKind } from './network.js'
import { projectTreeSupported, webWorkspaceOptions } from './projectTree.js'
import { STDIO_FRAME_PREFIX, STDIO_HOST } from './stdioTransport.js'
import {
  cliWebTheme,
  contentSecurityPolicy,
  decodeWebManifest,
  normalizeProjectDir,
  openLocal,
  parsePreviewOrigin,
  startWebServer,
  type WebAsset,
  type WebServerConfig,
} from './webServer.js'

;(globalThis as unknown as { MACRO: { VERSION: string } }).MACRO = { VERSION: '9.9.9-test' }

const TOKEN = 'web-test-token'

// Stands in for `claude -p` stream-json: a user message is answered with a
// result naming the text and the child's cwd. With session state events on,
// the turn is bracketed by running/idle, and a "hold" turn never ends.
// "dispatch" starts worker a1 and finishes it; "ask" leaves a1's permission request open; "start" starts worker a2,
// which is killed with the child, as `claude -p` does; control requests succeed,
// and a message to a task is queued (one starting with RESUME resumes it, one
// starting with INJECT goes to a teammate's next turn and names its transcript).
const FAKE_CHILD = `
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
const states = !!process.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS
const state = s => states && out({ type: 'system', subtype: 'session_state_changed', state: s })
let buf = ''
let worker
process.on('SIGTERM', () => {
  if (worker) out({ type: 'system', subtype: 'task_notification', task_id: worker, status: 'killed' })
  process.exit(0)
})
process.stdin.on('data', chunk => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\\n')) !== -1) {
    const msg = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    if (msg.type === 'control_request') {
      const delivery = msg.request.text?.startsWith('RESUME') ? 'resumed' : msg.request.text?.startsWith('INJECT') ? 'injected' : 'queued'
      const response = msg.request.subtype === 'send_task_message' ? { delivery, ...(delivery === 'injected' && { agent_id: 'tm1-transcript' }) } : {}
      out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } })
    }
    if (msg.type === 'user') {
      const text = msg.message.content[0].text
      state('running')
      if (text === 'hold') continue
      if (text === 'start') {
        worker = 'a2'
        out({ type: 'system', subtype: 'task_started', task_id: 'a2', description: 'Worker two', prompt: 'go on', task_type: 'local_agent', spawn_depth: 1 })
      }
      if (text === 'ask') {
        out({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, agent_id: 'a1' } })
      }
      if (text === 'dispatch') {
        out({ type: 'system', subtype: 'task_started', task_id: 'a1', description: 'Worker one', prompt: 'do it', task_type: 'local_agent', spawn_depth: 1 })
        out({ type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed', summary: 'done it', usage: { total_tokens: 1500, tool_uses: 1, duration_ms: 2000 } })
      }
      out({ type: 'result', subtype: 'success', is_error: false, result: text + ' in ' + process.cwd() })
      state('idle')
    }
  }
})
`

const assets = new Map<string, WebAsset>([
  ['/index.html', { type: 'text/html; charset=utf-8', body: '<p>app</p>' }],
  ['/assets/app.js', { type: 'text/javascript', body: 'void 0' }],
  ['/favicon.svg', { type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }],
])

type Running = {
  base: string
  origin: string
  workspace: string
  uploads: string
  configDir: string
  /** What each child was spawned with. */
  spawned: SpawnSessionOptions[]
  manager: SessionManager
  stop: () => Promise<void>
}

const running: Running[] = []

const PROVIDER_ENV_KEYS = [
  'CLAUDE_CODE_USE_GEMINI',
  'CLAUDE_CODE_USE_OPENAI',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
] as const
const savedProviderEnv = new Map<string, string | undefined>()

beforeEach(() => {
  for (const key of PROVIDER_ENV_KEYS) {
    savedProviderEnv.set(key, process.env[key])
    delete process.env[key]
  }
})

afterEach(async () => {
  await Promise.all(running.splice(0).map(r => r.stop()))
  for (const [key, val] of savedProviderEnv) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
})

function start(overrides: Partial<WebServerConfig> = {}, spawnFixture?: (options: SpawnSessionOptions) => ChildProcess): Running {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'web-ws-')))
  const configDir = realpathSync(mkdtempSync(join(tmpdir(), 'web-cfg-')))
  const uploads = join(configDir, 'web', 'uploads')
  const spawned: SpawnSessionOptions[] = []
  const manager = new SessionManager({
    spawn: (options: SpawnSessionOptions) => {
      spawned.push(options)
      return spawnFixture?.(options) ?? spawn(process.execPath, ['-e', FAKE_CHILD], {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    },
  })
  const server = startWebServer(
    {
      host: '127.0.0.1',
      port: 0,
      token: TOKEN,
      cookieKey: Buffer.alloc(32, 1),
      workspace,
      uploadsDir: uploads,
      configDir,
      uploadLimits: { fileBytes: 1000, sessionBytes: 1500 },
      ...overrides,
    },
    manager,
    assets,
    createServerLogger({ write: () => {} }),
  )
  const origin = `${overrides.tls ? 'https' : 'http'}://127.0.0.1:${server.port}`
  const r: Running = {
    base: origin,
    origin,
    workspace,
    uploads,
    configDir,
    spawned,
    manager,
    stop: async () => {
      server.stop(true)
      await manager.destroyAll()
    },
  }
  running.push(r)
  return r
}

async function signIn(r: Running): Promise<string> {
  const res = await fetch(`${r.base}/?token=${TOKEN}`, { redirect: 'manual' })
  expect(res.status).toBe(302)
  expect(res.headers.get('location')).toBe('/')
  const cookie = res.headers.get('set-cookie') ?? ''
  expect(cookie).toContain('HttpOnly')
  expect(cookie).toContain('SameSite=Strict')
  return cookie.split(';')[0]!
}

describe('claude web server', () => {
  it('serves only an authenticated fixed-path icon and retains the built-in favicon', async () => {
    const r = start()
    const path = join(r.configDir, 'web', 'icon.png')
    mkdirSync(join(r.configDir, 'web'))
    writeFileSync(path, await solidPng(1024, 256, '#ff0000'))
    expect((await fetch(`${r.base}/api/brand-icon.png?mode=desktop`)).status).toBe(401)
    const cookie = await signIn(r)
    const headers = { cookie }
    const info = await (await fetch(`${r.base}/api/info?mode=desktop`, { headers })).json()
    expect(info.brand_icon).toMatch(/^\/api\/brand-icon\.png\?v=[0-9a-f]+$/)
    const icon = await fetch(`${r.base}${info.brand_icon}`, { headers })
    expect(icon.headers.get('content-type')).toBe('image/png')
    expect(icon.headers.get('cache-control')).toBe('no-store')
    expect(icon.headers.get('x-content-type-options')).toBe('nosniff')
    expect(icon.headers.get('cross-origin-resource-policy')).toBe('same-origin')
    const data = Buffer.from(await icon.arrayBuffer())
    await expectSquareIcon(data, 128, [255, 0, 0, 255], true)
    const head = await fetch(`${r.base}${info.brand_icon}`, { method: 'HEAD', headers })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('image/png')
    expect(await head.text()).toBe('')
    // The icon is stable for the process lifetime, and no query selects a different file.
    writeFileSync(path, await solidPng(22, 22, '#00ff00'))
    const repeat = await fetch(`${r.base}/api/brand-icon.png?path=../desktop/icon.png`, { headers })
    expect(Buffer.from(await repeat.arrayBuffer())).toEqual(data)
    expect((await fetch(`${r.base}${info.brand_icon}`, { headers: { ...headers, origin: 'https://example.invalid' } })).status).toBe(403)
    const fallback = await fetch(`${r.base}/favicon.svg`, { headers })
    expect(fallback.headers.get('content-type')).toBe('image/svg+xml')
    expect(await fallback.text()).toContain('<svg')
  })

  for (const variant of ['missing', 'HTML masquerading as PNG', 'truncated PNG', 'oversized file', 'oversized edge', 'directory', 'linked file', 'linked directory', 'hard-linked file']) {
    it(`keeps the default brand icon for ${variant}`, async () => {
      const r = start()
      const dir = join(r.configDir, 'web')
      const path = join(dir, 'icon.png')
      if (variant !== 'linked directory') mkdirSync(dir)
      if (variant === 'HTML masquerading as PNG') writeFileSync(path, '<html><script></script></html>')
      if (variant === 'truncated PNG') writeFileSync(path, (await solidPng(10, 10, '#ff0000')).subarray(0, 35))
      if (variant === 'oversized file') {
        const bytes = Buffer.alloc(1024 * 1024 + 1)
        const png = await solidPng(10, 10, '#ff0000')
        png.copy(bytes)
        writeFileSync(path, bytes)
      }
      if (variant === 'oversized edge') writeFileSync(path, await solidPng(1025, 2, '#ff0000'))
      if (variant === 'directory') mkdirSync(path)
      if (variant === 'linked file' || variant === 'linked directory' || variant === 'hard-linked file') {
        const target = join(r.workspace, 'icon.png')
        writeFileSync(target, await solidPng(10, 10, '#ff0000'))
        if (variant === 'linked file') symlinkSync(target, path)
        else if (variant === 'hard-linked file') linkSync(target, path)
        else symlinkSync(r.workspace, dir, 'junction')
      }
      const headers = { cookie: await signIn(r) }
      const info = await (await fetch(`${r.base}/api/info`, { headers })).json()
      expect(info.brand_icon).toBeUndefined()
      expect((await fetch(`${r.base}/api/brand-icon.png`, { headers })).status).toBe(404)
      expect((await fetch(`${r.base}/favicon.svg`, { headers })).headers.get('content-type')).toBe('image/svg+xml')
    })
  }

  it('serves the page only after the token is exchanged for a cookie', async () => {
    const r = start()
    const anonymous = await fetch(`${r.base}/`)
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('content-security-policy')).toContain(
      "script-src 'self'",
    )
    expect((await fetch(`${r.base}/?token=wrong`)).status).toBe(401)

    const cookie = await signIn(r)
    const page = await fetch(`${r.base}/`, { headers: { cookie } })
    expect(page.status).toBe(200)
    expect(await page.text()).toBe('<p>app</p>')
    expect(page.headers.get('x-content-type-options')).toBe('nosniff')
    const js = await fetch(`${r.base}/assets/app.js`, { headers: { cookie } })
    expect(js.headers.get('content-type')).toBe('text/javascript')
    // Client-side routes fall back to the app shell.
    const route = await fetch(`${r.base}/sessions/x`, { headers: { cookie } })
    expect(await route.text()).toBe('<p>app</p>')
  })

  it('rejects a foreign Host even with a valid token', async () => {
    const r = start()
    const res = await fetch(`${r.base}/?token=${TOKEN}`, {
      redirect: 'manual',
      headers: { host: 'attacker.example' },
    })
    expect(res.status).toBe(403)
  })

  it('guards the API with cookie and same-origin checks', async () => {
    const r = start()
    const cookie = await signIn(r)
    const post = (headers: Record<string, string>) =>
      fetch(`${r.base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: '{}',
      })
    expect((await post({ origin: r.origin })).status).toBe(401)
    expect((await post({ cookie })).status).toBe(403)
    expect(
      (await post({ cookie, origin: 'http://attacker.example' })).status,
    ).toBe(403)
    expect(
      (
        await post({
          cookie,
          origin: r.origin,
          'sec-fetch-site': 'cross-site',
        })
      ).status,
    ).toBe(403)
    const bad = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers: { cookie, origin: r.origin },
      body: JSON.stringify({ cwd: 'relative/dir' }),
    })
    expect(bad.status).toBe(400)
  })

  it('creates a session in the workspace and relays stream-json over the socket', async () => {
    const r = start()
    const cookie = await signIn(r)
    const created = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers: { cookie, origin: r.origin },
      body: '{}',
    })
    expect(created.status).toBe(200)
    const { session_id: id, work_dir: workDir } = (await created.json()) as {
      session_id: string
      work_dir: string
    }
    expect(workDir).toBe(r.workspace)

    const wsUrl = `${r.base.replace('http', 'ws')}/api/sessions/${id}/ws`
    const rejected = new WebSocket(wsUrl, {
      headers: { cookie, origin: 'http://attacker.example' },
    } as unknown as string[])
    const rejectedClose = await new Promise<boolean>(resolve => {
      rejected.onopen = () => resolve(false)
      rejected.onerror = () => resolve(true)
      rejected.onclose = () => resolve(true)
    })
    expect(rejectedClose).toBe(true)

    const ws = new WebSocket(wsUrl, {
      headers: { cookie, origin: r.origin },
    } as unknown as string[])
    const line = await new Promise<string>((resolve, reject) => {
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            type: 'user',
            message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
          }) + '\n',
        )
      ws.onmessage = e => resolve(String(e.data))
      ws.onerror = () => reject(new Error('socket error'))
    })
    expect(JSON.parse(line)).toMatchObject({
      type: 'result',
      result: `hi in ${r.workspace}`,
    })

    const second = new WebSocket(wsUrl, {
      headers: { cookie, origin: r.origin },
    } as unknown as string[])
    const secondOpened = await new Promise<boolean>(resolve => {
      second.onopen = () => resolve(true)
      second.onerror = () => resolve(false)
      second.onclose = () => resolve(false)
    })
    expect(secondOpened).toBe(false)
    ws.close()

    const deleted = await fetch(`${r.base}/api/sessions/${id}`, {
      method: 'DELETE',
      headers: { cookie, origin: r.origin },
    })
    expect(deleted.status).toBe(204)
  })

  it('validates history ids and rename bodies', async () => {
    const r = start()
    const cookie = await signIn(r)
    const bad = await fetch(`${r.base}/api/history/..%2F..%2Fetc/messages`, {
      headers: { cookie },
    })
    expect(bad.status).toBe(400)
    const missing = await fetch(
      `${r.base}/api/history/99999999-2222-4333-8444-555555555555/messages`,
      { headers: { cookie } },
    )
    expect(missing.status).toBe(404)
    const issuers = `${r.base}/api/history/99999999-2222-4333-8444-555555555555/agent-issuers`
    expect((await fetch(`${issuers}?tool_use_id=..%2Fx`, { headers: { cookie } })).status).toBe(400)
    expect(await (await fetch(`${issuers}?tool_use_id=toolu_1`, { headers: { cookie } })).json()).toEqual({})
    const rename = await fetch(
      `${r.base}/api/history/99999999-2222-4333-8444-555555555555`,
      {
        method: 'PATCH',
        headers: { cookie, origin: r.origin },
        body: JSON.stringify({ title: '   ' }),
      },
    )
    expect(rename.status).toBe(400)
    const resume = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers: { cookie, origin: r.origin },
      body: JSON.stringify({ resume: '--help' }),
    })
    expect(resume.status).toBe(400)
    // A resumed session keeps the model and effort the page showed (#1083).
    const post = (body: unknown) =>
      fetch(`${r.base}/api/sessions`, { method: 'POST', headers: { cookie, origin: r.origin }, body: JSON.stringify(body) })
    expect((await post({ resume: '99999999-2222-4333-8444-666666666666', effort: '--max' })).status).toBe(400)
    expect((await post({ resume: '99999999-2222-4333-8444-666666666666', model: 'gpt-5.6-terra', effort: 'high' })).status).toBe(200)
    expect(r.spawned.at(-1)).toMatchObject({ resume: true, model: 'gpt-5.6-terra', effort: 'high' })
    // A gateway's ids may hold spaces and any script; a flag, edge whitespace or a control character may not.
    expect((await post({ resume: '99999999-2222-4333-8444-777777777777', model: 'Fable 5.2 尝鲜' })).status).toBe(200)
    expect(r.spawned.at(-1)).toMatchObject({ resume: true, model: 'Fable 5.2 尝鲜' })
    for (const model of ['', '--model', ' Opus 5.5', 'Opus 5.5 ', 'Opus\n5.5', 'Opus\u200b5.5', 'x'.repeat(129)]) {
      expect((await post({ resume: '99999999-2222-4333-8444-888888888888', model })).status).toBe(400)
    }
    // The page starts in the CLI's theme until one is picked there.
    const cliTheme = getGlobalConfig().theme
    saveGlobalConfig(c => ({ ...c, theme: 'light-daltonized' }))
    const info = await fetch(`${r.base}/api/info`, { headers: { cookie } })
    saveGlobalConfig(c => ({ ...c, theme: cliTheme }))
    expect(await info.json()).toEqual({
      workspace: r.workspace,
      preview_origins: [],
      temp_root: join(r.configDir, 'web', 'temp'),
      home: homedir(),
      local: true,
      workspace_tree: projectTreeSupported(),
      version: '9.9.9-test',
      theme: 'light',
      prefers_reduced_motion: false,
    })
    const models = (await (await fetch(`${r.base}/api/models`, { headers: { cookie } })).json()) as {
      models: { value: string }[]
      model: string
    }
    expect(models.models.map(m => m.value)).toContain('default')
    expect(typeof models.model).toBe('string')
    // `model` follows the saved setting as it changes (#946).
    const prior = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = r.configDir
    try {
      const saved = async (model: string) => {
        writeFileSync(join(r.configDir, 'settings.json'), JSON.stringify({ model }))
        return ((await (await fetch(`${r.base}/api/models`, { headers: { cookie } })).json()) as { model: string }).model
      }
      expect(await saved('claude-haiku-4-5')).toBe('claude-haiku-4-5')
      expect(await saved('claude-sonnet-4-6')).toBe('claude-sonnet-4-6')
    } finally {
      if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prior
    }
  })

  it('keeps sidebar marks and deletes transcripts behind the cookie and origin checks', async () => {
    const r = start()
    const prior = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = r.configDir
    try {
      const cookie = await signIn(r)
      const id = '99999999-2222-4333-8444-555555555555'
      const dir = join(r.configDir, 'projects', r.workspace.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(dir, { recursive: true })
      const line = { type: 'user', sessionId: id, cwd: r.workspace, uuid: 'a0000000-0000-4000-8000-000000000001', message: { role: 'user', content: 'hello there' } }
      writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify(line) + '\n')
      const meta = (body: unknown, opts: { sid?: string; origin?: string; cookie?: string } = {}) =>
        fetch(`${r.base}/api/sessions/${opts.sid ?? id}/meta`, {
          method: 'PATCH',
          headers: { cookie: opts.cookie ?? cookie, origin: opts.origin ?? r.origin },
          body: JSON.stringify(body),
        })

      expect((await fetch(`${r.base}/api/sidebar`)).status).toBe(401)
      expect((await meta({ pinned: true }, { cookie: '' })).status).toBe(401)
      expect((await meta({ pinned: true }, { origin: 'https://evil.example' })).status).toBe(403)
      expect((await meta({ pinned: true }, { sid: '..%2F..%2Fetc' })).status).toBe(400)
      expect((await meta({})).status).toBe(400)
      expect((await meta({ pinned: 'yes' })).status).toBe(400)
      expect((await meta({ title: '   ' })).status).toBe(400)
      expect((await meta({ extra: 1 })).status).toBe(400)
      expect((await meta({ project_id: '../x' })).status).toBe(400)
      expect((await meta({ project_id: 'p1' })).status).toBe(400)

      const pinned = await meta({ pinned: true, unread: true, title: ' Renamed ' })
      expect(pinned.status).toBe(200)
      expect(await pinned.json()).toMatchObject({ title: 'Renamed', unread: true })
      const sidebar = (await (await fetch(`${r.base}/api/sidebar`, { headers: { cookie } })).json()) as {
        sessions: { id: string; title: string; pinnedAt?: number; unread?: boolean }[]
        folders: Record<string, number>
      }
      expect(sidebar.sessions).toEqual([
        expect.objectContaining({ id, title: 'Renamed', label: 'title', unread: true, cwd: r.workspace }),
      ])
      expect(sidebar.sessions[0]!.pinnedAt).toBeNumber()
      expect(Object.keys(sidebar.folders)).toEqual([r.workspace])

      const del = (sid: string, opts: { origin?: string } = {}) =>
        fetch(`${r.base}/api/sessions/${sid}?transcript=1`, {
          method: 'DELETE',
          headers: { cookie, origin: opts.origin ?? r.origin },
        })
      expect((await del(id, { origin: 'https://evil.example' })).status).toBe(403)
      expect((await del('..%2F..%2Fetc')).status).toBe(400)
      expect((await del(id)).status).toBe(204)
      expect(existsSync(join(dir, `${id}.jsonl`))).toBe(false)
      expect((await del(id)).status).toBe(404)
      const after = (await (await fetch(`${r.base}/api/sidebar`, { headers: { cookie } })).json()) as { sessions: unknown[] }
      expect(after.sessions).toEqual([])
    } finally {
      if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prior
    }
  })

  it('starts a temporary chat in a fresh folder under the config dir', async () => {
    const r = start()
    const cookie = await signIn(r)
    const create = async () => {
      const res = await fetch(`${r.base}/api/sessions`, {
        method: 'POST',
        headers: { cookie, origin: r.origin },
        body: JSON.stringify({ temporary: true }),
      })
      expect(res.status).toBe(200)
      return ((await res.json()) as { work_dir: string }).work_dir
    }
    const [a, b] = [await create(), await create()]
    expect(a.startsWith(join(r.configDir, 'web', 'temp', 'chat-'))).toBe(true)
    expect(b).not.toBe(a)
  })

  it('asks for trust before starting in a folder other than the workspace', async () => {
    const trusted = new Set<string>()
    const r = start({ folderTrust: { isTrusted: dir => trusted.has(dir), save: dir => trusted.add(dir) } })
    const cookie = await signIn(r)
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'web-project-')))
    const create = (body: Record<string, unknown>) =>
      fetch(`${r.base}/api/sessions`, { method: 'POST', headers: { cookie, origin: r.origin }, body: JSON.stringify(body) })
    const refused = await create({ cwd: project })
    expect(refused.status).toBe(409)
    expect(((await refused.json()) as { needs_trust: string }).needs_trust).toBe(project)
    expect(trusted.size).toBe(0)
    expect((await create({ cwd: project, trust: true })).status).toBe(200)
    expect([...trusted]).toEqual([project])
    // Trusted now; and the workspace never asks.
    expect((await create({ cwd: project })).status).toBe(200)
    expect((await create({ cwd: r.workspace })).status).toBe(200)
  })

  it('lists workspace files for @ completion without hidden files or credentials', async () => {
    const r = start()
    const cookie = await signIn(r)
    mkdirSync(join(r.workspace, 'notes'))
    mkdirSync(join(r.workspace, 'node_modules', 'x'), { recursive: true })
    mkdirSync(join(r.workspace, '.git'))
    for (const f of ['README.md', 'notes/reading.md', 'notes/server.key', '.env', '.git/HEAD', 'node_modules/x/readme.md']) {
      writeFileSync(join(r.workspace, f), 'x')
    }
    const created = await fetch(`${r.base}/api/sessions`, { method: 'POST', headers: { cookie, origin: r.origin }, body: '{}' })
    const { session_id: id } = (await created.json()) as { session_id: string }
    const list = async (q: string) =>
      ((await (await fetch(`${r.base}/api/files/${id}/list?q=${encodeURIComponent(q)}`, { headers: { cookie } })).json()) as {
        files: string[]
      }).files
    expect(await list('')).toEqual(['README.md', 'notes/reading.md'])
    expect(await list('READ')).toEqual(['README.md', 'notes/reading.md'])
    expect(await list('notes/')).toEqual(['notes/reading.md'])
    expect(await list('key')).toEqual([])
    expect((await fetch(`${r.base}/api/files/not-an-id/list?q=`, { headers: { cookie } })).status).toBe(400)
  })

  it('tells the page its preview origins and lets it frame them', async () => {
    const r = start({ previewOrigins: ['http://dev.internal:8080'] })
    const cookie = await signIn(r)
    const info = await fetch(`${r.base}/api/info`, { headers: { cookie } })
    expect((await info.json()).preview_origins).toEqual(['http://dev.internal:8080'])
    const page = await fetch(`${r.base}/`, { headers: { cookie } })
    expect(page.headers.get('content-security-policy')).toBe(
      contentSecurityPolicy(['http://dev.internal:8080']),
    )
  })

  it("serves the Mods client frame under its own sandbox policy", async () => {
    const r = start()
    expect((await fetch(`${r.base}/mods-frame`)).status).toBe(401)
    const cookie = await signIn(r)
    const frame = await fetch(`${r.base}/mods-frame`, { headers: { cookie } })
    expect(frame.status).toBe(200)
    const csp = frame.headers.get('content-security-policy') ?? ''
    expect(csp).toContain('sandbox allow-scripts')
    expect(csp).toContain("connect-src 'none'")
    expect(csp).not.toContain('unsafe-eval')
    const script = (await frame.text()).match(/<script>([\s\S]*)<\/script>/)![1]!
    const hash = new Bun.CryptoHasher('sha256').update(script).digest('base64')
    expect(csp).toContain(`script-src 'sha256-${hash}' blob:`)
  })

  it('serves the MCP App frame sandboxed, away from the web API', async () => {
    const r = start()
    expect((await fetch(`${r.base}/mcp-app-frame`)).status).toBe(401)
    const cookie = await signIn(r)
    const frame = await fetch(`${r.base}/mcp-app-frame`, { headers: { cookie } })
    expect(frame.status).toBe(200)
    const csp = frame.headers.get('content-security-policy') ?? ''
    expect(csp).toContain('sandbox allow-scripts allow-forms')
    expect(csp).not.toContain('allow-same-origin')
    expect(csp).not.toContain("'self'")
    expect(await frame.text()).toContain("e.source !== parent")
  })

  it('serves an upload while the session transcript has no messages yet', async () => {
    const r = start()
    const prior = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = r.configDir
    try {
      const cookie = await signIn(r)
      const id = '99999999-2222-4333-8444-555555555556'
      const dir = join(r.configDir, 'projects', r.workspace.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type: 'custom-title', sessionId: id, customTitle: 'New' }) + '\n')
      const saved = await fetch(`${r.base}/api/files/${id}?name=notes.txt`, {
        method: 'POST',
        headers: { cookie, origin: r.origin },
        body: 'NOTES_BODY',
      })
      const { path } = (await saved.json()) as { path: string }
      const served = await fetch(`${r.base}/api/files/${id}?path=${encodeURIComponent(path)}`, { headers: { cookie } })
      expect(served.status).toBe(200)
      expect(await served.text()).toBe('NOTES_BODY')

    } finally {
      if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prior
    }
  })

  it('answers an uncaught error with a plain JSON 500, not the debug page', async () => {
    const r = start({
      folderTrust: {
        isTrusted: () => {
          throw new Error('SECRET_DETAIL')
        },
        save: () => {},
      },
    })
    const cookie = await signIn(r)
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'web-other-')))
    const res = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers: { cookie, origin: r.origin },
      body: JSON.stringify({ cwd: other }),
    })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal error' })
  })

  it('uploads within the limits and serves only allowed files', async () => {
    const r = start()
    const cookie = await signIn(r)
    const created = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers: { cookie, origin: r.origin },
      body: '{}',
    })
    const { session_id: id } = (await created.json()) as { session_id: string }
    const upload = (name: string, body: string) =>
      fetch(`${r.base}/api/files/${id}?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { cookie, origin: r.origin },
        body,
      })

    const saved = await upload('../../evil\u0007.txt', 'hello')
    expect(saved.status).toBe(200)
    const info = (await saved.json()) as { path: string; name: string }
    expect(info.name).toBe('evil.txt')
    expect(info.path).toBe(join(r.uploads, id, 'evil.txt'))
    expect(((await (await upload('evil.txt', 'x')).json()) as { name: string }).name).toBe(
      'evil (1).txt',
    )
    expect((await upload('big.bin', 'x'.repeat(1001))).status).toBe(413)
    expect((await upload('a.bin', 'x'.repeat(900))).status).toBe(200)
    expect((await upload('b.bin', 'x'.repeat(900))).status).toBe(413)

    const get = (path: string, headers: Record<string, string> = {}) =>
      fetch(`${r.base}/api/files/${id}?path=${encodeURIComponent(path)}`, {
        headers: { cookie, ...headers },
      })
    const served = await get(info.path)
    expect(await served.text()).toBe('hello')
    const ranged = await get(info.path, { range: 'bytes=1-3' })
    expect(ranged.status).toBe(206)
    expect(await ranged.text()).toBe('ell')

    for (const path of ['/api/history/%ZZ/messages', '/api/sessions/%E0%A4%A/ws', `/api/files/%ZZ`]) {
      expect([path, (await fetch(`${r.base}${path}`, { headers: { cookie } })).status]).toEqual([path, 400])
    }

    writeFileSync(join(r.workspace, 'page.html'), '<script>alert(1)</script>')
    const page = await get(join(r.workspace, 'page.html'))
    expect(page.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    // Every extension Bun maps to markup or script, not only the common ones.
    for (const name of ['page.shtml', 'page.xht', 'schema.xsd', 'feed.atom', 'img.svgz', 'run.cjs', 'run.ts', 'run.jsx']) {
      writeFileSync(join(r.workspace, name), '<script>alert(1)</script>')
      expect([name, (await get(join(r.workspace, name))).headers.get('content-type')]).toEqual([name, 'text/plain; charset=utf-8'])
    }
    writeFileSync(join(r.workspace, 'pic.png'), 'png')
    expect((await get(join(r.workspace, 'pic.png'))).headers.get('content-type')).toBe('image/png')

    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'web-out-')))
    writeFileSync(join(outside, 'secret.txt'), 'nope')
    symlinkSync(join(outside, 'secret.txt'), join(r.workspace, 'link.txt'))
    writeFileSync(join(r.workspace, '.env'), 'TOKEN=1')
    mkdirSync(join(r.configDir, 'projects'), { recursive: true })
    writeFileSync(join(r.configDir, 'projects', 'x.txt'), 'no')
    for (const path of [
      join(outside, 'secret.txt'),
      join(r.workspace, 'link.txt'),
      join(r.workspace, '..', 'x'),
      join(r.workspace, '.env'),
      join(r.configDir, 'projects', 'x.txt'),
      'relative.txt',
    ]) {
      expect((await get(path)).status).toBe(404)
    }
    const other = await fetch(
      `${r.base}/api/files/99999999-2222-4333-8444-555555555555?path=${encodeURIComponent(info.path)}`,
      { headers: { cookie } },
    )
    expect(other.status).toBe(404)
  })

  it('saves an empty upload and removes a deleted session\'s uploads', async () => {
    const r = start()
    const prior = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = r.configDir
    try {
      const cookie = await signIn(r)
      const id = '99999999-2222-4333-8444-666666666666'
      const dir = join(r.configDir, 'projects', r.workspace.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(dir, { recursive: true })
      const line = { type: 'user', sessionId: id, cwd: r.workspace, uuid: 'a0000000-0000-4000-8000-000000000002', message: { role: 'user', content: 'hello there' } }
      writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify(line) + '\n')
      const empty = await fetch(`${r.base}/api/files/${id}?name=empty.txt`, {
        method: 'POST',
        headers: { cookie, origin: r.origin },
        body: '',
      })
      expect(empty.status).toBe(200)
      expect(await empty.json()).toEqual({ path: join(r.uploads, id, 'empty.txt'), name: 'empty.txt', size: 0 })

      const del = await fetch(`${r.base}/api/sessions/${id}?transcript=1`, {
        method: 'DELETE',
        headers: { cookie, origin: r.origin },
      })
      expect(del.status).toBe(204)
      expect(existsSync(join(r.uploads, id))).toBe(false)
    } finally {
      if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prior
    }
  })

  it('answers a HEAD like a GET, without an Origin', async () => {
    const r = start()
    const cookie = await signIn(r)
    const head = (path: string, headers: Record<string, string> = { cookie }) =>
      fetch(`${r.base}${path}`, { method: 'HEAD', headers })
    expect((await head('/')).status).toBe(200)
    expect((await head('/', {})).status).toBe(401)
    expect((await head('/', { cookie, origin: 'https://evil.example' })).status).toBe(403)
    // Nothing in the API acts on a HEAD.
    expect((await head('/api/sessions')).status).toBe(404)
  })

  it('answers to <hostname>.local only with the local network flag', async () => {
    const name = hostname().toLowerCase().split('.')[0]
    const signInAs = (r: Running) =>
      fetch(`${r.base}/?token=${TOKEN}`, {
        redirect: 'manual',
        headers: { host: `${name}.local:${new URL(r.base).port}` },
      })
    expect((await signInAs(start())).status).toBe(403)
    const lan = start({ host: '0.0.0.0', allowLocalNetwork: true })
    expect((await signInAs(lan)).status).toBe(302)
    // The token is still required, and foreign hosts are still refused.
    expect((await fetch(`${lan.base}/`)).status).toBe(401)
    const foreign = await fetch(`${lan.base}/?token=${TOKEN}`, {
      redirect: 'manual',
      headers: { host: 'attacker.example' },
    })
    expect(foreign.status).toBe(403)
  })

  it('refuses peers outside loopback and LAN ranges', async () => {
    const publicAddress = Object.values(networkInterfaces())
      .flat()
      .find(i => i && i.family === 'IPv4' && addressKind(i.address) === 'other')
    if (!publicAddress) return
    const r = start({ host: '0.0.0.0', allowLocalNetwork: true })
    const port = new URL(r.base).port
    // Connecting to our own non-LAN address makes it the peer address.
    const res = await fetch(`http://${publicAddress.address}:${port}/?token=${TOKEN}`, {
      redirect: 'manual',
      headers: { host: `127.0.0.1:${port}` },
    })
    expect(res.status).toBe(403)
    expect(res.headers.get('set-cookie')).toBeNull()
  })

  it('serves https with a Secure cookie when given a certificate', async () => {
    if (!Bun.which('openssl')) return
    const dir = mkdtempSync(join(tmpdir(), 'web-tls-'))
    const cert = join(dir, 'cert.pem')
    const key = join(dir, 'key.pem')
    const made = Bun.spawnSync(
      [
        'openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1',
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    )
    if (made.exitCode !== 0) return
    const r = start({ tls: { cert, key } })
    expect(r.base.startsWith('https://')).toBe(true)
    const res = await fetch(`${r.base}/?token=${TOKEN}`, {
      redirect: 'manual',
      tls: { rejectUnauthorized: false },
    })
    expect(res.status).toBe(302)
    expect(res.headers.get('set-cookie')).toContain('; Secure')
    const plain = await fetch(`http://127.0.0.1:${new URL(r.base).port}/`).catch(
      () => undefined,
    )
    expect(plain?.status).not.toBe(200)
  })

  it('lists only bounded names and types within the selected trusted project', async () => {
    const trusted = new Set<string>()
    const r = start({ projectsDb: ':memory:', folderTrust: { isTrusted: dir => trusted.has(dir), save: dir => trusted.add(dir) } })
    const cookie = `${COOKIE_NAME}=${signCookie(Buffer.alloc(32, 1))}`
    const info = await fetch(`${r.base}/api/info`, { headers: { cookie } })
    expect(await info.json()).toMatchObject({ workspace_tree: true })
    expect(info.headers.get('cache-control')).toBe('no-store')
    const register = async (cwd: string) => {
      const res = await fetch(`${r.base}/api/projects`, {
        method: 'POST', headers: { cookie, origin: r.origin }, body: JSON.stringify({ name: 'Tree fixture', cwd, trust: true }),
      })
      expect(res.status).toBe(201)
      return ((await res.json()) as { id: string }).id
    }
    const dir = join(r.workspace, 'project')
    const sibling = join(r.workspace, 'project-other')
    for (const d of ['src', 'empty', '.private', 'node_modules', 'unused.pem', 'many']) mkdirSync(join(dir, d), { recursive: true })
    mkdirSync(sibling)
    writeFileSync(join(dir, 'README.md'), 'not in the response')
    writeFileSync(join(dir, 'src', 'app.ts'), '')
    writeFileSync(join(sibling, 'other.txt'), '')
    symlinkSync(sibling, join(dir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    for (let i = 0; i < 201; i++) writeFileSync(join(dir, 'many', `file-${i}`), '')
    const id = await register(dir)
    const other = await register(sibling)
    const get = (id: string, dir?: string, headers: Record<string, string> = { cookie }) =>
      fetch(`${r.base}/api/projects/${id}/tree${dir === undefined ? '' : `?dir=${encodeURIComponent(dir)}`}`, { headers })
    expect((await get(id, undefined, {})).status).toBe(401)
    expect((await get(id, undefined, { cookie, origin: 'http://other.example' })).status).toBe(403)
    const root = await get(id)
    expect(root.status).toBe(200)
    expect(root.headers.get('cache-control')).toBe('no-store')
    expect(await root.json()).toEqual({ entries: [
      { name: 'empty', type: 'directory' }, { name: 'many', type: 'directory' },
      { name: 'src', type: 'directory' }, { name: 'README.md', type: 'file' },
    ], truncated: false })
    expect(await (await get(id, 'src')).json()).toEqual({ entries: [{ name: 'app.ts', type: 'file' }], truncated: false })
    expect(await (await get(id, 'empty')).json()).toEqual({ entries: [], truncated: false })
    expect(await (await get(other)).json()).toEqual({ entries: [{ name: 'other.txt', type: 'file' }], truncated: false })
    expect(await (await get(id, 'many')).json()).toMatchObject({ truncated: true })
    expect(((await (await get(id, 'many')).json()) as { entries: unknown[] }).entries).toHaveLength(200)
    expect((await get(id, 'src//child')).status).toBe(400)
    for (const hidden of ['.private', 'node_modules', 'unused.pem', 'linked', 'README.md']) expect((await get(id, hidden)).status).toBe(404)
    mkdirSync(r.uploads, { recursive: true })
    expect((await get(await register(r.uploads))).status).toBe(404)
    trusted.delete(dir)
    expect((await get(id)).status).toBe(404)
    trusted.add(dir)
    renameSync(dir, `${dir}-moved`)
    expect((await get(id)).status).toBe(404)
    const archived = await fetch(`${r.base}/api/projects/${other}`, { method: 'DELETE', headers: { cookie, origin: r.origin } })
    expect(archived.status).toBe(204)
    expect((await get(other)).status).toBe(404)
    expect(r.spawned).toEqual([])
  })

  it('creates, lists, edits and archives projects behind the API checks', async () => {
    const trusted = new Set<string>()
    const r = start({ folderTrust: { isTrusted: dir => trusted.has(dir), save: dir => trusted.add(dir) } })
    const cookie = await signIn(r)
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'web-proj-')))
    const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { cookie, origin: r.origin }) =>
      fetch(`${r.base}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) })

    expect((await call('GET', '/api/projects', undefined, {})).status).toBe(401)
    expect((await call('POST', '/api/projects', { name: 'x', cwd: dir }, { cookie })).status).toBe(403)
    expect((await call('GET', '/api/projects')).status).toBe(200)
    expect(await (await call('GET', '/api/projects')).json()).toEqual([])
    for (const bad of [
      { name: '', cwd: dir },
      { name: 'x', cwd: 'relative/dir' },
      { name: 'x', cwd: join(dir, 'missing') },
      { name: 'x', cwd: dir, permission_mode: 'yolo' },
      { name: 'x', cwd: dir, worker_model: '--evil' },
      { name: 'x', cwd: dir, extra: 1 },
    ]) {
      expect((await call('POST', '/api/projects', bad)).status).toBe(400)
    }

    const refused = await call('POST', '/api/projects', { name: 'Alpha', cwd: dir })
    expect(refused.status).toBe(409)
    expect(((await refused.json()) as { needs_trust: string }).needs_trust).toBe(dir)
    const created = await call('POST', '/api/projects', {
      name: ' Alpha ',
      cwd: `${dir}/./sub/..`,
      trust: true,
      instructions: 'Be brief.',
      worker_model: 'sonnet',
    })
    expect(created.status).toBe(201)
    const project = (await created.json()) as Record<string, unknown>
    expect(project).toMatchObject({
      name: 'Alpha',
      cwd: dir,
      instructions: 'Be brief.',
      worker_model: 'sonnet',
      permission_mode: 'default',
      coordinator_session_id: null,
      running: false,
    })
    expect([...trusted]).toEqual([dir])

    const id = String(project.id)
    expect((await call('PATCH', '/api/projects/not-an-id', { name: 'x' })).status).toBe(400)
    expect((await call('PATCH', `/api/projects/${crypto.randomUUID()}`, { name: 'x' })).status).toBe(404)
    expect((await call('PATCH', `/api/projects/${id}`, { cwd: '/' })).status).toBe(400)
    expect(await (await call('PATCH', `/api/projects/${id}`, { worker_model: 'Opus 5.5' })).json()).toMatchObject({ worker_model: 'Opus 5.5' })
    const patched = await call('PATCH', `/api/projects/${id}`, { name: 'Beta', worker_model: null, permission_mode: 'plan' })
    expect(await patched.json()).toMatchObject({ name: 'Beta', worker_model: null, permission_mode: 'plan', cwd: dir })

    const meta = (body: unknown) => call('PATCH', `/api/sessions/${crypto.randomUUID()}/meta`, body)
    expect(await (await meta({ project_id: id })).json()).toMatchObject({ projectId: id })

    expect((await call('DELETE', `/api/projects/${id}`)).status).toBe(204)
    expect(await (await call('GET', '/api/projects')).json()).toEqual([])
    expect((await call('PATCH', `/api/projects/${id}`, { name: 'x' })).status).toBe(404)
    expect((await meta({ project_id: id })).status).toBe(400)
    // An archived project is listed only on request, and comes back whole.
    expect(await (await call('GET', '/api/projects?archived=1')).json()).toMatchObject([{ id, name: 'Beta' }])
    expect((await call('GET', `/api/projects/${id}/unarchive`)).status).toBe(405)
    expect((await call('POST', `/api/projects/${crypto.randomUUID()}/unarchive`)).status).toBe(404)
    expect(await (await call('POST', `/api/projects/${id}/unarchive`)).json()).toMatchObject({ id, archived_at: null })
    expect((await call('POST', `/api/projects/${id}/unarchive`)).status).toBe(404)
    expect(await (await call('GET', '/api/projects')).json()).toMatchObject([{ id }])
    expect((await meta({ project_id: id })).status).toBe(200)
    expect((await call('DELETE', `/api/projects/${id}?purge=1`)).status).toBe(204)

    const other = (await (await call('POST', '/api/projects', { name: 'Gamma', cwd: dir })).json()) as { id: string }
    expect((await call('DELETE', `/api/projects/${other.id}?purge=1`)).status).toBe(204)
    expect((await call('DELETE', `/api/projects/${other.id}?purge=1`)).status).toBe(404)
  })

  it('starts the coordinator with its prompt and resumes it on reopen', async () => {
    const r = start()
    const cookie = await signIn(r)
    const headers = { cookie, origin: r.origin }
    const created = await fetch(`${r.base}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'P', cwd: r.workspace, instructions: 'PROJECT_NOTE', worker_model: 'haiku', permission_mode: 'acceptEdits' }),
    })
    const { id } = (await created.json()) as { id: string }
    const open = async () => {
      const res = await fetch(`${r.base}/api/projects/${id}/coordinator`, { method: 'POST', headers })
      expect(res.status).toBe(200)
      return (await res.json()) as { session_id: string; work_dir: string; fresh?: boolean }
    }
    const first = await open()
    expect(first.work_dir).toBe(r.workspace)
    expect(first.fresh).toBe(true)
    expect(r.spawned).toHaveLength(1)
    const spawnedWith = r.spawned[0]!
    expect(spawnedWith.resume).toBeUndefined()
    expect(spawnedWith.permissionMode).toBe('acceptEdits')
    expect(spawnedWith.systemPrompt).toContain('You are a **coordinator**')
    expect(spawnedWith.appendSystemPrompt).toBe('PROJECT_NOTE')
    expect(spawnedWith.env).toEqual({
      CLAUDE_CODE_COORDINATOR_MODE: '1',
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
      CLAUDE_CODE_ENABLE_TASKS: '0',
      CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
      CLAUDE_CODE_SUBAGENT_MODEL: 'haiku',
    })

    // Still running: the same session, no new child.
    const again = await open()
    expect(again.session_id).toBe(first.session_id)
    expect(again.fresh).toBeUndefined()
    expect(r.spawned).toHaveLength(1)
    const listed = (await (await fetch(`${r.base}/api/projects`, { headers })).json()) as { coordinator_session_id: string; running: boolean }[]
    expect(listed[0]).toMatchObject({ coordinator_session_id: first.session_id, running: true })

    // Stopped before it wrote a transcript: a fresh coordinator under the same id, so a page
    // attached to it reconnects; two opens at once get one process.
    await fetch(`${r.base}/api/sessions/${first.session_id}`, { method: 'DELETE', headers })
    const [second, third] = await Promise.all([open(), open()])
    expect([second.session_id, third.session_id]).toEqual([first.session_id, first.session_id])
    expect([second, third].filter(opened => opened.fresh)).toHaveLength(1)
    expect(r.spawned).toHaveLength(2)
    expect(r.spawned[1]).toMatchObject({ sessionId: first.session_id })
    expect(r.spawned[1]!.resume).toBeUndefined()

    // Archiving stops it.
    expect((await fetch(`${r.base}/api/projects/${id}`, { method: 'DELETE', headers })).status).toBe(204)
    expect(((await (await fetch(`${r.base}/api/sessions`, { headers })).json()) as unknown[]).length).toBe(0)
    expect((await fetch(`${r.base}/api/projects/${id}/coordinator`, { method: 'POST', headers })).status).toBe(404)
  })

  it('hot-reloads the coordinator in-process with new instructions or task model without restarting', async () => {
    const r = start()
    const cookie = await signIn(r)
    const headers = { cookie, origin: r.origin }
    const created = await fetch(`${r.base}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'P', cwd: r.workspace, instructions: 'OLD' }),
    })
    const { id } = (await created.json()) as { id: string }
    const patch = (body: object) =>
      fetch(`${r.base}/api/projects/${id}`, { method: 'PATCH', headers, body: JSON.stringify(body) })
    const opened = await fetch(`${r.base}/api/projects/${id}/coordinator`, { method: 'POST', headers })
    const { session_id: sessionId } = (await opened.json()) as { session_id: string }

    const written: Record<string, unknown>[] = []
    const origWrite = r.manager.write.bind(r.manager)
    spyOn(r.manager, 'write').mockImplementation((sid, data) => {
      for (const line of data.split('\n').filter(Boolean)) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>
          if (sid === sessionId && parsed.type === 'control_request') written.push(parsed)
        } catch {
          // ignore non-JSON
        }
      }
      origWrite(sid, data)
    })

    const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${sessionId}/ws`, {
      headers,
    } as unknown as string[])
    const lines: Record<string, unknown>[] = []
    ws.onmessage = e => lines.push(JSON.parse(String(e.data)))
    await new Promise(resolve => (ws.onopen = resolve))
    const say = (text: string) =>
      ws.send(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n')
    const waitFor = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(10)
      expect(check()).toBe(true)
    }
    const resultSeen = (text: string) => () => lines.some(l => l.result === `${text} in ${r.workspace}`)
    const sessionCfgRequests = () =>
      written.filter(m => (m.request as { subtype?: string })?.subtype === 'apply_session_config')

    expect((await patch({ instructions: 'FIRST' })).status).toBe(200)
    await waitFor(() => sessionCfgRequests().length === 1)
    expect(r.spawned).toHaveLength(1)
    expect(sessionCfgRequests()[0]!.request).toMatchObject({
      subtype: 'apply_session_config',
      coordinator: { append_system_prompt: 'FIRST', subagent_model: null, subagent_effort: null },
    })

    // Mid-turn instructions update hot-reloads in-process without waiting to respawn.
    say('hold')
    await waitFor(() => lines.some(l => l.state === 'running'))
    expect((await patch({ instructions: 'NEW' })).status).toBe(200)
    await waitFor(() => sessionCfgRequests().length === 2)
    expect(r.spawned).toHaveLength(1)
    expect(sessionCfgRequests()[1]!.request).toMatchObject({
      subtype: 'apply_session_config',
      coordinator: { append_system_prompt: 'NEW' },
    })
    say('finish')
    await waitFor(resultSeen('finish'))

    // Renaming leaves the running coordinator untouched; changing worker_model hot-reloads in-process.
    await patch({ name: 'Q' })
    await Bun.sleep(50)
    expect(sessionCfgRequests()).toHaveLength(2)
    expect(r.spawned).toHaveLength(1)
    await patch({ worker_model: 'opus' })
    await waitFor(() => sessionCfgRequests().length === 3)
    expect(r.spawned).toHaveLength(1)
    expect(sessionCfgRequests()[2]!.request).toMatchObject({
      subtype: 'apply_session_config',
      coordinator: { append_system_prompt: 'NEW', subagent_model: 'opus', subagent_effort: null },
    })
    say('last')
    await waitFor(resultSeen('last'))
    expect(ws.readyState).toBe(WebSocket.OPEN)
    ws.close()
  })

  it('keeps the settings a session accepted for a page that reopens it after its process is gone (#1085)', async () => {
    const r = start()
    const prior = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = r.configDir
    try {
      const cookie = await signIn(r)
      const headers = { cookie, origin: r.origin }
      const created = await fetch(`${r.base}/api/sessions`, { method: 'POST', headers, body: JSON.stringify({ model: 'opus', permission_mode: 'plan' }) })
      const { session_id: id } = (await created.json()) as { session_id: string }
      const dir = join(r.configDir, 'projects', r.workspace.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type: 'user', parentUuid: null, isSidechain: false, sessionId: id, cwd: r.workspace, timestamp: new Date(0).toISOString(), uuid: 'a0000000-0000-4000-8000-000000000001', message: { role: 'user', content: 'hi' } }) + '\n')
      const settings = async (query = '') =>
        ((await (await fetch(`${r.base}/api/history/${id}/messages${query}`, { headers })).json()) as { settings?: unknown }).settings
      expect(await settings()).toEqual({ model: 'opus', effort: null, context_window: null, permission_mode: 'plan' })
      const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${id}/ws`, { headers } as unknown as string[])
      await new Promise(resolve => (ws.onopen = resolve))
      const answers = new Set<string>()
      ws.onmessage = e => {
        for (const m of String(e.data).matchAll(/"request_id":"([^"]+)"/g)) answers.add(m[1]!)
      }
      const ask = async (request_id: string, request: Record<string, unknown>) => {
        ws.send(JSON.stringify({ type: 'control_request', request_id, request }) + '\n')
        while (!answers.has(request_id)) await Bun.sleep(5)
      }
      await ask('web-model-1', { subtype: 'set_model', model: 'sonnet' })
      await ask('web-effort-1', { subtype: 'apply_flag_settings', settings: { effortLevel: 'none' } })
      expect(await settings()).toEqual({ model: 'sonnet', effort: 'none', context_window: null, permission_mode: 'plan' })
      await ask('web-effort-clear', { subtype: 'apply_flag_settings', settings: { effortLevel: null } })
      expect(await settings()).toEqual({ model: 'sonnet', effort: null, context_window: null, permission_mode: 'plan' })
      await ask('web-effort-2', { subtype: 'apply_flag_settings', settings: { effortLevel: 'high' } })
      await ask('web-effort-3', { subtype: 'apply_flag_settings', settings: { autoCompactWindow: 200000 } })
      await ask('web-mode-1', { subtype: 'set_permission_mode', mode: 'acceptEdits' })
      ws.close()
      expect(await settings()).toEqual({ model: 'sonnet', effort: 'high', context_window: 200000, permission_mode: 'acceptEdits' })
      // Only the first page carries them, and not under another provider.
      expect(await settings('?before=1')).toBeUndefined()
      process.env.CLAUDE_CODE_USE_OPENAI = '1'
      try {
        expect(await settings()).toBeUndefined()
      } finally {
        delete process.env.CLAUDE_CODE_USE_OPENAI
      }
    } finally {
      if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prior
    }
  })

  it('shows a message sent to a busy teammate in its conversation until the teammate records it', async () => {
    const r = start()
    const prior = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = r.configDir
    try {
      const cookie = await signIn(r)
      const headers = { cookie, origin: r.origin }
      const created = await fetch(`${r.base}/api/sessions`, { method: 'POST', headers, body: '{}' })
      const { session_id: id } = (await created.json()) as { session_id: string }
      const dir = join(r.configDir, 'projects', r.workspace.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(join(dir, id, 'subagents'), { recursive: true })
      const first = { type: 'user', sessionId: id, cwd: r.workspace, uuid: 'a0000000-0000-4000-8000-000000000001', message: { role: 'user', content: 'hello there' } }
      writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify(first) + '\n')
      const prompt = { type: 'user', sessionId: id, cwd: r.workspace, isSidechain: true, agentId: 'tm1-transcript', uuid: 'a0000000-0000-4000-8000-000000000002', timestamp: new Date(0).toISOString(), message: { role: 'user', content: 'review it' } }
      writeFileSync(join(dir, id, 'subagents', 'agent-tm1-transcript.jsonl'), JSON.stringify(prompt) + '\n')
      const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${id}/ws`, { headers } as unknown as string[])
      await new Promise(resolve => (ws.onopen = resolve))
      const answered = new Promise(resolve => (ws.onmessage = e => String(e.data).includes('control_response') && resolve(undefined)))
      ws.send(JSON.stringify({ type: 'control_request', request_id: 'web-msg-t', request: { subtype: 'send_task_message', task_id: 'tm1', text: 'INJECT note' } }) + '\n')
      await answered
      await Bun.sleep(50)
      const texts = async () =>
        ((await (await fetch(`${r.base}/api/history/${id}/agents/tm1-transcript/messages`, { headers })).json()) as { messages: { message: { content: unknown } }[] }).messages.map(m => m.message.content)
      // The page that sent it may be gone (another agent opened): the server still shows it.
      expect(await texts()).toEqual(['review it', 'INJECT note'])
      ws.close()
    } finally {
      if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prior
    }
  })

  it('keeps the coordinator\'s tasks, model and effort in the database', async () => {
    const r = start()
    const cookie = await signIn(r)
    const headers = { cookie, origin: r.origin }
    const created = await fetch(`${r.base}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'P', cwd: r.workspace }),
    })
    const { id } = (await created.json()) as { id: string }
    const opened = await fetch(`${r.base}/api/projects/${id}/coordinator`, { method: 'POST', headers })
    const { session_id: sessionId } = (await opened.json()) as { session_id: string }
    const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${sessionId}/ws`, {
      headers,
    } as unknown as string[])
    const lines: Record<string, unknown>[] = []
    ws.onmessage = e => lines.push(JSON.parse(String(e.data)))
    await new Promise(resolve => (ws.onopen = resolve))
    const send = (m: object) => ws.send(JSON.stringify(m) + '\n')
    const waitFor = async (check: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 200 && !(await check()); i++) await Bun.sleep(10)
      expect(await check()).toBe(true)
    }
    const api = (path: string, init?: RequestInit) => fetch(`${r.base}/api/projects/${id}${path}`, { headers, ...init })

    send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'dispatch' }] } })
    await waitFor(async () => ((await (await api('/tasks')).json()) as unknown[]).length === 1)
    expect(await (await api('/tasks')).json()).toMatchObject([
      { id: 'a1', title: 'Worker one', brief: 'do it', state: 'review', tokens: 1500, duration_ms: 2000, session_id: sessionId },
    ])
    const listed = (await (await fetch(`${r.base}/api/projects`, { headers })).json()) as Record<string, unknown>[]
    expect(listed[0]).toMatchObject({ task_count: 1, running_tasks: 0, needs_you: 1 })

    // Task routes check their ids; a task with no transcript yet has an empty one.
    expect((await api('/tasks/..%2Fx/transcript')).status).toBe(400)
    expect((await api('/tasks/nosuch/transcript')).status).toBe(404)
    expect(await (await api('/tasks/a1/transcript?after=0')).json()).toEqual({ messages: [], next: 0, reset: false, tokens: 0 })
    expect((await api('/tasks/a1/review')).status).toBe(405)
    expect(await (await api('/tasks/a1/review', { method: 'POST' })).json()).toMatchObject({ state: 'done' })

    // A message queued to the task shows in its transcript, which does not record it.
    send({ type: 'control_request', request_id: 'web-msg-1', request: { subtype: 'send_task_message', task_id: 'a1', text: 'also this' } })
    await waitFor(async () => ((await (await api('/tasks/a1/transcript?after=0')).json()) as { messages: unknown[] }).messages.length === 1)
    expect(((await (await api('/tasks/a1/transcript?after=0')).json()) as { messages: unknown[] }).messages).toMatchObject([
      { type: 'user', isReplay: true, message: { role: 'user', content: 'also this' } },
    ])
    // One that resumes the task shows too, until its transcript has it, so one queued after it stays below it.
    send({ type: 'control_request', request_id: 'web-msg-2', request: { subtype: 'send_task_message', task_id: 'a1', text: 'RESUME first' } })
    send({ type: 'control_request', request_id: 'web-msg-3', request: { subtype: 'send_task_message', task_id: 'a1', text: 'then this' } })
    await waitFor(async () => ((await (await api('/tasks/a1/transcript?after=0')).json()) as { messages: unknown[] }).messages.length >= 2)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(((await (await api('/tasks/a1/transcript?after=0')).json()) as { messages: { message: { content: string } }[] }).messages.map(m => m.message.content)).toEqual(['also this', 'RESUME first', 'then this'])

    // The coordinator's model, effort and context window are kept once it accepts them, and a restart keeps them.
    send({ type: 'control_request', request_id: 'web-model-1', request: { subtype: 'set_model', model: 'Opus 5.5' } })
    send({ type: 'control_request', request_id: 'web-effort-1', request: { subtype: 'apply_flag_settings', settings: { effortLevel: 'high' } } })
    send({ type: 'control_request', request_id: 'web-effort-2', request: { subtype: 'apply_flag_settings', settings: { autoCompactWindow: 300000 } } })
    await waitFor(async () => {
      const [p] = (await (await fetch(`${r.base}/api/projects`, { headers })).json()) as Record<string, unknown>[]
      return p!.coordinator_model === 'Opus 5.5' && p!.coordinator_effort === 'high' && p!.coordinator_context_window === 300000
    })
    // PATCH hot-reloads in-process without dropping the open permission prompt.
    send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'ask' }] } })
    await waitFor(() => lines.some(l => l.type === 'control_request' && l.request_id === 'ask-1'))
    await waitFor(async () => ((await (await api('/tasks')).json()) as { state: string }[])[0]?.state === 'blocked')
    await api('', { method: 'PATCH', body: JSON.stringify({ instructions: 'NEW' }) })
    await Bun.sleep(50)
    expect(r.spawned.length).toBe(1)
    expect(((await (await api('/tasks')).json()) as { state: string }[])[0]?.state).toBe('blocked')
    // A permission request still open when it restarts goes with the old process: the page is told to take it down.
    r.manager.restart(sessionId, {
      model: 'Opus 5.5',
      effort: 'high',
      autoCompactWindow: 300000,
      coordinator: {
        systemPrompt: r.spawned[0]!.systemPrompt!,
        appendSystemPrompt: 'NEW',
        env: r.spawned[0]!.env!,
      },
    })
    await waitFor(() => r.spawned.length === 2)
    expect(r.spawned[1]).toMatchObject({ resume: true, model: 'Opus 5.5', effort: 'high', autoCompactWindow: 300000, appendSystemPrompt: 'NEW' })
    await waitFor(() => lines.some(l => l.type === 'control_cancel_request' && l.request_id === 'ask-1'))
    expect(((await (await api('/tasks')).json()) as { state: string }[])[0]?.state).not.toBe('blocked')
    // A model switch resets the effort to the new model's own, as the session does.
    send({ type: 'control_request', request_id: 'web-model-2', request: { subtype: 'set_model', model: 'opus' } })
    await waitFor(async () => {
      const [p] = (await (await fetch(`${r.base}/api/projects`, { headers })).json()) as Record<string, unknown>[]
      return p!.coordinator_model === 'opus' && p!.coordinator_effort === null
    })

    // Stopping the coordinator stops what was still running.
    send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hold' }] } })
    ws.close()
    await fetch(`${r.base}/api/sessions/${sessionId}`, { method: 'DELETE', headers })
    // Reopened, it starts on the model and effort it had.
    const reopened = await fetch(`${r.base}/api/projects/${id}/coordinator`, { method: 'POST', headers })
    expect(r.spawned.at(-1)).toMatchObject({ model: 'opus', autoCompactWindow: 300000, appendSystemPrompt: 'NEW' })
    expect(r.spawned.at(-1)!.effort).toBeUndefined()

    // A worker killed because the server stops can be continued after the restart.
    const next = (await reopened.json()) as { session_id: string }
    const ws2 = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${next.session_id}/ws`, {
      headers,
    } as unknown as string[])
    await new Promise(resolve => (ws2.onopen = resolve))
    ws2.send(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'start' }] } }) + '\n')
    await waitFor(async () => ((await (await api('/tasks')).json()) as unknown[]).length === 2)
    running.splice(running.indexOf(r), 1)
    await r.stop()
    const again = start({ configDir: r.configDir })
    const res = await fetch(`${again.base}/api/projects/${id}/tasks/a2`, { headers: { cookie: await signIn(again), origin: again.origin } })
    expect(await res.json()).toMatchObject({ state: 'stopped', stop_reason: 'restart' })
  })
})

describe('POST /api/sessions/:id/open', () => {
  const session = async (r: Running, cookie: string) => {
    const created = await fetch(`${r.base}/api/sessions`, { method: 'POST', headers: { cookie, origin: r.origin }, body: '{}' })
    return ((await created.json()) as { session_id: string }).session_id
  }

  it('opens the session folder, a folder inside it, or a file the session may show', async () => {
    const opened: string[] = []
    const r = start({ openLocal: async path => void opened.push(path) })
    const cookie = await signIn(r)
    const id = await session(r, cookie)
    mkdirSync(join(r.workspace, 'sub'))
    writeFileSync(join(r.workspace, 'sub', 'a.py'), 'x')
    writeFileSync(join(r.workspace, '.env'), 'SECRET=1')
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'web-outside-')))
    writeFileSync(join(outside, 'b.txt'), 'x')
    symlinkSync(outside, join(r.workspace, 'escape'))
    const open = (body?: unknown, sid = id) =>
      fetch(`${r.base}/api/sessions/${sid}/open`, {
        method: 'POST',
        headers: { cookie, origin: r.origin },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
    expect((await open()).status).toBe(204)
    expect((await open({ path: join(r.workspace, 'sub') })).status).toBe(204)
    expect((await open({ path: join(r.workspace, 'sub', 'a.py') })).status).toBe(204)
    expect((await open({ path: join(r.workspace, 'sub', 'a.py'), reveal: true })).status).toBe(204)
    expect(opened).toEqual([r.workspace, join(r.workspace, 'sub'), join(r.workspace, 'sub', 'a.py'), join(r.workspace, 'sub')])
    expect((await open({ path: outside })).status).toBe(403)
    expect((await open({ path: join(r.workspace, 'escape') })).status).toBe(403)
    expect((await open({ path: join(r.workspace, '..') })).status).toBe(403)
    expect((await open({ path: join(outside, 'b.txt') })).status).toBe(404)
    expect((await open({ path: join(r.workspace, 'escape', 'b.txt'), reveal: true })).status).toBe(404)
    expect((await open({ path: join(r.workspace, '.env') })).status).toBe(404)
    expect((await open({ path: 'sub' })).status).toBe(400)
    expect((await open({ path: 1 })).status).toBe(400)
    expect((await open({ path: join(r.workspace, 'missing') })).status).toBe(404)
    expect((await open(undefined, '00000000-0000-4000-8000-000000000000')).status).toBe(404)
    expect(opened).toHaveLength(4)
    expect(((await (await fetch(`${r.base}/api/info`, { headers: { cookie } })).json()) as { local: boolean }).local).toBe(true)
  })

  it('answers the opener failure as an error, not a crash', async () => {
    const r = start({ openLocal: async () => 'xdg-open exited with code 3' })
    const cookie = await signIn(r)
    const id = await session(r, cookie)
    const res = await fetch(`${r.base}/api/sessions/${id}/open`, { method: 'POST', headers: { cookie, origin: r.origin } })
    expect(res.status).toBe(500)
    expect(((await res.json()) as { error: string }).error).toBe('xdg-open exited with code 3')
  })
})

describe.skipIf(process.platform !== 'linux')('openLocal', () => {
  const withOpener = async (script: string | undefined, run: (log: string) => Promise<void>) => {
    const bin = mkdtempSync(join(tmpdir(), 'web-opener-'))
    const log = join(bin, 'log')
    if (script) writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\n${script.replace('$LOG', log)}\n`, { mode: 0o755 })
    const prev = process.env.PATH
    process.env.PATH = script ? `${bin}${delimiter}${prev}` : bin
    try {
      await run(log)
    } finally {
      process.env.PATH = prev
    }
  }

  it('runs xdg-open with the folder', async () => {
    await withOpener('printf "%s" "$1" > $LOG', async log => {
      expect(await openLocal('/tmp/a b')).toBeUndefined()
      expect(await Bun.file(log).text()).toBe('/tmp/a b')
    })
  })

  it('reports a failing or missing opener', async () => {
    await withOpener('exit 3', async () => {
      expect(await openLocal('/tmp')).toBe('xdg-open exited with code 3')
    })
    await withOpener(undefined, async () => {
      expect(await openLocal('/tmp')).toMatch(/^xdg-open: /)
    })
  })
})

describe('GET /api/peers', () => {
  it('lists live sessions with a messaging socket in that folder only', async () => {
    const r = start()
    const cookie = await signIn(r)
    const sockets = mkdtempSync(join(tmpdir(), 'web-socks-'))
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'web-other-')))
    const prevConfig = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = r.configDir
    mkdirSync(join(r.configDir, 'sessions'), { recursive: true })
    // A stand-in session process listening on its own private socket.
    const listen = (path: string) =>
      spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(path)}, () => { require('fs').chmodSync(${JSON.stringify(path)}, 0o600); console.log('up') })`], { stdio: ['ignore', 'pipe', 'ignore'] })
    const peers = [
      { cwd: r.workspace, name: 'here', socket: join(sockets, 'a.sock') },
      { cwd: other, name: 'elsewhere', socket: join(sockets, 'b.sock') },
    ].map(p => ({ ...p, child: listen(p.socket) }))
    try {
      for (const p of peers) {
        await new Promise(resolve => p.child.stdout!.once('data', resolve))
        writeFileSync(
          join(r.configDir, 'sessions', `${p.child.pid}.json`),
          JSON.stringify({ pid: p.child.pid, sessionId: p.name, cwd: p.cwd, startedAt: Date.now(), name: p.name, kind: 'interactive', status: 'idle', messagingSocketPath: p.socket, peerProtocol: 1 }),
        )
      }
      const res = await fetch(`${r.base}/api/peers?cwd=${encodeURIComponent(r.workspace)}`, { headers: { cookie } })
      const body = (await res.json()) as { peers: { name: string; address: string; status: string }[] }
      expect(body.peers).toHaveLength(1)
      expect(body.peers[0]).toMatchObject({ name: 'here', session_id: 'here', status: 'idle', address: `uds:${peers[0]!.socket}` })
      expect((await fetch(`${r.base}/api/peers?cwd=rel`, { headers: { cookie } })).status).toBe(400)
    } finally {
      for (const p of peers) p.child.kill()
      if (prevConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prevConfig
    }
  })
})

describe('cliWebTheme', () => {
  it('maps the CLI theme to light, dark or system', () => {
    expect(cliWebTheme('light')).toBe('light')
    expect(cliWebTheme('light-daltonized')).toBe('light')
    expect(cliWebTheme('light-ansi')).toBe('light')
    expect(cliWebTheme('dark')).toBe('dark')
    expect(cliWebTheme('dark-daltonized')).toBe('dark')
    expect(cliWebTheme('dark-ansi')).toBe('dark')
    expect(cliWebTheme('auto')).toBe('system')
    expect(cliWebTheme('custom:light-ish')).toBe('system')
    expect(cliWebTheme(undefined)).toBe('system')
  })
})

describe('normalizeProjectDir', () => {
  it('expands ~, resolves dots and symlinks, and refuses relative or missing paths', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'web-home-')))
    mkdirSync(join(home, 'code', 'app'), { recursive: true })
    symlinkSync(join(home, 'code'), join(home, 'link'))
    expect(normalizeProjectDir('~', home)).toBe(home)
    expect(normalizeProjectDir('~/code/app/', home)).toBe(join(home, 'code', 'app'))
    expect(normalizeProjectDir(`${home}/code/../code/app`, home)).toBe(join(home, 'code', 'app'))
    expect(normalizeProjectDir(`${home}/link/app`, home)).toBe(join(home, 'code', 'app'))
    expect(normalizeProjectDir('code/app', home)).toBeUndefined()
    expect(normalizeProjectDir('~other/x', home)).toBeUndefined()
    expect(normalizeProjectDir(join(home, 'missing'), home)).toBeUndefined()
    writeFileSync(join(home, 'file.txt'), '')
    expect(normalizeProjectDir(join(home, 'file.txt'), home)).toBeUndefined()
  })
})

describe('contentSecurityPolicy', () => {
  it('frames only blobs, loopback dev servers and the configured origins', () => {
    const loopback =
      'http://localhost:* https://localhost:* http://127.0.0.1:* https://127.0.0.1:*'
    expect(contentSecurityPolicy()).toBe(
      `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob: ${loopback}; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
    )
    expect(
      contentSecurityPolicy(['http://dev.internal:8080', 'https://grafana.lan'])
        .split('; ')
        .find(d => d.startsWith('frame-src ')),
    ).toBe(`frame-src 'self' blob: ${loopback} http://dev.internal:8080 https://grafana.lan`)
  })
})

describe('parsePreviewOrigin', () => {
  it('normalizes an http(s) origin', () => {
    expect(parsePreviewOrigin('http://dev.internal:8080')).toBe('http://dev.internal:8080')
    expect(parsePreviewOrigin('http://dev.internal:8080/')).toBe('http://dev.internal:8080')
    expect(parsePreviewOrigin('HTTPS://Grafana.LAN:443/')).toBe('https://grafana.lan')
    expect(parsePreviewOrigin('http://192.168.1.9:3000')).toBe('http://192.168.1.9:3000')
    expect(parsePreviewOrigin('http://bücher.lan')).toBe('http://xn--bcher-kva.lan')
  })

  it('refuses paths, credentials, wildcards, IPv6 literals and other schemes', () => {
    for (const value of [
      'http://[fd00::1]:3000',
      'http://dev.internal:8080/app',
      'http://dev.internal:8080/?x=1',
      'http://dev.internal:8080/?',
      'http://dev.internal:8080/#top',
      'http://user:pass@dev.internal',
      'http://user@dev.internal',
      'http://*.internal',
      '*',
      'http://dev.internal:*',
      'javascript:alert(1)',
      'data:text/html,x',
      'ftp://dev.internal',
      'ws://dev.internal',
      'dev.internal:8080',
      'http://dev internal',
      "http://dev.internal; script-src 'unsafe-inline'",
      'http://dev.internal:8080 http://evil.example',
      'http://dev.internal;frame-src',
      'http://a,b',
      "http://a'b",
      '',
    ]) {
      expect(parsePreviewOrigin(value)).toBeUndefined()
    }
  })
})

type Frame = { t: string; id?: number; [key: string]: unknown }

function solidPng(width: number, height: number, background: string) {
  return sharp({ create: { width, height, channels: 4, background } }).png().toBuffer()
}

async function expectSquareIcon(data: Buffer, size: number, center: number[], padded = false) {
  const { data: pixels, info } = await sharp(data).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  expect([info.width, info.height]).toEqual([size, size])
  const mid = Math.floor(size / 2) * (size + 1) * 4
  expect([...pixels.subarray(mid, mid + 4)]).toEqual(center)
  if (padded) expect(pixels[3]).toBe(0)
}

/** The desktop app's end of `claude web --stdio`. */
function stdioClient(overrides: Partial<WebServerConfig> = {}, spawnFixture?: (options: SpawnSessionOptions) => ChildProcess) {
  const input = new PassThrough()
  const output = new PassThrough()
  const r = start({ ...overrides, stdio: { input, output } }, spawnFixture)
  const frames: Frame[] = []
  const waiters: (() => void)[] = []
  let buffer = ''
  output.setEncoding('utf8')
  output.on('data', (chunk: string) => {
    buffer += chunk
    let newline: number
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      frames.push(JSON.parse(line.slice(STDIO_FRAME_PREFIX.length)) as Frame)
      waiters.splice(0).forEach(wake => wake())
    }
  })
  const next = async (match: (frame: Frame) => boolean): Promise<Frame> => {
    for (;;) {
      const index = frames.findIndex(match)
      if (index !== -1) return frames.splice(index, 1)[0]!
      await new Promise<void>(wake => waiters.push(wake))
    }
  }
  const write = (frame: Frame) => input.write(STDIO_FRAME_PREFIX + JSON.stringify(frame) + '\n')
  const origin = `http://${STDIO_HOST}`
  let id = 0
  const request = async (method: string, path: string, opts: { headers?: [string, string][]; body?: string } = {}) => {
    const n = ++id
    write({
      t: 'req',
      id: n,
      method,
      path,
      headers: [['host', STDIO_HOST], ...(opts.headers ?? [])],
      ...(opts.body !== undefined && { body: Buffer.from(opts.body).toString('base64') }),
    })
    const head = await next(f => f.id === n && f.t === 'res')
    const chunks: Buffer[] = []
    for (;;) {
      const frame = await next(f => f.id === n && (f.t === 'body' || f.t === 'end'))
      if (frame.t === 'end') break
      chunks.push(Buffer.from(frame.data as string, 'base64'))
    }
    const bytes = Buffer.concat(chunks)
    return { status: head.status as number, headers: new Map(head.headers as [string, string][]), body: bytes.toString(), bytes }
  }
  return { r, write, next, request, origin, nextId: () => ++id, input }
}

describe('claude web over stdio', () => {
  it('uses the configured root and distinct square icons in Web and Desktop at the same time', async () => {
    const previousConfig = process.env.CLAUDE_CONFIG_DIR
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'web-icons-')))
    process.env.CLAUDE_CONFIG_DIR = root
    try {
      for (const [mode, dimensions, color] of [
        ['web', [11, 11], '#00ff0080'],
        ['desktop', [12, 31], '#0000ff'],
      ] as const) {
        mkdirSync(join(root, mode))
        writeFileSync(join(root, mode, 'icon.png'), await solidPng(dimensions[0], dimensions[1], color))
      }
      const r = start({ configDir: undefined })
      const desktop = stdioClient({ configDir: undefined })
      const { brand_icon: desktopUrl } = JSON.parse((await desktop.request('GET', '/api/info?mode=web')).body)
      expect(desktopUrl).toMatch(/^\/api\/brand-icon\.png\?v=[0-9a-f]+$/)
      const { status, bytes } = await desktop.request('GET', desktopUrl, { headers: [['x-mode', 'web']] })
      expect(status).toBe(200)
      await expectSquareIcon(bytes, 31, [0, 0, 255, 255], true)
      const headers = { cookie: await signIn(r), 'x-mode': 'desktop' }
      const { brand_icon: webUrl } = await (await fetch(`${r.base}/api/info`, { headers })).json()
      expect(desktopUrl).not.toBe(webUrl)
      const web = await fetch(`${r.base}${webUrl}`, { headers })
      await expectSquareIcon(Buffer.from(await web.arrayBuffer()), 11, [0, 255, 0, 128])
    } finally {
      if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = previousConfig
    }
  })

  it('announces itself and serves the page with no cookie and no port', async () => {
    const c = stdioClient()
    expect(await c.next(f => f.t === 'ready')).toEqual({ t: 'ready' })
    // Lines without the prefix are not frames.
    c.input.write('stray output\n')
    const page = await c.request('GET', '/')
    expect(page.status).toBe(200)
    expect(page.body).toBe('<p>app</p>')
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'")
    const info = await c.request('GET', '/api/info')
    expect(JSON.parse(info.body)).toMatchObject({ local: true })
  })

  it('keeps the Host and Origin checks', async () => {
    const c = stdioClient()
    const post = (headers: [string, string][]) =>
      c.request('POST', '/api/sessions', { headers: [['content-type', 'application/json'], ...headers], body: '{}' })
    expect((await post([])).status).toBe(403)
    expect((await post([['origin', 'http://attacker.example']])).status).toBe(403)
    expect((await post([['origin', 'claude-app://app']])).status).toBe(403)
    const wrongHost = await c.request('GET', '/', { headers: [['host', 'attacker.example']] })
    expect(wrongHost.status).toBe(403)
    expect((await post([['origin', c.origin]])).status).toBe(200)
  })

  it('lists the built-in prefilled project but not neighboring private state or a configured lookalike', async () => {
    const configDir = join(realpathSync(mkdtempSync(join(tmpdir(), 'web-default-tree-'))), '.claude')
    const defaults = webWorkspaceOptions(configDir)
    const { workspace } = defaults
    const web = join(configDir, 'web')
    const uploadsDir = join(web, 'uploads')
    const sibling = join(web, 'workspace-other')
    const transcripts = join(configDir, 'projects')
    const subproject = join(workspace, 'src')
    for (const dir of [uploadsDir, sibling, transcripts, subproject, join(workspace, '.private')]) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(workspace, 'readme.txt'), 'fixture contents')
    writeFileSync(join(web, 'server.json'), 'fixture state')
    symlinkSync(uploadsDir, join(workspace, 'linked-uploads'), process.platform === 'win32' ? 'junction' : 'dir')
    const trusted = new Set<string>()
    const config = { configDir, uploadsDir, projectsDb: ':memory:', folderTrust: { isTrusted: (dir: string) => trusted.has(dir), save: (dir: string) => trusted.add(dir) } }
    const c = stdioClient({ ...config, ...defaults })
    const register = async (client: typeof c, cwd: string, trust?: boolean) => {
      const res = await client.request('POST', '/api/projects', {
        headers: [['origin', client.origin]], body: JSON.stringify({ name: 'Tree fixture', cwd, trust }),
      })
      expect(res.status).toBe(201)
      return `/api/projects/${(JSON.parse(res.body) as { id: string }).id}/tree`
    }
    const info = await c.request('GET', '/api/info')
    const advertised = JSON.parse(info.body) as { workspace: string; workspace_tree?: boolean }
    expect(advertised).toMatchObject({ workspace, workspace_tree: true })
    expect(info.headers.get('cache-control')).toBe('no-store')
    const path = await register(c, advertised.workspace)
    const root = await c.request('GET', path)
    expect(root.status).toBe(200)
    expect(JSON.parse(root.body)).toEqual({ entries: [{ name: 'src', type: 'directory' }, { name: 'readme.txt', type: 'file' }], truncated: false })
    expect(JSON.parse((await c.request('GET', await register(c, subproject, true))).body)).toEqual({ entries: [], truncated: false })
    for (const dir of [web, configDir, sibling, uploadsDir, transcripts, join(workspace, '.private')]) {
      const denied = await c.request('GET', await register(c, dir, true))
      expect(denied.status).toBe(404)
      expect(denied.body).toBe(JSON.stringify({ error: 'Workspace Files unavailable' }))
    }
    expect((await c.request('GET', `${path}?dir=linked-uploads`)).status).toBe(404)
    const configured = stdioClient({ ...config, ...webWorkspaceOptions(configDir, workspace) })
    expect((await configured.request('GET', await register(configured, workspace))).status).toBe(404)
    expect(c.r.spawned).toEqual([])
    const session = await c.request('POST', '/api/sessions', { headers: [['origin', c.origin]], body: '{}' })
    expect(session.status).toBe(200)
    const { session_id } = JSON.parse(session.body) as { session_id: string }
    const sessionTree = await c.request('GET', `/api/sessions/${session_id}/tree`)
    expect(sessionTree.status).toBe(root.status)
    expect(sessionTree.body).toBe(root.body)
    // An observed replacement cannot inherit the dedicated directory exception,
    // even if a new session later launches in that externally-created folder.
    renameSync(workspace, `${workspace}-prior`)
    mkdirSync(workspace)
    expect((await c.request('GET', path)).status).toBe(404)
    const externalSession = await c.request('POST', '/api/sessions', { headers: [['origin', c.origin]], body: '{}' })
    expect(externalSession.status).toBe(200)
    const { session_id: externalSessionId } = JSON.parse(externalSession.body) as { session_id: string }
    expect((await c.request('GET', `/api/sessions/${externalSessionId}/tree`)).status).toBe(404)

    // When the workspace is genuinely absent (ENOENT) and the server itself
    // recreates it for a new default session, the cache refreshes immediately
    // while prior session bindings stay invalidated.
    rmSync(workspace, { recursive: true, force: true })
    const recreatedSession = await c.request('POST', '/api/sessions', { headers: [['origin', c.origin]], body: '{}' })
    expect(recreatedSession.status).toBe(200)
    writeFileSync(join(workspace, 'recreated.txt'), 'fresh')
    const { session_id: recreatedSessionId } = JSON.parse(recreatedSession.body) as { session_id: string }
    const recreatedTree = await c.request('GET', `/api/sessions/${recreatedSessionId}/tree`)
    expect(recreatedTree.status).toBe(200)
    expect(JSON.parse(recreatedTree.body)).toEqual({
      entries: [{ name: 'recreated.txt', type: 'file' }],
      truncated: false,
    })
    expect((await c.request('GET', `/api/sessions/${session_id}/tree`)).status).toBe(404)

    // Fresh first-launch boot before `<configDir>/web/workspace` exists on disk.
    rmSync(workspace, { recursive: true, force: true })
    const freshBoot = stdioClient({ ...config, ...defaults })
    const firstLaunchSession = await freshBoot.request('POST', '/api/sessions', {
      headers: [['origin', freshBoot.origin]],
      body: '{}',
    })
    expect(firstLaunchSession.status).toBe(200)
    writeFileSync(join(workspace, 'first-boot.txt'), 'ok')
    const { session_id: firstLaunchId } = JSON.parse(firstLaunchSession.body) as { session_id: string }
    const firstLaunchTree = await freshBoot.request('GET', `/api/sessions/${firstLaunchId}/tree`)
    expect(firstLaunchTree.status).toBe(200)
    expect(JSON.parse(firstLaunchTree.body)).toEqual({
      entries: [{ name: 'first-boot.txt', type: 'file' }],
      truncated: false,
    })
  })

  it('uses each admitted active session launch cwd without falling back on resume or project roots', async () => {
    const trusted = new Set<string>()
    const c = stdioClient({ projectsDb: ':memory:', folderTrust: { isTrusted: dir => trusted.has(dir), save: dir => trusted.add(dir) } })
    const project = join(c.r.workspace, 'repo')
    const worktree = join(project, '.claude', 'worktrees', 'branch')
    const sibling = join(c.r.workspace, 'other')
    mkdirSync(worktree, { recursive: true })
    mkdirSync(sibling)
    writeFileSync(join(project, 'parent.txt'), '')
    writeFileSync(join(worktree, 'branch.txt'), '')
    writeFileSync(join(sibling, 'other.txt'), '')
    const post = (path: string, data: object) => c.request('POST', path, {
      headers: [['origin', c.origin]], body: JSON.stringify(data),
    })
    const registered = await post('/api/projects', { name: 'Parent', cwd: project, trust: true })
    expect(registered.status).toBe(201)
    const a = await post('/api/sessions', { cwd: worktree, trust: true })
    expect(a.status).toBe(200)
    expect((await post('/api/sessions', { cwd: sibling })).status).toBe(409)
    const b = await post('/api/sessions', { cwd: sibling, trust: true })
    expect(b.status).toBe(200)
    const tree = (id: string) => `/api/sessions/${id}/tree`
    const aId = (JSON.parse(a.body) as { session_id: string }).session_id
    const bId = (JSON.parse(b.body) as { session_id: string }).session_id
    const aTree = await c.request('GET', tree(aId))
    const bTree = await c.request('GET', tree(bId))
    expect(JSON.parse(aTree.body)).toEqual({ entries: [{ name: 'branch.txt', type: 'file' }], truncated: false })
    expect(JSON.parse(bTree.body)).toEqual({ entries: [{ name: 'other.txt', type: 'file' }], truncated: false })
    expect((await c.request('GET', `${tree(aId)}?cwd=${encodeURIComponent(sibling)}`)).status).toBe(400)
    expect((await c.request('PATCH', `/api/sessions/${bId}/meta`, { headers: [['origin', c.origin]], body: '{"archived":true}' })).status).toBe(200)
    expect((await c.request('GET', tree(bId))).status).toBe(404)
    expect((await c.request('DELETE', `/api/sessions/${aId}`, { headers: [['origin', c.origin]] })).status).toBe(204)
    expect((await c.request('GET', tree(aId))).status).toBe(404)
    expect((await post('/api/sessions', { resume: aId, cwd: sibling })).status).toBe(200)
    expect((await c.request('GET', tree(aId))).status).toBe(404)
    const temp = await post('/api/sessions', { temporary: true })
    expect(temp.status).toBe(200)
    expect((await c.request('GET', tree((JSON.parse(temp.body) as { session_id: string }).session_id))).status).toBe(404)
  })

  it('keeps coordinator reuse bound to its original generation and refuses tree reads while stopping', async () => {
    const stopRequested = Promise.withResolvers<void>()
    let holdStop = true
    let finishStop = () => {}
    const c = stdioClient({ projectsDb: ':memory:' }, () => {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
      const finish = () => {
        child.stdout.end()
        child.stderr.end()
        child.emit('close', 0, null)
      }
      return Object.assign(child, { kill: () => {
        if (holdStop) {
          finishStop = finish
          stopRequested.resolve()
        } else finish()
        return true
      } }) as unknown as ChildProcess
    })
    const api = (method: string, path: string, body?: object) => c.request(method, path, {
      headers: [['origin', c.origin]], ...(body && { body: JSON.stringify(body) }),
    })
    try {
      writeFileSync(join(c.r.workspace, 'fixture.txt'), '')
      const project = await api('POST', '/api/projects', { name: 'Lifecycle', cwd: c.r.workspace })
      expect(project.status).toBe(201)
      const coordinator = `/api/projects/${(JSON.parse(project.body) as { id: string }).id}/coordinator`
      const opened = await api('POST', coordinator)
      const { session_id: id } = JSON.parse(opened.body) as { session_id: string }
      const treePath = `/api/sessions/${id}/tree`
      const available = (JSON.parse((await c.request('GET', '/api/info')).body) as { workspace_tree: boolean }).workspace_tree
      expect((await c.request('GET', treePath)).status).toBe(available ? 200 : 404)
      expect(JSON.parse((await api('POST', coordinator)).body)).toMatchObject({ session_id: id })
      expect(c.r.spawned).toHaveLength(1)
      const stopping = api('DELETE', `/api/sessions/${id}`)
      await stopRequested.promise
      expect((await c.request('GET', treePath)).status).toBe(404)
      expect(JSON.parse((await api('POST', coordinator)).body)).toMatchObject({ session_id: id })
      expect((await c.request('GET', treePath)).status).toBe(404)
      expect(c.r.spawned).toHaveLength(1)
      holdStop = false
      finishStop()
      expect((await stopping).status).toBe(204)
      const otherCwd = join(c.r.workspace, 'resumed')
      mkdirSync(otherCwd)
      // Model the interval between the coordinator's initial lookup and create(): the ID
      // has been reused for a cold resume, while the coordinator lookup still sees a miss.
      const lookup = spyOn(c.r.manager, 'get').mockImplementationOnce(() => {
        c.r.manager.create({ resume: id, cwd: otherCwd })
        return undefined
      })
      try {
        expect(JSON.parse((await api('POST', coordinator)).body)).toEqual({ session_id: id, work_dir: otherCwd })
      } finally {
        lookup.mockRestore()
      }
      expect(c.r.spawned).toHaveLength(2)
      expect((await c.request('GET', treePath)).status).toBe(404)
    } finally {
      if (holdStop) { holdStop = false; finishStop() }
    }
  })

  it('lists a registered project over the shared stdio route without opening a coordinator', async () => {
    const c = stdioClient({ projectsDb: ':memory:' })
    writeFileSync(join(c.r.workspace, 'notes.txt'), 'not returned')
    const created = await c.request('POST', '/api/projects', {
      headers: [['origin', c.origin]], body: JSON.stringify({ name: 'Desktop fixture', cwd: c.r.workspace }),
    })
    expect(created.status).toBe(201)
    const { id } = JSON.parse(created.body) as { id: string }
    const path = `/api/projects/${id}/tree`
    const response = await c.request('GET', path)
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ entries: [{ name: 'notes.txt', type: 'file' }], truncated: false })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect((await c.request('GET', path, { headers: [['origin', 'null']] })).status).toBe(403)
    const canceled = c.nextId()
    c.write({ t: 'req', id: canceled, method: 'GET', path, headers: [['host', STDIO_HOST]] })
    c.write({ t: 'cancel', id: canceled })
    expect((await c.next(f => f.id === canceled && f.t === 'res')).status).toBe(404)
    await c.next(f => f.id === canceled && f.t === 'end')
    expect((await c.request('GET', path)).status).toBe(response.status)
    expect(c.r.spawned).toEqual([])
  })

  it('relays a session socket and refuses a second one', async () => {
    const c = stdioClient()
    const created = await c.request('POST', '/api/sessions', {
      headers: [['origin', c.origin]],
      body: '{}',
    })
    const { session_id: id } = JSON.parse(created.body) as { session_id: string }
    const path = `/api/sessions/${id}/ws`
    const headers: [string, string][] = [['host', STDIO_HOST], ['origin', c.origin]]

    const rejected = c.nextId()
    c.write({ t: 'ws', id: rejected, path, headers: [['host', STDIO_HOST], ['origin', 'http://attacker.example']] })
    expect(await c.next(f => f.id === rejected)).toMatchObject({ t: 'wsclose', code: 1006, reason: 'Forbidden' })

    const ws = c.nextId()
    c.write({ t: 'ws', id: ws, path, headers })
    expect(await c.next(f => f.id === ws)).toMatchObject({ t: 'wsopen' })
    c.write({
      t: 'wsmsg',
      id: ws,
      data: JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }) + '\n',
    })
    const reply = await c.next(f => f.id === ws && f.t === 'wsmsg')
    expect(JSON.parse(reply.data as string)).toMatchObject({ type: 'result', result: `hi in ${c.r.workspace}` })

    const second = c.nextId()
    c.write({ t: 'ws', id: second, path, headers })
    expect(await c.next(f => f.id === second)).toMatchObject({ t: 'wsclose', code: 1006, reason: 'Session is open in another tab' })

    // Once the app closes the first socket the session can be attached again.
    c.write({ t: 'wsclose', id: ws })
    const third = c.nextId()
    c.write({ t: 'ws', id: third, path, headers })
    expect(await c.next(f => f.id === third)).toMatchObject({ t: 'wsopen' })
  })
})

describe('session config and profiles (#796)', () => {
  const setup = async () => {
    const r = start()
    const headers = { cookie: await signIn(r), origin: r.origin }
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${r.base}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) })
      return { status: res.status, json: (res.status === 204 ? undefined : await res.json()) as Record<string, any> }
    }
    const waitFor = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(10)
      expect(check()).toBe(true)
    }
    mkdirSync(join(r.configDir, 'web'), { recursive: true })
    writeFileSync(join(r.configDir, 'web', 'channels.json'), JSON.stringify({ channels: ['plugin:telegram@claude-plugins-official'] }))
    return { r, call, waitFor }
  }

  it('creates, edits, lists and deletes profiles, refusing configs it cannot pass on', async () => {
    const { call } = await setup()
    expect((await call('GET', '/api/session-profiles')).json).toEqual([])
    const created = await call('POST', '/api/session-profiles', { name: 'Quiet', config: { hooks: false } })
    expect(created.status).toBe(201)
    const id = created.json.id as string
    expect((await call('POST', '/api/session-profiles', { name: 'Bad', config: { plugins: { 'no-marketplace': true } } })).status).toBe(400)
    expect((await call('POST', '/api/session-profiles', { name: 'Bad', config: { extra: 1 } })).status).toBe(400)
    expect((await call('PATCH', `/api/session-profiles/${id}`, { config: { channels: [] } })).json).toMatchObject({ name: 'Quiet', config: { channels: [] } })
    expect((await call('PATCH', '/api/session-profiles/missing', { name: 'x' })).status).toBe(404)
    expect((await call('GET', '/api/session-profiles')).json.map((p: { name: string }) => p.name)).toEqual(['Quiet'])
    expect((await call('DELETE', `/api/session-profiles/${id}`)).status).toBe(204)
    expect((await call('DELETE', `/api/session-profiles/${id}`)).status).toBe(404)
  })

  it('starts a session without a config as before, and one with a profile on its own --channels and --settings', async () => {
    const { r, call } = await setup()
    const plain = await call('POST', '/api/sessions', {})
    expect(r.spawned[0]!.channels).toEqual(['plugin:telegram@claude-plugins-official'])
    expect(r.spawned[0]!.settings).toBeUndefined()
    expect((await call('GET', `/api/sessions/${plain.json.session_id}/config`)).json).toEqual({ profile_id: null, overrides: {}, effective: {} })

    const profile = (await call('POST', '/api/session-profiles', { name: 'P', config: { plugins: { 'a@m': false }, channels: [] } })).json
    expect((await call('POST', '/api/sessions', { profile_id: 'missing' })).status).toBe(400)
    const configured = await call('POST', '/api/sessions', { profile_id: profile.id, config: { mcp: { github: false }, hooks: false } })
    expect(configured.status).toBe(200)
    expect(r.spawned[1]!.channels).toBeUndefined()
    expect(JSON.parse(r.spawned[1]!.settings!)).toEqual({ enabledPlugins: { 'a@m': false }, sessionMcpServers: { github: false }, disableAllHooks: true })
    expect((await call('GET', `/api/sessions/${configured.json.session_id}/config`)).json).toEqual({
      profile_id: profile.id,
      overrides: { mcp: { github: false }, hooks: false },
      effective: { plugins: { 'a@m': false }, mcp: { github: false }, channels: [], hooks: false },
    })
  })

  it('hot-reloads a running session in-process with a changed config without restarting', async () => {
    const { r, call, waitFor } = await setup()
    const { session_id: id } = (await call('POST', '/api/sessions', { model: 'opus' })).json
    const written: Record<string, unknown>[] = []
    const origWrite = r.manager.write.bind(r.manager)
    spyOn(r.manager, 'write').mockImplementation((sid, data) => {
      for (const line of data.split('\n').filter(Boolean)) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>
          if (sid === id && parsed.type === 'control_request') written.push(parsed)
        } catch {
          // ignore
        }
      }
      origWrite(sid, data)
    })
    const put = await call('PUT', `/api/sessions/${id}/config`, { profile_id: null, overrides: { channels: ['plugin:fakechat@lab'], hooks: false } })
    expect(put.json).toMatchObject({ applied: 'hot_reloaded', restart: null, effective: { channels: ['plugin:fakechat@lab'], hooks: false } })
    await waitFor(() =>
      written.some(m => (m.request as { subtype?: string })?.subtype === 'apply_session_config'),
    )
    expect(r.spawned.length).toBe(1)
    const req = written.find(m => (m.request as { subtype?: string })?.subtype === 'apply_session_config')!.request
    expect(req).toMatchObject({
      subtype: 'apply_session_config',
      channels: ['plugin:fakechat@lab'],
      settings_json: '{"disableAllHooks":true}',
    })
    expect(r.manager.channelHolds().map(h => h.channel)).toEqual(['plugin:fakechat@lab'])

    expect((await call('PUT', `/api/sessions/${id}/config`, { profile_id: 'missing', overrides: {} })).status).toBe(400)
    expect((await call('PUT', `/api/sessions/${id}/config`, { overrides: {} })).status).toBe(400)
  })

  it('starts the coordinator with its project\'s profile and hot-reloads it when the profile changes', async () => {
    const { r, call, waitFor } = await setup()
    const profile = (await call('POST', '/api/session-profiles', { name: 'P', config: { hooks: false } })).json
    expect((await call('POST', '/api/projects', { name: 'X', cwd: r.workspace, coordinator_profile_id: 'missing' })).status).toBe(400)
    const project = (await call('POST', '/api/projects', { name: 'X', cwd: r.workspace, coordinator_profile_id: profile.id })).json
    expect(project.coordinator_profile_id).toBe(profile.id)
    const { session_id: coordinator } = (await call('POST', `/api/projects/${project.id}/coordinator`)).json
    expect(r.spawned[0]!.settings).toBe('{"disableAllHooks":true}')
    expect(r.spawned[0]!.channels).toEqual(['plugin:telegram@claude-plugins-official'])
    // Its config is the project's, not its own.
    expect((await call('PUT', `/api/sessions/${coordinator}/config`, { profile_id: null, overrides: {} })).status).toBe(400)

    const written: Record<string, unknown>[] = []
    const origWrite = r.manager.write.bind(r.manager)
    spyOn(r.manager, 'write').mockImplementation((sid, data) => {
      for (const line of data.split('\n').filter(Boolean)) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>
          if (sid === coordinator && parsed.type === 'control_request') written.push(parsed)
        } catch {
          // ignore
        }
      }
      origWrite(sid, data)
    })
    const cfgRequests = () =>
      written.filter(m => (m.request as { subtype?: string })?.subtype === 'apply_session_config')

    await call('PATCH', `/api/projects/${project.id}`, { coordinator_profile_id: null })
    await waitFor(() => cfgRequests().length === 1)
    expect(r.spawned.length).toBe(1)
    expect(cfgRequests()[0]!.request).toMatchObject({
      subtype: 'apply_session_config',
      settings_json: null,
      channels: ['plugin:telegram@claude-plugins-official'],
    })

    // Editing or deleting a profile hot-reloads the coordinator referencing it without restarting.
    await call('PATCH', `/api/projects/${project.id}`, { coordinator_profile_id: profile.id })
    await waitFor(() => cfgRequests().length === 2)
    await call('DELETE', `/api/session-profiles/${profile.id}`)
    await waitFor(() => cfgRequests().length === 3)
    expect(r.spawned.length).toBe(1)
    expect(cfgRequests()[2]!.request).toMatchObject({
      subtype: 'apply_session_config',
      settings_json: null,
    })
    expect((await call('GET', '/api/projects')).json[0].coordinator_profile_id).toBeNull()
  })
})

describe('model discovery and transcript-backed workspace files', () => {
  it('awaits in-flight gateway model discovery on GET /api/models', async () => {
    const gatewayDir = realpathSync(mkdtempSync(join(tmpdir(), 'web-models-')))
    const cacheFile = join(gatewayDir, 'gateway-models.json')
    const gateway = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        if (new URL(req.url).pathname === '/v1/models') {
          return Response.json({
            data: [{ id: 'kimi-k3', display_name: 'Kimi K3', max_input_tokens: 256_000 }],
          })
        }
        return new Response('Not found', { status: 404 })
      },
    })
    const keys = [
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_USE_OPENAI',
      'CLAUDE_CODE_USE_GEMINI',
      'CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY',
      'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
    ] as const
    const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]))
    const { CACHE_PATHS } = await import('../utils/cachePaths.js')
    const cacheSpy = spyOn(CACHE_PATHS, 'gatewayModels').mockReturnValue(cacheFile)
    const { fetchBootstrapData } = await import('../services/api/bootstrap.js')
    try {
      for (const k of keys) delete process.env[k]
      process.env.ANTHROPIC_BASE_URL = gateway.url.origin
      process.env.ANTHROPIC_API_KEY = 'sk-ant-web-gateway-test'
      process.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = '1'
      const c = stdioClient({ discoverModels: true })
      // Fire-and-forget startup bootstrap race, just like `claude web --stdio` in webCommand.ts.
      void fetchBootstrapData()
      const res = await c.request('GET', '/api/models')
      expect(res.status).toBe(200)
      const body = JSON.parse(res.body) as { models: { value: string; displayName: string }[] }
      expect(body.models.some(m => m.value === 'kimi-k3' && m.displayName === 'Kimi K3')).toBe(true)
    } finally {
      cacheSpy.mockRestore()
      gateway.stop(true)
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
      }
      rmSync(gatewayDir, { recursive: true, force: true })
    }
  })

  it('serves workspace tree and relative file reads for cold historical and resumed sessions with verified transcripts', async () => {
    const trusted = new Set<string>()
    const c = stdioClient({
      projectsDb: ':memory:',
      folderTrust: { isTrusted: dir => trusted.has(dir), save: dir => trusted.add(dir) },
    })
    const priorConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = c.r.configDir
    try {
      const repo = join(c.r.workspace, 'repo')
      mkdirSync(join(repo, 'src'), { recursive: true })
      writeFileSync(join(repo, 'README.md'), 'hello workspace\n')
      writeFileSync(join(repo, 'src', 'app.ts'), 'export const x = 1\n')
      trusted.add(repo)

      const sid = '11111111-2222-4333-8444-555555555555'
      const projectDir = join(c.r.configDir, 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(projectDir, { recursive: true })
      writeFileSync(
        join(projectDir, `${sid}.jsonl`),
        JSON.stringify({
          type: 'user',
          sessionId: sid,
          cwd: repo,
          uuid: 'a0000000-0000-4000-8000-000000000001',
          message: { role: 'user', content: 'read @README.md' },
        }) + '\n',
      )

      // Cold historical session (no running child in SessionManager)
      const coldTree = await c.request('GET', `/api/sessions/${sid}/tree`)
      expect(coldTree.status).toBe(200)
      expect(JSON.parse(coldTree.body)).toEqual({
        entries: [
          { name: 'src', type: 'directory' },
          { name: 'README.md', type: 'file' },
        ],
        truncated: false,
      })

      // Relative path resolution on GET /api/files/:id?path=
      const relFile = await c.request('GET', `/api/files/${sid}?path=${encodeURIComponent('README.md')}`)
      expect(relFile.status).toBe(200)
      expect(relFile.body).toBe('hello workspace\n')
      const traversal = await c.request('GET', `/api/files/${sid}?path=${encodeURIComponent('../outside.txt')}`)
      expect(traversal.status).toBe(404)

      // Resumed live session keeps workspace tree access
      const resumed = await c.request('POST', '/api/sessions', {
        headers: [['origin', c.origin]],
        body: JSON.stringify({ resume: sid, cwd: repo }),
      })
      expect(resumed.status).toBe(200)
      const liveTree = await c.request('GET', `/api/sessions/${sid}/tree`)
      expect(liveTree.status).toBe(200)
      expect(JSON.parse(liveTree.body)).toEqual(JSON.parse(coldTree.body))

      // Chained transcript on an untrusted directory still denies workspace tree,
      // while allowing GET /api/files/:id?path= for relative tool_use file_path entries.
      const untrustedDir = join(c.r.workspace, 'untrusted-notes')
      mkdirSync(untrustedDir, { recursive: true })
      writeFileSync(join(untrustedDir, 'note.txt'), 'relative tool file\n')
      const sid2 = '22222222-3333-4444-8555-666666666666'
      const untrustedProjectDir = join(c.r.configDir, 'projects', untrustedDir.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(untrustedProjectDir, { recursive: true })
      const ts = new Date().toISOString()
      const u1 = 'b0000000-0000-4000-8000-000000000001'
      const u2 = 'b0000000-0000-4000-8000-000000000002'
      const u3 = 'b0000000-0000-4000-8000-000000000003'
      writeFileSync(
        join(untrustedProjectDir, `${sid2}.jsonl`),
        [
          JSON.stringify({ type: 'user', sessionId: sid2, cwd: untrustedDir, uuid: u1, parentUuid: null, timestamp: ts, message: { role: 'user', content: 'read @note.txt' } }),
          JSON.stringify({ type: 'assistant', sessionId: sid2, cwd: untrustedDir, uuid: u2, parentUuid: u1, timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'note.txt' } }] } }),
          JSON.stringify({ type: 'user', sessionId: sid2, cwd: untrustedDir, uuid: u3, parentUuid: u2, timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'relative tool file\n' }] } }),
        ].join('\n') + '\n',
      )
      expect((await c.request('GET', `/api/sessions/${sid2}/tree`)).status).toBe(404)
      const relToolRead = await c.request('GET', `/api/files/${sid2}?path=${encodeURIComponent('note.txt')}`)
      expect(relToolRead.status).toBe(200)
      expect(relToolRead.body).toBe('relative tool file\n')

      // Cross-directory + compacted transcript: cold /tree works, /messages returns latest cwd (dirB),
      // resuming with either transcript dir (dirA or dirB) keeps /tree 200 (while forged dirC stays 404),
      // and session restart keeps /tree available during child replacement while stopping returns 404.
      const dirA = join(c.r.workspace, 'cross-a')
      const dirB = join(c.r.workspace, 'cross-b')
      const dirC = join(c.r.workspace, 'cross-unreferenced')
      mkdirSync(dirA, { recursive: true })
      mkdirSync(dirB, { recursive: true })
      mkdirSync(dirC, { recursive: true })
      writeFileSync(join(dirA, 'a.txt'), 'from A\n')
      writeFileSync(join(dirB, 'b.txt'), 'from B\n')
      trusted.add(dirA)
      trusted.add(dirB)
      trusted.add(dirC)
      const sidCross = '44444444-5555-4666-8777-888888888888'
      const crossProjDir = join(c.r.configDir, 'projects', dirA.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(crossProjDir, { recursive: true })
      const c1 = 'c1000000-0000-4000-8000-000000000001'
      const c2 = 'c1000000-0000-4000-8000-000000000002'
      const c3 = 'c1000000-0000-4000-8000-000000000003'
      writeFileSync(
        join(crossProjDir, `${sidCross}.jsonl`),
        [
          JSON.stringify({ type: 'user', sessionId: sidCross, cwd: dirA, uuid: c1, parentUuid: null, timestamp: ts, message: { role: 'user', content: 'start in A' } }),
          JSON.stringify({ type: 'system', subtype: 'compact_boundary', sessionId: sidCross, cwd: dirA, uuid: c2, parentUuid: c1, logicalParentUuid: c1, timestamp: ts }),
          JSON.stringify({ type: 'user', sessionId: sidCross, cwd: dirB, uuid: c3, parentUuid: c2, timestamp: ts, message: { role: 'user', content: 'continue in B' } }),
        ].join('\n') + '\n',
      )

      const histPage = await c.request('GET', `/api/history/${sidCross}/messages?limit=50`)
      expect(histPage.status).toBe(200)
      expect((JSON.parse(histPage.body) as { cwd?: string }).cwd).toBe(dirB)

      const coldCrossTree = await c.request('GET', `/api/sessions/${sidCross}/tree`)
      expect(coldCrossTree.status).toBe(200)
      expect(JSON.parse(coldCrossTree.body)).toEqual({ entries: [{ name: 'b.txt', type: 'file' }], truncated: false })

      const resumedCross = await c.request('POST', '/api/sessions', {
        headers: [['origin', c.origin]],
        body: JSON.stringify({ resume: sidCross, cwd: dirA }),
      })
      expect(resumedCross.status).toBe(200)
      const resumedTreeA = await c.request('GET', `/api/sessions/${sidCross}/tree`)
      expect(resumedTreeA.status).toBe(200)
      expect(JSON.parse(resumedTreeA.body)).toEqual({ entries: [{ name: 'a.txt', type: 'file' }], truncated: false })

      // Simulate restart child replacement window (killed = true, queued = []) vs stopping.
      const activeCrossSession = c.r.manager.get(sidCross) as { process: { killed: boolean }; queued?: string[] }
      activeCrossSession.process.killed = true
      activeCrossSession.queued = []
      expect((await c.request('GET', `/api/sessions/${sidCross}/tree`)).status).toBe(200)
      activeCrossSession.process.killed = false
      activeCrossSession.queued = undefined
      expect((await c.request('DELETE', `/api/sessions/${sidCross}`, { headers: [['origin', c.origin]] })).status).toBe(204)

      // Resuming with unreferenced dirC must still reject /tree.
      const forged = await c.request('POST', '/api/sessions', {
        headers: [['origin', c.origin]],
        body: JSON.stringify({ resume: sidCross, cwd: dirC }),
      })
      expect(forged.status).toBe(200)
      expect((await c.request('GET', `/api/sessions/${sidCross}/tree`)).status).toBe(404)
    } finally {
      if (priorConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = priorConfigDir
    }
  })
})

describe('interactive PTY web terminals', () => {
  it('opens a PTY in the workspace, runs input, returns rendered screen, and closes cleanly', async () => {
    const trusted = new Set<string>()
    const c = stdioClient({
      projectsDb: ':memory:',
      folderTrust: { isTrusted: dir => trusted.has(dir), save: dir => trusted.add(dir) },
    })

    // Refuses untrusted folder outside workspace.
    const untrustedDir = realpathSync(mkdtempSync(join(tmpdir(), 'web-term-untrusted-')))
    try {
      const denied = await c.request('POST', '/api/terminals', {
        headers: [['origin', c.origin]],
        body: JSON.stringify({ cwd: untrustedDir }),
      })
      expect(denied.status).toBe(403)
    } finally {
      rmSync(untrustedDir, { recursive: true, force: true })
    }

    const opened = await c.request('POST', '/api/terminals', {
      headers: [['origin', c.origin]],
      body: JSON.stringify({ cols: 80, rows: 24 }),
    })
    expect(opened.status).toBe(201)
    const snap = JSON.parse(opened.body) as {
      id: string
      state: string
      screen: { lines: { text: string }[][] }
    }
    expect(snap.id).toMatch(/^term-\d+$/)
    expect(snap.state).toBe('running')

    const sent = await c.request('POST', `/api/terminals/${snap.id}/input`, {
      headers: [['origin', c.origin]],
      body: JSON.stringify({ data: 'echo __WEB_PTY_OK__\r' }),
    })
    expect(sent.status).toBe(200)

    let screenText = ''
    for (let i = 0; i < 40; i++) {
      const polled = await c.request('GET', `/api/terminals/${snap.id}`)
      expect(polled.status).toBe(200)
      const body = JSON.parse(polled.body) as { screen: { lines: { text: string }[][] } }
      screenText = body.screen.lines.map(l => l.map(s => s.text).join('')).join('\n')
      if (screenText.includes('__WEB_PTY_OK__')) break
      await new Promise(r => setTimeout(r, 50))
    }
    expect(screenText).toContain('__WEB_PTY_OK__')

    const closed = await c.request('DELETE', `/api/terminals/${snap.id}`, {
      headers: [['origin', c.origin]],
    })
    expect(closed.status).toBe(204)

    const afterClose = await c.request('POST', `/api/terminals/${snap.id}/input`, {
      headers: [['origin', c.origin]],
      body: JSON.stringify({ data: 'pwd\r' }),
    })
    expect(afterClose.status).toBe(409)
  })
})

describe('branch and background fork endpoint', () => {
  it('branches with collision-free names, copies settings/config/projectId, and spawns background /fork sessions', async () => {
    const prior = process.env.CLAUDE_CONFIG_DIR
    const r = start()
    process.env.CLAUDE_CONFIG_DIR = r.configDir
    try {
      const headers = { cookie: await signIn(r), origin: r.origin }
      const call = async (method: string, path: string, body?: unknown) => {
        const res = await fetch(`${r.base}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) })
        return { status: res.status, json: (res.status === 204 ? undefined : await res.json()) as Record<string, any> }
      }
      mkdirSync(join(r.workspace, '.git'))

      const profile = (await call('POST', '/api/session-profiles', { name: 'ForkProf', config: { hooks: false } })).json
      const project = (await call('POST', '/api/projects', { name: 'ForkProj', cwd: r.workspace })).json
      const created = await call('POST', '/api/sessions', {
        cwd: r.workspace,
        model: 'claude-opus-5-5',
        effort: 'high',
        permission_mode: 'acceptEdits',
        profile_id: profile.id,
        config: { channels: [] },
      })
      expect(created.status).toBe(200)
      const sid = created.json.session_id as string
      await call('PATCH', `/api/sessions/${sid}/meta`, { title: 'Seed chat', project_id: project.id })

      const transcriptDir = join(r.configDir, 'projects', sanitizePath(r.workspace))
      mkdirSync(transcriptDir, { recursive: true })
      const entries = [
        { type: 'user', sessionId: sid, cwd: r.workspace, uuid: 'b0000000-0000-4000-8000-000000000001', parentUuid: null, timestamp: '2026-11-02T00:00:00.000Z', message: { role: 'user', content: 'first prompt' } },
        { type: 'assistant', sessionId: sid, cwd: r.workspace, uuid: 'b0000000-0000-4000-8000-000000000002', parentUuid: 'b0000000-0000-4000-8000-000000000001', timestamp: '2026-11-02T00:00:01.000Z', message: { id: 'msg_1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'first reply' }] } },
        { type: 'user', sessionId: sid, cwd: r.workspace, uuid: 'b0000000-0000-4000-8000-000000000003', parentUuid: 'b0000000-0000-4000-8000-000000000002', timestamp: '2026-11-02T00:00:02.000Z', message: { role: 'user', content: 'second prompt' } },
        { type: 'assistant', sessionId: sid, cwd: r.workspace, uuid: 'b0000000-0000-4000-8000-000000000004', parentUuid: 'b0000000-0000-4000-8000-000000000003', timestamp: '2026-11-02T00:00:03.000Z', message: { id: 'msg_2', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'second reply' }] } },
      ]
      writeFileSync(join(transcriptDir, `${sid}.jsonl`), entries.map(e => JSON.stringify(e)).join('\n') + '\n')

      // 1. Branch up to msg_1 -> "Seed chat (Branch)" + inherits settings, config, and project_id
      const branch1 = await call('POST', `/api/history/${sid}/fork`, { message_id: 'msg_1' })
      expect(branch1.status).toBe(200)
      expect(branch1.json.title).toBe('Seed chat (Branch)')
      const b1Id = branch1.json.session_id as string

      const b1Msgs = await call('GET', `/api/history/${b1Id}/messages`)
      expect(b1Msgs.status).toBe(200)
      expect(b1Msgs.json.settings).toMatchObject({ model: 'claude-opus-5-5', effort: 'high', permission_mode: 'acceptEdits' })
      expect(JSON.stringify(b1Msgs.json.messages)).not.toContain('second prompt')
      expect((await call('GET', `/api/sessions/${b1Id}/config`)).json).toMatchObject({
        profile_id: profile.id,
        overrides: { channels: [] },
      })
      const sb = await call('GET', '/api/sidebar')
      expect(sb.json.sessions).toContainEqual(expect.objectContaining({ id: b1Id, title: 'Seed chat (Branch)', projectId: project.id }))

      // 2. Custom title branch & full-session branch (omitting message_id) collides cleanly -> "Seed chat (Branch 2)"
      const customBranch = await call('POST', `/api/history/${sid}/fork`, { message_id: 'msg_1', title: 'Experiment A' })
      expect(customBranch.status).toBe(200)
      expect(customBranch.json.title).toBe('Experiment A')

      const fullBranch = await call('POST', `/api/history/${sid}/fork`, {})
      expect(fullBranch.status).toBe(200)
      expect(fullBranch.json.title).toBe('Seed chat (Branch 2)')
      const fullMsgs = await call('GET', `/api/history/${fullBranch.json.session_id}/messages`)
      expect(JSON.stringify(fullMsgs.json.messages)).toContain('second reply')

      // 3. Background /fork inside a git repo passes EnterWorktree checkoutNotice and delivers initial prompt
      const spawnedBefore = r.spawned.length
      const bg = await call('POST', `/api/history/${sid}/fork`, { message_id: 'msg_1', background: true, prompt: 'bg check' })
      expect(bg.status).toBe(200)
      expect(bg.json).toMatchObject({ title: 'Seed chat ⑂ bg check', running: true })
      const bgId = bg.json.session_id as string
      expect(r.spawned.length).toBe(spawnedBefore + 1)
      const bgSpawn = r.spawned.at(-1)!
      expect(bgSpawn).toMatchObject({
        sessionId: bgId,
        resume: true,
        model: 'claude-opus-5-5',
        effort: 'high',
        permissionMode: 'acceptEdits',
      })
      expect(bgSpawn.appendSystemPrompt).toContain('EnterWorktree')
      const runningList = (await (await fetch(`${r.base}/api/sessions`, { headers })).json()) as { id: string }[]
      expect(runningList.some(s => s.id === bgId)).toBe(true)

      // Attaching WebSocket to the background session replays the FAKE_CHILD response to 'bg check'
      const ws = new WebSocket(`${r.base.replace(/^http/, 'ws')}/api/sessions/${bgId}/ws`, {
        headers: { cookie: headers.cookie, origin: r.origin },
      } as unknown as string[])
      const lines: string[] = []
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout waiting for background fork reply')), 5000)
        ws.addEventListener('message', ev => {
          const text = String(ev.data)
          lines.push(text)
          if (text.includes('bg check in ')) {
            clearTimeout(timer)
            resolve()
          }
        })
        ws.addEventListener('error', () => {
          clearTimeout(timer)
          reject(new Error('ws error'))
        })
      })
      ws.close()
      expect(lines.some(l => l.includes('bg check in '))).toBe(true)
    } finally {
      if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prior
    }
  })

  it('supports branch and background fork over stdio transport used by Desktop', async () => {
    const prior = process.env.CLAUDE_CONFIG_DIR
    const c = stdioClient({ projectsDb: ':memory:' })
    process.env.CLAUDE_CONFIG_DIR = c.r.configDir
    try {
      const id = 'bbbbbbbb-2222-4333-8444-555555555555'
      const transcriptDir = join(c.r.configDir, 'projects', sanitizePath(c.r.workspace))
      mkdirSync(transcriptDir, { recursive: true })
      writeFileSync(
        join(transcriptDir, `${id}.jsonl`),
        [
          { type: 'user', sessionId: id, cwd: c.r.workspace, uuid: 'c0000000-0000-4000-8000-000000000001', parentUuid: null, timestamp: '2026-11-02T00:00:00.000Z', message: { role: 'user', content: 'desktop seed' } },
          { type: 'assistant', sessionId: id, cwd: c.r.workspace, uuid: 'c0000000-0000-4000-8000-000000000002', parentUuid: 'c0000000-0000-4000-8000-000000000001', timestamp: '2026-11-02T00:00:01.000Z', message: { id: 'msg_d1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'desktop reply' }] } },
        ]
          .map(e => JSON.stringify(e))
          .join('\n') + '\n',
      )

      const res = await c.request('POST', `/api/history/${id}/fork`, {
        headers: [['origin', c.origin]],
        body: JSON.stringify({ message_id: 'msg_d1', background: true, prompt: 'desktop task' }),
      })
      expect(res.status).toBe(200)
      const parsed = JSON.parse(res.body) as { session_id: string; title?: string; running?: boolean }
      expect(parsed.title).toBe('desktop seed ⑂ desktop task')
      expect(parsed.running).toBe(true)

      const wsId = c.nextId()
      c.write({ t: 'ws', id: wsId, path: `/api/sessions/${parsed.session_id}/ws`, headers: [['host', STDIO_HOST], ['origin', c.origin]] })
      await c.next(f => f.t === 'wsopen' && f.id === wsId)
      const msg = await c.next(f => f.t === 'wsmsg' && f.id === wsId && String(f.data).includes('desktop task in '))
      expect(String(msg.data)).toContain('desktop task in ')
    } finally {
      if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prior
    }
  })

  it('decodes Brotli-compressed and legacy web asset manifests identically', async () => {
    const { brotliCompressSync } = await import('node:zlib')

    const rawEntries = {
      '/index.html': { type: 'text/html; charset=utf-8', text: '<!doctype html><title>Claude</title>' },
      '/font.woff2': { type: 'font/woff2', base64: Buffer.from([0x77, 0x4f, 0x46, 0x32]).toString('base64') },
    }
    const compressed = {
      brotli: brotliCompressSync(Buffer.from(JSON.stringify(rawEntries), 'utf8')).toString('base64'),
    }

    const fromBrotli = decodeWebManifest(compressed)
    const fromLegacy = decodeWebManifest(rawEntries)
    expect(fromBrotli.get('/index.html')).toEqual(fromLegacy.get('/index.html'))
    expect(Buffer.from(fromBrotli.get('/font.woff2')!.body as Uint8Array)).toEqual(Buffer.from([0x77, 0x4f, 0x46, 0x32]))

    if (existsSync(new URL('../../web/dist/assets.json', import.meta.url))) {
      const { loadWebAssets } = await import('./assets.js')
      const realAssets = loadWebAssets()
      const indexHtml = realAssets.get('/index.html')
      expect(indexHtml?.type).toBe('text/html; charset=utf-8')
      expect(String(indexHtml?.body)).toContain('<div id="root">')
    }
  })

  it('includes Content-Length on 200/206 stdio media streams without 2 MiB truncation, normalizes media MIME, and supports resolve_only (#1770)', async () => {
    const c = stdioClient({ projectsDb: ':memory:' })
    const created = await c.request('POST', '/api/sessions', {
      headers: [['origin', c.origin]],
      body: JSON.stringify({ cwd: c.r.workspace }),
    })
    expect(created.status).toBe(200)
    const { session_id: sid } = JSON.parse(created.body) as { session_id: string }

    const mediaPath = join(c.r.workspace, 'clip.mp4')
    // 3 MiB payload to verify open-ended Range is NOT truncated at 2 MiB
    const totalSize = 3 * 1024 * 1024
    const payload = Buffer.alloc(totalSize, 0x61)
    payload.write('ftypisom', 4)
    payload.write('moovTAIL', totalSize - 8)
    writeFileSync(mediaPath, payload)

    // 1. Full 200 GET and HEAD carry explicit Content-Length over stdio
    const headRes = await c.request('HEAD', `/api/files/${sid}?path=${encodeURIComponent(mediaPath)}`)
    expect(headRes.status).toBe(200)
    expect(new Map(headRes.headers).get('content-length')).toBe(String(totalSize))
    expect(headRes.body.length).toBe(0)

    // 2. Open-ended Range `bytes=0-` over stdio returns full uncapped 206 range with exact Content-Length
    //    so Electron's protocol.handle never treats a 2 MiB cutoff as premature EOF during seeking
    const openRange = await c.request('GET', `/api/files/${sid}?path=${encodeURIComponent(mediaPath)}`, {
      headers: [['range', 'bytes=0-']],
    })
    expect(openRange.status).toBe(206)
    const openHeaders = new Map(openRange.headers)
    expect(openHeaders.get('content-length')).toBe(String(totalSize))
    expect(openHeaders.get('content-range')).toBe(`bytes 0-${totalSize - 1}/${totalSize}`)
    expect(Buffer.byteLength(openRange.body)).toBe(totalSize)

    // 3. Tail seek Range `bytes=<tail>-` reads the moov atom cleanly with exact Content-Length
    const tailStart = totalSize - 8
    const tailRange = await c.request('GET', `/api/files/${sid}?path=${encodeURIComponent(mediaPath)}`, {
      headers: [['range', `bytes=${tailStart}-`]],
    })
    expect(tailRange.status).toBe(206)
    const tailHeaders = new Map(tailRange.headers)
    expect(tailHeaders.get('content-length')).toBe('8')
    expect(tailHeaders.get('content-range')).toBe(`bytes ${tailStart}-${totalSize - 1}/${totalSize}`)
    expect(tailRange.body).toBe('moovTAIL')

    // 3b. Desktop main-process file resolve_only returns authorized path and normalized Chromium MIME types
    const movPath = join(c.r.workspace, 'recording.mov')
    writeFileSync(movPath, Buffer.from('00000018ftypqt  '))
    const aacPath = join(c.r.workspace, 'voice.aac')
    writeFileSync(aacPath, Buffer.from('aac-bytes'))
    const flacPath = join(c.r.workspace, 'lossless.flac')
    writeFileSync(flacPath, Buffer.from('fLaC'))

    const resolvedMov = await c.request(
      'GET',
      `/api/files/${sid}?path=${encodeURIComponent(movPath)}&resolve_only=1`,
    )
    expect(resolvedMov.status).toBe(200)
    expect(JSON.parse(resolvedMov.body)).toMatchObject({
      file: movPath,
      contentType: 'video/mp4',
      size: 16,
    })
    const aacHead = await c.request('HEAD', `/api/files/${sid}?path=${encodeURIComponent(aacPath)}`)
    expect(new Map(aacHead.headers).get('content-type')).toBe('audio/aac')
    const flacHead = await c.request('HEAD', `/api/files/${sid}?path=${encodeURIComponent(flacPath)}`)
    expect(new Map(flacHead.headers).get('content-type')).toBe('audio/flac')

    // 4. Desktop main-process resolve_only open validates path allowlist and returns resolved target
    const resolvedOpen = await c.request('POST', `/api/sessions/${sid}/open`, {
      headers: [['origin', c.origin]],
      body: JSON.stringify({ path: mediaPath, reveal: true, resolve_only: true }),
    })
    expect(resolvedOpen.status).toBe(200)
    expect(JSON.parse(resolvedOpen.body)).toEqual({
      target: c.r.workspace,
      file: mediaPath,
      reveal: true,
    })

    // Credential files remain blocked under both resolve_only endpoints
    writeFileSync(join(c.r.workspace, '.env'), 'SECRET=1')
    const deniedEnv = await c.request('POST', `/api/sessions/${sid}/open`, {
      headers: [['origin', c.origin]],
      body: JSON.stringify({ path: join(c.r.workspace, '.env'), resolve_only: true }),
    })
    expect(deniedEnv.status).toBe(404)
    const deniedFileResolve = await c.request(
      'GET',
      `/api/files/${sid}?path=${encodeURIComponent(join(c.r.workspace, '.env'))}&resolve_only=1`,
    )
    expect(deniedFileResolve.status).toBe(404)

    // 5. Cold project session (before any coordinator turn/transcript exists) serves media on the very first open (#1770)
    const projRes = await c.request('POST', '/api/projects', {
      headers: [['origin', c.origin]],
      body: JSON.stringify({ name: 'Media Project', cwd: c.r.workspace, trust: true }),
    })
    expect(projRes.status).toBe(201)
    const proj = JSON.parse(projRes.body) as { id: string; coordinator_session_id: string | null }
    // Even if coordinator has not written a transcript yet, bind a cold coordinator session id in projects DB
    const coordRes = await c.request('POST', `/api/projects/${proj.id}/coordinator`, {
      headers: [['origin', c.origin]],
      body: '{}',
    })
    expect(coordRes.status).toBe(200)
    const { session_id: coordSid } = JSON.parse(coordRes.body) as { session_id: string }
    // Stop live process to simulate cold reopen of Desktop project before user sends any prompt
    await c.request('DELETE', `/api/sessions/${coordSid}`, { headers: [['origin', c.origin]] })

    const coldMedia = await c.request('GET', `/api/files/${coordSid}?path=${encodeURIComponent(mediaPath)}`, {
      headers: [['range', 'bytes=0-15']],
    })
    expect(coldMedia.status).toBe(206)
    expect(new Map(coldMedia.headers).get('content-length')).toBe('16')

    const coldOpen = await c.request('POST', `/api/sessions/${coordSid}/open`, {
      headers: [['origin', c.origin]],
      body: JSON.stringify({ path: mediaPath, resolve_only: true }),
    })
    expect(coldOpen.status).toBe(200)
    expect(JSON.parse(coldOpen.body).target).toBe(mediaPath)
  })
})

describe('claude web SSH host sessions (#1780)', () => {
  const FAKE_REMOTE_SSH_CHILD = `
    const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
    out({ type: 'system', subtype: 'init', session_id: process.env.TEST_SID || 'sid', cwd: '/srv/remote-app', model: 'claude-sonnet-4-6' })
    let buf = ''
    process.stdin.on('data', chunk => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\\n')) !== -1) {
        const msg = JSON.parse(buf.slice(0, i))
        buf = buf.slice(i + 1)
        if (msg.type === 'control_request') {
          if (msg.request?.subtype === 'ssh_file_suggestions') {
            const q = String(msg.request.query || '').toLowerCase()
            const all = ['src/index.ts', 'src/remoteOnly.ts', 'README.md']
            out({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: {
                  items: all.filter(p => !q || p.toLowerCase().includes(q)).map(path => ({ path, label: path })),
                },
              },
            })
            continue
          }
          if (msg.request?.subtype === 'ssh_list_tree') {
            const dir = String(msg.request.dir || '')
            const entries =
              dir === ''
                ? [{ name: 'src', type: 'directory' }, { name: 'README.md', type: 'file' }]
                : dir === 'src'
                  ? [{ name: 'remoteOnly.ts', type: 'file' }]
                  : null
            if (!entries) {
              out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'Directory not found' } })
            } else {
              out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { entries, truncated: false } } })
            }
            continue
          }
          if (msg.request?.subtype === 'ssh_read_file') {
            const files = globalThis.__remoteFiles || (globalThis.__remoteFiles = {
              '/srv/remote-app/src/remoteOnly.ts': Buffer.from('0123456789ABCDEF'),
              'src/remoteOnly.ts': Buffer.from('0123456789ABCDEF'),
            })
            const buf = files[String(msg.request.path || '')]
            if (!buf) {
              out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'File not found' } })
            } else {
              const offset = Number(msg.request.offset || 0)
              const len = msg.request.length === undefined ? buf.length - offset : Math.min(Number(msg.request.length), Math.max(0, buf.length - offset))
              const slice = len > 0 && offset < buf.length ? buf.subarray(offset, offset + len) : Buffer.alloc(0)
              out({
                type: 'control_response',
                response: {
                  subtype: 'success',
                  request_id: msg.request_id,
                  response: {
                    size: buf.length,
                    offset,
                    data_base64: slice.toString('base64'),
                    eof: offset + slice.length >= buf.length,
                    resolved_path: String(msg.request.path).startsWith('/') ? msg.request.path : '/srv/remote-app/' + msg.request.path,
                  },
                },
              })
            }
            continue
          }
          if (msg.request?.subtype === 'ssh_upload_file') {
            const files = globalThis.__remoteFiles || (globalThis.__remoteFiles = {})
            const p = msg.request.upload_path || ('/srv/remote-app/.claude/web/uploads/' + msg.request.name)
            const prev = msg.request.offset > 0 && files[p] ? files[p] : Buffer.alloc(0)
            const chunk = msg.request.chunk_base64 ? Buffer.from(msg.request.chunk_base64, 'base64') : Buffer.alloc(0)
            files[p] = Buffer.concat([prev, chunk])
            out({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: { path: p, name: msg.request.name, size: files[p].length },
              },
            })
            continue
          }
          out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          continue
        }
        if (msg.type === 'user') {
          const content = msg.message?.content
          const text = Array.isArray(content) ? content[0]?.text : content
          out({ type: 'system', subtype: 'session_state_changed', state: 'running' })
          out({
            type: 'assistant',
            parent_tool_use_id: null,
            message: { id: 'm-ssh-1', role: 'assistant', content: [{ type: 'text', text: 'remote:' + text }] },
          })
          out({ type: 'result', subtype: 'success', is_error: false, result: 'remote:' + text })
          out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
        }
      }
    })
  `

  it('lists ~/.ssh/config hosts on loopback and denies LAN clients', async () => {
    const sshCfgDir = mkdtempSync(join(tmpdir(), 'web-ssh-cfg-'))
    const sshCfgPath = join(sshCfgDir, 'config')
    writeFileSync(
      sshCfgPath,
      [
        'Host orb',
        '  HostName 192.168.64.2',
        '  User ubuntu',
        '  Port 2222',
        'Host *.wildcard',
        '  User ignored',
      ].join('\n'),
    )
    try {
      const r = start({ host: '0.0.0.0', allowLocalNetwork: true, sshConfigPath: sshCfgPath })
      const cookie = await signIn(r)
      const res = await fetch(`${r.base}/api/ssh/hosts`, { headers: { cookie } })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        hosts: { id: string; name: string; sshHost: string; hostName?: string; user?: string; port?: number }[]
        supported: boolean
      }
      expect(body.supported).toBe(true)
      expect(body.hosts.some(h => h.name === 'orb' && h.hostName === '192.168.64.2' && h.user === 'ubuntu' && h.port === 2222)).toBe(true)
      expect(body.hosts.some(h => h.name.includes('*'))).toBe(false)

      // Non-loopback LAN client must receive 403 for both host enumeration and SSH session creation
      const lanIp = Object.values(networkInterfaces())
        .flat()
        .find(i => i && i.family === 'IPv4' && addressKind(i.address) === 'lan')?.address
      if (lanIp) {
        const port = new URL(r.base).port
        const lanBase = `http://${lanIp}:${port}`
        const lanSignIn = await fetch(`${lanBase}/?token=${TOKEN}`, { redirect: 'manual' })
        const lanCookie = (lanSignIn.headers.get('set-cookie') ?? '').split(';')[0]!
        const lanHosts = await fetch(`${lanBase}/api/ssh/hosts`, { headers: { cookie: lanCookie } })
        expect(lanHosts.status).toBe(403)
        const lanCreate = await fetch(`${lanBase}/api/sessions`, {
          method: 'POST',
          headers: { cookie: lanCookie, origin: lanBase, 'content-type': 'application/json' },
          body: JSON.stringify({ ssh_host: 'orb' }),
        })
        expect(lanCreate.status).toBe(403)
      }
    } finally {
      rmSync(sshCfgDir, { recursive: true, force: true })
    }
  })

  it('spawns, mirrors, queries remote @ files, isolates local fs, resumes, and deletes SSH sessions', async () => {
    let latestOnSSHReady: SpawnSessionOptions['onSSHReady'] | undefined
    const r = start({}, options => {
      if (options.sshHost) {
        latestOnSSHReady = options.onSSHReady
        setTimeout(() => {
          options.onSSHReady?.({
            remoteCwd: '/srv/remote-app',
            sshRemoteToken: 'remote-tok-1',
            target: `ubuntu@${options.sshHost}`,
          })
        }, 5)
        return spawn(process.execPath, ['-e', FAKE_REMOTE_SSH_CHILD], {
          cwd: r.workspace,
          env: { ...process.env, ...options.env, TEST_SID: options.sessionId },
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      }
      return spawn(process.execPath, ['-e', FAKE_CHILD], {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    })
    const cookie = await signIn(r)
    const postHeaders = { cookie, origin: r.origin, 'content-type': 'application/json' }

    // Rejects invalid option injection and temporary+ssh_host combinations
    expect(
      (
        await fetch(`${r.base}/api/sessions`, {
          method: 'POST',
          headers: postHeaders,
          body: JSON.stringify({ ssh_host: '-oProxyCommand=evil' }),
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await fetch(`${r.base}/api/sessions`, {
          method: 'POST',
          headers: postHeaders,
          body: JSON.stringify({ ssh_host: 'orb', temporary: true }),
        })
      ).status,
    ).toBe(400)

    // Create SSH session
    const createRes = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ ssh_host: 'orb', cwd: '~/app' }),
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()) as { session_id: string; work_dir: string; ssh_host?: string }
    expect(created.ssh_host).toBe('orb')
    expect(created.work_dir).toBe('~/app')
    expect(r.spawned[0]?.sshHost).toBe('orb')

    const sid = created.session_id
    const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${sid}/ws`, {
      headers: { cookie, origin: r.origin },
    } as unknown as string[])

    const received: Record<string, unknown>[] = []
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => {
        ws.send(
          JSON.stringify({
            type: 'user',
            uuid: 'u-ssh-1',
            message: { role: 'user', content: [{ type: 'text', text: 'uname -a' }] },
          }),
        )
      })
      ws.addEventListener('message', ev => {
        const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>
        received.push(parsed)
        if (parsed.type === 'result') resolve()
      })
      ws.addEventListener('error', reject)
    })

    expect(received.some(m => m.type === 'result' && m.result === 'remote:uname -a')).toBe(true)

    // Remote @ file autocomplete delegates to ssh_file_suggestions control_request
    const filesRes = await fetch(`${r.base}/api/files/${sid}/list?q=remoteOnly`, { headers: { cookie } })
    expect(filesRes.status).toBe(200)
    expect(await filesRes.json()).toEqual({ files: ['src/remoteOnly.ts'] })

    // Remote Workspace Files tree delegates to ssh_list_tree
    const treeRootRes = await fetch(`${r.base}/api/sessions/${sid}/tree`, { headers: { cookie } })
    expect(treeRootRes.status).toBe(200)
    expect(await treeRootRes.json()).toEqual({
      entries: [{ name: 'src', type: 'directory' }, { name: 'README.md', type: 'file' }],
      truncated: false,
    })
    const treeSubRes = await fetch(`${r.base}/api/sessions/${sid}/tree?dir=src`, { headers: { cookie } })
    expect(treeSubRes.status).toBe(200)
    expect(await treeSubRes.json()).toEqual({
      entries: [{ name: 'remoteOnly.ts', type: 'file' }],
      truncated: false,
    })

    // Remote file preview & RFC 9110 Range streaming delegate to ssh_read_file
    const fullRemote = await fetch(`${r.base}/api/files/${sid}?path=${encodeURIComponent('/srv/remote-app/src/remoteOnly.ts')}`, {
      headers: { cookie },
    })
    expect(fullRemote.status).toBe(200)
    expect(fullRemote.headers.get('accept-ranges')).toBe('bytes')
    expect(fullRemote.headers.get('content-length')).toBe('16')
    expect(await fullRemote.text()).toBe('0123456789ABCDEF')

    const rangeRemote = await fetch(`${r.base}/api/files/${sid}?path=${encodeURIComponent('/srv/remote-app/src/remoteOnly.ts')}`, {
      headers: { cookie, range: 'bytes=4-9' },
    })
    expect(rangeRemote.status).toBe(206)
    expect(rangeRemote.headers.get('content-range')).toBe('bytes 4-9/16')
    expect(rangeRemote.headers.get('content-length')).toBe('6')
    expect(await rangeRemote.text()).toBe('456789')

    const suffixRemote = await fetch(`${r.base}/api/files/${sid}?path=${encodeURIComponent('/srv/remote-app/src/remoteOnly.ts')}`, {
      headers: { cookie, range: 'bytes=-4' },
    })
    expect(suffixRemote.status).toBe(206)
    expect(suffixRemote.headers.get('content-range')).toBe('bytes 12-15/16')
    expect(await suffixRemote.text()).toBe('CDEF')

    const headRemote = await fetch(`${r.base}/api/files/${sid}?path=${encodeURIComponent('/srv/remote-app/src/remoteOnly.ts')}`, {
      method: 'HEAD',
      headers: { cookie },
    })
    expect(headRemote.status).toBe(200)
    expect(headRemote.headers.get('content-length')).toBe('16')

    const badRangeRemote = await fetch(`${r.base}/api/files/${sid}?path=${encodeURIComponent('/srv/remote-app/src/remoteOnly.ts')}`, {
      headers: { cookie, range: 'bytes=999-' },
    })
    expect(badRangeRemote.status).toBe(416)

    // Remote file upload delegates to ssh_upload_file and returns remote path readable via ssh_read_file
    const uploadRes = await fetch(`${r.base}/api/files/${sid}?name=attached.txt`, {
      method: 'POST',
      headers: { cookie, origin: r.origin, 'content-length': '11' },
      body: 'REMOTE_BODY',
    })
    expect(uploadRes.status).toBe(200)
    const uploaded = (await uploadRes.json()) as { path: string; name: string; size: number }
    expect(uploaded).toEqual({
      path: '/srv/remote-app/.claude/web/uploads/attached.txt',
      name: 'attached.txt',
      size: 11,
    })
    const uploadedRead = await fetch(`${r.base}/api/files/${sid}?path=${encodeURIComponent(uploaded.path)}`, {
      headers: { cookie },
    })
    expect(uploadedRead.status).toBe(200)
    expect(await uploadedRead.text()).toBe('REMOTE_BODY')

    // Local filesystem isolation: /open returns 404 and local workspace files cannot be read through SSH session
    const localSecret = join(r.workspace, 'local-only.txt')
    writeFileSync(localSecret, 'DO_NOT_LEAK')
    const openRes = await fetch(`${r.base}/api/sessions/${sid}/open`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ path: localSecret }),
    })
    expect(openRes.status).toBe(404)
    const readLocalRes = await fetch(`${r.base}/api/files/${sid}?path=${encodeURIComponent(localSecret)}`, {
      headers: { cookie },
    })
    expect(readLocalRes.status).toBe(404)

    // Server-internal SSH control_response lines must be consumed and never leaked onto the browser WebSocket
    await Bun.sleep(20)
    expect(
      received.some(
        m =>
          m.type === 'control_response' &&
          typeof (m.response as { request_id?: unknown } | undefined)?.request_id === 'string' &&
          String((m.response as { request_id: string }).request_id).startsWith('server-ssh-'),
      ),
    ).toBe(false)

    ws.close()

    // Sidebar and history mirror reflect sshHost and remote cwd
    const sidebar = (await (await fetch(`${r.base}/api/sidebar?limit=20`, { headers: { cookie } })).json()) as {
      sessions: { id: string; title: string; cwd?: string; sshHost?: string }[]
    }
    const row = sidebar.sessions.find(s => s.id === sid)
    expect(row).toMatchObject({
      id: sid,
      title: 'uname -a',
      cwd: '/srv/remote-app',
      sshHost: 'orb',
    })

    const hist = (await (await fetch(`${r.base}/api/history/${sid}/messages?limit=50`, { headers: { cookie } })).json()) as {
      total: number
      cwd?: string
      ssh_host?: string
    }
    expect(hist).toMatchObject({
      cwd: '/srv/remote-app',
      ssh_host: 'orb',
    })
    expect(hist.total).toBeGreaterThanOrEqual(2)

    // Stop live process -> remote tree and remote file preview both return 503 offline
    await fetch(`${r.base}/api/sessions/${sid}`, { method: 'DELETE', headers: { cookie, origin: r.origin } })
    expect((await fetch(`${r.base}/api/sessions/${sid}/tree`, { headers: { cookie } })).status).toBe(503)
    expect(
      (await fetch(`${r.base}/api/files/${sid}?path=${encodeURIComponent('/srv/remote-app/src/remoteOnly.ts')}`, { headers: { cookie } })).status,
    ).toBe(503)

    // Resume WITHOUT passing ssh_host — server auto-recovers stored ssh_host ('orb')!
    const resumeRes = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ resume: sid }),
    })
    expect(resumeRes.status).toBe(200)
    expect(await resumeRes.json()).toMatchObject({
      session_id: sid,
      ssh_host: 'orb',
      work_dir: '/srv/remote-app',
    })
    expect(r.spawned[1]?.sshHost).toBe('orb')
    expect(r.spawned[1]?.resume).toBe(true)

    // DELETE ?transcript=1 removes both the SSH mirror transcript and session_ssh metadata
    const delRes = await fetch(`${r.base}/api/sessions/${sid}?transcript=1`, {
      method: 'DELETE',
      headers: { cookie, origin: r.origin },
    })
    expect(delRes.status).toBe(204)
    // A late onSSHReady from the destroyed child must not resurrect session_ssh metadata (#1822)
    latestOnSSHReady?.({
      remoteCwd: '/srv/remote-app',
      sshRemoteToken: 'stale-tok-after-destroy',
      target: 'ubuntu@orb',
    })
    expect((await fetch(`${r.base}/api/history/${sid}/messages?limit=50`, { headers: { cookie } })).status).toBe(404)
  })

  it('awaits delayed SSH readiness for uploads/trees, forks SSH sessions, caches agent transcripts, and passes show_on_empty on bare @', async () => {
    let fireReady: (() => void) | undefined
    const childScript = `
      const rl = require('readline').createInterface({ input: process.stdin });
      rl.on('line', line => {
        if (!line.trim()) return;
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.type === 'control_request') {
          if (msg.request?.subtype === 'ssh_file_suggestions') {
            console.log(JSON.stringify({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: {
                  items: msg.request.show_on_empty === true ? [{ path: 'README.md', kind: 'file' }] : [],
                  incomplete: false,
                },
              },
            }));
            return;
          }
          if (msg.request?.subtype === 'ssh_list_tree') {
            console.log(JSON.stringify({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: { entries: [{ name: 'README.md', type: 'file' }], truncated: false },
              },
            }));
            return;
          }
          if (msg.request?.subtype === 'ssh_upload_file') {
            console.log(JSON.stringify({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: { path: '/srv/delayed/uploads/early.txt', name: msg.request.name, size: msg.request.total_size },
              },
            }));
            return;
          }
          if (msg.request?.subtype === 'ssh_fork_session') {
            console.log(JSON.stringify({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: {
                  forked: true,
                  session_id: '11111111-2222-4333-8444-555555555555',
                  title: 'Forked SSH',
                  cwd: '/srv/delayed',
                  messages: [{ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } }],
                },
              },
            }));
            return;
          }
          if (msg.request?.subtype === 'ssh_agent_transcript') {
            console.log(JSON.stringify({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: {
                  found: true,
                  messages: [{ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: 'subagent ok' } }],
                },
              },
            }));
            return;
          }
          if (msg.request?.subtype === 'ssh_agent_issuers') {
            console.log(JSON.stringify({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: { issuers: { ag1: 'tu1' } },
              },
            }));
            return;
          }
        }
      });
    `
    const r = start({}, options => {
      if (options.sshHost) {
        fireReady = () => {
          options.onSSHReady?.({
            remoteCwd: '/srv/delayed',
            sshRemoteToken: 'delayed-tok',
            target: `ubuntu@${options.sshHost}`,
          })
        }
        return spawn(process.execPath, ['-e', childScript], { stdio: ['pipe', 'pipe', 'pipe'] })
      }
      return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'pipe', 'pipe'] })
    })
    const cookie = await signIn(r)
    const postHeaders = { cookie, origin: r.origin, 'content-type': 'application/json' }

    const createRes = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ ssh_host: 'orb' }),
    })
    expect(createRes.status).toBe(200)
    const { session_id: sid } = (await createRes.json()) as { session_id: string }

    // Fire upload and workspace tree BEFORE onSSHReady resolves (simulating StartPage startup race)
    const uploadPromise = fetch(`${r.base}/api/files/${sid}?name=early.txt`, {
      method: 'POST',
      headers: { cookie, origin: r.origin, 'content-length': '5' },
      body: 'HELLO',
    })
    const treePromise = fetch(`${r.base}/api/sessions/${sid}/tree`, { headers: { cookie } })

    // Resolve SSH readiness asynchronously after 40ms
    await Bun.sleep(40)
    fireReady?.()

    const [uploadRes, treeRes] = await Promise.all([uploadPromise, treePromise])
    expect(uploadRes.status).toBe(200)
    expect(await uploadRes.json()).toMatchObject({ path: '/srv/delayed/uploads/early.txt', size: 5 })
    expect(treeRes.status).toBe(200)
    expect(await treeRes.json()).toEqual({ entries: [{ name: 'README.md', type: 'file' }], truncated: false })

    // Bare @ (empty query) passes show_on_empty: true
    const listRes = await fetch(`${r.base}/api/files/${sid}/list?q=`, { headers: { cookie } })
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as { files: string[] }
    const seenShowOnEmpty = listBody.files
    expect(seenShowOnEmpty).toEqual(['README.md'])

    // Forking an SSH session delegates to ssh_fork_session and mirrors the forked transcript
    const forkId = '11111111-2222-4333-8444-555555555555'
    const forkRes = await fetch(`${r.base}/api/history/${sid}/fork`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({}),
    })
    expect(forkRes.status).toBe(200)
    expect(await forkRes.json()).toMatchObject({ session_id: forkId, title: 'Forked SSH', cwd: '/srv/delayed' })
    const forkedHistoryRes = await fetch(`${r.base}/api/history/${forkId}/messages?limit=50`, { headers: { cookie } })
    expect(forkedHistoryRes.status).toBe(200)
    expect(await forkedHistoryRes.json()).toMatchObject({
      cwd: '/srv/delayed',
      ssh_host: 'orb',
      rewindPoints: ['u1'],
      messages: [{ type: 'user', uuid: 'u1' }],
    })

    // Live subagent transcript and issuers query remote SSH and populate local fallback cache
    const liveAgentRes = await fetch(`${r.base}/api/history/${sid}/agents/ag1/messages`, { headers: { cookie } })
    expect(liveAgentRes.status).toBe(200)
    expect(await liveAgentRes.json()).toMatchObject({
      messages: [{ type: 'assistant', uuid: 'a1' }],
    })
    const liveIssuersRes = await fetch(`${r.base}/api/history/${sid}/agent-issuers?tool_use_id=ag1`, { headers: { cookie } })
    expect(liveIssuersRes.status).toBe(200)
    expect(await liveIssuersRes.json()).toEqual({ ag1: 'tu1' })

    // Stop the SSH session and verify offline fallback reads from the cached subagent transcript/issuers
    const stopRes = await fetch(`${r.base}/api/sessions/${sid}`, {
      method: 'DELETE',
      headers: { cookie, origin: r.origin },
    })
    expect(stopRes.status).toBe(204)
    const cachedAgentRes = await fetch(`${r.base}/api/history/${sid}/agents/ag1/messages`, { headers: { cookie } })
    expect(cachedAgentRes.status).toBe(200)
    expect(await cachedAgentRes.json()).toMatchObject({
      messages: [{ type: 'assistant', uuid: 'a1' }],
    })
    const cachedIssuersRes = await fetch(`${r.base}/api/history/${sid}/agent-issuers?tool_use_id=ag1`, { headers: { cookie } })
    expect(cachedIssuersRes.status).toBe(200)
    expect(await cachedIssuersRes.json()).toEqual({ ag1: 'tu1' })
  })

  it('accepts chunked/HTTP2 image uploads without Content-Length while enforcing upload byte limits', async () => {
    const r = start()
    const cookie = await signIn(r)
    const created = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers: { cookie, origin: r.origin },
      body: '{}',
    })
    const { session_id: id } = (await created.json()) as { session_id: string }

    // 1. Chunked ReadableStream upload with NO Content-Length header (like HTTP/2, reverse proxy, or Desktop worker image upload)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03, 0x04])
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(pngBytes.subarray(0, 6))
        controller.enqueue(pngBytes.subarray(6))
        controller.close()
      },
    })
    const chunkedRes = await fetch(`${r.base}/api/files/${id}?name=worker-shot.png`, {
      method: 'POST',
      headers: { cookie, origin: r.origin, 'content-type': 'image/png' },
      body: stream,
    })
    expect(chunkedRes.status).toBe(200)
    const saved = (await chunkedRes.json()) as { path: string; name: string; size: number }
    expect(saved.name).toBe('worker-shot.png')
    expect(saved.size).toBe(pngBytes.byteLength)
    const readBack = await fetch(`${r.base}/api/files/${id}?path=${encodeURIComponent(saved.path)}`, {
      headers: { cookie },
    })
    expect(readBack.status).toBe(200)
    expect(readBack.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await readBack.arrayBuffer())).toEqual(pngBytes)

    // 2. Oversized chunked stream without Content-Length still fails fast with 413 (default test fileBytes = 1000)
    const bigStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(600))
        controller.enqueue(new Uint8Array(600))
        controller.close()
      },
    })
    const tooBig = await fetch(`${r.base}/api/files/${id}?name=huge.png`, {
      method: 'POST',
      headers: { cookie, origin: r.origin, 'content-type': 'image/png' },
      body: bigStream,
    })
    expect(tooBig.status).toBe(413)

    // 3. Over stdio (Desktop transport): missing/blank Content-Length succeeds, empty name falls back,
    //    and explicit malformed or oversized Content-Length is rejected cleanly (400 / 413).
    const c = stdioClient({ projectsDb: ':memory:' })
    const stdioCreated = await c.request('POST', '/api/sessions', {
      headers: [['origin', c.origin]],
      body: JSON.stringify({ cwd: c.r.workspace }),
    })
    const { session_id: stdioId } = JSON.parse(stdioCreated.body) as { session_id: string }

    const stdioBlankLen = await c.request('POST', `/api/files/${stdioId}?name=worker.png`, {
      headers: [
        ['origin', c.origin],
        ['content-type', 'image/png'],
        ['content-length', '   '],
      ],
      body: Buffer.from(pngBytes).toString('utf8'),
    })
    expect(stdioBlankLen.status).toBe(200)
    expect(JSON.parse(stdioBlankLen.body)).toMatchObject({ name: 'worker.png' })

    const stdioEmptyName = await c.request('POST', `/api/files/${stdioId}?name=`, {
      headers: [['origin', c.origin]],
      body: 'hello',
    })
    expect(stdioEmptyName.status).toBe(200)
    expect(JSON.parse(stdioEmptyName.body)).toMatchObject({ name: 'upload', size: 5 })

    const badLen = await c.request('POST', `/api/files/${stdioId}?name=bad.png`, {
      headers: [
        ['origin', c.origin],
        ['content-length', '-1'],
      ],
      body: 'x',
    })
    expect(badLen.status).toBe(400)

    const overLen = await c.request('POST', `/api/files/${stdioId}?name=over.png`, {
      headers: [
        ['origin', c.origin],
        ['content-length', '999999'],
      ],
      body: 'x',
    })
    expect(overLen.status).toBe(413)
  })

  it('lists, creates, updates, and deletes schedules via /api/schedules with trust enforcement (#1807)', async () => {
    const r = start()
    const cookie = await signIn(r)

    const initial = await fetch(`${r.base}/api/schedules`, { headers: { cookie } })
    expect(initial.status).toBe(200)
    const initJson = (await initial.json()) as { schedules: unknown[]; targets: { cwd: string }[] }
    expect(initJson.schedules).toEqual([])
    expect(initJson.targets.some(t => t.cwd === r.workspace)).toBe(true)

    const created = await fetch(`${r.base}/api/schedules`, {
      method: 'POST',
      headers: { cookie, origin: r.origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        cwd: r.workspace,
        cron: '0 9 * * 1-5',
        prompt: 'Check build status every weekday',
        recurring: true,
      }),
    })
    expect(created.status).toBe(201)
    const item = (await created.json()) as { id: string; cron: string; prompt: string; recurring: boolean; nextRunAt: number | null }
    expect(item.cron).toBe('0 9 * * 1-5')
    expect(item.recurring).toBe(true)
    expect(item.nextRunAt).toBeGreaterThan(Date.now())

    const badCron = await fetch(`${r.base}/api/schedules`, {
      method: 'POST',
      headers: { cookie, origin: r.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: r.workspace, cron: 'bad cron', prompt: 'nope' }),
    })
    expect(badCron.status).toBe(400)

    const patched = await fetch(`${r.base}/api/schedules/${item.id}`, {
      method: 'PATCH',
      headers: { cookie, origin: r.origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        cwd: r.workspace,
        cron: '30 10 * * *',
        prompt: 'Updated check',
        recurring: false,
      }),
    })
    expect(patched.status).toBe(200)
    expect(await patched.json()).toMatchObject({ id: item.id, cron: '30 10 * * *', prompt: 'Updated check', recurring: false })

    const del = await fetch(`${r.base}/api/schedules/${item.id}?cwd=${encodeURIComponent(r.workspace)}`, {
      method: 'DELETE',
      headers: { cookie, origin: r.origin },
    })
    expect(del.status).toBe(204)

    const after = (await (await fetch(`${r.base}/api/schedules`, { headers: { cookie } })).json()) as { schedules: unknown[] }
    expect(after.schedules).toEqual([])
  })

  it('persists non-workspace schedule targets across GET /api/schedules and fires overdue recurring tasks in background', async () => {
    const otherDir = realpathSync(mkdtempSync(join(tmpdir(), 'web-sched-other-')))
    const projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'web-sched-proj-')))
    const receivedPrompts: { cwd: string; text: string }[] = []
    try {
      const r = start(
        { folderTrust: { isTrusted: () => true, save: () => {} } },
        options => {
          const child = spawn(
            process.execPath,
            [
              '-e',
              `
              const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
              process.stdin.setEncoding('utf8')
              let buf = ''
              process.stdin.on('data', c => {
                buf += c
                let i
                while ((i = buf.indexOf('\\n')) !== -1) {
                  const msg = JSON.parse(buf.slice(0, i))
                  buf = buf.slice(i + 1)
                  if (msg.type === 'user') {
                    const text = typeof msg.message?.content === 'string' ? msg.message.content : (msg.message?.content?.[0]?.text ?? '')
                    process.stderr.write('PROMPT:' + process.cwd() + '|' + text + '\\n')
                    out({ type: 'system', subtype: 'session_state_changed', state: 'running' })
                    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok:' + text })
                    out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
                  }
                }
              })
              `,
            ],
            { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', 'pipe'] },
          )
          child.stderr?.on('data', chunk => {
            for (const line of chunk.toString().split('\n')) {
              if (line.startsWith('PROMPT:')) {
                const rest = line.slice('PROMPT:'.length)
                const sep = rest.indexOf('|')
                if (sep !== -1) receivedPrompts.push({ cwd: rest.slice(0, sep), text: rest.slice(sep + 1) })
              }
            }
          })
          return child
        },
      )
      const cookie = await signIn(r)
      // 1) Create schedule in trusted non-workspace folder -> GET /api/schedules must persist it
      const postRes = await fetch(`${r.base}/api/schedules`, {
        method: 'POST',
        headers: { cookie, origin: r.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: otherDir, cron: '*/5 * * * *', prompt: 'persist check', recurring: true, trust: true }),
      })
      expect(postRes.status).toBe(201)
      const created = (await postRes.json()) as { id: string }
      const listRes = await fetch(`${r.base}/api/schedules`, { headers: { cookie } })
      const listed = (await listRes.json()) as { schedules: { id: string; cwd: string }[]; targets: { cwd: string }[] }
      expect(listed.targets.some(t => t.cwd === otherDir)).toBe(true)
      expect(listed.schedules.some(s => s.id === created.id && s.cwd === otherDir)).toBe(true)

      // 2) Create a Project and place overdue recurring tasks in both otherDir and projectDir
      const projRes = await fetch(`${r.base}/api/projects`, {
        method: 'POST',
        headers: { cookie, origin: r.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'CronProj', cwd: projectDir, trust: true }),
      })
      expect(projRes.status).toBe(201)
      const proj = (await projRes.json()) as { id: string }

      mkdirSync(join(otherDir, '.claude'), { recursive: true })
      writeFileSync(
        join(otherDir, '.claude', 'scheduled_tasks.json'),
        JSON.stringify({
          tasks: [{ id: 'due00001', cron: '* * * * *', prompt: 'standalone due', createdAt: Date.now() - 180_000, recurring: true }],
        }),
      )
      mkdirSync(join(projectDir, '.claude'), { recursive: true })
      writeFileSync(
        join(projectDir, '.claude', 'scheduled_tasks.json'),
        JSON.stringify({
          tasks: [{ id: 'due00002', cron: '* * * * *', prompt: 'project due', createdAt: Date.now() - 180_000, recurring: true }],
        }),
      )
      // Trigger sync via DELETE of persist check (or POST)
      await fetch(`${r.base}/api/schedules`, {
        method: 'POST',
        headers: { cookie, origin: r.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: projectDir, cron: '0 9 * * *', prompt: 'trigger sync', recurring: true }),
      })

      const deadline = Date.now() + 8_000
      while (Date.now() < deadline && receivedPrompts.length < 2) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      expect(receivedPrompts.some(p => p.cwd === otherDir && p.text === 'standalone due')).toBe(true)
      expect(receivedPrompts.some(p => p.cwd === projectDir && p.text === 'project due')).toBe(true)

      const projectsList = (await (await fetch(`${r.base}/api/projects`, { headers: { cookie } })).json()) as {
        id: string
        coordinator_session_id: string | null
      }[]
      const projGet = projectsList.find(p => p.id === proj.id)
      expect(projGet?.coordinator_session_id).toBeTruthy()
      const { openProjectsDb, readSessionMeta } = await import('./projectsDb.js')
      const metaDb = openProjectsDb(join(r.configDir, 'web', 'projects.sqlite'))
      try {
        expect(readSessionMeta(metaDb).get(projGet!.coordinator_session_id!)?.unread).toBe(true)
      } finally {
        metaDb.close()
      }
    } finally {
      rmSync(otherDir, { recursive: true, force: true })
      rmSync(projectDir, { recursive: true, force: true })
    }
  })

  it('rejects moving an SSH session into a local project via PATCH /api/sessions/:id/meta', async () => {
    const projDir = realpathSync(mkdtempSync(join(tmpdir(), 'web-ssh-proj-')))
    try {
      const r = start({ folderTrust: { isTrusted: () => true, save: () => {} } })
      const cookie = await signIn(r)
      const projRes = await fetch(`${r.base}/api/projects`, {
        method: 'POST',
        headers: { cookie, origin: r.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'LocalOnly', cwd: projDir, trust: true }),
      })
      expect(projRes.status).toBe(201)
      const proj = (await projRes.json()) as { id: string }

      const { openProjectsDb, writeSessionSSH } = await import('./projectsDb.js')
      const db = openProjectsDb(join(r.configDir, 'web', 'projects.sqlite'))
      const sshId = '22222222-2222-4222-8222-222222222222'
      try {
        writeSessionSSH(db, sshId, 'dev@remote', '/srv/app')
      } finally {
        db.close()
      }

      const patchRes = await fetch(`${r.base}/api/sessions/${sshId}/meta`, {
        method: 'PATCH',
        headers: { cookie, origin: r.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ project_id: proj.id }),
      })
      expect(patchRes.status).toBe(400)
      expect(await patchRes.text()).toContain('SSH')
    } finally {
      rmSync(projDir, { recursive: true, force: true })
    }
  })

  it('forwards host ANTHROPIC_MODEL to new SSH sessions when model is omitted', async () => {
    const prevModel = process.env.ANTHROPIC_MODEL
    const prevAuthToken = process.env.ANTHROPIC_AUTH_TOKEN
    let capturedModel: string | undefined
    const r = start({}, opts => {
      capturedModel = opts.model
      return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    })
    const cookie = await signIn(r)
    process.env.ANTHROPIC_MODEL = 'neo/deepseek-flash'
    process.env.ANTHROPIC_AUTH_TOKEN = 'test-gw-token'
    try {
      const res = await fetch(`${r.base}/api/sessions`, {
        method: 'POST',
        headers: { cookie, origin: r.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ ssh_host: 'dev@example-host' }),
      })
      expect(res.status).toBe(200)
      expect(capturedModel).toBe('neo/deepseek-flash')
    } finally {
      if (prevModel === undefined) delete process.env.ANTHROPIC_MODEL
      else process.env.ANTHROPIC_MODEL = prevModel
      if (prevAuthToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN
      else process.env.ANTHROPIC_AUTH_TOKEN = prevAuthToken
    }
  })

  it('forwards context_window on POST /api/sessions and syncs /autocompact slash commands to SQLite', async () => {
    const childScript = `
      const rl = require('readline').createInterface({ input: process.stdin });
      let currentWindow = 150000;
      rl.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.type === 'control_request' && msg.request?.subtype === 'apply_flag_settings') {
          const w = msg.request.settings?.autoCompactWindow;
          currentWindow = w === 'auto' ? null : w;
          process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) + '\\n');
        } else if (msg.type === 'control_request' && msg.request?.subtype === 'get_settings') {
          process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { applied: { model: 'claude-sonnet-4-6', effort: null, autoCompactWindow: currentWindow } } } }) + '\\n');
        } else if (msg.type === 'user') {
          const text = msg.message?.content?.[0]?.text ?? '';
          if (text.includes('/autocompact 128k')) currentWindow = 128000;
          else if (text.includes('/autocompact auto')) currentWindow = null;
        }
      });
    `
    let capturedWindow: number | 'auto' | undefined
    const r = start({}, opts => {
      capturedWindow = opts.autoCompactWindow
      return spawn(process.execPath, ['-e', childScript], { stdio: ['pipe', 'pipe', 'pipe'] })
    })
    const cookie = await signIn(r)
    const headers = { cookie, origin: r.origin, 'content-type': 'application/json' }
    const res = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ context_window: 150_000 }),
    })
    expect(res.status).toBe(200)
    const { session_id: sessionId } = (await res.json()) as { session_id: string }
    expect(capturedWindow).toBe(150_000)

    const { openProjectsDb, readSessionSettings } = await import('./projectsDb.js')
    const checkStored = () => {
      const db = openProjectsDb(join(r.configDir, 'web', 'projects.sqlite'))
      try {
        return readSessionSettings(db, sessionId)?.context_window
      } finally {
        db.close()
      }
    }
    expect(checkStored()).toBe(150_000)

    const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${sessionId}/ws`, {
      headers,
    } as unknown as string[])
    await new Promise(resolve => (ws.onopen = resolve))
    ws.send(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '/autocompact 128k' }] } }) + '\n')
    ws.send(JSON.stringify({ type: 'control_request', request_id: 'sync-1', request: { subtype: 'get_settings' } }) + '\n')
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(checkStored()).toBe(128_000)

    ws.send(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '/autocompact auto' }] } }) + '\n')
    ws.send(JSON.stringify({ type: 'control_request', request_id: 'sync-2', request: { subtype: 'get_settings' } }) + '\n')
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(checkStored()).toBeNull()
    ws.close()

    const autoRes = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ context_window: null }),
    })
    expect(autoRes.status).toBe(200)
    expect(capturedWindow).toBe('auto')
  })

  it('syncs coordinator /autocompact slash command into projects.coordinator_context_window', async () => {
    const childScript = `
      const rl = require('readline').createInterface({ input: process.stdin });
      let currentWindow = null;
      rl.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.type === 'control_request' && msg.request?.subtype === 'get_settings') {
          process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { applied: { model: 'claude-sonnet-4-6', effort: null, autoCompactWindow: currentWindow } } } }) + '\\n');
        } else if (msg.type === 'user') {
          const text = msg.message?.content?.[0]?.text ?? '';
          if (text.includes('/autocompact 160k')) currentWindow = 160000;
        }
      });
    `
    const projDir = realpathSync(mkdtempSync(join(tmpdir(), 'web-coord-ac-')))
    try {
      const r = start(
        { folderTrust: { isTrusted: () => true, save: () => {} } },
        () => spawn(process.execPath, ['-e', childScript], { stdio: ['pipe', 'pipe', 'pipe'] }),
      )
      const cookie = await signIn(r)
      const headers = { cookie, origin: r.origin, 'content-type': 'application/json' }
      const projRes = await fetch(`${r.base}/api/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'CoordAC', cwd: projDir, trust: true }),
      })
      const proj = (await projRes.json()) as { id: string }
      const coordRes = await fetch(`${r.base}/api/projects/${proj.id}/coordinator`, {
        method: 'POST',
        headers,
      })
      const { session_id: sessionId } = (await coordRes.json()) as { session_id: string }
      const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${sessionId}/ws`, {
        headers,
      } as unknown as string[])
      await new Promise(resolve => (ws.onopen = resolve))
      ws.send(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '/autocompact 160k' }] } }) + '\n')
      ws.send(JSON.stringify({ type: 'control_request', request_id: 'sync-coord-1', request: { subtype: 'get_settings' } }) + '\n')
      await new Promise(resolve => setTimeout(resolve, 150))
      const [p] = (await (await fetch(`${r.base}/api/projects`, { headers })).json()) as Record<string, unknown>[]
      expect(p!.coordinator_context_window).toBe(160_000)
      ws.close()
    } finally {
      rmSync(projDir, { recursive: true, force: true })
    }
  })

  it('persists child system/status permissionMode into session_settings and coordinator project', async () => {
    const childScript = `
      const rl = require('readline').createInterface({ input: process.stdin });
      rl.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.type === 'user') {
          process.stdout.write(JSON.stringify({ type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits', session_id: '' }) + '\\n');
        }
      });
    `
    const projDir = realpathSync(mkdtempSync(join(tmpdir(), 'web-status-mode-')))
    try {
      const r = start(
        { folderTrust: { isTrusted: () => true, save: () => {} } },
        () => spawn(process.execPath, ['-e', childScript], { stdio: ['pipe', 'pipe', 'pipe'] }),
      )
      const cookie = await signIn(r)
      const headers = { cookie, origin: r.origin, 'content-type': 'application/json' }
      const projRes = await fetch(`${r.base}/api/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'StatusMode', cwd: projDir, trust: true }),
      })
      const proj = (await projRes.json()) as { id: string }
      const coordRes = await fetch(`${r.base}/api/projects/${proj.id}/coordinator`, {
        method: 'POST',
        headers,
      })
      const { session_id: sessionId } = (await coordRes.json()) as { session_id: string }
      const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${sessionId}/ws`, {
        headers,
      } as unknown as string[])
      await new Promise(resolve => (ws.onopen = resolve))
      ws.send(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'exit plan' }] } }) + '\n')
      await new Promise(resolve => setTimeout(resolve, 150))
      const [p] = (await (await fetch(`${r.base}/api/projects`, { headers })).json()) as Record<string, unknown>[]
      expect(p!.permission_mode).toBe('acceptEdits')
      const { openProjectsDb, readSessionSettings } = await import('./projectsDb.js')
      const db = openProjectsDb(join(r.configDir, 'web', 'projects.sqlite'))
      try {
        expect(readSessionSettings(db, sessionId)?.permission_mode).toBe('acceptEdits')
      } finally {
        db.close()
      }
      ws.close()
    } finally {
      rmSync(projDir, { recursive: true, force: true })
    }
  })

  it('wires onSSHReady and copies project_id when forking a stopped SSH session in background mode', async () => {
    const { openProjectsDb, patchSessionMeta, readSessionMeta, writeSessionSSH } = await import('./projectsDb.js')
    const parentId = '11111111-1111-4111-8111-111111111111'
    const forkedId = '22222222-2222-4222-8222-222222222222'
    const seenOnReady: string[] = []
    const childScript = `
      const rl = require('readline').createInterface({ input: process.stdin });
      rl.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.type === 'control_request' && msg.request?.subtype === 'ssh_fork_session') {
          process.stdout.write(JSON.stringify({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: msg.request_id,
              response: { forked: true, session_id: '${forkedId}', title: 'Forked SSH', cwd: '/srv/app', messages: [{ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } }] }
            }
          }) + '\\n');
        } else if (msg.type === 'control_request' && msg.request?.subtype === 'ssh_list_tree') {
          process.stdout.write(JSON.stringify({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: msg.request_id,
              response: { entries: [{ name: 'README.md', type: 'file' }], truncated: false }
            }
          }) + '\\n');
        }
      });
    `
    const r = start(
      { folderTrust: { isTrusted: () => true, save: () => {} } },
      opts => {
        const targetId = opts.sessionId
        if (opts.sshHost && opts.onSSHReady) {
          seenOnReady.push(targetId)
          setTimeout(() => {
            opts.onSSHReady?.({
              remoteCwd: '/srv/app',
              sshRemoteToken: `tok-${targetId}`,
              target: 'orb',
            })
          }, 15)
        }
        return spawn(process.execPath, ['-e', childScript], { stdio: ['pipe', 'pipe', 'pipe'] })
      },
    )
    const cookie = await signIn(r)
    const headers = { cookie, origin: r.origin, 'content-type': 'application/json' }
    const projRes = await fetch(`${r.base}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'SSHForkProj', cwd: r.workspace, trust: true }),
    })
    const proj = (await projRes.json()) as { id: string }
    const db = openProjectsDb(join(r.configDir, 'web', 'projects.sqlite'))
    try {
      writeSessionSSH(db, parentId, 'orb', '/srv/app')
      patchSessionMeta(db, parentId, { title: 'Parent SSH', project_id: proj.id })
    } finally {
      db.close()
    }
    const forkRes = await fetch(`${r.base}/api/history/${parentId}/fork`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ background: true, prompt: 'continue' }),
    })
    expect(forkRes.status).toBe(200)
    expect(await forkRes.json()).toMatchObject({ session_id: forkedId, running: true })
    expect(seenOnReady).toEqual([parentId, forkedId])
    await new Promise(resolve => setTimeout(resolve, 60))
    const filesRes = await fetch(`${r.base}/api/files/${forkedId}/list?q=`, { headers: { cookie } })
    expect(filesRes.status).toBe(200)
    const db2 = openProjectsDb(join(r.configDir, 'web', 'projects.sqlite'))
    try {
      expect(readSessionMeta(db2).get(forkedId)?.projectId).toBe(proj.id)
    } finally {
      db2.close()
    }
  })
})

describe('manual restart on auth, session config, and project changes', () => {
  it('does not auto-restart running local sessions on auth changes; restarts only when explicitly requested with cross-provider stripping', async () => {
    const keys = new Map<string, string>()
    const providerFlag = (provider: string) => {
      if (provider === 'openai') {
        process.env.CLAUDE_CODE_USE_OPENAI = '1'
        delete process.env.CLAUDE_CODE_USE_GEMINI
      } else if (provider === 'gemini') {
        process.env.CLAUDE_CODE_USE_GEMINI = '1'
        delete process.env.CLAUDE_CODE_USE_OPENAI
      } else {
        delete process.env.CLAUDE_CODE_USE_OPENAI
        delete process.env.CLAUDE_CODE_USE_GEMINI
      }
    }
    let activeProvider: 'anthropic' | 'openai' | 'gemini' = 'anthropic'
    const accountMock: AccountBackend = {
      status: async () => ({
        provider: activeProvider,
        kind: keys.has(activeProvider) ? 'apikey' : null,
        source: keys.has(activeProvider) ? 'config' : undefined,
        keys: (['anthropic', 'openai', 'gemini'] as const).map(p => ({
          provider: p,
          source: keys.has(p) ? 'config' : null,
          base_url: null,
        })),
        oauth: [],
      }),
      useApiKey: async (p, key) => {
        activeProvider = p
        if (key) keys.set(p, key)
        providerFlag(p)
      },
      removeApiKey: async p => {
        keys.delete(p)
      },
      setBaseUrl: async () => {},
      startOAuth: () => {
        throw new Error('unused')
      },
      useOAuth: async () => {},
      logout: async () => {
        keys.delete(activeProvider)
      },
      readSettings: async () => ({
        uiName: '',
        daybreak: 'off',
      }),
      writeSettings: async () => {},
      usage: async () => ({}),
    }
    const r = start({ account: accountMock, discoverModels: false })
    const cookie = await signIn(r)
    const headers = { cookie, origin: r.origin, 'content-type': 'application/json' }
    const waitFor = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(20)
      expect(check()).toBe(true)
    }

    const created = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: 'opus', effort: 'high', permission_mode: 'acceptEdits' }),
    })
    expect(created.status).toBe(200)
    const { session_id: id } = (await created.json()) as { session_id: string }

    const written: Array<{ sid: string; msg: Record<string, unknown> }> = []
    const origWrite = r.manager.write.bind(r.manager)
    spyOn(r.manager, 'write').mockImplementation((sid, data) => {
      for (const line of data.split('\n').filter(Boolean)) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>
          if (parsed.type === 'control_request') written.push({ sid, msg: parsed })
        } catch {
          // ignore
        }
      }
      origWrite(sid, data)
    })

    const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${id}/ws`, { headers } as unknown as string[])
    const received: Record<string, unknown>[] = []
    ws.onmessage = ev => received.push(JSON.parse(String(ev.data)) as Record<string, unknown>)
    await new Promise(resolve => (ws.onopen = resolve))

    try {
      const authReqs = () =>
        written.filter(w => w.sid === id && (w.msg.request as { subtype?: string })?.subtype === 'reload_auth')
      const cfgReqs = (sid: string) =>
        written.filter(w => w.sid === sid && (w.msg.request as { subtype?: string })?.subtype === 'apply_session_config')

      // Same-provider rotation sends reload_auth with reset_model: false; no respawn.
      const rot = await fetch(`${r.base}/api/account/api-key`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ provider: 'anthropic', key: 'sk-ant-rotated-1234567890' }),
      })
      expect(rot.status).toBe(200)
      await waitFor(() => authReqs().length === 1)
      expect(authReqs()[0]!.msg.request).toMatchObject({
        subtype: 'reload_auth',
        reset_model: false,
      })

      // Cross-provider switch sends reload_auth with reset_model: true and strips old-provider SQLite settings; no respawn.
      const swOpenAI = await fetch(`${r.base}/api/account/api-key`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ provider: 'openai', key: 'sk-oai-test-1234567890' }),
      })
      expect(swOpenAI.status).toBe(200)
      await waitFor(() => authReqs().length === 2)
      expect(authReqs()[1]!.msg.request).toMatchObject({
        subtype: 'reload_auth',
        reset_model: true,
      })
      expect(r.spawned.length).toBe(1)
      expect(received.some(m => m.type === 'system' && m.subtype === 'session_respawned')).toBe(false)

      const { openProjectsDb, readSessionSettings } = await import('./projectsDb.js')
      const db = openProjectsDb(join(r.configDir, 'web', 'projects.sqlite'))
      try {
        expect(readSessionSettings(db, id)).toMatchObject({
          provider: 'openai',
          model: null,
          effort: null,
          permission_mode: 'acceptEdits',
        })
      } finally {
        db.close()
      }

      // PUT /api/sessions/:id/config hot-reloads in-process without restarting.
      const saveCfg = await fetch(`${r.base}/api/sessions/${id}/config`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ profile_id: null, overrides: { hooks: false } }),
      })
      expect(saveCfg.status).toBe(200)
      expect(await saveCfg.json()).toMatchObject({ applied: 'hot_reloaded', restart: null })
      await waitFor(() => cfgReqs(id).length === 1)
      expect(r.spawned.length).toBe(1)
      expect(received.some(m => m.type === 'system' && m.subtype === 'session_respawned')).toBe(false)

      // Legacy restart field is rejected by strict schema.
      const badRestart = await fetch(`${r.base}/api/sessions/${id}/config`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ profile_id: null, overrides: { hooks: false }, restart: true }),
      })
      expect(badRestart.status).toBe(400)

      // Project settings PATCH hot-reloads coordinator in-process without restarting.
      const projDir = realpathSync(mkdtempSync(join(tmpdir(), 'web-proj-restart-')))
      try {
        const projRes = await fetch(`${r.base}/api/projects`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ name: 'P1', cwd: projDir, trust: true }),
        })
        expect(projRes.status).toBe(201)
        const proj = (await projRes.json()) as { id: string }
        const coordRes = await fetch(`${r.base}/api/projects/${proj.id}/coordinator`, {
          method: 'POST',
          headers,
          body: JSON.stringify({}),
        })
        expect(coordRes.status).toBe(200)
        const { session_id: coordId } = (await coordRes.json()) as { session_id: string }
        await waitFor(() => r.spawned.length === 2)

        const patchCoord = await fetch(`${r.base}/api/projects/${proj.id}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ instructions: 'updated via hot reload' }),
        })
        expect(patchCoord.status).toBe(200)
        await waitFor(() => cfgReqs(coordId).length === 1)
        expect(cfgReqs(coordId)[0]!.msg.request).toMatchObject({
          subtype: 'apply_session_config',
          coordinator: { append_system_prompt: 'updated via hot reload' },
        })
        expect(r.spawned.length).toBe(2)

        const badProjRestart = await fetch(`${r.base}/api/projects/${proj.id}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ instructions: 'bad', restart: true }),
        })
        expect(badProjRestart.status).toBe(400)
      } finally {
        rmSync(projDir, { recursive: true, force: true })
      }
    } finally {
      ws.close()
    }
  })

  it('serves /api/ext/config and fans out sync_config and config_changed on UI and /config updates', async () => {
    const childSawSync: string[] = []
    const r = start({ discoverModels: false }, options => {
      const child = spawn(
        process.execPath,
        [
          '-e',
          `
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
let buf = ''
process.on('SIGTERM', () => process.exit(0))
process.stdin.on('data', chunk => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\\n')) !== -1) {
    const msg = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    if (msg.type === 'control_request') {
      if (msg.request.subtype === 'sync_config') {
        process.stderr.write('SYNC:' + msg.request_id + '\\n')
      }
      out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
    }
    if (msg.type === 'user') {
      out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })
    }
  }
})
          `,
        ],
        { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', 'pipe'] },
      )
      child.stderr?.on('data', chunk => {
        for (const line of String(chunk).split('\n')) {
          if (line.startsWith('SYNC:')) childSawSync.push(line)
        }
      })
      return child
    })
    const waitFor = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(20)
      expect(check()).toBe(true)
    }
    const cookie = await signIn(r)
    const headers = { cookie, origin: r.origin, 'content-type': 'application/json' }
    const listed = await (await fetch(`${r.base}/api/ext/config`, { headers })).json()
    expect(Array.isArray(listed.rows)).toBe(true)
    expect(listed.rows.some((row: { key: string }) => row.key === 'autoCompact')).toBe(true)

    const createRes = await fetch(`${r.base}/api/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cwd: r.workspace }),
    })
    expect(createRes.status).toBe(200)
    const { session_id: id } = (await createRes.json()) as { session_id: string }

    const ws = new WebSocket(`${r.base.replace('http', 'ws')}/api/sessions/${id}/ws`, {
      headers: { cookie, origin: r.origin },
    } as unknown as string[])
    const received: Record<string, unknown>[] = []
    ws.addEventListener('message', ev => received.push(JSON.parse(String(ev.data)) as Record<string, unknown>))
    await new Promise<void>(resolve => ws.addEventListener('open', () => resolve()))
    try {
      const putRes = await fetch(`${r.base}/api/ext/config`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ key: 'memoryExtraction', value: 'sessionEnd' }),
      })
      expect(putRes.status).toBe(200)
      const putBody = (await putRes.json()) as { value: string; rows: { key: string; value: unknown }[] }
      expect(putBody.value).toBe('sessionEnd')
      expect(putBody.rows.find(row => row.key === 'memoryExtraction')?.value).toBe('sessionEnd')
      await waitFor(() => childSawSync.length >= 1)
      await waitFor(() => received.some(m => m.type === 'system' && m.subtype === 'config_changed'))
      // Internal ws-config-sync control responses must not leak to the browser socket.
      expect(
        received.some(
          m =>
            m.type === 'control_response' &&
            String((m.response as { request_id?: unknown } | undefined)?.request_id ?? '').startsWith('ws-config-sync-'),
        ),
      ).toBe(false)

      const countBeforePatch = received.filter(m => m.type === 'system' && m.subtype === 'config_changed').length
      const syncBeforeCmd = childSawSync.length
      // Simulate /config chat command completing on session `id`.
      ws.send(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '/config autoCompact=false' }] } }) + '\n')
      await waitFor(() => received.filter(m => m.type === 'system' && m.subtype === 'config_changed').length > countBeforePatch)
      // Originating session is excluded from its own sync_config fan-out.
      expect(childSawSync.length).toBe(syncBeforeCmd)
    } finally {
      ws.close()
    }
  })

  it('supports scoped /api/ext/config (user/project/local), batch entries, unset, and isolates CLI ~/.claude', async () => {
    const rDefault = start({ usesDefaultWorkspace: true, discoverModels: false })
    const cookieDefault = await signIn(rDefault)
    const headersDefault = { cookie: cookieDefault, origin: rDefault.origin, 'content-type': 'application/json' }
    const defaultUser = (await (await fetch(`${rDefault.base}/api/ext/config`, { headers: headersDefault })).json()) as {
      scope: string
      profile: string
      hasProjectScope: boolean
      scopePaths: { user: string; project: string | null; local: string | null }
    }
    expect(defaultUser.scope).toBe('user')
    expect(defaultUser.profile).toBe('web')
    expect(defaultUser.hasProjectScope).toBe(false)
    expect(defaultUser.scopePaths.project).toBeNull()
    expect(defaultUser.scopePaths.local).toBeNull()
    expect((await fetch(`${rDefault.base}/api/ext/config?scope=project`, { headers: headersDefault })).status).toBe(400)
    expect((await fetch(`${rDefault.base}/api/ext/config?scope=local`, { headers: headersDefault })).status).toBe(400)

    const r = start({ usesDefaultWorkspace: false, discoverModels: false })
    const cookie = await signIn(r)
    const headers = { cookie, origin: r.origin, 'content-type': 'application/json' }
    const cliSettings = join(r.configDir, 'settings.json')
    const cliSettingsExisted = existsSync(cliSettings)

    const userRes = (await (await fetch(`${r.base}/api/ext/config?scope=user`, { headers })).json()) as {
      hasProjectScope: boolean
      scopePaths: { user: string; project: string | null; local: string | null }
    }
    expect(userRes.hasProjectScope).toBe(true)
    expect(userRes.scopePaths.project).toContain('.claude/settings.json')
    expect(userRes.scopePaths.local).toContain('.claude/settings.local.json')

    const batchRes = await fetch(`${r.base}/api/ext/config?scope=local`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        scope: 'local',
        entries: [
          { key: 'tips', value: false },
          { key: 'memoryExtraction', value: 'everyTurns' },
        ],
      }),
    })
    expect(batchRes.status).toBe(200)
    const batchBody = (await batchRes.json()) as {
      applied: { key: string; value: unknown }[]
      rows: { key: string; value: unknown; effectiveSource?: string; hasScopeOverride?: boolean }[]
    }
    expect(batchBody.applied).toEqual([
      { key: 'tips', value: false },
      { key: 'memoryExtraction', value: 'everyTurns' },
    ])
    expect(batchBody.rows.find(row => row.key === 'tips')).toMatchObject({
      value: false,
      effectiveSource: 'local',
      hasScopeOverride: true,
    })

    const localFile = join(r.workspace, '.claude', 'settings.local.json')
    expect(existsSync(localFile)).toBe(true)
    expect(JSON.parse(readFileSync(localFile, 'utf8'))).toMatchObject({
      spinnerTipsEnabled: false,
      memory: { extraction: 'everyTurns' },
    })
    expect(existsSync(cliSettings)).toBe(cliSettingsExisted)

    const unsetRes = await fetch(`${r.base}/api/ext/config?scope=local`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ scope: 'local', key: 'tips', unset: true }),
    })
    expect(unsetRes.status).toBe(200)
    const localAfter = JSON.parse(readFileSync(localFile, 'utf8')) as Record<string, unknown>
    expect(localAfter.spinnerTipsEnabled).toBeUndefined()
  })
})
