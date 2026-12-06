/**
 * Native Google Gemini API compatibility layer (SSE over HTTP).
 * When CLAUDE_CODE_USE_GEMINI=1, creates a duck-typed Anthropic client that
 * talks to the Gemini generateContent / streamGenerateContent REST API:
 *
 *   POST {GEMINI_BASE_URL}/v1beta/models/{model}:streamGenerateContent?alt=sse
 *
 * Preserves prompt prefix stability for Gemini implicit context caching
 * (deterministic systemInstruction, static tools, append-only contents, and
 * verbatim thoughtSignature round-tripping), maps cachedContentTokenCount into
 * Anthropic cache_read_input_tokens, and optionally supports explicit
 * cachedContents on Gemini 2.5 / 3 models via CLAUDE_CODE_GEMINI_EXPLICIT_CACHE=1.
 */
import type Anthropic from '@anthropic-ai/sdk'
import { createHash, createHmac, randomBytes } from 'crypto'
import type {
  BetaImageBlockParam,
  BetaMessageParam,
  BetaRawMessageStreamEvent,
  BetaRequestDocumentBlock,
  BetaToolUnion,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { DEFERRED_TOOL_PLACEHOLDER_NAME } from '../../tools/ToolSearchTool/constants.js'
import {
  DEFAULT_GEMINI_BASE_URL,
  getGeminiAuthInfo,
  getGeminiBaseUrl,
} from '../../utils/auth.js'
import { isDebugMode, logForDebugging } from '../../utils/debug.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { HttpResponseError } from '../../utils/errors.js'
import { normalizeModelStringForAPI } from '../../utils/model/model.js'
import { getProxyFetchOptions } from '../../utils/proxy.js'
import { isGeminiAlwaysOnThinkingModel } from '../../utils/thinking.js'
import { isAnt } from '../../utils/userType.js'
import { getCustomHeaders } from './client.js'

// --- URL & Model Normalization ---

export function normalizeGeminiBaseURL(baseURL?: string): string {
  const trimmed = (baseURL ?? DEFAULT_GEMINI_BASE_URL)
    .trim()
    .replace(/\/+$/, '')
  if (!trimmed) return `${DEFAULT_GEMINI_BASE_URL}/v1beta`
  if (/\/v1(?:alpha|beta)?$/i.test(trimmed)) return trimmed
  return `${trimmed}/v1beta`
}

export function normalizeGeminiModelId(model: string): string {
  return normalizeModelStringForAPI(model).trim().replace(/^models\//, '')
}

export function getGeminiApiBaseURL(baseUrlOverride?: string): string {
  return normalizeGeminiBaseURL(
    baseUrlOverride ?? getGeminiAuthInfo()?.baseUrl ?? getGeminiBaseUrl(),
  )
}

function buildGeminiHeaders(
  apiKey: string,
  extraHeaders?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
  }
  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) {
      const lower = name.toLowerCase()
      if (
        lower === 'content-type' ||
        lower === 'x-goog-api-key' ||
        lower === 'x-api-key' ||
        lower === 'x-app' ||
        lower === 'x-claude-code-session-id' ||
        lower.startsWith('x-stainless-') ||
        lower.startsWith('anthropic-')
      ) {
        continue
      }
      headers[name] = value
    }
  }
  return headers
}

// --- Synthetic Function Call ID Tracking ---

const SYNTHETIC_CALL_ID_PREFIX = 'gemini_fc_'

function isSyntheticGeminiCallId(id: string | undefined): boolean {
  return typeof id === 'string' && id.startsWith(SYNTHETIC_CALL_ID_PREFIX)
}

// --- Schema Sanitization (JSON Schema -> Gemini Schema) ---

const GEMINI_SUPPORTED_FORMATS = new Set([
  'enum',
  'date-time',
  'float',
  'double',
  'int32',
  'int64',
])

const GEMINI_VALID_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'object',
])

function resolveSchemaRef(
  ref: string,
  root: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!ref.startsWith('#/')) return undefined
  const segments = ref
    .slice(2)
    .split('/')
    .map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
  let current: unknown = root
  for (const segment of segments) {
    if (!current || typeof current !== 'object' || !(segment in current)) {
      return undefined
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return current && typeof current === 'object' && !Array.isArray(current)
    ? (current as Record<string, unknown>)
    : undefined
}

function inferPrimitiveType(value: unknown): string | undefined {
  if (typeof value === 'string') return 'string'
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number') {
    return Number.isInteger(value) ? 'integer' : 'number'
  }
  return undefined
}

export function sanitizeSchemaForGemini(
  schema: unknown,
  root?: Record<string, unknown>,
  seenRefs: Set<string> = new Set(),
): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} }
  }
  const src = schema as Record<string, unknown>
  const rootSchema = root ?? src

  if (typeof src.$ref === 'string') {
    if (!seenRefs.has(src.$ref)) {
      const target = resolveSchemaRef(src.$ref, rootSchema)
      if (target) {
        const nextSeen = new Set(seenRefs)
        nextSeen.add(src.$ref)
        const resolved = sanitizeSchemaForGemini(target, rootSchema, nextSeen)
        if (typeof src.description === 'string' && !resolved.description) {
          return { ...resolved, description: src.description }
        }
        return resolved
      }
    }
    return {
      type: 'string',
      ...(typeof src.description === 'string' && {
        description: src.description,
      }),
    }
  }

  // Merge simple allOf object schemas
  if (Array.isArray(src.allOf) && src.allOf.length > 0) {
    const mergedProps: Record<string, unknown> = {}
    const mergedRequired = new Set<string>()
    let mergedDescription =
      typeof src.description === 'string' ? src.description : undefined
    let allObjects = true

    for (const branch of src.allOf) {
      const cleaned = sanitizeSchemaForGemini(branch, rootSchema, seenRefs)
      if (cleaned.type && cleaned.type !== 'object') {
        allObjects = false
        break
      }
      if (cleaned.properties && typeof cleaned.properties === 'object') {
        Object.assign(mergedProps, cleaned.properties)
      }
      if (Array.isArray(cleaned.required)) {
        for (const req of cleaned.required) {
          if (typeof req === 'string') mergedRequired.add(req)
        }
      }
      if (!mergedDescription && typeof cleaned.description === 'string') {
        mergedDescription = cleaned.description
      }
    }

    if (allObjects) {
      const out: Record<string, unknown> = {
        type: 'object',
        properties: mergedProps,
      }
      if (mergedDescription) out.description = mergedDescription
      const validReq = [...mergedRequired].filter(key => key in mergedProps)
      if (validReq.length > 0) out.required = validReq
      return out
    }
  }

  // Handle anyOf / oneOf
  const unionList = Array.isArray(src.anyOf)
    ? src.anyOf
    : Array.isArray(src.oneOf)
      ? src.oneOf
      : undefined
  if (unionList && unionList.length > 0) {
    let hasNull = false
    const nonNull: unknown[] = []
    for (const entry of unionList) {
      if (
        entry &&
        typeof entry === 'object' &&
        (entry as Record<string, unknown>).type === 'null'
      ) {
        hasNull = true
      } else {
        nonNull.push(entry)
      }
    }
    if (nonNull.length === 1) {
      const single = sanitizeSchemaForGemini(nonNull[0], rootSchema, seenRefs)
      if (hasNull) single.nullable = true
      if (typeof src.description === 'string' && !single.description) {
        single.description = src.description
      }
      return single
    }
    if (nonNull.length > 1) {
      const out: Record<string, unknown> = {
        anyOf: nonNull.map(entry =>
          sanitizeSchemaForGemini(entry, rootSchema, seenRefs),
        ),
      }
      if (hasNull) out.nullable = true
      if (typeof src.description === 'string') {
        out.description = src.description
      }
      return out
    }
  }

  const out: Record<string, unknown> = {}

  // Handle type (string or union array like ['string', 'null'])
  if (typeof src.type === 'string') {
    const lower = src.type.toLowerCase()
    if (GEMINI_VALID_TYPES.has(lower)) {
      out.type = lower
    } else if (lower === 'null') {
      out.type = 'string'
      out.nullable = true
    }
  } else if (Array.isArray(src.type)) {
    const types = src.type.filter(
      (entry): entry is string => typeof entry === 'string',
    )
    const hasNull = types.some(t => t.toLowerCase() === 'null')
    const nonNull = types
      .map(t => t.toLowerCase())
      .filter(t => GEMINI_VALID_TYPES.has(t))
    if (nonNull.length === 1) {
      out.type = nonNull[0]
      if (hasNull) out.nullable = true
    } else if (nonNull.length > 1) {
      out.anyOf = nonNull.map(t =>
        t === 'array'
          ? { type: 'array', items: { type: 'string' } }
          : t === 'object'
            ? { type: 'object', properties: {} }
            : { type: t },
      )
      if (hasNull) out.nullable = true
      if (typeof src.description === 'string') {
        out.description = src.description
      }
      return out
    }
  }

  // Handle const -> single-value string enum or inferred primitive type
  if ('const' in src && src.const !== undefined) {
    const inferred = inferPrimitiveType(src.const)
    if (!out.type && inferred) out.type = inferred
    if (typeof src.const === 'string') {
      out.enum = [src.const]
    }
  }

  if (typeof src.description === 'string' && src.description.length > 0) {
    out.description = src.description
  }

  if (src.nullable === true) {
    out.nullable = true
  }

  if (
    typeof src.format === 'string' &&
    GEMINI_SUPPORTED_FORMATS.has(src.format)
  ) {
    out.format = src.format
  }

  if (Array.isArray(src.enum) && src.enum.length > 0) {
    const nonNullEnum = src.enum.filter(v => v !== null && v !== undefined)
    if (nonNullEnum.length < src.enum.length) {
      out.nullable = true
    }
    if (nonNullEnum.every(v => typeof v === 'string')) {
      if (!out.type) out.type = 'string'
      if (out.type === 'string') {
        out.enum = nonNullEnum
      }
    } else if (!out.type && nonNullEnum.length > 0) {
      const inferred = inferPrimitiveType(nonNullEnum[0])
      if (inferred) out.type = inferred
    }
  }

  // Infer type from structural keywords if missing
  if (!out.type) {
    if (src.properties && typeof src.properties === 'object') {
      out.type = 'object'
    } else if (src.items) {
      out.type = 'array'
    } else {
      out.type = 'string'
    }
  }

  if (out.type === 'object') {
    const cleanedProps: Record<string, unknown> = {}
    if (
      src.properties &&
      typeof src.properties === 'object' &&
      !Array.isArray(src.properties)
    ) {
      for (const [key, propSchema] of Object.entries(
        src.properties as Record<string, unknown>,
      )) {
        cleanedProps[key] = sanitizeSchemaForGemini(
          propSchema,
          rootSchema,
          seenRefs,
        )
      }
    }
    out.properties = cleanedProps

    if (Array.isArray(src.required)) {
      const validRequired = src.required.filter(
        (key): key is string =>
          typeof key === 'string' && key in cleanedProps,
      )
      if (validRequired.length > 0) {
        out.required = validRequired
      }
    }
  }

  if (out.type === 'array') {
    if (src.items && typeof src.items === 'object' && !Array.isArray(src.items)) {
      out.items = sanitizeSchemaForGemini(src.items, rootSchema, seenRefs)
    } else {
      out.items = { type: 'string' }
    }
    if (typeof src.minItems === 'number') out.minItems = src.minItems
    if (typeof src.maxItems === 'number') out.maxItems = src.maxItems
  }

  if (out.type === 'number' || out.type === 'integer') {
    if (typeof src.minimum === 'number') out.minimum = src.minimum
    if (typeof src.maximum === 'number') out.maximum = src.maximum
  }

  if (out.type === 'string') {
    if (typeof src.minLength === 'number') out.minLength = src.minLength
    if (typeof src.maxLength === 'number') out.maxLength = src.maxLength
    if (typeof src.pattern === 'string') out.pattern = src.pattern
  }

  return out
}

