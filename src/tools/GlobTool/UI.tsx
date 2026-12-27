import { GrepTool } from '../GrepTool/GrepTool.js'

export {
  getToolUseSummary,
  renderToolUseErrorMessage,
  renderToolUseMessage,
} from '../GrepTool/UI.js'

export function userFacingName(): string {
  return 'Search'
}

// Note: GlobTool reuses GrepTool's renderToolResultMessage
export const renderToolResultMessage = GrepTool.renderToolResultMessage
