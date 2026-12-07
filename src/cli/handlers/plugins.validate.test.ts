import { execFileSync } from 'child_process'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { beforeEach, afterEach, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, writeFile, realpath, rm, symlink } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import figures from 'figures'
import { plural } from '../../utils/stringUtils.js'
import { basename, dirname, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { LoadedPlugin, PluginLoadResult } from '../../types/plugin.js'
import * as pluginLoader from '../../utils/plugins/pluginLoader.js'
import { formatPluginHosts, formatPluginProvides, listPluginProvides } from '../../utils/plugins/pluginProvides.js'
import { directoryProfileFails, formatDirectoryReport, lintPluginForDirectory, PROFILE_NEEDS_PLUGIN_FOLDER } from '../../utils/plugins/directoryChecks.js'
import { formatInstallAdvice, installAdvice } from '../../utils/plugins/installAdvice.js'
import { forDisplay, resolveForeignModStateDeclarations, validateManifest, validatePluginContents, type ValidationResult } from '../../utils/plugins/validatePlugin.js'
import { pluginValidateHandler } from './plugins.js'

// Execute the actual printer without importing unrelated marketplace services.
const source = ts.createSourceFile(
  'plugins.ts',
  readFileSync(new URL('./plugins.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
)
function compileFunction(name: string): string {
  const declaration = source.statements.find(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && node.name?.text === name,
  )!
  return ts.transpileModule(declaration.getText(source).replace(/^export\s+/, ''), {
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  }).outputText
}

const testEnvKeys = [
  'HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
  'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
]
let testConfigRoot: string | undefined
let savedTestEnvironment: (string | undefined)[] = []
beforeEach(async () => {
  savedTestEnvironment = testEnvKeys.map(key => process.env[key])
  testConfigRoot = await realpath(await mkdtemp(join(tmpdir(), 'mods-test-config-')))
  process.env.HOME = testConfigRoot
  process.env.CLAUDE_CONFIG_DIR = join(testConfigRoot, 'config')
  process.env.XDG_CONFIG_HOME = join(testConfigRoot, 'xdg-config')
  process.env.XDG_CACHE_HOME = join(testConfigRoot, 'xdg-cache')
  process.env.XDG_STATE_HOME = join(testConfigRoot, 'xdg-state')
  process.env.ANTHROPIC_API_KEY = 'sk-test-placeholder'
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN
  delete process.env.CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR
  resetSettingsCache()
})

const fixtureRoots: string[] = []

const compiled = compileFunction('printValidationResult')
const evidenceRoot = tmpdir()

async function pluginRoot(name: string): Promise<string> {
  await mkdir(evidenceRoot, { recursive: true })
  const root = await realpath(await mkdtemp(join(evidenceRoot, `plugin-handler-${name}-`)))
  fixtureRoots.push(root)
  await mkdir(join(root, '.claude-plugin'))
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }))
  return root
}

function loadedPlugin(root: string, name: string, types?: string): LoadedPlugin {
  return {
    name,
    path: root,
    source: `${name}@test`,
    repository: 'test',
    enabled: true,
    manifest: { name, ...(types ? { types } : {}) },
  }
}

async function runValidate(root: string, options: Parameters<typeof pluginValidateHandler>[1] = {}): Promise<string> {
  const lines: string[] = []
  const exit = spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => lines.push(args.join(' ')))
  const error = spyOn(console, 'error').mockImplementation((...args: unknown[]) => lines.push(args.join(' ')))
  const write = spyOn(process.stdout, 'write').mockImplementation(((value: string) => {
    lines.push(value)
    return true
  }) as never)
  try {
    await pluginValidateHandler(root, options)
    if (exit.mock.calls.length) lines.push(`exit=${exit.mock.calls[0]![0]}`)
  } finally {
    exit.mockRestore()
    log.mockRestore()
    error.mockRestore()
    write.mockRestore()
  }
  return lines.join('\n')
}

