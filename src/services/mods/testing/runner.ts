import { mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { isNativeError, isRegExp, isProxy } from 'node:util/types'
import { pathToFileURL } from 'node:url'
import * as vm from 'node:vm'
import { createPluginFromPath } from '../../../utils/plugins/pluginLoader.js'
import { validateUserConfig, type UserConfigValues } from '../../../utils/plugins/mcpbHandler.js'
import { errorMessage } from '../../../utils/errors.js'
import { createModsRuntime, type ModDiagnostic, type ModPluginInput } from '../runtime.js'
import { engineEventNouns, loadModDeclaration } from '../loader.js'
import type { ModDeclaration, ModInput, ModContinuation, ModTier, ModRegistration } from '../types.js'
import type { ModRenderComponent, ModRenderInput, ModRenderSite, ModRenderSurface, ModUiCallback } from '../ui.js'
import { createModUiRealm } from '../uiRealm.js'
import { expect } from './expect.js'
import { createMock } from './mock.js'
import { modStateLibrarySource } from '../stateLibrary.js'
import { createModHookStream, createModProcessStream } from '../protocol.js'
import { isModBroadEventPattern, isModEventPattern, normalizeModMatcher } from '../matcher.js'
import { HOOK_EVENTS } from '../../../entrypoints/sdk/coreTypes.js'
import { runWithDeadline, type DeadlineClock } from './deadline.js'

export type PluginTestCaseResult = {
  name: string
  durationMs: number
  failure?: string
}
export type PluginTestFileResult = {
  file: string
  tests: PluginTestCaseResult[]
  loadFailure?: string
}
export type PluginTestResult = {
  files: PluginTestFileResult[]
  passed: number
  failed: number
  durationMs: number
}

type TestBody = ($: Record<string, unknown>, on: TestOn) => unknown
type InlinePlugin = { name: string; tier?: Exclude<ModTier, 'core'>; register: (...args: unknown[]) => unknown }
type TestOptions = { plugins?: readonly InlinePlugin[]; options?: UserConfigValues; timeoutMs?: number }
type TestCase = { name: string; body: TestBody; timeout: number; options: TestOptions }
type TestHook = {
  event: string
  matcher: NonNullable<ModRegistration['matcher']>
  handler: (engine: Record<string, unknown>, input: ModInput, next: TestNext) => unknown
}
type TestNext = ModContinuation
type TestClause = { event: string; rest: unknown[]; caught?: unknown }
type TestRegistration = Readonly<{ catch: (handler: unknown) => void }>
type TestOn = (event: string, ...rest: unknown[]) => TestRegistration

// The kit stores clauses during preparation; the production registrar checks them at load.
function replayTestClause(runtime: ReturnType<typeof createModsRuntime>, clause: TestClause, id: number): void {
  const {event, rest, caught} = clause
  const held = (handler:unknown):unknown => typeof handler === 'function' && Object.prototype.toString.call(handler) !== '[object AsyncGeneratorFunction]'
    ? async (engine:Record<string,unknown>, input:ModInput, next:TestNext) => await (handler as TestHook['handler'])(engine,input,next)
    : handler
  const callback = held(rest.at(-1))
  const isCustomExact = !isModBroadEventPattern(event) && !event.startsWith('!') && !engineEventNouns.has(event.split('.')[0]!)
  let hookIsStream = false
  const checkHandler = (handler: unknown, catching: boolean): TestHook['handler'] => {
    if (typeof handler !== 'function' || isProxy(handler))
      throw new TypeError(catching ? 'Invalid hook catch registration: takes a function' : 'Invalid hook registration: takes a function')
    const tag = Object.prototype.toString.call(handler)
    const isAsyncGen = tag === '[object AsyncGeneratorFunction]'
    const isSyncGen = tag === '[object GeneratorFunction]'
    if (isSyncGen)
      throw new TypeError(catching ? 'Invalid hook catch registration: generator hooks require exact turn.step or process.spawn' : 'Invalid hook registration: generator hooks require exact turn.step or process.spawn')
    if (catching) {
      if (isAsyncGen !== hookIsStream)
        throw new TypeError('Invalid hook catch registration: generator hooks require exact turn.step or process.spawn')
    } else if (event === 'turn.step' || event === 'process.spawn') {
      if (!isAsyncGen)
        throw new TypeError('Invalid hook registration: generator hooks require exact turn.step or process.spawn')
      hookIsStream = true
    } else if (isCustomExact) {
      hookIsStream = isAsyncGen
    } else if (isAsyncGen) {
      throw new TypeError('Invalid hook registration: generator hooks require exact turn.step or process.spawn')
    }
    return handler as TestHook['handler']
  }
  if (!isModEventPattern(event)) throw new TypeError('Invalid hook registration event')
  const hook = checkHandler(callback, false)
  const matcher = rest.length === 1 || rest[0] === undefined ? {} : normalizeModMatcher(structuredClone(rest[0]))
  if (!matcher || typeof matcher !== 'object' || Array.isArray(matcher) || isRegExp(matcher))
    throw new TypeError('Invalid registration matcher')
  if (caught !== undefined && event === 'engine.create')
    throw new TypeError('Invalid hook catch registration: engine.create has no budget')
  const catcher = caught === undefined ? undefined : checkHandler(held(caught), true)
  const wrap = (callback: TestHook['handler']): TestHook['handler'] => (engine, input, next) => {
    const result = callback(engine, input, next)
    // Render validation requires host-realm plain data, not VM prototypes.
    return next.event === 'ui.render' ? Promise.resolve(result).then(value => structuredClone(value)) : result
  }
  runtime.registerHostCallback({
    tier:'core', registration:{id, event, matcher:matcher as TestHook['matcher'], hasCatch:catcher !== undefined, ...(hookIsStream ? {isStream:true} : {})},
  }, wrap(hook), catcher && wrap(catcher))
}

type TimerHandle = ReturnType<typeof setTimeout>
type TestRegistry = {
  tests: TestCase[]
  suite: string[]
  tier: ModTier
  timers: Set<TimerHandle>
}

type ElementQuery = { type?: string; key?: string; text?: string | RegExp; in?: string }
type FoundElement = {
  type: string
  key: string | undefined
  props: Record<string, unknown>
  text: string
  children: unknown[]
}

type MountedUi = {
  readonly surface: ModRenderSurface
  key(...args: Parameters<ModRenderSite['key']>): Promise<void>
  pointer(...args: Parameters<ModRenderSite['pointer']>): Promise<void>
  resize(...args: Parameters<ModRenderSite['resize']>): Promise<void>
  post(...args: Parameters<ModRenderSite['post']>): Promise<void>
  advance(...args: Parameters<ModRenderSite['advance']>): Promise<void>
  press(target: { key: string; plugin?: string; link?: { href: string } }): Promise<unknown>
  input(target: { key: string; text: string; kind?: 'change' | 'submit'; plugin?: string }): Promise<unknown>
  select(target: { key: string; value: string; plugin?: string }): Promise<unknown>
  drawn(scope?: { in?: string }): Promise<unknown>
  find(query: ElementQuery): Promise<FoundElement | undefined>
  findAll(query: ElementQuery): Promise<FoundElement[]>
  redraw(props?: ModInput): Promise<void>
  unmount(): Promise<void>
}

const RESULT_MARKER = '__CLAUDE_PLUGIN_TEST_RESULT__'
const tiers: readonly ModTier[] = ['prepend', 'user', 'append', 'builtin', 'core']

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function failure(error: unknown): string {
  if (!isNativeError(error) || !error.stack) return errorMessage(error)
  const stack = error.stack
  return error.message && !stack.includes(error.message)
    ? `${error.name}: ${error.message}\n${stack}`
    : stack
}

async function filesUnder(root: string): Promise<string[]> {
  const output: string[] = []
  async function visit(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== '.claude-test-environment') await visit(path)
      }
      else if (entry.isFile() && /(?:^|\.)test\.(?:[cm]?[jt]sx?)$/.test(entry.name)) output.push(path)
    }
  }
  await visit(root)
  return output
}

