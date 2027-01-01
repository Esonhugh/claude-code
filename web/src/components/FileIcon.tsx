// Default React import keeps bun test (classic JSX) working when imported by Markdown.
import React, { type ReactNode } from 'react'

export type FileIconKind =
  | 'ts'
  | 'ts-test'
  | 'ts-def'
  | 'react'
  | 'react-test'
  | 'js'
  | 'js-test'
  | 'json'
  | 'package'
  | 'markdown'
  | 'html'
  | 'css'
  | 'scss'
  | 'xml'
  | 'yaml'
  | 'config'
  | 'env'
  | 'python'
  | 'python-test'
  | 'go'
  | 'go-test'
  | 'rust'
  | 'c'
  | 'cpp'
  | 'java'
  | 'ruby'
  | 'php'
  | 'swift'
  | 'shell'
  | 'sql'
  | 'graphql'
  | 'vue'
  | 'svelte'
  | 'docker'
  | 'git'
  | 'lock'
  | 'make'
  | 'license'
  | 'image'
  | 'svg'
  | 'pdf'
  | 'archive'
  | 'media'
  | 'text'
  | 'default'

export type FileIconSpec = {
  kind: FileIconKind
  color: string
}

const TEST_INFIX = /\.(?:test|spec|e2e|cy)\.[^.]+$/i

const COLORS = {
  blue: '#519aba',
  blueSoft: '#6cb6d9',
  orange: '#e37933',
  yellow: '#cbcb41',
  gold: '#d4a72c',
  pink: '#f55385',
  purple: '#a074c4',
  green: '#8dc149',
  vue: '#41b883',
  red: '#cc3e44',
  git: '#f14c28',
  rust: '#cc6633',
  slate: '#7c8b96',
  muted: '#8b949e',
} as const

