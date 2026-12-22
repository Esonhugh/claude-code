import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { ActivityManager } from './activityManager.js'

describe('ActivityManager CLI heartbeat & OS sleep gap exclusion (2.1.345)', () => {
  beforeEach(() => {
    ActivityManager.resetInstance()
  })

  afterEach(() => {
    ActivityManager.resetInstance()
  })

  test('credits normal periodic heartbeat ticks and clamps a simulated 1-hour OS sleep gap', async () => {
    let nowMs = 1_000_000
    const recorded: Array<{ seconds: number; attrs: { type: string } }> = []
    const fakeCounter = {
      add(value: number, attrs: { type: string }) {
        recorded.push({ seconds: value, attrs })
      },
    }

    // Use a fast 25ms heartbeat with a 200ms sleep threshold so real timer ticks fire quickly,
    // while advancing `nowMs` deterministically simulates wall-clock jumps across OS suspend.
    const manager = ActivityManager.createInstance({
      getNow: () => nowMs,
      getActiveTimeCounter: () => fakeCounter as never,
      heartbeatIntervalMs: 25,
      sleepGapThresholdMs: 200,
    })

    manager.startCLIActivity('api_call_1')

    // Tick 1: normal 25ms active CLI interval
    nowMs += 25
    await new Promise(resolve => setTimeout(resolve, 40))

    // Simulate 1-hour OS laptop sleep (3,600,000 ms jump while timers were suspended)
    nowMs += 3_600_000
    await new Promise(resolve => setTimeout(resolve, 40))

    // Normal final 50ms tail before CLI operation completes
    nowMs += 50
    manager.endCLIActivity('api_call_1')

    const totalCliSeconds = recorded
      .filter(r => r.attrs.type === 'cli')
      .reduce((sum, r) => sum + r.seconds, 0)

    // Total credited CLI time must exclude the 3600s sleep gap (clamped to a single 0.025s tick):
    // 0.025s (normal tick) + 0.025s (clamped 1h sleep gap) + 0.050s (tail) = 0.1s (well under 1s!)
    expect(recorded.length).toBeGreaterThanOrEqual(2)
    expect(totalCliSeconds).toBeGreaterThanOrEqual(0.075)
    expect(totalCliSeconds).toBeLessThan(0.5)
    expect(manager.getActivityStates().isCLIActive).toBe(false)
  })

  test('clamps >15s OS sleep gap in endCLIActivity even before a post-wake timer callback runs', () => {
    let nowMs = 500_000
    const recorded: number[] = []
    const manager = ActivityManager.createInstance({
      getNow: () => nowMs,
      getActiveTimeCounter: () =>
        ({
          add(value: number) {
            recorded.push(value)
          },
        }) as never,
      heartbeatIntervalMs: 1_000,
      sleepGapThresholdMs: 15_000,
    })

    manager.startCLIActivity('tool_exec')
    // Machine sleeps for 2 hours (7,200,000 ms) and operation immediately aborts/ends on wake
    nowMs += 7_200_000
    manager.endCLIActivity('tool_exec')

    // Clamped to 1 heartbeat interval (1.0s), never 7200s
    expect(recorded).toEqual([1])
  })

  test('unref()s the CLI heartbeat timer, deduplicates overlapping operations, and stays a passive no-op when OTEL is disabled', () => {
    let unrefCalled = false
    const realSetInterval = globalThis.setInterval
    const intervalSpy = spyOn(globalThis, 'setInterval').mockImplementation(((
      fn: (...args: unknown[]) => void,
      ms?: number,
    ) => {
      const handle = realSetInterval(fn, ms) as unknown as {
        unref?: () => unknown
      }
      const origUnref = handle.unref?.bind(handle)
      handle.unref = () => {
        unrefCalled = true
        return origUnref ? origUnref() : handle
      }
      return handle as unknown as ReturnType<typeof setInterval>
    }) as typeof setInterval)

    try {
      let nowMs = 10_000
      // OTEL disabled -> getActiveTimeCounter returns null
      const manager = ActivityManager.createInstance({
        getNow: () => nowMs,
        getActiveTimeCounter: () => null,
        heartbeatIntervalMs: 1_000,
        sleepGapThresholdMs: 15_000,
      })

      manager.startCLIActivity('op_a')
      manager.startCLIActivity('op_b')
      expect(unrefCalled).toBe(true)
      expect(intervalSpy).toHaveBeenCalledTimes(1)

      nowMs += 2_000
      manager.endCLIActivity('op_a')
      expect(manager.getActivityStates().isCLIActive).toBe(true)

      nowMs += 1_000
      manager.endCLIActivity('op_b')
      expect(manager.getActivityStates().isCLIActive).toBe(false)
    } finally {
      intervalSpy.mockRestore()
    }
  })
})
