import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createModsSession } from '../services/mods/session.js'
import { disposeModsHosts, endModsSessions } from './gracefulShutdown.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import isEqual from 'lodash-es/isEqual.js'
import ts from 'typescript'
import { z } from 'zod/v4'
import type { ToolUseContext } from '../Tool.js'
import type { HookCallback } from '../types/hooks.js'
import type {
  HookEvent,
  SyncHookJSONOutput,
} from '../entrypoints/agentSdkTypes.js'
import type { AppState } from '../state/AppState.js'
import type { SettingsJson, HookCommand } from './settings/types.js'
import type { SettingSource } from './settings/constants.js'
import type { AggregatedHookResult, HookSourceScope } from './hooks.js'
import { HookCommandSchema } from '../schemas/hooks.js'

const envKeys = [
  'HOME',
  'USERPROFILE',
  'CLAUDE_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  'CLAUDE_CODE_SIMPLE',
  'CLAUDE_CODE_SHELL_PREFIX',
]
let savedEnv: (string | undefined)[]
let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hooks-executor-'))
  savedEnv = envKeys.map((key) => process.env[key])
  for (const key of envKeys.slice(0, 4)) process.env[key] = home
  delete process.env.CLAUDE_CODE_SIMPLE
  delete process.env.CLAUDE_CODE_SHELL_PREFIX
})
afterEach(() => {
  envKeys.forEach((key, index) => {
    if (savedEnv[index] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[index]
  })
  rmSync(home, { recursive: true, force: true })
})

const compiled = new Map<string, string>()
function evaluate(path: string, require: (name: string) => unknown) {
  let code = compiled.get(path)
  if (!code) {
    code = ts.transpileModule(
      readFileSync(new URL(path, import.meta.url), 'utf8'),
      {
        compilerOptions: {
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.CommonJS,
        },
      },
    ).outputText
    compiled.set(path, code)
  }
  const exports = {}
  new Function('require', 'exports', code)(require, exports)
  return exports
}

// Run the complete production executor, snapshot, session store, parser schemas,
// dedup and concurrent generator. Replace I/O at imports, never executor bodies.
// Commands use local fake child streams; callbacks execute normally. No global
// mock.module, CLI bootstrap, real settings/credentials, shell or network access.
function fixture() {
  const settings: Partial<Record<SettingSource, SettingsJson>> = {}
  const registered: Partial<
    Record<
      HookEvent,
      Array<{
        matcher: string
        hooks: Array<HookCallback | HookCommand>
        pluginRoot?: string
        pluginName?: string
        pluginId?: string
      }>
    >
  > = {}
  const commands = new Map<
    string,
    string | SyncHookJSONOutput | (() => Promise<SyncHookJSONOutput>)
  >()
  const calls: { command: string; input: Record<string, unknown> }[] = []
  // Commands listed here exit with the given code instead of printing JSON.
  const exits = new Map<string, { code: number | null; stderr?: string }>()
  const sdkEvents: Record<string, unknown>[] = []
  const notifications: Record<string, unknown>[] = []
  // Commands listed here exit after printing, but a background child they
  // started keeps stdout/stderr open (`sleep 300 & echo ...`), so the streams
  // never end and the shell's kill cannot close them. A `drip` keeps that
  // child writing.
  const lingering = new Map<string, { stdout: string; drip?: boolean }>()
  const envs = new Map<string, NodeJS.ProcessEnv>()
  const spawns: { command: string; args: string[]; shell: unknown }[] = []
  const logs: string[] = []
  const state = { sessionHooks: new Map() } as unknown as AppState
  const crons: { id: string; cron: string; prompt: string; recurring?: boolean }[] = []
  const context = {
    getAppState: () => state,
    options: { tools: [] },
    abortController: new AbortController(),
    setResponseLength: () => {},
  } as unknown as ToolUseContext
  const controls = {
    trusted: true,
    interactive: true,
    streamingInput: false,
    allowed: [
      'userSettings',
      'projectSettings',
      'localSettings',
    ] as SettingSource[],
    resets: 0,
    sessionTitle: undefined as string | undefined,
  }
  const noop = () => {}
  const bootstrap = {
    getSessionId: () => 'executor-session',
    getProjectRoot: () => home,
    getProjectConfigRoot: () => null,
    getOriginalCwd: () => home,
    getMainThreadAgentType: () => undefined,
    getPromptId: () => null,
    getSdkBetas: () => [],
    getSessionCronTasks: () => crons,
    getIsNonInteractiveSession: () => !controls.interactive,
    getHasStreamingInput: () => controls.streamingInput,
    getRegisteredHooks: () => registered,
    getStatsStore: () => undefined,
    addToTurnHookDuration: noop,
    resetSdkInitState: noop,
    getAllowedSettingSources: () => controls.allowed,
  }
  const settingsModule = {
    getSettingsForSource: (source: SettingSource) => settings[source] ?? null,
    getSettings_DEPRECATED: () => {
      const merged: SettingsJson = {}
      for (const source of constants.getEnabledSettingSources()) {
        const entry = settings[source]
        if (!entry) continue
        Object.assign(merged, entry, { hooks: { ...merged.hooks } })
        for (const [event, matchers] of Object.entries(entry.hooks ?? {})) {
          const name = event as HookEvent
          merged.hooks![name] = [...(merged.hooks![name] ?? []), ...matchers!]
        }
      }
      return merged
    },
  }
  const constants = evaluate(
    './settings/constants.ts',
    () => bootstrap,
  ) as typeof import('./settings/constants.js')
  const lazy = evaluate('./lazySchema.ts', () => {
    throw new Error('Unexpected lazySchema import')
  })
  const rule = evaluate('./permissions/PermissionRule.ts', (name) =>
    name === 'zod/v4' ? { default: z } : lazy,
  )
  const updates = evaluate(
    './permissions/PermissionUpdateSchema.ts',
    (name) => {
      if (name === 'zod/v4') return { default: z }
      if (name.endsWith('lazySchema.js')) return lazy
      if (name.endsWith('PermissionRule.js')) return rule
      if (name.endsWith('PermissionMode.js'))
        return {
          externalPermissionModeSchema: () =>
            z.enum(['default', 'plan', 'acceptEdits', 'bypassPermissions']),
        }
      throw new Error(`Unexpected schema dependency: ${name}`)
    },
  )
  const schemas = evaluate('../types/hooks.ts', (name) => {
    if (name === 'zod/v4') return { z }
    if (name.endsWith('lazySchema.js')) return lazy
    if (name.endsWith('PermissionRule.js')) return rule
    if (name.endsWith('PermissionUpdateSchema.js')) return updates
    if (name.endsWith('agentSdkTypes.js')) return { HOOK_EVENTS: [] }
    throw new Error(`Unexpected hooks schema dependency: ${name}`)
  })
  const pluginPolicy = evaluate(
    './settings/pluginOnlyPolicy.ts',
    () => settingsModule,
  )
  const snapshot = evaluate('./hooks/hooksConfigSnapshot.ts', (name) => {
    if (name === 'lodash-es/isEqual.js') return { default: isEqual }
    if (name.endsWith('state.js')) return bootstrap
    if (name.endsWith('envUtils.js')) return { isSafeMode: () => false }
    if (name.endsWith('pluginOnlyPolicy.js')) return pluginPolicy
    if (name.endsWith('settings.js')) return settingsModule
    if (name.endsWith('constants.js')) return constants
    if (name.endsWith('settingsCache.js'))
      return {
        resetSettingsCache: () => {
          controls.resets++
        },
      }
    throw new Error(`Unexpected snapshot dependency: ${name}`)
  }) as typeof import('./hooks/hooksConfigSnapshot.js')
  const hookSettings = evaluate('./hooks/hooksSettings.ts', (name) => {
    if (name === 'path') return require('node:path')
    if (name.endsWith('state.js')) return bootstrap
    if (name.endsWith('constants.js')) return constants
    if (name.endsWith('settings.js')) return settingsModule
    if (name.endsWith('shellProvider.js')) return { DEFAULT_HOOK_SHELL: 'bash' }
    if (name.endsWith('sessionHooks.js'))
      return {
        getSessionHooks: (
          ...args: Parameters<typeof session.getSessionHooks>
        ) => session.getSessionHooks(...args),
      }
    throw new Error(`Unexpected hook settings dependency: ${name}`)
  })
  const session = evaluate('./hooks/sessionHooks.ts', (name) => {
    if (name.endsWith('agentSdkTypes.js')) return { HOOK_EVENTS: [] }
    if (name.endsWith('debug.js')) return { logForDebugging: noop }
    if (name.endsWith('hooksSettings.js')) return hookSettings
    throw new Error(`Unexpected session dependency: ${name}`)
  }) as typeof import('./hooks/sessionHooks.js')
  const generators = evaluate('./generators.ts', () => {
    throw new Error('Unexpected generators import')
  })
  const signals = evaluate('./combinedAbortSignal.ts', () => ({
    createAbortController: () => new AbortController(),
  }))
  let pid = 0
  const dependencies: Record<string, unknown> = {
    path: require('node:path'),
    crypto: require('node:crypto'),
    'node:util': require('node:util'),
    // No tool in this harness: PermissionRequest rewrites skip schema checks.
    '../Tool.js': { findToolByName: () => undefined },
    child_process: {
      spawn: (
        command: string,
        args: string[],
        options: { env: NodeJS.ProcessEnv; shell?: unknown },
      ) => {
        envs.set(command, options.env)
        spawns.push({ command, args, shell: options.shell })
        const child = Object.assign(new EventEmitter(), {
          pid: ++pid,
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
        })
        let input = ''
        child.stdin.on('data', (chunk) => {
          input += chunk
        })
        child.stdin.on('finish', () => {
          calls.push({ command, input: JSON.parse(input) })
          const linger = lingering.get(command)
          if (linger) {
            Object.assign(child, { orphanedPipes: true })
            child.stdout.write(linger.stdout)
            if (linger.drip) {
              const timer = setInterval(() => child.stdout.write('.'), 50)
              child.stdout.once('close', () => clearInterval(timer))
            }
            child.emit('exit', 0, null)
            return
          }
          const exit = exits.get(command)
          if (exit) {
            child.stdout.end()
            child.stderr.end(exit.stderr ?? '')
            child.emit('close', exit.code)
            return
          }
          const response = commands.get(command)
          void Promise.resolve(
            typeof response === 'function' ? response() : (response ?? {}),
          ).then((json) => {
            if (child.stdout.writableEnded) return
            // A string response is written verbatim (raw stdout).
            child.stdout.end(
              typeof json === 'string' ? json : JSON.stringify(json) + '\n',
            )
            child.stderr.end()
            child.emit('close', 0)
          })
        })
        return child
      },
    },
    './gracefulShutdown.js': { endModsSessions },
    './sdkEventQueue.js': {
      enqueueSdkEvent: (event: Record<string, unknown>) => sdkEvents.push(event),
    },
    '../constants/xml.js': require('../constants/xml.js'),
    './messageQueueManager.js': {
      enqueuePendingNotification: (command: Record<string, unknown>) =>
        notifications.push(command),
    },
    './file.js': { pathExists: async () => true },
    './plugins/pluginOptionsStorage.js': {
      loadPluginOptions: () => ({ token: 'x; touch pwned' }),
    },
    './plugins/pluginDirectories.js': { getPluginDataDir: () => home },
    './plugins/pluginIdentifier.js': { isOfficialMarketplaceName: () => false },
    // Like the real wrapper, an abort (timeout) kills the child.
    './ShellCommand.js': {
      wrapSpawn: (child: EventEmitter & { stdout: PassThrough; stderr: PassThrough; orphanedPipes?: boolean }, signal: AbortSignal) => {
        signal.addEventListener('abort', () => {
          if (child.stdout.writableEnded || child.orphanedPipes) return
          child.stdout.end()
          child.stderr.end()
          child.emit('close', 143)
        })
        // An asyncRewake hook reads its output from the paused streams once
        // the child closes.
        return {
          cleanup: noop,
          result: new Promise((resolve) =>
            child.once('close', (code: number | null) => resolve({ code })),
          ),
          taskOutput: {
            getStdout: async () => String(child.stdout.read() ?? ''),
            getStderr: () => String(child.stderr.read() ?? ''),
          },
        }
      },
    },
    './task/TaskOutput.js': { TaskOutput: class {} },
    '../tasks/types.js': {
      isBackgroundTask: (task: { status: string; isBackgrounded?: boolean }) =>
        (task.status === 'running' || task.status === 'pending') &&
        task.isBackgrounded !== false,
    },
    './cwd.js': { getCwd: () => home },
    './sessionEnvironment.js': {
      deduplicateHookEnvFile: async () => {},
      getHookEnvFilePath: async () => join(home, 'env'),
      invalidateSessionEnvCache: noop,
    },
    './subprocessEnv.js': { subprocessEnv: () => ({ HOME: home }) },
    fs: require('node:fs'),
    './uuid.js': require('./uuid.js'),
    './permissions/filesystem.js': {
      getProjectTempDir: () => join(home, 'project-tmp'),
    },
    './platform.js': { getPlatform: () => 'macos' },
    './shell/shellProvider.js': { DEFAULT_HOOK_SHELL: 'bash' },
    '../bootstrap/state.js': bootstrap,
    './config.js': { checkHasTrustDialogAccepted: () => controls.trusted },
    './hooks/hooksConfigSnapshot.js': snapshot,
    './sessionStorage.js': {
      getTranscriptPathForSession: () => join(home, 'transcript'),
      getAgentTranscriptPath: () => join(home, 'agent-transcript'),
      getCurrentSessionTitle: () => controls.sessionTitle,
    },
    './settings/settings.js': settingsModule,
    'src/services/analytics/index.js': { logEvent: noop },
    './telemetry/sessionTracing.js': {
      isBetaTracingEnabled: () => false,
      startHookSpan: noop,
      endHookSpan: noop,
    },
    '../types/hooks.js': schemas,
    './hooks/hooksSettings.js': hookSettings,
    './debug.js': {
      logForDebugging: (message: string) => {
        logs.push(message)
      },
    },
    // Effort resolution is unit-tested elsewhere; here every model takes
    // effort and the applied value is the app state's.
    './effort.js': {
      modelSupportsEffort: () => true,
      resolveAppliedEffort: (_model: string, value: unknown) => value,
      convertEffortValueToLevel: (value: unknown) => String(value),
    },
    './model/model.js': { getMainLoopModel: () => 'main-model' },
    './context.js': { getContextWindowForModel: () => 200_000 },
    '../services/mcp/mcpStringUtils.js': require('../services/mcp/mcpStringUtils.js'),
    './process.js': { writeToStderr: noop },
    './diagLogs.js': { logForDiagnosticsNoPII: noop },
    './stringUtils.js': { firstLineOf: (text: string) => text.split('\n')[0] },
    './permissions/permissionRuleParser.js': {
      normalizeLegacyToolName: (name: string) => name,
      getLegacyToolNames: () => [],
    },
    '../tools/ApplyPatchTool/prompt.js': { APPLY_PATCH_TOOL_NAME: 'apply_patch' },
    '../tools/FileEditTool/constants.js': { FILE_EDIT_TOOL_NAME: 'Edit' },
    '../tools/FileWriteTool/prompt.js': { FILE_WRITE_TOOL_NAME: 'Write' },
    './log.js': {
      logError: (error: Error) => {
        throw error
      },
    },
    './combinedAbortSignal.js': signals,
    './hooks/hookEvents.js': {
      emitHookStarted: noop,
      emitHookResponse: noop,
      startHookProgressInterval: () => noop,
    },
    './attachments.js': {
      createAttachmentMessage: (attachment: unknown) => ({
        type: 'attachment',
        attachment,
      }),
    },
    './generators.js': generators,
    './hooks/sessionHooks.js': session,
    './slowOperations.js': {
      jsonStringify: JSON.stringify,
      jsonParse: JSON.parse,
    },
    './envUtils.js': {
      isEnvTruthy: (value: string) => value === '1' || value === 'true',
      isSSHLocalUI: () => false,
    },
    './errors.js': {
      errorMessage: (error: unknown) =>
        error instanceof Error ? error.message : String(error),
      getErrnoCode: () => undefined,
      isAbortError: (error: unknown) =>
        error instanceof Error && error.name === 'AbortError',
    },
    './messages.js': {
      getLastAssistantMessage: () => undefined,
      escapeSystemReminderTags: (text: string) => text,
      wrapInSystemReminder: (text: string) =>
        `<system-reminder>\n${text}\n</system-reminder>`,
    },
  }
  // Tracks concurrent evaluator calls; set `gate` to hold them.
  const model: { active: number; max: number; gate?: Promise<void> } = {
    active: 0,
    max: 0,
  }
  const evaluatorResponse = {
    ok: false,
    reason: 'goal pending',
    impossible: false,
  }
  const helpers = evaluate('./hooks/hookHelpers.ts', (name) => {
    if (name === 'zod/v4') return { z }
    if (name.endsWith('lazySchema.js')) return lazy
    if (name.endsWith('argumentSubstitution.js'))
      return { substituteArguments: (prompt: string) => prompt }
    if (
      name.endsWith('SyntheticOutputTool.js') ||
      name.endsWith('messages.js') ||
      name.endsWith('sessionHooks.js')
    )
      return {}
    throw new Error(`Unexpected hook helper dependency: ${name}`)
  })
  dependencies['./hooks/execPromptHook.js'] = evaluate(
    './hooks/execPromptHook.ts',
    (name) => {
      if (name === 'crypto') return dependencies.crypto
      if (name.endsWith('api/claude.js'))
        return {
          queryModelWithoutStreaming: async () => {
            model.active++
            model.max = Math.max(model.max, model.active)
            await model.gate
            model.active--
            return { message: { content: JSON.stringify(evaluatorResponse) } }
          },
        }
      if (name.endsWith('attachments.js'))
        return dependencies['./attachments.js']
      if (name.endsWith('combinedAbortSignal.js')) return signals
      if (name.endsWith('debug.js')) return dependencies['./debug.js']
      if (name.endsWith('errors.js')) return dependencies['./errors.js']
      if (name.endsWith('json.js')) return { safeParseJSON: JSON.parse }
      if (name.endsWith('messages.js'))
        return {
          createUserMessage: (message: unknown) => ({ type: 'user', message }),
          extractTextContent: (text: string) => text,
        }
      if (name.endsWith('model/model.js'))
        return { getSmallFastModel: () => 'local-fake-evaluator' }
      if (name.endsWith('systemPromptType.js'))
        return { asSystemPrompt: (value: unknown) => value }
      if (name.endsWith('hookHelpers.js')) return helpers
      return new Proxy(
        {},
        {
          get: (_target, key) => {
            throw new Error(
              `Unstubbed prompt dependency: ${name}.${String(key)}`,
            )
          },
        },
      )
    },
  )
  dependencies['./hooks/terminalSequence.js'] = evaluate(
    './hooks/terminalSequence.ts',
    (name) => {
      if (name === 'buffer') return require('node:buffer')
      if (name.endsWith('debug.js')) return dependencies['./debug.js']
      if (name.endsWith('termio/ansi.js')) return require('../ink/termio/ansi.js')
      if (name.endsWith('termio/osc.js')) return require('../ink/termio/osc.js')
      if (name.endsWith('env.js')) return { env: { terminal: 'xterm' } }
      throw new Error(`Unexpected terminal sequence dependency: ${name}`)
    },
  )
  const hooks = evaluate(
    './hooks.ts',
    (name) =>
      dependencies[name] ??
      new Proxy(
        {},
        {
          get: (_target, key) => {
            throw new Error(
              `Unstubbed executor dependency: ${name}.${String(key)}`,
            )
          },
        },
      ),
  ) as typeof import('./hooks.js')
  const add = (source: SettingSource, event: HookEvent, command: string) => {
    settings[source] ??= {}
    settings[source]!.hooks ??= {}
    settings[source]!.hooks![event] ??= []
    settings[source]!.hooks![event]!.push({
      matcher: '',
      hooks: [{ type: 'command', command }],
    })
  }
  const addHook = (
    source: SettingSource,
    event: HookEvent,
    hook: HookCommand,
    matcher = '',
  ) => {
    settings[source] ??= {}
    settings[source]!.hooks ??= {}
    settings[source]!.hooks![event] ??= []
    settings[source]!.hooks![event]!.push({ matcher, hooks: [hook] })
  }
  return {
    hooks,
    terminal: dependencies['./hooks/terminalSequence.js'] as typeof import('./hooks/terminalSequence.js'),
    snapshot,
    settings,
    registered,
    commands,
    exits,
    sdkEvents,
    notifications,
    lingering,
    envs,
    spawns,
    logs,
    addHook,
    calls,
    controls,
    context,
    state,
    crons,
    session,
    add,
    evaluatorResponse,
    model,
  }
}

test('SessionEnd executor finishes classic hooks before Worker session.end and uses a fresh signal', async () => {
  const f = fixture()
  const output = join(home, 'end-order')
  await writeFile(join(home, 'register.ts'), `export function register(on) {
    on('session.end', async ($, e, next) => {
      const before = await $.fs.read('./end-order');
      await $.clock.sleep(10);
      await $.fs.write('./end-order', before + '\\nmods:' + e.reason + ':' + e.sessionId);
      return next(e);
    });
  }`)
  const diagnostics: string[] = []
  const host = createModsSession({
    isTrusted: true,
    getSettings: () => ({userSettings:null, flagSettings:null, policySettings:null, hookPolicy:{managedOnly:false,allDisabled:false}}),
    loadPlugins: async () => [{name:'end-order',manifest:{name:'end-order'},source:'end-order@inline',repository:'end-order@inline',path:home,enabled:true,hookModules:[{configPath:join(home,'hooks.json'),paths:['./register.ts']}]}],
    onDiagnostic: event => diagnostics.push(event.message),
  })
  try {
    await host.bind({cwd:home,sessionId:'executor-session',isInteractive:false,surface:null})
    expect(diagnostics).toEqual([])
    const classicSignal = new AbortController()
    f.add('userSettings', 'SessionEnd', 'finish-classic')
    f.commands.set('finish-classic', async () => {
      await writeFile(output, 'classic')
      classicSignal.abort()
      return {}
    })
    await f.hooks.executeSessionEndHooks('clear', {signal:classicSignal.signal, timeoutMs:1500})
    expect(f.calls.map(call => call.input.reason)).toEqual(['clear'])
    expect(await readFile(output, 'utf8')).toBe('classic\nmods:clear:executor-session')
    expect(diagnostics).toEqual([])
    await disposeModsHosts()
    expect(host.runtime).toBeUndefined()
  } finally {
    await host.dispose()
  }
})

async function collect(iterator: AsyncIterable<AggregatedHookResult>) {
  const results: AggregatedHookResult[] = []
  for await (const result of iterator) results.push(result)
  return results
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function pre(f: ReturnType<typeof fixture>, scope?: HookSourceScope) {
  return f.hooks.executePreToolHooks(
    'Read',
    'tool',
    {},
    f.context,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    scope,
  )
}

const invocations: Array<
  [
    HookEvent,
    (
      f: ReturnType<typeof fixture>,
      scope?: HookSourceScope,
    ) => AsyncIterable<AggregatedHookResult>,
  ]
> = [
  ['PreToolUse', pre],
  [
    'PostToolUse',
    (f, scope) =>
      f.hooks.executePostToolHooks(
        'Read',
        'tool',
        {},
        {},
        f.context,
        undefined,
        undefined,
        undefined,
        scope,
      ),
  ],
  [
    'PostToolUseFailure',
    (f, scope) =>
      f.hooks.executePostToolUseFailureHooks(
        'Read',
        'tool',
        {},
        'failed',
        f.context,
        false,
        undefined,
        undefined,
        undefined,
        scope,
      ),
  ],
  [
    'PermissionDenied',
    (f, scope) =>
      f.hooks.executePermissionDeniedHooks(
        'Read',
        'tool',
        {},
        'denied',
        f.context,
        undefined,
        undefined,
        undefined,
        scope,
      ),
  ],
  [
    'PermissionRequest',
    (f, scope) =>
      f.hooks.executePermissionRequestHooks(
        'Read',
        'tool',
        {},
        f.context,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        scope,
      ),
  ],
  [
    'Stop',
    (f, scope) =>
      f.hooks.executeStopHooks(
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        f.context,
        [],
        undefined,
        undefined,
        scope,
      ),
  ],
  [
    'SubagentStop',
    (f, scope) =>
      f.hooks.executeStopHooks(
        undefined,
        undefined,
        undefined,
        false,
        'subagent' as ToolUseContext['agentId'],
        f.context,
        [],
        'worker',
        undefined,
        scope,
      ),
  ],
  [
    'SessionStart',
    (f, scope) =>
      f.hooks.executeSessionStartHooks(
        'startup',
        'executor-session',
        undefined,
        undefined,
        undefined,
        undefined,
        true,
        scope,
      ),
  ],
  [
    'Setup',
    (f, scope) =>
      f.hooks.executeSetupHooks('init', undefined, undefined, true, scope),
  ],
  [
    'SubagentStart',
    (f, scope) =>
      f.hooks.executeSubagentStartHooks(
        'subagent',
        'worker',
        undefined,
        undefined,
        scope,
      ),
  ],
  [
    'UserPromptSubmit',
    (f, scope) =>
      f.hooks.executeUserPromptSubmitHooks(
        'hello',
        'default',
        f.context,
        undefined,
        scope,
      ),
  ],
]

function populateSources(f: ReturnType<typeof fixture>) {
  f.add('policySettings', 'PreToolUse', 'policy')
  f.add('userSettings', 'PreToolUse', 'user')
  const sdkCalls: string[] = []
  f.registered.PreToolUse = [
    {
      matcher: '',
      hooks: [
        {
          type: 'callback',
          callback: async () => {
            sdkCalls.push('sdk')
            return {}
          },
        },
      ],
    },
    {
      matcher: '',
      pluginRoot: home,
      pluginName: 'fixture',
      hooks: [{ type: 'command', command: 'plugin' }],
    },
  ]
  f.session.addSessionHook(
    (updater) => {
      updater(f.state)
    },
    'executor-session',
    'PreToolUse',
    '',
    { type: 'command', command: 'session' },
  )
  return sdkCalls
}

describe('source-scoped hook executor', () => {
  test('a plugin shell-form hook may not splice ${user_config.*} into its command (official 2.1.207)', async () => {
    const f = fixture()
    f.registered.PreToolUse = [
      {
        matcher: '',
        pluginRoot: home,
        pluginName: 'fixture',
        pluginId: 'fixture@market',
        hooks: [{ type: 'command', command: 'run ${user_config.token}' }],
      },
      {
        matcher: '',
        pluginRoot: join(home, 'env'),
        pluginName: 'env',
        pluginId: 'env@market',
        hooks: [{ type: 'command', command: 'run "$CLAUDE_PLUGIN_OPTION_TOKEN"' }],
      },
    ]
    await collect(pre(f))
    expect(f.calls.map((call) => call.command)).toEqual([
      'run "$CLAUDE_PLUGIN_OPTION_TOKEN"',
    ])
    expect(f.envs.get('run "$CLAUDE_PLUGIN_OPTION_TOKEN"')?.CLAUDE_PLUGIN_OPTION_TOKEN).toBe('x; touch pwned')
  })

  test('an exec-form hook spawns command with args and no shell (official 2.1.318)', async () => {
    const f = fixture()
    f.registered.PreToolUse = [
      {
        matcher: '',
        pluginRoot: home,
        pluginName: 'fixture',
        pluginId: 'fixture@market',
        hooks: [
          { type: 'command', command: 'sh', args: ['${CLAUDE_PLUGIN_ROOT}/hook.sh', 'pre-tool-use', '${CLAUDE_PLUGIN_DATA}'] },
          { type: 'command', command: 'sh', args: ['${CLAUDE_PLUGIN_ROOT}/hook.sh', 'other'] },
        ],
      },
    ]
    await collect(pre(f))
    expect(f.spawns).toEqual([
      { command: 'sh', args: [join(home, 'hook.sh'), 'pre-tool-use', home], shell: false },
      { command: 'sh', args: [join(home, 'hook.sh'), 'other'], shell: false },
    ])
    expect(f.calls.map((call) => typeof call.input.tool_name)).toEqual(['string', 'string'])
  })

  test('same plugin root retains last-definition dedup even when display names differ', async () => {
    const f = fixture()
    f.registered.PreToolUse = ['first-name', 'last-name'].map((name) => ({
      matcher: '',
      pluginRoot: home,
      pluginName: name,
      hooks: [{ type: 'command', command: 'same' }],
    }))
    const results = await collect(pre(f, 'non-managed'))
    expect(f.calls).toHaveLength(1)
    expect(
      results.every((result) => result.hookSource === 'plugin:last-name'),
    ).toBe(true)
  })

  test('equal command text collapses across settings sources but stays distinct across plugins and skill/session sources', async () => {
    const f = fixture()
    f.add('policySettings', 'PreToolUse', 'same')
    f.add('userSettings', 'PreToolUse', 'same')
    f.registered.PreToolUse = ['one', 'two'].map((name) => ({
      matcher: '',
      pluginRoot: join(home, name),
      pluginName: name,
      hooks: [{ type: 'command', command: 'same' }],
    }))
    const hook: HookCommand = { type: 'command', command: 'same' }
    const successes: string[] = []
    for (const skill of ['one', 'two']) {
      f.session.addSessionHook(
        (updater) => {
          updater(f.state)
        },
        'executor-session',
        'PreToolUse',
        '',
        hook,
        (completed) => {
          expect(completed).toBe(hook)
          successes.push(skill)
        },
        join(home, skill),
      )
    }
    await collect(pre(f))
    expect(f.calls).toHaveLength(5)
    expect(successes.sort()).toEqual(['one', 'two'])
  })

  test('session function hooks remain non-managed and session-local', async () => {
    const f = fixture()
    const calls: string[] = []
    for (const sessionId of ['executor-session', 'foreign']) {
      f.session.addFunctionHook(
        (updater) => {
          updater(f.state)
        },
        sessionId,
        'Stop',
        '',
        async () => {
          calls.push(sessionId)
          return false
        },
        'function block',
      )
    }
    const execute = (scope: HookSourceScope) =>
      f.hooks.executeStopHooks(
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        f.context,
        [],
        undefined,
        undefined,
        scope,
      )
    expect(await collect(execute('managed'))).toEqual([])
    const results = await collect(execute('non-managed'))
    expect(calls).toEqual(['executor-session'])
    expect(results.find((result) => result.blockingError)).toMatchObject({
      hook: { type: 'function' },
      hookSource: 'session',
    })
    f.settings.policySettings = { allowManagedHooksOnly: true }
    expect(await collect(execute('non-managed'))).toEqual([])
  })

  test.each([null, false, 0, ''])(
    'preserves falsy general output %j from command JSON validation',
    async (value) => {
      const f = fixture()
      f.add('policySettings', 'PostToolUse', 'replace')
      f.commands.set('replace', {
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          updatedToolOutput: value,
        },
      })
      const results = await collect(
        f.hooks.executePostToolHooks(
          'Read', 'tool', {}, {}, f.context,
          undefined, undefined, undefined, 'managed',
        ),
      )
      const update = results.find(
        (result) => result.updatedToolOutput !== undefined,
      )
      expect(update?.updatedToolOutput).toBe(value)
      expect(update?.hookSource).toBe('policySettings')
    },
  )

  test.each([null, false, 0, ''])(
    'preserves falsy MCP output %j from command JSON validation',
    async (value) => {
      const f = fixture()
      f.add('policySettings', 'PostToolUse', 'replace')
      f.commands.set('replace', {
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          updatedMCPToolOutput: value,
        },
      })
      const results = await collect(
        f.hooks.executePostToolHooks(
          'mcp__local__read',
          'tool',
          {},
          {},
          f.context,
          undefined,
          undefined,
          undefined,
          'managed',
        ),
      )
      const update = results.find(
        (result) => result.updatedMCPToolOutput !== undefined,
      )
      expect(update?.updatedMCPToolOutput).toBe(value)
      expect(update?.hookSource).toBe('policySettings')
    },
  )

  test('permission request decisions and denied retries retain hook metadata', async () => {
    const f = fixture()
    f.add('policySettings', 'PermissionRequest', 'permission')
    f.add('policySettings', 'PermissionDenied', 'retry')
    f.commands.set('permission', {
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow', updatedInput: { path: 'new' } },
      },
    })
    f.commands.set('retry', {
      hookSpecificOutput: { hookEventName: 'PermissionDenied', retry: true },
    })
    const requests = await collect(
      f.hooks.executePermissionRequestHooks(
        'Read',
        'tool',
        {},
        f.context,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        'managed',
      ),
    )
    expect(
      requests.find((result) => result.permissionRequestResult),
    ).toMatchObject({
      hookSource: 'policySettings',
      hook: { command: 'permission' },
      permissionRequestResult: {
        behavior: 'allow',
        updatedInput: { path: 'new' },
      },
    })
    const denied = await collect(
      f.hooks.executePermissionDeniedHooks(
        'Read',
        'tool',
        {},
        'denied',
        f.context,
        undefined,
        undefined,
        undefined,
        'managed',
      ),
    )
    expect(denied.find((result) => result.retry)).toMatchObject({
      hookSource: 'policySettings',
      hook: { command: 'retry' },
      retry: true,
    })
  })

  test.each(['pending', 'met', 'impossible'] as const)(
    'preserves Goal prompt identity and %s metadata with a local fake evaluator',
    async (outcome) => {
      const f = fixture()
      const goal: HookCommand = { type: 'prompt', prompt: 'finish the goal' }
      f.evaluatorResponse.ok = outcome === 'met'
      f.evaluatorResponse.impossible = outcome === 'impossible'
      f.evaluatorResponse.reason = `goal ${outcome}`
      const successes: unknown[] = []
      f.session.addSessionHook(
        (updater) => {
          updater(f.state)
        },
        'executor-session',
        'Stop',
        '',
        goal,
        (hook) => {
          successes.push(hook)
        },
      )
      const results = await collect(
        f.hooks.executeStopHooks(
          undefined,
          undefined,
          undefined,
          false,
          undefined,
          f.context,
          [],
          undefined,
          undefined,
          'non-managed',
        ),
      )
      expect(results.length).toBeGreaterThanOrEqual(2)
      for (const result of results) {
        expect(result.hook).toBe(goal)
        expect(result.hookSource).toBe('session')
      }
      const completion = results.find((result) => result.stopReason)
      expect(completion?.stopReason).toBe(`goal ${outcome}`)
      expect(Boolean(completion?.blockingError)).toBe(outcome === 'pending')
      expect(Boolean(completion?.impossible)).toBe(outcome === 'impossible')
      expect(successes).toEqual(outcome === 'pending' ? [] : [goal])
    },
  )

  test.each(['allow', 'ask', 'deny'] as const)(
    'retains established %s tie precedence and ignores unrelated later metadata',
    async (decision) => {
      const f = fixture()
      const first: HookCallback = {
        type: 'callback',
        callback: async () => ({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: decision,
            permissionDecisionReason: 'first',
          },
        }),
      }
      const next = deferred<SyncHookJSONOutput>()
      const last = deferred<SyncHookJSONOutput>()
      const second: HookCallback = {
        type: 'callback',
        callback: async () => next.promise,
      }
      const unrelated: HookCallback = {
        type: 'callback',
        callback: async () => last.promise,
      }
      f.registered.PreToolUse = [
        { matcher: '', hooks: [first, second, unrelated] },
      ]
      const decisions: AggregatedHookResult[] = []
      for await (const result of pre(f)) {
        if (!result.permissionBehavior) continue
        decisions.push(result)
        if (decisions.length === 1)
          next.resolve({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: decision,
              permissionDecisionReason: 'second',
            },
          })
        if (decisions.length === 2)
          last.resolve({ systemMessage: 'unrelated diagnostic' })
      }
      const expected = decision === 'allow' ? 'first' : 'second'
      expect(
        decisions.map((result) => result.hookPermissionDecisionReason),
      ).toEqual(['first', expected, expected])
      expect(decisions[2]!.hook).toBe(decision === 'allow' ? first : second)
      expect(
        decisions.every(
          (result) =>
            result.permissionBehavior === decision &&
            result.hookSource === 'sdk',
        ),
      ).toBe(true)
    },
  )

  test.each(invocations)(
    '%s forwards scope and leaves omitted/all compatible',
    async (event, execute) => {
      const f = fixture()
      f.add('policySettings', event, 'policy')
      f.add('userSettings', event, 'user')
      for (const [scope, expected] of [
        [undefined, ['policy', 'user']],
        ['all', ['policy', 'user']],
        ['managed', ['policy']],
        ['non-managed', ['user']],
      ] as const) {
        f.calls.length = 0
        const results = await collect(execute(f, scope))
        expect(f.calls.map((call) => call.command).sort()).toEqual(
          [...expected].sort(),
        )
        expect(
          f.calls.every((call) => call.input.hook_event_name === event),
        ).toBe(true)
        expect(
          results.every((result) => result.hook && result.hookSource),
        ).toBe(true)
      }
    },
  )

  test('non-managed includes enabled settings, SDK, plugin and current-session hooks only', async () => {
    const f = fixture()
    const sdkCalls = populateSources(f)
    f.add('projectSettings', 'PreToolUse', 'project')
    f.add('localSettings', 'PreToolUse', 'local')
    f.add('flagSettings', 'PreToolUse', 'flag')
    f.session.addSessionHook(
      (updater) => {
        updater(f.state)
      },
      'other-session',
      'PreToolUse',
      '',
      { type: 'command', command: 'foreign' },
    )
    const results = await collect(pre(f, 'non-managed'))
    expect(f.calls.map((call) => call.command).sort()).toEqual([
      'flag',
      'local',
      'plugin',
      'project',
      'session',
      'user',
    ])
    expect(sdkCalls).toEqual(['sdk'])
    expect(new Set(results.map((result) => result.hookSource))).toEqual(
      new Set([
        'userSettings',
        'projectSettings',
        'localSettings',
        'flagSettings',
        'sdk',
        'plugin:fixture',
        'session',
      ]),
    )
  })

  test('simultaneous scopes stay isolated while one command is suspended', async () => {
    const f = fixture()
    populateSources(f)
    const entered = deferred<void>()
    const release = deferred<SyncHookJSONOutput>()
    f.commands.set('policy', async () => {
      entered.resolve()
      return release.promise
    })
    const managed = collect(pre(f, 'managed'))
    await entered.promise
    const nonManaged = await collect(pre(f, 'non-managed'))
    expect(
      nonManaged.every((result) => result.hookSource !== 'policySettings'),
    ).toBe(true)
    expect(f.calls.map((call) => call.command).sort()).toEqual([
      'plugin',
      'policy',
      'session',
      'user',
    ])
    release.resolve({})
    expect(
      (await managed).every((result) => result.hookSource === 'policySettings'),
    ).toBe(true)
    expect(f.snapshot.getHooksConfigFromSnapshot()!.PreToolUse).toHaveLength(2)
  })

  test('snapshot captures provenance and nested content until explicit update', async () => {
    const f = fixture()
    f.addHook('userSettings', 'PreToolUse', {
      type: 'command',
      command: 'same',
      timeout: 5,
    })
    f.add('policySettings', 'PreToolUse', 'same')
    f.snapshot.captureHooksConfigSnapshot()
    const captured = f.snapshot.getHooksConfigFromSnapshot()
    expect(
      captured!.PreToolUse!.map((matcher) => matcher.hookSource).sort(),
    ).toEqual(['policySettings', 'userSettings'])
    const hook = f.settings.policySettings!.hooks!.PreToolUse![0]!.hooks[0]!
    if (hook.type === 'command') hook.command = 'changed'
    f.settings.userSettings = { hooks: {} }
    await collect(pre(f, 'managed'))
    await collect(pre(f, 'non-managed'))
    expect(f.calls.map((call) => call.command)).toEqual(['same', 'same'])
    expect(f.snapshot.getHooksConfigFromSnapshot()).toBe(captured)
    f.snapshot.updateHooksConfigSnapshot()
    expect(f.controls.resets).toBe(0)
    f.calls.length = 0
    await collect(pre(f))
    expect(f.calls.map((call) => call.command)).toEqual(['changed'])
  })

  test('trusted project-root transitions reset settings before refreshing hooks', () => {
    const assertResetBeforeSnapshot = (path: string) => {
      const source = readFileSync(new URL(path, import.meta.url), 'utf8')
      const file = ts.createSourceFile(
        path,
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      )
      const pairs: string[] = []
      const visit = (node: ts.Node) => {
        if (ts.isBlock(node)) {
          const calls = node.statements
            .map((statement) =>
              ts.isExpressionStatement(statement) &&
              ts.isCallExpression(statement.expression) &&
              ts.isIdentifier(statement.expression.expression)
                ? statement.expression.expression.text
                : undefined,
            )
            .filter((name): name is string => name !== undefined)
          if (
            calls.includes('setProjectRoot') &&
            calls.includes('updateHooksConfigSnapshot')
          ) {
            pairs.push(
              calls
                .filter((name) =>
                  name === 'resetSettingsCache' ||
                  name === 'updateHooksConfigSnapshot'
                )
                .join(','),
            )
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(file)
      expect(pairs).toEqual(['resetSettingsCache,updateHooksConfigSnapshot'])
    }

    assertResetBeforeSnapshot('../setup.ts')
    assertResetBeforeSnapshot(
      '../tools/ExitWorktreeTool/ExitWorktreeTool.ts',
    )
  })

  test('disabled setting sources are excluded at capture', async () => {
    const f = fixture()
    f.controls.allowed = ['userSettings']
    for (const source of [
      'userSettings',
      'projectSettings',
      'localSettings',
      'flagSettings',
      'policySettings',
    ] as const)
      f.add(source, 'PreToolUse', source)
    await collect(pre(f))
    expect(f.calls.map((call) => call.command).sort()).toEqual([
      'flagSettings',
      'policySettings',
      'userSettings',
    ])
  })

  test.each([
    'allowManagedHooksOnly',
    'non-managed-disable',
    'strictPluginOnly',
    'disableAllHooks',
    'untrusted',
    'simple',
  ] as const)('preserves gate %s across all scopes', async (gate) => {
    const f = fixture()
    const sdkCalls = populateSources(f)
    if (gate === 'allowManagedHooksOnly')
      f.settings.policySettings!.allowManagedHooksOnly = true
    if (gate === 'non-managed-disable')
      f.settings.userSettings!.disableAllHooks = true
    if (gate === 'strictPluginOnly')
      f.settings.policySettings!.strictPluginOnlyCustomization = ['hooks']
    if (gate === 'disableAllHooks')
      f.settings.policySettings!.disableAllHooks = true
    if (gate === 'untrusted') f.controls.trusted = false
    if (gate === 'simple') process.env.CLAUDE_CODE_SIMPLE = '1'
    const blocked = ['disableAllHooks', 'untrusted', 'simple'].includes(gate)
    for (const scope of ['all', 'managed', 'non-managed'] as const) {
      f.calls.length = 0
      sdkCalls.length = 0
      await collect(pre(f, scope))
      const expected = blocked
        ? []
        : scope === 'managed'
          ? ['policy']
          : scope === 'non-managed'
            ? []
            : ['policy']
      if (!blocked && gate === 'strictPluginOnly' && scope !== 'managed')
        expected.push('plugin', 'session')
      expect(f.calls.map((call) => call.command).sort()).toEqual(
        expected.sort(),
      )
      expect(sdkCalls).toHaveLength(!blocked && scope !== 'managed' ? 1 : 0)
    }
  })

  test('noninteractive trust exception, live policy disable and internal SDK fast path remain intact', async () => {
    const f = fixture()
    const sdkCalls = populateSources(f)
    f.controls.trusted = false
    f.controls.interactive = false
    await collect(pre(f, 'managed'))
    expect(f.calls).toHaveLength(1)
    f.settings.policySettings!.disableAllHooks = true
    f.calls.length = 0
    expect(await collect(pre(f, 'all'))).toEqual([])
    expect(f.calls).toHaveLength(0)
    delete f.settings.policySettings!.disableAllHooks
    f.settings.userSettings = { hooks: {} }
    f.settings.policySettings = { hooks: {} }
    f.registered.PreToolUse = [f.registered.PreToolUse![0]!]
    const callback = f.registered.PreToolUse[0]!.hooks[0]!
    if (callback.type === 'callback') callback.internal = true
    f.state.sessionHooks.clear()
    f.snapshot.updateHooksConfigSnapshot()
    expect(await collect(pre(f, 'non-managed'))).toEqual([])
    expect(sdkCalls).toEqual(['sdk'])
  })

  test('progress, stop, block, context and diagnostics preserve callback identity and source', async () => {
    const f = fixture()
    const hook: HookCallback = {
      type: 'callback',
      callback: async () => ({
        continue: false,
        stopReason: 'stop now',
        decision: 'block',
        reason: 'blocked',
        systemMessage: 'diagnostic',
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          additionalContext: 'context',
        },
      }),
    }
    f.registered.PreToolUse = [{ matcher: '', hooks: [hook] }]
    const results = await collect(pre(f))
    expect(results.some((result) => result.preventContinuation)).toBe(true)
    expect(results.some((result) => result.blockingError)).toBe(true)
    expect(results.some((result) => result.additionalContexts)).toBe(true)
    for (const result of results) {
      expect(result.hook).toBe(hook)
      expect(result.hookSource).toBe('sdk')
    }
  })

  test.each([null, false, 0, ''])(
    'preserves falsy MCP output %j through callback parsing and aggregation',
    async (value) => {
      const f = fixture()
      f.registered.PostToolUse = [
        {
          matcher: '',
          hooks: [
            {
              type: 'callback',
              callback: async () => ({
                hookSpecificOutput: {
                  hookEventName: 'PostToolUse',
                  updatedMCPToolOutput: value,
                },
              }),
            },
          ],
        },
      ]
      const results = await collect(
        f.hooks.executePostToolHooks(
          'mcp__local__read',
          'tool',
          {},
          {},
          f.context,
        ),
      )
      expect(
        results
          .filter((result) => result.updatedMCPToolOutput !== undefined)
          .map((result) => result.updatedMCPToolOutput),
      ).toEqual([value])
    },
  )

  test('repeated aggregate decisions keep the winning reason/source and input rewrites keep their own source', async () => {
    const f = fixture()
    f.add('policySettings', 'PreToolUse', 'deny')
    f.add('userSettings', 'PreToolUse', 'allow')
    f.commands.set('deny', {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'policy denial',
      },
    })
    const release = deferred<SyncHookJSONOutput>()
    f.commands.set('allow', () => release.promise)
    const results: AggregatedHookResult[] = []
    for await (const result of pre(f)) {
      results.push(result)
      if (result.permissionBehavior === 'deny')
        release.resolve({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            permissionDecisionReason: 'user approval',
            updatedInput: { path: 'rewritten' },
          },
        })
    }
    const decisions = results.filter((result) => result.permissionBehavior)
    expect(decisions).toHaveLength(2)
    expect(
      decisions.map((result) => result.hookPermissionDecisionReason),
    ).toEqual(['policy denial', 'policy denial'])
    for (const result of decisions)
      expect(result).toMatchObject({
        permissionBehavior: 'deny',
        hookPermissionDecisionReason: 'policy denial',
        hookSource: 'policySettings',
        hook: { type: 'command', command: 'deny' },
      })
    expect(results.find((result) => result.updatedInput)).toMatchObject({
      updatedInput: { path: 'rewritten' },
      hookSource: 'userSettings',
      hook: { type: 'command', command: 'allow' },
    })
    expect(results.find((result) => result.blockingError)).toMatchObject({
      hookSource: 'policySettings',
      hook: { type: 'command', command: 'deny' },
    })
  })
  test('equal commands execute once across settings sources and the managed copy wins (official 2.1.329)', async () => {
    const f = fixture()
    for (const source of [
      'policySettings',
      'flagSettings',
      'userSettings',
      'projectSettings',
      'localSettings',
    ] as const) {
      f.add(source, 'PostToolUse', 'same-command')
      f.add(source, 'PostToolUse', 'same-command')
    }
    const results = await collect(
      f.hooks.executePostToolHooks('Read', 'tool', {}, {}, f.context),
    )
    expect(f.calls.map((call) => call.command)).toEqual(['same-command'])
    expect(
      new Set(
        results
          .filter((result) => result.message)
          .map((result) => result.hookSource),
      ),
    ).toEqual(new Set(['policySettings']))
  })

  test('without a managed copy the --settings copy wins over file settings', async () => {
    const f = fixture()
    for (const source of [
      'flagSettings',
      'userSettings',
      'projectSettings',
    ] as const) {
      f.add(source, 'PostToolUse', 'same-command')
    }
    f.add('userSettings', 'PostToolUse', 'user-only')
    const results = await collect(
      f.hooks.executePostToolHooks('Read', 'tool', {}, {}, f.context),
    )
    expect(f.calls.map((call) => call.command).sort()).toEqual([
      'same-command',
      'user-only',
    ])
    expect(
      new Set(
        results
          .filter((result) => result.message)
          .map((result) => result.hookSource),
      ),
    ).toEqual(new Set(['flagSettings', 'userSettings']))
  })

  test('a managed matcher that differs from the non-managed one keeps both (official 2.1.329)', async () => {
    const f = fixture()
    f.add('policySettings', 'PostToolUse', 'same-command')
    f.addHook('userSettings', 'PostToolUse', {
      type: 'command',
      command: 'same-command',
      timeout: 5,
    })
    f.addHook(
      'projectSettings',
      'PostToolUse',
      { type: 'command', command: 'same-command' },
      'Read',
    )
    const results = await collect(
      f.hooks.executePostToolHooks('Read', 'tool', {}, {}, f.context),
    )
    expect(f.calls.map((call) => call.command)).toEqual([
      'same-command',
      'same-command',
    ])
    expect(
      new Set(
        results
          .filter((result) => result.message)
          .map((result) => result.hookSource),
      ),
    ).toEqual(new Set(['policySettings', 'projectSettings']))
  })

  test('a managed matcher written with another key order is still the same matcher', async () => {
    const f = fixture()
    f.addHook('policySettings', 'PostToolUse', {
      type: 'command',
      command: 'same-command',
      timeout: 5,
    })
    f.addHook('userSettings', 'PostToolUse', {
      timeout: 5,
      command: 'same-command',
      type: 'command',
    })
    await collect(
      f.hooks.executePostToolHooks('Read', 'tool', {}, {}, f.context),
    )
    expect(f.calls.map((call) => call.command)).toEqual(['same-command'])
  })

  test('the non-managed pass skips a matcher the managed pass already runs', async () => {
    const f = fixture()
    f.add('policySettings', 'PreToolUse', 'same-command')
    f.add('userSettings', 'PreToolUse', 'same-command')
    f.add('userSettings', 'PreToolUse', 'user-only')
    await collect(pre(f, 'managed'))
    expect(f.calls.map((call) => call.command)).toEqual(['same-command'])
    await collect(pre(f, 'non-managed'))
    expect(f.calls.map((call) => call.command)).toEqual([
      'same-command',
      'user-only',
    ])
  })

  test('managed executes only policy settings, not user settings or SDK callbacks', async () => {
    const f = fixture()
    f.add('policySettings', 'PostToolUse', 'policy')
    f.add('userSettings', 'PostToolUse', 'user')
    let sdkCalls = 0
    f.registered.PostToolUse = [
      {
        matcher: '',
        hooks: [
          {
            type: 'callback',
            callback: async () => {
              sdkCalls++
              return {}
            },
          },
        ],
      },
    ]
    await collect(
      f.hooks.executePostToolHooks(
        'Read',
        'tool',
        {},
        {},
        f.context,
        undefined,
        undefined,
        undefined,
        'managed',
      ),
    )
    expect(f.calls.map((call) => call.command)).toEqual(['policy'])
    expect(sdkCalls).toBe(0)
  })
})

