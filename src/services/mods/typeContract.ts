import type { ModStateReference } from './types.js'

export type ModStateDeclaration = { plugin: string; keys: string[] }
export type ModTypeContract = {
  nouns: string[]
  state: ModStateDeclaration[]
}

type Token = { kind: 'word' | 'string' | 'punct' | 'stray' | 'reference'; text: string; line: number }
type Lexed = { end: number; line: number; token?: Token }
const transpiler = new Bun.Transpiler({ loader: 'ts' })
const CLAUDE_CODE = 'claude-code'

// A port of official 2.1.329's contract check: it lists every problem instead of stopping at the first.
const is = (token: Token | undefined, kind: Token['kind'], ...texts: string[]) => token?.kind === kind && texts.includes(token.text)
const depth = (token: Token | undefined) => is(token, 'punct', '{', '(', '[') ? 1 : is(token, 'punct', '}', ')', ']') ? -1 : 0
const pragma = (text: string) => /@ts-/i.test(text) ? '@ts-' : /\u2500\u2500 from plugin |\/\/\s*Skipped:/.test(text) ? 'framing' : undefined

function blockComment(text: string, start: number, line: number): Lexed {
  const close = text.indexOf('*/', start + 2)
  const end = close === -1 ? text.length : close + 2
  const body = text.slice(start, end)
  const stray = close === -1 ? '/*' : pragma(body)
  const next = { end, line: line + (body.match(/\r\n|[\n\r\u2028\u2029]/g)?.length ?? 0) }
  return stray ? { ...next, token: { kind: 'stray', text: stray, line } } : next
}

function lineComment(text: string, start: number, line: number): Lexed {
  const length = text.slice(start).search(/[\n\r\u2028\u2029]/)
  const end = length === -1 ? text.length : start + length
  const body = text.slice(start, end).trim()
  const stray = pragma(body)
  const token: Token | undefined = body.startsWith('///') ? { kind: 'reference', text: body, line } : stray ? { kind: 'stray', text: stray, line } : undefined
  return token ? { end, line, token } : { end, line }
}

function quoted(text: string, start: number, line: number): Lexed {
  const quote = text[start] ?? ''
  let value = ''
  let at = start + 1
  while (at < text.length) {
    const char = text[at] ?? ''
    const escaped = char === '\\' && at + 1 < text.length
    if (char === quote || char === '\n' || char === '\r') break
    value += escaped ? text[at + 1] ?? '' : char
    at += escaped ? 2 : 1
  }
  return text[at] === quote
    ? { end: at + 1, line, token: { kind: 'string', text: value, line } }
    : { end: at, line, token: { kind: 'stray', text: quote, line } }
}

function word(text: string, start: number, line: number): Lexed {
  let end = start + 1
  while (end < text.length && /[\w$]/.test(text[end] ?? '')) end += 1
  return { end, line, token: { kind: 'word', text: text.slice(start, end), line } }
}

