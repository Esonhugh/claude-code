import { logForDebugging } from '../../utils/debug.js'
import { isPromise, isProxy } from 'node:util/types'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createModHookStream, type ModWireValue, type ModWorkerReply, type ModWorkerRequest, type ModWorkerFault } from './protocol.js'
import type { ModDeclaration, ModHookStream, ModInput, ModNext, ModContinuation, ModStreamNext, ModRegistration } from './types.js'
import { matchesModEventPattern, normalizeModMatcher } from './matcher.js'
import { canSettleModStreamAfterAbort, getModBudgetClock, subscribeModTrace } from './dispatch.js'
import { ModClientError, type ModClientFrame, type ModClientRequest } from './client.js'

type ClockCallbacks = {
  now(): Promise<number>
  wait(kind: 'sleep' | 'after' | 'every', ms: number, id: number): Promise<void>
  cancel(id: number): void
  run?(callback: () => Promise<unknown>, kind: 'after' | 'every'): Promise<unknown>
}
const uiBridges = new WeakMap<object, Record<string, (...args: unknown[]) => unknown>>()
const uiCoreTables = new WeakMap<object, { surface: string; component: string }>()
export function createModUiCoreTable(surface: string, component: string): object {
  const table = Object.freeze(Object.create(null)) as object
  uiCoreTables.set(table, { surface, component })
  return table
}
export function createModUiBridge(methods: Record<string, (...args: unknown[]) => unknown>): object {
  const ui = Object.freeze(Object.create(null)) as object
  uiBridges.set(ui, methods)
  return ui
}

const clocks = new WeakMap<object, ClockCallbacks>()
const remoteFunctions = new WeakMap<object, { owner: object; id: number }>()

export function createModClockBridge(callbacks: ClockCallbacks): object {
  const clock = Object.freeze(Object.create(null)) as object
  clocks.set(clock, callbacks)
  return clock
}

type RemoteRegistration = (ModRegistration & { catchId?: number })[]
type HostFunction = (...args: unknown[]) => unknown
const mutableResults = new WeakSet<HostFunction>()
export function createModMutableResultBridge<T extends HostFunction>(call: T): T {
  mutableResults.add(call)
  return call
}
const stateMethods = new WeakMap<HostFunction, 'get' | 'set'>()
export function createModStateBridge(method: 'get' | 'set', call: HostFunction): HostFunction {
  stateMethods.set(call, method)
  return call
}
const storeMethods = new WeakMap<HostFunction, 'get' | 'set' | 'delete'>()
export function createModStoreBridge(method: 'get' | 'set' | 'delete', call: HostFunction): HostFunction {
  storeMethods.set(call, method)
  return call
}
const wasmBridges = new WeakSet<HostFunction>()
/** Marks `$.wasm.compile`: the Worker copies its bytes and compiles the answer in the caller's environment. */
export function createModWasmBridge<T extends HostFunction>(call: T): T {
  wasmBridges.add(call)
  return call
}
const interfaceBridges = new WeakMap<HostFunction, string>()
export function createModInterfaceBridge<T extends HostFunction>(call: T, operation: string): T {
  interfaceBridges.set(call, operation)
  return call
}
const streamBridges = new WeakMap<HostFunction, 'invocation' | 'environment'>()
const timerWaits = new WeakSet<HostFunction>()
const modelMethods = new WeakMap<HostFunction, 'complete' | 'stream' | 'fork' | 'classify'>()
export function createModModelBridge<T extends HostFunction>(call: T, method: 'complete' | 'stream' | 'fork' | 'classify'): T {
  modelMethods.set(call, method)
  return call
}
const httpStreamBridges = new WeakSet<HostFunction>()
export function createModHttpStreamBridge<T extends HostFunction>(call: T): T {
  httpStreamBridges.add(call)
  return call
}
const waitUntilBridges = new WeakSet<HostFunction>()
export function createModWaitUntilBridge<T extends HostFunction>(call: T): T {
  waitUntilBridges.add(call)
  return call
}
// Capabilities whose second argument may carry `{ signal }`, which the Worker cannot send.
const signalOptions = new WeakMap<HostFunction, string>()
export function createModSignalOptionBridge<T extends HostFunction>(call: T, operation: string): T {
  signalOptions.set(call, operation)
  return call
}
const remoteStreamFunctions = new WeakSet<object>()
export function isModRemoteStreamFunction(value: unknown): boolean {
  return (typeof value === 'object' || typeof value === 'function') && value !== null && remoteStreamFunctions.has(value)
}
const customCallSignals = new AsyncLocalStorage<AbortSignal | undefined>()
export function withModCustomCallSignal<T>(signal: AbortSignal | undefined, run: () => T): T {
  return customCallSignals.run(signal, run)
}
export function createModStreamBridge<T extends HostFunction>(call: T, lifetime: 'invocation' | 'environment' = 'invocation'): T {
  streamBridges.set(call, lifetime)
  return call
}
type HostHandle = { environment: number; call: HostFunction; invocation?: number }
type Result = Extract<ModWorkerReply, { type: 'result' }>
type WithRequestId = Extract<ModWorkerRequest, { id: number }>
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never
type PendingRequest = { environment: number; stage: ModWorkerRequest['type']; handle?: number; resolve(value: Result): void; reject(error: Error): void }
type ClientInstance = {
  run(input: ModClientRequest): Promise<Result>
  stop(error: Error): void
}
type EnvironmentState = {
  declaration: ModDeclaration
  registrations: RemoteRegistration
  onRegistrationChange?: () => void
  clients: Map<number, ClientInstance>
  retiringClients: Map<number, ClientInstance>
  handles: WeakMap<object, number>
  remote: Map<number, HostFunction>
  clocks: WeakMap<object, ModWireValue>
  clockValues: Map<number, object>
  engines: WeakMap<object, ModWireValue>
  cleanups: Set<() => void>
}

export type ModEnvironment = {
  id: number
  registrations: NonNullable<RemoteRegistration>
  onRegistrationChange?: () => void
  invoke(handle: number, args: unknown[], next?: ModContinuation, drawing?: number): Promise<unknown>
  invokeStream(handle: number, args: unknown[], next: ModStreamNext): ModHookStream
  invokeDrawing(drawing: number, handle: number, args: unknown[]): Promise<unknown>
  releaseDrawing(drawing: number): Promise<void>
  setUiAccess(allowed: boolean): Promise<void>
  client(input: import('./client.js').ModClientRequest, onFault?: (error: ModClientError) => void): Promise<import('./client.js').ModClientFrame>
  dispose(): Promise<void>
}

const domExceptionMessage = Object.getOwnPropertyDescriptor(DOMException.prototype, 'message')?.get

function errorMessage(error: unknown, fallback: string): string {
  if (!error || (typeof error !== 'object' && typeof error !== 'function') || isProxy(error)) return fallback
  const message = Object.getOwnPropertyDescriptor(error, 'message')?.value
  if (typeof message === 'string') return message
  // Use the native brand check; arbitrary accessors and prototypes stay inert.
  try {
    const nativeMessage = domExceptionMessage?.call(error)
    return typeof nativeMessage === 'string' ? nativeMessage : fallback
  } catch { return fallback }
}

