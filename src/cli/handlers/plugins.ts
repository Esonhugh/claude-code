/**
 * Plugin and marketplace subcommand handlers — extracted from main.tsx for lazy loading.
 * These are dynamically imported only when `claude plugin *` or `claude plugin marketplace *` runs.
 */
/* eslint-disable custom-rules/no-process-exit -- CLI subcommand handlers intentionally exit */
import figures from 'figures'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative } from 'path'
import { setUseCoworkPlugins } from '../../bootstrap/state.js'
import { canonicalBuiltinPluginId } from '../../plugins/builtinPluginIds.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
  logEvent,
} from '../../services/analytics/index.js'
import {
  disableAllPlugins,
  disablePlugin,
  enablePlugin,
  installPlugin,
  prunePlugins,
  uninstallPlugin,
  updatePluginCli,
  VALID_INSTALLABLE_SCOPES,
  VALID_UPDATE_SCOPES,
} from '../../services/plugins/pluginCliCommands.js'
import { getPluginErrorMessage, type PluginError } from '../../types/plugin.js'
import { isInBundledMode } from '../../utils/bundledMode.js'
import { errorMessage } from '../../utils/errors.js'
import { pathExists } from '../../utils/file.js'
import { logError } from '../../utils/log.js'
import { formatInstallAdvice, installAdvice } from '../../utils/plugins/installAdvice.js'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import { getInstallCounts } from '../../utils/plugins/installCounts.js'
import {
  getInstalledPluginsReadRefusal,
  getSetAsideInstalledPluginsNote,
  getUnreadableInstalledPluginsNote,
  isPluginInstalled,
  loadInstalledPluginsV2,
} from '../../utils/plugins/installedPluginsManager.js'
import {
  createPluginId,
  loadMarketplacesWithGracefulDegradation,
  marketplaceRepointNotice,
} from '../../utils/plugins/marketplaceHelpers.js'
import {
  addMarketplaceSource,
  findKnownMarketplaceBySource,
  loadKnownMarketplacesConfig,
  refreshAllMarketplaces,
  refreshMarketplace,
  removeMarketplaceSource,
  saveMarketplaceToSettings,
} from '../../utils/plugins/marketplaceManager.js'
import { loadPluginMcpServers } from '../../utils/plugins/mcpPluginIntegration.js'
import {
  ANTHROPIC_PLUGIN_DIRECTORY_NAME,
  PLUGIN_DIRECTORY_UNAVAILABLE_MESSAGE,
  formatPluginDirectoryListLines,
  getPluginDirectoryListStatus,
  isPluginDirectoryAllowedByPolicy,
  pluginDirectoryTurnOnCommand,
  readCachedPluginDirectoryCatalog,
  setPluginDirectoryEnabled,
} from '../../utils/plugins/pluginDirectory.js'
import { formatPluginProvides, formatPluginHosts, listPluginProvides } from '../../utils/plugins/pluginProvides.js'
import {
  directoryProfileFails,
  undecidedRulesThatFail,
  formatDirectoryReport,
  lintPluginForDirectory,
  PROFILE_NEEDS_PLUGIN_FOLDER,
} from '../../utils/plugins/directoryChecks.js'
import { parseMarketplaceInput } from '../../utils/plugins/parseMarketplaceInput.js'
import {
  checkBarePluginName,
  checkInstallFromSourceArgs,
  CLI_INSTALL_FROM_SOURCE,
  INVALID_INSTALL_SOURCE_FORMAT,
  marketplaceNotNameableMessage,
  PLUGIN_ID_PART,
} from '../../utils/plugins/installFromSource.js'
import { getTrustedPluginConfigs } from '../../utils/plugins/mcpbHandler.js'
import {
  describePluginOptions,
  MAX_VALUES_STDIN_BYTES,
  parseOptionValues,
  pluginDisplayName,
  PluginOptionRefusedError,
  preparePluginOptionValues,
  printable,
  redactOptionValues,
  unsetPluginOptions,
} from '../../utils/plugins/pluginConfigure.js'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from '../../utils/settings/settings.js'
import type { SettingsJson } from '../../utils/settings/types.js'
import {
  clearPluginOptionsCache,
  getPluginStorageId,
  loadPluginOptions,
  type PluginOptionSchema,
  savePluginOptions,
} from '../../utils/plugins/pluginOptionsStorage.js'
import {
  createPluginTag,
  pluginTagMessage,
  preparePluginTag,
} from '../../utils/plugins/pluginTag.js'
import {
  parsePluginIdentifier,
  scopeToSettingSource,
} from '../../utils/plugins/pluginIdentifier.js'
import {
  getPluginReadFromFolder,
  loadAllPlugins,
  loadAllPluginsCacheOnly,
} from '../../utils/plugins/pluginLoader.js'
import type { PluginSource } from '../../utils/plugins/schemas.js'
import { formatSourceUrlForDisplay } from '../../utils/plugins/sourceUrlRedaction.js'
import {
  resolveForeignModStateDeclarations,
  type ValidationResult,
  forDisplay,
  validateManifest,
  validatePluginContents,
  validateComponentsDirectory,
  validatePluginManifest,
} from '../../utils/plugins/validatePlugin.js'
import { jsonParse, jsonStringify } from '../../utils/slowOperations.js'
import { plural } from '../../utils/stringUtils.js'
import {
  countUntrustedProjectSkillsDirPlugins,
  isSkillsDirPlugin,
  SKILLS_DIR_MARKETPLACE,
  skillsDirScopeOf,
  untrustedProjectSkillsDirNote,
} from '../../utils/plugins/skillsDirPlugins.js'
import { cliError, cliOk, cliSuccess } from '../exit.js'
import { type Progress, startProgress } from '../progress.js'

// Re-export for main.tsx to reference in option definitions
export { VALID_INSTALLABLE_SCOPES, VALID_UPDATE_SCOPES }

/**
 * Helper function to handle marketplace command errors consistently.
 */
export function handleMarketplaceError(
  error: unknown,
  action: string,
  progress?: Progress,
): never {
  logError(error)
  const message = `${figures.cross} Failed to ${action}: ${errorMessage(error)}`
  if (!progress) cliError(message)
  progress.fail(message)
  cliError()
}

function printValidationResult(result: ValidationResult): void {
  if (result.errors.length > 0) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(
      `${figures.cross} Found ${result.errors.length} ${plural(result.errors.length, 'error')}:\n`,
    )
    result.errors.forEach(error => {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`  ${figures.pointer} ${error.path}: ${error.message}`)
    })
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log('')
  }
  if (result.warnings.length > 0) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(
      `${figures.warning} Found ${result.warnings.length} ${plural(result.warnings.length, 'warning')}:\n`,
    )
    result.warnings.forEach(warning => {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`  ${figures.pointer} ${warning.path}: ${warning.message}`)
    })
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log('')
  }
  // Official 2.1.329 lists a file's notes after its errors and warnings.
  for (const note of result.notes ?? []) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(`  ${figures.pointer} ${note}`)
  }
  if (result.notes?.length) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log('')
  }
}

// plugin tag
export async function pluginTagHandler(
  path: string | undefined,
  options: {
    push?: boolean
    dryRun?: boolean
    force?: boolean
    message?: string
    remote?: string
  },
): Promise<void> {
  const force = options.force ?? false
  const remote = options.remote ?? 'origin'
  const prepared = await preparePluginTag(path ?? '.', { force })
  const lines = prepared.warnings.map(w => `${figures.warning} ${w}`)
  const finish = (code: number): never => {
    // One terminal line per entry, as official prints them.
    process.stdout.write(lines.map(l => l.replace(/\n+/g, ' ')).join('\n') + '\n')
    process.exit(code)
  }
  if (prepared.ok === false) {
    lines.push(`${figures.cross} ${prepared.error}`)
    return finish(1)
  }
  const { plan } = prepared
  lines.push(
    `Plugin:  ${plan.pluginName}`,
    `Version: ${plan.version} (from ${plan.versionFrom})`,
  )
  if (plan.marketplace) {
    lines.push(
      `Marketplace entry: plugins[${plan.marketplace.entryIndex}] in ${plan.marketplace.path}` +
        (plan.marketplace.entryVersion
          ? ` (version: ${plan.marketplace.entryVersion})`
          : ''),
    )
  }
  lines.push(`Tag:     ${plan.tag}`, '')
  const pushCommand = `git -C ${plan.gitRoot} push ${force ? '--force ' : ''}${remote} refs/tags/${plan.tag}`
  if (options.dryRun) {
    lines.push(
      `${figures.tick} Dry run — would create tag ${plan.tag} at HEAD in ${plan.gitRoot}`,
      `  git -C ${plan.gitRoot} tag ${force ? '-f ' : ''}-a ${plan.tag} -m ${jsonStringify(pluginTagMessage(plan, options.message))}`,
      `  ${pushCommand}`,
    )
    return finish(0)
  }
  const created = await createPluginTag(plan, {
    push: options.push ?? false,
    force,
    message: options.message,
    remote,
  })
  if (created.ok === false) {
    lines.push(`${figures.cross} ${created.error}`)
    return finish(1)
  }
  lines.push(`${figures.tick} Created tag ${plan.tag}`)
  lines.push(
    created.pushed
      ? `${figures.tick} Pushed to ${remote}`
      : `  Push with: ${pushCommand}`,
  )
  finish(0)
}