afterEach(async () => {
  try {
    pluginLoader.loadAllPluginsCacheOnly.cache?.clear?.()
    await Promise.all(fixtureRoots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  } finally {
    resetSettingsCache()
    testEnvKeys.forEach((key, i) => {
      if (savedTestEnvironment[i] === undefined) delete process.env[key]
      else process.env[key] = savedTestEnvironment[i]
    })
    if (testConfigRoot !== undefined) {
      await rm(testConfigRoot, { recursive: true, force: true })
      testConfigRoot = undefined
    }
  }
})

function print(result: ValidationResult): string {
  const lines: string[] = []
  const run = new Function('console', 'figures', 'plural', `${compiled}\nreturn printValidationResult`)(
    { log: (line: string) => lines.push(line) }, figures, plural,
  ) as (result: ValidationResult) => void
  run(result)
  return lines.join('\n')
}

test('prints author notes even when there are no errors or warnings', () => {
  const notes = [
    'types ./contract.d.ts declares on $: $.audit',
    './register.ts hooks: session.start',
    './register.ts calls: $.state.get',
    './register.ts state writes: nothing',
    './register.ts state reads: owner.shared',
  ]
  const output = print({ success: true, errors: [], warnings: [], notes, filePath: '/plugin', fileType: 'hooks' })
  for (const note of notes) expect(output).toContain(note)
  expect(output).not.toContain('error')
  expect(output).not.toContain('warning')
})

test.each(['token-weather', 'blast-radius', 'replay-theater'])(
  'prints real author diagnostics for unchanged %s', async name => {
    const root = fileURLToPath(new URL(`../../../examples/mods/${name}/`, import.meta.url))
    const manifest = await validateManifest(root)
    const contents = await validatePluginContents(root)
    expect(manifest.success).toBe(true)
    expect(contents.every(result => result.success)).toBe(true)
    const output = [manifest, ...contents].map(print).join('\n')
    expect(output).toContain('types ./types/index.d.ts declares on $:')
    expect(output).toContain(`${name}.mjs hooks:`)
    expect(output).toContain(`${name}.mjs calls:`)
    if (name === 'blast-radius') {
      expect(output).not.toContain('state writes:')
      expect(output).not.toContain('state reads:')
    } else {
      expect(output).toContain(`${name}.mjs state writes:`)
      expect(output).toContain(`${name}.mjs state reads:`)
    }
    // Official 2.1.329: matcher and helper notes captured in validate-notes-official329.json.
    if (name === 'token-weather') {
      expect(output).toContain('session.start, turn.complete, ui.render{component=AbovePrompt} (default matcher key: plugin)')
      expect(output).toContain('$.session.usage (via takeReading), $.state.get, $.state.set (via takeReading), $.ui.resolve')
      expect(output).toContain('state writes: token-weather.readings')
      expect(output).toContain('state reads: token-weather.readings')
    }
  },
)

test('--strict fails a plugin that has only warnings, as official 2.1.329 does', async () => {
  const root = await pluginRoot('strict')
  expect(await runValidate(root)).toContain(`${figures.tick} Validation passed with warnings`)
  const strict = await runValidate(root, { strict: true })
  expect(strict).toContain('No author information provided')
  expect(strict).toContain(`${figures.cross} Validation failed (--strict treats warnings as errors)\nexit=1`)
})

test('keeps errors and warnings alongside notes and accepts absent notes', () => {
  const result: ValidationResult = {
    success: false, errors: [{ path: 'modules[0]', message: 'invalid state' }],
    warnings: [{ path: 'name', message: 'not kebab-case' }],
    notes: ['foreign state not checked'], filePath: '/plugin', fileType: 'hooks',
  }
  const output = print(result)
  expect(output).toContain('modules[0]: invalid state')
  expect(output).toContain('name: not kebab-case')
  expect(output).toContain('foreign state not checked')
  expect(print({ ...result, notes: undefined })).not.toContain('undefined')
})

test.each(['declared', 'undeclared', 'broken-types', 'foreign-write'])(
  'standalone validate reads no other plugin\'s contract, as official 2.1.329: %s', async mode => {
    const owner = await pluginRoot('owner')
    const foreign = await pluginRoot('other')
    await mkdir(join(owner, 'hooks'))
    await writeFile(join(owner, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
    await writeFile(join(owner, 'hooks', 'register.ts'), `throw new Error('must never execute'); export function register(on) { on('tool.call', async ($) => { await $.state.${mode === 'foreign-write' ? 'set' : 'get'}({plugin:'other', key:'value'}${mode === 'foreign-write' ? ', 1' : ''}); }); }`)
    if (mode !== 'broken-types') {
      await writeFile(join(foreign, 'contract.d.ts'), `declare module 'claude-code' { interface PluginState { other: { ${mode === 'undeclared' ? 'different' : 'value'}: string } } }`)
    }
    // Installed, enabled and with a contract on disk: official still leaves its keys unchecked.
    await mkdir(join(foreign, '.claude-plugin'), { recursive: true })
    await writeFile(join(foreign, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'other', types: './contract.d.ts' }))
    const lines: string[] = []
    const exits: number[] = []
    const forbidden = () => { throw new Error('plugin loading forbidden') }
    const bindings = {
      forDisplay, validateManifest, validatePluginContents, resolveForeignModStateDeclarations,
      listPluginProvides, formatPluginProvides, formatPluginHosts,
      directoryProfileFails, formatDirectoryReport, lintPluginForDirectory, PROFILE_NEEDS_PLUGIN_FOLDER, formatInstallAdvice, installAdvice,
      dirname, basename, plural, figures,
      readFile: async (path: string) => readFileSync(path, 'utf8'),
      jsonParse: JSON.parse,
      errorMessage: (error: unknown) => String(error),
      getPluginErrorMessage: (error: { error?: string }) => error.error,
      logError: forbidden, setUseCoworkPlugins: forbidden,
      loadAllPlugins: forbidden, loadAllPluginsCacheOnly: forbidden,
      printValidationResult: (result: ValidationResult) => lines.push(print(result)),
      console: { log: (...args: unknown[]) => lines.push(args.join(' ')), error: forbidden },
      process: { exit: (code: number) => exits.push(code) },
      cliOk: (message: string) => { lines.push(message); exits.push(0) },
    }
    const run = new Function(...Object.keys(bindings), `${compileFunction('pluginValidateHandler')}\nreturn pluginValidateHandler`)(...Object.values(bindings)) as typeof pluginValidateHandler
    await run(owner, {})
    const output = lines.join('\n')
    expect(output).not.toContain("not declared: no enabled plugin's contract names it")
    expect(output).not.toMatch(/types contract|context/)
    if (mode === 'foreign-write') {
      expect(output).toContain("only a value's owner writes it")
      expect(exits).toEqual([1])
    } else {
      expect(output).toMatch(/not checked \(run validate in a session with them enabled\): other\.value/)
      expect(output).toContain('Validation passed')
      expect(exits).toEqual([0])
    }
  },
)

test.each([true, false])('shared merge retains managed enabled=%s against an inline override', async enabled => {
  const installed = loadedPlugin(await pluginRoot('other'), 'other')
  installed.enabled = enabled
  const inline = loadedPlugin(await pluginRoot('other'), 'other')
  inline.source = 'other@inline'
  const result = pluginLoader.mergePluginSources({
    marketplace: [installed], session: [inline], builtin: [],
    managedNames: new Set(['other']),
  })
  expect(result.plugins).toEqual([installed])
  expect(result.plugins[0]?.enabled).toBe(enabled)
  expect(result.errors).toHaveLength(1)
  expect(result.errors[0]?.source).toBe('other@inline')
})

test('cold real handler leaves foreign state unchecked without loading plugins', async () => {
  const owner = await pluginRoot('owner')
  await mkdir(join(owner, 'hooks'))
  await writeFile(join(owner, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
  await writeFile(join(owner, 'hooks', 'register.ts'), `throw new Error('must never execute'); export function register(on) { on('tool.call', async ($) => { await $.state.get({plugin:'other', key:'value'}); }); }`)
  const full = spyOn(pluginLoader, 'loadAllPlugins')
  const cached = spyOn(pluginLoader, 'loadAllPluginsCacheOnly')
  try {
    const output = await runValidate(owner)
    expect(full).not.toHaveBeenCalled()
    expect(cached).not.toHaveBeenCalled()
    expect(output).not.toMatch(/incomplete/i)
    expect(output).toMatch(/not checked \(run validate in a session with them enabled\): other\.value/)
    expect(output).not.toContain("not declared: no enabled plugin's contract names it")
  } finally {
    full.mockRestore()
    cached.mockRestore()
  }
})

test('plugin validate uses complete cached contracts for foreign state', async () => {
  const owner = await pluginRoot('owner')
  const foreign = await pluginRoot('other')
  await mkdir(join(owner, 'hooks'))
  await writeFile(join(owner, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
  await writeFile(join(owner, 'hooks', 'register.ts'), `export function register(on) { on('tool.call', async ($) => { await $.state.get({plugin:'other', key:'value'}); }); }`)
  await writeFile(join(foreign, 'contract.d.ts'), `declare module 'claude-code' { interface PluginState { other: { value: string } } }`)
  const cached: PluginLoadResult = {
    enabled: [loadedPlugin(foreign, 'other', './contract.d.ts')],
    disabled: [],
    errors: [],
  }
  pluginLoader.loadAllPluginsCacheOnly.cache?.set(undefined, Promise.resolve(cached))
  const output = await runValidate(owner)
  expect(output).not.toContain('not checked')
  expect(output).not.toContain("not declared: no enabled plugin's contract names it")
  expect(output).toContain('Validation passed')
})

test('plugin validate treats an empty successful cache as a complete context', async () => {
  const owner = await pluginRoot('owner')
  await mkdir(join(owner, 'hooks'))
  await writeFile(join(owner, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
  await writeFile(join(owner, 'hooks', 'register.ts'), `export function register(on) { on('tool.call', async ($) => { await $.state.get({plugin:'other', key:'value'}); }); }`)
  pluginLoader.loadAllPluginsCacheOnly.cache?.set(undefined, Promise.resolve({
    enabled: [],
    disabled: [],
    errors: [],
  }))
  const output = await runValidate(owner)
  expect(output).toMatch(/other\.value.*not declared: no enabled plugin's contract names it/)
  expect(output).not.toContain('not checked')
})

test('plugin validate warns and leaves foreign state unchecked for cached loader errors', async () => {
  const owner = await pluginRoot('owner')
  await mkdir(join(owner, 'hooks'))
  await writeFile(join(owner, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
  await writeFile(join(owner, 'hooks', 'register.ts'), `export function register(on) { on('tool.call', async ($) => { await $.state.get({plugin:'other', key:'value'}); }); }`)
  pluginLoader.loadAllPluginsCacheOnly.cache?.set(undefined, Promise.resolve({
    enabled: [],
    disabled: [],
    errors: [{ type: 'generic-error', source: 'broken@test', error: 'broken contract' }],
  }))
  const output = await runValidate(owner)
  expect(output).toMatch(/cached plugin context has 1 loader error.*unchecked/i)
  expect(output).toMatch(/not checked.*other\.value/)
})

test('plugin validate warns and leaves foreign state unchecked for damaged cached context', async () => {
  const owner = await pluginRoot('owner')
  const foreign = await pluginRoot('other')
  await mkdir(join(owner, 'hooks'))
  await writeFile(join(owner, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
  await writeFile(join(owner, 'hooks', 'register.ts'), `export function register(on) { on('tool.call', async ($) => { await $.state.get({plugin:'other', key:'value'}); }); }`)
  const cached: PluginLoadResult = {
    enabled: [loadedPlugin(foreign, 'other', './missing.d.ts')],
    disabled: [],
    errors: [],
  }
  pluginLoader.loadAllPluginsCacheOnly.cache?.set(undefined, Promise.resolve(cached))
  const output = await runValidate(owner)
  expect(output).toMatch(/warning/i)
  expect(output).toMatch(/missing\.d\.ts.*unchecked/i)
  expect(output).toMatch(/not checked.*other\.value/)
})

test('prints plugin tests in the official bun-style stdout contract', () => {
  const lines: string[] = []
  const run = new Function(
    'process', 'relative', 'basename',
    `${compileFunction('printPluginTestResult')}\nreturn printPluginTestResult`,
  )({ stdout: { write: (value: string) => lines.push(value) } }, relative, basename) as (root: string, result: unknown) => void
  run('/plugin', {
    durationMs: 420,
    passed: 2,
    failed: 1,
    files: [{
      file: '/plugin/tests/weather.test.ts',
      tests: [
        { name: 'weather > clear', durationMs: 12.34 },
        { name: 'weather > storm', durationMs: 5.6, failure: 'Expected Clear\nReceived Storm' },
        { name: 'weather > showers', durationMs: 0 },
      ],
    }],
  })
  expect(lines.join('')).toBe(`\ntests/weather.test.ts:\n(pass) weather > clear [12.34ms]\n(fail) weather > storm [5.60ms]\nExpected Clear\nReceived Storm\n(pass) weather > showers [0.00ms]\n\n 2 pass\n 1 fail\nRan 3 tests across 1 file. [0.42s]\n`)
})

test('prints file loading errors separately and pluralizes summary nouns', () => {
  const lines: string[] = []
  const run = new Function(
    'process', 'relative', 'basename',
    `${compileFunction('printPluginTestResult')}\nreturn printPluginTestResult`,
  )({ stdout: { write: (value: string) => lines.push(value) } }, relative, basename) as (root: string, result: unknown) => void
  run('/plugin', {
    durationMs: 1500,
    passed: 0,
    failed: 1,
    files: [
      { file: '/plugin/one.test.ts', tests: [], loadFailure: 'SyntaxError: broken' },
      { file: '/plugin/two.test.ts', tests: [] },
    ],
  })
  expect(lines.join('')).toBe(`\none.test.ts:\n(fail) the file did not load\nSyntaxError: broken\n\ntwo.test.ts:\n\n 0 pass\n 1 fail\nRan 0 tests across 2 files. [1.50s]\n`)
})

test('a folder with both marketplace.json and plugin.json validates the plugin and its contents too', async () => {
  const root = await pluginRoot('both')
  await writeFile(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({
    name: 'm', owner: { name: 'x' }, description: 'd', plugins: [{ name: 'both', source: './' }],
  }))
  await mkdir(join(root, 'hooks'))
  await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: 'not-an-array' } }))
  const output = await runValidate(root)
  expect(output).toContain('Validating marketplace manifest')
  expect(output).toContain(`Validating plugin: ${join(root, '.claude-plugin', 'plugin.json')}\n`)
  expect(output).toContain('Validating hooks')
  expect(output).toContain('Validation failed')
})

const directoryIntro = (root: string) =>
  `Plugin directory checks for ${root}. The plugin directory is the catalog that plugins are submitted to; this is a subset of what it runs.`

test('validate prints the plugin directory checks, and --profile directory fails on them, as official 2.1.329 does', async () => {
  const root = await pluginRoot('bare')
  const output = await runValidate(root)
  expect(output).toContain([
    directoryIntro(root),
    '',
    `${figures.cross} Found 2 problems the plugin directory refuses a submission for:`,
    '',
    `  ${figures.pointer} README.md: README missing (README_MISSING). This plugin has no README.md. People who install it and the directory's automated review read the README to learn what it does; the first line of a README in the plugin folder also stands in as the listing summary when plugin.json has no description.`,
    '    Fix: Add a README.md to the plugin folder describing what the plugin does, how to use it, and any setup it needs, in at least 40 words. A README at the repository root also counts for a plugin in a sub-folder.',
    `  ${figures.pointer} LICENSE: License missing (LICENSE_MISSING). This plugin has no LICENSE file and plugin.json has no \`license\`. The directory requires one of them.`,
    '    Fix: Add a LICENSE file to the plugin folder, or set `license` (an SPDX id) in plugin.json. A LICENSE at the repository root also counts for a plugin in a sub-folder.',
    '',
    `${figures.warning} Found 1 plugin directory warning:`,
    '',
    `  ${figures.pointer} .claude-plugin/plugin.json icon: No icon (ICON_MISSING). No icon found in the plugin. The validator looked for \`icon\` in plugin.json and for a file at .claude-plugin/icon.png or .svg, assets/icon.png or .svg, or a similar path.`,
  ].join('\n'))
  expect(output).toContain([
    'These plugin directory checks do not change the result below. To fail on problems the directory refuses a submission for, run this command with --profile directory.',
    '',
    'The directory also runs a safety scan and a policy review that this command does not.',
    '',
  ].join('\n'))
  expect(output).not.toContain('exit=1')

  const profiled = await runValidate(root, { profile: 'directory' })
  expect(profiled).not.toContain('These plugin directory checks do not change the result below.')
  expect(profiled).toContain('\nThe directory also runs a safety scan and a policy review that this command does not.\n')
  expect(profiled).not.toContain('run this command with --profile directory')
  expect(profiled).toContain(`${figures.cross} Validation failed (--profile directory: the plugin directory would refuse a submission of this plugin)\nexit=1`)
})

test('plugin directory checks read the README, license, icon, MCP servers and system files', async () => {
  const root = await pluginRoot('short')
  await writeFile(join(root, 'README.md'), '# Short\n\nfew [words](https://example.com) here\n\n```\nnot counted at all\n```\n')
  await writeFile(join(root, 'LICENSE'), 'MIT')
  await writeFile(join(root, '.DS_Store'), '')
  await writeFile(join(root, '.claude-plugin', 'icon.png'), '\x89PNG\r\n\x1a\n')
  await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { r: { type: 'http', url: 'https://example.com/mcp' } } }))
  const output = await runValidate(root)
  expect(output).toContain(`  ${figures.pointer} README.md: README too short or couldn’t be read (README_TRIVIAL). README has 5 words; at least 40 are required so the listing has a usable description.\n    Fix: Add a few sentences on what the plugin does, how to use it and any setup it needs: at least 40 words in all.`)
  expect(output).not.toContain('LICENSE_MISSING')
  expect(output).toContain(`  ${figures.pointer} .claude-plugin/icon.png: Icon can’t be used (ICON_INVALID). Icon file is not a usable SVG/PNG`)
  expect(output).toContain(`  ${figures.pointer} .claude-plugin/plugin.json privacyPolicyUrl: No privacy policy URL (PRIVACY_URL_MISSING). This plugin connects to a remote MCP server or HTTP hook`)
  expect(output).toContain(`  ${figures.pointer} .DS_Store: macOS or Windows system file in the plugin (ARCHIVE_OS_METADATA_FILE).`)
  expect(output).toContain(`About these checks:\n\n  ${figures.pointer} System files: this command reads the folder on disk.`)
})

test('the plugin directory refuses a plugin.json name with non-ASCII characters like official 2.1.329', async () => {
  const root = await pluginRoot('ascii')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'c\u202ex\u00e9\u0007' }))
  const output = await runValidate(root)
  expect(output).toContain(`problems the plugin directory refuses a submission for:\n\n  ${figures.pointer} .claude-plugin/plugin.json name: IDENTIFIER_NON_ASCII. Plugin name "c\\u202ex\u00e9\\a" contains non-ASCII characters; directory names must be printable ASCII.\n`)
})

test('the plugin directory refuses MCP configs that are not JSON objects like official 2.1.329', async () => {
  const root = await pluginRoot('mcp-shape')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'mcp-shape', mcpServers: ['./m.json', './n.json'] }))
  await writeFile(join(root, '.mcp.json'), '[]')
  await writeFile(join(root, 'm.json'), JSON.stringify({ mcpServers: 5 }))
  await writeFile(join(root, 'n.json'), '"x"')
  const output = await runValidate(root)
  const shape = 'MCP config must be a JSON object ({"mcpServers": {...}} or a bare {name: config} map).'
  expect(output).toContain(
    `  ${figures.pointer} .mcp.json root: MCPJSON_UNPARSEABLE. ${shape}\n` +
      `  ${figures.pointer} m.json mcpServers: MCPJSON_UNPARSEABLE. mcpServers must be an object mapping server names to configs.\n` +
      `  ${figures.pointer} n.json root: MCPJSON_UNPARSEABLE. ${shape}\n`,
  )
})

