import { type ChildProcess, spawn } from 'child_process'
import { isInBundledMode } from '../../utils/bundledMode.js'
import {
  type CreateSSHSessionFn,
  type SSHReadyInfo,
  spawnSSHSessionBridge,
} from '../../web/sshSessionBridge.js'

export type SpawnSessionOptions = {
  sessionId: string
  cwd: string
  /** SSH host alias or `user@host` when running via `claude ssh` (#1780). */
  sshHost?: string
  sshConfigPath?: string
  onSSHReady?: (info: SSHReadyInfo) => void
  permissionMode?: string
  model?: string
  /** `--effort` (low, medium, high, xhigh, max). */
  effort?: string
  /** The context window it starts with; it can still change it (`apply_flag_settings`). */
  autoCompactWindow?: number | 'auto'
  /** Continue this existing transcript (its id becomes the session id). */
  resume?: boolean
  /** `plugin:<name>@<marketplace>` entries passed as `--channels`. */
  channels?: string[]
  /** `--system-prompt` / `--append-system-prompt` (a project's coordinator). */
  systemPrompt?: string
  appendSystemPrompt?: string
  /** Extra environment for the child, such as CLAUDE_CODE_COORDINATOR_MODE. */
  env?: Record<string, string>
  /**
   * `--settings` JSON of this session (claude web's session config). A process reads only the
   * first `--settings`, so it takes the place of the one in `sessionArgs`; the caller merges that in.
   */
  settings?: string
}

/** `args` without their `--settings` flag and value. */
export function withoutSettingsFlag(args: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--settings') i++
    else if (!arg.startsWith('--settings=')) out.push(arg)
  }
  return out
}

/**
 * Runs each session as a local `claude -p` stream-json child of this same
 * binary, with the full privileges of the user running `claude server`
 * (no sandbox — anyone holding the auth token gets that access).
 *
 * `--permission-prompt-tool stdio` makes the child emit `can_use_tool`
 * control requests on stdout and wait for the `control_response` on stdin,
 * which the server relays to and from the connected client.
 */
const DESKTOP_ENTRYPOINTS = new Set([
  'claude-desktop',
  'claude-desktop-3p',
  'local-agent',
  'local_agent',
  'desktop',
])

export function resolveDangerousBackendChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  options: {
    desktop?: boolean
    fileCheckpointing?: boolean
    emitSessionState?: boolean
    mcpAppsHost?: boolean
  } = {},
): NodeJS.ProcessEnv {
  const env = { ...baseEnv }
  const isDesktop =
    options.desktop === true ||
    env.CLAUDE_CODE_DESKTOP === '1' ||
    env.CLAUDE_CODE_DESKTOP === 'true' ||
    DESKTOP_ENTRYPOINTS.has(env.CLAUDE_CODE_ENTRYPOINT ?? '')
  // Let the child classify itself as a headless (sdk-cli) entrypoint.
  delete env.CLAUDE_CODE_ENTRYPOINT
  if (isDesktop) env.CLAUDE_CODE_DESKTOP = '1'
  if (options.fileCheckpointing) {
    env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING = '1'
  }
  if (options.emitSessionState) {
    env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1'
  }
  if (options.mcpAppsHost) {
    env.CLAUDE_CODE_MCP_APPS_HOST = '1'
  }
  return env
}

