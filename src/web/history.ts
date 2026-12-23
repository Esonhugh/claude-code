import { randomUUID, type UUID } from 'crypto'
import { cp, readdir, readFile, rm, writeFile } from 'fs/promises'
import { dirname, join, sep } from 'path'
import { deriveFirstPrompt } from '../commands/branch/branch.js'
import { forkName } from '../commands/fork/fork.js'
import { selectableUserMessagesFilter } from '../components/MessageSelector.js'
import type { ContentReplacementRecord } from '../utils/toolResultStorage.js'
import type { Message } from '../types/message.js'
import { isENOENT } from '../utils/errors.js'
import { listSessionsImpl } from '../utils/listSessionsImpl.js'
import type { TranscriptMessage } from '../types/logs.js'
import {
  applyPreservedSegmentRelinks,
  buildConversationChain,
  findLatestMessage,
  loadTranscriptFile,
  loadTranscriptFromFile,
  saveCustomTitle,
} from '../utils/sessionStorage.js'
import { resolveSessionFilePath } from '../utils/sessionStoragePortable.js'
import { formatTeammateMessages } from '../utils/teammateMailbox.js'

export const AGENT_ID = /^[\w-]{1,100}$/

export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export type HistoryEntry = {
  id: string
  title: string
  cwd?: string
  lastModified: number
}

/** Sessions across all projects, newest first. */
export async function listHistory(
  offset: number,
  limit: number,
): Promise<HistoryEntry[]> {
  const sessions = await listSessionsImpl({ offset, limit })
  return sessions.map(s => ({
    id: s.sessionId,
    title: s.customTitle || s.summary || s.firstPrompt || s.sessionId,
    cwd: s.cwd,
    lastModified: s.lastModified,
  }))
}

type ContentBlock = { type?: string; text?: string }

const LOCAL_COMMAND = /^<(command-name|command-message|local-command-stdout|local-command-stderr)>/

/** Hook outcomes the TUI shows as a line; the page reads them as it reads a live `hook_response`. */
const HOOK_NOTICES = new Set(['hook_blocking_error', 'hook_non_blocking_error', 'hook_stopped_continuation', 'hook_system_message'])

function hookNotice(m: Record<string, unknown>): Record<string, unknown> {
  const a = m.attachment as { type: string; hookName?: string; hookEvent?: string; blockingError?: { blockingError?: string }; message?: string; content?: string }
  const outcome =
    a.type === 'hook_blocking_error'
      ? { exit_code: 2, stderr: a.blockingError?.blockingError ?? '' }
      : a.type === 'hook_non_blocking_error'
        ? { outcome: 'error' }
        : { outcome: 'success', stdout: JSON.stringify(a.type === 'hook_stopped_continuation' ? { continue: false, stopReason: a.message } : { systemMessage: a.content }) }
  return { type: 'system', subtype: 'hook_notice', uuid: m.uuid, hook_name: a.hookName, hook_event: a.hookEvent, ...outcome }
}

function isVisible(message: Record<string, unknown>, sidechain = false): boolean {
  if (message.type === 'assistant') return true
  // The compaction divider and the summary under it.
  if (message.type === 'system') {
    return message.subtype === 'compact_boundary' || message.subtype === 'scheduled_task_fire' || (message.subtype === 'local_command' && typeof message.content === 'string')
  }
  if (message.type === 'user' && message.isCompactSummary) return true
  if (message.type === 'attachment') {
    const attachment = message.attachment as { type?: string; commandMode?: string } | undefined
    // A message the user sent mid-turn, fed to the model between tool calls.
    // A task ending the model read mid-turn: the page notes it where it happened.
    if (attachment?.type === 'queued_command') return ['prompt', 'task-notification'].includes(attachment.commandMode ?? 'prompt')
    // Teammate messages the lead read between tool calls.
    if (attachment?.type === 'teammate_mailbox') return true
    return attachment?.type === 'goal_status' || HOOK_NOTICES.has(attachment?.type ?? '')
  }
  // A channel message is meta to the model; the person sees it, as in the TUI.
  if (message.type === 'user' && (message.origin as { kind?: unknown } | undefined)?.kind === 'channel') return true
  // So is a message another Claude session sent (`<cross-session-message>`).
  if (message.type === 'user' && (message.origin as { kind?: unknown } | undefined)?.kind === 'peer') return true
  const inner = message.message as { content?: unknown } | undefined
  const content = inner?.content
  // A worker woken by its own background task reads the ending as a meta prompt.
  if (sidechain && message.type === 'user' && message.isMeta && typeof content === 'string' && content.startsWith('<task-notification>')) return true
  if (message.type !== 'user' || message.isMeta) {
    return false
  }
  // Slash commands and their local output show like the TUI's `> /model` and `⎿` lines.
  // A task ending the coordinator read: the page notes it where it happened.
  if (typeof content === 'string') return !content.startsWith('<') || LOCAL_COMMAND.test(content) || content.startsWith('<task-notification>')
  if (!Array.isArray(content)) return false
  // Tool results render inside the assistant's tool card.
  return (content as ContentBlock[]).some(
    b =>
      b.type === 'tool_result' ||
      b.type === 'image' ||
      (b.type === 'text' && !b.text?.startsWith('<')),
  )
}

