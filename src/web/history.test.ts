import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, sep } from 'path'
import { loadTranscriptFile } from '../utils/sessionStorage.js'
import { sanitizePath } from '../utils/sessionStoragePortable.js'
import { findAgentIssuers, forkSession, forkSessionWithInfo, listHistory, readAgentTranscript, readSnippet, readTranscript, renameSession, snippetText, uniqueBranchTitle } from './history.js'

const ID = '11111111-2222-4333-8444-555555555555'
let root = ''
let prior: string | undefined

function line(entry: Record<string, unknown>): string {
  return JSON.stringify({ sessionId: ID, isSidechain: false, timestamp: '2026-11-02T00:00:00.000Z', ...entry })
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'web-history-')))
  prior = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = join(root, 'config')
  const cwd = join(root, 'project')
  mkdirSync(cwd)
  const dir = join(root, 'config', 'projects', sanitizePath(cwd))
  mkdirSync(dir, { recursive: true })
  const entries = [
    line({ type: 'user', uuid: 'a0000000-0000-4000-8000-000000000001', parentUuid: null, cwd, message: { role: 'user', content: 'first question' } }),
    line({ type: 'user', uuid: 'a0000000-0000-4000-8000-000000000002', parentUuid: 'a0000000-0000-4000-8000-000000000001', cwd, isMeta: true, message: { role: 'user', content: 'hidden meta' } }),
    line({
      type: 'assistant',
      uuid: 'a0000000-0000-4000-8000-000000000003',
      parentUuid: 'a0000000-0000-4000-8000-000000000002',
      cwd,
      message: { id: 'msg_1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'first answer' }] },
    }),
    line({ type: 'user', uuid: 'a0000000-0000-4000-8000-000000000004', parentUuid: 'a0000000-0000-4000-8000-000000000003', cwd, message: { role: 'user', content: '<command-name>/clear</command-name>' } }),
    line({ type: 'user', uuid: 'a0000000-0000-4000-8000-000000000006', parentUuid: 'a0000000-0000-4000-8000-000000000004', cwd, message: { role: 'user', content: '<local-command-stdout>cleared</local-command-stdout>' } }),
    line({
      type: 'assistant',
      uuid: 'a0000000-0000-4000-8000-000000000007',
      parentUuid: 'a0000000-0000-4000-8000-000000000006',
      cwd,
      isApiErrorMessage: true,
      message: { id: 'msg_e', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 500' }] },
    }),
    line({ type: 'user', uuid: 'a0000000-0000-4000-8000-000000000005', parentUuid: 'a0000000-0000-4000-8000-000000000007', cwd, message: { role: 'user', content: [{ type: 'text', text: 'second question' }] } }),
    line({
      type: 'user',
      uuid: 'a0000000-0000-4000-8000-000000000008',
      parentUuid: 'a0000000-0000-4000-8000-000000000005',
      cwd,
      isMeta: true,
      origin: { kind: 'channel', server: 'plugin:fakechat:fakechat' },
      message: { role: 'user', content: '<channel source="plugin:fakechat:fakechat" user="alice">\nhello from chat\n</channel>' },
    }),
  ]
  writeFileSync(join(dir, `${ID}.jsonl`), entries.join('\n') + '\n')
  const agentDir = join(dir, ID, 'subagents', 'workflows', 'run1')
  mkdirSync(agentDir, { recursive: true })
  writeFileSync(
    join(agentDir, 'agent-abc123.jsonl'),
    [
      line({ type: 'user', isSidechain: true, agentId: 'abc123', uuid: 'b0000000-0000-4000-8000-000000000001', parentUuid: null, cwd, message: { role: 'user', content: 'sub task' } }),
      line({
        type: 'assistant',
        isSidechain: true,
        agentId: 'abc123',
        uuid: 'b0000000-0000-4000-8000-000000000002',
        parentUuid: 'b0000000-0000-4000-8000-000000000001',
        cwd,
        message: { id: 'msg_s', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'sub answer' }] },
      }),
    ].join('\n') + '\n',
  )
})

afterEach(() => {
  if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prior
  rmSync(root, { recursive: true, force: true })
})

