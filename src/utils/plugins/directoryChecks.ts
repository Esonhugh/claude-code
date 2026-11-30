import figures from 'figures'
import { lstat, readdir, readFile, realpath, stat } from 'fs/promises'
import path from 'path'
import { HOOK_EVENTS } from '../../entrypoints/sdk/coreTypes.js'
import { plural } from '../stringUtils.js'

type Severity = 'error' | 'warning' | 'info'

// Rules of the plugin directory (the catalog plugins are submitted to) that official 2.1.329 checks locally.
const RULES = {
  README_MISSING: { title: 'README missing', severity: 'error', fix: 'Add a README.md to the plugin folder describing what the plugin does, how to use it, and any setup it needs, in at least 40 words. A README at the repository root also counts for a plugin in a sub-folder.' },
  README_TRIVIAL: { title: 'README too short or couldn’t be read', severity: 'error', fix: null },
  LICENSE_MISSING: { title: 'License missing', severity: 'error', fix: 'Add a LICENSE file to the plugin folder, or set `license` (an SPDX id) in plugin.json. A LICENSE at the repository root also counts for a plugin in a sub-folder.' },
  ICON_MISSING: { title: 'No icon', severity: 'warning', fix: 'Add a square PNG to the plugin folder at .claude-plugin/icon.png, or set `icon` in plugin.json to the path of a square PNG or JPEG in the plugin: 512 to 2048 px on each side, under 2 MB. SVG and WebP are not accepted. That file may become the listing icon only once: the first time the plugin is saved or submitted in the developer portal. Adding or changing it later does not change the icon.' },
  ICON_INVALID: { title: 'Icon can’t be used', severity: 'warning', fix: null },
  PRIVACY_URL_MISSING: { title: 'No privacy policy URL', severity: 'warning', fix: 'Set `privacyPolicyUrl` in plugin.json.' },
  LISTING_URL_SCHEME: { title: 'Listing link or icon path not accepted', severity: 'warning', fix: null },
  PATH_TRAVERSAL: { title: 'Path climbs out of the plugin', severity: 'error', fix: 'Reference the file by its plain plugin-relative path (./servers.json).' },
  MANIFEST_NOT_FOUND: { title: null, severity: 'info', fix: "Add .claude-plugin/plugin.json to choose the plugin's name, description and version yourself." },
  MANIFEST_NAME_FORMAT: { title: null, severity: 'error', fix: 'Add .claude-plugin/plugin.json with a valid "name", or rename the folder.' },
  MANIFEST_NAME_NOT_KEBAB: { title: null, severity: 'warning', fix: 'Add .claude-plugin/plugin.json with a kebab-case "name", or rename the folder.' },
  IDENTIFIER_NON_ASCII: { title: null, severity: 'error', fix: null },
  MCPJSON_UNPARSEABLE: { title: null, severity: 'error', fix: null },
  MCP_FILE_UNREAD: { title: null, severity: 'error', fix: null },
  HOOKS_FILE_UNREAD: { title: null, severity: 'error', fix: null },
  MANIFEST_INVALID_JSON: { title: null, severity: 'error', fix: null },
  HOOKS_JSON_INVALID: { title: null, severity: 'error', fix: null },
  HOOKS_MISSING_WRAPPER: { title: null, severity: 'error', fix: null },
  HOOKS_SCHEMA_INVALID: { title: null, severity: 'error', fix: null },
  ARCHIVE_OS_METADATA_FILE: { title: 'macOS or Windows system file in the plugin', severity: 'warning', fix: null },
} satisfies Record<string, { title: string | null; severity: Severity; fix: string | null }>

type RuleCode = keyof typeof RULES

export type DirectoryFinding = {
  code: RuleCode
  title: string | null
  severity: Severity
  blocking: boolean
  file: string
  field: string
  message: string
  fix: string | null
}

export type DirectoryReport = {
  findings: DirectoryFinding[]
  notes: string[]
  undecided: RuleCode[]
  incomplete: boolean
}

/** A hooks or MCP file the checks read but could not use, so the rule it names stays undecided. */
type Unusable = { file: string; reason: string; todo: string; rule: RuleCode }

const MANIFEST = '.claude-plugin/plugin.json'
const README_FILES = ['README.md', 'readme.md', 'Readme.md', 'README.markdown', 'README', 'README.txt', 'docs/README.md']
const REPOSITORY_README_FILES = README_FILES.filter(file => !file.includes('/')).toSorted()
const LICENSE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md', 'COPYING', 'COPYING.md', 'LICENSE-MIT', 'LICENSE-APACHE']
const ICON_FILES = ['.claude-plugin/icon.svg', '.claude-plugin/icon.png', 'icon.svg', 'icon.png', 'assets/icon.svg', 'assets/icon.png', 'assets/logo.svg', 'assets/logo.png', 'images/icon.png', 'images/icon.svg']
const README_MIN_WORDS = 40
const README_MAX_BYTES = 262144
const JSON_MAX_BYTES = 1048576
const HOOKS_FILE = 'hooks/hooks.json'
const ICON_MAX_BYTES = 2097152
const MAX_ENTRIES = 20000
const MAX_DEPTH = 32
const MAX_SYSTEM_FILES = 20
const SYSTEM_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
const SPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/
const LEADING_SPACE = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*/
const URL = /https?:\/\/[^ \t\n\f\r)<>"']+/
const REMOTE_MCP_TYPES = ['http', 'streamable-http', 'claudeai-proxy', 'sse', 'sse-ide', 'ws', 'ws-ide']

export const PROFILE_NEEDS_PLUGIN_FOLDER =
  '--profile directory needs a plugin folder (one with .claude-plugin/plugin.json, or one with no plugin.json and a skills/<name>/SKILL.md; a symbolic link in place of the folder, of skills, of <name> or of SKILL.md does not count, and SKILL.md must be a file)'

const SYSTEM_FILES_NOTE =
  'System files: this command reads the folder on disk. A plugin submitted from a git repository holds only what is committed there. For each file a finding names, run `git ls-files <file>`. If it prints nothing, the file is not committed and so is not submitted with the plugin; add its name to .gitignore. If it prints the file, remove it as the finding says. In CI, run --profile directory --strict on a fresh checkout; --strict also fails on the directory\'s other warnings.'

