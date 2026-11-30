import React from 'react'
import { getBaseRenderOptions } from '../utils/renderOptions.js'
import { writeToStdout } from '../utils/process.js'

export type Progress = { log: (message: string) => void; end: () => void }

/**
 * Show a progress line until `end` runs. On a terminal it is then erased and
 * the messages logged meanwhile follow, as official 2.1.329's Suspense
 * fallback is replaced; off one it stays unended so the result follows it.
 */
export async function startProgress(text: string): Promise<Progress> {
  // biome-ignore lint/suspicious/noConsole:: intentional console output
  const print = (message: string) => console.log(message)
  if (!process.stdout.isTTY) {
    writeToStdout(text)
    return { log: print, end: () => {} }
  }
  const { createRoot, Text } = await import('../ink.js')
  const root = await createRoot(getBaseRenderOptions(false))
  root.render(<Text>{text}</Text>)
  const messages: string[] = []
  let ended = false
  return {
    log: message => (ended ? print(message) : messages.push(message)),
    end: () => {
      if (ended) return
      ended = true
      root.render(null)
      root.unmount()
      for (const message of messages) print(message)
    },
  }
}
