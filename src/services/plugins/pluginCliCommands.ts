/**
 * CLI command wrappers for plugin operations
 *
 * This module provides thin wrappers around the core plugin operations
 * that handle CLI-specific concerns like console output and process exit.
 *
 * For the core operations (without CLI side effects), see pluginOperations.ts
 */
import figures from 'figures'
import { cliSuccess } from '../../cli/exit.js'
import { type Progress, startProgress } from '../../cli/progress.js'
import { createInterface } from 'readline/promises'
import { errorMessage } from '../../utils/errors.js'
import { gracefulShutdown } from '../../utils/gracefulShutdown.js'
import { logError } from '../../utils/log.js'
import { getManagedPluginNames } from '../../utils/plugins/managedPlugins.js'
import { formatOrphanedDependenciesNote } from '../../utils/plugins/dependencyResolver.js'
import { parsePluginIdentifier } from '../../utils/plugins/pluginIdentifier.js'
import { getPluginReadFromFolder } from '../../utils/plugins/pluginLoader.js'
import type {
  CommandPluginSource,
  PluginScope,
} from '../../utils/plugins/schemas.js'
import { writeToStdout } from '../../utils/process.js'
import {
  buildPluginTelemetryFields,
  classifyPluginCommandError,
} from '../../utils/telemetry/pluginTelemetry.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
  logEvent,
} from '../analytics/index.js'
import {
  disableAllPluginsOp,
  disablePluginOp,
  enablePluginOp,
  type InstallableScope,
  findCommandSourceForInstall,
  findEntryHelperForInstall,
  findPrunablePlugins,
  installPluginOp,
  type PluginOperationResult,
  prunePluginsOp,
  uninstallPluginOp,
  updatePluginOp,
  VALID_INSTALLABLE_SCOPES,
  VALID_UPDATE_SCOPES,
} from './pluginOperations.js'
import { displayUrl, escapeShownCommand, PluginRefusalError } from '../../utils/plugins/archiveInstall.js'
import { unreviewedCommandSourceMessage } from '../../utils/plugins/commandSource.js'
import {
  acceptCommandMatches,
  catalogRevision,
  type ShownCommand,
  takeResultNonce,
  writePluginJsonResult,
} from './pluginJsonResult.js'

export { VALID_INSTALLABLE_SCOPES, VALID_UPDATE_SCOPES }

type PluginCliCommand =
  | 'install'
  | 'uninstall'
  | 'enable'
  | 'disable'
  | 'disable-all'
  | 'update'
  | 'prune'

/** An operation's failure result, with the code `--json` reports for it. */
class PluginOperationFailedError extends Error {
  constructor(
    message: string,
    readonly failureCode = 'op_failed',
    readonly meta?: Partial<PluginOperationResult>,
  ) {
    super(message)
  }
}

// The fields of a `--json` failure line that the error itself doesn't carry.
type JsonFailure = {
  scope: string | undefined
  pluginId?: string
  shownCommand?: ShownCommand
}

// Official 2.1.332 J/hFo: the code a failed `--json` run reports.
function failureCodeOf(error: unknown): string {
  if (error instanceof PluginOperationFailedError || error instanceof PluginRefusalError)
    return error.failureCode
  return `error_${classifyPluginCommandError(error).replaceAll('-', '_')}`
}

/**
 * Generic error handler for plugin CLI commands. Emits
 * tengu_plugin_command_failed before exit so dashboards can compute a
 * success rate against the corresponding success events. With `json`, the
 * result line is written first; the message still goes to stderr.
 */
