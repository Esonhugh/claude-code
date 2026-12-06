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
})
