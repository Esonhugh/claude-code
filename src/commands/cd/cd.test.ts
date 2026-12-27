import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { getEmptyToolPermissionContext } from '../../Tool.js'
import { getCwd } from '../../utils/cwd.js'
import { setCwd } from '../../utils/Shell.js'
import { resetCwdIfOutsideProject } from '../../tools/BashTool/utils.js'
import { call, executeCd } from './cd.js'

const originalCwd = getCwd()
const tempRoot = await mkdtemp(join(tmpdir(), 'cd-command-test-'))
const next = join(tempRoot, 'next')
await mkdir(next, { recursive: true })
const physicalRoot = await realpath(tempRoot)
const physicalNext = await realpath(next)

let cacheClears = 0
let envInvalidations = 0
const hookCalls: Array<{ oldCwd: string; newCwd: string }> = []

try {
  setCwd(physicalRoot)

  assert.equal(executeCd('').message, 'Usage: /cd <path>')
  assert.equal(getCwd(), physicalRoot)

  const changed = executeCd('next', {
    relativeTo: physicalRoot,
    clearCommandCaches: () => {
      cacheClears += 1
    },
    invalidateEnv: () => {
      envInvalidations += 1
    },
    notifyHooks: (oldCwd, newCwd) => {
      hookCalls.push({ oldCwd, newCwd })
    },
  })

  assert.equal(changed.message, `Changed directory to ${physicalNext}`)
  assert.equal(getCwd(), physicalNext)
  assert.equal(cacheClears, 1)
  assert.equal(envInvalidations, 1)
  assert.deepEqual(hookCalls, [{ oldCwd: physicalRoot, newCwd: physicalNext }])

  const quoted = executeCd(`"${physicalRoot}"`, {
    clearCommandCaches: () => {
      cacheClears += 1
    },
    invalidateEnv: () => {
      envInvalidations += 1
    },
    notifyHooks: (oldCwd, newCwd) => {
      hookCalls.push({ oldCwd, newCwd })
    },
  })
  assert.equal(quoted.message, `Changed directory to ${physicalRoot}`)
  assert.equal(getCwd(), physicalRoot)

  assert.match(executeCd(join(physicalRoot, 'missing')).message, /does not exist/)
  assert.equal(getCwd(), physicalRoot)

  let permissionContext = getEmptyToolPermissionContext()
  const commandResult = await call(`'${physicalNext}'`, {
    getAppState: () => ({ toolPermissionContext: permissionContext }) as never,
    setAppState: updater => {
      const nextState = updater({ toolPermissionContext: permissionContext } as never)
      permissionContext = nextState.toolPermissionContext
    },
  } as never)
  assert.equal(commandResult.type, 'text')
  assert.equal(commandResult.value, `Changed directory to ${physicalNext}`)
  assert.deepEqual((permissionContext.additionalWorkingDirectories as Map<string, unknown>).get(physicalNext), {
    path: physicalNext,
    source: 'session',
  })
  assert.equal(getCwd(), physicalNext)
  assert.equal(resetCwdIfOutsideProject(permissionContext), false)
  assert.equal(getCwd(), physicalNext)

  // Remote SSH /cd paths (#1805)
  const makeRemoteState = () => {
    let pc = getEmptyToolPermissionContext()
    return {
      getPermissionContext: () => pc,
      getAppState: () => ({ toolPermissionContext: pc }) as never,
      setAppState: (updater: (prev: { toolPermissionContext: typeof pc }) => { toolPermissionContext: typeof pc }) => {
        pc = updater({ toolPermissionContext: pc }).toolPermissionContext
      },
    }
  }

  // Empty path
  let setCwdCalls = 0
  const emptyRemote = await call('   ', {
    ...makeRemoteState(),
    remoteSessionControl: {
      setCwd: async () => {
        setCwdCalls++
        return { status: 'ok', cwd: '/remote/x', changed: true, transcript_relocated: false }
      },
    },
  } as never)
  assert.deepEqual(emptyRemote, { type: 'text', value: 'Usage: /cd <path>' })
  assert.equal(setCwdCalls, 0)

  // Direct ok
  const okState = makeRemoteState()
  const okRes = await call('subdir', {
    ...okState,
    remoteSessionControl: {
      setCwd: async (p: string) => {
        assert.equal(p, 'subdir')
        return { status: 'ok', cwd: '/remote/subdir', changed: true, transcript_relocated: false }
      },
    },
  } as never)
  assert.deepEqual(okRes, { type: 'text', value: 'Changed remote directory to /remote/subdir' })
  assert.deepEqual(
    (okState.getPermissionContext().additionalWorkingDirectories as Map<string, unknown>).get('/remote/subdir'),
    { path: '/remote/subdir', source: 'session' },
  )

  // needs_trust without requestPrompt
  const noPromptRes = await call('untrusted', {
    ...makeRemoteState(),
    remoteSessionControl: {
      setCwd: async () => ({ status: 'needs_trust', directory: '/remote/untrusted' }),
    },
  } as never)
  assert.deepEqual(noPromptRes, {
    type: 'text',
    value: 'Remote directory /remote/untrusted is not yet trusted. Confirm trust on the remote host before switching.',
  })

  // needs_trust accepted
  const trustCalls: unknown[] = []
  const trustState = makeRemoteState()
  const trustRes = await call('untrusted', {
    ...trustState,
    remoteSessionControl: {
      setCwd: async (p: string, opts?: { trustAccepted?: boolean; trustedDirectory?: string }) => {
        trustCalls.push({ p, opts })
        if (!opts?.trustAccepted) return { status: 'needs_trust', directory: '/remote/untrusted' }
        return { status: 'ok', cwd: '/remote/untrusted', changed: true, transcript_relocated: false }
      },
    },
    requestPrompt: (title: string, summary?: string) => async () => {
      assert.equal(title, 'remote_cd_trust')
      assert.equal(summary, '/remote/untrusted')
      return { prompt_response: 'remote_cd_trust', selected: 'trust' }
    },
  } as never)
  assert.deepEqual(trustRes, { type: 'text', value: 'Changed remote directory to /remote/untrusted' })
  assert.deepEqual(trustCalls, [
    { p: 'untrusted', opts: undefined },
    { p: 'untrusted', opts: { trustAccepted: true, trustedDirectory: '/remote/untrusted' } },
  ])
  assert.equal(
    (trustState.getPermissionContext().additionalWorkingDirectories as Map<string, unknown>).has('/remote/untrusted'),
    true,
  )

  // needs_trust cancelled via selection and via throw
  const cancelRes = await call('untrusted', {
    ...makeRemoteState(),
    remoteSessionControl: {
      setCwd: async () => ({ status: 'needs_trust', directory: '/remote/untrusted' }),
    },
    requestPrompt: () => async () => ({ prompt_response: 'remote_cd_trust', selected: 'cancel' }),
  } as never)
  assert.deepEqual(cancelRes, { type: 'text', value: 'Directory change cancelled.' })

  const throwRes = await call('untrusted', {
    ...makeRemoteState(),
    remoteSessionControl: {
      setCwd: async () => ({ status: 'needs_trust', directory: '/remote/untrusted' }),
    },
    requestPrompt: () => async () => {
      throw new Error('dismissed')
    },
  } as never)
  assert.deepEqual(throwRes, { type: 'text', value: 'Directory change cancelled.' })

  // rejected
  const rejectedRes = await call('missing', {
    ...makeRemoteState(),
    remoteSessionControl: {
      setCwd: async () => ({ status: 'rejected', reason: 'not_found', message: 'No such remote dir' }),
    },
  } as never)
  assert.deepEqual(rejectedRes, { type: 'text', value: 'No such remote dir' })
} finally {
  setCwd(originalCwd)
}

console.log('cd.test.ts passed')
