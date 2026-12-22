import { describe, expect, test } from 'bun:test'
import { strToU8, zipSync } from 'fflate'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearServerCache,
  connectToServer,
} from '../../services/mcp/client.js'
import { parseMcpConfig } from '../../services/mcp/config.js'
import type { ScopedMcpServerConfig } from '../../services/mcp/types.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { loadMcpbFile } from './mcpbHandler.js'
import { resolvePluginMcpEnvironment } from './mcpPluginIntegration.js'

describe('Issue #1760 Item 4.4: .mcpb / .dxt manifest omitting args compatibility', () => {
  test('loads .mcpb bundle omitting mcp_config.args with args defaulted to [] and connects cleanly without TypeError', async () => {
    Object.defineProperty(globalThis, 'MACRO', {
      configurable: true,
      value: { VERSION: 'test' },
    })
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cc-mcpb-noargs-')))
    try {
      const serverScript = join(root, 'standalone-mcp.mjs')
      await writeFile(
        serverScript,
        `#!/usr/bin/env bun
process.stdin.on('data', chunk => {
  for (const line of String(chunk).split('\\n').filter(Boolean)) {
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: msg.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'noargs-mcpb', version: '1.0.0' },
        },
      }) + '\\n')
    } else if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { tools: [] },
      }) + '\\n')
    }
  }
})
`,
        { mode: 0o755 },
      )

      // Build a real .mcpb zip whose manifest.json intentionally omits `args` in `mcp_config`
      const manifest = {
        manifest_version: '0.2',
        name: 'no-args-bundle',
        version: '1.0.0',
        description: 'MCPB bundle omitting args',
        author: { name: 'Test Author' },
        server: {
          type: 'binary',
          entry_point: 'standalone-mcp.mjs',
          mcp_config: {
            command: serverScript,
          },
        },
      }
      const scriptBytes = new Uint8Array(await readFile(serverScript))
      const zipped = zipSync({
        'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
        'standalone-mcp.mjs': scriptBytes,
      })

      const pluginDir = join(root, 'plugin')
      const cacheDir = join(root, 'cache')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(pluginDir, { recursive: true })
      const mcpbPath = join(pluginDir, 'no-args-bundle.mcpb')
      await writeFile(mcpbPath, zipped)

      const loaded = await loadMcpbFile('no-args-bundle.mcpb', pluginDir, cacheDir)
      if ('status' in loaded) {
        throw new Error('unexpected needs-config')
      }

      // 1. generateMcpConfig defaulted args to []
      expect('args' in loaded.mcpConfig && loaded.mcpConfig.args).toEqual([])

      // 2. resolvePluginMcpEnvironment also defaults undefined args to [] safely
      const fakePlugin = {
        name: 'no-args-plugin',
        path: pluginDir,
        source: 'no-args-plugin@test',
      } as unknown as LoadedPlugin
      const resolved = resolvePluginMcpEnvironment(
        { command: serverScript } as never,
        fakePlugin,
      )
      expect('args' in resolved && resolved.args).toEqual([])

      // 3. parseMcpConfig / expandEnvVars handles omitted args cleanly
      const parsed = parseMcpConfig({
        configObject: {
          mcpServers: {
            noargs: { command: serverScript },
          },
        },
        expandVars: true,
        scope: 'dynamic',
      })
      expect(parsed.errors).toEqual([])
      expect(
        (parsed.config?.mcpServers?.noargs as { args?: string[] })?.args,
      ).toEqual([])

      // 4. connectToServer succeeds end-to-end on the .mcpb config normalized by loadMcpbFile + resolvePluginMcpEnvironment
      const normalizedMcpb = resolvePluginMcpEnvironment(
        loaded.mcpConfig,
        fakePlugin,
      )
      if (!('command' in normalizedMcpb)) {
        throw new Error('expected stdio config')
      }
      const mcpbRuntimeConfig: ScopedMcpServerConfig = {
        ...normalizedMcpb,
        env: {
          ...normalizedMcpb.env,
          MCP_PROTOCOL_NEGOTIATION: 'legacy',
        },
        scope: 'dynamic',
      }

      const connection = await connectToServer(
        'noargs-mcpb-1760',
        mcpbRuntimeConfig,
      )
      try {
        expect(connection.type).toBe('connected')
      } finally {
        await clearServerCache('noargs-mcpb-1760', mcpbRuntimeConfig)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})
