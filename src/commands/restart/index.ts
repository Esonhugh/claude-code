import type { Command } from '../../commands.js'
import { isBgSession } from '../../utils/concurrentSessions.js'

const restart: Command = {
  type: 'local',
  name: 'restart',
  aliases: ['update'],
  description: 'Restart Claude Code and keep this session',
  supportsNonInteractive: false,
  isEnabled: () =>
    Boolean(process.stdin.isTTY && process.stdout.isTTY) &&
    (process.platform === 'darwin' || process.platform === 'linux') &&
    !isBgSession(),
  get isHidden() {
    return !restart.isEnabled?.()
  },
  load: () => import('./restart.js'),
}

export default restart
