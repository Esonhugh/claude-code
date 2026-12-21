import { describe, expect, it } from 'bun:test'
import { translate } from '../i18n'
import { type Block, type ChatState, initialState, type Item, type ModelOption, reduce } from '../protocol'
import { decisionText, imageTarget, joinTurns, modelName, quotePrompt, relativeTo, splitQuote, stepActions, turnSegments } from './Message'

const models: ModelOption[] = [
  {
    value: 'default',
    displayName: 'Default (recommended)',
    resolvedModel: 'claude-opus-5-5',
    description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok',
  },
  {
    value: 'opus',
    displayName: 'Opus',
    resolvedModel: 'claude-opus-5-5',
    description: 'Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok',
  },
  { value: 'claude-custom-1', displayName: 'Custom model' },
]

describe('modelName', () => {
  it('names a resolved model id by the models list, not the raw id', () => {
    expect(modelName('claude-opus-5-5', models)).toBe('Opus 5.5')
    expect(modelName('opus', models)).toBe('Opus 5.5')
    expect(modelName('claude-custom-1', models)).toBe('Custom model')
    expect(modelName('default', models)).toBe('Default (recommended)')
  })

  it('keeps the display name when the description is a sentence that starts with it', () => {
    const codex: ModelOption[] = [{ value: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', description: 'GPT-6.1 Terra Codex model.' }]
    expect(modelName('gpt-6.1-terra', codex)).toBe('GPT-6.1 Terra')
  })

  it('falls back to a readable label without a models list', () => {
    expect(modelName('claude-sonnet-5-5', [])).toBe('Sonnet 5.5')
    expect(modelName(undefined, models)).toBeUndefined()
  })
})

describe('relativeTo', () => {
  it('drops the chat folder from a path under it, with either separator', () => {
    expect(relativeTo('/home/u/workspace/edit.txt', '/home/u/workspace')).toBe('edit.txt')
    expect(relativeTo('C:\\Users\\u\\workspace\\edit.txt', 'C:\\Users\\u\\workspace')).toBe('edit.txt')
    expect(relativeTo('C:\\Users\\u\\workspace\\a\\b.txt', 'C:\\Users\\u\\workspace\\')).toBe('a\\b.txt')
    expect(relativeTo('C:\\Users\\u\\workspace2\\x.txt', 'C:\\Users\\u\\workspace')).toBe('C:\\Users\\u\\workspace2\\x.txt')
  })
})

describe('one header per turn', () => {
  const reply = (id: string, ...blocks: Block[]): Item => ({ kind: 'assistant', id, streamed: false, blocks })
  const text = (t: string): Block => ({ kind: 'text', text: t })
  const think: Block = { kind: 'thinking', text: 'hm', ms: 2000 }
  const tool = (id: string, name = 'Bash'): Block => ({ kind: 'tool', id, name, input: '{}' })

  it('joins the API messages of a turn into one message', () => {
    const items: Item[] = [
      { kind: 'user', id: 'u1', text: 'hi' },
      reply('a1', think, tool('t1')),
      reply('a2', think, text('done')),
      { kind: 'user', id: 'u2', text: 'again' },
      reply('a3', text('third')),
    ]
    const turns = joinTurns(items)
    expect(turns.map(x => x.ids)).toEqual([['u1'], ['a1', 'a2'], ['u2'], ['a3']])
    expect(turns[1]!.item).toMatchObject({ id: 'a1', blocks: [think, tool('t1'), think, text('done')] })
    // A task notice under a1 ends the turn there.
    expect(joinTurns(items, id => id === 'a1').map(x => x.ids)).toContainEqual(['a1'])
  })

  it('adds up the usage of the joined replies', () => {
    const u = (input: number) => ({ input, output: 1, cacheRead: 0, cacheWrite: 0 })
    const [turn] = joinTurns([
      { kind: 'assistant', id: 'a1', streamed: false, blocks: [text('one')], usage: u(10) },
      { kind: 'assistant', id: 'a2', streamed: false, blocks: [text('two')], usage: u(20), turnUsage: u(35) },
    ])
    expect(turn!.item).toMatchObject({ usage: { input: 30, output: 2 }, turnUsage: { input: 35, output: 1 } })
  })

  it('folds runs of thinking and tools into steps, keeps single steps and task cards apart', () => {
    const blocks = [think, text('a'), think, tool('t1'), think, tool('agent', 'Agent'), tool('agent2', 'Agent'), think, text('b'), undefined]
    expect(turnSegments(blocks, i => i === 5 || i === 6)).toEqual([
      { kind: 'step', at: [0] },
      { kind: 'text', at: [1] },
      { kind: 'steps', at: [2, 3, 4] },
      { kind: 'cards', at: [5, 6] },
      { kind: 'step', at: [7] },
      { kind: 'text', at: [8] },
    ])
  })

  it('keeps a file edit out of the folded steps', () => {
    const blocks = [think, tool('read', 'Read'), tool('edit', 'Edit'), think, tool('ls'), text('done')]
    expect(turnSegments(blocks, () => false, i => i === 2)).toEqual([
      { kind: 'steps', at: [0, 1] },
      { kind: 'step', at: [2] },
      { kind: 'steps', at: [3, 4] },
      { kind: 'text', at: [5] },
    ])
  })
})

describe('stepActions', () => {
  const call = (name: string, input: Record<string, unknown>): Extract<Block, { kind: 'tool' }> => ({ kind: 'tool', id: name + JSON.stringify(input), name, input: JSON.stringify(input) })
  const t = (key: string, vars?: Record<string, string>) => `${key}:${Object.values(vars ?? {}).join(',')}`

  it('says what a run of tools did', () => {
    expect(
      stepActions(
        [
          call('Read', { file_path: '/a' }),
          call('Read', { file_path: '/b' }),
          call('Read', { file_path: '/a' }),
          call('Grep', { pattern: 'x' }),
          call('Bash', { command: 'bun test\nmore' }),
          call('TodoWrite', { todos: [] }),
        ],
        t as never,
      ),
    ).toEqual(['stepsRead:2', 'stepsSearched:1', 'stepsRanOne:bun test', 'TodoWrite'])
    expect(stepActions([call('Bash', { command: 'a' }), call('Bash', { command: 'b' })], t as never)).toEqual(['stepsRan:2'])
  })
})

describe('shell and skill cards', () => {
  const call = (name: string, input: unknown) => ({
    type: 'assistant',
    message: { id: 'a1', content: [{ type: 'tool_use', id: 't1', name, input }] },
  })
  const result = (content: string, is_error = false) => ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content, is_error }] },
  })
  const stream = (event: unknown) => ({ type: 'stream_event', event })
  const render = async (events: unknown[], streaming = false) => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { Message } = await import('./Message')
    const item = events.reduce<ChatState>(reduce, initialState).items.at(-1)!
    return renderToStaticMarkup(react.createElement(Message, { item, t: key => translate('en', key), streaming }))
  }

  it('keeps the Bash command preview and renders description, exact command and output in order', async () => {
    const command = 'printf first\n  printf second\n'
    const html = await render([call('Bash', { command, description: '  List <files>  ' }), result('shell stdout')])
    expect(html).toContain('<details class="toolcard"><summary><span class="tname">Bash</span><span class="tcmd">printf first</span>')
    expect(html).toContain('<span class="tstat ok">✓</span></summary>')
    expect(html).toContain(
      '<div class="tlabel">Description</div><div class="tdesc">List &lt;files&gt;</div>' +
        `<div class="tlabel">Command</div><pre class="tin"><code>${command}</code></pre>` +
        '<div class="tlabel">Output</div><pre class="tout">shell stdout</pre>',
    )
  })

  it('previews the first non-blank Bash line without changing the expanded command', async () => {
    const command = '\n \t \n  printf first\n    printf second\n'
    const html = await render([call('Bash', { command })])
    const summary = html.slice(html.indexOf('<summary>'), html.indexOf('</summary>'))
    expect(summary).toContain('printf first')
    expect(summary).not.toContain('printf second')
    expect(html).toContain(`<pre class="tin"><code>${command}</code></pre>`)
  })

  it('omits an absent or blank Bash description but keeps extra input fields and a failed result', async () => {
    const html = await render([call('Bash', { command: 'false' }), result('old failure', true)])
    expect(html).toContain('<span class="tcmd">false</span>')
    expect(html).toContain('<span class="tstat bad">✗</span></summary>')
    expect(html).toContain('<div class="tlabel">Command</div><pre class="tin"><code>false</code></pre>')
    expect(html).toContain('<pre class="tout">old failure</pre>')
    expect(html).not.toContain('Description')
    const withOptions = await render([call('Bash', { command: 'true', description: ' \n ', timeout: 500 })])
    expect(withOptions).toContain('<pre class="tin"><code>true</code></pre>')
    expect(withOptions).toContain('&quot;timeout&quot;: 500')
    expect(withOptions).not.toContain('&quot;command&quot;')
    expect(withOptions).not.toContain('Description')
  })

  it('strips terminal formatting from Bash and Skill previews', async () => {
    const bash = await render([call('Bash', { command: '\u001b[0m\n\u001b[31mprintf first\u001b[0m' })])
    expect(bash).toContain('<span class="tcmd">printf first</span>')
    const skill = await render([call('Skill', { skill: 'test:fixture', args: '\u001b[31m--check\u001b[0m' })])
    expect(skill).toContain('<span class="tcmd">test:fixture --check</span>')
  })

  it('keeps partial Bash input generic until the completed input arrives', async () => {
    const events = [
      stream({ type: 'message_start', message: { id: 'a1' } }),
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'Bash', id: 't1' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command":"tru' } }),
    ]
    const partial = await render(events, true)
    expect(partial).toContain('<div class="tlabel">Input</div><pre class="tin">{&quot;command&quot;:&quot;tru</pre>')
    expect(partial).toContain('class="spin"')
    expect(partial).not.toContain('class="tout"')
    const full = await render([...events, call('Bash', { command: 'true', description: 'Check fixture' })], true)
    expect(full).toContain('<div class="tdesc">Check fixture</div>')
    expect(full).toContain('<pre class="tin"><code>true</code></pre>')
    expect(full).toContain('class="spin"')
  })

  it('renders the Skill name alone when args are absent or blank', async () => {
    for (const input of [{ skill: 'test:fixture' }, { skill: 'test:fixture', args: '  \n ' }]) {
      const html = await render([call('Skill', input), result('skill result')])
      expect(html).toContain('<span class="tname">Skill</span><span class="tcmd">test:fixture</span>')
      expect(html).toContain('<span class="tstat ok">✓</span></summary>')
      expect(html).toContain('<pre class="tin"><code>test:fixture</code></pre><div class="tlabel">Output</div>')
      expect(html).toContain('<pre class="tout">skill result</pre>')
      expect(html).not.toContain('&quot;skill&quot;')
      expect(html).not.toContain('Arguments')
    }
  })

  it('makes Skill args a single-line preview but preserves full args as text in the body', async () => {
    const longArg = 'x'.repeat(160)
    const html = await render([call('Skill', { skill: 'test:fixture', args: `--target <file>\n  ${longArg}` }), result('skill result')])
    expect(html).toContain(`<span class="tcmd">test:fixture --target &lt;file&gt; ${longArg}</span>`)
    expect(html).toContain(
      '<pre class="tin"><code>test:fixture</code></pre><div class="tlabel">Arguments</div>' +
        `<pre class="tin"><code>--target &lt;file&gt;\n  ${longArg}</code></pre><div class="tlabel">Output</div>`,
    )
  })

  it('does not hide malformed Skill inputs or their error result', async () => {
    const html = await render([call('Skill', { skill: 'test:fixture', args: { legacy: true } }), result('skill failure', true)])
    expect(html).toContain('<span class="tcmd">{&quot;skill&quot;:&quot;test:fixture&quot;,&quot;args&quot;:{&quot;legacy&quot;:true}}</span>')
    expect(html).toContain('<span class="tstat bad">✗</span></summary>')
    expect(html).toContain('<div class="tlabel">Input</div><pre class="tin">{')
    expect(html).toContain('&quot;legacy&quot;: true')
    expect(html).toContain('<pre class="tout">skill failure</pre>')
  })
})

