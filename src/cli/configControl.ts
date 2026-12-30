import { feature } from 'bun:bundle'
import { getOriginalCwd } from '../bootstrap/state.js'
import { isBridgeEnabled } from '../bridge/bridgeEnabled.js'
import { getConfigRows } from '../components/Settings/configRows.js'
import {
  clearAllOutputStylesCache,
  DEFAULT_OUTPUT_STYLE_NAME,
  getAllOutputStyles,
} from '../constants/outputStyles.js'
import {
  createModConfig,
  type ModConfigOrigin,
  type ModConfigRowProvider,
  type ModConfigValue,
} from '../services/mods/config.js'
import { getModPluginOrigin, type PrepareModPluginsSettings } from '../services/mods/plugins.js'
import type { AppState } from '../state/AppStateStore.js'
import {
  getGlobalConfig,
  getRemoteControlAtStartup,
  resetGlobalConfigCache,
} from '../utils/config.js'
import { isFastModeAvailable, isFastModeEnabled } from '../utils/fastMode.js'
import {
  shouldAllowManagedHooksOnly,
  shouldDisableAllHooksIncludingManaged,
} from '../utils/hooks/hooksConfigSnapshot.js'
import { transitionPlanAutoMode } from '../utils/permissions/permissionSetup.js'
import {
  validateUserConfig,
  type UserConfigSchema,
  type UserConfigValues,
} from '../utils/plugins/mcpbHandler.js'
import { loadAllPluginsCacheOnly } from '../utils/plugins/pluginLoader.js'
import {
  getPluginStorageId,
  resolvePluginOptions,
} from '../utils/plugins/pluginOptionsStorage.js'
import { getEnabledSettingSources } from '../utils/settings/constants.js'
import {
  getInitialSettings,
  getSettingsForSource,
  updateSettingsForSource,
} from '../utils/settings/settings.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import type { SettingsJson } from '../utils/settings/types.js'

export type ConfigItemDto = {
  key: string
  label: string
  description?: string
  kind: 'boolean' | 'choice' | 'text' | 'number'
  value: ModConfigValue
  options?: readonly string[]
  provider: { plugin: string; tier: string }
  isLocked: boolean
  editable: boolean
}

export type ConfigContext = {
  getAppState: () => AppState
  setAppState: (updater: (state: AppState) => AppState) => void
  options?: Parameters<typeof getConfigRows>[0]['options']
}

type ModConfigHandle = ReturnType<typeof createModConfig>

const MEMORY_EXTRACTION_OPTIONS = ['off', 'sessionEnd', 'everyTurns'] as const

/**
 * Reloads settings and global config caches from disk and pushes derived fields
 * into the live session's `AppState` so cross-process edits take effect in 0ms.
 */
export function reloadRuntimeConfigIntoAppState(context: ConfigContext): void {
  resetSettingsCache()
  resetGlobalConfigCache()
  const settings = getInitialSettings()
  const global = getGlobalConfig()
  context.setAppState(current => ({
    ...current,
    settings,
    verbose: Boolean(global.verbose),
    thinkingEnabled: settings.alwaysThinkingEnabled !== false,
    ...(isFastModeEnabled() && isFastModeAvailable()
      ? { fastMode: Boolean(settings.fastMode) }
      : {}),
    promptSuggestionEnabled: settings.promptSuggestionEnabled !== false,
    ...(feature('TRANSCRIPT_CLASSIFIER') && current.toolPermissionContext
      ? {
          toolPermissionContext: transitionPlanAutoMode(
            current.toolPermissionContext,
          ),
        }
      : {}),
    ...(feature('BRIDGE_MODE') && isBridgeEnabled()
      ? { replBridgeEnabled: getRemoteControlAtStartup() }
      : {}),
    ...(feature('KAIROS') || feature('KAIROS_BRIEF')
      ? { isBriefOnly: settings.defaultView === 'chat' }
      : {}),
  }))
  if (feature('UDS_INBOX')) {
    ;(
      require('../utils/udsMessaging.js') as typeof import('../utils/udsMessaging.js')
    ).refreshPeerInboundPolicy()
  }
}

function writeUserSettingsAndSync(
  context: ConfigContext,
  patch: SettingsJson,
): void {
  const result = updateSettingsForSource('userSettings', patch)
  if (result.error) throw result.error
  context.setAppState(current => ({
    ...current,
    settings: getInitialSettings(),
  }))
}

/**
 * Extends `getConfigRows()` with Web/SDK feature settings without altering
 * `getConfigRows()`'s tested row order or dialog-only writer contract.
 */