// --- Format Conversion: Anthropic -> Gemini REST API ---

export type GeminiPart = {
  text?: string
  thought?: boolean
  thoughtSignature?: string
  inlineData?: { mimeType: string; data: string }
  fileData?: { fileUri: string; mimeType?: string }
  functionCall?: {
    id?: string
    name: string
    args: Record<string, unknown>
  }
  functionResponse?: {
    id?: string
    name: string
    response: Record<string, unknown>
    parts?: Array<{ inlineData: { mimeType: string; data: string } }>
  }
}

export type GeminiContent = {
  role: 'user' | 'model'
  parts: GeminiPart[]
}

export function serializeGeminiSystemInstruction(
  system:
    | string
    | ReadonlyArray<string | { type?: string; text?: string }>
    | undefined,
): { parts: Array<{ text: string }> } | undefined {
  const blocks =
    typeof system === 'string'
      ? [system]
      : Array.isArray(system)
        ? system.map(block => (typeof block === 'string' ? block : block.text ?? ''))
        : []

  const filtered = blocks
    .map(text => text.trim())
    // Drop Anthropic-only billing attribution headers so Gemini prefix stays clean & cache-stable.
    .filter(
      text =>
        text.length > 0 && !text.startsWith('x-anthropic-billing-header:'),
    )

  if (filtered.length === 0) return undefined
  return { parts: [{ text: filtered.join('\n\n') }] }
}

function anthropicImageToGeminiPart(block: BetaImageBlockParam): GeminiPart {
  if (block.source.type === 'base64') {
    return {
      inlineData: {
        mimeType: block.source.media_type,
        data: block.source.data,
      },
    }
  }
  if (block.source.type === 'url') {
    return {
      fileData: {
        fileUri: block.source.url,
        mimeType: 'image/*',
      },
    }
  }
  throw new Error(
    `Gemini does not support image source type "${block.source.type}"`,
  )
}

function anthropicDocumentToGeminiParts(
  block: BetaRequestDocumentBlock,
): GeminiPart[] {
  const source = block.source
  if (source.type === 'base64') {
    return [
      {
        inlineData: {
          mimeType: source.media_type,
          data: source.data,
        },
      },
    ]
  }
  if (source.type === 'url') {
    return [
      {
        fileData: {
          fileUri: source.url,
          mimeType: 'application/pdf',
        },
      },
    ]
  }
  if (source.type === 'text') {
    return source.data ? [{ text: source.data }] : []
  }
  if (source.type === 'content') {
    if (typeof source.content === 'string') {
      return source.content ? [{ text: source.content }] : []
    }
    return source.content.flatMap<GeminiPart>(item =>
      item.type === 'text'
        ? item.text
          ? [{ text: item.text }]
          : []
        : item.type === 'image'
          ? [anthropicImageToGeminiPart(item)]
          : [],
    )
  }
  throw new Error(
    `Gemini does not support document source type "${(source as { type: string }).type}"`,
  )
}

function searchResultToText(block: {
  title: string
  source: string
  content: Array<{ text: string }>
}): string {
  return [
    block.title,
    block.source,
    ...block.content.map(item => item.text),
  ].join('\n')
}

function extractToolResultPayload(content: unknown): {
  text: string
  inlineImages: Array<{ inlineData: { mimeType: string; data: string } }>
} {
  if (typeof content === 'string') {
    return { text: content, inlineImages: [] }
  }
  if (!Array.isArray(content)) {
    return { text: '', inlineImages: [] }
  }

  const textChunks: string[] = []
  const inlineImages: Array<{ inlineData: { mimeType: string; data: string } }> =
    []

  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const block = item as Record<string, unknown>
    if (block.type === 'text' && typeof block.text === 'string') {
      textChunks.push(block.text)
    } else if (
      block.type === 'tool_reference' &&
      typeof block.tool_name === 'string'
    ) {
      textChunks.push(`Tool available: ${block.tool_name}\n`)
    } else if (block.type === 'search_result') {
      textChunks.push(
        searchResultToText(
          block as {
            title: string
            source: string
            content: Array<{ text: string }>
          },
        ),
      )
    } else if (block.type === 'image' && block.source) {
      const source = block.source as BetaImageBlockParam['source']
      if (source.type === 'base64') {
        inlineImages.push({
          inlineData: {
            mimeType: source.media_type,
            data: source.data,
          },
        })
      } else if (source.type === 'url') {
        textChunks.push(`[Image URL: ${source.url}]`)
      }
    }
  }

  return {
    text: textChunks.join(''),
    inlineImages,
  }
}

function ensurePlainObjectArgs(input: unknown): Record<string, unknown> {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>
  }
  if (typeof input === 'string') {
    const parsed = safeJsonParse(input)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  }
  return {}
}

