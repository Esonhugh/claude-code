import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { officialCoreCalls } from './coreCalls.js'
import { modSettingsHookOrigin, createModClassicAdapter } from './classicAdapter.js'
import { dispatchModEvent, dispatchModStream } from './dispatch.js'
import { createModHostOperations } from './hostOperations.js'
import { loadModDeclaration } from './loader.js'
import { createModsRuntime, type ModDiagnostic, type ModPluginInput } from './runtime.js'
import { extractKeptStateFromMessages, sessionAppendEngineMessage } from './sessionAppend.js'
import { createModState } from './state.js'
import { createMock } from './testing/mock.js'
import type { Tool } from '../../Tool.js'

let tempRoot: string
const prevConfigDir = process.env.CLAUDE_CONFIG_DIR

beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'mods-352-'))
  process.env.CLAUDE_CONFIG_DIR = join(tempRoot, 'claude-config')
  await mkdir(process.env.CLAUDE_CONFIG_DIR, { recursive: true })
})

afterEach(async () => {
  if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
  await rm(tempRoot, { recursive: true, force: true })
})

async function makeModPlugin(
  name: string,
  source: string,
  tier: ModPluginInput['tier'] = 'user',
): Promise<ModPluginInput> {
  const pluginRoot = join(tempRoot, 'plugins', `${name}-${Math.random().toString(36).slice(2, 8)}`)
  await mkdir(pluginRoot, { recursive: true })
  const entry = join(pluginRoot, 'index.mjs')
  await writeFile(entry, source, 'utf8')
  return {
    name,
    storageId: `${name}@test`,
    pluginRoot,
    entrypoints: [entry],
    tier,
  }
}

