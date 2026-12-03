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
  findPrunablePlugins,
  findEntryHelperForInstall,
  installPluginOp,
  prunePluginsOp,
  uninstallPluginOp,
  updatePluginOp,
  VALID_INSTALLABLE_SCOPES,
  VALID_UPDATE_SCOPES,
} from './pluginOperations.js'
import { displayUrl, escapeShownCommand, PluginRefusalError } from '../../utils/plugins/archiveInstall.js'

export { VALID_INSTALLABLE_SCOPES, VALID_UPDATE_SCOPES }

type PluginCliCommand =
  | 'install'
  | 'uninstall'
  | 'enable'
  | 'disable'
  | 'disable-all'
  | 'update'
  | 'prune'

/**
 * Generic error handler for plugin CLI commands. Emits
 * tengu_plugin_command_failed before exit so dashboards can compute a
 * success rate against the corresponding success events.
 */
function handlePluginCommandError(
  error: unknown,
  command: PluginCliCommand,
  plugin?: string,
  progress?: Progress,
): never {
  logError(error)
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

/**
 * Show a `command` plugin source and ask the user to accept running it.
 */
async function confirmCommandSourceInTerminal(
  pluginId: string,
  source: CommandPluginSource,
  yes: boolean,
): Promise<boolean> {
  const { name, marketplace } = parsePluginIdentifier(pluginId)
  writeToStdout(
    `"${name}" is installed by running a command from marketplace "${marketplace}" on this machine:\n  ${source.command}\n  (${source.mode === 'link' ? 'mode "link": its output directory is used in place (linked, not copied)' : 'mode "copy": its output directory is copied into the plugin cache'})\n`,
  )
  if (yes) return true
  if (!process.stdin.isTTY) {
    writeToStdout(
      'Not an interactive terminal, so the command was only displayed, not accepted. Re-run in a terminal to confirm it, or pass -y/--yes to accept the command shown above.\n',
    )
    return false
  }
  return askToRunCommand('Run this command? [y/N] ')
}

// Official 2.1.329 XQi/kNo: show an archive entry's headersHelper, then accept
// it with -y/--yes or an answer in a terminal.
async function confirmEntryHelperInTerminal(
  helper: { command: string; archiveUrl: string },
  yes: boolean,
): Promise<boolean> {
  const shown = escapeShownCommand(helper.command)
  writeToStdout(
    `Fetching this plugin's archive sends helper-minted headers to ${displayUrl(helper.archiveUrl)}; ${shown.escaped ? 'WARNING: The command contains non-ASCII, hidden or control characters (shown as \\u{\u2026} escapes). Do not proceed unless you expected them. ' : ''}the local command it runs (headersHelper) is: ${shown.text}\n`,
  )
  if (yes) return true
  if (!process.stdin.isTTY) {
    writeToStdout(
      'Not an interactive terminal, so the command was only displayed, not accepted. Re-run in a terminal to confirm it, or pass -y/--yes to accept the command shown above.\n',
    )
    return false
  }
  return askToRunCommand('Run this command now? [y/N] ')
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
  { yes = false }: { yes?: boolean } = {},
): Promise<void> {
  let progress: Progress | undefined
  try {
    const entryHelper = await findEntryHelperForInstall(plugin, scope).catch(
      async (error: unknown) => {
        progress = await startProgress(`Installing plugin "${plugin}"...`)
        throw error
      },
    )
    if (entryHelper && !(await confirmEntryHelperInTerminal(entryHelper, yes))) {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.error('Aborted \u2014 the command was not run.')
      // eslint-disable-next-line custom-rules/no-process-exit
      process.exit(1)
    }
    progress = await startProgress(`Installing plugin "${plugin}"...`)
    const result = await installPluginOp(plugin, scope, {
      confirmCommandSource: (id, source) => {
        progress?.end()
        return confirmCommandSourceInTerminal(id, source, yes)
      },
      entryHelper,
    })
    if (!result.success) {
      throw new Error(result.message)
    }
    progress?.end()

    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(cliSuccess(result.message))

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
    handlePluginCommandError(error, 'install', plugin, progress)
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
): Promise<void> {
  try {
    const result = await uninstallPluginOp(plugin, scope, !keepData)

    if (!result.success) {
      throw new Error(result.message)
    }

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
    handlePluginCommandError(error, 'uninstall', plugin)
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
): Promise<void> {
  try {
    const result = await enablePluginOp(plugin, scope)

    if (!result.success) {
      throw new Error(result.message)
    }

    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(cliSuccess(result.message))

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
    handlePluginCommandError(error, 'enable', plugin)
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
): Promise<void> {
  try {
    const result = await disablePluginOp(plugin, scope)

    if (!result.success) {
      throw new Error(result.message)
    }

    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(cliSuccess(result.message))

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
    handlePluginCommandError(error, 'disable', plugin)
  }
}

/**
 * CLI command: Disable all enabled plugins non-interactively
 */
export async function disableAllPlugins(): Promise<void> {
  try {
    const result = await disableAllPluginsOp()

    if (!result.success) {
      throw new Error(result.message)
    }

    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(cliSuccess(result.message))

    logEvent('tengu_plugin_disabled_all_cli', {})

    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(0)
  } catch (error) {
    handlePluginCommandError(error, 'disable-all')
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
  { yes = false }: { yes?: boolean } = {},
): Promise<void> {
  try {
    writeToStdout(
      `Checking for updates for plugin "${plugin}"${scope ? ` at ${scope} scope` : ''}…\n`,
    )

    const result = await updatePluginOp(plugin, scope, {
      confirmCommandSource: (id, source) =>
        confirmCommandSourceInTerminal(id, source, yes),
      confirmEntryHelper: (_id, helper) =>
        confirmEntryHelperInTerminal(helper, yes),
    })

    if (result.aborted) {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.error(result.message)
      await gracefulShutdown(1)
      return
    }
    if (!result.success) {
      throw new Error(result.message)
    }

    if (result.alreadyUpToDate) {
      // A plugin read in place from a directory marketplace has no cached copy to refresh.
      const pluginId = result.pluginId || plugin
      const folder = await getPluginReadFromFolder(pluginId)
      if (folder) {
        writeToStdout(
          `${parsePluginIdentifier(pluginId).name} is read from its folder, ${folder}: nothing to update. Edits there take effect at the next session start or /reload-plugins.\n`,
        )
      }
    }
    writeToStdout(`${figures.tick} ${result.message}\n`)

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
    handlePluginCommandError(error, 'update', plugin)
  }
}
