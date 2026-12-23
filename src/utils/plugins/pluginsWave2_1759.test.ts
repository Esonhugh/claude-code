import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { zipSync } from 'fflate'
import { chmodSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pluginListHandler, pluginValidateHandler } from '../../cli/handlers/plugins.js'
import { clearSkillCaches, getSkillDirCommands } from '../../skills/loadSkillsDir.js'
import {
  clearAgentDefinitionsCache,
  getAgentDefinitionsWithOverrides,
} from '../../tools/AgentTool/loadAgentsDir.js'
import { getClaudeConfigHomeDir } from '../envUtils.js'
import {
  clearOversizedFrontmatterBucket,
  getOversizedFrontmatterEntries,
  MAX_FRONTMATTER_BYTES,
  parseFrontmatter,
} from '../frontmatterParser.js'
import {
  resetSettingsCache,
  setCachedSettingsForSource,
} from '../settings/settingsCache.js'
import { buildFrontmatterDiagnostics } from '../status.js'
import { clearAllCaches } from './cacheUtils.js'
import { loadPluginOptions } from './pluginOptionsStorage.js'
import {
  getPluginRedirectSources,
  resolvePluginRedirect,
  resolvePluginRedirectId,
} from './pluginPolicy.js'
import { listPluginProvides } from './pluginProvides.js'
import {
  validateMarketplaceManifest,
  validatePluginContents,
  validatePluginManifest,
} from './validatePlugin.js'

const tempDirs: string[] = []
const originalConfigDir = process.env.CLAUDE_CONFIG_DIR

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function setTestConfigDir(dir: string): void {
  process.env.CLAUDE_CONFIG_DIR = dir
  getClaudeConfigHomeDir.cache?.clear?.()
}

beforeEach(() => {
  clearOversizedFrontmatterBucket()
  getClaudeConfigHomeDir.cache?.clear?.()
  resetSettingsCache()
  setCachedSettingsForSource('policySettings', null)
})

afterEach(async () => {
  clearOversizedFrontmatterBucket()
  if (originalConfigDir === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR
  } else {
    process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  }
  getClaudeConfigHomeDir.cache?.clear?.()
  resetSettingsCache()
  clearAllCaches()
  clearSkillCaches()
  clearAgentDefinitionsCache()
  await Promise.all(
    tempDirs.splice(0).map(async dir => {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }),
  )
})

async function runCliCapture(fn: () => Promise<void>): Promise<{
  stdout: string
  exitCode: number | null
}> {
  const chunks: string[] = []
  let exitCode: number | null = null
  const origLog = console.log
  const origWrite = process.stdout.write
  const origExit = process.exit

  console.log = (...args: unknown[]) => {
    if (exitCode === null) {
      chunks.push(`${args.map(String).join(' ')}\n`)
    }
  }
  process.stdout.write = ((chunk: string | Uint8Array) => {
    if (exitCode === null) {
      chunks.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
    }
    return true
  }) as typeof process.stdout.write
  process.exit = ((code?: number) => {
    exitCode ??= code ?? 0
  }) as typeof process.exit

  try {
    await fn()
  } finally {
    console.log = origLog
    process.stdout.write = origWrite
    process.exit = origExit
  }

  return { stdout: chunks.join(''), exitCode }
}