async function readValuesFromStdin(): Promise<string | undefined> {
  process.stdin.setEncoding('utf8')
  let text = ''
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += Buffer.byteLength(chunk, 'utf8')
    if (bytes > MAX_VALUES_STDIN_BYTES) return undefined
    text += chunk
  }
  return text
}

// plugin configure
export async function pluginConfigureHandler(
  plugin: string,
  options: { json?: boolean; valuesStdin?: boolean },
): Promise<void> {
  const { enabled, disabled } = await loadAllPlugins()
  const target = [...enabled, ...disabled].find(
    p => p.repository === plugin || p.source === plugin,
  )
  if (!target) {
    cliError(
      `No installed plugin has the id "${printable(plugin)}". Use its full id (name@marketplace), as \`claude plugin list\` shows it.`,
    )
  }
  const pluginId = getPluginStorageId(target)
  const schema: PluginOptionSchema = target.manifest.userConfig ?? {}
  const displayName = pluginDisplayName(target.manifest)
  const json = (value: object) =>
    process.stdout.write(jsonStringify(value, null, 2) + '\n')

  if (options.valuesStdin) {
    const example =
      'Example: claude plugin configure <plugin> --values-stdin < values.json'
    if (process.stdin.isTTY) {
      cliError(`No option values were piped in. ${example}`)
    }
    const text = await readValuesFromStdin()
    let values: Record<string, string> | undefined
    try {
      values = text === undefined ? undefined : parseOptionValues(jsonParse(text))
    } catch {
      values = undefined
    }
    if (values === undefined) {
      cliError(
        text === undefined
          ? 'The input on stdin is over the 256 KB limit.'
          : `The input on stdin isn't a JSON object of strings. ${example}`,
      )
    }
    let saved: string[]
    try {
      const final = preparePluginOptionValues(
        schema,
        values,
        loadPluginOptions(pluginId),
      )
      saved = Object.keys(final)
      if (saved.length > 0) {
        // A cleared option is saved as '', which is not one of its choices.
        savePluginOptions(
          pluginId,
          final,
          Object.fromEntries(
            Object.entries(schema).map(([key, field]) => [
              key,
              final[key] === '' ? { ...field, options: undefined } : field,
            ]),
          ),
        )
      }
    } catch (error) {
      if (options.json && error instanceof PluginOptionRefusedError) {
        json({
          pluginId,
          displayName,
          refused: {
            option: error.option,
            message: redactOptionValues(schema, values, error.message),
          },
        })
      }
      cliError(
        redactOptionValues(
          schema,
          values,
          `Failed to save configuration: ${errorMessage(error)}`,
        ),
      )
    }
    if (options.json) {
      let unconfigured: string[] | undefined
      try {
        unconfigured = unsetPluginOptions(schema, loadPluginOptions(pluginId))
      } catch (error) {
        logError(error)
      }
      json({
        pluginId,
        displayName,
        saved,
        ...(unconfigured && { unconfigured }),
      })
      process.exit(0)
    }
    cliOk(
      saved.length > 0
        ? 'Configuration saved. Restart Claude Code to apply it.'
        : 'No configuration changes.',
    )
  }

  let described: ReturnType<typeof describePluginOptions>
  try {
    described = describePluginOptions(
      schema,
      loadPluginOptions(pluginId),
      Object.assign(
        {},
        ...getTrustedPluginConfigs(pluginId).map(config => config.options),
      ),
    )
  } catch (error) {
    cliError(
      `Could not read the saved options for "${pluginId}": ${errorMessage(error)}`,
    )
  }
  if (options.json) {
    json({ pluginId, displayName, schema, ...described })
    process.exit(0)
  }
  if (Object.keys(schema).length === 0) {
    cliOk(`${displayName} (${pluginId}) has no options to set.`)
  }
  const marker =
    process.stdout.isTTY && process.stderr.isTTY ? '•' : figures.pointer
  const lines = [`Options for ${displayName} (${pluginId}):`]
  for (const [key, field] of Object.entries(schema)) {
    const facts = [
      field.required ? 'required' : 'optional',
      field.sensitive ? 'sensitive' : undefined,
      described.configured.includes(key) ? 'set' : 'not set',
    ].filter(Boolean)
    const title =
      field.title && field.title !== key ? ` — ${printable(field.title)}` : ''
    lines.push(
      `  ${marker} ${printable(key)}${title} (${facts.join(', ')})`,
    )
  }
  lines.push(
    '',
    'Set values with /plugin configure <plugin> in Claude Code, or pipe a JSON object to `claude plugin configure <plugin> --values-stdin`.',
  )
  cliOk(lines.join('\n'))
}

// plugin details
export async function pluginDetailsHandler(name: string): Promise<void> {
  logEvent('tengu_plugin_details_command', {})
  const { enabled, disabled } = await loadAllPlugins()
  // A legacy built-in id (agents-md@builtin) names its cc-plugin-* successor.
  const wanted = (canonicalBuiltinPluginId(name.toLowerCase()) ?? name).toLowerCase()
  const plugin = [...enabled, ...disabled].find(
    p => (name.includes('@') ? p.source : p.name).toLowerCase() === wanted,
  )
  if (!plugin) {
    cliError(
      `Plugin "${printable(name)}" not found. Run \`claude plugin list\` to see installed plugins, or pass --plugin-dir <path> to load one from disk.`,
    )
  }
  const {
    formatPluginDetails,
    getPluginInventory,
    measurePluginComponents,
  } = await import('../../utils/plugins/pluginDetails.js')
  let inventory: Awaited<ReturnType<typeof measurePluginComponents>>
  try {
    inventory = await measurePluginComponents(
      await getPluginInventory(plugin),
      plugin.name,
    )
  } catch (error) {
    logError(error)
    cliError(
      `Could not load details for "${printable(plugin.name)}": ${errorMessage(error)}`,
    )
  }
  // Without a count from the API the sizes on disk give the estimate.
  let tokens: { always_on: number; on_invoke: number } | undefined
  const { validateForceLoginOrg } = await import('../../utils/auth.js')
  if ((await validateForceLoginOrg()).valid) {
    const { countMessagesTokensWithAPI } = await import(
      '../../services/tokenEstimation.js'
    )
    const count = (text: string) =>
      text
        ? countMessagesTokensWithAPI([{ role: 'user', content: text }], [])
        : 0
    const [alwaysOn, onInvoke] = await Promise.all([
      count(inventory.alwaysOnText),
      count(inventory.onInvokeText),
    ])
    if (alwaysOn !== null && onInvoke !== null) {
      tokens = { always_on: alwaysOn, on_invoke: onInvoke }
    }
  }
  cliOk(formatPluginDetails(plugin, inventory, tokens))
}

// plugin restore-set-aside
export async function pluginRestoreSetAsideHandler(
  plugin: string,
  options: { discard?: boolean },
): Promise<void> {
  const discard = options.discard ?? false
  logEvent('tengu_plugin_restore_set_aside_command', { discard })
  const { restoreSetAsideConfigs, saveRestoredSetAsideSecrets } = await import(
    '../../utils/plugins/pluginSetAside.js'
  )
  let optionCount = 0
  const { error } = updateSettingsForSource('userSettings', existing => {
    const { count, update } = restoreSetAsideConfigs(
      existing.pluginConfigs ?? {},
      plugin,
      discard,
    )
    optionCount = count
    return count === 0
      ? null
      : { pluginConfigs: update as SettingsJson['pluginConfigs'] }
  })
  if (error) {
    cliError(
      'Your user settings file could not be changed, so nothing was restored or discarded. Try again once it can be.',
    )
  }
  const { count: secretCount, saved: secretsSaved } =
    saveRestoredSetAsideSecrets(plugin, discard)
  clearPluginOptionsCache()
  if (!secretsSaved) {
    cliError(
      'Secure storage could not be fully read or changed, so some stored secrets may not have been restored or discarded. Try again where it can be, such as on the machine itself if your keychain is locked over SSH.',
    )
  }
  cliOk(
    optionCount + secretCount === 0
      ? `No options or secrets are set aside for ${plugin}.`
      : discard
        ? `Discarded the options and secrets set aside for ${plugin}.`
        : `Restored the options and secrets set aside for ${plugin}. Any plugin installed under that id can read them. What it saved in its data folder is not moved: \`claude plugin list\` says where that is.`,
  )
}

