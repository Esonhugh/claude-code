import React, { type ReactNode } from 'react'
import { getOriginalCwd } from '../../bootstrap/state.js'
import { Box, Text } from '../../ink.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import { sanitizeToolNameForAnalytics } from '../../services/analytics/metadata.js'
import type { PermissionUpdate } from '../../utils/permissions/PermissionUpdateSchema.js'
import { shouldShowAlwaysAllowOptions } from '../../utils/permissions/permissionsLoader.js'
import { permissionRuleExtractPrefix } from '../../utils/permissions/shellRuleMatching.js'
import {
  type OptionWithDescription,
  Select,
} from '../CustomSelect/select.js'
import { PermissionDecisionDebugInfo } from './PermissionDecisionDebugInfo.js'
import type { ToolUseConfirm } from './PermissionRequest.js'
import { PermissionRuleExplanation } from './PermissionRuleExplanation.js'
import { logUnaryPermissionEvent } from './utils.js'

function commandListDisplay(commands: string[]): ReactNode {
  switch (commands.length) {
    case 0:
      return ''
    case 1:
      return <Text bold>{commands[0]}</Text>
    case 2:
      return (
        <Text>
          <Text bold>{commands[0]}</Text> and <Text bold>{commands[1]}</Text>
        </Text>
      )
    default:
      return (
        <Text>
          <Text bold>{commands.slice(0, -1).join(', ')}</Text>, and{' '}
          <Text bold>{commands.slice(-1)[0]}</Text>
        </Text>
      )
  }
}

function commandListDisplayTruncated(commands: string[]): ReactNode {
  // Check if the plain text representation would be too long
  const plainText = commands.join(', ')
  if (plainText.length > 50) {
    return 'similar'
  }
  return commandListDisplay(commands)
}

// 2.1.311 (`p3e`) names every path in full: "a", "a and b", "a, b, and c".
function formatPathList(paths: string[]): ReactNode {
  if (paths.length === 0) return ''
  if (paths.length === 1) return <Text bold>{paths[0]}</Text>
  if (paths.length === 2) {
    return (
      <Text>
        <Text bold>{paths[0]}</Text> and <Text bold>{paths[1]}</Text>
      </Text>
    )
  }
  return (
    <Text>
      {paths.slice(0, -1).map((path, i) => (
        <Text key={i}>
          <Text bold>{path}</Text>,{' '}
        </Text>
      ))}
      and <Text bold>{paths.at(-1)}</Text>
    </Text>
  )
}

// Official drops the "always allow" label when its names exceed this width.
const MAX_LABEL_NAMES_LENGTH = 160

/**
 * The updates the "Yes, and apply suggestions" option applies: only the kinds
 * its label describes, so a suggested mode switch (e.g. setMode acceptEdits
 * for a write in the cwd) is not applied behind a directory/rule label.
 */
export function shellSuggestionUpdates(
  suggestions: PermissionUpdate[],
): PermissionUpdate[] {
  return suggestions.filter(
    s => s.type === 'addRules' || s.type === 'addDirectories',
  )
}

/**
 * Generate the label for the "Yes, and apply suggestions" option in shell
 * permission dialogs (Bash, PowerShell). Parametrized by the shell tool name
 * and an optional command transform (e.g., Bash strips output redirections so
 * filenames don't show as commands).
 */
