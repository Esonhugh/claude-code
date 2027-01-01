import { describe, expect, it } from 'bun:test'
import { detectLang, translate } from './i18n'
import en from './locales/en.json'
import zhHans from './locales/zh-Hans.json'
import zhHant from './locales/zh-Hant.json'
import {
  addUserMessage,
  answerApproval,
  approvalRules,
  approvalScope,
  approvalUpdates,
  currentTodos,
  hookBlock,
  type Item,
  rewindTo,
  startRecap,
  taskListTodos,
  usesTaskList,
  initialState,
  isCompactPending,
  MOD_ANSWERS,
  permissionResponse,
  queueUserMessage,
  reduce,
  setLocal,
  unsupportedControlResponse,
  isConnectionDrop,
} from './protocol'

const ev = (event: Record<string, unknown>) => ({ type: 'stream_event', event })

function fold(messages: unknown[]) {
  return messages.reduce(reduce, addUserMessage(initialState, 'hi'))
}

describe('reduce', () => {
  it('puts the turn usage of a result on its last reply, and keeps a reloaded request once', () => {
    const usage = (input: number, output: number, read = 0) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: 0 })
    const asst = (id: string, uuid: string, u: Record<string, number>) => ({
      type: 'assistant',
      uuid,
      message: { id, role: 'assistant', content: [{ type: 'text', text: uuid }], usage: u },
    })
    // A transcript writes each content block of a request as its own entry with the same usage.
    let state = fold([asst('m1', 'e1', usage(100, 1)), asst('m1', 'e2', usage(100, 40, 900)), asst('m2', 'e3', usage(50, 10))])
    const replies = state.items.filter(i => i.kind === 'assistant')
    expect(replies.map(i => i.usage)).toEqual([
      { input: 100, output: 40, cacheRead: 900, cacheWrite: 0 },
      { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 },
    ])
    state = reduce(state, { type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: usage(150, 60, 900) })
    expect(state.items.at(-1)).toMatchObject({ id: 'm2', turnUsage: { input: 150, output: 60, cacheRead: 900, cacheWrite: 0 } })
    // A turn with no reply (a local command) leaves the earlier turn's count alone.
    state = reduce(addUserMessage(state, '/cost'), { type: 'result', subtype: 'success', is_error: false, result: '', usage: usage(1, 1) })
    expect(state.items.filter(i => i.kind === 'assistant').map(i => i.turnUsage?.input)).toEqual([undefined, 150])
  })

  it('queues a message sent mid-turn and moves it in when the engine echoes it', () => {
    const asst = (id: string, text: string) => ({
      type: 'assistant',
      message: { id, role: 'assistant', content: [{ type: 'text', text }] },
    })
    let state = addUserMessage(initialState, 'first', [], 'u1')
    state = reduce(state, asst('m1', 'working'))
    state = queueUserMessage(state, 'also check B', 'u2')
    expect(state.queued.map(q => q.text)).toEqual(['also check B'])
    expect(state.items.map(i => i.kind)).toEqual(['user', 'assistant'])
    // Fed in between tool calls: a queued_command replay with the same uuid.
    state = reduce(state, { type: 'user', isReplay: true, uuid: 'u2', message: { role: 'user', content: 'also check B' } })
    expect(state.queued).toEqual([])
    expect(state.items.map(i => (i.kind === 'user' ? i.text : i.kind))).toEqual(['first', 'assistant', 'also check B'])
    expect(state.busy).toBe(true)
  })

  it('does not repeat a reply the transcript already gave when a reopened page gets it again', () => {
    // Written while no tab was attached: on disk (the loaded history) and in the lines held for the next tab.
    const thinking = { type: 'assistant', uuid: 'a1', message: { id: 'm1', role: 'assistant', content: [{ type: 'thinking', thinking: '' }] } }
    const text = { type: 'assistant', uuid: 'a2', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'PARIS' }] } }
    let state = fold([thinking, text])
    state = [thinking, text].reduce(reduce, state)
    const reply = state.items.at(-1)
    expect(reply?.kind === 'assistant' && reply.blocks.map(b => b.kind)).toEqual(['thinking', 'text'])
  })

  it('shows a channel message as who sent it and from where, not as the raw tag', () => {
    let state = addUserMessage(initialState, 'hi', [], 'u1')
    state = reduce(state, {
      type: 'user',
      isReplay: true,
      uuid: 'c1',
      message: { role: 'user', content: '<channel source="plugin:fakechat:fakechat" chat_id="1" user="a &amp; b">\n<b>hi</b> & "you"\n</channel>' },
    })
    expect(state.items.at(-1)).toEqual({ kind: 'channel', id: 'c1', source: 'fakechat', user: 'a & b', text: '<b>hi</b> & "you"' })
    // The engine escapes a closing tag inside the text (`<\\/channel>`); the page shows what was sent.
    state = reduce(state, {
      type: 'user',
      isReplay: true,
      uuid: 'c2',
      message: { role: 'user', content: '<channel source="plugin:fakechat:fakechat">\nsee <\\/channel> and ＜\\/ Channel>\n</channel>' },
    })
    expect(state.items.at(-1)).toMatchObject({ kind: 'channel', text: 'see </channel> and ＜/ Channel>' })
    // A prompt that only mentions the tag is the person's own message.
    state = reduce(state, { type: 'user', isReplay: true, uuid: 'u2', message: { role: 'user', content: 'what does <channel source="x"> mean?' } })
    expect(state.items.at(-1)).toMatchObject({ kind: 'user', text: 'what does <channel source="x"> mean?' })
  })

  it('takes back the messages still queued on the server after a reload, once', () => {
    const waiting = (uuid: string, text: string) => ({
      type: 'user',
      uuid,
      isQueued: true,
      message: { role: 'user', content: [{ type: 'text', text }] },
    })
    let state = [waiting('u2', 'B'), waiting('u3', 'C'), waiting('u2', 'B')].reduce(reduce, initialState)
    expect(state.queued.map(q => [q.id, q.text])).toEqual([['u2', 'B'], ['u3', 'C']])
    expect(state.items).toEqual([])
    // The engine runs both as one prompt: the first echo is one message, the second holds both.
    const echo = (uuid: string, text: string) => ({ type: 'user', uuid, isReplay: true, message: { role: 'user', content: text } })
    state = [echo('u2', 'B'), echo('u3', 'B\nC')].reduce(reduce, state)
    expect(state.queued).toEqual([])
    expect(state.items.map(i => i.kind === 'user' && i.text)).toEqual(['B', 'C'])
    // One already shown is not queued again.
    expect(reduce(state, waiting('u3', 'C')).queued).toEqual([])
  })

  it('shows the teammate messages of a prompt once when the server sends it again after a reload', () => {
    const delivered = {
      type: 'user',
      isReplay: true,
      uuid: 't1',
      message: {
        role: 'user',
        content: '<teammate-message teammate_id="alice">\none\n</teammate-message>\n<teammate-message teammate_id="bob">\ntwo\n</teammate-message>',
      },
    }
    const state = [delivered, delivered].reduce(reduce, initialState)
    expect(state.items.map(i => i.id)).toEqual(['t1-0', 't1-1'])
  })

  it('runs a queued message the turn did not take as the next turn', () => {
    let state = addUserMessage(initialState, 'first', [], 'u1')
    state = queueUserMessage(state, 'later', 'u2')
    state = reduce(state, { type: 'result', subtype: 'success', is_error: false, result: 'ok' })
    expect(state.busy).toBe(true)
    expect(state.queued).toEqual([])
    expect(state.items.at(-1)).toMatchObject({ kind: 'user', id: 'u2', text: 'later' })
    // The next turn streams its reply before the engine echoes the prompt.
    state = reduce(state, { type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'answer' }] } })
    state = reduce(state, { type: 'user', isReplay: true, uuid: 'u2', message: { role: 'user', content: 'later' } })
    expect(state.items.map(i => i.kind)).toEqual(['user', 'user', 'assistant'])
  })

  it('streams text deltas into one assistant message and ends the turn on result', () => {
    const state = fold([
      { type: 'system', subtype: 'init', model: 'claude-opus-5-5', cwd: '/w' },
      ev({ type: 'message_start', message: { id: 'm1', model: 'claude-opus-5-5' } }),
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } }),
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }),
      {
        type: 'assistant',
        message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Hello' }] },
      },
      { type: 'result', subtype: 'success', is_error: false, result: 'Hello' },
    ])
    expect(state.busy).toBe(false)
    expect(state.cwd).toBe('/w')
    expect(state.items).toEqual([
      { kind: 'user', id: 'user-0', text: 'hi' },
      {
        kind: 'assistant',
        id: 'm1',
        model: 'claude-opus-5-5',
        streamed: true,
        blocks: [{ kind: 'text', text: 'Hello' }],
      },
    ])
  })

  it('keeps tool input and attaches the tool result', () => {
    const state = fold([
      ev({ type: 'message_start', message: { id: 'm1' } }),
      ev({
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 't1', name: 'Bash', input: {} },
      }),
      ev({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"command":' },
      }),
      ev({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '"ls"}' },
      }),
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'a.txt' }] }],
        },
      },
    ])
    expect(state.items[1]).toMatchObject({
      blocks: [{ kind: 'tool', id: 't1', name: 'Bash', input: '{"command":"ls"}', result: 'a.txt', isError: false }],
    })
  })

  it('shows a failed tool call\'s error without the <tool_use_error> wrapper, like the TUI', () => {
    const state = fold([
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'TodoWrite', input: {} }] } },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: '<tool_use_error>Error: No such tool available: TodoWrite</tool_use_error>' }],
        },
      },
    ])
    expect(state.items.at(-1)).toMatchObject({
      blocks: [{ kind: 'tool', id: 't1', result: 'Error: No such tool available: TodoWrite', isError: true }],
    })
  })

  it('builds messages without partial events and ignores subagent traffic', () => {
    const state = fold([
      {
        type: 'assistant',
        parent_tool_use_id: 'agent-1',
        message: { id: 'sub', content: [{ type: 'text', text: 'inner' }] },
      },
      {
        type: 'assistant',
        message: {
          id: 'm2',
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'done' },
          ],
        },
      },
      { type: 'unknown_future_type' },
    ])
    expect(state.items).toHaveLength(2)
    expect(state.items[1]).toMatchObject({
      id: 'm2',
      streamed: false,
      blocks: [
        { kind: 'thinking', text: 'hmm' },
        { kind: 'text', text: 'done' },
      ],
    })
  })

  it('takes a reloaded thinking time from thinking_ms', () => {
    const state = fold([
      { type: 'assistant', thinking_ms: 4200, message: { id: 'm3', content: [{ type: 'thinking', thinking: 'hmm' }] } },
    ])
    expect(state.items.find(i => i.kind === 'assistant')).toMatchObject({ blocks: [{ kind: 'thinking', text: 'hmm', ms: 4200 }] })
  })

  it('shows a failed result as an error', () => {
    const state = fold([
      { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom'] },
    ])
    expect(state.busy).toBe(false)
    expect(state.items.at(-1)).toMatchObject({ kind: 'error', text: 'boom' })
  })

  it('shows a synthetic API error once, as an error without a model', () => {
    const text = 'API Error: 500 {"type":"error"}'
    const state = fold([
      {
        type: 'assistant',
        error: 'unknown',
        message: { id: 'e1', model: '<synthetic>', content: [{ type: 'text', text }] },
      },
      { type: 'result', subtype: 'success', is_error: true, result: text },
    ])
    expect(state.items.slice(1)).toEqual([{ kind: 'error', id: 'e1', text }])
    expect(state.busy).toBe(false)
  })

  it('treats a transcript API error message as an error too', () => {
    const state = fold([
      {
        type: 'assistant',
        isApiErrorMessage: true,
        message: { id: 'e2', model: '<synthetic>', content: [{ type: 'text', text: 'Prompt is too long' }] },
      },
    ])
    expect(state.items.at(-1)).toEqual({ kind: 'error', id: 'e2', text: 'Prompt is too long' })
  })

  it('shows local command output as a system line, not as the user', () => {
    const state = fold([
      {
        type: 'user',
        isReplay: true,
        uuid: 'u1',
        message: { role: 'user', content: '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>sonnet</command-args>' },
      },
      {
        type: 'user',
        isReplay: true,
        uuid: 'u2',
        message: { role: 'user', content: '<local-command-stdout>Set model to Sonnet 5.5</local-command-stdout>' },
      },
      {
        type: 'user',
        isReplay: true,
        uuid: 'u3',
        message: { role: 'user', content: '<local-command-stderr>Unknown model</local-command-stderr>' },
      },
      {
        type: 'assistant',
        uuid: 'u4',
        message: { id: 'a4', model: '<synthetic>', content: [{ type: 'text', text: 'Total cost: $0.00' }] },
      },
    ])
    expect(state.items.slice(1)).toEqual([
      { kind: 'user', id: 'u1', text: '/model sonnet' },
      // Named by the command typed just before it, as Mods' CommandOutput sees it.
      { kind: 'local', id: 'u2', text: 'Set model to Sonnet 5.5', command: 'model', args: 'sonnet' },
      { kind: 'local', id: 'u3', text: 'Unknown model', isError: true },
      { kind: 'local', id: 'a4', text: 'Total cost: $0.00' },
    ])
  })

  it('records the session environment from init, initialize and get_settings', () => {
    const state = fold([
      {
        type: 'system',
        subtype: 'init',
        claude_code_version: '2.1.296',
        mcp_servers: [{ name: 'zotero', status: 'connected' }, { name: 'x', status: 'failed' }],
        skills: ['pdf', 'docx'],
        plugins: [{ name: 'p1', path: '/p1' }],
        apiKeySource: 'ANTHROPIC_API_KEY',
      },
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'web-init-1',
          response: {
            models: [{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'Most capable', supportsEffort: true, supportedEffortLevels: ['low', 'high'] }],
            account: { email: 'a@b.c', subscriptionType: 'max' },
          },
        },
      },
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'web-settings-2',
          response: {
            effective: { uiName: 'Claw', hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'say hi' }] }] } },
            applied: { model: 'claude-opus-5-5', effort: 'high' },
          },
        },
      },
    ])
    expect(state.models[0]).toEqual({
      value: 'opus',
      displayName: 'Opus 5.5',
      resolvedModel: 'claude-opus-5-5',
      description: 'Most capable',
      effortLevels: ['low', 'high'],
    })
    expect(state.effort).toBe('high')
    expect(state.env).toEqual({
      version: '2.1.296',
      mcpServers: [{ name: 'zotero', status: 'connected' }, { name: 'x', status: 'failed' }],
      skills: ['pdf', 'docx'],
      plugins: [{ name: 'p1', path: '/p1' }],
      apiKeySource: 'ANTHROPIC_API_KEY',
      account: { email: 'a@b.c', subscriptionType: 'max' },
      uiName: 'Claw',
      hooks: [{ event: 'Stop', matcher: '', command: 'say hi' }],
      planMode: false,
      promptSuggestions: true,
    })
  })

  it('takes the model from the settings answer over the replayed init', () => {
    // A page that reattaches gets the session's first init again; the model picked since is in `applied`.
    const state = fold([
      { type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5-5', cwd: '/w' },
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'web-settings-1',
          response: { effective: {}, applied: { model: 'claude-haiku-5-5', effort: 'high' } },
        },
      },
    ])
    expect(state.model).toBe('claude-haiku-5-5')
    expect(state.env.planMode).toBe(false)
    const allowed = reduce(state, {
      type: 'control_response',
      response: { subtype: 'success', request_id: 'web-settings-2', response: { effective: { planModeAvailable: true }, applied: {} } },
    })
    expect(allowed.env.planMode).toBe(true)
  })

  it('is busy when told mid-turn that the turn is running, and rebuilds the replayed reply over the transcript copy', () => {
    const transcript = fold([{ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'one ' }] } }])
    const ev = (event: Record<string, unknown>) => ({ type: 'stream_event', event })
    const state = [
      { type: 'system', subtype: 'session_state_changed', state: 'running' },
      ev({ type: 'message_start', message: { id: 'm1' } }),
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'one ' } }),
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'two' } }),
    ].reduce(reduce, transcript)
    expect(state.busy).toBe(true)
    expect(state.items.filter(i => i.kind === 'assistant')).toHaveLength(1)
    expect(JSON.stringify(state.items)).toContain('one two')
    expect(JSON.stringify(state.items)).not.toContain('one one')
    // idle does not end a turn by itself: its result does.
    expect(reduce(state, { type: 'system', subtype: 'session_state_changed', state: 'idle' }).busy).toBe(true)
  })

  it('shows no effort once the settings answer says the session sends none', () => {
    // A ChatGPT model with no configured level: the page must not keep showing the effort picked earlier.
    const state = fold([
      { type: 'control_response', response: { subtype: 'success', request_id: 'web-settings-1', response: { effective: {}, applied: { model: 'gpt-5.6-terra', effort: 'high' } } } },
      { type: 'control_response', response: { subtype: 'success', request_id: 'web-settings-2', response: { effective: {}, applied: { model: 'gpt-5.6-sol', effort: null } } } },
    ])
    expect(state.model).toBe('gpt-5.6-sol')
    expect(state.effort).toBeUndefined()
    // An answer without `applied.effort` keeps what is shown.
    const kept = reduce(fold([{ type: 'control_response', response: { subtype: 'success', request_id: 'web-settings-1', response: { effective: {}, applied: { effort: 'low' } } } }]), {
      type: 'control_response',
      response: { subtype: 'success', request_id: 'web-settings-2', response: { effective: {}, applied: {} } },
    })
    expect(kept.effort).toBe('low')
  })

  it('keeps the enabled ChatGPT apps from the codex_apps answer', () => {
    const state = fold([
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'web-apps-1',
          response: {
            eligible: true,
            apps: [
              { connectorId: 'c1', name: 'Gmail', mentionName: 'gmail', tools: 3, enabled: true },
              { connectorId: 'c2', name: 'Slack', mentionName: 'slack', tools: 2, enabled: false },
            ],
          },
        },
      },
    ])
    expect(state.env.codexApps).toEqual([{ mention: 'gmail', name: 'Gmail', description: undefined }])
  })

  it('queues permission requests and answers them in the control format', () => {
    const state = fold([
      {
        type: 'control_request',
        request_id: 'r1',
        request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } },
      },
    ])
    expect(state.approvals).toEqual([
      { requestId: 'r1', toolName: 'Bash', input: { command: 'ls' }, suggestions: [] },
    ])
    expect(permissionResponse(state.approvals[0]!, 'allow')).toEqual({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'r1',
        response: { behavior: 'allow', updatedInput: { command: 'ls' } },
      },
    })
    // Like the TUI's "No" without feedback: the turn stops so the user can say what to do instead.
    expect(permissionResponse(state.approvals[0]!, 'deny')).toMatchObject({
      response: { response: { behavior: 'deny', interrupt: true } },
    })
    // A worker's request stops only that tool, as the TUI does for subagents.
    expect(
      permissionResponse({ ...state.approvals[0]!, agentId: 'a1' }, 'deny').response,
    ).not.toHaveProperty('response.interrupt')
  })

  it('keeps a background worker\'s request when the turn that started it ends', () => {
    const ask = (id: string, agent?: string) => ({
      type: 'control_request',
      request_id: id,
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, ...(agent && { agent_id: agent }) },
    })
    const state = fold([ask('r1'), ask('r2', 'a1'), { type: 'result', subtype: 'success', is_error: false }])
    expect(state.approvals.map(a => [a.requestId, a.agentId])).toEqual([['r2', 'a1']])
  })

  it('takes a withdrawn request\'s dialog down', () => {
    const ask = (id: string) => ({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } })
    const state = fold([ask('r1'), ask('r2'), { type: 'control_cancel_request', request_id: 'r1' }])
    expect(state.approvals.map(a => a.requestId)).toEqual(['r2'])
  })

  it('sends the offered rules with "always allow"', () => {
    const rule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls:*' }], behavior: 'allow', destination: 'localSettings' }
    const state = fold([
      {
        type: 'control_request',
        request_id: 'r2',
        request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, permission_suggestions: [rule] },
      },
    ])
    expect(permissionResponse(state.approvals[0]!, 'always')).toMatchObject({
      response: { response: { behavior: 'allow', updatedPermissions: [rule] } },
    })
  })

  it('names where "always allow" is kept and what it adds, and leaves out a command\'s mode switch', () => {
    const ask = (tool: string, suggestions: unknown[]) =>
      fold([{ type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: tool, input: {}, permission_suggestions: suggestions } }]).approvals[0]!
    const rule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'localSettings' }
    const dirs = { type: 'addDirectories', directories: ['/w/ws'], destination: 'localSettings' }
    const edits = { type: 'setMode', mode: 'acceptEdits', destination: 'session' }
    // Kept in the project's .claude/settings.local.json, not only this session.
    expect(approvalScope(ask('Bash', [rule]))).toBe('project')
    expect(approvalScope(ask('Bash', [{ ...rule, destination: 'userSettings' }]))).toBe('user')
    expect(approvalScope(ask('Write', [edits]))).toBe('session')
    // As the TUI, a shell command's option applies its rules and folders, never a mode switch.
    const bash = ask('Bash', [dirs, edits])
    expect(approvalRules(bash)).toEqual({ rules: [], directories: ['/w/ws'] })
    expect(permissionResponse(bash, 'always')).toMatchObject({ response: { response: { updatedPermissions: [dirs] } } })
    expect(approvalUpdates(ask('Bash', [edits]))).toEqual([])
    // A file edit's option is the mode switch.
    expect(approvalRules(ask('Write', [edits]))).toEqual({ rules: [], directories: [], mode: 'acceptEdits' })
    expect(answerApproval(fold([]), { ...ask('Bash', [rule]), toolUseId: 't1' }, 'always').decisions.t1).toEqual({
      toolName: 'Bash',
      choice: 'always',
      rules: 'Bash(npm test *)',
      scope: 'project',
    })
  })

  it('forwards updatedInput answers, annotations, decline message, and decision summary for AskUserQuestion', () => {
    const input = {
      questions: [
        { question: 'Which DB?', header: 'DB', options: [{ label: 'Postgres', description: '' }, { label: 'Redis', description: '' }], multiSelect: false },
      ],
    }
    const approval = fold([
      {
        type: 'control_request',
        request_id: 'rq1',
        request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input, tool_use_id: 'tuq1' },
      },
    ]).approvals[0]!

    const updatedInput = {
      ...input,
      answers: { 'Which DB?': 'Custom SQLite WAL' },
      annotations: { 'Which DB?': { notes: 'local first' } },
    }
    expect(permissionResponse(approval, 'allow', { updatedInput, summary: 'Custom SQLite WAL' })).toEqual({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'rq1',
        response: { behavior: 'allow', updatedInput },
      },
    })
    expect(
      permissionResponse(approval, 'deny', { message: 'The user declined to answer the questions.' }),
    ).toEqual({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'rq1',
        response: {
          behavior: 'deny',
          message: 'The user declined to answer the questions.',
          interrupt: true,
        },
      },
    })
    expect(answerApproval(fold([]), approval, 'allow', 'Custom SQLite WAL').decisions.tuq1).toEqual({
      toolName: 'AskUserQuestion',
      choice: 'allow',
      summary: 'Custom SQLite WAL',
    })
  })

  it('records models, context usage, mode changes and cost', () => {
    const state = fold([
      { type: 'system', subtype: 'init', model: 'claude-opus-5-5', permissionMode: 'default' },
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'web-init-1',
          response: { models: [{ value: 'default', displayName: 'Default' }, { value: 'sonnet', displayName: 'Sonnet' }] },
        },
      },
      { type: 'control_response', response: { subtype: 'success', request_id: 'web-mode-2', response: { mode: 'plan' } } },
      { type: 'control_response', response: { subtype: 'error', request_id: 'web-model-3', error: 'bad model' } },
      { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.25 },
      { type: 'control_response', response: { subtype: 'success', request_id: 'web-context-4', response: { percentUsed: 12.5 } } },
    ])
    expect(state.models).toEqual([
      { value: 'default', displayName: 'Default' },
      { value: 'sonnet', displayName: 'Sonnet' },
    ])
    expect(state.permissionMode).toBe('plan')
    expect(state.notice).toBe('bad model')
    expect(state.costUsd).toBe(0.25)
    expect(state.contextPercent).toBe(12.5)
  })

  it('records slash commands from initialize and terminal-only ones from init', () => {
    const state = fold([
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'web-init-1',
          response: {
            commands: [
              { name: 'usage', description: 'Show usage', argumentHint: '', aliases: ['cost'] },
              { name: 'color', description: 'Set the prompt bar color', argumentHint: '[red|blue]' },
              { description: 'no name' },
            ],
          },
        },
      },
      { type: 'system', subtype: 'init', terminal_slash_commands: ['color'] },
    ])
    expect(state.commands).toEqual([
      { name: 'usage', description: 'Show usage', argumentHint: '', aliases: ['cost'] },
      { name: 'color', description: 'Set the prompt bar color', argumentHint: '[red|blue]' },
    ])
    expect(state.terminalCommands).toEqual(['color'])
  })

  it('replaces the slash commands with those a plugins reload answers (#974)', () => {
    const ok = (request_id: string, response: Record<string, unknown>) => ({
      type: 'control_response',
      response: { subtype: 'success', request_id, response },
    })
    const state = fold([
      ok('web-init-1', { commands: [{ name: 'r5pane', description: 'Open', argumentHint: '' }] }),
      ok('web-ext-2', { servers: [] }),
      ok('web-ext-3', {
        commands: [{ name: 'latecmd', description: 'Late mod command', argumentHint: '' }],
        agents: [],
        plugins: [{ name: 'r5late', path: '/p' }],
      }),
    ])
    expect(state.commands).toEqual([{ name: 'latecmd', description: 'Late mod command', argumentHint: '' }])
  })

  it('answers control requests the page does not handle with an error', () => {
    expect(
      unsupportedControlResponse({
        type: 'control_request',
        request_id: 'e1',
        request: { subtype: 'elicitation' },
      }),
    ).toMatchObject({ response: { subtype: 'error', request_id: 'e1' } })
    expect(
      unsupportedControlResponse({
        type: 'control_request',
        request_id: 'r1',
        request: { subtype: 'can_use_tool' },
      }),
    ).toBeUndefined()
    // Mods' questions about the prompt box are the page's to answer.
    expect(
      unsupportedControlResponse({
        type: 'control_request',
        request_id: 'm1',
        request: { subtype: 'ui_prompt_fill', text: 'x', mode: 'replace' },
      }),
    ).toBeUndefined()
  })
})

