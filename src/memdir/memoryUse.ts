import { logForDebugging } from '../utils/debug.js'
import { memoryAgeDays } from './memoryAge.js'
import { memoryLastUsed, recordMemoryUse } from './memoryIndex.js'
import { isSqliteMemoryEnabled } from './paths.js'

/** A memory is flagged once it has been neither updated nor used for this long. */
export const UNUSED_MEMORY_DAYS = 60

/**
 * Days each memory has gone without an update or a use, for those past
 * UNUSED_MEMORY_DAYS on both counts. Judged on the record before this use,
 * which is then recorded unless `record` is false (background readers do not
 * count as a use). The record lives in the SQLite index, so without it there
 * is nothing to judge: the caveat it feeds points at the Remember tool, which
 * exists only in SQLite mode.
 */
export function unusedDaysOnUse(
  memories: readonly { path: string; updatedMs: number }[],
  record = true,
): Map<string, number> {
  if (!isSqliteMemoryEnabled()) return new Map()
  const paths = memories.map(m => m.path)
  let lastUsed = new Map<string, number>()
  try {
    lastUsed = memoryLastUsed(paths)
    if (record) recordMemoryUse(paths)
  } catch (e) {
    // The record only refines a hint, so recall goes on without it.
    logForDebugging(`memory usage record unavailable: ${String(e)}`, { level: 'debug' })
  }
  const unused = new Map<string, number>()
  for (const { path, updatedMs } of memories) {
    const days = memoryAgeDays(Math.max(updatedMs, lastUsed.get(path) ?? 0))
    if (days >= UNUSED_MEMORY_DAYS) unused.set(path, days)
  }
  return unused
}
