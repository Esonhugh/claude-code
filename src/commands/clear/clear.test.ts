import { expect, mock, test } from 'bun:test'

const titles: Array<[string, string]> = []
const order: string[] = []
const sessionStorage = await import('../../utils/sessionStorage.js')
const conversation = await import('./conversation.js')
mock.module('../../utils/sessionStorage.js', () => ({
  ...sessionStorage,
  getTranscriptPath: () => '/tmp/old.jsonl',
  saveCustomTitle: async (sessionId: string, title: string) => {
    titles.push([sessionId, title])
    order.push('title')
  },
}))
mock.module('./conversation.js', () => ({
  ...conversation,
  clearConversation: async () => {
    order.push('clear')
  },
}))

const { getSessionId } = await import('../../bootstrap/state.js')
const { call } = await import('./clear.js')
const clear = (await import('./index.js')).default

test('/clear <name> names the session being left, like 2.1.311, once it is left', async () => {
  const oldSession = getSessionId()
  expect(await call('  Foo Bar ', {} as never)).toEqual({ type: 'text', value: '' })
  expect(titles).toEqual([[oldSession, 'Foo Bar']])
  expect(order).toEqual(['clear', 'title'])

  await call('', {} as never)
  expect(titles).toHaveLength(1)
  expect(clear.argumentHint).toBe('[name]')
  expect(clear.supportsNonInteractive).toBe(true)
})

test('remote /clear delegates to remoteSessionControl.clearConversation without local clear or title writes (#1805)', async () => {
  const beforeTitles = titles.length
  const beforeOrders = order.length
  const remoteCalls: Array<string | undefined> = []
  const remoteContext = {
    remoteSessionControl: {
      clearConversation: async (name?: string) => {
        remoteCalls.push(name)
      },
    },
  } as never

  expect(await call('   ', remoteContext)).toEqual({ type: 'text', value: '' })
  expect(await call('  SavedName  ', remoteContext)).toEqual({ type: 'text', value: '' })
  expect(remoteCalls).toEqual([undefined, 'SavedName'])
  expect(titles).toHaveLength(beforeTitles)
  expect(order).toHaveLength(beforeOrders)
})
