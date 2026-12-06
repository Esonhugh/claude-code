import { expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Plugin registry, settings and cache paths are process-wide, so the cases run
// in a child whose HOME and config dir are owned by this test.
if (!process.env.PLUGIN_OPS_ENTRY_HELPER_TEST_CHILD) {
  test('an archive headersHelper runs only once the user accepts it', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-helper-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          PLUGIN_OPS_ENTRY_HELPER_TEST_CHILD: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      console.log(stdout, stderr)
      expect(stderr).toMatch(/(?:^|\n) 4 pass(?:\n|$)/)
      expect(code).toBe(0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 60000)
} else {
  const root = process.env.HOME!
  ;(globalThis as any).MACRO = { VERSION: 'test' }
  const project = join(root, 'project')
  mkdirSync(project, { recursive: true })
  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(project)
  state.setCwdState(project)
  const { default: axios } = await import('axios')
  const { strToU8, zipSync } = await import('fflate')
  const mm = await import('../../utils/plugins/marketplaceManager.js')
  const ops = await import('./pluginOperations.js')

  const zip = zipSync({ 'p/.claude-plugin/plugin.json': strToU8('{"name":"helped","version":"1.0.0"}') })
  const sent: Record<string, string>[] = []
  spyOn(axios, 'get').mockImplementation((async (_url: string, config: { headers: Record<string, string> }) => {
    sent.push(config.headers)
    return { data: zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) }
  }) as never)

  const log = join(root, 'ran.log')
  const command = `echo ran >> ${log}; printf '{"X-Tok":"%s"}' "$CLAUDE_CODE_PLUGIN_NAME"`
  const ran = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0)
  const archiveUrl = 'https://cdn.example.com/helped.zip'
  const market = join(root, 'mkt')
  mkdirSync(join(market, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(market, '.claude-plugin/marketplace.json'),
    JSON.stringify({
      name: 'mkt',
      owner: { name: 'x' },
      plugins: [{ name: 'helped', strict: false, headersHelper: command, source: { source: 'archive', url: archiveUrl } }],
    }),
  )
  await mm.addMarketplaceSource({ source: 'directory', path: market })

  test('an install without the shown helper never runs it', async () => {
    const result = await ops.installPluginOp('helped@mkt', 'user').catch(e => ({ success: false, message: String(e) }))
    expect(result).toMatchObject({ success: false })
    expect(result.message).toContain('which only runs when you install or update it from its own details view')
    expect(ran()).toBe(0)
    expect(sent).toHaveLength(0)
  })

  test('an install with the accepted helper sends its headers', async () => {
    const helper = await ops.findEntryHelperForInstall('helped@mkt', 'user')
    expect(helper).toEqual({ command, archiveUrl, pluginId: 'helped@mkt' })
    const result = await ops.installPluginOp('helped@mkt', 'user', { entryHelper: helper })
    expect(result.success).toBe(true)
    expect(ran()).toBe(1)
    expect(sent[0]).toMatchObject({ 'X-Tok': 'helped' })
    expect(await ops.findEntryHelperForInstall('helped@mkt', 'user')).toBeUndefined()
  })

  test('an update runs the helper only when the shown command is accepted', async () => {
    const declined = await ops.updatePluginOp('helped@mkt', 'user', { confirmEntryHelper: async () => false })
    expect(declined).toMatchObject({
      success: false,
      aborted: true,
      message: 'Aborted \u2014 the headersHelper command was not confirmed, so it was not run.',
    })
    expect(ran()).toBe(1)
    let shown: unknown
    const accepted = await ops.updatePluginOp('helped@mkt', 'user', {
      confirmEntryHelper: async (_id, helper) => {
        shown = helper
        return true
      },
    })
    expect(shown).toEqual({ command, archiveUrl })
    expect(accepted).toMatchObject({ success: true, alreadyUpToDate: true })
    expect(ran()).toBe(2)
  })

  test('a remote policy that lands while settings load refuses the helper before it is shown, like official 2.1.329', async () => {
    const remote = await import('../remoteManagedSettings/index.js')
    const settings = await import('../../utils/settings/settings.js')
    const real = settings.getSettingsForSource
    let loaded = false
    const wait = spyOn(remote, 'waitForRemoteManagedSettingsToLoad').mockImplementation(async () => {
      loaded = true
    })
    const policy = spyOn(settings, 'getSettingsForSource').mockImplementation(source =>
      source === 'policySettings' && loaded ? ({ disableCommandPluginSources: true } as never) : real(source),
    )
    try {
      let shown = false
      await expect(
        ops.updatePluginOp('helped@mkt', 'user', { confirmEntryHelper: async () => (shown = true) }),
      ).rejects.toThrow("your organization's managed settings disable marketplace-declared commands")
      expect(shown).toBe(false)
      expect(ran()).toBe(2)
    } finally {
      wait.mockRestore()
      policy.mockRestore()
    }
  })
}
