// Parses plain-text stdout of local slash commands (`/list-agents`,
// `/skill-doctor`, `/cost`, `/files`, `/config`, `/output-style`,
// `/reload-plugins`, `/release-notes`, etc.) into structured Web UI views
// while keeping CLI output and Mod `CommandOutput` text untouched.

export type AgentStatusTone = 'ok' | 'run' | 'warn' | 'bad' | 'muted'

export type AgentTableRow = {
  status: string
  tone: AgentStatusTone
  name?: string
  detail?: string
  started: string
}

export type AgentSectionKind = 'subagents' | 'teammates' | 'peers'

export type AgentTableSection = {
  kind: AgentSectionKind
  count: number
  rows: AgentTableRow[]
  moreCount?: number
}

export type ListAgentsOutput = {
  kind: 'list-agents'
  self?: { name: string; ref: string }
  sections: AgentTableSection[]
  emptyMessage?: string
}

export type SkillDoctorRowView = {
  name: string
  source: string
  context: string
  weekTokens: string
  uses: string
  unused: boolean
  lastUsed: string
}

export type SkillDoctorOutput = {
  kind: 'skill-doctor'
  rows: SkillDoctorRowView[]
  legends: string[]
  warnings: { text: string; tone: 'warn' | 'ok' }[]
}

export type CostModelRow = {
  model: string
  input: string
  output: string
  cacheRead: string
  cacheWrite: string
  webSearch?: string
  cost: string
}

export type CostOutput = {
  kind: 'cost'
  notice?: string
  summary: { label: string; value: string; wide?: boolean }[]
  models: CostModelRow[]
}

export type FilesOutput = {
  kind: 'files'
  files: { path: string; name: string; dir: string }[]
}

export type ConfigUsageOutput = {
  kind: 'config-usage'
  usage: string
  rows: { key: string; values: string[] }[]
}

export type OutputStyleOutput = {
  kind: 'output-style'
  current: string
  styles: { name: string; isCurrent: boolean; description?: string }[]
  usage: string
}

export type ReloadPluginsOutput = {
  kind: 'reload-plugins'
  items: { count: string; label: string }[]
  plugins?: string[]
  resolvedNote?: string
  warning?: string
}

export type ReloadSkillsOutput = {
  kind: 'reload-skills'
  items: { count: string; label: string }[]
}

export type ParsedCommandOutput =
  | ListAgentsOutput
  | SkillDoctorOutput
  | CostOutput
  | FilesOutput
  | ConfigUsageOutput
  | OutputStyleOutput
  | ReloadPluginsOutput
  | ReloadSkillsOutput

export function agentStatusTone(status: string): AgentStatusTone {
  const s = status.trim().toLowerCase()
  if (s === 'idle' || s === 'completed' || s === 'done' || s === 'ready' || s === 'connected') return 'ok'
  if (s === 'busy' || s === 'running' || s === 'active' || s === 'in-process' || s === 'pane' || s === 'working') {
    return 'run'
  }
  if (s === 'waiting' || s === 'pending' || s === 'paused' || s === 'connecting') return 'warn'
  if (s === 'failed' || s === 'error' || s === 'killed' || s === 'stopped' || s === 'disconnected') return 'bad'
  return 'muted'
}

const AGENT_SECTION_HEADER = /^(Subagents|Teammates|Other Claude sessions)\s+\((\d+)\):$/
const AGENT_SELF_LINE = /^This session:\s+(.+?)\s+\[([a-z0-9_-]+)\](?:\s+\(.*\))?$/i
const AGENT_EMPTY_LINE = /^No subagents, teammates or other Claude sessions\b[\s\S]*$/
const AGENT_MORE_LINE = /^\s*\(…\s*(\d+)\s+more not shown\)\s*$/
const AGENT_ROW_LINE = /^\s*\[([^\]]+)\]\s*·\s*(.+?)\s*$/

function sectionKindOf(title: string): AgentSectionKind {
  if (title === 'Subagents') return 'subagents'
  if (title === 'Teammates') return 'teammates'
  return 'peers'
}