describe('conversation extras', () => {
  it('measures how long the model thought while it streamed', () => {
    const state = fold([
      ev({ type: 'message_start', message: { id: 'm1' } }),
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    ])
    const block = (state.items[1] as { blocks: { startedAt?: number }[] }).blocks[0]!
    block.startedAt = Date.now() - 6_200
    const done = reduce(state, ev({ type: 'content_block_stop', index: 0 }))
    const ms = (done.items[1] as { blocks: { ms?: number }[] }).blocks[0]!.ms!
    expect(Math.round(ms / 1000)).toBe(6)
  })

  it('keeps the patch of a file edit result on its tool block', () => {
    const state = fold([
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/w/a' } }] } },
      {
        type: 'user',
        tool_use_result: { type: 'update', originalFile: 'big', structuredPatch: [{ oldStart: 1, lines: [] }] },
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
      },
    ])
    expect((state.items[1] as { blocks: unknown[] }).blocks[0]).toMatchObject({
      result: 'ok',
      meta: { type: 'update', structuredPatch: [{ oldStart: 1, lines: [] }] },
    })
    expect(JSON.stringify(state)).not.toContain('big')
  })

  it('keeps each file patch of an apply_patch result, and a deleted file\'s old text', () => {
    const hunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }
    const state = fold([
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'apply_patch', input: { input: '*** Begin Patch' } }] } },
      {
        type: 'user',
        tool_use_result: {
          files: [
            { type: 'update', filePath: 'a.txt', originalFile: 'big', structuredPatch: [hunk] },
            { type: 'delete', filePath: 'b.txt', originalFile: 'gone\n', structuredPatch: [] },
          ],
        },
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Success.' }] },
      },
    ])
    expect((state.items[1] as { blocks: unknown[] }).blocks[0]).toMatchObject({
      meta: { files: [{ type: 'update', filePath: 'a.txt', structuredPatch: [hunk] }, { type: 'delete', filePath: 'b.txt', originalFile: 'gone\n' }] },
    })
    expect(JSON.stringify(state)).not.toContain('big')
  })

  it('keeps an MCP tool result for the MCP App that renders it', () => {
    const state = fold([
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'mcp__srv__show', input: {} }] } },
      {
        type: 'user',
        tool_use_result: { content: [{ type: 'text', text: '42' }], structuredContent: { value: 42 }, _meta: { k: 1 } },
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '42' }] },
      },
    ])
    expect((state.items[1] as { blocks: unknown[] }).blocks[0]).toMatchObject({
      result: '42',
      mcp: { content: [{ type: 'text', text: '42' }], structuredContent: { value: 42 }, _meta: { k: 1 } },
    })
  })

  it('marks a compaction and puts its summary under it instead of a bubble', () => {
    const state = fold([
      { type: 'system', subtype: 'compact_boundary', uuid: 'c1', timestamp: '2026-11-02T10:42:00Z', compact_metadata: { trigger: 'auto', pre_tokens: 186000, post_tokens: 12000 } },
      { type: 'user', isReplay: true, uuid: 's1', message: { content: 'This session is being continued from a previous conversation. Done: X.' } },
    ])
    expect(state.items.slice(1)).toEqual([
      {
        kind: 'compact',
        id: 'c1',
        trigger: 'auto',
        preTokens: 186000,
        postTokens: 12000,
        at: Date.parse('2026-11-02T10:42:00Z'),
        summary: 'This session is being continued from a previous conversation. Done: X.',
      },
    ])
  })

  it('lets the compaction mark stand for a typed /compact and its output', () => {
    const sent = addUserMessage(fold([{ type: 'result', subtype: 'success' }]), '/compact', undefined, 'u1')
    const state = [
      { type: 'system', subtype: 'compact_boundary', uuid: 'c1', compact_metadata: { trigger: 'manual', pre_tokens: 12000 } },
      { type: 'assistant', message: { id: 'l1', model: '<synthetic>', content: [{ type: 'text', text: 'Compacted' }] } },
    ].reduce(reduce, sent)
    expect(state.items.slice(1).map(i => i.kind)).toEqual(['compact'])
  })

  it('tracks pending /compact while queued or actively running', () => {
    expect(isCompactPending(initialState)).toBe(false)
    const normalTurn = addUserMessage(initialState, 'hello', undefined, 'u1')
    expect(isCompactPending(normalTurn)).toBe(false)
    const queued = queueUserMessage(normalTurn, '/compact', 'q1')
    expect(isCompactPending(queued)).toBe(true)
    const afterTurn = reduce(queued, { type: 'result', subtype: 'success' })
    expect(isCompactPending(afterTurn)).toBe(true)
    const compacted = [
      { type: 'system', subtype: 'compact_boundary', uuid: 'c1', compact_metadata: { trigger: 'manual' } },
      { type: 'result', subtype: 'success' },
    ].reduce(reduce, afterTurn)
    expect(isCompactPending(compacted)).toBe(false)
  })

  it('lets the mark stand for the /compact a reloaded transcript has after it', () => {
    const state = fold([
      { type: 'user', uuid: 'q', isReplay: true, message: { role: 'user', content: 'question' } },
      { type: 'system', subtype: 'compact_boundary', uuid: 'c1', compact_metadata: { trigger: 'manual' } },
      { type: 'user', uuid: 's', isReplay: true, isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation. S' } },
      { type: 'user', uuid: 'cmd', isReplay: true, message: { role: 'user', content: '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>' } },
      { type: 'user', uuid: 'out', isReplay: true, message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' } },
      { type: 'user', uuid: 'next', isReplay: true, message: { role: 'user', content: 'after' } },
    ])
    expect(state.items.map(i => i.kind)).toEqual(['user', 'user', 'compact', 'user'])
    expect(state.items.at(-1)).toMatchObject({ id: 'next', text: 'after' })
  })

  it('turns the answer to /recap into a ※ line', () => {
    const sent = startRecap(fold([{ type: 'result', subtype: 'success' }]), 18)
    expect(sent.busy).toBe(true)
    const auto = reduce(sent, { type: 'assistant', message: { id: 'r1', model: '<synthetic>', content: [{ type: 'text', text: 'Reviewing a paper.' }] } })
    expect(auto.items.at(-1)).toEqual({ kind: 'recap', id: 'r1', text: 'Reviewing a paper.', away: 18 })
    expect(auto.recapPending).toBeUndefined()
    // Typed by hand (or replayed from the transcript): the `/recap` bubble goes.
    const typed = [
      { type: 'user', isReplay: true, uuid: 'u2', message: { content: '<command-name>/recap</command-name>' } },
      { type: 'user', isReplay: true, uuid: 'u3', message: { content: '<local-command-stdout>Reviewing.</local-command-stdout>' } },
    ].reduce(reduce, initialState)
    expect(typed.items).toEqual([{ kind: 'recap', id: 'u3', text: 'Reviewing.' }])
    // Other local output stays a ⎿ line.
    const other = reduce(initialState, { type: 'assistant', message: { id: 'l1', model: '<synthetic>', content: [{ type: 'text', text: 'Set model' }] } })
    expect(other.items).toEqual([{ kind: 'local', id: 'l1', text: 'Set model' }])
  })

  it('follows the goal and adds a divider when it ends', () => {
    const goal = (g: Record<string, unknown>, uuid: string) => ({ type: 'system', subtype: 'goal_state_changed', uuid, goal: { type: 'goal_status', id: 'g', condition: 'tests pass', ...g } })
    let state = fold([goal({ status: 'active', iterations: 0, setAt: 5 }, 'g0')])
    expect(state.goal).toEqual({ condition: 'tests pass', status: 'active', iterations: 0, setAt: 5, checks: [] })
    state = reduce(state, goal({ status: 'active', iterations: 1, reason: 'lint fails' }, 'g1'))
    state = reduce(state, goal({ status: 'active', iterations: 2, reason: 'lint fails' }, 'g2'))
    expect(state.goal).toMatchObject({ iterations: 2, checks: ['lint fails'] })
    state = reduce(state, goal({ status: 'met', iterations: 3, durationMs: 60_000 }, 'g3'))
    expect(state.goal).toBeUndefined()
    expect(state.items.at(-1)).toEqual({ kind: 'goal', id: 'g3', status: 'met', iterations: 3, durationMs: 60_000 })
  })

  it('follows a goal set or cleared from this page, which -p does not stream', () => {
    const set = addUserMessage(initialState, '/goal tests pass', undefined, 'u1')
    expect(set.goal).toMatchObject({ condition: 'tests pass', status: 'active', iterations: 0, checks: [] })
    const cleared = addUserMessage({ ...set, busy: false }, '/goal clear', undefined, 'u2')
    expect(cleared.goal).toBeUndefined()
    expect(cleared.items.at(-1)).toEqual({ kind: 'goal', id: 'goal-u2', status: 'cleared', iterations: 0 })
    // `/goal` alone only shows the goal.
    expect(addUserMessage(set, '/goal', undefined, 'u3').goal).toBe(set.goal)
  })

  it('follows a permission mode the engine switched to', () => {
    // An "always" answer whose suggestion is setMode acceptEdits, or an approved plan, changes the mode in the engine.
    const state = fold([
      { type: 'system', subtype: 'init', permissionMode: 'default' },
      { type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits' },
    ])
    expect(state.permissionMode).toBe('acceptEdits')
    expect(fold([{ type: 'system', subtype: 'init', permissionMode: 'plan' }, { type: 'system', subtype: 'status', status: 'requesting' }]).permissionMode).toBe('plan')
  })

  it('remembers the answer to an approval by its tool use id', () => {
    const state = fold([
      {
        type: 'control_request',
        request_id: 'r1',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          tool_use_id: 't9',
          input: { command: 'npm test' },
          permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }] }],
        },
      },
    ])
    expect(state.approvals[0]?.toolUseId).toBe('t9')
    const always = answerApproval(state, state.approvals[0]!, 'always')
    expect(always.approvals).toEqual([])
    expect(always.decisions).toEqual({ t9: { toolName: 'Bash', choice: 'always', rules: 'Bash(npm test:*)', scope: 'session' } })
    expect(answerApproval(state, state.approvals[0]!, 'deny').decisions.t9).toEqual({ toolName: 'Bash', choice: 'deny' })
  })

  it('groups get_context_usage into the meter rows', () => {
    const state = fold([
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'web-context-1',
          response: {
            totalTokens: 76000,
            maxTokens: 200000,
            percentage: 38,
            isAutoCompactEnabled: true,
            autoCompactThreshold: 187000,
            categories: [
              { id: 'system_prompt', name: 'System prompt', tokens: 9000 },
              { id: 'memory_files', name: 'Memory files', tokens: 3000 },
              { id: 'system_tools', name: 'System tools', tokens: 12000 },
              { id: 'mcp_tools', name: 'MCP tools', tokens: 4000 },
              { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 999, isDeferred: true },
              { id: 'messages', name: 'Messages', tokens: 48000 },
              { id: 'free_space', name: 'Free space', tokens: 111000 },
            ],
          },
        },
      },
    ])
    expect(state.contextPercent).toBe(38)
    expect(state.context).toEqual({
      total: 76000,
      max: 200000,
      percent: 38,
      system: 12000,
      tools: 16000,
      messages: 48000,
      autoCompact: true,
      threshold: 187000,
    })
    expect(state.contextDetail?.categories.find(c => c.id === 'mcp_tools')?.tokens).toBe(4000)
    expect(state.contextDetail?.hasDetails).toBe(false)
    const detailed = reduce(state, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'web-context-2',
        response: {
          totalTokens: 76000,
          maxTokens: 200000,
          percentage: 38,
          isAutoCompactEnabled: true,
          systemPromptSections: [{ name: 'Base', tokens: 9000 }],
          systemTools: [{ name: 'Bash', tokens: 1200 }],
        },
      },
    })
    expect(detailed.contextDetail?.hasDetails).toBe(true)
  })

  it('keeps the latest rate limit per window', () => {
    const state = fold([
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.42, resetsAt: 1_800_000_000 } },
    ])
    expect(state.rateLimits.five_hour).toEqual({ type: 'five_hour', utilization: 0.42, resetsAt: 1_800_000_000 })
  })

  it('reads the todo list of the latest TodoWrite call', () => {
    const todo = (id: string, todos: unknown) => ({ kind: 'tool' as const, id, name: 'TodoWrite', input: JSON.stringify({ todos }) })
    const items: Item[] = [
      { kind: 'assistant', id: 'a1', streamed: false, blocks: [todo('t1', [{ content: 'old', status: 'pending' }])] },
      {
        kind: 'assistant',
        id: 'a2',
        streamed: false,
        blocks: [
          todo('t2', [
            { content: 'Read', status: 'completed', activeForm: 'Reading' },
            { content: 'Write', status: 'in_progress', activeForm: 'Writing' },
          ]),
          { kind: 'tool', id: 't3', name: 'TodoWrite', input: '{"todos": [' },
        ],
      },
    ]
    expect(currentTodos(items)).toEqual([
      { content: 'Read', status: 'completed', activeForm: 'Reading' },
      { content: 'Write', status: 'in_progress', activeForm: 'Writing' },
    ])
    expect(currentTodos([])).toEqual([])
  })

  it('builds the todo list from TaskCreate and TaskUpdate calls', () => {
    const tool = (id: string, name: string, input: unknown, result?: string, isError?: boolean) => ({
      kind: 'tool' as const,
      id,
      name,
      input: JSON.stringify(input),
      ...(result !== undefined && { result }),
      ...(isError && { isError }),
    })
    const items: Item[] = [
      {
        kind: 'assistant',
        id: 'a1',
        streamed: false,
        blocks: [
          tool('t1', 'TaskCreate', { subject: 'Read', activeForm: 'Reading' }, 'Task #1 created successfully: Read'),
          tool('t2', 'TaskCreate', { subject: 'Write' }, 'Task #2 created successfully: Write'),
          tool('t3', 'TaskCreate', { subject: 'Ship' }, 'Task #3 created successfully: Ship'),
          tool('t4', 'TaskUpdate', { taskId: '1', status: 'completed' }, 'ok'),
          tool('t5', 'TaskUpdate', { taskId: '2', status: 'in_progress', activeForm: 'Writing' }, 'ok'),
          tool('t6', 'TaskUpdate', { taskId: '3', status: 'deleted' }, 'ok'),
          tool('t7', 'TaskUpdate', { taskId: '2', status: 'completed' }, 'no such task', true),
        ],
      },
    ]
    expect(currentTodos(items)).toEqual([
      { content: 'Read', status: 'completed', activeForm: 'Reading' },
      { content: 'Write', status: 'in_progress', activeForm: 'Writing' },
    ])
  })

  it('reads the shared task list teammates update, in id order', () => {
    expect(
      taskListTodos({
        tasks: [
          { id: '10', subject: 'Ten', status: 'pending' },
          { id: '2', subject: 'bob: owls', status: 'completed', activeForm: 'Sharing' },
          { id: '1', subject: 'alice: octopuses', status: 'completed' },
          'junk',
        ],
      }),
    ).toEqual([
      { content: 'alice: octopuses', status: 'completed' },
      { content: 'bob: owls', status: 'completed', activeForm: 'Sharing' },
      { content: 'Ten', status: 'pending' },
    ])
    expect(taskListTodos({})).toBeUndefined()
    const create: Item = { kind: 'assistant', id: 'a1', streamed: false, blocks: [{ kind: 'tool', id: 't1', name: 'TaskCreate', input: '{}' }] }
    const todo: Item = { kind: 'assistant', id: 'a2', streamed: false, blocks: [{ kind: 'tool', id: 't2', name: 'TodoWrite', input: '{}' }] }
    expect(usesTaskList([todo, create])).toBe(true)
    expect(usesTaskList([todo])).toBe(false)
  })

  it('drops a rewound prompt and what followed, leaving a note', () => {
    const state = fold([{ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'a' }] } }])
    const next = addUserMessage(state, 'again', undefined, 'u2')
    expect(rewindTo(next, 'u2', 'Rewound').items.map(i => i.kind)).toEqual(['user', 'assistant', 'note'])
    expect(rewindTo(next, 'missing', 'x')).toBe(next)
  })

  it('keeps the rewind points the engine lists, and drops the rewound ones', () => {
    const state = fold([
      { type: 'control_response', response: { subtype: 'success', request_id: 'web-rwpoints-1', response: { uuids: ['u1', 'u2', 7] } } },
    ])
    expect(state.rewindPoints).toEqual(['u1', 'u2'])
    const next = addUserMessage(addUserMessage({ ...state, notice: "Couldn't rewind: stale_target" }, 'one', undefined, 'u1'), 'two', undefined, 'u2')
    const rewound = rewindTo(next, 'u2', 'Rewound')
    expect(rewound.rewindPoints).toEqual(['u1'])
    expect(rewound.notice).toBeUndefined()
  })
})

