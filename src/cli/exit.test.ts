import { afterEach, expect, test } from 'bun:test'
import figures from 'figures'
import { cliSuccess } from './exit.js'

const tty = { out: process.stdout.isTTY, err: process.stderr.isTTY }
afterEach(() => {
  process.stdout.isTTY = tty.out
  process.stderr.isTTY = tty.err
})

test('on a terminal a success line drops "Successfully", like official 2.1.329', () => {
  process.stdout.isTTY = true
  process.stderr.isTTY = true
  expect(cliSuccess('Successfully added marketplace: mk')).toBe(`${figures.tick} Added marketplace: mk`)
  expect(cliSuccess("Marketplace 'mk' already on disk")).toBe(`${figures.tick} Marketplace 'mk' already on disk`)
})

test('off a terminal a success line keeps "Successfully"', () => {
  process.stdout.isTTY = true
  process.stderr.isTTY = false
  expect(cliSuccess('Successfully added marketplace: mk')).toBe(`${figures.tick} Successfully added marketplace: mk`)
})
