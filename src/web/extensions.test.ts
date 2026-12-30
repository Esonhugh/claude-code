import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { spawn } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// Settings, skills and memory resolve under CLAUDE_CONFIG_DIR and the
// original cwd; both point into temp folders before anything loads them.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'web-ext-')))
const configDir = join(root, 'config')
const workspace = join(root, 'workspace')
mkdirSync(configDir, { recursive: true })
mkdirSync(workspace, { recursive: true })
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR
process.env.CLAUDE_CONFIG_DIR = configDir

const { getCwdState, getOriginalCwd, setOriginalCwd, setCwdState } = await import('../bootstrap/state.js')
const secureStorageModule = await import('../utils/secureStorage/index.js')
const { plainTextStorage } = await import('../utils/secureStorage/plainTextStorage.js')
const { resetSettingsCache } = await import('../utils/settings/settingsCache.js')
const ext = await import('./extensions.js')
const { startWebServer } = await import('./webServer.js')
const { SessionManager } = await import('../server/sessionManager.js')
const { createServerLogger } = await import('../server/serverLog.js')

const userSettings = () => JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8'))

let priorOriginalCwd: string
let priorCwd: string
let secureStorageSpy: ReturnType<typeof spyOn<typeof secureStorageModule, 'getSecureStorage'>> | undefined

beforeAll(() => {
  priorOriginalCwd = getOriginalCwd()
  priorCwd = getCwdState()
  // Plugin secrets would go to the real keychain on macOS; redirect to plainTextStorage under temp CLAUDE_CONFIG_DIR.
  secureStorageSpy = spyOn(secureStorageModule, 'getSecureStorage').mockReturnValue(
    plainTextStorage as unknown as ReturnType<typeof secureStorageModule.getSecureStorage>,
  )
  setOriginalCwd(workspace)
  setCwdState(workspace)
  resetSettingsCache()
})

afterAll(() => {
  secureStorageSpy?.mockRestore()
  setOriginalCwd(priorOriginalCwd)
  setCwdState(priorCwd)
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir
  resetSettingsCache()
  rmSync(root, { recursive: true, force: true })
})

describe('parseWebMarketplaceSource', () => {
  it('accepts owner/repo and https URLs only', () => {
    expect(ext.parseWebMarketplaceSource('anthropics/claude-plugins-official')).toBe(
      'anthropics/claude-plugins-official',
    )
    expect(ext.parseWebMarketplaceSource(' https://github.com/a/b.git ')).toBe('https://github.com/a/b.git')
    for (const bad of [
      '/etc/passwd',
      './plugins',
      '../x',
      '~/market',
      'git@github.com:a/b.git',
      'http://example.com/m.json',
      'https://user:pw@example.com/m.json',
      'file:///etc/passwd',
      'a/b c',
      '--upload-pack=x',
    ]) {
      expect(ext.parseWebMarketplaceSource(bad)).toBeUndefined()
    }
  })
})

describe('scanModSource', () => {
  it('finds the events and UI components a mod registers', () => {
    const src = `export default $ => {
      $.on('turn.complete', async () => {})
      $.on("ui.render", { component: 'AbovePrompt' }, async () => {})
      $.command.register('replay', () => {})
    }`
    expect(ext.scanModSource(src)).toEqual({
      events: ['turn.complete', 'ui.render', 'command.run'],
      surfaces: ['AbovePrompt'],
    })
  })
})

describe('hooks', () => {
  it('lists hooks from every settings file, read-only, including ones written since the last read', async () => {
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '~/block-rm.sh', timeout: 10 }] }],
          PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'http', url: 'https://example.invalid/hook' }] }],
        },
      }),
    )
    mkdirSync(join(workspace, '.claude'), { recursive: true })
    writeFileSync(
      join(workspace, '.claude', 'settings.json'),
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } }),
    )
    resetSettingsCache()
    const listed = await ext.listHooks()
    expect(listed.disabled).toBe(false)
    expect(listed.hooks.map(h => [h.event, h.matcher, h.command, h.source])).toEqual([
      ['PreToolUse', 'Bash', '~/block-rm.sh', 'user'],
      ['PostToolUse', 'Bash', 'https://example.invalid/hook', 'user'],
      ['Stop', '', 'echo done', 'project'],
    ])
    expect(listed.hooks[0]!.timeout).toBe(10)
    expect('addHook' in ext || 'deleteHook' in ext || 'setHooksDisabled' in ext).toBe(false)
    writeFileSync(join(configDir, 'settings.json'), '{}')
    writeFileSync(join(workspace, '.claude', 'settings.json'), '{}')
    resetSettingsCache()
  })
})

