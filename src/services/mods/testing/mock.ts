import type { ModInput, ModNext } from '../types.js'

export type MockHandler = (
  $: unknown,
  event: ModInput,
  next: Pick<ModNext, 'signal' | 'origin'>,
) => unknown
export type MockOn = (event: string, handler: MockHandler) => unknown
export type MockClockOptions = { now?: number }
export type MockClock = {
  now(): number
  advance(ms: number): Promise<void>
  set(ms: number): Promise<void>
  settle(): Promise<void>
  sleep(ms: number): Promise<void>
}
export type MockSession = { appended(): readonly ModInput[] }
export type Mock = {
  env(on: MockOn, variables: Readonly<Record<string, string>>): void
  store(on: MockOn, entries?: Readonly<Record<string, unknown>>): void
  clock(on: MockOn, options?: MockClockOptions): MockClock
  session(on: MockOn): MockSession
}

type Wait = { due: number; finish(error?: unknown): void }

export function createMock(options: { settle?: () => Promise<void> } = {}): Mock {
  return {
    env(on, variables) {
      const values = new Map(Object.entries(variables))
      on('env.get', (_$, e) => ({ value: values.get(e.name as string) }))
    },
    session(on) {
      const rows: ModInput[] = []
      // The kit's session stores the row as it arrives: the bottom of the chain.
      on('session.append', (_$, e) => {
        rows.push(structuredClone(e))
        return { message: e.message, uuid: e.uuid }
      })
      return { appended: () => structuredClone(rows) }
    },
    store(on, entries = {}) {
      const initial = Object.entries(entries)
      type Entry = { value: unknown; version: number }
      const stores = new Map<string, { nextVersion: number; values: Map<string, Entry> }>()
      const store = (next: Pick<ModNext, 'origin'>) => {
        const name = next.origin.plugin
        let state = stores.get(name)
        if (!state) {
          let nextVersion = 0
          const values = new Map<string, Entry>()
          for (const [key, value] of initial) values.set(key, { value: structuredClone(value), version: ++nextVersion })
          state = { nextVersion, values }
          stores.set(name, state)
        }
        return state
      }
      on('store.get', (_$, e, next) => {
        const entry = store(next).values.get(e.key as string)
        const value = entry ? structuredClone(entry.value) : undefined
        return e.isVersioned === true
          ? { value, version: entry?.version ?? 0 }
          : { value }
      })
      on('store.set', (_$, e, next) => {
        const state = store(next)
        const key = e.key as string
        const current = state.values.get(key)
        const currentVersion = current?.version ?? 0
        if (e.ifVersion !== undefined) {
          if (e.ifVersion !== currentVersion) return { value: { isSet: false, version: currentVersion } }
          const version = ++state.nextVersion
          state.values.set(key, { value: structuredClone(e.value), version })
          return { value: { isSet: true, version } }
        }
        state.values.set(key, { value: structuredClone(e.value), version: ++state.nextVersion })
        return { value: undefined }
      })
      on('store.delete', (_$, e, next) => {
        const state = store(next)
        const key = e.key as string
        const current = state.values.get(key)
        const currentVersion = current?.version ?? 0
        if (e.ifVersion !== undefined) {
          if (currentVersion === 0 || e.ifVersion !== currentVersion) {
            return { value: { isDeleted: false, version: currentVersion } }
          }
          state.values.delete(key)
          return { value: { isDeleted: true, version: 0 } }
        }
        state.values.delete(key)
        return { value: undefined }
      })
      on('store.keys', (_$, _e, next) => ({ value: [...store(next).values.keys()] }))
    },
    clock(on, clockOptions = {}) {
      let now = clockOptions.now ?? 0
      if (!Number.isFinite(now)) throw new Error('Invalid clock time')
      const waits = new Set<Wait>()
      let revision = 0
      let movement = Promise.resolve()

      async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
        if (!Number.isFinite(ms) || ms < 0 || !Number.isFinite(now + ms))
          throw new Error('Invalid clock duration')
        signal?.throwIfAborted()
        await new Promise<void>((resolve, reject) => {
          const abort = () => wait.finish(signal?.reason)
          const wait: Wait = {
            due: now + ms,
            finish(error) {
              if (!waits.delete(wait)) return
              revision++
              signal?.removeEventListener('abort', abort)
              if (error !== undefined) reject(error)
              else resolve()
            },
          }
          waits.add(wait)
          revision++
          signal?.addEventListener('abort', abort, { once: true })
        })
      }

      async function drain() {
        // A turn drains arbitrary promise chains and pending Worker turns before reading waits.
        let previous: number
        do {
          previous = revision
          await new Promise<void>(resolve => setImmediate(resolve))
          await options.settle?.()
        } while (previous !== revision)
      }

      function move(value: number, absolute = false): Promise<void> {
        const result = movement.then(async () => {
          const target = absolute ? value : now + value
          if (!Number.isFinite(value) || !Number.isFinite(target) || target < now)
            throw new Error('Invalid clock movement')
          await drain()
          for (;;) {
            let earliest: Wait | undefined
            for (const wait of waits) {
              if (wait.due <= target && (!earliest || wait.due < earliest.due)) earliest = wait
            }
            if (!earliest) break
            now = earliest.due
            earliest.finish()
            await drain()
          }
          now = target
          await drain()
        })
        movement = result.catch(() => {})
        return result
      }

      on('clock.now', () => ({ value: now }))
      for (const event of ['clock.sleep', 'clock.after', 'clock.every']) {
        on(event, async (_$, e, next) => {
          if (typeof e.ms !== 'number' || (event === 'clock.every' && e.ms < 1))
            throw new Error('Invalid clock duration')
          await sleep(e.ms, next.signal)
          return { value: undefined }
        })
      }
      return {
        now: () => now,
        advance: ms => move(ms),
        set: ms => move(ms, true),
        settle: () => move(0),
        sleep: ms => sleep(ms),
      }
    },
  }
}

export const mock: Mock = createMock()
