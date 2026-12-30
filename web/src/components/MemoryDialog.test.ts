import { expect, test } from 'bun:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryResults, emptyPreview, matchRanges, snippetParts } from './MemoryDialog'

;(globalThis as { React?: unknown }).React ??= React

test('matchRanges finds every word of a multi-word query, case-insensitively', () => {
  const text = '記憶 uses SQLite; 搜索 the sqlite index'
  expect(matchRanges(text, '搜索 sqlite 記憶').map(([a, b]) => text.slice(a, b))).toEqual(['記憶', 'SQLite', '搜索', 'sqlite'])
  expect(matchRanges(text, '')).toEqual([])
  expect(matchRanges('sqlite', 'sql sqlite').map(([a, b]) => b - a)).toEqual([6])
})

test('snippetParts takes the match by offset, not by brackets in the text', () => {
  const snippet = '- [[release]](release.md) see [DB]'
  expect(snippetParts({ snippet, match: [3, 12] })).toEqual(['- [', 'release', '](release.md) see [DB]'])
  expect(snippetParts({ snippet: 'no match [x]' })).toEqual(['no match [x]', '', ''])
})

test('emptyPreview says a missing or empty file has no text, instead of a blank pane', () => {
  expect(emptyPreview({ missing: true, body: '' })).toBe('此文件还不存在。')
  expect(emptyPreview({ body: ' \n' })).toBe('此文件为空。')
  expect(emptyPreview({ body: '# rules' })).toBeUndefined()
})

test('MemoryResults omits empty memview when no memory file matches and shows loading while searching', () => {
  const z = (text: string) => text
  const noop = () => {}
  const baseProps = {
    z,
    q: '搜索',
    eff: 'all' as const,
    hits: [],
    tHits: [],
    m: undefined,
    searching: false,
    title: (x: { title: string }) => x.title,
    snippet: (x: { where: string }) => x.where,
    previewQuery: '搜索',
    onSelect: noop,
    onOpenSession: noop,
  }

  const emptyHtml = renderToStaticMarkup(React.createElement(MemoryResults, baseProps))
  expect(emptyHtml).toContain('没有匹配的结果。')
  expect(emptyHtml).toContain('grid-template-columns:minmax(0, 1fr)')
  expect(emptyHtml).not.toContain('class="memview"')

  const loadingHtml = renderToStaticMarkup(React.createElement(MemoryResults, { ...baseProps, searching: true }))
  expect(loadingHtml).toContain('加载中…')
  expect(loadingHtml).not.toContain('没有匹配的结果。')
  expect(loadingHtml).not.toContain('class="memview"')
})

test('MemoryResults renders session hit title instead of raw UUID and shows memview only with a selected memory file', () => {
  const z = (text: string) => text
  const noop = () => {}
  const sessionOnlyHtml = renderToStaticMarkup(
    React.createElement(MemoryResults, {
      z,
      q: '搜索',
      eff: 'session',
      hits: [],
      tHits: [{ session: '11111111-2222-4333-8444-555555555555', title: '排查记忆搜索问题', snippet: '排查[搜索]问题', match: [2, 6] }],
      m: undefined,
      searching: false,
      title: (x: { title: string }) => x.title,
      snippet: (x: { where: string }) => x.where,
      previewQuery: '搜索',
      onSelect: noop,
      onOpenSession: noop,
    }),
  )
  expect(sessionOnlyHtml).toContain('排查记忆<mark>搜索</mark>问题')
  expect(sessionOnlyHtml).toContain('data-memhit="11111111-2222-4333-8444-555555555555"')
  expect(sessionOnlyHtml).not.toContain('>11111111-2222-4333-8444-555555555555<')
  expect(sessionOnlyHtml).not.toContain('class="memview"')

  const memFile = { id: 'a0', kind: 'auto' as const, title: 'note', where: '~/.claude/note.md', body: '這裡使用搜尋功能' }
  const withMemHtml = renderToStaticMarkup(
    React.createElement(MemoryResults, {
      z,
      q: '搜索',
      eff: 'all',
      hits: [memFile],
      tHits: [],
      m: memFile,
      searching: false,
      title: (x: { title: string }) => x.title,
      snippet: (x: { where: string }) => x.where,
      previewQuery: '搜尋',
      onSelect: noop,
      onOpenSession: noop,
    }),
  )
  expect(withMemHtml).toContain('class="memview"')
  expect(withMemHtml).toContain('這裡使用<mark>搜尋</mark>功能')
})

test('MemoryResults renders Create CLAUDE.md button only for missing user or project files', () => {
  const z = (text: string) => text
  const noop = () => {}
  const missingProject = {
    id: 'f1',
    kind: 'project' as const,
    title: 'CLAUDE.md',
    where: '~/proj/CLAUDE.md',
    body: '',
    missing: true,
  }
  const html = renderToStaticMarkup(
    React.createElement(MemoryResults, {
      z,
      q: '',
      eff: 'memory',
      hits: [missingProject],
      tHits: [],
      m: missingProject,
      searching: false,
      title: x => x.title,
      snippet: x => x.where,
      previewQuery: '',
      onSelect: noop,
      onCreate: noop,
    }),
  )
  expect(html).toContain('data-mem-create="project"')
  expect(html).toContain('创建 CLAUDE.md')

  const missingAuto = { ...missingProject, id: 'a1', kind: 'auto' as const }
  const autoHtml = renderToStaticMarkup(
    React.createElement(MemoryResults, {
      z,
      q: '',
      eff: 'memory',
      hits: [missingAuto],
      tHits: [],
      m: missingAuto,
      searching: false,
      title: x => x.title,
      snippet: x => x.where,
      previewQuery: '',
      onSelect: noop,
      onCreate: noop,
    }),
  )
  expect(autoHtml).not.toContain('data-mem-create=')
})