/**
 * The visible main-chain messages of a session, shaped like stream-json so
 * the page folds them with the same reducer it uses for live output. Pages
 * backwards: `before` is an index into the full list.
 */
export async function readTranscript(
  id: string,
  before: number | undefined,
  limit: number,
): Promise<
  | {
      messages: Record<string, unknown>[]
      start: number
      total: number
      cwd?: string
      title?: string
      /** With the newest page: the prompts a resumed session's /rewind lists. */
      rewindPoints?: string[]
      sessionMode?: 'coordinator'
    }
  | undefined
> {
  const found = await resolveSessionFilePath(id)
  if (!found) return undefined
  const log = await loadTranscriptFile(found.filePath, { keepPreCompact: true })
  const leaf = findLatestMessage(log.messages.values(), m => log.leafUuids.has(m.uuid))
  if (!leaf) return undefined
  const chain = wholeChain(log.messages, trailingVisibleLeaf(log.messages, leaf))
  const { messages, start, total } = toStreamJsonPage(chain, false, before, limit)
  let chainCwd: string | undefined
  for (let i = chain.length - 1; i >= 0; i--) {
    const candidate = (chain[i] as { cwd?: unknown } | undefined)?.cwd
    if (typeof candidate === 'string' && candidate) {
      chainCwd = candidate
      break
    }
  }
  const sessionMode = log.modes.get(leaf.sessionId as UUID)
  return {
    messages,
    start,
    total,
    cwd: chainCwd ?? found.projectPath,
    title: log.customTitles.get(leaf.sessionId as UUID) ?? log.summaries.get(leaf.uuid),
    ...(sessionMode === 'coordinator' && { sessionMode: 'coordinator' as const }),
    ...(before === undefined && { rewindPoints: resumedRewindPoints(log.messages, leaf.uuid) }),
  }
}

/** What --resume loads (no pre-compact messages), filtered as /rewind lists it, computed from the already-loaded map. */
function resumedRewindPoints(allMessages: Map<UUID, TranscriptMessage>, leafUuid: UUID): string[] {
  const relinked = new Map<UUID, TranscriptMessage>()
  for (const [uuid, msg] of allMessages) {
    relinked.set(uuid, { ...msg })
  }
  applyPreservedSegmentRelinks(relinked)
  const leaf = relinked.get(leafUuid)
  if (!leaf) return []
  return (buildConversationChain(relinked, leaf) as Message[]).filter(selectableUserMessagesFilter).map(m => m.uuid)
}

/**
 * `loadTranscriptFile` anchors `leafUuids` at the nearest `user`/`assistant`
 * message so `--resume` has an API-valid leaf. Visible `system` or `attachment`
 * entries appended after that leaf (such as `<local-command-stdout>` from a
 * trailing `/list-agents` or `/recap`) hang off `leaf` and would otherwise be
 * dropped by `wholeChain(messages, leaf)`.
 */
function trailingVisibleLeaf(
  messages: Map<UUID, TranscriptMessage>,
  leaf: TranscriptMessage,
): TranscriptMessage {
  const memo = new Map<UUID, boolean>()
  const descendants: TranscriptMessage[] = []
  for (const m of messages.values()) {
    if (m.isSidechain || m.type === 'user' || m.type === 'assistant') continue
    if (!isVisible(m as Record<string, unknown>, false)) continue
    const path: UUID[] = []
    const visiting = new Set<UUID>([m.uuid])
    let cur = m.parentUuid ? messages.get(m.parentUuid) : undefined
    let reached = false
    while (cur) {
      if (cur.uuid === leaf.uuid) {
        reached = true
        break
      }
      if (cur.type === 'user' || cur.type === 'assistant') {
        reached = false
        break
      }
      const cached = memo.get(cur.uuid)
      if (cached !== undefined) {
        reached = cached
        break
      }
      if (visiting.has(cur.uuid)) {
        reached = false
        break
      }
      visiting.add(cur.uuid)
      path.push(cur.uuid)
      cur = cur.parentUuid ? messages.get(cur.parentUuid) : undefined
    }
    memo.set(m.uuid, reached)
    for (const id of path) memo.set(id, reached)
    if (reached) descendants.push(m)
  }
  if (!descendants.length) return leaf
  const parents = new Set<UUID>()
  for (const d of descendants) {
    if (d.parentUuid) parents.add(d.parentUuid)
  }
  const terminals = descendants.filter(d => !parents.has(d.uuid))
  return findLatestMessage(terminals.length ? terminals : descendants, () => true) ?? leaf
}

