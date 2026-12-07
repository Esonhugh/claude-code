import { describe, expect, it } from 'bun:test'
import { FileIcon, FolderIcon, resolveFileIcon } from './FileIcon'

describe('resolveFileIcon', () => {
  it('distinguishes TypeScript test files (orange TS) from regular TypeScript files (blue TS)', () => {
    const testTs = resolveFileIcon('gemini-compat.test.ts')
    const specTs = resolveFileIcon('src/foo.spec.ts')
    const regularTs = resolveFileIcon('gemini-compat.ts')
    const dts = resolveFileIcon('types.d.ts')

    expect(testTs.kind).toBe('ts-test')
    expect(specTs.kind).toBe('ts-test')
    expect(regularTs.kind).toBe('ts')
    expect(dts.kind).toBe('ts-def')
    expect(testTs.color).not.toBe(regularTs.color)
  })

  it('distinguishes JS/React/Go/Python test files from source files', () => {
    expect(resolveFileIcon('App.tsx').kind).toBe('react')
    expect(resolveFileIcon('App.test.tsx').kind).toBe('react-test')
    expect(resolveFileIcon('index.js').kind).toBe('js')
    expect(resolveFileIcon('index.spec.mjs').kind).toBe('js-test')
    expect(resolveFileIcon('main.go').kind).toBe('go')
    expect(resolveFileIcon('main_test.go').kind).toBe('go-test')
    expect(resolveFileIcon('app.py').kind).toBe('python')
    expect(resolveFileIcon('test_app.py').kind).toBe('python-test')
  })

  it('recognizes common config, DevOps, documentation, asset, and fallback filenames', () => {
    expect(resolveFileIcon('package.json').kind).toBe('package')
    expect(resolveFileIcon('tsconfig.json').kind).toBe('ts')
    expect(resolveFileIcon('data.json').kind).toBe('json')
    expect(resolveFileIcon('bun.lock').kind).toBe('lock')
    expect(resolveFileIcon('Dockerfile').kind).toBe('docker')
    expect(resolveFileIcon('docker-compose.yml').kind).toBe('docker')
    expect(resolveFileIcon('.gitignore').kind).toBe('git')
    expect(resolveFileIcon('.env.local').kind).toBe('env')
    expect(resolveFileIcon('Makefile').kind).toBe('make')
    expect(resolveFileIcon('LICENSE').kind).toBe('license')
    expect(resolveFileIcon('README.md').kind).toBe('markdown')
    expect(resolveFileIcon('styles.css').kind).toBe('css')
    expect(resolveFileIcon('theme.scss').kind).toBe('scss')
    expect(resolveFileIcon('index.html').kind).toBe('html')
    expect(resolveFileIcon('config.yaml').kind).toBe('yaml')
    expect(resolveFileIcon('Cargo.toml').kind).toBe('rust')
    expect(resolveFileIcon('deploy.sh').kind).toBe('shell')
    expect(resolveFileIcon('logo.svg').kind).toBe('svg')
    expect(resolveFileIcon('shot.png').kind).toBe('image')
    expect(resolveFileIcon('report.pdf').kind).toBe('pdf')
    expect(resolveFileIcon('unknown.xyz').kind).toBe('default')
  })
})

describe('FileIcon and FolderIcon rendering', () => {
  it('renders accessible aria-hidden SVGs with data-icon tags', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')

    const tsTest = renderToStaticMarkup(react.createElement(FileIcon, { name: 'foo.test.ts' }))
    expect(tsTest).toContain('class="file-icon"')
    expect(tsTest).toContain('data-icon="ts-test"')
    expect(tsTest).toContain('aria-hidden="true"')

    const ts = renderToStaticMarkup(react.createElement(FileIcon, { name: 'foo.ts' }))
    expect(ts).toContain('data-icon="ts"')

    const closedDir = renderToStaticMarkup(react.createElement(FolderIcon, { name: 'src', open: false }))
    expect(closedDir).toContain('data-icon="folder"')
    expect(closedDir).toContain('aria-hidden="true"')

    const openDir = renderToStaticMarkup(react.createElement(FolderIcon, { name: 'src', open: true }))
    expect(openDir).toContain('data-icon="folder-open"')
  })
})
