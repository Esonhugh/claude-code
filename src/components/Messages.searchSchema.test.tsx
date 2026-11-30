import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import React, { createRef } from 'react'
import { z } from 'zod/v4'

const configDir = mkdtempSync(join(tmpdir(), 'messages-search-schema-test-'))
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR
process.env.CLAUDE_CONFIG_DIR = configDir

const { ThemeProvider, render } = await import('../ink.js')
const { default: ScrollBox } = await import('../ink/components/ScrollBox.js')
type ScrollBoxHandle = import('../ink/components/ScrollBox.js').ScrollBoxHandle
type JumpHandle = import('./VirtualMessageList.js').JumpHandle
type Tools = import('../Tool.js').Tools
const { AppStoreContext, getDefaultAppState } = await import('../state/AppState.js')
const { createStore } = await import('../state/store.js')
const { createAssistantMessage, createUserMessage } = await import('../utils/messages.js')
const { Messages } = await import('./Messages.js')

afterAll(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir
  rmSync(configDir, { recursive: true, force: true })
})

class Output extends Writable {
  columns = 80
  rows = 40
  isTTY = false

  _write(_chunk: Buffer, _encoding: BufferEncoding, callback: () => void) {
    callback()
  }
}

const fakeTool = {
  name: 'Fake',
  inputSchema: z.object({}),
  outputSchema: z.object({ out: z.string() }),
  extractSearchText: ({ out }: { out: string }) => out.trim(),
  userFacingName: () => 'Fake',
  renderToolUseMessage: () => null,
  renderToolResultMessage: () => null,
}

async function searchTranscript(
  tool: object,
  toolUseResult: unknown,
  query: string,
): Promise<number> {
  const messages = [
    createUserMessage({ content: 'go' }),
    createAssistantMessage({
      content: [
        { type: 'tool_use', id: 'toolu_fake', name: (tool as { name: string }).name, input: {} },
      ] as never,
    }),
    createUserMessage({
      content: [{ type: 'tool_result', tool_use_id: 'toolu_fake', content: 'ok' }],
      toolUseResult,
    }),
    createAssistantMessage({ content: 'done searchme' }),
  ]
  const stdout = new Output()
  const scrollRef = createRef<ScrollBoxHandle>()
  const jumpRef = createRef<JumpHandle>() as React.RefObject<JumpHandle | null>
  let matches = -1
  const instance = await render(
    <AppStoreContext.Provider value={createStore(getDefaultAppState())}>
      <ThemeProvider>
        <ScrollBox ref={scrollRef} width={80} height={40} flexDirection="column" stickyScroll>
          <Messages
            messages={messages}
            tools={[tool] as unknown as Tools}
            commands={[]}
            verbose
            toolJSX={null}
            toolUseConfirmQueue={[]}
            inProgressToolUseIDs={new Set()}
            isMessageSelectorVisible={false}
            conversationId="test"
            screen="transcript"
            streamingToolUses={[]}
            hideLogo
            isLoading={false}
            scrollRef={scrollRef}
            jumpRef={jumpRef}
            onSearchMatchesChange={count => {
              matches = count
            }}
          />
        </ScrollBox>
      </ThemeProvider>
    </AppStoreContext.Provider>,
    { stdout: stdout as unknown as NodeJS.WriteStream, patchConsole: false, exitOnCtrlC: false },
  )
  try {
    const deadline = performance.now() + 10_000
    while (!jumpRef.current && performance.now() < deadline) await Bun.sleep(10)
    await jumpRef.current!.warmSearchIndex()
    jumpRef.current!.setSearchQuery(query)
    while (matches < 0 && performance.now() < deadline) await Bun.sleep(10)
    return matches
  } finally {
    instance.unmount()
    instance.cleanup()
    stdout.destroy()
  }
}

test('transcript search skips a tool result whose shape fails the tool outputSchema, like official 2.1.329', async () => {
  expect(await searchTranscript(fakeTool, { other: 1 }, 'searchme')).toBe(1)
})

test('fullscreen transcript search finds a search tool result, which official 2.1.329 keeps out of a collapsed group', async () => {
  const searchTool = {
    ...fakeTool,
    name: 'FakeSearch',
    isSearchOrReadCommand: () => ({ isSearch: true, isRead: false }),
  }
  expect(await searchTranscript(searchTool, { out: 'zebra' }, 'zebra')).toBe(1)
})
