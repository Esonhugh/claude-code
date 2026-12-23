import { modNotifyFrame, modSessionInfo, modSessionMachine, modProcessHookEnv, validateNotifyKey, validateNotifySchedule } from './hostInfo329.js'
import { resolve } from 'node:path'
import { modTelemetryArgs, modTelemetryCoreResult, modTelemetryResult, validateModTelemetryResult } from './telemetry.js'
import type { ModCommandRequest } from './commandRunQueue.js'
import { createModUiAskRequest } from './uiAsk.js'
import { validatePromptMentionResult } from './promptMention.js'
import { createKeptStateNoticeInput, extractKeptStateFromMessages, modSessionAppendArgs, modSessionAppendNote, restoreSessionAppendInput, validateSessionAppendInput, validateSessionAppendResult, type SessionAppendMessage } from './sessionAppend.js'
import { modSessionSendArgs, resolveModSessionSendAddress, sessionSendToolResult, validateSessionSendResult } from './sessionSend.js'
import { unlistedModMcpServer, type ModMcpConnectResult } from './mcpConnect.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { createModToolNotices, type ModToolNotices } from './uiNotice.js'
import {createModTheme,validateBackdropTree,validateTheme} from './theme.js'
import {createModPlacedRows} from './placedRows.js'
import { officialCoreCalls } from './coreCalls.js'
import { createModRemoteFocus } from './remoteUiFocus.js'
import { createModRemotePrompt } from './remoteUiPrompt.js'
import { runModPromptEdit } from './promptEdit.js'
import { restorePromptAutocompleteInput, validatePromptAutocompleteInput, validatePromptAutocompleteResult } from './promptAutocomplete.js'
import { modClientDataProblem } from './remoteUiClient.js'
import { matchesModMatcher as matchesRenderMatcher, type ModMatcher } from './matcher.js'
import { combineModModelSignals } from './modelAbort.js'
import { isTerminalTaskStatus } from '../../taskStatus.js'
import { setTimeout as delay } from 'node:timers/promises'
import {getFeatureValue_CACHED_MAY_BE_STALE} from '../analytics/growthbook.js'
import { randomUUID } from 'node:crypto'
import { isEffortLevel } from '../../utils/effort.js'
import { createModTurnRegistry, type ModRegisteredTurn, type ModTurnEnd } from './turnRegistry.js'
import { createModTurnCompletion } from './turnAdapter.js'
import {sanitizePromptFillInput} from './promptFillUnicode.js'
import type { ModUiSelection } from './uiSelection.js'
import type { SDKUIAnswer } from '../../entrypoints/sdk/modsControlTypes.js'
import {validateModModelCompleteInput} from './modelTextBlocks.js'
import {validateModUiCopyArgs, type ModUiCopyArgs, type ModUiCopyResult} from './uiCopy.js'
import { validatePromptDecorations, validatePromptEditInput, validatePromptEditResult } from './promptEdit.js'
import type { ModContinuation, ModStreamNext } from './types.js'
import { appendModCallerChain, copyModCallerChain, type ModCallerChain } from './callerChain.js'
import type { CacheSafeParams } from '../../utils/forkedAgent.js'
import type { ModModelCompleteResult, ModModelForkRequest, ModModelForkResult, ModModelUsage, PromptComposeInput, PromptComposeResult } from './types.js'
import { createModAgents, listModAgents, restoreModAgentSpawnInput, validateModAgentSpawnInput } from './agents.js'
import type { AppState } from '../../state/AppState.js'
import { validateTurnStepInput, validateTurnStepChunk, validateTurnStepResult } from './turnStep.js'
import { engineEventNouns } from './loader.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual } from 'node:util'
import { isProxy } from 'node:util/types'
import { createModRemoteScroll } from './remoteUiScroll.js'
import { createModUiRealm } from './uiRealm.js'
import type { Tool } from '../../Tool.js'
import type { ExitReason } from '../../entrypoints/agentSdkTypes.js'
import { createToolCatalogForContext, type ModToolDescription, type ToolCatalog } from './toolCatalog.js'
import { createModToolHost, MOD_AGENT_CALL_CUT } from './toolHost.js'
import { hasPermissionsToUseTool } from '../../utils/permissions/permissions.js'
import { createCombinedAbortSignal } from '../../utils/combinedAbortSignal.js'
import { removeInputDiscardedByStop } from '../../utils/messageQueueManager.js'
import { createModMutableResultBridge, createModClockBridge, createModStreamBridge, createModEnvironmentHost, createModStateBridge, createModStoreBridge, createModModelBridge, createModHttpStreamBridge, createModWaitUntilBridge, createModUiBridge, createModUiCoreTable, createModInterfaceBridge, createModSignalOptionBridge, createModWasmBridge, isModRemoteStreamFunction, withModCustomCallSignal, type ModEnvironment } from './environment.js'
import { modWasmBase64Problem, readModWasmFile } from './wasm.js'
import type { ModWorkerFault } from './protocol.js'
import { createModClients, copyModClientData, findModClient } from './client.js'
import { createModUi, MOD_RENDER_COMPONENTS, type ModRenderComponent, type ModRenderSurface, type ModUiOwner, type ModUiOpenArgs, type ModUiOrigin, type ModUiPresentation } from './ui.js'
import {
  createModVcsHost,
  MAX_SESSION_REDACT_LENGTH,
  redactModCredentials,
  sanitizeVcsPath,
  stripVcsRemoteCredentials,
  validateUiKeyRewrite,
  validateUiTipCandidatesRewrite,
  validateUiTipResult,
  validateVcsDiffResult,
  validateVcsIsolateResult,
  validateVcsListResult,
  validateVcsReleaseResult,
  validateVcsStatusResult,
  validateVcsWorkingCopy,
  type VcsWorkingCopy,
} from './vcs.js'
import { buildModClientBundle } from './clientBundle.js'
import { getNativeModDeclaration } from './native.js'
import { getShippedBuiltinModDeclaration, isCanonicalDiffMod } from '../../plugins/builtinPlugins.js'
import { loadModDeclarationCached } from '../../plugins/builtinMods.js'
import {getOfficialShippedPaneRequests,updateOfficialShippedPaneRequest} from '../../plugins/builtinShippedMods.js'
import builtinDiff from '../../commands/diff/index.js'
import { matchesModEventPattern, matchesModMatcher, matchesModMatcherKeys } from './matcher.js'
import { createModHostOperations, decodeModFsBase64, ModProcessTimeoutError, ModProcessTerminationError, validateModProcessSpawnRequest, type ModHttpServices } from './hostOperations.js'
import { createModCommands, type ModCommandSpec } from './commands.js'
import { createModTools, type ModToolSpec } from './tools.js'
import { describeModCommand, runModCommand, type CommandPresentation } from './commandAdapter.js'
import { getCommandName, type Command } from '../../types/command.js'
import { validateModRenderTree } from '../../components/ModsPane.js'
import { createModHookStream, dispatchModEvent, dispatchModStream, getModCapabilitySignal, pauseModBudget } from './dispatch.js'
import { createModProcessStream } from './protocol.js'
import { reconcilePromptContext, validatePromptContext, type PromptContext } from './promptContext.js'
import { validateModSessionUsageArgs, validateModSessionUsage, type ModUsageReader } from './sessionUsage.js'
import { createModSessionMeasure } from './sessionMeasure.js'
import type { Message } from '../../types/message.js'
import { rangedApiPage, readModSessionPage, projectModApiMessages, projectModSessionMessages, validateModSessionMessagesArgs, type ModApiMessage, type ModSessionMessage } from './sessionMessages.js'
import { validateModCompactInput, validateModCompactResult } from './compactAdapter.js'
import { validateSessionReceiveResult } from './receiveAdapter.js'
import { logForDebugging } from '../../utils/debug.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import type { ModSessionIdentity } from './sessionIdentity.js'
import { getMaxSubagentDepth } from '../../tools/AgentTool/subagentDepth.js'
import { getMaxConcurrentSubagents } from '../../utils/subagentConcurrency.js'
import { createModConfig, type ModConfigRowProvider, type ModConfigValue } from './config.js'
import { createModState, type ModEngineStateKey, type ModKeptStateEntry } from './state.js'
import { createModToasts } from './toast.js'
import { ensureModDeclarations, type ModTypeDependency } from './declarations.js'
import { createModModelFork, createModModelClassify, validateModModelClassifyInput, createModModelComplete, type ModModelCompleteRequest } from './modelAdapter.js'
import { getSmallFastModel } from '../../utils/model/model.js'
import { findCanonicalGitRootFresh, getOriginRemoteUrlFresh } from '../../utils/git.js'
import {
  applyPromptFill,
  emptyPromptBox,
  validatePromptBox,
  validatePromptFillInput,
  validatePromptPaint,
  type ModPromptHost,
  type PromptAttachment,
  type PromptFillInput,
  type PromptFillResult,
  type PromptSubmitResult,
} from './promptAdapter.js'
import type { ModDeclaration, ModDispatchHook, ModInput, ModNext, ModOrigin, ModTier, ModHookStream } from './types.js'

