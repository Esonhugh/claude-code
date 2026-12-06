import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Marketplace state lives under process-wide HOME/config paths, so the add
// runs in a child whose HOME and config dir are owned by this test.
test('a git marketplace clones into temp_git_<time>_<random>..clone like official 2.1.329', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'mkt-staging-')))
  try {
    mkdirSync(join(home, 'config'), { recursive: true })
    const child = Bun.spawn([process.execPath, '-e', `
      globalThis.MACRO = { VERSION: 'test' }
      const { enableConfigs } = await import(${JSON.stringify(join(import.meta.dir, '../config.ts'))})
      enableConfigs()
      const { addMarketplaceSource } = await import(${JSON.stringify(join(import.meta.dir, 'marketplaceManager.ts'))})
      try {
        await addMarketplaceSource({ source: 'git', url: 'git@example.invalid:x/y.git' })
      } catch (error) {
        console.log(JSON.stringify(error.message))
      }
    `], {
      cwd: home,
      env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, CLAUDE_CONFIG_DIR: join(home, 'config'), GIT_SSH_COMMAND: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      stdout: 'pipe', stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    if (code !== 0) throw new Error(stderr)
    const message = JSON.parse(stdout.trim().split('\n').at(-1)!) as string
    expect(message).toContain(
      `Cloning into '${join(home, 'config', 'plugins', 'marketplaces')}/`,
    )
    expect(message).toMatch(/\/temp_git_\d{10,}_[a-z0-9]{1,6}\.\.clone'\.\.\./)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}, 60000)