export function getPrintConfigRows(
  context: ConfigContext,
  base: ModConfigRowProvider[] = getConfigRows(context),
): ModConfigRowProvider[] {
  const keys = new Set(base.map(row => row.key))
  const settings = getInitialSettings()
  const policy = getSettingsForSource('policySettings')
  const extra: ModConfigRowProvider[] = []

  if (!keys.has('memoryExtraction')) {
    const locked = policy?.memory?.extraction
    extra.push({
      key: 'memoryExtraction',
      label: 'Memory extraction',
      kind: 'choice',
      options: [...MEMORY_EXTRACTION_OPTIONS],
      value: locked ?? settings.memory?.extraction ?? 'off',
      provider: { plugin: 'engine', tier: 'core' },
      isLocked: locked !== undefined,
      validate(value) {
        return typeof value === 'string' &&
          (MEMORY_EXTRACTION_OPTIONS as readonly string[]).includes(value)
          ? undefined
          : 'Invalid value for memoryExtraction (choice)'
      },
      set(value) {
        if (getSettingsForSource('policySettings')?.memory?.extraction !== undefined) {
          throw new Error('Config setting is locked by policySettings: memoryExtraction')
        }
        if (
          typeof value !== 'string' ||
          !(MEMORY_EXTRACTION_OPTIONS as readonly string[]).includes(value)
        ) {
          throw new TypeError('Invalid value for memoryExtraction (choice)')
        }
        writeUserSettingsAndSync(context, {
          memory: {
            extraction: value as (typeof MEMORY_EXTRACTION_OPTIONS)[number],
          },
        })
      },
    })
  }

  if (!keys.has('gitInstructions')) {
    const locked = policy?.includeGitInstructions
    extra.push({
      key: 'gitInstructions',
      label: 'Include git instructions',
      kind: 'boolean',
      value: (locked ?? settings.includeGitInstructions) === true,
      provider: { plugin: 'engine', tier: 'core' },
      isLocked: locked !== undefined,
      validate(value) {
        return typeof value === 'boolean'
          ? undefined
          : 'Invalid value for gitInstructions (boolean)'
      },
      set(value) {
        if (getSettingsForSource('policySettings')?.includeGitInstructions !== undefined) {
          throw new Error('Config setting is locked by policySettings: gitInstructions')
        }
        if (typeof value !== 'boolean') {
          throw new TypeError('Invalid value for gitInstructions (boolean)')
        }
        writeUserSettingsAndSync(context, {
          includeGitInstructions: value,
        })
      },
    })
  }

  if (!keys.has('promptSuggestionEnabled')) {
    const locked = policy?.promptSuggestionEnabled
    extra.push({
      key: 'promptSuggestionEnabled',
      label: 'Prompt suggestions',
      kind: 'boolean',
      value: locked ?? (settings.promptSuggestionEnabled !== false),
      provider: { plugin: 'engine', tier: 'core' },
      isLocked: locked !== undefined,
      validate(value) {
        return typeof value === 'boolean'
          ? undefined
          : 'Invalid value for promptSuggestionEnabled (boolean)'
      },
      set(value) {
        if (getSettingsForSource('policySettings')?.promptSuggestionEnabled !== undefined) {
          throw new Error('Config setting is locked by policySettings: promptSuggestionEnabled')
        }
        if (typeof value !== 'boolean') {
          throw new TypeError('Invalid value for promptSuggestionEnabled (boolean)')
        }
        writeUserSettingsAndSync(context, {
          promptSuggestionEnabled: value ? undefined : false,
        })
        context.setAppState(current => ({
          ...current,
          promptSuggestionEnabled: value,
        }))
      },
    })
  }

  const insertAfter = base.findIndex(row => row.key === 'agentSummary')
  if (insertAfter >= 0) {
    return [
      ...base.slice(0, insertAfter + 1),
      ...extra,
      ...base.slice(insertAfter + 1),
    ]
  }
  return [...base, ...extra]
}

