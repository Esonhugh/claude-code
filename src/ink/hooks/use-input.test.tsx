import { expect, test } from 'bun:test'
import React, { useState } from 'react'
import { PassThrough } from 'node:stream'
import { render, Text, useInput } from '../../ink.js'

function ChildInput({ onInput }: { onInput: (value: string) => void }) {
  useInput(input => {
    onInput(input)
  })
  return <Text>CHILD_READY</Text>
}

test('useInput receives keystrokes immediately once an activated or newly mounted frame reaches stdout', async () => {
  let setPhaseExternal: ((phase: 'idle' | 'active' | 'child') => void) | undefined
  const activeInputs: string[] = []
  const childInputs: string[] = []

  function Probe() {
    const [phase, setPhase] = useState<'idle' | 'active' | 'child'>('idle')
    setPhaseExternal = setPhase
    useInput(
      input => {
        activeInputs.push(input)
      },
      { isActive: phase === 'active' },
    )
    if (phase === 'child') {
      return <ChildInput onInput={value => childInputs.push(value)} />
    }
    return <Text>{phase === 'active' ? 'ACTIVE_READY' : 'IDLE'}</Text>
  }

  const stdout = Object.assign(new PassThrough(), {
    columns: 80,
    rows: 24,
    isTTY: false,
  })
  stdout.resume()
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode() {},
    ref() {},
    unref() {},
  })

  let sentActive = false
  let sentChild = false
  stdout.on('data', chunk => {
    const text = chunk.toString()
    if (!sentActive && text.includes('ACTIVE_READY')) {
      sentActive = true
      queueMicrotask(() => {
        stdin.write('c')
      })
    }
    if (!sentChild && text.includes('CHILD_READY')) {
      sentChild = true
      queueMicrotask(() => {
        stdin.write('k')
      })
    }
  })

  const instance = await render(<Probe />, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    patchConsole: false,
    exitOnCtrlC: false,
  })

  try {
    await new Promise(resolve => setTimeout(resolve, 30))
    setPhaseExternal?.('active')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(activeInputs).toEqual(['c'])

    setPhaseExternal?.('child')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(childInputs).toEqual(['k'])
  } finally {
    instance.unmount()
  }
})
