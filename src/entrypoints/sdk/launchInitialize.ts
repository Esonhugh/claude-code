import { isAbsolute, resolve } from 'path'
import { z } from 'zod'
import { SDKLocalPluginSchema } from './controlSchemas.js'

import type { SDKControlInitializeResponse } from './controlTypes.js'

export const INITIALIZE_FIELD_NAMES = [
  'settings',
  'disallowedTools',
  'additionalDirectories',
] as const

export type InitializeFieldName = (typeof INITIALIZE_FIELD_NAMES)[number]

const INITIALIZE_FIELD_SET: ReadonlySet<string> = new Set(INITIALIZE_FIELD_NAMES)

export function parseInitializeFieldsOption(raw: string): Set<InitializeFieldName> {
  const fields = new Set<InitializeFieldName>()
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed || !INITIALIZE_FIELD_SET.has(trimmed)) {
      throw new Error(
        `Invalid --initialize-fields entry "${trimmed}". Expected a comma-separated list of: ${INITIALIZE_FIELD_NAMES.join(', ')}.`,
      )
    }
    fields.add(trimmed as InitializeFieldName)
  }
  return fields
}

export type CaptureLaunchInitializeOptions = {
  initializeFields?: ReadonlySet<InitializeFieldName>
  managedSettingsInInitialize?: boolean
}

export type LaunchInitializeApplied = {
  kind: 'applied'
  pluginDirs: string[]
  pluginDirsNoMcp: string[]
  pluginCount: number
  sideloadPluginCount: number
  mcpServers?: Record<string, unknown>
  mcpServersApplied: boolean
  settings?: Record<string, unknown>
  settingsApplied: boolean
  disallowedTools?: string[]
  disallowedToolsApplied: boolean
  additionalDirectories?: string[]
  additionalDirectoriesApplied: boolean
  managedSettings?: Record<string, unknown>
  managedSettingsApplied: boolean
}

export type LaunchInitializeResult =
  | { kind: 'absent' }
  | { kind: 'violation'; message: string }
  | LaunchInitializeApplied

const pluginsSchema = () => z.array(SDKLocalPluginSchema()).optional()
const firstLineLimit = 268435456 // Official 2.1.292: UTF-16 string length, before the next chunk.

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(entry => typeof entry === 'string')
}

