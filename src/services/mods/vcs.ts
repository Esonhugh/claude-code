import { mkdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { execFileNoThrowWithCwd } from '../../utils/execFileNoThrow.js'
import type { ModInput } from './types.js'

export type VcsWorkingCopy = {
  vcs: string
  root: string
  mainRoot: string | null
  revision: string | null
  branch: string | null
  defaultBranch: string | null
  remote: string | null
}

export type VcsDiffFile = {
  path: string
  oldPath?: string
  added: number
  removed: number
  isBinary: boolean
  isUntracked: boolean
  patch?: string
}

export type VcsDiffResult =
  | { base: string; files: readonly VcsDiffFile[] }
  | { unknown: string | null }

export type VcsListedCopy = {
  path: string
  vcs: string
  branch?: string
}

export type VcsChange = {
  path: string
  state: 'modified' | 'added' | 'deleted' | 'untracked' | 'conflict'
}

export type VcsStatusResult =
  | {
      changes: readonly VcsChange[]
      unpublished: number
      revision?: string
    }
  | { unknown: string }

export type VcsIsolateResult =
  | {
      path: string
      vcs: string
      branch?: string
      revision?: string
    }
  | { deny: string }

export type VcsReleaseResult =
  | { isReleased: true; note?: string }
  | { kept: string }

const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const VALID_BRANCH_TOKEN = /^[A-Za-z0-9._/@#:+-]{1,100}$/
const VALID_VCS_SLUG = /^[a-z0-9][a-z0-9_-]{0,31}$/
const VALID_ISOLATE_NAME_PART = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$/

function gitSafeArgs(subArgs: readonly string[]): string[] {
  const nullHooks = process.platform === 'win32' ? '\\\\.\\NUL' : '/dev/null'
  return ['-c', `core.hooksPath=${nullHooks}`, ...subArgs]
}

async function runGit(
  cwd: string,
  subArgs: readonly string[],
  signal?: AbortSignal,
) {
  return execFileNoThrowWithCwd('git', gitSafeArgs(subArgs), {
    cwd,
    abortSignal: signal,
    timeout: 15_000,
  })
}

export function stripVcsRemoteCredentials(
  remote: string | null | undefined,
): string | null {
  if (typeof remote !== 'string') return null
  const trimmed = remote.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) {
      parsed.username = ''
      parsed.password = ''
    }
    return parsed.toString()
  } catch {
    // SCP-like git@host:owner/repo or ssh://-less remote: strip user:pass@ before host
    return trimmed.replace(/^([^@:/]+):([^@/]+)@/, '$1@')
  }
}

function isSafeListedPath(p: string): boolean {
  if (!p || !isAbsolute(p)) return false
  for (let i = 0; i < p.length; i++) {
    const code = p.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || p[i] === '<' || p[i] === '>') {
      return false
    }
  }
  return true
}

export function isValidIsolateName(name: string): boolean {
  if (!name || name.length > 128) return false
  // Refuse agent ID shapes (e.g. a0123abcd) or parts starting with '-' or '.'/ '..'
  if (/^a[0-9a-z]{8}$/.test(name)) return false
  const parts = name.split('/')
  return parts.every(
    part =>
      part !== '.' &&
      part !== '..' &&
      !part.startsWith('-') &&
      VALID_ISOLATE_NAME_PART.test(part),
  )
}

function extractUnifiedHunks(rawDiff: string): Map<string, string> {
  const result = new Map<string, string>()
  const sections = rawDiff.split(/^diff --git /m)
  for (const section of sections) {
    if (!section.trim()) continue
    const lines = section.split('\n')
    let filePath: string | undefined
    for (const line of lines) {
      if (line.startsWith('+++ b/')) {
        filePath = line.slice('+++ b/'.length).trim()
        break
      }
      if (line.startsWith('--- a/') && !filePath) {
        filePath = line.slice('--- a/'.length).trim()
      }
    }
    const hunkIdx = section.search(/^@@ /m)
    if (filePath && hunkIdx !== -1) {
      result.set(filePath, section.slice(hunkIdx).trimEnd())
    }
  }
  return result
}