describe('skills', () => {
  it('lists a user skill, previews SKILL.md and turns it off in local settings', async () => {
    const dir = join(configDir, 'skills', 'weekly-report')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: weekly-report\ndescription: 把本周会话整理成周报\n---\n# 步骤\n')
    const skill = (await ext.listSkills()).find(s => s.name === 'weekly-report')!
    expect(skill).toMatchObject({ group: 'user', on: true, toggleable: true, description: '把本周会话整理成周报' })
    expect((await ext.skillContent('weekly-report')).content).toContain('# 步骤')

    await ext.setSkillEnabled('weekly-report', false)
    const local = JSON.parse(readFileSync(join(workspace, '.claude', 'settings.local.json'), 'utf8'))
    expect(local.skillOverrides).toEqual({ 'weekly-report': 'off' })
    expect((await ext.listSkills()).find(s => s.name === 'weekly-report')!.on).toBe(false)
    await ext.setSkillEnabled('weekly-report', true)
    expect((await ext.listSkills()).find(s => s.name === 'weekly-report')!.on).toBe(true)

    await expect(ext.skillContent('../etc')).rejects.toThrow('Invalid skill name')
    await expect(ext.skillContent('no-such-skill')).rejects.toThrow('Skill not found')
  })
})

describe('memory', () => {
  it('lists CLAUDE.md files with their text', async () => {
    writeFileSync(join(configDir, 'CLAUDE.md'), '# 偏好\n- 默认使用中文回答。\n')
    writeFileSync(join(workspace, 'CLAUDE.md'), '# 论文评审项目\n')
    const list = await ext.listMemory()
    expect(list.files.find(f => f.kind === 'user')?.body).toContain('默认使用中文回答')
    expect(list.files.find(f => f.kind === 'project')?.body).toContain('论文评审项目')
    expect(list.files.every(f => !('path' in f))).toBe(true)
  })

  it('switches auto memory and the FTS index in user settings', () => {
    ext.setMemoryToggle('autoMemory', false)
    ext.setMemoryToggle('sqlite', true)
    expect(userSettings()).toMatchObject({ autoMemoryEnabled: false, memory: { sqlite: { enabled: true } } })
    ext.setMemoryToggle('autoMemory', true)
    ext.setMemoryToggle('sqlite', false)
  })

  it('searches memory and sessions apart, one row per session, across Chinese scripts', async () => {
    const prevOverride = process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
    const prevDisable = process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY
    process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = join(root, 'memory')
    // Cloud containers turn auto memory off by default.
    process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '0'
    const { getAutoMemPath } = await import('../memdir/paths.js')
    const { getProjectDir } = await import('../utils/sessionStorage.js')
    getAutoMemPath.cache.clear?.()
    mkdirSync(getAutoMemPath(), { recursive: true })
    writeFileSync(join(getAutoMemPath(), 'flow.md'), '---\nname: flow\n---\n發布流程：先合併到 dev。')
    const projectDir = getProjectDir(workspace)
    mkdirSync(projectDir, { recursive: true })
    const line = (i: number) => JSON.stringify({ type: 'user', message: { role: 'user', content: `发布 发布 note ${i}` } })
    writeFileSync(join(projectDir, 'old.jsonl'), Array.from({ length: 60 }, (_, i) => line(i)).join('\n') + '\n')
    ext.setMemoryToggle('sqlite', true)
    resetSettingsCache()
    try {
      const flow = (await ext.listMemory()).files.find(f => f.title === 'flow')
      const found = await ext.searchMemoryIndex('发布', 'all')
      expect(found.memory.map(m => m.id)).toEqual([flow!.id])
      expect(found.memory[0]?.snippet).toContain('[發布]')
      expect(found.sessions).toHaveLength(1)
      expect(found.sessions[0]?.session).toBe('old')
    } finally {
      ext.setMemoryToggle('sqlite', false)
      resetSettingsCache()
      if (prevOverride === undefined) delete process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
      else process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = prevOverride
      if (prevDisable === undefined) delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY
      else process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = prevDisable
      getAutoMemPath.cache.clear?.()
    }
  })

  it('lists and finds every memory file and counts every matching session', async () => {
    const prevOverride = process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
    const prevDisable = process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY
    process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = join(root, 'memory-many')
    process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '0'
    const { getAutoMemPath } = await import('../memdir/paths.js')
    const { getProjectDir } = await import('../utils/sessionStorage.js')
    getAutoMemPath.cache.clear?.()
    mkdirSync(getAutoMemPath(), { recursive: true })
    for (let i = 0; i < 250; i++) {
      const file = join(getAutoMemPath(), `note_${i}.md`)
      writeFileSync(file, `---\nname: note ${i}\n---\nservice-${i} dashboard`)
      // note_0 is the oldest file.
      utimesSync(file, 1_700_000_000 + i, 1_700_000_000 + i)
    }
    const projectDir = getProjectDir(workspace)
    mkdirSync(projectDir, { recursive: true })
    const line = (i: number) => JSON.stringify({ type: 'user', message: { role: 'user', content: `pelican step ${i}` } })
    writeFileSync(join(projectDir, 'long.jsonl'), Array.from({ length: 60 }, (_, i) => line(i)).join('\n') + '\n')
    for (let s = 0; s < 8; s++) writeFileSync(join(projectDir, `short-${s}.jsonl`), line(s) + '\n')
    ext.setMemoryToggle('sqlite', true)
    resetSettingsCache()
    try {
      const list = await ext.listMemory()
      expect(list.files.filter(f => f.kind === 'auto')).toHaveLength(250)
      const oldest = list.files.find(f => f.title === 'note_0')
      expect((await ext.searchMemoryIndex('service-0', 'memory')).memory.map(m => m.id)).toContain(oldest!.id)
      expect(new Set((await ext.searchMemoryIndex('dashboard', 'memory')).memory.map(m => m.id)).size).toBe(250)
      const sessions = (await ext.searchMemoryIndex('pelican', 'session')).sessions.map(s => s.session)
      expect(sessions.sort()).toEqual(['long', ...Array.from({ length: 8 }, (_, s) => `short-${s}`)])
    } finally {
      ext.setMemoryToggle('sqlite', false)
      resetSettingsCache()
      if (prevOverride === undefined) delete process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
      else process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = prevOverride
      if (prevDisable === undefined) delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY
      else process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = prevDisable
      getAutoMemPath.cache.clear?.()
    }
  })

  it('finds cross-project auto memories, session titles, and active project CLAUDE.md when running from default web workspace', async () => {
    const prevOverride = process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
    const prevDisable = process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY
    delete process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
    process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '0'
    const { getAutoMemPath } = await import('../memdir/paths.js')
    const { getProjectDir } = await import('../utils/sessionStorage.js')
    getAutoMemPath.cache.clear?.()

    const realProj = join(root, 'real-project')
    mkdirSync(join(realProj, '.claude', 'rules'), { recursive: true })
    writeFileSync(join(realProj, 'CLAUDE.md'), '# 真实项目\n此仓库使用 搜索 关键词检验。\n')
    writeFileSync(join(realProj, '.claude', 'rules', 'search.md'), '规则目录也要参与 搜索 检索。\n')

    const realProjectDir = getProjectDir(realProj)
    mkdirSync(join(realProjectDir, 'memory'), { recursive: true })
    writeFileSync(join(realProjectDir, 'memory', 'vcam-note.md'), '---\nname: vcam\n---\n关于 搜索 与 記憶 检索的笔记。\n')
    writeFileSync(
      join(realProjectDir, '11111111-2222-4333-8444-555555555555.jsonl'),
      JSON.stringify({ type: 'user', message: { role: 'user', content: '排查 搜索 功能返回 0 条结果' } }) +
        '\n' +
        JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: '检查 memoryIndex 的 cwd 范围。' } }) +
        '\n',
    )
    writeFileSync(
      join(realProjectDir, 'agent-sidechain.jsonl'),
      JSON.stringify({ type: 'user', isSidechain: true, message: { role: 'user', content: 'sidechain 搜索 transcript' } }) + '\n',
    )

    ext.setMemoryToggle('sqlite', true)
    resetSettingsCache()
    try {
      // Without contextCwd, cross-project auto-memories and cross-project sessions are still discoverable.
      const defaultListed = await ext.listMemory()
      expect(defaultListed.files.map(f => f.title)).toContain('vcam-note')
      const foundDefault = await ext.searchMemoryIndex('搜索', 'all')
      expect(foundDefault.memory.length).toBeGreaterThanOrEqual(1)
      expect(foundDefault.sessions.map(s => s.session)).toEqual(['11111111-2222-4333-8444-555555555555'])
      expect(foundDefault.sessions[0]?.title).toContain('排查 搜索')

      // With contextCwd, the active project's CLAUDE.md & .claude/rules/*.md appear and match FTS search too.
      const ctxListed = await ext.listMemory(realProj)
      expect(ctxListed.files.find(f => f.kind === 'project')?.body).toContain('真实项目')
      expect(ctxListed.files.map(f => f.title)).toContain('search.md')
      const foundCtx = await ext.searchMemoryIndex('搜索', 'all', realProj)
      const hitIds = new Set(foundCtx.memory.map(m => m.id))
      const projClaude = ctxListed.files.find(f => f.kind === 'project')
      const ruleFile = ctxListed.files.find(f => f.title === 'search.md')
      const autoNote = ctxListed.files.find(f => f.title === 'vcam-note')
      expect(hitIds.has(projClaude!.id)).toBe(true)
      expect(hitIds.has(ruleFile!.id)).toBe(true)
      expect(hitIds.has(autoNote!.id)).toBe(true)
    } finally {
      ext.setMemoryToggle('sqlite', false)
      resetSettingsCache()
      if (prevOverride === undefined) delete process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE
      else process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE = prevOverride
      if (prevDisable === undefined) delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY
      else process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = prevDisable
      getAutoMemPath.cache.clear?.()
    }
  })
})

