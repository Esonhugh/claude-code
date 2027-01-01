import type { SDKMessage } from '../entrypoints/agentSdkTypes.js'
import type {
  SDKControlReplayHistoryResponse,
  SSHHistoryChunk,
  SSHHistoryMessage,
} from '../entrypoints/sdk/controlTypes.js'
import { isGoalStatusAttachment } from '../commands/goal/types.js'
import type {
  AssistantMessage,
  Message,
  UserMessage,
} from '../types/message.js'
import { normalizeMessages } from '../utils/messages.js'
import { toSDKCompactMetadata } from '../utils/messages/mappers.js'

const DEFAULT_MAX_MESSAGES_PER_CHUNK = 100
const DEFAULT_MAX_CHUNK_BYTES = 256 * 1024

export function projectSSHHistoryMessages(
  messages: readonly Message[],
  sessionId: string,
): SSHHistoryMessage[] {
  return messages.flatMap((message): SSHHistoryMessage[] => {
    if (
      message.type === 'progress' &&
      (message.data.type === 'agent_progress' ||
        message.data.type === 'skill_progress')
    ) {
      const nestedMessage = message.data.message as Message | undefined
      if (
        !nestedMessage ||
        (nestedMessage.type !== 'assistant' && nestedMessage.type !== 'user')
      ) {
        return []
      }

      const normalized = normalizeMessages([
        nestedMessage as AssistantMessage | UserMessage,
      ])
      return normalized.map(normalizedMessage => {
        if (normalizedMessage.type === 'assistant') {
          return {
            type: 'assistant',
            message: normalizedMessage.message,
            parent_tool_use_id: message.parentToolUseID,
            uuid: normalizedMessage.uuid,
            session_id: sessionId,
            timestamp: normalizedMessage.timestamp,
            ...(normalizedMessage.error
              ? { error: normalizedMessage.error }
              : {}),
          } as SSHHistoryMessage
        }

        return {
          type: 'user',
          message: normalizedMessage.message,
          parent_tool_use_id: message.parentToolUseID,
          uuid: normalizedMessage.uuid,
          session_id: sessionId,
          timestamp: normalizedMessage.timestamp,
          isSynthetic:
            normalizedMessage.isMeta ||
            normalizedMessage.isVisibleInTranscriptOnly,
          ...(normalizedMessage.toolUseResult !== undefined
            ? {
                tool_use_result: normalizedMessage.mcpMeta
                  ? {
                      content: normalizedMessage.toolUseResult,
                      ...normalizedMessage.mcpMeta,
                    }
                  : normalizedMessage.toolUseResult,
              }
            : {}),
        } as SSHHistoryMessage
      })
    }

    if (
      message.type === 'attachment' &&
      isGoalStatusAttachment(message.attachment)
    ) {
      return [
        {
          type: 'system',
          subtype: 'goal_state_changed',
          goal: message.attachment,
          uuid: message.uuid,
          session_id: sessionId,
          timestamp: message.timestamp,
        } as SSHHistoryMessage,
      ]
    }

    if (message.type === 'user') {
      if (message.isVisibleInTranscriptOnly || message.isVirtual) return []
      return [
        {
          type: 'user',
          message: message.message,
          parent_tool_use_id: null,
          uuid: message.uuid,
          session_id: sessionId,
          timestamp: message.timestamp,
          isSynthetic: message.isMeta,
          isReplay: true,
          ...(message.toolUseResult !== undefined
            ? { tool_use_result: message.toolUseResult }
            : {}),
        } as SSHHistoryMessage,
      ]
    }

    if (message.type === 'assistant') {
      if (message.isVirtual) return []
      return [
        {
          type: 'assistant',
          message: message.message,
          parent_tool_use_id: null,
          uuid: message.uuid,
          session_id: sessionId,
          timestamp: message.timestamp,
          ...(message.error ? { error: message.error } : {}),
        } as SSHHistoryMessage,
      ]
    }

    if (
      message.type === 'system' &&
      message.subtype === 'compact_boundary' &&
      message.compactMetadata
    ) {
      return [
        {
          type: 'system',
          subtype: 'compact_boundary',
          compact_metadata: toSDKCompactMetadata(message.compactMetadata),
          uuid: message.uuid,
          session_id: sessionId,
          timestamp: message.timestamp,
        } as SSHHistoryMessage,
      ]
    }

    return []
  })
}

const TRUNCATED_SUFFIX = '\n… [truncated for SSH history replay]'
const OMITTED_MEDIA_NOTE = '[omitted large media block during SSH history replay]'

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text) <= maxBytes) return text
  const suffixBytes = Buffer.byteLength(TRUNCATED_SUFFIX)
  const budget = Math.max(0, maxBytes - suffixBytes)
  if (budget === 0) return TRUNCATED_SUFFIX.slice(0, maxBytes)
  const slice = Buffer.from(text, 'utf8').subarray(0, budget).toString('utf8')
  return `${slice.replace(/\uFFFD+$/, '')}${TRUNCATED_SUFFIX}`
}