export function parseListAgentsOutput(raw: string): ListAgentsOutput | undefined {
  const text = raw.replace(/\r\n/g, '\n').trim()
  if (!text) return undefined
  const blocks = text.split(/\n{2,}/)
  let self: { name: string; ref: string } | undefined
  let emptyMessage: string | undefined
  const sections: AgentTableSection[] = []

  for (const block of blocks) {
    const trimmed = block.trim()
    if (!trimmed) continue
    const selfMatch = AGENT_SELF_LINE.exec(trimmed)
    if (selfMatch) {
      self = { name: selfMatch[1]!.trim(), ref: selfMatch[2]!.trim() }
      continue
    }
    if (AGENT_EMPTY_LINE.test(trimmed)) {
      emptyMessage = trimmed
      continue
    }
    const lines = trimmed.split('\n')
    const head = AGENT_SECTION_HEADER.exec(lines[0]!.trim())
    if (!head) return undefined
    const kind = sectionKindOf(head[1]!)
    const count = Number(head[2])
    const rows: AgentTableRow[] = []
    let moreCount: number | undefined

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!
      const more = AGENT_MORE_LINE.exec(line)
      if (more) {
        moreCount = Number(more[1])
        continue
      }
      const rowMatch = AGENT_ROW_LINE.exec(line)
      if (!rowMatch) return undefined
      const status = rowMatch[1]!.trim()
      const parts = rowMatch[2]!.split(/\s+·\s+/).map(p => p.trim()).filter(Boolean)
      if (parts.length === 0) return undefined
      const last = parts.at(-1)!
      const startedMatch = /^started\s+(.+)$/i.exec(last)
      const started = startedMatch ? startedMatch[1]!.trim() : ''
      const mid = startedMatch ? parts.slice(0, -1) : parts

      let name: string | undefined
      let detail: string | undefined
      if (kind === 'teammates') {
        name = mid[0]
        detail = mid.length > 1 ? mid.slice(1).join(' · ') : undefined
      } else if (mid.length === 1) {
        // Subagents without an assigned name or peer sessions without a name omit the name field.
        detail = mid[0]
      } else if (mid.length >= 2) {
        name = mid[0]
        detail = mid.slice(1).join(' · ')
      }

      rows.push({
        status,
        tone: agentStatusTone(status),
        ...(name !== undefined && { name }),
        ...(detail !== undefined && { detail }),
        started,
      })
    }

    sections.push({
      kind,
      count,
      rows,
      ...(moreCount !== undefined && { moreCount }),
    })
  }

  if (!self && sections.length === 0 && !emptyMessage) return undefined
  return {
    kind: 'list-agents',
    ...(self && { self }),
    sections,
    ...(emptyMessage && { emptyMessage }),
  }
}

const SKILL_DOCTOR_HEADER = /^\s*skill\s+source\s+context\s+7d tokens\s+uses\s+last used\s*$/
const SKILL_DOCTOR_ROW =
  /^\s*(\S+)\s+(\S.*?)\s{2,}(<\s*\d+|~[\d.,a-zA-Z]+|-)\s+([\d.,a-zA-Z]+|-)\s+(\d+×)\s+(.+?)\s*$/

export function parseSkillDoctorOutput(raw: string): SkillDoctorOutput | undefined {
  const lines = raw.replace(/\r\n/g, '\n').trimEnd().split('\n')
  if (lines[0]?.trim() !== 'Skills loaded this session') return undefined
  let idx = 1
  while (idx < lines.length && lines[idx]!.trim() === '') idx++
  if (idx >= lines.length) return undefined

  const rows: SkillDoctorRowView[] = []
  if (lines[idx]!.trim() === '(no skills loaded)') {
    idx++
  } else {
    if (!SKILL_DOCTOR_HEADER.test(lines[idx]!)) return undefined
    idx++
    while (idx < lines.length && lines[idx]!.trim() !== '') {
      const m = SKILL_DOCTOR_ROW.exec(lines[idx]!)
      if (!m) return undefined
      const uses = m[5]!
      rows.push({
        name: m[1]!,
        source: m[2]!.trim(),
        context: m[3]!.replace(/\s+/g, ' ').trim(),
        weekTokens: m[4]!,
        uses,
        unused: uses === '0×',
        lastUsed: m[6]!.trim(),
      })
      idx++
    }
  }

  const legends: string[] = []
  const warnings: { text: string; tone: 'warn' | 'ok' }[] = []
  for (; idx < lines.length; idx++) {
    const line = lines[idx]!
    const trimmed = line.trim()
    if (!trimmed) continue
    if (/^ {2}\S/.test(line)) {
      legends.push(trimmed)
    } else {
      warnings.push({
        text: trimmed,
        tone: /^All loaded skills\b/.test(trimmed) ? 'ok' : 'warn',
      })
    }
  }

  return { kind: 'skill-doctor', rows, legends, warnings }
}

