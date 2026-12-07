import { describe, expect, it } from 'bun:test'
import type { ModelOption } from '../protocol'
import { taskDefaultMenu } from './ProjectDialog'

const OPENAI_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
// A ChatGPT sign-in's list: no `default` row, the coordinator's model past the first four.
const models: ModelOption[] = ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-sol', 'daybreak-blue', 'gpt-6-luna'].map(
  value => ({ value, displayName: value, effortLevels: OPENAI_LEVELS }),
)

describe('taskDefaultMenu', () => {
  it('inherit lists the coordinator model and offers its effort levels', () => {
    const menu = taskDefaultMenu(models, null, null, 'daybreak-blue', false)
    expect(menu.shown.map(c => c.value)).toEqual([null, 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-sol', 'daybreak-blue'])
    expect(menu.hidden).toBe(1)
    expect(menu.efforts).toEqual([null, ...OPENAI_LEVELS])
  })

  it('a picked model decides the effort levels', () => {
    const claude: ModelOption[] = [
      { value: 'default', displayName: 'Default', effortLevels: ['low', 'medium', 'high'] },
      { value: 'opus', displayName: 'Opus', effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    ]
    expect(taskDefaultMenu(claude, 'opus', null, undefined, false).efforts).toEqual([null, 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(taskDefaultMenu(claude, null, null, undefined, false).efforts).toEqual([null, 'low', 'medium', 'high'])
  })

  it('filters across all worker model choices including ones normally behind More models', () => {
    const filtered = taskDefaultMenu(models, null, null, 'daybreak-blue', false, 'luna')
    expect(filtered.shown.map(c => c.value)).toEqual(['gpt-6-luna'])
    expect(filtered.hidden).toBe(0)

    const empty = taskDefaultMenu(models, null, null, 'daybreak-blue', false, 'nonexistent')
    expect(empty.shown).toEqual([])
    expect(empty.hidden).toBe(0)
  })
})

describe('ProjectDialog directory picker', () => {
  it('shows Browse button next to folder input only when window.claudeDesktop.pickDirectory is available', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { ProjectDialog } = await import('./ProjectDialog')
    const { translate } = await import('../i18n')
    const render = (win: unknown) => {
      const origWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
      const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
      try {
        Object.defineProperty(globalThis, 'window', { configurable: true, value: win })
        Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
        return renderToStaticMarkup(
          react.createElement(ProjectDialog, {
            t: (key, vars) => translate('en', key, vars),
            workspace: '/tmp/proj',
            models: [],
            onSaved: () => {},
            onClose: () => {},
          }),
        )
      } finally {
        if (origWin) Object.defineProperty(globalThis, 'window', origWin)
        else Reflect.deleteProperty(globalThis, 'window')
        if (origDoc) Object.defineProperty(globalThis, 'document', origDoc)
        else Reflect.deleteProperty(globalThis, 'document')
      }
    }
    expect(render({})).not.toContain('data-pick-dir')
    expect(render({ claudeDesktop: { pickDirectory: async () => '/picked' } })).toContain('data-pick-dir')
  })
})
