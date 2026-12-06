# Agent 与后台任务

<!-- lang: zh-Hans -->

> 英文名：`agents` · 领域：Agent 与编排 · [返回功能索引](README.md)

## 这是什么

子代理（subagent）是 Claude 临时叫来的帮手：它有自己独立的上下文，专门做一件事（搜代码、做方案、审 diff），做完把结果交回给主对话。好处是：

- **不占主对话的上下文**：翻了几十个文件的过程留在子代理里，主对话只收到结论；
- **可以并行**：几个子代理同时在后台跑，你在主对话继续说话；
- **可以专用**：给子代理限定只读工具、指定模型、写专门的系统提示。

交互会话里子代理默认在**后台**运行。内置的有 `Explore`（快速搜代码，只读）、`Plan`（只分析不改代码，出实施方案）、`general-purpose`（通用）等。

<details lang="en"><summary>English</summary>

> Name: `agents` · Area: Agents and orchestration · [Back to index](README.md)

## What it is

A subagent is a helper Claude calls in for one job. It has its own context, does one thing (search code, draft a plan, review a diff) and hands the result back to the main conversation. This helps because:

- **It keeps the main context small**: the dozens of files it read stay in the subagent; the main conversation only gets the conclusion.
- **It runs in parallel**: several subagents can work in the background while you keep talking.
- **It can be specialised**: limit a subagent to read-only tools, pick its model, or give it its own system prompt.

In interactive sessions subagents run in the **background** by default. Built-in ones include `Explore` (fast read-only code search), `Plan` (analyses and writes a plan without changing code) and `general-purpose`.

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`agents` · 領域：Agent 與編排 · [返回功能索引](README.md)

## 這是什麼

子代理（subagent）是 Claude 臨時叫來的幫手：它有自己獨立的上下文，專門做一件事（搜程式碼、做方案、審 diff），做完把結果交回給主對話。好處是：

- **不佔主對話的上下文**：翻了幾十個檔案的過程留在子代理裡，主對話只收到結論；
- **可以並行**：幾個子代理同時在後台跑，你在主對話繼續說話；
- **可以專用**：給子代理限定只讀工具、指定模型、寫專門的系統提示。

互動會話裡子代理預設在**後台**執行。內建的有 `Explore`（快速搜程式碼，只讀）、`Plan`（只分析不改程式碼，出實施方案）、`general-purpose`（通用）等。

</details>

## 快速上手：看一个后台子代理怎么跑

**1. Claude 启动子代理。** 你让 Claude 去「扫一下仓库」之类的活，它会调用 Agent 工具。主对话立刻显示 `Backgrounded agent`，底部多出一个任务列表，显示每个子代理的类型、描述、已运行时间和 token：

![后台子代理](images/agents-background.png)

**2. 按 `↓` 进入任务列表。** 用 `↑` `↓` 选中某个子代理：运行中的可以按 `x` 停止，已结束的按 `x` 从列表清掉；按 `Enter` 查看。选中某一行时，底部提示换成这一行能用的按键，例如 `enter to view · x to stop`（已结束的是 `x to clear`），和官方 2.1.329 相同：

![管理子代理](images/agents-manage.png)

**3. 查看子代理在做什么。** 进入后看到的是这个子代理自己的对话记录；底部输入框变成 `Message @Explore…`，可以直接给它发消息。按 `Esc` 返回主对话：

![查看子代理](images/agents-view.png)

**4. 子代理结束后**，主对话出现 `Agent "scan repo" completed`，Claude 会读它的报告继续工作。被你停止的，面板里那一行的图标变成红色的 `◯`，末尾显示 `stopped · 2m 40s` 这样的停止状态和耗时；主对话显示 `Agent "scan repo" was stopped by user`。

## `/tasks`：重新打开已结束的子代理

输入 `/tasks` 打开任务对话框。和官方 2.1.329 一样，已经结束的子代理也能重新打开、继续对话：