const COST_KV_LINE = /^(Total cost|Total duration \(API\)|Total duration \(wall\)|Total code changes|Usage|Prompt cache \([^)]+\)):\s+(.+)$/
const COST_MODEL_ROW =
  /^\s*([^:]+):\s+(\S+)\s+input,\s+(\S+)\s+output,\s+(\S+)\s+cache read,\s+(\S+)\s+cache write(?:,\s+(\S+)\s+web search)?\s+\(([^)]+)\)\s*$/

export function parseCostOutput(raw: string): CostOutput | undefined {
  let text = raw.replace(/\r\n/g, '\n').trim()
  let notice: string | undefined
  const antMarker = '\n\n[ANT-ONLY] Showing cost anyway:\n'
  const antIdx = text.indexOf(antMarker)
  if (antIdx !== -1) {
    notice = text.slice(0, antIdx).trim()
    text = text.slice(antIdx + antMarker.length).trim()
  }
  if (!text.startsWith('Total cost:')) return undefined

  const lines = text.split('\n')
  const summary: { label: string; value: string; wide?: boolean }[] = []
  const models: CostModelRow[] = []
  let inModels = false

  for (const line of lines) {
    if (!line.trim()) continue
    if (line.trim() === 'Usage by model:') {
      inModels = true
      continue
    }
    if (inModels) {
      const modelMatch = COST_MODEL_ROW.exec(line)
      if (modelMatch) {
        models.push({
          model: modelMatch[1]!.trim(),
          input: modelMatch[2]!,
          output: modelMatch[3]!,
          cacheRead: modelMatch[4]!,
          cacheWrite: modelMatch[5]!,
          ...(modelMatch[6] && { webSearch: modelMatch[6] }),
          cost: modelMatch[7]!,
        })
        continue
      }
      inModels = false
    }
    const kv = COST_KV_LINE.exec(line.trim())
    if (!kv) return undefined
    const label = kv[1]!
    summary.push({
      label,
      value: kv[2]!.trim(),
      ...(label.startsWith('Prompt cache') || label === 'Usage' ? { wide: true } : {}),
    })
  }

  if (summary.length === 0) return undefined
  return { kind: 'cost', ...(notice && { notice }), summary, models }
}

export function parseFilesOutput(raw: string): FilesOutput | undefined {
  const text = raw.replace(/\r\n/g, '\n').trim()
  if (!text.startsWith('Files in context:\n')) return undefined
  const paths = text
    .slice('Files in context:\n'.length)
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
  if (paths.length === 0) return undefined
  const files = paths.map(path => {
    const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    return slash === -1
      ? { path, name: path, dir: '.' }
      : { path, name: path.slice(slash + 1) || path, dir: path.slice(0, slash) || '/' }
  })
  return { kind: 'files', files }
}

export function parseConfigUsageOutput(raw: string): ConfigUsageOutput | undefined {
  const lines = raw.replace(/\r\n/g, '\n').trim().split('\n')
  const first = lines[0]?.trim() ?? ''
  if (!first.startsWith('Usage: /config ')) return undefined
  if (lines.length < 2) return undefined
  const usage = first.slice('Usage: '.length).trim()
  const rows: { key: string; values: string[] }[] = []
  for (let i = 1; i < lines.length; i++) {
    const m = /^\s*([^=\s]+)=(.+)$/.exec(lines[i]!)
    if (!m) return undefined
    rows.push({
      key: m[1]!,
      values: m[2]!.split('|').map(v => v.trim()).filter(Boolean),
    })
  }
  return rows.length > 0 ? { kind: 'config-usage', usage, rows } : undefined
}

export function parseOutputStyleOutput(raw: string): OutputStyleOutput | undefined {
  const text = raw.replace(/\r\n/g, '\n').trim()
  const m = /^Output style:\s+(.+)\n\nAvailable styles:\n([\s\S]+?)\n\nUsage:\s+(.+)$/.exec(text)
  if (!m) return undefined
  const current = m[1]!.trim()
  const usage = m[3]!.trim()
  const styles: { name: string; isCurrent: boolean; description?: string }[] = []
  for (const line of m[2]!.split('\n')) {
    const item = /^-\s+(.+?)(?:\s+\(current\))?(?::\s+(.+))?$/.exec(line.trim())
    if (!item) return undefined
    // Re-check `(current)` explicitly before optional `: description`.
    const head = line.trim().slice(2)
    const colonIdx = head.indexOf(': ')
    const rawName = colonIdx === -1 ? head : head.slice(0, colonIdx)
    const description = colonIdx === -1 ? undefined : head.slice(colonIdx + 2).trim()
    const isCurrent = rawName.endsWith(' (current)')
    const name = isCurrent ? rawName.slice(0, -' (current)'.length).trim() : rawName.trim()
    styles.push({ name, isCurrent, ...(description && { description }) })
  }
  return styles.length > 0 ? { kind: 'output-style', current, styles, usage } : undefined
}

