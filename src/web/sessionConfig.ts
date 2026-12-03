import { readFileSync } from 'fs'
import { z } from 'zod/v4'
import { lazySchema } from '../utils/lazySchema.js'

/**
 * What one claude web session loads, over the global settings (#796). Every
 * field is optional; a missing one keeps today's global behavior. Mods are
 * plugins with hook modules, so they are turned on and off under `plugins`.
 */
export type SessionConfig = {
  /** `plugin@marketplace` → on/off (enabledPlugins in the session's --settings). */
  plugins?: Record<string, boolean>
  /** MCP server name → on/off for this session only (sessionMcpServers in its --settings). */
  mcp?: Record<string, boolean>
  /** `plugin:<name>@<marketplace>` entries; when set, they replace the new-session default channels. */
  channels?: string[]
  /** false: disableAllHooks for this session, which also turns off mods; true: as the global settings. */
  hooks?: boolean
}

const PLUGIN_KEY = /^[A-Za-z0-9][\w.-]{0,127}@[A-Za-z0-9][\w.-]{0,127}$/
const CHANNEL_ENTRY = /^plugin:[A-Za-z0-9][\w.-]{0,127}@[A-Za-z0-9][\w.-]{0,127}$/
const MCP_NAME = /^[^\0\n]{1,200}$/

export const sessionConfigSchema = lazySchema(() =>
  z
    .object({
      plugins: z.record(z.string().regex(PLUGIN_KEY), z.boolean()).optional(),
      mcp: z.record(z.string().regex(MCP_NAME), z.boolean()).optional(),
      channels: z.array(z.string().regex(CHANNEL_ENTRY)).max(50).optional(),
      hooks: z.boolean().optional(),
    })
    .strict()
    .refine(c => Object.keys(c.plugins ?? {}).length <= 500 && Object.keys(c.mcp ?? {}).length <= 500),
)

/** A stored config: what parses is kept, the rest is dropped (a row written by a newer server). */
export function parseStoredConfig(text: string | null | undefined): SessionConfig {
  if (!text) return {}
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return {}
  }
  const parsed = sessionConfigSchema().safeParse(raw)
  return parsed.success ? parsed.data : {}
}

/** The profile with the session's own entries over it: per-entry for plugins and MCP, whole for channels and hooks. */
export function overlayConfig(profile: SessionConfig = {}, overrides: SessionConfig = {}): SessionConfig {
  const plugins = { ...profile.plugins, ...overrides.plugins }
  const mcp = { ...profile.mcp, ...overrides.mcp }
  const channels = overrides.channels ?? profile.channels
  const hooks = overrides.hooks ?? profile.hooks
  return {
    ...(Object.keys(plugins).length && { plugins }),
    ...(Object.keys(mcp).length && { mcp }),
    ...(channels && { channels: [...new Set(channels)] }),
    ...(hooks !== undefined && { hooks }),
  }
}

/**
 * The flags a session's process starts with for `config`: its `--channels`
 * (the defaults when the config sets none) and, when it changes settings,
 * one `--settings` JSON. A process reads only the first `--settings`, so the
 * web's own `--settings` file (`baseSettingsPath`) is merged in, below the
 * session's entries.
 */
export function sessionSpawnConfig(
  config: SessionConfig,
  { defaultChannels, baseSettingsPath, warn }: { defaultChannels: string[]; baseSettingsPath?: string; warn?: (message: string) => void },
): { channels: string[]; settings?: string } {
  const channels = config.channels ?? defaultChannels
  const plugins = config.plugins ?? {}
  const mcp = config.mcp ?? {}
  const hooksOff = config.hooks === false
  if (!Object.keys(plugins).length && !Object.keys(mcp).length && !hooksOff) return { channels }
  let base: Record<string, unknown> = {}
  if (baseSettingsPath) {
    try {
      const parsed = JSON.parse(readFileSync(baseSettingsPath, 'utf8')) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed as Record<string, unknown>
      else warn?.(`--settings ${baseSettingsPath} is not a JSON object; the session config is applied without it`)
    } catch (err) {
      warn?.(`--settings ${baseSettingsPath} could not be read (${err instanceof Error ? err.message : String(err)}); the session config is applied without it`)
    }
  }
  const record = (value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const settings: Record<string, unknown> = { ...base }
  if (Object.keys(plugins).length) settings.enabledPlugins = { ...record(base.enabledPlugins), ...plugins }
  if (Object.keys(mcp).length) settings.sessionMcpServers = { ...record(base.sessionMcpServers), ...mcp }
  if (hooksOff) settings.disableAllHooks = true
  return { channels, settings: JSON.stringify(settings) }
}

/**
 * Channel rows with the running sessions listening on each and the one that
 * receives: the last to turn it on (a bot's newest poller takes its messages).
 * `--channels plugin:<id>` turns on each of the plugin's channels; a
 * channel_enable one server.
 */
export function withChannelReceivers<Row extends { plugin: string; server: string }>(
  rows: Row[],
  holds: { sessionId: string; channel: string; since: number }[],
): (Row & { sessions: string[]; receiver: string | null })[] {
  return rows.map(row => {
    const held = holds
      .filter(h => h.channel === `plugin:${row.plugin}` || h.channel === row.server)
      .sort((a, b) => b.since - a.since)
    return { ...row, sessions: [...new Set(held.map(h => h.sessionId))], receiver: held[0]?.sessionId ?? null }
  })
}