describe('i18n', () => {
  it('picks the language from navigator.languages', () => {
    expect(detectLang(['zh-TW'])).toBe('zh-Hant')
    expect(detectLang(['zh-Hant-HK'])).toBe('zh-Hant')
    expect(detectLang(['zh-HK'])).toBe('zh-Hant')
    expect(detectLang(['zh-CN'])).toBe('zh-Hans')
    expect(detectLang(['zh'])).toBe('zh-Hans')
    expect(detectLang(['fr-FR', 'zh-CN'])).toBe('zh-Hans')
    expect(detectLang(['en-US'])).toBe('en')
    expect(detectLang([])).toBe('en')
  })

  it('keeps the three locale files on the same keys', () => {
    const keys = Object.keys(en).sort()
    expect(Object.keys(zhHans).sort()).toEqual(keys)
    expect(Object.keys(zhHant).sort()).toEqual(keys)
  })

  it('defines each key once per object in every locale file', async () => {
    // JSON.parse keeps the last of two equal keys, so read the raw text.
    const duplicateKeys = (source: string): string[] => {
      const found: string[] = []
      const stack: { keys: Set<string>; isObject: boolean; expectKey: boolean }[] = []
      for (let i = 0; i < source.length; i++) {
        const c = source[i]
        if (c === '"') {
          let j = i + 1
          while (source[j] !== '"') j += source[j] === '\\' ? 2 : 1
          const top = stack.at(-1)
          if (top?.isObject && top.expectKey) {
            const key = JSON.parse(source.slice(i, j + 1)) as string
            if (top.keys.has(key)) found.push(key)
            top.keys.add(key)
            top.expectKey = false
          }
          i = j
        } else if (c === '{' || c === '[') {
          stack.push({ keys: new Set(), isObject: c === '{', expectKey: c === '{' })
        } else if (c === '}' || c === ']') {
          stack.pop()
        } else if (c === ',') {
          const top = stack.at(-1)
          if (top?.isObject) top.expectKey = true
        }
      }
      return found
    }
    expect(duplicateKeys('{"a": 1, "b": {"a": [{"c": 2}, {"c": 3}]}, "a": "x"}')).toEqual(['a'])
    for (const lang of ['en', 'zh-Hans', 'zh-Hant']) {
      const source = await Bun.file(new URL(`./locales/${lang}.json`, import.meta.url)).text()
      expect({ lang, duplicates: duplicateKeys(source) }).toEqual({ lang, duplicates: [] })
    }
  })

  it('fills placeholders', () => {
    expect(translate('en', 'wantsToUse', { tool: 'Bash' })).toBe('Claude wants to use Bash')
  })

  it('uses the singular form for a count of one', () => {
    expect(translate('en', 'waitingTasks', { n: '1' })).toBe('· waiting on 1 task')
    expect(translate('en', 'waitingTasks', { n: '2' })).toBe('· waiting on 2 tasks')
    expect(translate('zh-Hans', 'taskCount', { n: '1' })).toBe(translate('zh-Hans', 'taskCount', { n: '2' }).replace('2', '1'))
  })
})