test('the plugin directory refuses MCP and hooks files it could not read like official 2.1.329', async () => {
  const linked = await pluginRoot('unread-links')
  await writeFile(join(linked, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'unread-links', mcpServers: './ln/m.json', hooks: './h.json' }))
  await mkdir(join(linked, 'real'))
  await mkdir(join(linked, 'hooks'))
  await writeFile(join(linked, 'real', 'x.json'), '{}')
  await writeFile(join(linked, 'real', 'm.json'), '{}')
  await writeFile(join(linked, 'real', 'hooks.json'), '{"hooks":{}}')
  await symlink('real/x.json', join(linked, '.mcp.json'))
  await symlink('real', join(linked, 'ln'))
  await symlink('../real/hooks.json', join(linked, 'hooks', 'hooks.json'))
  await symlink('real/hooks.json', join(linked, 'h.json'))
  const mcpLink = 'MCP config is a symlink, goes through one, or is not a regular file and was not read. The loader reads it anyway, so none of its servers were checked.\n    Fix: Ship the config as a regular file inside the plugin.\n'
  expect(await runValidate(linked)).toContain(
    `  ${figures.pointer} .mcp.json file: MCP_FILE_UNREAD. ${mcpLink}` +
      `  ${figures.pointer} ln/m.json file: MCP_FILE_UNREAD. ${mcpLink}` +
      `  ${figures.pointer} hooks/hooks.json hooks: HOOKS_FILE_UNREAD. hooks.json is not a regular file (a symlink, a FIFO, a directory) \u2014 hooks are read without following symlinks and are capped at 1048576 bytes. The plugin loader has neither limit and would run these hooks unscreened, so the directory refuses them.\n    Fix: Ship hooks/hooks.json as a regular file under the size cap.\n` +
      `  ${figures.pointer} h.json hooks: HOOKS_FILE_UNREAD. This hooks file is a symlink, goes through one, is not a regular file, or is larger than 1048576 bytes, and was not read. The plugin loader reads it anyway and would run these hooks unscreened, so the directory refuses them.\n    Fix: Ship the hooks file as a regular file under the size cap.\n`,
  )

  const large = await pluginRoot('unread-large')
  await writeFile(join(large, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'unread-large' }))
  await writeFile(join(large, '.mcp.json'), JSON.stringify({ a: 'x'.repeat(1100000) }))
  await mkdir(join(large, 'real'))
  await writeFile(join(large, 'real', 'hooks.json'), '{"hooks":{}}')
  await symlink('real', join(large, 'hooks'))
  await writeFile(join(large, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'unread-large', mcpServers: ['./big.mcpb', './big.mcpb'] }))
  await writeFile(join(large, 'big.mcpb'), Buffer.alloc(1100000))
  expect(await runValidate(large)).not.toContain('big.mcpb file: MCP_FILE_UNREAD')
  expect(await runValidate(large)).toContain(
    `  ${figures.pointer} .mcp.json file: MCP_FILE_UNREAD. MCP config is larger than 1048576 bytes and was not read. The loader reads it anyway, so none of its servers were checked.\n    Fix: Keep MCP config files small; move large data elsewhere.\n` +
      `  ${figures.pointer} hooks/hooks.json hooks: HOOKS_FILE_UNREAD. The hooks directory is a symlink and was not read \u2014 hooks are read without following symlinks and are capped at 1048576 bytes. The plugin loader has neither limit and would run these hooks unscreened, so the directory refuses them.\n    Fix: Ship hooks/hooks.json as a regular file under the size cap.\n`,
  )
})

