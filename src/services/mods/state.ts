import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual } from 'node:util'
import type { ModStateReference } from './types.js'

export type ModStateGetResult = { value: unknown; version: number }
export type ModStateSetInput = ModStateReference & {
  value: unknown
  ifVersion?: number
  previous?: unknown
  lasts?: 'transcript'
}
export type ModStateSetResult = { isSet: boolean; version: number }
export type ModKeptStateEntry = Readonly<{
  plugin: string
  key: string
  id?: string
  value: unknown
}>
export type ModEngineStateKey = 'mode' | 'rules' | 'servers' | 'plugins' | 'focus' | 'cellPixels'

type Entry = { value: unknown; version: number }
type Scope = {
  generation: number
  values: Map<string, Entry>
  render?: { instance: string; reads: Map<string, number> }
}

const maxJsonCharacters = 4_194_304
const maxTranscriptValueCharacters = 100_000
const maxTranscriptPluginValues = 256
const maxTranscriptPluginCharacters = 400_000
const referenceKeys = new Set(['plugin', 'key', 'id'])
const setKeys = new Set(['plugin', 'key', 'id', 'value', 'ifVersion', 'previous', 'lasts'])

function referenceProblem(value: unknown, allowed: ReadonlySet<string>): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return 'state reference must be an object { plugin, key, id? }'
  const ref = value as Record<string, unknown>
  if (typeof ref.plugin !== 'string' || !ref.plugin || typeof ref.key !== 'string' || !ref.key ||
      ref.id !== undefined && typeof ref.id !== 'string')
    return 'state reference must have non-empty string plugin and key, and optional string id'
  if ([ref.plugin, ref.key, ref.id].some(part => typeof part === 'string' && part.includes('\0')))
    return 'state reference plugin, key, and id must not contain NUL'
  const extra = Object.keys(ref).find(key => !allowed.has(key))
  return extra === undefined ? undefined : `state input has unexpected field ${extra}`
}

function validateReference(value: unknown, allowed = referenceKeys): asserts value is ModStateReference {
  const problem = referenceProblem(value, allowed)
  if (problem) throw new TypeError(problem)
}

function keyOf(ref: ModStateReference): string {
  return ref.id === undefined
    ? `${ref.plugin}\0${ref.key}`
    : `${ref.plugin}\0${ref.key}\0${ref.id}`
}

function serializeModStateValue(value: unknown): { normalized: unknown; length: number } {
  let text: string | undefined
  try { text = JSON.stringify(value) }
  catch (error) {
    throw new TypeError(`state.set value is not JSON data (${error instanceof Error ? error.message : String(error)})`)
  }
  if (text === undefined) throw new TypeError('state.set value is not JSON data')
  if (text.length > maxJsonCharacters)
    throw new RangeError(`state.set value is ${text.length} characters, over the ${maxJsonCharacters} limit`)
  return { normalized: deepFreeze(JSON.parse(text)), length: text.length }
}

export function normalizeModStateValue(value: unknown): unknown {
  return serializeModStateValue(value).normalized
}

function deepFreeze(value: unknown, seen = new WeakSet<object>()): unknown {
  if (!value || typeof value !== 'object' || seen.has(value)) return value
  seen.add(value)
  for (const child of Object.values(value)) deepFreeze(child, seen)
  return Object.freeze(value)
}

