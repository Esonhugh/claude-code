import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { LoadedPlugin } from '../../types/plugin.js'
import {
  forDisplay,
  resolveForeignModStateDeclarations,
  validatePluginContents,
  validateMarketplaceManifest,
  validatePluginManifest,
} from './validatePlugin.js'
import { PluginMarketplaceSchema } from './schemas.js'

const evidenceRoot = tmpdir()

async function pluginRoot(): Promise<string> {
  await mkdir(evidenceRoot, { recursive: true })
  const root = await mkdtemp(join(evidenceRoot, 'plugin-validator-'))
  await mkdir(join(root, '.claude-plugin'))
  return root
}

// Cases that need two entries differing only by letter case (hooks.json and
// HOOKS.json) cannot be built where the file system folds case, as on default
// macOS APFS: the second write reuses the first file. They run where names are
// case-sensitive, e.g. Linux CI.
async function namesAreCaseSensitive(): Promise<boolean> {
  const probe = await mkdtemp(join(evidenceRoot, 'plugin-case-probe-'))
  try {
    await writeFile(join(probe, 'case-probe'), '')
    await stat(join(probe, 'CASE-PROBE'))
    return false
  } catch {
    return true
  } finally {
    await rm(probe, { recursive: true, force: true })
  }
}
const caseSensitive = await namesAreCaseSensitive()

function loadedPlugin(
  root: string,
  name: string,
  types?: string,
): LoadedPlugin {
  return {
    name,
    path: root,
    source: `${name}@test`,
    repository: 'test',
    enabled: true,
    manifest: { name, ...(types ? { types } : {}) },
  }
}

describe('plugin types validation', () => {
  test('retains and validates a types-only contract', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner', types: './contract.d.ts' }))
    await writeFile(join(root, 'contract.d.ts'), `declare module 'claude-code' { interface EngineInterface { audit(): void } }`)
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.success).toBe(true)
    expect(result.notes).toEqual(['types ./contract.d.ts declares on $: $.audit'])
  })

  test.each([
    ['runtime.ts', `export const value = 1`],
    ['external.ts', `import type { Value } from './missing.ts'; declare module 'claude-code' {}`],
    ['syntax.ts', `declare module 'claude-code' { interface PluginState {`],
    ['reference.ts', `/// <reference path="./missing.d.ts" />\ndeclare module 'claude-code' {}`],
    ['import-type.ts', `export type Value = import('./missing.js').Value; declare module 'claude-code' {}`],
  ])('rejects invalid contract %s through manifest validation', async (file, source) => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner', types: `./${file}` }))
    await writeFile(join(root, file), source)
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.success).toBe(false)
    expect(result.errors.some(error => error.path === 'types')).toBe(true)
  })

  test('rejects a missing contract through manifest validation', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner', types: './missing.ts' }))
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.success).toBe(false)
    expect(result.errors.some(error => error.path === 'types')).toBe(true)
  })

  test('reads a types contract whose path fails the schema unless it has a .. segment, like official', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, 'types.ts'), `declare module 'claude-code' { interface PluginState { owner: { v: string } } }`)
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner', types: 'types.ts' }))
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.errors.map(error => error.message)).toEqual([
      'Invalid string: must start with "./"',
      "types must name a TypeScript declaration file ending in '.d.ts'",
    ])
    expect(result.notes).toEqual([
      'types types.ts declares on $: nothing (no EngineInterface member)',
      'types types.ts declares state: owner.v',
    ])
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner', types: './x/../types.ts' }))
    expect((await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))).notes).toBeUndefined()
  })

  test('rejects a types path whose realpath escapes the plugin root', async () => {
    const root = await pluginRoot()
    const outside = await pluginRoot()
    await writeFile(join(outside, 'contract.d.ts'), `declare module 'claude-code' {}`)
    await symlink(join(outside, 'contract.d.ts'), join(root, 'contract.d.ts'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner', types: './contract.d.ts' }))
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.success).toBe(false)
    expect(result.errors.some(error => /realpath.*outside|resolves outside/.test(error.message))).toBe(true)
  })
})

describe('network hosts validation', () => {
  test('warns on network entries the loader drops, as 2.1.329 does', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({
      name: 'net',
      version: '1.0.0',
      description: 'd',
      author: { name: 'a' },
      network: { hosts: [5, 'ok.example.com', ...Array.from({ length: 255 }, (_, i) => `h${i}.example.com`)], why: 1 },
      mcpServers: {
        remote: { type: 'http', url: 'https://r.example.com', network: { hosts: ['r.example.com'] } },
        local: { command: 'node', network: { hosts: ['https://bad.example.com', '[::1]:80', '*.ok.example.com'] } },
      },
    }))
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.success).toBe(true)
    expect(result.warnings.map(warning => warning.path)).toEqual([
      'mcpServers.remote.network',
      'mcpServers.local.network.hosts[0]',
      'network.why',
      'network.hosts[0]',
      'network.hosts',
    ])
  })

  test('warns on a network that is not an object with hosts', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'net', network: 'nope' }))
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.success).toBe(true)
    expect(result.warnings[0]).toEqual({
      path: 'network',
      message: `'network' must be an object with a list of hosts, such as { "hosts": ["api.example.com"] }. It will be ignored at load time.`,
    })
  })

  test('warns on marketplace entry networks', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      name: 'mk',
      owner: { name: 'o' },
      plugins: [
        { name: 'a', source: './a', network: 'x' },
        { name: 'b', source: './b', network: { hosts: ['ftp://x'] }, mcpServers: { w: { type: 'sse', url: 'https://w.example.com', network: { hosts: [] } } } },
      ],
    }))
    const result = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
    expect(result.warnings.map(warning => warning.path).slice(0, 3)).toEqual([
      'plugins[0].network',
      'plugins[1].network.hosts[0]',
      'plugins[1].mcpServers.w.network',
    ])
  })
})