// plugin validate
export async function pluginValidateHandler(
  manifestPath: string,
  options: { cowork?: boolean; strict?: boolean; profile?: 'directory'; json?: boolean },
): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  // --json prints the report alone, so the text lines are held back.
  const log = (line: string) => {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    if (!options.json) console.log(line)
  }
  const print = (result: ValidationResult) => {
    if (!options.json) printValidationResult(result)
  }
  try {
    // Official 2.1.329 clips the manifest it was pointed at twice, so a long path ends in `… [+12 chars]`.
    const result = forDisplay(forDisplay(await validateManifest(manifestPath)))
    // Official 2.1.329 validates the components of a directory that has no manifest.
    const found = result.errors[0]?.code === 'NO_MANIFEST' ? await validateComponentsDirectory(manifestPath) : null
    const components = found?.components ? found.results : null
    if (components) {
      log(`Validating components in: ${result.filePath}\n`)
    } else {
      log(`Validating ${result.fileType} manifest: ${result.filePath}\n`)
      print(result)
    }

    // A plugin folder may also hold the marketplace that lists it. Validate
    // the plugin itself too, as official does.
    let pluginResult = result.fileType === 'plugin' && !components ? result : undefined
    if (result.fileType === 'marketplace') {
      const siblingPath = join(dirname(result.filePath), 'plugin.json')
      if (await pathExists(siblingPath)) {
        pluginResult = forDisplay(await validatePluginManifest(siblingPath))
        log(`Validating plugin: ${pluginResult.filePath}\n`)
        print(pluginResult)
      }
    }

    // If this is a plugin manifest located inside a .claude-plugin directory,
    // also validate the plugin's content files (skills, agents, commands,
    // hooks). Works whether the user passed a directory or the plugin.json
    // path directly.
    let contentResults: ValidationResult[] = (found?.results ?? []).map(r => forDisplay(r, 256))
    for (const r of contentResults) {
      log(`Validating ${r.fileType}: ${r.filePath}\n`)
      print(r)
    }
    let pluginRoot: string | undefined
    if (pluginResult) {
      const manifestDir = dirname(pluginResult.filePath)
      if (basename(manifestDir) === '.claude-plugin') {
        pluginRoot = dirname(manifestDir)
        let foreignDeclarations: Awaited<ReturnType<typeof resolveForeignModStateDeclarations>>['declarations']
        let foreignWarning: string | undefined
        // Official 2.1.329 checks foreign state only against a session's plugins. Outside a
        // session it reads no other plugin's contract, so every foreign key stays unchecked.
        const cachedPlugins = loadAllPluginsCacheOnly.cache?.get(undefined)
        if (cachedPlugins) {
          try {
            const context = await cachedPlugins
            if (context.errors.length) {
              const details = context.errors.map(error => `${error.source}: ${getPluginErrorMessage(error)}`).join('; ')
              foreignWarning = `Cached plugin context has ${context.errors.length} loader ${plural(context.errors.length, 'error')}; foreign state references were left unchecked.${details ? ` ${details}` : ''}`
            } else {
              const manifest = jsonParse(await readFile(pluginResult.filePath, 'utf8')) as { name?: unknown }
              if (typeof manifest.name === 'string') {
                const resolved = await resolveForeignModStateDeclarations(
                  context.enabled,
                  manifest.name,
                )
                foreignDeclarations = resolved.declarations
                foreignWarning = resolved.warning
              }
            }
          } catch (error) {
            foreignWarning = `Could not use cached plugin context: ${errorMessage(error)}. Foreign state references were left unchecked.`
          }
        }
        contentResults = await validatePluginContents(
          dirname(manifestDir),
          foreignDeclarations,
        )
        if (foreignWarning) {
          const hooksResult = contentResults.find(r => r.fileType === 'hooks')
          hooksResult?.warnings.push({
            path: 'state',
            message: foreignWarning,
          })
        }
        contentResults = contentResults.map(r => forDisplay(r, 256))
        for (const r of contentResults) {
          log(`Validating ${r.fileType}: ${r.filePath}\n`)
          print(r)
        }
      }
    }

    // Official 2.1.329 lists what a plugin with no errors provides and the hosts its parts reach.
    const noErrors = [result, pluginResult, ...contentResults].every(r => !r || r.errors.length === 0)
    const directoryWarned = contentResults.some(r => (r.fileType === 'hooks' || r.fileType === 'mcp') && r.warnings.some(w => w.path === 'directory'))
    let listing: Awaited<ReturnType<typeof listPluginProvides>> = null
    if (pluginRoot && noErrors) {
      listing = directoryWarned ? null : await listPluginProvides(pluginRoot, contentResults)
      const lines = listing ? formatPluginProvides(listing.provides) : []
      if (lines.length) log(['Provides:', '', ...lines.map(line => `  ${figures.pointer} ${line}`), ''].join('\n'))
      else if (!listing) log('Provides: not listed, as a file could not be read\n')
      const hostLines = listing ? formatPluginHosts(listing.hosts) : []
      if (hostLines.length) log([...hostLines, ''].join('\n'))
    }

    // Official 2.1.329 runs the plugin directory's checks on every plugin folder; --profile directory makes them fail the run.
    const directoryRoot = pluginRoot ?? (components && basename(result.filePath) !== '.claude' ? result.filePath : undefined)
    const directory = directoryRoot ? await lintPluginForDirectory(directoryRoot) : null
    if (directoryRoot && directory)
      log(formatDirectoryReport(directoryRoot, directory, options.profile === 'directory' ? null : 'this command with --profile directory').join('\n'))
    const adviceItems = await installAdvice(manifestPath, components ? undefined : result, pluginResult && pluginResult !== result ? [pluginResult, ...contentResults] : contentResults)
    const advice = formatInstallAdvice(adviceItems)
    if (advice.length) log(advice.join('\n'))
    let directoryFailure: { reason: string; note?: string } | undefined
    if (options.profile === 'directory') {
      if (!directory)
        directoryFailure = pluginRoot
          ? {
              reason: "--profile directory could not read the plugin's manifest",
              note: "--profile directory could not read this plugin's .claude-plugin/plugin.json as a regular file holding a JSON object (a symlink is not followed), so none of the plugin directory's rules were checked.",
            }
          : {
              reason: '--profile directory needs a plugin folder',
              note: components && basename(result.filePath) === '.claude'
                ? "--profile directory needs a plugin folder, and this is a project's .claude folder, which nobody submits to the plugin directory. None of its rules were checked."
                : result.fileType === 'marketplace'
                ? `${PROFILE_NEEDS_PLUGIN_FOLDER}, and this target was validated as a marketplace. To check a plugin in it, pass that plugin's folder or its .claude-plugin/plugin.json. None of the plugin directory's rules were checked.`
                : `${PROFILE_NEEDS_PLUGIN_FOLDER}. None of the plugin directory's rules were checked.`,
            }
      else {
        const refused = directoryProfileFails(directory.findings, options.strict === true)
          ? directory.findings.some(finding => finding.blocking)
            ? '--profile directory: the plugin directory would refuse a submission of this plugin'
            : "--profile directory with --strict treats the plugin directory's warnings as errors"
          : undefined
        const failing = undecidedRulesThatFail(directory.undecided, options.strict === true)
        const undecided = failing.length === 0
          ? undefined
          : `${failing.length === 1 ? 'a plugin directory rule' : 'plugin directory rules'} could not be decided, because MCP or hooks files were not checked or could not be used: ${failing.join(', ')}`
        if (refused !== undefined || undecided !== undefined)
          directoryFailure = {
            reason: refused === undefined ? `--profile directory: ${undecided}` : undecided === undefined ? refused : `${refused}; also, ${undecided}`,
            ...(undecided !== undefined && { note: '--profile directory fails this run because one or more rules could not be decided. The notes under "About these checks" (directory.notes in --json) name the files and say what to do.' }),
          }
      }
    }
    if (directoryFailure?.note) log(`${directoryFailure.note}\n`)

    const allSuccess =
      (components !== null || result.success) &&
      (pluginResult?.success ?? true) &&
      contentResults.every(r => r.success)
    const hasWarnings =
      (!components && result.warnings.length > 0) ||
      (pluginResult?.warnings.length ?? 0) > 0 ||
      contentResults.some(r => r.warnings.length > 0)

    const strictFailure = allSuccess && options.strict === true && hasWarnings
    const passed = allSuccess && !strictFailure
    if (options.json) {
      const toJson = (r: ValidationResult) => ({
        file: r.filePath,
        type: r.fileType,
        errors: r.errors.map(({ path, message }) => ({ path, message, code: null })),
        warnings: r.warnings.map(({ path, message }) => ({ path, message, code: null })),
        notes: r.notes ?? [],
        gatingHooks: r.gatingHooks ?? [],
        wasm: [],
        modules: r.moduleReports === undefined ? [] : r.moduleReports,
      })
      const provides = listing?.provides
      const report = {
        success: passed && !directoryFailure,
        strict: options.strict === true,
        target: result.filePath,
        manifest: components ? null : toJson(result),
        contents: [...(pluginResult && pluginResult !== result ? [pluginResult] : []), ...contentResults].map(toJson),
        provides: provides
          ? { modules: provides.modules, hooks: provides.hooks, mcpServers: provides.mcpServers, lspServers: provides.lspServers, monitors: [], skills: provides.skills, commands: provides.commands, agents: provides.agents, outputStyles: provides.outputStyles, themes: [], workflows: [], bin: [] }
          : null,
        hosts: listing?.hosts ?? null,
        advice: adviceItems,
        directory: directory || options.profile === 'directory'
          ? {
              profile: options.profile ?? null,
              findings: (directory?.findings ?? []).map(({ code, title, severity, blocking, file, field, message, fix }) => ({ code, title, severity, blocking, hold: false, file, field, message, fix })),
              undecided: directory?.undecided ?? [],
              incomplete: directory?.incomplete ?? true,
              failure: directoryFailure?.reason ?? null,
              notes: [...(directory?.notes ?? []), ...(directoryFailure?.note ? [directoryFailure.note] : [])],
            }
          : null,
      }
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      if (!report.success) process.exit(1)
      else cliOk()
      return
    }
    if (passed && !directoryFailure) {
      cliOk(
        hasWarnings
          ? `${figures.tick} Validation passed with warnings`
          : `${figures.tick} Validation passed`,
      )
    } else {
      log(`${figures.cross} Validation failed${passed ? ` (${directoryFailure!.reason})` : strictFailure ? ' (--strict treats warnings as errors)' : ''}`)
      process.exit(1)
    }
  } catch (error) {
    logError(error)
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.error(
      `${figures.cross} Unexpected error during validation: ${errorMessage(error)}`,
    )
    process.exit(2)
  }
}

