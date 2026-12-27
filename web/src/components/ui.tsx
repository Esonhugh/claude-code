import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MessageKey } from '../i18n'

export type T = (key: MessageKey, vars?: Record<string, string>) => string

/** The pixel crab from the prototype's sidebar head and start page. */
export function Clawd() {
  return (
    <svg className="clawd" viewBox="0 0 9 6" shapeRendering="crispEdges" aria-hidden="true">
      <g fill="#d97757">
        <rect x="1" y="0" width="7" height="1" />
        <rect x="1" y="1" width="1" height="1" />
        <rect x="3" y="1" width="3" height="1" />
        <rect x="7" y="1" width="1" height="1" />
        <rect x="0" y="2" width="9" height="1" />
        <rect x="1" y="3" width="7" height="1" />
        <rect x="1" y="4" width="1" height="1" />
        <rect x="3" y="4" width="1" height="1" />
        <rect x="5" y="4" width="1" height="1" />
        <rect x="7" y="4" width="1" height="1" />
      </g>
    </svg>
  )
}

export function SendIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
    </svg>
  )
}

export function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`chev-svg${open ? ' open' : ''}`}
      viewBox="0 0 12 12"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.25 2.5 7.75 6 4.25 9.5" />
    </svg>
  )
}

export function SessionChatIcon() {
  return (
    <svg
      className="sess-ico"
      viewBox="0 0 14 14"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 3.25h9a1 1 0 0 1 1 1v4.75a1 1 0 0 1-1 1H6.25L3.5 12v-2h-1a1 1 0 0 1-1-1V4.25a1 1 0 0 1 1-1Z" />
    </svg>
  )
}

type ClaudeDesktopBridge = {
  pickDirectory?: (defaultPath?: string) => Promise<string | null>
  setTheme?: (mode: 'system' | 'light' | 'dark') => void
}

/** True inside the Electron desktop app (preload exposes `window.claudeDesktop`). */
export const isDesktop = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as { claudeDesktop?: unknown }).claudeDesktop)

/** True when the desktop preload exposes the native directory picker. */
export const canPickDirectory = (): boolean =>
  typeof window !== 'undefined' &&
  typeof (window as { claudeDesktop?: ClaudeDesktopBridge }).claudeDesktop?.pickDirectory === 'function'

/** Opens the desktop native directory picker when available; returns null otherwise or on cancel. */
export function pickDirectory(defaultPath?: string): Promise<string | null> {
  const fn =
    typeof window !== 'undefined'
      ? (window as { claudeDesktop?: ClaudeDesktopBridge }).claudeDesktop?.pickDirectory
      : undefined
  return fn ? fn(defaultPath).catch(() => null) : Promise.resolve(null)
}

/**
 * Permission modes as the TUI names them (`label`), plus locale keys (`labelKey`
 * for the full label and `shortKey` for compact containers) and descriptions.
 */
export const MODES: {
  key: string
  mark: string
  label: string
  labelKey: MessageKey
  shortKey: MessageKey
  desc: MessageKey
}[] = [
  { key: 'default', mark: '○', label: 'manual mode on', labelKey: 'modeDefault', shortKey: 'modeShortDefault', desc: 'modeDescDefault' },
  { key: 'acceptEdits', mark: '⏵⏵', label: 'accept edits on', labelKey: 'modeAcceptEdits', shortKey: 'modeShortAcceptEdits', desc: 'modeDescAcceptEdits' },
  { key: 'plan', mark: '⏸', label: 'plan mode on', labelKey: 'modePlan', shortKey: 'modeShortPlan', desc: 'modeDescPlan' },
  { key: 'auto', mark: '⏵⏵', label: 'auto mode on', labelKey: 'modeAuto', shortKey: 'modeShortAuto', desc: 'modeDescAuto' },
  { key: 'bypassPermissions', mark: '⏵⏵', label: 'bypass permissions on', labelKey: 'modeBypass', shortKey: 'modeShortBypass', desc: 'modeDescBypass' },
]

export const modeOf = (key: string | undefined) => MODES.find(m => m.key === key) ?? MODES[0]!

/** The modes to offer: plan mode only when settings allow it (`planModeAvailable`) or it is on, and auto mode only when the model supports it or it is on. */
export const offeredModes = (plan: boolean | undefined, key?: string, auto = true) =>
  MODES.filter(m => (m.key !== 'plan' || plan || key === 'plan') && (m.key !== 'auto' || auto || key === 'auto'))

/** Next mode for Shift+Tab, as the TUI cycles. */
export const nextMode = (key: string | undefined, plan?: boolean, auto = true) => {
  const modes = offeredModes(plan, undefined, auto)
  return modes[(modes.indexOf(modeOf(key)) + 1) % modes.length]!.key
}

/**
 * Space a `.pop` menu gives its sticky `.mm-effort` footer: `scroll-padding-bottom` so scrolling
 * a row into view clears the sticky footer, or `short: true` to unstick the footer when sticking
 * it would leave less than four model rows (~140px) visible.
 */
