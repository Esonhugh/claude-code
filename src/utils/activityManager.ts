import { getActiveTimeCounter as getActiveTimeCounterImpl } from '../bootstrap/state.js'

const DEFAULT_CLI_HEARTBEAT_INTERVAL_MS = 1_000
const DEFAULT_SLEEP_GAP_THRESHOLD_MS = 15_000

type ActivityManagerOptions = {
  getNow?: () => number
  getActiveTimeCounter?: typeof getActiveTimeCounterImpl
  heartbeatIntervalMs?: number
  sleepGapThresholdMs?: number
}

/**
 * ActivityManager handles generic activity tracking for both user and CLI operations.
 * It automatically deduplicates overlapping activities and provides separate metrics
 * for user vs CLI active time.
 */
export class ActivityManager {
  private activeOperations = new Set<string>()

  private lastUserActivityTime: number = 0 // Start with 0 to indicate no activity yet
  private lastCLIRecordedTime: number

  private isCLIActive: boolean = false
  private cliHeartbeatTimer: ReturnType<typeof setInterval> | null = null

  private readonly USER_ACTIVITY_TIMEOUT_MS = 5000 // 5 seconds
  private readonly heartbeatIntervalMs: number
  private readonly sleepGapThresholdMs: number

  private readonly getNow: () => number
  private readonly getActiveTimeCounter: typeof getActiveTimeCounterImpl

  private static instance: ActivityManager | null = null

  constructor(options?: ActivityManagerOptions) {
    this.getNow = options?.getNow ?? (() => Date.now())
    this.getActiveTimeCounter =
      options?.getActiveTimeCounter ?? getActiveTimeCounterImpl
    this.heartbeatIntervalMs =
      options?.heartbeatIntervalMs && options.heartbeatIntervalMs > 0
        ? options.heartbeatIntervalMs
        : DEFAULT_CLI_HEARTBEAT_INTERVAL_MS
    this.sleepGapThresholdMs =
      options?.sleepGapThresholdMs && options.sleepGapThresholdMs > 0
        ? options.sleepGapThresholdMs
        : DEFAULT_SLEEP_GAP_THRESHOLD_MS
    this.lastCLIRecordedTime = this.getNow()
  }

  static getInstance(): ActivityManager {
    if (!ActivityManager.instance) {
      ActivityManager.instance = new ActivityManager()
    }
    return ActivityManager.instance
  }

  /**
   * Reset the singleton instance (for testing purposes)
   */
  static resetInstance(): void {
    ActivityManager.instance?.stopCLIHeartbeat()
    ActivityManager.instance = null
  }

  /**
   * Create a new instance with custom options (for testing purposes)
   */
  static createInstance(options?: ActivityManagerOptions): ActivityManager {
    ActivityManager.instance?.stopCLIHeartbeat()
    ActivityManager.instance = new ActivityManager(options)
    return ActivityManager.instance
  }

  private startCLIHeartbeat(): void {
    this.stopCLIHeartbeat()
    const timer = setInterval(() => {
      if (!this.isCLIActive) {
        this.stopCLIHeartbeat()
        return
      }
      this.flushCLIDelta(this.getNow())
    }, this.heartbeatIntervalMs)
    timer.unref?.()
    this.cliHeartbeatTimer = timer
  }

  private stopCLIHeartbeat(): void {
    if (this.cliHeartbeatTimer !== null) {
      clearInterval(this.cliHeartbeatTimer)
      this.cliHeartbeatTimer = null
    }
  }

  /**
   * Flush elapsed CLI active time since `lastCLIRecordedTime`, clamping wall-clock
   * jumps larger than `sleepGapThresholdMs` (OS sleep/suspend while timers were paused)
   * down to a single `heartbeatIntervalMs` tick (official 2.1.345).
   */
  private flushCLIDelta(now: number): void {
    const deltaMs = now - this.lastCLIRecordedTime
    this.lastCLIRecordedTime = now
    if (deltaMs <= 0) {
      return
    }
    const activeTimeCounter = this.getActiveTimeCounter()
    if (!activeTimeCounter) {
      return
    }
    const creditedMs =
      deltaMs > this.sleepGapThresholdMs ? this.heartbeatIntervalMs : deltaMs
    activeTimeCounter.add(creditedMs / 1000, { type: 'cli' })
  }

  /**
   * Called when user interacts with the CLI (typing, commands, etc.)
   */
  recordUserActivity(): void {
    // Don't record user time if CLI is active (CLI takes precedence)
    if (!this.isCLIActive && this.lastUserActivityTime !== 0) {
      const now = this.getNow()
      const timeSinceLastActivity = (now - this.lastUserActivityTime) / 1000

      if (timeSinceLastActivity > 0) {
        const activeTimeCounter = this.getActiveTimeCounter()
        if (activeTimeCounter) {
          const timeoutSeconds = this.USER_ACTIVITY_TIMEOUT_MS / 1000

          // Only record time if within the timeout window
          if (timeSinceLastActivity < timeoutSeconds) {
            activeTimeCounter.add(timeSinceLastActivity, { type: 'user' })
          }
        }
      }
    }

    // Update the last user activity timestamp
    this.lastUserActivityTime = this.getNow()
  }

  /**
   * Starts tracking CLI activity (tool execution, AI response, etc.)
   */
  startCLIActivity(operationId: string): void {
    // If operation already exists, it likely means the previous one didn't clean up
    // properly (e.g., component crashed/unmounted without calling end). Force cleanup
    // to avoid overestimating time - better to underestimate than overestimate.
    if (this.activeOperations.has(operationId)) {
      this.endCLIActivity(operationId)
    }

    const wasEmpty = this.activeOperations.size === 0
    this.activeOperations.add(operationId)

    if (wasEmpty) {
      this.isCLIActive = true
      this.lastCLIRecordedTime = this.getNow()
      this.startCLIHeartbeat()
    }
  }

  /**
   * Stops tracking CLI activity
   */
  endCLIActivity(operationId: string): void {
    this.activeOperations.delete(operationId)

    if (this.activeOperations.size === 0) {
      this.stopCLIHeartbeat()
      if (this.isCLIActive) {
        // Last operation ended - CLI becoming inactive
        // Record the remaining CLI time (clamped for OS sleep) before switching to inactive
        this.flushCLIDelta(this.getNow())
        this.isCLIActive = false
      }
    }
  }

  /**
   * Convenience method to track an async operation automatically (mainly for testing/debugging)
   */
  async trackOperation<T>(
    operationId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.startCLIActivity(operationId)
    try {
      return await fn()
    } finally {
      this.endCLIActivity(operationId)
    }
  }

  /**
   * Gets current activity states (mainly for testing/debugging)
   */
  getActivityStates(): {
    isUserActive: boolean
    isCLIActive: boolean
    activeOperationCount: number
  } {
    const now = this.getNow()
    const timeSinceUserActivity = (now - this.lastUserActivityTime) / 1000
    const isUserActive =
      timeSinceUserActivity < this.USER_ACTIVITY_TIMEOUT_MS / 1000

    return {
      isUserActive,
      isCLIActive: this.isCLIActive,
      activeOperationCount: this.activeOperations.size,
    }
  }
}

// Export singleton instance
export const activityManager = ActivityManager.getInstance()
