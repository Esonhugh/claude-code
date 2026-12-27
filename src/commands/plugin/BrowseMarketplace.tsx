import figures from 'figures'
import * as React from 'react'
import { useEffect, useState } from 'react'
import { ConfigurableShortcutHint } from '../../components/ConfigurableShortcutHint.js'
import { Byline } from '../../components/design-system/Byline.js'
// eslint-disable-next-line custom-rules/prefer-use-keybindings -- marketplace auto-update uses a local raw shortcut
import { Box, Text, useInput } from '../../ink.js'
import {
  useKeybinding,
  useKeybindings,
} from '../../keybindings/useKeybinding.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { count } from '../../utils/array.js'
import { formatInstallCount } from '../../utils/plugins/installCounts.js'
import { shouldSkipPluginAutoupdate } from '../../utils/config.js'
import {
  isPluginGloballyInstalled,
  isPluginInstalled,
} from '../../utils/plugins/installedPluginsManager.js'
import {
  createPluginId,
  formatMarketplaceLoadingErrors,
  getMarketplaceSourceDisplay,
  loadMarketplacesWithGracefulDegradation,
} from '../../utils/plugins/marketplaceHelpers.js'
import {
  getMarketplace,
  loadKnownMarketplacesConfig,
  setMarketplaceAutoUpdate,
} from '../../utils/plugins/marketplaceManager.js'
import { ESONHUGH_MARKETPLACE_NAME } from '../../utils/plugins/esonhughMarketplace.js'
import { isMarketplaceAutoUpdate } from '../../utils/plugins/schemas.js'
import { isPluginBlockedByPolicy } from '../../utils/plugins/pluginPolicy.js'
import { plural } from '../../utils/stringUtils.js'
import { truncateToWidth } from '../../utils/truncate.js'
import {
  fetchAndSortPluginsByPopularity,
  type InstallablePlugin,
  installSelectedPluginsBatch,
  installSinglePluginFromDetails,
  PluginDetailsView,
  PluginInstalledOptionsView,
  PluginSelectionKeyHint,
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
  targetMarketplace?: string
  targetPlugin?: string
}

type ViewState =
  | 'marketplace-list'
  | 'plugin-list'
  | 'plugin-details'
  | { type: 'plugin-options'; plugin: LoadedPlugin; pluginId: string }

type MarketplaceInfo = {
  name: string
  totalPlugins: number
  installedCount: number
  source?: string
  autoUpdate?: boolean
}

