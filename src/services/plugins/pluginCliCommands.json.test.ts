import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as shutdown from '../../utils/gracefulShutdown.js'
import * as marketplaces from '../../utils/plugins/marketplaceManager.js'
import { installPlugin, updatePluginCli } from './pluginCliCommands.js'
import { _resetResultNonceForTesting } from './pluginJsonResult.js'
import * as operations from './pluginOperations.js'

// `plugin install|update --json` around the headersHelper and command-source
// confirmations, as official 2.1.332 prints them off a terminal.
const dir = mkdtempSync(join(tmpdir(), 'plugin-json-'))
mkdirSync(join(dir, '.claude-plugin'))
writeFileSync(join(dir, '.claude-plugin/marketplace.json'), '{"name":"m","plugins":[]}')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const HELPER = { command: '/bin/echo {}', archiveUrl: 'https://example.invalid/a.zip?token=1', pluginId: 'a@m' }
const DISCLOSURE =
  "Fetching this plugin's archive sends helper-minted headers to https://example.invalid/a.zip; the local command it runs (headersHelper) is: /bin/echo {}\n"
const NOT_A_TERMINAL =
  'Not an interactive terminal, so the command was only displayed, not accepted. Re-run in a terminal to confirm it, or pass -y/--yes to accept the command shown above.\n'
const MISMATCH =
  '--accept-command does not name the command shown above (it may have changed since it was shown), so it was not run. Show it to the person again before accepting it.\n'

let out: string
let err: string
let exitCode: number | undefined
const isTTY = { stdin: process.stdin.isTTY, stdout: process.stdout.isTTY }

function reset(): void {
  out = ''
  err = ''
  exitCode = undefined
}

beforeEach(() => {
  reset()
  process.stdin.isTTY = false
  process.stdout.isTTY = false
  // The real exit never returns, so output after the first one is dropped.
  spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    if (exitCode === undefined) out += chunk
    return true
  }) as typeof process.stdout.write)
  spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (exitCode === undefined) err += `${args.join(' ')}\n`
  })
  spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    if (exitCode === undefined) out += `${args.join(' ')}\n`
  })
  spyOn(process, 'exit').mockImplementation(((code: number) => {
    exitCode ??= code
    throw new Error('exit')
  }) as typeof process.exit)
  spyOn(shutdown, 'gracefulShutdown').mockImplementation((async (code: number) => {
    exitCode ??= code
  }) as typeof shutdown.gracefulShutdown)
  spyOn(marketplaces, 'loadKnownMarketplacesConfigSafe').mockResolvedValue({
    m: { source: { source: 'directory', path: dir }, installLocation: dir, lastUpdated: '' },
  } as never)
})

afterEach(() => {
  process.stdin.isTTY = isTTY.stdin
  process.stdout.isTTY = isTTY.stdout
  mock.restore()
  _resetResultNonceForTesting()
})

function resultLine(): Record<string, any> {
  const lines = out.trimEnd().split('\n')
  return JSON.parse(lines.at(-1)!)
}

test('an unconfirmed headersHelper is reported with the command shown, and nothing installs', async () => {
  spyOn(operations, 'findEntryHelperForInstall').mockResolvedValue(HELPER)
  const install = spyOn(operations, 'installPluginOp')
  await installPlugin('a@m', 'user', { json: true }).catch(() => {})
  expect(install).not.toHaveBeenCalled()
  expect(exitCode).toBe(1)
  expect(err).toBe('')
  expect(out).toStartWith(`${DISCLOSURE}${NOT_A_TERMINAL}{"command":"install","outcome":"failed","plugin":"a@m","scope":"user","message":"Aborted — the command was not run.","failureCode":"entry_helper_unconfirmed","shownCommand":{"kind":"entry_helper","pluginId":"a@m","command":"/bin/echo {}","archiveUrl":"https://example.invalid/a.zip","catalogRevision":"sha256:`)
  expect(resultLine().shownCommand.sha256).toMatch(/^[0-9a-f]{64}$/)
})

test('without --json the aborted install is printed on stdout', async () => {
  spyOn(operations, 'findEntryHelperForInstall').mockResolvedValue(HELPER)
  await installPlugin('a@m', 'user').catch(() => {})
  expect(out).toBe(`${DISCLOSURE}${NOT_A_TERMINAL}Aborted — the command was not run.\n`)
  expect(err).toBe('')
})

