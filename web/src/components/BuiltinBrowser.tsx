import { type FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { previewTarget } from '../webPreview'
import type { T } from './ui'

export type DesktopBrowserState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error: string | null
}

type DesktopBrowserBridge = {
  navigate: (id: string, url: string) => Promise<boolean>
  setBounds: (id: string, bounds: { x: number; y: number; width: number; height: number } | null) => void
  action: (id: string, act: 'back' | 'forward' | 'reload' | 'stop' | 'external') => void
  close: (id: string) => void
  subscribe: (id: string, fn: (state: DesktopBrowserState) => void) => () => void
}

function getDesktopBrowser(): DesktopBrowserBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as { claudeDesktop?: { browser?: DesktopBrowserBridge } }).claudeDesktop?.browser
}

/**
 * Normalizes a user-entered browser address (`:3000`, `5173`, `localhost:8080`,
 * `example.com/docs`, or full `http(s)://...`) into an `http:` or `https:` URL,
 * rejecting credentials and unsafe schemes (`javascript:`, `file:`, `claude-app:`).
 */
export function normalizeBrowserUrl(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let candidate = trimmed
  if (/^:\d{1,5}(?:[/?#]|$)/.test(trimmed)) {
    candidate = `http://localhost${trimmed}`
  } else if (/^\d{2,5}$/.test(trimmed)) {
    const port = Number(trimmed)
    if (port < 1 || port > 65535) return undefined
    candidate = `http://localhost:${port}`
  } else if (
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) &&
    !/^(?:javascript|vbscript|data|blob|about|file|mailto|tel|claude-app):/i.test(trimmed)
  ) {
    const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?#]|$)/i.test(trimmed)
    candidate = `${local ? 'http' : 'https'}://${trimmed}`
  }
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (parsed.username || parsed.password) return undefined
  return parsed.href
}

function hasOverlayObstruction(): boolean {
  if (typeof document === 'undefined') return false
  if (document.body.classList.contains('art') && window.matchMedia?.('(max-width: 1080px)').matches) return true
  if (document.body.classList.contains('proj') && document.body.classList.contains('art')) return true
  return Boolean(document.querySelector('.dialog, .scrim:not(.sheet-scrim), .pop'))
}

/** Built-in Browser pane for the right sidebar (native isolated WebContentsView in Desktop; sandboxed iframe in Web). */
export function BuiltinBrowser({
  id,
  active,
  previewOrigins = [],
  t,
}: {
  id: string
  active: boolean
  previewOrigins?: readonly string[]
  t: T
}) {
  const desktop = getDesktopBrowser()
  const viewportRef = useRef<HTMLDivElement>(null)
  const inputFocusedRef = useRef(false)
  const [address, setAddress] = useState('')
  const [currentUrl, setCurrentUrl] = useState<string>()
  const [error, setError] = useState<string>()

  // Native Desktop state pushed from Electron WebContentsView
  const [nativeState, setNativeState] = useState<DesktopBrowserState>({
    url: '',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    error: null,
  })

  // Web-mode iframe history stack
  const [webHistory, setWebHistory] = useState<{ list: string[]; index: number; reloads: number }>({
    list: [],
    index: -1,
    reloads: 0,
  })

  useEffect(() => {
    if (!desktop) return
    const unsub = desktop.subscribe(id, state => {
      setNativeState(state)
      if (state.url && state.url !== 'about:blank') {
        setCurrentUrl(state.url)
        if (!inputFocusedRef.current) setAddress(state.url)
      }
    })
    return () => {
      unsub()
      desktop.close(id)
    }
  }, [desktop, id])

  const syncBounds = useCallback(() => {
    if (!desktop) return
    const el = viewportRef.current
    if (!active || !currentUrl || nativeState.error || !el || hasOverlayObstruction()) {
      desktop.setBounds(id, null)
      return
    }
    const r = el.getBoundingClientRect()
    if (r.width < 4 || r.height < 4) {
      desktop.setBounds(id, null)
      return
    }
    desktop.setBounds(id, { x: r.left, y: r.top, width: r.width, height: r.height })
  }, [desktop, id, active, currentUrl, nativeState.error])

  useLayoutEffect(() => {
    syncBounds()
  }, [syncBounds])

  useEffect(() => {
    if (!desktop) return
    if (!active || !currentUrl) {
      desktop.setBounds(id, null)
      return
    }
    const el = viewportRef.current
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncBounds) : undefined
    if (el && ro) {
      ro.observe(el)
      const appRoot = el.closest('.app')
      if (appRoot) ro.observe(appRoot)
    }
    const appShell = el?.closest('.app') ?? document.body
    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(syncBounds)
        : undefined
    // Watch layout shell class/style changes (sidebar/panel collapse or column drag) without subtree:true on .feed.
    mo?.observe(appShell, { attributes: true, attributeFilter: ['class', 'style'] })
    window.addEventListener('resize', syncBounds)
    window.addEventListener('scroll', syncBounds, true)
    return () => {
      ro?.disconnect()
      mo?.disconnect()
      window.removeEventListener('resize', syncBounds)
      window.removeEventListener('scroll', syncBounds, true)
      desktop.setBounds(id, null)
    }
  }, [desktop, id, active, currentUrl, syncBounds])

  const navigate = (rawInput: string) => {
    const normalized = normalizeBrowserUrl(rawInput)
    if (!normalized) return
    setError(undefined)
    setAddress(normalized)
    setCurrentUrl(normalized)
    if (desktop) {
      void desktop.navigate(id, normalized).then(
        ok => {
          if (!ok) setError(t('previewFailed'))
        },
        err => setError(err instanceof Error ? err.message : String(err)),
      )
      return
    }
    setWebHistory(prev => {
      const prefix = prev.list.slice(0, prev.index + 1)
      if (prefix.at(-1) === normalized) return { ...prev, reloads: prev.reloads + 1 }
      return { list: [...prefix, normalized], index: prefix.length, reloads: prev.reloads }
    })
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    navigate(address)
  }

  const canGoBack = desktop ? nativeState.canGoBack : webHistory.index > 0
  const canGoForward = desktop ? nativeState.canGoForward : webHistory.index >= 0 && webHistory.index < webHistory.list.length - 1

  const goBack = () => {
    if (desktop) {
      desktop.action(id, 'back')
      return
    }
    setWebHistory(prev => {
      if (prev.index <= 0) return prev
      const nextIndex = prev.index - 1
      const nextUrl = prev.list[nextIndex]!
      setCurrentUrl(nextUrl)
      setAddress(nextUrl)
      return { ...prev, index: nextIndex }
    })
  }

  const goForward = () => {
    if (desktop) {
      desktop.action(id, 'forward')
      return
    }
    setWebHistory(prev => {
      if (prev.index >= prev.list.length - 1) return prev
      const nextIndex = prev.index + 1
      const nextUrl = prev.list[nextIndex]!
      setCurrentUrl(nextUrl)
      setAddress(nextUrl)
      return { ...prev, index: nextIndex }
    })
  }

  const reloadOrStop = () => {
    if (desktop) {
      desktop.action(id, nativeState.loading ? 'stop' : 'reload')
      return
    }
    if (currentUrl) setWebHistory(prev => ({ ...prev, reloads: prev.reloads + 1 }))
  }

  const webFrameUrl = useMemo(() => {
    if (desktop || !currentUrl || typeof location === 'undefined') return undefined
    return previewTarget(currentUrl, { uiOrigin: location.origin, origins: previewOrigins })
  }, [desktop, currentUrl, previewOrigins])

  const displayError = error ?? nativeState.error ?? undefined

  return (
    <div className="builtin-browser">
      <form className="builtin-browser-bar" onSubmit={onSubmit}>
        <button
          type="button"
          className="btn"
          aria-label={t('browserBack')}
          title={t('browserBack')}
          disabled={!canGoBack}
          onClick={goBack}
        >
          ‹
        </button>
        <button
          type="button"
          className="btn"
          aria-label={t('browserForward')}
          title={t('browserForward')}
          disabled={!canGoForward}
          onClick={goForward}
        >
          ›
        </button>
        <button
          type="button"
          className="btn"
          aria-label={desktop && nativeState.loading ? t('browserStop') : t('reload')}
          title={desktop && nativeState.loading ? t('browserStop') : t('reload')}
          disabled={!currentUrl}
          onClick={reloadOrStop}
        >
          {desktop && nativeState.loading ? '×' : '↻'}
        </button>
        <input
          className="builtin-browser-url mono"
          type="text"
          value={address}
          aria-label={t('browserUrlPh')}
          placeholder={t('browserUrlPh')}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onFocus={() => {
            inputFocusedRef.current = true
          }}
          onBlur={() => {
            inputFocusedRef.current = false
          }}
          onChange={e => setAddress(e.target.value)}
        />
        {currentUrl &&
          (desktop ? (
            <button
              type="button"
              className="btn"
              aria-label={t('openNewTab')}
              title={t('openNewTab')}
              onClick={() => desktop.action(id, 'external')}
            >
              ↗
            </button>
          ) : (
            <a
              className="btn"
              href={currentUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('openNewTab')}
              title={t('openNewTab')}
            >
              ↗
            </a>
          ))}
      </form>
      <div ref={viewportRef} className="builtin-browser-viewport">
        {!currentUrl ? (
          <div className="builtin-browser-empty">
            <p className="preview-note">{t('browserEmpty')}</p>
          </div>
        ) : displayError ? (
          <div className="builtin-browser-empty" role="alert">
            <p className="preview-note">{displayError}</p>
          </div>
        ) : desktop ? null : webFrameUrl ? (
          <iframe
            key={`${webFrameUrl}#${webHistory.reloads}`}
            className="builtin-browser-frame"
            title={webFrameUrl}
            src={webFrameUrl}
            sandbox="allow-scripts allow-forms allow-popups allow-same-origin"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="builtin-browser-empty">
            <p className="preview-note">{t('browserWebBlocked')}</p>
            <a className="btn primary" href={currentUrl} target="_blank" rel="noopener noreferrer">
              {t('openNewTab')}
            </a>
          </div>
        )}
      </div>
    </div>
  )
}