test('validate reads every hooks file plugin.json lists, without following symlinks, like official 2.1.329', async () => {
  const linked = await pluginRoot('hooks-unread')
  await writeFile(join(linked, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'hooks-unread', hooks: './h.json' }))
  await mkdir(join(linked, 'real'))
  await mkdir(join(linked, 'hooks'))
  await writeFile(join(linked, 'real', 'hooks.json'), '{"hooks":{}}')
  await symlink('../real/hooks.json', join(linked, 'hooks', 'hooks.json'))
  await symlink('real/hooks.json', join(linked, 'h.json'))
  const unread = `  ${figures.pointer} directory: hooks.json is not a regular file (a symlink, a FIFO, a directory) \u2014 hooks are read without following symlinks and are capped at 1048576 bytes. The plugin loader has neither limit and fails the whole plugin on bad hook config, so validate the real file separately.`
  const output = await runValidate(linked)
  expect(output).toContain(`Validating hooks: ${join(linked, 'hooks', 'hooks.json')}`)
  expect(output).toContain(`Validating hooks: ${join(linked, 'h.json')}`)
  expect(output.split(unread).length).toBe(3)
  expect(output).toContain('Provides: not listed, as a file could not be read')

  const listed = await pluginRoot('hooks-listed')
  await writeFile(join(listed, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'hooks-listed', hooks: ['./x/bad.json', './x/bad.json', './x/m.json', '../out.json'] }))
  await mkdir(join(listed, 'hooks'))
  await mkdir(join(listed, 'x'))
  await writeFile(join(listed, 'x', 'bad.json'), '{"hooks":')
  await writeFile(join(listed, 'x', 'm.json'), '{"hooks":{},"modules":["./a.js"]}')
  await writeFile(join(listed, 'hooks', 'hooks.json'), '{"hooks":{},"modules":["./b.js"]}')
  await writeFile(join(listed, 'x', 'a.js'), 'export default function () {}')
  await writeFile(join(listed, 'hooks', 'b.js'), 'export default function () {}')
  const report = await runValidate(listed)
  expect(report.split(`Validating hooks: ${join(listed, 'x', 'bad.json')}`).length).toBe(2)
  expect(report).toContain(`  ${figures.pointer} json: Invalid JSON syntax: JSON Parse error: Unexpected EOF. At runtime this breaks the entire plugin load.`)
  expect(report).toContain(`  ${figures.pointer} modules: The plugin names one hooks module per plugin, but hooks/hooks.json and x/m.json each name one; the loader refuses both`)
})

