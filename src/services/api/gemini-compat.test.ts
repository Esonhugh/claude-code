import { afterEach, describe, expect, test } from 'bun:test'
import {
  analyzeGeminiWireRequest,
  anthropicMessagesToGeminiContents,
  anthropicToolChoiceToGeminiToolConfig,
  anthropicToolsToGeminiTools,
  buildGeminiResponseFormatConfig,
  buildGeminiThinkingConfig,
  clearGeminiExplicitCacheForTesting,
  createGeminiCompatClient,
  geminiUsageToAnthropicUsage,
  getGeminiApiBaseURL,
  normalizeGeminiBaseURL,
  normalizeGeminiModelId,
  sanitizeSchemaForGemini,
  serializeGeminiSystemInstruction,
} from './gemini-compat.js'
import { DEFERRED_TOOL_PLACEHOLDER_NAME } from '../../tools/ToolSearchTool/constants.js'
import { modelSupportsStructuredOutputs } from '../../utils/betas.js'
import { HttpResponseError } from '../../utils/errors.js'
import { stripSignatureBlocks } from '../../utils/messages.js'
import { isGeminiAlwaysOnThinkingModel } from '../../utils/thinking.js'

const savedEnv = {
  CLAUDE_CODE_USE_GEMINI: process.env.CLAUDE_CODE_USE_GEMINI,
  CLAUDE_CODE_GEMINI_EXPLICIT_CACHE:
    process.env.CLAUDE_CODE_GEMINI_EXPLICIT_CACHE,
  CLAUDE_CODE_GEMINI_CACHE_TTL: process.env.CLAUDE_CODE_GEMINI_CACHE_TTL,
  GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
}

afterEach(() => {
  clearGeminiExplicitCacheForTesting()
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
})

describe('Gemini URL and model normalization', () => {
  test('defaults to official Google Gemini API and appends /v1beta', () => {
    delete process.env.GEMINI_BASE_URL
    expect(normalizeGeminiBaseURL(undefined)).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    )
    expect(getGeminiApiBaseURL(undefined)).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    )
  })

  test('preserves explicit version path and strips trailing slashes', () => {
    expect(
      getGeminiApiBaseURL('https://generativelanguage.googleapis.com/v1beta/'),
    ).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(getGeminiApiBaseURL('https://proxy.example.com/gemini/v1/')).toBe(
      'https://proxy.example.com/gemini/v1',
    )
    expect(getGeminiApiBaseURL('https://proxy.example.com/gemini/')).toBe(
      'https://proxy.example.com/gemini/v1beta',
    )
  })

  test('strips models/ prefix and [1m] suffix from model IDs', () => {
    expect(normalizeGeminiModelId('models/gemini-4-carbon')).toBe(
      'gemini-4-carbon',
    )
    expect(normalizeGeminiModelId('gemini-2.5-pro[1m]')).toBe('gemini-2.5-pro')
  })
})

describe('Gemini JSON Schema sanitization', () => {
  test('resolves $ref, merges allOf, unwraps nullable anyOf, and strips unsupported keywords', () => {
    const input = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      $defs: {
        Tag: {
          type: 'string',
          minLength: 1,
        },
      },
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', default: 'anon' },
        tag: { $ref: '#/$defs/Tag' },
        maybeCount: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
        unionType: { type: ['string', 'null'] },
        mode: { const: 'fast' },
        merged: {
          allOf: [
            { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
            { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
          ],
        },
        untypedArray: { type: 'array' },
      },
      required: ['name', 'nonExistent'],
    }

    const sanitized = sanitizeSchemaForGemini(input)
    expect(sanitized.$schema).toBeUndefined()
    expect(sanitized.$defs).toBeUndefined()
    expect(sanitized.additionalProperties).toBeUndefined()
    expect(sanitized.required).toEqual(['name'])

    const props = sanitized.properties as Record<string, Record<string, unknown>>
    expect(props.name).toEqual({ type: 'string' })
    expect(props.tag).toEqual({ type: 'string', minLength: 1 })
    expect(props.maybeCount).toEqual({ type: 'integer', nullable: true })
    expect(props.unionType).toEqual({ type: 'string', nullable: true })
    expect(props.mode).toEqual({ type: 'string', enum: ['fast'] })
    expect(props.merged).toEqual({
      type: 'object',
      properties: {
        a: { type: 'string' },
        b: { type: 'number' },
      },
      required: ['a', 'b'],
    })
    expect(props.untypedArray).toEqual({
      type: 'array',
      items: { type: 'string' },
    })
  })

  test('strips empty strings from enum and const to satisfy Gemini OpenAPI schema validation', () => {
    const sanitized = sanitizeSchemaForGemini({
      type: 'object',
      properties: {
        isolation: { type: 'string', enum: ['', 'worktree', 'worktree'] },
        onlyEmpty: { type: 'string', enum: [''] },
        emptyConst: { const: '' },
      },
    })
    const props = sanitized.properties as Record<string, Record<string, unknown>>
    expect(props.isolation).toEqual({ type: 'string', enum: ['worktree'] })
    expect(props.onlyEmpty).toEqual({ type: 'string' })
    expect(props.emptyConst).toEqual({ type: 'string' })
  })
})

