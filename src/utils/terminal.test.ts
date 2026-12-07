import { expect, test } from 'bun:test'
import { isOutputLineTruncated } from './terminal.js'

test('isOutputLineTruncated is false for a missing field like official 2.1.329', () => {
  expect(isOutputLineTruncated(undefined as never)).toBe(false)
  expect(isOutputLineTruncated('a\nb\nc\nd\ne')).toBe(true)
})
