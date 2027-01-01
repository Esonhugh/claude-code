import { expect, it } from 'bun:test'
import { listWorkspaceTree } from '../api'
import { WorkspaceFiles } from './WorkspaceFiles'
import type { T } from './ui'

it('renders no branch while inactive; selecting it mounts only the root', async () => {
  const react = await import('react')
  ;(globalThis as { React?: unknown }).React ??= react
  const { renderToStaticMarkup } = await import('react-dom/server')
  const render = (active: boolean) => renderToStaticMarkup(react.createElement(WorkspaceFiles, { scope: { kind: 'project', id: 'test' }, active, t: (key => key) as T }))
  expect(render(false)).toBe('')
  expect(render(true)).toContain('role="status">loading')
  expect(render(true)).not.toContain('workspace-directory')
})

it('isolates the cache by project, session and lifecycle, but not by tab activation', () => {
  const t = ((key: string) => key) as T
  const select = (kind: 'project' | 'session', id: string, active: boolean, sessionMode?: string) =>
    WorkspaceFiles({ scope: { kind, id }, active, sessionMode, t })?.key
  expect(select('project', 'a', true)).toBe('project:a')
  expect(select('project', 'b', true)).toBe('project:b')
  expect(select('session', 'a', true, 'live')).toBe('session:a:live')
  expect(select('session', 'a', false, 'live')).toBe('session:a:live')
  expect(select('session', 'a', true, 'readonly')).toBe('session:a:readonly')
  expect(select('session', 'b', true, 'live')).toBe('session:b:live')
  expect(WorkspaceFiles({ active: true, t })).toBeNull()
})

it('requests a project-scoped directory and forwards cancellation', async () => {
  const original = globalThis.fetch
  const controller = new AbortController()
  const entries = [{ name: 'readme.md', type: 'file' as const }]
  try {
    globalThis.fetch = Object.assign(async (url: string, init: RequestInit) => {
      expect(url).toBe('/api/projects/project-id/tree?dir=one%2Ftwo%20words')
      expect(init.signal).toBe(controller.signal)
      return Response.json({ entries, truncated: true })
    }, { preconnect: original.preconnect }) as typeof fetch
    expect(await listWorkspaceTree({ kind: 'project', id: 'project-id' }, 'one/two words', controller.signal)).toEqual({ entries, truncated: true })
  } finally {
    globalThis.fetch = original
  }
})


it('keeps the Composer key intact and provides the right tab and startup directory copy in all locales', async () => {
  for (const [lang, original] of [['en', 'Workspace files'], ['zh-Hans', '工作区文件'], ['zh-Hant', '工作區檔案']]) {
    const source = await Bun.file(new URL(`../locales/${lang}.json`, import.meta.url)).text()
    const messages = JSON.parse(source) as Record<string, string>
    expect(messages.workspaceFiles).toBe(original)
    for (const key of ['workspaceFiles', 'workspaceFilesTab', 'workspaceTreeStartupCwd', 'workspaceFilesUnavailable', 'workspaceFilesError', 'workspaceFilesEmpty', 'workspaceFilesTruncated']) {
      expect(source.match(new RegExp(`^  "${key}":`, 'gm'))).toHaveLength(1)
      expect(messages[key]).toBeTruthy()
    }
  }
})

it('renders clickable file buttons when cwd and onOpenFile are provided, and plain list items otherwise', async () => {
  const react = await import('react')
  ;(globalThis as { React?: unknown }).React ??= react
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { Branch } = await import('./WorkspaceFiles')
  const cache = new Map([
    [
      '',
      {
        entries: [
          { name: 'src', type: 'directory' as const },
          { name: 'README.md', type: 'file' as const },
          { name: 'app.test.ts', type: 'file' as const },
          { name: 'app.ts', type: 'file' as const },
        ],
        truncated: false,
      },
    ],
  ])
  const clickable = renderToStaticMarkup(
    react.createElement(Branch, {
      scope: { kind: 'session', id: 's1' },
      cache,
      cwd: '/repo',
      onOpenFile: () => {},
      dir: '',
      t: (key => key) as T,
    }),
  )
  expect(clickable).toMatch(/<button type="button" class="workspace-file-btn" title="README\.md"><svg[^>]*data-icon="markdown"[^>]*>.*<\/svg><bdi>README\.md<\/bdi><\/button>/)
  expect(clickable).toContain('data-icon="folder"')
  expect(clickable).toContain('data-icon="ts-test"')
  expect(clickable).toContain('data-icon="ts"')

  const plain = renderToStaticMarkup(
    react.createElement(Branch, {
      scope: { kind: 'session', id: 's1' },
      cache,
      cwd: '/repo',
      dir: '',
      t: (key => key) as T,
    }),
  )
  expect(plain).toMatch(/<li class="workspace-file"><svg[^>]*data-icon="markdown"[^>]*>.*<\/svg><bdi>README\.md<\/bdi><\/li>/)
  expect(plain).not.toContain('workspace-file-btn')
})