describe('Gemini system instruction, messages, tools, and thought signatures', () => {
  test('strips x-anthropic-billing-header from system instruction', () => {
    const sys = serializeGeminiSystemInstruction([
      {
        type: 'text',
        text: 'x-anthropic-billing-header: cc_version=2.1; cch=abc123',
      },
      { type: 'text', text: 'You are Claude Code.' },
      { type: 'text', text: 'Be concise.' },
    ])
    expect(sys).toEqual({
      parts: [{ text: 'You are Claude Code.\n\nBe concise.' }],
    })
  })

  test('converts messages, merges adjacent same-role turns, preserves thought signatures, and maps tool_result with image parts', () => {
    const contents = anthropicMessagesToGeminiContents([
      { role: 'user', content: 'First prompt' },
      { role: 'user', content: 'Follow-up detail' },
      {
        role: 'assistant',
        content: [
          {
            type: 'thinking',
            thinking: 'Let me inspect the file.',
            signature: 'sig-thought-1',
            geminiThought: true,
          },
          {
            type: 'tool_use',
            id: 'call_real_1',
            name: 'Read',
            input: { file_path: '/tmp/a.png' },
            geminiThoughtSignature: 'sig-fc-1',
          },
          {
            type: 'tool_use',
            id: 'gemini_fc_1_0',
            name: 'Bash',
            input: { command: 'ls' },
          },
        ] as any,
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_real_1',
            content: [
              { type: 'text', text: 'Image loaded' },
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: 'image/png',
                  data: 'iVBORw0KGgo=',
                },
              },
            ],
          },
          {
            type: 'tool_result',
            tool_use_id: 'gemini_fc_1_0',
            is_error: true,
            content: 'Permission denied',
          },
        ],
      },
    ])

    // Adjacent user messages merged into 1 turn
    expect(contents).toHaveLength(3)
    expect(contents[0]!.role).toBe('user')
    expect(contents[0]!.parts).toEqual([
      { text: 'First prompt' },
      { text: 'Follow-up detail' },
    ])

    // Assistant turn becomes model with thought + functionCalls + preserved signatures
    expect(contents[1]!.role).toBe('model')
    expect(contents[1]!.parts).toEqual([
      {
        thought: true,
        text: 'Let me inspect the file.',
        thoughtSignature: 'sig-thought-1',
      },
      {
        functionCall: {
          id: 'call_real_1',
          name: 'Read',
          args: { file_path: '/tmp/a.png' },
        },
        thoughtSignature: 'sig-fc-1',
      },
      {
        functionCall: {
          // Synthetic gemini_fc_* IDs are omitted on wire
          name: 'Bash',
          args: { command: 'ls' },
        },
      },
    ])

    // Tool results map back to exact function names and preserve multimodal parts
    expect(contents[2]!.role).toBe('user')
    expect(contents[2]!.parts).toEqual([
      {
        functionResponse: {
          id: 'call_real_1',
          name: 'Read',
          response: { output: 'Image loaded' },
          parts: [
            {
              inlineData: {
                mimeType: 'image/png',
                data: 'iVBORw0KGgo=',
              },
            },
          ],
        },
      },
      {
        functionResponse: {
          name: 'Bash',
          response: { error: 'Permission denied' },
        },
      },
    ])
  })

  test('converts tools, filters deferred placeholder, and maps web_search to googleSearch', () => {
    const { tools, hasFunctions } = anthropicToolsToGeminiTools([
      {
        name: 'Read',
        description: 'Read a file',
        input_schema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
          additionalProperties: false,
        },
      },
      {
        name: DEFERRED_TOOL_PLACEHOLDER_NAME,
        description: 'placeholder',
        input_schema: { type: 'object', properties: {} },
      },
      {
        type: 'web_search_20250305',
        name: 'web_search',
      },
    ])

    expect(hasFunctions).toBe(true)
    expect(tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'Read',
            description: 'Read a file',
            parameters: {
              type: 'object',
              properties: { path: { type: 'string' } },
              required: ['path'],
            },
          },
        ],
      },
      { googleSearch: {} },
    ])

    expect(
      anthropicToolChoiceToGeminiToolConfig({ type: 'any' }, true),
    ).toEqual({
      functionCallingConfig: { mode: 'ANY' },
    })
    expect(
      anthropicToolChoiceToGeminiToolConfig(
        { type: 'tool', name: 'Read' },
        true,
      ),
    ).toEqual({
      functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['Read'] },
    })
  })
})

