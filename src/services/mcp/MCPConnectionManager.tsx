import React, {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
} from 'react'
import type { Command } from '../../commands.js'
import type { Tool } from '../../Tool.js'
import type {
  MCPServerConnection,
  ScopedMcpServerConfig,
  ServerResource,
} from './types.js'
import { useManageMCPConnections } from './useManageMCPConnections.js'

interface MCPConnectionContextValue {
  reconnectMcpServer: (serverName: string) => Promise<{
    client: MCPServerConnection
    tools: Tool[]
    commands: Command[]
    resources?: ServerResource[]
  }>
  toggleMcpServer: (serverName: string) => Promise<void>
}

const MCPConnectionContext = createContext<MCPConnectionContextValue | null>(
  null,
)

export function useMcpReconnect() {
  const context = useContext(MCPConnectionContext)
  if (!context) {
    throw new Error('useMcpReconnect must be used within MCPConnectionManager')
  }
  return context.reconnectMcpServer
}

export function useMcpToggleEnabled() {
  const context = useContext(MCPConnectionContext)
  if (!context) {
    throw new Error(
      'useMcpToggleEnabled must be used within MCPConnectionManager',
    )
  }
  return context.toggleMcpServer
}

interface MCPConnectionManagerProps {
  children: ReactNode
  dynamicMcpConfig: Record<string, ScopedMcpServerConfig> | undefined
  isStrictMcpConfig: boolean
  disabled?: boolean
  remoteControl?: {
    reconnectMcpServer: (serverName: string) => Promise<{
      client: MCPServerConnection
      tools: Tool[]
      commands: Command[]
      resources?: ServerResource[]
    }>
    toggleMcpServer: (serverName: string) => Promise<void>
  }
}

const disabledMcpConnectionContext: MCPConnectionContextValue = {
  reconnectMcpServer: async () => {
    throw new Error('MCP connections are managed by the remote SSH session')
  },
  toggleMcpServer: async () => {
    throw new Error('MCP connections are managed by the remote SSH session')
  },
}

function ActiveMCPConnectionManager({
  children,
  dynamicMcpConfig,
  isStrictMcpConfig,
}: MCPConnectionManagerProps): React.ReactNode {
  const { reconnectMcpServer, toggleMcpServer } = useManageMCPConnections(
    dynamicMcpConfig,
    isStrictMcpConfig,
  )
  const value = useMemo(
    () => ({ reconnectMcpServer, toggleMcpServer }),
    [reconnectMcpServer, toggleMcpServer],
  )

  return (
    <MCPConnectionContext.Provider value={value}>
      {children}
    </MCPConnectionContext.Provider>
  )
}

// TODO (ollie): We may be able to get rid of this context by putting these function on app state
export function MCPConnectionManager({
  disabled = false,
  remoteControl,
  ...props
}: MCPConnectionManagerProps): React.ReactNode {
  if (remoteControl) {
    return (
      <MCPConnectionContext.Provider value={remoteControl}>
        {props.children}
      </MCPConnectionContext.Provider>
    )
  }
  if (disabled) {
    return (
      <MCPConnectionContext.Provider value={disabledMcpConnectionContext}>
        {props.children}
      </MCPConnectionContext.Provider>
    )
  }
  return <ActiveMCPConnectionManager {...props} />
}
