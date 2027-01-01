// Client for /api/ext (src/web/extensions.ts): the sidebar dialogs' data.

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/ext/${path}`, {
    method,
    ...(body !== undefined && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  if (!res.ok) {
    let message = res.statusText
    try {
      message = ((await res.json()) as { error?: string }).error ?? message
    } catch {
      // Not JSON.
    }
    throw new Error(message)
  }
  return (res.status === 204 ? undefined : await res.json()) as T
}

export type Skill = {
  name: string
  display: string
  group: 'project' | 'user' | 'plugin' | 'builtin'
  where: string
  description: string
  on: boolean
  toggleable: boolean
}

export type PluginScope = 'user' | 'project' | 'local' | 'managed' | 'session'
export type InstallScope = 'user' | 'project' | 'local'

export type InstalledPlugin = {
  id: string
  name: string
  marketplace: string
  version: string
  description: string
  on: boolean
  parts: Record<string, number>
  update?: string
  /** The installation acted on; `session` is `--plugin-dir`, which can't be uninstalled. */
  scope: PluginScope
  removable: boolean
  configurable: boolean
  /** Why it didn't load. */
  errors: string[]
}

export type BuiltinPlugin = {
  id: string
  name: string
  description: string
  on: boolean
  parts: Record<string, number>
  configurable: boolean
}

export type PluginList = {
  installed: InstalledPlugin[]
  builtin: BuiltinPlugin[]
  discover: MarketPlugin[]
  marketplaces: Marketplace[]
  /** Unreadable registries and plugins or marketplaces that didn't load. */
  errors: { source: string; message: string }[]
  notes: string[]
  /** The desktop app also takes local folders and ssh remotes as marketplace sources. */
  localSources: boolean
}

export type PluginOptionField = {
  type: 'string' | 'number' | 'boolean' | 'directory' | 'file'
  title?: string
  description?: string
  required?: boolean
  sensitive?: boolean
  multiple?: boolean
}

/** `claude plugin configure --json`: secrets are never sent back, only whether they are set. */
export type PluginConfig = {
  pluginId: string
  displayName: string
  schema: Record<string, PluginOptionField>
  inputs: Record<string, string>
  choices: Record<string, readonly string[]>
  configured: string[]
  unconfigured: string[]
}

export type MarketPlugin = {
  id: string
  name: string
  marketplace: string
  description: string
  installed: boolean
  channel: boolean
}

export type Marketplace = { name: string; url: string; official: boolean }

export type ChannelPlugin = {
  name: string
  displayName: string
  plugin: string
  server: string
  pluginEnabled: boolean
  def: boolean
  /** Running sessions listening on it, and the one receiving its messages (the last to turn it on). */
  sessions?: string[]
  receiver?: string | null
}

export type MemoryFile = {
  id: string
  kind: 'user' | 'project' | 'local' | 'other' | 'auto'
  title: string
  where: string
  modified?: number
  body: string
  /** A user or project CLAUDE.md that does not exist yet. */
  missing?: boolean
}

/** A search snippet; `match` is where its bracketed match sits, brackets included. */
export type MemorySnippet = { snippet: string; match?: [number, number] }

export type MemorySessionHit = MemorySnippet & { session: string; title?: string }

export type MemoryContext = { sessionId?: string; projectId?: string }

export type MemoryList = {
  files: MemoryFile[]
  autoMemory: boolean
  sqlite: boolean
  index?: { path: string; files: number; chunks: number; builtAt?: number }
}

export type HookRow = {
  event: string
  matcher: string
  command: string
  timeout?: number
  source: 'user' | 'project' | 'local' | 'policy' | 'plugin'
  label: string
}

export type Mod = {
  id: string
  plugin: string
  on: boolean
  description: string
  file: string
  editable: boolean
  events: string[]
  surfaces: string[]
}

export type Stats = {
  days: { date: string; sessions: number; messages: number }[]
  tokens: { date: string; byModel: Record<string, number> }[]
  streaks: { current: number; longest: number }
  longestSessionMs: number
  hours: number[]
  totalSessions: number
  /** The ChatGPT account's Codex activity (`wham/profiles/me`); null when not signed in with ChatGPT. */
  codex?: {
    lifetimeTokens: number | null
    peakDailyTokens: number | null
    currentStreakDays: number | null
    longestStreakDays: number | null
    longestTurnSec: number | null
    daily: { date: string; tokens: number }[]
  } | null
}

export type ConfigScope = 'user' | 'project' | 'local'
export type ConfigEffectiveSource = 'policy' | 'local' | 'project' | 'user' | 'default'
export type ConfigBatchEntry = {
  key: string
  value?: boolean | string | number | readonly string[]
  unset?: boolean
}

export type ConfigRow = {
  key: string
  label: string
  description?: string
  kind: 'boolean' | 'choice' | 'text' | 'number'
  value: boolean | string | number | readonly string[]
  options?: readonly string[]
  provider: { plugin: string; tier: string }
  isLocked: boolean
  editable: boolean
  effectiveValue?: boolean | string | number | readonly string[]
  effectiveSource?: ConfigEffectiveSource
  supportedScopes?: readonly ConfigScope[]
  hasScopeOverride?: boolean
}

export type ConfigResponse = {
  rows: ConfigRow[]
  scope: ConfigScope
  profile: 'web' | 'desktop'
  hasProjectScope: boolean
  projectCwd: string | null
  scopePaths: { user: string; project: string | null; local: string | null }
}

const enc = encodeURIComponent

function memoryContextParams(ctx?: MemoryContext): string {
  const params = new URLSearchParams()
  if (ctx?.sessionId) params.set('session', ctx.sessionId)
  if (ctx?.projectId) params.set('project', ctx.projectId)
  return params.toString()
}

function configParams(ctx?: MemoryContext, scope?: ConfigScope): string {
  const params = new URLSearchParams()
  if (ctx?.sessionId) params.set('session', ctx.sessionId)
  if (ctx?.projectId) params.set('project', ctx.projectId)
  if (scope) params.set('scope', scope)
  return params.toString()
}

export const ext = {
  skills: () => call<Skill[]>('GET', 'skills'),
  skillContent: (name: string) => call<{ content: string; file?: string }>('GET', `skills/${enc(name)}`),
  setSkill: (name: string, on: boolean) => call<void>('PUT', `skills/${enc(name)}`, { on }),
  plugins: () => call<PluginList>('GET', 'plugins'),
  plugin: (id: string, action: 'install' | 'uninstall' | 'enable' | 'disable' | 'update', scope?: InstallScope) =>
    call<{ message: string }>('POST', 'plugins', { id, action, ...(scope && { scope }) }),
  pluginConfig: (id: string) => call<PluginConfig>('GET', `plugins/${enc(id)}/config`),
  savePluginConfig: (id: string, values: Record<string, string>) =>
    call<{ saved: string[] }>('PUT', `plugins/${enc(id)}/config`, { values }),
  addMarketplace: (source: string) => call<{ name: string }>('POST', 'marketplaces', { source }),
  marketplace: (name: string, action: 'refresh' | 'remove') =>
    call<{ removedPluginIds?: string[] }>('POST', 'marketplaces', { name, action }),
  refreshMarketplaces: () =>
    call<{ refreshed: string[]; failed: { name: string; error: string }[] }>('POST', 'marketplaces', {
      action: 'refresh-all',
    }),
  channels: () => call<ChannelPlugin[]>('GET', 'channels'),
  setDefaultChannel: (plugin: string, on: boolean) => call<void>('PUT', 'channels', { plugin, on }),
  memory: (ctx?: MemoryContext) => {
    const qs = memoryContextParams(ctx)
    return call<MemoryList>('GET', qs ? `memory?${qs}` : 'memory')
  },
  searchMemory: (q: string, scope: string, ctx?: MemoryContext) => {
    const params = new URLSearchParams({ q, scope })
    if (ctx?.sessionId) params.set('session', ctx.sessionId)
    if (ctx?.projectId) params.set('project', ctx.projectId)
    return call<{ memory: (MemorySnippet & { id: string })[]; sessions: MemorySessionHit[] }>(
      'GET',
      `memory/search?${params.toString()}`,
    )
  },
  setMemory: (key: 'autoMemory' | 'sqlite', on: boolean) => call<void>('PUT', 'memory', { key, on }),
  createMemory: (kind: 'user' | 'project', ctx?: MemoryContext) => {
    const qs = memoryContextParams(ctx)
    return call<{ path: string }>('POST', qs ? `memory?${qs}` : 'memory', { kind })
  },
  hooks: () => call<{ disabled: boolean; hooks: HookRow[] }>('GET', 'hooks'),
  mods: () => call<Mod[]>('GET', 'mods'),
  setMod: (id: string, on: boolean) => call<{ message: string }>('PUT', `mods/${enc(id)}`, { on }),
  modSource: (id: string) => call<{ source: string }>('GET', `mods/${enc(id)}/source`),
  saveModSource: (id: string, source: string) => call<void>('PUT', `mods/${enc(id)}/source`, { source }),
  stats: () => call<Stats>('GET', 'stats'),
  config: (ctx?: MemoryContext, scope?: ConfigScope) => {
    const qs = configParams(ctx, scope)
    return call<ConfigResponse>('GET', qs ? `config?${qs}` : 'config')
  },
  setConfig: (
    key: string,
    value: ConfigRow['value'] | undefined,
    ctx?: MemoryContext,
    scope?: ConfigScope,
    unset?: boolean,
  ) => {
    const qs = configParams(ctx, scope)
    return call<ConfigResponse & { value: ConfigRow['value'] }>(
      'PUT',
      qs ? `config?${qs}` : 'config',
      { key, ...(unset ? { unset: true } : { value }), ...(scope && { scope }) },
    )
  },
  batchSetConfig: (
    entries: readonly ConfigBatchEntry[],
    ctx?: MemoryContext,
    scope?: ConfigScope,
  ) => {
    const qs = configParams(ctx, scope)
    return call<ConfigResponse & { applied: { key: string; value: ConfigRow['value'] }[] }>(
      'PUT',
      qs ? `config?${qs}` : 'config',
      { entries, ...(scope && { scope }) },
    )
  },
}
