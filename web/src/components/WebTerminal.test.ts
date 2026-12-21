import { describe, expect, it } from 'bun:test'
import type { T } from './ui'

async function loadDeps() {
  const react = await import('react')
  ;(globalThis as { React?: unknown }).React ??= react
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { translate } = await import('../i18n')
  const { renderTerminalRows, WebTerminal } = await import('./WebTerminal')
  const t = ((key, vars) => translate('en', key, vars)) as T
  return { react, renderToStaticMarkup, renderTerminalRows, WebTerminal, t }
}

describe('WebTerminal', () => {
  it('renders direct on-screen IME input without a bottom input/send form', async () => {
    const { react, renderToStaticMarkup, WebTerminal, t } = await loadDeps()
    const html = renderToStaticMarkup(
      react.createElement(WebTerminal, {
        active: false,
        sessionId: 's1',
        cwd: '/tmp/work',
        t,
      }),
    )
    expect(html).toContain('class="web-term-wrap"')
    expect(html).toContain('class="web-term-ime"')
    expect(html).toContain('class="screen web-term-screen"')
    expect(html).not.toContain('term-input')
    expect(html).not.toContain('type="submit"')
  })

  it('places the terminal cursor after trailing prompt spaces, mid-line chars, and on blank rows', async () => {
    const { react, renderToStaticMarkup, renderTerminalRows } = await loadDeps()
    const afterPrompt = renderToStaticMarkup(
      react.createElement(
        'pre',
        null,
        renderTerminalRows(
          {
            cols: 40,
            rows: 4,
            cursorX: 2,
            cursorY: 0,
            lines: [[{ text: '$' }], []],
          },
          true,
        ),
      ),
    )
    expect(afterPrompt).toContain('$ <span class="term-cursor" data-cursor="true"> </span>')

    const midLine = renderToStaticMarkup(
      react.createElement(
        'pre',
        null,
        renderTerminalRows(
          {
            cols: 40,
            rows: 4,
            cursorX: 2,
            cursorY: 0,
            lines: [[{ text: 'hello', fg: 32 }]],
          },
          true,
        ),
      ),
    )
    expect(midLine).toContain('<span class="f32">he</span>')
    expect(midLine).toContain('<span class="f32 term-cursor" data-cursor="true">l</span>')
    expect(midLine).toContain('<span class="f32">lo</span>')

    const blankRow = renderToStaticMarkup(
      react.createElement(
        'pre',
        null,
        renderTerminalRows(
          {
            cols: 40,
            rows: 4,
            cursorX: 0,
            cursorY: 1,
            lines: [[{ text: 'ok' }], []],
          },
          true,
        ),
      ),
    )
    expect(blankRow).toContain('<span>ok</span><span>\n<span class="term-cursor" data-cursor="true"> </span></span>')
  })

  it('sends pasted text strictly once even when paste bubbles from textarea to wrapper (#1773)', async () => {
    const { react, renderToStaticMarkup, WebTerminal, t } = await loadDeps()
    const { createTerminalInputHandlers } = await import('./WebTerminal')
    const sent: string[] = []
    const box = { value: '' }
    const handlers = createTerminalInputHandlers(data => sent.push(data), () => box)

    let prevented = 0
    let stopped = 0
    const pasteEvent = {
      clipboardData: { getData: (kind: string) => (kind === 'text' ? 'echo hello\n' : '') },
      preventDefault: () => {
        prevented++
      },
      stopPropagation: () => {
        stopped++
      },
    }
    handlers.onPaste(pasteEvent as never)
    expect(sent).toEqual(['echo hello\n'])
    expect(prevented).toBe(1)
    expect(stopped).toBe(1)

    // Markup only attaches paste handling without duplicate bubbling execution.
    const html = renderToStaticMarkup(
      react.createElement(WebTerminal, {
        active: false,
        sessionId: 's1',
        cwd: '/tmp/work',
        t,
      }),
    )
    expect(html).toContain('class="web-term-ime"')
  })

  it('deduplicates IME composition across both input->compositionend and compositionend->input browser orders (#1773)', async () => {
    const { createTerminalInputHandlers } = await import('./WebTerminal')

    // Order A (Chromium): compositionstart -> input (change) -> compositionend
    const sentA: string[] = []
    const boxA = { value: '' }
    const hA = createTerminalInputHandlers(data => sentA.push(data), () => boxA)
    hA.onCompositionStart()
    boxA.value = 'ni'
    hA.onChange({ currentTarget: boxA } as never)
    boxA.value = '你好'
    hA.onChange({ currentTarget: boxA } as never)
    hA.onCompositionEnd({ data: '你好', currentTarget: boxA } as never)
    expect(sentA).toEqual(['你好'])
    expect(boxA.value).toBe('')

    // Order B (WebKit / Fcitx / Dead-key): compositionstart -> compositionend -> input (change)
    const sentB: string[] = []
    const boxB = { value: '' }
    const hB = createTerminalInputHandlers(data => sentB.push(data), () => boxB)
    hB.onCompositionStart()
    hB.onCompositionEnd({ data: '~', currentTarget: boxB } as never)
    // Browser inserts committed composition text and fires input right after compositionend
    boxB.value = '~'
    hB.onChange({ currentTarget: boxB } as never)
    expect(sentB).toEqual(['~'])
    expect(boxB.value).toBe('')

    // Subsequent normal keystroke still goes through immediately
    hB.onKeyDown({
      key: '/',
      keyCode: 191,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      nativeEvent: { isComposing: false },
      currentTarget: boxB,
      preventDefault: () => {},
    } as never)
    boxB.value = '/'
    hB.onChange({ currentTarget: boxB } as never)
    expect(sentB).toEqual(['~', '/'])

    // Virtual keyboard (keyCode 229) committing a distinct character in the same tick after compositionend is not swallowed
    const sentC: string[] = []
    const boxC = { value: '' }
    const hC = createTerminalInputHandlers(data => sentC.push(data), () => boxC)
    hC.onCompositionStart()
    hC.onCompositionEnd({ data: '好', currentTarget: boxC } as never)
    hC.onKeyDown({
      key: 'Unidentified',
      keyCode: 229,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      nativeEvent: { isComposing: false },
      currentTarget: boxC,
      preventDefault: () => {},
    } as never)
    boxC.value = '!'
    hC.onChange({ currentTarget: boxC } as never)
    expect(sentC).toEqual(['好', '!'])
  })

  it('sends special keys once and ignores keydown events while IME is composing (#1773)', async () => {
    const { createTerminalInputHandlers } = await import('./WebTerminal')
    const sent: string[] = []
    const box = { value: '' }
    const h = createTerminalInputHandlers(data => sent.push(data), () => box)

    // Enter while composing is ignored so IME commit does not also send CR
    h.onCompositionStart()
    let prevented = false
    h.onKeyDown({
      key: 'Enter',
      keyCode: 229,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      nativeEvent: { isComposing: true },
      currentTarget: box,
      preventDefault: () => {
        prevented = true
      },
    } as never)
    expect(sent).toEqual([])
    expect(prevented).toBe(false)
    h.onCompositionEnd({ data: 'ls', currentTarget: box } as never)
    expect(sent).toEqual(['ls'])

    // Real Enter after composition sends \r once
    h.onKeyDown({
      key: 'Enter',
      keyCode: 13,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      nativeEvent: { isComposing: false },
      currentTarget: box,
      preventDefault: () => {
        prevented = true
      },
    } as never)
    expect(prevented).toBe(true)
    expect(sent).toEqual(['ls', '\r'])
  })
})