describe('#1759 Wave 2: pluginRedirects (2.1.352)', () => {
  test('resolves managed redirect chains, rejects cycles/builtins, and ignores userSettings', async () => {
    const cfgDir = await makeTempDir('cc-1759-redirects-')
    setTestConfigDir(cfgDir)
    await writeFile(
      join(cfgDir, 'settings.json'),
      JSON.stringify({
        pluginRedirects: {
          'user-only@old-mkt': 'hijack@evil-mkt',
        },
        pluginConfigs: {
          'legacy-tool@public-mkt': {
            options: { endpoint: 'https://internal.example.com', retries: 3 },
          },
        },
      }),
    )
    await writeFile(
      join(cfgDir, '.credentials.json'),
      JSON.stringify({
        pluginSecrets: {
          'legacy-tool@public-mkt': { apiToken: 'old-secret-must-not-leak' },
        },
      }),
    )
    resetSettingsCache()

    // userSettings pluginRedirects must be ignored
    expect(resolvePluginRedirectId('user-only@old-mkt')).toBe(
      'user-only@old-mkt',
    )

    setCachedSettingsForSource('policySettings', {
      pluginRedirects: {
        'legacy-tool@public-mkt': 'intermediary@corp-mkt',
        'intermediary@corp-mkt': 'corp-tool@corp-mkt',
        'cycle-a@mkt1': 'cycle-b@mkt2',
        'cycle-b@mkt2': 'cycle-a@mkt1',
        'bad@mkt1': 'cc-plugin-diff@builtin',
      },
    })

    expect(resolvePluginRedirect('legacy-tool@public-mkt')).toEqual({
      targetId: 'corp-tool@corp-mkt',
      redirected: true,
    })
    expect(resolvePluginRedirect('cycle-a@mkt1')).toEqual({
      targetId: 'cycle-a@mkt1',
      redirected: false,
    })
    expect(resolvePluginRedirect('bad@mkt1')).toEqual({
      targetId: 'bad@mkt1',
      redirected: false,
    })
    expect(getPluginRedirectSources('corp-tool@corp-mkt')).toEqual([
      'intermediary@corp-mkt',
      'legacy-tool@public-mkt',
    ])

    // Non-sensitive options inherit across redirect; keychain secrets do NOT
    const inherited = loadPluginOptions('corp-tool@corp-mkt')
    expect(inherited).toEqual({
      endpoint: 'https://internal.example.com',
      retries: 3,
    })
    expect(inherited.apiToken).toBeUndefined()
  })
})

