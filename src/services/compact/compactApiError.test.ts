#!/usr/bin/env bun
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  getCwdState,
  getOriginalCwd,
  setCwdState,
  setOriginalCwd,
} from '../../bootstrap/state.js'
import type { CacheSafeParams } from '../../utils/forkedAgent.js'
import { createFileStateCacheWithSizeLimit } from '../../utils/fileStateCache.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import type {
  AssistantMessage,
  Message,
  SystemCompactBoundaryMessage,
} from '../../types/message.js'
import type { ToolUseContext } from '../../Tool.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'

const PROMPT_TOO_LONG_ERROR_MESSAGE = 'Prompt is too long'
const USAGE_LIMIT_MESSAGE = "You've hit your usage limit"
let streamAssistantMessages: AssistantMessage[] = []
let streamCallCount = 0
let compactClientOptions: Record<string, unknown> | undefined
let compactRequest: Record<string, unknown> | undefined
let hookInstructions: string | undefined
let hookBlockedBy: string | undefined

mock.module('../api/client.js', () => ({
  getAnthropicClient: async (options: Record<string, unknown>) => {
    compactClientOptions = options
    return {
      beta: {
        messages: {
          compact: async (request: Record<string, unknown>) => {
            compactRequest = request
            return {
              item: {
                type: 'compaction',
                id: 'cmp_new',
                encrypted_content: 'new-opaque-state',
              },
              usage: {
                input_tokens: 100,
                output_tokens: 5,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 20,
              },
            }
          },
        },
      },
    }
  },
}))

mock.module('../api/claude.js', () => ({
  getMaxOutputTokensForModel: () => 4096,
  queryModelWithStreaming: () =>
    (async function* () {
      streamCallCount++
      const message = streamAssistantMessages.shift()
      if (!message) {
        throw new Error('test did not configure streamAssistantMessages')
      }
      yield message
    })(),
}))

mock.module('../../utils/forkedAgent.js', () => ({
  runForkedAgent: async () => {
    throw new Error('force direct streaming fallback')
  },
}))

mock.module('../analytics/growthbook.js', () => ({
  getFeatureValue_CACHED_MAY_BE_STALE: (_feature: string, defaultValue: unknown) =>
    defaultValue,
}))

mock.module('../../utils/hooks.js', () => ({
  executePreCompactHooks: async () => ({
    newCustomInstructions: hookInstructions,
    userDisplayMessage: undefined,
    blockedBy: hookBlockedBy,
  }),
  executePostCompactHooks: async () => ({ userDisplayMessage: undefined }),
}))

mock.module('../../utils/sessionStart.js', () => ({
  processSessionStartHooks: async () => [],
}))

mock.module('../../utils/sessionStorage.js', () => ({
  getTranscriptPath: () => '/tmp/compact-test-transcript.jsonl',
  reAppendSessionMetadata: () => {},
}))

mock.module('../../utils/log.js', () => ({
  logError: () => {},
}))

mock.module('../analytics/index.js', () => ({
  logEvent: () => {},
}))

mock.module('../internalLogging.js', () => ({
  logPermissionContextForAnts: () => {},
}))

mock.module('../../utils/sessionActivity.js', () => ({
  isSessionActivityTrackingActive: () => false,
  sendSessionActivitySignal: () => {},
}))

mock.module('../../utils/plans.js', () => ({
  getPlan: () => null,
  getPlanFilePath: () => '/tmp/compact-test-plan.md',
}))

const {
  CompactionBlockedError,
  compactConversation,
  createPostCompactFileAttachments,
} = await import('./compact.js')
const { compactConversationCodexStyle } = await import('./codexCompact.js')

beforeEach(() => {
  streamAssistantMessages = []
  streamCallCount = 0
  compactClientOptions = undefined
  compactRequest = undefined
  hookInstructions = undefined
  hookBlockedBy = undefined
})

function userTextMessage(uuid: string, text: string): Message {
  return {
    type: 'user',
    uuid,
    timestamp: '2026-06-23T00:00:00.000Z',
    message: {
      role: 'user',
      content: text,
    },
  } as Message
}

function assistantTextMessage(uuid: string, id: string, text: string): AssistantMessage {
  return {
    type: 'assistant',
    uuid,
    timestamp: '2026-06-23T00:00:00.000Z',
    message: {
      id,
      role: 'assistant',
      model: 'claude-test',
      content: [{ type: 'text', text }],
      stop_reason: 'stop_sequence',
      stop_sequence: null,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    },
  } as AssistantMessage
}

