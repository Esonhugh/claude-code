import { type FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { parseGitHubUrl } from '../markdown/richLinks'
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

export type BrowserOpenRequest = {
  url: string
  seq: number
  newTab?: boolean
}

export type BrowserTab = {
  key: string
  address: string
  currentUrl?: string
  error?: string
  nativeState: DesktopBrowserState
  webHistory: { list: string[]; index: number; reloads: number }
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

const EMPTY_NATIVE: DesktopBrowserState = {
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: null,
}

export function createBlankBrowserTab(key: string): BrowserTab {
  return {
    key,
    address: '',
    nativeState: EMPTY_NATIVE,
    webHistory: { list: [], index: -1, reloads: 0 },
  }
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

/** Compact label for a browser tab chip: page title, GitHub PR/Issue label, host[:port], or "New tab". */
export function browserTabTitle(tab: BrowserTab, emptyLabel: string): string {
  const title = tab.nativeState.title.trim()
  if (title) return title
  if (!tab.currentUrl) return emptyLabel
  const gh = parseGitHubUrl(tab.currentUrl)
  if (gh) return gh.detail ? `${gh.label} · ${gh.detail}` : gh.label
  try {
    const u = new URL(tab.currentUrl)
    return u.port ? `${u.hostname}:${u.port}` : u.hostname
  } catch {
    return tab.currentUrl
  }
}

/**
 * Pure tab-routing helper for programmatic `openRequest` navigation:
 * deduplicates an existing tab with the same URL (unless `newTab` is requested),
 * reuses an active blank tab, or opens a fresh tab.
 */
export function applyBrowserOpenRequest(
  tabs: BrowserTab[],
  activeKey: string,
  req: { url: string; newTab?: boolean },
  nextKey: string,
): { tabs: BrowserTab[]; activeKey: string; navigateTabKey?: string; url?: string } {
  const normalized = normalizeBrowserUrl(req.url)
  if (!normalized) return { tabs, activeKey }
  if (!req.newTab) {
    const existing = tabs.find(tab => tab.currentUrl === normalized)
    if (existing) return { tabs, activeKey: existing.key }
    const activeTab = tabs.find(tab => tab.key === activeKey)
    if (activeTab && !activeTab.currentUrl) {
      return {
        tabs: tabs.map(tab =>
          tab.key === activeTab.key
            ? {
                ...tab,
                address: normalized,
                currentUrl: normalized,
                error: undefined,
                webHistory: { list: [normalized], index: 0, reloads: 0 },
              }
            : tab,
        ),
        activeKey: activeTab.key,
        navigateTabKey: activeTab.key,
        url: normalized,
      }
    }
  }
  const created: BrowserTab = {
    ...createBlankBrowserTab(nextKey),
    address: normalized,
    currentUrl: normalized,
    webHistory: { list: [normalized], index: 0, reloads: 0 },
  }
  return {
    tabs: [...tabs, created],
    activeKey: nextKey,
    navigateTabKey: nextKey,
    url: normalized,
  }
}

function hasOverlayObstruction(): boolean {
  if (typeof document === 'undefined') return false
  if (document.body.classList.contains('art') && window.matchMedia?.('(max-width: 1080px)').matches) return true
  if (document.body.classList.contains('proj') && document.body.classList.contains('art')) return true
  return Boolean(document.querySelector('.dialog, .scrim:not(.sheet-scrim), .pop'))
}

/** Multi-tab Built-in Browser pane for the right sidebar (native isolated WebContentsView per tab in Desktop; sandboxed iframe in Web). */
export function BuiltinBrowser({
  id,
  active,
  previewOrigins = [],
  openRequest,
  t,
}: {
  id: string
  active: boolean
  previewOrigins?: readonly string[]
  /** Programmatic request (e.g. clicking a hyperlink in chat) to open/focus a URL in a browser tab. */
  openRequest?: BrowserOpenRequest
  t: T
}) {
  const desktop = getDesktopBrowser()
  const viewportRef = useRef<HTMLDivElement>(null)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const inputFocusedRef = useRef(false)
  const tabSeqRef = useRef(1)
  const nextTabKey = () => `t${++tabSeqRef.current}`

  const [tabs, setTabs] = useState<BrowserTab[]>(() => [createBlankBrowserTab('t1')])
  const [activeKey, setActiveKey] = useState('t1')
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeKeyRef = useRef(activeKey)
  activeKeyRef.current = activeKey

  const activeTab = useMemo(
    () => tabs.find(tab => tab.key === activeKey) ?? tabs[0]!,
    [tabs, activeKey],
  )
  const viewId = useCallback((tabKey: string) => `${id}:${tabKey}`, [id])

  const updateTab = useCallback((tabKey: string, updater: (tab: BrowserTab) => BrowserTab) => {
    setTabs(prev => prev.map(tab => (tab.key === tabKey ? updater(tab) : tab)))
  }, [])

  // Subscribe to Electron WebContentsView state per live tab and close views when tabs close or unmount.
  const subsRef = useRef<Map<string, () => void>>(new Map())
  const ensureTabSub = useCallback(
    (key: string) => {
      if (!desktop || subsRef.current.has(key)) return
      const unsub = desktop.subscribe(viewId(key), state => {
        setTabs(prev =>
          prev.map(cur => {
            if (cur.key !== key) return cur
            const hasUrl = Boolean(state.url && state.url !== 'about:blank')
            const syncAddr = hasUrl && (activeKeyRef.current !== key || !inputFocusedRef.current)
            return {
              ...cur,
              nativeState: state,
              ...(hasUrl ? { currentUrl: state.url } : {}),
              ...(syncAddr ? { address: state.url } : {}),
            }
          }),
        )
      })
      subsRef.current.set(key, unsub)
    },
    [desktop, viewId],
  )

  useEffect(() => {
    if (!desktop) return
    const subs = subsRef.current
    const liveKeys = new Set(tabs.map(tab => tab.key))
    for (const [key, unsub] of [...subs.entries()]) {
      if (!liveKeys.has(key)) {
        unsub()
        desktop.close(viewId(key))
        subs.delete(key)
      }
    }
    for (const tab of tabs) ensureTabSub(tab.key)
  }, [desktop, tabs, viewId, ensureTabSub])

  useEffect(() => {
    if (!desktop) return
    const subs = subsRef.current
    return () => {
      for (const [key, unsub] of subs.entries()) {
        unsub()
        desktop.close(viewId(key))
      }
      subs.clear()
    }
  }, [desktop, viewId])

  // Handle programmatic link opens (e.g., clicking a GitHub or web link in chat).
  const lastOpenSeqRef = useRef(0)
  useEffect(() => {
    if (!openRequest || openRequest.seq === lastOpenSeqRef.current) return
    lastOpenSeqRef.current = openRequest.seq
    const candidateKey = `t${tabSeqRef.current + 1}`
    const result = applyBrowserOpenRequest(tabsRef.current, activeKeyRef.current, openRequest, candidateKey)
    if (result.activeKey === candidateKey) tabSeqRef.current += 1
    setTabs(result.tabs)
    setActiveKey(result.activeKey)
    if (desktop && result.navigateTabKey && result.url) {
      const targetKey = result.navigateTabKey
      ensureTabSub(targetKey)
      void desktop.navigate(viewId(targetKey), result.url).then(
        ok => {
          if (!ok) updateTab(targetKey, cur => ({ ...cur, error: t('previewFailed') }))
        },
        err =>
          updateTab(targetKey, cur => ({
            ...cur,
            error: err instanceof Error ? err.message : String(err),
          })),
      )
    }
  }, [openRequest, desktop, viewId, ensureTabSub, updateTab, t])

  const syncBounds = useCallback(() => {
    if (!desktop) return
    const el = viewportRef.current
    const obstructed = !active || !el || hasOverlayObstruction()
    const r = !obstructed && el ? el.getBoundingClientRect() : undefined
    const validRect = Boolean(r && r.width >= 4 && r.height >= 4)
    for (const tab of tabsRef.current) {
      const show =
        tab.key === activeTab.key &&
        !obstructed &&
        validRect &&
        Boolean(tab.currentUrl) &&
        !tab.nativeState.error &&
        !tab.error
      desktop.setBounds(
        viewId(tab.key),
        show && r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null,
      )
    }
  }, [desktop, viewId, active, activeTab.key, activeTab.currentUrl, activeTab.nativeState.error, activeTab.error])

  useLayoutEffect(() => {
    syncBounds()
  }, [syncBounds])

  useEffect(() => {
    if (!desktop) return
    if (!active || !activeTab.currentUrl) {
      for (const tab of tabsRef.current) desktop.setBounds(viewId(tab.key), null)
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
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(syncBounds) : undefined
    // Watch layout shell class/style changes (sidebar/panel collapse or column drag) without subtree:true on .feed.
    mo?.observe(appShell, { attributes: true, attributeFilter: ['class', 'style'] })
    const bodyMo =
      typeof MutationObserver !== 'undefined' && appShell !== document.body
        ? new MutationObserver(syncBounds)
        : undefined
    // Portaled .dialog/.pop/.ctxpop mount directly on document.body outside .app.
    bodyMo?.observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'] })
    window.addEventListener('resize', syncBounds)
    window.addEventListener('scroll', syncBounds, true)
    return () => {
      ro?.disconnect()
      mo?.disconnect()
      bodyMo?.disconnect()
      window.removeEventListener('resize', syncBounds)
      window.removeEventListener('scroll', syncBounds, true)
      for (const tab of tabsRef.current) desktop.setBounds(viewId(tab.key), null)
    }
  }, [desktop, viewId, active, activeTab.key, activeTab.currentUrl, syncBounds])

  const navigate = (rawInput: string, targetKey = activeTab.key) => {
    const normalized = normalizeBrowserUrl(rawInput)
    if (!normalized) return
    updateTab(targetKey, cur => {
      const prefix = cur.webHistory.list.slice(0, cur.webHistory.index + 1)
      const nextHistory =
        prefix.at(-1) === normalized
          ? { ...cur.webHistory, reloads: cur.webHistory.reloads + 1 }
          : { list: [...prefix, normalized], index: prefix.length, reloads: cur.webHistory.reloads }
      return {
        ...cur,
        address: normalized,
        currentUrl: normalized,
        error: undefined,
        webHistory: desktop ? cur.webHistory : nextHistory,
      }
    })
    if (desktop) {
      void desktop.navigate(viewId(targetKey), normalized).then(
        ok => {
          if (!ok) updateTab(targetKey, cur => ({ ...cur, error: t('previewFailed') }))
        },
        err =>
          updateTab(targetKey, cur => ({
            ...cur,
            error: err instanceof Error ? err.message : String(err),
          })),
      )
    }
  }

  const createNewTab = () => {
    const key = nextTabKey()
    setTabs(prev => [...prev, createBlankBrowserTab(key)])
    setActiveKey(key)
    requestAnimationFrame(() => {
      urlInputRef.current?.focus()
      urlInputRef.current?.select()
    })
  }

  const closeTab = (key: string) => {
    const curTabs = tabsRef.current
    if (curTabs.length <= 1) {
      const freshKey = nextTabKey()
      setTabs([createBlankBrowserTab(freshKey)])
      setActiveKey(freshKey)
      requestAnimationFrame(() => urlInputRef.current?.focus())
      return
    }
    const idx = curTabs.findIndex(tab => tab.key === key)
    const remaining = curTabs.filter(tab => tab.key !== key)
    setTabs(remaining)
    if (activeKeyRef.current === key) {
      const next = remaining[Math.min(Math.max(0, idx), remaining.length - 1)]!
      setActiveKey(next.key)
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    navigate(activeTab.address, activeTab.key)
  }

  const canGoBack = desktop ? activeTab.nativeState.canGoBack : activeTab.webHistory.index > 0
  const canGoForward = desktop
    ? activeTab.nativeState.canGoForward
    : activeTab.webHistory.index >= 0 && activeTab.webHistory.index < activeTab.webHistory.list.length - 1

  const goBack = () => {
    if (desktop) {
      desktop.action(viewId(activeTab.key), 'back')
      return
    }
    updateTab(activeTab.key, cur => {
      if (cur.webHistory.index <= 0) return cur
      const nextIndex = cur.webHistory.index - 1
      const nextUrl = cur.webHistory.list[nextIndex]!
      return { ...cur, currentUrl: nextUrl, address: nextUrl, webHistory: { ...cur.webHistory, index: nextIndex } }
    })
  }

  const goForward = () => {
    if (desktop) {
      desktop.action(viewId(activeTab.key), 'forward')
      return
    }
    updateTab(activeTab.key, cur => {
      if (cur.webHistory.index >= cur.webHistory.list.length - 1) return cur
      const nextIndex = cur.webHistory.index + 1
      const nextUrl = cur.webHistory.list[nextIndex]!
      return { ...cur, currentUrl: nextUrl, address: nextUrl, webHistory: { ...cur.webHistory, index: nextIndex } }
    })
  }

  const reloadOrStop = () => {
    if (desktop) {
      desktop.action(viewId(activeTab.key), activeTab.nativeState.loading ? 'stop' : 'reload')
      return
    }
    if (activeTab.currentUrl) {
      updateTab(activeTab.key, cur => ({
        ...cur,
        webHistory: { ...cur.webHistory, reloads: cur.webHistory.reloads + 1 },
      }))
    }
  }

  const webFrameUrl = useMemo(() => {
    if (desktop || !activeTab.currentUrl || typeof location === 'undefined') return undefined
    return previewTarget(activeTab.currentUrl, { uiOrigin: location.origin, origins: previewOrigins })
  }, [desktop, activeTab.currentUrl, previewOrigins])

  const displayError = activeTab.error ?? activeTab.nativeState.error ?? undefined
  const emptyTabTitle = t('browserNewTabTitle')

  return (
    <div className="builtin-browser">
      <div className="builtin-browser-tabs" role="tablist" aria-label={t('sideBrowser')}>
        {tabs.map(tab => {
          const isSelected = tab.key === activeTab.key
          const label = browserTabTitle(tab, emptyTabTitle)
          return (
            <div
              key={tab.key}
              className={`builtin-browser-tab${isSelected ? ' active' : ''}`}
              onAuxClick={e => {
                if (e.button === 1) {
                  e.preventDefault()
                  closeTab(tab.key)
                }
              }}
            >
              <button
                type="button"
                role="tab"
                className="builtin-browser-tab-btn"
                aria-selected={isSelected}
                title={tab.currentUrl ?? label}
                onClick={() => setActiveKey(tab.key)}
              >
                {desktop && tab.nativeState.loading && <span className="spin" aria-hidden="true" />}
                <span className="builtin-browser-tab-title">{label}</span>
              </button>
              <button
                type="button"
                className="builtin-browser-tab-close"
                aria-label={t('closeBrowserTab', { title: label })}
                title={t('closeBrowserTab', { title: label })}
                onClick={e => {
                  e.stopPropagation()
                  closeTab(tab.key)
                }}
              >
                ×
              </button>
            </div>
          )
        })}
        <button
          type="button"
          className="builtin-browser-newtab"
          aria-label={t('browserNewTab')}
          title={t('browserNewTab')}
          onClick={createNewTab}
        >
          +
        </button>
      </div>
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
          aria-label={desktop && activeTab.nativeState.loading ? t('browserStop') : t('reload')}
          title={desktop && activeTab.nativeState.loading ? t('browserStop') : t('reload')}
          disabled={!activeTab.currentUrl}
          onClick={reloadOrStop}
        >
          {desktop && activeTab.nativeState.loading ? '×' : '↻'}
        </button>
        <input
          ref={urlInputRef}
          className="builtin-browser-url mono"
          type="text"
          value={activeTab.address}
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
          onChange={e => updateTab(activeTab.key, cur => ({ ...cur, address: e.target.value }))}
        />
        {activeTab.currentUrl &&
          (desktop ? (
            <button
              type="button"
              className="btn"
              aria-label={t('openNewTab')}
              title={t('openNewTab')}
              onClick={() => desktop.action(viewId(activeTab.key), 'external')}
            >
              ↗
            </button>
          ) : (
            <a
              className="btn"
              href={activeTab.currentUrl}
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
        {!activeTab.currentUrl ? (
          <div className="builtin-browser-empty">
            <p className="preview-note">{t('browserEmpty')}</p>
          </div>
        ) : displayError ? (
          <div className="builtin-browser-empty" role="alert">
            <p className="preview-note">{displayError}</p>
          </div>
        ) : desktop ? null : webFrameUrl ? (
          <iframe
            key={`${activeTab.key}:${webFrameUrl}#${activeTab.webHistory.reloads}`}
            className="builtin-browser-frame"
            title={webFrameUrl}
            src={webFrameUrl}
            sandbox="allow-scripts allow-forms allow-popups allow-same-origin"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="builtin-browser-empty">
            <p className="preview-note">{t('browserWebBlocked')}</p>
            <a className="btn primary" href={activeTab.currentUrl} target="_blank" rel="noopener noreferrer">
              {t('openNewTab')}
            </a>
          </div>
        )}
      </div>
    </div>
  )
}
