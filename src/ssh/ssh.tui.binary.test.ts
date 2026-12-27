import { describe, expect, it } from 'bun:test'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, join } from 'node:path'

// Opt-in built-binary interactive tmux E2E for `claude ssh` TUI parity (#1805):
//   make build && CLAUDE_SSH_BINARY=$PWD/built-claude \
//     bun test src/ssh/ssh.tui.binary.test.ts
const binary = process.env.CLAUDE_SSH_BINARY

function sse(blocks: Record<string, unknown>[], stop = 'end_turn') {
  const ev = (type: string, data: Record<string, unknown>) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  let out = ev('message_start', {
    message: {
      id: `msg_${Math.random().toString(36).slice(2)}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [],
      stop_reason: null,
      usage: { input_tokens: 120, output_tokens: 45 },
    },
  })
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      out += ev('content_block_start', { index, content_block: { type: 'text', text: '' } })
      out += ev('content_block_delta', { index, delta: { type: 'text_delta', text: String(b.text) } })
    } else if (b.type === 'tool_use') {
      out += ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } })
      out += ev('content_block_delta', {
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) },
      })
    }
    out += ev('content_block_stop', { index })
  })
  out += ev('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 45 } })
  out += ev('message_stop', {})
  return out
}

function tmux(...args: string[]) {
  const res = Bun.spawnSync(['tmux', ...args], { stdout: 'pipe', stderr: 'pipe' })
  return { code: res.exitCode, out: res.stdout.toString(), err: res.stderr.toString() }
}

function capture(session: string) {
  return tmux('capture-pane', '-t', `${session}:0.0`, '-p', '-S', '-120').out
}

async function waitFor(session: string, label: string, fn: (txt: string) => boolean, timeoutMs = 45_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (tmux('has-session', '-t', session).code !== 0) {
      throw new Error(`tmux session ${session} exited unexpectedly while waiting for ${label}`)
    }
    const txt = capture(session)
    if (fn(txt)) return txt
    await Bun.sleep(300)
  }
  throw new Error(`Timed out waiting for ${label} in ${session}\n--- PANE ---\n${capture(session)}`)
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolve(port)))
    })
  })
}

const hasTmux = Bun.spawnSync(['tmux', '-V']).exitCode === 0

describe.skipIf(!binary || process.platform !== 'linux' || !existsSync('/usr/sbin/sshd') || !hasTmux)(
  'claude ssh interactive TUI parity over real sshd (#1805)',
  () => {
    it(
      'renders rich Edit diff dialog, remote /cost and /context, /cd trust prompt, and exits cleanly',
      async () => {
        const realHome = homedir()
        const osUser = userInfo().username
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'ssh-tui-1805-')))
        const localHome = join(root, 'local-home')
        const localConfig = join(localHome, 'config')
        const remoteProject = join(root, 'remote-proj')
        const remoteSubdir = join(remoteProject, 'subdir')
        const sshdDir = join(root, 'sshd')
        const stagedBinDir = join(root, 'bin')
        mkdirSync(localConfig, { recursive: true })
        mkdirSync(remoteSubdir, { recursive: true })
        mkdirSync(sshdDir, { recursive: true })
        mkdirSync(stagedBinDir, { recursive: true })

        const markerFile = join(remoteProject, 'remote-marker.txt')
        writeFileSync(markerFile, 'REMOTE_OK_1806\n')
        Bun.spawnSync(['git', 'init'], { cwd: remoteProject })
        Bun.spawnSync(['git', 'config', 'user.email', 'test@example.com'], { cwd: remoteProject })
        Bun.spawnSync(['git', 'config', 'user.name', 'Test'], { cwd: remoteProject })
        Bun.spawnSync(['git', 'add', 'remote-marker.txt'], { cwd: remoteProject })
        Bun.spawnSync(['git', 'commit', '-m', 'init'], { cwd: remoteProject })

        writeFileSync(
          join(localConfig, 'settings.json'),
          JSON.stringify({ skipDangerousModePermissionPrompt: true }),
        )
        writeFileSync(
          join(localConfig, '.claude.json'),
          JSON.stringify({
            hasCompletedOnboarding: true,
            customApiKeyResponses: { approved: ['sk-fake'], rejected: [] },
            projects: {
              [remoteProject]: { hasTrustDialogAccepted: true },
              [remoteSubdir]: { hasTrustDialogAccepted: true },
              [root]: { hasTrustDialogAccepted: true },
            },
          }),
        )

        const verOut = Bun.spawnSync([binary!, '--version']).stdout.toString().trim()
        const verMatch = /^(\S+)/.exec(verOut)?.[1] ?? ''
        const cacheDirs = [
          verMatch ? join(realHome, '.cache', 'claude-ssh', verMatch) : '',
          verMatch ? join(realHome, '.cache', 'claude-ssh-binaries', verMatch) : '',
        ].filter(Boolean)
        const hadCacheBefore = new Map(cacheDirs.map(d => [d, existsSync(d)]))
        const realClaudeJson = join(realHome, '.claude.json')
        const hadRealClaudeJson = existsSync(realClaudeJson)
        const realClaudeJsonBackup = hadRealClaudeJson ? readFileSync(realClaudeJson) : null

        const placeBin = (dest: string) => {
          try {
            linkSync(binary!, dest)
          } catch {
            copyFileSync(binary!, dest)
          }
          chmodSync(dest, 0o755)
        }
        placeBin(join(stagedBinDir, 'claude'))
        if (verMatch) {
          for (const target of [
            'linux-x64-baseline',
            'linux-x64',
            'linux-arm64',
            'linux-x64-musl',
            'linux-arm64-musl',
          ]) {
            placeBin(join(stagedBinDir, `claude-code-v${verMatch}-${target}`))
          }
        }

        const hostKey = join(sshdDir, 'host_ed25519')
        const clientKey = join(sshdDir, 'client_ed25519')
        const authKeys = join(sshdDir, 'authorized_keys')
        Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', hostKey])
        Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', clientKey])
        writeFileSync(authKeys, readFileSync(`${clientKey}.pub`, 'utf8'))
        chmodSync(authKeys, 0o600)
        chmodSync(clientKey, 0o600)

        const port = await freePort()
        const cfg = join(sshdDir, 'sshd.conf')
        const clientCfg = join(sshdDir, 'client.conf')
        const hostAlias = 'e2e-tui-1805'
        writeFileSync(
          cfg,
          [
            `Port ${port}`,
            'ListenAddress 127.0.0.1',
            `HostKey ${hostKey}`,
            `AuthorizedKeysFile ${authKeys}`,
            `PidFile ${join(sshdDir, 'sshd.pid')}`,
            'UsePAM no',
            'PasswordAuthentication no',
            'PubkeyAuthentication yes',
            'StrictModes no',
            'AllowTcpForwarding yes',
            'AllowStreamLocalForwarding yes',
            'Subsystem sftp internal-sftp',
          ].join('\n') + '\n',
        )
        writeFileSync(
          clientCfg,
          [
            `Host ${hostAlias}`,
            '  HostName 127.0.0.1',
            `  Port ${port}`,
            `  User ${osUser}`,
            `  IdentityFile "${clientKey}"`,
            '  IdentitiesOnly yes',
            '  StrictHostKeyChecking no',
            '  UserKnownHostsFile /dev/null',
            '  ControlMaster auto',
          ].join('\n') + '\n',
        )
        chmodSync(clientCfg, 0o600)

        let editPhase = 0
        const api = Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          async fetch(req) {
            if (!new URL(req.url).pathname.endsWith('/messages')) return Response.json({})
            const body = (await req.json()) as {
              messages: { role: string; content: string | { type: string }[] }[]
            }
            const allText = JSON.stringify(body.messages)
            const last = body.messages.at(-1)!
            const lastBlocks = typeof last.content === 'string' ? [] : last.content
            const hasToolResult = lastBlocks.some(b => b.type === 'tool_result')

            let stream: string
            if (allText.includes('TEST_EDIT_1805')) {
              if (!hasToolResult && editPhase === 0) {
                editPhase = 1
                stream = sse(
                  [{ type: 'tool_use', id: 'tu_read_1', name: 'Read', input: { file_path: markerFile } }],
                  'tool_use',
                )
              } else if (hasToolResult && editPhase === 1) {
                editPhase = 2
                stream = sse(
                  [
                    {
                      type: 'tool_use',
                      id: 'tu_edit_1',
                      name: 'Edit',
                      input: {
                        file_path: markerFile,
                        old_string: 'REMOTE_OK_1806',
                        new_string: 'REMOTE_EDITED_1805',
                      },
                    },
                  ],
                  'tool_use',
                )
              } else {
                stream = sse([{ type: 'text', text: 'EDIT_APPLIED_1805' }])
              }
            } else {
              stream = sse([{ type: 'text', text: 'GENERIC_OK_1805' }])
            }
            return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
          },
        })

        const sshd = Bun.spawn(['/usr/sbin/sshd', '-D', '-e', '-f', cfg], { stdout: 'ignore', stderr: 'pipe' })
        const sess = `cc-ssh-tui-1805-${process.pid}`
        try {
          let ready = false
          for (let i = 0; i < 30; i++) {
            const chk = Bun.spawnSync(['ssh', '-F', clientCfg, '-o', 'BatchMode=yes', hostAlias, 'true'])
            if (chk.exitCode === 0) {
              ready = true
              break
            }
            await Bun.sleep(100)
          }
          expect(ready).toBe(true)

          const cliCmd = [
            `env PATH=${JSON.stringify(`${stagedBinDir}${delimiter}${process.env.PATH ?? '/usr/bin:/bin'}`)}`,
            `HOME=${JSON.stringify(localHome)}`,
            `CLAUDE_CONFIG_DIR=${JSON.stringify(localConfig)}`,
            `CLAUDE_CODE_SSH_CONFIG=${JSON.stringify(clientCfg)}`,
            'IS_SANDBOX=1',
            'ANTHROPIC_API_KEY=sk-fake',
            `ANTHROPIC_BASE_URL=http://127.0.0.1:${api.port}`,
            'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
            'CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL=1',
            'DISABLE_AUTOUPDATER=1',
            JSON.stringify(join(stagedBinDir, 'claude')),
            'ssh',
            hostAlias,
            remoteProject,
          ].join(' ')

          tmux('kill-session', '-t', sess)
          const created = tmux(
            'new-session',
            '-d',
            '-x',
            '120',
            '-y',
            '36',
            '-s',
            sess,
            '-c',
            root,
            `sh -c ${JSON.stringify(`${cliCmd}; ec=$?; echo "__EXIT=$ec__"; sleep 10`)}`,
          )
          expect(created.code).toBe(0)

          await waitFor(
            sess,
            'ready',
            t => {
              if (t.includes('__EXIT=')) throw new Error(`claude ssh exited early:\n${t}`)
              return t.includes(hostAlias) && t.includes('❯')
            },
            60_000,
          )

          tmux('send-keys', '-t', `${sess}:0.0`, '-l', 'TEST_EDIT_1805 update marker')
          tmux('send-keys', '-t', `${sess}:0.0`, 'Enter')
          await waitFor(
            sess,
            'edit-dialog',
            t =>
              t.includes('Edit file') &&
              t.includes('Do you want to make this edit to') &&
              t.includes('REMOTE_EDITED_1805'),
            45_000,
          )

          tmux('send-keys', '-t', `${sess}:0.0`, 'Enter')
          await waitFor(sess, 'edit-applied', t => t.includes('EDIT_APPLIED_1805'), 30_000)
          expect(readFileSync(markerFile, 'utf8')).toContain('REMOTE_EDITED_1805')

          tmux('send-keys', '-t', `${sess}:0.0`, '-l', '/cost')
          tmux('send-keys', '-t', `${sess}:0.0`, 'Enter')
          await waitFor(sess, 'cost', t => t.includes('Total cost:'), 20_000)
          tmux('send-keys', '-t', `${sess}:0.0`, 'Escape')
          await waitFor(sess, 'cost-closed', t => !t.includes('Esc to cancel'), 10_000)

          tmux('send-keys', '-t', `${sess}:0.0`, '-l', '/context')
          tmux('send-keys', '-t', `${sess}:0.0`, 'Enter')
          const ctxPane = await waitFor(
            sess,
            'context',
            t => t.includes('Context Usage') || t.includes('tokens') || t.includes('System prompt'),
            20_000,
          )
          if (ctxPane.includes('Esc to cancel')) {
            tmux('send-keys', '-t', `${sess}:0.0`, 'Escape')
            await waitFor(sess, 'context-closed', t => !t.includes('Esc to cancel'), 10_000)
          }

          tmux('send-keys', '-t', `${sess}:0.0`, '-l', '/cd subdir')
          tmux('send-keys', '-t', `${sess}:0.0`, 'Enter')
          const cdPane = await waitFor(
            sess,
            'cd-or-trust',
            t =>
              t.includes('Trust remote directory') ||
              (t.includes('Changed remote directory to') && t.includes('subdir')),
            20_000,
          )
          if (cdPane.includes('Trust remote directory')) {
            tmux('send-keys', '-t', `${sess}:0.0`, 'Enter')
            await waitFor(
              sess,
              'cd',
              t => t.includes('Changed remote directory to') && t.includes('subdir'),
              20_000,
            )
          }

          tmux('send-keys', '-t', `${sess}:0.0`, '-l', '/exit')
          await Bun.sleep(200)
          tmux('send-keys', '-t', `${sess}:0.0`, 'Enter')
          for (let i = 0; i < 40 && tmux('has-session', '-t', sess).code === 0; i++) {
            await Bun.sleep(250)
          }
          expect(tmux('has-session', '-t', sess).code).not.toBe(0)
        } finally {
          tmux('kill-session', '-t', sess)
          try {
            sshd.kill('SIGTERM')
          } catch {
            // Ignore if sshd already exited during cleanup.
          }
          await Promise.race([sshd.exited.catch(() => {}), Bun.sleep(3_000)])
          api.stop(true)
          rmSync(root, { recursive: true, force: true })
          for (const [d, existed] of hadCacheBefore) {
            if (!existed && existsSync(d)) rmSync(d, { recursive: true, force: true })
          }
          if (hadRealClaudeJson && realClaudeJsonBackup !== null) {
            writeFileSync(realClaudeJson, realClaudeJsonBackup)
          } else if (!hadRealClaudeJson && existsSync(realClaudeJson)) {
            rmSync(realClaudeJson, { force: true })
          }
        }
      },
      120_000,
    )
  },
)