export function anthropicMessagesToGeminiContents(
  messages: BetaMessageParam[],
): GeminiContent[] {
  // First pass: map every tool_use id -> tool name so functionResponse always has exact name.
  const toolUseIdToName = new Map<string, string>()
  for (const msg of messages) {
    if (msg.role !== 'assistant' || !Array.isArray(msg.content)) continue
    for (const block of msg.content) {
      if (block.type === 'tool_use') {
        toolUseIdToName.set(block.id, block.name)
      }
    }
  }

  const contents: GeminiContent[] = []
  const pushTurn = (role: 'user' | 'model', parts: GeminiPart[]) => {
    if (parts.length === 0) return
    const previous = contents.at(-1)
    if (previous && previous.role === role) {
      previous.parts.push(...parts)
    } else {
      contents.push({ role, parts })
    }
  }

  for (const msg of messages) {
    if (msg.role === 'user') {
      const parts: GeminiPart[] = []
      if (typeof msg.content === 'string') {
        if (msg.content.length > 0) parts.push({ text: msg.content })
      } else if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === 'text') {
            if (block.text.length > 0) parts.push({ text: block.text })
          } else if (block.type === 'image') {
            parts.push(anthropicImageToGeminiPart(block))
          } else if (block.type === 'document') {
            parts.push(...anthropicDocumentToGeminiParts(block))
          } else if (block.type === 'search_result') {
            parts.push({ text: searchResultToText(block) })
          } else if (block.type === 'tool_result') {
            const toolUseId = block.tool_use_id || 'unknown'
            const name = toolUseIdToName.get(toolUseId) || 'unknown'
            const { text, inlineImages } = extractToolResultPayload(
              block.content,
            )
            const response: Record<string, unknown> = block.is_error
              ? { error: text || 'Tool execution failed' }
              : { output: text }
            parts.push({
              functionResponse: {
                ...(!isSyntheticGeminiCallId(toolUseId) && { id: toolUseId }),
                name,
                response,
                ...(inlineImages.length > 0 && { parts: inlineImages }),
              },
            })
          }
        }
      }
      pushTurn('user', parts)
    } else if (msg.role === 'assistant') {
      const parts: GeminiPart[] = []
      if (typeof msg.content === 'string') {
        if (msg.content.length > 0) parts.push({ text: msg.content })
      } else if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          const b = block as unknown as Record<string, unknown>
          if (block.type === 'thinking') {
            // Skip OpenAI-only reasoning blocks if history switched providers.
            if ('openAIReasoning' in b || 'openAIReasoningSummary' in b) {
              continue
            }
            const thinkingText =
              typeof b.thinking === 'string' ? b.thinking : ''
            const signature =
              typeof b.signature === 'string' && b.signature.length > 0
                ? b.signature
                : undefined
            if (thinkingText.length > 0 || signature) {
              parts.push({
                thought: true,
                text: thinkingText,
                ...(signature && { thoughtSignature: signature }),
              })
            }
          } else if (block.type === 'text') {
            const signature =
              typeof b.geminiThoughtSignature === 'string' &&
              b.geminiThoughtSignature.length > 0
                ? b.geminiThoughtSignature
                : undefined
            if (block.text.length > 0 || signature) {
              parts.push({
                text: block.text,
                ...(signature && { thoughtSignature: signature }),
              })
            }
          } else if (block.type === 'tool_use') {
            const signature =
              typeof b.geminiThoughtSignature === 'string' &&
              b.geminiThoughtSignature.length > 0
                ? b.geminiThoughtSignature
                : undefined
            parts.push({
              functionCall: {
                ...(!isSyntheticGeminiCallId(block.id) && { id: block.id }),
                name: block.name,
                args: ensurePlainObjectArgs(block.input),
              },
              ...(signature && { thoughtSignature: signature }),
            })
          }
        }
      }
      pushTurn('model', parts)
    }
  }

  return contents
}

export type GeminiWebSearchDomains = {
  allowedDomains?: string[]
  blockedDomains?: string[]
}

function normalizeDomainList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const domains: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const cleaned = item
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/^\.+|\.+$/g, '')
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned)
      domains.push(cleaned)
    }
  }
  return domains.length > 0 ? domains : undefined
}

export function anthropicToolsToGeminiTools(
  tools?: BetaToolUnion[],
): {
  tools?: Array<Record<string, unknown>>
  hasFunctions: boolean
  hasUrlContext?: boolean
  webSearchDomains?: GeminiWebSearchDomains
} {
  if (!tools || tools.length === 0) {
    return { tools: undefined, hasFunctions: false }
  }

  const functionDeclarations: Array<Record<string, unknown>> = []
  let hasWebSearch = false
  let hasUrlContext = false
  let allowedDomains: string[] | undefined
  let blockedDomains: string[] | undefined

  for (const rawTool of tools) {
    const tool = rawTool as unknown as Record<string, unknown>
    if (tool.name === DEFERRED_TOOL_PLACEHOLDER_NAME) continue
    if (
      tool.type === 'web_search_20250305' ||
      tool.type === 'web_search_20260209'
    ) {
      hasWebSearch = true
      const allowed = normalizeDomainList(tool.allowed_domains)
      const blocked = normalizeDomainList(tool.blocked_domains)
      if (allowed) allowedDomains = allowed
      if (blocked) blockedDomains = blocked
      continue
    }
    if (
      tool.type === 'web_fetch_20250910' ||
      tool.type === 'web_fetch_20260209' ||
      tool.type === 'url_context' ||
      tool.type === 'gemini_url_context'
    ) {
      hasUrlContext = true
      continue
    }
    if (tool.type === 'server_tool_use' || typeof tool.name !== 'string') {
      continue
    }
    functionDeclarations.push({
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      parameters: sanitizeSchemaForGemini(
        tool.input_schema ?? { type: 'object', properties: {} },
      ),
    })
  }

  const geminiTools: Array<Record<string, unknown>> = []
  if (functionDeclarations.length > 0) {
    geminiTools.push({ functionDeclarations })
  }
  if (hasWebSearch) {
    geminiTools.push({ googleSearch: {} })
  }
  if (hasUrlContext) {
    geminiTools.push({ urlContext: {} })
  }

  const webSearchDomains =
    allowedDomains || blockedDomains
      ? {
          ...(allowedDomains && { allowedDomains }),
          ...(blockedDomains && { blockedDomains }),
        }
      : undefined

  return {
    tools: geminiTools.length > 0 ? geminiTools : undefined,
    hasFunctions: functionDeclarations.length > 0,
    ...(hasUrlContext && { hasUrlContext: true }),
    ...(webSearchDomains && { webSearchDomains }),
  }
}

export function anthropicToolChoiceToGeminiToolConfig(
  toolChoice: unknown,
  hasFunctions: boolean,
): Record<string, unknown> | undefined {
  if (!hasFunctions || !toolChoice || typeof toolChoice !== 'object') {
    return undefined
  }
  const tc = toolChoice as { type?: string; name?: string }
  if (tc.type === 'auto') {
    return { functionCallingConfig: { mode: 'AUTO' } }
  }
  if (tc.type === 'none') {
    return { functionCallingConfig: { mode: 'NONE' } }
  }
  if (tc.type === 'any') {
    return { functionCallingConfig: { mode: 'ANY' } }
  }
  if (tc.type === 'tool' && typeof tc.name === 'string' && tc.name) {
    if (
      tc.name === 'web_search' ||
      tc.name === 'web_fetch' ||
      tc.name === 'url_context'
    ) {
      return undefined
    }
    return {
      functionCallingConfig: {
        mode: 'ANY',
        allowedFunctionNames: [tc.name],
      },
    }
  }
  return undefined
}

function hasEmptyObjectProperties(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false
  const s = schema as Record<string, unknown>
  if (s.type === 'object') {
    if (
      !s.properties ||
      typeof s.properties !== 'object' ||
      Object.keys(s.properties as Record<string, unknown>).length === 0
    ) {
      return true
    }
    for (const prop of Object.values(s.properties as Record<string, unknown>)) {
      if (hasEmptyObjectProperties(prop)) return true
    }
  }
  if (s.items && hasEmptyObjectProperties(s.items)) {
    return true
  }
  if (Array.isArray(s.anyOf)) {
    for (const branch of s.anyOf) {
      if (hasEmptyObjectProperties(branch)) return true
    }
  }
  return false
}

/**
 * Maps Anthropic `output_config.format` (`{ type: 'json_schema', schema }`) to
 * Gemini `generationConfig` structured output fields (`responseMimeType` +
 * `responseSchema`). Omits `responseSchema` when the sanitized schema contains
 * an empty-property object (which Gemini's OpenAPI schema validator rejects).
 */