function printPluginTestResult(
  root: string,
  result: {
    files: Array<{
      file: string
      tests: Array<{ name: string; durationMs: number; failure?: string }>
      loadFailure?: string
    }>
    passed: number
    failed: number
    durationMs: number
  },
): void {
  const lines = ['']
  for (const file of result.files) {
    const title = relative(root, file.file) || basename(file.file)
    lines.push(`${title}:`)
    for (const test of file.tests) {
      lines.push(`(${test.failure === undefined ? 'pass' : 'fail'}) ${test.name} [${test.durationMs.toFixed(2)}ms]`)
      if (test.failure !== undefined) lines.push(test.failure)
    }
    if (file.loadFailure !== undefined) {
      lines.push('(fail) the file did not load')
      lines.push(file.loadFailure)
    }
    lines.push('')
  }
  const tests = result.files.reduce((sum, file) => sum + file.tests.length, 0)
  lines.push(` ${result.passed} pass`)
  lines.push(` ${result.failed} fail`)
  lines.push(`Ran ${tests} ${tests === 1 ? 'test' : 'tests'} across ${result.files.length} ${result.files.length === 1 ? 'file' : 'files'}. [${(result.durationMs / 1000).toFixed(2)}s]`)
  process.stdout.write(`${lines.join('\n')}\n`)
}

export async function pluginTestHandler(
  directory: string,
  options: { child?: string } = {},
): Promise<void> {
  try {
    const { runPluginTestChild, runPluginTests } = await import(
      '../../services/mods/testing/runner.js'
    )
    if (options.child) process.exit(await runPluginTestChild(directory, options.child))
    const result = await runPluginTests(directory, {
      childCommand: (file, root) => [
        process.execPath,
        ...(isInBundledMode() ? [] : [process.argv[1]!]),
        'plugin',
        'test',
        root,
        '--child',
        file,
      ],
    })
    printPluginTestResult(directory, result)
    if (result.failed) process.exit(1)
    process.exit(0)
  } catch (error) {
    logError(error)
    cliError(`${figures.cross} Plugin tests failed: ${errorMessage(error)}`)
  }
}

type PluginErrorDetail = { type: string; plugin?: string; marketplace?: string; path?: string; dependency?: string }

// `plugin list --json` errorDetails like official 2.1.332: the error's type and
// the plugin, marketplace, file or dependency it names, without the free text.
export function pluginErrorDetail(e: PluginError): PluginErrorDetail {
  const plugin = 'plugin' in e ? e.plugin : e.type === 'plugin-not-found' ? e.pluginId : undefined
  const path = e.type === 'hook-load-failed' ? e.hookPath
    : e.type === 'manifest-parse-error' || e.type === 'manifest-validation-error' ? e.manifestPath
    : e.type === 'component-load-failed' || e.type === 'path-not-found' ? e.path
    : e.type === 'plugin-cache-miss' ? e.installPath
    : e.type === 'mcpb-extract-failed' || e.type === 'mcpb-invalid-manifest' ? e.mcpbPath
    : undefined
  return {
    type: e.type,
    ...(plugin !== undefined && { plugin }),
    ...('marketplace' in e && { marketplace: e.marketplace }),
    ...(path !== undefined && { path }),
    ...(e.type === 'dependency-unsatisfied' && { dependency: e.dependency }),
  }
}

