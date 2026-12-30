import assert from 'node:assert/strict'

import {
  ALL_AGENT_DISALLOWED_TOOLS,
  ASYNC_AGENT_ALLOWED_TOOLS,
} from '../../constants/tools.js'
import type { Tools } from '../../Tool.js'
import { MonitorTool } from '../MonitorTool/MonitorTool.js'
import { SCHEDULE_WAKEUP_TOOL_NAME } from '../ScheduleWakeupTool/prompt.js'
import { SEND_MESSAGE_TOOL_NAME } from '../SendMessageTool/constants.js'
import { TASK_STOP_TOOL_NAME } from '../TaskStopTool/prompt.js'
import { TERMINAL_TOOL_NAME } from '../TerminalTool/prompt.js'
import { filterToolsForAgent } from './agentToolUtils.js'

// Official 2.1.311 gives every subagent kind Monitor, SendMessage and TaskStop.
const names = [MonitorTool.name, SEND_MESSAGE_TOOL_NAME, TASK_STOP_TOOL_NAME]
for (const name of names) {
  assert.equal(ASYNC_AGENT_ALLOWED_TOOLS.has(name), true, name)
  assert.equal(ALL_AGENT_DISALLOWED_TOOLS.has(name), false, name)
}
const tools = names.map(name => ({ name })) as unknown as Tools
for (const isAsync of [false, true]) {
  for (const isBuiltIn of [false, true]) {
    assert.deepEqual(
      filterToolsForAgent({ tools, isBuiltIn, isAsync }).map(t => t.name),
      names,
    )
  }
}

// Official 2.1.311 keeps ScheduleWakeup (the /loop pacer) on the main thread only.
assert.equal(ALL_AGENT_DISALLOWED_TOOLS.has(SCHEDULE_WAKEUP_TOOL_NAME), true)

// Fork-only Terminal: background subagents get it too, so a subagent asked to
// drive a terminal does not fall back to a skill after ToolSearch finds nothing.
assert.equal(ASYNC_AGENT_ALLOWED_TOOLS.has(TERMINAL_TOOL_NAME), true)

// SQLite memory tools: async/background workers keep Recall only (Remember holds
// both remember and forget and does unlocked MEMORY.md index writes). Foreground
// agents keep both unless blocked by their own disallowedTools.
import { RECALL_TOOL_NAME } from '../RecallTool/constants.js'
import { REMEMBER_TOOL_NAME } from '../RememberTool/constants.js'
import { EXPLORE_AGENT } from './built-in/exploreAgent.js'
import { PLAN_AGENT } from './built-in/planAgent.js'
import { VERIFICATION_AGENT } from './built-in/verificationAgent.js'

assert.equal(ASYNC_AGENT_ALLOWED_TOOLS.has(RECALL_TOOL_NAME), true, 'Recall in ASYNC_AGENT_ALLOWED_TOOLS')
assert.equal(ASYNC_AGENT_ALLOWED_TOOLS.has(REMEMBER_TOOL_NAME), false, 'Remember excluded from ASYNC_AGENT_ALLOWED_TOOLS')
const memTools = [{ name: RECALL_TOOL_NAME }, { name: REMEMBER_TOOL_NAME }] as unknown as Tools
assert.deepEqual(
  filterToolsForAgent({ tools: memTools, isBuiltIn: false, isAsync: true }).map(t => t.name),
  [RECALL_TOOL_NAME],
)
assert.deepEqual(
  filterToolsForAgent({ tools: memTools, isBuiltIn: false, isAsync: false }).map(t => t.name),
  [RECALL_TOOL_NAME, REMEMBER_TOOL_NAME],
)
for (const agent of [EXPLORE_AGENT, PLAN_AGENT, VERIFICATION_AGENT]) {
  assert.equal(agent.disallowedTools?.includes(REMEMBER_TOOL_NAME), true, `${agent.agentType} blocks Remember`)
  assert.equal(agent.disallowedTools?.includes(RECALL_TOOL_NAME), false, `${agent.agentType} allows Recall`)
}

console.log('agentToolUtils.officialTools.test.ts passed')
