import { describe, expect, it } from 'bun:test'
import { accountText, connectionRows, peerAddress } from './SidePanel'
import type { TmuxSelection } from '../tmux'
import type { T } from './ui'

describe('accountText', () => {
  const t = (key => key) as T

  it('names the key source in words instead of the raw env var', () => {
    expect(accountText(t, { apiKeySource: 'ANTHROPIC_API_KEY' })).toBe('keyFromEnv')
    expect(accountText(t, { account: { apiKeySource: '/login managed key' } })).toBe('keyFromLogin')
    expect(accountText(t, { account: { apiKeySource: '/login managed key' } }, 'web')).toBe('keyFromWeb')
    expect(accountText(t, { account: { apiKeySource: 'web' } })).toBe('keyFromWeb')
    expect(accountText(t, { account: { apiKeySource: 'apiKeyHelper' } })).toBe('API key · apiKeyHelper')
  })

  it('shows plan and email for a sign-in, the provider for cloud platforms', () => {
    expect(accountText(t, { account: { email: 'a@b.c', subscriptionType: 'max' } })).toBe('max · a@b.c')
    expect(accountText(t, { account: { email: 'a@b.c', subscriptionType: 'ChatGPT Plus', apiProvider: 'openai' } })).toBe('ChatGPT Plus · a@b.c')
    expect(accountText(t, { account: { apiProvider: 'bedrock', apiKeySource: 'none' } })).toBe('Amazon Bedrock')
    expect(accountText(t, { account: { apiProvider: 'openai', apiKeySource: 'none' } })).toBe('OpenAI')
    expect(accountText(t, { account: { apiProvider: 'gemini', apiKeySource: 'none' } })).toBe('Google Gemini')
    expect(accountText(t, { account: { apiKeySource: 'none' } })).toBeUndefined()
  })
})

describe('session id', () => {
  it('shows the whole id, so selecting or copying it gives a value claude --resume accepts', async () => {
    const react = await import('react')
    const { createElement } = react
    // Run from the repo root, bun compiles the page's JSX with the root tsconfig's classic runtime.
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SessionIdValue } = await import('./SidePanel')
    const id = '1189c0de-0000-4000-8000-00000000a690'
    const out = renderToStaticMarkup(createElement(SessionIdValue, { id, t: (key => key) as T }))
    expect(out).toContain(id)
    expect(out).not.toContain('…')
    expect(out).toContain('aria-label="copy"')
  })
})

describe('connectionRows', () => {
  it('keeps the base URL and proxy rows of get_status and drops the ones Status already shows', () => {
    const status = {
      sections: [
        {
          title: 'Session',
          rows: [
            { label: 'Version', value: '2.1.296' },
            { label: 'Anthropic base URL', value: 'https://gw.example.com' },
            { label: 'Gemini base URL', value: 'https://generativelanguage.googleapis.com' },
            { label: 'Proxy', value: 'http://127.0.0.1:8080' },
          ],
        },
        { title: 'Environment', rows: [{ label: 'Model', value: 'Opus' }] },
        { title: 'System Diagnostics', rows: [{ value: 'ok' }] },
      ],
    }
    expect(connectionRows(status)).toEqual([
      ['Anthropic base URL', 'https://gw.example.com'],
      ['Gemini base URL', 'https://generativelanguage.googleapis.com'],
      ['Proxy', 'http://127.0.0.1:8080'],
    ])
  })

  it('is empty before get_status answers or when the answer is malformed', () => {
    expect(connectionRows(undefined)).toEqual([])
    expect(connectionRows({ sections: 'x' })).toEqual([])
  })
})

describe('peerAddress', () => {
  it('takes the uds: messaging address from the Session rows of get_status', () => {
    const status = {
      sections: [
        {
          title: 'Session',
          rows: [
            { label: 'Session ID', value: 'abc' },
            { label: 'Peer address', value: 'uds:/tmp/claude-1000/messaging/123.sock' },
          ],
        },
      ],
    }
    expect(peerAddress(status)).toBe('uds:/tmp/claude-1000/messaging/123.sock')
  })

  it('is undefined without a socket or before get_status answers', () => {
    const status = { sections: [{ title: 'Session', rows: [{ label: 'Peer address', value: 'Not available' }] }] }
    expect(peerAddress(status)).toBeUndefined()
    expect(peerAddress(undefined)).toBeUndefined()
  })
})

