import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createModsRuntime, type ModDiagnostic } from './runtime.js'
import type { ModRenderSite } from './ui.js'

test('a second Worker crash during recovery still restores survivor hooks and timers', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mods-recovery-chain-')))
  const diagnostics: ModDiagnostic[] = []
  const notices: { plugin: string; text: string; to: string }[] = []
  const runtime = createModsRuntime({ onDiagnostic: event => diagnostics.push(event), services: {
    uiLog: (plugin, text, to) => { notices.push({ plugin, text, to }) },
  } })
  let site: ModRenderSite | undefined
  let paint = ''
  try {
    const inputs = []
    for (const name of ['survivor', 'loopa', 'loopb']) {
      const folder = join(root, name)
      await mkdir(folder)
      const entry = join(folder, 'register.ts')
      await writeFile(entry, name === 'survivor' ? `let ticks=0;export function register(on) {
        on('session.start', ($,e,next) => { $.clock.after(0, () => {ticks++}); return next(e) });
        on('tool.call', () => ({result:ticks}));
        on('ui.render', {component:'AbovePrompt'}, ($,e) => $.ui.resolve(e).Text({children:'RECOVERY_BAND'}));
      }` : `export function register(on) { on('session.start', () => {for(;;){}}); }`)
      inputs.push({ name, storageId: name + '@test', pluginRoot: folder, entrypoints: [entry] })
    }
    await runtime.bind({ cwd: root, sessionId: 'double-crash', surface: 'terminal', isInteractive: true })
    site = await runtime.ui.mount({ surface: 'terminal', component: 'AbovePrompt', requestId: 'recovery-band', props: {} }, {
      surface: 'terminal', render(tree) { paint = JSON.stringify(tree) }, unmount() {},
    })
    const outcome = await runtime.reconcile(inputs).then(() => ({}), error => ({ error }))
    await runtime.settle()
    // settle() does not wait on timer waits, so the restored after(0) can land after it.
    const ticks = async () => runtime.dispatch('tool.call', {}, async () => ({ result: 'core' }))
    const deadline = Date.now() + 5000
    let result = await ticks()
    while ((result as { result?: unknown }).result === 0 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20))
      result = await ticks()
    }
    expect(result).toEqual({ result: 1 })
    expect(outcome).toEqual({})
    expect(paint).toContain('RECOVERY_BAND')
    expect(diagnostics.filter(event => event.stage === 'worker').map(event => event.workerFault?.culprit?.plugin))
      .toEqual(['loopa', 'loopb'])
    expect(diagnostics.filter(event => event.stage === 'recovery')).toEqual([])
    expect(notices).toEqual(['loopa', 'loopb'].map(plugin => ({
      plugin, text: `${plugin} was unloaded: it crashed the hooks worker`, to: 'transcript',
    })))
  } finally { await site?.dispose(); await runtime.dispose(); await rm(root, { recursive: true, force: true }) }
}, 20000)

test('unloading a plugin cancels pending AbortSignal.timeout timers in its Worker realm', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mods-abort-timeout-')))
  const diagnostics: ModDiagnostic[] = []
  const logs: string[] = []
  const runtime = createModsRuntime({
    onDiagnostic: event => diagnostics.push(event),
    services: { uiLog: (_plugin, text) => { logs.push(text) } },
  })
  try {
    const folder = join(root, 'timeout-mod')
    await mkdir(folder)
    const entry = join(folder, 'register.ts')
    await writeFile(entry, `export function register(on) {
      on('tool.call', ($) => {
        const signal = AbortSignal.timeout(80);
        signal.addEventListener('abort', () => {
          $.ui.log('fired-after-unload', { to: 'debug' });
        });
        return { result: 'armed' };
      });
    }`)
    await runtime.bind({ cwd: root, sessionId: 'abort-timeout', surface: 'terminal', isInteractive: true })
    await runtime.reconcile([{ name: 'timeout-mod', storageId: 'timeout-mod@test', pluginRoot: root, entrypoints: [entry] }])
    expect(await runtime.dispatch('tool.call', {}, async () => ({ result: 'core' }))).toEqual({ result: 'armed' })
    await runtime.reconcile([])
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(logs).toEqual([])
    expect(diagnostics).toEqual([])
  } finally {
    await runtime.dispose()
    await rm(root, { recursive: true, force: true })
  }
}, 15000)

test('workerDied refreshes stale drawings even when the crashing plugin was the only active plugin', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mods-crash-drawings-')))
  const diagnostics: ModDiagnostic[] = []
  const runtime = createModsRuntime({ onDiagnostic: event => diagnostics.push(event) })
  let site: ModRenderSite | undefined
  let latestTree: unknown
  try {
    const folder = join(root, 'solo')
    await mkdir(folder)
    const entry = join(folder, 'register.ts')
    await writeFile(entry, `export function register(on) {
      on('ui.render', { component: 'AbovePrompt' }, ($, e) => $.ui.resolve(e).Text({ children: 'SOLO_DRAWN' }));
      on('tool.call', () => { for (;;) {} });
    }`)
    await runtime.bind({ cwd: root, sessionId: 'solo-crash', surface: 'terminal', isInteractive: true })
    await runtime.reconcile([{ name: 'solo', storageId: 'solo@test', pluginRoot: folder, entrypoints: [entry] }])
    site = await runtime.ui.mount({ surface: 'terminal', component: 'AbovePrompt', requestId: 'solo-band', props: {} }, {
      surface: 'terminal', render(tree) { latestTree = tree }, unmount() {},
    })
    expect(JSON.stringify(latestTree)).toContain('SOLO_DRAWN')
    await runtime.dispatch('tool.call', {}, async () => ({ result: 'core' })).catch(() => {})
    await runtime.settle()
    const deadline = Date.now() + 3000
    while (JSON.stringify(latestTree).includes('SOLO_DRAWN') && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    expect(latestTree).toMatchObject({ type: 'engine', ref: expect.any(Number) })
    expect(JSON.stringify(latestTree)).not.toContain('SOLO_DRAWN')
    expect(diagnostics.some(event => event.stage === 'worker' && event.workerFault?.culprit?.plugin === 'solo')).toBe(true)
  } finally {
    await site?.dispose()
    await runtime.dispose()
    await rm(root, { recursive: true, force: true })
  }
}, 20000)
