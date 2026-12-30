import { feature } from 'bun:bundle'
import { resolve } from 'path'
import {
  getOriginalCwd,
  getProjectConfigRoot,
  setProjectConfigRoot,
} from '../bootstrap/state.js'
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
import { workflowsDefaultOn } from '../tools/WorkflowTool/workflowFeatureFlags.js'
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
import type { PERMISSION_MODES } from '../utils/permissions/PermissionMode.js'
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
import {
  type EditableSettingSource,
  getEnabledSettingSources,
} from '../utils/settings/constants.js'
import {
  getInitialSettings,
  getSettingsForSource,
  updateSettingsForSource,
} from '../utils/settings/settings.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import type { SettingsJson } from '../utils/settings/types.js'

export type ConfigScope = 'user' | 'project' | 'local'
export type ConfigEffectiveSource = 'policy' | 'local' | 'project' | 'user' | 'default'
export type ConfigBatchEntry = {
  key: string
  value?: ModConfigValue
  unset?: boolean
}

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
  effectiveValue?: ModConfigValue
  effectiveSource?: ConfigEffectiveSource
  supportedScopes?: readonly ConfigScope[]
  hasScopeOverride?: boolean
}

export type ConfigContext = {
  getAppState: () => AppState
  setAppState: (updater: (state: AppState) => AppState) => void
  options?: Parameters<typeof getConfigRows>[0]['options']
}

type ModConfigHandle = ReturnType<typeof createModConfig>

const MEMORY_EXTRACTION_OPTIONS = ['off', 'sessionEnd', 'everyTurns'] as const
const ALL_SCOPES = ['user', 'project', 'local'] as const satisfies readonly ConfigScope[]
const USER_LOCAL_SCOPES = ['user', 'local'] as const satisfies readonly ConfigScope[]
const USER_ONLY_SCOPES = ['user'] as const satisfies readonly ConfigScope[]

type ScopedSettingSpec = {
  supportedScopes: readonly ConfigScope[]
  read: (settings: SettingsJson | null) => ModConfigValue | undefined
  defaultValue: () => ModConfigValue
  toPatch: (value: ModConfigValue, scope: ConfigScope) => SettingsJson
  unsetPatch: () => SettingsJson
  /** Read-only keys keep their effectiveValue and reject writes across all scopes. */
  readOnly?: boolean
}