describe('interrupts and session info', () => {
  it('shows hook outcomes, peer messages, scheduled tasks and mod log lines as the TUI does', () => {
    const hook = (rest: Record<string, unknown>) => ({ type: 'system', subtype: 'hook_response', hook_id: 'h', hook_name: 'PreToolUse:Bash', hook_event: 'PreToolUse', output: '', stdout: '', stderr: '', outcome: 'success', ...rest })
    let state = reduce(initialState, hook({ uuid: 'h1', hook_event: 'UserPromptSubmit', hook_name: 'UserPromptSubmit', exit_code: 2, outcome: 'error', stderr: 'no secrets\nmore' }))
    // A PreToolUse block is the tool's error result; the tool card shows it.
    state = reduce(state, hook({ uuid: 'h0', exit_code: 2, outcome: 'error', stderr: 'rm is not allowed' }))
    state = reduce(state, hook({ uuid: 'h2', exit_code: 1, outcome: 'error' }))
    state = reduce(state, hook({ uuid: 'h3', hook_event: 'PostToolUse', hook_name: 'PostToolUse:Bash', stdout: JSON.stringify({ decision: 'block', reason: 'no network' }) }))
    state = reduce(state, hook({ uuid: 'h4', stdout: JSON.stringify({ systemMessage: 'lint ran' }) }))
    // Quiet successes and Stop hooks (the TUI sums those up elsewhere) add nothing.
    state = reduce(state, hook({ uuid: 'h5', exit_code: 0 }))
    state = reduce(state, hook({ uuid: 'h6', hook_event: 'Stop', hook_name: 'Stop', exit_code: 2, outcome: 'error' }))
    state = reduce(state, { type: 'system', subtype: 'scheduled_task_fire', uuid: 'c1' })
    state = reduce(state, { type: 'system', subtype: 'ui_log', plugin: 'agents-md', text: 'loaded 2 files', uuid: 'l1' })
    state = reduce(state, {
      type: 'user',
      isReplay: true,
      isSynthetic: true,
      uuid: 'p1',
      message: { role: 'user', content: '<cross-session-message from="uds:/tmp/a.sock" from-name="reviewer">\nlooks good\n</cross-session-message>' },
    })
    // As a reloaded transcript keeps it, with the line the model reads first.
    state = reduce(state, {
      type: 'user',
      isReplay: true,
      uuid: 'p3',
      message: { role: 'user', content: 'Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/b.sock" from-name="ws" from-mode="prompting">\nmerged\n</cross-session-message>\nThis came from another Claude session.' },
    })
    // A sibling worker's SendMessage, as the receiving worker's transcript has it.
    state = reduce(state, {
      type: 'user',
      isReplay: true,
      uuid: 'p4',
      message: { role: 'user', content: 'Another Claude session sent a message:\n<agent-message from="a16415e97117c9160">\nPONG-FROM-BOB\n</agent-message>\n\nThat "other Claude session" is an agent working inside this same session.' },
    })
    // A cron prompt is meta: not shown as something the user typed.
    state = reduce(state, { type: 'user', isReplay: true, isSynthetic: true, uuid: 'p2', message: { role: 'user', content: 'check the build' } })
    expect(state.items.map(i => (i.kind === 'event' ? [i.key, i.vars.why ?? i.vars.text ?? '', i.tone ?? ''] : [i.kind, i.kind === 'peer' ? `${i.from}:${i.text}` : '']))).toEqual([
      ['hookBlockedWhy', 'no secrets', 'error'],
      ['hookError', '', 'error'],
      ['hookBlockedWhy', 'no network', 'error'],
      ['hookSays', 'lint ran', ''],
      ['cronFired', '', ''],
      ['modLog', 'loaded 2 files', ''],
      ['peer', 'reviewer:looks good'],
      ['peer', 'ws:merged'],
      ['peer', 'a16415e97117c9160:PONG-FROM-BOB'],
    ])
    // A reloaded firing keeps the time it fired, not the time of the reload.
    const at = '2026-11-03T14:05:00.000Z'
    const fired = reduce(initialState, { type: 'system', subtype: 'scheduled_task_fire', uuid: 'c2', timestamp: at }).items[0]
    expect(fired?.kind === 'event' && fired.vars.time).toBe(new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))
    expect(hookBlock('PreToolUse:Bash hook error: [/x/guard.sh]: rm is not allowed\n')).toEqual({ hook: 'PreToolUse:Bash', why: 'rm is not allowed' })
    expect(hookBlock('PreToolUse:Write hook error: Blocked by hook')).toEqual({ hook: 'PreToolUse:Write', why: 'Blocked by hook' })
    expect(hookBlock('Exit code 1')).toBeUndefined()
  })

  it('shows an API retry until the next reply starts', () => {
    const busy = { ...initialState, busy: true }
    const retrying = reduce(busy, { type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 5000, error_status: 529, error: 'overloaded', uuid: 'r1' })
    expect(retrying.retry).toMatchObject({ attempt: 2, max: 10, delayMs: 5000, status: 529 })
    expect(reduce(retrying, { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1', model: 'x' } } }).retry).toBeUndefined()
    expect(reduce(retrying, { type: 'result', subtype: 'success' }).retry).toBeUndefined()
  })

  it('marks a stopped turn as interrupted, not with its internal diagnostic', () => {
    const busy = { ...initialState, busy: true }
    const stopped = reduce(busy, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null'],
    })
    expect(stopped.busy).toBe(false)
    expect(stopped.items).toEqual([{ kind: 'note', id: 'interrupted-0', text: '', key: 'interrupted' }])
    const failed = reduce(busy, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null', 'Boom'],
    })
    expect(failed.items.map(i => (i.kind === 'error' ? i.text : ''))).toEqual(['Boom'])
    // Stopped before the prompt was admitted: no diagnostic, only the abort reason.
    const early = reduce(busy, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      errors: [],
    })
    expect(early.items).toEqual([{ kind: 'note', id: 'interrupted-0', text: '', key: 'interrupted' }])
  })

  it('shows an interrupt in a reloaded transcript as a note, not as something the user typed', () => {
    for (const text of ['[Request interrupted by user]', '[Request interrupted by user for tool use]']) {
      const state = reduce(initialState, { type: 'user', isReplay: true, uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text }] } })
      expect(state.items).toEqual([{ kind: 'note', id: 'u1', text: '', key: 'interrupted' }])
    }
  })

  it('counts installed plugins without the built-in mods', () => {
    const state = reduce(initialState, {
      type: 'system',
      subtype: 'init',
      plugins: [
        { name: 'agents-md', path: '/x', source: 'agents-md@builtin' },
        { name: 'mine', path: '/y', source: 'mine@market' },
      ],
    })
    expect(state.env.plugins?.map(p => p.name)).toEqual(['mine'])
  })
})

