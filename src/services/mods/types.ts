import type { ModMatcher } from './matcher.js'
import type { EngineForm } from './engineForm.js'

export type PromptComposeScope = 'shared' | 'session'
export type PromptComposeTrait = 'bare' | 'lean' | 'sdk-preset' | 'teammate' | 'analysis' | 'print' | 'skills' | 'send-user-message'
export type PromptComposeSection = { id: string; text: string; scope: PromptComposeScope }
export type PromptComposeInput = {
  model: string
  promptModel: string
  surfaces: readonly ('terminal' | 'desktop' | 'mobile' | 'vscode')[]
  tools: readonly string[]
  outputStyle: { name: string; isKeepingCodingInstructions: boolean } | null
  traits: readonly PromptComposeTrait[]
}
export type PromptComposeResult = { sections: readonly PromptComposeSection[] }

export type ModModelForkRequest = { prompt: string }
export type ModModelUsage = Omit<ModTurnUsage, 'model'>
export type ModModelApiError =
  | 'authentication_failed' | 'oauth_org_not_allowed' | 'account_on_hold'
  | 'verification_required' | 'billing_error' | 'rate_limit' | 'overloaded'
  | 'invalid_request' | 'model_not_found' | 'server_error' | 'unknown'
  | 'max_output_tokens' | 'cloud_credential_error'
export type ModModelCompleteResult =
  | { isAnswered: true; text: string; usage: ModModelUsage }
  | { isAnswered: false; reason: 'api-error'; status: number | null; error: ModModelApiError; usage: ModModelUsage }
  | { isAnswered: false; reason: 'empty-reply' | 'aborted'; usage: ModModelUsage }
export type ModModelForkResult = ModModelCompleteResult | {isAnswered:false;reason:'nothing-to-fork'}

export type ModTier = 'prepend' | 'user' | 'append' | 'builtin' | 'core'
export type ModInput = Record<string, unknown>
export type ModHookStream<C = unknown, R = unknown> = AsyncGenerator<C, R> & { readonly result: Promise<R> }
export type ModTurnUsage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number; model: string }
export type ModTurnStepChunk =
  | { kind: 'engine'; ref: number }
  | { kind: 'text' | 'thinking'; index: number; text: string; ref?: number }
  | { kind: 'tool'; index: number; id: string; name: string; ref?: number }
  | { kind: 'input'; index: number; json: string; ref?: number }
  | { kind: 'stop'; stopReason: ModTurnStepResult['stopReason']; usage: ModTurnUsage | null; ref?: number }
export type ModTurnStepResult = {
  turnId: string
  index: number
  answer: string
  toolUses: readonly { name: string; input: unknown }[]
  stopReason: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use' | 'pause_turn' | 'compaction' | 'refusal' | 'model_context_window_exceeded' | null
  usage: ModTurnUsage | null
}

export type ModRegistration = {
  id: number
  event: string
  matcher?: { readonly [key: string]: ModMatcher }
  hasCatch: boolean
  isStream?: boolean
}

export type ModModule = {
  path: string
  source: string
}

export type ModStateReference = {
  plugin: string
  key: string
  id?: string
}

export type ModDeclaration = {
  name: string
  storageId: string
  version?: string
  /** Host-owned admission identity; never inferred from manifest metadata or tier. */
  isNative?: boolean
  pluginRoot: string
  entrypoints: string[]
  modules: ModModule[]
  links: { from: string; specifier: string; to: string }[]
  clients?: { path: string; module: string }[]
  /** Files `$.wasm.compile` literals name (plugin-relative, `/`-separated, with their content hash, null when
   * unreadable) and whether bytes are also passed. */
  wasm?: { files: { path: string; spellings: string[]; sha256: string | null }[]; isMadeAtRunTime?: true }
  events: string[]
  calls: string[]
  /** Hosts the module's literal $.http.fetch / $.http.stream / $.audio.play URLs name, and the calls whose host is not read. */
  hosts?: { named: string[]; unread: string[] }
  /** Static command names carried by an original shipped module scan. */
  runCommands?: string[]
  validation?: {
    registrations: readonly string[]
    helperCalls: Readonly<Record<string, readonly string[]>>
    /** Registrations on an event a hook can refuse, and whether each has a .catch. */
    gates?: readonly { pattern: string; registration: string; hasCatch: boolean }[]
    /** Read for validate --json: each registration as official 2.1.329 lists it. */
    hooks?: readonly { pattern: string; matcher: unknown; defaultKeys: readonly string[]; isGate: boolean; hasCatch: boolean }[]
    /** Read for validate only: the engine.create hook in its one form, or where it leaves it. */
    engineForm?: EngineForm & { at?: string }
    /** Read for validate only: a refusal of a spelling official 2.1.329 loads, which this loader refuses. */
    engineSpelling?: string
    /** Read for validate only: ui.render matchers no component and surface can meet. */
    renderWarnings?: readonly string[]
    /** Read for validate only: ui.render hooks that hide a component every mod shares. */
    renderAdvice?: readonly string[]
    /** The telemetry streams the module's telemetry hooks stand on. */
    telemetry?: readonly string[]
    /** Read for validate only: why loading refuses the module for its telemetry streams. */
    telemetryRefusal?: string
  }
  env?: { reads: string[]; writes: string[] }
  state?: { reads: ModStateReference[]; writes: ModStateReference[]; kept?: ModStateReference[] }
  nextTiers: ModTier[]
  options: ModInput
  tier: ModTier
  fingerprint: string
}

export type ModOrigin = { plugin: string; tier: ModTier }

export type ModTraceEntry = {
  index: number
  plugin: string
  tier: ModTier
  event: string
  outcome: string
  reason?: string
  ms: number
  chunks?: number
  received: unknown
  returned: unknown
}

export type ModNext<Result = Promise<unknown>> = {
  (input: ModInput): Result
  to(input: ModInput, tier: ModTier): Result
  is(event: string, input: unknown): boolean
  signal: AbortSignal
  event: string
  origin: ModOrigin
  trace: readonly ModTraceEntry[]
  budget: { readonly ms: number; readonly remainingMs: number }
  error?: { readonly kind: 'throw' | 'timeout'; readonly message?: string; readonly budget: number }
  called?: boolean
}

export type ModStreamNext = ModNext<ModHookStream>
export type ModContinuation = ModNext | ModStreamNext

export type ModDispatchHook = {
  plugin: string
  tier: ModTier
  registration: ModRegistration
  invoke(input: ModInput, next: ModNext, catching: boolean): Promise<unknown>
  invokeStream?(input: ModInput, next: ModStreamNext, catching: boolean): AsyncGenerator<unknown, unknown>
}