// plugin list (lines 5217–5416)
export async function pluginListHandler(options: {
  json?: boolean
  available?: boolean
  cowork?: boolean
}): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  logEvent('tengu_plugin_list_command', {})

  const installedData = loadInstalledPluginsV2()
  const {
    formatIneffectiveDisableNote,
    getIneffectiveUserDisables,
    getPluginEditableScopes,
  } = await import('../../utils/plugins/pluginStartupCheck.js')
  const enabledPlugins = getPluginEditableScopes()

  const pluginIds = Object.keys(installedData.plugins)

  // Load all plugins once. The JSON and human paths both need:
  //  - loadErrors (to show load failures per plugin)
  //  - inline plugins (session-only via --plugin-dir, source='name@inline')
  //    which are NOT in installedData.plugins (V2 bookkeeping) — they must
  //    be surfaced separately or `plugin list` silently ignores --plugin-dir.
  const {
    enabled: loadedEnabled,
    disabled: loadedDisabled,
    errors: loadErrors,
  } = await loadAllPlugins()
  const allLoadedPlugins = [...loadedEnabled, ...loadedDisabled]
  const inlinePlugins = allLoadedPlugins.filter(p =>
    p.source.endsWith('@inline'),
  )
  // Path-level inline failures (dir doesn't exist, parse error before
  // manifest is read) use source='inline[N]'. Plugin-level errors after
  // manifest read use source='name@inline'. Collect both for the session
  // section — these are otherwise invisible since they have no pluginId.
  const inlineLoadErrors = loadErrors.filter(
    e => e.source.endsWith('@inline') || e.source.startsWith('inline['),
  )
  const skillsDirPlugins = allLoadedPlugins.filter(isSkillsDirPlugin)
  // As official 2.1.332: built-ins have no install record, so they list after
  // the installed plugins, at user scope and with no version.
  const builtinPlugins = allLoadedPlugins
    .filter(p => p.isBuiltin)
    .sort((a, b) => a.source.localeCompare(b.source))
  const skillsDirErrors = loadErrors.filter(e => e.source.endsWith(`@${SKILLS_DIR_MARKETPLACE}`))
  const untrustedSkillsDir = await countUntrustedProjectSkillsDirPlugins()
  const home = homedir()
  const cwd = process.cwd()
  const tildePath = (path: string) =>
    path.startsWith(`${cwd}/`) ? `./${path.slice(cwd.length + 1)}`
    : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}`
    : path
  // Create a map of plugin source to loaded plugin for quick lookup
  const loadedPluginMap = new Map(allLoadedPlugins.map(p => [p.source, p]))

  // As official 2.1.329: the folder a plugin is read from in place, and a
  // note for a user-settings disable that another source overrides.
  const readFromFolders = new Map<string, string | undefined>()
  for (const pluginId of pluginIds) {
    const loaded = loadedPluginMap.get(pluginId)
    readFromFolders.set(
      pluginId,
      loaded ? loaded.readFromFolder : await getPluginReadFromFolder(pluginId),
    )
  }
  const loadedEnabledIds = new Set(loadedEnabled.map(p => p.source))
  const pluginNotes = new Map<string, string[]>()
  for (const [pluginId, overriddenBy] of getIneffectiveUserDisables()) {
    if (loadedEnabledIds.has(pluginId)) {
      pluginNotes.set(pluginId, [formatIneffectiveDisableNote(overriddenBy)])
    }
  }
  const folderVersion = (pluginId: string) =>
    readFromFolders.get(pluginId) === undefined
      ? undefined
      : loadedPluginMap.get(pluginId)?.manifest.version

  if (options.json) {
    const plugins: Array<{
      id: string
      version: string
      scope: string
      enabled: boolean
      installPath?: string
      readFromFolder?: string
      folderVersion?: string
      installedAt?: string
      lastUpdated?: string
      projectPath?: string
      mcpServers?: Record<string, unknown>
      errors?: string[]
      errorDetails?: PluginErrorDetail[]
      notes?: string[]
      noteDetails?: Array<{ type: string }>
      projectEnabled?: boolean
      hasUserConfig?: true
    }> = []

    for (const pluginId of pluginIds.sort()) {
      const installations = installedData.plugins[pluginId]
      if (!installations || installations.length === 0) continue

      // Find loading errors for this plugin
      const pluginName = parsePluginIdentifier(pluginId).name
      const pluginLoadErrors = loadErrors.filter(
        e => e.source === pluginId || ('plugin' in e && e.plugin === pluginName),
      )
      const pluginErrors = pluginLoadErrors.map(getPluginErrorMessage)

      for (const installation of installations) {
        // Try to find the loaded plugin to get MCP servers
        const loadedPlugin = loadedPluginMap.get(pluginId)
        let mcpServers: Record<string, unknown> | undefined

        if (loadedPlugin) {
          // Load MCP servers if not already cached
          const servers =
            loadedPlugin.mcpServers ||
            (await loadPluginMcpServers(loadedPlugin))
          if (servers && Object.keys(servers).length > 0) {
            mcpServers = servers
          }
        }

        plugins.push({
          id: pluginId,
          version: installation.version || 'unknown',
          scope: installation.scope,
          enabled: enabledPlugins.has(pluginId),
          installPath: installation.installPath,
          readFromFolder: readFromFolders.get(pluginId),
          folderVersion: folderVersion(pluginId),
          installedAt: installation.installedAt,
          lastUpdated: installation.lastUpdated,
          projectPath: installation.projectPath,
          mcpServers,
          errors: pluginErrors.length > 0 ? pluginErrors : undefined,
          errorDetails: pluginErrors.length > 0 ? pluginLoadErrors.map(pluginErrorDetail) : undefined,
          notes: pluginNotes.get(pluginId),
          projectEnabled:
            getSettingsForSource('projectSettings')?.enabledPlugins?.[
              pluginId
            ] === true,
        })
      }
    }

    for (const p of builtinPlugins) {
      plugins.push({
        id: p.source,
        version: 'unknown',
        scope: 'user',
        enabled: p.enabled !== false,
        ...(Object.keys(p.manifest.userConfig ?? {}).length > 0 ? { hasUserConfig: true as const } : {}),
      })
    }

    // Session-only plugins: scope='session', no install metadata.
    // Filter from inlineLoadErrors (not loadErrors) so an installed plugin
    // with the same manifest name doesn't cross-contaminate via e.plugin.
    // The e.plugin fallback catches the dirName≠manifestName case:
    // createPluginFromPath tags errors with `${dirName}@inline` but
    // plugin.source is reassigned to `${manifest.name}@inline` afterward
    // (pluginLoader.ts loadInlinePlugins), so e.source !== p.source when
    // a dev checkout dir like ~/code/my-fork/ has manifest name 'cool-plugin'.
    for (const p of inlinePlugins) {
      const servers = p.mcpServers || (await loadPluginMcpServers(p))
      const pLoadErrors = inlineLoadErrors.filter(
        e => e.source === p.source || ('plugin' in e && e.plugin === p.name),
      )
      const pErrors = pLoadErrors.map(getPluginErrorMessage)
      plugins.push({
        id: p.source,
        version: p.manifest.version ?? 'unknown',
        scope: 'session',
        enabled: p.enabled !== false,
        installPath: p.path,
        mcpServers:
          servers && Object.keys(servers).length > 0 ? servers : undefined,
        errors: pErrors.length > 0 ? pErrors : undefined,
        errorDetails: pErrors.length > 0 ? pLoadErrors.map(pluginErrorDetail) : undefined,
      })
    }
    for (const p of skillsDirPlugins) {
      const pLoadErrors = skillsDirErrors.filter(e => e.source === p.source)
      const pErrors = pLoadErrors.map(getPluginErrorMessage)
      plugins.push({
        id: p.source,
        version: p.manifest.version ?? 'unknown',
        scope: skillsDirScopeOf(p),
        enabled: p.enabled !== false,
        installPath: p.path,
        errors: pErrors.length > 0 ? pErrors : undefined,
        errorDetails: pErrors.length > 0 ? pLoadErrors.map(pluginErrorDetail) : undefined,
      })
    }
    if (untrustedSkillsDir > 0) {
      plugins.push({
        id: `(suppressed)@${SKILLS_DIR_MARKETPLACE}`,
        version: 'unknown',
        scope: 'project',
        enabled: false,
        installPath: '',
        notes: [untrustedProjectSkillsDirNote(untrustedSkillsDir)],
        noteDetails: [{ type: 'project-scope-suppressed-untrusted' }],
      })
    }
    // Path-level inline failures (--plugin-dir /nonexistent): no LoadedPlugin
    // exists so the loop above can't surface them. Mirror the human-path
    // handling so JSON consumers see the failure instead of silent omission.
    for (const e of inlineLoadErrors.filter(e =>
      e.source.startsWith('inline['),
    )) {
      plugins.push({
        id: e.source,
        version: 'unknown',
        scope: 'session',
        enabled: false,
        installPath: 'path' in e ? e.path : '',
        errors: [getPluginErrorMessage(e)],
        errorDetails: [pluginErrorDetail(e)],
      })
    }

    // If --available is set, also load available plugins from marketplaces
    if (options.available) {
      const available: Array<{
        pluginId: string
        name: string
        description?: string
        marketplaceName: string
        version?: string
        source: PluginSource
        installCount?: number
      }> = []

      try {
        const [config, installCounts] = await Promise.all([
          loadKnownMarketplacesConfig(),
          getInstallCounts(),
        ])
        const { marketplaces } =
          await loadMarketplacesWithGracefulDegradation(config)

        for (const {
          name: marketplaceName,
          data: marketplace,
        } of marketplaces) {
          if (marketplace) {
            for (const entry of marketplace.plugins) {
              const pluginId = createPluginId(entry.name, marketplaceName)
              // Only include plugins that are not already installed
              if (!isPluginInstalled(pluginId)) {
                available.push({
                  pluginId,
                  name: entry.name,
                  description: entry.description,
                  marketplaceName,
                  version: entry.version,
                  source: entry.source,
                  installCount: installCounts?.get(pluginId),
                })
              }
            }
          }
        }
        const directoryCatalog = await readCachedPluginDirectoryCatalog()
        if (directoryCatalog) {
          for (const entry of directoryCatalog.plugins) {
            const pluginId = createPluginId(
              entry.name,
              ANTHROPIC_PLUGIN_DIRECTORY_NAME,
            )
            if (!isPluginInstalled(pluginId)) {
              available.push({
                pluginId,
                name: entry.name,
                description: entry.description,
                marketplaceName: ANTHROPIC_PLUGIN_DIRECTORY_NAME,
                version: entry.version,
                source: entry.source,
                installCount: installCounts?.get(pluginId),
              })
            }
          }
        }
      } catch {
        // Silently ignore marketplace loading errors
      }

      cliOk(jsonStringify({ installed: plugins, available }, null, 2))
    } else {
      cliOk(jsonStringify(plugins, null, 2))
    }
  }

  const refusal = getInstalledPluginsReadRefusal()
  const { storedSetAsidePluginIds } = await import(
    '../../utils/plugins/pluginSetAside.js'
  )
  const setAsideIds = storedSetAsidePluginIds()
  const recoveryNotes = [
    getSetAsideInstalledPluginsNote(),
    getUnreadableInstalledPluginsNote(),
    setAsideIds.length > 0
      ? `Note: your organization replaced a plugin marketplace with one of the same name, so the options and secrets stored for ${setAsideIds.join(', ')} were set aside. They stay until you choose: \`claude plugin restore-set-aside <plugin>\` gives them to the plugin now under that id, and adding --discard deletes them.`
      : null,
  ].filter((note): note is string => note !== null)
  if (pluginIds.length === 0 && builtinPlugins.length === 0 && inlinePlugins.length === 0 && skillsDirPlugins.length === 0 && untrustedSkillsDir === 0) {
    // inlineLoadErrors can exist with zero inline plugins (e.g. --plugin-dir
    // points at a nonexistent path). Don't early-exit over them — fall
    // through to the session section so the failure is visible.
    if (inlineLoadErrors.length === 0) {
      const first = refusal ? `Note: ${refusal}` : 'No plugins installed. Use `claude plugin install` to install a plugin.'
      cliOk([first, ...recoveryNotes].join('\n\n') + (refusal || recoveryNotes.length > 0 ? '\n' : ''))
    }
  }

  const notes = [...(refusal ? [`Note: ${refusal}`] : []), ...recoveryNotes]
  if (notes.length > 0) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(`${notes.join('\n\n')}\n`)
  }

  if (pluginIds.length > 0) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log('Installed plugins:\n')
  }

  for (const pluginId of pluginIds.sort()) {
    const installations = installedData.plugins[pluginId]
    if (!installations || installations.length === 0) continue

    // Find loading errors for this plugin
    const pluginName = parsePluginIdentifier(pluginId).name
    const pluginErrors = loadErrors.filter(
      e => e.source === pluginId || ('plugin' in e && e.plugin === pluginName),
    )

    for (const installation of installations) {
      const isEnabled = enabledPlugins.has(pluginId)
      const status =
        pluginErrors.length > 0
          ? `${figures.cross} failed to load`
          : isEnabled
            ? `${figures.tick} enabled`
            : `${figures.cross} disabled`
      const readFromFolder = readFromFolders.get(pluginId)
      const version =
        folderVersion(pluginId) || installation.version || 'unknown'
      const scope = installation.scope

      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`  ${figures.pointer} ${pluginId}`)
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`    Version: ${version}`)
      if (readFromFolder !== undefined) {
        // biome-ignore lint/suspicious/noConsole:: intentional console output
        console.log(`    Read from: ${readFromFolder}`)
      }
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`    Scope: ${scope}`)
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`    Status: ${status}`)
      for (const error of pluginErrors) {
        // biome-ignore lint/suspicious/noConsole:: intentional console output
        console.log(`    Error: ${getPluginErrorMessage(error)}`)
      }
      for (const note of pluginNotes.get(pluginId) ?? []) {
        // biome-ignore lint/suspicious/noConsole:: intentional console output
        console.log(`    Note: ${note}`)
      }
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log('')
    }
  }

  if (builtinPlugins.length > 0) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(['Built-in plugins:', '', ...builtinPlugins.flatMap(p => [
      `  ${figures.pointer} ${p.source}`,
      `    Status: ${p.enabled !== false ? `${figures.tick} enabled` : `${figures.cross} disabled`}`,
      '',
    ])].join('\n'))
  }

  if (inlinePlugins.length > 0 || inlineLoadErrors.length > 0) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log('Session-only plugins (--plugin-dir / --plugin-url):\n')
    for (const p of inlinePlugins) {
      // Same dirName≠manifestName fallback as the JSON path above — error
      // sources use the dir basename but p.source uses the manifest name.
      const pErrors = inlineLoadErrors.filter(
        e => e.source === p.source || ('plugin' in e && e.plugin === p.name),
      )
      const status =
        pErrors.length > 0
          ? `${figures.cross} loaded with errors`
          : `${figures.tick} loaded`
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`  ${figures.pointer} ${p.source}`)
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`    Version: ${p.manifest.version ?? 'unknown'}`)
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`    Path: ${p.path}`)
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`    Status: ${status}`)
      for (const e of pErrors) {
        // biome-ignore lint/suspicious/noConsole:: intentional console output
        console.log(`    Error: ${getPluginErrorMessage(e)}`)
      }
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log('')
    }
    // Path-level failures: no LoadedPlugin object exists. Show them so
    // `--plugin-dir /typo` doesn't just silently produce nothing.
    for (const e of inlineLoadErrors.filter(e =>
      e.source.startsWith('inline['),
    )) {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(
        `  ${figures.pointer} ${e.source}: ${figures.cross} ${getPluginErrorMessage(e)}\n`,
      )
    }
  }

  if (skillsDirPlugins.length > 0 || untrustedSkillsDir > 0) {
    const lines = ['Skills-directory plugins (.claude/skills/*):', '']
    if (untrustedSkillsDir > 0) lines.push(`  ${figures.warning} ${untrustedProjectSkillsDirNote(untrustedSkillsDir)}`, '')
    for (const p of skillsDirPlugins) {
      const pErrors = skillsDirErrors.filter(e => e.source === p.source)
      const status =
        p.enabled === false ? `${figures.cross} disabled`
        : pErrors.length > 0 ? `${figures.cross} loaded with errors`
        : `${figures.tick} loaded`
      lines.push(
        `  ${figures.pointer} ${p.source}`,
        `    Version: ${p.manifest.version ?? 'unknown'}`,
        `    Scope: ${skillsDirScopeOf(p)}`,
        `    Path: ${tildePath(p.path)}`,
        `    Status: ${status}`,
        ...pErrors.map(e => `    Error: ${getPluginErrorMessage(e)}`),
        '',
      )
    }
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(lines.join('\n'))
  }

  cliOk()
}