describe('Status compact button', () => {
  const render = async (contextPercent: number | undefined, busy = false, extra: Record<string, unknown> = {}) => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SidePanel } = await import('./SidePanel')
    const { initialState } = await import('../protocol')
    const chat = { ...initialState, contextPercent, busy, mode: 'live', ...extra } as never
    return renderToStaticMarkup(
      react.createElement(SidePanel, {
        t: (key => key) as T,
        open: true,
        tab: 'status',
        setTab: () => {},
        sessionId: 's1',
        chat,
        title: 'chat',
        models: [],
        statusText: 'idle',
        agentsView: { kind: 'tree' },
        setAgentsView: () => {},
        setWorkflowId: () => {},
        onOpenFile: () => {},
        onStopTask: () => {},
        onSendTask: async () => {},
        agentInput: { tools: {} as never, models: [] } as never,
        onRequest: async () => ({}),
        onModsRequest: async () => ({}),
        onModCanvas: () => {},
        onCompact: () => {},
        onCloseTmux: () => {},
        onClose: () => {},
      }),
    )
  }

  it('shows /compact by itself once the context is 60% full', async () => {
    expect(await render(59)).not.toContain('compactNow')
    expect(await render(60)).toContain('compactNow')
    expect(await render(undefined)).not.toContain('compactNow')
  })

  it('keeps the button enabled while a normal turn runs so /compact can queue', async () => {
    const html = await render(80, true, { items: [{ kind: 'user', id: 'u1', text: 'hello' }] })
    expect(html).toContain('compactNow')
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>compactNow/)
  })

  it('disables the button while /compact is queued or actively running', async () => {
    expect(await render(80, true, { queued: [{ kind: 'user', id: 'q1', text: '/compact' }] })).toMatch(/<button[^>]*disabled[^>]*>compactNow/)
    expect(await render(80, true, { items: [{ kind: 'user', id: 'u2', text: '/compact' }] })).toMatch(/<button[^>]*disabled[^>]*>compactNow/)
  })
})

describe('usageRows', () => {
  it('shows the weekly limit next to the 5-hour one', async () => {
    const { usageRows } = await import('./SidePanel')
    const { initialState } = await import('../protocol')
    const chat = { ...initialState, mode: 'readonly' } as never
    const { rows } = usageRows(((key: string) => key) as T, chat, {
      subscription_type: 'plus',
      rate_limits: {
        five_hour: { utilization: 2, resets_at: '2026-11-03T17:44:56.000Z' },
        seven_day: { utilization: 94, resets_at: '2026-11-04T15:58:17.000Z' },
      },
    })
    expect(rows.map(([label]) => label)).toEqual(expect.arrayContaining(['quota5hLabel', 'quotaWeekLabel']))
  })
})

