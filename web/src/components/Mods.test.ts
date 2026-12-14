import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'
import { canvasTabMods, closeCanvasTab, isSelfFramedModTree, modColor, modPaneBackground, modStyle, safeModLink } from './Mods'

describe('Mods drawing', () => {
  it('takes terminal colour names, hex and rgb, and drops anything else', () => {
    expect(modColor('cyan')).toBe('var(--mod-cyan, #1b7c83)')
    expect(modColor('redBright')).toBe('var(--mod-red, #d1242f)')
    expect(modColor('#ff0')).toBe('#ff0')
    expect(modColor('rgb(1, 2, 3)')).toBe('rgb(1, 2, 3)')
    expect(modColor('red; background: url(x)')).toBeUndefined()
    expect(modColor('url(https://e.x/a.png)')).toBeUndefined()
    expect(modColor(3)).toBeUndefined()
  })
  it('lays a Box out in cells and a Text with its marks', () => {
    expect(modStyle('Box', { flexDirection: 'column', gap: 1, paddingX: 2, width: '50%', borderStyle: 'round' })).toMatchObject({
      display: 'flex',
      flexDirection: 'column',
      rowGap: '1.45em',
      paddingLeft: '2ch',
      paddingRight: '2ch',
      width: '50%',
      borderRadius: 8,
    })
    expect(modStyle('Box', { flexDirection: 'sideways', width: 'calc(1px)' })).toMatchObject({ flexDirection: 'row', width: undefined })
    expect(modStyle('Text', { bold: true, dimColor: true, color: 'green', strikethrough: true })).toEqual({
      color: 'var(--mod-green, #1a7f37)',
      fontWeight: 600,
      textDecoration: 'line-through',
      opacity: 0.6,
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
})