// marketplace add (lines 5433–5487)
export async function marketplaceAddHandler(
  source: string,
  options: { cowork?: boolean; sparse?: string[]; scope?: string },
): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  let progress: Progress | undefined
  try {
    if (source.trim() === ANTHROPIC_PLUGIN_DIRECTORY_NAME) {
      if (!isPluginDirectoryAllowedByPolicy()) {
        cliError(
          `${figures.cross} Failed to add marketplace: Anthropic Directory is blocked by your organization's policy`,
        )
      }
      const { alreadyInState } = await setPluginDirectoryEnabled(true)
      clearAllCaches()
      cliOk(
        alreadyInState
          ? `${figures.tick} Anthropic Directory is already on`
          : `${figures.tick} Anthropic Directory is on. Its plugins are back in /plugin \u2192 Discover.`,
      )
    }

    const parsed = await parseMarketplaceInput(source)

    if (!parsed) {
      cliError(
        `${figures.cross} Invalid marketplace source format. Try: owner/repo, https://..., or ./path`,
      )
    }

    if ('error' in parsed) {
      cliError(`${figures.cross} ${parsed.error}`)
    }

    // Validate scope
    const scope = options.scope ?? 'user'
    if (scope !== 'user' && scope !== 'project' && scope !== 'local') {
      cliError(
        `${figures.cross} Invalid scope '${scope}'. Use: user, project, or local`,
      )
    }
    const settingSource = scopeToSettingSource(scope)

    let marketplaceSource = parsed

    if (options.sparse && options.sparse.length > 0) {
      if (
        marketplaceSource.source === 'github' ||
        marketplaceSource.source === 'git'
      ) {
        marketplaceSource = {
          ...marketplaceSource,
          sparsePaths: options.sparse,
        }
      } else {
        cliError(
          `${figures.cross} --sparse is only supported for github and git marketplace sources (got: ${marketplaceSource.source})`,
        )
      }
    }

    progress = await startProgress('Adding marketplace…')
    const { name, alreadyMaterialized, resolvedSource, replacedSource } =
      await addMarketplaceSource(marketplaceSource, message => progress?.log(message))
    progress?.end()

    // Write intent to settings at the requested scope
    saveMarketplaceToSettings(name, { source: resolvedSource }, settingSource)

    clearAllCaches()

    let sourceType = marketplaceSource.source
    if (marketplaceSource.source === 'github') {
      sourceType =
        marketplaceSource.repo as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
    }
    logEvent('tengu_marketplace_added', {
      source_type:
        sourceType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })

    const repointed = marketplaceRepointNotice({
      name,
      replacedSource,
      resolvedSource,
      settingSource,
    })
    cliOk(
      [
        cliSuccess(
          alreadyMaterialized
            ? `Marketplace '${name}' already on disk — declared in ${scope} settings`
            : `Successfully added marketplace: ${name} (declared in ${scope} settings)`,
        ),
        ...repointed.map(line => `  ${line}`),
      ].join('\n'),
    )
  } catch (error) {
    handleMarketplaceError(error, 'add marketplace', progress)
  }
}

