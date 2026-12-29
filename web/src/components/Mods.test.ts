import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'
import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
;(globalThis as { React?: unknown }).React ??= React
import {
  buildPlacedGroups,
  canvasTabMods,
  closeCanvasTab,
  extractCombinedThemeSpec,
  isSelfFramedModTree,
  modColor,
  modPaneBackground,
  ModPaneTab,
  modRenderProps,
  ModsTab,
  modStyle,
  ModToasts,
  safeModLink,
} from './Mods'
import type { T } from './ui'

describe('Mods drawing', () => {
  it('takes terminal colour names, semantic tokens, hex and rgb, and drops anything else', () => {
    expect(modColor('cyan')).toBe('var(--mod-cyan, #1b7c83)')
    expect(modColor('redBright')).toBe('var(--mod-red, #d1242f)')
    expect(modColor('diffAddedWord')).toBe('var(--mod-green, #1a7f37)')
    expect(modColor('diffRemovedWord')).toBe('var(--mod-red, #d1242f)')
    expect(modColor('subtle')).toBe('var(--muted)')
    expect(modColor('claude')).toBe('var(--accent)')
    expect(modColor('#ff0')).toBe('#ff0')
    expect(modColor('rgb(1, 2, 3)')).toBe('rgb(1, 2, 3)')
    expect(modColor('red; background: url(x)')).toBeUndefined()
    expect(modColor('url(https://e.x/a.png)')).toBeUndefined()
    expect(modColor(3)).toBeUndefined()
  })
  it('lays a Box out in cells with shrink containment and a Text with its marks', () => {
    expect(modStyle('Box', { flexDirection: 'column', gap: 1, paddingX: 2, width: '50%', borderStyle: 'round' })).toMatchObject({
      display: 'flex',
      flexDirection: 'column',
      rowGap: '1.45em',
      paddingLeft: '2ch',
      paddingRight: '2ch',
      width: '50%',
      minWidth: 0,
      maxWidth: '100%',
      borderRadius: 8,
    })
    expect(modStyle('Box', { flexDirection: 'sideways', width: 'calc(1px)' })).toMatchObject({ flexDirection: 'row', width: undefined, minWidth: 0, maxWidth: '100%' })
    expect(modStyle('Text', { bold: true, dimColor: true, color: 'green', strikethrough: true })).toEqual({
      color: 'var(--mod-green, #1a7f37)',
      fontWeight: 600,
      textDecoration: 'line-through',
      opacity: 0.6,
    })
    expect(modStyle('Text', { inverse: true })).toMatchObject({
      background: 'var(--fg)',
      color: 'var(--on-accent, #ffffff)',
    })
  })
  it('opens only web and mail links', () => {
    expect(safeModLink('https://example.com')).toBe(true)
    expect(safeModLink('mailto:a@b.c')).toBe(true)
    expect(safeModLink('javascript:alert(1)')).toBe(false)
    expect(safeModLink('/relative')).toBe(false)
  })
})

describe('Mods canvas tabs', () => {
  it('closing the file tab keeps the Mod tabs and shows the last one, dropping the file (#934)', () => {
    expect(closeCanvasTab(['cal', 'notes'], true, 'file')).toEqual({ mods: ['cal', 'notes'], keepFile: false, show: { mod: 'notes' } })
    expect(closeCanvasTab([], true, 'file')).toEqual({ mods: [], keepFile: false, show: undefined })
  })
  it('closing a Mod tab falls back to the previous Mod tab, then the file', () => {
    expect(closeCanvasTab(['cal', 'notes'], true, { mod: 'notes' })).toEqual({ mods: ['cal'], keepFile: true, show: { mod: 'cal' } })
    expect(closeCanvasTab(['cal'], true, { mod: 'cal' })).toEqual({ mods: [], keepFile: true, show: 'file' })
    expect(closeCanvasTab(['cal'], false, { mod: 'cal' })).toEqual({ mods: [], keepFile: false, show: undefined })
  })
  it('keeps every Mod tab of the canvas mounted, including the one shown', () => {
    expect(canvasTabMods(['cal', 'notes'], { path: 'a.md' })).toEqual(['cal', 'notes'])
    expect(canvasTabMods(['cal'], { mod: 'cal' })).toEqual(['cal'])
    expect(canvasTabMods(undefined, { mod: 'notes' })).toEqual(['notes'])
  })
})

