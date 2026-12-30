import { expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StdoutMessage } from '../entrypoints/sdk/controlTypes.js'

const childFlag = 'CLAUDE_CODE_SDK_CONTROL_REQUESTS_TEST_CHILD'
if (process.env[childFlag] !== '1') {
  test('newer Agent SDK control requests (isolated)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-sdk-control-'))
    // A small repo of its own: in this checkout, get_workspace_diff's git calls
    // (--no-optional-locks never saves a refresh) rehash every stat-dirty file,
    // which under load outlasts the child's 5s per-test timeout.
    const work = mkdtempSync(join(tmpdir(), 'cc-sdk-control-work-'))
    const git = (...args: string[]) => Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: work })
    writeFileSync(join(work, 'package.json'), '{ "name": "fixture" }\n')
    git('init', '-q')
    git('add', 'package.json')
    git('commit', '-qm', 'fixture')
    writeFileSync(join(work, 'package.json'), '{ "name": "fixture", "private": true }\n')
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:ANTHROPIC_|OPENAI_|CLAUDE_CODE_OAUTH_|CLAUDE_CODE_API_KEY_|CLAUDE_CODE_MESSAGING_|CLAUDE_CODE_USE_|CLAUDE_CODE_REMOTE)/.test(key)))
    try {
      const child = Bun.spawn([process.execPath, 'test', '--feature=UDS_INBOX', '--feature=KAIROS_CHANNELS', import.meta.path], {
        cwd: work,
        env: { ...env, [childFlag]: '1', HOME: home, CLAUDE_CONFIG_DIR: home,
          ANTHROPIC_API_KEY: 'test-only-not-a-real-key', DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
        stdout: 'pipe', stderr: 'pipe',
      })
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
      if (code !== 0) throw new Error(`${stdout}\n${stderr}`)
      console.log(`${stdout}\n${stderr}`.match(/\d+ pass[\s\S]*?Ran [^\n]+/)?.[0])
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 60_000)
} else {
  ;(globalThis as typeof globalThis & { MACRO: MacroGlobals }).MACRO = { VERSION: 'test' }
  const { runHeadless } = await import('./print.js')
  const { StructuredIO } = await import('./structuredIO.js')
  const { getDefaultAppState } = await import('../state/AppStateStore.js')
  const { createStore } = await import('../state/store.js')
  const { onChangeAppState } = await import('../state/onChangeAppState.js')
  const grove = await import('../services/api/grove.js')
  const growthbook = await import('../services/analytics/growthbook.js')
  const env = await import('../utils/envUtils.js')
  const shutdown = await import('../utils/gracefulShutdown.js')
  const processUtils = await import('../utils/process.js')
  const stdoutGuard = await import('../utils/streamJsonStdoutGuard.js')
  const modelStrings = await import('../utils/model/modelStrings.js')
  const toolPool = await import('../tools.js')
  const { SandboxManager } = await import('../utils/sandbox/sandbox-adapter.js')
  const { readFileSync } = await import('node:fs')

  let written: StdoutMessage[] = []
  async function run(requests: Record<string, unknown>[], store = createStore(getDefaultAppState(), onChangeAppState)) {
    const frames: StdoutMessage[] = []
    written = frames
    const receipts = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
    const mocks = [
      spyOn(grove, 'isQualifiedForGrove').mockResolvedValue(false),
      spyOn(growthbook, 'initializeGrowthBook').mockResolvedValue(undefined),
      spyOn(env, 'isBareMode').mockReturnValue(true),
      spyOn(shutdown, 'gracefulShutdownSync').mockImplementation(() => {}),
      spyOn(processUtils, 'registerProcessOutputErrorHandlers').mockImplementation(() => {}),
      spyOn(stdoutGuard, 'installStreamJsonStdoutGuard').mockImplementation(() => () => {}),
      spyOn(modelStrings, 'ensureModelStringsInitialized').mockResolvedValue(undefined),
      spyOn(toolPool, 'assembleToolPool').mockReturnValue([]),
      spyOn(SandboxManager, 'getSandboxUnavailableReason').mockReturnValue(undefined),
      spyOn(SandboxManager, 'isSandboxingEnabled').mockReturnValue(false),
      spyOn(StructuredIO.prototype, 'write').mockImplementation(async message => {
        frames.push(message)
        if (message.type === 'control_response') receipts.get(message.response.request_id)?.resolve()
      }),
    ]
    async function* input() {
      for (const [i, request] of requests.entries()) {
        receipts.set(String(i), Promise.withResolvers<void>())
        yield JSON.stringify({ type: 'control_request', request_id: String(i), request }) + '\n'
        await receipts.get(String(i))!.promise
      }
    }
    try {
      await runHeadless(input(), store.getState, store.setState, [], [], {}, [], {
        outputFormat: 'stream-json', verbose: true, sessionStartHooksPromise: Promise.resolve([]),
      } as Parameters<typeof runHeadless>[7])
    } finally {
      for (const mock of mocks) mock.mockRestore()
    }
    return frames.filter(frame => frame.type === 'control_response').map(frame => frame.response as Record<string, any>)
  }

  test('send_task_message routes like typing into an agent view; get_task_output reads a Terminal screen', async () => {
    const base = { description: 'd', startTime: 0, outputFile: '/dev/null', outputOffset: 0, notified: false }
    const initial = getDefaultAppState()
    const store = createStore({
      ...initial,
      tasks: {
        a1: { ...base, id: 'a1', type: 'local_agent', status: 'running', agentId: 'a1', prompt: 'p', messages: [], pendingMessages: [] },
        a2: { ...base, id: 'a2', type: 'local_agent', status: 'killed', agentId: 'a2', prompt: 'p', messages: [], pendingMessages: [], stoppedByUser: true },
        t1: { ...base, id: 't1', type: 'in_process_teammate', status: 'running', identity: { agentId: 'alice@team', resumableAgentId: 'aalice-1' }, messages: [], pendingUserMessages: [] },
        t2: { ...base, id: 't2', type: 'in_process_teammate', status: 'completed', messages: [], pendingUserMessages: [] },
        term1: { ...base, id: 'term1', type: 'interactive_terminal', status: 'running', sessionId: 's', command: 'bash', args: [], cwd: '/', cols: 80, rows: 24, preview: '$ echo hi\nhi', closed: false },
      } as unknown as typeof initial.tasks,
    }, onChangeAppState)
    const [queued, stopped, injected, teammateGone, unknown, empty, screen] = await run([
      { subtype: 'send_task_message', task_id: 'a1', text: 'also check the appendix' },
      { subtype: 'send_task_message', task_id: 'a2', text: 'x' },
      { subtype: 'send_task_message', task_id: 't1', text: 'hello teammate' },
      { subtype: 'send_task_message', task_id: 't2', text: 'x' },
      { subtype: 'send_task_message', task_id: 'nosuch', text: 'x' },
      { subtype: 'send_task_message', task_id: 'a1', text: '  ' },
      { subtype: 'get_task_output', task_id: 'term1' },
    ], store)
    expect(queued.response).toEqual({ delivery: 'queued' })
    const tasks = store.getState().tasks as Record<string, any>
    expect(tasks.a1.pendingMessages).toEqual([{ text: 'also check the appendix', fromUser: true }])
    // Shown in its view from the queue until the agent reads it (#825).
    expect(tasks.a1.messages).toHaveLength(0)
    // The host speaks for the user, who may resume an agent they stopped (2.1.329); this one has no transcript to resume from.
    expect(stopped).toMatchObject({ subtype: 'error', error: 'send_task_message: No transcript found for agent ID: a2' })
    // A teammate's transcript is named by its agent id, which the web server keys sends by (#826).
    expect(injected.response).toEqual({ delivery: 'injected', agent_id: 'aalice-1' })
    expect(tasks.t1.pendingUserMessages).toEqual(['hello teammate'])
    expect(teammateGone).toMatchObject({ subtype: 'error', error: 'send_task_message: teammate has stopped; message was not sent' })
    expect(unknown).toMatchObject({ subtype: 'error', error: 'send_task_message: no agent or teammate task' })
    expect(empty).toMatchObject({ subtype: 'error', error: 'send_task_message: task_id and text must be non-empty strings' })
    expect(screen.response).toEqual({ output: '$ echo hi\nhi', total_bytes: 12, truncated: false })
  })

  test('fork terminal requests: screen format, background task listing and send_terminal_input validation', async () => {
    const { createMonitorEventStream } = await import('../tools/MonitorTool/monitorEvents.js')
    const events = createMonitorEventStream({ taskRef: { id: 'm1' }, description: 'watch', killTask: () => false, now: () => 1000, notify: () => {} })
    events.onData('epoch 1 done\n')
    events.flush()
    const base = { description: 'd', startTime: 0, outputFile: '/dev/null', outputOffset: 0, notified: false }
    const shell = { completionStatusSentInAttachment: false, shellCommand: null, lastReportedTotalLines: 0, isBackgrounded: true }
    const initial = getDefaultAppState()
    const store = createStore({
      ...initial,
      tasks: {
        term1: { ...base, id: 'term1', type: 'interactive_terminal', status: 'running', sessionId: 'term-9', command: '/usr/bin/python3', args: ['-q'], requestedCommand: 'python3 -q', cwd: '/', cols: 80, rows: 24, preview: '>>> 1+1\n\n2', closed: false, agentId: 'a1' },
        term2: { ...base, id: 'term2', type: 'interactive_terminal', status: 'completed', endTime: 5000, sessionId: 'term-8', command: 'bash', args: [], cwd: '/', cols: 80, rows: 24, preview: '', closed: true, exitCode: 0 },
        b1: { ...base, ...shell, id: 'b1', type: 'local_bash', status: 'running', command: 'sleep 300', kind: 'bash' },
        m1: { ...base, ...shell, id: 'm1', type: 'local_bash', status: 'killed', endTime: 2000, command: 'tail -f log', description: 'watch', kind: 'monitor', result: { code: 143, interrupted: true } },
        a1: { ...base, id: 'a1', type: 'local_agent', status: 'running', agentId: 'a1', prompt: 'p', messages: [], pendingMessages: [] },
      } as unknown as typeof initial.tasks,
    }, onChangeAppState)
    const [screen, badFormat, listing, noTask, emptyInput, badKey, longText, notTerminal, ended] = await run([
      { subtype: 'get_task_output', task_id: 'term1', format: 'screen' },
      { subtype: 'get_task_output', task_id: 'term1', format: 'ansi' },
      { subtype: 'get_background_tasks' },
      { subtype: 'send_terminal_input', text: 'x' },
      { subtype: 'send_terminal_input', task_id: 'term1', text: '' },
      { subtype: 'send_terminal_input', task_id: 'term1', key: 'F1' },
      { subtype: 'send_terminal_input', task_id: 'term1', text: 'x'.repeat(4097) },
      { subtype: 'send_terminal_input', task_id: 'b1', text: 'x' },
      { subtype: 'send_terminal_input', task_id: 'term2', enter: true },
    ], store)
    // No PTY session behind it: the plain preview lines stand in for the screen.
    expect(screen.response).toEqual({
      output: '>>> 1+1\n\n2',
      total_bytes: 10,
      truncated: false,
      screen: { cols: 80, rows: 24, lines: [[{ text: '>>> 1+1' }], [], [{ text: '2' }]] },
    })
    expect(badFormat).toMatchObject({ subtype: 'error', error: 'get_task_output: format must be "screen" when given' })
    const byId = Object.fromEntries((listing.response.tasks as { task_id: string }[]).map(t => [t.task_id, t]))
    expect(Object.keys(byId).sort()).toEqual(['b1', 'm1', 'term1', 'term2'])
    expect(byId.term1).toMatchObject({ task_type: 'interactive_terminal', command: 'python3 -q', cols: 80, rows: 24, agent_id: 'a1', status: 'running' })
    expect(byId.term2).toMatchObject({ command: 'bash', exit_code: 0, duration_ms: 5000 })
    expect(byId.b1).toMatchObject({ task_type: 'local_bash', kind: 'bash', command: 'sleep 300', tail: '' })
    expect(byId.m1).toMatchObject({ kind: 'monitor', exit_code: 143, duration_ms: 2000, events: [{ time: 1000, text: 'epoch 1 done' }] })
    const shape = 'send_terminal_input: task_id must be a non-empty string, with text (at most 4096 characters), a key, or enter: true'
    for (const bad of [noTask, emptyInput, badKey, longText]) expect(bad).toMatchObject({ subtype: 'error', error: shape })
    for (const bad of [notTerminal, ended]) {
      expect(bad).toMatchObject({ subtype: 'error', error: 'send_terminal_input: no running terminal with that task_id' })
    }
  })

  test('reload_skills and reload_output_styles answer instead of Unsupported', async () => {
    const [skills, styles] = await run([{ subtype: 'reload_skills' }, { subtype: 'reload_output_styles' }])
    expect(skills.subtype).toBe('success')
    expect(Array.isArray(skills.response.skills)).toBe(true)
    expect(styles.subtype).toBe('success')
    expect(styles.response.available_output_styles).toContain('default')
  })

  test('set_max_thinking_tokens accepts display-only requests and rejects bad values', async () => {
    const responses = await run([
      { subtype: 'set_max_thinking_tokens', thinking_display: 'summarized' },
      { subtype: 'set_max_thinking_tokens', max_thinking_tokens: null, thinking_display: null },
      { subtype: 'set_max_thinking_tokens', max_thinking_tokens: 1.5 },
      { subtype: 'set_max_thinking_tokens', thinking_display: 'verbose' },
    ])
    expect(responses.map(r => r.subtype)).toEqual(['success', 'success', 'error', 'error'])
    expect(responses[3].error).toContain('thinking_display must be one of summarized, omitted, highlights')
  })

  test('read_file uses the Read permission gate, max_bytes and base64', async () => {
    const [text, cut, b64, outside, missing] = await run([
      { subtype: 'read_file', path: 'package.json' },
      { subtype: 'read_file', path: 'package.json', max_bytes: 5 },
      { subtype: 'read_file', path: 'package.json', max_bytes: 3, encoding: 'base64' },
      { subtype: 'read_file', path: '/etc/hostname' },
      { subtype: 'read_file' },
    ])
    expect(text.subtype).toBe('success')
    expect(text.response.contents).toBe(readFileSync('package.json', 'utf-8'))
    expect(text.response.absPath).toBe(join(process.cwd(), 'package.json'))
    expect(text.response.truncated).toBeUndefined()
    expect(cut.response).toMatchObject({ contents: readFileSync('package.json', 'utf-8').slice(0, 5), truncated: true })
    expect(b64.response).toMatchObject({ contents: readFileSync('package.json').subarray(0, 3).toString('base64'), encoding: 'base64' })
    expect(outside).toMatchObject({ subtype: 'error', error: 'read_file: permission denied for /etc/hostname' })
    expect(missing).toMatchObject({ subtype: 'error', error: 'read_file: path is required' })
  })

  test('rename_session with no turn running reports the new title before it answers', async () => {
    const [rename] = await run([{ subtype: 'rename_session', title: 'idle title' }])
    expect(rename).toMatchObject({ subtype: 'success' })
    expect(written.map(frame => frame.type === 'system' ? frame.subtype : frame.type).filter(kind => kind === 'session_title_changed' || kind === 'control_response'))
      .toEqual(['session_title_changed', 'control_response'])
    expect(written.find(frame => frame.type === 'system' && frame.subtype === 'session_title_changed')).toMatchObject({ title: 'idle title' })
  })

  test('update_settings writes only the allowlisted key', async () => {
    const responses = await run([
      { subtype: 'update_settings', source: 'userSettings', settings: { effortLevel: 'low' } },
      { subtype: 'update_settings', source: 'userSettings', settings: { effortLevel: 'max' } },
      { subtype: 'update_settings', source: 'userSettings', settings: { permissions: { allow: ['Bash'] } } },
      { subtype: 'update_settings', source: 'policySettings', settings: { outputStyle: 'x' } },
      { subtype: 'update_settings', source: 'localSettings', settings: { outputStyle: 'x', model: 'y' } },
    ])
    expect(responses.map(r => r.subtype)).toEqual(['success', 'error', 'error', 'error', 'error'])
    const saved = JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), 'utf-8'))
    // Like official 2.1.318, the level is saved for the session's current model.
    expect(saved).toEqual({ modelSettings: { 'claude-opus-5-5': { effortLevel: 'low' } } })
  })

  // Official 2.1.303 treats stopping a task that is gone or already finished as done.
  test('stop_task answers success for an unknown task id', async () => {
    const [unknown, invalid] = await run([
      { subtype: 'stop_task', task_id: 'nosuch' },
      { subtype: 'stop_task', task_id: 7 },
    ])
    expect(unknown).toMatchObject({ subtype: 'success' })
    expect(invalid).toMatchObject({ subtype: 'error', error: 'stop_task: task_id must be a string' })
  })

  test('mcp_read_resource only reads ui:// resources from known servers', async () => {
    const [scheme, unknown] = await run([
      { subtype: 'mcp_read_resource', serverName: 'nosuch', uri: 'file:///etc/passwd' },
      { subtype: 'mcp_read_resource', serverName: 'nosuch', uri: 'ui://widget' },
    ])
    expect(scheme).toMatchObject({ subtype: 'error', error: 'mcp_read_resource: uri must use the ui:// scheme' })
    expect(unknown).toMatchObject({ subtype: 'error', error: 'mcp_read_resource: no connected server named nosuch' })
  })

  test('host UI requests from the VS Code extension answer instead of Unsupported', async () => {
    const usage = await import('../services/api/usage.js')
    const utilization = spyOn(usage, 'fetchUtilization').mockResolvedValue(null)
    // get_status's installation checks shell out to `npm config get prefix`
    // (three times); on a loaded runner npm alone outlasts the 5s test.
    const installer = await import('../utils/nativeInstaller/installer.js')
    const install = spyOn(installer, 'checkInstall').mockResolvedValue([])
    const doctor = await import('../utils/doctorDiagnostic.js')
    const diagnostic = spyOn(doctor, 'getDoctorDiagnostic').mockResolvedValue({
      warnings: [{ issue: 'doctor warning', fix: 'x' }],
      hasUpdatePermissions: null,
    } as unknown as Awaited<ReturnType<typeof doctor.getDoctorDiagnostic>>)
    try {
      const [status, usageRes, cost, version, models, files, plan, exported, rename, renameOther, paused] = await run([
        { subtype: 'get_status' },
        { subtype: 'get_usage', skip_behaviors: true },
        { subtype: 'get_session_cost' },
        { subtype: 'get_binary_version' },
        { subtype: 'list_models' },
        { subtype: 'file_suggestions', query: '' },
        { subtype: 'get_plan' },
        { subtype: 'export_conversation' },
        { subtype: 'rename_session', title: 'host title', source: 'host' },
        { subtype: 'rename_session', title: 'x', session_id: 'another-session' },
        { subtype: 'set_prompt_suggestions_paused', paused: true },
      ])
      expect(status.subtype).toBe('success')
      expect(status.response.sections.map((s: { title: string }) => s.title).slice(0, 2)).toEqual(['Session', 'Environment'])
      expect(status.response.sections[0].rows[0]).toEqual({ label: 'Version', value: 'test' })
      expect(status.response.sections.at(-1).rows).toContainEqual({ value: 'doctor warning' })
      for (const section of status.response.sections) {
        for (const row of section.rows) expect(typeof row.value).toBe('string')
      }
      expect(usageRes.response).toMatchObject({
        session: { total_cost_usd: 0, total_lines_added: 0, model_usage: {} },
        rate_limits_available: false,
        rate_limits: null,
        behaviors: null,
      })
      expect(cost.response.text).toContain('Total cost:')
      expect(cost.response.text).not.toContain('\u001b[')
      expect(version.response).toEqual({ version: 'test' })
      expect(models.response.models.length).toBeGreaterThan(0)
      expect(models.response.models[0]).toMatchObject({ value: expect.any(String), resolvedModel: expect.any(String) })
      expect(files.subtype).toBe('success')
      expect(files.response.cwd).toBe(process.cwd())
      expect(Array.isArray(files.response.suggestions)).toBe(true)
      expect(plan.response).toEqual({ exists: false })
      expect(exported.response).toMatchObject({ text: expect.any(String), default_filename: expect.stringMatching(/^conversation-.*\.txt$/) })
      expect(rename.subtype).toBe('success')
      expect(renameOther).toMatchObject({ subtype: 'error', error: 'rename_session: this process has moved to another session' })
      expect(paused.subtype).toBe('success')
    } finally {
      diagnostic.mockRestore()
      install.mockRestore()
      utilization.mockRestore()
    }
  })

  test('get_usage reports ChatGPT plan windows by their length', async () => {
    const usage = await import('../services/api/usage.js')
    const utilization = spyOn(usage, 'fetchUtilization').mockResolvedValue({
      source: 'chatgpt',
      plan_type: 'plus',
      credits: { balance: '0' },
      rate_limit_reset_credits: { available_count: 2 },
      five_hour: null,
      seven_day: { utilization: 12, resets_at: '2026-10-24T20:00:00.000Z', window_minutes: 300 },
      seven_day_sonnet: { utilization: 40, resets_at: '2026-10-30T00:00:00.000Z', window_minutes: 10080 },
      chatgpt_limits: [{ title: '5h limit', limit: { utilization: 12, resets_at: '2026-10-24T20:00:00.000Z' } }],
    })
    try {
      const [res] = await run([{ subtype: 'get_usage' }])
      expect(res.response).toMatchObject({
        source: 'chatgpt',
        subscription_type: 'plus',
        credits: { balance: '0' },
        rate_limit_reset_credits: { available_count: 2 },
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 12, resets_at: '2026-10-24T20:00:00.000Z' },
          seven_day: { utilization: 40, resets_at: '2026-10-30T00:00:00.000Z' },
          model_scoped: [{ display_name: '5h limit', utilization: 12, resets_at: '2026-10-24T20:00:00.000Z' }],
        },
      })
    } finally {
      utilization.mockRestore()
    }
  })

  test('host dialog requests (memory, skills, sandbox, hooks, permissions, diff, tasks, feedback) answer', async () => {
    const [memory, skills, sandbox, hooks, rules, diff, taskOut, endedTask, bgAll, bgOne, rated, badRating, badCleared, feedback] = await run([
      { subtype: 'get_memory_dialog' },
      { subtype: 'get_skills_dialog' },
      { subtype: 'get_sandbox_dialog' },
      { subtype: 'get_hooks_listing' },
      { subtype: 'list_permission_rules' },
      { subtype: 'get_workspace_diff' },
      { subtype: 'get_task_output', task_id: 'nosuch' },
      { subtype: 'get_task_output', task_id: 'b00000000' },
      { subtype: 'background_tasks' },
      { subtype: 'background_tasks', tool_use_id: 'toolu_nosuch' },
      { subtype: 'message_rated', messageUuid: 'm1', sentiment: 'positive' },
      { subtype: 'message_rated', messageUuid: 'm1', sentiment: 'meh' },
      { subtype: 'message_rated', messageUuid: 'm1', sentiment: 'positive', cleared: 'yes' },
      { subtype: 'submit_feedback', description: 'x' },
    ])
    expect(memory.subtype).toBe('success')
    expect(memory.response.files.slice(0, 2).map((f: { kind: string }) => f.kind)).toEqual(['user', 'project'])
    expect(memory.response.files[0]).toMatchObject({ label: 'User instructions', description: 'Saved in ~/.claude/CLAUDE.md' })
    expect(memory.response.auto_memory).toMatchObject({ enabled: expect.any(Boolean), status: expect.stringMatching(/^(on|off)$/) })
    expect(skills.subtype).toBe('success')
    expect(Array.isArray(skills.response.skills)).toBe(true)
    expect(sandbox.subtype).toBe('success')
    expect(sandbox.response).toMatchObject({
      locked: false,
      enabled: false,
      enabled_in_settings: false,
      mode: 'disabled',
      unsandboxed_fallback: true,
      excluded_commands: [],
      dependencies: { errors: expect.any(Array), warnings: expect.any(Array) },
      restrictions: { fs_allow_read: [], fs_allow_write: [], network_managed: false, unix_sockets: [] },
    })
    expect(hooks.response).toMatchObject({ events: [], hooks: [], policy: { disabledByPolicy: false } })
    expect(hooks.response).not.toHaveProperty('safeMode')
    expect(hooks.response.eventCatalog[0]).toEqual({ name: 'PreToolUse', summary: 'Before tool execution', supportsMatcher: true })
    expect(rules.response.state).toMatchObject({ workspaceDirectories: [], originalCwd: expect.any(String), managedOnly: false })
    expect(Array.isArray(rules.response.state.rules)).toBe(true)
    expect(diff.subtype).toBe('success')
    expect(diff.response.diff.perFileStats).toMatchObject([{ path: 'package.json', added: 1, removed: 1 }])
    expect(taskOut).toMatchObject({ subtype: 'error', error: 'get_task_output: no shell or Monitor task with that task_id in this session' })
    expect(endedTask.response).toEqual({ output: '', total_bytes: 0, truncated: false })
    expect(bgAll.response).toEqual({})
    expect(bgOne.response).toEqual({ backgrounded: false })
    expect(rated.response).toEqual({})
    expect(badRating.subtype).toBe('error')
    expect(badCleared).toMatchObject({ subtype: 'error', error: expect.stringContaining('and cleared a boolean') })
    expect(feedback.response).toMatchObject({ feedback_id: null, unavailable_reason: expect.any(String) })
  })

  test('a control request this build does not know is refused as unsupported_request (official 2.1.329)', async () => {
    const [unknown] = await run([{ subtype: 'bogus_subtype_x' }])
    expect(unknown).toEqual({
      subtype: 'error',
      request_id: '0',
      error: 'Unsupported control request subtype: bogus_subtype_x',
      error_code: 'unsupported_request',
    })
  })

  test('list_config, set_config, and sync_config manage interactive core, dialog, supplementary, and policy-locked settings', async () => {
    const { getSettingsForSource } = await import('../utils/settings/settings.js')
    const { getGlobalConfig } = await import('../utils/config.js')
    const { resetSettingsCache } = await import('../utils/settings/settingsCache.js')
    const { getManagedFilePath, getManagedSettingsDropInDir } = await import('../utils/settings/managedPath.js')
    const prevManaged = getManagedFilePath.cache
    const prevDropIn = getManagedSettingsDropInDir.cache
    const managedDir = mkdtempSync(join(process.env.CLAUDE_CONFIG_DIR!, 'managed-cfg-'))
    getManagedFilePath.cache = new Map([[undefined, managedDir]])
    getManagedSettingsDropInDir.cache = new Map()
    const policyFile = join(managedDir, 'managed-settings.json')
    try {
      const [listed, setMem, setPrompt, setLang, setStyle, setBadStyle, setModel, setTeammateModel, setAutoUpdates, synced] = await run([
        { subtype: 'list_config' },
        { subtype: 'set_config', key: 'memoryExtraction', value: 'everyTurns' },
        { subtype: 'set_config', key: 'promptSuggestionEnabled', value: false },
        { subtype: 'set_config', key: 'language', value: '简体中文' },
        { subtype: 'set_config', key: 'outputStyle', value: 'Explanatory' },
        { subtype: 'set_config', key: 'outputStyle', value: 'NoSuchStyle' },
        { subtype: 'set_config', key: 'model', value: 'sonnet' },
        { subtype: 'set_config', key: 'teammateDefaultModel', value: 'inherit' },
        { subtype: 'set_config', key: 'autoUpdatesChannel', value: 'stable' },
        { subtype: 'sync_config' },
      ])
      expect(listed.subtype).toBe('success')
      const rows = listed.response.rows as { key: string; kind: string; editable: boolean; options?: string[]; value?: unknown }[]
      expect(rows.find(r => r.key === 'autoUpdatesChannel')).toBeUndefined()
      const agentIdx = rows.findIndex(r => r.key === 'agentSummary')
      expect(agentIdx).toBeGreaterThanOrEqual(0)
      expect(rows.slice(agentIdx + 1, agentIdx + 3).map(r => r.key)).toEqual(['memoryExtraction', 'gitInstructions'])
      expect(rows.find(r => r.key === 'outputStyle')).toMatchObject({ kind: 'choice', editable: true })
      expect(rows.find(r => r.key === 'outputStyle')?.options).toContain('Explanatory')
      expect(rows.find(r => r.key === 'language')).toMatchObject({ kind: 'text', editable: true })
      expect(rows.find(r => r.key === 'memoryExtraction')).toMatchObject({
        kind: 'choice',
        options: ['off', 'sessionEnd', 'everyTurns'],
        editable: true,
      })
      expect(rows.find(r => r.key === 'promptSuggestionEnabled')).toMatchObject({ kind: 'boolean', editable: true })
      expect(rows.find(r => r.key === 'gitInstructions')).toMatchObject({ kind: 'boolean', editable: true })
      expect(rows.find(r => r.key === 'model')).toMatchObject({ kind: 'text', editable: false })
      const teammateModelRow = rows.find(r => r.key === 'teammateDefaultModel')
      if (teammateModelRow) {
        expect(teammateModelRow).toMatchObject({ kind: 'text', editable: false })
      }

      expect(setMem.subtype).toBe('success')
      expect(setMem.response.value).toBe('everyTurns')
      expect(getSettingsForSource('userSettings')?.memory?.extraction).toBe('everyTurns')
      expect(setPrompt.subtype).toBe('success')
      expect(getSettingsForSource('userSettings')?.promptSuggestionEnabled).toBe(false)
      expect(setLang.subtype).toBe('success')
      expect(setLang.response.value).toBe('简体中文')
      expect(getSettingsForSource('userSettings')?.language).toBe('简体中文')
      expect(setStyle.subtype).toBe('success')
      expect(getSettingsForSource('localSettings')?.outputStyle).toBe('Explanatory')
      expect(setBadStyle.subtype).toBe('error')
      expect(setBadStyle.error).toContain('Unknown output style')
      expect(setModel.subtype).toBe('error')
      expect(setModel.error).toContain('Change models via /model or the model selector')
      expect(setTeammateModel.subtype).toBe('error')
      expect(setTeammateModel.error).toContain('Change models via /model or the model selector')
      expect(setAutoUpdates.subtype).toBe('error')
      expect(setAutoUpdates.error).toContain('Unknown config key: autoUpdatesChannel')
      expect(synced.subtype).toBe('success')
      expect(typeof getGlobalConfig().autoCompactEnabled).toBe('boolean')

      writeFileSync(policyFile, JSON.stringify({ alwaysThinkingEnabled: false }))
      resetSettingsCache()
      const [lockedListed, lockedSet] = await run([
        { subtype: 'list_config' },
        { subtype: 'set_config', key: 'thinkingEnabled', value: true },
      ])
      const thinkingRow = (lockedListed.response.rows as { key: string; isLocked: boolean; editable: boolean }[]).find(
        r => r.key === 'thinkingEnabled',
      )
      expect(thinkingRow).toMatchObject({ isLocked: true, editable: false })
      expect(lockedSet.subtype).toBe('error')
      expect(lockedSet.error).toContain('locked')

      rmSync(policyFile, { force: true })
      resetSettingsCache()
      const { listOfflineInteractiveConfig, setOfflineInteractiveConfig } = await import('./configControl.js')
      const pluginLoader = await import('../utils/plugins/pluginLoader.js')
      const loadPluginsSpy = spyOn(pluginLoader, 'loadAllPluginsCacheOnly').mockResolvedValue({
        enabled: [{
          name: 'demo-plugin',
          source: 'demo-plugin@test',
          enabled: true,
          path: managedDir,
          manifest: {
            name: 'demo-plugin',
            userConfig: {
              token: { type: 'string', title: 'API Token', sensitive: true },
              tags: { type: 'string', title: 'Tags', multiple: true, options: ['alpha', 'beta'] },
            },
          },
        }],
        disabled: [],
        errors: [],
      } as unknown as Awaited<ReturnType<typeof pluginLoader.loadAllPluginsCacheOnly>>)
      try {
        const offlineRows = await listOfflineInteractiveConfig()
        expect(offlineRows.find(r => r.key === 'autoUpdatesChannel')).toBeUndefined()
        expect(offlineRows.find(r => r.key === 'demo-plugin.token')).toMatchObject({
          kind: 'text',
          editable: false,
          value: '',
        })
        const tagsRow = offlineRows.find(r => r.key === 'demo-plugin.tags')
        expect(tagsRow).toMatchObject({
          kind: 'text',
          editable: true,
          value: [],
        })
        expect(tagsRow?.options).toBeUndefined()
      } finally {
        loadPluginsSpy.mockRestore()
      }
      const offRes = await setOfflineInteractiveConfig('memoryExtraction', 'sessionEnd')
      expect(offRes.ok).toBe(true)
      if (offRes.ok) expect(offRes.value).toBe('sessionEnd')
    } finally {
      rmSync(policyFile, { force: true })
      rmSync(managedDir, { recursive: true, force: true })
      getManagedFilePath.cache = prevManaged
      getManagedSettingsDropInDir.cache = prevDropIn
      resetSettingsCache()
    }
  })

  test('scoped list_config and set_config route writes to user/project/local, support batch entries and unset, and report effectiveSource', async () => {
    const { getSettingsForSource, updateSettingsForSource } = await import('../utils/settings/settings.js')
    const { resetSettingsCache } = await import('../utils/settings/settingsCache.js')
    // Clear inherited overrides from earlier tests in this file.
    updateSettingsForSource('userSettings', {
      spinnerTipsEnabled: undefined,
      prefersReducedMotion: undefined,
      memory: { extraction: undefined },
      useAutoModeDuringPlan: undefined,
    })
    updateSettingsForSource('projectSettings', {
      spinnerTipsEnabled: undefined,
      prefersReducedMotion: undefined,
      memory: { extraction: undefined },
    })
    updateSettingsForSource('localSettings', {
      spinnerTipsEnabled: undefined,
      prefersReducedMotion: undefined,
      memory: { extraction: undefined },
      useAutoModeDuringPlan: undefined,
    })
    resetSettingsCache()

    const [setUserBatch, listProject] = await run([
      {
        subtype: 'set_config',
        scope: 'user',
        entries: [
          { key: 'tips', value: false },
          { key: 'prefersReducedMotion', value: true },
          { key: 'memoryExtraction', value: 'sessionEnd' },
        ],
      },
      { subtype: 'list_config', scope: 'project' },
    ])

    expect(setUserBatch.subtype).toBe('success')
    expect(getSettingsForSource('userSettings')?.spinnerTipsEnabled).toBe(false)
    expect(getSettingsForSource('userSettings')?.prefersReducedMotion).toBe(true)
    expect(getSettingsForSource('localSettings')?.spinnerTipsEnabled).toBeUndefined()
    expect(getSettingsForSource('localSettings')?.prefersReducedMotion).toBeUndefined()

    expect(listProject.subtype).toBe('success')
    const projRows = listProject.response.rows as {
      key: string
      value: unknown
      effectiveSource?: string
      hasScopeOverride?: boolean
    }[]
    expect(projRows.find(r => r.key === 'useAutoModeDuringPlan')).toBeUndefined()
    expect(projRows.find(r => r.key === 'autoCompact')).toBeUndefined()
    expect(projRows.find(r => r.key === 'tips')).toMatchObject({
      value: false,
      effectiveSource: 'user',
      hasScopeOverride: false,
    })

    const [setProjectBatch, listProjectUnsupported] = await run([
      {
        subtype: 'set_config',
        scope: 'project',
        entries: [
          { key: 'tips', value: true },
          { key: 'memoryExtraction', value: 'everyTurns' },
        ],
      },
      { subtype: 'set_config', scope: 'project', key: 'useAutoModeDuringPlan', value: false },
    ])

    expect(setProjectBatch.subtype).toBe('success')
    expect(getSettingsForSource('projectSettings')?.spinnerTipsEnabled).toBe(true)
    expect(getSettingsForSource('projectSettings')?.memory?.extraction).toBe('everyTurns')
    expect(getSettingsForSource('userSettings')?.spinnerTipsEnabled).toBe(false)

    const [setLocalTips, listLocal] = await run([
      { subtype: 'set_config', scope: 'local', key: 'tips', value: false },
      { subtype: 'list_config', scope: 'local' },
    ])

    expect(setLocalTips.subtype).toBe('success')
    expect(getSettingsForSource('localSettings')?.spinnerTipsEnabled).toBe(false)

    expect(listLocal.subtype).toBe('success')
    const localRows = listLocal.response.rows as {
      key: string
      value: unknown
      effectiveValue?: unknown
      effectiveSource?: string
      hasScopeOverride?: boolean
    }[]
    expect(localRows.find(r => r.key === 'tips')).toMatchObject({
      value: false,
      effectiveValue: false,
      effectiveSource: 'local',
      hasScopeOverride: true,
    })
    expect(localRows.find(r => r.key === 'memoryExtraction')).toMatchObject({
      value: 'everyTurns',
      effectiveSource: 'project',
      hasScopeOverride: false,
    })

    const [unsetLocalTips, listLocalAfterUnset] = await run([
      { subtype: 'set_config', scope: 'local', key: 'tips', unset: true },
      { subtype: 'list_config', scope: 'local' },
    ])

    expect(unsetLocalTips.subtype).toBe('success')
    expect(getSettingsForSource('localSettings')?.spinnerTipsEnabled).toBeUndefined()
    expect(listLocalAfterUnset.subtype).toBe('success')
    const afterRows = listLocalAfterUnset.response.rows as {
      key: string
      value: unknown
      effectiveSource?: string
      hasScopeOverride?: boolean
    }[]
    expect(afterRows.find(r => r.key === 'tips')).toMatchObject({
      value: true,
      effectiveSource: 'project',
      hasScopeOverride: false,
    })

    expect(listProjectUnsupported.subtype).toBe('error')
    expect(listProjectUnsupported.error).toContain('not supported in project scope')
  })

  test('reload_auth updates host auth env and resets model/effort on cross-provider switch', async () => {
    const { getSettingsForSource } = await import('../utils/settings/settings.js')
    const {
      getAllowedChannels,
      getFlagSettingsInline,
      getFlagSettingsPath,
      setAllowedChannels,
      setFlagSettingsInline,
      setFlagSettingsPath,
    } = await import('../bootstrap/state.js')
    const prevEnv = {
      ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
      CLAUDE_CODE_USE_OPENAI: process.env.CLAUDE_CODE_USE_OPENAI,
      CLAUDE_CODE_SUBAGENT_MODEL: process.env.CLAUDE_CODE_SUBAGENT_MODEL,
      CLAUDE_CODE_SUBAGENT_EFFORT: process.env.CLAUDE_CODE_SUBAGENT_EFFORT,
    }
    const prevChannels = getAllowedChannels()
    const prevFlagPath = getFlagSettingsPath()
    const prevFlagInline = getFlagSettingsInline()
    try {
      setFlagSettingsInline({ model: 'opus', effortLevel: 'high' })
      process.env.CLAUDE_CODE_SUBAGENT_MODEL = 'sonnet'
      process.env.CLAUDE_CODE_SUBAGENT_EFFORT = 'low'

      const [sameRes] = await run([
        {
          subtype: 'reload_auth',
          env: { ANTHROPIC_BASE_URL: 'https://proxy.example/v1' },
          reset_model: false,
        },
      ])
      expect(sameRes.subtype).toBe('success')
      expect(process.env.ANTHROPIC_BASE_URL).toBe('https://proxy.example/v1')
      expect(Array.isArray(sameRes.response.models)).toBe(true)

      const [crossRes] = await run([
        {
          subtype: 'reload_auth',
          env: {
            ANTHROPIC_BASE_URL: null,
            CLAUDE_CODE_USE_OPENAI: '1',
            OPENAI_BASE_URL: 'https://oai.example/v1',
          },
          reset_model: true,
        },
      ])
      expect(crossRes.subtype).toBe('success')
      expect(crossRes.response.provider).toBe('openai')
      expect(process.env.ANTHROPIC_BASE_URL).toBeUndefined()
      expect(process.env.OPENAI_BASE_URL).toBe('https://oai.example/v1')
      expect(process.env.CLAUDE_CODE_SUBAGENT_MODEL).toBeUndefined()
      expect(process.env.CLAUDE_CODE_SUBAGENT_EFFORT).toBeUndefined()
      expect(getFlagSettingsInline()?.model).toBeUndefined()
      expect(getFlagSettingsInline()?.effortLevel).toBeUndefined()

      // apply_session_config updates coordinator fields, channels, and flagSettingsPath in-process.
      const [coordOnly] = await run([
        {
          subtype: 'apply_session_config',
          coordinator: {
            append_system_prompt: 'Updated instructions',
            subagent_model: 'haiku',
            subagent_effort: 'medium',
          },
        },
      ])
      expect(coordOnly.subtype).toBe('success')
      expect(process.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('haiku')
      expect(process.env.CLAUDE_CODE_SUBAGENT_EFFORT).toBe('medium')

      const [cfgRes] = await run([
        {
          subtype: 'apply_session_config',
          settings_json: JSON.stringify({ disableAllHooks: true }),
          base_settings_path: null,
          channels: ['plugin:fakechat@claude-plugins-official'],
        },
      ])
      expect(cfgRes.subtype).toBe('success')
      expect(getAllowedChannels()).toEqual([
        { kind: 'plugin', name: 'fakechat', marketplace: 'claude-plugins-official' },
      ])
      expect(getSettingsForSource('flagSettings')?.disableAllHooks).toBe(true)

      const [badCh] = await run([
        {
          subtype: 'apply_session_config',
          channels: ['not-tagged'],
        },
      ])
      expect(badCh.subtype).toBe('error')
      expect(String(badCh.error)).toContain('Invalid channel entries')
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      setAllowedChannels(prevChannels)
      setFlagSettingsPath(prevFlagPath)
      setFlagSettingsInline(prevFlagInline)
    }
  })
}
