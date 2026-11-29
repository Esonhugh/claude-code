import figures from 'figures'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { execFileNoThrow } from '../../utils/execFileNoThrow.js'
import { pathExists } from '../../utils/file.js'
import { isSkillsDirAllowedByPolicy, skillsDirBlockedMessage } from '../../utils/plugins/skillsDirPlugins.js'
import { validatePluginManifest } from '../../utils/plugins/validatePlugin.js'
import { plural } from '../../utils/stringUtils.js'
import { cliError, cliOk } from '../exit.js'

const COMPONENTS = ['skills', 'agents', 'hooks', 'mcp', 'lsp', 'output-style', 'channel'] as const
type Component = (typeof COMPONENTS)[number]

export type PluginInitOptions = {
  author?: string
  authorEmail?: string
  description?: string
  force?: boolean
  with?: string[]
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

const skill = (name: string) => `---
name: ${name}
description: TODO — describe WHEN Claude should use this. Include trigger phrases users
  might say ("do X", "set up Y", "review Z"). Be specific; this string is what Claude
  matches the user's request against.
---

# ${name}

TODO: what this skill does, and the steps Claude should take.
`

const AGENT = `---
name: example
description: TODO — when should Claude delegate to this subagent?
tools:
  - Read
  - Grep
---

TODO: system prompt for the subagent.
`

const HOOK_HANDLER = `#!/usr/bin/env bun
// SessionStart hook handler. Reads the event from stdin, writes a JSON result
// to stdout. Swap "bun" for "node" or "python3" in hooks/hooks.json if your
// users' environment lacks bun.
const input = await new Response(Bun.stdin.stream()).text()
const event = JSON.parse(input)
process.stdout.write(JSON.stringify({}))
`

const outputStyle = (name: string) => `---
name: ${name}
description: TODO — one line shown in the Output style picker in /config
force-for-plugin: true
keep-coding-instructions: true
---

TODO: the style prompt. This is appended to Claude's system prompt while the
style is active. With force-for-plugin: true, the style applies automatically
when this plugin is enabled.
`

const channelServer = (name: string) => `#!/usr/bin/env bun
/**
 * ${name} channel server — stdio MCP server implementing the channel contract.
 * See https://code.claude.com/docs/en/channels-reference.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

const mcp = new Server(
  { name: '${name}', version: '0.1.0' },
  {
    capabilities: {
      tools: {},
      // Required: presence of this key registers the channel notification
      // listener on Claude's side.
      experimental: { 'claude/channel': {} },
    },
    instructions:
      "Events from ${name} arrive as <channel source=\\"${name}\\" ...>. Anything " +
      "you want the sender to see must go through the reply tool — your " +
      "transcript output never reaches the channel.",
  },
)

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'reply',
      description: 'Send a message back to the ${name} channel.',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
    },
  ],
}))

mcp.setRequestHandler(CallToolRequestSchema, async req => {
  const args = (req.params.arguments ?? {}) as Record<string, unknown>
  if (req.params.name === 'reply') {
    // TODO: deliver args.text to the external service.
    return { content: [{ type: 'text', text: 'sent' }] }
  }
  return { content: [{ type: 'text', text: 'unknown tool' }], isError: true }
})

// TODO: when the external service has an inbound event, push it to Claude:
//
//   await mcp.notification({
//     method: 'notifications/claude/channel',
//     params: {
//       content: 'the event body',
//       meta: { chat_id: '...', sender: '...' },
//     },
//   })
//
// Each meta key becomes an attribute on the <channel> tag. Keys must be
// identifiers (letters/digits/underscores) — others are silently dropped.

await mcp.connect(new StdioServerTransport())
`

function invalidName(name: string): string | undefined {
  if (!name) return 'Plugin name cannot be empty'
  if (/[/\\]/.test(name) || name.includes('..') || name === '.')
    return 'Plugin name cannot contain path separators (/ or \\), ".." sequences, or be "."'
  if (/\s/.test(name)) return 'Plugin name cannot contain spaces. Use kebab-case (e.g., "my-plugin")'
  return undefined
}

async function gitConfig(key: string): Promise<string | undefined> {
  const { code, stdout } = await execFileNoThrow('git', ['config', '--get', key])
  return code === 0 && stdout.trim() ? stdout.trim() : undefined
}

function files(name: string, components: Set<Component>, manifest: Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = [
    ['.claude-plugin/plugin.json', json(manifest)],
    ['SKILL.md', skill(name)],
  ]
  if (components.has('skills')) out.push(['skills/example/SKILL.md', skill('example')])
  if (components.has('agents')) out.push(['agents/example.md', AGENT])
  if (components.has('hooks')) {
    out.push([
      'hooks/hooks.json',
      json({
        hooks: {
          SessionStart: [
            { hooks: [{ type: 'command', command: 'bun "${CLAUDE_PLUGIN_ROOT}/hooks-handlers/on-session-start.ts"' }] },
          ],
        },
      }),
    ])
    out.push(['hooks-handlers/on-session-start.ts', HOOK_HANDLER])
  }
  // A channel is itself an MCP server, and its .mcp.json replaces the example servers.
  if (components.has('channel')) {
    out.push([
      '.mcp.json',
      json({
        mcpServers: {
          [name]: {
            command: 'bun',
            args: ['run', '--cwd', '${CLAUDE_PLUGIN_ROOT}', '--shell=bun', '--silent', 'start'],
          },
        },
      }),
    ])
    out.push([
      'package.json',
      json({
        name: `claude-channel-${name}`,
        version: '0.1.0',
        type: 'module',
        scripts: { start: 'bun install --no-summary && bun server.ts' },
        dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' },
      }),
    ])
    out.push(['server.ts', channelServer(name)])
  } else if (components.has('mcp')) {
    out.push([
      '.mcp.json',
      json({
        mcpServers: {
          'example-remote': { type: 'http', url: 'https://example.com/mcp' },
          'example-local': { command: 'npx', args: ['<your-mcp-server-package>'] },
        },
      }),
    ])
  }
  if (components.has('lsp')) {
    out.push([
      '.lsp.json',
      json({
        example: {
          command: 'example-language-server',
          args: ['--stdio'],
          extensionToLanguage: { '.example': 'example' },
        },
      }),
    ])
  }
  if (components.has('output-style')) out.push([`output-styles/${name}.md`, outputStyle(name)])
  return out
}

/** `claude plugin init|new <name>`: scaffold a plugin under ~/.claude/skills/<name>/, loaded as <name>@skills-dir. */
export async function pluginInitHandler(name: string, options: PluginInitOptions): Promise<void> {
  const invalid = invalidName(name)
  if (invalid) cliError(`${figures.cross} Invalid plugin name "${name}": ${invalid}`)
  const components = new Set<Component>()
  for (const component of options.with ?? []) {
    if (!(COMPONENTS as readonly string[]).includes(component))
      cliError(`${figures.cross} Unknown --with component "${component}". Valid: ${COMPONENTS.join(', ')}`)
    components.add(component as Component)
  }

  if (!isSkillsDirAllowedByPolicy()) cliError(`${figures.cross} ${skillsDirBlockedMessage()}`)
  const root = join(getClaudeConfigHomeDir(), 'skills', name)
  if (!options.force && (await pathExists(join(root, '.claude-plugin'))))
    cliError(`${figures.cross} ${join(root, '.claude-plugin')} already exists. Use --force to overwrite.`)

  const authorName = options.author ?? (await gitConfig('user.name'))
  const authorEmail = options.authorEmail ?? (await gitConfig('user.email'))
  const manifest: Record<string, unknown> = {
    $schema: 'https://anthropic.com/claude-code/plugin.schema.json',
    name,
    version: '0.1.0',
    description: options.description ?? 'TODO: describe what this plugin provides',
    ...((authorName || authorEmail) && {
      author: { ...(authorName && { name: authorName }), ...(authorEmail && { email: authorEmail }) },
    }),
    skills: ['./'],
    ...(components.has('channel') && { channels: [{ server: name, displayName: name }] }),
  }

  for (const [path, content] of files(name, components, manifest)) {
    const target = join(root, path)
    if (!options.force && path !== '.claude-plugin/plugin.json' && (await pathExists(target))) {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`  kept existing ${path} (use --force to overwrite)`)
      continue
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
  }

  const { warnings } = await validatePluginManifest(join(root, '.claude-plugin', 'plugin.json'))
  if (warnings.length > 0) {
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log(`${figures.warning} Found ${warnings.length} ${plural(warnings.length, 'warning')}:\n`)
    for (const warning of warnings) {
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.log(`  ${figures.pointer} ${warning.path}: ${warning.message}`)
    }
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.log('')
  }

  const home = homedir()
  const shown = root.startsWith(`${home}/`) ? `~${root.slice(home.length)}` : root
  const id = `${name}@skills-dir`
  // biome-ignore lint/suspicious/noConsole:: intentional console output
  console.log(
    [
      `${figures.tick} Created plugin "${name}" at ${shown}`,
      `  It will auto-load next session as ${id}. Run /reload-plugins to load it now.`,
      `  ${name.startsWith('-') ? 'Disable: in /plugin. ' : `Disable: claude plugin disable ${id}. `}Remove: delete the directory.`,
    ].join('\n'),
  )
  cliOk()
}
