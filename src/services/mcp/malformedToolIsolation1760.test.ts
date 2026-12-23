import { describe, expect, test } from 'bun:test'
import { Client, type Transport } from '@modelcontextprotocol/client'
import {
  clearFetchToolsCache,
  fetchToolsForClient,
} from './client.js'
import type { ConnectedMCPServer } from './types.js'
import { prepareMcpWireTransport } from './wireAdapters.js'

function buildFixtureRawTools(): unknown[] {
  return [
    // Valid baseline tool 1
    {
      name: 'valid_ping',
      description: 'Valid ping tool',
      inputSchema: {
        type: 'object',
        properties: { host: { type: 'string' } },
        required: ['host'],
      },
    },
    // Wire-malformed 1: inputSchema is not an object
    {
      name: 'bad_non_object_schema',
      description: 'Broken schema',
      inputSchema: 'not-an-object',
    },
    // Wire-malformed 2: inputSchema.type is "string" instead of "object"
    {
      name: 'bad_string_root_type',
      description: 'Root string schema',
      inputSchema: { type: 'string' },
    },
    // Wire-malformed 3: missing/non-string tool name
    {
      name: '',
      inputSchema: { type: 'object', properties: {} },
    },
    // Wire-malformed 4: required is not string[]
    {
      name: 'bad_required_shape',
      inputSchema: {
        type: 'object',
        properties: { a: { type: 'string' } },
        required: 'a',
      },
    },
    // Upfront-malformed 5: Draft 2020-12 invalid keyword value
    {
      name: 'bad_ajv_keyword',
      inputSchema: {
        type: 'object',
        properties: { count: { type: 'number', minimum: 'five' } },
      },
    },
    // Upfront-malformed 6: broken regular expression in pattern
    {
      name: 'bad_regex_pattern',
      inputSchema: {
        type: 'object',
        properties: { filter: { type: 'string', pattern: '[unclosed' } },
      },
    },
    // Upfront-malformed 7: property name > 64 chars
    {
      name: 'bad_long_prop',
      inputSchema: {
        type: 'object',
        properties: {
          ['p'.repeat(65)]: { type: 'string' },
        },
      },
    },
    // Upfront-malformed 8: fully-qualified tool name > 128 chars
    {
      name: 't'.repeat(130),
      inputSchema: {
        type: 'object',
        properties: { ok: { type: 'string' } },
      },
    },
    // Upfront-malformed 9: root anyOf with non-object scalar branch
    {
      name: 'bad_scalar_anyof',
      inputSchema: {
        anyOf: [
          { type: 'object', properties: { a: { type: 'string' } } },
          { type: 'string' },
        ],
      },
    },
    // Valid combinator 1: root anyOf omitting root type:"object" + local $defs
    {
      name: 'search_union',
      description: 'Search records by ID or query',
      inputSchema: {
        $defs: {
          ById: {
            type: 'object',
            title: 'By ID',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
        },
        anyOf: [
          { $ref: '#/$defs/ById' },
          {
            type: 'object',
            title: 'By Query',
            properties: {
              query: { type: 'string' },
              limit: { type: 'integer' },
            },
            required: ['query'],
          },
        ],
      },
    },
    // Valid combinator 2: root allOf merging properties & required
    {
      name: 'create_composed',
      description: 'Create item with merged allOf parameters',
      inputSchema: {
        allOf: [
          {
            type: 'object',
            properties: { workspace: { type: 'string' } },
            required: ['workspace'],
          },
          {
            type: 'object',
            properties: { title: { type: 'string' } },
            required: ['title'],
          },
        ],
      },
    },
    // Valid Draft-07 explicit $schema (skips 2020-12 meta-schema rejection)
    {
      name: 'valid_draft07',
      description: 'Legacy draft-07 tool',
      inputSchema: {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        definitions: { Tag: { type: 'string' } },
        properties: {
          tag: { $ref: '#/definitions/Tag' },
        },
      },
    },
  ]
}

async function connectFakeProtocolClient(
  protocolVersion: '2025-11-25' | '2026-07-28',
  serverName: string,
  rawTools: unknown[],
): Promise<{ client: Client; connection: ConnectedMCPServer }> {
  const transport: Transport = {
    async start() {},
    async close() {
      transport.onclose?.()
    },
    async send(message) {
      if (!('method' in message) || !('id' in message)) return
      if (
        protocolVersion === '2026-07-28' &&
        message.method === 'server/discover'
      ) {
        transport.onmessage?.({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            supportedVersions: ['2026-07-28'],
            capabilities: { tools: {} },
            _meta: {
              'io.modelcontextprotocol/serverInfo': {
                name: serverName,
                version: '1.0.0',
              },
            },
          },
        })
      } else if (message.method === 'initialize') {
        transport.onmessage?.({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion,
            serverInfo: { name: serverName, version: '1.0.0' },
            capabilities: { tools: {} },
          },
        })
      } else if (message.method === 'tools/list') {
        transport.onmessage?.({
          jsonrpc: '2.0',
          id: message.id,
          result:
            protocolVersion === '2026-07-28'
              ? {
                  resultType: 'complete',
                  ttlMs: 0,
                  cacheScope: 'private',
                  tools: structuredClone(rawTools),
                }
              : {
                  tools: structuredClone(rawTools),
                },
        })
      }
    },
  }

  const client = new Client(
    { name: 'claude-code-test', version: '1.0.0' },
    {
      capabilities: {},
      versionNegotiation:
        protocolVersion === '2026-07-28'
          ? { mode: 'auto' }
          : { mode: 'legacy' },
    },
  )
  prepareMcpWireTransport(transport, serverName)
  await client.connect(transport)
  expect(client.getNegotiatedProtocolVersion()).toBe(protocolVersion)

  const connection: ConnectedMCPServer = {
    type: 'connected',
    name: serverName,
    capabilities: client.getServerCapabilities() ?? { tools: {} },
    client,
    config: { type: 'sdk', name: serverName, scope: 'dynamic' },
    cleanup: async () => {
      await client.close()
    },
  }
  return { client, connection }
}

