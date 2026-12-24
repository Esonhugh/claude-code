import { POWERSHELL_TOOL_NAME } from '../../../tools/PowerShellTool/toolName.js'
import type { PermissionUpdate } from '../../../utils/permissions/PermissionUpdateSchema.js'
import type { OptionWithDescription } from '../../CustomSelect/select.js'
import {
  buildShellToolUseOptions,
  type CommonShellToolUseOption,
} from '../shellPermissionHelpers.js'

export type PowerShellToolUseOption = CommonShellToolUseOption

export function powershellToolUseOptions(opts: {
  suggestions?: PermissionUpdate[]
  onRejectFeedbackChange: (value: string) => void
  onAcceptFeedbackChange: (value: string) => void
  yesInputMode?: boolean
  noInputMode?: boolean
  editablePrefix?: string
  onEditablePrefixChange?: (value: string) => void
}): OptionWithDescription<PowerShellToolUseOption>[] {
  return buildShellToolUseOptions<PowerShellToolUseOption>({
    shellToolName: POWERSHELL_TOOL_NAME,
    prefixPlaceholder: 'command prefix (e.g., Get-Process:*)',
    ...opts,
  })
}