async function pluginInput(pluginRoot: string, tier: ModTier, values: UserConfigValues = {}): Promise<ModPluginInput> {
  const { plugin, errors } = await createPluginFromPath(
    pluginRoot,
    `${pluginRoot}@test`,
    true,
    pluginRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? 'plugin',
  )
  if (errors.length) throw new Error(errors.map(error => JSON.stringify(error)).join('\n'))
  const entrypoints = [...new Set((plugin.hookModules ?? []).flatMap(group =>
    group.paths.map(path => resolve(dirname(group.configPath), path)),
  ))]
  if (!entrypoints.length) throw new Error(`Plugin has no Mods hook modules: ${pluginRoot}`)
  const schema = plugin.manifest.userConfig ?? {}
  const options = Object.fromEntries(Object.entries(schema).flatMap(([key, field]) => {
    const value = values[key] ?? field.default
    return value === undefined ? [] : [[key, value]]
  }))
  const validation = validateUserConfig(options, schema)
  if (!validation.valid) throw new Error(validation.errors.join('\n'))
  return {
    options,
    name: plugin.name,
    storageId: `${plugin.name}@test`,
    version: plugin.manifest.version,
    pluginRoot,
    entrypoints,
    tier,
  }
}

function createRegistry(): TestRegistry {
  return { tests: [], suite: [], tier: 'user', timers: new Set() }
}

