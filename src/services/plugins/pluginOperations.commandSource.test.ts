import { expect, spyOn, test } from 'bun:test'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// Plugin registry, settings and cache paths are process-wide, so the cases run
// in a child whose HOME and config dir are owned by this test.
if (
  !process.env.PLUGIN_OPS_COMMAND_SOURCE_TEST_CHILD &&
  !process.env.PLUGIN_OPS_COMMAND_SOURCE_ZIP_TEST_CHILD
) {
  test('command plugin sources run only after the user accepts the command', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-cmd-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          PLUGIN_OPS_COMMAND_SOURCE_TEST_CHILD: '1',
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
      expect(stderr).toMatch(/(?:^|\n) 18 pass(?:\n|$)/)
      expect(code).toBe(0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 60000)

  test('mode: link command sources materialize real content in ZIP cache mode across install, update, and evicted restores', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-cmd-zip-')))
    try {
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          TMPDIR: home,
          CLAUDE_CONFIG_DIR: join(home, 'config'),
          CLAUDE_CODE_PLUGIN_USE_ZIP_CACHE: '1',
          CLAUDE_CODE_PLUGIN_CACHE_DIR: join(home, 'zip-cache'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          PLUGIN_OPS_COMMAND_SOURCE_ZIP_TEST_CHILD: '1',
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
      expect(stderr).toMatch(/(?:^|\n) 6 pass(?:\n|$)/)
      expect(code).toBe(0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 60000)
} else if (process.env.PLUGIN_OPS_COMMAND_SOURCE_TEST_CHILD) {
  const root = process.env.HOME!
  ;(globalThis as any).MACRO = { VERSION: 'test' }
  const project = join(root, 'project')
  mkdirSync(project, { recursive: true })
  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(project)
  state.setCwdState(project)
  const mm = await import('../../utils/plugins/marketplaceManager.js')
  const ops = await import('./pluginOperations.js')
  const installed = await import(
    '../../utils/plugins/installedPluginsManager.js'
  )
  const loader = await import('../../utils/plugins/pluginLoader.js')

  const producer = join(root, 'producer')
  mkdirSync(join(producer, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(producer, '.claude-plugin/plugin.json'),
    JSON.stringify({ name: 'made', version: '1.0.0' }),
  )
  mkdirSync(join(producer, 'skills/s'), { recursive: true })
  writeFileSync(join(producer, 'skills/s/SKILL.md'), '---\nname: s\ndescription: d\n---\nbody')
  const log = join(root, 'ran.log')
  const command = (tag: string) => `echo ${tag} >> ${log}; echo ${producer}`
  const ran = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [])

  const producerEntryVer = join(root, 'producer-entryver')
  mkdirSync(join(producerEntryVer, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(producerEntryVer, '.claude-plugin/plugin.json'),
    JSON.stringify({ name: 'entryver' }),
  )
  mkdirSync(join(producerEntryVer, 'skills/s'), { recursive: true })
  writeFileSync(
    join(producerEntryVer, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\nentryver',
  )

  const producerNoVer = join(root, 'producer-nover')
  mkdirSync(join(producerNoVer, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(producerNoVer, '.claude-plugin/plugin.json'),
    JSON.stringify({ name: 'nover' }),
  )
  mkdirSync(join(producerNoVer, 'skills/s'), { recursive: true })
  writeFileSync(
    join(producerNoVer, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\nnover',
  )

  const realSymProducer = join(root, 'producer-real-sym')
  mkdirSync(join(realSymProducer, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(realSymProducer, '.claude-plugin/plugin.json'),
    JSON.stringify({ name: 'symp', version: '1.0.0' }),
  )
  mkdirSync(join(realSymProducer, 'skills/s'), { recursive: true })
  writeFileSync(
    join(realSymProducer, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\nsymp',
  )
  const linkSymProducer = join(root, 'producer-link-sym')
  symlinkSync(realSymProducer, linkSymProducer)

  const producerLink1 = join(root, 'producer-link-mode-1')
  mkdirSync(join(producerLink1, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(producerLink1, '.claude-plugin/plugin.json'),
    JSON.stringify({ name: 'linkp', version: '1.0.0' }),
  )
  mkdirSync(join(producerLink1, 'skills/s'), { recursive: true })
  writeFileSync(
    join(producerLink1, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\nlink1',
  )

  const producerLink2 = join(root, 'producer-link-mode-2')
  mkdirSync(join(producerLink2, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(producerLink2, '.claude-plugin/plugin.json'),
    JSON.stringify({ name: 'linkp', version: '1.0.0' }),
  )
  mkdirSync(join(producerLink2, 'skills/s'), { recursive: true })
  writeFileSync(
    join(producerLink2, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\nlink1',
  )

  const linkModeSym = join(root, 'producer-link-mode-sym')
  symlinkSync(producerLink1, linkModeSym)

  const producerMulti = join(root, 'producer-multi-scope')
  mkdirSync(join(producerMulti, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(producerMulti, '.claude-plugin/plugin.json'),
    JSON.stringify({ name: 'multiscope', version: '1.0.0' }),
  )
  mkdirSync(join(producerMulti, 'skills/s'), { recursive: true })
  writeFileSync(
    join(producerMulti, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\nmulti v1',
  )

  const market = join(root, 'mkt')
  mkdirSync(join(market, '.claude-plugin'), { recursive: true })
  const buildManifest = (madeTag: string) => ({
    name: 'mkt',
    owner: { name: 'x' },
    plugins: [
      { name: 'made', source: { source: 'command', command: command(madeTag) } },
      {
        name: 'entryver',
        version: '2.3.0',
        source: { source: 'command', command: `echo ${producerEntryVer}` },
      },
      {
        name: 'nover',
        source: { source: 'command', command: `echo ${producerNoVer}` },
      },
      {
        name: 'symp',
        source: { source: 'command', command: `echo ${linkSymProducer}` },
      },
      {
        name: 'linkp',
        source: {
          source: 'command',
          command: `echo ${linkModeSym}`,
          mode: 'link',
        },
      },
      {
        name: 'multiscope',
        source: { source: 'command', command: `echo ${producerMulti}` },
      },
    ],
  })
  const publish = async (tag: string) => {
    writeFileSync(
      join(market, '.claude-plugin/marketplace.json'),
      JSON.stringify(buildManifest(tag)),
    )
    await mm.refreshMarketplace('mkt')
  }
  writeFileSync(
    join(market, '.claude-plugin/marketplace.json'),
    JSON.stringify(buildManifest('first')),
  )
  await mm.addMarketplaceSource({ source: 'directory', path: market })

  const recordFor = (pluginId: string) => {
    installed.clearInstalledPluginsCache()
    return installed.loadInstalledPluginsFromDisk().plugins[pluginId]?.[0]
  }
  const record = () => recordFor('made@mkt')
  const installedPluginsJsonPath = join(
    process.env.CLAUDE_CONFIG_DIR!,
    'plugins',
    'installed_plugins.json',
  )

  test('an install that cannot show the command, or is declined, never runs it', async () => {
    await expect(ops.installPluginOp('made@mkt', 'user')).rejects.toThrow(/has not been reviewed/)
    const declined = await ops.installPluginOp('made@mkt', 'user', {
      confirmCommandSource: async () => false,
    })
    expect(declined).toMatchObject({ success: false })
    expect(ran()).toEqual([])
    expect(record()).toBeUndefined()
    expect(existsSync(join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'))).toBe(false)
  })

  test('an accepted install runs the command and records it', async () => {
    let shown: string | undefined
    const result = await ops.installPluginOp('made@mkt', 'user', {
      confirmCommandSource: async (_id, source) => {
        shown = source.command
        return true
      },
    })
    expect(result.success).toBe(true)
    expect(shown).toBe(command('first'))
    expect(ran()).toEqual(['first'])
    const rec = record()!
    expect(rec.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(rec.installPath.endsWith(join('made', rec.version!))).toBe(true)
    expect(rec.sourceCommand).toBe(command('first'))
    expect(rec.sourceProducerPath).toBe(realpathSync(producer))
    expect(existsSync(join(rec.installPath, 'skills/s/SKILL.md'))).toBe(true)
  })

  test('an update without a confirmation refuses a changed command', async () => {
    await publish('second')
    await expect(ops.updatePluginOp('made@mkt', 'user')).rejects.toThrow(/changed the command/)
    expect(ran()).toEqual(['first'])
  })

  test('an accepted changed command is recorded even when the output is unchanged', async () => {
    const expectedVersion = record()!.version!
    const result = await ops.updatePluginOp('made@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(result).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: expectedVersion,
    })
    expect(result.message).toContain(`already at the latest version (${expectedVersion})`)
    expect(ran()).toEqual(['first', 'second'])
    expect(record()?.sourceCommand).toBe(command('second'))
    expect(record()?.sourceProducerPath).toBe(realpathSync(producer))

    const repeat = await ops.updatePluginOp('made@mkt', 'user')
    expect(repeat).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: expectedVersion,
    })
    expect(repeat.message).toContain(`already at the latest version (${expectedVersion})`)
    expect(ran()).toEqual(['first', 'second', 'second'])
  })

  // Official 2.1.332 EH/Ln: managed disableCommandPluginSources (unset:
  // allowManagedHooksOnly) stops command-sourced plugins from installing,
  // updating or loading, before any command is shown or run.
  const settings = await import('../../utils/settings/settings.js')
  const DISABLED =
    "Command-sourced plugins are disabled by your organization's managed settings (disableCommandPluginSources / allowManagedHooksOnly). The plugin was not installed or updated and its command was not run."
  const underPolicy = async <T>(policy: Record<string, unknown>, run: () => Promise<T>): Promise<T> => {
    const original = settings.getSettingsForSource
    const spy = spyOn(settings, 'getSettingsForSource').mockImplementation(
      (source => (source === 'policySettings' ? policy : original(source))) as typeof original,
    )
    try {
      return await run()
    } finally {
      spy.mockRestore()
    }
  }

  test('the managed lockdown refuses a command-sourced install and update without asking', async () => {
    let asked = false
    const confirmCommandSource = async () => {
      asked = true
      return true
    }
    for (const policy of [{ allowManagedHooksOnly: true }, { disableAllHooks: true }]) {
      await underPolicy(policy, async () => {
        await expect(ops.installPluginOp('made@mkt', 'project', { confirmCommandSource })).rejects.toMatchObject({
          message: DISABLED,
          failureCode: 'command_source_inactive',
        })
        expect(await ops.updatePluginOp('made@mkt', 'user', { confirmCommandSource })).toMatchObject({
          success: false,
          aborted: true,
          message: DISABLED,
          failureCode: 'command_source_inactive',
        })
      })
      // An explicit false lifts allowManagedHooksOnly / disableAllHooks lockdown.
      await underPolicy({ ...policy, disableCommandPluginSources: false }, async () => {
        expect((await ops.updatePluginOp('made@mkt', 'user')).success).toBe(true)
      })
    }
    expect(asked).toBe(false)
    expect(ran()).toEqual(['first', 'second', 'second', 'second', 'second'])
  })

  test('the managed lockdown keeps an installed command-sourced plugin from loading', async () => {
    const load = async () => {
      loader.clearPluginCache()
      return loader.loadAllPlugins()
    }
    const { enabled, errors } = await underPolicy({ disableCommandPluginSources: true }, load)
    expect(enabled.map(p => p.name)).not.toContain('made')
    expect(errors).toContainEqual(expect.objectContaining({ type: 'generic-error', plugin: 'made', error: DISABLED }))
    expect((await load()).enabled.map(p => p.name)).toContain('made')
  })

  test('an update detects producer content changes when plugin.json version stays 1.0.0', async () => {
    const prevRec = record()!
    writeFileSync(
      join(producer, 'skills/s/SKILL.md'),
      '---\nname: s\ndescription: d\n---\nupdated body',
    )
    const result = await ops.updatePluginOp('made@mkt', 'user')
    expect(result.success).toBe(true)
    expect(result.alreadyUpToDate).toBeFalsy()
    expect(result.oldVersion).toBe(prevRec.version)
    expect(result.newVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(result.newVersion).not.toBe(prevRec.version)

    const nextRec = record()!
    expect(nextRec.version).toBe(result.newVersion)
    expect(nextRec.installPath.endsWith(join('made', result.newVersion!))).toBe(true)
    expect(nextRec.sourceProducerPath).toBe(realpathSync(producer))
    expect(readFileSync(join(nextRec.installPath, 'skills/s/SKILL.md'), 'utf8')).toContain(
      'updated body',
    )
    expect(existsSync(join(prevRec.installPath, '.orphaned_at'))).toBe(true)
  })

  test('command plugin with entry.version only records suffixed version on install and update', async () => {
    const installRes = await ops.installPluginOp('entryver@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)
    const rec = recordFor('entryver@mkt')!
    expect(rec.version).toMatch(/^2\.3\.0-[0-9a-f]{12}$/)
    expect(rec.installPath.endsWith(join('entryver', rec.version!))).toBe(true)
    expect(rec.sourceProducerPath).toBe(realpathSync(producerEntryVer))

    const updateRes = await ops.updatePluginOp('entryver@mkt', 'user')
    expect(updateRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: rec.version,
    })
    expect(updateRes.message).toContain(`already at the latest version (${rec.version})`)
    expect(recordFor('entryver@mkt')?.sourceProducerPath).toBe(
      realpathSync(producerEntryVer),
    )
  })

  test('command plugin without any base version records bare 12-hex content version', async () => {
    const installRes = await ops.installPluginOp('nover@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)
    const rec = recordFor('nover@mkt')!
    expect(rec.version).toMatch(/^[0-9a-f]{12}$/)
    expect(rec.installPath.endsWith(join('nover', rec.version!))).toBe(true)
    expect(rec.sourceProducerPath).toBe(realpathSync(producerNoVer))
  })

  test('symlinked producer directory keeps reviewed command and records resolved realpath', async () => {
    const installRes = await ops.installPluginOp('symp@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)
    const rec = recordFor('symp@mkt')!
    expect(rec.sourceCommand).toBe(`echo ${linkSymProducer}`)
    expect(rec.sourceProducerPath).toBe(realpathSync(realSymProducer))
    expect(rec.sourceProducerPath).not.toBe(linkSymProducer)
  })

  test('legacy unsuffixed record migrates cleanly on update without re-prompting', async () => {
    const legacyInstallPath = join(
      process.env.CLAUDE_CONFIG_DIR!,
      'plugins',
      'cache',
      'mkt',
      'made',
      '1.0.0',
    )
    mkdirSync(legacyInstallPath, { recursive: true })
    writeFileSync(join(legacyInstallPath, 'marker'), 'legacy')

    const raw = JSON.parse(readFileSync(installedPluginsJsonPath, 'utf8'))
    const entry = raw.plugins['made@mkt'][0]
    entry.version = '1.0.0'
    entry.installPath = legacyInstallPath
    entry.sourceCommand = command('second')
    delete entry.sourceProducerPath
    writeFileSync(installedPluginsJsonPath, JSON.stringify(raw, null, 2))
    installed.clearInstalledPluginsCache()

    const result = await ops.updatePluginOp('made@mkt', 'user')
    expect(result.success).toBe(true)
    expect(result.alreadyUpToDate).toBeFalsy()
    expect(result.oldVersion).toBe('1.0.0')
    expect(result.newVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)

    const migrated = record()!
    expect(migrated.version).toBe(result.newVersion)
    expect(migrated.installPath.endsWith(join('made', result.newVersion!))).toBe(true)
    expect(migrated.sourceCommand).toBe(command('second'))
    expect(migrated.sourceProducerPath).toBe(realpathSync(producer))
    expect(existsSync(join(legacyInstallPath, '.orphaned_at'))).toBe(true)
  })

  test('legacy suffixed or versionless record missing sourceProducerPath backfills on update, and moved identical producer updates it', async () => {
    // 1. Already-suffixed record missing sourceProducerPath
    const madeVersion = record()!.version!
    const raw1 = JSON.parse(readFileSync(installedPluginsJsonPath, 'utf8'))
    delete raw1.plugins['made@mkt'][0].sourceProducerPath
    // 2. Versionless <12hex> record missing sourceProducerPath
    const noverVersion = recordFor('nover@mkt')!.version!
    delete raw1.plugins['nover@mkt'][0].sourceProducerPath
    writeFileSync(installedPluginsJsonPath, JSON.stringify(raw1, null, 2))
    installed.clearInstalledPluginsCache()

    const madeRes = await ops.updatePluginOp('made@mkt', 'user')
    expect(madeRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: madeVersion,
    })
    expect(madeRes.message).toContain(`already at the latest version (${madeVersion})`)
    expect(record()?.sourceProducerPath).toBe(realpathSync(producer))

    const noverRes = await ops.updatePluginOp('nover@mkt', 'user')
    expect(noverRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: noverVersion,
    })
    expect(recordFor('nover@mkt')?.sourceProducerPath).toBe(
      realpathSync(producerNoVer),
    )

    // 3. Producer symlink repointed to identical copy directory (same content hash, different realpath)
    const realSymProducerCopy = join(root, 'producer-real-sym-copy')
    cpSync(realSymProducer, realSymProducerCopy, { recursive: true })
    unlinkSync(linkSymProducer)
    symlinkSync(realSymProducerCopy, linkSymProducer)

    const symRes = await ops.updatePluginOp('symp@mkt', 'user')
    expect(symRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
    })
    expect(recordFor('symp@mkt')?.sourceProducerPath).toBe(
      realpathSync(realSymProducerCopy),
    )
    expect(recordFor('symp@mkt')?.sourceProducerPath).not.toBe(
      realpathSync(realSymProducer),
    )
  })

  test('cold cache load of legacy version "unknown" command records avoids unknown-<12hex> paths', async () => {
    const noverExpectedVersion = recordFor('nover@mkt')!.version!
    const entryverExpectedVersion = recordFor('entryver@mkt')!.version!
    expect(noverExpectedVersion).toMatch(/^[0-9a-f]{12}$/)
    expect(entryverExpectedVersion).toMatch(/^2\.3\.0-[0-9a-f]{12}$/)

    const cacheMktDir = join(
      process.env.CLAUDE_CONFIG_DIR!,
      'plugins',
      'cache',
      'mkt',
    )
    rmSync(join(cacheMktDir, 'nover'), { recursive: true, force: true })
    rmSync(join(cacheMktDir, 'entryver'), { recursive: true, force: true })

    const raw = JSON.parse(readFileSync(installedPluginsJsonPath, 'utf8'))
    raw.plugins['nover@mkt'][0].version = 'unknown'
    raw.plugins['nover@mkt'][0].installPath = join(
      cacheMktDir,
      'nover',
      'unknown',
    )
    delete raw.plugins['nover@mkt'][0].sourceProducerPath

    raw.plugins['entryver@mkt'][0].version = 'unknown'
    raw.plugins['entryver@mkt'][0].installPath = join(
      cacheMktDir,
      'entryver',
      'unknown',
    )
    delete raw.plugins['entryver@mkt'][0].sourceProducerPath

    writeFileSync(installedPluginsJsonPath, JSON.stringify(raw, null, 2))
    installed.clearInstalledPluginsCache()
    loader.clearPluginCache()

    const loaded = await loader.loadAllPlugins()
    expect(loaded.errors).toEqual([])

    const loadedNoVer = loaded.enabled.find(p => p.source === 'nover@mkt')
    const loadedEntryVer = loaded.enabled.find(p => p.source === 'entryver@mkt')
    expect(loadedNoVer).toBeDefined()
    expect(loadedEntryVer).toBeDefined()

    expect(loadedNoVer!.path).toBe(
      join(cacheMktDir, 'nover', noverExpectedVersion),
    )
    expect(loadedNoVer!.path).not.toContain('unknown-')

    expect(loadedEntryVer!.path).toBe(
      join(cacheMktDir, 'entryver', entryverExpectedVersion),
    )
    expect(loadedEntryVer!.path).not.toContain('unknown-')
  })

  test('mode: link legacy unsuffixed ("1.0.0") and "unknown" records migrate cleanly on updatePluginOp', async () => {
    const installRes = await ops.installPluginOp('linkp@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)

    const initialRec = recordFor('linkp@mkt')!
    const expectedVersion = initialRec.version!
    const realLink1 = realpathSync(producerLink1)
    expect(expectedVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(initialRec.sourceCommand).toBe(`echo ${linkModeSym} [mode: link]`)
    expect(initialRec.sourceProducerPath).toBe(realLink1)
    expect(lstatSync(join(initialRec.installPath, 'skills')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(initialRec.installPath, 'skills'))).toBe(
      join(realLink1, 'skills'),
    )

    const cacheLinkDir = join(
      process.env.CLAUDE_CONFIG_DIR!,
      'plugins',
      'cache',
      'mkt',
      'linkp',
    )

    // Legacy unsuffixed "1.0.0" record
    const legacy100Path = join(cacheLinkDir, '1.0.0')
    mkdirSync(legacy100Path, { recursive: true })
    rmSync(initialRec.installPath, { recursive: true, force: true })
    const raw100 = JSON.parse(readFileSync(installedPluginsJsonPath, 'utf8'))
    raw100.plugins['linkp@mkt'][0].version = '1.0.0'
    raw100.plugins['linkp@mkt'][0].installPath = legacy100Path
    delete raw100.plugins['linkp@mkt'][0].sourceProducerPath
    writeFileSync(installedPluginsJsonPath, JSON.stringify(raw100, null, 2))
    installed.clearInstalledPluginsCache()

    const migrate100 = await ops.updatePluginOp('linkp@mkt', 'user')
    expect(migrate100.success).toBe(true)
    expect(migrate100.alreadyUpToDate).toBeFalsy()
    expect(migrate100.newVersion).toBe(expectedVersion)
    const rec100 = recordFor('linkp@mkt')!
    expect(rec100.version).toBe(expectedVersion)
    expect(rec100.sourceProducerPath).toBe(realLink1)
    expect(lstatSync(join(rec100.installPath, 'skills')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(rec100.installPath, 'skills'))).toBe(
      join(realLink1, 'skills'),
    )

    // Legacy "unknown" record
    const legacyUnknownPath = join(cacheLinkDir, 'unknown')
    mkdirSync(legacyUnknownPath, { recursive: true })
    rmSync(rec100.installPath, { recursive: true, force: true })
    const rawUnknown = JSON.parse(readFileSync(installedPluginsJsonPath, 'utf8'))
    rawUnknown.plugins['linkp@mkt'][0].version = 'unknown'
    rawUnknown.plugins['linkp@mkt'][0].installPath = legacyUnknownPath
    delete rawUnknown.plugins['linkp@mkt'][0].sourceProducerPath
    writeFileSync(installedPluginsJsonPath, JSON.stringify(rawUnknown, null, 2))
    installed.clearInstalledPluginsCache()

    const migrateUnknown = await ops.updatePluginOp('linkp@mkt', 'user')
    expect(migrateUnknown.success).toBe(true)
    expect(migrateUnknown.alreadyUpToDate).toBeFalsy()
    expect(migrateUnknown.newVersion).toBe(expectedVersion)
    const recUnknown = recordFor('linkp@mkt')!
    expect(recUnknown.version).toBe(expectedVersion)
    expect(recUnknown.sourceProducerPath).toBe(realLink1)
    expect(lstatSync(join(recUnknown.installPath, 'skills')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(recUnknown.installPath, 'skills'))).toBe(
      join(realLink1, 'skills'),
    )
  })

  test('mode: link updates cleanly when producer symlink retargets or gains a new top-level entry', async () => {
    const prevRec = recordFor('linkp@mkt')!
    const realLink2 = realpathSync(producerLink2)

    // 1. Repoint symlink to producerLink2 (different realpath, identical file content)
    unlinkSync(linkModeSym)
    symlinkSync(producerLink2, linkModeSym)

    const repointRes = await ops.updatePluginOp('linkp@mkt', 'user')
    expect(repointRes.success).toBe(true)
    expect(repointRes.alreadyUpToDate).toBeFalsy()
    expect(repointRes.newVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(repointRes.newVersion).not.toBe(prevRec.version)
    const rec2 = recordFor('linkp@mkt')!
    expect(rec2.sourceProducerPath).toBe(realLink2)
    expect(lstatSync(join(rec2.installPath, 'skills')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(rec2.installPath, 'skills'))).toBe(
      join(realLink2, 'skills'),
    )

    // 2. Add a new top-level file in producerLink2
    writeFileSync(join(producerLink2, 'EXTRA.md'), 'extra top-level file')
    const addEntryRes = await ops.updatePluginOp('linkp@mkt', 'user')
    expect(addEntryRes.success).toBe(true)
    expect(addEntryRes.alreadyUpToDate).toBeFalsy()
    expect(addEntryRes.newVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(addEntryRes.newVersion).not.toBe(rec2.version)
    const rec3 = recordFor('linkp@mkt')!
    expect(rec3.sourceProducerPath).toBe(realLink2)
    expect(lstatSync(join(rec3.installPath, 'EXTRA.md')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(rec3.installPath, 'EXTRA.md'))).toBe(
      join(realLink2, 'EXTRA.md'),
    )
  })

  test('mode: link restores evicted cache on unchanged updatePluginOp and cold loadAllPlugins()', async () => {
    const rec = recordFor('linkp@mkt')!
    const realLink2 = realpathSync(producerLink2)

    // 1. Evict cache and run unchanged updatePluginOp (cache-restore branch)
    rmSync(rec.installPath, { recursive: true, force: true })
    expect(existsSync(rec.installPath)).toBe(false)

    const restoreRes = await ops.updatePluginOp('linkp@mkt', 'user')
    expect(restoreRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: rec.version,
    })
    expect(existsSync(rec.installPath)).toBe(true)
    expect(lstatSync(join(rec.installPath, 'skills')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(rec.installPath, 'skills'))).toBe(
      join(realLink2, 'skills'),
    )

    // 2. Evict cache again and run cold loadAllPlugins()
    rmSync(rec.installPath, { recursive: true, force: true })
    expect(existsSync(rec.installPath)).toBe(false)
    installed.clearInstalledPluginsCache()
    loader.clearPluginCache()

    const loaded = await loader.loadAllPlugins()
    expect(loaded.errors).toEqual([])
    const loadedLink = loaded.enabled.find(p => p.source === 'linkp@mkt')
    expect(loadedLink).toBeDefined()
    expect(loadedLink!.path).toBe(rec.installPath)
    expect(lstatSync(join(loadedLink!.path, 'skills')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(loadedLink!.path, 'skills'))).toBe(
      join(realLink2, 'skills'),
    )
  })

  test('mismatched command record with stale version and matching installPath heals version without rewriting on unchanged repeat', async () => {
    const currentRec = record()!
    const expectedVersion = currentRec.version!
    expect(expectedVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)

    // Corrupt only `version` to stale unsuffixed "1.0.0" while keeping suffixed installPath,
    // matching sourceCommand, and matching sourceProducerPath.
    const raw = JSON.parse(readFileSync(installedPluginsJsonPath, 'utf8'))
    raw.plugins['made@mkt'][0].version = '1.0.0'
    writeFileSync(installedPluginsJsonPath, JSON.stringify(raw, null, 2))
    installed.clearInstalledPluginsCache()

    const healRes = await ops.updatePluginOp('made@mkt', 'user')
    expect(healRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: expectedVersion,
    })
    expect(record()?.version).toBe(expectedVersion)
    expect(record()?.installPath).toBe(currentRec.installPath)
    expect(record()?.sourceCommand).toBe(currentRec.sourceCommand)
    expect(record()?.sourceProducerPath).toBe(currentRec.sourceProducerPath)

    // Subsequent unchanged update must NOT rewrite installed_plugins.json
    const diskBytesBefore = readFileSync(installedPluginsJsonPath, 'utf8')
    await Bun.sleep(15)
    const noopRes = await ops.updatePluginOp('made@mkt', 'user')
    expect(noopRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: expectedVersion,
    })
    const diskBytesAfter = readFileSync(installedPluginsJsonPath, 'utf8')
    expect(diskBytesAfter).toBe(diskBytesBefore)
  })

  test('multi-scope shared command cache avoids premature orphaning and heals evicted cache, stale version, and corrupt relative sourceProducerPath per scope', async () => {
    const recordsFor = (pluginId: string) => {
      installed.clearInstalledPluginsCache()
      return installed.loadInstalledPluginsFromDisk().plugins[pluginId] ?? []
    }
    const findScopeRecord = (scope: 'user' | 'project') =>
      recordsFor('multiscope@mkt').find(inst => inst.scope === scope)

    const userInstall = await ops.installPluginOp('multiscope@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(userInstall.success).toBe(true)
    const projectInstall = await ops.installPluginOp(
      'multiscope@mkt',
      'project',
      { confirmCommandSource: async () => true },
    )
    expect(projectInstall.success).toBe(true)

    const userRec1 = findScopeRecord('user')!
    const projectRec1 = findScopeRecord('project')!
    expect(userRec1.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(projectRec1.version).toBe(userRec1.version)
    expect(projectRec1.installPath).toBe(userRec1.installPath)
    const sharedV1Path = userRec1.installPath
    const realMulti = realpathSync(producerMulti)
    expect(userRec1.sourceProducerPath).toBe(realMulti)
    expect(projectRec1.sourceProducerPath).toBe(realMulti)
    expect(existsSync(join(sharedV1Path, '.orphaned_at'))).toBe(false)

    // Mutate producer content and update ONLY project scope
    writeFileSync(
      join(producerMulti, 'skills/s/SKILL.md'),
      '---\nname: s\ndescription: d\n---\nmulti v2',
    )
    const projectUpdate = await ops.updatePluginOp('multiscope@mkt', 'project')
    expect(projectUpdate.success).toBe(true)
    expect(projectUpdate.alreadyUpToDate).toBeFalsy()
    expect(projectUpdate.newVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(projectUpdate.newVersion).not.toBe(userRec1.version)

    const projectRec2 = findScopeRecord('project')!
    const userRecAfterProjectUpdate = findScopeRecord('user')!
    const v2Path = projectRec2.installPath
    expect(v2Path).not.toBe(sharedV1Path)
    // Shared v1 cache MUST NOT be orphaned while user scope still references it
    expect(existsSync(join(sharedV1Path, '.orphaned_at'))).toBe(false)
    expect(userRecAfterProjectUpdate.version).toBe(userRec1.version)
    expect(userRecAfterProjectUpdate.installPath).toBe(sharedV1Path)

    // Combine: evicted cache + stale version + corrupted relative sourceProducerPath on project scope ONLY
    rmSync(v2Path, { recursive: true, force: true })
    expect(existsSync(v2Path)).toBe(false)

    const raw = JSON.parse(readFileSync(installedPluginsJsonPath, 'utf8'))
    const rawProject = raw.plugins['multiscope@mkt'].find(
      (inst: { scope: string }) => inst.scope === 'project',
    )
    rawProject.version = '1.0.0'
    rawProject.sourceProducerPath = 'relative/corrupt/producer'
    writeFileSync(installedPluginsJsonPath, JSON.stringify(raw, null, 2))
    installed.clearInstalledPluginsCache()

    // Zod schema strips invalid relative sourceProducerPath on load without breaking sibling scope
    expect(findScopeRecord('project')?.sourceProducerPath).toBeUndefined()
    expect(findScopeRecord('user')?.sourceProducerPath).toBe(realMulti)

    const userSnapshotBeforeHeal = { ...findScopeRecord('user')! }

    // Single update heals evicted cache, stale version, and stripped sourceProducerPath without mutating user scope
    const healRes = await ops.updatePluginOp('multiscope@mkt', 'project')
    expect(healRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: projectUpdate.newVersion,
    })
    expect(existsSync(v2Path)).toBe(true)
    expect(readFileSync(join(v2Path, 'skills/s/SKILL.md'), 'utf8')).toContain(
      'multi v2',
    )
    const healedProject = findScopeRecord('project')!
    expect(healedProject.version).toBe(projectUpdate.newVersion)
    expect(healedProject.installPath).toBe(v2Path)
    expect(healedProject.sourceProducerPath).toBe(realMulti)
    expect(findScopeRecord('user')).toEqual(userSnapshotBeforeHeal)

    // Updating user scope to v2 now leaves zero references to sharedV1Path -> orphaned
    const userUpdate = await ops.updatePluginOp('multiscope@mkt', 'user')
    expect(userUpdate.success).toBe(true)
    expect(userUpdate.newVersion).toBe(projectUpdate.newVersion)
    expect(existsSync(join(sharedV1Path, '.orphaned_at'))).toBe(true)
  })
} else {
  const root = process.env.HOME!
  ;(globalThis as any).MACRO = { VERSION: 'test' }
  const project = join(root, 'project')
  mkdirSync(project, { recursive: true })
  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(project)
  state.setCwdState(project)
  const mm = await import('../../utils/plugins/marketplaceManager.js')
  const ops = await import('./pluginOperations.js')
  const installed = await import(
    '../../utils/plugins/installedPluginsManager.js'
  )
  const loader = await import('../../utils/plugins/pluginLoader.js')
  const { unzipSync } = await import('fflate')

  const outsideSecret = join(root, 'outside-secret.txt')
  writeFileSync(outsideSecret, 'TOP_SECRET_DO_NOT_ARCHIVE')

  const prod1 = join(root, 'zip-link-prod-1')
  mkdirSync(join(prod1, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(prod1, '.claude-plugin/plugin.json'),
    JSON.stringify({
      name: 'ziplink',
      version: '1.0.0',
      description: 'zip link plugin v1',
    }),
  )
  mkdirSync(join(prod1, 'skills/s'), { recursive: true })
  writeFileSync(
    join(prod1, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\nv1 skill',
  )
  mkdirSync(join(prod1, 'commands'), { recursive: true })
  writeFileSync(join(prod1, 'commands/hi.md'), '# hi v1')
  mkdirSync(join(prod1, 'agents'), { recursive: true })
  writeFileSync(join(prod1, 'agents/a.md'), 'agent v1')
  // Safe internal relative symlink
  symlinkSync('../agents/a.md', join(prod1, 'commands/ref.md'))
  // .git directory MUST be excluded from the published ZIP
  mkdirSync(join(prod1, '.git'), { recursive: true })
  writeFileSync(join(prod1, '.git/HEAD'), 'ref: refs/heads/main\n')
  // Nested external and dangling symlinks MUST be excluded by ZIP staging
  symlinkSync(outsideSecret, join(prod1, 'commands/leak-nested.md'))
  symlinkSync(join(root, 'does-not-exist'), join(prod1, 'commands/dangling-nested'))

  const prod2 = join(root, 'zip-link-prod-2')
  mkdirSync(join(prod2, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(prod2, '.claude-plugin/plugin.json'),
    JSON.stringify({
      name: 'ziplink',
      version: '1.1.0',
      description: 'zip link plugin v2',
    }),
  )
  mkdirSync(join(prod2, 'skills/s'), { recursive: true })
  writeFileSync(
    join(prod2, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\nv2 skill',
  )
  mkdirSync(join(prod2, 'commands'), { recursive: true })
  writeFileSync(join(prod2, 'commands/hi.md'), '# hi v2')
  // Worktree .git file and external symlink MUST be excluded
  writeFileSync(join(prod2, '.git'), 'gitdir: /tmp/fake-worktree\n')
  symlinkSync(outsideSecret, join(prod2, 'commands/leak2.md'))

  const linkSym = join(root, 'zip-link-sym')
  symlinkSync(prod1, linkSym)

  // Producer for Gap 1 + Gap 3: top-level regular files, top-level internal symlink, executable hook script
  const prodRich = join(root, 'zip-link-rich')
  mkdirSync(join(prodRich, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(prodRich, '.claude-plugin/plugin.json'),
    JSON.stringify({
      name: 'ziprich',
      version: '1.0.0',
      description: 'rich link plugin',
    }),
  )
  writeFileSync(
    join(prodRich, 'SKILL.md'),
    '---\nname: root-skill\ndescription: root\n---\nroot skill body\n',
  )
  writeFileSync(
    join(prodRich, '.mcp.json'),
    JSON.stringify({ mcpServers: {} }),
  )
  mkdirSync(join(prodRich, 'docs'), { recursive: true })
  writeFileSync(join(prodRich, 'docs/guide.md'), 'top-level internal guide\n')
  symlinkSync('docs/guide.md', join(prodRich, 'GUIDE.md'))
  mkdirSync(join(prodRich, 'hooks'), { recursive: true })
  const hookScript = join(prodRich, 'hooks/run.sh')
  writeFileSync(hookScript, '#!/bin/sh\necho ok\n')
  chmodSync(hookScript, 0o755)

  // Producer for Gap 3: mode: 'copy' ZIP cache lifecycle
  const prodCopy = join(root, 'zip-copy-prod')
  mkdirSync(join(prodCopy, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(prodCopy, '.claude-plugin/plugin.json'),
    JSON.stringify({
      name: 'zipcopy',
      version: '1.0.0',
      description: 'zip copy plugin',
    }),
  )
  mkdirSync(join(prodCopy, 'skills/s'), { recursive: true })
  writeFileSync(
    join(prodCopy, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\ncopy v1',
  )

  // Producers for Gap 2: top-level external symlink refusal + cleanup on install & update
  const prodEmptyInstall = join(root, 'zip-empty-install')
  mkdirSync(prodEmptyInstall, { recursive: true })
  symlinkSync(outsideSecret, join(prodEmptyInstall, 'SKILL.md'))

  const prodUpdValid = join(root, 'zip-empty-upd-valid')
  mkdirSync(join(prodUpdValid, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(prodUpdValid, '.claude-plugin/plugin.json'),
    JSON.stringify({ name: 'zipemptyupd', version: '1.0.0' }),
  )
  mkdirSync(join(prodUpdValid, 'skills/s'), { recursive: true })
  writeFileSync(
    join(prodUpdValid, 'skills/s/SKILL.md'),
    '---\nname: s\ndescription: d\n---\nvalid before empty',
  )
  const prodUpdEmpty = join(root, 'zip-empty-upd-bad')
  mkdirSync(prodUpdEmpty, { recursive: true })
  symlinkSync(outsideSecret, join(prodUpdEmpty, 'SKILL.md'))
  const emptyUpdSym = join(root, 'zip-empty-upd-sym')
  symlinkSync(prodUpdValid, emptyUpdSym)

  const market = join(root, 'mkt-zip')
  mkdirSync(join(market, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(market, '.claude-plugin/marketplace.json'),
    JSON.stringify({
      name: 'mkt',
      owner: { name: 'x' },
      plugins: [
        {
          name: 'ziplink',
          source: {
            source: 'command',
            command: `echo ${linkSym}`,
            mode: 'link',
          },
        },
        {
          name: 'ziprich',
          source: {
            source: 'command',
            command: `echo ${prodRich}`,
            mode: 'link',
          },
        },
        {
          name: 'zipcopy',
          source: {
            source: 'command',
            command: `echo ${prodCopy}`,
          },
        },
        {
          name: 'zipempty',
          source: {
            source: 'command',
            command: `echo ${prodEmptyInstall}`,
            mode: 'link',
          },
        },
        {
          name: 'zipemptyupd',
          source: {
            source: 'command',
            command: `echo ${emptyUpdSym}`,
            mode: 'link',
          },
        },
      ],
    }),
  )
  await mm.addMarketplaceSource({ source: 'directory', path: market })

  const recordFor = (pluginId: string) => {
    installed.clearInstalledPluginsCache()
    return installed.loadInstalledPluginsFromDisk().plugins[pluginId]?.[0]
  }
  const readZipEntries = (zipPath: string): Record<string, string> => {
    const raw = unzipSync(readFileSync(zipPath))
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw)) {
      out[k] = Buffer.from(v).toString('utf8')
    }
    return out
  }

  test('fresh installPluginOp produces non-empty ZIP for mode: link, loads manifest/skills, and blocks .git and external symlinks', async () => {
    const res = await ops.installPluginOp('ziplink@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(res.success).toBe(true)

    const rec = recordFor('ziplink@mkt')!
    expect(rec.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(rec.installPath.endsWith('.zip')).toBe(true)
    expect(rec.sourceProducerPath).toBe(realpathSync(prod1))
    expect(existsSync(rec.installPath)).toBe(true)

    const entries = readZipEntries(rec.installPath)
    expect(Object.keys(entries).sort()).toEqual([
      '.claude-plugin/plugin.json',
      'agents/a.md',
      'commands/hi.md',
      'commands/ref.md',
      'skills/s/SKILL.md',
    ])
    expect(entries['skills/s/SKILL.md']).toContain('v1 skill')
    expect(entries['commands/ref.md']).toBe('agent v1')
    expect(entries['.git/HEAD']).toBeUndefined()
    expect(entries['commands/leak-nested.md']).toBeUndefined()
    expect(entries['commands/dangling-nested']).toBeUndefined()

    installed.clearInstalledPluginsCache()
    loader.clearPluginCache()
    const loaded = await loader.loadAllPlugins()
    expect(loaded.errors).toEqual([])
    const plugin = loaded.enabled.find(p => p.source === 'ziplink@mkt')
    expect(plugin).toBeDefined()
    expect(plugin!.manifest.version).toBe('1.0.0')
    expect(plugin!.manifest.description).toBe('zip link plugin v1')
    expect(plugin!.skillsPath).toBeDefined()
    expect(plugin!.commandsPath).toBeDefined()
  })

  test('changed updatePluginOp publishes updated non-empty ZIP for mode: link while excluding .git and external symlinks', async () => {
    const prevRec = recordFor('ziplink@mkt')!
    unlinkSync(linkSym)
    symlinkSync(prod2, linkSym)

    const res = await ops.updatePluginOp('ziplink@mkt', 'user')
    expect(res.success).toBe(true)
    expect(res.alreadyUpToDate).toBeFalsy()
    expect(res.newVersion).toMatch(/^1\.1\.0-[0-9a-f]{12}$/)
    expect(res.newVersion).not.toBe(prevRec.version)

    const nextRec = recordFor('ziplink@mkt')!
    expect(nextRec.installPath.endsWith('.zip')).toBe(true)
    expect(nextRec.sourceProducerPath).toBe(realpathSync(prod2))
    expect(existsSync(nextRec.installPath)).toBe(true)

    const entries = readZipEntries(nextRec.installPath)
    expect(Object.keys(entries).sort()).toEqual([
      '.claude-plugin/plugin.json',
      'commands/hi.md',
      'skills/s/SKILL.md',
    ])
    expect(entries['skills/s/SKILL.md']).toContain('v2 skill')
    expect(entries['.git']).toBeUndefined()
    expect(entries['commands/leak2.md']).toBeUndefined()
  })

  test('evicted ZIP restores non-empty archive via unchanged updatePluginOp and cold loadAllPlugins()', async () => {
    const rec = recordFor('ziplink@mkt')!
    expect(rec.installPath.endsWith('.zip')).toBe(true)

    // 1. Evict ZIP and restore via unchanged updatePluginOp
    rmSync(rec.installPath, { force: true })
    expect(existsSync(rec.installPath)).toBe(false)

    const updateRes = await ops.updatePluginOp('ziplink@mkt', 'user')
    expect(updateRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: rec.version,
    })
    expect(existsSync(rec.installPath)).toBe(true)
    const restoredViaUpdate = readZipEntries(rec.installPath)
    expect(Object.keys(restoredViaUpdate).sort()).toEqual([
      '.claude-plugin/plugin.json',
      'commands/hi.md',
      'skills/s/SKILL.md',
    ])
    expect(restoredViaUpdate['skills/s/SKILL.md']).toContain('v2 skill')

    // 2. Evict ZIP again and restore via cold loadAllPlugins()
    rmSync(rec.installPath, { force: true })
    expect(existsSync(rec.installPath)).toBe(false)
    installed.clearInstalledPluginsCache()
    loader.clearPluginCache()

    const loaded = await loader.loadAllPlugins()
    expect(loaded.errors).toEqual([])
    expect(existsSync(rec.installPath)).toBe(true)
    const restoredViaColdLoad = readZipEntries(rec.installPath)
    expect(Object.keys(restoredViaColdLoad).sort()).toEqual([
      '.claude-plugin/plugin.json',
      'commands/hi.md',
      'skills/s/SKILL.md',
    ])
    const plugin = loaded.enabled.find(p => p.source === 'ziplink@mkt')
    expect(plugin).toBeDefined()
    expect(plugin!.manifest.version).toBe('1.1.0')
    expect(plugin!.manifest.description).toBe('zip link plugin v2')
    expect(plugin!.skillsPath).toBeDefined()
    expect(plugin!.commandsPath).toBeDefined()
  })

  test('mode: link ZIP install/load preserves top-level regular files (SKILL.md, .mcp.json), top-level valid internal symlink, and executable +x bit on hooks/run.sh', async () => {
    const res = await ops.installPluginOp('ziprich@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(res.success).toBe(true)

    const rec = recordFor('ziprich@mkt')!
    expect(rec.installPath.endsWith('.zip')).toBe(true)
    expect(rec.sourceProducerPath).toBe(realpathSync(prodRich))

    const entries = readZipEntries(rec.installPath)
    expect(Object.keys(entries).sort()).toEqual([
      '.claude-plugin/plugin.json',
      '.mcp.json',
      'GUIDE.md',
      'SKILL.md',
      'docs/guide.md',
      'hooks/run.sh',
    ])
    expect(entries['SKILL.md']).toContain('root skill body')
    expect(entries['.mcp.json']).toBe('{"mcpServers":{}}')
    expect(entries['GUIDE.md']).toBe('top-level internal guide\n')
    expect(entries['hooks/run.sh']).toContain('echo ok')

    installed.clearInstalledPluginsCache()
    loader.clearPluginCache()
    const loaded = await loader.loadAllPlugins()
    expect(loaded.errors).toEqual([])
    const plugin = loaded.enabled.find(p => p.source === 'ziprich@mkt')
    expect(plugin).toBeDefined()
    expect(readFileSync(join(plugin!.path, 'SKILL.md'), 'utf8')).toContain(
      'root skill body',
    )
    expect(readFileSync(join(plugin!.path, '.mcp.json'), 'utf8')).toBe(
      '{"mcpServers":{}}',
    )
    expect(readFileSync(join(plugin!.path, 'GUIDE.md'), 'utf8')).toBe(
      'top-level internal guide\n',
    )
    const extractedHook = join(plugin!.path, 'hooks/run.sh')
    expect(existsSync(extractedHook)).toBe(true)
    expect(statSync(extractedHook).mode & 0o111).toBe(0o111)
  })

  test('mode: copy command plugin completes full ZIP cache lifecycle (install, unchanged update, evicted ZIP restore, changed update)', async () => {
    const installRes = await ops.installPluginOp('zipcopy@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)

    const rec1 = recordFor('zipcopy@mkt')!
    expect(rec1.version).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(rec1.installPath.endsWith('.zip')).toBe(true)
    expect(rec1.sourceProducerPath).toBe(realpathSync(prodCopy))
    expect(readZipEntries(rec1.installPath)['skills/s/SKILL.md']).toContain(
      'copy v1',
    )

    // Unchanged update
    const unchangedRes = await ops.updatePluginOp('zipcopy@mkt', 'user')
    expect(unchangedRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: rec1.version,
    })

    // Evicted ZIP restore via unchanged update
    rmSync(rec1.installPath, { force: true })
    expect(existsSync(rec1.installPath)).toBe(false)
    const restoreRes = await ops.updatePluginOp('zipcopy@mkt', 'user')
    expect(restoreRes).toMatchObject({
      success: true,
      alreadyUpToDate: true,
      newVersion: rec1.version,
    })
    expect(existsSync(rec1.installPath)).toBe(true)
    expect(readZipEntries(rec1.installPath)['skills/s/SKILL.md']).toContain(
      'copy v1',
    )

    // Changed update
    writeFileSync(
      join(prodCopy, 'skills/s/SKILL.md'),
      '---\nname: s\ndescription: d\n---\ncopy v2',
    )
    const changedRes = await ops.updatePluginOp('zipcopy@mkt', 'user')
    expect(changedRes.success).toBe(true)
    expect(changedRes.alreadyUpToDate).toBeFalsy()
    expect(changedRes.newVersion).toMatch(/^1\.0\.0-[0-9a-f]{12}$/)
    expect(changedRes.newVersion).not.toBe(rec1.version)

    const rec2 = recordFor('zipcopy@mkt')!
    expect(rec2.installPath.endsWith('.zip')).toBe(true)
    expect(rec2.installPath).not.toBe(rec1.installPath)
    expect(rec2.sourceProducerPath).toBe(realpathSync(prodCopy))
    expect(readZipEntries(rec2.installPath)['skills/s/SKILL.md']).toContain(
      'copy v2',
    )
  })

  test('top-level external symlink in mode: link ZIP install and update refuse cleanly, preserve records, and leave zero temp/lock/zip leaks', async () => {
    const zipCacheRoot = process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR!
    const collectResidualArtifacts = (dir: string): string[] => {
      if (!existsSync(dir)) return []
      const hits: string[] = []
      const walk = (cur: string) => {
        for (const entry of readdirSync(cur, { withFileTypes: true })) {
          const full = join(cur, entry.name)
          if (
            entry.name.startsWith('temp_') ||
            entry.name.includes('.tmp.') ||
            entry.name.endsWith('.publish.lock')
          ) {
            hits.push(full)
          }
          if (entry.isDirectory()) {
            walk(full)
          }
        }
      }
      walk(dir)
      return hits
    }

    const collectZipFilesMatching = (dir: string, substr: string): string[] => {
      if (!existsSync(dir)) return []
      const hits: string[] = []
      const walk = (cur: string) => {
        for (const entry of readdirSync(cur, { withFileTypes: true })) {
          const full = join(cur, entry.name)
          if (entry.isDirectory()) {
            walk(full)
          } else if (entry.name.endsWith('.zip') && full.includes(substr)) {
            hits.push(full)
          }
        }
      }
      walk(dir)
      return hits
    }

    // 1. installPluginOp Alignment 3 refusal + zero leaks + no record written
    await expect(
      ops.installPluginOp('zipempty@mkt', 'user', {
        confirmCommandSource: async () => true,
      }),
    ).rejects.toThrow(/points outside that directory; refusing to link it/)
    expect(recordFor('zipempty@mkt')).toBeUndefined()
    expect(collectZipFilesMatching(zipCacheRoot, 'zipempty')).toEqual([])
    expect(collectResidualArtifacts(zipCacheRoot)).toEqual([])
    expect(
      collectResidualArtifacts(
        join(process.env.CLAUDE_CONFIG_DIR!, 'plugins', 'cache'),
      ),
    ).toEqual([])

    // 2. updatePluginOp Alignment 3 refusal + preserves existing record & ZIP + zero leaks
    const installRes = await ops.installPluginOp('zipemptyupd@mkt', 'user', {
      confirmCommandSource: async () => true,
    })
    expect(installRes.success).toBe(true)
    const prevRec = recordFor('zipemptyupd@mkt')!
    expect(existsSync(prevRec.installPath)).toBe(true)
    const updZipDir = dirname(prevRec.installPath)
    const zipsBefore = readdirSync(updZipDir).sort()

    unlinkSync(emptyUpdSym)
    symlinkSync(prodUpdEmpty, emptyUpdSym)

    await expect(ops.updatePluginOp('zipemptyupd@mkt', 'user')).rejects.toThrow(
      /points outside that directory; refusing to link it/,
    )

    // Existing record and ZIP archive remain intact
    expect(recordFor('zipemptyupd@mkt')).toEqual(prevRec)
    expect(existsSync(prevRec.installPath)).toBe(true)
    expect(readZipEntries(prevRec.installPath)['skills/s/SKILL.md']).toContain(
      'valid before empty',
    )
    expect(readdirSync(updZipDir).sort()).toEqual(zipsBefore)
    expect(collectResidualArtifacts(zipCacheRoot)).toEqual([])
    expect(
      collectResidualArtifacts(
        join(process.env.CLAUDE_CONFIG_DIR!, 'plugins', 'cache'),
      ),
    ).toEqual([])
  })
}
