import { describe, expect, it } from 'bun:test'
import * as react from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { translate } from '../i18n'
import { AskDock, buildAskQuestionPayload, contextWindowChoices, decoratedRuns, effectiveEffort, effortChoices, filterWebModels, findMentionToken, formatWindow, InputBox, isValidCustomModel, matchApps, matchTargets, ModeButton, modelButtonLabel, ModelMenu, pinText, PlusMenu, resolveQuestionAnswer, shownModels } from './Composer'
import { nextMode, offeredModes, type T } from './ui'

;(globalThis as { React?: unknown }).React ??= react
const t: T = (key, vars) => translate('en', key, vars)
const tZh: T = (key, vars) => translate('zh-Hans', key, vars)

describe('pinText', () => {
  it('names the running todo, else the next one, and says all done only when every todo is', () => {
    const read = { content: 'Read the code', activeForm: 'Reading the code' }
    const write = { content: 'Write tests', activeForm: 'Writing tests' }
    expect(pinText(t, [{ ...read, status: 'completed' }, { ...write, status: 'in_progress' }])).toBe('Writing tests')
    expect(pinText(t, [{ ...read, status: 'completed' }, { ...write, status: 'pending' }])).toBe('Next: Write tests')
    expect(pinText(t, [{ ...read, status: 'pending' }, { ...write, status: 'pending' }])).toBe('Next: Read the code')
    expect(pinText(t, [{ ...read, status: 'completed' }, { ...write, status: 'completed' }])).toBe('All done')
  })
})

describe('permission modes', () => {
  it('offers plan mode only when settings allow it or it is on, like the TUI', () => {
    expect(offeredModes(false).map(m => m.key)).toEqual(['default', 'acceptEdits', 'auto', 'bypassPermissions'])
    expect(offeredModes(false, 'plan').map(m => m.key)).toContain('plan')
    expect(offeredModes(true).map(m => m.key)).toContain('plan')
    expect(nextMode('acceptEdits', false)).toBe('auto')
    expect(nextMode('acceptEdits', true)).toBe('plan')
    expect(nextMode('bypassPermissions')).toBe('default')
  })

  it('hides auto mode when the selected model does not support it unless already active', () => {
    expect(offeredModes(false, undefined, false).map(m => m.key)).toEqual(['default', 'acceptEdits', 'bypassPermissions'])
    expect(offeredModes(false, 'auto', false).map(m => m.key)).toContain('auto')
    expect(nextMode('acceptEdits', false, false)).toBe('bypassPermissions')
    expect(nextMode('plan', true, false)).toBe('bypassPermissions')
  })
})