export function buildGeminiResponseFormatConfig(outputConfig: unknown):
  | {
      responseMimeType: string
      responseSchema?: Record<string, unknown>
    }
  | undefined {
  if (!outputConfig || typeof outputConfig !== 'object') return undefined
  const format = (outputConfig as { format?: unknown }).format
  if (!format || typeof format !== 'object') return undefined
  const fmt = format as { type?: unknown; schema?: unknown }
  if (fmt.type !== 'json_schema') return undefined

  if (fmt.schema && typeof fmt.schema === 'object') {
    const sanitized = sanitizeSchemaForGemini(fmt.schema)
    if (!hasEmptyObjectProperties(sanitized)) {
      return {
        responseMimeType: 'application/json',
        responseSchema: sanitized,
      }
    }
  }
  return { responseMimeType: 'application/json' }
}

type GeminiSystemInstruction = { parts: Array<{ text: string }> }

function appendWebSearchDomainInstructions(
  systemInstruction: GeminiSystemInstruction | undefined,
  webSearchDomains?: GeminiWebSearchDomains,
): GeminiSystemInstruction | undefined {
  if (
    !webSearchDomains ||
    (!webSearchDomains.allowedDomains?.length &&
      !webSearchDomains.blockedDomains?.length)
  ) {
    return systemInstruction
  }
  const lines: string[] = []
  if (webSearchDomains.allowedDomains?.length) {
    const sites = webSearchDomains.allowedDomains
      .map(d => `site:${d}`)
      .join(' OR ')
    lines.push(
      `Web search domain restriction: ONLY search and cite sources from these domains (${webSearchDomains.allowedDomains.join(', ')}). Prefer queries scoped with (${sites}).`,
    )
  }
  if (webSearchDomains.blockedDomains?.length) {
    const excludes = webSearchDomains.blockedDomains
      .map(d => `-site:${d}`)
      .join(' ')
    lines.push(
      `Web search domain exclusion: Do NOT search or cite sources from these domains (${webSearchDomains.blockedDomains.join(', ')}). Exclude them with (${excludes}).`,
    )
  }
  const constraintPart = { text: lines.join('\n') }
  if (!systemInstruction) {
    return { parts: [constraintPart] }
  }
  return { parts: [...systemInstruction.parts, constraintPart] }
}

function extractCitationHostname(url: string, title?: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.+$/, '')
    if (
      host &&
      host !== 'vertexaisearch.cloud.google.com' &&
      !host.endsWith('.vertexaisearch.cloud.google.com')
    ) {
      return host
    }
  } catch {
    // Fall through to title check
  }
  if (title) {
    const candidate = title
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/\.+$/, '')
    if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(candidate)) {
      return candidate
    }
  }
  return null
}

function matchesAnyDomain(hostname: string, domains: string[]): boolean {
  return domains.some(
    domain => hostname === domain || hostname.endsWith(`.${domain}`),
  )
}

export function isWebSearchCitationAllowed(
  url: string,
  title: string | undefined,
  domains?: GeminiWebSearchDomains,
): boolean {
  if (!domains) return true
  const hostname = extractCitationHostname(url, title)
  if (domains.blockedDomains?.length && hostname) {
    if (matchesAnyDomain(hostname, domains.blockedDomains)) return false
  }
  if (domains.allowedDomains?.length && hostname) {
    if (!matchesAnyDomain(hostname, domains.allowedDomains)) return false
  }
  return true
}

function isGeminiUrlRetrievalSuccess(status?: string): boolean {
  return (
    !status ||
    status === 'URL_RETRIEVAL_STATUS_SUCCESS' ||
    status === 'URL_RETRIEVAL_STATUS_UNSPECIFIED'
  )
}

function mapGeminiUrlRetrievalErrorCode(status?: string): string {
  switch (status) {
    case 'URL_RETRIEVAL_STATUS_UNSAFE':
      return 'url_not_allowed'
    case 'URL_RETRIEVAL_STATUS_PAYWALL':
      return 'url_not_accessible'
    case 'URL_RETRIEVAL_STATUS_ERROR':
    default:
      return 'unavailable'
  }
}

// --- Thinking Configuration (Gemini 2.5 thinkingBudget vs Gemini 3/4 thinkingLevel) ---

function isGemini25Model(model: string): boolean {
  return /^gemini-2\.5/i.test(model)
}

function isLegacyNonThinkingGeminiModel(model: string): boolean {
  return /^gemini-(?:1\.|2\.0)/i.test(model)
}

function effortToGeminiThinkingLevel(
  effort: unknown,
): 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH' | undefined {
  if (effort === 'none' || effort === 'minimal') return 'MINIMAL'
  if (effort === 'low') return 'LOW'
  if (effort === 'medium') return 'MEDIUM'
  if (
    effort === 'high' ||
    effort === 'xhigh' ||
    effort === 'max' ||
    effort === 'ultra' ||
    effort === 'ultracode' ||
    typeof effort === 'number'
  ) {
    return 'HIGH'
  }
  return undefined
}

function effortToGemini25ThinkingBudget(effort: unknown): number | undefined {
  if (effort === 'none') return 0
  if (effort === 'minimal') return 1024
  if (effort === 'low') return 4096
  if (effort === 'medium') return 10240
  if (
    effort === 'high' ||
    effort === 'xhigh' ||
    effort === 'max' ||
    effort === 'ultra' ||
    effort === 'ultracode' ||
    typeof effort === 'number'
  ) {
    return 24576
  }
  return undefined
}

export function buildGeminiThinkingConfig(
  model: string,
  thinking: unknown,
  effort: unknown,
): Record<string, unknown> | undefined {
  if (isLegacyNonThinkingGeminiModel(model)) {
    return undefined
  }
  const thinkingObj =
    thinking && typeof thinking === 'object'
      ? (thinking as { type?: string; budget_tokens?: number })
      : undefined
  const isDisabled = thinkingObj?.type === 'disabled' || effort === 'none'
  const alwaysOnPro = isGeminiAlwaysOnThinkingModel(model)

  if (isGemini25Model(model)) {
    // Gemini 2.5 Pro rejects thinkingBudget: 0 with HTTP 400 (minimum is 128).
    const minBudget = alwaysOnPro ? 128 : 0
    if (isDisabled) {
      return { thinkingBudget: minBudget }
    }
    if (
      thinkingObj?.type === 'enabled' &&
      typeof thinkingObj.budget_tokens === 'number'
    ) {
      return {
        includeThoughts: true,
        thinkingBudget: Math.max(minBudget, thinkingObj.budget_tokens),
      }
    }
    const effortBudget = effortToGemini25ThinkingBudget(effort)
    if (effortBudget !== undefined) {
      return {
        includeThoughts: true,
        thinkingBudget: Math.max(minBudget, effortBudget),
      }
    }
    if (thinkingObj?.type === 'adaptive' || thinkingObj?.type === 'enabled') {
      return { includeThoughts: true, thinkingBudget: -1 }
    }
    return undefined
  }

  // Gemini 3 / Gemini 4+: use thinkingLevel (mutually exclusive with thinkingBudget).
  // Gemini 3+/4+ Pro models require at least 'LOW' ('MINIMAL' is Flash-only).
  const minLevel = alwaysOnPro ? 'LOW' : 'MINIMAL'
  if (isDisabled) {
    return { thinkingLevel: minLevel }
  }
  const level = effortToGeminiThinkingLevel(effort)
  if (level) {
    const effectiveLevel =
      alwaysOnPro && level === 'MINIMAL' ? 'LOW' : level
    return {
      includeThoughts: true,
      thinkingLevel: effectiveLevel,
    }
  }
  if (
    thinkingObj?.type === 'enabled' &&
    typeof thinkingObj.budget_tokens === 'number'
  ) {
    const mappedLevel =
      thinkingObj.budget_tokens <= 2048
        ? 'LOW'
        : thinkingObj.budget_tokens <= 10240
          ? 'MEDIUM'
          : 'HIGH'
    return {
      includeThoughts: true,
      thinkingLevel: mappedLevel,
    }
  }
  if (thinkingObj?.type === 'adaptive' || thinkingObj?.type === 'enabled') {
    return { includeThoughts: true }
  }
  return undefined
}

// --- Usage Mapping (Gemini usageMetadata -> Anthropic BetaUsage) ---

