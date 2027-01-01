import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const childFlag = 'CLAUDE_CODE_SANDBOX_C2_1757_CHILD'

if (process.env[childFlag] !== '1') {
  test('sandbox C2 #1757 suite (isolated)', async () => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/^(?:ANTHROPIC_|OPENAI_|CLAUDE_CODE_OAUTH_|CLAUDE_CODE_API_KEY_|CLAUDE_CODE_USE_|CLAUDE_CODE_REMOTE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_EMBEDDED_)/.test(
            key,
          ),
      ),
    )
    const child = Bun.spawn(
      [process.execPath, 'test', '--timeout', '45000', import.meta.path],
      {
        cwd: join(import.meta.dir, '../../..'),
        env: {
          ...env,
          [childFlag]: '1',
          ANTHROPIC_API_KEY: 'sk-ant-test-1757',
          DISABLE_TELEMETRY: '1',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    if (code !== 0) throw new Error(`${stdout}\n${stderr}`)
  }, 90_000)
} else {
  ;(globalThis as typeof globalThis & { MACRO: MacroGlobals }).MACRO = {
    VERSION: 'test',
  }
  const { setCachedSettingsForSource, setSessionSettingsCache, resetSettingsCache } =
    await import('../settings/settingsCache.js')
  const { validateSettingsFileContent } = await import(
    '../settings/validation.js'
  )
  const { setCwdState, setOriginalCwd } = await import(
    '../../bootstrap/state.js'
  )
  const { getPlatform } = await import('../platform.js')
  const { getDefaultAppState } = await import('../../state/AppStateStore.js')
  const { hasPermissionsToUseTool } = await import(
    '../permissions/permissions.js'
  )
  const { BashTool } = await import('../../tools/BashTool/BashTool.js')
  const { MonitorTool } = await import('../../tools/MonitorTool/MonitorTool.js')
  const { isSafeEnvAssignment } = await import(
    '../../tools/BashTool/bashPermissions.js'
  )
  const {
    SandboxManager,
    annotateStderrWithSandboxFailures,
    buildMacosSeatbeltProfileAdditions,
    convertToSandboxRuntimeConfig,
    getConfiguredNetworkAllowances,
    resolveLinuxSandboxBinary,
    withLinuxReadOnlyDenyTmpfs,
    withMacosSeatbeltEnhancements,
  } = await import('./sandbox-adapter.js')

  const SOURCES = [
    'userSettings',
    'projectSettings',
    'localSettings',
    'flagSettings',
    'policySettings',
  ] as const

  function clearAllSettings() {
    resetSettingsCache()
    for (const s of SOURCES) setCachedSettingsForSource(s, null)
    setSessionSettingsCache({ settings: {}, errors: [] })
  }

  test('settings schema accepts allowLocalPorts, allowNewRepositories, credentials.preset, and allowManagedExcludedCommandsOnly', () => {
    const valid = validateSettingsFileContent(
      JSON.stringify({
        sandbox: {
          enabled: true,
          allowNewRepositories: true,
          allowManagedExcludedCommandsOnly: true,
          credentials: { preset: 'none' },
          network: { allowLocalPorts: [3000, 8080] },
        },
      }),
    )
    expect(valid.isValid).toBe(true)

    const invalidPort = validateSettingsFileContent(
      JSON.stringify({
        sandbox: {
          network: { allowLocalPorts: [0, 70000] },
        },
      }),
    )
    expect(invalidPort.isValid).toBe(false)

    const invalidPreset = validateSettingsFileContent(
      JSON.stringify({
        sandbox: {
          credentials: { preset: 'bogus' },
        },
      }),
    )
    expect(invalidPreset.isValid).toBe(false)
  })

  test('credentials.preset hides ~/.ssh, ~/.aws, ~/.okta by default, supports allowRead carve-outs, and honors preset:"none" only from trusted sources', () => {
    clearAllSettings()
    try {
      const home = process.env.HOME!
      if (getPlatform() !== 'windows') {
        const defaultCfg = convertToSandboxRuntimeConfig({})
        expect(defaultCfg.filesystem.denyRead).toContain(join(home, '.ssh'))
        expect(defaultCfg.filesystem.denyRead).toContain(join(home, '.aws'))
        expect(defaultCfg.filesystem.denyRead).toContain(join(home, '.okta'))

        // Untrusted projectSettings cannot turn off credential preset
        setCachedSettingsForSource('projectSettings', {
          sandbox: { credentials: { preset: 'none' } },
        })
        const afterUntrusted = convertToSandboxRuntimeConfig({})
        expect(afterUntrusted.filesystem.denyRead).toContain(join(home, '.ssh'))
        expect(afterUntrusted.filesystem.denyRead).toContain(join(home, '.aws'))
        expect(afterUntrusted.filesystem.denyRead).toContain(join(home, '.okta'))

        // Under a locked sandbox, repo allowRead cannot re-open ~/.ssh, while user allowRead can
        setCachedSettingsForSource('flagSettings', {
          sandbox: { allowUnsandboxedCommands: false },
        })
        setCachedSettingsForSource('projectSettings', {
          sandbox: { filesystem: { allowRead: ['~/.ssh/known_hosts'] } },
        })
        setCachedSettingsForSource('userSettings', {
          sandbox: { filesystem: { allowRead: ['~/.aws/config'] } },
        })
        const lockedCfg = convertToSandboxRuntimeConfig({})
        expect(lockedCfg.filesystem.allowRead).toContain(
          join(home, '.aws', 'config'),
        )
        expect(lockedCfg.filesystem.allowRead).not.toContain(
          join(home, '.ssh', 'known_hosts'),
        )

        // Trusted userSettings preset:"none" disables the preset
        clearAllSettings()
        setCachedSettingsForSource('userSettings', {
          sandbox: { credentials: { preset: 'none' } },
        })
        const disabledCfg = convertToSandboxRuntimeConfig({})
        expect(disabledCfg.filesystem.denyRead).not.toContain(join(home, '.ssh'))
        expect(disabledCfg.filesystem.denyRead).not.toContain(join(home, '.aws'))
        expect(disabledCfg.filesystem.denyRead).not.toContain(join(home, '.okta'))
      }
    } finally {
      clearAllSettings()
    }
  })

  test('Linux hidden denyRead tmpfs mounts receive --remount-ro after carve-out binds, and system bwrap/socat + allowManagedExcludedCommandsOnly work', () => {
    const rawBwrap =
      "bwrap --new-session --ro-bind / / --tmpfs /home/alice/.ssh --ro-bind /home/alice/.ssh/known_hosts /home/alice/.ssh/known_hosts --tmpfs /home/alice/.aws --tmpfs /home/alice/.okta --tmpfs /tmp -- /bin/bash -c 'touch ~/.ssh/config'"
    const remounted = withLinuxReadOnlyDenyTmpfs(
      rawBwrap,
      ['/home/alice/.ssh', '/home/alice/.aws', '/home/alice/.okta'],
      ['/workspace'],
    )
    // --remount-ro lands AFTER known_hosts carve-out for .ssh, directly after .aws and .okta, and NEVER on /tmp
    expect(remounted).toContain(
      '--tmpfs /home/alice/.ssh --ro-bind /home/alice/.ssh/known_hosts /home/alice/.ssh/known_hosts --remount-ro /home/alice/.ssh',
    )
    expect(remounted).toContain(
      '--tmpfs /home/alice/.aws --remount-ro /home/alice/.aws',
    )
    expect(remounted).toContain(
      '--tmpfs /home/alice/.okta --remount-ro /home/alice/.okta',
    )
    expect(remounted).not.toContain('--remount-ro /tmp')

    // System binary lookup prefers system dir and managed override wins
    const fakeSysDir = mkdtempSync(join(tmpdir(), 'cc-fake-sysbin-'))
    try {
      const fakeBwrap = join(fakeSysDir, 'bwrap')
      writeFileSync(fakeBwrap, '#!/bin/sh\nexit 0\n')
      chmodSync(fakeBwrap, 0o755)
      expect(
        resolveLinuxSandboxBinary('bwrap', '/managed/bwrap', [fakeSysDir]),
      ).toBe('/managed/bwrap')
      if (getPlatform() === 'linux' || getPlatform() === 'wsl') {
        expect(
          resolveLinuxSandboxBinary('bwrap', undefined, [fakeSysDir]),
        ).toBe(fakeBwrap)
      }
    } finally {
      rmSync(fakeSysDir, { recursive: true, force: true })
    }

    // allowManagedExcludedCommandsOnly ignores user, flag, project, and local excludedCommands
    clearAllSettings()
    try {
      setCachedSettingsForSource('policySettings', {
        sandbox: {
          allowManagedExcludedCommandsOnly: true,
          excludedCommands: ['git:*'],
        },
      })
      setCachedSettingsForSource('userSettings', {
        sandbox: { excludedCommands: ['docker:*'] },
      })
      setCachedSettingsForSource('projectSettings', {
        sandbox: { excludedCommands: ['curl:*'] },
      })
      setSessionSettingsCache({
        settings: {
          sandbox: {
            allowManagedExcludedCommandsOnly: true,
            excludedCommands: ['git:*', 'docker:*', 'curl:*'],
          },
        },
        errors: [],
      })
      expect(SandboxManager.getExcludedCommands()).toEqual(['git:*'])
    } finally {
      clearAllSettings()
    }
  })

  test('allowLocalPorts respects sandbox mandate trust boundaries and Seatbelt profile enhancement', async () => {
    clearAllSettings()
    try {
      setCachedSettingsForSource('userSettings', {
        sandbox: { network: { allowLocalPorts: [3000] } },
      })
      setCachedSettingsForSource('projectSettings', {
        sandbox: { network: { allowLocalPorts: [9229] } },
      })
      expect(getConfiguredNetworkAllowances().allowLocalPorts).toEqual([
        3000,
        9229,
      ])

      // Locked sandbox drops untrusted repo allowLocalPorts
      setCachedSettingsForSource('flagSettings', {
        sandbox: { allowUnsandboxedCommands: false },
      })
      expect(getConfiguredNetworkAllowances().allowLocalPorts).toEqual([3000])
    } finally {
      clearAllSettings()
    }

    const wrappedSample =
      "env HTTP_PROXY=http://localhost:3128 sandbox-exec -p '(version 1)\n(deny default)' /bin/bash -c 'curl localhost:3000'"
    const enhanced = withMacosSeatbeltEnhancements(
      wrappedSample,
      buildMacosSeatbeltProfileAdditions({ allowLocalPorts: [3000, 8080] }),
    )
    expect(enhanced).toContain(
      '(allow network-outbound (remote ip "localhost:3000"))',
    )
    expect(enhanced).toContain(
      '(allow network-outbound (remote ip "localhost:8080"))',
    )

    // Real macOS Seatbelt execution check when running on Darwin
    if (getPlatform() === 'macos' && existsSync('/usr/bin/sandbox-exec')) {
      const allowedServer = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
          return new Response('LOCAL_PORT_OK')
        },
      })
      const blockedServer = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
          return new Response('SHOULD_NOT_REACH')
        },
      })
      try {
        const baseProfile = [
          '(version 1)',
          '(allow default)',
          '(deny network*)',
        ].join('\n')
        const profileWithAllowLocal = `${baseProfile}\n${buildMacosSeatbeltProfileAdditions({ allowLocalPorts: [allowedServer.port] })}`

        const okProc = Bun.spawn(
          [
            '/usr/bin/sandbox-exec',
            '-p',
            profileWithAllowLocal,
            '/usr/bin/curl',
            '--noproxy',
            '*',
            '-sS',
            '--max-time',
            '3',
            `http://127.0.0.1:${allowedServer.port}/`,
          ],
          { stdout: 'pipe', stderr: 'pipe' },
        )
        const [okCode, okOut] = await Promise.all([
          okProc.exited,
          new Response(okProc.stdout).text(),
        ])
        expect(okCode).toBe(0)
        expect(okOut).toBe('LOCAL_PORT_OK')

        const blockedProc = Bun.spawn(
          [
            '/usr/bin/sandbox-exec',
            '-p',
            profileWithAllowLocal,
            '/usr/bin/curl',
            '--noproxy',
            '*',
            '-sS',
            '--max-time',
            '2',
            `http://127.0.0.1:${blockedServer.port}/`,
          ],
          { stdout: 'pipe', stderr: 'pipe' },
        )
        const [blockedCode, blockedOut] = await Promise.all([
          blockedProc.exited,
          new Response(blockedProc.stdout).text(),
        ])
        expect(blockedCode).not.toBe(0)
        expect(blockedOut).not.toContain('SHOULD_NOT_REACH')
      } finally {
        allowedServer.stop(true)
        blockedServer.stop(true)
      }
    }
  })

  test('macOS allowNewRepositories permits git init and git clone in new dirs while protecting existing .git/config and all active .git/hooks', () => {
    if (getPlatform() !== 'macos' || !existsSync('/usr/bin/sandbox-exec')) {
      return
    }
    const workspace = realpathSync(
      mkdtempSync(join(tmpdir(), 'cc-mac-newrepo-1757-')),
    )
    const project = join(workspace, 'project')
    const upstream = join(workspace, 'upstream')
    mkdirSync(project, { recursive: true })
    mkdirSync(upstream, { recursive: true })
    setOriginalCwd(project)
    setCwdState(project)

    try {
      // Seed an existing repo in `project` and an upstream repo to clone from
      spawnSync('git', ['init', '-q'], { cwd: project })
      spawnSync('git', ['init', '-q'], { cwd: upstream })
      writeFileSync(join(upstream, 'README.md'), 'hello\n')
      spawnSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=t@e.st',
          'add',
          'README.md',
        ],
        { cwd: upstream },
      )
      spawnSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=t@e.st',
          'commit',
          '-qm',
          'init',
        ],
        { cwd: upstream },
      )

      // Mimic macos-sandbox-utils mandatory write restrictions on project, then append allowNewRepositories
      const baseWriteProfile = [
        '(version 1)',
        '(allow default)',
        '(deny file-write*)',
        `(allow file-write* (subpath ${JSON.stringify(project)}) (subpath "/private/tmp") (subpath "/private/var/folders") (literal "/dev/null"))`,
        `(deny file-write* file-write-create file-write-unlink (regex ${JSON.stringify(`^${project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(\\.git|.+/\\.git)/hooks(/|$)`)}))`,
        `(deny file-write* file-write-create file-write-unlink (regex ${JSON.stringify(`^${project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(\\.git|.+/\\.git)/config$`)}))`,
      ].join('\n')

      // Without allowNewRepositories, `git init subrepo` fails inside sandbox-exec
      const deniedInit = spawnSync(
        '/usr/bin/sandbox-exec',
        ['-p', baseWriteProfile, 'git', 'init', '-q', join(project, 'denied-sub')],
        { cwd: project, encoding: 'utf8' },
      )
      expect(deniedInit.status).not.toBe(0)

      const withNewReposProfile = `${baseWriteProfile}\n${buildMacosSeatbeltProfileAdditions(
        {
          allowNewRepositories: true,
          roots: [project],
        },
      )}`

      // With allowNewRepositories: `git init new-sub` and `git clone upstream cloned-sub` both succeed!
      const okInit = spawnSync(
        '/usr/bin/sandbox-exec',
        ['-p', withNewReposProfile, 'git', 'init', '-q', join(project, 'new-sub')],
        { cwd: project, encoding: 'utf8' },
      )
      expect({ status: okInit.status, stderr: okInit.stderr }).toEqual({
        status: 0,
        stderr: '',
      })
      expect(existsSync(join(project, 'new-sub', '.git', 'config'))).toBe(true)

      const okClone = spawnSync(
        '/usr/bin/sandbox-exec',
        [
          '-p',
          withNewReposProfile,
          'git',
          'clone',
          '-q',
          upstream,
          join(project, 'cloned-sub'),
        ],
        { cwd: project, encoding: 'utf8' },
      )
      expect({ status: okClone.status, stderr: okClone.stderr }).toEqual({
        status: 0,
        stderr: '',
      })
      expect(existsSync(join(project, 'cloned-sub', 'README.md'))).toBe(true)

      // Existing project/.git/config and active hooks in both project/.git/hooks and new-sub/.git/hooks remain blocked!
      for (const blockedTarget of [
        join(project, '.git', 'config'),
        join(project, '.git', 'hooks', 'pre-commit'),
        join(project, 'new-sub', '.git', 'hooks', 'pre-commit'),
      ]) {
        const writeAttempt = spawnSync(
          '/usr/bin/sandbox-exec',
          [
            '-p',
            withNewReposProfile,
            '/bin/sh',
            '-c',
            `echo evil >> ${JSON.stringify(blockedTarget)}`,
          ],
          { cwd: project, encoding: 'utf8' },
        )
        expect({ blockedTarget, ok: writeAttempt.status === 0 }).toEqual({
          blockedTarget,
          ok: false,
        })
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  test('Monitor reuses Bash sandbox auto-allow (including whole-tool ask override) and NODE_USE_ENV_PROXY=1 is safe + hinted on Node direct-connect errors', async () => {
    expect(isSafeEnvAssignment('NODE_USE_ENV_PROXY', '1')).toBe(true)
    expect(isSafeEnvAssignment('NODE_USE_ENV_PROXY', '0')).toBe(true)
    expect(isSafeEnvAssignment('NODE_USE_ENV_PROXY', 'evil')).toBe(false)

    // Node fetch direct-connection error receives NODE_USE_ENV_PROXY=1 hint; already-set command does not duplicate it
    const hinted = annotateStderrWithSandboxFailures(
      "node -e \"fetch('https://example.com')\"",
      'TypeError: fetch failed\n  cause: Error: connect EPERM 93.184.216.34:443',
    )
    expect(hinted).toContain('NODE_USE_ENV_PROXY=1')

    const alreadySet = annotateStderrWithSandboxFailures(
      "NODE_USE_ENV_PROXY=1 node -e \"fetch('https://example.com')\"",
      'TypeError: fetch failed',
    )
    expect(alreadySet).not.toContain('Retry with NODE_USE_ENV_PROXY=1')

    // Sandboxed Monitor + NODE_USE_ENV_PROXY=1 Bash both auto-allow under hasPermissionsToUseTool
    clearAllSettings()
    const tempProj = mkdtempSync(join(tmpdir(), 'cc-mon-sbx-1757-'))
    setOriginalCwd(tempProj)
    setCwdState(tempProj)
    try {
      setCachedSettingsForSource('userSettings', {
        sandbox: { enabled: true, autoAllowBashIfSandboxed: true },
      })
      setSessionSettingsCache({
        settings: { sandbox: { enabled: true, autoAllowBashIfSandboxed: true } },
        errors: [],
      })

      const initial = getDefaultAppState()
      const state = {
        ...initial,
        toolPermissionContext: {
          ...initial.toolPermissionContext,
          mode: 'default' as const,
          alwaysAllowRules: { userSettings: ['Bash(node:*)'] },
          alwaysAskRules: { userSettings: ['Monitor'] },
          alwaysDenyRules: { userSettings: ['Bash(rm:*)'] },
        },
      }
      const ctx = {
        getAppState: () => state,
        setAppState: () => {},
        abortController: new AbortController(),
        options: { isNonInteractiveSession: false, tools: [] },
        messages: [],
        readFileState: new Map(),
      } as never

      if (SandboxManager.isSandboxingEnabled()) {
        const monAllow = await hasPermissionsToUseTool(
          MonitorTool,
          {
            description: 'watch log',
            command: 'tail -f app.log',
            timeout_ms: 60_000,
          },
          ctx,
          undefined as never,
          'mon-sbx-allow',
        )
        expect(monAllow.behavior).toBe('allow')

        // Bash deny rules still block Monitor even when sandbox auto-allow is on
        const monDeny = await hasPermissionsToUseTool(
          MonitorTool,
          {
            description: 'bad monitor',
            command: 'rm -rf ./tmp',
            timeout_ms: 60_000,
          },
          ctx,
          undefined as never,
          'mon-sbx-deny',
        )
        expect(monDeny.behavior).toBe('deny')
      }

      // NODE_USE_ENV_PROXY=1 prefix matches Bash(node:*) allow rule cleanly even without sandbox
      const nodeProxyAllow = await hasPermissionsToUseTool(
        BashTool,
        { command: 'NODE_USE_ENV_PROXY=1 node script.mjs' },
        ctx,
        undefined as never,
        'node-proxy-allow',
      )
      expect(nodeProxyAllow.behavior).toBe('allow')
    } finally {
      clearAllSettings()
      rmSync(tempProj, { recursive: true, force: true })
    }
  })

  test('2.1.358 / Python 0.2.205 sandbox schema aliases normalize into enforced runtime config', () => {
    clearAllSettings()
    try {
      const valid = validateSettingsFileContent(
        JSON.stringify({
          sandbox: {
            enabled: true,
            limits: 'network',
            credentials: { preset: 'standard' },
            filesystem: {
              allow: ['/tmp/allow-str', { path: ['/tmp/allow-a', '/tmp/allow-b'] }],
              deny: [
                '/tmp/deny-both',
                { path: '/tmp/deny-write-only', access: 'write' },
              ],
              ask: [{ path: '/tmp/ask-path', access: 'write' }],
            },
            network: {
              covers: 'everything',
              allow: [
                'example.com',
                { domain: ['api.example.com'] },
                { domain: 'scoped.example.com', path: '/v1' },
              ],
              ask: [{ domain: 'prompt.example.com', access: 'read' }],
              deny: ['blocked.example.com', { domain: 'blocked-obj.example.com' }],
            },
          },
        }),
      )
      expect(valid.isValid).toBe(true)

      setCachedSettingsForSource('userSettings', {
        sandbox: {
          enabled: true,
          limits: 'network',
          credentials: { preset: 'standard' },
          filesystem: {
            allow: ['/tmp/allow-str', { path: ['/tmp/allow-a', '/tmp/allow-b'] }],
            deny: [
              '/tmp/deny-both',
              { path: '/tmp/deny-write-only', access: 'write' },
            ],
          },
          network: {
            covers: 'everything',
            allow: [
              'example.com',
              { domain: ['api.example.com'] },
              { domain: 'scoped.example.com', path: '/v1' },
            ],
            deny: ['blocked.example.com', { domain: 'blocked-obj.example.com' }],
          },
        },
      })
      const cfg = convertToSandboxRuntimeConfig({
        sandbox: {
          network: {
            deny: ['blocked.example.com', { domain: 'blocked-obj.example.com' }],
          },
        },
      })
      expect(cfg.filesystem.allowWrite).toContain('/tmp/allow-str')
      expect(cfg.filesystem.allowWrite).toContain('/tmp/allow-a')
      expect(cfg.filesystem.allowWrite).toContain('/tmp/allow-b')
      expect(cfg.filesystem.denyRead).toContain('/tmp/deny-both')
      expect(cfg.filesystem.denyWrite).toContain('/tmp/deny-both')
      expect(cfg.filesystem.denyWrite).toContain('/tmp/deny-write-only')
      expect(cfg.filesystem.denyRead).not.toContain('/tmp/deny-write-only')
      expect(cfg.filesystem.disabled).toBe(true)
      expect(cfg.network.allowedDomains).toContain('example.com')
      expect(cfg.network.allowedDomains).toContain('api.example.com')
      expect(cfg.network.allowedDomains).not.toContain('scoped.example.com')
      expect(cfg.network.deniedDomains).toContain('blocked.example.com')
      expect(cfg.network.deniedDomains).toContain('blocked-obj.example.com')
      if (getPlatform() !== 'windows') {
        expect(cfg.filesystem.denyRead).toContain(join(process.env.HOME!, '.ssh'))
      }
    } finally {
      clearAllSettings()
    }
  })
}
