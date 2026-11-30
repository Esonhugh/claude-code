import { afterEach, expect, mock, spyOn, test } from 'bun:test'

const operations = await import('./pluginOperations.js')
mock.module('./pluginOperations.js', () => ({
  ...operations,
  installPluginOp: async () => ({ success: true, message: 'Successfully installed plugin: p@m (scope: user)', pluginId: 'p@m', scope: 'user' }),
}))

const { installPlugin } = await import('./pluginCliCommands.js')
const isTTY = process.stdout.isTTY

afterEach(() => {
  process.stdout.isTTY = isTTY
  mock.restore()
})

test('off a terminal the install progress line is left unended like official 2.1.329', async () => {
  process.stdout.isTTY = false
  let out = ''
  spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    out += chunk
    return true
  }) as typeof process.stdout.write)
  spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    out += `${args.join(' ')}\n`
  })
  spyOn(process, 'exit').mockImplementation((() => {
    throw new Error('exit')
  }) as typeof process.exit)
  await installPlugin('p@m').catch(() => {})
  expect(out).toStartWith('Installing plugin "p@m"...✔ Successfully installed plugin: p@m (scope: user)\n')
})