export function geminiUsageToAnthropicUsage(
  usage?: {
    promptTokenCount?: number
    cachedContentTokenCount?: number
    candidatesTokenCount?: number
    thoughtsTokenCount?: number
    totalTokenCount?: number
  },
  webSearchRequests = 0,
  webFetchRequests = 0,
) {
  const cachedTokens = usage?.cachedContentTokenCount ?? 0
  const totalPromptTokens = usage?.promptTokenCount ?? 0
  // Gemini promptTokenCount includes cachedContentTokenCount, while Anthropic
  // input_tokens and cache_read_input_tokens are additive buckets.
  const inputTokens = Math.max(0, totalPromptTokens - cachedTokens)
  // Gemini bills thoughts tokens as output tokens alongside candidatesTokenCount.
  const outputTokens =
    (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0)

  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cachedTokens,
    server_tool_use: {
      web_search_requests: webSearchRequests,
      web_fetch_requests: webFetchRequests,
    },
    service_tier: 'standard',
    cache_creation: {
      ephemeral_1h_input_tokens: 0,
      ephemeral_5m_input_tokens: 0,
    },
  }
}

// --- Wire Prefix Cache Diagnostics ---

export type GeminiWireRequestSnapshot = {
  systemHash: string
  systemBytes: number
  toolsHash: string
  toolsBytes: number
  contentsHash: string
  contentsBytes: number
  contentsItemHashes: string[]
  contentsItemCount: number
  contentsCommonPrefixItems: number
  contentsAppendOnly: boolean
  explicitCacheName?: string
}

const geminiWireHashKey = randomBytes(32)

function hashGeminiWireValue(value: string): string {
  return createHmac('sha256', geminiWireHashKey)
    .update(value)
    .digest('hex')
    .slice(0, 16)
}

export function analyzeGeminiWireRequest(
  request: {
    systemInstruction?: unknown
    tools?: unknown[]
    contents: unknown[]
    cachedContent?: string
  },
  previous?: GeminiWireRequestSnapshot,
): GeminiWireRequestSnapshot {
  const serializedSystem = JSON.stringify(request.systemInstruction ?? null)
  const serializedTools = JSON.stringify(request.tools ?? [])
  const serializedContents = JSON.stringify(request.contents)
  const contentsItemHashes = request.contents.map(item =>
    hashGeminiWireValue(JSON.stringify(item)),
  )
  let contentsCommonPrefixItems = 0
  while (
    contentsCommonPrefixItems < contentsItemHashes.length &&
    contentsCommonPrefixItems < (previous?.contentsItemHashes.length ?? 0) &&
    contentsItemHashes[contentsCommonPrefixItems] ===
      previous?.contentsItemHashes[contentsCommonPrefixItems]
  ) {
    contentsCommonPrefixItems++
  }

  return {
    systemHash: hashGeminiWireValue(serializedSystem),
    systemBytes: Buffer.byteLength(serializedSystem),
    toolsHash: hashGeminiWireValue(serializedTools),
    toolsBytes: Buffer.byteLength(serializedTools),
    contentsHash: hashGeminiWireValue(serializedContents),
    contentsBytes: Buffer.byteLength(serializedContents),
    contentsItemHashes,
    contentsItemCount: request.contents.length,
    contentsCommonPrefixItems,
    contentsAppendOnly:
      previous !== undefined &&
      contentsCommonPrefixItems === previous.contentsItemCount &&
      request.contents.length >= previous.contentsItemCount,
    ...(request.cachedContent && { explicitCacheName: request.cachedContent }),
  }
}

function formatGeminiWireRequestSnapshot(
  snapshot: GeminiWireRequestSnapshot,
): string {
  return [
    `system=${snapshot.systemHash}/${snapshot.systemBytes}B`,
    `tools=${snapshot.toolsHash}/${snapshot.toolsBytes}B`,
    `contents=${snapshot.contentsHash}/${snapshot.contentsBytes}B/${snapshot.contentsItemCount}`,
    `commonPrefixItems=${snapshot.contentsCommonPrefixItems}`,
    `appendOnly=${snapshot.contentsAppendOnly}`,
    ...(snapshot.explicitCacheName
      ? [`cachedContent=${snapshot.explicitCacheName}`]
      : []),
  ].join(' ')
}

const wireRequestSnapshots = new Map<string, GeminiWireRequestSnapshot>()
const MAX_WIRE_REQUEST_SNAPSHOTS = 100

function updateGeminiWireRequestSnapshot(
  key: string,
  request: {
    systemInstruction?: unknown
    tools?: unknown[]
    contents: unknown[]
    cachedContent?: string
  },
): GeminiWireRequestSnapshot {
  const snapshot = analyzeGeminiWireRequest(
    request,
    wireRequestSnapshots.get(key),
  )
  wireRequestSnapshots.delete(key)
  wireRequestSnapshots.set(key, snapshot)
  if (wireRequestSnapshots.size > MAX_WIRE_REQUEST_SNAPSHOTS) {
    wireRequestSnapshots.delete(wireRequestSnapshots.keys().next().value!)
  }
  return snapshot
}

// --- Optional Explicit Context Caching (Gemini 2.5 / 3 opt-in) ---

type ExplicitCacheEntry = {
  name: string
  expiresAtMs: number
}

const explicitContextCaches = new Map<string, ExplicitCacheEntry>()
const explicitCacheUnsupportedKeys = new Set<string>()
const MAX_EXPLICIT_CACHE_ENTRIES = 32
const EXPLICIT_CACHE_REFRESH_BUFFER_MS = 30_000

function isExplicitContextCacheModelEligible(model: string): boolean {
  // Gemini 4 models only support implicit caching and reject cachedContents.
  return /^gemini-(?:2\.5|3)/i.test(model)
}

function getExplicitCacheTtl(): string {
  const configured = process.env.CLAUDE_CODE_GEMINI_CACHE_TTL?.trim()
  if (configured && /^\d+s$/.test(configured)) {
    return configured
  }
  return '300s'
}

export function clearGeminiExplicitCacheForTesting(): void {
  explicitContextCaches.clear()
  explicitCacheUnsupportedKeys.clear()
}

async function resolveExplicitCachedContent(params: {
  apiBase: string
  model: string
  headers: Record<string, string>
  systemInstruction?: { parts: Array<{ text: string }> }
  tools?: Array<Record<string, unknown>>
  toolConfig?: Record<string, unknown>
  signal: AbortSignal
  fetchImpl: typeof fetch
}): Promise<string | undefined> {
  if (!isEnvTruthy(process.env.CLAUDE_CODE_GEMINI_EXPLICIT_CACHE)) {
    return undefined
  }
  if (!isExplicitContextCacheModelEligible(params.model)) {
    return undefined
  }
  if (!params.systemInstruction && !params.tools?.length) {
    return undefined
  }

  const keyMaterial = JSON.stringify({
    apiBase: params.apiBase,
    model: params.model,
    systemInstruction: params.systemInstruction ?? null,
    tools: params.tools ?? null,
    toolConfig: params.toolConfig ?? null,
  })
  const cacheKey = createHash('sha256').update(keyMaterial).digest('hex')
  if (explicitCacheUnsupportedKeys.has(cacheKey)) {
    return undefined
  }

  const existing = explicitContextCaches.get(cacheKey)
  if (
    existing &&
    existing.expiresAtMs - EXPLICIT_CACHE_REFRESH_BUFFER_MS > Date.now()
  ) {
    return existing.name
  }

  const ttl = getExplicitCacheTtl()
  const ttlSeconds = parseInt(ttl, 10) || 300
  const body = JSON.stringify({
    model: `models/${params.model}`,
    ...(params.systemInstruction && {
      systemInstruction: params.systemInstruction,
    }),
    ...(params.tools && { tools: params.tools }),
    ...(params.toolConfig && { toolConfig: params.toolConfig }),
    ttl,
  })

  try {
    const resp = await params.fetchImpl(`${params.apiBase}/cachedContents`, {
      ...getProxyFetchOptions(),
      method: 'POST',
      headers: params.headers,
      body,
      signal: params.signal,
    })
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '')
      logForDebugging(
        `[Gemini Compat] Explicit cache creation skipped (${resp.status}): ${errText.slice(0, 200)}`,
      )
      if (resp.status === 400 || resp.status === 404 || resp.status === 405) {
        explicitCacheUnsupportedKeys.add(cacheKey)
      }
      return undefined
    }
    const data = (await resp.json()) as {
      name?: string
      expireTime?: string
    }
    if (typeof data.name !== 'string' || !data.name) return undefined
    const parsedExpire = data.expireTime ? Date.parse(data.expireTime) : NaN
    const expiresAtMs = Number.isFinite(parsedExpire)
      ? parsedExpire
      : Date.now() + ttlSeconds * 1000
    explicitContextCaches.delete(cacheKey)
    explicitContextCaches.set(cacheKey, { name: data.name, expiresAtMs })
    if (explicitContextCaches.size > MAX_EXPLICIT_CACHE_ENTRIES) {
      explicitContextCaches.delete(explicitContextCaches.keys().next().value!)
    }
    logForDebugging(`[Gemini Compat] Created explicit cache ${data.name}`)
    return data.name
  } catch (error) {
    logForDebugging(
      `[Gemini Compat] Explicit cache creation failed, falling back to implicit cache: ${error instanceof Error ? error.message : String(error)}`,
    )
    return undefined
  }
}