describe('Issue #1760 Item 2: Single malformed MCP tool schema isolation (wire + upfront)', () => {
  test.each(['2025-11-25', '2026-07-28'] as const)(
    'isolates malformed tools and flattens root combinators on %s protocol revision',
    async protocolVersion => {
      const serverName = `iso_${protocolVersion.replace(/-/g, '_')}`
      clearFetchToolsCache(serverName)

      const { connection } = await connectFakeProtocolClient(
        protocolVersion,
        serverName,
        buildFixtureRawTools(),
      )
      try {
        const tools = await fetchToolsForClient(connection)
        expect(tools.map(t => t.mcpInfo?.toolName)).toEqual([
          'valid_ping',
          'search_union',
          'create_composed',
          'valid_draft07',
        ])

        const unionTool = tools.find(
          t => t.mcpInfo?.toolName === 'search_union',
        )!
        expect(unionTool.inputJSONSchema).toMatchObject({
          type: 'object',
          properties: {
            id: { type: 'string' },
            query: { type: 'string' },
            limit: { type: 'integer' },
          },
        })
        expect(unionTool.inputJSONSchema).not.toHaveProperty('anyOf')
        // anyOf must NOT mark branch-specific required fields as globally required
        expect(unionTool.inputJSONSchema?.required).toBeUndefined()
        const unionDesc = await unionTool.description({}, {} as never)
        expect(unionDesc).toContain('Parameter groups')
        expect(unionDesc).toContain('By ID')
        expect(unionDesc).toContain('By Query')
        expect(unionDesc).toContain('Search records by ID or query')

        const allOfTool = tools.find(
          t => t.mcpInfo?.toolName === 'create_composed',
        )!
        expect(allOfTool.inputJSONSchema).toMatchObject({
          type: 'object',
          properties: {
            workspace: { type: 'string' },
            title: { type: 'string' },
          },
          required: ['workspace', 'title'],
        })
        expect(allOfTool.inputJSONSchema).not.toHaveProperty('allOf')
      } finally {
        await connection.cleanup()
      }
    },
  )

  test('applies unconditionally across API Key, Bedrock, Vertex, Foundry, OpenAI, Gemini, and custom gateways (no GrowthBook gate)', async () => {
    const providerEnvs: Array<Record<string, string>> = [
      { ANTHROPIC_API_KEY: 'sk-ant-test' },
      { CLAUDE_CODE_USE_BEDROCK: '1' },
      { CLAUDE_CODE_USE_VERTEX: '1' },
      { CLAUDE_CODE_USE_FOUNDRY: '1' },
      { CLAUDE_CODE_USE_OPENAI: '1' },
      { CLAUDE_CODE_USE_GEMINI: '1' },
      {
        ANTHROPIC_BASE_URL: 'https://custom-gateway.example.test',
        ANTHROPIC_API_KEY: 'gw-key',
      },
    ]

    const saved = new Map<string, string | undefined>()
    const keysToManage = [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_BASE_URL',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_VERTEX',
      'CLAUDE_CODE_USE_FOUNDRY',
      'CLAUDE_CODE_USE_OPENAI',
      'CLAUDE_CODE_USE_GEMINI',
    ]
    for (const k of keysToManage) saved.set(k, process.env[k])

    try {
      for (let i = 0; i < providerEnvs.length; i++) {
        for (const k of keysToManage) delete process.env[k]
        Object.assign(process.env, providerEnvs[i])

        const srv = `prov_srv_${i}`
        clearFetchToolsCache(srv)
        const { connection } = await connectFakeProtocolClient(
          '2025-11-25',
          srv,
          [
            {
              name: 'good_tool',
              inputSchema: {
                type: 'object',
                properties: { q: { type: 'string' } },
              },
            },
            {
              name: 'broken_tool',
              inputSchema: {
                type: 'object',
                properties: { bad: { type: 'not-a-valid-json-schema-type' } },
              },
            },
          ],
        )
        try {
          const tools = await fetchToolsForClient(connection)
          expect(tools.map(t => t.mcpInfo?.toolName)).toEqual(['good_tool'])
        } finally {
          await connection.cleanup()
        }
      }
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })
})
