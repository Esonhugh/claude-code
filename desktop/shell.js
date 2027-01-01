import { createReadStream, statSync } from 'node:fs'
import { basename } from 'node:path'
import { Readable } from 'node:stream'

/**
 * Pure desktop shell helpers (application menu, directory dialog options,
 * external navigation deduplication, local file Range streaming, and idempotent
 * sidecar failure reporting). Kept free of Electron imports so they can be
 * unit-tested directly with `bun test`.
 */

const LOCAL_FILE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
}

/**
 * Serves an already-authorized local file directly in the Electron main process
 * with pull-based `Readable.toWeb(createReadStream)` backpressure and full
 * uncapped RFC 9110 Range responses so `<video>` / `<audio>` seeking never hits
 * `--stdio` pipe head-of-line blocking or truncated 206 EOF.
 */
export function createLocalFileResponse(
  request,
  { file, contentType, disposition },
) {
  let size
  try {
    size = statSync(file).size
  } catch {
    return new Response(JSON.stringify({ error: 'File not found' }), {
      status: 404,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...LOCAL_FILE_SECURITY_HEADERS,
      },
    })
  }
  const headOnly = request.method === 'HEAD'
  const headers = {
    'Content-Type': contentType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Disposition':
      disposition || `inline; filename*=UTF-8''${encodeURIComponent(basename(file))}`,
    ...LOCAL_FILE_SECURITY_HEADERS,
  }
  const rangeHeader = request.headers.get('range') ?? ''
  const range = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader)
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (start > end || start >= size) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${size}`,
          ...LOCAL_FILE_SECURITY_HEADERS,
        },
      })
    }
    const body = headOnly ? null : Readable.toWeb(createReadStream(file, { start, end }))
    return new Response(body, {
      status: 206,
      headers: {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': String(end - start + 1),
      },
    })
  }
  const body = headOnly ? null : Readable.toWeb(createReadStream(file))
  return new Response(body, {
    status: 200,
    headers: {
      ...headers,
      'Content-Length': String(size),
    },
  })
}

/** Builds a streamlined cross-platform application menu without developer items. */
export function buildAppMenuTemplate(platform = process.platform, appName = 'Claude Code') {
  const isMac = platform === 'darwin'
  return [
    ...(isMac
      ? [
          {
            label: appName,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : [
          {
            label: 'File',
            submenu: [{ role: 'quit' }],
          },
        ]),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac ? [{ role: 'pasteAndMatchStyle' }] : []),
        { role: 'delete' },
        { type: 'separator' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: isMac
        ? [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }, { type: 'separator' }, { role: 'front' }]
        : [{ role: 'minimize' }, { role: 'close' }],
    },
  ]
}

/** Builds options for Electron's `dialog.showOpenDialog` directory picker. */
export function buildPickDirectoryOptions(defaultPath) {
  return {
    properties: ['openDirectory', 'createDirectory'],
    ...(typeof defaultPath === 'string' && defaultPath ? { defaultPath } : {}),
  }
}

/**
 * Attaches external-link and blank-tab OAuth handoff guards to created WebContents.
 * Blank child windows opened via `window.open('', '_blank')` / `about:blank` may fire
 * both `will-navigate` and `did-start-navigation` when pointed at an external URL;
 * a per-child idempotent handoff ensures `openExternal` runs strictly once and the
 * hidden child window is always destroyed.
 */
export function createExternalNavigationHandler({ isAppUrl, isHttp, openExternal }) {
  const blankChildHandoffs = new WeakMap()

  return contents => {
    contents.on('will-navigate', (event, url) => {
      if (isAppUrl(url)) return
      event.preventDefault()
      const handoff = blankChildHandoffs.get(contents)
      if (handoff) {
        handoff(url)
        return
      }
      if (isHttp(url)) void openExternal(url)
    })

    contents.setWindowOpenHandler(({ url }) => {
      if (isAppUrl(url)) return { action: 'allow' }
      // Sign-in opens a blank tab and then points it at the provider; that goes to the browser.
      if (url === '' || url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: { show: false } }
      if (isHttp(url)) void openExternal(url)
      return { action: 'deny' }
    })

    contents.on('did-create-window', child => {
      const initialUrl = child.webContents.getURL()
      if (initialUrl !== 'about:blank' && initialUrl !== '') return
      let handedOff = false
      const handoff = url => {
        if (!isHttp(url)) return false
        if (!handedOff) {
          handedOff = true
          void openExternal(url)
        }
        if (!child.isDestroyed()) child.destroy()
        return true
      }
      blankChildHandoffs.set(child.webContents, handoff)
      child.webContents.on('did-start-navigation', ({ url, isMainFrame }) => {
        if (!isMainFrame) return
        handoff(url)
      })
    })
  }
}

/**
 * Guards an isolated built-in browser WebContentsView: allows http(s) and about:blank
 * navigations inside the pane, blocks non-http(s) schemes (file:, claude-app:, javascript:),
 * and routes target="_blank" http(s) popups into the same view instead of spawning windows.
 */
export function attachBuiltinBrowserGuards(contents, { isHttp }) {
  const guard = (event, url) => {
    if (url === 'about:blank' || isHttp(url)) return
    event.preventDefault()
  }
  contents.on('will-navigate', guard)
  contents.on('will-redirect', guard)
  contents.setWindowOpenHandler(({ url }) => {
    if (isHttp(url)) {
      queueMicrotask(() => {
        if (!contents.isDestroyed()) void contents.loadURL(url).catch(() => {})
      })
    }
    return { action: 'deny' }
  })
}

/** Formats a clear, user-readable message when the sidecar fails to start or exits unexpectedly. */
export function formatSidecarFailure({ kind, reason, logs = [] }) {
  const headline =
    kind === 'startup'
      ? 'Claude Code could not start its background service.\n\nTry reopening the app. If the problem persists, verify your installation or reinstall Claude Code.'
      : `Claude Code's background service stopped unexpectedly (${reason}).\n\nPlease reopen the app to continue.`
  const parts = [headline]
  if (kind === 'startup' && reason) parts.push(`Details: ${reason}`)
  const output = logs.filter(line => typeof line === 'string' && line.trim()).join('\n')
  if (output) parts.push(`Recent output:\n${output}`)
  return parts.join('\n\n')
}