// --- SSE Streaming Adapter ---

class GeminiSSEStream implements AsyncIterable<BetaRawMessageStreamEvent> {
  private events: BetaRawMessageStreamEvent[] = []
  private resolve: (() => void) | null = null
  private done = false
  private error: Error | null = null
  responseHeaders = new Headers()

  constructor(
    readonly controller: AbortController,
    private readonly onDone: () => void,
  ) {}

  push(event: BetaRawMessageStreamEvent) {
    this.events.push(event)
    if (this.resolve) {
      this.resolve()
      this.resolve = null
    }
  }

  finish() {
    this.done = true
    this.onDone()
    if (this.resolve) {
      this.resolve()
      this.resolve = null
    }
  }

  fail(err: Error) {
    this.error = err
    this.done = true
    this.onDone()
    if (this.resolve) {
      this.resolve()
      this.resolve = null
    }
  }

  async *[Symbol.asyncIterator](): AsyncIterator<BetaRawMessageStreamEvent> {
    while (true) {
      while (this.events.length > 0) yield this.events.shift()!
      if (this.done) {
        if (this.error) throw this.error
        return
      }
      await new Promise<void>(r => {
        this.resolve = r
      })
    }
  }
}

function parseGeminiErrorMessage(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as
      | { error?: { message?: string; status?: string } }
      | Array<{ error?: { message?: string; status?: string } }>
    const err = Array.isArray(parsed) ? parsed[0]?.error : parsed?.error
    if (err?.message) {
      return err.status ? `${err.status}: ${err.message}` : err.message
    }
  } catch {
    // Non-JSON error body
  }
  return rawBody
}

function mapGeminiFinishReason(
  finishReason: string | undefined,
  sawToolUse: boolean,
): string {
  if (sawToolUse) return 'tool_use'
  switch (finishReason) {
    case 'MAX_TOKENS':
      return 'max_tokens'
    case 'SAFETY':
    case 'RECITATION':
    case 'PROHIBITED_CONTENT':
    case 'BLOCKLIST':
    case 'SPII':
    case 'IMAGE_SAFETY':
      return 'refusal'
    case 'STOP':
    default:
      return 'end_turn'
  }
}

async function fetchGeminiWithRetry(
  url: string,
  headers: Record<string, string>,
  body: string,
  maxRetries: number,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<Response> {
  let lastError: Error | null = null
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetchImpl(url, {
        ...getProxyFetchOptions(),
        method: 'POST',
        headers,
        body,
        signal,
      })
      if (resp.ok) return resp

      const errText = await resp.text()
      const detail = parseGeminiErrorMessage(errText)
      lastError = new HttpResponseError(
        resp.status,
        `Gemini API ${resp.status}: ${detail}`,
        resp.headers,
      )
      if (resp.status < 500 || attempt >= maxRetries) {
        throw lastError
      }
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      if (lastError instanceof HttpResponseError && lastError.status < 500) {
        throw lastError
      }
      if (signal.aborted || attempt >= maxRetries) {
        throw lastError
      }
    }
  }
  throw lastError ?? new Error('Gemini API request failed')
}