test('--accept-command accepts exactly the command a --json run reported', async () => {
  spyOn(operations, 'findEntryHelperForInstall').mockResolvedValue(HELPER)
  const install = spyOn(operations, 'installPluginOp').mockResolvedValue({
    success: true,
    message: 'Successfully installed plugin: a@m (scope: user)',
    pluginId: 'a@m',
    scope: 'user',
  })
  await installPlugin('a@m', 'user', { json: true }).catch(() => {})
  const sha: string = resultLine().shownCommand.sha256

  reset()
  await installPlugin('a@m', 'user', { json: true, acceptCommand: 'f'.repeat(64) }).catch(() => {})
  expect(out).toContain(MISMATCH)
  expect(resultLine()).toMatchObject({ failureCode: 'entry_helper_unconfirmed', shownCommand: { acceptCommandMatched: false, sha256: sha } })
  expect(install).not.toHaveBeenCalled()

  reset()
  await installPlugin('a@m', 'user', { json: true, acceptCommand: ` ${sha.toUpperCase()} ` }).catch(() => {})
  expect(install).toHaveBeenCalledTimes(1)
  expect(install.mock.calls[0]![2]!.entryHelper).toBe(HELPER)
  expect(exitCode).toBe(0)
  // No progress line: stdout is the disclosure and the result.
  expect(out).toBe(`${DISCLOSURE}{"command":"install","outcome":"ok","plugin":"a@m","pluginId":"a@m","scope":"user","message":"Successfully installed plugin: a@m (scope: user)"}\n`)
})

test('a command source not accepted reports its code and the command shown', async () => {
  spyOn(operations, 'findEntryHelperForInstall').mockResolvedValue(undefined)
  spyOn(operations, 'installPluginOp').mockImplementation(async (_plugin, _scope, options) => {
    const accepted = await options!.confirmCommandSource!('c@m', { source: 'command', command: 'echo d', mode: 'copy' } as never)
    return accepted
      ? { success: true, message: 'ok' }
      : { success: false, message: 'not accepted', failureCode: 'command_source_refused' }
  })
  await installPlugin('c@m', 'user', { json: true, acceptCommand: 'nope' }).catch(() => {})
  expect(exitCode).toBe(1)
  expect(out).toStartWith(
    `"c" is installed by running a command from marketplace "m" on this machine:\n  echo d\n  (mode "copy": its output directory is copied into the plugin cache)\n${MISMATCH}`,
  )
  expect(resultLine()).toMatchObject({
    command: 'install',
    outcome: 'failed',
    message: 'not accepted',
    failureCode: 'command_source_refused',
    shownCommand: { kind: 'command_source', pluginId: 'c@m', command: 'echo d', mode: 'copy', acceptCommandMatched: false },
  })
  expect(err).toBe('✘ Failed to install plugin "c@m": not accepted\n')
})

test('update --json reports the outcome, the code of a failure, and no progress line', async () => {
  spyOn(operations, 'updatePluginOp').mockResolvedValue({
    success: true,
    message: 'p is already at the latest version (1.0.0).',
    pluginId: 'p@m',
    oldVersion: '1.0.0',
    newVersion: '1.0.0',
    alreadyUpToDate: true,
    scope: 'user',
  })
  await updatePluginCli('p@m', undefined, { json: true })
  expect(exitCode).toBe(0)
  expect(out).toBe('{"command":"update","outcome":"ok","plugin":"p@m","pluginId":"p@m","scope":"user","message":"p is already at the latest version (1.0.0).","updateOutcome":"up_to_date","oldVersion":"1.0.0","newVersion":"1.0.0"}\n')

  reset()
  spyOn(operations, 'updatePluginOp').mockResolvedValue({
    success: false,
    message: 'Plugin "p" is not installed',
    pluginId: 'p@m',
    failureCode: 'not_installed',
  })
  await updatePluginCli('p@m', undefined, { json: true }).catch(() => {})
  expect(exitCode).toBe(1)
  expect(out).toBe('{"command":"update","outcome":"failed","plugin":"p@m","pluginId":"p@m","message":"Plugin \\"p\\" is not installed","failureCode":"not_installed"}\n')
  expect(err).toBe('✘ Failed to update plugin "p@m": Plugin "p" is not installed\n')
})

test('update --json reports an unconfirmed headersHelper and prints the refusal as is', async () => {
  spyOn(operations, 'updatePluginOp').mockImplementation(async (_plugin, scope, options) => {
    const accepted = await options!.confirmEntryHelper!('a@m', HELPER)
    return accepted
      ? { success: true, message: 'updated', pluginId: 'a@m', scope: 'user' }
      : {
          success: false,
          message: 'Aborted \u2014 the headersHelper command was not confirmed, so it was not run.',
          aborted: true,
          pluginId: 'a@m',
          scope: scope ?? 'user',
        }
  })
  await updatePluginCli('a@m', undefined, { json: true })
  expect(exitCode).toBe(1)
  expect(out).toStartWith(DISCLOSURE + NOT_A_TERMINAL)
  expect(resultLine()).toMatchObject({
    command: 'update',
    outcome: 'failed',
    pluginId: 'a@m',
    failureCode: 'entry_helper_unconfirmed',
    shownCommand: { kind: 'entry_helper', command: '/bin/echo {}' },
  })
  expect(resultLine().scope).toBeUndefined()
  expect(err).toBe('Aborted \u2014 the headersHelper command was not confirmed, so it was not run.\n')

  reset()
  await updatePluginCli('a@m', undefined, { json: true, yes: true })
  expect(exitCode).toBe(0)
  expect(resultLine()).toMatchObject({ outcome: 'ok', updateOutcome: 'updated' })
})
