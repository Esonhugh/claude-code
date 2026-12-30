import { describe, expect, it } from 'bun:test'
import { appReducer, groupSidebar, initialAppState, MAX_IDLE_CACHED_CHATS } from './store'

const replay = (uuid: string, text: string) => ({
  type: 'user',
  uuid,
  isReplay: true,
  message: { role: 'user', content: text },
})

describe('groupSidebar', () => {
  it('groups by folder, folders by last change, and filters by title or path', () => {
    const entries = [
      { id: 'a', title: 'Alpha', cwd: '/w/one', lastModified: 1 },
      { id: 'b', title: 'Beta', cwd: '/w/two', lastModified: 5 },
      { id: 'c', title: 'Gamma', cwd: '/w/one', lastModified: 3 },
    ]
    const { folders } = groupSidebar(entries)
    expect(folders.map(g => [g.name, g.lastChange, g.count])).toEqual([['two', 5, 1], ['one', 3, 2]])
    expect(folders[1]!.entries.map(e => e.id)).toEqual(['c', 'a'])
    // A file written in /w/one after the last session moves the folder up.
    expect(groupSidebar(entries, { folders: { '/w/one': 9 } }).folders.map(g => g.name)).toEqual(['one', 'two'])
    expect(groupSidebar(entries, { filter: 'gam' }).folders.map(g => g.entries.map(e => e.id))).toEqual([['c']])
    expect(groupSidebar(entries, { filter: '/w/two' }).folders[0]!.entries[0]!.id).toBe('b')
  })

  it('puts pinned sessions and temporary chats in their own sections', () => {
    const entries = [
      { id: 'a', title: 'Alpha', cwd: '/c/web/temp/chat-1', lastModified: 1 },
      { id: 'b', title: 'Beta', cwd: '/w/two', lastModified: 5, pinnedAt: 1 },
      { id: 'c', title: 'Gamma', cwd: '/c/web/temp/chat-2', lastModified: 3 },
      { id: 'd', title: 'Delta', cwd: '/w/two', lastModified: 4 },
    ]
    const groups = groupSidebar(entries, { tempRoot: '/c/web/temp' })
    expect(groups.pinned.map(e => e.id)).toEqual(['b'])
    expect(groups.temporary.map(e => e.id)).toEqual(['c', 'a'])
    expect(groups.folders.map(g => [g.cwd, g.count, g.entries.map(e => e.id)])).toEqual([['/w/two', 2, ['d']]])
  })

  it('orders pinned sessions as their folders are ordered', () => {
    const entries = [
      { id: 'a', title: 'A', cwd: '/w/old', lastModified: 9, pinnedAt: 1 },
      { id: 'b', title: 'B', cwd: '/w/new', lastModified: 2, pinnedAt: 1 },
      { id: 'c', title: 'C', cwd: '/w/new', lastModified: 10 },
    ]
    const groups = groupSidebar(entries, { folders: { '/w/old': 9, '/w/new': 20 } })
    expect(groups.pinned.map(e => e.id)).toEqual(['b', 'a'])
  })

  it('hides archived sessions and sessions moved into a project unless searching', () => {
    const entries = [
      { id: 'a', title: 'Alpha', cwd: '/w', lastModified: 1, archived: true },
      { id: 'b', title: 'Beta', cwd: '/w', lastModified: 2, projectId: 'p1' },
      { id: 'c', title: 'Gamma', cwd: '/w', lastModified: 3 },
    ]
    expect(groupSidebar(entries).folders[0]!.entries.map(e => e.id)).toEqual(['c'])
    expect(groupSidebar(entries, { filter: 'alp' }).folders[0]!.entries.map(e => e.id)).toEqual(['a'])
    // A moved session belongs to its project; search still finds it.
    expect(groupSidebar(entries, { filter: 'bet' }).folders[0]!.entries.map(e => e.id)).toEqual(['b'])
  })

  it('isolates SSH sessions under SSH · <host> groups without colliding with local folders or tempRoot', () => {
    const entries = [
      { id: 'loc', title: 'Local App', cwd: '/srv/app', lastModified: 2 },
      { id: 'rem-1', title: 'Remote App', cwd: '/srv/app', sshHost: 'orb', lastModified: 8 },
      { id: 'rem-tmp', title: 'Remote Temp Path', cwd: '/tmp/web-temp/chat-1', sshHost: 'orb', lastModified: 6 },
    ]
    const groups = groupSidebar(entries, { tempRoot: '/tmp/web-temp', folders: { '/srv/app': 100 } })
    expect(groups.temporary).toEqual([])
    // Local /srv/app uses folders['/srv/app'] = 100; SSH · orb uses only its own sessions' timestamps (8).
    expect(groups.folders.map(g => ({ cwd: g.cwd, name: g.name, sshHost: g.sshHost, ids: g.entries.map(e => e.id) }))).toEqual([
      { cwd: '/srv/app', name: 'app', sshHost: undefined, ids: ['loc'] },
      { cwd: 'ssh:orb', name: 'SSH · orb', sshHost: 'orb', ids: ['rem-1', 'rem-tmp'] },
    ])
    expect(groupSidebar(entries, { filter: 'orb' }).folders.map(g => g.name)).toEqual(['SSH · orb'])
  })

  it('classifies locationKind as local or ssh and places project-less/no-cwd sessions in temporary/recent (#1807)', () => {
    const entries = [
      { id: 'loc', title: 'Local', cwd: '/work/repo', lastModified: 3 },
      { id: 'ssh1', title: 'SSH', cwd: '/srv/gpu', sshHost: 'gpu-01', lastModified: 4 },
      { id: 'ssh2', title: 'SSHPrefix', cwd: 'ssh:build-arm', lastModified: 5 },
      { id: 'free', title: 'Freeform', lastModified: 7 },
    ]
    const groups = groupSidebar(entries, { tempRoot: '/tmp/temp' })
    expect(groups.temporary.map(e => e.id)).toEqual(['free'])
    expect(groups.folders.map(g => ({ name: g.name, locationKind: g.locationKind }))).toEqual([
      { name: 'ssh:build-arm', locationKind: 'ssh' },
      { name: 'SSH · gpu-01', locationKind: 'ssh' },
      { name: 'repo', locationKind: 'local' },
    ])
  })
})