export function createModEnvironmentHost({
  onDied,
  onError = error => console.error(error),
}: {
  onDied?: (error: Error, fault: ModWorkerFault) => void
  onError?: (error: Error, environment: number) => void
} = {}) {
  // Compiled builds must include worker.ts as an explicit worker.js entrypoint.
  const sourceWorker = import.meta.url.endsWith('.ts') && !import.meta.url.includes('/$bunfs/')
  const workerUrl = new URL(sourceWorker ? './worker.ts' : './worker.js', import.meta.url).href
  const stamp = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 13))
  const workerOptions: WorkerOptions & { data: { stamp: SharedArrayBuffer } } = { data: { stamp: stamp.buffer } }
  const worker = new Worker(workerUrl, workerOptions)
  const spawnedAt = performance.now()
  const requests = new Map<number, PendingRequest>()
  const settledRequests = new Map<number, { id: number; stage: PendingRequest['stage'] }>()
  const functions = new Map<number, HostHandle>()
  const environments = new Map<number, EnvironmentState>()
  const frames = new Map<number, { environment: number; next: ModContinuation }>()
  // Host leases must follow a provider's current call, not the invocation in
  // which its captured capability proxy was first encoded.
  const contexts = new Map<number, ReturnType<typeof AsyncLocalStorage.snapshot>>()
  const callerScopes = new AsyncLocalStorage<{ environment: number; callers: readonly number[]; operation: string } | undefined>()
  const servedCalls = new Map<number, { callee: number; callers: readonly number[] }>()
  const hostStreams = new Map<number, { environment: number; invocation: number; iterator: AsyncGenerator<unknown, unknown>; continuation: boolean; lifetime: 'invocation' | 'environment'; releaseSignal?: () => void }>()
  const invocationErrors = new Map<number, Map<number, unknown>>()
  const unloading = new Map<number, Promise<void>>()
  let nextRequest = 0, nextFunction = 0, nextEnvironment = 0, nextEngine = 0
  let dead: Error | undefined
  let disposal: Promise<void> | undefined
  let pingSent: { n: number; at: number } | undefined
  let pingCounter = 0
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let epoch = 0
  const barriers = new Map<number, { resolve(): void; reject(error: Error): void }>()
  const progress = new Set<() => void>()
  const modelCalls = new Map<string, AbortController>()
  // Keyed by environment and call: each environment numbers its calls from 1.
  const activeCalls = new Map<string, { environment: number; invocation: number; idle?: boolean }>()
  function changed() {
    epoch++
    for (const resolve of progress) resolve()
    progress.clear()
  }
  async function settle(held: () => number) {
    for (;;) {
      if (dead) throw dead
      const before = epoch
      const holding = held()
      await new Promise<void>((resolve, reject) => {
        const barrier = ++nextRequest
        barriers.set(barrier, { resolve, reject })
        try { worker.postMessage({ type: 'settle', barrier } satisfies ModWorkerRequest) }
        catch (error) { barriers.delete(barrier); reject(error) }
      })
      if (before !== epoch || holding !== held()) continue
      const running = [...activeCalls.values()].filter(call => !call.idle).length
      if (requests.size === 0 && running === 0 || running > 0 && running <= held()) return
      await new Promise<void>(resolve => { progress.add(resolve) })
    }
  }
  function stopHeartbeat() {
    clearInterval(heartbeat)
    heartbeat = undefined
    pingSent = undefined
  }
  // Probe the event loop, not Promise duration: long asynchronous work is allowed.
  function startHeartbeat() {
    if (heartbeat !== undefined) return
    heartbeat = setInterval(() => {
    if (requests.size === 0) { stopHeartbeat(); return }
    if (pingSent !== undefined) {
      if (performance.now() - pingSent.at >= 5000) {
        const fault = faultFor('heartbeat')
        const culprit = fault.culprit
        fail(new Error(`Mods Worker is unresponsive (heartbeat${culprit ? `: ${culprit.plugin}, ${culprit.evidence}, ${culprit.stage}${culprit.requestId ? `#${culprit.requestId}` : ''}` : ': culprit unknown'})`), true, fault)
      }
      return
    }
    pingSent = { n: ++pingCounter, at: performance.now() }
    try { worker.postMessage({ type: 'ping', n: pingSent.n } satisfies ModWorkerRequest) }
    catch (error) { fail(new Error(errorMessage(error, 'Mods Worker heartbeat failed'))) }
    }, 1000)
    heartbeat.unref?.()
  }

  function report(error: unknown, environment: number) {
    try { onError(new Error(errorMessage(error, 'Module asynchronous callback failed')), environment) }
    catch (failure) { console.error(new Error(errorMessage(failure, 'Module error observer failed'))) }
  }

  function releaseHostStreams(environment: number, invocation?: number) {
    for (const [id, stream] of hostStreams) {
      if (stream.environment !== environment || invocation !== undefined && (stream.invocation !== invocation || stream.lifetime === 'environment')) continue
      hostStreams.delete(id)
      functions.delete(id)
      stream.releaseSignal?.()
      // A failed streaming hook leaves its continuation for dispatch to resume.
      if (invocation !== undefined && stream.continuation) continue
      try { void stream.iterator.return(undefined).catch(error => report(error, environment)) }
      catch (error) { report(error, environment) }
    }
  }

  function revoke(environment: number) {
    releaseHostStreams(environment)
    const state = environments.get(environment)
    environments.delete(environment)
    settledRequests.delete(environment)
    for (const [id, call] of servedCalls) if (call.callee === environment) servedCalls.delete(id)
    for (const [call, owner] of activeCalls) if (owner.environment === environment) activeCalls.delete(call)
    changed()
    const errors: unknown[] = []
    for (const client of new Set([...(state?.clients.values() ?? []), ...(state?.retiringClients.values() ?? [])])) {
      try { client.stop(new Error('Module environment unloaded')) } catch (error) { errors.push(error) }
    }
    for (const cleanup of state?.cleanups ?? []) {
      try { cleanup() } catch (error) { errors.push(error) }
    }
    state?.cleanups.clear()
    state?.remote.clear()
    for (const [id, fn] of functions) if (fn.environment === environment) functions.delete(id)
    for (const [id, frame] of frames) if (frame.environment === environment) frames.delete(id)
    for (const [id, pending] of requests) if (pending.environment === environment) {
      requests.delete(id)
      pending.reject(new Error('Module environment unloaded'))
    }
    if (requests.size === 0) stopHeartbeat()
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, 'Module revocation failed')
  }

  function rememberSettlement(id: number, request: PendingRequest) {
    const stacked = Atomics.load(stamp, 0)
    if ((stacked || Atomics.load(stamp, 1)) === request.environment && Atomics.load(stamp, stacked ? 2 : 3) === id) {
      settledRequests.set(request.environment, { id, stage: request.stage })
    }
  }

  function faultFor(cause: ModWorkerFault['cause']): ModWorkerFault {
    const stacked = Atomics.load(stamp, 0)
    const resumed = Atomics.load(stamp, 1)
    const caller = Array.from({ length: 7 }, (_, index) => Atomics.load(stamp, 6 + index)).find(id => environments.has(id))
    const environment = caller ?? (stacked || (cause === 'heartbeat' ? resumed : 0))
    const owner = environments.get(environment)
    const requestId = Atomics.load(stamp, stacked ? 2 : 3)
    const request = requests.get(requestId)
    const callback = environment === (stacked || resumed) && Atomics.load(stamp, stacked ? 4 : 5) === 1
    const settled = settledRequests.get(environment)
    const live = !callback && request?.environment === environment
    const historical = !callback && !live && settled?.id === requestId
    return {
      cause, workerAgeMs: performance.now() - spawnedAt, pendingRequests: requests.size,
      ...(pingSent && { pingAgeMs: performance.now() - pingSent.at }),
      ...(owner && { culprit: {
        environment, plugin: owner.declaration.name, storageId: owner.declaration.storageId,
        evidence: caller !== undefined || stacked ? 'stack' : 'resumed',
        stage: callback ? 'callback' : live ? request.stage : historical ? settled.stage : 'unknown',
        ...(live && { requestId, ...(request.handle !== undefined && { handle: request.handle }) }),
        ...(historical && { settledRequestId: requestId }),
      } }),
    }
  }

  function fail(error: Error, notify = true, fault = faultFor('error')) {
    if (dead) return
    dead = error
    for (const barrier of barriers.values()) barrier.reject(error)
    barriers.clear()
    changed()
    stopHeartbeat()
    for (const request of requests.values()) request.reject(error)
    requests.clear()
    for (const environment of environments.keys()) {
      try { revoke(environment) } catch (failure) { report(failure, environment) }
    }
    worker.terminate()
    if (notify) { try { onDied?.(error, fault) } catch (failure) { report(failure, 0) } }
  }

  function stateFor(environment: number) {
    const state = environments.get(environment)
    if (!state) throw new Error('Module environment unloaded')
    return state
  }

  function hostHandle(environment: number, call: HostFunction, invocation?: number): number {
    const state = stateFor(environment)
    const cached = invocation === undefined ? state.handles.get(call) : undefined
    if (cached !== undefined) return cached
    const id = ++nextFunction
    functions.set(id, { environment, call, invocation })
    if (invocation === undefined) state.handles.set(call, id)
    return id
  }

  function encode(environment: number, value: unknown, seen = new Set<object>()): ModWireValue {
    if (value === undefined) return { type: 'undefined' }
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
      if (typeof value === 'number' && !Number.isFinite(value))
        return {type:'non-finite',value:Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity'}
      return { type: 'value', value: value as null | string | boolean | number }
    }
    if ((typeof value !== 'object' && typeof value !== 'function') || isProxy(value)) throw new Error('Unsupported module value (proxies are not allowed)')
    const state = stateFor(environment)
    if (typeof value === 'function') {
      const remote = remoteFunctions.get(value)
      if (remote) {
        if (remote.owner === state) return { type: 'function', id: remote.id }
        throw new Error('Function belongs to another module environment')
      }
      const storeMethod = storeMethods.get(value as HostFunction)
      const stateMethod = stateMethods.get(value as HostFunction)
      const modelMethod = modelMethods.get(value as HostFunction)
      const signalOption = signalOptions.get(value as HostFunction)
      return { type: 'host-function', id: hostHandle(environment, value as HostFunction), ...(mutableResults.has(value as HostFunction) ? {mutableResult:true} : {}), ...(storeMethod === undefined ? {} : { storeMethod }), ...(stateMethod === undefined ? {} : { stateMethod }), ...(streamBridges.has(value as HostFunction) ? { stream: true } : {}), ...(streamBridges.get(value as HostFunction) === 'environment' ? {streamLifetime:'environment' as const} : {}), ...(modelMethod ? {modelMethod} : {}), ...(httpStreamBridges.has(value as HostFunction) ? {httpStream:true as const} : {}), ...(waitUntilBridges.has(value as HostFunction) ? {waitUntil:true as const} : {}), ...(signalOption ? {signalOption} : {}), ...(wasmBridges.has(value as HostFunction) ? {wasmMethod:'compile' as const} : {}) }
    }
    if (seen.has(value) || seen.size > 100) throw new Error('Unsupported module value')
    const ui = uiBridges.get(value)
    if (ui) return { type: 'ui', methods: Object.entries(ui).map(([key, fn]) => [key, encode(environment, fn, seen)]) }
    const uiCore = uiCoreTables.get(value)
    if (uiCore) return { type: 'ui-core', ...uiCore }
    const clock = clocks.get(value)
    if (clock) {
      const cached = state.clocks.get(value)
      if (cached) return cached
      const active = new Map<number, () => void>()
      const cancel = (id: number) => {
        const release = active.get(id)
        if (!release) return
        active.delete(id)
        release()
        clock.cancel(id)
      }
      state.cleanups.add(() => {
        for (const id of active.keys()) {
          try { cancel(id) } catch (error) { report(error, environment) }
        }
      })
      const wait: HostFunction = async (kind, ms, id) => {
        if (!['sleep', 'after', 'every'].includes(kind as string) || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || active.has(id)) throw new Error('Invalid clock wait')
        const canceled = new Promise<void>((_resolve, reject) => { active.set(id, () => reject(new Error('Clock wait canceled'))) })
        try { await Promise.race([clock.wait(kind as Parameters<ClockCallbacks['wait']>[0], ms, id), canceled]) }
        finally { active.delete(id) }
      }
      timerWaits.add(wait)
      const wire: ModWireValue = {
        type: 'clock', now: hostHandle(environment, () => clock.now()),
        wait: hostHandle(environment, wait),
        cancel: hostHandle(environment, id => cancel(id as number)),
        run: hostHandle(environment, (callback, kind) => {
          if (typeof callback !== 'function') throw new Error('Clock callback must be callable')
          if (kind !== 'after' && kind !== 'every') throw new Error('Invalid clock callback kind')
          const run = callback as () => Promise<unknown>
          return clock.run ? clock.run(run, kind) : run()
        }),
      }
      state.clocks.set(value, wire)
      state.clockValues.set(wire.now, value)
      return wire
    }
    seen.add(value)
    const read = (key: string) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !('value' in descriptor)) throw new Error('Host accessors cannot cross the module boundary')
      if (key === 'then' && typeof descriptor.value === 'function') throw new Error('Host thenable values are unsupported')
      return encode(environment, descriptor.value, seen)
    }
    const result: ModWireValue = Array.isArray(value)
      ? { type: 'array', values: Array.from({ length: value.length }, (_, index) => Object.hasOwn(value, index) ? read(String(index)) : { type: 'undefined' }) }
      : { type: 'object', entries: Object.keys(value).map(key => [key, read(key)]) }
    seen.delete(value)
    return result
  }

  function decode(environment: number, value: ModWireValue): unknown {
    const state = stateFor(environment)
    switch (value.type) {
      case 'undefined': return undefined
      case 'value': return value.value
      case 'non-finite': return Number(value.value)
      case 'regexp': return new RegExp(value.source, value.flags)
      case 'array': return value.values.map(item => decode(environment, item))
      case 'object': return Object.fromEntries(value.entries.map(([key, item]) => [key, decode(environment, item)]))
      case 'function': {
        const fnId = value.id
        let fn = state.remote.get(fnId)
        if (!fn) {
          const isStreamFn = value.stream === true
          const takesSignal = value.takesSignal === true
          fn = (...args: unknown[]) => {
            const caller = callerScopes.getStore()
            const callers = caller ? [...caller.callers, caller.environment] : undefined
            const callAbortSignal = customCallSignals.getStore()
            if (isStreamFn) {
              return invokeCustomStream(environment, fnId, args, callers, caller?.operation, takesSignal, callAbortSignal)
            }
            return invoke(environment, fnId, args, undefined, undefined, undefined, false, callers, caller?.operation, takesSignal, callAbortSignal)
          }
          if (isStreamFn) remoteStreamFunctions.add(fn)
          state.remote.set(fnId, fn)
          remoteFunctions.set(fn, { owner: state, id: fnId })
        }
        return fn
      }
      case 'ui-function':
      case 'ui-consumer-function':
        throw new Error('UI table functions cannot cross the generic module boundary')
      case 'host-function': {
        const fn = functions.get(value.id)
        if (fn?.environment !== environment) throw new Error('Unknown module host function')
        return fn.call
      }
      case 'stream': throw new Error('Stream invocation tokens cannot cross back as data')
      case 'host-stream': throw new Error('Host stream tokens cannot cross back as data')
      case 'engine': throw new Error('Engine identity tokens cannot cross back as data')
      case 'ui': throw new Error('UI capability cannot cross back as data')
      case 'ui-core': throw new Error('UI core table cannot cross back as data')
      case 'clock': {
        const clock = state.clockValues.get(value.now)
        if (!clock || JSON.stringify(state.clocks.get(clock)) !== JSON.stringify(value)) throw new Error('Unknown module clock bridge')
        return clock
      }
    }
  }

  function mountClient(environment: number, input: ModClientRequest, onFault?: (error: ModClientError) => void): ClientInstance {
    const state = stateFor(environment)
    if (!state.declaration.clients?.some(client => client.module === input.module)) throw new Error('Client module is not in the loaded snapshot')
    // Reuse the packaged Worker entrypoint, but never run Client code in the
    // shared hook Worker: terminating a drawing must not revoke its siblings.
    const drawing = new Worker(workerUrl)
    let stopped: Error | undefined
    let retiring: { id: number; timer: ReturnType<typeof setTimeout> } | undefined
    let pending: { id: number; turn: boolean; phase: import('./client.js').ModClientFaultPhase; resolve(value: Result): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> } | undefined
    const stop = (error: Error, turn?: number) => {
      if (stopped) {
        if (retiring) {
          clearTimeout(retiring.timer)
          retiring = undefined
          if (state.retiringClients.get(input.id) === instance) state.retiringClients.delete(input.id)
          drawing.terminate()
        }
        return
      }
      stopped = error
      if (state.clients.get(input.id) === instance) state.clients.delete(input.id)
      if (pending) {
        // Only a run turn acknowledges client-turn-complete; a failed load has nothing to drain.
        if (pending.id === turn && pending.turn) {
          retiring = { id: turn, timer: pending.timer }
          state.retiringClients.set(input.id, instance)
        }
        else clearTimeout(pending.timer)
        pending.reject(error)
        pending = undefined
      }
      if (!retiring) drawing.terminate()
    }
    const send = (message: WithoutId<Extract<ModWorkerRequest, { type: 'client' | 'load-client' }>>): Promise<Result> => {
      if (stopped) return Promise.reject(stopped)
      return new Promise((resolve, reject) => {
        const id = ++nextRequest
        const ms = message.type === 'load-client' ? 10000 : 1000
        const timer = setTimeout(() => stop(new ModClientError(`Script execution timed out after ${ms}ms`, pending?.phase ?? 'run', 'Error', ms)), ms)
        pending = { id, turn: message.type === 'client', phase: message.type === 'load-client' ? 'load' : 'run', resolve, reject, timer }
        try { drawing.postMessage({ ...message, id }) }
        catch (error) { stop(new Error(errorMessage(error, 'Client Worker request failed'))) }
      })
    }
    drawing.onmessage = (event: MessageEvent<ModWorkerReply>) => {
      const message = event.data
      if (message.type === 'console-error') {
        if (message.environment === environment && environments.get(environment) === state)
          logForDebugging(`[Mods:${state.declaration.name}] ${message.text}`)
        return
      }
      if (message.type === 'client-turn-complete') {
        if (message.environment === environment && retiring?.id === message.id) stop(stopped!)
        return
      }
      if (message.type === 'client-fault') {
        if (environments.get(environment) !== state || message.environment !== environment || message.instance !== input.id) return
        if (message.unmounted || stopped || state.clients.get(input.id) !== instance) {
          report(new Error(`Client: a promise an instance since unmounted returned was rejected: ${message.error}`), environment)
          return
        }
        const error = new ModClientError(`Client ${input.module}: a promise it returned was rejected: ${message.error}`, 'run')
        stop(error)
        try { onFault?.(error) } catch (failure) { report(failure, environment) }
        return
      }
      if (stopped) return
      if (message.type === 'client-phase') {
        if (pending?.id === message.id) pending.phase = message.phase
      } else if (message.type === 'async-error') {
        report(new Error(`Client: a promise a surface module did not return was rejected: ${message.error}; the session goes on`), environment)
      } else if (message.type === 'result' && pending?.id === message.id) {
        if (message.error !== undefined) {
          stop(new ModClientError(message.error, message.clientFaultPhase ?? 'run', message.errorName), message.id)
          return
        }
        const current = pending
        pending = undefined
        clearTimeout(current.timer)
        current.resolve(message)
      }
    }
    drawing.onerror = event => stop(new Error(event.message || 'Client Worker failed'))
    drawing.onmessageerror = () => stop(new Error('Client Worker message could not be decoded'))
    drawing.addEventListener('close', () => stop(new Error('Client Worker exited')))
    let queue: Promise<void>
    const instance: ClientInstance = {
      stop,
      run(request) {
        const operation = queue.then(() => send({ type: 'client', environment, request }))
        queue = operation.then(() => {}, () => {})
        return operation
      },
    }
    state.clients.set(input.id, instance)
    queue = send({ type: 'load-client', environment, declaration: state.declaration, module: input.module! }).then(() => {})
    void queue.catch(() => {})
    return instance
  }

  async function client(environment: number, input: ModClientRequest, onFault?: (error: ModClientError) => void): Promise<ModClientFrame> {
    const state = stateFor(environment)
    let instance = state.clients.get(input.id)
    if (input.op === 'dispose' || input.op === 'mount') {
      state.retiringClients.get(input.id)?.stop(new Error('Client instance unmounted'))
      instance?.stop(new Error('Client instance unmounted'))
      if (input.op === 'dispose') return {}
      instance = mountClient(environment, input, onFault)
    }
    if (!instance) return { stopped: true }
    const result = await instance.run(input)
    return decode(environment, result.value!) as ModClientFrame
  }

  function request(message: WithoutId<WithRequestId>, id = ++nextRequest): Promise<Result> {
    if (dead) return Promise.reject(dead)
    return new Promise((resolve, reject) => {
      requests.set(id, { environment: message.environment, stage: message.type, ...('handle' in message && { handle: message.handle }), resolve, reject })
      startHeartbeat()
      changed()
      try { worker.postMessage({ ...message, id }) }
      catch (error) { requests.delete(id); if (requests.size === 0) stopHeartbeat(); reject(new Error(errorMessage(error, 'Mods Worker request failed'))) }
    })
  }

  const streamAbortErrors = new WeakSet<Error>()
  worker.onmessage = async (event: MessageEvent<ModWorkerReply>) => {
    const message = event.data
    if (message.type === 'console-error') {
      const owner = environments.get(message.environment)
      if (owner) logForDebugging(`[Mods:${owner.declaration.name}] ${message.text}`)
      return
    }
    if (message.type === 'pong') { if (message.n === pingSent?.n) pingSent = undefined; return }
    // Phase updates belong to a dedicated Client Worker, never the hook Worker.
    if (message.type === 'client-phase' || message.type === 'client-fault' || message.type === 'client-turn-complete') return
    if (message.type === 'settled') {
      const barrier = barriers.get(message.id)
      barriers.delete(message.id)
      barrier?.resolve()
      return
    }
    changed()
    if (message.type === 'model-abort') {
      const cancellation = modelCalls.get(`${message.environment}:${message.call}`)
      logForDebugging(`[Mods] call signal: environment=${message.environment} call=${message.call} active=${Boolean(cancellation)}`)
      cancellation?.abort(Object.assign(new Error(message.reason.message), {name:message.reason.name}))
      return
    }
    if (message.type === 'async-error') {
      if (environments.has(message.environment)) report(new Error(message.error), message.environment)
      return
    }
    if (message.type === 'dynamic-register') {
      const state = environments.get(message.environment)
      if (!state) return
      try {
        const reg = message.registration
        if (!state.declaration.events.includes(reg.event)) throw new Error('Actual module registration is absent from scan')
        state.registrations.push({
          ...reg,
          matcher: reg.matcher === undefined ? undefined : normalizeModMatcher(decode(message.environment, reg.matcher)) as ModRegistration['matcher'],
        })
        state.onRegistrationChange?.()
      } catch (error) { report(error, message.environment) }
      return
    }
    if (message.type === 'dynamic-register-catch') {
      const state = environments.get(message.environment)
      const target = state?.registrations.find(reg => reg.id === message.id)
      if (target) {
        target.hasCatch = true
        target.catchId = message.catchId
      }
      return
    }
    if (message.type === 'result') {
      const pending = requests.get(message.id)
      if (!pending) return
      rememberSettlement(message.id, pending)
      requests.delete(message.id)
      if (requests.size === 0) stopHeartbeat()
      if (message.error !== undefined) {
        const errors = invocationErrors.get(message.invocation ?? message.id)
        if (message.errorRef !== undefined && errors?.has(message.errorRef)) pending.reject(errors.get(message.errorRef) as Error)
        else {
          const signal = message.invocation === undefined ? undefined : frames.get(message.invocation)?.next.signal
          const error = message.aborted && signal?.aborted && signal.reason instanceof Error
            ? signal.reason : Object.assign(new Error(message.error), { thrownName: message.errorName })
          if (message.aborted) streamAbortErrors.add(error)
          pending.reject(error)
        }
      }
      else pending.resolve(message)
      return
    }
    if (message.type === 'ui-call') {
      const response: Extract<ModWorkerRequest, { type: 'host-result' }> = { type: 'host-result', environment: message.environment, call: message.call }
      try {
        stateFor(message.environment)
        if (message.wire.type !== 'ui-consumer-function' || message.wire.provider !== message.environment)
          throw new Error('UI table callback was withdrawn')
        stateFor(message.wire.consumer)
        const value = message.props
        if (value.type !== 'object') throw new Error('Invalid UI callback input')
        const entries = new Map(value.entries)
        const drawing = entries.get('drawing')
        const input = entries.get('input')
        if (drawing?.type !== 'value' || !Number.isSafeInteger(drawing.value) || (drawing.value as number) <= 0 || !input)
          throw new Error('Invalid UI callback input')
        const result = await invoke(message.wire.consumer, message.wire.id, [decode(message.wire.consumer, input)], undefined, undefined, drawing.value as number)
        response.value = encode(message.environment, result)
      } catch (error) { response.error = errorMessage(error, 'UI callback failed') }
      if (!dead && environments.has(message.environment)) worker.postMessage(response)
      return
    }
    const fn = functions.get(message.handle)
    const kind = message.args[0]
    const idle = fn && timerWaits.has(fn.call) && kind?.type === 'value' && (kind.value === 'after' || kind.value === 'every')
    activeCalls.set(`${message.environment}:${message.call}`, { environment: message.environment, invocation: message.invocation, idle })
    const response: Extract<ModWorkerRequest, { type: 'host-result' }> = { type: 'host-result', environment: message.environment, call: message.call, invocation: message.invocation, ...(message.callback && {callback:true}) }
    let releaseModelCall: (() => void) | undefined
    try {
      stateFor(message.environment)
      if (fn?.environment !== message.environment || typeof fn.call !== 'function') throw new Error('Unknown or unloaded module capability')
      if (fn.invocation !== undefined && (fn.invocation !== message.invocation || !contexts.has(fn.invocation))) throw new Error('Module invocation already settled')
      const args = message.args.map(value => decode(message.environment, value))
      const modelMethodTag = modelMethods.get(fn.call)
      const isHttpStream = httpStreamBridges.has(fn.call)
      const signalOption = modelMethodTag === 'complete'
        ? 'model.complete'
        : modelMethodTag === 'stream'
          ? 'model.stream'
          : isHttpStream
            ? 'http.stream'
            : signalOptions.get(fn.call)
      if (signalOption) {
        const isCustomNoun = !['model.complete', 'model.stream', 'http.stream', 'agent.call'].includes(signalOption)
        if (isHttpStream) {
          if (args.length < 1 || args.length > 3) throw new TypeError('http.stream requires (url, init?, options?)')
        } else {
          if (isCustomNoun ? args.length > 1 : args.length !== 1) throw new TypeError(`${signalOption} requires one request`)
          if (isCustomNoun && args.length === 0) args.push(undefined)
        }
        const state = stateFor(message.environment)
        const key = `${message.environment}:${message.call}`
        const cancellation = new AbortController()
        if (message.modelAborted) cancellation.abort(message.modelAbortReason && Object.assign(new Error(message.modelAbortReason.message), {name:message.modelAbortReason.name}))
        modelCalls.set(key,cancellation)
        const revoke = () => { modelCalls.delete(key); cancellation.abort() }
        state.cleanups.add(revoke)
        releaseModelCall = () => { modelCalls.delete(key); state.cleanups.delete(revoke) }
        if (isHttpStream) {
          while (args.length < 3) args.push(undefined)
          const existingOpts = args[2] && typeof args[2] === 'object' ? args[2] as Record<string, unknown> : {}
          args[2] = { ...existingOpts, signal: cancellation.signal }
        } else {
          args.push({signal:cancellation.signal})
        }
      }
      const context = contexts.get(message.invocation)
      if (streamBridges.get(fn.call) === 'invocation' && !context) throw new Error('Module invocation already settled')
      // Only a host-marked custom interface may mint the next caller frame.
      // The serving ID is private transport and must still name this live callee.
      const served = message.serving === undefined ? undefined : servedCalls.get(message.serving)
      const operation = interfaceBridges.get(fn.call)
      const caller = operation !== undefined
        ? { environment: message.environment, callers: served?.callee === message.environment ? served.callers : [], operation }
        : undefined
      const run = () => callerScopes.run(caller, () => fn.call(...args))
      const value = context ? context(run) : run()
      if (streamBridges.has(fn.call)) {
        const lifetime = streamBridges.get(fn.call)!
        const iterator = value as AsyncGenerator<unknown, unknown>
        if (!iterator || isProxy(iterator) || typeof iterator.next !== 'function' || typeof iterator.return !== 'function' || typeof iterator.throw !== 'function') throw new Error('Streaming capability must return an async iterator')
        const releaseStreamSignal = releaseModelCall
        releaseModelCall = undefined
        const id = hostHandle(message.environment, async (method, input) => {
          const stream = hostStreams.get(id)
          if (!stream) throw new Error('Module stream already settled')
          if (method !== 'next' && method !== 'return' && method !== 'throw') throw new Error('Invalid stream pull')
          try {
            const value = method === 'throw' && input && typeof input === 'object' && typeof (input as {message?: unknown}).message === 'string'
              ? Object.assign(new Error((input as {message:string}).message), {name:(input as {name?:string}).name ?? 'Error'}) : input
            const item = await iterator[method](value)
            if (item.done) { hostStreams.delete(id); functions.delete(id); releaseStreamSignal?.() }
            return item
          } catch (error) { hostStreams.delete(id); functions.delete(id); releaseStreamSignal?.(); throw error }
        }, lifetime === 'environment' ? undefined : message.invocation)
        hostStreams.set(id, {environment:message.environment, invocation:message.invocation, iterator, continuation:fn.invocation !== undefined, lifetime, releaseSignal:releaseStreamSignal})
        response.value = {type:'host-stream', id, ...(lifetime === 'environment' ? {streamLifetime:'environment'} : {})}
      } else response.value = encode(message.environment, isPromise(value) && !isProxy(value) ? await value : value)
    } catch (error) {
      response.error = errorMessage(error, 'Module capability failed')
      if (error && typeof error === 'object' && !isProxy(error) &&
          Object.getOwnPropertyDescriptor(error, 'name')?.value === 'HooksError') response.errorName = 'HooksError'
      const errors = invocationErrors.get(message.invocation)
      if (errors && fn?.environment === message.environment) {
        response.errorRef = message.call
        errors.set(message.call, error)
      }
    }
    try {
      if (fn?.invocation !== undefined) {
        const frame = frames.get(fn.invocation)
        if (frame) { response.invocation = fn.invocation; response.trace = encode(message.environment, frame.next.trace) }
      }
    } catch (error) { response.error = errorMessage(error, 'Module trace snapshot failed') }
    releaseModelCall?.()
    activeCalls.delete(`${message.environment}:${message.call}`)
    changed()
    if (!dead && environments.has(message.environment)) {
      try { worker.postMessage(response) } catch (error) { fail(new Error(errorMessage(error, 'Mods Worker response failed'))) }
    }
  }
  worker.onerror = event => fail(new Error(event.message || 'Mods Worker failed'))
  worker.onmessageerror = () => fail(new Error('Mods Worker message could not be decoded'))
  // Bun's Web Worker exit event is named close (node:worker_threads calls it exit).
  worker.addEventListener('close', () => fail(new Error('Mods Worker exited'), true, faultFor('exit')))

  async function invoke(environment: number, handle: number, args: unknown[], next?: ModContinuation, drawing?: number, callbackDrawing?: number, streaming = false, callers?: readonly number[], operation?: string, takesSignal = false, callAbortSignal?: AbortSignal) {
    const state = stateFor(environment)
    const id = ++nextRequest
    contexts.set(id, AsyncLocalStorage.snapshot())
    invocationErrors.set(id, new Map())
    let call: number | undefined, to: number | undefined
    let unsubscribeTrace: (() => void) | undefined
    let overrun: ReturnType<typeof setTimeout> | undefined
    let retained = false
    const notifyCustomSignalAbort = (reason?: unknown) => {
      if (!takesSignal || dead || !environments.has(environment)) return
      const message = typeof reason === 'string' ? reason : errorMessage(reason, 'Module invocation aborted')
      const name = reason instanceof Error ? reason.name : 'AbortError'
      try { worker.postMessage({ type: 'abort', environment, invocation: id, reason: { name, message } } satisfies ModWorkerRequest) } catch { /* worker closed */ }
    }
    const servingTimeout = callers === undefined ? undefined : setTimeout(() => {
      servedCalls.delete(id)
      if (operation === undefined) return
      const timeoutError = new Error(`$.${operation}: ${state.declaration.name} did not answer within 10000ms`)
      notifyCustomSignalAbort(timeoutError)
      const pending = requests.get(id)
      if (!pending) return
      // Settle the host's public call only: the guest may finish and reply later.
      requests.delete(id)
      changed()
      if (requests.size === 0) stopHeartbeat()
      pending.reject(timeoutError)
    }, 10000)
    servingTimeout?.unref?.()
    if (callers !== undefined) servedCalls.set(id, { callee: environment, callers })
    const streamAbort = new AbortController()
    const pulls = new Set<number>()
    const unloaded = () => streamAbort.abort(new Error('Module environment unloaded'))
    const onCallAbort = () => {
      if (takesSignal) notifyCustomSignalAbort(callAbortSignal?.reason)
      else if (streaming) cancel()
      if (takesSignal && streaming && retained) {
        overrun ??= setTimeout(() => {
          const error = new Error('Mods Worker did not settle an aborted invocation')
          for (const pull of pulls) {
            const pending = requests.get(pull)
            if (!pending) continue
            rememberSettlement(pull, pending)
            requests.delete(pull)
            pending.reject(error)
          }
          pulls.clear()
          if (requests.size === 0) stopHeartbeat()
          cleanup()
        }, 5000)
        overrun.unref?.()
      }
    }
    const cleanup = () => {
      retained = false
      clearTimeout(servingTimeout)
      servedCalls.delete(id)
      changed()
      unsubscribeTrace?.()
      frames.delete(id)
      contexts.delete(id)
      invocationErrors.delete(id)
      state.cleanups.delete(unloaded)
      next?.signal.removeEventListener('abort', cancel)
      callAbortSignal?.removeEventListener('abort', onCallAbort)
      if (overrun) clearTimeout(overrun)
      releaseHostStreams(environment, id)
      if (call !== undefined) functions.delete(call)
      if (to !== undefined) functions.delete(to)
    }
    const cancel = () => {
      if (dead || !environments.has(environment)) return
      const activeSignal = next?.signal ?? callAbortSignal
      worker.postMessage({ type: 'abort', environment, invocation: id, ...(streaming && next && canSettleModStreamAfterAbort(next) ? {cooperative:true as const} : {}), ...(activeSignal ? {reason:{name:next && ['turn.step','process.spawn','model.complete','model.classify','model.fork','ui.render'].includes(next.event) ? 'HooksError' : 'AbortError',message:typeof activeSignal.reason === 'string' ? activeSignal.reason : errorMessage(activeSignal.reason, 'Module invocation aborted')}} : {}) } satisfies ModWorkerRequest)
      if (streaming && retained) {
        // The opening RPC is already settled; the watchdog must cover the
        // retained stream's pulls as well, including a guest-only pending wait.
        // Like official, abandon only this invocation; a wedged Worker is the heartbeat's call.
        overrun ??= setTimeout(() => {
          logForDebugging(`[Mods:turn.step] abort overrun plugin=${state.declaration.name} invocation=${id}`)
          const error = new Error('Mods Worker did not settle an aborted invocation')
          for (const pull of pulls) {
            const pending = requests.get(pull)
            if (!pending) continue
            rememberSettlement(pull, pending)
            requests.delete(pull)
            pending.reject(error)
          }
          pulls.clear()
          if (requests.size === 0) stopHeartbeat()
          cleanup()
        }, 5000)
        overrun.unref?.()
      }
      overrun ??= setTimeout(() => {
        const pending = requests.get(id)
        if (!pending) return
        rememberSettlement(id, pending)
        requests.delete(id)
        pending.reject(new Error('Mods Worker did not settle an aborted invocation'))
        changed()
        if (requests.size === 0) stopHeartbeat()
      }, 5000)
      overrun.unref?.()
      if (streaming && (!next || !canSettleModStreamAfterAbort(next)))
        streamAbort.abort(activeSignal?.reason ?? new Error('Module invocation aborted'))
    }
    try {
      const argsWire = args.map((value, index) => {
        if (!next || index !== 0 || !value || typeof value !== 'object') return encode(environment, value)
        let wire = state.engines.get(value)
        if (!wire) {
          wire = { type: 'engine', id: ++nextEngine, value: encode(environment, value) }
          state.engines.set(value, wire)
        }
        return wire
      })
      if (next) {
        if (!state.declaration.events.some(pattern => matchesModEventPattern(pattern, next.event))) throw new Error('Invocation event is absent from scan')
        frames.set(id, { environment, next })
        const live = () => { if (!frames.has(id)) throw new Error('Module invocation already settled') }
        call = hostHandle(environment, (input: unknown) => { live(); return next(input as ModInput) }, id)
        to = hostHandle(environment, (input: unknown, tier: unknown) => {
          live()
          if (!['prepend', 'user', 'append', 'builtin', 'core'].includes(tier as string) || !state.declaration.nextTiers.includes(tier as Parameters<ModNext['to']>[1])) {
            // Official 2.1.329 wording; a helper's next.to is not read by the scan, so it lands here.
            throw Object.assign(new Error(`${state.declaration.name}: next.to(${JSON.stringify(tier)}) refused: its hooks module does not spell next.to:${String(tier)} in a literal the scan reads (host rule)`), {name:'HooksError'})
          }
          return next.to(input as ModInput, tier as Parameters<ModNext['to']>[1])
        }, id)
        if (streaming || next.event === 'turn.step' || next.event === 'process.spawn') {
          createModStreamBridge(functions.get(call)!.call)
          createModStreamBridge(functions.get(to)!.call)
        }
      }
      const message: WithoutId<Extract<ModWorkerRequest, { type: 'invoke' }>> = {
        type: 'invoke', environment, handle, args: argsWire, drawing, callbackDrawing, stream: streaming,
        ...(takesSignal ? { callSignal: true as const } : {}),
        ...(callers === undefined ? {} : { callers: [...callers] }),
        ...(next && call !== undefined && to !== undefined ? {
          next: { call, to, event: next.event, origin: encode(environment, next.origin), trace: encode(environment, next.trace), budget: getModBudgetClock(next), ...(next.error ? { error: encode(environment, next.error), called: next.called } : {}) },
        } : {}),
      }
      next?.signal.addEventListener('abort', cancel, { once: true })
      callAbortSignal?.addEventListener('abort', onCallAbort, { once: true })
      const pending = request(message, id)
      if (next) unsubscribeTrace = subscribeModTrace(next, () => {
        if (dead || !environments.has(environment) || !frames.has(id)) return
        try {
          worker.postMessage({ type: 'trace', environment, invocation: id, trace: encode(environment, next.trace) } satisfies ModWorkerRequest)
        } catch (error) { report(error, environment) }
      })
      if (next?.signal.aborted) cancel()
      if (callAbortSignal?.aborted) onCallAbort()
      const result = await pending
      if (streaming) {
        if (result.value?.type !== 'stream' || result.value.invocation !== id) throw new Error('Module did not return a stream')
        retained = true
        state.cleanups.add(unloaded)
        let pendingPull: Promise<Result> | undefined
        return createModHookStream(async (method, value) => {
          let pull: number | undefined
          try {
            stateFor(environment)
            if (method === 'return' && takesSignal) notifyCustomSignalAbort(value instanceof Error ? value : 'Module stream closed before completion')
            const interrupted = method === 'return' ? pendingPull : undefined
            if (interrupted) {
              worker.postMessage({ type: 'abort', environment, invocation: id } satisfies ModWorkerRequest)
              // An interrupted pull may settle and remove the Worker stream.
              // Observe its finally before sending a return to a live iterator.
              try {
                const response = await interrupted
                if ((decode(environment, response.value!) as IteratorResult<unknown, unknown>).done) {
                  cleanup()
                  return { done: true, value }
                }
              } catch (error) {
                if (error !== streamAbort.signal.reason && !streamAbortErrors.has(error as Error)) throw error
                cleanup()
                return { done: true, value }
              }
            }
            pull = ++nextRequest
            pulls.add(pull)
            const responsePromise = request({ type:'stream-pull', environment, invocation:id, method,
              value:encode(environment, value instanceof Error ? {message:value.message, name:value.name} : value) }, pull)
            if (method !== 'return') pendingPull = responsePromise
            const response = await responsePromise
            const item = decode(environment, response.value!) as IteratorResult<unknown, unknown>
            if (item.done) cleanup()
            return item
          } catch (error) { cleanup(); throw error }
          finally {
            if (pull !== undefined) pulls.delete(pull)
            if (method !== 'return') pendingPull = undefined
          }
        }, streamAbort.signal)
      }
      return result.value ? decode(environment, result.value) : undefined
    } finally { if (!retained) cleanup() }
  }

  function invokeStream(environment: number, handle: number, args: unknown[], next: ModStreamNext): ModHookStream {
    const opened = invoke(environment, handle, args, next, undefined, undefined, true) as Promise<ModHookStream>
    let cachedResult: Promise<unknown> | undefined
    return {
      next: value => opened.then(stream => stream.next(value)),
      return: value => opened.then(stream => stream.return(value)),
      throw: error => opened.then(stream => stream.throw(error)),
      get result() { return cachedResult ??= opened.then(stream => stream.result) },
      [Symbol.asyncIterator]() { return this },
    } as ModHookStream
  }

  function invokeCustomStream(environment: number, handle: number, args: unknown[], callers?: readonly number[], operation?: string, takesSignal = false, callAbortSignal?: AbortSignal): ModHookStream {
    const opened = invoke(environment, handle, args, undefined, undefined, undefined, true, callers, operation, takesSignal, callAbortSignal) as Promise<ModHookStream>
    let cachedResult: Promise<unknown> | undefined
    return {
      next: value => opened.then(stream => stream.next(value)),
      return: value => opened.then(stream => stream.return(value)),
      throw: error => opened.then(stream => stream.throw(error)),
      get result() { return cachedResult ??= opened.then(stream => stream.result) },
      [Symbol.asyncIterator]() { return this },
    } as ModHookStream
  }

  function unload(environment: number): Promise<void> {
    const existing = unloading.get(environment)
    if (existing) return existing
    if (!environments.has(environment)) return Promise.resolve()
    let resolve!: () => void
    let reject!: (error: unknown) => void
    const pending = new Promise<void>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    unloading.set(environment, pending)
    const errors: unknown[] = []
    try { revoke(environment) } catch (error) { errors.push(error) }
    // Capabilities are revoked locally; guest teardown must not block retirement.
    try { if (!dead) worker.postMessage({ type: 'unload', environment, id: ++nextRequest } satisfies ModWorkerRequest) }
    catch (error) { errors.push(error) }
    unloading.delete(environment)
    if (errors.length === 1) reject(errors[0])
    else if (errors.length > 1) reject(new AggregateError(errors, 'Module unload failed'))
    else resolve()
    return pending
  }

  let uiPublication = 0

  function encodeUiTable(
    consumer: number,
    publication: number,
    value: unknown,
    seen = new Set<object>(),
  ): ModWireValue {
    if (value === undefined) return { type: 'undefined' }
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite module value')
      return { type: 'value', value: value as null | string | boolean | number }
    }
    if ((typeof value !== 'object' && typeof value !== 'function') || isProxy(value)) throw new Error('Unsupported module value (proxies are not allowed)')
    if (typeof value === 'function') {
      const remote = remoteFunctions.get(value)
      if (!remote) throw new Error('UI tables may only contain module constructors')
      const provider = [...environments].find(([, owner]) => owner === remote.owner)?.[0]
      if (provider === undefined) throw new Error('Function belongs to an unloaded module environment')
      return { type: 'ui-function', publication, consumer, provider, id: remote.id }
    }
    if (seen.has(value) || seen.size > 100) throw new Error('Unsupported module value')
    const uiCore = uiCoreTables.get(value)
    if (uiCore) return { type: 'ui-core', ...uiCore }
    seen.add(value)
    const read = (key: string) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !('value' in descriptor)) throw new Error('Host accessors cannot cross the module boundary')
      if (key === 'then' && typeof descriptor.value === 'function') throw new Error('Host thenable values are unsupported')
      return encodeUiTable(consumer, publication, descriptor.value, seen)
    }
    const result: ModWireValue = Array.isArray(value)
      ? { type: 'array', values: Array.from({ length: value.length }, (_, index) => Object.hasOwn(value, index) ? read(String(index)) : { type: 'undefined' }) }
      : { type: 'object', entries: Object.keys(value).map(key => [key, read(key)]) }
    seen.delete(value)
    return result
  }

  return {
    settle,
    async prepareUiTables(
      tables: ReadonlyMap<ModEnvironment, ReadonlyMap<string, object>>,
      stagedEnvironments: readonly ModEnvironment[],
    ): Promise<() => Promise<void>> {
      const publication = ++uiPublication
      const consumers = [...tables].map(([environment, values]) => {
        stateFor(environment.id)
        return {
          environment: environment.id,
          tables: [...values].map(([key, table]) => [key, encodeUiTable(environment.id, publication, table)] as [string, ModWireValue]),
        }
      })
      const staged = stagedEnvironments.map(environment => {
        stateFor(environment.id)
        return environment.id
      })
      await request({ type: 'ui-tables', environment: 0, publication, publish: false, staged, consumers })
      return async () => {
        await request({ type: 'ui-tables', environment: 0, publication, publish: true, staged, consumers: [] })
      }
    },
    async load(declaration: ModDeclaration): Promise<ModEnvironment> {
      if (dead || disposal) throw dead ?? new Error('Mods Worker disposed')
      const id = ++nextEnvironment
      const state: EnvironmentState = { declaration: structuredClone(declaration), registrations: [], clients: new Map(), retiringClients: new Map(), handles: new WeakMap(), remote: new Map(), clocks: new WeakMap(), clockValues: new Map(), engines: new WeakMap(), cleanups: new Set() }
      environments.set(id, state)
      const timeout = setTimeout(() => fail(new Error('Mods Worker module registration timed out')), 10000)
      timeout.unref?.()
      try {
        const result = await request({ type: 'load', environment: id, declaration })
        const registrations = (result.registrations ?? []).map(registration => ({
          ...registration,
          matcher: registration.matcher === undefined ? undefined : normalizeModMatcher(decode(id, registration.matcher)) as ModRegistration['matcher'],
        }))
        for (const registration of registrations) {
          if (!declaration.events.includes(registration.event)) throw new Error('Actual module registration is absent from scan')
        }
        state.registrations.push(...registrations)
        let disposal: Promise<void> | undefined
        return {
          id, registrations: state.registrations,
          get onRegistrationChange() { return state.onRegistrationChange },
          set onRegistrationChange(listener) { state.onRegistrationChange = listener },
          client: (input, onFault) => client(id, input, onFault),
          invoke: (handle, args, next, drawing) => invoke(id, handle, args, next, drawing),
          invokeStream: (handle, args, next) => invokeStream(id, handle, args, next),
          invokeDrawing: (drawing, handle, args) => invoke(id, handle, args, undefined, undefined, drawing),
          releaseDrawing: async drawing => { if (environments.has(id)) await request({ type: 'release-drawing', environment: id, drawing }) },
          setUiAccess: async allowed => { await request({ type: 'ui-access', environment: id, allowed }) },
          dispose: () => disposal ??= unload(id),
        }
      } catch (error) {
        try { await unload(id) } catch (failure) { report(failure, id) }
        throw error
      } finally { clearTimeout(timeout) }
    },
    dispose(): Promise<void> {
      disposal ??= Promise.resolve().then(async () => {
        const errors: unknown[] = []
        try {
          const results = await Promise.allSettled(new Set([...environments.keys()].map(unload).concat([...unloading.values()])))
          for (const result of results) if (result.status === 'rejected') errors.push(result.reason)
        } finally {
          try { fail(new Error('Mods Worker disposed'), false) } catch (error) { errors.push(error) }
        }
        if (errors.length === 1) throw errors[0]
        if (errors.length > 1) throw new AggregateError(errors, 'Mods Worker disposal failed')
      })
      return disposal
    },
  }
}
