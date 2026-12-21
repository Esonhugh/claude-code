import figures from 'figures'
import * as React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ConfigurableShortcutHint } from '../../components/ConfigurableShortcutHint.js'
import { Select } from '../../components/CustomSelect/select.js'
import { Byline } from '../../components/design-system/Byline.js'
import { Pane } from '../../components/design-system/Pane.js'
import { Tab, Tabs } from '../../components/design-system/Tabs.js'
import { Spinner } from '../../components/Spinner.js'
import { getCodexAppsEligibility } from '../../services/apps/auth.js'
import { useExitOnCtrlCDWithKeybindings } from '../../hooks/useExitOnCtrlCDWithKeybindings.js'
import { Box, Text } from '../../ink.js'
import {
  useKeybinding,
  useKeybindings,
} from '../../keybindings/useKeybinding.js'
import { useAppState, useSetAppState } from '../../state/AppState.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import type { PluginError } from '../../types/plugin.js'
import { errorMessage } from '../../utils/errors.js'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import {
  installPluginFromDirectSpec,
  isDirectInstallSpec,
} from '../../utils/plugins/directInstall.js'
import { loadMarketplacesWithGracefulDegradation } from '../../utils/plugins/marketplaceHelpers.js'
import {
  loadKnownMarketplacesConfig,
  removeMarketplaceSource,
} from '../../utils/plugins/marketplaceManager.js'
import { refreshActivePlugins } from '../../utils/plugins/refresh.js'
import { getPluginEditableScopes } from '../../utils/plugins/pluginStartupCheck.js'
import type { EditableSettingSource } from '../../utils/settings/constants.js'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from '../../utils/settings/settings.js'
import { AddMarketplace } from './AddMarketplace.js'
import { AddMarketplaceConfirm } from './AddMarketplaceConfirm.js'
import { BrowseMarketplace } from './BrowseMarketplace.js'
import { DiscoverPlugins } from './DiscoverPlugins.js'
import { ManageMarketplaces } from './ManageMarketplaces.js'
import { ManageCodexApps } from './ManageCodexApps.js'
import { ManagePlugins } from './ManagePlugins.js'
import { formatErrorMessage, getErrorGuidance } from './PluginErrors.js'
import { type ParsedCommand, parsePluginArgs } from './parseArgs.js'
import type { PluginSettingsProps, ViewState } from './types.js'
import { ValidatePlugin } from './ValidatePlugin.js'
import { isAnt } from 'src/utils/userType.js'


type TabId =
  | 'discover'
  | 'installed'
  | 'marketplaces'
  | 'codex-apps'
  | 'errors'

function MarketplaceList({
  onComplete,
}: {
  onComplete: (result?: string) => void
}): React.ReactNode {
  useEffect(() => {
    async function loadList() {
      try {
        const config = await loadKnownMarketplacesConfig()
        const names = Object.keys(config)

        if (names.length === 0) {
          onComplete('No marketplaces configured')
        } else {
          onComplete(
            `Configured marketplaces:\n${names.map(n => `  • ${n}`).join('\n')}`,
          )
        }
      } catch (err) {
        onComplete(`Error loading marketplaces: ${errorMessage(err)}`)
      }
    }

    void loadList()
  }, [onComplete])

  return <Text>Loading marketplaces...</Text>
}

function McpRedirectBanner(): React.ReactNode {
  if (!isAnt()) {
    return null
  }

  return (
    <Box
      flexDirection="row"
      alignItems="flex-start"
      paddingLeft={1}
      marginTop={1}
      borderLeft
      borderRight={false}
      borderTop={false}
      borderBottom={false}
      borderColor="permission"
      borderStyle="single"
    >
      <Box flexShrink={0}>
        <Text bold italic color="permission">
          i{' '}
        </Text>
      </Box>
      <Text>
        [ANT-ONLY] MCP servers are now managed in /plugins. Use /mcp no-redirect
        to test old UI
      </Text>
    </Box>
  )
}

type ErrorRowAction =
  | { kind: 'navigate'; tab: TabId; viewState: ViewState }
  | {
      kind: 'remove-extra-marketplace'
      name: string
      sources: Array<{ source: EditableSettingSource; scope: string }>
    }
  | { kind: 'remove-installed-marketplace'; name: string }
  | { kind: 'managed-only'; name: string }
  | { kind: 'none' }

type ErrorRow = {
  label: string
  message: string
  guidance?: string | null
  action: ErrorRowAction
  scope?: string
}

/**
 * Determine which settings sources define an extraKnownMarketplace entry.
 * Returns the editable sources (user/project/local) and whether policy also has it.
 */
