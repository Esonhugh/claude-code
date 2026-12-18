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
})
