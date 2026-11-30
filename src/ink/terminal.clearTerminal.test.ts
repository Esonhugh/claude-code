import { expect, test } from 'bun:test'
import { Writable } from 'stream'
import { writeDiffToTerminal } from './terminal.js'

function written(patch: { altScreen: boolean; viewportRows: number }): string {
  let out = ''
  const stdout = new Writable({ write(chunk, _encoding, done) { out += String(chunk); done() } })
  writeDiffToTerminal({ stdout, stderr: stdout }, [{ type: 'clearTerminal', reason: 'resize', ...patch }], true)
  return out
}

// As official 2.1.329: a main-screen reset erases only the rows on screen and
// keeps the scrollback; the alt screen is cleared whole.
test('a main-screen reset keeps the scrollback', () => {
  expect(written({ altScreen: false, viewportRows: 3 })).toBe('\x1b[H' + '\x1b[2K\x1b[1B'.repeat(3) + '\x1b[H')
})

test('an alt-screen reset clears the scrollback too', () => {
  expect(written({ altScreen: true, viewportRows: 3 })).toContain('\x1b[3J')
})