function handlePluginCommandError(
  error: unknown,
  command: PluginCliCommand,
  plugin?: string,
  progress?: Progress,
  json?: JsonFailure,
): never {
  logError(error)
  if (
    json &&
    (command === 'install' ||
      command === 'update' ||
      command === 'uninstall' ||
      command === 'enable' ||
      command === 'disable' ||
      command === 'disable-all')
  ) {
    const meta =
      error instanceof PluginOperationFailedError ? error.meta : undefined
    const normalizedCommand = command === 'disable-all' ? 'disable' : command
    writePluginJsonResult({
      command: normalizedCommand,
      outcome: 'failed',
      ...(command === 'disable-all' ? { all: true } : { plugin }),
      pluginId: json.pluginId,
      scope: json.scope,
      message: errorMessage(error),
      failureCode: failureCodeOf(error),
      ...(meta?.alreadyInGoalState !== undefined && {
        alreadyInGoalState: meta.alreadyInGoalState,
      }),
      ...(meta?.installedScope !== undefined && {
        installedScope: meta.installedScope,
      }),
      ...(meta?.reverseDependents !== undefined && {
        reverseDependents: meta.reverseDependents,
      }),
      ...(meta?.disableFirst !== undefined && {
        disableFirst: meta.disableFirst,
      }),
      ...(meta?.dependencies !== undefined && {
        dependencies: meta.dependencies,
      }),
      shownCommand: json.shownCommand,
    })
  }
  const operation = plugin
    ? `${command} plugin "${plugin}"`
    : command === 'disable-all'
      ? 'disable all plugins'
      : `${command} plugins`
  const message =
    error instanceof PluginRefusalError && (command === 'install' || command === 'update')
      ? error.message
      : `${figures.cross} Failed to ${operation}: ${errorMessage(error)}`
  if (progress) {
    progress.fail(message)
  } else {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.error(message)
  }
  const telemetryFields = plugin
    ? (() => {
        const { name, marketplace } = parsePluginIdentifier(plugin)
        return {
          _PROTO_plugin_name:
            name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
          ...(marketplace && {
            _PROTO_marketplace_name:
              marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
          }),
          ...buildPluginTelemetryFields(
            name,
            marketplace,
            getManagedPluginNames(),
          ),
        }
      })()
    : {}
  logEvent('tengu_plugin_command_failed', {
    command:
      command as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    error_category: classifyPluginCommandError(
      error,
    ) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    ...telemetryFields,
  })
  // eslint-disable-next-line custom-rules/no-process-exit
  process.exit(1)
}

type CommandDecision = 'accepted' | 'declined' | 'unconfirmed'

type CommandAcceptance = {
  yes: boolean
  // The shownCommand.sha256 of a command an earlier --json run reported.
  acceptCommand?: string
  // Receives the command as shown, for the --json result.
  onShown: (shown: ShownCommand) => void
}

/**
 * Official 2.1.332 W: -y/--yes, or an --accept-command naming the command
 * shown, accepts it; otherwise only a terminal can.
 */
async function decideShownCommand(
  { yes, acceptCommand }: CommandAcceptance,
  shown: ShownCommand,
  question: string,
): Promise<CommandDecision> {
  if (yes || acceptCommandMatches(acceptCommand, shown)) return 'accepted'
  const interactive = process.stdout.isTTY && process.stdin.isTTY
  if (!interactive && acceptCommand !== undefined) {
    writeToStdout(
      '--accept-command does not name the command shown above (it may have changed since it was shown), so it was not run. Show it to the person again before accepting it.\n',
    )
    return 'unconfirmed'
  }
  if (!interactive) {
    writeToStdout(
      'Not an interactive terminal, so the command was only displayed, not accepted. Re-run in a terminal to confirm it, or pass -y/--yes to accept the command shown above.\n',
    )
    return 'unconfirmed'
  }
  return (await askToRunCommand(question)) ? 'accepted' : 'declined'
}

// Official 2.1.332 Y: with --accept-command, the result says whether it matched.
function reportShown(
  acceptance: CommandAcceptance,
  shown: ShownCommand,
  changed = false,
): void {
  acceptance.onShown({
    ...shown,
    ...(acceptance.acceptCommand !== undefined && {
      acceptCommandMatched: acceptCommandMatches(acceptance.acceptCommand, shown),
    }),
    ...(changed && { previousAcceptance: 'changed' as const }),
  })
}

/**
 * Show a `command` plugin source and ask the user to accept running it. An
 * update names the command it replaces.
 */
async function confirmCommandSourceInTerminal(
  pluginId: string,
  source: CommandPluginSource,
  acceptance: CommandAcceptance,
  acceptedCommand?: string,
): Promise<CommandDecision> {
  const shown: ShownCommand = {
    kind: 'command_source',
    pluginId,
    command: source.command,
    mode: source.mode === 'link' ? 'link' : 'copy',
    catalogRevision: await catalogRevision(pluginId),
  }
  reportShown(acceptance, shown, acceptedCommand !== undefined)
  const { name, marketplace } = parsePluginIdentifier(pluginId)
  writeToStdout(
    `"${name}" is installed by running a command from marketplace "${marketplace}" on this machine${acceptedCommand === undefined ? '' : ' \u2014 and that command (or how its output is used) CHANGED since you accepted it'}:\n  ${source.command}\n  (${source.mode === 'link' ? 'mode "link": its output directory is used in place (linked, not copied)' : 'mode "copy": its output directory is copied into the plugin cache'})\n`,
  )
  return decideShownCommand(acceptance, shown, 'Run this command now? [y/N] ')
}