export async function listInteractiveConfig({
  modConfig,
  getRawRows,
  cwd,
}: {
  modConfig: ModConfigHandle
  getRawRows: () =>
    | readonly ModConfigRowProvider[]
    | Promise<readonly ModConfigRowProvider[]>
  cwd: string
}): Promise<ConfigItemDto[]> {
  const [listed, rawRows, allStyles] = await Promise.all([
    modConfig.list(),
    getRawRows(),
    getAllOutputStyles(cwd),
  ])
  const rawByKey = new Map<string, ModConfigRowProvider>(
    rawRows.map(row => [row.key, row]),
  )
  const visibleRows = listed.filter(row => row.key !== 'autoUpdatesChannel')
  if (
    visibleRows.some(
      row => row.provider.plugin !== 'engine' && !rawByKey.has(row.key),
    )
  ) {
    for (const pluginRow of await offlinePluginConfigRows()) {
      if (!rawByKey.has(pluginRow.key)) rawByKey.set(pluginRow.key, pluginRow)
    }
  }
  const styleKeys = Object.keys(allStyles)
  const settings = getInitialSettings()
  const policy = getSettingsForSource('policySettings')

  return visibleRows.map((row): ConfigItemDto => {
    if (row.key === 'outputStyle') {
      const current = String(row.value || DEFAULT_OUTPUT_STYLE_NAME)
      const options = Array.from(new Set([...styleKeys, current]))
      return {
        ...row,
        kind: 'choice',
        options,
        editable: !row.isLocked,
      }
    }
    if (row.key === 'language') {
      const rawLang = policy?.language ?? settings.language ?? ''
      return {
        ...row,
        kind: 'text',
        value: rawLang,
        editable: !row.isLocked,
      }
    }
    if (row.key === 'model' || row.key === 'teammateDefaultModel') {
      return {
        ...row,
        kind: 'text',
        editable: false,
      }
    }
    const raw = rawByKey.get(row.key)
    const editable =
      !row.isLocked &&
      (raw ? Boolean(raw.set) : row.provider.plugin !== 'engine')
    if (Array.isArray(row.value)) {
      const { options: _options, ...rest } = row
      return {
        ...rest,
        kind: 'text',
        editable,
      }
    }
    return {
      ...row,
      editable,
    }
  })
}

export async function setInteractiveConfig({
  key,
  value,
  modConfig,
  getRawRows,
  cwd,
  context,
  origin,
}: {
  key: string
  value: ModConfigValue
  modConfig: ModConfigHandle
  getRawRows: () =>
    | readonly ModConfigRowProvider[]
    | Promise<readonly ModConfigRowProvider[]>
  cwd: string
  context: ConfigContext
  origin?: ModConfigOrigin
}): Promise<
  | { ok: true; value: ModConfigValue; rows: ConfigItemDto[] }
  | { ok: false; error: string }