function matchesFilterPaths(
  relPath: string,
  oldPath: string | undefined,
  filters: readonly string[] | undefined,
): boolean {
  if (filters === undefined) return true
  if (filters.length === 0) return false
  const check = (candidate: string) =>
    filters.some(f => {
      const clean = f.replace(/\/+$/, '')
      return (
        candidate === clean ||
        (clean !== '' && candidate.startsWith(`${clean}/`))
      )
    })
  return check(relPath) || (oldPath !== undefined && check(oldPath))
}

type IsolatedCopyRecord = {
  plugin: string
  name: string
  path: string
  realPath: string
  mainRoot: string
  branch: string
  revision?: string
}

export function createModVcsHost() {
  const isolatedCopies = new Map<string, IsolatedCopyRecord>()

  async function detect(
    targetPath: string,
    signal?: AbortSignal,
  ): Promise<VcsWorkingCopy | null> {
    signal?.throwIfAborted()
    const topRes = await runGit(
      targetPath,
      ['rev-parse', '--show-toplevel', '--git-common-dir'],
      signal,
    )
    if (topRes.code !== 0) return null
    const topLines = topRes.stdout
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean)
    if (topLines.length < 2) return null
    const root = resolve(topLines[0]!)
    const commonDirRaw = topLines[1]!
    const commonDir = isAbsolute(commonDirRaw)
      ? resolve(commonDirRaw)
      : resolve(targetPath, commonDirRaw)
    const mainRoot =
      basename(commonDir) === '.git' ? dirname(commonDir) : root

    const [headRes, branchRes, originHeadRes, remoteRes] = await Promise.all([
      runGit(root, ['rev-parse', '--verify', 'HEAD'], signal),
      runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], signal),
      runGit(
        root,
        ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
        signal,
      ),
      runGit(root, ['config', '--get', 'remote.origin.url'], signal),
    ])

    const revision = headRes.code === 0 ? headRes.stdout.trim() || null : null
    const rawBranch = branchRes.code === 0 ? branchRes.stdout.trim() : ''
    const branch =
      rawBranch && VALID_BRANCH_TOKEN.test(rawBranch) ? rawBranch : null

    let defaultBranch: string | null = null
    if (originHeadRes.code === 0) {
      const stripped = originHeadRes.stdout.trim().replace(/^origin\//, '')
      if (stripped && VALID_BRANCH_TOKEN.test(stripped)) {
        defaultBranch = stripped
      }
    } else {
      for (const candidate of ['main', 'master']) {
        const check = await runGit(
          root,
          ['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`],
          signal,
        )
        if (check.code === 0) {
          defaultBranch = candidate
          break
        }
      }
    }

    const remote =
      remoteRes.code === 0
        ? stripVcsRemoteCredentials(remoteRes.stdout.trim())
        : null

    return {
      vcs: 'git',
      root,
      mainRoot,
      revision,
      branch,
      defaultBranch,
      remote,
    }
  }

  async function diff(
    input: {
      path: string
      vcs: string
      base: 'head' | 'default'
      paths?: readonly string[]
      isStatOnly?: boolean
    },
    signal?: AbortSignal,
  ): Promise<VcsDiffResult> {
    signal?.throwIfAborted()
    if (input.vcs !== 'git') {
      return { unknown: `Unsupported VCS "${input.vcs}"` }
    }
    const detected = await detect(input.path, signal)
    if (!detected) return { unknown: null }
    const { root } = detected

    let baseRef = detected.revision ? 'HEAD' : EMPTY_TREE_SHA
    let baseLabel =
      detected.branch ?? (detected.revision ? detected.revision.slice(0, 7) : 'empty')

    if (input.base === 'default' && detected.defaultBranch && detected.revision) {
      for (const refCandidate of [
        `origin/${detected.defaultBranch}`,
        detected.defaultBranch,
      ]) {
        const mb = await runGit(
          root,
          ['merge-base', 'HEAD', refCandidate],
          signal,
        )
        if (mb.code === 0 && mb.stdout.trim()) {
          baseRef = mb.stdout.trim()
          baseLabel = refCandidate
          break
        }
      }
    }

    if (input.paths !== undefined && input.paths.length === 0) {
      return { base: baseLabel, files: [] }
    }

    const [numstatRes, patchRes, untrackedRes] = await Promise.all([
      runGit(root, ['diff', '--numstat', '-M', baseRef], signal),
      input.isStatOnly
        ? Promise.resolve({ code: 0, stdout: '', stderr: '' })
        : runGit(root, ['diff', '--unified=3', '-M', baseRef], signal),
      runGit(root, ['ls-files', '--others', '--exclude-standard', '-z'], signal),
    ])

    if (numstatRes.code !== 0) {
      return { unknown: numstatRes.stderr.trim() || 'git diff failed' }
    }

    const hunksByPath = input.isStatOnly
      ? new Map<string, string>()
      : extractUnifiedHunks(patchRes.stdout)
    const files: VcsDiffFile[] = []

    for (const line of numstatRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue
      const parts = line.split('\t')
      if (parts.length < 3) continue
      const [addedRaw, removedRaw, rawPathPart] = parts as [
        string,
        string,
        string,
      ]
      const isBinary = addedRaw === '-' || removedRaw === '-'
      const added = isBinary ? 0 : Number.parseInt(addedRaw, 10) || 0
      const removed = isBinary ? 0 : Number.parseInt(removedRaw, 10) || 0

      let filePath = rawPathPart
      let oldPath: string | undefined
      const braceRename = /^(.*)\{([^}]*) => ([^}]*)\}(.*)$/.exec(rawPathPart)
      if (braceRename) {
        const [, prefix = '', fromMid = '', toMid = '', suffix = ''] =
          braceRename
        oldPath = `${prefix}${fromMid}${suffix}`.replace(/\/+/g, '/')
        filePath = `${prefix}${toMid}${suffix}`.replace(/\/+/g, '/')
      } else if (rawPathPart.includes(' => ')) {
        const [fromP, toP] = rawPathPart.split(' => ')
        if (fromP && toP) {
          oldPath = fromP
          filePath = toP
        }
      }

      if (!matchesFilterPaths(filePath, oldPath, input.paths)) continue
      const patch = !input.isStatOnly ? hunksByPath.get(filePath) : undefined
      files.push({
        path: filePath,
        ...(oldPath && oldPath !== filePath ? { oldPath } : {}),
        added,
        removed,
        isBinary,
        isUntracked: false,
        ...(patch ? { patch } : {}),
      })
    }

    if (untrackedRes.code === 0 && untrackedRes.stdout) {
      for (const rel of untrackedRes.stdout.split('\0')) {
        if (!rel) continue
        if (!matchesFilterPaths(rel, undefined, input.paths)) continue
        let added = 0
        let isBinary = false
        let patch: string | undefined
        try {
          const full = join(root, rel)
          const st = await stat(full)
          if (st.isFile() && st.size <= 512 * 1024) {
            const buf = await readFile(full)
            isBinary = buf.includes(0)
            if (!isBinary) {
              const text = buf.toString('utf8')
              const lines = text.length === 0 ? [] : text.replace(/\n$/, '').split('\n')
              added = lines.length
              if (!input.isStatOnly && lines.length > 0) {
                patch = `@@ -0,0 +1,${lines.length} @@\n${lines.map(l => `+${l}`).join('\n')}`
              }
            }
          }
        } catch {
          // Best effort for untracked stat/read
        }
        files.push({
          path: rel,
          added,
          removed: 0,
          isBinary,
          isUntracked: true,
          ...(patch ? { patch } : {}),
        })
      }
    }

    return { base: baseLabel, files }
  }

  async function list(
    targetPath: string,
    signal?: AbortSignal,
  ): Promise<readonly VcsListedCopy[]> {
    signal?.throwIfAborted()
    const res = await runGit(
      targetPath,
      ['worktree', 'list', '--porcelain'],
      signal,
    )
    if (res.code !== 0) return []
    const copies: VcsListedCopy[] = []
    let currentPath: string | undefined
    let currentBranch: string | undefined

    const flush = () => {
      if (currentPath && isSafeListedPath(currentPath)) {
        copies.push({
          path: currentPath,
          vcs: 'git',
          ...(currentBranch && VALID_BRANCH_TOKEN.test(currentBranch)
            ? { branch: currentBranch }
            : {}),
        })
      }
      currentPath = undefined
      currentBranch = undefined
    }

    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line.trim()) {
        flush()
        continue
      }
      if (line.startsWith('worktree ')) {
        flush()
        currentPath = line.slice('worktree '.length).trim()
      } else if (line.startsWith('branch refs/heads/')) {
        currentBranch = line.slice('branch refs/heads/'.length).trim()
      }
    }
    flush()
    return copies
  }

  async function status(
    input: {
      path: string
      name?: string
      vcs?: string
      since?: string
      agentId?: string
    },
    signal?: AbortSignal,
  ): Promise<VcsStatusResult> {
    signal?.throwIfAborted()
    if (input.vcs !== undefined && input.vcs !== 'git') {
      return { unknown: `Unsupported VCS "${input.vcs}"` }
    }
    const detected = await detect(input.path, signal)
    if (!detected) return { unknown: 'Not a Git working copy' }
    const { root } = detected

    const statusRes = await runGit(
      root,
      ['status', '--porcelain=v1', '-z'],
      signal,
    )
    if (statusRes.code !== 0) {
      return { unknown: statusRes.stderr.trim() || 'git status failed' }
    }

    const changes: VcsChange[] = []
    const entries = statusRes.stdout.split('\0')
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!
      if (entry.length < 4) continue
      const xy = entry.slice(0, 2)
      const filePath = entry.slice(3)
      if (xy === '??') {
        changes.push({ path: filePath, state: 'untracked' })
        continue
      }
      if (
        xy.includes('U') ||
        xy === 'AA' ||
        xy === 'DD'
      ) {
        changes.push({ path: filePath, state: 'conflict' })
        continue
      }
      if (xy[0] === 'R' || xy[1] === 'R') {
        const origPath = entries[++i]
        if (origPath) {
          changes.push({ path: origPath, state: 'deleted' })
        }
        changes.push({ path: filePath, state: 'added' })
        continue
      }
      if (xy[0] === 'C' || xy[1] === 'C') {
        i++
        changes.push({ path: filePath, state: 'added' })
        continue
      }
      if (xy[0] === 'D' || xy[1] === 'D') {
        changes.push({ path: filePath, state: 'deleted' })
      } else if (xy[0] === 'A' || xy[1] === 'A') {
        changes.push({ path: filePath, state: 'added' })
      } else {
        changes.push({ path: filePath, state: 'modified' })
      }
    }

    let unpublished = 0
    if (detected.revision) {
      if (input.since) {
        const revCount = await runGit(
          root,
          ['rev-list', '--count', `${input.since}..HEAD`],
          signal,
        )
        if (revCount.code === 0) {
          unpublished = Number.parseInt(revCount.stdout.trim(), 10) || 0
        }
      } else {
        const upstreamCount = await runGit(
          root,
          ['rev-list', '--count', '@{upstream}..HEAD'],
          signal,
        )
        if (upstreamCount.code === 0) {
          unpublished = Number.parseInt(upstreamCount.stdout.trim(), 10) || 0
        }
      }
    }

    return {
      changes,
      unpublished,
      ...(detected.revision ? { revision: detected.revision } : {}),
    }
  }

  async function isolate(
    input: {
      name: string
      from: string
      for: 'agent' | 'session'
      agentId?: string
      parentAgentId?: string
      base: 'fresh' | 'head'
    },
    plugin: string,
    isTrusted: boolean,
    signal?: AbortSignal,
  ): Promise<VcsIsolateResult> {
    signal?.throwIfAborted()
    if (!isTrusted) {
      return { deny: 'Workspace trust has not been accepted for vcs.isolate' }
    }
    if (!isValidIsolateName(input.name)) {
      return { deny: `Invalid vcs.isolate worktree name "${input.name}"` }
    }
    const key = `${plugin}\0${input.name}`
    const existing = isolatedCopies.get(key)
    if (existing) {
      const stillThere = await stat(existing.path).then(
        s => s.isDirectory(),
        () => false,
      )
      if (stillThere) {
        return {
          path: existing.path,
          vcs: 'git',
          branch: existing.branch,
          ...(existing.revision ? { revision: existing.revision } : {}),
        }
      }
      isolatedCopies.delete(key)
    }

    // Refuse if another plugin in this session already holds the same name
    for (const record of isolatedCopies.values()) {
      if (record.name === input.name && record.plugin !== plugin) {
        return { deny: `Worktree name "${input.name}" is already taken` }
      }
    }

    const detected = await detect(input.from, signal)
    if (!detected || !detected.revision) {
      return {
        deny: 'vcs.isolate requires a Git repository with at least one commit',
      }
    }
    const mainRoot = detected.mainRoot ?? detected.root
    const slug = input.name.replace(/[^A-Za-z0-9._-]+/g, '-')
    const worktreesParent = join(dirname(mainRoot), `.${basename(mainRoot)}-claude-worktrees`, plugin)
    const targetDir = resolve(worktreesParent, slug)
    const branchName = `claude-mod/${plugin}/${input.name}`

    let baseRef = 'HEAD'
    if (input.base === 'fresh' && detected.defaultBranch) {
      const checkOrigin = await runGit(
        detected.root,
        [
          'show-ref',
          '--verify',
          '--quiet',
          `refs/remotes/origin/${detected.defaultBranch}`,
        ],
        signal,
      )
      baseRef =
        checkOrigin.code === 0
          ? `origin/${detected.defaultBranch}`
          : detected.defaultBranch
    }

    await mkdir(dirname(targetDir), { recursive: true })
    const addRes = await runGit(
      detected.root,
      ['worktree', 'add', '-b', branchName, targetDir, baseRef],
      signal,
    )
    if (addRes.code !== 0) {
      return {
        deny: addRes.stderr.trim() || `git worktree add failed for "${input.name}"`,
      }
    }

    const revRes = await runGit(targetDir, ['rev-parse', 'HEAD'], signal)
    const revision = revRes.code === 0 ? revRes.stdout.trim() || undefined : detected.revision
    const realTarget = await realpath(targetDir).catch(() => targetDir)

    isolatedCopies.set(key, {
      plugin,
      name: input.name,
      path: targetDir,
      realPath: realTarget,
      mainRoot,
      branch: branchName,
      revision,
    })

    return {
      path: targetDir,
      vcs: 'git',
      ...(VALID_BRANCH_TOKEN.test(branchName) ? { branch: branchName } : {}),
      ...(revision ? { revision } : {}),
    }
  }

  async function release(
    input: {
      path: string
      name: string
      vcs: string
      agentId?: string
      isDiscard: boolean
      reason: string
    },
    plugin: string,
    signal?: AbortSignal,
  ): Promise<VcsReleaseResult> {
    signal?.throwIfAborted()
    const key = `${plugin}\0${input.name}`
    const record = isolatedCopies.get(key)
    if (!record || input.vcs !== 'git') {
      return {
        kept: `Working copy "${input.name}" was not isolated by ${plugin} in this session`,
      }
    }

    if (!input.isDiscard) {
      const st = await status(
        {
          path: record.path,
          name: input.name,
          vcs: 'git',
          since: record.revision,
        },
        signal,
      )
      if ('unknown' in st) {
        return { kept: st.unknown }
      }
      if (st.changes.length > 0 || st.unpublished > 0) {
        return {
          kept: `Working copy "${input.name}" holds uncommitted or unpublished work`,
        }
      }
    }

    const rmRes = await runGit(
      record.mainRoot,
      ['worktree', 'remove', '--force', record.path],
      signal,
    )
    if (rmRes.code !== 0) {
      await rm(record.path, { recursive: true, force: true }).catch(() => {})
      await runGit(record.mainRoot, ['worktree', 'prune'], signal)
    }
    await runGit(record.mainRoot, ['branch', '-D', record.branch], signal)
    isolatedCopies.delete(key)
    return { isReleased: true }
  }

  return {
    detect,
    diff,
    list,
    status,
    isolate,
    release,
  }
}