/** Resolve a filename (or path) to a VSCode/Seti-style icon kind and color. */
export function resolveFileIcon(nameOrPath: string): FileIconSpec {
  const base = nameOrPath.split(/[\\/]/).filter(Boolean).at(-1) ?? nameOrPath
  const lower = base.toLowerCase()

  // Exact / prefix filename matches first
  if (lower === 'package.json') return { kind: 'package', color: COLORS.green }
  if (
    lower === 'bun.lock' ||
    lower === 'bun.lockb' ||
    lower === 'package-lock.json' ||
    lower === 'yarn.lock' ||
    lower === 'pnpm-lock.yaml' ||
    lower === 'cargo.lock' ||
    lower === 'poetry.lock' ||
    lower === 'gemfile.lock' ||
    lower === 'composer.lock' ||
    lower === 'uv.lock' ||
    lower.endsWith('.lock')
  ) {
    return { kind: 'lock', color: COLORS.muted }
  }
  if (
    lower === 'dockerfile' ||
    lower.startsWith('dockerfile.') ||
    lower.endsWith('.dockerfile') ||
    lower === '.dockerignore' ||
    /^docker-compose(?:\.[^.]+)?\.ya?ml$/.test(lower) ||
    /^compose(?:\.[^.]+)?\.ya?ml$/.test(lower)
  ) {
    return { kind: 'docker', color: COLORS.blue }
  }
  if (
    lower === '.gitignore' ||
    lower === '.gitattributes' ||
    lower === '.gitmodules' ||
    lower === '.gitkeep' ||
    lower === '.gitmessage'
  ) {
    return { kind: 'git', color: COLORS.git }
  }
  if (lower === '.env' || lower.startsWith('.env.')) {
    return { kind: 'env', color: COLORS.gold }
  }
  if (
    lower === 'makefile' ||
    lower === 'gnumakefile' ||
    lower === 'cmakelists.txt' ||
    lower === 'justfile' ||
    lower.endsWith('.mk')
  ) {
    return { kind: 'make', color: COLORS.slate }
  }
  if (
    lower === 'license' ||
    lower.startsWith('license.') ||
    lower === 'copying' ||
    lower === 'notice'
  ) {
    return { kind: 'license', color: COLORS.gold }
  }
  if (lower === 'go.mod' || lower === 'go.sum') {
    return { kind: 'go', color: COLORS.blue }
  }
  if (lower === 'cargo.toml') {
    return { kind: 'rust', color: COLORS.rust }
  }
  if (lower === 'gemfile' || lower === 'rakefile') {
    return { kind: 'ruby', color: COLORS.red }
  }
  if (lower.startsWith('tsconfig') && lower.endsWith('.json')) {
    return { kind: 'ts', color: COLORS.blue }
  }
  if (lower.startsWith('jsconfig') && lower.endsWith('.json')) {
    return { kind: 'js', color: COLORS.gold }
  }
  if (
    lower === '.editorconfig' ||
    lower === '.npmrc' ||
    lower === '.nvmrc' ||
    lower === '.node-version' ||
    lower === '.python-version' ||
    lower === '.prettierrc' ||
    lower === '.eslintrc' ||
    lower === '.babelrc' ||
    lower === '.browserslistrc'
  ) {
    return { kind: 'config', color: COLORS.slate }
  }

  // Compound TypeScript declaration files
  if (/\.d\.[cm]?ts$/.test(lower)) {
    return { kind: 'ts-def', color: COLORS.blueSoft }
  }

  const isTest = TEST_INFIX.test(lower)
  const dot = lower.lastIndexOf('.')
  const ext = dot > 0 ? lower.slice(dot + 1) : ''

  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return isTest
        ? { kind: 'ts-test', color: COLORS.orange }
        : { kind: 'ts', color: COLORS.blue }
    case 'tsx':
    case 'jsx':
      return isTest
        ? { kind: 'react-test', color: COLORS.orange }
        : { kind: 'react', color: COLORS.blue }
    case 'js':
    case 'mjs':
    case 'cjs':
      return isTest
        ? { kind: 'js-test', color: COLORS.orange }
        : { kind: 'js', color: COLORS.gold }
    case 'json':
    case 'jsonc':
    case 'json5':
    case 'jsonl':
      return { kind: 'json', color: COLORS.gold }
    case 'md':
    case 'mdx':
    case 'markdown':
      return { kind: 'markdown', color: COLORS.blue }
    case 'html':
    case 'htm':
    case 'xhtml':
      return { kind: 'html', color: COLORS.orange }
    case 'css':
      return { kind: 'css', color: COLORS.blue }
    case 'scss':
    case 'sass':
    case 'less':
    case 'styl':
      return { kind: 'scss', color: COLORS.pink }
    case 'xml':
    case 'plist':
    case 'xsl':
    case 'xslt':
    case 'xhtml+xml':
      return { kind: 'xml', color: COLORS.orange }
    case 'yml':
    case 'yaml':
      return { kind: 'yaml', color: COLORS.purple }
    case 'toml':
    case 'ini':
    case 'cfg':
    case 'conf':
    case 'properties':
      return { kind: 'config', color: COLORS.slate }
    case 'py':
    case 'pyi':
    case 'pyw':
      return isTest || lower.startsWith('test_') || lower.endsWith('_test.py')
        ? { kind: 'python-test', color: COLORS.orange }
        : { kind: 'python', color: COLORS.blue }
    case 'go':
      return lower.endsWith('_test.go')
        ? { kind: 'go-test', color: COLORS.orange }
        : { kind: 'go', color: COLORS.blue }
    case 'rs':
      return { kind: 'rust', color: COLORS.rust }
    case 'c':
    case 'h':
      return { kind: 'c', color: COLORS.blue }
    case 'cpp':
    case 'cc':
    case 'cxx':
    case 'hpp':
    case 'hh':
    case 'hxx':
      return { kind: 'cpp', color: COLORS.blue }
    case 'java':
    case 'kt':
    case 'kts':
    case 'scala':
    case 'gradle':
      return { kind: 'java', color: COLORS.red }
    case 'rb':
    case 'erb':
    case 'gemspec':
      return { kind: 'ruby', color: COLORS.red }
    case 'php':
      return { kind: 'php', color: COLORS.purple }
    case 'swift':
      return { kind: 'swift', color: COLORS.orange }
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
    case 'ksh':
    case 'ps1':
    case 'bat':
    case 'cmd':
      return { kind: 'shell', color: COLORS.green }
    case 'sql':
    case 'sqlite':
    case 'sqlite3':
    case 'db':
    case 'prisma':
      return { kind: 'sql', color: COLORS.blue }
    case 'graphql':
    case 'gql':
      return { kind: 'graphql', color: COLORS.pink }
    case 'vue':
      return { kind: 'vue', color: COLORS.vue }
    case 'svelte':
      return { kind: 'svelte', color: COLORS.orange }
    case 'svg':
      return { kind: 'svg', color: COLORS.gold }
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'ico':
    case 'bmp':
    case 'avif':
    case 'tiff':
      return { kind: 'image', color: COLORS.purple }
    case 'pdf':
      return { kind: 'pdf', color: COLORS.red }
    case 'zip':
    case 'tar':
    case 'gz':
    case 'tgz':
    case 'bz2':
    case 'xz':
    case '7z':
    case 'rar':
      return { kind: 'archive', color: COLORS.muted }
    case 'mp3':
    case 'wav':
    case 'ogg':
    case 'flac':
    case 'mp4':
    case 'webm':
    case 'mov':
    case 'mkv':
      return { kind: 'media', color: COLORS.pink }
    case 'txt':
    case 'log':
    case 'csv':
    case 'tsv':
      return { kind: 'text', color: COLORS.muted }
    default:
      return { kind: 'default', color: 'currentColor' }
  }
}