export function generateShellSuggestionsLabel(
  suggestions: PermissionUpdate[],
  shellToolName: string,
  commandTransform?: (command: string) => string,
): ReactNode | null {
  // Collect all rules for display
  const allRules = suggestions
    .filter(s => s.type === 'addRules')
    .flatMap(s => s.rules || [])

  // Separate Read rules from shell rules
  const readRules = allRules.filter(r => r.toolName === 'Read')
  const shellRules = allRules.filter(r => r.toolName === shellToolName)

  // Get directory info
  const directories = suggestions
    .filter(s => s.type === 'addDirectories')
    .flatMap(s => s.directories || [])

  // Extract paths from Read rules (keep separate from directories)
  const readPaths = readRules
    .map(r =>
      (r.ruleContent ?? '')
        .replace(/\/\*\*$/, '')
        .replace(/^\.\//, '')
        .replace(/^\/\//, '/'),
    )
    .filter(p => p)

  // Extract shell command prefixes, optionally transforming for display
  const shellCommands = [
    ...new Set(
      shellRules.flatMap(rule => {
        if (!rule.ruleContent) return []
        const command =
          permissionRuleExtractPrefix(rule.ruleContent) ?? rule.ruleContent
        return commandTransform ? commandTransform(command) : command
      }),
    ),
  ]

  if (
    [...shellCommands, ...readPaths, ...directories].join(' and ').length >
    MAX_LABEL_NAMES_LENGTH
  ) {
    return null
  }

  // Check what we have
  const hasDirectories = directories.length > 0
  const hasReadPaths = readPaths.length > 0
  const hasCommands = shellCommands.length > 0

  // Handle single type cases
  if (hasReadPaths && !hasDirectories && !hasCommands) {
    // Only Read rules - use "reading from" language
    return (
      <Text>
        Yes, allow reading from {formatPathList(readPaths)} from this project
      </Text>
    )
  }

  if (hasDirectories && !hasReadPaths && !hasCommands) {
    // Only directory permissions - use "access to" language
    return (
      <Text>
        Yes, and always allow access to {formatPathList(directories)} from this
        project
      </Text>
    )
  }

  if (hasCommands && !hasDirectories && !hasReadPaths) {
    // Only shell command permissions
    return (
      <Text>
        {"Yes, and don't ask again for "}
        {commandListDisplayTruncated(shellCommands)} commands in{' '}
        <Text bold>{getOriginalCwd()}</Text>
      </Text>
    )
  }

  // Handle mixed cases
  if ((hasDirectories || hasReadPaths) && !hasCommands) {
    // Combine directories and read paths since they're both path access
    const allPaths = [...directories, ...readPaths]
    if (hasDirectories && hasReadPaths) {
      // Mixed - use generic "access to"
      return (
        <Text>
          Yes, and always allow access to {formatPathList(allPaths)} from this
          project
        </Text>
      )
    }
  }

  if ((hasDirectories || hasReadPaths) && hasCommands) {
    // Build descriptive message for both types
    const allPaths = [...directories, ...readPaths]

    // Keep it concise but informative
    if (allPaths.length === 1 && shellCommands.length === 1) {
      return (
        <Text>
          Yes, and allow access to {formatPathList(allPaths)} and{' '}
          {commandListDisplayTruncated(shellCommands)} commands
        </Text>
      )
    }

    return (
      <Text>
        Yes, and allow {formatPathList(allPaths)} access and{' '}
        {commandListDisplayTruncated(shellCommands)} commands
      </Text>
    )
  }

  return null
}

export type CommonShellToolUseOption =
  | 'yes'
  | 'yes-apply-suggestions'
  | 'yes-prefix-edited'
  | 'no'

/**
 * Shared option builder for Bash and PowerShell permission dialogs.
 */
export function buildShellToolUseOptions<T extends string = CommonShellToolUseOption>({
  shellToolName,
  prefixPlaceholder,
  commandTransform,
  suggestions = [],
  onRejectFeedbackChange,
  onAcceptFeedbackChange,
  yesInputMode = false,
  noInputMode = false,
  editablePrefix,
  onEditablePrefixChange,
  extraAlwaysAllowOptions,
  extraOptionsBeforeNo,
}: {
  shellToolName: string
  prefixPlaceholder: string
  commandTransform?: (command: string) => string
  suggestions?: PermissionUpdate[]
  onRejectFeedbackChange: (value: string) => void
  onAcceptFeedbackChange: (value: string) => void
  yesInputMode?: boolean
  noInputMode?: boolean
  editablePrefix?: string
  onEditablePrefixChange?: (value: string) => void
  extraAlwaysAllowOptions?: (editablePrefixShown: boolean) => OptionWithDescription<T>[]
  extraOptionsBeforeNo?: OptionWithDescription<T>[]
}): OptionWithDescription<T>[] {
  const options: OptionWithDescription<T>[] = []

  if (yesInputMode) {
    options.push({
      type: 'input',
      label: 'Yes',
      value: 'yes' as T,
      placeholder: 'and tell Claude what to do next',
      onChange: onAcceptFeedbackChange,
      allowEmptySubmitToCancel: true,
    })
  } else {
    options.push({
      label: 'Yes',
      value: 'yes' as T,
    })
  }

  // Only show "always allow" options when not restricted by allowManagedPermissionRulesOnly
  if (shouldShowAlwaysAllowOptions()) {
    const hasNonShellSuggestions = suggestions.some(
      s =>
        s.type === 'addDirectories' ||
        (s.type === 'addRules' &&
          s.rules?.some(r => r.toolName !== shellToolName)),
    )
    let editablePrefixShown = false
    if (
      editablePrefix !== undefined &&
      onEditablePrefixChange &&
      !hasNonShellSuggestions &&
      suggestions.length > 0
    ) {
      editablePrefixShown = true
      options.push({
        type: 'input',
        label: 'Yes, and don\u2019t ask again for',
        value: 'yes-prefix-edited' as T,
        placeholder: prefixPlaceholder,
        initialValue: editablePrefix,
        onChange: onEditablePrefixChange,
        allowEmptySubmitToCancel: true,
        showLabelWithValue: true,
        labelValueSeparator: ': ',
        resetCursorOnUpdate: true,
      })
    } else if (suggestions.length > 0) {
      const label = generateShellSuggestionsLabel(
        suggestions,
        shellToolName,
        commandTransform,
      )
      if (label) {
        options.push({
          label,
          value: 'yes-apply-suggestions' as T,
        })
      }
    }

    if (extraAlwaysAllowOptions) {
      options.push(...extraAlwaysAllowOptions(editablePrefixShown))
    }
  }

  if (extraOptionsBeforeNo) {
    options.push(...extraOptionsBeforeNo)
  }

  if (noInputMode) {
    options.push({
      type: 'input',
      label: 'No',
      value: 'no' as T,
      placeholder: 'and tell Claude what to do differently',
      onChange: onRejectFeedbackChange,
      allowEmptySubmitToCancel: true,
    })
  } else {
    options.push({
      label: 'No',
      value: 'no' as T,
    })
  }

  return options
}

/**
 * Handles the common shell permission selection actions (yes, yes-prefix-edited,
 * yes-apply-suggestions, no) shared by Bash and PowerShell permission dialogs.
 * Returns true if the selection was handled.
 */
export function handleCommonShellPermissionSelect({
  value,
  toolName,
  toolUseConfirm,
  editablePrefix,
  acceptFeedback,
  rejectFeedback,
  yesFeedbackModeEntered,
  noFeedbackModeEntered,
  handleReject,
  onDone,
}: {
  value: string
  toolName: string
  toolUseConfirm: ToolUseConfirm
  editablePrefix: string | undefined
  acceptFeedback: string
  rejectFeedback: string
  yesFeedbackModeEntered: boolean
  noFeedbackModeEntered: boolean
  handleReject: (feedback?: string) => void
  onDone: () => void
}): boolean {
  const toolNameForAnalytics = sanitizeToolNameForAnalytics(
    toolUseConfirm.tool.name,
  ) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS

  switch (value) {
    case 'yes-prefix-edited': {
      const trimmedPrefix = (editablePrefix ?? '').trim()
      logUnaryPermissionEvent('tool_use_single', toolUseConfirm, 'accept')
      if (!trimmedPrefix) {
        toolUseConfirm.onAllow(toolUseConfirm.input, [])
      } else {
        const prefixUpdates: PermissionUpdate[] = [
          {
            type: 'addRules',
            rules: [{ toolName, ruleContent: trimmedPrefix }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ]
        toolUseConfirm.onAllow(toolUseConfirm.input, prefixUpdates)
      }
      onDone()
      return true
    }
    case 'yes': {
      const trimmedFeedback = acceptFeedback.trim()
      logUnaryPermissionEvent('tool_use_single', toolUseConfirm, 'accept')
      logEvent('tengu_accept_submitted', {
        toolName: toolNameForAnalytics,
        isMcp: toolUseConfirm.tool.isMcp ?? false,
        has_instructions: !!trimmedFeedback,
        instructions_length: trimmedFeedback.length,
        entered_feedback_mode: yesFeedbackModeEntered,
      })
      toolUseConfirm.onAllow(
        toolUseConfirm.input,
        [],
        trimmedFeedback || undefined,
      )
      onDone()
      return true
    }
    case 'yes-apply-suggestions': {
      logUnaryPermissionEvent('tool_use_single', toolUseConfirm, 'accept')
      const permissionUpdates =
        'suggestions' in toolUseConfirm.permissionResult
          ? shellSuggestionUpdates(
              toolUseConfirm.permissionResult.suggestions || [],
            )
          : []
      toolUseConfirm.onAllow(toolUseConfirm.input, permissionUpdates)
      onDone()
      return true
    }
    case 'no': {
      const trimmedFeedback = rejectFeedback.trim()
      logEvent('tengu_reject_submitted', {
        toolName: toolNameForAnalytics,
        isMcp: toolUseConfirm.tool.isMcp ?? false,
        has_instructions: !!trimmedFeedback,
        instructions_length: trimmedFeedback.length,
        entered_feedback_mode: noFeedbackModeEntered,
      })
      handleReject(trimmedFeedback || undefined)
      return true
    }
    default:
      return false
  }
}

export function ShellPermissionBody<T extends string>({
  showPermissionDebug,
  toolName,
  toolUseConfirm,
  debugEnabled,
  destructiveWarning,
  options,
  isDisabled = false,
  focusedOption,
  yesInputMode,
  noInputMode,
  onSelect,
  onCancel,
  onFocus,
  onInputModeToggle,
}: {
  showPermissionDebug: boolean
  toolName: string
  toolUseConfirm: ToolUseConfirm
  debugEnabled: boolean
  destructiveWarning: string | null
  options: OptionWithDescription<T>[]
  isDisabled?: boolean
  focusedOption: string
  yesInputMode: boolean
  noInputMode: boolean
  onSelect: (value: T) => void
  onCancel: () => void
  onFocus: (value: string) => void
  onInputModeToggle: (value: string) => void
}): ReactNode {
  if (showPermissionDebug) {
    return (
      <>
        <PermissionDecisionDebugInfo
          permissionResult={toolUseConfirm.permissionResult}
          toolName={toolName}
        />
        {debugEnabled && (
          <Box justifyContent="flex-end" marginTop={1}>
            <Text dimColor>Ctrl-D to hide debug info</Text>
          </Box>
        )}
      </>
    )
  }

  return (
    <>
      <Box flexDirection="column">
        <PermissionRuleExplanation
          permissionResult={toolUseConfirm.permissionResult}
          toolType="command"
        />
        {destructiveWarning && (
          <Box marginBottom={1}>
            <Text color="warning" dimColor={isDisabled}>
              {destructiveWarning}
            </Text>
          </Box>
        )}
        <Text dimColor={isDisabled}>Do you want to proceed?</Text>
        <Select
          options={
            isDisabled ? options.map(o => ({ ...o, disabled: true })) : options
          }
          isDisabled={isDisabled}
          inlineDescriptions
          onChange={onSelect}
          onCancel={onCancel}
          onFocus={onFocus}
          onInputModeToggle={onInputModeToggle}
        />
      </Box>
      <Box justifyContent="space-between" marginTop={1}>
        <Text dimColor>
          Esc to cancel
          {((focusedOption === 'yes' && !yesInputMode) ||
            (focusedOption === 'no' && !noInputMode)) &&
            ' · Tab to amend'}
        </Text>
        {debugEnabled && <Text dimColor>Ctrl+d to show debug info</Text>}
      </Box>
    </>
  )
}
