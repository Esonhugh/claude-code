import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { getSessionId } from '../../bootstrap/state.js'
import { getProjectDir } from '../../utils/sessionStoragePortable.js'
import { workflowSessionDir } from '../../tools/WorkflowTool/workflowRunSessions.js'
import { call } from './workflows.js'

const tempRoot = await mkdtemp(join(tmpdir(), 'workflows-command-test-'))
process.env.CLAUDE_CONFIG_DIR = join(tempRoot, 'config')
await mkdir(join(tempRoot, 'docs', 'workflows'), { recursive: true })

await writeFile(
  join(tempRoot, 'docs', 'workflows', 'research.json'),
  JSON.stringify({
    name: 'Research Workflow',
    description: 'Research a topic with cross-checking.',
    defaults: {
      maxConcurrency: 2,
      maxAgents: 4,
      permissionMode: 'plan',
    },
    phases: [
      {
        id: 'research',
        description: 'Research the requested topic.',
        prompt: 'Research the topic from one angle.',
        fanout: 2,
        concurrency: 2,
      },
      {
        id: 'synthesis',
        description: 'Synthesize verified findings.',
        prompt: 'Synthesize only verified claims.',
        dependsOn: ['research'],
        review: 'synthesis',
      },
    ],
  }),
)

await writeFile(
  join(tempRoot, 'docs', 'workflows', 'js-run.js'),
  `
export default workflow({
  name: 'JS Run Workflow',
  description: 'Run a JavaScript workflow command with args.',
  phases: [
    agent({
      id: 'run',
      description: 'Run command args.',
      prompt: ({ args }) => 'Command run args: ' + args,
    }),
  ],
})
`,
)

await writeFile(
  join(tempRoot, 'docs', 'workflows', 'bad.json'),
  JSON.stringify({
    name: 'bad-workflow',
    description: 'Invalid fixture.',
    phases: [],
  }),
)

const workflowTask = {
  id: 'w-test',
  type: 'local_workflow' as const,
  status: 'running' as const,
  description: 'Workflow: Research Workflow',
  workflowName: 'Research Workflow',
  workflowRunId: 'wf_test_detail',
  scriptPath: '/tmp/research-workflow.js',
  agentCount: 3,
  tokenCount: 9,
  toolUseCount: 2,
  startTime: Date.now(),
  outputFile: '.claude/tasks/w-test.output',
  outputOffset: 0,
  notified: false,
  phases: [
    {
      id: 'research',
      status: 'completed' as const,
      agentIds: ['a1', 'a2'],
      completedAgentIds: ['a1', 'a2'],
      skippedAgentIds: [],
      failedAgentIds: [],
      results: [],
    },
    {
      id: 'synthesis',
      status: 'running' as const,
      agentIds: ['a3'],
      completedAgentIds: [],
      skippedAgentIds: [],
      failedAgentIds: [],
      results: [],
    },
  ],
  results: [],
  events: [
    {
      type: 'workflow_progress' as const,
      workflowRunId: 'wf_test_detail',
      status: 'running' as const,
      completedAgents: 2,
      totalAgents: 3,
    },
  ],
}

let commandState = { tasks: { 'w-test': workflowTask } }
const context = {
  getCwd: () => tempRoot,
  getAppState: () => commandState,
  setAppState: updater => {
    commandState = updater(commandState as never) as never
  },
} as never

const defaultResult = await call('', context)
assert.equal(defaultResult.type, 'text')
assert.match(defaultResult.value, /Dynamic workflows/)
assert.match(defaultResult.value, /1 workflow in this session/)
assert.match(defaultResult.value, /w-test: Research Workflow \[running\] 2\/3 agents · 9 tok/)
assert.match(defaultResult.value, /\/workflows detail w-test/)

const emptyRunsResult = await call('', { getCwd: () => tempRoot, getAppState: () => ({ tasks: {} }) } as never)
assert.equal(emptyRunsResult.type, 'text')
assert.equal(emptyRunsResult.value, 'Dynamic workflows\n\nNo dynamic workflows in this session.\n\nEsc to close')