function renderGlyph(kind: FileIconKind, color: string): ReactNode {
  switch (kind) {
    case 'ts':
    case 'ts-test':
    case 'ts-def':
      return (
        <>
          <path
            d="M1.1 4.2H7.9V5.85H5.35V12.4H3.65V5.85H1.1Z"
            fill={color}
          />
          <path
            d="M14.35 6.2C14.15 4.95 13.15 4.05 11.55 4.05C9.85 4.05 8.6 4.95 8.6 6.35C8.6 7.65 9.5 8.35 11.15 8.75L11.95 8.95C12.75 9.15 13.1 9.5 13.1 10.05C13.1 10.65 12.5 11.05 11.6 11.05C10.6 11.05 10.0 10.6 9.8 9.85L8.2 10.25C8.5 11.75 9.7 12.55 11.6 12.55C13.5 12.55 14.8 11.55 14.8 9.95C14.8 8.65 13.9 7.85 12.2 7.45L11.4 7.25C10.6 7.05 10.3 6.75 10.3 6.25C10.3 5.75 10.8 5.45 11.5 5.45C12.3 5.45 12.7 5.75 12.9 6.45Z"
            fill={color}
          />
          {kind === 'ts-def' && (
            <rect x="1.5" y="13.4" width="13" height="1.1" rx="0.5" fill={color} opacity="0.7" />
          )}
        </>
      )
    case 'js':
    case 'js-test':
      return (
        <>
          <path
            d="M5.6 4.2H7.3V9.9C7.3 11.7 6.25 12.55 4.45 12.55C2.9 12.55 1.85 11.85 1.55 10.45L3.1 10.05C3.25 10.75 3.7 11.05 4.4 11.05C5.2 11.05 5.6 10.6 5.6 9.75Z"
            fill={color}
          />
          <path
            d="M14.35 6.2C14.15 4.95 13.15 4.05 11.55 4.05C9.85 4.05 8.6 4.95 8.6 6.35C8.6 7.65 9.5 8.35 11.15 8.75L11.95 8.95C12.75 9.15 13.1 9.5 13.1 10.05C13.1 10.65 12.5 11.05 11.6 11.05C10.6 11.05 10.0 10.6 9.8 9.85L8.2 10.25C8.5 11.75 9.7 12.55 11.6 12.55C13.5 12.55 14.8 11.55 14.8 9.95C14.8 8.65 13.9 7.85 12.2 7.45L11.4 7.25C10.6 7.05 10.3 6.75 10.3 6.25C10.3 5.75 10.8 5.45 11.5 5.45C12.3 5.45 12.7 5.75 12.9 6.45Z"
            fill={color}
          />
        </>
      )
    case 'react':
    case 'react-test':
      return (
        <g fill="none" stroke={color} strokeWidth="1.15">
          <circle cx="8" cy="8" r="1.45" fill={color} stroke="none" />
          <ellipse cx="8" cy="8" rx="6.2" ry="2.45" />
          <ellipse cx="8" cy="8" rx="6.2" ry="2.45" transform="rotate(60 8 8)" />
          <ellipse cx="8" cy="8" rx="6.2" ry="2.45" transform="rotate(120 8 8)" />
        </g>
      )
    case 'json':
      return (
        <path
          d="M5.7 2.8C4.3 2.8 3.7 3.5 3.7 4.8V6.3C3.7 7.1 3.3 7.4 2.5 7.4V8.6C3.3 8.6 3.7 8.9 3.7 9.7V11.2C3.7 12.5 4.3 13.2 5.7 13.2H6.4V11.9H5.9C5.3 11.9 5.1 11.6 5.1 10.9V9.5C5.1 8.7 4.7 8.2 4.0 8C4.7 7.8 5.1 7.3 5.1 6.5V5.1C5.1 4.4 5.3 4.1 5.9 4.1H6.4V2.8ZM10.3 2.8H9.6V4.1H10.1C10.7 4.1 10.9 4.4 10.9 5.1V6.5C10.9 7.3 11.3 7.8 12.0 8C11.3 8.2 10.9 8.7 10.9 9.5V10.9C10.9 11.6 10.7 11.9 10.1 11.9H9.6V13.2H10.3C11.7 13.2 12.3 12.5 12.3 11.2V9.7C12.3 8.9 12.7 8.6 13.5 8.6V7.4C12.7 7.4 12.3 7.1 12.3 6.3V4.8C12.3 3.5 11.7 2.8 10.3 2.8Z"
          fill={color}
        />
      )
    case 'package':
      return (
        <g fill="none" stroke={color} strokeWidth="1.25" strokeLinejoin="round">
          <path d="M8 2.1L13.4 5.1V10.9L8 13.9L2.6 10.9V5.1Z" />
          <path d="M2.6 5.1L8 8.1L13.4 5.1M8 8.1V13.9" />
        </g>
      )
    case 'markdown':
      return (
        <>
          <path
            d="M1.5 11.5V4.5H3.1L5.1 7.2L7.1 4.5H8.7V11.5H7.2V7.1L5.1 9.8L3.0 7.1V11.5Z"
            fill={color}
          />
          <path
            d="M11.6 4.5H13.1V8.6H14.8L12.35 11.7L9.9 8.6H11.6Z"
            fill={color}
          />
        </>
      )
    case 'html':
    case 'xml':
      return (
        <path
          d="M5.6 4.3L2 8L5.6 11.7L6.7 10.6L4.1 8L6.7 5.4ZM10.4 4.3L9.3 5.4L11.9 8L9.3 10.6L10.4 11.7L14 8ZM8.9 3.6L7.6 3.3L6.1 12.4L7.4 12.7Z"
          fill={color}
        />
      )
    case 'css':
    case 'scss':
      return (
        <path
          d="M6.2 2.5L5.6 5.5H3.1L2.9 7H5.3L4.8 9.4H2.4L2.2 10.9H4.5L3.9 13.5H5.5L6.1 10.9H8.7L8.1 13.5H9.7L10.3 10.9H12.9L13.1 9.4H10.6L11.1 7H13.6L13.8 5.5H11.4L12.0 2.5H10.4L9.8 5.5H7.2L7.8 2.5ZM6.9 7H9.5L9.0 9.4H6.4Z"
          fill={color}
        />
      )
    case 'yaml':
      return (
        <g fill={color}>
          <rect x="2.2" y="3.3" width="2.2" height="1.7" rx="0.5" />
          <rect x="5.6" y="3.3" width="8.2" height="1.7" rx="0.5" />
          <rect x="4.0" y="7.15" width="2.2" height="1.7" rx="0.5" />
          <rect x="7.4" y="7.15" width="6.4" height="1.7" rx="0.5" />
          <rect x="4.0" y="11" width="2.2" height="1.7" rx="0.5" />
          <rect x="7.4" y="11" width="5.2" height="1.7" rx="0.5" />
        </g>
      )
    case 'config':
    case 'rust':
      return (
        <path
          d="M9.3 2.1L9.7 3.7C10.1 3.9 10.5 4.1 10.8 4.4L12.4 3.9L13.7 6.1L12.4 7.2C12.5 7.5 12.5 7.7 12.5 8C12.5 8.3 12.5 8.5 12.4 8.8L13.7 9.9L12.4 12.1L10.8 11.6C10.5 11.9 10.1 12.1 9.7 12.3L9.3 13.9H6.7L6.3 12.3C5.9 12.1 5.5 11.9 5.2 11.6L3.6 12.1L2.3 9.9L3.6 8.8C3.5 8.5 3.5 8.3 3.5 8C3.5 7.7 3.5 7.5 3.6 7.2L2.3 6.1L3.6 3.9L5.2 4.4C5.5 4.1 5.9 3.9 6.3 3.7L6.7 2.1ZM8 5.7A2.3 2.3 0 1 0 8 10.3A2.3 2.3 0 1 0 8 5.7Z"
          fill={color}
          fillRule="evenodd"
        />
      )
    case 'env':
      return (
        <g fill="none" stroke={color} strokeWidth="1.35" strokeLinecap="round">
          <path d="M2.5 4.5H13.5M2.5 8H13.5M2.5 11.5H13.5" />
          <circle cx="6" cy="4.5" r="1.4" fill={color} />
          <circle cx="10.5" cy="8" r="1.4" fill={color} />
          <circle cx="5" cy="11.5" r="1.4" fill={color} />
        </g>
      )
    case 'python':
    case 'python-test':
      return (
        <>
          <path
            d="M7.9 2.2C5.4 2.2 5.6 3.3 5.6 3.3V4.8H8.1V5.3H4.3C4.3 5.3 2.4 5.1 2.4 7.8C2.4 10.5 4.0 10.4 4.0 10.4H5.0V9.1C5.0 9.1 4.9 7.5 6.6 7.5H9.1C9.1 7.5 10.5 7.5 10.5 6.1V3.6C10.5 3.6 10.7 2.2 7.9 2.2ZM6.6 3.1A0.65 0.65 0 1 1 6.6 4.4A0.65 0.65 0 1 1 6.6 3.1Z"
            fill={color}
          />
          <path
            d="M8.1 13.8C10.6 13.8 10.4 12.7 10.4 12.7V11.2H7.9V10.7H11.7C11.7 10.7 13.6 10.9 13.6 8.2C13.6 5.5 12.0 5.6 12.0 5.6H11.0V6.9C11.0 6.9 11.1 8.5 9.4 8.5H6.9C6.9 8.5 5.5 8.5 5.5 9.9V12.4C5.5 12.4 5.3 13.8 8.1 13.8ZM9.4 12.9A0.65 0.65 0 1 1 9.4 11.6A0.65 0.65 0 1 1 9.4 12.9Z"
            fill={kind === 'python-test' ? color : COLORS.gold}
          />
        </>
      )
    case 'go':
    case 'go-test':
      return (
        <>
          <path
            d="M4.8 4.4C2.7 4.4 1.3 5.9 1.3 8.1C1.3 10.3 2.7 11.8 4.9 11.8C6.6 11.8 7.7 10.8 7.7 8.9V7.8H4.8V9.1H6.2C6.1 9.9 5.6 10.4 4.8 10.4C3.6 10.4 2.9 9.5 2.9 8.1C2.9 6.7 3.6 5.8 4.8 5.8C5.6 5.8 6.1 6.2 6.3 6.8L7.7 6.3C7.3 5.1 6.3 4.4 4.8 4.4Z"
            fill={color}
          />
          <path
            d="M11.7 4.4C9.7 4.4 8.4 5.9 8.4 8.1C8.4 10.3 9.7 11.8 11.7 11.8C13.7 11.8 15 10.3 15 8.1C15 5.9 13.7 4.4 11.7 4.4ZM11.7 5.8C12.8 5.8 13.4 6.7 13.4 8.1C13.4 9.5 12.8 10.4 11.7 10.4C10.6 10.4 10 9.5 10 8.1C10 6.7 10.6 5.8 11.7 5.8Z"
            fill={color}
            fillRule="evenodd"
          />
        </>
      )
    case 'c':
    case 'cpp':
      return (
        <>
          <path
            d="M6.4 4.2C4.1 4.2 2.4 5.8 2.4 8.1C2.4 10.4 4.1 12 6.4 12C7.8 12 8.9 11.4 9.5 10.3L8.1 9.5C7.7 10.1 7.2 10.5 6.4 10.5C5.0 10.5 4.1 9.5 4.1 8.1C4.1 6.7 5.0 5.7 6.4 5.7C7.2 5.7 7.7 6.1 8.1 6.7L9.5 5.9C8.9 4.8 7.8 4.2 6.4 4.2Z"
            fill={color}
          />
          {kind === 'cpp' && (
            <path
              d="M11.3 5.5H12.4V7.2H14.1V8.3H12.4V10H11.3V8.3H9.6V7.2H11.3Z"
              fill={color}
            />
          )}
        </>
      )
    case 'shell':
    case 'make':
      return (
        <g fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.6 4.6L6.6 8L2.6 11.4" />
          <path d="M8.2 11.4H13.4" />
        </g>
      )
    case 'sql':
      return (
        <g fill="none" stroke={color} strokeWidth="1.25">
          <ellipse cx="8" cy="4.2" rx="4.8" ry="1.8" />
          <path d="M3.2 4.2V11.8C3.2 12.8 5.35 13.6 8 13.6C10.65 13.6 12.8 12.8 12.8 11.8V4.2" />
          <path d="M3.2 8C3.2 9 5.35 9.8 8 9.8C10.65 9.8 12.8 9 12.8 8" />
        </g>
      )
    case 'graphql':
      return (
        <g fill="none" stroke={color} strokeWidth="1.15">
          <polygon points="8,2.2 13.2,5.2 13.2,10.8 8,13.8 2.8,10.8 2.8,5.2" />
          <polygon points="8,2.5 12.9,10.7 3.1,10.7" />
        </g>
      )
    case 'vue':
      return (
        <>
          <path d="M2 3.2H4.6L8 9.1L11.4 3.2H14L8 13.4Z" fill={color} />
          <path d="M4.6 3.2H6.6L8 5.7L9.4 3.2H11.4L8 9.1Z" fill="#35495e" />
        </>
      )
    case 'svelte':
    case 'swift':
      return (
        <path
          d="M11.8 4.4C11.1 3.3 9.7 2.8 8.3 3.2L4.9 4.4C3.6 4.9 3.0 6.3 3.6 7.5C3.9 8.0 4.3 8.4 4.8 8.6C4.2 9.4 4.1 10.5 4.7 11.5C5.4 12.6 6.8 13.1 8.2 12.7L11.6 11.5C12.9 11.0 13.5 9.6 12.9 8.4C12.6 7.9 12.2 7.5 11.7 7.3C12.3 6.5 12.4 5.4 11.8 4.4ZM10.4 6.4L7.1 7.6L9.9 8.8L10.9 9.2C11.2 9.4 11.2 9.9 10.8 10.1L7.6 11.2C7.0 11.4 6.3 11.1 6.0 10.5C5.8 10.1 5.9 9.7 6.2 9.4L9.4 8.2L6.6 7.0L5.6 6.6C5.3 6.4 5.3 5.9 5.7 5.7L8.9 4.6C9.5 4.4 10.2 4.7 10.5 5.3C10.7 5.7 10.6 6.1 10.4 6.4Z"
          fill={color}
        />
      )
    case 'ruby':
      return (
        <path
          d="M4.5 3H11.5L14 6.2L8 13.3L2 6.2Z"
          fill="none"
          stroke={color}
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      )
    case 'java':
      return (
        <g fill="none" stroke={color} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 6.8H10.5V10.2C10.5 11.8 9.2 13 7 13C4.8 13 3.5 11.8 3.5 10.2Z" />
          <path d="M10.5 7.6H11.8C12.6 7.6 13.1 8.1 13.1 8.9C13.1 9.7 12.6 10.2 11.8 10.2H10.5" />
          <path d="M5.7 4.7C5.7 3.8 6.4 3.5 6.4 2.7M8.3 4.7C8.3 3.8 9.0 3.5 9.0 2.7" />
        </g>
      )
    case 'php':
      return (
        <>
          <ellipse cx="8" cy="8" rx="6.5" ry="4.1" fill="none" stroke={color} strokeWidth="1.25" />
          <path d="M5.1 9.8V6.2H6.7C7.5 6.2 8 6.6 8 7.3C8 8 7.5 8.5 6.7 8.5H6.1V9.8ZM6.1 7.6H6.6C6.9 7.6 7.1 7.5 7.1 7.3C7.1 7.1 6.9 7 6.6 7H6.1ZM8.9 9.8V6.2H9.9V7.5H11.1V6.2H12.1V9.8H11.1V8.4H9.9V9.8Z" fill={color} />
        </>
      )
    case 'docker':
      return (
        <g fill={color}>
          <rect x="3.2" y="6.2" width="1.9" height="1.7" rx="0.25" />
          <rect x="5.5" y="6.2" width="1.9" height="1.7" rx="0.25" />
          <rect x="7.8" y="6.2" width="1.9" height="1.7" rx="0.25" />
          <rect x="5.5" y="4.1" width="1.9" height="1.7" rx="0.25" />
          <rect x="7.8" y="4.1" width="1.9" height="1.7" rx="0.25" />
          <path d="M2 8.7H12.2C12.7 8.7 13.4 8.4 13.9 7.8C14.3 8.4 14.3 9.2 13.7 9.8C12.6 11.4 10.6 12.6 7.5 12.6C4.2 12.6 2 11.1 2 8.7Z" />
        </g>
      )
    case 'git':
      return (
        <g fill="none" stroke={color} strokeWidth="1.35" strokeLinecap="round">
          <circle cx="5" cy="4.2" r="1.4" fill={color} />
          <circle cx="5" cy="11.8" r="1.4" fill={color} />
          <circle cx="11" cy="6.2" r="1.4" fill={color} />
          <path d="M5 5.6V10.4M11 7.6C11 9.6 9.5 10.5 6.4 11.4" />
        </g>
      )
    case 'lock':
      return (
        <g fill="none" stroke={color} strokeWidth="1.3" strokeLinejoin="round">
          <rect x="3.4" y="7" width="9.2" height="6.5" rx="1.4" />
          <path d="M5.4 7V5.2A2.6 2.6 0 0 1 10.6 5.2V7" />
          <circle cx="8" cy="10.2" r="0.9" fill={color} stroke="none" />
        </g>
      )
    case 'license':
      return (
        <path
          d="M8 2.1L13 4.1V7.7C13 10.9 10.9 13 8 14C5.1 13 3 10.9 3 7.7V4.1Z"
          fill="none"
          stroke={color}
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      )
    case 'image':
      return (
        <g fill="none" stroke={color} strokeWidth="1.25" strokeLinejoin="round">
          <rect x="2.3" y="3" width="11.4" height="10" rx="1.4" />
          <circle cx="5.7" cy="6.1" r="1.1" fill={color} stroke="none" />
          <path d="M3.2 11.7L6.5 8.4L9 10.6L11 8.8L13 11.7" />
        </g>
      )
    case 'svg':
      return (
        <g fill="none" stroke={color} strokeWidth="1.25" strokeLinejoin="round">
          <polygon points="8,2.2 13.5,8 8,13.8 2.5,8" />
          <circle cx="8" cy="8" r="1.6" fill={color} stroke="none" />
        </g>
      )
    case 'pdf':
      return (
        <g fill="none" stroke={color} strokeWidth="1.25" strokeLinejoin="round">
          <path d="M3.5 2.2H9.5L12.5 5.2V13.8H3.5Z" />
          <path d="M9.3 2.2V5.4H12.5" />
          <path d="M5.5 9.2H10.5M5.5 11.4H8.8" strokeLinecap="round" />
        </g>
      )
    case 'archive':
      return (
        <g fill="none" stroke={color} strokeWidth="1.25" strokeLinejoin="round">
          <rect x="2.5" y="3" width="11" height="10" rx="1.2" />
          <path d="M2.5 6.3H13.5M8 6.3V13" />
        </g>
      )
    case 'media':
      return (
        <g fill="none" stroke={color} strokeWidth="1.25" strokeLinejoin="round">
          <circle cx="8" cy="8" r="5.6" />
          <polygon points="6.6,5.4 11.2,8 6.6,10.6" fill={color} stroke="none" />
        </g>
      )
    case 'text':
      return (
        <g fill="none" stroke={color} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 2.2H9.5L12.5 5.2V13.8H3.5Z" />
          <path d="M9.3 2.2V5.4H12.5" />
          <path d="M5.5 8H10.5M5.5 10.3H10.5M5.5 12.2H8.4" />
        </g>
      )
    default:
      return (
        <g fill="none" stroke={color} strokeWidth="1.2" strokeLinejoin="round" opacity="0.7">
          <path d="M3.5 2.2H9.5L12.5 5.2V13.8H3.5Z" />
          <path d="M9.3 2.2V5.4H12.5" />
        </g>
      )
  }
}