async function loadTestFile(
  file: string,
  root: string,
  registry: TestRegistry,
  settleRef: { current?: () => Promise<void> },
): Promise<void> {
  const testUiRealm = createModUiRealm('claude-code/testing', isProxy)
  const context = vm.createContext({
    AbortController,
    AbortSignal,
    ArrayBuffer,
    BigInt,
    Blob,
    Boolean,
    Buffer,
    DataView,
    Date,
    Error,
    Float32Array,
    Float64Array,
    Fragment: testUiRealm.Fragment,
    Int8Array,
    Int16Array,
    Int32Array,
    JSON,
    Map,
    Math,
    Number,
    Object,
    Promise,
    RegExp,
    Set,
    String,
    Symbol,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    Uint8Array,
    Uint8ClampedArray,
    Uint16Array,
    Uint32Array,
    atob,
    btoa,
    console,
    crypto,
    h: testUiRealm.h,
    performance,
    queueMicrotask,
    structuredClone,
    clearInterval: (handle: TimerHandle) => { registry.timers.delete(handle); clearInterval(handle) },
    clearTimeout: (handle: TimerHandle) => { registry.timers.delete(handle); clearTimeout(handle) },
    setInterval: (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      const handle = setInterval(callback, delay, ...args)
      registry.timers.add(handle)
      return handle
    },
    setTimeout: (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      const handle = setTimeout(() => { registry.timers.delete(handle); callback(...args) }, delay)
      registry.timers.add(handle)
      return handle
    },
  })
  const testing = new vm.SyntheticModule(
    ['describe', 'test', 'expect', 'mock', 'tier'],
    function () {
      const describe = (name: string, body: () => void) => {
        registry.suite.push(name)
        try { body() } finally { registry.suite.pop() }
      }
      const test = (name: string, ...rest: [TestBody] | [Record<string, unknown>, TestBody]) => {
        const options = rest.length === 2 ? rest[0] : {}
        const body = rest.length === 2 ? rest[1] : rest[0]
        if (typeof name !== 'string' || typeof body !== 'function' || !isRecord(options))
          throw new TypeError('test requires (name, body) or (name, options, body)')
        for (const key of Object.keys(options)) {
          if (!['timeoutMs', 'plugins', 'options'].includes(key)) throw new Error(`test option ${key} is not supported`)
        }
        if (options.options !== undefined && !isRecord(options.options)) throw new TypeError('test options must be an object')
        if (options.plugins !== undefined && (!Array.isArray(options.plugins) || options.plugins.some(plugin =>
          !isRecord(plugin) || typeof plugin.name !== 'string' || !plugin.name || typeof plugin.register !== 'function' ||
          (plugin.tier !== undefined && (plugin.tier === 'core' || !tiers.includes(plugin.tier as ModTier))))))
          throw new TypeError('test plugins require name, register and a non-core tier')
        const timeout = options.timeoutMs ?? 5_000
        if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0)
          throw new TypeError('timeoutMs must be a positive finite number')
        registry.tests.push({
          name: [...registry.suite, name].join(' > '),
          body,
          timeout,
          options: options as TestOptions,
        })
      }
      const tier = (value: ModTier) => {
        if (value === 'core' || !tiers.includes(value)) throw new TypeError(`Unknown plugin test tier: ${String(value)}`)
        registry.tier = value
      }
      this.setExport('describe', describe)
      this.setExport('test', test)
      this.setExport('expect', expect)
      this.setExport('tier', tier)
      this.setExport('mock', createMock({ settle: () => settleRef.current?.() ?? Promise.resolve() }))
    },
    { context, identifier: 'claude-code/testing' },
  )
  const state = new vm.SourceTextModule(modStateLibrarySource, { context, identifier: 'claude-code' })
  await state.link(() => { throw new Error('Unexpected state library import') })

  const inside = (path: string) => {
    const child = relative(root, path)
    return child === '' || child !== '..' && !child.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
  }
  const transpilers = {
    ts: new Bun.Transpiler({ loader: 'ts' }),
    tsx: new Bun.Transpiler({
      loader: 'tsx',
      tsconfig: JSON.stringify({
        compilerOptions: {
          jsx: 'react',
          jsxFactory: 'h',
          jsxFragmentFactory: 'Fragment',
        },
      }),
    }),
    js: new Bun.Transpiler({ loader: 'js' }),
  }
  const instantiated = new Map<string, Promise<vm.Module>>()
  async function resolveTestImport(referencingPath: string, specifier: string): Promise<string> {
    if (!specifier.startsWith('.') && !isAbsolute(specifier))
      throw new Error(`Unsupported test import: ${specifier}`)
    const base = resolve(dirname(referencingPath), specifier)
    const candidates = /\.[cm]?js$/i.test(base)
      ? (() => {
          const stem = base.replace(/\.[cm]?js$/i, '')
          return [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`]
        })()
      : /\.jsx$/i.test(base)
        ? [base, `${base.slice(0, -4)}.tsx`]
        : [
            base,
            `${base}.ts`,
            `${base}.tsx`,
            `${base}.js`,
            `${base}.mjs`,
            join(base, 'index.ts'),
            join(base, 'index.tsx'),
            join(base, 'index.js'),
          ]
    for (const candidate of candidates) {
      try {
        const info = await stat(candidate)
        if (!info.isFile()) continue
        const canonical = await realpath(candidate)
        if (!inside(canonical)) throw new Error(`Test import escapes plugin root: ${candidate}`)
        return canonical
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') continue
        throw error
      }
    }
    throw new Error(`Cannot resolve test import ${specifier}`)
  }
  function instantiate(canonical: string): Promise<vm.Module> {
    const known = instantiated.get(canonical)
    if (known) return known
    if (!inside(canonical)) return Promise.reject(new Error(`Test import escapes plugin root: ${canonical}`))
    const pending = (async () => {
      const source = await readFile(canonical, 'utf8')
      const syntax = canonical.endsWith('.tsx') || canonical.endsWith('.jsx')
        ? 'tsx'
        : canonical.endsWith('.ts') || canonical.endsWith('.mts') || canonical.endsWith('.cts')
          ? 'ts'
          : 'js'
      const transformed = await transpilers[syntax].transform(source)
      return new vm.SourceTextModule(transformed, {
        context,
        identifier: pathToFileURL(canonical).href,
        initializeImportMeta(meta) { meta.url = pathToFileURL(canonical).href },
      })
    })()
    instantiated.set(canonical, pending)
    return pending
  }
  const entryCanonical = await realpath(file)
  const entry = await instantiate(entryCanonical)
  await entry.link(async (specifier, referencing) => {
    if (specifier === 'claude-code/testing') return testing
    if (specifier === 'claude-code') return state
    const resolved = await resolveTestImport(new URL(referencing.identifier).pathname, specifier)
    return instantiate(resolved)
  })
  await entry.evaluate()
}

function* elementNodes(tree: unknown): Generator<Record<string, unknown> & { type: string }> {
  if (Array.isArray(tree)) {
    for (const child of tree) yield* elementNodes(child)
  } else if (isRecord(tree) && typeof tree.type === 'string') {
    yield tree as Record<string, unknown> & { type: string }
    if (Array.isArray(tree.children)) yield* elementNodes(tree.children)
  }
}

function describeElement(node: Record<string, unknown> & { type: string }): FoundElement {
  const props = structuredClone(isRecord(node.props) ? node.props : {})
  const children: unknown[] = []
  let text = ''
  for (const child of Array.isArray(node.children) ? node.children : []) {
    if (typeof child === 'string') {
      children.push(child)
      text += child
    } else if (isRecord(child) && typeof child.type === 'string') {
      const description = describeElement(child as Record<string, unknown> & { type: string })
      children.push({type: description.type, props: description.props, children: description.children})
      text += description.text
    }
  }
  const shown = node.type === 'Button' || node.type === 'Link' ? props.label
    : node.type === 'Markdown' ? props.text : node.type === 'Code' ? props.source
    : node.type === 'Input' ? props.value : undefined
  if (typeof shown === 'string' && children.length === 0) text = shown
  return { type: node.type, key: typeof props.key === 'string' ? props.key : undefined, props, text, children }
}

function queryElements(tree: unknown, query: ElementQuery): FoundElement[] {
  if (!isRecord(query)) throw new TypeError('UI element query must be an object')
  if (query.text !== undefined && typeof query.text !== 'string' && !isRegExp(query.text))
    throw new TypeError('UI element query text must be a string or RegExp')
  const pattern = isRegExp(query.text) ? new RegExp(query.text.source, query.text.flags) : undefined
  const found: FoundElement[] = []
  for (const node of elementNodes(tree)) {
    const props = isRecord(node.props) ? node.props : {}
    if (query.type !== undefined && node.type !== query.type || query.key !== undefined && props.key !== query.key) continue
    const element = describeElement(node)
    if (typeof query.text === 'string' && !element.text.includes(query.text)) continue
    if (pattern) {
      pattern.lastIndex = 0
      if (!pattern.test(element.text)) continue
    }
    found.push(element)
  }
  return found
}

type ActiveSiteRecord = {
  surface: string
  requestId: string
  site: ModRenderSite
  getTree(): unknown
  getDrawing(): number
}

type RenderSiteRecord = {
  surface: string
  requestId: string
  site: ModRenderSite
  lastRequest: ModRenderInput
  tree: unknown
  drawing: number
  activeRecord: ActiveSiteRecord
}

function uiHelper(runtime: ReturnType<typeof createModsRuntime>, mounts: Set<MountedUi>) {
  const invalidations = new Set<Promise<void>>()
  const activeSites = new Set<ActiveSiteRecord>()
  const renderSites = new Map<string, RenderSiteRecord>()
  // State invalidations are fire-and-forget in production; acts await their actual drawings.
  function trackInvalidation<Args extends unknown[]>(original: (...args: Args) => Promise<void>) {
    return (...args: Args): Promise<void> => {
      const pending = original(...args)
      invalidations.add(pending)
      void pending.then(() => invalidations.delete(pending), () => invalidations.delete(pending))
      return pending
    }
  }
  runtime.ui.invalidate = trackInvalidation(runtime.ui.invalidate.bind(runtime.ui))
  runtime.ui.invalidateInstance = trackInvalidation(runtime.ui.invalidateInstance.bind(runtime.ui))

  async function settleUi(): Promise<void> {
    await runtime.settle()
    while (invalidations.size) await Promise.all([...invalidations])
  }

  async function interactTarget(
    type: 'Button' | 'Markdown' | 'Input' | 'Select',
    target: Record<string, unknown>,
    interaction: 'press' | 'link.press' | 'input.change' | 'input.submit' | 'select',
    value?: string,
  ): Promise<unknown> {
    if (!isRecord(target) || typeof target.plugin !== 'string' || !target.plugin ||
        typeof target.key !== 'string' || !target.key) {
      throw new TypeError(`UI ${type} target requires plugin and key`)
    }
    if (target.requestId !== undefined && typeof target.requestId !== 'string')
      throw new TypeError('UI target requestId must be a string')
    if (target.surface !== undefined && typeof target.surface !== 'string')
      throw new TypeError('UI target surface must be a string')
    await settleUi()
    const matches: { site: ModRenderSite; callback: ModUiCallback; drawing: number }[] = []
    for (const record of activeSites) {
      if (target.requestId !== undefined && record.requestId !== target.requestId) continue
      if (target.surface !== undefined && record.surface !== target.surface) continue
      const tree = record.getTree()
      if (tree === undefined) continue
      for (const node of elementNodes(tree)) {
        if (node.type === type && isRecord(node.props) && node.props.key === target.key &&
            isRecord(node.press) && node.press.plugin === target.plugin) {
          matches.push({ site: record.site, callback: node.press as ModUiCallback, drawing: record.getDrawing() })
        }
      }
    }
    if (matches.length === 0) throw new Error(`UI ${type} not found: ${target.plugin}:${target.key}`)
    if (matches.length > 1) throw new Error(`UI ${type} is ambiguous across multiple drawings: ${target.plugin}:${target.key}`)
    const match = matches[0]!
    const result = await match.site.interact(match.drawing, match.callback, interaction, target.key, value)
    await settleUi()
    return structuredClone(result)
  }

  return {
    async mount(rawInput: (Omit<ModRenderInput, 'requestId'> & { requestId?: string; plugin?: string }) | ModRenderComponent, rawProps: ModInput = {}): Promise<MountedUi> {
      const input = structuredClone(rawInput)
      const props = structuredClone(rawProps)
      const request: ModRenderInput = typeof input === 'string'
        ? { surface: 'terminal', component: input, requestId: `test-${mounts.size + 1}`, props }
        : { ...input, requestId: input.requestId ?? `test-${mounts.size + 1}` }
      const defaultPlugin = typeof input === 'string' ? undefined : input.plugin
      delete (request as ModRenderInput & { plugin?: string }).plugin
      let tree: unknown
      let drawing = 0
      let resolveDrawn: (() => void) | undefined
      const drawn = new Promise<void>(resolve => { resolveDrawn = resolve })
      let disposed = false
      const site: ModRenderSite = await runtime.ui.mount(request, {
        surface: request.surface as ModRenderSurface,
        clientClock: 'manual',
        render(nextTree, nextDrawing) { tree = nextTree; drawing = nextDrawing; resolveDrawn?.(); resolveDrawn = undefined },
        unmount() { tree = undefined; resolveDrawn?.(); resolveDrawn = undefined },
      })
      const activeRecord: ActiveSiteRecord = {
        surface: request.surface,
        requestId: request.requestId,
        site,
        getTree: () => site.getTree(),
        getDrawing: () => drawing,
      }
      activeSites.add(activeRecord)
      async function act<T>(operation: () => Promise<T>): Promise<T> {
        if (disposed) throw new Error('UI mount is unmounted')
        const result = await operation()
        while (invalidations.size) await Promise.all([...invalidations])
        return result
      }
      async function interact(callback: ModUiCallback, kind: Parameters<ModRenderSite['interact']>[2], key: string, value?: string) {
        return act(() => site.interact(drawing, callback, kind, key, value))
      }
      function callbackFor(target: { key: string; plugin?: string }, type: string): ModUiCallback {
        if (disposed) throw new Error('UI mount is unmounted')
        const plugin = target.plugin ?? defaultPlugin
        const node = [...elementNodes(tree)].find(node => node.type === type && isRecord(node.props) && node.props.key === target.key &&
          isRecord(node.press) && (plugin === undefined || node.press.plugin === plugin))
        if (!node) throw new Error(`UI ${type} not found: ${target.key}`)
        return node.press as ModUiCallback
      }
      function readTree(scope?: { in?: string }): unknown {
        const result = site.getTree(scope)
        if (scope?.in !== undefined && result === undefined) throw new Error(`Client not found: ${scope.in}`)
        return result
      }
      const mounted: MountedUi = {
        surface: request.surface,
        key(...args) { return act(() => site.key(...structuredClone(args))) },
        pointer(...args) { return act(() => site.pointer(...structuredClone(args))) },
        resize(...args) { return act(() => site.resize(...structuredClone(args))) },
        post(...args) { return act(() => site.post(...structuredClone(args))) },
        advance(...args) { return act(() => site.advance(...args)) },
        async press(target) {
          const callback = callbackFor(target, target.link === undefined ? 'Button' : 'Markdown')
          return interact(callback, target.link === undefined ? 'press' : 'link.press', target.key, target.link?.href)
        },
        async input(target) {
          const callback = callbackFor(target, 'Input')
          const kind = target.kind ?? 'submit'
          if (kind !== 'change' && kind !== 'submit') throw new TypeError('UI input kind must be change or submit')
          return interact(callback, `input.${kind}`, target.key, target.text)
        },
        async select(target) {
          return interact(callbackFor(target, 'Select'), 'select', target.key, target.value)
        },
        async drawn(scope) {
          if (disposed) throw new Error('UI mount is unmounted')
          await drawn
          await runtime.settle()
          while (invalidations.size) await Promise.all([...invalidations])
          if (disposed) throw new Error('UI mount is unmounted')
          return structuredClone(readTree(scope))
        },
        async find(query) {
          if (disposed) throw new Error('UI mount is unmounted')
          if (!isRecord(query)) throw new TypeError('UI element query must be an object')
          await runtime.settle()
          while (invalidations.size) await Promise.all([...invalidations])
          if (disposed) throw new Error('UI mount is unmounted')
          return queryElements(readTree(query), query)[0]
        },
        async findAll(query) {
          if (disposed) throw new Error('UI mount is unmounted')
          if (!isRecord(query)) throw new TypeError('UI element query must be an object')
          await runtime.settle()
          while (invalidations.size) await Promise.all([...invalidations])
          if (disposed) throw new Error('UI mount is unmounted')
          return queryElements(readTree(query), query)
        },
        async redraw(nextProps = request.props) {
          if (disposed) throw new Error('UI mount is unmounted')
          request.props = structuredClone(nextProps)
          await site.update(request)
        },
        async unmount() {
          if (disposed) return
          disposed = true
          mounts.delete(mounted)
          activeSites.delete(activeRecord)
          await site.dispose()
        },
      }
      mounts.add(mounted)
      await drawn
      return mounted
    },
    async render(rawInput: ModRenderInput): Promise<unknown> {
      const request = structuredClone(rawInput)
      const key = isRecord(request) && typeof request.surface === 'string' &&
        typeof request.component === 'string' && typeof request.requestId === 'string'
        ? `${request.surface}\0${request.component}\0${request.requestId}`
        : undefined
      const existing = key === undefined ? undefined : renderSites.get(key)
      if (existing) {
        const previousRequest = existing.lastRequest
        existing.lastRequest = request
        try {
          await existing.site.update(request, true)
        } catch (error) {
          existing.lastRequest = previousRequest
          throw error
        }
        await settleUi()
        return structuredClone(existing.tree)
      }
      const record: RenderSiteRecord = {
        surface: typeof request?.surface === 'string' ? request.surface : '',
        requestId: typeof request?.requestId === 'string' ? request.requestId : '',
        site: undefined as unknown as ModRenderSite,
        lastRequest: request,
        tree: undefined,
        drawing: 0,
        activeRecord: undefined as unknown as ActiveSiteRecord,
      }
      const site = await runtime.ui.mount(request, {
        surface: request?.surface as ModRenderSurface,
        externalClients: true,
        render(nextTree, nextDrawing) { record.tree = nextTree; record.drawing = nextDrawing },
        invalidate() {
          const work = record.site.update(record.lastRequest, true)
          invalidations.add(work)
          void work.then(() => invalidations.delete(work), () => invalidations.delete(work))
        },
        unmount() { record.tree = undefined },
      })
      record.site = site
      record.activeRecord = {
        surface: record.surface,
        requestId: record.requestId,
        site,
        getTree: () => record.tree,
        getDrawing: () => record.drawing,
      }
      activeSites.add(record.activeRecord)
      if (key !== undefined) renderSites.set(key, record)
      await settleUi()
      return structuredClone(record.tree)
    },
    async press(rawTarget: unknown): Promise<unknown> {
      const target = structuredClone(rawTarget) as Record<string, unknown>
      if (isRecord(target) && target.link !== undefined) {
        if (!isRecord(target.link) || typeof target.link.href !== 'string')
          throw new TypeError('UI link target requires { href: string }')
        return interactTarget('Markdown', target, 'link.press', target.link.href)
      }
      return interactTarget('Button', target, 'press')
    },
    async input(rawTarget: unknown): Promise<unknown> {
      const target = structuredClone(rawTarget) as Record<string, unknown>
      if (!isRecord(target) || typeof target.text !== 'string')
        throw new TypeError('UI input target requires a string text')
      const kind = target.kind ?? 'submit'
      if (kind !== 'change' && kind !== 'submit')
        throw new TypeError('UI input kind must be change or submit')
      return interactTarget('Input', target, `input.${kind}`, target.text)
    },
    async select(rawTarget: unknown): Promise<unknown> {
      const target = structuredClone(rawTarget) as Record<string, unknown>
      if (!isRecord(target) || typeof target.value !== 'string')
        throw new TypeError('UI select target requires a string value')
      return interactTarget('Select', target, 'select', target.value)
    },
    async disposeRenderSites(): Promise<void> {
      const sites = [...renderSites.values()]
      renderSites.clear()
      for (const entry of sites) activeSites.delete(entry.activeRecord)
      await Promise.all(sites.map(entry => entry.site.dispose()))
    },
  }
}

function createEngine(
  runtime: ReturnType<typeof createModsRuntime>,
  initialize: () => Promise<void>,
  isStarted: () => boolean,
  ui: ReturnType<typeof uiHelper>,
  session: { sessionId: string; cwd: string; surface: ModRenderSurface | null; isInteractive: boolean },
  signal: AbortSignal,
  track: <T>(operation: () => Promise<T>) => Promise<T>,
): Record<string, unknown> {
  const uiMethods = new Set(['mount', 'render', 'press', 'input', 'select'])
  const engine: Record<string, unknown> = new Proxy({}, {
    get(_target, noun: string) {
      if (noun === 'classic') return new Proxy({}, {
        get: (_noun, event: string) => event !== 'PreToolUse' && (HOOK_EVENTS as readonly string[]).includes(event)
          ? (input: ModInput = {}) => capability(`classic.${event}`)({
              session_id: session.sessionId, transcript_path: '', cwd: session.cwd,
              ...structuredClone(input), hook_event_name: event,
            })
          : undefined,
      })
      if (noun === 'ui') return new Proxy(ui, {
        get(target, method: string) {
          if (uiMethods.has(method)) {
            const fn = target[method as keyof typeof target] as (...args: unknown[]) => Promise<unknown>
            return (...args: unknown[]) => track(async () => {
              await initialize()
              signal.throwIfAborted()
              return fn(...args)
            })
          }
          return capability(`ui.${method}`)
        },
      })
      return new Proxy({}, { get: (_noun, method: string) => capability(`${noun}.${method}`) })
    },
  })
  return engine

  function capability(event: string) {
    if (event === 'session.start') return (rawInput: ModInput = {}) => {
      const normalized = (rawInput === undefined ? {} : structuredClone(rawInput)) as ModInput
      if (normalized !== undefined && !isRecord(normalized))
        throw new TypeError('session.start input must be an object')
      const wasStarted = isStarted()
      if (typeof normalized.cwd === 'string') session.cwd = normalized.cwd
      if (normalized.surface === null || normalized.surface === 'terminal' ||
          normalized.surface === 'desktop' || normalized.surface === 'mobile' || normalized.surface === 'vscode')
        session.surface = normalized.surface as ModRenderSurface | null
      if (typeof normalized.isInteractive === 'boolean') session.isInteractive = normalized.isInteractive
      const init = initialize()
      return track(async () => {
        await init
        signal.throwIfAborted()
        if (!wasStarted) {
          await runtime.settle()
          return { cwd: session.cwd }
        }
        return runtime.dispatch(
          event,
          { cwd: session.cwd, surface: session.surface, isInteractive: session.isInteractive, ...normalized },
          async rewritten => ({ cwd: typeof rewritten.cwd === 'string' ? rewritten.cwd : session.cwd }),
          { origin: { plugin: 'engine', tier: 'core' }, signal },
        )
      })
    }
    if (event === 'turn.step' || event === 'process.spawn') return (rawInput: ModInput = {}) => {
      const input = structuredClone(rawInput)
      let pending: Promise<ReturnType<typeof runtime.stream>> | undefined
      let closedBeforeStart = false
      const start = () => pending ??= track(async () => {
        await initialize()
        signal.throwIfAborted()
        return runtime.stream(event, input,
          // eslint-disable-next-line require-yield -- A rejecting terminal emits no chunks.
          async function* () { throw new Error(`Unhandled plugin test event: ${event}`) },
          { origin: {plugin:'engine', tier:'core'}, signal },
        )
      })
      const wrap = event === 'process.spawn' ? createModProcessStream : createModHookStream
      const stream = wrap(async (method, value) => {
        // Like the kit's async generator, return/throw before next never enter its body.
        if (!pending) {
          closedBeforeStart = true
          if (method === 'throw') throw value
          return {done:true, value}
        }
        return (await pending)[method](value)
      })
      const next = stream.next.bind(stream)
      // An async generator enters synchronously at first next(), before its first await.
      stream.next = value => { if (!closedBeforeStart) start(); return next(value) }
      return stream
    }
    return (rawInput: ModInput = {}) => {
      const input = structuredClone(rawInput)
      return track(async () => {
        await initialize()
        signal.throwIfAborted()
        return runtime.dispatch(event, input, async () => { throw new Error(`Unhandled plugin test event: ${event}`) }, { origin: {plugin:'engine', tier:'core'}, signal })
      })
    }
  }

}

export async function runPluginTestFile(
  pluginRoot: string, file: string, options: { deadlineClock?: DeadlineClock } = {},
): Promise<PluginTestFileResult> {
  const root = await realpath(resolve(pluginRoot))
  const target = await realpath(resolve(file))
  const child = relative(root, target)
  if (child === '..' || child.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`))
    throw new Error(`Test file is outside plugin root: ${file}`)
  const registry = createRegistry()
  const settleRef: { current?: () => Promise<void> } = {}
  const tests: PluginTestCaseResult[] = []
  try {
    await loadTestFile(target, root, registry, settleRef)
  } catch (error) {
    for (const handle of registry.timers) { clearTimeout(handle); clearInterval(handle) }
    registry.timers.clear()
    return { file: target, tests: [], loadFailure: failure(error) }
  }
  const cachedBaseInputs = new Map<string, Promise<ModPluginInput>>()
  const getBaseInput = (optionsValue: UserConfigValues | undefined): Promise<ModPluginInput> => {
    const key = JSON.stringify([registry.tier, optionsValue ?? {}])
    let pending = cachedBaseInputs.get(key)
    if (!pending) {
      pending = (async () => {
        const base = await pluginInput(root, registry.tier, optionsValue)
        let declaration: ModDeclaration | undefined
        try {
          declaration = await loadModDeclaration(base)
        } catch {
          // Leave declaration unset so runtime.reconcile reports loadFailed inside the test case.
        }
        return declaration ? { ...base, declaration } : base
      })()
      cachedBaseInputs.set(key, pending)
    }
    return pending
  }
  if (registry.tests.length) {
    const seenKeys = new Set<string>()
    for (const item of registry.tests) {
      const key = JSON.stringify([registry.tier, item.options.options ?? {}])
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      await getBaseInput(item.options.options).catch(() => {})
    }
  }
  for (const item of registry.tests) {
    const startedAt = performance.now()
    const messages: string[] = []
    const diagnostics: ModDiagnostic[] = []
    const asynchronous: unknown[] = []
    let registrationId = 0
    const mounts = new Set<MountedUi>()
    let initialization: Promise<void> | undefined
    let inlineRoot: string | undefined
    let createdInlineDirectory = false
    const lifetime = new AbortController()
    const operations = new Set<Promise<unknown>>()
    const track = <T>(operation: () => Promise<T>): Promise<T> => {
      let abort: () => void
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(lifetime.signal.reason)
        lifetime.signal.addEventListener('abort', abort, { once: true })
        if (lifetime.signal.aborted) abort()
      })
      const pending = Promise.race([operation(), cancelled]).finally(() => {
        lifetime.signal.removeEventListener('abort', abort)
        operations.delete(pending)
      })
      operations.add(pending)
      return pending
    }
    const runtime = createModsRuntime({ testing: true, onDiagnostic: event => diagnostics.push(event), services: { appendMessage: () => {} } })
    const ui = uiHelper(runtime, mounts)
    const session: { cwd: string; surface: ModRenderSurface | null; isInteractive: boolean; sessionId: string } = {
      cwd: root,
      surface: 'terminal',
      isInteractive: true,
      sessionId: `plugin-test-${Date.now()}`,
    }
    // The test's tool mocks are core hooks too; register the classic bridge before them.
    runtime.registerHostCallback({
      tier: 'core',
      registration: { id: ++registrationId, event: 'tool.call', matcher: {}, hasCatch: false },
    }, async (_engine, input, next) => {
      const result = await runtime.dispatch('classic.PreToolUse', input, async () => ({}), {
        origin: { plugin: 'engine', tier: 'core' }, signal: next.signal,
      })
      if (isRecord(result) && typeof result.deny === 'string')
        return { isError: true, result: undefined, text: result.deny }
      if (isRecord(result) && isRecord(result.updatedInput)) {
        const args = result.updatedInput
        const reserved = ['tool', 'tool_use_id', 'agentId', 'consent', '$shadowed']
        const shadowed = Object.fromEntries(reserved.filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]]))
        const replacement: ModInput = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'agentId' && key !== 'consent'))
        replacement.tool = input.tool
        replacement.tool_use_id = input.tool_use_id
        if (Object.keys(shadowed).length) replacement.$shadowed = shadowed
        for (const key of ['agentId', 'consent']) if (Object.hasOwn(input, key)) replacement[key] = input[key]
        return next(replacement)
      }
      return next(input)
    })
    const reject = (reason: unknown) => asynchronous.push(reason)
    const crash = (reason: unknown) => asynchronous.push(reason)
    process.on('unhandledRejection', reject)
    process.on('uncaughtException', crash)
    try {
      let started = false
      settleRef.current = async () => {
        if (started && initialization) {
          await initialization
          await runtime.settle()
        }
      }
      const clauses: TestClause[] = []
      const initialize = () => {
        lifetime.signal.throwIfAborted()
        started = true
        return initialization ??= (async () => {
          for (const clause of clauses) replayTestClause(runtime, clause, ++registrationId)
          // No settings shell hooks run in tests; an unhandled classic chain is empty.
          runtime.registerHostCallback({
            tier: 'core',
            registration: { id: ++registrationId, event: 'classic.*', matcher: {}, hasCatch: false },
          }, () => ({}))
          const plugins = [{ ...await getBaseInput(item.options.options) }]
          if (item.options.plugins?.length) {
            const directory = process.env.CLAUDE_CODE_PLUGIN_TEST_DIRECTORY ?? join(root, '.claude-test-environment')
            createdInlineDirectory = await mkdir(directory, { recursive: true }) !== undefined
            inlineRoot = await mkdtemp(join(directory, 'inline-'))
            for (const [index, plugin] of item.options.plugins.entries()) {
              if (plugins.some(input => input.name === plugin.name)) throw new Error(`Duplicate test plugin: ${plugin.name}`)
              const entrypoint = join(inlineRoot, `${index}.ts`)
              const source = Function.prototype.toString.call(plugin.register)
              // Object methods need a function keyword; arrows and function expressions do not.
              const expression = /^(?:async\s+)?register\s*\(/.test(source)
                ? source.replace(/^(async\s+)?register/, '$1function register') : source
              await writeFile(entrypoint, `export const register = ${expression}\n`)
              plugins.push({name: plugin.name, storageId: `${plugin.name}@test`, pluginRoot: inlineRoot,
                entrypoints: [entrypoint], tier: plugin.tier ?? 'user', options: {}})
            }
          }
          lifetime.signal.throwIfAborted()
          await runtime.reconcile(plugins)
          lifetime.signal.throwIfAborted()
          await runtime.bind(session)
        })()
      }
      const engine = createEngine(runtime, initialize, () => started, ui, session, lifetime.signal, track)
      const on: TestOn = (event, ...rest) => {
        if (started) throw new TypeError('on() must be called before the test first called $')
        if (typeof event !== 'string' || rest.length < 1 || rest.length > 2)
          throw new TypeError('on(event, hook) or on(event, matcher, hook)')
        const clause: TestClause = {event, rest}
        clauses.push(clause)
        // The author kit permits replacement before replay and returns no chaining value.
        return Object.freeze({catch:(handler:unknown) => { clause.caught = handler }})
      }
      await runWithDeadline(() => item.body(engine, on), item.timeout, options.deadlineClock)
      if (registry.timers.size) throw new Error(`Test left ${registry.timers.size} timer(s) pending`)
      if (mounts.size) throw new Error(`Test left ${mounts.size} UI mount(s) active; call ui.unmount()`)
    } catch (error) {
      messages.push(failure(error))
    } finally {
      settleRef.current = undefined
      try {
        for (const handle of registry.timers) { clearTimeout(handle); clearInterval(handle) }
        registry.timers.clear()
        // Fence engine continuations before disposal; held user stubs are not a join barrier.
        const pendingOperations = [...operations]
        for (const pending of pendingOperations) void pending.catch(error => asynchronous.push(error))
        const initializing = initialization?.catch(error => {
          // Completed operations already delivered initialization errors to their caller.
          if (pendingOperations.length && !asynchronous.includes(error)) asynchronous.push(error)
        })
        lifetime.abort(new Error('Plugin test ended with pending operation'))
        for (const mount of mounts) {
          try { await mount.unmount() } catch (error) {
            messages.push(`unmount: ${failure(error)}`)
          }
        }
        try { await ui.disposeRenderSites() } catch (error) {
          messages.push(`unmount: ${failure(error)}`)
        }
        try { await runtime.dispose() } catch (error) {
          messages.push(`dispose: ${failure(error)}`)
        }
        await initializing
        await Promise.allSettled(pendingOperations)
        // Flush this turn's rejection notifications after teardown, not a timed grace period.
        await new Promise<void>(resolve => setImmediate(resolve))
        for (const error of asynchronous) messages.push(failure(error))
      } finally {
        if (inlineRoot) {
          try {
            await rm(inlineRoot, {recursive:true, force:true})
            if (createdInlineDirectory) await rmdir(dirname(inlineRoot)).catch(error => {
              if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error
            })
          } catch (error) { messages.push(`cleanup: ${failure(error)}`) }
        }
        process.off('unhandledRejection', reject)
        process.off('uncaughtException', crash)
      }
    }
    // A fulfilled kit case has failure:null; engine reports only explain an actual failure.
    if (messages.length) for (const event of diagnostics)
      messages.push(`${event.plugin} ${event.stage}: ${event.message}`)
    tests.push({
      name: item.name,
      durationMs: performance.now() - startedAt,
      ...(messages.length ? { failure: messages.join('\n') } : {}),
    })
  }
  for (const handle of registry.timers) { clearTimeout(handle); clearInterval(handle) }
  registry.timers.clear()
  return { file: target, tests }
}

