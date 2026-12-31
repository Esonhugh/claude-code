# Unofficial Claude Code


https://github.com/user-attachments/assets/e3faf147-ac93-445d-a297-8ae1bc8e7941


基于 Claude Code 分发产物恢复的非官方 TypeScript/TSX 源码工作区，并持续维护本地 CLI、Agent、Workflow、OpenAI/Codex 与 Google Gemini 兼容、Claude Web、Electron 桌面应用和调试能力。

> 本项目不是 Anthropic 官方产品、官方源码分发或官方 Claude Code release，也未获得 Anthropic 背书。公开包只分发 launcher 与对应平台二进制，不包含本仓库源码。

## 作者与维护者

- 项目维护者：**Esonhugh**
- 原始产品与上游实现：**Anthropic Claude Code**
- 公开包：`@esonhugh/claude-code`

本仓库包含从公开 bundle/source map 恢复的上游代码和本地维护改动。上游归属与本地维护者身份应分别理解；完整本地变更以 [`CHANGELOG.md`](CHANGELOG.md) 为准。

## 项目概况

本项目主要用于：

1. 保存从 Claude Code 分发产物恢复的可读 TypeScript/TSX 源码树。
2. 提供可构建、可调试、可进行受控二次开发的本地 Claude Code CLI。
3. 维护 Agent、Workflow、OpenAI/Codex、Google Gemini、Claude Web、Electron 桌面应用、交互终端和会话命令等扩展。
4. 保留恢复工程中的类型声明、stub 与 build shim，便于后续逐步替换或验证。
5. 通过 binary-only 流程发布非官方 launcher、独立 CLI 二进制与 Electron 桌面安装包，不公开分发本仓库源码。

### 开发环境与产物

- 包管理器：Bun
- Node.js：`>=18`
- JavaScript 构建产物：`dist/cli.js`
- 本地 binary：`built-claude`
- 桌面安装包产物：`desktop/release/`

项目网站：<https://esonhugh.github.io/claude-code/>（功能导览、文档、基准结果与网页界面演示）。

当前发布版本为 `2.1.301`；发布历史、具体变更和验收边界统一记录在 [`CHANGELOG.md`](CHANGELOG.md)。

## 安装与运行

### 方式一：安装公开 launcher

公开包会根据 `process.platform` 和 `process.arch` 加载对应的平台二进制 optional dependency：

```bash
bun add --global @esonhugh/claude-code
claude --version
```

公开包仅包含 launcher 和平台二进制，不包含恢复源码。当前 release workflow 的普通平台包覆盖 Linux x64、Linux arm64、macOS arm64 和 Windows x64；不应假设其他 OS/architecture 组合（例如 macOS x64）已有产物。Linux 还会构建 baseline x64 和 musl 验证产物，但 baseline 不作为普通 npm 平台包。若当前平台没有对应 binary package，launcher 会返回缺少平台包的错误。

### 方式二：从 GitHub Release 下载二进制与桌面安装包