function lex(text: string): Token[] {
  const tokens: Token[] = []
  const templates: number[] = []
  let braces = 0
  let at = 0
  let line = 1
  let inTemplate = false
  let templateLine = 1
  while (at < text.length) {
    const char = text[at] ?? ''
    const newline = char === '\n' || char === '\u2028' || char === '\u2029' || char === '\r' && text[at + 1] !== '\n'
    if (inTemplate) {
      const opens = char === '$' && text[at + 1] === '{'
      if (opens) templates.push(braces)
      inTemplate = !opens && char !== '`'
      line += newline ? 1 : 0
      at += char === '\\' || opens ? 2 : 1
      continue
    }
    const pair = text.slice(at, at + 2)
    const reader = pair === '//' ? lineComment : pair === '/*' ? blockComment : char === "'" || char === '"' ? quoted : /[\w$]/.test(char) ? word : undefined
    if (reader) {
      const read = reader(text, at, line)
      if (read.token) tokens.push(read.token)
      at = read.end
      line = read.line
      continue
    }
    const backtick = char === '`'
    const closesInterpolation = char === '}' && templates.length > 0 && braces === templates.at(-1)
    const space = /[\t\n\v\f\r \u2028\u2029]/.test(char)
    const slash = char === '/' || char === '\\'
    const stray = !space && !(/[!-~]/.test(char) && !slash)
    if (backtick) {
      tokens.push({ kind: 'string', text: '`', line })
      templateLine = line
    }
    if (stray) tokens.push({ kind: 'stray', text: slash ? char : 'other', line })
    if (closesInterpolation) templates.pop()
    if (!backtick && !closesInterpolation && !stray && !space) {
      tokens.push({ kind: 'punct', text: char, line })
      braces += char === '{' ? 1 : char === '}' ? -1 : 0
    }
    inTemplate = backtick || closesInterpolation
    line += newline ? 1 : 0
    at += 1
  }
  if (inTemplate || templates.length > 0) tokens.push({ kind: 'stray', text: '`', line: templateLine })
  return tokens
}

function nestedScope(tokens: Token[], at: number): string | undefined {
  const [first, second, third] = [tokens[at], tokens[at + 1], tokens[at + 2]]
  if (is(first, 'word', 'global') && is(second, 'punct', '{')) return '`global { \u2026 }` augments the global scope'
  if (is(first, 'word', 'module', 'namespace') && second?.kind === 'string') return `a nested \`module '${second.text}'\` augments another module`
  if (is(first, 'word', 'as') && is(second, 'word', 'namespace')) return '`as namespace` declares a global'
  if (is(first, 'word', 'interface') && second?.kind === 'word' && second.line !== first?.line) return '`interface` without its name on the same line'
  if (is(first, 'word', 'interface') && is(second, 'word', 'EngineInterface') && !is(third, 'punct', '{')) return '`EngineInterface` takes members only, no `extends` or type parameters'
  return undefined
}

function scopeProblems(tokens: Token[]): string[] {
  const problems: string[] = []
  let level = 0
  for (const [at, token] of tokens.entries()) {
    const problem = level === 0 && is(tokens[at - 1], 'word', 'declare') && is(token, 'word', 'module') ? undefined : nestedScope(tokens, at)
    level += depth(token)
    if (problem !== undefined) problems.push(`line ${token.line}: ${problem}; the contract may only augment 'claude-code', at its top level`)
  }
  return problems
}

const opensInterface = (tokens: Token[], at: number, name: string) =>
  is(tokens[at], 'word', 'interface') && is(tokens[at + 1], 'word', name) && tokens[at + 1]?.line === tokens[at]?.line && is(tokens[at + 2], 'punct', '{')

function closingBrace(tokens: Token[], start: number): number {
  let level = 0
  for (let at = start; at < tokens.length; at += 1) {
    if (!is(tokens[at], 'punct', '{', '}')) continue
    level += tokens[at]?.text === '{' ? 1 : -1
    if (level === 0) return at
  }
  return tokens.length
}

function memberNames(tokens: Token[], start: number): string[] {
  const names: string[] = []
  const end = closingBrace(tokens, start)
  let level = 0
  let afterSeparator = true
  for (let at = start + 1; at < end; at += 1) {
    const separator = level === 0 && is(tokens[at], 'punct', ';', ',')
    const newLine = (tokens[at - 1]?.line ?? 0) < (tokens[at]?.line ?? 0)
    const nameAt = tokens[at]?.text === 'readonly' && tokens[at + 1]?.kind !== 'punct' ? at + 1 : at
    const name = tokens[nameAt]
    const member = level === 0 && (afterSeparator || newLine) && name !== undefined && name.kind !== 'punct' && is(tokens[nameAt + 1], 'punct', ':', '?', '(', '<')
    level += depth(tokens[at])
    afterSeparator = separator
    if (member) names.push(name.text)
  }
  return names
}

