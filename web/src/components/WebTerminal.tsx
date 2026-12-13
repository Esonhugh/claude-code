import {
  type ClipboardEvent as ReactClipboardEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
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
import { parseScreen, spanClass } from '../background'
import { tilde } from '../files'
import { useGrid } from './Mods'
import type { T } from './ui'

const POLL_MS = 250

function keyToAnsi(e: ReactKeyboardEvent<HTMLPreElement>): string | undefined {
  if (e.metaKey) return undefined
  if (e.ctrlKey && !e.altKey) {
    const k = e.key.toLowerCase()
    if (k === 'c' && typeof window !== 'undefined' && window.getSelection()?.toString()) return undefined
    if (k === 'v') return undefined
    if (k.length === 1 && k >= 'a' && k <= 'z') {
      return String.fromCharCode(k.charCodeAt(0) - 96)
    }
    return undefined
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
    default:
      if (e.key.length === 1 && !e.altKey) return e.key
      return undefined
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
  const [cmd, setCmd] = useState('')

  const pendingRef = useRef('')
  const flushingRef = useRef(false)

  useEffect(() => {
    if (!hasOpened) return
    let cancelled = false
    setSnap(null)
    setError(undefined)
    pendingRef.current = ''
    void openWebTerminal({
      ...(sessionId ? { session_id: sessionId } : {}),
      ...(projectId ? { project_id: projectId } : {}),
      ...(cwd ? { cwd } : {}),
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
  }, [hasOpened, sessionId, projectId, cwd, restartKey])

  const sendInput = useCallback(
    (payload: { data?: string; signal?: 'SIGINT' | 'SIGTERM' }) => {
      const id = termIdRef.current
      if (!id) return
      setError(undefined)
      if (payload.signal) {
        void inputWebTerminal(id, { signal: payload.signal }).then(
          res => setSnap(res),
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
    [],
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

  const onKeyDown = (e: ReactKeyboardEvent<HTMLPreElement>) => {
    const data = keyToAnsi(e)
    if (data === undefined) return
    e.preventDefault()
    sendInput({ data })
  }

  const onPaste = (e: ReactClipboardEvent<HTMLPreElement>) => {
    const text = e.clipboardData.getData('text')
    if (!text) return
    e.preventDefault()
    sendInput({ data: text })
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!running && termId) return
    sendInput({ data: `${cmd}\r` })
    setCmd('')
    screenRef.current?.focus()
  }

  const screen = snap ? parseScreen({ screen: snap.screen }) : undefined
  const lines = (() => {
    if (!screen) return []
    let end = screen.lines.length
    while (end > 0 && !screen.lines[end - 1]!.some(s => s.text.trim())) end--
    return screen.lines.slice(0, Math.max(1, end))
  })()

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
          onClick={() => sendInput({ signal: 'SIGINT' })}
        >
          Ctrl+C
        </button>
        <button
          type="button"
          className="btn"
          disabled={!running || !termId}
          onClick={() => sendInput({ data: '\x0c' })}
        >
          {t('termClear')}
        </button>
        <button type="button" className="btn" onClick={onRestart}>
          {t('termRestart')}
        </button>
      </div>
      {error && <div className="mod-note">{error}</div>}
      <pre
        ref={screenRef}
        className="screen web-term-screen"
        tabIndex={0}
        aria-label={t('sideUserTerminal')}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      >
        {lines.length > 0
          ? lines.map((line, row) => (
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
              </span>
            ))
          : !snap && <span className="f90">{t('loading')}</span>}
      </pre>
      <form className="term-input" onSubmit={submit}>
        <input
          value={cmd}
          onChange={e => setCmd(e.target.value)}
          placeholder="$ ..."
          aria-label={t('termInput')}
        />
        <button className="btn" type="submit" disabled={!running && !!termId}>
          {t('send')}
        </button>
      </form>
    </div>
  )
}