describe('mods', () => {
  it('keeps panes, redraw marks, toasts and status entries from the session', () => {
    const sys = (raw: Record<string, unknown>) => ({ type: 'system', session_id: 's', ...raw })
    let state = [
      sys({ subtype: 'ui_panes', panes: [{ id: 'counter', title: 'Counter', plugin: 'webtest', columns: 40 }, { title: 'no id' }], shown_id: 'counter' }),
      sys({ subtype: 'ui_invalidate', event: 'ui.render', instances: [{ surface: 'desktop', component: 'Pane', instance_id: 'counter' }] }),
      sys({ subtype: 'ui_invalidate', event: 'ui.render' }),
      sys({ subtype: 'ui_toast', uuid: 't1', plugin: 'webtest', text: 'count is 1', timeout_ms: 2000 }),
      sys({ subtype: 'ui_status', plugin: 'webtest', text: 'typed hi' }),
    ].reduce(reduce, initialState)
    expect(state.mods.panes).toEqual([{ id: 'counter', title: 'Counter', plugin: 'webtest', columns: 40 }])
    expect(state.mods.shownId).toBe('counter')
    expect(state.mods.seq).toEqual({ 'Pane:counter': 1, '*': 1 })
    expect(state.mods.toasts.map(t => [t.text, t.timeoutMs])).toEqual([['count is 1', 2000]])
    expect(state.mods.status).toEqual({ webtest: 'typed hi' })
    expect(state.items).toEqual([])
    state = reduce(state, sys({ subtype: 'ui_status', plugin: 'webtest', text: null }))
    expect(state.mods.status).toEqual({})
  })
})