async function connectGeminiSSE(options: {
  url: string
  model: string
  headers: Record<string, string>
  body: string
  maxRetries: number
  controller: AbortController
  fetchImpl: typeof fetch
  webSearchDomains?: GeminiWebSearchDomains
  onDone?: () => void
}): Promise<GeminiSSEStream> {
  const stream = new GeminiSSEStream(
    options.controller,
    options.onDone ?? (() => {}),
  )

  let blockIndex = 0
  let openBlockType: 'thinking' | 'text' | null = null
  let sawToolUse = false
  let syntheticCallCounter = 0
  let lastFinishReason: string | undefined
  let latestUsageMetadata:
    | {
        promptTokenCount?: number
        cachedContentTokenCount?: number
        candidatesTokenCount?: number
        thoughtsTokenCount?: number
        totalTokenCount?: number
      }
    | undefined

  const webSearchQueries: string[] = []
  const webSearchCitations: Array<{
    type: 'web_search_result'
    url: string
    title: string
  }> = []
  const seenCitationUrls = new Set<string>()
  const seenSearchQueries = new Set<string>()
  const urlContextEntries = new Map<
    string,
    { retrievedUrl: string; status?: string }
  >()

  const closeCurrentBlock = () => {
    if (openBlockType === null) return
    stream.push({ type: 'content_block_stop', index: blockIndex } as any)
    blockIndex++
    openBlockType = null
  }

  const processEventData = (rawData: string): boolean => {
    const trimmed = rawData.trim()
    if (!trimmed || trimmed === '[DONE]') return false

    let chunk: any
    try {
      chunk = JSON.parse(trimmed)
    } catch {
      return false
    }

    if (chunk?.error) {
      const code =
        typeof chunk.error.code === 'number' ? chunk.error.code : 500
      const msg = chunk.error.message || 'Gemini stream error'
      stream.fail(new HttpResponseError(code, `Gemini API ${code}: ${msg}`))
      return true
    }

    if (chunk?.usageMetadata) {
      latestUsageMetadata = chunk.usageMetadata
    }

    if (chunk?.promptFeedback?.blockReason && !chunk?.candidates?.length) {
      stream.fail(
        new Error(
          `Gemini API blocked prompt: ${chunk.promptFeedback.blockReason}`,
        ),
      )
      return true
    }

    const candidate = chunk?.candidates?.[0]
    if (!candidate) return false

    if (typeof candidate.finishReason === 'string') {
      lastFinishReason = candidate.finishReason
    }

    // Extract Google Search grounding metadata if present
    const grounding = candidate.groundingMetadata
    if (grounding && typeof grounding === 'object') {
      if (Array.isArray(grounding.webSearchQueries)) {
        for (const q of grounding.webSearchQueries) {
          if (typeof q === 'string' && q && !seenSearchQueries.has(q)) {
            seenSearchQueries.add(q)
            webSearchQueries.push(q)
          }
        }
      }
      if (Array.isArray(grounding.groundingChunks)) {
        for (const gChunk of grounding.groundingChunks) {
          const uri = gChunk?.web?.uri
          const title =
            typeof gChunk?.web?.title === 'string' && gChunk.web.title
              ? gChunk.web.title
              : undefined
          if (
            typeof uri === 'string' &&
            uri &&
            !seenCitationUrls.has(uri) &&
            isWebSearchCitationAllowed(uri, title, options.webSearchDomains)
          ) {
            seenCitationUrls.add(uri)
            webSearchCitations.push({
              type: 'web_search_result',
              url: uri,
              title: title ?? uri,
            })
          }
        }
      }
    }

    // Extract Gemini URL Context metadata if present
    const urlContextMeta = candidate.urlContextMetadata
    if (urlContextMeta && typeof urlContextMeta === 'object') {
      const entries = urlContextMeta.urlMetadata
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          const retrievedUrl = entry?.retrievedUrl
          if (typeof retrievedUrl !== 'string' || !retrievedUrl) continue
          const status =
            typeof entry?.urlRetrievalStatus === 'string'
              ? entry.urlRetrievalStatus
              : undefined
          const existing = urlContextEntries.get(retrievedUrl)
          if (!existing || (status && status !== 'URL_RETRIEVAL_STATUS_UNSPECIFIED')) {
            urlContextEntries.set(retrievedUrl, { retrievedUrl, status })
          }
        }
      }
    }

    const parts = candidate.content?.parts
    if (!Array.isArray(parts)) return false

    for (const part of parts) {
      if (!part || typeof part !== 'object') continue

      if (part.thought === true) {
        if (openBlockType !== 'thinking') {
          closeCurrentBlock()
          openBlockType = 'thinking'
          stream.push({
            type: 'content_block_start',
            index: blockIndex,
            content_block: {
              type: 'thinking',
              thinking: '',
              signature: '',
              geminiThought: true,
            },
          } as any)
        }
        if (typeof part.text === 'string' && part.text.length > 0) {
          stream.push({
            type: 'content_block_delta',
            index: blockIndex,
            delta: { type: 'thinking_delta', thinking: part.text },
          } as any)
        }
        if (
          typeof part.thoughtSignature === 'string' &&
          part.thoughtSignature.length > 0
        ) {
          stream.push({
            type: 'content_block_delta',
            index: blockIndex,
            delta: {
              type: 'signature_delta',
              signature: part.thoughtSignature,
            },
          } as any)
        }
      } else if (part.functionCall && typeof part.functionCall === 'object') {
        closeCurrentBlock()
        sawToolUse = true
        const fc = part.functionCall as {
          id?: string
          name?: string
          args?: unknown
        }
        const callId =
          typeof fc.id === 'string' && fc.id.length > 0
            ? fc.id
            : `${SYNTHETIC_CALL_ID_PREFIX}${++syntheticCallCounter}`
        const signature =
          typeof part.thoughtSignature === 'string' &&
          part.thoughtSignature.length > 0
            ? part.thoughtSignature
            : undefined
        stream.push({
          type: 'content_block_start',
          index: blockIndex,
          content_block: {
            type: 'tool_use',
            id: callId,
            name: fc.name || '',
            input: '',
            ...(signature && { geminiThoughtSignature: signature }),
          },
        } as any)
        stream.push({
          type: 'content_block_delta',
          index: blockIndex,
          delta: {
            type: 'input_json_delta',
            partial_json: JSON.stringify(ensurePlainObjectArgs(fc.args)),
          },
        } as any)
        stream.push({ type: 'content_block_stop', index: blockIndex } as any)
        blockIndex++
      } else if (typeof part.text === 'string') {
        const signature =
          typeof part.thoughtSignature === 'string' &&
          part.thoughtSignature.length > 0
            ? part.thoughtSignature
            : undefined

        if (part.text.length > 0) {
          if (openBlockType !== 'text' || signature) {
            closeCurrentBlock()
            openBlockType = 'text'
            stream.push({
              type: 'content_block_start',
              index: blockIndex,
              content_block: {
                type: 'text',
                text: '',
                ...(signature && { geminiThoughtSignature: signature }),
              },
            } as any)
          }
          stream.push({
            type: 'content_block_delta',
            index: blockIndex,
            delta: { type: 'text_delta', text: part.text },
          } as any)
          if (signature) {
            closeCurrentBlock()
          }
        } else if (signature) {
          // Signature-only trailing part: preserve in a geminiThought block so next turn replays it.
          closeCurrentBlock()
          stream.push({
            type: 'content_block_start',
            index: blockIndex,
            content_block: {
              type: 'thinking',
              thinking: '',
              signature: '',
              geminiThought: true,
            },
          } as any)
          stream.push({
            type: 'content_block_delta',
            index: blockIndex,
            delta: { type: 'signature_delta', signature },
          } as any)
          stream.push({ type: 'content_block_stop', index: blockIndex } as any)
          blockIndex++
        }
      }
    }
    return false
  }

  stream.push({
    type: 'message_start',
    message: {
      id: `msg_gemini_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      model: options.model,
      content: [],
      container: null,
      context_management: null,
      stop_reason: null,
      stop_sequence: null,
      usage: geminiUsageToAnthropicUsage(),
    },
  } as any)

  try {
    const resp = await fetchGeminiWithRetry(
      options.url,
      options.headers,
      options.body,
      options.maxRetries,
      options.controller.signal,
      options.fetchImpl,
    )
    resp.headers.forEach((value, name) => {
      stream.responseHeaders.set(name, value)
    })

    const reader = resp.body?.getReader()
    if (!reader) {
      stream.fail(new Error('Gemini API returned no response body'))
      return stream
    }

    const decoder = new TextDecoder()
    let buffer = ''
    let eventDataLines: string[] = []

    ;(async () => {
      try {
        while (true) {
          const { done: readerDone, value } = await reader.read()
          if (readerDone) {
            buffer += decoder.decode()
          } else {
            buffer += decoder.decode(value, { stream: true })
          }

          const lines = buffer.split(/\r?\n/)
          buffer = readerDone ? '' : (lines.pop() ?? '')

          for (const line of lines) {
            if (line === '') {
              if (eventDataLines.length > 0) {
                const failed = processEventData(eventDataLines.join('\n'))
                eventDataLines = []
                if (failed) return
              }
              continue
            }
            if (line.startsWith('data:')) {
              eventDataLines.push(line.slice(5).trimStart())
            }
          }

          if (readerDone) {
            if (eventDataLines.length > 0) {
              const failed = processEventData(eventDataLines.join('\n'))
              eventDataLines = []
              if (failed) return
            }
            break
          }
        }

        closeCurrentBlock()

        // Emit Google Search grounding blocks when web search was performed.
        if (webSearchQueries.length > 0 || webSearchCitations.length > 0) {
          const searchToolId = `srvtoolu_gemini_search_${Date.now()}`
          stream.push({
            type: 'content_block_start',
            index: blockIndex,
            content_block: {
              type: 'server_tool_use',
              id: searchToolId,
              name: 'web_search',
              input: '',
            },
          } as any)
          stream.push({
            type: 'content_block_delta',
            index: blockIndex,
            delta: {
              type: 'input_json_delta',
              partial_json: JSON.stringify({
                query: webSearchQueries[0] ?? '',
              }),
            },
          } as any)
          stream.push({ type: 'content_block_stop', index: blockIndex } as any)
          blockIndex++

          stream.push({
            type: 'content_block_start',
            index: blockIndex,
            content_block: {
              type: 'web_search_tool_result',
              tool_use_id: searchToolId,
              content: webSearchCitations,
            },
          } as any)
          stream.push({ type: 'content_block_stop', index: blockIndex } as any)
          blockIndex++
        }

        // Emit Gemini URL Context blocks when server-side URL retrieval occurred.
        const urlContextList = [...urlContextEntries.values()]
        let successfulUrlFetches = 0
        for (let i = 0; i < urlContextList.length; i++) {
          const entry = urlContextList[i]!
          const fetchToolId = `srvtoolu_gemini_fetch_${Date.now()}_${i}`
          const ok = isGeminiUrlRetrievalSuccess(entry.status)
          if (ok) successfulUrlFetches++

          stream.push({
            type: 'content_block_start',
            index: blockIndex,
            content_block: {
              type: 'server_tool_use',
              id: fetchToolId,
              name: 'web_fetch',
              input: '',
            },
          } as any)
          stream.push({
            type: 'content_block_delta',
            index: blockIndex,
            delta: {
              type: 'input_json_delta',
              partial_json: JSON.stringify({ url: entry.retrievedUrl }),
            },
          } as any)
          stream.push({ type: 'content_block_stop', index: blockIndex } as any)
          blockIndex++

          stream.push({
            type: 'content_block_start',
            index: blockIndex,
            content_block: {
              type: 'web_fetch_tool_result',
              tool_use_id: fetchToolId,
              content: ok
                ? {
                    type: 'web_fetch_result',
                    url: entry.retrievedUrl,
                    retrieved_at: null,
                    content: {
                      type: 'document',
                      source: {
                        type: 'text',
                        media_type: 'text/plain',
                        data: '',
                      },
                    },
                  }
                : {
                    type: 'web_fetch_tool_result_error',
                    error_code: mapGeminiUrlRetrievalErrorCode(entry.status),
                  },
            },
          } as any)
          stream.push({ type: 'content_block_stop', index: blockIndex } as any)
          blockIndex++
        }

        const usage = geminiUsageToAnthropicUsage(
          latestUsageMetadata,
          webSearchQueries.length > 0 ? webSearchQueries.length : 0,
          successfulUrlFetches,
        )
        const stopReason = mapGeminiFinishReason(lastFinishReason, sawToolUse)
        stream.push({
          type: 'message_delta',
          delta: { stop_reason: stopReason, stop_sequence: null },
          usage,
        } as any)
        stream.push({ type: 'message_stop' } as any)
        stream.finish()
      } catch (error) {
        stream.fail(error instanceof Error ? error : new Error(String(error)))
      }
    })()
  } catch (error) {
    stream.fail(error instanceof Error ? error : new Error(String(error)))
  }

  return stream
}

// --- Main: Create duck-typed Anthropic client for Gemini ---

export function createGeminiCompatClient(options: {
  apiKey: string
  baseUrl?: string
  maxRetries: number
  timeout: number
  defaultHeaders?: Record<string, string>
  fetchOverride?: typeof fetch
  sessionKey?: string
}): Anthropic {
  const apiBase = getGeminiApiBaseURL(options.baseUrl)
  const fetchImpl = options.fetchOverride ?? globalThis.fetch
  const customHeaders = getCustomHeaders()
  const headers = buildGeminiHeaders(options.apiKey, {
    ...options.defaultHeaders,
    ...customHeaders,
  })

  logForDebugging(`[Gemini Compat] SSE client → ${apiBase}`)

  const wireRequestKey = options.sessionKey ?? apiBase
  const logWireRequest = (request: {
    systemInstruction?: unknown
    tools?: unknown[]
    contents: unknown[]
    cachedContent?: string
  }) => {
    if (!isDebugMode() && !isAnt()) return
    try {
      const snapshot = updateGeminiWireRequestSnapshot(wireRequestKey, request)
      logForDebugging(
        `[Gemini Compat] Wire prefix ${formatGeminiWireRequestSnapshot(snapshot)}`,
      )
    } catch (error) {
      logForDebugging(
        `[Gemini Compat] Wire prefix analysis failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  const messagesProxy = {
    async countTokens(
      params: any,
      requestOptions?: { signal?: AbortSignal },
    ): Promise<{ input_tokens: number }> {
      const model = normalizeGeminiModelId(params.model)
      const contents = anthropicMessagesToGeminiContents(params.messages ?? [])
      const systemInstruction = serializeGeminiSystemInstruction(params.system)
      const { tools } = anthropicToolsToGeminiTools(params.tools)

      const countBody = {
        contents:
          contents.length > 0
            ? contents
            : [{ role: 'user', parts: [{ text: ' ' }] }],
        ...(systemInstruction && { systemInstruction }),
        ...(tools && { tools }),
      }

      try {
        const resp = await fetchImpl(
          `${apiBase}/models/${encodeURIComponent(model)}:countTokens`,
          {
            ...getProxyFetchOptions(),
            method: 'POST',
            headers,
            body: JSON.stringify(countBody),
            signal: requestOptions?.signal,
          },
        )
        if (resp.ok) {
          const data = (await resp.json()) as { totalTokens?: number }
          if (typeof data.totalTokens === 'number' && data.totalTokens >= 0) {
            return { input_tokens: data.totalTokens }
          }
        }
      } catch (error) {
        logForDebugging(
          `[Gemini Compat] countTokens endpoint failed, falling back to heuristic: ${error instanceof Error ? error.message : String(error)}`,
        )
      }

      const serialized = JSON.stringify(countBody)
      return { input_tokens: Math.max(1, Math.ceil(serialized.length / 4)) }
    },

    create(params: any, requestOptions?: { signal?: AbortSignal }): any {
      const model = normalizeGeminiModelId(params.model)
      const contents = anthropicMessagesToGeminiContents(params.messages ?? [])
      const { tools, hasFunctions, webSearchDomains } =
        anthropicToolsToGeminiTools(params.tools)
      const systemInstruction = appendWebSearchDomainInstructions(
        serializeGeminiSystemInstruction(params.system),
        webSearchDomains,
      )
      const toolConfig = anthropicToolChoiceToGeminiToolConfig(
        params.tool_choice,
        hasFunctions,
      )
      const thinkingConfig = buildGeminiThinkingConfig(
        model,
        params.thinking,
        params.output_config?.effort,
      )
      const responseFormat = buildGeminiResponseFormatConfig(
        params.output_config,
      )

      const generationConfig: Record<string, unknown> = {}
      if (typeof params.max_tokens === 'number' && params.max_tokens > 0) {
        generationConfig.maxOutputTokens = params.max_tokens
      }
      if (typeof params.temperature === 'number') {
        generationConfig.temperature = params.temperature
      }
      if (
        Array.isArray(params.stop_sequences) &&
        params.stop_sequences.length > 0
      ) {
        generationConfig.stopSequences = params.stop_sequences
      }
      if (thinkingConfig) {
        generationConfig.thinkingConfig = thinkingConfig
      }
      if (responseFormat) {
        generationConfig.responseMimeType = responseFormat.responseMimeType
        if (responseFormat.responseSchema) {
          generationConfig.responseSchema = responseFormat.responseSchema
        }
      }

      const controller = new AbortController()
      const timeout = setTimeout(
        () =>
          controller.abort(
            new Error(`Request timed out after ${options.timeout}ms`),
          ),
        options.timeout,
      )
      timeout.unref()
      if (requestOptions?.signal?.aborted) {
        controller.abort(requestOptions.signal.reason)
      } else {
        requestOptions?.signal?.addEventListener(
          'abort',
          () => controller.abort(requestOptions.signal?.reason),
          { once: true },
        )
      }

      const startStream = async () => {
        const cachedContent = await resolveExplicitCachedContent({
          apiBase,
          model,
          headers,
          systemInstruction,
          tools,
          toolConfig,
          signal: controller.signal,
          fetchImpl,
        })

        // Gemini rejects systemInstruction/tools/toolConfig when cachedContent is set.
        const payload: Record<string, unknown> = {
          contents,
          ...(cachedContent
            ? { cachedContent }
            : {
                ...(systemInstruction && { systemInstruction }),
                ...(tools && { tools }),
                ...(toolConfig && { toolConfig }),
              }),
          ...(Object.keys(generationConfig).length > 0 && {
            generationConfig,
          }),
        }

        logWireRequest({
          systemInstruction,
          tools,
          contents,
          cachedContent,
        })
        logForDebugging(
          `[Gemini Compat] streamGenerateContent model=${model} cachedContent=${cachedContent ?? 'implicit'}`,
        )

        const streamUrl = `${apiBase}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
        return connectGeminiSSE({
          url: streamUrl,
          model,
          headers,
          body: JSON.stringify(payload),
          maxRetries: options.maxRetries,
          controller,
          fetchImpl,
          webSearchDomains,
          onDone: () => clearTimeout(timeout),
        })
      }

      if (params.stream) {
        const promise = startStream()
        return {
          then: (resolve: any, reject: any) => promise.then(resolve, reject),
          catch: (reject: any) => promise.catch(reject),
          withResponse: () =>
            promise.then(data => ({
              data,
              response: new Response(null, { headers: data.responseHeaders }),
              request_id: `req_gemini_${Date.now()}`,
            })),
        }
      }

      // Non-streaming: collect SSE events into an Anthropic BetaMessage
      const promise = (async () => {
        const adapter = await startStream()
        const blocks = new Map<number, any>()
        const inputJson = new Map<number, string>()
        let stopReason = 'end_turn'
        let usage = geminiUsageToAnthropicUsage()

        for await (const event of adapter) {
          const e = event as any
          if (e.type === 'content_block_start') {
            blocks.set(e.index, { ...e.content_block })
          } else if (e.type === 'content_block_delta') {
            const block = blocks.get(e.index)
            if (e.delta?.type === 'text_delta' && block?.type === 'text') {
              block.text += e.delta.text
            } else if (
              e.delta?.type === 'thinking_delta' &&
              block?.type === 'thinking'
            ) {
              block.thinking += e.delta.thinking
            } else if (
              e.delta?.type === 'signature_delta' &&
              block?.type === 'thinking'
            ) {
              block.signature = e.delta.signature
            } else if (e.delta?.type === 'input_json_delta') {
              inputJson.set(
                e.index,
                (inputJson.get(e.index) ?? '') + e.delta.partial_json,
              )
            }
          } else if (e.type === 'message_delta') {
            stopReason = e.delta?.stop_reason || 'end_turn'
            usage = e.usage ?? usage
          }
        }

        const content = [...blocks.entries()]
          .sort(([left], [right]) => left - right)
          .map(([index, block]) => {
            if (
              block.type !== 'tool_use' &&
              block.type !== 'server_tool_use'
            ) {
              return block
            }
            return {
              ...block,
              input: safeJsonParse(inputJson.get(index) ?? ''),
            }
          })

        return {
          id: `msg_gemini_${Date.now()}`,
          type: 'message',
          role: 'assistant',
          model,
          content,
          container: null,
          context_management: null,
          stop_reason: stopReason,
          stop_sequence: null,
          usage,
        }
      })().finally(() => clearTimeout(timeout))

      return {
        then: (resolve: any, reject: any) => promise.then(resolve, reject),
        catch: (reject: any) => promise.catch(reject),
        withResponse: () =>
          promise.then(data => ({
            data,
            response: new Response(),
            request_id: `req_gemini_${Date.now()}`,
          })),
      }
    },
  }

  return {
    beta: { messages: messagesProxy },
    messages: messagesProxy,
  } as unknown as Anthropic
}

function safeJsonParse(str: string): unknown {
  try {
    return JSON.parse(str)
  } catch {
    return str
  }
}
