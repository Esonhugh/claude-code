import * as React from 'react'
import type { DeepImmutable } from '../../types/utils.js'
import type { KeyboardEvent } from '../../ink/events/keyboard-event.js'
import { Box, Text } from '../../ink.js'
import type { MonitorMcpTaskState } from '../../tasks/MonitorMcpTask/MonitorMcpTask.js'
import { getMonitorEvents } from '../../tools/MonitorTool/monitorEvents.js'
import { formatDuration } from '../../utils/format.js'
import { Byline } from '../design-system/Byline.js'
import { Dialog } from '../design-system/Dialog.js'
import { KeyboardShortcutHint } from '../design-system/KeyboardShortcutHint.js'

type Props = {
  task?: DeepImmutable<Partial<MonitorMcpTaskState>>
  onBack?: () => void
  onKill?: () => void
}

const VISIBLE_EVENTS = 8

export function MonitorMcpDetailDialog({
  task,
  onBack,
  onKill,
}: Props): React.JSX.Element {
  const recent = task?.id ? getMonitorEvents(task.id).slice(-VISIBLE_EVENTS) : []
  const isRunning = task?.status === 'running'
  const timeoutText =
    task?.timeoutMs === null
      ? 'no timeout'
      : typeof task?.timeoutMs === 'number'
        ? formatDuration(task.timeoutMs, { hideTrailingZeros: true })
        : undefined

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'left' && onBack) {
      e.preventDefault()
      onBack()
    } else if (e.key === 'x' && isRunning && onKill) {
      e.preventDefault()
      onKill()
    }
  }

  return (
    <Box
      flexDirection="column"
      tabIndex={0}
      autoFocus
      onKeyDown={handleKeyDown}
    >
      <Dialog
        title={task?.description ?? 'MCP Event Monitor'}
        subtitle={
          <Text dimColor>
            {task?.serverName ? `mcp:${task.serverName}` : 'mcp'}
            {timeoutText ? ` · ${timeoutText}` : ''}
          </Text>
        }
        onCancel={onBack ?? (() => {})}
        color="background"
        inputGuide={exitState =>
          exitState.pending ? (
            <Text>Press {exitState.keyName} again to exit</Text>
          ) : (
            <Byline>
              {onBack && <KeyboardShortcutHint shortcut="←/Esc" action="go back" />}
              {isRunning && onKill && (
                <KeyboardShortcutHint shortcut="x" action="stop" />
              )}
            </Byline>
          )
        }
      >
        <Box flexDirection="column" gap={1}>
          <Text>
            <Text bold>Status:</Text> {task?.status ?? 'unknown'}
          </Text>
          {task?.resourceUris && task.resourceUris.length > 0 && (
            <Text dimColor>Resources: {task.resourceUris.join(', ')}</Text>
          )}
          {recent.length === 0 ? (
            <Text dimColor>
              {isRunning ? 'Listening for MCP server events…' : '(no events recorded)'}
            </Text>
          ) : (
            <Box flexDirection="column">
              {recent.map((evt, idx) => (
                <Text key={idx} wrap="wrap">
                  {evt.text}
                </Text>
              ))}
            </Box>
          )}
        </Box>
      </Dialog>
    </Box>
  )
}
