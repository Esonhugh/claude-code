/**
 * Shared helper functions, hooks, and components for plugin browsing & details views
 *
 * Used by both DiscoverPlugins and BrowseMarketplace components.
 */

import * as React from 'react'
import { ConfigurableShortcutHint } from '../../components/ConfigurableShortcutHint.js'
import { Byline } from '../../components/design-system/Byline.js'
import { Box, Text } from '../../ink.js'
import { useKeybindings } from '../../keybindings/useKeybinding.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { openBrowser } from '../../utils/browser.js'
import { logForDebugging } from '../../utils/debug.js'
import { errorMessage } from '../../utils/errors.js'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import { getInstallCounts } from '../../utils/plugins/installCounts.js'
import { formatFailureDetails } from '../../utils/plugins/marketplaceHelpers.js'
import { installPluginFromMarketplace } from '../../utils/plugins/pluginInstallationHelpers.js'
import type { PluginMarketplaceEntry } from '../../utils/plugins/schemas.js'
import { plural } from '../../utils/stringUtils.js'
import { CommandSourceNotice } from './CommandSourceNotice.js'
import {
  findPluginOptionsTarget,
  PluginOptionsFlow,
} from './PluginOptionsFlow.js'
import { PluginTrustWarning } from './PluginTrustWarning.js'
import type { ViewState as ParentViewState } from './types.js'

/**
 * Represents a plugin available for installation from a marketplace
 */
export type InstallablePlugin = {
  entry: PluginMarketplaceEntry
  marketplaceName: string
  pluginId: string
  isInstalled: boolean
}

/**
 * Menu option for plugin details view
 */
export type PluginDetailsMenuOption = {
  label: string
  action: string
}

/**
 * Extract GitHub repo info from a plugin's source
 */
export function extractGitHubRepo(plugin: InstallablePlugin): string | null {
  const isGitHub =
    plugin.entry.source &&
    typeof plugin.entry.source === 'object' &&
    'source' in plugin.entry.source &&
    plugin.entry.source.source === 'github'

  if (
    isGitHub &&
    typeof plugin.entry.source === 'object' &&
    'repo' in plugin.entry.source
  ) {
    return plugin.entry.source.repo
  }

  return null
}

/**
 * Build menu options for plugin details view with scoped installation options
 */
export function buildPluginDetailsMenuOptions(
  hasHomepage: string | undefined,
  githubRepo: string | null,
): PluginDetailsMenuOption[] {
  const options: PluginDetailsMenuOption[] = [
    { label: 'Install for you (user scope)', action: 'install-user' },
    {
      label: 'Install for all collaborators on this repository (project scope)',
      action: 'install-project',
    },
    {
      label: 'Install for you, in this repo only (local scope)',
      action: 'install-local',
    },
  ]
  if (hasHomepage) {
    options.push({ label: 'Open homepage', action: 'homepage' })
  }
  if (githubRepo) {
    options.push({ label: 'View on GitHub', action: 'github' })
  }
  options.push({ label: 'Back to plugin list', action: 'back' })
  return options
}

/**
 * Fetch install counts and sort plugins in place by popularity descending, then alphabetically.
 */
export async function fetchAndSortPluginsByPopularity(
  plugins: InstallablePlugin[],
  isCancelled?: () => boolean,
): Promise<Map<string, number> | null> {
  try {
    const counts = await getInstallCounts()
    if (isCancelled?.()) return null
    if (counts) {
      plugins.sort((a, b) => {
        const countA = counts.get(a.pluginId) ?? 0
        const countB = counts.get(b.pluginId) ?? 0
        if (countA !== countB) return countB - countA
        return a.entry.name.localeCompare(b.entry.name)
      })
    } else {
      plugins.sort((a, b) => a.entry.name.localeCompare(b.entry.name))
    }
    return counts
  } catch (error) {
    if (isCancelled?.()) return null
    logForDebugging(`Failed to fetch install counts: ${errorMessage(error)}`)
    plugins.sort((a, b) => a.entry.name.localeCompare(b.entry.name))
    return null
  }
}

