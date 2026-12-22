# 请求韧性：重试、回退模型与默认模型

<!-- lang: zh-Hans -->

> 英文名：`request-resilience` · 领域：模型与 Provider · [返回功能索引](README.md)

## 这是什么

调用模型的请求会因为各种原因失败：服务过载（529）、限流（429）、网络断开、响应流卡住。这一页讲 Claude Code 怎么自动处理这些情况，以及你能调哪些参数。行为对齐官方 2.1.303，Anthropic 和 [OpenAI provider](openai-provider.md) 都适用。

<details lang="en"><summary>English</summary>

> Name: `request-resilience` · Area: Models and providers · [Back to index](README.md)

## What it is

Model requests fail for many reasons: overload (529), rate limits (429), dropped connections, stalled response streams. This page explains how Claude Code handles these automatically and which settings you can tune. Behaviour matches the official 2.1.303 and applies to both Anthropic and the [OpenAI provider](openai-provider.md).

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`request-resilience` · 領域：模型與 Provider · [返回功能索引](README.md)

## 這是什麼

呼叫模型的請求會因為各種原因失敗：服務過載（529）、限流（429）、網路斷開、響應流卡住。這一頁講 Claude Code 怎麼自動處理這些情況，以及你能調哪些參數。行為對齊官方 2.1.303，Anthropic 和 [OpenAI provider](openai-provider.md) 都適用。

</details>

## 默认会做什么

- **自动重试**：可恢复的错误最多重试 10 次，间隔逐渐拉长；从第 1 次重试起，spinner 那一行就变成 `API error · Retrying in 4s · attempt 1/10` 倒计时，第 3 次起把 `API error` 换成具体错误（如 `529 Overloaded`），和官方一致。
- **响应卡住会重来**：响应流 5 分钟没有任何数据，就中止这次请求并重试。
- **连接中途断开会重新请求**：响应流在还没有完整内容块之前断线时，用剩下的重试次数重新发起流式请求，SDK 收到 `api_retry` 事件；次数用完才改用非流式请求，非流式请求也只用剩下的次数。全部用完后报：

```text
API Error: Connection to the API was lost (ECONNRESET). This is usually temporary — try again.
```

- **流里的 `error` 事件不是断线**：服务端在响应流里发来的 SSE `error` 事件不重试，也不计入用量，直接显示事件自己的错误信息。
- **不会无限挂着**：重试用完就报错。例如网关端口没开、`-p` 模式下设 `CLAUDE_CODE_MAX_RETRIES=1`，重试一次后直接退出：

```text
API Error: Unable to connect to API (ECONNREFUSED)
```

- **不可恢复的错误立即失败**：认证失败、组织额度上限、OpenAI 的 `usage_limit_reached` / `insufficient_quota` 等不会重试。

## 主模型过载时换备用模型

**1. 配置回退链。** 启动参数或设置二选一（参数优先），最多 3 个，按顺序尝试，`default` 表示默认模型：

```bash
claude --fallback-model sonnet,haiku
```

```json
{ "fallbackModel": ["sonnet", "haiku"] }
```

**2. 正常使用。** 当主模型**连续 3 次**返回 529（过载），Claude Code 自动换到链上的下一个模型，对话里会说明换了谁：

![自动切换到备用模型](images/request-resilience-fallback.png)

**3. 下一轮自动换回。** 你下一次输入时会重新从主模型开始尝试，不会一直停留在备用模型上。

### 无法重试的错误也交给备用模型

配置了回退模型时，主模型返回无法重试的拒绝（400、422，或非流式请求的 404），也不再直接报错，而是换成备用模型回答（同官方 2.1.329）。对话里显示：

```text
Switched to <备用模型> because <主模型> returned an error that could not be retried (<错误信息>)
```

404 且错误类型是 `not_found_error` 时，提示改为 `Switched to <备用模型> because <主模型> is not available`。SDK 的 `system/model_fallback` 事件里，`trigger` 分别是 `last_resort` 和 `model_not_found`；不触发回退时，404 的 assistant `error` 字段是 `model_not_found`（以前是 `invalid_request`）。

换模型也解决不了的错误照常直接失败：401、403、407、413、429，以及 prompt too long、额度不足（credit balance）、组织被停用、billing、内容策略拦截、超出上下文等。

## 无人值守：一直等到能用

跑夜间任务、CI 之类没人盯着的场景，可以让它遇到限流和过载时**一直等**而不是失败：