// Official 2.1.329 XQi/kNo: show an archive entry's headersHelper, then accept
// it with -y/--yes, --accept-command or an answer in a terminal.
async function confirmEntryHelperInTerminal(
  pluginId: string,
  helper: { command: string; archiveUrl: string },
  acceptance: CommandAcceptance,
): Promise<CommandDecision> {
  const shownCommand: ShownCommand = {
    kind: 'entry_helper',
    pluginId,
    command: helper.command,
    archiveUrl: displayUrl(helper.archiveUrl),
    catalogRevision: await catalogRevision(pluginId),
  }
  reportShown(acceptance, shownCommand)
  const shown = escapeShownCommand(helper.command)
  writeToStdout(
    `Fetching this plugin's archive sends helper-minted headers to ${displayUrl(helper.archiveUrl)}; ${shown.escaped ? 'WARNING: The command contains non-ASCII, hidden or control characters (shown as \\u{\u2026} escapes). Do not proceed unless you expected them. ' : ''}the local command it runs (headersHelper) is: ${shown.text}\n`,
  )
  return decideShownCommand(acceptance, shownCommand, 'Run this command now? [y/N] ')
}

async function askToRunCommand(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = await rl.question(question)
    return /^y(es)?$/i.test(answer.trim())
  } catch {
    return false
  } finally {
    rl.close()
  }
}

/**
 * CLI command: Install a plugin non-interactively
 * @param plugin Plugin identifier (name or plugin@marketplace)
 * @param scope Installation scope: user, project, or local (defaults to 'user')
 */
export async function installPlugin(
  plugin: string,
  scope: InstallableScope = 'user',
  {
    yes = false,
    json = false,
    acceptCommand,
  }: { yes?: boolean; json?: boolean; acceptCommand?: string } = {},
): Promise<void> {
  if (json) takeResultNonce()
  let progress: Progress | undefined
  // The command shown and not accepted, which a --json failure reports.
  let shownCommand: ShownCommand | undefined
  const acceptance: CommandAcceptance = {
    yes,
    acceptCommand,
    onShown: shown => {
      shownCommand = shown
    },
  }
  const startInstalling = async () => {
    if (!json) progress = await startProgress(`Installing plugin "${plugin}"...`)
  }
  // Official 2.1.332: a command refused before the install is reported, on
  // stdout, as aborted.
  const abort = (message: string, failureCode: string): never => {
    if (json)
      writePluginJsonResult({ command: 'install', outcome: 'failed', plugin, scope, message, failureCode, shownCommand })
    else writeToStdout(`${message}\n`)
    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(1)
  }
  try {
    const entryHelper = await findEntryHelperForInstall(plugin, scope).catch(
      async (error: unknown) => {
        await startInstalling()
        throw error
      },
    )
    if (entryHelper) {
      const decision = await confirmEntryHelperInTerminal(entryHelper.pluginId, entryHelper, acceptance)
      if (decision !== 'accepted')
        abort(
          'Aborted \u2014 the command was not run.',
          decision === 'declined' ? 'entry_helper_declined' : 'entry_helper_unconfirmed',
        )
      shownCommand = undefined
    }
    const commandSource = await findCommandSourceForInstall(plugin, scope).catch(
      async (error: unknown) => {
        await startInstalling()
        throw error
      },
    )
    let commandDecision: CommandDecision | undefined
    if (commandSource) {
      commandDecision = await confirmCommandSourceInTerminal(
        commandSource.pluginId,
        commandSource.source,
        acceptance,
      )
      if (commandDecision === 'declined') {
        abort('Aborted.', 'command_source_declined')
      }
      if (commandDecision === 'unconfirmed') {
        await startInstalling()
        throw new PluginRefusalError(
          unreviewedCommandSourceMessage(
            commandSource.pluginId,
            commandSource.source,
          ),
          'command_source_refused',
        )
      }
      shownCommand = undefined
    }
    await startInstalling()
    const result = await installPluginOp(plugin, scope, {
      confirmCommandSource: async (id, source) => {
        progress?.end()
        commandDecision = await confirmCommandSourceInTerminal(id, source, acceptance)
        if (commandDecision === 'accepted') shownCommand = undefined
        return commandDecision === 'accepted'
      },
      commandSourceApproved: commandDecision === 'accepted',
      entryHelper,
    })
    if (commandDecision === 'declined') abort('Aborted.', 'command_source_declined')
    if (!result.success) {
      if (result.aborted) {
        throw new PluginRefusalError(result.message, result.failureCode)
      }
      throw new PluginOperationFailedError(
        result.message,
        result.failureCode,
        result,
      )
    }
    progress?.end()

    if (json)
      writePluginJsonResult({
        command: 'install',
        outcome: 'ok',
        plugin,
        pluginId: result.pluginId,
        scope: result.scope ?? scope,
        message: result.message,
        ...(result.installedVersion !== undefined && {
          installedVersion: result.installedVersion,
        }),
        ...(result.availableVersion !== undefined && {
          availableVersion: result.availableVersion,
        }),
      })
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    else console.log(cliSuccess(result.message))

    // _PROTO_* routes to PII-tagged plugin_name/marketplace_name BQ columns.
    // Unredacted plugin_id was previously logged to general-access
    // additional_metadata for all users — dropped in favor of the privileged
    // column route.
    const { name, marketplace } = parsePluginIdentifier(
      result.pluginId || plugin,
    )
    logEvent('tengu_plugin_installed_cli', {
      _PROTO_plugin_name:
        name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      ...(marketplace && {
        _PROTO_marketplace_name:
          marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      }),
      scope: (result.scope ||
        scope) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      install_source:
        'cli-explicit' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      ...buildPluginTelemetryFields(name, marketplace, getManagedPluginNames()),
    })

    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(0)
  } catch (error) {
    handlePluginCommandError(error, 'install', plugin, progress, json ? { scope, shownCommand } : undefined)
  }
}

