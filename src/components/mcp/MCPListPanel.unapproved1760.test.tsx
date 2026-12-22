import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import React from 'react'

const childEnv = 'CLAUDE_CODE_MCP_LIST_PANEL_TEST_CHILD'

if (process.env[childEnv] === '1') {
  await runChild()
} else {
  describe('Issue #1760 Item 4.2: /mcp pending and rejected .mcp.json servers', () => {
    test('passes isolated TUI and config suite', async () => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'mcp-panel-')))
      try {
        const project = join(root, 'project')
        const config = join(root, 'config')
        await mkdir(join(project, '.claude'), { recursive: true })
        await mkdir(config, { recursive: true })
        await writeFile(
          join(project, '.mcp.json'),
          JSON.stringify({
            mcpServers: {
              pending_srv: { command: 'echo', args: ['pending'] },
              rejected_srv: { command: 'echo', args: ['rejected'] },
              approved_srv: { command: 'echo', args: ['approved'] },
              shadowed_srv: { command: 'echo', args: ['project-shadowed'] },
              blocked_srv: { command: 'echo', args: ['blocked'] },
            },
          }),
        )
        await writeFile(
          join(project, '.claude', 'settings.local.json'),
          JSON.stringify({
            enabledMcpjsonServers: ['approved_srv'],
            disabledMcpjsonServers: ['rejected_srv'],
          }),
        )
        await writeFile(
          join(config, 'settings.json'),
          JSON.stringify({
            deniedMcpServers: [{ serverName: 'blocked_srv' }],
          }),
        )

        const child = Bun.spawn(
          [
            process.execPath,
            '--no-env-file',
            import.meta.path,
          ],
          {
            cwd: project,
            env: {
              PATH: process.env.PATH,
              HOME: join(root, 'home'),
              CLAUDE_CONFIG_DIR: config,
              TMPDIR: root,
              DISABLE_TELEMETRY: '1',
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
              [childEnv]: '1',
            },
            stdout: 'pipe',
            stderr: 'pipe',
          },
        )
        const [code, out, err] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        if (code !== 0) {
          throw new Error(`child failed (${code})\n${out}\n${err}`)
        }
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)
  })
}

async function runChild(): Promise<void> {
  Object.defineProperty(globalThis, 'MACRO', {
    configurable: true,
    value: { VERSION: 'test' },
  })
  const state = await import('../../bootstrap/state.js')
  state.setOriginalCwd(process.cwd())
  state.setProjectRoot(process.cwd())
  state.setCwdState(process.cwd())
  state.setSessionTrustAccepted(true)

  const { enableConfigs, saveGlobalConfig } = await import(
    '../../utils/config.js'
  )
  enableConfigs()
  saveGlobalConfig(current => ({
    ...current,
    mcpServers: {
      shadowed_srv: { type: 'stdio', command: 'echo', args: ['user-active'] },
    },
  }))

  const { getUnapprovedProjectMcpServers } = await import(
    '../../services/mcp/config.js'
  )
  const { MCPListPanel } = await import('./MCPListPanel.js')
  const { MCPSettings } = await import('./MCPSettings.js')
  const { AppStateProvider } = await import('../../state/AppState.js')
  const { getDefaultAppState } = await import('../../state/AppStateStore.js')
  const { render } = await import('../../ink.js')

  async function renderElement(element: React.ReactElement): Promise<string> {
    let output = ''
    const stdout = Object.assign(
      new Writable({
        write(chunk, _encoding, done) {
          output += String(chunk)
          done()
        },
      }),
      { columns: 120, rows: 40 },
    )
    const stdin = Object.assign(new Readable({ read() {} }), {
      isTTY: true,
      setRawMode() {},
      ref() {},
      unref() {},
    })
    const instance = await render(element, {
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
      patchConsole: false,
      exitOnCtrlC: false,
    })
    try {
      await Bun.sleep(30)
      return output
    } finally {
      instance.unmount()
    }
  }

  // 1. getUnapprovedProjectMcpServers collects only pending and rejected non-shadowed, policy-allowed .mcp.json servers
  const unapproved = getUnapprovedProjectMcpServers(
    new Set(['approved_srv', 'shadowed_srv']),
  )
  expect(
    unapproved.map(s => ({ name: s.name, status: s.approvalStatus })),
  ).toEqual([
    { name: 'pending_srv', status: 'pending' },
    { name: 'rejected_srv', status: 'rejected' },
  ])

  // 2. MCPListPanel renders pending and rejected .mcp.json servers with actionable guidance under Project MCPs
  const defaults = getDefaultAppState()
  const panelRendered = await renderElement(
    <AppStateProvider initialState={defaults}>
      <MCPListPanel
        servers={[]}
        unapprovedProjectServers={[
          {
            name: 'pending_srv',
            scope: 'project',
            approvalStatus: 'pending',
            transport: 'stdio',
          },
          {
            name: 'rejected_srv',
            scope: 'project',
            approvalStatus: 'rejected',
            transport: 'stdio',
          },
        ]}
        onSelectServer={() => {}}
        onComplete={() => {}}
      />
    </AppStateProvider>,
  )

  expect(panelRendered).toContain('Project MCPs')
  expect(panelRendered).toContain('pending_srv')
  expect(panelRendered).toContain('pending approval')
  expect(panelRendered).toContain('rejected_srv')
  expect(panelRendered).toContain('rejected')
  expect(panelRendered).toContain('claude mcp reset-project-choices')

  // 3. MCPSettings does not auto-exit with "No MCP servers configured" when only unapproved .mcp.json servers exist
  let completedWith: string | undefined
  const settingsRendered = await renderElement(
    <AppStateProvider initialState={defaults}>
      <MCPSettings
        onComplete={msg => {
          completedWith = msg
        }}
      />
    </AppStateProvider>,
  )

  expect(completedWith).toBeUndefined()
  expect(settingsRendered).toContain('pending_srv')
  expect(settingsRendered).toContain('rejected_srv')

  process.exit(0)
}