describe('onFailure', () => {
  test('block turns a command hook that exits 1 into a blocking error', async () => {
    const f = fixture()
    f.addHook('userSettings', 'PreToolUse', {
      type: 'command',
      command: 'guard',
      onFailure: 'block',
    })
    f.exits.set('guard', { code: 1, stderr: 'guard crashed' })
    const results = await collect(pre(f))
    const blocked = results.find((result) => result.blockingError)
    expect(blocked?.blockingError).toEqual({
      blockingError:
        '[guard]: failed; blocking because onFailure is "block"\nguard crashed',
      command: 'guard',
    })
  })

  test('default and continue keep letting a failed hook through', async () => {
    for (const onFailure of [undefined, 'continue'] as const) {
      const f = fixture()
      f.addHook('userSettings', 'PreToolUse', {
        type: 'command',
        command: 'guard',
        ...(onFailure && { onFailure }),
      })
      f.exits.set('guard', { code: 1, stderr: 'guard crashed' })
      const results = await collect(pre(f))
      expect(results.some((result) => result.blockingError)).toBe(false)
    }
  })

  test('block turns a timed-out command hook into a blocking error', async () => {
    const f = fixture()
    f.addHook('userSettings', 'PreToolUse', {
      type: 'command',
      command: 'slow',
      timeout: 0.05,
      onFailure: 'block',
    })
    f.commands.set('slow', () => new Promise(() => {}))
    const results = await collect(pre(f))
    expect(results.find((result) => result.blockingError)?.blockingError)
      .toEqual({
        blockingError: '[slow]: timed out; blocking because onFailure is "block"',
        command: 'slow',
      })
  })

  test('block is ignored on Stop, where blocking means continuing the turn', async () => {
    const f = fixture()
    f.addHook('userSettings', 'Stop', {
      type: 'command',
      command: 'stop-guard',
      onFailure: 'block',
    })
    f.exits.set('stop-guard', { code: 1 })
    const results = await collect(
      f.hooks.executeStopHooks(
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        f.context,
        [],
      ),
    )
    expect(results.some((result) => result.blockingError)).toBe(false)
  })

  test('block marks a failed hook outside the REPL as blocked', async () => {
    const f = fixture()
    f.addHook('userSettings', 'ConfigChange', {
      type: 'command',
      command: 'audit',
      onFailure: 'block',
    })
    f.exits.set('audit', { code: 3, stderr: 'audit down' })
    const [result] = await f.hooks.executeConfigChangeHooks('user_settings')
    expect(result).toMatchObject({
      succeeded: false,
      blocked: true,
      output: 'failed; blocking because onFailure is "block"\naudit down',
    })
  })
})