/**
 * CLI command: Uninstall a plugin non-interactively
 * @param plugin Plugin name or plugin@marketplace identifier
 * @param scope Uninstall from scope: user, project, or local (defaults to 'user')
 */
export async function uninstallPlugin(
  plugin: string,
  scope: InstallableScope = 'user',
  keepData = false,
  prune = false,
  yes = false,
  json = false,
): Promise<void> {
  if (json) takeResultNonce()
  try {
    const result = await uninstallPluginOp(plugin, scope, !keepData)

    if (!result.success) {
      throw new PluginOperationFailedError(
        result.message,
        result.failureCode,
        result,
      )
    }

    if (json) {
      writePluginJsonResult({
        command: 'uninstall',
        outcome: 'ok',
        plugin,
        pluginId: result.pluginId,
        scope: result.scope ?? scope,
        keptData: Boolean(keepData),
        message: result.message,
        ...(result.cleanupWarnings?.length
          ? { warnings: result.cleanupWarnings }
          : {}),
      })
    } else {
      // The plugin is gone either way; a failed scan only loses the follow-up.
      let followUp: string
      try {
        followUp = prune
          ? `\n${await prunePluginsOp(scope, { yes, deleteDataDir: !keepData, confirm: confirmPrune })}`
          : formatOrphanedDependenciesNote(
              (await findPrunablePlugins(scope)).orphans,
              scope,
            )
      } catch (error) {
        logError(error)
        followUp = `\n(${prune ? 'prune' : 'orphan scan'} failed: ${errorMessage(error)})`
      }
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(
        prune ? `${figures.tick} ${result.message}${followUp}` : cliSuccess(`${result.message}${followUp}`),
      )
    }

    const { name, marketplace } = parsePluginIdentifier(
      result.pluginId || plugin,
    )
    logEvent('tengu_plugin_uninstalled_cli', {
      _PROTO_plugin_name:
        name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      ...(marketplace && {
        _PROTO_marketplace_name:
          marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      }),
      scope: (result.scope ||
        scope) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      ...buildPluginTelemetryFields(name, marketplace, getManagedPluginNames()),
    })

    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(0)
  } catch (error) {
    handlePluginCommandError(
      error,
      'uninstall',
      plugin,
      undefined,
      json ? { scope } : undefined,
    )
  }
}