function assistantApiErrorMessage(text: string): AssistantMessage {
  return {
    ...assistantTextMessage(
      '00000000-0000-4000-8000-0000000000e1',
      'msg_api_error',
      text,
    ),
    isApiErrorMessage: true,
    errorDetails: text,
  } as AssistantMessage
}

function createCompactTestContext(): ToolUseContext {
  const appState = getDefaultAppState()
  return {
    options: {
      commands: [],
      debug: false,
      mainLoopModel: 'claude-sonnet-4-5-20250929',
      tools: [],
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    abortController: new AbortController(),
    readFileState: createFileStateCacheWithSizeLimit(10),
    getAppState: () => appState,
    setAppState: () => {},
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
  } as unknown as ToolUseContext
}

function createCacheSafeParams(
  context: ToolUseContext,
  messages: Message[],
): CacheSafeParams {
  return {
    systemPrompt: [],
    userContext: {},
    systemContext: {},
    toolUseContext: context,
    forkContextMessages: messages,
  } as unknown as CacheSafeParams
}

describe('post-compact instruction restoration', () => {
  test('keeps the canonical auto-memory entrypoint out of the restore quota', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'compact-auto-memory-')))
    const originalCwd = getOriginalCwd()
    const cwd = getCwdState()
    try {
      setOriginalCwd(root)
      setCwdState(root)
      const { getMemoryPath } = await import('../../utils/config.js')
      const source = join(root, 'index.ts')
      writeFileSync(source, 'export const value = 1')
      const attachments = await createPostCompactFileAttachments(
        {
          [getMemoryPath('AutoMem')]: { content: 'auto memory', timestamp: 2 },
          [source]: { content: 'export const value = 1', timestamp: 1 },
        },
        createCompactTestContext(),
        1,
      )
      expect(attachments).toHaveLength(1)
      expect(attachments[0]?.attachment).toMatchObject({
        type: 'file',
        filename: source,
      })
    } finally {
      setOriginalCwd(originalCwd)
      setCwdState(cwd)
      rmSync(root, { recursive: true, force: true })
    }
  })

  test.each([
    'AGENTS.md',
    'CLAUDE.md',
    'CLAUDE.local.md',
    'src/AGENTS.md',
    'src/CLAUDE.md',
    '.claude/rules/project.md',
  ])(
    'keeps %s out of the ordinary file restoration quota',
    async instructionPath => {
      const root = realpathSync(
        mkdtempSync(join(tmpdir(), 'compact-instructions-')),
      )
      const originalCwd = getOriginalCwd()
      const cwd = getCwdState()
      try {
        setOriginalCwd(root)
        setCwdState(root)
        const instructions = join(root, instructionPath)
        const source = join(root, 'index.ts')
        mkdirSync(dirname(instructions), { recursive: true })
        writeFileSync(instructions, 'project instructions')
        writeFileSync(source, 'export const value = 1')
        const attachments = await createPostCompactFileAttachments(
          {
            [instructions]: { content: 'project instructions', timestamp: 2 },
            [source]: { content: 'export const value = 1', timestamp: 1 },
          },
          createCompactTestContext(),
          1,
        )
        expect(attachments).toHaveLength(1)
        expect(attachments[0]?.attachment).toMatchObject({
          type: 'file',
          filename: source,
        })
      } finally {
        setOriginalCwd(originalCwd)
        setCwdState(cwd)
        rmSync(root, { recursive: true, force: true })
      }
    },
  )
})

