import type { SessionConfig } from './api'

/** `map` with `key` set to `value`, or without it when `value` is undefined; undefined once empty. */
export function withEntry(
  map: Record<string, boolean> | undefined,
  key: string,
  value: boolean | undefined,
): Record<string, boolean> | undefined {
  const next = { ...map }
  if (value === undefined) delete next[key]
  else next[key] = value
  return Object.keys(next).length ? next : undefined
}

/** The config without its unset fields, as the server stores it. */
export function cleanConfig(config: SessionConfig): SessionConfig {
  return {
    ...(config.plugins && Object.keys(config.plugins).length && { plugins: config.plugins }),
    ...(config.mcp && Object.keys(config.mcp).length && { mcp: config.mcp }),
    ...(config.channels && { channels: config.channels }),
    ...(config.hooks !== undefined && { hooks: config.hooks }),
  }
}

/** The `--channels` entry of each channel plugin, once, with its channel names. */
export function channelEntries(rows: { plugin: string; name: string }[]): { entry: string; plugin: string; names: string[] }[] {
  const byPlugin = new Map<string, string[]>()
  for (const row of rows) byPlugin.set(row.plugin, [...(byPlugin.get(row.plugin) ?? []), row.name])
  return [...byPlugin].map(([plugin, names]) => ({ entry: `plugin:${plugin}`, plugin, names }))
}

/** MCP server names a config can turn on or off: the ones a session reported and the ones it already names. */
export function mcpChoices(reported: { name: string }[] | undefined, config: SessionConfig): string[] {
  return [...new Set([...(reported ?? []).map(s => s.name).filter(Boolean), ...Object.keys(config.mcp ?? {})])].sort()
}

/** How many entries a config sets, for a one-line summary. */
export function configCounts(config: SessionConfig): { plugins: number; mcp: number; channels: number | null; hooksOff: boolean } {
  return {
    plugins: Object.keys(config.plugins ?? {}).length,
    mcp: Object.keys(config.mcp ?? {}).length,
    channels: config.channels ? config.channels.length : null,
    hooksOff: config.hooks === false,
  }
}

/** The profile with a session's own entries over it, as the server works it out (src/web/sessionConfig.ts). */
export function overlayConfig(profile: SessionConfig = {}, overrides: SessionConfig = {}): SessionConfig {
  return cleanConfig({
    plugins: { ...profile.plugins, ...overrides.plugins },
    mcp: { ...profile.mcp, ...overrides.mcp },
    channels: overrides.channels ?? profile.channels,
    hooks: overrides.hooks ?? profile.hooks,
  })
}