export function FileIcon({ name, size = 16 }: { name: string; size?: number }) {
  const spec = resolveFileIcon(name)
  return (
    <svg
      className="file-icon"
      data-icon={spec.kind}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      {renderGlyph(spec.kind, spec.color)}
    </svg>
  )
}

function folderColor(name: string): string {
  const lower = name.toLowerCase()
  if (lower === 'src' || lower === 'source' || lower === 'lib' || lower === 'app') return COLORS.blue
  if (lower === 'test' || lower === 'tests' || lower === '__tests__' || lower === 'spec') return COLORS.orange
  if (lower === 'docs' || lower === 'doc') return COLORS.blueSoft
  if (lower === 'web' || lower === 'ui' || lower === 'components' || lower === 'public') return COLORS.vue
  if (lower === '.git' || lower === '.github' || lower === 'node_modules' || lower === 'dist' || lower === 'build') {
    return COLORS.muted
  }
  return '#c89b52'
}

export function FolderIcon({ name, open = false, size = 16 }: { name: string; open?: boolean; size?: number }) {
  const color = folderColor(name)
  return (
    <svg
      className="file-icon folder-icon"
      data-icon={open ? 'folder-open' : 'folder'}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      {open ? (
        <path
          d="M1.8 4.2C1.8 3.4 2.4 2.8 3.2 2.8H6.4L7.8 4.3H12.8C13.6 4.3 14.2 4.9 14.2 5.7V6.4H3.8L2.2 11.9V4.2ZM3.9 7.4H14.5L13.1 12.2C12.9 12.8 12.4 13.2 11.7 13.2H2.7C2.1 13.2 1.8 12.7 2.0 12.1Z"
          fill={color}
        />
      ) : (
        <path
          d="M1.8 4.2C1.8 3.4 2.4 2.8 3.2 2.8H6.4L7.8 4.3H12.8C13.6 4.3 14.2 4.9 14.2 5.7V11.8C14.2 12.6 13.6 13.2 12.8 13.2H3.2C2.4 13.2 1.8 12.6 1.8 11.8Z"
          fill={color}
        />
      )}
    </svg>
  )
}
