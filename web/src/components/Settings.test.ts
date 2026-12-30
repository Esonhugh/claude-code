import { describe, expect, it } from 'bun:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Account, Usage } from '../api'
import { translate, type Lang } from '../i18n'
import { PlanLimits, usageByModel } from './Settings'

describe('usageByModel', () => {
  it('merges ids of one model into one row, like /cost', () => {
    const rows = usageByModel({
      opus: { inputTokens: 10, outputTokens: 1, cacheReadInputTokens: 100, cacheCreationInputTokens: 5, canonicalModel: 'claude-opus-5-5' },
      'claude-opus-5-5': { inputTokens: 20, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, canonicalModel: 'claude-opus-5-5' },
      'deepseek-v4.1-flash': { inputTokens: 3, outputTokens: 4 },
    })
    expect(rows).toEqual([
      ['claude-opus-5-5', { inputTokens: 30, outputTokens: 3, cacheReadInputTokens: 100, cacheCreationInputTokens: 5, costUSD: 0 }],
      ['deepseek-v4.1-flash', { inputTokens: 3, outputTokens: 4, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0 }],
    ])
  })
})


describe('PlanLimits', () => {
  // Root Bun tests use the classic JSX transform; the Web build uses the automatic runtime.
  ;(globalThis as { React?: typeof React }).React ??= React
  const render = (usage: Usage, lang: Lang = 'en', account?: Account) => {
    const props = { usage, lang, account, t: (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate(lang, key, vars) }
    return renderToStaticMarkup(React.createElement(PlanLimits, props))
  }
  const firstReset = '2026-11-04T19:38:00Z'
  const secondReset = '2026-11-05T21:47:00Z'

  it('keeps unrelated Claude weeks, deduplicates a model week, and retains its valid reset', () => {
    const usage: Usage = { source: 'claude', rate_limits: {
      five_hour: { utilization: 0, resets_at: firstReset },
      extra_usage: { is_enabled: false },
      seven_day_oauth_apps: { utilization: null, resets_at: firstReset },
      seven_day_opus: { utilization: 17, resets_at: firstReset },
      seven_day_sonnet: { utilization: 29, resets_at: firstReset },
      model_scoped: [
        { display_name: 'Current week (Opus)', model_name: 'OPUS', utilization: 87, resets_at: 'bad' },
        { display_name: 'Current week (Sonnet)', model_name: 'sonnet', utilization: 66, resets_at: secondReset },
        { display_name: 'Current week (Fable)', model_name: 'Fable', utilization: 20 },
      ],
    } }
    const html = render(usage)
    expect(html.match(/This week · Opus/g)).toHaveLength(1)
    expect(html.match(/This week · Sonnet/g)).toHaveLength(1)
    expect(html).toContain('This week · Fable')
    expect(html).toContain('Current week (OAuth apps)')
    expect(html).toContain('87%')
    expect(html).toContain('66%')
    expect(html).toContain('0%')
    expect(html.match(/Resets /g)).toHaveLength(4)
    expect(html).not.toContain('17%')
    expect(html).not.toContain('29%')
    expect(html).not.toContain('Invalid Date')
    expect(html).toContain('Extra usage: off')
    // An unrelated scoped row must not hide either legacy row.
    const scoped = usage.rate_limits!.model_scoped!
    usage.rate_limits!.model_scoped = scoped.slice(2)
    expect(render(usage)).toContain('17%')
    expect(render(usage)).toContain('29%')
  })

  it('uses older snapshot values even when the global account is an API key', () => {
    const account: Account = { kind: 'apikey', provider: 'openai', keys: [], oauth: [] }
    const snapshot: Usage = { credits: { balance: '4' }, rate_limits: {
      five_hour: { utilization: 0, resets_at: firstReset }, extra_usage: { is_enabled: true },
    } }
    const html = render(snapshot, 'en', account)
    expect(html).toContain('0%')
    expect(html).toContain('Resets ')
    expect(html).toContain('Extra usage: on')
    expect(html).not.toContain('ChatGPT credit balance')
    expect(html).not.toContain('pay as you go')
    expect(render({ rate_limits: { extra_usage: { is_enabled: false } } }, 'en', account)).toContain('Extra usage: off')
    expect(render({ rate_limits: { five_hour: { utilization: 1 } } }, 'en', account)).not.toContain('Extra usage')
    expect(render({ rate_limits: { five_hour: { utilization: null, resets_at: 'bad' } } }, 'en', account)).toContain('pay as you go')
    const chatgpt = render({ ...snapshot, source: 'chatgpt' }, 'en', account)
    expect(chatgpt).not.toContain('Extra usage')
    expect(chatgpt).toContain('ChatGPT credit balance')
  })

  it('does not display invalid resets from snapshots without a source', () => {
    const account: Account = { kind: 'apikey', provider: 'openai', keys: [], oauth: [] }
    const usage: Usage = { rate_limits: {
      seven_day_oauth_apps: { utilization: null, resets_at: '2026-02-30T15:58:17Z' },
      seven_day_opus: { utilization: 0, resets_at: '7' },
      seven_day_sonnet: { utilization: null, resets_at: '2028-02-29T15:58:17.123456+05:30' },
      model_scoped: [
        { display_name: 'Current week (Opus)', model_name: 'Opus', utilization: 41, resets_at: '2027-02-29T15:58:17Z' },
        { display_name: 'Current week (Opus)', model_name: 'OPUS', utilization: 0, resets_at: firstReset },
        { display_name: 'Current week (Fable)', model_name: 'Fable', utilization: 15, resets_at: '7' },
      ],
    } }
    const html = render(usage, 'en', account)
    expect(html).not.toContain('Current week (OAuth apps)')
    expect(html).not.toContain('41%')
    expect(html).toContain('This week · Opus</b><span class="mono">0%</span>')
    expect(html).toContain('This week · Sonnet</b></div><small>Resets ')
    expect(html).toContain('This week · Fable</b><span class="mono">15%</span>')
    expect(html.match(/Resets /g)).toHaveLength(2)
    expect(html).not.toContain('pay as you go')
    delete usage.rate_limits!.model_scoped
    const legacy = render(usage, 'en', account)
    expect(legacy).toContain('This week · Opus</b><span class="mono">0%</span>')
    expect(legacy.match(/Resets /g)).toHaveLength(1)
  })

  it('shows reported ChatGPT balances and vouchers independently of limits or global account state', () => {
    const usage: Usage = {
      source: 'chatgpt', credits: { balance: '0' }, rate_limit_reset_credits: { available_count: 0 },
      rate_limits: { model_scoped: [{ display_name: 'Codex Review monthly usage', utilization: 7, resets_at: firstReset }] },
    }
    const html = render(usage)
    expect(html).toContain('ChatGPT credit balance</dt><dd>0</dd>')
    expect(html).toContain('Available reset credits</dt><dd>0</dd>')
    expect(html).toContain('Codex Review monthly usage')
    expect(html).not.toContain('Extra usage')
    expect(render({ ...usage, credits: { unlimited: true } }, 'zh-Hant')).toContain('ChatGPT 點數餘額</dt><dd>無限</dd>')
    expect(render({ ...usage, rate_limit_reset_credits: undefined }, 'zh-Hans')).toContain('ChatGPT 积分余额</dt><dd>0</dd>')
    expect(render({ ...usage, credits: { balance: '3.142857' } })).toContain('<dd>3.142857</dd>')
    expect(render({ ...usage, credits: undefined })).not.toContain('ChatGPT credit balance')
    expect(render({ ...usage, source: undefined })).not.toContain('ChatGPT credit balance')
    expect(render({ ...usage, source: 'claude' })).not.toContain('Available reset credits')
  })
})

describe('SettingsBody desktop mode', () => {
  const renderSettings = async (desktop: boolean, lang: Lang = 'zh-Hans') => {
    const { SettingsBody } = await import('./Settings')
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: desktop ? { claudeDesktop: {} } : {},
      })
      return renderToStaticMarkup(
        React.createElement(SettingsBody, {
          t: (key, vars) => translate(lang, key, vars),
          lang,
          setLang: () => {},
          theme: 'dark',
          setTheme: () => {},
          palette: 'clay',
          setPalette: () => {},
          motion: 'system',
          setMotion: () => {},
          workspace: '/tmp/ws',
          onSettings: () => {},
          usage: { usage: async () => ({}), tools: {}, subagents: { total: 0, running: 0 }, live: false },
          models: [],
        }),
      )
    } finally {
      if (original) Object.defineProperty(globalThis, 'window', original)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  }

  it('hides web-only address and LAN rows on desktop and uses desktop copy with ~/.claude/desktop/', async () => {
    const webHtml = await renderSettings(false, 'zh-Hans')
    expect(webHtml).toContain('访问地址')
    expect(webHtml).toContain('局域网访问')
    expect(webHtml).toContain('浏览器')
    expect(webHtml).not.toContain('data-desktop-config')

    const desktopHtml = await renderSettings(true, 'zh-Hans')
    expect(desktopHtml).not.toContain('访问地址')
    expect(desktopHtml).not.toContain('局域网访问')
    expect(desktopHtml).toContain('data-desktop-config')
    expect(desktopHtml).toContain('~/.claude/desktop/')
    expect(desktopHtml).toContain('窗口标题')
    expect(desktopHtml).toContain('当前桌面应用')

    const desktopEn = await renderSettings(true, 'en')
    expect(desktopEn).not.toContain('LAN access')
    expect(desktopEn).toContain('window title')
    expect(desktopEn).toContain('~/.claude/desktop/')
  })

  it('exposes the interactive Config tab, removes Features, and routes /config and legacy features to it', async () => {
    const { SettingsBody } = await import('./Settings')
    const { nativeCommand } = await import('../commands')
    expect(nativeCommand('/config')).toEqual({ dialog: 'settings', tab: 'config' })

    const html = renderToStaticMarkup(
      React.createElement(SettingsBody, {
        t: (key, vars) => translate('zh-Hans', key, vars),
        lang: 'zh-Hans',
        setLang: () => {},
        theme: 'dark',
        setTheme: () => {},
        palette: 'clay',
        setPalette: () => {},
        motion: 'system',
        setMotion: () => {},
        initialTab: 'config',
        onSettings: () => {},
        usage: { usage: async () => ({}), tools: {}, subagents: { total: 0, running: 0 }, live: false },
        models: [],
      }),
    )
    expect(html).toContain('常规')
    expect(html).toContain('用量')
    expect(html).toContain('配置 (/config)')
    expect(html).not.toContain('功能开关')
    expect(html).toContain('class="cfg-pane"')
    expect(html).toContain('工作区默认配置')
    expect(html).toContain('type="search"')

    const featHtml = renderToStaticMarkup(
      React.createElement(SettingsBody, {
        t: (key, vars) => translate('en', key, vars),
        lang: 'en',
        setLang: () => {},
        theme: 'dark',
        setTheme: () => {},
        palette: 'clay',
        setPalette: () => {},
        motion: 'system',
        setMotion: () => {},
        initialTab: 'features',
        onSettings: () => {},
        usage: { usage: async () => ({}), tools: {}, subagents: { total: 0, running: 0 }, live: false },
        models: [],
      }),
    )
    expect(featHtml).not.toContain('>Features</button>')
    expect(featHtml).toContain('class="cfg-pane"')
    expect(featHtml).toContain('Config (/config)')
  })

  it('localizes engine choice options and parses comma or JSON array drafts', async () => {
    const { formatEngineChoiceOption, parseConfigArrayDraft } = await import('./Settings')
    const zh = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate('zh-Hans', key, vars)
    expect(formatEngineChoiceOption(zh, 'memoryExtraction', 'everyTurns')).toBe('每轮对话后')
    expect(formatEngineChoiceOption(zh, 'theme', 'dark-daltonized')).toBe('深色（色觉友好）')
    expect(formatEngineChoiceOption(zh, 'theme', 'custom:solarized')).toBe('自定义：solarized')
    expect(formatEngineChoiceOption(zh, 'defaultPermissionMode', 'acceptEdits')).toBe('自动接受编辑')
    expect(formatEngineChoiceOption(zh, 'outputStyle', 'MyCustomStyle')).toBe('MyCustomStyle')

    expect(parseConfigArrayDraft('alpha, beta, , gamma')).toEqual(['alpha', 'beta', 'gamma'])
    expect(parseConfigArrayDraft('["a", "b,c"]')).toEqual(['a', 'b,c'])
    expect(parseConfigArrayDraft('[bad json')).toEqual({ error: 'Invalid JSON array' })
    expect(parseConfigArrayDraft('[1, 2]')).toEqual({ error: 'Expected a JSON array of strings' })
  })

  it('maps language config values to themed select presets or custom input without native datalist', async () => {
    const { readFileSync } = await import('fs')
    const { join } = await import('path')
    const { CUSTOM_LANG_VALUE, resolveLanguageControlState } = await import('./Settings')

    expect(resolveLanguageControlState('', false)).toEqual({
      isKnownPreset: true,
      showCustomInput: false,
      selectValue: '',
    })
    expect(resolveLanguageControlState('简体中文', false)).toEqual({
      isKnownPreset: true,
      showCustomInput: false,
      selectValue: '简体中文',
    })
    expect(resolveLanguageControlState('简体中文', true)).toEqual({
      isKnownPreset: true,
      showCustomInput: true,
      selectValue: CUSTOM_LANG_VALUE,
    })
    expect(resolveLanguageControlState('粤语', false)).toEqual({
      isKnownPreset: false,
      showCustomInput: true,
      selectValue: CUSTOM_LANG_VALUE,
    })

    const src = readFileSync(join(import.meta.dir, 'Settings.tsx'), 'utf8')
    expect(src).not.toContain('<datalist')
    expect(src).not.toContain('cfg-lang-presets')
  })

  it('renders 3-scope switcher with Web/Desktop labels and disables project/local without project scope', async () => {
    const { SettingsBody } = await import('./Settings')
    const renderConfig = (desktop: boolean, lang: Lang) => {
      const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
      try {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: desktop ? { claudeDesktop: {} } : {},
        })
        return renderToStaticMarkup(
          React.createElement(SettingsBody, {
            t: (key, vars) => translate(lang, key, vars),
            lang,
            setLang: () => {},
            theme: 'dark',
            setTheme: () => {},
            palette: 'clay',
            setPalette: () => {},
            motion: 'system',
            setMotion: () => {},
            initialTab: 'config',
            onSettings: () => {},
            usage: { usage: async () => ({}), tools: {}, subagents: { total: 0, running: 0 }, live: false },
            models: [],
          }),
        )
      } finally {
        if (original) Object.defineProperty(globalThis, 'window', original)
        else Reflect.deleteProperty(globalThis, 'window')
      }
    }

    const webZh = renderConfig(false, 'zh-Hans')
    expect(webZh).toContain('data-config-scope="user"')
    expect(webZh).toContain('Web 全局')
    expect(webZh).toContain('项目共享')
    expect(webZh).toContain('项目本地')
    expect(webZh).toContain('~/.claude/web/settings.json')
    expect(webZh).toMatch(/data-config-scope="project"[^>]*disabled/)
    expect(webZh).toMatch(/data-config-scope="local"[^>]*disabled/)
    expect(webZh).not.toContain('settings-savebar')

    const desktopEn = renderConfig(true, 'en')
    expect(desktopEn).toContain('Desktop global')
    expect(desktopEn).toContain('~/.claude/desktop/settings.json')
  })
})