describe('channels', () => {
  it('stores default --channels entries and ignores invalid ones', async () => {
    await ext.setDefaultChannel(configDir, 'telegram@claude-plugins-official', true)
    expect(ext.readDefaultChannels(configDir)).toEqual(['plugin:telegram@claude-plugins-official'])
    await expect(ext.setDefaultChannel(configDir, 'telegram', true)).rejects.toThrow('plugin@marketplace')
    await expect(ext.setDefaultChannel(configDir, '../x@y', true)).rejects.toThrow('Invalid plugin id')
    writeFileSync(join(configDir, 'web', 'channels.json'), JSON.stringify({ channels: ['server:evil', 'plugin:a@b'] }))
    expect(ext.readDefaultChannels(configDir)).toEqual(['plugin:a@b'])
    await ext.setDefaultChannel(configDir, 'a@b', false)
    expect(ext.readDefaultChannels(configDir)).toEqual([])
  })

  it('lists approved channel plugins that declare no channels, like the official telegram', async () => {
    const market = join(root, 'channel-market')
    const plugin = (name: string, manifest: object) => {
      mkdirSync(join(market, 'plugins', name, '.claude-plugin'), { recursive: true })
      writeFileSync(join(market, 'plugins', name, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version: '1.0.0', ...manifest }))
      writeFileSync(join(market, 'plugins', name, '.mcp.json'), JSON.stringify({ mcpServers: { [name]: { command: 'true' } } }))
    }
    plugin('telegram', {})
    plugin('notes', {})
    plugin('pager', { channels: [{ server: 'pager', displayName: 'Pager' }] })
    mkdirSync(join(market, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(market, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'claude-plugins-official',
        owner: { name: 't' },
        plugins: ['telegram', 'notes', 'pager'].map(name => ({ name, source: `./plugins/${name}` })),
      }),
    )
    const pluginsDir = join(configDir, 'plugins')
    mkdirSync(pluginsDir, { recursive: true })
    writeFileSync(
      join(pluginsDir, 'known_marketplaces.json'),
      JSON.stringify({
        'claude-plugins-official': { source: { source: 'directory', path: market }, installLocation: market, lastUpdated: '2026-11-03T00:00:00.000Z' },
      }),
    )
    try {
      for (const name of ['telegram', 'notes', 'pager']) await ext.pluginAction('install', `${name}@claude-plugins-official`)
      const channels = await ext.listChannels(configDir)
      expect(channels.map(c => [c.plugin, c.server, c.displayName]).sort()).toEqual([
        ['pager@claude-plugins-official', 'plugin:pager:pager', 'Pager'],
        ['telegram@claude-plugins-official', 'plugin:telegram:telegram', 'telegram'],
      ])
      const { discover } = await ext.listPlugins()
      expect(discover.filter(p => p.channel).map(p => p.name).sort()).toEqual(['telegram'])
    } finally {
      for (const name of ['telegram', 'notes', 'pager']) await ext.pluginAction('uninstall', `${name}@claude-plugins-official`).catch(() => {})
      rmSync(join(pluginsDir, 'known_marketplaces.json'))
    }
  })
})