describe('appReducer', () => {
  it('draws a frame of stream deltas as if they came one by one', () => {
    const ev = (event: Record<string, unknown>) => ({ type: 'stream_event', event })
    const raws = [
      ev({ type: 'message_start', message: { id: 'm1', model: 'claude-opus-5-5' } }),
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } }),
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }),
    ]
    let start = appReducer(initialAppState, { type: 'mode', id: 's1', mode: 'live' })
    start = appReducer(start, { type: 'chat', id: 's1', action: { type: 'user', text: 'hi' } })
    const oneByOne = raws.reduce((st, raw) => appReducer(st, { type: 'chat', id: 's1', action: { type: 'message', raw } }), start)
    const batched = appReducer(start, { type: 'chat', id: 's1', action: { type: 'messages', raws } })
    expect(batched.chats.s1).toEqual(oneByOne.chats.s1)
    expect(JSON.stringify(batched.chats.s1!.items)).toContain('Hello')
  })

  it('shows a command the page ran itself as its line and output, without starting a turn', () => {
    let state = appReducer(initialAppState, { type: 'mode', id: 's1', mode: 'live' })
    state = appReducer(state, { type: 'chat', id: 's1', action: { type: 'pageCommand', text: '/reload-plugins', output: 'Reloaded 1 plugin: p1' } })
    state = appReducer(state, { type: 'chat', id: 's1', action: { type: 'pageCommand', text: '/reload-plugins', output: 'boom', isError: true } })
    expect(state.chats.s1!.busy).toBeFalsy()
    expect(state.chats.s1!.items).toEqual([
      { kind: 'user', id: 'page-0', text: '/reload-plugins' },
      { kind: 'local', id: 'page-0-out', text: 'Reloaded 1 plugin: p1', command: 'reload-plugins', args: '' },
      { kind: 'user', id: 'page-2', text: '/reload-plugins' },
      { kind: 'local', id: 'page-2-out', text: 'boom', isError: true, command: 'reload-plugins', args: '' },
    ])
  })

  it('fills a reopened session from the settings the server kept, under the picks this page made', () => {
    const settings = { model: 'sonnet', effort: 'high', context_window: 200_000, permission_mode: 'plan' }
    let state = appReducer(initialAppState, { type: 'mode', id: 's1', mode: 'readonly' })
    state = appReducer(state, { type: 'loaded', id: 's1', messages: [], start: 0, settings })
    expect(state.chats.s1).toMatchObject({ model: 'sonnet', effort: 'high', contextWindow: 200_000, permissionMode: 'plan' })
    let picked = appReducer(initialAppState, { type: 'mode', id: 's2', mode: 'readonly' })
    picked = appReducer(picked, { type: 'chat', id: 's2', action: { type: 'local', patch: { model: 'haiku', contextWindow: null } } })
    picked = appReducer(picked, { type: 'loaded', id: 's2', messages: [], start: 0, settings })
    expect(picked.chats.s2).toMatchObject({ model: 'haiku', effort: 'high', contextWindow: null })
  })

  it('loads a transcript read-only and prepends earlier pages without duplicates', () => {
    let state = appReducer(initialAppState, { type: 'view', id: 's1' })
    state = appReducer(state, { type: 'mode', id: 's1', mode: 'readonly' })
    state = appReducer(state, {
      type: 'loaded',
      id: 's1',
      messages: [replay('u2', 'second')],
      start: 1,
      workDir: '/w',
    })
    state = appReducer(state, {
      type: 'loaded',
      id: 's1',
      messages: [replay('u1', 'first'), replay('u2', 'second')],
      start: 0,
      prepend: true,
    })
    const chat = state.chats.s1!
    expect(chat.mode).toBe('readonly')
    expect(chat.start).toBe(0)
    expect(chat.workDir).toBe('/w')
    expect(chat.items.map(i => i.id)).toEqual(['u1', 'u2'])
  })

  it('adds a created session to the top of history and marks it running', () => {
    const state = appReducer(
      {
        ...initialAppState,
        history: [{ id: 'old', title: 'Old', cwd: '/w', lastModified: 1 }],
      },
      { type: 'created', id: 'new', workDir: '/w', title: 'Hello', start: { mode: 'acceptEdits' } },
    )
    expect(state.view).toBe('new')
    expect(state.history.map(h => h.id)).toEqual(['new', 'old'])
    expect(state.running.new).toBe(true)
    expect(state.chats.new!.permissionMode).toBe('acceptEdits')
  })

  it('names the model a session started without a pick runs until its init says', () => {
    const created = (start: { mode: 'default'; model?: string }) =>
      appReducer(initialAppState, { type: 'created', id: 's', workDir: '/w', title: 't', start, runs: 'claude-sonnet-5-5' }).chats.s!.model
    expect(created({ mode: 'default' })).toBe('claude-sonnet-5-5')
    expect(created({ mode: 'default', model: 'opus' })).toBe('opus')
  })

  it('keeps start effort and contextWindow on a newly created chat', () => {
    const state = appReducer(initialAppState, {
      type: 'created',
      id: 's',
      workDir: '/w',
      title: 't',
      start: { mode: 'default', effort: 'high', contextWindow: 150_000 },
    })
    expect(state.chats.s).toMatchObject({ effort: 'high', contextWindow: 150_000 })
    const autoState = appReducer(initialAppState, {
      type: 'created',
      id: 's2',
      workDir: '/w',
      title: 't',
      start: { mode: 'default', contextWindow: null },
    })
    expect(autoState.chats.s2?.contextWindow).toBeNull()
  })

  it('keeps tab-created sessions the disk listing does not have yet', () => {
    let state = appReducer(initialAppState, {
      type: 'created', id: 'fresh', workDir: '/w', title: 'Fresh', start: { mode: 'default' },
    })
    state = appReducer(state, {
      type: 'history',
      entries: [{ id: 'disk', title: 'Disk', lastModified: 2 }],
      folders: {},
      more: false,
    })
    expect(state.history.map(h => h.id)).toEqual(['fresh', 'disk'])
    state = appReducer(state, { type: 'meta', id: 'disk', patch: { title: 'Renamed', pinnedAt: 1 } })
    expect(state.history[1]).toMatchObject({ title: 'Renamed', pinnedAt: 1 })
    state = appReducer(state, { type: 'removed', id: 'fresh' })
    expect(state.history.map(h => h.id)).toEqual(['disk'])
  })

  it('drops the approvals of a session whose socket is gone: the server asks again on the next attach', () => {
    const ask = {
      type: 'chat' as const,
      id: 's',
      action: {
        type: 'message' as const,
        raw: {
          type: 'control_request',
          request_id: 'r1',
          request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_1' },
        },
      },
    }
    let state = appReducer(initialAppState, { type: 'created', id: 's', workDir: '/w', title: 't', start: { mode: 'default' } })
    for (const mode of ['connecting', 'readonly', 'elsewhere'] as const) {
      state = appReducer(appReducer(state, { type: 'mode', id: 's', mode: 'live' }), ask)
      expect(state.chats.s!.approvals.map(a => a.requestId)).toEqual(['r1'])
      state = appReducer(state, { type: 'mode', id: 's', mode })
      expect([mode, state.chats.s!.approvals]).toEqual([mode, []])
    }
  })

  it('keeps a tab-created session\'s folder and title while the disk listing has neither', () => {
    let state = appReducer(initialAppState, {
      type: 'created', id: 'fresh', workDir: '/w', title: 'Fresh', start: { mode: 'default' },
    })
    const listed = (entry: object) =>
      (state = appReducer(state, {
        type: 'history',
        entries: [{ id: 'fresh', title: 'fresh', lastModified: 5, ...entry }],
        folders: {},
        more: false,
      })).history
    expect(listed({ label: 'id' })).toEqual([{ id: 'fresh', title: 'Fresh', label: undefined, cwd: '/w', lastModified: 5 }])
    expect(listed({ label: 'message', title: 'hello', cwd: '/w' })).toEqual([
      { id: 'fresh', title: 'hello', label: 'message', cwd: '/w', lastModified: 5 },
    ])
  })
})

