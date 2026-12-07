/**
 * Shared rules for `plugin install <plugin> --marketplace <source>` (CLI) and
 * `/plugin install <plugin> --marketplace <source>` (slash): add the
 * marketplace at <source> first, then install <plugin> from it.
 */

/** One part of a plugin id (plugin@marketplace). */
export const PLUGIN_ID_PART = /^[A-Za-z0-9][-A-Za-z0-9._]*$/

export const PLUGIN_ID_RULE =
  'Each part of a plugin id (plugin@marketplace) may use only the letters a-z and A-Z, digits, ".", "_" and "-", and must start with a letter or digit.'

export const CLI_INSTALL_FROM_SOURCE = 'claude plugin install'
export const SLASH_INSTALL_FROM_SOURCE = '/plugin install'

function usageLine(command: string): string {
  return `${command} <plugin> --marketplace <source>`
}

/**
 * Check the arguments of an install from a marketplace source. Returns the
 * usage error to show, or null when there is exactly one plugin name and a
 * source. `command` is how the user ran it, for the usage line.
 */
export function checkInstallFromSourceArgs(
  plugins: readonly string[],
  source: string | undefined,
  command: string,
): string | null {
  const usage = usageLine(command)
  if (!source || source.startsWith('-')) {
    return `--marketplace needs a marketplace source (owner/repo or a URL). Usage: ${usage}`
  }
  const plugin = plugins[0]
  if (plugins.length !== 1 || !plugin || plugin.startsWith('-')) {
    return `--marketplace needs exactly one plugin name. Usage: ${usage}`
  }
  if (plugin.indexOf('@') > 0) {
    return `Name the marketplace once: <plugin>@<marketplace>, or ${usage}`
  }
  return null
}

/** The CLI also refuses a plugin name that cannot be one part of a plugin id. */
export function checkBarePluginName(plugin: string): string | null {
  if (PLUGIN_ID_PART.test(plugin)) return null
  return `--marketplace needs the plugin's bare name. ${PLUGIN_ID_RULE} Usage: ${usageLine(CLI_INSTALL_FROM_SOURCE)}`
}

export const INVALID_INSTALL_SOURCE_FORMAT =
  'Invalid marketplace source format. Try: owner/repo, https://..., or ./path (a marketplace already added is named after the plugin instead: <plugin>@<marketplace>)'

export function invalidMarketplaceNameMessage(name: string): string {
  return `Cannot add marketplace "${name}": Claude Code cannot install plugins from a marketplace with this name. ${PLUGIN_ID_RULE} The name is set by "name" in the marketplace's marketplace.json; ask its maintainer to change it.`
}

export function marketplaceNameCollisionMessage(
  name: string,
  existingSource: string,
): string {
  return `Marketplace "${name}" is already added from a different source (${existingSource}). To use this source instead, remove that marketplace first with /plugin marketplace remove ${name}.`
}

export function marketplaceNotNameableMessage(
  name: string,
  added: boolean,
): string {
  const suffix = added
    ? ' The marketplace itself was added, and is declared in user settings.'
    : ''
  return `Marketplace "${name}" can't be named after a plugin as <plugin>@<marketplace>, so nothing was installed from it.${suffix}`
}
