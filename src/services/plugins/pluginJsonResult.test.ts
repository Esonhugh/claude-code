import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as marketplaces from '../../utils/plugins/marketplaceManager.js'
import * as processOutput from '../../utils/process.js'
import {
  _resetResultNonceForTesting,
  acceptCommandMatches,
  catalogRevision,
  escapeResultLine,
  type ShownCommand,
  shownCommandSha256,
  writePluginJsonResult,
} from './pluginJsonResult.js'

// Values official 2.1.332 printed for this catalog in a clean HOME.
const CATALOG = {
  name: 'lcm',
  owner: { name: 't' },
  plugins: [
    { name: 'alpha', source: './plugins/alpha', version: '1.0.0' },
    { name: 'cmdp', source: { source: 'command', command: 'echo /tmp/f1668/fx/cmdsrc' }, version: '1.0.0' },
    {
      name: 'arch',
      source: { source: 'archive', url: 'https://example.invalid/arch.zip' },
      strict: false,
      version: '1.0.0',
      description: 'a',
      headersHelper: '/bin/echo {}',
    },
  ],
}
const REVISION = 'sha256:de04a4c1cda16acee1989552504eb1d23e15efebecb9972d32e992b42ac2395f'
const COMMAND: ShownCommand = {
  kind: 'command_source',
  pluginId: 'cmdp@lcm',
  command: 'echo /tmp/f1668/fx/cmdsrc',
  mode: 'copy',
  catalogRevision: REVISION,
}
const HELPER: ShownCommand = {
  kind: 'entry_helper',
  pluginId: 'arch@lcm',
  command: '/bin/echo {}',
  archiveUrl: 'https://example.invalid/arch.zip',
  catalogRevision: REVISION,
}

const dirs: string[] = []
afterEach(() => {
  mock.restore()
  _resetResultNonceForTesting()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function captureStdout(): string[] {
  const lines: string[] = []
  spyOn(processOutput, 'writeToStdout').mockImplementation(text => {
    lines.push(text)
  })
  return lines
}

test('the shown command sha256 matches official 2.1.332', () => {
  expect(shownCommandSha256(COMMAND)).toBe('90a6ef258a40f467d5a4d6873356ab376cdecc3017bdd84bf328d4285543f3a7')
  expect(shownCommandSha256(HELPER)).toBe('0f60d6ebb980409a20e610c1ff4b69f035bc0dfd96df47d1c495b5f30d46c1eb')
  // Reported extras are not part of the command.
  expect(shownCommandSha256({ ...COMMAND, acceptCommandMatched: false })).toBe(shownCommandSha256(COMMAND))
})

test('--accept-command matches the sha256 trimmed and in any case', () => {
  const sha = shownCommandSha256(HELPER)
  expect(acceptCommandMatches(`  ${sha.toUpperCase()}\n`, HELPER)).toBe(true)
  expect(acceptCommandMatches(sha, { ...HELPER, catalogRevision: 'sha256:other' })).toBe(false)
  expect(acceptCommandMatches(undefined, HELPER)).toBe(false)
})

test('a directory marketplace revision digests its catalog like official 2.1.332', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-rev-'))
  dirs.push(dir)
  mkdirSync(join(dir, '.claude-plugin'))
  // Formatting and key order are not part of the revision.
  writeFileSync(join(dir, '.claude-plugin/marketplace.json'), `\ufeff${JSON.stringify({ plugins: CATALOG.plugins, owner: CATALOG.owner, name: 'lcm' }, null, 3)}`)
  const known = spyOn(marketplaces, 'loadKnownMarketplacesConfigSafe').mockResolvedValue({
    lcm: { source: { source: 'directory', path: dir }, installLocation: dir, lastUpdated: '' },
    set: { source: { source: 'settings', name: 'set', plugins: [] }, installLocation: dir, lastUpdated: '' },
  } as never)
  try {
    expect(await catalogRevision('cmdp@lcm')).toBe(REVISION)
    expect(await catalogRevision('cmdp@set')).toMatch(/^settings:[0-9a-f]{64}$/)
    expect(await catalogRevision('cmdp@missing')).toMatch(/^unreadable:[0-9a-f-]{36}$/)
    writeFileSync(join(dir, 'package.json'), '{"name":"x"}')
    expect(await catalogRevision('cmdp@lcm')).not.toBe(REVISION)
  } finally {
    known.mockRestore()
  }
})

test('the result line keeps shownCommand only for a refused command, then the nonce', () => {
  process.env.CLAUDE_CODE_RESULT_NONCE = 'n-1'
  const lines = captureStdout()
  writePluginJsonResult({
    command: 'install',
    outcome: 'failed',
    plugin: 'arch@lcm',
    pluginId: undefined,
    scope: 'user',
    message: 'Aborted \u2014 the command was not run.',
    failureCode: 'entry_helper_unconfirmed',
    shownCommand: { ...HELPER, acceptCommandMatched: false },
  })
  writePluginJsonResult({ command: 'install', outcome: 'failed', message: 'x', failureCode: 'not_found', shownCommand: HELPER })
  expect(lines).toEqual([
    '{"command":"install","outcome":"failed","plugin":"arch@lcm","scope":"user","message":"Aborted — the command was not run.","failureCode":"entry_helper_unconfirmed","shownCommand":{"kind":"entry_helper","pluginId":"arch@lcm","command":"/bin/echo {}","archiveUrl":"https://example.invalid/arch.zip","catalogRevision":"sha256:de04a4c1cda16acee1989552504eb1d23e15efebecb9972d32e992b42ac2395f","acceptCommandMatched":false,"sha256":"0f60d6ebb980409a20e610c1ff4b69f035bc0dfd96df47d1c495b5f30d46c1eb"},"nonce":"n-1"}\n',
    '{"command":"install","outcome":"failed","message":"x","failureCode":"not_found","nonce":"n-1"}\n',
  ])
  // Read once, and hidden from anything the run starts.
  expect(process.env.CLAUDE_CODE_RESULT_NONCE).toBeUndefined()
})

test('characters a terminal could hide are written as \\u escapes', () => {
  expect(escapeResultLine('a\u200bb\u2028c\u007fd\u{e0001}e\u2800f é')).toBe(
    'a\\u200bb\\u2028c\\u007fd\\udb40\\udc01e\\u2800f é',
  )
})