it('expires cached directory stamps by TTL or revision and prunes removed subdirectories without touching sibling prefixes', async () => {
  const {
    WORKSPACE_CACHE_TTL_MS,
    isWorkspaceCacheFresh,
    pruneStaleWorkspaceCache,
    sameProjectTree,
    workspaceActivityKey,
  } = await import('./WorkspaceFiles')

  expect(isWorkspaceCacheFresh(undefined, 0, 1_000)).toBe(false)
  expect(isWorkspaceCacheFresh({ at: 1_000, revision: 0 }, 0, 1_000 + WORKSPACE_CACHE_TTL_MS - 1)).toBe(true)
  expect(isWorkspaceCacheFresh({ at: 1_000, revision: 0 }, 0, 1_000 + WORKSPACE_CACHE_TTL_MS)).toBe(false)
  expect(isWorkspaceCacheFresh({ at: 1_000, revision: 0 }, 1, 1_100)).toBe(false)

  const empty = { entries: [], truncated: false }
  const cache = new Map([
    ['', { entries: [{ name: 'src', type: 'directory' as const }, { name: 'src-other', type: 'directory' as const }], truncated: false }],
    ['src', { entries: [{ name: 'components', type: 'directory' as const }, { name: 'old', type: 'directory' as const }], truncated: false }],
    ['src/components', empty],
    ['src/old', empty],
    ['src/old/nested', empty],
    ['src-other', empty],
  ])
  const stamps = new Map([...cache.keys()].map(k => [k, { at: 1_000, revision: 1 }]))

  // `src/old` was deleted while `src/components` and sibling `src-other` remain.
  pruneStaleWorkspaceCache(cache, stamps, 'src', {
    entries: [
      { name: 'components', type: 'directory' },
      { name: 'old', type: 'file' }, // converted from directory to file: old subdir cache must still be evicted
    ],
    truncated: false,
  })
  expect([...cache.keys()].sort()).toEqual(['', 'src', 'src-other', 'src/components'])
  expect([...stamps.keys()].sort()).toEqual(['', 'src', 'src-other', 'src/components'])

  // Root refresh removing `src` evicts `src` and `src/components` while keeping `src-other`.
  pruneStaleWorkspaceCache(cache, stamps, '', {
    entries: [{ name: 'src-other', type: 'directory' }],
    truncated: false,
  })
  expect([...cache.keys()].sort()).toEqual(['', 'src-other'])

  const treeA = { entries: [{ name: 'a.ts', type: 'file' as const }], truncated: false }
  expect(sameProjectTree(treeA, { entries: [{ name: 'a.ts', type: 'file' }], truncated: false })).toBe(true)
  expect(sameProjectTree(treeA, { entries: [{ name: 'a.ts', type: 'directory' }], truncated: false })).toBe(false)
  expect(sameProjectTree(treeA, { entries: [{ name: 'a.ts', type: 'file' }], truncated: true })).toBe(false)

  const k0 = workspaceActivityKey({ busy: true, items: [{ kind: 'assistant', id: 'm1', streamed: true, blocks: [{ kind: 'tool', id: 't1', name: 'Write', input: '{}' }] }], taskNotes: [] })
  const k1 = workspaceActivityKey({ busy: true, items: [{ kind: 'assistant', id: 'm1', streamed: true, blocks: [{ kind: 'tool', id: 't1', name: 'Write', input: '{}', result: 'ok' }] }], taskNotes: [] })
  const k2 = workspaceActivityKey({ busy: false, items: [{ kind: 'assistant', id: 'm1', streamed: true, blocks: [{ kind: 'tool', id: 't1', name: 'Write', input: '{}', result: 'ok' }] }], taskNotes: [] })
  expect(k1).not.toBe(k0)
  expect(k2).not.toBe(k1)
})

it('auto-expands ancestor folders and highlights the located file when revealRel and expandSet are passed', async () => {
  const react = await import('react')
  ;(globalThis as { React?: unknown }).React ??= react
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { Branch } = await import('./WorkspaceFiles')
  const cache = new Map([
    ['', { entries: [{ name: 'web', type: 'directory' as const }], truncated: false }],
    ['web', { entries: [{ name: 'src', type: 'directory' as const }], truncated: false }],
    ['web/src', { entries: [{ name: 'App.tsx', type: 'file' as const }, { name: 'files.ts', type: 'file' as const }], truncated: false }],
  ])
  const html = renderToStaticMarkup(
    react.createElement(Branch, {
      scope: { kind: 'session', id: 's1' },
      cache,
      cwd: '/repo',
      onOpenFile: () => {},
      revealRel: 'web/src/App.tsx',
      revealSeq: 1,
      expandSet: new Set(['web', 'web/src']),
      dir: '',
      t: (key => key) as T,
    }),
  )
  expect(html).toContain('aria-expanded="true"')
  expect(html).toContain('class="workspace-file-btn revealed" data-revealed="true" title="web/src/App.tsx"')
  expect(html).toContain('class="workspace-file-btn" title="web/src/files.ts"')
})