/**
 * Best-effort credential masker for `$.session.redact` (`2.1.352`).
 * Masks bearer/API keys, cloud/provider tokens, URL basic-auth credentials,
 * and secret assignments, capped at 100,000 characters.
 */
export const MAX_SESSION_REDACT_LENGTH = 100_000

const CREDENTIAL_PATTERNS: readonly [RegExp, string][] = [
  // URL user:password@host
  [/\b([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/g, '$1[REDACTED]@'],
  // Authorization: Bearer / Basic / Token headers
  [
    /\b(Authorization\s*[:=]\s*(?:Bearer|Basic|Token)\s+)[A-Za-z0-9._~+/-]+=*/gi,
    '$1[REDACTED]',
  ],
  // Anthropic / OpenAI / GitHub / Slack / Google / AWS keys & tokens
  [/\bsk-ant-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]'],
  [/\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[REDACTED]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, '[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[REDACTED]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED]'],
  // JWT tokens (3 base64url segments starting with eyJ)
  [
    /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    '[REDACTED]',
  ],
  // Key/value assignments for api_key, secret, password, access_token, auth_token, private_key
  [
    /\b((?:x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret)\s*[:=]\s*["']?)([^\s"',;}{]{6,})(["']?)/gi,
    '$1[REDACTED]$3',
  ],
]

export function redactModCredentials(text: string): string {
  let out = text
  for (const [pattern, replacement] of CREDENTIAL_PATTERNS) {
    out = out.replace(pattern, replacement)
  }
  return out
}

export function validateVcsWorkingCopy(result: unknown): void {
  if (result === null) return
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new TypeError('vcs.detect must return a VcsWorkingCopy object or null')
  }
  const copy = result as Record<string, unknown>
  if (
    typeof copy.vcs !== 'string' ||
    !VALID_VCS_SLUG.test(copy.vcs) ||
    typeof copy.root !== 'string' ||
    !isAbsolute(copy.root) ||
    (copy.mainRoot !== null &&
      (typeof copy.mainRoot !== 'string' || !isAbsolute(copy.mainRoot))) ||
    (copy.revision !== null && typeof copy.revision !== 'string') ||
    (copy.branch !== null && typeof copy.branch !== 'string') ||
    (copy.defaultBranch !== null && typeof copy.defaultBranch !== 'string') ||
    (copy.remote !== null && typeof copy.remote !== 'string')
  ) {
    throw new TypeError('vcs.detect returned an invalid VcsWorkingCopy shape')
  }
}

export function validateVcsDiffResult(result: unknown): void {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new TypeError('vcs.diff must return { base, files } or { unknown }')
  }
  const r = result as Record<string, unknown>
  if ('unknown' in r && r.unknown !== undefined) {
    if (r.unknown !== null && typeof r.unknown !== 'string') {
      throw new TypeError('vcs.diff unknown must be string or null')
    }
    if (r.base !== undefined || r.files !== undefined) {
      throw new TypeError('vcs.diff cannot return both unknown and files')
    }
    return
  }
  if (typeof r.base !== 'string' || !Array.isArray(r.files)) {
    throw new TypeError('vcs.diff must return { base: string, files: VcsDiffFile[] }')
  }
  for (const file of r.files) {
    if (
      !file ||
      typeof file !== 'object' ||
      typeof (file as ModInput).path !== 'string' ||
      typeof (file as ModInput).added !== 'number' ||
      typeof (file as ModInput).removed !== 'number' ||
      typeof (file as ModInput).isBinary !== 'boolean' ||
      typeof (file as ModInput).isUntracked !== 'boolean' ||
      ((file as ModInput).oldPath !== undefined &&
        typeof (file as ModInput).oldPath !== 'string') ||
      ((file as ModInput).patch !== undefined &&
        typeof (file as ModInput).patch !== 'string')
    ) {
      throw new TypeError('vcs.diff returned an invalid VcsDiffFile entry')
    }
  }
}