/**
 * The chain to `leaf` across compactions, as the live view showed it: what was
 * said before each boundary (reached by its `logicalParentUuid`), the boundary
 * and its summary, then what followed. A compaction that kept recent messages
 * leaves them where they were said; what followed it hangs off the kept tail on
 * disk and is moved under the summary. Paging indexes into this list stay put
 * when a running session compacts.
 */
function wholeChain(messages: Map<UUID, TranscriptMessage>, leaf: TranscriptMessage): TranscriptMessage[] {
  type Boundary = TranscriptMessage & {
    logicalParentUuid?: UUID
    compactMetadata?: { preservedSegment?: { anchorUuid: UUID; tailUuid: UUID } }
  }
  const linked = new Map(messages)
  let boundary: Boundary | undefined
  for (const m of messages.values()) {
    const seg = boundary?.compactMetadata?.preservedSegment
    if (seg && m.parentUuid === seg.tailUuid && messages.has(seg.anchorUuid)) linked.set(m.uuid, { ...m, parentUuid: seg.anchorUuid })
    if (m.type === 'system' && m.subtype === 'compact_boundary') {
      boundary = m as Boundary
      if (boundary.logicalParentUuid && messages.has(boundary.logicalParentUuid)) {
        linked.set(m.uuid, { ...m, parentUuid: boundary.logicalParentUuid })
      }
    }
  }
  return buildConversationChain(linked, linked.get(leaf.uuid) ?? leaf)
}

function toStreamJson(
  messages: unknown[],
  sidechain: boolean,
): Record<string, unknown>[] {
  return toStreamJsonPage(messages, sidechain, undefined, Number.POSITIVE_INFINITY).messages
}

