import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Regression test for concurrent startup race: if another process creates
// ~/.claude.json and its first backup between this process's initial ENOENT
// read and findMostRecentBackup(), getConfig() must re-read the file instead
// of emitting a false "Claude configuration file not found" stderr warning.
if (!process.env.CONFIG_BACKUP_RACE_MODE) {
  async function runCase(mode: 'concurrent-create' | 'genuinely-missing') {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'config-backup-race-')))
    const configDir = join(home, 'config')
    mkdirSync(join(configDir, 'backups'), { recursive: true })
    try {
      const child = Bun.spawn([process.execPath, import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: configDir,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          CONFIG_BACKUP_RACE_MODE: mode,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      return { code, stdout: stdout.trim(), stderr }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }

  test('re-reads config instead of warning when another process creates file and backup concurrently', async () => {
    const result = await runCase('concurrent-create')
    expect(result.code).toBe(0)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toMatchObject({ numStartups: 42 })
  }, 30000)

  test('still warns on stderr when config file is genuinely missing and a backup exists', async () => {
    const result = await runCase('genuinely-missing')
    expect(result.code).toBe(0)
    expect(result.stderr).toContain('Claude configuration file not found at:')
    expect(result.stderr).toContain('A backup file exists at:')
  }, 30000)
} else {
  ;(globalThis as typeof globalThis & { MACRO: { VERSION: string } }).MACRO = {
    VERSION: 'test',
  }
  const mode = process.env.CONFIG_BACKUP_RACE_MODE
  const { enableConfigs, getGlobalConfig } = await import('./config.js')
  const { getGlobalClaudeFile } = await import('./env.js')
  const { getFsImplementation, setFsImplementation } = await import('./fsOperations.js')
  const file = getGlobalClaudeFile()
  const backupFile = join(process.env.CLAUDE_CONFIG_DIR!, 'backups', '.claude.json.backup.1700000000000')
  writeFileSync(backupFile, JSON.stringify({ numStartups: 1 }))

  if (mode === 'concurrent-create') {
    const realFs = getFsImplementation()
    let injectedEnoent = false
    setFsImplementation({
      ...realFs,
      readFileSync: ((path: string, options: { encoding: BufferEncoding }) => {
        if (path === file && !injectedEnoent) {
          injectedEnoent = true
          // Simulate another process writing the config right after our ENOENT read.
          writeFileSync(file, JSON.stringify({ numStartups: 42 }))
          throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {
            code: 'ENOENT',
          })
        }
        return realFs.readFileSync(path, options)
      }) as typeof realFs.readFileSync,
    })
  }

  enableConfigs()
  const loaded = getGlobalConfig()
  process.stdout.write(JSON.stringify({ numStartups: loaded.numStartups }))
}
