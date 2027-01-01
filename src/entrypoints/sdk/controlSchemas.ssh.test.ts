import assert from 'node:assert/strict'
import { describe, it } from 'bun:test'
import {
  SDKControlRequestSchema,
  SSHHistoryChunkSchema,
  StdinMessageSchema,
} from './controlSchemas.js'

describe('SSH shell control schema', () => {
  it('requires a nonempty session capability', () => {
    const valid = SDKControlRequestSchema().safeParse({
      type: 'control_request',
      request_id: 'req-1',
      request: {
        subtype: 'run_shell_command',
        command: 'pwd',
        ssh_remote_token: 'session-token',
      },
    })
    const empty = SDKControlRequestSchema().safeParse({
      type: 'control_request',
      request_id: 'req-2',
      request: {
        subtype: 'run_shell_command',
        command: 'pwd',
        ssh_remote_token: '',
      },
    })
    const missing = SDKControlRequestSchema().safeParse({
      type: 'control_request',
      request_id: 'req-3',
      request: {
        subtype: 'run_shell_command',
        command: 'pwd',
      },
    })

    assert.equal(valid.success, true)
    assert.equal(empty.success, false)
    assert.equal(missing.success, false)
  })

  it('validates managed SSH history replay and cancellation', () => {
    const replay = SDKControlRequestSchema().safeParse({
      type: 'control_request',
      request_id: 'history-1',
      request: {
        subtype: 'replay_history',
        ssh_remote_token: 'session-token',
      },
    })
    const missingCapability = SDKControlRequestSchema().safeParse({
      type: 'control_request',
      request_id: 'history-2',
      request: { subtype: 'replay_history' },
    })
    const cancellation = StdinMessageSchema().safeParse({
      type: 'control_cancel_request',
      request_id: 'history-1',
    })

    assert.equal(replay.success, true)
    assert.equal(missingCapability.success, false)
    assert.equal(cancellation.success, true)
  })

  it('validates bounded SSH file suggestion requests', () => {
    const valid = SDKControlRequestSchema().safeParse({
      type: 'control_request',
      request_id: 'suggest-1',
      request: {
        subtype: 'ssh_file_suggestions',
        version: 1,
        query: 'src/pri',
        mode: 'path',
        limit: 10,
        ssh_remote_token: 'session-token',
      },
    })
    const invalidRequests = [
      { query: 'x', mode: 'fuzzy', limit: 1, ssh_remote_token: '' },
      { query: 'x\0y', mode: 'fuzzy', limit: 1, ssh_remote_token: 'token' },
      { query: 'x'.repeat(4097), mode: 'fuzzy', limit: 1, ssh_remote_token: 'token' },
      { query: 'x', mode: 'fuzzy', limit: 0, ssh_remote_token: 'token' },
      { query: 'x', mode: 'fuzzy', limit: 51, ssh_remote_token: 'token' },
      { query: 'x', mode: 'other', limit: 1, ssh_remote_token: 'token' },
    ]

    assert.equal(valid.success, true)
    for (const [index, request] of invalidRequests.entries()) {
      assert.equal(
        SDKControlRequestSchema().safeParse({
          type: 'control_request',
          request_id: `invalid-${index}`,
          request: {
            subtype: 'ssh_file_suggestions',
            version: 1,
            ...request,
          },
        }).success,
        false,
      )
    }
  })

  it('validates SSH permission overlay requests', () => {
    const read = SDKControlRequestSchema().safeParse({
      type: 'control_request',
      request_id: 'permissions-1',
      request: {
        subtype: 'ssh_permissions',
        ssh_remote_token: 'session-token',
      },
    })
    const update = SDKControlRequestSchema().safeParse({
      type: 'control_request',
      request_id: 'permissions-2',
      request: {
        subtype: 'ssh_update_permissions',
        ssh_remote_token: 'session-token',
        update: {
          type: 'addRules',
          behavior: 'allow',
          rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
        },
      },
    })
    const invalid = SDKControlRequestSchema().safeParse({
      type: 'control_request',
      request_id: 'permissions-3',
      request: {
        subtype: 'ssh_update_permissions',
        ssh_remote_token: '',
        update: {
          type: 'setMode',
          mode: 'bypassPermissions',
        },
      },
    })

    assert.equal(read.success, true)
    assert.equal(update.success, true)
    assert.equal(invalid.success, false)
  })

  it('validates bounded history chunks', () => {
    const assistantTimestamp = '2026-08-20T00:00:00.000Z'
    const valid = SSHHistoryChunkSchema().safeParse({
      type: 'ssh_history_chunk',
      request_id: 'history-1',
      sequence: 0,
      messages: [
        {
          type: 'assistant',
          message: { role: 'assistant', content: [] },
          parent_tool_use_id: null,
          uuid: 'message-1',
          session_id: 'session-1',
          timestamp: assistantTimestamp,
        },
      ],
    })
    const invalid = SSHHistoryChunkSchema().safeParse({
      type: 'ssh_history_chunk',
      request_id: 'history-1',
      sequence: -1,
      messages: [],
    })

    assert.equal(valid.success, true)
    assert.equal(
      valid.success
        ? (valid.data.messages[0] as { timestamp?: string }).timestamp
        : undefined,
      assistantTimestamp,
    )
    assert.equal(invalid.success, false)
  })

  it('validates SSH workspace tree, file read, and file upload requests', () => {
    assert.equal(
      SDKControlRequestSchema().safeParse({
        type: 'control_request',
        request_id: 'tree-1',
        request: {
          subtype: 'ssh_list_tree',
          version: 1,
          dir: 'src/gateway',
          ssh_remote_token: 'session-token',
        },
      }).success,
      true,
    )
    assert.equal(
      SDKControlRequestSchema().safeParse({
        type: 'control_request',
        request_id: 'read-1',
        request: {
          subtype: 'ssh_read_file',
          version: 1,
          path: '/remote/src/app.ts',
          offset: 0,
          length: 1024,
          ssh_remote_token: 'session-token',
        },
      }).success,
      true,
    )
    assert.equal(
      SDKControlRequestSchema().safeParse({
        type: 'control_request',
        request_id: 'upload-1',
        request: {
          subtype: 'ssh_upload_file',
          version: 1,
          name: 'report.txt',
          chunk_base64: 'aGVsbG8=',
          offset: 0,
          total_size: 5,
          ssh_remote_token: 'session-token',
        },
      }).success,
      true,
    )
    for (const bad of [
      { subtype: 'ssh_list_tree', version: 1, dir: 'a\0b', ssh_remote_token: 'tok' },
      { subtype: 'ssh_list_tree', version: 1, dir: '', ssh_remote_token: '' },
      { subtype: 'ssh_read_file', version: 1, path: '', ssh_remote_token: 'tok' },
      { subtype: 'ssh_read_file', version: 1, path: 'a.txt', offset: -1, ssh_remote_token: 'tok' },
      { subtype: 'ssh_read_file', version: 1, path: 'a.txt', length: 3 * 1024 * 1024, ssh_remote_token: 'tok' },
      { subtype: 'ssh_upload_file', version: 1, name: 'bad\0.txt', chunk_base64: '', offset: 0, total_size: 0, ssh_remote_token: 'tok' },
      { subtype: 'ssh_upload_file', version: 1, name: 'ok.txt', chunk_base64: '', offset: 0, total_size: 0, ssh_remote_token: '' },
    ]) {
      assert.equal(
        SDKControlRequestSchema().safeParse({
          type: 'control_request',
          request_id: 'bad',
          request: bad,
        }).success,
        false,
      )
    }
  })

  it('validates ssh_agent_transcript, ssh_agent_issuers, and ssh_fork_session requests (#1805)', () => {
    for (const valid of [
      {
        subtype: 'ssh_agent_transcript',
        version: 1,
        agent_id: 'agent-1',
        ssh_remote_token: 'session-token',
      },
      {
        subtype: 'ssh_agent_issuers',
        version: 1,
        tool_use_ids: ['tu_1', 'tu_2'],
        ssh_remote_token: 'session-token',
      },
      {
        subtype: 'ssh_fork_session',
        version: 1,
        message_id: 'msg-1',
        title: 'Branch A',
        mode: 'branch',
        ssh_remote_token: 'session-token',
      },
      {
        subtype: 'ssh_fork_session',
        version: 1,
        mode: 'fork',
        prompt: 'continue',
        ssh_remote_token: 'session-token',
      },
    ]) {
      assert.equal(
        SDKControlRequestSchema().safeParse({
          type: 'control_request',
          request_id: `valid-${valid.subtype}`,
          request: valid,
        }).success,
        true,
        valid.subtype,
      )
    }

    for (const bad of [
      { subtype: 'ssh_agent_transcript', version: 1, agent_id: 'agent-1', ssh_remote_token: '' },
      { subtype: 'ssh_agent_transcript', version: 1, agent_id: '', ssh_remote_token: 'tok' },
      { subtype: 'ssh_agent_transcript', version: 1, agent_id: 'a'.repeat(129), ssh_remote_token: 'tok' },
      { subtype: 'ssh_agent_issuers', version: 1, tool_use_ids: ['tu_1'], ssh_remote_token: '' },
      {
        subtype: 'ssh_agent_issuers',
        version: 1,
        tool_use_ids: Array.from({ length: 101 }, (_, i) => `tu_${i}`),
        ssh_remote_token: 'tok',
      },
      { subtype: 'ssh_agent_issuers', version: 1, tool_use_ids: [''], ssh_remote_token: 'tok' },
      { subtype: 'ssh_fork_session', version: 1, mode: 'invalid', ssh_remote_token: 'tok' },
      { subtype: 'ssh_fork_session', version: 1, mode: 'branch', ssh_remote_token: '' },
      { subtype: 'ssh_fork_session', version: 1, ssh_remote_token: 'tok', title: 't'.repeat(201) },
    ]) {
      assert.equal(
        SDKControlRequestSchema().safeParse({
          type: 'control_request',
          request_id: 'bad-p2',
          request: bad,
        }).success,
        false,
        JSON.stringify(bad),
      )
    }
  })
})