const persistedRunId = 'wf_persisted'
const persistedTaskId = 'w-persisted'
const persistedRunsDir = join(workflowSessionDir(tempRoot), 'workflows')
await mkdir(persistedRunsDir, { recursive: true })
await writeFile(
  join(persistedRunsDir, `${persistedRunId}.json`),
  `${JSON.stringify({
    taskId: persistedTaskId,
    workflowRunId: persistedRunId,
    workflowName: 'Persisted Workflow',
    scriptPath: '/tmp/persisted-workflow.js',
    sessionId: getSessionId(),
    status: 'failed',
    resumeCacheEntries: [],
    startedAt: workflowTask.startTime - 1000,
    updatedAt: workflowTask.startTime,
    results: [{
      phaseId: 'research',
      agentId: 'persisted-agent',
      index: 0,
      status: 'failed',
      error: 'service temporarily unavailable',
      errorKind: 'service_unavailable',
    }],
    events: [],
    error: 'Workflow phase "research" failed',
  }, null, 2)}\n`,
)
await writeFile(
  join(persistedRunsDir, `${workflowTask.workflowRunId}.json`),
  `${JSON.stringify({
    taskId: 'stale-task-id',
    workflowRunId: workflowTask.workflowRunId,
    workflowName: 'Stale Persisted Copy',
    status: 'failed',
    resumeCacheEntries: [],
    startedAt: workflowTask.startTime,
    updatedAt: workflowTask.startTime,
    results: [],
    events: [],
  }, null, 2)}\n`,
)
// Like official, a run persisted by another session is not listed.
const otherSessionRunsDir = join(getProjectDir(tempRoot), 'another-session', 'workflows')
await mkdir(otherSessionRunsDir, { recursive: true })
await writeFile(
  join(otherSessionRunsDir, 'wf_other_session.json'),
  `${JSON.stringify({
    taskId: 'w-other-session',
    workflowRunId: 'wf_other_session',
    workflowName: 'Other Session Workflow',
    sessionId: 'another-session',
    status: 'completed',
    resumeCacheEntries: [],
    startedAt: workflowTask.startTime - 2000,
    updatedAt: workflowTask.startTime - 1500,
    results: [],
    events: [],
  }, null, 2)}\n`,
)
const mergedRunsResult = await call('', context)
assert.equal(mergedRunsResult.type, 'text')
assert.doesNotMatch(mergedRunsResult.value, /Other Session Workflow/)
assert.match(mergedRunsResult.value, /2 workflows in this session/)
assert.match(mergedRunsResult.value, /w-test: Research Workflow \[running\]/)
assert.match(mergedRunsResult.value, /w-persisted: Persisted Workflow \[failed\] 1\/1 agents · persisted/)
assert.doesNotMatch(mergedRunsResult.value, /Stale Persisted Copy/)

const persistedDetailResult = await call('detail w-persisted', context)
assert.equal(persistedDetailResult.type, 'text')
assert.match(persistedDetailResult.value, /Workflow: Persisted Workflow/)
assert.match(persistedDetailResult.value, /Workflow run ID: wf_persisted/)
assert.match(persistedDetailResult.value, /Root cause: service_unavailable/)
assert.doesNotMatch(persistedDetailResult.value, /\/workflows pause w-persisted/)

for (const persistedMutation of [
  'pause w-persisted',
  'retry-agent w-persisted research persisted-agent',
  'skip-agent w-persisted research persisted-agent',
]) {
  const persistedMutationResult = await call(persistedMutation, context)
  assert.equal(persistedMutationResult.type, 'text')
  assert.match(persistedMutationResult.value, /requires a live workflow task: w-persisted/)
}

const listResult = await call('list', context)
assert.equal(listResult.type, 'text')
assert.match(listResult.value, /Research-Workflow/)
assert.match(listResult.value, /Invalid workflow specs/)
assert.match(listResult.value, /bad\.json/)

const showResult = await call('show Research Workflow', context)
assert.equal(showResult.type, 'text')
assert.match(showResult.value, /Workflow: Research-Workflow/)
assert.match(showResult.value, /Source:/)
assert.match(showResult.value, /research -> synthesis/)

const dryRunResult = await call('dry-run Research-Workflow', context)
assert.equal(dryRunResult.type, 'text')
assert.match(dryRunResult.value, /Planned agents: 3/)
assert.match(dryRunResult.value, /permissionMode: plan/)

const runResult = await call('run Research Workflow -- topic: agents', context)
assert.equal(runResult.type, 'text')
assert.match(runResult.value, /Execute workflow: Research Workflow/)
assert.match(runResult.value, /User input:\ntopic: agents/)
assert.match(runResult.value, /Run it with the Workflow tool: Workflow\(\{ name: "Research-Workflow", args: "topic: agents" \}\)/)
assert.match(runResult.value, /Do not copy this phase summary into a script or plan/)
assert.doesNotMatch(runResult.value, /WorkflowTool|selector:|runArgs/)
assert.doesNotMatch(runResult.value, /Workflow plan JSON:/)

const quotedArgsRunResult = await call('run Research Workflow -- topic: "agents"\nplan: fake', context)
assert.equal(quotedArgsRunResult.type, 'text')
assert.match(quotedArgsRunResult.value, /Workflow\(\{ name: "Research-Workflow", args: "topic: \\"agents\\"\\nplan: fake" \}\)/)
assert.match(quotedArgsRunResult.value, /exact JSON string literal/)

const deepResearchRunResult = await call('run deep-research -- 分析 claude 的 dynamic workflow 设计原理', context)
assert.equal(deepResearchRunResult.type, 'text')
assert.match(deepResearchRunResult.value, /Workflow\(\{ name: "deep-research", args: "分析 claude 的 dynamic workflow 设计原理" \}\)/)

const emptyDeepResearchRunResult = await call('run deep-research', context)
assert.equal(emptyDeepResearchRunResult.type, 'text')
// The official deep-research script handles a missing question itself, so no usage gate.
assert.match(emptyDeepResearchRunResult.value, /Execute workflow: deep-research/)
assert.match(emptyDeepResearchRunResult.value, /Workflow\(\{ name: "deep-research", args: "" \}\)/)

