import { describe, expect, it } from 'bun:test'
import { localFileSrc } from './markdown/safeUrl'
import {
  ancestorDirs,
  dataUrlFile,
  extractMarkdownFiles,
  fileNeighbors,
  homeRelative,
  mentionPath,
  parseCsv,
  previewKind,
  sessionFiles,
  splitMentions,
  uploadFilename,
  workspaceRelativePath,
} from './files'
import { userMessage } from './protocol'

describe('files', () => {
  const tool = (id: string, name: string, path: string) => ({
    kind: 'tool' as const,
    id,
    name,
    input: JSON.stringify({ file_path: path }),
    result: 'ok',
  })

  it('lists the files a chat uploaded, read, edited and wrote, newest action first', () => {
    const files = sessionFiles([
      { kind: 'user', id: 'u1', text: 'see @"/h/.claude/web/uploads/s1/notes.txt" and @/w/a.md' },
      {
        kind: 'assistant',
        id: 'a1',
        streamed: false,
        blocks: [tool('t1', 'Read', '/w/a.md'), tool('t2', 'Edit', '/w/b.ts'), tool('t3', 'Read', '/w/b.ts'), tool('t4', 'Write', '/w/c.md'), { kind: 'tool', id: 't5', name: 'Bash', input: '{}' }],
      },
    ])
    expect(files).toEqual([
      { path: '/w/c.md', source: 'written' },
      { path: '/w/b.ts', source: 'edited' },
      { path: '/w/a.md', source: 'read' },
      { path: '/h/.claude/web/uploads/s1/notes.txt', source: 'upload' },
    ])
  })

  it('lists an edit only once it applied, not while it awaits approval or after it failed', () => {
    const edit = (id: string, path: string, done?: { result: string; isError?: boolean }) => ({
      kind: 'tool' as const,
      id,
      name: 'Edit',
      input: JSON.stringify({ file_path: path }),
      ...done,
    })
    const files = sessionFiles([
      {
        kind: 'assistant',
        id: 'a1',
        streamed: false,
        blocks: [
          edit('t1', '/w/pending.ts'),
          edit('t2', '/w/denied.ts', { result: 'The user doesn\'t want to proceed', isError: true }),
          edit('t3', '/w/done.ts', { result: 'updated' }),
        ],
      },
    ])
    expect(files).toEqual([{ path: '/w/done.ts', source: 'edited' }])
  })

  it('steps through the chat\'s files from the one on preview, stopping at either end', () => {
    const list = ['/w/c.md', '/w/b.ts', '/w/a.md'].map(path => ({ path, source: 'read' as const }))
    expect(fileNeighbors(list, '/w/c.md')).toEqual({ index: 0, total: 3, prev: undefined, next: '/w/b.ts' })
    expect(fileNeighbors(list, '/w/b.ts')).toEqual({ index: 1, total: 3, prev: '/w/c.md', next: '/w/a.md' })
    expect(fileNeighbors(list, '/w/a.md')).toEqual({ index: 2, total: 3, prev: '/w/b.ts', next: undefined })
    expect(fileNeighbors(list, '/elsewhere.txt')).toBeUndefined()
    expect(fileNeighbors(list.slice(0, 1), '/w/c.md')).toBeUndefined()
  })

  it('picks a viewer by extension and falls back to text', () => {
    expect(previewKind('/a/report.PDF')).toBe('pdf')
    expect(previewKind('/a/deck.pptx')).toBe('office')
    expect(previewKind('/a/data.tsv')).toBe('csv')
    expect(previewKind('/a/clip.MP4')).toBe('video')
    expect(previewKind('/a/screen.mov')).toBe('video')
    expect(previewKind('/a/demo.webm')).toBe('video')
    expect(previewKind('/a/movie.mkv')).toBe('video')
    expect(previewKind('/a/song.mp3')).toBe('audio')
    expect(previewKind('/a/voice.m4a')).toBe('audio')
    expect(previewKind('/a/sample.wav')).toBe('audio')
    expect(previewKind('/a/lossless.flac')).toBe('audio')
    expect(previewKind('/a/Makefile')).toBe('text')
    expect(previewKind('/a/archive.zip')).toBe('binary')
  })

  it('parses quoted CSV fields and stops at the row limit', () => {
    expect(parseCsv('a,"b,""c"""\r\n"x\ny",z').rows).toEqual([
      ['a', 'b,"c"'],
      ['x\ny', 'z'],
    ])
    const many = parseCsv('1\n2\n3\n4\n', ',', 2)
    expect(many).toEqual({ rows: [['1'], ['2']], truncated: true })
  })

  it('round-trips @ mentions with spaces and quotes, plus workspace-relative paths', () => {
    const path = '/tmp/up/my "file" (1).txt'
    const text = `see ${mentionPath(path)} and @/etc/x.md, not a@/b`
    expect(splitMentions(text)).toEqual([
      { text: 'see ' },
      { path },
      { text: ' and ' },
      { path: '/etc/x.md,' },
      { text: ' not a@/b' },
    ])
    expect(splitMentions('check @README.md, @src/app.ts and @"docs/my file.md", ignore @alice and @../secret and @codex-app:x')).toEqual([
      { text: 'check ' },
      { path: 'README.md' },
      { text: ', ' },
      { path: 'src/app.ts' },
      { text: ' and ' },
      { path: 'docs/my file.md' },
      { text: ', ignore @alice and @../secret and @codex-app:x' },
    ])
    expect(splitMentions('请看@README.md和@src/app.ts，忽略user@example.com')).toEqual([
      { text: '请看' },
      { path: 'README.md' },
      { text: '和' },
      { path: 'src/app.ts' },
      { text: '，忽略user@example.com' },
    ])
    expect(
      sessionFiles(
        [
          { kind: 'user', id: 'u1', text: 'check @README.md' },
          { kind: 'assistant', id: 'a1', streamed: false, blocks: [tool('t1', 'Read', 'src/app.ts'), tool('t2', 'Read', '/repo/README.md')] },
        ],
        '/repo',
      ),
    ).toEqual([
      { path: '/repo/README.md', source: 'read' },
      { path: '/repo/src/app.ts', source: 'read' },
    ])
  })

  it('maps local image paths onto the file API only', () => {
    const base = '/api/files/s1'
    expect(localFileSrc('/tmp/a b.png', base)).toBe('/api/files/s1?path=%2Ftmp%2Fa%20b.png')
    expect(localFileSrc('file:///tmp/a.png', base)).toBe('/api/files/s1?path=%2Ftmp%2Fa.png')
    expect(localFileSrc('https://x/a.png', base)).toBe('https://x/a.png')
    expect(localFileSrc('//evil/a.png', base)).toBe('//evil/a.png')
    expect(localFileSrc('/tmp/a.png', undefined)).toBe('/tmp/a.png')
  })

  it('sends attached images as base64 image blocks before the text', () => {
    const msg = userMessage('look', ['data:image/png;base64,AAAA', 'javascript:x']) as {
      message: { content: unknown[] }
    }
    expect(msg.message.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      { type: 'text', text: 'look' },
    ])
  })
})

