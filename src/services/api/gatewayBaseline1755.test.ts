import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BetaUsage as Usage } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { setIsInteractive } from '../../bootstrap/state.js'
import { DEFAULT_CLIENT_VERSIONS } from '../../constants/clientVersions.js'
import { warnIfUnexpandedClaudeConfigDir } from '../../entrypoints/init.js'
import { getEmptyToolPermissionContext, type ToolUseContext } from '../../Tool.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { WebSearchTool } from '../../tools/WebSearchTool/WebSearchTool.js'
import {
  _getConfigForTesting,
  saveGlobalConfigFile,
} from '../../utils/config.js'
import { getDebugFilePath } from '../../utils/debug.js'
import {
  parseNumericEnvVar,
  validateBoundedIntEnvVar,
} from '../../utils/envValidation.js'
import { createFileStateCacheWithSizeLimit } from '../../utils/fileStateCache.js'
import { createUserMessage } from '../../utils/messages.js'
import { calculateUSDCost } from '../../utils/modelCost.js'
import { mergePluginDirectories } from '../../utils/plugins/pluginDirectories.js'
import { getModelSwitchCacheFacts } from '../../utils/promptCacheFacts.js'
import {
  resetSettingsCache,
  setSessionSettingsCache,
} from '../../utils/settings/settingsCache.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import {
  getDefaultBashTimeoutMs,
  getMaxBashTimeoutMs,
} from '../../utils/timeouts.js'
import * as vcrModule from '../vcr.js'
import * as claudeModule from './claude.js'

;(globalThis as unknown as { MACRO?: { VERSION: string } }).MACRO ??= {
  VERSION: '9.9.9-test',
}

afterEach(() => {
  resetSettingsCache()
})

describe('#1755 gateway whole-object tool_use.input streaming compatibility (2.1.352)', () => {
  test('preserves whole-object tool_use.input sent in content_block_start without input_json_delta, and handles empty or real delta chunks', async () => {
    const originalFetch = globalThis.fetch
    const priorEnv = {
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
      CLAUDE_CODE_USE_GEMINI: process.env.CLAUDE_CODE_USE_GEMINI,
      CLAUDE_CODE_USE_OPENAI: process.env.CLAUDE_CODE_USE_OPENAI,
    }
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-gateway'
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:19999'
    delete process.env.CLAUDE_CODE_USE_GEMINI
    delete process.env.CLAUDE_CODE_USE_OPENAI

    const ssePayload = [
      'event: message_start',
      'data: {"type":"message_start","message":{"id":"msg_gw_1","type":"message","role":"assistant","model":"claude-sonnet-4-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":12,"output_tokens":0}}}',
      '',
      // Block 0: gateway sends whole input object in content_block_start and NO input_json_delta
      'event: content_block_start',
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_whole_1","name":"Read","input":{"file_path":"/tmp/alpha.ts","limit":50}}}',
      '',
      'event: content_block_stop',
      'data: {"type":"content_block_stop","index":0}',
      '',
      // Block 1: gateway sends whole input object + a trailing empty partial_json delta
      'event: content_block_start',
      'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_whole_2","name":"Grep","input":{"pattern":"needle","path":"src"}}}',
      '',
      'event: content_block_delta',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":""}}',
      '',
      'event: content_block_stop',
      'data: {"type":"content_block_stop","index":1}',
      '',
      // Block 2: standard streaming via input_json_delta overrides any placeholder initial input
      'event: content_block_start',
      'data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_stream_3","name":"Bash","input":{}}}',
      '',
      'event: content_block_delta',
      'data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"command\\":\\"pwd\\"}"}}',
      '',
      'event: content_block_stop',
      'data: {"type":"content_block_stop","index":2}',
      '',
      'event: message_delta',
      'data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":25}}',
      '',
      'event: message_stop',
      'data: {"type":"message_stop"}',
      '',
    ].join('\n')

    globalThis.fetch = (async () =>
      new Response(ssePayload, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
          'request-id': 'req_gw_1',
        },
      })) as unknown as typeof globalThis.fetch

    const vcrSpy = spyOn(vcrModule, 'withStreamingVCR').mockImplementation(
      async function* (_messages, f) {
        yield* f()
      },
    )

    try {
      const assistantBlocks: Array<{ id: string; name: string; input: unknown }> = []
      const stream = claudeModule.queryModelWithStreaming({
        messages: [createUserMessage({ content: 'inspect files' })],
        systemPrompt: asSystemPrompt(['test prompt']),
        thinkingConfig: { type: 'disabled' },
        tools: [],
        signal: new AbortController().signal,
        options: {
          getToolPermissionContext: async () => getEmptyToolPermissionContext(),
          model: 'claude-sonnet-4-6',
          isNonInteractiveSession: true,
          hasAppendSystemPrompt: false,
          querySource: 'sdk',
          agents: [],
          mcpTools: [],
        },
      })

      for await (const event of stream) {
        if (event.type === 'assistant') {
          for (const block of event.message.content) {
            if (block.type === 'tool_use') {
              assistantBlocks.push({
                id: block.id,
                name: block.name,
                input: block.input,
              })
            }
          }
        }
      }

      expect(assistantBlocks).toEqual([
        {
          id: 'toolu_whole_1',
          name: 'Read',
          input: { file_path: '/tmp/alpha.ts', limit: 50 },
        },
        {
          id: 'toolu_whole_2',
          name: 'Grep',
          input: { pattern: 'needle', path: 'src' },
        },
        {
          id: 'toolu_stream_3',
          name: 'Bash',
          input: { command: 'pwd' },
        },
      ])
    } finally {
      vcrSpy.mockRestore()
      globalThis.fetch = originalFetch
      for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })
})

