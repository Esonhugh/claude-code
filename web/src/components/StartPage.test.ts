import { describe, expect, it } from 'bun:test'
import {
  filterSSHHosts,
  formatSSHHostDetail,
  isValidSSHTarget,
  localFoldersForStart,
  recentSessionsForStart,
  StartPage,
} from './StartPage'
import type { T } from './ui'

const t = ((key: string, vars?: Record<string, string>) =>
  vars ? `${key}:${Object.values(vars).join(',')}` : key) as T

describe('StartPage SSH Host helpers (#1780)', () => {
  it('validates custom SSH targets and rejects option-injection or whitespace', () => {
    expect(isValidSSHTarget('orb')).toBe(true)
    expect(isValidSSHTarget('root@205.185.127.3')).toBe(true)
    expect(isValidSSHTarget('deploy@buyvm.vps.eson.ninja')).toBe(true)
    expect(isValidSSHTarget('[::1]')).toBe(true)
    expect(isValidSSHTarget('ubuntu@[2001:db8::1]')).toBe(true)
    expect(isValidSSHTarget('ssh://deploy@example.com:2222')).toBe(true)
    expect(isValidSSHTarget('ssh://ubuntu@[::1]:2222')).toBe(true)
    expect(isValidSSHTarget('')).toBe(false)
    expect(isValidSSHTarget('-oProxyCommand=sh')).toBe(false)
    expect(isValidSSHTarget('host with spaces')).toBe(false)
    expect(isValidSSHTarget('a@b@c')).toBe(false)
  })

  it('formats SSH host details and filters hosts across alias, hostname, user, and startDirectory', () => {
    const hosts = [
      {
        id: 'orb',
        name: 'orb',
        sshHost: 'orb',
        source: 'ssh_config' as const,
        hostName: '192.168.64.2',
        user: 'ubuntu',
        port: 2222,
      },
      {
        id: 'prod-1',
        name: 'buyvm.vps.eson.ninja',
        sshHost: 'root@205.185.127.3',
        source: 'settings' as const,
        startDirectory: '~/srv/api',
      },
    ]
    expect(formatSSHHostDetail(hosts[0]!)).toBe('ubuntu@192.168.64.2:2222')
    expect(formatSSHHostDetail(hosts[1]!)).toBe('~/srv/api')
    expect(filterSSHHosts(hosts, '192.168').map(h => h.id)).toEqual(['orb'])
    expect(filterSSHHosts(hosts, 'srv/api').map(h => h.id)).toEqual(['prod-1'])
    expect(filterSSHHosts(hosts, 'ubuntu').map(h => h.id)).toEqual(['orb'])
  })

  it('excludes remote SSH cwds from local folder dropdown and separates recent cards by environment', () => {
    const history = [
      { id: 'loc-1', title: 'Local 1', cwd: '/Users/dev/repo', lastModified: 10 },
      { id: 'loc-2', title: 'Local 2', cwd: '/Users/dev/other', lastModified: 9 },
      { id: 'ssh-1', title: 'Remote 1', cwd: '/home/ubuntu/app', sshHost: 'orb', lastModified: 12 },
      { id: 'ssh-2', title: 'Remote 2', cwd: '/srv/api', sshHost: 'orb', lastModified: 11 },
      { id: 'ssh-3', title: 'Other Host', cwd: '/home/ubuntu/app', sshHost: 'gpu', lastModified: 13 },
    ]

    expect(localFoldersForStart('/Users/dev/repo', history)).toEqual([
      '/Users/dev/repo',
      '/Users/dev/other',
    ])

    expect(recentSessionsForStart(history, { mode: 'default' }, '/Users/dev/repo').map(h => h.id)).toEqual([
      'loc-1',
    ])
    expect(
      recentSessionsForStart(history, { mode: 'default', sshHost: 'orb' }, '/Users/dev/repo').map(h => h.id),
    ).toEqual(['ssh-1', 'ssh-2'])
    expect(
      recentSessionsForStart(
        history,
        { mode: 'default', sshHost: 'orb', remoteCwd: '/srv/api' },
        '/Users/dev/repo',
      ).map(h => h.id),
    ).toEqual(['ssh-2'])
  })

  it('renders This Computer selector on local StartPage and switches bar to SSH Host + remote directory', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')

    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
      },
    })
    try {
      const baseProps = {
        t,
        env: {},
        workspace: '/Users/dev/project',
        history: [],
        models: [],
        commands: [],
        draft: '',
        setDraft: () => {},
        files: [],
        setFiles: () => {},
        onTrust: () => {},
        onCancelTrust: () => {},
        onStart: () => {},
        onOpen: () => {},
        onViewAll: () => {},
        menuButton: null,
        setOptions: () => {},
      }

      const localHtml = renderToStaticMarkup(
        react.createElement(StartPage, {
          ...baseProps,
          local: true,
          options: { mode: 'default' },
        }),
      )
      expect(localHtml).toContain('aria-label="envThisComputer"')
      expect(localHtml).toContain('<span>envThisComputer</span>')

      const remoteViewerHtml = renderToStaticMarkup(
        react.createElement(StartPage, {
          ...baseProps,
          local: false,
          options: { mode: 'default' },
        }),
      )
      expect(remoteViewerHtml).not.toContain('aria-label="envThisComputer"')

      const sshSelectedHtml = renderToStaticMarkup(
        react.createElement(StartPage, {
          ...baseProps,
          local: true,
          options: { mode: 'default', sshHost: 'orb', remoteCwd: '~/services/api' },
        }),
      )
      expect(sshSelectedHtml).toContain('aria-label="envSshHost"')
      expect(sshSelectedHtml).toContain('<span>orb</span>')
      expect(sshSelectedHtml).toContain('aria-label="envRemoteDir"')
      expect(sshSelectedHtml).toContain('<span>~/services/api</span>')
      expect(sshSelectedHtml).toContain('recentIn:SSH · orb:~/services/api')
    } finally {
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  })

  it('provides all SSH environment locale keys in en, zh-Hans, and zh-Hant without duplicates', async () => {
    const keys = [
      'envThisComputer',
      'envThisComputerHint',
      'envSshHost',
      'envSshConfigSection',
      'envSearchHosts',
      'envConnectSshHost',
      'envNoSshHosts',
      'envCustomHostPh',
      'envRemoteDir',
      'envRemoteDirPh',
      'envRemoteHomeHint',
      'tipSshHost',
    ]
    for (const lang of ['en', 'zh-Hans', 'zh-Hant']) {
      const source = await Bun.file(new URL(`../locales/${lang}.json`, import.meta.url)).text()
      const messages = JSON.parse(source) as Record<string, string>
      for (const key of keys) {
        expect(source.match(new RegExp(`^  "${key}":`, 'gm'))).toHaveLength(1)
        expect(messages[key]).toBeTruthy()
      }
    }
  })

  it('keeps StartPage control bar compact and single-row on desktop with full tooltip titles', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')

    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
      },
    })
    try {
      const html = renderToStaticMarkup(
        react.createElement(StartPage, {
          t,
          env: {},
          local: true,
          workspace: '/Users/dev/workspace',
          history: [],
          models: [{ value: 'deepseek', displayName: 'DeepSeek-V4.1-Flash-1214', description: '' }],
          commands: [],
          draft: '',
          setDraft: () => {},
          files: [],
          setFiles: () => {},
          onTrust: () => {},
          onCancelTrust: () => {},
          onStart: () => {},
          onOpen: () => {},
          onViewAll: () => {},
          menuButton: null,
          setOptions: () => {},
          options: { mode: 'bypassPermissions', model: 'deepseek' },
        }),
      )
      // Mode button renders compact short label while preserving full mode title for hover/a11y
      expect(html).toContain('aria-label="modeBypass"')
      expect(html).toContain('title="modeBypass"')
      expect(html).toContain('<span>modeShortBypass</span>')
      expect(html).not.toContain('<span>modeBypass</span>')
      // Full model title is preserved on hover when truncated
      expect(html).toContain('title="DeepSeek-V4.1-Flash-1214"')
    } finally {
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
      else Reflect.deleteProperty(globalThis, 'window')
    }

    const css = await Bun.file(new URL('../styles.css', import.meta.url)).text()
    expect(css).toMatch(/\.wl-bar\s*\{[^}]*flex-wrap:\s*nowrap/)
    expect(css).toMatch(/\.wl-bar-left\s*\{[^}]*flex-wrap:\s*nowrap/)
    expect(css).toMatch(/\.wl-bar-right\s*\{[^}]*flex-wrap:\s*nowrap/)
  })
})
