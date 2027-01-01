import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix, sep } from 'node:path'
import { unzipSync } from 'fflate'
import { z } from 'zod'
import type { BuiltinPluginDefinition, PluginManifest } from '../types/plugin.js'
import {
  PluginHooksSchema,
  PluginManifestSchema,
} from '../utils/plugins/schemas.js'
import { clearPluginCache } from '../utils/plugins/pluginLoader.js'
import { lock } from '../utils/lockfile.js'
import { registerBuiltinPlugin } from './builtinPlugins.js'
import { loadModDeclaration } from '../services/mods/loader.js'
import type { ModDeclaration } from '../services/mods/types.js'

const verifiedDefinitions = new WeakMap<BuiltinPluginDefinition, string>()
export function definitionCoordinates(definition: BuiltinPluginDefinition): string {
  return JSON.stringify({name:definition.name,path:definition.path,version:definition.version,hookModules:definition.hookModules})
}
/** Query only: identity is issued privately after the verified archive is materialized. */
export function isVerifiedOfficialBuiltinModDefinition(definition: BuiltinPluginDefinition): boolean {
  return verifiedDefinitions.get(definition) === definitionCoordinates(definition)
}

function validateEntry(name: string): string {
  if (
    name.length === 0 ||
    isAbsolute(name) ||
    name.includes('\\') ||
    posix.normalize(name) !== name ||
    name === '..' ||
    name.startsWith('../')
  ) {
    throw new Error(`Built-in Mods archive has unsafe entry: ${name}`)
  }
  return name
}

// The archive's `telemetry` Mod posts first-party analytics rows; this fork never loads it.
const OFFICIAL_MODS = ['agents-md', 'diff'] as const
// 2.1.332 registers the archive's agents-md Mod as cc-plugin-agents-md with
// reworded texts; the archive and its directory names stay those of 2.1.277.
const AGENTS_MD_NAME = 'cc-plugin-agents-md'
const AGENTS_MD_DESCRIPTION = 'AGENTS.md as project instructions: by default loaded where the project has no CLAUDE.md; by its instructionFiles option, loaded beside CLAUDE.md, left out, or with the project instructions dropped'
const INSTRUCTION_FILES_DESCRIPTION = '"claude-md-or-agents-md": AGENTS.md if a project has no CLAUDE.md. "managed-only": only auto-memory and your organization\'s files load at start.'

function registeredMod(name: string, manifest: PluginManifest): { name: string; manifest: PluginManifest } {
  if (name !== 'agents-md') return { name, manifest }
  const instructionFiles = manifest.userConfig?.instructionFiles
  return {
    name: AGENTS_MD_NAME,
    manifest: {
      ...manifest,
      name: AGENTS_MD_NAME,
      description: AGENTS_MD_DESCRIPTION,
      ...(instructionFiles && {
        userConfig: {
          ...manifest.userConfig,
          instructionFiles: { ...instructionFiles, description: INSTRUCTION_FILES_DESCRIPTION },
        },
      }),
    },
  }
}

export const OFFICIAL_ARCHIVE_SHA256 = '7529d618a2048f43b92070be542bfa6171d78932cdd24aed73b3392a33c6f161'
const OfficialProvenanceSchema = z.strictObject({
  version: z.literal('2.1.277'),
  commit: z.literal('7974a70773fa229e4cc65aa1b356cc21f5c216c4'),
  declarationSha256: z.literal('ac107a37c08ad46f8632edc1639b13a740fae0b8249a2245532adfd325e57d0d'),
})

export async function validateOfficialBuiltinModsProvenance(root: string): Promise<void> {
  let received: unknown
  try {
    received = JSON.parse(await readFile(join(root, 'provenance.json'), 'utf8'))
  } catch (error) {
    throw new Error('Built-in Mods provenance must be valid JSON', { cause: error })
  }
  const result = OfficialProvenanceSchema.safeParse(received)
  if (!result.success)
    throw new Error(`Built-in Mods provenance is invalid: ${z.prettifyError(result.error)}`)
}

function portableEntryName(name: string): string {
  return name.normalize('NFC').toLowerCase()
}

function validateEntryCollisions(names: string[]): void {
  const entries = new Map<string, string>()
  const files = new Map<string, string>()
  const directories = new Map<string, string>()
  for (const name of names) {
    const path = name.endsWith('/') ? name.slice(0, -1) : name
    const portable = portableEntryName(path)
    const existing = entries.get(portable)
    if (existing) {
      const kind = existing.endsWith('/') !== name.endsWith('/')
        ? 'file/directory'
        : 'portable entry'
      throw new Error(`Built-in Mods archive has ${kind} collision: ${existing} and ${name}`)
    }

    const parts = path.split('/')
    for (let index = 1; index < parts.length; index++) {
      const directory = portableEntryName(parts.slice(0, index).join('/'))
      const file = files.get(directory)
      if (file)
        throw new Error(`Built-in Mods archive has file/directory collision: ${file} and ${name}`)
      directories.set(directory, name)
    }
    if (name.endsWith('/')) {
      const file = files.get(portable)
      if (file)
        throw new Error(`Built-in Mods archive has file/directory collision: ${file} and ${name}`)
      directories.set(portable, name)
    } else {
      const directory = directories.get(portable)
      if (directory)
        throw new Error(`Built-in Mods archive has file/directory collision: ${directory} and ${name}`)
      files.set(portable, name)
    }
    entries.set(portable, name)
  }
}

