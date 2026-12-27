import figures from 'figures'
import * as React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ConfigurableShortcutHint } from '../../components/ConfigurableShortcutHint.js'
import { Byline } from '../../components/design-system/Byline.js'
import { SearchBox } from '../../components/SearchBox.js'
import { useSearchInput } from '../../hooks/useSearchInput.js'
import { useIsInsideModal, useModalOrTerminalSize } from '../../context/modalContext.js'
import { useTerminalSize } from '../../hooks/useTerminalSize.js'
// eslint-disable-next-line custom-rules/prefer-use-keybindings -- useInput needed for raw search mode text input
import { Box, Text, useInput, useTerminalFocus } from '../../ink.js'
import {
  useKeybinding,
  useKeybindings,
} from '../../keybindings/useKeybinding.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { count } from '../../utils/array.js'
import { errorMessage } from '../../utils/errors.js'
import {
  installPluginFromDirectSpec,
  isDirectInstallSpec,
} from '../../utils/plugins/directInstall.js'
import { formatInstallCount } from '../../utils/plugins/installCounts.js'
import { isPluginGloballyInstalled } from '../../utils/plugins/installedPluginsManager.js'
import {
  createPluginId,
  detectEmptyMarketplaceReason,
  type EmptyMarketplaceReason,
  formatMarketplaceLoadingErrors,
  loadMarketplacesWithGracefulDegradation,
} from '../../utils/plugins/marketplaceHelpers.js'
import { loadKnownMarketplacesConfig } from '../../utils/plugins/marketplaceManager.js'
import { ESONHUGH_MARKETPLACE_NAME } from '../../utils/plugins/esonhughMarketplace.js'
import { isPluginBlockedByPolicy } from '../../utils/plugins/pluginPolicy.js'
import { truncateToWidth } from '../../utils/truncate.js'
import {
  fetchAndSortPluginsByPopularity,
  type InstallablePlugin,
  installSelectedPluginsBatch,
  installSinglePluginFromDetails,
  PluginDetailsView,
  PluginInstalledOptionsView,
  usePluginDetailsNavigation,
} from './pluginDetailsHelpers.js'
import type { ViewState as ParentViewState } from './types.js'
import { usePagination } from './usePagination.js'

type Props = {
  error: string | null
  setError: (error: string | null) => void
  result: string | null
  setResult: (result: string | null) => void
  setViewState: (state: ParentViewState) => void
  onInstallComplete?: () => void | Promise<void>
  onSearchModeChange?: (isActive: boolean) => void
  targetPlugin?: string
}

type ViewState =
  | 'plugin-list'
  | 'plugin-details'
  | { type: 'plugin-options'; plugin: LoadedPlugin; pluginId: string }