test('--profile directory with --strict fails on directory warnings; a marketplace is not a plugin folder', async () => {
  const root = await pluginRoot('full')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'full', version: '1.0.0', description: 'd', author: { name: 'a' }, license: 'MIT', icon: './logo.svg' }))
  await writeFile(join(root, 'README.md'), `# Full\n\n${Array.from({ length: 45 }, (_, i) => `word${i}`).join(' ')}\n`)
  await writeFile(join(root, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  expect(await runValidate(root, { profile: 'directory', strict: true })).toContain(`${figures.tick} These checks found nothing to report`)

  await writeFile(join(root, 'logo.svg'), '<svg onload="x()"></svg>')
  const strict = await runValidate(root, { profile: 'directory', strict: true })
  expect(strict).toContain(`  ${figures.pointer} logo.svg: Icon can’t be used (ICON_INVALID).`)
  expect(strict).toContain(`${figures.cross} Validation failed (--profile directory with --strict treats the plugin directory's warnings as errors)\nexit=1`)
  expect(await runValidate(root, { profile: 'directory' })).not.toContain('exit=1')

  const market = await pluginRoot('market')
  await rm(join(market, '.claude-plugin', 'plugin.json'))
  await writeFile(join(market, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'm', owner: { name: 'o' }, plugins: [] }))
  const output = await runValidate(market, { profile: 'directory' })
  expect(output).not.toContain('Plugin directory checks for')
  expect(output).toContain('--profile directory needs a plugin folder (one with .claude-plugin/plugin.json, or one with no plugin.json and a skills/<name>/SKILL.md; a symbolic link in place of the folder, of skills, of <name> or of SKILL.md does not count, and SKILL.md must be a file), and this target was validated as a marketplace. To check a plugin in it, pass that plugin\'s folder or its .claude-plugin/plugin.json. None of the plugin directory\'s rules were checked.\n')
  expect(output).toContain(`${figures.cross} Validation failed (--profile directory needs a plugin folder)\nexit=1`)
})

test('a plugin in a sub-folder of a git repository uses the README at the repository root, as official 2.1.329 does', async () => {
  const repository = await pluginRoot('repo')
  await mkdir(join(repository, '.git'))
  await writeFile(join(repository, 'README.md'), Array.from({ length: 45 }, (_, i) => `word${i}`).join(' '))
  const root = join(repository, 'plugins', 'sub')
  await mkdir(join(root, '.claude-plugin'), { recursive: true })
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'sub' }))
  const output = await runValidate(root)
  expect(output).not.toContain('README_MISSING')
  expect(output).toContain('LICENSE_MISSING')
  expect(output).toContain(`  ${figures.pointer} The repository root was taken to be ${repository}, the nearest parent folder with a .git folder or file. README.md was taken from it, because this plugin folder has none of its own. No license file that counts (a regular file with one of the file names the plugin directory accepts) was found there either. For a plugin submitted from a git repository, the repository root is the top folder of that repository, with only what is committed there, so check that the folder named above is that top folder.`)
})

test('plugin directory checks read inline hooks and MCP servers in plugin.json, accept privacyPolicyUrl and report a BOM, as official 2.1.329 does', async () => {
  const base = { version: '1.0.0', description: 'd', author: { name: 'a' }, license: 'MIT' }
  const http = { Stop: [{ hooks: [{ type: 'http', url: 'https://e.com/h' }] }] }
  const remote = { r: { type: 'http', url: 'https://e.com/m' } }
  for (const extra of [{ hooks: http }, { hooks: [http] }, { mcpServers: [remote] }]) {
    const root = await pluginRoot('inline')
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'inline', ...base, ...extra }))
    expect(await runValidate(root)).toContain('(PRIVACY_URL_MISSING)')
  }

  const privacy = await pluginRoot('privacy')
  await writeFile(join(privacy, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'privacy', ...base, privacyPolicyUrl: 'https://e.com/p', mcpServers: remote }))
  const output = await runValidate(privacy)
  expect(output).not.toContain('privacyPolicyUrl')
  expect(output).toContain(`${figures.tick} Validation passed`)

  const bom = await pluginRoot('bom')
  await writeFile(join(bom, '.claude-plugin', 'plugin.json'), `\uFEFF${JSON.stringify({ name: 'bom', ...base })}`)
  expect(await runValidate(bom)).toContain(`  ${figures.pointer} .claude-plugin/plugin.json json: MANIFEST_INVALID_JSON. Invalid JSON syntax: JSON Parse error: Unrecognized token (UTF-8 BOM at start of file)\n    Fix: Re-save the file as UTF-8 without a byte-order mark (BOM); the JSON itself may be fine.`)

  const mcpBom = await pluginRoot('mcp-bom')
  await writeFile(join(mcpBom, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'mcp-bom', ...base }))
  await writeFile(join(mcpBom, '.mcp.json'), `\uFEFF${JSON.stringify({ mcpServers: remote })}`)
  const skipped = await runValidate(mcpBom)
  expect(skipped).toContain(`  ${figures.pointer} .mcp.json json: MCPJSON_UNPARSEABLE. Invalid JSON syntax: JSON Parse error: Unrecognized token (UTF-8 BOM at start of file). The loader skips this file, so none of its servers are configured.\n    Fix: Re-save the file as UTF-8 without a byte-order mark (BOM); the JSON itself may be fine. Until then every server in this file is ignored.`)
  expect(skipped).not.toContain('(PRIVACY_URL_MISSING)')

  const hooksBom = await pluginRoot('hooks-bom')
  await writeFile(join(hooksBom, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'hooks-bom', ...base }))
  await mkdir(join(hooksBom, 'hooks'))
  await writeFile(join(hooksBom, 'hooks', 'hooks.json'), `\uFEFF${JSON.stringify({ hooks: http })}`)
  const broken = await runValidate(hooksBom)
  expect(broken).toContain(`  ${figures.pointer} hooks/hooks.json json: HOOKS_JSON_INVALID. Invalid JSON syntax: JSON Parse error: Unrecognized token (UTF-8 BOM at start of file). At runtime this breaks the entire plugin load.\n    Fix: Re-save the file as UTF-8 without a byte-order mark (BOM); the JSON itself may be fine. A broken hooks.json fails the whole plugin.`)
  expect(broken).not.toContain('(PRIVACY_URL_MISSING)')

  const listedBom = await pluginRoot('listed-bom')
  await writeFile(join(listedBom, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'listed-bom', ...base, hooks: './h.json' }))
  await writeFile(join(listedBom, 'h.json'), `\uFEFF${JSON.stringify({ hooks: {} })}`)
  expect(await runValidate(listedBom)).toContain(`  ${figures.pointer} h.json json: HOOKS_JSON_INVALID. Invalid JSON syntax: JSON Parse error: Unrecognized token (UTF-8 BOM at start of file). At runtime this breaks the entire plugin load.\n    Fix: Re-save the file as UTF-8 without a byte-order mark (BOM); the JSON itself may be fine.\n`)
})