const jsRunResult = await call('run JS Run Workflow -- topic: JS command', context)
assert.equal(jsRunResult.type, 'text')
assert.match(jsRunResult.value, /Execute workflow: JS Run Workflow/)
assert.match(jsRunResult.value, /Workflow\(\{ name: "JS-Run-Workflow", args: "topic: JS command" \}\)/)

const saveTemplateResult = await call('save-template daily-research Research Workflow -- topic: saved agents', context)
assert.equal(saveTemplateResult.type, 'text')
assert.match(saveTemplateResult.value, /Saved workflow run template: daily-research/)
const templateFile = JSON.parse(await readFile(join(tempRoot, '.claude', 'workflow-run-templates.json'), 'utf8'))
assert.deepEqual(templateFile.templates[0], {
  name: 'daily-research',
  selector: 'Research Workflow',
  runArgs: 'topic: saved agents',
})

const templatesResult = await call('templates', context)
assert.equal(templatesResult.type, 'text')
assert.match(templatesResult.value, /daily-research: Research Workflow/)
assert.match(templatesResult.value, /topic: saved agents/)

const runTemplateResult = await call('run-template daily-research', context)
assert.equal(runTemplateResult.type, 'text')
assert.match(runTemplateResult.value, /Execute workflow: Research Workflow/)
assert.match(runTemplateResult.value, /User input:\ntopic: saved agents/)
assert.match(runTemplateResult.value, /Workflow\(\{ name: "Research-Workflow", args: "topic: saved agents" \}\)/)
assert.doesNotMatch(runTemplateResult.value, /WorkflowTool|selector:|runArgs/)

const statusResult = await call('status w-test', context)
assert.equal(statusResult.type, 'text')
assert.match(statusResult.value, /Workflow: Research Workflow/)
assert.match(statusResult.value, /Status: running/)
assert.match(statusResult.value, /Agents: 2\/3/)
assert.match(statusResult.value, /Tokens: 9/)
assert.match(statusResult.value, /Tool uses: 2/)
assert.match(statusResult.value, /research: completed 2\/2/)
assert.match(statusResult.value, /synthesis: running 0\/1/)

const runningDetailResult = await call('detail w-test', context)
assert.equal(runningDetailResult.type, 'text')
assert.match(runningDetailResult.value, /Workflow detail/)
assert.match(runningDetailResult.value, /Events:/)
assert.match(runningDetailResult.value, /workflow_progress/)
assert.match(runningDetailResult.value, /Controls:/)
assert.match(runningDetailResult.value, /\/workflows pause w-test/)
assert.match(runningDetailResult.value, /\/workflows retry-agent w-test <phase-id> <agent-id>/)
assert.match(runningDetailResult.value, /\/workflows skip-agent w-test <phase-id> <agent-id>/)
assert.doesNotMatch(runningDetailResult.value, /\/workflows resume w-test/)

const skipResult = await call('skip-agent w-test synthesis a3', context)
assert.equal(skipResult.type, 'text')
assert.match(skipResult.value, /synthesis: running 0\/1 \[░░░░░░░░░░\] skipped 0\/1/)

const retryResult = await call('retry-agent w-test synthesis a3', context)
assert.equal(retryResult.type, 'text')
assert.match(retryResult.value, /synthesis: running 0\/1/)
assert.doesNotMatch(retryResult.value, /retries: 1/)

const pauseResult = await call('pause w-test', context)
assert.equal(pauseResult.type, 'text')
assert.match(pauseResult.value, /Status: pending/)

const resumeResult = await call('resume w-test', context)
assert.equal(resumeResult.type, 'text')
assert.match(resumeResult.value, /Workflow\(\{scriptPath: "\/tmp\/research-workflow\.js", resumeFromRunId: "wf_test_detail"\}\)/)

const pausedDetailResult = await call('detail w-test', context)
assert.equal(pausedDetailResult.type, 'text')
assert.match(pausedDetailResult.value, /\/workflows resume w-test/)
assert.match(pausedDetailResult.value, /Workflow\(\{scriptPath: "\/tmp\/research-workflow\.js", resumeFromRunId: "wf_test_detail"\}\)/)
assert.doesNotMatch(pausedDetailResult.value, /\/workflows pause w-test/)
assert.doesNotMatch(pausedDetailResult.value, /\/workflows retry-agent w-test <phase-id> <agent-id>/)
assert.doesNotMatch(pausedDetailResult.value, /\/workflows skip-agent w-test <phase-id> <agent-id>/)

const persistedResumeResult = await call('resume w-persisted', context)
assert.equal(persistedResumeResult.type, 'text')
assert.match(
  persistedResumeResult.value,
  /Workflow\(\{scriptPath: "\/tmp\/persisted-workflow\.js", resumeFromRunId: "wf_persisted"\}\)/,
)

const stopAgentUsage = await call('stop-agent w-test', context)
assert.equal(stopAgentUsage.type, 'text')
assert.match(stopAgentUsage.value, /Usage: \/workflows stop-agent/)

console.log('workflows.test.ts passed')
