import { z } from 'zod/v4'
import { ALL_MCP_SERVER_EVENTS } from '../../services/mcp/client.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { spawnShellTask } from '../../tasks/LocalShellTask/LocalShellTask.js'
import { killTask } from '../../tasks/LocalShellTask/killShellTasks.js'
import { spawnMonitorMcpTask } from '../../tasks/MonitorMcpTask/MonitorMcpTask.js'
import { formatDuration } from '../../utils/format.js'
import { lazySchema } from '../../utils/lazySchema.js'
import {
  allowedDomainsInputField,
  commandNetworkLists,
  takeCommandNetworkLists,
  validateAllowedDomains,
} from '../../utils/sandbox/commandNetworkLists.js'
import { exec } from '../../utils/Shell.js'
import { bashToolHasPermission } from '../BashTool/bashPermissions.js'
import { shouldUseSandbox } from '../BashTool/shouldUseSandbox.js'
import { createMonitorEventStream } from './monitorEvents.js'
import {
  buildMonitorExpiryMessage,
  DEFAULT_MONITOR_TIMEOUT_MS,
  getMonitorPrompt,
  getMonitorTimeoutCapMs,
  MAX_MONITOR_TIMEOUT_MS,
  MONITOR_COMMAND_DESCRIPTION,
  MONITOR_DESCRIPTION_FIELD,
  MONITOR_MCP_SERVER_DESCRIPTION,
  MONITOR_TOOL_NAME,
  resolveMcpMonitorTimeoutMs,
} from './prompt.js'
import { renderToolResultMessage, renderToolUseMessage } from './UI.js'

const mcpEventEnum = z.enum(ALL_MCP_SERVER_EVENTS)

