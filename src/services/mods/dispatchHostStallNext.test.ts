import { expect, spyOn, test } from 'bun:test'
import { dispatchModEvent } from './dispatch.js'

test('a host stall that next() notices before the late timer still gets its time back', async () => {
  const now = performance.now.bind(performance)
  let offset = 0
  const clock = spyOn(performance, 'now').mockImplementation(() => now() + offset)
  try {
    const result = await dispatchModEvent({
      event: 'prompt.edit', input: { text: 'abx' }, budgetMs: 50,
      core: async input => input,
      hooks: [{
        plugin: 'stall', tier: 'user', registration: { id: 1, event: 'prompt.edit', hasCatch: false },
        invoke: async (input, next) => {
          // The host was stalled past the deadline and read this next() call before its late timer.
          offset += 120
          const answer = await next(input) as { text: string }
          await new Promise(resolve => setTimeout(resolve, 5))
          return { ...answer, text: answer.text.toUpperCase() }
        },
      }],
    })
    expect(result).toEqual({ text: 'ABX' })
  } finally {
    clock.mockRestore()
  }
})
