import { describe, expect, it } from 'bun:test'
import { columnName, commentText, quoteLine, readingPage, safeSlideLink } from './Preview'

describe('PDF scrolling', () => {
  it('counts the page whose top has passed a third of the view as the one being read', () => {
    const tops = [0, 1000, 2000, 3000]
    expect(readingPage(tops, 0, 900)).toBe(1)
    expect(readingPage(tops.map(t => t - 800), 0, 900)).toBe(2)
    expect(readingPage(tops.map(t => t - 2900), 0, 900)).toBe(4)
  })
})

describe('comments', () => {
  it('names the file and where the pin is, as whole percentages', () => {
    expect(commentText('`/w/shot.png`', { kind: 'spot', x: 0.634, y: 0.5449 }, ' too dark ')).toBe(
      'Comment on `/w/shot.png` (pinned at 63% from the left, 54% from the top): too dark',
    )
  })
  it('adds the page for a PDF', () => {
    expect(commentText('`a.pdf`', { kind: 'spot', x: 0, y: 1, page: 3 }, 'typo')).toBe(
      'Comment on `a.pdf` (page 3, pinned at 0% from the left, 100% from the top): typo',
    )
  })
  it('names a line or a range of lines', () => {
    expect(commentText('`a.ts`', { kind: 'lines', from: 12, to: 18 }, 'x')).toBe('Comment on `a.ts` (lines 12-18): x')
    expect(commentText('`a.ts`', { kind: 'lines', from: 4, to: 4 }, 'x')).toBe('Comment on `a.ts` (line 4): x')
  })
  it('quotes selected text on one line, shortened', () => {
    expect(commentText('`r.md`', { kind: 'quote', quote: 'Big\n  title', line: 3 }, 'x')).toBe(
      'Comment on `r.md` (line 3, on "Big title"): x',
    )
    const long = commentText('`r.md`', { kind: 'quote', quote: 'a'.repeat(200) }, 'x')
    expect(long).toContain(`on "${'a'.repeat(120)}…"`)
  })
  it('names the page of text selected on a PDF page or a slide', () => {
    expect(commentText('`d.pptx`', { kind: 'quote', quote: 'Q3 revenue', page: 7 }, 'x')).toBe(
      'Comment on `d.pptx` (page 7, on "Q3 revenue"): x',
    )
  })
  it('names a cell and its sheet', () => {
    expect(commentText('`b.xlsx`', { kind: 'cell', ref: 'B3', sheet: 'Q1' }, 'x')).toBe(
      'Comment on `b.xlsx` (sheet "Q1", cell B3): x',
    )
    expect(commentText('`t.csv`', { kind: 'cell', ref: 'A1' }, 'x')).toBe('Comment on `t.csv` (cell A1): x')
  })
  it('finds the line of a quote only when the source has it once', () => {
    expect(quoteLine('# Title\n\nsome text\nmore', 'some text\nmore')).toBe(3)
    expect(quoteLine('a\nb\na', 'a')).toBeUndefined()
    expect(quoteLine('**bold** text', 'bold text')).toBeUndefined()
  })
  it('names columns the way a spreadsheet does', () => {
    expect([0, 1, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'ZZ', 'AAA'])
  })
})

describe('safeSlideLink', () => {
  it('keeps absolute web and mail links from a deck and drops the rest', () => {
    expect(safeSlideLink('https://example.com/a')).toBe(true)
    expect(safeSlideLink('http://example.com')).toBe(true)
    expect(safeSlideLink('mailto:a@example.com')).toBe(true)
    expect(safeSlideLink('javascript:alert(1)')).toBe(false)
    expect(safeSlideLink(' JavaScript:alert(1)')).toBe(false)
    expect(safeSlideLink('data:text/html,<script>1</script>')).toBe(false)
    expect(safeSlideLink('file:///etc/passwd')).toBe(false)
    expect(safeSlideLink('/api/sessions')).toBe(false)
    expect(safeSlideLink('')).toBe(false)
  })
})

describe('MediaView (#1770)', () => {
  it('renders native video and audio players with controls', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { MediaView } = await import('./Preview')
    const t = (k: string) => k

    const videoHtml = renderToStaticMarkup(
      react.createElement(MediaView, {
        kind: 'video',
        url: '/api/files/s1?path=%2Fw%2Fdemo.mp4',
        name: 'demo.mp4',
        t: t as never,
      }),
    )
    expect(videoHtml).toContain('<video')
    expect(videoHtml).toContain('controls=""')
    expect(videoHtml).toContain('playsInline=""')
    expect(videoHtml).toContain('src="/api/files/s1?path=%2Fw%2Fdemo.mp4"')

    const audioHtml = renderToStaticMarkup(
      react.createElement(MediaView, {
        kind: 'audio',
        url: '/api/files/s1?path=%2Fw%2Fsong.mp3',
        name: 'song.mp3',
        t: t as never,
      }),
    )
    expect(audioHtml).toContain('<audio')
    expect(audioHtml).toContain('controls=""')
    expect(audioHtml).toContain('song.mp3')

    const { readFileSync } = await import('node:fs')
    const previewSrc = readFileSync(new URL('./Preview.tsx', import.meta.url), 'utf8')
    expect(previewSrc).toContain("closest('input, textarea, select, video, audio, [contenteditable=\"true\"]')")
    expect(previewSrc).toContain('videoWidth === 0 && e.currentTarget.videoHeight === 0')
  })
})

