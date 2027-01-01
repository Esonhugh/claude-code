import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, mock } from 'bun:test'
import type { SDKControlRequest, StdoutMessage } from '../entrypoints/sdk/controlTypes.js'
import type { Message } from '../types/message.js'
import { ManagedSSHControlService } from './remoteSSHControl.js'
import type { ToolPermissionContext } from '../Tool.js'

mock.module('./managedSSHPermissions.js', () => {
  const overlay = { permissions: {} as Record<string, string[]> }
  return {
    applySSHPermissionOverlayUpdate(update: { type: string; behavior?: string; rules?: Array<{ toolName: string; ruleContent?: string }> }) {
      if (update.type === 'addRules' && update.behavior) {
        overlay.permissions[update.behavior] = [
          ...(overlay.permissions[update.behavior] ?? []),
          ...(update.rules ?? []).map(rule =>
            rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName,
          ),
        ]
      }
      return overlay
    },
    readSSHPermissionRuntimeState(context: ToolPermissionContext) {
      return {
        overlay,
        rules: [],
        additionalDirectories: Array.from(
          context.additionalWorkingDirectories as unknown as ReadonlyMap<string, unknown>,
        ).map(([, directory]) => directory),
      }
    },
  }
})

const environment = {
  CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
  CLAUDE_CODE_SSH_REMOTE: '1',
  CLAUDE_CODE_SSH_REMOTE_TOKEN: 'session-token',
}
const sessionId = '11111111-1111-4111-8111-111111111111'

function request(
  requestId: string,
  inner: SDKControlRequest['request'],
): SDKControlRequest {
  return { type: 'control_request', request_id: requestId, request: inner }
}