test('a README with no marketplace install line gets the official Advice block', async () => {
  const root = await pluginRoot('advised')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'advised', version: '1.0.0', description: 'd', author: { name: 'a' }, license: 'MIT' }))
  await writeFile(join(root, 'README.md'), `# Advised\n\n${Array.from({ length: 45 }, (_, i) => `w${i}`).join(' ')}\n`)
  expect(await runValidate(root)).toContain(`${figures.info} Advice (does not change the verdict):\n\n  ${figures.pointer} ${join(root, 'README.md')}: This README has no line that installs "advised" from a marketplace. Add the install line, which works in one step on Claude Code 2.1.275 or later. Validate the folder that holds its marketplace.json to have <owner>/<repo> filled in, and the name its marketplace lists it under.\n      /plugin install advised --marketplace <owner>/<repo>\n`)
  await writeFile(join(root, 'README.md'), `# Advised\n\nRun /plugin install advised@market to add it. ${Array.from({ length: 45 }, (_, i) => `w${i}`).join(' ')}\n`)
  expect(await runValidate(root)).not.toContain('Advice (does not change the verdict)')
})

test('Advice strips terminal control characters from the README path like official', async () => {
  const root = await pluginRoot('esc\u001b[31mred')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'esc', version: '1.0.0', description: 'd', author: { name: 'a' }, license: 'MIT' }))
  await writeFile(join(root, 'README.md'), `# Esc\n\n${Array.from({ length: 45 }, (_, i) => `w${i}`).join(' ')}\n`)
  const advice = (await runValidate(root)).split('\n').find(line => line.includes('This README has no line'))!
  expect(advice).toContain(`${join(root, 'README.md').replace('\u001b', '')}: This README`)
  expect(advice).not.toContain('\u001b')
})

test('--json prints only the report official prints, with the same exit code', async () => {
  const root = await pluginRoot('json-plugin')
  const output = await runValidate(root, { json: true })
  expect(output.endsWith('\n}\n\nexit=0')).toBe(true)
  const report = JSON.parse(output.slice(0, -'\nexit=0'.length))
  expect(Object.keys(report)).toEqual(['success', 'strict', 'target', 'manifest', 'contents', 'provides', 'hosts', 'advice', 'directory'])
  expect(report).toMatchObject({
    success: true,
    strict: false,
    target: join(root, '.claude-plugin', 'plugin.json'),
    manifest: { file: join(root, '.claude-plugin', 'plugin.json'), type: 'plugin', errors: [], notes: [], gatingHooks: [], wasm: [], modules: [] },
    contents: [],
    hosts: { named: [], unread: [], declared: { plugin: false, servers: [] } },
    advice: [],
    directory: { profile: null, undecided: [], incomplete: false, failure: null },
  })
  expect(Object.keys(report.provides)).toEqual(['modules', 'hooks', 'mcpServers', 'lspServers', 'monitors', 'skills', 'commands', 'agents', 'outputStyles', 'themes', 'workflows', 'bin'])
  expect(report.directory.findings[0]).toHaveProperty('hold', false)

  const missing = join(root, 'nope')
  const failed = await runValidate(missing, { json: true, profile: 'directory' })
  expect(failed.endsWith('\nexit=1')).toBe(true)
  expect(JSON.parse(failed.slice(0, -'\nexit=1'.length))).toMatchObject({
    success: false,
    manifest: { errors: [{ path: 'file', message: `File not found: ${missing}`, code: null }] },
    provides: null,
    hosts: null,
    directory: { profile: 'directory', findings: [], incomplete: true, failure: '--profile directory needs a plugin folder' },
  })
})

test('--json lists each hooks module and its gating hooks like official', async () => {
  const root = await pluginRoot('json-modules')
  await mkdir(join(root, 'hooks'))
  await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.mjs'] }))
  await writeFile(join(root, 'hooks', 'm.mjs'), [
    "const top = { component: 'Pane', requestId: 't' }",
    'export function register(on) {',
    "  const local = { component: 'Pane' }",
    "  on('tool.call', async ($, e, next) => next(e))",
    "  on('ui.render', top, async ($, e, next) => next(e))",
    "  on('ui.render', local, async ($, e, next) => next(e))",
    "  on('ui.render', { component: ['Pane', 'Spinner'], surface: /term/i }, async ($, e, next) => next(e))",
    '}',
  ].join('\n'))
  const report = JSON.parse((await runValidate(root, { json: true })).replace(/\nexit=0$/, ''))
  const hooks = report.contents.find((r: { type: string }) => r.type === 'hooks')
  expect(hooks.gatingHooks).toEqual([{ module: './m.mjs', pattern: 'tool.call', hook: 'tool.call', hasCatch: false }])
  expect(hooks.modules).toEqual([{
    module: './m.mjs',
    uses: { events: ['tool.call', 'ui.render'], calls: [], env: { reads: [], writes: [] }, state: { reads: [], writes: [] }, hosts: { named: [], unread: [] } },
    hooks: [
      { pattern: 'tool.call', matcher: { has: {} }, defaultKeys: [], isGate: true, hasCatch: false },
      { pattern: 'ui.render', matcher: { has: { component: { is: 'Pane' }, requestId: { is: 't' } } }, defaultKeys: ['plugin'], isGate: false, hasCatch: false },
      { pattern: 'ui.render', matcher: null, defaultKeys: [], isGate: false, hasCatch: false },
      { pattern: 'ui.render', matcher: { has: { component: { anyOf: [{ is: 'Pane' }, { is: 'Spinner' }] }, surface: { regex: 'term', flags: 'i' } } }, defaultKeys: ['plugin'], isGate: false, hasCatch: false },
    ],
    nextTo: [],
    telemetry: [],
    clients: [],
    breaksPromptCache: false,
    nouns: { adds: [], addsUnlessThere: [], withholds: [], replaces: [] },
    shaders: [],
  }])
})

test('--json lists Client modules as plugin paths and leaves modules not read as null like official', async () => {
  const root = await pluginRoot('json-clients')
  await mkdir(join(root, 'hooks'))
  await mkdir(join(root, 'clients'))
  await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./m.mjs'] }))
  await writeFile(join(root, 'hooks', 'm.mjs'), [
    "const render = ({ Client }) => [Client({ key: 'c', module: '../clients/c.mjs' })]",
    "export function register(on) { on('ui.render', ($, e) => render($.ui.resolve(e))) }",
  ].join('\n'))
  await writeFile(join(root, 'clients', 'c.mjs'), 'export default function View() { return null }')
  const parse = async () => JSON.parse((await runValidate(root, { json: true })).replace(/\nexit=\d$/, ''))
  const hooksOf = (report: { contents: { type: string; modules: unknown }[] }) => report.contents.find(r => r.type === 'hooks')!
  expect((hooksOf(await parse()).modules as { clients: unknown }[])[0]!.clients).toEqual(['clients/c.mjs'])

  await writeFile(join(root, 'hooks', 'm.mjs'), "export function register(on) {\n  on('session.start', async () => {\n}\n")
  expect(hooksOf(await parse()).modules).toBeNull()
  await writeFile(join(root, 'hooks', 'hooks.json'), '{')
  expect(hooksOf(await parse()).modules).toBeNull()
})

test('a hooks path in plugin.json holding ".." gets PATH_TRAVERSAL at hooks[i] with no Fix line, like official 2.1.329', async () => {
  const root = await pluginRoot('hooks-traversal')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'hooks-traversal', hooks: '../out.json' }))
  const output = await runValidate(root)
  expect(output).toContain(`  ${figures.pointer} .claude-plugin/plugin.json hooks[0]: Path climbs out of the plugin (PATH_TRAVERSAL). Path contains ".." which could be a path traversal attempt: ../out.json\n\n`)

  const encoded = await pluginRoot('hooks-encoded')
  await writeFile(join(encoded, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'hooks-encoded', hooks: ['./%2e%2e/x.json'] }))
  expect(await runValidate(encoded)).not.toContain('hooks[0]: Path climbs out of the plugin')
})

