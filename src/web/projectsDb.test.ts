import { describe, expect, it } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { coordinatorSpawn } from './coordinator.js'
import {
  coordinatorSessionIds,
  createSessionProfile,
  deleteSessionMeta,
  deleteSessionProfile,
  effectiveSessionConfig,
  getSessionProfile,
  listSessionProfiles,
  openProjectsDb,
  patchSessionMeta,
  patchSessionSettings,
  ProjectStore,
  readFolders,
  readSessionMeta,
  readSessionConfig,
  readSessionSettings,
  touchFolders,
  updateSessionProfile,
  writeSessionConfig,
} from './projectsDb.js'

const input = { name: 'A', cwd: '/tmp', instructions: '', worker_model: null, worker_effort: null, permission_mode: 'default' }

describe('projects database', () => {
  it('migrates once and keeps rows across reopen', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'web-pdb-')), 'web', 'projects.sqlite')
    const db = openProjectsDb(path)
    expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(9)
    const created = new ProjectStore(db).create(input)
    db.close()
    const again = openProjectsDb(path)
    expect((again.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(9)
    expect(new ProjectStore(again).get(created.id)).toEqual(created)
    again.close()
  })

  it('copies a coordinator\'s context window from its session when it gains the column', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'web-pdb-')), 'web', 'projects.sqlite')
    const db = openProjectsDb(path)
    const store = new ProjectStore(db)
    const kept = store.create(input)
    const auto = store.create({ ...input, name: 'B' })
    store.update(kept.id, { coordinator_session_id: 'c1' })
    store.update(auto.id, { coordinator_session_id: 'c2' })
    patchSessionSettings(db, 'c1', 'anthropic', { context_window: 300_000 })
    // Back to the schema before the column.
    db.run('ALTER TABLE projects DROP COLUMN coordinator_profile_id')
    db.run('DROP TABLE session_config')
    db.run('DROP TABLE session_profiles')
    db.run('ALTER TABLE projects DROP COLUMN coordinator_context_window')
    db.run('PRAGMA user_version = 6')
    db.close()
    const again = new ProjectStore(openProjectsDb(path))
    expect(again.get(kept.id)?.coordinator_context_window).toBe(300_000)
    expect(again.get(auto.id)?.coordinator_context_window).toBeNull()
  })

  it('keeps a session\'s settings per provider and drops them with the session', () => {
    const db = openProjectsDb(':memory:')
    expect(readSessionSettings(db, 's1')).toBeUndefined()
    patchSessionSettings(db, 's1', 'anthropic', { model: 'sonnet', permission_mode: 'plan' })
    patchSessionSettings(db, 's1', 'anthropic', { effort: 'high', context_window: 200_000 })
    expect(readSessionSettings(db, 's1')).toEqual({
      provider: 'anthropic',
      model: 'sonnet',
      effort: 'high',
      context_window: 200_000,
      permission_mode: 'plan',
    })
    // Back to auto.
    patchSessionSettings(db, 's1', 'anthropic', { context_window: null })
    expect(readSessionSettings(db, 's1')?.context_window).toBeNull()
    // Another provider's picks do not mix with these.
    patchSessionSettings(db, 's1', 'openai', { effort: 'low' })
    expect(readSessionSettings(db, 's1')).toEqual({ provider: 'openai', model: null, effort: 'low', context_window: null, permission_mode: null })
    deleteSessionMeta(db, 's1')
    expect(readSessionSettings(db, 's1')).toBeUndefined()
  })

  it('creates, updates, lists newest change first and archives', () => {
    const store = new ProjectStore(openProjectsDb(':memory:'))
    const a = store.create(input)
    const b = store.create({ ...input, name: 'B', worker_model: 'opus', worker_effort: 'low' })
    expect(a.archived_at).toBeNull()
    expect(b).toMatchObject({ worker_model: 'opus', worker_effort: 'low' })
    const updated = store.update(a.id, { name: 'A2', worker_model: null, coordinator_session_id: 's1', instructions: undefined })!
    expect(updated).toMatchObject({ name: 'A2', worker_model: null, coordinator_session_id: 's1', instructions: '' })
    expect(updated.updated_at).toBeGreaterThanOrEqual(a.updated_at)
    expect(store.list().map(p => p.id)).toContain(a.id)
    expect(store.archive(a.id)?.id).toBe(a.id)
    expect(store.archive(a.id)).toBeUndefined()
    expect(store.list().map(p => p.id)).toEqual([b.id])
    expect(store.update(a.id, { name: 'x' })).toBeUndefined()
    expect(store.get(a.id)?.name).toBe('A2')
    expect(store.list(true).map(p => p.id).sort()).toEqual([a.id, b.id].sort())
    expect(store.unarchive(b.id)).toBeUndefined()
    expect(store.unarchive(a.id)).toMatchObject({ id: a.id, archived_at: null })
    expect(store.update(a.id, { name: 'A3' })?.name).toBe('A3')
  })
})

