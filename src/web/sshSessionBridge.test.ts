import { afterEach, describe, expect, it } from 'bun:test'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { SSHSession, SSHSessionOptions, SSHSessionProgress } from '../ssh/createSSHSession.js'
import {
  deleteSSHMirrorTranscript,
  readSSHAgentIssuersCache,
  readSSHAgentTranscriptCache,
  readSSHMirrorSnippet,
  readSSHMirrorSummary,
  readSSHMirrorTranscript,
  recordSSHMirrorLine,
  sanitizeSSHExtraArgs,
  spawnSSHSessionBridge,
  sshTranscriptFile,
  truncateSSHMirrorFromMessage,
  writeSSHAgentIssuersCache,
  writeSSHAgentTranscriptCache,
  writeSSHMirrorMessages,
} from './sshSessionBridge.js'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-bridge-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeFakeRemoteProc() {
  const emitter = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  let killed = false
  const proc = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    pid: 42424,
    kill(sig: NodeJS.Signals = 'SIGTERM') {
      killed = true
      emitter.emit('close', null, sig)
      return true
    },
  })
  Object.defineProperty(proc, 'killed', { get: () => killed, enumerable: true })
  return { proc: proc as unknown as ChildProcess, stdin, stdout, stderr, emitter }
}

describe('sanitizeSSHExtraArgs', () => {
  it('strips local-only filesystem flags while preserving remote-compatible flags', () => {
    expect(
      sanitizeSSHExtraArgs([
        '--managed-settings',
        '/etc/claude/settings.json',
        '--setting-sources=user,project',
        '--settings',
        '/Users/local/.claude/settings.json',
        '--add-dir',
        '/Users/local/extra',
        '--verbose',
      ]),
    ).toEqual(['--verbose'])
  })
})