async function confirmPrune(listing: string): Promise<boolean> {
  writeToStdout(`${listing}\n`)
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = (await rl.question('Remove? [y/N] ')).trim().toLowerCase()
    return answer === 'y' || answer === 'yes'
  } catch {
    return false
  } finally {
    rl.close()
  }
}

/**
 * CLI command: Remove auto-installed dependencies that are no longer needed
 */
export async function prunePlugins(
  scope: InstallableScope = 'user',
  options: { dryRun?: boolean; yes?: boolean } = {},
): Promise<void> {
  try {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(
      await prunePluginsOp(scope, { ...options, confirm: confirmPrune }),
    )
    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(0)
  } catch (error) {
    handlePluginCommandError(error, 'prune')
  }
}

/**
 * CLI command: Enable a plugin non-interactively
 * @param plugin Plugin name or plugin@marketplace identifier
 * @param scope Optional scope. If not provided, finds the most specific scope for the current project.
 */
export async function enablePlugin(
  plugin: string,
  scope?: InstallableScope,
  options: { json?: boolean } = {},
): Promise<void> {
  const json = Boolean(options.json)
  if (json) takeResultNonce()
  try {
    const result = await enablePluginOp(plugin, scope)

    if (!result.success) {
      throw new PluginOperationFailedError(
        result.message,
        result.failureCode,
        result,
      )
    }

    if (json) {
      writePluginJsonResult({
        command: 'enable',
        outcome: 'ok',
        plugin,
        pluginId: result.pluginId,
        scope: result.scope,
        message: result.message,
      })
    } else {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(cliSuccess(result.message))
    }

    const { name, marketplace } = parsePluginIdentifier(
      result.pluginId || plugin,
    )
    logEvent('tengu_plugin_enabled_cli', {
      _PROTO_plugin_name:
        name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      ...(marketplace && {
        _PROTO_marketplace_name:
          marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      }),
      scope:
        result.scope as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      ...buildPluginTelemetryFields(name, marketplace, getManagedPluginNames()),
    })

    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(0)
  } catch (error) {
    handlePluginCommandError(
      error,
      'enable',
      plugin,
      undefined,
      json ? { scope } : undefined,
    )
  }
}

/**
 * CLI command: Disable a plugin non-interactively
 * @param plugin Plugin name or plugin@marketplace identifier
 * @param scope Optional scope. If not provided, finds the most specific scope for the current project.
 */
export async function disablePlugin(
  plugin: string,
  scope?: InstallableScope,
  options: { json?: boolean } = {},
): Promise<void> {
  const json = Boolean(options.json)
  if (json) takeResultNonce()
  try {
    const result = await disablePluginOp(plugin, scope)

    if (!result.success) {
      throw new PluginOperationFailedError(
        result.message,
        result.failureCode,
        result,
      )
    }

    if (json) {
      writePluginJsonResult({
        command: 'disable',
        outcome: 'ok',
        plugin,
        pluginId: result.pluginId,
        scope: result.scope,
        message: result.message,
      })
    } else {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(cliSuccess(result.message))
    }

    const { name, marketplace } = parsePluginIdentifier(
      result.pluginId || plugin,
    )
    logEvent('tengu_plugin_disabled_cli', {
      _PROTO_plugin_name:
        name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      ...(marketplace && {
        _PROTO_marketplace_name:
          marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
      }),
      scope:
        result.scope as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      ...buildPluginTelemetryFields(name, marketplace, getManagedPluginNames()),
    })

    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(0)
  } catch (error) {
    handlePluginCommandError(
      error,
      'disable',
      plugin,
      undefined,
      json ? { scope } : undefined,
    )
  }
}

/**
 * CLI command: Disable all enabled plugins non-interactively
 */
export async function disableAllPlugins(
  options: { json?: boolean } = {},
): Promise<void> {
  const json = Boolean(options.json)
  if (json) takeResultNonce()
  try {
    const result = await disableAllPluginsOp()

    if (!result.success) {
      throw new PluginOperationFailedError(
        result.message,
        result.failureCode,
        result,
      )
    }

    if (json) {
      writePluginJsonResult({
        command: 'disable',
        outcome: 'ok',
        all: true,
        message: result.message,
      })
    } else {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(cliSuccess(result.message))
    }

    logEvent('tengu_plugin_disabled_all_cli', {})

    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(0)
  } catch (error) {
    handlePluginCommandError(
      error,
      'disable-all',
      undefined,
      undefined,
      json ? { scope: undefined } : undefined,
    )
  }
}

