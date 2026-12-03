import { expect, test } from 'bun:test'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const repoRoot = resolve(import.meta.dir, '../../..')
const cliCommandsModule = join(repoRoot, 'src/services/plugins/pluginCliCommands.ts')
const stateModule = join(repoRoot, 'src/bootstrap/state.ts')

function setupCommandMarketplace(home: string, command: string) {
  const configDir = join(home, 'config')
  const pluginsDir = join(configDir, 'plugins')
  const mktDir = join(home, 'mkt')
  const pluginSrc = join(home, 'plugin-src')
  const cwdDir = join(home, 'work')
  mkdirSync(join(mktDir, '.claude-plugin'), { recursive: true })
  mkdirSync(join(pluginSrc, '.claude-plugin'), { recursive: true })
  mkdirSync(pluginsDir, { recursive: true })
  mkdirSync(cwdDir, { recursive: true })

  writeFileSync(
    join(pluginSrc, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'cmdp', version: '1.0.0', description: 'test' }),
  )
  const writeCatalog = (cmd: string) => {
    writeFileSync(
      join(mktDir, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'cmkt',
        owner: { name: 't' },
        plugins: [
          {
            name: 'cmdp',
            source: { source: 'command', command: cmd, mode: 'copy' },
          },
        ],
      }),
    )
  }
  writeCatalog(command)
  writeFileSync(
    join(pluginsDir, 'known_marketplaces.json'),
    JSON.stringify({
      cmkt: {
        source: { source: 'directory', path: mktDir },
        installLocation: mktDir,
        lastUpdated: new Date(0).toISOString(),
      },
    }),
  )
  return { configDir, cwdDir, pluginSrc, writeCatalog }
}

async function runCliInPty({
  home,
  configDir,
  cwdDir,
  op,
  json = false,
  yes = false,
  answer,
}: {
  home: string
  configDir: string
  cwdDir: string
  op: 'install' | 'update'
  json?: boolean
  yes?: boolean
  answer?: string
}): Promise<{ code: number; stdout: string; stderr: string }> {
  const errFile = join(home, `stderr-${op}-${Date.now()}-${Math.random()}.txt`)
  const script = [
    `globalThis.MACRO = { VERSION: 'test' };`,
    `const state = await import(${JSON.stringify(stateModule)});`,
    `state.setOriginalCwd(${JSON.stringify(cwdDir)});`,
    `state.setCwdState(${JSON.stringify(cwdDir)});`,
    `const cli = await import(${JSON.stringify(cliCommandsModule)});`,
    op === 'install'
      ? `await cli.installPlugin('cmdp@cmkt', 'user', { yes: ${yes}, json: ${json} });`
      : `await cli.updatePluginCli('cmdp@cmkt', 'user', { yes: ${yes}, json: ${json} });`,
  ].join('\n')

  let ptyOut = ''
  let sent = false
  const proc = Bun.spawn(
    [
      'sh',
      '-c',
      `exec 2>"$CASE_ERR"; exec "$BUN_BIN" -e "$CASE_SCRIPT"`,
    ],
    {
      cwd: cwdDir,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: home,
        TERM: 'dumb',
        CLAUDE_CONFIG_DIR: configDir,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        ANTHROPIC_API_KEY: 'sk-ant-test-placeholder',
        BUN_BIN: process.execPath,
        CASE_ERR: errFile,
        CASE_SCRIPT: script,
      },
      terminal: {
        cols: 120,
        rows: 40,
        data(term, chunk) {
          ptyOut += Buffer.from(chunk).toString('utf8')
          if (
            answer !== undefined &&
            !sent &&
            ptyOut.includes('Run this command now? [y/N] ')
          ) {
            sent = true
            term.write(answer)
          }
        },
      },
    },
  )

  const code = await proc.exited
  const stderr = readFileSync(errFile, 'utf8')
  return { code, stdout: ptyOut.replaceAll('\r\n', '\n'), stderr }
}

