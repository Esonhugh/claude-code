import { describe, expect, test } from 'bun:test'
import reconnect from './index.js'

describe('/reconnect command (#1805)', () => {
  test('reports that it is only available in SSH remote sessions when remoteSessionControl is absent', async () => {
    if (reconnect.type !== 'local') throw new Error('expected local command')
    const mod = await reconnect.load()
    const result = await mod.call('', {} as never)
    expect(result).toEqual({
      type: 'text',
      value: '/reconnect is only available in SSH remote sessions.',
    })
  })

  test('returns the message from remoteSessionControl.reconnect() for both ok and failure outcomes', async () => {
    if (reconnect.type !== 'local') throw new Error('expected local command')
    const mod = await reconnect.load()
    expect(
      await mod.call('', {
        remoteSessionControl: {
          reconnect: async () => ({ ok: true, message: 'Reconnected to dev-box.' }),
        },
      } as never),
    ).toEqual({
      type: 'text',
      value: 'Reconnected to dev-box.',
    })

    expect(
      await mod.call('', {
        remoteSessionControl: {
          reconnect: async () => ({ ok: false, message: 'Reconnect failed: exit 255' }),
        },
      } as never),
    ).toEqual({
      type: 'text',
      value: 'Reconnect failed: exit 255',
    })
  })
})
