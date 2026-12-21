import { describe, expect, it } from 'bun:test'
import {
  agentStatusTone,
  normalizeCommandMarkdown,
  parseCommandOutput,
  parseConfigUsageOutput,
  parseCostOutput,
  parseFilesOutput,
  parseListAgentsOutput,
  parseOutputStyleOutput,
  parseReloadPluginsOutput,
  parseReloadSkillsOutput,
  parseSkillDoctorOutput,
} from './commandOutput'

describe('parseListAgentsOutput', () => {
  it('parses current session, subagents, teammates, peers, unnamed entries, and truncation rows', () => {
    const raw = [
      'This session: deekfake-attacked-f7 [db4b6d] (the name other sessions use to message it)',
      '',
      'Subagents (2):',
      '  [running]  ·  explorer  ·  Explore  ·  started 12s ago',
      '  [completed]  ·  general-purpose  ·  started 2m ago',
      '',
      'Teammates (2):',
      '  [idle]  ·  reviewer  ·  code-reviewer  ·  started 5m ago',
      '  [in-process]  ·  helper  ·  started 1m ago',
      '',
      'Other Claude sessions (3):',
      '  [waiting]  ·  claude-code-self-3a  ·  /Users/me/Workspace/claude-code-self  ·  started 1d ago',
      '  [unknown]  ·  /Users/me/.claude/web/workspace  ·  started 19h ago',
      '  (… 1 more not shown)',
    ].join('\n')

    const parsed = parseListAgentsOutput(raw)
    expect(parsed).toEqual({
      kind: 'list-agents',
      self: { name: 'deekfake-attacked-f7', ref: 'db4b6d' },
      sections: [
        {
          kind: 'subagents',
          count: 2,
          rows: [
            { status: 'running', tone: 'run', name: 'explorer', detail: 'Explore', started: '12s ago' },
            { status: 'completed', tone: 'ok', detail: 'general-purpose', started: '2m ago' },
          ],
        },
        {
          kind: 'teammates',
          count: 2,
          rows: [
            { status: 'idle', tone: 'ok', name: 'reviewer', detail: 'code-reviewer', started: '5m ago' },
            { status: 'in-process', tone: 'run', name: 'helper', started: '1m ago' },
          ],
        },
        {
          kind: 'peers',
          count: 3,
          moreCount: 1,
          rows: [
            {
              status: 'waiting',
              tone: 'warn',
              name: 'claude-code-self-3a',
              detail: '/Users/me/Workspace/claude-code-self',
              started: '1d ago',
            },
            {
              status: 'unknown',
              tone: 'muted',
              detail: '/Users/me/.claude/web/workspace',
              started: '19h ago',
            },
          ],
        },
      ],
    })
  })

  it('parses empty /list-agents state with or without self session info', () => {
    const withSelf = [
      'This session: main-chat [a1b2c3] (the name other sessions use to message it)',
      '',
      'No subagents, teammates or other Claude sessions — no other session is running on this machine right now; peer messaging itself is available.',
    ].join('\n')
    expect(parseListAgentsOutput(withSelf)).toEqual({
      kind: 'list-agents',
      self: { name: 'main-chat', ref: 'a1b2c3' },
      sections: [],
      emptyMessage:
        'No subagents, teammates or other Claude sessions — no other session is running on this machine right now; peer messaging itself is available.',
    })

    expect(parseListAgentsOutput('No subagents, teammates or other Claude sessions.')).toEqual({
      kind: 'list-agents',
      sections: [],
      emptyMessage: 'No subagents, teammates or other Claude sessions.',
    })
  })

  it('returns undefined for unrelated plain text', () => {
    expect(parseListAgentsOutput('Set model to sonnet')).toBeUndefined()
    expect(agentStatusTone('failed')).toBe('bad')
  })
})

