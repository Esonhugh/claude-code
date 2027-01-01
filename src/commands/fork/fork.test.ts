import { expect, test } from 'bun:test'
import { forkName, forkRefusal } from './fork.js'

test('a fork is named after its parent and prompt, like 2.1.329', () => {
  expect(forkName('PONG reply', 'Reply with just the word FORKED.')).toBe('PONG reply ⑂ Reply with just the word FORKED.')
  expect(forkName('PONG reply', undefined)).toBe('PONG reply ⑂')
  expect(forkName(undefined, 'check\n  the build')).toBe('⑂ check the build')
  expect(forkName(undefined, undefined)).toBeUndefined()
  expect(forkName('p', 'x'.repeat(80))).toBe(`p ⑂ ${'x'.repeat(60)}`)
})

test('an empty conversation is not forked', () => {
  expect(forkRefusal(false)).toBe('Nothing to fork yet. Send a message first.')
  expect(forkRefusal(true)).toBeUndefined()
})

test('a managed SSH remote session refuses /fork cleanly', () => {
  const keys = ['CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST', 'CLAUDE_CODE_SSH_REMOTE', 'CLAUDE_CODE_SSH_REMOTE_TOKEN'] as const
  const prev = Object.fromEntries(keys.map(k => [k, process.env[k]]))
  process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = '1'
  process.env.CLAUDE_CODE_SSH_REMOTE = '1'
  process.env.CLAUDE_CODE_SSH_REMOTE_TOKEN = 'test-token-123456'
  try {
    const msg = forkRefusal(true)
    expect(msg).toBeTruthy()
    expect(msg).toContain('claude ssh')
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k]
      else process.env[k] = prev[k]
    }
  }
})

test('Direct Connect and SSH client TUIs refuse /fork explicitly', async () => {
  const { setDirectConnectServerUrl } = await import('../../bootstrap/state.js')
  try {
    setDirectConnectServerUrl('https://remote.example:8443')
    const dcMsg = forkRefusal(true)
    expect(dcMsg).toContain('Direct Connect')

    setDirectConnectServerUrl('ssh://dev@remote')
    const sshMsg = forkRefusal(true)
    expect(sshMsg).toContain('claude ssh')
  } finally {
    setDirectConnectServerUrl(undefined as unknown as string)
  }
})