const WEB_RELOADED_PLUGINS_LINE =
  /^(?:Reloaded\s+(\d+)\s+(plugins?):\s*(.+)|已重新(?:加载|載入)\s*(\d+)\s*(?:个插件|個插件)[：:]\s*(.+))$/i
const WEB_RELOADED_NONE_LINE =
  /^(?:Reloaded:\s*no\s+plugins\s+enabled|已重新(?:加载|載入)[：:]\s*(?:没有启用的插件|沒有啟用的插件))$/i

export function parseReloadPluginsOutput(raw: string): ReloadPluginsOutput | undefined {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .trim()
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
  const first = lines[0] ?? ''
  if (!first || lines.length > 3) return undefined

  if (first.startsWith('Reloaded: ') && first.includes(' · ')) {
    let body = first.slice('Reloaded: '.length)
    let resolvedNote: string | undefined
    const depMatch = /,\s*(\d+\s+dependenc(?:y|ies)\s+resolved)$/i.exec(body)
    if (depMatch) {
      resolvedNote = depMatch[1]!
      body = body.slice(0, depMatch.index)
    }
    const items: { count: string; label: string }[] = []
    for (const part of body.split(/\s+·\s+/)) {
      const m = /^(\d+)\s+(.+)$/.exec(part.trim())
      if (!m) return undefined
      items.push({ count: m[1]!, label: m[2]! })
    }
    let plugins: string[] | undefined
    let warning: string | undefined
    for (const extra of lines.slice(1)) {
      if (/^Plugins:\s*/i.test(extra)) {
        const parsedNames = extra
          .replace(/^Plugins:\s*/i, '')
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
        if (parsedNames.length > 0) plugins = parsedNames
      } else if (!warning) {
        warning = extra
      } else {
        return undefined
      }
    }
    return items.length > 0
      ? {
          kind: 'reload-plugins',
          items,
          ...(plugins && { plugins }),
          ...(resolvedNote && { resolvedNote }),
          ...(warning && { warning }),
        }
      : undefined
  }

  if (lines.length > 2) return undefined
  const webMatch = WEB_RELOADED_PLUGINS_LINE.exec(first)
  if (webMatch) {
    const count = (webMatch[1] ?? webMatch[4])!
    const label = webMatch[2]?.toLowerCase() ?? 'plugins'
    const namesRaw = (webMatch[3] ?? webMatch[5])!
    const plugins = namesRaw
      .split(/[,，]/)
      .map(s => s.trim())
      .filter(Boolean)
    const warning = lines[1] || undefined
    return {
      kind: 'reload-plugins',
      items: [{ count, label }],
      ...(plugins.length > 0 && { plugins }),
      ...(warning && { warning }),
    }
  }

  if (WEB_RELOADED_NONE_LINE.test(first)) {
    const warning = lines[1] || undefined
    return {
      kind: 'reload-plugins',
      items: [{ count: '0', label: 'plugins' }],
      ...(warning && { warning }),
    }
  }

  return undefined
}

const RELOADED_SKILLS_RE =
  /^Reloaded\s+(\d+)\s+skills?\s+\(user\s+(\d+)\s+skills?,\s*project\s+(\d+)\s+skills?,\s*plugin\s+(\d+)\s+skills?\)$/i

export function parseReloadSkillsOutput(raw: string): ReloadSkillsOutput | undefined {
  const text = raw.replace(/\r\n/g, '\n').trim()
  const m = RELOADED_SKILLS_RE.exec(text)
  if (!m) return undefined
  return {
    kind: 'reload-skills',
    items: [
      { count: m[1]!, label: 'total' },
      { count: m[2]!, label: 'user' },
      { count: m[3]!, label: 'project' },
      { count: m[4]!, label: 'plugin' },
    ],
  }
}

