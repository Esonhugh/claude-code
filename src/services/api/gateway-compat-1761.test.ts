import { APIError } from '@anthropic-ai/sdk'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import {
  getEventLogger,
  getThinkingClearLatched,
  resetStateForTests,
  setIsInteractive,
  setLastApiCompletionTimestamp,
  setMainLoopModelOverride,
} from '../../bootstrap/state.js'
import { getEmptyToolPermissionContext } from '../../Tool.js'
import type { AssistantMessage, Message } from '../../types/message.js'
import { deserializeMessages } from '../../utils/conversationRecovery.js'
import {
  createUserMessage,
  normalizeMessagesForAPI,
} from '../../utils/messages.js'
import { getMainLoopModel } from '../../utils/model/model.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { sideQuery } from '../../utils/sideQuery.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import * as otelEvents from '../../utils/telemetry/events.js'
import * as vcrModule from '../vcr.js'
import * as claudeModule from './claude.js'
import {
  getStreamIdleWatchdogConfig,
  sanitizeExtraBodyForModel,
} from './claude.js'
import { getAnthropicClient } from './client.js'
import {
  getAssistantMessageFromError,
  getErrorMessageIfRefusal,
} from './errors.js'
import { CannotRetryError, withRetry } from './withRetry.js'

;(globalThis as unknown as { MACRO?: { VERSION: string } }).MACRO ??= {
  VERSION: '9.9.9-test',
}

const ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_MODEL',
  'GEMINI_API_KEY',
  'OPENAI_API_KEY',
  'API_TIMEOUT_MS',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_GEMINI',
  'CLAUDE_CODE_USE_OPENAI',
  'CLAUDE_STREAM_IDLE_TIMEOUT_MS',
  'CLAUDE_ENABLE_STREAM_WATCHDOG',
  'CLAUDE_CODE_EXTRA_BODY',
  'CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK',
] as const

const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]))
const originalFetch = globalThis.fetch

function makeApiError(
  status: number,
  type: string,
  message: string,
  headers?: Record<string, string>,
): APIError {
  return APIError.generate(
    status,
    { type: 'error', error: { type, message } },
    message,
    new Headers(headers),
  )
}

function makeRawAssistantChunk(
  id: string,
  uuid: string,
  content: AssistantMessage['message']['content'],
): AssistantMessage {
  return {
    type: 'assistant',
    uuid: uuid as AssistantMessage['uuid'],
    timestamp: new Date().toISOString(),
    message: {
      id,
      type: 'message',
      role: 'assistant',
      model: 'deepseek-reasoner',
      content,
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 80,
        server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
        service_tier: 'standard',
        cache_creation: {
          ephemeral_1h_input_tokens: 0,
          ephemeral_5m_input_tokens: 0,
        },
      },
    },
  }
}

beforeEach(() => {
  process.env.NODE_ENV = 'test'
  globalThis.fetch = originalFetch
  resetStateForTests()
  setIsInteractive(false)
  for (const k of ENV_KEYS) delete process.env[k]
  resetSettingsCache()
})