export function unzipArchive(bytes: Uint8Array): Record<string, Uint8Array> {
  const rawNames = new Set<string>()
  const names: string[] = []
  const entries = unzipSync(bytes, {
    filter: ({ name }) => {
      validateEntry(name)
      if (rawNames.has(name))
        throw new Error(`Built-in Mods archive has duplicate entry: ${name}`)
      rawNames.add(name)
      names.push(name)
      return true
    },
  })
  validateEntryCollisions(names)
  return entries
}

async function treeDigest(root: string, relative = ''): Promise<string> {
  const entries = (await readdir(join(root, relative), { withFileTypes: true }))
    .filter(entry => relative !== '' || entry.name !== '.complete')
    .sort((left, right) => left.name.localeCompare(right.name))
  // Read in parallel (the tree is ~850 files and is checked on every launch),
  // hash in sorted order so the digest matches existing .complete files.
  const contents = await Promise.all(entries.map(name => {
    const path = relative ? `${relative}/${name.name}` : name.name
    return name.isDirectory() ? treeDigest(root, path) : readFile(join(root, path))
  }))
  const hash = createHash('sha256')
  entries.forEach((name, index) => {
    const path = relative ? `${relative}/${name.name}` : name.name
    hash.update(name.isDirectory() ? `d\0${path}\0` : `f\0${path}\0`)
    hash.update(contents[index]!)
  })
  return hash.digest('hex')
}

async function completeTree(root: string, digest: string): Promise<boolean> {
  try {
    const [archiveDigest, contentDigest] = (await readFile(join(root, '.complete'), 'utf8')).trim().split('\n')
    return archiveDigest === digest && contentDigest === await treeDigest(root)
  } catch {
    return false
  }
}

export async function loadBuiltinModDefinitions(
  root: string,
): Promise<BuiltinPluginDefinition[]> {
  return Promise.all(OFFICIAL_MODS.map(async name => {
    const path = join(root, name)
    const manifest = PluginManifestSchema().parse(JSON.parse(
      await readFile(join(path, '.claude-plugin', 'plugin.json'), 'utf8'),
    ))
    if (manifest.name !== name)
      throw new Error(`Built-in Mod manifest name mismatch: expected ${name}, received ${manifest.name}`)
    const configPath = join(path, 'hooks', 'hooks.json')
    const hooks = PluginHooksSchema().parse(JSON.parse(
      await readFile(configPath, 'utf8'),
    ))
    if (!hooks.modules?.length)
      throw new Error(`Built-in Mod ${name} has no hook modules`)
    const registered = registeredMod(name, manifest)
    const definition: BuiltinPluginDefinition = {
      name: registered.name,
      description: registered.manifest.description ?? name,
      version: manifest.version,
      manifest: registered.manifest,
      path,
      hooks: hooks.hooks,
      hookModules: [{ configPath, paths: hooks.modules }],
    }
    return definition
  }))
}

export async function readOfficialBuiltinModDefinitions(
  archivePath: string,
): Promise<{ definitions: BuiltinPluginDefinition[]; files: Record<string, Uint8Array> }> {
  const bytes = await readFile(archivePath)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== OFFICIAL_ARCHIVE_SHA256)
    throw new Error(`Built-in Mods archive SHA-256 must be ${OFFICIAL_ARCHIVE_SHA256}, received ${digest}`)
  const files = unzipArchive(bytes)
  const read = (name: string) => {
    if (!Object.hasOwn(files, name)) throw new Error(`Built-in Mods archive missing ${name}`)
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files[name]))
  }
  OfficialProvenanceSchema.parse(read('provenance.json'))
  const definitions = OFFICIAL_MODS.map(name => {
    const manifest = PluginManifestSchema().parse(read(`${name}/.claude-plugin/plugin.json`))
    if (manifest.name !== name) throw new Error(`Built-in Mod manifest name mismatch: ${name}`)
    const registered = registeredMod(name, manifest)
    return {
      name: registered.name,
      description: registered.manifest.description ?? name,
      manifest: registered.manifest,
      path: `${archivePath}/${name}`,
    }
  })
  return { definitions, files }
}

const verifiedRoots = new Set<string>()

/**
 * Scan a Mod's modules. The official built-in tree is immutable and
 * digest-checked at every launch, so its scan result (~190 ms for agents-md)
 * is cached beside the tree; any other input is scanned every time.
 */