function toStreamJsonPage(
  messages: unknown[],
  sidechain: boolean,
  beforeIndex: number | undefined,
  limit: number,
): { messages: Record<string, unknown>[]; start: number; total: number } {
  // When the entry before each message was written: a thinking block ends about that long after it.
  const before = new Map<unknown, number>()
  let last: number | undefined
  for (const m of messages as Record<string, unknown>[]) {
    const at = typeof m.timestamp === 'string' ? Date.parse(m.timestamp) : NaN
    if (last !== undefined) before.set(m, last)
    if (Number.isFinite(at)) last = at
  }
  const visible = (messages as Record<string, unknown>[]).filter(m => (sidechain || !m.isSidechain) && isVisible(m, sidechain))
  const total = visible.length
  const end = Math.min(beforeIndex ?? total, total)
  const start = Math.max(0, end - limit)
  const mapped = visible.slice(start, end).map(m => {
      // Shaped like the live stream's `system/compact_boundary` and `goal_state_changed`.
      if (m.type === 'system' && m.subtype === 'local_command') {
        // `/name` and its `<local-command-stdout>`, as the live stream replays them.
        return { type: 'user', uuid: m.uuid, timestamp: m.timestamp, parent_tool_use_id: null, isReplay: true, message: { role: 'user', content: m.content } }
      }
      if (m.type === 'system' && m.subtype === 'scheduled_task_fire') return { type: 'system', subtype: 'scheduled_task_fire', uuid: m.uuid, timestamp: m.timestamp }
      if (m.type === 'system') {
        const meta = (m.compactMetadata ?? {}) as { trigger?: unknown; preTokens?: unknown; postTokens?: unknown }
        return {
          type: 'system',
          subtype: 'compact_boundary',
          uuid: m.uuid,
          timestamp: m.timestamp,
          compact_metadata: { trigger: meta.trigger, pre_tokens: meta.preTokens, post_tokens: meta.postTokens },
        }
      }
      if (m.type === 'attachment') {
        const attachment = m.attachment as { type?: string; prompt?: unknown; source_uuid?: string; isMeta?: boolean; workload?: string; origin?: { kind?: string } }
        if (attachment.type === 'queued_command') {
          const uuid = attachment.source_uuid ?? m.uuid
          // A scheduled task the model read mid-turn: the line the TUI shows, not its prompt.
          if (attachment.workload === 'cron') return { type: 'system', subtype: 'scheduled_task_fire', uuid, timestamp: m.timestamp }
          // As the live stream replays it: the uuid the page sent it with. A coordinator's
          // message to its worker is meta to the model but shown in the worker's conversation.
          return { type: 'user', uuid, timestamp: m.timestamp, parent_tool_use_id: null, isReplay: true, message: { role: 'user', content: attachment.prompt }, ...(attachment.isMeta === true && attachment.origin?.kind !== 'coordinator' && { isSynthetic: true }) }
        }
        if (attachment.type === 'teammate_mailbox') {
          // As the live stream replays it, and as the prompt that delivers them between turns reads.
          const content = formatTeammateMessages((m.attachment as { messages: Parameters<typeof formatTeammateMessages>[0] }).messages)
          return { type: 'user', uuid: m.uuid, timestamp: m.timestamp, parent_tool_use_id: null, isReplay: true, message: { role: 'user', content } }
        }
        if (HOOK_NOTICES.has(attachment.type ?? '')) return hookNotice(m)
        return { type: 'system', subtype: 'goal_state_changed', uuid: m.uuid, goal: m.attachment }
      }
      return {
        type: m.type,
        uuid: m.uuid,
        timestamp: m.timestamp,
        parent_tool_use_id: null,
        message: m.message,
        // stream-json's flag for user messages echoed back from the transcript.
        ...(m.type === 'user' && { isReplay: true }),
        ...(m.isCompactSummary === true && { isCompactSummary: true }),
        // A file edit's patch for the diff card; not the whole file it also holds.
        ...(m.type === 'user' && editPatch(m.toolUseResult)),
        // The live stream marks API error messages with `error`; keep that for the page.
        ...(m.type === 'assistant' && m.isApiErrorMessage === true && { isApiErrorMessage: true }),
        ...(m.type === 'assistant' && thinkingMs(m, before.get(m))),
      }
    })
  return { messages: mapped, start, total }
}

/** How long a thinking entry took, from the entry written before it; the transcript keeps no duration. */
function thinkingMs(m: Record<string, unknown>, prev: number | undefined): { thinking_ms?: number } {
  const content = (m.message as { content?: unknown } | undefined)?.content
  if (prev === undefined || !Array.isArray(content) || !content.some(c => (c as { type?: unknown })?.type === 'thinking')) return {}
  const ms = Date.parse(String(m.timestamp)) - prev
  return Number.isFinite(ms) && ms >= 0 ? { thinking_ms: ms } : {}
}

function editPatch(result: unknown): { tool_use_result?: Record<string, unknown> } {
  if (typeof result !== 'object' || result === null) return {}
  const { type, structuredPatch, files } = result as { type?: unknown; structuredPatch?: unknown; files?: unknown }
  // apply_patch: each file's patch; a deleted file keeps its old text, which is its diff.
  if (Array.isArray(files)) {
    return {
      tool_use_result: {
        files: files.flatMap(f => {
          if (typeof f !== 'object' || f === null) return []
          const { originalFile, ...rest } = f as Record<string, unknown>
          return [rest.type === 'delete' ? { ...rest, originalFile } : rest]
        }),
      },
    }
  }
  if (!Array.isArray(structuredPatch)) return {}
  return { tool_use_result: { type, structuredPatch } }
}