// marketplace list (lines 5497–5565)
export async function marketplaceListHandler(options: {
  json?: boolean
  cowork?: boolean
}): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  try {
    const config = await loadKnownMarketplacesConfig()
    const names = Object.keys(config)

    if (options.json) {
      const marketplaces = names.sort().map(name => {
        const marketplace = config[name]
        const source = marketplace?.source
        return {
          name,
          source: source?.source,
          ...(source?.source === 'github' && { repo: source.repo }),
          ...(source?.source === 'git' && { url: source.url }),
          ...(source?.source === 'url' && { url: source.url }),
          ...(source?.source === 'directory' && { path: source.path }),
          ...(source?.source === 'file' && { path: source.path }),
          installLocation: marketplace?.installLocation,
        }
      })
      cliOk(jsonStringify(marketplaces, null, 2))
    }

    const directoryStatus = await getPluginDirectoryListStatus()
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log('Configured marketplaces:\n')
    for (const line of formatPluginDirectoryListLines(directoryStatus)) {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(line)
    }
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log('')

    names.forEach(name => {
      const marketplace = config[name]
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`  ${figures.pointer} ${name}`)

      if (marketplace?.source) {
        const src = marketplace.source
        if (src.source === 'github') {
          // biome-ignore lint/suspicious/noConsole:: intentional console output
          console.log(`    Source: GitHub (${src.repo}${src.ref ? `@${src.ref}` : ''})`)
        } else if (src.source === 'git') {
          // biome-ignore lint/suspicious/noConsole:: intentional console output
          console.log(`    Source: Git (${formatSourceUrlForDisplay(src.url)}${src.ref ? `@${src.ref}` : ''})`)
        } else if (src.source === 'url') {
          // biome-ignore lint/suspicious/noConsole:: intentional console output
          console.log(`    Source: URL (${formatSourceUrlForDisplay(src.url)})`)
        } else if (src.source === 'directory') {
          // biome-ignore lint/suspicious/noConsole:: intentional console output
          console.log(`    Source: Folder (${src.path})`)
        } else if (src.source === 'file') {
          // biome-ignore lint/suspicious/noConsole:: intentional console output
          console.log(`    Source: File (${src.path})`)
        }
      }
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log('')
    })

    cliOk()
  } catch (error) {
    handleMarketplaceError(error, 'list marketplaces')
  }
}

// marketplace remove (lines 5576–5598)
export async function marketplaceRemoveHandler(
  name: string,
  options: { cowork?: boolean },
): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  try {
    if (name === ANTHROPIC_PLUGIN_DIRECTORY_NAME) {
      await setPluginDirectoryEnabled(false)
      clearAllCaches()
      logEvent('tengu_marketplace_removed', {
        marketplace_name:
          name as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
      cliOk(
        `${figures.tick} Anthropic Directory is off. Plugins you installed from it stay installed and keep updating. Turn it back on: ${pluginDirectoryTurnOnCommand()}`,
      )
    }

    const { removedPluginIds } = await removeMarketplaceSource(name)
    clearAllCaches()

    logEvent('tengu_marketplace_removed', {
      marketplace_name:
        name as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })

    // As official 2.1.329: name the plugins the removal uninstalled.
    const uninstalled =
      removedPluginIds.length > 0
        ? [
            `Also uninstalled ${removedPluginIds.length} ${plural(removedPluginIds.length, 'plugin')} from this marketplace:`,
            ...removedPluginIds.map(id => `  ${id}`),
            'The removal also deletes their saved options, secrets and data where it can.',
            'To use a plugin again, add the marketplace back and reinstall the plugin.',
          ]
        : []
    cliOk(
      [cliSuccess(`Successfully removed marketplace: ${name}`), ...uninstalled].join('\n'),
    )
  } catch (error) {
    handleMarketplaceError(error, 'remove marketplace')
  }
}

// marketplace update (lines 5609–5672)
export async function marketplaceUpdateHandler(
  name: string | undefined,
  options: { cowork?: boolean },
): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  let progress: Progress | undefined
  try {
    if (name) {
      progress = await startProgress(`Updating marketplace: ${name}...`)
      if (name === ANTHROPIC_PLUGIN_DIRECTORY_NAME) {
        throw new Error(PLUGIN_DIRECTORY_UNAVAILABLE_MESSAGE)
      }
      await refreshMarketplace(name, message => progress?.log(message))
      progress?.end()

      clearAllCaches()

      logEvent('tengu_marketplace_updated', {
        marketplace_name:
          name as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })

      cliOk(cliSuccess(`Successfully updated marketplace: ${name}`))
    } else {
      const config = await loadKnownMarketplacesConfig()
      const marketplaceNames = Object.keys(config)

      if (marketplaceNames.length === 0) {
        cliOk('No marketplaces configured')
      }

      progress = await startProgress('Updating marketplaces...')
      const failed = await refreshAllMarketplaces()
      progress?.end()
      clearAllCaches()

      logEvent('tengu_marketplace_updated_all', {
        count:
          marketplaceNames.length as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })

      if (failed.length > 0) {
        const updated = marketplaceNames.length - failed.length
        // biome-ignore lint/suspicious/noConsole:: intentional console output
        console.error(
          `${failed.length} ${plural(failed.length, 'marketplace')} could not be refreshed (see --debug): ${failed.join(', ')}`,
        )
        cliError(
          updated > 0
            ? `${figures.cross} Updated ${updated} ${plural(updated, 'marketplace')}, but not all`
            : `${figures.cross} No marketplaces were updated`,
        )
      }

      cliOk(
        cliSuccess(
          `Successfully updated ${marketplaceNames.length} ${plural(marketplaceNames.length, 'marketplace')}`,
        ),
      )
    }
  } catch (error) {
    handleMarketplaceError(error, 'update marketplace(s)', progress)
  }
}

// plugin install (lines 5690–5721)
export async function pluginInstallHandler(
  plugin: string,
  options: {
    scope?: string
    cowork?: boolean
    yes?: boolean
    acceptCommand?: string
    json?: boolean
  },
): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  const scope = options.scope || 'user'
  if (options.cowork && scope !== 'user') {
    cliError('--cowork can only be used with user scope')
  }
  if (
    !VALID_INSTALLABLE_SCOPES.includes(
      scope as (typeof VALID_INSTALLABLE_SCOPES)[number],
    )
  ) {
    cliError(
      `Unknown scope "${scope}". Use one of: ${VALID_INSTALLABLE_SCOPES.join(', ')}.`,
    )
  }
  // _PROTO_* routes to PII-tagged plugin_name/marketplace_name BQ columns.
  // Unredacted plugin arg was previously logged to general-access
  // additional_metadata for all users — dropped in favor of the privileged
  // column route. marketplace may be undefined (fires before resolution).
  const { name, marketplace } = parsePluginIdentifier(plugin)
  logEvent('tengu_plugin_install_command', {
    _PROTO_plugin_name: name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    ...(marketplace && {
      _PROTO_marketplace_name:
        marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    }),
    scope: scope as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })

  await installPlugin(plugin, scope as 'user' | 'project' | 'local', {
    yes: options.yes,
    json: options.json,
    acceptCommand: options.acceptCommand,
  })
}

