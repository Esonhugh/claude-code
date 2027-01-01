import type { ContentBlockParam } from '@anthropic-ai/sdk/resources'
import { randomUUID } from 'crypto'
import * as React from 'react'
import { BashModeProgress } from 'src/components/BashModeProgress.js'
import type { SetToolJSXFn } from 'src/Tool.js'
import { BashTool } from 'src/tools/BashTool/BashTool.js'
import type {
  AttachmentMessage,
  SystemMessage,
  UserMessage,
} from 'src/types/message.js'
import type { ShellProgress } from 'src/types/tools.js'
import { logEvent } from '../../services/analytics/index.js'
import { errorMessage, ShellError } from '../errors.js'
import {
  createSyntheticUserCaveatMessage,
  createUserInterruptionMessage,
  createUserMessage,
  prepareUserContent,
} from '../messages.js'
import { getInitialSettings } from '../settings/settings.js'
import { resolveDefaultShell } from '../shell/resolveDefaultShell.js'
import { isPowerShellToolEnabled } from '../shell/shellToolUtils.js'
import { processToolResultBlock } from '../toolResultStorage.js'
import { escapeXml } from '../xml.js'
import type { ProcessUserInputContext } from './processUserInput.js'

export async function processBashCommand(
  inputString: string,
  precedingInputBlocks: ContentBlockParam[],
  attachmentMessages: AttachmentMessage[],
  context: ProcessUserInputContext,
  setToolJSX: SetToolJSXFn,
): Promise<{
  messages: (UserMessage | AttachmentMessage | SystemMessage)[]
  shouldQuery: boolean
}> {
  // Shell routing (docs/design/ps-shell-selection.md §5.2): consult
  // defaultShell, fall back to bash. isPowerShellToolEnabled() applies the
  // same platform + env-var gate as tools.ts so input-box routing matches
  // tool-list visibility. Computed up front so telemetry records the
  // actual shell, not the raw setting.
  const usePowerShell =
    isPowerShellToolEnabled() && resolveDefaultShell() === 'powershell'

  logEvent('tengu_input_bash', { powershell: usePowerShell })

  const userMessage = createUserMessage({
    isTerminalCommand: true,
    content: prepareUserContent({
      inputString: `<bash-input>${inputString}</bash-input>`,
      precedingInputBlocks,
    }),
  })

  // ctrl+b to background indicator
  let jsx: React.ReactNode

  // Just show initial UI
  setToolJSX({
    jsx: (
      <BashModeProgress
        input={inputString}
        progress={null}
        verbose={context.options.verbose}
      />
    ),
    shouldHidePromptInput: false,
  })

  try {
    const bashModeContext: ProcessUserInputContext = {
      ...context,
      userShellCommand: true,
      // TODO: Clean up this hack
      setToolJSX: _ => {
        jsx = _?.jsx
      },
    }

    // Progress UI — shared across both shell backends (both emit ShellProgress)
    const onProgress = (progress: { data: ShellProgress }) => {
      setToolJSX({
        jsx: (
          <>
            <BashModeProgress
              input={inputString!}
              progress={progress.data}
              verbose={context.options.verbose}
            />
            {jsx}
          </>
        ),
        shouldHidePromptInput: false,
        showSpinner: false,
      })
    }

    const remoteResult = context.runRemoteShellCommand
      ? await context.runRemoteShellCommand(
          inputString,
          context.abortController.signal,
        )
      : undefined
    if (remoteResult && remoteResult.code !== 0 && !remoteResult.interrupted) {
      throw new ShellError(
        remoteResult.stdout,
        remoteResult.stderr,
        remoteResult.code,
        false,
      )
    }

    // User-initiated `!` commands run outside sandbox. Both shell tools honor
    // dangerouslyDisableSandbox (checked against areUnsandboxedCommandsAllowed()
    // in shouldUseSandbox.ts). PS sandbox is Linux/macOS/WSL2 only — on Windows
    // native, shouldUseSandbox() returns false regardless (unsupported platform).
    // Do not load PowerShellTool for remote commands: managed SSH children always
    // execute with their POSIX shell, regardless of the local terminal setting.
    type PSMod = typeof import('src/tools/PowerShellTool/PowerShellTool.js')
    let PowerShellTool: PSMod['PowerShellTool'] | null = null
    if (!remoteResult && usePowerShell) {
      /* eslint-disable @typescript-eslint/no-require-imports */
      PowerShellTool = (
        require('src/tools/PowerShellTool/PowerShellTool.js') as PSMod
      ).PowerShellTool
      /* eslint-enable @typescript-eslint/no-require-imports */
    }
    const shellTool = PowerShellTool ?? BashTool
    const response = remoteResult
      ? undefined
      : PowerShellTool
        ? await PowerShellTool.call(
            { command: inputString, dangerouslyDisableSandbox: true },
            bashModeContext,
            undefined,
            undefined,
            onProgress,
          )
        : await BashTool.call(
            {
              command: inputString,
              dangerouslyDisableSandbox: true,
            },
            bashModeContext,
            undefined,
            undefined,
            onProgress,
          )
    const data = remoteResult ?? response?.data

    if (!data) {
      throw new Error('No result received from shell command')
    }

    const stderr = data.stderr
    // Remote SSH `!` commands already persisted oversized output on the remote
    // host and must never invoke local tool-result storage or trigger a local
    // query() turn in the SSH UI process.
    let stdout: string
    if (remoteResult) {
      stdout = escapeXml(data.stdout)
    } else {
      // Reuse the same formatting pipeline as inline !`cmd` bash (promptShellExecution)
      // and model-initiated Bash. When BashTool.call() persists large output to disk,
      // data.persistedOutputPath is set and the formatter wraps in <persisted-output>.
      // Pass stderr:'' to keep it separate for the <bash-stderr> UI tag.
      const mapped = await processToolResultBlock(
        shellTool,
        { ...data, stderr: '' },
        randomUUID(),
      )
      // mapped.content may contain our own <persisted-output> wrapper (trusted
      // XML from buildLargeToolResultMessage). Escaping it would turn structural
      // tags into &lt;persisted-output&gt;, breaking the model's parse and
      // UserBashOutputMessage's extractTag. Escape the raw fallback only.
      stdout =
        typeof mapped.content === 'string'
          ? mapped.content
          : escapeXml(data.stdout)
    }
    // 2.1.311: Claude responds to a finished `!` command unless
    // respondToBashCommands is false; an interrupted, backgrounded, or remote
    // SSH `!` command stays a local command without launching a local query().
    const respond =
      !remoteResult &&
      (getInitialSettings().respondToBashCommands ?? true) &&
      !data.interrupted &&
      !('backgroundTaskId' in data && data.backgroundTaskId) &&
      !context.abortController.signal.aborted
    return {
      messages: [
        ...(respond ? [] : [createSyntheticUserCaveatMessage()]),
        userMessage,
        ...attachmentMessages,
        ...(data.stdout || stderr || !data.interrupted
          ? [
              createUserMessage({
                isTerminalCommand: true,
                content: `<bash-stdout>${stdout}</bash-stdout><bash-stderr>${escapeXml(stderr)}</bash-stderr>`,
              }),
            ]
          : []),
        ...(data.interrupted
          ? [createUserInterruptionMessage({ toolUse: false })]
          : []),
      ],
      shouldQuery: respond,
    }
  } catch (e) {
    if (e instanceof ShellError) {
      if (e.interrupted) {
        return {
          messages: [
            createSyntheticUserCaveatMessage(),
            userMessage,
            ...attachmentMessages,
            ...(e.stdout || e.stderr
              ? [
                  createUserMessage({
                    isTerminalCommand: true,
                    content: `<bash-stdout>${escapeXml(e.stdout)}</bash-stdout><bash-stderr>${escapeXml(e.stderr)}</bash-stderr>`,
                  }),
                ]
              : []),
            createUserInterruptionMessage({ toolUse: false }),
          ],
          shouldQuery: false,
        }
      }
      return {
        messages: [
          createSyntheticUserCaveatMessage(),
          userMessage,
          ...attachmentMessages,
          createUserMessage({
            isTerminalCommand: true,
            content: `<bash-stdout>${escapeXml(e.stdout)}</bash-stdout><bash-stderr>${escapeXml(e.stderr)}</bash-stderr>`,
          }),
        ],
        shouldQuery: false,
      }
    }
    return {
      messages: [
        createSyntheticUserCaveatMessage(),
        userMessage,
        ...attachmentMessages,
        createUserMessage({
          isTerminalCommand: true,
          content: `<bash-stderr>Command failed: ${escapeXml(errorMessage(e))}</bash-stderr>`,
        }),
      ],
      shouldQuery: false,
    }
  } finally {
    setToolJSX(null)
  }
}