afterEach(() => {
  globalThis.fetch = originalFetch
  resetStateForTests()
  resetSettingsCache()
  for (const k of ENV_KEYS) {
    const v = savedEnv[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

describe('Item 3: Stream idle watchdog (<300k & >300k), 5m first-response timeout, and Proxy/WAF/Bedrock 403 (#1761)', () => {
  test('getStreamIdleWatchdogConfig defaults to 300_000ms and honors both <300_000ms and >300_000ms CLAUDE_STREAM_IDLE_TIMEOUT_MS', () => {
    expect(getStreamIdleWatchdogConfig()).toEqual({
      enabled: true,
      idleTimeoutMs: 300_000,
    })

    process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS = '15000'
    expect(getStreamIdleWatchdogConfig()).toEqual({
      enabled: true,
      idleTimeoutMs: 15_000,
    })

    process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS = '600000'
    expect(getStreamIdleWatchdogConfig()).toEqual({
      enabled: true,
      idleTimeoutMs: 600_000,
    })
  })

  test('getAnthropicClient scales SDK timeout when CLAUDE_STREAM_IDLE_TIMEOUT_MS exceeds 600_000ms', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
    process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS = '900000'
    const client = (await getAnthropicClient({
      maxRetries: 0,
      model: 'claude-sonnet-4-6',
      source: 'test_timeout_scale',
    })) as unknown as { timeout: number }
    expect(client.timeout).toBe(900_000)
  })

  test('firstResponseWatchdog aborts hung buffered-header requests on custom gateways with APIConnectionTimeoutError', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-gw'
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:19999'
    process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS = '35'
    process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK = '1'

    globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('The operation was aborted.', 'AbortError')),
          { once: true },
        )
      })) as unknown as typeof globalThis.fetch

    const vcrSpy = spyOn(vcrModule, 'withStreamingVCR').mockImplementation(
      async function* (_messages, f) {
        yield* f()
      },
    )

    try {
      const yielded: Message[] = []
      const stream = claudeModule.queryModelWithStreaming({
        messages: [createUserMessage({ content: 'hello' })],
        systemPrompt: asSystemPrompt(['test']),
        thinkingConfig: { type: 'disabled' },
        tools: [],
        signal: new AbortController().signal,
        options: {
          getToolPermissionContext: async () => getEmptyToolPermissionContext(),
          model: 'claude-sonnet-4-6',
          isNonInteractiveSession: true,
          hasAppendSystemPrompt: false,
          querySource: 'sdk',
          agents: [],
          mcpTools: [],
          maxRetries: 0,
        },
      })
      for await (const ev of stream) {
        if (ev.type === 'assistant' || ev.type === 'system') {
          yielded.push(ev)
        }
      }
      const errAssistant = yielded.find(
        (m): m is AssistantMessage => m.type === 'assistant',
      )
      expect(errAssistant).toBeDefined()
      expect(JSON.stringify(errAssistant!.message.content)).toContain(
        'timed out',
      )
    } finally {
      vcrSpy.mockRestore()
    }
  })

  test('classifies HTML/WAF/proxy 403 as invalid_request without /login and keeps Bedrock 403 model id as model_not_found', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
    setIsInteractive(true)

    // 1) Cloudflare / proxy multi-line HTML 403 -> sanitized single-line invalid_request, no /login
    const html403 = APIError.generate(
      403,
      undefined,
      '<!DOCTYPE html>\n<html>\n<head><title>403 Forbidden - Corporate Firewall</title></head>\n<body>Access Denied</body>\n</html>',
      new Headers({ 'content-type': 'text/html', server: 'cloudflare' }),
    )
    const htmlMsg = getAssistantMessageFromError(html403, 'claude-sonnet-5-5')
    const htmlBlock = htmlMsg.message.content[0]
    const htmlText = htmlBlock?.type === 'text' ? htmlBlock.text : ''
    expect(htmlMsg.error).toBe('invalid_request')
    expect(htmlText).not.toContain('/login')
    expect(htmlText).not.toContain('\n')
    expect(htmlText).toContain('Corporate Firewall')

    // 2) Blocked IP / gateway policy JSON 403 -> invalid_request, no /login
    const ip403 = makeApiError(
      403,
      'permission_error',
      'Access denied: your IP address is blocked by network policy',
    )
    const ipMsg = getAssistantMessageFromError(ip403, 'claude-sonnet-5-5')
    expect(ipMsg.error).toBe('invalid_request')
    expect(JSON.stringify(ipMsg.message.content)).not.toContain('/login')
    expect(JSON.stringify(ipMsg.message.content)).toContain(
      'IP address is blocked',
    )

    // 3) Bedrock 403 "model ID" error MUST NOT be shadowed by generic 401/403
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'
    const bedrock403 = APIError.generate(
      403,
      {
        message:
          "You don't have access to the model with the specified model ID.",
      },
      "403 You don't have access to the model with the specified model ID.",
      new Headers(),
    )
    const bedrockMsg = getAssistantMessageFromError(
      bedrock403,
      'us.anthropic.claude-sonnet-4-6',
    )
    expect(bedrockMsg.error).toBe('model_not_found')
    expect(JSON.stringify(bedrockMsg.message.content)).toContain('/model')
    expect(JSON.stringify(bedrockMsg.message.content)).not.toContain('/login')
    delete process.env.CLAUDE_CODE_USE_BEDROCK

    // 4) Interactive 1P 401 and explicit expired-token 403 still suggest /login
    const auth401 = makeApiError(401, 'authentication_error', 'Session expired')
    expect(
      JSON.stringify(
        getAssistantMessageFromError(auth401, 'claude-sonnet-5-5').message
          .content,
      ),
    ).toContain('Please run /login')

    const token403 = makeApiError(
      403,
      'permission_error',
      'OAuth token expired; please sign in again',
    )
    expect(
      JSON.stringify(
        getAssistantMessageFromError(token403, 'claude-sonnet-5-5').message
          .content,
      ),
    ).toContain('Please run /login')
  })
})