/**
 * Install a batch of selected plugins at user scope, clear caches, and report results.
 */
export async function installSelectedPluginsBatch({
  pluginsToInstall,
  setInstallingPlugins,
  setSelectedForInstall,
  setResult,
  setError,
  onInstallComplete,
  setParentViewState,
}: {
  pluginsToInstall: InstallablePlugin[]
  setInstallingPlugins: (ids: Set<string>) => void
  setSelectedForInstall: (ids: Set<string>) => void
  setResult: (result: string | null) => void
  setError: (error: string | null) => void
  onInstallComplete?: () => void | Promise<void>
  setParentViewState: (state: ParentViewState) => void
}): Promise<void> {
  setInstallingPlugins(new Set(pluginsToInstall.map(p => p.pluginId)))

  let successCount = 0
  let failureCount = 0
  const failedPlugins: Array<{ name: string; reason: string }> = []

  for (const plugin of pluginsToInstall) {
    const result = await installPluginFromMarketplace({
      pluginId: plugin.pluginId,
      entry: plugin.entry,
      marketplaceName: plugin.marketplaceName,
      scope: 'user',
    })

    if (result.success === true) {
      successCount++
    } else {
      failureCount++
      failedPlugins.push({ name: plugin.entry.name, reason: result.error })
    }
  }

  setInstallingPlugins(new Set())
  setSelectedForInstall(new Set())
  clearAllCaches()

  if (failureCount === 0) {
    setResult(`✓ Installed ${successCount} ${plural(successCount, 'plugin')}.`)
  } else if (successCount === 0) {
    setError(`Failed to install: ${formatFailureDetails(failedPlugins, true)}`)
  } else {
    setResult(
      `✓ Installed ${successCount} of ${successCount + failureCount} plugins. ` +
        `Failed: ${formatFailureDetails(failedPlugins, false)}.`,
    )
  }

  if (successCount > 0 && onInstallComplete) {
    await onInstallComplete()
  }

  setParentViewState({ type: 'menu' })
}

/**
 * Install a single plugin from the details view, transitioning to options flow if needed.
 */
export async function installSinglePluginFromDetails({
  plugin,
  scope = 'user',
  setIsInstalling,
  setInstallError,
  onShowOptions,
  setResult,
  onInstallComplete,
  setParentViewState,
}: {
  plugin: InstallablePlugin
  scope?: 'user' | 'project' | 'local'
  setIsInstalling: (installing: boolean) => void
  setInstallError: (error: string | null) => void
  onShowOptions: (loaded: LoadedPlugin, pluginId: string) => void
  setResult: (result: string | null) => void
  onInstallComplete?: () => void | Promise<void>
  setParentViewState: (state: ParentViewState) => void
}): Promise<void> {
  setIsInstalling(true)
  setInstallError(null)

  const result = await installPluginFromMarketplace({
    pluginId: plugin.pluginId,
    entry: plugin.entry,
    marketplaceName: plugin.marketplaceName,
    scope,
    commandSourceReviewed: true,
  })

  if (result.success === true) {
    const loaded = await findPluginOptionsTarget(plugin.pluginId)
    if (loaded) {
      setIsInstalling(false)
      onShowOptions(loaded, plugin.pluginId)
      return
    }
    setResult(result.message)
    if (onInstallComplete) {
      await onInstallComplete()
    }
    setParentViewState({ type: 'menu' })
  } else {
    setIsInstalling(false)
    setInstallError(result.error)
  }
}

/**
 * Shared keybindings for navigating the plugin details menu.
 */