每次推送 `v*` tag 时，[`.github/workflows/release.yml`](.github/workflows/release.yml) 会自动构建并上传 CLI 独立二进制、四平台 Electron 桌面安装包以及统一校验文件至 [GitHub Releases](https://github.com/Esonhugh/claude-code/releases/latest)：

| 类型 | 平台 / 架构 | 产物文件 | 说明 |
| --- | --- | --- | --- |
| CLI 独立二进制 | Linux x64 | `claude-code-v<版本>-linux-x64`、`claude-code-v<版本>-linux-x64-baseline`、`claude-code-v<版本>-linux-x64-musl` | 单文件可执行程序（含 baseline / musl 变体） |
|  | Linux arm64 | `claude-code-v<版本>-linux-arm64`、`claude-code-v<版本>-linux-arm64-musl` | 单文件可执行程序（含 musl 变体） |
|  | macOS arm64 | `claude-code-v<版本>-darwin-arm64` | Apple Silicon 单文件可执行程序 |
|  | Windows x64 | `claude-code-v<版本>-win32-x64.exe` | Windows 64 位单文件可执行程序 |
| 桌面应用（Electron，实验性） | macOS arm64 | `claude-code-desktop-<版本>-mac-arm64.dmg`、`.zip` | 内置 `claude` sidecar，经 `claude web --stdio` 通信；未签名（首次打开需右键“打开”） |
|  | Linux x64 | `claude-code-desktop-<版本>-linux-x86_64.AppImage`、`claude-code-desktop-<版本>-linux-amd64.deb` | AppImage / Debian 安装包；未签名 |
|  | Linux arm64 | `claude-code-desktop-<版本>-linux-arm64.AppImage`、`.deb` | AppImage / Debian 安装包；未签名 |
|  | Windows x64 | `claude-code-desktop-<版本>-win-x64.exe` | NSIS 安装程序（可选安装目录）；未签名 |
| 校验文件 | 全平台 | `SHA256SUMS.txt` | 涵盖全部 CLI 二进制与桌面安装包的 SHA-256 校验和 |

### 方式三：从源码构建

```bash
git clone <repository-url>
cd claude-code
bun install
make build
./built-claude --version
```

`make build` 构建平台 binary，并生成根目录下的 `built-claude`；`make desktop` 会进一步打包本平台的 Electron 桌面安装包到 `desktop/release/`。

只构建 JavaScript CLI：

```bash
bun run build
bun ./dist/cli.js --version
bun ./dist/cli.js --help
```

## 主要功能

每项功能的作用、配置写法与可选值、不同配置下的终端效果见对应文档；完整索引见 [`docs/features/`](docs/features/README.md)，变更历史见 [`CHANGELOG.md`](CHANGELOG.md)。设置写入用户级或项目级 `settings.json`，使用时与现有 JSON 合并。

| 领域 | 功能 | 说明 |
| --- | --- | --- |
| 模型与 Provider | [OpenAI / Codex provider](docs/features/openai-provider.md) | 把 Claude Code 的模型换成 OpenAI（GPT / Codex）：用 ChatGPT 账号登录或 API key，工具、界面、命令照常使用；多一个 Codex 式的 `apply_patch` 工具，一次改多个文件；上下文窗口与 effort 档位跟随账号的模型目录；ToolSearch 按需加载工具不会让提示缓存失效 |
|  | [Google Gemini provider](docs/features/gemini-provider.md) | 把 Claude Code 的模型换成 Google Gemini（`CLAUDE_CODE_USE_GEMINI=1`）：首次启动主动配置 `GEMINI_API_KEY` 与 `GEMINI_BASE_URL`（默认 Google 接口），原生支持流式工具调用、思考签名、Google Search grounding 与前缀缓存 |
|  | [OpenAI 网络安全档位（Daybreak）](docs/features/openai-provider.md#网络安全访问档位daybreak) | OpenAI provider 下用 `/daybreak blue\|red\|off` 切换 OpenAI 的网络安全访问档位，请求自动带上 `access_programs` |
|  | [模型自动发现与 Gateway](docs/features/model-discovery.md) | 走自己的 API 网关或 OpenAI 兼容服务时，自动把网关提供的模型列进 `/model`，不用手打模型名 |
|  | [请求韧性：重试、回退模型与默认模型](docs/features/request-resilience.md) | API 过载或断线时自动重试；主模型一直过载或返回无法重试的错误时换备用模型；可以让无人值守任务一直等到额度恢复 |
|  | [Effort 档位](docs/features/effort.md) | 控制 Claude 每次「想多深」：低档快而省，高档慢而仔细；按模型保存（与官方共用 `modelSettings.<模型>.effortLevel`），可按会话切，也可给子代理单独指定；`-p` 与 SDK 默认 `high` |
|  | [Advisor 顾问模型（实验性）](docs/features/advisor.md) | 让主模型在关键节点向更强的模型请教（例如 Sonnet 干活、Opus 把关）：设置 `CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL=1` 后用 `/advisor` 选顾问；Claude 模式下先用服务端顾问，其他接入方式由本地 advisor 回答；走自定义网关前请先看文档里的注意事项 |
|  | [Codex Apps](docs/features/codex-apps.md) | 用 ChatGPT 账号登录 OpenAI provider 时，直接使用 ChatGPT 里连好的 App（GitHub、Gmail 等）：输入 `@codex-app:` 点名即可 |
|  | [客户端版本号（versionNumber）](docs/features/client-version-numbers.md) | 请求里带的客户端版本号默认跟官方 Claude Code 2.1.352、Codex CLI 0.170.0 一致；官方发新版时在设置里写 `versionNumber` 就能跟上，不用等新构建 |
| Agent 与编排 | [Agent 与后台任务](docs/features/agents.md) | Claude 把一部分工作交给「子代理」在后台做，你继续聊；可以查看、停止、续跑，也可以自己定义专用子代理 |
|  | [Agent Teams](docs/features/agent-teams.md) | 让 Claude 组一个小团队：一个负责人带几个队友并行干活，互相发消息、共享任务清单 |
|  | [Dynamic Workflow](docs/features/workflows.md) | 让 Claude 写一段编排脚本，一次调度多个子 Agent 分阶段、并行地干活；`/workflows` 看进度、保存成可复用的流程 |
|  | [背景会话、daemon 与 agents 视图](docs/features/background-sessions.md) | 把任务交给后台跑、终端立刻空出来；`/fork` 复制当前对话到后台并行探索，`claude agents` 一屏看谁在等你、谁在干活、谁做完了 |
|  | [独立会话通信](docs/features/peer-messaging.md) | 同一台机器上开着的几个 Claude 会话可以互相发现、互发消息：一个写代码，一个做 review，完成了喊一声 |
| 权限与安全 | [权限规则、权限模式与 Safe mode](docs/features/permissions.md) | Claude 什么时候要先问你：用规则提前放行或禁止，用模式整体调松或调紧；受保护路径在任何模式下都会问；未信任的文件夹在 `-p` 和 SDK 里也不载入自带的 MCP 批准和插件 |
|  | [自动模式（Auto mode）](docs/features/auto-mode.md) | 不用一条条点确认：由分类器判断每个操作是否安全，安全的直接做，危险的拦下；可以用一句话加自己的规则 |
|  | [Hooks 事件、匹配与输出校验](docs/features/hooks.md) | 在 Claude 做某件事之前或之后自动跑你的脚本：拦住危险命令、改完自动格式化、开局注入上下文；`-p` 下可以用 `defer` 先停下、回头再执行；同一个 hook 写在多处只跑一次 |
|  | [Bash 沙箱](docs/features/sandbox.md) | 让 Claude 跑的命令只能写项目目录、只能连你允许的域名、读不到你指定的密钥；开了以后命令可以不再逐条确认；Linux、macOS、Windows 都支持 |
| 工具 | [Tmux 工具（原 Terminal）](docs/features/terminal-tool.md) | 给 Claude 一个能持续交互的终端：开 REPL、操作 TUI、按 Ctrl+C，跑完自动通知；开了 Bash 沙箱时终端也在沙箱里跑 |
|  | [Monitor 工具](docs/features/monitor-tool.md) | 让 Claude 在后台盯着日志或命令输出，有新内容就自动叫醒它，不用反复 sleep 轮询 |
|  | [Code Mode（实验性）](docs/features/code-mode.md) | 设 `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` 启动后，Claude 只用一个 `REPL` 工具，写一段 JavaScript 一次调用 Read、Grep、Bash 等多个工具；每次调用照常走权限确认和 hook；以 auto / bypass 模式启动时脚本在后台跑，结果在同一轮送回；等待时你说话会结束等待，之后跑完的脚本在 Claude 空闲时开启新一轮 |
|  | [定时任务：Cron、/loop 与 ScheduleWakeup](docs/features/scheduled-tasks.md) | 让 Claude 按时间自动做事：「每 5 分钟看一下构建」「工作日早上 9 点汇总 PR」；`/loop` 一句话设定，Web/桌面端提供 `#schedule` 全画布管理与服务端常驻 Cron 守护进程 |
|  | [终端程序状态（OSC 7501）](docs/features/terminal-status.md) | 支持的终端能在标签页上显示 Claude 正在忙、在等你批准、还是已经做完，不用切回来看 |
| 上下文与记忆 | [记忆：auto memory 与 SQLite FTS5 检索](docs/features/memory.md) | Claude 把跨会话有用的事（项目约定、你的偏好）记到文件里，下次自动带上；可切换 SQLite 全文检索，提供 `Recall` / `Remember` 工具（后台子代理仅开放只读 `Recall`、支持 `/compact` 后自动召回与 `scope`/`scopes` 归一化）、30 天可恢复回收站，以及 Web/Desktop 跨项目记忆检索与缺失 `CLAUDE.md` 一键创建 |
|  | [自动压缩窗口](docs/features/compaction.md) | 对话太长时把早期内容压成摘要，请求超长时先压缩再重试；`/autocompact`（`/context-window`）在 128k / 200k / 272k / 500k / 1M / `auto` 档位间选择（按模型分别保存，CLI / 无头 / Web / 桌面端 / `claude ssh` 四端窗口口径一致），`CLAUDE_CODE_MAX_CONTEXT_TOKENS` 强制指定窗口，`/compact` 手动压缩；可换成只保留最近用户消息原文的 Codex 式压缩（`compact.mode: "codex"`），或用 `compact.keepRecentRatio` 让自动压缩原样多保留最近几轮 |
|  | [Prompt context 与 Tool search](docs/features/prompt-context.md) | 让每次请求更省 token：提示词分层利于缓存，MCP 工具用到时才加载，大量同类工具只发一行汇总 |
|  | [Agent 基准测试套件（bench/）](docs/features/agent-bench.md) | 仓库里的基准工具：多个 CLI × Claude / ChatGPT 账号跑同一批任务，逐请求记录，算命中率、token、API 等价花费并画图；公开基准带防污染扰动 |
|  | [缓存命中与用户体验基准](docs/features/cache-benchmark.md) | 本 fork 与官方 Claude Code、Codex、opencode、pi、oh-my-pi 跑同一批真实任务：缓存命中率、token、API 等价花费、启动速度与稳定性（附图表） |
|  | [用量、成本与状态](docs/features/usage-and-cost.md) | `/usage` 看本次会话花了多少钱、用了多少 token；`/stats` 看长期使用习惯；恢复会话后成本继续累计 |
| 界面与交互 | [会话命令](docs/features/session-commands.md) | 本 fork 新增或补齐的斜杠命令：`/recap` 回顾、`/cd` 换目录、`/focus` 精简显示、`/autocompact` 调压缩时机、`/usage` 用量等；退出时的恢复提示和 `--resume` 恢复 worktree 会话 |
|  | [自主 Goal](docs/features/goal.md) | 给 Claude 一个「做到才算完」的条件（如「所有测试通过」），每轮结束时自动检查，没达成就继续干 |
|  | [快捷键与 Vim 模式](docs/features/keybindings-vim.md) | 自己改快捷键、回合中途排队或立即插话、在输入框里用 Vim 的选择和括号跳转 |
|  | [自定义 UI / Branding 与 Status line](docs/features/branding.md) | 改界面上显示的产品名、换掉 Logo 的 ASCII 图，用自己的脚本定制底部状态栏 |
|  | [/diff 视图](docs/features/diff-view.md) | 全屏右侧 diff 面板：会话 / 未提交 / 分支三种基准、按轮次回看、把单个文件 diff 附到下一条提示 |
|  | [Claude Web](docs/features/web-ui.md) | `claude web` 在浏览器里用 Claude Code：公式、Mermaid、代码和 diff 按网页渲染，上传并预览 PDF / Office 文档（没有 LibreOffice 也能看 PPTX）、在图片、代码、PDF 和幻灯片上直接评论，回合中途插话或立刻打断，刷新页面不丢最后一轮和排队的消息，右侧面板看状态、agent、终端抽屉、workflow 看板、后台任务和 Mods，网页里切换 Claude / OpenAI / Gemini 与 OAuth / API key；外观默认沿用 CLI 的 `/theme`，打印一律白底；默认只监听本机，局域网访问需显式开启 |
|  | [Claude Web 界面导览](docs/features/web-ui-tour.md) | 按一次真实操作的顺序一步一张截图：改代码、确认命令、Status、后台 agent、`@` 发消息、排队插话、终端、workflow、文件评论、项目与任务看板、深色外观 |
|  | [Claude Web 项目](docs/features/web-projects.md) | 在 `claude web` 里建项目：协调者把活拆成任务派给多个 worker 并行做，右侧看每个任务的过程、批准、发消息、停止和审阅；项目和任务存在本机 SQLite，重启后能接着聊 |
|  | [Claude Web 会话配置](docs/features/web-session-config.md) | 每个 `claude web` 会话单独选插件（含 Mod）、MCP 服务器、channel 和是否运行 hooks，不改全局设置；常用组合存成配置方案，起始页新建会话时选用，项目协调者也可指定；Channels 弹窗显示哪个会话在接收消息 |
|  | [桌面应用（Electron，实验性）](docs/features/desktop-app.md) | 把 claude web 装成 Windows、macOS、Linux 桌面应用：自带 `claude` binary，经 `claude web --stdio` 管道通信，不占本机端口；窗口原生外观跟随网页的浅深色设置；随 GitHub Release 自动发布四平台安装包（未签名），也可从源码构建（`make desktop`） |
|  | [调试日志](docs/features/debugging.md) | 遇到问题时打开详细日志，看清楚 Claude Code 在后台做了什么、请求发到了哪 |
|  | [遥测与反馈](docs/features/telemetry.md) | 默认不向 Anthropic 发送使用数据，`/feedback` 和问卷已删除，`claude reset-identity` 可更换 device id；需要时一个环境变量打开遥测；设了 `DO_NOT_TRACK=1` 则一律不发 |
| 远程执行 | [Direct Connect](docs/features/direct-connect.md) | 在一台机器上 `claude server`，在另一处用 `claude cc://...` 连过去：工具在 server 上执行，界面和权限确认在你这边 |
|  | [SSH Remote](docs/features/ssh-remote.md) | `claude ssh 主机` 让 Claude 在远程 Linux 机器上读写文件、跑命令，界面和权限确认留在本机；API 凭据不离开本机 |
| 插件与扩展 | [插件与 Marketplace](docs/features/plugins-marketplace.md) | 从插件市场一键安装命令、skill、agent、hook 和 MCP，装完 `/reload-plugins` 立即生效；支持 `claude plugin eval` 评测、`--json` / `--accept-command`、`skills-dir` / `archive` / `command` 来源、`cc-plugin-*` 内置插件与 `.in_use` 缓存保护；团队可自建 marketplace |
|  | [MCP 配置与认证](docs/features/mcp.md) | 接入外部工具服务器（数据库、浏览器、内部 API 等）；配置错一条只跳过那一条，`/mcp` 查看状态、重连、登录；`mcp add -s project` 不改动 `.mcp.json` 里的其他内容，`mcp add-json` 可从标准输入读取；`claude web` 能显示 MCP Apps 界面 |
|  | [Skills](docs/features/skills.md) | 把一套做事步骤写进 SKILL.md，用 `/名字` 调用，或让 Claude 在合适时自动使用；`/skill-doctor` 找出从没用过却占提示的 skill |
|  | [Channels](docs/features/channels.md) | 让 Telegram、Discord 或你自己写的 MCP server 把消息推进正在运行的会话，还能在手机上远程批准工具调用 |
|  | [Mods / Function Hooks](docs/features/mods.md) | 用一个 JS/TS 文件改造 Claude 本身：加命令、拦截或改写工具调用、编译沙箱 Wasm、在界面上加状态条、侧边面板与被动 Backdrop SVG，终端和 `claude web` 里都能显示（作者声明与运行时核心契约均已对齐官方 2.1.352，150 事件、CAS、`vcs.*` 多仓 `/diff`、`process.*` 与 `http.stream`/`model.stream`） |
|  | [Mods 远程客户端（stream-json）](docs/features/mods-sdk-client.md) | 给桌面 / IDE 等外部界面用的协议：通过 stream-json 让 Mod 把界面画到你自己的前端上，并把点击、输入传回来 |
|  | [Agent SDK 与 stream-json 控制协议](docs/features/agent-sdk.md) | 在自己的程序里调用 Claude：官方 Agent SDK（TS / Python）可以直接驱动本 fork 的 CLI（`v2.1.301` 推荐精确锁定 TS `0.3.352` / Python `0.2.189`；`v2.1.302`（`dev`）起支持 TS `0.3.358` / Python `0.2.205`，内附版本对照表），用 `env` / `settings` / `plugins` 打开 fork 功能（附示例）；`system/init`、`stream_event`、`result` 的字段和 refusal、`/clear`、任务事件按官方 2.1.352 输出 |
|  | [VS Code 插件](docs/features/vscode-extension.md) | 让官方 VS Code 插件改用本 fork 运行：面板里的 `/status`、`/usage`、`/memory`、`/sandbox` 等对话框都能正常打开 |
| 开发与发布 | [构建、发布与终端验收工具](docs/features/build-and-release.md) | 给贡献者：怎么从源码构建出可运行的 binary、怎么和官方版本对照、发布流程做了什么 |

## 开发约定

推送前先跑快速检查（只 lint/typecheck 并测试相对 `origin/dev` 改动的文件，CI 很少再因此失败）：

```bash
bun run check:changed
```

修改 TypeScript 后至少运行：

```bash
bunx tsc --noEmit --pretty false
bun run build
bun run lint
bun run audit:missing
git diff --check
```

涉及 binary、CLI 入口或交互行为时，再运行：

```bash
make build
./built-claude --version
./built-claude --help
```

本项目仍包含恢复阶段的类型边界。修复类型时应优先使用精确 interface、discriminated union、`unknown`、assertion function 和 type guard，避免为消除局部错误而放宽全局核心类型。

## 技术文档（Ref）

### 入门与构建

- [`docs/README.md`](docs/README.md) — 文档中心、分类和推荐阅读顺序。
- [`docs/features/`](docs/features/README.md) — 每项功能的说明、配置与终端效果。
- [`docs/guides/build.md`](docs/guides/build.md) — 环境要求、构建、运行、验证和故障排查。
- [`docs/guides/secondary-development.md`](docs/guides/secondary-development.md) — 恢复源码的二次开发流程与约束。
- [`docs/guides/recovery-workspace.md`](docs/guides/recovery-workspace.md) — 源码恢复背景、目录和恢复方法。
- [`docs/guides/agent-development.md`](docs/guides/agent-development.md) — Agent、Tool、Hook 和 Plugin 入门。

### 架构

- [`docs/architecture/runtime-internals.md`](docs/architecture/runtime-internals.md) — CLI、REPL、查询循环、工具和 Agent 主链路。
- [`docs/architecture/agent.md`](docs/architecture/agent.md) — AgentTool、runAgent、前后台运行与恢复。
- [`docs/architecture/agent-team.md`](docs/architecture/agent-team.md) — Team、共享任务、消息和协调者生命周期。
- [`docs/architecture/workflow-orchestration.md`](docs/architecture/workflow-orchestration.md) — Workflow、Agent、Skill、Hook、权限和隔离。
- [`docs/architecture/plugin-marketplace.md`](docs/architecture/plugin-marketplace.md) — Plugin 与 Marketplace 模型。
- [`docs/architecture/agent-sdk-exports.md`](docs/architecture/agent-sdk-exports.md) — Agent SDK 导出面和扩展 API。

### SSH、Workflow、研究与历史

- [`docs/design/ssh-local-ui-coherence.md`](docs/design/ssh-local-ui-coherence.md) — SSH transcript、远端补全、settings/Auth 边界与交互一致性设计。
- [`docs/research/prompt-context-optimization.md`](docs/research/prompt-context-optimization.md) — Prompt context 构成、精简结果、测量方法与剩余风险。
- [`docs/features/cache-benchmark.md`](docs/features/cache-benchmark.md) — Claude OAuth、ChatGPT OAuth 与官方 Claude Code、Codex、opencode、pi、oh-my-pi 的缓存命中、token、API 等价花费、启动与稳定性对比（2026-11-07，附图表）。
- [`docs/research/claude-mods.md`](docs/research/claude-mods.md) — Mods 契约、生命周期、官方证据与本地兼容性边界。
- [`mods-test.md`](mods-test.md) — Mods 收口测试方案、验收结果与证据索引。
- [`docs/design/workflow-runtime-parity.md`](docs/design/workflow-runtime-parity.md) — Workflow runtime parity 的行为和证据边界。
- [`docs/workflows/`](docs/workflows/) — Workflow 示例、兼容性材料和测试 fixture。
- [`docs/research/`](docs/research/) — 二进制分析、CCH、Workflow 和 Codex 对比研究。
- [`docs/archive/`](docs/archive/) — 已完成计划、测试计划和历史实施记录。
- [`CHANGELOG.md`](CHANGELOG.md) — 权威的本地变更与发布记录。

研究和归档文档描述的是特定时间点，不应直接视为当前行为保证；当前使用方法以 README、`docs/features/` 和源码为准，历史与验收记录以 CHANGELOG 为准。

## 安全与适用范围

本仓库用于授权的研究、调试和二次开发。恢复或修改后的 binary 不应未经独立安全、遥测、更新和权限审查直接用于生产环境。

请勿提交 `.env`、`~/.codex/auth.json`、API key、OAuth token、cookie、证书或其他私有配置。涉及外部 provider、插件、MCP、Workflow 和自动化任务时，应先确认权限范围及其对本地或共享环境的影响。