describe('hook_no_verdict notice (official 2.1.329)', () => {
  const noVerdict = (timedOut: boolean) => ({
    type: 'system',
    subtype: 'informational',
    content: `A hook ${timedOut ? "didn't answer in time" : 'gave no usable answer'}, so it didn't check this action.`,
    level: 'warning',
    tag: 'hook_no_verdict',
    hook_no_verdict: {
      hook_event: 'PreToolUse',
      tool_use_id: 'tool',
      timed_out: timedOut,
    },
  })

  test('a PreToolUse hook that times out is reported to SDK hosts', async () => {
    const f = fixture()
    f.addHook('userSettings', 'PreToolUse', {
      type: 'command',
      command: 'slow',
      timeout: 0.05,
    })
    f.commands.set('slow', () => new Promise(() => {}))
    await collect(pre(f))
    expect(f.sdkEvents).toEqual([noVerdict(true)])
  })

  test('a PreToolUse hook that could not run or was killed is reported', async () => {
    for (const code of [127, 126, 137, null]) {
      const f = fixture()
      f.add('userSettings', 'PreToolUse', `missing-${code}`)
      f.exits.set(`missing-${code}`, { code })
      await collect(pre(f))
      expect(f.sdkEvents).toEqual([noVerdict(false)])
    }
  })

  test('the same hook is reported once per session', async () => {
    const f = fixture()
    f.add('userSettings', 'PreToolUse', 'missing-twice')
    f.exits.set('missing-twice', { code: 127 })
    await collect(pre(f))
    await collect(pre(f))
    expect(f.sdkEvents).toEqual([noVerdict(false)])
  })

  test('a hook that ran and exited 1 is not reported', async () => {
    const f = fixture()
    f.add('userSettings', 'PreToolUse', 'exit-one')
    f.exits.set('exit-one', { code: 1, stderr: 'nope' })
    await collect(pre(f))
    expect(f.sdkEvents).toEqual([])
  })

  test('other events are not reported', async () => {
    const f = fixture()
    f.add('userSettings', 'PostToolUse', 'post-missing')
    f.exits.set('post-missing', { code: 127 })
    await collect(
      f.hooks.executePostToolHooks('Read', 'tool', {}, {}, f.context),
    )
    expect(f.sdkEvents).toEqual([])
  })
})