/** The first assistant text of a session, cut to a card's length. */
/** Markdown as one line of plain text: no code fences, table rules, headings, emphasis or link targets. */
export function snippetText(markdown: string): string {
  return markdown
    .replace(/^\s*(```|~~~).*$/gm, '')
    .replace(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, '')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|`)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export async function readSnippet(id: string): Promise<string | undefined> {
  const found = await resolveSessionFilePath(id)
  if (!found) return undefined
  const log = await loadTranscriptFromFile(found.filePath)
  for (const m of log.messages as unknown as Record<string, unknown>[]) {
    if (m.type !== 'assistant' || m.isSidechain || m.isApiErrorMessage) continue
    const content = (m.message as { content?: unknown } | undefined)?.content
    if (!Array.isArray(content)) continue
    const text = snippetText(
      (content as ContentBlock[])
        .filter(b => b.type === 'text' && b.text)
        .map(b => b.text)
        .join('\n'),
    )
    if (text) return text.slice(0, 240)
  }
  return ''
}

async function findFiles(
  dir: string,
  match: (name: string) => boolean,
  depth = 3,
): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const found = entries.filter(e => e.isFile() && match(e.name)).map(e => join(dir, e.name))
  if (depth === 0) return found
  for (const e of entries) {
    if (e.isDirectory()) found.push(...(await findFiles(join(dir, e.name), match, depth - 1)))
  }
  return found
}

async function subagentsDir(sessionId: string): Promise<string | undefined> {
  const found = await resolveSessionFilePath(sessionId)
  return found && join(dirname(found.filePath), sessionId, 'subagents')
}

/**
 * A subagent's transcript (`<session>/subagents/**\/agent-<id>.jsonl`, next
 * to the session's own file), shaped like the main transcript.
 */
export async function readAgentTranscript(
  sessionId: string,
  agentId: string,
): Promise<{ messages: Record<string, unknown>[] } | undefined> {
  const dir = await subagentsDir(sessionId)
  if (!dir) return undefined
  const [file] = await findFiles(dir, name => name === `agent-${agentId}.jsonl`)
  if (!file) return undefined
  const log = await loadTranscriptFromFile(file)
  return { messages: toStreamJson(log.messages, true) }
}

/**
 * Which subagent issued each of these Agent tool calls: the agent whose
 * transcript holds the `tool_use` block, by tool use id.
 */
export async function findAgentIssuers(
  sessionId: string,
  toolUseIds: string[],
): Promise<Record<string, string>> {
  const issuers: Record<string, string> = {}
  const dir = await subagentsDir(sessionId)
  if (!dir || !toolUseIds.length) return issuers
  const files = await findFiles(dir, name => /^agent-[\w-]+\.jsonl$/.test(name))
  for (const file of files) {
    const text = await readFile(file, 'utf8').catch(() => '')
    for (const id of toolUseIds) {
      if (!issuers[id] && text.includes(`"type":"tool_use","id":"${id}"`)) {
        issuers[id] = /agent-([\w-]+)\.jsonl$/.exec(file)![1]!
      }
    }
  }
  return issuers
}

export type ForkSessionOptions = {
  title?: string
  baseTitle?: string
  existingTitles?: ReadonlySet<string>
  mode?: 'branch' | 'fork'
  prompt?: string
}

export type ForkSessionInfo = {
  sessionId: string
  title?: string
  cwd?: string
}

/** Generates a unique `<base> (Branch)` / `<base> (Branch N)` title avoiding collisions. */
export function uniqueBranchTitle(baseName: string, existingTitles: ReadonlySet<string>): string {
  const normalized = baseName.replace(/\s+/g, ' ').trim()
  const clean = normalized.replace(/ \(Branch(?: \d+)?\)$/, '').trim() || normalized || 'Branched conversation'
  const candidate = `${clean} (Branch)`
  if (!existingTitles.has(candidate)) return candidate
  let next = 2
  while (existingTitles.has(`${clean} (Branch ${next})`)) next++
  return `${clean} (Branch ${next})`
}

function matchesAssistantTarget(m: TranscriptMessage, targetId: string): boolean {
  return (
    m.type === 'assistant' &&
    ((m.message as { id?: unknown } | undefined)?.id === targetId || m.uuid === targetId)
  )
}

/**
 * A new session holding the conversation up to and including the assistant
 * message `messageId` (an API `msg_` id or transcript uuid), or the entire
 * session when `messageId` is omitted: same folder, new session id, each entry
 * marked with where it came from. Resume it to continue.
 * It gets its own copy of the session's uploads, which go when the original is deleted.
 */
export async function forkSessionWithInfo(
  id: string,
  messageId?: string,
  uploadsDir?: string,
  options?: ForkSessionOptions,
): Promise<ForkSessionInfo | undefined> {
  const found = await resolveSessionFilePath(id)
  if (!found) return undefined
  const log = await loadTranscriptFile(found.filePath, { keepPreCompact: true })
  const leaf = findLatestMessage(log.messages.values(), m => log.leafUuids.has(m.uuid))
  if (!leaf) return undefined
  const displayChain = wholeChain(log.messages, leaf)
  let slice: TranscriptMessage[]
  if (messageId !== undefined) {
    const end = displayChain.findLastIndex(m => matchesAssistantTarget(m, messageId))
    if (end !== -1) {
      slice = displayChain.slice(0, end + 1)
    } else {
      const alt = findLatestMessage(log.messages.values(), m => matchesAssistantTarget(m, messageId))
      if (!alt) return undefined
      slice = wholeChain(log.messages, alt)
    }
  } else {
    slice = displayChain
  }

  const forkId = randomUUID() as UUID
  const keptUuids = new Set<UUID>()
  let lastKeptUuid: UUID | null = null
  let chainCwd: string | undefined
  let firstUser: TranscriptMessage | undefined
  const lines: string[] = [
    JSON.stringify({ type: 'session-started-at', sessionId: forkId, startedAt: Date.now() }),
  ]

  for (const m of slice) {
    // Use the original disk entry rather than wholeChain's relinked copy so
    // compact_boundary keeps parentUuid: null while retaining logicalParentUuid.
    const orig = log.messages.get(m.uuid) ?? m
    if (orig.isSidechain) continue
    let parentUuid: UUID | null
    if (orig.type === 'system' && orig.subtype === 'compact_boundary') {
      parentUuid = null
    } else if (orig.parentUuid === null) {
      parentUuid = null
    } else if (keptUuids.has(orig.parentUuid)) {
      parentUuid = orig.parentUuid
    } else {
      parentUuid = lastKeptUuid
    }
    lines.push(
      JSON.stringify({
        ...orig,
        sessionId: forkId,
        parentUuid,
        forkedFrom: { sessionId: id, messageUuid: orig.uuid },
      }),
    )
    keptUuids.add(orig.uuid)
    lastKeptUuid = orig.uuid
    const entryCwd = (orig as { cwd?: unknown }).cwd
    if (typeof entryCwd === 'string' && entryCwd) chainCwd = entryCwd
    if (!firstUser && orig.type === 'user' && !orig.isMeta && isVisible(orig as unknown as Record<string, unknown>)) {
      firstUser = orig
    }
  }

  if (keptUuids.size === 0) return undefined

  const replacements: ContentReplacementRecord[] | undefined = log.contentReplacements.get(id as UUID)
  if (replacements?.length) {
    lines.push(JSON.stringify({ type: 'content-replacement', sessionId: forkId, replacements }))
  }

  if (uploadsDir !== undefined) {
    const inJson = (text: string) => JSON.stringify(text).slice(1, -1)
    const from = inJson(join(uploadsDir, id) + sep)
    const to = inJson(join(uploadsDir, forkId) + sep)
    try {
      await cp(join(uploadsDir, id), join(uploadsDir, forkId), { recursive: true })
      // The page's `@"path"` mention escapes the path once more than a tool's input does.
      for (const [i, line] of lines.entries()) lines[i] = line.replaceAll(inJson(from), inJson(to)).replaceAll(from, to)
    } catch (err) {
      // Most sessions have no uploads; a copy that failed halfway would lose them with the original.
      if (!isENOENT(err)) {
        await rm(join(uploadsDir, forkId), { recursive: true, force: true })
        throw err
      }
    }
  }

  const forkFilePath = join(dirname(found.filePath), `${forkId}.jsonl`)
  await writeFile(forkFilePath, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })

  let savedTitle: string | undefined
  if (options) {
    const firstPrompt = deriveFirstPrompt(firstUser as never)
    const base =
      (options.baseTitle || log.customTitles.get(id as UUID) || log.summaries.get(leaf.uuid) || firstPrompt)
        .replace(/\s+/g, ' ')
        .trim() || 'Branched conversation'
    if (options.mode === 'fork') {
      savedTitle = forkName(base, options.prompt) ?? `${base} ⑂`
    } else {
      const explicit = options.title?.replace(/\s+/g, ' ').trim()
      savedTitle = explicit || uniqueBranchTitle(base, options.existingTitles ?? new Set())
    }
    await saveCustomTitle(forkId, savedTitle, forkFilePath)
  }

  return {
    sessionId: forkId,
    ...(savedTitle !== undefined && { title: savedTitle }),
    cwd: chainCwd ?? found.projectPath,
  }
}

/** Backwards-compatible wrapper returning only the forked session id. */
export async function forkSession(
  id: string,
  messageId?: string,
  uploadsDir?: string,
  options?: ForkSessionOptions,
): Promise<string | undefined> {
  return (await forkSessionWithInfo(id, messageId, uploadsDir, options))?.sessionId
}

export async function renameSession(id: string, title: string): Promise<boolean> {
  const found = await resolveSessionFilePath(id)
  if (!found) return false
  await saveCustomTitle(id as UUID, title, found.filePath)
  return true
}