export function validateVcsListResult(result: unknown): void {
  if (!Array.isArray(result)) {
    throw new TypeError('vcs.list must return an array of VcsListedCopy')
  }
  for (const item of result) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof (item as ModInput).path !== 'string' ||
      !isAbsolute((item as ModInput).path as string) ||
      typeof (item as ModInput).vcs !== 'string' ||
      !VALID_VCS_SLUG.test((item as ModInput).vcs as string) ||
      ((item as ModInput).branch !== undefined &&
        typeof (item as ModInput).branch !== 'string')
    ) {
      throw new TypeError('vcs.list returned an invalid VcsListedCopy entry')
    }
  }
}

export function validateVcsStatusResult(result: unknown): void {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new TypeError(
      'vcs.status must return { changes, unpublished, revision? } or { unknown }',
    )
  }
  const r = result as Record<string, unknown>
  if (typeof r.unknown === 'string') {
    if (r.changes !== undefined || r.unpublished !== undefined) {
      throw new TypeError('vcs.status cannot return both unknown and changes')
    }
    return
  }
  if (
    !Array.isArray(r.changes) ||
    typeof r.unpublished !== 'number' ||
    !Number.isInteger(r.unpublished) ||
    r.unpublished < 0 ||
    (r.revision !== undefined && typeof r.revision !== 'string')
  ) {
    throw new TypeError('vcs.status returned an invalid result')
  }
  for (const c of r.changes) {
    if (
      !c ||
      typeof c !== 'object' ||
      typeof (c as ModInput).path !== 'string' ||
      !['modified', 'added', 'deleted', 'untracked', 'conflict'].includes(
        String((c as ModInput).state),
      )
    ) {
      throw new TypeError('vcs.status returned an invalid VcsChange entry')
    }
  }
}