describe('ImageViewer zoom and pan math (#1771)', () => {
  it('fits oversized images, preserves 1:1 on normal small images without forced 100% width stretch, and keeps tiny icons visible', async () => {
    const { fitImageScale } = await import('./Preview')
    // Normal image smaller than viewport stays at 1:1 (scale = 1), not stretched
    expect(fitImageScale(800, 600, 320, 200)).toBe(1)
    // Oversized image scales down proportionally to fit inside padded viewport
    const fitted = fitImageScale(832, 632, 1600, 1200)
    expect(fitted).toBeCloseTo(0.5, 5)
    // Tiny 1x1 pixel upscales to remain visible & clickable
    expect(fitImageScale(800, 600, 1, 1)).toBeGreaterThanOrEqual(16)
  })

  it('anchors cursor-centered zoom so the image point under the pointer does not drift', async () => {
    const { zoomImageAt, MIN_IMAGE_ZOOM, MAX_IMAGE_ZOOM } = await import('./Preview')
    const initial = { scale: 1, tx: 20, ty: -10 }
    const cursor = { x: 120, y: 50 }
    // Point on image relative to image center before zoom
    const ixBefore = (cursor.x - initial.tx) / initial.scale
    const iyBefore = (cursor.y - initial.ty) / initial.scale

    const next = zoomImageAt(initial, 2.5, cursor.x, cursor.y)
    expect(next.scale).toBe(2.5)
    const ixAfter = (cursor.x - next.tx) / next.scale
    const iyAfter = (cursor.y - next.ty) / next.scale
    expect(ixAfter).toBeCloseTo(ixBefore, 6)
    expect(iyAfter).toBeCloseTo(iyBefore, 6)

    // Clamps to min and max bounds
    expect(zoomImageAt(initial, 0.001, 0, 0).scale).toBe(MIN_IMAGE_ZOOM)
    expect(zoomImageAt(initial, 999, 0, 0).scale).toBe(MAX_IMAGE_ZOOM)
  })

  it('scales proportionally from corner and edge resize handles while keeping the opposite anchor fixed', async () => {
    const { resizeImageFromHandle, MIN_IMAGE_ZOOM, MAX_IMAGE_ZOOM } = await import('./Preview')
    const orig = { scale: 1, tx: 15, ty: -25 }
    const natural = { w: 200, h: 100 }

    // Bottom-right ('se') dragged by (+200, +100) doubles scale while top-left ('nw') stays fixed
    const nwBefore = { x: orig.tx - (natural.w * orig.scale) / 2, y: orig.ty - (natural.h * orig.scale) / 2 }
    const seNext = resizeImageFromHandle(orig, natural, 'se', 200, 100)
    expect(seNext.scale).toBeCloseTo(2, 6)
    expect(seNext.tx - (natural.w * seNext.scale) / 2).toBeCloseTo(nwBefore.x, 6)
    expect(seNext.ty - (natural.h * seNext.scale) / 2).toBeCloseTo(nwBefore.y, 6)

    // Top-left ('nw') dragged by (-100, -50) scales to 1.5x while bottom-right ('se') stays fixed
    const seBefore = { x: orig.tx + (natural.w * orig.scale) / 2, y: orig.ty + (natural.h * orig.scale) / 2 }
    const nwNext = resizeImageFromHandle(orig, natural, 'nw', -100, -50)
    expect(nwNext.scale).toBeCloseTo(1.5, 6)
    expect(nwNext.tx + (natural.w * nwNext.scale) / 2).toBeCloseTo(seBefore.x, 6)
    expect(nwNext.ty + (natural.h * nwNext.scale) / 2).toBeCloseTo(seBefore.y, 6)

    // Right edge ('e') dragged by (+100, +18) scales to 1.5x while left edge center ('w') stays fixed
    const wBefore = { x: orig.tx - (natural.w * orig.scale) / 2, y: orig.ty }
    const eNext = resizeImageFromHandle(orig, natural, 'e', 100, 18)
    expect(eNext.scale).toBeCloseTo(1.5, 6)
    expect(eNext.tx - (natural.w * eNext.scale) / 2).toBeCloseTo(wBefore.x, 6)
    expect(eNext.ty).toBeCloseTo(wBefore.y, 6)

    // Clamps extreme inward/outward drags without flipping
    expect(resizeImageFromHandle(orig, natural, 'se', -5000, -5000).scale).toBe(MIN_IMAGE_ZOOM)
    expect(resizeImageFromHandle(orig, natural, 'se', 50000, 50000).scale).toBe(MAX_IMAGE_ZOOM)
  })

  it('renders interactive zoom controls, all 8 drag resize handles, and pinnable image surface', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { ImageViewer, IMAGE_RESIZE_HANDLES } = await import('./Preview')
    const html = renderToStaticMarkup(
      react.createElement(ImageViewer, {
        src: '/api/files/s1?path=%2Fw%2Fdiagram.png',
        alt: 'diagram.png',
        t: ((k: string) => k) as never,
      }),
    )
    expect(html).toContain('class="img-viewer"')
    expect(html).toContain('aria-label="zoomOut"')
    expect(html).toContain('aria-label="zoomIn"')
    expect(html).toContain('>zoomFit<')
    expect(html).toContain('>zoomActual<')
    expect(html).toContain('draggable="false"')
    for (const h of IMAGE_RESIZE_HANDLES) {
      expect(html).toContain(`data-handle="${h.id}"`)
    }

    const { Preview } = await import('./Preview')
    const pinnableHtml = renderToStaticMarkup(
      react.createElement(Preview, {
        sessionId: 's1',
        path: '/w/diagram.png',
        t: ((k: string) => k) as never,
        onClose: () => {},
        onComment: () => {},
      }),
    )
    expect(pinnableHtml).toContain('class="pinnable context-pin"')
    expect(pinnableHtml).toContain('title="imagePinHint"')
    expect(pinnableHtml).toContain('class="img-pin-hint">imagePinHint<')
  })
})
