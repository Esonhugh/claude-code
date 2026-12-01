import figures from 'figures'
import * as React from 'react'
import { useEffect, useState } from 'react'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from 'src/services/analytics/index.js'
import { Spinner } from '../../components/Spinner.js'
import { Box, Text, useInput } from '../../ink.js'
import { errorMessage } from '../../utils/errors.js'
import { logError } from '../../utils/log.js'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import { INVALID_INSTALL_SOURCE_FORMAT } from '../../utils/plugins/installFromSource.js'
import { formatSourceForDisplay } from '../../utils/plugins/marketplaceHelpers.js'
import {
  addMarketplaceSource,
  findKnownMarketplaceBySource,
  saveMarketplaceToSettings,
} from '../../utils/plugins/marketplaceManager.js'
import { parseMarketplaceInput } from '../../utils/plugins/parseMarketplaceInput.js'
import type { MarketplaceSource } from '../../utils/plugins/schemas.js'
import type { ViewState } from './types.js'

type Props = {
  plugin: string
  marketplaceSource: string
  setViewState: (state: ViewState) => void
  onAddComplete?: () => void | Promise<void>
}

/**
 * `/plugin install <plugin> --marketplace <source>`: a marketplace already
 * added from <source> goes straight to the plugin; a new one is added (in
 * user settings) once the user confirms, then the plugin is shown to install.
 */
export function AddMarketplaceConfirm({
  plugin,
  marketplaceSource,
  setViewState,
  onAddComplete,
}: Props): React.ReactNode {
  const [source, setSource] = useState<MarketplaceSource | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isAdding, setAdding] = useState(false)
  const [progressMessage, setProgressMessage] = useState('')

  useEffect(() => {
    void (async () => {
      const parsed = await parseMarketplaceInput(marketplaceSource)
      if (!parsed) {
        setError(INVALID_INSTALL_SOURCE_FORMAT)
        return
      }
      if ('error' in parsed) {
        setError(parsed.error)
        return
      }
      const existing = await findKnownMarketplaceBySource(parsed)
      if (existing) {
        setViewState({
          type: 'browse-marketplace',
          targetMarketplace: existing,
          targetPlugin: plugin,
        })
        return
      }
      setSource(parsed)
    })()
  }, [marketplaceSource, plugin, setViewState])

  const add = async (parsed: MarketplaceSource) => {
    setAdding(true)
    setError(null)
    try {
      const { name, resolvedSource } = await addMarketplaceSource(
        parsed,
        setProgressMessage,
        { refuseNameCollision: true, refuseInvalidName: true },
      )
      saveMarketplaceToSettings(name, { source: resolvedSource })
      clearAllCaches()
      logEvent('tengu_marketplace_added', {
        source_type: (parsed.source === 'github'
          ? parsed.repo
          : parsed.source) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
      await onAddComplete?.()
      setViewState({
        type: 'browse-marketplace',
        targetMarketplace: name,
        targetPlugin: plugin,
      })
    } catch (err) {
      logError(err)
      setError(errorMessage(err))
      setAdding(false)
      setProgressMessage('')
    }
  }

  useInput(
    (input, key) => {
      if (input === 'n' || input === 'N' || key.escape) {
        setViewState({ type: 'menu' })
      } else if (source && (input === 'y' || input === 'Y')) {
        void add(source)
      }
    },
    { isActive: !isAdding },
  )

  if (!source && !error) return null

  return (
    <Box flexDirection="column" paddingX={1} borderStyle="round">
      <Text bold>Add marketplace?</Text>
      {source && (
        <Box flexDirection="column" marginTop={1}>
          <Text>To install {plugin}, add the marketplace that lists it:</Text>
          <Text> {formatSourceForDisplay(source)}</Text>
          <Box flexDirection="column" marginTop={1}>
            <Text color="warning">
              Plugins from this marketplace can run code on your computer, with
              access to your files and shell. Only add marketplaces you trust.
            </Text>
            <Text dimColor>
              {"You'll review the plugin and choose where to install it next."}
            </Text>
          </Box>
        </Box>
      )}
      {isAdding && (
        <Box marginTop={1}>
          <Spinner />
          <Text>{progressMessage || 'Adding marketplace…'}</Text>
        </Box>
      )}
      {error && (
        <Box marginTop={1}>
          <Text color="error">
            {figures.cross} {error}
          </Text>
        </Box>
      )}
      {!isAdding && (
        <Box marginTop={1}>
          <Text dimColor>
            {source ? 'Press y to add or n to cancel' : 'Press n to cancel'}
          </Text>
        </Box>
      )}
    </Box>
  )
}
