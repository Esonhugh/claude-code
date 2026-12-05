/**
 * The machine-readable result line `claude plugin install|update --json`
 * prints, and the shownCommand record `--accept-command` names. Matches
 * official 2.1.332 (MOe, mFo, V, q).
 */
import { createHash, randomUUID } from 'crypto'
import { readFile, stat } from 'fs/promises'
import { join } from 'path'
import { execFileNoThrowWithCwd } from '../../utils/execFileNoThrow.js'
import { gitExe } from '../../utils/git.js'
import { loadKnownMarketplacesConfigSafe } from '../../utils/plugins/marketplaceManager.js'
import { parsePluginIdentifier } from '../../utils/plugins/pluginIdentifier.js'
import { writeToStdout } from '../../utils/process.js'

export type ShownCommand =
  | {
      kind: 'command_source'
      pluginId: string
      command: string
      mode: 'copy' | 'link'
      catalogRevision: string
      acceptCommandMatched?: boolean
      previousAcceptance?: 'changed'
    }
  | {
      kind: 'entry_helper'
      pluginId: string
      command: string
      archiveUrl: string
      catalogRevision: string
      acceptCommandMatched?: boolean
    }

// Only a refusal to run a shown command reports the command it showed.
const SHOWN_COMMAND_FAILURES = new Set([
  'command_source_refused',
  'command_source_declined',
  'entry_helper_unconfirmed',
  'entry_helper_declined',
])

// Characters a terminal could hide or reinterpret are written as \uXXXX.
const HIDDEN_CHARACTERS =
  /[\p{Cf}\p{Co}\p{Cn}\u2028\u2029\u007F-\u009F\p{Default_Ignorable_Code_Point}\u2800]/gu

export function escapeResultLine(line: string): string {
  return line.replace(HIDDEN_CHARACTERS, chars =>
    Array.from(
      { length: chars.length },
      (_, i) => `\\u${chars.charCodeAt(i).toString(16).padStart(4, '0')}`,
    ).join(''),
  )
}

let resultNonce: { value: string | undefined } | undefined

/**
 * CLAUDE_CODE_RESULT_NONCE is echoed back in the result line, then removed
 * from the environment so no command this run starts can read it.
 */
export function takeResultNonce(): void {
  if (resultNonce) return
  resultNonce = { value: process.env.CLAUDE_CODE_RESULT_NONCE || undefined }
  delete process.env.CLAUDE_CODE_RESULT_NONCE
}

export function _resetResultNonceForTesting(): void {
  resultNonce = undefined
}

export function shownCommandSha256(shown: ShownCommand): string {
  const fields =
    shown.kind === 'command_source'
      ? [shown.kind, shown.pluginId, shown.command, shown.mode, shown.catalogRevision]
      : [shown.kind, shown.pluginId, shown.command, shown.archiveUrl, shown.catalogRevision]
  return sha256(JSON.stringify(fields))
}

export function acceptCommandMatches(
  acceptCommand: string | undefined,
  shown: ShownCommand,
): boolean {
  return (
    acceptCommand !== undefined &&
    acceptCommand.trim().toLowerCase() === shownCommandSha256(shown)
  )
}

export function writePluginJsonResult(
  result: Record<string, unknown> & {
    failureCode?: string
    shownCommand?: ShownCommand
  },
): void {
  takeResultNonce()
  const { shownCommand, ...fields } = result
  const shown =
    shownCommand && result.failureCode && SHOWN_COMMAND_FAILURES.has(result.failureCode)
      ? { ...shownCommand, sha256: shownCommandSha256(shownCommand) }
      : undefined
  writeToStdout(
    `${escapeResultLine(JSON.stringify({ ...fields, shownCommand: shown, nonce: resultNonce?.value }))}\n`,
  )
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

// Key order is not part of a value: objects become sorted [key, value] lists.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return ['[', ...value.map(canonical)]
  if (value !== null && typeof value === 'object')
    return [
      '{',
      ...Object.keys(value)
        .sort()
        .map(key => [key, canonical((value as Record<string, unknown>)[key])]),
    ]
  return value
}

function parseJson(text: string): unknown {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function catalogDigest(location: string): Promise<string> {
  let catalog: string
  let isDirectory = true
  try {
    catalog = await readFile(join(location, '.claude-plugin', 'marketplace.json'), 'utf8')
  } catch (error) {
    if (!isMissing(error)) throw error
    catalog = await readFile(location, 'utf8')
    isDirectory = false
  }
  const manifest = isDirectory
    ? await readFile(join(location, 'package.json'), 'utf8').catch((error: unknown) => {
        if (isMissing(error)) return null
        throw error
      })
    : null
  return sha256(
    JSON.stringify([
      canonical(parseJson(catalog)),
      manifest === null ? null : canonical(parseJson(manifest)),
    ]),
  )
}

/**
 * The marketplace catalog a shown command came from: a git marketplace's
 * checked-out commit, otherwise a digest of its marketplace.json (and
 * package.json). A refresh that moves the catalog changes the sha256, so an
 * earlier --accept-command no longer matches.
 */
export async function catalogRevision(pluginId: string): Promise<string> {
  const unreadable = `unreadable:${randomUUID()}`
  const { marketplace } = parsePluginIdentifier(pluginId)
  if (marketplace === undefined) return unreadable
  const known = (await loadKnownMarketplacesConfigSafe())[marketplace]
  if (known === undefined) return unreadable
  const { source, installLocation } = known
  try {
    if (
      (source.source === 'github' || source.source === 'git') &&
      (await stat(join(installLocation, '.git')).then(() => true, () => false))
    ) {
      const head = await execFileNoThrowWithCwd(gitExe(), ['rev-parse', 'HEAD'], {
        cwd: installLocation,
      })
      return head.code === 0 ? `git:${head.stdout.trim()}` : unreadable
    }
    const digest = await catalogDigest(installLocation)
    return source.source === 'settings'
      ? `settings:${sha256(JSON.stringify([digest, canonical(source)]))}`
      : `sha256:${digest}`
  } catch {
    return unreadable
  }
}