describe('Tmux in the chat details sidebar', () => {
  const render = async (tmuxSelection?: TmuxSelection) => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SidePanel } = await import('./SidePanel')
    const { initialState, reduce } = await import('../protocol')
    const state = reduce(initialState, {
      type: 'assistant', message: { id: 'a1', content: [
        { type: 'tool_use', name: 'Read', id: 'read', input: { file_path: '/fixture/note.txt' } },
        { type: 'tool_use', name: 'Tmux', id: 'capture', input: { action: 'capture-pane', target: 'pane-a' } },
      ] },
    })
    const chat = reduce(state, {
      type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: 'capture', content: JSON.stringify({ text: '<b>one</b>\r\ntwo', exitCode: 0 }) },
      ] },
    })
    const nop = () => {}
    return renderToStaticMarkup(react.createElement(SidePanel, {
      t: (key => key) as T, open: true, tab: 'files', setTab: nop, sessionId: 's1',
      currentFile: '/fixture/note.txt', chat: { ...chat, mode: 'readonly', start: 0 }, title: 'chat', models: [], statusText: 'idle',
      agentsView: { kind: 'tree' }, setAgentsView: nop, setWorkflowId: nop, onOpenFile: nop, onStopTask: nop,
      onSendTask: async () => {}, agentInput: { tools: {} as never, models: [] } as never,
      onRequest: async () => ({}), onModsRequest: async () => ({}), onModCanvas: nop, onCloseTmux: nop, onClose: nop,
      tmuxSelection,
    }))
  }

  it('shows the selected snapshot in the existing shell and preserves the Files tab', async () => {
    const html = await render({ sessionId: 's1', toolUseId: 'capture' })
    expect(html).toContain('class="side open"')
    expect(html).toMatch(/aria-selected="true"[^>]*>Tmux<\/button>/)
    expect(html).toMatch(/aria-selected="false"[^>]*>sideFiles/)
    expect(html).toContain('&lt;b&gt;one&lt;/b&gt;\ntwo</pre>')
    expect(html).toContain('tmuxResultJson')
    expect(html).not.toContain('class="filelist"')
  })

  it('shows the launch command and working directory of a new-session call', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SidePanel } = await import('./SidePanel')
    const { initialState, reduce } = await import('../protocol')
    const chat = reduce(reduce(initialState, {
      type: 'assistant', message: { id: 'a1', content: [
        { type: 'tool_use', name: 'Tmux', id: 'start', input: { action: 'new-session', command: 'bun', args: ['run', 'dev'], cwd: '/fixture/app' } },
      ] },
    }), {
      type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: 'start', content: JSON.stringify({ sessionId: 'pane-b', preview: 'ready' }) },
      ] },
    })
    const nop = () => {}
    const html = renderToStaticMarkup(react.createElement(SidePanel, {
      t: (key => key) as T, open: true, tab: 'files', setTab: nop, sessionId: 's1',
      chat: { ...chat, mode: 'readonly', start: 0 }, title: 'chat', models: [], statusText: 'idle',
      agentsView: { kind: 'tree' }, setAgentsView: nop, setWorkflowId: nop, onOpenFile: nop, onStopTask: nop,
      onSendTask: async () => {}, agentInput: { tools: {} as never, models: [] } as never,
      onRequest: async () => ({}), onModsRequest: async () => ({}), onModCanvas: nop, onCloseTmux: nop, onClose: nop,
      tmuxSelection: { sessionId: 's1', toolUseId: 'start' },
    }))
    expect(html).toContain('new-session · pane-b')
    expect(html).toContain('bun run dev\ncwd: /fixture/app</pre>')
    expect(html).toContain('ready</pre>')
  })

  it('restores the real Files pane without a matching session and tool selection', async () => {
    for (const selection of [undefined, { sessionId: 'old', toolUseId: 'capture' }, { sessionId: 's1', toolUseId: 'read' }]) {
      const html = await render(selection)
      expect(html).toMatch(/aria-selected="true"[^>]*>sideFiles/)
      expect(html).toContain('note.txt')
      expect(html).not.toContain('tmux-details')
    }
  })

  it('aggregates Mod panes as keep-alive sub-tabs inside the peer Mods tab and offers MCP App in NewTabPicker', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SidePanel } = await import('./SidePanel')
    const { initialState } = await import('../protocol')
    const nop = () => {}
    const mods = {
      ...initialState.mods,
      shownId: 'notes',
      panes: [
        { id: 'github-project', title: 'GitHub', plugin: 'github-project' },
        { id: 'notes', title: 'Notes', plugin: 'notes' },
      ],
    }
    const render = (tab: string) => renderToStaticMarkup(react.createElement(SidePanel, {
      t: (key => key) as T, open: true, tab: tab as never, setTab: nop, sessionId: 's1',
      chat: { ...initialState, mods, mode: 'readonly', start: 0 }, title: 'chat', models: [], statusText: 'idle',
      agentsView: { kind: 'tree' }, setAgentsView: nop, setWorkflowId: nop, onOpenFile: nop, onStopTask: nop,
      onSendTask: async () => {}, agentInput: { tools: {} as never, models: [] } as never,
      onRequest: async () => ({}), onModsRequest: async () => ({}), onModCanvas: nop, onCloseTmux: nop, onClose: nop,
    }))
    const html = render('mods')
    const topTabsHtml = html.split('<div class="pane"')[0]!
    const topLabels = [...topTabsHtml.matchAll(/role="tab"[^>]*>([^<]+)/g)].map(m => m[1])
    expect(topLabels).toContain('sideMods')
    expect(topLabels).not.toContain('GitHub')
    expect(topLabels).not.toContain('Notes')
    expect(topTabsHtml).toMatch(/aria-selected="true"[^>]*>sideMods/)
    // Internal Mod pane sub-tabs use role="tab" with keep-alive hidden slots.
    expect(html).toContain('class="builtin-browser-tabs mods-pane-tabs"')
    expect(html).toMatch(/aria-selected="true"[^>]*><span class="builtin-browser-tab-title">Notes<\/span><\/button>/)
    expect(html).toContain('<span class="mono mod-plugin">notes</span>')
    expect(html).toMatch(/class="mods-pane-slot" hidden=""><section class="mods-tab mod-pane"><header><b>GitHub</)
    expect(html).not.toMatch(/class="mods-pane-slot" hidden=""><section class="mods-tab mod-pane"><header><b>Notes</)
    expect(render('files')).toMatch(/class="mods-slot" hidden="">/)
    const pickerHtml = render('new')
    expect(pickerHtml).toContain('sideMcpApps')
    expect(pickerHtml).toContain('sideMods')
    expect(pickerHtml).not.toContain('class="nt-lbl">GitHub<')
  })

  it('localizes built-in tabs and permission mode in Chinese while preserving English labels and desktop collapse button', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SidePanel } = await import('./SidePanel')
    const { initialState } = await import('../protocol')
    const { translate } = await import('../i18n')
    const nop = () => {}
    const renderLang = (lang: 'en' | 'zh-Hans' | 'zh-Hant') => renderToStaticMarkup(react.createElement(SidePanel, {
      t: ((key, vars) => translate(lang, key, vars)) as T, open: true, tab: 'status', setTab: nop, sessionId: 's1',
      workspaceTreeSupported: true,
      chat: { ...initialState, mode: 'readonly', permissionMode: 'default', start: 0 }, title: 'chat', models: [], statusText: 'idle',
      agentsView: { kind: 'tree' }, setAgentsView: nop, setWorkflowId: nop, onOpenFile: nop, onStopTask: nop,
      onSendTask: async () => {}, agentInput: { tools: {} as never, models: [] } as never,
      onRequest: async () => ({}), onModsRequest: async () => ({}), onModCanvas: nop, onCloseTmux: nop, onClose: nop,
    }))
    const zh = renderLang('zh-Hans')
    expect(zh).toContain('>状态</button>')
    expect(zh).toContain('>会话文件</button>')
    expect(zh).toContain('>工作区文件</button>')
    expect(zh).toContain('>Agent</button>')
    expect(zh).toContain('manual mode on')
    expect(zh).toContain('class="side-collapse"')
    const hant = renderLang('zh-Hant')
    expect(hant).toContain('>狀態</button>')
    expect(hant).toContain('>工作階段檔案</button>')
    expect(hant).toContain('>工作區檔案</button>')
    expect(hant).toContain('>Agent</button>')
    expect(hant).toContain('manual mode on')
    const en = renderLang('en')
    expect(en).toContain('>Status</button>')
    expect(en).toContain('>Files</button>')
    expect(en).toContain('>Agent</button>')
    expect(en).toContain('manual mode on')
  })

  it('renders Status background as a 3-column table with Agent and 监视器 without pendingLabel', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SidePanel } = await import('./SidePanel')
    const { initialState } = await import('../protocol')
    const { translate } = await import('../i18n')
    const nop = () => {}
    const html = renderToStaticMarkup(react.createElement(SidePanel, {
      t: ((key, vars) => translate('zh-Hans', key, vars)) as T,
      open: true,
      tab: 'status',
      setTab: nop,
      sessionId: 's1',
      chat: { ...initialState, mode: 'readonly', start: 0 },
      title: 'chat',
      models: [],
      statusText: 'idle',
      agentsView: { kind: 'tree' },
      setAgentsView: nop,
      setWorkflowId: nop,
      onOpenFile: nop,
      onStopTask: nop,
      onSendTask: async () => {},
      agentInput: { tools: {} as never, models: [] } as never,
      onRequest: async () => ({}),
      onModsRequest: async () => ({}),
      onModCanvas: nop,
      onCloseTmux: nop,
      onClose: nop,
    }))
    expect(html).toContain('class="utable status-bg-table"')
    expect(html).toContain('<th>后台任务类型</th><th>运行中数量</th><th>全部数量</th>')
    expect(html).toContain('<td>Agent</td>')
    expect(html).toContain('<td>Tmux</td>')
    expect(html).toContain('<td>监视器</td>')
    expect(html).not.toContain('待确认')
    expect(html).not.toContain('>代理<')
  })

  it('pins non-closable Worker first in coordinator mode and supports editable tabs and NewTabPicker', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SidePanel } = await import('./SidePanel')
    const { initialState } = await import('../protocol')
    const { translate } = await import('../i18n')
    const nop = () => {}
    const render = (opts: { coordinatorMode?: boolean; tab: string }) =>
      renderToStaticMarkup(react.createElement(SidePanel, {
        t: ((key, vars) => translate('en', key, vars)) as T,
        open: true,
        tab: opts.tab as never,
        setTab: nop,
        sessionId: 's1',
        workspaceTreeSupported: true,
        chat: { ...initialState, mode: 'readonly', start: 0, coordinatorMode: opts.coordinatorMode },
        title: 'chat',
        models: [],
        statusText: 'idle',
        agentsView: { kind: 'tree' },
        setAgentsView: nop,
        setWorkflowId: nop,
        onOpenFile: nop,
        onStopTask: nop,
        onSendTask: async () => {},
        agentInput: { tools: {} as never, models: [] } as never,
        onRequest: async () => ({}),
        onModsRequest: async () => ({}),
        onModCanvas: nop,
        onCloseTmux: nop,
        onClose: nop,
      }))

    const coord = render({ coordinatorMode: true, tab: 'agents' })
    const labels = [...coord.matchAll(/role="tab"[^>]*>([^<]+)/g)].map(m => m[1])
    expect(labels[0]).toBe('Worker')
    // Pinned Worker tab has no close button, while Status and other closable tabs do.
    expect(coord).toContain('class="tab-item active pinned"')
    expect(coord).not.toContain('Close Worker')
    expect(coord).toContain('Close Status')
    expect(coord).toContain('class="tab-add"')

    const picker = render({ coordinatorMode: false, tab: 'new' })
    expect(picker).toContain('class="nt-pane"')
    expect(picker).toContain('class="nt-search"')
    expect(picker).toContain('>Context<')
    expect(picker).toContain('>Terminal<')
    expect(picker).toContain('>Tmux<')
    expect(picker).toContain('>Workspace Files<')
  })

  it('renders ContextPane visual breakdown and places Visual breakdown button beside /compact in StatusPane', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SidePanel } = await import('./SidePanel')
    const { initialState } = await import('../protocol')
    const { translate } = await import('../i18n')
    const nop = () => {}
    const richChat = {
      ...initialState,
      mode: 'readonly' as const,
      start: 0,
      model: 'claude-opus-5-5',
      contextPercent: 68,
      context: {
        total: 136_000,
        max: 200_000,
        percent: 68,
        system: 5800,
        tools: 24_200,
        messages: 106_000,
        autoCompact: true,
        threshold: 167_000,
      },
      contextDetail: {
        model: 'claude-opus-5-5',
        categories: [
          { id: 'system_prompt', name: 'System prompt', tokens: 2600, kind: 'used' as const },
          { id: 'memory_files', name: 'Memory files', tokens: 1200, kind: 'used' as const },
          { id: 'system_tools', name: 'System tools', tokens: 12_400, kind: 'used' as const },
          { id: 'mcp_tools', name: 'MCP tools', tokens: 8200, kind: 'used' as const },
          { id: 'skills', name: 'Skills', tokens: 5600, kind: 'used' as const },
          { id: 'messages', name: 'Messages', tokens: 106_000, kind: 'used' as const },
          { id: 'free_space', name: 'Free space', tokens: 31_000, kind: 'free' as const },
          { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33_000, kind: 'buffer' as const },
        ],
        systemPromptSections: [{ name: 'Core instructions', tokens: 2600 }],
        systemTools: [{ name: 'Bash', tokens: 2400 }],
        deferredBuiltinTools: [],
        mcpTools: [{ name: 'mcp__github__get_pr', serverName: 'github', tokens: 1800, isLoaded: true }],
        mcpInstructions: [],
        memoryFiles: [{ path: 'CLAUDE.md', type: 'Project', tokens: 1200 }],
        agents: [{ agentType: 'Explore', source: 'built-in', tokens: 900 }],
        skills: { totalSkills: 10, includedSkills: 6, tokens: 4700, items: [{ name: 'dataviz', source: 'built-in', tokens: 1100 }] },
        messageBreakdown: {
          userMessageTokens: 12_000,
          assistantMessageTokens: 34_000,
          toolCallTokens: 18_000,
          toolResultTokens: 38_000,
          attachmentTokens: 4000,
          unattributedTokens: 0,
          toolCallsByType: [{ name: 'Read', callTokens: 4000, resultTokens: 28_000 }],
          attachmentsByType: [{ name: 'system-reminder', tokens: 4000 }],
        },
        apiUsage: { input: 22_000, output: 14_000, cacheWrite: 6000, cacheRead: 108_000 },
      },
    }

    const statusHtml = renderToStaticMarkup(react.createElement(SidePanel, {
      t: ((key, vars) => translate('zh-Hans', key, vars)) as T,
      open: true,
      tab: 'status',
      setTab: nop,
      sessionId: 's1',
      chat: richChat,
      title: 'chat',
      models: [],
      statusText: 'idle',
      agentsView: { kind: 'tree' },
      setAgentsView: nop,
      setWorkflowId: nop,
      onOpenFile: nop,
      onStopTask: nop,
      onSendTask: async () => {},
      agentInput: { tools: {} as never, models: [] } as never,
      onCompact: nop,
      onRequest: async () => ({}),
      onModsRequest: async () => ({}),
      onModCanvas: nop,
      onCloseTmux: nop,
      onClose: nop,
    }))
    expect(statusHtml).toContain('立即 /compact')
    expect(statusHtml).toContain('可视化分析占用')

    const ctxHtml = renderToStaticMarkup(react.createElement(SidePanel, {
      t: ((key, vars) => translate('zh-Hans', key, vars)) as T,
      open: true,
      tab: 'context',
      setTab: nop,
      sessionId: 's1',
      chat: richChat,
      title: 'chat',
      models: [],
      statusText: 'idle',
      agentsView: { kind: 'tree' },
      setAgentsView: nop,
      setWorkflowId: nop,
      onOpenFile: nop,
      onStopTask: nop,
      onSendTask: async () => {},
      agentInput: { tools: {} as never, models: [] } as never,
      onCompact: nop,
      onRequest: async () => ({}),
      onModsRequest: async () => ({}),
      onModCanvas: nop,
      onCloseTmux: nop,
      onClose: nop,
    }))
    expect(ctxHtml).toContain('data-context-inspector')
    expect(ctxHtml).toContain('上下文统计')
    expect(ctxHtml).toContain('Token 统计')
    expect(ctxHtml).toContain('上下文浏览器')
    expect(ctxHtml).toContain('79.41%')
  })
})