describe('hooks module author validation', () => {
  test.each(['register.mjs', 'nested/register.mjs', '../register.mjs'])('resolves a module filename from hooks.json: %s', async modulePath => {
    const root = await pluginRoot()
    try {
      await mkdir(join(root, 'hooks', 'nested'), { recursive: true })
      await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
      await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: [modulePath] }))
      await writeFile(join(root, 'hooks', modulePath), `export function register(on) { on('session.start', ($, event, next) => next(event)); }`)
      const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')
      expect(hooks?.success).toBe(true)
      expect(hooks?.notes).toEqual([
        `${modulePath} hooks: session.start`,
        `${modulePath} calls: nothing on $`,
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('rejects module paths and symlinks outside the plugin after resolving their directory', async () => {
    const root = await pluginRoot()
    const outside = await pluginRoot()
    try {
      await mkdir(join(root, 'hooks'))
      await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
      await writeFile(join(outside, 'register.mjs'), 'export function register(on) {}')
      await symlink(join(outside, 'register.mjs'), join(root, 'hooks', 'outside.mjs'))
      await mkdir(join(root, 'hooks', 'dir.mjs'))
      for (const [modulePath, message] of [
        [join('..', '..', basename(outside), 'register.mjs'), 'path is outside plugin root'],
        [join(outside, 'register.mjs'), ': no such file'],
        ['outside.mjs', "resolves outside the plugin's folder"],
        ['missing.mjs', `${basename(root)}: ${join(root, 'hooks', 'missing.mjs')}: no such file`],
        ['dir.mjs', `${basename(root)}: ${join(root, 'hooks', 'dir.mjs')}: not a regular file`],
      ] as const) {
        await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: [modulePath] }))
        const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')
        expect(hooks?.success).toBe(false)
        expect(hooks?.errors).toHaveLength(1)
        expect(hooks?.errors[0]?.path).toBe(`modules.${modulePath}`)
        expect(hooks?.errors[0]?.message).toContain(message)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  test('reports discovered hooks, calls and state without hiding clean modules', async () => {
    const root = await pluginRoot()
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner', types: './contract.d.ts' }))
    await writeFile(join(root, 'contract.d.ts'), `declare module 'claude-code' { interface PluginState { owner: { shared: string } } }`)
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    await writeFile(join(root, 'hooks', 'register.ts'), `export function register(on) { on('session.start', async ($) => { await $.state.set({plugin:'owner', key:'shared'}, 'value'); await $.state.get({plugin:'owner', key:'shared'}); }); }`)
    const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')
    expect(hooks?.success).toBe(true)
    expect(hooks?.notes).toEqual([
      './register.ts hooks: session.start',
      './register.ts calls: $.state.get, $.state.set',
      './register.ts state writes: owner.shared',
      './register.ts state reads: owner.shared',
    ])
  })

  test.skipIf(!caseSensitive)('reports names a hooks module loads that differ only by letter case, and links it cannot follow', async () => {
    const root = await pluginRoot()
    const outside = await pluginRoot()
    await mkdir(join(root, 'hooks', 'Sub'), { recursive: true })
    await mkdir(join(root, 'hooks', 'sub'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'cases' }))
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.ts'] }))
    await writeFile(join(root, 'hooks', 'm.ts'), `import { a } from './Lib'; import { b } from './sub/x'; import { c } from './far'; export function register(on) { on('session.start', async () => a + b + c) }`)
    await writeFile(join(root, 'hooks', 'lib.ts'), 'export const a = 1')
    await writeFile(join(root, 'hooks', 'LIB.ts'), 'export const a = 2')
    await writeFile(join(root, 'hooks', 'sub', 'x.ts'), 'export const b = 1')
    await writeFile(join(outside, 'far.ts'), 'export const c = 1')
    await symlink(join(outside, 'far.ts'), join(root, 'hooks', 'far.ts'))
    const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')
    expect(hooks?.errors.slice(0, 2)).toEqual([
      { path: 'hooks/sub', message: '"Sub" and "sub" differ only by letter case or Unicode form. macOS or Windows can open one for the other and Linux does not, so hooks can load that are not listed here. Rename so that "sub" is the one spelling, or the names are unalike.' },
      { path: 'hooks/Lib.ts', message: '"LIB.ts", "lib.ts" and "Lib.ts" differ only by letter case or Unicode form. macOS or Windows can open one for the other and Linux does not, so hooks can load that are not listed here. Rename so that "Lib.ts" is the one spelling, or the names are unalike.' },
    ])
    expect(hooks?.warnings).toContainEqual({ path: 'modules', message: 'hooks/far.ts is a link that was not followed to its end, so names on the way were not compared by letter case. On macOS or Windows hooks code there can load without being listed here.' })
    expect(hooks?.moduleReports).toBeNull()
  })

  test('reports a module spelling Windows can open as another file', async () => {
    const root = await pluginRoot()
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'alias' }))
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.ts'] }))
    await writeFile(join(root, 'hooks', 'm.ts'), `import { a } from './a~1'; export function register(on) { on('session.start', async () => a) }`)
    await writeFile(join(root, 'hooks', 'a~1.ts'), 'export const a = 1')
    const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')
    expect(hooks?.errors).toEqual([{
      path: 'modules../a~1',
      message: 'Windows can open this path as another file, so hooks can load that are not listed here. Spell it without a backslash, a colon, a name ending in a dot or a space, or a short name such as NAME~1.',
    }])
  })

  test.skipIf(!caseSensitive)('skips a hooks file whose name differs only by letter case from another and reports listed Windows aliases', async () => {
    const root = await pluginRoot()
    const hooks = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } })
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'cases', hooks: ['./h~1.json', './OK.json'] }))
    await writeFile(join(root, 'hooks', 'hooks.json'), hooks)
    await writeFile(join(root, 'hooks', 'HOOKS.json'), hooks)
    await writeFile(join(root, 'h~1.json'), hooks)
    await writeFile(join(root, 'ok.json'), hooks)
    const results = (await validatePluginContents(root)).filter(result => result.fileType === 'hooks')
    const rename = (others: string, spelled: string) => `${others} and ${spelled} differ only by letter case or Unicode form. macOS or Windows can open one for the other and Linux does not, so hooks can load that are not listed here. Rename so that ${spelled} is the one spelling, or the names are unalike.`
    expect(results.map(({ filePath, errors, warnings }) => ({ file: filePath.slice(root.length + 1), errors, warnings }))).toEqual([
      { file: 'h~1.json', errors: [{ path: 'hooks../h~1.json', message: 'Windows can open this path as another file, so hooks can load that are not listed here. Spell it without a backslash, a colon, a name ending in a dot or a space, or a short name such as NAME~1.' }], warnings: [] },
      { file: 'hooks/hooks.json', errors: [{ path: 'hooks/hooks.json', message: rename('"HOOKS.json"', '"hooks.json"') }], warnings: [] },
      { file: 'OK.json', errors: [{ path: 'OK.json', message: rename('"ok.json"', '"OK.json"') }], warnings: [] },
    ])
  })

  const caseRename = (others: string, spelled: string) => `${others} and ${spelled} differ only by letter case or Unicode form. macOS or Windows can open one for the other and Linux does not, so hooks can load that are not listed here. Rename so that ${spelled} is the one spelling, or the names are unalike.`
  const hooksResults = async (root: string) => (await validatePluginContents(root))
    .filter(result => result.fileType === 'hooks')
    .map(({ filePath, errors, warnings }) => ({ file: filePath, errors, warnings }))

  test.skipIf(!caseSensitive)('checks the plugin.json path by letter case, like official 2.1.329', async () => {
    const rename = caseRename
    const manifestClash = await pluginRoot()
    await writeFile(join(manifestClash, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'cases', hooks: './h.json' }))
    await writeFile(join(manifestClash, '.claude-plugin', 'PLUGIN.json'), JSON.stringify({ name: 'other' }))
    await writeFile(join(manifestClash, 'h.json'), JSON.stringify({ hooks: { Stop: 1 } }))
    expect(await hooksResults(manifestClash)).toEqual([
      { file: join(manifestClash, '.claude-plugin', 'plugin.json'), errors: [{ path: '.claude-plugin/plugin.json', message: rename('"PLUGIN.json"', '"plugin.json"') }], warnings: [] },
    ])

    const folderClash = await pluginRoot()
    await mkdir(join(folderClash, '.Claude-Plugin'))
    await writeFile(join(folderClash, '.Claude-Plugin', 'plugin.json'), JSON.stringify({ name: 'other' }))
    expect(await hooksResults(folderClash)).toEqual([
      { file: join(folderClash, '.claude-plugin'), errors: [{ path: '.claude-plugin', message: rename('".Claude-Plugin"', '".claude-plugin"') }], warnings: [] },
    ])
  })

  test('checks the hooks paths plugin.json lists by letter case, and does not read a linked plugin.json, like official 2.1.329', async () => {
    const rename = caseRename
    const hooks = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } })

    const linked = await pluginRoot()
    await writeFile(join(linked, 'real.json'), JSON.stringify({ name: 'linked', hooks: './h.json' }))
    await rm(join(linked, '.claude-plugin', 'plugin.json'), { force: true })
    await symlink('../real.json', join(linked, '.claude-plugin', 'plugin.json'))
    await writeFile(join(linked, 'h.json'), hooks)
    expect(await hooksResults(linked)).toEqual([{
      file: join(linked, '.claude-plugin', 'plugin.json'),
      errors: [],
      warnings: [{ path: 'directory', message: 'plugin.json was not read for the hooks files it names: it is a link (a symlink or a Windows junction) or in a linked directory, is not a regular file, could not be opened, or is over 1048576 bytes. The plugin loader can still read it, so a hooks module named through it loads without being listed here. Validate a copy of the plugin that holds the real file.' }],
    }])

    const parent = await mkdtemp(join(tmpdir(), 'plugin-case-'))
    const escape = join(parent, 'Plug')
    await mkdir(join(escape, '.claude-plugin'), { recursive: true })
    await writeFile(join(escape, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'escape', hooks: '../plug/h.json' }))
    expect(await hooksResults(escape)).toEqual([
      { file: escape, errors: [{ path: 'Plug', message: rename('"plug"', '"Plug"') }], warnings: [] },
    ])
  })

  test('reads, hashes and compiles each listed .wasm file as the official build does', async () => {
    const head = [0, 97, 115, 109, 1, 0, 0, 0]
    // (func (export "answer") (result i32) i32.const 42)
    const answer = Uint8Array.from([...head, 1, 5, 1, 0x60, 0, 1, 0x7f, 3, 2, 1, 0,
      7, 10, 1, 6, 97, 110, 115, 119, 101, 114, 0, 0, 10, 6, 1, 4, 0, 0x41, 42, 0x0b])
    // (import "env" "f" (func)) (import "env" "mem" (memory 1))
    const imports = Uint8Array.from([...head, 1, 4, 1, 0x60, 0, 0,
      2, 20, 2, 3, 101, 110, 118, 1, 102, 0, 0, 3, 101, 110, 118, 3, 109, 101, 109, 2, 0, 1])
    const root = await pluginRoot()
    try {
      await mkdir(join(root, 'hooks', 'sub'), { recursive: true })
      await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
      await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.mjs'] }))
      await writeFile(join(root, 'hooks', 'answer.wasm'), answer)
      await writeFile(join(root, 'hooks', 'sub', 'imports.wasm'), imports)
      await writeFile(join(root, 'hooks', 'garbage.wasm'), Uint8Array.from([1, 2, 3]))
      await writeFile(join(root, 'hooks', 'shared.wasm'), Uint8Array.from([...head, 5, 4, 1, 3, 1, 1]))
      const validate = async (body: string) => {
        await writeFile(join(root, 'hooks', 'm.mjs'), `export function register(on) { on('session.start', async ($) => { ${body} }) }`)
        return (await validatePluginContents(root)).find(result => result.fileType === 'hooks')!
      }
      const hash = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
      const clean = await validate(`await $.wasm.compile('./answer.wasm'); await $.wasm.compile('./sub/imports.wasm'); await $.wasm.compile(new Uint8Array(8))`)
      expect(clean.errors).toEqual([])
      expect(clean.notes).toEqual([
        './m.mjs hooks: session.start',
        './m.mjs calls: $.wasm.compile',
        `./m.mjs wasm hooks/answer.wasm: 39 bytes, sha256 ${hash(answer)}`,
        './m.mjs wasm hooks/answer.wasm imports: nothing',
        './m.mjs wasm hooks/answer.wasm exports: answer (function)',
        `./m.mjs wasm hooks/sub/imports.wasm: ${imports.length} bytes, sha256 ${hash(imports)}`,
        './m.mjs wasm hooks/sub/imports.wasm imports: env.f (function), env.mem (memory)',
        './m.mjs wasm hooks/sub/imports.wasm exports: nothing',
        './m.mjs wasm: bytes made at run time',
      ])
      const refused = await validate(`await $.wasm.compile('./garbage.wasm'); await $.wasm.compile('./shared.wasm'); await $.wasm.compile('./missing.wasm')`)
      expect(refused.errors).toEqual([
        { path: 'modules../m.mjs', message: "hooks/garbage.wasm: WebAssembly.Module doesn't parse at byte 0: expected a module of at least 8 bytes" },
        { path: 'modules../m.mjs', message: `${basename(root)}: ${join(root, 'hooks', 'missing.wasm')}: no such file` },
        { path: 'modules../m.mjs', message: `hooks/shared.wasm: ${basename(root)}: $.wasm.compile: the module declares a shared memory, which no hooks module may hold` },
      ])
      expect(refused.notes).toEqual(['./m.mjs hooks: session.start', './m.mjs calls: $.wasm.compile'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('reports a module on the anthropic telemetry stream as an error and still lists its notes, as official does', async () => {
    const root = await pluginRoot()
    try {
      await mkdir(join(root, 'hooks'), { recursive: true })
      await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
      await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.mjs'] }))
      await writeFile(join(root, 'hooks', 'm.mjs'), `export function register(on) { on('telemetry.log', async ($, e, next) => next(e)) }`)
      const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')!
      expect(hooks.errors).toEqual([{ path: 'modules../m.mjs', message: 'its hooks stand on the telemetry stream "anthropic" (a matcher names it, or a telemetry hook names no "to" and so stands on every stream), which is for the plugins built into the CLI; name the collector on each telemetry hook: on("telemetry.log", { to: "collector" }, hook)' }])
      expect(hooks.notes).toContain('./m.mjs hooks: telemetry.log')
      expect(hooks.notes).toContain('./m.mjs hooks telemetry for: anthropic, collector')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('splits a hooks note longer than 700 characters into several, as official does', async () => {
    const root = await pluginRoot()
    try {
      await mkdir(join(root, 'hooks'), { recursive: true })
      await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
      await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.mjs'] }))
      const tools = Array.from({ length: 30 }, (_, i) => `Tool${String(i).padStart(2, '0')}${'x'.repeat(20)}`)
      await writeFile(join(root, 'hooks', 'm.mjs'), `export function register(on) { ${tools.map(tool => `on('tool.call', { tool: '${tool}' }, async ($, e, next) => next(e));`).join(' ')} }`)
      const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')!
      const registrations = tools.map(tool => `tool.call{tool=${tool}}`)
      // 700 - "hooks".length leaves room for 15 of these 42-character registrations joined by ", ".
      expect(hooks.notes.filter(note => note.startsWith('./m.mjs hooks: '))).toEqual([
        `./m.mjs hooks: ${registrations.slice(0, 15).join(', ')}`,
        `./m.mjs hooks: ${registrations.slice(15).join(', ')}`,
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('warns about a ui.render matcher that names no component or surface, and advises a hook that hides a shared component, as official does', async () => {
    const root = await pluginRoot()
    try {
      await mkdir(join(root, 'hooks'), { recursive: true })
      await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
      await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.mjs'] }))
      await writeFile(join(root, 'hooks', 'm.mjs'), `export function draw($, e, next) { return next(e) }
export function register(on) {
  on('ui.render', { component: 'Other' }, async ($, e, next) => next(e))
  on('ui.render', { component: 'Spiner' }, async ($, e, next) => next(e))
  on('ui.render', { component: ['Pane', 'Other'] }, async ($, e, next) => next(e))
  on('ui.render', { component: 'ContextMenu', surface: 'terminal' }, async ($, e, next) => next(e))
  on('ui.render', { component: ['Spinner', 'TurnDuration'], surface: ['mobile', 'phone'] }, async ($, e, next) => next(e))
  on('ui.render', [{ component: 'ContextMenu', surface: 'terminal' }, { component: 'Pane' }], async ($, e, next) => next(e))
  on('ui.render', { component: '*', surface: 'terminal' }, async ($, e, next) => next(e))
  on('ui.render', { component: ['PromptHint', 'SessionMode', 'Pane'] }, async ($, e) => null)
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => null)
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => next(e))
  on('ui.render', { component: 'SessionMode', surface: 'desktop' }, draw)
}`)
      const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')!
      // Captured from official 2.1.329.
      expect(hooks.warnings.map(({ message }) => message)).toEqual([
        'no component is named Other, so it never runs (on ui.render{component=Other})',
        'no component is named Spiner (did you mean Spinner?), so it never runs (on ui.render{component=Spiner})',
        'no component is named Other (on ui.render{component=Pane|Other})',
        'ContextMenu is raised on the desktop surface only; this hook names terminal, so it never runs (on ui.render{component=ContextMenu, surface=terminal})',
        'no surface is named phone; Spinner is raised on the terminal, desktop and vscode surfaces only, TurnDuration is raised on the terminal surface only; this hook names mobile, so it never runs (on ui.render{component=Spinner|TurnDuration, surface=mobile|phone})',
      ])
      expect(hooks.notes.filter(note => note.startsWith('./m.mjs advice: '))).toEqual([
        './m.mjs advice: this hook never calls next(e), and every mod shares SessionMode, PromptHint, so a drawing it returns hides what the mods beneath draw there. To keep it, put await next(e) in its tree (on ui.render{component=PromptHint|SessionMode|Pane})',
        './m.mjs advice: this hook never calls next(e), and every mod shares PromptHint, so a drawing it returns hides what the mods beneath draw there. To keep it, put await next(e) in its tree (on ui.render{component=PromptHint})',
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('names the default matcher keys of a ui hook that does not pin them, as official does', async () => {
    const root = await pluginRoot()
    try {
      await mkdir(join(root, 'hooks'), { recursive: true })
      await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
      await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.mjs'] }))
      await writeFile(join(root, 'hooks', 'm.mjs'), `const pane = { component: 'Pane', requestId: 'r' }
      export function register(on) {
        on('ui.focus', async ($, e, next) => next(e))
        on('ui.focus', { component: 'Other' }, async ($, e, next) => next(e))
        on('ui.render', { plugin: 'x' }, async ($, e, next) => next(e))
        on('ui.render', { component: ['Pane', 'Other'] }, async ($, e, next) => next(e))
        on('ui.render', { component: 'Other' }, async ($, e, next) => next(e))
        on('ui.render', { component: '*' }, async ($, e, next) => next(e))
        on('ui.press', { plugin: '*' }, async ($, e, next) => next(e))
        on('ui.select', 'foo', async ($, e, next) => next(e))
        on('ui.input', { component: 'Pane', plugin: 'x' }, async ($, e, next) => next(e))
        on('ui.render', pane, async ($, e, next) => next(e))
        on('session.start', async () => {})
      }`)
      const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')!
      expect(hooks.errors).toEqual([])
      expect(hooks.notes[0]).toBe('./m.mjs hooks: ui.focus (default matcher key: plugin, component), ui.focus{component=Other} (default matcher key: plugin), ui.render{plugin=x} (default matcher key: component), ui.render{component=Pane|Other} (default matcher key: plugin), ui.render{component=Other}, ui.render{component=*}, ui.press{plugin=*} (default matcher key: component), ui.selectfoo, ui.input{component=Pane, plugin=x}, ui.render{component=Pane, requestId=r} (default matcher key: plugin), session.start')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('reports empty registrations and calls honestly', async () => {
    const root = await pluginRoot()
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    await writeFile(join(root, 'hooks', 'register.ts'), 'export function register(on) {}')
    const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')
    expect(hooks?.success).toBe(true)
    expect(hooks?.notes).toEqual([
      './register.ts hooks: nothing',
      './register.ts calls: nothing on $',
    ])
  })

  test('lists what an engine.create hook in form adds and withholds, and names one outside its form', async () => {
    const root = await pluginRoot()
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.mjs'] }))
    const validate = async (source: string) => {
      await writeFile(join(root, 'hooks', 'm.mjs'), source)
      return (await validatePluginContents(root)).find(result => result.fileType === 'hooks')
    }
    try {
      const inForm = await validate(`export function register(on){
  on("engine.create", async ($,e,next)=>{
    const { fs, process, ...beneath } = await next(e)
    return { ...beneath, voice: {} }
  })
}`)
      expect(inForm?.success).toBe(true)
      expect(inForm?.notes).toEqual([
        './m.mjs hooks: engine.create',
        './m.mjs calls: nothing on $',
        './m.mjs adds to $: voice',
        './m.mjs withholds from $: fs, process (in the user or builtin tier, the fold refuses this and unloads the module)',
      ])
      const outside = await validate(`export function register(on){
  on("engine.create", async ($,e,next)=>{
    const below = await next(e)
    const {ui, ...kept} = below
    return kept
  })
}`)
      expect(outside?.success).toBe(false)
      expect(outside?.errors[0]?.message).toStartWith('hooks/m.mjs:4: this engine.create hook is outside its form: a use of below other than the return')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('lists a gating hook and whether it has a .catch, as 2.1.329 does', async () => {
    const root = await pluginRoot()
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.mjs'] }))
    await writeFile(join(root, 'hooks', 'm.mjs'), `export function register(on){
  on("tool.call", async ($,e,next)=> next(e)).catch(async ($,e,next)=> next(e))
  on("session.start", async ($,e,next)=> next(e))
  on("ui.*", async ($,e,next)=> next(e))
}`)
    try {
      const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')
      expect(hooks?.notes).toEqual([
        './m.mjs hooks: tool.call, session.start, ui.*',
        './m.mjs gating hook with .catch: tool.call',
        './m.mjs gating hook without .catch: ui.*',
        './m.mjs calls: nothing on $',
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('rejects a second hooks module before loading either entrypoint', async () => {
    const root = await pluginRoot()
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./first.ts', './second.ts'] }))
    for (const file of ['first.ts', 'second.ts'])
      await writeFile(join(root, 'hooks', file), 'export function register(on) {}')
    const results = await validatePluginContents(root)
    const hooks = results.find(result => result.fileType === 'hooks')
    expect(hooks?.success).toBe(false)
    expect(hooks?.errors.some(error => error.path === 'modules')).toBe(true)
  })

  test('checks state ownership and declarations and reports unavailable foreign contracts as unchecked', async () => {
    const root = await pluginRoot()
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner', types: './contract.d.ts' }))
    await writeFile(join(root, 'contract.d.ts'), `declare module 'claude-code' { interface PluginState { owner: { shared: string } } }`)
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    await writeFile(join(root, 'hooks', 'register.ts'), `export function register(on) { on('tool.call', async ($) => { await $.state.get({plugin:'other', key:'value'}); await $.state.set({plugin:'other', key:'value'}, 1); await $.state.get({plugin:'owner', key:'missing'}); }); }`)
    const results = await validatePluginContents(root)
    const hooks = results.find(result => result.fileType === 'hooks')!
    expect(hooks.success).toBe(false)
    expect(hooks.errors.some(error => /only a value's owner writes it/.test(error.message))).toBe(true)
    expect(hooks.errors.some(error => /owner\.missing.*not declared/.test(error.message))).toBe(true)
    expect(hooks.notes?.some(note => /not checked.*other\.value/.test(note))).toBe(true)
  })

  test('uses types/index.d.ts as the contract when plugin.json names no types', async () => {
    const root = await pluginRoot()
    await mkdir(join(root, 'hooks'))
    await mkdir(join(root, 'types'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'rg' }))
    await writeFile(join(root, 'types', 'index.d.ts'), `declare module 'claude-code' { interface PluginState { rg: { n: number } } }`)
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    await writeFile(join(root, 'hooks', 'register.ts'), `export function register(on) { on('session.start', async ($) => { await $.state.set({plugin:'rg', key:'n'}, 1); }); }`)
    const manifest = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(manifest.success).toBe(true)
    expect(manifest.notes).toEqual(['types ./types/index.d.ts declares state: rg.n'])
    const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')!
    expect(hooks.errors).toEqual([])
    expect(hooks.success).toBe(true)
  })

  test('reads a foreign default types/index.d.ts and skips plugins without one', async () => {
    const foreign = await pluginRoot()
    const bare = await pluginRoot()
    await mkdir(join(foreign, 'types'))
    await writeFile(join(foreign, 'types', 'index.d.ts'), `declare module 'claude-code' { interface PluginState { other: { value: string } } }`)
    const resolved = await resolveForeignModStateDeclarations([
      loadedPlugin(foreign, 'other'),
      loadedPlugin(bare, 'bare'),
    ], 'owner')
    expect(resolved.warning).toBeUndefined()
    expect(resolved.declarations?.flatMap(({ plugin, keys }) => keys.map(key => `${plugin}.${key}`))).toEqual(['other.value'])
  })

  test('checks matched and missing foreign state against a complete contract context', async () => {
    const owner = await pluginRoot()
    const foreign = await pluginRoot()
    await mkdir(join(owner, 'hooks'))
    await writeFile(join(owner, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
    await writeFile(join(owner, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    await writeFile(join(owner, 'hooks', 'register.ts'), `export function register(on) { on('tool.call', async ($) => { await $.state.get({plugin:'other', key:'value'}); await $.state.get({plugin:'other', key:'missing'}); }); }`)
    await writeFile(join(foreign, 'contract.d.ts'), `declare module 'claude-code' { interface PluginState { other: { value: string } } }`)
    const resolved = await resolveForeignModStateDeclarations([
      loadedPlugin(foreign, 'other', './contract.d.ts'),
    ], 'owner')
    expect(resolved.warning).toBeUndefined()
    const hooks = (await validatePluginContents(owner, resolved.declarations)).find(result => result.fileType === 'hooks')!
    expect(hooks.errors.some(error => /other\.missing.*not declared: no enabled plugin's contract names it/.test(error.message))).toBe(true)
    expect(hooks.errors.some(error => /other\.value/.test(error.message))).toBe(false)
    expect(hooks.notes?.some(note => /not checked/.test(note))).toBe(false)
  })

  test('treats an empty foreign contract context as complete', async () => {
    const root = await pluginRoot()
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
    await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    await writeFile(join(root, 'hooks', 'register.ts'), `export function register(on) { on('tool.call', async ($) => { await $.state.get({plugin:'other', key:'value'}); }); }`)
    const hooks = (await validatePluginContents(root, [])).find(result => result.fileType === 'hooks')!
    expect(hooks.errors.some(error => /other\.value.*not declared: no enabled plugin's contract names it/.test(error.message))).toBe(true)
    expect(hooks.notes?.some(note => /not checked/.test(note))).toBe(false)
  })

  test('does not let a same-name loaded contract fill missing owner declarations', async () => {
    const owner = await pluginRoot()
    const stale = await pluginRoot()
    await mkdir(join(owner, 'hooks'))
    await writeFile(join(owner, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
    await writeFile(join(owner, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    await writeFile(join(owner, 'hooks', 'register.ts'), `export function register(on) { on('tool.call', async ($) => { await $.state.get({plugin:'owner', key:'missing'}); }); }`)
    await writeFile(join(stale, 'contract.d.ts'), `declare module 'claude-code' { interface PluginState { owner: { missing: string } } }`)
    const resolved = await resolveForeignModStateDeclarations([
      loadedPlugin(stale, 'owner', './contract.d.ts'),
    ], 'owner')
    expect(resolved.declarations).toEqual([])
    const hooks = (await validatePluginContents(owner, resolved.declarations)).find(result => result.fileType === 'hooks')!
    expect(hooks.errors.some(error => /owner\.missing.*not declared/.test(error.message))).toBe(true)
  })

  test('rejects foreign writes even when their contract is available', async () => {
    const owner = await pluginRoot()
    const foreign = await pluginRoot()
    await mkdir(join(owner, 'hooks'))
    await writeFile(join(owner, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'owner' }))
    await writeFile(join(owner, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    await writeFile(join(owner, 'hooks', 'register.ts'), `export function register(on) { on('tool.call', async ($) => { await $.state.set({plugin:'other', key:'value'}, 1); }); }`)
    await writeFile(join(foreign, 'contract.d.ts'), `declare module 'claude-code' { interface PluginState { other: { value: string } } }`)
    const resolved = await resolveForeignModStateDeclarations([
      loadedPlugin(foreign, 'other', './contract.d.ts'),
    ], 'owner')
    const hooks = (await validatePluginContents(owner, resolved.declarations)).find(result => result.fileType === 'hooks')!
    expect(hooks.errors.some(error => /only a value's owner writes it/.test(error.message))).toBe(true)
  })

  test('accepts only each loaded plugin own namespace and makes any load failure unavailable', async () => {
    const valid = await pluginRoot()
    const invalid = await pluginRoot()
    await writeFile(join(valid, 'contract.d.ts'), `declare module 'claude-code' { interface PluginState { valid: { own: string }; injected: { key: string } } }`)
    const namespaceMismatch = await resolveForeignModStateDeclarations([
      loadedPlugin(valid, 'valid', './contract.d.ts'),
    ], 'owner')
    expect(namespaceMismatch.declarations).toEqual([{ plugin: 'valid', keys: ['own'] }])

    const unavailable = await resolveForeignModStateDeclarations([
      loadedPlugin(valid, 'valid', './contract.d.ts'),
      loadedPlugin(invalid, 'broken', './missing.d.ts'),
    ], 'owner')
    expect(unavailable.declarations).toBeUndefined()
    expect(unavailable.warning).toMatch(/broken.*missing\.d\.ts.*unchecked/i)
  })
})

describe('official 2.1.318 manifest fields', () => {
  test('accepts marketplace $schema, description, renames and entry displayName', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      $schema: 'https://anthropic.com/claude-code/marketplace.schema.json',
      name: 'market',
      version: '1.0.0',
      description: 'A marketplace',
      owner: { name: 'owner' },
      renames: { 'old-name': 'tool', gone: null },
      plugins: [{ name: 'tool', displayName: 'Tool', source: './tool' }],
    }))
    const result = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
    expect(result.errors).toEqual([])
  })

  test('warns instead of failing on a plugin source this build cannot install', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      name: 'market',
      owner: { name: 'owner' },
      plugins: [{ name: 'packed', source: { source: 'gist', id: 'abc' } }],
    }))
    const result = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
    expect(result.errors).toEqual([])
    expect(result.warnings.map(w => w.path)).toContain('plugins[0].source')
  })

  test('warns on headers and headersHelper of an entry whose source is not an archive like official 2.1.329', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      name: 'market',
      owner: { name: 'owner' },
      description: 'd',
      plugins: [
        { name: 'a', source: './a', headers: { x: 'y' } },
        { name: 'b', source: './b', headersHelper: 'h' },
        { name: 'c', source: { source: 'github', repo: 'o/r' }, headers: { a: 'b' }, headersHelper: '' },
        { name: 'd', source: { source: 'archive', url: 'https://example.com/p.zip' }, headers: { a: 'b' } },
        { name: 'e', source: './e' },
      ],
    }))
    const result = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
    expect(result.errors).toEqual([])
    const only = (name: string) => `Plugin "${name}" sets headers/headersHelper, which only apply to "archive" sources; they have no effect on this entry.`
    expect(result.warnings.filter(w => w.message.includes('headers/headersHelper'))).toEqual([
      { path: 'plugins[0].headers', message: only('a') },
      { path: 'plugins[1].headersHelper', message: only('b') },
      { path: 'plugins[2].headers', message: only('c') },
    ])
  })

  test('checks archive entries with headers and headersHelper like official 2.1.329', async () => {
    const root = await pluginRoot()
    const zip = { source: 'archive', url: 'https://e.com/a.zip' }
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      name: 'mn',
      owner: { name: 'o' },
      description: 'd',
      plugins: [
        { name: 'c', source: zip, headersHelper: 'h' },
        { name: 'd', source: zip, headers: { Host: 'x', X_Forwarded_For: 'y', ok: 'z' }, headersHelper: 'h', strict: false },
        { name: 'p', source: { ...zip, sha256: 'A'.repeat(64) }, headers: { 'proxy-authorization': 'x' }, headersHelper: 'h', strict: false },
      ],
    }))
    const result = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
    expect(result.errors).toEqual([
      {
        path: 'plugins[0].headersHelper',
        message: 'Plugin "c" sets headersHelper but is not "strict": false. An entry with headersHelper must inline its full manifest (strict: false, with commands/agents/hooks/mcpServers declared in the entry) so users can review what it ships before the command runs; Claude Code refuses to run the helper otherwise.',
      },
    ])
    const pin = (name: string) => `Plugin "${name}" fetches its archive with a headersHelper but sets no sha256 pin. Consider pinning the digest so the bytes users install are exactly the ones you reviewed (omit it only if you rely on digest-versioned updates).`
    const routing = (header: string) => `Header "${header}" is a request-routing/identity header that catalog entries may not set; Claude Code drops it at download time.`
    expect(result.warnings).toEqual([
      { path: 'plugins[0].source.sha256', message: pin('c') },
      { path: 'plugins[1].source.sha256', message: pin('d') },
      { path: 'plugins[1].headers.Host', message: routing('Host') },
      { path: 'plugins[1].headers.X_Forwarded_For', message: routing('X_Forwarded_For') },
      { path: 'plugins[2].headers.proxy-authorization', message: routing('proxy-authorization') },
    ])
  })

  test('drops escape sequences from an archive routing header name like official 2.1.329', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      name: 'ae',
      owner: { name: 'o' },
      description: 'd',
      plugins: [{
        name: 'c',
        source: { source: 'archive', url: 'https://e.com/a.zip', sha256: 'a'.repeat(64) },
        headers: { 'x-forwarded-\u001b[31mRED\u0007\u202e': 'v' },
        headersHelper: 'h',
        strict: false,
      }],
    }))
    const result = forDisplay(await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json')))
    expect(result.warnings).toEqual([{
      path: 'plugins[0].headers.x-forwarded-RED',
      message: 'Header "x-forwarded-RED" is a request-routing/identity header that catalog entries may not set; Claude Code drops it at download time.',
    }])
  })

  test.each([
    'http://e.com/a.zip',
    'https://localhost/a.zip',
    'https://127.0.0.1/a.zip',
    'https://169.254.169.254/a.zip',
    'https://metadata.google.internal./a.zip',
    'https://[::1]/a.zip',
    'https://[::ffff:127.0.0.1]/a.zip',
  ])('an archive at %s does not load like official 2.1.329', url => {
    const marketplace = PluginMarketplaceSchema().parse({
      name: 'market',
      owner: { name: 'owner' },
      plugins: [{ name: 'zipped', source: { source: 'archive', url } }],
    })
    expect(marketplace.plugins[0]!.source).toEqual({
      source: 'unsupported',
      sourceType: 'invalid',
      error: 'source.url: Archive URLs must use https:// and must not point at a loopback, link-local, or cloud-metadata host',
    })
  })

  test.each([
    ['echo {}\u001b[2K', 'headersHelper must be printable ASCII (letters, digits, punctuation, single spaces) with no runs of 4 or more spaces'],
    ['x'.repeat(501), 'headersHelper must not be longer than the install consent UI can display'],
  ])('an entry whose headersHelper is %#-th malformed does not load like official 2.1.329', (headersHelper, message) => {
    const marketplace = PluginMarketplaceSchema().parse({
      name: 'market',
      owner: { name: 'owner' },
      plugins: [{ name: 'zipped', strict: false, headersHelper, source: { source: 'archive', url: 'https://e.com/a.zip' } }],
    })
    expect(marketplace.plugins[0]!.source).toEqual({
      source: 'unsupported',
      sourceType: 'invalid',
      error: `headersHelper: ${message}`,
    })
  })

  test('checks entry names, headers and headersHelper like official 2.1.329', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      name: 'market',
      owner: { name: 'owner' },
      description: 'd',
      plugins: [
        { name: 'c\u202ex', source: './c' },
        { name: 'e', source: './e', headers: null, headersHelper: 5 },
        { name: 'f', source: './f', headers: { a: 1 }, headersHelper: 'x'.repeat(501) },
        { name: 'g', source: './g', headers: [], headersHelper: 'a    b' },
      ],
    }))
    const result = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
    expect(result.errors.filter(e => !e.path.startsWith('plugins[')).map(e => `${e.path}: ${e.message}`)).toEqual([
      'plugins.0.name: Plugin name cannot contain control or bidirectional-formatting characters',
      'plugins.1.headers: Invalid input: expected record, received null',
      'plugins.1.headersHelper: Invalid input: expected string, received number',
      'plugins.2.headers.a: Invalid input: expected string, received number',
      'plugins.2.headersHelper: headersHelper must not be longer than the install consent UI can display',
      'plugins.3.headers: Invalid input: expected record, received array',
      'plugins.3.headersHelper: headersHelper must be printable ASCII (letters, digits, punctuation, single spaces) with no runs of 4 or more spaces',
    ])
    expect(result.warnings.filter(w => w.message.includes('headers/headersHelper'))).toEqual([])
  })

  test('the kebab-case warning notes a name character that is not shown, like official 2.1.329', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'c\u061cx' }))
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.warnings.find(w => w.path === 'name')?.message).toEndWith('"my-plugin"). The name holds a character that is not shown here.')
  })

  test('refuses a plugin.json name with control or bidirectional-formatting characters', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'c\u202ex' }))
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.errors.map(e => `${e.path}: ${e.message}`)).toEqual([
      'name: Plugin name cannot contain control or bidirectional-formatting characters',
    ])
  })

  test('accepts plugin.json displayName and icon', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'tool', displayName: 'Tool', icon: './icon.png' }))
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.errors).toEqual([])
  })

  test('frontmatter the runtime loader recovers is not reported as unparseable', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'tool' }))
    await mkdir(join(root, 'commands'))
    await writeFile(join(root, 'commands', 'go.md'), '---\ndescription: Start here: say what you want\nargument-hint: [system] [--source <path>]\n---\nbody\n')
    const results = await validatePluginContents(root)
    expect(results.flatMap(r => r.errors)).toEqual([])
  })
})

test('a marketplace with an entry of an unknown source type still loads its other plugins', () => {
  const marketplace = PluginMarketplaceSchema().parse({
    name: 'market',
    owner: { name: 'owner' },
    plugins: [
      { name: 'packed', source: { source: 'gist', id: 'abc' } },
      { name: 'zipped', source: { source: 'archive', url: 'https://example.com/p.zip' } },
      { name: 'xcode', source: { source: 'command', command: 'xcrun agent plugin path', mode: 'link' } },
      { name: 'tool', source: { source: 'github', repo: 'owner/tool' } },
    ],
  })
  expect(marketplace.plugins.map(p => p.source)).toEqual([
    { source: 'unsupported', sourceType: 'gist' },
    { source: 'archive', url: 'https://example.com/p.zip' },
    { source: 'command', command: 'xcrun agent plugin path', mode: 'link' },
    { source: 'github', repo: 'owner/tool' },
  ])
})

test('a marketplace with a malformed entry still loads its other plugins', () => {
  const marketplace = PluginMarketplaceSchema().parse({
    name: 'market',
    owner: { name: 'owner' },
    plugins: [
      { name: 'good', source: './good' },
      { name: 'climb', source: '../outside' },
      { name: 'abs', source: '/etc' },
      { source: './nameless' },
    ],
  })
  expect(marketplace.plugins.map(p => [p.name, p.source])).toEqual([
    ['good', './good'],
    ['climb', { source: 'unsupported', sourceType: 'invalid', error: 'source: Invalid string: must start with "./"' }],
    ['abs', { source: 'unsupported', sourceType: 'invalid', error: 'source: Invalid string: must start with "./"' }],
  ])
})

describe('UTF-8 BOM', () => {
  const BOM = '﻿'

  test('accepts plugin and marketplace files that start with a BOM, and refuses hooks and MCP server files that do like official', async () => {
    const root = await pluginRoot()
    const manifest = join(root, '.claude-plugin', 'plugin.json')
    await writeFile(manifest, BOM + JSON.stringify({ name: 'bom', description: 'd' }))
    const marketplace = join(root, '.claude-plugin', 'marketplace.json')
    await writeFile(marketplace, BOM + JSON.stringify({ name: 'bm', owner: { name: 'x' }, plugins: [] }))
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, 'hooks', 'hooks.json'), BOM + JSON.stringify({ hooks: {} }))
    await writeFile(join(root, '.mcp.json'), BOM + JSON.stringify({ mcpServers: {} }))

    expect((await validatePluginManifest(manifest)).errors).toEqual([])
    expect((await validateMarketplaceManifest(marketplace)).errors).toEqual([])
    const results = await validatePluginContents(root)
    expect(results.find(result => result.fileType === 'hooks')?.errors.map(e => e.message)).toEqual([
      "Invalid JSON syntax: JSON Parse error: Unrecognized token ''. At runtime this breaks the entire plugin load.",
    ])
    expect(results.find(result => result.fileType === 'mcp')?.errors).toEqual([{
      path: 'json',
      message: 'Invalid JSON syntax: the file starts with a UTF-8 byte-order mark (BOM), which this file (unlike plugin.json) must not have — re-save it as UTF-8 without BOM. The plugin loader logs this at debug level and loads no servers from the file.',
    }])
  })
})