function parseLaunchLine(
  line: string,
  options?: CaptureLaunchInitializeOptions,
): LaunchInitializeResult {
  let message: unknown
  try { message = JSON.parse(line.trim()) } catch {
    return { kind: 'violation', message: 'Error: --await-initialize requires the initialize control request as the first stdin line, and the first line is not valid JSON.' }
  }
  if (message === null || typeof message !== 'object' || !('type' in message) ||
      message.type !== 'control_request' || !('request' in message) ||
      message.request === null || typeof message.request !== 'object' ||
      !('subtype' in message.request) || message.request.subtype !== 'initialize') {
    return { kind: 'violation', message: 'Error: --await-initialize requires the initialize control request as the first stdin line, and the first line is a different message.' }
  }
  const req = message.request as Record<string, unknown>
  const parsed = pluginsSchema().safeParse('plugins' in req ? req.plugins : undefined)
  if (!parsed.success) {
    return { kind: 'violation', message: "Error: initialize.plugins must be an array of { type: 'local', path: string, skipMcpDiscovery?: boolean } entries." }
  }
  const plugins = parsed.data ?? []

  let mcpServers: Record<string, unknown> | undefined
  let mcpServersApplied = false
  if ('mcpServers' in req && req.mcpServers !== undefined) {
    if (!isPlainObject(req.mcpServers)) {
      return { kind: 'violation', message: 'Error: initialize.mcpServers must be an object mapping server names to configurations.' }
    }
    mcpServers = req.mcpServers
    mcpServersApplied = true
  }

  let managedSettings: Record<string, unknown> | undefined
  let managedSettingsApplied = false
  if (options?.managedSettingsInInitialize === true && 'managedSettings' in req && req.managedSettings !== undefined) {
    if (!isPlainObject(req.managedSettings)) {
      return { kind: 'violation', message: 'Error: initialize.managedSettings must be a JSON object.' }
    }
    managedSettings = req.managedSettings
    managedSettingsApplied = true
  }

  let settings: Record<string, unknown> | undefined
  let settingsApplied = false
  if (options?.initializeFields?.has('settings') && 'settings' in req && req.settings !== undefined) {
    if (!isPlainObject(req.settings)) {
      return { kind: 'violation', message: 'Error: initialize.settings must be a JSON object.' }
    }
    settings = req.settings
    settingsApplied = true
  }

  let disallowedTools: string[] | undefined
  let disallowedToolsApplied = false
  if (options?.initializeFields?.has('disallowedTools') && 'disallowedTools' in req && req.disallowedTools !== undefined) {
    if (!isStringArray(req.disallowedTools)) {
      return { kind: 'violation', message: 'Error: initialize.disallowedTools must be an array of strings.' }
    }
    disallowedTools = req.disallowedTools
    disallowedToolsApplied = true
  }

  let additionalDirectories: string[] | undefined
  let additionalDirectoriesApplied = false
  if (options?.initializeFields?.has('additionalDirectories') && 'additionalDirectories' in req && req.additionalDirectories !== undefined) {
    if (!isStringArray(req.additionalDirectories)) {
      return { kind: 'violation', message: 'Error: initialize.additionalDirectories must be an array of strings.' }
    }
    additionalDirectories = req.additionalDirectories
    additionalDirectoriesApplied = true
  }

  return {
    kind: 'applied',
    pluginCount: plugins.length,
    sideloadPluginCount: plugins.filter(plugin => !plugin.requiredByOrganization).length,
    pluginDirs: plugins.filter(plugin => !plugin.skipMcpDiscovery).map(plugin => plugin.path),
    pluginDirsNoMcp: plugins.filter(plugin => plugin.skipMcpDiscovery).map(plugin => plugin.path),
    ...(mcpServers !== undefined ? { mcpServers } : {}),
    mcpServersApplied,
    ...(settings !== undefined ? { settings } : {}),
    settingsApplied,
    ...(disallowedTools !== undefined ? { disallowedTools } : {}),
    disallowedToolsApplied,
    ...(additionalDirectories !== undefined ? { additionalDirectories } : {}),
    additionalDirectoriesApplied,
    ...(managedSettings !== undefined ? { managedSettings } : {}),
    managedSettingsApplied,
  }
}

let recordedLaunch: LaunchInitializeApplied | undefined

/** Record launch-scoped initialize fields applied before print mode starts. */
export function recordLaunchInitializeApplied(
  applied: LaunchInitializeApplied | undefined,
): void {
  recordedLaunch = applied
}

const LAUNCH_RECEIPT_FIELDS = [
  ['mcpServers', 'mcp_servers_applied', 'mcpServersApplied'],
  ['settings', 'settings_applied', 'settingsApplied'],
  ['disallowedTools', 'disallowed_tools_applied', 'disallowedToolsApplied'],
  ['additionalDirectories', 'additional_directories_applied', 'additionalDirectoriesApplied'],
  ['managedSettings', 'managed_settings_applied', 'managedSettingsApplied'],
] as const

/** Build per-field boolean receipts for SDKControlInitializeResponse. */
export function getInitializeLaunchReceipts(
  request: Readonly<Record<string, unknown>>,
  isFirstInitialize: boolean,
): Pick<
  SDKControlInitializeResponse,
  | 'mcp_servers_applied'
  | 'settings_applied'
  | 'disallowed_tools_applied'
  | 'additional_directories_applied'
  | 'managed_settings_applied'
> {
  const receipts: Pick<
    SDKControlInitializeResponse,
    | 'mcp_servers_applied'
    | 'settings_applied'
    | 'disallowed_tools_applied'
    | 'additional_directories_applied'
    | 'managed_settings_applied'
  > = {}
  for (const [reqKey, resKey, appliedKey] of LAUNCH_RECEIPT_FIELDS) {
    if (request[reqKey] === undefined) continue
    receipts[resKey] = Boolean(isFirstInitialize && recordedLaunch?.[appliedKey])
  }
  return receipts
}

/** Peek the launch request, then hand the same stream (including every peeked chunk)
 * to StructuredIO. Drain during startup so a parent's pipe cannot deadlock. */