describe('Item 2: Non-Claude / Custom gateway --resume thinking retention & CLAUDE_CODE_EXTRA_BODY (#1761)', () => {
  test('preserves historical empty-message.id and signatureless thinking blocks on --resume across tool turns', () => {
    const rawTranscript: Message[] = [
      createUserMessage({ content: 'Inspect repo' }),
      makeRawAssistantChunk('', '11111111-1111-4111-8111-111111111111', [
        { type: 'thinking', thinking: 'First turn reasoning', signature: '' },
      ]),
      makeRawAssistantChunk('', '22222222-2222-4222-8222-222222222222', [
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'Bash',
          input: { command: 'ls' },
        },
      ]),
      createUserMessage({
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'README.md' },
        ],
      }),
      makeRawAssistantChunk('', '33333333-3333-4333-8333-333333333333', [
        { type: 'thinking', thinking: 'Second turn reasoning', signature: '' },
      ]),
      makeRawAssistantChunk('', '44444444-4444-4444-8444-444444444444', [
        { type: 'text', text: 'Found README.md.' },
      ]),
      createUserMessage({ content: 'Follow-up after --resume' }),
    ]

    const resumed = deserializeMessages(rawTranscript)
    const normalized = normalizeMessagesForAPI(resumed)

    const assistantTurns = normalized.filter(
      (m): m is AssistantMessage =>
        m.type === 'assistant' && m.message.model === 'deepseek-reasoner',
    )
    expect(assistantTurns).toHaveLength(2)
    expect(assistantTurns[0]!.message.content.map(b => b.type)).toEqual([
      'thinking',
      'tool_use',
    ])
    expect(assistantTurns[1]!.message.content.map(b => b.type)).toEqual([
      'thinking',
      'text',
    ])
  })

  test('does not latch thinkingClearLatched (>1h idle) on custom ANTHROPIC_BASE_URL gateways and synthesizes fallback message.id', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-gw'
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:19999'
    // Simulate >2 hours idle before --resume turn
    setLastApiCompletionTimestamp(Date.now() - 2 * 60 * 60 * 1000)

    const capturedBodies: Array<Record<string, unknown>> = []
    const ssePayload = [
      'event: message_start',
      'data: {"type":"message_start","message":{"id":"","type":"message","role":"assistant","model":"deepseek-reasoner","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":20,"output_tokens":0}}}',
      '',
      'event: content_block_start',
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"Gateway single-chunk reasoning","signature":""}}',
      '',
      'event: content_block_stop',
      'data: {"type":"content_block_stop","index":0}',
      '',
      'event: content_block_start',
      'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}',
      '',
      'event: content_block_delta',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Done."}}',
      '',
      'event: content_block_stop',
      'data: {"type":"content_block_stop","index":1}',
      '',
      'event: message_delta',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":12}}',
      '',
      'event: message_stop',
      'data: {"type":"message_stop"}',
      '',
    ].join('\n')

    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      if (typeof init?.body === 'string') {
        capturedBodies.push(JSON.parse(init.body) as Record<string, unknown>)
      }
      return new Response(ssePayload, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as unknown as typeof globalThis.fetch

    const vcrSpy = spyOn(vcrModule, 'withStreamingVCR').mockImplementation(
      async function* (_messages, f) {
        yield* f()
      },
    )

    try {
      const assistants: AssistantMessage[] = []
      const stream = claudeModule.queryModelWithStreaming({
        messages: [createUserMessage({ content: 'resume turn' })],
        systemPrompt: asSystemPrompt(['test']),
        thinkingConfig: { type: 'adaptive' },
        tools: [],
        signal: new AbortController().signal,
        options: {
          getToolPermissionContext: async () => getEmptyToolPermissionContext(),
          model: 'claude-sonnet-4-6',
          isNonInteractiveSession: true,
          hasAppendSystemPrompt: false,
          querySource: 'repl_main_thread',
          agents: [],
          mcpTools: [],
        },
      })
      for await (const ev of stream) {
        if (ev.type === 'assistant') assistants.push(ev)
      }

      // Custom gateway must NOT latch thinkingClearLatched even after >1h idle
      expect(getThinkingClearLatched()).not.toBe(true)
      const cm = capturedBodies[0]?.context_management as
        | { edits?: Array<{ keep?: unknown }> }
        | undefined
      if (cm?.edits?.length) {
        expect(cm.edits[0]?.keep).toBe('all')
      }

      // Empty message.id synthesized to stable msg_<uuid> across blocks in the turn,
      // and single-chunk content_block_start thinking text preserved!
      expect(assistants).toHaveLength(2)
      expect(assistants[0]!.message.id).toMatch(/^msg_/)
      expect(assistants[1]!.message.id).toBe(assistants[0]!.message.id)
      expect(assistants[0]!.message.content[0]).toMatchObject({
        type: 'thinking',
        thinking: 'Gateway single-chunk reasoning',
      })
    } finally {
      vcrSpy.mockRestore()
    }
  })

  test('CLAUDE_CODE_EXTRA_BODY disabling thinking omits context_management and protects sub-calls', async () => {
    // 1) Permissive Claude model: forcesThinkingOff = true -> context_management omitted on wire
    const permissive = sanitizeExtraBodyForModel(
      { thinking: { type: 'disabled' }, top_p: 0.9 },
      { model: 'claude-opus-4-7', querySource: 'repl_main_thread' },
    )
    expect(permissive.forcesThinkingOff).toBe(true)
    expect(permissive.extraThinkingOverride).toEqual({ type: 'disabled' })
    expect(permissive.sanitizedExtraBody).toEqual({ top_p: 0.9 })

    // Verify actual outgoing request body omits context_management when CLAUDE_CODE_EXTRA_BODY disables thinking
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
    process.env.CLAUDE_CODE_EXTRA_BODY = '{"thinking":{"type":"disabled"}}'
    let wireBody: Record<string, unknown> | undefined
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      if (typeof init?.body === 'string') {
        wireBody = JSON.parse(init.body) as Record<string, unknown>
      }
      return new Response(
        [
          'event: message_start',
          'data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-4-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":10,"output_tokens":0}}}',
          '',
          'event: content_block_start',
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
          '',
          'event: content_block_delta',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}',
          '',
          'event: content_block_stop',
          'data: {"type":"content_block_stop","index":0}',
          '',
          'event: message_delta',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":2}}',
          '',
          'event: message_stop',
          'data: {"type":"message_stop"}',
          '',
        ].join('\n'),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    }) as unknown as typeof globalThis.fetch

    const vcrSpy = spyOn(vcrModule, 'withStreamingVCR').mockImplementation(
      async function* (_messages, f) {
        yield* f()
      },
    )
    try {
      for await (const _ of claudeModule.queryModelWithStreaming({
        messages: [createUserMessage({ content: 'ping' })],
        systemPrompt: asSystemPrompt(['test']),
        thinkingConfig: { type: 'adaptive' },
        tools: [],
        signal: new AbortController().signal,
        options: {
          getToolPermissionContext: async () => getEmptyToolPermissionContext(),
          model: 'claude-sonnet-4-6',
          isNonInteractiveSession: true,
          hasAppendSystemPrompt: false,
          querySource: 'repl_main_thread',
          agents: [],
          mcpTools: [],
        },
      })) {
        // drain
      }
      expect(wireBody?.thinking).toEqual({ type: 'disabled' })
      expect(wireBody?.context_management).toBeUndefined()
    } finally {
      vcrSpy.mockRestore()
    }

    // 2) Non-Claude model behind custom gateway omits `thinking` altogether
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:19999'
    const nonClaude = sanitizeExtraBodyForModel(
      { thinking: { type: 'disabled' } },
      { model: 'deepseek-reasoner', querySource: 'repl_main_thread' },
    )
    expect(nonClaude.forcesThinkingOff).toBe(true)
    expect(nonClaude.extraThinkingOverride).toBeUndefined()
    expect(nonClaude.sanitizedExtraBody).toEqual({})

    // And sideQuery(..., { thinking: false }) omits `thinking` on non-Claude custom gateway models
    let sideQueryBody: Record<string, unknown> | undefined
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      if (typeof init?.body === 'string') {
        sideQueryBody = JSON.parse(init.body) as Record<string, unknown>
      }
      return new Response(
        JSON.stringify({
          id: 'msg_side',
          type: 'message',
          role: 'assistant',
          model: 'deepseek-reasoner',
          content: [{ type: 'text', text: 'summary' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 4 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as unknown as typeof globalThis.fetch

    await sideQuery({
      model: 'deepseek-reasoner',
      messages: [{ role: 'user', content: 'summarize' }],
      thinking: false,
      querySource: 'web_fetch_apply',
      maxRetries: 0,
    })
    expect(sideQueryBody?.thinking).toBeUndefined()

    // 3) rejectsDisabled / alwaysOnAdaptive models ignore disabled override
    const rejectsDisabled = sanitizeExtraBodyForModel(
      { thinking: { type: 'disabled' } },
      { model: 'claude-haiku-5-5', querySource: 'hook_prompt' },
    )
    expect(rejectsDisabled.forcesThinkingOff).toBe(false)
    expect(rejectsDisabled.extraThinkingOverride).toBeUndefined()

    // 4) Protected sub-calls strip enabled/adaptive thinking overrides
    for (const ctx of [
      { model: 'claude-haiku-4-5-20251001', querySource: 'hook_prompt' },
      { model: 'claude-haiku-4-5-20251001', querySource: 'web_fetch_apply' },
      { model: 'claude-haiku-4-5-20251001', querySource: 'verify_api_key' },
      {
        model: 'claude-sonnet-4-6',
        querySource: 'repl_main_thread',
        mechanical: true,
      },
      {
        model: 'claude-sonnet-4-6',
        querySource: 'repl_main_thread',
        toolChoice: { type: 'tool', name: 'StructuredOutput' },
      },
    ]) {
      const sub = sanitizeExtraBodyForModel(
        { thinking: { type: 'enabled', budget_tokens: 4096 } },
        ctx,
      )
      expect(sub.sanitizedExtraBody).toEqual({})
      expect(sub.extraThinkingOverride).toBeUndefined()
    }
  })
})

describe('Item 4 & Redlines: api_request retry cost_usd / request_status & no custom gateway model fallback (#1761)', () => {
  test('logs separate retried/success/error api_request events without double-counting cut cost_usd, while remaining a passive no-op when OTEL is disabled', async () => {
    // Default state: no OTel event logger initialized -> strictly null / passive
    expect(getEventLogger()).toBeNull()

    process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
    const loggedApiRequests: Array<Record<string, string | undefined>> = []
    const otelSpy = spyOn(otelEvents, 'logOTelEvent').mockImplementation(
      async (name, attrs = {}) => {
        if (name === 'api_request') {
          loggedApiRequests.push(attrs)
        }
      },
    )
    const vcrSpy = spyOn(vcrModule, 'withStreamingVCR').mockImplementation(
      async function* (_messages, f) {
        yield* f()
      },
    )

    try {
      // Scenario A: Cut streaming attempt (streams partial text, then drops before message_delta)
      // -> falls back to non-streaming response.
      // Cut attempt must log `retried` with its own cut cost_usd; fallback attempt must reset costUSD = 0
      // and log `success` with ONLY the fallback response's cost_usd (never cutCost + fallbackCost!).
      let callCount = 0
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        callCount++
        const body =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as { stream?: boolean })
            : {}
        if (callCount === 1 && body.stream === true) {
          const encoder = new TextEncoder()
          const cutStream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  [
                    'event: message_start',
                    'data: {"type":"message_start","message":{"id":"msg_cut","type":"message","role":"assistant","model":"claude-sonnet-4-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1000,"output_tokens":0}}}',
                    '',
                    'event: content_block_start',
                    'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
                    '',
                    'event: content_block_delta',
                    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Partial output before proxy cut"}}',
                    '',
                    '',
                  ].join('\n'),
                ),
              )
              // End stream without content_block_stop / message_delta -> triggers cut billing + non-streaming fallback
              controller.close()
            },
          })
          return new Response(cutStream, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          })
        }
        return new Response(
          JSON.stringify({
            id: 'msg_fallback_ok',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-4-6',
            content: [{ type: 'text', text: 'Recovered reply' }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: {
              input_tokens: 1000,
              output_tokens: 100,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }) as unknown as typeof globalThis.fetch

      for await (const _ of claudeModule.queryModelWithStreaming({
        messages: [createUserMessage({ content: 'cut then fallback' })],
        systemPrompt: asSystemPrompt(['test']),
        thinkingConfig: { type: 'disabled' },
        tools: [],
        signal: new AbortController().signal,
        options: {
          getToolPermissionContext: async () => getEmptyToolPermissionContext(),
          model: 'claude-sonnet-4-6',
          isNonInteractiveSession: true,
          hasAppendSystemPrompt: false,
          querySource: 'sdk',
          agents: [],
          mcpTools: [],
          maxRetries: 0,
        },
      })) {
        // drain
      }
      // Allow logAPISuccessAndDuration microtask (.then) to flush
      await new Promise(resolve => setTimeout(resolve, 10))

      expect(loggedApiRequests).toHaveLength(2)
      expect(loggedApiRequests[0]?.request_status).toBe('retried')
      expect(loggedApiRequests[1]?.request_status).toBe('success')

      const cutCost = Number(loggedApiRequests[0]?.cost_usd)
      const fallbackCost = Number(loggedApiRequests[1]?.cost_usd)
      // claude-sonnet-4-6: $3/MTok input, $15/MTok output -> 1000 in + 100 out = 0.003 + 0.0015 = 0.0045
      expect(cutCost).toBeGreaterThan(0.003)
      expect(fallbackCost).toBeCloseTo(0.0045, 6)

      // Scenario B: Terminal pre-stream HTTP 400 failure logs `request_status: 'error'` with `cost_usd: '0'`
      loggedApiRequests.length = 0
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            type: 'error',
            error: { type: 'invalid_request_error', message: 'bad param' },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof globalThis.fetch

      for await (const _ of claudeModule.queryModelWithStreaming({
        messages: [createUserMessage({ content: 'bad request' })],
        systemPrompt: asSystemPrompt(['test']),
        thinkingConfig: { type: 'disabled' },
        tools: [],
        signal: new AbortController().signal,
        options: {
          getToolPermissionContext: async () => getEmptyToolPermissionContext(),
          model: 'claude-sonnet-4-6',
          isNonInteractiveSession: true,
          hasAppendSystemPrompt: false,
          querySource: 'sdk',
          agents: [],
          mcpTools: [],
          maxRetries: 0,
        },
      })) {
        // drain
      }

      expect(loggedApiRequests).toHaveLength(1)
      expect(loggedApiRequests[0]?.request_status).toBe('error')
      expect(loggedApiRequests[0]?.cost_usd).toBe('0')
    } finally {
      vcrSpy.mockRestore()
      otelSpy.mockRestore()
    }
  })

  test('passes custom ANTHROPIC_BASE_URL 400/404/422 model-not-found errors through directly without automatic fallback to older opus/sonnet generations', async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://gateway.internal.example/v1'
    process.env.ANTHROPIC_AUTH_TOKEN = 'gw-token'
    setMainLoopModelOverride('opus')
    const initialOpus = getMainLoopModel()

    for (const status of [400, 404, 422]) {
      const gen = withRetry(
        async () => ({}) as never,
        async () => {
          throw makeApiError(
            status,
            status === 404 ? 'not_found_error' : 'invalid_request_error',
            `model not found: ${initialOpus}`,
          )
        },
        {
          model: initialOpus,
          thinkingConfig: { type: 'adaptive' },
          querySource: 'repl_main_thread',
          maxRetries: 0,
        },
      )
      let caught: unknown
      try {
        let s = await gen.next()
        while (!s.done) s = await gen.next()
      } catch (e) {
        caught = e
      }
      expect(caught).toBeInstanceOf(CannotRetryError)
      expect(getMainLoopModel()).toBe(initialOpus)
    }

    // stop_reason: "refusal" also never switches models
    const refusalMsg = getErrorMessageIfRefusal(
      'refusal',
      initialOpus,
      'msg_123',
      null,
      'req_123',
    )
    expect(refusalMsg).toBeDefined()
    expect(getMainLoopModel()).toBe(initialOpus)
  })

  test('preserves custom Authorization, isolates ANTHROPIC_AUTH_TOKEN from OpenAI, and appends /v1/messages to ANTHROPIC_BASE_URL', async () => {
    const seenUrls: string[] = []
    const seenAuths: Array<string | null> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrls.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      seenAuths.push(new Headers(init?.headers).get('authorization'))
      return new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'neo/deepseek-flash',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof globalThis.fetch

    // 1) Anthropic mode appends /v1/messages to ANTHROPIC_BASE_URL and respects custom Authorization
    process.env.ANTHROPIC_BASE_URL = 'https://gateway.example.com'
    process.env.ANTHROPIC_AUTH_TOKEN = 'env-auth-token'
    process.env.ANTHROPIC_CUSTOM_HEADERS = 'Authorization: Bearer custom-tok'
    const anthropicClient = await getAnthropicClient({
      maxRetries: 0,
      model: 'neo/deepseek-flash',
      source: 'test_norm',
    })
    await anthropicClient.beta.messages.create({
      model: 'neo/deepseek-flash',
      max_tokens: 16,
      stream: false,
      messages: [{ role: 'user', content: 'hi' }],
    })
    expect(seenUrls[0]).toBe('https://gateway.example.com/v1/messages?beta=true')
    expect(seenAuths[0]).toBe('Bearer custom-tok')

    // 2) OpenAI mode does not inherit ANTHROPIC_AUTH_TOKEN in defaultHeaders
    delete process.env.ANTHROPIC_CUSTOM_HEADERS
    process.env.CLAUDE_CODE_USE_OPENAI = '1'
    process.env.OPENAI_API_KEY = 'openai-only-key'
    const authMod = await import('../../utils/auth.js')
    authMod.getOpenAIAuthInfo.cache.clear?.()
    authMod.getOpenAIApiKey.cache.clear?.()
    try {
      const openaiClient = (await getAnthropicClient({
        maxRetries: 0,
        model: 'gpt-5',
        source: 'test_openai_isolation',
      })) as unknown as { _options?: { defaultHeaders?: Record<string, string> } }
      seenAuths.length = 0
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        seenAuths.push(new Headers(init?.headers).get('authorization'))
        return new Response(
          JSON.stringify({
            id: 'resp_1',
            object: 'response',
            status: 'completed',
            model: 'gpt-5',
            output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }) as typeof globalThis.fetch
      await (openaiClient as any).beta.messages.create({
        model: 'gpt-5',
        max_tokens: 16,
        stream: false,
        messages: [{ role: 'user', content: 'hi' }],
      })
      expect(seenAuths[0]).toBe('Bearer openai-only-key')
    } finally {
      authMod.getOpenAIAuthInfo.cache.clear?.()
      authMod.getOpenAIApiKey.cache.clear?.()
    }
  })
})