export function validateVcsIsolateResult(result: unknown): void {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new TypeError(
      'vcs.isolate must return { path, vcs, branch?, revision? } or { deny }',
    )
  }
  const r = result as Record<string, unknown>
  if (typeof r.deny === 'string') {
    if (r.path !== undefined || r.vcs !== undefined) {
      throw new TypeError('vcs.isolate cannot return both deny and path')
    }
    return
  }
  if (
    typeof r.path !== 'string' ||
    !isAbsolute(r.path) ||
    typeof r.vcs !== 'string' ||
    !VALID_VCS_SLUG.test(r.vcs) ||
    (r.branch !== undefined && typeof r.branch !== 'string') ||
    (r.revision !== undefined && typeof r.revision !== 'string')
  ) {
    throw new TypeError('vcs.isolate returned an invalid result')
  }
}

export function validateVcsReleaseResult(result: unknown): void {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new TypeError(
      'vcs.release must return { isReleased: true, note? } or { kept }',
    )
  }
  const r = result as Record<string, unknown>
  if (typeof r.kept === 'string') {
    if (r.isReleased !== undefined) {
      throw new TypeError('vcs.release cannot return both kept and isReleased')
    }
    return
  }
  if (
    r.isReleased !== true ||
    (r.note !== undefined && typeof r.note !== 'string')
  ) {
    throw new TypeError('vcs.release returned an invalid result')
  }
}