const SCOPED_SETTING_SPECS: Record<string, ScopedSettingSpec> = {
  idleCompaction: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.idleCompaction,
    defaultValue: () => true,
    toPatch: v => ({ idleCompaction: v as boolean }),
    unsetPatch: () => ({ idleCompaction: undefined }),
  },
  autoContinueAtUsageLimit: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.autoContinueAtUsageLimit,
    defaultValue: () => true,
    toPatch: v => ({ autoContinueAtUsageLimit: v as boolean }),
    unsetPatch: () => ({ autoContinueAtUsageLimit: undefined }),
  },
  agentSummary: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.agentSummary,
    defaultValue: () => 'full',
    toPatch: v => ({ agentSummary: v as 'full' | 'short' | 'off' }),
    unsetPatch: () => ({ agentSummary: undefined }),
  },
  memoryExtraction: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.memory?.extraction,
    defaultValue: () => 'off',
    toPatch: v => ({
      memory: { extraction: v as (typeof MEMORY_EXTRACTION_OPTIONS)[number] },
    }),
    unsetPatch: () => ({ memory: { extraction: undefined } }),
  },
  gitInstructions: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.includeGitInstructions,
    defaultValue: () => false,
    toPatch: v => ({ includeGitInstructions: v as boolean }),
    unsetPatch: () => ({ includeGitInstructions: undefined }),
  },
  promptSuggestionEnabled: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.promptSuggestionEnabled,
    defaultValue: () => true,
    toPatch: v => ({ promptSuggestionEnabled: v as boolean }),
    unsetPatch: () => ({ promptSuggestionEnabled: undefined }),
  },
  tips: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.spinnerTipsEnabled,
    defaultValue: () => true,
    toPatch: v => ({ spinnerTipsEnabled: v as boolean }),
    unsetPatch: () => ({ spinnerTipsEnabled: undefined }),
  },
  prefersReducedMotion: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.prefersReducedMotion,
    defaultValue: () => false,
    toPatch: v => ({ prefersReducedMotion: v as boolean }),
    unsetPatch: () => ({ prefersReducedMotion: undefined }),
  },
  thinkingEnabled: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.alwaysThinkingEnabled,
    defaultValue: () => true,
    toPatch: v => ({ alwaysThinkingEnabled: v as boolean }),
    unsetPatch: () => ({ alwaysThinkingEnabled: undefined }),
  },
  fastMode: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.fastMode,
    defaultValue: () => false,
    toPatch: v => ({ fastMode: v as boolean }),
    unsetPatch: () => ({ fastMode: undefined }),
  },
  recap: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.awaySummaryEnabled,
    defaultValue: () => true,
    toPatch: v => ({ awaySummaryEnabled: v as boolean }),
    unsetPatch: () => ({ awaySummaryEnabled: undefined }),
  },
  workflows: {
    supportedScopes: ALL_SCOPES,
    read: s =>
      s?.enableWorkflows !== undefined
        ? s.enableWorkflows
        : s?.disableWorkflows !== undefined
          ? !s.disableWorkflows
          : undefined,
    defaultValue: () => workflowsDefaultOn(),
    toPatch: v => ({ enableWorkflows: v as boolean, disableWorkflows: undefined }),
    unsetPatch: () => ({ enableWorkflows: undefined, disableWorkflows: undefined }),
  },
  workflowKeywordTriggerEnabled: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.workflowKeywordTriggerEnabled,
    defaultValue: () => true,
    toPatch: v => ({ workflowKeywordTriggerEnabled: v as boolean }),
    unsetPatch: () => ({ workflowKeywordTriggerEnabled: undefined }),
  },
  timeFormat: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.timeFormat,
    defaultValue: () => 'auto',
    toPatch: v => ({ timeFormat: v as string }),
    unsetPatch: () => ({ timeFormat: undefined }),
  },
  defaultPermissionMode: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.permissions?.defaultMode,
    defaultValue: () => 'default',
    toPatch: v => ({
      permissions: { defaultMode: v as (typeof PERMISSION_MODES)[number] },
    }),
    unsetPatch: () => ({ permissions: { defaultMode: undefined } }),
  },
  worktreeBaseRef: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.worktree?.baseRef,
    defaultValue: () => 'fresh',
    toPatch: v => ({ worktree: { baseRef: v as 'fresh' | 'head' } }),
    unsetPatch: () => ({ worktree: { baseRef: undefined } }),
  },
  outputStyle: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.outputStyle,
    defaultValue: () => DEFAULT_OUTPUT_STYLE_NAME,
    toPatch: v => ({ outputStyle: v as string }),
    unsetPatch: () => ({ outputStyle: undefined }),
  },
  defaultView: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.defaultView,
    defaultValue: () => 'default',
    toPatch: v => ({
      defaultView: v === 'default' ? undefined : (v as 'chat' | 'transcript'),
    }),
    unsetPatch: () => ({ defaultView: undefined }),
  },
  language: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.language,
    defaultValue: () => '',
    toPatch: v => ({ language: (v as string).trim() || undefined }),
    unsetPatch: () => ({ language: undefined }),
  },
  crossSessionInbound: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.crossSessionInbound,
    defaultValue: () => 'default',
    toPatch: v => ({
      crossSessionInbound:
        v === 'default' ? undefined : (v as 'accept' | 'hold' | 'refuse'),
    }),
    unsetPatch: () => ({ crossSessionInbound: undefined }),
  },
  model: {
    supportedScopes: ALL_SCOPES,
    read: s => s?.model,
    defaultValue: () => 'Default (recommended)',
    toPatch: () => ({}),
    unsetPatch: () => ({}),
    readOnly: true,
  },
  // Per getUseAutoModeDuringPlan() in settings.ts, projectSettings is intentionally excluded.
  useAutoModeDuringPlan: {
    supportedScopes: USER_LOCAL_SCOPES,
    read: s => s?.useAutoModeDuringPlan,
    defaultValue: () => true,
    toPatch: v => ({ useAutoModeDuringPlan: v as boolean }),
    unsetPatch: () => ({ useAutoModeDuringPlan: undefined }),
  },
}

const GLOBAL_PREF_KEY_MAP: Record<string, string> = {
  autoCompact: 'autoCompactEnabled',
  notifChannel: 'preferredNotifChannel',
}

function scopeToEditableSource(scope: ConfigScope): EditableSettingSource {
  return scope === 'project'
    ? 'projectSettings'
    : scope === 'local'
      ? 'localSettings'
      : 'userSettings'
}