describe('Gemini thinking config and caching usage accounting', () => {
  test('uses thinkingLevel on Gemini 3/4, thinkingBudget on Gemini 2.5, and omits on Gemini 2.0', () => {
    expect(
      buildGeminiThinkingConfig(
        'gemini-4-carbon',
        { type: 'adaptive' },
        'high',
      ),
    ).toEqual({
      includeThoughts: true,
      thinkingLevel: 'HIGH',
    })

    expect(
      buildGeminiThinkingConfig(
        'gemini-3-flash-preview',
        { type: 'enabled', budget_tokens: 2048 },
        'minimal',
      ),
    ).toEqual({
      includeThoughts: true,
      thinkingLevel: 'MINIMAL',
    })

    expect(
      buildGeminiThinkingConfig(
        'gemini-3.8-flash',
        { type: 'enabled', budget_tokens: 2048 },
        'minimal',
      ),
    ).toEqual({
      includeThoughts: true,
      thinkingLevel: 'LOW',
    })

    expect(
      buildGeminiThinkingConfig(
        'gemini-2.5-pro',
        { type: 'enabled', budget_tokens: 8192 },
        undefined,
      ),
    ).toEqual({
      includeThoughts: true,
      thinkingBudget: 8192,
    })

    expect(
      buildGeminiThinkingConfig(
        'gemini-2.0-flash',
        { type: 'adaptive' },
        'high',
      ),
    ).toBeUndefined()
  })

  test('maps cachedContentTokenCount and thoughtsTokenCount to Anthropic usage without double counting', () => {
    const usage = geminiUsageToAnthropicUsage({
      promptTokenCount: 10000,
      cachedContentTokenCount: 8000,
      candidatesTokenCount: 300,
      thoughtsTokenCount: 200,
    })
    expect(usage).toMatchObject({
      input_tokens: 2000,
      output_tokens: 500,
      cache_read_input_tokens: 8000,
      cache_creation_input_tokens: 0,
    })
  })

  test('tracks append-only wire prefix stability across turns', () => {
    const req1 = {
      systemInstruction: { parts: [{ text: 'System' }] },
      tools: [{ functionDeclarations: [{ name: 'Read' }] }],
      contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
    }
    const req2 = {
      ...req1,
      contents: [
        ...req1.contents,
        { role: 'model', parts: [{ text: 'Hello' }] },
        { role: 'user', parts: [{ text: 'Next' }] },
      ],
    }
    const first = analyzeGeminiWireRequest(req1, undefined)
    const second = analyzeGeminiWireRequest(req2, first)
    expect(second.systemHash).toBe(first.systemHash)
    expect(second.toolsHash).toBe(first.toolsHash)
    expect(second.contentsAppendOnly).toBe(true)
    expect(second.contentsCommonPrefixItems).toBe(1)
  })
})