describe('Built-in Browser tab in right sidebar (#1772)', () => {
  it('normalizes port shorthands, localhost, and domain inputs while rejecting unsafe schemes and credentials', async () => {
    const { normalizeBrowserUrl } = await import('./BuiltinBrowser')
    expect(normalizeBrowserUrl(':3000')).toBe('http://localhost:3000/')
    expect(normalizeBrowserUrl(':5173/app?x=1')).toBe('http://localhost:5173/app?x=1')
    expect(normalizeBrowserUrl('8080')).toBe('http://localhost:8080/')
    expect(normalizeBrowserUrl('localhost:4173/docs')).toBe('http://localhost:4173/docs')
    expect(normalizeBrowserUrl('127.0.0.1:9000')).toBe('http://127.0.0.1:9000/')
    expect(normalizeBrowserUrl('example.com/guide')).toBe('https://example.com/guide')
    expect(normalizeBrowserUrl('https://docs.anthropic.com')).toBe('https://docs.anthropic.com/')
    expect(normalizeBrowserUrl('javascript:alert(1)')).toBeUndefined()
    expect(normalizeBrowserUrl('file:///etc/passwd')).toBeUndefined()
    expect(normalizeBrowserUrl('claude-app://app/api/info')).toBeUndefined()
    expect(normalizeBrowserUrl('http://user:pass@localhost:3000')).toBeUndefined()
    expect(normalizeBrowserUrl('   ')).toBeUndefined()
  })

  it('lists Browser in NewTabPicker and renders the BuiltinBrowser toolbar and viewport when selected', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SidePanel } = await import('./SidePanel')
    const { initialState } = await import('../protocol')
    const { translate } = await import('../i18n')
    const t = ((key, vars) => translate('zh-Hans', key, vars)) as T
    const nop = () => {}
    const baseProps = {
      t,
      open: true,
      setTab: nop,
      sessionId: 's1',
      chat: { ...initialState, mode: 'live', start: 0 } as never,
      title: 'chat',
      models: [],
      statusText: 'idle',
      agentsView: { kind: 'tree' as const },
      setAgentsView: nop,
      setWorkflowId: nop,
      onOpenFile: nop,
      onStopTask: nop,
      onSendTask: async () => {},
      agentInput: { tools: {} as never, models: [] } as never,
      onRequest: async () => ({}),
      onModsRequest: async () => ({}),
      onModCanvas: nop,
      onCloseTmux: nop,
      onClose: nop,
    }

    const pickerHtml = renderToStaticMarkup(react.createElement(SidePanel, { ...baseProps, tab: 'new' }))
    expect(pickerHtml).toContain('浏览器')

    const browserHtml = renderToStaticMarkup(react.createElement(SidePanel, { ...baseProps, tab: 'browser' as never }))
    expect(browserHtml).toContain('class="builtin-browser"')
    expect(browserHtml).toContain('class="builtin-browser-tabs"')
    expect(browserHtml).toContain('class="builtin-browser-newtab"')
    expect(browserHtml).toContain('class="builtin-browser-url mono"')
    expect(browserHtml).toContain('aria-label="后退"')
    expect(browserHtml).toContain('aria-label="前进"')
  })

  it('routes openRequest by reusing blank tab, deduplicating existing URL, or spawning a new tab', async () => {
    const { applyBrowserOpenRequest, browserTabTitle, createBlankBrowserTab } = await import('./BuiltinBrowser')
    const t1 = createBlankBrowserTab('t1')
    expect(browserTabTitle(t1, 'New tab')).toBe('New tab')

    // Reuses active blank tab
    const first = applyBrowserOpenRequest([t1], 't1', { url: 'https://github.com/Esonhugh/claude-code/pull/1801' }, 't2')
    expect(first.tabs).toHaveLength(1)
    expect(first.activeKey).toBe('t1')
    expect(first.navigateTabKey).toBe('t1')
    expect(browserTabTitle(first.tabs[0]!, 'New tab')).toBe('claude-code#1801')

    // Deduplicates same URL without navigating again
    const dup = applyBrowserOpenRequest(first.tabs, first.activeKey, { url: 'https://github.com/Esonhugh/claude-code/pull/1801' }, 't2')
    expect(dup.tabs).toHaveLength(1)
    expect(dup.navigateTabKey).toBeUndefined()

    // Opens a fresh tab for a second distinct URL
    const second = applyBrowserOpenRequest(first.tabs, first.activeKey, { url: 'http://localhost:5173' }, 't2')
    expect(second.tabs).toHaveLength(2)
    expect(second.activeKey).toBe('t2')
    expect(second.navigateTabKey).toBe('t2')
    expect(browserTabTitle(second.tabs[1]!, 'New tab')).toBe('localhost:5173')

    // Forces a brand-new tab even for duplicate URL when newTab: true
    const forced = applyBrowserOpenRequest(second.tabs, second.activeKey, { url: 'http://localhost:5173', newTab: true }, 't3')
    expect(forced.tabs).toHaveLength(3)
    expect(forced.activeKey).toBe('t3')
  })

  it('renders Mentioned badge and Workspace locate button in FilesPane for files inside cwd', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { FilesPane } = await import('./SidePanel')
    const { initialState } = await import('../protocol')
    const { translate } = await import('../i18n')
    const t = ((key, vars) => translate('zh-Hans', key, vars)) as T
    const html = renderToStaticMarkup(
      react.createElement(FilesPane, {
        t,
        chat: {
          ...initialState,
          mode: 'live',
          start: 0,
          cwd: '/repo',
          items: [
            {
              kind: 'assistant',
              id: 'a1',
              streamed: false,
              blocks: [{ kind: 'text', text: 'Updated [App.tsx](file:///repo/web/src/App.tsx#L12) and `/tmp/outside.log`.' }],
            },
          ],
        } as never,
        onOpen: () => {},
        onRevealInWorkspace: () => {},
      }),
    )
    expect(html).toContain('tag src-mentioned')
    expect(html).toContain('提及')
    expect(html.match(/class="filerow-locate"/g)).toHaveLength(1)
  })
})