const PROMPT_KEY_ACTIONS = new Set([
  'chat:submit',
  'chat:newline',
  'chat:undo',
  'history:search',
  'autocomplete:next',
  'autocomplete:previous',
  'autocomplete:dismiss',
  'scroll:lineUp',
  'scroll:lineDown',
  'scroll:pageUp',
  'scroll:pageDown',
  'scroll:top',
  'scroll:bottom',
])

const SITE_KEY_ACTIONS = new Set([
  'abovePrompt:next',
  'abovePrompt:previous',
  'abovePrompt:highlightNext',
  'abovePrompt:highlightPrevious',
  'pane:scrollUp',
  'pane:scrollDown',
  'pane:pageUp',
  'pane:pageDown',
  'pane:top',
  'pane:bottom',
  'pane:grow',
  'pane:shrink',
])

export function validateUiKeyRewrite(
  rewritten: ModInput,
  original: ModInput,
): void {
  for (const pinned of ['key', 'ctrl', 'shift', 'meta', 'component', 'requestId', 'plugin']) {
    if (Object.hasOwn(rewritten, pinned) && rewritten[pinned] !== original[pinned]) {
      throw new TypeError(`ui.key cannot rewrite ${pinned}`)
    }
  }
  if (rewritten.action !== undefined && rewritten.action !== original.action) {
    if (typeof rewritten.action !== 'string') {
      throw new TypeError('ui.key action must be a string')
    }
    const allowed =
      original.component === 'Prompt' ? PROMPT_KEY_ACTIONS : SITE_KEY_ACTIONS
    if (!allowed.has(rewritten.action)) {
      throw new TypeError(
        `ui.key action "${rewritten.action}" is not allowed at ${String(original.component)}`,
      )
    }
  }
}