test('install PTY decline uses official prompt and outputs Aborted. on stdout', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cmd-inst-human-')))
  try {
    const marker = join(home, 'ran.txt')
    const { configDir, cwdDir } = setupCommandMarketplace(
      home,
      `touch ${JSON.stringify(marker)} && echo ${JSON.stringify(join(home, 'plugin-src'))}`,
    )

    const res = await runCliInPty({
      home,
      configDir,
      cwdDir,
      op: 'install',
      json: false,
      answer: 'n\n',
    })
    expect(res.code).toBe(1)
    expect(res.stdout).toContain('Run this command now? [y/N] ')
    expect(res.stdout.trimEnd().split('\n').at(-1)).toBe('Aborted.')
    expect(res.stderr).toBe('')
    expect(() => readFileSync(marker)).toThrow()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}, 60000)

test('install --json PTY decline emits Aborted. with command_source_declined', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cmd-inst-json-')))
  try {
    const pluginSrc = join(home, 'plugin-src')
    const { configDir, cwdDir } = setupCommandMarketplace(
      home,
      `printf '%s\\n' ${JSON.stringify(pluginSrc)}`,
    )

    const res = await runCliInPty({
      home,
      configDir,
      cwdDir,
      op: 'install',
      json: true,
      answer: 'n\n',
    })
    expect(res.code).toBe(1)
    expect(res.stdout).toContain('Run this command now? [y/N] ')
    const jsonLine = res.stdout.trimEnd().split('\n').at(-1) ?? ''
    const parsed = JSON.parse(jsonLine)
    expect(parsed).toMatchObject({
      command: 'install',
      outcome: 'failed',
      plugin: 'cmdp@cmkt',
      scope: 'user',
      message: 'Aborted.',
      failureCode: 'command_source_declined',
      shownCommand: {
        kind: 'command_source',
        pluginId: 'cmdp@cmkt',
      },
    })
    expect(res.stderr).toBe('')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}, 60000)

test('update PTY decline prints Aborted \u2014 the command was not run. on stderr and JSON', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cmd-upd-')))
  try {
    const pluginSrc = join(home, 'plugin-src')
    const { configDir, cwdDir, writeCatalog } = setupCommandMarketplace(
      home,
      `printf '%s\\n' ${JSON.stringify(pluginSrc)}`,
    )

    const installed = await runCliInPty({
      home,
      configDir,
      cwdDir,
      op: 'install',
      yes: true,
    })
    expect(installed.code).toBe(0)

    writeCatalog(`echo CHANGED && printf '%s\\n' ${JSON.stringify(pluginSrc)}`)

    const human = await runCliInPty({
      home,
      configDir,
      cwdDir,
      op: 'update',
      json: false,
      answer: 'n\n',
    })
    expect(human.code).toBe(1)
    expect(human.stdout).toContain('Run this command now? [y/N] ')
    expect(human.stderr).toBe('Aborted \u2014 the command was not run.\n')

    const withJson = await runCliInPty({
      home,
      configDir,
      cwdDir,
      op: 'update',
      json: true,
      answer: 'n\n',
    })
    expect(withJson.code).toBe(1)
    expect(withJson.stdout).toContain('Run this command now? [y/N] ')
    const jsonLine =
      withJson.stdout
        .split('\n')
        .find(line => line.startsWith('{"command":"update"')) ?? ''
    const parsed = JSON.parse(jsonLine)
    expect(parsed).toMatchObject({
      command: 'update',
      outcome: 'failed',
      plugin: 'cmdp@cmkt',
      message: 'Aborted \u2014 the command was not run.',
      failureCode: 'command_source_refused',
      shownCommand: {
        kind: 'command_source',
        pluginId: 'cmdp@cmkt',
      },
    })
    expect(parsed.pluginId).toBeUndefined()
    expect(withJson.stderr).toBe('Aborted \u2014 the command was not run.\n')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}, 60000)
