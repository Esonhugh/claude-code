import { describe, expect, it } from 'bun:test'
import { isBareUrlText, parseGitHubUrl, splitTextUrls } from './richLinks'
import { parseInlineFilePath, parseLocalFileHref } from './safeUrl'

describe('parseGitHubUrl', () => {
  it('parses pull requests, comments, reviews, and sub-tabs', () => {
    expect(parseGitHubUrl('https://github.com/Esonhugh/claude-code/pull/1801')).toMatchObject({
      kind: 'pr',
      owner: 'Esonhugh',
      repo: 'claude-code',
      label: 'claude-code#1801',
      detail: undefined,
    })
    expect(
      parseGitHubUrl('https://github.com/Esonhugh/claude-code/pull/1801#issuecomment-8036970554'),
    ).toMatchObject({
      kind: 'pr',
      label: 'claude-code#1801',
      detail: 'Comment 8036970554',
    })
    expect(
      parseGitHubUrl('https://github.com/Esonhugh/claude-code/pull/1801#discussion_r987654'),
    ).toMatchObject({
      kind: 'pr',
      label: 'claude-code#1801',
      detail: 'Review 987654',
    })
    expect(parseGitHubUrl('https://github.com/Esonhugh/claude-code/pull/1801/files')).toMatchObject({
      kind: 'pr',
      label: 'claude-code#1801',
      detail: 'Files',
    })
  })

  it('parses issues, discussions, commits, releases, actions, files, and repos', () => {
    expect(
      parseGitHubUrl('https://github.com/Esonhugh/claude-code/issues/1800#issuecomment-42'),
    ).toMatchObject({
      kind: 'issue',
      label: 'claude-code#1800',
      detail: 'Comment 42',
    })
    expect(parseGitHubUrl('https://github.com/org/repo/discussions/12')).toMatchObject({
      kind: 'discussion',
      label: 'repo#12',
    })
    expect(
      parseGitHubUrl('https://github.com/Esonhugh/claude-code/commit/f7d2f5d91234567890'),
    ).toMatchObject({
      kind: 'commit',
      label: 'claude-code@f7d2f5d',
    })
    expect(parseGitHubUrl('https://github.com/org/repo/releases/tag/v1.2.3')).toMatchObject({
      kind: 'release',
      label: 'repo',
      detail: 'v1.2.3',
    })
    expect(parseGitHubUrl('https://github.com/org/repo/actions/runs/123456789')).toMatchObject({
      kind: 'actions',
      label: 'repo',
      detail: 'Run #123456789',
    })
    expect(
      parseGitHubUrl('https://github.com/org/repo/blob/main/web/src/App.tsx#L10-L20'),
    ).toMatchObject({
      kind: 'file',
      label: 'repo/App.tsx',
      detail: 'L10-L20',
    })
    expect(parseGitHubUrl('https://github.com/Esonhugh/claude-code')).toMatchObject({
      kind: 'repo',
      label: 'Esonhugh/claude-code',
    })
    expect(parseGitHubUrl('https://github.com/settings/tokens')).toMatchObject({
      kind: 'other',
      label: 'settings/tokens',
    })
    expect(parseGitHubUrl('https://example.com/Esonhugh/claude-code/pull/1')).toBeUndefined()
    expect(parseGitHubUrl('javascript:alert(1)')).toBeUndefined()
  })

  it('detects bare URL text and splits plain text URLs cleanly around CJK and punctuation', () => {
    expect(isBareUrlText('https://github.com/org/repo/pull/1/', 'https://github.com/org/repo/pull/1')).toBe(true)
    expect(isBareUrlText('PR #1', 'https://github.com/org/repo/pull/1')).toBe(false)
    expect(splitTextUrls('请看 https://github.com/org/repo/pull/1，以及 (https://example.com/a_(b)).')).toEqual([
      { text: '请看 ' },
      { url: 'https://github.com/org/repo/pull/1' },
      { text: '，以及 (' },
      { url: 'https://example.com/a_(b)' },
      { text: ').' },
    ])
  })
})

describe('parseLocalFileHref & parseInlineFilePath', () => {
  it('parses file:// URLs, absolute paths, and workspace-relative links with line ranges', () => {
    expect(parseLocalFileHref('file:///repo/web/src/App.tsx#L10-L25', '/repo')).toEqual({
      path: '/repo/web/src/App.tsx',
      line: 10,
      endLine: 25,
    })
    expect(parseLocalFileHref('file:///C:/work/index.ts#L5', 'C:/work')).toEqual({
      path: 'C:/work/index.ts',
      line: 5,
    })
    expect(parseLocalFileHref('web/src/App.tsx#L42', '/repo')).toEqual({
      path: '/repo/web/src/App.tsx',
      line: 42,
    })
    expect(parseLocalFileHref('./README.md', '/repo')).toEqual({
      path: '/repo/README.md',
    })
    expect(parseLocalFileHref('README.md:42', '/repo')).toEqual({
      path: '/repo/README.md',
      line: 42,
    })
  })

  it('rejects remote hosts, non-file schemes, MIME types, and traversal in local file hrefs', () => {
    expect(parseLocalFileHref('https://github.com/a/b', '/repo')).toBeUndefined()
    expect(parseLocalFileHref('http://localhost:5173/app.ts', '/repo')).toBeUndefined()
    expect(parseLocalFileHref('javascript:alert(1)', '/repo')).toBeUndefined()
    expect(parseLocalFileHref('vbscript:123', '/repo')).toBeUndefined()
    expect(parseLocalFileHref('data:text/plain,hi', '/repo')).toBeUndefined()
    expect(parseLocalFileHref('file://evil.host/etc/passwd', '/repo')).toBeUndefined()
    expect(parseLocalFileHref('../secret.env', '/repo')).toBeUndefined()
    expect(parseLocalFileHref('#section', '/repo')).toBeUndefined()
    expect(parseLocalFileHref('text/plain', '/repo')).toBeUndefined()
  })

  it('resolves workspace paths and session-known bare filenames in inline code while rejecting noise', () => {
    const known = new Map([['Composer.tsx', '/repo/web/src/components/Composer.tsx']])
    expect(parseInlineFilePath('web/src/App.tsx:42', '/repo', known)).toEqual({
      path: '/repo/web/src/App.tsx',
      line: 42,
    })
    expect(parseInlineFilePath('Composer.tsx:10-20', '/repo', known)).toEqual({
      path: '/repo/web/src/components/Composer.tsx',
      line: 10,
      endLine: 20,
    })
    expect(parseInlineFilePath('Unknown.tsx', '/repo', known)).toBeUndefined()
    expect(parseInlineFilePath('application/json', '/repo', known)).toBeUndefined()
    expect(parseInlineFilePath('--flag=value', '/repo', known)).toBeUndefined()
    expect(parseInlineFilePath('bun test web/src/', '/repo', known)).toBeUndefined()
    expect(parseInlineFilePath('https://example.com/a.ts', '/repo', known)).toBeUndefined()
    expect(parseInlineFilePath('../outside.ts', '/repo', known)).toBeUndefined()
  })
})