describe('parseSkillDoctorOutput', () => {
  it('parses space-padded skill-doctor table, legend lines, and warnings', () => {
    const raw = [
      'Skills loaded this session',
      '',
      '  skill          source        context  7d tokens   uses  last used',
      '  unused-skill   userSettings     < 20          -     0×  never',
      '  active-skill   my-plugin        ~120       3.4k    12×  2 days',
      '',
      "  context = this skill's one-line listing in the system prompt, included every turn",
      '  7d tokens = tokens attributed to the skill over the last 7 days of sessions on this machine',
      '',
      '1 skill loaded but never invoked. Each one adds to the system prompt every turn.',
    ].join('\n')

    expect(parseSkillDoctorOutput(raw)).toEqual({
      kind: 'skill-doctor',
      rows: [
        {
          name: 'unused-skill',
          source: 'userSettings',
          context: '< 20',
          weekTokens: '-',
          uses: '0×',
          unused: true,
          lastUsed: 'never',
        },
        {
          name: 'active-skill',
          source: 'my-plugin',
          context: '~120',
          weekTokens: '3.4k',
          uses: '12×',
          unused: false,
          lastUsed: '2 days',
        },
      ],
      legends: [
        "context = this skill's one-line listing in the system prompt, included every turn",
        '7d tokens = tokens attributed to the skill over the last 7 days of sessions on this machine',
      ],
      warnings: [
        {
          text: '1 skill loaded but never invoked. Each one adds to the system prompt every turn.',
          tone: 'warn',
        },
      ],
    })
  })

  it('parses empty skill-doctor report', () => {
    expect(parseSkillDoctorOutput('Skills loaded this session\n\n  (no skills loaded)')).toEqual({
      kind: 'skill-doctor',
      rows: [],
      legends: [],
      warnings: [],
    })
  })
})

describe('parseCostOutput', () => {
  it('parses session cost summary, indented model rows without code-block corruption, and prompt cache stats', () => {
    const raw = [
      'Total cost:            $0.1425',
      'Total duration (API):  14.2s',
      'Total duration (wall): 3m 10s',
      'Total code changes:    42 lines added, 7 lines removed',
      'Usage by model:',
      '       claude-sonnet:  12.4k input, 1.8k output, 85k cache read, 4.2k cache write, 2 web search ($0.1425)',
      'Prompt cache (main):   5 requests · 94% of input tokens from cache · no misses',
    ].join('\n')

    expect(parseCostOutput(raw)).toEqual({
      kind: 'cost',
      summary: [
        { label: 'Total cost', value: '$0.1425' },
        { label: 'Total duration (API)', value: '14.2s' },
        { label: 'Total duration (wall)', value: '3m 10s' },
        { label: 'Total code changes', value: '42 lines added, 7 lines removed' },
        {
          label: 'Prompt cache (main)',
          value: '5 requests · 94% of input tokens from cache · no misses',
          wide: true,
        },
      ],
      models: [
        {
          model: 'claude-sonnet',
          input: '12.4k',
          output: '1.8k',
          cacheRead: '85k',
          cacheWrite: '4.2k',
          webSearch: '2',
          cost: '$0.1425',
        },
      ],
    })
  })
})