export function normalizeConfigScope(value: unknown): ConfigScope | undefined {
  return value === 'user' || value === 'project' || value === 'local'
    ? value
    : undefined
}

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

function effectiveSourceForRow({
  key,
  isLocked,
  plugin,
  spec,
  userSettings,
  projectSettings,
  localSettings,
  globalConfig,
}: {
  key: string
  isLocked: boolean
  plugin: string
  spec: ScopedSettingSpec | undefined
  userSettings: SettingsJson | null
  projectSettings: SettingsJson | null
  localSettings: SettingsJson | null
  globalConfig: Record<string, unknown>
}): ConfigEffectiveSource {
  if (isLocked) return 'policy'
  if (spec) {
    if (spec.supportedScopes.includes('local') && spec.read(localSettings) !== undefined) {
      return 'local'
    }
    if (spec.supportedScopes.includes('project') && spec.read(projectSettings) !== undefined) {
      return 'project'
    }
    if (spec.read(userSettings) !== undefined) return 'user'
    return 'default'
  }
  if (plugin !== 'engine') {
    const dot = key.indexOf('.')
    const fieldKey = dot >= 0 ? key.slice(dot + 1) : key
    const pluginConfigs = userSettings?.pluginConfigs
    if (pluginConfigs) {
      for (const entry of Object.values(pluginConfigs)) {
        if (entry?.options && Object.hasOwn(entry.options, fieldKey)) {
          return 'user'
        }
      }
    }
    return 'default'
  }
  const globalKey = GLOBAL_PREF_KEY_MAP[key] ?? key
  if (
    (userSettings && Object.hasOwn(userSettings, globalKey) && userSettings[globalKey] !== undefined) ||
    (Object.hasOwn(globalConfig, globalKey) && globalConfig[globalKey] !== undefined)
  ) {
    return 'user'
  }
  return 'default'
}