function nouns(tokens: Token[], blocks: { start: number; end: number }[]): string[] {
  const found = new Set<string>()
  for (const { start, end } of blocks)
    for (let at = start; at < end; at += 1)
      if (opensInterface(tokens, at, 'EngineInterface')) memberNames(tokens, at + 2).forEach(name => found.add(name))
  return [...found]
}

function states(tokens: Token[], blocks: { start: number; end: number }[]): ModStateDeclaration[] {
  const found = new Map<string, Set<string>>()
  for (const { start, end } of blocks)
    for (let at = start; at < end; at += 1) {
      if (!opensInterface(tokens, at, 'PluginState')) continue
      const body = at + 2
      const close = closingBrace(tokens, body)
      const plugins = new Set(memberNames(tokens, body))
      let level = 0
      for (let member = body + 1; member < close; member += 1) {
        const token = tokens[member]
        if (level === 0 && token !== undefined && token.kind !== 'punct' && plugins.has(token.text) && is(tokens[member + 1], 'punct', ':') && is(tokens[member + 2], 'punct', '{')) {
          const keys = found.get(token.text) ?? new Set<string>()
          memberNames(tokens, member + 2).forEach(key => keys.add(key))
          found.set(token.text, keys)
        }
        level += depth(token)
      }
    }
  return [...found].map(([plugin, keys]) => ({ plugin, keys: [...keys] }))
}

const framingLines = (text: string) => text.split(/\r\n|[\n\r\u2028\u2029]/).flatMap((line, index) =>
  /^\s*(?:\*\s*)?\/\/\s*(?:\u2500\u2500 from plugin |Skipped:)/.test(line) || /^\s*(?:\/\/\/?|\/?\*)\s*@ts-/i.test(line)
    ? [`line ${index + 1}: a line that would read as the roll-up's framing or a compiler pragma once copied; a contract carries neither`]
    : [])

function outsideReferences(tokens: Token[]): string[] {
  const problems: string[] = []
  let reported = 0
  for (const [at, token] of tokens.entries()) {
    const next = tokens[at + 1]
    const after = tokens[at + 2]
    const called = is(next, 'punct', '(') && after?.kind === 'string'
    const imports = token.kind === 'word' && token.text === 'import' && (next?.kind === 'string' || next?.kind === 'word' || is(next, 'punct', '{', '*') || called)
    const fresh = token.line !== reported
    const from = is(token, 'word', 'from') && fresh && next?.kind === 'string'
    const requires = is(token, 'word', 'require') && fresh && called
    const what = token.kind === 'reference' ? 'a triple-slash reference' : imports ? '`import`' : from ? `\`from '${next?.text}'\`` : requires ? `\`require('${after?.text}')\`` : undefined
    if (what === undefined) continue
    reported = token.line
    problems.push(`line ${token.line}: ${what} reaches outside the file; the contract must be self-contained (no import, export \u2026 from, require or reference)`)
  }
  return problems
}

const invisibleLines = (text: string) => text.split('\n').flatMap((line, index) =>
  /[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(line.replace(/[\t\r]/g, ''))
    ? [`line ${index + 1}: an invisible or reordering character (control, bidi, zero-width, line separator); a contract holds none`]
    : [])

function parseError(text: string): string | undefined {
  try {
    transpiler.transformSync(text)
    return undefined
  } catch (error) {
    // Official drops invisible characters from Bun's message and names the position it reports.
    const describe = (error: unknown) => {
      const position = (error as { position?: { line: number; column: number } | null }).position
      const message = (error instanceof Error ? error.message : String(error)).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029]/gu, '').trim()
      return `${message}${position ? ` (line ${position.line}, column ${position.column})` : ''}`
    }
    return `does not parse as TypeScript: ${error instanceof AggregateError ? error.errors.map(describe).join('; ') : describe(error)}`
  }
}