test('a hooks or MCP file the directory checks cannot use leaves its rules undecided and fails --profile directory, like official 2.1.329', async () => {
  const root = await pluginRoot('undecided')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'undecided', hooks: ['./bad.json', './shape.json'] }))
  await writeFile(join(root, 'bad.json'), '{"hooks":')
  await writeFile(join(root, 'shape.json'), '{"hooks":{},"surface":1}')
  const report = JSON.parse((await runValidate(root, { profile: 'directory', json: true })).replace(/exit=1$/, ''))
  expect(report.directory.undecided).toEqual(['HOOKS_JSON_INVALID', 'HOOKS_SCHEMA_INVALID', 'PRIVACY_URL_MISSING'])
  expect(report.directory.notes.slice(0, 3)).toEqual([
    'bad.json is not valid JSON. The directory refuses a plugin with such a file (HOOKS_JSON_INVALID). Fix the JSON.',
    'shape.json has a "surface" key. The directory refuses a plugin with such a file (HOOKS_SCHEMA_INVALID). Remove "surface" from the hooks file.',
    "No remote service was seen in what these checks could read, and plugin.json sets no privacy policy URL that they accept, so the directory's privacy warning (PRIVACY_URL_MISSING) cannot be ruled out until the files named above can be read in full. Fix that first, or set `privacyPolicyUrl` in plugin.json if the plugin connects to a remote service.",
  ])
  expect(report.directory.failure).toBe('--profile directory: the plugin directory would refuse a submission of this plugin; also, plugin directory rules could not be decided, because MCP or hooks files were not checked or could not be used: HOOKS_JSON_INVALID, HOOKS_SCHEMA_INVALID')
  expect(report.directory.notes.at(-1)).toBe('--profile directory fails this run because one or more rules could not be decided. The notes under "About these checks" (directory.notes in --json) name the files and say what to do.')
})

test('an MCP file plugin.json lists that starts with a BOM gets MCPJSON_UNPARSEABLE, like official 2.1.329', async () => {
  const root = await pluginRoot('listed-mcp-bom')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'listed-mcp-bom', mcpServers: './m.json' }))
  await writeFile(join(root, 'm.json'), `\uFEFF${JSON.stringify({ mcpServers: { a: { command: 'x' } } })}`)
  const report = JSON.parse((await runValidate(root, { profile: 'directory', json: true })).replace(/exit=1$/, ''))
  expect(report.directory.findings.find((f: { code: string }) => f.code === 'MCPJSON_UNPARSEABLE')).toMatchObject({
    file: 'm.json',
    field: 'json',
    message: 'Invalid JSON syntax: JSON Parse error: Unrecognized token (UTF-8 BOM at start of file). The loader skips this file, so none of its servers are configured.',
    fix: 'Re-save the file as UTF-8 without a byte-order mark (BOM); the JSON itself may be fine. Until then every server in this file is ignored.',
  })
  expect(report.directory.undecided).toEqual([])
})

test('a .mcp.json BOM finding comes after the README and LICENSE findings, like official 2.1.332', async () => {
  const root = await pluginRoot('root-mcp-bom-order')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'root-mcp-bom-order', icon: './nope.png', homepage: 'http://e.com' }))
  await writeFile(join(root, '.mcp.json'), `\uFEFF${JSON.stringify({ mcpServers: { a: { command: 'x' } } })}`)
  const report = JSON.parse((await runValidate(root, { json: true })).replace(/exit=\d$/, ''))
  expect(report.directory.findings.map((f: { code: string }) => f.code)).toEqual([
    'README_MISSING',
    'LICENSE_MISSING',
    'MCPJSON_UNPARSEABLE',
    'ICON_INVALID',
    'LISTING_URL_SCHEME',
  ])
})

test('hooks.json drops hook entries official 2.1.329 ignores and refuses guard hooks it cannot load (#1595)', async () => {
  const root = await pluginRoot('guards')
  await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'guards' }))
  await mkdir(join(root, 'hooks'), { recursive: true })
  await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: {}, Nope: [], Stop: [{ hooks: [{ type: 'x' }] }] } }))
  const ignored = await runValidate(root)
  expect(ignored).toContain('hooks: hooks.PostToolUse: must be an array of matchers; received an object; entry ignored at runtime')
  expect(ignored).toContain('hooks: hooks.Nope: unknown hook event; entry ignored at runtime')
  expect(ignored).toContain('hooks: hooks.Stop.0.hooks.0: Unknown hook type "x"; entry ignored at runtime')

  await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: {} } }))
  expect(await runValidate(root)).toContain('hooks: hooks.PreToolUse: must be an array of matchers; received an object — a PreToolUse/PermissionRequest hook that cannot be loaded may be what guards the permissions declared beside it, so nothing it sits in is applied until the entry is fixed or removed')

  await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: {}, PreToolUse: [{ hooks: [] }] }))
  expect(await runValidate(root)).toContain('hooks: PreToolUse/PermissionRequest is declared at the top level, outside the "hooks" object — a PreToolUse/PermissionRequest hook')
})