describe('AbovePrompt band chrome', () => {
  it('renders .mod-band frameless and flush above the composer without a border card', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    expect(css).toContain('.mod-band { max-width: var(--col); width: 100%; margin: 0 auto }')
    expect(css).toContain('.mod-band:not(:empty) { padding: 0; border: 0; background: transparent }')
    expect(css).toContain('.mod-band .mod-svg { display: block; width: 100%; height: auto }')
    expect(css).not.toMatch(/\.mod-band:not\(:empty\)\s*\{[^}]*1px solid/)
  })
  it('preserves multi-space alignment in .mod-view while keeping Markdown normal wrapping', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.mod-view\s*\{[^}]*white-space:\s*pre-wrap/)
    expect(css).toMatch(/\.mod-md\s*\{[^}]*white-space:\s*normal/)
    expect(css).toMatch(/\.screen\s*\{[^}]*line-height:\s*1\.2/)
    expect(css).toMatch(/\.app\.has-mod-backdrop \.feed\s*\{\s*background:\s*transparent\s*\}/)
  })
})

describe('Mods visual parity helpers', () => {
  it('maps string spacing steps and typography props in modStyle', () => {
    expect(modStyle('Box', { flexDirection: 'column', gap: 'xl', paddingX: 'md' })).toMatchObject({
      rowGap: '2.9em',
      columnGap: '4ch',
      paddingLeft: '2ch',
      paddingRight: '2ch',
    })
    expect(modStyle('Text', { weight: 'semibold', size: 'title', mono: true, tabular: true, wrap: 'truncate-end' })).toMatchObject({
      display: 'inline-block',
      maxWidth: '100%',
      fontWeight: 600,
      fontSize: '16px',
      fontFamily: 'var(--f-mono)',
      fontVariantNumeric: 'tabular-nums',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'pre',
      minWidth: 0,
    })
  })
  it('detects self-framed mod pane trees on bordered root Box', () => {
    expect(isSelfFramedModTree({ type: 'Box', props: { borderStyle: 'round' }, children: [] })).toBe(true)
    expect(isSelfFramedModTree({ type: 'Box', props: {}, children: [{ type: 'Text', children: ['plain'] }] })).toBe(false)
    expect(isSelfFramedModTree(null)).toBe(false)
  })
  it('resolves modPaneBackground for transparent, CSS colors, and unknown theme keys', () => {
    expect(modPaneBackground('transparent')).toBe('transparent')
    expect(modPaneBackground('#112233')).toBe('#112233')
    expect(modPaneBackground('cyan')).toBe('var(--mod-cyan, #1b7c83)')
    expect(modPaneBackground('composerSidebarBackground')).toBeUndefined()
    expect(modPaneBackground(undefined)).toBeUndefined()
  })
  it('sends official Mod SDK ui_render contract props for Pane, Placed, and AbovePrompt', () => {
    expect(modRenderProps('Pane', { columns: 48, rows: 20 }, { title: 'Diff' })).toEqual({
      bodyColumns: 48,
      maxRows: 20,
      title: 'Diff',
      isFocused: true,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 20 },
      view: {},
    })
    expect(modRenderProps('Placed', { columns: 72, rows: 12 })).toEqual({
      bodyColumns: 72,
      maxRows: 12,
      placement: 'inline',
      view: {},
    })
    expect(modRenderProps('AbovePrompt', { columns: 72, rows: 6 }, { isWorking: true, isCollapsed: false })).toEqual({
      bodyColumns: 72,
      maxRows: 6,
      isWorking: true,
      isCollapsed: false,
      hasSurvey: false,
    })
  })
  it('splits turns after anchored Placed cards and groups unanchored rows at the tail', () => {
    const helper = buildPlacedGroups(
      [
        { id: 'u1', kind: 'user' },
        { id: 'a1', kind: 'assistant', parts: ['p1', 'p2'] },
      ],
      [
        { id: 'card-1', requestId: 'card-1', plugin: 'demo', afterUuid: 'p2' },
        { id: 'card-2', requestId: 'card-2', plugin: 'demo' },
      ],
      () => false,
    )
    expect(helper.splitAfter('a1')).toBe(true)
    expect(helper.splitAfter('u1')).toBe(false)
    const grouped = helper.group([{ ids: ['u1'] }, { ids: ['a1'] }])
    expect(grouped.get('a1')?.map(r => r.requestId)).toEqual(['card-1'])
    expect(grouped.get('')?.map(r => r.requestId)).toEqual(['card-2'])
  })
  it('extracts glass, tint, opacity, overrideColorScheme, and glass:false in extractCombinedThemeSpec', () => {
    expect(extractCombinedThemeSpec(undefined, undefined)).toEqual({})
    expect(
      extractCombinedThemeSpec(
        {
          plugin: 'aurora',
          props: {
            overrideColorScheme: 'dark',
            backdrop: { color: '#0d1729', glass: { blur: 16, tint: '#0d1729', opacity: 0.68 } },
          },
        },
        { props: { id: 'grid-scene', isPointerHeard: true } },
      ),
    ).toEqual({
      plugin: 'aurora',
      spec: {
        overrideColorScheme: 'dark',
        plugin: 'aurora',
        backdrop: {
          id: 'grid-scene',
          color: '#0d1729',
          glass: { blur: 16, tint: '#0d1729', opacity: 0.68 },
          hearsPointer: true,
        },
      },
    })
    expect(extractCombinedThemeSpec({ props: { backdrop: { glass: false, scene: 'solid' } } }, undefined)).toEqual({
      plugin: undefined,
      spec: { backdrop: { scene: 'solid', glass: false } },
    })
  })
  it('renders ModToasts for live items only and renders ModPaneTab header with disabled Open on canvas state', () => {
    const now = Date.now()
    const html = renderToStaticMarkup(
      createElement(ModToasts, {
        toasts: [
          { id: 'expired', plugin: 'demo', text: 'Old toast', at: now - 10_000, timeoutMs: 1_000 },
          { id: 'live', plugin: 'demo', text: 'Active toast', at: now, timeoutMs: 60_000 },
        ],
      }),
    )
    expect(html).toContain('class="mod-toasts"')
    expect(html).toContain('Active toast')
    expect(html).not.toContain('Old toast')
    expect(renderToStaticMarkup(createElement(ModToasts, { toasts: [] }))).toBe('')

    const t = ((key: string) => key) as T
    const emptyMods = { panes: [], placed: [], status: {}, toasts: [], seq: {} }
    const paneHtml = renderToStaticMarkup(
      createElement(ModPaneTab, {
        pane: { id: 'diff', plugin: 'diff', title: 'Diff' },
        mods: emptyMods,
        request: async () => ({}),
        t,
      }),
    )
    expect(paneHtml).toContain('class="mods-tab mod-pane"')
    expect(paneHtml).toContain('<b>Diff</b>')
    expect(paneHtml).toContain('disabled=""')

    const multiHtml = renderToStaticMarkup(
      createElement(ModsTab, {
        mods: {
          ...emptyMods,
          status: { demo: 'running' },
          shownId: 'p2',
          panes: [
            { id: 'p1', plugin: 'a', title: 'Alpha' },
            { id: 'p2', plugin: 'b', title: 'Beta' },
          ],
        },
        t,
      }),
    )
    expect(multiHtml).toContain('class="mod-status"')
    expect(multiHtml).toContain('running')
    expect(multiHtml).toContain('class="builtin-browser-tabs mods-pane-tabs"')
    expect(multiHtml).toMatch(/aria-selected="true"[^>]*><span class="builtin-browser-tab-title">Beta<\/span><\/button>/)
    expect(multiHtml).toMatch(/class="mods-pane-slot" hidden=""><section class="mods-tab mod-pane"><header><b>Alpha</)
    expect(multiHtml).not.toMatch(/class="mods-pane-slot" hidden=""><section class="mods-tab mod-pane"><header><b>Beta</)
  })
})