export function menuFooterSpace(
  menuHeight: number,
  footerHeight: number,
): { short: boolean; scrollPaddingBottom: string } {
  if (footerHeight <= 0) return { short: false, scrollPaddingBottom: '' }
  if (menuHeight < footerHeight + 140) return { short: true, scrollPaddingBottom: '' }
  return { short: false, scrollPaddingBottom: `${footerHeight + 6}px` }
}

/**
 * A `.footbtn` with its `.pop` menu: one open at a time, closed by Esc or a
 * click outside.
 */
export function FootMenu({
  button,
  buttonClass = '',
  buttonProps,
  menuClass = 'pop footmenu',
  wrapId,
  right,
  fixed,
  label,
  children,
}: {
  button: ReactNode
  buttonClass?: string
  buttonProps?: Record<string, string | undefined>
  menuClass?: string
  wrapId?: string
  right?: boolean
  /** Placed against the viewport, on the side with more room: a scrolling box (a dialog body) would clip it. */
  fixed?: boolean
  label?: string
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<CSSProperties>()
  useLayoutEffect(() => {
    if (!open || !fixed) return
    const update = () => {
      const r = wrap.current?.querySelector('.footbtn')?.getBoundingClientRect()
      if (!r) return
      const above = r.top - 8
      const below = window.innerHeight - r.bottom - 8
      const up = above >= below
      const isModelMenu = Boolean(menuRef.current?.querySelector('.mm-effort, .mm-list'))
      setPlace({
        position: 'fixed',
        zIndex: 35,
        ...(right ? { left: 'auto', right: window.innerWidth - r.right } : { left: r.left, right: 'auto' }),
        ...(up ? { top: 'auto', bottom: window.innerHeight - r.top + 6 } : { bottom: 'auto', top: r.bottom + 6 }),
        maxHeight: Math.min(isModelMenu ? 310 : 440, Math.max(0, (up ? above : below) - 6)),
      })
    }
    const onScroll = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) update()
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, fixed, right])
  useLayoutEffect(() => {
    const menu = open ? menuRef.current : null
    if (!menu) return
    const sync = () => {
      const footer = menu.querySelector<HTMLElement>('.mm-effort')
      const { short, scrollPaddingBottom } = menuFooterSpace(menu.clientHeight, footer?.offsetHeight ?? 0)
      if (short) menu.dataset.short = ''
      else delete menu.dataset.short
      if (menu.style.scrollPaddingBottom !== scrollPaddingBottom) {
        menu.style.scrollPaddingBottom = scrollPaddingBottom
      }
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(menu)
    const footer = menu.querySelector<HTMLElement>('.mm-effort')
    if (footer) ro.observe(footer)
    return () => ro.disconnect()
  }, [open, place])
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (!wrap.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        // Focus inside the menu would be lost when it unmounts.
        if (wrap.current?.contains(document.activeElement) || menuRef.current?.contains(document.activeElement)) {
          wrap.current?.querySelector<HTMLElement>('.footbtn')?.focus()
        }
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])
  const menuEl = open ? (
    <div className={`${menuClass}${right ? ' right' : ''}`} role="menu" ref={menuRef} style={fixed ? place : undefined}>
      {children(() => setOpen(false))}
    </div>
  ) : null
  return (
    <div className={`footwrap${right ? ' right' : ''}`} id={wrapId} ref={wrap}>
      <button
        type="button"
        className={`footbtn ${buttonClass}`.trim()}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen(!open)}
        {...buttonProps}
      >
        {button}
      </button>
      {menuEl && (fixed && typeof document !== 'undefined' ? createPortal(menuEl, document.body) : menuEl)}
    </div>
  )
}

export function readStored<V>(key: string, fallback: V): V {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as V) : fallback
  } catch {
    return fallback
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Not persisted; fine for a per-browser convenience.
  }
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

/** How far the conversation is from auto-compact (the threshold, not the window). */
export function compactHint(t: T, total: number, threshold: number, fmt: (n: number) => string): string {
  return total < threshold ? t('compactIn', { n: fmt(threshold - total) }) : t('compactDue')
}

/**
 * Whether a feed keeps following new output after a scroll event. Scroll events arrive a frame
 * late, after more of a reply may have rendered: only scrolling up (the reader's own move)
 * unsticks, and reaching the bottom sticks again.
 */
export function followScroll(
  el: { scrollHeight: number; scrollTop: number; clientHeight: number },
  following: boolean,
  lastTop: { current: number },
): boolean {
  const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40
  const up = el.scrollTop < lastTop.current - 1
  lastTop.current = el.scrollTop
  return atEnd || (following && !up)
}

/** Pins a scrolling feed to its bottom and syncs `lastTop` so subsequent scroll events do not misread a shorter feed as an upward scroll. */
export function scrollToEnd(
  el: { scrollHeight: number; scrollTop: number },
  lastTop: { current: number },
): void {
  el.scrollTop = el.scrollHeight
  lastTop.current = el.scrollTop
}
