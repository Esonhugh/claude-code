import { describe, expect, test } from 'bun:test'
import { checkModTypeContract, parseModTypeContract, validateModStateReferences } from './typeContract.js'

describe('Mod type contracts', () => {
  test('has no runtime imports, including the TypeScript compiler', async () => {
    const source = await Bun.file(new URL('./typeContract.ts', import.meta.url)).text()
    expect(new Bun.Transpiler({ loader: 'ts' }).scan(source).imports).toEqual([])
  })

  test('merges repeated type augmentations independently of hooks module limits', () => {
    expect(parseModTypeContract(`
      declare module 'claude-code' { interface EngineInterface { first(): void } }
      declare module 'claude-code' { interface EngineInterface { second(): void } }
    `)).toEqual({ nouns: ['first', 'second'], state: [] })
  })

  test.each([
    ['token-weather', [{ plugin: 'token-weather', keys: ['readings'] }]],
    ['blast-radius', []],
    ['replay-theater', [{ plugin: 'replay-theater', keys: ['replay', 'step'] }]],
  ] as const)('reads the unmodified %s example', async (name, state) => {
    const source = await Bun.file(new URL(`../../../examples/mods/${name}/types/index.d.ts`, import.meta.url)).text()
    expect(parseModTypeContract(source)).toEqual({ nouns: [], state: state.map(entry => ({ plugin: entry.plugin, keys: [...entry.keys] })) })
  })

  test('ignores lexical decoys and nested members, including generic commas', () => {
    expect(parseModTypeContract(`
      // declare module 'other' {} import 'bad'
      export type Text = "import('bad')" | \`interface EngineInterface { fake(): void }\`
      export type Nested<T> = Map<string, { value: T }>
      export interface Helper<T> extends Map<string, T> { helper: T }
      declare module 'claude-code' {
        /* interface EngineInterface { fake(): void } */
        interface EngineInterface {
          readonly 'quoted-noun'?: Map<string,
            Nested<{ hidden: string }>>
          run<T, U extends { nested: true }>(arg: T): U
          import(value: string): void
          12(): void
          0x10(): void
          1.5(): void
          [Symbol.iterator](): Iterator<string>
          (value: string): void
        }
        interface PluginState {
          readonly 'owner-name'?: {
            'escaped\\u002dkey': string
            nested: { notAKey: number }
            generic: Map<string,
              Nested<{ alsoNotAKey: true }>>
            method<T, U>(arg: T): U
            template: \`raw import('bad') \${string}\`
          }
          alias: Nested<string>
          union: { ignored: true } | null
          method(): { ignored: true }
          wrapped: ({ ignored: true })
        }
        interface EngineInterface { run(): void }
        interface PluginState { 'owner-name': { additional: true } }
      }
    `)).toEqual({
      nouns: ['quoted-noun', 'Nested', 'run', 'import', '12', '0x10'],
      state: [{ plugin: 'union', keys: ['ignored'] }, { plugin: 'owner-name', keys: ['additional'] }],
    })
  })

  test.each([
    `declare module 'claude-code' { interface EngineInterface<T> {} }`,
    `declare module 'claude-code' { declare const hidden: string }`,
    `declare module 'claude-code' { module 'other' {} }`,
    `export type Good = string; declare const hidden: string`,
    `export type Good = string\ndeclare function hidden(): void`,
    `export type Good = string; export { Good }`,
    `interface Global { value: string }`,
    `export type Bad = ;`,
    `declare module 'claude-code' { interface EngineInterface { bad: } }`,
    'export type Bad = `text ${import("other").Value}`',
    'export type Bad = `text ${`nested ${import("other").Value}`}`',
  ])('refuses invalid syntax or augmentation: %s', source => {
    expect(() => parseModTypeContract(source)).toThrow()
  })

  test('refuses an unexported top-level type word like official 2.1.329, even as an alias name', () => {
    expect(checkModTypeContract(`
      export type type = string
      export type Alias = type
      declare module 'claude-code' {
        interface EngineInterface {
          ',': string
          ';': string
          conditional: string extends string ?
            number : boolean
          next(): void
        }
        interface PluginState { owner: {
          conditional: string extends string ?
            number : boolean
          next: true
        } }
      }
    `).problems).toEqual([
      "line 2: a top-level `type` without `export` would be global in a dependent's program; export it",
      "line 3: a top-level `type` without `export` would be global in a dependent's program; export it",
    ])
  })

  test('names the line and column of a parse error and drops invisible characters from it, as official does', () => {
    expect(() => parseModTypeContract("declare module 'claude-code' { interface PluginState { p: { a: string } ")).toThrow(
      'does not parse as TypeScript: Unexpected end of file (line 1, column 72)',
    )
    expect(() => parseModTypeContract("declare module 'claude-code' {\n  interface PluginState { p: { a\u200b: string } }\n}\n")).toThrow(
      'does not parse as TypeScript: Unexpected (line 2, column 33)',
    )
  })

  test('allows an empty contract, and accepts what official 2.1.329 does not refuse', () => {
    expect(parseModTypeContract('')).toEqual({ nouns: [], state: [] })
    expect(parseModTypeContract(`declare module 'claude-code' { interface PluginState extends Other {} }`)).toEqual({ nouns: [], state: [] })
    expect(parseModTypeContract(`declare module 'claude-code' { type Hidden = string }`)).toEqual({ nouns: [], state: [] })
    expect(checkModTypeContract('export {}; export type Value<T> = T extends string ? { ok: T } : never').problems).toEqual([
      'line 1: `export` at the top level is followed by `type` or `interface`: a contract exports types and nothing else',
    ])
  })

  test('lists every problem of a contract like official 2.1.329', () => {
    expect(checkModTypeContract('export const x = 1\n').problems).toEqual([
      'line 1: `export` at the top level is followed by `type` or `interface`: a contract exports types and nothing else',
      'line 1: `const` declares something that runs; a contract holds types only',
      'the contract holds code that would run (`export const x = 1;`); a contract is types only',
    ])
    const outside = 'reaches outside the file; the contract must be self-contained (no import, export \u2026 from, require or reference)'
    expect(checkModTypeContract('/// <reference types="node" />\nimport type { X } from "./x"\nexport type { Y } from "./y"\n').problems).toEqual([
      `line 1: a triple-slash reference ${outside}`,
      `line 2: \`import\` ${outside}`,
      `line 3: \`from './y'\` ${outside}`,
    ])
    expect(checkModTypeContract("declare global { interface W { a: 1 } }\ndeclare module \"other\" { interface Z {} }\ntype Loose = string\ninterface Bare {}\ndeclare module \"claude-code\" {\n  namespace N {}\n  interface EngineInterface extends Foo { a(): void }\n  interface\n  PluginState { pu36: { a: string } }\n}\n").problems).toEqual([
      'does not parse as TypeScript: Expected ";" but found "{" (line 9, column 15); Unexpected } (line 10, column 1)',
    ])
  })

  test('extracts EngineInterface and PluginState declarations', () => {
    expect(parseModTypeContract(`
      export type Local = { ok: true }
      declare module 'claude-code' {
        interface EngineInterface { audit(input: string): Promise<void> }
        interface PluginState {
          owner: { shared: string; optional?: number }
          reader: { value: boolean }
        }
      }
    `)).toEqual({
      nouns: ['audit'],
      state: [
        { plugin: 'owner', keys: ['shared', 'optional'] },
        { plugin: 'reader', keys: ['value'] },
      ],
    })
  })

  test.each([
    `export const runtime = 1`,
    `declare global { interface Window { value: string } }`,
    `declare module 'other' { interface Value { key: string } }`,
    `import type { Value } from './other.js'`,
    `export type Value = import('./other.js').Value; declare module 'claude-code' {}`,
    `declare module 'claude-code' { interface EngineInterface { value: import('./other.js').Value } }`,
    `/// <reference path="./other.d.ts" />\ndeclare module 'claude-code' {}`,
    `/// <reference types="node" />\ndeclare module 'claude-code' {}`,
    `/// <reference lib="dom" />\ndeclare module 'claude-code' {}`,
  ])('refuses runtime or non-self-contained declarations: %s', source => {
    expect(() => parseModTypeContract(source)).toThrow()
  })
})

describe('Mod state contract validation', () => {
  test('rejects foreign writes and missing self declarations while leaving unavailable foreign refs unchecked', () => {
    expect(validateModStateReferences({
      owner: 'owner',
      references: {
        reads: [
          { plugin: 'owner', key: 'missing' },
          { plugin: 'reader', key: 'unknown' },
        ],
        writes: [{ plugin: 'reader', key: 'value' }],
      },
      declared: [{ plugin: 'owner', keys: ['shared'] }],
    })).toEqual({
      problems: [
        '$.state.set refers to reader.value, which reader owns: only a value\'s owner writes it (to change what is written, hook reader\'s state.set and rewrite e.value)',
        'owner.missing is not declared: the manifest\'s types contract must name it in interface PluginState { owner: { missing: ... } }',
      ],
      unchecked: ['reader.unknown', 'reader.value'],
    })
  })
})