describe('queued messages on stop', () => {
  it('drops them so the interrupted turn does not carry them into the next one', () => {
    let state = appReducer(initialAppState, { type: 'created', id: 's', workDir: '/w', title: 't', start: { mode: 'default' } })
    const chat = (action: Parameters<typeof appReducer>[1] & { type: 'chat' }) => (state = appReducer(state, action))
    chat({ type: 'chat', id: 's', action: { type: 'user', text: 'first', uuid: 'u1' } })
    chat({ type: 'chat', id: 's', action: { type: 'queue', text: 'second', uuid: 'u2' } })
    chat({ type: 'chat', id: 's', action: { type: 'unqueue' } })
    chat({ type: 'chat', id: 's', action: { type: 'message', raw: { type: 'result', subtype: 'error_during_execution', is_error: true, errors: [] } } })
    expect(state.chats.s!.queued).toEqual([])
    expect(state.chats.s!.busy).toBe(false)
    expect(state.chats.s!.items.filter(i => i.kind === 'user').map(i => i.id)).toEqual(['u1'])
  })
})

describe('queued messages sent now', () => {
  it('keep their place under the new uuid, and its echo moves them into the chat', () => {
    let state = appReducer(initialAppState, { type: 'created', id: 's', workDir: '/w', title: 't', start: { mode: 'default' } })
    const chat = (action: Parameters<typeof appReducer>[1] & { type: 'chat' }) => (state = appReducer(state, action))
    chat({ type: 'chat', id: 's', action: { type: 'user', text: 'first', uuid: 'u1' } })
    chat({ type: 'chat', id: 's', action: { type: 'queue', text: 'second', uuid: 'u2' } })
    chat({ type: 'chat', id: 's', action: { type: 'queue', text: 'third', uuid: 'u3' } })
    chat({ type: 'chat', id: 's', action: { type: 'requeue', from: 'u2', to: 'n2' } })
    expect(state.chats.s!.queued.map(q => [q.id, q.text])).toEqual([['n2', 'second'], ['u3', 'third']])
    chat({ type: 'chat', id: 's', action: { type: 'message', raw: { type: 'user', uuid: 'n2', isReplay: true, message: { role: 'user', content: 'second' } } } })
    expect(state.chats.s!.queued.map(q => q.id)).toEqual(['u3'])
    expect(state.chats.s!.items.filter(i => i.kind === 'user').map(i => i.id)).toEqual(['u1', 'n2'])
  })
})