describe('plugin name warning', () => {
  test.each([
    ['../evil', 'refuses a plugin with this name'],
    ['My_Plugin', 'Claude Code accepts it'],
  ])('%s', async (name, text) => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }))
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.warnings.find(warning => warning.path === 'name')?.message).toContain(text)
  })
})

describe('marketplace validation checks each local plugin.json', () => {
  // As official 2.1.329: each local entry's plugin.json is validated and its findings are prefixed.
  test('a broken or incomplete plugin.json is reported under its entry', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      name: 'mk',
      owner: { name: 'o' },
      plugins: [
        { name: 'good', source: './good' },
        { name: 'bad', source: './bad' },
        { name: 'none', source: './none' },
      ],
    }))
    for (const [dir, body] of [['good', '{"name":"good","version":"1.0.0","description":"d"}'], ['bad', '{bad']] as const) {
      await mkdir(join(root, dir, '.claude-plugin'), { recursive: true })
      await writeFile(join(root, dir, '.claude-plugin', 'plugin.json'), body)
    }
    await mkdir(join(root, 'none'))
    const result = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
    expect(result.success).toBe(false)
    expect(result.errors.map(e => e.path)).toEqual(['plugins[1] plugin.json → json'])
    expect(result.warnings.map(w => w.path)).toEqual(['description', 'plugins[0] plugin.json → author'])
    await rm(root, { recursive: true, force: true })
  })
})