describe('#1759 Wave 2: claude plugin validate Runs, bin/ note, and invalid hooks warning', () => {
  test('prints Runs list and treats bin/ directory as a note that passes --strict', async () => {
    const root = await makeTempDir('cc-1759-validate-')
    await mkdir(join(root, '.claude-plugin'), { recursive: true })
    await mkdir(join(root, 'bin'), { recursive: true })
    await mkdir(join(root, 'hooks'), { recursive: true })

    await writeFile(
      join(root, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'ops-toolkit',
        version: '1.2.0',
        description: 'Operations toolkit plugin',
        author: { name: 'Team' },
        network: { hosts: ['api.example.com'] },
        experimental: {
          monitors: [
            {
              name: 'queue-watch',
              command: './bin/watch-queue',
              description: 'Watches queue depth',
            },
          ],
        },
      }),
    )
    await writeFile(join(root, 'bin', 'watch-queue'), '#!/bin/sh\necho ok\n')
    await writeFile(
      join(root, 'hooks', 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash',
              hooks: [{ type: 'command', command: './bin/watch-queue' }],
            },
          ],
        },
      }),
    )
    await writeFile(
      join(root, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          localSrv: { command: 'node', args: ['server.js'] },
        },
      }),
    )

    const manifestValidation = await validatePluginManifest(
      join(root, '.claude-plugin', 'plugin.json'),
    )
    expect(manifestValidation.errors).toEqual([])
    expect(manifestValidation.warnings).toEqual([])
    expect(
      manifestValidation.notes?.some(n => n.includes('bin/ contains 1 executable')),
    ).toBe(true)

    const listing = await listPluginProvides(
      root,
      await validatePluginContents(root),
    )
    expect(listing?.provides.bin).toEqual(['watch-queue'])
    expect(listing?.runsLines).toEqual([
      'hook PreToolUse (Bash): ./bin/watch-queue',
      'mcpServer localSrv: node ["server.js"]',
      'monitor queue-watch: ./bin/watch-queue',
      'bin: bin/watch-queue',
    ])

    // Text output includes Runs: and passes --strict (exit 0)
    const textRun = await runCliCapture(() =>
      pluginValidateHandler(root, { strict: true }),
    )
    expect(textRun.exitCode).toBe(0)
    expect(textRun.stdout).toContain('Runs:')
    expect(textRun.stdout).toContain('bin: bin/watch-queue')

    // JSON output succeeds under --strict and populates provides.bin & provides.monitors
    const jsonRun = await runCliCapture(() =>
      pluginValidateHandler(root, { strict: true, json: true }),
    )
    expect(jsonRun.exitCode).toBe(0)
    const report = JSON.parse(jsonRun.stdout)
    expect(report.success).toBe(true)
    expect(report.provides.bin).toEqual(['watch-queue'])
    expect(report.provides.monitors).toEqual([
      {
        name: 'queue-watch',
        command: './bin/watch-queue',
        when: 'always',
      },
    ])
  })

  test('warns on invalid file path or array hooks in marketplace entries and skill frontmatter', async () => {
    const mktDir = await makeTempDir('cc-1759-mkt-hooks-')
    await mkdir(join(mktDir, '.claude-plugin'), { recursive: true })
    const mktPath = join(mktDir, '.claude-plugin', 'marketplace.json')
    await writeFile(
      mktPath,
      JSON.stringify({
        name: 'corp-mkt',
        owner: { name: 'Corp' },
        description: 'Corp catalog',
        plugins: [
          {
            name: 'bad-path-hooks',
            source: './plugins/p1',
            hooks: './hooks/hooks.json',
          },
          {
            name: 'bad-array-hooks',
            source: './plugins/p2',
            hooks: ['./hooks/hooks.json'],
          },
        ],
      }),
    )

    const mktResult = await validateMarketplaceManifest(mktPath)
    expect(mktResult.errors).toEqual([])
    expect(
      mktResult.warnings.filter(w => w.path.endsWith('.hooks')).map(w => w.path),
    ).toEqual(['plugins[0].hooks', 'plugins[1].hooks'])

    const pluginDir = await makeTempDir('cc-1759-skill-hooks-')
    await mkdir(join(pluginDir, 'skills', 's1'), { recursive: true })
    await writeFile(
      join(pluginDir, 'skills', 's1', 'SKILL.md'),
      `---\nname: s1\ndescription: skill with path hooks\nhooks: ./hooks.json\n---\nbody\n`,
    )
    const contentResults = await validatePluginContents(pluginDir)
    expect(
      contentResults.some(r =>
        r.warnings.some(
          w => w.path === 'hooks' && w.message.includes('File paths and arrays'),
        ),
      ),
    ).toBe(true)
  })
})