describe('compactConversation remote compaction lifecycle', () => {
  test('preserves lifecycle output while storing the opaque compaction item', async () => {
    const messages = [
      userTextMessage(
        '00000000-0000-4000-8000-000000000011',
        'compact this conversation remotely',
      ),
    ]
    const context = createCompactTestContext()
    context.readFileState.set('/tmp/read-before-compact.txt', {
      content: 'read content',
      timestamp: 1,
    } as never)

    const result = await compactConversation(
      messages,
      context,
      createCacheSafeParams(context, messages),
      false,
      undefined,
      false,
      undefined,
      async () => ({
        item: {
          type: 'compaction',
          id: 'cmp_1',
          encrypted_content: 'opaque-state',
        },
        usage: {
          input_tokens: 100,
          output_tokens: 5,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 20,
          server_tool_use: {
            web_search_requests: 0,
            web_fetch_requests: 0,
          },
          service_tier: 'standard',
          cache_creation: {
            ephemeral_1h_input_tokens: 0,
            ephemeral_5m_input_tokens: 0,
          },
        } as never,
      }),
    )

    expect(result.boundaryMarker.subtype).toBe('compact_boundary')
    if (result.boundaryMarker.subtype !== 'compact_boundary') return
    expect(result.boundaryMarker.openAICompaction).toEqual({
      type: 'compaction',
      id: 'cmp_1',
      encrypted_content: 'opaque-state',
    })
    // Mods' session.compact needs a row to see; the API drops it (claude.ts).
    expect(result.summaryMessages).toHaveLength(1)
    expect(result.summaryMessages[0]?.isCompactSummary).toBe(true)
    expect(result.postCompactTokenCount).toBe(125)
    expect(result.compactionUsage?.cache_read_input_tokens).toBe(20)
    expect(context.readFileState.size).toBe(0)
  })

  test('uses local summary generation when remote compaction is unsupported', async () => {
    streamAssistantMessages = [
      assistantTextMessage(
        '00000000-0000-4000-8000-000000000012',
        'msg_local_summary',
        '<summary>local fallback summary</summary>',
      ),
    ]
    const messages = [
      userTextMessage(
        '00000000-0000-4000-8000-000000000013',
        'compact with fallback',
      ),
    ]
    const context = createCompactTestContext()

    const result = await compactConversation(
      messages,
      context,
      createCacheSafeParams(context, messages),
      false,
      undefined,
      false,
      undefined,
      async () => undefined,
    )

    expect(streamCallCount).toBe(1)
    expect(JSON.stringify(result.summaryMessages)).toContain(
      'local fallback summary',
    )
  })
})

describe('PreCompact hook block', () => {
  test.each([false, true])(
    'skips compaction with the hook reason (auto=%p)',
    async (isAutoCompact) => {
      hookBlockedBy = '[guard]: not now'
      const messages = [
        userTextMessage('00000000-0000-4000-8000-000000000031', 'compact me'),
      ]
      const context = createCompactTestContext()
      const notifications: Array<{ key: string; color?: string }> = []
      context.addNotification = (notification) => {
        notifications.push(notification as { key: string; color?: string })
      }
      const run = compactConversation(
        messages,
        context,
        createCacheSafeParams(context, messages),
        false,
        undefined,
        isAutoCompact,
      )
      await expect(run).rejects.toBeInstanceOf(CompactionBlockedError)
      await expect(run).rejects.toThrow(
        'Compaction blocked by PreCompact hook: [guard]: not now',
      )
      expect(streamCallCount).toBe(0)
      expect(notifications).toEqual(
        isAutoCompact
          ? []
          : [
              expect.objectContaining({
                key: 'compaction-blocked-by-hook',
                color: 'warning',
              }),
            ],
      )
    },
  )
})

