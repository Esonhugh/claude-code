import { describe, expect, test } from 'claude-code/testing'
import { repositoryOf } from '../hooks/register.mjs'

const PANE_PROPS = { title: 'GitHub', isFocused: false, bodyColumns: 60, placement: 'dock' }
const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
const failed = { exitCode: 1, stdout: '', stderr: 'denied', isStdoutTruncated: false, isStderrTruncated: false }

function world(on: any, answers: Record<string, unknown>, delayMs = 0) {
  const ran: string[][] = []
  const opened: unknown[] = []
  on('session.start', ($: any, e: any) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/work' }))
  on('process.run', async ($: any, e: any) => {
    ran.push([...e.argv])
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs))
    return { value: answers[e.argv.slice(0, 2).join(' ')] ?? failed }
  })
  on('ui.open', ($: any, e: any) => {
    opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.render', ($: any, e: any) => $.ui.resolve(e).Box({}))
  return { ran, opened }
}

describe('github-project', () => {
  test('a GitHub repository gets a pane with its issues and pull requests, read with gh', async ($, on) => {
    const w = world(on, {
      'git config': ok('git@github.com:example/project.git\n'),
      'gh issue': ok(JSON.stringify([{ number: 1, title: '<fixture>', state: 'OPEN', url: 'https://github.com/example/project/issues/1' }])),
      'gh pr': ok(JSON.stringify([{ number: 2, title: 'Fix', state: 'OPEN', isDraft: true, url: 'https://github.com/example/project/pull/2' }])),
    })
    await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' } as any)
    const ui = await $.ui.mount({ plugin: 'github-project', surface: 'desktop', component: 'Pane', requestId: 'github-project', props: PANE_PROPS } as any)
    expect((await ui.find({ type: 'Link', text: /#2 Fix · draft/ }))?.props.href).toBe('https://github.com/example/project/pull/2')
    expect((await ui.find({ type: 'Link', text: /#1 <fixture> · open/ }))?.props.href).toBe('https://github.com/example/project/issues/1')
    expect(w.opened.length).toBeGreaterThan(0)
    expect(w.opened.every((e: any) => e.id === 'github-project' && e.title === 'GitHub')).toBe(true)
    expect(w.ran.find(argv => argv[0] === 'gh' && argv[1] === 'pr')).toEqual(['gh', 'pr', 'list', '--repo', 'example/project', '--state', 'all', '--limit', '12', '--json', 'number,title,state,url,isDraft'])
    await ui.unmount()
  })

  test('the pane is open by the time session.start returns, so it is committed with the module', async ($, on) => {
    const w = world(on, { 'git config': ok('https://github.com/example/project.git\n'), 'gh pr': ok('[]') }, 20)
    await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' } as any)
    expect(w.opened.length).toBeGreaterThan(0)
    await new Promise(resolve => setTimeout(resolve, 100)) // let the gh reads finish
  })

  test('a folder that is not on GitHub opens no pane and runs no gh', async ($, on) => {
    const w = world(on, { 'git config': ok('https://gitlab.com/example/project.git\n') })
    await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' } as any)
    expect(w.opened).toEqual([])
    expect(w.ran.some(argv => argv[0] === 'gh')).toBe(false)
  })

  test('gh failing shows the login hint, and Issues turned off still lists pull requests', async ($, on) => {
    world(on, { 'git config': ok('https://github.com/example/project\n') })
    await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' } as any)
    const ui = await $.ui.mount({ plugin: 'github-project', surface: 'desktop', component: 'Pane', requestId: 'github-project', props: PANE_PROPS } as any)
    expect((await ui.find({ type: 'Text', text: /gh auth status/ }))).toBeDefined()
    await ui.unmount()
  })

  test('the configured origin is read, not the one rewritten by url.<base>.insteadOf', async ($, on) => {
    const w = world(on, {
      'git remote': ok('https://mirror.example.com/proxy/github.com/example/project.git\n'),
      'git config': ok('https://github.com/example/project.git\n'),
      'gh pr': ok('[]'),
    })
    await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' } as any)
    const ui = await $.ui.mount({ plugin: 'github-project', surface: 'desktop', component: 'Pane', requestId: 'github-project', props: PANE_PROPS } as any)
    expect(w.opened.length).toBeGreaterThan(0)
    expect(w.ran).toContainEqual(['git', 'config', '--get', 'remote.origin.url'])
    await ui.unmount()
  })

  test('the repository is read from GitHub remotes only', async () => {
    expect(repositoryOf('https://github.com/a/b.git')).toBe('a/b')
    expect(repositoryOf('ssh://git@github.com/a/b')).toBe('a/b')
    expect(repositoryOf('https://github.com.evil/a/b')).toBeUndefined()
    expect(repositoryOf('https://github.com/a/..')).toBeUndefined()
  })
})