describe('mods panes answer', () => {
  it('takes the panes a ui_panes request answers', () => {
    const state = reduce(initialState, {
      type: 'control_response',
      response: { subtype: 'success', request_id: 'web-mods-3', response: { panes: [{ id: 'p', title: 'P', plugin: 'x' }], shown_id: 'p' } },
    })
    expect(state.mods.panes).toEqual([{ id: 'p', title: 'P', plugin: 'x' }])
  })
  it('records focus_requested_id and ui_placed rows in mods state', () => {
    const s1 = reduce(initialState, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'web-mods-4',
        response: { panes: [{ id: 'p', title: 'P', plugin: 'x' }], shown_id: 'p', focus_requested_id: 'p' },
      },
    })
    expect(s1.mods.focusRequestedId).toBe('p')
    const s2 = reduce(s1, {
      type: 'system',
      subtype: 'ui_placed',
      rows: [{ plugin: 'x', id: 'row1', request_id: 'req1', after_uuid: 'u1' }],
    })
    expect(s2.mods.placed).toEqual([{ plugin: 'x', id: 'row1', requestId: 'req1', afterUuid: 'u1' }])
    const s3 = reduce(s2, {
      type: 'system',
      subtype: 'ui_invalidate',
      event: 'ui.render',
      instances: [{ surface: 'desktop', component: 'Placed', instance_id: 'req1' }],
    })
    expect(s3.mods.seq['Placed:req1']).toBe(1)
    expect(MOD_ANSWERS).toContain('ui_prompt_paint')
  })
  it('notes that the session took the page as a Mods client', () => {
    expect(initialState.mods.attached).toBeUndefined()
    const state = reduce(initialState, {
      type: 'control_response',
      response: { subtype: 'success', request_id: 'web-mods-1', response: { surfaces: ['desktop'] } },
    })
    expect(state.mods.attached).toBe(true)
  })
})