export async function runPluginTestChild(
  pluginRoot: string, file: string, options: { deadlineClock?: DeadlineClock } = {},
): Promise<number> {
  const result = await runPluginTestFile(pluginRoot, file, options)
  process.stdout.write(`${RESULT_MARKER}${JSON.stringify(result)}\n`)
  return result.loadFailure !== undefined || result.tests.some(test => test.failure !== undefined) ? 1 : 0
}

export async function runPluginTests(
  pluginRoot: string,
  options: { childCommand?: (file: string, root: string) => string[]; fileTimeoutMs?: number; deadlineClock?: Pick<DeadlineClock, 'schedule'> } = {},
): Promise<PluginTestResult> {
  const fileTimeoutMs = options.fileTimeoutMs ?? 60_000
  if (!Number.isFinite(fileTimeoutMs) || fileTimeoutMs <= 0)
    throw new TypeError('fileTimeoutMs must be a positive finite number')
  const startedAt = performance.now()
  const root = await realpath(resolve(pluginRoot))
  const files = await filesUnder(root)
  if (!files.length) throw new Error(`No plugin test files found under ${root}`)
  const results: PluginTestFileResult[] = []
  for (const file of files) {
    const command = options.childCommand?.(file, root) ?? [process.execPath, import.meta.path, '--child', root, file]
    // Do not inherit credentials, runtime preload flags, or arbitrary plugin environment.
    const home = await mkdtemp(join(tmpdir(), 'claude-plugin-test-'))
    const testDirectory = join(root, '.claude-test-environment')
    let createdTestDirectory = false
    let scratch: string | undefined
    try {
      createdTestDirectory = await mkdir(testDirectory, {recursive:true}) !== undefined
      scratch = await mkdtemp(join(testDirectory, 'file-'))
      const env: Record<string, string> = { HOME: home, CLAUDE_CONFIG_DIR: join(home, 'config'), TMPDIR: home, TEMP: home, TMP: home, CLAUDE_CODE_PLUGIN_TEST_DIRECTORY: scratch }
      for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'LANG', 'TZ']) {
        const value = process.env[key]
        if (value !== undefined) env[key] = value
      }
      const child = Bun.spawn(command, { cwd: root, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
      let timedOut = false
      const expire = () => {
        timedOut = true
        child.kill('SIGKILL')
      }
      const cancelDeadline = options.deadlineClock?.schedule(fileTimeoutMs, expire) ?? (() => {
        const timer = setTimeout(expire, fileTimeoutMs)
        return () => clearTimeout(timer)
      })()
      let output: [string, string, number]
      try {
        output = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ])
      } finally {
        cancelDeadline()
        if (child.exitCode === null) child.kill('SIGKILL')
        await child.exited
      }
      const [stdout, stderr, status] = output
      if (timedOut) {
        results.push({ file, tests: [], loadFailure: `Plugin test file timed out after ${fileTimeoutMs}ms` })
        continue
      }
      const line = stdout.split('\n').find(value => value.startsWith(RESULT_MARKER))
      if (!line) {
        results.push({ file, tests: [], loadFailure: stderr || stdout || `Child exited with status ${status}` })
        continue
      }
      try {
        const result = JSON.parse(line.slice(RESULT_MARKER.length)) as PluginTestFileResult
        if (result.file !== file || !Array.isArray(result.tests) || result.tests.some(entry =>
          !isRecord(entry) || typeof entry.name !== 'string' || typeof entry.durationMs !== 'number' ||
          !Number.isFinite(entry.durationMs) || entry.durationMs < 0 ||
          entry.failure !== undefined && typeof entry.failure !== 'string') ||
          result.loadFailure !== undefined && typeof result.loadFailure !== 'string')
          throw new Error('Invalid child test result')
        if (status !== 0 && result.loadFailure === undefined && result.tests.every(test => test.failure === undefined)) {
          result.tests = []
          result.loadFailure = `Child exited with status ${status}${stderr ? `\n${stderr}` : ''}`
        }
        results.push(result)
      } catch (error) {
        results.push({ file, tests: [], loadFailure: failure(error) })
      }
    } finally {
      try { await rm(home, {recursive:true, force:true}) } finally {
        if (scratch) await rm(scratch, {recursive:true, force:true})
        if (createdTestDirectory) await rmdir(testDirectory).catch(error => {
          if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error
        })
      }
    }
  }
  return {
    files: results,
    passed: results.reduce((sum, result) => sum + result.tests.filter(test => test.failure === undefined).length, 0),
    failed: results.reduce((sum, result) => sum + result.tests.filter(test => test.failure !== undefined).length + (result.loadFailure === undefined ? 0 : 1), 0),
    durationMs: performance.now() - startedAt,
  }
}

if (import.meta.main && process.argv[2] === '--child') {
  try {
    const [, , , root, file] = process.argv
    if (!root || !file) throw new Error('Usage: runner.ts --child <plugin-root> <test-file>')
    process.exitCode = await runPluginTestChild(root, file)
  } catch (error) {
    console.error(failure(error))
    process.exitCode = 1
  }
}