describe('handback report', () => {
  it('spins only while the turn streams: a saved report has no result yet still finished', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { Message } = await import('./Message')
    const item: Item = {
      kind: 'assistant',
      id: 'a1',
      streamed: false,
      blocks: [{ kind: 'tool', id: 't1', name: 'SubagentHandback', input: JSON.stringify({ message: 'All done.' }) }],
    }
    const render = (streaming: boolean) =>
      renderToStaticMarkup(react.createElement(Message, { item, t: ((key: string) => key) as never, streaming }))
    expect(render(false)).toContain('All done.')
    expect(render(false)).not.toContain('class="spin"')
    expect(render(true)).toContain('class="spin"')
  })
})

describe('chat Tmux cards', () => {
  it('keeps Tmux visible and compact without changing Bash, Skill, or conversations without a detail pane', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { ChatContext, Message } = await import('./Message')
    const blocks: Extract<Block, { kind: 'tool' }>[] = [
      { kind: 'tool', id: 'bash1', name: 'Bash', input: '{"command":"bun test"}', result: 'bash result' },
      { kind: 'tool', id: 'skill1', name: 'Skill', input: '{"skill":"review"}', result: 'skill result' },
      { kind: 'tool', id: 'tmux1', name: 'Tmux', input: '{"action":"send-keys","target":"pane-a"}', result: '{"accepted":true,"custom":"not inline"}' },
      { kind: 'tool', id: 'tmux2', name: 'Tmux', input: '{"action":"send-keys","target":"pane-a","text":"ls -la\\nsecond line","enter":true}', result: '{"accepted":true}' },
    ]
    const render = (visible: boolean) => renderToStaticMarkup(react.createElement(
      ChatContext.Provider,
      { value: visible ? { openTmux: () => {} } : {} },
      react.createElement(Message, {
        item: { kind: 'assistant', id: 'a1', streamed: false, blocks },
        t: ((key: string) => key) as never, streaming: false,
      }),
    ))
    const html = render(true)
    expect(html).toMatch(/<\/details><button[^>]*class="toolcard tmux-card"[^>]*aria-controls="chat-details"/)
    expect(html).toContain('>send-keys · pane-a</span>')
    expect(html).toContain('>send-keys · pane-a · ls -la · Enter</span>')
    expect(html).not.toContain('second line')
    expect(html).toContain('tmuxInputSent')
    expect(html).not.toContain('not inline')
    expect(html).toContain('bash result')
    expect(html).toContain('skill result')
    expect(render(false)).not.toContain('tmux-card')
    expect(render(false)).toContain('not inline')
  })
})