describe('Mods floating workbench glass & overflow CSS invariants', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')

  it('orders -webkit-backdrop-filter before backdrop-filter so LightningCSS preserves standard blur', () => {
    const lines = css.split('\n')
    const unprefixed = lines
      .map((line, i) => ({ line: line.trim(), i }))
      .filter(({ line }) => /^backdrop-filter:/.test(line))
    expect(unprefixed.length).toBeGreaterThanOrEqual(6)
    for (const { i } of unprefixed) {
      expect(lines[i - 1]?.trim()).toMatch(/^-webkit-backdrop-filter:/)
    }
  })

  it('defines [data-mod-scheme] dark/light tokens, opaque --on-accent, and bounded Mod overflow rules', () => {
    expect(css).toContain(':root[data-mod-scheme="dark"]')
    expect(css).toContain(':root[data-mod-scheme="light"]')
    expect(css).toContain('--on-accent:')
    expect(css).toMatch(/\.btn\.primary\s*\{[^}]*color:\s*var\(--on-accent\)/)
    expect(css).toMatch(/\.send\s*\{[^}]*color:\s*var\(--on-accent\)/)
    expect(css).toContain('body.art:not(.proj) .app.wb-floating')
    expect(css).toContain('body.proj.art .app.wb-floating > .artview')
    expect(css).toMatch(/body\.art:not\(\.proj\) \.app\.wb-floating \.meta \.chip\.mono\s*\{[^}]*max-width:/)
    expect(css).not.toMatch(/body\.art:not\(\.proj\) \.app\.wb-floating \.meta \.chip\.mono\s*\{[^}]*display:\s*none/)
    expect(css).toMatch(/\.mod-toasts\s*\{[^}]*left:\s*16px[^}]*right:\s*16px[^}]*z-index:\s*4/)
    expect(css).toMatch(/\.mod-pane > \.mod-view\s*\{[^}]*overflow-x:\s*auto/)
    expect(css).toMatch(/\.mod-client\s*\{[^}]*max-width:\s*100%/)
    expect(css).not.toContain('.ctx-menu')
  })

  it('scales floating workbench tokens cleanly across short-height, tablet, FHD, and 2K/4K viewports', () => {
    expect(css).toMatch(/\.app\.wb-floating\s*\{[^}]*--wb-pvl:\s*clamp\(360px,\s*56%,\s*1240px\)/)
    expect(css).toMatch(/\.app\.wb-floating\s*\{[^}]*height:\s*100dvh;[^}]*min-height:\s*0/)
    expect(css).toContain('grid-template-columns: var(--pvl, var(--wb-pvl)) minmax(0, 1fr)')
    expect(css).toContain('@media (min-width: 1600px)')
    expect(css).toContain('@media (min-width: 2100px)')
    expect(css).toContain('@media (max-width: 960px) and (min-width: 761px)')
    expect(css).toContain('@media (max-height: 640px)')
    // Sidebar typography ladder: drawer bar (13.5px) > folder heading (12.5px) > session row (12px)
    expect(css).toMatch(/\.sessions \.sb-h > button:first-child\s*\{[^}]*font-size:\s*13\.5px/)
    expect(css).toMatch(/\.history \.proj-t b\s*\{[^}]*font-size:\s*12\.5px/)
    expect(css).toMatch(/\.history \.sess\s*\{[^}]*font-size:\s*12px/)
  })
})