const ID = '11111111-2222-4333-8444-555555555555'

describe('sidebar marks', () => {
  it('patches session marks, keeping the first pin and archive time', () => {
    const db = openProjectsDb(':memory:')
    expect(patchSessionMeta(db, ID, { pinned: true, unread: true }, 100)).toEqual({
      title: null,
      pinnedAt: 100,
      unread: true,
      archivedAt: null,
      projectId: null,
    })
    patchSessionMeta(db, ID, { pinned: true, title: 'Renamed' }, 200)
    expect(readSessionMeta(db).get(ID)).toMatchObject({ pinnedAt: 100, title: 'Renamed', unread: true })
    patchSessionMeta(db, ID, { pinned: false, unread: false, archived: true, title: null }, 300)
    expect(readSessionMeta(db).get(ID)).toEqual({ title: null, pinnedAt: null, unread: false, archivedAt: 300, projectId: null })
    deleteSessionMeta(db, ID)
    expect(readSessionMeta(db).size).toBe(0)
  })

  it('moves a session into a project and back out when the project is deleted', () => {
    const db = openProjectsDb(':memory:')
    const store = new ProjectStore(db)
    const project = store.create(input)
    expect(() => patchSessionMeta(db, ID, { project_id: 'missing' })).toThrow()
    patchSessionMeta(db, ID, { project_id: project.id })
    store.update(project.id, { coordinator_session_id: 'c1' })
    expect(coordinatorSessionIds(db)).toEqual(new Set(['c1']))
    expect(store.remove(project.id)?.id).toBe(project.id)
    expect(readSessionMeta(db).get(ID)?.projectId).toBeNull()
  })

  it('only moves a folder last-touched time forward', () => {
    const db = openProjectsDb(':memory:')
    touchFolders(db, new Map([['/a', 200], ['/b', 50]]))
    touchFolders(db, new Map([['/a', 100]]))
    expect(readFolders(db)).toEqual(new Map([['/a', 200], ['/b', 50]]))
  })
})

