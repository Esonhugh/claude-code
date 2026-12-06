import React from 'react'
import { getBaseRenderOptions } from '../utils/renderOptions.js'
import { writeToStdout } from '../utils/process.js'

export type Progress = {
  log: (message: string) => void
  end: () => void
  fail: (error: string) => void
}

/**
 * Show a progress line until `end` runs, then the messages logged meanwhile,
 * as official 2.1.329's Suspense fallback gives way to the result. On a
 * terminal the line is erased; off one it stays unended so the result follows
 * it. `fail` drops the messages and prints the error under the line, which off
 * a terminal is ended first, as official 2.1.332 does.
 */
export async function startProgress(text: string): Promise<Progress> {
  // biome-ignore lint/suspicious/noConsole:: intentional console output
  const print = (message: string) => console.log(message)
  // biome-ignore lint/suspicious/noConsole:: intentional console output
  const printError = (error: string) => console.error(error)
  const messages: string[] = []
  let ended = false
  const log = (message: string) =>
    ended ? print(message) : messages.push(message)
  if (!process.stdout.isTTY) {
    writeToStdout(text)
    return {
      log,
      end: () => {
        if (ended) return
        ended = true
        for (const message of messages) print(message)
      },
      fail: error => {
        if (!ended) writeToStdout('\n')
        ended = true
        printError(error)
      },
    }
  }
  const { createRoot, Text } = await import('../ink.js')
  const root = await createRoot(getBaseRenderOptions(false))
  root.render(<Text>{text}</Text>)
  return {
    log,
    end: () => {
      if (ended) return
      ended = true
      root.render(null)
      root.unmount()
      for (const message of messages) print(message)
    },
    fail: error => {
      if (!ended) root.unmount()
      ended = true
      printError(error)
    },
  }
}