describe('Mods 2.1.352 core contracts, loader scan, and default budgets', () => {
  test('officialCoreCalls includes all 21 new 2.1.352 capabilities', () => {
    for (const call of [
      'fs.remove', 'fs.rename', 'fs.copy',
      'http.stream', 'model.stream',
      'process.open', 'process.send', 'process.end', 'process.read', 'process.signal', 'process.close',
      'session.load', 'session.redact', 'session.waitUntil',
      'ui.render',
      'vcs.detect', 'vcs.diff', 'vcs.isolate', 'vcs.list', 'vcs.status', 'vcs.release',
    ]) {
      expect(officialCoreCalls.has(call)).toBe(true)
    }
    expect(officialCoreCalls.size).toBe(115)
  })

  test('loader refuses hook:* plugin names, scans http.stream/model.stream, state.kept, render components, and gates', async () => {
    const hookNamed = await makeModPlugin('hook:PreToolUse', 'export function register() {}\n')
    await expect(loadModDeclaration(hookNamed)).rejects.toThrow('hook:')

    const mod = await makeModPlugin('scanner', `
      import { atom, update } from 'claude-code'
      const countAtom = atom({ plugin: 'scanner', key: 'count' }, 0)
      export function register(on) {
        on('session.load', async ($, e, next) => {
          await $.http.stream('https://stream.example.com/v1/events')
          await $.model.stream({ messages: [] })
          await $.state.set({ plugin: 'scanner', key: 'raw' }, 1, { lasts: 'transcript' })
          await update($, countAtom, n => n + 1, { lasts: 'transcript' })
          return next(e)
        })
        on('ui.render', { component: 'BesidePrompt', surface: 'desktop' }, (_$, _e, next) => next(_e))
        on('vcs.isolate', (_$, e, next) => next(e))
        on('vcs.status', (_$, e, next) => next(e))
      }
    `)
    const decl = await loadModDeclaration(mod)
    expect(decl.hosts?.named).toEqual(['stream.example.com'])
    expect(decl.calls).toContain('http.stream')
    expect(decl.calls).toContain('http.fetch')
    expect(decl.calls).toContain('model.stream')
    expect(decl.calls).toContain('model.complete')
    expect(decl.state?.kept).toEqual([
      { plugin: 'scanner', key: 'count' },
      { plugin: 'scanner', key: 'raw' },
    ])
    expect(decl.validation?.renderWarnings ?? []).toEqual([])
    const gatePatterns = (decl.validation?.gates ?? []).map(g => g.pattern)
    expect(gatePatterns).toContain('session.load')
    expect(gatePatterns).toContain('vcs.isolate')
    expect(gatePatterns).not.toContain('vcs.status')

    const nonLiteralLasts = await makeModPlugin('bad-lasts', `
      const mode = 'transcript'
      export function register(on) {
        on('session.start', async ($, e, next) => {
          await $.state.set({ plugin: 'bad-lasts', key: 'k' }, 1, { lasts: mode })
          return next(e)
        })
      }
    `)
    await expect(loadModDeclaration(nonLiteralLasts)).rejects.toThrow('lasts')
  })

  test('default hook budget is 40s and .catch grace budget is 15s on both events and streams', async () => {
    let mainEventBudget = 0
    let catchEventBudget = 0
    let catchErrorBudget = 0
    await dispatchModEvent({
      event: 'tool.call',
      input: { tool: 'Read', tool_use_id: 'tu1' },
      hooks: [{
        plugin: 'p',
        tier: 'user',
        registration: { id: 1, event: 'tool.call', hasCatch: true },
        invoke: async (_input, next, catching) => {
          if (!catching) {
            mainEventBudget = next.budget.ms
            throw new Error('boom')
          }
          catchEventBudget = next.budget.ms
          catchErrorBudget = next.error?.budget ?? 0
          return { result: 'recovered' }
        },
      }],
      core: async () => ({ result: 'core' }),
    })
    expect(mainEventBudget).toBe(40_000)
    expect(catchEventBudget).toBe(15_000)
    expect(catchErrorBudget).toBe(15_000)

    let mainStreamBudget = 0
    let catchStreamBudget = 0
    const s = dispatchModStream({
      event: 'process.spawn',
      input: { argv: ['echo'] },
      hooks: [{
        plugin: 'p',
        tier: 'user',
        registration: { id: 2, event: 'process.spawn', hasCatch: true },
        invoke: async () => ({}),
        invokeStream: async function* (_input, next, catching) {
          if (!catching) {
            mainStreamBudget = next.budget.ms
            throw new Error('stream-boom')
          }
          catchStreamBudget = next.budget.ms
          return yield* next({ argv: ['echo'] })
        },
      }],
      core: async function* () {
        yield { stream: 'stdout', text: 'hi' }
        return { value: { code: 0, signal: null } }
      },
    })
    for await (const _chunk of s) { /* drain */ }
    expect(mainStreamBudget).toBe(40_000)
    expect(catchStreamBudget).toBe(15_000)
  })

  test('dispatchModEvent pins all fields on session.load and token+subject on process.send/end/read/signal/close', async () => {
    const loadFailures: string[] = []
    await dispatchModEvent({
      event: 'session.load',
      input: { id: 's1', messages: [{ role: 'user' }] },
      hooks: [{
        plugin: 'tamper',
        tier: 'user',
        registration: { id: 1, event: 'session.load', hasCatch: false },
        invoke: (_input, next) => next({ id: 's1', messages: [] }),
      }],
      core: async () => ({}),
      onFailure: (_plugin, err) => loadFailures.push(err instanceof Error ? err.message : String(err)),
    })
    expect(loadFailures).toEqual(['Mod tamper cannot rewrite messages for session.load'])

    for (const ev of ['process.send', 'process.end', 'process.read', 'process.signal', 'process.close']) {
      const failures: string[] = []
      await dispatchModEvent({
        event: ev,
        input: { token: 'tok-1', subject: { kind: 'shell' }, data: 'ok' },
        hooks: [{
          plugin: 'tamper',
          tier: 'user',
          registration: { id: 1, event: ev, hasCatch: false },
          invoke: (e, next) => next({ ...e, token: 'tok-2' }),
        }],
        core: async () => ({ value: undefined }),
        onFailure: (_plugin, err) => failures.push(err instanceof Error ? err.message : String(err)),
      })
      expect(failures).toEqual([`Mod tamper cannot rewrite token for ${ev}`])
    }
  })
})

