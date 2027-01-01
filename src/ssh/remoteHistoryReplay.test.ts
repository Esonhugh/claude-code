import assert from 'node:assert/strict'
import { describe, it } from 'bun:test'
import type { Message } from '../types/message.js'
import {
  buildSSHHistoryReplay,
  projectSSHHistoryMessages,
} from './remoteHistoryReplay.js'

const sessionId = '11111111-1111-4111-8111-111111111111'

describe('remote SSH history replay', () => {
  it('projects only supported transcript messages and preserves identity', () => {
    const messages = [
      {
        type: 'user',
        uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        timestamp: '2026-08-20T00:00:00.000Z',
        message: { role: 'user', content: 'hello' },
        isMeta: true,
      },
      {
        type: 'system',
        subtype: 'informational',
        uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        timestamp: '2026-08-20T00:00:01.000Z',
        content: 'UI only',
      },
      {
        type: 'assistant',
        uuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        timestamp: '2026-08-20T00:00:02.000Z',
        message: {
          id: 'msg-1',
          role: 'assistant',
          model: 'claude-test',
          content: [{ type: 'text', text: 'world' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    ] as Message[]

    const projected = projectSSHHistoryMessages(messages, sessionId)

    assert.equal(projected.length, 2)
    assert.equal(projected[0]?.type, 'user')
    assert.equal((projected[0] as { isReplay?: boolean }).isReplay, true)
    assert.equal((projected[0] as { isSynthetic?: boolean }).isSynthetic, true)
    assert.equal(projected[0]?.uuid, messages[0]?.uuid)
    assert.equal(projected[0]?.session_id, sessionId)
    assert.equal(
      (projected[1] as { timestamp?: string }).timestamp,
      messages[2]?.timestamp,
    )
  })

  it('preserves nested agent messages and goal state', () => {
    const nestedAssistant = {
      type: 'assistant',
      uuid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      timestamp: '2026-08-20T00:00:03.000Z',
      message: {
        id: 'nested-message',
        role: 'assistant',
        model: 'claude-test',
        content: [
          { type: 'text', text: 'nested-1' },
          { type: 'text', text: 'nested-2' },
        ],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    } as Message
    const messages = [
      {
        type: 'progress',
        uuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        timestamp: '2026-08-20T00:00:04.000Z',
        toolUseID: 'progress-1',
        parentToolUseID: 'agent-tool-1',
        data: { type: 'agent_progress', message: nestedAssistant },
      },
      {
        type: 'attachment',
        uuid: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        timestamp: '2026-08-20T00:00:05.000Z',
        attachment: {
          type: 'goal_status',
          id: 'goal-1',
          condition: 'finish',
          status: 'active',
          sentinel: true,
        },
      },
    ] as Message[]

    const projected = projectSSHHistoryMessages(messages, sessionId)

    assert.equal(projected.length, 3)
    assert.equal(projected[0]?.type, 'assistant')
    assert.equal(projected[0]?.parent_tool_use_id, 'agent-tool-1')
    assert.notEqual(projected[0]?.uuid, nestedAssistant.uuid)
    assert.equal(projected[1]?.type, 'assistant')
    assert.equal(projected[1]?.parent_tool_use_id, 'agent-tool-1')
    assert.notEqual(projected[1]?.uuid, projected[0]?.uuid)
    assert.equal(projected[2]?.type, 'system')
    assert.equal(projected[2]?.subtype, 'goal_state_changed')
  })

  it('chunks replay output and reports a bounded completion summary', () => {
    const messages = Array.from({ length: 3 }, (_, index) => ({
      type: 'user' as const,
      uuid: `00000000-0000-4000-8000-00000000000${index}`,
      timestamp: `2026-08-20T00:00:0${index}.000Z`,
      message: { role: 'user' as const, content: `message-${index}` },
    })) as Message[]

    const replay = buildSSHHistoryReplay(messages, {
      requestId: 'history-1',
      sessionId,
      maxMessagesPerChunk: 2,
      maxChunkBytes: 4096,
    })

    assert.deepEqual(
      replay.chunks.map(chunk => ({
        sequence: chunk.sequence,
        count: chunk.messages.length,
      })),
      [
        { sequence: 0, count: 2 },
        { sequence: 1, count: 1 },
      ],
    )
    assert.deepEqual(replay.response, {
      session_id: sessionId,
      count: 3,
      last_uuid: messages[2]?.uuid,
    })
  })

  it('rejects a single history message that exceeds the chunk byte bound', () => {
    const messages = [
      {
        type: 'user',
        uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        timestamp: '2026-08-20T00:00:00.000Z',
        message: { role: 'user', content: 'x'.repeat(1024) },
      },
    ] as Message[]

    assert.throws(
      () =>
        buildSSHHistoryReplay(messages, {
          requestId: 'history-1',
          sessionId,
          maxChunkBytes: 128,
        }),
      /exceeds chunk byte limit/,
    )
  })

  it('compacts oversized base64 images and huge text blocks to fit within maxChunkBytes', () => {
    const messages = [
      {
        type: 'user',
        uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        timestamp: '2026-08-20T00:00:00.000Z',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'Inspect this screenshot' },
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: 'A'.repeat(400_000),
              },
            },
          ],
        },
      },
      {
        type: 'user',
        uuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        timestamp: '2026-08-20T00:00:01.000Z',
        message: {
          role: 'user',
          content: 'Z'.repeat(350_000),
        },
      },
    ] as unknown as Message[]

    const replay = buildSSHHistoryReplay(messages, {
      requestId: 'history-big',
      sessionId,
      maxChunkBytes: 4096,
    })
    assert.equal(replay.response.count, 2)
    assert.ok(replay.chunks.length >= 1)
    for (const chunk of replay.chunks) {
      assert.ok(Buffer.byteLength(JSON.stringify(chunk.messages)) <= 4096)
    }
    const serialized = JSON.stringify(replay.chunks)
    assert.match(serialized, /omitted large media block/)
    assert.match(serialized, /truncated for SSH history replay/)
  })
})
