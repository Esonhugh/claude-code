import {
  type ChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type CompositionEvent as ReactCompositionEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  closeWebTerminal,
  inputWebTerminal,
  openWebTerminal,
  readWebTerminal,
  type WebTerminalSnapshot,
} from '../api'
import { parseScreen, type Screen, spanClass } from '../background'
import { tilde } from '../files'
import { useGrid } from './Mods'
import type { T } from './ui'

const POLL_MS = 150

function keyToAnsi(e: ReactKeyboardEvent<HTMLElement>): string | undefined {
  if (e.metaKey) return undefined
  if (e.ctrlKey && !e.altKey) {
    const k = e.key.toLowerCase()
    if (k === 'c' && typeof window !== 'undefined' && window.getSelection()?.toString()) return undefined
    if (k === 'v') return undefined
    if (k.length === 1 && k >= 'a' && k <= 'z') {
      return String.fromCharCode(k.charCodeAt(0) - 96)
    }
    if (e.key === '[') return '\x1b'
    if (e.key === '\\') return '\x1c'
    if (e.key === ']') return '\x1d'
    if (e.key === '_') return '\x1f'
    return undefined
  }
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1) {
    return `\x1b${e.key}`
  }
  switch (e.key) {
    case 'Enter':
      return '\r'
    case 'Backspace':
      return '\x7f'
    case 'Tab':
      return '\t'
    case 'Escape':
      return '\x1b'
    case 'ArrowUp':
      return '\x1b[A'
    case 'ArrowDown':
      return '\x1b[B'
    case 'ArrowRight':
      return '\x1b[C'
    case 'ArrowLeft':
      return '\x1b[D'
    case 'Home':
      return '\x1b[H'
    case 'End':
      return '\x1b[F'
    case 'Delete':
      return '\x1b[3~'
    case 'PageUp':
      return '\x1b[5~'
    case 'PageDown':
      return '\x1b[6~'
    default:
      return undefined
  }
}

export function renderTerminalRows(screen: Screen, showCursor: boolean): ReactNode[] {
  let lastTextRow = -1
  for (let i = 0; i < screen.lines.length; i++) {
    if (screen.lines[i]!.some(s => s.text.trim())) lastTextRow = i
  }
  const cursorY = showCursor ? Math.max(0, screen.cursorY ?? Math.max(0, lastTextRow)) : -1
  const cursorX = Math.max(0, screen.cursorX ?? 0)
  const totalRows = Math.max(screen.lines.length, showCursor ? cursorY + 1 : 1)
  const end = Math.min(totalRows, Math.max(1, lastTextRow + 1, showCursor ? cursorY + 1 : 0))

  const rows: ReactNode[] = []
  for (let row = 0; row < end; row++) {
    const line = screen.lines[row] ?? []
    if (!showCursor || row !== cursorY) {
      rows.push(
        <span key={row}>
          {row > 0 && '\n'}
          {line.map((span, i) =>
            spanClass(span) ? (
              <span key={i} className={spanClass(span)}>
                {span.text}
              </span>
            ) : (
              span.text
            ),
          )}
        </span>,
      )
      continue
    }

    const len = line.reduce((n, s) => n + s.text.length, 0)
    const cells: ReactNode[] = []
    if (cursorX >= len) {
      line.forEach((span, i) => {
        const cls = spanClass(span)
        cells.push(cls ? <span key={i} className={cls}>{span.text}</span> : span.text)
      })
      if (cursorX > len) cells.push(' '.repeat(cursorX - len))
      cells.push(
        <span key="cursor" className="term-cursor" data-cursor="true">
          {' '}
        </span>,
      )
    } else {
      let pos = 0
      line.forEach((span, i) => {
        const nextPos = pos + span.text.length
        const cls = spanClass(span)
        if (cursorX >= pos && cursorX < nextPos) {
          const local = cursorX - pos
          const before = span.text.slice(0, local)
          const ch = span.text.slice(local, local + 1) || ' '
          const after = span.text.slice(local + 1)
          if (before) cells.push(cls ? <span key={`${i}-a`} className={cls}>{before}</span> : before)
          cells.push(
            <span key={`${i}-c`} className={cls ? `${cls} term-cursor` : 'term-cursor'} data-cursor="true">
              {ch}
            </span>,
          )
          if (after) cells.push(cls ? <span key={`${i}-b`} className={cls}>{after}</span> : after)
        } else {
          cells.push(cls ? <span key={i} className={cls}>{span.text}</span> : span.text)
        }
        pos = nextPos
      })
    }

    rows.push(
      <span key={row}>
        {row > 0 && '\n'}
        {cells}
      </span>,
    )
  }
  return rows
}

/**
 * Deduplicates keyboard, IME composition (`input` before or after `compositionend`),
 * and clipboard paste events so each user input reaches the PTY strictly once.
 */
