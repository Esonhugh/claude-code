import { describe, expect, it } from 'bun:test'
import { createElement } from 'react'
import * as react from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CUSTOMIZATION_TABS, CustomizationView, isCustomizationTab } from './CustomizationView'
import { ScheduleView } from './ScheduleView'
import { Sidebar } from './Sidebar'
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

describe('Sidebar flat Projects grouping (#1807)', () => {
  it('renders location groups directly under Projects without nested sub-headers and distinguishes Coordinator vs normal rows by icon', () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        t,
        lang: 'en',
        open: true,
        uiName: 'Claude',
        onBrandIconError: nop,
        env: { version: '2.1.302' },
        history: [
          { id: 's-local', title: 'Normal chat', cwd: '/work/repo', lastModified: 10 },
          { id: 's-coord', title: 'Coord session', cwd: '/work/repo', lastModified: 11 },
          { id: 's-idle', title: 'Idle repo chat', cwd: '/work/other', lastModified: 7 },
          { id: 's-ssh', title: 'SSH chat', cwd: '/srv/app', sshHost: 'gpu-01', lastModified: 9 },
          { id: 's-temp', title: 'Quick chat', cwd: '/tmp/web/temp/chat-1', lastModified: 12 },
        ],
        historyMore: false,
        folders: {},
        running: { 's-local': true },
        coordinatorSessions: { 's-coord': true },
        view: 's-idle',
        tempRoot: '/tmp/web/temp',
        searchRef: { current: null },
        onNew: nop,
        onOpen: nop,
        onPatched: nop,
        onDeleted: nop,
        onMore: nop,
        onDialog: nop,
        onSessionConfig: nop,
        account: null,
        projects: [
          {
            id: 'p1',
            name: 'Gateway Refactor',
            cwd: '/work/repo',
            instructions: '',
            coordinator_session_id: 'c1',
            coordinator_model: null,
            worker_model: null,
            worker_effort: null,
            permission_mode: 'default',
            created_at: 20,
            updated_at: 20,
            archived_at: null,
            running: false,
          },
        ],
        onProject: nop,
        onNewProject: nop,
        onProjectSettings: nop,
        onProjectChanged: nop,
        archivedProjects: [],
        onProjectRestored: nop,
      }),
    )
    // No redundant nested Coordinator or Folders & Hosts sub-sections
    expect(html).not.toContain('data-section="coord"')
    expect(html).not.toContain('data-section="dirs"')
    // Drawer headers (Projects / Recent Conversation) stay clean without decorative icons
    expect(html).not.toContain('class="sb-h-ico"')
    // Exactly one New project "+" button
    expect(html.match(/aria-label="newProject"/g)?.length).toBe(1)
    // Only local folders and SSH hosts appear under Projects
    expect(html).toContain('<b>SSH · gpu-01</b>')
    expect(html).toContain('<b>repo</b>')
    // Compact non-truncated version subtitle
    expect(html).toContain('v2.1.302 · web')
    // Coordinator project & coordinator session render four-squares icon; normal chat renders chat icon
    expect(html).toContain('Gateway Refactor')
    expect(html).toContain('pjico-svg')
    expect(html).toContain('sess-ico')
    // Running session keeps leading chat icon and puts the green live dot at the trailing end (.sess-trail)
    expect(html).toContain('<span class="sess-trail" aria-hidden="true"><span class="live"></span></span>')
    // Live folder renders green open folder state; currently viewed folder renders active open state
    expect(html).toContain('data-live="true"')
    expect(html).toContain('proj-loc-ico live')
    expect(html).toContain('data-active="true"')
    expect(html).toContain('proj-loc-ico active')
    // Local folder "+" opens a 2-option menu (New conversation / New Coordinator project)
    expect(html).toMatch(/class="proj-new"[^>]*aria-haspopup="menu"/)
  })
})

describe('Fix 3 UI/portal/overlay contracts', () => {
  it('observes document.body childList in BuiltinBrowser so portaled dialogs hide native WebContentsView', async () => {
    const { readFileSync } = await import('fs')
    const { join } = await import('path')
    const src = readFileSync(join(import.meta.dir, 'BuiltinBrowser.tsx'), 'utf8')
    expect(src).toMatch(/observe\(document\.body,\s*\{[^}]*childList:\s*true/)
  })

  it('portals .flash toasts, .tl-card, and .quote-pop out of backdrop-filter containers and hides collapsed sidebar search from Tab order', async () => {
    const { readFileSync } = await import('fs')
    const { join } = await import('path')
    for (const file of ['ScheduleView.tsx', 'CustomizationView.tsx', 'Dialogs.tsx']) {
      expect(readFileSync(join(import.meta.dir, file), 'utf8')).toMatch(/createPortal\([\s\S]*className="flash"/)
    }
    expect(readFileSync(join(import.meta.dir, 'ProjectView.tsx'), 'utf8')).toMatch(/createPortal\([\s\S]*className="tl-card"/)
    expect(readFileSync(join(import.meta.dir, 'ProjectView.tsx'), 'utf8')).toContain('onDoubleClick')
    expect(readFileSync(join(import.meta.dir, 'Message.tsx'), 'utf8')).toMatch(/createPortal\([\s\S]*className="quote-pop"/)
    expect(readFileSync(join(import.meta.dir, 'Sidebar.tsx'), 'utf8')).toContain('tabIndex={showSearchInput ? 0 : -1}')
  })

  it('hides Move to project for SSH sessions in Sidebar and warns/disables local overrides in SessionConfig', async () => {
    const { readFileSync } = await import('fs')
    const { join } = await import('path')
    const sidebar = readFileSync(join(import.meta.dir, 'Sidebar.tsx'), 'utf8')
    expect(sidebar).toMatch(/!entry\.sshHost\s*&&[\s\S]{0,320}moveToProject/)
    const cfg = readFileSync(join(import.meta.dir, 'SessionConfig.tsx'), 'utf8')
    expect(cfg).toContain('cfgSshNotice')
    expect(cfg).toContain('sshHost')
  })
})