function runnableOutput(text: string): string[] {
  const output = transpiler.transformSync(text).replace(/^\s*export\s*\{\s*\};?\s*$/m, '').trim()
  return output === '' ? [] : [`the contract holds code that would run (\`${output.split('\n')[0]}\`); a contract is types only`]
}

const runnableDeclarations = (tokens: Token[]) => tokens.flatMap((token, at) => {
  const previous = tokens[at - 1]
  const declares = is(token, 'word', 'class', 'const', 'enum', 'function', 'let', 'var')
  const starts = previous === undefined || previous.line < token.line || is(previous, 'punct', ';', '{', '}') || is(previous, 'word', 'abstract', 'async', 'declare', 'default', 'export')
  return declares && starts && !is(tokens[at + 1], 'punct', ':', '?', '(', '<')
    ? [`line ${token.line}: \`${token.text}\` declares something that runs; a contract holds types only`]
    : []
})

const strayNames: Record<string, string> = {
  '/': 'a `/` outside a comment or string (a regular expression or arithmetic)',
  '\\': 'a `\\` outside a string',
  '`': 'a template literal that never closes',
  "'": 'a string that never closes on its line',
  '"': 'a string that never closes on its line',
  '/*': 'a comment that never closes',
  '@ts-': 'a `@ts-` compiler pragma in a comment',
  framing: "a comment that imitates the roll-up's banner or trailer",
  other: 'a character outside plain ASCII (or a control character) in code',
}

const strays = (tokens: Token[]) => tokens.filter(token => token.kind === 'stray').map(token =>
  `line ${token.line}: ${strayNames[token.text] ?? `\`${token.text}\``}: a type contract never holds one, so the check refuses it rather than read past it`)

function topLevelProblem(tokens: Token[], at: number): string | undefined {
  const [first, second, third, fourth] = [tokens[at], tokens[at + 1], tokens[at + 2], tokens[at + 3]]
  const block = is(first, 'word', 'declare') && is(second, 'word', 'module') && third?.kind === 'string' && first?.line === second?.line && second?.line === third.line && is(fourth, 'punct', '{')
  if (block && third.text !== CLAUDE_CODE) return `augments module '${third.text}'; the contract may only augment '${CLAUDE_CODE}'`
  if (is(first, 'word', 'declare') && !block) return `\`declare\` at the top level opens only \`declare module '${CLAUDE_CODE}' { \u2026 }\`, its three words on one line`
  if (is(first, 'word', 'export') && !is(second, 'word', 'type', 'interface')) return '`export` at the top level is followed by `type` or `interface`: a contract exports types and nothing else'
  if (is(first, 'word', 'abstract', 'async', 'default', 'module', 'namespace')) return `\`${first?.text}\` at the top level: a contract holds type exports and \`declare module '${CLAUDE_CODE}'\` blocks only`
  if (is(first, 'word', 'type', 'interface') && !is(tokens[at - 1], 'word', 'export', 'import')) return `a top-level \`${first?.text}\` without \`export\` would be global in a dependent's program; export it`
  return undefined
}

function topLevel(tokens: Token[]): { problems: string[]; blocks: { start: number; end: number }[] } {
  const problems: string[] = []
  const blocks: { start: number; end: number }[] = []
  let level = 0
  let at = 0
  while (at < tokens.length) {
    const [first, second, third] = [tokens[at], tokens[at + 1], tokens[at + 2]]
    const problem = level === 0 && first?.kind === 'word' ? topLevelProblem(tokens, at) : undefined
    const opens = level === 0 && (problem === undefined || problem.startsWith('augments')) && is(first, 'word', 'declare') && is(second, 'word', 'module') && third?.kind === 'string'
    level += depth(first)
    if (problem !== undefined) problems.push(`line ${first?.line}: ${problem}`)
    if (!opens) {
      at += 1
      continue
    }
    const end = closingBrace(tokens, at + 3)
    if (end === tokens.length) problems.push(`line ${first?.line}: \`declare module\` never closes: the text does not lex as a type contract, so the check refuses it`)
    blocks.push({ start: at + 4, end })
    at = end + 1
  }
  return { problems, blocks }
}