function compactContentBlocks(
  content: unknown,
  maxBytesPerText: number,
  stripMedia: boolean,
): unknown {
  if (typeof content === 'string') {
    return truncateUtf8(content, maxBytesPerText)
  }
  if (!Array.isArray(content)) return content
  return content.map(block => {
    if (!block || typeof block !== 'object') return block
    const record = block as Record<string, unknown>
    if (stripMedia && (record.type === 'image' || record.type === 'document')) {
      return { type: 'text', text: OMITTED_MEDIA_NOTE }
    }
    if (record.type === 'text' && typeof record.text === 'string') {
      return { ...record, text: truncateUtf8(record.text, maxBytesPerText) }
    }
    if (record.type === 'thinking' && typeof record.thinking === 'string') {
      return { ...record, thinking: truncateUtf8(record.thinking, maxBytesPerText) }
    }
    if (record.type === 'tool_result') {
      return {
        ...record,
        content: compactContentBlocks(record.content, maxBytesPerText, stripMedia),
      }
    }
    if (record.type === 'tool_use' && record.input && typeof record.input === 'object') {
      const serialized = JSON.stringify(record.input)
      if (Buffer.byteLength(serialized) > maxBytesPerText) {
        return {
          ...record,
          input: { _truncated: truncateUtf8(serialized, maxBytesPerText) },
        }
      }
    }
    return block
  })
}

function compactSSHHistoryMessage(
  message: SSHHistoryMessage,
  maxBytes: number,
): SSHHistoryMessage {
  const fits = (candidate: SSHHistoryMessage) =>
    Buffer.byteLength(JSON.stringify([candidate])) <= maxBytes
  if (fits(message)) return message

  const record = { ...(message as Record<string, unknown>) }
  // Step 1: Drop redundant tool_use_result metadata (already summarized in content).
  if ('tool_use_result' in record) {
    delete record.tool_use_result
    if (fits(record as SSHHistoryMessage)) return record as SSHHistoryMessage
  }

  // Step 2: Strip oversized media payloads (base64 images / PDFs) while preserving text.
  if (record.message && typeof record.message === 'object') {
    const inner = record.message as Record<string, unknown>
    if ('content' in inner) {
      const noMedia = {
        ...record,
        message: {
          ...inner,
          content: compactContentBlocks(inner.content, maxBytes, true),
        },
      }
      if (fits(noMedia as SSHHistoryMessage)) return noMedia as SSHHistoryMessage

      // Step 3: Proportionally truncate oversized text / tool_result blocks.
      const emptyShellBytes = Buffer.byteLength(
        JSON.stringify([{ ...record, message: { ...inner, content: '' } }]),
      )
      const available = maxBytes - emptyShellBytes - 64
      if (available > 0) {
        const blockCount = Array.isArray(inner.content) ? Math.max(1, inner.content.length) : 1
        const perBlock = Math.max(64, Math.floor(available / blockCount))
        const compacted = {
          ...record,
          message: {
            ...inner,
            content: compactContentBlocks(inner.content, perBlock, true),
          },
        }
        if (fits(compacted as SSHHistoryMessage)) return compacted as SSHHistoryMessage

        const minimal = {
          ...record,
          message: {
            ...inner,
            content: truncateUtf8(
              typeof inner.content === 'string'
                ? inner.content
                : JSON.stringify(inner.content),
              available,
            ),
          },
        }
        if (fits(minimal as SSHHistoryMessage)) return minimal as SSHHistoryMessage
      }
    }
  }

  return record as SSHHistoryMessage
}

export function buildSSHHistoryReplay(
  messages: readonly Message[],
  options: {
    requestId: string
    sessionId: string
    maxMessagesPerChunk?: number
    maxChunkBytes?: number
  },
): {
  chunks: SSHHistoryChunk[]
  response: SDKControlReplayHistoryResponse
} {
  const projected = projectSSHHistoryMessages(messages, options.sessionId)
  const maxMessages = options.maxMessagesPerChunk ?? DEFAULT_MAX_MESSAGES_PER_CHUNK
  const maxBytes = options.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES
  const chunks: SSHHistoryChunk[] = []
  let current: SSHHistoryMessage[] = []

  const flush = () => {
    if (current.length === 0) return
    chunks.push({
      type: 'ssh_history_chunk',
      request_id: options.requestId,
      sequence: chunks.length,
      messages: current,
    })
    current = []
  }

  for (const rawMessage of projected) {
    const message = compactSSHHistoryMessage(rawMessage, maxBytes)
    const singleBytes = Buffer.byteLength(JSON.stringify([message]))
    if (singleBytes > maxBytes) {
      throw new Error('SSH history message exceeds chunk byte limit')
    }
    const candidate = [...current, message]
    if (
      current.length > 0 &&
      (candidate.length > maxMessages ||
        Buffer.byteLength(JSON.stringify(candidate)) > maxBytes)
    ) {
      flush()
    }
    current.push(message)
  }
  flush()

  const last = projected.at(-1) as (SDKMessage & { uuid?: string }) | undefined
  return {
    chunks,
    response: {
      session_id: options.sessionId,
      count: projected.length,
      ...(last?.uuid ? { last_uuid: last.uuid } : {}),
    },
  }
}