export class DangerousBackend {
  constructor(
    private options: {
      includePartialMessages?: boolean
      /** Let the client switch to bypassPermissions later (claude web). */
      allowBypassPermissions?: boolean
      /** Extra directories every session's tools may use (`--add-dir`). */
      addDirs?: string[]
      /** Echo queued prompts, such as teammate messages (`--replay-user-messages`). */
      replayUserMessages?: boolean
      /** Hook outcomes (`--include-hook-events`), for a hook that blocked or failed. */
      includeHookEvents?: boolean
      /** Keep file checkpoints so rewind_files can restore them, as the REPL does. */
      fileCheckpointing?: boolean
      /** Emit `system/session_state_changed`, so a page that attaches mid-turn knows a turn is running. */
      emitSessionState?: boolean
      /** The client renders MCP Apps, so the child offers MCP servers the UI extension. */
      mcpAppsHost?: boolean
      /** Host is Claude Desktop (`claude web --stdio`), where MCP subscriptions have no 30m cutoff. */
      desktop?: boolean
      /** More flags every session starts with (`claude web`'s plugin and settings flags). */
      sessionArgs?: string[]
      /** Optional override for `createSSHSession` (tests). */
      createSSHSessionFn?: CreateSSHSessionFn
    } = {},
  ) {}

  spawn({
    sessionId,
    cwd,
    sshHost,
    sshConfigPath,
    onSSHReady,
    permissionMode,
    model,
    effort,
    autoCompactWindow,
    resume,
    channels,
    systemPrompt,
    appendSystemPrompt,
    env: extraEnv,
    settings,
  }: SpawnSessionOptions): ChildProcess {
    if (sshHost) {
      return spawnSSHSessionBridge({
        sshHost,
        ...(sshConfigPath ? { sshConfigPath } : {}),
        sessionId,
        ...(cwd ? { cwd } : {}),
        localVersion: MACRO.VERSION,
        permissionMode,
        model,
        effort,
        autoCompactWindow,
        resume,
        channels,
        systemPrompt,
        appendSystemPrompt,
        includePartialMessages: this.options.includePartialMessages,
        includeHookEvents: this.options.includeHookEvents,
        fileCheckpointing: this.options.fileCheckpointing,
        emitSessionState: this.options.emitSessionState,
        mcpAppsHost: this.options.mcpAppsHost,
        desktop: this.options.desktop,
        sessionArgs: this.options.sessionArgs,
        extraEnv,
        createSessionFn: this.options.createSSHSessionFn,
        onReady: onSSHReady,
      })
    }
    const [command, ...entry] = isInBundledMode()
      ? [process.execPath]
      : [process.execPath, process.argv[1]!]
    const env = resolveDangerousBackendChildEnv(
      { ...process.env, ...extraEnv },
      this.options,
    )
    const child = spawn(
      command,
      [
        ...entry,
        '-p',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--permission-prompt-tool',
        'stdio',
        resume ? '--resume' : '--session-id',
        sessionId,
        ...(permissionMode ? ['--permission-mode', permissionMode] : []),
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--effort', effort] : []),
        ...(channels?.length ? ['--channels', ...channels] : []),
        ...(systemPrompt ? ['--system-prompt', systemPrompt] : []),
        ...(appendSystemPrompt ? ['--append-system-prompt', appendSystemPrompt] : []),
        ...(this.options.includePartialMessages
          ? ['--include-partial-messages']
          : []),
        ...(this.options.allowBypassPermissions
          ? ['--allow-dangerously-skip-permissions']
          : []),
        ...(this.options.addDirs ?? []).flatMap(dir => ['--add-dir', dir]),
        ...(this.options.replayUserMessages ? ['--replay-user-messages'] : []),
        ...(this.options.includeHookEvents ? ['--include-hook-events'] : []),
        ...(settings
          ? [...withoutSettingsFlag(this.options.sessionArgs ?? []), '--settings', settings]
          : (this.options.sessionArgs ?? [])),
      ],
      { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] },
    )
    // No flag sets it, and CLAUDE_CODE_AUTO_COMPACT_WINDOW would win over later changes: the first line on stdin
    // applies it. The page ignores the response, whose id is not one of its own.
    if (autoCompactWindow) {
      child.stdin?.write(
        JSON.stringify({
          type: 'control_request',
          request_id: 'server-context-window',
          request: { subtype: 'apply_flag_settings', settings: { autoCompactWindow } },
        }) + '\n',
      )
    }
    return child
  }
}
