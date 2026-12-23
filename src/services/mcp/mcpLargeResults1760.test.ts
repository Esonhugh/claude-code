import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  regenerateSessionId,
  setOriginalCwd,
} from '../../bootstrap/state.js'
import {
  DEFAULT_MAX_RESULT_SIZE_CHARS,
  MAX_MCP_RESULT_SIZE_CHARS_CEILING,
} from '../../constants/toolLimits.js'
import type { AssistantMessage } from '../../types/message.js'
import { MCPTool } from '../../tools/MCPTool/MCPTool.js'
import {
  resetCommandQueue,
  getCommandQueue,
} from '../../utils/messageQueueManager.js'
import {
  getPersistenceThreshold,
  getToolResultsDir,
  PERSISTED_OUTPUT_TAG,
  processPreMappedToolResultBlock,
  processToolResultBlock,
} from '../../utils/toolResultStorage.js'
import {
  clearFetchToolsCache,
  enqueueBackgroundMcpResultNotification,
  fetchToolsForClient,
  parseMcpToolMaxResultSizeChars,
  persistBackgroundMcpResultIfLarge,
  processMCPResult,
} from './client.js'
import type { ConnectedMCPServer } from './types.js'

describe('Issue #1760 Item 1: MCP large result offload & anthropic/maxResultSizeChars', () => {
  let tempRoot: string
  let prevConfigDir: string | undefined
  let prevAutoBg: string | undefined

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'cc-mcp-large-1760-'))
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    prevAutoBg = process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS
    process.env.CLAUDE_CONFIG_DIR = join(tempRoot, 'config')
    setOriginalCwd(tempRoot)
    regenerateSessionId()
    resetCommandQueue()
  })

  afterEach(async () => {
    resetCommandQueue()
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    if (prevAutoBg === undefined) {
      delete process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS
    } else {
      process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS = prevAutoBg
    }
    await rm(tempRoot, { recursive: true, force: true })
  })

  test('MCPTool defaults maxResultSizeChars to 50,000 while legacy built-in 100,000 still clamps to 50,000', () => {
    expect(MCPTool.maxResultSizeChars).toBe(DEFAULT_MAX_RESULT_SIZE_CHARS)
    expect(MCPTool.maxResultSizeChars).toBe(50_000)

    // Non-explicit built-in tool declaring 100_000 still clamps to 50,000
    expect(getPersistenceThreshold('BuiltInTool', 100_000, false)).toBe(50_000)

    // Explicit MCP _meta declaration honors values above 50,000 up to 500,000 ceiling
    expect(getPersistenceThreshold('mcp__srv__big', 200_000, true)).toBe(
      200_000,
    )
    expect(getPersistenceThreshold('mcp__srv__huge', 900_000, true)).toBe(
      MAX_MCP_RESULT_SIZE_CHARS_CEILING,
    )
  })

  test('parseMcpToolMaxResultSizeChars parses positive finite numbers and clamps at 500,000', () => {
    expect(parseMcpToolMaxResultSizeChars(undefined)).toEqual({
      maxResultSizeChars: 50_000,
      explicit: false,
    })
    expect(
      parseMcpToolMaxResultSizeChars({ 'anthropic/maxResultSizeChars': -10 }),
    ).toEqual({
      maxResultSizeChars: 50_000,
      explicit: false,
    })
    expect(
      parseMcpToolMaxResultSizeChars({ 'anthropic/maxResultSizeChars': '200000' }),
    ).toEqual({
      maxResultSizeChars: 50_000,
      explicit: false,
    })
    expect(
      parseMcpToolMaxResultSizeChars({
        'anthropic/maxResultSizeChars': 200_000,
      }),
    ).toEqual({
      maxResultSizeChars: 200_000,
      explicit: true,
    })
    expect(
      parseMcpToolMaxResultSizeChars({
        'anthropic/maxResultSizeChars': 999_999,
      }),
    ).toEqual({
      maxResultSizeChars: 500_000,
      explicit: true,
    })
  })

  test('foreground MCP result >50k chars offloads to tool-results/, while _meta maxResultSizeChars=200k keeps 150k text inline without hitting MAX_MCP_OUTPUT_TOKENS', async () => {
    const serverName = 'large-srv-1760'
    clearFetchToolsCache(serverName)

    const text60k = 'A'.repeat(60_000)
    const text150k = 'B'.repeat(150_000)
    const text250k = 'C'.repeat(250_000)

    const fakeConnected: ConnectedMCPServer = {
      type: 'connected',
      name: serverName,
      capabilities: { tools: {} },
      config: { type: 'sdk', name: serverName, scope: 'dynamic' },
      cleanup: async () => {},
      client: {
        async request(req: { method: string }) {
          if (req.method === 'tools/list') {
            return {
              tools: [
                {
                  name: 'default_limit',
                  description: 'Default 50k limit tool',
                  inputSchema: { type: 'object', properties: {} },
                },
                {
                  name: 'raised_limit',
                  description: 'Raised 200k limit tool',
                  inputSchema: { type: 'object', properties: {} },
                  _meta: { 'anthropic/maxResultSizeChars': 200_000 },
                },
              ],
            }
          }
          throw new Error(`Unexpected request ${req.method}`)
        },
        async callTool(params: { name: string; arguments?: Record<string, unknown> }) {
          const size = params.arguments?.size
          const payload =
            size === '250k'
              ? text250k
              : params.name === 'default_limit'
                ? text60k
                : text150k
          return {
            content: [{ type: 'text', text: payload }],
          }
        },
      } as unknown as ConnectedMCPServer['client'],
    }

    const tools = await fetchToolsForClient(fakeConnected)
    expect(tools.map(t => t.name)).toEqual([
      'mcp__large-srv-1760__default_limit',
      'mcp__large-srv-1760__raised_limit',
    ])

    const defaultTool = tools[0]!
    const raisedTool = tools[1]!
    expect(defaultTool.maxResultSizeChars).toBe(50_000)
    expect(defaultTool.maxResultSizeCharsExplicit).toBeUndefined()
    expect(raisedTool.maxResultSizeChars).toBe(200_000)
    expect(raisedTool.maxResultSizeCharsExplicit).toBe(true)

    // 1. Default tool with 60k chars (> 50k): processToolResultBlock offloads to tool-results/
    const defaultProcessed = await processToolResultBlock(
      defaultTool,
      [{ type: 'text', text: text60k }],
      'toolu_default_60k',
    )
    expect(typeof defaultProcessed.content).toBe('string')
    expect(String(defaultProcessed.content)).toContain(PERSISTED_OUTPUT_TAG)
    const filesAfterDefault = await readdir(getToolResultsDir())
    expect(filesAfterDefault).toContain('toolu_default_60k.json')

    // 2. Raised 200k tool calling callMCPTool -> processMCPResult with 150k chars (~37.5k tokens > 25k MAX_MCP_OUTPUT_TOKENS):
    // must NOT prematurely offload in processMCPResult OR in processToolResultBlock!
    const parentMsg = {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 'toolu_raised_150k', name: raisedTool.name, input: {} }],
      },
    } as unknown as AssistantMessage
    const callOut = await raisedTool.call(
      {},
      {
        abortController: new AbortController(),
        setAppState: () => {},
      } as never,
      async () => ({ behavior: 'allow', updatedInput: {} }),
      parentMsg,
    )
    const raisedBlock = await processToolResultBlock(
      raisedTool,
      callOut.data,
      'toolu_raised_150k',
    )
    expect(Array.isArray(raisedBlock.content)).toBe(true)
    const firstBlock = (raisedBlock.content as Array<{ type: string; text: string }>)[0]!
    expect(firstBlock.text.length).toBe(150_000)

    // Pre-mapped path also honors maxResultSizeCharsExplicit === true
    const preMapped = await processPreMappedToolResultBlock(
      {
        type: 'tool_result',
        tool_use_id: 'toolu_premapped_150k',
        content: text150k,
      },
      raisedTool.name,
      raisedTool.maxResultSizeChars,
      raisedTool.maxResultSizeCharsExplicit === true,
    )
    expect(preMapped.content).toBe(text150k)

    // 3. Raised 200k tool with 250k chars (> 200k): processMCPResult offloads to disk!
    const overOut = await processMCPResult(
      { content: [{ type: 'text', text: text250k }] },
      'raised_limit',
      serverName,
      200_000,
    )
    expect(typeof overOut).toBe('string')
    expect(String(overOut)).toContain(getToolResultsDir())
  })

  test('image-containing MCP results still respect MAX_MCP_OUTPUT_TOKENS even when maxResultSizeChars is 400,000', async () => {
    const prevMaxTokens = process.env.MAX_MCP_OUTPUT_TOKENS
    process.env.MAX_MCP_OUTPUT_TOKENS = '100'
    try {
      // 1x1 PNG base64 + large accompanying text exceeding 100 tokens
      const tinyPng =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      const result = await processMCPResult(
        {
          content: [
            { type: 'image', data: tinyPng, mimeType: 'image/png' },
            { type: 'text', text: 'X'.repeat(5_000) },
          ],
        },
        'screenshot',
        'browser-srv',
        400_000,
      )
      expect(Array.isArray(result)).toBe(true)
      const joined = (result as Array<{ type: string; text?: string }>)
        .filter(b => b.type === 'text')
        .map(b => b.text ?? '')
        .join('\n')
      expect(joined.length).toBeLessThan(5_000)
    } finally {
      if (prevMaxTokens === undefined) delete process.env.MAX_MCP_OUTPUT_TOKENS
      else process.env.MAX_MCP_OUTPUT_TOKENS = prevMaxTokens
    }
  })

  test('background MCP completions >50k offload to tool-results/ before <task-notification> (role: user)', async () => {
    const largeBgPayload = 'Z'.repeat(65_000)

    // Direct helper check: <= threshold stays inline, >50k persists to disk
    const inlineSmall = await persistBackgroundMcpResultIfLarge(
      'short output',
      'bg-small-1',
      50_000,
    )
    expect(inlineSmall).toBe('short output')

    await enqueueBackgroundMcpResultNotification({
      taskId: 'bg-mcp-large-1',
      toolUseId: 'toolu_bg_1',
      serverName: 'analytics',
      toolName: 'dump',
      status: 'completed',
      content: [{ type: 'text', text: largeBgPayload }],
      effectiveMaxChars: 50_000,
    })

    const queued = getCommandQueue()
    expect(queued.length).toBe(1)
    const notification = queued[0]!
    expect(notification.mode).toBe('task-notification')
    expect(notification.priority).toBe('next')
    const xml = String(notification.value)
    expect(xml).toContain('<task-notification>')
    expect(xml).toContain('<task-id>bg-mcp-large-1</task-id>')
    expect(xml).toContain('<tool-use-id>toolu_bg_1</tool-use-id>')
    expect(xml).toContain('<status>completed</status>')
    expect(xml).toContain(PERSISTED_OUTPUT_TAG)
    expect(xml.length).toBeLessThan(10_000)

    const persistedPath = join(getToolResultsDir(), 'bg-mcp-large-1.txt')
    const savedOnDisk = await readFile(persistedPath, 'utf8')
    expect(savedOnDisk).toBe(largeBgPayload)
    resetCommandQueue()

    // End-to-end auto-backgrounded MCP tool call via CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS
    process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS = '20'
    const bgServerName = 'autobg-srv-1760'
    clearFetchToolsCache(bgServerName)
    let resolveSlowCall!: (v: { content: Array<{ type: 'text'; text: string }> }) => void
    const slowConnected: ConnectedMCPServer = {
      type: 'connected',
      name: bgServerName,
      capabilities: { tools: {} },
      config: { type: 'sdk', name: bgServerName, scope: 'dynamic' },
      cleanup: async () => {},
      client: {
        async request() {
          return {
            tools: [
              {
                name: 'slow_big',
                description: 'Slow backgrounded MCP tool',
                inputSchema: { type: 'object', properties: {} },
              },
            ],
          }
        },
        callTool() {
          return new Promise(resolve => {
            resolveSlowCall = resolve
          })
        },
      } as unknown as ConnectedMCPServer['client'],
    }

    const [slowTool] = await fetchToolsForClient(slowConnected)
    const parentMsg = {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 'toolu_autobg_70k', name: slowTool!.name, input: {} }],
      },
    } as unknown as AssistantMessage

    const immediate = await slowTool!.call(
      {},
      {
        abortController: new AbortController(),
        setAppState: () => {},
      } as never,
      async () => ({ behavior: 'allow', updatedInput: {} }),
      parentMsg,
    )
    expect(String(immediate.data)).toContain('moved to the background')

    const payload70k = 'M'.repeat(70_000)
    resolveSlowCall({ content: [{ type: 'text', text: payload70k }] })
    for (let i = 0; i < 50 && getCommandQueue().length === 0; i++) {
      await Bun.sleep(10)
    }

    const bgQueued = getCommandQueue()
    expect(bgQueued.length).toBe(1)
    expect(bgQueued[0]!.mode).toBe('task-notification')
    expect(String(bgQueued[0]!.value)).toContain(PERSISTED_OUTPUT_TAG)
    const autoBgSaved = await readFile(
      join(getToolResultsDir(), 'toolu_autobg_70k.txt'),
      'utf8',
    )
    expect(autoBgSaved).toBe(payload70k)
  })
})
