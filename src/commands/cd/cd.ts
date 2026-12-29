import type { LocalJSXCommandContext } from '../../types/command.js'
import type { AdditionalWorkingDirectory } from '../../types/permissions.js'
import { getCwd } from '../../utils/cwd.js'
import { changeSessionCwd } from '../../utils/cwdChange.js'
import { logError } from '../../utils/log.js'
import { relocateSessionTranscript } from '../../utils/sessionStorage.js'

type ExecuteCdOptions = Parameters<typeof changeSessionCwd>[1]

type CdCommandResult = {
  message: string
}

function parseCdPath(args: string): string {
  const path = args.trim()
  if (path.length >= 2) {
    const first = path[0]
    const last = path[path.length - 1]
    if ((first === '"' || first === "'") && first === last) {
      return path.slice(1, -1)
    }
  }
  return path
}

export function executeCd(
  args: string,
  options?: ExecuteCdOptions,
): CdCommandResult {
  const path = parseCdPath(args)
  if (!path) {
    return { message: 'Usage: /cd <path>' }
  }

  try {
    const newCwd = changeSessionCwd(path, options)
    return { message: `Changed directory to ${newCwd}` }
  } catch (error) {
    return {
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

export function addCwdToAdditionalWorkingDirectories(
  context: Pick<LocalJSXCommandContext, 'getAppState' | 'setAppState'>,
  cwd: string,
): void {
  context.setAppState(prev => {
    const current = prev.toolPermissionContext
      .additionalWorkingDirectories as unknown as Map<
      string,
      AdditionalWorkingDirectory
    >
    if (current.has(cwd)) return prev
    const additionalWorkingDirectories = new Map(current)
    additionalWorkingDirectories.set(cwd, {
      path: cwd,
      source: 'session',
    })
    return {
      ...prev,
      toolPermissionContext: {
        ...prev.toolPermissionContext,
        additionalWorkingDirectories,
      },
    }
  })
}

export async function call(args: string, context: LocalJSXCommandContext) {
  if (context.remoteSessionControl) {
    const path = parseCdPath(args)
    if (!path) return { type: 'text' as const, value: 'Usage: /cd <path>' }
    let res = await context.remoteSessionControl.setCwd(path)
    if (res.status === 'needs_trust') {
      if (!context.requestPrompt) {
        return {
          type: 'text' as const,
          value: `Remote directory ${res.directory} is not yet trusted. Confirm trust on the remote host before switching.`,
        }
      }
      let answer
      try {
        answer = await context.requestPrompt('remote_cd_trust', res.directory)({
          prompt: 'remote_cd_trust',
          message: `Trust remote directory ${res.directory}?`,
          options: [
            { key: 'trust', label: `Yes, trust ${res.directory}` },
            { key: 'cancel', label: 'Cancel' },
          ],
        })
      } catch {
        return { type: 'text' as const, value: 'Directory change cancelled.' }
      }
      if (answer.selected !== 'trust') {
        return { type: 'text' as const, value: 'Directory change cancelled.' }
      }
      res = await context.remoteSessionControl.setCwd(path, {
        trustAccepted: true,
        trustedDirectory: res.directory,
      })
    }
    if (res.status === 'ok') {
      addCwdToAdditionalWorkingDirectories(context, res.cwd)
      return {
        type: 'text' as const,
        value: `Changed remote directory to ${res.cwd}`,
      }
    }
    return {
      type: 'text' as const,
      value:
        res.status === 'rejected'
          ? res.message
          : `Failed to change remote directory to ${path}`,
    }
  }
  const oldCwd = getCwd()
  const result = executeCd(args)
  const cwd = getCwd()
  if (result.message === `Changed directory to ${cwd}`) {
    addCwdToAdditionalWorkingDirectories(context, cwd)
    // The transcript and its <session id>/ folder follow the session into
    // cwd's project directory, so it is resumed from there.
    if (cwd !== oldCwd) {
      try {
        await relocateSessionTranscript(cwd)
      } catch (error) {
        // The session still moves; its transcript stays where it was.
        logError(error)
      }
    }
  }
  return { type: 'text' as const, value: result.message }
}
