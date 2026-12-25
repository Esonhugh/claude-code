import figures from 'figures'
import React from 'react'
import { useExitOnCtrlCDWithKeybindings } from '../../hooks/useExitOnCtrlCDWithKeybindings.js'
import { Box, color, Link, Text, useTheme } from '../../ink.js'
import {
  excludeCommandsByServer,
  excludeResourcesByServer,
  excludeToolsByServer,
  filterMcpPromptsByServer,
} from '../../services/mcp/utils.js'
import type { AppState } from '../../state/AppState.js'
import { useAppState } from '../../state/AppState.js'
import { ConfigurableShortcutHint } from '../ConfigurableShortcutHint.js'
import { Select } from '../CustomSelect/index.js'
import { Byline } from '../design-system/Byline.js'
import { KeyboardShortcutHint } from '../design-system/KeyboardShortcutHint.js'
import { Spinner } from '../Spinner.js'
import { CapabilitiesSection } from './CapabilitiesSection.js'
import type { MCPServerConnection } from '../../services/mcp/types.js'

export function MCPReconnectingView({
  heading,
  spinnerText,
}: {
  heading: React.ReactNode
  spinnerText: string
}): React.ReactNode {
  return (
    <Box flexDirection="column" gap={1} padding={1}>
      <Text color="text">{heading}</Text>
      <Box>
        <Spinner />
        <Text> {spinnerText}</Text>
      </Box>
      <Text dimColor>This may take a few moments.</Text>
    </Box>
  )
}

export function MCPCopyableAuthUrl({
  url,
  urlCopied,
  promptText = "If your browser doesn't open automatically, copy this URL manually",
}: {
  url: string
  urlCopied: boolean
  promptText?: string
}): React.ReactNode {
  return (
    <Box flexDirection="column">
      <Box>
        <Text dimColor>{promptText} </Text>
        {urlCopied ? (
          <Text color="success">(Copied!)</Text>
        ) : (
          <Text dimColor>
            <KeyboardShortcutHint shortcut="c" action="copy" parens />
          </Text>
        )}
      </Box>
      <Link url={url} />
    </Box>
  )
}

export function clearMcpServerFromAppState(
  setAppState: (updater: (prev: AppState) => AppState) => void,
  serverName: string,
  nextClientType: 'needs-auth' | 'failed',
): void {
  setAppState(prev => ({
    ...prev,
    mcp: {
      ...prev.mcp,
      clients: prev.mcp.clients.map(c =>
        c.name === serverName ? { ...c, type: nextClientType } : c,
      ),
      tools: excludeToolsByServer(prev.mcp.tools, serverName),
      commands: excludeCommandsByServer(prev.mcp.commands, serverName),
      resources: excludeResourcesByServer(prev.mcp.resources, serverName),
    },
  }))
}

export function MCPServerMenuFrame({
  title,
  serverName,
  client,
  configLocation,
  serverToolsCount,
  borderless = false,
  error,
  menuOptions,
  onSelect,
  onCancel,
  children,
}: {
  title: string
  serverName: string
  client: MCPServerConnection
  configLocation: string
  serverToolsCount: number
  borderless?: boolean
  error?: string | null
  menuOptions: { label: string; value: string }[]
  onSelect: (value: string) => void | Promise<void>
  onCancel: () => void
  children?: React.ReactNode
}): React.ReactNode {
  const [theme] = useTheme()
  const exitState = useExitOnCtrlCDWithKeybindings()
  const mcp = useAppState(s => s.mcp)
  const serverCommandsCount = filterMcpPromptsByServer(
    mcp.commands,
    serverName,
  ).length

  return (
    <Box flexDirection="column">
      <Box
        flexDirection="column"
        paddingX={1}
        borderStyle={borderless ? undefined : 'round'}
      >
        <Box marginBottom={1}>
          <Text bold>{title} MCP Server</Text>
        </Box>

        <Box flexDirection="column" gap={0}>
          <Box>
            <Text bold>Status: </Text>
            {client.type === 'disabled' ? (
              <Text>{color('inactive', theme)(figures.radioOff)} disabled</Text>
            ) : client.type === 'connected' ? (
              <Text>{color('success', theme)(figures.tick)} connected</Text>
            ) : client.type === 'pending' ? (
              <>
                <Text dimColor>{figures.radioOff}</Text>
                <Text> connecting…</Text>
              </>
            ) : client.type === 'needs-auth' ? (
              <Text>
                {color('warning', theme)(figures.triangleUpOutline)} needs
                authentication
              </Text>
            ) : (
              <Text>{color('error', theme)(figures.cross)} failed</Text>
            )}
          </Box>

          {client.type === 'failed' && client.error && (
            <Box>
              <Text bold>Error: </Text>
              <Text color="error">{client.error}</Text>
            </Box>
          )}

          {children}

          <Box>
            <Text bold>Config location: </Text>
            <Text dimColor>{configLocation}</Text>
          </Box>

          {client.type === 'connected' && (
            <CapabilitiesSection
              serverToolsCount={serverToolsCount}
              serverPromptsCount={serverCommandsCount}
              serverResourcesCount={mcp.resources[serverName]?.length || 0}
            />
          )}

          {client.type === 'connected' && serverToolsCount > 0 && (
            <Box>
              <Text bold>Tools: </Text>
              <Text dimColor>{serverToolsCount} tools</Text>
            </Box>
          )}
        </Box>

        {error && (
          <Box marginTop={1}>
            <Text color="error">Error: {error}</Text>
          </Box>
        )}

        {menuOptions.length > 0 && (
          <Box marginTop={1}>
            <Select
              options={menuOptions}
              onChange={onSelect}
              onCancel={onCancel}
            />
          </Box>
        )}
      </Box>

      <Box marginTop={1}>
        <Text dimColor italic>
          {exitState.pending ? (
            <>Press {exitState.keyName} again to exit</>
          ) : (
            <Byline>
              <KeyboardShortcutHint shortcut="↑↓" action="navigate" />
              <KeyboardShortcutHint shortcut="Enter" action="select" />
              <ConfigurableShortcutHint
                action="confirm:no"
                context="Confirmation"
                fallback="Esc"
                description="back"
              />
            </Byline>
          )}
        </Text>
      </Box>
    </Box>
  )
}