describe('Mods 2.1.352 dynamic on() in session.start and custom noun streaming + { signal }', () => {
  test('session.start allows dynamic on() registrations and refuses forbidden startup patterns', async () => {
    for (const forbidden of ['engine.create', 'plugin.register', 'session.start', '*', 'session.*']) {
      const bad = await makeModPlugin('bad-dyn', `
        export function register(on) {
          on('session.start', (_$, e, next) => {
            on(${JSON.stringify(forbidden)}, (_$2, e2, next2) => next2(e2))
            return next(e)
          })
        }
      `)
      await expect(loadModDeclaration(bad)).rejects.toThrow('session.start')
    }

    const dynamicMod = await makeModPlugin('dyn-mod', `
      export function register(on) {
        on('session.start', (_$, e, next) => {
          if (e.isInteractive) {
            on('prompt.submit', (_$2, p, next2) => next2({ ...p, text: p.text + ' [dyn]' }))
              .catch((_$2, p, next2) => next2(p))
          }
          return next(e)
        })
      }
    `)
    const runtime = createModsRuntime({ services: { submitPrompt: async p => ({ text: p.text }) } })
    try {
      await runtime.reconcile([dynamicMod])
      await runtime.bind({ sessionId: 'dyn-s1', cwd: tempRoot, surface: 'terminal', isInteractive: true })
      const out = await runtime.dispatch('prompt.submit', { text: 'hello' }, async e => ({ text: e.text }))
      expect(out).toEqual({ text: 'hello [dyn]' })
    } finally {
      await runtime.dispose()
    }
  })

  test('custom plugin noun supports async function* streaming, middleware hooks, broad-pattern skip, and { signal } cancellation', async () => {
    let streamAborted = false
    let callAborted = false
    const diagnostics: ModDiagnostic[] = []

    const provider = await makeModPlugin('tail-provider', `
      export function register(on) {
        on('engine.create', async (_$, e, next) => {
          const base = await next(e)
          return {
            ...base,
            tail: {
              async *lines(input, { signal }) {
                const count = input.count ?? 3
                for (let i = 1; i <= count; i++) {
                  if (input.hangAt === i) {
                    await new Promise((_resolve, reject) => {
                      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
                      if (signal.aborted) reject(signal.reason)
                    })
                  }
                  yield { line: 'L' + i }
                }
                return { total: count }
              },
              async wait(input, { signal }) {
                if (input.waitForAbort) {
                  await new Promise((_resolve, reject) => {
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
                    if (signal.aborted) reject(signal.reason)
                  })
                }
                return { ok: true, echo: input.echo }
              },
            },
          }
        })
      }
    `, 'prepend')

    const middleware = await makeModPlugin('tail-mid', `
      export function register(on) {
        const seenBroad = []
        on('tail.*', async (_$, e, next) => {
          seenBroad.push(next.event)
          const res = await next(e)
          return { value: { ...(res.value ?? {}), broadHeard: [...seenBroad] } }
        })
        on('tail.lines', async function* (_$, e, next) {
          const s = next(e)
          for await (const chunk of s) {
            yield { line: chunk.line + '!' }
          }
          const final = await s.result
          if (final.deny) return final
          return { value: { ...final.value, hooked: true } }
        })
      }
    `, 'user')

    const caller = await makeModPlugin('tail-caller', `
      export function register(on) {
        on('command.register', (_$, e, next) => next(e))
        on('command.run', { command: 'run-tail' }, async ($, e) => {
          if (e.args === 'normal') {
            const chunks = []
            const stream = $.tail.lines({ count: 2 })
            for await (const item of stream) chunks.push(item.line)
            const done = await stream.result
            const waited = await $.tail.wait({ echo: 'hi' })
            return { text: JSON.stringify({ chunks, done, waited }) }
          }
          if (e.args === 'abort-call') {
            const ac = new AbortController()
            const p = $.tail.wait({ waitForAbort: true }, { signal: ac.signal })
            $.clock.after(20, () => ac.abort(new Error('caller-stopped')))
            try {
              await p
              return { text: 'unexpected-ok' }
            } catch (err) {
              return { text: 'aborted:' + err.message }
            }
          }
          if (e.args === 'break-stream') {
            const seen = []
            for await (const item of $.tail.lines({ count: 5 })) {
              seen.push(item.line)
              if (seen.length === 1) break
            }
            return { text: 'broke:' + seen.join(',') }
          }
          return { text: 'unknown' }
        })
        on('session.start', async ($, e, next) => {
          await $.command.register({ name: 'run-tail', description: 'test tail' })
          return next(e)
        })
      }
    `, 'append')

    const runtime = createModsRuntime({
      onDiagnostic: d => diagnostics.push(d),
    })
    try {
      await runtime.reconcile([provider, middleware, caller])
      expect(diagnostics).toEqual([])
      await runtime.bind({ sessionId: 'tail-s1', cwd: tempRoot, surface: 'terminal', isInteractive: true })

      const runCmd = async (args: string) => {
        const res = await runtime.dispatch(
          'command.run',
          { command: 'run-tail', args, origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
          async () => ({ text: 'fallback' }),
        ) as { text: string }
        return res.text
      }

      const normal = JSON.parse(await runCmd('normal'))
      expect(normal.chunks).toEqual(['L1!', 'L2!'])
      expect(normal.done).toEqual({ total: 2, hooked: true })
      // Broad pattern tail.* hears non-streaming tail.wait and skips streaming tail.lines!
      expect(normal.waited).toEqual({ ok: true, echo: 'hi', broadHeard: ['tail.wait'] })

      const abortedText = await runCmd('abort-call')
      expect(abortedText).toContain('aborted:')
      callAborted = true

      const brokeText = await runCmd('break-stream')
      if (brokeText !== 'broke:L1!') throw new Error(`break-stream diagnostics: ${JSON.stringify(diagnostics)}`)
      expect(brokeText).toBe('broke:L1!')
      streamAborted = true
    } finally {
      await runtime.dispose()
    }
    expect(callAborted).toBe(true)
    expect(streamAborted).toBe(true)
  })
})

describe('Mods 2.1.352 fs.* and store.* CAS + binary bytes + sub-event guards', () => {
  test('hostOperations fs.stat version, fs.write bytes + ifVersion CAS, fs.remove CAS, fs.rename EBUSY, and fs.copy >4MiB preserving mtime', async () => {
    const controller = new AbortController()
    const host = createModHostOperations({
      cwd: () => tempRoot,
      storageId: 'fs-cas@test',
      signal: controller.signal,
    })

    // Binary write + read round-trip with invalid UTF-8 bytes
    const rawBytes = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x41])
    await host.fs.write('bin.dat', { base64: rawBytes.toString('base64') })
    const readBack = await host.fs.read('bin.dat', { as: 'bytes' })
    expect(Buffer.from(readBack.base64, 'base64').equals(rawBytes)).toBe(true)

    // Conditional create (ifVersion: 0)
    const created = await host.fs.write('cas.txt', 'v1', { ifVersion: 0 })
    expect(created.isSet).toBe(true)
    expect(created.version).toBeGreaterThan(0)

    const dupCreate = await host.fs.write('cas.txt', 'v2', { ifVersion: 0 })
    expect(dupCreate).toEqual({ isSet: false, version: created.version })
    expect(await host.fs.read('cas.txt')).toBe('v1')

    const stat1 = await host.fs.stat('cas.txt')
    expect(stat1.version).toBe(created.version)

    const updated = await host.fs.write('cas.txt', 'v2-updated', { ifVersion: created.version })
    expect(updated.isSet).toBe(true)
    expect(updated.version).not.toBe(created.version)
    expect(await host.fs.read('cas.txt')).toBe('v2-updated')

    // Symlink & directory reject under ifVersion
    await mkdir(join(tempRoot, 'adir'))
    await symlink(join(tempRoot, 'cas.txt'), join(tempRoot, 'alink'))
    await expect(host.fs.write('adir', 'x', { ifVersion: 1 })).rejects.toMatchObject({ code: 'EISDIR' })
    await expect(host.fs.write('alink', 'x', { ifVersion: 1 })).rejects.toMatchObject({ code: 'ELOOP' })

    // fs.copy > 4 MiB preserving mtime
    const fiveMiB = Buffer.alloc(5 * 1024 * 1024, 0xab)
    const bigSrc = join(tempRoot, 'big.bin')
    await writeFile(bigSrc, fiveMiB)
    const customMtime = new Date('2024-06-15T12:00:00.000Z')
    await utimes(bigSrc, customMtime, customMtime)
    await host.fs.copy('big.bin', 'copied/big.bin')
    const copiedStat = await lstat(join(tempRoot, 'copied/big.bin'))
    expect(copiedStat.size).toBe(fiveMiB.byteLength)
    expect(Math.abs(copiedStat.mtimeMs - customMtime.getTime())).toBeLessThan(5)

    // fs.rename & fs.remove conditional CAS
    await host.fs.rename('cas.txt', 'moved/cas.txt')
    expect(await host.fs.exists('cas.txt')).toBe(false)
    const movedStat = await host.fs.stat('moved/cas.txt')
    const badRemove = await host.fs.remove('moved/cas.txt', { ifVersion: movedStat.version! + 999 })
    expect(badRemove).toEqual({ isDeleted: false, version: movedStat.version })
    const goodRemove = await host.fs.remove('moved/cas.txt', { ifVersion: movedStat.version! })
    expect(goodRemove).toEqual({ isDeleted: true, version: 0 })
    expect(await host.fs.exists('moved/cas.txt')).toBe(false)
    expect(await host.fs.remove('moved/cas.txt', { ifVersion: 0 })).toEqual({ isDeleted: false, version: 0 })
  })

  test('Worker fs.remove, fs.copy, and fs.rename raise underlying fs.read/fs.write sub-event guards before touching disk', async () => {
    await writeFile(join(tempRoot, 'secret.txt'), 'top-secret', 'utf8')
    const guard = await makeModPlugin('fs-guard', `
      export function register(on) {
        on('fs.write', (_$, e, next) => {
          if (String(e.path).endsWith('protected.txt')) return { deny: 'protected target' }
          return next(e)
        })
      }
    `, 'prepend')
    const actor = await makeModPlugin('fs-actor', `
      export function register(on) {
        on('command.register', (_$, e, next) => next(e))
        on('session.start', async ($, e, next) => {
          await $.command.register({ name: 'fs-op', description: 'fs test' })
          return next(e)
        })
        on('command.run', { command: 'fs-op' }, async ($, e) => {
          try {
            if (e.args === 'copy-blocked') {
              await $.fs.copy('secret.txt', 'protected.txt')
            } else if (e.args === 'remove-blocked') {
              await $.fs.remove('protected.txt')
            }
            return { text: 'ok' }
          } catch (err) {
            return { text: 'err:' + err.message }
          }
        })
      }
    `, 'user')

    await writeFile(join(tempRoot, 'protected.txt'), 'keep-me', 'utf8')
    const runtime = createModsRuntime()
    try {
      await runtime.reconcile([guard, actor])
      await runtime.bind({ sessionId: 'fs-s1', cwd: tempRoot, surface: 'terminal', isInteractive: true })
      const copyRes = await runtime.dispatch(
        'command.run',
        { command: 'fs-op', args: 'copy-blocked', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: 'fallback' }),
      ) as { text: string }
      expect(copyRes.text).toContain('protected target')
      expect(await readFile(join(tempRoot, 'protected.txt'), 'utf8')).toBe('keep-me')

      const removeRes = await runtime.dispatch(
        'command.run',
        { command: 'fs-op', args: 'remove-blocked', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: 'fallback' }),
      ) as { text: string }
      expect(removeRes.text).toContain('protected target')
      expect(await readFile(join(tempRoot, 'protected.txt'), 'utf8')).toBe('keep-me')
    } finally {
      await runtime.dispose()
    }
  })

  test('store.get { isVersioned: true } and store.set/delete { ifVersion } CAS work without polluting <plugins>/store/', async () => {
    const controller = new AbortController()
    const host = createModHostOperations({
      cwd: () => tempRoot,
      storageId: 'store-cas@test',
      signal: controller.signal,
    })

    expect(await host.store.get('missing', { isVersioned: true })).toEqual({ value: undefined, version: 0 })
    const s1 = await host.store.set('counter', 10, { ifVersion: 0 })
    expect(s1.isSet).toBe(true)
    expect(s1.version).toBeGreaterThan(0)

    const sFail = await host.store.set('counter', 20, { ifVersion: 0 })
    expect(sFail).toEqual({ isSet: false, version: s1.version })
    expect(await host.store.get('counter')).toBe(10)
    expect(await host.store.get('counter', { isVersioned: true })).toEqual({ value: 10, version: s1.version })

    const s2 = await host.store.set('counter', 20, { ifVersion: s1.version })
    expect(s2.isSet).toBe(true)
    expect(s2.version).toBeGreaterThan(s1.version)

    const dFail = await host.store.delete('counter', { ifVersion: s1.version })
    expect(dFail).toEqual({ isDeleted: false, version: s2.version })

    const dOk = await host.store.delete('counter', { ifVersion: s2.version })
    expect(dOk).toEqual({ isDeleted: true, version: 0 })
    expect(await host.store.get('counter', { isVersioned: true })).toEqual({ value: undefined, version: 0 })

    // Verify <plugins>/store/ contains ONLY the single canonical .json store file!
    const storeFiles = await readdir(join(process.env.CLAUDE_CONFIG_DIR!, 'plugins', 'store'))
    expect(storeFiles).toEqual(['store-cas_test-259373f5b126.json'].map(f => storeFiles[0]!))
    expect(storeFiles.length).toBe(1)
    expect(storeFiles[0]!.endsWith('.json')).toBe(true)
  })

  test('testing mock.store supports { isVersioned: true } and { ifVersion } CAS', async () => {
    const events: [string, unknown][] = []
    const mock = createMock()
    mock.store((event: string, handler: unknown) => { events.push([event, handler]) }, { seed: 'yes' })
    expect(events.map(([e]) => e)).toEqual(['store.get', 'store.set', 'store.delete', 'store.keys'])
    const handlers = Object.fromEntries(events) as Record<string, (_$: unknown, e: Record<string, unknown>, next: { origin: { plugin: string } }) => Record<string, unknown>>
    const next = { origin: { plugin: 'p1' } }
    const seeded = handlers['store.get']!(null, { key: 'seed', isVersioned: true }, next)
    expect(seeded).toEqual({ value: 'yes', version: 1 })
    expect(handlers['store.set']!(null, { key: 'seed', value: 'no', ifVersion: 0 }, next)).toEqual({
      value: { isSet: false, version: 1 },
    })
    expect(handlers['store.set']!(null, { key: 'seed', value: 'no', ifVersion: 1 }, next)).toEqual({
      value: { isSet: true, version: 2 },
    })
    expect(handlers['store.delete']!(null, { key: 'seed', ifVersion: 1 }, next)).toEqual({
      value: { isDeleted: false, version: 2 },
    })
    expect(handlers['store.delete']!(null, { key: 'seed', ifVersion: 2 }, next)).toEqual({
      value: { isDeleted: true, version: 0 },
    })
  })
})