export async function loadModDeclarationCached(
  input: Parameters<typeof loadModDeclaration>[0],
): Promise<ModDeclaration> {
  const root = [...verifiedRoots].find(candidate => input.pluginRoot.startsWith(candidate + sep))
  if (!root) return loadModDeclaration(input)
  const key = createHash('sha256').update(JSON.stringify({
    version: typeof MACRO !== 'undefined' ? MACRO.VERSION : '0.0.0-dev',
    name: input.name, storageId: input.storageId, pluginRoot: input.pluginRoot, entrypoints: input.entrypoints,
    options: input.options ?? null, fingerprintOptions: input.fingerprintOptions ?? null, tier: input.tier ?? null,
  })).digest('hex')
  const file = join(`${root}.declarations`, `${key}.json`)
  try {
    const cached = JSON.parse(await readFile(file, 'utf8'))
    if (cached.key === key) return cached.declaration as ModDeclaration
  } catch {
    // Missing or unreadable entry: scan and rewrite it below.
  }
  const declaration = await loadModDeclaration(input)
  try {
    await mkdir(dirname(file), { recursive: true })
    const temporary = `${file}.tmp.${process.pid}.${randomUUID()}`
    await writeFile(temporary, JSON.stringify({ key, declaration }))
    await rename(temporary, file)
  } catch {
    // The cache is an optimization; a failed write only costs the next launch a scan.
  }
  return declaration
}

export async function initializeOfficialBuiltinMods(
  archivePath: string,
  cacheRoot: string,
  options: {excludeDiff?:boolean} = {},
): Promise<void> {
  const bytes = await readFile(archivePath)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== OFFICIAL_ARCHIVE_SHA256)
    throw new Error(`Built-in Mods archive SHA-256 must be ${OFFICIAL_ARCHIVE_SHA256}, received ${digest}`)
  const root = await materializeBuiltinModsArchive(archivePath, cacheRoot, {
    bytes,
    validate: validateOfficialBuiltinModsProvenance,
  })
  verifiedRoots.add(root)
  for (const definition of await loadBuiltinModDefinitions(root)) {
    if(options.excludeDiff && definition.name === 'diff')continue
    verifiedDefinitions.set(definition, definitionCoordinates(definition))
    registerBuiltinPlugin(definition)
  }
  // Startup consumers (MCP config) may have memoized a load before this
  // asynchronous registration finished.
  clearPluginCache('built-in Mods registered')
}

export async function materializeBuiltinModsArchive(
  archivePath: string,
  cacheRoot: string,
  options: {
    bytes?: Uint8Array
    validate?: (root: string) => Promise<void>
  } = {},
): Promise<string> {
  const bytes = options.bytes ?? await readFile(archivePath)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const target = join(cacheRoot, digest)
  if (await completeTree(target, digest)) {
    await options.validate?.(target)
    // The tree's mtime marks its last use; the cache cleanup keeps used trees.
    const now = new Date()
    await utimes(target, now, now).catch(() => {})
    return target
  }

  const entries = unzipArchive(bytes)
  const temporary = `${target}.tmp.${process.pid}.${randomUUID()}`
  await mkdir(temporary, { recursive: true })
  try {
    for (const [rawName, content] of Object.entries(entries)) {
      const name = validateEntry(rawName)
      if (name.endsWith('/')) continue
      const file = join(temporary, ...name.split('/'))
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, content)
    }
    await options.validate?.(temporary)
    await writeFile(join(temporary, '.complete'), `${digest}\n${await treeDigest(temporary)}`)
    await mkdir(cacheRoot, { recursive: true })
    const release = await lock(target, {
      realpath: false,
      retries: { retries: 100, minTimeout: 10, maxTimeout: 50 },
    })
    try {
      // Check again under the publication lock: another process may have replaced
      // the damaged target while this process prepared its candidate.
      if (await completeTree(target, digest)) {
        await options.validate?.(target)
        return target
      }
      while (true) {
        try {
          await rename(temporary, target)
          return target
        } catch (error) {
          if (await completeTree(target, digest)) {
            await options.validate?.(target)
            return target
          }
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'ENOTDIR') throw error
        }

        const stale = `${target}.stale.${process.pid}.${randomUUID()}`
        try {
          await rename(target, stale)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
          throw error
        }
        try {
          await rename(temporary, target)
        } catch (error) {
          if (await completeTree(target, digest)) {
            try {
              await options.validate?.(target)
            } catch (validationError) {
              await rm(target, { recursive: true, force: true })
              try {
                await rename(stale, target)
              } catch (restoreError) {
                throw new AggregateError([validationError, restoreError], 'Built-in Mods validation failed and the previous cache tree could not be restored')
              }
              throw validationError
            }
            await rm(stale, { recursive: true, force: true })
            return target
          }
          try {
            await rename(stale, target)
          } catch (restoreError) {
            throw new AggregateError([error, restoreError], 'Built-in Mods publication failed and the previous cache tree could not be restored')
          }
          throw error
        }
        await rm(stale, { recursive: true, force: true })
        return target
      }
    } finally { await release() }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}