export function validateUiTipCandidatesRewrite(
  rewritten: ModInput,
  original: ModInput,
): void {
  const origList = Array.isArray(original.candidates) ? original.candidates : []
  const nextList = rewritten.candidates
  if (!Array.isArray(nextList)) {
    throw new TypeError('ui.tip candidates must be an array')
  }
  const byId = new Map<string, ModInput>()
  for (const c of origList) {
    if (c && typeof c === 'object' && typeof (c as ModInput).id === 'string') {
      byId.set((c as ModInput).id as string, c as ModInput)
    }
  }
  const seen = new Set<string>()
  for (const c of nextList) {
    if (!c || typeof c !== 'object' || typeof (c as ModInput).id !== 'string') {
      throw new TypeError('ui.tip candidate requires a string id')
    }
    const id = (c as ModInput).id as string
    const orig = byId.get(id)
    if (
      !orig ||
      seen.has(id) ||
      (c as ModInput).text !== orig.text ||
      (c as ModInput).label !== orig.label ||
      (c as ModInput).sessionsSinceShown !== orig.sessionsSinceShown
    ) {
      throw new TypeError(
        `ui.tip hook modified, duplicated, or invented candidate "${id}"`,
      )
    }
    seen.add(id)
  }
}

export function validateUiTipResult(
  result: unknown,
  originalInput?: ModInput,
): void {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new TypeError('ui.tip must return { id: string | null, text?, label? }')
  }
  const r = result as Record<string, unknown>
  if (r.id === null) {
    if (r.text !== undefined || r.label !== undefined) {
      throw new TypeError('ui.tip { id: null } cannot carry text or label')
    }
    return
  }
  if (typeof r.id !== 'string' || !r.id) {
    throw new TypeError('ui.tip id must be a non-empty string or null')
  }
  if (r.text === undefined) {
    if (r.label !== undefined) {
      throw new TypeError('ui.tip label requires text')
    }
    const origList = Array.isArray(originalInput?.candidates)
      ? originalInput.candidates
      : []
    if (
      origList.length > 0 &&
      !origList.some(
        c => c && typeof c === 'object' && (c as ModInput).id === r.id,
      )
    ) {
      throw new TypeError(
        `ui.tip returned unknown candidate id "${r.id}" without text`,
      )
    }
    return
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(r.id)) {
    throw new TypeError('ui.tip own tip id must be 1-64 letters, digits, ".", "_" or "-"')
  }
  if (
    typeof r.text !== 'string' ||
    r.text.trim().length === 0 ||
    r.text.length > 500 ||
    // eslint-disable-next-line no-control-regex -- Reject ASCII control/escape characters in tip text per 2.1.352 spec
    /[\x00-\x1f\x7f]/.test(r.text) ||
    (r.label !== undefined && typeof r.label !== 'string')
  ) {
    throw new TypeError('ui.tip custom tip requires non-blank plain text (<=500 chars) and optional string label')
  }
}

export function sanitizeVcsPath(baseCwd: string, rawPath: unknown, op: string): string {
  if (typeof rawPath !== 'string' || rawPath.trim() === '' || rawPath.includes('\0')) {
    throw new TypeError(`${op} requires a non-empty string path`)
  }
  return resolve(baseCwd, rawPath)
}

export function normalizeRelativeSlash(fromRoot: string, target: string): string {
  return relative(fromRoot, target).split(sep).join('/')
}