describe('isConnectionDrop', () => {
  it('is false for the closes the server sends when a session ends, true for a dropped connection', () => {
    expect(isConnectionDrop(1000)).toBe(false)
    expect(isConnectionDrop(1008)).toBe(false)
    expect(isConnectionDrop(1011)).toBe(false)
    expect(isConnectionDrop(1006)).toBe(true)
    expect(isConnectionDrop(1001)).toBe(true)
  })
})

describe('currentTodos streaming performance (#1776)', () => {
  it('skips JSON.parse on non-todo tool blocks and caches settled TodoWrite blocks across repeated calls', () => {
    const items: Item[] = [
      {
        kind: 'assistant',
        id: 'a1',
        streamed: false,
        blocks: [
          { kind: 'tool', id: 'w1', name: 'Write', input: '{"file_path":"/a.ts","content":"huge"}', result: 'ok' },
          {
            kind: 'tool',
            id: 'td1',
            name: 'TodoWrite',
            input: JSON.stringify({ todos: [{ content: 'Ship fix', status: 'in_progress', activeForm: 'Shipping fix' }] }),
            result: 'updated',
          },
          { kind: 'tool', id: 'b1', name: 'Bash', input: '{"command":"bun test"}', result: 'pass' },
        ],
      },
    ]
    const origParse = JSON.parse
    let parseCalls = 0
    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
      parseCalls += 1
      return origParse(...args)
    }) as typeof JSON.parse
    try {
      expect(currentTodos(items)).toEqual([{ content: 'Ship fix', status: 'in_progress', activeForm: 'Shipping fix' }])
      expect(parseCalls).toBe(1)
      // Subsequent streaming frames reuse the settled WeakMap entry with 0 JSON.parse calls.
      expect(currentTodos(items)).toEqual([{ content: 'Ship fix', status: 'in_progress', activeForm: 'Shipping fix' }])
      expect(parseCalls).toBe(1)
    } finally {
      JSON.parse = origParse
    }
  })
})

