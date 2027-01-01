import { describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import {
  buildAppMenuTemplate,
  buildPickDirectoryOptions,
  createExternalNavigationHandler,
  createFailOnce,
  formatSidecarFailure,
} from './shell.js'

const rolesOf = template => template.flatMap(menu => (menu.submenu ?? []).map(item => item.role).filter(Boolean))

function fakeContents(initialUrl = 'claude-app://app/') {
  const emitter = new EventEmitter()
  let windowOpenHandler = null
  return Object.assign(emitter, {
    getURL: () => initialUrl,
    setWindowOpenHandler(fn) {
      windowOpenHandler = fn
    },
    openWindow(details) {
      return windowOpenHandler?.(details)
    },
  })
}

function fakeChild(initialUrl = 'about:blank') {
  const webContents = fakeContents(initialUrl)
  let destroyed = false
  let destroyCount = 0
  return {
    webContents,
    isDestroyed: () => destroyed,
    destroy: () => {
      destroyed = true
      destroyCount++
    },
    get destroyCount() {
      return destroyCount
    },
  }
}

describe('buildAppMenuTemplate', () => {
  it('omits developer items and keeps standard Edit/View/Window roles on Linux/Windows', () => {
    const template = buildAppMenuTemplate('linux', 'Claude Code')
    expect(template.map(m => m.label)).toEqual(['File', 'Edit', 'View', 'Window'])
    const roles = rolesOf(template)
    expect(roles).not.toContain('reload')
    expect(roles).not.toContain('forceReload')
    expect(roles).not.toContain('toggleDevTools')
    for (const expected of ['quit', 'undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'resetZoom', 'zoomIn', 'zoomOut', 'minimize', 'close']) {
      expect(roles).toContain(expected)
    }
  })

  it('includes the standard macOS App menu and omits developer items', () => {
    const template = buildAppMenuTemplate('darwin', 'Claude')
    expect(template.map(m => m.label)).toEqual(['Claude', 'Edit', 'View', 'Window'])
    const roles = rolesOf(template)
    expect(roles).not.toContain('reload')
    expect(roles).not.toContain('forceReload')
    expect(roles).not.toContain('toggleDevTools')
    for (const expected of ['about', 'services', 'hide', 'quit', 'undo', 'copy', 'paste', 'selectAll', 'resetZoom', 'minimize', 'close']) {
      expect(roles).toContain(expected)
    }
  })
})

describe('buildPickDirectoryOptions', () => {
  it('always enables openDirectory and createDirectory, adding defaultPath only for non-empty strings', () => {
    expect(buildPickDirectoryOptions(undefined)).toEqual({ properties: ['openDirectory', 'createDirectory'] })
    expect(buildPickDirectoryOptions('')).toEqual({ properties: ['openDirectory', 'createDirectory'] })
    expect(buildPickDirectoryOptions(123)).toEqual({ properties: ['openDirectory', 'createDirectory'] })
    expect(buildPickDirectoryOptions('/tmp/project')).toEqual({
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: '/tmp/project',
    })
  })
})

describe('createExternalNavigationHandler', () => {
  const isAppUrl = url => url === 'claude-app://app' || url.startsWith('claude-app://app/')
  const isHttp = url => url.startsWith('http://') || url.startsWith('https://')

  it('opens an OAuth blank child URL strictly once even when both will-navigate and did-start-navigation fire', () => {
    const opened = []
    const attach = createExternalNavigationHandler({ isAppUrl, isHttp, openExternal: url => opened.push(url) })

    // Order 1: will-navigate then did-start-navigation
    const parent = fakeContents()
    attach(parent)
    expect(parent.openWindow({ url: '' })).toEqual({ action: 'allow', overrideBrowserWindowOptions: { show: false } })
    const child1 = fakeChild('about:blank')
    attach(child1.webContents)
    parent.emit('did-create-window', child1)

    let prevented = false
    child1.webContents.emit('will-navigate', { preventDefault: () => (prevented = true) }, 'https://claude.ai/oauth/1')
    child1.webContents.emit('did-start-navigation', { url: 'https://claude.ai/oauth/1', isMainFrame: true })
    expect(prevented).toBe(true)
    expect(opened).toEqual(['https://claude.ai/oauth/1'])
    expect(child1.destroyCount).toBe(1)

    // Order 2: did-start-navigation (about:blank then https) followed by will-navigate
    const child2 = fakeChild('')
    attach(child2.webContents)
    parent.emit('did-create-window', child2)

    child2.webContents.emit('did-start-navigation', { url: 'about:blank', isMainFrame: true })
    expect(child2.destroyCount).toBe(0)
    child2.webContents.emit('did-start-navigation', { url: 'https://claude.ai/oauth/2', isMainFrame: true })
    child2.webContents.emit('will-navigate', { preventDefault: () => {} }, 'https://claude.ai/oauth/2')
    expect(opened).toEqual(['https://claude.ai/oauth/1', 'https://claude.ai/oauth/2'])
    expect(child2.destroyCount).toBe(1)
  })

  it('handles direct external window.open and main-window navigations safely', () => {
    const opened = []
    const attach = createExternalNavigationHandler({ isAppUrl, isHttp, openExternal: url => opened.push(url) })
    const parent = fakeContents()
    attach(parent)

    expect(parent.openWindow({ url: 'claude-app://app/settings' })).toEqual({ action: 'allow' })
    expect(parent.openWindow({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' })
    expect(parent.openWindow({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' })
    expect(opened).toEqual(['https://example.com/docs'])

    let appPrevented = false
    parent.emit('will-navigate', { preventDefault: () => (appPrevented = true) }, 'claude-app://app/session')
    expect(appPrevented).toBe(false)

    let extPrevented = false
    parent.emit('will-navigate', { preventDefault: () => (extPrevented = true) }, 'https://example.com/out')
    expect(extPrevented).toBe(true)

    let jsPrevented = false
    parent.emit('will-navigate', { preventDefault: () => (jsPrevented = true) }, 'javascript:void(0)')
    expect(jsPrevented).toBe(true)
    expect(opened).toEqual(['https://example.com/docs', 'https://example.com/out'])
  })
})

describe('sidecar failure reporting', () => {
  it('shows the error box and exits strictly once across duplicate fail calls', () => {
    const shown = []
    const exits = []
    const fail = createFailOnce({
      showErrorBox: (title, message) => shown.push({ title, message }),
      exit: code => exits.push(code),
    })

    expect(fail('first failure')).toBe(true)
    expect(fail('second failure')).toBe(false)
    expect(shown).toEqual([{ title: 'Claude Code', message: 'first failure' }])
    expect(exits).toEqual([1])
  })

  it('formats clear startup and unexpected-exit messages with optional recent output', () => {
    const startup = formatSidecarFailure({
      kind: 'startup',
      reason: 'claude exited before it was ready (ENOENT)',
      logs: ['  ', 'could not start claude: ENOENT'],
    })
    expect(startup).toContain('could not start its background service')
    expect(startup).toContain('Details: claude exited before it was ready (ENOENT)')
    expect(startup).toContain('Recent output:\ncould not start claude: ENOENT')

    const crash = formatSidecarFailure({ kind: 'unexpected-exit', reason: 'SIGTERM', logs: [] })
    expect(crash).toContain('stopped unexpectedly (SIGTERM)')
    expect(crash).not.toContain('Recent output:')
  })
})

describe('attachBuiltinBrowserGuards (#1772)', () => {
  const isHttp = url => url.startsWith('http://') || url.startsWith('https://')

  it('allows http(s) navigations inside the isolated browser view, blocks unsafe schemes, and routes http(s) popups in-place', async () => {
    const { attachBuiltinBrowserGuards } = await import('./shell.js')
    const loaded = []
    const contents = Object.assign(fakeContents('about:blank'), {
      isDestroyed: () => false,
      loadURL: async url => {
        loaded.push(url)
      },
    })
    attachBuiltinBrowserGuards(contents, { isHttp })

    let httpPrevented = false
    contents.emit('will-navigate', { preventDefault: () => (httpPrevented = true) }, 'https://example.com/docs')
    expect(httpPrevented).toBe(false)

    for (const unsafe of ['claude-app://app/api/account', 'file:///etc/passwd', 'javascript:alert(1)']) {
      let prevented = false
      contents.emit('will-navigate', { preventDefault: () => (prevented = true) }, unsafe)
      expect(prevented).toBe(true)
      let redirectPrevented = false
      contents.emit('will-redirect', { preventDefault: () => (redirectPrevented = true) }, unsafe)
      expect(redirectPrevented).toBe(true)
    }

    expect(contents.openWindow({ url: 'https://example.com/next' })).toEqual({ action: 'deny' })
    expect(contents.openWindow({ url: 'claude-app://app/' })).toEqual({ action: 'deny' })
    await Promise.resolve()
    expect(loaded).toEqual(['https://example.com/next'])
  })
})

describe('createLocalFileResponse', () => {
  it('streams full uncapped open-ended Ranges, seeks past 2 MiB, and honors HEAD/416/404', async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { createLocalFileResponse } = await import('./shell.js')

    const dir = mkdtempSync(join(tmpdir(), 'desktop-local-file-'))
    const videoPath = join(dir, 'clip.mp4')
    const total = 3 * 1024 * 1024
    const data = Buffer.alloc(total, 0x20)
    data.write('HEAD_MARK', 0)
    data.write('PAST_2M_SEEK', 2_500_000)
    data.write('TAIL_END', total - 8)
    writeFileSync(videoPath, data)

    try {
      const meta = { file: videoPath, contentType: 'video/mp4', disposition: 'inline; filename="clip.mp4"' }

      // Open-ended Range returns full file range (never truncated at 2 MiB)
      const open = createLocalFileResponse(new Request('claude-app://app/api/files/s1?path=clip.mp4', { headers: { Range: 'bytes=0-' } }), meta)
      expect(open.status).toBe(206)
      expect(open.headers.get('content-type')).toBe('video/mp4')
      expect(open.headers.get('content-range')).toBe(`bytes 0-${total - 1}/${total}`)
      expect(open.headers.get('content-length')).toBe(String(total))
      expect(open.headers.get('accept-ranges')).toBe('bytes')
      const openBuf = Buffer.from(await open.arrayBuffer())
      expect(openBuf.byteLength).toBe(total)
      expect(openBuf.subarray(2_500_000, 2_500_012).toString()).toBe('PAST_2M_SEEK')

      // Seek past 2 MiB reads cleanly to EOF
      const seek = createLocalFileResponse(new Request('claude-app://app/api/files/s1?path=clip.mp4', { headers: { Range: 'bytes=2500000-' } }), meta)
      expect(seek.status).toBe(206)
      expect(seek.headers.get('content-range')).toBe(`bytes 2500000-${total - 1}/${total}`)
      expect(seek.headers.get('content-length')).toBe(String(total - 2_500_000))
      const seekBuf = Buffer.from(await seek.arrayBuffer())
      expect(seekBuf.subarray(0, 12).toString()).toBe('PAST_2M_SEEK')
      expect(seekBuf.subarray(seekBuf.length - 8).toString()).toBe('TAIL_END')

      // Suffix range and HEAD
      const suffix = createLocalFileResponse(new Request('claude-app://app/api/files/s1?path=clip.mp4', { headers: { Range: 'bytes=-8' } }), meta)
      expect(suffix.status).toBe(206)
      expect(await suffix.text()).toBe('TAIL_END')

      const head = createLocalFileResponse(new Request('claude-app://app/api/files/s1?path=clip.mp4', { method: 'HEAD' }), meta)
      expect(head.status).toBe(200)
      expect(head.headers.get('content-length')).toBe(String(total))
      expect(head.body).toBeNull()

      // Out-of-range returns 416; missing file returns 404
      const oob = createLocalFileResponse(new Request('claude-app://app/api/files/s1?path=clip.mp4', { headers: { Range: `bytes=${total}-` } }), meta)
      expect(oob.status).toBe(416)
      expect(oob.headers.get('content-range')).toBe(`bytes */${total}`)

      const missing = createLocalFileResponse(new Request('claude-app://app/api/files/s1?path=missing.mp4'), { file: join(dir, 'missing.mp4') })
      expect(missing.status).toBe(404)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('computeInitialWindowBounds', () => {
  it('clamps to compact laptop workArea height and scales cleanly for 1080p and 2K/4K screens', async () => {
    const { computeInitialWindowBounds } = await import('./shell.js')
    expect(computeInitialWindowBounds({ width: 1280, height: 680 })).toEqual({
      width: 1280,
      height: 680,
      minWidth: 760,
      minHeight: 540,
    })
    expect(computeInitialWindowBounds({ width: 1366, height: 728 })).toEqual({
      width: 1280,
      height: 728,
      minWidth: 760,
      minHeight: 540,
    })
    expect(computeInitialWindowBounds({ width: 1440, height: 805 })).toEqual({
      width: 1280,
      height: 805,
      minWidth: 760,
      minHeight: 540,
    })
    expect(computeInitialWindowBounds({ width: 1920, height: 1040 })).toEqual({
      width: 1360,
      height: 860,
      minWidth: 760,
      minHeight: 540,
    })
    expect(computeInitialWindowBounds({ width: 2560, height: 1400 })).toEqual({
      width: 1440,
      height: 920,
      minWidth: 760,
      minHeight: 540,
    })
    expect(computeInitialWindowBounds({ width: 1280, height: 1024 })).toEqual({
      width: 1280,
      height: 860,
      minWidth: 760,
      minHeight: 540,
    })
  })
})

describe('parseLoginShellEnv', () => {
  it('parses NUL-delimited variables after the marker and preserves baseEnv unchanged when marker is absent', async () => {
    const { parseLoginShellEnv } = await import('./shell.js')
    const base = { PATH: '/usr/bin', KEEP: '1' }
    const marker = '__CLAUDE_DESKTOP_ENV__'
    expect(parseLoginShellEnv(`banner text\n${marker}PATH=/custom/bin\0FOO=bar=baz\0`, base, marker)).toEqual({
      PATH: '/custom/bin',
      KEEP: '1',
      FOO: 'bar=baz',
    })
    expect(parseLoginShellEnv('noisy rc banner with no marker\0BROKEN=bad\0', base, marker)).toEqual(base)
  })
})