describe('spawnSSHSessionBridge', () => {
  it('emits ui_status progress, buffers stdin until ready, flushes in order, and forwards output', async () => {
    const remote = makeFakeRemoteProc()
    const receivedStdin: string[] = []
    remote.stdin.on('data', chunk => receivedStdin.push(String(chunk)))

    let resolveSession!: (s: SSHSession) => void
    let capturedOpts: SSHSessionOptions | undefined
    let capturedProgress: SSHSessionProgress | undefined

    const readyEvents: { remoteCwd: string; sshRemoteToken?: string; target: string }[] = []
    const stdoutLines: Record<string, unknown>[] = []

    const bridge = spawnSSHSessionBridge({
      sshHost: 'orb',
      sessionId: '11111111-1111-4111-8111-111111111111',
      cwd: '~/projects/demo',
      localVersion: '2.1.0-test',
      permissionMode: 'acceptEdits',
      model: 'sonnet',
      effort: 'high',
      autoCompactWindow: 150_000,
      emitSessionState: true,
      fileCheckpointing: true,
      mcpAppsHost: true,
      sessionArgs: ['--settings', '/local/only.json'],
      onReady: info => readyEvents.push(info),
      createSessionFn: (opts, progress) => {
        capturedOpts = opts
        capturedProgress = progress
        return new Promise<SSHSession>(resolve => {
          resolveSession = resolve
        })
      },
    })

    let outBuf = ''
    bridge.stdout?.on('data', chunk => {
      outBuf += String(chunk)
      let idx: number
      while ((idx = outBuf.indexOf('\n')) !== -1) {
        const line = outBuf.slice(0, idx).trim()
        outBuf = outBuf.slice(idx + 1)
        if (line) stdoutLines.push(JSON.parse(line) as Record<string, unknown>)
      }
    })
    await new Promise(r => setTimeout(r, 5))

    // Initial connecting status is emitted before SSH session resolves
    expect(stdoutLines[0]).toEqual({
      type: 'system',
      subtype: 'ui_status',
      plugin: 'claude-ssh',
      text: 'Connecting to orb…',
    })

    // Buffer a user prompt before SSH probe/deploy finishes
    const promptLine = JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi remote' } }) + '\n'
    bridge.stdin?.write(promptLine)
    capturedProgress?.onProgress('Probing remote environment…')

    expect(capturedOpts?.extraCliArgs).toEqual([
      '--session-id',
      '11111111-1111-4111-8111-111111111111',
      '--effort',
      'high',
    ])
    expect(capturedOpts?.extraEnv).toEqual({
      CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1',
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
      CLAUDE_CODE_MCP_APPS_HOST: '1',
    })

    resolveSession({
      proc: remote.proc,
      proxy: { provider: 'anthropic', authKind: 'oauth', socketPath: '/tmp/r.sock', stop: () => {} },
      target: 'ubuntu@orb',
      remoteCwd: '/home/ubuntu/projects/demo',
      sshRemoteToken: 'tok-123',
      createManager: () => {
        throw new Error('unused')
      },
      getStderrTail: () => '',
    })

    await new Promise(r => setTimeout(r, 20))

    expect(readyEvents).toEqual([
      {
        remoteCwd: '/home/ubuntu/projects/demo',
        sshRemoteToken: 'tok-123',
        target: 'ubuntu@orb',
      },
    ])

    // Buffered autoCompactWindow control_request + user prompt arrive in exact order
    const flushed = receivedStdin.join('').trim().split('\n').map(l => JSON.parse(l))
    expect(flushed[0]).toMatchObject({
      type: 'control_request',
      request: { subtype: 'apply_flag_settings', settings: { autoCompactWindow: 150_000 } },
    })
    expect(flushed[1]).toMatchObject({ type: 'user', uuid: 'u1' })

    // Progress was cleared with empty ui_status, and remote stdout streams through
    expect(stdoutLines).toContainEqual({
      type: 'system',
      subtype: 'ui_status',
      plugin: 'claude-ssh',
      text: 'Probing remote environment…',
    })
    expect(stdoutLines).toContainEqual({
      type: 'system',
      subtype: 'ui_status',
      plugin: 'claude-ssh',
      text: '',
    })

    remote.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' }) + '\n')
    await new Promise(r => setTimeout(r, 10))
    expect(stdoutLines.at(-1)).toMatchObject({ type: 'result', result: 'ok' })

    const closed = new Promise<number | null>(resolve => bridge.once('close', code => resolve(code)))
    remote.emitter.emit('close', 0, null)
    expect(await closed).toBe(0)
  })

  it('surfaces SSH connection failures as a synthetic assistant error message and exits with code 1', async () => {
    const stdoutLines: Record<string, unknown>[] = []
    let stderrText = ''

    const bridge = spawnSSHSessionBridge({
      sshHost: 'unreachable.invalid',
      sessionId: '22222222-2222-4222-8222-222222222222',
      localVersion: '2.1.0-test',
      createSessionFn: async () => {
        throw new Error('SSH probe failed', { cause: new Error('Permission denied (publickey)') })
      },
    })

    bridge.stdout?.on('data', chunk => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        stdoutLines.push(JSON.parse(line) as Record<string, unknown>)
      }
    })
    bridge.stderr?.on('data', chunk => {
      stderrText += String(chunk)
    })

    const exitCode = await new Promise<number | null>(resolve => bridge.once('close', code => resolve(code)))
    expect(exitCode).toBe(1)
    expect(stderrText).toContain('SSH probe failed: Permission denied (publickey)')
    expect(stdoutLines.some(m => m.type === 'assistant' && m.isApiErrorMessage === true)).toBe(true)
  })

  it('cleans up late-resolving SSH session if killed while still connecting', async () => {
    const remote = makeFakeRemoteProc()
    let proxyStopped = false
    let resolveSession!: (s: SSHSession) => void

    const bridge = spawnSSHSessionBridge({
      sshHost: 'orb',
      sessionId: '33333333-3333-4333-8333-333333333333',
      localVersion: '2.1.0-test',
      createSessionFn: () =>
        new Promise<SSHSession>(resolve => {
          resolveSession = resolve
        }),
    })

    const closed = new Promise<NodeJS.Signals | null>(resolve => bridge.once('close', (_code, sig) => resolve(sig)))
    bridge.kill('SIGTERM')
    expect(await closed).toBe('SIGTERM')

    resolveSession({
      proc: remote.proc,
      proxy: {
        provider: 'anthropic',
        authKind: 'oauth',
        socketPath: '/tmp/r.sock',
        stop: () => {
          proxyStopped = true
        },
      },
      target: 'orb',
      remoteCwd: '/home/ubuntu',
      createManager: () => {
        throw new Error('unused')
      },
      getStderrTail: () => '',
    })
    await new Promise(r => setTimeout(r, 10))
    expect(remote.proc.killed).toBe(true)
    expect(proxyStopped).toBe(true)
  })
})