describe('prompt_suggestion and respawn initialize account refresh', () => {
  it('stores prompt_suggestion and clears it on send, turn start, reset, or setLocal', () => {
    const suggested = reduce(initialState, {
      type: 'prompt_suggestion',
      suggestion: '  Run the tests next  ',
      uuid: 'ps-1',
    })
    expect(suggested.suggestion).toBe('Run the tests next')

    expect(reduce(suggested, { type: 'prompt_suggestion', suggestion: '   ' }).suggestion).toBe('Run the tests next')
    expect(addUserMessage(suggested, 'hello', undefined, 'u1').suggestion).toBeUndefined()
    expect(queueUserMessage(suggested, 'later', 'u2').suggestion).toBeUndefined()
    expect(
      reduce(suggested, { type: 'system', subtype: 'session_state_changed', state: 'running' }).suggestion,
    ).toBeUndefined()
    expect(reduce(suggested, { type: 'conversation_reset' }).suggestion).toBeUndefined()
    expect(reduce(suggested, { type: 'system', subtype: 'conversation_reset' }).suggestion).toBeUndefined()
    expect(
      reduce(suggested, { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } }).suggestion,
    ).toBeUndefined()
    expect(setLocal(suggested, { suggestion: undefined }).suggestion).toBeUndefined()
  })

  it('clears stale env.account when initialize omits account', () => {
    const signedIn = reduce(initialState, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'web-init-1',
        response: {
          claude_code_version: '1.0.0',
          account: { apiProvider: 'openai', apiKeySource: 'config', email: 'a@b.c' },
          models: [],
          commands: [],
        },
      },
    })
    expect(signedIn.env.account?.apiProvider).toBe('openai')

    const signedOut = reduce(signedIn, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'web-init-2',
        response: {
          claude_code_version: '1.0.0',
          models: [],
          commands: [],
        },
      },
    })
    expect(signedOut.env.account).toBeUndefined()
  })
})
