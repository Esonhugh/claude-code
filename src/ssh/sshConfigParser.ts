import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { APIProvider } from '../utils/model/providers.js'
import { getInitialSettings } from '../utils/settings/settings.js'
import type { SSHConfig } from './createSSHSession.js'

export type ParsedSSHConfigHost = {
  alias: string
  hostName?: string
  user?: string
  port?: number
  identityFile?: string
}

export type DiscoveredSSHHost = {
  /** Identifier passed to `POST /api/sessions` as `ssh_host` (`sshConfigs[].id` or `~/.ssh/config` alias). */
  id: string
  /** Display name in the host picker. */
  name: string
  /** Underlying SSH destination (`user@host` or alias). */
  sshHost: string
  source: 'settings' | 'ssh_config'
  hostName?: string
  user?: string
  port?: number
  identityFile?: string
  startDirectory?: string
}

const MAX_INCLUDE_DEPTH = 5
const MAX_INCLUDE_FILES = 64

function hasInvalidChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return false
}

function isConcreteHostAlias(token: string): boolean {
  if (!token || token.startsWith('!') || token.startsWith('-')) return false
  if (token.includes('*') || token.includes('?')) return false
  return !hasInvalidChars(token)
}

/**
 * Splits a non-comment OpenSSH config line into `[keyword, ...args]`, handling
 * `Key=Value`, double-quoted arguments, and trailing `#` comments.
 */
