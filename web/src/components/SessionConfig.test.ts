import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { translate } from '../i18n'
import { ConfigEditor } from './SessionConfig'

;(globalThis as { React?: typeof React }).React ??= React

const t = ((key: Parameters<typeof translate>[1], vars?: Record<string, string>) =>
  translate('zh-Hans', key, vars)) as Parameters<typeof ConfigEditor>[0]['t']

describe('ConfigEditor single-section tabs UX', () => {
  it('always renders 4 section tabs without All and shows filter/scroll/override controls on large MCP tab', () => {
    const mcpServers = Array.from({ length: 20 }, (_, i) => ({ name: `mcp-server-${i + 1}-long-endpoint` }))
    const html = renderToStaticMarkup(
      React.createElement(ConfigEditor, {
        t,
        initialSection: 'mcp',
        mcpServers,
        config: {
          plugins: { 'plugin-1@market': false, 'plugin-2@market': true },
          mcp: { 'mcp-server-1-long-endpoint': false, 'mcp-server-3-long-endpoint': true },
          channels: ['ch-1@market', 'ch-2@market'],
          hooks: false,
        },
        onChange: () => {},
      }),
    )

    // 4 tabs, never "全部", and strictly one section card mounted
    expect(html).toContain('data-cfg-sec-tabs')
    expect(html).not.toContain('>全部<')
    expect(html).toContain('插件与 Mod')
    expect(html).toContain('MCP 服务器 (20)')
    expect(html).toContain('Channels')
    expect(html).toContain('Hooks 与 Mod')
    expect(html.match(/<section class="cfg-sec">/g)?.length).toBe(1)

    // Override dots on tabs with customizations
    expect(html).toContain('cfg-tab-dot')

    // Per-tab filter toolbar & customized count (2 MCP overrides)
    expect(html).toContain('data-cfg-filter')
    expect(html).toContain('data-cfg-only-overridden')
    expect(html).toContain('仅看已自定义 (2)')

    // Spacious scroll container, no collapse chevron toggles
    expect(html).toContain('cfg-scroll')
    expect(html).not.toContain('cfg-collapse-btn')

    // Override badges, reset override buttons, and single-line truncation
    expect(html).toContain('已改 2 / 20')
    expect(html).toContain('恢复继承')
    expect(html).toContain('is-overridden')
    expect(html).toContain('cfg-item-name')
  })

  it('hides filter toolbar on hooks tab and small tabs while keeping 4 section switcher buttons', () => {
    const hooksHtml = renderToStaticMarkup(
      React.createElement(ConfigEditor, {
        t,
        initialSection: 'hooks',
        mcpServers: [{ name: 'github' }],
        config: {},
        onChange: () => {},
      }),
    )

    expect(hooksHtml).toContain('data-cfg-sec-tabs')
    expect(hooksHtml).not.toContain('>全部<')
    expect(hooksHtml).not.toContain('data-cfg-filter')
    expect(hooksHtml).not.toContain('data-cfg-only-overridden')
    expect(hooksHtml).not.toContain('cfg-channel-grid')
    expect(hooksHtml).not.toContain('全选')
    expect(hooksHtml).toContain('aria-label="Hooks 与 Mod"')
    expect(hooksHtml.match(/<section class="cfg-sec">/g)?.length).toBe(1)

    const sshHtml = renderToStaticMarkup(
      React.createElement(ConfigEditor, {
        t,
        sshHost: 'prod-host',
        config: {},
        onChange: () => {},
      }),
    )
    expect(sshHtml).toContain('data-cfg-ssh-notice')
    expect(sshHtml).toContain('aria-label="Channels"')
    expect(sshHtml.match(/<section class="cfg-sec">/g)?.length).toBe(1)
  })

  it('wires 2-column channel grid, batch select/clear, and ExtensionDialogs search inputs', () => {
    const sc = readFileSync(join(import.meta.dir, 'SessionConfig.tsx'), 'utf8')
    expect(sc).toContain('cfg-channel-grid')
    expect(sc).toContain('cfg-channel-card')
    expect(sc).toContain('cfgSelectAll')
    expect(sc).toContain('cfgClearAll')
    expect(sc).toContain('cfgSelectedCount')
    const ext = readFileSync(join(import.meta.dir, 'ExtensionDialogs.tsx'), 'utf8')
    expect(ext).toContain('搜索 MCP 服务器')
    expect(ext).toContain('搜索 channel')
  })
})
