import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { caseNameProblem, evalDirProblem, planTools, pluginAt, resolveEvalDir } from './config.js'

async function plugin(manifest?: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'plugin-eval-cfg-'))
  if (manifest !== undefined) {
    await mkdir(join(root, '.claude-plugin'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify(manifest))
  }
  return root
}

describe('planTools', () => {
  test('gated tools need an --allow-tools grant; Agent is always added', () => {
    expect(planTools(['Read', 'Write', 'Bash'], [], [], [])).toEqual({
      tools: ['Read', 'Agent'],
      allowedTools: ['Read'],
      disallowedTools: [],
      notGranted: ['Write', 'Bash'],
    })
    expect(planTools(['Read', 'Bash', 'mcp__s__t'], [], ['Bash(git:*)', 'mcp__s__*'], [])).toEqual({
      tools: ['Read', 'Bash', 'mcp__s__t', 'Agent'],
      allowedTools: ['Read', 'Bash(git:*)', 'mcp__s__t'],
      disallowedTools: [],
      notGranted: [],
    })
  })

  test('disallowed tools are dropped, including Agent', () => {
    expect(planTools(['Read', 'Grep'], ['Grep'], [], ['Agent'])).toEqual({
      tools: ['Read'],
      allowedTools: ['Read'],
      disallowedTools: ['Grep', 'Agent'],
      notGranted: [],
    })
  })
})

describe('resolveEvalDir', () => {
  test('flag, then manifest experimental.evals, then evals/', async () => {
    const root = await plugin({ name: 'p', experimental: { evals: 'quality/evals' } })
    expect(resolveEvalDir(root, 'x')).toEqual({ dir: 'x', source: 'flag' })
    expect(resolveEvalDir(root)).toEqual({
      dir: 'quality/evals',
      source: 'manifest',
      notice: `Using eval directory quality/evals/ from ${join(root, '.claude-plugin', 'plugin.json')}`,
    })
    expect(resolveEvalDir(await plugin({ name: 'p' }))).toEqual({ dir: 'evals', source: 'default' })
  })

  test('a manifest path escaping the root is ignored with a warning', async () => {
    const root = await plugin({ name: 'p', experimental: { evals: '../x' } })
    const { dir, notice } = resolveEvalDir(root)
    expect(dir).toBe('evals')
    expect(notice).toStartWith('Warning: ignoring experimental.evals "../x"')
  })

  test('evalDirProblem and caseNameProblem', () => {
    expect(evalDirProblem('a/b')).toBeUndefined()
    expect(evalDirProblem('/abs')).toContain('not absolute')
    expect(evalDirProblem('a/../b')).toContain('no ..')
    expect(caseNameProblem('ok-1.x')).toBeUndefined()
    expect(caseNameProblem('a/b')).toContain(`won't work`)
    expect(caseNameProblem('..')).toContain(`won't work`)
  })
})

describe('pluginAt', () => {
  test('reads a manifest, else a SKILL.md, else nothing', async () => {
    expect(pluginAt(await plugin({ name: 'p', version: '1.2.0' }))).toEqual({ name: 'p', version: '1.2.0' })
    const skill = await plugin()
    await writeFile(join(skill, 'SKILL.md'), '---\nname: myskill\n---\nbody\n')
    expect(pluginAt(skill)).toEqual({ name: 'myskill' })
    expect(pluginAt(await plugin())).toBeUndefined()
  })
})