export function DiscoverPlugins({
  error,
  setError,
  result: _result,
  setResult,
  setViewState: setParentViewState,
  onInstallComplete,
  onSearchModeChange,
  targetPlugin,
}: Props): React.ReactNode {
  // View state
  const [viewState, setViewState] = useState<ViewState>('plugin-list')
  const [selectedPlugin, setSelectedPlugin] =
    useState<InstallablePlugin | null>(null)

  // Data state
  const [availablePlugins, setAvailablePlugins] = useState<InstallablePlugin[]>(
    [],
  )
  const [loading, setLoading] = useState(true)
  const [installCounts, setInstallCounts] = useState<Map<
    string,
    number
  > | null>(null)

  // Direct install from search query state
  const [directInstallingSpec, setDirectInstallingSpec] = useState<
    string | null
  >(null)
  const [directInstallProgress, setDirectInstallProgress] = useState('')
  const [directInstallError, setDirectInstallError] = useState<string | null>(
    null,
  )
  const lastSearchExitKeyRef = useRef<'return' | 'down' | null>(null)
  const directInstallCandidateRef = useRef<string | null>(null)

  const handleDirectInstall = useCallback(
    async (rawSpec: string) => {
      const spec = rawSpec.trim()
      if (!spec || directInstallingSpec) return
      setDirectInstallingSpec(spec)
      setDirectInstallProgress('')
      setDirectInstallError(null)
      try {
        const res = await installPluginFromDirectSpec(spec, {
          onProgress: setDirectInstallProgress,
        })
        if (res.outcome === 'installed') {
          setDirectInstallingSpec(null)
          setResult(res.message)
          if (onInstallComplete) {
            await onInstallComplete()
          }
          setParentViewState({ type: 'menu' })
          return
        }
        if (res.outcome === 'browse-marketplace') {
          setDirectInstallingSpec(null)
          if (res.marketplaceAdded && onInstallComplete) {
            await onInstallComplete()
          }
          setParentViewState({
            type: 'browse-marketplace',
            targetMarketplace: res.marketplaceName,
            targetPlugin: res.targetPlugin,
          })
          return
        }
        setDirectInstallingSpec(null)
        setDirectInstallError(res.message)
      } catch (err) {
        setDirectInstallingSpec(null)
        setDirectInstallError(errorMessage(err))
      }
    },
    [directInstallingSpec, onInstallComplete, setParentViewState, setResult],
  )

  // Search state
  const [isSearchMode, setIsSearchModeRaw] = useState(false)
  const setIsSearchMode = useCallback(
    (active: boolean) => {
      setIsSearchModeRaw(active)
      onSearchModeChange?.(active)
    },
    [onSearchModeChange],
  )
  useInput(
    (_input, key) => {
      if (key.return) {
        lastSearchExitKeyRef.current = 'return'
      } else if (key.downArrow) {
        lastSearchExitKeyRef.current = 'down'
      } else {
        lastSearchExitKeyRef.current = null
      }
    },
    { isActive: viewState === 'plugin-list' && isSearchMode && !loading },
  )
  const {
    query: searchQuery,
    setQuery: setSearchQuery,
    cursorOffset: searchCursorOffset,
  } = useSearchInput({
    isActive: viewState === 'plugin-list' && isSearchMode && !loading,
    onExit: () => {
      const exitKey = lastSearchExitKeyRef.current
      lastSearchExitKeyRef.current = null
      setIsSearchMode(false)
      if (exitKey === 'return' && directInstallCandidateRef.current) {
        void handleDirectInstall(directInstallCandidateRef.current)
      }
    },
    onEscapeEmpty: () => {
      setIsSearchMode(false)
      setParentViewState({ type: 'menu' })
    },
  })
  const isTerminalFocused = useTerminalFocus()
  const insideModal = useIsInsideModal()
  const { columns: terminalWidth } = useModalOrTerminalSize(useTerminalSize())

  // Like 2.1.311: with two or more marketplaces, ctrl+s cycles a filter
  // row of "All" plus each marketplace, largest first.
  const [marketplaceFilter, setMarketplaceFilter] = useState<string | null>(
    null,
  )
  const marketplaceTabs = useMemo(() => {
    const counts = new Map<string, number>()
    for (const plugin of availablePlugins) {
      counts.set(
        plugin.marketplaceName,
        (counts.get(plugin.marketplaceName) ?? 0) + 1,
      )
    }
    const tabs = [...counts]
      .map(([marketplace, count]) => ({ marketplace, label: marketplace, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    return [
      { marketplace: null, label: 'All', count: availablePlugins.length },
      ...tabs,
    ]
  }, [availablePlugins])
  const showMarketplaceTabs = marketplaceTabs.length > 2

  // Filter plugins based on marketplace and search query
  const filteredPlugins = useMemo(() => {
    const inMarketplace =
      marketplaceFilter === null
        ? availablePlugins
        : availablePlugins.filter(
            plugin => plugin.marketplaceName === marketplaceFilter,
          )
    if (!searchQuery) return inMarketplace
    const lowerQuery = searchQuery.toLowerCase()
    return inMarketplace.filter(
      plugin =>
        plugin.entry.name.toLowerCase().includes(lowerQuery) ||
        plugin.entry.description?.toLowerCase().includes(lowerQuery) ||
        plugin.marketplaceName.toLowerCase().includes(lowerQuery),
    )
  }, [availablePlugins, marketplaceFilter, searchQuery])

  const trimmedSearchQuery = searchQuery.trim()
  const directInstallSpec =
    filteredPlugins.length === 0 && isDirectInstallSpec(trimmedSearchQuery)
      ? trimmedSearchQuery
      : null
  directInstallCandidateRef.current = directInstallSpec

  // Selection state
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [selectedForInstall, setSelectedForInstall] = useState<Set<string>>(
    new Set(),
  )
  const [installingPlugins, setInstallingPlugins] = useState<Set<string>>(
    new Set(),
  )

  // Pagination for plugin list (continuous scrolling)
  const pagination = usePagination<InstallablePlugin>({
    totalItems: filteredPlugins.length,
    selectedIndex,
  })

  // Reset selection when search query changes
  useEffect(() => {
    setSelectedIndex(0)
    setDirectInstallError(null)
  }, [searchQuery])

  // Details view state
  const [detailsMenuIndex, setDetailsMenuIndex] = useState(0)
  const [isInstalling, setIsInstalling] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)

  // Warning state for non-critical errors
  const [warning, setWarning] = useState<string | null>(null)

  // Empty state reason
  const [emptyReason, setEmptyReason] = useState<EmptyMarketplaceReason | null>(
    null,
  )

  // Load all plugins from all marketplaces
  useEffect(() => {
    async function loadAllPlugins() {
      try {
        const config = await loadKnownMarketplacesConfig()

        // Load marketplaces with graceful degradation
        const { marketplaces, failures } =
          await loadMarketplacesWithGracefulDegradation(config)

        // Collect all plugins from all marketplaces
        const allPlugins: InstallablePlugin[] = []

        for (const { name, data: marketplace } of marketplaces) {
          if (marketplace) {
            for (const entry of marketplace.plugins) {
              const pluginId = createPluginId(entry.name, name)
              allPlugins.push({
                entry,
                marketplaceName: name,
                pluginId,
                // Only block when globally installed (user/managed scope).
                // Project/local-scope installs don't block — user may want to
                // promote to user scope so it's available everywhere (gh-29997).
                isInstalled: isPluginGloballyInstalled(pluginId),
              })
            }
          }
        }

        // Filter out installed and policy-blocked plugins
        const uninstalledPlugins = allPlugins.filter(
          p => !p.isInstalled && !isPluginBlockedByPolicy(p.pluginId),
        )

        setInstallCounts(
          await fetchAndSortPluginsByPopularity(uninstalledPlugins),
        )

        setAvailablePlugins(uninstalledPlugins)

        // Detect empty reason if no plugins available
        const configuredCount = Object.keys(config).length
        if (uninstalledPlugins.length === 0) {
          const reason = await detectEmptyMarketplaceReason({
            configuredMarketplaceCount: configuredCount,
            failedMarketplaceCount: failures.length,
          })
          setEmptyReason(reason)
        }

        // Handle marketplace loading errors/warnings
        const successCount = count(marketplaces, m => m.data !== null)
        const errorResult = formatMarketplaceLoadingErrors(
          failures,
          successCount,
        )
        if (errorResult) {
          if (errorResult.type === 'warning') {
            setWarning(errorResult.message + '. Showing available plugins.')
          } else {
            throw new Error(errorResult.message)
          }
        }

        // Handle targetPlugin - navigate directly to plugin details
        // Search in allPlugins (before filtering) to handle installed plugins gracefully
        if (targetPlugin) {
          const foundPlugin = allPlugins.find(
            p => p.entry.name === targetPlugin,
          )

          if (foundPlugin) {
            if (foundPlugin.isInstalled) {
              setError(
                `Plugin '${foundPlugin.pluginId}' is already installed. Use '/plugin' to manage existing plugins.`,
              )
            } else {
              setSelectedPlugin(foundPlugin)
              setViewState('plugin-details')
            }
          } else {
            setError(`Plugin "${targetPlugin}" not found in any marketplace`)
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load plugins')
      } finally {
        setLoading(false)
      }
    }
    void loadAllPlugins()
  }, [setError, targetPlugin])

  // Install selected plugins
  const installSelectedPlugins = async () => {
    if (selectedForInstall.size === 0) return
    await installSelectedPluginsBatch({
      pluginsToInstall: availablePlugins.filter(p =>
        selectedForInstall.has(p.pluginId),
      ),
      setInstallingPlugins,
      setSelectedForInstall,
      setResult,
      setError,
      onInstallComplete,
      setParentViewState,
    })
  }

  // Install single plugin from details view
  const handleSinglePluginInstall = async (
    plugin: InstallablePlugin,
    scope: 'user' | 'project' | 'local' = 'user',
  ) => {
    await installSinglePluginFromDetails({
      plugin,
      scope,
      setIsInstalling,
      setInstallError,
      onShowOptions: (loaded, pluginId) =>
        setViewState({ type: 'plugin-options', plugin: loaded, pluginId }),
      setResult,
      onInstallComplete,
      setParentViewState,
    })
  }

  // Handle error state
  useEffect(() => {
    if (error) {
      setResult(error)
    }
  }, [error, setResult])

  // Escape in plugin-details view - go back to plugin-list
  useKeybinding(
    'confirm:no',
    () => {
      setViewState('plugin-list')
      setSelectedPlugin(null)
    },
    {
      context: 'Confirmation',
      isActive: viewState === 'plugin-details',
    },
  )

  // Escape in plugin-list view (not search mode) - clear active filter first, then exit to parent menu
  useKeybinding(
    'confirm:no',
    () => {
      if (searchQuery.length > 0) {
        setSearchQuery('')
        return
      }
      setParentViewState({ type: 'menu' })
    },
    {
      context: 'Confirmation',
      isActive: viewState === 'plugin-list' && !isSearchMode,
    },
  )

  // Handle entering search mode (non-escape keys)
  useInput(
    (input, _key) => {
      const keyIsNotCtrlOrMeta = !_key.ctrl && !_key.meta
      if (!isSearchMode) {
        // Enter search mode with '/' or any printable character
        if (input.startsWith('/') && keyIsNotCtrlOrMeta) {
          setIsSearchMode(true)
          setSearchQuery(input.slice(1))
        } else if (
          keyIsNotCtrlOrMeta &&
          input.length > 0 &&
          !/^\s+$/.test(input) &&
          // Don't enter search mode for navigation keys
          input !== 'j' &&
          input !== 'k' &&
          (input !== 'i' || selectedForInstall.size === 0)
        ) {
          setIsSearchMode(true)
          setSearchQuery(input)
        }
      }
    },
    { isActive: viewState === 'plugin-list' && !loading },
  )

  // Plugin-list navigation (non-search mode)
  useKeybindings(
    {
      'select:previous': () => {
        if (selectedIndex === 0) {
          setIsSearchMode(true)
        } else {
          pagination.handleSelectionChange(selectedIndex - 1, setSelectedIndex)
        }
      },
      'select:next': () => {
        if (selectedIndex < filteredPlugins.length - 1) {
          pagination.handleSelectionChange(selectedIndex + 1, setSelectedIndex)
        }
      },
      'select:accept': () => {
        if (filteredPlugins.length === 0 && directInstallSpec) {
          void handleDirectInstall(directInstallSpec)
        } else if (
          selectedIndex === filteredPlugins.length &&
          selectedForInstall.size > 0
        ) {
          void installSelectedPlugins()
        } else if (selectedIndex < filteredPlugins.length) {
          const plugin = filteredPlugins[selectedIndex]
          if (plugin) {
            if (plugin.isInstalled) {
              setParentViewState({
                type: 'manage-plugins',
                targetPlugin: plugin.entry.name,
                targetMarketplace: plugin.marketplaceName,
              })
            } else {
              setSelectedPlugin(plugin)
              setViewState('plugin-details')
              setDetailsMenuIndex(0)
              setInstallError(null)
            }
          }
        }
      },
    },
    {
      context: 'Select',
      isActive: viewState === 'plugin-list' && !isSearchMode,
    },
  )

  useKeybindings(
    {
      'plugin:toggle': () => {
        if (selectedIndex < filteredPlugins.length) {
          const plugin = filteredPlugins[selectedIndex]
          if (plugin && !plugin.isInstalled) {
            const newSelection = new Set(selectedForInstall)
            if (newSelection.has(plugin.pluginId)) {
              newSelection.delete(plugin.pluginId)
            } else {
              newSelection.add(plugin.pluginId)
            }
            setSelectedForInstall(newSelection)
          }
        }
      },
      'plugin:install': () => {
        if (selectedForInstall.size > 0) {
          void installSelectedPlugins()
        }
      },
    },
    {
      context: 'Plugin',
      isActive: viewState === 'plugin-list' && !isSearchMode,
    },
  )

  useKeybindings(
    {
      'plugin:cycleMarketplace': () => {
        const index = marketplaceTabs.findIndex(
          tab => tab.marketplace === marketplaceFilter,
        )
        setMarketplaceFilter(
          marketplaceTabs[(index + 1) % marketplaceTabs.length]?.marketplace ??
            null,
        )
        setSelectedIndex(0)
      },
    },
    {
      context: 'Plugin',
      isActive: viewState === 'plugin-list' && !loading && showMarketplaceTabs,
    },
  )

  usePluginDetailsNavigation({
    isActive: viewState === 'plugin-details',
    selectedPlugin,
    detailsMenuIndex,
    setDetailsMenuIndex,
    onInstall: handleSinglePluginInstall,
    onBack: () => {
      setViewState('plugin-list')
      setSelectedPlugin(null)
    },
  })

  if (typeof viewState === 'object' && viewState.type === 'plugin-options') {
    return (
      <PluginInstalledOptionsView
        plugin={viewState.plugin}
        pluginId={viewState.pluginId}
        setResult={setResult}
        onInstallComplete={onInstallComplete}
        setParentViewState={setParentViewState}
      />
    )
  }

  // Loading state
  if (loading) {
    return <Text>Loading…</Text>
  }

  // Error state
  if (error) {
    return <Text color="error">{error}</Text>
  }

  // Plugin details view
  if (viewState === 'plugin-details' && selectedPlugin) {
    return (
      <PluginDetailsView
        plugin={selectedPlugin}
        detailsMenuIndex={detailsMenuIndex}
        isInstalling={isInstalling}
        installError={installError}
        heading="Plugin details"
        showMarketplaceSubtitle
      />
    )
  }

  const renderDirectInstallRow = (spec: string): React.ReactNode => (
    <Box marginBottom={1}>
      {directInstallingSpec ? (
        <Text>
          {figures.ellipsis} Installing {spec}
          {directInstallProgress ? ` (${directInstallProgress})` : ''}…
        </Text>
      ) : (
        <Text color={!isSearchMode ? 'suggestion' : undefined}>
          {figures.pointer} Install <Text bold>{spec}</Text>
          <Text dimColor> (user scope · press Enter)</Text>
        </Text>
      )}
    </Box>
  )

  // Empty state — keep <SearchBox> rendered so users can type a direct git URL,
  // owner/repo, or plugin@marketplace even before any marketplace plugins exist.
  if (availablePlugins.length === 0) {
    return (
      <Box flexDirection="column">
        <Box>
          <Text bold>Discover plugins</Text>
        </Box>
        <Box marginBottom={1}>
          <SearchBox
            query={searchQuery}
            isFocused={isSearchMode}
            isTerminalFocused={isTerminalFocused}
            width={terminalWidth - (insideModal ? 2 : 4)}
            cursorOffset={searchCursorOffset}
          />
        </Box>
        {directInstallSpec ? (
          renderDirectInstallRow(directInstallSpec)
        ) : searchQuery ? (
          <Box marginBottom={1}>
            <Text dimColor>No plugins match &quot;{searchQuery}&quot;</Text>
          </Box>
        ) : (
          <EmptyStateMessage reason={emptyReason} />
        )}
        {directInstallError && (
          <Box marginTop={1}>
            <Text color="error">
              {figures.cross} {directInstallError}
            </Text>
          </Box>
        )}
        <Box marginTop={1}>
          <Text dimColor italic>
            <Byline>
              <Text>Type git URL or owner/repo to install</Text>
              {directInstallSpec && (
                <ConfigurableShortcutHint
                  action="select:accept"
                  context="Select"
                  fallback="Enter"
                  description="install"
                />
              )}
              <ConfigurableShortcutHint
                action="confirm:no"
                context="Confirmation"
                fallback="Esc"
                description={searchQuery.length > 0 ? 'clear' : 'go back'}
              />
            </Byline>
          </Text>
        </Box>
      </Box>
    )
  }

  // Get visible plugins from pagination
  const visiblePlugins = pagination.getVisibleItems(filteredPlugins)

  return (
    <Box flexDirection="column">
      <Box>
        <Text bold>Discover plugins</Text>
        {pagination.needsPagination && (
          <Text dimColor>
            {' '}
            ({pagination.scrollPosition.current}/
            {pagination.scrollPosition.total})
          </Text>
        )}
      </Box>

      {/* Search box */}
      <Box marginBottom={showMarketplaceTabs ? 0 : 1}>
        <SearchBox
          query={searchQuery}
          isFocused={isSearchMode}
          isTerminalFocused={isTerminalFocused}
          width={terminalWidth - (insideModal ? 2 : 4)}
          cursorOffset={searchCursorOffset}
        />
      </Box>

      {showMarketplaceTabs && (
        <Box marginBottom={1} marginLeft={1}>
          <Text>
            {visibleMarketplaceTabs(marketplaceTabs, marketplaceFilter).map(
              (tab, i) => {
                const active = tab.marketplace === marketplaceFilter
                return (
                  <Text key={tab.marketplace ?? ''}>
                    {i > 0 && <Text dimColor> · </Text>}
                    <Text
                      bold={active}
                      color={active ? 'suggestion' : undefined}
                      dimColor={!active}
                    >
                      {tab.label} {tab.count}
                    </Text>
                  </Text>
                )
              },
            )}
            {marketplaceTabs.length > MAX_MARKETPLACE_TABS && (
              <Text dimColor>
                {' '}
                · +{marketplaceTabs.length - MAX_MARKETPLACE_TABS} more
              </Text>
            )}
            <Text dimColor>
              {'  '}
              <ConfigurableShortcutHint
                action="plugin:cycleMarketplace"
                context="Plugin"
                fallback="ctrl+s"
                description="filter by marketplace"
                parens
              />
            </Text>
          </Text>
        </Box>
      )}

      {/* Warning banner */}
      {warning && (
        <Box marginBottom={1}>
          <Text color="warning">
            {figures.warning} {warning}
          </Text>
        </Box>
      )}

      {/* Direct install option or no search results */}
      {filteredPlugins.length === 0 && directInstallSpec ? (
        renderDirectInstallRow(directInstallSpec)
      ) : (
        filteredPlugins.length === 0 &&
        searchQuery && (
          <Box marginBottom={1}>
            <Text dimColor>No plugins match &quot;{searchQuery}&quot;</Text>
          </Box>
        )
      )}

      {/* Scroll up indicator */}
      {pagination.scrollPosition.canScrollUp && (
        <Box>
          <Text dimColor> {figures.arrowUp} more above</Text>
        </Box>
      )}

      {/* Plugin list - use startIndex in key to force re-render on scroll */}
      {visiblePlugins.map((plugin, visibleIndex) => {
        const actualIndex = pagination.toActualIndex(visibleIndex)
        const isSelected = selectedIndex === actualIndex
        const isSelectedForInstall = selectedForInstall.has(plugin.pluginId)
        const isInstallingThis = installingPlugins.has(plugin.pluginId)
        const isLast = visibleIndex === visiblePlugins.length - 1

        return (
          <Box
            key={`${pagination.startIndex}-${plugin.pluginId}`}
            flexDirection="column"
            marginBottom={isLast && !error ? 0 : 1}
          >
            <Box>
              <Text
                color={isSelected && !isSearchMode ? 'suggestion' : undefined}
              >
                {isSelected && !isSearchMode ? figures.pointer : ' '}{' '}
              </Text>
              <Text>
                {isInstallingThis
                  ? figures.ellipsis
                  : isSelectedForInstall
                    ? figures.radioOn
                    : figures.radioOff}{' '}
                {plugin.entry.name}
                <Text dimColor> · {plugin.marketplaceName}</Text>
                {plugin.entry.tags?.includes('community-managed') && (
                  <Text dimColor> [Community Managed]</Text>
                )}
                {installCounts &&
                  plugin.marketplaceName === ESONHUGH_MARKETPLACE_NAME && (
                    <Text dimColor>
                      {' · '}
                      {formatInstallCount(
                        installCounts.get(plugin.pluginId) ?? 0,
                      )}{' '}
                      installs
                    </Text>
                  )}
              </Text>
            </Box>
            {plugin.entry.description && (
              <Box marginLeft={4}>
                <Text dimColor>
                  {truncateToWidth(plugin.entry.description, 60)}
                </Text>
              </Box>
            )}
          </Box>
        )
      })}

      {/* Scroll down indicator */}
      {pagination.scrollPosition.canScrollDown && (
        <Box>
          <Text dimColor> {figures.arrowDown} more below</Text>
        </Box>
      )}

      {/* Error messages */}
      {(error || directInstallError) && (
        <Box marginTop={1}>
          <Text color="error">
            {figures.cross} {error ?? directInstallError}
          </Text>
        </Box>
      )}

      <DiscoverPluginsKeyHint
        hasSelection={selectedForInstall.size > 0}
        canToggle={
          selectedIndex < filteredPlugins.length &&
          !filteredPlugins[selectedIndex]?.isInstalled
        }
        hasSearchQuery={searchQuery.length > 0}
      />
    </Box>
  )
}

function DiscoverPluginsKeyHint({
  hasSelection,
  canToggle,
  hasSearchQuery,
}: {
  hasSelection: boolean
  canToggle: boolean
  hasSearchQuery: boolean
}): React.ReactNode {
  return (
    <Box marginTop={1}>
      <Text dimColor italic>
        <Byline>
          {hasSelection && (
            <ConfigurableShortcutHint
              action="plugin:install"
              context="Plugin"
              fallback="i"
              description="install"
              bold
            />
          )}
          <Text>Type to search</Text>
          {canToggle && (
            <ConfigurableShortcutHint
              action="plugin:toggle"
              context="Plugin"
              fallback="Space"
              description="toggle"
            />
          )}
          <ConfigurableShortcutHint
            action="select:accept"
            context="Select"
            fallback="Enter"
            description="view"
          />
          <ConfigurableShortcutHint
            action="confirm:no"
            context="Confirmation"
            fallback="Esc"
            description={hasSearchQuery ? 'clear' : 'go back'}
          />
        </Byline>
      </Text>
    </Box>
  )
}

/**
 * Context-aware empty state message for the Discover screen
 */
function EmptyStateMessage({
  reason,
}: {
  reason: EmptyMarketplaceReason | null
}): React.ReactNode {
  switch (reason) {
    case 'git-not-installed':
      return (
        <>
          <Text dimColor>Git is required to install marketplaces.</Text>
          <Text dimColor>Please install git and restart Claude Code.</Text>
        </>
      )
    case 'all-blocked-by-policy':
      return (
        <>
          <Text dimColor>
            Your organization policy does not allow any external marketplaces.
          </Text>
          <Text dimColor>Contact your administrator.</Text>
        </>
      )
    case 'policy-restricts-sources':
      return (
        <>
          <Text dimColor>
            Your organization restricts which marketplaces can be added.
          </Text>
          <Text dimColor>
            Switch to the Marketplaces tab to view allowed sources.
          </Text>
        </>
      )
    case 'all-marketplaces-failed':
      return (
        <>
          <Text dimColor>Failed to load marketplace data.</Text>
          <Text dimColor>Check your network connection.</Text>
        </>
      )
    case 'all-plugins-installed':
      return (
        <>
          <Text dimColor>All available plugins are already installed.</Text>
          <Text dimColor>
            Check for new plugins later or add more marketplaces.
          </Text>
        </>
      )
    case 'no-marketplaces-configured':
    default:
      return (
        <>
          <Text dimColor>No plugins available.</Text>
          <Text dimColor>
            Add a marketplace first using the Marketplaces tab.
          </Text>
        </>
      )
  }
}

const MAX_MARKETPLACE_TABS = 4

// The first four tabs, with the active one swapped into the last slot when it
// would be hidden.
export function visibleMarketplaceTabs<T extends { marketplace: string | null }>(
  tabs: T[],
  active: string | null,
): T[] {
  const shown = tabs.slice(0, MAX_MARKETPLACE_TABS)
  const current = tabs.find(tab => tab.marketplace === active)
  if (current && !shown.includes(current)) shown[shown.length - 1] = current
  return shown
}
