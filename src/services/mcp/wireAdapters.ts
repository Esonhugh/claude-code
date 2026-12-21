import type { Transport } from '@modelcontextprotocol/client'
import { ToolSchema } from '@modelcontextprotocol/core'
import { logMCPError } from '../../utils/log.js'

const PREPARED_TRANSPORTS = new WeakSet<Transport>()

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasRootCombinator(schema: Record<string, unknown>): boolean {
  return (
    Array.isArray(schema.allOf) ||
    Array.isArray(schema.anyOf) ||
    Array.isArray(schema.oneOf)
  )
}

/**
 * Validates and salvages an individual raw tool entry from a `tools/list`
 * response before the MCP SDK's wire/result `z.array(ToolSchema)` check runs.
 *
 * - Root-level `allOf`/`anyOf`/`oneOf` schemas omitting `type: "object"` receive
 *   `type: "object"` as a wire carrier so they reach `fetchToolsForClient`'s
 *   combinator flattener on both `2025` and `2026-07-28` protocol codecs.
 * - Any entry that still fails MCP wire tool constraints (missing/non-string
 *   `name`, non-object or non-`type: "object"` `inputSchema`, invalid `required`
 *   or `properties` shape, invalid `$schema`, etc.) is logged and dropped so a
 *   single bad tool never takes down sibling tools on the same server.
 */
export function salvageWireToolEntry(
  rawEntry: unknown,
  index: number,
  serverName: string,
): Record<string, unknown> | null {
  if (!isPlainObject(rawEntry)) {
    logMCPError(
      serverName,
      `Excluding malformed MCP tool at index ${index}: entry is not an object`,
    )
    return null
  }

  const rawName = rawEntry.name
  if (typeof rawName !== 'string' || rawName.trim().length === 0) {
    logMCPError(
      serverName,
      `Excluding malformed MCP tool at index ${index}: tool name must be a non-empty string`,
    )
    return null
  }

  const rawSchema = rawEntry.inputSchema
  if (!isPlainObject(rawSchema)) {
    logMCPError(
      serverName,
      `Excluding malformed MCP tool "${rawName}": inputSchema must be a JSON Schema object`,
    )
    return null
  }

  if (rawSchema.type !== undefined && rawSchema.type !== 'object') {
    logMCPError(
      serverName,
      `Excluding malformed MCP tool "${rawName}": inputSchema.type must be "object" (got ${JSON.stringify(rawSchema.type)})`,
    )
    return null
  }

  if (
    rawSchema.$schema !== undefined &&
    typeof rawSchema.$schema !== 'string'
  ) {
    logMCPError(
      serverName,
      `Excluding malformed MCP tool "${rawName}": inputSchema.$schema must be a string`,
    )
    return null
  }

  const normalizedInputSchema =
    rawSchema.type === undefined && hasRootCombinator(rawSchema)
      ? { ...rawSchema, type: 'object' }
      : rawSchema

  const candidate =
    normalizedInputSchema === rawSchema
      ? rawEntry
      : { ...rawEntry, inputSchema: normalizedInputSchema }

  const parsed = ToolSchema.safeParse(candidate)
  if (!parsed.success) {
    const reason = parsed.error.issues
      .map(issue => {
        const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
        return `${path}${issue.message}`
      })
      .join('; ')
    logMCPError(
      serverName,
      `Excluding malformed MCP tool "${rawName}": ${reason}`,
    )
    return null
  }

  return candidate
}

/**
 * Installs pre-connect wire hooks on an MCP `Transport` so `tools/list`
 * responses isolate individual malformed tool definitions before the SDK's
 * `2025` or `2026-07-28` wire codec runs `z.array(ToolSchema)`.
 */
export function prepareMcpWireTransport(
  transport: Transport,
  serverName: string,
): void {
  if (PREPARED_TRANSPORTS.has(transport)) {
    return
  }
  PREPARED_TRANSPORTS.add(transport)

  const pendingToolsListIds = new Set<string | number>()

  const recordOutbound = (msg: unknown): void => {
    if (!isPlainObject(msg)) return
    if (
      msg.method === 'tools/list' &&
      (typeof msg.id === 'string' || typeof msg.id === 'number')
    ) {
      pendingToolsListIds.add(msg.id)
    }
  }

  const origSend = transport.send.bind(transport)
  transport.send = async (message, options) => {
    if (Array.isArray(message)) {
      for (const item of message) {
        recordOutbound(item)
      }
    } else {
      recordOutbound(message)
    }
    return origSend(message, options)
  }

  const origOnMessage = transport.onmessage
  transport.onmessage = (message, extra) => {
    if (
      isPlainObject(message) &&
      'id' in message &&
      (typeof message.id === 'string' || typeof message.id === 'number') &&
      pendingToolsListIds.has(message.id)
    ) {
      pendingToolsListIds.delete(message.id)
      if (
        'result' in message &&
        isPlainObject(message.result) &&
        Array.isArray(message.result.tools)
      ) {
        const salvaged: Record<string, unknown>[] = []
        for (let i = 0; i < message.result.tools.length; i++) {
          const entry = salvageWireToolEntry(
            message.result.tools[i],
            i,
            serverName,
          )
          if (entry !== null) {
            salvaged.push(entry)
          }
        }
        message.result.tools = salvaged
      }
    }
    origOnMessage?.(message, extra)
  }
}