const MARKETPLACE_NOTE =
  "This folder also holds a marketplace manifest. The plugin directory treats such a folder as a plugin, so these checks cover only the plugin in this folder. To check another plugin that the marketplace lists, run validate on that plugin's folder."

function clip(text: string, max: number): string {
  let out = ''
  let count = 0
  let space = false
  for (const char of text) {
    if (count >= max) {
      out += '…[truncated]'
      break
    }
    if ('\n\r\t\u2028\u2029'.includes(char)) {
      if (!space) {
        out += ' '
        count++
      }
      space = true
      continue
    }
    const code = char.codePointAt(0) ?? 0
    if (code < 32 || code === 127 || (code >= 128 && code <= 159)) continue
    space = char === ' '
    out += char
    count++
  }
  return out.trim()
}

const ESCAPES: Record<string, string> = { '"': '\\"', '\\': '\\\\', '\x07': '\\a', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\v': '\\v' }

// A double-quoted literal with every character that does not print written as an escape.
function quoted(text: string): string {
  let out = '"'
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    const hex = code.toString(16)
    out +=
      ESCAPES[char] ??
      (/^[\p{L}\p{M}\p{N}\p{P}\p{S} ]$/u.test(char)
        ? char
        : code < 32 || code === 127
          ? `\\x${hex.padStart(2, '0')}`
          : code > 0xffff
            ? `\\U${hex.padStart(8, '0')}`
            : `\\u${hex.padStart(4, '0')}`)
  }
  return `${out}"`
}

function finding(code: RuleCode, file: string, field: string, message: string): DirectoryFinding {
  const rule = RULES[code]
  return {
    code,
    title: rule.title,
    severity: rule.severity,
    blocking: rule.severity === 'error',
    file: clip(file, 300),
    field: clip(field, 200),
    message: clip(message, 1000),
    fix: rule.fix,
  }
}