describe('local command output', () => {
  const render = async (item: Item) => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { Message } = await import('./Message')
    return renderToStaticMarkup(react.createElement(Message, { item, t: ((key: string) => key) as never, streaming: false }))
  }

  it('renders stdout as Markdown, like the TUI (/release-notes)', async () => {
    const html = await render({
      kind: 'local',
      id: 'l1',
      command: 'release-notes',
      text: 'Version 2.1.297:\n· run `make build` for **built-claude**\n· see [docs](https://example.com)',
    })
    expect(html).toContain('<h4>Version 2.1.297</h4>')
    expect(html).toContain('<ul><li>')
    expect(html).toContain('<code>make build</code>')
    expect(html).toContain('<strong>built-claude</strong>')
    expect(html).toContain('href="https://example.com"')
    expect(html).not.toContain('`make build`')
  })

  it('renders /list-agents output as a structured table with session badge and status pills', async () => {
    const html = await render({
      kind: 'local',
      id: 'la1',
      command: 'list-agents',
      text: [
        'This session: deekfake-attacked-f7 [db4b6d] (the name other sessions use to message it)',
        '',
        'Other Claude sessions (2):',
        '  [waiting]  ·  claude-code-self-3a  ·  /Users/me/claude-code-self  ·  started 1d ago',
        '  [idle]  ·  claude-code-self-d4  ·  /Users/me/claude-code-self  ·  started 19h ago',
      ].join('\n'),
    })
    expect(html).toContain('data-cmd="list-agents"')
    expect(html).toContain('<table class="cmd-table">')
    expect(html).toContain('deekfake-attacked-f7')
    expect(html).toContain('[db4b6d]')
    expect(html).toContain('cmd-pill warn">waiting</span>')
    expect(html).toContain('cmd-pill ok">idle</span>')
    expect(html).toContain('>1d ago</td>')
  })

  it('renders /skill-doctor, /cost, /files, /config, /output-style, and /reload-plugins as structured cards', async () => {
    const skillHtml = await render({
      kind: 'local',
      id: 'sd1',
      command: 'skill-doctor',
      text: [
        'Skills loaded this session',
        '',
        '  skill        source   context  7d tokens   uses  last used',
        '  demo-skill   user        < 20          -     0×  never',
      ].join('\n'),
    })
    expect(skillHtml).toContain('data-cmd="skill-doctor"')
    expect(skillHtml).toContain('<table class="cmd-table">')
    expect(skillHtml).toContain('demo-skill')

    const costHtml = await render({
      kind: 'local',
      id: 'c1',
      command: 'cost',
      text: [
        'Total cost:            $0.0500',
        'Total duration (API):  3.2s',
        'Total duration (wall): 12s',
        'Total code changes:    5 lines added, 1 line removed',
        'Usage by model:',
        '       claude-sonnet:  1.2k input, 400 output, 0 cache read, 0 cache write ($0.0500)',
      ].join('\n'),
    })
    expect(costHtml).toContain('data-cmd="cost"')
    expect(costHtml).toContain('<table class="cmd-table">')
    expect(costHtml).not.toContain('codeblock')

    const filesHtml = await render({
      kind: 'local',
      id: 'f1',
      command: 'files',
      text: 'Files in context:\nweb/src/App.tsx',
    })
    expect(filesHtml).toContain('data-cmd="files"')
    expect(filesHtml).toContain('App.tsx')

    const cfgHtml = await render({
      kind: 'local',
      id: 'cfg1',
      command: 'config',
      text: 'Usage: /config key=value [key=value ...]\n  theme=dark|light',
    })
    expect(cfgHtml).toContain('data-cmd="config"')
    expect(cfgHtml).toContain('<table class="cmd-table">')

    const styleHtml = await render({
      kind: 'local',
      id: 'os1',
      command: 'output-style',
      text: 'Output style: Default\n\nAvailable styles:\n- Default (current): Concise\n\nUsage: /output-style <style>',
    })
    expect(styleHtml).toContain('data-cmd="output-style"')
    expect(styleHtml).toContain('<table class="cmd-table">')

    const reloadHtml = await render({
      kind: 'local',
      id: 'rp1',
      command: 'reload-plugins',
      text: 'Reloaded: 2 plugins · 4 commands · 3 agents · 0 MCP servers\nPlugins: cc-plugin-plugin-authoring, cc-plugin-agents-md',
    })
    expect(reloadHtml).toContain('data-cmd="reload-plugins"')
    expect(reloadHtml).toContain('cc-plugin-plugin-authoring')
    expect(reloadHtml).not.toContain('⎿')

    const reloadSkillsHtml = await render({
      kind: 'local',
      id: 'rs1',
      command: 'reload-skills',
      text: 'Reloaded 4 skills (user 1 skill, project 2 skills, plugin 1 skill)',
    })
    expect(reloadSkillsHtml).toContain('data-cmd="reload-skills"')
    expect(reloadSkillsHtml).not.toContain('⎿')

    const plainNoticeHtml = await render({
      kind: 'local',
      id: 'plain1',
      command: 'model',
      text: 'Set model to Sonnet 5.5',
    })
    expect(plainNoticeHtml).toContain('class="cmd-card compact"')
    expect(plainNoticeHtml).toContain('data-cmd="model"')
    expect(plainNoticeHtml).not.toContain('⎿')
  })

  it('keeps errors as plain text inside an error card without ⎿', async () => {
    const html = await render({ kind: 'local', id: 'l2', text: 'Unknown `x` <name>', isError: true })
    expect(html).toContain('class="cmd-card compact err"')
    expect(html).not.toContain('⎿')
    expect(html).toContain('Unknown `x` &lt;name&gt;')
    expect(html).not.toContain('<code>')
  })
})