export function tokenizeSSHConfigLine(rawLine: string): string[] {
  const trimmed = rawLine.trim()
  if (!trimmed || trimmed.startsWith('#')) return []

  const tokens: string[] = []
  let current = ''
  let inQuotes = false
  let firstTokenDone = false
  let equalsConsumed = false

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    if (ch === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (!inQuotes && ch === '#' && (current === '' || /\s/.test(trimmed[i - 1] ?? ' '))) {
      break
    }
    if (!inQuotes && !equalsConsumed && ch === '=') {
      if (!firstTokenDone && current.length > 0) {
        tokens.push(current)
        current = ''
        firstTokenDone = true
        equalsConsumed = true
        continue
      }
      if (firstTokenDone && tokens.length === 1 && current.length === 0) {
        equalsConsumed = true
        continue
      }
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
        firstTokenDone = true
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

function expandHomePath(pattern: string, home: string): string {
  if (pattern === '~') return home
  if (pattern.startsWith('~/') || pattern.startsWith('~\\')) {
    return join(home, pattern.slice(2))
  }
  return pattern
}

function globSegmentToRegExp(segment: string): RegExp {
  const escaped = segment.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  const regex = '^' + escaped.replace(/\*/g, '[^/\\\\]*').replace(/\?/g, '[^/\\\\]') + '$'
  return new RegExp(regex)
}

function expandIncludePattern(pattern: string, baseDir: string, home: string): string[] {
  const expanded = expandHomePath(pattern, home)
  const full = isAbsolute(expanded) ? expanded : resolve(baseDir, expanded)
  if (!full.includes('*') && !full.includes('?')) return [full]

  const normalized = full.replace(/\\/g, '/')
  const uncMatch = /^\/\/[^/]+\/[^/]+\//.exec(normalized)
  const driveMatch = /^[A-Za-z]:\//.exec(normalized)
  const isRooted = normalized.startsWith('/')
  const prefix = uncMatch ? uncMatch[0] : driveMatch ? driveMatch[0] : isRooted ? '/' : ''
  const rest = prefix ? normalized.slice(prefix.length) : normalized
  const parts = rest.split('/').filter(Boolean)

  let dirs = [prefix || '.']
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    const isLast = i === parts.length - 1
    if (!part.includes('*') && !part.includes('?')) {
      dirs = dirs.map(d => join(d, part))
      continue
    }
    const matcher = globSegmentToRegExp(part)
    const next: string[] = []
    for (const dir of dirs) {
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      const names = entries
        .filter(e => !e.name.startsWith('.') && (isLast ? e.isFile() || e.isSymbolicLink() : e.isDirectory() || e.isSymbolicLink()))
        .map(e => e.name)
        .filter(name => matcher.test(name))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      for (const name of names) {
        next.push(join(dir, name))
        if (next.length >= MAX_INCLUDE_FILES) break
      }
      if (next.length >= MAX_INCLUDE_FILES) break
    }
    dirs = next
    if (!dirs.length) break
  }
  return dirs
}

export function parseSSHConfigText(
  content: string,
  options: {
    sshDir?: string
    homeDir?: string
    filePath?: string
    visited?: Set<string>
    depth?: number
  } = {},
): ParsedSSHConfigHost[] {
  const home = options.homeDir ?? homedir()
  const sshDir = options.sshDir ?? join(home, '.ssh')
  const visited = options.visited ?? new Set<string>()
  const depth = options.depth ?? 0
  const byAlias = new Map<string, ParsedSSHConfigHost>()
  let activeEntries: ParsedSSHConfigHost[] = []
  let inMatchBlock = false

  const mergeEntry = (entry: ParsedSSHConfigHost) => {
    const existing = byAlias.get(entry.alias)
    if (!existing) {
      byAlias.set(entry.alias, { ...entry })
      return
    }
    if (existing.hostName === undefined && entry.hostName !== undefined) existing.hostName = entry.hostName
    if (existing.user === undefined && entry.user !== undefined) existing.user = entry.user
    if (existing.port === undefined && entry.port !== undefined) existing.port = entry.port
    if (existing.identityFile === undefined && entry.identityFile !== undefined) existing.identityFile = entry.identityFile
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const tokens = tokenizeSSHConfigLine(rawLine)
    if (tokens.length < 2) continue
    const keyword = tokens[0]!.toLowerCase()
    const args = tokens.slice(1)

    if (keyword === 'include') {
      if (depth >= MAX_INCLUDE_DEPTH || inMatchBlock) continue
      const includeBase = sshDir
      for (const pattern of args) {
        for (const target of expandIncludePattern(pattern, includeBase, home)) {
          if (visited.size >= MAX_INCLUDE_FILES) break
          const nested = parseSSHConfigFile(target, {
            sshDir,
            homeDir: home,
            visited,
            depth: depth + 1,
          })
          for (const item of nested) mergeEntry(item)
        }
      }
      continue
    }

    if (keyword === 'host') {
      inMatchBlock = false
      activeEntries = []
      for (const token of args) {
        if (!isConcreteHostAlias(token)) continue
        let entry = byAlias.get(token)
        if (!entry) {
          entry = { alias: token }
          byAlias.set(token, entry)
        }
        activeEntries.push(entry)
      }
      continue
    }

    if (keyword === 'match') {
      inMatchBlock = true
      activeEntries = []
      continue
    }

    if (!activeEntries.length) continue
    const value = args[0]!
    if (!value) continue

    if (keyword === 'hostname') {
      for (const entry of activeEntries) {
        if (entry.hostName === undefined) entry.hostName = value
      }
    } else if (keyword === 'user') {
      for (const entry of activeEntries) {
        if (entry.user === undefined) entry.user = value
      }
    } else if (keyword === 'port') {
      const port = Number(value)
      if (Number.isInteger(port) && port >= 1 && port <= 65535) {
        for (const entry of activeEntries) {
          if (entry.port === undefined) entry.port = port
        }
      }
    } else if (keyword === 'identityfile') {
      for (const entry of activeEntries) {
        if (entry.identityFile === undefined) entry.identityFile = value
      }
    }
  }

  return [...byAlias.values()]
}

export function parseSSHConfigFile(
  configPath?: string,
  options: {
    sshDir?: string
    homeDir?: string
    visited?: Set<string>
    depth?: number
  } = {},
): ParsedSSHConfigHost[] {
  const home = options.homeDir ?? homedir()
  const sshDir = options.sshDir ?? (configPath ? dirname(configPath) : join(home, '.ssh'))
  const target = configPath ?? join(sshDir, 'config')
  const visited = options.visited ?? new Set<string>()

  let canonical: string
  try {
    canonical = realpathSync(target)
  } catch {
    return []
  }
  if (visited.has(canonical)) return []
  visited.add(canonical)

  let text: string
  try {
    text = readFileSync(canonical, 'utf8')
  } catch {
    return []
  }
  return parseSSHConfigText(text, {
    sshDir,
    homeDir: home,
    filePath: canonical,
    visited,
    depth: options.depth ?? 0,
  })
}

export function checkSSHProviderSupport(provider: APIProvider): {
  supported: boolean
  reason?: string
} {
  if (
    provider === 'firstParty' ||
    provider === 'openai' ||
    provider === 'gemini'
  ) {
    return { supported: true }
  }
  return {
    supported: false,
    reason: `claude ssh does not support the ${provider} provider; use Anthropic OAuth, OpenAI, Gemini, ANTHROPIC_API_KEY, or an Anthropic-compatible ANTHROPIC_BASE_URL gateway`,
  }
}

export function discoverSSHHosts(options: {
  sshConfigPath?: string
  homeDir?: string
  settingsConfigs?: SSHConfig[]
} = {}): DiscoveredSSHHost[] {
  const settingsConfigs = options.settingsConfigs ?? getInitialSettings().sshConfigs ?? []
  const out: DiscoveredSSHHost[] = []
  const seenIds = new Set<string>()

  for (const cfg of settingsConfigs) {
    const id = cfg.id?.trim()
    const sshHost = cfg.sshHost?.trim()
    if (!id || !sshHost || sshHost.startsWith('-') || hasInvalidChars(sshHost) || seenIds.has(id)) continue
    seenIds.add(id)
    out.push({
      id,
      name: cfg.name?.trim() || sshHost,
      sshHost,
      source: 'settings',
      ...(cfg.sshPort !== undefined && { port: cfg.sshPort }),
      ...(cfg.sshIdentityFile && { identityFile: cfg.sshIdentityFile }),
      ...(cfg.startDirectory && { startDirectory: cfg.startDirectory }),
    })
  }

  const sshConfigPath = options.sshConfigPath ?? (process.env.CLAUDE_CODE_SSH_CONFIG?.trim() || undefined)
  const parsed = parseSSHConfigFile(sshConfigPath, {
    homeDir: options.homeDir,
    ...(sshConfigPath && { sshDir: dirname(sshConfigPath) }),
  })
  for (const host of parsed) {
    if (seenIds.has(host.alias)) continue
    seenIds.add(host.alias)
    out.push({
      id: host.alias,
      name: host.alias,
      sshHost: host.alias,
      source: 'ssh_config',
      ...(host.hostName && { hostName: host.hostName }),
      ...(host.user && { user: host.user }),
      ...(host.port !== undefined && { port: host.port }),
      ...(host.identityFile && { identityFile: host.identityFile }),
    })
  }

  return out
}