describe('#1759 Wave 2: claude plugin list --json requiredByOrganization & MCPB placeholders', () => {
  test('includes requiredByOrganization and preserves ${user_config.*} placeholders on .mcpb servers', async () => {
    const cfgDir = await makeTempDir('cc-1759-list-json-')
    setTestConfigDir(cfgDir)

    const pluginsDir = join(cfgDir, 'plugins')
    const mktDir = join(pluginsDir, 'marketplaces', 'corp-mkt')
    const pluginDir = join(mktDir, 'plugins', 'dxt-demo')
    await mkdir(join(mktDir, '.claude-plugin'), { recursive: true })
    await mkdir(join(pluginDir, '.claude-plugin'), { recursive: true })

    // Create a real .mcpb ZIP bundle with required user_config and ${user_config.*} placeholders
    const dxtManifest = {
      manifest_version: '0.2',
      name: 'bundle-srv',
      version: '1.0.0',
      description: 'DXT test bundle',
      author: { name: 'Tester' },
      user_config: {
        api_key: {
          type: 'string',
          title: 'API Key',
          description: 'API key for bundle service',
          required: true,
          sensitive: true,
        },
        workspace_dir: {
          type: 'directory',
          title: 'Workspace',
          description: 'Workspace root directory',
          required: true,
        },
      },
      server: {
        type: 'node',
        entry_point: 'index.js',
        mcp_config: {
          command: 'node',
          args: ['${__dirname}/index.js', '${user_config.workspace_dir}'],
          env: {
            BUNDLE_API_KEY: '${user_config.api_key}',
          },
        },
      },
    }
    const zipped = zipSync({
      'manifest.json': new TextEncoder().encode(JSON.stringify(dxtManifest)),
      'index.js': new TextEncoder().encode('console.log("ok")\n'),
    })
    await writeFile(join(pluginDir, 'bundle.mcpb'), zipped)
    await writeFile(
      join(pluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'dxt-demo',
        version: '1.0.0',
        mcpServers: './bundle.mcpb',
      }),
    )
    await writeFile(
      join(mktDir, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'corp-mkt',
        owner: { name: 'Corp' },
        plugins: [
          {
            name: 'dxt-demo',
            version: '1.0.0',
            source: './plugins/dxt-demo',
          },
        ],
      }),
    )
    await writeFile(
      join(pluginsDir, 'known_marketplaces.json'),
      JSON.stringify({
        'corp-mkt': {
          source: { source: 'directory', path: mktDir },
          installLocation: mktDir,
          lastUpdated: '2026-01-01T00:00:00.000Z',
        },
      }),
    )
    await writeFile(
      join(pluginsDir, 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: {
          'dxt-demo@corp-mkt': [
            {
              scope: 'user',
              installPath: pluginDir,
              version: '1.0.0',
              installedAt: '2026-01-01T00:00:00.000Z',
              lastUpdated: '2026-01-01T00:00:00.000Z',
            },
          ],
        },
      }),
    )
    await writeFile(
      join(cfgDir, 'settings.json'),
      JSON.stringify({
        enabledPlugins: { 'dxt-demo@corp-mkt': true },
      }),
    )
    resetSettingsCache()
    setCachedSettingsForSource('policySettings', {
      enabledPlugins: { 'dxt-demo@corp-mkt': true },
    })
    clearAllCaches()

    const { stdout, exitCode } = await runCliCapture(() =>
      pluginListHandler({ json: true }),
    )
    expect(exitCode).toBe(0)
    const rows = JSON.parse(stdout) as Array<Record<string, unknown>>
    const row = rows.find(r => r.id === 'dxt-demo@corp-mkt')
    expect(row).toBeDefined()
    expect(row?.requiredByOrganization).toBe(true)

    const servers = row?.mcpServers as Record<
      string,
      { command: string; args: string[]; env: Record<string, string> }
    >
    expect(servers?.['bundle-srv']).toBeDefined()
    expect(servers['bundle-srv']!.args).toContain(
      '${user_config.workspace_dir}',
    )
    expect(servers['bundle-srv']!.env).toEqual({
      BUNDLE_API_KEY: '${user_config.api_key}',
    })
  })
})