export function BrowseMarketplace({
  error,
  setError,
  result: _result,
  setResult,
  setViewState: setParentViewState,
  onInstallComplete,
  targetMarketplace,
  targetPlugin,
}: Props): React.ReactNode {
  // View state
  const [viewState, setViewState] = useState<ViewState>('marketplace-list')
  const [selectedMarketplace, setSelectedMarketplace] = useState<string | null>(
    null,
  )
  const [selectedPlugin, setSelectedPlugin] =
    useState<InstallablePlugin | null>(null)

  // Data state
  const [marketplaces, setMarketplaces] = useState<MarketplaceInfo[]>([])
  const [availablePlugins, setAvailablePlugins] = useState<InstallablePlugin[]>(
    [],
  )
  const [loading, setLoading] = useState(true)
  const [installCounts, setInstallCounts] = useState<Map<
    string,
    number
  > | null>(null)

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
    totalItems: availablePlugins.length,
    selectedIndex,
  })

  // Details view state
  const [detailsMenuIndex, setDetailsMenuIndex] = useState(0)
  const [isInstalling, setIsInstalling] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)

  // Warning state for non-critical errors (e.g., some marketplaces failed to load)
  const [warning, setWarning] = useState<string | null>(null)

  // Handle escape to go back - viewState-dependent navigation
  const handleBack = React.useCallback(() => {
    if (viewState === 'plugin-list') {
      // If navigated directly to a specific marketplace via targetMarketplace,
      // go back to manage-marketplaces showing that marketplace's details
      if (targetMarketplace) {
        setParentViewState({
          type: 'manage-marketplaces',
          targetMarketplace,
        })
      } else if (marketplaces.length === 1) {
        // If there's only one marketplace, skip the marketplace-list view
        // since we auto-navigated past it on load
        setParentViewState({ type: 'menu' })
      } else {
        setViewState('marketplace-list')
        setSelectedMarketplace(null)
        setSelectedForInstall(new Set())
      }
    } else if (viewState === 'plugin-details') {
      setViewState('plugin-list')
      setSelectedPlugin(null)
    } else {
      // At root level (marketplace-list), exit the plugin menu
      setParentViewState({ type: 'menu' })
    }
  }, [viewState, targetMarketplace, setParentViewState, marketplaces.length])

  useKeybinding('confirm:no', handleBack, { context: 'Confirmation' })

  // Load marketplaces and count installed plugins
  useEffect(() => {
    async function loadMarketplaceData() {
      try {
        const config = await loadKnownMarketplacesConfig()

        // Load marketplaces with graceful degradation
        const { marketplaces, failures } =
          await loadMarketplacesWithGracefulDegradation(config)

        const marketplaceInfos: MarketplaceInfo[] = []
        for (const {
          name,
          config: marketplaceConfig,
          data: marketplace,
        } of marketplaces) {
          if (marketplace) {
            // Count how many plugins from this marketplace are installed
            const installedFromThisMarketplace = count(
              marketplace.plugins,
              (plugin: { name: string }) =>
                isPluginInstalled(createPluginId(plugin.name, name)),
            )

            marketplaceInfos.push({
              name,
              totalPlugins: marketplace.plugins.length,
              installedCount: installedFromThisMarketplace,
              source: getMarketplaceSourceDisplay(marketplaceConfig.source),
              autoUpdate: isMarketplaceAutoUpdate(name, marketplaceConfig),
            })
          }
        }

        // Sort so the default marketplace is always first
        marketplaceInfos.sort((a, b) => {
          if (a.name === ESONHUGH_MARKETPLACE_NAME) return -1
          if (b.name === ESONHUGH_MARKETPLACE_NAME) return 1
          return a.name.localeCompare(b.name)
        })

        setMarketplaces(marketplaceInfos)

        // Handle marketplace loading errors/warnings
        const successCount = count(marketplaces, m => m.data !== null)
        const errorResult = formatMarketplaceLoadingErrors(
          failures,
          successCount,
        )
        if (errorResult) {
          if (errorResult.type === 'warning') {
            setWarning(
              errorResult.message + '. Showing available marketplaces.',
            )
          } else {
            throw new Error(errorResult.message)
          }
        }

        // Skip marketplace selection if there's only one marketplace
        if (
          marketplaceInfos.length === 1 &&
          !targetMarketplace &&
          !targetPlugin
        ) {
          const singleMarketplace = marketplaceInfos[0]
          if (singleMarketplace) {
            setSelectedMarketplace(singleMarketplace.name)
            setViewState('plugin-list')
          }
        }

        // Handle targetMarketplace and targetPlugin after marketplaces are loaded
        if (targetPlugin) {
          // Search for the plugin across all marketplaces
          let foundPlugin: InstallablePlugin | null = null
          let foundMarketplace: string | null = null

          for (const [name] of Object.entries(config)) {
            const marketplace = await getMarketplace(name)
            if (marketplace) {
              const plugin = marketplace.plugins.find(
                p => p.name === targetPlugin,
              )
              if (plugin) {
                const pluginId = createPluginId(plugin.name, name)
                foundPlugin = {
                  entry: plugin,
                  marketplaceName: name,
                  pluginId,
                  // isPluginGloballyInstalled: only block when user/managed scope
                  // exists (nothing to add). Project/local-scope installs don't
                  // block — user may want to promote to user scope (gh-29997).
                  isInstalled: isPluginGloballyInstalled(pluginId),
                }
                foundMarketplace = name
                break
              }
            }
          }

          if (foundPlugin && foundMarketplace) {
            // Block only on global (user/managed) install — project/local scope
            // means the user might still want to add a user-scope entry so the
            // plugin is available in other projects (gh-29997, gh-29240, gh-29392).
            // The plugin-details view offers all three scope options; the backend
            // (installPluginOp → addInstalledPlugin) already supports multiple
            // scope entries per plugin.
            const pluginId = foundPlugin.pluginId
            const globallyInstalled = isPluginGloballyInstalled(pluginId)

            if (globallyInstalled) {
              setError(
                `Plugin '${pluginId}' is already installed globally. Use '/plugin' to manage existing plugins.`,
              )
            } else {
              // Navigate to the plugin details view
              setSelectedMarketplace(foundMarketplace)
              setSelectedPlugin(foundPlugin)
              setViewState('plugin-details')
            }
          } else {
            setError(`Plugin "${targetPlugin}" not found in any marketplace`)
          }
        } else if (targetMarketplace) {
          // Navigate directly to the specified marketplace
          const marketplaceExists = marketplaceInfos.some(
            m => m.name === targetMarketplace,
          )
          if (marketplaceExists) {
            setSelectedMarketplace(targetMarketplace)
            setViewState('plugin-list')
          } else {
            setError(`Marketplace "${targetMarketplace}" not found`)
          }
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed to load marketplaces',
        )
      } finally {
        setLoading(false)
      }
    }
    void loadMarketplaceData()
  }, [setError, targetMarketplace, targetPlugin])

  // Load plugins when a marketplace is selected
  useEffect(() => {
    if (!selectedMarketplace) return

    let cancelled = false

    async function loadPluginsForMarketplace(marketplaceName: string) {
      setLoading(true)
      try {
        const marketplace = await getMarketplace(marketplaceName)
        if (cancelled) return
        if (!marketplace) {
          throw new Error(`Failed to load marketplace: ${marketplaceName}`)
        }

        // Filter out already installed plugins
        const installablePlugins: InstallablePlugin[] = []
        for (const entry of marketplace.plugins) {
          const pluginId = createPluginId(entry.name, marketplaceName)
          if (isPluginBlockedByPolicy(pluginId)) continue
          installablePlugins.push({
            entry,
            marketplaceName: marketplaceName,
            pluginId,
            // Only mark as "installed" when globally scoped (user/managed).
            // Project/local installs don't block — user can add user scope
            // via the plugin-details view (gh-29997).
            isInstalled: isPluginGloballyInstalled(pluginId),
          })
        }

        const counts = await fetchAndSortPluginsByPopularity(
          installablePlugins,
          () => cancelled,
        )
        if (cancelled) return
        setInstallCounts(counts)

        setAvailablePlugins(installablePlugins)
        setSelectedIndex(0)
        setSelectedForInstall(new Set())
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Failed to load plugins')
      } finally {
        setLoading(false)
      }
    }

    void loadPluginsForMarketplace(selectedMarketplace)
    return () => {
      cancelled = true
    }
  }, [selectedMarketplace, setError])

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

  const handleToggleMarketplaceAutoUpdate = React.useCallback(
    async (marketplaceName: string | null) => {
      if (!marketplaceName || shouldSkipPluginAutoupdate()) return
      const marketplace = marketplaces.find(m => m.name === marketplaceName)
      if (!marketplace) return

      const autoUpdate = !marketplace.autoUpdate
      try {
        await setMarketplaceAutoUpdate(marketplace.name, autoUpdate)
        setMarketplaces(prev =>
          prev.map(m =>
            m.name === marketplace.name ? { ...m, autoUpdate } : m,
          ),
        )
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Failed to update marketplace auto-update setting',
        )
      }
    },
    [marketplaces, setError],
  )

  useInput((input, key) => {
    if (key.escape || shouldSkipPluginAutoupdate()) return
    if (input !== 'u') return

    if (viewState === 'marketplace-list') {
      void handleToggleMarketplaceAutoUpdate(
        marketplaces[selectedIndex]?.name ?? null,
      )
    } else if (viewState === 'plugin-list') {
      void handleToggleMarketplaceAutoUpdate(selectedMarketplace)
    }
  })

  // Handle error state
  useEffect(() => {
    if (error) {
      setResult(error)
    }
  }, [error, setResult])

  // Marketplace-list navigation
  useKeybindings(
    {
      'select:previous': () => {
        if (selectedIndex > 0) {
          setSelectedIndex(selectedIndex - 1)
        }
      },
      'select:next': () => {
        if (selectedIndex < marketplaces.length - 1) {
          setSelectedIndex(selectedIndex + 1)
        }
      },
      'select:accept': () => {
        const marketplace = marketplaces[selectedIndex]
        if (marketplace) {
          setSelectedMarketplace(marketplace.name)
          setViewState('plugin-list')
        }
      },
    },
    { context: 'Select', isActive: viewState === 'marketplace-list' },
  )

  // Plugin-list navigation
  useKeybindings(
    {
      'select:previous': () => {
        if (selectedIndex > 0) {
          pagination.handleSelectionChange(selectedIndex - 1, setSelectedIndex)
        }
      },
      'select:next': () => {
        if (selectedIndex < availablePlugins.length - 1) {
          pagination.handleSelectionChange(selectedIndex + 1, setSelectedIndex)
        }
      },
      'select:accept': () => {
        if (
          selectedIndex === availablePlugins.length &&
          selectedForInstall.size > 0
        ) {
          void installSelectedPlugins()
        } else if (selectedIndex < availablePlugins.length) {
          const plugin = availablePlugins[selectedIndex]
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
    { context: 'Select', isActive: viewState === 'plugin-list' },
  )

  useKeybindings(
    {
      'plugin:toggle': () => {
        if (selectedIndex < availablePlugins.length) {
          const plugin = availablePlugins[selectedIndex]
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
    { context: 'Plugin', isActive: viewState === 'plugin-list' },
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

  // Marketplace selection view
  if (viewState === 'marketplace-list') {
    if (marketplaces.length === 0) {
      return (
        <Box flexDirection="column">
          <Box marginBottom={1}>
            <Text bold>Select marketplace</Text>
          </Box>
          <Text>No marketplaces configured.</Text>
          <Text dimColor>
            Add a marketplace first using {"'Add marketplace'"}.
          </Text>
          <Box marginTop={1} paddingLeft={1}>
            <Text dimColor>
              <ConfigurableShortcutHint
                action="confirm:no"
                context="Confirmation"
                fallback="Esc"
                description="go back"
              />
            </Text>
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text bold>Select marketplace</Text>
        </Box>

        {/* Warning banner for marketplace load failures */}
        {warning && (
          <Box marginBottom={1} flexDirection="column">
            <Text color="warning">
              {figures.warning} {warning}
            </Text>
          </Box>
        )}
        {marketplaces.map((marketplace, index) => (
          <Box
            key={marketplace.name}
            flexDirection="column"
            marginBottom={index < marketplaces.length - 1 ? 1 : 0}
          >
            <Box>
              <Text color={selectedIndex === index ? 'suggestion' : undefined}>
                {selectedIndex === index ? figures.pointer : ' '}{' '}
                {marketplace.name}
              </Text>
            </Box>
            <Box marginLeft={2}>
              <Text dimColor>
                {marketplace.totalPlugins}{' '}
                {plural(marketplace.totalPlugins, 'plugin')} available
                {marketplace.installedCount > 0 &&
                  ` · ${marketplace.installedCount} already installed`}
                {marketplace.source && ` · ${marketplace.source}`}
                {!shouldSkipPluginAutoupdate() &&
                  ` · auto-update ${marketplace.autoUpdate ? 'on' : 'off'}`}
              </Text>
            </Box>
          </Box>
        ))}

        <Box marginTop={1}>
          <Text dimColor italic>
            <Byline>
              <ConfigurableShortcutHint
                action="select:accept"
                context="Select"
                fallback="Enter"
                description="select"
              />
              <ConfigurableShortcutHint
                action="confirm:no"
                context="Confirmation"
                fallback="Esc"
                description="go back"
              />
              {!shouldSkipPluginAutoupdate() && (
                <Text>u toggle auto-update</Text>
              )}
            </Byline>
          </Text>
        </Box>
      </Box>
    )
  }

  // Plugin details view
  if (viewState === 'plugin-details' && selectedPlugin) {
    return (
      <PluginDetailsView
        plugin={selectedPlugin}
        detailsMenuIndex={detailsMenuIndex}
        isInstalling={isInstalling}
        installError={installError}
        heading="Plugin Details"
        showWillInstall
        footerPaddingLeft={1}
      />
    )
  }

  // Plugin installation view
  if (availablePlugins.length === 0) {
    return (
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text bold>Install plugins</Text>
        </Box>
        <Text dimColor>No new plugins available to install.</Text>
        <Text dimColor>
          All plugins from this marketplace are already installed.
        </Text>
        <Box marginLeft={3}>
          <Text dimColor italic>
            <ConfigurableShortcutHint
              action="confirm:no"
              context="Confirmation"
              fallback="Esc"
              description="go back"
            />
          </Text>
        </Box>
      </Box>
    )
  }

  // Get visible plugins from pagination
  const visiblePlugins = pagination.getVisibleItems(availablePlugins)
  const selectedMarketplaceInfo = marketplaces.find(
    marketplace => marketplace.name === selectedMarketplace,
  )

  return (
    <Box flexDirection="column">
      <Box marginBottom={1} flexDirection="column">
        <Text bold>Install Plugins</Text>
        {selectedMarketplaceInfo && !shouldSkipPluginAutoupdate() && (
          <Text dimColor>
            {selectedMarketplaceInfo.name} auto-update{' '}
            {selectedMarketplaceInfo.autoUpdate ? 'on' : 'off'} · u toggle
          </Text>
        )}
      </Box>

      {/* Scroll up indicator */}
      {pagination.scrollPosition.canScrollUp && (
        <Box>
          <Text dimColor> {figures.arrowUp} more above</Text>
        </Box>
      )}

      {/* Plugin list */}
      {visiblePlugins.map((plugin, visibleIndex) => {
        const actualIndex = pagination.toActualIndex(visibleIndex)
        const isSelected = selectedIndex === actualIndex
        const isSelectedForInstall = selectedForInstall.has(plugin.pluginId)
        const isInstalling = installingPlugins.has(plugin.pluginId)
        const isLast = visibleIndex === visiblePlugins.length - 1

        return (
          <Box
            key={plugin.pluginId}
            flexDirection="column"
            marginBottom={isLast && !error ? 0 : 1}
          >
            <Box>
              <Text color={isSelected ? 'suggestion' : undefined}>
                {isSelected ? figures.pointer : ' '}{' '}
              </Text>
              <Text color={plugin.isInstalled ? 'success' : undefined}>
                {plugin.isInstalled
                  ? figures.tick
                  : isInstalling
                    ? figures.ellipsis
                    : isSelectedForInstall
                      ? figures.radioOn
                      : figures.radioOff}{' '}
                {plugin.entry.name}
                {plugin.entry.category && (
                  <Text dimColor> [{plugin.entry.category}]</Text>
                )}
                {plugin.entry.tags?.includes('community-managed') && (
                  <Text dimColor> [Community Managed]</Text>
                )}
                {plugin.isInstalled && <Text dimColor> (installed)</Text>}
                {installCounts &&
                  selectedMarketplace === ESONHUGH_MARKETPLACE_NAME && (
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
                {plugin.entry.version && (
                  <Text dimColor> · v{plugin.entry.version}</Text>
                )}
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

      {/* Error messages shown in the UI */}
      {error && (
        <Box marginTop={1}>
          <Text color="error">
            {figures.cross} {error}
          </Text>
        </Box>
      )}

      <PluginSelectionKeyHint hasSelection={selectedForInstall.size > 0} />
    </Box>
  )
}
