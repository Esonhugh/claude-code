/**
 * Built-in Plugin Initialization
 *
 * Initializes built-in plugins that ship with the CLI and appear in the
 * /plugin UI for users to enable/disable.
 *
 * Not all bundled features should be built-in plugins — use this for
 * features that users should be able to explicitly enable/disable. For
 * features with complex setup or automatic-enabling logic (e.g.
 * claude-in-chrome), use src/skills/bundled/ instead.
 *
 * To add a new built-in plugin:
 * 1. Import registerBuiltinPlugin from '../builtinPlugins.js'
 * 2. Call registerBuiltinPlugin() with the plugin definition here
 */

import {logForDebugging} from '../../utils/debug.js'
import { existsSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CACHE_PATHS } from '../../utils/cachePaths.js'
import { initializeOfficialBuiltinMods, OFFICIAL_ARCHIVE_SHA256 } from '../builtinMods.js'
import {initializeOfficialShippedDiff,isOfficialShippedDiffCatalogAllowed,TRUSTED_DIFF_ARCHIVE_SHA256S} from '../builtinShippedMods.js'
import { registerPluginAuthoringPlugin } from '../../skills/bundled/pluginAuthoring.js'

const archiveName = 'builtin-mods-2.1.277.zip'
const diffArchiveName='builtin-diff-2.1.295.zip'

export function builtinModsArchive(): string | undefined {
  if (process.env.CLAUDE_CODE_BUILTIN_MODS_ARCHIVE)
    return process.env.CLAUDE_CODE_BUILTIN_MODS_ARCHIVE
  const here = dirname(fileURLToPath(import.meta.url))
  return [
    join(here, 'assets', archiveName),
    join(here, '..', '..', '..', 'assets', archiveName),
  ].find(existsSync)
}

export function builtinDiffArchive(): string | undefined {
 if(process.env.CLAUDE_CODE_BUILTIN_DIFF_ARCHIVE)return process.env.CLAUDE_CODE_BUILTIN_DIFF_ARCHIVE
 const here=dirname(fileURLToPath(import.meta.url))
 return [join(here,'assets',diffArchiveName),join(here,'..','..','..','assets',diffArchiveName)].find(existsSync)
}

/**
 * Initialize built-in plugins. Called during CLI startup.
 */
export async function initBuiltinPlugins(): Promise<void> {
  registerPluginAuthoringPlugin()
  const archive = builtinModsArchive()
  if (!archive)
    throw new Error(`Built-in Mods archive is missing: ${archiveName}`)
  await initializeOfficialBuiltinMods(archive, CACHE_PATHS.builtinMods(),{excludeDiff:true})
  if(isOfficialShippedDiffCatalogAllowed()){
    const diff=builtinDiffArchive()
    try{
      if(!diff)throw new Error(`Built-in diff archive is missing: ${diffArchiveName}`)
      await initializeOfficialShippedDiff(diff,CACHE_PATHS.builtinMods())
    }catch(error){logForDebugging(`[ModsBuiltin] ${JSON.stringify({event:'package-load-failed',plugin:'cc-plugin-diff',version:'2.1.295',archive:diff??diffArchiveName,phase:'package',error:error instanceof Error?error.message:String(error)})}`,{level:'error'})}
  }
}

/**
 * Remove built-in Mod trees (and their declaration caches) that this build
 * cannot load and that no launch has used since `cutoff`: trees of archives
 * other builds shipped, and leftovers of an interrupted materialization. A
 * build that still ships a removed tree materializes it again on launch.
 */
export async function cleanupStaleBuiltinModTrees(
  cutoff: Date,
  cacheRoot: string = CACHE_PATHS.builtinMods(),
): Promise<number> {
  const keep = new Set([OFFICIAL_ARCHIVE_SHA256, ...TRUSTED_DIFF_ARCHIVE_SHA256S])
  let entries: string[]
  try {
    entries = await readdir(cacheRoot)
  } catch {
    return 0
  }
  let removed = 0
  for (const entry of entries) {
    // <sha>, <sha>.declarations, <sha>.tmp.*, <sha>.stale.*, <sha>.lock
    const digest = entry.split('.')[0]!
    if (keep.has(digest) && entry.split('.').length <= 2) continue
    try {
      if ((await stat(join(cacheRoot, entry))).mtime >= cutoff) continue
      await rm(join(cacheRoot, entry), { recursive: true, force: true })
      removed++
    } catch (error) {
      logForDebugging(`[ModsBuiltin] could not remove stale tree ${entry}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return removed
}
