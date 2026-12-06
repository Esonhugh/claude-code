import { existsSync, statSync } from 'fs'
import { isAbsolute, resolve } from 'path'
import {
  getOriginalCwd,
  isSessionPersistenceDisabled,
} from '../../bootstrap/state.js'
import type { LocalCommandCall } from '../../types/command.js'
import { isBgSession } from '../../utils/concurrentSessions.js'
import {
  createCommandInputMessage,
  formatCommandInputTags,
} from '../../utils/messages.js'
import { canRestartTui, restartTui } from '../../utils/tuiRestart.js'

const text = (value: string) => ({ type: 'text' as const, value })

function unreadableLaunchFile(): string | undefined {
  const args = process.argv.flatMap(arg => {
    const match = /^(--settings|--mcp-config)=(.*)$/s.exec(arg)
    return match ? [match[1]!, match[2]!] : [arg]
  })
  const files: string[] = []
  args.forEach((arg, i) => {
    if (arg === '--settings' && args[i + 1] !== undefined) files.push(args[i + 1]!)
    if (arg === '--mcp-config')
      for (const next of args.slice(i + 1)) {
        if (next.startsWith('-')) break
        files.push(next)
      }
  })
  return files
    .map(file => file.trim())
    .find(file => {
      if (file === '' || file.startsWith('{')) return false
      try {
        return !statSync(isAbsolute(file) ? file : resolve(getOriginalCwd(), file)).isFile()
      } catch {
        return true
      }
    })
}

export const call: LocalCommandCall = async (args, context) => {
  if (isBgSession())
    return text(
      'This is a background session \u2014 press \u2190 to detach, then run `claude respawn <id>` to restart it on the latest build (the id is in the agents view).',
    )
  const appState = context.getAppState()
  if (Object.values(appState.tasks).some(task => task.status === 'running'))
    return text(
      "Can't restart while work is running in the background. Wait for it to finish or stop it in /tasks, then try again.",
    )
  if (isSessionPersistenceDisabled())
    return text(
      "Can't restart this session. It isn't saved to disk, so a restart would lose it. Nothing was changed. To use the installed version, exit and start Claude Code again. You may not be able to resume this session.",
    )
  const cwd = getOriginalCwd()
  if (!existsSync(cwd))
    return text(
      `Can't restart this session here. Its folder, ${cwd}, can't be found. Nothing was changed. To use the installed version, exit and start Claude Code in the folder you want to work in, then run /resume and press Ctrl+A to show all projects.`,
    )
  const launchFile = unreadableLaunchFile()
  if (launchFile !== undefined)
    return text(
      `Can't restart this session. It was started with ${launchFile}, which can't be read now. Nothing was changed. To use the installed version, exit and start Claude Code again, then run /resume.`,
    )
  if (appState.replBridgeConnected)
    return text(
      "Can't restart while Remote Control is connected. To use the installed version, exit and start Claude Code again, then run /resume.",
    )
  if (!canRestartTui()) return text("/restart isn't available in this environment.")
  try {
    process.stdout.write('\n')
    await restartTui([
      ...context.messages,
      createCommandInputMessage(formatCommandInputTags('restart', args)),
    ])
  } catch (error) {
    return text(
      `Couldn't restart Claude Code: ${error instanceof Error ? error.message : String(error)}.`,
    )
  }
  return { type: 'skip' }
}
