/**
 * In-use markers on cached plugin versions, as official 2.1.332.
 *
 * A process that loads an enabled plugin from the versioned cache
 * (`cache/<marketplace>/<plugin>/<version>`) writes
 * `<version>/.in_use/<pid>` holding `{"pid","procStart"}` and removes the file
 * at exit; the `.in_use` directory stays. The orphan GC keeps an expired
 * version while any marker names a live process, so another session updating
 * or uninstalling a plugin cannot delete the version this one runs from.
 * Plugins read in place from a directory marketplace get no marker.
 */
import { unlinkSync } from 'fs'
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'fs/promises'
import { join, relative, resolve, sep } from 'path'
import { logForDebugging } from '../debug.js'
import { getErrnoCode } from '../errors.js'
import {
  getProcessStartMetadata,
  isProcessRunning,
  isProcessStartMatching,
} from '../genericProcessUtils.js'

export const IN_USE_DIRNAME = '.in_use'

/** A marker file still empty this long after it was created may be mid-write. */
const EMPTY_MARKER_GRACE_MS = 10 * 60 * 1000
/** Official skips marker files above this size. */
const MAX_MARKER_BYTES = 4096

const ownMarkers = new Set<string>()
let exitHandlerInstalled = false
let ownPayload: Promise<string> | undefined

/** True for `<cacheRoot>/<marketplace>/<plugin>/<version>`, the paths that get markers. */
export function isCachedPluginVersionPath(path: string, cacheRoot: string): boolean {
  const rel = relative(resolve(cacheRoot), resolve(path))
  if (!rel || rel.startsWith('..') || rel.includes(':')) return false
  const parts = rel.split(sep)
  return parts.length === 3 && parts.every(part => part && part !== '.' && part !== '..') &&
    !parts[2]!.endsWith('.zip')
}

/** Write this process's marker into each cached version it uses; never throws. */
export async function markPluginVersionsInUse(
  versionPaths: readonly string[],
  cacheRoot: string,
): Promise<void> {
  const targets = [...new Set(versionPaths.map(path => resolve(path)))].filter(path =>
    isCachedPluginVersionPath(path, cacheRoot) && !ownMarkers.has(join(path, IN_USE_DIRNAME, String(process.pid))))
  if (targets.length === 0) return
  // The start time is fixed for the process, so `ps` runs once.
  ownPayload ??= getProcessStartMetadata(process.pid)
    .catch(() => ({}))
    .then(start => JSON.stringify({ pid: process.pid, ...start }))
  const payload = await ownPayload
  await Promise.all(targets.map(async versionPath => {
    const dir = join(versionPath, IN_USE_DIRNAME)
    const marker = join(dir, String(process.pid))
    try {
      if ((await lstat(versionPath)).isSymbolicLink()) return
      await prepareMarkerDirectory(dir)
      ownMarkers.add(marker)
      await writeFile(marker, payload, { encoding: 'utf-8', mode: 0o666 })
    } catch (error) {
      logForDebugging(`Failed to write ${IN_USE_DIRNAME} marker: ${versionPath}: ${error}`)
    }
  }))
  // CLI subcommands leave through process.exit without the cleanup registry,
  // so the markers go in the synchronous exit hook every exit path reaches.
  if (!exitHandlerInstalled) {
    exitHandlerInstalled = true
    process.on('exit', removeOwnPluginInUseMarkers)
  }
}

/** Remove the markers this process wrote; the `.in_use` directories stay, as official. */
export function removeOwnPluginInUseMarkers(): void {
  for (const marker of ownMarkers) {
    try {
      unlinkSync(marker)
    } catch {
      // Already gone, or the version was deleted; a stale marker is swept by the GC anyway.
    }
  }
  ownMarkers.clear()
}

/**
 * Whether a live process has marked the version. Markers of dead or reused
 * pids are deleted; an unreadable marker, or an empty one younger than ten
 * minutes, counts as live.
 */
export async function isPluginVersionInUse(versionPath: string): Promise<boolean> {
  const dir = join(versionPath, IN_USE_DIRNAME)
  let names: string[]
  try {
    if (!(await lstat(dir)).isDirectory()) return false
    names = await readdir(dir)
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT' || getErrnoCode(error) === 'ENOTDIR') return false
    logForDebugging(`${dir} could not be read (${error}); treating the version as in use`)
    return true
  }
  let live = false
  for (const name of names) {
    const marker = join(dir, name)
    let content: string
    let mtimeMs: number
    try {
      const stats = await lstat(marker)
      if (!stats.isFile() || stats.size > MAX_MARKER_BYTES) continue
      mtimeMs = stats.mtimeMs
      content = await readFile(marker, 'utf-8')
    } catch (error) {
      if (getErrnoCode(error) === 'ENOENT') continue
      logForDebugging(`In-use marker ${marker} could not be read (${error}); treating it as live`)
      live = true
      continue
    }
    if (content === '' && Date.now() - mtimeMs < EMPTY_MARKER_GRACE_MS) {
      live = true
      continue
    }
    const owner = parseMarker(content)
    if (owner && isProcessRunning(owner.pid) && (await isProcessStartMatching(owner.pid, owner))) {
      live = true
      continue
    }
    await rm(marker, { force: true }).catch(() => {})
  }
  return live
}

function parseMarker(content: string): { pid: number; procStart?: string; procStartFt?: string } | undefined {
  try {
    const value: unknown = JSON.parse(content)
    if (!value || typeof value !== 'object') return undefined
    const { pid, procStart, procStartFt } = value as Record<string, unknown>
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid)) return undefined
    return {
      pid,
      ...(typeof procStart === 'string' && { procStart }),
      ...(typeof procStartFt === 'string' && { procStartFt }),
    }
  } catch {
    return undefined
  }
}

/** Make `.in_use` a real directory, replacing a file or link left in its place. */
async function prepareMarkerDirectory(dir: string): Promise<void> {
  try {
    const entry = await lstat(dir)
    if (entry.isDirectory()) return
    await rm(dir, { force: true })
  } catch (error) {
    if (getErrnoCode(error) !== 'ENOENT') throw error
  }
  await mkdir(dir, { recursive: true })
}

/** Test-only: forget markers without removing them. */
export function resetPluginInUseMarkersForTesting(): void {
  ownMarkers.clear()
  process.off('exit', removeOwnPluginInUseMarkers)
  exitHandlerInstalled = false
}
