import { describe, expect, it } from 'bun:test'
import { withoutSettingsFlag } from './dangerousBackend.js'

describe('withoutSettingsFlag', () => {
  it('drops both forms of --settings and keeps every other flag', () => {
    expect(withoutSettingsFlag(['--model', 'opus', '--settings', '/tmp/s.json', '--verbose'])).toEqual(['--model', 'opus', '--verbose'])
    expect(withoutSettingsFlag(['--settings={"a":1}', '--add-dir', '/x'])).toEqual(['--add-dir', '/x'])
    expect(withoutSettingsFlag(['--setting-sources', 'user'])).toEqual(['--setting-sources', 'user'])
  })
})
