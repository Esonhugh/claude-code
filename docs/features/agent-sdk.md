# Agent SDK 与 stream-json 控制协议

<!-- lang: zh-Hans -->

> 英文名：`agent-sdk` · 领域：插件与扩展 · [返回功能索引](README.md)

## 这是什么

[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) 让你在自己的 TypeScript / Python 程序里使用 Claude Code：发一个任务，逐条收到 Claude 的思考、工具调用、工具结果和最终结果。SDK 在底层启动 `claude` 进程，用 **stream-json**（一行一个 JSON）和它通信。

本 fork 的 CLI 可以直接作为 SDK 的执行程序，只要把 `pathToClaudeCodeExecutable`（Python 为 `cli_path`）指过来。补齐了 SDK 0.3 会发的控制请求（见下方「和官方的区别」）。

### 版本对应与锁定建议（防止版本号迷路）

本 fork 采用独立的 `2.1.2xx` / `2.1.30x` 发行版本号，**与官方 Claude Code CLI 的 `2.1.3xx` 版本号不是 1:1 同号对应关系**：

- **不要按数字尾号误装旧版 SDK**：例如本 fork `v2.1.301` 的 stream-json 协议与插件/设置/Mods 契约对齐的是官方 **`2.1.352`**，**切勿**误装成 10 月份的 `@anthropic-ai/claude-agent-sdk@0.3.301`。
- **不要不锁版本直接装 `@latest`**：官方每次发布新版 CLI `2.1.X` 都会同步推送同尾号的 `@anthropic-ai/claude-agent-sdk@0.3.X`，较新的 SDK 可能传入尚未移植到本 fork 的新隐藏 CLI 参数或 `control_request` 子类型。生产项目请按下方对照表**精确锁定 SDK 版本**：

```sh
# v2.1.301（当前已发版）推荐精确锁定：
bun add --exact @anthropic-ai/claude-agent-sdk@0.3.352   # TypeScript / JS
pip install claude-agent-sdk==0.2.189                    # Python

# v2.1.302（dev 待发布）推荐精确锁定：
bun add --exact @anthropic-ai/claude-agent-sdk@0.3.358   # TypeScript / JS
pip install claude-agent-sdk==0.2.205                    # Python
```

| 本 fork 版本 (`@esonhugh/claude-code`) | 对齐的官方 CLI 协议基线 | 推荐锁定 TS SDK (`@anthropic-ai/claude-agent-sdk`) | 推荐锁定 Python SDK (`claude-agent-sdk`) | 兼容说明 |
| --- | --- | --- | --- | --- |
| **`v2.1.302`**（`dev` 待发布，#1818） | 官方 **`2.1.352` – `2.1.358`** | **`0.3.358`** / **`0.3.352`** | **`0.2.205`** / **`0.2.189`** | 补齐启动期 stdin `initialize`（`mcpServers`、`--initialize-fields`、`--managed-settings-in-initialize` 与 `*_applied` 回执）、`CLAUDE_CODE_SDK_READS_SESSION_STATE`（双向后台子代理与 `wait_for_background_agents=True`）及 `2.1.358` `sandbox` Schema 归一 |
| **`v2.1.301`**（当前已发版） | 官方 **`2.1.352`** | **`0.3.352`**（亦兼容 `0.3.332`） | **`0.2.189`** | 完整对齐 `2.1.333`–`2.1.352` 权限/沙箱/Hooks/插件/MCP/网关与 Mods 150 事件契约 |
| `v2.1.300` / `v2.1.299` | 官方 `2.1.329` – `2.1.332` | **`0.3.332`**（或 `0.3.329`） | **`0.2.189`**（或 `0.2.186`） | 完整对齐 `2.1.329` stream-json 事件与 `2.1.332` 插件/设置契约；基础查询会话亦实测兼容至 `0.3.352` |
| `v2.1.298` | 官方 `2.1.325` – `2.1.327` | **`0.3.327`** | **`0.2.184`** | Code Mode / Advisor / 客户端版本 `2.1.327` 基线 |
| `v2.1.297` | 官方 `2.1.318` – `2.1.319` | **`0.3.319`** | **`0.2.179`** | `reload_plugins` 与 `-p` 后台任务等待上限基线 |

<details lang="en"><summary>English</summary>

> Name: `agent-sdk` · Area: Plugins and extensions · [Back to index](README.md)

## What it is

The [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) lets you use Claude Code from your own TypeScript or Python program: send a task and receive Claude's thinking, tool calls, tool results and final result one message at a time. Under the hood the SDK starts a `claude` process and talks to it over **stream-json** (one JSON object per line).

This fork's CLI works as the SDK's executable: point `pathToClaudeCodeExecutable` (Python: `cli_path`) at it. It implements the control requests SDK 0.3 sends (see the 和官方的区别 section below).

### Version mapping and SDK pinning (avoid version mismatches)

This fork maintains its own `2.1.2xx` / `2.1.30x` release line, which **does not map 1:1 by patch number to official Claude Code `2.1.3xx`**:

- **Do not match patch numbers literally**: this fork's `v2.1.301` aligns its stream-json protocol and plugin/settings/Mods contracts with official **`2.1.352`** — do **not** install the much older `@anthropic-ai/claude-agent-sdk@0.3.301` from October.
- **Do not install unpinned `@latest`**: each official CLI `2.1.X` release ships a matching `@anthropic-ai/claude-agent-sdk@0.3.X` that may pass newly added hidden CLI flags or `control_request` subtypes before this fork ports them. Pin the exact SDK version from the matrix below:

```sh
# v2.1.301 (latest release)
bun add --exact @anthropic-ai/claude-agent-sdk@0.3.352   # TypeScript / JS
pip install claude-agent-sdk==0.2.189                    # Python

# v2.1.302 (upcoming, dev)
bun add --exact @anthropic-ai/claude-agent-sdk@0.3.358   # TypeScript / JS
pip install claude-agent-sdk==0.2.205                    # Python
```

