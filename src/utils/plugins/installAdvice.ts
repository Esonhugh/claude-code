import figures from 'figures'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { parseGitRemote } from '../detectRepository.js'
import { parseGitConfigValue } from '../git/gitConfigParser.js'
import { stripBOM } from '../jsonRead.js'
import { logError } from '../log.js'
import { jsonParse } from '../slowOperations.js'
import { PluginMarketplaceSchema, resolveBareSourceNames } from './schemas.js'
import type { ValidationResult } from './validatePlugin.js'

export type InstallAdvice = { file: string; message: string; installLine: string }

type Marketplace = { plugins: { name: string; source: unknown }[] }
type Candidate = {
  root: string
  name: string
  listing?: { root: string; marketplace: Marketplace; entry?: Marketplace['plugins'][number] }
}
type Installs = { bySource: Set<string>; byName: Set<string> }

const OWNER_REPO = '<owner>/<repo>'
const NO_LISTING = `Validate the folder that holds its marketplace.json to have ${OWNER_REPO} filled in, and the name its marketplace lists it under.`
const NO_SOURCE = `In it, replace ${OWNER_REPO} with the repository that holds the marketplace.`
const PLUGIN_NAME = /^[A-Za-z0-9][-A-Za-z0-9._]*$/
const OPTIONS_WITH_VALUES = ['--marketplace', '--scope', '-s', '--config', '--accept-command']
const PUNCTUATION = '`\'"()<>[]*.,;:!?'

const trimSep = (path: string) => (path.endsWith(sep) ? path.slice(0, -sep.length) : path)
const samePath = (a: string, b: string) => trimSep(resolve(a)) === trimSep(resolve(b))
function clip(text: string): string {
  const visible = text.replace(/[\p{Cf}\p{Co}\p{Cn}]/gu, '')
  const cut = visible.length > 1024 ? `${visible.slice(0, 1024)}… [+${visible.length - 1024} chars]` : visible
  // eslint-disable-next-line no-control-regex
  return cut.replace(/[\x00-\x08\x0E-\x1F\x7F-\x9F]/g, '').replace(/\s+/g, ' ').trim()
}

function trimPunctuation(token: string): string {
  const kept = token.split('').map(char => !PUNCTUATION.includes(char))
  return token.slice(kept.indexOf(true), kept.lastIndexOf(true) + 1)
}

function installsOf(text: string): Installs {
  const commands = text
    .split('\n')
    .flatMap(line => line.split(/plugin[ \t]+(?:install|i)[ \t]+/).slice(1))
    .map(rest => rest.split(/\s+/).map(trimPunctuation).filter(token => token !== ''))
  const namesMarketplace = (args: string[]) =>
    args.some((arg, i) =>
      arg.startsWith('--marketplace=')
        ? /^--marketplace=[^<>]+$/.test(arg)
        : arg === '--marketplace' && /^[^-<>][^<>]*$/.test(args[i + 1] ?? ''),
    )
  const firstArgument = (args: string[]) =>
    args.find((arg, i) => !arg.startsWith('-') && !OPTIONS_WITH_VALUES.includes(args[i - 1] ?? '')) ?? ''
  const qualifiedName = (args: string[]) => {
    const id = args.find(arg => arg.lastIndexOf('@') > 0) ?? ''
    const at = id.indexOf('@')
    return at > 0 && id.length > at + 1 && !/[<>]/.test(id) ? id.slice(0, at) : ''
  }
  return {
    bySource: new Set(commands.filter(namesMarketplace).map(firstArgument)),
    byName: new Set(commands.map(qualifiedName)),
  }
}

const installs = (found: Installs, name: string) => found.byName.has(name) || found.bySource.has(trimPunctuation(name))

async function readmeOf(dir: string): Promise<{ file: string; installs: Installs } | undefined> {
  const names = (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isFile() && /^readme(\.[a-z0-9.-]+)?$/i.test(entry.name))
    .map(entry => entry.name)
  const name = names.find(file => file.toLowerCase() === 'readme.md') ?? names.toSorted()[0]
  if (name === undefined) return undefined
  const text = await readFile(join(dir, name), 'utf8').catch(() => undefined)
  return text === undefined ? undefined : { file: join(dir, name), installs: installsOf(text) }
}

async function pluginName(root: string): Promise<string | undefined> {
  try {
    const manifest = jsonParse(stripBOM(await readFile(join(root, '.claude-plugin', 'plugin.json'), 'utf8'))) as { name?: unknown }
    return typeof manifest?.name === 'string' && manifest.name.length > 0 ? manifest.name : undefined
  } catch {
    return undefined
  }
}

