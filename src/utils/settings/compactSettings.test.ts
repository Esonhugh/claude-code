import { describe, expect, test } from 'bun:test'
import { SettingsSchema } from './types.js'

describe('settings schema', () => {
  test('accepts explicit terminal renderers and rejects unknown modes', () => {
    expect(SettingsSchema().parse({ tui: 'fullscreen' }).tui).toBe('fullscreen')
    expect(SettingsSchema().parse({ tui: 'default' }).tui).toBe('default')
    expect(SettingsSchema().safeParse({ tui: 'split' }).success).toBe(false)
  })

  test('accepts only boolean Plan mode opt-in settings', () => {
    expect(SettingsSchema().safeParse({ planModeAvailable: 'true' }).success).toBe(false)
    expect(SettingsSchema().parse({ planModeAvailable: true }).planModeAvailable).toBe(true)
    expect(SettingsSchema().parse({ planModeAvailable: false }).planModeAvailable).toBe(false)
    expect(SettingsSchema().parse({}).planModeAvailable).toBeUndefined()
  })

  test('accepts explicit workflow enablement', () => {
    const result = SettingsSchema().safeParse({ enableWorkflows: true })

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.enableWorkflows).toBe(true)
  })

  test('declares the workflow keyword trigger and usage warning keys as booleans', () => {
    const shape = SettingsSchema().shape
    expect(shape.workflowKeywordTriggerEnabled.description).toContain('keyword trigger')
    expect(shape.skipWorkflowUsageWarning.description).toContain('warning')
    expect(SettingsSchema().safeParse({ workflowKeywordTriggerEnabled: 'yes' }).success).toBe(false)
    expect(SettingsSchema().safeParse({ skipWorkflowUsageWarning: 'yes' }).success).toBe(false)
    expect(
      SettingsSchema().parse({ workflowKeywordTriggerEnabled: false, skipWorkflowUsageWarning: true }),
    ).toMatchObject({ workflowKeywordTriggerEnabled: false, skipWorkflowUsageWarning: true })
  })

  test('accepts only a boolean autoContinueAtUsageLimit', () => {
    expect(SettingsSchema().safeParse({ autoContinueAtUsageLimit: 'yes' }).success).toBe(false)
    expect(SettingsSchema().parse({ autoContinueAtUsageLimit: false }).autoContinueAtUsageLimit).toBe(false)
    expect(SettingsSchema().parse({}).autoContinueAtUsageLimit).toBeUndefined()
  })

  test('describes exclusions for instruction files rather than two basenames', () => {
    const description = SettingsSchema().shape.claudeMdExcludes.description

    expect(description).toContain('instruction files')
    expect(description).toContain(
      'AGENTS.md, CLAUDE.md, CLAUDE.local.md, rules, and imported files',
    )
    expect(description).toContain('**/AGENTS.md')
    expect(description).toContain('Managed/policy files cannot be excluded')
  })

  test('accepts none and minimal effort levels', () => {
    const minimal = SettingsSchema().safeParse({ effortLevel: 'minimal' })
    expect(minimal.success).toBe(true)
    if (minimal.success) expect(minimal.data.effortLevel).toBe('minimal')

    const none = SettingsSchema().safeParse({ effortLevel: 'none' })
    expect(none.success).toBe(true)
    if (none.success) expect(none.data.effortLevel).toBe('none')
  })

  test('accepts only supported Daybreak programs', () => {
    expect(SettingsSchema().parse({ daybreak: 'blue' }).daybreak).toBe('blue')
    expect(SettingsSchema().parse({ daybreak: 'red' }).daybreak).toBe('red')
    expect(SettingsSchema().parse({ daybreak: 'off' }).daybreak).toBe('off')
    expect(SettingsSchema().parse({}).daybreak).toBeUndefined()
    expect(SettingsSchema().safeParse({ daybreak: 'standard' }).success).toBe(false)
  })

  test('validates the auto compact window used by production compaction', () => {
    expect(SettingsSchema().parse({ autoCompactWindow: 150_000 }).autoCompactWindow).toBe(150_000)
    expect(SettingsSchema().parse({ autoCompactWindow: 'auto', effortLevel: 'low' })).toMatchObject({
      autoCompactWindow: 'auto',
      effortLevel: 'low',
    })
    expect(SettingsSchema().safeParse({ autoCompactWindow: 99_999 }).success).toBe(false)
    expect(SettingsSchema().safeParse({ autoCompactWindow: 1_000_001 }).success).toBe(false)
    expect(SettingsSchema().safeParse({ autoCompactWindow: 150_000.5 }).success).toBe(false)
  })

  test('validates per-model auto compact windows and the worktree base ref', () => {
    const parsed = SettingsSchema().parse({
      modelSettings: {
        'claude-opus-4-8': { autoCompactWindow: 400_000 },
        'gpt-5.5': { autoCompactWindow: 'auto' },
      },
      worktree: { baseRef: 'head' },
    })
    expect(parsed.modelSettings?.['claude-opus-4-8']?.autoCompactWindow).toBe(400_000)
    expect(parsed.modelSettings?.['gpt-5.5']?.autoCompactWindow).toBe('auto')
    expect(parsed.worktree?.baseRef).toBe('head')
    expect(SettingsSchema().safeParse({ modelSettings: { m: { autoCompactWindow: 50_000 } } }).success).toBe(false)
    expect(SettingsSchema().safeParse({ worktree: { baseRef: 'main' } }).success).toBe(false)
  })

  test('accepts codex compact mode with options', () => {
    const result = SettingsSchema().safeParse({
      compact: {
        mode: 'codex',
        codex: {
          retainedUserMessageTokens: 20000,
          keepPostCompactAttachments: false,
        },
      },
    })

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.compact?.mode).toBe('codex')
    expect(result.data.compact?.codex?.retainedUserMessageTokens).toBe(20000)
    expect(result.data.compact?.codex?.keepPostCompactAttachments).toBe(false)
  })

  test('rejects unsupported compact mode', () => {
    const result = SettingsSchema().safeParse({
      compact: {
        mode: 'openai',
      },
    })

    expect(result.success).toBe(false)
  })

  test('mergeFlagSettingsInline recursively merges nested objects and deletes nested nulls', async () => {
    const { mergeFlagSettingsInline } = await import('./applySettingsChange.js')
    const step1 = mergeFlagSettingsInline(
      { effortLevel: 'high', autoCompactWindow: 150_000 },
      {
        modelSettings: { 'claude-opus-5-5': { effortLevel: 'low' } },
        env: { FOO: '1', BAR: '2' },
      },
    )
    const step2 = mergeFlagSettingsInline(step1, {
      modelSettings: {
        'claude-sonnet-5-5': { effortLevel: 'medium' },
        'claude-opus-5-5': { effortLevel: null },
      },
      env: { BAR: null, BAZ: '3' },
    })
    expect(step2).toEqual({
      effortLevel: 'high',
      autoCompactWindow: 150_000,
      modelSettings: {
        'claude-opus-5-5': {},
        'claude-sonnet-5-5': { effortLevel: 'medium' },
      },
      env: { FOO: '1', BAZ: '3' },
    })
    expect(SettingsSchema().safeParse(step2).success).toBe(true)
  })

  test('clearStartupEffort releases --effort override so resetting effort to default works', async () => {
    const { clearStartupEffort, getEffortForModel, getStartupEffort } = await import('../effort.js')
    try {
      getStartupEffort('low')
      expect(getEffortForModel('claude-sonnet-4-6')).toBe('low')
      clearStartupEffort()
      expect(getEffortForModel('claude-sonnet-4-6')).not.toBe('low')
    } finally {
      clearStartupEffort()
    }
  })
})
