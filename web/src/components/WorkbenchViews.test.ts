import { describe, expect, it } from 'bun:test'
import { createElement } from 'react'
import * as react from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CUSTOMIZATION_TABS, CustomizationView, isCustomizationTab } from './CustomizationView'
import { ScheduleView } from './ScheduleView'
import type { T } from './ui'

;(globalThis as { React?: unknown }).React ??= react
const t = ((key: string) => key) as T
const nop = () => {}

describe('CustomizationView (#1807)', () => {
  it('renders all 7 left-rail customization tabs and validates tab ids', () => {
    expect(CUSTOMIZATION_TABS).toEqual(['plugins', 'mcp', 'skills', 'hooks', 'mods', 'channels', 'memory'])
    expect(isCustomizationTab('plugins')).toBe(true)
    expect(isCustomizationTab('channels')).toBe(true)
    expect(isCustomizationTab('unknown')).toBe(false)

    const html = renderToStaticMarkup(
      createElement(CustomizationView, {
        t,
        lang: 'en',
        tab: 'mcp',
        onTab: nop,
        onUseSkill: nop,
        onOpenSession: nop,
      }),
    )
    expect(html).toContain('cust-view')
    for (const id of CUSTOMIZATION_TABS) {
      expect(html).toContain(`data-cust-tab="${id}"`)
    }
    expect(html).toMatch(/data-cust-tab="mcp"[^>]*aria-selected="true"/)
  })
})

describe('ScheduleView (#1807)', () => {
  it('renders the full-canvas schedule workbench header and create trigger', () => {
    const html = renderToStaticMarkup(
      createElement(ScheduleView, {
        t,
        lang: 'en',
        workspace: '/work/demo',
        onRunNow: nop,
      }),
    )
    expect(html).toContain('sched-view')
    expect(html).toContain('navSchedule')
    expect(html).toContain('schedNew')
  })
})
