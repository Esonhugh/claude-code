import {
  ProtocolErrorCode,
  ProtocolError,
  type ServerCapabilities,
} from '@modelcontextprotocol/client'
import { z } from 'zod/v4'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { logMCPDebug } from '../../utils/log.js'
import type { ConnectedMCPServer } from './types.js'

export const MCP_SKILLS_EXTENSION = 'io.modelcontextprotocol/skills'
export const DIRECTORY_READ_MIME_TYPE = 'inode/directory'
const SKILLS_PROTOCOL_VERSION = '2026-07-28'

// Official builds keep MCP skills behind a remote flag that defaults off.
export function isSkillOverMcpEnabled(): boolean {
  return isEnvTruthy(process.env.CLAUDE_CODE_EXPERIMENTAL_SKILL_OVER_MCP)
}

export function servesMcpSkills(
  client: Pick<ConnectedMCPServer, 'client' | 'capabilities'>,
): boolean {
  const version = client.client.getNegotiatedProtocolVersion?.()
  return (
    isSkillOverMcpEnabled() &&
    client.capabilities.extensions?.[MCP_SKILLS_EXTENSION] !== undefined &&
    version !== undefined &&
    version >= SKILLS_PROTOCOL_VERSION
  )
}

const MAX_DIRECTORY_READ_PAGES = 20
const DEFAULT_MCP_REQUEST_TIMEOUT_MS = 30_000

function mcpRequestTimeoutMs(): number {
  const timeout = Number.parseInt(process.env.MCP_TIMEOUT ?? '', 10)
  return timeout > 0 ? timeout : DEFAULT_MCP_REQUEST_TIMEOUT_MS
}

const DirectoryReadResultSchema = lazySchema(() =>
  z.object({
    resources: z.array(
      z.object({
        uri: z.string(),
        name: z.string(),
        mimeType: z.string().optional(),
      }),
    ),
    nextCursor: z.string().optional(),
  }),
)

type DirectoryReadResult = z.infer<ReturnType<typeof DirectoryReadResultSchema>>
export type DirectoryReadResource = DirectoryReadResult['resources'][number]

export function serverDeclaresDirectoryRead(
  capabilities: ServerCapabilities | undefined,
): boolean {
  const extension = capabilities?.extensions?.[MCP_SKILLS_EXTENSION]
  return (
    isSkillOverMcpEnabled() &&
    extension !== null &&
    typeof extension === 'object' &&
    'directoryRead' in extension &&
    extension.directoryRead === true
  )
}

export async function readMcpDirectory(
  client: ConnectedMCPServer,
  uri: string,
): Promise<DirectoryReadResource[]> {
  if (!serverDeclaresDirectoryRead(client.capabilities)) {
    throw new Error(
      'readMcpDirectory called on a server without directoryRead capability',
    )
  }

  const resources: DirectoryReadResource[] = []
  let cursor: string | undefined
  let page = 0

  do {
    let result: DirectoryReadResult
    try {
      result = (await client.client.request(
        {
          method: 'resources/directory/read',
          params: cursor ? { uri, cursor } : { uri },
        },
        DirectoryReadResultSchema(),
        { timeout: mcpRequestTimeoutMs() },
      )) as DirectoryReadResult
    } catch (error) {
      if (
        page === 0 ||
        !(error instanceof ProtocolError) ||
        error.code !== ProtocolErrorCode.InvalidParams
      ) {
        throw error
      }

      logMCPDebug(
        client.name,
        `resources/directory/read ${uri}: page ${page + 1} returned InvalidParams on cursor; returning ${resources.length} entries from prior pages`,
      )
      return resources
    }

    resources.push(...result.resources)
    cursor = result.nextCursor
    page++
  } while (cursor && page < MAX_DIRECTORY_READ_PAGES)

  if (cursor) {
    logMCPDebug(
      client.name,
      `resources/directory/read ${uri}: stopped at ${MAX_DIRECTORY_READ_PAGES} pages with more pending`,
    )
  }

  return resources
}
