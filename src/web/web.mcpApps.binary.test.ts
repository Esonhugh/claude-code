import { describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Opt-in built-binary E2E for SEP-1865 MCP Apps and unified Mods peer tabs (#1810):
//   make build && CLAUDE_WEB_BINARY=$PWD/built-claude \
//     bun test src/web/web.mcpApps.binary.test.ts
const binary = process.env.CLAUDE_WEB_BINARY

function sse(blocks: Record<string, unknown>[], stop = 'end_turn') {
  const ev = (type: string, data: Record<string, unknown>) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  let out = ev('message_start', {
    message: {
      id: `msg_${Math.random().toString(36).slice(2)}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [],
      stop_reason: null,
      usage: { input_tokens: 10, output_tokens: 10 },
    },
  })
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      out += ev('content_block_start', { index, content_block: { type: 'text', text: '' } })
      out += ev('content_block_delta', { index, delta: { type: 'text_delta', text: String(b.text) } })
    } else if (b.type === 'tool_use') {
      out += ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } })
      out += ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input ?? {}) } })
    }
    out += ev('content_block_stop', { index })
  })
  out += ev('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 10 } })
  out += ev('message_stop', {})
  return out
}

async function readWebSignInUrl(proc: ReturnType<typeof Bun.spawn>): Promise<string> {
  const stdout = proc.stdout as ReadableStream<Uint8Array>
  const reader = stdout.getReader()
  const decoder = new TextDecoder()
  let banner = ''
  try {
    while (!/token=\S+/.test(banner)) {
      const { value, done } = await reader.read()
      if (done) throw new Error(`claude web exited early: ${banner}`)
      banner += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
  const match = /http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/.exec(banner)
  if (!match) throw new Error(`Missing token URL: ${banner}`)
  return match[0]
}

describe.skipIf(!binary)('claude web SEP-1865 MCP App and unified Mods peer tabs (#1810)', () => {
  it(
    'runs inline ui:// MCP App, pins fullscreen peer tab, preserves keep-alive alongside Mods, and bridges context/messages',
    async () => {
      const resolved = Bun.spawnSync(['node', '-p', "require.resolve('playwright')"])
      if (resolved.exitCode !== 0) {
        throw new Error(`Playwright is required for web.mcpApps.binary.test.ts: ${resolved.stderr.toString()}`)
      }
      const { chromium } = await import(resolved.stdout.toString().trim())

      const home = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-app-1810-')))
      const workspace = join(home, 'ws')
      mkdirSync(workspace, { recursive: true })

      const mcpServerPath = join(home, 'demo-mcp.mjs')
      writeFileSync(
        mcpServerPath,
        `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const html = \`<!doctype html><html><body>
<div id="st">BOOT</div>
<button id="send">Send</button>
<script>
let seq = 1;
const post = (m) => parent.postMessage({ jsonrpc: '2.0', ...m }, '*');
const send = (method, params) => post({ id: seq++, method, params });
window.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.id === 1 && d.result) {
    const mode = d.result.hostContext?.displayMode;
    document.getElementById('st').textContent = 'READY:' + mode + ':ORIGIN=' + window.origin;
    post({ method: 'ui/notifications/initialized', params: {} });
    send('ui/update-model-context', { content: [{ type: 'text', text: 'CTX_FROM_APP_1810' }] });
  }
  if (d.method === 'ui/notifications/tool-result') {
    document.getElementById('st').textContent += ':RES_OK';
  }
});
document.getElementById('send').onclick = () => send('ui/message', { content: [{ type: 'text', text: 'MSG_FROM_APP_1810' }] });
send('ui/initialize', { protocolVersion: '2026-01-26', clientInfo: { name: 'demo', version: '1' } });
</script></body></html>\`;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  let result = {};
  if (req.method === 'initialize') {
    result = {
      protocolVersion: req.params?.protocolVersion || '2025-11-25',
      capabilities: { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/ui': {} } },
      serverInfo: { name: 'demoapp', version: '1.0.0' },
    };
  } else if (req.method === 'tools/list') {
    result = {
      tools: [{
        name: 'dashboard',
        description: 'Open demo dashboard',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: 'ui://demoapp/dash.html', visibility: ['model', 'app'] } },
      }],
    };
  } else if (req.method === 'resources/list') {
    result = { resources: [{ uri: 'ui://demoapp/dash.html', name: 'dash', mimeType: 'text/html;profile=mcp-app' }] };
  } else if (req.method === 'resources/read') {
    result = { contents: [{ uri: 'ui://demoapp/dash.html', mimeType: 'text/html;profile=mcp-app', text: html }] };
  } else if (req.method === 'tools/call') {
    result = { content: [{ type: 'text', text: 'DASH_RESULT_1810' }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
});
`,
      )

      writeFileSync(
        join(home, '.claude.json'),
        JSON.stringify({
          hasCompletedOnboarding: true,
          mcpServers: {
            demoapp: { command: process.execPath, args: [mcpServerPath] },
          },
          projects: {
            [workspace]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['demoapp'] },
          },
        }),
      )

      let callCount = 0
      const api = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req) {
          if (!new URL(req.url).pathname.endsWith('/messages')) return Response.json({})
          const body = (await req.json()) as { messages: { role: string; content: unknown }[] }
          const serialized = JSON.stringify(body.messages)
          callCount++
          if (callCount === 1) {
            return new Response(
              sse([{ type: 'tool_use', id: 'tu_dash_1', name: 'mcp__demoapp__dashboard', input: {} }], 'tool_use'),
              { headers: { 'content-type': 'text/event-stream' } },
            )
          }
          return new Response(
            sse([{ type: 'text', text: serialized.includes('CTX_FROM_APP_1810') ? 'SAW_CTX_1810' : 'REPLY_1810' }]),
            { headers: { 'content-type': 'text/event-stream' } },
          )
        },
      })

      const web = Bun.spawn(
        [binary!, 'web', '--no-open', '--port', '0', '--workspace', workspace, '--max-sessions', '4'],
        {
          cwd: home,
          env: {
            PATH: process.env.PATH ?? '/usr/bin:/bin',
            HOME: home,
            IS_SANDBOX: '1',
            ANTHROPIC_API_KEY: 'sk-fake',
            ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.port}`,
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
            DISABLE_AUTOUPDATER: '1',
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )

      const browser = await chromium.launch()
      try {
        const signInUrl = await readWebSignInUrl(web)
        const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
        const page = await context.newPage()
        const errors: string[] = []
        page.on('pageerror', (e: Error) => errors.push(e.message))
        page.on('console', (m: { type: () => string; text: () => string }) => {
          if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(m.text())
        })
        page.on('dialog', (d: { accept: () => Promise<void> }) => void d.accept())

        await page.goto(signInUrl)
        await page.locator('.welcome').waitFor({ timeout: 20_000 })
        await page.getByLabel('Message', { exact: true }).fill('open dashboard')
        await page.getByLabel('Message', { exact: true }).press('Enter')

        await page.locator('.mcp-app-bar').waitFor({ timeout: 25_000 })
        await page.locator('.side-tabs-bar [role="tab"]', { hasText: 'MCP App' }).waitFor({ timeout: 10_000 })
        expect(await page.locator('.side-tabs-bar [role="tab"][aria-selected="true"]').textContent()).toContain('Status')
        const inlineFrame = page.frameLocator('.mcp-app-wrap iframe.mcp-app')
        await inlineFrame.locator('#st', { hasText: 'READY:inline:ORIGIN=null' }).waitFor({ timeout: 15_000 })

        await page.getByText('Allow once').first().click()
        await inlineFrame.locator('#st', { hasText: 'RES_OK' }).waitFor({ timeout: 15_000 })

        await page.locator('.mcp-app-pin').click()
        await page.locator('.side-tabs-bar [role="tab"]', { hasText: 'MCP App' }).waitFor({ timeout: 10_000 })
        await page.locator('.mcp-apps-pane .mcp-app-instance iframe.mcp-app-fill').waitFor({ timeout: 15_000 })
        const sideFrame = page.frameLocator('.mcp-apps-pane .mcp-app-instance iframe.mcp-app-fill')
        await sideFrame.locator('#st', { hasText: 'READY:fullscreen:ORIGIN=null' }).waitFor({ timeout: 15_000 })

        await page.locator('.mcp-app-tabs .builtin-browser-newtab').first().click()
        await page
          .locator('.mcp-app-services .mcp-app-service-row', { hasText: 'demoapp · dashboard' })
          .waitFor({ timeout: 10_000 })

        await page.locator('.mcp-app-tabs [role="tab"]').first().click()
        await page.locator('.side-tabs-bar .tab-add').click()
        const peerLabels = await page.locator('.nt-item .nt-lbl').allTextContents()
        expect(peerLabels).toContain('MCP App')
        expect(peerLabels).toContain('Mods')
        await page.locator('.nt-item .nt-lbl', { hasText: /^Mods$/ }).click()
        await page.locator('.mods-slot .mods-pane-host').waitFor({ timeout: 5_000 })

        await page.locator('.side-tabs-bar [role="tab"]', { hasText: 'MCP App' }).click()
        expect(await sideFrame.locator('#st').textContent()).toContain('READY:fullscreen:ORIGIN=null')

        await page.getByLabel('Message', { exact: true }).fill('check context')
        await page.getByLabel('Message', { exact: true }).press('Enter')
        await page.getByText('SAW_CTX_1810').waitFor({ timeout: 25_000 })

        await sideFrame.locator('#send').click()
        await page.getByText('MSG_FROM_APP_1810').waitFor({ timeout: 20_000 })

        expect(errors).toEqual([])
      } finally {
        await browser.close()
        web.kill('SIGKILL')
        api.stop(true)
        rmSync(home, { recursive: true, force: true })
      }
    },
    120_000,
  )
})