describe('web history', () => {
  it('finds a subagent transcript under the session folder', async () => {
    const page = await readAgentTranscript(ID, 'abc123')
    expect(page?.messages.map(m => m.type)).toEqual(['user', 'assistant'])
    expect(JSON.stringify(page?.messages)).toContain('sub answer')
    expect(await readAgentTranscript(ID, 'missing')).toBeUndefined()
  })

  it('shows a resumed agent once per message', async () => {
    // Resuming an agent appends its earlier messages again, with the same uuids.
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), ID, 'subagents', 'workflows', 'run1', 'agent-abc123.jsonl')
    const before = readFileSync(file, 'utf8')
    writeFileSync(
      file,
      before +
        before +
        line({
          type: 'user',
          isSidechain: true,
          agentId: 'abc123',
          uuid: 'b0000000-0000-4000-8000-000000000003',
          parentUuid: 'b0000000-0000-4000-8000-000000000002',
          message: { role: 'user', content: 'follow up' },
        }) +
        '\n',
    )
    const page = await readAgentTranscript(ID, 'abc123')
    expect(page?.messages.map(m => m.uuid)).toEqual([
      'b0000000-0000-4000-8000-000000000001',
      'b0000000-0000-4000-8000-000000000002',
      'b0000000-0000-4000-8000-000000000003',
    ])
  })

  it('shows the task ending that woke a worker, but no other meta prompt', async () => {
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), ID, 'subagents', 'workflows', 'run1', 'agent-abc123.jsonl')
    const wake = (uuid: string, parentUuid: string, content: string) =>
      line({ type: 'user', isSidechain: true, agentId: 'abc123', uuid, parentUuid, isMeta: true, message: { role: 'user', content } })
    writeFileSync(file, readFileSync(file, 'utf8') +
      wake('b0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000002', '<task-notification>done</task-notification>') + '\n' +
      wake('b0000000-0000-4000-8000-000000000004', 'b0000000-0000-4000-8000-000000000003', 'internal reminder') + '\n')
    const page = await readAgentTranscript(ID, 'abc123')
    expect(page?.messages.map(m => m.uuid)).toEqual([
      'b0000000-0000-4000-8000-000000000001',
      'b0000000-0000-4000-8000-000000000002',
      'b0000000-0000-4000-8000-000000000003',
    ])
  })

  it('finds the subagent that issued an Agent call', async () => {
    const dir = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), ID, 'subagents')
    writeFileSync(
      join(dir, 'agent-parent1.jsonl'),
      line({
        type: 'assistant',
        isSidechain: true,
        agentId: 'parent1',
        uuid: 'c0000000-0000-4000-8000-000000000001',
        parentUuid: null,
        message: {
          id: 'msg_p',
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_child', name: 'Agent', input: { prompt: 'go' } }],
        },
      }) + '\n',
    )
    expect(await findAgentIssuers(ID, ['toolu_child', 'toolu_none'])).toEqual({ toolu_child: 'parent1' })
    expect(await findAgentIssuers('99999999-2222-4333-8444-555555555555', ['toolu_child'])).toEqual({})
  })

  it('lists the session with its folder', async () => {
    const list = await listHistory(0, 10)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: ID, cwd: join(root, 'project') })
  })

  it('returns visible messages as stream-json and pages backwards', async () => {
    const page = await readTranscript(ID, undefined, 10)
    expect(page?.cwd).toBe(join(root, 'project'))
    expect(page?.total).toBe(7)
    expect(page?.messages.map(m => m.type)).toEqual(['user', 'assistant', 'user', 'user', 'assistant', 'user', 'user'])
    expect(page?.messages[0]).toMatchObject({ isReplay: true, parent_tool_use_id: null })
    expect(JSON.stringify(page?.messages)).not.toContain('hidden meta')
    // Slash commands and their output stay, for the page to show as command lines.
    expect(page?.messages[2]).toMatchObject({ message: { content: '<command-name>/clear</command-name>' } })
    expect(page?.messages[3]).toMatchObject({ message: { content: '<local-command-stdout>cleared</local-command-stdout>' } })
    expect(page?.messages[4]).toMatchObject({ isApiErrorMessage: true })
    // A channel message is meta to the model but the person sees it, as the TUI does.
    expect(page?.messages[6]).toMatchObject({ isReplay: true, message: { content: expect.stringContaining('hello from chat') } })

    const last = await readTranscript(ID, undefined, 1)
    expect(last).toMatchObject({ start: 6, total: 7 })
    const earlier = await readTranscript(ID, 6, 5)
    expect(earlier?.start).toBe(1)
    expect(earlier?.messages).toHaveLength(5)
  })

  it('replays compaction, goals, local commands and edit patches like the live stream', async () => {
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    const cwd = join(root, 'project')
    const patch = [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-a', '+b'] }]
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          line({
            type: 'system',
            subtype: 'compact_boundary',
            uuid: 'a0000000-0000-4000-8000-000000000008',
            parentUuid: null,
            cwd,
            content: 'Conversation compacted',
            compactMetadata: { trigger: 'auto', preTokens: 186000 },
          }),
          line({ type: 'user', uuid: 'a0000000-0000-4000-8000-000000000009', parentUuid: 'a0000000-0000-4000-8000-000000000008', cwd, isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from a previous conversation. Summary.' } }),
          line({ type: 'attachment', uuid: 'a0000000-0000-4000-8000-000000000010', parentUuid: 'a0000000-0000-4000-8000-000000000009', cwd, attachment: { type: 'goal_status', id: 'g1', condition: 'tests pass', status: 'active', iterations: 1 } }),
          line({ type: 'system', subtype: 'local_command', uuid: 'a0000000-0000-4000-8000-000000000011', parentUuid: 'a0000000-0000-4000-8000-000000000010', cwd, content: '<local-command-stdout>recap text</local-command-stdout>' }),
          line({
            type: 'user',
            uuid: 'a0000000-0000-4000-8000-000000000012',
            parentUuid: 'a0000000-0000-4000-8000-000000000011',
            cwd,
            toolUseResult: { type: 'update', filePath: '/x', originalFile: 'whole file', structuredPatch: patch },
            message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_e', content: 'ok' }] },
          }),
          line({
            type: 'user',
            uuid: 'a0000000-0000-4000-8000-000000000013',
            parentUuid: 'a0000000-0000-4000-8000-000000000012',
            cwd,
            toolUseResult: {
              files: [
                { type: 'update', filePath: 'a.txt', originalFile: 'whole file', structuredPatch: patch },
                { type: 'delete', filePath: 'b.txt', originalFile: 'gone\n', structuredPatch: [] },
              ],
            },
            message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_p', content: 'Success.' }] },
          }),
        ].join('\n') +
        '\n',
    )
    const messages = (await readTranscript(ID, undefined, 50))!.messages.slice(-6)
    expect(messages[0]).toMatchObject({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 186000 } })
    expect(messages[1]).toMatchObject({ type: 'user', isCompactSummary: true })
    expect(messages[2]).toMatchObject({ type: 'system', subtype: 'goal_state_changed', goal: { condition: 'tests pass', status: 'active' } })
    expect(messages[3]).toMatchObject({ type: 'user', isReplay: true, message: { content: '<local-command-stdout>recap text</local-command-stdout>' } })
    expect(messages[4]).toMatchObject({ tool_use_result: { type: 'update', structuredPatch: patch } })
    expect(JSON.stringify(messages[4])).not.toContain('whole file')
    // apply_patch: each file's patch, and a deleted file's old text (its diff); not the other files' whole text.
    expect(messages[5]).toMatchObject({
      tool_use_result: { files: [{ type: 'update', filePath: 'a.txt', structuredPatch: patch }, { type: 'delete', filePath: 'b.txt', originalFile: 'gone\n' }] },
    })
    expect(JSON.stringify(messages[5])).not.toContain('whole file')
  })

  it('keeps a trailing system/local_command output (e.g. /list-agents) when it is the last entry in the transcript', async () => {
    const cwd = join(root, 'project')
    const file = join(root, 'config', 'projects', sanitizePath(cwd), `${ID}.jsonl`)
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          line({
            type: 'user',
            uuid: 'a0000000-0000-4000-8000-000000000020',
            parentUuid: 'a0000000-0000-4000-8000-000000000013',
            cwd,
            message: { role: 'user', content: '<command-name>/list-agents</command-name>\n<command-message>list-agents</command-message>\n<command-args></command-args>' },
          }),
          line({
            type: 'system',
            subtype: 'local_command',
            uuid: 'a0000000-0000-4000-8000-000000000021',
            parentUuid: 'a0000000-0000-4000-8000-000000000020',
            cwd,
            content: '<local-command-stdout>This session: workspace-95 [a6c35c]</local-command-stdout>',
          }),
        ].join('\n') +
        '\n',
    )
    const messages = (await readTranscript(ID, undefined, 50))!.messages.slice(-2)
    expect(messages[0]).toMatchObject({
      type: 'user',
      isReplay: true,
      message: { content: expect.stringContaining('<command-name>/list-agents</command-name>') },
    })
    expect(messages[1]).toMatchObject({
      type: 'user',
      isReplay: true,
      message: { content: '<local-command-stdout>This session: workspace-95 [a6c35c]</local-command-stdout>' },
    })
  })

  it('handles long trailing local_command chains with identical timestamps and unrelated cycles in linear time', async () => {
    const cwd = join(root, 'project')
    const file = join(root, 'config', 'projects', sanitizePath(cwd), `${ID}.jsonl`)
    const u = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    const sameTs = '2026-12-01T00:02:00.000Z'
    const entries = [
      line({
        type: 'user',
        uuid: u(1),
        parentUuid: 'a0000000-0000-4000-8000-000000000005',
        cwd,
        timestamp: sameTs,
        message: { role: 'user', content: '<command-name>/list-agents</command-name>' },
      }),
    ]
    for (let i = 2; i <= 501; i++) {
      entries.push(
        line({
          type: 'system',
          subtype: 'local_command',
          uuid: u(i),
          parentUuid: u(i - 1),
          cwd,
          timestamp: sameTs,
          content: `<local-command-stdout>out-${i}</local-command-stdout>`,
        }),
      )
    }
    // Unrelated 2-node cycle of system/local_command entries should not hang or hijack the leaf
    entries.push(
      line({ type: 'system', subtype: 'local_command', uuid: u(9001), parentUuid: u(9002), cwd, timestamp: '2026-01-01T00:05:00.000Z', content: '<local-command-stdout>cycle-a</local-command-stdout>' }),
      line({ type: 'system', subtype: 'local_command', uuid: u(9002), parentUuid: u(9001), cwd, timestamp: '2026-01-01T00:05:00.000Z', content: '<local-command-stdout>cycle-b</local-command-stdout>' }),
    )
    writeFileSync(file, readFileSync(file, 'utf8') + entries.join('\n') + '\n')
    const page = (await readTranscript(ID, undefined, 2))!
    expect(page.messages).toHaveLength(2)
    expect(page.messages[0]).toMatchObject({ message: { content: '<local-command-stdout>out-500</local-command-stdout>' } })
    expect(page.messages[1]).toMatchObject({ message: { content: '<local-command-stdout>out-501</local-command-stdout>' } })
  })

  it('gives a thinking entry the time since the entry before it, like the live stream measures', async () => {
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    const cwd = join(root, 'project')
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          line({
            type: 'assistant',
            uuid: 'a0000000-0000-4000-8000-000000000013',
            parentUuid: 'a0000000-0000-4000-8000-000000000005',
            cwd,
            timestamp: '2026-11-02T00:00:07.000Z',
            message: { id: 'msg_t', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: 'hm', signature: 's' }] },
          }),
          line({
            type: 'assistant',
            uuid: 'a0000000-0000-4000-8000-000000000014',
            parentUuid: 'a0000000-0000-4000-8000-000000000013',
            cwd,
            timestamp: '2026-11-02T00:00:08.000Z',
            message: { id: 'msg_t', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'answer' }] },
          }),
        ].join('\n') +
        '\n',
    )
    const messages = (await readTranscript(ID, undefined, 50))!.messages.slice(-2)
    expect(messages[0]).toMatchObject({ thinking_ms: 7000 })
    expect(messages[1]).not.toHaveProperty('thinking_ms')
  })

  it('shows a message sent mid-turn where the model read it, under the uuid the page sent', async () => {
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    const cwd = join(root, 'project')
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          line({ type: 'attachment', uuid: 'a0000000-0000-4000-8000-000000000020', parentUuid: 'a0000000-0000-4000-8000-000000000005', cwd, attachment: { type: 'queued_command', prompt: [{ type: 'text', text: 'also check B' }], source_uuid: 'c0000000-0000-4000-8000-000000000001', commandMode: 'prompt' } }),
          line({ type: 'attachment', uuid: 'a0000000-0000-4000-8000-000000000021', parentUuid: 'a0000000-0000-4000-8000-000000000020', cwd, attachment: { type: 'queued_command', prompt: '<task-notification>x</task-notification>', commandMode: 'task-notification' } }),
          line({ type: 'assistant', uuid: 'a0000000-0000-4000-8000-000000000022', parentUuid: 'a0000000-0000-4000-8000-000000000021', cwd, message: { id: 'm9', role: 'assistant', content: [{ type: 'text', text: 'checked B' }] } }),
        ].join('\n') +
        '\n',
    )
    const messages = (await readTranscript(ID, undefined, 50))!.messages
    expect(messages.at(-1)).toMatchObject({ type: 'assistant' })
    expect(messages.at(-3)).toMatchObject({
      type: 'user',
      isReplay: true,
      uuid: 'c0000000-0000-4000-8000-000000000001',
      message: { role: 'user', content: [{ type: 'text', text: 'also check B' }] },
    })
    // A task ending the model read mid-turn: the page notes it there.
    expect(messages.at(-2)).toMatchObject({ type: 'user', isReplay: true, uuid: 'a0000000-0000-4000-8000-000000000021', message: { content: '<task-notification>x</task-notification>' } })
  })

  it('shows teammate messages the lead read mid-turn', async () => {
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    const cwd = join(root, 'project')
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        line({ type: 'attachment', uuid: 'a0000000-0000-4000-8000-000000000030', parentUuid: 'a0000000-0000-4000-8000-000000000008', cwd, timestamp: '2026-11-02T00:01:00.000Z', attachment: { type: 'teammate_mailbox', messages: [{ from: 'alice', text: 'ALICE_DONE', timestamp: '2026-11-12T00:00:00.000Z', color: 'blue', summary: 'done' }] } }) +
        '\n' +
        line({ type: 'assistant', uuid: 'a0000000-0000-4000-8000-000000000031', parentUuid: 'a0000000-0000-4000-8000-000000000030', cwd, message: { id: 'm10', role: 'assistant', content: [{ type: 'text', text: 'alice is done' }] } }) +
        '\n',
    )
    const messages = (await readTranscript(ID, undefined, 50))!.messages
    expect(messages.at(-2)).toMatchObject({
      type: 'user',
      isReplay: true,
      uuid: 'a0000000-0000-4000-8000-000000000030',
      message: { role: 'user', content: '<teammate-message teammate_id="alice" color="blue" summary="done">\nALICE_DONE\n</teammate-message>' },
    })
  })

  it('shows the hook outcomes the TUI shows, shaped like a live hook_response', async () => {
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    const cwd = join(root, 'project')
    const at = (n: number, attachment: Record<string, unknown>) =>
      line({ type: 'attachment', uuid: `a0000000-0000-4000-8000-0000000000${n}`, parentUuid: n === 30 ? 'a0000000-0000-4000-8000-000000000005' : `a0000000-0000-4000-8000-0000000000${n - 1}`, cwd, attachment })
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          at(30, { type: 'hook_blocking_error', hookName: 'PreToolUse:Bash', hookEvent: 'PreToolUse', toolUseID: 't', blockingError: { blockingError: '[guard.sh]: no rm', command: 'guard.sh' } }),
          at(31, { type: 'hook_success', hookName: 'PostToolUse:Bash', hookEvent: 'PostToolUse', toolUseID: 't', content: '' }),
          at(32, { type: 'hook_system_message', hookName: 'PostToolUse:Bash', hookEvent: 'PostToolUse', toolUseID: 't', content: 'lint ran' }),
          line({ type: 'assistant', uuid: 'a0000000-0000-4000-8000-000000000033', parentUuid: 'a0000000-0000-4000-8000-000000000032', cwd, message: { id: 'm10', role: 'assistant', content: [{ type: 'text', text: 'blocked' }] } }),
        ].join('\n') +
        '\n',
    )
    const messages = (await readTranscript(ID, undefined, 50))!.messages.slice(-3, -1)
    expect(messages).toEqual([
      { type: 'system', subtype: 'hook_notice', uuid: 'a0000000-0000-4000-8000-000000000030', hook_name: 'PreToolUse:Bash', hook_event: 'PreToolUse', exit_code: 2, stderr: '[guard.sh]: no rm' },
      { type: 'system', subtype: 'hook_notice', uuid: 'a0000000-0000-4000-8000-000000000032', hook_name: 'PostToolUse:Bash', hook_event: 'PostToolUse', outcome: 'success', stdout: '{"systemMessage":"lint ran"}' },
    ])
  })

  it('shows a message another Claude session sent, which the model reads as meta', async () => {
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    const cwd = join(root, 'project')
    const text = 'Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/b.sock" from-name="ws">\nmerged\n</cross-session-message>'
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          line({ type: 'user', isMeta: true, origin: { kind: 'peer', from: 'uds:/tmp/b.sock', name: 'ws' }, uuid: 'a0000000-0000-4000-8000-000000000040', parentUuid: 'a0000000-0000-4000-8000-000000000005', cwd, message: { role: 'user', content: text } }),
          line({ type: 'user', isMeta: true, uuid: 'a0000000-0000-4000-8000-000000000041', parentUuid: 'a0000000-0000-4000-8000-000000000040', cwd, message: { role: 'user', content: 'CRONPROMPT check' } }),
          line({ type: 'assistant', uuid: 'a0000000-0000-4000-8000-000000000042', parentUuid: 'a0000000-0000-4000-8000-000000000041', cwd, message: { id: 'm11', role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
        ].join('\n') +
        '\n',
    )
    const messages = (await readTranscript(ID, undefined, 50))!.messages.slice(-2)
    expect(messages[0]).toMatchObject({ type: 'user', isReplay: true, uuid: 'a0000000-0000-4000-8000-000000000040', message: { content: text } })
    expect(messages[1]).toMatchObject({ type: 'assistant' })
  })

  it('shows a scheduled task firing where it fired, between turns and mid-turn, never its prompt', async () => {
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    const cwd = join(root, 'project')
    const u = (n: number) => `a0000000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          line({ type: 'system', subtype: 'scheduled_task_fire', content: 'Running scheduled task (Nov 3 2:00 PM)', isMeta: false, uuid: u(1), parentUuid: 'a0000000-0000-4000-8000-000000000005', cwd, timestamp: '2026-11-03T14:00:00.000Z' }),
          line({ type: 'user', isMeta: true, uuid: u(2), parentUuid: u(1), cwd, message: { role: 'user', content: 'CRONPROMPT check' } }),
          line({ type: 'attachment', uuid: u(3), parentUuid: u(2), cwd, timestamp: '2026-11-03T14:01:00.000Z', attachment: { type: 'queued_command', prompt: 'CRONPROMPT again', source_uuid: u(9), commandMode: 'prompt', isMeta: true, workload: 'cron' } }),
          line({ type: 'attachment', uuid: u(4), parentUuid: u(3), cwd, attachment: { type: 'queued_command', prompt: '[Cross-session delivery notice] x', source_uuid: u(8), commandMode: 'prompt', isMeta: true } }),
          line({ type: 'attachment', uuid: u(6), parentUuid: u(4), cwd, attachment: { type: 'queued_command', prompt: 'COORD_NOTE x', source_uuid: u(7), isMeta: true, origin: { kind: 'coordinator' } } }),
          line({ type: 'assistant', uuid: u(5), parentUuid: u(6), cwd, message: { id: 'm20', role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
        ].join('\n') +
        '\n',
    )
    const messages = (await readTranscript(ID, undefined, 50))!.messages.slice(-5)
    expect(messages[0]).toEqual({ type: 'system', subtype: 'scheduled_task_fire', uuid: u(1), timestamp: '2026-11-03T14:00:00.000Z' })
    expect(messages[1]).toEqual({ type: 'system', subtype: 'scheduled_task_fire', uuid: u(9), timestamp: '2026-11-03T14:01:00.000Z' })
    expect(messages[2]).toMatchObject({ type: 'user', uuid: u(8), isReplay: true, isSynthetic: true })
    // A coordinator's message to its worker stays visible.
    expect(messages[3]).toMatchObject({ type: 'user', uuid: u(7), isReplay: true })
    expect(messages[3]!.isSynthetic).toBeUndefined()
    expect(messages[4]).toMatchObject({ type: 'assistant' })
  })

  it('keeps the history before a compaction, in the order it was written', async () => {
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    const cwd = join(root, 'project')
    const u = (n: number) => `a0000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`
    const at = (n: number) => `2026-11-02T00:01:${String(n).padStart(2, '0')}.000Z`
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          line({ type: 'assistant', uuid: u(1), parentUuid: 'a0000000-0000-4000-8000-000000000005', cwd, timestamp: at(1), message: { id: 'msg_k', role: 'assistant', content: [{ type: 'text', text: 'kept tail' }] } }),
          // /compact keeping the last reply: the boundary hangs off nothing, the kept reply keeps its old parent.
          line({
            type: 'system',
            subtype: 'compact_boundary',
            uuid: u(2),
            parentUuid: null,
            logicalParentUuid: u(1),
            cwd,
            timestamp: at(2),
            compactMetadata: { trigger: 'manual', preTokens: 9000, preservedSegment: { headUuid: u(1), anchorUuid: u(3), tailUuid: u(1) } },
          }),
          line({ type: 'user', uuid: u(3), parentUuid: u(2), cwd, timestamp: at(3), isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation. Summary.' } }),
          line({ type: 'user', uuid: u(4), parentUuid: u(3), cwd, timestamp: at(4), message: { role: 'user', content: '<command-name>/compact</command-name>' } }),
          line({ type: 'user', uuid: u(5), parentUuid: u(4), cwd, timestamp: at(5), message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' } }),
          line({ type: 'user', uuid: u(6), parentUuid: u(5), cwd, timestamp: at(6), message: { role: 'user', content: 'after compact' } }),
        ].join('\n') +
        '\n',
    )
    const page = (await readTranscript(ID, undefined, 50))!
    expect(page.total).toBe(12)
    expect(page.messages.map(m => m.uuid)).toEqual([
      'a0000000-0000-4000-8000-000000000001',
      'a0000000-0000-4000-8000-000000000003',
      'a0000000-0000-4000-8000-000000000004',
      'a0000000-0000-4000-8000-000000000006',
      'a0000000-0000-4000-8000-000000000007',
      'a0000000-0000-4000-8000-000000000005',
      u(1),
      u(2),
      u(3),
      u(4),
      u(5),
      u(6),
    ])
    // A resumed session's /rewind starts after the boundary: the first question is gone, the summary and stdout are no prompts.
    expect(page.rewindPoints).toEqual([u(4), u(6)])
    // An earlier page still reaches the first question.
    const earlier = (await readTranscript(ID, 7, 7))!
    expect(earlier.start).toBe(0)
    expect(JSON.stringify(earlier.messages)).toContain('first question')
    expect(earlier.rewindPoints).toBeUndefined()

    // An auto-compact before the reply to u(7): the reply hangs off the kept u(7), not the summary.
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          line({ type: 'user', uuid: u(7), parentUuid: u(6), cwd, timestamp: at(7), message: { role: 'user', content: 'big turn' } }),
          line({
            type: 'system',
            subtype: 'compact_boundary',
            uuid: u(8),
            parentUuid: null,
            logicalParentUuid: u(7),
            cwd,
            timestamp: at(8),
            compactMetadata: { trigger: 'auto', preTokens: 985000, preservedSegment: { headUuid: u(6), anchorUuid: u(9), tailUuid: u(7) } },
          }),
          line({ type: 'user', uuid: u(9), parentUuid: u(8), cwd, timestamp: at(9), isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation. Again.' } }),
          line({ type: 'assistant', uuid: u(10), parentUuid: u(7), cwd, timestamp: at(10), message: { id: 'msg_b', role: 'assistant', content: [{ type: 'text', text: 'big answer' }] } }),
        ].join('\n') +
        '\n',
    )
    const again = (await readTranscript(ID, undefined, 50))!
    expect(again.messages.slice(-5).map(m => m.uuid)).toEqual([u(6), u(7), u(8), u(9), u(10)])
    expect(again.messages.filter(m => m.subtype === 'compact_boundary')).toHaveLength(2)
    expect(JSON.stringify(again.messages)).toContain('first question')
  })

  it('reads the first assistant text as the snippet of a recent card', async () => {
    expect(await readSnippet(ID)).toBe('first answer')
    expect(await readSnippet('99999999-2222-4333-8444-555555555555')).toBeUndefined()
  })

  it('forks a session at a reply into a new session that ends there', async () => {
    const forkId = await forkSession(ID, 'msg_1')
    expect(forkId).toMatch(/^[0-9a-f-]{36}$/)
    const page = (await readTranscript(forkId!, undefined, 50))!
    const texts = page.messages.map(m => JSON.stringify((m.message as { content?: unknown } | undefined)?.content ?? ''))
    expect(texts.some(t => t.includes('first answer'))).toBe(true)
    expect(texts.some(t => t.includes('second question'))).toBe(false)
    // The original is untouched.
    expect(JSON.stringify((await readTranscript(ID, undefined, 50))!.messages)).toContain('second question')
    expect(await forkSession(ID, 'msg_missing')).toBeUndefined()
  })

  it('gives a fork its own copy of the uploads, so deleting the original leaves them', async () => {
    // A folder name JSON escapes, as every Windows path is.
    const uploads = join(root, 'up"loads')
    const inJson = (text: string) => JSON.stringify(text).slice(1, -1)
    mkdirSync(join(uploads, ID), { recursive: true })
    writeFileSync(join(uploads, ID, 'note.txt'), 'NOTE')
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    // The page's quoted mention, then the path as a tool reads it.
    const prompt = (dir: string) => `first question @"${inJson(join(uploads, dir, 'note.txt'))}" ${join(uploads, dir, 'note.txt')}`
    writeFileSync(file, readFileSync(file, 'utf8').replace('"first question"', JSON.stringify(prompt(ID))))
    const forkId = (await forkSession(ID, 'msg_1', uploads))!
    rmSync(join(uploads, ID), { recursive: true })
    expect(readFileSync(join(uploads, forkId, 'note.txt'), 'utf8')).toBe('NOTE')
    const fork = JSON.stringify((await readTranscript(forkId, undefined, 50))!.messages)
    expect(fork).toContain(inJson(prompt(forkId)))
    expect(fork).not.toContain(`${ID}${inJson(sep)}note.txt`)
    // The original still names its own.
    expect(readFileSync(file, 'utf8')).toContain(JSON.stringify(prompt(ID)))
  })

  it('does not fork when the uploads cannot be copied', async () => {
    // Under a file: the copy fails with something other than a missing folder.
    writeFileSync(join(root, 'uploads'), 'x')
    const dir = join(root, 'config', 'projects', sanitizePath(join(root, 'project')))
    const before = readdirSync(dir)
    await expect(forkSession(ID, 'msg_1', join(root, 'uploads'))).rejects.toThrow()
    expect(readdirSync(dir)).toEqual(before)
  })

  it('renames by appending a custom title', async () => {
    expect(await renameSession(ID, 'My chat')).toBe(true)
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    expect(readFileSync(file, 'utf8')).toContain('"customTitle":"My chat"')
    expect((await listHistory(0, 10))[0]?.title).toBe('My chat')
    expect(await renameSession('99999999-2222-4333-8444-555555555555', 'x')).toBe(false)
    expect(await readTranscript('99999999-2222-4333-8444-555555555555', undefined, 10)).toBeUndefined()
  })

  it('returns sessionMode coordinator when the transcript records coordinator mode', async () => {
    expect((await readTranscript(ID, undefined, 50))?.sessionMode).toBeUndefined()
    const file = join(root, 'config', 'projects', sanitizePath(join(root, 'project')), `${ID}.jsonl`)
    writeFileSync(file, readFileSync(file, 'utf8') + JSON.stringify({ type: 'mode', mode: 'coordinator', sessionId: ID }) + '\n')
    expect((await readTranscript(ID, undefined, 50))?.sessionMode).toBe('coordinator')
  })

  it('forks before and after compact_boundary while preserving disk parentUuid: null and content-replacement', async () => {
    const cwd = join(root, 'project')
    const file = join(root, 'config', 'projects', sanitizePath(cwd), `${ID}.jsonl`)
    const u = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        [
          JSON.stringify({
            type: 'content-replacement',
            sessionId: ID,
            replacements: [{ kind: 'tool-result', toolUseId: 'toolu_1', preview: 'trimmed' }],
          }),
          line({
            type: 'system',
            subtype: 'compact_boundary',
            uuid: u(1),
            parentUuid: null,
            logicalParentUuid: 'a0000000-0000-4000-8000-000000000008',
            cwd,
            timestamp: '2026-11-02T00:01:00.000Z',
            compactMetadata: { trigger: 'manual', preTokens: 5000 },
          }),
          line({ type: 'user', uuid: u(2), parentUuid: u(1), cwd, timestamp: '2026-11-02T00:01:01.000Z', isCompactSummary: true, message: { role: 'user', content: 'Summary text' } }),
          line({ type: 'user', uuid: u(3), parentUuid: u(2), cwd, timestamp: '2026-11-02T00:01:02.000Z', message: { role: 'user', content: 'post compact question' } }),
          line({ type: 'assistant', uuid: u(4), parentUuid: u(3), cwd, timestamp: '2026-11-02T00:01:03.000Z', message: { id: 'msg_post', role: 'assistant', content: [{ type: 'text', text: 'post compact answer' }] } }),
        ].join('\n') +
        '\n',
    )

    // Fork at pre-compaction msg_1 even after compaction occurred.
    const preFork = await forkSessionWithInfo(ID, 'msg_1', undefined, {
      mode: 'branch',
      existingTitles: new Set(),
    })
    expect(preFork?.sessionId).toMatch(/^[0-9a-f-]{36}$/)
    expect(preFork?.title).toBe('first question (Branch)')
    const prePage = (await readTranscript(preFork!.sessionId, undefined, 50))!
    expect(JSON.stringify(prePage.messages)).toContain('first answer')
    expect(JSON.stringify(prePage.messages)).not.toContain('post compact')

    // Fork at post-compaction msg_post: compact_boundary stays parentUuid: null on disk, full history readable in Web, and content-replacement copied.
    const postFork = await forkSessionWithInfo(ID, 'msg_post', undefined, {
      mode: 'branch',
      existingTitles: new Set([preFork!.title!]),
    })
    expect(postFork?.title).toBe('first question (Branch 2)')
    const postFile = join(root, 'config', 'projects', sanitizePath(cwd), `${postFork!.sessionId}.jsonl`)
    const postLines = readFileSync(postFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
    const boundaryLine = postLines.find(l => l.type === 'system' && l.subtype === 'compact_boundary')
    expect(boundaryLine?.parentUuid).toBeNull()
    expect(boundaryLine?.logicalParentUuid).toBe('a0000000-0000-4000-8000-000000000008')
    expect(postLines.some(l => l.type === 'session-started-at' && l.sessionId === postFork!.sessionId)).toBe(true)
    const replacementLog = await loadTranscriptFile(postFile)
    expect(replacementLog.contentReplacements.get(postFork!.sessionId as `${string}-${string}-${string}-${string}-${string}`)).toEqual([
      { kind: 'tool-result', toolUseId: 'toolu_1', preview: 'trimmed' } as never,
    ])
    const postWeb = (await readTranscript(postFork!.sessionId, undefined, 50))!
    expect(JSON.stringify(postWeb.messages)).toContain('first question')
    expect(JSON.stringify(postWeb.messages)).toContain('post compact answer')
  })

  it('supports full-session branching (messageId omitted) and /fork background naming', async () => {
    const full = await forkSessionWithInfo(ID, undefined, undefined, {
      mode: 'branch',
      existingTitles: new Set(['first question (Branch)']),
    })
    expect(full?.title).toBe('first question (Branch 2)')
    const fullWeb = (await readTranscript(full!.sessionId, undefined, 50))!
    expect(JSON.stringify(fullWeb.messages)).toContain('second question')

    const bg = await forkSessionWithInfo(ID, 'msg_1', undefined, {
      mode: 'fork',
      prompt: '  run   tests now ',
      baseTitle: 'Main chat',
    })
    expect(bg?.title).toBe('Main chat ⑂ run tests now')
  })

  it('generates collision-free uniqueBranchTitle names', () => {
    expect(uniqueBranchTitle('My chat', new Set())).toBe('My chat (Branch)')
    expect(uniqueBranchTitle('My chat (Branch)', new Set(['My chat (Branch)']))).toBe('My chat (Branch 2)')
    expect(uniqueBranchTitle('My chat (Branch 2)', new Set(['My chat (Branch)', 'My chat (Branch 2)']))).toBe(
      'My chat (Branch 3)',
    )
  })
})

describe('snippetText', () => {
  it('turns a Markdown reply into one plain line', () => {
    expect(
      snippetText('## Reply\n\nYou said: **hi** and `x`\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1\n```\n- see [docs](https://e.x)'),
    ).toBe('Reply You said: hi and x a b 1 2 const x = 1 see docs')
  })
})