describe('session profiles and session config', () => {
  it('adds the tables to a database from before them, keeping its projects', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'web-pdb-')), 'web', 'projects.sqlite')
    const db = openProjectsDb(path)
    const project = new ProjectStore(db).create(input)
    db.run('DROP TABLE session_ssh')
    db.run('ALTER TABLE projects DROP COLUMN coordinator_profile_id')
    db.run('DROP TABLE session_config')
    db.run('DROP TABLE session_profiles')
    db.run('PRAGMA user_version = 7')
    db.close()
    const again = openProjectsDb(path)
    expect((again.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(9)
    expect(new ProjectStore(again).get(project.id)).toEqual({ ...project, coordinator_profile_id: null })
    expect(listSessionProfiles(again)).toEqual([])
    again.close()
  })

  it('creates, renames, edits and lists profiles by name', () => {
    const db = openProjectsDb(':memory:')
    const b = createSessionProfile(db, 'beta', { hooks: false }, 1)
    const a = createSessionProfile(db, 'Alpha', { channels: ['plugin:fakechat@lab'] }, 2)
    expect(listSessionProfiles(db).map(p => p.name)).toEqual(['Alpha', 'beta'])
    expect(updateSessionProfile(db, b.id, { name: 'Beta' }, 3)).toEqual({ ...b, name: 'Beta', updated_at: 3 })
    expect(updateSessionProfile(db, a.id, { config: { mcp: { github: false } } }, 4)?.config).toEqual({ mcp: { github: false } })
    expect(updateSessionProfile(db, 'missing', { name: 'x' })).toBeUndefined()
  })

  it('overlays a session\'s own entries on its profile; a deleted profile leaves only those', () => {
    const db = openProjectsDb(':memory:')
    const profile = createSessionProfile(db, 'p', { plugins: { 'a@m': true, 'b@m': true }, channels: ['plugin:fakechat@lab'] })
    writeSessionConfig(db, 's1', { profile_id: profile.id, overrides: { plugins: { 'b@m': false }, hooks: false } })
    expect(effectiveSessionConfig(db, readSessionConfig(db, 's1'))).toEqual({
      plugins: { 'a@m': true, 'b@m': false },
      channels: ['plugin:fakechat@lab'],
      hooks: false,
    })
    expect(deleteSessionProfile(db, profile.id)).toBe(true)
    expect(getSessionProfile(db, profile.id)).toBeUndefined()
    expect(readSessionConfig(db, 's1')).toEqual({ profile_id: null, overrides: { plugins: { 'b@m': false }, hooks: false } })
    expect(effectiveSessionConfig(db, readSessionConfig(db, 's1'))).toEqual({ plugins: { 'b@m': false }, hooks: false })
  })

  it('a session without a row runs with no config; deleting the session drops its row', () => {
    const db = openProjectsDb(':memory:')
    expect(readSessionConfig(db, 's1')).toBeUndefined()
    expect(effectiveSessionConfig(db, undefined)).toEqual({})
    writeSessionConfig(db, 's1', { profile_id: null, overrides: { hooks: false } })
    deleteSessionMeta(db, 's1')
    expect(readSessionConfig(db, 's1')).toBeUndefined()
  })

  it('a coordinator\'s profile is cleared when the profile is deleted', () => {
    const db = openProjectsDb(':memory:')
    const store = new ProjectStore(db)
    const profile = createSessionProfile(db, 'p', {})
    const project = store.create(input)
    expect(store.update(project.id, { coordinator_profile_id: profile.id })?.coordinator_profile_id).toBe(profile.id)
    deleteSessionProfile(db, profile.id)
    expect(store.get(project.id)?.coordinator_profile_id).toBeNull()
  })

  it('drops what a stored config cannot parse', () => {
    const db = openProjectsDb(':memory:')
    db.run("INSERT INTO session_config (session_id, overrides, updated_at) VALUES ('s1', '{\"plugins\":{\"bad id\":true}}', 0)")
    db.run("INSERT INTO session_config (session_id, overrides, updated_at) VALUES ('s2', 'not json', 0)")
    expect(readSessionConfig(db, 's1')).toEqual({ profile_id: null, overrides: {} })
    expect(readSessionConfig(db, 's2')).toEqual({ profile_id: null, overrides: {} })
  })
})

describe('coordinatorSpawn', () => {
  it('passes the coordinator prompt, the project instructions and the task model and effort', () => {
    const spawn = coordinatorSpawn({ instructions: '  Cite sources.\n', worker_model: 'sonnet', worker_effort: 'high' })
    expect(spawn.systemPrompt).toContain('You are a **coordinator**')
    expect(spawn.systemPrompt).toContain('**Agent** - Spawn a new worker')
    expect(spawn.appendSystemPrompt).toBe('Cite sources.')
    expect(spawn.env).toEqual({
      CLAUDE_CODE_COORDINATOR_MODE: '1',
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
      CLAUDE_CODE_ENABLE_TASKS: '0',
      CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
      CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet',
      CLAUDE_CODE_SUBAGENT_EFFORT: 'high',
    })
  })

  it('leaves out empty instructions and an inherited model', () => {
    const spawn = coordinatorSpawn({ instructions: ' ', worker_model: null, worker_effort: null })
    expect(spawn.appendSystemPrompt).toBeUndefined()
    expect(spawn.env).toEqual({
      CLAUDE_CODE_COORDINATOR_MODE: '1',
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
      CLAUDE_CODE_ENABLE_TASKS: '0',
      CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
    })
  })
})
