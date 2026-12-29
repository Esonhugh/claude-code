import type { Command, LocalCommandResult } from '../../commands.js'
import type { ToolUseContext } from '../../Tool.js'

const reconnect: Command = {
  type: 'local',
  name: 'reconnect',
  supportsNonInteractive: false,
  description: 'Reconnect the current SSH remote session',
  isEnabled: () => true,
  load: async () => ({
    async call(_args: string, context: ToolUseContext): Promise<LocalCommandResult> {
      const remote = context.remoteSessionControl
      if (!remote) {
        return {
          type: 'text',
          value: '/reconnect is only available in SSH remote sessions.',
        }
      }
      const result = await remote.reconnect()
      return {
        type: 'text',
        value: result.message,
      }
    },
  }),
}

export default reconnect