describe('imageTarget', () => {
  it('names the image and the start of its message, with mentions as file names', () => {
    expect(imageTarget('Fix   this\n@/a/b/readme.md and @"/x y/z.png"', 1)).toBe(
      'image 2 of my message "Fix this readme.md and z.png"',
    )
    expect(imageTarget('', 0)).toBe('image 1 of my message')
    expect(imageTarget('x'.repeat(50), 0)).toBe(`image 1 of my message "${'x'.repeat(40)}…"`)
  })
})

describe('reply quotes', () => {
  it('sends the quote as a blockquote ahead of the typed text', () => {
    expect(quotePrompt('  first line\n\nsecond  ', 'why?')).toBe('> first line\n>\n> second\n\nwhy?')
  })

  it('reads the quote back for the user bubble', () => {
    expect(splitQuote(quotePrompt('a\n\nb', 'why?'))).toEqual({ quote: 'a\n\nb', rest: 'why?' })
  })

  it('leaves text without a leading quote as it is', () => {
    expect(splitQuote('plain')).toEqual({ rest: 'plain' })
    expect(splitQuote('see\n> not leading\n\nx')).toEqual({ rest: 'see\n> not leading\n\nx' })
    // Only a quote, nothing typed after it: not a reply.
    expect(splitQuote('> only\n\n')).toEqual({ rest: '> only\n\n' })
  })
})