describe('SDK callback hooks that fail or time out', () => {
  const failure =
    'Hook callback cb1 failed: the SDK host replied with an error or an invalid answer.'
  const failing = (onFailure?: 'block'): HookCallback => ({
    type: 'callback',
    ...(onFailure && { onFailure }),
    callback: async () => {
      throw new Error(failure)
    },
  })
  // Like StructuredIO.sendRequest: rejects once the hook's signal aborts.
  const unanswered: HookCallback = {
    type: 'callback',
    timeout: 0.05,
    callback: (_input, _toolUseID, abort) =>
      new Promise((_resolve, reject) => {
        abort!.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        )
      }),
  }

  test('onFailure block turns a failed callback into a blocking error', async () => {
    const f = fixture()
    f.registered.PreToolUse = [{ matcher: '', hooks: [failing('block')] }]
    const results = await collect(pre(f))
    expect(results.find((result) => result.blockingError)?.blockingError)
      .toEqual({
        blockingError: `[callback]: failed; blocking because onFailure is "block"\n${failure}`,
        command: 'callback',
      })
  })

  test('onFailure block on a failed Stop callback is ignored', async () => {
    const f = fixture()
    f.registered.Stop = [{ matcher: '', hooks: [failing('block')] }]
    const results = await collect(
      f.hooks.executeStopHooks(
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        f.context,
        [],
      ),
    )
    expect(results.some((result) => result.blockingError)).toBe(false)
  })

  test('an unanswered PreToolUse callback rejects instead of counting as no opinion', async () => {
    const f = fixture()
    f.registered.PreToolUse = [{ matcher: '', hooks: [unanswered] }]
    await expect(collect(pre(f))).rejects.toMatchObject({ name: 'AbortError' })
  })

  test('an unanswered UserPromptSubmit callback blocks the prompt', async () => {
    const f = fixture()
    f.registered.UserPromptSubmit = [{ matcher: '', hooks: [unanswered] }]
    const results = await collect(
      f.hooks.executeUserPromptSubmitHooks('hello', 'default', f.context),
    )
    expect(results.find((result) => result.blockingError)?.blockingError)
      .toEqual({
        blockingError: 'UserPromptSubmit hook callback timed out after 50ms',
        command: 'callback',
      })
  })

  test('an unanswered PostToolUse callback still lets the turn go on', async () => {
    const f = fixture()
    f.registered.PostToolUse = [
      { matcher: '', hooks: [{ ...unanswered, onFailure: 'block' }] },
    ]
    const results = await collect(
      f.hooks.executePostToolHooks('Read', 'tool', {}, {}, f.context),
    )
    expect(results.some((result) => result.blockingError)).toBe(false)
  })
})