> {
  if (key === 'autoUpdatesChannel') {
    return { ok: false, error: 'Unknown config key: autoUpdatesChannel' }
  }
  if (key === 'model' || key === 'teammateDefaultModel') {
    return {
      ok: false,
      error: 'Change models via /model or the model selector',
    }
  }

  let dialogWriter: ModConfigRowProvider['set'] | undefined
  let nextValue: ModConfigValue = value

  if (key === 'outputStyle') {
    if (typeof value !== 'string') {
      return { ok: false, error: 'Invalid value for outputStyle (string)' }
    }
    const allStyles = await getAllOutputStyles(cwd)
    if (!Object.hasOwn(allStyles, value)) {
      return {
        ok: false,
        error: `Unknown output style: ${value}`,
      }
    }
    dialogWriter = written => {
      const result = updateSettingsForSource('localSettings', {
        outputStyle: written as string,
      })
      if (result.error) throw result.error
      clearAllOutputStylesCache()
      context.setAppState(current => ({
        ...current,
        settings: getInitialSettings(),
      }))
    }
  } else if (key === 'language') {
    if (typeof value !== 'string') {
      return { ok: false, error: 'Invalid value for language (string)' }
    }
    const trimmed =
      value.trim() === 'Default (English)' ? '' : value.trim()
    nextValue = trimmed
    dialogWriter = written => {
      const lang = (written as string).trim()
      const result = updateSettingsForSource('userSettings', {
        language: lang || undefined,
      })
      if (result.error) throw result.error
      context.setAppState(current => ({
        ...current,
        settings: getInitialSettings(),
      }))
    }
  }

  let result: Awaited<ReturnType<ModConfigHandle['set']>>
  try {
    result = await modConfig.set(
      { key, value: nextValue },
      origin ?? { kind: 'bridge' },
      undefined,
      dialogWriter,
    )
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  if (result.deny !== undefined) {
    return { ok: false, error: result.deny }
  }

  reloadRuntimeConfigIntoAppState(context)
  const rows = await listInteractiveConfig({ modConfig, getRawRows, cwd })
  return { ok: true, value: result.value, rows }
}

function readOfflinePluginSettings(): PrepareModPluginsSettings {
  const sources = getEnabledSettingSources()
  return {
    userSettings: getSettingsForSource('userSettings'),
    flagSettings: getSettingsForSource('flagSettings'),
    policySettings: getSettingsForSource('policySettings'),
    hookPolicy: {
      managedOnly: shouldAllowManagedHooksOnly(),
      allDisabled: shouldDisableAllHooksIncludingManaged(),
    },
    enabledOptionSources: {
      user: sources.includes('userSettings'),
      flag: sources.includes('flagSettings'),
    },
  }
}

async function offlinePluginConfigRows(): Promise<ModConfigRowProvider[]> {
  let enabledPlugins: Awaited<ReturnType<typeof loadAllPluginsCacheOnly>>['enabled']
  try {
    enabledPlugins = (await loadAllPluginsCacheOnly()).enabled
  } catch {
    return []
  }
  const settings = readOfflinePluginSettings()
  return enabledPlugins
    .filter(plugin => plugin.enabled !== false)
    .flatMap(plugin => {
      const schema: UserConfigSchema = (plugin.manifest.userConfig ?? {}) as UserConfigSchema
      if (Object.keys(schema).length === 0) return []
      const storageId = getPluginStorageId(plugin)
      const usesInlineName =
        storageId.endsWith('@inline') &&
        [
          settings.userSettings,
          settings.flagSettings,
          settings.policySettings,
        ].some(
          source => source?.pluginConfigs?.[plugin.name] !== undefined,
        )
      const configId = usesInlineName ? plugin.name : storageId
      const readOptions = (source: SettingsJson | null) =>
        Object.assign(
          {},
          storageId.endsWith('@inline')
            ? source?.pluginConfigs?.[plugin.name]?.options
            : undefined,
          source?.pluginConfigs?.[storageId]?.options,
        )
      const saved = Object.assign(
        {},
        settings.enabledOptionSources?.user === false
          ? {}
          : readOptions(settings.userSettings),
        settings.enabledOptionSources?.flag === false
          ? {}
          : readOptions(settings.flagSettings),
        readOptions(settings.policySettings),
      )
      const values = resolvePluginOptions(schema, saved)

      return (Object.entries(schema) as [string, UserConfigSchema[string]][]).map(
        ([key, field]): ModConfigRowProvider => {
          const storedValue = (v: ModConfigValue) =>
            (Array.isArray(v) ? [...v] : v) as UserConfigValues[string]
          return {
            key: `${plugin.name}.${key}`,
            label: field.title || key,
            ...(field.description === undefined
              ? {}
              : { description: field.description }),
            kind:
              field.type === 'boolean'
                ? 'boolean'
                : field.type === 'number'
                  ? 'number'
                  : !field.multiple && field.options
                    ? 'choice'
                    : 'text',
            value: field.sensitive
              ? ''
              : field.multiple &&
                  (values[key] === undefined || values[key] === '')
                ? []
                : (values[key] ?? ''),
            ...(field.multiple || field.options === undefined
              ? {}
              : { options: field.options }),
            provider: getModPluginOrigin(plugin, settings),
            isLocked: Object.hasOwn(
              settings.policySettings?.pluginConfigs?.[configId]?.options ?? {},
              key,
            ),
            ...(field.sensitive
              ? {}
              : {
                  validate: value => {
                    const result = validateUserConfig(
                      { [key]: storedValue(value) },
                      { [key]: field },
                    )
                    return result.valid
                      ? undefined
                      : result.errors.join('; ')
                  },
                  set: value => {
                    const result = updateSettingsForSource('userSettings', {
                      pluginConfigs: {
                        [configId]: {
                          options: { [key]: storedValue(value) },
                        },
                      },
                    })
                    if (result.error) throw result.error
                  },
                }),
          }
        },
      )
    })
}

function createOfflineConfigHandle() {
  resetSettingsCache()
  resetGlobalConfigCache()
  const settings = getInitialSettings()
  const global = getGlobalConfig()
  let state = {
    settings,
    verbose: Boolean(global.verbose),
    thinkingEnabled: settings.alwaysThinkingEnabled !== false,
    fastMode: Boolean(settings.fastMode),
    promptSuggestionEnabled: settings.promptSuggestionEnabled !== false,
    mainLoopModel: settings.model ?? null,
    mcp: { clients: [] },
  } as unknown as AppState
  const context: ConfigContext = {
    getAppState: () => state,
    setAppState: updater => {
      state = updater(state)
    },
    options: { mcpClients: [] },
  }
  const getRawRows = async () => [
    ...getPrintConfigRows(context),
    ...(await offlinePluginConfigRows()),
  ]
  const modConfig = createModConfig(getRawRows, async (_event, input, core) =>
    core(input),
  )
  return { context, getRawRows, modConfig }
}

export async function listOfflineInteractiveConfig(
  cwd?: string,
): Promise<ConfigItemDto[]> {
  const { getRawRows, modConfig } = createOfflineConfigHandle()
  return listInteractiveConfig({
    modConfig,
    getRawRows,
    cwd: cwd ?? getOriginalCwd(),
  })
}

export async function setOfflineInteractiveConfig(
  key: string,
  value: ModConfigValue,
  cwd?: string,
): Promise<
  | { ok: true; value: ModConfigValue; rows: ConfigItemDto[] }
  | { ok: false; error: string }
> {
  const { context, getRawRows, modConfig } = createOfflineConfigHandle()
  return setInteractiveConfig({
    key,
    value,
    modConfig,
    getRawRows,
    cwd: cwd ?? getOriginalCwd(),
    context,
    origin: { kind: 'bridge' },
  })
}
