import { BASH_TOOL_NAME } from '../../../tools/BashTool/toolName.js'
import { extractOutputRedirections } from '../../../utils/bash/commands.js'
import { isClassifierPermissionsEnabled } from '../../../utils/permissions/bashClassifier.js'
import type { PermissionDecisionReason } from '../../../utils/permissions/PermissionResult.js'
import type { PermissionUpdate } from '../../../utils/permissions/PermissionUpdateSchema.js'
import type { OptionWithDescription } from '../../CustomSelect/select.js'
import {
  buildShellToolUseOptions,
  type CommonShellToolUseOption,
} from '../shellPermissionHelpers.js'
import { isAnt } from 'src/utils/userType.js'

export type BashToolUseOption =
  | CommonShellToolUseOption
  | 'yes-classifier-reviewed'
  | 'yes-enable-auto-mode'

function descriptionAlreadyExists(
  description: string,
  existingDescriptions: string[],
): boolean {
  const normalized = description.toLowerCase().trimEnd()
  return existingDescriptions.some(
    existing => existing.toLowerCase().trimEnd() === normalized,
  )
}

function stripBashRedirections(command: string): string {
  const { commandWithoutRedirections, redirections } =
    extractOutputRedirections(command)
  return redirections.length > 0 ? commandWithoutRedirections : command
}

export function bashToolUseOptions({
  suggestions = [],
  decisionReason,
  onRejectFeedbackChange,
  onAcceptFeedbackChange,
  onClassifierDescriptionChange,
  classifierDescription,
  initialClassifierDescriptionEmpty = false,
  existingAllowDescriptions = [],
  yesInputMode = false,
  noInputMode = false,
  editablePrefix,
  onEditablePrefixChange,
  showEnableAutoModeOption = false,
}: {
  suggestions?: PermissionUpdate[]
  decisionReason?: PermissionDecisionReason
  onRejectFeedbackChange: (value: string) => void
  onAcceptFeedbackChange: (value: string) => void
  onClassifierDescriptionChange?: (value: string) => void
  classifierDescription?: string
  initialClassifierDescriptionEmpty?: boolean
  existingAllowDescriptions?: string[]
  yesInputMode?: boolean
  noInputMode?: boolean
  editablePrefix?: string
  onEditablePrefixChange?: (value: string) => void
  showEnableAutoModeOption?: boolean
}): OptionWithDescription<BashToolUseOption>[] {
  return buildShellToolUseOptions<BashToolUseOption>({
    shellToolName: BASH_TOOL_NAME,
    prefixPlaceholder: 'command prefix (e.g., npm run:*)',
    commandTransform: stripBashRedirections,
    suggestions,
    onRejectFeedbackChange,
    onAcceptFeedbackChange,
    yesInputMode,
    noInputMode,
    editablePrefix,
    onEditablePrefixChange,
    extraAlwaysAllowOptions: editablePrefixShown =>
      isAnt() &&
      !editablePrefixShown &&
      isClassifierPermissionsEnabled() &&
      onClassifierDescriptionChange &&
      !initialClassifierDescriptionEmpty &&
      !descriptionAlreadyExists(
        classifierDescription ?? '',
        existingAllowDescriptions,
      ) &&
      decisionReason?.type !== 'classifier'
        ? [
            {
              type: 'input',
              label: 'Yes, and don\u2019t ask again for',
              value: 'yes-classifier-reviewed',
              placeholder: 'describe what to allow...',
              initialValue: classifierDescription ?? '',
              onChange: onClassifierDescriptionChange,
              allowEmptySubmitToCancel: true,
              showLabelWithValue: true,
              labelValueSeparator: ': ',
              resetCursorOnUpdate: true,
            },
          ]
        : [],
    extraOptionsBeforeNo: showEnableAutoModeOption
      ? [
          {
            label: 'Yes, and switch to auto mode',
            description: '\u00b7 auto mode handles these prompts for you',
            value: 'yes-enable-auto-mode',
          },
        ]
      : undefined,
  })
}