describe('asyncRewake command hooks', () => {
  const run = (f: ReturnType<typeof fixture>) => {
    f.addHook('userSettings', 'PostToolUse', {
      type: 'command',
      command: 'rewake',
      asyncRewake: true,
    })
    f.exits.set('rewake', { code: 2, stderr: 'REWAKE_MSG' })
    return collect(
      f.hooks.executePostToolHooks('Read', 'tool', {}, {}, f.context),
    )
  }

  test('a single-shot print session waits for the hook and reports its exit 2', async () => {
    const f = fixture()
    f.controls.interactive = false
    const results = await run(f)
    expect(results.find((result) => result.blockingError)?.blockingError)
      .toEqual({ blockingError: '[rewake]: REWAKE_MSG', command: 'rewake' })
  })

  test.each([
    ['an interactive session', true, false],
    ['a print session with streaming input', false, true],
  ] as const)('%s runs the hook in the background', async (_name, interactive, streamingInput) => {
    const f = fixture()
    f.controls.interactive = interactive
    f.controls.streamingInput = streamingInput
    const results = await run(f)
    expect(results.some((result) => result.blockingError)).toBe(false)
    expect(f.logs.some((log) => log.includes('backgrounding process'))).toBe(true)
  })

  test('an exit 2 in the background wakes the model with a "Stop hook feedback" notification', async () => {
    const f = fixture()
    await run(f)
    for (let i = 0; i < 50 && f.notifications.length === 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 5))
    expect(f.notifications).toEqual([
      {
        value:
          '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n' +
          '<system-reminder>\nStop hook blocking error from command "PostToolUse:Read": REWAKE_MSG\n</system-reminder>',
        mode: 'task-notification',
        priority: 'next',
        skipAttachments: true,
      },
    ])
  })
})