export function createModState({
  onStale = () => {},
}: {
  onStale?: (instances: readonly string[]) => void
} = {}) {
  let values = new Map<string, Entry>()
  const kept = new Map<string, { entry: ModKeptStateEntry; chars: number }>()
  let keptDirty = false
  let versionFloor = 0
  let generation = 0
  const scopes = new AsyncLocalStorage<Scope>()
  const renderGenerations = new Map<string, object>()
  const readsByInstance = new Map<string, Set<string>>()
  const instancesByKey = new Map<string, Set<string>>()

  function notifyWrite(key: string): void {
    const instances = instancesByKey.get(key)
    if (instances?.size) onStale(Object.freeze([...instances]))
  }

  function forgetRender(instance: string): void {
    renderGenerations.delete(instance)
    const reads = readsByInstance.get(instance)
    if (!reads) return
    readsByInstance.delete(instance)
    for (const key of reads) {
      const instances = instancesByKey.get(key)
      instances?.delete(instance)
      if (instances?.size === 0) instancesByKey.delete(key)
    }
  }

  function commitRender(instance: string, reads: ReadonlyMap<string, number>): void {
    forgetRender(instance)
    if (reads.size === 0) return
    const keys = new Set(reads.keys())
    readsByInstance.set(instance, keys)
    let stale = false
    for (const [key, version] of reads) {
      const instances = instancesByKey.get(key) ?? new Set<string>()
      instances.add(instance)
      instancesByKey.set(key, instances)
      stale ||= (values.get(key)?.version ?? 0) !== version
    }
    if (stale) onStale(Object.freeze([instance]))
  }

  function updateKept(input: ModStateReference, storageKey: string, normalized: unknown, length: number, lasts: 'transcript' | undefined): void {
    if (lasts === 'transcript') {
      if (length > maxTranscriptValueCharacters)
        throw new RangeError(`state.set transcript value is ${length} characters, over the ${maxTranscriptValueCharacters} limit`)
      let pluginCount = 0
      let pluginChars = 0
      for (const [k, item] of kept) {
        if (item.entry.plugin !== input.plugin || k === storageKey) continue
        pluginCount += 1
        pluginChars += item.chars
      }
      if (pluginCount + 1 > maxTranscriptPluginValues)
        throw new RangeError(`state.set transcript values for ${input.plugin} exceed the ${maxTranscriptPluginValues} limit`)
      if (pluginChars + length > maxTranscriptPluginCharacters)
        throw new RangeError(`state.set transcript size for ${input.plugin} would be ${pluginChars + length} characters, over the ${maxTranscriptPluginCharacters} limit`)
      const nextEntry: ModKeptStateEntry = Object.freeze({
        plugin: input.plugin,
        key: input.key,
        ...(input.id === undefined ? {} : { id: input.id }),
        value: normalized,
      })
      const existing = kept.get(storageKey)
      if (!existing || !isDeepStrictEqual(existing.entry.value, normalized)) keptDirty = true
      kept.set(storageKey, { entry: nextEntry, chars: length })
    } else if (kept.delete(storageKey)) {
      keptDirty = true
    }
  }

  return {
    async get(ref: ModStateReference): Promise<ModStateGetResult> {
      validateReference(ref)
      const key = keyOf(ref)
      const scope = scopes.getStore()
      const entry = (scope?.values ?? values).get(key)
      const version = entry?.version ?? 0
      if (scope?.render && !scope.render.reads.has(key)) scope.render.reads.set(key, version)
      return Object.freeze({ value: entry?.value, version })
    },

    async set(owner: string, input: ModStateSetInput): Promise<ModStateSetResult> {
      validateReference(input, setKeys)
      if (input.plugin !== owner)
        throw new Error(`state.set denied: ${input.plugin} owns that value and only its owner writes it`)
      if (input.ifVersion !== undefined && (!Number.isSafeInteger(input.ifVersion) || input.ifVersion < 0))
        throw new TypeError('state.set ifVersion must be a non-negative safe integer')
      if (input.lasts !== undefined && input.lasts !== 'transcript')
        throw new TypeError('state.set lasts must be "transcript"')
      const scope = scopes.getStore()
      if (scope?.render)
        throw new Error('state.set denied: ui.render is pure and cannot write state')
      if (scope && scope.generation !== generation)
        throw new Error('state.set denied: session state was reset during this dispatch')
      const { normalized, length } = serializeModStateValue(input.value)
      const key = keyOf(input)
      const entry = values.get(key)
      const current = entry?.version ?? 0
      if (input.ifVersion !== undefined && input.ifVersion !== current) {
        if (scope) {
          scope.values = new Map(scope.values)
          if (entry) scope.values.set(key, entry)
          else scope.values.delete(key)
        }
        return Object.freeze({ isSet: false, version: current })
      }
      updateKept(input, key, normalized, length, input.lasts)
      const version = Math.max(current, versionFloor) + 1
      values = new Map(values).set(key, { value: normalized, version })
      if (scope) scope.values = new Map(scope.values).set(key, { value: normalized, version })
      notifyWrite(key)
      return Object.freeze({ isSet: true, version })
    },

    /** Engine-owned write for `EngineState` (`plugin: "engine"`), where `undefined` is allowed and oversized values coerce to `undefined`. */
    setEngine(
      keyName: ModEngineStateKey,
      value: unknown,
    ): { changed: boolean; version: number; value: unknown; previous: unknown } {
      const ref: ModStateReference = { plugin: 'engine', key: keyName }
      const key = keyOf(ref)
      const entry = values.get(key)
      const previousValue = entry?.value
      let normalized: unknown = undefined
      if (value !== undefined) {
        try {
          normalized = serializeModStateValue(value).normalized
        } catch (error) {
          if (error instanceof RangeError && ['rules', 'servers', 'plugins'].includes(keyName)) normalized = undefined
          else throw error
        }
      }
      if (entry && isDeepStrictEqual(entry.value, normalized))
        return { changed: false, version: entry.version, value: normalized, previous: previousValue }
      if (!entry && normalized === undefined)
        return { changed: false, version: 0, value: undefined, previous: undefined }
      const version = Math.max(entry?.version ?? 0, versionFloor) + 1
      values = new Map(values).set(key, { value: normalized, version })
      const scope = scopes.getStore()
      if (scope) scope.values = new Map(scope.values).set(key, { value: normalized, version })
      notifyWrite(key)
      return { changed: true, version, value: normalized, previous: previousValue }
    },

    /** Engine-raised rehydration of a transcript-kept value; skipped if the plugin wrote meanwhile. */
    restoreKeptEntry(
      input: ModStateSetInput,
      baselineVersion: number,
    ): ModStateSetResult {
      validateReference(input, setKeys)
      const key = keyOf(input)
      const entry = values.get(key)
      const current = entry?.version ?? 0
      if (current !== baselineVersion) return Object.freeze({ isSet: false, version: current })
      const { normalized, length } = serializeModStateValue(input.value)
      if (input.lasts === 'transcript') {
        const wasDirty = keptDirty
        updateKept(input, key, normalized, length, 'transcript')
        keptDirty = wasDirty
      } else {
        kept.delete(key)
      }
      const version = Math.max(current, versionFloor) + 1
      values = new Map(values).set(key, { value: normalized, version })
      const scope = scopes.getStore()
      if (scope) scope.values = new Map(scope.values).set(key, { value: normalized, version })
      notifyWrite(key)
      return Object.freeze({ isSet: true, version })
    },

    keptEntries(): ModKeptStateEntry[] {
      return [...kept.values()].map(item => structuredClone(item.entry))
    },

    flushKept(): ModKeptStateEntry[] | undefined {
      if (!keptDirty) return undefined
      keptDirty = false
      return [...kept.values()].map(item => structuredClone(item.entry))
    },

    dispatch<T>(callback: () => T): T {
      return scopes.getStore() ? callback() : scopes.run({ generation, values }, callback)
    },

    /** Host work below a hook (a tool, a subagent) reads live state, not that hook's snapshot. */
    outside<T>(callback: () => T): T {
      return scopes.exit(callback)
    },

    async render<T>(instance: string, callback: () => T | Promise<T>): Promise<T> {
      const render = { instance, reads: new Map<string, number>() }
      renderGenerations.set(instance, render)
      try { return await scopes.run({ generation, values, render }, callback) }
      finally {
        if (renderGenerations.get(instance) === render) commitRender(instance, render.reads)
      }
    },

    forgetRender,

    previous(input: ModStateReference): unknown {
      validateReference(input)
      return values.get(keyOf(input))?.value
    },

    currentVersion(input: ModStateReference): number {
      validateReference(input)
      return values.get(keyOf(input))?.version ?? 0
    },

    reset(): void {
      generation++
      for (const entry of values.values()) versionFloor = Math.max(versionFloor, entry.version)
      values = new Map()
      kept.clear()
      keptDirty = false
      const stale = [...readsByInstance.keys()]
      renderGenerations.clear()
      readsByInstance.clear()
      instancesByKey.clear()
      if (stale.length) onStale(Object.freeze(stale))
    },
  }
}

export type ModState = ReturnType<typeof createModState>