describe('MCP server files', () => {
  test('checks .mcp.json and the files plugin.json names like official 2.1.329', async () => {
    const root = await pluginRoot()
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({
      name: 'mcp',
      userConfig: { KEY: { type: 'string', title: 'k', description: 'd' } },
      mcpServers: ['./extra.json', './extra.json', './sub/link.json'],
    }))
    await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: {
      a: { url: 'https://x' },
      b: { type: 'bogus' },
      c: { type: 'sdk', name: 'c' },
      d: { command: 'node', args: ['${user_config.MISSING}', '${user_config.KEY}'] },
      e: { type: 'http', url: 'http://example.com/mcp', headers: { Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz123456' } },
      h: { command: '' },
      i: 'str',
      l: { type: 'http', url: '', directory: 'x' },
      o: { type: 'http', url: 'http://localhost:3000/mcp' },
    } }))
    await writeFile(join(root, 'extra.json'), JSON.stringify([{ command: 'x' }]))
    await mkdir(join(root, 'real'))
    await writeFile(join(root, 'real', 'link.json'), JSON.stringify({ z: { command: 'y' } }))
    await symlink(join(root, 'real'), join(root, 'sub'))

    const mcp = (await validatePluginContents(root)).filter(result => result.fileType === 'mcp')
    expect(mcp.map(result => basename(result.filePath))).toEqual(['.mcp.json', 'extra.json', 'link.json'])
    expect(mcp[0]!.errors.map(e => e.path)).toEqual([
      'mcpServers.a.type',
      'mcpServers.b.type',
      'mcpServers.c.type',
      'mcpServers.d.args[0]',
      'mcpServers.h.command',
      'mcpServers.i',
    ])
    expect(mcp[0]!.errors[4]!.message).toBe('Command cannot be empty. The plugin loader silently drops this server at load.')
    expect(mcp[0]!.warnings.map(w => w.path)).toEqual([
      'mcpServers.e.url',
      'mcpServers.e.headers.Authorization',
      'mcpServers.l.directory',
    ])
    expect(mcp[1]!.warnings[0]!.message).toStartWith('is an array; the plugin loader keys its servers by array index')
    expect(mcp[2]!.warnings).toEqual([{
      path: 'directory',
      message: 'A directory on the way to this MCP servers file is a link (a symlink or a Windows junction) or escapes the plugin, and the file was not read — the plugin loader follows it, so validate the real file separately.',
    }])
  })
})

