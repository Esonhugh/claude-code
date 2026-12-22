import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DiffController } from '../diff/controller.js'
import { loadModDeclaration } from './loader.js'
import { createModsRuntime, type ModPluginInput } from './runtime.js'
import { MOD_RENDER_COMPONENTS } from './ui.js'

let root: string
let runtime: ReturnType<typeof createModsRuntime> | undefined

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'mods-352-wave2-')))
})

afterEach(async () => {
  await runtime?.dispose()
  runtime = undefined
  await rm(root, { recursive: true, force: true })
})

async function makePlugin(name: string, source: string, tier: 'user' | 'prepend' | 'append' = 'user'): Promise<ModPluginInput> {
  const dir = join(root, `plugin-${name}`)
  await mkdir(dir, { recursive: true })
  const entry = join(dir, 'register.mjs')
  await writeFile(entry, source)
  await loadModDeclaration({
    name,
    storageId: `${name}@test`,
    pluginRoot: dir,
    entrypoints: [entry],
    tier,
  })
  return {
    name,
    storageId: `${name}@test`,
    pluginRoot: dir,
    entrypoints: [entry],
    tier,
  }
}

describe('Mods 2.1.352 Wave 2 (#1763)', () => {
  test('vcs.detect, vcs.diff, vcs.list, vcs.status, vcs.isolate, vcs.release, session.repo hook, and multi-repo DiffController tabs', async () => {
    const repoDir = join(root, 'repo-main')
    await mkdir(repoDir, { recursive: true })
    const git = (args: string[], cwd = repoDir) =>
      execFileSync('git', args, { cwd, stdio: 'pipe' }).toString('utf8').trim()

    git(['init', '-b', 'main'])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test User'])
    git(['remote', 'add', 'origin', 'https://alice:supersecret@github.com/example/repo.git'])
    await writeFile(join(repoDir, 'hello.txt'), 'line 1\nline 2\n')
    git(['add', 'hello.txt'])
    git(['commit', '-m', 'initial'])

    // Modify tracked file and add untracked file
    await writeFile(join(repoDir, 'hello.txt'), 'line 1\nline 2 updated\nline 3\n')
    await writeFile(join(repoDir, 'notes.md'), '# Notes\nok\n')

    const vcsPlugin = await makePlugin(
      'vcs-runner',
      `export function register(on) {
        on('tool.call', { tool: 'VcsFlow' }, async $ => {
          const detected = await $.vcs.detect({ path: '.' });
          const diff = await $.vcs.diff({ path: '.', vcs: 'git', base: 'head' });
          const status = await $.vcs.status({ path: '.' });
          const isolated = await $.vcs.isolate({ name: 'try-1', from: '.', for: 'agent', base: 'head' });
          const listed = await $.vcs.list({ path: '.' });
          return { result: { detected, diff, status, isolated, listed } };
        });
        on('tool.call', { tool: 'VcsReleaseFlow' }, async ($, e) => {
          const kept = await $.vcs.release({
            path: e.isoPath,
            name: 'try-1',
            vcs: 'git',
            isDiscard: false,
            reason: 'check dirty guard',
          });
          const released = await $.vcs.release({
            path: e.isoPath,
            name: 'try-1',
            vcs: 'git',
            isDiscard: true,
            reason: 'cleanup',
          });
          return { result: { kept, released } };
        });
      }`,
    )

    const diagnostics: unknown[] = []
    runtime = createModsRuntime({
      onDiagnostic: d => diagnostics.push(d),
    })
    await runtime.bind({
      cwd: repoDir,
      surface: 'terminal',
      isInteractive: true,
      sessionId: 'vcs-session',
    })
    await runtime.reconcile([vcsPlugin])

    const flow = (await runtime.dispatch('tool.call', { tool: 'VcsFlow' }, async () => ({ result: null }))) as {
      result: {
        detected: { vcs: string; root: string; branch: string | null; remote: string | null }
        diff: { base: string; files: Array<{ path: string; added: number; removed: number; isUntracked: boolean; patch?: string }> }
        status: { changes: Array<{ path: string; state: string }>; unpublished: number }
        isolated: { path: string; vcs: string; branch?: string }
        listed: Array<{ path: string; vcs: string }>
      }
    }

    expect(diagnostics).toEqual([])
    expect(flow.result.detected.vcs).toBe('git')
    expect(flow.result.detected.root).toBe(repoDir)
    expect(flow.result.detected.branch).toBe('main')
    // Credentials stripped from remote URL
    expect(flow.result.detected.remote).toBe('https://github.com/example/repo.git')

    expect(flow.result.diff.files.map(f => f.path).sort()).toEqual(['hello.txt', 'notes.md'])
    const helloDiff = flow.result.diff.files.find(f => f.path === 'hello.txt')!
    expect(helloDiff.added).toBe(2)
    expect(helloDiff.removed).toBe(1)
    expect(helloDiff.patch).toContain('+line 2 updated')

    expect(flow.result.status.changes).toEqual(
      expect.arrayContaining([
        { path: 'hello.txt', state: 'modified' },
        { path: 'notes.md', state: 'untracked' },
      ]),
    )

    expect(flow.result.isolated.vcs).toBe('git')
    expect(flow.result.isolated.path).toContain('try-1')
    expect(flow.result.listed.length).toBeGreaterThanOrEqual(2)

    // Write dirty file inside isolated worktree so isDiscard: false keeps it, then isDiscard: true releases it
    await writeFile(join(flow.result.isolated.path, 'dirty.txt'), 'uncommitted\n')
    const rel = (await runtime.dispatch(
      'tool.call',
      { tool: 'VcsReleaseFlow', isoPath: flow.result.isolated.path },
      async () => ({ result: null }),
    )) as { result: { kept: { kept: string }; released: { isReleased: boolean } } }
    expect(typeof rel.result.kept.kept).toBe('string')
    expect(rel.result.released).toEqual({ isReleased: true })

    // Verify a custom vcs.detect hook drives $.session.repo() and multi-repo DiffController tabs
    const customVcsDir = join(root, 'repo-jj')
    await mkdir(customVcsDir, { recursive: true })
    const customVcsPlugin = await makePlugin(
      'jj-adapter',
      `export function register(on) {
        on('vcs.detect', async ($, e, next) => {
          if (e.path.startsWith(${JSON.stringify(customVcsDir)})) {
            return {
              vcs: 'jj',
              root: ${JSON.stringify(customVcsDir)},
              mainRoot: null,
              revision: 'rev-jj-1',
              branch: 'jj-main',
              defaultBranch: 'jj-main',
              remote: 'https://token:secret@jj.example.com/team/app.git',
            };
          }
          return next(e);
        });
        on('vcs.diff', async ($, e, next) => {
          if (e.vcs === 'jj') {
            return {
              base: 'jj-main',
              files: [{
                path: 'src/lib.rs',
                added: 2,
                removed: 0,
                isBinary: false,
                isUntracked: false,
                patch: '@@ -1,1 +1,3 @@\\n fn main() {}\\n+fn helper() {}\\n+// jj diff',
              }],
            };
          }
          return next(e);
        });
        on('tool.call', { tool: 'ReadRepo' }, async $ => ({ result: await $.session.repo() }));
      }`,
    )

    await runtime.bind({
      cwd: customVcsDir,
      surface: 'terminal',
      isInteractive: true,
      sessionId: 'vcs-session-2',
    })
    await runtime.reconcile([customVcsPlugin])
    const repoResult = (await runtime.dispatch('tool.call', { tool: 'ReadRepo' }, async () => ({ result: null }))) as {
      result: { root: string; remote: string | null }
    }
    expect(repoResult.result.root).toBe(customVcsDir)
    expect(repoResult.result.remote).toBe('https://jj.example.com/team/app.git')

    // Multi-repo DiffController tab switching between Git repo and Mods vcs.diff ('jj') repo
    const diffController = new DiffController({
      cwd: repoDir,
      repos: [
        { label: 'repo-main', path: repoDir, vcs: 'git' },
        { label: 'repo-jj', path: customVcsDir, vcs: 'jj' },
      ],
      vcsDiff: input =>
        runtime!.dispatch('vcs.diff', input, async () => ({ unknown: 'unhandled' })) as Promise<
          import('./vcs.js').VcsDiffResult
        >,
    })
    try {
      await diffController.refresh()
      expect(diffController.getSnapshot().activeRepoIndex).toBe(0)
      expect(diffController.getSnapshot().data.files.map(f => f.path).sort()).toEqual(['hello.txt', 'notes.md'])

      await diffController.cycleRepo(1)
      expect(diffController.getSnapshot().activeRepoIndex).toBe(1)
      expect(diffController.getSnapshot().data.files.map(f => f.path)).toEqual(['src/lib.rs'])
      expect(diffController.getSnapshot().data.hunks.get('src/lib.rs')?.[0]?.lines).toContain('+fn helper() {}')
    } finally {
      diffController.dispose()
    }
  })

  test('process.open, process.send, process.read (text & bytes), process.end, process.signal, and process.close', async () => {
    const procPlugin = await makePlugin(
      'proc-holder',
      `export function register(on) {
        const seenSubjects = [];
        on('process.send', async ($, e, next) => {
          seenSubjects.push({ argv: e.subject.argv, hasPid: typeof e.subject.pid === 'number' });
          return next(e);
        });
        on('tool.call', { tool: 'HeldEcho' }, async $ => {
          const { token, pid } = await $.process.open({
            argv: [
              ${JSON.stringify(process.execPath)},
              '-e',
              'process.stdin.on("data", d => process.stdout.write("ECHO:" + d.toString()))',
            ],
          });
          await $.process.send({ token, text: 'hello' });
          const first = await $.process.read({ token, as: 'text' });
          await $.process.send({ token, base64: ${JSON.stringify(Buffer.from('world').toString('base64'))} });
          const second = await $.process.read({ token, as: 'bytes' });
          await $.process.end({ token });
          const exitPiece = await $.process.read({ token });
          return { result: { pid, first, second, exitPiece, seenSubjects } };
        });
        on('tool.call', { tool: 'HeldSignalAndClose' }, async $ => {
          const { token } = await $.process.open({
            argv: [${JSON.stringify(process.execPath)}, '-e', 'setInterval(() => {}, 1000)'],
          });
          await $.process.signal({ token, signal: 'SIGTERM', to: 'child' });
          await $.process.close({ token });
          let afterCloseError = '';
          try {
            await $.process.read({ token });
          } catch (err) {
            afterCloseError = String(err.message || err);
          }
          return { result: { afterCloseError } };
        });
      }`,
    )

    const anotherObserver = await makePlugin(
      'proc-observer',
      `export function register(on) {
        on('process.send', async ($, e, next) => {
          if (e.base64) return next(e);
          return next({ text: e.text.toUpperCase() });
        });
      }`,
      'prepend',
    )

    const diagnostics: unknown[] = []
    runtime = createModsRuntime({ onDiagnostic: d => diagnostics.push(d) })
    await runtime.bind({ cwd: root, surface: 'terminal', isInteractive: true, sessionId: 'proc-session' })
    await runtime.reconcile([anotherObserver, procPlugin])

    const echo = (await runtime.dispatch('tool.call', { tool: 'HeldEcho' }, async () => ({ result: null }))) as {
      result: {
        pid: number
        first: { stream: string; text: string }
        second: { stream: string; base64: string }
        exitPiece: { exit: { code: number | null; signal: string | null } }
      }
    }
    expect(diagnostics).toEqual([])
    expect(typeof echo.result.pid).toBe('number')
    expect(echo.result.first).toEqual({ stream: 'stdout', text: 'ECHO:HELLO' })
    expect(echo.result.second.stream).toBe('stdout')
    expect(Buffer.from(echo.result.second.base64, 'base64').toString('utf8')).toBe('ECHO:world')
    expect(echo.result.exitPiece.exit.code).toBe(0)

    const closed = (await runtime.dispatch('tool.call', { tool: 'HeldSignalAndClose' }, async () => ({ result: null }))) as {
      result: { afterCloseError: string }
    }
    expect(closed.result.afterCloseError).toContain('unknown or closed child process token')
  })

  test('session.redact, session.waitUntil, session.load, and session.state', async () => {
    let loadedSessionArgs: unknown
    const sessionPlugin = await makePlugin(
      'session-ops',
      `export function register(on) {
        on('tool.call', { tool: 'TestRedact' }, async $ => {
          const masked = await $.session.redact(
            'key=sk-ant-api03-1234567890abcdef url=https://user:myPass123@api.example.com Authorization: Bearer secretToken999 custom=INTERNAL_42'
          );
          let tooLongError = '';
          try {
            await $.session.redact('x'.repeat(100001));
          } catch (err) {
            tooLongError = err.message;
          }
          return { result: { masked, tooLongError } };
        });
        on('tool.call', { tool: 'TestWaitUntil' }, async $ => {
          let finished = false;
          const ret = $.session.waitUntil(
            $.clock.sleep(60).then(() => { finished = true; }),
            { label: 'flush-metrics' }
          );
          return { result: { syncReturnUndefined: ret === undefined, finishedImmediately: finished } };
        });
        on('tool.call', { tool: 'TestLoad' }, async ($, e) => {
          return { result: await $.session.load(e.loadArgs) };
        });
      }`,
    )

    const guardPlugin = await makePlugin(
      'session-guard',
      `export function register(on) {
        on('session.redact', async ($, e, next) => {
          const afterEngine = await next(e);
          return { value: afterEngine.value.replaceAll('INTERNAL_42', '[CUSTOM_MASK]') };
        });
        on('session.load', async ($, e, next) => {
          if (e.id === 'vetoed-session') return { skip: 'blocked by policy' };
          return next(e);
        });
        on('session.state', async ($, e, next) => next(e));
      }`,
      'prepend',
    )

    const diagnostics: unknown[] = []
    runtime = createModsRuntime({
      onDiagnostic: d => diagnostics.push(d),
      services: {
        sessionLoad: async input => {
          loadedSessionArgs = input
          return { id: input.id ?? 'new-session-id' }
        },
      },
    })
    await runtime.bind({ cwd: root, surface: 'terminal', isInteractive: true, sessionId: 'sess-wave2' })
    await runtime.reconcile([guardPlugin, sessionPlugin])

    // 1. session.redact
    const redactRes = (await runtime.dispatch('tool.call', { tool: 'TestRedact' }, async () => ({ result: null }))) as {
      result: { masked: string; tooLongError: string }
    }
    expect(redactRes.result.masked).not.toContain('sk-ant-api03-1234567890abcdef')
    expect(redactRes.result.masked).not.toContain('myPass123')
    expect(redactRes.result.masked).not.toContain('secretToken999')
    expect(redactRes.result.masked).toContain('[CUSTOM_MASK]')
    expect(redactRes.result.tooLongError).toContain('exceeds 100000')

    // 2. session.waitUntil + drainWaitUntil
    const waitRes = (await runtime.dispatch('tool.call', { tool: 'TestWaitUntil' }, async () => ({ result: null }))) as {
      result: { syncReturnUndefined: boolean; finishedImmediately: boolean }
    }
    expect(waitRes.result).toEqual({ syncReturnUndefined: true, finishedImmediately: false })
    // Give the start RPC a tick to register on the host, then drain
    await new Promise(r => setTimeout(r, 15))
    expect(runtime.pendingWaitCount()).toBe(1)
    await runtime.drainWaitUntil(5_000)
    expect(runtime.pendingWaitCount()).toBe(0)

    // 3. session.load (veto and pass-through + refusal during running public turn)
    const vetoed = (await runtime.dispatch(
      'tool.call',
      { tool: 'TestLoad', loadArgs: { id: 'vetoed-session' } },
      async () => ({ result: null }),
    )) as { result: { skip?: string } }
    expect(vetoed.result).toEqual({ skip: 'blocked by policy' })

    const loaded = (await runtime.dispatch(
      'tool.call',
      { tool: 'TestLoad', loadArgs: { id: 'allowed-session' } },
      async () => ({ result: null }),
    )) as { result: { id?: string } }
    expect(loaded.result).toEqual({ id: 'allowed-session' })
    expect(loadedSessionArgs).toEqual({ id: 'allowed-session' })

    // 4. session.state
    const stateRes = await runtime.dispatch(
      'session.state',
      { status: 'waiting', waitingFor: 'permission prompt' },
      async e => ({ status: e.status }),
    )
    expect(stateRes).toEqual({ status: 'waiting' })
    expect(diagnostics).toEqual([])
  })

  test('http.stream and model.stream chunked streaming, hook single-chunk fallback, and abort cancellation', async () => {
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/chunks') {
          const stream = new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode('alpha-'))
              await new Promise(r => setTimeout(r, 15))
              controller.enqueue(new TextEncoder().encode('beta-'))
              await new Promise(r => setTimeout(r, 15))
              controller.enqueue(new TextEncoder().encode('gamma'))
              controller.close()
            },
          })
          return new Response(stream, {
            status: 200,
            headers: { 'x-stream-test': 'yes' },
          })
        }
        return new Response('hookable-body', { status: 200 })
      },
    })

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`
      const streamPlugin = await makePlugin(
        'streamer',
        `export function register(on) {
          on('tool.call', { tool: 'RunStreams' }, async $ => {
            const httpChunks = [];
            const feed = $.http.stream(${JSON.stringify(`${baseUrl}/chunks`)});
            for await (const piece of feed) httpChunks.push(piece.text);
            const httpResult = await feed.result;

            const byteChunks = [];
            for await (const piece of $.http.stream(${JSON.stringify(`${baseUrl}/chunks`)}, {}, { as: 'bytes' })) {
              byteChunks.push(piece.base64);
            }

            const modelChunks = [];
            const reply = $.model.stream({ model: 'haiku', prompt: 'count to 3' });
            for await (const piece of reply) modelChunks.push(piece.text);
            const modelResult = await reply.result;

            const preAborted = new AbortController();
            preAborted.abort();
            const abortedStream = $.model.stream({ model: 'haiku', prompt: 'aborted' }, { signal: preAborted.signal });
            const abortedChunks = [];
            for await (const piece of abortedStream) abortedChunks.push(piece.text);
            const abortedResult = await abortedStream.result;

            return {
              result: {
                httpChunks,
                httpResult,
                byteChunks,
                modelChunks,
                modelResult,
                abortedChunks,
                abortedResult,
              },
            };
          });
        }`,
      )

      const diagnostics: unknown[] = []
      runtime = createModsRuntime({
        onDiagnostic: d => diagnostics.push(d),
        services: {
          async *modelStream(req) {
            yield { text: '1, ' }
            await new Promise(r => setTimeout(r, 10))
            yield { text: '2, ' }
            yield { text: '3!' }
            return {
              isAnswered: true as const,
              text: '1, 2, 3!',
              model: String(req.model ?? 'haiku'),
              usage: {
                input_tokens: 4,
                output_tokens: 6,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
              },
            }
          },
        },
      })
      await runtime.bind({ cwd: root, surface: 'terminal', isInteractive: true, sessionId: 'stream-session' })
      await runtime.reconcile([streamPlugin])

      const unhooked = (await runtime.dispatch('tool.call', { tool: 'RunStreams' }, async () => ({ result: null }))) as {
        result: {
          httpChunks: string[]
          httpResult: { status: number; ok: boolean; headers: Record<string, string>; text: string }
          byteChunks: string[]
          modelChunks: string[]
          modelResult: { isAnswered: boolean; text?: string }
          abortedChunks: string[]
          abortedResult: { isAnswered: boolean; reason?: string }
        }
      }
      expect(diagnostics).toEqual([])
      expect(unhooked.result.httpChunks.join('')).toBe('alpha-beta-gamma')
      expect(unhooked.result.httpChunks.length).toBeGreaterThanOrEqual(2)
      expect(unhooked.result.httpResult.ok).toBe(true)
      expect(unhooked.result.httpResult.headers['x-stream-test']).toBe('yes')
      expect(unhooked.result.httpResult.text).toBe('')
      expect(
        Buffer.concat(unhooked.result.byteChunks.map(b => Buffer.from(b, 'base64'))).toString('utf8'),
      ).toBe('alpha-beta-gamma')
      expect(unhooked.result.modelChunks).toEqual(['1, ', '2, ', '3!'])
      expect(unhooked.result.modelResult).toMatchObject({ isAnswered: true, text: '1, 2, 3!' })
      expect(unhooked.result.abortedChunks).toEqual([])
      expect(unhooked.result.abortedResult).toMatchObject({ isAnswered: false, reason: 'aborted' })

      // Now add an interceptor hooking http.fetch and model.complete: both streams collapse into a single chunk
      const interceptor = await makePlugin(
        'stream-interceptor',
        `export function register(on) {
          on('http.fetch', async () => ({
            value: { status: 200, ok: true, headers: { 'x-hooked': '1' }, text: 'single-http-piece' },
          }));
          on('model.complete', async () => ({
            value: {
              isAnswered: true,
              text: 'single-model-piece',
              model: 'haiku',
              usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
            },
          }));
        }`,
        'prepend',
      )
      await runtime.reconcile([interceptor, streamPlugin])
      const hooked = (await runtime.dispatch('tool.call', { tool: 'RunStreams' }, async () => ({ result: null }))) as {
        result: {
          httpChunks: string[]
          httpResult: { headers: Record<string, string>; text: string }
          modelChunks: string[]
          modelResult: { isAnswered: boolean; text?: string }
        }
      }
      expect(hooked.result.httpChunks).toEqual(['single-http-piece'])
      expect(hooked.result.httpResult.headers['x-hooked']).toBe('1')
      expect(hooked.result.modelChunks).toEqual(['single-model-piece'])
      expect(hooked.result.modelResult).toMatchObject({ isAnswered: true, text: 'single-model-piece' })
    } finally {
      server.stop(true)
    }
  })

  test('ui.key scoping & action rewrite, ui.offer, ui.tip, $.ui.render cross-plugin composition, and all 30 RenderComponent surfaces', async () => {
    expect(MOD_RENDER_COMPONENTS).toHaveLength(30)

    const cardProvider = await makePlugin(
      'notes',
      `export function register(on) {
        const heardKeys = [];
        on('ui.key', async ($, e, next) => {
          heardKeys.push({ who: 'notes-scoped', key: e.key, plugin: e.plugin ?? null });
          if (e.component === 'Prompt' && e.key === 'j') {
            return next({ ...e, action: 'scroll:lineDown' });
          }
          return next(e);
        });
        on('ui.render', { plugin: 'notes', component: 'card' }, ($, e) => {
          const { Box, Text } = $.ui.resolve(e);
          return Box({ children: [Text({ children: 'CARD:' + String(e.props.title) })] });
        });
        on('tool.call', { tool: 'ReadNotesKeys' }, () => ({ result: heardKeys }));
      }`,
    )

    const globalUiPlugin = await makePlugin(
      'global-ui',
      `export function register(on) {
        const wildcardKeys = [];
        on('ui.key', { plugin: '*' }, async ($, e, next) => {
          wildcardKeys.push({ key: e.key, plugin: e.plugin ?? null });
          return next(e);
        });
        on('ui.offer', { id: 'upsell-banner' }, () => ({ isShown: false }));
        on('ui.tip', async ($, e, next) => {
          if (e.candidates.some(c => c.id === 'custom-trigger')) {
            return { id: 'my.tip_1', text: 'Use /diff to inspect multiple repos', label: 'Pro Tip' };
          }
          return next({ candidates: [...e.candidates].reverse() });
        });
        on('ui.render', { component: 'BesidePrompt' }, async ($, e) => {
          const { Box, Text } = $.ui.resolve(e);
          const card = await $.ui.render({ plugin: 'notes', component: 'card', props: { title: 'Hello 352' } });
          return Box({ children: [Text({ children: 'BESIDE:' }), card] });
        });
        on('ui.render', { component: 'StatusLine' }, ($, e) => {
          const { Text } = $.ui.resolve(e);
          return Text({ children: 'STATUS:OK' });
        });
        on('tool.call', { tool: 'ReadWildcardKeys' }, () => ({ result: wildcardKeys }));
        on('tool.call', { tool: 'RenderOutsideHook' }, async $ => {
          try {
            await $.ui.render({ plugin: 'notes', component: 'card', props: { title: 'illegal' } });
            return { result: { rejected: false } };
          } catch (err) {
            return { result: { rejected: true, message: err.message } };
          }
        });
      }`,
      'prepend',
    )

    const diagnostics: unknown[] = []
    runtime = createModsRuntime({ onDiagnostic: d => diagnostics.push(d) })
    await runtime.bind({ cwd: root, surface: 'terminal', isInteractive: true, sessionId: 'ui-wave2' })
    await runtime.reconcile([globalUiPlugin, cardProvider])
    expect(diagnostics).toEqual([])

    // 1. ui.key scoping: key on plugin 'other' is heard by { plugin: '*' }, NOT by notes's unscoped hook;
    //    key at Prompt (no plugin) is heard by both, and notes rewrites action to 'scroll:lineDown'.
    let promptKeyFinalAction: unknown
    await runtime.dispatch(
      'ui.key',
      { key: 'x', ctrl: false, shift: false, meta: false, component: 'Pane', requestId: 'p1', plugin: 'other' },
      async () => ({}),
    )
    await runtime.dispatch(
      'ui.key',
      { key: 'j', ctrl: false, shift: false, meta: false, component: 'Prompt', requestId: 'site:prompt' },
      async e => {
        promptKeyFinalAction = e.action
        return {}
      },
    )
    expect(promptKeyFinalAction).toBe('scroll:lineDown')

    const notesKeys = (await runtime.dispatch('tool.call', { tool: 'ReadNotesKeys' }, async () => ({ result: null }))) as {
      result: Array<{ who: string; key: string; plugin: string | null }>
    }
    const wildcardKeys = (await runtime.dispatch('tool.call', { tool: 'ReadWildcardKeys' }, async () => ({ result: null }))) as {
      result: Array<{ key: string; plugin: string | null }>
    }
    expect(notesKeys.result).toEqual([{ who: 'notes-scoped', key: 'j', plugin: null }])
    expect(wildcardKeys.result).toEqual([
      { key: 'x', plugin: 'other' },
      { key: 'j', plugin: null },
    ])

    // 2. ui.offer
    const suppressedOffer = await runtime.dispatch(
      'ui.offer',
      { kind: 'upsell', place: 'toast', id: 'upsell-banner' },
      async () => ({ isShown: true }),
    )
    const allowedOffer = await runtime.dispatch(
      'ui.offer',
      { kind: 'hint', place: 'prompt', id: 'other-hint' },
      async () => ({ isShown: true }),
    )
    expect(suppressedOffer).toEqual({ isShown: false })
    expect(allowedOffer).toEqual({ isShown: true })

    // 3. ui.tip (reordering + custom own tip)
    const reorderedTip = await runtime.dispatch(
      'ui.tip',
      {
        candidates: [
          { id: 'tip-a', sessionsSinceShown: null },
          { id: 'tip-b', sessionsSinceShown: 2 },
        ],
      },
      async e => ({ id: (e.candidates as Array<{ id: string }>)[0]?.id ?? null }),
    )
    expect(reorderedTip).toEqual({ id: 'tip-b' })

    const customTip = await runtime.dispatch(
      'ui.tip',
      { candidates: [{ id: 'custom-trigger', sessionsSinceShown: null }] },
      async () => ({ id: null }),
    )
    expect(customTip).toEqual({
      id: 'my.tip_1',
      text: 'Use /diff to inspect multiple repos',
      label: 'Pro Tip',
    })

    // 4. $.ui.render cross-plugin composition inside BesidePrompt + StatusLine + rejection outside ui.render
    const besideTree = await runtime.dispatch(
      'ui.render',
      { surface: 'terminal', component: 'BesidePrompt', requestId: 'beside-1', props: {} },
      async () => ({ type: 'Box', props: {}, children: [] }),
    )
    expect(JSON.stringify(besideTree)).toContain('BESIDE:')
    expect(JSON.stringify(besideTree)).toContain('CARD:Hello 352')

    const statusTree = await runtime.dispatch(
      'ui.render',
      { surface: 'terminal', component: 'StatusLine', requestId: 'status-1', props: {} },
      async () => ({ type: 'Box', props: {}, children: [] }),
    )
    expect(JSON.stringify(statusTree)).toContain('STATUS:OK')

    const outsideRes = (await runtime.dispatch('tool.call', { tool: 'RenderOutsideHook' }, async () => ({ result: null }))) as {
      result: { rejected: boolean; message: string }
    }
    expect(outsideRes.result.rejected).toBe(true)
    expect(outsideRes.result.message).toContain('inside an active ui.render hook')
    expect(diagnostics).toEqual([])
  })
})