/** Parses known structured CLI command outputs into rich Web UI table/card models. */
export function parseCommandOutput(text: string, command?: string): ParsedCommandOutput | undefined {
  const cmd = command?.trim().toLowerCase()
  if (cmd === 'list-agents' || cmd === 'peers') {
    const parsed = parseListAgentsOutput(text)
    if (parsed) return parsed
  }
  if (cmd === 'skill-doctor') {
    const parsed = parseSkillDoctorOutput(text)
    if (parsed) return parsed
  }
  if (cmd === 'cost' || cmd === 'usage' || cmd === 'stats') {
    const parsed = parseCostOutput(text)
    if (parsed) return parsed
  }
  if (cmd === 'files') {
    const parsed = parseFilesOutput(text)
    if (parsed) return parsed
  }
  if (cmd === 'config') {
    const parsed = parseConfigUsageOutput(text)
    if (parsed) return parsed
  }
  if (cmd === 'output-style') {
    const parsed = parseOutputStyleOutput(text)
    if (parsed) return parsed
  }
  if (cmd === 'reload-plugins') {
    const parsed = parseReloadPluginsOutput(text)
    if (parsed) return parsed
  }
  if (cmd === 'reload-skills') {
    const parsed = parseReloadSkillsOutput(text)
    if (parsed) return parsed
  }

  // Signature fallback for synthetic/replayed outputs without an attached command name.
  return (
    parseListAgentsOutput(text) ??
    parseSkillDoctorOutput(text) ??
    parseCostOutput(text) ??
    parseFilesOutput(text) ??
    parseConfigUsageOutput(text) ??
    parseOutputStyleOutput(text) ??
    parseReloadPluginsOutput(text) ??
    parseReloadSkillsOutput(text)
  )
}

const MD_BLOCK_LINE =
  /^\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s|\|.+\|\s*$|(?:-{3,}|\*{3,}|_{3,})\s*$)/

function wrapUsagePlaceholders(line: string): string {
  if (!/^\s*Usage:/i.test(line)) return line
  return line
    .split(/(`+[^`]*`+)/)
    .map((segment, idx) =>
      idx % 2 === 1 ? segment : segment.replace(/<[a-zA-Z][a-zA-Z0-9|._-]*>/g, '`$&`'),
    )
    .join('')
}

/**
 * Normalizes plain-text/semi-Markdown slash command stdout (such as
 * `/release-notes`, `/context`, `/agents`, `/autocompact`, `/model status`) so
 * GFM lists/tables render cleanly and single-newline CLI lines keep hard breaks.
 */
export function normalizeCommandMarkdown(
  raw: string,
  command?: string,
): { markdown: string; card: boolean } {
  let text = raw.replace(/\r\n/g, '\n').trim()
  const cmd = command?.trim().toLowerCase()
  const isReleaseNotes = cmd === 'release-notes' || /^Version \S+:\n· /m.test(text)

  if (isReleaseNotes && /^Version \S+:/m.test(text)) {
    text = text
      .replace(/^Version (\S+):$/gm, '### Version $1\n')
      .replace(/^· (.+)$/gm, '- $1')
  }

  const lines = text.split('\n')
  const out: string[] = []
  let fence: string | null = null
  let hasTableOrHeading = isReleaseNotes

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (fence === null) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null
      out.push(line)
      continue
    }
    if (fence !== null) {
      out.push(line)
      continue
    }

    const bulletMatch = /^\s*•\s+(.+)$/.exec(line)
    if (bulletMatch) {
      line = `- ${bulletMatch[1]!}`
    }

    if (/^\s*#{1,6}\s/.test(line) || (/^\s*\|.+\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? ''))) {
      hasTableOrHeading = true
    }

    line = wrapUsagePlaceholders(line)

    const next = lines[i + 1]
    const nextNormalized = next !== undefined && /^\s*•\s+/.test(next) ? `- ${next.trim().slice(1).trim()}` : next
    const isPlain = line.trim() !== '' && !MD_BLOCK_LINE.test(line)
    const nextIsPlain =
      nextNormalized !== undefined &&
      nextNormalized.trim() !== '' &&
      !MD_BLOCK_LINE.test(nextNormalized) &&
      !/^ {0,3}(`{3,}|~{3,})/.test(nextNormalized)

    if (isPlain && nextIsPlain && !line.endsWith('  ')) {
      out.push(`${line}  `)
    } else {
      out.push(line)
    }
  }

  return { markdown: out.join('\n'), card: hasTableOrHeading }
}