function makeSSEResponse(chunks: unknown[]): Response {
  const payload = chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('')
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

describe('createGeminiCompatClient streaming, grounding, caching, and error handling', () => {
  test('streams thoughts, signatures, text, function calls, grounding, and cached token usage', async () => {
    const seenRequests: Array<{ url: string; headers: Headers; body: any }> = []
    const fetchMock: typeof fetch = (async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      seenRequests.push({
        url,
        headers: new Headers(init?.headers),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      return makeSSEResponse([
        {
          responseId: 'resp-1',
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    thought: true,
                    text: 'Thinking...',
                    thoughtSignature: 'sig-t1',
                  },
                  {
                    text: 'Checking docs. ',
                    thoughtSignature: 'sig-txt1',
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 5000,
            cachedContentTokenCount: 4000,
            candidatesTokenCount: 10,
            thoughtsTokenCount: 5,
          },
        },
        {
          responseId: 'resp-1',
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    functionCall: {
                      id: 'fc-1',
                      name: 'Read',
                      args: { file_path: 'README.md' },
                    },
                    thoughtSignature: 'sig-fc1',
                  },
                ],
              },
              groundingMetadata: {
                webSearchQueries: ['gemini caching docs'],
                groundingChunks: [
                  {
                    web: {
                      uri: 'https://ai.google.dev/gemini-api/docs/caching',
                      title: 'Context caching',
                    },
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: 5000,
            cachedContentTokenCount: 4000,
            candidatesTokenCount: 25,
            thoughtsTokenCount: 15,
          },
        },
      ])
    }) as typeof fetch

    const client = createGeminiCompatClient({
      apiKey: 'AIzaTestKey123',
      baseUrl: 'https://generativelanguage.googleapis.com',
      maxRetries: 0,
      timeout: 5000,
      defaultHeaders: {
        'x-api-key': 'should-be-stripped',
        'anthropic-beta': 'should-be-stripped',
      },
      fetchOverride: fetchMock,
    })

    const stream = (await client.beta.messages.create({
      model: 'gemini-4-carbon',
      max_tokens: 1024,
      stream: true,
      system: [{ type: 'text', text: 'System prompt' }],
      messages: [{ role: 'user', content: 'Hello' }],
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
    } as any)) as any

    const events: any[] = []
    for await (const ev of stream) {
      events.push(ev)
    }

    expect(seenRequests).toHaveLength(1)
    expect(seenRequests[0]!.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse',
    )
    expect(seenRequests[0]!.headers.get('x-goog-api-key')).toBe(
      'AIzaTestKey123',
    )
    expect(seenRequests[0]!.headers.get('x-api-key')).toBeNull()
    expect(seenRequests[0]!.headers.get('anthropic-beta')).toBeNull()
    expect(seenRequests[0]!.body.generationConfig.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingLevel: 'MEDIUM',
    })

    const startBlocks = events
      .filter(e => e.type === 'content_block_start')
      .map(e => e.content_block)
    expect(startBlocks.some(b => b.type === 'thinking' && b.geminiThought)).toBe(
      true,
    )
    expect(startBlocks.some(b => b.type === 'text')).toBe(true)
    expect(
      startBlocks.some(
        b =>
          b.type === 'tool_use' &&
          b.id === 'fc-1' &&
          b.name === 'Read' &&
          b.geminiThoughtSignature === 'sig-fc1',
      ),
    ).toBe(true)
    expect(
      startBlocks.some(
        b => b.type === 'server_tool_use' && b.name === 'web_search',
      ),
    ).toBe(true)
    expect(
      startBlocks.some(b => b.type === 'web_search_tool_result'),
    ).toBe(true)

    const msgDelta = events.find(e => e.type === 'message_delta')
    expect(msgDelta.delta.stop_reason).toBe('tool_use')
    expect(msgDelta.usage).toMatchObject({
      input_tokens: 1000,
      output_tokens: 40,
      cache_read_input_tokens: 4000,
      cache_creation_input_tokens: 0,
      server_tool_use: {
        web_search_requests: 1,
      },
    })
  })

  test('supports non-streaming collection and native countTokens with fallback', async () => {
    let countCall = 0
    const fetchMock: typeof fetch = (async (input, _init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith(':countTokens')) {
        countCall++
        if (countCall === 1) {
          return new Response(JSON.stringify({ totalTokens: 4321 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response('server error', { status: 500 })
      }
      return makeSSEResponse([
        {
          responseId: 'resp-nonstream',
          candidates: [
            {
              content: { role: 'model', parts: [{ text: 'Final answer' }] },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: 100,
            candidatesTokenCount: 20,
          },
        },
      ])
    }) as typeof fetch

    const client = createGeminiCompatClient({
      apiKey: 'test-key',
      maxRetries: 0,
      timeout: 5000,
      fetchOverride: fetchMock,
    })

    const countOk = await client.beta.messages.countTokens({
      model: 'gemini-4-neon',
      messages: [{ role: 'user', content: 'Hello world' }],
    } as any)
    expect(countOk.input_tokens).toBe(4321)

    const countFallback = await client.beta.messages.countTokens({
      model: 'gemini-4-neon',
      messages: [{ role: 'user', content: 'Hello world' }],
    } as any)
    expect(countFallback.input_tokens).toBeGreaterThan(0)

    const result = (await client.beta.messages.create({
      model: 'gemini-4-neon',
      max_tokens: 256,
      stream: false,
      messages: [{ role: 'user', content: 'Hi' }],
    } as any)) as any

    expect(result.stop_reason).toBe('end_turn')
    expect(result.content).toEqual([{ type: 'text', text: 'Final answer' }])
    expect(result.usage.input_tokens).toBe(100)
    expect(result.usage.output_tokens).toBe(20)
  })

  test('optional explicit caching creates & reuses cachedContents on Gemini 2.5 and skips on Gemini 4', async () => {
    process.env.CLAUDE_CODE_GEMINI_EXPLICIT_CACHE = '1'
    const calls: Array<{ url: string; body: any }> = []
    const fetchMock: typeof fetch = (async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url, body })
      if (url.endsWith('/cachedContents')) {
        return new Response(
          JSON.stringify({
            name: 'cachedContents/cache-123',
            expireTime: new Date(Date.now() + 300_000).toISOString(),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return makeSSEResponse([
        {
          candidates: [
            {
              content: { role: 'model', parts: [{ text: 'ok' }] },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: 2500,
            cachedContentTokenCount: 2000,
            candidatesTokenCount: 5,
          },
        },
      ])
    }) as typeof fetch

    const client = createGeminiCompatClient({
      apiKey: 'test-key',
      maxRetries: 0,
      timeout: 5000,
      fetchOverride: fetchMock,
    })

    const largeSystem = 'A'.repeat(9000)

    // First Gemini 2.5 call creates explicit cache and omits systemInstruction/tools from generateContent
    await client.beta.messages.create({
      model: 'gemini-2.5-pro',
      max_tokens: 128,
      stream: false,
      system: [{ type: 'text', text: largeSystem }],
      messages: [{ role: 'user', content: 'turn 1' }],
    } as any)

    // Second identical Gemini 2.5 call reuses cachedContents without re-creating it
    await client.beta.messages.create({
      model: 'gemini-2.5-pro',
      max_tokens: 128,
      stream: false,
      system: [{ type: 'text', text: largeSystem }],
      messages: [{ role: 'user', content: 'turn 2' }],
    } as any)

    // Gemini 4 skips explicit cachedContents (uses implicit caching only)
    await client.beta.messages.create({
      model: 'gemini-4-carbon',
      max_tokens: 128,
      stream: false,
      system: [{ type: 'text', text: largeSystem }],
      messages: [{ role: 'user', content: 'turn 3' }],
    } as any)

    const cacheCreateCalls = calls.filter(c =>
      c.url.endsWith('/cachedContents'),
    )
    expect(cacheCreateCalls).toHaveLength(1)

    const genCalls = calls.filter(c =>
      c.url.includes(':streamGenerateContent'),
    )
    expect(genCalls).toHaveLength(3)
    expect(genCalls[0]!.body.cachedContent).toBe('cachedContents/cache-123')
    expect(genCalls[0]!.body.systemInstruction).toBeUndefined()
    expect(genCalls[1]!.body.cachedContent).toBe('cachedContents/cache-123')
    expect(genCalls[2]!.body.cachedContent).toBeUndefined()
    expect(genCalls[2]!.body.systemInstruction).toBeDefined()
  })

  test('throws HttpResponseError on 4xx and retries transient 5xx', async () => {
    let attempts = 0
    const retryMock = (async () => {
      attempts++
      if (attempts === 1) {
        return new Response(
          JSON.stringify({
            error: { message: 'Temporary overload', status: 'UNAVAILABLE' },
          }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        )
      }
      return makeSSEResponse([
        {
          candidates: [
            {
              content: { role: 'model', parts: [{ text: 'Recovered' }] },
              finishReason: 'STOP',
            },
          ],
        },
      ])
    }) as unknown as typeof fetch

    const retryClient = createGeminiCompatClient({
      apiKey: 'test-key',
      maxRetries: 1,
      timeout: 5000,
      fetchOverride: retryMock,
    })

    const res = (await retryClient.beta.messages.create({
      model: 'gemini-4-carbon',
      max_tokens: 128,
      stream: false,
      messages: [{ role: 'user', content: 'Hi' }],
    } as any)) as any
    expect(attempts).toBe(2)
    expect(res.content).toEqual([{ type: 'text', text: 'Recovered' }])

    const errorClient = createGeminiCompatClient({
      apiKey: 'bad-key',
      maxRetries: 0,
      timeout: 5000,
      fetchOverride: (async () =>
        new Response(
          JSON.stringify({
            error: {
              message: 'API key not valid.',
              status: 'INVALID_ARGUMENT',
            },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    })

    let caught: unknown
    try {
      await errorClient.beta.messages.create({
        model: 'gemini-4-carbon',
        max_tokens: 128,
        stream: false,
        messages: [{ role: 'user', content: 'Hi' }],
      } as any)
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(HttpResponseError)
    expect((caught as HttpResponseError).status).toBe(400)
    expect((caught as Error).message).toContain('API key not valid.')
  })

  test('stripSignatureBlocks removes geminiThought blocks and geminiThoughtSignature fields on credential rotation', () => {
    const messages = [
      {
        type: 'assistant',
        uuid: 'u1',
        message: {
          id: 'm1',
          role: 'assistant',
          content: [
            {
              type: 'thinking',
              thinking: 'secret thought',
              signature: 'sig-1',
              geminiThought: true,
            },
            {
              type: 'tool_use',
              id: 'fc-1',
              name: 'Read',
              input: { file_path: 'a.ts' },
              geminiThoughtSignature: 'sig-fc',
            },
            {
              type: 'text',
              text: 'Done',
              geminiThoughtSignature: 'sig-txt',
            },
          ],
        },
      },
    ] as any

    const stripped = stripSignatureBlocks(messages)
    const content = (stripped[0] as any).message.content
    expect(content).toEqual([
      {
        type: 'tool_use',
        id: 'fc-1',
        name: 'Read',
        input: { file_path: 'a.ts' },
      },
      {
        type: 'text',
        text: 'Done',
      },
    ])
  })
})

describe('Gemini Pro thinking floor, Structured Outputs, URL Context, and Auto Mode', () => {
  test('enforces Pro minimum thinking floor while allowing Flash to disable/minimize thinking', () => {
    expect(isGeminiAlwaysOnThinkingModel('gemini-2.5-pro')).toBe(true)
    expect(isGeminiAlwaysOnThinkingModel('models/gemini-3.1-pro-preview')).toBe(
      true,
    )
    expect(isGeminiAlwaysOnThinkingModel('gemini-3.8-flash')).toBe(true)
    expect(isGeminiAlwaysOnThinkingModel('gemini-4-carbon')).toBe(true)
    expect(isGeminiAlwaysOnThinkingModel('gemini-4-neon')).toBe(true)
    expect(isGeminiAlwaysOnThinkingModel('gemini-4-hydrogen')).toBe(true)
    expect(isGeminiAlwaysOnThinkingModel('gemini-2.5-flash')).toBe(false)
    expect(isGeminiAlwaysOnThinkingModel('gemini-3-flash-preview')).toBe(false)
    expect(isGeminiAlwaysOnThinkingModel('gemini-3.1-flash-lite')).toBe(false)
    expect(isGeminiAlwaysOnThinkingModel('gemini-1.5-pro')).toBe(false)

    // Gemini 2.5 Pro cannot disable thinking (min budget 128); Flash can (0)
    expect(
      buildGeminiThinkingConfig('gemini-2.5-pro', { type: 'disabled' }, undefined),
    ).toEqual({ thinkingBudget: 128 })
    expect(
      buildGeminiThinkingConfig(
        'gemini-2.5-pro',
        { type: 'enabled', budget_tokens: 32 },
        undefined,
      ),
    ).toEqual({ includeThoughts: true, thinkingBudget: 128 })
    expect(
      buildGeminiThinkingConfig('gemini-2.5-flash', { type: 'disabled' }, undefined),
    ).toEqual({ thinkingBudget: 0 })

    // Gemini 3+ Pro, 3.8+, and 4+ require at least LOW; Gemini 3.0/3.1 Flash supports MINIMAL
    expect(
      buildGeminiThinkingConfig(
        'gemini-3.1-pro-preview',
        { type: 'disabled' },
        undefined,
      ),
    ).toEqual({ thinkingLevel: 'LOW' })
    expect(
      buildGeminiThinkingConfig(
        'gemini-4-hydrogen',
        { type: 'disabled' },
        undefined,
      ),
    ).toEqual({ thinkingLevel: 'LOW' })
    expect(
      buildGeminiThinkingConfig(
        'gemini-3.8-flash',
        { type: 'adaptive' },
        'minimal',
      ),
    ).toEqual({ includeThoughts: true, thinkingLevel: 'LOW' })
    expect(
      buildGeminiThinkingConfig(
        'gemini-3-pro-preview',
        { type: 'adaptive' },
        'minimal',
      ),
    ).toEqual({ includeThoughts: true, thinkingLevel: 'LOW' })
    expect(
      buildGeminiThinkingConfig(
        'gemini-3-flash-preview',
        { type: 'disabled' },
        undefined,
      ),
    ).toEqual({ thinkingLevel: 'MINIMAL' })
    expect(
      buildGeminiThinkingConfig(
        'gemini-3.1-flash-lite',
        { type: 'disabled' },
        undefined,
      ),
    ).toEqual({ thinkingLevel: 'MINIMAL' })
  })

  test('maps output_config.format json_schema to responseMimeType and sanitized responseSchema', () => {
    const config = buildGeminiResponseFormatConfig({
      format: {
        type: 'json_schema',
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
          },
          required: ['title'],
        },
      },
    })
    expect(config).toEqual({
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['title'],
      },
    })

    // Empty object schemas omit responseSchema so Gemini does not reject with 400
    expect(
      buildGeminiResponseFormatConfig({
        format: { type: 'json_schema', schema: { type: 'object' } },
      }),
    ).toEqual({ responseMimeType: 'application/json' })

    expect(buildGeminiResponseFormatConfig({ effort: 'high' })).toBeUndefined()
  })

  test('sends structured output config, URL Context tool, and parses urlContextMetadata in SSE', async () => {
    let capturedBody: any
    const fetchMock: typeof fetch = (async (_input, init) => {
      capturedBody = init?.body ? JSON.parse(String(init.body)) : undefined
      return makeSSEResponse([
        {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: '{"summary":"Gemini URL Context works"}' }],
              },
              urlContextMetadata: {
                urlMetadata: [
                  {
                    retrievedUrl: 'https://example.com/docs',
                    urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS',
                  },
                  {
                    retrievedUrl: 'https://paywall.example.com/article',
                    urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_PAYWALL',
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: 300,
            candidatesTokenCount: 25,
          },
        },
      ])
    }) as typeof fetch

    const client = createGeminiCompatClient({
      apiKey: 'test-key',
      maxRetries: 0,
      timeout: 5000,
      fetchOverride: fetchMock,
    })

    const result = (await client.beta.messages.create({
      model: 'gemini-3-flash-preview',
      max_tokens: 512,
      stream: false,
      messages: [{ role: 'user', content: 'Summarize https://example.com/docs' }],
      tools: [{ type: 'url_context', name: 'url_context' }],
      tool_choice: { type: 'tool', name: 'url_context' },
      output_config: {
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: { summary: { type: 'string' } },
            required: ['summary'],
          },
        },
      },
    } as any)) as any

    expect(capturedBody.tools).toEqual([{ urlContext: {} }])
    expect(capturedBody.toolConfig).toBeUndefined()
    expect(capturedBody.generationConfig.responseMimeType).toBe(
      'application/json',
    )
    expect(capturedBody.generationConfig.responseSchema).toEqual({
      type: 'object',
      properties: { summary: { type: 'string' } },
      required: ['summary'],
    })

    expect(result.usage.server_tool_use.web_fetch_requests).toBe(1)
    const fetchResults = result.content.filter(
      (b: any) => b.type === 'web_fetch_tool_result',
    )
    expect(fetchResults).toHaveLength(2)
    expect(fetchResults[0].content).toMatchObject({
      type: 'web_fetch_result',
      url: 'https://example.com/docs',
    })
    expect(fetchResults[1].content).toEqual({
      type: 'web_fetch_tool_result_error',
      error_code: 'url_not_accessible',
    })
  })

  test('enables Structured Outputs under Gemini provider', () => {
    process.env.CLAUDE_CODE_USE_GEMINI = '1'
    expect(modelSupportsStructuredOutputs('gemini-3.1-pro-preview')).toBe(true)
    expect(modelSupportsStructuredOutputs('gemini-2.5-flash')).toBe(true)
  })

  test('backfills skip_thought_signature_validator on the first functionCall of unsigned historical model turns without touching signed turns', () => {
    const contents = anthropicMessagesToGeminiContents([
      { role: 'user', content: 'Run two tools' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'fc_unsigned_1',
            name: 'Agent',
            input: { prompt: 'one' },
          },
          {
            type: 'tool_use',
            id: 'fc_unsigned_2',
            name: 'Agent',
            input: { prompt: 'two' },
          },
        ] as any,
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'fc_unsigned_1', content: 'ok1' },
          { type: 'tool_result', tool_use_id: 'fc_unsigned_2', content: 'ok2' },
        ] as any,
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'fc_signed_1',
            name: 'Read',
            input: { file_path: 'a.ts' },
            geminiThoughtSignature: 'real-gemini-sig',
          },
          {
            type: 'tool_use',
            id: 'fc_signed_2',
            name: 'Read',
            input: { file_path: 'b.ts' },
          },
        ] as any,
      },
    ])

    // Unsigned model turn gets sentinel on ONLY its first functionCall part
    expect(contents[1]!.parts).toEqual([
      {
        functionCall: {
          id: 'fc_unsigned_1',
          name: 'Agent',
          args: { prompt: 'one' },
        },
        thoughtSignature: 'skip_thought_signature_validator',
      },
      {
        functionCall: {
          id: 'fc_unsigned_2',
          name: 'Agent',
          args: { prompt: 'two' },
        },
      },
    ])

    // Signed model turn preserves its real signature verbatim and leaves sibling untouched
    expect(contents[3]!.parts).toEqual([
      {
        functionCall: {
          id: 'fc_signed_1',
          name: 'Read',
          args: { file_path: 'a.ts' },
        },
        thoughtSignature: 'real-gemini-sig',
      },
      {
        functionCall: {
          id: 'fc_signed_2',
          name: 'Read',
          args: { file_path: 'b.ts' },
        },
      },
    ])
  })

  test('routes streamGenerateContent and countTokens over CLAUDE_CODE_GEMINI_UNIX_SOCKET through SSH auth proxy without remote API key', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { startSSHAuthProxy } = await import('../../ssh/sshAuthProxy.js')
    const { getAnthropicClient } = await import('./client.js')
    const { shouldShowGeminiAutoLogin } = await import('../../utils/geminiAutoLogin.js')

    const dir = await mkdtemp(join(tmpdir(), 'claude-gemini-ssh-e2e-'))
    const observed: Array<{ url: string; apiKey: string | null }> = []
    const proxy = await startSSHAuthProxy({
      socketPath: join(dir, 'proxy.sock'),
      provider: 'gemini',
      upstream: 'https://gemini-ssh.example.test/v1beta',
      getAuth: () => ({
        kind: 'api-key',
        headers: { 'x-goog-api-key': 'local-host-gemini-secret' },
      }),
      fetch: async (input, init) => {
        const url = String(input)
        observed.push({
          url,
          apiKey: new Headers(init?.headers).get('x-goog-api-key'),
        })
        if (url.endsWith(':countTokens')) {
          return new Response(JSON.stringify({ totalTokens: 42 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return makeSSEResponse([
          {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'hello via ssh gemini proxy' }],
                },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: {
              promptTokenCount: 10,
              candidatesTokenCount: 5,
            },
          },
        ])
      },
    })

    const prevUseGemini = process.env.CLAUDE_CODE_USE_GEMINI
    const prevGeminiKey = process.env.GEMINI_API_KEY
    const prevGeminiBase = process.env.GEMINI_BASE_URL
    const prevSocket = process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET
    const prevOAuth = process.env.CLAUDE_CODE_OAUTH_TOKEN
    try {
      process.env.CLAUDE_CODE_USE_GEMINI = '1'
      delete process.env.GEMINI_API_KEY
      delete process.env.GEMINI_BASE_URL
      process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET = proxy.socketPath
      process.env.CLAUDE_CODE_OAUTH_TOKEN = 'ssh-anthropic-placeholder'

      expect(shouldShowGeminiAutoLogin()).toBe(false)

      const client = await getAnthropicClient({
        maxRetries: 0,
        model: 'gemini-2.5-pro',
        source: 'main_query',
      })
      const counted = await client.beta.messages.countTokens({
        model: 'gemini-2.5-pro',
        messages: [{ role: 'user', content: 'ping' }],
      } as any)
      expect(counted.input_tokens).toBe(42)

      const msg = (await client.beta.messages.create({
        model: 'gemini-2.5-pro',
        max_tokens: 128,
        stream: false,
        messages: [{ role: 'user', content: 'ping' }],
      } as any)) as any

      expect(msg.content[0]).toEqual({
        type: 'text',
        text: 'hello via ssh gemini proxy',
      })
      expect(observed).toEqual([
        {
          url: 'https://gemini-ssh.example.test/v1beta/models/gemini-2.5-pro:countTokens',
          apiKey: 'local-host-gemini-secret',
        },
        {
          url: 'https://gemini-ssh.example.test/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse',
          apiKey: 'local-host-gemini-secret',
        },
      ])
    } finally {
      proxy.stop()
      if (prevUseGemini === undefined) delete process.env.CLAUDE_CODE_USE_GEMINI
      else process.env.CLAUDE_CODE_USE_GEMINI = prevUseGemini
      if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY
      else process.env.GEMINI_API_KEY = prevGeminiKey
      if (prevGeminiBase === undefined) delete process.env.GEMINI_BASE_URL
      else process.env.GEMINI_BASE_URL = prevGeminiBase
      if (prevSocket === undefined) delete process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET
      else process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET = prevSocket
      if (prevOAuth === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN
      else process.env.CLAUDE_CODE_OAUTH_TOKEN = prevOAuth
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('strips Authorization header from defaultHeaders so Anthropic tokens never leak to Gemini', async () => {
    let observedAuth: string | null = null
    let observedGoogKey: string | null = null
    const client = createGeminiCompatClient({
      apiKey: 'gemini-only-key',
      baseUrl: 'https://gemini.example.test/v1beta',
      maxRetries: 0,
      timeout: 5_000,
      defaultHeaders: {
        Authorization: 'Bearer anthropic-leak-token',
        authorization: 'Bearer anthropic-leak-token-lower',
      },
      fetchOverride: (async (_url: unknown, init?: RequestInit) => {
        const headers = new Headers(init?.headers)
        observedAuth = headers.get('authorization')
        observedGoogKey = headers.get('x-goog-api-key')
        return new Response(
          JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }) as unknown as typeof fetch,
    })
    await (client as any).beta.messages.create({
      model: 'gemini-2.5-pro',
      max_tokens: 16,
      stream: false,
      messages: [{ role: 'user', content: 'hi' }],
    })
    expect(observedAuth).toBeNull()
    expect(observedGoogKey).toBe('gemini-only-key')
  })
})