```bash
CLAUDE_CODE_RETRY_WATCHDOG=1 claude -p "..."
```

开启后：

- 429 / 529 不再受重试次数限制，普通退避每次最多等 5 分钟；
- 带「额度何时恢复」或 `Retry-After` 的 429 会等到恢复时间（单次最多 6 小时），等待期间每 30 秒输出一次 keep-alive；
- 其他临时错误最多重试 300 次；
- 组织额度上限这类不会自己恢复的 429 仍然立即失败。

可以用 `CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS` 限制一次请求累计等待多久，用 `CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS` 设定「额度恢复时间太远就别等了」。

## 新会话默认用哪个模型

`ANTHROPIC_DEFAULT_MODEL` 设置新会话的默认模型。它的优先级最低：`--model`、`ANTHROPIC_MODEL`、设置里的 `model`（包括 `/model` 选过的）和组织默认模型都会覆盖它；写 `default` 或 `inherit` 等于没设。

## 设置

| 配置项 | 写法 | 默认 | 说明 |
| --- | --- | --- | --- |
| `--fallback-model` / `fallbackModel` | `a,b,c` / 数组 | — | 回退链，最多 3 个 |
| `CLAUDE_CODE_MAX_RETRIES` | 整数，最多 15 | `10` | 普通重试次数 |
| `CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS` / `_MAX_DELAY_MS` | 毫秒 | `500` / `32000` | 529 重试的起始 / 最大间隔 |
| `CLAUDE_ENABLE_STREAM_WATCHDOG` | `0` | 开启 | 关闭「响应卡住 5 分钟就重试」 |
| `CLAUDE_STREAM_IDLE_TIMEOUT_MS` | 毫秒，≥ `300000` | `300000` | 只能调长 |
| `CLAUDE_CODE_RETRY_WATCHDOG` | `1` | 关闭 | 无人值守持续重试 |
| `CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS` | 毫秒 | — | 429/529 累计等待上限 |
| `CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS` | 毫秒 | — | 额度恢复时间超过它就不等 |
| `ANTHROPIC_DEFAULT_MODEL` | 模型名 | — | 新会话默认模型（优先级最低） |
| `customHeadersHelper`（设置） | 外部脚本/命令 | — | 动态输出模型请求 JSON HTTP Headers（`2.1.341`），大小写不敏感覆盖 `ANTHROPIC_CUSTOM_HEADERS`；支持 `CLAUDE_CODE_CUSTOM_HEADERS_HELPER_TTL_MS`（`0` 为逐请求刷新）与 401 重试自动刷新，遵守目录信任门禁并剥离仓库级子进程凭据环境变量 |
| `CLAUDE_CODE_WEB_SEARCH_MODEL` | 模型名 | — | 单独指定执行 `WebSearch` 与结果摘要的模型（`2.1.349`） |
| `CLAUDE_CODE_RESTORE_CONFIG_FROM_BACKUP` | `1` | 关闭 | `claude -p` 遇到损坏的 `~/.claude.json` 时自动从最新有效备份恢复（`2.1.348`） |

## 第三方网关兼容与和官方 2.1.352 的差异

- **已对齐的网关兼容（`2.1.346`–`2.1.352`）**：兼容网关一次性整包发送 `tool_use.input` 时不再丢失参数；自定义模型名 / 非 Claude 模型 `--resume` 保留历史 `thinking` 块避免 HTTP 400；自定义网关首包流式空闲超时收敛为 5 分钟并支持 `CLAUDE_STREAM_IDLE_TIMEOUT_MS`；区分防火墙/代理策略 403 与登录失效，不再误提示运行 `/login`。
- **不静默切模型**：遵照 `docs/design/official-divergences.md`，第三方网关模型不可用或返回 `refusal` 时直接原样报错，不做静默同族降级。
- 400 / 422 时，官方会先逐个去掉 beta header 重试，本 fork 不会。
- 已经有完整内容块之后才断线时，官方让模型接着写（注入 `Your response above was cut off mid-stream…`），本 fork 改用非流式请求重来。
- 413 的错误文案和 `terminal_reason` 与官方不同。
- 不认识的模型名，官方按 1M 上下文处理并在 stderr 打印 `[claude-code:unrecognized_model]`，本 fork 仍按 200k。

## 说明

画面来自实际运行（全屏渲染，110×22）：在测试用假 API 前加了一个代理，让主模型 `claude-opus-5-5` 一律返回 529，其他模型正常回复。