describe('/api/ext endpoints', () => {
  const TOKEN = 'ext-test-token'
  const start = () => {
    const manager = new SessionManager({
      spawn: () => spawn(process.execPath, ['-e', ''], { stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    const server = startWebServer(
      {
        host: '127.0.0.1',
        port: 0,
        token: TOKEN,
        cookieKey: Buffer.alloc(32, 2),
        workspace,
        uploadsDir: join(configDir, 'web', 'uploads'),
        configDir,
      },
      manager,
      new Map(),
      createServerLogger({ write: () => {} }),
    )
    return { base: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) }
  }

  it('needs the cookie and same origin, validates bodies, and round-trips a hook', async () => {
    const { base, stop } = start()
    try {
      expect((await fetch(`${base}/api/ext/hooks`)).status).toBe(401)
      const signIn = await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' })
      const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!
      const send = (method: string, path: string, body?: unknown, origin = base) =>
        fetch(`${base}${path}`, {
          method,
          headers: { cookie, origin, 'content-type': 'application/json' },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        })
      // Read-only, like the TUI's /hooks: no writes, and an edit made outside shows on the next read.
      const hook = { event: 'UserPromptSubmit', matcher: '', command: 'python add-date.py', timeout: 5, source: 'user' }
      expect((await send('PUT', '/api/ext/memory', { key: 'autoMemory', on: false }, 'http://evil.example')).status).toBe(403)
      expect((await send('POST', '/api/ext/hooks', hook)).status).toBe(404)
      expect((await send('PUT', '/api/ext/hooks', { id: 'x', ...hook })).status).toBe(404)
      expect((await send('DELETE', '/api/ext/hooks', { id: 'x' })).status).toBe(404)
      expect((await send('PUT', '/api/ext/hooks/disabled', { on: true })).status).toBe(404)
      expect(userSettings().hooks).toBeUndefined()
      expect(userSettings().disableAllHooks).toBeUndefined()
      writeFileSync(
        join(configDir, 'settings.json'),
        JSON.stringify({ ...userSettings(), hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo by-hand' }] }] } }),
      )
      const reread = (await (await send('GET', '/api/ext/hooks')).json()) as { hooks: { command: string }[] }
      expect(reread.hooks.map(h => h.command)).toContain('echo by-hand')
      writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ ...userSettings(), hooks: undefined }))

      expect((await send('PUT', '/api/ext/skills/..%2F..%2Fetc', { on: false })).status).toBe(400)
      expect((await send('POST', '/api/ext/plugins', { id: '../../x', action: 'install' })).status).toBe(400)
      expect((await send('POST', '/api/ext/plugins', { id: 'x', action: 'rm -rf' })).status).toBe(400)
      expect((await send('POST', '/api/ext/marketplaces', { source: '/etc' })).status).toBe(400)
      expect((await send('PUT', '/api/ext/mods/..%2Fx/source', { source: '' })).status).toBe(400)
      expect((await send('GET', '/api/ext/nope')).status).toBe(404)
      const stats = (await (await send('GET', '/api/ext/stats')).json()) as { hours: number[] }
      expect(stats.hours).toHaveLength(24)
    } finally {
      stop()
    }
  })

  it('resolves project context for GET /api/ext/memory and /api/ext/memory/search', async () => {
    const trustedProj = join(root, 'http-mem-proj')
    mkdirSync(trustedProj, { recursive: true })
    writeFileSync(join(trustedProj, 'CLAUDE.md'), '# HTTP 项目\nHTTP 上下文索引关键词。\n')
    const manager = new SessionManager({
      spawn: () => spawn(process.execPath, ['-e', ''], { stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    const server = startWebServer(
      {
        host: '127.0.0.1',
        port: 0,
        token: TOKEN,
        cookieKey: Buffer.alloc(32, 3),
        workspace,
        uploadsDir: join(configDir, 'web', 'uploads'),
        configDir,
        projectsDb: ':memory:',
        folderTrust: { isTrusted: dir => dir === trustedProj, save: () => {} },
      },
      manager,
      new Map(),
      createServerLogger({ write: () => {} }),
    )
    const base = `http://127.0.0.1:${server.port}`
    try {
      const signIn = await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' })
      const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!
      const req = (method: string, path: string, body?: unknown) =>
        fetch(`${base}${path}`, {
          method,
          headers: { cookie, origin: base, 'content-type': 'application/json' },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        })
      const created = (await (await req('POST', '/api/projects', { name: 'HTTP Mem', cwd: trustedProj })).json()) as { id: string }
      await req('PUT', '/api/ext/memory', { key: 'sqlite', on: true })
      const listed = (await (await req('GET', `/api/ext/memory?project=${encodeURIComponent(created.id)}`)).json()) as {
        files: { id: string; kind: string; body: string }[]
      }
      const projMd = listed.files.find(f => f.kind === 'project')
      expect(projMd?.body).toContain('HTTP 上下文索引关键词')
      const searched = (await (
        await req('GET', `/api/ext/memory/search?q=${encodeURIComponent('关键词')}&scope=all&project=${encodeURIComponent(created.id)}`)
      ).json()) as { memory: { id: string }[] }
      expect(searched.memory.map(m => m.id)).toContain(projMd!.id)
    } finally {
      ext.setMemoryToggle('sqlite', false)
      resetSettingsCache()
      server.stop(true)
    }
  })

  it('creates missing project CLAUDE.md via POST /api/ext/memory without overwriting existing content', async () => {
    const emptyProj = join(root, 'http-mem-create-proj')
    mkdirSync(emptyProj, { recursive: true })
    const manager = new SessionManager({
      spawn: () => spawn(process.execPath, ['-e', ''], { stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    const server = startWebServer(
      {
        host: '127.0.0.1',
        port: 0,
        token: TOKEN,
        cookieKey: Buffer.alloc(32, 4),
        workspace,
        uploadsDir: join(configDir, 'web', 'uploads'),
        configDir,
        projectsDb: ':memory:',
        folderTrust: { isTrusted: dir => dir === emptyProj, save: () => {} },
      },
      manager,
      new Map(),
      createServerLogger({ write: () => {} }),
    )
    const base = `http://127.0.0.1:${server.port}`
    try {
      const signIn = await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' })
      const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!
      const req = (method: string, path: string, body?: unknown) =>
        fetch(`${base}${path}`, {
          method,
          headers: { cookie, origin: base, 'content-type': 'application/json' },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        })
      const createdProj = (await (await req('POST', '/api/projects', { name: 'Create Mem', cwd: emptyProj })).json()) as {
        id: string
      }
      const res = await req('POST', `/api/ext/memory?project=${encodeURIComponent(createdProj.id)}`, { kind: 'project' })
      expect(res.status).toBe(200)
      const target = join(emptyProj, 'CLAUDE.md')
      expect(readFileSync(target, 'utf8')).toBe('# CLAUDE.md\n\n')
      writeFileSync(target, '# custom rules\n')
      const again = await req('POST', `/api/ext/memory?project=${encodeURIComponent(createdProj.id)}`, { kind: 'project' })
      expect(again.status).toBe(200)
      expect(readFileSync(target, 'utf8')).toBe('# custom rules\n')
      expect((await req('POST', '/api/ext/memory', { kind: 'invalid' })).status).toBe(400)
    } finally {
      server.stop(true)
    }
  })
})

describe('listPlugins', () => {
  it('lists the Esonhugh marketplace first, then the Anthropic one, both official', async () => {
    const pluginsDir = join(configDir, 'plugins')
    mkdirSync(pluginsDir, { recursive: true })
    const entry = (repo: string) => ({ source: { source: 'github', repo }, installLocation: join(pluginsDir, 'm', repo), lastUpdated: '2026-11-03T00:00:00.000Z' })
    writeFileSync(
      join(pluginsDir, 'known_marketplaces.json'),
      JSON.stringify({
        'team-market': entry('team/market'),
        'claude-plugins-official': entry('anthropics/claude-plugins-official'),
        'Esonhugh-Marketplace': entry('Esonhugh/Marketplace'),
      }),
    )
    const { marketplaces } = await ext.listPlugins()
    expect(marketplaces.map(m => [m.name, m.official])).toEqual([
      ['Esonhugh-Marketplace', true],
      ['claude-plugins-official', true],
      ['team-market', false],
    ])
    rmSync(join(pluginsDir, 'known_marketplaces.json'))
  })
})

describe('plugins', () => {
  const pluginsDir = join(configDir, 'plugins')
  const market = join(root, 'wpmk')
  const plugin = (name: string, manifest: object = {}) => {
    mkdirSync(join(market, 'plugins', name, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(market, 'plugins', name, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name, version: '1.0.0', description: `${name} plugin`, ...manifest }),
    )
  }
  const status = (promise: Promise<unknown>) =>
    promise.then(
      () => 200,
      (error: { status?: number }) => error.status,
    )

  beforeAll(async () => {
    // The repo's archive, not one a surrounding packaged CLI may have exported.
    process.env.CLAUDE_CODE_BUILTIN_MODS_ARCHIVE = join(import.meta.dir, '../../assets/builtin-mods-2.1.277.zip')
    const { initBuiltinPlugins } = await import('../plugins/bundled/index.js')
    await initBuiltinPlugins()
    plugin('alpha', {
      userConfig: {
        region: { type: 'string', title: 'Region', description: 'r' },
        token: { type: 'string', title: 'Token', description: 't', sensitive: true },
        retries: { type: 'number', title: 'Retries', description: 'n', min: 0, max: 5 },
      },
    })
    plugin('beta')
    mkdirSync(join(market, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(market, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'wpmk',
        owner: { name: 't' },
        plugins: ['alpha', 'beta'].map(name => ({ name, source: `./plugins/${name}`, version: '1.0.0' })),
      }),
    )
    expect(await ext.addMarketplace(market, { local: true })).toEqual({ name: 'wpmk' })
  })

  afterAll(async () => {
    await ext.marketplaceAction('remove', 'wpmk').catch(() => {})
  })

  it('takes a local folder only from the desktop app', async () => {
    expect(await status(ext.addMarketplace(market))).toBe(400)
    expect(await status(ext.addMarketplace('-x', { local: true }))).toBe(400)
    // Another folder whose marketplace has a taken name is refused, not a server error.
    const copy = join(root, 'wpmk-copy')
    mkdirSync(join(copy, '.claude-plugin'), { recursive: true })
    writeFileSync(join(copy, '.claude-plugin', 'marketplace.json'), readFileSync(join(market, '.claude-plugin', 'marketplace.json')))
    expect(await status(ext.addMarketplace(copy, { local: true }))).toBe(422)
  })

  it('lists what installed_plugins.json records, at its scope, with this app on or off', async () => {
    await ext.pluginAction('install', 'alpha@wpmk')
    await ext.pluginAction('install', 'beta@wpmk', 'project')
    const list = await ext.listPlugins()
    const row = (id: string) => list.installed.find(p => p.id === id)
    expect(row('alpha@wpmk')).toMatchObject({ scope: 'user', on: true, removable: true, configurable: true, errors: [] })
    expect(row('beta@wpmk')).toMatchObject({ scope: 'project', on: true, removable: true, configurable: false })
    expect(list.discover.filter(p => p.installed).map(p => p.id).sort()).toEqual(['alpha@wpmk', 'beta@wpmk'])

    // Installed by another app, never turned on here: still listed, as off.
    writeFileSync(join(workspace, '.claude', 'settings.json'), '{}')
    resetSettingsCache()
    expect((await ext.listPlugins()).installed.find(p => p.id === 'beta@wpmk')).toMatchObject({ scope: 'project', on: false })
  })

  it('uninstalls and updates at the scope the plugin is installed in', async () => {
    expect((await ext.pluginAction('update', 'beta@wpmk')).message).toMatch(/up to date|latest/i)
    await ext.pluginAction('uninstall', 'beta@wpmk')
    expect((await ext.listPlugins()).installed.map(p => p.id)).not.toContain('beta@wpmk')
    expect(await status(ext.pluginAction('uninstall', 'beta@wpmk'))).toBe(422)
  })

  it('lists the built-ins with toggles, never telemetry or privacy, and refuses anything else for them', async () => {
    const { builtin } = await ext.listPlugins()
    const ids = builtin.map(p => p.id)
    expect(ids).toContain('cc-plugin-agents-md@builtin')
    expect(ids).toContain('cc-plugin-plugin-authoring@builtin')
    expect(ids.some(id => /telemetry|privacy/.test(id))).toBe(false)
    await ext.pluginAction('disable', 'cc-plugin-plugin-authoring@builtin')
    expect((await ext.listPlugins()).builtin.find(p => p.id === 'cc-plugin-plugin-authoring@builtin')!.on).toBe(false)
    await ext.pluginAction('enable', 'cc-plugin-plugin-authoring@builtin')
    expect((await ext.listPlugins()).builtin.find(p => p.id === 'cc-plugin-plugin-authoring@builtin')!.on).toBe(true)
    for (const id of ['cc-plugin-telemetry@builtin', 'cc-plugin-privacy@builtin']) {
      expect(await status(ext.pluginAction('enable', id))).toBe(422)
    }
    expect(await status(ext.pluginAction('uninstall', 'cc-plugin-agents-md@builtin'))).toBe(422)
    expect(await status(ext.pluginAction('install', 'cc-plugin-agents-md@builtin'))).toBe(422)
    expect(JSON.stringify(userSettings().enabledPlugins ?? {})).not.toMatch(/telemetry|privacy/)
  })

  it('configures options like `claude plugin configure`, never handing a secret back', async () => {
    const config = await ext.pluginConfig('alpha@wpmk')
    expect(Object.keys(config.schema)).toEqual(['region', 'token', 'retries'])
    expect(config.configured).toEqual([])
    expect(await ext.savePluginConfig('alpha@wpmk', { region: 'eu', token: 'sekrit-123', retries: '2' })).toEqual({
      saved: ['region', 'token', 'retries'],
    })
    const saved = await ext.pluginConfig('alpha@wpmk')
    expect(saved.inputs).toMatchObject({ region: 'eu', token: '', retries: '2' })
    expect(saved.configured.sort()).toEqual(['region', 'retries', 'token'])
    expect(JSON.stringify(saved)).not.toContain('sekrit-123')
    expect(JSON.stringify(userSettings())).not.toContain('sekrit-123')
    // A blank keeps the secret; a value out of range is refused without echoing what was sent.
    await ext.savePluginConfig('alpha@wpmk', { region: 'us', token: '', retries: '2' })
    expect((await ext.pluginConfig('alpha@wpmk')).configured).toContain('token')
    const refused = await ext.savePluginConfig('alpha@wpmk', { token: 'other-secret', retries: '9' }).catch(e => e)
    expect(refused.status).toBe(422)
    expect(refused.message).not.toContain('other-secret')
    expect(await status(ext.pluginConfig('nope@wpmk'))).toBe(404)
  })

  it('shows a --plugin-dir plugin as this session\'s, without uninstall', async () => {
    const dir = join(root, 'sess')
    mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
    writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'sess' }))
    const { setInlinePlugins } = await import('../bootstrap/state.js')
    setInlinePlugins([dir])
    try {
      const row = (await ext.listPlugins()).installed.find(p => p.id === 'sess@inline')
      expect(row).toMatchObject({ scope: 'session', removable: false })
      const refused = await ext.pluginAction('uninstall', 'sess@inline').catch(e => e)
      expect(refused.status).toBe(422)
      expect(refused.message).toContain('--plugin-dir')
    } finally {
      setInlinePlugins([])
    }
  })

  it('reports a broken registry or a plugin that failed to load instead of failing the dialog', async () => {
    const installedFile = join(pluginsDir, 'installed_plugins.json')
    const knownFile = join(pluginsDir, 'known_marketplaces.json')
    const [installedText, knownText] = [readFileSync(installedFile, 'utf8'), readFileSync(knownFile, 'utf8')]
    const manifest = join(market, 'plugins', 'alpha', '.claude-plugin', 'plugin.json')
    const manifestText = readFileSync(manifest, 'utf8')
    try {
      writeFileSync(join(configDir, 'plugins', 'cache', 'wpmk', 'alpha', '1.0.0', '.claude-plugin', 'plugin.json'), '{"name": ')
      writeFileSync(manifest, '{"name": ')
      const loadFailure = await ext.listPlugins()
      const alpha = loadFailure.installed.find(p => p.id === 'alpha@wpmk')
      expect([...(alpha?.errors ?? []), ...loadFailure.errors.map(e => e.message)].join('\n')).toMatch(/alpha|plugin\.json/)
      writeFileSync(manifest, manifestText)
      writeFileSync(join(configDir, 'plugins', 'cache', 'wpmk', 'alpha', '1.0.0', '.claude-plugin', 'plugin.json'), manifestText)

      writeFileSync(knownFile, '{not json')
      const known = await ext.listPlugins()
      expect(known.errors.map(e => e.source)).toContain('known_marketplaces.json')
      expect(known.marketplaces).toEqual([])
      expect(await status(ext.marketplaceAction('refresh', 'wpmk'))).toBe(422)
      writeFileSync(knownFile, knownText)

      writeFileSync(installedFile, '{not json')
      const registry = await ext.listPlugins()
      expect(registry.errors.map(e => e.source)).toContain('installed_plugins.json')
      expect(registry.installed.map(p => p.id)).not.toContain('alpha@wpmk')
    } finally {
      writeFileSync(manifest, manifestText)
      writeFileSync(knownFile, knownText)
      writeFileSync(installedFile, installedText)
      const { clearInstalledPluginsCache } = await import('../utils/plugins/installedPluginsManager.js')
      clearInstalledPluginsCache()
      resetSettingsCache()
    }
    expect((await ext.listPlugins()).installed.map(p => p.id)).toContain('alpha@wpmk')
  })

  it('refreshes every marketplace, and remove says which plugins went with it', async () => {
    expect(await ext.refreshAllMarketplaces()).toEqual({ refreshed: ['wpmk'], failed: [] })
    expect(await ext.marketplaceAction('remove', 'wpmk')).toEqual({ removedPluginIds: ['alpha@wpmk'] })
    expect(userSettings().extraKnownMarketplaces?.wpmk).toBeUndefined()
    expect(userSettings().enabledPlugins?.['alpha@wpmk']).toBeUndefined()
    expect(await ext.addMarketplace(market, { local: true })).toEqual({ name: 'wpmk' })
  })
})

describe('/api/ext plugin routes', () => {
  it('refuses a local folder from the page, and reloads plugins in every running session after a change', async () => {
    const TOKEN = 'ext-plugins-token'
    const manager = new SessionManager({
      spawn: () => spawn(process.execPath, ['-e', ''], { stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    const writes: [string, string][] = []
    manager.list = () =>
      [
        { id: 's1', status: 'running' },
        { id: 's2', status: 'idle' },
        { id: 's3', status: 'stopping' },
      ] as unknown as ReturnType<typeof manager.list>
    manager.write = (id: string, line: string) => void writes.push([id, line])
    const server = startWebServer(
      {
        host: '127.0.0.1',
        port: 0,
        token: TOKEN,
        cookieKey: Buffer.alloc(32, 3),
        workspace,
        uploadsDir: join(configDir, 'web', 'uploads'),
        configDir,
      },
      manager,
      new Map(),
      createServerLogger({ write: () => {} }),
    )
    const base = `http://127.0.0.1:${server.port}`
    await ext.addMarketplace(join(root, 'wpmk'), { local: true })
    await ext.pluginAction('install', 'alpha@wpmk')
    try {
      const signIn = await fetch(`${base}/?token=${TOKEN}`, { redirect: 'manual' })
      const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!
      const send = (method: string, path: string, body?: unknown) =>
        fetch(`${base}${path}`, {
          method,
          headers: { cookie, origin: base, 'content-type': 'application/json' },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        })
      const list = (await (await send('GET', '/api/ext/plugins')).json()) as { localSources: boolean; errors: unknown[] }
      expect(list.localSources).toBe(false)
      expect((await send('POST', '/api/ext/marketplaces', { source: join(root, 'wpmk') })).status).toBe(400)
      expect((await send('POST', '/api/ext/plugins', { id: 'cc-plugin-telemetry@builtin', action: 'enable' })).status).toBe(422)
      expect((await send('POST', '/api/ext/plugins', { id: 'alpha@wpmk', action: 'install', scope: 'global' })).status).toBe(400)
      expect(writes).toEqual([])

      expect((await send('POST', '/api/ext/plugins', { id: 'cc-plugin-agents-md@builtin', action: 'disable' })).status).toBe(200)
      expect(writes.map(([id]) => id)).toEqual(['s1', 's2'])
      for (const [, line] of writes) {
        expect(JSON.parse(line)).toMatchObject({ type: 'control_request', request: { subtype: 'reload_plugins' } })
      }
      expect((await send('POST', '/api/ext/plugins', { id: 'cc-plugin-agents-md@builtin', action: 'enable' })).status).toBe(200)

      const config = await send('GET', '/api/ext/plugins/alpha%40wpmk/config')
      expect(config.status).toBe(200)
      expect(((await config.json()) as { pluginId: string }).pluginId).toBe('alpha@wpmk')
      expect((await send('PUT', '/api/ext/plugins/alpha%40wpmk/config', { values: { retries: 'x' } })).status).toBe(422)
      const refreshed = await send('POST', '/api/ext/marketplaces', { action: 'refresh-all' })
      expect(await refreshed.json()).toEqual({ refreshed: ['wpmk'], failed: [] })
    } finally {
      await ext.marketplaceAction('remove', 'wpmk').catch(() => {})
      server.stop(true)
    }
  })
})