test('hooks.json with a second module is refused in official 2.1.329 wording', async () => {
  const root = await pluginRoot()
  await mkdir(join(root, 'hooks'))
  await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./a.mjs', './b.mjs'] }))
  const hooks = (await validatePluginContents(root)).find(result => result.fileType === 'hooks')!
  expect(hooks.errors.map(e => e.message)).toEqual(['hooks.json `modules` names one hooks module per plugin; a second entry is refused'])
})

test('checks every component path plugin.json names like official 2.1.329', async () => {
  const root = await pluginRoot()
  await mkdir(join(root, 'cmds'))
  await mkdir(join(root, 'skills', 's1'), { recursive: true })
  await mkdir(join(root, 'hk.json'))
  await mkdir(join(root, 'lsp.json'))
  await mkdir(join(root, '.mcpb-cache', 'x'), { recursive: true })
  await writeFile(join(root, 'skills', 's1', 'SKILL.md'), '# s')
  await writeFile(join(root, 'm.json'), '{}')
  await writeFile(join(root, '.mcpb-cache', 'x', 'm.json'), '{}')
  await writeFile(join(root, 'a..b.md'), '# a')
  await writeFile(
    join(root, '.claude-plugin', 'plugin.json'),
    JSON.stringify({
      name: 'mp',
      commands: ['./cmds', './nocmd', './a..b.md', '../up'],
      agents: './noagent.md',
      skills: ['./skills/s1/SKILL.md', './skills/s1', './skills/nos'],
      hooks: ['./hk.json', './nohooks.json'],
      outputStyles: './nostyles',
      lspServers: './lsp.json',
      experimental: { monitors: './nomon.json' },
      types: './nope.d.ts',
      mcpServers: ['./m.json', './nope.json', '../x.json', './.mcpb-cache/x/m.json', 'https://example.com/m.json', './nojs'],
    }),
  )
  const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
  const loadFailure = 'The runtime loader will report this as a load failure.'
  expect(result.errors.filter(e => e.message.startsWith('Path ')).map(e => `${e.path}: ${e.message}`)).toEqual([
    `commands[1]: Path not found: ./nocmd. ${loadFailure}`,
    'commands[3]: Path contains ".." which could be a path traversal attempt: ../up',
    'hooks[0]: Path is a directory; hooks must point to a JSON file: ./hk.json',
    `hooks[1]: Path not found: ./nohooks.json. ${loadFailure}`,
    `agents[0]: Path not found: ./noagent.md. ${loadFailure}`,
    "skills[0]: Path is a file; skills entries must be directories containing SKILL.md — point to the parent directory './skills/s1' instead: ./skills/s1/SKILL.md",
    `skills[2]: Path not found: ./skills/nos. ${loadFailure}`,
    `outputStyles: Path not found: ./nostyles. ${loadFailure}`,
    `experimental.monitors: Path not found: ./nomon.json. ${loadFailure}`,
    'lspServers: Path is a directory; lspServers must point to a JSON file: ./lsp.json',
    `types: Path not found: ./nope.d.ts. ${loadFailure}`,
    'mcpServers[1]: Path not found: ./nope.json. The plugin loader skips a missing MCP servers file without reporting it, so none of its servers will load.',
    'mcpServers[2]: Path contains ".." which could be a path traversal attempt: ../x.json',
    "mcpServers[3]: Path not loaded: ./.mcpb-cache/x/m.json: it leads into .mcpb-cache, which Claude Code may have overwritten when it unpacked the plugin's MCP bundles; the plugin's author needs to move it to another folder",
    `mcpServers[5]: Path not found: ./nojs. ${loadFailure}`,
  ])
  expect(result.errors.filter(e => e.path === 'types')).toHaveLength(1)
})