describe('compactConversationCodexStyle OpenAI integration', () => {
  test('appends caller and PreCompact hook instructions once after system blocks', async () => {
    const originalOpenAI = process.env.CLAUDE_CODE_USE_OPENAI
    process.env.CLAUDE_CODE_USE_OPENAI = '1'
    try {
      hookInstructions = 'hook compact marker'
      const messages = [userTextMessage('00000000-0000-4000-8000-000000000022', 'compact me')]
      const context = createCompactTestContext()
      const params = createCacheSafeParams(context, messages)
      params.systemPrompt = asSystemPrompt(['system block one', 'system block two'])
      await compactConversationCodexStyle(
        messages, context, params, false, 'caller compact marker', false,
        { retainedUserMessageTokens: 20_000, keepPostCompactAttachments: false },
      )
      expect(compactRequest?.system).toBe('system block one\n\nsystem block two')
      expect(compactRequest?.instructions).toBe(
        'system block one\n\nsystem block two\n\ncaller compact marker\n\nhook compact marker',
      )
    } finally {
      if (originalOpenAI === undefined) delete process.env.CLAUDE_CODE_USE_OPENAI
      else process.env.CLAUDE_CODE_USE_OPENAI = originalOpenAI
    }
  })

  test('creates a turn scope and continues the previous OpenAI compaction', async () => {
    const originalOpenAI = process.env.CLAUDE_CODE_USE_OPENAI
    process.env.CLAUDE_CODE_USE_OPENAI = '1'
    try {
      const previousCompaction = {
        type: 'compaction' as const,
        id: 'cmp_previous',
        encrypted_content: 'previous-opaque-state',
      }
      const previousBoundary = {
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        isMeta: false,
        timestamp: '2026-06-23T00:00:00.000Z',
        uuid: '00000000-0000-4000-8000-000000000020',
        level: 'info',
        compactMetadata: {
          trigger: 'manual',
          preTokens: 100,
        },
        openAICompaction: previousCompaction,
      } as SystemCompactBoundaryMessage
      const messages: Message[] = [
        previousBoundary,
        {
          ...userTextMessage(
            '00000000-0000-4000-8000-000000000023',
            '[OpenAI remote compaction]',
          ),
          isCompactSummary: true,
        } as Message,
        userTextMessage(
          '00000000-0000-4000-8000-000000000021',
          'continue after compaction',
        ),
      ]
      const context = createCompactTestContext()
      const cacheSafeParams = createCacheSafeParams(context, messages)
      cacheSafeParams.systemPrompt = asSystemPrompt([
        'stable compact system prompt',
        'dynamic compact context',
      ])

      const result = await compactConversationCodexStyle(
        messages,
        context,
        cacheSafeParams,
        false,
        undefined,
        false,
        {
          retainedUserMessageTokens: 20_000,
          keepPostCompactAttachments: false,
        },
      )

      expect(compactClientOptions?.source).toBe('compact')
      expect(compactClientOptions?.openAITurnScope).toBeDefined()
      expect(compactRequest?.openai_compaction).toEqual(previousCompaction)
      expect(compactRequest?.system).toBe(
        'stable compact system prompt\n\ndynamic compact context',
      )
      expect(compactRequest?.instructions).toBe(
        'stable compact system prompt\n\ndynamic compact context',
      )
      expect(compactRequest?.messages).toEqual([
        {
          role: 'user',
          content: 'continue after compaction',
        },
      ])
      expect(result.boundaryMarker.subtype).toBe('compact_boundary')
      if (result.boundaryMarker.subtype !== 'compact_boundary') return
      expect(result.boundaryMarker.openAICompaction).toEqual({
        type: 'compaction',
        id: 'cmp_new',
        encrypted_content: 'new-opaque-state',
      })
      expect(result.boundaryMarker.compactMetadata).toMatchObject({
        mode: 'codex',
        provider: 'openai',
        preCompactTokens: expect.any(Number),
        postCompactTokens: expect.any(Number),
        compactionCallTokens: expect.any(Number),
        compactionResponseId: 'cmp_new',
      })
    } finally {
      if (originalOpenAI === undefined) {
        delete process.env.CLAUDE_CODE_USE_OPENAI
      } else {
        process.env.CLAUDE_CODE_USE_OPENAI = originalOpenAI
      }
    }
  })
})

describe('compactConversation direct streaming fallback API errors', () => {
  test('rejects API error assistant messages without API Error prefix', async () => {
    streamAssistantMessages = [assistantApiErrorMessage(USAGE_LIMIT_MESSAGE)]
    const messages = [
      userTextMessage(
        '00000000-0000-4000-8000-000000000001',
        'summarize this conversation',
      ),
    ]
    const context = createCompactTestContext()

    await expect(
      compactConversation(
        messages,
        context,
        createCacheSafeParams(context, messages),
        false,
      ),
    ).rejects.toThrow(USAGE_LIMIT_MESSAGE)
  })

  test('returns prompt-too-long API errors to the compact retry loop', async () => {
    streamAssistantMessages = [
      assistantApiErrorMessage(
        `${PROMPT_TOO_LONG_ERROR_MESSAGE}: 200 tokens > 100 maximum`,
      ),
      assistantTextMessage(
        '00000000-0000-4000-8000-0000000000e2',
        'msg_summary',
        '<summary>compact summary after retry</summary>',
      ),
    ]
    const messages = [
      userTextMessage('00000000-0000-4000-8000-000000000001', 'old context'),
      assistantTextMessage(
        '00000000-0000-4000-8000-000000000002',
        'msg_old',
        'old answer',
      ),
      userTextMessage('00000000-0000-4000-8000-000000000003', 'new request'),
    ]
    const context = createCompactTestContext()

    const result = await compactConversation(
      messages,
      context,
      createCacheSafeParams(context, messages),
      false,
    )

    expect(streamCallCount).toBe(2)
    expect(JSON.stringify(result.summaryMessages)).toContain(
      'compact summary after retry',
    )
  })

  // Official 2.1.311: no <summary> block → one more request with the nudge appended.
  test('asks once more when the summary reply has no <summary> block', async () => {
    streamAssistantMessages = [
      assistantTextMessage('00000000-0000-4000-8000-0000000000f1', 'msg_plain', 'plain reply'),
      assistantTextMessage('00000000-0000-4000-8000-0000000000f2', 'msg_tagged', '<summary>tagged summary</summary>'),
    ]
    const messages = [userTextMessage('00000000-0000-4000-8000-0000000000f3', 'old context')]
    const context = createCompactTestContext()
    const result = await compactConversation(messages, context, createCacheSafeParams(context, messages), false)
    expect(streamCallCount).toBe(2)
    expect(JSON.stringify(result.summaryMessages)).toContain('tagged summary')
    expect(JSON.stringify(result.summaryMessages)).not.toContain('plain reply')
  })

  test('keeps the first reply when the retry has no <summary> block either', async () => {
    streamAssistantMessages = [
      assistantTextMessage('00000000-0000-4000-8000-0000000000f4', 'msg_plain1', 'first plain'),
      assistantTextMessage('00000000-0000-4000-8000-0000000000f5', 'msg_plain2', 'second plain'),
    ]
    const messages = [userTextMessage('00000000-0000-4000-8000-0000000000f6', 'old context')]
    const context = createCompactTestContext()
    const result = await compactConversation(messages, context, createCacheSafeParams(context, messages), false)
    expect(streamCallCount).toBe(2)
    expect(JSON.stringify(result.summaryMessages)).toContain('first plain')
  })
})

