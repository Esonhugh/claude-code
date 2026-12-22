import React from 'react'
import { MessageResponse } from '../../components/MessageResponse.js'
import { Text } from '../../ink.js'
import { formatDuration } from '../../utils/format.js'
import type { Output } from './MonitorTool.js'

export function renderToolUseMessage(
  input: { description?: string; command?: string; mcp_server?: string },
  { verbose }: { verbose: boolean },
): React.ReactNode {
  // Verbose (also used by the permission dialog) shows the actual command or
  // MCP server so an approval is never granted on the description alone.
  if (verbose && input.command) {
    return input.description
      ? `${input.description}: ${input.command}`
      : input.command
  }
  if (verbose && input.mcp_server) {
    return input.description
      ? `${input.description}: mcp:${input.mcp_server}`
      : `mcp:${input.mcp_server}`
  }
  return input.description ?? ''
}

export function renderToolResultMessage(output: Output): React.ReactNode {
  const expiryLabel =
    output.timeoutMs === null
      ? 'no timeout'
      : `expires in ${formatDuration(output.timeoutMs, { hideTrailingZeros: true })}`
  return (
    <MessageResponse>
      <Text dimColor>
        Monitor started · {output.taskId} · {expiryLabel}
      </Text>
    </MessageResponse>
  )
}