export function checkModTypeContract(text: string): ModTypeContract & { problems: string[] } {
  const unparsed = parseError(text)
  if (unparsed !== undefined) return { problems: [unparsed], nouns: [], state: [] }
  const all = lex(text)
  const tokens = all.filter(token => token.kind !== 'reference')
  const top = topLevel(tokens)
  const problems = [
    ...invisibleLines(text),
    ...strays(all),
    ...framingLines(text),
    ...outsideReferences(all),
    ...top.problems,
    ...runnableDeclarations(tokens),
    ...runnableOutput(text),
    ...scopeProblems(tokens),
    // eslint-disable-next-line no-control-regex -- Official strips C0/C1 controls from each problem.
  ].map(problem => problem.replace(/[\x00-\x08\x0E-\x1F\x7F-\x9F]/g, '').replace(/\s+/g, ' ').trim())
  return { problems, nouns: nouns(tokens, top.blocks), state: states(tokens, top.blocks) }
}

export function parseModTypeContract(text: string): ModTypeContract {
  const { problems, nouns, state } = checkModTypeContract(text)
  if (problems.length > 0) throw new AggregateError(problems.map(problem => new Error(problem)), problems.join('; '))
  return { nouns, state }
}

const ENGINE_STATE_KEYS = ['mode', 'rules', 'servers', 'plugins', 'focus', 'cellPixels'] as const

export function validateModStateReferences(input: {
  owner: string
  references: { reads: ModStateReference[]; writes: ModStateReference[] }
  declared: ModStateDeclaration[]
  /** Undefined outside a session: no other plugin's contract was read, so foreign keys stay unchecked. */
  others?: ModStateDeclaration[]
}): { problems: string[]; unchecked: string[] } {
  const known = new Map<string, Set<string>>([
    ['engine', new Set<string>(ENGINE_STATE_KEYS)],
  ])
  for (const declaration of [...input.declared, ...(input.others ?? [])]) {
    if (declaration.plugin === 'engine') continue
    const keys = known.get(declaration.plugin) ?? new Set<string>()
    declaration.keys.forEach(key => keys.add(key))
    known.set(declaration.plugin, keys)
  }
  const problems: string[] = []
  const unchecked = new Set<string>()
  // Wording of official 2.1.329+: a name is quoted unless it is plain.
  const spell = (name: string) => /^[\w$@-]+$/.test(name) ? name : JSON.stringify(name)
  for (const reference of input.references.writes) {
    if (reference.plugin === 'engine' || reference.plugin !== input.owner) {
      problems.push(`$.state.set refers to ${spell(reference.plugin)}.${spell(reference.key)}, which ${reference.plugin} owns: only a value's owner writes it (to change what is written, hook ${reference.plugin}'s state.set and rewrite e.value)`)
    }
  }
  for (const reference of [...input.references.reads, ...input.references.writes]) {
    const display = `${spell(reference.plugin)}.${spell(reference.key)}`
    const found = known.get(reference.plugin)?.has(reference.key)
    if (reference.plugin !== input.owner && reference.plugin !== 'engine' && input.others === undefined) {
      unchecked.add(display)
      continue
    }
    if (!found) {
      problems.push(reference.plugin === input.owner
        ? `${display} is not declared: the manifest's types contract must name it in interface PluginState { ${reference.plugin}: { ${reference.key}: ... } }`
        : reference.plugin === 'engine'
          ? `${display} is not declared: EngineState defines only ${ENGINE_STATE_KEYS.join(', ')}`
          : `${display} is not declared: no enabled plugin's contract names it in PluginState`)
    }
  }
  return { problems: [...new Set(problems)], unchecked: [...unchecked] }
}
