import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { sanitizePath } from '../utils/sessionStoragePortable.js'
import { resolveAllowedFile, transcriptFileScope } from './files.js'

const ID = '11111111-2222-4333-8444-555555555555'
let root = ''
let prior: string | undefined

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'web-files-')))
  prior = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = join(root, 'home', '.claude')
})

afterEach(() => {
  if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prior
  rmSync(root, { recursive: true, force: true })
})

describe('resolveAllowedFile', () => {
  it('serves web uploads, temporary chats, and default web/workspace files, but not the cookie key or other credentials', async () => {
    const { listWorkspaceFiles } = await import('./files.js')
    const home = join(root, 'home')
    const configDir = join(home, '.claude')
    for (const dir of ['web/uploads/s1', 'web/temp/chat-1', 'web/workspace']) mkdirSync(join(configDir, dir), { recursive: true })
    const files = {
      upload: join(configDir, 'web/uploads/s1/a.txt'),
      temp: join(configDir, 'web/temp/chat-1/b.txt'),
      workspaceMedia: join(configDir, 'web/workspace/demo.mp4'),
      workspaceEnv: join(configDir, 'web/workspace/.env'),
      cookieKey: join(configDir, 'web/server.json'),
      globalConfig: join(home, '.claude.json'),
      backup: join(home, '.claude.json.backup'),
      netrc: join(home, '.netrc'),
      sshKey: join(home, 'id_ed25519'),
      plain: join(home, 'notes.txt'),
    }
    for (const path of Object.values(files)) writeFileSync(path, 'x')
    const scope = { roots: [home, join(configDir, 'web/workspace')], files: [], configDir }
    const allowed = Object.fromEntries(
      await Promise.all(Object.entries(files).map(async ([k, path]) => [k, (await resolveAllowedFile(path, scope)) !== undefined])),
    )
    expect(allowed).toEqual({
      upload: true,
      temp: true,
      workspaceMedia: true,
      workspaceEnv: false,
      cookieKey: false,
      globalConfig: false,
      backup: false,
      netrc: false,
      sshKey: false,
      plain: true,
    })
    expect(await listWorkspaceFiles(join(configDir, 'web/workspace'), '', { configDir })).toEqual(['demo.mp4'])
  })
})

describe('transcriptFileScope', () => {
  it('lists only the files of tool calls that ran', async () => {
    const cwd = join(root, 'project')
    mkdirSync(cwd)
    const dir = join(root, 'home', '.claude', 'projects', sanitizePath(cwd))
    mkdirSync(dir, { recursive: true })
    let n = 0
    const entry = (type: string, content: unknown) => {
      const uuid = `a0000000-0000-4000-8000-00000000000${++n}`
      const parentUuid = n === 1 ? null : `a0000000-0000-4000-8000-00000000000${n - 1}`
      return JSON.stringify({ sessionId: ID, isSidechain: false, timestamp: '2026-11-12T00:00:00.000Z', type, uuid, parentUuid, cwd, message: { id: `m${n}`, role: type, content } })
    }
    const use = (id: string, path: string) => ({ type: 'tool_use', id, name: 'Read', input: { file_path: path } })
    const result = (id: string, isError: boolean) => ({ type: 'tool_result', tool_use_id: id, content: 'r', ...(isError && { is_error: true }) })
    const lines = [
      entry('user', 'read them'),
      entry('assistant', [use('t1', '/outside/ran.txt'), use('t2', '/outside/refused.txt')]),
      entry('user', [result('t1', false), result('t2', true)]),
      entry('assistant', [use('t3', '/outside/pending.txt')]),
    ]
    writeFileSync(join(dir, `${ID}.jsonl`), lines.join('\n') + '\n')
    expect((await transcriptFileScope(ID)).files).toEqual(['/outside/ran.txt'])
  })

  it('collects all distinct cwds and returns the latest cwd across compactions', async () => {
    const dirA = join(root, 'dir-a')
    const dirB = join(root, 'dir-b')
    mkdirSync(dirA)
    mkdirSync(dirB)
    const projectDir = join(root, 'home', '.claude', 'projects', sanitizePath(dirA))
    mkdirSync(projectDir, { recursive: true })
    const sid = '33333333-4444-4555-8666-777777777777'
    const u1 = 'c0000000-0000-4000-8000-000000000001'
    const u2 = 'c0000000-0000-4000-8000-000000000002'
    const u3 = 'c0000000-0000-4000-8000-000000000003'
    writeFileSync(
      join(projectDir, `${sid}.jsonl`),
      [
        JSON.stringify({ type: 'user', sessionId: sid, cwd: dirA, uuid: u1, parentUuid: null, timestamp: '2026-12-07T00:00:00.000Z', message: { role: 'user', content: 'start in A' } }),
        JSON.stringify({ type: 'system', subtype: 'compact_boundary', sessionId: sid, cwd: dirA, uuid: u2, parentUuid: u1, logicalParentUuid: u1, timestamp: '2026-12-07T00:01:00.000Z' }),
        JSON.stringify({ type: 'user', sessionId: sid, cwd: dirB, uuid: u3, parentUuid: u2, timestamp: '2026-12-07T00:02:00.000Z', message: { role: 'user', content: 'continue in B' } }),
      ].join('\n') + '\n',
    )
    const scope = await transcriptFileScope(sid)
    expect(scope.cwd).toBe(dirB)
    expect(scope.cwds).toEqual([dirA, dirB])
  })
})
