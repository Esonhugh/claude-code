import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { startProgress } from './progress.js'

const isTTY = process.stdout.isTTY
afterEach(() => {
  process.stdout.isTTY = isTTY
  // A later spyOn on the same method reuses this spy, calls and all.
  mock.restore()
})

function capture() {
  const out: string[] = []
  const log: string[] = []
  const err: string[] = []
  spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    out.push(String(chunk))
    return true
  }) as typeof process.stdout.write)
  spyOn(console, 'log').mockImplementation((m: string) => void log.push(m))
  spyOn(console, 'error').mockImplementation((m: string) => void err.push(m))
  return { out, log, err }
}

// Off a terminal, as official 2.1.332: the messages logged meanwhile follow
// the result, a failure drops them, ends the progress line and prints its error.
test('off a terminal the logged messages follow the progress line', async () => {
  process.stdout.isTTY = false
  const { out, log } = capture()
  const progress = await startProgress('Adding marketplace…')
  progress.log('Validating local marketplace')
  expect(log).toEqual([])
  progress.end()
  expect(out.join('')).toContain('Adding marketplace…')
  expect(log).toEqual(['Validating local marketplace'])
})

test('off a terminal a failure drops the logged messages', async () => {
  process.stdout.isTTY = false
  const { out, log, err } = capture()
  const progress = await startProgress('Adding marketplace…')
  progress.log('Cloning repository')
  progress.fail('✘ Failed to add marketplace: x')
  expect(log).toEqual([])
  expect(out.join('')).toBe('Adding marketplace…\n')
  expect(err).toEqual(['✘ Failed to add marketplace: x'])
})
