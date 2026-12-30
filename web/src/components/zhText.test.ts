import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { zh } from './zhText'

describe('zh', () => {
  it('translates the prototype strings by substring, longest first', () => {
    expect(zh('zh-Hans', '停用全部 hooks')).toBe('停用全部 hooks')
    expect(zh('en', '停用全部 hooks')).toBe('Disable all hooks')
    expect(zh('en', '3 个启用 / 12')).toBe('3 enabled / 12')
    expect(zh('en', '最常用模型')).toBe('Favorite model')
    expect(zh('en', '晚上最常用')).toBe('Evenings are busiest')
    expect(zh('en', 'Stats')).toBe('Stats')
    expect(zh('en', '307 个文件 · 431 段')).toBe('307 files · 431 chunks')
  })

  it('maps to traditional characters for zh-Hant', () => {
    expect(zh('zh-Hant', '自动记忆')).toBe('自動記憶')
  })

  it('has English for every Chinese literal the extension dialogs show', () => {
    const source = readFileSync(join(import.meta.dir, 'ExtensionDialogs.tsx'), 'utf8')
    const literals = [...source.matchAll(/z\((['`])((?:(?!\1).)*[一-鿿](?:(?!\1).)*)\1/g)].map(m => m[2]!)
    expect(literals.length).toBeGreaterThan(50)
    expect(literals.filter(text => /[一-鿿]/.test(zh('en', text)))).toEqual([])
  })

  it('renders MarketplaceRemoveConfirm with alertdialog, danger accept button, affected plugin names, and clean English translation', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { MarketplaceRemoveConfirm } = await import('./ExtensionDialogs')
    const nop = () => {}
    const withPlugins = renderToStaticMarkup(
      react.createElement(MarketplaceRemoveConfirm, {
        z: text => zh('zh-Hans', text),
        name: 'custom-mk',
        affected: ['plugin-a', 'plugin-b'],
        onAccept: nop,
        onCancel: nop,
      }),
    )
    expect(withPlugins).toContain('class="rw-confirm"')
    expect(withPlugins).toContain('role="alertdialog"')
    expect(withPlugins).toContain('data-mk-remove-confirm="custom-mk"')
    expect(withPlugins).toContain('data-mk-remove-accept="custom-mk"')
    expect(withPlugins).toContain('class="btn danger"')
    expect(withPlugins).toContain('plugin-a, plugin-b')

    const noPluginsEn = renderToStaticMarkup(
      react.createElement(MarketplaceRemoveConfirm, {
        z: text => zh('en', text),
        name: 'empty-mk',
        affected: [],
        onAccept: nop,
        onCancel: nop,
      }),
    )
    expect(noPluginsEn).toContain('Remove marketplace empty-mk?')
    expect(noPluginsEn).toContain('This cannot be undone.')
    expect(noPluginsEn).toContain('Confirm remove')
    expect(noPluginsEn).not.toMatch(/[一-鿿]/)
  })

  it('translates refreshing, events label, and channel toast strings cleanly without CJK leftovers or run-on words', () => {
    expect(zh('en', '刷新中…')).toBe('Refreshing…')
    expect(zh('en', '事件：')).toBe('Events: ')
    expect(zh('en', '已在本会话启用 telegram')).toBe('Enabled for this session: telegram')
    expect(zh('en', '新会话会默认启用 telegram')).toBe('Enabled by default for new sessions: telegram')
    expect(zh('en', '新会话不再默认启用 telegram')).toBe('No longer enabled by default for new sessions: telegram')
    expect(zh('en', '创建 CLAUDE.md')).toBe('Create CLAUDE.md')
    expect(zh('en', '已创建 CLAUDE.md')).toBe('Created CLAUDE.md')
    expect(zh('zh-Hant', '创建 CLAUDE.md')).toBe('建立 CLAUDE.md')
    expect(zh('zh-Hant', '已创建 CLAUDE.md')).toBe('已建立 CLAUDE.md')
  })
})