function getExtraMarketplaceSourceInfo(name: string): {
  editableSources: Array<{ source: EditableSettingSource; scope: string }>
  isInPolicy: boolean
} {
  const editableSources: Array<{
    source: EditableSettingSource
    scope: string
  }> = []

  const sourcesToCheck = [
    { source: 'userSettings' as const, scope: 'user' },
    { source: 'projectSettings' as const, scope: 'project' },
    { source: 'localSettings' as const, scope: 'local' },
  ]

  for (const { source, scope } of sourcesToCheck) {
    const settings = getSettingsForSource(source)
    if (settings?.extraKnownMarketplaces?.[name]) {
      editableSources.push({ source, scope })
    }
  }

  const policySettings = getSettingsForSource('policySettings')
  const isInPolicy = Boolean(policySettings?.extraKnownMarketplaces?.[name])

  return { editableSources, isInPolicy }
}

function buildMarketplaceAction(name: string): ErrorRowAction {
  const { editableSources, isInPolicy } = getExtraMarketplaceSourceInfo(name)

  if (editableSources.length > 0) {
    return {
      kind: 'remove-extra-marketplace',
      name,
      sources: editableSources,
    }
  }

  if (isInPolicy) {
    return { kind: 'managed-only', name }
  }

  // Marketplace is in known_marketplaces.json but not in extraKnownMarketplaces
  // (e.g. previously installed manually) — route to ManageMarketplaces
  return {
    kind: 'navigate',
    tab: 'marketplaces',
    viewState: {
      type: 'manage-marketplaces',
      targetMarketplace: name,
      action: 'remove',
    },
  }
}

function buildPluginAction(pluginName: string): ErrorRowAction {
  return {
    kind: 'navigate',
    tab: 'installed',
    viewState: {
      type: 'manage-plugins',
      targetPlugin: pluginName,
      action: 'uninstall',
    },
  }
}

const TRANSIENT_ERROR_TYPES = new Set([
  'git-auth-failed',
  'git-timeout',
  'network-error',
])

function isTransientError(error: PluginError): boolean {
  return TRANSIENT_ERROR_TYPES.has(error.type)
}

/**
 * Extract the plugin name from a PluginError, checking explicit fields first,
 * then falling back to the source field (format: "pluginName@marketplace").
 */
function getPluginNameFromError(error: PluginError): string | undefined {
  if ('pluginId' in error && error.pluginId) return error.pluginId
  if ('plugin' in error && error.plugin) return error.plugin
  // Fallback: source often contains "pluginName@marketplace"
  if (error.source.includes('@')) return error.source.split('@')[0]
  return undefined
}

function buildErrorRows(
  failedMarketplaces: Array<{ name: string; error?: string }>,
  extraMarketplaceErrors: PluginError[],
  pluginLoadingErrors: PluginError[],
  otherErrors: PluginError[],
  brokenInstalledMarketplaces: Array<{ name: string; error: string }>,
  transientErrors: PluginError[],
  pluginScopes: Map<string, string>,
): ErrorRow[] {
  const rows: ErrorRow[] = []

  // --- Transient errors at the top (restart to retry) ---
  for (const error of transientErrors) {
    const pluginName =
      'pluginId' in error
        ? error.pluginId
        : 'plugin' in error
          ? error.plugin
          : undefined
    rows.push({
      label: pluginName ?? error.source,
      message: formatErrorMessage(error),
      guidance: 'Restart to retry loading plugins',
      action: { kind: 'none' },
    })
  }

  // --- Marketplace errors ---
  // Track shown marketplace names to avoid duplicates across sources
  const shownMarketplaceNames = new Set<string>()

  for (const m of failedMarketplaces) {
    shownMarketplaceNames.add(m.name)
    const action = buildMarketplaceAction(m.name)
    const sourceInfo = getExtraMarketplaceSourceInfo(m.name)
    const scope = sourceInfo.isInPolicy
      ? 'managed'
      : sourceInfo.editableSources[0]?.scope
    rows.push({
      label: m.name,
      message: m.error ?? 'Installation failed',
      guidance:
        action.kind === 'managed-only'
          ? 'Managed by your organization — contact your admin'
          : undefined,
      action,
      scope,
    })
  }

  for (const e of extraMarketplaceErrors) {
    const marketplace = 'marketplace' in e ? e.marketplace : e.source
    if (shownMarketplaceNames.has(marketplace)) continue
    shownMarketplaceNames.add(marketplace)
    const action = buildMarketplaceAction(marketplace)
    const sourceInfo = getExtraMarketplaceSourceInfo(marketplace)
    const scope = sourceInfo.isInPolicy
      ? 'managed'
      : sourceInfo.editableSources[0]?.scope
    rows.push({
      label: marketplace,
      message: formatErrorMessage(e),
      guidance:
        action.kind === 'managed-only'
          ? 'Managed by your organization — contact your admin'
          : getErrorGuidance(e),
      action,
      scope,
    })
  }

  // Installed marketplaces that fail to load data (from known_marketplaces.json)
  for (const m of brokenInstalledMarketplaces) {
    if (shownMarketplaceNames.has(m.name)) continue
    shownMarketplaceNames.add(m.name)
    rows.push({
      label: m.name,
      message: m.error,
      action: { kind: 'remove-installed-marketplace', name: m.name },
    })
  }

  // --- Plugin errors ---
  const shownPluginNames = new Set<string>()
  for (const error of pluginLoadingErrors) {
    const pluginName = getPluginNameFromError(error)
    if (pluginName && shownPluginNames.has(pluginName)) continue
    if (pluginName) shownPluginNames.add(pluginName)

    const marketplace = 'marketplace' in error ? error.marketplace : undefined
    // Try pluginId@marketplace format first, then just pluginName
    const scope = pluginName
      ? (pluginScopes.get(error.source) ?? pluginScopes.get(pluginName))
      : undefined
    rows.push({
      label: pluginName
        ? marketplace
          ? `${pluginName} @ ${marketplace}`
          : pluginName
        : error.source,
      message: formatErrorMessage(error),
      guidance: getErrorGuidance(error),
      action: pluginName ? buildPluginAction(pluginName) : { kind: 'none' },
      scope,
    })
  }

  // --- Other errors (non-marketplace, non-plugin-specific) ---
  for (const error of otherErrors) {
    rows.push({
      label: error.source,
      message: formatErrorMessage(error),
      guidance: getErrorGuidance(error),
      action: { kind: 'none' },
    })
  }

  return rows
}

