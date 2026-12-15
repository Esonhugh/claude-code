// One-line summary of a tool call for its collapsed card and the approval prompt.
const KEY_FIELDS = [
  'command',
  'file_path',
  'notebook_path',
  'pattern',
  'path',
  'url',
  'query',
  'description',
  'prompt',
  'summary',
  'message',
]

/** The text a message tool carries (a worker's report, a message to an agent), when it has one. */
export function toolMessage(name: string, input: string): string | undefined {
  if (name !== 'SubagentHandback' && name !== 'SendMessage') return undefined
  try {
    const message = (JSON.parse(input) as { message?: unknown }).message
    return typeof message === 'string' && message.trim() ? message : undefined
  } catch {
    return undefined
  }
}

export type AskQuestionOption = { label: string; description?: string; preview?: string }
export type AskQuestion = { question: string; header?: string; options: AskQuestionOption[]; multiSelect?: boolean }

export function parseAskQuestions(raw: unknown): AskQuestion[] {
  let obj = raw
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (typeof obj !== 'object' || obj === null) return []
  const list = (obj as { questions?: unknown }).questions
  if (!Array.isArray(list)) return []
  return list.flatMap(item => {
    if (typeof item !== 'object' || item === null) return []
    const q = item as Record<string, unknown>
    if (typeof q.question !== 'string' || !q.question.trim()) return []
    const options = Array.isArray(q.options)
      ? q.options.flatMap(o => {
          if (typeof o !== 'object' || o === null) return []
          const opt = o as Record<string, unknown>
          if (typeof opt.label !== 'string' || !opt.label.trim()) return []
          return [{
            label: opt.label,
            ...(typeof opt.description === 'string' && opt.description ? { description: opt.description } : {}),
            ...(typeof opt.preview === 'string' && opt.preview ? { preview: opt.preview } : {}),
          }]
        })
      : []
    return [{
      question: q.question,
      ...(typeof q.header === 'string' && q.header.trim() ? { header: q.header.trim() } : {}),
      options,
      ...(q.multiSelect === true ? { multiSelect: true } : {}),
    }]
  })
}

export function toolSummary(name: string, input: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  } catch {
    return input
  }
  if (typeof parsed !== 'object' || parsed === null) return input
  const fields = parsed as Record<string, unknown>
  if (name === 'AskUserQuestion') {
    const qs = parseAskQuestions(fields)
    if (qs.length) return qs.map(q => (q.header ? `${q.header}: ${q.question}` : q.question)).join(' · ')
  }
  if (name === 'SendMessage' && typeof fields.to === 'string') {
    const about = [fields.summary, fields.message].find(v => typeof v === 'string' && v.trim()) as string | undefined
    return about ? `→ ${fields.to} · ${about.split('\n')[0]}` : `→ ${fields.to}`
  }
  for (const key of KEY_FIELDS) {
    const value = fields[key]
    if (typeof value === 'string' && value) {
      const line = value.split('\n')[0]!
      return name === 'Grep' && typeof fields.path === 'string' && key === 'pattern'
        ? `${line} in ${fields.path}`
        : line
    }
  }
  return input
}

/**
 * What an approval prompt shows: all of what will run or be written. The
 * one-line summary would hide a command's later lines or a file's content.
 */
export function approvalText(name: string, input: string): string {
  let fields: Record<string, unknown>
  try {
    fields = JSON.parse(input) as Record<string, unknown>
  } catch {
    return input
  }
  if (typeof fields !== 'object' || fields === null) return input
  const { command, file_path: path, content, old_string: oldText, new_string: newText } = fields
  if (typeof command === 'string') return command
  if (typeof path === 'string' && typeof content === 'string') return `${path}\n\n${content}`
  if (typeof path === 'string' && typeof oldText === 'string' && typeof newText === 'string') {
    const mark = (sign: string, text: string) => text.split('\n').map(line => `${sign} ${line}`).join('\n')
    return `${path}\n\n${mark('-', oldText)}\n${mark('+', newText)}`
  }
  return toolSummary(name, input)
}

// CSI, OSC and other escape sequences terminal tools may print.
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '').replace(/\r\n?/g, '\n')
}