const inputSchema = lazySchema(() =>
  z
    .strictObject({
      description: z.string().describe(MONITOR_DESCRIPTION_FIELD),
      timeout_ms: z
        .number()
        .min(1000)
        .max(
          MAX_MONITOR_TIMEOUT_MS,
          `timeout_ms must be ≤ ${MAX_MONITOR_TIMEOUT_MS}`,
        )
        .optional()
        .describe(
          `Kill the monitor after this deadline. Default ${DEFAULT_MONITOR_TIMEOUT_MS}ms (or no timeout on Desktop for mcp_server subscriptions). Shell deadlines above ${getMonitorTimeoutCapMs()}ms are capped to ${getMonitorTimeoutCapMs()}ms. You are notified at expiry and can re-arm.`,
        ),
      command: z
        .string()
        .refine(command => command.trim() !== '', 'command must not be empty')
        .optional()
        .describe(MONITOR_COMMAND_DESCRIPTION),
      mcp_server: z
        .string()
        .refine(
          server => server.trim() !== '',
          'mcp_server must not be empty',
        )
        .optional()
        .describe(MONITOR_MCP_SERVER_DESCRIPTION),
      resource_uris: z
        .array(z.string().min(1))
        .optional()
        .describe('Optional MCP resource URIs to subscribe to on mcp_server.'),
      events: z
        .array(mcpEventEnum)
        .optional()
        .describe('Optional subset of MCP server events to deliver.'),
      ...allowedDomainsInputField(),
    })
    .superRefine((val, ctx) => {
      const hasCommand = val.command !== undefined
      const hasMcpServer = val.mcp_server !== undefined
      if (hasCommand === hasMcpServer) {
        ctx.addIssue({
          code: 'custom',
          message:
            'Specify either `command` or `mcp_server` (mutually exclusive).',
        })
      }
      if (
        !hasMcpServer &&
        (val.resource_uris !== undefined || val.events !== undefined)
      ) {
        ctx.addIssue({
          code: 'custom',
          message:
            '`resource_uris` and `events` can only be used with `mcp_server`.',
        })
      }
    })
    .overwrite(val =>
      val.mcp_server === undefined && val.timeout_ms === undefined
        ? { ...val, timeout_ms: DEFAULT_MONITOR_TIMEOUT_MS }
        : val,
    ),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    taskId: z.string().describe('ID of the background monitor task.'),
    timeoutMs: z
      .number()
      .nullable()
      .describe(
        'Timeout deadline in milliseconds, or null when running without a timeout.',
      ),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const MonitorTool = buildTool({
  name: MONITOR_TOOL_NAME,
  searchHint:
    'watch, monitor, or keep an eye on a process/log/command or MCP server events — stream live notifications',
  maxResultSizeChars: 10_000,
  shouldDefer: true,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  userFacingName: () => 'Monitor',
  isConcurrencySafe() {
    return true
  },
  toAutoClassifierInput(input) {
    if (input.mcp_server) {
      return {
        mcp_server: input.mcp_server,
        ...(input.resource_uris && { resource_uris: input.resource_uris }),
        ...(input.events && { events: input.events }),
      }
    }
    const lists = commandNetworkLists(input)
    return lists
      ? { command: input.command ?? '', allowed_domains: lists.allowedDomains }
      : (input.command ?? '')
  },
  async validateInput(input, context) {
    if (input.mcp_server !== undefined) {
      const serverName = input.mcp_server.trim()
      const conn = context
        .getAppState()
        .mcp.clients.find(c => c.name === serverName)
      if (!conn) {
        return {
          result: false,
          message: `MCP server "${serverName}" not found.`,
          errorCode: 1,
        }
      }
      if (conn.type !== 'connected') {
        return {
          result: false,
          message: `MCP server "${serverName}" is not connected (status: ${conn.type}).`,
          errorCode: 2,
        }
      }
      return { result: true }
    }
    const command = input.command ?? ''
    return (
      validateAllowedDomains(input, shouldUseSandbox({ command })) ?? {
        result: true,
      }
    )
  },
  getActivityDescription(input) {
    return input?.description ? `Monitoring: ${input.description}` : 'Monitoring'
  },
  async description() {
    return getMonitorPrompt()
  },
  async prompt() {
    return getMonitorPrompt()
  },
  async checkPermissions(input, context) {
    if (input.mcp_server !== undefined) {
      return {
        behavior: 'allow',
        updatedInput: input,
      }
    }
    // Same rules as Bash: an allowed Bash(prefix:*) also allows the monitor,
    // and when sandbox.autoAllowBashIfSandboxed is enabled, sandboxed monitors
    // follow Bash's sandbox auto-allow (official 2.1.349).
    const result = await bashToolHasPermission(
      {
        command: input.command ?? '',
        description: input.description,
      },
      context,
    )
    return 'updatedInput' in result && result.updatedInput
      ? { ...result, updatedInput: input }
      : result
  },
  async call(
    { command, mcp_server, resource_uris, events: mcpEvents, description, timeout_ms },
    context,
  ) {
    const { abortController, toolUseId, agentId } = context
    const setAppState = context.setAppStateForTasks ?? context.setAppState

    if (mcp_server !== undefined) {
      const serverName = mcp_server.trim()
      const conn = context
        .getAppState()
        .mcp.clients.find(c => c.name === serverName)
      if (!conn || conn.type !== 'connected') {
        throw new Error(
          `MCP server "${serverName}" is not connected.`,
        )
      }
      const timeoutMs = resolveMcpMonitorTimeoutMs(timeout_ms)
      const spawned = await spawnMonitorMcpTask(
        {
          connection: conn,
          description,
          resourceUris: resource_uris,
          events: mcpEvents,
          timeoutMs,
          toolUseId,
          agentId,
          signal: abortController.signal,
        },
        { setAppState },
      )
      return { data: spawned }
    }

    const shellCmd = command ?? ''
    const timeoutMs = Math.min(
      timeout_ms ?? DEFAULT_MONITOR_TIMEOUT_MS,
      getMonitorTimeoutCapMs(),
    )

    const taskRef: { id?: string } = {}
    let exited = false
    const events = createMonitorEventStream({
      taskRef,
      description,
      agentId,
      killTask: () => {
        if (exited || !taskRef.id) return false
        killTask(taskRef.id, setAppState)
        return true
      },
    })

    const shellCommand = await exec(shellCmd, abortController.signal, 'bash', {
      onStdout: events.onData,
      preventCwdChanges: true,
      shouldUseSandbox: shouldUseSandbox({ command: shellCmd }),
      networkLists: takeCommandNetworkLists(toolUseId, shellCmd),
    })
    if (shellCommand.status === 'killed') {
      events.close()
      throw new Error(
        'This call was interrupted before the monitor started; nothing is running.',
      )
    }
    if (shellCommand.status === 'completed') {
      const result = await shellCommand.result
      if (result.preSpawnError) {
        events.close()
        throw new Error(`Monitor: ${result.preSpawnError}`)
      }
    }

    const handle = await spawnShellTask(
      {
        command: shellCmd,
        description,
        shellCommand,
        toolUseId,
        agentId,
        kind: 'monitor',
      },
      {
        abortController,
        getAppState: context.getAppState,
        setAppState,
      },
    )
    taskRef.id = handle.taskId

    const deadline = setTimeout(() => {
      if (events.isClosed()) return
      events.flush()
      if (events.isClosed()) return
      events.notice(buildMonitorExpiryMessage(timeoutMs, events.eventCount()))
      events.close()
      killTask(handle.taskId, setAppState)
    }, timeoutMs)

    // Registered after spawnShellTask's own handler, which awaits an output
    // flush first, so trailing events land before the "stream ended" notice.
    void shellCommand.result.then(() => {
      exited = true
      clearTimeout(deadline)
      events.flush(true)
      events.close()
    })

    return { data: { taskId: handle.taskId, timeoutMs } }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    if (output.timeoutMs === null) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: `Monitor started (task ${output.taskId}, no timeout — runs until the server disconnects or you stop it with TaskStop). You will be notified on each event. Keep working — do not poll or sleep. Events may arrive while you are waiting for the user — an event is not their reply.`,
      }
    }
    const expiry = formatDuration(output.timeoutMs, { hideTrailingZeros: true })
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `Monitor started (task ${output.taskId}, expires in ${expiry} unless the source ends first; you get one notice at expiry — re-arm if you still need the watch). You will be notified on each event. Keep working — do not poll or sleep. Events may arrive while you are waiting for the user — an event is not their reply.`,
    }
  },
  renderToolUseMessage,
  renderToolResultMessage,
} satisfies ToolDef<InputSchema, Output>)