- `Completed` 分组里的子代理按 `Enter`，进入它的对话视图（主对话记一行 `Viewing agent`），可以直接给它发消息。此前这里按 `Enter` 没有反应。
- 已经不在任务列表里的子代理（结束 30 秒后会移出），收在 `Earlier in this session (N)` 这一行下面：按 `Enter` 展开，选中一个再按 `Enter` 打开。这份列表读的是本会话 transcript 目录下的 `subagents/agent-*.jsonl` 和 `.meta.json`，所以 `--continue`、`--resume` 之后同样可用；teammate 不列在这里。
- 历史里的每行显示 agent 类型（有名字时显示 `@名字`）、`started …` 和 `last active …`；被你停止过的标 `stopped`。记录里没有 agent 类型的，或者是 fork 技能启动、但技能身份和权限记录对不上的，标 `cannot be opened`。
- 从历史打开 fork 技能启动的子代理，给它发消息时按原技能的权限范围续跑。
- 只有一个任务时，`/tasks` 直接进入它的详情；按 `←` 回到清单，能看到 `Earlier in this session`。
- 在对话框里按 `x` 停止子代理，和底部面板的 `x` 一样算作你停止的。

排程任务、`/loop` 唤醒和 `/goal` 也列在 `/tasks` 里，见[定时任务](scheduled-tasks.md#在-tasks-里查看和停止)。

和官方仍有的不同：官方把你聊过的已结束子代理一直留在 `Completed`，本 fork 30 秒后移到 `Earlier in this session`；官方把嵌套的子代理排成树，本 fork 是平铺列表；本 fork 没有 `Forks` 分组；每行的样式也不同（官方 `✔ alpha worker   done · Opus 5.5`，本 fork `alpha worker (done)`）。

## 自己把当前对话分一份出去：`/subtask`

想让一个副本带着**当前全部对话**去做支线任务，而你继续在主线聊，用：

```text
/subtask review the parser changes and list missing tests
```

它继承主对话的模型、工具和历史，在后台运行，回执显示名字和 ID 后四位：

![/subtask](images/agents-subtask.png)

## 定义自己的子代理

与官方 2.1.311 一致，`/agents` 交互向导已移除，输入 `/agents` 只会提示改用以下两种方式：

- 直接让 Claude 创建或修改，例如「create a code-reviewer subagent that ...」。
- 手写文件：项目级放 `.claude/agents/`，个人级放 `~/.claude/agents/`。

子代理文件就是一个普通 Markdown，可以提交进仓库：

```markdown
---
name: reviewer
description: "Use after finishing a change, before committing."
tools: Glob, Grep, Read, WebFetch, WebSearch
model: inherit
---

You review the staged diff and report concrete bugs with file:line. Do not edit files.
```

本 fork 额外支持两个 frontmatter 字段：

| 字段 | 作用 |
| --- | --- |
| `omitClaudeMd: true` | 作为子代理运行时不加载 CLAUDE.md，省 token |
| `autoCompactWindow: 150000` | 子代理的自动压缩窗口上限（100000–1000000），只能调小；`CLAUDE_CODE_AUTO_COMPACT_WINDOW` 优先 |

## 操作按键

| 按键 | 位置 | 作用 |
| --- | --- | --- |
| `↓` | 主输入框为空时 | 进入底部任务列表 |
| `↑` `↓` / `Enter` | 任务列表 | 选择 / 查看子代理 |
| `/tasks` | 主输入框 | 打开任务对话框，可重新打开已结束的子代理 |
| `x` | 任务列表 | 停止运行中的子代理；清除已结束的 |
| `Esc` | 子代理视图 | 返回主对话 |
| `ctrl+x ctrl+k`（按两次确认） | 任意 | 停止所有后台子代理 |
| `ctrl+o` | 主对话 | 展开子代理的详细过程 |

## 权限怎么算

- 子代理跟随主会话**当前**的权限模式，你切模式它也跟着切；Agent 调用里显式写的 `mode` 是上限。
- 自定义子代理里写的 `permissionMode` 不能比主会话更宽，也永远不会给出 `bypassPermissions`。
- 后台子代理需要你确认时，弹窗出现在主会话里，并注明来源，例如 `from the general-purpose agent`。
- 自动模式下，子代理用 `SubagentHandback` 工具交回报告，报告也要过分类器；被拦时报告仍会送达，但带 `SECURITY WARNING`。设 `CLAUDE_CODE_SENDMESSAGE_HANDBACK=0` 关闭。

## Claude 读到的结果

- 前台子代理结束后，Claude 读到的结果和官方 2.1.329 一样是一块 hand-back：`[Subagent hand-back]` frame 说明下面是子代理的报告、不是你的指令，报告逐行缩进；`SECURITY WARNING`、轮数上限这类 harness 提示放在 frame 上方。子代理没交付报告时只显示提示。
- 前台结果上方还有一行 `<tools-used-before-summary>`，列出子代理用过、Claude 还没见过的工具，嵌套子代理用过的也算。workflow 的 `agent()` 和脚本内部的调用不加。
- 后台子代理的结果在完成通知里，和官方一样是原文，不加 frame，SubagentHandback 交回的报告也一样；`SECURITY WARNING` 这类提示是结果的第一行。
- 设 `CLAUDE_CODE_HANDBACK_PROVENANCE=0` 关闭 frame 和 tools-used 提示。

## 续跑、停止与并发

- **续跑**：子代理结束后，Claude 可以用 `SendMessage` 给它发新消息，它带着原来的记录继续干，ID 不变。名字被新的子代理占用后，用旧名字发消息会被拒绝，需要用回执里的 `name [ref]` 或原 ID。
- **你停止的，只有你能叫回来**：用 `x`（底部面板或 `/tasks`）、`ctrl+x ctrl+k` 或 SDK `stop_task` 停的子代理，会在 `.meta.json` 记下「用户停止」（`stoppedByUser`）。之后 Claude 用 `SendMessage` 续跑会被拒绝，重启后也一样，拒绝文案和官方 2.1.329 相同（`Agent <id> was stopped and won't be resumed. …`）。你自己在它的对话视图里发一条消息（或通过 SDK `send_task_message`），它就恢复运行，停止标记同时清除，此后 Claude 的 `SendMessage` 也能照常续跑。此前你发的消息同样被拒绝，提示 `was stopped by the user`。Claude 自己用 `TaskStop` 停的不受此限。
- **等子任务**：后台子代理自己又开了后台子任务时，它会先让出名额进入 `waiting`，子任务完成后自动以原 ID 续跑。
- **并发上限**：同时运行的子代理默认最多 20 个，`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` 可调；超出时启动会被拒绝。

## fork 模式是什么

交互会话默认开启 fork 模式，影响两件事：

1. 子代理一律后台运行（模型看不到 `run_in_background` 参数）；
2. 模型可以用 `subagent_type: "fork"` 启动一个**继承整个当前对话**的子代理（和 `/subtask` 一样），不写类型时仍是独立上下文的 `general-purpose`。fork 子代理固定用主对话的模型，以复用缓存。

想让 Claude 能前台等子代理结果，用 `CLAUDE_CODE_FORK_SUBAGENT=0 claude` 关闭；非交互模式可用 `=1` 打开。`/subtask` 不受这个开关影响。

## 设置

| 配置项 | 写法 | 说明 |
| --- | --- | --- |
| `CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS` | `1` | 去掉内置 `Explore` 和 `Plan` |
| `CLAUDE_CODE_FORK_SUBAGENT` | `0` / `1` | 关闭 / 开启 fork 模式 |
| `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` | `1` | 禁用所有后台任务，子代理一律前台；此时 `SendMessage` 续跑会等结果再返回 |
| `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` | 正整数，默认 `20` | 同时运行上限 |
| `CLAUDE_CODE_SENDMESSAGE_HANDBACK` | `0` | 关闭自动模式下的 `SubagentHandback` |
| `CLAUDE_CODE_HANDBACK_PROVENANCE` | `0` | 前台子代理结果不加 hand-back frame 和 tools-used 提示，SubagentHandback 交回的报告也是原文（后台通知里的结果本来就是原文）；续跑报告改用原始 JSON 格式 |
| `agentSummary`（settings） | `full`（默认）/ `short` / `off` | 后台子代理每 30 秒生成的 3-5 字进度标签（`subagentStatusLine` 的 `label`、compact 后的任务状态、SDK `task_progress` 的 `summary`）。`full` fork 子代理整份对话（共享 prompt cache；子代理自己的请求还没回且 cache 可能已冷时先等，最多 5 分钟）；`short` 只发最近步骤的精简笔记（约 2000 token、不走 cache）；`off` 不发请求 |
| `worktree.baseRef`（settings） | `fresh`（默认）/ `head` | `isolation: "worktree"`、`--worktree`、`EnterWorktree` 新分支的起点：`fresh` 基于 `origin/<默认分支>`，`head` 基于本地 HEAD（保留未推送提交） |

模型调用 Agent 工具时可用的参数：

```json
{
  "description": "检查配置映射",
  "prompt": "核对 provider effort 的当前行为并报告证据。",
  "subagent_type": "general-purpose",
  "model": "sonnet",
  "effort": "high",
  "name": "effort-review",
  "isolation": "worktree"
}
```

`EnterWorktree` 也可以传 `path` 进入已有的 worktree；不在 `.claude/worktrees/` 下的路径会先问你，退出时只能保留不能删除。

## 插件里的 fork 技能

技能（skill）写 `context: fork` 就会在子代理里运行，交互模式默认后台；`background: false` 改为同步，`agent:` 指定用哪个子代理：

```yaml
---
description: Review the supplied changes
context: fork
agent: my-plugin:reviewer
allowed-tools: Read, Grep, Glob
disallowed-tools: Bash, Write, Edit
background: false
---
Review $ARGUMENTS and report concrete findings.
```

启动时会把技能身份和权限记录存到子代理的 transcript 目录，续跑时按当前技能重新计算权限；记录缺失或技能已不支持 fork 时拒绝续跑。

## 开发者参考

- 调试日志标签：`[AgentConcurrency]`、`[AgentLifecycle]`、`[ForkMode]`、`[ConversationFork]`、`[AgentResume]`、`[AgentCancellation]`、`[SendMessage]`（用 `--debug --debug-file <path>` 打开）。
- Mods 脚本：`$.agent.spawn()` 在全局额度不足时返回 `{ deny }`；`$.agent.list()` 显示 `running` / `waiting` / `idle`；`$.tool.call({tool: 'SendMessage', …})` 走同一续跑路径。
- 相关测试：`src/tools/AgentTool/` 下的 `backgroundRouting`、`forkMode`、`backgroundOwner`、`AgentTool.receipt292` 测试，`src/utils/forkedSkill.test.ts`，`/tasks` 的 `src/components/tasks/BackgroundTasksDialog.rows.test.tsx`，用户恢复已停止子代理的 `src/tools/SendMessageTool/SendMessageTool.cancel.test.ts`，以及面板的 `src/components/CoordinatorAgentStatus*.test.ts*`。
- 专项验收记录：[并发](../research/mods-agent-concurrency-20261007.md)、[fork 技能名额](../research/mods-fork-capacity-20261007.md)、[插件 fork](../research/mods-plugin-fork-20261007.md)、[父子任务](../research/mods-background-owner-20261007.md)、[fork 技能后台](../research/mods-fork-background-20261007.md)、[默认后台](../research/mods-agent-background-default-20261007.md)、[fork 模式](../research/mods-fork-mode-20261007.md)、[/subtask](../research/mods-subtask-20261007.md)、[同步续跑](../research/mods-inline-resume-20261007.md)、[用户停止](../research/mods-user-cancellation-20261007.md)、[SendMessage 绑定](../research/mods-sendmessage-pin-20261007.md)。
- `/fork`（复制当前对话到后台会话）已实现，见 [背景会话、daemon 与 agents 视图](background-sessions.md#复制一份到后台自己留下fork)；尚未实现：fork 指令折叠 UI。

## 说明

画面来自实际运行，模型回复由测试用假 API 按脚本生成（子代理被设定为跑久一点，以便演示后台状态）。
