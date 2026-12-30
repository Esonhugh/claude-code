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

describe('ConfigEditor high-density UX', () => {
  it('renders bounded scroll, search filter, customized pill, collapse toggles, and reset buttons for large MCP configs', () => {
    const mcpServers = Array.from({ length: 20 }, (_, i) => ({ name: `mcp-server-${i + 1}-long-endpoint` }))
    const html = renderToStaticMarkup(
      React.createElement(ConfigEditor, {
        t,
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

    // Filter toolbar, section tabs & customized count (2 plugins + 2 mcp + 1 channels + 1 hooks = 6)
    expect(html).toContain('data-cfg-filter')
    expect(html).toContain('data-cfg-only-overridden')
    expect(html).toContain('仅看已自定义 (6)')
    expect(html).toContain('data-cfg-sec-tabs')
    expect(html).toContain('MCP 服务器 (20)')

    // Bounded scroll container and collapse toggle
    expect(html).toContain('cfg-scroll')
    expect(html).toContain('cfg-collapse-btn')
    expect(html).toContain('aria-expanded="true"')

    // Override badges, reset override buttons, and single-line truncation
    expect(html).toContain('已改 2 / 20')
    expect(html).toContain('恢复继承')
    expect(html).toContain('is-overridden')
    expect(html).toContain('cfg-item-name')
  })

  it('hides filter toolbar and batch buttons when counts are small', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfigEditor, {
        t,
        mcpServers: [{ name: 'github' }],
        config: {},
        onChange: () => {},
      }),
    )

    expect(html).not.toContain('data-cfg-filter')
    expect(html).not.toContain('data-cfg-only-overridden')
    expect(html).not.toContain('cfg-channel-grid')
    expect(html).not.toContain('全选')
    expect(html).toContain('aria-label="Hooks 与 Mod"')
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
