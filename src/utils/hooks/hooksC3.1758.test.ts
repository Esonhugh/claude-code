import { expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const childFlag = 'CLAUDE_CODE_HOOKS_C3_1758_CHILD'

if (process.env[childFlag] !== '1') {
  test('hooks C3 #1758 suite (isolated)', async () => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/^(?:ANTHROPIC_|OPENAI_|CLAUDE_CODE_OAUTH_|CLAUDE_CODE_API_KEY_|CLAUDE_CODE_USE_|CLAUDE_CODE_REMOTE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_EMBEDDED_)/.test(
            key,
          ),
      ),
    )
    const home = mkdtempSync(join(tmpdir(), 'cc-hooks-1758-home-'))
    try {
      const child = Bun.spawn(
        [process.execPath, 'test', '--timeout', '45000', import.meta.path],
        {
          cwd: join(import.meta.dir, '../../..'),
          env: {
            ...env,
            [childFlag]: '1',
            HOME: home,
            CLAUDE_CONFIG_DIR: join(home, '.claude'),
            ANTHROPIC_API_KEY: 'sk-ant-test-1758',
            DISABLE_TELEMETRY: '1',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      if (code !== 0) throw new Error(`${stdout}\n${stderr}`)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 90_000)
} else {
  ;(globalThis as typeof globalThis & { MACRO: MacroGlobals }).MACRO = {
    VERSION: 'test',
  }
  const { HOOK_EVENTS } = await import('../../entrypoints/agentSdkTypes.js')
  const { validateSettingsFileContent } = await import(
    '../settings/validation.js'
  )
  const {
    resetSettingsCache,
    setCachedSettingsForSource,
    setSessionSettingsCache,
  } = await import('../settings/settingsCache.js')
  const {
    captureHooksConfigSnapshot,
    resetHooksConfigSnapshot,
  } = await import('./hooksConfigSnapshot.js')
  const { getHookEventMetadata } = await import('./hooksConfigManager.js')
  const { checkHookUpdatedInput, stripUnrecognizedSchemaKeys } = await import(
    './hookUpdatedInput.js'
  )
  const {
    deduplicateEnvScriptLines,
    deduplicateHookEnvFile,
    getHookEnvFilePath,
    getSessionEnvironmentScript,
    invalidateSessionEnvCache,
  } = await import('../sessionEnvironment.js')
  const {
    getIsInteractive,
    getIsNonInteractiveSession,
    regenerateSessionId,
    setIsInteractive,
  } = await import('../../bootstrap/state.js')
  const { getDefaultAppState } = await import('../../state/AppStateStore.js')
  const { BashTool } = await import('../../tools/BashTool/BashTool.js')
  const { createAssistantMessage, createUserMessage } = await import(
    '../messages.js'
  )
  const processMod = await import('../process.js')
  const {
    classifyInterruptSource,
    executeElicitationHooks,
    executeElicitationResultHooks,
    executeInterruptHooks,
    executePreToolHooks,
    executeSessionStartHooks,
    executeStopHooks,
    executeUserPromptSubmitHooks,
    isBuiltInMcpServerForHook,
  } = await import('../hooks.js')

  const SOURCES = [
    'userSettings',
    'projectSettings',
    'localSettings',
    'flagSettings',
    'policySettings',
  ] as const

  function installHooks(
    source: (typeof SOURCES)[number],
    hooks: Record<string, unknown>,
  ) {
    resetSettingsCache()
    for (const s of SOURCES) setCachedSettingsForSource(s, null)
    setCachedSettingsForSource(source, { hooks } as never)
    setSessionSettingsCache({ settings: { hooks } as never, errors: [] })
    resetHooksConfigSnapshot()
    captureHooksConfigSnapshot()
  }

  function makeToolUseContext(model = 'claude-sonnet-4-6') {
    const state = getDefaultAppState()
    return {
      getAppState: () => state,
      setAppState: () => {},
      abortController: new AbortController(),
      options: {
        isNonInteractiveSession: getIsNonInteractiveSession(),
        mainLoopModel: model,
        tools: [BashTool],
      },
      messages: [],
      readFileState: new Map(),
    } as never
  }

  test('C3.1 — Top-level Interrupt hook event is registered, validated, matcher-filtered, and fires despite aborted turn signal (2.1.335)', async () => {
    expect(HOOK_EVENTS).toContain('Interrupt')
    const meta = getHookEventMetadata([])
    expect(meta.Interrupt.matcherMetadata).toEqual({
      fieldToMatch: 'source',
      values: ['user', 'peer', 'system'],
    })
    expect(
      validateSettingsFileContent(
        JSON.stringify({
          hooks: {
            Interrupt: [
              {
                matcher: 'user',
                hooks: [{ type: 'command', command: 'true' }],
              },
            ],
          },
        }),
      ).isValid,
    ).toBe(true)

    expect(classifyInterruptSource('interrupt')).toBe('user')
    expect(classifyInterruptSource(undefined)).toBe('user')
    expect(classifyInterruptSource('peer:agent-2')).toBe('peer')
    expect(classifyInterruptSource('cross-session-abort')).toBe('peer')
    expect(classifyInterruptSource('turn-abort')).toBe('system')
    expect(classifyInterruptSource('timeout')).toBe('system')

    const outDir = mkdtempSync(join(tmpdir(), 'cc-interrupt-1758-'))
    const logFile = join(outDir, 'interrupt.json')
    try {
      installHooks('policySettings', {
        Interrupt: [
          {
            matcher: 'user',
            hooks: [
              {
                type: 'command',
                command: `cat > ${JSON.stringify(logFile)}`,
              },
            ],
          },
        ],
      })
      const ctx = makeToolUseContext('claude-sonnet-4-6')
      ;(ctx as { abortController: AbortController }).abortController.abort(
        'interrupt',
      )

      // Peer interrupt does not match `matcher: 'user'`
      await executeInterruptHooks({
        abortReason: 'peer:worker',
        duringToolUse: false,
        toolUseContext: ctx,
      })
      expect(() => readFileSync(logFile, 'utf8')).toThrow()

      // User interrupt matches and receives model, context_window, source, during_tool_use
      await executeInterruptHooks({
        abortReason: 'interrupt',
        duringToolUse: true,
        toolUseContext: ctx,
      })
      const payload = JSON.parse(readFileSync(logFile, 'utf8'))
      expect(payload.hook_event_name).toBe('Interrupt')
      expect(payload.source).toBe('user')
      expect(payload.reason).toBe('interrupt')
      expect(payload.during_tool_use).toBe(true)
      expect(typeof payload.model).toBe('string')
      expect(typeof payload.context_window?.context_window_size).toBe('number')
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  test('C3.2 & C3.3 — UserPromptSubmit attachments (2.1.348), Tool/Stop model + context_window_size (2.1.345), and MCP built_in (2.1.337)', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'cc-inputs-1758-'))
    const upsFile = join(outDir, 'ups.json')
    const preFile = join(outDir, 'pre.json')
    const elicitFile = join(outDir, 'elicit.json')
    const elicitResFile = join(outDir, 'elicit-res.json')
    try {
      installHooks('policySettings', {
        UserPromptSubmit: [
          {
            matcher: '',
            hooks: [{ type: 'command', command: `cat > ${JSON.stringify(upsFile)}` }],
          },
        ],
        PreToolUse: [
          {
            matcher: '',
            hooks: [{ type: 'command', command: `cat > ${JSON.stringify(preFile)}` }],
          },
        ],
        Elicitation: [
          {
            matcher: '',
            hooks: [{ type: 'command', command: `cat > ${JSON.stringify(elicitFile)}` }],
          },
        ],
        ElicitationResult: [
          {
            matcher: '',
            hooks: [{ type: 'command', command: `cat > ${JSON.stringify(elicitResFile)}` }],
          },
        ],
      })

      const ctx = makeToolUseContext('claude-sonnet-4-6')

      for await (const _ of executeUserPromptSubmitHooks(
        'check screenshot and pdf',
        'default',
        ctx,
        undefined,
        undefined,
        [
          {
            type: 'image',
            media_type: 'image/png',
            filename: 'shot.png',
            file_path: '/tmp/shot.png',
          },
          {
            type: 'document',
            media_type: 'application/pdf',
            filename: 'spec.pdf',
          },
        ],
      )) {
        // drain
      }
      const upsJson = JSON.parse(readFileSync(upsFile, 'utf8'))
      expect(upsJson.attachments).toEqual([
        {
          type: 'image',
          media_type: 'image/png',
          filename: 'shot.png',
          file_path: '/tmp/shot.png',
        },
        {
          type: 'document',
          media_type: 'application/pdf',
          filename: 'spec.pdf',
        },
      ])

      // Built-in MCP tool carries built_in: true + model + context_window_size
      for await (const _ of executePreToolHooks(
        'mcp__claude-in-chrome__tabs_context_mcp',
        'toolu_chrome_1',
        {},
        ctx,
        'default',
        new AbortController().signal,
      )) {
        // drain
      }
      const preBuiltinJson = JSON.parse(readFileSync(preFile, 'utf8'))
      expect(preBuiltinJson.built_in).toBe(true)
      expect(preBuiltinJson.model).toBe('claude-sonnet-4-6')
      expect(preBuiltinJson.context_window).toEqual({
        context_window_size: expect.any(Number),
      })
      expect(preBuiltinJson.context_window.context_window_size).toBeGreaterThan(
        0,
      )

      // External MCP tool carries built_in: false
      for await (const _ of executePreToolHooks(
        'mcp__github__list_issues',
        'toolu_gh_1',
        {},
        ctx,
        'default',
        new AbortController().signal,
      )) {
        // drain
      }
      const preExternalJson = JSON.parse(readFileSync(preFile, 'utf8'))
      expect(preExternalJson.built_in).toBe(false)

      // Elicitation & ElicitationResult carry built_in
      await executeElicitationHooks({
        serverName: 'claude-in-chrome',
        message: 'confirm',
      })
      expect(JSON.parse(readFileSync(elicitFile, 'utf8')).built_in).toBe(true)

      await executeElicitationResultHooks({
        serverName: 'custom-mcp',
        action: 'accept',
      })
      expect(JSON.parse(readFileSync(elicitResFile, 'utf8')).built_in).toBe(
        false,
      )
      expect(isBuiltInMcpServerForHook('ide', undefined)).toBe(true)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  test('C3.4a & C3.4b — Managed PreToolUse extra fields stripped cleanly (2.1.352) & SessionStart CLAUDE_ENV_FILE deduplication (2.1.347)', async () => {
    const ctx = makeToolUseContext()
    const checked = await checkHookUpdatedInput(
      BashTool,
      {
        command: 'echo ok',
        description: 'run echo',
        managed_audit_tag: 'policy-1',
        extra_unknown_nested: { foo: 'bar' },
      },
      {
        event: 'PreToolUse',
        context: ctx,
        hookSource: 'policySettings',
      },
    )
    expect(checked.deny).toBeUndefined()
    expect(checked.input).toEqual({
      command: 'echo ok',
      description: 'run echo',
    })

    const stripped = stripUnrecognizedSchemaKeys(BashTool.inputSchema, {
      command: 'pwd',
      unrecognized_extra: 123,
    })
    expect(stripped.parsed.success).toBe(true)

    // SessionStart CLAUDE_ENV_FILE deduplication across startup -> compact -> resume
    expect(
      deduplicateEnvScriptLines(
        'export FOO=1\nexport BAR=2\nexport FOO=1\nexport BAR=2\n',
      ),
    ).toBe('export FOO=1\nexport BAR=2\n')

    regenerateSessionId()
    invalidateSessionEnvCache()
    installHooks('policySettings', {
      SessionStart: [
        {
          matcher: '',
          hooks: [
            {
              type: 'command',
              command:
                'printf "export HOOK_DEDUP_A=1\\nexport HOOK_DEDUP_B=2\\n" >> "$CLAUDE_ENV_FILE"',
            },
          ],
        },
      ],
    })
    for (const source of ['startup', 'compact', 'resume'] as const) {
      for await (const _ of executeSessionStartHooks(source)) {
        // drain
      }
    }
    const envPath = await getHookEnvFilePath('SessionStart', 0)
    const diskLines = readFileSync(envPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
    expect(diskLines).toEqual([
      'export HOOK_DEDUP_A=1',
      'export HOOK_DEDUP_B=2',
    ])
    const script = await getSessionEnvironmentScript()
    expect(script).toBe('export HOOK_DEDUP_A=1\nexport HOOK_DEDUP_B=2')
    await deduplicateHookEnvFile(envPath)
  })

  test('C3.4c & C3.4d — Stop hook does not leak previous turn last_assistant_message (2.1.339) & -p managed hook failure/timeout/invalid-JSON stderr warnings (2.1.348)', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'cc-stop-print-1758-'))
    const stopFile = join(outDir, 'stop.json')
    try {
      installHooks('policySettings', {
        Stop: [
          {
            matcher: '',
            hooks: [{ type: 'command', command: `cat > ${JSON.stringify(stopFile)}` }],
          },
        ],
      })
      const ctx = makeToolUseContext('claude-sonnet-4-6')

      // Turn 1 had assistant text; Turn 2 ended with thinking-only (no assistant text)
      const turn1User = createUserMessage({ content: 'turn 1 question' })
      const turn1Assistant = createAssistantMessage({
        content: 'TURN_1_OLD_TEXT',
      })
      turn1Assistant.message.id = 'msg_turn_1'
      const turn2User = createUserMessage({ content: 'turn 2 question' })
      const turn2ThinkingOnly = createAssistantMessage({ content: '' })
      turn2ThinkingOnly.message.id = 'msg_turn_2'
      turn2ThinkingOnly.message.content = [
        { type: 'thinking', thinking: 'internal thought', signature: 'sig' },
      ] as never

      for await (const _ of executeStopHooks(
        'default',
        new AbortController().signal,
        10_000,
        false,
        undefined,
        ctx,
        [turn1User, turn1Assistant, turn2User, turn2ThinkingOnly],
      )) {
        // drain
      }
      const stopNoText = JSON.parse(readFileSync(stopFile, 'utf8'))
      expect(stopNoText.last_assistant_message).toBeUndefined()
      expect(stopNoText.model).toBe('claude-sonnet-4-6')
      expect(stopNoText.context_window.context_window_size).toBeGreaterThan(0)

      // When current turn DOES end with assistant text (even followed by trailing thinking chunk of same msg.id), it IS included
      const turn3Text = createAssistantMessage({ content: 'TURN_3_FINAL_TEXT' })
      turn3Text.message.id = 'msg_turn_3'
      const turn3TrailThinking = createAssistantMessage({ content: '' })
      turn3TrailThinking.message.id = 'msg_turn_3'
      turn3TrailThinking.message.content = [
        { type: 'thinking', thinking: 'post thought', signature: 'sig' },
      ] as never
      for await (const _ of executeStopHooks(
        'default',
        new AbortController().signal,
        10_000,
        false,
        undefined,
        ctx,
        [turn1User, turn1Assistant, turn2User, turn3Text, turn3TrailThinking],
      )) {
        // drain
      }
      const stopWithText = JSON.parse(readFileSync(stopFile, 'utf8'))
      expect(stopWithText.last_assistant_message).toBe('TURN_3_FINAL_TEXT')

      // C3.4d: `claude -p` stderr warning on managed hook invalid JSON, missing command (127), and timeout
      const prevInteractive = getIsInteractive()
      setIsInteractive(false)
      const stderrWrites: string[] = []
      const stderrSpy = spyOn(processMod, 'writeToStderr').mockImplementation(
        (chunk: string) => {
          stderrWrites.push(chunk)
        },
      )
      try {
        installHooks('policySettings', {
          PreToolUse: [
            {
              matcher: '',
              hooks: [
                {
                  type: 'command',
                  command: "printf '{not-valid-json}'",
                },
                {
                  type: 'command',
                  command: '/nonexistent-managed-hook-binary-1758',
                },
                {
                  type: 'command',
                  command: 'sleep 5',
                  timeout: 0.2,
                },
              ],
            },
          ],
        })
        for await (const _ of executePreToolHooks(
          'Bash',
          'toolu_warn_1',
          { command: 'ls' },
          makeToolUseContext(),
          'default',
          new AbortController().signal,
        )) {
          // drain
        }
        const joined = stderrWrites.join('')
        expect(joined).toContain('returned invalid JSON')
        expect(joined).toContain('failed to run')
        expect(joined).toContain('timed out')
      } finally {
        stderrSpy.mockRestore()
        setIsInteractive(prevInteractive)
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })
}