/**
 * Remove a marketplace from extraKnownMarketplaces in the given settings sources,
 * and also remove any associated enabled plugins.
 */
function removeExtraMarketplace(
  name: string,
  sources: Array<{ source: EditableSettingSource }>,
): void {
  for (const { source } of sources) {
    const settings = getSettingsForSource(source)
    if (!settings) continue

    const updates: Record<string, unknown> = {}

    // Remove from extraKnownMarketplaces
    if (settings.extraKnownMarketplaces?.[name]) {
      updates.extraKnownMarketplaces = {
        ...settings.extraKnownMarketplaces,
        [name]: undefined,
      }
    }

    // Remove associated enabled plugins (format: "plugin@marketplace")
    if (settings.enabledPlugins) {
      const suffix = `@${name}`
      let removedPlugins = false
      const updatedPlugins: typeof settings.enabledPlugins = {}
      for (const pluginId in settings.enabledPlugins) {
        if (pluginId.endsWith(suffix)) {
          updatedPlugins[pluginId] = undefined
          removedPlugins = true
        }
      }
      if (removedPlugins) {
        updates.enabledPlugins = updatedPlugins
      }
    }

    if (Object.keys(updates).length > 0) {
      updateSettingsForSource(source, updates)
    }
  }
}

function ErrorsTabContent({
  setViewState,
  setActiveTab,
  markPluginsChanged,
}: {
  setViewState: (state: ViewState) => void
  setActiveTab: (tab: TabId) => void
  markPluginsChanged: () => void
}): React.ReactNode {
  const errors = useAppState(s => s.plugins.errors)
  const installationStatus = useAppState(s => s.plugins.installationStatus)
  const setAppState = useSetAppState()
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [pendingUninstall, setPendingUninstall] = useState<{
    label: string
    run: () => void
  } | null>(null)
  const [marketplaceLoadFailures, setMarketplaceLoadFailures] = useState<
    Array<{ name: string; error: string }>
  >([])

  // Detect marketplaces that are installed but fail to load their data
  useEffect(() => {
    void (async () => {
      try {
        const config = await loadKnownMarketplacesConfig()
        const { failures } =
          await loadMarketplacesWithGracefulDegradation(config)
        setMarketplaceLoadFailures(failures)
      } catch {
        // Ignore — if we can't load config, other tabs handle it
      }
    })()
  }, [])

  const failedMarketplaces = installationStatus.marketplaces.filter(
    m => m.status === 'failed',
  )
  const failedMarketplaceNames = new Set(failedMarketplaces.map(m => m.name))

  // Transient errors (git/network) — show at top with "restart to retry"
  const transientErrors = errors.filter(isTransientError)

  // Marketplace-related loading errors not already covered by install failures
  const extraMarketplaceErrors = errors.filter(
    e =>
      (e.type === 'marketplace-not-found' ||
        e.type === 'marketplace-load-failed' ||
        e.type === 'marketplace-blocked-by-policy') &&
      !failedMarketplaceNames.has(e.marketplace),
  )

  // Plugin-specific loading errors
  const pluginLoadingErrors = errors.filter(e => {
    if (isTransientError(e)) return false
    if (
      e.type === 'marketplace-not-found' ||
      e.type === 'marketplace-load-failed' ||
      e.type === 'marketplace-blocked-by-policy'
    ) {
      return false
    }
    return getPluginNameFromError(e) !== undefined
  })

  // Remaining errors with no plugin association
  const otherErrors = errors.filter(e => {
    if (isTransientError(e)) return false
    if (
      e.type === 'marketplace-not-found' ||
      e.type === 'marketplace-load-failed' ||
      e.type === 'marketplace-blocked-by-policy'
    ) {
      return false
    }
    return getPluginNameFromError(e) === undefined
  })

  const pluginScopes = getPluginEditableScopes()
  const rows = buildErrorRows(
    failedMarketplaces,
    extraMarketplaceErrors,
    pluginLoadingErrors,
    otherErrors,
    marketplaceLoadFailures,
    transientErrors,
    pluginScopes,
  )

  // Handle escape to exit the plugin menu
  useKeybinding(
    'confirm:no',
    () => {
      setViewState({ type: 'menu' })
    },
    { context: 'Confirmation', isActive: !pendingUninstall },
  )

  const handleSelect = () => {
    const row = rows[selectedIndex]
    if (!row) return
    const { action } = row
    switch (action.kind) {
      case 'navigate': {
        const navigate = () => {
          setActiveTab(action.tab)
          setViewState(action.viewState)
        }
        // The Installed tab runs the uninstall as soon as it opens, so ask here.
        if (
          action.viewState.type === 'manage-plugins' &&
          action.viewState.action === 'uninstall'
        ) {
          setPendingUninstall({ label: row.label, run: navigate })
        } else {
          navigate()
        }
        break
      }
      case 'remove-extra-marketplace': {
        const scopes = action.sources.map(s => s.scope).join(', ')
        removeExtraMarketplace(action.name, action.sources)
        clearAllCaches()
        // Synchronously clear all stale state for this marketplace so the UI
        // updates glitch-free. markPluginsChanged only sets needsRefresh —
        // it does not refresh plugins.errors, so this is the authoritative
        // cleanup until /reload-plugins runs.
        setAppState(prev => ({
          ...prev,
          plugins: {
            ...prev.plugins,
            errors: prev.plugins.errors.filter(
              e => !('marketplace' in e && e.marketplace === action.name),
            ),
            installationStatus: {
              ...prev.plugins.installationStatus,
              marketplaces: prev.plugins.installationStatus.marketplaces.filter(
                m => m.name !== action.name,
              ),
            },
          },
        }))
        setActionMessage(
          `${figures.tick} Removed "${action.name}" from ${scopes} settings`,
        )
        markPluginsChanged()
        break
      }
      case 'remove-installed-marketplace': {
        void (async () => {
          try {
            await removeMarketplaceSource(action.name)
            clearAllCaches()
            setMarketplaceLoadFailures(prev =>
              prev.filter(f => f.name !== action.name),
            )
            setActionMessage(
              `${figures.tick} Removed marketplace "${action.name}"`,
            )
            markPluginsChanged()
          } catch (err) {
            setActionMessage(
              `Failed to remove "${action.name}": ${err instanceof Error ? err.message : String(err)}`,
            )
          }
        })()
        break
      }
      case 'managed-only':
        // No action available — guidance text already shown
        break
      case 'none':
        break
    }
  }

  useKeybindings(
    {
      'select:previous': () => setSelectedIndex(prev => Math.max(0, prev - 1)),
      'select:next': () =>
        setSelectedIndex(prev => Math.min(rows.length - 1, prev + 1)),
      'select:accept': handleSelect,
    },
    { context: 'Select', isActive: rows.length > 0 && !pendingUninstall },
  )

  // Clamp selectedIndex when rows shrink (e.g. after removal)
  const clampedIndex = Math.min(selectedIndex, Math.max(0, rows.length - 1))
  if (clampedIndex !== selectedIndex) {
    setSelectedIndex(clampedIndex)
  }

  const selectedAction = rows[clampedIndex]?.action
  const hasAction =
    selectedAction &&
    selectedAction.kind !== 'none' &&
    selectedAction.kind !== 'managed-only'

  if (pendingUninstall) {
    const cancel = () => setPendingUninstall(null)
    return (
      <Box flexDirection="column" marginLeft={1}>
        <Text bold>Uninstall {pendingUninstall.label}?</Text>
        <Text>Uninstalling this plugin clears its error.</Text>
        <Box marginTop={1}>
          <Select
            options={[
              { label: 'Yes, uninstall', value: 'yes' },
              { label: 'No, cancel', value: 'no' },
            ]}
            defaultFocusValue="no"
            hideIndexes
            onChange={value => {
              setPendingUninstall(null)
              if (value === 'yes') pendingUninstall.run()
            }}
            onCancel={cancel}
          />
        </Box>
        <Box marginTop={1}>
          <Text dimColor italic>
            Enter to confirm · Esc to cancel
          </Text>
        </Box>
      </Box>
    )
  }

  if (rows.length === 0) {
    return (
      <Box flexDirection="column">
        <Box marginLeft={1}>
          <Text dimColor>No plugin errors</Text>
        </Box>
        <Box marginTop={1}>
          <Text dimColor italic>
            <ConfigurableShortcutHint
              action="confirm:no"
              context="Confirmation"
              fallback="Esc"
              description="back"
            />
          </Text>
        </Box>
      </Box>
    )
  }

  return (
    <Box flexDirection="column">
      {rows.map((row, idx) => {
        const isSelected = idx === clampedIndex
        return (
          <Box key={idx} marginLeft={1} flexDirection="column" marginBottom={1}>
            <Text>
              <Text color={isSelected ? 'suggestion' : 'error'}>
                {isSelected ? figures.pointer : figures.cross}{' '}
              </Text>
              <Text bold={isSelected}>{row.label}</Text>
              {row.scope && <Text dimColor> ({row.scope})</Text>}
            </Text>
            <Box marginLeft={3}>
              <Text color="error">{row.message}</Text>
            </Box>
            {row.guidance && (
              <Box marginLeft={3}>
                <Text dimColor italic>
                  {row.guidance}
                </Text>
              </Box>
            )}
          </Box>
        )
      })}

      {actionMessage && (
        <Box marginTop={1} marginLeft={1}>
          <Text color="claude">{actionMessage}</Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text dimColor italic>
          <Byline>
            <ConfigurableShortcutHint
              action="select:previous"
              context="Select"
              fallback="↑"
              description="navigate"
            />
            {hasAction && (
              <ConfigurableShortcutHint
                action="select:accept"
                context="Select"
                fallback="Enter"
                description="resolve"
              />
            )}
            <ConfigurableShortcutHint
              action="confirm:no"
              context="Confirmation"
              fallback="Esc"
              description="back"
            />
          </Byline>
        </Text>
      </Box>
    </Box>
  )
}

function DirectInstallView({
  spec,
  onComplete,
  setViewState,
  onMarketplaceAdded,
}: {
  spec: string
  onComplete: LocalJSXCommandOnDone
  setViewState: (state: ViewState) => void
  onMarketplaceAdded: () => void
}): React.ReactNode {
  const setAppState = useSetAppState()
  const [progress, setProgress] = useState(`Installing ${spec}…`)
  const startedRef = useRef(false)

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true
    void (async () => {
      try {
        const res = await installPluginFromDirectSpec(spec, {
          onProgress: setProgress,
        })
        if (res.outcome === 'installed') {
          await refreshActivePlugins(setAppState)
          onComplete(res.message)
          return
        }
        if (res.outcome === 'browse-marketplace') {
          if (res.marketplaceAdded) {
            onMarketplaceAdded()
          }
          setViewState({
            type: 'browse-marketplace',
            targetMarketplace: res.marketplaceName,
            targetPlugin: res.targetPlugin,
          })
          return
        }
        onComplete(`${figures.cross} ${res.message}`)
      } catch (err) {
        onComplete(`${figures.cross} ${errorMessage(err)}`)
      }
    })()
  }, [spec, onComplete, setViewState, setAppState, onMarketplaceAdded])

  return (
    <Box>
      <Spinner />
      <Text>{progress}</Text>
    </Box>
  )
}