async function marketplaceSource(root: string): Promise<string | undefined> {
  const gitDir = join(root, '.git')
  if (!(await stat(gitDir).then(s => s.isDirectory(), () => false))) return undefined
  const url =
    (await parseGitConfigValue(gitDir, 'remote', 'origin', 'pushurl')) ||
    (await parseGitConfigValue(gitDir, 'remote', 'origin', 'url')) ||
    ''
  const remote = /^(https|ssh):\/\//i.test(url) || !url.includes('://') ? parseGitRemote(url) : null
  if (!remote) return undefined
  if (remote.host === 'github.com') return `${remote.owner}/${remote.name}`
  return remote.host.includes(':') ? undefined : `https://${remote.host}/${remote.owner}/${remote.name}.git`
}

function listedAt(entry: Marketplace['plugins'][number], marketplaceRoot: string, plugin: { root: string; name: string }) {
  return typeof entry.source === 'string' ? samePath(resolve(marketplaceRoot, entry.source), plugin.root) : entry.name === plugin.name
}

async function listedPlugins(root: string): Promise<Candidate[]> {
  let marketplace: Marketplace | undefined
  try {
    const parsed = PluginMarketplaceSchema().safeParse(
      resolveBareSourceNames(jsonParse(stripBOM(await readFile(join(root, '.claude-plugin', 'marketplace.json'), 'utf8')))),
    )
    marketplace = parsed.success ? (parsed.data as Marketplace) : undefined
  } catch {
    marketplace = undefined
  }
  if (!marketplace) return []
  const listed: Candidate[] = []
  for (const entry of marketplace.plugins.filter(plugin => typeof plugin.source === 'string').slice(0, 64)) {
    const source = entry.source as string
    const pluginRoot = resolve(root, source)
    const inside = !source.split(/[\\/]/).includes('..') && (await stat(pluginRoot).then(s => s.isDirectory(), () => false))
    if (inside) listed.push({ root: pluginRoot, name: entry.name, listing: { root, marketplace, entry } })
  }
  if (listed.some(plugin => plugin.root === resolve(root))) return listed
  const name = (await pluginName(root)) ?? ''
  const entry = marketplace.plugins.find(plugin => listedAt(plugin, root, { root, name }))
  return [...listed, { root, name: entry?.name ?? name, listing: { root, marketplace, entry } }]
}

async function adviceFor(candidate: Candidate): Promise<InstallAdvice[]> {
  const { root, name, listing } = candidate
  if (name.length > 128 || !PLUGIN_NAME.test(name)) return []
  const own = await readmeOf(root)
  const separate = listing?.entry !== undefined && !samePath(listing.root, root)
  const only = separate && listing!.marketplace.plugins.length === 1
  const missing = own !== undefined && !installs(own.installs, name)
  const shared = separate && (only || missing) ? await readmeOf(listing!.root) : undefined
  if ([own, shared].some(readme => readme !== undefined && installs(readme.installs, name))) return []
  const readme = own ?? (only ? shared : undefined)
  if (readme === undefined) return []
  const source = listing === undefined ? undefined : await marketplaceSource(listing.root)
  const unlisted = listing !== undefined && listing.entry === undefined
  const message = [
    `This README has no line that installs "${name}"`,
    'from a marketplace.',
    ...(unlisted ? [join(listing!.root, '.claude-plugin', 'marketplace.json'), 'has no entry for it. Add one.'] : []),
    `${unlisted ? 'Then add' : 'Add'} the install line,`,
    'which works in one step on Claude Code 2.1.275 or later.',
    ...(listing === undefined ? [NO_LISTING] : source !== undefined ? [] : [NO_SOURCE]),
  ].join(' ')
  return [{ file: clip(readme.file), message: clip(message), installLine: clip(`/plugin install ${name} --marketplace ${source ?? OWNER_REPO}`) }]
}

/** Official 2.1.329 advises adding the marketplace install line to a README that has none. */
export async function installAdvice(target: string, manifest: ValidationResult | undefined, contents: ValidationResult[]): Promise<InstallAdvice[]> {
  try {
    const manifestDir = dirname(manifest?.filePath ?? '')
    const root = dirname(manifestDir)
    const clean = basename(manifestDir) === '.claude-plugin' && [manifest, ...contents].every(result => result?.errors.length === 0)
    const candidates: Candidate[] =
      clean && manifest?.fileType === 'plugin'
        ? [{ root, name: (await pluginName(root)) ?? '' }]
        : clean && manifest?.fileType === 'marketplace' && samePath(target, root)
          ? await listedPlugins(root)
          : []
    const advice: InstallAdvice[] = []
    for (const candidate of candidates) advice.push(...(await adviceFor(candidate)))
    return advice
  } catch (error) {
    logError(error)
    return []
  }
}

export function formatInstallAdvice(advice: InstallAdvice[]): string[] {
  if (advice.length === 0) return []
  return [
    `${figures.info} Advice (does not change the verdict):`,
    '',
    ...advice.flatMap(item => [`  ${figures.pointer} ${item.file}: ${item.message}`, `      ${item.installLine}`]),
    '',
  ]
}
