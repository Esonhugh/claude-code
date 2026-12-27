import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkSSHProviderSupport,
  discoverSSHHosts,
  parseSSHConfigFile,
  parseSSHConfigText,
  tokenizeSSHConfigLine,
} from './sshConfigParser.js'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-cfg-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('tokenizeSSHConfigLine', () => {
  it('parses whitespace, Key=Value, quoted arguments, and trailing comments', () => {
    expect(tokenizeSSHConfigLine('  # full line comment')).toEqual([])
    expect(tokenizeSSHConfigLine('   ')).toEqual([])
    expect(tokenizeSSHConfigLine('Host orb prod-box # inline comment')).toEqual(['Host', 'orb', 'prod-box'])
    expect(tokenizeSSHConfigLine('HostName=205.185.127.3')).toEqual(['HostName', '205.185.127.3'])
    expect(tokenizeSSHConfigLine('IdentityFile "~/.ssh/id ed25519 #prod" # key path')).toEqual([
      'IdentityFile',
      '~/.ssh/id ed25519 #prod',
    ])
  })
})

describe('parseSSHConfigText & parseSSHConfigFile', () => {
  it('extracts concrete Host aliases, skips wildcards/negations, and respects first-match-wins and Match boundaries', () => {
    const text = `
      Host *
        User global-default

      Host orb dev-box *.internal !bad-host -invalid
        HostName 10.0.0.12
        User ubuntu
        Port 2222
        IdentityFile ~/.ssh/id_orb

      # Repeated Host block: OpenSSH keeps earlier HostName/Port and fills missing fields
      Host orb
        HostName 10.0.0.99
        Port 2200

      Host second
        HostName=example.com

      Match host second exec "true"
        User match-only-user
        HostName overridden.invalid
    `
    const parsed = parseSSHConfigText(text, { homeDir: '/home/tester' })
    expect(parsed).toEqual([
      {
        alias: 'orb',
        hostName: '10.0.0.12',
        user: 'ubuntu',
        port: 2222,
        identityFile: '~/.ssh/id_orb',
      },
      {
        alias: 'dev-box',
        hostName: '10.0.0.12',
        user: 'ubuntu',
        port: 2222,
        identityFile: '~/.ssh/id_orb',
      },
      {
        alias: 'second',
        hostName: 'example.com',
      },
    ])
  })

  it('resolves Include directives with globs, tilde paths, and symlink/self-include cycle protection', () => {
    const home = makeTempDir()
    const sshDir = join(home, '.ssh')
    const confD = join(sshDir, 'config.d')
    mkdirSync(confD, { recursive: true })

    const mainConfig = join(sshDir, 'config')
    writeFileSync(
      mainConfig,
      [
        'Include config.d/*.conf ~/.ssh/extra_host',
        'Include config', // self-include cycle must be ignored
        '',
        'Host orb',
        '  HostName 192.168.64.2',
        '  Port 32222',
      ].join('\n'),
    )

    writeFileSync(
      join(confD, '01-work.conf'),
      [
        'Host buyvm.vps.eson.ninja',
        '  HostName 205.185.127.3',
        '  User root',
        // Mutual cycle back to main config
        `Include ${mainConfig}`,
      ].join('\n'),
    )
    // Dotfiles in glob directories should be ignored like OpenSSH
    writeFileSync(join(confD, '.hidden.conf'), 'Host hidden-dot\n  HostName 1.2.3.4\n')
    writeFileSync(join(sshDir, 'extra_host'), 'Host gpu-node\n  HostName 10.20.30.40\n  User ml\n')
    // Symlinked config pointing to an already-visited file should also not duplicate or loop
    symlinkSync(join(confD, '01-work.conf'), join(confD, '02-link.conf'))

    const hosts = parseSSHConfigFile(mainConfig, { homeDir: home, sshDir })
    expect(hosts.map(h => h.alias)).toEqual(['buyvm.vps.eson.ninja', 'gpu-node', 'orb'])
    expect(hosts[0]).toMatchObject({ alias: 'buyvm.vps.eson.ninja', hostName: '205.185.127.3', user: 'root' })
    expect(hosts[1]).toMatchObject({ alias: 'gpu-node', hostName: '10.20.30.40', user: 'ml' })
    expect(hosts[2]).toMatchObject({ alias: 'orb', hostName: '192.168.64.2', port: 32222 })
  })

  it('merges settings sshConfigs ahead of ~/.ssh/config without duplicates', () => {
    const dir = makeTempDir()
    const cfg = join(dir, 'config')
    writeFileSync(
      cfg,
      [
        'Host prod',
        '  HostName prod.example.com',
        '  User deploy',
        'Host staging',
        '  HostName staging.example.com',
        '  Port 2202',
      ].join('\n'),
    )

    const discovered = discoverSSHHosts({
      sshConfigPath: cfg,
      settingsConfigs: [
        {
          id: 'prod',
          name: 'prod',
          sshHost: 'deploy@prod.example.com',
          sshPort: 22,
          startDirectory: '~/srv/api',
        },
      ],
    })

    expect(discovered).toEqual([
      {
        id: 'prod',
        name: 'prod',
        sshHost: 'deploy@prod.example.com',
        source: 'settings',
        port: 22,
        startDirectory: '~/srv/api',
      },
      {
        id: 'staging',
        name: 'staging',
        sshHost: 'staging',
        source: 'ssh_config',
        hostName: 'staging.example.com',
        port: 2202,
      },
    ])
  })

  it('reports provider compatibility matching sshAuthProxy constraints', () => {
    expect(checkSSHProviderSupport('firstParty')).toEqual({ supported: true })
    expect(checkSSHProviderSupport('openai')).toEqual({ supported: true })
    expect(checkSSHProviderSupport('gemini')).toEqual({ supported: true })
    const bedrock = checkSSHProviderSupport('bedrock')
    expect(bedrock.supported).toBe(false)
    expect(bedrock.reason).toContain('bedrock')
  })

  it('parses Key = Value with spaces around = and skips conditional Include inside Match blocks', () => {
    expect(tokenizeSSHConfigLine('HostName = 10.0.0.42')).toEqual(['HostName', '10.0.0.42'])
    expect(tokenizeSSHConfigLine('User = "deploy user"')).toEqual(['User', 'deploy user'])
    const dir = makeTempDir()
    const condConf = join(dir, 'conditional.conf')
    writeFileSync(condConf, 'Host only-on-vpn\n  HostName 10.9.9.9\n')
    const mainCfg = join(dir, 'config')
    writeFileSync(
      mainCfg,
      [
        'Host dev-box',
        '  HostName = 192.168.1.50',
        '  Port = 2222',
        'Match host *.corp',
        `  Include ${condConf}`,
        'Host after-match',
        '  HostName = 192.168.1.51',
      ].join('\n'),
    )
    const hosts = parseSSHConfigFile(mainCfg, { sshDir: dir, homeDir: dir })
    expect(hosts).toEqual([
      { alias: 'dev-box', hostName: '192.168.1.50', port: 2222 },
      { alias: 'after-match', hostName: '192.168.1.51' },
    ])
  })
})