describe('#1755 clientVersions, modelPricing (cacheWrite5m/1h/longPrompt), and CLAUDE_CODE_WEB_SEARCH_MODEL', () => {
  test('DEFAULT_CLIENT_VERSIONS targets 2.1.352', () => {
    expect(DEFAULT_CLIENT_VERSIONS.ClaudeOAuthClientVersion).toBe('2.1.352')
    expect(DEFAULT_CLIENT_VERSIONS.ClaudeApiClientVersion).toBe('2.1.352')
  })

  test('modelPricing supports cacheWrite5m, cacheWrite1h, longPrompt, snake_case gateway overrides, and legacy keys', () => {
    setSessionSettingsCache({
      settings: {
        modelPricing: {
          'claude-sonnet-4-6': {
            input: 2,
            output: 10,
            cacheWrite5m: 2.5,
            cacheWrite1h: 3.5,
            cacheRead: 0.2,
            longPrompt: {
              abovePromptTokens: 100_000,
              input: 4,
              output: 20,
              cache_write_5m: 5,
              cache_write_1h: 7,
              cache_read: 0.4,
            },
          },
          'gateway-custom-model': {
            input_tokens: 1,
            output_tokens: 5,
            promptCacheWriteTokens: 1.25,
            promptCacheReadTokens: 0.1,
          },
        },
      },
      errors: [],
    })

    // Under 100k threshold: uses base configured rates including explicit cacheWrite1h (3.5) and cacheWrite5m (2.5)
    const shortUsage = {
      input_tokens: 10_000,
      output_tokens: 1_000,
      cache_read_input_tokens: 20_000,
      cache_creation_input_tokens: 30_000,
      cache_creation: { ephemeral_1h_input_tokens: 10_000 },
    } as unknown as Usage
    // 10k * 2/M (0.02) + 1k * 10/M (0.01) + 20k * 0.2/M (0.004) + 20k(5m) * 2.5/M (0.05) + 10k(1h) * 3.5/M (0.035) = 0.119
    expect(calculateUSDCost('claude-sonnet-4-6', shortUsage)).toBeCloseTo(
      0.119,
      6,
    )

    // Above 100k threshold: switches to configured longPrompt tier
    const longUsage = {
      input_tokens: 100_000,
      output_tokens: 10_000,
      cache_read_input_tokens: 50_000,
      cache_creation_input_tokens: 20_000,
      cache_creation: { ephemeral_1h_input_tokens: 20_000 },
    } as unknown as Usage
    // 100k * 4/M (0.4) + 10k * 20/M (0.2) + 50k * 0.4/M (0.02) + 20k(1h) * 7/M (0.14) = 0.76
    expect(calculateUSDCost('claude-sonnet-4-6', longUsage)).toBeCloseTo(
      0.76,
      6,
    )

    // Legacy keys on custom gateway model
    const legacyUsage = {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
    } as unknown as Usage
    expect(calculateUSDCost('gateway-custom-model', legacyUsage)).toBeCloseTo(
      1 + 5 + 0.1 + 1.25,
      6,
    )

    const switchFacts = getModelSwitchCacheFacts([], 'claude-sonnet-4-6', 50_000)
    expect(switchFacts.pricing).toBe('configured')
  })

  test('WebSearchTool uses CLAUDE_CODE_WEB_SEARCH_MODEL when set (2.1.349)', async () => {
    const priorModel = process.env.CLAUDE_CODE_WEB_SEARCH_MODEL
    let capturedModel: string | undefined
    const streamSpy = spyOn(
      claudeModule,
      'queryModelWithStreaming',
    ).mockImplementation((params => {
      capturedModel = params.options.model
      return (async function* () {})()
    }) as typeof claudeModule.queryModelWithStreaming)

    try {
      process.env.CLAUDE_CODE_WEB_SEARCH_MODEL = 'claude-haiku-4-5-20251001'
      const state = getDefaultAppState()
      const ctx = {
        options: {
          tools: [],
          mainLoopModel: 'claude-opus-4-6',
          thinkingConfig: { type: 'disabled' },
          isNonInteractiveSession: true,
          agentDefinitions: { activeAgents: [], allAgents: [] },
        },
        getAppState: () => state,
        setAppState: () => {},
        abortController: new AbortController(),
        readFileState: createFileStateCacheWithSizeLimit(10),
        messages: [],
      } as unknown as ToolUseContext

      await WebSearchTool.call(
        { query: 'claude code 2.1.352 changelog' },
        ctx,
        async () => ({ behavior: 'allow', updatedInput: { query: 'test' } }),
        undefined as never,
        undefined,
      )
      expect(capturedModel).toBe('claude-haiku-4-5-20251001')
    } finally {
      streamSpy.mockRestore()
      if (priorModel === undefined) delete process.env.CLAUDE_CODE_WEB_SEARCH_MODEL
      else process.env.CLAUDE_CODE_WEB_SEARCH_MODEL = priorModel
    }
  })
})