function getInitialViewState(parsedCommand: ParsedCommand): ViewState {
  switch (parsedCommand.type) {
    case 'help':
      return { type: 'help' }
    case 'validate':
      return { type: 'validate', path: parsedCommand.path }
    case 'usage-error':
      return { type: 'usage-error', message: parsedCommand.message }
    case 'install-from-source':
      return {
        type: 'add-marketplace-confirm',
        plugin: parsedCommand.plugin,
        marketplaceSource: parsedCommand.marketplaceSource,
      }
    case 'install':
      if (parsedCommand.marketplace) {
        const spec = parsedCommand.plugin
          ? `${parsedCommand.plugin}@${parsedCommand.marketplace}`
          : parsedCommand.marketplace
        if (isDirectInstallSpec(spec)) {
          return { type: 'direct-install', spec }
        }
        return {
          type: 'browse-marketplace',
          targetMarketplace: parsedCommand.marketplace,
          targetPlugin: parsedCommand.plugin,
        }
      }
      if (parsedCommand.plugin) {
        return {
          type: 'discover-plugins',
          targetPlugin: parsedCommand.plugin,
        }
      }
      return { type: 'discover-plugins' }
    case 'manage':
      return { type: 'manage-plugins' }
    case 'uninstall':
      return {
        type: 'manage-plugins',
        targetPlugin: parsedCommand.plugin,
        action: 'uninstall',
      }
    case 'enable':
      return {
        type: 'manage-plugins',
        targetPlugin: parsedCommand.plugin,
        action: 'enable',
      }
    case 'disable':
      return {
        type: 'manage-plugins',
        targetPlugin: parsedCommand.plugin,
        action: 'disable',
      }
    case 'marketplace':
      if (parsedCommand.action === 'list') {
        return { type: 'marketplace-list' }
      }
      if (parsedCommand.action === 'add') {
        return {
          type: 'add-marketplace',
          initialValue: parsedCommand.target,
        }
      }
      if (parsedCommand.action === 'remove') {
        return {
          type: 'manage-marketplaces',
          targetMarketplace: parsedCommand.target,
          action: 'remove',
        }
      }
      if (parsedCommand.action === 'update') {
        return {
          type: 'manage-marketplaces',
          targetMarketplace: parsedCommand.target,
          action: 'update',
        }
      }
      return { type: 'marketplace-menu' }
    case 'menu':
    default:
      // Default to discover view showing all plugins
      return { type: 'discover-plugins' }
  }
}