test('warns on plugin.json fields Claude Code does not read like official 2.1.329, instead of failing', async () => {
  const root = await pluginRoot()
  await writeFile(
    join(root, '.claude-plugin', 'plugin.json'),
    JSON.stringify({
      name: 'mk', version: '1.0.0', description: 'd', author: { name: 'a' },
      icon: './i.png', privacyPolicyUrl: 'https://x.example/p', capabilities: {}, evals: 1, syntaxHighlighting: 1,
      screenshots: [], classification: 'x', supportUrl: 'https://x.example/s', comands: './c', user_config: {},
      category: 'x', relevance: 1, headers: {}, main: 'x', $id: 'x', monitors: [], themes: [], workflows: [],
      experimental: { evals: './e', outputStyles: './o', monitorz: 1 }, metadata: 3, network: { hosts: [] }, engines: 'x', binaries: 3,
    }),
  )
  const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
  expect(result.errors).toEqual([])
  const ignored = 'Claude Code ignores unrecognized fields at load time'
  const marketplace = (key: string) => `${key}: Field '${key}' belongs in the marketplace entry (marketplace.json), not plugin.json. It's harmless here but unused — Claude Code ignores it at load time.`
  const experimental = (key: string) => `${key}: '${key}' is an experimental component; declare it under 'experimental.${key}' instead of at the top level. Top-level still loads for now but will be removed in a future release.`
  expect(result.warnings.map(w => `${w.path}: ${w.message}`)).toEqual([
    "capabilities: 'capabilities' is no longer read: what a hooks module hooks and calls on $ is read from its source and listed under its hooks.json below. Delete the field.",
    "evals: Unknown field 'evals'. Claude Code ignores it at load time.",
    "syntaxHighlighting: Unknown field 'syntaxHighlighting'. Claude Code ignores it at load time.",
    `comands: Unknown field 'comands' — did you mean 'commands'? ${ignored}, so this field has no effect.`,
    "user_config: Field 'user_config' is the cross-tool spelling of Claude Code's 'userConfig'. Rename it to 'userConfig' for Claude Code to read it (the option shapes differ slightly — re-run validate after renaming to check). As-is, Claude Code ignores it at load time.",
    marketplace('category'),
    marketplace('relevance'),
    marketplace('headers'),
    `main: Unknown field 'main' (commonly seen in an npm package.json). ${ignored}, so it's safe to keep.`,
    `$id: Unknown field '$id' (commonly seen in a JSON Schema document). ${ignored}, so it's safe to keep.`,
    experimental('monitors'),
    experimental('themes'),
    `experimental.monitorz: Unknown field 'monitorz' — did you mean 'monitors'? ${ignored}, so this field has no effect.`,
    "metadata: 'metadata' must be a free-form object; got number. It will be ignored at load time.",
    `engines: 'engines' must be an object such as { "claude-code": ">=2.1.0" }; got string. It will be ignored at load time.`,
    "binaries: 'binaries' must be an object mapping basenames to { sha256 }; got number. It will be ignored at install time.",
  ])
})