describe('other structured command parsers', () => {
  it('parses /files context listing into file and directory columns', () => {
    const raw = 'Files in context:\npackage.json\nweb/src/components/Message.tsx'
    expect(parseFilesOutput(raw)).toEqual({
      kind: 'files',
      files: [
        { path: 'package.json', name: 'package.json', dir: '.' },
        { path: 'web/src/components/Message.tsx', name: 'Message.tsx', dir: 'web/src/components' },
      ],
    })
  })

  it('parses /config usage listing into setting keys and allowed values', () => {
    const raw = [
      'Usage: /config key=value [key=value ...]',
      '  autoCompactEnabled=true|false',
      '  theme=dark|light|auto',
      '  custom=<value>',
    ].join('\n')
    expect(parseConfigUsageOutput(raw)).toEqual({
      kind: 'config-usage',
      usage: '/config key=value [key=value ...]',
      rows: [
        { key: 'autoCompactEnabled', values: ['true', 'false'] },
        { key: 'theme', values: ['dark', 'light', 'auto'] },
        { key: 'custom', values: ['<value>'] },
      ],
    })
  })

  it('parses /output-style listing and current badge', () => {
    const raw = [
      'Output style: Default',
      '',
      'Available styles:',
      '- Default (current): Concise direct replies',
      '- Explanatory: Explains trade-offs along the way',
      '',
      'Usage: /output-style <style>',
    ].join('\n')
    expect(parseOutputStyleOutput(raw)).toEqual({
      kind: 'output-style',
      current: 'Default',
      styles: [
        { name: 'Default', isCurrent: true, description: 'Concise direct replies' },
        { name: 'Explanatory', isCurrent: false, description: 'Explains trade-offs along the way' },
      ],
      usage: '/output-style <style>',
    })
  })

  it('parses /reload-plugins summary metrics, resolved dependencies, and error line', () => {
    const raw = [
      'Reloaded: 2 plugins · 4 commands · 6 skills · 3 agents · 1 hook · 1 plugin MCP server · 0 plugin LSP servers, 1 dependency resolved',
      '1 error during load. Run /doctor for details.',
    ].join('\n')
    expect(parseReloadPluginsOutput(raw)).toEqual({
      kind: 'reload-plugins',
      items: [
        { count: '2', label: 'plugins' },
        { count: '4', label: 'commands' },
        { count: '6', label: 'skills' },
        { count: '3', label: 'agents' },
        { count: '1', label: 'hook' },
        { count: '1', label: 'plugin MCP server' },
        { count: '0', label: 'plugin LSP servers' },
      ],
      resolvedNote: '1 dependency resolved',
      warning: '1 error during load. Run /doctor for details.',
    })

    // Live Web /reload-plugins output with Plugins line and localized single-line fallback
    expect(
      parseReloadPluginsOutput(
        'Reloaded: 2 plugins · 18 commands · 4 agents · 1 MCP server\nPlugins: cc-plugin-plugin-authoring, cc-plugin-agents-md',
      ),
    ).toEqual({
      kind: 'reload-plugins',
      items: [
        { count: '2', label: 'plugins' },
        { count: '18', label: 'commands' },
        { count: '4', label: 'agents' },
        { count: '1', label: 'MCP server' },
      ],
      plugins: ['cc-plugin-plugin-authoring', 'cc-plugin-agents-md'],
    })

    expect(parseReloadPluginsOutput('Reloaded 2 plugins: alpha, beta')).toEqual({
      kind: 'reload-plugins',
      items: [{ count: '2', label: 'plugins' }],
      plugins: ['alpha', 'beta'],
    })

    expect(parseReloadPluginsOutput('已重新加载 1 个插件：alpha\n加载时出现 1 个错误，详见插件面板。')).toEqual({
      kind: 'reload-plugins',
      items: [{ count: '1', label: 'plugins' }],
      plugins: ['alpha'],
      warning: '加载时出现 1 个错误，详见插件面板。',
    })

    expect(parseReloadPluginsOutput('Reloaded: no plugins enabled')).toEqual({
      kind: 'reload-plugins',
      items: [{ count: '0', label: 'plugins' }],
    })

    expect(
      parseReloadSkillsOutput('Reloaded 4 skills (user 1 skill, project 2 skills, plugin 1 skill)'),
    ).toEqual({
      kind: 'reload-skills',
      items: [
        { count: '4', label: 'total' },
        { count: '1', label: 'user' },
        { count: '2', label: 'project' },
        { count: '1', label: 'plugin' },
      ],
    })
  })

  it('dispatches via parseCommandOutput by command name or signature', () => {
    expect(parseCommandOutput('Files in context:\nsrc/index.ts', 'files')?.kind).toBe('files')
    expect(parseCommandOutput('No subagents, teammates or other Claude sessions.', undefined)?.kind).toBe('list-agents')
    expect(
      parseCommandOutput('Reloaded 3 skills (user 1 skill, project 2 skills, plugin 0 skills)', 'reload-skills')?.kind,
    ).toBe('reload-skills')
  })
})

describe('normalizeCommandMarkdown', () => {
  it('converts /release-notes versions and middle-dot items into headings and Markdown lists', () => {
    const res = normalizeCommandMarkdown(
      'Version 2.1.297:\n· run `make build` for **built-claude**\n· see [docs](https://example.com)',
      'release-notes',
    )
    expect(res.card).toBe(true)
    expect(res.markdown).toContain('### Version 2.1.297')
    expect(res.markdown).toContain('- run `make build` for **built-claude**')
    expect(res.markdown).toContain('- see [docs](https://example.com)')
  })

  it('converts Unicode • bullet lines (/agents) into Markdown lists', () => {
    const res = normalizeCommandMarkdown(
      'Edit files directly:\n  • .claude/agents/ (this project)\n  • ~/.claude/agents/ (all projects)',
      'agents',
    )
    expect(res.markdown).toContain('- .claude/agents/ (this project)')
    expect(res.markdown).toContain('- ~/.claude/agents/ (all projects)')
  })

  it('preserves line breaks between consecutive prose lines and wraps Usage placeholders in code spans', () => {
    const res = normalizeCommandMarkdown(
      'Current model: `sonnet`\nUsage: /model <name>. Available: sonnet, opus.',
      'model',
    )
    expect(res.card).toBe(false)
    expect(res.markdown).toBe('Current model: `sonnet`  \nUsage: /model `<name>`. Available: sonnet, opus.')
  })

  it('marks Markdown tables (/context) as card views without inserting hard breaks inside table rows', () => {
    const res = normalizeCommandMarkdown('## Context Usage\n\n| Category | Tokens |\n|---|---|\n| Tools | 1.2k |', 'context')
    expect(res.card).toBe(true)
    expect(res.markdown).toContain('| Category | Tokens |\n|---|---|\n| Tools | 1.2k |')
  })
})
