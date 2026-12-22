import {expect, test} from 'bun:test'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
import {generateModDeclarationFiles} from './declarations.js'

const baseline = readFileSync(new URL('../../../assets/mods-2.1.329.d.ts.txt', import.meta.url), 'utf8')
const baselineHash = '2844f0e5e0886272ad3736e5282d3c4a9f7a9296d0d7ccb823451aa9dbe7365b'

test('the 329 author baseline matches the declaration extracted from the official platform package', () => {
  expect(Buffer.byteLength(baseline)).toBe(863400)
  expect(createHash('sha256').update(baseline).digest('hex')).toBe(baselineHash)
})

const baseline352 = readFileSync(new URL('../../../assets/mods-2.1.352.d.ts.txt', import.meta.url), 'utf8')
const baseline352Hash = '8c25fdc4e1563f3ef46b080dfcadac02bb4cf9f7a8a5d4b86e7c474a5c14ab3e'

test('generated declarations emit the pinned 352 baseline byte for byte and compile the 329 author contract cleanly', () => {
  const generated = generateModDeclarationFiles('2.1.352', [])
  const main = generated.find(file => file.path === 'claude-code/index.d.ts')!.text
  expect(main.startsWith('// Written by Claude Code 2.1.352.\n')).toBe(true)
  const start = main.indexOf('// Claude Code function hooks:')
  expect(start).toBeGreaterThanOrEqual(0)
  const body = main.slice(start, main.lastIndexOf('\n// Claude Code owned declaration sha256='))
  expect(body).toBe(baseline352)
  expect(createHash('sha256').update(body).digest('hex')).toBe(baseline352Hash)

  const options: ts.CompilerOptions = {
    strict: true, noUncheckedIndexedAccess: true, skipLibCheck: false, noEmit: true, types: [], lib: ['lib.es2023.d.ts'],
    target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  }
  const createSurfaceProgram = (files: Record<string, string>) => {
    const host = ts.createCompilerHost(options)
    const read = host.readFile.bind(host), exists = host.fileExists.bind(host), directory = host.directoryExists?.bind(host)
    host.readFile = path => files[path] ?? read(path)
    host.fileExists = path => Object.hasOwn(files, path) || exists(path)
    host.directoryExists = path => Object.keys(files).some(file => file.startsWith(path + '/')) || directory?.(path) === true
    return ts.createProgram(Object.keys(files), options, host)
  }
  const surfaceOf = (program: ts.Program) => {
    const checker = program.getTypeChecker()
    return checker.getAmbientModules().map(mod => ({name: mod.name, exports: checker.getExportsOfModule(mod).map(s => s.name).sort()}))
  }
  const authorSource = readFileSync(new URL('./fixtures/author329-contract.ts.txt', import.meta.url), 'utf8')
  const localFiles = Object.fromEntries(generated.filter(f => f.path.endsWith('.d.ts')).map(f => ['/virtual/' + f.path, f.text]))
  localFiles['/virtual/author.ts'] = authorSource
  const officialFiles = {'/virtual/claude-code/index.d.ts': baseline, '/virtual/author.ts': authorSource}
  const localProgram = createSurfaceProgram(localFiles)
  const officialProgram = createSurfaceProgram(officialFiles)
  expect(ts.getPreEmitDiagnostics(localProgram).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
  expect(ts.getPreEmitDiagnostics(officialProgram).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
  expect(surfaceOf(officialProgram).find(m => m.name === '"claude-code"')!.exports).toHaveLength(686)
  expect(surfaceOf(localProgram).find(m => m.name === '"claude-code"')!.exports).toHaveLength(767)
  expect(surfaceOf(localProgram).find(m => m.name === '"claude-code/testing"')!.exports).toHaveLength(53)
  expect(surfaceOf(localProgram).find(m => m.name === '"claude-code/shader"')!.exports).toHaveLength(78)
}, 30_000)

test('the 329 author can type public events, host calls and shader imports without internal API leakage', () => {
  const options: ts.CompilerOptions = {
    strict: true, noUncheckedIndexedAccess: true, noEmit: true, types: [], lib: ['lib.es2023.d.ts'],
    target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  }
  const host = ts.createCompilerHost(options)
  const read = host.readFile.bind(host)
  const files: Record<string, string> = {
    '/claude-code.d.ts': baseline,
    '/author.ts': readFileSync(new URL('./fixtures/author329-contract.ts.txt', import.meta.url), 'utf8'),
  }
  host.readFile = path => files[path] ?? read(path)
  const program = ts.createProgram(Object.keys(files), options, host)
  expect(ts.getPreEmitDiagnostics(program).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
}, 30_000)