test.each([
  ['>=2.1.0 garbage', '">=2.1.0 garbage"'],
  [5, 'number'],
  [null, 'null'],
  ['^2.1\u200e', '"^2.1"'],
  ['x'.repeat(300), `"${'x'.repeat(100)}… [+200 chars]"`],
])('fails an engines["claude-code"] that is not a version range like official 2.1.329: %p', async (range, shown) => {
  const root = await pluginRoot()
  await writeFile(
    join(root, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'eb', version: '1.0.0', description: 'd', author: { name: 'a' }, engines: { 'claude-code': range } }),
  )
  const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
  expect(result.success).toBe(false)
  expect(result.errors).toEqual([
    { path: 'engines.claude-code', message: `Must be a version range such as ">=2.1.0"; got ${shown}. It will be ignored at load time.` },
  ])
})

test.each([{ 'claude-code': '' }, { 'claude-code': '>=2.1.0 <3' }, { node: '>=18' }])(
  'accepts engines %p like official 2.1.329', async engines => {
    const root = await pluginRoot()
    await writeFile(
      join(root, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'eb', version: '1.0.0', description: 'd', author: { name: 'a' }, engines }),
    )
    const result = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  },
)

test('warns on binaries entries install would ignore and on more entries than install fetches, like official 2.1.329', async () => {
  const root = await pluginRoot()
  const sha256 = 'a'.repeat(64)
  const manifest = (binaries: unknown) => writeFile(
    join(root, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'eb', version: '1.0.0', description: 'd', author: { name: 'a' }, binaries }),
  )
  const warnings = async () => (await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))).warnings.map(w => `${w.path}: ${w.message}`)
  const invalid = (name: string) => `binaries.${name}: Invalid binaries entry; it will be ignored at install time. The basename must match /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9_-])?$/ (lowercase, no leading or trailing dot) and the value must be an object with a 64-character lowercase-hex 'sha256'.`

  await manifest({
    ok: { sha256 }, Bad: { sha256 }, '.x': { sha256 }, 'a.': { sha256 }, a_: { sha256 }, 'a-b.c': { sha256, extra: 1 },
    short: { sha256: 'abc' }, nobj: 3, arr: [sha256], up: { sha256: 'A'.repeat(64) },
  })
  expect(await warnings()).toEqual([invalid('Bad'), invalid('.x'), invalid('a.'), invalid('short'), invalid('nobj'), invalid('arr'), invalid('up')])

  await manifest(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`b${i}`, { sha256 }])))
  expect(await warnings()).toEqual([
    'binaries: 20 valid binaries entries declared, but only the first 16 are fetched at install time; the rest are ignored. Reduce the count or split across plugins.',
  ])

  await manifest(Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`b${i}`, { sha256 }])))
  expect(await warnings()).toEqual([
    'binaries: 70 valid binaries entries declared, but the install hook processes at most 64; the rest are dropped entirely.',
    'binaries: 64 valid binaries entries declared, but only the first 16 are fetched at install time; the rest are ignored. Reduce the count or split across plugins.',
  ])

  await manifest({})
  expect(await warnings()).toEqual([])
})

test('warns on marketplace.json fields Claude Code does not read and checks entry fields like official 2.1.329, instead of failing', async () => {
  const root = await pluginRoot()
  await writeFile(
    join(root, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({
      name: 'mkt', owner: { name: 'o' }, description: 'd', foo: 1, descripton: 'x', main: 1, metadata: { colour: 1, pluginroot: './p' },
      plugins: [
        { name: 'p1', source: './p1', foo: 1, descriptin: 'x', icon: './i.png', user_config: {}, monitors: [], engines: { 'claude-code': 'nope' }, metadata: 3, network: { hosts: 3 }, binaries: { Bad: 1 } },
        { name: 'p2', source: './p2', experimental: 3, relevance: 3, engines: 4 },
        { name: 'p3', source: './p3', experimental: { monitorz: 1 }, relevance: { topic: 't', signals: { cli: ['x'], bogus: 1 }, extra: 1 } },
      ],
    }),
  )
  const result = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
  expect(result.errors.map(e => `${e.path}: ${e.message}`)).toEqual([
    'plugins[0].engines.claude-code: Must be a version range such as ">=2.1.0"; got "nope". It will be ignored at load time.',
  ])
  const ignored = 'Claude Code ignores unrecognized fields at load time'
  expect(result.warnings.map(w => `${w.path}: ${w.message}`)).toEqual([
    "foo: Unknown field 'foo'. Claude Code ignores it at load time.",
    `descripton: Unknown field 'descripton' — did you mean 'description'? ${ignored}, so this field has no effect.`,
    `main: Unknown field 'main' (commonly seen in an npm package.json). ${ignored}, so it's safe to keep.`,
    "metadata.colour: Unknown field 'colour'. Claude Code ignores it at load time.",
    `metadata.pluginroot: Unknown field 'pluginroot' — did you mean 'pluginRoot'? ${ignored}, so this field has no effect.`,
    "plugins[0].foo: Unknown field 'foo'. Claude Code ignores it at load time.",
    `plugins[0].descriptin: Unknown field 'descriptin' — did you mean 'description'? ${ignored}, so this field has no effect.`,
    `plugins[0].icon: Unknown field 'icon' (commonly seen in a VS Code/Cursor extension manifest). ${ignored}, so it's safe to keep.`,
    "plugins[0].user_config: Field 'user_config' is the cross-tool spelling of Claude Code's 'userConfig'. Rename it to 'userConfig' for Claude Code to read it (the option shapes differ slightly — re-run validate after renaming to check). As-is, Claude Code ignores it at load time.",
    "plugins[0].metadata: 'metadata' must be a free-form object; got number. It will be ignored at load time.",
    `plugins[0].network: 'network' must be an object with a list of hosts, such as { "hosts": ["api.example.com"] }. It will be ignored at load time.`,
    "plugins[1].experimental: 'experimental' must be an object containing component declarations; got number. It will be ignored at load time.",
    "plugins[1].relevance: 'relevance' must be an object containing topic and signals; got number. It will be ignored at load time.",
    `plugins[1].engines: 'engines' must be an object such as { "claude-code": ">=2.1.0" }; got number. It will be ignored at load time.`,
    `plugins[2].experimental.monitorz: Unknown field 'monitorz' — did you mean 'monitors'? ${ignored}, so this field has no effect.`,
    "plugins[2].relevance.extra: Unknown field 'extra'. Claude Code ignores it at load time.",
    "plugins[2].relevance.signals.bogus: Unknown field 'bogus'. Claude Code ignores it at load time.",
  ])
})

test('fails marketplace renames that do not resolve and bare sources without a usable pluginRoot, like official 2.1.329', async () => {
  const root = await pluginRoot()
  const errors = async (marketplace: Record<string, unknown>) => {
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'mkt', owner: { name: 'o' }, description: 'd', ...marketplace }))
    return (await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))).errors.map(e => `${e.path}: ${e.message}`)
  }
  const unresolved = (reason: string) => `chain does not resolve (${reason}) — target must be a name in plugins[], a key in renames, or null`

  expect(await errors({
    metadata: { pluginRoot: './plugins' },
    plugins: [{ name: 'p1', source: 'p1' }, { name: 'p2', source: './p2' }],
    renames: { old: 'p1', gone: null, bad: 'missing', loop1: 'loop2', loop2: 'loop1', chain: 'old' },
  })).toEqual([
    `renames.bad: ${unresolved('target-missing')}`,
    `renames.loop1: ${unresolved('cycle')}`,
    `renames.loop2: ${unresolved('cycle')}`,
  ])
  expect(await errors({ plugins: [{ name: 'p1', source: 'p1' }] })).toContain(
    'plugins[0].source: Bare source name "p1" requires metadata.pluginRoot. Use "./relative/path", or set metadata.pluginRoot (e.g. "./plugins") to allow bare names.',
  )
  expect(await errors({ metadata: { pluginRoot: '../x' }, plugins: [{ name: 'p1', source: 'p1' }] })).toContain(
    'plugins[0].source: Bare source name "p1" cannot resolve: metadata.pluginRoot ("../x") must be a relative path inside the marketplace (e.g. "./plugins").',
  )
  expect(await errors({ metadata: { pluginRoot: 5 }, plugins: [{ name: 'p1', source: 'p1' }] })).toEqual([
    'plugins[0].source: Bare source name "p1" cannot resolve: metadata.pluginRoot must be a relative path inside the marketplace (e.g. "./plugins").',
    'plugins.0.source: Invalid string: must start with "./"',
    'metadata.pluginRoot: Invalid input: expected string, received number',
  ])
  expect(await errors({ metadata: { pluginRoot: '.' }, plugins: [{ name: 'p1', source: 'p1' }], renames: { x: 3 } })).toEqual([
    'renames.x: Invalid input: expected string, received number',
  ])
})