| Fork release (`@esonhugh/claude-code`) | Aligned official CLI baseline | Pinned TS SDK (`@anthropic-ai/claude-agent-sdk`) | Pinned Python SDK (`claude-agent-sdk`) | Notes |
| --- | --- | --- | --- | --- |
| **`v2.1.302`** (upcoming, `dev`, #1818) | Official **`2.1.352` – `2.1.358`** | **`0.3.358`** / **`0.3.352`** | **`0.2.205`** / **`0.2.189`** | Adds launch-scoped stdin `initialize` (`mcpServers`, `--initialize-fields`, `--managed-settings-in-initialize`, `*_applied` receipts), `CLAUDE_CODE_SDK_READS_SESSION_STATE` (bidirectional background subagents & `wait_for_background_agents=True`), and `2.1.358` `sandbox` schema normalization |
| **`v2.1.301`** (latest tag) | Official **`2.1.352`** | **`0.3.352`** (also `0.3.332`) | **`0.2.189`** | Full `2.1.333`–`2.1.352` permissions/sandbox/Hooks/plugins/MCP/gateway and Mods 150-event contracts |
| `v2.1.300` / `v2.1.299` | Official `2.1.329` – `2.1.332` | **`0.3.332`** (or `0.3.329`) | **`0.2.189`** (or `0.2.186`) | Full `2.1.329` stream-json events + `2.1.332` plugin/settings contracts; basic `query()` sessions also smoke-tested through `0.3.352` |
| `v2.1.298` | Official `2.1.325` – `2.1.327` | **`0.3.327`** | **`0.2.184`** | Code Mode / Advisor / `2.1.327` client-version baseline |
| `v2.1.297` | Official `2.1.318` – `2.1.319` | **`0.3.319`** | **`0.2.179`** | `reload_plugins` and `-p` background-task wait ceiling baseline |

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`agent-sdk` · 領域：插件與擴充 · [返回功能索引](README.md)

## 這是什麼

[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) 讓你在自己的 TypeScript / Python 程式裡使用 Claude Code：發一個任務，逐條收到 Claude 的思考、工具呼叫、工具結果和最終結果。SDK 在底層啟動 `claude` 程序，用 **stream-json**（一行一個 JSON）和它通訊。

本 fork 的 CLI 可以直接作為 SDK 的執行程式，只要把 `pathToClaudeCodeExecutable`（Python 為 `cli_path`）指過來。補齊了 SDK 0.3 會發的控制請求（見下方「和官方的區別」）。

### 版本對應與鎖定建議（防止版本號迷路）

本 fork 採用獨立的 `2.1.2xx` / `2.1.30x` 發行版本號，**與官方 Claude Code CLI 的 `2.1.3xx` 版本號不是 1:1 同號對應關係**：

- **不要按數字尾號誤裝舊版 SDK**：例如本 fork `v2.1.301` 的 stream-json 協議與外掛/設定/Mods 契約對齊的是官方 **`2.1.352`**，**切勿**誤裝成 10 月份的 `@anthropic-ai/claude-agent-sdk@0.3.301`。
- **不要不鎖版本直接裝 `@latest`**：官方每次發佈新版 CLI `2.1.X` 都會同步推送同尾號的 `@anthropic-ai/claude-agent-sdk@0.3.X`，較新的 SDK 可能傳入尚未移植到本 fork 的新隱藏 CLI 參數或 `control_request` 子類型。正式專案請按下方對照表**精確鎖定 SDK 版本**：

```sh
# v2.1.301（目前最新 tag）推薦精確鎖定：
bun add --exact @anthropic-ai/claude-agent-sdk@0.3.352   # TypeScript / JS
pip install claude-agent-sdk==0.2.189                    # Python

# v2.1.302（dev 待發佈）推薦精確鎖定：
bun add --exact @anthropic-ai/claude-agent-sdk@0.3.358   # TypeScript / JS
pip install claude-agent-sdk==0.2.205                    # Python
```

| 本 fork 版本 (`@esonhugh/claude-code`) | 對齊的官方 CLI 協議基線 | 推薦鎖定 TS SDK (`@anthropic-ai/claude-agent-sdk`) | 推薦鎖定 Python SDK (`claude-agent-sdk`) | 相容說明 |
| --- | --- | --- | --- | --- |
| **`v2.1.302`**（`dev` 待發佈，#1818） | 官方 **`2.1.352` – `2.1.358`** | **`0.3.358`** / **`0.3.352`** | **`0.2.205`** / **`0.2.189`** | 補齊啟動期 stdin `initialize`（`mcpServers`、`--initialize-fields`、`--managed-settings-in-initialize` 與 `*_applied` 回執）、`CLAUDE_CODE_SDK_READS_SESSION_STATE`（雙向背景子代理與 `wait_for_background_agents=True`）及 `2.1.358` `sandbox` Schema 歸一 |
| **`v2.1.301`**（目前最新 tag） | 官方 **`2.1.352`** | **`0.3.352`**（亦相容 `0.3.332`） | **`0.2.189`** | 完整對齊 `2.1.333`–`2.1.352` 權限/沙箱/Hooks/外掛/MCP/閘道與 Mods 150 事件契約 |
| `v2.1.300` / `v2.1.299` | 官方 `2.1.329` – `2.1.332` | **`0.3.332`**（或 `0.3.329`） | **`0.2.189`**（或 `0.2.186`） | 完整對齊 `2.1.329` stream-json 事件與 `2.1.332` 外掛/設定契約；基礎查詢會話亦實測相容至 `0.3.352` |
| `v2.1.298` | 官方 `2.1.325` – `2.1.327` | **`0.3.327`** | **`0.2.184`** | Code Mode / Advisor / 客戶端版本 `2.1.327` 基線 |
| `v2.1.297` | 官方 `2.1.318` – `2.1.319` | **`0.3.319`** | **`0.2.179`** | `reload_plugins` 與 `-p` 背景任務等待上限基線 |

</details>

## 快速上手（TypeScript）

```js
import { query } from '@anthropic-ai/claude-agent-sdk'

const run = query({
  prompt: 'List the files here.',
  options: {
    pathToClaudeCodeExecutable: '/path/to/built-claude',
    allowedTools: ['Bash(ls)'],
  },
})
for await (const message of run) {
  if (message.type === 'system') console.log('system', message.subtype, 'model=' + message.model)
  if (message.type === 'assistant')
    for (const block of message.message.content)
      console.log('assistant', block.type, block.type === 'text' ? block.text : `${block.name} ${JSON.stringify(block.input)}`)
  if (message.type === 'user') console.log('tool_result', JSON.stringify(message.message.content[0]?.content).slice(0, 60))
  if (message.type === 'result') console.log('result', message.subtype, `$${message.total_cost_usd.toFixed(4)}`, message.result)
}
```

实际运行输出（本 fork 的 binary，测试用假 API）：

```text
system init model=claude-opus-5-5
assistant tool_use Bash {"command":"ls","description":"list files"}
tool_result "api\nbuild\nnotes.md\nt.txt\ntodo.md\nu.txt\nv.txt\nweb"
assistant text 完成。
result success $0.0003 完成。
```

消息依次是：会话初始化（`system/init`）→ Claude 决定调用工具（`assistant` 里的 `tool_use`）→ 工具结果（`user` 里的 `tool_result`）→ Claude 的回复 → 最终 `result`（含费用）。

## 为什么没有单独的 fork SDK

本 fork 不发布自己的 SDK 包，直接用官方的 `@anthropic-ai/claude-agent-sdk`（TS）和 `claude-agent-sdk`（Python）。原因：

- 官方 SDK 只是启动 CLI 并收发 stream-json。把 `pathToClaudeCodeExecutable`（Python 是 `cli_path`）指向本 fork 的 binary，消息、工具、权限回调、会话管理就都能用。
- fork 独有的功能要么靠设置或环境变量打开，要么是会话里模型自己调用的工具。官方 SDK 已有的 `env`、`settings`、`plugins`、`extraArgs` 选项足以把它们传进去，不需要新的 API。
- 官方 SDK 的许可是 Anthropic 的商业条款（`© Anthropic PBC. All rights reserved`），fork 它的代码再发布有风险，还要一直跟进官方版本。

只有一种情况值得另做一个包：你要在自己的前端渲染 Mods 界面，需要 `ui_*` 控制请求的客户端。协议见 [mods-sdk-client.md](mods-sdk-client.md)。

## 用官方 SDK 打开 fork 功能

| fork 功能 | SDK 选项（TS / Python） | 写法 |
| --- | --- | --- |
| OpenAI / ChatGPT provider | `env` / `env` | `CLAUDE_CODE_USE_OPENAI: '1'`，再加 `OPENAI_API_KEY` 或 `OPENAI_AUTH_TOKEN`，可选 `OPENAI_BASE_URL`。也可以不传凭据，复用 `~/.codex/auth.json`（先在终端 `CLAUDE_CODE_USE_OPENAI=1 claude` 里 `/login` 一次，ChatGPT 账号也行） |
| Daybreak 网络安全档位 | `settings` / `settings`（JSON 字符串） | `{ daybreak: 'blue' }`，可选 `blue` / `red` / `off` |
| SQLite FTS5 记忆检索 | `settings` | `{ memory: { sqlite: { enabled: true } } }`，会话多出 `Recall` 工具（旧名 `SearchMemory` 仍可用） |
| Dynamic Workflow | `settings` | `{ enableWorkflows: true, workflowSizeGuideline: 'small' }`，关闭用 `enableWorkflows: false` |
| Mods | `plugins` / `plugins` | `[{ type: 'local', path: '/abs/path/to/mod' }]` |
| 独立会话通信 | `extraArgs` / `extra_args` | `{ name: 'sdk-worker' }`，其他会话可以用这个名字找到它 |

注意：TS SDK 的 `env` 会**整个替换**子进程环境，要写成 `{ ...process.env, CLAUDE_CODE_USE_OPENAI: '1' }`；Python SDK 的 `env` 是合并到当前环境上。

可运行的示例在 [`examples/agent-sdk/`](../../examples/agent-sdk/)，都通过环境变量 `CLAUDE_FORK_BIN` 找到 binary：

```sh
cd examples/agent-sdk
bun add --exact @anthropic-ai/claude-agent-sdk@0.3.352   # v2.1.302 (dev) 可用 0.3.358
CLAUDE_FORK_BIN=/path/to/built-claude bun openai-provider.mjs
```

| 文件 | 演示 |
| --- | --- |
| `basic.mjs` | 最小用法 |
| `openai-provider.mjs` / `openai_provider.py` | OpenAI provider + Daybreak blue |
| `fork-settings.mjs` | 用 `settings` 打开 SQLite 记忆和 Workflow，从 `system/init` 的工具列表确认 |
| `mods-plugin.mjs` + `hello-mod/` | 用 `plugins` 加载一个 Mod，它拒绝 Claude 读取 `.env` |

实际运行输出（官方 TS SDK 0.3.310 / Python SDK 0.2.165，本 fork 重新构建的 binary，测试用假 API）：

```text
$ bun openai-provider.mjs          # OPENAI_BASE_URL 指向假 Responses API
init model=gpt-5.6-sol
result success 完成。
# 假 API 收到的请求：{"model":"gpt-5.6-sol","access_programs":{"cyber":"daybreak_blue"}}

$ python3 openai_provider.py       # 同上，Python SDK
init model=gpt-5.6-sol
result success 完成。

$ bun fork-settings.mjs
tools Recall,Workflow              # 去掉 settings 时只有 Workflow

$ bun mods-plugin.mjs
plugins hello-mod,agents-md
tool_result "<tool_use_error>hello-mod: .env files are off limits</tool_use_error>"
result success 完成。             # 不加载 Mod 时，Read 会返回 .env 的内容
```

用 `extraArgs: { name: 'sdk-worker' }` 启动后，`~/.claude/sessions/<pid>.json` 里有 `"name":"sdk-worker"`、`"entrypoint":"sdk-ts"`，同机其他会话可以按这个名字给它发消息。

## 不用 SDK，直接用 stream-json

任何语言都可以自己启动 CLI 并读写 JSON 行：

```sh
claude -p --input-format stream-json --output-format stream-json --verbose
```

stdin 里除了用户消息，还可以发**控制请求**（`control_request`），例如初始化、切换模型、切换权限模式。依次发送 `initialize`、`reload_skills`、一个非法的 `set_permission_mode` 和一条用户消息，收到的回执：

```text
{"request_id": "r1", "subtype": "success", "keys": ["capabilities", "commands", "agents", "output_style", "available_output_styles", "models", "account", "pid"]}
{"request_id": "r2", "subtype": "success", "keys": ["skills"]}
{"request_id": "r3", "subtype": "error", "error": "Cannot set permission mode: must be one of acceptEdits, auto, bypassPermissions, default, dontAsk, plan"}
result success 完成。
```

想让工具权限请求交给你的程序决定（SDK 的 `canUseTool`），加 `--permission-prompt-tool stdio`。

## 输出事件和字段（对齐官方 2.1.329）

下面这些字段和事件按官方 2.1.329 补齐，用同一个假 API 脚本并排运行本 fork 和官方 binary，比对过 stream-json 输出。

### `system/init`

- `served_by_anthropic`：Anthropic API 且没有设置 base URL、或 base URL 的 host 是 `api.anthropic.com` 时为 `true`，其他情况为 `false`；设置了 `ANTHROPIC_UNIX_SOCKET`（`claude ssh` 的子进程）时不带这个字段。
- `ultrathink_available`、`ultrathink_typed_raises`：固定为 `false`。本 fork 的 ultrathink 只附加一条 effort 提示，不会把请求的 effort 升到 xhigh。

### `stream_event` 和 assistant 消息

- 每个 `stream_event` 都带 `api_message_id`。
- 请求里设置了 `thinking.display`（例如 `--thinking-display summarized`）时，`message_start`、thinking 块的 `content_block_start` 和 `thinking_delta` 带 `thinking_display`；只有一个 thinking 块的 assistant 消息也带（`redacted_thinking` 不算）。

### `result`

| 字段 | 说明 |
| --- | --- |
| `safety_stops` | 本进程里被安全分类器中止的回应数，`/clear` 后归零 |
| `terminal_reason: "api_error"` | API 报错（例如 500 重试用完）结束时 |
| `api_error_type` / `api_error_code` | 取自错误 body 的 `error.type` 和 `error.details.error_code`，如 `"api_error_type":"invalid_request_error"` |
| `ttft_ms` | 到第一条 assistant 消息的耗时；API 报错结束的 result 不带 |
| `ttft_stream_ms` / `time_to_request_ms` / `first_content_frame_ms` | 只出现在成功、非 API 错误、非 deferred tool 的 result 上 |
| `model_usage_since_last_result` | 上一个 result 之后各模型的用量，每个 result 输出后归零；只在 stream-json 输出或 `--sdk-url` 时统计 |
| `usage.fallback_credit` | 固定 `null` |
| `subagent_stats` | 子代理统计：`spawned`、`requested`（按 `run_in_background` 分 `background` / `foreground` / `unset`）、`started_in_background`、`by_type`、`max_depth`、`spawned_by_subagents`、`completed`、`failed`、`killed`（`parent` / `user` / `system`）、`refused`（`depth_limit` / `concurrency_limit` / `budget`）。只在会话有 Agent 工具时出现，`/clear` 和恢复会话后归零，workflow 里的 agent 不计入 |

### API 错误、refusal 和模型回退

- API 错误产生的 assistant 行另带 `is_api_error_message`、`api_error_status`、`api_error_type`、`api_error_code`（之前只有 `error`）。529 重试时 `system/api_retry` 的 `error` 为 `overloaded`。
- 换到备用模型时输出 `system/model_fallback`，带 `trigger`（`overloaded`、`server_error`、`model_not_found`、`last_resort`）、`original_model`、`fallback_model`。
- 回应中途遇到 `stop_reason: "refusal"` 时不再直接以错误结束，而是重试一次：未执行的 `tool_use` 补一条 `is_error` 的 `tool_result`（没开始的写 `Not run`，正在跑的写 `Interrupted`），输出一条 `system/informational`（level `notice`，文案如 `Opus 5.5's safeguards stopped the response above · continuing once with that noted`）和一条带 `refused_message_id` 的 meta user 消息，然后再请求一次。同一次 query 只重试一次，交互界面也一样。环境变量 `CLAUDE_CODE_DISABLE_REFUSAL_RETRY` 设为任意非空值即关闭重试。
- 第二次仍然 refusal，或关闭了重试时：先输出 `system/model_refusal_no_fallback`（`original_model`、`request_id`、`api_refusal_category`、`api_refusal_explanation`、`refused_user_message_uuid`、`content: ""`），再输出错误文案，如 `Opus 5.5's safeguards flagged this message (...)`；`category=cyber` 时用 cyber 专用文案，末尾依次带 ``Details: `[category]` ``、`Request ID`、`Message ID`。旧文案 `Claude Code is unable to respond to this request...` 不再使用。

### hook 消息

- UserPromptSubmit hook 返回的 `systemMessage` 现在会输出：紧跟在 `system/init` 之后发一条 `system/informational`，如 `{"systemMessage":"ups msg"}` 得到 `content: "UserPromptSubmit says: ups msg"`。之前这条消息不输出。
- hook 的 `systemMessage` 有多行时，每一行都加 `<hook> says: ` 前缀，ANSI 码和不可见字符被去掉，其他控制字符换成空格。例如 PreToolUse 的 `line1\nline2\r\nline3\e[31mred` 输出为 `PreToolUse:Bash says: line1\nPreToolUse:Bash says: line2\nPreToolUse:Bash says: line3red`。
- Stop hook 出错的 `stop-hook-error` 每轮只发一次，被 hook 强制续跑的几次不再重复。连续阻止结束达到上限时另发 `system/notification`，`key` 为 `stop-hook-block-cap`，`priority: "high"`、`color: "warning"`。
- SDK `hooks` 回调因超时或取消结束时，stderr 不再打印 `Error in hook callback` 和 `AbortError` 堆栈；回调自己抛出的错误照常打印。

### 会话事件

- `system/session_state_changed`（`v2.1.302` 起）：支持通过 `CLAUDE_CODE_SDK_READS_SESSION_STATE=1` 向 SDK 宿主输出 `{"type":"system","subtype":"session_state_changed","state":"idle"|"running"|"requires_action","sdk_host_only":true}`（同时保留原有 `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` 不带 `sdk_host_only` 的行为）；配合 `CLAUDE_CODE_BG_TASKS_REPORT_RUNNING=0` 可在等待后台任务期间上报 `idle`、恢复队列回合前切回 `running`。
- `system/session_title_changed`（`title`）：启动时会话已有名称就发一次，之后每次改名再发。空闲时发 `rename_session` 控制请求，事件立即发出，排在 `control_response` 之前；之前要等下一轮才发。
- stream-json 下执行 `/clear`，不再输出一条 `(no content)` 的 assistant 行，改为下面的顺序（与官方相同）：

  ```text
  {"type":"conversation_reset","new_conversation_id":U,"uuid":U,"trigger":"clear","user_message_uuid":<该 /clear 消息的 uuid>,"timestamp":…,"session_id":<离开的 session>}
  {"type":"system","subtype":"background_tasks_changed","tasks":[…],"session_id":<离开的 session>}
  {"type":"system","subtype":"init","session_id":<新 session>}
  {"type":"result","subtype":"success","result":"","local_command":"clear","num_turns":0,"duration_api_ms":0,"total_cost_usd":0,"session_id":<新 session>}
  ```

  `new_conversation_id` 和 `uuid` 是同一个新 UUID，不是新的 session id。`/clear` 之后才发出的事件仍标原来的 session。`/clear <name>` 把名称写进离开的那个 session 的记录，不发 `session_title_changed`。`/clear` 后费用和时长从 0 开始，交互界面的 `/cost` 也一样；`QueryEngine` 的 `setMessages` 会原地 `splice` 修改 `mutableMessages`，确保无头 `stream-json`、`claude ssh`、`cc://`、Web / 桌面端与 SDK `ask()` 后续回合都不会残留清屏前的历史消息。

### 任务事件

- 前台 Bash 命令在 `-p` / SDK 下运行超过 2 秒时，发 `task_started`（`is_backgrounded: false`），结束时发 `task_notification`，`status` 为 `completed`、`failed`（非 0 退出或超时）或 `stopped`（被 interrupt）。短于 2 秒的命令不发。`run_in_background` 的 `task_started` 带 `is_backgrounded: true`。
- `background_tasks` 控制请求把前台命令转到后台时，依次发 `background_tasks_changed`、`task_updated`（`patch: {is_backgrounded: true}`）、`control_response`。
- 后台命令结束时的顺序是 `task_updated` → `task_notification` → `background_tasks_changed`。
- Workflow 任务的 `task_progress` 带 `workflow_progress`：到目前为止的全部行，每个 `agent()` 调用一行（`type: "workflow_agent"`，含 `state`、`tokens`、`error` 等），每个阶段一行（`type: "workflow_phase"`）；只有 agent 活动变化时不带。workflow 里的 agent 不再各自发 task 事件。workflow 结束时依次发 `task_updated`、`task_notification`、`background_tasks_changed`，出错的 agent 行显示 API 错误原文。
- 后台子代理完成时，`task_notification` 在 `summary` 就是子代理报告时带 `summary_is_report: true`。子代理通过 SubagentHandback 工具交回结果时，`completed` 通知带 `handback`（`send`、`flagged`、`withheld`）和 `handback_report`（`text`，可选 `warning`、`toolUseId`）。
- 前台子代理的 `task_notification` 在报告确定后才发出，`summary` 是 Claude 读到的报告，出错时是错误信息；`task_updated` 仍然立即发出。

### 输入和权限

- `--system-prompt` 和 `--system-prompt-file` 可以同时给：文件内容在前，flag 文字在后，中间空一行（先去掉文件末尾的一个 LF 或 CRLF）。之前报 `Error: Cannot use both --system-prompt and --system-prompt-file.` 并退出。交互模式同样适用。
- stream-json 输入的 user 消息 `content` 不是字符串也不是数组（数字、布尔、对象）时，这条消息被丢弃，后面的消息照常处理；`null` 或缺少 `content` 当作空 prompt。之前会以 `error_during_execution`（`e.at is not a function`）结束。
- `disallowedTools` 现在也作用于 SDK MCP 工具和 `mcp_set_servers` 加入的工具：被禁用的工具不出现在 `system/init` 的 `tools` 里，调用时得到 `No such tool available: mcp__calc__add`。可以写到单个工具（`mcp__calc__add`），也可以写整个 server（`mcp__calc`）。之前这些工具仍会列出，调用时才被拒绝。

## 和官方的区别

- 补齐 SDK 0.3 会调用的控制请求：`reload_skills`、`reload_output_styles`、`read_file`（按 Read 工具的权限判断）、`update_settings`（只接受官方白名单内的设置）、`mcp_read_resource`（只读 `ui://`）。
- 为 Web / 桌面端与远端宿主新增的 `stream-json` 控制请求：`list_config` / `set_config`（支持 `userSettings` / `projectSettings` / `localSettings` 三作用域 `/config` 读取与批量写入/取消，并广播 `system/config_changed`）、`sync_config`（跨会话重载配置）、`reload_auth`（进程内热重载凭据与环境变量）、`apply_session_config`（进程内零重启热重载插件/Mod、MCP 服务器、Channels、Hooks 及协调者说明与子代理默认模型/思考强度）；`claude ssh` 远端 `/autocompact` 复用 `apply_flag_settings`（`settings: { autoCompactWindow }`）。
- 接受 `string[]` 形式的 `systemPrompt`（TS SDK 默认发送 `[""]`）。
- `set_model`、`set_permission_mode` 对非法值返回错误码，而不是静默接受。
- VS Code 插件面板用到的控制请求（`get_status`、`get_usage`、`background_tasks` 等）见 [vscode-extension.md](vscode-extension.md)。
- 接受 SDK 0.3.303 会传的四个隐藏参数（之前会以 `error: unknown option` 退出）：
  - `--session-mirror`（SDK 的 `sessionStore`）：每次写入本地 transcript 后输出一行 `{"type":"transcript_mirror","filePath":...,"entries":[...]}`。
  - `--resume-drops-turn <prompt uuid>`（SDK 的 `resumeDropsTurn`）：配合 `--resume-session-at` 截断恢复时，检查被丢弃的部分只属于这一轮；混入了别的用户消息、排队消息或压缩摘要时，返回 `error_during_execution`，错误以 `Resume rejected by --resume-drops-turn:` 开头。
  - `--managed-settings <json>`（SDK 的 `managedSettings`）：作为 policy 层，只保留限制型设置（`permissions.deny` / `ask`、各类 deny 列表、`allowedMcpServers` 等允许清单、`allowManaged*Only` 等锁）；`model`、`env`、`permissions.allow` 之类会被丢弃。本机已有管理员的 managed settings 时默认忽略它，除非管理员设置 `parentSettingsBehavior: "merge"`。
  - `--project-config-root <绝对路径>`（SDK 的 `projectConfigRoot`）：项目设置、`.mcp.json`、`.claude` 下的 commands / agents / skills / workflows / output-styles 和 hooks 的 `CLAUDE_PROJECT_DIR` 都从这个目录读，而不是工作目录；此时不能改 project 范围的 MCP 配置。
- `v2.1.302`（`dev`）起对齐 SDK `0.3.352`–`0.3.358` 与 Python `0.2.205` 的启动期 `initialize` 与会话状态协议（#1818）：
  - `--await-initialize` 首行 `initialize` 支持 launch-scoped `mcpServers`（TS SDK 默认 `mcpServersDelivery: 'initialize'`），以及配合 `--initialize-fields <csv>`（`settings`、`disallowedTools`、`additionalDirectories`）与 `--managed-settings-in-initialize`（`managedSettings`）在 `init()` 前应用启动配置；仅在首次启动应用时于 `SDKControlInitializeResponse` 返回 `mcp_servers_applied`、`settings_applied`、`disallowed_tools_applied`、`additional_directories_applied`、`managed_settings_applied`（重复 `initialize` 或未启用对应参数时为 `false`，未传入时省略）。`SDKLocalPlugin` 支持可选 `requiredByOrganization`。
  - 支持 `CLAUDE_CODE_SDK_READS_SESSION_STATE=1`：向 SDK 流输出 `{"type":"system","subtype":"session_state_changed","state":"idle"|"running"|"requires_action","sdk_host_only":true}`（包含 MCP `elicitation` 期间的 `requires_action` 与全程实时微任务 flush），同时支持 `CLAUDE_CODE_BG_TASKS_REPORT_RUNNING=0` 在等待后台任务期间上报 `idle` 并在恢复回合前切回 `running`，打通 TS SDK 双向后台子代理与 Python SDK `0.2.205` 的 `wait_for_background_agents=True`。
  - `sandbox` Schema 接受 `credentials.preset: "standard"` 以及 `2.1.358` 的 `limits`、`network.{covers,allow,ask,deny}`、`filesystem.{allow,deny,ask}` 并在适配器中归一化为运行时规则。
- `tools: ['Read', 'Glob']` 这类限定工具清单会被严格遵守，不再多出 `ListAgents`、`SendMessage`。
- 后台子代理（Agent 工具）的消息会实时流给 SDK，带 `parent_tool_use_id`；同时输出 `task_updated`（任务状态、结束时间等变化）和 `background_tasks_changed`（后台任务清单变化），`task_started` 也带 `subagent_type`、`is_backgrounded`。
- `task_started` / `task_updated` / `task_progress` / `task_notification` 和 `background_tasks_changed` 的每项都带 `run_id`（同一任务 id 重新运行会换新值），`task_started` 也带 `spawn_depth`。
- 后台子代理还在跑时，原回合的 `result` 先暂存，等子代理的 `task_notification` 发出后再输出；之后处理通知的回合再输出第二个 `result`，和官方一致。
- `stop_task` 对不存在或已结束的任务回成功（和官方一致），`task_id` 不是字符串时回错误。
- 与官方 2.1.319 一样，`-p` 的输入关闭后最多等后台任务 `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`（默认 10 分钟，`0` 表示一直等），到时停止它们；被停止的 shell 会通知模型，模型再跑一轮说明后退出，不会因为守护进程占着输出管道而挂起。
- OpenAI provider 的 `apply_patch` 在 `canUseTool` / `--permission-prompt-tool stdio` 里按文件拆成 Edit / Write 逐个询问，被拒的文件也按 Edit / Write 列进 `permission_denials`，宿主不用认识 `apply_patch`，细节见 [openai-provider.md](openai-provider.md)。
- 尚未实现：`set_mcp_permission_mode_override`。后台子代理和后台 shell 结束时，`task_notification` 都排在 `background_tasks_changed` 之前，和官方一致。
- 与官方 2.1.329 仍有的差异：
  - 没有 refusal fallback：官方对带 `category`（bio、cyber、frontier_llm）的 refusal 在部分模型上会换到回退模型重试并发 `system/model_refusal_fallback`，本 fork 直接结束。长短两种 refusal 文案按模型族（`claude-opus-5-5`、`claude-opus-5`、`claude-sonnet-5-5`）近似选择。
  - `subagent_stats.refused.budget` 恒为 0（本 fork 没有预算拒绝）；子代理在通过容量检查、实际启动时才计数；较早的 deferred / interrupted result 不带 `subagent_stats`。
  - host 的 user 消息带 `uuid` 时，官方另发 `command_lifecycle` 事件，本 fork 不发。
  - 两个前台 Bash 命令同时结束时，两条 `task_notification` 的先后不固定。
  - Stop hook 连续阻断达到上限的那一轮，`result.result` 是最后一条 assistant 文本，官方是空字符串。保留这一点是为了让 `--json-schema` 下模型始终不调用 StructuredOutput 时结果不为空（dec7806d）。

想把 [Mods](mods.md) 的界面画到自己的前端，见 [mods-sdk-client.md](mods-sdk-client.md)。

## 说明

输出来自实际运行（官方 `@anthropic-ai/claude-agent-sdk` 驱动本 fork 的 binary，模型回复由测试用假 API 生成）。下方「详细说明」保留各控制请求的字段规则、边界与验收记录。

## 详细说明

以下内容自原 README 迁入，保持原文。

### SDK 远程 UI 协议类型与校验

开发客户端协议时，从 `src/entrypoints/sdk/controlTypes.ts` 使用有限的 `SDKControlUIRequest`，并用 `SDKControlUIResponseFor<Request>` 关联回执。18 类客户端请求与 5 类引擎发给客户端的 responder 请求分别为 `SDKControlUIClientRequest` / `SDKControlUILoopRequest`。同名 Zod schema 从 `controlSchemas.ts` 导出；这些是仓库内部协议定义，不是额外的作者 `$` capability。

下面的代码只构造并校验协议数据：

```ts
import type { SDKControlUIRenderRequest, SDKControlUIResponseFor } from './src/entrypoints/sdk/controlTypes.js'
import { SDKControlUIRenderRequestSchema } from './src/entrypoints/sdk/controlSchemas.js'

const request: SDKControlUIRenderRequest = {
  subtype: 'ui_render', surface: 'desktop', component: 'ToolUse',
  instance_id: 'tool-1', props: { input: { command: 'pwd' } }, on_screen: null,
}
const parsed = SDKControlUIRenderRequestSchema().parse(request)
type RenderResponse = SDKControlUIResponseFor<typeof request>
```

绘制回执含 `tree`、`props`、`rewritten` 和 `hooked`，可带插件到 hash 的 `client_modules` 及 `bench`；客户端模块回执另含 entry、runtime、limits 和 files。树通过 handle 传递回调，通过路径传递 Client 模块。pane roster 的三个 nullable ID 和 focus 的 nullable element 都是必填字段；`ui_message.data` 必须存在，`null` 合法。输入校验与绘制、客户端资源及 hook 的运行时语义分别验收。

执行 `make check-mods-control-types` 做独立严格类型检查；`make release-check` 已包含此项。协议回归：

```bash
bun test --no-env-file ./src/entrypoints/sdk/controlSchemas.mods.test.ts ./src/entrypoints/sdk/controlSchemas.ssh.test.ts ./src/services/mods/remoteUiControl.test.ts
```

协议定义覆盖其余远程控制及 system pane/scroll/focus 消息，当前 CLI 接通 `ui_attach` / `ui_detach` / `ui_render` / `ui_press` / `ui_input` / `ui_select` / `ui_client_module` / `ui_client_press` / `ui_message` / `ui_client_fault` 及 `ui_invalidate` 推送；Pane/scroll 的控制与推送见下文专项；元素 focus、prompt 控制和 focus 推送见下文新专项。18类客户端控制有运行入口，五类 responder 尚待完成；23类协议定义不代表23类功能均已验收。完整 UI/diff 继续单独验收。官方原生回执、字段限制与验证范围见[SDK UI 协议专项](../../docs/research/mods-sdk-ui-protocol-292-20261007.md)。


### SDK 动态 MCP stdio 参数

`mcp_set_servers` 中的 stdio 配置应显式填写 `args`；没有命令行参数时也写 `[]`：

```jsonl
{"type":"control_request","request_id":"mcp-1","request":{"subtype":"mcp_set_servers","servers":{"example":{"type":"stdio","command":"node","args":["/absolute/path/server.mjs"]}}}}
{"type":"control_request","request_id":"mcp-remove-1","request":{"subtype":"mcp_set_servers","servers":{}}}
```

省略 `args` 时，在创建连接前返回 `errors.example: "Spread syntax requires ...iterable not be null or undefined"`，与固定官方 2.1.292 一致。控制请求本身仍返回成功回执，并将服务器名称列入 `added`；调用方必须检查 `errors`。失败配置可通过后续空 `servers` 请求移除，移除回执的 `removed` 包含该名称。

本项验收覆盖不存在和存在的命令省略 `args`、完整控制回执、移除及退出。缺失可执行文件的系统错误路径文案仍与官方有差异；完整 MCP、Mods 及 SDK 生命周期继续单独验收。

### SDK MCP 定义来源

查询当前服务器时发送：

```jsonl
{"type":"control_request","request_id":"mcp-status-1","request":{"subtype":"mcp_status"}}
```

`mcpServers[].source` 是可选字符串，表示服务器定义来自何处：SDK 宿主注册的服务器为 `sdk`，插件提供的服务器为 `plugin`，普通配置返回其配置范围（如 `user`、`project`、`local`、`dynamic`）。`scope` 与 `source` 分开：插件和 SDK 服务器可以同属 `dynamic` 范围。读取来源应使用 `source`；服务器名称只是配置键，不能据其名称判定来源。兼容旧 CLI 未返回该字段的状态对象。

SDK 服务器连接成功后，`serverInfo` 来自 MCP initialize 响应的服务器实现信息，包含名称和版本；等待握手完成后再读取。`source: "sdk"` 表示定义来源，连接是否成功仍以 `status` 和实际握手结果为准。

MCP 服务器可在 initialize 响应的 `result.instructions` 中返回使用工具和资源的可选字符串。SDK 宿主也通过同一握手返回；等待连接完成后发送用户请求。非空指令通过 `system-reminder` 消息进入当前模型请求，SDK 与普通连接使用同一路径。字段位置见 MCP 的[初始化规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)。

指令默认最多保留 2048 个 UTF-16 单元。`CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH` 可设置正整数上限，支持前后空格和正号；非法值回退默认值。超长时附加 `… [truncated]`，截断不会留下半个 Unicode 代理对。`--debug-file` 中会记录服务器名称、原始长度和上限。

这条上下文路径按固定官方 2.1.292 对照了 9 个 SDK、3 个 stdio 场景，包括缺省、空、超长、Unicode 边界及有效／无效上限；实际模型请求中的完整指令段和消息位置、状态／移除／结束回执及退出结果一致。本地 stream-json 的磁盘 transcript 仍会过滤此 attachment，恢复后的上下文尚未与官方对齐；上述对照只覆盖新会话的当前请求。磁盘持久化、恢复、重连后的指令变化及完整 MCP/Mods/UI 生命周期继续单独验收。

固定官方 2.1.292 的对照覆盖用户、动态和插件连接失败，以及 SDK 基本和完整 Implementation 元数据的成功握手；这些场景的完整状态、移除和退出回执相同。运行时 mod 注册服务器及完整 MCP/SDK 生命周期继续单独验收。

### SDK 模型切换校验

在 stream-json 会话中发送 `set_model`，并等待相同 `request_id` 的 `control_response`：

```jsonl
{"type":"control_request","request_id":"model-1","request":{"subtype":"set_model","model":"claude-sonnet-4-6"}}
```

自定义模型先用最小 API 请求验证；验证成功才修改会话模型，同一进程的成功结果可复用。验证失败保留原模型，返回具体错误及可选 `error_code`：模型不在 `availableModels` 允许列表为 `restricted_by_org`，网络／可重试服务器失败为 `check_failed`，认证失败为 `auth_failed`，模型不存在为 `catalog_unknown`。`PreModelSwitch` hook 拒绝或要求确认时也会返回不带错误码的失败。普通 API 拒绝可以不带错误码，调用方应始终读取 `error`。错误码在类型定义和 schema 解析中保留。

API 验证的期限为 5 秒，超时会取消请求并返回 `check_failed`；晚到结果不会进入成功缓存。模型切换按接收顺序处理，等待验证期间仍可处理 `interrupt` 等控制消息。紧随 `set_model` 的用户消息在队列中等待验证完成，再使用实际生效的模型；未显式配置 effort 时使用该模型的默认值。验证失败时继续使用原模型。空模型名被拒绝；`default` 使用当前默认模型。通用配置见 Anthropic 的[模型配置文档](https://code.claude.com/docs/en/model-config)。

本项按固定官方 2.1.292 验收受控 API、缓存、错误回执、失败不改模型及等待期间的 `interrupt` 顺序。延迟校验后立即发消息的模型与 effort 已完成三方对照；普通 Sonnet 请求仍省略官方显式发送的 `high`，保留为请求形状差异。成功切换后的压缩状态来源见下节；远程 Mods 提示仍与官方不同。组织目录／授权覆盖、模型切换 Hook、`system_prompt` 和完整 SDK 生命周期仍需独立对齐与验收。

### SDK 权限模式切换

在 stream-json 会话中发送 `set_permission_mode`：

```jsonl
{"type":"control_request","request_id":"mode-1","request":{"subtype":"set_permission_mode","mode":"acceptEdits"}}
```

切换与 Shift+Tab、`/yolo` 走同一闸门（bypass 策略与可用性、auto 闸门、plan 可用性）。失败时保留原模式，返回错误及 `error_code`，例如未知模式为 `invalid_mode`，bypass 被策略停用为 `bypass_disabled`，未以 bypass 启动为 `bypass_not_launched`，auto 设置不允许为 `auto_mode_settings`；完整取值见 `src/entrypoints/sdk/controlTypes.ts`。

`canUseTool` 回调返回 allow 时可省略 `updatedInput`，此时使用原始输入；格式错误的结果以说明预期格式的消息拒绝。
