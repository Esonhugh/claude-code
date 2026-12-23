# Google Gemini provider

<!-- lang: zh-Hans -->

> 英文名：`gemini-provider` · 领域：模型与 Provider · [返回功能索引](README.md)

## 这是什么

Claude Code 默认调用 Anthropic 的 Claude 模型。打开 Gemini provider（`CLAUDE_CODE_USE_GEMINI=1`）后，同一套界面、工具、权限和命令不变，只是**背后的模型换成 Google Gemini**（通过原生 Gemini REST/SSE API）。可以用：

- **Google Gemini API key**，直连官方接口 `https://generativelanguage.googleapis.com`；
- **自定义 Gemini 兼容网关 / 代理**，通过 `GEMINI_BASE_URL` 配置。

<details lang="en"><summary>English</summary>

> Name: `gemini-provider` · Area: Models and providers · [Back to index](README.md)

## What it is

Claude Code calls Anthropic's Claude models by default. With the Gemini provider enabled (`CLAUDE_CODE_USE_GEMINI=1`), the UI, tools, permissions and commands stay the same; only **the model behind them becomes Google Gemini** (through the native Gemini REST/SSE API). You can use:

- **a Google Gemini API key** directly against `https://generativelanguage.googleapis.com`;
- **a custom Gemini-compatible gateway / proxy** configured via `GEMINI_BASE_URL`.

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`gemini-provider` · 領域：模型與 Provider · [返回功能索引](README.md)

## 這是什麼

Claude Code 預設呼叫 Anthropic 的 Claude 模型。開啟 Gemini provider（`CLAUDE_CODE_USE_GEMINI=1`）後，同一套介面、工具、權限和命令不變，只是**背後的模型換成 Google Gemini**（通過原生 Gemini REST/SSE API）。可以用：

- **Google Gemini API key**，直連官方介面 `https://generativelanguage.googleapis.com`；
- **自訂 Gemini 相容閘道 / 代理**，透過 `GEMINI_BASE_URL` 設定。

</details>

## 快速上手

**1. 开启（首次启动自动引导配置）：**

```bash
CLAUDE_CODE_USE_GEMINI=1 claude
```

如果未设置 `GEMINI_API_KEY` 且 `~/.gemini/auth.json` 中没有保存过凭据，交互启动会主动弹出配置界面：

1. 输入 `GEMINI_API_KEY`（输入过程掩码隐藏，不打印明文）；
2. 输入 `GEMINI_BASE_URL`（默认预填 `https://generativelanguage.googleapis.com`，直接回车使用 Google 官方接口，也可改为自定义网关地址）；
3. 保存到 `~/.gemini/auth.json`（权限 `0600`）并自动进入会话。

后续可随时执行 `/login` 重新修改 `GEMINI_API_KEY` 与 `GEMINI_BASE_URL`。

也可以直接通过环境变量运行（无需写入配置文件）：

```bash
CLAUDE_CODE_USE_GEMINI=1 GEMINI_API_KEY=<your-api-key> claude
```

**2. 使用自定义网关 / 代理：**

```bash
CLAUDE_CODE_USE_GEMINI=1 \
  GEMINI_API_KEY=<your-api-key> \
  GEMINI_BASE_URL=https://gemini-proxy.example.com \
  claude
```

`GEMINI_BASE_URL` 末尾有没有 `/v1beta`（或 `/v1`）都可以：若未带版本后缀，会自动补全 `/v1beta`。认证始终通过 `x-goog-api-key` 请求头发送，不会把 key 拼在 URL query 中。

## 凭据与地址优先级

按顺序取第一个有效值：

- **API key**：`GEMINI_API_KEY` 环境变量 → `~/.gemini/auth.json` 中的 `GEMINI_API_KEY`
- **Base URL**：`GEMINI_BASE_URL` 环境变量 → `~/.gemini/auth.json` 中的 `GEMINI_BASE_URL` → 默认 Google 官方接口 `https://generativelanguage.googleapis.com`

`~/.gemini/auth.json` 权限为 `0600`，**请勿提交或分享**。

## 模型名与别名对应

| 你写的 | 实际发送 | 可用环境变量覆盖 |
| --- | --- | --- |
| 不指定 / `opus` | `gemini-4-carbon` | `ANTHROPIC_DEFAULT_OPUS_MODEL` |
| `sonnet` | `gemini-4-neon` | `ANTHROPIC_DEFAULT_SONNET_MODEL` |
| `haiku` | `gemini-4-hydrogen` | `ANTHROPIC_DEFAULT_HAIKU_MODEL` |
| 其他模型名（如 `gemini-3.8-flash`、`gemini-2.5-pro`） | 原样发送（自动剥离 `models/` 前缀与 `[1m]` 后缀） | — |

- 启动和 `/login` 后会自动调用 `GET /models` 发现当前端点支持 `generateContent` 的模型及其 `inputTokenLimit`，展示在 `/model` 中；端点未提供列表时回退到内置 Gemini 模型目录。
- 在 Gemini 模式下通过 `/model` 选择的默认模型保存在设置项 `geminiModel` 中，与 Anthropic 的 `model`、OpenAI 的 `openaiModel` 相互隔离。

## 缓存机制与接口细节

### 隐式前缀缓存（默认开启）