export function usePluginDetailsNavigation({
  isActive,
  selectedPlugin,
  detailsMenuIndex,
  setDetailsMenuIndex,
  onInstall,
  onBack,
}: {
  isActive: boolean
  selectedPlugin: InstallablePlugin | null
  detailsMenuIndex: number
  setDetailsMenuIndex: (index: number) => void
  onInstall: (
    plugin: InstallablePlugin,
    scope: 'user' | 'project' | 'local',
  ) => void | Promise<void>
  onBack: () => void
}): void {
  const detailsMenuOptions = React.useMemo(() => {
    if (!selectedPlugin) return []
    return buildPluginDetailsMenuOptions(
      selectedPlugin.entry.homepage,
      extractGitHubRepo(selectedPlugin),
    )
  }, [selectedPlugin])

  useKeybindings(
    {
      'select:previous': () => {
        if (detailsMenuIndex > 0) {
          setDetailsMenuIndex(detailsMenuIndex - 1)
        }
      },
      'select:next': () => {
        if (detailsMenuIndex < detailsMenuOptions.length - 1) {
          setDetailsMenuIndex(detailsMenuIndex + 1)
        }
      },
      'select:accept': () => {
        if (!selectedPlugin) return
        const action = detailsMenuOptions[detailsMenuIndex]?.action
        const hasHomepage = selectedPlugin.entry.homepage
        const githubRepo = extractGitHubRepo(selectedPlugin)
        if (action === 'install-user') {
          void onInstall(selectedPlugin, 'user')
        } else if (action === 'install-project') {
          void onInstall(selectedPlugin, 'project')
        } else if (action === 'install-local') {
          void onInstall(selectedPlugin, 'local')
        } else if (action === 'homepage' && hasHomepage) {
          void openBrowser(hasHomepage)
        } else if (action === 'github' && githubRepo) {
          void openBrowser(`https://github.com/${githubRepo}`)
        } else if (action === 'back') {
          onBack()
        }
      },
    },
    {
      context: 'Select',
      isActive: isActive && !!selectedPlugin,
    },
  )
}

/**
 * Shared wrapper around PluginOptionsFlow after a plugin install finishes.
 */
export function PluginInstalledOptionsView({
  plugin,
  pluginId,
  setResult,
  onInstallComplete,
  setParentViewState,
}: {
  plugin: LoadedPlugin
  pluginId: string
  setResult: (result: string | null) => void
  onInstallComplete?: () => void | Promise<void>
  setParentViewState: (state: ParentViewState) => void
}): React.ReactNode {
  function finish(msg: string): void {
    setResult(msg)
    if (onInstallComplete) {
      void onInstallComplete()
    }
    setParentViewState({ type: 'menu' })
  }

  return (
    <PluginOptionsFlow
      plugin={plugin}
      pluginId={pluginId}
      onDone={(outcome, detail) => {
        switch (outcome) {
          case 'configured':
            finish(`✓ Installed and configured ${plugin.name}.`)
            break
          case 'skipped':
            finish(`✓ Installed ${plugin.name}.`)
            break
          case 'error':
            finish(`Installed but failed to save config: ${detail}`)
            break
        }
      }}
    />
  )
}

/**
 * Shared Plugin Details view rendered by both BrowseMarketplace and DiscoverPlugins.
 */
