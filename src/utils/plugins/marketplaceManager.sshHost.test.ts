import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitClone } from './marketplaceManager.js'

// As official 2.1.329, the SSH failure names the host of the URL.
test.each([
  ['git@example.invalid:x/y.git', 'example.invalid'],
  ['git@GitHub.com:x/y.git', 'GitHub'],
  ['git@www.example.invalid:x/y.git', 'www.example.invalid'],
  ['git@[::1]:x/y.git', '[::1]'],
  ['git@Mixed.Example.invalid:x/y.git', 'mixed.example.invalid'],
  ['git@www.github.com:x/y.git', 'GitHub'],
])('an SSH clone failure of %s names %s', async (url, host) => {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-host-'))
  const sshCommand = process.env.GIT_SSH_COMMAND
  process.env.GIT_SSH_COMMAND = 'false'
  try {
    const result = await gitClone(url, join(dir, 'clone'))
    expect(result.stderr).toStartWith(
      `SSH authentication failed. Please ensure your SSH keys are configured for ${host}, or use an HTTPS URL instead.`,
    )
  } finally {
    if (sshCommand === undefined) delete process.env.GIT_SSH_COMMAND
    else process.env.GIT_SSH_COMMAND = sshCommand
    rmSync(dir, { recursive: true, force: true })
  }
})