// plugin install <plugin> --marketplace <source>: add the marketplace at
// <source> (in user settings, whatever --scope says), then install <plugin>
// from it. A failed install keeps the marketplace that was added.
export async function pluginInstallFromSourceHandler(
  plugins: string[],
  source: string | undefined,
  options: {
    scope?: string
    cowork?: boolean
    yes?: boolean
    acceptCommand?: string
    json?: boolean
  },
): Promise<void> {
  const usageError = checkInstallFromSourceArgs(
    plugins,
    source,
    CLI_INSTALL_FROM_SOURCE,
  )
  if (usageError) cliError(`${figures.cross} ${usageError}`)
  const plugin = plugins[0]!
  const bareError = checkBarePluginName(plugin)
  if (bareError) cliError(`${figures.cross} ${bareError}`)
  const scope = options.scope || 'user'
  if (
    !VALID_INSTALLABLE_SCOPES.includes(
      scope as (typeof VALID_INSTALLABLE_SCOPES)[number],
    )
  ) {
    cliError(
      `Unknown scope "${scope}". Use one of: ${VALID_INSTALLABLE_SCOPES.join(', ')}.`,
    )
  }
  if (options.cowork) setUseCoworkPlugins(true)

  const parsed = await parseMarketplaceInput(source!)
  if (!parsed) {
    cliError(
      `${figures.cross} Failed to add marketplace: ${INVALID_INSTALL_SOURCE_FORMAT}`,
    )
  }
  if ('error' in parsed) {
    cliError(`${figures.cross} Failed to add marketplace: ${parsed.error}`)
  }

  let name = await findKnownMarketplaceBySource(parsed)
  const added = !name
  if (name) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(`Marketplace '${name}' is already added`)
  } else {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log('Adding marketplace…')
    const messages: string[] = []
    try {
      const result = await addMarketplaceSource(
        parsed,
        message => messages.push(message),
        { refuseNameCollision: true, refuseInvalidName: true },
      )
      name = result.name
      saveMarketplaceToSettings(
        name,
        { source: result.resolvedSource },
        'userSettings',
      )
      clearAllCaches()
      logEvent('tengu_marketplace_added', {
        source_type: (parsed.source === 'github'
          ? parsed.repo
          : parsed.source) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
    } catch (error) {
      handleMarketplaceError(error, 'add marketplace')
    }
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    for (const message of messages) console.log(message)
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(
      cliSuccess(
        `Successfully added marketplace: ${name} (declared in user settings)`,
      ),
    )
  }

  if (!PLUGIN_ID_PART.test(name)) {
    cliError(
      `${figures.cross} Failed to install from marketplace: ${marketplaceNotNameableMessage(name, added)}`,
    )
  }
  await pluginInstallHandler(`${plugin}@${name}`, { ...options, scope })
}

// plugin uninstall (lines 5738–5769)
export async function pluginUninstallHandler(
  plugin: string,
  options: {
    scope?: string
    cowork?: boolean
    keepData?: boolean
    prune?: boolean
    yes?: boolean
    json?: boolean
  },
): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  if (options.json && options.prune) {
    cliError('--json cannot be used with --prune')
  }
  const scope = options.scope || 'user'
  if (options.cowork && scope !== 'user') {
    cliError('--cowork can only be used with user scope')
  }
  if (
    !VALID_INSTALLABLE_SCOPES.includes(
      scope as (typeof VALID_INSTALLABLE_SCOPES)[number],
    )
  ) {
    cliError(
      `Unknown scope "${scope}". Use one of: ${VALID_INSTALLABLE_SCOPES.join(', ')}.`,
    )
  }
  const { name, marketplace } = parsePluginIdentifier(plugin)
  logEvent('tengu_plugin_uninstall_command', {
    _PROTO_plugin_name: name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    ...(marketplace && {
      _PROTO_marketplace_name:
        marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    }),
    scope: scope as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })

  await uninstallPlugin(
    plugin,
    scope as 'user' | 'project' | 'local',
    options.keepData,
    options.prune,
    options.yes,
    options.json,
  )
}

export async function pluginPruneHandler(options: {
  scope?: string
  dryRun?: boolean
  yes?: boolean
  cowork?: boolean
}): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  const scope = options.scope || 'user'
  if (options.cowork && scope !== 'user') {
    cliError('--cowork can only be used with user scope')
  }
  if (
    !VALID_INSTALLABLE_SCOPES.includes(
      scope as (typeof VALID_INSTALLABLE_SCOPES)[number],
    )
  ) {
    cliError(
      `Unknown scope "${scope}". Use one of: ${VALID_INSTALLABLE_SCOPES.join(', ')}.`,
    )
  }
  await prunePlugins(scope as 'user' | 'project' | 'local', options)
}

// plugin enable (lines 5783–5818)
export async function pluginEnableHandler(
  plugin: string,
  options: { scope?: string; cowork?: boolean; json?: boolean },
): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  let scope: (typeof VALID_INSTALLABLE_SCOPES)[number] | undefined
  if (options.scope) {
    if (
      !VALID_INSTALLABLE_SCOPES.includes(
        options.scope as (typeof VALID_INSTALLABLE_SCOPES)[number],
      )
    ) {
      cliError(
        `Invalid scope "${options.scope}". Valid scopes: ${VALID_INSTALLABLE_SCOPES.join(', ')}`,
      )
    }
    scope = options.scope as (typeof VALID_INSTALLABLE_SCOPES)[number]
  }
  if (options.cowork && scope !== undefined && scope !== 'user') {
    cliError('--cowork can only be used with user scope')
  }

  // --cowork always operates at user scope
  if (options.cowork && scope === undefined) {
    scope = 'user'
  }

  const { name, marketplace } = parsePluginIdentifier(plugin)
  logEvent('tengu_plugin_enable_command', {
    _PROTO_plugin_name: name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    ...(marketplace && {
      _PROTO_marketplace_name:
        marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    }),
    scope: (scope ??
      'auto') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })

  await enablePlugin(plugin, scope, { json: options.json })
}

// plugin disable (lines 5833–5902)
export async function pluginDisableHandler(
  plugin: string | undefined,
  options: { scope?: string; cowork?: boolean; all?: boolean; json?: boolean },
): Promise<void> {
  if (options.all && plugin) {
    cliError('Cannot use --all with a specific plugin')
  }

  if (!options.all && !plugin) {
    cliError('Please specify a plugin name or use --all to disable all plugins')
  }

  if (options.cowork) setUseCoworkPlugins(true)

  if (options.all) {
    if (options.scope) {
      cliError('Cannot use --scope with --all')
    }

    // No _PROTO_plugin_name here — --all disables all plugins.
    // Distinguishable from the specific-plugin branch by plugin_name IS NULL.
    logEvent('tengu_plugin_disable_command', {})

    await disableAllPlugins({ json: options.json })
    return
  }

  let scope: (typeof VALID_INSTALLABLE_SCOPES)[number] | undefined
  if (options.scope) {
    if (
      !VALID_INSTALLABLE_SCOPES.includes(
        options.scope as (typeof VALID_INSTALLABLE_SCOPES)[number],
      )
    ) {
      cliError(
        `Invalid scope "${options.scope}". Valid scopes: ${VALID_INSTALLABLE_SCOPES.join(', ')}`,
      )
    }
    scope = options.scope as (typeof VALID_INSTALLABLE_SCOPES)[number]
  }
  if (options.cowork && scope !== undefined && scope !== 'user') {
    cliError('--cowork can only be used with user scope')
  }

  // --cowork always operates at user scope
  if (options.cowork && scope === undefined) {
    scope = 'user'
  }

  const { name, marketplace } = parsePluginIdentifier(plugin!)
  logEvent('tengu_plugin_disable_command', {
    _PROTO_plugin_name: name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    ...(marketplace && {
      _PROTO_marketplace_name:
        marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    }),
    scope: (scope ??
      'auto') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })

  await disablePlugin(plugin!, scope, { json: options.json })
}

// plugin update (lines 5918–5948)
export async function pluginUpdateHandler(
  plugin: string,
  options: {
    scope?: string
    cowork?: boolean
    yes?: boolean
    acceptCommand?: string
    json?: boolean
  },
): Promise<void> {
  if (options.cowork) setUseCoworkPlugins(true)
  const { name, marketplace } = parsePluginIdentifier(plugin)
  logEvent('tengu_plugin_update_command', {
    _PROTO_plugin_name: name as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    ...(marketplace && {
      _PROTO_marketplace_name:
        marketplace as AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED,
    }),
  })

  let scope: (typeof VALID_UPDATE_SCOPES)[number] | undefined = options.cowork
    ? 'user'
    : undefined
  if (options.scope) {
    if (
      !VALID_UPDATE_SCOPES.includes(
        options.scope as (typeof VALID_UPDATE_SCOPES)[number],
      )
    ) {
      cliError(
        `Invalid scope "${options.scope}". Valid scopes: ${VALID_UPDATE_SCOPES.join(', ')}`,
      )
    }
    scope = options.scope as (typeof VALID_UPDATE_SCOPES)[number]
  }
  if (options.cowork && scope !== 'user') {
    cliError('--cowork can only be used with user scope')
  }

  await updatePluginCli(plugin, scope, {
    yes: options.yes,
    json: options.json,
    acceptCommand: options.acceptCommand,
  })
}
