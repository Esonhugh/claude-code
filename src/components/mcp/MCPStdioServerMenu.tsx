import React, { useState } from 'react'
import type { CommandResultDisplay } from '../../commands.js'
import { Box, Text } from '../../ink.js'
import { getMcpConfigByName } from '../../services/mcp/config.js'
import {
  useMcpReconnect,
  useMcpToggleEnabled,
} from '../../services/mcp/MCPConnectionManager.js'
import { describeMcpConfigFilePath } from '../../services/mcp/utils.js'
import { errorMessage } from '../../utils/errors.js'
import { capitalize } from '../../utils/stringUtils.js'
import {
  MCPReconnectingView,
  MCPServerMenuFrame,
} from './MCPServerMenuShared.js'
import type { StdioServerInfo } from './types.js'
import {
  handleReconnectError,
  handleReconnectResult,
} from './utils/reconnectHelpers.js'

type Props = {
  server: StdioServerInfo
  serverToolsCount: number
  onViewTools: () => void
  onCancel: () => void
  onComplete: (
    result?: string,
    options?: { display?: CommandResultDisplay },
  ) => void
  borderless?: boolean
}

export function MCPStdioServerMenu({
  server,
  serverToolsCount,
  onViewTools,
  onCancel,
  onComplete,
  borderless = false,
}: Props): React.ReactNode {
  const reconnectMcpServer = useMcpReconnect()
  const toggleMcpServer = useMcpToggleEnabled()
  const [isReconnecting, setIsReconnecting] = useState(false)

  const handleToggleEnabled = React.useCallback(async () => {
    const wasEnabled = server.client.type !== 'disabled'

    try {
      await toggleMcpServer(server.name)
      onCancel()
    } catch (err) {
      const action = wasEnabled ? 'disable' : 'enable'
      onComplete(
        `Failed to ${action} MCP server '${server.name}': ${errorMessage(err)}`,
      )
    }
  }, [server.client.type, server.name, toggleMcpServer, onCancel, onComplete])

  const menuOptions = []
  if (server.client.type !== 'disabled' && serverToolsCount > 0) {
    menuOptions.push({ label: 'View tools', value: 'tools' })
  }
  if (server.client.type !== 'disabled') {
    menuOptions.push({ label: 'Reconnect', value: 'reconnectMcpServer' })
  }
  menuOptions.push({
    label: server.client.type !== 'disabled' ? 'Disable' : 'Enable',
    value: 'toggle-enabled',
  })

  if (isReconnecting) {
    return (
      <MCPReconnectingView
        heading={
          <>
            Reconnecting to <Text bold>{server.name}</Text>
          </>
        }
        spinnerText="Restarting MCP server process"
      />
    )
  }

  return (
    <MCPServerMenuFrame
      title={capitalize(String(server.name))}
      serverName={server.name}
      client={server.client}
      configLocation={describeMcpConfigFilePath(
        getMcpConfigByName(server.name)?.scope ?? 'dynamic',
      )}
      serverToolsCount={serverToolsCount}
      borderless={borderless}
      menuOptions={menuOptions}
      onCancel={onCancel}
      onSelect={async value => {
        if (value === 'tools') {
          onViewTools()
        } else if (value === 'reconnectMcpServer') {
          setIsReconnecting(true)
          try {
            const result = await reconnectMcpServer(server.name)
            const { message } = handleReconnectResult(result, server.name)
            onComplete?.(message)
          } catch (err) {
            onComplete?.(handleReconnectError(err, server.name))
          } finally {
            setIsReconnecting(false)
          }
        } else if (value === 'toggle-enabled') {
          await handleToggleEnabled()
        } else if (value === 'back') {
          onCancel()
        }
      }}
    >
      <Box>
        <Text bold>Command: </Text>
        <Text dimColor>{server.config.command}</Text>
      </Box>

      {server.config.args && server.config.args.length > 0 && (
        <Box>
          <Text bold>Args: </Text>
          <Text dimColor>{server.config.args.join(' ')}</Text>
        </Box>
      )}
    </MCPServerMenuFrame>
  )
}