describe('compaction canceled with Esc', () => {
  test('does not report an error notification', async () => {
    streamAssistantMessages = []
    const messages = [
      userTextMessage('00000000-0000-4000-8000-000000000041', 'compact me'),
    ]
    const context = createCompactTestContext()
    const notifications: Array<{ key: string }> = []
    context.addNotification = (notification) => {
      notifications.push(notification as { key: string })
    }
    context.abortController.abort()
    await expect(
      compactConversation(
        messages,
        context,
        createCacheSafeParams(context, messages),
        false,
      ),
    ).rejects.toThrow()
    expect(notifications.map(n => n.key)).not.toContain(
      'error-compacting-conversation',
    )
  })
})

describe('manual compactConversation small-window attachment scaling', () => {
  test('caps restored file attachments using the 100k auto-compact threshold', async () => {
    const prevWindow = process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
    const originalCwd = getOriginalCwd()
    const cwd = getCwdState()
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'compact-budget-')))
    const configModule = await import('../../utils/config.js')
    const tokenEst = await import('../tokenEstimation.js')
    const prevConfig = configModule.getGlobalConfig()
    const { spyOn } = await import('bun:test')
    const globalConfigSpy = spyOn(configModule, 'getGlobalConfig').mockReturnValue({
      ...prevConfig,
      autoCompactEnabled: true,
    })
    const tokenSpy = spyOn(tokenEst, 'countTokensWithAPI').mockResolvedValue(null)
    process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '100000'
    setOriginalCwd(dir)
    setCwdState(dir)
    try {
      const files = Array.from({ length: 5 }, (_, i) => {
        const path = join(dir, `file-${i}.txt`)
        // ~18k chars (~4.5k+ tokens) per file; 5 files exceed the 100k scaled
        // file budget (~18,238 tokens) while fitting the default 50k budget.
        writeFileSync(path, `F${i}:` + 'a'.repeat(18_000))
        return path
      })
      streamAssistantMessages = [
        assistantTextMessage(
          '00000000-0000-4000-8000-000000000051',
          'msg_manual_budget',
          '<summary>manual summary</summary>',
        ),
      ]
      const messages = [
        userTextMessage('00000000-0000-4000-8000-000000000052', 'manual compact'),
      ]
      const context = createCompactTestContext()
      files.forEach((path, i) => {
        context.readFileState.set(path, {
          content: `F${i}:` + 'a'.repeat(18_000),
          timestamp: i + 1,
        } as never)
      })

      const result = await compactConversation(
        messages,
        context,
        createCacheSafeParams(context, messages),
        false,
        undefined,
        false,
      )
      const restoredFiles = result.attachments.filter(
        a => a.attachment.type === 'file',
      )
      expect(restoredFiles.length).toBeGreaterThan(0)
      expect(restoredFiles.length).toBeLessThan(5)
    } finally {
      tokenSpy.mockRestore()
      globalConfigSpy.mockRestore()
      setOriginalCwd(originalCwd)
      setCwdState(cwd)
      if (prevWindow === undefined) {
        delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
      } else {
        process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = prevWindow
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