describe('homeRelative', () => {
  it('abbreviates the home folder and paths under it', () => {
    expect(homeRelative('/home/me', '/home/me')).toBe('~')
    expect(homeRelative('/home/me/papers/long', '/home/me/')).toBe('~/papers/long')
  })
  it('leaves other paths alone', () => {
    expect(homeRelative('/home/meg/x', '/home/me')).toBe('/home/meg/x')
    expect(homeRelative('/tmp/x', undefined)).toBe('/tmp/x')
    expect(homeRelative('/tmp/x', '/')).toBe('/tmp/x')
  })
})

describe('dataUrlFile', () => {
  it('turns an inline image back into a file of the same type and bytes', async () => {
    const file = dataUrlFile('data:image/png;base64,iVBORw0K', 'image-1')!
    expect(file.type).toBe('image/png')
    expect(file.name).toBe('image-1.png')
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    expect(dataUrlFile('https://x/a.png', 'a')).toBeUndefined()
  })
})

describe('mentioned files & workspace helpers', () => {
  it('extracts file links and inline-code paths from assistant Markdown while skipping code fences and URLs', () => {
    const md = [
      'Updated [Preview.tsx](file:///repo/web/src/components/Preview.tsx#L10-L20) and [README](README.md).',
      'Also inspect `web/src/App.tsx:42` and ignore `text/plain`, `../secret.txt`, and https://github.com/a/b/pull/1.',
      '```ts',
      'const ignored = `src/inside-fence.ts`',
      '```',
    ].join('\n')
    expect(extractMarkdownFiles(md)).toEqual([
      '/repo/web/src/components/Preview.tsx',
      'README.md',
      'web/src/App.tsx',
    ])
  })

  it('computes workspaceRelativePath and ancestorDirs cleanly across Unix and Windows paths', () => {
    expect(workspaceRelativePath('/repo/web/src/App.tsx', '/repo')).toBe('web/src/App.tsx')
    expect(workspaceRelativePath('/repo/web/src/App.tsx', '/repo/')).toBe('web/src/App.tsx')
    expect(workspaceRelativePath('/other/App.tsx', '/repo')).toBeUndefined()
    expect(workspaceRelativePath('C:\\Work\\src\\app.ts', 'C:\\work')).toBe('src/app.ts')
    expect(workspaceRelativePath('./src/a.ts', '/repo')).toBe('src/a.ts')
    expect(workspaceRelativePath('../outside.ts', '/repo')).toBeUndefined()
    expect(ancestorDirs('web/src/components/App.tsx')).toEqual(['web', 'web/src', 'web/src/components'])
    expect(ancestorDirs('README.md')).toEqual([])
  })

  it('includes assistant-mentioned files in sessionFiles and preserves stronger tool sources', () => {
    const files = sessionFiles(
      [
        {
          kind: 'assistant',
          id: 'a1',
          streamed: false,
          blocks: [
            { kind: 'tool', id: 't1', name: 'Edit', input: JSON.stringify({ file_path: '/repo/web/src/App.tsx' }), result: 'ok' },
            { kind: 'text', text: 'Edited [App.tsx](file:///repo/web/src/App.tsx#L5) and referenced `web/src/files.ts:10`.' },
          ],
        },
      ],
      '/repo',
    )
    expect(files).toEqual([
      { path: '/repo/web/src/files.ts', source: 'mentioned' },
      { path: '/repo/web/src/App.tsx', source: 'edited' },
    ])
  })

  it('recognizes Windows backslash relative mentions/paths and deduplicates mixed slash variants in sessionFiles', () => {
    expect(splitMentions('check @src\\gateway\\router.ts please')).toEqual([
      { text: 'check ' },
      { path: 'src\\gateway\\router.ts' },
      { text: ' please' },
    ])
    expect(extractMarkdownFiles('Check `src\\gateway\\router.ts:14` and `.\\src\\app.ts`')).toEqual([
      'src\\gateway\\router.ts',
      '.\\src\\app.ts',
    ])
    const files = sessionFiles(
      [
        {
          kind: 'assistant',
          id: 'w1',
          streamed: false,
          blocks: [
            { kind: 'tool', id: 't1', name: 'Edit', input: JSON.stringify({ file_path: 'C:\\Work\\src\\app.ts' }), result: 'ok' },
            { kind: 'text', text: 'Updated `src/app.ts:10`, `src\\app.ts:12`, and `.\\src\\extra.ts`.' },
          ],
        },
      ],
      'C:\\Work',
    )
    expect(files).toEqual([
      { path: 'C:\\Work\\src\\extra.ts', source: 'mentioned' },
      { path: 'C:\\Work\\src\\app.ts', source: 'edited' },
    ])
    expect(fileNeighbors(files, 'c:/work/src/app.ts')).toEqual({
      index: 1,
      total: 2,
      prev: 'C:\\Work\\src\\extra.ts',
      next: undefined,
    })
  })

  it('derives a sensible uploadFilename when pasted images have an empty file.name', () => {
    expect(uploadFilename({ name: 'shot.png', type: 'image/png' })).toBe('shot.png')
    expect(uploadFilename({ name: '  diagram.webp  ', type: 'image/webp' })).toBe('diagram.webp')
    expect(uploadFilename({ name: '', type: 'image/png' })).toBe('image.png')
    expect(uploadFilename({ name: '   ', type: 'image/jpeg' })).toBe('image.jpg')
    expect(uploadFilename({ name: '', type: 'image/webp' })).toBe('image.webp')
    expect(uploadFilename({ name: '', type: 'image/svg+xml' })).toBe('image.svg')
    expect(uploadFilename({ name: '', type: 'image/png; charset=binary' })).toBe('image.png')
    expect(uploadFilename({ name: '', type: 'image/heic' })).toBe('image.heic')
    expect(uploadFilename({ name: '', type: 'application/octet-stream' })).toBe('upload')
    expect(uploadFilename({ name: '', type: '' })).toBe('upload')
  })
})