function getInitialTab(viewState: ViewState): TabId {
  if (viewState.type === 'manage-plugins') return 'installed'
  if (viewState.type === 'manage-marketplaces') return 'marketplaces'
  return 'discover'
}

const RELOAD_QUEUED_NOTE =
  'Plugin changes apply when the current response finishes (/reload-plugins is queued).'

export function PluginSettings({
  onComplete,
  args,
  showMcpRedirectMessage,
  isMainQueryRunning,
}: PluginSettingsProps): React.ReactNode {
  const parsedCommand = parsePluginArgs(args)
  const initialViewState = getInitialViewState(parsedCommand)
  const [viewState, setViewState] = useState<ViewState>(initialViewState)
  const [activeTab, setActiveTab] = useState<TabId>(
    getInitialTab(initialViewState),
  )
  const [inputValue, setInputValue] = useState(
    viewState.type === 'add-marketplace' ? viewState.initialValue || '' : '',
  )
  const [cursorOffset, setCursorOffset] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [childSearchActive, setChildSearchActive] = useState(false)
  const setAppState = useSetAppState()
  const showCodexApps = getCodexAppsEligibility().eligible

  // Error count for the Errors tab badge — counts loader errors + background
  // marketplace install failures. Does NOT count marketplace-on-disk load
  // failures (those require I/O and are discovered lazily when the tab opens).
  // May slightly overcount vs. displayed rows when a marketplace has both a
  // loader error and a failed install status (buildErrorRows deduplicates).
  const pluginErrorCount = useAppState(s => {
    let count = s.plugins.errors.length
    for (const m of s.plugins.installationStatus.marketplaces) {
      if (m.status === 'failed') count++
    }
    return count
  })
  const errorsTabTitle =
    pluginErrorCount > 0 ? `Errors (${pluginErrorCount})` : 'Errors'

  const exitState = useExitOnCtrlCDWithKeybindings()

  /**
   * CLI mode is active when the user provides a complete command with all required arguments.
   * In this mode, the operation executes immediately without interactive prompts.
   * Interactive mode is used when arguments are missing, allowing the user to input them.
   */
  const cliMode =
    parsedCommand.type === 'marketplace' &&
    parsedCommand.action === 'add' &&
    parsedCommand.target !== undefined

  // Plugin state changed on disk (Layer 2); active components (Layer 3) are
  // stale until refreshActivePlugins() runs. Closing the menu submits
  // /reload-plugins for changes made here.
  const changedRef = useRef(false)
  const markPluginsChanged = useCallback(() => {
    changedRef.current = true
    setAppState(prev =>
      prev.plugins.needsRefresh
        ? prev
        : { ...prev, plugins: { ...prev.plugins, needsRefresh: true } },
    )
  }, [setAppState])

  const close = useCallback<LocalJSXCommandOnDone>(
    (result, options) => {
      if (!changedRef.current) {
        onComplete(result, options)
        return
      }
      changedRef.current = false
      const reload = { nextInput: '/reload-plugins', submitNextInput: true }
      if (isMainQueryRunning?.()) {
        onComplete(
          result ? `${result}\n${RELOAD_QUEUED_NOTE}` : RELOAD_QUEUED_NOTE,
          reload,
        )
        return
      }
      onComplete(result, { ...options, ...reload })
    },
    [onComplete, isMainQueryRunning],
  )

  // Handle tab switching (called by Tabs component)
  const handleTabChange = useCallback((tabId: string) => {
    const tab = tabId as TabId
    setActiveTab(tab)
    setError(null)
    setChildSearchActive(false)
    switch (tab) {
      case 'discover':
        setViewState({ type: 'discover-plugins' })
        break
      case 'installed':
        setViewState({ type: 'manage-plugins' })
        break
      case 'marketplaces':
        setViewState({ type: 'manage-marketplaces' })
        break
      case 'codex-apps':
        break
      case 'errors':
        // No viewState change needed — ErrorsTabContent renders inside <Tab id="errors">
        break
    }
  }, [])

  // Handle exiting when child components set viewState to 'menu'.
  // Child components typically set BOTH setResult(msg) and setParentViewState
  // ({type:'menu'}) — both effects fire on the same render. Only close via this
  // path when there's no result, otherwise the result effect (below) handles
  // the close AND delivers the message to the transcript.
  useEffect(() => {
    if (viewState.type === 'menu' && !result) {
      close(undefined, { display: 'skip' })
    }
  }, [viewState.type, result, close])

  // Sync activeTab when viewState changes to a different tab's content
  // This handles cases like AddMarketplace navigating to browse-marketplace
  useEffect(() => {
    if (viewState.type === 'browse-marketplace' && activeTab !== 'discover') {
      setActiveTab('discover')
    }
  }, [viewState.type, activeTab])

  // Handle escape key for add-marketplace mode only
  // Other tabbed views handle escape in their own components
  const handleAddMarketplaceEscape = useCallback(() => {
    setActiveTab('marketplaces')
    setViewState({ type: 'manage-marketplaces' })
    setInputValue('')
    setError(null)
  }, [])

  useKeybinding('confirm:no', handleAddMarketplaceEscape, {
    context: 'Settings',
    isActive: viewState.type === 'add-marketplace',
  })

  useEffect(() => {
    if (result) {
      close(result)
    }
  }, [result, close])

  // Handle help view completion
  useEffect(() => {
    if (viewState.type === 'help') {
      onComplete()
    }
  }, [viewState.type, onComplete])

  useEffect(() => {
    if (viewState.type === 'usage-error') {
      onComplete(viewState.message)
    }
  }, [viewState, onComplete])

  // Render different views based on state
  if (viewState.type === 'help') {
    return (
      <Box flexDirection="column">
        <Text bold>Plugin Command Usage:</Text>
        <Text> </Text>
        <Text dimColor>Installation:</Text>
        <Text> /plugin install - Browse and install plugins</Text>
        <Text>
          {' '}
          /plugin install &lt;marketplace&gt; - Install from specific
          marketplace
        </Text>
        <Text> /plugin install &lt;plugin&gt; - Install specific plugin</Text>
        <Text>
          {' '}
          /plugin install &lt;plugin&gt;@&lt;market&gt; - Install plugin from
          marketplace
        </Text>
        <Text>
          {' '}
          /plugin install &lt;plugin&gt; --marketplace &lt;source&gt; - Install
          plugin from a marketplace source, adding it first
        </Text>
        <Text> </Text>
        <Text dimColor>Management:</Text>
        <Text> /plugin manage - Manage installed plugins</Text>
        <Text> /plugin enable &lt;plugin&gt; - Enable a plugin</Text>
        <Text> /plugin disable &lt;plugin&gt; - Disable a plugin</Text>
        <Text> /plugin uninstall &lt;plugin&gt; - Uninstall a plugin</Text>
        <Text> </Text>
        <Text dimColor>Marketplaces:</Text>
        <Text> /plugin marketplace - Marketplace management menu</Text>
        <Text> /plugin marketplace add - Add a marketplace</Text>
        <Text>
          {' '}
          /plugin marketplace add &lt;path/url&gt; - Add marketplace directly
        </Text>
        <Text> /plugin marketplace update - Update marketplaces</Text>
        <Text>
          {' '}
          /plugin marketplace update &lt;name&gt; - Update specific marketplace
        </Text>
        <Text> /plugin marketplace remove - Remove a marketplace</Text>
        <Text>
          {' '}
          /plugin marketplace remove &lt;name&gt; - Remove specific marketplace
        </Text>
        <Text> /plugin marketplace list - List all marketplaces</Text>
        <Text> </Text>
        <Text dimColor>Validation:</Text>
        <Text>
          {' '}
          /plugin validate &lt;path&gt; - Validate a manifest file or directory
        </Text>
        <Text> </Text>
        <Text dimColor>Other:</Text>
        <Text> /plugin - Main plugin menu</Text>
        <Text> /plugin help - Show this help</Text>
        <Text> /plugins - Alias for /plugin</Text>
      </Box>
    )
  }

  if (viewState.type === 'validate') {
    return <ValidatePlugin onComplete={onComplete} path={viewState.path} />
  }

  if (viewState.type === 'marketplace-menu') {
    // Show a simple menu for marketplace operations
    setViewState({ type: 'menu' })
    return null
  }

  if (viewState.type === 'marketplace-list') {
    return <MarketplaceList onComplete={onComplete} />
  }

  if (viewState.type === 'usage-error') {
    return null
  }

  if (viewState.type === 'direct-install') {
    return (
      <DirectInstallView
        spec={viewState.spec}
        onComplete={onComplete}
        setViewState={setViewState}
        onMarketplaceAdded={markPluginsChanged}
      />
    )
  }

  if (viewState.type === 'add-marketplace-confirm') {
    return (
      <AddMarketplaceConfirm
        plugin={viewState.plugin}
        marketplaceSource={viewState.marketplaceSource}
        setViewState={setViewState}
        onAddComplete={markPluginsChanged}
      />
    )
  }

  if (viewState.type === 'add-marketplace') {
    return (
      <AddMarketplace
        inputValue={inputValue}
        setInputValue={setInputValue}
        cursorOffset={cursorOffset}
        setCursorOffset={setCursorOffset}
        error={error}
        setError={setError}
        result={result}
        setResult={setResult}
        setViewState={setViewState}
        onAddComplete={markPluginsChanged}
        cliMode={cliMode}
      />
    )
  }
  // Render tabbed interface using the design system Tabs component
  return (
    <Pane color="suggestion">
      <Tabs
        title="Plugins"
        selectedTab={activeTab}
        onTabChange={handleTabChange}
        color="suggestion"
        disableNavigation={childSearchActive}
        banner={
          showMcpRedirectMessage && activeTab === 'installed' ? (
            <McpRedirectBanner />
          ) : undefined
        }
      >
        {[
        <Tab key="discover" id="discover" title="Discover">
          {viewState.type === 'browse-marketplace' ? (
            <BrowseMarketplace
              error={error}
              setError={setError}
              result={result}
              setResult={setResult}
              setViewState={setViewState}
              onInstallComplete={markPluginsChanged}
              targetMarketplace={viewState.targetMarketplace}
              targetPlugin={viewState.targetPlugin}
            />
          ) : (
            <DiscoverPlugins
              error={error}
              setError={setError}
              result={result}
              setResult={setResult}
              setViewState={setViewState}
              onInstallComplete={markPluginsChanged}
              onSearchModeChange={setChildSearchActive}
              targetPlugin={
                viewState.type === 'discover-plugins'
                  ? viewState.targetPlugin
                  : undefined
              }
            />
          )}
        </Tab>,
        <Tab key="installed" id="installed" title="Installed">
          <ManagePlugins
            setViewState={setViewState}
            setResult={setResult}
            onManageComplete={markPluginsChanged}
            onSearchModeChange={setChildSearchActive}
            targetPlugin={
              viewState.type === 'manage-plugins'
                ? viewState.targetPlugin
                : undefined
            }
            targetMarketplace={
              viewState.type === 'manage-plugins'
                ? viewState.targetMarketplace
                : undefined
            }
            action={
              viewState.type === 'manage-plugins' ? viewState.action : undefined
            }
          />
        </Tab>,
        <Tab key="marketplaces" id="marketplaces" title="Marketplaces">
          <ManageMarketplaces
            setViewState={setViewState}
            error={error}
            setError={setError}
            setResult={setResult}
            exitState={exitState}
            onManageComplete={markPluginsChanged}
            targetMarketplace={
              viewState.type === 'manage-marketplaces'
                ? viewState.targetMarketplace
                : undefined
            }
            action={
              viewState.type === 'manage-marketplaces'
                ? viewState.action
                : undefined
            }
          />
        </Tab>,
        ...(showCodexApps
          ? [<Tab key="codex-apps" id="codex-apps" title="Codex Apps">
            <ManageCodexApps
              onBack={() => close(undefined, { display: 'skip' })}
              onSearchModeChange={setChildSearchActive}
            />
          </Tab>]
          : []),
        <Tab key="errors" id="errors" title={errorsTabTitle}>
          <ErrorsTabContent
            setViewState={setViewState}
            setActiveTab={setActiveTab}
            markPluginsChanged={markPluginsChanged}
          />
        </Tab>,
        ]}
      </Tabs>
    </Pane>
  )
}
