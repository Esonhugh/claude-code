import { describe, expect, test } from 'bun:test'
import { Command } from '@commander-js/extra-typings'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { registerMcpAddCommand } from '../../commands/mcp/addCommand.js'
import { SettingsSchema } from '../../utils/settings/types.js'
import { parseMcpConfig } from './config.js'

describe('Issue #1760 Item 5: Deprecated MCP XAA removal', () => {
  test('deleted XAA modules are absent from src/', () => {
    const repoRoot = join(import.meta.dir, '../../..')
    expect(existsSync(join(repoRoot, 'src/services/mcp/xaa.ts'))).toBe(false)
    expect(existsSync(join(repoRoot, 'src/services/mcp/xaaIdpLogin.ts'))).toBe(
      false,
    )
    expect(
      existsSync(join(repoRoot, 'src/commands/mcp/xaaIdpCommand.ts')),
    ).toBe(false)
  })

  test('claude mcp add --help exposes no --xaa flag even when CLAUDE_CODE_ENABLE_XAA=1', () => {
    const prev = process.env.CLAUDE_CODE_ENABLE_XAA
    process.env.CLAUDE_CODE_ENABLE_XAA = '1'
    try {
      const mcp = new Command('mcp').description('Configure and manage MCP servers')
      registerMcpAddCommand(mcp)

      const mcpHelp = mcp.helpInformation()
      expect(mcpHelp.toLowerCase()).not.toContain('xaa')

      const addCmd = mcp.commands.find(c => c.name() === 'add')
      expect(addCmd).toBeDefined()
      const addHelp = addCmd!.helpInformation()
      expect(addHelp.toLowerCase()).not.toContain('xaa')
      expect(addCmd!.options.some(opt => opt.long === '--xaa')).toBe(false)
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CODE_ENABLE_XAA
      else process.env.CLAUDE_CODE_ENABLE_XAA = prev
    }
  })

  test('legacy .mcp.json with oauth: { xaa: true } parses cleanly and strips unknown xaa key', () => {
    const { config, errors } = parseMcpConfig({
      configObject: {
        mcpServers: {
          legacyRemote: {
            type: 'http',
            url: 'https://mcp.example.com/v1',
            oauth: {
              clientId: 'my-client-id',
              callbackPort: 3118,
              xaa: true,
            },
          },
        },
      },
      expandVars: false,
      scope: 'project',
    })

    expect(errors).toEqual([])
    expect(config?.mcpServers?.legacyRemote).toBeDefined()
    const server = config!.mcpServers!.legacyRemote as {
      type: string
      url: string
      oauth?: Record<string, unknown>
    }
    expect(server.type).toBe('http')
    expect(server.oauth).toEqual({
      clientId: 'my-client-id',
      callbackPort: 3118,
    })
    expect(server.oauth).not.toHaveProperty('xaa')
  })

  test('legacy settings.json with leftover xaaIdp parses cleanly without failing SettingsSchema', () => {
    const prev = process.env.CLAUDE_CODE_ENABLE_XAA
    process.env.CLAUDE_CODE_ENABLE_XAA = '1'
    try {
      const parsed = SettingsSchema().safeParse({
        xaaIdp: {
          issuer: 'https://idp.example.com',
          clientId: 'idp-client-id',
          callbackPort: 8400,
        },
        respectGitignore: true,
      })
      expect(parsed.success).toBe(true)
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CODE_ENABLE_XAA
      else process.env.CLAUDE_CODE_ENABLE_XAA = prev
    }
  })
})