test('checks experimental components and relevance signals against the official 2.1.329 schema', async () => {
  const root = await pluginRoot()
  const monitor = { name: 'x', command: 'c', description: 'd' }
  await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
    name: 'mkt', owner: { name: 'o' }, description: 'd', plugins: [
      { relevance: { topic: 't' } },
      { relevance: { signals: { cli: [] } } },
      { relevance: { topic: 5, signals: { hosts: ['x'.repeat(129)], manifestDeps: [{ file: 'a' }] } } },
      { relevance: 'x' },
      { relevance: { signals: { cwd: ['a'] } }, experimental: { evals: ['e'], themes: ['./t'], monitors: [monitor], outputStyles: './o', zz: 1 } },
      { experimental: { evals: 1, outputStyles: 1, themes: 1, monitors: 1 } },
      { experimental: { monitors: '../x' } },
      { experimental: { monitors: [{ ...monitor, zz: 1 }, { ...monitor, when: 'on-skill-invoke:' }] } },
      { experimental: { monitors: [monitor, monitor] } },
      { experimental: { syntaxHighlighting: { hljsLanguages: [{ id: 'A', remote: 'bad' }] } } },
      { relevance: { signals: { manifestDeps: [{ file: '(', pattern: '[' }, { file: 'a{', pattern: '\\p' }] } } },
    ].map((entry, i) => ({ name: `p${i}`, source: `./p${i}`, ...entry })),
  }))
  const market = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
  expect(market.errors.map(e => `${e.path}: ${e.message}`)).toEqual([
    'plugins.0.relevance.signals: Invalid input: expected object, received undefined',
    'plugins.1.relevance.signals: must declare at least one signal (cli, hosts, filesRead, manifestDeps, or cwd)',
    'plugins.2.relevance.topic: Invalid input: expected string, received number',
    'plugins.2.relevance.signals.hosts.0: Too big: expected string to have <=128 characters',
    'plugins.2.relevance.signals.manifestDeps.0.pattern: Invalid input: expected string, received undefined',
    'plugins.5.experimental.themes: Invalid input',
    'plugins.5.experimental.monitors: Invalid input',
    'plugins.5.experimental.outputStyles: Invalid input',
    'plugins.5.experimental.evals: Invalid input',
    'plugins.6.experimental.monitors: Invalid string: must start with "./"',
    'plugins.6.experimental.monitors: Invalid string: must end with ".json"',
    'plugins.7.experimental.monitors.0: Unrecognized key: "zz"',
    'plugins.7.experimental.monitors.1.when: on-skill-invoke: must specify a skill name',
    'plugins.7.experimental.monitors: Monitor names must be unique within a plugin',
    'plugins.8.experimental.monitors: Monitor names must be unique within a plugin',
    'plugins.9.experimental.syntaxHighlighting.hljsLanguages.0.id: must match ^[a-z][a-z0-9_-]*$',
    'plugins.9.experimental.syntaxHighlighting.hljsLanguages.0.remote: must be npm:<pkg>[@ver] or github:<owner>/<repo>@<ref>#<path>.js',
    'plugins.10.relevance.signals.manifestDeps.0.file: must be a valid regular expression',
    'plugins.10.relevance.signals.manifestDeps.0.pattern: must be a valid regular expression',
  ])

  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'p', experimental: { evals: 1, monitors: 3 } }))
  const plugin = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
  expect(plugin.errors.map(e => `${e.path}: ${e.message}`)).toEqual([
    'experimental.monitors: Invalid input',
    'experimental.evals: Invalid input',
  ])
})

test('checks marketplace and plugin names Claude Code cannot install, Claude Desktop rejects, or that pass as Anthropic\'s own, like official 2.1.329', async () => {
  const root = await pluginRoot()
  const findings = async (name: string, names: string[]) => {
    await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      name, owner: { name: 'o' }, description: 'd', plugins: names.map((n, i) => ({ name: n, source: `./p${i}` })),
    }))
    const result = await validateMarketplaceManifest(join(root, '.claude-plugin', 'marketplace.json'))
    return { errors: result.errors.map(e => `${e.path}: ${e.code ?? ''} ${e.message}`), warnings: result.warnings.map(w => `${w.path}: ${w.message}`) }
  }
  const rule = 'Each part of a plugin id (plugin@marketplace) may use only the letters a-z and A-Z, digits, ".", "_" and "-", and must start with a letter or digit.'
  const desktop = 'is not accepted by Claude Desktop (letters, digits, ".", "_", "-"; must start alphanumeric; max 128 chars).'
  const reserved = (n: string) => `Plugin name "${n}" is reserved: it passes as one of Anthropic's own. A third party's plugin name cannot start with "claude-", "anthropic-", "anthropics-", or "cc-plugin-", be "claude", "anthropic", "anthropics", "claude-code", or "claude-mods", or put "official" beside "claude" or "anthropic". Name it for what it does.`

  expect(await findings('-bad', ['_x'])).toEqual({
    errors: [
      `name: UNRECORDABLE_NAME Claude Code cannot install plugins from marketplace "-bad". ${rule} Change the marketplace's "name".`,
      `plugins[0].name: UNRECORDABLE_NAME Claude Code cannot install plugin "_x". ${rule} Change this entry's "name".`,
    ],
    warnings: [
      `name: Marketplace name "-bad" ${desktop} The Claude Desktop managed marketplace sync (allowedPluginMarketplaces) will reject the whole marketplace.`,
      `plugins[0].name: Plugin name "_x" ${desktop} The Claude Desktop managed marketplace sync (allowedPluginMarketplaces) will drop this entry.`,
    ],
  })
  const long = 'x'.repeat(130)
  expect(await findings('org', ['claude-helper', 'cc-plugin-x', 'claude-code', 'my-claude-tool', 'official.claude', 'claudecode', 'anthropics', 'tool-anthropic', 'ok-tool', long])).toEqual({
    errors: ['claude-helper', 'cc-plugin-x', 'claude-code', 'official.claude', 'claudecode', 'anthropics'].map(n =>
      `plugins[${['claude-helper', 'cc-plugin-x', 'claude-code', 'my-claude-tool', 'official.claude', 'claudecode', 'anthropics'].indexOf(n)}].name:  ${reserved(n)}`),
    warnings: [
      'name: Marketplace name "org" is reserved in Claude Desktop. Claude Code accepts it, but the Claude Desktop managed marketplace sync (allowedPluginMarketplaces) will reject the whole marketplace.',
      `plugins[3].name: Plugin name "my-claude-tool" reads as one of Anthropic's own. Name it for what it does.`,
      `plugins[7].name: Plugin name "tool-anthropic" reads as one of Anthropic's own. Name it for what it does.`,
      `plugins[9].name: Plugin name "${long}" ${desktop} Claude Code accepts it, but the Claude Desktop managed marketplace sync (allowedPluginMarketplaces) will drop this entry.`,
    ],
  })
  expect((await findings('claude-plugins-official', ['claude-helper'])).errors).toEqual([])
})

test('shows plugin.json field names without control or invisible characters like official 2.1.329', async () => {
  const root = await pluginRoot()
  await writeFile(
    join(root, '.claude-plugin', 'plugin.json'),
    '{"name":"mk","version":"1.0.0","description":"d","author":{"name":"a"},"a\\r\\nb":1,"c\\u000bd":1,"e\\u000cf":1,"g\\u0085h":1,"i\\u2029j":1,"k\\u200bl":1,"m\\u001b[31mn":1,"' + 'x'.repeat(205) + '":1}',
  )
  const result = forDisplay(await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json')))
  expect(result.warnings.map(w => w.path)).toEqual(['a b', 'c d', 'e f', 'gh', 'i j', 'kl', 'm[31mn', `${'x'.repeat(200)}… [+5 chars]`])
  expect(result.warnings[0]!.message).toBe("Unknown field 'a b'. Claude Code ignores it at load time.")
})
