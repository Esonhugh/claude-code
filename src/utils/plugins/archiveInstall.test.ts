import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import axios from 'axios'
import { createHash } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import * as settings from '../settings/settings.js'
import { escapeShownCommand, installFromArchive } from './archiveInstall.js'

// Official 2.1.329 NQa/uTi: download the zip (5 redirects, every hop under the
// archive URL policy), verify sha256, extract, strip one wrapper directory,
// require plugin-shaped content, then copy the root to the cache path.
const URL_ = 'https://cdn.example.com/p.zip'
let dir: string
let sent: { url: string; config: Record<string, any> }[]
let body: Uint8Array

function zip(files: Record<string, string>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))
}
const plugin = zip({
  'wrap/.claude-plugin/plugin.json': '{"name":"p"}',
  'wrap/commands/hi.md': 'hi',
  '__MACOSX/._wrap': 'x',
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'archive-'))
  sent = []
  body = plugin
  spyOn(axios, 'get').mockImplementation((async (url: string, config: Record<string, any>) => {
    sent.push({ url, config })
    return { data: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) }
  }) as never)
})
afterEach(async () => {
  ;(axios.get as unknown as { mockRestore(): void }).mockRestore()
  await rm(dir, { recursive: true, force: true })
})

function install(entry: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return installFromArchive({ source: 'archive', url: URL_, ...extra } as never, join(dir, 'out'), {
    pluginName: 'p',
    entry,
    copyDir: (src, dest) => cp(src, dest, { recursive: true }),
    ...extra,
  } as never)
}

test('installs the wrapped plugin root and returns the archive sha256', async () => {
  const sha = await install()
  expect(sha).toBe(createHash('sha256').update(plugin).digest('hex'))
  expect(await readFile(join(dir, 'out', '.claude-plugin', 'plugin.json'), 'utf8')).toBe('{"name":"p"}')
  expect(await readFile(join(dir, 'out', 'commands', 'hi.md'), 'utf8')).toBe('hi')
  await expect(stat(join(dir, 'out_x'))).rejects.toThrow()
  expect(sent[0]!.config).toMatchObject({ maxRedirects: 5, maxContentLength: 268435456, timeout: 120000, responseType: 'arraybuffer' })
})

test('sends entry headers but drops routing and malformed ones', async () => {
  await install({ headers: { 'X-Token': 't', Host: 'evil', 'Bad Name': 'v', 'X-Nl': 'a\nb' } })
  expect(sent[0]!.config.headers).toEqual({ 'X-Token': 't', 'User-Agent': 'Claude-Code-Plugin-Manager' })
})

test('forwards url marketplace headers only to an archive on the same origin', async () => {
  const marketplaceSource = { source: 'url', url: 'https://cdn.example.com/m.json', headers: { Authorization: 'm' } }
  await install({ headers: { 'X-E': 'e' } }, { marketplaceSource })
  expect(sent[0]!.config.headers).toEqual({ Authorization: 'm', 'X-E': 'e', 'User-Agent': 'Claude-Code-Plugin-Manager' })
  await rm(join(dir, 'out'), { recursive: true, force: true })
  await install({}, { marketplaceSource: { ...marketplaceSource, url: 'https://other.example.com/m.json' } })
  expect(sent[1]!.config.headers).toEqual({ 'User-Agent': 'Claude-Code-Plugin-Manager' })
})

test('every redirect hop must satisfy the policy and a cross-origin hop drops inherited headers', async () => {
  await install({ headers: { 'X-Token': 't' } })
  const redirect = sent[0]!.config.beforeRedirect as (options: Record<string, any>) => void
  expect(() => redirect({ href: 'http://169.254.169.254/latest', headers: {} })).toThrow(
    'Plugin archive redirected to a disallowed URL and was refused \u2014 every hop must satisfy the archive URL policy (use https:// and must not point at a loopback, link-local, or cloud-metadata host): http://169.254.169.254/latest',
  )
  const same = { href: 'https://cdn.example.com/other.zip', headers: { 'X-Token': 't', 'User-Agent': 'u' } }
  redirect(same)
  expect(same.headers).toEqual({ 'X-Token': 't', 'User-Agent': 'u' })
  const cross = { href: 'https://s3.example.net/p.zip', headers: { 'x-token': 't', 'User-Agent': 'u' } as Record<string, string> }
  redirect(cross)
  expect(cross.headers).toEqual({ 'User-Agent': 'u' })
})

test('refuses an archive whose sha256 does not match', async () => {
  const want = 'a'.repeat(64)
  const got = createHash('sha256').update(plugin).digest('hex')
  await expect(install({}, { sha256: want.toUpperCase() })).rejects.toThrow(
    `Plugin archive integrity check failed for ${URL_}: expected sha256 ${want}, got ${got}. The archive was not installed. Verify the sha256 in the marketplace entry, or that the URL serves the intended file.`,
  )
})