export type ModPluginInput = {
  /** Trusted host metadata; never serialized into the module declaration. */
  mcpPlugin?: LoadedPlugin
  name: string
  storageId: string
  version?: string
  /** Set only by a trusted host registration, not by plugin.json or tier. */
  isNative?: boolean
  pluginRoot: string
  entrypoints: string[]
  /** Why the host could not read this plugin's declaration; the version already loaded stays. */
  loadError?: string
  /** The plugin directory is gone for now; the version already loaded stays without being read again. */
  keepLoaded?: boolean
  /** Host-only author project dependencies; not sent to the hook Worker. */
  authorTypeDependencies?: readonly ModTypeDependency[]
  options?: ModInput
  fingerprintOptions?: ModInput
  tier?: ModTier
  /** Test-only pre-loaded declaration reused across cases in one test file. */
  declaration?: ModDeclaration
}
export type ModBinding = {
  cwd: string
  surface: ModRenderSurface | null
  isInteractive: boolean
  sessionId: string
}
export type ModRequestServices = {
  commandRun?(request:ModCommandRequest):Promise<import('./commandAdapter.js').CommandRunResult>
  agentSpawn?(
    input: ModInput,
    snapshot: ModSnapshot,
    signal: AbortSignal,
    spawnedBy?: string,
    leftRunning?: (agentId: string) => void,
  ): Promise<{ model: string; agentId?: string; teammateId?: string } | { deny: string }>
  tools?(): readonly Tool[]
  toolHost?(): {
    tools?(): readonly Tool[]
    /** False when `$.agent.call` naming `agentId` belongs to another agent's host. */
    serves?(agentId: string | undefined): boolean
    spawn?(input: ModInput, snapshot: ModSnapshot, signal: AbortSignal, spawnedBy?: string, leftRunning?: (agentId: string) => void): Promise<{ model: string; agentId?: string; teammateId?: string } | { deny: string }>
    call(input: ModInput, snapshot: ModSnapshot, signal: AbortSignal, spawnedBy?: string, entry?: 'ui.ask' | 'agent.call', person?: boolean, ownLifetime?: boolean): Promise<unknown>
    check(input: ModInput, signal: AbortSignal, author?: string): Promise<{ decision: 'allow' | 'ask' | 'deny'; reason?: string; rule?: string; hook?: string }>
  }
  toolCatalog?(): ToolCatalog
  composePrompt?(input: Partial<PromptComposeInput>, snapshot: ModSnapshot, signal: AbortSignal): Promise<PromptComposeResult>
  captureUsage?(): ModUsageReader
  modelFork?(request: ModModelForkRequest, signal?: AbortSignal, onUsage?: (usage: ModModelUsage) => void): Promise<ModModelForkResult>
  modelComplete?(request: ModModelCompleteRequest, signal?: AbortSignal): Promise<ModModelCompleteResult>
  modelStream?(request: ModModelCompleteRequest, signal?: AbortSignal): AsyncGenerator<{ text: string }, ModModelCompleteResult>
  mcpConnect?(plugin: LoadedPlugin | undefined, server: string, signal: AbortSignal): Promise<ModMcpConnectResult>
  mcpRelease?(source: string): Promise<void>
  mcpCall?(server: string, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>
  submitPrompt?(input: {
    text: string
    attachments?: readonly PromptAttachment[]
    origin: { kind: 'plugin'; name: string; asUser?: true }
    callerChain: ModCallerChain
    signal: AbortSignal
  }): Promise<PromptSubmitResult>
}
export type ModHostServices = ModRequestServices & ModHttpServices & {
  messages?(): readonly unknown[]
  rawMessages?(): readonly Message[]
  agentMessages?(agentId:string,sessionId:string): Promise<readonly Message[] | undefined>
  tasks?(): AppState['tasks']
  agentNames?(): AppState['agentNameRegistry']
  viewingAgentTaskId?(): string | undefined
  configRows?(): readonly ModConfigRowProvider[] | Promise<readonly ModConfigRowProvider[]>
  pluginOrigin?(storageId: string): ModOrigin | undefined
  cwd?(): string
  root?(): string
  isTrusted?(): boolean
  sessionLoad?(input: { id?: string; messages?: readonly unknown[] }, signal?: AbortSignal): Promise<{ id: string } | { skip: string }>
  model?(): string
  turns?(): number
  commands?(): readonly Command[]
  builtinCommands?(): readonly Command[]
  presentation?(): CommandPresentation
  uiPresentation?(): ModUiPresentation
  uiSelection?(): ModUiSelection | undefined | Promise<ModUiSelection | undefined>
  uiCopy?(input: ModUiCopyArgs & {surface: ModRenderSurface}, plugin: string, signal: AbortSignal): Promise<ModUiCopyResult>
  uiLog?(plugin: string, text: string, to: 'transcript' | 'debug'): void
  /** Shows a Mod diagnostic where the person reads the session (the interactive transcript). */
  uiDiagnostic?(plugin: string, text: string): void
  /** Keeps a plugin's own row (door `note`) in the main conversation. */
  appendMessage?(row: { message: SessionAppendMessage; uuid: string }): void | Promise<void>
  /** Runs queued input while the host is idle; QueryEngine calls it for input it queued after its turn ended. */
  wake?(): void | Promise<void>
  uiStatus?(plugin: string, text: string | undefined): void
  uiToast?(plugin: string, text: string, timeoutMs: number): void
  /** Sends a native notification through the person's channel; resolves the channel's method word. */
  uiNotify?(notification: { message: string; title: string; notificationType: 'plugin_notification' }, frame?: ReturnType<typeof modNotifyFrame>): Promise<string>
  uiCancelNotify?(notification: {plugin:string;source:string;key?:string}): boolean
  /** Answers $.session.identity() for a mod managed settings enable and load in place; undefined for any other. */
  sessionIdentity?(storageId: string): ModSessionIdentity | undefined
  prompt?(): ModPromptHost | undefined
}
export type ModDiagnostic = {
  plugin: string; stage: string; message: string; workerFault?: ModWorkerFault; storageId?: string
  /** Set for a failed hook: how it failed, as official 2.1.329 words it after "<event> hook skipped: ". */
  hook?: { kind: string; why: string }
}
export type ModDispatchOptions = {
  /** Host-pinned caller identity, never read from the event's input. */
  origin?: ModOrigin
  signal?: AbortSignal
  caller?: { plugin: string; registrationId: number }
  /** Host-owned history across deferred queues, separate from public input. */
  callerChain?: ModCallerChain
  /** Host-only matching origins for non-stream dispatch. */
  onHooks?: (hooks: readonly ModOrigin[]) => void
  validateResult?: (value: unknown, nextResults: readonly unknown[]) => void
  validateInput?: (input: ModInput, received: ModInput) => void
  restoreInput?: (input: ModInput, received: ModInput) => ModInput
  restoreResult?: (result: unknown, previous: unknown, called: boolean) => unknown
  reportDirectCoreFailure?: boolean
}
export type ModPromptContext = { result: Promise<PromptContext>; signal: AbortSignal }
export type ModPromptSection = { result: Promise<{text:string | null}>; signal: AbortSignal }
export type ModSnapshot = {
  readonly agentReportWarnings?: Map<string, string>
  readonly toolNotices?: ModToolNotices
  readonly toolOffers?: WeakMap<Tool, Map<string | undefined, Promise<boolean>>>
  readonly uiOffers?: Map<string, Promise<{ isShown: boolean }>>
  readonly toolDescriptions?: WeakMap<Tool, Map<string, Promise<ModToolDescription>>>
  readonly promptSections?: Map<string, ModPromptSection>
  readonly promptAttachments?: Map<string, ModPromptSection>
  readonly promptContexts?: Map<string | undefined, ModPromptContext>
  readonly promptContextBoundaries?: Map<string | undefined, string>
  pluginOrigin?(storageId: string): ModOrigin | undefined
  toolOrigin?(tool: Tool): ModOrigin | undefined
  commandRunHooks?(command: string, origin?: ModOrigin): readonly ModOrigin[]
  dispatch(event: string, input: ModInput, core: (input: ModInput, signal?: AbortSignal) => Promise<unknown>, options?: ModDispatchOptions): Promise<unknown>
  stream?(event: string, input: ModInput, core: (input: ModInput, signal?: AbortSignal) => AsyncGenerator<unknown, unknown>, options?: ModDispatchOptions): ModHookStream
  /** `known` prefilters on matcher keys the caller already knows (tool.check passes tool and agentId). */
  hasHooks(event: string, known?: Record<string, unknown>): boolean
  release(): void
}
type Nouns = Record<string, Record<string, (...args: unknown[]) => unknown>>
type InterfaceState = {
  owners: Map<string, string>
  withheld: Map<string, Set<string>>
  carried?: Map<string, Set<string>>
  endedBy?: string
}
type CapabilityLease = { entries: number; building?: boolean }
type Activation = {
  builtinInput?: ModPluginInput
  declaration: ModDeclaration
  environment: ModEnvironment
  state: 'candidate' | 'active' | 'retiring' | 'disposed'
  references: number
  started: boolean
  waits: Map<number, { kind: string; timer: ReturnType<typeof setTimeout>; reject(error: Error): void }>
  methods: WeakMap<object, (...args: unknown[]) => unknown>
  engine?: Record<string, unknown>
  engineScope?: { snapshot: readonly Activation[]; table: Nouns }
  controller: AbortController
  processControllers: Set<AbortController>
  operations: ReturnType<typeof createModHostOperations>
  uiPublished?: boolean
  uiStatus?: { text: string | undefined }
  uiLogs?: { text: string; to: 'transcript' | 'debug' }[]
  notifiedClient?: boolean
  painted?: boolean
  suggestionOwner: string
  suggestionEligible: boolean
  uiRelease?: Promise<void>
  dispose?: Promise<void>
}
// A failed fold is retried when its actual declaration or surrounding set changes.
type FailedBuildStep = { declaration: ModDeclaration; order: readonly string[] }
function sameModDeclaration(previous: ModDeclaration, current: ModDeclaration): boolean {
  if (current.modules.some(module => /\bimport\s*\(/.test(module.source))) return false
  // Fingerprint is a local cache hint, not part of the author's actual arguments.
  return isDeepStrictEqual({ ...previous, fingerprint: undefined }, { ...current, fingerprint: undefined })
}

type DrawingLease = {
  instance: string
  owner: ModUiOwner
  snapshot: readonly Activation[]
  table: Nouns
  participants: Set<Activation>
}
export type ModRemoteClientInput = {
  surface: Exclude<ModRenderSurface, 'terminal'>
  clientId: string
  viewport?: { columns: number; rows: number; isFullscreen?: boolean }
  answers?: readonly SDKUIAnswer[]
  draws?: readonly string[]
}
type AttachedClient = {
  surface: ModRenderSurface
  clientId: string
  viewport?: { columns: number; rows: number; isFullscreen?: boolean }
  references: number
  transport: boolean
  answers?: ModRemoteClientInput['answers']
  draws?: ModRemoteClientInput['draws']
}
const registrationDisposeCapture = new AsyncLocalStorage<((dispose: () => void) => void) | undefined>()
const customStreamMethods = new WeakSet<(...args: unknown[]) => unknown>()

class TrackedToolOfferWeakMap extends WeakMap<Tool, Map<string | undefined, Promise<boolean>>> {
  private readonly maps = new Set<Map<string | undefined, Promise<boolean>>>()
  override set(key: Tool, value: Map<string | undefined, Promise<boolean>>): this {
    this.maps.add(value)
    return super.set(key, value)
  }
  invalidateAgent(agentId: string | undefined): void {
    for (const map of this.maps) map.delete(agentId)
  }
}

const tierOrder: ModTier[] = ['prepend', 'user', 'append', 'builtin', 'core']
// Identity-only entries; all calls, including beneath, use engineFor's bridge.
// Official 2.1.352 keeps $ in this noun order; a noun it doesn't list follows, in the order it was added.
const officialNounOrder = ['plugin', 'ui', 'theme', 'model', 'audio', 'mcp', 'session', 'prompt', 'turn', 'tool', 'command', 'config', 'telemetry', 'agent', 'fs', 'store', 'state', 'clock', 'http', 'process', 'settings', 'env', 'vcs', 'wasm']
const nounRank = (noun: string) => { const index = officialNounOrder.indexOf(noun); return index === -1 ? officialNounOrder.length : index }
const inOfficialNounOrder = <T>(entries: [string, T][]) => entries.sort(([left], [right]) => nounRank(left) - nounRank(right))
const clockIdentity = () => { throw new Error('Clock calls must use the environment bridge') }
const coreClock = Object.freeze({
  now: clockIdentity, sleep: clockIdentity, after: clockIdentity, every: clockIdentity,
})

// Core noun identity is stable; the caller's activation selects its store and lifetime.
const hostIdentity = () => { throw new Error('Host calls must use the environment bridge') }
/** Finished subagents whose tools `$.agent.call` can still reach. */
const MAX_RESTING_AGENT_TOOL_HOSTS = 100
const invalidatableEvents = ['ui.render', 'prompt.section', 'prompt.context', 'prompt.attachment', 'tool.describe', 'tool.list', 'tool.offer', 'command.describe', 'config.describe', 'ui.offer']
const invalidationError = 'ui.invalidate takes "ui.render", "prompt.section", "prompt.context", "prompt.attachment", "tool.describe", "tool.list", "tool.offer", "command.describe", "config.describe" or "ui.offer"'
const coreHost: Nouns = {
  telemetry: { log: hostIdentity, mark: hostIdentity },
  plugin: { name: hostIdentity, root: hostIdentity },
  fs: { read: hostIdentity, write: hostIdentity, remove: hostIdentity, rename: hostIdentity, copy: hostIdentity, list: hostIdentity, exists: hostIdentity, stat: hostIdentity, ancestors: hostIdentity },
  process: { hookEnv: hostIdentity, run: hostIdentity, spawn: hostIdentity, open: hostIdentity, send: hostIdentity, end: hostIdentity, read: hostIdentity, signal: hostIdentity, close: hostIdentity },
  settings: { read: hostIdentity },
  env: { get: hostIdentity, set: hostIdentity },
  store: { get: hostIdentity, set: hostIdentity, delete: hostIdentity, keys: hostIdentity },
  state: { get: hostIdentity, set: hostIdentity },
  session: { info: hostIdentity, machine: hostIdentity, load: hostIdentity, compact: hostIdentity, send: hostIdentity, append: hostIdentity, redact: hostIdentity, waitUntil: hostIdentity, identity: hostIdentity, cwd: hostIdentity, root: hostIdentity, model: hostIdentity, turns: hostIdentity, id: hostIdentity, repo: hostIdentity, surface: hostIdentity, surfaces: hostIdentity, messages: hostIdentity, usage: hostIdentity, version: hostIdentity, authorize: hostIdentity },
  http: { fetch: hostIdentity, stream: hostIdentity },
  agent: { call: hostIdentity, spawn: hostIdentity, register: hostIdentity, list: hostIdentity, limits: hostIdentity },
  command: { run: hostIdentity, register: hostIdentity, list: hostIdentity },
  config: { list: hostIdentity, set: hostIdentity },
  theme: {set:hostIdentity,clear:hostIdentity},
  model: { complete: hostIdentity, stream: hostIdentity, classify: hostIdentity, fork: hostIdentity },
  prompt: { paint: hostIdentity, compose: hostIdentity, read: hostIdentity, fill: hostIdentity, submit: hostIdentity, suggest: hostIdentity },
  mcp: { connect: hostIdentity, call: hostIdentity },
  turn: { step: hostIdentity, abort: hostIdentity },
  tool: { list: hostIdentity, check: hostIdentity, call: hostIdentity, register: hostIdentity },
  vcs: { detect: hostIdentity, diff: hostIdentity, isolate: hostIdentity, list: hostIdentity, status: hostIdentity, release: hostIdentity },
  wasm: { compile: hostIdentity },
  ui: { ask: hostIdentity, notice: hostIdentity, open: hostIdentity, close: hostIdentity, panes: hostIdentity, place: hostIdentity, render: hostIdentity, blit: hostIdentity, scroll: hostIdentity, focus: hostIdentity, invalidate: hostIdentity, log: hostIdentity, status: hostIdentity, toast: hostIdentity, notify: hostIdentity, cancelNotify: hostIdentity, selection: hostIdentity, copy: hostIdentity, resolve: hostIdentity },
}

async function runCleanups(cleanups: (() => unknown)[]): Promise<void> {
  const errors: unknown[] = []
  for (const cleanup of cleanups) {
    try { await cleanup() } catch (error) { errors.push(error) }
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'Mods cleanup failed')
}

export function createModsRuntime({ onDiagnostic, services = {}, testing = false, promptEditBudgetMs = 50, hookBudgetMs, catchGraceMs }: {
  onDiagnostic?: (event: ModDiagnostic) => void
  services?: ModHostServices
  /** Mock host capabilities or throw at their terminal; retain runtime-owned state and drawing. */
  testing?: boolean
  /** Host-selected edit budget; production retains the official 50ms default. */
  promptEditBudgetMs?: number
  /** Optional test override; production retains the official 40_000ms default. */
  hookBudgetMs?: number
  /** Optional test override; production retains the official 15_000ms default. */
  catchGraceMs?: number
} = {}) {
  if (!Number.isFinite(promptEditBudgetMs) || promptEditBudgetMs <= 0) throw new TypeError('promptEditBudgetMs must be a positive finite number')
  const testTerminal = (event: string) => {
    const [noun, method] = event.split('.')
    return testing && noun !== 'state' && event !== 'session.waitUntil' && !(noun === 'ui' &&
      ['blit', 'scroll', 'focus', 'invalidate', 'resolve', 'render'].includes(method!)) &&
      (noun === 'clock' || Object.hasOwn(coreHost[noun!] ?? {}, method!))
  }
  const runningSpawns = new Map<string, number>()
  async function observeSpawn(agentId: string, plugin: string, owner?: Activation) {
    const started = Date.now()
    let taskId: string | undefined
    for (;;) {
      if (stopped) return
      const task = Object.values(services.tasks?.() ?? {}).find(task => task.type === 'local_agent' && task.agentId === agentId)
      if (task) {
        taskId = task.id
        if (isTerminalTaskStatus(task.status)) {
          logForDebugging(`[ModsAgent] spawn settled plugin=${plugin} agentId=${agentId} taskId=${taskId} status=${task.status}`)
          return
        }
      } else if (
        taskId !== undefined ||
        (owner !== undefined && owner.state === 'disposed') ||
        Date.now() - started >= 30_000
      ) {
        const reason = taskId !== undefined ? 'evicted' : owner?.state === 'disposed' ? 'owner-disposed' : 'registration-timeout'
        logForDebugging(`[ModsAgent] spawn observer ended plugin=${plugin} agentId=${agentId} taskId=${taskId ?? 'missing'} reason=${reason}`)
        return
      }
      // A launched child outlives its caller; only task settlement frees its slot.
      await delay(150, undefined, { ref: false })
    }
  }
  const hostHooks = new Set<ModDispatchHook>()
  let active: Activation[] = []
  let nouns: Nouns = {}
  let toolOfferCache = { value: new TrackedToolOfferWeakMap() }
  let uiOfferCache = new Map<string, Promise<{ isShown: boolean }>>()
  const lastHeardEngineValues = new Map<string, unknown>()
  let descriptionCache = { value: new WeakMap<Tool, Map<string, Promise<ModToolDescription>>>() }
  let sectionCache = new Map<string, ModPromptSection>()
  let attachmentCache = new Map<string, ModPromptSection>()
  let contextCache = new Map<string | undefined, ModPromptContext>()
  let contextBoundaries = new Map<string | undefined, string>()
  let descriptionOrigins = services.pluginOrigin
  let binding: ModBinding | undefined
  type Conversation = {
    messages?: () => readonly Message[]
    rows?: ModSessionMessage[]
    api?: ModApiMessage[]
    toolUseId?: string
    persistent?: boolean
  }
  const conversations = new Map<string, Conversation>()
  const excludedConversations = new Set<string>()

  function trackedAgents(): Map<string, string> {
    return new Map([...conversations].flatMap(([agentId, entry]) =>
      entry.toolUseId ? [[entry.toolUseId, agentId] as const] : [],
    ))
  }

  function trackConversation(input: {
    agentId: string
    sessionId: string
    messages: () => readonly Message[]
    toolUseId?: string
    workflow?: boolean
    parentAgentId?: string
    persistent?: boolean
  }): () => void {
    if (stopped || ending || !binding || binding.sessionId !== input.sessionId) return () => {}
    if (input.workflow || (input.parentAgentId !== undefined && excludedConversations.has(input.parentAgentId))) {
      excludedConversations.add(input.agentId)
      return () => {}
    }
    if (excludedConversations.has(input.agentId)) return () => {}
    // A teammate's outer producer includes all turns; a single query's copy does not.
    if (conversations.get(input.agentId)?.persistent && !input.persistent) return () => {}
    const entry: Conversation = {
      messages: input.messages,
      toolUseId: input.toolUseId,
      persistent: input.persistent,
    }
    conversations.set(input.agentId, entry)
    return () => {
      if (conversations.get(input.agentId) !== entry || !entry.messages) return
      try {
        const messages = entry.messages()
        entry.rows = projectModSessionMessages(messages, 4096, trackedAgents(), true)
        entry.api = projectModApiMessages(messages, [...(services.tools?.() ?? [])])
      } catch (error) {
        conversations.delete(input.agentId)
        diagnostic('engine', 'session.messages', error)
      } finally {
        entry.messages = undefined
        entry.persistent = false
      }
    }
  }
  let publicTurn: { turnId: string; abort?: () => void } | undefined
  const turns = createModTurnRegistry<ModRegisteredTurn>()
  let turnEpoch = Symbol('mods session turn epoch')
  let turnLifetime = new AbortController()
  // Turns whose turn.complete hooks are still running; a hook that queues input ends its turn early
  // and its completion settles later, with the input it queued (see settleTurns).
  const completingTurns = new Set<() => void>()
  const settlingTurns = new Set<Promise<unknown>>()
  function retireTurns(): void {
    turns.clear()
    publicTurn = undefined
    turnLifetime.abort(new Error('Mods turn session scope retired'))
    turnLifetime = new AbortController()
    turnEpoch = Symbol('mods session turn epoch')
  }
  const attachedClients = new Map<string, AttachedClient>()
  const clientTransitions = new Map<string, Promise<void>>()
  let stopped = false
  // Set by the person's Stop and cleared when they next send input; plugin input is refused meanwhile.
  let stoppedSinceInput = false
  // command.run rejects with the reason; prompt.submit settles { drop } with it (2.1.329).
  const refusalAfterStop = (plugin: string, op: string): string | undefined => {
    if (!stoppedSinceInput) return undefined
    const reason = 'the session was stopped and nobody has sent input since'
    logForDebugging(`[Mods] $.${op} (${plugin}): refused: ${reason}`)
    return reason
  }
  let queue = Promise.resolve()
  let declarations: ModPluginInput[] = []
  let recovering = false
  let recoveryRequested = false
  let currentRecovery: Promise<void> | undefined
  let workerError: Error | undefined
  const workerRecoveries = new WeakMap<Error, Promise<void>>()
  let hostEpoch = 0
  let activationId = 0
  let hostDead = false
  const activations = new Set<Activation>()
  const retired = new Set<Activation>()
  const interfaceStates = new WeakMap<Nouns, InterfaceState>()
  const capabilityContext = new AsyncLocalStorage<{ snapshot: readonly Activation[]; table: Nouns; active: boolean; callerChain?: ModCallerChain; callbackOwner?: string; hook?: { plugin: string; registrationId: number }; next?: ModContinuation }>()
  const invocationSignal = new AsyncLocalStorage<AbortSignal>()
  const turnStepCore = new AsyncLocalStorage<(input: ModInput, signal?: AbortSignal) => AsyncGenerator<unknown, unknown>>()
  const requestServices = new AsyncLocalStorage<ModRequestServices>()
  const vcsHost = createModVcsHost()
  const pendingWaitUntil = new Map<string, { owner: Activation; label?: string; settle: () => void; promise: Promise<void> }>()
  const finishedWaitIds = new Set<string>()
  function releaseWaitUntil(owner: Activation): void {
    for (const [key, entry] of [...pendingWaitUntil]) {
      if (entry.owner === owner) {
        pendingWaitUntil.delete(key)
        entry.settle()
      }
    }
    const prefix = `${owner.suggestionOwner}:`
    for (const key of [...finishedWaitIds]) {
      if (key.startsWith(prefix)) finishedWaitIds.delete(key)
    }
  }
  async function drainWaitUntil(timeoutMs = 30_000): Promise<void> {
    if (pendingWaitUntil.size === 0 || stopped) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<'timeout'>(res => {
      timer = setTimeout(() => res('timeout'), Math.min(Math.max(1, timeoutMs), 30_000))
      timer.unref?.()
    })
    try {
      while (pendingWaitUntil.size > 0 && !stopped) {
        const snapshotPromises = [...pendingWaitUntil.values()].map(e => e.promise)
        const outcome = await Promise.race([Promise.all(snapshotPromises).then(() => 'settled' as const), deadline])
        if (outcome === 'timeout') {
          for (const [, entry] of [...pendingWaitUntil]) {
            logForDebugging(`[Mods] session.waitUntil (${entry.owner.declaration.name}${entry.label ? `, label=${entry.label}` : ''}) timed out at exit`)
            entry.settle()
          }
          pendingWaitUntil.clear()
          break
        }
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
  let forkSnapshot: CacheSafeParams | null = null
  let forkGeneration = 0
  const productionModelFork = createModModelFork(() => forkSnapshot)
  const uiContext = new AsyncLocalStorage<{ snapshot: readonly Activation[]; table: Nouns; person: boolean; active?: boolean; renderFrame?: { surface: ModRenderSurface; requestId: string; drawing?: number } }>()
  const drawingCallbackPlugin = new AsyncLocalStorage<string>()
  let publicationNotifications: Set<() => void> | undefined
  const notify = (listener: () => void) => {
    if (publicationNotifications) publicationNotifications.add(listener)
    else listener()
  }
  let renderHooksVersion = 0
  const renderHooksListeners = new Set<() => void>()
  const publishRenderHooks = () => {
    renderHooksVersion++
    for (const listener of renderHooksListeners) notify(listener)
  }
  const theme = createModTheme<Activation>()
  const placed = createModPlacedRows()
  const renderHooks = {
    getSnapshot: () => renderHooksVersion,
    subscribe(listener: () => void) {
      renderHooksListeners.add(listener)
      return () => { renderHooksListeners.delete(listener) }
    },
    matchesComponent(component: ModRenderComponent): boolean {
      if (stopped) return false
      const matches = (registration: { event: string; matcher?: { readonly [key: string]: ModMatcher } }) => {
        if (!matchesModEventPattern(registration.event, 'ui.render')) return false
        const criterion = registration.matcher?.component
        return criterion === undefined || matchesRenderMatcher({ component: criterion }, { component })
      }
      return [...hostHooks].some(hook => matches(hook.registration)) || active.some(owner =>
        owner.environment.registrations.some(matches))
    },
    matches(input: ModInput): boolean {
      if (stopped) return false
      const matches = (registration: { event: string; matcher?: {readonly [key: string]: ModMatcher} }) => {
        if (!matchesModEventPattern(registration.event, 'ui.render')) return false
        try { return matchesRenderMatcher(registration.matcher ?? {}, input) }
        catch { return false }
      }
      return [...hostHooks].some(hook => matches(hook.registration)) || active.some(owner =>
        owner.environment.registrations.some(matches))
    },
  }
  const toast = createModToasts({
    show: (plugin, text, timeoutMs) => {
      if (!services.uiToast) throw new Error('UI toast is unavailable on this host')
      services.uiToast(plugin, text, timeoutMs)
    },
    dropped: plugin => logForDebugging(`[Mods:${plugin}] ui.toast throttled`),
  })
  const agents = createModAgents(owner => (owner as Activation).declaration, notify)
  const config = createModConfig(() => services.configRows?.() ?? [], (event, input, core, options) => dispatch(event, input, core, active, nouns, options), () => nouns)
  const state = createModState({
    onStale: instances => {
      for (const instance of instances) {
        const [surface, component, requestId] = instance.split('\0')
        void ui.invalidateInstance({
          surface: surface as ModRenderSurface,
          component: component as ModRenderComponent,
          requestId,
        }).catch(error => diagnostic('mods', 'state.invalidate', error))
      }
    },
  })
  const drawings = new Map<number, DrawingLease>()
  const clientOwners = new Map<number, { participant: Activation; owner: object; requestId: string }>()
  const clients = createModClients({
    validate: tree => { validateModRenderTree(tree) },
    fault: (pane, plugin, input, id) => {
      const client = clientOwners.get(id)
      const current = ui.getClientSite(pane.owner, pane.id)
      const original = pane.drawing === undefined ? undefined : drawings.get(pane.drawing)
      // React may reject the old frame before its parent commits the new site.
      // Only that same live numeric owner can borrow the current drawing lease.
      const lease = original ?? (client?.owner === pane.owner && client.requestId === pane.id &&
        current?.drawing !== undefined && findModClient(current.tree, plugin, input.element, input.module)
        ? drawings.get(current.drawing) : undefined)
      const participant = [...(lease?.participants ?? [])].find(item => item === client?.participant && item.declaration.name === plugin)
      if (!participant || participant.state !== 'active') return
      const heard = participant.environment.registrations.some(registration => {
        if (!matchesModEventPattern(registration.event, 'ui.fault')) return false
        try { return matchesModMatcher(registration.matcher ?? {}, input) }
        catch (error) { diagnostic(plugin, 'ui.fault.matcher', error); return true }
      })
      const started = performance.now()
      void dispatch('ui.fault', input, async () => ({}), lease!.snapshot, lease!.table, {only:participant,callerChain:[]})
        .finally(async () => {
          logForDebugging(`[ModsUI] ${JSON.stringify({event:'ui.fault',plugin,...input,settledMs:performance.now()-started})}`)
          if (heard && findModClient(ui.getClientSite(pane.owner, pane.id)?.tree, plugin, input.element, input.module))
            await ui.redrawForFault(pane)
        }).catch(error => diagnostic(plugin, 'ui.fault', error))
    },
    request: async (pane, plugin, request, onFault) => {
      if (request.op === 'mount') {
        const lease = pane.drawing === undefined ? undefined : drawings.get(pane.drawing)
        const participant = [...(lease?.participants ?? [])].find(item => item.declaration.name === plugin)
        if (!participant || participant.state !== 'active' || !findModClient(pane.tree, plugin, request.element!, request.module!))
          throw new Error('Client drawing is stale')
        clientOwners.set(request.id, { participant, owner: pane.owner, requestId: pane.id })
      }
      const entry = clientOwners.get(request.id)
      if (!entry) return { stopped: true }
      if (entry.owner !== pane.owner || entry.requestId !== pane.id || entry.participant.declaration.name !== plugin)
        throw new Error('Client instance belongs to another drawing')
      if (request.op === 'dispose') clientOwners.delete(request.id)
      if (entry.participant.state !== 'active') { clientOwners.delete(request.id); return { stopped: true } }
      return withReference(entry.participant, () => entry.participant.environment.client(request, onFault))
    },
    message: async (pane, plugin, message) => {
      const current = ui.getClientSite(pane.owner, pane.id)
      const lease = current?.drawing === undefined ? undefined : drawings.get(current.drawing)
      const participant = [...(lease?.participants ?? [])].find(item => item.declaration.name === plugin)
      if (!participant || !current?.visible || !findModClient(current.tree, plugin, message.element, message.module)) return {}
      return dispatch('ui.message', {
        surface: current.surface ?? 'terminal', component: current.component ?? 'Pane', requestId: current.id, ...message,
      }, async () => ({}), lease!.snapshot, lease!.table, {
        only: participant, origin: { plugin: 'client', tier: participant.declaration.tier },
      }) as Promise<{ props?: unknown }>
    },
  })
  const ui = createModUi({
    asked: getOfficialShippedPaneRequests(),
    onAskedChange: updateOfficialShippedPaneRequest,
    notify,
    clients,
    validateTree: (tree, input, refs) => {
      validateModRenderTree(tree, input?.surface, refs)
      if (input?.component === 'Backdrop') validateBackdropTree(tree)
    },
    attach: attachClient,
    remotePlacement: () => {
      const clients = [...attachedClients.values()].filter(client => client.viewport !== undefined)
      if (clients.length === 0 || clients.some(client => client.viewport?.isFullscreen !== undefined)) return {isPlaced: true}
      return {isPlaced: false, reason: `no attached surface places panes (${clients.map(client => client.clientId).join(', ')}): placed when a surface that does attaches, or once they detach`}
    },
    detach: detachClient,
    pluginOf: owner => (owner as Activation).declaration.name,
    dispatch: async (owner, event, input, core, options) => {
      const entered = uiContext.getStore()
      const interaction = ['ui.press', 'ui.input', 'ui.select'].includes(event)
      const addressedDrawing = interaction || event === 'ui.blit'
      const pane = addressedDrawing ? ui.getSnapshot().find(pane => pane.id === input.requestId) : undefined
      const drawingId = options.drawing ?? pane?.drawing
      const drawing = drawingId === undefined ? undefined : drawings.get(drawingId)
      const snapshot = drawing?.snapshot ?? entered?.snapshot ?? active
      const table = drawing?.table ?? entered?.table ?? nouns
      const automaticFocus = event === 'ui.focus' && options.automaticFocus === true
      const origin = automaticFocus ? { plugin: 'engine', tier: 'core' as const }
        : event === 'ui.open' || options.origin?.kind === 'plugin'
        ? { plugin: (owner as Activation).declaration.name, tier: (owner as Activation).declaration.tier }
        : undefined
      // Noun effects have {value,deny} envelopes; UI interactions/render have
      // their own result contracts. The pane service owns each event exactly once.
      const wrapped = event === 'ui.open' || event === 'ui.close'
      const result = await dispatch(event, input, async rewritten => {
        const value = interaction
          ? await drawingCallbackPlugin.run(input.plugin as string, () => core(rewritten))
          : await core(rewritten)
        return wrapped ? { value } : value
      }, snapshot, table, {
        origin,
        ...(automaticFocus ? { callerChain: [], signal: options.signal } : {}),
        skipOwner: options.skipOwner as Activation | undefined,
        validateInput: options.validateInput,
        restoreInput: options.restoreInput,
      })
      if (wrapped) {
        if (typeof (result as { deny?: string }).deny === 'string') throw new Error((result as { deny: string }).deny)
        return (result as { value?: unknown }).value
      }
      return result
    },
    draw: async (owner, input, drawing, core, validateRenderTree, signal) => {
      const context = uiContext.getStore()
      // Recovery may inherit a settled hook's scope; render the published generation.
      const entered = context?.active === false ? undefined : context
      const instance = `${input.surface}\0${input.component}\0${input.requestId}`
      const lease: DrawingLease = { instance, owner, snapshot: entered?.snapshot ?? active, table: entered?.table ?? nouns, participants: new Set() }
      drawings.set(drawing, lease)
      let invalidTree = false
      const validatedTrees = new WeakSet<object>()
      const result = await dispatch('ui.render', input, core ?? (async () => ({ type: 'Box', children: [] })), lease.snapshot, lease.table, {
        drawing, callerChain: [], signal,
        validateRenderTree: tree => {
          try {
            if (validateRenderTree) validateRenderTree(tree)
            else validateModRenderTree(tree, input.surface)
            if (tree && typeof tree === 'object') validatedTrees.add(tree)
          }
          catch (error) { invalidTree = true; throw error }
        },
      })
      // Invalid trees use the original engine row; thrown hooks still descend through next().
      return input.surface !== 'terminal' && invalidTree && !validatedTrees.has(result as object)
        ? { type: 'engine', ref: 0 } : result
    },
    invokeDrawing: async (owner, drawing, handle, args, retarget) => {
      const plugin = drawingCallbackPlugin.getStore()
      const admit = (owner: ModUiOwner, drawing: number) => {
        const lease = drawings.get(drawing)
        const participant = [...(lease?.participants ?? [])].find(item => item.declaration.name === plugin)
        if (!lease || lease.owner !== owner || !participant || participant.state !== 'active' ||
          (participant.uiPublished && !active.includes(participant)))
          throw new Error('Mod UI drawing callback is stale or belongs to an unknown plugin')
        return { lease, participant }
      }
      const { lease, participant } = admit(owner, drawing)
      // An admitted interaction waits for UI access; a redraw meanwhile may release its drawing
      // while another drawing still holds the same callback. Re-check after every wait.
      const run = (drawing: number, lease: DrawingLease): Promise<unknown> =>
        uiContext.run({ snapshot: lease.snapshot, table: lease.table, person: true }, async () => {
          await participant.environment.setUiAccess(uiAllowed(participant, lease.table))
          const moved = drawings.has(drawing) ? undefined : retarget?.()
          if (!moved || moved.drawing === drawing) return participant.environment.invokeDrawing(drawing, handle, args)
          const next = admit(moved.owner, moved.drawing)
          if (next.participant !== participant) throw new Error('Mod UI drawing callback is stale or belongs to an unknown plugin')
          return run(moved.drawing, next.lease)
        })
      return withReference(participant, () => run(drawing, lease))
    },
    releaseDrawing: async (owner, drawing) => {
      const lease = drawings.get(drawing)
      if (!lease || lease.owner !== owner) return
      drawings.delete(drawing)
      if (![...drawings.values()].some(current => current.instance === lease.instance))
        state.forgetRender(lease.instance)
      await Promise.all([...lease.participants].map(item => item.environment.releaseDrawing(drawing)))
    },
  })
  let lastInterface: InterfaceState = { owners: new Map(['clock', ...Object.keys(coreHost)].map(noun => [noun, 'engine'])), withheld: new Map() }
  const crashedWithholders = new Map<string, Set<string>>()
  const knownArgs = new Map<string, ModDeclaration>()
  const unloadedSteps = new Map<string, FailedBuildStep>()
  let unattributedCrashes = 0
  const controller = new AbortController()
  // A load error names its plugin in front, as in official 2.1.329; the diagnostic names the plugin already.
  const loadWords = (plugin: string, error: unknown) => {
    const words = error instanceof Error ? error.message : String(error)
    return words.startsWith(`${plugin}: `) ? words.slice(plugin.length + 2) : words
  }
  const diagnostic = (plugin: string, stage: string, error: unknown, workerFault?: ModWorkerFault, storageId?: string) => onDiagnostic?.({
    plugin, stage, message: error instanceof Error ? error.message : String(error), ...(workerFault && {workerFault}), ...(storageId && {storageId}),
  })
  // Official 2.1.329 words a failed hook by how it failed (its Wa and JSr): "threw <name>: <message>"
  // (no name for a HooksError or a non-Error) or "returned the wrong shape (<shape>)", one line of 120 chars.
  const hookFailed = (plugin: string, event: string, error: unknown) => {
    const line = (text: string) => {
      const first = (text.split(/\r?\n/u)[0] ?? '').trim()
      return first.length <= 120 ? first : `${first.slice(0, 117)}...`
    }
    const failure = error && typeof error === 'object' ? error as { shape?: unknown; thrownName?: unknown } : {}
    const name = 'thrownName' in failure ? failure.thrownName : error instanceof Error ? error.name : undefined
    const hook = typeof failure.shape === 'string'
      ? { kind: 'shape', why: `returned the wrong shape (${line(failure.shape)})` }
      : { kind: 'threw', why: `threw ${line(`${typeof name === 'string' && name !== 'HooksError' ? `${name}: ` : ''}${error instanceof Error ? error.message : String(error)}`)}` }
    const storageId = declarations.find(input => input.name === plugin)?.storageId
    onDiagnostic?.({ plugin, stage: event, message: error instanceof Error ? error.message : String(error), hook, ...(storageId && {storageId}) })
  }
  const loadFailed = (input: { name: string; storageId: string }, error: unknown, old: boolean) => {
    diagnostic(input.name, old ? 'reload' : 'load', old ? `The previous version stays loaded: ${loadWords(input.name, error)}` : loadWords(input.name, error), undefined, input.storageId)
  }
  let host = createModEnvironmentHost({ onDied: workerDied, onError: asynchronousError })
  let activeHostCallbacks = 0
  const toolNotices = createModToolNotices()
  let agentReportWarnings = new Map<string, string>()
  // Each agent's tool hosts for `$.agent.call`, by agentId ('' is the main conversation):
  // its outermost running query's, else the last one's once it rests. The oldest resting subagents are let go.
  type AgentToolHost = (resting: boolean) => NonNullable<ReturnType<NonNullable<ModRequestServices['toolHost']>>>
  const agentToolHosts = new Map<string, { live: AgentToolHost[]; resting?: AgentToolHost }>()
  const tools = createModTools({
    notify,
    pluginOf: owner => (owner as Activation).declaration.name,
    getTools: () => (requestServices.getStore()?.toolHost ?? services.toolHost)?.()?.tools?.() ??
      (requestServices.getStore()?.tools ?? services.tools)?.() ?? [],
  })
  const commands = createModCommands({
    notify,
    isEnabled: command => command !== builtinDiff || !isDiffOwned(),
    canReplaceBuiltin: (registeredOwner, spec, command) => {
      const owner = registeredOwner as Activation
      return command === builtinDiff && spec.name === builtinDiff.name && owner.state === 'active' &&
        owner.engineScope?.snapshot.includes(owner) === true && owner.builtinInput !== undefined && isCanonicalDiffMod(owner.builtinInput)
    },
    getBuiltinCommands: () => (services.builtinCommands?.() ?? services.commands?.() ?? []).filter(command =>
      command.type === 'prompt'
        ? command.source === 'builtin' || command.source === 'bundled'
        : !command.isMcp && (command.loadedFrom === undefined || command.loadedFrom === 'bundled'),
    ),
    describe: async (command, registeredOwner) => {
      const snapshot = capture()
      try {
        const owner = registeredOwner as Activation | undefined
        const plugin = command.type === 'prompt' ? command.pluginInfo?.repository : undefined
        const provider: ModOrigin = owner
          ? { plugin: owner.declaration.storageId, tier: owner.declaration.tier }
          : plugin
            ? snapshot.pluginOrigin?.(plugin) ?? { plugin, tier: 'user' }
            : command.isMcp || command.loadedFrom === 'mcp'
              ? { plugin: `mcp:${command.mcpServerName ?? command.name}`, tier: 'user' }
              : command.type === 'prompt' && !['builtin', 'bundled'].includes(command.source)
                ? { plugin: command.source, tier: command.source === 'policySettings' ? 'prepend' : 'user' }
                : { plugin: 'engine', tier: 'core' }
        return await describeModCommand(snapshot, command, provider)
      } finally { snapshot.release() }
    },
    run: async (name, args, context) => {
      const command = commands.list().find(command => command.name === name)
      if (!command) throw new Error(`Mod command /${name} is no longer active`)
      const snapshot = capture({
        toolCatalog: () => createToolCatalogForContext(context),
        toolHost: () => createModToolHost(context, context.canUseTool ?? hasPermissionsToUseTool),
      })
      try {
        const result = await runModCommand({
          snapshot, command,
          input: { command: name, args, origin: context.modCommand?.origin ?? { kind: 'unclassified' }, presentation: context.modCommand?.presentation ?? services.presentation?.() ?? { columns: 80, isFullscreen: false } },
          signal: context.abortController.signal,
          core: async () => ({ command, messages: [], shouldQuery: false, resultText: `No Mod hook answered /${name}.` }),
        })
        return {
          text: result.resultText,
          ...(result.commandRunText === undefined ? {} : {commandRunText:result.commandRunText}),
          ...(result.commandExitCode === undefined ? {} : {exitCode:result.commandExitCode}),
          context: result.messages.flatMap(message =>
            message.type === 'user' && message.isMeta && typeof message.message.content === 'string'
              ? [message.message.content] : [],
          ),
        }
      } finally { snapshot.release() }
    },
  })

  function isDiffOwned(): boolean {
    return !stopped && !hostDead && active.some(owner =>
      owner.state === 'active' && owner.builtinInput !== undefined && isCanonicalDiffMod(owner.builtinInput))
  }
  let publishedDiffOwnership = false
  function publishDiffOwnership() {
    const owned = isDiffOwned()
    if (owned === publishedDiffOwnership) return
    publishedDiffOwnership = owned
    commands.invalidateDescriptions()
    logForDebugging(`[Mods:diff] ownership=${owned ? 'plugin' : 'native'} workerGeneration=${hostEpoch}`)
  }

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const pending = queue.then(() => {
      if (stopped) throw new Error('Mods runtime disposed')
      return work()
    })
    queue = pending.then(() => {}, () => {})
    return pending
  }

  /** The terminal's own composer, or in a headless session the attached clients' through the host's prompt service. */
  function composerBound(): boolean {
    return binding?.surface === 'terminal' && binding.isInteractive || binding?.surface === null && services.prompt?.()?.remote === true
  }

  function attachedSurfaces(): ModRenderSurface[] {
    const surfaces: ModRenderSurface[] = []
    if (binding?.surface) surfaces.push(binding.surface)
    for (const client of attachedClients.values()) if (!surfaces.includes(client.surface)) surfaces.push(client.surface)
    return surfaces
  }

  function transitionClient(clientId: string, work: () => Promise<void>): Promise<void> {
    const previous = clientTransitions.get(clientId) ?? Promise.resolve()
    const current = previous.catch(() => {}).then(work)
    clientTransitions.set(clientId, current)
    void current.finally(() => {
      if (clientTransitions.get(clientId) === current) clientTransitions.delete(clientId)
    }).catch(() => {})
    return current
  }

  function attachClient(input: Pick<AttachedClient, 'surface' | 'clientId' | 'viewport'>, signal?: AbortSignal): Promise<void> {
    return transitionClient(input.clientId, async () => {
      signal?.throwIfAborted()
      if (stopped) throw new Error('Mods runtime disposed')
      if (!binding) throw new Error('Mod UI client requires a bound session')
      if (ending) throw new Error('Mod UI client cannot attach while the session is ending')
      const existing = attachedClients.get(input.clientId)
      if (existing) {
        if (existing.surface !== input.surface) throw new Error(`Mod UI client ${input.clientId} is already attached to ${existing.surface}`)
        existing.references++
        return
      }
      const client: AttachedClient = {...structuredClone(input),references:1,transport:false}
      const event = {
        surface: client.surface,
        clientId: client.clientId,
        ...(client.viewport === undefined ? {} : {viewport:client.viewport}),
      }
      // Transport state precedes the observation hook; next() does not commit it.
      attachedClients.set(client.clientId, client)
      ui.refreshRemotePlacement()
      logForDebugging(`[ModsUIClient] attach clientId=${client.clientId} surface=${client.surface}`)
      await dispatch('session.attach', event, async () => ({clientId:client.clientId}), active, nouns, {signal})
    })
  }

  function detachClient(input: Pick<AttachedClient, 'surface' | 'clientId'> & {reason:'detach'|'end'}, signal?: AbortSignal): Promise<void> {
    return transitionClient(input.clientId, async () => {
      signal?.throwIfAborted()
      const client = attachedClients.get(input.clientId)
      if (!client) return
      if (input.reason === 'detach' && (client.transport || client.references > 1)) {
        client.references = Math.max(0, client.references - 1)
        return
      }
      if (stopped) {
        attachedClients.delete(client.clientId)
        remoteScroll.reconcile()
      remoteFocus.reconcile()
        remotePrompt.forget(client.clientId)
        ui.refreshRemotePlacement()
        return
      }
      attachedClients.delete(client.clientId)
      remoteScroll.reconcile()
      remoteFocus.reconcile()
      remotePrompt.forget(client.clientId)
      ui.refreshRemotePlacement()
      logForDebugging(`[ModsUIClient] detach clientId=${client.clientId} surface=${client.surface} reason=${input.reason}`)
      await dispatch('session.detach', {surface:client.surface,clientId:client.clientId,reason:input.reason},
        async () => ({clientId:client.clientId}), active, nouns, {signal})
    })
  }

  function observeRemoteClient(event: 'session.attach' | 'session.detach', input: ModInput, signal?: AbortSignal): Promise<void> {
    // The SDK acknowledges the transport transition before hook notification settles.
    return queue.then(() => dispatch(event, input, async () => ({clientId:input.clientId}), active, nouns, {signal}))
      .then(() => {}, error => {
        if (!signal?.aborted) diagnostic('engine', event, error)
      })
  }

  const remoteScroll = createModRemoteScroll({
    panes: () => ui.paneState().panes,
    attached: clientId => attachedClients.has(clientId),
    dispatch: (input, core, origin, contract) => {
      const entered = uiContext.getStore()
      return dispatch('ui.scroll', input, core, entered?.snapshot ?? active, entered?.table ?? nouns, {origin, ...contract})
    },
  })
  const remoteFocus = createModRemoteFocus({
    scroll: remoteScroll, panes: () => ui.paneState(), attached: clientId => attachedClients.has(clientId),
    placed: () => { const clients=[...attachedClients.values()].filter(client => client.viewport !== undefined); return !clients.length || clients.some(client => client.viewport?.isFullscreen !== undefined) },
    subscribe: listener => ui.subscribe(listener),
    dispatch: (input, core, origin, contract, signal) => { const entered = uiContext.getStore(); return dispatch('ui.focus', input, core, entered?.snapshot ?? active, entered?.table ?? nouns, {origin, ...contract, signal}) },
  })
  let remoteFocusedPane = ui.paneState().focusedId
  const stopRemoteScroll = ui.subscribe(() => {
    remoteScroll.reconcile(); remoteFocus.reconcile()
    const focused = ui.paneState().focusedId
    if (focused !== remoteFocusedPane) { remoteFocusedPane = focused; remoteFocus.syncPanes() }
  })
  const remotePrompt = createModRemotePrompt({
    async edit(edit) { const snapshot = capture(); try { return await runModPromptEdit(snapshot, edit) } finally { snapshot.release() } },
    autocomplete: (input, signal) => dispatch('prompt.autocomplete', input, async () => ({suggestions:[]}), active, nouns, {signal}) as Promise<import('./promptAutocomplete.js').PromptAutocompleteResult>,
  })

  function attachRemoteClient(input: ModRemoteClientInput, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (stopped) throw new Error('Mods runtime disposed')
    if (!binding) throw new Error('Mod UI client requires a bound session')
    if (ending) throw new Error('Mod UI client cannot attach while the session is ending')
    const existing = attachedClients.get(input.clientId)
    if (existing) {
      existing.transport = true
      if (input.viewport !== undefined) existing.viewport = {...existing.viewport, ...structuredClone(input.viewport)}
      if (input.answers !== undefined) existing.answers = [...input.answers]
      if (input.draws !== undefined) existing.draws = [...input.draws]
      ui.refreshRemotePlacement()
      return {attached:false, surfaces:attachedSurfaces(), settled:Promise.resolve()}
    }
    const client: AttachedClient = {...structuredClone(input), references:0, transport:true}
    attachedClients.set(client.clientId, client)
    ui.refreshRemotePlacement()
    logForDebugging(`[ModsUIClient] attach clientId=${client.clientId} surface=${client.surface}`)
    const settled = observeRemoteClient('session.attach', {
      surface:client.surface, clientId:client.clientId,
      ...(client.viewport === undefined ? {} : {viewport:client.viewport}),
    }, signal)
    return {attached:true, surfaces:attachedSurfaces(), settled}
  }

  function detachRemoteClient(clientId: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const client = attachedClients.get(clientId)
    if (!client) return {detached:false, surfaces:attachedSurfaces(), settled:Promise.resolve()}
    attachedClients.delete(clientId)
    remoteScroll.reconcile()
    remoteFocus.reconcile()
    remotePrompt.forget(clientId)
    ui.refreshRemotePlacement()
    logForDebugging(`[ModsUIClient] detach clientId=${clientId} surface=${client.surface} reason=detach`)
    const settled = stopped ? Promise.resolve() : observeRemoteClient('session.detach', {
      surface:client.surface, clientId, reason:'detach',
    }, signal)
    return {detached:true, surfaces:attachedSurfaces(), settled}
  }

  function cancelWait(owner: Activation, id: number) {
    const wait = owner.waits.get(id)
    if (!wait) return
    owner.waits.delete(id)
    clearTimeout(wait.timer)
    wait.reject(new Error('Module timer cancelled'))
  }

  function releaseUi(owner: Activation): Promise<void> {
    if (owner.uiRelease) return owner.uiRelease
    owner.uiRelease = Promise.resolve().then(() => runCleanups([
      () => services.prompt?.()?.clearSuggestion?.(owner.suggestionOwner),
      async () => {if (owner.painted) await services.prompt?.()?.paint?.(owner.suggestionOwner,{decorations:[]})},
      () => { if (owner.notifiedClient) services.uiCancelNotify?.({plugin:owner.declaration.name,source:owner.declaration.storageId}) },
      () => theme.release(owner),
      () => ui.releaseCandidate(owner),
      () => {
        if (owner.uiPublished && owner.uiStatus && !active.some(item => item !== owner && item.declaration.name === owner.declaration.name && item.uiStatus))
          services.uiStatus?.(owner.declaration.name, undefined)
      },
      () => ui.release(owner),
    ]))
    return owner.uiRelease
  }

  function mcpSource(owner: Activation) {
    return declarations.find(input => input.storageId === owner.declaration.storageId)?.mcpPlugin?.source ?? owner.declaration.storageId
  }

  // The host owns servers per plugin source, not per activation: a reload's
  // replacement reuses the old activation's connections, so only the last
  // live activation of a plugin gives them back.
  function releaseMcp(owner: Activation) {
    if (active.some(item => item !== owner && item.state === 'active' && item.declaration.storageId === owner.declaration.storageId)) return
    return services.mcpRelease?.(mcpSource(owner))
  }

  function disposeActivation(owner: Activation): Promise<void> {
    if (owner.dispose) return owner.dispose
    owner.state = 'disposed'
    releaseWaitUntil(owner)
    owner.dispose = Promise.resolve().then(() => runCleanups([
      () => commands.release(owner),
      () => tools.release(owner),
      () => agents.release(owner),
      () => owner.controller.abort(),
      () => releaseMcp(owner),
      ...[...owner.waits.keys()].map(id => () => cancelWait(owner, id)),
      () => releaseUi(owner),
      () => owner.environment.dispose(),
    ])).finally(() => { retired.delete(owner); activations.delete(owner) })
    return owner.dispose
  }

  function retire(owner: Activation) {
    if (owner.state === 'disposed' || owner.state === 'retiring') return
    owner.suggestionEligible = false
    owner.state = 'retiring'
    releaseWaitUntil(owner)
    void releaseUi(owner).catch(error => diagnostic(owner.declaration.name, 'ui.close', error))
    commands.release(owner)
    publishDiffOwnership()
    tools.release(owner)
    agents.release(owner)
    retired.add(owner)
    // Stop environment-owned process streams before their snapshot references can hold retirement open.
    for (const operation of owner.processControllers) operation.abort(new Error('Module environment unloaded'))
    // A pending sleep may belong to an in-flight hook; stop future timer ticks,
    // but do not turn a normal reload into cancellation of that continuation.
    for (const [id, wait] of owner.waits) if (wait.kind !== 'sleep') cancelWait(owner, id)
    if (owner.references === 0) void disposeActivation(owner).catch(error => diagnostic(owner.declaration.name, 'dispose', error))
  }

  async function withReference<T>(owner: Activation, fn: () => Promise<T>): Promise<T> {
    if (owner.state === 'disposed') throw new Error('Module environment unloaded')
    owner.references++
    try { return await fn() }
    finally {
      owner.references--
      if (owner.state === 'retiring' && owner.references === 0) await disposeActivation(owner)
    }
  }

  function checkCall(owner: Activation, op: string, table: Nouns, lease: CapabilityLease) {
    if (stopped || owner.state === 'disposed' || (owner.state === 'retiring' && lease.entries === 0))
      throw new Error('Module environment unloaded')
    if (!owner.declaration.calls.includes(op)) throw new Error(`Module capability ${op} is absent from scan`)
    if (owner.state === 'candidate' && !op.startsWith('clock.')) throw new Error('Module has not been admitted')
    const [noun, method] = op.split('.') as [string, string]
    const provider = capabilityContext.getStore()
    const published = owner.engineScope
    const current = provider?.active ? provider.table : lease.building || lease.entries > 0 ? table : published?.table ?? nouns
    // Telemetry is an event call, including when a legacy built-in supplies its sender.
    if (noun === 'telemetry') return
    const state = interfaceStates.get(current)
    const withholders = new Set([...(state?.withheld.get(noun) ?? []), ...(lease.building ? state?.carried?.get(noun) ?? [] : [])].filter(plugin => plugin !== owner.declaration.name))
    if (withholders.size) throw new Error(`Module capability ${op} was withheld by ${[...withholders].join(', ')}`)
    if (!table[noun]?.[method] || (!lease.building && current[noun]?.[method] !== table[noun]?.[method])) {
      if (!table[noun]?.[method] && officialCoreCalls.has(op))
        throw new Error(`$.${op} is not available in this build`)
      throw new Error(`Module capability ${op} was withdrawn`)
    }
  }

  function validateMcpToolResult(value: unknown): void {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        !Array.isArray((value as ModInput).content) || typeof (value as ModInput).isError !== 'boolean')
      throw new TypeError('mcp.call must return { content, isError, structuredContent? }')
  }

  function validateComposeInput(value: unknown, partial = false): void {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new TypeError('prompt.compose takes an object')
    const input = value as ModInput
    const fields = ['model', 'promptModel', 'surfaces', 'tools', 'outputStyle', 'traits']
    if (Object.keys(input).some(key => !fields.includes(key))) throw new TypeError('Unknown prompt.compose fact')
    for (const field of fields) {
      const fact = input[field]
      if (partial && fact === undefined) continue
      const valid = field === 'model' || field === 'promptModel' ? typeof fact === 'string'
        : field === 'outputStyle' ? fact === null || !!fact && typeof fact === 'object' && !Array.isArray(fact) &&
          typeof (fact as ModInput).name === 'string' && typeof (fact as ModInput).isKeepingCodingInstructions === 'boolean'
        : Array.isArray(fact) && fact.every(item => typeof item === 'string' &&
          (field === 'tools' || (field === 'surfaces'
            ? ['terminal', 'desktop', 'mobile', 'vscode']
            : ['bare', 'lean', 'sdk-preset', 'teammate', 'analysis', 'print', 'skills', 'send-user-message']).includes(item)))
      if (!valid) throw new TypeError(`Invalid prompt.compose ${field}`)
    }
  }

  const fsPathEvents = new Set(['fs.read', 'fs.stat', 'fs.exists', 'fs.list', 'fs.write', 'fs.remove'])
  const fsPairEvents = new Set(['fs.rename', 'fs.copy'])
  function checkFsPath(event: string, input: ModInput, plugin?: string): ModInput {
    if (typeof input.path !== 'string' || input.path === '')
      throw Object.assign(new Error(`${plugin === undefined ? '' : plugin + ': '}${event}: takes a path (host check)`), {name:'HooksError'})
    return input
  }
  function checkFsPair(event: string, input: ModInput, plugin?: string): ModInput {
    if (typeof input.from !== 'string' || input.from === '' || typeof input.to !== 'string' || input.to === '')
      throw Object.assign(new Error(`${plugin === undefined ? '' : plugin + ': '}${event}: takes (from, to) paths (host check)`), {name:'HooksError'})
    return input
  }
  function raiseFsPath(input: ModInput, at: string, field: 'path' | 'of' = 'path'): ModInput {
    const value = input[field]
    if (typeof value !== 'string' || value === '') return input
    const path = resolve(at, value)
    return path === value ? input : {...input, [field]: path}
  }
  function raiseFsPair(input: ModInput, at: string): ModInput {
    let next = input
    for (const field of ['from', 'to'] as const) {
      const value = next[field]
      if (typeof value !== 'string' || value === '') continue
      const path = resolve(at, value)
      if (path !== value) next = next === input ? { ...input, [field]: path } : { ...next, [field]: path }
    }
    return next
  }
  function readIfVersionOption(op: string, options: unknown): number | undefined {
    if (options === undefined) return undefined
    if (!options || typeof options !== 'object' || Array.isArray(options))
      throw new TypeError(`${op} options must be an object`)
    const { ifVersion } = options as ModInput
    if (ifVersion === undefined) return undefined
    if (typeof ifVersion !== 'number' || !Number.isSafeInteger(ifVersion) || ifVersion < 0)
      throw new TypeError(`${op} ifVersion must be a non-negative safe integer`)
    return ifVersion
  }

  function hostInput(op: string, args: unknown[], plugin?: string): ModInput {
    switch (op) {
      case 'telemetry.log': case 'telemetry.mark': return modTelemetryArgs(op, args[0], plugin)
      case 'command.run': {
        const value = args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? args[0] as ModInput : undefined
        if (typeof value?.command !== 'string' || value.command === '')
          throw Object.assign(new Error(`${plugin}: $.command.run takes { command, args? } (the command's name without the slash)`),{name:'HooksError'})
        return {command:value.command,args:value.args ?? ''}
      }
      case 'agent.spawn': {
        const value = args[0]
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            typeof (value as ModInput).prompt !== 'string' || !(value as ModInput & {prompt:string}).prompt.trim())
          throw new TypeError('agent.spawn takes a non-empty prompt')
        const input = value as ModInput
        if (input.effort !== undefined && !(typeof input.effort === 'string' && isEffortLevel(input.effort) || typeof input.effort === 'number' && Number.isInteger(input.effort)))
          throw new TypeError('agent.spawn takes a valid effort level or integer')
        return Object.fromEntries(['prompt', 'description', 'subagentType', 'model', 'effort', 'name', 'cwd']
          .filter(key => input[key] !== undefined).map(key => [key, input[key]]))
      }
      case 'agent.register': {
        const value = args[0]
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            typeof (value as ModInput).name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test((value as ModInput).name as string))
          throw new TypeError('agent.register takes a short name of letters, digits, _ or - (up to 64)')
        const input = value as ModInput
        return Object.fromEntries(['name', 'description', 'prompt', 'tools', 'disallowedTools', 'model', 'effort',
          'permissionMode', 'mcpServers', 'hooks', 'maxTurns', 'autoCompactWindow', 'skills', 'initialPrompt', 'memory', 'background', 'omitClaudeMd', 'isolation']
          .filter(key => input[key] !== undefined).map(key => [key, Array.isArray(input[key]) ? [...input[key]] : input[key]]))
      }
      case 'tool.register': {
        const input = args[0]
        if (args.length !== 1 || !input || typeof input !== 'object' || Array.isArray(input))
          throw new TypeError('tool.register takes a tool specification')
        return { ...input, inputSchema: (input as ModInput).inputSchema === undefined ? { type: 'object' } : (input as ModInput).inputSchema }
      }
      case 'agent.call': {
        const value = args[0] as ModInput | undefined
        const signal = (args[1] as { signal?: unknown } | null | undefined)?.signal
        if (signal !== undefined && !(signal instanceof AbortSignal))
          throw Object.assign(new Error(`${plugin}: $.agent.call options.signal must be an AbortSignal`), {name:'HooksError'})
        if (args.length > 2 || !value || typeof value.tool !== 'string' || !value.tool || !value.input || typeof value.input !== 'object' || Array.isArray(value.input) || value.agentId !== undefined && (typeof value.agentId !== 'string' || !value.agentId))
          throw Object.assign(new Error(`${plugin === undefined ? '' : plugin + ': '}agent.call: takes { tool, input, agentId? } (the tool's name, its arguments, an object, and the id of the agent whose call it is) (host check)`), {name:'HooksError'})
        return {tool:value.tool, input:value.input, ...(value.agentId !== undefined && {agentId:value.agentId})}
      }
      case 'tool.call': {
        const input = args[0]
        if (args.length !== 1 || !input || typeof input !== 'object' || Array.isArray(input) ||
            typeof (input as ModInput).tool !== 'string' || !(input as ModInput).tool)
          throw new TypeError('tool.call takes { tool, ...arguments }')
        return input as ModInput
      }
      case 'turn.abort': {
        const input = args[0]
        if (args.length !== 1 || !input || typeof input !== 'object' || Array.isArray(input) ||
            typeof (input as ModInput).turnId !== 'string')
          throw new TypeError('turn.abort takes { turnId }')
        return {turnId: (input as ModInput).turnId}
      }
      case 'tool.check': {
        // Official 2.1.329 reads only tool and input, so other keys pass and are dropped.
        const input = args[0] as ModInput | undefined
        const isObject = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value)
        if (!isObject(input) || typeof input!.tool !== 'string' || input!.tool === '' || !isObject(input!.input))
          throw Object.assign(new Error(`${plugin === undefined ? '' : plugin + ': '}$.tool.check takes { tool, input }: the tool's name and its arguments, an object`), {name:'HooksError'})
        return {tool: input!.tool, input: input!.input}
      }
      case 'fs.read': case 'fs.stat': {
        const options = args[1] === undefined ? {} : args[1]
        if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError(`${op} options must be an object`)
        if (op === 'fs.read') {
          const { as, offset, length } = options as ModInput
          return checkFsPath(op, {
            path: args[0],
            as: as === undefined ? 'text' : as,
            ...(offset === undefined ? {} : { offset }),
            ...(length === undefined ? {} : { length }),
          }, plugin)
        }
        return checkFsPath(op, { path: args[0], resolve: (options as ModInput).resolve === undefined ? false : (options as ModInput).resolve }, plugin)
      }
      case 'fs.exists': return checkFsPath(op, { path: args[0] }, plugin)
      case 'fs.list': return checkFsPath(op, { path: args[0] ?? '.' }, plugin)
      case 'fs.write': {
        if (args.length > 3) throw new TypeError('fs.write takes (path, data, options?)')
        const checked = checkFsPath(op, { path: args[0] }, plugin)
        const data = args[1]
        const ifVersion = readIfVersionOption(op, args[2])
        if (typeof data === 'string') {
          return { ...checked, text: data, ...(ifVersion === undefined ? {} : { ifVersion }) }
        }
        if (data && typeof data === 'object' && !Array.isArray(data) && typeof (data as ModInput).base64 === 'string') {
          const base64 = (data as ModInput).base64 as string
          const bytes = decodeModFsBase64(base64)
          return { ...checked, text: bytes.toString('utf8'), base64, ...(ifVersion === undefined ? {} : { ifVersion }) }
        }
        throw new TypeError('fs.write takes string text or { base64 }')
      }
      case 'fs.remove': {
        if (args.length > 2) throw new TypeError('fs.remove takes (path, options?)')
        const ifVersion = readIfVersionOption(op, args[1])
        return checkFsPath(op, { path: args[0], ...(ifVersion === undefined ? {} : { ifVersion }) }, plugin)
      }
      case 'fs.rename': case 'fs.copy': {
        if (args.length > 2) throw new TypeError(`${op} takes (from, to)`)
        return checkFsPair(op, { from: args[0], to: args[1] }, plugin)
      }
      case 'env.get': return { name: args[0] }
      case 'wasm.compile': {
        // The Worker sends the literal path, or the bytes it copied as base64.
        const source = args[0] as { path?: unknown; base64?: unknown } | undefined
        if (typeof source?.path === 'string' && source.base64 === undefined) return { path: source.path }
        const problem = modWasmBase64Problem(source?.base64)
        if (problem) throw Object.assign(new TypeError(`${plugin}: $.wasm.compile takes a path or bytes (got ${problem})`), {name:'HooksError'})
        return { base64: source!.base64 }
      }
      case 'env.set': return { name: args[0], value: args[1] }
      case 'store.get': {
        if (args.length > 2) throw new TypeError('store.get takes (key, options?)')
        const options = args[1]
        if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) ||
            ((options as ModInput).isVersioned !== undefined && (options as ModInput).isVersioned !== true))) {
          throw new TypeError('store.get options must be { isVersioned: true }')
        }
        return {
          key: args[0],
          ...((options as ModInput | undefined)?.isVersioned === true ? { isVersioned: true } : {}),
        }
      }
      case 'store.delete': {
        if (args.length > 2) throw new TypeError('store.delete takes (key, options?)')
        const ifVersion = readIfVersionOption(op, args[1])
        return { key: args[0], ...(ifVersion === undefined ? {} : { ifVersion }) }
      }
      case 'store.set': {
        if (args.length > 3) throw new TypeError('store.set takes (key, value, options?)')
        const ifVersion = readIfVersionOption(op, args[2])
        return { key: args[0], value: args[1], ...(ifVersion === undefined ? {} : { ifVersion }) }
      }
      case 'state.get': return args[0] as ModInput
      case 'state.set': {
        const opts = args[2]
        if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts)))
          throw new TypeError('state.set options must be an object')
        const { ifVersion, lasts } = (opts ?? {}) as ModInput
        if (lasts !== undefined && lasts !== 'transcript')
          throw new TypeError('state.set lasts must be "transcript"')
        return {
          ...(args[0] as ModInput),
          value: args[1],
          ...(ifVersion !== undefined ? { ifVersion } : {}),
          ...(lasts !== undefined ? { lasts } : {}),
        }
      }
      case 'process.run': return { argv: args[0], ...(args[1] === undefined ? {} : { init: args[1] }) }
      case 'prompt.compose': {
        const input = args[0] === undefined ? {} : args[0]
        if (args.length > 1) throw new TypeError('prompt.compose takes one optional object')
        validateComposeInput(input, true)
        return input as ModInput
      }
      case 'session.compact': {
        const entry = args[0] as ModInput | undefined
        if (entry !== undefined && (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
            entry.instructions !== undefined && typeof entry.instructions !== 'string'))
          throw Object.assign(new Error(`${plugin}: $.session.compact takes { instructions } (a string) or nothing`), {name:'HooksError'})
        return entry?.instructions === undefined ? {} : {instructions:entry.instructions}
      }
      case 'session.send': return modSessionSendArgs(args[0], plugin)
      case 'session.append': return modSessionAppendArgs(args[0], plugin)
      case 'session.usage': {
        const input = args[0] === undefined ? {} : args[0]
        if (args.length > 1) throw new TypeError('session.usage takes one optional object')
        validateModSessionUsageArgs(input)
        return input
      }
      case 'session.authorize': {
        if (args.length) throw new TypeError('session.authorize takes no arguments')
        return {}
      }
      case 'http.fetch': {
        const init = args[1] === undefined ? {} : args[1]
        if (args.length > 2 || !init || typeof init !== 'object' || Array.isArray(init))
          throw new TypeError('http.fetch takes a URL and optional init object')
        return { url: args[0], init }
      }
      case 'mcp.connect':
        if (typeof args[0] !== 'string' || args[0].trim() === '') throw new TypeError('$.mcp.connect takes { server } (a non-empty string)')
        return {server: args[0]}
      case 'mcp.call': {
        const callArgs = args[2] === undefined ? {} : args[2]
        if (args.length > 3 || typeof args[0] !== 'string' || !args[0] || typeof args[1] !== 'string' || !args[1] ||
            !callArgs || typeof callArgs !== 'object' || Array.isArray(callArgs))
          throw new TypeError('mcp.call takes server, tool and optional args')
        return { server: args[0], tool: args[1], args: callArgs }
      }
      case 'settings.read': case 'fs.ancestors': {
        const input = op === 'settings.read' && args[0] === undefined ? {} : args[0]
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError(`${op} args must be an object`)
        return input as ModInput
      }
      case 'config.list':
        if (args.length) throw new TypeError('config.list takes no arguments')
        return {}
      case 'config.set':
        if (args.length !== 1) throw new TypeError('config.set takes { key, value }')
        return args[0] as ModInput
      case 'prompt.fill': {
        const input = args[0]
        if (args.length !== 1 || !input || typeof input !== 'object' || Array.isArray(input) ||
            typeof (input as ModInput).text !== 'string' ||
            ((input as ModInput).mode !== undefined && !['replace', 'append', 'insert'].includes((input as ModInput).mode as string)))
          throw new TypeError('prompt.fill takes { text, mode? }')
        validatePromptDecorations((input as ModInput).decorations)
        return { text: (input as ModInput).text, mode: (input as ModInput).mode ?? 'replace',
          ...((input as ModInput).decorations === undefined ? {} : {decorations:(input as ModInput).decorations}) }
      }
      case 'prompt.submit': {
        const input = args[0]
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            typeof (input as ModInput).text !== 'string')
          throw new TypeError('prompt.submit takes { text, asUser? }')
        if ((input as ModInput).asUser !== undefined && typeof (input as ModInput).asUser !== 'boolean')
          throw new TypeError('prompt.submit asUser must be a boolean')
        const text = (input as ModInput).text as string
        if (!text.trim()) throw new TypeError('prompt.submit requires a non-empty prompt')
        if (text.trimStart().startsWith('/'))
          throw new TypeError('prompt.submit cannot run slash commands; use command.run')
        return {
          text,
          ...((input as ModInput).asUser === true ? { asUser: true } : {}),
        }
      }
      case 'prompt.suggest': {
        const input = args[0]
        if (args.length !== 1 || !input || typeof input !== 'object' || Array.isArray(input) ||
            typeof (input as ModInput).text !== 'string' || Object.keys(input).some(key => key !== 'text'))
          throw new TypeError('prompt.suggest takes { text }')
        return { text: (input as ModInput).text }
      }
      case 'ui.blit': {
        const input = args[0]
        if (args.length !== 1 || !input || typeof input !== 'object' || Array.isArray(input) ||
            typeof (input as ModInput).requestId !== 'string' || !(input as ModInput).requestId ||
            typeof (input as ModInput).key !== 'string' || !(input as ModInput).key ||
            Object.keys(input).some(key => !['requestId', 'key', 'cells', 'source', 'columns', 'rows'].includes(key)))
          throw new TypeError('ui.blit takes { requestId, key, cells|source, columns?, rows? }')
        const cells = (input as ModInput).cells
        const source = (input as ModInput).source
        if ((typeof cells !== 'string') === (source === undefined) ||
            ((input as ModInput).columns !== undefined && !Number.isInteger((input as ModInput).columns)) ||
            ((input as ModInput).rows !== undefined && !Number.isInteger((input as ModInput).rows)))
          throw new TypeError('ui.blit takes exactly one cells or source payload and optional integer dimensions')
        return input as ModInput
      }
      case 'ui.open': case 'ui.close': case 'ui.scroll': case 'ui.focus': case 'command.register': case 'model.fork': return args[0] as ModInput
      case 'model.complete': {
        validateModModelCompleteInput(args[0], plugin)
        return args[0] as ModInput
      }
      case 'model.classify': {
        const input = { text: args[0], labels: args[1], ...(args[2] === undefined ? {} : { options: args[2] }) }
        validateModModelClassifyInput(input, plugin ?? 'mod')
        return input
      }
      case 'ui.ask': return createModUiAskRequest(args, plugin ?? 'mod').input
      case 'ui.log': {
        const options = args[1] === undefined ? {} : args[1]
        if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('ui.log options must be an object')
        const to = (options as ModInput).to === undefined ? 'transcript' : (options as ModInput).to
        if (to !== 'transcript' && to !== 'debug') throw new TypeError('ui.log to must be transcript or debug')
        return { text: args[0], to }
      }
      case 'ui.notify': {
        const options = args[1] as ModInput | undefined
        if (typeof args[0] !== 'string')
          throw Object.assign(new Error(`${plugin}: $.ui.notify takes a string text`), {name:'HooksError'})
        if (options !== undefined && (!options || typeof options !== 'object' || options.title !== undefined && typeof options.title !== 'string'))
          throw Object.assign(new Error(`${plugin}: $.ui.notify title is a string, when given`), {name:'HooksError'})
        validateNotifySchedule(options ?? {})
        return { text: args[0], title: (options?.title as string | undefined) || plugin, ...Object.fromEntries(['key','at','delayMs','untilBack'].filter(k => options?.[k] !== undefined).map(k => [k,options![k]])) }
      }
      case 'ui.toast': {
        const options = args[1] as ModInput | undefined
        return { text: args[0], ...(typeof options?.timeoutMs === 'number' ? { timeoutMs: options.timeoutMs } : {}) }
      }
      case 'ui.copy': {
        const value = args[0] as Partial<ModUiCopyArgs> | undefined
        const input = {text: value?.text, ...(value?.surface === undefined ? {} : {surface: value.surface})}
        validateModUiCopyArgs(input)
        const surface = input.surface ?? attachedSurfaces()[0]
        return {...input, ...(surface === undefined ? {} : {surface})}
      }
      case 'ui.notice': return { tool_use_id: args[0], text: args[1] }
      case 'ui.status': return { text: args[0] }
      case 'ui.invalidate': {
        if (args.length > 2 || !invalidatableEvents.includes(args[0] as string)) throw new TypeError(invalidationError)
        const loop = args[1]
        if (loop !== undefined) {
          if (!loop || typeof loop !== 'object' || Array.isArray(loop) || Object.keys(loop).some(k => k !== 'agentId'))
            throw new TypeError('ui.invalidate loop option must be { agentId?: string }')
          const { agentId } = loop as ModInput
          if (args[0] !== 'tool.offer' && agentId !== undefined)
            throw new TypeError('ui.invalidate agentId is only supported for "tool.offer"')
          if (agentId !== undefined && typeof agentId !== 'string')
            throw new TypeError('ui.invalidate agentId must be a string')
          return agentId === undefined ? { event: args[0] } : { event: args[0], agentId }
        }
        return { event: args[0] }
      }
      case 'ui.place': return {id:(args[0] as ModInput | undefined)?.id}
      case 'prompt.paint': validatePromptPaint(args[0]); return args[0]
      case 'theme.set': validateTheme(args[0]); return args[0]
      case 'theme.clear': return {}
      case 'ui.selection': case 'ui.panes': return {}
      case 'ui.resolve': throw new Error('UI resolve requires an admitted terminal hook')
      case 'session.messages': {
        if (args.length > 1) throw new TypeError('session.messages takes at most one argument')
        const input = args[0] === undefined ? {} : args[0]
        validateModSessionMessagesArgs(input)
        return {...input}
      }
      case 'process.open': {
        const value = args[0]
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value))
          throw new TypeError('process.open takes { argv, cwd?, env? }')
        if ('input' in value && (value as ModInput).input !== undefined)
          throw new TypeError('process.open does not take input; use process.send')
        const normalized: ModInput = {
          argv: Array.isArray((value as ModInput).argv) ? [...((value as ModInput).argv as unknown[])] : (value as ModInput).argv,
          ...((value as ModInput).cwd === undefined ? {} : { cwd: (value as ModInput).cwd }),
          ...((value as ModInput).env === undefined ? {} : {
            env: (value as ModInput).env && typeof (value as ModInput).env === 'object' && !Array.isArray((value as ModInput).env)
              ? { ...((value as ModInput).env as ModInput) }
              : (value as ModInput).env,
          }),
        }
        validateModProcessSpawnRequest(normalized)
        return normalized
      }
      case 'process.send': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.token !== 'string' || value.token === '')
          throw new TypeError('process.send takes { token, text } or { token, base64 }')
        if (value.base64 !== undefined) {
          if (typeof value.base64 !== 'string') throw new TypeError('process.send base64 must be a string')
          const bytes = decodeModFsBase64(value.base64)
          return { token: value.token, text: bytes.toString('utf8'), base64: value.base64 }
        }
        if (typeof value.text === 'string') {
          return { token: value.token, text: value.text }
        }
        throw new TypeError('process.send requires text or base64')
      }
      case 'process.end': case 'process.close': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.token !== 'string' || value.token === '')
          throw new TypeError(`${op} takes { token }`)
        return { token: value.token }
      }
      case 'process.read': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.token !== 'string' || value.token === '')
          throw new TypeError('process.read takes { token, as? }')
        const as = value.as ?? 'text'
        if (as !== 'text' && as !== 'bytes') throw new TypeError('process.read as must be "text" or "bytes"')
        return { token: value.token, as }
      }
      case 'process.signal': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.token !== 'string' || value.token === '')
          throw new TypeError('process.signal takes { token, signal, to? }')
        if (!['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGUSR1', 'SIGUSR2', 'SIGSTOP', 'SIGCONT', 'SIGWINCH'].includes(String(value.signal)))
          throw new TypeError('process.signal requires a supported POSIX signal name')
        const to = value.to ?? 'child'
        if (to !== 'child' && to !== 'group') throw new TypeError('process.signal to must be "child" or "group"')
        return { token: value.token, signal: value.signal, to }
      }
      case 'session.redact': {
        if (args.length !== 1 || typeof args[0] !== 'string')
          throw new TypeError('session.redact takes a string')
        if (args[0].length > MAX_SESSION_REDACT_LENGTH)
          throw Object.assign(new Error(`${plugin}: $.session.redact: text length ${args[0].length} exceeds ${MAX_SESSION_REDACT_LENGTH}`), { name: 'HooksError' })
        return { text: args[0] }
      }
      case 'session.waitUntil': {
        const value = args[0] as ModInput | undefined
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            (value.action !== 'start' && value.action !== 'end') ||
            typeof value.waitId !== 'number' ||
            (value.label !== undefined && typeof value.label !== 'string'))
          throw new TypeError('session.waitUntil takes a PromiseLike and optional { label }')
        return {
          action: value.action,
          waitId: value.waitId,
          ...(value.label === undefined ? {} : { label: value.label }),
        }
      }
      case 'session.load': {
        const entry = args[0] === undefined ? {} : args[0]
        if (args.length > 1 || !entry || typeof entry !== 'object' || Array.isArray(entry) ||
            ((entry as ModInput).id !== undefined && typeof (entry as ModInput).id !== 'string') ||
            ((entry as ModInput).messages !== undefined && !Array.isArray((entry as ModInput).messages)))
          throw Object.assign(new Error(`${plugin}: $.session.load takes { id?, messages? } or nothing`), { name: 'HooksError' })
        return {
          ...((entry as ModInput).id === undefined ? {} : { id: (entry as ModInput).id }),
          ...((entry as ModInput).messages === undefined ? {} : { messages: [...((entry as ModInput).messages as unknown[])] }),
        }
      }
      case 'vcs.detect': case 'vcs.list': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.path !== 'string' || value.path.trim() === '' || value.path.includes('\0'))
          throw new TypeError(`${op} takes { path }`)
        return { path: value.path }
      }
      case 'vcs.diff': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.path !== 'string' || value.path.trim() === '' || value.path.includes('\0') ||
            typeof value.vcs !== 'string' || value.vcs.trim() === '' ||
            (value.base !== 'head' && value.base !== 'default') ||
            (value.paths !== undefined && (!Array.isArray(value.paths) || !value.paths.every(p => typeof p === 'string'))) ||
            (value.isStatOnly !== undefined && typeof value.isStatOnly !== 'boolean'))
          throw new TypeError('vcs.diff takes { path, vcs, base, paths?, isStatOnly? }')
        return {
          path: value.path,
          vcs: value.vcs,
          base: value.base,
          ...(value.paths === undefined ? {} : { paths: [...(value.paths as string[])] }),
          ...(value.isStatOnly === undefined ? {} : { isStatOnly: value.isStatOnly }),
        }
      }
      case 'vcs.isolate': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.name !== 'string' || value.name === '' ||
            typeof value.from !== 'string' || value.from.trim() === '' || value.from.includes('\0') ||
            (value.for !== 'agent' && value.for !== 'session') ||
            (value.base !== 'fresh' && value.base !== 'head') ||
            (value.agentId !== undefined && typeof value.agentId !== 'string') ||
            (value.parentAgentId !== undefined && typeof value.parentAgentId !== 'string'))
          throw new TypeError('vcs.isolate takes { name, from, for, base, agentId?, parentAgentId? }')
        return {
          name: value.name,
          from: value.from,
          for: value.for,
          base: value.base,
          ...(value.agentId === undefined ? {} : { agentId: value.agentId }),
          ...(value.parentAgentId === undefined ? {} : { parentAgentId: value.parentAgentId }),
        }
      }
      case 'vcs.status': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.path !== 'string' || value.path.trim() === '' || value.path.includes('\0') ||
            ['name', 'vcs', 'since', 'agentId'].some(k => value[k] !== undefined && typeof value[k] !== 'string'))
          throw new TypeError('vcs.status takes { path, name?, vcs?, since?, agentId? }')
        return {
          path: value.path,
          ...(value.name === undefined ? {} : { name: value.name }),
          ...(value.vcs === undefined ? {} : { vcs: value.vcs }),
          ...(value.since === undefined ? {} : { since: value.since }),
          ...(value.agentId === undefined ? {} : { agentId: value.agentId }),
        }
      }
      case 'vcs.release': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.path !== 'string' || value.path.trim() === '' || value.path.includes('\0') ||
            typeof value.name !== 'string' || value.name === '' ||
            typeof value.vcs !== 'string' || value.vcs === '' ||
            typeof value.isDiscard !== 'boolean' ||
            typeof value.reason !== 'string' ||
            (value.agentId !== undefined && typeof value.agentId !== 'string'))
          throw new TypeError('vcs.release takes { path, name, vcs, isDiscard, reason, agentId? }')
        return {
          path: value.path,
          name: value.name,
          vcs: value.vcs,
          isDiscard: value.isDiscard,
          reason: value.reason,
          ...(value.agentId === undefined ? {} : { agentId: value.agentId }),
        }
      }
      case 'ui.render': {
        const value = args[0] as ModInput | undefined
        if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof value.plugin !== 'string' || value.plugin === '' ||
            typeof value.component !== 'string' || value.component === '' ||
            (value.requestId !== undefined && typeof value.requestId !== 'string') ||
            !value.props || typeof value.props !== 'object' || Array.isArray(value.props))
          throw new TypeError('ui.render takes { plugin, component, requestId?, props }')
        return {
          plugin: value.plugin,
          component: value.component,
          ...(value.requestId === undefined ? {} : { requestId: value.requestId }),
          props: value.props,
        }
      }
      case 'session.info': case 'session.machine': case 'process.hookEnv':
        if (args.length) throw new TypeError(`${op} takes no arguments`)
        return {}
      case 'ui.cancelNotify': validateNotifyKey(args[0]); return { key: args[0] }
      case 'session.version': return {}
      case 'session.identity': return {}
      case 'agent.limits': case 'agent.list': case 'tool.list': case 'command.list': case 'store.keys': case 'session.cwd': case 'session.root': case 'session.model': case 'session.turns': case 'session.id': case 'session.repo': case 'session.surface': case 'session.surfaces': case 'prompt.read': {
        if (args.length) throw new TypeError(`${op} takes no arguments`)
        return {}
      }
      default: throw new Error(officialCoreCalls.has(op) ? `$.${op} is not available in this build` : `Unsupported host capability ${op}`)
    }
  }

  async function hostCall(owner: Activation, op: string, input: ModInput, signal: AbortSignal | undefined = invocationSignal.getStore(), sentInput?: ModInput): Promise<unknown> {
    const { fs, process, store, settings } = owner.operations
    switch (op) {
      case 'settings.read': return settings.read(input)
      case 'env.get': return owner.operations.env.get(input.name as string)
      case 'env.set': return owner.operations.env.set(input.name as string, input.value as string | undefined)
      case 'fs.read': case 'fs.list': case 'fs.stat': case 'fs.exists': case 'fs.write': case 'fs.remove': case 'fs.rename': case 'fs.copy': case 'fs.ancestors': case 'process.run': {
        if (fsPathEvents.has(op)) checkFsPath(op, input)
        if (fsPairEvents.has(op)) checkFsPair(op, input)
        const combined = createCombinedAbortSignal(signal, {signalB:owner.controller.signal})
        try {
          switch (op) {
            case 'fs.read': return await fs.read(input.path as string, {
              ...(input.as === undefined ? {} : { as: input.as as 'text' | 'bytes' }),
              ...(input.offset === undefined ? {} : { offset: input.offset as number }),
              ...(input.length === undefined ? {} : { length: input.length as number }),
            }, combined.signal)
            case 'fs.ancestors': return await fs.ancestors(input as Parameters<typeof fs.ancestors>[0], combined.signal)
            case 'fs.list': return await fs.list(input.path as string, combined.signal)
            case 'fs.stat': return await fs.stat(input.path as string, { resolve: input.resolve as boolean }, combined.signal)
            case 'fs.exists': return await fs.exists(input.path as string, combined.signal)
            case 'fs.write': {
              if (typeof input.text !== 'string') throw new TypeError('fs.write requires string text')
              let payload: string | { base64: string } = input.text
              if (input.base64 !== undefined) {
                if (typeof input.base64 !== 'string') throw new TypeError('fs.write base64 must be a string')
                const bytes = decodeModFsBase64(input.base64)
                if (bytes.toString('utf8') !== input.text) {
                  throw Object.assign(new Error(`${owner.declaration.name}: $.fs.write: text and base64 do not agree`), { name: 'HooksError' })
                }
                payload = { base64: input.base64 }
              }
              const condition = input.ifVersion === undefined ? undefined : { ifVersion: readIfVersionOption('fs.write', { ifVersion: input.ifVersion })! }
              return await fs.write(input.path as string, payload, condition, combined.signal)
            }
            case 'fs.remove': {
              const condition = input.ifVersion === undefined ? undefined : { ifVersion: readIfVersionOption('fs.remove', { ifVersion: input.ifVersion })! }
              return await fs.remove(input.path as string, condition, combined.signal)
            }
            case 'fs.rename': return await fs.rename(input.from as string, input.to as string, combined.signal)
            case 'fs.copy': return await fs.copy(input.from as string, input.to as string, combined.signal)
            case 'process.run': {
              try {
                return await process.run(input.argv as string[], input.init as Parameters<typeof process.run>[1], combined.signal)
              } catch (error) {
                const code = (error as NodeJS.ErrnoException | null)?.code
                const message = error instanceof Error ? error.message : String(error)
                const detail = error instanceof ModProcessTimeoutError
                  ? `aborted: still running after ${error.timeoutMs}ms`
                  : error instanceof ModProcessTerminationError ? 'failed to terminate process tree'
                  : combined.signal.aborted ? 'aborted'
                  : `failed to start: ${code === undefined ? message : `${code}: ${message}`}`
                throw Object.assign(new Error(`${owner.declaration.name}: $.process.run(${(input.argv as string[])[0]}) ${detail}`), { name: 'HooksError' })
              }
            }
          }
        } catch (error) {
          if (combined.signal.aborted) throw error
          const code = (error as NodeJS.ErrnoException | null)?.code
          if (fsPathEvents.has(op) && typeof code === 'string')
            throw Object.assign(new Error(`${owner.declaration.name}: $.${op}(${String(input.path)}) failed: ${code}`), {name:'HooksError', code})
          if (fsPairEvents.has(op) && typeof code === 'string')
            throw Object.assign(new Error(`${owner.declaration.name}: $.${op}(${String(input.from)}, ${String(input.to)}) failed: ${code}`), {name:'HooksError', code})
          throw error
        } finally { combined.cleanup() }
      }
      case 'store.get': return input.isVersioned === true
        ? store.get(input.key as string, { isVersioned: true })
        : store.get(input.key as string)
      case 'store.set': return input.ifVersion === undefined
        ? store.set(input.key as string, input.value)
        : store.set(input.key as string, input.value, { ifVersion: readIfVersionOption('store.set', { ifVersion: input.ifVersion })! })
      case 'store.delete': return input.ifVersion === undefined
        ? store.delete(input.key as string)
        : store.delete(input.key as string, { ifVersion: readIfVersionOption('store.delete', { ifVersion: input.ifVersion })! })
      case 'store.keys': return store.keys()
      case 'session.authorize': return owner.operations.session.authorize()
      case 'http.fetch': {
        const combined = createCombinedAbortSignal(invocationSignal.getStore(), { signalB: owner.controller.signal })
        try {
          return await owner.operations.http.fetch(
            input.url as string,
            input.init as Parameters<typeof owner.operations.http.fetch>[1],
            combined.signal,
          )
        } finally { combined.cleanup() }
      }
      case 'ui.open': {
        if (owner.state !== 'active') throw new Error('Mod UI activation is retired')
        const context = uiContext.getStore()
        const origin: ModUiOrigin = context?.person && context.active !== false ? { kind: 'person' } : { kind: 'plugin', name: owner.declaration.name }
        const presentation = binding?.surface === 'terminal' && binding.isInteractive && services.uiPresentation
          ? services.uiPresentation()
          : {columns: 1, rows: 1, isFullscreen: false, composerEmpty: true, hasDialog: false, keyboardOwned: false, headless: true as const}
        const opened = await ui.open(owner, input as ModUiOpenArgs, origin, presentation) as { isPlaced: boolean; reason?: string }
        if (!opened.isPlaced || attachedSurfaces().length > 0) return opened
        return {isPlaced: false, reason: 'no-surface: no surface is attached ($.session.surfaces() is empty)'}
      }
      case 'ui.close': {
        if (owner.state !== 'active') throw new Error('Mod UI activation is retired')
        const result = await ui.close(owner, input.id as string, { kind: 'plugin' })
        if (result && typeof (result as { deny?: string }).deny === 'string') throw new Error((result as { deny: string }).deny)
        return result
      }
      case 'ui.blit': {
        if (owner.state !== 'active') throw new Error('Mod UI activation is retired')
        return ui.blit(owner, input as Parameters<typeof ui.blit>[1])
      }
      case 'ui.focus': {
        if (owner.state !== 'active') throw new Error('Mod UI activation is retired')
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            typeof input.requestId !== 'string' || !input.requestId ||
            typeof input.key !== 'string' || !input.key)
          throw new TypeError('ui.focus takes { requestId, key }')
        if (!attachedSurfaces().includes('terminal')) {
          const abovePrompt = owner.environment.registrations.some(registration => matchesModEventPattern(registration.event, 'ui.render') && (registration.matcher?.component === undefined || matchesRenderMatcher({component:registration.matcher.component}, {component:'AbovePrompt'})))
          return remoteFocus.focus({plugin:owner.declaration.name,tier:owner.declaration.tier}, {requestId:input.requestId,key:input.key}, abovePrompt, invocationSignal.getStore(), capabilityContext.getStore()?.next.event)
        }
        return ui.focus(owner, {
          requestId: input.requestId,
          element: input.key,
          origin: { kind: 'plugin', name: owner.declaration.name },
        })
      }
      case 'ui.scroll': {
        if (owner.state !== 'active') throw new Error('Mod UI activation is retired')
        if (!input || typeof input !== 'object' || Array.isArray(input))
          throw new TypeError('ui.scroll takes an object')
        const target = input.to
        const site = input.in
        const block = input.block
        const edge: 'start' | 'end' | undefined = target === 'start' || target === 'end' ? target : undefined
        const targetRequestId = target && typeof target === 'object' && !Array.isArray(target) &&
          typeof (target as ModInput).requestId === 'string' &&
          (target as ModInput).requestId !== '' && !Object.hasOwn(target, 'key')
          ? (target as ModInput).requestId as string
          : undefined
        const key = target && typeof target === 'object' && !Array.isArray(target) &&
          typeof (target as ModInput).key === 'string' &&
          (target as ModInput).key !== '' && !Object.hasOwn(target, 'requestId')
          ? (target as ModInput).key as string
          : undefined
        if ((!edge && targetRequestId === undefined && key === undefined) ||
            edge && (typeof site !== 'string' || !site) ||
            site !== undefined && (typeof site !== 'string' || !site) ||
            block !== undefined && !['start', 'center', 'end', 'nearest'].includes(block as string))
          throw new TypeError('ui.scroll takes { to, in?, block? }')
        const request = {
          ...(typeof site !== 'string' ? {} : { requestId: site }),
          ...(targetRequestId === undefined ? {} : { targetRequestId }),
          ...(key === undefined ? {} : { key }),
          ...(edge === undefined ? {} : { edge }),
          ...(block === undefined ? {} : { block: block as 'start' | 'center' | 'end' | 'nearest' }),
          origin: { kind: 'plugin' as const, name: owner.declaration.name },
        }
        if (binding?.surface !== 'terminal') {
          const abovePrompt = owner.environment.registrations.some(registration =>
            matchesModEventPattern(registration.event, 'ui.render') &&
            (registration.matcher?.component === undefined || matchesRenderMatcher({component:registration.matcher.component}, {component:'AbovePrompt'})))
          return remoteScroll.reveal({plugin:owner.declaration.name,tier:owner.declaration.tier}, request, abovePrompt)
        }
        return ui.reveal(owner, request)
      }
      case 'ui.invalidate':
        if (owner.state !== 'active') throw new Error('Mod UI activation is retired')
        if (!invalidatableEvents.includes(input.event as string)) throw new TypeError(invalidationError)
        if (input.event === 'config.describe') {
          config.invalidate()
          return undefined
        }
        if (input.event === 'command.describe') {
          commands.invalidateDescriptions()
          return undefined
        }
        if (input.event === 'tool.describe') {
          descriptionCache.value = new WeakMap()
          return undefined
        }
        if (input.event === 'tool.list') {
          toolOfferCache.value = new TrackedToolOfferWeakMap()
          return undefined
        }
        if (input.event === 'tool.offer') {
          toolOfferCache.value.invalidateAgent(input.agentId as string | undefined)
          return undefined
        }
        if (input.event === 'ui.offer') {
          uiOfferCache = new Map()
          return undefined
        }
        if (input.event === 'prompt.section') {
          sectionCache = new Map()
          return undefined
        }
        if (input.event === 'prompt.attachment') {
          attachmentCache = new Map()
          return undefined
        }
        if (input.event === 'prompt.context') {
          contextCache = new Map()
          contextBoundaries = new Map()
          return undefined
        }
        void ui.invalidate(owner, input.event as string).catch(error => diagnostic(owner.declaration.name, 'ui.invalidate', error))
        return undefined
      case 'ui.toast':
        if (owner.state !== 'active') throw new Error('Mod UI activation is retired')
        toast(owner.declaration.name, input)
        return undefined
      case 'ui.notice': {
        if (typeof input.tool_use_id !== 'string' || input.tool_use_id === '')
          throw new TypeError('$.ui.notice takes the tool_use_id of an open call')
        if (input.text !== undefined && typeof input.text !== 'string')
          throw new TypeError('$.ui.notice takes text or undefined')
        if (owner.state !== 'active') throw new Error('Mod UI activation is retired')
        const problem = toolNotices.set(input.tool_use_id, owner.declaration.name, input.text as string | undefined)
        if (problem) throw new Error(`${owner.declaration.name}: $.ui.notice: ${input.tool_use_id} refused: ${problem}`)
        return undefined
      }
      case 'ui.log': case 'ui.status': {
        if (typeof input.text !== 'string' && !(op === 'ui.status' && input.text === undefined)) throw new Error(`${op} requires text`)
        if (owner.state !== 'active') throw new Error('Mod UI activation is retired')
        if (op === 'ui.log') {
          if (!services.uiLog) throw new Error('UI log is unavailable on this host')
          if (input.to !== 'transcript' && input.to !== 'debug') throw new TypeError('ui.log to must be transcript or debug')
          if (owner.uiPublished) services.uiLog(owner.declaration.name, input.text as string, input.to)
          else (owner.uiLogs ??= []).push({ text: input.text as string, to: input.to })
        } else {
          if (!services.uiStatus) throw new Error('UI status is unavailable on this host')
          owner.uiStatus = { text: input.text as string | undefined }
          if (owner.uiPublished) services.uiStatus(owner.declaration.name, owner.uiStatus.text)
        }
        return undefined
      }
      case 'tool.register': {
        if (!binding) throw new Error('tool.register requires a bound session')
        if (owner.state !== 'active') throw new Error('Tool registration belongs to a retired activation')
        return tools.register(owner, input as ModToolSpec, registrationDisposeCapture.getStore())
      }
      case 'ui.copy': {
        validateModUiCopyArgs(input)
        const {text, surface} = input
        const plugin = owner.declaration.name
        if (!surface || !attachedSurfaces().includes(surface)) {
          logForDebugging(`[Mods:${plugin}] ui.copy: no surface draws (${surface ?? 'none attached'}); nothing copied`)
          return {isCopied: false, reason: 'no-surface'}
        }
        if (surface !== 'terminal' && text.length > 1000000 || !services.uiCopy) {
          logForDebugging(`[Mods:${plugin}] ui.copy: ${text.length} chars to ${surface}; no clipboard took it`)
          return {isCopied: false, reason: 'no-clipboard'}
        }
        const combined = createCombinedAbortSignal(invocationSignal.getStore() ?? owner.controller.signal, {signalB: owner.controller.signal})
        try {
          combined.signal.throwIfAborted()
          return await services.uiCopy({text, surface}, plugin, combined.signal)
        } finally { combined.cleanup() }
      }
      case 'ui.selection': return services.uiSelection?.()
      case 'session.identity': {
        const plugin = owner.declaration.name
        const identity = services.sessionIdentity?.(owner.declaration.storageId)
        if (identity) return identity
        logForDebugging(`[Mods] $.session.identity (${plugin}): refused; not a plugin managed settings enable and name the source of`)
        return { deny: `$.session.identity answers only a mod that managed settings enable and that is loaded in place from a source they name; ${plugin} is not one` }
      }
      case 'ui.notify': {
        const plugin = owner.declaration.name
        const text = input.text as string
        const frame = attachedClients.size > 0 && !binding?.surface
          ? modNotifyFrame(input, plugin, owner.declaration.storageId, sentInput !== undefined && !isDeepStrictEqual(input,sentInput)) : undefined
        const channel = binding && !stopped && !ending && owner.state === 'active' && services.uiNotify
          ? await services.uiNotify({ message: text, title: (input.title as string | undefined) || plugin, notificationType: 'plugin_notification' }, frame)
          : 'no_surface'
        if (channel === 'client') owner.notifiedClient = true
        if (channel === 'error') throw Object.assign(new Error(`${plugin}: $.ui.notify: the channel's write failed`), {name:'HooksError'})
        const result = ['iterm2', 'iterm2_with_bell', 'kitty', 'ghostty', 'terminal_bell','client'].includes(channel)
          ? { isSent: true, channel }
          : { isSent: false, reason: channel === 'disabled' ? 'disabled' : channel === 'no_surface' ? 'no-surface' : 'no-channel' }
        logForDebugging(`[Mods] $.ui.notify (${plugin}): ${text.length} chars: ${result.isSent ? `sent by ${channel}` : result.reason}`)
        return result
      }
      case 'theme.set': {
        if (owner.state !== 'active') throw new Error('theme.set belongs to a retired activation')
        const drawn = [...attachedClients.values()].some(c => (c.surface === 'desktop' || c.surface === 'mobile') && c.draws?.includes('Theme'))
        return theme.set(owner,owner.declaration.name,input,drawn)
      }
      case 'theme.clear': return theme.clear()
      case 'ui.place': {
        const surfaces = attachedSurfaces()
        return placed.place(owner.declaration.name,input.id,services.rawMessages?.(),
          surfaces.some(s => s === 'terminal' || s === 'desktop' || s === 'mobile') ? undefined :
            surfaces.length ? 'no attached surface draws placed rows yet' : 'no-surface: no surface is attached ($.session.surfaces() is empty)')
      }
      case 'ui.panes': return ui.panes(owner)
      case 'agent.limits': return { concurrent: getMaxConcurrentSubagents(), depth: getMaxSubagentDepth(), isBackgroundEnabled: !isEnvTruthy(globalThis.process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS) }
      case 'agent.list': {
        if (!services.tasks) throw new Error('Agent session state is unavailable on this host')
        return listModAgents(services.tasks(), services.agentNames?.(), {
          cwd: services.cwd?.() ?? binding?.cwd ?? globalThis.process.cwd(),
          viewingAgentTaskId: services.viewingAgentTaskId?.(),
        })
      }
      case 'agent.register': {
        if (!binding) throw new Error('agent.register requires a bound session')
        if (owner.state !== 'active') throw new Error('Agent registration belongs to a retired activation')
        return agents.register(owner, input, registrationDisposeCapture.getStore())
      }
      case 'command.register': return commands.register(owner, input as ModCommandSpec, registrationDisposeCapture.getStore())
      case 'command.list': return (await commands.describe([...(services.commands?.() ?? [])])).map(command => {
        const owner = commands.ownerOf(command) as Activation | undefined
        const plugin = owner?.declaration.name ?? (command.type === 'prompt' ? command.pluginInfo?.pluginManifest.name : undefined)
        const source = owner || command.loadedFrom === 'plugin'
          ? 'plugin'
          : command.type !== 'prompt'
            ? command.loadedFrom === 'mcp' ? 'mcp' : 'builtin'
            : command.source === 'builtin' || command.source === 'bundled'
              ? 'builtin'
              : command.source === 'plugin' || command.source === 'mcp' ? command.source : 'user'
        return {
          name: getCommandName(command), description: command.description, source,
          ...(plugin === undefined ? {} : { plugin }),
        }
      })
      case 'session.info': return modSessionInfo()
      case 'session.machine': return modSessionMachine()
      case 'process.hookEnv': {
        if (!binding) throw new Error('process.hookEnv requires a bound session')
        return modProcessHookEnv(binding, services.root?.() ?? binding.cwd, owner.declaration.pluginRoot, owner.declaration.storageId)
      }
      case 'ui.cancelNotify': return { isSent: Boolean(attachedClients.size && !binding?.surface && services.uiCancelNotify?.({plugin:owner.declaration.name,source:owner.declaration.storageId,key:input.key as string})) }
      case 'session.version': {
        const version = typeof MACRO !== 'undefined' ? MACRO.VERSION : '0.0.0-dev'
        // Match analytics' version_base and use the same embedded build stamp.
        const base = version.match(/^\d+\.\d+\.\d+(?:-[a-z]+)?/)?.[0]
        const builtAt = typeof MACRO !== 'undefined' ? MACRO.BUILD_TIME || undefined : undefined
        return { version, ...(base === undefined ? {} : { base }), ...(builtAt === undefined ? {} : { builtAt }) }
      }
      case 'process.open': {
        const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
        try {
          const opened = await process.open(input as Parameters<typeof process.open>[0], combined.signal)
          return { token: opened.token, ...(opened.pid === undefined ? {} : { pid: opened.pid }) }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | null)?.code
          const message = error instanceof Error ? error.message : String(error)
          const detail = combined.signal.aborted
            ? 'aborted'
            : `failed to start: ${code === undefined ? message : `${code}: ${message}`}`
          throw Object.assign(new Error(`${owner.declaration.name}: $.process.open(${(input.argv as string[])[0]}) ${detail}`), { name: 'HooksError' })
        } finally { combined.cleanup() }
      }
      case 'process.send': {
        if (typeof input.text !== 'string') throw new TypeError('process.send requires string text')
        let useBase64 = false
        if (input.base64 !== undefined) {
          if (typeof input.base64 !== 'string') throw new TypeError('process.send base64 must be a string')
          const bytes = decodeModFsBase64(input.base64)
          if (bytes.toString('utf8') !== input.text) {
            throw Object.assign(new Error(`${owner.declaration.name}: $.process.send: text and base64 do not agree`), { name: 'HooksError' })
          }
          useBase64 = true
        }
        const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
        try {
          await process.send(
            useBase64
              ? { token: input.token as string, base64: input.base64 as string }
              : { token: input.token as string, text: input.text },
            combined.signal,
          )
          return undefined
        } finally { combined.cleanup() }
      }
      case 'process.end': {
        const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
        try {
          await process.end({ token: input.token as string }, combined.signal)
          return undefined
        } finally { combined.cleanup() }
      }
      case 'process.read': {
        const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
        try {
          return await process.read(
            { token: input.token as string, as: (input.as as 'text' | 'bytes' | undefined) ?? 'text' },
            combined.signal,
          )
        } finally { combined.cleanup() }
      }
      case 'process.signal': {
        const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
        try {
          await process.signal(
            {
              token: input.token as string,
              signal: input.signal as string,
              to: (input.to as 'child' | 'group' | undefined) ?? 'child',
            },
            combined.signal,
          )
          return undefined
        } finally { combined.cleanup() }
      }
      case 'process.close': {
        const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
        try {
          await process.close({ token: input.token as string }, combined.signal)
          return undefined
        } finally { combined.cleanup() }
      }
      case 'session.redact': {
        if (typeof input.text !== 'string') throw new TypeError('session.redact requires string text')
        if (input.text.length > MAX_SESSION_REDACT_LENGTH)
          throw Object.assign(new Error(`${owner.declaration.name}: $.session.redact: text length ${input.text.length} exceeds ${MAX_SESSION_REDACT_LENGTH}`), { name: 'HooksError' })
        return redactModCredentials(input.text)
      }
      case 'session.cwd': case 'session.root': case 'session.id':
        if (!binding) throw new Error('Module session is not bound')
        return op === 'session.cwd' ? services.cwd?.() ?? binding.cwd
          : op === 'session.root' ? services.root?.() ?? binding.cwd : binding.sessionId
      case 'session.repo': {
        if (!binding) throw new Error('Module session is not bound')
        const cwd = services.cwd?.() ?? binding.cwd
        const ctx = capabilityContext.getStore()
        const snap = ctx?.snapshot ?? active
        const tbl = ctx?.table ?? nouns
        const hasVcsDetectHooks =
          [...hostHooks].some(h => matchesModEventPattern(h.registration.event, 'vcs.detect')) ||
          snap.some(item => item.environment.registrations.some(reg => matchesModEventPattern(reg.event, 'vcs.detect')))
        if (hasVcsDetectHooks) {
          const absPath = resolve(cwd)
          const detected = await dispatch(
            'vcs.detect',
            { path: absPath },
            async (rewritten, sig) => vcsHost.detect(rewritten.path as string, sig),
            snap,
            tbl,
            {
              signal,
              ...(ctx?.active && ctx.hook
                ? {
                    callerChain: appendModCallerChain(ctx.callerChain, {
                      plugin: ctx.hook.plugin,
                      registration: ctx.hook.registrationId,
                    }),
                  }
                : {}),
            },
          ) as VcsWorkingCopy | null
          if (!detected) return null
          return {
            root: detected.mainRoot ?? detected.root,
            remote: stripVcsRemoteCredentials(detected.remote),
            internal: false,
            name: null,
          }
        }
        const root = findCanonicalGitRootFresh(cwd)
        if (!root) return null
        return { root, remote: await getOriginRemoteUrlFresh(cwd), internal: false, name: null }
      }
      case 'session.surface': return attachedSurfaces()[0] ?? null
      case 'session.surfaces': return attachedSurfaces()
      case 'session.model':
        if (!services.model) throw new Error('Session model is unavailable on this host')
        return services.model()
      case 'session.turns':
        if (!services.turns) throw new Error('Session turn count is unavailable on this host')
        return services.turns()
      case 'turn.abort': {
        if (typeof input.turnId !== 'string') throw new TypeError('turn.abort takes { turnId }')
        if (!publicTurn || input.turnId !== publicTurn.turnId)
          throw new Error(`Cannot abort turn ${input.turnId}; running turn is ${publicTurn?.turnId ?? 'none'}`)
        if (!publicTurn.abort) throw new Error(`Turn ${publicTurn.turnId} has no running model request`)
        publicTurn.abort()
        return undefined
      }
      case 'session.messages': {
        validateModSessionMessagesArgs(input)
        const read = (rows: readonly Message[]) => readModSessionPage(rows, input, [...(services.tools?.() ?? [])], trackedAgents())
        if (input.agentId !== undefined) {
          const denied = {deny:`No readable conversation for agent ${input.agentId} in this session`}
          const entry = !excludedConversations.has(input.agentId) && conversations.get(input.agentId)
          if (!entry) {
            if (excludedConversations.has(input.agentId) || !binding || ending || stopped) return denied
            const current = binding
            const saved = await services.agentMessages?.(input.agentId,current.sessionId)
            if (!saved || binding !== current || ending || stopped) return denied
            return read(saved)
          }
          if (entry.messages) return read(entry.messages())
          if (input.last !== undefined || input.after !== undefined) {
            const current = binding
            const saved = current && await services.agentMessages?.(input.agentId,current.sessionId)
            if (binding !== current || conversations.get(input.agentId) !== entry || ending || stopped) return denied
            if (saved) return read(saved)
            if (input.as === 'api') return structuredClone(rangedApiPage(entry.api ?? [], input.last!, m =>
              m.role === 'user' && !m.content.some(b => b.type === 'tool_result')))
            const rows = entry.rows ?? []
            const index = input.after === undefined ? -1 : rows.findIndex(row => row.uuid === input.after)
            if (input.after !== undefined && index < 0) return {deny:`No readable anchor ${input.after} in this conversation`}
            return structuredClone(input.after === undefined ? rows.slice(-input.last!) : rows.slice(index + 1))
          }
          return structuredClone(input.as === 'api' ? entry.api ?? [] : (entry.rows ?? []).map(({uuid: _uuid,...row}) => row))
        }
        if (services.rawMessages) return read(services.rawMessages())
        if (input.last !== undefined || input.after !== undefined) return {deny: `No readable raw conversation for ${input.after ?? 'the requested range'}`}
        if (input.as === 'api') throw new Error('Raw session messages are unavailable on this host')
        const messages = services.messages
        if (!messages) throw new Error('Session messages are unavailable on this host')
        return messages()
      }
      case 'prompt.read': {
        const box = await services.prompt?.()?.read() ?? emptyPromptBox()
        validatePromptBox(box)
        return structuredClone(box)
      }
      default: throw new Error(officialCoreCalls.has(op) ? `$.${op} is not available in this build` : `Unsupported host capability ${op}`)
    }
  }

  async function dispatchState(op: string, input: ModInput, snapshot: readonly Activation[], table: Nouns,
    options: ModDispatchOptions & { origin: ModOrigin; coreOverride?: (rewritten: ModInput) => Promise<unknown> }) {
    const received = op === 'state.set'
      ? Object.freeze({ ...input, previous: Object.hasOwn(input, 'previous') ? input.previous : state.previous({
        plugin: input.plugin as string,
        key: input.key as string,
        ...(input.id === undefined ? {} : { id: input.id as string }),
      }) })
      : input
    return await dispatch(
      op,
      received,
      options.coreOverride ?? (async rewritten => op === 'state.get'
        ? state.get(rewritten as never)
        : state.set(options.origin.plugin, rewritten as never)),
      snapshot,
      table,
      {
        ...options,
        validateInput: (rewritten, original) => {
          if (rewritten.plugin !== original.plugin || rewritten.key !== original.key ||
              rewritten.id !== original.id)
            throw new Error(`${op} cannot rewrite plugin, key or id`)
          if (op === 'state.set') {
            if (rewritten.ifVersion !== original.ifVersion || !isDeepStrictEqual(rewritten.previous, original.previous))
              throw new Error('state.set cannot rewrite ifVersion or previous')
            if (rewritten.lasts !== undefined && (rewritten.lasts !== 'transcript' || original.lasts !== 'transcript'))
              throw new Error('state.set cannot add or change lasts')
          }
        },
        ...(op === 'state.set' ? {
          validateResult: (result: unknown, nextResults: readonly unknown[]) => {
            if (typeof (result as ModInput)?.deny === 'string' && nextResults.some(v => typeof (v as ModInput)?.deny !== 'string')) {
              throw new Error('state.set cannot deny after next() was answered')
            }
          },
          restoreInput: (rewritten: ModInput, original: ModInput) => ({
            ...rewritten,
            ...(!Object.hasOwn(rewritten, 'ifVersion') && original.ifVersion !== undefined ? { ifVersion: original.ifVersion } : {}),
            ...(!Object.hasOwn(rewritten, 'previous') ? { previous: original.previous } : {}),
          }),
        } : {}),
      },
    ) as { value?: unknown; deny?: string } & Record<string, unknown>
  }

  function engineFor(owner: Activation, snapshot: readonly Activation[], table: Nouns, lease: CapabilityLease, dynamic = false): Record<string, unknown> {
    const scope = () => {
      if (!dynamic) return { snapshot, table, lease }
      const entered = capabilityContext.getStore()
      const invocation = invocationSignal.getStore()
      if (entered?.active && !invocation?.aborted) entered.next?.signal.throwIfAborted()
      const ui = uiContext.getStore()
      const current = entered?.active && !invocation?.aborted ? entered : ui?.active !== false ? ui : undefined
      if (current)
        return { snapshot: current.snapshot, table: current.table, lease: { entries: 1 } }
      const published = owner.engineScope
      return published && owner.state === 'active'
        ? { snapshot: published.snapshot, table: published.table, lease: { entries: 1 } }
        : { snapshot: active, table: nouns, lease: { entries: 0 } }
    }
    const clock = createModClockBridge({
      now: async () => {
        const {snapshot,table,lease}=scope()
        checkCall(owner, 'clock.now', table, lease)
        const caller = capabilityContext.getStore()
        const resumeBudget = pauseModBudget(caller?.active ? caller.next : undefined)
        try {
          const result = await dispatch('clock.now', {}, async () => ({ value: Date.now() }), snapshot, table, {
            origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
          }) as { value: number; deny?: string }
          if (typeof result.deny === 'string') throw new Error(result.deny)
          return result.value
        } finally { resumeBudget?.() }
      },
      wait: async (kind, ms, id) => {
        const {snapshot,table,lease}=scope()
        checkCall(owner, `clock.${kind}`, table, lease)
        if (!Number.isFinite(ms) || ms < 0 || (kind === 'every' && ms < 1)) throw new Error('Invalid clock duration')
        if (owner.state === 'retiring' && kind !== 'sleep') throw new Error('Module timer belongs to a retired activation')
        const result = await withReference(owner, () => dispatch(`clock.${kind}`, { ms }, async input => {
          if (typeof input.ms !== 'number' || !Number.isFinite(input.ms) || input.ms < 0 || (kind === 'every' && input.ms < 1)) throw new Error('Invalid clock duration')
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => { owner.waits.delete(id); resolve() }, input.ms as number)
            timer.unref?.()
            owner.waits.set(id, { kind, timer, reject })
          })
          return { value: undefined }
        }, snapshot, table, { origin: { plugin: owner.declaration.name, tier: owner.declaration.tier } })) as { value?: undefined; deny?: string }
        if (typeof result.deny === 'string') throw new Error(result.deny)
      },
      cancel: id => cancelWait(owner, id),
      run: async (callback, kind) => {
        const {snapshot,table,lease}=scope()
        checkCall(owner, `clock.${kind}`, table, lease)
        if (owner.state !== 'active' && !(owner.state === 'candidate' && lease.building)) throw new Error('Module timer belongs to a retired activation')
        // Pin this generation and consult the scheduling frame until its receipt settles.
        for (const item of snapshot) item.references++
        lease.entries++
        const parent = capabilityContext.getStore()
        const entered={snapshot,table,active:true,
          get callerChain() { return parent?.active ? parent.callerChain : undefined },
          get hook() { return parent?.active && parent.hook?.plugin === owner.declaration.name ? parent.hook : undefined },
          get callbackOwner() { return parent?.active && parent.hook?.plugin === owner.declaration.name ? undefined : owner.declaration.name },
          get next() { return parent?.active ? parent.next : undefined },
        }
        try { return await capabilityContext.run(entered, () => uiContext.run({ snapshot, table, person: false }, () => withReference(owner, callback))) }
        finally {
          entered.active=false
          lease.entries--
          for (const item of snapshot) {
            item.references--
            if (item.state === 'retiring' && item.references === 0) await disposeActivation(item)
          }
        }
      },
    })
    async function readPromptForCaller(
      caller: Activation,
      captured: readonly Activation[],
      interfaceTable: Nouns,
    ) {
      if (!caller.declaration.calls.includes('prompt.read')) return emptyPromptBox()
      checkCall(caller, 'prompt.read', interfaceTable, lease)
      if (!composerBound()) return emptyPromptBox()
      const result = await withReference(caller, () => dispatch(
        'prompt.read',
        {},
        async () => {
          const box = await services.prompt?.()?.read() ?? emptyPromptBox()
          validatePromptBox(box)
          return { value: structuredClone(box) }
        },
        captured,
        interfaceTable,
        {
          signal: invocationSignal.getStore(),
          origin: { plugin: caller.declaration.name, tier: caller.declaration.tier },
        },
      )) as { value?: unknown; deny?: string }
      if (typeof result.deny === 'string') return emptyPromptBox()
      validatePromptBox(result.value)
      return structuredClone(result.value)
    }

    const result: Record<string, unknown> = table.clock ? { clock } : {}
    for (const [noun, methods] of Object.entries(table)) {
      if (noun === 'clock') continue
      if (noun === 'plugin') {
        result.plugin = Object.freeze({ name: owner.declaration.name, root: owner.declaration.pluginRoot })
        continue
      }
      let step: ((input: ModInput) => ModHookStream) | undefined
      if (noun === 'turn' && methods.step === hostIdentity) {
        step = createModStreamBridge((input: ModInput) => {
          const { snapshot, table, lease } = scope()
          checkCall(owner, 'turn.step', table, lease)
          const core = testing
            // eslint-disable-next-line require-yield -- A rejecting terminal emits no chunks.
            ? async function* () { throw new Error('Unhandled plugin test event: turn.step') }
            : turnStepCore.getStore()
          if (!core) throw new Error('turn.step model request is unavailable outside a model step')
          const caller = capabilityContext.getStore()
          const source = stream('turn.step', input, core, snapshot, table, {
            signal: invocationSignal.getStore(), origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
          })
          const pull = async (method: 'next' | 'return' | 'throw', value?: unknown) => {
            const resume = pauseModBudget(caller?.active ? caller.next : undefined)
            try { return await source[method](value as never) } finally { resume?.() }
          }
          return { next: () => pull('next'), return: (value: unknown) => pull('return', value), throw: (error: unknown) => pull('throw', error), result: source.result, [Symbol.asyncIterator]() { return this } }
        })
      }
      const wrapped: Record<string, (...args: unknown[]) => unknown> = {}
      for (const [method, bound] of Object.entries(methods)) wrapped[method] = async (...args) => {
        const {snapshot,table,lease}=scope()
        const op = `${noun}.${method}`
        // Official 2.1.329's $.tool.call checks its input before it reaches the host.
        if (op === 'tool.call') {
          const call = args[0] as ModInput | undefined
          if (call === null || typeof call !== 'object' || Array.isArray(call))
            throw Object.assign(new Error(`${owner.declaration.name}: $.tool.call: input must be an object`), {name:'HooksError'})
          if (typeof call.tool !== 'string' || call.tool.length === 0)
            throw Object.assign(new Error(`${owner.declaration.name}: $.tool.call takes the event's input: { tool, ...args }`), {name:'HooksError'})
        }
        checkCall(owner, op, table, lease)
        const fn=noun === 'telemetry' ? hostIdentity : (dynamic ? table[noun]?.[method] : bound)!
        const ask = fn === hostIdentity && op === 'ui.ask' ? createModUiAskRequest(args, owner.declaration.name) : undefined
        const input = ask?.input ?? (fn === hostIdentity ? hostInput(op, args, owner.declaration.name) : args[0] ?? {})
        if (fn === hostIdentity && ['process.send', 'process.end', 'process.read', 'process.signal', 'process.close'].includes(op)) {
          const childSubject = owner.operations.process.getHeldChildSubject((input as ModInput).token)
            ?? (testing ? Object.freeze({ argv: Object.freeze([]), cwd: services.cwd?.() ?? binding?.cwd ?? globalThis.process.cwd() }) : undefined)
          if (!childSubject) {
            throw Object.assign(new Error(`${owner.declaration.name}: $.${op}: unknown or closed child process token "${String((input as ModInput).token)}"`), { name: 'HooksError' })
          }
          ;(input as Record<string, unknown>).subject = childSubject
        }
        if (fn === hostIdentity && op.startsWith('vcs.')) {
          const vcsBaseCwd = services.cwd?.() ?? binding?.cwd ?? globalThis.process.cwd()
          if (op === 'vcs.isolate') {
            ;(input as Record<string, unknown>).from = sanitizeVcsPath(vcsBaseCwd, (input as ModInput).from, op)
          } else {
            ;(input as Record<string, unknown>).path = sanitizeVcsPath(vcsBaseCwd, (input as ModInput).path, op)
          }
        }
        if (op === 'env.get' || op === 'env.set') {
          const name = (input as ModInput).name
          const allowed = owner.declaration.env?.[op === 'env.get' ? 'reads' : 'writes']
          if (typeof name !== 'string' || !allowed?.includes(name))
            throw new Error(`Module environment name ${String(name)} is absent from scan for ${op}`)
        }
        if (op === 'state.get' || op === 'state.set') {
          const ref = input as { plugin?: unknown; key?: unknown; lasts?: unknown }
          const allowed = owner.declaration.state?.[op === 'state.get' ? 'reads' : 'writes']
          if (typeof ref.plugin !== 'string' || typeof ref.key !== 'string' ||
              !allowed?.some(entry => entry.plugin === ref.plugin && entry.key === ref.key))
            throw new Error(`Module state reference ${String(ref.plugin)} ${String(ref.key)} is absent from scan for ${op}`)
          if (op === 'state.set' && ref.lasts !== undefined &&
              !owner.declaration.state?.kept?.some(entry => entry.plugin === ref.plugin && entry.key === ref.key)) {
            throw new Error(`Module state reference ${String(ref.plugin)} ${String(ref.key)} is absent from scan for state.set lasts: "transcript"`)
          }
        }
        const customCallOptions = fn !== hostIdentity && args.length >= 2 ? args[1] : undefined
        if (fn !== hostIdentity && (
          args.length > 2 ||
          typeof input !== 'object' || input === null || Array.isArray(input) ||
          (customCallOptions !== undefined && (typeof customCallOptions !== 'object' || customCallOptions === null || Array.isArray(customCallOptions) ||
            ((customCallOptions as { signal?: unknown }).signal !== undefined && !((customCallOptions as { signal?: unknown }).signal instanceof AbortSignal))))
        )) {
          throw new Error('Custom noun methods require one object argument or no arguments')
        }
        const context = capabilityContext.getStore()
        const caller = context?.active ? context.hook : undefined
        const callbackOwner = context?.active ? context.callbackOwner : undefined
        const callerChain = appendModCallerChain(context?.active ? context.callerChain : undefined,
          caller?.plugin === owner.declaration.name
            ? { plugin: caller.plugin, registration: caller.registrationId }
            : owner.declaration.name)
        const invocation = invocationSignal.getStore()
        // Logging, the operation that cancels the turn, and closing or redrawing
        // panes (a cancelled hook's finally cleanup) must still complete after
        // that turn's cancellation reaches this frame. Status, toasts, state and
        // store calls made after the cancellation (finally cleanup) run without
        // it too; ones already in flight still end with it.
        const callerSignal = context?.active && context.next
          ? getModCapabilitySignal(context.next)
          : context?.active && !invocation?.aborted ? invocation : undefined
        const signal = fn === hostIdentity && (['ui.log', 'turn.abort', 'ui.close', 'ui.invalidate', 'session.waitUntil'].includes(op) ||
          callerSignal?.aborted && ['ui.status', 'ui.toast', 'state.get', 'state.set', 'store.get', 'store.set'].includes(op))
          ? undefined : callerSignal
        signal?.throwIfAborted()
        const resumeBudget = pauseModBudget(context?.active ? context.next : undefined)
        const customAbort = fn !== hostIdentity
          ? combineModModelSignals((customCallOptions as { signal?: AbortSignal } | undefined)?.signal)
          : undefined
        const customInvocation = customAbort ? combineModModelSignals(signal, customAbort.signal) : undefined
        customInvocation?.signal?.throwIfAborted()
        const modelAbort = op === 'model.complete' && fn === hostIdentity
          ? combineModModelSignals((args[1] as {signal?:AbortSignal} | undefined)?.signal)
          : undefined
        const modelInvocation = modelAbort ? combineModModelSignals(signal, modelAbort.signal) : undefined
        // A model call outside any hook (a timer callback) still ends with its activation.
        const modelOwned = fn === hostIdentity && (op === 'model.complete' || op === 'model.fork' || op === 'model.classify')
          ? createCombinedAbortSignal(modelInvocation?.signal ?? signal, { signalB: owner.controller.signal })
          : undefined
        const coreSignal = modelOwned?.signal ?? modelInvocation?.signal ?? customInvocation?.signal ?? signal
        try {
          if (fn === hostIdentity && op === 'wasm.compile') return await compileWasm(owner, input as ModInput, snapshot, table, signal, caller)
          if (fn === hostIdentity && op === 'session.waitUntil') {
            const waitKey = `${owner.suggestionOwner}:${String((input as ModInput).waitId)}`
            if ((input as ModInput).action === 'end') {
              finishedWaitIds.add(waitKey)
              const existing = pendingWaitUntil.get(waitKey)
              if (existing) {
                pendingWaitUntil.delete(waitKey)
                existing.settle()
              }
              return undefined
            }
            const eventInput: ModInput = (input as ModInput).label === undefined ? {} : { label: (input as ModInput).label }
            const result = await withReference(owner, () => dispatch('session.waitUntil', eventInput, async rewritten => {
              if (!stopped && owner.state === 'active' && !finishedWaitIds.has(waitKey)) {
                let settle!: () => void
                const promise = new Promise<void>(res => { settle = res })
                pendingWaitUntil.set(waitKey, {
                  owner,
                  ...(typeof rewritten.label === 'string' ? { label: rewritten.label } : {}),
                  settle,
                  promise,
                })
              }
              return { value: undefined }
            }, snapshot, table, {
              origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
              ...(caller ? { caller } : {}),
            })) as { value?: undefined; deny?: string }
            if (typeof result?.deny === 'string') {
              const entry = pendingWaitUntil.get(waitKey)
              if (entry) {
                pendingWaitUntil.delete(waitKey)
                entry.settle()
              }
              logForDebugging(`[Mods] $.session.waitUntil (${owner.declaration.name}): refused: ${result.deny}`)
            }
            return undefined
          }
          if (fn === hostIdentity && op === 'ui.render') {
            const frame = uiContext.getStore()
            if (!frame || frame.active === false || !frame.renderFrame) {
              throw Object.assign(new Error(`${owner.declaration.name}: $.ui.render can only be called inside an active ui.render hook`), { name: 'HooksError' })
            }
            const subInput: ModInput = {
              surface: frame.renderFrame.surface,
              plugin: (input as ModInput).plugin,
              component: (input as ModInput).component,
              requestId: ((input as ModInput).requestId as string | undefined) ?? frame.renderFrame.requestId,
              props: (input as ModInput).props,
            }
            return await withReference(owner, () => dispatch(
              'ui.render',
              subInput,
              async () => ({ type: 'Box', props: {}, children: [] }),
              snapshot,
              table,
              {
                signal: coreSignal,
                ...(frame.renderFrame!.drawing === undefined ? {} : { drawing: frame.renderFrame!.drawing }),
                origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                ...(caller ? { caller } : {}),
              },
            ))
          }
          // State and drawing belong to this runtime, not to production host providers.
          if (testTerminal(op)) {
            const result = await withReference(owner, () => dispatch(op, input as ModInput,
              async () => { throw new Error(`Unhandled plugin test event: ${op}`) }, snapshot, table, {
                signal, origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                ...(caller ? { caller } : {}),
              })) as { value?: unknown; deny?: string }
            return capabilityResult(op, result)
          }
          if (fn === hostIdentity && op.startsWith('vcs.')) {
            if (!binding) throw new Error(`${op} requires a bound session`)
            const combined = createCombinedAbortSignal(coreSignal, { signalB: owner.controller.signal })
            try {
              const vcsOpts = {
                signal: combined.signal,
                origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                ...(caller ? { caller } : {}),
              }
              if (op === 'vcs.detect') {
                const detected = await withReference(owner, () => dispatch(op, input as ModInput, async (rewritten, sig) =>
                  vcsHost.detect(rewritten.path as string, sig ?? combined.signal), snapshot, table, vcsOpts)) as VcsWorkingCopy | null
                return detected ? { ...detected, remote: stripVcsRemoteCredentials(detected.remote) } : null
              }
              if (op === 'vcs.diff') {
                return await withReference(owner, () => dispatch(op, input as ModInput, async (rewritten, sig) =>
                  vcsHost.diff(rewritten as Parameters<typeof vcsHost.diff>[0], sig ?? combined.signal), snapshot, table, vcsOpts))
              }
              if (op === 'vcs.list') {
                return await withReference(owner, () => dispatch(op, input as ModInput, async (rewritten, sig) =>
                  services.isTrusted?.() === false ? [] : vcsHost.list(rewritten.path as string, sig ?? combined.signal), snapshot, table, vcsOpts))
              }
              if (op === 'vcs.status') {
                return await withReference(owner, () => dispatch(op, input as ModInput, async (rewritten, sig) =>
                  services.isTrusted?.() === false
                    ? { unknown: 'Workspace trust has not been accepted' }
                    : vcsHost.status(rewritten as Parameters<typeof vcsHost.status>[0], sig ?? combined.signal), snapshot, table, vcsOpts))
              }
              if (op === 'vcs.isolate') {
                return await withReference(owner, () => dispatch(op, input as ModInput, async (rewritten, sig) =>
                  vcsHost.isolate(rewritten as Parameters<typeof vcsHost.isolate>[0], owner.declaration.name, services.isTrusted?.() ?? true, sig ?? combined.signal), snapshot, table, vcsOpts))
              }
              return await withReference(owner, () => dispatch(op, input as ModInput, async (rewritten, sig) =>
                vcsHost.release(rewritten as Parameters<typeof vcsHost.release>[0], owner.declaration.name, sig ?? combined.signal), snapshot, table, vcsOpts))
            } finally { combined.cleanup() }
          }
          if (fn === hostIdentity && op === 'session.load') {
            const refuse = (reason: string) => Object.assign(new Error(`${owner.declaration.name}: $.session.load: ${reason}`), { name: 'HooksError' })
            if (publicTurn) {
              throw refuse(`a turn is running (${publicTurn.turnId}); swap the conversation between turns`)
            }
            if (!binding || (!services.sessionLoad && (binding.surface !== 'terminal' || !binding.isInteractive))) {
              throw refuse('requires an interactive terminal session')
            }
            const combined = createCombinedAbortSignal(coreSignal, { signalB: owner.controller.signal })
            try {
              return await withReference(owner, () => dispatch('session.load', input as ModInput, async (rewritten, sig) => {
                if (!services.sessionLoad) throw new Error('Session load host is unavailable on this host')
                return services.sessionLoad(rewritten as { id?: string; messages?: readonly unknown[] }, sig ?? combined.signal)
              }, snapshot, table, {
                signal: combined.signal,
                origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                ...(caller ? { caller } : {}),
              }))
            } finally { combined.cleanup() }
          }
          if (fn === hostIdentity && op === 'prompt.compose') {
            const compose = requestServices.getStore()?.composePrompt ?? services.composePrompt
            if (!compose) throw new Error('Prompt composition host is unavailable on this host')
            const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
            let open = true
            const callSnapshot: ModSnapshot = {
              toolNotices,
              dispatch: (event, eventInput, core, options) => {
                if (!open) throw new Error('Mod prompt composition invocation settled')
                return dispatch(event, eventInput, core, snapshot, table, {
                  ...options, signal: combined.signal,
                  origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                  ...(caller ? { caller } : {}),
                })
              },
              hasHooks: (event, known) => [...hostHooks].some(hook => matchesModEventPattern(hook.registration.event, event) && matchesModMatcherKeys(hook.registration.matcher, known)) || snapshot.some(item =>
                item.environment.registrations.some(registration =>
                  matchesModEventPattern(registration.event, event) && matchesModMatcherKeys(registration.matcher, known) &&
                  (item !== owner || callbackOwner !== owner.declaration.name && registration.id !== caller?.registrationId),
                )),
              release() {},
            }
            try {
              combined.signal.throwIfAborted()
              const result = await withReference(owner, () => compose(input as Partial<PromptComposeInput>, callSnapshot, combined.signal))
              validateResult(op, result, input as ModInput)
              return result
            } finally { open = false; combined.cleanup() }
          }
          if (fn === hostIdentity && op === 'prompt.read')
            return await readPromptForCaller(owner, snapshot, table)
          if (fn === hostIdentity && (op === 'state.get' || op === 'state.set')) {
            const result = await withReference(owner, () => dispatchState(op, input as ModInput, snapshot, table, {
              signal, origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
              ...(caller ? { caller } : {}),
            }))
            return capabilityResult(op, result)
          }
          if (fn === hostIdentity && (op === 'config.list' || op === 'config.set')) {
            const run = (event: string, eventInput: ModInput, core: (input: ModInput, signal?: AbortSignal) => Promise<unknown>, options?: ModDispatchOptions) =>
              dispatch(event, eventInput, core, snapshot, table, {
                ...(options ?? {}), signal,
                origin:{plugin:owner.declaration.name,tier:owner.declaration.tier},
                ...(caller ? {caller} : {}),
              })
            if (op === 'config.list')
              // Caller projections do not reuse the engine menu's description cache.
              return await withReference(owner, () => config.list(run, {}))
            return await withReference(owner, () => config.set(
              input as {key:string;value:ModConfigValue},
              {kind:'plugin',name:owner.declaration.name},
              run,
            ))
          }
          if (fn === hostIdentity && ['ui.open', 'ui.close', 'ui.blit', 'ui.scroll', 'ui.focus'].includes(op))
            return await withReference(owner, () => hostCall(owner, op, input as ModInput))
          if (fn === hostIdentity && op === 'prompt.fill') {
            const prompt = services.prompt?.()
            const origin = { kind: 'plugin' as const, name: owner.declaration.name }
            const eventInput: PromptFillInput = { ...(input as ModInput), origin } as PromptFillInput
            const result = await withReference(owner, () => dispatch(
              op,
              eventInput,
              async rewritten => applyPromptFill(
                prompt,
                sanitizePromptFillInput(rewritten as PromptFillInput, getFeatureValue_CACHED_MAY_BE_STALE('tengu_tranquil_cloud', true)),
                !composerBound() ? 'no_composer' : prompt?.isBlocked?.() === true ? 'dialog' : undefined,
              ),
              snapshot,
              table,
              {
                signal,
                origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                validateInput: value => validatePromptFillInput(value, origin),
                restoreInput: (value, received) => {
                  const restored = {...value}
                  for (const key of ['origin', 'mode']) if (!Object.hasOwn(restored, key)) restored[key] = received[key]
                  return restored
                },
              },
            )) as { isFilled: boolean }
            return { ...result, ...(await readPromptForCaller(owner, snapshot, table)) }
          }
          if (fn === hostIdentity && op === 'command.run') {
            const refusal = refusalAfterStop(owner.declaration.name, op)
            if (refusal !== undefined) throw Object.assign(new Error(`${owner.declaration.name}: $.command.run: ${refusal}`), { name: 'HooksError' })
            const event = context?.active ? context.next?.event : undefined
            // session.start and plugin.register run inside the load the host awaits before it runs queued input.
            const held = event && (['prompt.submit','command.run','classic.PreToolUse','tool.call','agent.spawn','session.send','prompt.section','prompt.context','prompt.attachment','prompt.mention','prompt.compose','tool.describe','command.describe','config.describe','config.set','turn.start','turn.step','session.start','plugin.register'].includes(event) || event.startsWith('classic.') && !['classic.SessionStart','classic.Setup','classic.SessionEnd'].includes(event)) ? event : undefined
            const prefix = `${owner.declaration.name}: $.command.run`
            if (held) throw Object.assign(new Error(`${owner.declaration.name}: command.run: called from a ${held} hook, it would wait on the turn this hook is holding; ${held === 'command.run' ? 'answer { text } instead, or run it' : 'run it'} from a later event (turn.complete) (host check)`),{name:'HooksError'})
            if (typeof (input as ModInput).args !== 'string') throw Object.assign(new Error(`${prefix} takes { command, args? } (the name without the slash)`),{name:'HooksError'})
            const name = (input as ModInput).command as string
            const lookup = () => commands.projection([...(services.commands?.() ?? [])]).find(command => command.userInvocable !== false && [command.name,getCommandName(command),...(command.aliases ?? [])].some(value => value.toLowerCase() === name.toLowerCase()))
            let found = lookup()
            // Outside a hook (e.g. a startup clock callback) the command may belong to a plugin whose
            // session.start has not been published yet; let the in-flight load settle before deciding.
            if (!found && event === undefined) {
              await queue
              found = lookup()
            }
            if (!found) throw Object.assign(new Error(`${prefix}: no command named /${name} in this session`),{name:'HooksError'})
            const run = requestServices.getStore()?.commandRun ?? services.commandRun
            if (!run) throw new Error('Command execution host is unavailable on this host')
            const combined = createCombinedAbortSignal(signal,{signalB:owner.controller.signal})
            try {
              combined.signal.throwIfAborted()
              logForDebugging(`[ModsCommand] plugin=${owner.declaration.name} command=${found.name} queued`)
              const command = found
              const receipt = withReference(owner,()=>run({command:command.name,args:(input as ModInput).args as string,origin:{kind:'plugin',name:owner.declaration.name},signal:combined.signal}))
              if (event === 'turn.complete' && completingTurns.size) {
                logForDebugging('[ModsCommand] a turn.complete hook queued input; the turn ends so it can run, and turn.complete settles with the turn that runs it')
                for (const endTurn of [...completingTurns]) endTurn()
              }
              return await receipt
            } finally {combined.cleanup()}
          }
          if (fn === hostIdentity && op === 'prompt.submit') {
            const submit = requestServices.getStore()?.submitPrompt ?? services.submitPrompt
            if (!submit) throw new Error('Prompt submission host is unavailable on this host')
            const refusal = refusalAfterStop(owner.declaration.name, op)
            if (refusal !== undefined) return { drop: refusal }
            const held = context?.active ? context.next?.event : undefined
            const holdsTurn = held === 'prompt.submit' || (held !== undefined && (
              ['classic.PreToolUse', 'tool.call', 'agent.spawn', 'session.send', 'prompt.section', 'prompt.context',
                'prompt.attachment', 'prompt.mention', 'prompt.compose', 'tool.describe', 'command.run',
                'command.describe', 'config.describe', 'config.set', 'turn.start', 'turn.step', 'session.start', 'plugin.register'].includes(held) ||
              (held.startsWith('classic.') && !['classic.SessionStart', 'classic.Setup', 'classic.SessionEnd'].includes(held))
            ))
            if (holdsTurn) {
              const holding = held?.startsWith('classic.') && held !== 'classic.PreToolUse' ? 'may be holding' : 'is holding'
              const advice = held === 'prompt.submit' ? 'answer { text } or next(e) instead, or ' : ''
              throw new Error(`prompt.submit called from a ${held} hook, it would wait on the turn this hook ${holding}; ${advice}submit from a later event (turn.complete)`)
            }
            const origin = { kind: 'plugin' as const, name: owner.declaration.name,
              ...((input as ModInput).asUser === true ? { asUser: true as const } : {}) }
            const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
            try {
              combined.signal.throwIfAborted()
              const receipt = withReference(owner, () => submit({
                text: (input as ModInput).text as string,
                ...((input as ModInput).attachments === undefined
                  ? {}
                  : { attachments: (input as ModInput).attachments as PromptAttachment[] }),
                origin,
                callerChain,
                signal: combined.signal,
              }))
              if (held === 'turn.complete' && completingTurns.size) {
                logForDebugging('[ModsPrompt] a turn.complete hook submitted a prompt; the turn ends so it can run, and turn.complete settles with the turn that runs it')
                for (const endTurn of [...completingTurns]) endTurn()
              }
              return await receipt
            } finally { combined.cleanup() }
          }
          if (fn === hostIdentity && op === 'prompt.suggest') {
            const prompt = services.prompt?.()
            const origin = { kind: 'plugin' as const, name: owner.declaration.name }
            const eventInput = { ...(input as ModInput), origin }
            return withReference(owner, () => dispatch(
              op,
              eventInput,
              async rewritten => {
                // A remote composer decides itself whether it is empty and idle.
                if (!owner.suggestionEligible || typeof rewritten.text !== 'string' || rewritten.text.trim() === '' ||
                    !composerBound() || !prompt || binding?.surface === 'terminal' &&
                    ((await prompt.read()).text !== '' || prompt.canSuggest?.() === false))
                  return { isShown: false }
                const shown = await prompt.suggest?.(
                  rewritten.text,
                  owner.suggestionOwner,
                ) === true
                return { isShown: shown && owner.suggestionEligible }
              },
              snapshot,
              table,
              {
                signal,
                origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                ...(caller ? { caller } : {}),
                validateInput: rewritten => {
                  if (typeof rewritten.text !== 'string' ||
                      !isDeepStrictEqual(rewritten.origin, origin))
                    throw new TypeError('prompt.suggest requires text and cannot rewrite origin')
                },
              },
            ))
          }
          if (fn === hostIdentity && op === 'session.append') {
            const plugin = owner.declaration.name
            const args = input as ReturnType<typeof modSessionAppendArgs>
            const append = services.appendMessage
            if (args.agentId !== undefined)
              throw Object.assign(new Error(`${plugin}: $.session.append: no running loop is ${args.agentId}`), {name:'HooksError'})
            if (!append)
              throw Object.assign(new Error(`${plugin}: $.session.append: this session keeps no conversation to append to`), {name:'HooksError'})
            const row = modSessionAppendNote(args)
            if ('reason' in row)
              throw Object.assign(new Error(`${plugin}: $.session.append: ${row.reason}`), {name:'HooksError'})
            const eventInput = { message: row.message, door: 'note', origin: { kind: 'plugin', name: plugin }, uuid: randomUUID() }
            return withReference(owner, () => dispatch(op, eventInput, async rewritten => {
              const kept = modSessionAppendNote({ message: rewritten.message as ReturnType<typeof modSessionAppendArgs>['message'] })
              if ('reason' in kept) return { deny: kept.reason }
              const stored = { message: kept.message, uuid: eventInput.uuid }
              await append(stored)
              logForDebugging(`[ModsAppend] plugin=${plugin} kept ${kept.message.type} row uuid=${stored.uuid}`)
              return stored
            }, snapshot, table, {
              signal,
              origin: { plugin, tier: owner.declaration.tier },
              ...(caller ? { caller } : {}),
              restoreInput: restoreSessionAppendInput,
              validateInput: validateSessionAppendInput,
            }))
          }
          if (fn === hostIdentity && op === 'agent.spawn') {
            const request = requestServices.getStore()
            const spawn = request?.agentSpawn ?? services.agentSpawn ?? request?.toolHost?.()?.spawn ?? services.toolHost?.()?.spawn
            if (!spawn) throw new Error('Agent spawn host is unavailable on this host')
            const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
            let open = true
            const callSnapshot: ModSnapshot = {
              toolNotices,
              dispatch: (event, eventInput, core, options) => {
                if (!open) throw new Error('Mod agent invocation settled')
                return dispatch(event, eventInput, core, snapshot, table, {
                  ...options,
                  origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                  ...(caller ? { caller } : {}),
                })
              },
              hasHooks: (event, known) => [...hostHooks].some(hook => matchesModEventPattern(hook.registration.event, event) && matchesModMatcherKeys(hook.registration.matcher, known)) || snapshot.some(item =>
                item.environment.registrations.some(registration =>
                  matchesModEventPattern(registration.event, event) && matchesModMatcherKeys(registration.matcher, known) &&
                  (item !== owner || callbackOwner !== owner.declaration.name && registration.id !== caller?.registrationId),
                )),
              pluginOrigin: storageId => {
                const provider = snapshot.find(value => value.declaration.storageId === storageId)
                return provider
                  ? { plugin: provider.declaration.storageId, tier: provider.declaration.tier }
                  : services.pluginOrigin?.(storageId)
              },
              release() {},
            }
            const plugin = owner.declaration.name
            const limit = getMaxConcurrentSubagents()
            const running = runningSpawns.get(plugin) ?? 0
            let leftRunning = false
            let reserved = false
            const release = () => {
              if (!reserved) return
              reserved = false
              const remaining = (runningSpawns.get(plugin) ?? 1) - 1
              if (remaining === 0) runningSpawns.delete(plugin)
              else runningSpawns.set(plugin, remaining)
              logForDebugging(`[ModsAgent] spawn released plugin=${plugin} running=${remaining}`)
            }
            try {
              combined.signal.throwIfAborted()
              if (running >= limit) {
                logForDebugging(`$.agent.spawn (${plugin}): ${running} running at once; refused`)
                throw new Error(`${plugin}: $.agent.spawn refused: ${limit} spawns are running at once`)
              }
              runningSpawns.set(plugin, running + 1)
              reserved = true
              logForDebugging(`[ModsAgent] spawn reserved plugin=${plugin} running=${running + 1} limit=${limit}`)
              return await withReference(owner, () => spawn(input as ModInput, callSnapshot, combined.signal, plugin, agentId => {
                if (leftRunning) return
                leftRunning = true
                void observeSpawn(agentId, plugin, owner).then(release, error => {
                  logForDebugging(`[ModsAgent] spawn observer failed plugin=${plugin} agentId=${agentId}: ${String(error)}`)
                  release()
                })
              }))
            } finally {
              if (!leftRunning) release()
              open = false
              combined.cleanup()
            }
          }
          if (fn === hostIdentity && (op === 'agent.call' || op === 'tool.call' || op === 'session.send' || op === 'ui.ask')) {
            // The author's own signal cuts an agent call: it resolves as a refusal, and already aborted nothing runs.
            const cut = op === 'agent.call' ? (args[1] as {signal?:AbortSignal} | undefined)?.signal : undefined
            if (cut?.aborted) return {deny:MOD_AGENT_CALL_CUT}
            const target = op === 'agent.call' ? (input as ModInput).agentId as string | undefined : undefined
            const host = op === 'agent.call' ? agentCallHost(target) : (requestServices.getStore()?.toolHost ?? services.toolHost)?.()
            if (op === 'session.send' && !(host?.tools?.() ?? (requestServices.getStore()?.tools ?? services.tools)?.() ?? []).some(tool => tool.name === 'SendMessage'))
              return {isDelivered:false,reason:'this session has no SendMessage tool (messaging between sessions and agents is not on here)'}
            if (ask && (!binding?.isInteractive || !(host?.tools?.() ?? (requestServices.getStore()?.tools ?? services.tools)?.() ?? []).some(tool => tool.name === 'AskUserQuestion')))
              throw Object.assign(new Error(`${owner.declaration.name}: $.tool.call: no tool named \"AskUserQuestion\" in this session`), {name:'HooksError'})
            if (!host && op === 'agent.call') return {deny:target === undefined ? 'No live tool context for the requested agent' : `$.agent.call: No transcript found for agent ID: ${target}`}
            if (!host) throw new Error('Tool execution host is unavailable on this host')
            let toolInput = input as ModInput
            if (op === 'session.send') {
              const resolved = await resolveModSessionSendAddress((input as ReturnType<typeof modSessionSendArgs>).to, services.tasks?.())
              if ('reason' in resolved) {
                logForDebugging(`[ModsSend] plugin=${owner.declaration.name} refused: ${resolved.reason}`)
                return {isDelivered:false,reason:resolved.reason}
              }
              toolInput = {tool:'SendMessage',to:resolved.to,message:(input as ModInput).text}
            }
            // Hooks beneath see the cut under the engine's reason, not the author's.
            const cutting = new AbortController()
            let isCut = false
            const onCut = () => { isCut = true; cutting.abort(Object.assign(new Error('call-cut-by-plugin'), {name:'HooksError'})) }
            cut?.addEventListener('abort', onCut, {once:true})
            const callSignal = combineModModelSignals(signal, cut && cutting.signal)
            const combined = createCombinedAbortSignal(callSignal.signal, { signalB: owner.controller.signal })
            let open = true
            const callSnapshot: ModSnapshot = {
              toolNotices,
              dispatch: (event, input, core, options) => {
                if (!open) throw new Error('Mod tool invocation settled')
                return dispatch(event, input, core, snapshot, table, {
                  ...options,
                  origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                  ...(caller ? {caller} : {}),
                })
              },
              hasHooks: (event, known) => [...hostHooks].some(hook => matchesModEventPattern(hook.registration.event, event) && matchesModMatcherKeys(hook.registration.matcher, known)) || snapshot.some(item =>
                item.environment.registrations.some(registration =>
                  matchesModEventPattern(registration.event, event) && matchesModMatcherKeys(registration.matcher, known) &&
                  (item !== owner || callbackOwner !== owner.declaration.name && registration.id !== caller?.registrationId),
                )),
              pluginOrigin: storageId => {
                const provider = snapshot.find(value => value.declaration.storageId === storageId)
                return provider
                  ? { plugin: provider.declaration.storageId, tier: provider.declaration.tier }
                  : services.pluginOrigin?.(storageId)
              },
              release() {},
            }
            try {
              combined.signal.throwIfAborted()
              if (op === 'agent.call') {
                // A result the tool gave before the cut took hold is kept.
                let kept: {value:unknown} | undefined
                let result: {value?:unknown;deny?:string}
                try {
                  result = await callSnapshot.dispatch(op, toolInput, async (question, nextSignal) => {
                    if (typeof question.tool !== 'string' || !question.input || typeof question.input !== 'object' || Array.isArray(question.input)) throw new TypeError('agent.call needs a tool and its input')
                    // Official 2.1.329: a call made outside a hook is not cut by the turn that loop runs.
                    const value = await host.call({...question.input, tool:question.tool, agentId:question.agentId}, callSnapshot, nextSignal ?? combined.signal, owner.declaration.name, 'agent.call', undefined, caller === undefined)
                    if (!isCut) kept = {value}
                    return {value}
                  }, {signal:combined.signal, validateInput:value => { if (value.agentId !== toolInput.agentId) throw new Error('agent.call cannot rewrite agentId') }}) as {value?:unknown;deny?:string}
                } catch (error) {
                  if (isCut) return kept ? kept.value : {deny:MOD_AGENT_CALL_CUT}
                  throw error
                }
                if (isCut && !kept) return {deny:MOD_AGENT_CALL_CUT}
                return capabilityResult(op,result)
              }
              // Only a call descending from the person's own interaction may speak consent for them.
              const uiOrigin = uiContext.getStore()
              const person = Boolean(uiOrigin?.person && uiOrigin.active !== false)
              const receipt = await withReference(owner, () => host.call(toolInput, callSnapshot, combined.signal, owner.declaration.name, ask ? 'ui.ask' : undefined, person))
              if (ask) {
                const answer = ask.answer(receipt as import('./toolAdapter.js').ToolCallResult)
                logForDebugging(`[ModsUI] ui.ask plugin=${owner.declaration.name} answered chars=${answer.length}`)
                return answer
              }
              if (op !== 'session.send') return receipt
              const sent = sessionSendToolResult(receipt as import('./toolAdapter.js').ToolCallResult)
              logForDebugging(`[ModsSend] plugin=${owner.declaration.name} to=${String(toolInput.to)} delivered=${sent.isDelivered}${sent.isDelivered ? '' : ` reason=${sent.reason}`}`)
              return sent
            } finally { open = false; combined.cleanup(); callSignal.cleanup(); cut?.removeEventListener('abort', onCut) }
          }
          if (fn === hostIdentity && op === 'tool.check') {
            const host = (requestServices.getStore()?.toolHost ?? services.toolHost)?.()
            if (!host) throw new Error('Tool permission host is unavailable on this host')
            const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
            try {
              return await withReference(owner, () => dispatch(op, input as ModInput,
                async (question, signal) => host.check(question, signal ?? combined.signal, owner.declaration.name), snapshot, table, {
                  origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                  signal: combined.signal,
                }))
            } finally { combined.cleanup() }
          }
          if (fn === hostIdentity && op === 'mcp.connect') {
            const plugin = declarations.find(input => input.storageId === owner.declaration.storageId)?.mcpPlugin
            const connect = requestServices.getStore()?.mcpConnect ?? services.mcpConnect
            const combined = createCombinedAbortSignal(signal, {signalB:owner.controller.signal})
            try {
              const result = await withReference(owner, () => dispatch(op, input as ModInput, async rewritten => ({
                value: await (async () => {
                  const value = connect ? await connect(plugin, rewritten.server as string, combined.signal)
                    : plugin ? {isConnected:false as const,reason:'failed' as const,message:'MCP connection host is unavailable on this host'}
                    : unlistedModMcpServer(rewritten.server as string)
                  if (owner.state !== 'active' && value.isConnected) {
                    await releaseMcp(owner)
                    return {isConnected:false as const,reason:'failed' as const,message:`The MCP server "${value.server}" was taken out: its plugin unloaded while it connected.`}
                  }
                  return value
                })(),
              }), snapshot, table, {
                origin:{plugin:owner.declaration.name,tier:owner.declaration.tier},signal:combined.signal,
                ...(caller ? {caller} : {}),
                validateInput: rewritten => {
                  if (typeof rewritten.server !== 'string' || rewritten.server.trim() === '')
                    throw new TypeError('$.mcp.connect takes { server } (a non-empty string)')
                },
              })) as {value?:ModMcpConnectResult;deny?:string}
              if (typeof result.deny === 'string') throw new Error(result.deny)
              return result.value
            } finally { combined.cleanup() }
          }
          if (fn === hostIdentity && op === 'mcp.call') {
            const call = requestServices.getStore()?.mcpCall ?? services.mcpCall
            if (!call) throw new Error('MCP execution host is unavailable on this host')
            const combined = createCombinedAbortSignal(signal, { signalB: owner.controller.signal })
            try {
              const result = await withReference(owner, () => dispatch(op, input as ModInput, async (rewritten, signal) => ({
                value: await call(
                  rewritten.server as string,
                  rewritten.tool as string,
                  rewritten.args as Record<string, unknown>,
                  signal ?? combined.signal,
                ).then(value => {
                  validateMcpToolResult(value)
                  return value
                }),
              }), snapshot, table, {
                origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                signal: combined.signal,
                ...(caller ? {caller} : {}),
                validateInput: rewritten => {
                  if (typeof rewritten.server !== 'string' || !rewritten.server ||
                      typeof rewritten.tool !== 'string' || !rewritten.tool ||
                      !rewritten.args || typeof rewritten.args !== 'object' || Array.isArray(rewritten.args))
                    throw new TypeError('mcp.call requires server, tool and args')
                },
                validateResult: value => {
                  const returned = value as {value?:unknown;deny?:unknown}
                  if (typeof returned.deny !== 'string') validateMcpToolResult(returned.value)
                },
              })) as {value?:unknown;deny?:string}
              if (typeof result.deny === 'string') throw new Error(result.deny)
              return result.value
            } finally { combined.cleanup() }
          }
          if (fn === hostIdentity && (op === 'telemetry.log' || op === 'telemetry.mark')) {
            const origin = {plugin:owner.declaration.name,tier:owner.declaration.tier}
            // The pinned 277 built-in publishes its sender as a noun; the public API remains core-owned.
            const provider = snapshot.find(item => item.declaration.name === interfaceStates.get(table)?.owners.get('telemetry'))
            const sender = provider?.declaration.tier === 'builtin' || provider?.declaration.tier === 'core' ? table.telemetry?.[method] : undefined
            const result = await withReference(owner, () => dispatch(op, input as ModInput, async rewritten => {
              const answer = modTelemetryCoreResult(origin)
              if ('deny' in answer || !sender || rewritten.to === 'collector') return answer
              await sender(rewritten)
              return answer
            }, snapshot, table, {origin,signal})) as {deny?:string}
            return modTelemetryResult(op, result, owner.declaration.name)
          }
          if (fn === hostIdentity && op === 'session.compact') {
            const refuse = (reason: string) => Object.assign(new Error(`${owner.declaration.name}: $.session.compact: ${reason}`), {name:'HooksError'})
            if (isEnvTruthy(process.env.DISABLE_COMPACT))
              throw refuse('compaction is switched off in this session (DISABLE_COMPACT), for /compact and plugins alike')
            if (publicTurn)
              throw refuse(`a turn is running (${publicTurn.turnId}); the conversation compacts between turns, so call it from turn.complete or later`)
            if (binding && !binding.isInteractive)
              throw refuse('not available in a headless (-p / SDK) session yet: compaction here runs inside a turn (a /compact prompt); catch it and carry on')
            throw new Error('$.session.compact is not available in this build')
          }
          const catalog = fn === hostIdentity && op === 'tool.list'
            ? (requestServices.getStore()?.toolCatalog ?? services.toolCatalog)?.()
            : undefined
          if (fn === hostIdentity && op === 'tool.list' && !catalog)
            throw new Error('Tool catalog is unavailable on this host')
          const usage = fn === hostIdentity && op === 'session.usage'
            ? (requestServices.getStore()?.captureUsage ?? services.captureUsage)?.()
            : undefined
          if (fn === hostIdentity && op === 'session.usage' && !usage)
            throw new Error('Session usage is unavailable on this host')
          let registrationDispose: (() => void) | undefined
          const isRegisterCall = fn === hostIdentity && (op === 'command.register' || op === 'tool.register' || op === 'agent.register')
          const callerAskedVersionedGet = fn === hostIdentity && op === 'store.get' && (input as ModInput).isVersioned === true
          const callerAskedConditional = fn === hostIdentity && ['store.set', 'store.delete', 'fs.write', 'fs.remove'].includes(op) && (input as ModInput).ifVersion !== undefined

          if (testTerminal(op)) {
            const result = await withReference(owner, () => dispatch(op, input as ModInput,
              async () => { throw new Error(`Unhandled plugin test event: ${op}`) }, snapshot, table, {
                signal, origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                ...(caller ? { caller } : {}),
              })) as { value?: unknown; version?: number; deny?: string }
            if (isRegisterCall && typeof result.deny !== 'string' && result.value && typeof result.value === 'object') {
              return { ...(result.value as ModInput), dispose: async () => {} }
            }
            if (callerAskedVersionedGet && typeof result.deny !== 'string') {
              return { value: result.value, version: result.version }
            }
            if (fn === hostIdentity && ['store.set', 'store.delete', 'fs.write', 'fs.remove'].includes(op) && !callerAskedConditional && typeof result.deny !== 'string') {
              return undefined
            }
            return capabilityResult(op, result)
          }

          const runFsSubGuard = async (subEvent: 'fs.read' | 'fs.write', subInput: ModInput, expectedValue: unknown, subSignal: AbortSignal | undefined) => {
            let reachedCore = false
            const subResult = await dispatch(subEvent, subInput, async rewritten => {
              const expectedRaised = raiseFsPath(subInput, services.cwd?.() ?? binding?.cwd ?? globalThis.process.cwd())
              if (!isDeepStrictEqual(rewritten, expectedRaised)) {
                throw Object.assign(new Error(`${owner.declaration.name}: $.${op} refused: a ${subEvent} hook rewrote the argument`), { name: 'HooksError' })
              }
              reachedCore = true
              return { value: expectedValue }
            }, snapshot, table, {
              origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
              ...(subSignal ? { signal: subSignal } : {}),
            }) as { value?: unknown; deny?: string }
            if (typeof subResult.deny === 'string') throw new Error(subResult.deny)
            if (!reachedCore || !isDeepStrictEqual(subResult.value, expectedValue)) {
              throw Object.assign(new Error(`${owner.declaration.name}: $.${op} refused: a ${subEvent} hook changed the answer or answered without passing on`), { name: 'HooksError' })
            }
          }

          const runFsCopyGuards = async (fromPath: string, toPath: string, subSignal: AbortSignal | undefined) => {
            const chunkSize = 4 * 1024 * 1024
            const fromStat = await owner.operations.fs.stat(fromPath, { resolve: false }, subSignal).catch(error => {
              const code = (error as NodeJS.ErrnoException | null)?.code
              if (typeof code === 'string')
                throw Object.assign(new Error(`${owner.declaration.name}: $.${op}(${fromPath}, ${toPath}) failed: ${code}`), { name: 'HooksError', code })
              throw error
            })
            if (fromStat.kind !== 'file' || (op === 'fs.rename' && fromStat.isLink)) {
              const code = fromStat.kind === 'dir' ? 'EISDIR' : 'EINVAL'
              throw Object.assign(new Error(`${owner.declaration.name}: $.${op}(${fromPath}, ${toPath}) failed: ${code}`), { name: 'HooksError', code })
            }
            const totalSize = fromStat.size
            let offset = 0
            let chunkIndex = 0
            do {
              const len = Math.min(chunkSize, Math.max(0, totalSize - offset))
              const raw = len === 0
                ? Buffer.alloc(0)
                : Buffer.from((await owner.operations.fs.read(fromPath, { as: 'bytes', offset, length: len }, subSignal)).base64, 'base64')
              const text = raw.toString('utf8')
              const isUtf8 = Buffer.from(text, 'utf8').equals(raw)
              const range = chunkIndex > 0 ? { offset, length: raw.byteLength } : {}
              await runFsSubGuard('fs.read', { path: fromPath, as: 'text', ...range }, text, subSignal)
              if (!isUtf8) {
                const base64 = raw.toString('base64')
                await runFsSubGuard('fs.read', { path: fromPath, as: 'bytes', ...range }, { base64 }, subSignal)
                await runFsSubGuard('fs.write', { path: toPath, text, base64 }, undefined, subSignal)
              } else {
                await runFsSubGuard('fs.write', { path: toPath, text }, undefined, subSignal)
              }
              offset += raw.byteLength
              chunkIndex += 1
            } while (offset < totalSize)
          }

          const result = await withReference(owner, () => dispatch(op, input as ModInput, async (rewritten, signal) => {
            if (op === 'prompt.paint' && fn === hostIdentity) {
              validatePromptPaint(rewritten)
              const prompt = services.prompt?.()
              const isPainted = owner.state === 'active' && composerBound() && Boolean(await prompt?.paint?.(owner.suggestionOwner, rewritten))
              if (isPainted) owner.painted = rewritten.decorations.length > 0
              return {value:{isPainted, ...emptyPromptBox()}}
            }
            if (catalog) return { value: await catalog.list() }
            if (usage) {
              validateModSessionUsageArgs(rewritten)
              return { value: await usage(rewritten, signal) }
            }
            const completion = requestServices.getStore()?.modelComplete ?? services.modelComplete ?? createModModelComplete(undefined, undefined, undefined, owner.declaration.name)
            if (op === 'model.fork') {
              const fork = requestServices.getStore()?.modelFork ?? services.modelFork ?? productionModelFork
              return { value: await fork(rewritten as ModModelForkRequest, signal) }
            }
            if (op === 'model.complete') {
              validateModModelCompleteInput(rewritten)
              return { value: await completion(rewritten as ModModelCompleteRequest, signal) }
            }
            if (op === 'model.classify') {
              validateModModelClassifyInput(rewritten)
              // Classifiers call core completion, without firing an author model.complete event.
              const classify = createModModelClassify(completion, getSmallFastModel, owner.declaration.name)
              return { value: await classify(
                rewritten.text as string,
                rewritten.labels as string[],
                rewritten.options as {model?:string} | undefined,
                signal,
              ) }
            }
            const entered = capabilityContext.getStore()
            const provider = { snapshot, table: entered?.active ? entered.table : lease.entries > 0 || lease.building ? table : nouns, active: true, callerChain }
            try {
              if (fn === hostIdentity) {
                if (op === 'fs.remove') {
                  await runFsSubGuard('fs.write', { path: rewritten.path, text: '' }, undefined, signal)
                } else if (op === 'fs.copy') {
                  await runFsCopyGuards(rewritten.from as string, rewritten.to as string, signal)
                } else if (op === 'fs.rename') {
                  await runFsSubGuard('fs.write', { path: rewritten.from, text: '' }, undefined, signal)
                  await runFsCopyGuards(rewritten.from as string, rewritten.to as string, signal)
                }
                const runHost = () => hostCall(owner, op, rewritten, signal, input as ModInput)
                const rawValue = await invocationSignal.run(signal ?? owner.controller.signal, () =>
                  capabilityContext.run(provider, () =>
                    isRegisterCall
                      ? registrationDisposeCapture.run(fnDispose => { registrationDispose = fnDispose }, runHost)
                      : runHost(),
                  ),
                )
                if (op === 'store.get' && rewritten.isVersioned === true && rawValue && typeof rawValue === 'object') {
                  const versioned = rawValue as { value: unknown; version: number }
                  return { value: versioned.value, version: versioned.version }
                }
                return { value: rawValue }
              }
              return {
                value: await invocationSignal.run(signal ?? owner.controller.signal, () =>
                  capabilityContext.run(provider, () =>
                    withModCustomCallSignal(coreSignal, () => fn(rewritten)),
                  ),
                ),
              }
            } finally { provider.active = false }
          }, snapshot, table, {
            origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
            ...((fn === hostIdentity || customInvocation !== undefined) && coreSignal && !(op === 'ui.invalidate' && (input as ModInput).event === 'ui.render') ? { signal: coreSignal } : {}),
            reportDirectCoreFailure: fn === hostIdentity && ['store.get', 'store.set', 'store.delete'].includes(op),
            ...(op === 'prompt.paint' ? {projectNext: async (plugin: string, result: unknown) => {
              const receipt = result as {value?: {isPainted:boolean}; deny?:string}
              if (!receipt.value) return receipt
              const recipient = snapshot.find(item => item.declaration.name === plugin)
              const box = recipient ? await readPromptForCaller(recipient,snapshot,table) : emptyPromptBox()
              return {value:{isPainted:receipt.value.isPainted,...box}}
            }} : {}),
            ...(catalog ? { validateResult: catalog.validateResult } : {}),
          })) as { value?: unknown; version?: number; deny?: string }
          if (typeof result.deny === 'string') {
            if (fn === hostIdentity && (op === 'model.classify' || op === 'model.complete' || op === 'session.version'))
              throw Object.assign(new Error(`${owner.declaration.name}: $.${op}: ${result.deny}`), {name:'HooksError'})
            throw new Error(result.deny)
          }
          if (op === 'prompt.paint') return {isPainted:(result.value as {isPainted:boolean}).isPainted,...await readPromptForCaller(owner,snapshot,table)}
          if (isRegisterCall && result.value && typeof result.value === 'object') {
            const disposeFn = registrationDispose
            return { ...(result.value as ModInput), dispose: async () => { disposeFn?.() } }
          }
          if (callerAskedVersionedGet) {
            if (typeof result.version !== 'number' || !Number.isSafeInteger(result.version) || result.version < 0)
              throw new TypeError('store.get with isVersioned requires a non-negative integer version')
            return { value: result.value, version: result.version }
          }
          if (fn === hostIdentity && ['store.set', 'store.delete', 'fs.write', 'fs.remove'].includes(op) && !callerAskedConditional) {
            return undefined
          }
          return result.value
        } finally { modelOwned?.cleanup(); modelInvocation?.cleanup(); modelAbort?.cleanup(); customInvocation?.cleanup(); customAbort?.cleanup(); resumeBudget?.() }
      }
      for (const [method, fn] of Object.entries(methods)) {
        if (fn !== hostIdentity && customStreamMethods.has(fn)) {
          const op = `${noun}.${method}`
          wrapped[method] = createModStreamBridge((...args: unknown[]) => {
            const rawInput = args[0] ?? {}
            const customCallOptions = args.length >= 2 ? args[1] : undefined
            if (args.length > 2 || typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput) ||
              (customCallOptions !== undefined && (typeof customCallOptions !== 'object' || customCallOptions === null || Array.isArray(customCallOptions) ||
                ((customCallOptions as { signal?: unknown }).signal !== undefined && !((customCallOptions as { signal?: unknown }).signal instanceof AbortSignal))))) {
              throw new Error('Custom noun methods require one object argument or no arguments')
            }
            const caller = capabilityContext.getStore()
            const parent = caller?.active && caller.next ? getModCapabilitySignal(caller.next) : invocationSignal.getStore()
            const callerOptSignal = (customCallOptions as { signal?: AbortSignal } | undefined)?.signal
            let operation: AbortController | undefined
            let combinedSignal: AbortSignal | undefined
            let source: ModHookStream | undefined
            const output = createModHookStream((async function* () {
              const { snapshot, table, lease } = scope()
              checkCall(owner, op, table, lease)
              if (owner.state === 'retiring') throw new Error('Module environment unloaded')
              const target = (dynamic ? table[noun]?.[method] : fn)!
              operation = new AbortController()
              owner.processControllers.add(operation)
              combinedSignal = AbortSignal.any([
                operation.signal,
                owner.controller.signal,
                ...(parent ? [parent] : []),
                ...(callerOptSignal ? [callerOptSignal] : []),
              ])
              combinedSignal.throwIfAborted()
              try {
                source = stream(op, rawInput as ModInput, async function* (rewritten, streamSignal) {
                  const entered = capabilityContext.getStore()
                  const provider = { snapshot, table: entered?.active ? entered.table : lease.entries > 0 || lease.building ? table : nouns, active: true }
                  try {
                    const inner = invocationSignal.run(streamSignal ?? owner.controller.signal, () =>
                      capabilityContext.run(provider, () =>
                        withModCustomCallSignal(streamSignal, () => target(rewritten) as ModHookStream),
                      ),
                    )
                    const ret = yield* inner
                    return { value: ret }
                  } finally { provider.active = false }
                }, snapshot, table, { signal: combinedSignal, origin: { plugin: owner.declaration.name, tier: owner.declaration.tier } })
                let thrown: { error: unknown } | undefined
                for (;;) {
                  const resume = pauseModBudget(caller?.active ? caller.next : undefined)
                  let item: IteratorResult<unknown, unknown>
                  try { item = await (thrown ? source.throw(thrown.error) : source.next()) }
                  finally { resume?.() }
                  thrown = undefined
                  if (item.done) {
                    const res = item.value as { value?: unknown; deny?: string }
                    if (typeof res?.deny === 'string') throw new Error(res.deny)
                    return res?.value
                  }
                  try { yield item.value } catch (error) { thrown = { error } }
                }
              } finally {
                operation.abort(new Error('Custom noun stream finished'))
                try { if (source) await source.return(undefined) }
                finally { owner.processControllers.delete(operation) }
              }
            })(), reason => { operation?.abort(reason); void source?.return(undefined).catch(() => {}) })
            return {
              next: value => output.next(value),
              throw: error => output.throw(error),
              return: value => {
                const reason = combinedSignal?.aborted ? combinedSignal.reason : value instanceof Error ? value : new Error('Module stream closed before completion')
                operation?.abort(reason)
                return output.return(reason)
              },
              result: output.result,
              [Symbol.asyncIterator]() { return this },
            }
          }, 'environment')
        }
        if (fn !== hostIdentity) {
          createModInterfaceBridge(wrapped[method]!, `${noun}.${method}`)
          createModSignalOptionBridge(wrapped[method]!, `${noun}.${method}`)
        }
      }
      if (noun === 'process' && methods.spawn === hostIdentity) wrapped.spawn = createModStreamBridge((request: unknown) => {
        const args = request && typeof request === 'object' && !Array.isArray(request) ? request as Record<string, unknown> : undefined
        const input = args ? {
          argv: Array.isArray(args.argv) ? [...args.argv] : args.argv,
          ...(args.cwd === undefined ? {} : {cwd:args.cwd}),
          ...(args.env === undefined ? {} : {env:args.env && typeof args.env === 'object' && !Array.isArray(args.env) ? {...args.env} : args.env}),
          ...(args.input === undefined ? {} : {input:args.input}),
        } : request
        const caller = capabilityContext.getStore()
        const parent = caller?.active && caller.next ? getModCapabilitySignal(caller.next) : invocationSignal.getStore()
        let phase: 'nothing' | 'started' | 'ran' = 'nothing'
        let operation: AbortController | undefined
        let signal: AbortSignal | undefined
        let source: ModHookStream | undefined
        const output = createModHookStream((async function* () {
          const {snapshot, table, lease} = scope()
          checkCall(owner, 'process.spawn', table, lease)
          if (owner.state === 'retiring') throw new Error('Module environment unloaded')
          validateModProcessSpawnRequest(input)
          operation = new AbortController()
          owner.processControllers.add(operation)
          signal = AbortSignal.any([operation.signal, owner.controller.signal, ...(parent ? [parent] : [])])
          try {
            // Middleware sees ValueOrDeny; the public facade exposes only the raw process receipt.
            source = stream('process.spawn', input as ModInput, async function* (rewritten, signal) {
              validateModProcessSpawnRequest(rewritten)
              phase = 'started'
              const receipt = yield* owner.operations.process.spawn(rewritten, signal)
              phase = 'ran'
              return {value:receipt}
            }, snapshot, table, {signal, origin:{plugin:owner.declaration.name, tier:owner.declaration.tier}})
            let thrown: {error: unknown} | undefined
            for (;;) {
              const resume = pauseModBudget(caller?.active ? caller.next : undefined)
              let item: IteratorResult<unknown, unknown>
              try { item = await (thrown ? source.throw(thrown.error) : source.next()) }
              finally { resume?.() }
              thrown = undefined
              if (item.done) {
                const result = item.value as {value?: unknown; deny?: string}
                if (typeof result.deny === 'string') {
                  const effect = phase === 'nothing' ? '' : ` ${phase}, and a plugin withheld its result`
                  throw Object.assign(new Error(`${owner.declaration.name}: $.process.spawn${effect}: ${result.deny}`), {name:'HooksError'})
                }
                return result.value
              }
              try { yield item.value } catch (error) { thrown = {error} }
            }
          } finally {
            operation.abort(new Error('Process stream finished'))
            try { if (source) await source.return(undefined) }
            finally { owner.processControllers.delete(operation) }
          }
        })(), reason => { operation?.abort(reason); void source?.return(undefined).catch(() => {}) })
        return {
          next: value => output.next(value),
          throw: error => output.throw(error),
          // Preserve the cancellation entering finally, so revocation does not report it again as a teardown failure.
          return: value => {
            const reason = signal?.aborted ? signal.reason : value instanceof Error ? value : new Error('Module stream closed before completion')
            operation?.abort(reason)
            return output.return(reason)
          },
          result: output.result,
          [Symbol.asyncIterator]() { return this },
        }
      }, 'environment')
      if (noun === 'http' && methods.stream === hostIdentity) {
        wrapped.stream = createModHttpStreamBridge(createModStreamBridge((urlArg: unknown, initArg?: unknown, optionsArg?: unknown) => {
          const caller = capabilityContext.getStore()
          const callerHook = caller?.active ? caller.hook : undefined
          const callbackOwner = caller?.active ? caller.callbackOwner : undefined
          const parent = caller?.active && caller.next ? getModCapabilitySignal(caller.next) : invocationSignal.getStore()
          const optsObj = optionsArg && typeof optionsArg === 'object' && !Array.isArray(optionsArg)
            ? optionsArg as { as?: unknown; signal?: AbortSignal }
            : undefined
          const callOptSignal = optsObj?.signal
          const asMode = optsObj?.as === undefined ? 'text' : optsObj.as
          let operation: AbortController | undefined
          let streamSignal: AbortSignal | undefined
          const output = createModHookStream((async function* () {
            const { snapshot, table, lease } = scope()
            checkCall(owner, 'http.stream', table, lease)
            if (owner.state === 'retiring') throw new Error('Module environment unloaded')
            if (typeof urlArg !== 'string' || urlArg === '') throw new TypeError('http.stream takes a URL string')
            if (initArg !== undefined && (!initArg || typeof initArg !== 'object' || Array.isArray(initArg)))
              throw new TypeError('http.stream init must be an object')
            if (asMode !== 'text' && asMode !== 'bytes')
              throw new TypeError('http.stream options.as must be "text" or "bytes"')
            operation = new AbortController()
            owner.processControllers.add(operation)
            streamSignal = AbortSignal.any([
              operation.signal,
              owner.controller.signal,
              ...(parent ? [parent] : []),
              ...(callOptSignal ? [callOptSignal] : []),
            ])
            try {
              const hearsHttpFetch = testing ||
                [...hostHooks].some(h => matchesModEventPattern(h.registration.event, 'http.fetch')) ||
                snapshot.some(item => item.environment.registrations.some(reg =>
                  matchesModEventPattern(reg.event, 'http.fetch') &&
                  (item !== owner || (callbackOwner !== owner.declaration.name && reg.id !== callerHook?.registrationId)),
                ))
              if (hearsHttpFetch) {
                const resume = pauseModBudget(caller?.active ? caller.next : undefined)
                let dispatched: { value?: { status: number; ok: boolean; headers: Record<string, string>; text: string }; deny?: string }
                try {
                  dispatched = await withReference(owner, () => dispatch(
                    'http.fetch',
                    { url: urlArg, init: (initArg ?? {}) as ModInput },
                    async (rewritten, sig) => ({
                      value: await owner.operations.http.fetch(
                        rewritten.url as string,
                        rewritten.init as Parameters<typeof owner.operations.http.fetch>[1],
                        sig ?? streamSignal!,
                      ),
                    }),
                    snapshot,
                    table,
                    {
                      signal: streamSignal,
                      origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                      ...(callerHook ? { caller: callerHook } : {}),
                    },
                  )) as { value?: { status: number; ok: boolean; headers: Record<string, string>; text: string }; deny?: string }
                } finally { resume?.() }
                if (typeof dispatched.deny === 'string') throw new Error(dispatched.deny)
                const resp = dispatched.value!
                if (resp.text.length > 0) {
                  yield asMode === 'bytes'
                    ? { base64: Buffer.from(resp.text, 'utf8').toString('base64') }
                    : { text: resp.text }
                }
                return { status: resp.status, ok: resp.ok, headers: resp.headers, text: '' }
              }
              const gen = owner.operations.http.stream(
                urlArg,
                (initArg ?? {}) as Parameters<typeof owner.operations.http.stream>[1],
                { as: asMode },
                streamSignal,
              )
              for (;;) {
                const resume = pauseModBudget(caller?.active ? caller.next : undefined)
                let item: IteratorResult<{ text: string } | { base64: string }, { status: number; ok: boolean; headers: Record<string, string>; text: string }>
                try { item = await gen.next() }
                finally { resume?.() }
                if (item.done) return item.value
                yield item.value
              }
            } finally {
              operation.abort(new Error('HTTP stream finished'))
              owner.processControllers.delete(operation)
            }
          })(), reason => { operation?.abort(reason) })
          return {
            next: value => output.next(value),
            throw: error => output.throw(error),
            return: value => {
              const reason = streamSignal?.aborted ? streamSignal.reason : value instanceof Error ? value : new Error('Module stream closed before completion')
              operation?.abort(reason)
              return output.return(reason)
            },
            result: output.result,
            [Symbol.asyncIterator]() { return this },
          }
        }, 'environment'))
      }
      if (noun === 'model' && methods.stream === hostIdentity) {
        wrapped.stream = createModModelBridge(createModStreamBridge((requestArg: unknown, optionsArg?: unknown) => {
          const caller = capabilityContext.getStore()
          const callerHook = caller?.active ? caller.hook : undefined
          const callbackOwner = caller?.active ? caller.callbackOwner : undefined
          const parent = caller?.active && caller.next ? getModCapabilitySignal(caller.next) : invocationSignal.getStore()
          const callOptSignal = optionsArg && typeof optionsArg === 'object' && !Array.isArray(optionsArg)
            ? (optionsArg as { signal?: AbortSignal }).signal
            : undefined
          let operation: AbortController | undefined
          let streamSignal: AbortSignal | undefined
          const emptyModelUsage: ModModelUsage = {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          }
          const output = createModHookStream((async function* () {
            const { snapshot, table, lease } = scope()
            checkCall(owner, 'model.stream', table, lease)
            if (owner.state === 'retiring') throw new Error('Module environment unloaded')
            validateModModelCompleteInput(requestArg, owner.declaration.name)
            if (callOptSignal?.aborted) {
              return { isAnswered: false as const, reason: 'aborted' as const, usage: emptyModelUsage }
            }
            operation = new AbortController()
            owner.processControllers.add(operation)
            streamSignal = AbortSignal.any([
              operation.signal,
              owner.controller.signal,
              ...(parent ? [parent] : []),
              ...(callOptSignal ? [callOptSignal] : []),
            ])
            const reqObj = requestArg as ModInput
            const hasFrom = Object.hasOwn(reqObj, 'from') && reqObj.from !== undefined
            try {
              const hearsModelComplete = testing ||
                [...hostHooks].some(h =>
                  matchesModEventPattern(h.registration.event, 'model.complete') ||
                  (hasFrom && matchesModEventPattern(h.registration.event, 'model.fork')),
                ) ||
                snapshot.some(item => item.environment.registrations.some(reg =>
                  (matchesModEventPattern(reg.event, 'model.complete') ||
                    (hasFrom && matchesModEventPattern(reg.event, 'model.fork'))) &&
                  (item !== owner || (callbackOwner !== owner.declaration.name && reg.id !== callerHook?.registrationId)),
                ))
              const completion = requestServices.getStore()?.modelComplete ?? services.modelComplete ?? createModModelComplete(undefined, undefined, undefined, owner.declaration.name)
              if (hearsModelComplete) {
                const resume = pauseModBudget(caller?.active ? caller.next : undefined)
                let dispatched: { value?: ModModelCompleteResult; deny?: string }
                try {
                  dispatched = await withReference(owner, () => dispatch(
                    'model.complete',
                    reqObj,
                    async (rewritten, sig) => {
                      validateModModelCompleteInput(rewritten)
                      return { value: await completion(rewritten as ModModelCompleteRequest, sig ?? streamSignal) }
                    },
                    snapshot,
                    table,
                    {
                      signal: streamSignal,
                      origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
                      ...(callerHook ? { caller: callerHook } : {}),
                    },
                  )) as { value?: ModModelCompleteResult; deny?: string }
                } catch (error) {
                  if (callOptSignal?.aborted) return { isAnswered: false as const, reason: 'aborted' as const, usage: emptyModelUsage }
                  throw error
                } finally { resume?.() }
                if (typeof dispatched.deny === 'string') {
                  throw Object.assign(new Error(`${owner.declaration.name}: $.model.stream: ${dispatched.deny}`), { name: 'HooksError' })
                }
                const reply = dispatched.value!
                if (reply.isAnswered && reply.text.length > 0) {
                  yield { text: reply.text }
                }
                return reply
              }
              const streamService = requestServices.getStore()?.modelStream ?? services.modelStream
              if (streamService) {
                const gen = streamService(reqObj as ModModelCompleteRequest, streamSignal)
                try {
                  for (;;) {
                    const resume = pauseModBudget(caller?.active ? caller.next : undefined)
                    let item: IteratorResult<{ text: string }, ModModelCompleteResult>
                    try { item = await gen.next() }
                    finally { resume?.() }
                    if (item.done === true) return item.value
                    const chunk = item.value as { text: string }
                    if (chunk.text.length > 0) yield { text: chunk.text }
                  }
                } catch (error) {
                  if (callOptSignal?.aborted) return { isAnswered: false as const, reason: 'aborted' as const, usage: emptyModelUsage }
                  throw error
                } finally {
                  await gen.return({ isAnswered: false, reason: 'aborted', usage: emptyModelUsage }).catch(() => {})
                }
              }
              const resume = pauseModBudget(caller?.active ? caller.next : undefined)
              let reply: ModModelCompleteResult
              try {
                reply = await withReference(owner, () => completion(reqObj as ModModelCompleteRequest, streamSignal))
              } catch (error) {
                if (callOptSignal?.aborted) return { isAnswered: false as const, reason: 'aborted' as const, usage: emptyModelUsage }
                throw error
              } finally { resume?.() }
              if (reply.isAnswered && reply.text.length > 0) {
                yield { text: reply.text }
              }
              return reply
            } finally {
              operation.abort(new Error('Model stream finished'))
              owner.processControllers.delete(operation)
            }
          })(), reason => { operation?.abort(reason) })
          return {
            next: value => output.next(value),
            throw: error => output.throw(error),
            return: value => {
              const reason = streamSignal?.aborted ? streamSignal.reason : value instanceof Error ? value : new Error('Module stream closed before completion')
              operation?.abort(reason)
              return output.return(reason)
            },
            result: output.result,
            [Symbol.asyncIterator]() { return this },
          }
        }, 'environment'), 'stream')
      }
      if (step) wrapped.step = step
      if (noun === 'model') for (const method of ['complete','fork','classify'] as const)
        if (methods[method] === hostIdentity && wrapped[method]) createModModelBridge(wrapped[method],method)
      if (noun === 'agent' && methods.call === hostIdentity && wrapped.call) createModSignalOptionBridge(wrapped.call, 'agent.call')
      if (noun === 'session' && methods.version === hostIdentity && wrapped.version) createModMutableResultBridge(wrapped.version)
      if (noun === 'session' && methods.waitUntil === hostIdentity && wrapped.waitUntil) createModWaitUntilBridge(wrapped.waitUntil)
      if (noun === 'wasm' && methods.compile === hostIdentity && wrapped.compile) createModWasmBridge(wrapped.compile)
      if (noun === 'store') {
        for (const method of ['get', 'set', 'delete'] as const) {
          if (methods[method] === hostIdentity && wrapped[method])
            createModStoreBridge(method, wrapped[method])
        }
      }
      if (noun === 'state') {
        for (const method of ['get', 'set'] as const) {
          if (methods[method] === hostIdentity && wrapped[method])
            createModStateBridge(method, wrapped[method])
        }
      }
      result[noun] = noun === 'ui' && !lease.building
        ? createModUiBridge(wrapped)
        : Object.freeze(wrapped)
    }
    return Object.freeze(Object.fromEntries(inOfficialNounOrder(Object.entries(result))))
  }

  // The host reads only a file the scan listed under the spelling the call used, then
  // hooks on wasm.compile see (and may replace) its bytes; the path is pinned.
  async function compileWasm(owner: Activation, input: ModInput, snapshot: readonly Activation[], table: Nouns,
    signal: AbortSignal | undefined, caller: { plugin: string; registrationId: number } | undefined) {
    const name = owner.declaration.name
    const refused = (reason: string) => Object.assign(new Error(`${name}: $.wasm.compile refused: ${reason}`), {name:'HooksError'})
    const files = owner.declaration.wasm?.files ?? []
    let path: string | undefined
    let base64 = input.base64 as string | undefined
    if (typeof input.path === 'string') {
      const named = files.filter(file => file.spellings.includes(input.path as string))
      if (named.length !== 1)
        throw refused(`a path is a string literal in the call itself, and its hooks module names no such file that way (host rule; the scan lists ${files.map(file => file.path).join(', ') || 'nothing'})`)
      path = named[0]!.path
      base64 = await readModWasmFile(owner.declaration.pluginRoot, path, name, signal)
    } else if (!owner.declaration.wasm?.isMadeAtRunTime) throw refused('its hooks module passes bytes in no $.wasm.compile call (host rule)')
    if (stopped || owner.state === 'disposed')
      throw refused('the hooks module that made the call is no longer loaded (it was reloaded or removed)')
    const result = await withReference(owner, () => dispatch('wasm.compile', { ...(path ? { path } : {}), base64 }, async rewritten => {
      const problem = modWasmBase64Problem(rewritten.base64)
      if (problem) throw Object.assign(new TypeError(`${name}: $.wasm.compile: next() passed ${problem}`), {name:'HooksError'})
      return { value: { base64: rewritten.base64 } }
    }, snapshot, table, {
      signal, origin: { plugin: name, tier: owner.declaration.tier },
      ...(caller ? { caller } : {}),
    })) as { value?: { base64: string }; deny?: string }
    if (typeof result.deny === 'string') throw Object.assign(new Error(`${name}: $.wasm.compile: ${result.deny}`), {name:'HooksError'})
    return result.value
  }

  function capabilityResult(op: string, result: { value?: unknown; deny?: string }) {
    if (['vcs.detect', 'vcs.diff', 'vcs.isolate', 'vcs.list', 'vcs.status', 'vcs.release', 'session.load'].includes(op))
      return result
    if (typeof result.deny === 'string') throw new Error(result.deny)
    return ['agent.spawn', 'tool.call', 'tool.check', 'prompt.fill', 'prompt.submit',
      'prompt.suggest', 'prompt.compose', 'config.set', 'state.get', 'state.set'].includes(op) ? result : result.value
  }

  function hostCallbackFacade(next: ModContinuation, snapshot: readonly Activation[], table: Nouns,
    origin: ModOrigin, lifetime: AbortSignal, alive: () => boolean): Record<string, unknown> {
    const frame = capabilityContext.getStore()
    const callerChain = appendModCallerChain(frame?.active ? frame.callerChain : undefined,
      frame?.active && frame.hook?.plugin === origin.plugin
        ? { plugin: origin.plugin, registration: frame.hook.registrationId }
        : origin.plugin)
    const call = async (op: string, input: ModInput, signal?: AbortSignal) => {
      if (!alive() || stopped) throw new Error('Host callback invocation ended')
      next.signal.throwIfAborted()
      const invocation = combineModModelSignals(next.signal, lifetime)
      const combined = combineModModelSignals(invocation.signal, signal)
      const resume = pauseModBudget(next)
      try {
        const result = op === 'state.get' || op === 'state.set'
          ? await dispatchState(op, input, snapshot, table, { origin, callerChain, signal: combined.signal })
          : await dispatch(op, input, async () => {
            throw new Error(`Unhandled plugin test event: ${op}`)
          }, snapshot, table, { origin, callerChain, signal: combined.signal }) as {value?:unknown;deny?:string}
        return capabilityResult(op, result)
      } finally { combined.cleanup(); invocation.cleanup(); resume?.() }
    }
    const duration = (ms: number, every = false) => {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < (every ? 1 : 0))
        throw new Error('Invalid clock duration')
    }
    const schedule = (kind: 'after' | 'every', ms: number, callback: () => unknown) => {
      duration(ms, kind === 'every')
      if (typeof callback !== 'function') throw new Error('Clock callback must be a function')
      const cancellation = new AbortController()
      const run = async () => {
        do {
          await call(`clock.${kind}`, {ms}, cancellation.signal)
          if (cancellation.signal.aborted || !alive()) return
          await callback()
        } while (kind === 'every' && !cancellation.signal.aborted && alive())
      }
      void run().catch(error => {
        if (!cancellation.signal.aborted && !next.signal.aborted && !lifetime.aborted) diagnostic(origin.plugin, `clock.${kind}`, error)
      })
      return Object.freeze({cancel: () => cancellation.abort()})
    }
    const engine: Record<string, unknown> = {
      plugin: Object.freeze({name:origin.plugin,root:'builtin:claude-code/testing'}),
      clock: Object.freeze({
        now: () => call('clock.now', {}),
        sleep: async (ms: number, {signal}: {signal?:AbortSignal} = {}) => {
          duration(ms)
          await call('clock.sleep', {ms}, signal)
        },
        after: (ms: number, callback: () => unknown) => schedule('after', ms, callback),
        every: (ms: number, callback: () => unknown) => schedule('every', ms, callback),
      }),
    }
    for (const [noun, methods] of Object.entries(Object.keys(table).length ? table : coreHost)) {
      if (noun === 'plugin' || noun === 'clock') continue
      engine[noun] = Object.freeze(Object.fromEntries(Object.keys(methods).map(method => {
        const op = `${noun}.${method}`
        if (op === 'process.spawn' && methods[method] === hostIdentity) return [method, (request: ModInput) => {
          const args = request && typeof request === 'object' && !Array.isArray(request) ? request : undefined
          const input = args ? {
            argv: Array.isArray(args.argv) ? [...args.argv] : args.argv,
            ...(args.cwd === undefined ? {} : {cwd:args.cwd}),
            ...(args.env === undefined ? {} : {env:args.env && typeof args.env === 'object' && !Array.isArray(args.env) ? {...args.env} : args.env}),
            ...(args.input === undefined ? {} : {input:args.input}),
          } : request
          let source: ModHookStream | undefined
          let combined: ReturnType<typeof combineModModelSignals> | undefined
          return createModProcessStream(async (method, value) => {
            if (!source) {
              if (method === 'return') return {done:true, value}
              if (!alive() || stopped) throw new Error('Host callback invocation ended')
              next.signal.throwIfAborted()
              validateModProcessSpawnRequest(input)
              combined = combineModModelSignals(next.signal, lifetime)
              // Test callbacks share the stream chain; its terminal never launches a real child.
              source = stream('process.spawn', input,
                // eslint-disable-next-line require-yield -- A rejecting terminal emits no chunks.
                async function* () {throw new Error('Unhandled plugin test event: process.spawn')},
                snapshot, table, {origin,signal:combined.signal})
            }
            const resume = pauseModBudget(next)
            try {
              const item = await source[method](value)
              if (item.done) {
                combined?.cleanup()
                const receipt = item.value as {value?:unknown;deny?:string}
                if (typeof receipt.deny === 'string')
                  throw Object.assign(new Error(`${origin.plugin}: $.process.spawn: ${receipt.deny}`), {name:'HooksError'})
                return {done:true,value:receipt.value}
              }
              return item
            } catch (error) {combined?.cleanup(); throw error}
            finally {resume?.()}
          })
        }]
        if (op === 'ui.resolve') {
          const realm = createModUiRealm(origin.plugin, isProxy)
          return [method, (input: ModInput) => {
            if (!alive() || stopped) throw new Error('Host callback invocation ended')
            next.signal.throwIfAborted()
            if (next.event !== 'ui.render') throw new Error('UI resolve requires an admitted terminal hook')
            return realm.resolve(input)
          }]
        }
        return [method, (...args: unknown[]) => call(op,
          methods[method] === hostIdentity ? hostInput(op, args) : (args[0] ?? {}) as ModInput)]
      })))
    }
    return Object.freeze(engine)
  }

  const emptyEngine = Object.freeze({})
  function engineFacade(owner: Activation, table: Nouns, snapshot: readonly Activation[] = active): Record<string, unknown> {
    if (!owner.engine) {
      const declared: Nouns = Object.create(null)
      for (const op of owner.declaration.calls) {
        const [noun, method] = op.split('.') as [string, string]
        const bound = table[noun]?.[method] ?? coreHost[noun]?.[method] ?? (noun === 'clock' ? coreClock[method as keyof typeof coreClock] : hostIdentity)
        ;(declared[noun] ??= Object.create(null))[method] = bound
      }
      if (table.plugin) declared.plugin = table.plugin
      owner.engine = engineFor(owner, snapshot, declared, { entries: 0 }, true)
    }
    return owner.engine
  }

  function uiAllowed(owner: Activation, table: Nouns): boolean {
    const current = owner.uiPublished ? nouns : table
    return (binding?.surface != null || attachedClients.size > 0) && owner.state === 'active' && owner.declaration.calls.includes('ui.resolve') &&
      Boolean(table.ui?.resolve && current.ui?.resolve) &&
      ![...(interfaceStates.get(table)?.withheld.get('ui') ?? []), ...(interfaceStates.get(current)?.withheld.get('ui') ?? [])]
        .some(name => name !== owner.declaration.name)
  }

  function hooksFor(snapshot: readonly Activation[], table: Nouns, only?: Activation, drawing?: number, skipOwner?: Activation | readonly Activation[], callerChain?: ModCallerChain): ModDispatchHook[] {
    const trusted = [...hostHooks].map(hook => ({
      ...hook,
      ...(hook.invokeStream ? { invokeStream: (input: ModInput, next: ModStreamNext, catching: boolean) => {
        const entered = { snapshot, table, active: true, callerChain, hook: {plugin:hook.plugin,registrationId:hook.registration.id}, next }
        const run = <T>(call: () => T) => invocationSignal.run(next.signal, () => capabilityContext.run(entered, call))
        return (async function* () {
          let source: AsyncGenerator<unknown, unknown> | undefined
          try {
            source = run(() => hook.invokeStream!(input, next, catching))
            let thrown: { error: unknown } | undefined
            for (;;) {
              const item = await run(() => thrown ? source!.throw(thrown.error) : source!.next())
              thrown = undefined
              if (item.done) return item.value
              try { yield item.value } catch (error) { thrown = { error } }
            }
          } finally {
            try { if (source) await run(() => source!.return(undefined)) }
            finally { entered.active = false }
          }
        })()
      } } : {}),
      invoke: async (input: ModInput, next: import('./types.js').ModNext, catching: boolean) => {
        const entered = { snapshot, table, active: true, callerChain, hook: {plugin:hook.plugin,registrationId:hook.registration.id}, next }
        try {
          return await invocationSignal.run(next.signal, () => capabilityContext.run(entered, () => hook.invoke(input, next, catching)))
        } finally { entered.active = false }
      },
    }))
    return [...trusted, ...snapshot.filter(owner => (!only || owner === only) && owner !== skipOwner && !(Array.isArray(skipOwner) && skipOwner.includes(owner))).flatMap(owner => owner.environment.registrations.map(registration => ({
      plugin: owner.declaration.name,
      tier: owner.declaration.tier,
      registration,
      invokeStream: (input, next, catching) => {
        const entered = { snapshot, table, active: true, callerChain, hook: { plugin: owner.declaration.name, registrationId: registration.id }, next }
        const run = <T>(call: () => T) => invocationSignal.run(next.signal, () => capabilityContext.run(entered, call))
        return (async function* () {
          owner.references++
          let source: ModHookStream | undefined
          try {
            const resumeBudget = pauseModBudget(next)
            try { await owner.environment.setUiAccess(uiAllowed(owner, table)) }
            finally { resumeBudget?.() }
            source = run(() => owner.environment.invokeStream(catching ? registration.catchId! : registration.id, [engineFacade(owner, table, snapshot), input], next))
            let thrown: { error: unknown } | undefined
            for (;;) {
              const item = await run(() => thrown ? source!.throw(thrown.error) : source!.next())
              thrown = undefined
              if (item.done) return item.value
              try { yield item.value } catch (error) { thrown = { error } }
            }
          } finally {
            try { if (source) await run(() => source!.return(undefined)) }
            finally {
              entered.active = false
              owner.references--
              if (owner.state === 'retiring' && owner.references === 0) await disposeActivation(owner)
            }
          }
        })()
      },
      invoke: (input, next, catching) => withReference(owner, async () => {
        const entered = { snapshot, table, active: true, callerChain, hook: { plugin: owner.declaration.name, registrationId: registration.id }, next }
        try {
          if (next.event !== 'engine.create') {
            const resumeBudget = pauseModBudget(next)
            try { await owner.environment.setUiAccess(uiAllowed(owner, table)) }
            finally { resumeBudget?.() }
          }
          if (drawing !== undefined) drawings.get(drawing)?.participants.add(owner)
          const origin = input.origin as { kind?: string } | undefined
          const parent = uiContext.getStore()
          const person = registration.event === 'command.run'
            ? origin?.kind === 'composer' || origin?.kind === 'shortcut'
            : Boolean(parent?.person && parent.active !== false)
          const renderFrame = next.event === 'ui.render'
            ? {
                surface: input.surface as ModRenderSurface,
                requestId: typeof input.requestId === 'string' ? input.requestId : parent?.renderFrame?.requestId ?? '',
                ...(drawing !== undefined ? { drawing } : {}),
              }
            : undefined
          const uiInvocation = { snapshot, table, person, active: true, ...(renderFrame ? { renderFrame } : {}) }
          try {
            const result = await uiContext.run(uiInvocation, () => invocationSignal.run(next.signal, () => capabilityContext.run(entered, () => owner.environment.invoke(
              catching ? registration.catchId! : registration.id,
              [next.event === 'engine.create' ? emptyEngine : engineFacade(owner, table, snapshot), input], next, drawing,
            ))))
            if (next.event === 'session.receive' && next.trace.length === 0 && result && typeof result === 'object' && typeof (result as ModInput).consumed === 'string')
              logForDebugging(`[Mods] ${owner.declaration.name} session.receive consumed: ${String((result as ModInput).consumed).replace(/[\r\n]/g, ' ').replaceAll(String.fromCharCode(27), ' ')}`)
            return result
          } finally { uiInvocation.active = false }
        } finally { entered.active = false }
      }),
    } satisfies ModDispatchHook)))]
  }

  function validateResult(event: string, result: unknown, input?: ModInput) {
    if (event === 'vcs.detect') {
      validateVcsWorkingCopy(result)
      return
    }
    if (event === 'vcs.list') {
      validateVcsListResult(result)
      return
    }
    if (event === 'vcs.diff') {
      validateVcsDiffResult(result)
      return
    }
    if (event === 'vcs.status') {
      validateVcsStatusResult(result)
      return
    }
    if (event === 'vcs.isolate') {
      validateVcsIsolateResult(result)
      return
    }
    if (event === 'vcs.release') {
      validateVcsReleaseResult(result)
      return
    }
    if (event === 'session.load') {
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new TypeError('session.load must return { id } or { skip }')
      const r = result as Record<string, unknown>
      if (!((typeof r.id === 'string' && r.id !== '' && r.skip === undefined) ||
            (typeof r.skip === 'string' && r.id === undefined)))
        throw new TypeError('session.load must return { id: string } or { skip: string }, never both')
      return
    }
    if (event === 'session.state') {
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          !['busy', 'waiting', 'idle'].includes(String((result as ModInput).status)))
        throw new TypeError('session.state must return { status: "busy" | "waiting" | "idle" }')
      return
    }
    if (event === 'session.redact') {
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new TypeError('session.redact must return { value: string } or { deny: string }')
      const r = result as { value?: unknown; deny?: unknown }
      if (typeof r.deny === 'string' && r.value === undefined) return
      if (typeof r.value !== 'string' || r.deny !== undefined)
        throw new TypeError('session.redact must return { value: string } or { deny: string }')
      return
    }
    if (event === 'session.waitUntil' || ['process.send', 'process.end', 'process.signal', 'process.close'].includes(event)) {
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new TypeError(`${event} must return { value: undefined } or { deny: string }`)
      const r = result as { value?: unknown; deny?: unknown }
      if (typeof r.deny === 'string' && r.value === undefined) return
      if (!('value' in r) || r.value !== undefined || r.deny !== undefined)
        throw new TypeError(`${event} must return { value: undefined } or { deny: string }`)
      return
    }
    if (event === 'process.open') {
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new TypeError('process.open must return { value: { token, pid? } } or { deny: string }')
      const r = result as { value?: ModInput; deny?: unknown }
      if (typeof r.deny === 'string' && r.value === undefined) return
      if (!r.value || typeof r.value !== 'object' || Array.isArray(r.value) ||
          typeof r.value.token !== 'string' || r.value.token === '' ||
          (r.value.pid !== undefined && (typeof r.value.pid !== 'number' || !Number.isInteger(r.value.pid))))
        throw new TypeError('process.open must return { value: { token, pid? } } or { deny }')
      return
    }
    if (event === 'process.read') {
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new TypeError('process.read must return { value: ChildPiece } or { deny: string }')
      const r = result as { value?: ModInput; deny?: unknown }
      if (typeof r.deny === 'string' && r.value === undefined) return
      const piece = r.value
      if (!piece || typeof piece !== 'object' || Array.isArray(piece))
        throw new TypeError('process.read value must be a ChildPiece object')
      const validExit = Boolean(
        piece.exit && typeof piece.exit === 'object' && !Array.isArray(piece.exit) &&
        ((piece.exit as ModInput).code === null || typeof (piece.exit as ModInput).code === 'number') &&
        ((piece.exit as ModInput).signal === null || typeof (piece.exit as ModInput).signal === 'string'),
      )
      const validChunk = ['stdout', 'stderr'].includes(String(piece.stream)) &&
        (typeof piece.text === 'string' || typeof piece.base64 === 'string')
      if (!validExit && !validChunk)
        throw new TypeError('process.read value must be { stream, text|base64 } or { exit: { code, signal } }')
      return
    }
    if (event === 'ui.key') {
      if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).length > 0)
        throw new TypeError('ui.key must return {}')
      return
    }
    if (event === 'ui.offer') {
      if (!result || typeof result !== 'object' || Array.isArray(result) || typeof (result as ModInput).isShown !== 'boolean')
        throw new TypeError('ui.offer must return { isShown: boolean }')
      return
    }
    if (event === 'ui.tip') {
      validateUiTipResult(result, input)
      return
    }
    if (event === 'wasm.compile') {
      const envelope = result as { value?: { base64?: unknown } | null; deny?: unknown } | null
      if (typeof envelope?.deny === 'string' && envelope.value === undefined) return
      const problem = envelope?.value && typeof envelope.value === 'object' ? modWasmBase64Problem(envelope.value.base64) : 'no value'
      if (problem) throw Object.assign(new TypeError(`wasm.compile must return { value: { base64 } } or { deny } (got ${problem})`), { shape: problem })
      return
    }
    if (event === 'agent.report') {
      const answer = result as {text?: unknown; consumed?: unknown} | null
      if (!answer || !(typeof answer.text === 'string' && answer.consumed === undefined || typeof answer.consumed === 'string' && answer.text === undefined)) throw new TypeError('agent.report must return text or consumed')
      return
    }
    if (event === 'theme.set' || event === 'theme.clear' || event === 'ui.place') {
      const envelope = result as {value?: ModInput;deny?:unknown} | null
      if (typeof envelope?.deny === 'string') return
      const receipt = envelope?.value, key = event === 'ui.place' ? 'isPlaced' : 'isDrawn'
      if (!receipt || (receipt[key] === true ? typeof receipt.requestId !== 'string' : receipt[key] !== false || typeof receipt.reason !== 'string') ||
          (receipt.requestId !== undefined && typeof receipt.requestId !== 'string')) throw new TypeError(`${event} requires a ${key} receipt in value or deny`)
      return
    }
    if (event === 'prompt.paint') {
      const envelope = result as {value?: ModInput;deny?:unknown} | null
      if (typeof envelope?.deny === 'string') return
      if (typeof envelope?.value?.isPainted !== 'boolean') throw new TypeError('prompt.paint requires isPainted in value or deny')
      validatePromptBox(envelope.value)
      return
    }
    if (event === 'tool.judge') {
      const verdict = result as {decision?: unknown; reason?: unknown} | undefined
      if (!verdict || !['allow','ask','deny'].includes(String(verdict.decision)) || verdict.reason !== undefined && typeof verdict.reason !== 'string') throw new TypeError('tool.judge must return a decision and optional reason')
      return
    }
    if (event === 'telemetry.log' || event === 'telemetry.mark') return validateModTelemetryResult(event, result)
    if (event === 'session.identity') {
      const value = (result as { value?: { kind?: unknown; isVerified?: unknown; deny?: unknown } } | undefined)?.value
      if (!value || typeof value !== 'object' || (typeof value.deny !== 'string' &&
          (typeof value.kind !== 'string' || typeof value.isVerified !== 'boolean')))
        throw new TypeError('session.identity must return { kind, isVerified, ... } or { deny } in value')
      return
    }
    if (event === 'ui.cancelNotify') {
      const reply = result as { value?: { isSent?: unknown }; deny?: unknown } | undefined
      if (typeof reply?.deny !== 'string' && typeof reply?.value?.isSent !== 'boolean') throw new TypeError('ui.cancelNotify must return { value: { isSent } } or deny')
      return
    }
    if (event === 'ui.notify') {
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new TypeError('ui.notify must return value or deny')
      if ('deny' in result && typeof result.deny === 'string') return
      const value = (result as { value?: { isSent?: unknown; channel?: unknown; reason?: unknown } }).value
      if (!value || typeof value !== 'object' || (value.isSent === true
        ? !['iterm2', 'iterm2_with_bell', 'kitty', 'ghostty', 'terminal_bell', 'client'].includes(value.channel as string)
        : value.isSent !== false || !['disabled', 'no-channel', 'no-surface', 'refused'].includes(value.reason as string)))
        throw new TypeError('ui.notify must return { isSent: true, channel } or { isSent: false, reason } in value, or deny')
      return
    }
    if (event === 'prompt.edit') return validatePromptEditResult(result)
    if (event === 'prompt.autocomplete') return validatePromptAutocompleteResult(result)
    if (event === 'prompt.compose') {
      if (!result || typeof result !== 'object' || !Array.isArray((result as ModInput).sections))
        throw new TypeError('prompt.compose must return sections')
      const ids = new Set<string>()
      let session = false
      for (const section of (result as PromptComposeResult).sections) {
        if (!section || typeof section.id !== 'string' || !section.id || ids.has(section.id) ||
            typeof section.text !== 'string' || !['shared', 'session'].includes(section.scope) ||
            session && section.scope === 'shared') throw new TypeError('Invalid prompt.compose section')
        ids.add(section.id)
        session ||= section.scope === 'session'
      }
      return
    }
    if (event === 'prompt.read') {
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new TypeError('prompt.read must return value or deny')
      if ('deny' in result && typeof result.deny === 'string') return
      if (!('value' in result)) throw new TypeError('prompt.read must return value or deny')
      validatePromptBox(result.value)
      return
    }
    if (event === 'prompt.fill') {
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          typeof (result as Partial<{isFilled:boolean}>).isFilled !== 'boolean')
        throw new TypeError('prompt.fill must return isFilled')
      return
    }
    if (event === 'prompt.suggest') {
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          typeof (result as Partial<{isShown:boolean}>).isShown !== 'boolean')
        throw new TypeError('prompt.suggest must return isShown')
      return
    }
    if (event === 'session.receive') return validateSessionReceiveResult(result)
    if (event === 'session.send') return validateSessionSendResult(result)
    if (event === 'session.append') return validateSessionAppendResult(result)
    if (event === 'prompt.mention') return validatePromptMentionResult(result)
    if (event === 'session.attach' || event === 'session.detach') {
      if (!result || typeof result !== 'object' || Array.isArray(result) || typeof (result as ModInput).clientId !== 'string')
        throw new TypeError(`${event} must return clientId`)
      return
    }
    if (event === 'session.compact') {
      validateModCompactResult(result)
      return
    }
    if (event === 'tool.check') {
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          !['allow', 'ask', 'deny'].includes((result as ModInput).decision as string) ||
          ['reason', 'rule', 'hook', 'setting'].some(key => (result as ModInput)[key] !== undefined && typeof (result as ModInput)[key] !== 'string') ||
          ((result as ModInput).decider !== undefined && (result as ModInput).decider !== 'host'))
        throw new TypeError('tool.check must return { decision, reason?, rule?, hook?, setting?, decider? }')
      return
    }
    if (event === 'config.describe') {
      const value = result as {label?:unknown;description?:unknown;isHidden?:unknown} | null
      if (!value || typeof value.label !== 'string' || typeof value.isHidden !== 'boolean' ||
        (value.description !== undefined && typeof value.description !== 'string')) throw new TypeError('config.describe requires label, description and isHidden')
      return
    }
    if (event === 'session.usage') {
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new TypeError('session.usage must return value or deny')
      if ('deny' in result && typeof result.deny === 'string') return
      if (!('value' in result)) throw new TypeError('session.usage must return value or deny')
      validateModSessionUsage(result.value)
      return
    }
    if (event === 'model.fork') {
      const envelope = result as {value?: ModModelForkResult; deny?: string} | null
      if (typeof envelope?.deny === 'string') return
      if (!envelope || !('value' in envelope)) throw new TypeError('model.fork must return value or deny')

      return
    }
    if (event === 'model.complete') {
      if (!result || typeof result !== 'object' || Array.isArray(result) || !('value' in result) && !('deny' in result && typeof result.deny === 'string')) throw new TypeError('model.complete must return value or deny')
      return
    }
    if (event === 'model.classify') {
      if (!result || typeof result !== 'object' || Array.isArray(result) || !('value' in result) && !('deny' in result && typeof result.deny === 'string')) throw new TypeError('model.classify must return value or deny')
      return
    }
    if (event === 'state.get' || event === 'state.set') {
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error(`${event} must return an object or deny`)
      const value = result as ModInput
      if (typeof value.deny === 'string') return
      if (event === 'state.get') {
        if (!Object.hasOwn(value, 'value') || !Number.isSafeInteger(value.version) || (value.version as number) < 0)
          throw new Error('state.get must return value and a non-negative version')
      } else if (typeof value.isSet !== 'boolean' || !Number.isSafeInteger(value.version) || (value.version as number) < 0) {
        throw new Error('state.set must return isSet and a non-negative version')
      }
      return
    }
    if (event === 'env.get' || event === 'env.set') {
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error(`${event} must return value or deny`)
      if ('deny' in result && typeof result.deny === 'string') return
      const written = (result as { value?: { deny?: unknown } }).value
      if (!('value' in result) || (event === 'env.get'
        ? result.value !== undefined && typeof result.value !== 'string'
        : !written || typeof written !== 'object' || Array.isArray(written) || (written.deny !== undefined && typeof written.deny !== 'string')))
        throw new Error(`${event} must return ${event === 'env.get' ? 'a string or undefined' : '{} or { deny }'} in value or deny`)
      return
    }
    if (event.startsWith('clock.')) {
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error(`${event} must return value or deny`)
      if ('deny' in result && typeof result.deny === 'string') return
      if (!('value' in result) || (event === 'clock.now'
        ? typeof result.value !== 'number' || !Number.isFinite(result.value)
        : result.value !== undefined)) throw new Error(`${event} must return ${event === 'clock.now' ? 'a finite number' : 'undefined'} in value or deny`)
      return
    }
    if (event === 'prompt.context') {
      validatePromptContext(result)
      return
    }
    if (event.startsWith('classic.')) {
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new Error(`${event} must return an object`)
      return
    }
    if (event === 'ui.fault') return
    if (event === 'ui.message') {
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new TypeError('ui.message must return an object')
      if (Object.hasOwn(result, 'props') && (result as { props?: unknown }).props !== undefined) {
        const problem = modClientDataProblem((result as { props?: unknown }).props)
        if (problem) throw new TypeError(`ui.message props ${problem}`)
      }
      return
    }
    if (event === 'ui.render') {
      validateModRenderTree(result, input?.surface as ModRenderSurface | undefined)
      if (input?.component === 'Backdrop') validateBackdropTree(result)
      return
    }
    if (event === 'ui.resolve') {
      if (!result || typeof result !== 'object' || Array.isArray(result) || !Object.values(result).every(value => typeof value === 'function'))
        throw new Error('ui.resolve must return an element constructor table')
      return
    }
    if (event === 'ui.focus') {
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new TypeError('ui.focus must return an object')
      const deny = (result as {deny?:unknown}).deny
      if (deny !== undefined && (typeof deny !== 'string' || deny === '')) throw new TypeError('ui.focus deny must be a non-empty string')
      return
    }
    if (['ui.press', 'ui.input', 'ui.select', 'ui.scroll', 'ui.blit'].includes(event)) {
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error(`${event} must return an object`)
      return
    }
    if (result === null || typeof result !== 'object' || Array.isArray(result)) throw new Error(`${event} must return an object`)
    const value = result as Record<string, unknown>
    if (['prompt.section', 'prompt.attachment', 'skill.prompt', 'attribution.text'].includes(event)) {
      if (typeof value.text !== 'string' && !(['prompt.section', 'prompt.attachment'].includes(event) && value.text === null))
        throw new Error(`${event} must return text`)
      return
    }
    if (event === 'tool.describe' || event === 'command.describe') {
      if (typeof value.description !== 'string' || (event === 'command.describe' && typeof value.isHidden !== 'boolean'))
        throw new Error(`${event} must return description${event === 'command.describe' ? ' and isHidden' : ''}`)
      if (event === 'tool.describe' && value.isDeferred !== undefined && typeof value.isDeferred !== 'boolean')
        throw new Error('tool.describe isDeferred must be boolean')
      return
    }
    if (event === 'tool.offer' || event === 'agent.offer') {
      if (typeof value.isOffered !== 'boolean') throw new Error(`${event} must return isOffered`)
      return
    }
    if (event === 'agent.spawn') {
      if (value.deny !== undefined
        ? typeof value.deny !== 'string' || typeof value.model === 'string'
        : typeof value.model !== 'string') throw new Error('agent.spawn must return model or deny, never both')
      return
    }
    if (event === 'tool.call' || event === 'tool.run') {
      if (value.deny === undefined) {
        if (!Object.hasOwn(value, 'result')) throw new Error('tool.call must return result or deny')
      } else if (typeof value.deny !== 'string') throw new Error('tool.call deny must be a string')
      else if (Object.hasOwn(value, 'result')) throw new Error('tool.call must return result or deny, never both')
    }
    if (event === 'plugin.register' && value.allow !== true && typeof value.refuse !== 'string') throw new Error('plugin.register must allow or refuse')
    if (event === 'session.measure') {
      if (!Array.isArray(value.changed) || !value.changed.every(unit => ['context', 'rateLimits', 'cost'].includes(unit)))
        throw new Error('session.measure must return changed units')
      return
    }
    if (event === 'session.start' && typeof value.cwd !== 'string') throw new Error('session.start must return cwd')
    if (event === 'session.stop') {
      if (typeof value.isTurnRunning !== 'boolean') throw new Error('session.stop must return isTurnRunning')
      return
    }
    if (event === 'session.end') {
      if (typeof value.sessionId !== 'string') throw new Error('session.end must return sessionId')
      return
    }
    if (event === 'command.run' && value.text !== undefined && typeof value.text !== 'string') throw new Error('command.run text must be a string')
    if (event === 'turn.start' && typeof value.turnId !== 'string') throw new Error('turn.start must return turnId')
    if (event === 'turn.complete' && typeof value.text !== 'string') throw new Error('turn.complete must return text')
    if (event === 'prompt.submit' && typeof value.text !== 'string' && typeof value.drop !== 'string') throw new Error('prompt.submit must return text or drop')
    if (event === 'store.get' && input?.isVersioned === true) {
      if (typeof value.deny === 'string') return
      if (!('value' in value) || typeof value.version !== 'number' || !Number.isSafeInteger(value.version) || value.version < 0)
        throw new Error('store.get with isVersioned must return { value, version } or { deny }')
      return
    }
    if ((event === 'store.set' || event === 'fs.write') && input?.ifVersion !== undefined) {
      if (typeof value.deny === 'string') return
      const receipt = value.value as ModInput | undefined
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
          typeof receipt.isSet !== 'boolean' || typeof receipt.version !== 'number' ||
          !Number.isSafeInteger(receipt.version) || receipt.version < 0)
        throw new Error(`${event} with ifVersion must return { value: { isSet, version } } or { deny }`)
      return
    }
    if ((event === 'store.delete' || event === 'fs.remove') && input?.ifVersion !== undefined) {
      if (typeof value.deny === 'string') return
      const receipt = value.value as ModInput | undefined
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
          typeof receipt.isDeleted !== 'boolean' || typeof receipt.version !== 'number' ||
          !Number.isSafeInteger(receipt.version) || receipt.version < 0)
        throw new Error(`${event} with ifVersion must return { value: { isDeleted, version } } or { deny }`)
      return
    }
    if (!['tool.call', 'tool.run', 'plugin.register', 'session.start', 'engine.create', 'command.run', 'turn.start', 'turn.complete', 'prompt.submit'].includes(event) && !('value' in value) && typeof value.deny !== 'string') {
      throw new Error(`${event} must return value or deny`)
    }
  }

  function dispatchCallerChain(
    options: ModDispatchOptions,
    context: ReturnType<typeof capabilityContext.getStore>,
    creating = false,
  ): ModCallerChain {
    if (options.callerChain !== undefined) return copyModCallerChain(options.callerChain)
    const prior = context?.active ? context.callerChain : undefined
    if (!options.origin || creating) return copyModCallerChain(prior)
    const caller = options.caller ?? (context?.active ? context.hook : undefined)
    return appendModCallerChain(prior, caller?.plugin === options.origin.plugin
      ? { plugin: caller.plugin, registration: caller.registrationId }
      : options.origin.plugin)
  }

  function dispatchCallerOrigin(chain: ModCallerChain, snapshot: readonly Activation[], fallback?: ModOrigin): ModOrigin | undefined {
    const last = chain.at(-1)
    if (last === undefined) return fallback
    const plugin = typeof last === 'string' ? last : last.plugin
    const tier = snapshot.find(owner => owner.declaration.name === plugin)?.declaration.tier
      ?? [...hostHooks].find(hook => hook.plugin === plugin)?.tier
      ?? (fallback?.plugin === plugin ? fallback.tier : undefined) ?? 'user'
    return { plugin, tier }
  }

  function stream(event: string, input: ModInput,
    core: (input: ModInput, signal?: AbortSignal) => AsyncGenerator<unknown, unknown>,
    snapshot: readonly Activation[] = active, table: Nouns = nouns, options: ModDispatchOptions = {},
  ): ModHookStream {
    if (stopped) throw new Error('Mods runtime disposed')
    if (testTerminal(event))
      // eslint-disable-next-line require-yield -- A rejecting terminal emits no chunks.
      core = async function* () { throw new Error(`Unhandled plugin test event: ${event}`) }
    const cancellation = new AbortController()
    const delivery = new AbortController()
    let activePulls = 0
    let source: ModHookStream | undefined
    let abortDelivery: ReturnType<typeof setTimeout> | undefined
    const clearAbortDelivery = () => { if (abortDelivery !== undefined) clearTimeout(abortDelivery); abortDelivery = undefined }
    const combined = createCombinedAbortSignal(options.signal, { signalB: controller.signal })
    const abort = () => {
      const reason = options.signal?.aborted ? options.signal.reason : controller.signal.reason
      cancellation.abort(typeof reason === 'string' ? Object.assign(new Error(reason), {name:'HooksError'}) : reason)
      if (activePulls === 0 || controller.signal.aborted) delivery.abort(cancellation.signal.reason)
      else {
        abortDelivery ??= setTimeout(() => delivery.abort(cancellation.signal.reason), 5000)
        abortDelivery.unref?.()
      }
    }
    combined.signal.addEventListener('abort', abort, { once: true })
    if (combined.signal.aborted) abort()
    const context = capabilityContext.getStore()
    const callerChain = dispatchCallerChain(options, context)
    const origin = dispatchCallerOrigin(callerChain, snapshot, options.origin)
    const services = requestServices.getStore()
    for (const owner of snapshot) owner.references++
    let entered = false
    let released: Promise<void> | undefined
    const release = () => released ??= (async () => {
      for (const owner of snapshot) {
        owner.references--
        if (owner.state === 'retiring' && owner.references === 0) await disposeActivation(owner)
      }
    })()
    const isCustomStreamEvent = event !== 'turn.step' && event !== 'process.spawn'
    const output = createModHookStream((async function* () {
      entered = true
      try {
        const candidateHooks = hooksFor(snapshot, table, undefined, undefined, undefined, callerChain)
          .filter(hook => !isCustomStreamEvent || hook.registration.event === event)
        source = dispatchModStream({ event, input, core, settleAfterAbort: true, hooks: candidateHooks, signal: cancellation.signal, origin, callerChain,
          ...(hookBudgetMs === undefined ? {} : { budgetMs: hookBudgetMs }),
          ...(catchGraceMs === undefined ? {} : { catchGraceMs }),
          validateInput: (value, received) => {
            if (event === 'turn.step') validateTurnStepInput(value)
            else if (event === 'process.spawn') validateModProcessSpawnRequest(value)
            else if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${event} input must be an object`)
            options.validateInput?.(value, received)
          },
          validateChunk: event === 'turn.step' ? validateTurnStepChunk : event === 'process.spawn' ? (value: unknown) => {
            const chunk = value as {stream?: unknown; text?: unknown} | null
            if (!chunk || typeof chunk !== 'object' || !['stdout','stderr'].includes(chunk.stream as string) || typeof chunk.text !== 'string' || !chunk.text)
              throw new TypeError('process.spawn chunks require {stream: stdout | stderr, text: non-empty string}')
          } : undefined,
          validateResult: (result, previous) => {
            if (event === 'turn.step') validateTurnStepResult(result, input)
            else {
              const receipt = result as {value?: unknown; deny?: unknown} | null
              if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
                  !Object.hasOwn(receipt,'value') && typeof receipt.deny !== 'string')
                throw new TypeError(`${event} hooks must return value or deny`)
            }
            options.validateResult?.(result, previous)
          },
          onFailure: (plugin, error) => hookFailed(plugin, event, error),
        })
        let thrown: { error: unknown } | undefined
        for (;;) {
          const item = await requestServices.run(services ?? {}, () => turnStepCore.run(core, () => thrown ? source!.throw(thrown.error) : source!.next()))
          thrown = undefined
          if (item.done) return item.value
          try { yield item.value } catch (error) { thrown = { error } }
        }
      } finally {
        try { if (source) await source.return(event !== 'turn.step' && cancellation.signal.aborted ? cancellation.signal.reason : undefined) }
        finally {
          clearAbortDelivery(); combined.signal.removeEventListener('abort', abort); combined.cleanup()
          await release()
        }
      }
    })(), error => {
      clearAbortDelivery(); cancellation.abort(error)
      // Explicit close cancels the pending chain immediately; signal-driven
      // cancellation of an active pull instead lets the hook settle first.
      void source?.return(event !== 'turn.step' ? error : undefined).catch(() => {})
      combined.signal.removeEventListener('abort', abort)
      combined.cleanup()
    }, delivery.signal)
    void output.result.then(undefined, () => {
      if (!entered) return release()
    }).catch(error => diagnostic('engine', event, error))
    const pull = async (method: 'next' | 'throw', value: unknown) => {
      activePulls++
      try { return await output[method](value) }
      finally { activePulls-- }
    }
    return {
      next: value => pull('next', value),
      throw: error => pull('throw', error),
      return: value => {
        if (combined.signal.aborted) delivery.abort(cancellation.signal.reason)
        return output.return(value)
      },
      result: output.result,
      [Symbol.asyncIterator]() { return this },
    }
  }

  async function dispatch(
    event: string,
    input: ModInput,
    core: (input: ModInput, signal?: AbortSignal) => Promise<unknown>,
    snapshot: readonly Activation[] = active,
    table: Nouns = nouns,
    options: ModDispatchOptions & { origin?: ModOrigin; only?: Activation; skipOwner?: Activation | readonly Activation[]; drawing?: number; projectNext?: (plugin:string, result:unknown) => Promise<unknown>; validateRenderTree?: (tree: unknown) => void; onFailure?: (error: unknown) => void } = {},
  ) {
    if (stopped) throw new Error('Mods runtime disposed')
    // Official 2.1.292+ raises filesystem entry paths against the invocation's cwd.
    const pathField = event === 'fs.ancestors' ? 'of' : 'path'
    const pathBase = fsPathEvents.has(event) || fsPairEvents.has(event) || event === 'fs.ancestors' ? services.cwd?.() ?? binding?.cwd ?? process.cwd() : undefined
    if (pathBase !== undefined) input = fsPairEvents.has(event) ? raiseFsPair(input, pathBase) : raiseFsPath(input, pathBase, pathField)
    const context = capabilityContext.getStore()
    // Preserve the cancellation reason for every event, including nested host calls.
    const combined = combineModModelSignals(options.signal, controller.signal)
    const callerChain = dispatchCallerChain(options, context, event === 'engine.create')
    const origin = dispatchCallerOrigin(callerChain, snapshot, options.origin)
    const pinsProvider = ['tool.describe', 'command.describe', 'tool.offer', 'agent.offer', 'agent.spawn'].includes(event)
    const provider = pinsProvider ? structuredClone(input.provider) : undefined
    for (const owner of snapshot) owner.references++
    const dispatchServices = requestServices.getStore() ?? {}
    try {
      if (testTerminal(event))
        core = async () => { throw new Error(`Unhandled plugin test event: ${event}`) }
      const runDispatch = () => requestServices.run(dispatchServices, () => dispatchModEvent({
        event, input, hooks: hooksFor(snapshot, table, options.only, options.drawing, options.skipOwner, callerChain)
          .filter(hook => !['ui.fault', 'ui.message'].includes(event) || !options.only || hook.plugin === options.only.declaration.name)
          // Broad patterns (*, <noun>.*) skip streaming custom noun methods.
          .filter(hook => hook.registration.isStream !== true)
          // Only managed and built-in tiers hook the session's identity.
          .filter(hook => event !== 'session.identity' || hook.tier !== 'user')
          // ui.key scoping: without matcher.plugin, a hook hears only its own plugin's keys and unowned (Prompt) keys.
          .filter(hook => {
            if (event !== 'ui.key') return true
            const matcher = hook.registration.matcher
            if (matcher && typeof matcher === 'object' && !Array.isArray(matcher) && Object.hasOwn(matcher, 'plugin')) {
              return true
            }
            return input.plugin === undefined || input.plugin === hook.plugin
          })
          .map(hook => {
            if (event !== 'ui.key') return hook
            const matcher = hook.registration.matcher
            if (matcher && typeof matcher === 'object' && !Array.isArray(matcher) && (matcher as Record<string, unknown>).plugin === '*') {
              const { plugin: _wildcard, ...restMatcher } = matcher as Record<string, unknown>
              return {
                ...hook,
                registration: {
                  ...hook.registration,
                  matcher: Object.keys(restMatcher).length > 0 ? (restMatcher as typeof matcher) : undefined,
                },
              }
            }
            return hook
          }),
        // state.* cores are the hook's own reads and writes; everything else is
        // host work (a tool, a subagent) that must not inherit the hook's snapshot.
        core: event.startsWith('state.') ? core : (value, coreSignal) => state.outside(() => core(value, coreSignal)),
        signal: combined.signal, origin, callerChain,
        projectNext: options.projectNext,
        ...(event === 'prompt.edit'
          ? { budgetMs: promptEditBudgetMs }
          : hookBudgetMs === undefined ? {} : { budgetMs: hookBudgetMs }),
        ...(catchGraceMs === undefined ? {} : { catchGraceMs }),
        reportDirectCoreFailure: options.reportDirectCoreFailure,
        onHooks: options.onHooks,
        validateResult: (result, nextResults) => {
          if (event === 'ui.render' && options.validateRenderTree) options.validateRenderTree(result)
          else validateResult(event, result, input)
          if (event === 'ui.focus' && (result as {deny?:unknown}).deny !== undefined && nextResults.some(value => (value as {deny?:unknown}).deny === undefined)) throw new TypeError('ui.focus cannot deny after next() committed a move')
          if (['store.set', 'store.delete', 'fs.write', 'fs.remove'].includes(event) && input.ifVersion !== undefined &&
              typeof (result as {deny?:unknown})?.deny === 'string' && nextResults.some(value => typeof (value as {deny?:unknown})?.deny !== 'string')) {
            throw new Error(`${event} cannot deny after next() was answered under ifVersion`)
          }
          options.validateResult?.(result, nextResults)
        },
        validateInput: (value, received) => {
          if (event === 'theme.set') validateTheme(value)
          if (event === 'prompt.paint') validatePromptPaint(value)
          if (event === 'ui.render' && (input.component === 'Backdrop' || input.component === 'Placed') && !isDeepStrictEqual(value,input))
            throw new TypeError(`${input.component} render facts cannot be changed`)
          if (event === 'ui.key') validateUiKeyRewrite(value, received)
          if (event === 'ui.tip') validateUiTipCandidatesRewrite(value, received)
          if (event === 'ui.offer' && !isDeepStrictEqual(value, received))
            throw new TypeError('ui.offer fields are pinned and cannot be rewritten')
          if (['vcs.detect', 'vcs.diff', 'vcs.list', 'vcs.status'].includes(event) && !isDeepStrictEqual(value, received))
            throw new TypeError(`${event} fields are pinned and cannot be rewritten`)
          if (event === 'vcs.isolate' && (
            value.name !== received.name || value.from !== received.from ||
            value.for !== received.for || value.agentId !== received.agentId ||
            value.parentAgentId !== received.parentAgentId
          )) {
            throw new TypeError('vcs.isolate identity fields cannot be rewritten')
          }
          if (event === 'vcs.release' && (
            value.path !== received.path || value.name !== received.name ||
            value.vcs !== received.vcs || value.agentId !== received.agentId
          )) {
            throw new TypeError('vcs.release identity fields cannot be rewritten')
          }
          if (['process.send', 'process.end', 'process.read', 'process.signal', 'process.close'].includes(event) &&
              (value.token !== received.token || !isDeepStrictEqual(value.subject, received.subject))) {
            throw new TypeError(`${event} cannot rewrite token or subject`)
          }
          if (event === 'session.redact' && (typeof value.text !== 'string' || value.text.length > MAX_SESSION_REDACT_LENGTH))
            throw new TypeError(`session.redact text must be a string up to ${MAX_SESSION_REDACT_LENGTH} characters`)
          if (event === 'session.state' && !isDeepStrictEqual(value, received))
            throw new TypeError('session.state fields are pinned and cannot be rewritten')
          if (event === 'prompt.autocomplete') validatePromptAutocompleteInput(value, received)
          if (event === 'ui.copy') validateModUiCopyArgs(value)
          if (event === 'ui.cancelNotify') validateNotifyKey(value.key)
          if (event === 'ui.notify') validateNotifySchedule(value)
          if (event === 'ui.notify' && (typeof value.text !== 'string' || value.title !== undefined && typeof value.title !== 'string'))
            throw new TypeError('ui.notify takes { text, title? } as strings')
          if (event === 'prompt.edit') validatePromptEditInput(value, received)
          if (event === 'agent.spawn') validateModAgentSpawnInput(value, received)
          if (event === 'tool.check' && !isDeepStrictEqual(value, input)) throw new Error('tool.check cannot rewrite tool, input or tool_use_id')
          if (event === 'model.fork' && (typeof value.prompt !== 'string' || Object.keys(value).some(key => key !== 'prompt')))
            throw new TypeError('model.fork takes only {prompt: string}')
          if (event === 'prompt.compose') {
            validateComposeInput(value)
            if (value.model !== input.model) throw new TypeError('prompt.compose cannot rewrite model')
          }
          if (event === 'session.usage') validateModSessionUsageArgs(value)
          if (event === 'session.compact') {
            validateModCompactInput(value)
            if (value.trigger !== input.trigger || value.agentId !== input.agentId)
              throw new Error('session.compact cannot rewrite trigger or agentId')
          }
          if (['store.set', 'store.delete', 'fs.write', 'fs.remove'].includes(event) && value.ifVersion !== undefined) {
            readIfVersionOption(event, { ifVersion: value.ifVersion })
          }
          if (pinsProvider && !isDeepStrictEqual(value.provider, provider)) throw new Error(`${event} cannot rewrite provider`)
          options.validateInput?.(value, received)
        },
        restoreInput: (value, received) => {
          let current = value
          if (event === 'store.get' && received.isVersioned === true && !Object.hasOwn(current, 'isVersioned')) {
            current = { ...current, isVersioned: true }
          }
          if (['store.set', 'store.delete', 'fs.write', 'fs.remove'].includes(event) && received.ifVersion !== undefined && !Object.hasOwn(current, 'ifVersion')) {
            current = { ...current, ifVersion: received.ifVersion }
          }
          // fs.ancestors forwards a rewritten of literally; path-based calls raise it again.
          if (pathBase !== undefined && event !== 'fs.ancestors') {
            return fsPairEvents.has(event) ? raiseFsPair(current, pathBase) : raiseFsPath(current, pathBase, pathField)
          }
          if (event === 'session.measure') return received
          if (event === 'telemetry.log' && !Object.hasOwn(current,'to')) return {...current,to:received.to}
          if (event === 'prompt.autocomplete') return restorePromptAutocompleteInput(current, received)
          if (event === 'ui.key') {
            const restored = { ...current }
            for (const key of ['key', 'ctrl', 'shift', 'meta', 'component', 'requestId', 'plugin']) {
              if (!Object.hasOwn(restored, key) && Object.hasOwn(received, key)) restored[key] = received[key]
            }
            return restored
          }
          if (['process.send', 'process.end', 'process.read', 'process.signal', 'process.close'].includes(event)) {
            const restored = { ...current }
            for (const key of ['token', 'subject']) {
              if (!Object.hasOwn(restored, key) && Object.hasOwn(received, key)) restored[key] = received[key]
            }
            return restored
          }
          if (event === 'prompt.edit') {
            const restored = {...current}
            for (const key of ['origin', 'key']) if (!Object.hasOwn(restored, key) && Object.hasOwn(received, key)) restored[key] = received[key]
            return restored
          }
          if (event === 'agent.spawn') return restoreModAgentSpawnInput(options.restoreInput?.(current, received) ?? current, received)
          const restored = options.restoreInput?.(current, received) ?? current
          if (event === 'session.compact' && restored.agentId === undefined && received.agentId !== undefined)
            return { ...restored, agentId: received.agentId }
          if (event !== 'prompt.context') return restored
          validatePromptContext(received)
          return reconcilePromptContext(restored, received)
        },
        restoreResult: event === 'session.attach' || event === 'session.detach'
          ? (_result: unknown, previous: unknown, called: boolean) => ({
              clientId: ((called ? previous : input) as ModInput).clientId,
            })
          : event === 'session.measure'
            ? (_result: unknown, previous: unknown) => ({
                changed: structuredClone((previous as ModInput).changed),
              })
            : event === 'store.get' && input.isVersioned === true
              ? (result: unknown, previous: unknown, called: boolean) => {
                  if (!called || !result || typeof result !== 'object' || Array.isArray(result)) return result
                  const r = result as ModInput
                  if (typeof r.deny === 'string' || r.version !== undefined) return result
                  const prev = previous as ModInput | undefined
                  return typeof prev?.version === 'number' ? { ...r, version: prev.version } : result
                }
            : ['store.set', 'store.delete', 'fs.write', 'fs.remove'].includes(event) && input.ifVersion !== undefined
              ? (result: unknown, previous: unknown, called: boolean) => {
                  if (!called || !result || typeof result !== 'object' || Array.isArray(result)) return result
                  const r = result as ModInput
                  if (typeof r.deny === 'string' || r.value !== undefined) return result
                  const prev = previous as ModInput | undefined
                  return prev && prev.value !== undefined ? { ...r, value: prev.value } : result
                }
            : event === 'prompt.fill'
              ? (result: unknown, previous: unknown, called: boolean) => {
                  if (!result || typeof result !== 'object' || Array.isArray(result)) return result
                  const {refusal, ...filled} = result as PromptFillResult
                  const below = previous as PromptFillResult | undefined
                  return called && filled.isFilled === false && below?.isFilled === false &&
                    refusal !== undefined && refusal === below.refusal ? {...filled,refusal} : filled
                }
              : event === 'prompt.context'
                ? (result: unknown, previous: unknown) => {
                    validatePromptContext(previous)
                    return reconcilePromptContext(result, previous)
                  }
                : event === 'tool.check'
                  ? (result: unknown) => {
                      if (!result || typeof result !== 'object' || Array.isArray(result)) return result
                      const value = result as ModInput
                      // A hook's own ceiling is dropped: the ceiling is the engine's, and none is set in this build.
                      return { decision: value.decision, ...Object.fromEntries(['reason', 'rule', 'hook', 'setting', 'decider'].filter(key => value[key] !== undefined).map(key => [key, value[key]])) }
                    }
                  : options.restoreResult,
        onFailure: (plugin, error) => { hookFailed(plugin, event, error); options.onFailure?.(error) },
      }))
      if (event === 'ui.render' && typeof input.plugin !== 'string') {
        const instance = `${String(input.surface)}\0${String(input.component)}\0${String(input.requestId)}`
        return await state.render(instance, () => state.dispatch(runDispatch))
      }
      return await state.dispatch(runDispatch)
    } finally {
      combined.cleanup()
      for (const owner of snapshot) {
        owner.references--
        if (owner.state === 'retiring' && owner.references === 0) await disposeActivation(owner)
      }
    }
  }

  /** Why the built $ has no event for one of the module's registrations (or mismatches streaming parity), if so. */
  function unprovidedEvent(owner: Activation, table: Nouns, owners: ReadonlyMap<string, string>): string | undefined {
    for (const registration of owner.environment.registrations) {
      const { event, isStream } = registration
      const negated = event.startsWith('!')
      const [noun, method] = (negated ? event.slice(1) : event).split('.') as [string, string | undefined]
      if (method === undefined || engineEventNouns.has(noun)) continue
      const methods = Object.hasOwn(table, noun) ? table[noun]! : undefined
      if (method === '*') {
        if (methods && Object.keys(methods).length) continue
      } else if (methods && Object.hasOwn(methods, method)) {
        const methodIsStream = customStreamMethods.has(methods[method]!)
        if (Boolean(isStream) !== methodIsStream) {
          return methodIsStream
            ? `registered ${event} without an async generator, but $.${noun}.${method} (${owners.get(noun)}) streams`
            : `registered ${event} with an async generator, but $.${noun}.${method} (${owners.get(noun)}) does not stream`
        }
        continue
      }
      return negated || method === '*' ? `registered on("${event}"), ${negated ? 'whose negated pattern selects no event' : 'which selects no event'}`
        : methods ? `registered ${event}, but $.${noun} (${owners.get(noun)}) has no method ${method}`
        : `registered ${event}, but no loaded plugin provides $.${noun}`
    }
    return undefined
  }

  async function build(
    snapshot: Activation[],
    replacements = new Map<Activation, Activation>(),
    refresh?: { previous: readonly Activation[]; changed: ReadonlySet<Activation>; table?: Nouns },
    order: readonly string[] = snapshot.map(owner => owner.declaration.storageId),
    // A cold start builds $ before every plugin is loaded; a plugin still to come can provide the event.
    checkRegistrations = true,
  ): Promise<{ modules: Activation[]; table: Nouns }> {
    const previousTable = refresh?.table ?? nouns
    const previousInterface = refresh?.table ? interfaceStates.get(refresh.table)! : lastInterface
    let modules = [...snapshot]
    for (;;) {
      const names = new Set(modules.map(owner => owner.declaration.name))
      const replacedNames = new Set(refresh?.previous.filter(previous =>
        !modules.includes(previous) || [...replacements].some(([candidate, old]) => old === previous && modules.includes(candidate)),
      ).map(owner => owner.declaration.name))
      const state: InterfaceState = refresh ? {
        owners: new Map([...previousInterface.owners].filter(([noun, owner]) =>
          owner === 'engine' || names.has(owner) && (!replacedNames.has(owner) || owner !== previousInterface.owners.get(noun)))),
        withheld: new Map([...previousInterface.withheld].flatMap(([noun, owners]) => {
          const retained = new Set([...owners].filter(owner => names.has(owner) && !replacedNames.has(owner)))
          return retained.size ? [[noun, retained] as const] : []
        })),
      } : {
        owners: new Map([...previousInterface.owners].filter(([, owner]) => owner === 'engine' || names.has(owner))),
        withheld: new Map(),
        carried: new Map([...previousInterface.withheld].map(([noun, owners]) => [noun, new Set([...owners].filter(owner => names.has(owner)))])),
      }
      for (const [noun, owners] of crashedWithholders) {
        const missing = new Set([...owners].filter(owner => !names.has(owner)))
        if (missing.size) state.withheld.set(noun, missing)
      }
      const base: Nouns = refresh ? Object.fromEntries(Object.entries(previousTable).filter(([noun]) => {
        const owner = previousInterface.owners.get(noun)
        return owner === undefined || owner === 'engine' || !replacedNames.has(owner)
      })) : { clock: coreClock, ...coreHost }
      interfaceStates.set(base, state)
      const leases: CapabilityLease[] = []
      let failed: Activation | undefined
      const folding = refresh ? modules.filter(owner => refresh.changed.has(owner)) : modules
      const hooks = folding.flatMap(owner => hooksFor([owner], base).filter(hook => matchesModEventPattern(hook.registration.event, 'engine.create')).map(hook => ({
        ...hook,
        invoke: async (input: ModInput, next: ModNext, catching: boolean) => {
          let before = base
          let called = false
          const views: { noun: string; view: object; methods: Nouns[string] }[] = []
          const descend = async (input: ModInput, tier?: ModTier) => {
            before = await (tier === undefined ? next(input) : next.to(input, tier)) as Nouns
            called = true
            const lease: CapabilityLease = { entries: 0, building: true }
            leases.push(lease)
            const built = engineFor(owner, snapshot, before, lease)
            for (const [noun, view] of Object.entries(built)) views.push({ noun, view: view as object, methods: before[noun]! })
            return built
          }
          const continuation = Object.defineProperties((input: ModInput) => descend(input), {
            ...Object.getOwnPropertyDescriptors(next),
            to: { value: (input: ModInput, tier: ModTier) => descend(input, tier) },
          }) as ModNext
          const result = await hook.invoke(input, continuation, catching) as Nouns
          if (!result || typeof result !== 'object')
            throw Object.assign(new Error(`${owner.declaration.name}: engine.create must return $ ({ ...await next(e), <noun>: { <event>() {} } }), not ${typeof result}`), {name:'HooksError'})
          if (Array.isArray(result)) throw new Error('engine.create must return an interface')
          if (!called) state.endedBy = owner.declaration.name
          const table: Nouns = Object.create(null)
          for (const [noun, methods] of Object.entries(result)) {
            if (!methods || typeof methods !== 'object')
              throw Object.assign(new Error(`${owner.declaration.name}: $.${noun} must be an object of methods, not ${typeof methods}`), {name:'HooksError'})
            if (Array.isArray(methods)) throw new Error(`Invalid noun ${noun}`)
            // Ordinary noun objects are cloned across the Worker; their host
            // callable identities survive, while the clock has its own wire tag.
            const inherited = views.find(item => item.noun === noun && (item.view === methods ||
              noun !== 'clock' && Object.keys(methods).length === Object.keys(item.view).length &&
              Object.entries(methods).every(([method, fn]) => fn === (item.view as Nouns[string])[method])))?.methods
            if (inherited) { table[noun] = inherited; continue }
            if (noun === 'plugin') throw new Error('engine.create may not replace plugin identity')
            const entries = Object.entries(methods)
            const [method] = entries.find(([, fn]) => typeof fn !== 'function') ?? []
            if (method !== undefined)
              throw Object.assign(new Error(`${owner.declaration.name}: $.${noun}.${method} is not a function; an interface is an object of methods (a value another plugin can call)`), {name:'HooksError'})
            const provider = state.owners.get(noun)
            const legacyTelemetry = noun === 'telemetry' && provider === 'engine' &&
              (owner.declaration.tier === 'builtin' || owner.declaration.tier === 'core')
            if (noun === 'telemetry' && !legacyTelemetry && provider !== owner.declaration.name)
              throw Object.assign(new Error(`${owner.declaration.name}: engine.create replaced $.telemetry, added by core; to change what a method does, hook the method`), {name:'HooksError'})
            if (provider !== undefined && provider !== owner.declaration.name && !legacyTelemetry) {
              const by = [...(state.withheld.get(noun) ?? []), ...(state.carried?.get(noun) ?? [])].at(-1) ?? state.endedBy
              throw new Error(`engine.create may not replace noun ${noun}, owned by ${provider}${by ? ` (withheld by ${by})` : ''}`)
            }
            state.owners.set(noun, owner.declaration.name)
            table[noun] = Object.fromEntries(entries.map(([method, fn]) => {
              let wrapped = owner.methods.get(fn)
              if (!wrapped) {
                const isRemoteStream = isModRemoteStreamFunction(fn) || Object.prototype.toString.call(fn) === '[object AsyncGeneratorFunction]'
                wrapped = isRemoteStream
                  ? (async function* (...args: unknown[]) {
                      owner.references++
                      try {
                        if (owner.state === 'candidate') throw new Error('Module has not been admitted')
                        return yield* (fn(...args) as AsyncGenerator<unknown, unknown>)
                      } finally {
                        owner.references--
                        if (owner.state === 'retiring' && owner.references === 0) await disposeActivation(owner)
                      }
                    })
                  : ((...args: unknown[]) => withReference(owner, async () => {
                      if (owner.state === 'candidate') throw new Error('Module has not been admitted')
                      return fn(...args)
                    }))
                if (isRemoteStream) customStreamMethods.add(wrapped)
                owner.methods.set(fn, wrapped)
              }
              return [method, wrapped]
            }))
          }
          for (const [noun, methods] of inOfficialNounOrder(Object.entries(before))) {
            if (Object.hasOwn(result, noun)) continue
            // Official 2.1.329 gives each plugin its own $.plugin outside the fold's table, so none withholds it.
            if (noun === 'plugin') { table[noun] = methods; continue }
            if (owner.declaration.tier === 'user')
              throw Object.assign(new Error(`${owner.declaration.name}: engine.create withheld $.${noun}, added by ${state.owners.get(noun) === 'engine' ? 'core' : state.owners.get(noun)}; it runs in the user tier (no managed source vouches for the copy it loaded from), where a plugin adds nouns and withholds none`), {name:'HooksError'})
            const withholders = state.withheld.get(noun) ?? new Set<string>()
            withholders.add(owner.declaration.name)
            state.withheld.set(noun, withholders)
            table[noun] = methods
          }
          interfaceStates.set(table, state)
          return table
        },
      })))
      try {
        const table = await dispatchModEvent({
          event: 'engine.create', input: { plugins: folding.map(item => item.declaration.name) },
          hooks, core: async () => base, signal: controller.signal,
          onFailure: (plugin, error) => {
            if (failed) return
            failed = modules.find(item => item.declaration.name === plugin)
            // engine.create has no hook budget: a live hook failure is threw/shape.
            // Worker death instead abandons this fold and must never become a gate.
            if (failed && !hostDead && !controller.signal.aborted)
              unloadedSteps.set(failed.declaration.storageId, { declaration: failed.declaration, order: [...order] })
            // Official 2.1.329 unloads the module and says so as a load failure, its message without the plugin prefix.
            const message = error instanceof Error ? error.message : String(error)
            const words = message.startsWith(`${plugin}: `) ? message.slice(plugin.length + 2) : message
            if (failed && !hostDead) diagnostic(plugin, 'load', `hooks module did not load: engine.create failed (${words})`, undefined, failed.declaration.storageId)
            else diagnostic(plugin, 'engine.create', error)
          },
        }) as Nouns
        // Official 2.1.329 unloads a module that registers an event the built $ does not have.
        for (const owner of failed || !checkRegistrations ? [] : modules) {
          if (owner.declaration.isNative) continue
          const reason = unprovidedEvent(owner, table, state.owners)
          if (!reason) continue
          failed = owner
          if (!hostDead && !controller.signal.aborted)
            unloadedSteps.set(owner.declaration.storageId, { declaration: owner.declaration, order: [...order] })
          diagnostic(owner.declaration.name, 'load', `hooks module did not load: the $ build failed (${reason})`, undefined, owner.declaration.storageId)
          break
        }
        if (!failed) {
          for (const owner of modules) unloadedSteps.delete(owner.declaration.storageId)
          return { modules, table }
        }
      } catch (error) { if (!failed) throw error }
      finally { for (const lease of leases) lease.building = false }
      modules = modules.filter(owner => owner !== failed)
      if (!active.includes(failed!)) await disposeActivation(failed!)
    }
  }

  const uiSurfaces: readonly ModRenderSurface[] = ['terminal', 'desktop', 'mobile', 'vscode']
  const uiComponents: readonly ModRenderComponent[] = MOD_RENDER_COMPONENTS

  async function composeUiTables(snapshot: readonly Activation[], table: Nouns) {
    const composed = new Map<ModEnvironment, ReadonlyMap<string, object>>()
    const resolverRegistrations = (owner: Activation) => owner.environment.registrations.filter(registration => registration.event === 'ui.resolve')
    for (const owner of snapshot) {
      if (!owner.declaration.calls.includes('ui.resolve')) continue
      const tables = new Map<string, object>()
      for (const surface of uiSurfaces) for (const component of uiComponents) {
        const input = { surface, component }
        let elements: unknown = createModUiCoreTable(surface, component)
        for (const provider of [...snapshot].reverse()) {
          if (provider === owner) continue
          for (const registration of [...resolverRegistrations(provider)].reverse()) {
            const downstream = elements
            const next = Object.assign(async () => downstream, {
              to: async () => downstream,
              is: () => false,
              signal: controller.signal,
              event: 'ui.resolve',
              origin: { plugin: 'engine', tier: 'core' as const },
              trace: [],
              budget: { ms: 0, remainingMs: Infinity },
            })
            elements = await withReference(provider, async () => provider.environment.invoke(registration.id, [engineFacade(provider, table, snapshot), input], next))
            validateResult('ui.resolve', elements, input)
          }
        }
        tables.set(`${surface}:${component}`, Object.freeze(elements as object))
      }
      composed.set(owner.environment, tables)
    }
    return composed
  }

  // `asked` already let the candidate in: they are not asked again, but stay in the call's snapshot.
  async function admit(candidate: ModDeclaration, judges: readonly Activation[], table: Nouns, asked?: readonly Activation[]) {
    const result = await dispatch('plugin.register', {
      name: candidate.name, tier: candidate.tier, root: candidate.pluginRoot, provenance: candidate.storageId,
      ...(candidate.version === undefined ? {} : { version: candidate.version }),
      uses: {
        events: candidate.events, calls: candidate.calls,
        ...(candidate.env ? { env: candidate.env } : {}),
        ...(candidate.state ? { state: candidate.state } : {}),
      },
    }, async () => ({ allow: true }), judges, table, asked ? { skipOwner: asked } : {}) as { allow?: true; refuse?: string }
    return result.refuse
  }

  function judgesFor(candidate: ModDeclaration, before: readonly Activation[], after: readonly Activation[], unadmitted?: { has(owner: Activation): boolean }) {
    const live = (judge: Activation) => judge.state === 'active' || unadmitted?.has(judge)
    const eligible = before.filter(judge => live(judge) && (candidate.tier === 'user' || judge.declaration.tier !== 'user'))
    if (candidate.isNative) return eligible.filter(judge => judge.declaration.isNative)
    return [...eligible, ...after.filter(judge => live(judge) && (candidate.tier === 'user' ? judge.declaration.tier !== 'user' : judge.declaration.isNative))]
  }

  async function publish(
    built: { modules: Activation[]; table: Nouns },
    replacements = new Map<Activation, Activation>(),
    previouslyActive: readonly Activation[] = active,
  ) {
    let uiTables = await composeUiTables(built.modules, built.table)
    let publishUiTables = await host.prepareUiTables(
      uiTables,
      built.modules.filter(owner => !previouslyActive.includes(owner) && uiTables.has(owner.environment)).map(owner => owner.environment),
    )
    const prepared = new Set<Activation>()
    const uiPublications = new Map<Activation, () => Promise<void>>()
    if (binding) {
      for (;;) {
        let failed: Activation | undefined
        for (const owner of built.modules) {
          if (owner.state !== 'active') continue
          owner.engineScope = { snapshot: built.modules, table: built.table }
          if (owner.started) {
            if (!owner.uiPublished) prepared.add(owner)
            continue
          }
          owner.started = true
          const input = { cwd: binding.cwd, surface: binding.surface, isInteractive: binding.isInteractive }
          try {
            await dispatch('session.start', input, async () => ({ cwd: input.cwd }), built.modules, built.table, {
              only: owner,
            })
            commands.validateCommit(owner, replacements.get(owner), [...prepared])
            tools.validateCommit(owner, replacements.get(owner), [...prepared])
            agents.validateCommit(owner, replacements.get(owner), [...prepared])
            uiPublications.set(owner, await uiContext.run(
              { snapshot: built.modules, table: built.table, person: false },
              () => ui.prepareCommit(owner, replacements.get(owner), [...prepared]),
            ))
            prepared.add(owner)
          } catch (error) {
            if (stopped || hostDead) throw error
            if (!failed) diagnostic(owner.declaration.name, 'session.start', error)
            failed = owner
          }
          if (failed) break
        }
        if (!failed) break
        const old = replacements.get(failed)
        const remaining = old
          ? built.modules.map(owner => owner === failed ? old : owner)
          : built.modules.filter(owner => owner !== failed)
        if (old) old.suggestionEligible = true
        await disposeActivation(failed)
        built = await build(remaining, replacements)
        uiTables = await composeUiTables(built.modules, built.table)
        publishUiTables = await host.prepareUiTables(
          uiTables,
          built.modules.filter(owner => !previouslyActive.includes(owner) && uiTables.has(owner.environment)).map(owner => owner.environment),
        )
        for (const owner of prepared) if (!built.modules.includes(owner)) prepared.delete(owner)
      }
    }
    await Promise.all(built.modules.map(owner => owner.environment.setUiAccess(uiAllowed(owner, built.table))))
    const notifications = new Set<() => void>()
    const uiCleanup: Promise<void>[] = []
    publicationNotifications = notifications
    try {
      const replaced = active.filter(owner => !built.modules.includes(owner))
      for (const owner of replaced) owner.suggestionEligible = false
      await publishUiTables()
      active = built.modules
      for (const owner of active) owner.engineScope = { snapshot: active, table: built.table }
      const commandsChanged = nouns !== built.table
      if (nouns !== built.table) {
        toolOfferCache = { value: new TrackedToolOfferWeakMap() }
        uiOfferCache = new Map()
        descriptionCache = { value: new WeakMap() }
        sectionCache = new Map()
        attachmentCache = new Map()
        contextCache = new Map()
        contextBoundaries = new Map()
      }
      nouns = built.table
      lastInterface = interfaceStates.get(nouns)!
      config.invalidate()
      // Publish the matching hook generation before notifying command subscribers.
      const previousCommands = commands.getSnapshot()
      if (commandsChanged) commands.invalidateDescriptions(false)
      for (const owner of prepared) {
        commands.commit(owner, replacements.get(owner))
        tools.commit(owner, replacements.get(owner))
        agents.commit(owner, replacements.get(owner))
        const publishUi = uiPublications.get(owner)
        if (publishUi) uiCleanup.push(publishUi())
        owner.uiPublished = true
      }
      for (const owner of prepared) {
        if (owner.uiStatus) notify(() => services.uiStatus?.(owner.declaration.name, owner.uiStatus!.text))
        for (const { text, to } of owner.uiLogs ?? []) notify(() => services.uiLog?.(owner.declaration.name, text, to))
        owner.uiLogs = undefined
      }
      for (const [noun, owners] of crashedWithholders) {
        for (const owner of active) owners.delete(owner.declaration.name)
        if (!owners.size) crashedWithholders.delete(noun)
      }
      for (const owner of replaced) {clients.invalidatePlugin?.(owner.declaration.name);retire(owner)}
      publishDiffOwnership()
      publishRenderHooks()
      if (commandsChanged && commands.getSnapshot() === previousCommands) commands.invalidateDescriptions()
    } finally { publicationNotifications = undefined }
    for (const listener of notifications) listener()
    await Promise.all(uiCleanup)
    const staleDrawings = [...drawings.values()].some(lease =>
      lease.snapshot.length !== active.length ||
      lease.snapshot.some((owner, index) => owner !== active[index]))
    if (staleDrawings && !stopped) await ui.render(services.uiPresentation?.())
  }

  async function reconcile(inputs: ModPluginInput[], recoveringOwners?: ReadonlySet<string>, reloading?: ReadonlySet<string>) {
    if (recoveringOwners === undefined) unattributedCrashes = 0
    if (hostDead) {
      host = createModEnvironmentHost({ onDied: workerDied, onError: asynchronousError })
      hostDead = false
    }
    const declaredNames = new Set(inputs.map(input => input.name))
    let releasedWithholding = false
    for (const [noun, owners] of crashedWithholders) {
      for (const owner of owners) if (!declaredNames.has(owner)) { owners.delete(owner); releasedWithholding = true }
      if (!owners.size) crashedWithholders.delete(noun)
    }
    declarations = inputs
    const previous = active
    const epoch = hostEpoch
    const ensureLive = () => {
      if (stopped) throw new Error('Mods runtime disposed')
      if (hostEpoch !== epoch) throw workerError ?? new Error('Mods Worker generation changed during reload')
    }
    const wanted = new Set(inputs.map(input => input.storageId))
    const previouslyKnown = [...knownArgs.keys()]
    for (const id of knownArgs.keys()) if (!wanted.has(id)) { knownArgs.delete(id); unloadedSteps.delete(id) }
    const removed = previous.filter(owner => !wanted.has(owner.declaration.storageId))
    active = previous.filter(owner => wanted.has(owner.declaration.storageId))
    for (const owner of removed) retire(owner)
    let candidates = [...active]
    const replacements = new Map<Activation, Activation>()
    const order = new Map(inputs.map((input, index) => [input.storageId, index]))
    const seatOrder = (a: { declaration: ModDeclaration }, b: { declaration: ModDeclaration }) =>
      tierOrder.indexOf(a.declaration.tier) - tierOrder.indexOf(b.declaration.tier) || order.get(a.declaration.storageId)! - order.get(b.declaration.storageId)!
    const cold = previous.length === 0
    const scanned = new Map<ModPluginInput, ModDeclaration>()
    let bootstrap: { modules: Activation[]; table: Nouns } | undefined
    // A native seat holds the user tier out of the privileged events it wraps.
    // Its own failure must not leave user Mods running unguarded, so the whole
    // tier stands down for this reconcile instead.
    const guards = new Set(inputs.filter(input => getNativeModDeclaration(input) !== undefined))
    let guardFailed = false
    const failGuard = (input: ModPluginInput) => {
      if (!guards.has(input) || guardFailed) return
      guardFailed = true
      diagnostic(input.name, 'guard', 'Managed Mods protection did not load; no user Mod is activated')
    }
    const withdraw = (owner: Activation) => {
      candidates.splice(candidates.indexOf(owner), 1)
      active = active.filter(other => other !== owner)
      retire(owner)
    }
    for (const input of inputs.filter(input => !recoveringOwners || recoveringOwners.has(input.storageId))) {
      try {
        if (input.loadError && !recoveringOwners) throw new Error(input.loadError)
        const declaration = recoveringOwners || (input.keepLoaded && knownArgs.has(input.storageId))
          ? knownArgs.get(input.storageId)
          : getNativeModDeclaration(input) ?? getShippedBuiltinModDeclaration(input) ?? (testing ? input.declaration : undefined) ?? await loadModDeclarationCached(input)
        if (!declaration) continue
        scanned.set(input, declaration)
        if (!recoveringOwners) {
          knownArgs.delete(input.storageId)
          knownArgs.set(input.storageId, declaration)
        }
      } catch (error) {
        ensureLive()
        const old = active.find(owner => owner.declaration.storageId === input.storageId)
        if (!old) failGuard(input)
        loadFailed(input, error, Boolean(old))
      }
    }
    // Official 2.1.329 session.start: a reload runs changed modules only, all of them if a changed one hooks
    // engine.create or plugin.register before or after the change (measured: an unchanged module's hooks do not count).
    // A module whose folder is gone (keepLoaded) has nothing to load again and stays as it is.
    const foldsEveryModule = (events: readonly string[]) =>
      events.some(event => ['engine.create', 'plugin.register'].some(name => matchesModEventPattern(event, name)))
    if (!recoveringOwners && active.some(owner => {
      const next = [...scanned].find(([input]) => input.storageId === owner.declaration.storageId)?.[1]
      return next !== undefined && (reloading?.has(owner.declaration.storageId) || !sameModDeclaration(owner.declaration, next)) &&
        (foldsEveryModule(owner.environment.registrations.map(registration => registration.event)) || foldsEveryModule(next.events))
    }))
      reloading = new Set([...reloading ?? [], ...inputs.filter(input => !input.keepLoaded && active.some(owner => owner.declaration.storageId === input.storageId)).map(input => input.storageId)])
    const ordered = [...scanned.keys()].sort((a, b) => seatOrder({ declaration: scanned.get(a)! }, { declaration: scanned.get(b)! }))
    const foldOrder = ordered.map(input => input.storageId)
    const gated = new Set(ordered.flatMap(input => {
      const failed = unloadedSteps.get(input.storageId), declaration = scanned.get(input)!
      return failed && sameModDeclaration(failed.declaration, declaration) &&
        (recoveringOwners || isDeepStrictEqual(failed.order, foldOrder.filter(id => failed.order.includes(id))))
        ? [input.storageId] : []
    }))
    if (!recoveringOwners) {
      const pending = ordered.filter(input => !gated.has(input.storageId))
      const kept = active.filter(owner => !gated.has(owner.declaration.storageId))
      const unchanged = !releasedWithholding && !reloading?.size && previouslyKnown.every(id => wanted.has(id)) &&
        pending.length === kept.length && pending.every((input, index) =>
          input.storageId === kept[index]!.declaration.storageId && sameModDeclaration(kept[index]!.declaration, scanned.get(input)!))
      if (!unchanged) gated.clear()
    }
    const loading = ordered.filter(input => !gated.has(input.storageId))
    if (cold) {
      const rank = (declaration: ModDeclaration) => declaration.isNative ? 0 : declaration.tier !== 'user' ? 1 : 2
      loading.sort((a, b) => rank(scanned.get(a)!) - rank(scanned.get(b)!) || seatOrder({ declaration: scanned.get(a)! }, { declaration: scanned.get(b)! }))
    }
    // Loaded on a cold start before every judge could be asked; barred from the host until judged.
    // The value lists the judges that already let the plugin in.
    const unadmitted = new Map<Activation, readonly Activation[]>()
    let registrationsChecked = false
    async function buildBootstrap(isLast = false) {
      const changed = new Set(candidates.filter(owner => !bootstrap?.modules.includes(owner)))
      const removed = bootstrap?.modules.some(owner => !candidates.includes(owner))
      if (bootstrap && !changed.size && !removed && (!isLast || registrationsChecked)) return
      // Keep newly admitted providers barred during their own bootstrap fold.
      for (const owner of changed) owner.state = 'candidate'
      bootstrap = await build([...candidates].sort(seatOrder), replacements, bootstrap && {
        previous: bootstrap.modules, changed, table: bootstrap.table,
      }, foldOrder, isLast)
      registrationsChecked = isLast
      ensureLive()
      candidates = [...bootstrap.modules]
      for (const owner of candidates) owner.state = unadmitted.has(owner) ? 'candidate' : 'active'
    }
    const judgesPlugins = (owner: Activation) => owner.environment.registrations.some(registration => matchesModEventPattern(registration.event, 'plugin.register'))
    const refuse = (input: ModPluginInput, name: string, refusal: string) => {
      failGuard(input)
      knownArgs.delete(input.storageId)
      unloadedSteps.delete(input.storageId)
      diagnostic(name, 'admission', refusal)
    }
    const load = async (input: ModPluginInput) => {
      const old = candidates.find(owner => owner.declaration.storageId === input.storageId)
      if (guardFailed && (input.tier ?? 'user') === 'user') {
        if (old) withdraw(old)
        diagnostic(input.name, 'guard', 'Managed Mods protection is not loaded; this user Mod stands down')
        return
      }
      let suggestionSuspended = false
      try {
        const declaration = scanned.get(input) ?? getNativeModDeclaration(input) ?? getShippedBuiltinModDeclaration(input) ?? (testing ? input.declaration : undefined) ?? await loadModDeclarationCached(input)
        const refreshDeclarations = async () => {
          if (testing || declaration.isNative || declaration.tier === 'builtin' || input.keepLoaded) return
          try {
            const project = await ensureModDeclarations(
              declaration.pluginRoot, typeof MACRO !== 'undefined' ? MACRO.VERSION : '0.0.0-dev',
              (requestServices.getStore()?.tools ?? services.tools)?.() ?? [],
              input.entrypoints, input.authorTypeDependencies,
            )
            if (project.written.length) logForDebugging(`[mods] author-project ${JSON.stringify({plugin:input.name, typeRoot:project.root, entries:project.entries, entrypoints:input.entrypoints, written:project.written})}`)
          } catch (error) {
            diagnostic(input.name, 'types', error)
          }
        }
        ensureLive()
        if (old && !reloading?.has(input.storageId) && sameModDeclaration(old.declaration, declaration)) {
          await refreshDeclarations()
          ensureLive()
          return
        }
        if (old) {
          old.suggestionEligible = false
          suggestionSuspended = true
        }
        let unsettled: readonly Activation[] | undefined
        {
          const seats = [...(cold ? candidates : active).filter(owner => owner !== old), { declaration }].sort(seatOrder)
          const position = seats.findIndex(owner => owner.declaration === declaration)
          let judges = judgesFor(declaration, seats.slice(0, position) as Activation[], seats.slice(position + 1) as Activation[], unadmitted)
          if (cold && judges.some(judgesPlugins)) {
            await buildBootstrap()
            // Official 2.1.329 judges plugins after it loaded all of them and validated every module's
            // registrations. A judge that may still be unloaded for an unprovided event, or refused itself,
            // cannot refuse this plugin yet: the plugin loads and is judged after the last build, below.
            const settled = judges.filter(owner => candidates.includes(owner) && !unadmitted.has(owner) &&
              !(judgesPlugins(owner) && unprovidedEvent(owner, bootstrap!.table, new Map())))
            if (judges.some(owner => candidates.includes(owner) && !settled.includes(owner) && judgesPlugins(owner))) unsettled = settled
            judges = settled
          }
          const refusal = await admit(declaration, judges, bootstrap?.table ?? nouns)
          if (refusal !== undefined) {
            if (old) withdraw(old)
            refuse(input, declaration.name, refusal)
            return
          }
        }
        await refreshDeclarations()
        ensureLive()
        const environment = await host.load(declaration)
        environment.onRegistrationChange = () => publishRenderHooks()
        const activationController = new AbortController()
        const candidate: Activation = {
          declaration, environment, state: 'active', references: 0, started: false,
          ...(isCanonicalDiffMod(input) ? { builtinInput: input } : {}),
          waits: new Map(), methods: new WeakMap(), controller: activationController, processControllers: new Set(),
          suggestionOwner: `${declaration.storageId}:${++activationId}`,
          suggestionEligible: true,
          operations: createModHostOperations({
            cwd: () => { if (!binding) throw new Error('Module session is not bound'); return services.cwd?.() ?? binding.cwd },
            root: () => { if (!binding) throw new Error('Module session is not bound'); return services.root?.() ?? binding.cwd },
            storageId: declaration.storageId, signal: activationController.signal,
            sessionId: () => binding?.sessionId,
            firstPartyCredential: services.firstPartyCredential,
            httpFetch: services.httpFetch,
          }),
        }
        activations.add(candidate)
        if (stopped || epoch !== hostEpoch) {
          await disposeActivation(candidate)
          ensureLive()
        }
        if (old) candidates.splice(candidates.indexOf(old), 1, candidate)
        else candidates.push(candidate)
        if (unsettled) {
          unadmitted.set(candidate, unsettled)
          candidate.state = 'candidate'
        }
        if (old) replacements.set(candidate, old)
      } catch (error) {
        if (suggestionSuspended && old && active.includes(old)) {
          old.suggestionEligible = true
        }
        ensureLive()
        // A retained previous version still guards the user tier.
        if (!old) failGuard(input)
        loadFailed(input, error, Boolean(old))
      }
    }
    for (const input of loading) await load(input)
    if (unadmitted.size) {
      await buildBootstrap(true)
      for (const input of loading) {
        const owner = candidates.find(owner => owner.declaration.storageId === input.storageId)
        const asked = owner && unadmitted.get(owner)
        if (!owner || !asked) continue
        unadmitted.delete(owner)
        const seats = [...candidates].sort(seatOrder)
        const position = seats.indexOf(owner)
        const refusal = await admit(owner.declaration, judgesFor(owner.declaration, seats.slice(0, position), seats.slice(position + 1)), bootstrap!.table, asked)
        ensureLive()
        if (refusal === undefined) {
          owner.state = 'active'
          continue
        }
        withdraw(owner)
        refuse(input, owner.declaration.name, refusal)
      }
      unadmitted.clear()
    }
    candidates.sort(seatOrder)
    if (!releasedWithholding && candidates.length === previous.length && candidates.every((owner, index) => owner === previous[index])) {
      // publish() invalidates on every other path; the host's plugin config rows may still have changed.
      config.invalidate()
      return
    }
    const changed = new Set(candidates.filter(owner => !previous.includes(owner)))
    const refresh = previous.length ? { previous, changed } : undefined
    if (cold) await buildBootstrap(true)
    const built = cold ? bootstrap! : await build(candidates, replacements, refresh, foldOrder)
    ensureLive()
    for (const owner of built.modules) owner.state = 'active'
    await publish(built, replacements, previous)
  }

  function asynchronousError(error: Error, environment: number) {
    const owner = [...activations].find(owner => owner.environment.id === environment)
    diagnostic(owner?.declaration.name ?? 'engine', 'async', error)
  }

  function workerDied(error: Error, fault: ModWorkerFault) {
    workerError = error
    diagnostic(fault.culprit?.plugin ?? 'engine', 'worker', error, fault)
    const disabled = new Set<string>()
    if (fault.culprit) disabled.add(fault.culprit.storageId)
    else if (++unattributedCrashes >= 3) {
      const native = new Set(declarations.filter(input => getNativeModDeclaration(input) !== undefined).map(input => input.storageId))
      for (const id of knownArgs.keys()) if (!native.has(id)) disabled.add(id)
      diagnostic('engine', 'worker.disable', `Worker Mods are off after ${unattributedCrashes} unattributed crashes; withholdings remain until reload or disable`)
    }
    for (const id of disabled) { knownArgs.delete(id); unloadedSteps.delete(id) }
    hostEpoch++
    hostDead = true
    for (const [noun, owners] of lastInterface.withheld) crashedWithholders.set(noun, new Set(owners))
    for (const owner of activations) {
      owner.state = 'disposed'
      releaseWaitUntil(owner)
      clients.invalidatePlugin?.(owner.declaration.name)
      for (const [id, entry] of clientOwners) {
        if (entry.participant === owner) clientOwners.delete(id)
      }
      void releaseUi(owner).catch(error => diagnostic(owner.declaration.name, 'ui.close', error))
      commands.release(owner)
      tools.release(owner)
      agents.release(owner)
      owner.controller.abort()
      for (const id of owner.waits.keys()) cancelWait(owner, id)
      void Promise.resolve().then(() => services.mcpRelease?.(mcpSource(owner)))
        .catch(error => logForDebugging(`[Mods:${owner.declaration.name}] mcp release after worker death failed: ${String(error)}`))
    }
    active = []
    nouns = {}
    publishDiffOwnership()
    publishRenderHooks()
    retired.clear()
    activations.clear()
    if (fault.culprit) {
      const plugin = fault.culprit.plugin
      const withheld = [...lastInterface.withheld].filter(([, owners]) => owners.has(plugin)).map(([noun]) => `$.${noun}`).join(', ')
      const text = `${plugin} was unloaded: it crashed the hooks worker` +
        (withheld ? `; what it withheld (${withheld}) stays withheld until it reloads or is disabled` : '')
      try { services.uiLog?.(plugin, text, 'transcript') }
      catch (error) { diagnostic(plugin, 'ui.log', error) }
    }
    if (stopped) return
    if (recovering) {
      recoveryRequested = true
      if (currentRecovery) workerRecoveries.set(error, currentRecovery)
      return
    }
    recovering = true
    currentRecovery = enqueue(async () => {
      try {
        for (let round = 0; round < 3; round++) {
          recoveryRequested = false
          try { await reconcile(declarations, new Set(knownArgs.keys())) }
          catch (error) { if (stopped || !recoveryRequested) throw error }
          if (!recoveryRequested || stopped) break
        }
        const staleDrawings = [...drawings.values()].some(lease =>
          lease.snapshot.length !== active.length ||
          lease.snapshot.some((owner, index) => owner !== active[index]))
        if (staleDrawings && !stopped) await ui.render(services.uiPresentation?.())
      } finally { recovering = false; currentRecovery = undefined }
    })
    workerRecoveries.set(error, currentRecovery)
    void currentRecovery.catch(error => diagnostic('engine', 'recovery', error))
  }

  /** The request's own host when it is the target's, else the target's registered host, else the session's. */
  function agentCallHost(agentId: string | undefined) {
    const serving = (host: ReturnType<NonNullable<ModRequestServices['toolHost']>> | undefined) => host?.serves?.(agentId) === false ? undefined : host
    const held = agentToolHosts.get(agentId ?? '')
    return serving(requestServices.getStore()?.toolHost?.()) ?? held?.live[0]?.(false) ?? held?.resting?.(true) ?? serving(services.toolHost?.())
  }

  function capture(hostServices: ModRequestServices = {}): ModSnapshot {
    if (stopped) throw new Error('Mods runtime disposed')
    const snapshot = active
    const table = nouns
    const pluginOrigin = services.pluginOrigin
    if (descriptionOrigins !== pluginOrigin) {
      descriptionOrigins = pluginOrigin
      descriptionCache = { value: new WeakMap() }
    }
    const toolOrigins = new Map(tools.list().map(tool => {
      const owner = tools.ownerOf(tool) as Activation
      return [tool, { plugin: owner.declaration.name, tier: owner.declaration.tier }] as const
    }))
    const offers = toolOfferCache
    const uiOffers = uiOfferCache
    const descriptions = descriptionCache
    const sections = sectionCache
    const attachments = attachmentCache
    const contexts = contextCache
    const boundaries = contextBoundaries
    let released = false
    for (const owner of snapshot) owner.references++
    return {
      toolNotices,
      toolOrigin: tool => toolOrigins.get(tool),
      agentReportWarnings,
      get toolOffers() { return offers.value },
      get uiOffers() { return uiOffers },
      get toolDescriptions() { return descriptions.value },
      get promptSections() { return sections },
      get promptAttachments() { return attachments },
      get promptContexts() { return contexts },
      get promptContextBoundaries() { return boundaries },
      pluginOrigin(storageId) {
        const owner = snapshot.find(value => value.declaration.storageId === storageId)
        return owner ? { plugin: owner.declaration.storageId, tier: owner.declaration.tier } : pluginOrigin?.(storageId)
      },
      commandRunHooks(command, origin) {
        if (released) throw new Error('Mods snapshot released')
        const context = capabilityContext.getStore()
        const caller = context?.active && context.hook?.plugin === origin?.plugin ? context.hook : undefined
        const callbackOwner = context?.active && context.callbackOwner === origin?.plugin ? context.callbackOwner : undefined
        const matches = new Map<string, ModOrigin>()
        for (const hook of hooksFor(snapshot, table)) {
          if (callbackOwner === hook.plugin || caller?.plugin === hook.plugin && caller.registrationId === hook.registration.id) continue
          if (!matchesModEventPattern(hook.registration.event, 'command.run') ||
              !matchesRenderMatcher(hook.registration.matcher ?? {}, {command})) continue
          if (!matches.has(hook.plugin)) matches.set(hook.plugin, {plugin:hook.plugin,tier:hook.tier})
        }
        return [...matches.values()]
      },
      dispatch: async (event, input, core, options) => {
        if (released) throw new Error('Mods snapshot released')
        return requestServices.run(hostServices, () => dispatch(event, input, core, snapshot, table, options))
      },
      stream: (event, input, core, options) => {
        if (released) throw new Error('Mods snapshot released')
        return requestServices.run(hostServices, () => stream(event, input, core, snapshot, table, options))
      },
      hasHooks: (event, known) => [...hostHooks].some(hook => matchesModEventPattern(hook.registration.event, event) && matchesModMatcherKeys(hook.registration.matcher, known)) || snapshot.some(owner => owner.environment.registrations.some(registration => matchesModEventPattern(registration.event, event) && matchesModMatcherKeys(registration.matcher, known))),
      release() {
        if (released) return
        released = true
        for (const owner of snapshot) {
          owner.references--
          if (owner.state === 'retiring' && owner.references === 0) void disposeActivation(owner).catch(error => diagnostic(owner.declaration.name, 'dispose', error))
        }
      },
    }
  }

  function invalidatePromptContext(agentId?: string): void {
    contextCache = new Map(contextCache)
    contextCache.delete(agentId)
    contextBoundaries = new Map(contextBoundaries)
    contextBoundaries.delete(agentId)
  }

  async function flushKeptState(): Promise<{ entries: ModKeptStateEntry[]; uuid?: string } | undefined> {
    if (stopped || ending) return undefined
    const entries = state.flushKept()
    if (!entries) return undefined
    const notice = createKeptStateNoticeInput()
    try {
      const answer = await dispatch('session.append', notice as unknown as ModInput, async rewritten => ({
        message: rewritten.message,
        uuid: notice.uuid,
      }), active, nouns, {
        origin: { plugin: 'engine', tier: 'core' },
        restoreInput: restoreSessionAppendInput,
        validateInput: validateSessionAppendInput,
        validateResult: validateSessionAppendResult,
      }) as { deny?: string; uuid?: string }
      if (typeof answer?.deny === 'string') return { entries }
      return { entries, uuid: notice.uuid }
    } catch (error) {
      diagnostic('engine', 'state:kept', error)
      return { entries }
    }
  }

  async function restoreKeptState(entriesInput?: readonly ModKeptStateEntry[]): Promise<void> {
    if (stopped || ending) return
    const entries = entriesInput
      ? structuredClone([...entriesInput])
      : (services.rawMessages ? extractKeptStateFromMessages(services.rawMessages()) : undefined)
    if (!entries?.length) return
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(new Error('Mods kept-state restore timed out after 2000ms')), 2000)
    timer.unref?.()
    try {
      for (const entry of entries) {
        if (stopped || ending || deadline.signal.aborted) break
        const ref = {
          plugin: entry.plugin,
          key: entry.key,
          ...(entry.id === undefined ? {} : { id: entry.id }),
        }
        const baselineVersion = state.currentVersion(ref)
        if (baselineVersion > 0) continue
        const setInput: ModInput = {
          ...ref,
          value: structuredClone(entry.value),
          lasts: 'transcript',
        }
        try {
          await dispatchState('state.set', setInput, active, nouns, {
            origin: { plugin: 'engine', tier: 'core' },
            signal: deadline.signal,
            coreOverride: async rewritten => state.restoreKeptEntry(rewritten as never, baselineVersion),
          })
        } catch (error) {
          if (deadline.signal.aborted) break
          diagnostic('engine', 'state.restore', error)
        }
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async function setEngineState(key: ModEngineStateKey, value: unknown): Promise<void> {
    if (stopped) return
    const landed = state.setEngine(key, value)
    if (!landed.changed) return
    const exactEngineMatcher = (matcher: ModDispatchHook['registration']['matcher']): boolean => {
      if (!matcher || typeof matcher !== 'object' || Array.isArray(matcher) || matcher instanceof RegExp) return false
      const record = matcher as Record<string, unknown>
      return record.plugin === 'engine' && record.key === key
    }
    const snapshot = [...active]
    const table = nouns
    for (const owner of snapshot) {
      if (stopped || owner.state !== 'active') continue
      const hears = owner.environment.registrations.some(reg => reg.event === 'state.set' && exactEngineMatcher(reg.matcher))
      if (!hears) continue
      if (!owner.declaration.state?.reads.some(r => r.plugin === 'engine' && r.key === key)) continue
      const memoryKey = `${owner.declaration.storageId}\0${key}`
      let readable: { value?: unknown; deny?: string }
      try {
        readable = await dispatchState('state.get', { plugin: 'engine', key }, snapshot, table, {
          origin: { plugin: owner.declaration.name, tier: owner.declaration.tier },
        })
      } catch (error) {
        diagnostic(owner.declaration.name, 'state.get', error)
        continue
      }
      if (typeof readable.deny === 'string') {
        lastHeardEngineValues.delete(memoryKey)
        continue
      }
      const heardValue = readable.value
      const previousHeard = lastHeardEngineValues.has(memoryKey) ? lastHeardEngineValues.get(memoryKey) : landed.previous
      lastHeardEngineValues.set(memoryKey, heardValue)
      try {
        await dispatch('state.set', Object.freeze({
          plugin: 'engine',
          key,
          value: heardValue,
          previous: previousHeard,
        }), async () => ({ isSet: true, version: landed.version }), snapshot, table, {
          only: owner,
          origin: { plugin: 'engine', tier: 'core' },
        })
      } catch (error) {
        diagnostic(owner.declaration.name, 'state.set', error)
      }
    }
    for (const hook of [...hostHooks]) {
      if (hook.registration.event !== 'state.set' || !exactEngineMatcher(hook.registration.matcher)) continue
      const memoryKey = `host:${hook.plugin}:${hook.registration.id}\0${key}`
      const previousHeard = lastHeardEngineValues.has(memoryKey) ? lastHeardEngineValues.get(memoryKey) : landed.previous
      lastHeardEngineValues.set(memoryKey, landed.value)
      try {
        await dispatchModEvent({
          event: 'state.set',
          input: Object.freeze({ plugin: 'engine', key, value: landed.value, previous: previousHeard }),
          hooks: [hook],
          core: async () => ({ isSet: true, version: landed.version }),
          origin: { plugin: 'engine', tier: 'core' },
        })
      } catch (error) {
        diagnostic(hook.plugin, 'state.set', error)
      }
    }
  }

  const measurements = createModSessionMeasure({
    ready: () => queue,
    captureUsage: () => services.captureUsage?.(),
    dispatch: (input, reader, signal) => requestServices.run({captureUsage: () => reader}, () =>
      dispatch('session.measure', input, async () => ({changed: input.changed}), active, nouns, {signal})),
    onError: error => diagnostic('engine', 'session.measure', error),
  })
  function measure(captureUsage?: () => ModUsageReader): Promise<void> {
    if (stopped || ending || !binding || !active.some(owner => owner.started &&
      owner.environment.registrations.some(registration => matchesModEventPattern(registration.event, 'session.measure')))) return Promise.resolve()
    return measurements.request(captureUsage)
  }

  function beginRegisteredTurn(turnId: string, agentId?: string, abort?: () => void): ModRegisteredTurn {
    if (stopped) throw new Error('Mods runtime disposed')
    const epoch = turnEpoch
    const signal = turnLifetime.signal
    const startedAt = performance.now()
    const completion = createModTurnCompletion(turnId, agentId)
    const publicIdentity = agentId === undefined ? { turnId, abort } : undefined
    let lastQueryServices: ModRequestServices = {}
    let released = false
    let ended: Promise<Awaited<ReturnType<typeof completion.complete>> | undefined> | undefined
    const turn: ModRegisteredTurn = {
      turnId, ...(agentId === undefined ? {} : { agentId }),
      observe: completion.observe,
      rememberQueryServices(next) {
        if (turns.current(agentId) === turn) lastQueryServices = next
      },
      release() {
        if (released) return
        released = true
        turns.release(turn)
        if (publicIdentity && publicTurn === publicIdentity) publicTurn = undefined
      },
      finish(end: ModTurnEnd) {
        if (ended) return ended
        turn.release()
        // Assign the once promise before entering callbacks; completion forks
        // cannot borrow the just-ended registration or a released query lease.
        let endTurn!: () => void
        const queuedInput = new Promise<undefined>(resolve => { endTurn = () => { settlingTurns.add(completed); resolve(undefined) } })
        completingTurns.add(endTurn)
        const completed: Promise<Awaited<ReturnType<typeof completion.complete>> | undefined> = Promise.resolve().then(async () => {
          if (stopped || epoch !== turnEpoch || signal.aborted) return undefined
          const snapshot = runtime.capture(lastQueryServices)
          try {
            if (stopped || epoch !== turnEpoch || signal.aborted) return undefined
            const result = snapshot.hasHooks('turn.complete')
              ? await completion.complete(snapshot, {
                  ...end, durationMs: performance.now() - startedAt, signal,
                })
              : undefined
            if (agentId === undefined && !stopped && epoch === turnEpoch && !signal.aborted) {
              await flushKeptState()
            }
            return result
          } finally { snapshot.release() }
        }).catch(error => {
          try { diagnostic('engine', 'turn.complete', error) } catch { /* A diagnostic sink cannot replace a producer error. */ }
          try {
            logForDebugging(`Mods turn.complete failed for ${agentId ?? 'main'} turn ${turnId}: ${error instanceof Error ? error.message : String(error)}`, {level:'error'})
          } catch { /* Completion cleanup must not mask body or iterator-close errors. */ }
          return undefined
        }).finally(() => { completingTurns.delete(endTurn); settlingTurns.delete(completed) })
        // A turn.complete hook waiting on input it queued cannot settle before this turn ends.
        ended = Promise.race([completed, queuedInput])
        return ended
      },
    }
    turns.admit(turn)
    if (publicIdentity) publicTurn = publicIdentity
    return turn
  }

  let disposal: Promise<void> | undefined
  let ending: Promise<void> | undefined
  function endSession(reason: ExitReason, timeoutMs = 1500, sessionId?: string): Promise<void> {
    if (stopped || !binding || (sessionId !== undefined && binding.sessionId !== sessionId)) return Promise.resolve()
    if (ending) return ending
    retireTurns()
    forkSnapshot = null
    forkGeneration++
    const input = { reason, sessionId: binding.sessionId, resume: { id: binding.sessionId } }
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(new Error('Mods session.end timed out')), timeoutMs)
    ending = measurements.stop().then(async () => {
      for (const client of [...attachedClients.values()]) {
        deadline.signal.throwIfAborted()
        await detachClient({...client,reason:'end'}, deadline.signal)
      }
      await dispatch('session.end', input, async () => ({ sessionId: input.sessionId }), active, nouns, { signal: deadline.signal })
    }).then(() => {}, error => diagnostic('engine', 'session.end', error))
      .finally(() => {
        attachedClients.clear()
        remoteScroll.reconcile()
        remoteFocus.reconcile()
        remotePrompt.clear()
        clientTransitions.clear()
        clearTimeout(timer)
        lastHeardEngineValues.clear()
        state.reset()
      })
    return ending
  }
  const runtime = {
    async settle() {
      await queue
      if (stopped) throw new Error('Mods runtime disposed')
      await host.settle(() => activeHostCallbacks)
    },
    /** Trusted embedding hooks share dispatch semantics, without entering the plugin realm. */
    registerHostHook(hook: ModDispatchHook): () => void {
      if (stopped) throw new Error('Mods runtime disposed')
      const registered = { ...hook, registration: structuredClone(hook.registration) }
      hostHooks.add(registered)
      if (matchesModEventPattern(registered.registration.event, 'ui.render')) publishRenderHooks()
      return () => {
        if (hostHooks.delete(registered) && matchesModEventPattern(registered.registration.event, 'ui.render')) publishRenderHooks()
      }
    },
    registerHostCallback(hook: Pick<ModDispatchHook, 'tier' | 'registration'>,
      callback: (engine: Record<string, unknown>, input: ModInput, next: ModContinuation) => unknown,
      catcher?: (engine: Record<string, unknown>, input: ModInput, next: ModContinuation) => unknown): () => void {
      if (stopped) throw new Error('Mods runtime disposed')
      const origin: ModOrigin = {plugin:'claude-code/testing',tier:hook.tier}
      const registered: ModDispatchHook = {
        ...origin, registration: structuredClone(hook.registration),
        invokeStream: async function* (input, next, catching) {
          const context = capabilityContext.getStore()!
          const lifetime = new AbortController()
          const engine = hostCallbackFacade(next, context.snapshot, context.table, origin, lifetime.signal,
            () => context.active && !lifetime.signal.aborted)
          try {
            const source = (catching ? catcher! : callback)(engine, input, next) as AsyncGenerator<unknown, unknown> | undefined
            if (!source || typeof source[Symbol.asyncIterator] !== 'function' ||
                typeof source.next !== 'function' || typeof source.return !== 'function' || typeof source.throw !== 'function')
              throw new TypeError(`${next.event} requires an async generator hook`)
            return yield* source
          } finally { lifetime.abort() }
        },
        invoke: async (input, next, catching) => {
          const context = capabilityContext.getStore()!
          const lifetime = new AbortController()
          const engine = hostCallbackFacade(next, context.snapshot, context.table, origin, lifetime.signal,
            () => context.active && !lifetime.signal.aborted)
          activeHostCallbacks++
          let active = true
          const release = () => {
            if (!active) return
            active = false
            activeHostCallbacks--
          }
          next.signal.addEventListener('abort', release, { once: true })
          if (next.signal.aborted) release()
          try { return await (catching ? catcher! : callback)(engine, input, next) }
          finally {
            release()
            next.signal.removeEventListener('abort', release)
            lifetime.abort()
          }
        },
      }
      hostHooks.add(registered)
      if (matchesModEventPattern(registered.registration.event, 'ui.render')) publishRenderHooks()
      return () => {
        if (hostHooks.delete(registered) && matchesModEventPattern(registered.registration.event, 'ui.render')) publishRenderHooks()
      }
    },
    captureForkSnapshotWriter() {
      const generation = forkGeneration
      return (params: CacheSafeParams) => {
        if (!stopped && generation === forkGeneration) forkSnapshot = {
          ...params, forkContextMessages:[...params.forkContextMessages],
          toolUseContext:{...params.toolUseContext, options:{...params.toolUseContext.options}},
        }
      }
    },
    capture,
    trackConversation,
    invalidatePromptContext,
    setEngineState,
    flushKeptState,
    restoreKeptState,
    keptStateEntries: () => state.keptEntries(),
    measure,
    drainWaitUntil,
    pendingWaitCount: () => pendingWaitUntil.size,
    endSession,
    async notifySessionStop(isTurnRunning: boolean): Promise<void> {
      stoppedSinceInput = true
      // Before the turn's abort lets the queue drain them (2.1.329).
      removeInputDiscardedByStop()
      if (!runtime.hasHooks('session.stop')) return
      const input = { isTurnRunning }
      try {
        await dispatch('session.stop', input, async () => input, active, nouns)
      } catch (error) {
        diagnostic('engine', 'session.stop', error)
      }
    },
    /** The person sent input (composer, SDK or bridge): plugins may queue input again. */
    notePersonInput(): void {
      stoppedSinceInput = false
    },
    tools,
    agents,
    commands,
    config,
    isDiffOwned,
    /** Trusted SDK transport roster; not an author capability. */
    placed,
    theme: {props:theme.props,subscribe:theme.subscribe,
      drawingSurfaces:() => [...new Set([...attachedClients.values()].filter(c => c.draws?.includes('Theme')).map(c => c.surface)
        .filter((s): s is 'desktop' | 'mobile' => s === 'desktop' || s === 'mobile'))],
      hearsPointer:(plugin:unknown) => active.find(owner => owner.declaration.name === plugin)?.environment.registrations.some(r => matchesModEventPattern(r.event,'ui.pointer')) === true,
    },
    async themePointer(plugin:string, surface:string, data:unknown) {
      const props = theme.props('backdrop'), point = data as ModInput | null
      const owner = active.find(item => item.declaration.name === plugin)
      if (!owner || props.plugin !== plugin || !['desktop','mobile'].includes(surface) || point?.type !== 'click' ||
          ![point.x,point.y].every(v => typeof v === 'number' && v >= 0 && v <= 1)) return false
      const input = {surface,component:'Backdrop',requestId:'backdrop',scene:props.scene,type:'click',x:Math.round(Number(point.x)*64)/64,y:Math.round(Number(point.y)*64)/64}
      await dispatch('ui.pointer',input,async () => ({}),active,nouns,{only:owner,
        origin:{plugin:'client',tier:owner.declaration.tier}, validateInput:value => {if (!isDeepStrictEqual(value,input)) throw new TypeError('ui.pointer fields cannot be changed')}})
      return true
    },
    remoteScroll,
    remoteFocus,
    remotePrompt,
    remoteClients: { attach:attachRemoteClient, detach:detachRemoteClient, surfaces:attachedSurfaces,
      has: (clientId: string) => attachedClients.has(clientId),
      /** Clients whose ui_attach named this engine request under answers, in attach order. */
      answering: (answer: SDKUIAnswer, surface?: ModRenderSurface) => [...attachedClients.values()]
        .filter(client => client.surface !== 'terminal' && (surface === undefined || client.surface === surface) && client.answers?.includes(answer) === true)
        .map(client => ({clientId: client.clientId, surface: client.surface as Exclude<ModRenderSurface, 'terminal'>})),
      placesPanes: (clientId: string) => attachedClients.get(clientId)?.viewport?.isFullscreen !== undefined,
    },

    async remoteClientPress(input: ModInput, type: 'press' | 'input' | 'select'): Promise<{ reached?: ModInput }> {
      let reached: ModInput | undefined
      await dispatch(`ui.${type}`, input, async rewritten => {
        reached = structuredClone(rewritten)
        return { element: rewritten.element, ...(type === 'press' ? {} : { value: rewritten.value }) }
      }, active, nouns, {
        validateResult: result => {
          const value = result as ModInput
          if (typeof value.element !== 'string' || type !== 'press' && typeof value.value !== 'string')
            throw new TypeError(type === 'press' ? 'ui.press requires { element }' : `ui.${type} requires { element, value }`)
        },
        validateInput: value => {
          if (value.plugin !== input.plugin || value.requestId !== input.requestId ||
            typeof value.element !== 'string' || typeof value.component !== 'string' ||
            !['terminal', 'desktop', 'mobile', 'vscode'].includes(String(value.surface)) ||
            type !== 'press' && typeof value.value !== 'string' || type === 'input' && value.kind !== input.kind)
            throw new TypeError(`ui.${type} cannot change the owning plugin, requestId or input kind`)
        },
      })
      return reached === undefined ? {} : { reached }
    },
    async remoteClientMessage(plugin: string, input: ModInput): Promise<{ props?: unknown } | undefined> {
      const owner = active.find(owner => owner.declaration.name === plugin)
      if (!owner) return
      return dispatch('ui.message', input, async () => ({}), active, nouns, {
        only: owner, origin: { plugin: 'client', tier: owner.declaration.tier },
      }) as Promise<{ props?: unknown }>
    },
    async remoteClientFault(plugin: string, input: ModInput): Promise<void> {
      const owner = active.find((owner) => owner.declaration.name === plugin)
      if (!owner) return
      const started = performance.now()
      try {
        await dispatch('ui.fault', input, async () => ({}), active, nouns, {
          only: owner,
          restoreInput: (value, received) =>
            Object.fromEntries(
              [
                'surface',
                'component',
                'requestId',
                'element',
                'module',
                'phase',
                'reason',
              ].map((key) => [
                key,
                Object.hasOwn(value, key) ? value[key] : received[key],
              ]),
            ),
        })
      } finally {
        logForDebugging(
          `[ModsUIRemote] ui.fault ${plugin}/${String(input.element)} (${String(input.module)}) in ${String(input.component)} ${JSON.stringify(input.requestId)} from ${String(input.surface)}, ${String(input.phase)}: reason=${JSON.stringify(input.reason)} origin=engine/core settledMs=${(performance.now() - started).toFixed(1)}`,
        )
      }
    },
    hearsRemoteClientFault(plugin: string, input: ModInput): boolean {
      const owner = active.find((owner) => owner.declaration.name === plugin)
      return (
        owner?.environment.registrations.some((registration) => {
          if (!matchesModEventPattern(registration.event, 'ui.fault'))
            return false
          try {
            return matchesRenderMatcher(registration.matcher ?? {}, input)
          } catch (error) {
            diagnostic(plugin, 'ui.fault.matcher', error)
            return true
          }
        }) ?? false
      )
    },
    clientModule(plugin: string) {
      const owner = active.find(owner => owner.declaration.name === plugin)
      return owner ? buildModClientBundle(owner.declaration) : undefined
    },
    ui,
    renderHooks,
    get activePublicTurnId(): string | undefined { return publicTurn?.turnId },
    currentTurn: (agentId?: string) => turns.current(agentId),
    /** Makes an agent's tools reachable by `$.agent.call` from any request; the release leaves it resting. */
    registerAgentToolHost(agentId: string | undefined, host: AgentToolHost): () => void {
      const key = agentId ?? ''
      let held = agentToolHosts.get(key)
      if (!held) agentToolHosts.set(key, held = { live: [] })
      const hosts = held
      hosts.live.push(host)
      return () => {
        const index = hosts.live.indexOf(host)
        if (index < 0 || agentToolHosts.get(key) !== hosts) return
        hosts.live.splice(index, 1)
        if (hosts.live.length) return
        hosts.resting = host
        agentToolHosts.delete(key)
        agentToolHosts.set(key, hosts)
        const resting = [...agentToolHosts].filter(([id, held]) => id && !held.live.length)
        for (const [id] of resting.slice(0, Math.max(0, resting.length - MAX_RESTING_AGENT_TOOL_HOSTS))) agentToolHosts.delete(id)
      }
    },
    /** Resolves once turns ended early by a turn.complete hook's queued input have finished their completion. */
    settleTurns: async (): Promise<void> => { await Promise.all([...settlingTurns]) },
    beginAgentTurn(agentId: string): ModRegisteredTurn | undefined {
      if (stopped || ending || ![...hostHooks].some(hook => ['turn.start', 'turn.step', 'turn.complete'].some(event => matchesModEventPattern(hook.registration.event, event))) &&
          !active.some(owner => owner.environment.registrations.some(registration => ['turn.start', 'turn.step', 'turn.complete'].some(event => matchesModEventPattern(registration.event, event))))) return undefined
      return beginRegisteredTurn(randomUUID(), agentId)
    },
    beginPublicTurn(turnId: string, abort?: () => void): () => void {
      return beginRegisteredTurn(turnId, undefined, abort).release
    },
    /** `reloading` names the storage ids to load again even when their declaration is unchanged. */
    reconcile: (inputs: ModPluginInput[], reloading?: ReadonlySet<string>) => enqueue(() => reconcile(inputs, undefined, reloading)).catch(error => {
      const recovery = error instanceof Error ? workerRecoveries.get(error) : undefined
      if (recovery) return recovery
      throw error
    }),
    bind: (next: ModBinding) => enqueue(async () => {
      if (!ending && binding && Object.keys(next).every(key =>
        next[key as keyof ModBinding] === binding![key as keyof ModBinding],
      )) return
      const newSession = Boolean(ending || binding?.sessionId !== next.sessionId)
      if (newSession) {
        agentReportWarnings = new Map()
        agentToolHosts.clear()
        retireTurns()
        theme.clear()
        placed.reset()
        conversations.clear()
        excludedConversations.clear()
        forkSnapshot = null
        forkGeneration++
        await ending
        if (binding && binding.sessionId !== next.sessionId) {
          for (const owner of active)
            services.prompt?.()?.clearSuggestion?.(owner.suggestionOwner)
        }
        toolOfferCache = { value: new TrackedToolOfferWeakMap() }
        uiOfferCache = new Map()
        lastHeardEngineValues.clear()
        await measurements.reset()
        ending = undefined
        commands.invalidateDescriptions()
        state.reset()
        sectionCache = new Map()
        attachmentCache = new Map()
        invalidatePromptContext()
      }
      binding = next
      if (active.length) await publish({ modules: active, table: nouns })
      if (newSession) await restoreKeptState()
    }),
    stream: (event: string, input: ModInput, core: (input: ModInput, signal?: AbortSignal) => AsyncGenerator<unknown, unknown>, options?: ModDispatchOptions) => stream(event, input, core, active, nouns, options),
    dispatch: (event: string, input: ModInput, core: (input: ModInput, signal?: AbortSignal) => Promise<unknown>, options?: ModDispatchOptions) => dispatch(event, input, core, active, nouns, options),
    /** The loaded activation of a plugin, its module files and the events it hooks, in registration order. */
    loaded(storageId: string): { activation: string; modules: string[]; events: string[] } | undefined {
      const owner = active.find(owner => owner.declaration.storageId === storageId)
      return owner && { activation: owner.suggestionOwner, modules: owner.declaration.modules.map(module => module.path), events: [...new Set(owner.environment.registrations.map(registration => registration.event))] }
    },
    hasHooks: (event: string, known?: Record<string, unknown>) => [...hostHooks].some(hook => matchesModEventPattern(hook.registration.event, event) && matchesModMatcherKeys(hook.registration.matcher, known)) || active.some(owner => owner.environment.registrations.some(registration => matchesModEventPattern(registration.event, event) && matchesModMatcherKeys(registration.matcher, known))),
    dispose(): Promise<void> {
      if (disposal) return disposal
      stopped = true
      publishRenderHooks()
      retireTurns()
      for (const owner of activations) commands.release(owner)
      publishDiffOwnership()
      conversations.clear()
      excludedConversations.clear()
      for (const [, entry] of [...pendingWaitUntil]) entry.settle()
      pendingWaitUntil.clear()
      finishedWaitIds.clear()
      hostHooks.clear()
      publicTurn = undefined
      forkSnapshot = null
      forkGeneration++
      disposal = Promise.resolve().then(() => runCleanups([
        () => controller.abort(),
        () => measurements.stop(),
        () => { stopRemoteScroll(); remoteScroll.dispose(); remoteFocus.dispose(); remotePrompt.clear() },
        () => ui.dispose(),
        () => runCleanups([...activations].map(owner => () => disposeActivation(owner))),
        () => { active = []; nouns = {} },
        () => host.dispose(),
        () => queue,
      ]))
      return disposal
    },
  }
  return runtime
}

export type ModsRuntime = ReturnType<typeof createModsRuntime>
