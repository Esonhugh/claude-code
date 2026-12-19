import { extractHeredocs } from './heredoc.js'

const HEREDOC_BODY_PLACEHOLDER = '__HEREDOC_BODY__'

const CAT_QUOTED_HEREDOC_RE =
  /^\$\(cat[ \t]*<<(-?)[ \t]*(?:'([A-Za-z_]\w*)'|\\([A-Za-z_]\w*))[ \t]*\n/

/**
 * Replaces the interior text of verified literal (quoted or backslash-escaped)
 * heredocs with a short literal placeholder while keeping the surrounding
 * `<<'DELIM'\n...\nDELIM` shell syntax valid.
 *
 * Unquoted heredocs (`<<DELIM`) are intentionally left untouched because bash
 * expands `$()`, backticks, and `${}` inside unquoted heredoc bodies.
 *
 * Used by Bash permission checking (official 2.1.349) so >10,000-character
 * commands carrying long literal heredocs (such as `git commit -m "$(cat <<'EOF' ...)"`)
 * do not fail analysis or falsely trigger `deny` / `ask` rules on prose inside
 * the heredoc body.
 */
export function stripLiteralHeredocBodies(command: string): string {
  if (!command.includes('<<')) return command

  const afterCatSubst = stripQuotedCatSubstitutionBodies(command)
  return stripTopLevelQuotedHeredocBodies(afterCatSubst)
}

function stripQuotedCatSubstitutionBodies(command: string): string {
  if (!command.includes('$(')) return command
  if (/\$['"]/.test(command)) return command

  let out = ''
  let lastEmit = 0
  let inSingleQuote = false
  let inDoubleQuote = false
  let inComment = false

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!

    if (ch === '\n') {
      inComment = false
      continue
    }

    if (inSingleQuote) {
      if (ch === "'") inSingleQuote = false
      continue
    }

    if (inComment) {
      continue
    }

    if (ch === '\\') {
      // Outside single quotes, backslash escapes the next char (in double
      // quotes it escapes $, `, ", \, newline, which covers `\$`).
      i++
      continue
    }

    if (!inDoubleQuote && ch === "'") {
      inSingleQuote = true
      continue
    }
    if (ch === '"') {
      inDoubleQuote = !inDoubleQuote
      continue
    }
    if (!inDoubleQuote && ch === '#') {
      inComment = true
      continue
    }

    if (
      ch === '$' &&
      command[i + 1] === '(' &&
      command[i + 2] !== '('
    ) {
      const m = CAT_QUOTED_HEREDOC_RE.exec(command.slice(i))
      if (!m) continue
      const isDash = m[1] === '-'
      const delimiter = (m[2] ?? m[3])!
      const bodyStart = i + m[0].length

      let lineStart = bodyStart
      let closingLineStart = -1
      let closeParenIdx = -1
      let ambiguous = false

      while (lineStart <= command.length) {
        const nl = command.indexOf('\n', lineStart)
        const lineEnd = nl === -1 ? command.length : nl
        const rawLine = command.slice(lineStart, lineEnd)
        const checkLine = isDash ? rawLine.replace(/^\t+/, '') : rawLine

        if (checkLine === delimiter) {
          if (nl !== -1) {
            const nextNl = command.indexOf('\n', nl + 1)
            const nextEnd = nextNl === -1 ? command.length : nextNl
            const nextLine = command.slice(nl + 1, nextEnd)
            const parenMatch = /^[ \t]*\)/.exec(nextLine)
            if (parenMatch) {
              closingLineStart = lineStart
              closeParenIdx = nl + 1 + parenMatch[0].length - 1
            }
          }
          break
        }

        if (
          checkLine.length > delimiter.length &&
          checkLine.startsWith(delimiter)
        ) {
          const afterDelim = checkLine.slice(delimiter.length)
          if (/^[)}`|&;(<>]/.test(afterDelim)) {
            ambiguous = true
            break
          }
        }

        if (nl === -1) break
        lineStart = nl + 1
      }

      if (!ambiguous && closingLineStart !== -1 && closeParenIdx !== -1) {
        out +=
          command.slice(lastEmit, bodyStart) + HEREDOC_BODY_PLACEHOLDER + '\n'
        lastEmit = closingLineStart
        i = closeParenIdx
      }
    }
  }

  if (lastEmit === 0) return command
  return out + command.slice(lastEmit)
}

function stripTopLevelQuotedHeredocBodies(command: string): string {
  if (!command.includes('<<')) return command
  const { heredocs } = extractHeredocs(command, { quotedOnly: true })
  if (heredocs.size === 0) return command

  const infos = [...heredocs.values()].sort(
    (a, b) => a.contentStartIndex - b.contentStartIndex,
  )
  let out = ''
  let cursor = 0
  for (const info of infos) {
    // info.contentStartIndex points at the `\n` right before the body;
    // info.contentEndIndex points right after the closing delimiter line.
    const bodyStart = info.contentStartIndex + 1
    const bodyRegion = command.slice(bodyStart, info.contentEndIndex)
    const lastNl = bodyRegion.lastIndexOf('\n')
    const closingLineStart =
      lastNl === -1 ? bodyStart : bodyStart + lastNl + 1
    if (bodyStart < cursor || closingLineStart < bodyStart) {
      return command
    }
    out +=
      command.slice(cursor, bodyStart) +
      (closingLineStart > bodyStart ? HEREDOC_BODY_PLACEHOLDER + '\n' : '')
    cursor = closingLineStart
  }
  return out + command.slice(cursor)
}