describe('SSH mirror transcript storage', () => {
  it('records deduplicated user turns, assistant replies, snippets, and summaries outside projects/', async () => {
    const configDir = makeTempDir()
    const sid = '44444444-4444-4444-8444-444444444444'
    const seen = new Set<string>()

    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({
        type: 'user',
        uuid: 'u-1',
        message: { role: 'user', content: [{ type: 'text', text: 'Inspect remote uname' }] },
      }),
      'client',
      seen,
    )
    // Duplicate replay from child should be deduplicated
    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({
        type: 'user',
        uuid: 'u-1',
        isReplay: true,
        message: { role: 'user', content: [{ type: 'text', text: 'Inspect remote uname' }] },
      }),
      'child',
      seen,
    )
    // Subagent message with parent_tool_use_id is excluded from main mirror
    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: 'toolu_sub',
        message: { role: 'assistant', content: [{ type: 'text', text: 'subagent internal' }] },
      }),
      'child',
      seen,
    )
    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { role: 'assistant', content: [{ type: 'text', text: 'Linux orb 6.12 aarch64' }] },
      }),
      'child',
      seen,
    )

    const page = await readSSHMirrorTranscript(configDir, sid, undefined, 50, {
      sshHost: 'orb',
      remoteCwd: '/home/ubuntu',
    })
    expect(page).toMatchObject({
      total: 2,
      start: 0,
      cwd: '/home/ubuntu',
      ssh_host: 'orb',
      title: 'Inspect remote uname',
    })
    expect(await readSSHMirrorSnippet(configDir, sid)).toBe('Linux orb 6.12 aarch64')

    const summary = await readSSHMirrorSummary(configDir, sid, {
      sshHost: 'orb',
      remoteCwd: '/home/ubuntu',
      updatedAt: 1000,
    })
    expect(summary.lastPrompt).toBe('Inspect remote uname')
    expect(summary.lastModified).toBeGreaterThanOrEqual(1000)

    await deleteSSHMirrorTranscript(configDir, sid)
    expect(await Bun.file(sshTranscriptFile(configDir, sid)).exists()).toBe(false)
  })

  it('decodes multi-byte CJK and Emoji prompts without corruption when straddling the 64 KiB chunk boundary', async () => {
    const configDir = makeTempDir()
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const CHUNK = 64 * 1024

    for (const [idx, prompt] of ['你好世界', '🚀发射测试'].entries()) {
      const sid = `55555555-4444-4444-8444-44444444444${idx}`
      const file = sshTranscriptFile(configDir, sid)
      mkdirSync(join(file, '..'), { recursive: true })

      const userLine = Buffer.from(
        JSON.stringify({
          type: 'user',
          isReplay: true,
          message: { role: 'user', content: prompt },
        }) + '\n',
        'utf8',
      )
      const promptStart = userLine.indexOf(Buffer.from(prompt, 'utf8'))
      // Split the first multi-byte character right across the 64 KiB boundary from EOF.
      const splitOffset = promptStart + 1
      const bytesAfterSplitInUserLine = userLine.length - splitOffset
      const fillerOverhead = Buffer.byteLength(
        JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '' }] } }) + '\n',
        'utf8',
      )
      const fillerTextLen = CHUNK - bytesAfterSplitInUserLine - fillerOverhead
      expect(fillerTextLen).toBeGreaterThan(0)
      const fillerLine = Buffer.from(
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(fillerTextLen) }] },
        }) + '\n',
        'utf8',
      )
      const headPad = Buffer.from(
        JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'head' }] } }) + '\n',
        'utf8',
      )
      const full = Buffer.concat([headPad, userLine, fillerLine])
      // Verify the 64 KiB boundary from EOF lands strictly inside the first multi-byte char of prompt.
      expect(full.length - CHUNK).toBe(headPad.length + splitOffset)
      writeFileSync(file, full)

      const summary = await readSSHMirrorSummary(configDir, sid, {
        sshHost: 'orb',
        remoteCwd: '/home/ubuntu',
        updatedAt: 1000,
      })
      expect(summary.lastPrompt).toBe(prompt)
    }
  })

  it('mirrors hook/goal/task/cost events, computes rewindPoints, truncates, writes messages, and caches agent data', async () => {
    const configDir = makeTempDir()
    const sid = '66666666-4444-4444-8444-444444444444'
    const seen = new Set<string>()
    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'first prompt' } }),
      'client',
      seen,
    )
    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({ type: 'system', subtype: 'hook_response', uuid: 'h1', hook_name: 'pre' }),
      'child',
      seen,
    )
    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({ type: 'system', subtype: 'goal_state_changed', uuid: 'g1', goal: { active: true } }),
      'child',
      seen,
    )
    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({ type: 'system', subtype: 'task_started', uuid: 't1', task_id: 'tk1' }),
      'child',
      seen,
    )
    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({ type: 'result', uuid: 'r1', total_cost_usd: 0.42 }),
      'child',
      seen,
    )
    recordSSHMirrorLine(
      configDir,
      sid,
      JSON.stringify({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'second prompt' } }),
      'client',
      seen,
    )

    const full = await readSSHMirrorTranscript(configDir, sid, undefined, 50)
    expect(full?.messages.some(m => (m as { subtype?: string }).subtype === 'hook_response')).toBe(true)
    expect(full?.messages.some(m => (m as { subtype?: string }).subtype === 'goal_state_changed')).toBe(true)
    expect(full?.messages.some(m => (m as { subtype?: string }).subtype === 'task_started')).toBe(true)
    expect(full?.rewindPoints).toEqual(['u1', 'u2'])

    await truncateSSHMirrorFromMessage(configDir, sid, 'u2')
    const afterTrunc = await readSSHMirrorTranscript(configDir, sid, undefined, 50)
    expect(afterTrunc?.messages.some(m => (m as { uuid?: string }).uuid === 'u2')).toBe(false)
    expect(afterTrunc?.rewindPoints).toEqual(['u1'])

    const forkId = '77777777-4444-4444-8444-444444444444'
    await writeSSHMirrorMessages(configDir, forkId, [
      { type: 'user', uuid: 'fu1', message: { role: 'user', content: 'forked' } },
    ])
    const forkRead = await readSSHMirrorTranscript(configDir, forkId, undefined, 50)
    expect(forkRead?.messages.length).toBe(1)

    await writeSSHAgentTranscriptCache(configDir, sid, 'ag-1', [
      { type: 'assistant', uuid: 'aa1', message: { role: 'assistant', content: 'cached' } },
    ])
    expect(await readSSHAgentTranscriptCache(configDir, sid, 'ag-1')).toHaveLength(1)

    await writeSSHAgentIssuersCache(configDir, sid, { 'ag-1': 'tu-1' })
    expect(await readSSHAgentIssuersCache(configDir, sid)).toEqual({ 'ag-1': 'tu-1' })
  })
})