export async function listInteractiveConfig({
  modConfig,
  getRawRows,
  cwd,
  scope,
}: {
  modConfig: ModConfigHandle
  getRawRows: () =>
    | readonly ModConfigRowProvider[]
    | Promise<readonly ModConfigRowProvider[]>
  cwd: string
  scope?: ConfigScope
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
  const localSettings = getSettingsForSource('localSettings')
  const projectSettings = getSettingsForSource('projectSettings')
  const userSettings = getSettingsForSource('userSettings')
  const globalConfig = getGlobalConfig() as unknown as Record<string, unknown>

  const byScope = (s: ConfigScope | undefined): SettingsJson | null =>
    s === 'local' ? localSettings : s === 'project' ? projectSettings : userSettings

  const items: ConfigItemDto[] = []
  for (const row of visibleRows) {
    const spec = SCOPED_SETTING_SPECS[row.key]
    const supportedScopes: readonly ConfigScope[] = spec
      ? spec.supportedScopes
      : USER_ONLY_SCOPES
    if (scope && !supportedScopes.includes(scope)) continue

    const effectiveSource = effectiveSourceForRow({
      key: row.key,
      isLocked: row.isLocked,
      plugin: row.provider.plugin,
      spec,
      userSettings,
      projectSettings,
      localSettings,
      globalConfig,
    })

    const hasScopeOverride = spec
      ? spec.read(byScope(scope ?? 'user')) !== undefined
      : effectiveSource === 'user'

    const effectiveValue: ModConfigValue =
      row.key === 'language'
        ? (policy?.language ?? settings.language ?? '')
        : row.value

    const scopedValue: ModConfigValue =
      scope && spec && !spec.readOnly
        ? row.isLocked
          ? effectiveValue
          : scope === 'user'
            ? (spec.read(userSettings) ?? spec.defaultValue())
            : scope === 'project'
              ? (spec.read(projectSettings) ??
                spec.read(userSettings) ??
                spec.defaultValue())
              : (spec.read(localSettings) ??
                spec.read(projectSettings) ??
                spec.read(userSettings) ??
                spec.defaultValue())
        : effectiveValue

    const meta = {
      effectiveValue,
      effectiveSource,
      supportedScopes,
      hasScopeOverride,
    }

    if (row.key === 'outputStyle') {
      const current = String(scopedValue || DEFAULT_OUTPUT_STYLE_NAME)
      const options = Array.from(new Set([...styleKeys, current]))
      items.push({
        ...row,
        kind: 'choice',
        value: scopedValue,
        options,
        editable: !row.isLocked,
        ...meta,
      })
      continue
    }
    if (row.key === 'language') {
      items.push({
        ...row,
        kind: 'text',
        value: scopedValue,
        editable: !row.isLocked,
        ...meta,
      })
      continue
    }
    if (row.key === 'model' || row.key === 'teammateDefaultModel') {
      items.push({
        ...row,
        kind: 'text',
        value: effectiveValue,
        editable: false,
        ...meta,
      })
      continue
    }
    const raw = rawByKey.get(row.key)
    const editable =
      !row.isLocked &&
      (raw ? Boolean(raw.set) : row.provider.plugin !== 'engine')
    if (Array.isArray(row.value)) {
      const { options: _options, ...rest } = row
      items.push({
        ...rest,
        kind: 'text',
        value: scopedValue,
        editable,
        ...meta,
      })
      continue
    }
    items.push({
      ...row,
      value: scopedValue,
      editable,
      ...meta,
    })
  }
  return items
}

export async function setInteractiveConfig({
  key,
  value,
  unset,
  scope,
  modConfig,
  getRawRows,
  cwd,
  context,
  origin,
}: {
  key: string
  value?: ModConfigValue
  unset?: boolean
  scope?: ConfigScope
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

  const targetScope: ConfigScope | undefined = scope ?? (unset ? 'user' : undefined)
  const spec = SCOPED_SETTING_SPECS[key]
  const supportedScopes: readonly ConfigScope[] = spec
    ? spec.supportedScopes
    : USER_ONLY_SCOPES

  if (targetScope && !supportedScopes.includes(targetScope)) {
    return {
      ok: false,
      error: `Setting ${key} is not supported in ${targetScope} scope`,
    }
  }

  if (unset && !spec) {
    return {
      ok: false,
      error: `Cannot unset global config key: ${key}`,
    }
  }

  if (unset && spec) {
    const rawRows = await getRawRows()
    const raw = rawRows.find(row => row.key === key)
    if (raw?.isLocked) {
      return { ok: false, error: `Config setting is locked by policySettings: ${key}` }
    }
    const targetSource = scopeToEditableSource(targetScope ?? 'user')
    const writeRes = updateSettingsForSource(targetSource, spec.unsetPatch())
    if (writeRes.error) {
      return { ok: false, error: writeRes.error.message }
    }
    if (key === 'outputStyle') clearAllOutputStylesCache()
    reloadRuntimeConfigIntoAppState(context)
    modConfig.refresh()
    const rows = await listInteractiveConfig({ modConfig, getRawRows, cwd, scope })
    const updatedRow = rows.find(row => row.key === key)
    return {
      ok: true,
      value: updatedRow?.value ?? spec.defaultValue(),
      rows,
    }
  }

  let dialogWriter: ModConfigRowProvider['set'] | undefined
  let nextValue: ModConfigValue = value as ModConfigValue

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
    const targetSource = scope ? scopeToEditableSource(scope) : 'localSettings'
    dialogWriter = written => {
      const result = updateSettingsForSource(targetSource, {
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
    const trimmed = value.trim() === 'Default (English)' ? '' : value.trim()
    nextValue = trimmed
    const targetSource = scope ? scopeToEditableSource(scope) : 'userSettings'
    dialogWriter = written => {
      const lang = (written as string).trim()
      const result = updateSettingsForSource(targetSource, {
        language: lang || undefined,
      })
      if (result.error) throw result.error
      context.setAppState(current => ({
        ...current,
        settings: getInitialSettings(),
      }))
    }
  } else if (scope !== undefined && spec) {
    const current = (await getRawRows()).find(item => item.key === key)
    if (!current) {
      return { ok: false, error: `Unknown config key: ${key}` }
    }
    if (current.isLocked) {
      return { ok: false, error: 'This setting is locked by a trusted source' }
    }
    const validKind =
      current.kind === 'boolean'
        ? typeof nextValue === 'boolean'
        : current.kind === 'number'
          ? typeof nextValue === 'number' && Number.isFinite(nextValue)
          : current.kind === 'choice'
            ? typeof nextValue === 'string' &&
              Boolean(current.options?.includes(nextValue))
            : Array.isArray(current.value)
              ? Array.isArray(nextValue) &&
                nextValue.every(item => typeof item === 'string')
              : typeof nextValue === 'string'
    if (!validKind) {
      return { ok: false, error: `Invalid value for ${key} (${current.kind})` }
    }
    const validationError = current.validate?.(nextValue)
    if (validationError) {
      return { ok: false, error: validationError }
    }
    const targetSource = scopeToEditableSource(scope)
    const writeRes = updateSettingsForSource(
      targetSource,
      spec.toPatch(nextValue, scope),
    )
    if (writeRes.error) {
      return { ok: false, error: writeRes.error.message }
    }
    reloadRuntimeConfigIntoAppState(context)
    modConfig.refresh()
    const rows = await listInteractiveConfig({
      modConfig,
      getRawRows,
      cwd,
      scope,
    })
    return { ok: true, value: nextValue, rows }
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
  const rows = await listInteractiveConfig({ modConfig, getRawRows, cwd, scope })
  return { ok: true, value: result.value, rows }
}

export async function batchSetInteractiveConfig({
  entries,
  scope,
  modConfig,
  getRawRows,
  cwd,
  context,
  origin,
}: {
  entries: readonly ConfigBatchEntry[]
  scope?: ConfigScope
  modConfig: ModConfigHandle
  getRawRows: () =>
    | readonly ModConfigRowProvider[]
    | Promise<readonly ModConfigRowProvider[]>
  cwd: string
  context: ConfigContext
  origin?: ModConfigOrigin
}): Promise<
  | {
      ok: true
      applied: { key: string; value: ModConfigValue }[]
      rows: ConfigItemDto[]
    }
  | { ok: false; error: string }
> {
  const applied: { key: string; value: ModConfigValue }[] = []
  let lastRows: ConfigItemDto[] | undefined
  for (const entry of entries) {
    const res = await setInteractiveConfig({
      key: entry.key,
      value: entry.value,
      unset: entry.unset,
      scope,
      modConfig,
      getRawRows,
      cwd,
      context,
      origin,
    })
    if ('error' in res) return res
    applied.push({ key: entry.key, value: res.value })
    lastRows = res.rows
  }
  const rows =
    lastRows ?? (await listInteractiveConfig({ modConfig, getRawRows, cwd, scope }))
  return { ok: true, applied, rows }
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

let offlineConfigQueue: Promise<unknown> = Promise.resolve()

async function withOfflineProjectRoot<T>(
  cwd: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const run = async () => {
    const prevRoot = getProjectConfigRoot()
    if (cwd) setProjectConfigRoot(resolve(cwd))
    resetSettingsCache()
    resetGlobalConfigCache()
    try {
      return await fn()
    } finally {
      setProjectConfigRoot(prevRoot ?? null)
      resetSettingsCache()
      resetGlobalConfigCache()
    }
  }
  const next = offlineConfigQueue.then(run, run)
  offlineConfigQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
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
  scope?: ConfigScope,
): Promise<ConfigItemDto[]> {
  return withOfflineProjectRoot(cwd, async () => {
    const { getRawRows, modConfig } = createOfflineConfigHandle()
    return listInteractiveConfig({
      modConfig,
      getRawRows,
      cwd: cwd ?? getOriginalCwd(),
      scope,
    })
  })
}

export async function setOfflineInteractiveConfig(
  key: string,
  value: ModConfigValue | undefined,
  cwd?: string,
  scope?: ConfigScope,
  unset?: boolean,
): Promise<
  | { ok: true; value: ModConfigValue; rows: ConfigItemDto[] }
  | { ok: false; error: string }
> {
  return withOfflineProjectRoot(cwd, async () => {
    const { context, getRawRows, modConfig } = createOfflineConfigHandle()
    return setInteractiveConfig({
      key,
      value,
      unset,
      scope,
      modConfig,
      getRawRows,
      cwd: cwd ?? getOriginalCwd(),
      context,
      origin: { kind: 'bridge' },
    })
  })
}

export async function batchSetOfflineInteractiveConfig(
  entries: readonly ConfigBatchEntry[],
  cwd?: string,
  scope?: ConfigScope,
): Promise<
  | {
      ok: true
      applied: { key: string; value: ModConfigValue }[]
      rows: ConfigItemDto[]
    }
  | { ok: false; error: string }
> {
  return withOfflineProjectRoot(cwd, async () => {
    const { context, getRawRows, modConfig } = createOfflineConfigHandle()
    return batchSetInteractiveConfig({
      entries,
      scope,
      modConfig,
      getRawRows,
      cwd: cwd ?? getOriginalCwd(),
      context,
      origin: { kind: 'bridge' },
    })
  })
}
