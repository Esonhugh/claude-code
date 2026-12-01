import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverCases, filterCases, matchesGlob } from './discovery.js'

async function suite(files: Record<string, string>): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'plugin-eval-')))
  for (const [path, body] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), body)
  }
  return root
}

const caseYaml = (name: string, extra = '') =>
  `schema_version: "1.0"\nname: ${name}\n${extra}execution: {prompt: hi}\ngraders: [{name: x, type: regex, pattern: Hello}]\n`

describe('discoverCases', () => {
  test('finds nested case.yaml and prose cases in name order, skipping results/', async () => {
    const root = await suite({
      'evals/b/case.yaml': caseYaml('b'),
      'evals/sub/a/case.yaml': caseYaml('a', 'tags: [fast]\n'),
      'evals/p/prompt.md': '---\nmax_turns: 2\nruns: 1\n---\n\nSay hello\n',
      'evals/p/graders/hit.md': '---\ntype: regex\npattern: hello\n---\n',
      'evals/results/x/case.yaml': caseYaml('x'),
    })
    const { cases, errors } = await discoverCases(root, join(root, 'evals'))
    expect(errors).toEqual([])
    expect(cases.map(c => [c.name, c.dir, c.source])).toEqual([
      ['b', 'evals/b', 'case_yaml'],
      ['p', 'evals/p', 'prose'],
      ['a', 'evals/sub/a', 'case_yaml'],
    ])
    const prose = cases[1]!
    expect(prose.prompt.trim()).toBe('Say hello')
    expect(prose.maxTurns).toBe(2)
    expect(prose.runs).toBe(1)
    expect(prose.graders).toEqual([{ name: 'hit', type: 'regex', pattern: 'hello', weight: 1 }])
  })

  test('reports invalid cases with official wording', async () => {
    const root = await suite({
      'evals/a/case.yaml': 'name: a\nexecution: {prompt: hi}\ngraders: []\n',
      'evals/b/case.yaml': 'schema_version: "1.0"\ndescription: [1]\n',
      'evals/c/case.yaml': 'schema_version: "1.0"\nname: c\nexecution: {prompt: hi}\ngraders: [{name: x, type: nope}]\n',
      'evals/d/case.yaml':
        'schema_version: "1.0"\nname: d\nexecution: {prompt: hi}\ngraders: [{name: x, type: regex, pattern: a, flags: z, match: "count:x", bogus: 1}, {type: tool_used}, {name: y, type: tool_order, before: {tool: A, zz: 1}, after: 3}]\n',
      'evals/e/case.yaml':
        'schema_version: "1.0"\nname: e\ntags: x\nruns: 1.5\nexecution: {prompt: hi, max_turns: 0, allowed_tools: [1]}\ngraders: [{name: x, type: file_exists, path: 1, weight: 0}]\n',
      'evals/f/prompt.md': 'Say hi\n',
      'evals/g/prompt.md': '---\nmax_turns: 2\n---\n\n',
      'evals/g/graders/r.md': '---\ntype: regex\npattern: x\n---\n',
      'evals/h/case.yaml': 'schema_version: 1\nname: h\n',
      'evals/i/case.yaml': ': : bad yaml [\n',
      'evals/j/prompt.md': 'TODO: describe what the agent should do\n',
      'evals/j/graders/r.md': '---\ntype: regex\npattern: x\n---\n',
    })
    const { cases, errors } = await discoverCases(root, join(root, 'evals'))
    expect(cases).toEqual([])
    const rel = errors.map(e => [e.file.slice(root.length + 1), e.message])
    expect(rel).toEqual([
      ['evals/a/case.yaml', 'missing required field schema_version (e.g. "1.0")'],
      [
        'evals/b/case.yaml',
        'invalid case.yaml:   name: Required   description: Expected string, received array   execution: Required   graders: Required',
      ],
      [
        'evals/c/case.yaml',
        "invalid case.yaml:   graders.0.type: Invalid discriminator value. Expected 'regex' | 'tool_order' | 'tool_used' | 'file_exists' | 'llm' | 'baseline'",
      ],
      [
        'evals/d/case.yaml',
        "invalid case.yaml:   graders.0.flags: must be JS RegExp flags (d g i m s u v y)   graders.0.match: must be contains | not_contains | count:N   graders.0: Unrecognized key(s) in object: 'bogus'   graders.1.name: Required   graders.1.tool: Required   graders.2.before: Unrecognized key(s) in object: 'zz'   graders.2.after: Invalid input",
      ],
      [
        'evals/e/case.yaml',
        'invalid case.yaml:   tags: Expected array, received string   execution.max_turns: Number must be greater than 0   execution.allowed_tools.0: Expected string, received number   runs: Expected integer, received float   graders.0.path: Expected string, received number   graders.0.weight: Number must be greater than 0',
      ],
      ['evals/f', 'invalid case.yaml:   graders: Required'],
      ['evals/g', 'execution.prompt is required (a prompt.md body, or execution.prompt in case.yaml)'],
      ['evals/h/case.yaml', 'missing required field schema_version (e.g. "1.0")'],
      ['evals/i', 'YAML parse failed: SyntaxError: YAML Parse error: Unexpected token'],
      [
        'evals/j',
        'the prompt is still the blank `init` template — replace the "TODO: describe what the agent should do" line with the user prompt to test (in prompt.md, or in execution.prompt if the case is written in case.yaml)',
      ],
    ])
  })
})

describe('filterCases', () => {
  test('--case filters cases and load errors by name; --tag drops load errors', async () => {
    const root = await suite({
      'evals/c1/case.yaml': caseYaml('c1', 'tags: [fast]\n'),
      'evals/c2/case.yaml': caseYaml('c2'),
      'evals/new1/prompt.md': 'hi\n',
    })
    const all = await discoverCases(root, join(root, 'evals'))
    expect(all.errors.map(e => e.name)).toEqual(['new1'])
    const byCase = filterCases(all, { caseGlob: 'c*' })
    expect(byCase.cases.map(c => c.name)).toEqual(['c1', 'c2'])
    expect(byCase.errors).toEqual([])
    expect(filterCases(all, { caseGlob: 'new?' }).errors.map(e => e.name)).toEqual(['new1'])
    const byTag = filterCases(all, { tags: ['fast'] })
    expect(byTag.cases.map(c => c.name)).toEqual(['c1'])
    expect(byTag.errors).toEqual([])
  })

  test('matchesGlob anchors and escapes', () => {
    expect(matchesGlob('a.b', 'a.b')).toBe(true)
    expect(matchesGlob('axb', 'a.b')).toBe(false)
    expect(matchesGlob('abc', 'a*')).toBe(true)
    expect(matchesGlob('xabc', 'a*')).toBe(false)
  })
})
