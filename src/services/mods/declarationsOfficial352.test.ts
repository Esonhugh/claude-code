import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import baseline from '../../../assets/mods-2.1.352.d.ts.txt'
import baseline329 from '../../../assets/mods-2.1.329.d.ts.txt'

const authorContract = readFileSync(new URL('./fixtures/author352-contract.ts.txt', import.meta.url), 'utf8')

function extractKeyNames(sourceText: string, typeName: string): string[] {
  const source = ts.createSourceFile('mods.d.ts', sourceText, ts.ScriptTarget.Latest, true)
  const keys: string[] = []
  function visit(node: ts.Node) {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === typeName && ts.isTypeLiteralNode(node.type)) {
      for (const member of node.type.members) {
        if (ts.isPropertySignature(member) && member.name) {
          keys.push(ts.isStringLiteral(member.name) || ts.isIdentifier(member.name) ? member.name.text : member.name.getText(source))
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return keys
}

test('pins the official 2.1.352 author declaration verbatim and compiles the 150-event contract cleanly', () => {
  expect(Buffer.byteLength(baseline, 'utf8')).toBe(1_066_016)
  expect(createHash('sha256').update(baseline).digest('hex')).toBe(
    '8c25fdc4e1563f3ef46b080dfcadac02bb4cf9f7a8a5d4b86e7c474a5c14ab3e',
  )

  const engineEvents329 = extractKeyNames(baseline329, 'EngineEventOf')
  const opEvents329 = extractKeyNames(baseline329, 'OpEventOf')
  const engineEvents352 = extractKeyNames(baseline, 'EngineEventOf')
  const opEvents352 = extractKeyNames(baseline, 'OpEventOf')

  expect(engineEvents329.length + opEvents329.length).toBe(128)
  expect(engineEvents352).toHaveLength(64)
  expect(opEvents352).toHaveLength(86)
  expect(engineEvents352.length + opEvents352.length).toBe(150)

  const addedEvents = [
    ...engineEvents352.filter(e => !engineEvents329.includes(e)),
    ...opEvents352.filter(e => !opEvents329.includes(e)),
  ].sort()
  expect(addedEvents).toEqual([
    'fs.copy',
    'fs.remove',
    'fs.rename',
    'process.close',
    'process.end',
    'process.open',
    'process.read',
    'process.send',
    'process.signal',
    'session.load',
    'session.redact',
    'session.state',
    'session.waitUntil',
    'ui.key',
    'ui.offer',
    'ui.tip',
    'vcs.detect',
    'vcs.diff',
    'vcs.isolate',
    'vcs.list',
    'vcs.release',
    'vcs.status',
  ])

  const options: ts.CompilerOptions = {
    strict: true,
    noUncheckedIndexedAccess: true,
    skipLibCheck: false,
    noEmit: true,
    types: [],
    lib: ['lib.es2023.d.ts'],
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  }
  const host = ts.createCompilerHost(options)
  const read = host.readFile.bind(host)
  const exists = host.fileExists.bind(host)
  const directory = host.directoryExists?.bind(host)
  const files: Record<string, string> = {
    '/virtual/claude-code/index.d.ts': baseline,
    '/virtual/author.ts': authorContract,
  }
  host.readFile = path => files[path] ?? read(path)
  host.fileExists = path => Object.hasOwn(files, path) || exists(path)
  host.directoryExists = path => Object.keys(files).some(file => file.startsWith(`${path}/`)) || directory?.(path) === true

  const program = ts.createProgram(Object.keys(files), options, host)
  expect(ts.getPreEmitDiagnostics(program).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
  const checker = program.getTypeChecker()
  const counts = Object.fromEntries(checker.getAmbientModules().map(mod => [mod.name, checker.getExportsOfModule(mod).length]))
  expect(counts).toEqual({ '"claude-code"': 767, '"claude-code/testing"': 53, '"claude-code/shader"': 78 })
}, 30_000)