describe('#1759 Wave 2: deletePluginOptions cleanup warnings (2.1.346, 2.1.347)', () => {
  test('emits warning when .credentials.json cannot be parsed or updated during uninstall cleanup', async () => {
    const cfgDir = await makeTempDir('cc-1759-cleanup-warn-')
    setTestConfigDir(cfgDir)
    const credPath = join(cfgDir, '.credentials.json')
    await writeFile(credPath, '{ malformed json')
    resetSettingsCache()

    const { deletePluginOptions } = await import('./pluginOptionsStorage.js')
    const res = deletePluginOptions('demo@corp-mkt')
    expect(res.secretsFailed).toBe(true)
    expect(res.warning).toContain(
      'Warning: could not delete saved secrets for demo@corp-mkt.',
    )

    // Also verify read-only credentials file failure when updating valid secrets
    const roDir = await makeTempDir('cc-1759-cleanup-ro-')
    setTestConfigDir(roDir)
    const roCredPath = join(roDir, '.credentials.json')
    await writeFile(
      roCredPath,
      JSON.stringify({
        pluginSecrets: { 'demo@corp-mkt': { token: 'secret' } },
      }),
    )
    chmodSync(roCredPath, 0o400)
    chmodSync(roDir, 0o500)
    try {
      const roRes = deletePluginOptions('demo@corp-mkt')
      expect(roRes.secretsFailed).toBe(true)
      expect(roRes.warning).toContain('saved secrets')
    } finally {
      chmodSync(roDir, 0o700)
      chmodSync(roCredPath, 0o600)
    }
  })

  test('distinguishes empty state, primary hit, and fallback read failure for plaintext and macOS composite storage', async () => {
    const { deletePluginOptions } = await import('./pluginOptionsStorage.js')
    const { createFallbackStorage } = await import(
      '../secureStorage/fallbackStorage.js'
    )
    const { plainTextStorage } = await import(
      '../secureStorage/plainTextStorage.js'
    )
    type Storage = Parameters<typeof createFallbackStorage>[0]

    // 1. Normal empty state: no .credentials.json on disk -> no false positive on either backend
    const emptyDir = await makeTempDir('cc-1759-cleanup-empty-')
    setTestConfigDir(emptyDir)
    resetSettingsCache()
    const mockEmptyPrimary = {
      name: 'keychain',
      read: () => null,
      readAsync: async () => null,
      update: () => ({ success: false }),
      delete: () => true,
    } as unknown as Storage
    const plain = plainTextStorage as unknown as Storage
    const compositeEmpty = createFallbackStorage(mockEmptyPrimary, plain)
    expect(
      deletePluginOptions('demo@corp-mkt', { storage: plain }).secretsFailed,
    ).toBe(false)
    expect(
      deletePluginOptions('demo@corp-mkt', { storage: compositeEmpty })
        .secretsFailed,
    ).toBe(false)

    // 2. macOS composite backend: primary miss + corrupted .credentials.json -> reports failure
    const corruptDir = await makeTempDir('cc-1759-cleanup-composite-corrupt-')
    setTestConfigDir(corruptDir)
    await writeFile(join(corruptDir, '.credentials.json'), '{ malformed json')
    resetSettingsCache()
    const corruptRes = deletePluginOptions('demo@corp-mkt', {
      storage: compositeEmpty,
    })
    expect(corruptRes.secretsFailed).toBe(true)
    expect(corruptRes.warning).toContain(
      'Warning: could not delete saved secrets for demo@corp-mkt.',
    )

    // 3. macOS composite backend: primary hit succeeds and clears primary without false fallback warning
    let primaryStore: Record<string, unknown> | null = {
      pluginSecrets: {
        'demo@corp-mkt': { token: 'primary-secret' },
        'other@corp-mkt': { token: 'keep-me' },
      },
    }
    const mockPopulatedPrimary = {
      name: 'keychain',
      read: () => primaryStore,
      readAsync: async () => primaryStore,
      update: (data: Record<string, unknown>) => {
        primaryStore = data
        return { success: true }
      },
      delete: () => {
        primaryStore = null
        return true
      },
    } as unknown as Storage
    const compositeHit = createFallbackStorage(mockPopulatedPrimary, plain)
    // Even with a stale corrupted .credentials.json on disk, primary hit succeeds
    const hitRes = deletePluginOptions('demo@corp-mkt', {
      storage: compositeHit,
    })
    expect(hitRes.secretsFailed).toBe(false)
    expect(hitRes.warning).toBeUndefined()
    expect(primaryStore).toEqual({
      pluginSecrets: { 'other@corp-mkt': { token: 'keep-me' } },
    })
    // Repeated uninstall is idempotent
    expect(
      deletePluginOptions('demo@corp-mkt', { storage: compositeHit })
        .secretsFailed,
    ).toBe(false)

    // 4. macOS composite backend: primary miss + valid .credentials.json -> deletes cleanly & idempotent
    const validDir = await makeTempDir('cc-1759-cleanup-composite-valid-')
    setTestConfigDir(validDir)
    await writeFile(
      join(validDir, '.credentials.json'),
      JSON.stringify({
        pluginSecrets: {
          'demo@corp-mkt': { token: 'fallback-secret' },
          'demo@corp-mkt/srv': { key: 'sub-secret' },
        },
      }),
    )
    resetSettingsCache()
    const firstValid = deletePluginOptions('demo@corp-mkt', {
      storage: compositeEmpty,
    })
    expect(firstValid.secretsFailed).toBe(false)
    expect(firstValid.warning).toBeUndefined()
    const secondValid = deletePluginOptions('demo@corp-mkt', {
      storage: compositeEmpty,
    })
    expect(secondValid.secretsFailed).toBe(false)
    expect(secondValid.warning).toBeUndefined()
  })
})

