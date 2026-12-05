import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pluginUninstallHandler } from '../../cli/handlers/plugins.js'
import * as shutdown from '../../utils/gracefulShutdown.js'
import { COMMAND_SOURCES_DISABLED_MESSAGE } from '../../utils/plugins/archiveInstall.js'
import { changedCommandSourceMessage, unreviewedCommandSourceMessage } from '../../utils/plugins/commandSource.js'
import * as marketplaces from '../../utils/plugins/marketplaceManager.js'
import * as settingsModule from '../../utils/settings/settings.js'
import {
  disableAllPlugins,
  disablePlugin,
  enablePlugin,
  installPlugin,
  uninstallPlugin,
  updatePluginCli,
} from './pluginCliCommands.js'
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

test('install pre-confirm prints disclosure before Installing line and bare refusal on stderr (#1691)', async () => {
  const src = { source: 'command' as const, command: 'echo /path/to/plugin', mode: 'copy' as const }
  spyOn(operations, 'findEntryHelperForInstall').mockResolvedValue(undefined)
  spyOn(operations, 'findCommandSourceForInstall').mockResolvedValue({ pluginId: 'cmdp2@m', source: src })
  const install = spyOn(operations, 'installPluginOp')
  await installPlugin('cmdp2@m', 'user').catch(() => {})
  expect(install).not.toHaveBeenCalled()
  expect(exitCode).toBe(1)
  expect(out).toBe(
    `"cmdp2" is installed by running a command from marketplace "m" on this machine:\n  echo /path/to/plugin\n  (mode "copy": its output directory is copied into the plugin cache)\n${NOT_A_TERMINAL}Installing plugin "cmdp2@m"...\n`,
  )
  expect(err).toBe(`${unreviewedCommandSourceMessage('cmdp2@m', src)}\n`)

  reset()
  await installPlugin('cmdp2@m', 'user', { json: true }).catch(() => {})
  expect(exitCode).toBe(1)
  expect(out).not.toContain('Installing plugin')
  expect(resultLine()).toMatchObject({
    command: 'install',
    outcome: 'failed',
    plugin: 'cmdp2@m',
    scope: 'user',
    message: unreviewedCommandSourceMessage('cmdp2@m', src),
    failureCode: 'command_source_refused',
    shownCommand: { kind: 'command_source', pluginId: 'cmdp2@m', command: 'echo /path/to/plugin', mode: 'copy' },
  })
  expect(resultLine().pluginId).toBeUndefined()
  expect(err).toBe(`${unreviewedCommandSourceMessage('cmdp2@m', src)}\n`)
})

test('update command change refusal prints official 2.1.337 message without ✘ Failed prefix (#1691)', async () => {
  const nextSrc = { source: 'command' as const, command: 'printf /tmp/p', mode: 'copy' as const }
  spyOn(operations, 'updatePluginOp').mockImplementation(async (_plugin, scope, options) => {
    await options!.confirmCommandSource!('cmdp@m', nextSrc, 'echo /tmp/p')
    return {
      success: false,
      aborted: true,
      message: changedCommandSourceMessage('cmdp@m', nextSrc),
      pluginId: 'cmdp@m',
      scope: scope ?? 'user',
      failureCode: 'command_source_refused',
    }
  })
  await updatePluginCli('cmdp@m', 'project', { json: true })
  expect(exitCode).toBe(1)
  expect(err).toBe(`${changedCommandSourceMessage('cmdp@m', nextSrc)}\n`)
  expect(resultLine()).toMatchObject({
    command: 'update',
    outcome: 'failed',
    plugin: 'cmdp@m',
    scope: 'project',
    failureCode: 'command_source_refused',
    shownCommand: { kind: 'command_source', previousAcceptance: 'changed' },
  })
})

test('install --json already installed reports installedVersion and optional availableVersion (#1694)', async () => {
  spyOn(operations, 'findEntryHelperForInstall').mockResolvedValue(undefined)
  spyOn(operations, 'findCommandSourceForInstall').mockResolvedValue(undefined)
  spyOn(operations, 'installPluginOp').mockResolvedValue({
    success: true,
    message: 'Plugin "inpl@m" is already installed (scope: user)',
    pluginId: 'inpl@m',
    scope: 'user',
    installedVersion: '1.0.0',
    availableVersion: '2.0.0',
  })
  await installPlugin('inpl@m', 'user', { json: true }).catch(() => {})
  expect(exitCode).toBe(0)
  expect(resultLine()).toEqual({
    command: 'install',
    outcome: 'ok',
    plugin: 'inpl@m',
    pluginId: 'inpl@m',
    scope: 'user',
    message: 'Plugin "inpl@m" is already installed (scope: user)',
    installedVersion: '1.0.0',
    availableVersion: '2.0.0',
  })
})