describe('modelButtonLabel', () => {
  it('names the model a default pick runs: the default row, or the first model of a list without one', () => {
    const claude = [{ value: 'default', displayName: 'Default', resolvedModel: 'opus' }, { value: 'opus', displayName: 'Opus 5.5' }]
    expect(modelButtonLabel('default', undefined, claude, t)).toBe('Opus 5.5')
    // A ChatGPT sign-in lists no default row; its first model is the account's default.
    const openai = [{ value: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol' }, { value: 'gpt-6-astra', displayName: 'GPT-6-Astra' }]
    expect(modelButtonLabel(undefined, undefined, openai, t)).toBe('GPT-6.1-Sol')
    expect(modelButtonLabel('default', 'high', openai, t)).toBe('GPT-6.1-Sol · high')
  })
  it('names the saved model a session started without a pick runs (#946)', () => {
    const openai = [{ value: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol' }, { value: 'gpt-6-luna', displayName: 'GPT-6-Luna', resolvedModel: 'gpt-6-luna' }]
    expect(modelButtonLabel('default', undefined, openai, t, 'gpt-6-luna')).toBe('GPT-6-Luna')
    const claude = [{ value: 'default', displayName: 'Default', resolvedModel: 'claude-opus-5-5' }, { value: 'sonnet', displayName: 'Sonnet 5.5', resolvedModel: 'claude-sonnet-5-5' }]
    expect(modelButtonLabel('default', undefined, claude, t, 'claude-sonnet-5-5')).toBe('Sonnet 5.5')
    // An explicit pick still wins.
    expect(modelButtonLabel('gpt-6.1-sol', undefined, openai, t, 'gpt-6-luna')).toBe('GPT-6.1-Sol')
  })
})

describe('effortChoices', () => {
  const models = [
    { value: 'default', displayName: 'Default', supportsEffort: true, effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'glm-5.3', displayName: 'GLM-5.3', supportsEffort: true, effortLevels: ['minimal', 'low', 'medium', 'high'] },
    { value: 'gw-plain', displayName: 'Plain' },
    { value: 'legacy-haiku', displayName: 'Legacy Haiku', supportsEffort: false },
  ]
  it("lists the model's levels and keeps a current level it lacks, so the menu matches the chip", () => {
    expect(effortChoices('glm-5.3', models, 'medium')).toEqual(['minimal', 'low', 'medium', 'high'])
    expect(effortChoices('glm-5.3', models, 'xhigh')).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh'])
    expect(effortChoices(undefined, models, undefined)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(effortChoices('gw-plain', models, undefined)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(effortChoices('legacy-haiku', models, undefined)).toEqual([])
    expect(effortChoices('legacy-haiku', models, 'low')).toEqual(['low'])
    const html = renderToStaticMarkup(
      react.createElement(ModelMenu, {
        t,
        model: 'legacy-haiku',
        effort: undefined,
        models,
        onModel: () => {},
        onEffort: () => {},
        close: () => {},
      }),
    )
    expect(html).not.toContain('role="radiogroup"')
  })
})

describe('shownModels', () => {
  const models = ['default', 'opus', 'fable', 'sonnet', 'haiku', 'glm', 'kimi'].map(value => ({ value, displayName: value }))
  it('shows the first four and the current model; the rest wait behind More models', () => {
    expect(shownModels(models, 'opus', false).map(m => m.value)).toEqual(['default', 'opus', 'fable', 'sonnet'])
    expect(shownModels(models, 'kimi', false).map(m => m.value)).toEqual(['default', 'opus', 'fable', 'sonnet', 'kimi'])
    expect(shownModels(models, 'opus', true)).toHaveLength(7)
    expect(shownModels(models.slice(0, 5), undefined, false)).toHaveLength(5)
  })
})

describe('filterWebModels', () => {
  const models = [
    { value: 'default', displayName: 'Default', resolvedModel: 'claude-opus-5-5', description: 'Most capable' },
    { value: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', description: 'High-speed agentic workhorse' },
    { value: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', description: 'Stable thinking model' },
    { value: 'sonnet', displayName: 'Sonnet 5.5', resolvedModel: 'claude-sonnet-5-5', description: 'Everyday coding' },
  ]
  it('matches case-insensitively across displayName, value, resolvedModel, and description with multi-token queries', () => {
    expect(filterWebModels(models, '')).toBe(models)
    expect(filterWebModels(models, '   ')).toBe(models)
    expect(filterWebModels(models, 'gemini flash').map(m => m.value)).toEqual(['gemini-3.8-flash'])
    expect(filterWebModels(models, 'claude-sonnet').map(m => m.value)).toEqual(['sonnet'])
    expect(filterWebModels(models, 'workhorse').map(m => m.value)).toEqual(['gemini-3.8-flash'])
    expect(filterWebModels(models, 'opus-5-5').map(m => m.value)).toEqual(['default'])
    expect(filterWebModels(models, 'no-such-model')).toEqual([])
  })
})

describe('matchTargets', () => {
  const tasks = [
    { id: 'a', name: 'Fix Safari export', detail: 'Running', tag: 'task' },
    { id: 'b', name: 'Write docs', detail: 'Safari notes', tag: 'task' },
    { id: 'c', name: 'Release', detail: 'Done', tag: 'task' },
  ]
  it('lists every target for a bare @, and name matches before detail matches', () => {
    expect(matchTargets(tasks, '').map(x => x.id)).toEqual(['a', 'b', 'c'])
    expect(matchTargets(tasks, 'safari').map(x => x.id)).toEqual(['a', 'b'])
    expect(matchTargets(tasks, 'zzz')).toEqual([])
  })
})

describe('findMentionToken and inline / and @ completion in InputBox', () => {
  const targets = [
    { id: 't1', name: 'Refactor API gateway', detail: 'Running', tag: 'task' },
    { id: 't2', name: 'Run integration tests', detail: 'Done', tag: 'task' },
  ]
  const commands = [
    { name: 'compact', description: 'Compact history', argumentHint: '' },
    { name: 'simplify', description: 'Simplify code', argumentHint: '' },
  ]

  it('triggers @ completion at any cursor position (including after CJK/punctuation) and skips emails or whitespace', () => {
    expect(findMentionToken('@')).toEqual({ start: 0, end: 1, query: '' })
    expect(findMentionToken('@Ref')).toEqual({ start: 0, end: 4, query: 'Ref' })
    expect(findMentionToken('请看 @Ref')).toEqual({ start: 3, end: 7, query: 'Ref' })
    expect(findMentionToken('请看@Ref')).toEqual({ start: 2, end: 6, query: 'Ref' })
    expect(findMentionToken('（@Ref')).toEqual({ start: 1, end: 5, query: 'Ref' })
    expect(findMentionToken('请看 @Ref 的进度', 7)).toEqual({ start: 3, end: 7, query: 'Ref' })
    expect(findMentionToken('请看 @Ref 的进度', 8)).toBeUndefined()
    expect(findMentionToken('@Ref ')).toBeUndefined()
    expect(findMentionToken('user@example.com')).toBeUndefined()
    expect(findMentionToken('a@/b')).toBeUndefined()
    expect(findMentionToken('@"my file.txt"')).toBeUndefined()
  })

  it('opens / and @ completions mid-sentence and hides them after whitespace or when unmatchable', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { matchMedia: () => ({ matches: false }) },
      })
      const render = (draft: string, localeT: T = t) =>
        renderToStaticMarkup(
          react.createElement(InputBox, {
            t: localeT,
            busy: false,
            draft,
            setDraft: () => {},
            onSend: () => {},
            onStop: () => {},
            files: [],
            setFiles: () => {},
            commands,
            targets,
          }),
        )

      const slashMid = render('请帮我 /co')
      expect(slashMid).toContain('role="listbox"')
      expect(slashMid).toContain('/compact')

      const slashAfterSpace = render('请帮我 /co ')
      expect(slashAfterSpace).not.toContain('role="listbox"')

      const slashUnmatched = render('请帮我 /nonexistent')
      expect(slashUnmatched).not.toContain('role="listbox"')

      const mentionMid = render('先对比@Ref', tZh)
      expect(mentionMid).toContain('role="listbox"')
      expect(mentionMid).toContain('引用任务')
      expect(mentionMid).toContain('@Refactor API gateway')
      expect(mentionMid).not.toContain('to-chip')

      const mentionAfterSpace = render('先对比@Ref ', tZh)
      expect(mentionAfterSpace).not.toContain('role="listbox"')

      const mentionUnmatched = render('先对比@zzz', tZh)
      expect(mentionUnmatched).not.toContain('role="listbox"')
    } finally {
      if (original) Object.defineProperty(globalThis, 'window', original)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  })
})

describe('matchApps', () => {
  const apps = [
    { mention: 'gmail', name: 'Gmail' },
    { mention: 'google_drive', name: 'Google Drive', description: 'Files' },
  ]
  it('matches the mention or the name, with or without the codex-app: prefix', () => {
    expect(matchApps(apps, '').map(x => x.mention)).toEqual(['gmail', 'google_drive'])
    expect(matchApps(apps, 'drive').map(x => x.mention)).toEqual(['google_drive'])
    expect(matchApps(apps, 'codex-app:gm').map(x => x.mention)).toEqual(['gmail'])
  })
})

describe('decoratedRuns', () => {
  it('cuts the draft where Mods mark it, the later mark winning an overlap', () => {
    const a = { start: 0, end: 4, color: 'red' }
    const b = { start: 2, end: 6, underline: true }
    expect(decoratedRuns('#123 fix', [a, b])).toEqual([
      { text: '#1', mark: a },
      { text: '23 f', mark: b },
      { text: 'ix' },
    ])
    expect(decoratedRuns('ab', [{ start: -3, end: 99 }])).toEqual([{ text: 'ab', mark: { start: -3, end: 99 } }])
  })
})

describe('context window choices', () => {
  const allTiers = [
    100_000, 128_000, 200_000, 272_000, 320_000, 400_000, 500_000, 1_000_000,
  ]
  const models = [
    { value: 'default', displayName: 'Default', contextWindowTiers: allTiers },
    { value: 'gpt-5.5', displayName: 'GPT', contextWindowTiers: [100_000, 128_000, 200_000, 272_000] },
    { value: 'small', displayName: 'Small' },
  ]
  it('offers auto, then the model tiers, and falls back to all tiers for unlisted custom models', () => {
    expect(contextWindowChoices('gpt-5.5', models, null)).toEqual([null, 100_000, 128_000, 200_000, 272_000])
    expect(contextWindowChoices(undefined, models, undefined)).toEqual([null, ...allTiers])
    expect(contextWindowChoices('small', models, null)).toEqual([])
    const narrowDefault = [{ value: 'default', displayName: 'Haiku', contextWindowTiers: [100_000, 128_000, 200_000] }]
    expect(contextWindowChoices('custom-gateway-model', narrowDefault, null)).toEqual([null, ...allTiers])
    expect(contextWindowChoices(undefined, [], null)).toEqual([null, ...allTiers])
  })
  it('keeps a configured window that is not a tier, and shows one above the maximum as the maximum', () => {
    expect(contextWindowChoices('gpt-5.5', models, 150_000)).toEqual([null, 100_000, 128_000, 150_000, 200_000, 272_000])
    expect(contextWindowChoices('gpt-5.5', models, 1_000_000)).toEqual([null, 100_000, 128_000, 200_000, 272_000])
  })
  it('labels windows like the TUI', () => {
    expect([100_000, 128_000, 272_000, 320_000, 400_000, 872_000, 1_000_000].map(formatWindow)).toEqual([
      '100k', '128k', '272k', '320k', '400k', '872k', '1M',
    ])
  })
})

describe('effectiveEffort and ModelMenu highlighting', () => {
  const models = [
    { value: 'default', displayName: 'Default', effortLevels: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
  ]
  it('picks explicit effort, else fallback, else medium or first level', () => {
    expect(effectiveEffort('high', ['low', 'medium', 'high'])).toBe('high')
    expect(effectiveEffort(undefined, ['low', 'medium', 'high'])).toBe('medium')
    expect(effectiveEffort(undefined, ['low', 'medium', 'high'], 'low')).toBe('low')
    expect(effectiveEffort(undefined, ['low', 'high'])).toBe('high')
    expect(effectiveEffort(undefined, ['minimal', 'low'])).toBe('minimal')
  })

  it('highlights the effective effort level when ModelMenu opens with effort unset', () => {
    const html = renderToStaticMarkup(
      react.createElement(ModelMenu, {
        t,
        model: 'default',
        effort: undefined,
        models,
        onModel: () => {},
        onEffort: () => {},
        close: () => {},
      }),
    )
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>medium</)
    expect(html).toContain('class="mm-list"')
    expect(html).toContain('class="mm-custom"')
    expect(html).toContain('class="mm-custom-input"')
    expect(html).not.toContain('<div class="mh">Model</div>')

    const headed = renderToStaticMarkup(
      react.createElement(ModelMenu, {
        t,
        heading: 'Custom heading',
        model: 'default',
        effort: undefined,
        models,
        onModel: () => {},
        close: () => {},
      }),
    )
    expect(headed).toContain('<div class="mh">Custom heading</div>')
  })

  it('validates custom model names and marks an unlisted custom model active', () => {
    expect(isValidCustomModel('kimi-k3')).toBe(true)
    expect(isValidCustomModel('gpt-6.1-sol-满血版')).toBe(true)
    expect(isValidCustomModel('')).toBe(false)
    expect(isValidCustomModel('default')).toBe(false)
    expect(isValidCustomModel('-bad-flag')).toBe(false)

    const html = renderToStaticMarkup(
      react.createElement(ModelMenu, {
        t,
        model: 'custom-gateway-model',
        effort: undefined,
        models,
        onModel: () => {},
        close: () => {},
      }),
    )
    expect(html).toContain('aria-checked="true"><span class="mm-name">custom-gateway-model</span><small>Custom model</small>')
    expect(html).toContain('value="custom-gateway-model"')

    const manyModels = [
      ...models,
      { value: 'kimi-k3', displayName: 'Kimi K3' },
      { value: 'deepseek-v4', displayName: 'DeepSeek-V4' },
    ]
    const allShownHtml = renderToStaticMarkup(
      react.createElement(ModelMenu, {
        t,
        model: 'default',
        effort: undefined,
        models: manyModels,
        onModel: () => {},
        close: () => {},
      }),
    )
    expect(allShownHtml).toContain('Kimi K3')
    expect(allShownHtml).toContain('DeepSeek-V4')
    expect(allShownHtml).not.toContain('mm-more')
  })
})

describe('InputBox busy stop + send buttons', () => {
  const renderBox = (busy: boolean, draft: string) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { matchMedia: () => ({ matches: false }) },
      })
      return renderToStaticMarkup(
        react.createElement(InputBox, {
          t,
          busy,
          draft,
          setDraft: () => {},
          onSend: () => {},
          onStop: () => {},
          files: [],
          setFiles: () => {},
        }),
      )
    } finally {
      if (original) Object.defineProperty(globalThis, 'window', original)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  }

  it('keeps the stop button visible alongside the send button when busy and user types a draft', () => {
    const idleHtml = renderBox(false, 'hello')
    expect(idleHtml).toContain('aria-label="Send"')
    expect(idleHtml).not.toContain('aria-label="Stop"')

    const busyEmpty = renderBox(true, '')
    expect(busyEmpty).toContain('aria-label="Stop"')
    expect(busyEmpty).not.toContain('aria-label="Send"')

    const busyWithDraft = renderBox(true, 'follow-up')
    expect(busyWithDraft).toContain('class="send-acts"')
    expect(busyWithDraft).toContain('aria-label="Stop"')
    expect(busyWithDraft).toContain('aria-label="Send"')
  })
})

describe('ModeButton and PlusMenu i18n', () => {
  it('renders both full and short localized permission mode labels so narrow containers stay readable', () => {
    const enHtml = renderToStaticMarkup(
      react.createElement(ModeButton, { t, mode: 'bypassPermissions', onMode: () => {} }),
    )
    expect(enHtml).toContain('class="plabel-full">bypass permissions on<')
    expect(enHtml).toContain('class="plabel-short" aria-hidden="true">Bypass<')

    const zhHtml = renderToStaticMarkup(
      react.createElement(ModeButton, { t: tZh, mode: 'default', onMode: () => {} }),
    )
    expect(zhHtml).toContain('class="plabel-full">manual mode on<')
    expect(zhHtml).toContain('class="plabel-short" aria-hidden="true">Manual<')
  })

  it('uses locale-appropriate skill list separators in PlusMenu', () => {
    const props = { className: '', onFiles: () => {}, onImages: () => {}, onSkill: () => {}, skills: ['commit', 'review', 'test', 'deploy'] }
    const enHtml = renderToStaticMarkup(react.createElement(PlusMenu, { ...props, t }))
    expect(enHtml).toContain('commit, review, test…')
    expect(enHtml).not.toContain('、')

    const zhHtml = renderToStaticMarkup(react.createElement(PlusMenu, { ...props, t: tZh }))
    expect(zhHtml).toContain('commit、review、test…')
  })
})

describe('AskUserQuestion helpers and AskDock rendering', () => {
  const q1 = {
    header: 'Storage',
    question: 'Which backend?',
    options: [
      { label: 'Postgres', description: 'Relational', preview: 'CREATE TABLE ...' },
      { label: 'SQLite', description: 'Embedded' },
    ],
  }
  const q2 = {
    header: 'Features',
    question: 'Which capabilities?',
    options: [
      { label: 'Audit log', description: 'Events' },
      { label: 'Webhooks', description: 'Callbacks' },
    ],
    multiSelect: true,
  }

  it('resolves single-select, trimmed custom Other text, empty blocking, and multi-select combinations', () => {
    expect(resolveQuestionAnswer(q1, { single: 'Postgres' })).toBe('Postgres')
    expect(resolveQuestionAnswer(q1, { single: '__other__', otherText: '   ' })).toBe('')
    expect(resolveQuestionAnswer(q1, { single: '__other__', otherText: '  Bun SQLite WAL  ' })).toBe('Bun SQLite WAL')
    expect(resolveQuestionAnswer({ question: 'Why?', options: [] }, { otherText: '  free text  ' })).toBe('free text')
    expect(
      resolveQuestionAnswer(q2, { multi: ['Webhooks', 'Audit log'], otherChecked: true, otherText: '  Custom S3 backup  ' }),
    ).toBe('Audit log, Webhooks, Custom S3 backup')
    expect(resolveQuestionAnswer(q2, { multi: ['Audit log'], otherChecked: true, otherText: '   ' })).toBe('Audit log')
  })

  it('builds z.strictObject-compatible updatedInput, annotations, and clean summary', () => {
    const input = { questions: [q1, q2], metadata: { source: 'plan' } }
    const payload = buildAskQuestionPayload(input, [q1, q2], {
      'Which backend?': { single: 'Postgres', notes: 'prefer pgvector' },
      'Which capabilities?': { multi: ['Audit log'], otherChecked: true, otherText: 'Custom S3 backup' },
    })
    expect(payload.updatedInput).toEqual({
      questions: [q1, q2],
      metadata: { source: 'plan' },
      answers: {
        'Which backend?': 'Postgres',
        'Which capabilities?': 'Audit log, Custom S3 backup',
      },
      annotations: {
        'Which backend?': { preview: 'CREATE TABLE ...', notes: 'prefer pgvector' },
      },
    })
    expect(Object.keys(payload.updatedInput!).sort()).toEqual(['annotations', 'answers', 'metadata', 'questions'])
    expect(payload.summary).toBe('Storage: Postgres · Features: Audit log, Custom S3 back…')
    expect(
      buildAskQuestionPayload(input, [q1, q2], {
        'Which backend?': { single: 'Postgres' },
        'Which capabilities?': { multi: ['Audit log'] },
      }).summary,
    ).toBe('Storage: Postgres · Features: Audit log')
    const multiline = buildAskQuestionPayload(input, [q1], {
      'Which backend?': { single: '__other__', otherText: '  line 1\nline 2  ' },
    })
    expect(multiline.updatedInput?.answers).toEqual({ 'Which backend?': 'line 1\nline 2' })
    expect(multiline.summary).toBe('line 1 line 2')
  })

  it('renders AskUserQuestion interactive dock in English and Chinese and falls back when questions are absent', () => {
    const askApproval = {
      requestId: 'r1',
      toolName: 'AskUserQuestion',
      input: { questions: [q1, q2] },
      suggestions: [],
    }
    const enHtml = renderToStaticMarkup(
      react.createElement(AskDock, { approval: askApproval, more: 0, t, onAnswer: () => {} }),
    )
    expect(enHtml).toContain('class="askdock askq"')
    expect(enHtml).toContain('Which backend?')
    expect(enHtml).toContain('<textarea')
    expect(enHtml).toContain('class="aq-txt"')
    expect(enHtml).toContain('class="aq-in"')
    expect(enHtml).toContain('Other')
    expect(enHtml).not.toContain('Allow once')

    const zhHtml = renderToStaticMarkup(
      react.createElement(AskDock, { approval: askApproval, more: 0, t: tZh, onAnswer: () => {} }),
    )
    expect(zhHtml).toContain('其他')
    expect(zhHtml).toContain('输入自定义回答…')
    expect(zhHtml).toContain('Dismiss')
    expect(zhHtml).toContain('下一个')

    const malformed = {
      requestId: 'r2',
      toolName: 'AskUserQuestion',
      input: { bad: true },
      suggestions: [],
    }
    const fallbackHtml = renderToStaticMarkup(
      react.createElement(AskDock, { approval: malformed, more: 0, t, onAnswer: () => {} }),
    )
    expect(fallbackHtml).toContain('Allow once')
  })
})