export function createTerminalInputHandlers(
  send: (data: string) => void,
  getInput?: () => { value: string } | null,
) {
  let composing = false
  let justComposedText: string | null = null
  let resetTimer: ReturnType<typeof setTimeout> | undefined

  const clearComposedGuard = () => {
    justComposedText = null
    if (resetTimer !== undefined) {
      clearTimeout(resetTimer)
      resetTimer = undefined
    }
  }

  return {
    onKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
      if (e.nativeEvent.isComposing || composing || e.keyCode === 229) return
      clearComposedGuard()
      const data = keyToAnsi(e)
      if (data === undefined) return
      e.preventDefault()
      e.currentTarget.value = ''
      send(data)
    },
    onChange(e: ChangeEvent<HTMLTextAreaElement>) {
      if (composing) return
      const val = e.currentTarget.value
      if (justComposedText !== null) {
        const duplicate = val === justComposedText
        clearComposedGuard()
        if (duplicate) {
          e.currentTarget.value = ''
          return
        }
      }
      if (!val) return
      e.currentTarget.value = ''
      send(val)
    },
    onCompositionStart() {
      clearComposedGuard()
      composing = true
    },
    onCompositionEnd(e: ReactCompositionEvent<HTMLTextAreaElement>) {
      composing = false
      const val = e.data || e.currentTarget.value
      e.currentTarget.value = ''
      if (val) {
        justComposedText = val
        resetTimer = setTimeout(clearComposedGuard, 0)
        send(val)
      }
    },
    onPaste(e: ReactClipboardEvent<HTMLElement>) {
      const text = e.clipboardData.getData('text')
      if (!text) return
      e.preventDefault()
      e.stopPropagation()
      const box = getInput?.()
      if (box) box.value = ''
      clearComposedGuard()
      send(text)
    },
    dispose() {
      clearComposedGuard()
    },
  }
}