describe('managed SSH print control service', () => {
  it('emits bounded replay chunks before its completion response', () => {
    const output: StdoutMessage[] = []
    const history = [
      {
        type: 'user',
        uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        timestamp: '2026-08-20T00:00:00.000Z',
        message: { role: 'user', content: 'hello' },
      },
    ] as Message[]
    const service = new ManagedSSHControlService({
      environment,
      getHistory: () => history,
      getSessionId: () => sessionId,
      enqueue: message => output.push(message),
    })

    assert.equal(
      service.handleRequest(
        request('history-1', {
          subtype: 'replay_history',
          ssh_remote_token: 'session-token',
        }),
      ),
      true,
    )

    assert.equal(output[0]?.type, 'ssh_history_chunk')
    assert.deepEqual(output[1], {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'history-1',
        response: {
          session_id: sessionId,
          count: 1,
          last_uuid: history[0]?.uuid,
        },
      },
    })
  })

  it('rejects replay before emitting history when capability is invalid', () => {
    const output: StdoutMessage[] = []
    const service = new ManagedSSHControlService({
      environment,
      getHistory: () => {
        throw new Error('history must not be read')
      },
      getSessionId: () => sessionId,
      enqueue: message => output.push(message),
    })

    service.handleRequest(
      request('history-1', {
        subtype: 'replay_history',
        ssh_remote_token: 'wrong-token',
      }),
    )

    assert.equal(output.length, 1)
    assert.equal(output[0]?.type, 'control_response')
    assert.equal(
      output[0]?.type === 'control_response' && output[0].response.subtype,
      'error',
    )
  })

  it('reads and updates SSH permission overlay through capability-gated control requests', () => {
    const output: StdoutMessage[] = []
    let context: ToolPermissionContext = {
      mode: 'default',
      additionalWorkingDirectories: new Map(),
      alwaysAllowRules: {},
      alwaysDenyRules: {},
      alwaysAskRules: {},
      isBypassPermissionsModeAvailable: false,
    }
    const service = new ManagedSSHControlService({
      environment,
      getHistory: () => [],
      getSessionId: () => sessionId,
      enqueue: message => output.push(message),
      getToolPermissionContext: () => context,
      setAppState: updater => {
        const next = updater({ toolPermissionContext: context } as never)
        context = next.toolPermissionContext
      },
    })

    const handled = service.handleRequest(
      request('permissions-1', {
        subtype: 'ssh_update_permissions',
        ssh_remote_token: 'session-token',
        update: {
          type: 'addRules',
          behavior: 'allow',
          rules: [{ toolName: 'Read', ruleContent: '//tmp/**' }],
        },
      }),
    )

    assert.equal(handled, true)
    assert.deepEqual(context.alwaysAllowRules.sshOverlay, ['Read(//tmp/**)'])
    const response = output.at(-1)
    assert.equal(response?.type, 'control_response')
    assert.equal(
      response?.type === 'control_response' && response.response.subtype,
      'success',
    )
  })

  it('rejects missing workspace directories on the managed SSH remote', async () => {
    const output: StdoutMessage[] = []
    let context: ToolPermissionContext = {
      mode: 'default',
      additionalWorkingDirectories: new Map(),
      alwaysAllowRules: {},
      alwaysDenyRules: {},
      alwaysAskRules: {},
      isBypassPermissionsModeAvailable: false,
    }
    const service = new ManagedSSHControlService({
      environment,
      getHistory: () => [],
      getSessionId: () => sessionId,
      enqueue: message => output.push(message),
      getToolPermissionContext: () => context,
      setAppState: updater => {
        const next = updater({ toolPermissionContext: context } as never)
        context = next.toolPermissionContext
      },
    })

    service.handleRequest(
      request('permissions-missing-directory', {
        subtype: 'ssh_update_permissions',
        ssh_remote_token: 'session-token',
        update: {
          type: 'addDirectories',
          directories: ['/definitely-missing-managed-ssh-directory'],
        },
      }),
    )
    await new Promise(resolve => setTimeout(resolve, 50))

    assert.equal(context.additionalWorkingDirectories.size, 0)
    assert.equal(output.length, 1)
    assert.equal(
      output[0]?.type === 'control_response' && output[0].response.subtype,
      'error',
    )
    assert.match(
      output[0]?.type === 'control_response' &&
        output[0].response.subtype === 'error'
        ? output[0].response.error
        : '',
      /was not found/,
    )
  })

  it('accepts workspace directories that exist on the managed SSH remote', async () => {
    const remoteDirectory = await mkdtemp(
      join(tmpdir(), 'managed-ssh-remote-directory-'),
    )
    try {
      const output: StdoutMessage[] = []
      let context: ToolPermissionContext = {
        mode: 'default',
        additionalWorkingDirectories: new Map(),
        alwaysAllowRules: {},
        alwaysDenyRules: {},
        alwaysAskRules: {},
        isBypassPermissionsModeAvailable: false,
      }
      const service = new ManagedSSHControlService({
        environment,
        getHistory: () => [],
        getSessionId: () => sessionId,
        enqueue: message => output.push(message),
        getToolPermissionContext: () => context,
        setAppState: updater => {
          const next = updater({ toolPermissionContext: context } as never)
          context = next.toolPermissionContext
        },
      })

      service.handleRequest(
        request('permissions-remote-directory', {
          subtype: 'ssh_update_permissions',
          ssh_remote_token: 'session-token',
          update: {
            type: 'addDirectories',
            directories: [`${remoteDirectory}/`],
          },
        }),
      )
      await new Promise(resolve => setTimeout(resolve, 50))

      assert.equal(output.length, 1)
      assert.equal(
        output[0]?.type === 'control_response' && output[0].response.subtype,
        'success',
      )
      assert.equal(
        (
          context.additionalWorkingDirectories as unknown as Map<string, unknown>
        ).has(remoteDirectory),
        true,
      )
    } finally {
      await rm(remoteDirectory, { recursive: true, force: true })
    }
  })

  it('rejects SSH permission overlay requests without a valid capability', () => {
    const output: StdoutMessage[] = []
    const setAppState = mock(() => {})
    const service = new ManagedSSHControlService({
      environment,
      getHistory: () => [],
      getSessionId: () => sessionId,
      enqueue: message => output.push(message),
      getToolPermissionContext: () => ({
        mode: 'default',
        additionalWorkingDirectories: new Map(),
        alwaysAllowRules: {},
        alwaysDenyRules: {},
        alwaysAskRules: {},
        isBypassPermissionsModeAvailable: false,
      }),
      setAppState,
    })

    service.handleRequest(
      request('permissions-2', {
        subtype: 'ssh_update_permissions',
        ssh_remote_token: 'wrong-token',
        update: {
          type: 'addRules',
          behavior: 'allow',
          rules: [{ toolName: 'Read' }],
        },
      }),
    )

    assert.equal(setAppState.mock.calls.length, 0)
    assert.equal(
      output[0]?.type === 'control_response' && output[0].response.subtype,
      'error',
    )
  })

  it('cancels one file request without emitting its late response', async () => {
    const output: StdoutMessage[] = []
    let observedAbort = false
    const service = new ManagedSSHControlService({
      environment,
      getHistory: () => [],
      getSessionId: () => sessionId,
      enqueue: message => output.push(message),
      queryFileSuggestions: (_request, dependencies) =>
        new Promise(resolve => {
          dependencies.signal?.addEventListener(
            'abort',
            () => {
              observedAbort = true
              resolve({ items: [], incomplete: false })
            },
            { once: true },
          )
        }),
    })

    service.handleRequest(
      request('suggest-1', {
        subtype: 'ssh_file_suggestions',
        version: 1,
        query: 'src',
        mode: 'fuzzy',
        limit: 10,
        ssh_remote_token: 'session-token',
      }),
    )
    assert.equal(service.cancel('suggest-1'), true)
    await new Promise(resolve => setImmediate(resolve))

    assert.equal(observedAbort, true)
    assert.deepEqual(output, [])
  })

  it('routes ssh_list_tree, ssh_read_file, and ssh_upload_file with capability token checks', async () => {
    const output: StdoutMessage[] = []
    const service = new ManagedSSHControlService({
      environment,
      getHistory: () => [],
      getSessionId: () => sessionId,
      enqueue: message => output.push(message),
      queryWorkspaceTree: async req => ({
        entries: [{ name: req.dir ? 'child.ts' : 'src', type: req.dir ? 'file' : 'directory' }],
        truncated: false,
      }),
      readFileSlice: async req => ({
        size: 5,
        offset: req.offset ?? 0,
        data_base64: Buffer.from('hello').toString('base64'),
        eof: true,
        resolved_path: req.path,
      }),
      uploadFileChunk: async req => ({
        path: `/remote/uploads/${req.name}`,
        name: req.name,
        size: req.total_size,
      }),
    })

    assert.equal(
      service.handleRequest(
        request('tree-1', { subtype: 'ssh_list_tree', version: 1, dir: '', ssh_remote_token: 'session-token' }),
      ),
      true,
    )
    assert.equal(
      service.handleRequest(
        request('read-1', { subtype: 'ssh_read_file', version: 1, path: '/remote/a.ts', ssh_remote_token: 'session-token' }),
      ),
      true,
    )
    assert.equal(
      service.handleRequest(
        request('upload-1', {
          subtype: 'ssh_upload_file',
          version: 1,
          name: 'note.txt',
          chunk_base64: Buffer.from('ok').toString('base64'),
          offset: 0,
          total_size: 2,
          ssh_remote_token: 'session-token',
        }),
      ),
      true,
    )
    // Wrong token must fail with error control_response
    assert.equal(
      service.handleRequest(
        request('tree-bad', { subtype: 'ssh_list_tree', version: 1, dir: '', ssh_remote_token: 'wrong' }),
      ),
      true,
    )
    await new Promise(resolve => setImmediate(resolve))

    const byId = new Map(
      output
        .filter((m): m is Extract<StdoutMessage, { type: 'control_response' }> => m.type === 'control_response')
        .map(m => [m.response.request_id, m.response]),
    )
    assert.equal(byId.get('tree-1')?.subtype, 'success')
    assert.equal(byId.get('read-1')?.subtype, 'success')
    assert.equal(byId.get('upload-1')?.subtype, 'success')
    assert.equal(byId.get('tree-bad')?.subtype, 'error')
  })

  it('rejects ssh_agent_transcript, ssh_agent_issuers, and ssh_fork_session without valid capability token', async () => {
    const output: StdoutMessage[] = []
    const service = new ManagedSSHControlService({
      environment,
      getHistory: () => [],
      getSessionId: () => sessionId,
      enqueue: message => output.push(message),
    })

    assert.equal(
      service.handleRequest(
        request('ag-1', {
          subtype: 'ssh_agent_transcript',
          version: 1,
          agent_id: 'a1',
          ssh_remote_token: 'bad',
        }),
      ),
      true,
    )
    assert.equal(
      service.handleRequest(
        request('iss-1', {
          subtype: 'ssh_agent_issuers',
          version: 1,
          ssh_remote_token: 'bad',
        }),
      ),
      true,
    )
    assert.equal(
      service.handleRequest(
        request('fork-1', {
          subtype: 'ssh_fork_session',
          version: 1,
          ssh_remote_token: 'bad',
        }),
      ),
      true,
    )
    await new Promise(resolve => setImmediate(resolve))

    const byId = new Map(
      output
        .filter((m): m is Extract<StdoutMessage, { type: 'control_response' }> => m.type === 'control_response')
        .map(m => [m.response.request_id, m.response]),
    )
    assert.equal(byId.get('ag-1')?.subtype, 'error')
    assert.equal(byId.get('iss-1')?.subtype, 'error')
    assert.equal(byId.get('fork-1')?.subtype, 'error')
  })
})