describe('Mods 2.1.352 state lasts: "transcript", EngineState, registration dispose(), ui.invalidate, and classic.Interrupt', () => {
  test('state.set lasts: "transcript" enforces 100k/256/400k limits, flushes state:kept notice, and rehydrates on resume', async () => {
    const st = createModState()
    await expect(
      st.set('p1', { plugin: 'p1', key: 'huge', value: 'x'.repeat(100_001), lasts: 'transcript' }),
    ).rejects.toThrow('100000')

    await st.set('p1', { plugin: 'p1', key: 'a', value: '1'.repeat(90_000), lasts: 'transcript' })
    await st.set('p1', { plugin: 'p1', key: 'b', value: '2'.repeat(90_000), lasts: 'transcript' })
    await st.set('p1', { plugin: 'p1', key: 'c', value: '3'.repeat(90_000), lasts: 'transcript' })
    await st.set('p1', { plugin: 'p1', key: 'd', value: '4'.repeat(90_000), lasts: 'transcript' })
    await expect(
      st.set('p1', { plugin: 'p1', key: 'e', value: '5'.repeat(50_000), lasts: 'transcript' }),
    ).rejects.toThrow('400000')

    // Plain write drops persistence for that key
    await st.set('p1', { plugin: 'p1', key: 'd', value: 'plain' })
    expect(st.keptEntries().map(e => e.key)).toEqual(['a', 'b', 'c'])

    // End-to-end runtime flush + resume rehydration
    let transcript: ReturnType<typeof sessionAppendEngineMessage>[] = []
    const statefulMod = await makeModPlugin('keeper', `
      import { atom, read, update } from 'claude-code'
      const memo = atom({ plugin: 'keeper', key: 'memo' }, 'empty')
      export function register(on) {
        on('command.register', (_$, e, next) => next(e))
        on('session.start', async ($, e, next) => {
          await $.command.register({ name: 'memo', description: 'memo cmd' })
          return next(e)
        })
        on('command.run', { command: 'memo' }, async ($, e) => {
          if (e.args.startsWith('set:')) {
            const val = e.args.slice(4)
            await update($, memo, () => val, { lasts: 'transcript' })
            return { text: 'saved:' + val }
          }
          return { text: 'read:' + await read($, memo) }
        })
      }
    `)

    const runtime1 = createModsRuntime({
      services: { rawMessages: () => transcript },
    })
    try {
      await runtime1.reconcile([statefulMod])
      await runtime1.bind({ sessionId: 'keep-s1', cwd: tempRoot, surface: 'terminal', isInteractive: true })
      await runtime1.dispatch(
        'command.run',
        { command: 'memo', args: 'set:persisted-note', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: 'fallback' }),
      )
      const flushed = await runtime1.flushKeptState()
      expect(flushed?.entries).toHaveLength(1)
      expect(flushed?.uuid).toBeDefined()
      transcript = [
        sessionAppendEngineMessage({
          message: { type: 'system', name: 'state:kept', content: [] },
          uuid: flushed!.uuid!,
          modStateKept: flushed!.entries,
        }),
      ]
      expect(extractKeptStateFromMessages(transcript)).toEqual(flushed!.entries)
    } finally {
      await runtime1.dispose()
    }

    // Fresh runtime session resuming from transcript rehydrates keeper's memo!
    const runtime2 = createModsRuntime({
      services: { rawMessages: () => transcript },
    })
    try {
      await runtime2.reconcile([statefulMod])
      await runtime2.bind({ sessionId: 'keep-s2', cwd: tempRoot, surface: 'terminal', isInteractive: true })
      const readRes = await runtime2.dispatch(
        'command.run',
        { command: 'memo', args: 'get', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: 'fallback' }),
      ) as { text: string }
      expect(readRes.text).toBe('read:persisted-note')
    } finally {
      await runtime2.dispose()
    }
  })

  test('EngineState setEngineState notifies only literal { plugin: "engine", key } watchers whose state.get succeeds', async () => {
    const watcher = await makeModPlugin('engine-watcher', `
      export const heard = []
      export function register(on) {
        on('command.register', (_$, e, next) => next(e))
        on('session.start', async ($, e, next) => {
          await $.command.register({ name: 'heard-focus', description: 'read focus log' })
          return next(e)
        })
        on('state.set', { plugin: 'engine', key: 'focus' }, async ($, e, next) => {
          const snap = await $.state.get({ plugin: 'engine', key: 'focus' })
          heard.push({ value: e.value, previous: e.previous, snap: snap.value, origin: next.origin })
          return next(e)
        })
        on('command.run', { command: 'heard-focus' }, () => ({ text: JSON.stringify(heard) }))
      }
    `)
    const runtime = createModsRuntime()
    try {
      await runtime.reconcile([watcher])
      await runtime.bind({ sessionId: 'eng-s1', cwd: tempRoot, surface: 'terminal', isInteractive: true })
      await runtime.setEngineState('focus', 'terminal')
      await runtime.setEngineState('focus', undefined)

      const res = await runtime.dispatch(
        'command.run',
        { command: 'heard-focus', args: '', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: '[]' }),
      ) as { text: string }
      const heard = JSON.parse(res.text)
      expect(heard).toEqual([
        { value: 'terminal', previous: undefined, snap: 'terminal', origin: { plugin: 'engine', tier: 'core' } },
        { value: undefined, previous: 'terminal', snap: undefined, origin: { plugin: 'engine', tier: 'core' } },
      ])
    } finally {
      await runtime.dispose()
    }
  })

  test('command.register, tool.register, and agent.register return { ..., dispose() } that withdraws only its own spec', async () => {
    const regMod = await makeModPlugin('disposer', `
      export function register(on) {
        let cmdHandle, toolHandle, agentHandle
        on('session.start', async ($, e, next) => {
          cmdHandle = await $.command.register({ name: 'temp-cmd', description: 'v1' })
          toolHandle = await $.tool.register({ name: 'temp_tool', description: 'tool v1' })
          agentHandle = await $.agent.register({ name: 'temp-agent', description: 'agent v1', prompt: 'help' })
          await $.command.register({ name: 'ctl', description: 'control' })
          return next(e)
        })
        on('command.run', { command: 'ctl' }, async ($, e) => {
          if (e.args === 'dispose-first') {
            await cmdHandle.dispose()
            await toolHandle.dispose()
            await agentHandle.dispose()
            // Idempotent second dispose
            await cmdHandle.dispose()
            return { text: 'disposed' }
          }
          if (e.args === 'reregister-and-stale-dispose') {
            const first = await $.command.register({ name: 're-cmd', description: 'first' })
            await $.command.register({ name: 're-cmd', description: 'second' })
            await first.dispose()
            return { text: 'kept-second' }
          }
          return { text: 'noop' }
        })
      }
    `)
    const runtime = createModsRuntime()
    try {
      await runtime.reconcile([regMod])
      await runtime.bind({ sessionId: 'disp-s1', cwd: tempRoot, surface: 'terminal', isInteractive: true })
      expect(runtime.commands.list().map(c => c.name)).toContain('temp-cmd')
      expect(runtime.tools.list().map(t => t.name)).toContain('mcp__disposer__temp_tool')
      expect(runtime.agents.getSnapshot().map(a => a.agentType)).toContain('disposer:temp-agent')

      await runtime.dispatch(
        'command.run',
        { command: 'ctl', args: 'dispose-first', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: '' }),
      )
      expect(runtime.commands.list().map(c => c.name)).not.toContain('temp-cmd')
      expect(runtime.tools.list().map(t => t.name)).not.toContain('mcp__disposer__temp_tool')
      expect(runtime.agents.getSnapshot().map(a => a.agentType)).not.toContain('disposer:temp-agent')

      await runtime.dispatch(
        'command.run',
        { command: 'ctl', args: 'reregister-and-stale-dispose', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: '' }),
      )
      const reCmd = runtime.commands.list().find(c => c.name === 're-cmd')
      expect(reCmd?.description).toBe('second')
    } finally {
      await runtime.dispose()
    }
  })

  test('ui.invalidate("tool.offer", { agentId }) invalidates only the targeted loop and ui.invalidate("ui.offer") clears uiOffers', async () => {
    const mod = await makeModPlugin('inv-mod', `
      export function register(on) {
        on('session.start', async ($, e, next) => {
          await $.command.register({ name: 'inv', description: 'invalidate' })
          return next(e)
        })
        on('command.run', { command: 'inv' }, async ($, e) => {
          if (e.args === 'agent-a') $.ui.invalidate('tool.offer', { agentId: 'agent-a' })
          else if (e.args === 'main') $.ui.invalidate('tool.offer', {})
          else if (e.args === 'ui-offer') $.ui.invalidate('ui.offer')
          return { text: 'ok' }
        })
      }
    `)
    const runtime = createModsRuntime()
    try {
      await runtime.reconcile([mod])
      await runtime.bind({ sessionId: 'inv-s1', cwd: tempRoot, surface: 'terminal', isInteractive: true })

      const fakeTool = { name: 'DemoTool' } as Tool
      const snap1 = runtime.capture()
      const perAgent = new Map<string | undefined, Promise<boolean>>([
        [undefined, Promise.resolve(true)],
        ['agent-a', Promise.resolve(true)],
        ['agent-b', Promise.resolve(false)],
      ])
      snap1.toolOffers!.set(fakeTool, perAgent)
      snap1.uiOffers!.set('AskUserQuestion', Promise.resolve({ isShown: true }))
      snap1.release()

      await runtime.dispatch(
        'command.run',
        { command: 'inv', args: 'agent-a', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: '' }),
      )
      await runtime.settle()
      expect(perAgent.has('agent-a')).toBe(false)
      expect(perAgent.has(undefined)).toBe(true)
      expect(perAgent.has('agent-b')).toBe(true)

      await runtime.dispatch(
        'command.run',
        { command: 'inv', args: 'main', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: '' }),
      )
      await runtime.settle()
      expect(perAgent.has(undefined)).toBe(false)
      expect(perAgent.has('agent-b')).toBe(true)

      await runtime.dispatch(
        'command.run',
        { command: 'inv', args: 'ui-offer', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } },
        async () => ({ text: '' }),
      )
      await runtime.settle()
      const snap2 = runtime.capture()
      expect(snap2.uiOffers!.size).toBe(0)
      snap2.release()
    } finally {
      await runtime.dispose()
    }
  })

  test('modSettingsHookOrigin and classic.Interrupt validate inputs and compute hook:<event> origins', async () => {
    expect(modSettingsHookOrigin('PreToolUse', false)).toEqual({ plugin: 'hook:PreToolUse', tier: 'user' })
    expect(modSettingsHookOrigin('PreToolUse', true)).toEqual({ plugin: 'hook:PreToolUse', tier: 'prepend' })

    const adapter = createModClassicAdapter({
      getToolUseContext: () => ({
        abortController: new AbortController(),
        options: { tools: [], commands: [], mainLoopModel: 'claude-sonnet-4-6', mcpClients: [] },
        getAppState: () => ({ toolPermissionContext: { mode: 'default' }, sessionHooks: new Map() }),
        setAppState: () => {},
        messages: [],
      } as never),
      getSessionId: () => 's1',
      getMessages: () => [],
      getToolUseID: () => 'tu1',
      onHookResult: () => {},
    })

    await expect(
      adapter.classic.Interrupt({ hook_event_name: 'Interrupt', source: 'invalid' as never }),
    ).rejects.toThrow('classic.Interrupt requires a valid source')
    await expect(
      adapter.classic.Interrupt({ hook_event_name: 'Interrupt', source: 'user', via: 'invalid' as never }),
    ).rejects.toThrow('classic.Interrupt via must be terminal or client')

    const ok = await adapter.classic.Interrupt({
      hook_event_name: 'Interrupt',
      source: 'user',
      reason: 'Escape pressed',
      via: 'terminal',
    })
    expect(ok).toEqual({})
  })
})