test('PreToolUse permissionDecision defer is accepted and outranks ask and allow, not deny', async () => {
  const decide = (permissionDecision: 'allow' | 'ask' | 'deny' | 'defer'): HookCallback => ({
    type: 'callback',
    callback: async () => ({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision },
    }),
  })
  const last = async (...decisions: Parameters<typeof decide>[0][]) => {
    const f = fixture()
    f.registered.PreToolUse = [{ matcher: '', hooks: decisions.map(decide) }]
    const results = await collect(pre(f))
    return results.findLast((result) => result.permissionBehavior)
      ?.permissionBehavior
  }
  expect(await last('defer')).toBe('defer')
  expect(await last('allow', 'defer', 'ask')).toBe('defer')
  expect(await last('defer', 'deny')).toBe('deny')
  expect(await last('deny', 'defer')).toBe('deny')
})

test('runs at most 12 prompt hooks of one event at a time without holding command hooks', async () => {
  const f = fixture()
  for (let i = 0; i < 15; i++)
    f.addHook('userSettings', 'Stop', { type: 'prompt', prompt: `check ${i}` })
  f.addHook('userSettings', 'Stop', { type: 'command', command: 'plain' })
  const gate = deferred<void>()
  f.model.gate = gate.promise
  const run = collect(
    f.hooks.executeStopHooks(
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      f.context,
      [],
    ),
  )
  for (let i = 0; i < 50 && f.model.active < 12; i++)
    await new Promise((resolve) => setTimeout(resolve, 5))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(f.model.active).toBe(f.hooks.PROMPT_AGENT_HOOK_CONCURRENCY)
  expect(f.calls.map((call) => call.command)).toEqual(['plain'])
  gate.resolve()
  await run
  expect(f.model.max).toBe(12)
  expect(f.model.active).toBe(0)
})