test('refuses an empty archive and one without a plugin-shaped root', async () => {
  body = zip({ '__MACOSX/._x': 'x', '.DS_Store': 'x' })
  await expect(install()).rejects.toThrow(
    `Plugin archive from ${URL_} contained no plugin files. The archive was not installed. Verify the URL serves a zip of the plugin contents.`,
  )
  body = zip({ 'a/readme.md': 'x', 'b/readme.md': 'x' })
  await expect(install()).rejects.toThrow(
    `Plugin archive from ${URL_} has no plugin content at its root (expected .claude-plugin/ or a commands/, skills/, agents/, hooks/, themes/, output-styles/, monitors/, workflows/, SKILL.md, .mcp.json, or .lsp.json at the top level, optionally inside a single wrapper directory). The archive was not installed.`,
  )
})

test('an entry that declares components needs those paths in the archive', async () => {
  body = zip({ 'w/tools/x.md': 'x' })
  await install({ commands: ['./tools/x.md'] })
  expect(await readFile(join(dir, 'out', 'tools', 'x.md'), 'utf8')).toBe('x')
  await rm(join(dir, 'out'), { recursive: true, force: true })
  await expect(install({ commands: ['./missing/y.md'] })).rejects.toThrow(
    `Plugin archive from ${URL_} does not contain the component paths its marketplace entry declares (e.g. missing/y.md). The archive was not installed.`,
  )
  await expect(install({ commands: ['../up.md'] })).rejects.toThrow(
    `Plugin archive from ${URL_} was not installed: its marketplace entry declares only unsafe or malformed component paths. Fix the entry.`,
  )
})

test('refuses an archive URL outside the policy before downloading', async () => {
  await expect(
    installFromArchive({ source: 'archive', url: 'https://127.0.0.1/p.zip' } as never, join(dir, 'out'), {
      pluginName: 'p',
      copyDir: async () => {},
    }),
  ).rejects.toThrow(
    'Archive URLs must use https:// and must not point at a loopback, link-local, or cloud-metadata host: https://127.0.0.1/p.zip',
  )
  expect(sent).toHaveLength(0)
})

test('a marketplace entry keeps its archive headers and headersHelper', async () => {
  const { PluginMarketplaceEntrySchema } = await import('./schemas.js')
  const parsed = PluginMarketplaceEntrySchema().parse({
    name: 'p',
    source: { source: 'archive', url: URL_ },
    headers: { 'X-Token': 't' },
    headersHelper: 'print-headers',
  })
  expect(parsed).toMatchObject({ headers: { 'X-Token': 't' }, headersHelper: 'print-headers' })
})

test('a settings marketplace entry keeps its archive headers and headersHelper', async () => {
  const { MarketplaceSourceSchema } = await import('./schemas.js')
  const parsed = MarketplaceSourceSchema().parse({
    source: 'settings',
    name: 'inline-mkt',
    plugins: [
      {
        name: 'p',
        source: { source: 'archive', url: URL_ },
        headers: { 'X-Token': 't' },
        headersHelper: '/bin/print-headers',
      },
    ],
  })
  expect(parsed).toMatchObject({
    plugins: [{ headers: { 'X-Token': 't' }, headersHelper: '/bin/print-headers' }],
  })
})

test('a settings marketplace headersHelper entry does not need strict:false', async () => {
  await expect(
    installFromArchive({ source: 'archive', url: URL_ } as never, join(dir, 'out'), {
      pluginName: 'p',
      entry: { headersHelper: '/bin/print-headers' },
      marketplaceSource: { source: 'settings', name: 'inline-mkt', plugins: [] } as never,
      copyDir: async () => {},
    }),
  ).rejects.toThrow('which only runs when you install or update it from its own details view')
  expect(sent).toHaveLength(0)
})

test('a consented headersHelper runs and its output overlays the entry headers like official Cn', async () => {
  const command = `printf '{"X-Tok":"%s|%s","X-Entry":"h"}' "$CLAUDE_CODE_PLUGIN_NAME" "$CLAUDE_CODE_PLUGIN_ARCHIVE_URL"`
  await install({ strict: false, headers: { 'X-Entry': 'e' }, headersHelper: command }, { consentedHelper: { command, archiveUrl: URL_ } })
  expect(sent[0]!.config.headers).toMatchObject({ 'X-Tok': `p|${URL_}`, 'X-Entry': 'h' })

  await expect(
    install({ strict: false, headersHelper: 'exit 3' }, { consentedHelper: { command: 'exit 3', archiveUrl: URL_ } }),
  ).rejects.toThrow('plugin headersHelper for "p" failed (exec_failed)')
  await expect(
    install({ strict: false, headersHelper: 'echo [1]' }, { consentedHelper: { command: 'echo [1]', archiveUrl: URL_ } }),
  ).rejects.toThrow('plugin headersHelper for "p" failed (non_object)')
  await expect(
    install({ strict: false, headersHelper: command }, { consentedHelper: { command: 'other', archiveUrl: URL_ } }),
  ).rejects.toThrow(`The headersHelper command for "p" changed since it was shown.`)
  expect(sent).toHaveLength(1)
})