/**
 * CLI command: Update a plugin non-interactively
 * @param plugin Plugin name or plugin@marketplace identifier
 * @param scope Scope to update; without one, the most specific installed scope
 */
export async function updatePluginCli(
  plugin: string,
  scope: PluginScope | undefined,
  {
    yes = false,
    json = false,
    acceptCommand,
  }: { yes?: boolean; json?: boolean; acceptCommand?: string } = {},
): Promise<void> {
  if (json) takeResultNonce()
  let pluginId: string | undefined
  // The command shown and not accepted, which a --json failure reports.
  let shownCommand: ShownCommand | undefined
  const acceptance: CommandAcceptance = {
    yes,
    acceptCommand,
    onShown: shown => {
      shownCommand = shown
    },
  }
  try {
    if (!json)
      writeToStdout(
        `Checking for updates for plugin "${plugin}"${scope ? ` at ${scope} scope` : ''}…\n`,
      )

    let commandDecision: CommandDecision | undefined
    let entryHelperDecision: CommandDecision | undefined
    const result = await updatePluginOp(plugin, scope, {
      confirmCommandSource: async (id, source, acceptedCommand) => {
        commandDecision = await confirmCommandSourceInTerminal(id, source, acceptance, acceptedCommand)
        if (commandDecision === 'accepted') shownCommand = undefined
        return commandDecision === 'accepted'
      },
      confirmEntryHelper: async (id, helper) => {
        entryHelperDecision = await confirmEntryHelperInTerminal(id, helper, acceptance)
        if (entryHelperDecision === 'accepted') shownCommand = undefined
        return entryHelperDecision === 'accepted'
      },
    })
    // Official 2.1.332 refuses an unaccepted command in the installer, whose
    // failure names no plugin id.
    pluginId = result.failureCode === 'command_source_refused' ? undefined : result.pluginId

    if (!result.success) {
      const failureCode =
        entryHelperDecision === 'declined'
          ? 'entry_helper_declined'
          : entryHelperDecision === 'unconfirmed'
            ? 'entry_helper_unconfirmed'
            : result.failureCode
      const aborted = result.aborted || commandDecision === 'declined'
      const message =
        commandDecision === 'declined'
          ? 'Aborted \u2014 the command was not run.'
          : result.message
      if (!aborted) throw new PluginOperationFailedError(message, failureCode)
      if (json)
        writePluginJsonResult({
          command: 'update',
          outcome: 'failed',
          plugin,
          pluginId,
          scope,
          message,
          failureCode,
          shownCommand,
        })
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.error(message)
      await gracefulShutdown(1)
      return
    }

    if (json)
      writePluginJsonResult({
        command: 'update',
        outcome: 'ok',
        plugin,
        pluginId: result.pluginId,
        scope: result.scope ?? scope,
        message: result.message,
        updateOutcome: result.alreadyUpToDate ? 'up_to_date' : 'updated',
        oldVersion: result.oldVersion,
        newVersion: result.newVersion,
      })
    else {
      if (result.alreadyUpToDate) {
        // A plugin read in place from a directory marketplace has no cached copy to refresh.
        const resolvedId = result.pluginId || plugin
        const folder = await getPluginReadFromFolder(resolvedId)
        if (folder) {
          writeToStdout(
            `${parsePluginIdentifier(resolvedId).name} is read from its folder, ${folder}: nothing to update. Edits there take effect at the next session start or /reload-plugins.\n`,
          )
        }
      }
      writeToStdout(`${figures.tick} ${result.message}\n`)
    }

    if (!result.alreadyUpToDate) {
      const { name, marketplace } = parsePluginIdentifier(
        result.pluginId || plugin,
      )
      logEvent('tengu_plugin_updated_cli', {
        _PROTO_plugin_name:
          name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
        ...(marketplace && {
          _PROTO_marketplace_name:
            marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
        }),
        old_version: (result.oldVersion ||
          'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        new_version: (result.newVersion ||
          'unknown') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        ...buildPluginTelemetryFields(
          name,
          marketplace,
          getManagedPluginNames(),
        ),
      })
    }

    await gracefulShutdown(0)
  } catch (error) {
    handlePluginCommandError(error, 'update', plugin, undefined, json ? { scope, pluginId, shownCommand } : undefined)
  }
}