describe('PreCompact blocking', () => {
  test('exit code 2 blocks compaction with the hook stderr', async () => {
    const f = fixture()
    f.add('userSettings', 'PreCompact', 'no-compact')
    f.add('userSettings', 'PreCompact', 'instructions')
    f.exits.set('no-compact', { code: 2, stderr: 'not now' })
    f.commands.set('instructions', {})
    const result = await f.hooks.executePreCompactHooks({
      trigger: 'manual',
      customInstructions: null,
    })
    expect(result.blockedBy).toBe('[no-compact]: not now')
  })

  test('decision block blocks compaction and is not used as instructions', async () => {
    const f = fixture()
    f.add('userSettings', 'PreCompact', 'json-block')
    f.commands.set('json-block', { decision: 'block', reason: 'busy' })
    const result = await f.hooks.executePreCompactHooks({
      trigger: 'auto',
      customInstructions: null,
    })
    expect(result.blockedBy).toStartWith('[json-block]')
    expect(result.newCustomInstructions).toBeUndefined()
  })

  test('a successful hook does not block', async () => {
    const f = fixture()
    f.add('userSettings', 'PreCompact', 'fine')
    f.commands.set('fine', {})
    const result = await f.hooks.executePreCompactHooks({
      trigger: 'manual',
      customInstructions: null,
    })
    expect(result.blockedBy).toBeUndefined()
  })
})

test.each(['Stop', 'SubagentStop'] as const)(
  '%s hooks can return additionalContext without a blocking error',
  async (event) => {
    const f = fixture()
    f.add('userSettings', event, 'feedback')
    f.commands.set('feedback', {
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: 'also run the tests',
      },
    })
    const results = await collect(
      f.hooks.executeStopHooks(
        undefined,
        undefined,
        undefined,
        false,
        event === 'SubagentStop' ? ('agent-1' as never) : undefined,
        f.context,
        [],
      ),
    )
    expect(results.some((result) => result.blockingError)).toBe(false)
    expect(
      results.flatMap((result) => result.additionalContexts ?? []),
    ).toEqual(['also run the tests'])
  },
)

describe('model switch hooks', () => {
  const info = {
    fromModel: 'model-a',
    toModel: 'model-b',
    requestedModel: 'b',
    contextTokens: 1234,
    cache: {
      promptCacheWarm: true,
      cacheTtl: '1h' as const,
      estimatedCacheWriteUsd: 0.0123,
      pricing: 'catalog' as const,
    },
  }

  test('PreModelSwitch receives the switch and proceeds by default', async () => {
    const f = fixture()
    f.add('userSettings', 'PreModelSwitch', 'watch')
    f.commands.set('watch', {})
    const verdict = await f.hooks.executePreModelSwitchHooks(
      { ...info, source: 'command' },
      f.context,
    )
    expect(verdict).toEqual({
      decision: 'proceed',
      skipConfirm: false,
      messages: [],
    })
    expect(f.calls[0]?.input).toMatchObject({
      hook_event_name: 'PreModelSwitch',
      from_model: 'model-a',
      to_model: 'model-b',
      requested_model: 'b',
      source: 'command',
      context_tokens: 1234,
      prompt_cache_warm: true,
      cache_ttl: '1h',
      estimated_cache_write_usd: 0.0123,
      pricing: 'catalog',
    })
  })

  test.each([
    ['deny', { decision: 'block', reason: 'too expensive' }],
    ['ask', { decision: 'ask', reason: 'too expensive' }],
    ['allow', { decision: 'proceed', skipConfirm: true }],
  ] as const)('permissionDecision %s', async (permissionDecision, expected) => {
    const f = fixture()
    f.add('userSettings', 'PreModelSwitch', 'decide')
    f.commands.set('decide', {
      hookSpecificOutput: {
        hookEventName: 'PreModelSwitch',
        permissionDecision,
        permissionDecisionReason: 'too expensive',
      },
    })
    expect(
      await f.hooks.executePreModelSwitchHooks(
        { ...info, source: 'picker' },
        f.context,
      ),
    ).toEqual({ ...expected, messages: [] })
  })

  test('exit code 2 blocks the switch with stderr', async () => {
    const f = fixture()
    f.add('userSettings', 'PreModelSwitch', 'no-switch')
    f.exits.set('no-switch', { code: 2, stderr: 'stay on model-a' })
    expect(
      await f.hooks.executePreModelSwitchHooks({ ...info, source: 'sdk' }),
    ).toEqual({
      decision: 'block',
      reason: '[no-switch]: stay on model-a',
      messages: [],
    })
  })

  test('PreModelSwitch returns systemMessage and failure lines (official 2.1.329)', async () => {
    const f = fixture()
    f.add('userSettings', 'PreModelSwitch', 'note')
    f.add('userSettings', 'PreModelSwitch', 'broken')
    f.commands.set('note', { systemMessage: 'model-b costs more' })
    f.exits.set('broken', { code: 1, stderr: 'lookup failed\n' })
    const verdict = await f.hooks.executePreModelSwitchHooks(
      { ...info, source: 'command' },
      f.context,
    )
    expect(verdict).toMatchObject({ decision: 'proceed', skipConfirm: false })
    // Hooks run in parallel, so their messages come in finishing order.
    expect([...verdict.messages].sort()).toEqual([
      'PreModelSwitch hook PreModelSwitch:model-b failed: Failed with non-blocking status code: lookup failed',
      'model-b costs more',
    ])
  })

  test('PostModelSwitch returns additionalContext', async () => {
    const f = fixture()
    f.add('userSettings', 'PostModelSwitch', 'note')
    f.commands.set('note', {
      hookSpecificOutput: {
        hookEventName: 'PostModelSwitch',
        additionalContext: 'now on model-b',
      },
    })
    expect(
      await f.hooks.executePostModelSwitchHooks(
        { ...info, source: 'command' },
        f.context,
      ),
    ).toEqual(['now on model-b'])
    expect(f.calls[0]?.input.hook_event_name).toBe('PostModelSwitch')
  })
})

// Official 2.1.329 `boe`/`X5e`: an allowed terminalSequence reaches the terminal, anything else only the debug log.
test('a hook in a turn writes its terminalSequence to the terminal', async () => {
  const f = fixture()
  const written: string[] = []
  const unregister = f.terminal.registerHookTerminalWriter(data => written.push(data))
  try {
    f.add('userSettings', 'UserPromptSubmit', 'notify')
    f.add('userSettings', 'UserPromptSubmit', 'clipboard')
    f.commands.set('notify', { terminalSequence: '\x1b]777;notify;Claude;done\x1b\\\x07' })
    f.commands.set('clipboard', { terminalSequence: '\x1b]52;c;aGk=\x07' })
    await collect(f.hooks.executeUserPromptSubmitHooks('hello', 'default', f.context))
  } finally {
    unregister()
  }
  expect(written).toEqual(['\x1b]777;notify;Claude;done\x07\x07'])
  expect(f.logs).toContain('Hook UserPromptSubmit (UserPromptSubmit) returned a terminalSequence that was rejected by the allowlist (only OSC 0/1/2/9/99/777 and BEL are permitted, and OSC 9 bodies may not begin with a digit unless in the 9;4 progress form)')
})

test('a hook outside a turn writes its terminalSequence right away', async () => {
  const f = fixture()
  const written: string[] = []
  const unregister = f.terminal.registerHookTerminalWriter(data => written.push(data))
  try {
    f.addHook('userSettings', 'DirectoryAdded', { type: 'command', command: 'title' }, 'slash_command')
    f.addHook('userSettings', 'DirectoryAdded', { type: 'command', command: 'cwd' }, 'slash_command')
    f.commands.set('title', { terminalSequence: '\x1b]2;indexing\x07' })
    f.commands.set('cwd', { terminalSequence: '\x1b]7;file:///etc\x07' })
    await f.hooks.executeDirectoryAddedHooks('/work/extra', 'slash_command')
  } finally {
    unregister()
  }
  expect(written).toEqual(['\x1b]2;indexing\x07'])
  expect(f.logs.filter(log => log.includes('was rejected by the allowlist'))).toEqual([
    'Hook DirectoryAdded:slash_command returned a terminalSequence that was rejected by the allowlist (only OSC 0/1/2/9/99/777 and BEL are permitted, and OSC 9 bodies may not begin with a digit unless in the 9;4 progress form)',
  ])
})

test('DirectoryAdded hooks receive the directory and match on source', async () => {
  const f = fixture()
  f.addHook(
    'userSettings',
    'DirectoryAdded',
    { type: 'command', command: 'added' },
    'slash_command',
  )
  f.addHook(
    'userSettings',
    'DirectoryAdded',
    { type: 'command', command: 'sdk-only' },
    'register_repo_root',
  )
  f.commands.set('added', { systemMessage: 'indexed' })
  const results = await f.hooks.executeDirectoryAddedHooks(
    '/work/extra',
    'slash_command',
  )
  expect(f.calls.map((call) => call.command)).toEqual(['added'])
  expect(f.calls[0]?.input).toMatchObject({
    hook_event_name: 'DirectoryAdded',
    directory: '/work/extra',
    source: 'slash_command',
  })
  expect(results).toEqual([
    expect.objectContaining({ succeeded: true, systemMessage: 'indexed' }),
  ])
})

test('MessageDisplay hooks can replace the displayed text', async () => {
  const f = fixture()
  f.add('userSettings', 'MessageDisplay', 'redact')
  f.commands.set('redact', {
    hookSpecificOutput: {
      hookEventName: 'MessageDisplay',
      displayContent: 'hello [redacted]',
    },
  })
  const results = await collect(
    f.hooks.executeMessageDisplayHooks(
      {
        turnId: 'turn-1',
        messageId: 'message-1',
        index: 0,
        final: true,
        delta: 'hello secret',
      },
      f.context,
    ),
  )
  expect(f.calls[0]?.input).toMatchObject({
    hook_event_name: 'MessageDisplay',
    turn_id: 'turn-1',
    message_id: 'message-1',
    index: 0,
    final: true,
    delta: 'hello secret',
  })
  expect(results.find((result) => result.displayContent)?.displayContent).toBe(
    'hello [redacted]',
  )
})

test('model switch hooks match on to_model', async () => {
  const f = fixture()
  f.addHook(
    'userSettings',
    'PostModelSwitch',
    { type: 'command', command: 'other' },
    'model-z',
  )
  f.addHook(
    'userSettings',
    'PostModelSwitch',
    { type: 'command', command: 'mine' },
    'model-b',
  )
  await f.hooks.executePostModelSwitchHooks({
    fromModel: 'model-a',
    toModel: 'model-b',
    requestedModel: null,
    contextTokens: 0,
    cache: {
      promptCacheWarm: false,
      cacheTtl: '5m',
      estimatedCacheWriteUsd: 0,
      pricing: 'default',
    },
    source: 'sdk',
  })
  expect(f.calls.map((call) => call.command)).toEqual(['mine'])
})

