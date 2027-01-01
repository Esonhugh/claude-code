import { describe, expect, it } from 'bun:test'
import { BashTool } from '../tools/BashTool/BashTool.js'
import { ExitPlanModeV2Tool } from '../tools/ExitPlanModeTool/ExitPlanModeV2Tool.js'
import { FileEditTool } from '../tools/FileEditTool/FileEditTool.js'
import { createRemoteToolUseConfirm } from './remotePermissionBridge.js'

describe('createRemoteToolUseConfirm', () => {
  it('resolves canonical built-in tool singletons and marks isRemote when local tools list is empty', () => {
    const make = (tool_name: string, input: Record<string, unknown>) =>
      createRemoteToolUseConfirm({
        request: {
          subtype: 'can_use_tool',
          tool_name,
          input,
          tool_use_id: `tu-${tool_name}`,
        },
        requestId: `req-${tool_name}`,
        tools: [],
        respond() {},
        setToolUseConfirmQueue() {},
        setIsLoading() {},
      })

    const edit = make('Edit', { file_path: '/remote/a.ts', old_string: 'a', new_string: 'b' })
    expect(edit.tool).toBe(FileEditTool as unknown as typeof edit.tool)
    expect(edit.isRemote).toBe(true)

    const bash = make('Bash', { command: 'echo hi' })
    expect(bash.tool).toBe(BashTool as unknown as typeof bash.tool)
    expect(bash.isRemote).toBe(true)

    const exitPlan = make('ExitPlanMode', { plan: '# remote plan' })
    expect(exitPlan.tool).toBe(ExitPlanModeV2Tool as unknown as typeof exitPlan.tool)
    expect(exitPlan.isRemote).toBe(true)

    const unknown = make('mcp__srv__custom', { x: 1 })
    expect(unknown.tool.name).toBe('mcp__srv__custom')
    expect(unknown.isRemote).toBe(true)
  })
})