function manifestString(manifest: Record<string, unknown>, key: string): string {
  const value = manifest[key]
  return typeof value === 'string' ? value.trim() : ''
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function climbs(file: string): boolean {
  let value = file
  for (let round = 0; ; round++) {
    if (value.replaceAll('\\', '/').includes('..') || /%2e/i.test(value)) return true
    const decoded = value.replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    if (round === 3 || decoded === value) return false
    value = decoded
  }
}

function isListingUrl(value: string, mailto: boolean): boolean {
  // eslint-disable-next-line no-control-regex
  if (value === '' || /["'<>\\\u0000-\u0020\u007f]/.test(value)) return false
  if (/^mailto:/i.test(value)) {
    const address = value.slice(7).split(/[?#]/, 1)[0] ?? ''
    return mailto && address !== '' && !address.startsWith('/') && address.includes('@')
  }
  if (!/^https:\/\//i.test(value)) return false
  const rest = value.slice(8)
  const host = rest.slice(0, rest.search(/[/?#]|$/))
  const hash = value.indexOf('#')
  const beforeHash = hash === -1 ? value : value.slice(0, hash)
  const query = beforeHash.indexOf('?')
  const checked = (query === -1 ? beforeHash : beforeHash.slice(0, query)) + (hash === -1 ? '' : value.slice(hash))
  if (host === '' || host.includes('@') || /[`{}]/.test(host) || /%(?![0-9A-Fa-f]{2})/.test(checked) || /%[0-7][0-9A-Fa-f]/.test(host))
    return false
  return globalThis.URL.canParse(value) && new globalThis.URL(value).hostname !== ''
}

/** Reads a file inside the plugin without following links, as official does. */
type PluginFile = { found: boolean; bytes?: Buffer; tooLarge?: boolean; refused?: { segment: number; isLink: boolean } }

async function readPluginFile(root: string, file: string, maxBytes: number): Promise<PluginFile> {
  const parts = path.posix.normalize(file.split(path.sep).join('/')).split('/').filter(part => part !== '' && part !== '.')
  if (parts.includes('..')) return { found: false }
  if (parts.length === 0) return { found: false, refused: { segment: 0, isLink: false } }
  let current = root
  for (const [index, part] of parts.entries()) {
    const entries = await readdir(current, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) =>
      e.code === 'ENOENT' || e.code === 'ENOTDIR' ? [] : undefined,
    )
    if (!entries) return { found: false, refused: { segment: index, isLink: false } }
    const entry = entries.find(e => e.name === part)
    const last = index === parts.length - 1
    if (!entry) return { found: false }
    if (!(last ? entry.isFile() : entry.isDirectory())) return { found: false, refused: { segment: index, isLink: entry.isSymbolicLink() } }
    current = path.join(current, part)
  }
  const size = await stat(current).then(s => s.size, () => undefined)
  if (size !== undefined && size > maxBytes) return { found: true, tooLarge: true }
  const bytes = await readFile(current).catch(() => undefined)
  return { found: true, ...(bytes && { bytes }) }
}

function markdownLinks(line: string): { start: number; end: number; text: string; url: string }[] {
  const links: { start: number; end: number; text: string; url: string }[] = []
  let urlStart = -1
  let urlEnd = -1
  let close = -1
  let open = line.indexOf('[')
  while (open !== -1) {
    if (close <= open) {
      close = line.indexOf(']', open + 1)
      if (close === -1) break
    }
    const start = close + 2
    const scheme = line.startsWith('https://', start) ? 8 : line.startsWith('http://', start) ? 7 : 0
    if (line[close + 1] === '(' && scheme > 0 && shortLinkText(line, open + 1, close)) {
      if (start < urlStart || start >= urlEnd) {
        urlStart = start
        urlEnd = start
        while (urlEnd < line.length && !') \t\n\f\r'.includes(line[urlEnd] ?? '')) urlEnd++
      }
      if (line[urlEnd] === ')' && urlEnd > start + scheme) {
        links.push({ start: open, end: urlEnd + 1, text: line.slice(open + 1, close), url: line.slice(start, urlEnd) })
        open = line.indexOf('[', urlEnd + 1)
        continue
      }
    }
    open = line.indexOf('[', open + 1)
  }
  return links
}

function shortLinkText(line: string, start: number, end: number): boolean {
  const length = end - start
  if (length < 0 || length > 160) return false
  if (length <= 80) return true
  let chars = 0
  for (let index = start; index < end; index++) {
    const code = line.charCodeAt(index)
    if (code < 0xdc00 || code > 0xdfff) chars++
  }
  return chars <= 80
}

export function readmeWords(text: string): number {
  let words = 0
  let fenced = false
  for (const line of text.split('\n')) {
    const indent = LEADING_SPACE.exec(line)?.[0].length ?? 0
    if (line.startsWith('```', indent) || line.startsWith('~~~', indent)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    let plain = ''
    let at = 0
    for (const link of markdownLinks(line)) {
      plain += line.slice(at, link.start) + link.text
      at = link.end
    }
    plain = (plain + line.slice(at)).replace(new RegExp(URL.source, 'g'), '')
    words += plain.split(SPACE).filter(word => word !== '').length
  }
  return words
}

function readmeLink(text: string, topic: RegExp): string {
  for (const line of text.split('\n')) {
    if (!topic.test(line)) continue
    const links = markdownLinks(line)
    const link = links.find(l => topic.test(l.text) || topic.test(l.url)) ?? links[0]
    if (link) return link.url
    const bare = URL.exec(line)
    if (bare) return bare[0]
  }
  return ''
}

function usableIcon(file: string, bytes: Buffer | undefined): boolean {
  if (bytes === undefined || bytes.length < 12) return false
  const name = file.slice(file.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  switch (dot === -1 ? '' : name.slice(dot).toLowerCase()) {
    case '.png':
      return bytes.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'))
    case '.jpg':
    case '.jpeg':
      return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
    case '.webp':
      return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP'
    case '.svg': {
      const svg = bytes.toString('utf-8')
      const lower = svg.toLowerCase()
      const uncommented = lower.replace(/<!--[\s\S]*?(-->|$)/g, '')
      return (
        lower.slice(0, 1024).includes('<svg') &&
        !uncommented.includes('<!doctype') &&
        !uncommented.includes('<!entity') &&
        !/<\s*(?:script|foreignobject|animate|animatemotion|animatetransform|set|discard|style|iframe|embed|object)\b/i.test(svg) &&
        !/\son[a-z]+\s*=/i.test(svg) &&
        !/href\s*=\s*(?:["']\s*)?[^"'#\s>]/i.test(svg) &&
        !lower.includes('javascript:') &&
        !lower.includes('@import')
      )
    }
    default:
      return false
  }
}

async function iconFindings(root: string, manifest: Record<string, unknown>): Promise<DirectoryFinding[]> {
  const findings: DirectoryFinding[] = []
  const icon = manifestString(manifest, 'icon')
  const remote = icon.includes('://') || icon.startsWith('//') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(icon)
  const local = icon !== '' && !remote
  if (local && climbs(icon))
    findings.push(finding('PATH_TRAVERSAL', MANIFEST, 'icon', `Path contains ".." which could be a path traversal attempt: ${clip(icon, 200)}`))
  // eslint-disable-next-line no-control-regex
  else if (local && /["'<>\\`&\u0000-\u0020\u007f]/.test(icon))
    findings.push({ ...finding('LISTING_URL_SCHEME', MANIFEST, 'icon', `manifest \`icon\` path ${JSON.stringify(clip(icon, 120))} contains characters that are not allowed in a listing path (quotes, angle brackets, backslash, backtick, whitespace or control characters); it was dropped from the listing preview.`), fix: 'Use a plain relative path to a file inside the plugin.' })
  else if (remote && !isListingUrl(icon, false))
    findings.push({ ...finding('LISTING_URL_SCHEME', MANIFEST, 'icon', `manifest \`icon\` URL ${JSON.stringify(clip(icon, 120))} is not https://; it was dropped from the listing preview.`), fix: 'Use an https:// URL or a file inside the plugin.' })

  let found: { file: string; bytes?: Buffer } | undefined
  for (const file of ICON_FILES) {
    const read = await readPluginFile(root, file, ICON_MAX_BYTES)
    if (read.found) {
      found = { file, bytes: read.bytes }
      break
    }
  }
  if (!found && icon === '') {
    findings.push(finding('ICON_MISSING', MANIFEST, 'icon', 'No icon found in the plugin. The validator looked for `icon` in plugin.json and for a file at .claude-plugin/icon.png or .svg, assets/icon.png or .svg, or a similar path.'))
    return findings
  }
  const unusable = 'Icon file is not a usable SVG/PNG (unrecognised format, or an SVG with script, event handlers, foreignObject, animation, style or non-fragment references).'
  if (found && !usableIcon(found.file, found.bytes)) findings.push(finding('ICON_INVALID', found.file, '', unusable))
  if (local) {
    const file = icon.replace(/^\.\//, '')
    const normal = path.posix.normalize(file)
    const read = !path.isAbsolute(file) && normal !== '..' && !normal.startsWith('../')
      ? await readPluginFile(root, file, ICON_MAX_BYTES)
      : { found: false }
    if (!read.found)
      findings.push(finding('ICON_INVALID', MANIFEST, 'icon', `manifest \`icon\` points at ${JSON.stringify(icon)}, which is not a file in the plugin.`))
    else if (!usableIcon(file, read.bytes)) findings.push(finding('ICON_INVALID', file, '', unusable))
  }
  return findings
}

const bomError = 'Invalid JSON syntax: JSON Parse error: Unrecognized token (UTF-8 BOM at start of file)'
const bomFix = 'Re-save the file as UTF-8 without a byte-order mark (BOM); the JSON itself may be fine.'

async function startsWithBom(root: string, file: string): Promise<boolean> {
  const read = await readPluginFile(root, file, JSON_MAX_BYTES)
  return read.bytes?.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) === true
}

async function readJson(root: string, file: string): Promise<unknown> {
  const read = await readPluginFile(root, file, README_MAX_BYTES)
  return parseJson(read.bytes, file === MANIFEST)
}

function parseJson(bytes: Buffer | undefined, stripBom = false): unknown {
  if (!bytes) return undefined
  try {
    const text = bytes.toString('utf-8')
    return JSON.parse(stripBom ? text.replace(/^\uFEFF/, '') : text)
  } catch {
    return undefined
  }
}

/** Reads an MCP or hooks file like readJson, and refuses one it could not read. */
async function readConfig(root: string, file: string, kind: 'mcp' | 'hooks', findings: DirectoryFinding[], unusable: Unusable[]): Promise<unknown> {
  const read = await readPluginFile(root, file, JSON_MAX_BYTES)
  const shown = file.replace(/^\.\//, '')
  if (read.found ? read.bytes !== undefined : read.refused === undefined) {
    const value = parseJson(read.bytes)
    // A BOM is reported as a finding of its own; any other parse failure leaves the file's rule undecided.
    if (read.bytes && value === undefined && !(read.bytes[0] === 0xef && read.bytes[1] === 0xbb && read.bytes[2] === 0xbf))
      unusable.push({ file: shown, reason: 'is not valid JSON', todo: 'Fix the JSON.', rule: kind === 'mcp' ? 'MCPJSON_UNPARSEABLE' : 'HOOKS_JSON_INVALID' })
    const shape = kind === 'hooks' && value !== undefined ? hooksShape(value) : undefined
    if (shape) unusable.push({ file: shown, ...shape })
    return value
  }
  const directoryRefused = read.refused?.segment === 0
  const tooLarge = read.tooLarge === true
  if (kind === 'mcp')
    findings.push({
      ...finding('MCP_FILE_UNREAD', shown, 'file', tooLarge
        ? `MCP config is larger than ${JSON_MAX_BYTES} bytes and was not read. The loader reads it anyway, so none of its servers were checked.`
        : 'MCP config is a symlink, goes through one, or is not a regular file and was not read. The loader reads it anyway, so none of its servers were checked.'),
      fix: tooLarge ? 'Keep MCP config files small; move large data elsewhere.' : 'Ship the config as a regular file inside the plugin.',
    })
  else if (shown !== HOOKS_FILE)
    findings.push({
      ...finding('HOOKS_FILE_UNREAD', shown, 'hooks', `This hooks file is a symlink, goes through one, is not a regular file, or is larger than ${JSON_MAX_BYTES} bytes, and was not read. The plugin loader reads it anyway and would run these hooks unscreened, so the directory refuses them.`),
      fix: 'Ship the hooks file as a regular file under the size cap.',
    })
  else if (!directoryRefused || read.refused?.isLink) {
    const reason = tooLarge
      ? 'hooks.json is past the size cap and was not read'
      : directoryRefused
        ? 'The hooks directory is a symlink and was not read'
        : 'hooks.json is not a regular file (a symlink, a FIFO, a directory)'
    findings.push({
      ...finding('HOOKS_FILE_UNREAD', HOOKS_FILE, 'hooks', `${reason} \u2014 hooks are read without following symlinks and are capped at ${JSON_MAX_BYTES} bytes. The plugin loader has neither limit and would run these hooks unscreened, so the directory refuses them.`),
      fix: 'Ship hooks/hooks.json as a regular file under the size cap.',
    })
  }
  return undefined
}

function mcpConfigs(value: unknown): Record<string, unknown>[] {
  if (!isObject(value) || (value.mcpServers !== undefined && !isObject(value.mcpServers))) return []
  const servers = isObject(value.mcpServers) ? value.mcpServers : value
  return Object.values(servers).filter(isObject)
}

function mcpShape(file: string, value: unknown, findings: DirectoryFinding[]): unknown {
  if (value !== undefined && !isObject(value))
    findings.push(finding('MCPJSON_UNPARSEABLE', file, 'root', 'MCP config must be a JSON object ({"mcpServers": {...}} or a bare {name: config} map).'))
  else if (isObject(value) && 'mcpServers' in value && !isObject(value.mcpServers))
    findings.push(finding('MCPJSON_UNPARSEABLE', file, 'mcpServers', 'mcpServers must be an object mapping server names to configs.'))
  return value
}

function filesOf(value: unknown): { file: string; field: string }[] {
  if (typeof value === 'string') return [{ file: value, field: '' }]
  if (Array.isArray(value)) return value.flatMap((item, index) => typeof item === 'string' ? [{ file: item, field: `[${index}]` }] : [])
  return []
}

/** What the plugin's MCP servers and hooks reach: whether any is remote, and which hooks files name a module. */
async function connections(root: string, manifest: Record<string, unknown>, findings: DirectoryFinding[]) {
  let remote = false
  const moduleFiles: string[] = []
  const unusable: Unusable[] = []
  const servers = mcpConfigs(mcpShape('.mcp.json', await readConfig(root, '.mcp.json', 'mcp', findings, unusable), findings))
  for (const inline of Array.isArray(manifest.mcpServers) ? manifest.mcpServers : [manifest.mcpServers])
    if (isObject(inline)) servers.push(...mcpConfigs(inline))
  for (const { file, field } of filesOf(manifest.mcpServers)) {
    if (climbs(file)) {
      findings.push(finding('PATH_TRAVERSAL', MANIFEST, `mcpServers${field}`, `Path contains ".." which could be a path traversal attempt: ${clip(file, 200)}`))
      continue
    }
    // Official reads only ./*.json entries here; .mcpb and .dxt bundles are not MCP config files.
    if (!file.startsWith('./') || !file.endsWith('.json')) continue
    if (await startsWithBom(root, file))
      findings.push({ ...finding('MCPJSON_UNPARSEABLE', file.replace(/^\.\//, ''), 'json', `${bomError}. The loader skips this file, so none of its servers are configured.`), fix: `${bomFix} Until then every server in this file is ignored.` })
    servers.push(...mcpConfigs(mcpShape(file.replace(/^\.\//, ''), await readConfig(root, file, 'mcp', findings, unusable), findings)))
  }
  for (const server of servers) {
    const type = typeof server.type === 'string' ? server.type : ''
    if (REMOTE_MCP_TYPES.includes(type) && typeof server.url === 'string' && server.url.trim() !== '') remote = true
  }

  const hooksFiles: { file: string; value: unknown }[] = [{ file: HOOKS_FILE, value: await readConfig(root, HOOKS_FILE, 'hooks', findings, unusable) }]
  for (const inline of Array.isArray(manifest.hooks) ? manifest.hooks : [manifest.hooks])
    if (isObject(inline)) hooksFiles.push({ file: MANIFEST, value: { hooks: inline } })
  for (const { file, field } of filesOf(manifest.hooks)) {
    // Official 2.1.329 checks hooks paths for a plain "..", names them hooks[i] even for a string, and gives no fix.
    if (file.includes('..')) {
      findings.push({ ...finding('PATH_TRAVERSAL', MANIFEST, `hooks${field || '[0]'}`, `Path contains ".." which could be a path traversal attempt: ${file}`), fix: null })
      continue
    }
    hooksFiles.push({ file: file.replace(/^\.\//, ''), value: await readConfig(root, file, 'hooks', findings, unusable) })
  }
  for (const { file, value } of hooksFiles) {
    if (file !== MANIFEST && (await startsWithBom(root, file)))
      findings.push({ ...finding('HOOKS_JSON_INVALID', file, 'json', `${bomError}. At runtime this breaks the entire plugin load.`), fix: file === HOOKS_FILE ? `${bomFix} A broken hooks.json fails the whole plugin.` : bomFix })
    if (!isObject(value)) continue
    if ((file === MANIFEST || !hooksShape(value)) && Array.isArray(value.modules) && value.modules.some(m => typeof m === 'string') && !moduleFiles.includes(file)) moduleFiles.push(file)
    if (!isObject(value.hooks)) continue
    for (const matchers of Object.values(value.hooks))
      for (const matcher of Array.isArray(matchers) ? matchers : [])
        for (const hook of isObject(matcher) && Array.isArray(matcher.hooks) ? matcher.hooks : [])
          if (isObject(hook) && hook.type === 'http') remote = true
  }
  return { remote, moduleFiles, unusable }
}

const HOOK_EVENT_NAMES = new Set<string>(HOOK_EVENTS)

/** Why official 2.1.329 cannot use a parsed hooks file, if it cannot. */
function hooksShape(value: unknown): Omit<Unusable, 'file'> | undefined {
  if (!isObject(value)) return { reason: 'is read as a hooks file and is not a JSON object', todo: 'Write it as {"hooks": {}}, with the hook events inside the inner braces.', rule: 'HOOKS_SCHEMA_INVALID' }
  const modules = value.modules
  if (Object.hasOwn(value, 'modules') && !(Array.isArray(modules) && modules.length <= 1 && modules.every(m => typeof m === 'string')))
    return { reason: 'has a "modules" that is not a list of at most one string', todo: 'Write "modules" as a list that holds the path of one hooks module, or remove it.', rule: 'HOOKS_SCHEMA_INVALID' }
  if (Object.hasOwn(value, 'description') && typeof value.description !== 'string')
    return { reason: 'has a "description" that is not a string', todo: 'Make "description" a string, or remove it.', rule: 'HOOKS_SCHEMA_INVALID' }
  if (Object.hasOwn(value, 'surface')) return { reason: 'has a "surface" key', todo: 'Remove "surface" from the hooks file.', rule: 'HOOKS_SCHEMA_INVALID' }
  if (!Object.hasOwn(value, 'hooks')) {
    if (Array.isArray(modules) && modules.length > 0) return undefined
    return { reason: 'is read as a hooks file and has no "hooks" key', todo: 'If it is meant to hold hooks, put the hook events under a "hooks" key, or write {"hooks": {}} if there are none.', rule: 'HOOKS_MISSING_WRAPPER' }
  }
  const hooks = value.hooks
  if (!isObject(hooks)) return { reason: 'has a "hooks" that is not an object', todo: 'Make "hooks" an object that maps each hook event to a list.', rule: 'HOOKS_SCHEMA_INVALID' }
  const event = Object.keys(hooks).find(key => HOOK_EVENT_NAMES.has(key) && !Array.isArray(hooks[key]))
  return event === undefined ? undefined : { reason: `has a hook event (${event}) whose value is not a list`, todo: 'Give that event a list of matchers.', rule: 'HOOKS_SCHEMA_INVALID' }
}

async function systemFiles(root: string, notes: string[]): Promise<{ findings: DirectoryFinding[]; notSearched: boolean }> {
  const found: string[] = []
  const pending = [{ relative: '', depth: 0 }]
  const unlisted: string[] = []
  let entries = 0
  let cut = false
  while (pending.length > 0) {
    const dir = pending.pop()!
    const listed = await readdir(path.join(root, dir.relative), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') unlisted.push(dir.relative === '' ? '.' : dir.relative)
      return []
    })
    for (const entry of listed) {
      if (entries++ >= MAX_ENTRIES) {
        cut = true
        break
      }
      const relative = dir.relative === '' ? entry.name : `${dir.relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name === '.git' && dir.relative === '') continue
        if (dir.depth + 1 > MAX_DEPTH) {
          cut = true
          continue
        }
        pending.push({ relative, depth: dir.depth + 1 })
      } else if (entry.isFile() && (SYSTEM_FILES.has(entry.name) || `/${dir.relative}/`.includes('/__MACOSX/'))) {
        found.push(relative)
      }
    }
    if (cut && entries > MAX_ENTRIES) break
  }
  if (cut)
    notes.push(`Looked for macOS and Windows system files in the first ${MAX_ENTRIES} entries and ${MAX_DEPTH} folder levels of the plugin only; the rest was not checked.`)
  if (unlisted.length > 0)
    notes.push(`Could not list ${listOf(unlisted)} inside the plugin, so what is under ${unlisted.length === 1 ? 'it' : 'them'} was not searched for macOS and Windows system files. Check that ${unlisted.length === 1 ? 'the folder' : 'each folder'} can be read, and validate again.`)
  found.sort()
  if (found.length > 0) notes.push(SYSTEM_FILES_NOTE)
  const findings = found.slice(0, MAX_SYSTEM_FILES).map(file =>
    finding('ARCHIVE_OS_METADATA_FILE', file, '', 'This is a macOS or Windows system file (.DS_Store, Thumbs.db, desktop.ini, or anything under __MACOSX), not part of your plugin. The directory cannot scan or list a plugin that contains one. Remove it from the repository (git rm --cached the file, commit and push, and add the name to .gitignore), then validate again.'),
  )
  if (found.length > MAX_SYSTEM_FILES)
    findings.push(finding('ARCHIVE_OS_METADATA_FILE', '', '', `${found.length - MAX_SYSTEM_FILES} more macOS or Windows system files (.DS_Store, Thumbs.db, desktop.ini, __MACOSX) are inside a plugin; remove every one from the repository, then validate again.`))
  return { findings, notSearched: cut || unlisted.length > 0 }
}

function listOf(items: string[]): string {
  const shown = items.slice(0, 3).map(item => clip(item, 100))
  const more = items.length - shown.length
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

async function readReadme(dir: string, files: string[], fromRepositoryRoot: boolean) {
  for (const file of files) {
    const read = await readPluginFile(dir, file, README_MAX_BYTES)
    if (!read.found) continue
    const text = read.bytes?.toString('utf-8') ?? ''
    const unread: 'too-large' | 'unreadable' | undefined = read.bytes === undefined ? (read.tooLarge ? 'too-large' : 'unreadable') : undefined
    return { file, text, words: readmeWords(text), unread, fromRepositoryRoot }
  }
  return undefined
}

async function licenseFile(dir: string): Promise<string | undefined> {
  const names = new Set(LICENSE_FILES.map(name => name.toLowerCase()))
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries.find(entry => entry.isFile() && names.has(entry.name.normalize('NFC').toLowerCase()))?.name
}

/** The nearest parent folder with a .git folder or file, when the plugin folder is really inside it. */
async function repositoryRoot(root: string): Promise<string | undefined> {
  let dir = root
  for (let depth = 0; depth <= MAX_DEPTH; depth++) {
    const git = await lstat(path.join(dir, '.git')).catch(() => undefined)
    if (git) {
      if (dir === root || (!git.isDirectory() && !git.isFile())) return undefined
      const real = await Promise.all([realpath(root), realpath(dir)]).catch(() => undefined)
      if (!real) return undefined
      const inside = path.relative(real[1], real[0])
      return inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside) ? dir : undefined
    }
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
  return undefined
}

const NAME_RULES = 'MANIFEST_NAME_FORMAT, MANIFEST_NAME_NOT_KEBAB and IDENTIFIER_NON_ASCII'

// Official 2.1.329: a folder with no plugin.json is a plugin when it holds a skills/<name>/SKILL.md, links not followed.
async function holdsSkillsTree(root: string): Promise<boolean> {
  const list = (dir: string) => readdir(dir, { withFileTypes: true }).catch(() => undefined)
  const plain = (dir: string) => lstat(dir).then(stats => stats.isDirectory(), () => false)
  if (!(await plain(root))) return false
  const entries = await list(root)
  if (entries === undefined || entries.some(entry => entry.name === 'plugin.json')) return false
  const claudePlugin = entries.find(entry => entry.name === '.claude-plugin')
  if (claudePlugin !== undefined) {
    const inside = claudePlugin.isDirectory() ? await list(path.join(root, '.claude-plugin')) : undefined
    if (inside === undefined || inside.some(entry => entry.name === 'plugin.json' || entry.name === 'marketplace.json')) return false
  }
  if (!entries.some(entry => entry.name === 'skills' && entry.isDirectory())) return false
  const skills = ((await list(path.join(root, 'skills'))) ?? []).toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const skill of skills.slice(0, MAX_ENTRIES)) {
    if (!skill.isDirectory()) continue
    if ((await list(path.join(root, 'skills', skill.name)))?.some(entry => entry.name === 'SKILL.md' && entry.isFile())) return true
  }
  return false
}

// The findings for the name a plugin with no plugin.json is listed under.
function derivedNameFindings(name: string): DirectoryFinding[] {
  if (name === '') return []
  const findings: DirectoryFinding[] = []
  if (name.includes(' '))
    findings.push(finding('MANIFEST_NAME_FORMAT', '', '', `There is no plugin.json, so ${quoted(name)} (the folder or repository name) stands in for the plugin name, and it is not a valid one: Plugin name cannot contain spaces. Use kebab-case (e.g., "my-plugin")`))
  else if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name))
    findings.push(finding('MANIFEST_NAME_NOT_KEBAB', '', '', `There is no plugin.json, so ${quoted(name)} stands in for the plugin name, and it is not kebab-case. Claude Code accepts it, but the Claude.ai marketplace sync requires kebab-case (lowercase letters, digits, and hyphens only, e.g., "my-plugin").`))
  if (/[^\x20-\x7E]/.test(name))
    findings.push(finding('IDENTIFIER_NON_ASCII', '', '', `Plugin name ${quoted(name)} contains non-ASCII characters; directory names must be printable ASCII.`))
  return findings
}

/** The plugin directory's checks for a plugin folder, or null when its manifest is not a readable JSON object. */
export async function lintPluginForDirectory(pluginRoot: string): Promise<DirectoryReport | null> {
  const root = path.resolve(pluginRoot)
  const written = await readJson(root, MANIFEST)
  const findings: DirectoryFinding[] = []
  let manifest: Record<string, unknown>
  // The name the directory lists a plugin with no plugin.json under: the folder's, below a repository root.
  let derivedName: string | undefined
  if (isObject(written)) {
    manifest = written
    if (await startsWithBom(root, MANIFEST))
      findings.push({ ...finding('MANIFEST_INVALID_JSON', MANIFEST, 'json', bomError), fix: bomFix })
    if (typeof manifest.name === 'string' && /[^\x20-\x7E]/.test(manifest.name))
      findings.push(finding('IDENTIFIER_NON_ASCII', MANIFEST, 'name', `Plugin name ${quoted(manifest.name)} contains non-ASCII characters; directory names must be printable ASCII.`))
  } else if (await holdsSkillsTree(root)) {
    derivedName = (await repositoryRoot(root)) ? path.basename(root) : ''
    manifest = derivedName === '' ? {} : { name: derivedName }
    findings.push(finding('MANIFEST_NOT_FOUND', MANIFEST, 'file', `No .claude-plugin/plugin.json. This folder holds a skills tree (skills/<name>/SKILL.md), which Claude Code loads without a manifest, so the directory accepts it as a plugin; anything else in it (agents/, commands/, hooks/, …) is validated and loads with it.${derivedName === '' ? '' : ` It is listed as ${quoted(derivedName)}, the name of its folder, repository or marketplace entry.`}`))
    findings.push(...derivedNameFindings(derivedName))
  } else {
    return null
  }
  if (await startsWithBom(root, '.mcp.json'))
    findings.push({ ...finding('MCPJSON_UNPARSEABLE', '.mcp.json', 'json', `${bomError}. The loader skips this file, so none of its servers are configured.`), fix: `${bomFix} Until then every server in this file is ignored.` })
  const notes: string[] = []
  const claudePlugin = await readdir(path.join(root, '.claude-plugin'), { withFileTypes: true }).catch(() => [])
  if (claudePlugin.some(entry => entry.name === 'marketplace.json' && entry.isFile())) notes.push(MARKETPLACE_NOTE)

  const ownLicense = manifestString(manifest, 'license') !== '' || (await licenseFile(root)) !== undefined
  let readme = await readReadme(root, README_FILES, false)
  const repository = !readme || !ownLicense || derivedName !== undefined ? await repositoryRoot(root) : undefined
  if (!readme && repository) readme = await readReadme(repository, REPOSITORY_README_FILES, true)
  const repositoryLicense = !ownLicense && repository ? await licenseFile(repository) : undefined
  if (repository) {
    const used = [...(readme?.fromRepositoryRoot ? [readme.file] : []), ...(repositoryLicense ? [repositoryLicense] : [])]
    const notFound = [...(readme ? [] : ['README']), ...(!ownLicense && !repositoryLicense ? ['license file'] : [])]
    const parts = [
      ...(derivedName === undefined ? [] : [`Because this folder is below a repository root, the directory lists it under the last part of its path, ${quoted(path.basename(root))}. To change the name, rename the folder or add .claude-plugin/plugin.json with a "name".`]),
      ...(used.length === 0 ? [] : [`${clip(used.join(' and '), 300)} ${used.length === 1 ? 'was' : 'were'} taken from it, because this plugin folder has none of its own.`]),
      ...(notFound.length === 0 ? [] : [`No ${notFound.join(' or ')} that counts (a regular file with one of the file names the plugin directory accepts) was found there either.`]),
    ]
    if (parts.length > 0)
      notes.push(`The repository root was taken to be ${clip(repository, 4096)}, the nearest parent folder with a .git folder or file. ${parts.join(' ')} For a plugin submitted from a git repository, the repository root is the top folder of that repository, with only what is committed there, so check that the folder named above is that top folder.`)
  } else if (derivedName !== undefined) {
    const unchecked = ` The directory's rules for that name (${NAME_RULES}) were not checked.`
    const git = await lstat(path.join(root, '.git')).catch(() => undefined)
    if (git?.isDirectory() || git?.isFile()) {
      notes.push(`This folder holds a .git entry, so it is its own repository root, and the directory lists it under the repository's name, which this command cannot know.${unchecked} Check that the repository's name is lowercase letters, digits and single hyphens.`)
    } else {
      const name = path.basename(root)
      const drawn = derivedNameFindings(name)
      const listed = drawn.map(f => `${f.code}: ${f.message}`).join('; ')
      notes.push(`No repository root was found for this folder (the search looks for a .git folder or file in it and in up to ${MAX_DEPTH} parents, and stops at a .git of any other kind), so the name the directory would list it under is not known.${unchecked} Submitted as a sub-folder under its present name, ${quoted(name)}, ${drawn.length === 0 ? 'none of them would apply.' : `it would draw: ${listed.endsWith('.') ? listed : `${listed}.`} Rename the folder, or add .claude-plugin/plugin.json with a valid "name".`}`)
    }
  }

  const readmeName = readme?.fromRepositoryRoot ? 'The repository-root README (this plugin folder has none of its own)' : 'README'
  if (!readme) {
    findings.push(finding('README_MISSING', 'README.md', '', "This plugin has no README.md. People who install it and the directory's automated review read the README to learn what it does; the first line of a README in the plugin folder also stands in as the listing summary when plugin.json has no description."))
  } else if (readme.unread === 'too-large') {
    findings.push({ ...finding('README_TRIVIAL', readme.file, '', `${readmeName} is larger than the 256 KiB size limit and was not read, so the listing has no usable description.`), fix: 'Cut the README to under 256 KiB; move long reference material into other files and link to them.' })
  } else if (readme.unread === 'unreadable') {
    findings.push({ ...finding('README_TRIVIAL', readme.file, '', `${readmeName} was found but could not be opened or read, so the listing has no usable description.`), fix: 'Check that the README is an ordinary, readable file and submit again.' })
  } else if (readme.words < README_MIN_WORDS) {
    findings.push({ ...finding('README_TRIVIAL', readme.file, '', `${readmeName} has ${readme.words} words; at least ${README_MIN_WORDS} are required so the listing has a usable description.`), fix: `Add a few sentences on what the plugin does, how to use it and any setup it needs: at least ${README_MIN_WORDS} words in all.` })
  }

  if (!ownLicense && !repositoryLicense)
    findings.push(finding('LICENSE_MISSING', 'LICENSE', '', 'This plugin has no LICENSE file and plugin.json has no `license`. The directory requires one of them.'))

  findings.push(...(await iconFindings(root, manifest)))

  for (const key of ['homepage', 'repository']) {
    const value = manifestString(manifest, key)
    if (value !== '' && !isListingUrl(value, false))
      findings.push({ ...finding('LISTING_URL_SCHEME', MANIFEST, key, `${key} ${JSON.stringify(clip(value, 120))} is not https://; it was dropped from the listing preview.`), fix: 'Use an https:// URL.' })
  }
  let privacy = manifestString(manifest, 'privacyPolicyUrl')
  const privacyFromReadme = privacy === '' && readme !== undefined
  if (privacyFromReadme) privacy = readmeLink(readme.text, /privacy/i).trim()
  const privacyUrl = privacy !== '' && isListingUrl(privacy, false) ? privacy : undefined
  if (privacy !== '' && !privacyUrl)
    findings.push({ ...finding('LISTING_URL_SCHEME', privacyFromReadme ? 'README.md' : MANIFEST, privacyFromReadme ? '' : 'privacyPolicyUrl', `privacyPolicyUrl ${JSON.stringify(clip(privacy, 120))} is not https://; it was dropped from the listing preview.`), fix: 'Use an https:// URL.' })

  const reach = await connections(root, manifest, findings)
  const unusable: (Omit<Unusable, 'rule'> & { rules: RuleCode[] })[] = []
  for (const { rule, ...item } of reach.unusable) {
    const same = unusable.find(u => u.file === item.file && u.reason === item.reason)
    if (!same) unusable.push({ ...item, rules: [rule] })
    else if (!same.rules.includes(rule)) same.rules.push(rule)
  }
  const privacyUndecided = unusable.length > 0 && !reach.remote && !privacyUrl
  const undecided: RuleCode[] = []
  for (const { rules } of unusable) for (const rule of rules) if (!undecided.includes(rule)) undecided.push(rule)
  if (privacyUndecided) undecided.push('PRIVACY_URL_MISSING')
  for (const { file, reason, todo, rules } of unusable)
    notes.push(`${clip(file, 100)} ${reason}. The directory refuses a plugin with such a file (${rules.join(', ')}). ${todo}`)
  if (privacyUndecided)
    notes.push(`No remote service was seen in what these checks could read, and plugin.json sets no privacy policy URL that they accept, so the directory's privacy warning (PRIVACY_URL_MISSING) cannot be ruled out until the ${unusable.length === 1 ? 'file' : 'files'} named above can be read in full. Fix that first, or set \`privacyPolicyUrl\` in plugin.json if the plugin connects to a remote service.`)
  if (reach.moduleFiles.length > 0) {
    const files = reach.moduleFiles.map(file => clip(file, 100))
    const last = files.pop() ?? ''
    const subject = files.length === 0 ? `${last} names a hooks module` : `${files.join(', ')} and ${last} each name a hooks module`
    notes.push(`${subject} (a code file listed under \`modules\`). The plugin directory has rules of its own for such code, and these checks apply none of them, so passing here does not mean the directory accepts the plugin. The developer portal's own validation applies those rules.`)
  }
  if (reach.remote && !privacyUrl)
    findings.push(finding('PRIVACY_URL_MISSING', MANIFEST, 'privacyPolicyUrl', "This plugin connects to a remote MCP server or HTTP hook but declares no privacy policy URL (plugin.json `privacyPolicyUrl`, or a 'Privacy' link in README)."))
  else if (reach.remote && privacyFromReadme)
    findings.push({ ...finding('PRIVACY_URL_MISSING', MANIFEST, 'privacyPolicyUrl', `Privacy policy URL taken from README (${clip(privacy, 1000)}); set \`privacyPolicyUrl\` in plugin.json to make it explicit.`), title: null, severity: 'info', blocking: false, fix: null })

  const system = await systemFiles(root, notes)
  findings.push(...system.findings)

  const seen = new Set<string>()
  const unique = findings.filter(f => {
    const key = JSON.stringify([f.code, f.file, f.field, f.message])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const rank = (f: DirectoryFinding) => (f.blocking ? 0 : f.severity === 'info' ? 2 : 1)
  return {
    findings: unique.toSorted((a, b) => rank(a) - rank(b)),
    notes,
    undecided,
    incomplete: undecided.length > 0 || system.notSearched || reach.moduleFiles.length > 0 || derivedName === '',
  }
}

/** The undecided rules that fail --profile directory: errors, and with --strict warnings too. */
export function undecidedRulesThatFail(undecided: RuleCode[], strict: boolean): RuleCode[] {
  return undecided.filter(rule => RULES[rule].severity === 'error' || (strict && RULES[rule].severity === 'warning'))
}

/** Whether --profile directory fails on these findings: a blocking one, or with --strict any warning. */
export function directoryProfileFails(findings: DirectoryFinding[], strict: boolean): boolean {
  return findings.some(f => f.blocking || (strict && f.severity === 'warning'))
}

export function formatDirectoryReport(target: string, report: DirectoryReport, rerun: string | null): string[] {
  const lines = [`Plugin directory checks for ${clip(target, 4096)}. The plugin directory is the catalog that plugins are submitted to; this is a subset of what it runs.`, '']
  const section = (heading: string, items: DirectoryFinding[]) => {
    if (items.length === 0) return
    lines.push(heading, '')
    for (const item of items) {
      const where = [item.file, item.field].filter(part => part !== '').join(' ')
      const title = item.title === null ? item.code : `${item.title} (${item.code})`
      lines.push(`  ${figures.pointer} ${where === '' ? '' : `${where}: `}${title}. ${item.message}`)
      if (item.fix !== null) lines.push(`    Fix: ${item.fix}`)
    }
    lines.push('')
  }
  const blocking = report.findings.filter(f => f.blocking)
  const warnings = report.findings.filter(f => !f.blocking && f.severity !== 'info')
  const info = report.findings.filter(f => f.severity === 'info')
  section(`${figures.cross} Found ${blocking.length} ${plural(blocking.length, 'problem')} the plugin directory refuses a submission for:`, blocking)
  section(`${figures.warning} Found ${warnings.length} plugin directory ${plural(warnings.length, 'warning')}:`, warnings)
  section(`${figures.info} Found ${info.length} plugin directory ${plural(info.length, 'note')}:`, info)
  if (report.notes.length > 0) {
    lines.push('About these checks:', '')
    for (const note of report.notes) lines.push(`  ${figures.pointer} ${note}`)
    lines.push('')
  }
  if (report.findings.length === 0)
    lines.push(report.incomplete ? 'These checks found nothing to report in what they looked at. The notes above say what they did not look at or apply.' : `${figures.tick} These checks found nothing to report`, '')
  else if (rerun !== null)
    lines.push(`These plugin directory checks do not change the result below.${blocking.length > 0 ? ` To fail on problems the directory refuses a submission for, run ${rerun}.` : ''}`, '')
  lines.push('The directory also runs a safety scan and a policy review that this command does not.', '')
  return lines
}
