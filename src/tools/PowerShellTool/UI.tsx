import * as React from 'react'
import { KeyboardShortcutHint } from '../../components/design-system/KeyboardShortcutHint.js'
import { MessageResponse } from '../../components/MessageResponse.js'
import { OutputLine } from '../../components/shell/OutputLine.js'
import { ShellTimeDisplay } from '../../components/shell/ShellTimeDisplay.js'
import { Box, Text } from '../../ink.js'
import type { Tool } from '../../Tool.js'
import type { ProgressMessage } from '../../types/message.js'
import type { PowerShellProgress } from '../../types/tools.js'
import type { ResolvedTheme } from '../../utils/theme.js'
import {
  formatShellCommandForDisplay,
  renderToolUseErrorMessage,
  renderToolUseProgressMessage,
  renderToolUseQueuedMessage,
} from '../BashTool/UI.js'
import type { Out, PowerShellToolInput } from './PowerShellTool.js'

export {
  renderToolUseErrorMessage,
  renderToolUseProgressMessage,
  renderToolUseQueuedMessage,
}

export function renderToolUseMessage(
  input: Partial<PowerShellToolInput>,
  { verbose }: { verbose: boolean; theme: ResolvedTheme },
): React.ReactNode {
  if (!input.command) {
    return null
  }
  return formatShellCommandForDisplay(input.command, verbose)
}

export function renderToolResultMessage(
  content: Out,
  progressMessagesForMessage: ProgressMessage<PowerShellProgress>[],
  {
    verbose,
  }: {
    verbose: boolean
    theme: ResolvedTheme
    tools: Tool[]
    style?: 'condensed'
  },
): React.ReactNode {
  const timeoutMs = progressMessagesForMessage.at(-1)?.data?.timeoutMs
  const {
    stdout,
    stderr,
    interrupted,
    returnCodeInterpretation,
    isImage,
    backgroundTaskId,
  } = content

  if (isImage) {
    return (
      <MessageResponse height={1}>
        <Text dimColor>[Image data detected and sent to Claude]</Text>
      </MessageResponse>
    )
  }

  return (
    <Box flexDirection="column">
      {stdout !== '' ? <OutputLine content={stdout} verbose={verbose} /> : null}
      {stderr.trim() !== '' ? (
        <OutputLine content={stderr} verbose={verbose} isError />
      ) : null}
      {stdout === '' && stderr.trim() === '' ? (
        <MessageResponse height={1}>
          <Text dimColor>
            {backgroundTaskId ? (
              <>
                Running in the background{' '}
                <KeyboardShortcutHint shortcut="↓" action="manage" parens />
              </>
            ) : interrupted ? (
              'Interrupted'
            ) : (
              returnCodeInterpretation || '(No output)'
            )}
          </Text>
        </MessageResponse>
      ) : null}
      {timeoutMs ? (
        <MessageResponse>
          <ShellTimeDisplay timeoutMs={timeoutMs} />
        </MessageResponse>
      ) : null}
    </Box>
  )
}