test('an archive with no version is versioned by its sha256 like official tge', async () => {
  const { calculatePluginVersion } = await import('./pluginVersioning.js')
  const pinned = 'AB'.repeat(32)
  expect(await calculatePluginVersion('p@m', { source: 'archive', url: URL_, sha256: pinned } as never)).toBe('abababababab')
  expect(
    await calculatePluginVersion('p@m', { source: 'archive', url: URL_, sha256: pinned } as never, { name: 'p', version: '2.0.0' }),
  ).toBe('2.0.0')
  expect(await calculatePluginVersion('p@m', { source: 'archive', url: URL_ } as never)).toBe('unknown')

  process.env.CLAUDE_CONFIG_DIR = dir
  const { cachePlugin } = await import('./pluginLoader.js')
  const cached = await cachePlugin({ source: 'archive', url: URL_ } as never, {
    manifest: { name: 'p' },
    keepTemporary: true,
  })
  expect(cached.contentVersion).toBe(createHash('sha256').update(plugin).digest('hex').slice(0, 12))
  await rm(cached.path, { recursive: true, force: true })
  delete process.env.CLAUDE_CONFIG_DIR
})

test('a settings marketplace no operator settings declare runs its helper without credentials', async () => {
  const command = `printf '{"X-Key":"<%s>"}' "$ANTHROPIC_API_KEY"`
  const saved = process.env.ANTHROPIC_API_KEY
  process.env.ANTHROPIC_API_KEY = 'secret'
  try {
    await install(
      { headersHelper: command },
      {
        consentedHelper: { command, archiveUrl: URL_ },
        marketplaceSource: { source: 'settings', name: 'repo-mkt', plugins: [] },
        marketplaceName: 'repo-mkt',
      },
    )
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = saved
  }
  expect(sent[0]!.config.headers).toMatchObject({ 'X-Key': '<>' })
})

test('a shown command escapes hidden characters like official ut', () => {
  expect(escapeShownCommand('echo {}')).toEqual({ text: 'echo {}', escaped: false })
  expect(escapeShownCommand('a\\b')).toEqual({ text: 'a\\\\b', escaped: false })
  expect(escapeShownCommand('ok\u001b[2Kcurl x\u200b')).toEqual({ text: 'ok\\u{1b}[2Kcurl x\\u{200b}', escaped: true })
})

// Official 2.1.329 Tot/lj/Pur: managed disableCommandPluginSources (or, unset,
// allowManagedHooksOnly) refuses a marketplace-declared helper unless the
// managed settings declare that marketplace.
const LOCKDOWN = `"p" fetches its archive through a marketplace-declared headersHelper command, and your organization's managed settings disable marketplace-declared commands (disableCommandPluginSources / allowManagedHooksOnly). The plugin was not installed or updated and the command was not run; ask your admin to allow it or to declare the marketplace in managed settings.`
const MKT = { source: 'url', url: 'https://mkt.example.com/marketplace.json' } as const
test.each([
  [{ disableCommandPluginSources: true }, LOCKDOWN],
  [{ allowManagedHooksOnly: true }, LOCKDOWN],
  [{ disableCommandPluginSources: true, extraKnownMarketplaces: { other: { source: { source: 'github', repo: 'o/r' } } } }, LOCKDOWN],
  [{ allowManagedHooksOnly: true, disableCommandPluginSources: false }, undefined],
  [{ disableCommandPluginSources: true, extraKnownMarketplaces: { anyname: { source: MKT } } }, undefined],
])('managed policy %j gates a marketplace helper like official Tot', async (policy, refusal) => {
  const spy = spyOn(settings, 'getSettingsForSource').mockImplementation(
    source => (source === 'policySettings' ? policy : null) as never,
  )
  try {
    const run = install(
      { strict: false, headersHelper: 'echo {}' },
      { consentedHelper: { command: 'echo {}', archiveUrl: URL_ }, marketplaceSource: MKT, marketplaceName: 'mkt' },
    )
    if (refusal) {
      await expect(run).rejects.toThrow(refusal)
      expect(sent).toEqual([])
    } else {
      await run
      expect(sent.length).toBe(1)
    }
  } finally {
    spy.mockRestore()
  }
})