/** Returns an idempotent fatal-error reporter so concurrent failure paths only show one error box. */
export function createFailOnce({ showErrorBox, exit, title = 'Claude Code' }) {
  let failed = false
  return message => {
    if (failed) return false
    failed = true
    showErrorBox(title, message)
    exit(1)
    return true
  }
}

/**
 * Computes initial Electron BrowserWindow bounds scaled gracefully to the
 * primary display's usable workArea so 720p/768p/900p laptops never launch
 * clipped below the taskbar/Dock while 1080p and 2K/4K monitors get generous room.
 */
export function computeInitialWindowBounds(workArea, { minWidth = 760, minHeight = 540 } = {}) {
  const waW = Number.isFinite(workArea?.width) && workArea.width > 0 ? Math.floor(workArea.width) : 1280
  const waH = Number.isFinite(workArea?.height) && workArea.height > 0 ? Math.floor(workArea.height) : 860
  const targetW = waW >= 2200 ? 1440 : waW >= 1600 ? 1360 : 1280
  const targetH = waH >= 1200 ? 920 : 860
  const width = waW < minWidth ? waW : Math.max(minWidth, Math.min(targetW, waW))
  const height = waH < minHeight ? waH : Math.max(minHeight, Math.min(targetH, waH))
  return { width, height, minWidth, minHeight }
}

/**
 * Parses `printf '<marker>'; env -0` output from a login shell. If the shell
 * exited without emitting the marker (e.g. broken rc script), returns a copy
 * of `baseEnv` rather than slicing from index 0.
 */
export function parseLoginShellEnv(stdout, baseEnv = process.env, marker = '__CLAUDE_DESKTOP_ENV__') {
  const idx = typeof stdout === 'string' ? stdout.indexOf(marker) : -1
  if (idx === -1) return { ...baseEnv }
  const env = {}
  for (const entry of stdout.slice(idx + marker.length).split('\0')) {
    const eq = entry.indexOf('=')
    if (eq > 0) env[entry.slice(0, eq)] = entry.slice(eq + 1)
  }
  return { ...baseEnv, ...env }
}