test('a directory with no manifest validates its components like official 2.1.329', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'components-')))
  fixtureRoots.push(base)
  const put = async (file: string, text: string) => {
    await mkdir(dirname(join(base, file)), { recursive: true })
    await writeFile(join(base, file), text)
  }
  const noFrontmatter = `${figures.pointer} frontmatter: No frontmatter block found. Add YAML frontmatter between --- delimiters at the top of the file to set description and other metadata.`

  await put('tree/skills/s/SKILL.md', '---\ndescription: d\n---\nx\n')
  await put('tree/skills/s2/SKILL.md', '---\ndescription: d\nshell: zsh\n---\nx\n')
  await put('tree/agents/a.md', 'no fm\n')
  await put('tree/commands/c.md', '---\ndescription: d\nmetadata: [1]\n---\n')
  const tree = await runValidate(join(base, 'tree'))
  expect(tree.startsWith(`Validating components in: ${join(base, 'tree')}\n`)).toBe(true)
  expect(tree).toContain(`Validating skill: ${join(base, 'tree', 'skills', 's2', 'SKILL.md')}\n`)
  expect(tree).toContain(`${figures.pointer} shell: shell must be 'bash' or 'powershell', got 'zsh'.`)
  expect(tree).toContain(`Validating agent: ${join(base, 'tree', 'agents', 'a.md')}\n`)
  expect(tree).toContain(noFrontmatter)
  expect(tree).toContain(`${figures.pointer} metadata: 'metadata' must be a mapping (key: value pairs); got array. It is dropped at load time.`)
  expect(tree).toContain(`${figures.pointer} .claude-plugin/plugin.json file: MANIFEST_NOT_FOUND. No .claude-plugin/plugin.json. This folder holds a skills tree (skills/<name>/SKILL.md), which Claude Code loads without a manifest, so the directory accepts it as a plugin; anything else in it (agents/, commands/, hooks/, …) is validated and loads with it.\n    Fix: Add .claude-plugin/plugin.json to choose the plugin's name, description and version yourself.`)
  expect(tree).toContain('No repository root was found for this folder (the search looks for a .git folder or file in it and in up to 32 parents, and stops at a .git of any other kind), so the name the directory would list it under is not known. The directory\'s rules for that name (MANIFEST_NAME_FORMAT, MANIFEST_NAME_NOT_KEBAB and IDENTIFIER_NON_ASCII) were not checked. Submitted as a sub-folder under its present name, "tree", none of them would apply.')
  expect(tree.endsWith(`${figures.cross} Validation failed\nexit=1`)).toBe(true)

  const json = JSON.parse((await runValidate(join(base, 'tree'), { json: true })).replace(/\nexit=\d$/, ''))
  expect(json).toMatchObject({ success: false, target: join(base, 'tree'), manifest: null, provides: null, hosts: null, advice: [], directory: { incomplete: true } })
  expect(json.contents.map((r: { type: string }) => r.type)).toEqual(['skill', 'agent', 'command'])
  expect(json.contents[0].modules).toEqual([])

  await put('loose/commands/c.md', '---\nbad: [\n---\nx\n')
  const loose = await runValidate(join(base, 'loose', 'commands'))
  expect(loose).toContain(`${figures.warning} Found 1 warning:\n\n  ${figures.pointer} description: No description in frontmatter.`)
  expect(loose).not.toContain('frontmatter:')

  await put('proj/.claude/skills/x/SKILL.md', '---\nname: x\n---\n')
  await put('proj/.claude/agents/a.md', 'no fm\n')
  await put('proj/agents/a.md', 'no fm\n')
  const claude = await runValidate(join(base, 'proj', '.claude'))
  expect(claude).toBe(`Validating components in: ${join(base, 'proj', '.claude')}\n\nValidating skill: ${join(base, 'proj', '.claude', 'skills', 'x', 'SKILL.md')}\n\n${figures.warning} Found 1 warning:\n\n  ${figures.pointer} description: No description in frontmatter. A description helps users and Claude understand when to use this skill.\n\n${figures.tick} Validation passed with warnings\n\nexit=0`)
  expect(await runValidate(join(base, 'proj', '.claude'), { profile: 'directory' })).toContain("--profile directory needs a plugin folder, and this is a project's .claude folder, which nobody submits to the plugin directory. None of its rules were checked.")
  const project = await runValidate(join(base, 'proj'))
  expect(project).toContain(`Validating skill: ${join(base, 'proj', '.claude', 'skills', 'x', 'SKILL.md')}`)
  expect(project).not.toContain(join(base, 'proj', 'agents'))
  expect(project).not.toContain('Plugin directory checks')

  await put('only/skills/y/SKILL.md', '---\nshell: 3\n---\n')
  const skills = await runValidate(join(base, 'only', 'skills'))
  expect(skills.startsWith(`Validating components in: ${join(base, 'only', 'skills')}\n`)).toBe(true)
  expect(skills).toContain(`${figures.pointer} shell: shell must be a string, got number.`)

  await put('linked/skills/s/SKILL.md', '---\ndescription: d\n---\n')
  await mkdir(join(base, 'linked', 'real'))
  await symlink('../real', join(base, 'linked', 'skills', 'l'))
  expect(await runValidate(join(base, 'linked'))).toContain(`Validating skill: ${join(base, 'linked', 'skills')}\n\n${figures.warning} Found 1 warning:\n\n  ${figures.pointer} directory: 1 entry here is a symlink and was not read — components are read without following symlinks. A session started with --plugin-dir on this plugin follows a symlink here.`)

  expect(JSON.parse((await runValidate(join(base, 'linked'), { json: true })).replace(/\nexit=\d$/, '')).contents[0].modules).toBeNull()

  await put('regular/real/SKILL.md', '---\ndescription: d\n---\n')
  await mkdir(join(base, 'regular', 'skills', 's'), { recursive: true })
  await symlink('../../real/SKILL.md', join(base, 'regular', 'skills', 's', 'SKILL.md'))
  const regular = JSON.parse((await runValidate(join(base, 'regular'), { json: true })).replace(/\nexit=\d$/, '')).contents[0]
  expect(regular.warnings[0].message.startsWith('1 component here was not read — the path is not a regular file')).toBe(true)
  expect(regular.modules).toEqual([])

  await mkdir(join(base, 'marked', '.claude-plugin'), { recursive: true })
  await put('marked/agents/a.md', 'no fm\n')
  const marked = await runValidate(join(base, 'marked'))
  expect(marked).toContain(noFrontmatter)
  expect(marked).not.toContain('Plugin directory checks')

  await put('plain/agents/a.md', 'no fm\n')
  expect(await runValidate(join(base, 'plain'))).toContain('directory: No manifest found in directory. Expected .claude-plugin/marketplace.json or .claude-plugin/plugin.json')
})

test('a directory with no manifest validates the hooks of the plugin folders under it like official 2.1.329', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'collection-')))
  fixtureRoots.push(base)
  const noManifest = `${figures.cross} Found 1 error:\n\n  ${figures.pointer} directory: No manifest found in directory. Expected .claude-plugin/marketplace.json or .claude-plugin/plugin.json\n\n`

  await mkdir(join(base, 'cased', 'Plug', '.claude-plugin'), { recursive: true })
  await writeFile(join(base, 'cased', 'Plug', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'p', hooks: '../plug/h.json' }))
  expect(await runValidate(join(base, 'cased'))).toBe(`Validating plugin manifest: ${join(base, 'cased')}\n\n${noManifest}Validating hooks: ${join(base, 'cased', 'Plug')}\n\n${figures.cross} Found 1 error:\n\n  ${figures.pointer} Plug: "plug" and "Plug" differ only by letter case or Unicode form. macOS or Windows can open one for the other and Linux does not, so hooks can load that are not listed here. Rename so that "Plug" is the one spelling, or the names are unalike.\n\n${figures.cross} Validation failed\nexit=1`)

  await mkdir(join(base, 'linked', 'p'), { recursive: true })
  await mkdir(join(base, 'linked', 'real'), { recursive: true })
  await writeFile(join(base, 'linked', 'real', 'plugin.json'), JSON.stringify({ name: 'p' }))
  await symlink('../real', join(base, 'linked', 'p', '.claude-plugin'))
  const linked = await runValidate(join(base, 'linked'))
  expect(linked).toContain(`${noManifest}Validating hooks: ${join(base, 'linked', 'p', '.claude-plugin', 'plugin.json')}\n\n${figures.warning} Found 1 warning:\n\n  ${figures.pointer} directory: plugin.json was not read for the hooks files it names`)
  expect(linked.endsWith(`${figures.cross} Validation failed\nexit=1`)).toBe(true)

  await mkdir(join(base, 'fifo', 'c', '.claude-plugin'), { recursive: true })
  execFileSync('mkfifo', [join(base, 'fifo', 'c', '.claude-plugin', 'plugin.json')])
  expect(await runValidate(join(base, 'fifo'))).toContain(`Validating hooks: ${join(base, 'fifo', 'c', '.claude-plugin', 'plugin.json')}\n\n${figures.warning} Found 1 warning:\n\n  ${figures.pointer} directory: plugin.json was not read for the hooks files it names`)

  await mkdir(join(base, 'proj', '.claude', 'skills', 'x'), { recursive: true })
  await mkdir(join(base, 'other'), { recursive: true })
  await writeFile(join(base, 'proj', '.claude', 'skills', 'x', 'SKILL.md'), '---\ndescription: d\n---\nx\n')
  await symlink('../other', join(base, 'proj', 'lnk'))
  expect(await runValidate(join(base, 'proj'), { strict: true })).toBe(`Validating components in: ${join(base, 'proj')}\n\n${figures.tick} Validation passed\n\nexit=0`)
})