test('SessionStart hooks can set the session title and ask to reload skills', async () => {
  const f = fixture()
  f.add('userSettings', 'SessionStart', 'setup')
  f.commands.set('setup', {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      sessionTitle: 'Release prep',
      reloadSkills: true,
    },
  })
  const results = await collect(f.hooks.executeSessionStartHooks('startup'))
  expect(results.find((result) => result.sessionTitle)?.sessionTitle).toBe(
    'Release prep',
  )
  expect(results.some((result) => result.reloadSkills)).toBe(true)
})

describe('effort and debug logging', () => {
  test('command hooks get the effort level as $CLAUDE_EFFORT and effort.level', async () => {
    const f = fixture()
    ;(f.state as { effortValue?: string }).effortValue = 'xhigh'
    f.add('userSettings', 'PreToolUse', 'effort')
    f.commands.set('effort', {})
    await collect(pre(f))
    expect(f.envs.get('effort')?.CLAUDE_EFFORT).toBe('xhigh')
    expect(f.calls[0]?.input.effort).toEqual({ level: 'xhigh' })
  })

  test('UserPromptSubmit carries no effort, like 2.1.311', async () => {
    const f = fixture()
    ;(f.state as { effortValue?: string }).effortValue = 'xhigh'
    f.add('userSettings', 'UserPromptSubmit', 'effort')
    f.commands.set('effort', {})
    await collect(
      f.hooks.executeUserPromptSubmitHooks('hello', 'default', f.context),
    )
    expect(f.envs.get('effort')?.CLAUDE_EFFORT).toBeUndefined()
    expect(f.calls[0]?.input.effort).toBeUndefined()
  })

  test('UserPromptSubmit carries the /rename title as session_title', async () => {
    const f = fixture()
    f.controls.sessionTitle = 'Release prep'
    f.add('userSettings', 'UserPromptSubmit', 'title')
    f.commands.set('title', {})
    await collect(
      f.hooks.executeUserPromptSubmitHooks('hello', 'default', f.context),
    )
    expect(f.calls[0]?.input.session_title).toBe('Release prep')
  })

  test('without an effort value the variable and field are absent', async () => {
    const f = fixture()
    f.add('userSettings', 'PreToolUse', 'effort')
    f.commands.set('effort', {})
    await collect(pre(f))
    expect(f.envs.get('effort')?.CLAUDE_EFFORT).toBeUndefined()
    expect(f.calls[0]?.input.effort).toBeUndefined()
  })

  test('--debug logs each command hook outcome and duration', async () => {
    const f = fixture()
    f.add('userSettings', 'PreToolUse', 'ok')
    f.add('userSettings', 'PreToolUse', 'broken')
    f.addHook('userSettings', 'PreToolUse', {
      type: 'command',
      command: 'slow',
      timeout: 0.05,
    })
    f.commands.set('ok', {})
    f.exits.set('broken', { code: 3 })
    f.commands.set('slow', () => new Promise(() => {}))
    await collect(pre(f))
    const finished = f.logs.filter((line) => /^Hooks: PreToolUse:Read \[/.test(line))
    expect(finished).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Hooks: PreToolUse:Read \[ok\] finished with status 0 \(\d+ms\)$/),
        expect.stringMatching(/^Hooks: PreToolUse:Read \[broken\] finished with status 3 \(\d+ms\)$/),
        expect.stringMatching(/^Hooks: PreToolUse:Read \[slow\] timed out after 50ms \(\d+ms\)$/),
      ]),
    )
  })
})

describe('a hook whose background child keeps stdio open', () => {
  test('finishes once the hook exits and the output goes quiet', async () => {
    const f = fixture()
    f.add('userSettings', 'PreToolUse', 'bg')
    f.lingering.set('bg', { stdout: 'started\n' })
    const results = await collect(pre(f))
    const attachments = results.map(
      (result) => (result.message as { attachment?: { type: string; stdout?: string } } | undefined)?.attachment,
    )
    expect(attachments).toContainEqual(
      expect.objectContaining({ type: 'hook_success', stdout: 'started\n' }),
    )
    expect(f.logs).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Hooks: PreToolUse:Read \[bg\] finished with status 0 \(\d+ms\)$/),
      ]),
    )
  })

  test('the hook timeout ends the wait while the child keeps writing', async () => {
    const f = fixture()
    f.addHook('userSettings', 'PreToolUse', {
      type: 'command',
      command: 'bg',
      timeout: 0.3,
    })
    f.lingering.set('bg', { stdout: 'started\n', drip: true })
    await collect(pre(f))
    expect(f.logs).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Hooks: PreToolUse:Read \[bg\] timed out after 300ms \(\d+ms\)$/),
      ]),
    )
  })
})

describe('hook stdout that looks like JSON (official 2.1.248)', () => {
  test.each([
    ['an unescaped object', '{"systemMessage": "C:\\path"}', true],
    ['JSON lines', '{"a": 1}\n{"b": 2}', false],
    ['plain text in braces', '{not json at all', false],
  ])('%s', async (_name, stdout, reported) => {
    const f = fixture()
    f.add('userSettings', 'PreToolUse', 'emit')
    f.commands.set('emit', stdout)
    const results = await collect(pre(f))
    const errors = results.flatMap((result) => {
      const attachment = (result.message as { attachment?: { type: string; stderr?: string } } | undefined)?.attachment
      return attachment?.type === 'hook_non_blocking_error' ? [attachment.stderr] : []
    })
    if (reported)
      expect(errors).toEqual([
        expect.stringContaining('Hook output looks like a JSON object but is not valid JSON'),
      ])
    else expect(errors).toEqual([])
  })
})

test('Stop and SubagentStop hooks list in-flight background work and session crons', async () => {
  const f = fixture()
  f.add('userSettings', 'Stop', 'stop')
  f.add('userSettings', 'SubagentStop', 'substop')
  f.commands.set('stop', {})
  f.commands.set('substop', {})
  ;(f.state as unknown as { tasks: Record<string, unknown> }).tasks = {
    b1: { id: 'b1', type: 'local_bash', status: 'running', description: 'x'.repeat(1003), command: 'sleep 9' },
    a1: { id: 'a1', type: 'local_agent', status: 'running', description: 'bg quick', agentType: 'general-purpose' },
    a2: { id: 'a2', type: 'local_agent', status: 'running', description: 'fg', agentType: 'worker', isBackgrounded: false },
    d1: { id: 'd1', type: 'local_bash', status: 'completed', description: 'done', command: 'true' },
  }
  f.crons.push({ id: 'c1', cron: '*/5 * * * *', prompt: 'check CI', recurring: true })
  f.crons.push({ id: 'c2', cron: '30 9 1 1 *', prompt: 'wake up' })
  await collect(
    f.hooks.executeStopHooks(undefined, undefined, undefined, false, undefined, f.context, []),
  )
  await collect(
    f.hooks.executeStopHooks(undefined, undefined, undefined, false, 'subagent' as ToolUseContext['agentId'], f.context, [], 'worker'),
  )
  const expected = {
    background_tasks: [
      { id: 'b1', type: 'shell', status: 'running', description: `${'x'.repeat(1000)}\u2026 [+3 chars]`, command: 'sleep 9' },
      { id: 'a1', type: 'subagent', status: 'running', description: 'bg quick', agent_type: 'general-purpose' },
    ],
    session_crons: [
      { id: 'c1', schedule: '*/5 * * * *', recurring: true, prompt: 'check CI' },
      { id: 'c2', schedule: '30 9 1 1 *', recurring: false, prompt: 'wake up' },
    ],
  }
  expect(f.calls.map(call => call.command)).toEqual(['stop', 'substop'])
  expect(f.calls[0]?.input).toMatchObject({ hook_event_name: 'Stop', ...expected })
  expect(f.calls[1]?.input).toMatchObject({ hook_event_name: 'SubagentStop', ...expected })
})

test('an Elicitation hook that cancels answers the server with empty content', async () => {
  const f = fixture()
  f.add('userSettings', 'Elicitation', 'cancel')
  f.commands.set('cancel', {
    hookSpecificOutput: { hookEventName: 'Elicitation', action: 'cancel' },
  })
  const { elicitationResponse } = await f.hooks.executeElicitationHooks({
    serverName: 'el',
    message: 'Pick a color',
    signal: new AbortController().signal,
  })
  expect(elicitationResponse).toEqual({ action: 'cancel', content: {} })
})

describe('official command hook fields holdsTools, rewakeMessage, rewakeSummary', () => {
  test('HookCommandSchema preserves holdsTools, rewakeMessage, and rewakeSummary', () => {
    const schema = HookCommandSchema()
    const parsedUserPrompt = schema.parse({
      type: 'command',
      command: 'python3 hook.py',
      holdsTools: true,
    })
    expect(parsedUserPrompt).toEqual({
      type: 'command',
      command: 'python3 hook.py',
      holdsTools: true,
    })

    const parsedRewake = schema.parse({
      type: 'command',
      command: 'python3 review.py',
      asyncRewake: true,
      rewakeMessage: 'Review findings:',
      rewakeSummary: 'Security review found issues',
    })
    expect(parsedRewake).toEqual({
      type: 'command',
      command: 'python3 review.py',
      asyncRewake: true,
      rewakeMessage: 'Review findings:',
      rewakeSummary: 'Security review found issues',
    })
  })

  test('asyncRewake uses custom rewakeSummary and rewakeMessage on exit code 2', async () => {
    const f = fixture()
    f.registered.PostToolUse = [
      {
        matcher: 'Bash',
        hooks: [
          {
            type: 'command',
            command: 'security-review',
            asyncRewake: true,
            rewakeMessage: 'Background security review feedback:',
            rewakeSummary: 'Security review </summary> found issues',
          },
        ],
      },
    ]
    f.exits.set('security-review', {
      code: 2,
      stderr: 'Avoid eval() on untrusted input',
    })

    await collect(
      f.hooks.executePostToolHooks(
        'Bash',
        'tool-rewake',
        {},
        {},
        f.context,
      ),
    )
    for (let i = 0; i < 50 && f.notifications.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    expect(f.notifications).toEqual([
      {
        value:
          '<task-notification>\n' +
          '<summary>Security review &lt;/summary> found issues</summary>\n' +
          '</task-notification>\n' +
          '<system-reminder>\n' +
          'Background security review feedback:\n' +
          'Avoid eval() on untrusted input\n' +
          '</system-reminder>',
        mode: 'task-notification',
        priority: 'next',
        skipAttachments: true,
      },
    ])
  })
})
