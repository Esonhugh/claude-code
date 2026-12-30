// A backend-free `claude web` for the project website: `fetch('/api/…')` and the
// session WebSocket are answered here with canned data, and every prompt gets a
// scripted turn from SCENARIOS (bug fix, feature with todos, parallel agents, /goal).
// Loaded before the app by src/demo/main.tsx; the real build never imports it.

type Json = Record<string, unknown>

const DEMO_HOME = '/home/demo'
const WORK_DIR = `${DEMO_HOME}/projects/claude-code`
const TEMP_ROOT = `${DEMO_HOME}/.claude/web/temp`
const expandDemoCwd = (raw: string) => {
  const s = raw.trim()
  if (s === '~') return DEMO_HOME
  if (s.startsWith('~/')) return `${DEMO_HOME}/${s.slice(2)}`
  return s
}
const VERSION = '2.1.302'
const now = Date.now()
const zh = (navigator.language || '').toLowerCase().startsWith('zh')

let provider: 'anthropic' | 'openai' = 'anthropic'
let seq = 0
const uid = (p = 'id') => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`

const MODELS = {
  anthropic: {
    model: 'claude-opus-5-5',
    models: [
      { value: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'Most capable', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], contextWindowTiers: [100000, 128000, 200000, 272000, 320000, 400000, 500000, 1000000] },
      { value: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', description: 'Fast and capable', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'], contextWindowTiers: [100000, 128000, 200000, 272000, 320000, 400000, 500000, 1000000] },
      { value: 'claude-haiku-5-5', displayName: 'Haiku 5.5', description: 'Fastest', contextWindowTiers: [100000, 128000, 200000, 272000, 320000, 400000, 500000, 1000000] },
    ],
  },
  openai: {
    model: 'gpt-6.1-sol',
    models: [
      { value: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', description: 'From your ChatGPT account catalog', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], contextWindowTiers: [100000, 128000, 200000, 272000] },
      { value: 'gpt-6.1-sol-codex', displayName: 'GPT-6.1 Sol Codex', description: 'Coding model', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'], contextWindowTiers: [100000, 128000, 200000, 272000] },
    ],
  },
}

type DemoSession = {
  id: string
  title: string
  cwd: string
  sshHost?: string
  lastModified: number
  files?: number
  pinnedAt?: number
  unread?: boolean
  archived?: boolean
  projectId?: string
}

const RUNNING_SESSIONS = new Set<string>(['demo-past-1'])
const SESSIONS: DemoSession[] = [
  { id: 'demo-past-1', title: zh ? '修复 Worker 图片上传 411 报错' : 'Fix Worker 411 Content-Length image upload', cwd: WORK_DIR, lastModified: now - 18 * 60_000, files: 3 },
  { id: 'demo-past-2', title: zh ? '视频拖动与 @文件内联预览' : 'Video Range seek & inline @file preview', cwd: WORK_DIR, lastModified: now - 3600_000, files: 2 },
  { id: 'demo-ssh-1', title: zh ? 'Stdio Tunnel 认证代理回退压测' : 'Stdio Tunnel auth proxy fallback test', cwd: '/srv/ml-pipeline', sshHost: 'gpu-dev-01', lastModified: now - 2 * 3600_000, files: 1 },
  { id: 'demo-local-2', title: zh ? '网关限流配置与压测脚本排查' : 'Gateway rate-limit config & load test triage', cwd: '/home/demo/projects/api-gateway', lastModified: now - 5 * 3600_000, files: 1 },
  { id: 'demo-temp-1', title: zh ? '临时问答：对比两次构建产物大小' : 'Quick note: compare build bundle sizes', cwd: `${TEMP_ROOT}/chat-quick`, lastModified: now - 45 * 60_000, files: 0 },
]

type DemoProject = {
  id: string
  name: string
  cwd: string
  instructions: string
  coordinator_session_id: string | null
  coordinator_model: string | null
  coordinator_context_window: number | null
  worker_model: string | null
  worker_effort: string | null
  permission_mode: string
  created_at: number
  updated_at: number
  archived_at: number | null
  running: boolean
  task_count: number
  running_tasks: number
  needs_you: number
}

const PROJECTS: DemoProject[] = [
  {
    id: 'proj-gateway',
    name: 'API Gateway Refactor',
    cwd: WORK_DIR,
    instructions: zh ? '保持测试通过，所有公开路由兼容旧版客户端。' : 'Keep all unit tests passing and preserve backward-compatible REST endpoints.',
    coordinator_session_id: 'demo-coord-gateway',
    coordinator_model: null,
    coordinator_context_window: null,
    worker_model: null,
    worker_effort: null,
    permission_mode: 'default',
    created_at: now - 3 * 86400_000,
    updated_at: now - 15 * 60_000,
    archived_at: null,
    running: true,
    task_count: 3,
    running_tasks: 1,
    needs_you: 1,
  },
  {
    id: 'proj-workbench',
    name: 'Workbench UI Redesign',
    cwd: WORK_DIR,
    instructions: zh ? '参考 Claude Desktop 与 Codex Desktop 保持悬浮多画布层次。' : 'Maintain floating multi-sheet surfaces inspired by Claude Desktop and Codex Desktop.',
    coordinator_session_id: 'demo-coord-workbench',
    coordinator_model: null,
    coordinator_context_window: null,
    worker_model: null,
    worker_effort: null,
    permission_mode: 'default',
    created_at: now - 86400_000,
    updated_at: now - 2 * 3600_000,
    archived_at: null,
    running: false,
    task_count: 2,
    running_tasks: 0,
    needs_you: 0,
  },
]

type DemoSchedule = {
  id: string
  cron: string
  human: string
  prompt: string
  recurring: boolean
  createdAt: number
  cwd: string
  projectName?: string
  nextRunAt: number | null
  lastFiredAt?: number | null
  permanent?: boolean
}

function humanizeDemoCron(cron: string): string {
  const c = cron.trim()
  if (c === '0 * * * *') return zh ? '每小时整点' : 'Every hour'
  if (c === '0 9 * * *') return zh ? '每天 09:00' : 'Every day at 9:00 AM'
  if (c === '0 9 * * 1-5') return zh ? '工作日 09:00' : 'Weekdays at 9:00 AM'
  if (c === '0 9 * * 1') return zh ? '每周一 09:00' : 'Every Monday at 9:00 AM'
  if (c === '0 18 * * 5') return zh ? '每周五 18:00' : 'Every Friday at 6:00 PM'
  return `Cron: ${c}`
}

const SCHEDULES: DemoSchedule[] = [
  {
    id: 'sched-ci-digest',
    cron: '0 9 * * 1-5',
    human: humanizeDemoCron('0 9 * * 1-5'),
    prompt: zh ? '检查未合并 PR 的 CI 运行状态，并汇总失败测试用例' : 'Check open pull request CI runs and summarize any failing tests',
    recurring: true,
    createdAt: now - 2 * 86400_000,
    cwd: WORK_DIR,
    projectName: 'API Gateway Refactor',
    nextRunAt: now + 6 * 3600_000,
    lastFiredAt: now - 18 * 3600_000,
  },
  {
    id: 'sched-release-notes',
    cron: '0 18 * * 5',
    human: humanizeDemoCron('0 18 * * 5'),
    prompt: zh ? '根据本周已合入提交生成 Release Notes 草稿' : 'Draft weekly release notes from merged commits since Monday',
    recurring: false,
    createdAt: now - 3600_000,
    cwd: WORK_DIR,
    projectName: 'Workbench UI Redesign',
    nextRunAt: now + 36 * 3600_000,
    lastFiredAt: null,
  },
]

const SSH_HOSTS = [
  { id: 'gpu-dev-01', name: 'gpu-dev-01', sshHost: 'gpu-dev-01', hostName: '10.24.0.18', user: 'dev', startDirectory: '/srv/ml-pipeline' },
  { id: 'prod-staging', name: 'prod-staging', sshHost: 'prod-staging', hostName: 'staging.internal', user: 'ops', port: 2222, startDirectory: '/opt/app' },
]

const DEMO_SETTINGS: { uiName: string; daybreak: 'off' | 'prefer' | 'only'; allow_local_network: boolean } = {
  uiName: 'EsonClaw',
  daybreak: 'off',
  allow_local_network: false,
}

type DemoConfigScope = 'user' | 'project' | 'local'
type DemoConfigValue = boolean | string | number | readonly string[]
type DemoConfigSpec = {
  key: string
  label: string
  description?: string
  kind: 'boolean' | 'choice' | 'text' | 'number'
  defaultValue: DemoConfigValue
  options?: readonly string[]
  provider: { plugin: string; tier: string }
  editable: boolean
  scopes: readonly DemoConfigScope[]
  readOnly?: boolean
}

const ALL_DEMO_SCOPES: readonly DemoConfigScope[] = ['user', 'project', 'local']
const USER_ONLY_DEMO_SCOPES: readonly DemoConfigScope[] = ['user']

const DEMO_CONFIG_SPECS: readonly DemoConfigSpec[] = [
  { key: 'autoCompact', label: 'Auto-compact', kind: 'boolean', defaultValue: true, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: USER_ONLY_DEMO_SCOPES },
  { key: 'thinkingEnabled', label: 'Thinking mode', kind: 'boolean', defaultValue: true, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'promptSuggestionEnabled', label: 'Prompt suggestions', kind: 'boolean', defaultValue: true, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'memoryExtraction', label: 'Memory extraction', kind: 'choice', defaultValue: 'off', options: ['off', 'sessionEnd', 'everyTurns'], provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'agentSummary', label: 'Agent summary', kind: 'choice', defaultValue: 'full', options: ['full', 'short', 'off'], provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'gitInstructions', label: 'Include git instructions', kind: 'boolean', defaultValue: false, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'outputStyle', label: 'Output style', kind: 'choice', defaultValue: 'Default', options: ['Default', 'Concise', 'Explanatory'], provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'language', label: 'Language', kind: 'text', defaultValue: '', provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'model', label: 'Model', kind: 'text', defaultValue: 'Default (recommended)', provider: { plugin: 'engine', tier: 'core' }, editable: false, readOnly: true, scopes: USER_ONLY_DEMO_SCOPES },
  { key: 'defaultPermissionMode', label: 'Default permission mode', kind: 'choice', defaultValue: 'default', options: ['default', 'acceptEdits', 'plan', 'auto'], provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'respectGitignore', label: 'Respect .gitignore', kind: 'boolean', defaultValue: true, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'fileCheckpointingEnabled', label: 'File checkpointing', kind: 'boolean', defaultValue: true, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: USER_ONLY_DEMO_SCOPES },
  { key: 'workflows', label: 'Workflows', kind: 'boolean', defaultValue: true, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: USER_ONLY_DEMO_SCOPES },
  { key: 'theme', label: 'Theme', kind: 'choice', defaultValue: 'dark', options: ['dark', 'light', 'dark-daltonized', 'light-daltonized', 'dark-ansi', 'light-ansi'], provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: USER_ONLY_DEMO_SCOPES },
  { key: 'prefersReducedMotion', label: 'Reduce motion', kind: 'boolean', defaultValue: false, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'tips', label: 'Spinner tips', kind: 'boolean', defaultValue: true, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  { key: 'verbose', label: 'Verbose output', kind: 'boolean', defaultValue: false, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: USER_ONLY_DEMO_SCOPES },
  { key: 'showTurnDuration', label: 'Show turn duration', kind: 'boolean', defaultValue: true, provider: { plugin: 'engine', tier: 'core' }, editable: true, scopes: ALL_DEMO_SCOPES },
  {
    key: 'blast-radius.maxPathsPreview',
    label: 'Max paths in preview',
    description: 'Maximum number of matched paths listed in the confirmation dialog.',
    kind: 'number',
    defaultValue: 12,
    provider: { plugin: 'blast-radius', tier: 'mod' },
    editable: true,
    scopes: USER_ONLY_DEMO_SCOPES,
  },
]

const DEMO_CONFIG_OVERRIDES: Record<DemoConfigScope, Record<string, DemoConfigValue>> = {
  user: { memoryExtraction: 'sessionEnd' },
  project: { respectGitignore: true },
  local: {},
}

function normalizeDemoScope(raw: unknown): DemoConfigScope {
  return raw === 'project' || raw === 'local' ? raw : 'user'
}

function hasOwnKey(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function resolveDemoEffective(spec: DemoConfigSpec): {
  effectiveValue: DemoConfigValue
  effectiveSource: 'local' | 'project' | 'user' | 'default'
} {
  if (spec.readOnly) return { effectiveValue: spec.defaultValue, effectiveSource: 'default' }
  if (spec.scopes.includes('local') && hasOwnKey(DEMO_CONFIG_OVERRIDES.local, spec.key)) {
    return { effectiveValue: DEMO_CONFIG_OVERRIDES.local[spec.key]!, effectiveSource: 'local' }
  }
  if (spec.scopes.includes('project') && hasOwnKey(DEMO_CONFIG_OVERRIDES.project, spec.key)) {
    return { effectiveValue: DEMO_CONFIG_OVERRIDES.project[spec.key]!, effectiveSource: 'project' }
  }
  if (hasOwnKey(DEMO_CONFIG_OVERRIDES.user, spec.key)) {
    return { effectiveValue: DEMO_CONFIG_OVERRIDES.user[spec.key]!, effectiveSource: 'user' }
  }
  return { effectiveValue: spec.defaultValue, effectiveSource: 'default' }
}

function listDemoConfigRows(scope: DemoConfigScope) {
  return DEMO_CONFIG_SPECS.filter(spec => spec.scopes.includes(scope)).map(spec => {
    const { effectiveValue, effectiveSource } = resolveDemoEffective(spec)
    let scopedValue: DemoConfigValue = effectiveValue
    if (!spec.readOnly) {
      if (scope === 'user') {
        scopedValue = hasOwnKey(DEMO_CONFIG_OVERRIDES.user, spec.key)
          ? DEMO_CONFIG_OVERRIDES.user[spec.key]!
          : spec.defaultValue
      } else if (scope === 'project') {
        scopedValue = hasOwnKey(DEMO_CONFIG_OVERRIDES.project, spec.key)
          ? DEMO_CONFIG_OVERRIDES.project[spec.key]!
          : hasOwnKey(DEMO_CONFIG_OVERRIDES.user, spec.key)
            ? DEMO_CONFIG_OVERRIDES.user[spec.key]!
            : spec.defaultValue
      } else {
        scopedValue = hasOwnKey(DEMO_CONFIG_OVERRIDES.local, spec.key)
          ? DEMO_CONFIG_OVERRIDES.local[spec.key]!
          : hasOwnKey(DEMO_CONFIG_OVERRIDES.project, spec.key)
            ? DEMO_CONFIG_OVERRIDES.project[spec.key]!
            : hasOwnKey(DEMO_CONFIG_OVERRIDES.user, spec.key)
              ? DEMO_CONFIG_OVERRIDES.user[spec.key]!
              : spec.defaultValue
      }
    }
    const isMultiScope = spec.scopes.length > 1
    const hasScopeOverride = isMultiScope
      ? hasOwnKey(DEMO_CONFIG_OVERRIDES[scope], spec.key)
      : effectiveSource === 'user'
    return {
      key: spec.key,
      label: spec.label,
      ...(spec.description ? { description: spec.description } : {}),
      kind: spec.kind,
      value: scopedValue,
      ...(spec.options ? { options: spec.options } : {}),
      provider: spec.provider,
      isLocked: false,
      editable: spec.editable,
      effectiveValue,
      effectiveSource,
      supportedScopes: spec.scopes,
      hasScopeOverride,
    }
  })
}

function demoConfigEnvelope(scope: DemoConfigScope) {
  return {
    rows: listDemoConfigRows(scope),
    scope,
    profile: 'web' as const,
    hasProjectScope: true,
    projectCwd: WORK_DIR,
    scopePaths: {
      user: '~/.claude/web/settings.json',
      project: `${WORK_DIR}/.claude/settings.json`,
      local: `${WORK_DIR}/.claude/settings.local.json`,
    },
  }
}

type DemoConfigEntry = { key: string; value?: DemoConfigValue; unset?: boolean }

function applyDemoConfigBatch(
  scope: DemoConfigScope,
  entries: readonly DemoConfigEntry[],
): { key: string; value: DemoConfigValue }[] {
  const applied: { key: string; value: DemoConfigValue }[] = []
  for (const entry of entries) {
    const spec = DEMO_CONFIG_SPECS.find(item => item.key === entry.key)
    if (!spec || !spec.editable || !spec.scopes.includes(scope)) continue
    if (entry.unset) {
      delete DEMO_CONFIG_OVERRIDES[scope][spec.key]
    } else if (entry.value !== undefined) {
      DEMO_CONFIG_OVERRIDES[scope][spec.key] = entry.value
    }
    const updated = listDemoConfigRows(scope).find(row => row.key === spec.key)
    applied.push({ key: spec.key, value: updated?.value ?? spec.defaultValue })
  }
  return applied
}

type DemoSessionConfig = {
  plugins?: Record<string, boolean>
  mcp?: Record<string, boolean>
  channels?: string[]
  hooks?: boolean
}

type DemoProfile = {
  id: string
  name: string
  config: DemoSessionConfig
  created_at: number
  updated_at: number
}

const DEMO_PROFILES: DemoProfile[] = [
  {
    id: 'prof-audit',
    name: zh ? '只读代码审计' : 'Read-only Audit',
    config: { hooks: false, mcp: { postgres: false } },
    created_at: now - 86_400_000,
    updated_at: now - 3_600_000,
  },
]

const DEMO_SESSION_CONFIGS = new Map<string, { profile_id: string | null; overrides: DemoSessionConfig }>()

function mergeDemoSessionConfig(base: DemoSessionConfig, over: DemoSessionConfig): DemoSessionConfig {
  const plugins = { ...(base.plugins ?? {}), ...(over.plugins ?? {}) }
  const mcp = { ...(base.mcp ?? {}), ...(over.mcp ?? {}) }
  return {
    ...(Object.keys(plugins).length ? { plugins } : {}),
    ...(Object.keys(mcp).length ? { mcp } : {}),
    ...(over.channels !== undefined ? { channels: [...over.channels] } : base.channels !== undefined ? { channels: [...base.channels] } : {}),
    ...(over.hooks !== undefined ? { hooks: over.hooks } : base.hooks !== undefined ? { hooks: base.hooks } : {}),
  }
}

function demoSessionConfigState(id: string, applied?: 'hot_reloaded' | 'saved') {
  const stored = DEMO_SESSION_CONFIGS.get(id) ?? { profile_id: null, overrides: {} }
  const profile = stored.profile_id ? DEMO_PROFILES.find(item => item.id === stored.profile_id) : undefined
  const effective = mergeDemoSessionConfig(profile?.config ?? {}, stored.overrides)
  return {
    profile_id: profile ? profile.id : null,
    overrides: stored.overrides,
    effective,
    ...(applied ? { applied, restart: null } : {}),
  }
}

const OPEN_SOCKETS = new Set<DemoSocket>()

function broadcastDemoConfigChanged() {
  for (const sock of OPEN_SOCKETS) sock.notifyConfigChanged()
}

function account(): Json {
  return {
    kind: provider === 'anthropic' ? 'claude' : 'chatgpt',
    provider,
    name: 'Demo user',
    plan: provider === 'anthropic' ? 'Max' : 'Pro',
    keys: [],
    oauth: ['anthropic', 'openai'],
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// ---------- REST ----------

function route(method: string, url: URL, body: Json): Response {
  const p = url.pathname.replace(/^.*?\/api\//, '/api/')
  if (p === '/api/info') {
    return json({ workspace: WORK_DIR, home: '/home/demo', temp_root: TEMP_ROOT, version: VERSION, local: true, workspace_tree: true })
  }
  if (p === '/api/ssh/hosts' || p === '/api/ssh-hosts') return json({ supported: true, hosts: SSH_HOSTS })
  if (p === '/api/account' && method === 'GET') return json(account())
  if (p === '/api/account/oauth/use') {
    if (body.provider === 'openai' || body.provider === 'anthropic') provider = body.provider
    return json(account())
  }
  if (p.startsWith('/api/account')) return json(account())
  if (p === '/api/models') return json(MODELS[provider])
  if (p === '/api/settings') {
    if (method === 'PATCH') {
      if ('features' in body) {
        return json({ error: 'Legacy WebSettings.features has been removed; use /api/ext/config' }, 400)
      }
      if (typeof body.uiName === 'string') DEMO_SETTINGS.uiName = body.uiName
      if (body.daybreak === 'off' || body.daybreak === 'prefer' || body.daybreak === 'only') {
        DEMO_SETTINGS.daybreak = body.daybreak
      }
      if (typeof body.allow_local_network === 'boolean') {
        DEMO_SETTINGS.allow_local_network = body.allow_local_network
      }
    }
    return json(DEMO_SETTINGS)
  }
  if (p === '/api/sidebar') {
    const sessions = SESSIONS.map(s => ({ ...s, label: 'title' }))
    const folders: Record<string, number> = {}
    for (const s of sessions) {
      if (s.archived) continue
      const key = s.sshHost ? `ssh:${s.sshHost}:${s.cwd || '~'}` : s.cwd
      folders[key] = (folders[key] ?? 0) + 1
    }
    return json({ sessions, folders, more: false })
  }
  const metaMatch = /^\/api\/sessions\/([^/]+)\/meta$/.exec(p)
  if (metaMatch && method === 'PATCH') {
    const id = decodeURIComponent(metaMatch[1]!)
    const found = SESSIONS.find(s => s.id === id)
    if (found) {
      if (typeof body.title === 'string') found.title = body.title
      if (typeof body.pinned === 'boolean') found.pinnedAt = body.pinned ? Date.now() : undefined
      if (typeof body.unread === 'boolean') found.unread = body.unread
      if (typeof body.archived === 'boolean') found.archived = body.archived
      if (typeof body.project_id === 'string' || body.project_id === null) found.projectId = body.project_id ?? undefined
    }
    return json({ ok: true })
  }
  const sessMatch = /^\/api\/sessions\/([^/]+)$/.exec(p)
  if (sessMatch && method === 'DELETE') {
    const id = decodeURIComponent(sessMatch[1]!)
    RUNNING_SESSIONS.delete(id)
    const owner = PROJECTS.find(pr => pr.coordinator_session_id === id)
    if (owner) {
      owner.running = false
      owner.running_tasks = 0
    }
    if (url.searchParams.get('transcript') === '1') {
      const idx = SESSIONS.findIndex(s => s.id === id)
      if (idx >= 0) SESSIONS.splice(idx, 1)
    }
    return new Response(null, { status: 204 })
  }
  if (p === '/api/sessions' && method === 'POST') {
    if (typeof body.resume === 'string' && body.resume.trim()) {
      const resumeId = body.resume.trim()
      const existing = SESSIONS.find(s => s.id === resumeId)
      const owner = PROJECTS.find(pr => pr.coordinator_session_id === resumeId)
      if (existing) {
        RUNNING_SESSIONS.add(resumeId)
        existing.lastModified = Date.now()
        return json({
          session_id: resumeId,
          work_dir: existing.cwd,
          ...(existing.sshHost ? { ssh_host: existing.sshHost } : {}),
        })
      }
      if (owner) {
        owner.running = true
        return json({ session_id: resumeId, work_dir: owner.cwd })
      }
    }
    const id = uid('demo')
    const isTemp = body.temporary === true
    const sshHost = typeof body.ssh_host === 'string' ? body.ssh_host : undefined
    const rawCwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd : sshHost ? '~' : WORK_DIR
    const cwd = isTemp ? `${TEMP_ROOT}/chat-${id.slice(-4)}` : sshHost ? rawCwd : expandDemoCwd(rawCwd)
    SESSIONS.unshift({ id, title: zh ? '新对话' : 'New conversation', cwd, sshHost, lastModified: Date.now() })
    RUNNING_SESSIONS.add(id)
    return json({ session_id: id, work_dir: cwd, ...(sshHost ? { ssh_host: sshHost } : {}) })
  }
  if (p === '/api/sessions') {
    const list = [
      ...SESSIONS.filter(s => RUNNING_SESSIONS.has(s.id)).map(s => ({ id: s.id, attached: false, work_dir: s.cwd })),
      ...PROJECTS.filter(pr => pr.running && pr.coordinator_session_id).map(pr => ({
        id: pr.coordinator_session_id,
        attached: false,
        work_dir: pr.cwd,
      })),
    ]
    return json(list)
  }
  if (p === '/api/usage') {
    return json({ subscription_type: provider === 'anthropic' ? 'max' : 'pro', rate_limits: { five_hour: { utilization: 0.18 }, seven_day: { utilization: 0.41 } } })
  }
  // Schedules CRUD
  if (p === '/api/schedules' && method === 'GET') {
    return json({
      schedules: SCHEDULES,
      targets: [
        { cwd: WORK_DIR, projectName: 'API Gateway Refactor' },
        { cwd: '/home/demo/projects/utils' },
      ],
    })
  }
  if (p === '/api/schedules' && method === 'POST') {
    const cron = String(body.cron ?? '0 9 * * 1-5').trim()
    const prompt = String(body.prompt ?? '').trim()
    const cwd = expandDemoCwd(String(body.cwd ?? WORK_DIR)) || WORK_DIR
    const item: DemoSchedule = {
      id: uid('sched'),
      cron,
      human: humanizeDemoCron(cron),
      prompt,
      recurring: body.recurring !== false,
      createdAt: Date.now(),
      cwd,
      projectName: PROJECTS.find(pr => pr.cwd === cwd)?.name,
      nextRunAt: Date.now() + 3600_000,
      lastFiredAt: null,
    }
    SCHEDULES.unshift(item)
    return json(item, 201)
  }
  const schedMatch = /^\/api\/schedules\/([^/]+)$/.exec(p)
  if (schedMatch && method === 'PATCH') {
    const id = decodeURIComponent(schedMatch[1]!)
    const found = SCHEDULES.find(s => s.id === id)
    if (!found) return json({ error: 'Schedule not found' }, 404)
    if (typeof body.cron === 'string') {
      found.cron = body.cron.trim()
      found.human = humanizeDemoCron(found.cron)
    }
    if (typeof body.prompt === 'string') found.prompt = body.prompt.trim()
    if (typeof body.recurring === 'boolean') found.recurring = body.recurring
    return json(found)
  }
  if (schedMatch && method === 'DELETE') {
    const id = decodeURIComponent(schedMatch[1]!)
    const idx = SCHEDULES.findIndex(s => s.id === id)
    if (idx >= 0) SCHEDULES.splice(idx, 1)
    return new Response(null, { status: 204 })
  }
  // Projects (Coordinator mode)
  if (p === '/api/projects' && method === 'GET') {
    const includeArchived = url.searchParams.get('archived') === '1'
    return json(includeArchived ? PROJECTS : PROJECTS.filter(pr => pr.archived_at === null))
  }
  if (p === '/api/projects' && method === 'POST') {
    const id = uid('proj')
    const cwd = expandDemoCwd(String(body.cwd || WORK_DIR)) || WORK_DIR
    const createdProj: DemoProject = {
      id,
      name: String(body.name || 'New Project'),
      cwd,
      instructions: String(body.instructions || ''),
      coordinator_session_id: null,
      coordinator_model: null,
      coordinator_context_window: null,
      worker_model: typeof body.worker_model === 'string' ? body.worker_model : null,
      worker_effort: typeof body.worker_effort === 'string' ? body.worker_effort : null,
      permission_mode: 'default',
      created_at: Date.now(),
      updated_at: Date.now(),
      archived_at: null,
      running: false,
      task_count: 0,
      running_tasks: 0,
      needs_you: 0,
    }
    PROJECTS.unshift(createdProj)
    return json(createdProj, 201)
  }
  const projCoord = /^\/api\/projects\/([^/]+)\/(?:coordinator|open)$/.exec(p)
  if (projCoord && method === 'POST') {
    const pr = PROJECTS.find(x => x.id === decodeURIComponent(projCoord[1]!))
    if (pr) {
      const fresh = !pr.coordinator_session_id
      pr.coordinator_session_id ??= `demo-coord-${pr.id}`
      pr.running = true
      return json({
        session_id: pr.coordinator_session_id,
        work_dir: pr.cwd,
        fresh,
      })
    }
    return json({
      session_id: 'demo-coord-gateway',
      work_dir: WORK_DIR,
      fresh: false,
    })
  }
  const projUnarchive = /^\/api\/projects\/([^/]+)\/unarchive$/.exec(p)
  if (projUnarchive && method === 'POST') {
    const pr = PROJECTS.find(x => x.id === decodeURIComponent(projUnarchive[1]!))
    if (pr) {
      pr.archived_at = null
      return json(pr)
    }
  }
  const projTasks = /^\/api\/projects\/([^/]+)\/tasks$/.exec(p)
  if (projTasks && method === 'GET') {
    const pid = decodeURIComponent(projTasks[1]!)
    if (pid !== 'proj-gateway') return json([])
    const pr = PROJECTS.find(x => x.id === pid)
    const liveTask = !!pr?.running
    return json([
      {
        id: 'task-1',
        session_id: 'demo-coord-gateway',
        agent_id: 'agent-upload-audit',
        tool_use_id: 'tu-1',
        title: zh ? '审查 Worker 流式上传处理' : 'Audit Worker chunked upload handler',
        brief: 'Inspect src/web/webServer.ts upload stream and verify 411 handling',
        subagent_type: 'general-purpose',
        model: 'claude-sonnet-5-5',
        effort: 'medium',
        worktree: null,
        state: 'review',
        stop_reason: null,
        error: null,
        summary: zh ? '已核对 readBoundedUploadBody 与 sidecar Content-Length 剥离逻辑，全部单测通过。' : 'Verified readBoundedUploadBody and sidecar Content-Length stripping; all tests pass.',
        tokens: 4200,
        tool_uses: 6,
        duration_ms: 18_400,
        last_tool: 'Read',
        approval_id: null,
        created_at: now - 900_000,
        started_at: now - 900_000,
        finished_at: now - 881_600,
        reviewed_at: null,
      },
      {
        id: 'task-2',
        session_id: 'demo-coord-gateway',
        agent_id: 'agent-ssh-verify',
        tool_use_id: 'tu-2',
        title: zh ? '验证 Desktop SSH 隧道回退' : 'Verify Desktop SSH stdio tunnel fallback',
        brief: 'Run interactive SSH e2e suite against real sshd',
        subagent_type: 'general-purpose',
        model: 'claude-sonnet-5-5',
        effort: 'high',
        worktree: null,
        state: liveTask ? 'running' : 'stopped',
        stop_reason: liveTask ? null : 'exited',
        error: null,
        summary: null,
        tokens: 1850,
        tool_uses: 3,
        duration_ms: 9_200,
        last_tool: 'Bash',
        approval_id: null,
        created_at: now - 10_000,
        started_at: now - 10_000,
        finished_at: liveTask ? null : now - 2_000,
        reviewed_at: null,
      },
    ])
  }
  const projItem = /^\/api\/projects\/([^/]+)$/.exec(p)
  if (projItem && method === 'PATCH') {
    const pr = PROJECTS.find(x => x.id === decodeURIComponent(projItem[1]!))
    if (pr) {
      if (typeof body.name === 'string') pr.name = body.name
      if (typeof body.instructions === 'string') pr.instructions = body.instructions
      if (typeof body.permission_mode === 'string') pr.permission_mode = body.permission_mode
      if (body.archived === true) pr.archived_at = Date.now()
      if (body.archived === false) pr.archived_at = null
      return json(pr)
    }
  }
  if (projItem && method === 'DELETE') {
    const id = decodeURIComponent(projItem[1]!)
    const idx = PROJECTS.findIndex(x => x.id === id)
    if (idx >= 0) {
      if (url.searchParams.get('purge') === '1') PROJECTS.splice(idx, 1)
      else PROJECTS[idx]!.archived_at = Date.now()
    }
    return new Response(null, { status: 204 })
  }
  if (p === '/api/session-profiles' && method === 'GET') return json(DEMO_PROFILES)
  if (p === '/api/session-profiles' && method === 'POST') {
    const profile: DemoProfile = {
      id: uid('prof'),
      name: String(body.name ?? '').trim() || (zh ? '新配置方案' : 'New profile'),
      config: (body.config as DemoSessionConfig) ?? {},
      created_at: Date.now(),
      updated_at: Date.now(),
    }
    DEMO_PROFILES.unshift(profile)
    return json(profile, 201)
  }
  const profMatch = /^\/api\/session-profiles\/([^/]+)$/.exec(p)
  if (profMatch && method === 'PATCH') {
    const id = decodeURIComponent(profMatch[1]!)
    const found = DEMO_PROFILES.find(item => item.id === id)
    if (!found) return json({ error: 'Profile not found' }, 404)
    if (typeof body.name === 'string' && body.name.trim()) found.name = body.name.trim()
    if (body.config && typeof body.config === 'object') found.config = body.config as DemoSessionConfig
    found.updated_at = Date.now()
    return json(found)
  }
  if (profMatch && method === 'DELETE') {
    const id = decodeURIComponent(profMatch[1]!)
    const idx = DEMO_PROFILES.findIndex(item => item.id === id)
    if (idx >= 0) DEMO_PROFILES.splice(idx, 1)
    for (const [sid, cfg] of DEMO_SESSION_CONFIGS.entries()) {
      if (cfg.profile_id === id) DEMO_SESSION_CONFIGS.set(sid, { ...cfg, profile_id: null })
    }
    return new Response(null, { status: 204 })
  }
  const sessCfgMatch = /^\/api\/sessions\/([^/]+)\/config$/.exec(p)
  if (sessCfgMatch && method === 'GET') {
    return json(demoSessionConfigState(decodeURIComponent(sessCfgMatch[1]!)))
  }
  if (sessCfgMatch && method === 'PUT') {
    const id = decodeURIComponent(sessCfgMatch[1]!)
    DEMO_SESSION_CONFIGS.set(id, {
      profile_id: typeof body.profile_id === 'string' ? body.profile_id : null,
      overrides: (body.overrides as DemoSessionConfig) ?? {},
    })
    return json(demoSessionConfigState(id, RUNNING_SESSIONS.has(id) ? 'hot_reloaded' : 'saved'))
  }
  if (p === '/api/peers') return json({ peers: [{ name: 'docs-writer', ref: 'docs-writer', session_id: 'demo-peer-1', pid: 4242, kind: 'interactive', status: 'idle', address: 'uds:/tmp/claude-demo/docs-writer.sock' }] })
  if (p === '/api/prompt-history') return json({ prompts: [] })
  if (/^\/api\/(files\/[^/]+\/list|folder-files)$/.test(p)) {
    const q = (url.searchParams.get('q') ?? '').toLowerCase()
    return json({ files: ['src/web/webServer.ts', 'src/web/schedules.ts', 'web/src/components/Sidebar.tsx', 'web/src/styles.css', 'README.md'].filter(f => f.toLowerCase().includes(q)) })
  }
  if (/^\/api\/(?:projects|sessions)\/[^/]+\/tree$/.test(p) || /^\/api\/workspace-files/.test(p)) {
    const dir = url.searchParams.get('dir') ?? ''
    return json({
      root: WORK_DIR,
      dir,
      entries: [
        { name: 'src', path: `${WORK_DIR}/src`, kind: 'dir' },
        { name: 'web', path: `${WORK_DIR}/web`, kind: 'dir' },
        { name: 'README.md', path: `${WORK_DIR}/README.md`, kind: 'file', size: 12400 },
        { name: 'CHANGELOG.md', path: `${WORK_DIR}/CHANGELOG.md`, kind: 'file', size: 66848 },
      ],
    })
  }
  const snippet = /^\/api\/history\/([^/]+)\/snippet$/.exec(p)
  if (snippet) {
    const id = decodeURIComponent(snippet[1]!)
    const map: Record<string, string> = {
      'demo-past-1': zh
        ? '已支持无 Content-Length 的流式分块上传并补齐全部单测与 Electron E2E 验证。'
        : 'Added chunked upload support without Content-Length and verified unit + Electron E2E suites.',
      'demo-past-2': zh
        ? '已修复 206 Partial Content 分段拖动回放，并支持对话内任意位置 @ 文件跳转。'
        : 'Fixed HTTP 206 Partial Content video seeking and mid-line @file inline jump chips.',
      'demo-ssh-1': zh
        ? '已验证 ControlMaster -R Unix Socket 到 CLAUDE_CODE_SSH_STDIO_PROXY=1 的两级回退。'
        : 'Verified two-tier fallback from ControlMaster -R Unix Socket to CLAUDE_CODE_SSH_STDIO_PROXY=1.',
      'demo-local-2': zh
        ? '已排查网关令牌桶限流阈值并补充压测基线脚本。'
        : 'Audited gateway token-bucket rate limits and updated load-test baselines.',
    }
    return json({ snippet: map[id] ?? (zh ? '点击继续查看完整对话记录与工作区上下文。' : 'Open to inspect the full conversation transcript and workspace context.') })
  }
  const history = /^\/api\/history\/([^/]+)\/messages$/.exec(p)
  if (history) {
    const id = decodeURIComponent(history[1]!)
    const past = SESSIONS.find(s => s.id === id)
    const proj = PROJECTS.find(pr => pr.coordinator_session_id === id)
    const title = past?.title ?? proj?.name ?? (zh ? '演示会话' : 'Demo session')
    const messages = pastTranscript(title)
    return json({ messages, start: 0, total: messages.length, cwd: past?.cwd ?? proj?.cwd ?? WORK_DIR, ssh_host: past?.sshHost, sshHost: past?.sshHost, title })
  }
  if (p.startsWith('/api/history/')) return json({ messages: [] })
  if (p === '/api/ext/config') {
    const scope = normalizeDemoScope(url.searchParams.get('scope') ?? body.scope)
    if (method === 'GET') return json(demoConfigEnvelope(scope))
    if (method === 'PUT') {
      const entries: DemoConfigEntry[] = Array.isArray(body.entries)
        ? (body.entries as DemoConfigEntry[])
        : typeof body.key === 'string'
          ? [{ key: body.key, value: body.value as DemoConfigValue | undefined, unset: body.unset === true }]
          : []
      const applied = applyDemoConfigBatch(scope, entries)
      broadcastDemoConfigChanged()
      return json({
        ...demoConfigEnvelope(scope),
        applied,
        ...(applied[0] ? { value: applied[0].value } : {}),
      })
    }
  }
  if (p.startsWith('/api/ext/')) return json(extAnswer(p.slice('/api/ext/'.length)))
  if (method !== 'GET') return json({ ok: true })
  console.info('[demo] no mock for', method, p)
  return json({})
}

function extAnswer(path: string): unknown {
  if (path === 'skills')
    return [
      { name: 'release-notes', display: 'release-notes', group: 'project', where: '.claude/skills', description: 'Draft release notes from merged PRs', on: true, toggleable: true },
      { name: 'dataviz', display: 'dataviz', group: 'builtin', where: 'built-in', description: 'Charts that read well in light and dark', on: true, toggleable: true },
      { name: 'security-review', display: 'security-review', group: 'plugin', where: 'plugin:security', description: 'Audit diffs for injection, auth, and path traversal risks', on: true, toggleable: true },
    ]
  if (path.startsWith('skills/')) return { content: '# release-notes\n\nDraft release notes from merged PRs.' }
  if (path === 'memory')
    return {
      files: [
        { id: 'mem-1', kind: 'project', title: 'CLAUDE.md', where: `${WORK_DIR}/CLAUDE.md`, modified: now - 7200_000, body: '# Project Conventions\n\n- Run `bun test` and `tsc --noEmit` before opening a PR.\n- Keep Web bundle under 6.00 MiB.\n' },
        { id: 'mem-2', kind: 'user', title: 'workbench-preferences.md', where: '/home/demo/.claude/memory/workbench-preferences.md', modified: now - 3600_000, body: '# UI Preferences\n\n- Prefer Clay floating sheets with collapsible Projects rail.\n- Separate Coordinator projects (grid icon) from local folder & SSH host chats.\n' },
      ],
      autoMemory: true,
      sqlite: true,
    }
  if (path.startsWith('memory/search')) return { memory: [], sessions: [] }
  if (path === 'hooks')
    return {
      disabled: false,
      hooks: [
        { event: 'PreToolUse', matcher: 'Bash', command: 'scripts/guard-rm.sh', source: 'project', label: '.claude/settings.json' },
        { event: 'PostToolUse', matcher: 'Edit|Write', command: 'bunx biome check --write', source: 'project', label: '.claude/settings.json' },
      ],
    }
  if (path === 'plugins')
    return {
      installed: [
        {
          id: 'blast-radius@Esonhugh-Marketplace',
          name: 'blast-radius',
          marketplace: 'Esonhugh-Marketplace',
          version: '1.2.0',
          description: 'Lists what rm -r would delete and asks before it runs',
          on: true,
          parts: { mods: 1 },
          scope: 'user',
          removable: true,
          configurable: true,
          errors: [],
        },
        {
          id: 'token-meter@Esonhugh-Marketplace',
          name: 'token-meter',
          marketplace: 'Esonhugh-Marketplace',
          version: '0.9.4',
          description: 'Context and cost breakdown in the status line',
          on: true,
          parts: { mods: 1 },
          scope: 'user',
          removable: true,
          configurable: true,
          errors: [],
        },
      ],
      builtin: [
        { id: 'cc-plugin-plugin-authoring@builtin', name: 'cc-plugin-plugin-authoring', description: 'Plugin authoring helpers and typed function hook reference', on: true, parts: { skills: 2 }, configurable: false },
        { id: 'cc-plugin-agents-md@builtin', name: 'cc-plugin-agents-md', description: 'Loads AGENTS.md beside CLAUDE.md as project instructions', on: true, parts: { mods: 1 }, configurable: true },
      ],
      discover: [
        { id: 'github-ops@Esonhugh-Marketplace', name: 'github-ops', marketplace: 'Esonhugh-Marketplace', description: 'PR triage, release automation, and CI log inspector', installed: false, channel: false },
      ],
      marketplaces: [{ name: 'Esonhugh-Marketplace', url: 'https://github.com/Esonhugh/claude-plugins', official: true }],
      errors: [],
      notes: [],
      localSources: true,
    }
  if (path === 'channels')
    return [
      { name: 'telegram', displayName: 'Telegram', plugin: 'telegram@claude-plugins-official', server: 'plugin:telegram:telegram', pluginEnabled: true, def: true },
      { name: 'fakechat', displayName: 'Fakechat', plugin: 'fakechat@claude-plugins-official', server: 'plugin:fakechat:fakechat', pluginEnabled: true, def: false },
    ]
  if (path === 'mods')
    return [
      { id: 'blast-radius', plugin: 'blast-radius', on: true, description: 'Lists what rm -r would delete and asks before it runs', file: 'mods/blast-radius.ts', editable: true, events: ['PreToolUse'], surfaces: ['toast', 'dialog'] },
      { id: 'token-meter', plugin: 'token-meter', on: true, description: 'Context and cost in the status line', file: 'mods/token-meter.ts', editable: true, events: ['Stop'], surfaces: ['status'] },
    ]
  if (path === 'stats')
    return { days: [], tokens: [], streaks: { current: 5, longest: 14 }, longestSessionMs: 42 * 60_000, hours: Array(24).fill(0), totalSessions: 28, codex: null }
  return {}
}

function pastTranscript(title: string): unknown[] {
  const u = uid('u')
  const a = uid('a')
  return [
    { type: 'user', uuid: u, isReplay: true, timestamp: new Date(now - 3600_000).toISOString(), message: { role: 'user', content: title } },
    {
      type: 'assistant',
      uuid: uid('p'),
      message: {
        id: a,
        role: 'assistant',
        model: MODELS[provider].model,
        content: [
          {
            type: 'text',
            text: zh
              ? '已检查 `src/web/webServer.ts` 与 `web/src/components/Sidebar.tsx`，并确认所有单测与 Electron Desktop 交互式 E2E 通过。\n\n你可以在左侧切换 **定时任务（Schedule）**、**自定义（Customization）** 或 **Coordinator 项目**，也可以直接输入新消息体验实时流式对话。'
              : 'Reviewed `src/web/webServer.ts` and `web/src/components/Sidebar.tsx`; all unit tests and Electron Desktop interactive E2E checks pass.\n\nTry switching to **Schedule**, **Customization**, or a **Coordinator Project** in the sidebar, or type any prompt below to run an interactive streaming turn.',
          },
        ],
      },
    },
  ]
}

const realFetch = window.fetch.bind(window)
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href)
  if (!url.pathname.includes('/api/')) return realFetch(input, init)
  let body: Json = {}
  try {
    body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Json) : {}
  } catch {}
  await new Promise(r => setTimeout(r, 60))
  return route((init?.method ?? 'GET').toUpperCase(), url, body)
}) as typeof fetch

// ---------- session socket ----------

type Listener = (event: Event) => void

class DemoSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readyState = 0
  readonly url: string
  private sessionId: string
  private pending = new Map<string, (response: Json) => void>()
  private timers: number[] = []
  onopen: Listener | null = null
  onmessage: Listener | null = null
  onclose: Listener | null = null
  onerror: Listener | null = null

  constructor(url: string | URL) {
    super()
    this.url = String(url)
    this.sessionId = decodeURIComponent(/\/sessions\/([^/]+)\/ws/.exec(this.url)?.[1] ?? 'demo')
    setTimeout(() => {
      this.readyState = 1
      OPEN_SOCKETS.add(this)
      this.fire(new Event('open'))
      this.emit(this.init())
    }, 80)
  }

  private sessionModel = MODELS[provider].model
  private sessionEffort = 'medium'
  private autoCompactWindow: number | null = null

  notifyConfigChanged() {
    this.emit({ type: 'system', subtype: 'config_changed' })
  }

  private fire(event: Event) {
    this.dispatchEvent(event)
    const handler = (this as unknown as Record<string, Listener | null>)[`on${event.type}`]
    handler?.call(this, event)
  }

  private emit(msg: Json) {
    if (this.readyState !== 1) return
    this.fire(new MessageEvent('message', { data: JSON.stringify(msg) + '\n' }))
  }

  private later(ms: number, fn: () => void) {
    this.timers.push(window.setTimeout(fn, ms))
  }

  private init(): Json {
    return {
      type: 'system',
      subtype: 'init',
      session_id: this.sessionId,
      cwd: WORK_DIR,
      model: this.sessionModel,
      permissionMode: 'default',
      claude_code_version: VERSION,
      apiKeySource: 'none',
      tools: ['Read', 'Edit', 'Write', 'Bash', 'Grep', 'Glob', 'Agent', 'Tmux', 'Monitor'],
      mcp_servers: [
        { name: 'github', status: 'connected' },
        { name: 'postgres', status: 'connected' },
        { name: 'playwright', status: 'connected' },
      ],
      skills: ['release-notes'],
      plugins: [],
      slash_commands: ['compact', 'context', 'goal', 'model', 'usage'],
    }
  }

  send(data: string) {
    for (const line of String(data).split('\n')) {
      if (!line.trim()) continue
      let msg: Json
      try {
        msg = JSON.parse(line) as Json
      } catch {
        continue
      }
      queueMicrotask(() => {
        if (this.readyState === 1) this.receive(msg)
      })
    }
  }

  close() {
    OPEN_SOCKETS.delete(this)
    this.timers.forEach(clearTimeout)
    this.readyState = 3
    this.fire(new CloseEvent('close', { code: 1000 }))
  }

  private receive(msg: Json) {
    if (msg.type === 'user') return this.turn(msg)
    if (msg.type === 'control_response') {
      const response = (msg.response ?? {}) as Json
      const settle = this.pending.get(String(response.request_id))
      if (settle) {
        this.pending.delete(String(response.request_id))
        settle(response)
      }
      return
    }
    if (msg.type === 'control_request') return this.control(msg)
  }

  private control(msg: Json) {
    const request = (msg.request ?? {}) as Json
    const id = String(msg.request_id)
    const ok = (response: Json = {}) => this.emit({ type: 'control_response', response: { subtype: 'success', request_id: id, response } })
    switch (request.subtype) {
      case 'initialize':
        return ok({
          models: MODELS[provider].models,
          commands: [
            { name: 'goal', description: 'Keep working until a condition holds', argumentHint: '<condition>' },
            { name: 'context', description: 'Show context usage', argumentHint: '' },
            { name: 'compact', description: 'Summarize the conversation to free context', argumentHint: '' },
            { name: 'usage', description: 'Show usage and cost', argumentHint: '' },
          ],
          claude_code_version: VERSION,
          account: { email: 'demo@example.com', subscriptionType: provider === 'anthropic' ? 'max' : 'pro', apiProvider: provider === 'anthropic' ? 'firstParty' : 'openai' },
        })
      case 'get_settings':
        return ok({ effective: {}, applied: { model: this.sessionModel, effort: this.sessionEffort, autoCompactWindow: this.autoCompactWindow } })
      case 'set_model':
        if (typeof request.model === 'string' && request.model.trim()) {
          this.sessionModel = request.model === 'default' ? MODELS[provider].model : request.model
        }
        return ok({ model: this.sessionModel })
      case 'apply_flag_settings': {
        const settings = (request.settings ?? {}) as Json
        if (typeof settings.effortLevel === 'string') this.sessionEffort = settings.effortLevel
        else if (settings.effortLevel === null) this.sessionEffort = 'medium'
        if ('autoCompactWindow' in settings) {
          this.autoCompactWindow =
            settings.autoCompactWindow === 'auto' || settings.autoCompactWindow === null
              ? null
              : Number.isFinite(Number(settings.autoCompactWindow))
                ? Number(settings.autoCompactWindow)
                : null
        }
        return ok({})
      }
      case 'list_config': {
        const scope = normalizeDemoScope(request.scope)
        return ok({ rows: listDemoConfigRows(scope), scope })
      }
      case 'set_config': {
        const scope = normalizeDemoScope(request.scope)
        const entries: DemoConfigEntry[] = Array.isArray(request.entries)
          ? (request.entries as DemoConfigEntry[])
          : typeof request.key === 'string'
            ? [{ key: request.key, value: request.value as DemoConfigValue | undefined, unset: request.unset === true }]
            : []
        const applied = applyDemoConfigBatch(scope, entries)
        broadcastDemoConfigChanged()
        return ok({
          rows: listDemoConfigRows(scope),
          scope,
          applied,
          ...(applied[0] ? { value: applied[0].value } : {}),
        })
      }
      case 'sync_config':
        return ok({})
      case 'mcp_status':
        return ok({
          mcpServers: [
            {
              name: 'github',
              status: 'connected',
              tools: [
                {
                  name: 'pr_dashboard',
                  annotations: { readOnly: true },
                  _meta: { ui: { resourceUri: 'ui://github/pr-dashboard', visibility: ['model', 'app'] } },
                },
              ],
            },
            {
              name: 'postgres',
              status: 'connected',
              tools: [{ name: 'query', annotations: { readOnly: true } }],
            },
            {
              name: 'playwright',
              status: 'connected',
              tools: [{ name: 'navigate', annotations: { readOnly: false } }],
            },
          ],
        })
      case 'mcp_read_resource':
        return ok({
          contents: [
            {
              uri: String(request.uri ?? 'ui://github/pr-dashboard'),
              mimeType: 'text/html;profile=mcp-app',
              text: '<!doctype html><html><body style="font-family:system-ui;padding:12px;margin:0"><h3 style="margin:0 0 8px">GitHub PR Dashboard (Demo)</h3><p style="margin:0;color:#666;font-size:13px">Sandboxed MCP App running in the right sidebar.</p></body></html>',
            },
          ],
        })
      case 'mcp_call':
        return ok({ content: [{ type: 'text', text: 'Demo MCP tool executed.' }] })
      case 'get_context_usage': {
        const msgTokens = 78_500 + this.turns * 16_400
        const fixedTokens = 21_400
        const max = this.autoCompactWindow ?? (provider === 'anthropic' ? 400_000 : 272_000)
        const total = Math.min(max - 10_000, fixedTokens + msgTokens)
        const threshold = Math.max(20_000, max - 33_000)
        return ok({
          model: this.sessionModel,
          totalTokens: total,
          maxTokens: max,
          percentage: Math.round((total / max) * 100),
          isAutoCompactEnabled: true,
          autoCompactThreshold: threshold,
          categories: [
            { id: 'system_prompt', name: 'System prompt', tokens: 2700, kind: 'used' },
            { id: 'system_tools', name: 'System tools', tokens: 8100, kind: 'used' },
            { id: 'mcp_tools', name: 'MCP tools', tokens: 4200, kind: 'used' },
            { id: 'memory_files', name: 'Memory files', tokens: 950, kind: 'used' },
            { id: 'skills', name: 'Skills', tokens: 3650, kind: 'used' },
            { id: 'custom_agents', name: 'Custom agents', tokens: 1800, kind: 'used' },
            { id: 'messages', name: 'Messages', tokens: msgTokens, kind: 'used' },
            { id: 'free_space', name: 'Free space', tokens: Math.max(0, threshold - total), kind: 'free' },
            { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: max - threshold, kind: 'buffer' },
          ],
          systemPromptSections: [
            { name: 'Core instructions', tokens: 1650 },
            { name: 'Environment & safety', tokens: 1050 },
          ],
          systemTools: [
            { name: 'Bash', tokens: 2450 },
            { name: 'Agent', tokens: 2120 },
            { name: 'Read', tokens: 1240 },
            { name: 'Edit', tokens: 1190 },
            { name: 'Grep', tokens: 1100 },
          ],
          mcpTools: [
            { name: 'mcp__github__get_pull_request', serverName: 'github', tokens: 1620, isLoaded: true },
            { name: 'mcp__github__list_issues', serverName: 'github', tokens: 1380, isLoaded: true },
            { name: 'mcp__postgres__query', serverName: 'postgres', tokens: 1200, isLoaded: false },
          ],
          memoryFiles: [
            { path: 'CLAUDE.md', type: 'Project', tokens: 620 },
            { path: '~/.claude/CLAUDE.md', type: 'User', tokens: 330 },
          ],
          agents: [
            { agentType: 'Explore', source: 'built-in', tokens: 920 },
            { agentType: 'Plan', source: 'built-in', tokens: 880 },
          ],
          skills: {
            totalSkills: 16,
            includedSkills: 10,
            tokens: 3650,
            skillFrontmatter: [
              { name: 'code-review', source: 'built-in', tokens: 980 },
              { name: 'dataviz', source: 'built-in', tokens: 910 },
              { name: 'security-review', source: 'plugin', tokens: 880 },
              { name: 'simplify', source: 'built-in', tokens: 880 },
            ],
          },
          messageBreakdown: {
            userMessageTokens: Math.round(msgTokens * 0.09),
            assistantMessageTokens: Math.round(msgTokens * 0.31),
            toolCallTokens: Math.round(msgTokens * 0.17),
            toolResultTokens: Math.round(msgTokens * 0.38),
            attachmentTokens: Math.round(msgTokens * 0.05),
            unattributedTokens: 0,
            toolCallsByType: [
              { name: 'Read', callTokens: 2100, resultTokens: Math.round(msgTokens * 0.22) },
              { name: 'Bash', callTokens: 3400, resultTokens: Math.round(msgTokens * 0.11) },
              { name: 'Grep', callTokens: 1200, resultTokens: Math.round(msgTokens * 0.05) },
            ],
            attachmentsByType: [{ name: 'system-reminder', tokens: Math.round(msgTokens * 0.05) }],
          },
          apiUsage: {
            input_tokens: Math.round(total * 0.19),
            output_tokens: 4850 + this.turns * 1640,
            cache_creation_input_tokens: 6200,
            cache_read_input_tokens: Math.round(total * 0.78),
          },
        })
      }
      case 'get_usage':
        return ok({ session: { total_cost_usd: this.turns * 0.07, model_usage: {} }, subscription_type: 'max' })
      case 'rewind_points':
        return ok({ uuids: [] })
      case 'interrupt':
        this.epoch += 1
        this.timers.forEach(clearTimeout)
        this.timers = []
        ok()
        return this.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming', errors: [] })
      default:
        return ok()
    }
  }

  private turns = 0
  // Bumped by interrupt and close so a running script stops at its next step.
  private epoch = 0

  private wait(ms: number): Promise<void> {
    const epoch = this.epoch
    return new Promise((resolve, reject) =>
      this.later(ms, () => (epoch === this.epoch && this.readyState === 1 ? resolve() : reject(new Error('stopped')))),
    )
  }

  // One model call, streamed the way the CLI streams it: text and thinking arrive in chunks, tool input in one piece.
  private async say(blocks: Json[]) {
    const id = uid('msg')
    const model = MODELS[provider].model
    const stream = (event: Json) => this.emit({ type: 'stream_event', session_id: this.sessionId, event })
    stream({ type: 'message_start', message: { id, role: 'assistant', model, content: [] } })
    for (const [index, block] of blocks.entries()) {
      if (block.type === 'text' || block.type === 'thinking') {
        const key = block.type as 'text' | 'thinking'
        stream({ type: 'content_block_start', index, content_block: { type: key, [key]: '' } })
        const full = String(block[key])
        for (let i = 0; i < full.length; ) {
          const n = 3 + Math.floor(Math.random() * 6)
          stream({ type: 'content_block_delta', index, delta: key === 'text' ? { type: 'text_delta', text: full.slice(i, i + n) } : { type: 'thinking_delta', thinking: full.slice(i, i + n) } })
          i += n
          await this.wait(key === 'text' ? 22 : 12)
        }
      } else {
        stream({ type: 'content_block_start', index, content_block: { ...block, input: {} } })
        await this.wait(150)
        stream({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
      }
      stream({ type: 'content_block_stop', index })
      await this.wait(120)
    }
    this.emit({ type: 'assistant', uuid: uid('p'), session_id: this.sessionId, message: { id, role: 'assistant', model, content: blocks } })
  }

  private toolResult(toolUseId: string, text: string, extra: Json = {}, isError = false) {
    this.emit({
      type: 'user',
      uuid: uid('r'),
      session_id: this.sessionId,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, ...(isError && { is_error: true }) }] },
      ...extra,
    })
  }

  private system(subtype: string, fields: Json) {
    this.emit({ type: 'system', subtype, uuid: uid('s'), session_id: this.sessionId, ...fields })
  }

  // Asks the page for permission like the CLI does; resolves true when allowed.
  private ask(toolUseId: string, toolName: string, input: Json, rule: string): Promise<boolean> {
    return new Promise(resolve => {
      const requestId = uid('perm')
      this.pending.set(requestId, response => resolve(((response.response ?? {}) as Json).behavior !== 'deny'))
      this.emit({
        type: 'control_request',
        request_id: requestId,
        request: { subtype: 'can_use_tool', tool_name: toolName, input, tool_use_id: toolUseId, permission_suggestions: [{ type: 'addRules', rules: [{ toolName, ruleContent: rule }], behavior: 'allow', destination: 'session' }] },
      })
    })
  }

  private turn(msg: Json) {
    this.turns += 1
    const text = contentText((msg.message as Json | undefined)?.content)
    this.emit({ type: 'user', uuid: msg.uuid ?? uid('u'), isReplay: true, session_id: this.sessionId, message: { role: 'user', content: text } })
    const scenario = pickScenario(text, this.turns)
    this.epoch += 1
    SCENARIOS[scenario].run(this, text).then(
      () => this.finish(SCENARIOS[scenario].title()),
      () => {},
    )
  }

  private finish(title: string) {
    this.emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: this.sessionId,
      total_cost_usd: this.turns * 0.07,
      usage: { input_tokens: 1200, output_tokens: 640, cache_read_input_tokens: 15800 * this.turns, cache_creation_input_tokens: 2100 },
      result: '',
    })
    const s = SESSIONS.find(c => c.id === this.sessionId)
    if (s) {
      if (this.turns === 1) s.title = title
      s.lastModified = Date.now()
    }
  }

  // The pieces the scenarios below are written in.
  get api() {
    return {
      wait: (ms: number) => this.wait(ms),
      say: (blocks: Json[]) => this.say(blocks),
      result: (id: string, text: string, extra?: Json, isError?: boolean) => this.toolResult(id, text, extra, isError),
      system: (subtype: string, fields: Json) => this.system(subtype, fields),
      ask: (id: string, tool: string, input: Json, rule: string) => this.ask(id, tool, input, rule),
      // A message that reaches the session from outside: a channel or another session.
      inbound: (text: string) => this.emit({ type: 'user', uuid: uid('u'), isReplay: true, session_id: this.sessionId, message: { role: 'user', content: text } }),
      status: (plugin: string, text: string) => this.system('ui_status', { plugin, text }),
      toast: (plugin: string, text: string) => this.system('ui_toast', { plugin, text, timeout_ms: 6000 }),
    }
  }
}

// ---------- scripted scenarios ----------

const L = (en: string, z: string) => (zh ? z : en)
const tool = (name: string, input: Json) => ({ type: 'tool_use', id: uid('toolu'), name, input })
const patch = (lines: string[], oldStart = 1, type?: string) => ({
  tool_use_result: { ...(type && { type }), filePath: '', structuredPatch: [{ oldStart, oldLines: lines.filter(l => !l.startsWith('+')).length, newStart: oldStart, newLines: lines.filter(l => !l.startsWith('-')).length, lines }] },
})
const editTool = (file: string, oldText: string, newText: string, patchText: string) =>
  provider === 'openai'
    ? tool('apply_patch', { input: `*** Begin Patch\n*** Update File: ${file}\n${patchText}\n*** End Patch` })
    : tool('Edit', { file_path: `${WORK_DIR}/${file}`, old_string: oldText, new_string: newText })
const NEXT = () =>
  L(
    '\n\nSend another message for the next scenario, or start one by name: **fix**, **feature**, **agents**, **/goal**, **channels**, **mods**.',
    '\n\n再送一則訊息會跑下一個情境，也可以直接點名：**fix**、**feature**、**agents**、**/goal**、**channels**、**mods**。',
  )

type Api = DemoSocket['api']
type Scenario = { title: () => string; run: (socket: DemoSocket, text: string) => Promise<void> }
const ORDER = ['fix', 'feature', 'agents', 'goal', 'channels', 'mods'] as const
type ScenarioName = (typeof ORDER)[number]

function pickScenario(text: string, turn: number): ScenarioName {
  const t = text.toLowerCase()
  if (t.startsWith('/goal') || t.includes('goal') || t.includes('目標')) return 'goal'
  if (/agent|team|parallel|subagent|代理|團隊|並行|平行/.test(t)) return 'agents'
  if (/feature|add|build|implement|新增|功能|實作/.test(t)) return 'feature'
  if (/channel|telegram|message|peer|頻道|訊息|消息/.test(t)) return 'channels'
  if (/mod|rm |clean|clear|刪|清/.test(t)) return 'mods'
  if (/fix|bug|修/.test(t)) return 'fix'
  return ORDER[(turn - 1) % ORDER.length]
}

const SCENARIOS: Record<ScenarioName, Scenario> = {
  // Read, edit with a diff, a command behind approval, a summary table.
  fix: {
    title: () => L('Fix the result count in retrieval.py', '修正 retrieval.py 的回傳筆數'),
    run: async socket => {
      const a: Api = socket.api
      const read = tool('Read', { file_path: `${WORK_DIR}/retrieval.py` })
      await a.wait(500)
      await a.say([{ type: 'text', text: L('Search returns too few results. Let me look at the current implementation.', '搜尋回傳的結果太少，先看一下目前的實作。') }, read])
      await a.wait(500)
      a.result(read.id, '1\tfrom index import Index\n2\t\n3\tTOP_K = 10\n4\t\n5\t\n6\tdef search(index: Index, query: str):\n7\t    return index.query(query)[:TOP_K]')
      const edit = editTool('retrieval.py', 'TOP_K = 10', 'TOP_K = 20', '@@\n-TOP_K = 10\n+TOP_K = 20')
      await a.wait(400)
      await a.say([{ type: 'text', text: L('`TOP_K` caps the results at 10 on line 3. Raising it to 20.', '第 3 行的 `TOP_K` 把結果限制在 10 筆，改成 20。') }, edit])
      await a.wait(500)
      a.result(edit.id, L('The file retrieval.py has been updated.', '已更新 retrieval.py。'), patch([' from index import Index', ' ', '-TOP_K = 10', '+TOP_K = 20', ' ', ' ']))
      const input = { command: 'sh run_tests.sh', description: 'Run the test suite' }
      const bash = tool('Bash', input)
      await a.wait(400)
      await a.say([{ type: 'text', text: L('Running the tests.', '跑一下測試。') }, bash])
      if (!(await a.ask(bash.id, 'Bash', input, 'sh run_tests.sh'))) {
        a.result(bash.id, L('The user denied this command.', '使用者拒絕了這個命令。'), {}, true)
        await a.wait(400)
        await a.say([{ type: 'text', text: L('OK, I left the tests alone. The edit to retrieval.py is in place.', '好，不跑測試了。retrieval.py 的修改已完成。') + NEXT() }])
        return
      }
      await a.wait(900)
      a.result(bash.id, '......\n6 passed in 0.41s')
      await a.wait(400)
      await a.say([
        {
          type: 'text',
          text:
            L('Done. All tests pass.\n\n| Item | Before | After |\n| --- | --- | --- |\n| `TOP_K` | 10 | 20 |\n| Tests | — | 6 passed |', '改好了，測試全部通過。\n\n| 項目 | 改動前 | 改動後 |\n| --- | --- | --- |\n| `TOP_K` | 10 | 20 |\n| 測試 | — | 6 passed |') +
            NEXT(),
        },
      ])
    },
  },

  // Thinking, a todo list, search, a new file and an edit, tests, a summary with code.
  feature: {
    title: () => L('Add a --json flag to the search CLI', '幫搜尋 CLI 加上 --json 參數'),
    run: async socket => {
      const a: Api = socket.api
      const todos = (s: string[]) =>
        tool('TodoWrite', {
          todos: [
            { content: L('Find where results are printed', '找出結果輸出的位置'), activeForm: L('Finding the printer', '尋找輸出位置'), status: s[0] },
            { content: L('Add a JSON formatter', '新增 JSON 格式化'), activeForm: L('Adding the formatter', '新增格式化'), status: s[1] },
            { content: L('Wire up --json and test it', '接上 --json 並測試'), activeForm: L('Wiring up --json', '接上 --json'), status: s[2] },
          ],
        })
      await a.wait(400)
      const t1 = todos(['in_progress', 'pending', 'pending'])
      await a.say([
        { type: 'thinking', thinking: L('The CLI prints results as text in cli.py. A --json flag needs a formatter that keeps score and path, plus a test. Plan it as three steps.', 'CLI 在 cli.py 用文字印結果。--json 需要一個保留分數和路徑的格式化函式，再加測試。分三步做。') },
        { type: 'text', text: L('Three steps. Tracking them in the todo list on the right.', '分三步做，進度放在右側的待辦清單。') },
        t1,
      ])
      a.result(t1.id, 'Todos have been modified successfully.')
      const grep = tool('Grep', { pattern: 'print\\(', path: WORK_DIR, output_mode: 'content' })
      await a.wait(300)
      await a.say([grep])
      await a.wait(500)
      a.result(grep.id, 'cli.py:18:        print(f"{hit.score:.2f}  {hit.path}")\nscripts/bench.py:9:    print(elapsed)')
      const write = tool('Write', { file_path: `${WORK_DIR}/format.py`, content: 'import json\n\n\ndef to_json(hits) -> str:\n    return json.dumps([{"path": h.path, "score": round(h.score, 4)} for h in hits], indent=2)\n' })
      const t2 = todos(['completed', 'in_progress', 'pending'])
      await a.wait(300)
      await a.say([{ type: 'text', text: L('Results are printed at cli.py:18. Adding the formatter as its own module.', '結果在 cli.py 第 18 行輸出。格式化放進獨立模組。') }, t2, write])
      a.result(t2.id, 'Todos have been modified successfully.')
      await a.wait(500)
      a.result(
        write.id,
        L('File created successfully at: format.py', '已建立 format.py'),
        patch(['+import json', '+', '+', '+def to_json(hits) -> str:', '+    return json.dumps([{"path": h.path, "score": round(h.score, 4)} for h in hits], indent=2)'], 0, 'create'),
      )
      const edit = editTool(
        'cli.py',
        '        print(f"{hit.score:.2f}  {hit.path}")',
        '    if args.json:\n        print(to_json(hits))\n        return\n    for hit in hits:\n        print(f"{hit.score:.2f}  {hit.path}")',
        '@@\n+    if args.json:\n+        print(to_json(hits))\n+        return',
      )
      const t3 = todos(['completed', 'completed', 'in_progress'])
      await a.wait(300)
      await a.say([t3, edit])
      a.result(t3.id, 'Todos have been modified successfully.')
      await a.wait(500)
      a.result(
        edit.id,
        L('The file cli.py has been updated.', '已更新 cli.py。'),
        patch(['     hits = search(index, args.query)', '+    if args.json:', '+        print(to_json(hits))', '+        return', '     for hit in hits:', '         print(f"{hit.score:.2f}  {hit.path}")'], 15),
      )
      const input = { command: 'python cli.py "vector index" --json | head -8', description: 'Try the new flag' }
      const bash = tool('Bash', input)
      await a.wait(300)
      await a.say([bash])
      if (!(await a.ask(bash.id, 'Bash', input, 'python cli.py:*'))) {
        a.result(bash.id, L('The user denied this command.', '使用者拒絕了這個命令。'), {}, true)
        await a.wait(300)
        await a.say([{ type: 'text', text: L('Skipped the run. The flag is wired up in cli.py and format.py.', '沒有執行。--json 已經接在 cli.py 和 format.py。') + NEXT() }])
        return
      }
      await a.wait(800)
      a.result(bash.id, '[\n  {\n    "path": "docs/index.md",\n    "score": 0.9132\n  },\n  {\n    "path": "src/vector.py",')
      const t4 = todos(['completed', 'completed', 'completed'])
      await a.wait(300)
      await a.say([
        t4,
        {
          type: 'text',
          text:
            L('`--json` works. Usage:', '`--json` 可以用了，用法：') +
            '\n\n```sh\npython cli.py "vector index" --json\n```\n\n' +
            L('- `format.py`: new `to_json()`\n- `cli.py`: prints JSON and returns when `--json` is set', '- `format.py`：新增 `to_json()`\n- `cli.py`：有 `--json` 時輸出 JSON 後返回') +
            NEXT(),
        },
      ])
      a.result(t4.id, 'Todos have been modified successfully.')
    },
  },

  // Three subagents in parallel; the Agents tab follows their progress.
  agents: {
    title: () => L('Review the repo with three agents', '用三個 agent 審查專案'),
    run: async socket => {
      const a: Api = socket.api
      const jobs = [
        { type: 'Explore', desc: L('Map the indexing code', '整理索引相關程式'), tools: ['Glob', 'Read', 'Grep'], out: L('Indexing lives in index.py and vector.py; rebuilds are full, no incremental path.', '索引在 index.py 與 vector.py；每次都全量重建，沒有增量。') },
        { type: 'general-purpose', desc: L('Find slow tests', '找出慢的測試'), tools: ['Bash', 'Read'], out: L('test_rebuild takes 4.1s of the 5.0s suite; it rebuilds the whole fixture index.', 'test_rebuild 佔整個 5.0 秒中的 4.1 秒，它重建了整個測試索引。') },
        { type: 'Explore', desc: L('Check docs against the CLI', '核對文件和 CLI'), tools: ['Read', 'Grep'], out: L('README still documents --limit, which the CLI renamed to --top-k.', 'README 還寫著 --limit，CLI 已改名為 --top-k。') },
      ].map(j => ({ ...j, call: tool('Agent', { subagent_type: j.type, description: j.desc, prompt: j.desc }), task: uid('task') }))
      await a.wait(400)
      await a.say([{ type: 'text', text: L('Splitting this into three independent reviews and running them in parallel. Open the **Agents** tab on the right to watch them.', '拆成三個互不相關的審查並行跑。打開右側的 **Agents** 分頁可以看到它們的進度。') }, ...jobs.map(j => j.call)])
      for (const j of jobs) a.system('task_started', { task_id: j.task, task_type: 'local_agent', description: j.desc, subagent_type: j.type, tool_use_id: j.call.id })
      for (let step = 0; step < 3; step++) {
        await a.wait(1100)
        for (const [i, j] of jobs.entries()) {
          a.system('task_progress', { task_id: j.task, tool_use_id: j.call.id, last_tool_name: j.tools[(step + i) % j.tools.length], usage: { total_tokens: 4200 * (step + 1) + i * 900, tool_uses: 2 * (step + 1) + i, duration_ms: 1100 * (step + 1) } })
        }
      }
      for (const [i, j] of jobs.entries()) {
        await a.wait(600)
        a.system('task_notification', { task_id: j.task, tool_use_id: j.call.id, status: 'completed', summary: j.out, usage: { total_tokens: 15400 + i * 2100, tool_uses: 8 + i, duration_ms: 4200 + i * 600 } })
        a.result(j.call.id, j.out)
      }
      await a.wait(400)
      await a.say([
        {
          type: 'text',
          text:
            L(
              'All three are back.\n\n| Agent | Finding |\n| --- | --- |\n',
              '三個都回來了。\n\n| Agent | 發現 |\n| --- | --- |\n',
            ) +
            jobs.map(j => `| ${j.desc} | ${j.out} |`).join('\n') +
            L('\n\nThe biggest win is an incremental index rebuild; it would also fix the slow test.', '\n\n最值得做的是增量重建索引，順便能解決慢測試。') +
            NEXT(),
        },
      ])
    },
  },

  // /goal: a finish condition checked after every round until it holds.
  goal: {
    title: () => L('/goal all tests pass', '/goal 所有測試通過'),
    run: async socket => {
      const a: Api = socket.api
      const condition = L('all tests pass', '所有測試通過')
      const setAt = Date.now()
      a.system('goal_state_changed', { goal: { condition, status: 'active', iterations: 0, setAt } })
      const run1 = tool('Bash', { command: 'bun test', description: 'Run the tests' })
      await a.wait(400)
      await a.say([{ type: 'text', text: L(`Goal set: **${condition}**. Checking where we stand.`, `目標已設定：**${condition}**。先看看目前狀況。`) }, run1])
      await a.wait(900)
      a.result(run1.id, 'tokenize.test.ts:\n✓ splits on whitespace\n✗ keeps CJK runs together\n  expected ["向量","索引"] got ["向","量","索","引"]\n\n12 pass\n2 fail', {}, true)
      await a.wait(500)
      a.system('goal_state_changed', { goal: { condition, status: 'active', iterations: 1, setAt, met: false, reason: L('2 tests still fail in tokenize.test.ts', 'tokenize.test.ts 還有 2 個測試失敗') } })
      a.system('api_retry', { attempt: 1, max_retries: 10, retry_delay_ms: 1500, error_status: 529 })
      await a.wait(1800)
      const read = tool('Read', { file_path: `${WORK_DIR}/tokenize.ts` })
      await a.say([{ type: 'text', text: L('Not met yet: CJK text is split per character. Looking at the tokenizer.', '還沒達成：中日韓文字被逐字切開。看一下分詞器。') }, read])
      await a.wait(400)
      a.result(read.id, '1\texport function tokenize(s: string): string[] {\n2\t  return s.split(/\\s+|(?=[\\u4e00-\\u9fff])/u).filter(Boolean)\n3\t}')
      const edit = editTool(
        'tokenize.ts',
        "  return s.split(/\\s+|(?=[\\u4e00-\\u9fff])/u).filter(Boolean)",
        "  return s.match(/[\\u4e00-\\u9fff]+|[^\\s\\u4e00-\\u9fff]+/gu) ?? []",
        "@@\n-  return s.split(/\\s+|(?=[\\u4e00-\\u9fff])/u).filter(Boolean)\n+  return s.match(/[\\u4e00-\\u9fff]+|[^\\s\\u4e00-\\u9fff]+/gu) ?? []",
      )
      await a.wait(300)
      await a.say([{ type: 'text', text: L('The lookahead splits before every CJK character. Matching runs instead.', '正規表達式在每個中文字前都切一刀，改成整段比對。') }, edit])
      await a.wait(500)
      a.result(
        edit.id,
        L('The file tokenize.ts has been updated.', '已更新 tokenize.ts。'),
        patch([' export function tokenize(s: string): string[] {', "-  return s.split(/\\s+|(?=[\\u4e00-\\u9fff])/u).filter(Boolean)", "+  return s.match(/[\\u4e00-\\u9fff]+|[^\\s\\u4e00-\\u9fff]+/gu) ?? []", ' }']),
      )
      const run2 = tool('Bash', { command: 'bun test', description: 'Run the tests' })
      await a.wait(300)
      await a.say([run2])
      await a.wait(900)
      a.result(run2.id, '14 pass\n0 fail\nRan 14 tests across 3 files. [0.38s]')
      await a.wait(400)
      await a.say([{ type: 'text', text: L('All 14 tests pass.', '14 個測試全部通過。') + NEXT() }])
      a.system('goal_state_changed', { goal: { condition, status: 'met', iterations: 2, durationMs: Date.now() - setAt } })
    },
  },

  // A Telegram message comes in, Claude asks another session and answers on Telegram.
  channels: {
    title: () => L('Answer a Telegram question with help from docs-writer', '在 Telegram 回答問題，並請 docs-writer 協助'),
    run: async socket => {
      const a: Api = socket.api
      await a.wait(500)
      a.inbound(`<channel source="plugin:telegram:telegram" user="alice" chat_id="1001">${L('Is the --top-k flag documented anywhere?', '--top-k 參數有寫在文件裡嗎？')}</channel>`)
      const send = tool('SendMessage', { to: 'docs-writer', message: L('Does the README cover --top-k? Alice is asking on Telegram.', 'README 有寫到 --top-k 嗎？Alice 在 Telegram 問。') })
      await a.wait(600)
      await a.say([{ type: 'text', text: L('A question came in on the **Telegram** channel. The docs-writer session owns the README, so I am asking it directly.', '**Telegram** 頻道來了一個問題。README 由 docs-writer 這個會話負責，直接問它。') }, send])
      await a.wait(400)
      a.result(send.id, L('Message sent to docs-writer.', '已傳給 docs-writer。'))
      await a.wait(1600)
      a.inbound(`<cross-session-message from-name="docs-writer">${L('Not yet: README still says --limit. I just added a --top-k section and pushed it to docs/cli.md.', '還沒有：README 還寫著 --limit。我剛補了 --top-k 一節，放在 docs/cli.md。')}</cross-session-message>`)
      const reply = tool('mcp__plugin_telegram_telegram__reply', { chat_id: '1001', text: L('It is now: docs/cli.md has a --top-k section (it replaced --limit).', '現在有了：docs/cli.md 新增了 --top-k 一節（取代原本的 --limit）。') })
      await a.wait(500)
      await a.say([reply])
      await a.wait(400)
      a.result(reply.id, 'sent (message_id 5521)')
      await a.wait(300)
      await a.say([
        {
          type: 'text',
          text:
            L(
              'Answered Alice on Telegram. Channels push outside messages into a session; SendMessage and the other session reply between Claude sessions running on this machine.',
              '已在 Telegram 回覆 Alice。頻道會把外部訊息推進會話；SendMessage 則讓本機上的 Claude 會話互相傳訊。',
            ) + NEXT(),
        },
      ])
    },
  },

  // Two mods at work: blast-radius guards rm -r, token-meter writes the status line.
  mods: {
    title: () => L('Clear the build directory', '清掉 build 目錄'),
    run: async socket => {
      const a: Api = socket.api
      const input = { command: 'rm -rf build', description: 'Remove build output' }
      const bash = tool('Bash', input)
      await a.wait(400)
      await a.say([{ type: 'text', text: L('Removing the build output.', '刪除建置輸出。') }, bash])
      await a.wait(300)
      a.toast('blast-radius', L('rm -r would delete 3 files under build/: a.js, b.js, c.js', 'rm -r 會刪除 build/ 底下 3 個檔案：a.js、b.js、c.js'))
      a.system('hook_response', { hook_event: 'PreToolUse', hook_name: 'PreToolUse:Bash', outcome: 'success', stdout: JSON.stringify({ systemMessage: L('blast-radius: 3 files under build/', 'blast-radius：build/ 底下 3 個檔案') }) })
      if (!(await a.ask(bash.id, 'Bash', input, 'rm -rf build'))) {
        a.result(bash.id, L('The user denied this command.', '使用者拒絕了這個命令。'), {}, true)
        await a.wait(300)
        await a.say([{ type: 'text', text: L('Left build/ alone.', 'build/ 沒有動。') + NEXT() }])
        return
      }
      await a.wait(500)
      a.result(bash.id, '')
      a.status('token-meter', L('ctx 31k / 1M · $0.21 this session', '上下文 31k / 1M · 本會話 $0.21'))
      await a.wait(300)
      await a.say([
        {
          type: 'text',
          text:
            L(
              'build/ is gone. Two mods took part: **blast-radius** showed what `rm -r` would delete before you approved it, and **token-meter** keeps context and cost in the status line. Open **Mods** in the sidebar to switch them or edit their source.',
              'build/ 已刪除。這一輪有兩個 mod 參與：**blast-radius** 在你批准前列出 `rm -r` 會刪掉什麼，**token-meter** 把上下文與花費放在狀態列。打開側欄的 **Mods** 可以開關它們或修改原始碼。',
            ) + NEXT(),
        },
      ])
    },
  },
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(c => (c && typeof c === 'object' && (c as Json).type === 'text' ? String((c as Json).text) : '')).join('')
  return ''
}

;(window as unknown as { WebSocket: unknown }).WebSocket = DemoSocket

export {}