Gemini 原生支持基于静态前缀的隐式上下文缓存（Gemini 4 命中缓存享 95% 折扣，Gemini 3 / 2.5 享 90% 折扣）。为了最大化缓存命中率，Gemini provider 做了以下处理：

- 默认关闭延迟工具搜索（`ENABLE_TOOL_SEARCH` 未显式设置时），从首轮起内联发送完整且跨轮次不变的 `tools` 声明；
- 自动剥离 Anthropic 专属的 `x-anthropic-billing-header` 行，保持 `systemInstruction` 字节级稳定；
- 正确映射 `usageMetadata.cachedContentTokenCount` 与 `thoughtsTokenCount`：`input_tokens = promptTokenCount - cachedContentTokenCount`，`cache_read_input_tokens = cachedContentTokenCount`，`output_tokens = candidatesTokenCount + thoughtsTokenCount`，避免费用统计重复计算；
- 开启 `--debug` 时输出 `[Gemini Compat] Wire prefix ...` 诊断日志，便于核查跨轮前缀是否保持 `appendOnly`。

### 可选显式上下文缓存（Gemini 2.5 / 3）

对于支持 `cachedContents` API 的 Gemini 2.5 / 3 模型，可通过环境变量启用显式缓存：

```bash
CLAUDE_CODE_USE_GEMINI=1 \
  CLAUDE_CODE_GEMINI_EXPLICIT_CACHE=1 \
  CLAUDE_CODE_GEMINI_CACHE_TTL=300s \
  claude
```

- 仅当 `systemInstruction + tools` 体积足够大时创建并复用 `cachedContents`，请求 `streamGenerateContent` 时通过 `cachedContent` 引用且不再重复发送 `systemInstruction`/`tools`；
- Gemini 4 仅支持隐式缓存，会自动跳过显式 `cachedContents`；
- 若网关不支持 `/cachedContents`（返回 400/404/405），会自动回退为普通隐式缓存请求。

### 协议与能力对齐

| 能力 / 命令 | 在 Gemini 模式下的行为 |
| --- | --- |
| 接口格式 | 原生 `POST {base}/v1beta/models/{model}:streamGenerateContent?alt=sse` 与 `:countTokens` |
| Schema 清洗 | 递归展开 `$ref`、合并 `allOf`、将可空 `anyOf`/`oneOf` 与联合 `type` 转为 `nullable: true`、剥离不支持关键字并过滤 `required` |
| 思考与 `/effort` | Gemini 3 / 4 使用 `thinkingLevel`（`MINIMAL`/`LOW`/`MEDIUM`/`HIGH`，其中 Pro 系列最低为 `LOW`），Gemini 2.5 使用 `thinkingBudget`（其中 2.5 Pro 最低为 `128`），二者绝不混发；Gemini 1.x / 2.0 省略 `thinkingConfig` |
| Thought Signature | 跨轮次保留 `thought`、`tool_use`（`functionCall`）和 `text` 上的 `thoughtSignature`；`/login` 切换凭据时自动清除旧签名 |
| Structured Outputs | 放行 `modelSupportsStructuredOutputs`，自动将 `output_config.format`（`json_schema`）映射为 `generationConfig.responseMimeType: "application/json"` 与清洗后的 `responseSchema`（支持 `--json-schema` 与 SDK 结构化输出） |
| `WebSearch` | 自动映射为 Gemini 原生 Google Search grounding（`googleSearch: {}`），并将 `groundingMetadata` 还原为标准搜索结果与引用 |
| `WebFetch`（URL Context） | 协议层映射 `url_context` / `web_fetch_*` 到 Gemini 原生 `{ urlContext: {} }` 并解析 `urlContextMetadata`；默认在 `WebFetch` 本地抓取遇 HTTP/网络错误（非域名黑名单/出口代理拦截）时自动回退到 Gemini URL Context，也可通过 `GEMINI_USE_URL_CONTEXT=1` 优先走服务端抓取（`GEMINI_USE_URL_CONTEXT=0` 关闭回退） |
| Auto Mode | 显式放行 Gemini 2.5+ / 3+ / 4+；针对不可完全关闭 thinking 的 Gemini Pro 模型自动预留输出 headroom 并将 thinking 压到最低合法档位（`128` / `LOW`），避免 Stage 1 分类器被 thinking token 耗尽 |
| 多模态 | 支持用户消息与工具返回值（`functionResponse.parts`）中的 base64 图片与 PDF |
| `/status` | 显示 `API provider: Google Gemini` 与当前生效的 `Gemini base URL` |
| Web / Desktop | 在 `claude web` 与 Electron 桌面应用的账号菜单与登录门禁中提供 **Gemini API key** 选项，可保存/切换 `GEMINI_API_KEY` 与 `GEMINI_BASE_URL`（同步写入 `~/.gemini/auth.json`），右侧 Status 显示 `Google Gemini`，跨 provider 切换自动隔离模型选项 |
| SSH Remote | 支持 `CLAUDE_CODE_USE_GEMINI=1 claude ssh <host>`：远端通过 `-R` Unix socket（`CLAUDE_CODE_GEMINI_UNIX_SOCKET`）经本机认证代理转发 `:streamGenerateContent`、`:countTokens` 与 `/cachedContents`，`GEMINI_API_KEY` 与 `GEMINI_BASE_URL` 仅留在本机，不复制到远端 |