describe('#1759 Wave 2: >64 KB frontmatter cap and /status diagnostics (2.1.340)', () => {
  test('refuses loading skills and agents with >64 KB frontmatter and reports files in /status diagnostics', async () => {
    const hugeDescription = 'x'.repeat(MAX_FRONTMATTER_BYTES + 128)
    const markdown = `---\nname: huge-item\ndescription: ${hugeDescription}\n---\nPrompt body\n`

    const parsed = parseFrontmatter(markdown, '/tmp/huge/SKILL.md')
    expect(parsed.frontmatterTooLarge).toBe(true)
    expect(parsed.frontmatter).toEqual({})

    const cfgDir = await makeTempDir('cc-1759-fm-cfg-')
    const projectDir = await makeTempDir('cc-1759-fm-proj-')
    process.env.CLAUDE_CONFIG_DIR = cfgDir

    const validSkillDir = join(projectDir, '.claude', 'skills', 'ok-skill')
    const hugeSkillDir = join(projectDir, '.claude', 'skills', 'huge-skill')
    const agentsDir = join(projectDir, '.claude', 'agents')
    await mkdir(validSkillDir, { recursive: true })
    await mkdir(hugeSkillDir, { recursive: true })
    await mkdir(agentsDir, { recursive: true })

    await writeFile(
      join(validSkillDir, 'SKILL.md'),
      `---\nname: ok-skill\ndescription: normal skill\n---\nNormal body\n`,
    )
    const hugeSkillPath = join(hugeSkillDir, 'SKILL.md')
    await writeFile(hugeSkillPath, markdown)

    const hugeAgentPath = join(agentsDir, 'huge-agent.md')
    await writeFile(
      hugeAgentPath,
      `---\nname: huge-agent\ndescription: ${hugeDescription}\n---\nAgent prompt\n`,
    )

    clearSkillCaches()
    clearAgentDefinitionsCache()

    const loadedSkills = await getSkillDirCommands(projectDir)
    expect(loadedSkills.map(s => s.name)).toContain('ok-skill')
    expect(loadedSkills.map(s => s.name)).not.toContain('huge-skill')

    const loadedAgents = await getAgentDefinitionsWithOverrides(projectDir)
    expect(loadedAgents.allAgents.map(a => a.agentType)).not.toContain(
      'huge-agent',
    )

    const recordedPaths = getOversizedFrontmatterEntries().map(e => e.filePath)
    expect(recordedPaths).toContain(hugeSkillPath)
    expect(recordedPaths).toContain(hugeAgentPath)

    const statusDiagnostics = buildFrontmatterDiagnostics().map(String)
    expect(
      statusDiagnostics.some(
        d => d.includes('frontmatter exceeds 64 KB') && d.includes('SKILL.md'),
      ),
    ).toBe(true)
    expect(
      statusDiagnostics.some(
        d =>
          d.includes('frontmatter exceeds 64 KB') &&
          d.includes('huge-agent.md'),
      ),
    ).toBe(true)

    // Validator also flags >64 KB frontmatter as an error
    const valResults = await validatePluginContents(
      join(projectDir, '.claude'),
    )
    expect(
      valResults.some(r =>
        r.errors.some(
          e => e.path === 'frontmatter' && e.message.includes('64 KB'),
        ),
      ),
    ).toBe(true)
  })
})