export function PluginDetailsView({
  plugin,
  detailsMenuIndex,
  isInstalling,
  installError,
  heading = 'Plugin Details',
  showMarketplaceSubtitle = false,
  showWillInstall = false,
  footerPaddingLeft = 0,
}: {
  plugin: InstallablePlugin
  detailsMenuIndex: number
  isInstalling: boolean
  installError: string | null
  heading?: string
  showMarketplaceSubtitle?: boolean
  showWillInstall?: boolean
  footerPaddingLeft?: number
}): React.ReactNode {
  const menuOptions = buildPluginDetailsMenuOptions(
    plugin.entry.homepage,
    extractGitHubRepo(plugin),
  )

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text bold>{heading}</Text>
      </Box>

      <Box flexDirection="column" marginBottom={1}>
        <Text bold>{plugin.entry.name}</Text>
        {showMarketplaceSubtitle && (
          <Text dimColor>from {plugin.marketplaceName}</Text>
        )}
        {plugin.entry.version && (
          <Text dimColor>Version: {plugin.entry.version}</Text>
        )}
        {plugin.entry.description && (
          <Box marginTop={1}>
            <Text>{plugin.entry.description}</Text>
          </Box>
        )}
        {plugin.entry.author && (
          <Box marginTop={1}>
            <Text dimColor>
              By:{' '}
              {typeof plugin.entry.author === 'string'
                ? plugin.entry.author
                : plugin.entry.author.name}
            </Text>
          </Box>
        )}
      </Box>

      {showWillInstall && (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold>Will install:</Text>
          {plugin.entry.commands && (
            <Text dimColor>
              · Commands:{' '}
              {Array.isArray(plugin.entry.commands)
                ? plugin.entry.commands.join(', ')
                : Object.keys(plugin.entry.commands).join(', ')}
            </Text>
          )}
          {plugin.entry.agents && (
            <Text dimColor>
              · Agents:{' '}
              {Array.isArray(plugin.entry.agents)
                ? plugin.entry.agents.join(', ')
                : Object.keys(plugin.entry.agents).join(', ')}
            </Text>
          )}
          {plugin.entry.hooks && (
            <Text dimColor>
              · Hooks: {Object.keys(plugin.entry.hooks).join(', ')}
            </Text>
          )}
          {plugin.entry.mcpServers && (
            <Text dimColor>
              · MCP Servers:{' '}
              {Array.isArray(plugin.entry.mcpServers)
                ? plugin.entry.mcpServers.join(', ')
                : typeof plugin.entry.mcpServers === 'object'
                  ? Object.keys(plugin.entry.mcpServers).join(', ')
                  : 'configured'}
            </Text>
          )}
          {!plugin.entry.commands &&
            !plugin.entry.agents &&
            !plugin.entry.hooks &&
            !plugin.entry.mcpServers && (
              <Text dimColor>
                {typeof plugin.entry.source === 'object' &&
                'source' in plugin.entry.source &&
                (plugin.entry.source.source === 'github' ||
                  plugin.entry.source.source === 'url' ||
                  plugin.entry.source.source === 'npm' ||
                  plugin.entry.source.source === 'pip')
                  ? '· Component summary not available for remote plugin'
                  : '· Components will be discovered at installation'}
              </Text>
            )}
        </Box>
      )}

      <CommandSourceNotice entry={plugin.entry} />
      <PluginTrustWarning />

      {installError && (
        <Box marginBottom={1}>
          <Text color="error">Error: {installError}</Text>
        </Box>
      )}

      <Box flexDirection="column">
        {menuOptions.map((option, index) => (
          <Box key={option.action}>
            <Text>{detailsMenuIndex === index ? '> ' : '  '}</Text>
            <Text bold={detailsMenuIndex === index}>
              {isInstalling && option.action.startsWith('install-')
                ? 'Installing…'
                : option.label}
            </Text>
          </Box>
        ))}
      </Box>

      <Box marginTop={1} paddingLeft={footerPaddingLeft}>
        <Text dimColor>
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
              description="back"
            />
          </Byline>
        </Text>
      </Box>
    </Box>
  )
}

/**
 * Key hint component for plugin selection screens
 */
export function PluginSelectionKeyHint({
  hasSelection,
}: {
  hasSelection: boolean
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
          <ConfigurableShortcutHint
            action="plugin:toggle"
            context="Plugin"
            fallback="Space"
            description="toggle"
          />
          <ConfigurableShortcutHint
            action="select:accept"
            context="Select"
            fallback="Enter"
            description="details"
          />
          <ConfigurableShortcutHint
            action="confirm:no"
            context="Confirmation"
            fallback="Esc"
            description="back"
          />
        </Byline>
      </Text>
    </Box>
  )
}