/** Interactive shell terminal panel backed by `/api/terminals`. */
export function WebTerminal({
  active,
  sessionId,
  projectId,
  cwd,
  t,
}: {
  active: boolean
  sessionId?: string
  projectId?: string
  cwd?: string
  t: T
}) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const screenRef = useRef<HTMLPreElement | null>(null)
  const grid = useGrid(screenRef)
  const gridRef = useRef(grid)
  gridRef.current = grid

  const [hasOpened, setHasOpened] = useState(active)
  useEffect(() => {
    if (active) setHasOpened(true)
  }, [active])

  const [restartKey, setRestartKey] = useState(0)
  const [termId, setTermId] = useState<string | null>(null)
  const termIdRef = useRef<string | null>(null)
  const [snap, setSnap] = useState<WebTerminalSnapshot | null>(null)
  const [error, setError] = useState<string>()
  const [focused, setFocused] = useState(false)

  const pendingRef = useRef('')
  const flushingRef = useRef(false)

  const cwdRef = useRef(cwd)
  cwdRef.current = cwd
  const standaloneCwd = sessionId ? undefined : cwd

  useEffect(() => {
    if (!hasOpened) return
    let cancelled = false
    setSnap(null)
    setError(undefined)
    pendingRef.current = ''
    void openWebTerminal({
      ...(sessionId ? { session_id: sessionId } : {}),
      ...(projectId ? { project_id: projectId } : {}),
      ...(cwdRef.current ? { cwd: cwdRef.current } : {}),
      ...(gridRef.current ? { cols: gridRef.current.columns, rows: gridRef.current.rows } : {}),
    }).then(
      res => {
        if (cancelled) {
          void closeWebTerminal(res.id).catch(() => {})
          return
        }
        termIdRef.current = res.id
        setTermId(res.id)
        setSnap(res)
        setError(undefined)
      },
      err => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      },
    )
    return () => {
      cancelled = true
      const id = termIdRef.current
      termIdRef.current = null
      setTermId(null)
      if (id) void closeWebTerminal(id).catch(() => {})
    }
  }, [hasOpened, sessionId, projectId, standaloneCwd, restartKey])

  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())
  useEffect(() => {
    const timers = timersRef.current
    return () => {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    }
  }, [])

  const refreshSoon = useCallback((id: string) => {
    for (const delay of [35, 110]) {
      const timer = setTimeout(() => {
        timersRef.current.delete(timer)
        if (termIdRef.current !== id) return
        void readWebTerminal(id).then(
          res => {
            if (termIdRef.current === id) setSnap(res)
          },
          () => {},
        )
      }, delay)
      timersRef.current.add(timer)
    }
  }, [])

  const sendInput = useCallback(
    (payload: { data?: string; signal?: 'SIGINT' | 'SIGTERM' }) => {
      const id = termIdRef.current
      if (!id) return
      setError(undefined)
      if (payload.signal) {
        void inputWebTerminal(id, { signal: payload.signal }).then(
          res => {
            if (termIdRef.current === id) setSnap(res)
            refreshSoon(id)
          },
          err => setError(err instanceof Error ? err.message : String(err)),
        )
        return
      }
      if (!payload.data) return
      pendingRef.current += payload.data
      if (flushingRef.current) return
      flushingRef.current = true
      const flush = () => {
        const currentId = termIdRef.current
        const chunk = pendingRef.current
        pendingRef.current = ''
        if (!currentId || !chunk) {
          flushingRef.current = false
          return
        }
        void inputWebTerminal(currentId, { data: chunk }).then(
          res => {
            if (termIdRef.current === currentId) setSnap(res)
            refreshSoon(currentId)
            if (pendingRef.current) flush()
            else flushingRef.current = false
          },
          err => {
            flushingRef.current = false
            setError(err instanceof Error ? err.message : String(err))
          },
        )
      }
      flush()
    },
    [refreshSoon],
  )

  useEffect(() => {
    if (!termId || !grid || snap?.state !== 'running') return
    if (snap.cols === grid.columns && snap.rows === grid.rows) return
    void inputWebTerminal(termId, { cols: grid.columns, rows: grid.rows }).then(
      res => {
        if (termIdRef.current === termId) setSnap(res)
      },
      () => {},
    )
  }, [termId, grid, snap?.state, snap?.cols, snap?.rows])

  const running = snap?.state === 'running' || snap?.state === 'starting'

  useEffect(() => {
    if (!active || !termId || !running) return
    inputRef.current?.focus({ preventScroll: true })
  }, [active, termId, running])

  useEffect(() => {
    if (!active || !termId || !running) return
    let stopped = false
    let inFlight = false
    const poll = () => {
      if (stopped || inFlight || termIdRef.current !== termId) return
      inFlight = true
      void readWebTerminal(termId).then(
        res => {
          inFlight = false
          if (!stopped && termIdRef.current === termId) setSnap(res)
        },
        () => {
          inFlight = false
        },
      )
    }
    const initTimer = setTimeout(poll, 50)
    const timer = setInterval(poll, POLL_MS)
    return () => {
      stopped = true
      clearTimeout(initTimer)
      clearInterval(timer)
    }
  }, [active, termId, running])

  useEffect(() => {
    const el = screenRef.current
    if (!el || !active) return
    el.scrollTop = el.scrollHeight
  }, [snap?.screen, active])

  const onRestart = () => {
    const id = termIdRef.current
    termIdRef.current = null
    setTermId(null)
    if (id) void closeWebTerminal(id).catch(() => {})
    setRestartKey(k => k + 1)
  }

  const focusInput = () => {
    if (typeof window !== 'undefined' && window.getSelection()?.toString()) return
    inputRef.current?.focus({ preventScroll: true })
  }

  const sendInputRef = useRef(sendInput)
  sendInputRef.current = sendInput
  const inputHandlers = useMemo(
    () => createTerminalInputHandlers(data => sendInputRef.current({ data }), () => inputRef.current),
    [],
  )
  useEffect(() => () => inputHandlers.dispose(), [inputHandlers])

  const screen = snap ? parseScreen({ screen: snap.screen }) : undefined

  return (
    <div className="web-term">
      <div className="web-term-bar">
        <span className="mono web-term-cwd">{tilde(snap?.cwd ?? cwd ?? '') || '~'}</span>
        {snap && !running && (
          <span className="badge">{t('termExited', { code: String(snap.exit_code ?? 0) })}</span>
        )}
        <button
          type="button"
          className="btn"
          disabled={!running || !termId}
          onClick={() => {
            sendInput({ signal: 'SIGINT' })
            focusInput()
          }}
        >
          Ctrl+C
        </button>
        <button
          type="button"
          className="btn"
          disabled={!running || !termId}
          onClick={() => {
            sendInput({ data: '\x0c' })
            focusInput()
          }}
        >
          {t('termClear')}
        </button>
        <button type="button" className="btn" onClick={onRestart}>
          {t('termRestart')}
        </button>
      </div>
      {error && <div className="mod-note">{error}</div>}
      <div className={`web-term-wrap${focused ? ' focused' : ''}`} onClick={focusInput} onPaste={inputHandlers.onPaste}>
        <textarea
          ref={inputRef}
          className="web-term-ime"
          aria-label={t('termInput')}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          disabled={!!termId && !running}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={inputHandlers.onKeyDown}
          onChange={inputHandlers.onChange}
          onCompositionStart={inputHandlers.onCompositionStart}
          onCompositionEnd={inputHandlers.onCompositionEnd}
        />
        <pre ref={screenRef} className="screen web-term-screen" aria-label={t('sideUserTerminal')}>
          {screen ? renderTerminalRows(screen, running) : !snap && <span className="f90">{t('loading')}</span>}
        </pre>
      </div>
    </div>
  )
}