test('uninstall, enable, disable, and disable --all --json emit parity schemas and failure metadata (#1694)', async () => {
  process.env.CLAUDE_CODE_RESULT_NONCE = 'nonce-1694'
  spyOn(operations, 'uninstallPluginOp').mockResolvedValueOnce({
    success: true,
    message: 'Successfully uninstalled plugin: p (scope: user)',
    pluginId: 'p@m',
    scope: 'user',
  })
  await uninstallPlugin('p@m', 'user', true, false, false, true).catch(() => {})
  expect(exitCode).toBe(0)
  expect(resultLine()).toEqual({
    command: 'uninstall',
    outcome: 'ok',
    plugin: 'p@m',
    pluginId: 'p@m',
    scope: 'user',
    keptData: true,
    message: 'Successfully uninstalled plugin: p (scope: user)',
    nonce: 'nonce-1694',
  })

  reset()
  spyOn(operations, 'uninstallPluginOp').mockResolvedValueOnce({
    success: false,
    message: 'Plugin "p@m" is enabled at project scope',
    failureCode: 'enabled_at_project_scope',
    installedScope: 'project',
  })
  await uninstallPlugin('p@m', 'user', false, false, false, true).catch(() => {})
  expect(exitCode).toBe(1)
  expect(resultLine()).toEqual({
    command: 'uninstall',
    outcome: 'failed',
    plugin: 'p@m',
    scope: 'user',
    message: 'Plugin "p@m" is enabled at project scope',
    failureCode: 'enabled_at_project_scope',
    installedScope: 'project',
    nonce: 'nonce-1694',
  })

  reset()
  await pluginUninstallHandler('p@m', { json: true, prune: true }).catch(() => {})
  expect(exitCode).toBe(1)
  expect(out).toBe('')
  expect(err).toBe('--json cannot be used with --prune\n')

  reset()
  spyOn(operations, 'disablePluginOp').mockResolvedValueOnce({
    success: false,
    message: 'alpha is still required by beta.',
    failureCode: 'required_by_dependents',
    reverseDependents: ['beta'],
    disableFirst: ['beta@m'],
  })
  await disablePlugin('alpha@m', undefined, { json: true }).catch(() => {})
  expect(exitCode).toBe(1)
  expect(resultLine()).toEqual({
    command: 'disable',
    outcome: 'failed',
    plugin: 'alpha@m',
    message: 'alpha is still required by beta.',
    failureCode: 'required_by_dependents',
    reverseDependents: ['beta'],
    disableFirst: ['beta@m'],
    nonce: 'nonce-1694',
  })
  expect('scope' in resultLine()).toBe(false)

  reset()
  spyOn(operations, 'enablePluginOp').mockResolvedValueOnce({
    success: false,
    message: 'Plugin "p@m" is already enabled at project scope',
    failureCode: 'already_in_goal_state',
    alreadyInGoalState: true,
  })
  await enablePlugin('p@m', 'project', { json: true }).catch(() => {})
  expect(exitCode).toBe(1)
  expect(resultLine()).toEqual({
    command: 'enable',
    outcome: 'failed',
    plugin: 'p@m',
    scope: 'project',
    message: 'Plugin "p@m" is already enabled at project scope',
    failureCode: 'already_in_goal_state',
    alreadyInGoalState: true,
    nonce: 'nonce-1694',
  })

  reset()
  spyOn(operations, 'disableAllPluginsOp').mockResolvedValueOnce({
    success: true,
    message: 'Disabled 2 plugins',
  })
  await disableAllPlugins({ json: true }).catch(() => {})
  expect(exitCode).toBe(0)
  expect(resultLine()).toEqual({
    command: 'disable',
    outcome: 'ok',
    all: true,
    message: 'Disabled 2 plugins',
    nonce: 'nonce-1694',
  })
})

test('install --json under policySettings.disableAllHooks emits command_source_inactive and omits ✘ Failed prefix (#1668)', async () => {
  const src = { source: 'command' as const, command: 'echo /tmp/never-run', mode: 'copy' as const }
  const origGetSettings = settingsModule.getSettingsForSource
  spyOn(settingsModule, 'getSettingsForSource').mockImplementation(
    ((source: Parameters<typeof origGetSettings>[0]) =>
      source === 'policySettings'
        ? { disableAllHooks: true }
        : source === 'userSettings'
          ? {}
          : origGetSettings(source)) as typeof origGetSettings,
  )
  spyOn(marketplaces, 'loadKnownMarketplacesConfig').mockResolvedValue({
    m: {
      source: { source: 'directory', path: '/tmp/fake-mkt' },
      installLocation: '/tmp/fake-mkt',
      lastUpdated: new Date(0).toISOString(),
    },
  })
  spyOn(marketplaces, 'getPluginById').mockResolvedValue({
    entry: { name: 'made', source: src, strict: true },
    marketplaceInstallLocation: '/tmp/fake-mkt',
  })

  await installPlugin('made@m', 'user', { json: true }).catch(() => {})
  expect(exitCode).toBe(1)
  expect(err).toBe(`${COMMAND_SOURCES_DISABLED_MESSAGE}\n`)
  expect(err).not.toContain('Failed to install')
  expect(resultLine()).toEqual({
    command: 'install',
    outcome: 'failed',
    plugin: 'made@m',
    scope: 'user',
    message: COMMAND_SOURCES_DISABLED_MESSAGE,
    failureCode: 'command_source_inactive',
  })
})
