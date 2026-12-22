import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { CODE_MODE_ENV, getWebCodeModeRefusal } from '../tools/REPLTool/codeModeGate.js'
import { createServerLogger } from '../server/serverLog.js'
import { SessionManager } from '../server/sessionManager.js'
import type { ServerBackend } from '../server/types.js'
import { COOKIE_NAME, signCookie } from './auth.js'
import { startWebServer } from './webServer.js'

const savedEnv = process.env[CODE_MODE_ENV]
const tempDirs: string[] = []

afterEach(() => {
  if (savedEnv === undefined) delete process.env[CODE_MODE_ENV]
  else process.env[CODE_MODE_ENV] = savedEnv
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Web / Desktop Code Mode refusal', () => {
  test('allows unset, empty, and explicit falsy values', () => {
    expect(getWebCodeModeRefusal({})).toBeNull()
    expect(getWebCodeModeRefusal({ [CODE_MODE_ENV]: '' })).toBeNull()
    expect(getWebCodeModeRefusal({ [CODE_MODE_ENV]: '0' })).toBeNull()
    expect(getWebCodeModeRefusal({ [CODE_MODE_ENV]: 'false' })).toBeNull()
    expect(
      getWebCodeModeRefusal(
        { [CODE_MODE_ENV]: '0' },
        { [CODE_MODE_ENV]: '1' },
      ),
    ).toBeNull()
  })

  test('refuses truthy or invalid non-falsy values in env or settings.env', () => {
    for (const val of ['1', 'true', 'yes', '2']) {
      const msg = getWebCodeModeRefusal({ [CODE_MODE_ENV]: val })
      expect(msg).not.toBeNull()
      expect(msg).toContain('Code Mode (experimental) is not supported in claude web or Desktop yet')
      expect(msg).toContain(CODE_MODE_ENV)
    }
    const fromSettings = getWebCodeModeRefusal({}, { [CODE_MODE_ENV]: '1' })
    expect(fromSettings).not.toBeNull()
    expect(fromSettings).toContain('claude web or Desktop')
  })

  test('POST /api/sessions rejects session creation with 400 when Code Mode is enabled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-codemode-refusal-'))
    tempDirs.push(dir)
    let created = 0
    const backend: ServerBackend = {
      spawn: () => {
        created++
        throw new Error('should not spawn when Code Mode is refused')
      },
    }
    const server = startWebServer(
      {
        host: '127.0.0.1',
        port: 0,
        workspace: dir,
        uploadsDir: dir,
        configDir: dir,
        token: 'test-token',
        cookieKey: Buffer.alloc(32, 1),
      },
      new SessionManager(backend),
      new Map(),
      createServerLogger({ write: () => {} }),
    )
    try {
      process.env[CODE_MODE_ENV] = '1'
      const origin = `http://127.0.0.1:${server.port}`
      const cookie = `${COOKIE_NAME}=${signCookie(Buffer.alloc(32, 1))}`
      const res = await fetch(`${origin}/api/sessions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie,
          origin,
        },
        body: JSON.stringify({}),
      })
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error?: string }
      expect(body.error).toContain('Code Mode (experimental) is not supported in claude web or Desktop yet')
      expect(created).toBe(0)
    } finally {
      server.stop(true)
    }
  })
})