describe('#1755 numeric env units, tilde expansion, config backup restore, read-only dir save, and ~ warning', () => {
  test('parseNumericEnvVar and validateBoundedIntEnvVar parse 64k as 64000 and ignore 60s durations (2.1.339)', () => {
    expect(parseNumericEnvVar('64k')).toBe(64_000)
    expect(parseNumericEnvVar('1.5K')).toBe(1_500)
    expect(parseNumericEnvVar('200_000')).toBe(200_000)
    expect(Number.isNaN(parseNumericEnvVar('60s'))).toBe(true)
    expect(Number.isNaN(parseNumericEnvVar('500ms'))).toBe(true)
    expect(Number.isNaN(parseNumericEnvVar('5m'))).toBe(true)

    expect(
      validateBoundedIntEnvVar('CLAUDE_CODE_MAX_OUTPUT_TOKENS', '64k', 32_000, 128_000),
    ).toEqual({ effective: 64_000, status: 'valid' })
    expect(
      validateBoundedIntEnvVar('CLAUDE_CODE_MAX_OUTPUT_TOKENS', '60s', 32_000, 128_000).effective,
    ).toBe(32_000)

    expect(getDefaultBashTimeoutMs({ BASH_DEFAULT_TIMEOUT_MS: '60s' })).toBe(120_000)
    expect(getDefaultBashTimeoutMs({ BASH_DEFAULT_TIMEOUT_MS: '90k' })).toBe(90_000)
    expect(getMaxBashTimeoutMs({ BASH_MAX_TIMEOUT_MS: '10m' })).toBe(600_000)
  })

  test('expands leading ~ in --debug-file=~/... and --plugin-dir=~/... (2.1.339)', () => {
    const priorArgv = process.argv
    try {
      getDebugFilePath.cache.clear?.()
      process.argv = ['node', 'cli.js', '--debug-file=~/my-debug.log']
      expect(getDebugFilePath()).toBe(join(homedir(), 'my-debug.log'))
    } finally {
      process.argv = priorArgv
      getDebugFilePath.cache.clear?.()
    }

    expect(mergePluginDirectories(['~/my-plugin'])).toEqual([
      join(homedir(), 'my-plugin'),
    ])
  })

  test('warns at startup when CLAUDE_CONFIG_DIR starts with unexpanded ~ (2.1.352)', () => {
    const warnings: string[] = []
    expect(
      warnIfUnexpandedClaudeConfigDir(
        { CLAUDE_CONFIG_DIR: '~/.claude-custom' },
        msg => warnings.push(msg),
      ),
    ).toBe(true)
    expect(warnings[0]).toContain('CLAUDE_CONFIG_DIR')
    expect(warnings[0]).toContain('~/.claude-custom')

    expect(
      warnIfUnexpandedClaudeConfigDir(
        { CLAUDE_CONFIG_DIR: '/abs/claude-custom' },
        msg => warnings.push(msg),
      ),
    ).toBe(false)
  })

  test('restores damaged config from newest valid backup under CLAUDE_CODE_RESTORE_CONFIG_FROM_BACKUP in -p mode (2.1.348)', () => {
    const root = mkdtempSync(join(tmpdir(), 'cfg-restore-1755-'))
    const configDir = join(root, '.claude')
    const backupsDir = join(configDir, 'backups')
    mkdirSync(backupsDir, { recursive: true })
    const configFile = join(configDir, '.claude.json')

    // Older valid backup + newer corrupted backup: must skip damaged backup and pick newest good one
    writeFileSync(
      join(backupsDir, '.claude.json.backup.1000'),
      JSON.stringify({ numStartups: 7, theme: 'light' }),
      'utf8',
    )
    writeFileSync(
      join(backupsDir, '.claude.json.backup.2000'),
      '{corrupted-backup',
      'utf8',
    )
    writeFileSync(configFile, '{damaged-primary-json', 'utf8')

    const priorEnv = {
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
      CLAUDE_CODE_RESTORE_CONFIG_FROM_BACKUP:
        process.env.CLAUDE_CODE_RESTORE_CONFIG_FROM_BACKUP,
    }
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.CLAUDE_CODE_RESTORE_CONFIG_FROM_BACKUP = '1'
    setIsInteractive(false)

    try {
      const cfg = _getConfigForTesting(
        configFile,
        () => ({ numStartups: 0, theme: 'dark' }),
        true,
      )
      expect(cfg.numStartups).toBe(7)
      expect(cfg.theme).toBe('light')
      const onDisk = JSON.parse(readFileSync(configFile, 'utf8')) as {
        numStartups?: number
      }
      expect(onDisk.numStartups).toBe(7)
    } finally {
      for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('saves writable config file in-place when its parent directory is read-only (2.1.348)', () => {
    const root = mkdtempSync(join(tmpdir(), 'cfg-rodir-1755-'))
    const roDir = join(root, 'readonly-home')
    mkdirSync(roDir, { recursive: true })
    const configFile = join(roDir, '.claude.json')
    writeFileSync(configFile, JSON.stringify({ numStartups: 1 }), {
      encoding: 'utf8',
      mode: 0o600,
    })
    chmodSync(roDir, 0o555)

    try {
      const ok = saveGlobalConfigFile(configFile, current => ({
        ...current,
        numStartups: (current.numStartups ?? 0) + 1,
      }))
      expect(ok).toBe(true)
      const saved = JSON.parse(readFileSync(configFile, 'utf8')) as {
        numStartups?: number
      }
      expect(saved.numStartups).toBe(2)
    } finally {
      chmodSync(roDir, 0o755)
      rmSync(root, { recursive: true, force: true })
    }
  })
})
