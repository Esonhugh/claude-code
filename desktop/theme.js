import { readFileSync, renameSync, writeFileSync } from 'node:fs'

// The page's appearance setting (web/src/App.tsx `claude-web-theme`), as Electron's nativeTheme.themeSource.
export const THEME_MODES = ['system', 'light', 'dark']
export const isThemeMode = mode => THEME_MODES.includes(mode)

// The page's clay --bg (web/src/styles.css), shown until the page paints.
export const windowBackground = dark => (dark ? '#1f1d1a' : '#faf9f5')

/** The saved mode, or null when the file is missing, unreadable or holds something else. */
export function readSavedThemeMode(file) {
  try {
    const { theme } = JSON.parse(readFileSync(file, 'utf8'))
    return isThemeMode(theme) ? theme : null
  } catch {
    return null
  }
}

/** The saved mode; 'system' when the file is missing, unreadable or holds something else. */
export function readThemeMode(file) {
  return readSavedThemeMode(file) ?? 'system'
}

/**
 * The theme source applied before creating the first window.
 * Defaults to 'dark' when no appearance file exists yet so cold start aligns
 * with the page's default dark theme instead of flashing a bright white window.
 */
export function initialThemeMode(file) {
  return readSavedThemeMode(file) ?? 'dark'
}

export function writeThemeMode(file, mode) {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ theme: mode })}\n`)
  renameSync(tmp, file)
}

/**
 * Syncs page theme updates to Electron's nativeTheme and appearance.json.
 * On first launch with no saved appearance file, the page mounts in `'system'`
 * briefly before `/api/info` resolves to the CLI theme; skipping that single
 * transient `'system'` prevents a white flash while honoring all explicit picks.
 */
export function createThemeSync({ initialSaved, startupTheme, getNativeTheme, setNativeTheme, save }) {
  let saved = initialSaved
  let ignoreInitialSystem = initialSaved === null && startupTheme !== 'system'

  return mode => {
    if (!isThemeMode(mode)) return false
    if (ignoreInitialSystem && mode === 'system') {
      ignoreInitialSystem = false
      return false
    }
    ignoreInitialSystem = false
    if (getNativeTheme() !== mode) setNativeTheme(mode)
    if (saved !== mode) {
      saved = mode
      save(mode)
    }
    return true
  }
}