export function captureLaunchInitialize(
  source: AsyncIterable<string>,
  options?: CaptureLaunchInitializeOptions,
): {
  ready: Promise<LaunchInitializeResult>
  input: AsyncIterable<string>
} {
  const iterator = source[Symbol.asyncIterator]()
  const stash: string[] = []
  let pending: Promise<IteratorResult<string>> | undefined
  let ended = false
  let capped = false
  let adopted = false
  let readError: unknown
  const read = () => {
    pending = iterator.next().then(result => {
      pending = undefined
      if (result.done) ended = true
      else stash.push(result.value)
      return result
    }, error => {
      pending = undefined
      readError = error
      throw error
    })
    return pending
  }
  const ready = (async (): Promise<LaunchInitializeResult> => {
    let text = ''
    for (;;) {
      const newline = text.indexOf('\n')
      if (newline !== -1) {
        const line = text.slice(0, newline)
        if (line.trim() !== '') return parseLaunchLine(line, options)
        text = text.slice(newline + 1)
        continue
      }
      if (text.length > firstLineLimit) { capped = true; return { kind: 'absent' } }
      const result = await read()
      if (result.done) return { kind: 'absent' }
      text += result.value
    }
  })().catch((): LaunchInitializeResult => ({ kind: 'absent' }))
  void ready.then(async () => {
    while (!adopted && !ended && !capped && readError === undefined) await read()
  }).catch(() => {}) // The adopted stream forwards the original read error.
  const input = (async function* () {
    await ready
    adopted = true
    let delegated = false
    try {
      while (stash.length) yield stash.shift()!
      if (pending) await pending.catch(() => {})
      while (stash.length) yield stash.shift()!
      if (readError !== undefined) throw readError
      if (ended) return
      delegated = true
      yield* { [Symbol.asyncIterator]: () => iterator }
    } finally {
      if (!delegated && !ended) await iterator.return?.()
    }
  })()
  return { ready, input }
}

/** A receipt, never an instruction to load plugins after launch. */
export function getInitializePluginsApplied(
  plugins: unknown,
  pluginDirs: readonly string[],
  pluginDirsNoMcp: readonly string[],
  cwd = process.cwd(),
): boolean | undefined {
  const parsed = pluginsSchema().safeParse(plugins)
  if (!parsed.success) return false
  if (!parsed.data?.length) return undefined
  const regular = new Set(pluginDirs.map(path => resolve(cwd, path)))
  const noMcp = new Set(pluginDirsNoMcp.map(path => resolve(cwd, path)))
  return parsed.data.every(plugin => (plugin.skipMcpDiscovery ? noMcp : regular).has(resolve(cwd, plugin.path)))
}

export type ReloadAddPlugins =
  | { kind: 'refused'; message: string }
  | { kind: 'joined'; pluginDirs: string[]; pluginDirsNoMcp: string[] }

/** reload_plugins add_plugins (official 2.1.319): each entry joins the session as one
 * more --plugin-dir (--plugin-dir-no-mcp with skipMcpDiscovery). Returns the full
 * dir lists to apply; folders already loaded stay and are not added twice. */
export function joinReloadAddPlugins(
  addPlugins: unknown,
  current: { pluginDirs: readonly string[]; pluginDirsNoMcp: readonly string[] },
  { offMachine, sideloadDisabled }: { offMachine: boolean; sideloadDisabled: boolean },
  cwd = process.cwd(),
): ReloadAddPlugins {
  if (offMachine) return { kind: 'refused', message: 'reload_plugins add_plugins is not available on this connection' }
  if (sideloadDisabled) return { kind: 'refused', message: 'reload_plugins add_plugins is disabled by managed settings (disableSideloadFlags)' }
  const parsed = z.array(SDKLocalPluginSchema()).safeParse(addPlugins)
  if (!parsed.success || parsed.data.some(plugin => !isAbsolute(plugin.path))) {
    return { kind: 'refused', message: 'reload_plugins add_plugins must be a list of { type: "local", path } entries with absolute paths' }
  }
  const loaded = new Set([...current.pluginDirs, ...current.pluginDirsNoMcp].map(path => resolve(cwd, path)))
  const pluginDirs = [...current.pluginDirs]
  const pluginDirsNoMcp = [...current.pluginDirsNoMcp]
  for (const plugin of parsed.data) {
    const path = resolve(plugin.path)
    if (loaded.has(path)) continue
    loaded.add(path)
    ;(plugin.skipMcpDiscovery ? pluginDirsNoMcp : pluginDirs).push(path)
  }
  return { kind: 'joined', pluginDirs, pluginDirsNoMcp }
}