describe('session exit and coordinator mode', () => {
  it('clears running status and moves exited session to readonly while keeping transcript items', () => {
    let state = appReducer(initialAppState, {
      type: 'created',
      id: 's1',
      workDir: '/w',
      title: 'Run',
      start: { mode: 'default' },
      coordinatorMode: true,
    })
    state = appReducer(state, { type: 'mode', id: 's1', mode: 'live' })
    state = appReducer(state, { type: 'chat', id: 's1', action: { type: 'user', text: 'hi', uuid: 'u1' } })
    expect(state.running.s1).toBe(true)
    expect(state.chats.s1!.coordinatorMode).toBe(true)

    state = appReducer(state, { type: 'exited', id: 's1' })
    expect(state.running.s1).toBeUndefined()
    expect(state.chats.s1!.mode).toBe('readonly')
    expect(state.chats.s1!.busy).toBe(false)
    expect(state.chats.s1!.approvals).toEqual([])
    expect(state.chats.s1!.items.map(i => i.id)).toEqual(['u1'])
    expect(state.chats.s1!.coordinatorMode).toBe(true)
  })

  it('stores coordinatorMode when loading a coordinator transcript', () => {
    const state = appReducer(initialAppState, {
      type: 'loaded',
      id: 's2',
      messages: [],
      start: 0,
      sessionMode: 'coordinator',
    })
    expect(state.chats.s2!.coordinatorMode).toBe(true)
  })

  it('releases chat and running entries on removed and LRU-evicts old persisted readonly chats (#1776)', () => {
    let state = appReducer(initialAppState, {
      type: 'created',
      id: 'gone',
      workDir: '/w',
      title: 'Gone',
      start: { mode: 'default' },
    })
    expect(state.chats.gone).toBeDefined()
    expect(state.running.gone).toBe(true)
    state = appReducer(state, { type: 'removed', id: 'gone' })
    expect(state.chats.gone).toBeUndefined()
    expect(state.running.gone).toBeUndefined()

    const total = MAX_IDLE_CACHED_CHATS + 3
    const entries = Array.from({ length: total }, (_, i) => ({
      id: `h${i}`,
      title: `Session ${i}`,
      cwd: '/w',
      lastModified: i + 1,
    }))
    state = appReducer(state, { type: 'history', entries, folders: {}, more: false })
    // Load a live session and a coordinator session: neither may be evicted.
    state = appReducer(state, {
      type: 'created',
      id: 'live-1',
      workDir: '/w',
      title: 'Live',
      start: { mode: 'default' },
    })
    state = appReducer(state, {
      type: 'loaded',
      id: 'coord-1',
      messages: [replay('c1', 'coord')],
      start: 0,
      sessionMode: 'coordinator',
    })
    for (let i = 0; i < total; i++) {
      const id = `h${i}`
      state = appReducer(state, { type: 'view', id })
      state = appReducer(state, { type: 'loaded', id, messages: [replay(`u${i}`, `msg ${i}`)], start: 0 })
    }
    // Active view (h{total-1}) + MAX_IDLE_CACHED_CHATS most recent idle chats stay; oldest h0, h1 are evicted.
    expect(state.chats.h0).toBeUndefined()
    expect(state.chats.h1).toBeUndefined()
    expect(state.chats[`h${total - 1}`]).toBeDefined()
    expect(state.chats['live-1']).toBeDefined()
    expect(state.chats['coord-1']).toBeDefined()
  })
})
