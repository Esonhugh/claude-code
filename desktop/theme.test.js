import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createThemeSync, initialThemeMode, isThemeMode, readSavedThemeMode, readThemeMode, windowBackground, writeThemeMode } from './theme.js'

let dir
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})
const file = () => {
  dir = mkdtempSync(join(tmpdir(), 'claude-desktop-theme-'))
  return join(dir, 'appearance.json')
}

describe('theme', () => {
  it('accepts only the page modes', () => {
    for (const mode of ['system', 'light', 'dark']) expect(isThemeMode(mode)).toBe(true)
    for (const mode of ['auto', 'Dark', '', undefined, null, 1, {}]) expect(isThemeMode(mode)).toBe(false)
  })

  it('reads back what was written, without leaving a temporary file', () => {
    const path = file()
    writeThemeMode(path, 'dark')
    expect(readThemeMode(path)).toBe('dark')
    writeThemeMode(path, 'light')
    expect(readThemeMode(path)).toBe('light')
    expect(readdirSync(dir)).toEqual(['appearance.json'])
  })

  it('falls back to system for a missing, corrupt or unknown file', () => {
    const path = file()
    expect(readThemeMode(path)).toBe('system')
    writeFileSync(path, '{not json')
    expect(readThemeMode(path)).toBe('system')
    writeFileSync(path, '{"theme":"auto"}')
    expect(readThemeMode(path)).toBe('system')
    writeFileSync(path, 'null')
    expect(readThemeMode(path)).toBe('system')
  })

  it('defaults initialThemeMode to dark until an appearance is saved, then respects the saved mode', () => {
    const path = file()
    expect(readSavedThemeMode(path)).toBeNull()
    expect(initialThemeMode(path)).toBe('dark')
    writeFileSync(path, '{not json')
    expect(readSavedThemeMode(path)).toBeNull()
    expect(initialThemeMode(path)).toBe('dark')
    writeThemeMode(path, 'light')
    expect(readSavedThemeMode(path)).toBe('light')
    expect(initialThemeMode(path)).toBe('light')
    writeThemeMode(path, 'system')
    expect(readSavedThemeMode(path)).toBe('system')
    expect(initialThemeMode(path)).toBe('system')
  })

  it('skips only the transient initial system sync on cold start, then persists and applies explicit picks', () => {
    let native = 'dark'
    const nativeChanges = []
    const saves = []
    const sync = createThemeSync({
      initialSaved: null,
      startupTheme: 'dark',
      getNativeTheme: () => native,
      setNativeTheme: mode => {
        native = mode
        nativeChanges.push(mode)
      },
      save: mode => saves.push(mode),
    })

    // First mount before /api/info returns sends 'system' — ignored to avoid a white flash.
    expect(sync('system')).toBe(false)
    expect(native).toBe('dark')
    expect(nativeChanges).toEqual([])
    expect(saves).toEqual([])

    // /api/info resolves to 'dark' — persists appearance.json even though native is already dark.
    expect(sync('dark')).toBe(true)
    expect(nativeChanges).toEqual([])
    expect(saves).toEqual(['dark'])

    // Subsequent explicit user pick of 'system' is applied and saved immediately.
    expect(sync('auto')).toBe(false)
    expect(sync('system')).toBe(true)
    expect(native).toBe('system')
    expect(nativeChanges).toEqual(['system'])
    expect(saves).toEqual(['dark', 'system'])
  })

  it('matches the page background', () => {
    expect(windowBackground(false)).toBe('#faf9f5')
    expect(windowBackground(true)).toBe('#1f1d1a')
  })
})