describe('decisionText', () => {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate('en', key, vars)
  const tZh = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate('zh-Hans', key, vars)

  it('shows recorded answer summaries and localized AskUserQuestion skip badges', () => {
    expect(decisionText({ toolName: 'AskUserQuestion', choice: 'allow', summary: 'Custom SQLite WAL' }, t)).toBe('Custom SQLite WAL')
    expect(decisionText({ toolName: 'AskUserQuestion', choice: 'deny' }, t)).toBe('Dismissed')
    expect(decisionText({ toolName: 'AskUserQuestion', choice: 'deny' }, tZh)).toBe('已忽略')
    expect(decisionText({ toolName: 'Bash', choice: 'deny' }, t)).toBe('Denied')
  })
})

describe('long-session DOM bounding (#1776)', () => {
  it('caps >24 KB inline tool outputs with an expand button and folds older turn diffs when autoOpenDiffs is false', async () => {
    const react = await import('react')
    ;(globalThis as { React?: unknown }).React ??= react
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { Message } = await import('./Message')
    const t = (key: Parameters<typeof translate>[1]) => translate('en', key)

    const hugeOutput = 'A'.repeat(30_000)
    const bashItem: Item = {
      kind: 'assistant',
      id: 'a-huge',
      streamed: false,
      blocks: [{ kind: 'tool', id: 't-huge', name: 'Read', input: '{"file_path":"big.log"}', result: hugeOutput }],
    }
    const hugeHtml = renderToStaticMarkup(react.createElement(Message, { item: bashItem, t, streaming: false }))
    expect(hugeHtml).toContain('+6 KB</button>')
    expect(hugeHtml).not.toContain(hugeOutput)

    const editItem: Item = {
      kind: 'assistant',
      id: 'a-edit',
      streamed: false,
      blocks: [
        {
          kind: 'tool',
          id: 't-edit',
          name: 'Edit',
          input: JSON.stringify({ file_path: '/w/app.ts', old_string: 'const a = 1', new_string: 'const a = 2' }),
          result: 'Updated',
        },
      ],
    }
    const recentHtml = renderToStaticMarkup(react.createElement(Message, { item: editItem, t, streaming: false }))
    const olderHtml = renderToStaticMarkup(
      react.createElement(Message, { item: editItem, t, streaming: false, autoOpenDiffs: false }),
    )
    expect(recentHtml).toContain('<details class="toolcard" open="">')
    expect(olderHtml).toContain('<details class="toolcard">')
  })
})
