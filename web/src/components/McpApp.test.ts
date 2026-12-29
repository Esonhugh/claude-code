import { describe, expect, test } from 'bun:test'
import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
;(globalThis as { React?: unknown }).React ??= React
import { McpAppsPane, loadSessionAppTools } from './McpApp'
import type { Control } from './extShared'
import type { T } from './ui'

const t = (key => key) as T

const statusWithUiTool = {
  mcpServers: [
    {
      name: 'demoapp',
      status: 'connected',
      tools: [
        {
          name: 'dashboard',
          annotations: { readOnly: true },
          _meta: { ui: { resourceUri: 'ui://demoapp/dash.html', visibility: ['model', 'app'] } },
        },
        {
          name: 'helper',
          annotations: { readOnly: true },
        },
      ],
    },
  ],
}

describe('loadSessionAppTools', () => {
  test('caches mcp_status per control and cacheKey, and refetches on refresh or cacheKey change', async () => {
    let calls = 0
    const control: Control = async req => {
      calls++
      expect(req).toEqual({ subtype: 'mcp_status' })
      return statusWithUiTool
    }

    const first = await loadSessionAppTools(control, false, 'demoapp:connected')
    const second = await loadSessionAppTools(control, false, 'demoapp:connected')
    expect(calls).toBe(1)
    expect(first).toBe(second)
    expect(first.filter(tool => tool.resourceUri).map(tool => `${tool.serverName}:${tool.toolName}:${tool.resourceUri}`)).toEqual([
      'demoapp:dashboard:ui://demoapp/dash.html',
    ])

    await loadSessionAppTools(control, false, 'demoapp:reconnected')
    expect(calls).toBe(2)

    await loadSessionAppTools(control, true, 'demoapp:reconnected')
    expect(calls).toBe(3)
  })

  test('evicts rejected mcp_status promise so a subsequent call retries', async () => {
    let calls = 0
    const control: Control = async () => {
      calls++
      if (calls === 1) throw new Error('temporary rpc failure')
      return statusWithUiTool
    }

    expect(await loadSessionAppTools(control, false, 'k1')).toEqual([])
    expect(calls).toBe(1)

    const retried = await loadSessionAppTools(control, false, 'k1')
    expect(calls).toBe(2)
    expect(retried.some(tool => tool.resourceUri === 'ui://demoapp/dash.html')).toBe(true)
  })
})

describe('McpAppsPane SSR', () => {
  test('renders peer pane discovery/readonly state when active=true and preserves markup when hidden or session changes', () => {
    const readonlyHtml = renderToStaticMarkup(
      createElement(McpAppsPane, {
        sessionId: 's1',
        active: true,
        items: [],
        t,
      }),
    )
    expect(readonlyHtml).toContain('class="mcp-apps-pane"')
    expect(readonlyHtml).toContain('aria-label="sideMcpApps"')
    expect(readonlyHtml).toContain('mcpAppServicesHeading')
    expect(readonlyHtml).toContain('mcpAppReadonly')
    expect(readonlyHtml).not.toContain('mcp-app-refresh')

    const control: Control = async () => statusWithUiTool
    const activeHtml = renderToStaticMarkup(
      createElement(McpAppsPane, {
        sessionId: 's1',
        active: true,
        control,
        items: [],
        t,
      }),
    )
    expect(activeHtml).toContain('class="mcp-apps-pane"')
    expect(activeHtml).toContain('mcp-app-refresh')
    expect(activeHtml).toContain('mcpAppEmpty')

    const hiddenHtml = renderToStaticMarkup(
      createElement(McpAppsPane, {
        sessionId: 's1',
        active: false,
        control,
        items: [],
        t,
      }),
    )
    expect(hiddenHtml).toBe(activeHtml)

    const switchedHtml = renderToStaticMarkup(
      createElement(McpAppsPane, {
        sessionId: 's2',
        active: true,
        control,
        items: [],
        t,
      }),
    )
    expect(switchedHtml).toContain('class="mcp-apps-pane"')
    expect(switchedHtml).toContain('mcp-app-refresh')
    expect(switchedHtml).toContain('mcpAppEmpty')
  })
})
