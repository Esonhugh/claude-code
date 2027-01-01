# 变更日志

本文档记录基于 Claude Code `2.1.88` 恢复源码之后的本地版本演变，按版本与发布日期从新到旧归类整理。

记录规则：

- 版本条目固定为 `## YYYY-MM-DD - vX.Y.Z - 标题`，按版本号与日期从新到旧排列。
- 每个版本条目依次包含 `版本状态`、`关联提交`、`变更内容`、`测试覆盖` 四个三级章节，每节至少一个顶层 `- ` 条目。
- `变更内容` 按 `#### 新功能` / `#### 变更与对齐` / `#### 修复` / `#### 文档与工具` 分组，每条 release note 独立成行并以 `- ` 开头。
- `## 2.1.88 base` 固定放在文件末尾作为基线；`bun run check:changelog` 为格式与版本一致性的可执行门禁。

## 2026-12-31 - v2.1.302 - Web/桌面端多卡片悬浮工作台、SSH 全链路与 MCP App 右侧栏、3 作用域交互式 /config 与进程内热重载、甜点区 autocompact 及 Agent SDK 0.3.358 对齐

### 版本状态

- 发布候选：`dev` 合并到 `master` 后打 tag `v2.1.302`。汇总 `v2.1.301` 之后合入的多卡片悬浮工作台、SSH 两级代理与远端完整对等、右侧栏 `MCP App` / `Mods` 同级页签、视频 `206` 拖动与分块上传、代码库瘦身、十子系统跨状态审计修复、手动批量保存与进程内热重载（Hot Reload）、3 作用域 `/config` 隔离与双向实时同步、高密度 `SessionConfig` 单分区过滤与 2 列网格、长上下文甜点区自动压缩边界与 `100k–1M` 八档统一方案，以及官方 Agent SDK `0.3.352`–`0.3.358` / Python `0.2.205` 协议与沙箱对齐（PR #1799、#1801、#1803、#1804、#1806、#1808、#1809、#1811、#1812、#1814、#1815、#1817、#1819，Issue #1798、#1800、#1802、#1805、#1807、#1810、#1813、#1816、#1818、#1822）；`Makefile`、`README.md`、`site/build.ts`、`video/` 与 Wiki（`docs/features/`）同步至 `2.1.302`，`package.json` 保持 `0.0.0-dev`。

### 关联提交

- 核心 PR / Issue（`v2.1.301..dev` 及伴随修复 PR #1814、#1817、#1819）：#1798/#1799 StartPage 单行防折行与 SSH Stdio Auth Proxy 二级回退；#1800/#1801 桌面/网页视频 `206` 拖动与协调者 `@task` 精准路由；#1802/#1803 代码库精简与重复模块去重；#1804 Desktop/Web over SSH 远端文件访问、stdio 上传 `Content-Length` 与跨环境路径修复；#1805/#1806/#1812 SSH 安全隔离加固、富文本远端权限弹窗、3 次退避自动重连与 `/reconnect`、远端 RPC/fork/transcript 镜像及 macOS 目标；#1807/#1808/#1809 多卡片悬浮工作台、`#schedule` Cron CRUD 与 `#customize` 七分栏工作区及官网基准图表修复；#1810/#1811 右侧栏 `MCP App` 与 `Mods` 同级页签；#1813/#1814 十子系统跨状态审计修复、彻底移除遗留 `WebSettings.features`（「功能开关」）、进程内热重载（`reload_auth` + `apply_session_config`）、高密度 `SessionConfig`（4 标签单分区切换/搜索/修改圆点/2 列 Channel 网格）、3 作用域 `/config` 手动批量保存与双向实时同步；#1815 审计与配置同步全量文档更新；#1816/#1817 重新划分长上下文甜点区自动压缩边界、统一 `auto` + `100k–1M` 八档选择、补齐 OpenAI `/v1/models` 窗口提取与小窗口附件比例封顶，并同步 `/context` 与 `ContextPane` 静态前缀抬升口径；#1818/#1819 对齐官方 Agent SDK `0.3.352`–`0.3.358` / Python `0.2.205` 启动期 stdin `initialize`、`session_state_changed` 与 `sandbox` Schema 兼容；#1822 忽略已销毁/正在停止会话迟到的 `onSSHReady` 与残余 stdout 行，防止复活已删除的 `session_ssh` 元数据。

### 变更内容

#### 新功能

- **Web/桌面端多卡片悬浮工作台与全画布管理视图（#1807、#1808）**：沉降导航轨整合新对话、`#schedule` 定时任务控制台（直接读写 `.claude/scheduled_tasks.json` 与 `/api/schedules` CRUD）、`#customize` 七分栏扩展中心（Plugins / MCP / Skills / Hooks / Mods / Channels / Memory），`Projects` 直接按本地目录与 SSH 主机分组并以四方块图标区分协调者专项；支持桌面端侧栏折叠、自适应多分辨率窗口边界与缺失 `CLAUDE.md` 一键创建（`POST /api/ext/memory`，#1813/#1814）。
- **右侧栏 `MCP App` 与统一 `Mods` 同级页签（#1810、#1811）**：`claude web` 与 Electron 桌面端在右侧可编辑标签栏中将检测到的 `ui://` MCP Apps 与 `Mods` 提升为与 `Status` / `Tmux` / `终端` 同级的一级页签，并保留内联工具卡片与沙箱隔离。
- **前端交互式 3 作用域 `/config` 配置中心、手动批量保存与双向实时同步（#1813、#1814）**：新增共享无头配置桥 `src/cli/configControl.ts` 与 `resetGlobalConfigCache()`，在 `print.ts` 与 `QueryEngine.ts` 双宿主绑定 `getPrintConfigRows()` 并实现支持 `scope`/`unset`/`entries` 批量的 `list_config` / `set_config` / `sync_config` SDK 控制请求；服务端新增 `SessionManager.broadcast()`、`GET/PUT /api/ext/config` 与 `syncConfigEverywhere()` / `watchSessionSettings()`；前端 `Settings` 收敛为 **3 个标签页**（`常规` / `用量` / `配置 (/config)`），彻底移除遗留 `WebSettings.features`（`FEATURE_KEYS` / `FeatureKey`，「功能开关」），`/api/settings` 严格校验 `{ uiName?, daybreak? }` 并对 `features` 返回 HTTP `400`，统一由 `/config` 作为单一真相源（`promptSuggestionEnabled` 按会话经 `get_settings` 派生，不再跨会话污染 `set_prompt_suggestions_paused`；`theme` 与 `prefersReducedMotion` 经 `/api/info` 在 `config_changed` 时同步）。提供 **`Web 全局` / `Desktop 全局`**（`~/.claude/<web|desktop>/settings.json` + `.claude.json`）、**`项目共享`**（`<目录>/.claude/settings.json`）与 **`项目本地`**（`<目录>/.claude/settings.local.json`）三档作用域切换（绝不读写 CLI 共享的 `~/.claude/`；无项目/工作区或 SSH 会话时禁用项目/本地作用域；每行展示当前生效来源徽章与 `恢复继承`），且 `常规 -> 界面名称` 与 `/config` 全部控件改为本地草稿暂存、保存前零写入，通过弹窗底部统一粘性保存栏（`保存更改 (N)` / `放弃更改`）批量落盘并广播同步（三语 1,128 键零重复）。
- **高密度 `SessionConfig` / `ProfilesDialog` 与保存后进程内热重载（#1813、#1814）**：修改 API Key / Base URL / OAuth / 登出时通过 `reload_auth`（配合 `syncHostAuthEnv` 与跨 Provider `reset_model`）在运行中的本地会话与协调者进程内立即生效；`SessionConfigDialog`、配置方案（`PATCH/DELETE /api/session-profiles/:id`）与 `ProjectDialog` 保持单一 **`保存`** 主按钮并通过 `apply_session_config` 原地热更新 `flagSettingsPath`、插件、MCP 服务器、Hooks、`allowedChannels` 与协调者指令/子代理模型（不重启本地子进程也不打断挂起审批，仅远端 SSH 会话回退为进程重启）；针对多插件/多 MCP/多 Channels 场景提供 4 枚单分区切换标签（`插件与 Mod` / `MCP 服务器` / `Channels` / `Hooks 与 Mod`，带修改圆点与主题强调色激活高亮，移除堆叠「全部」视图与折叠箭头，每次仅渲染一个分区卡片）、按分区搜索过滤与 `仅看已自定义 (N)`、`恢复继承`、宽敞滚动容器（`min(380px, 46dvh)`）、Channel 2 列紧凑网格（`全选`/`清空` 与主题强调色复选框）以及 `#customize` `McpBody`/`ChannelsBody` 搜索框；`#customize` 切换技能或保存 Mod 源码同步广播 `reload_skills` / `reload_plugins`；新增按路径锁与 `cronSchedulers` 服务端后台守护进程，常驻期间自动触发过期与周期性定时任务并持久化非工作区已注册目录。
- **SSH 全链路对等、两级认证代理与 macOS 目标（#1798、#1799、#1804–#1806、#1812）**：认证代理采用 `ControlMaster -R` Unix Socket → `CLAUDE_CODE_SSH_STDIO_PROXY=1` 透明 Stdio Tunnel 两级回退；支持富文本远端权限弹窗、3 次退避自动重连（`1s/3s/6s`）与手动 `/reconnect`、远端 `model`/`mcp`/`context`/`rewind`/`diff`/`cd`/`effort`/`autocompact`/`clear` RPC 委派、SSH 会话镜像（`~/.claude/web/ssh-transcripts/`）与后台分叉及 macOS 远端目标；补齐 Web/Desktop over SSH 远端文件树、预览、分块上传与宿主默认模型透传。

#### 变更与对齐

- **Agent SDK `0.3.352`–`0.3.358` 与 Python `0.2.205` 兼容性对齐（#1818、#1819）**：`--await-initialize` 首行 `initialize` 支持 launch-scoped `mcpServers`（配合 `--initialize-fields` 的 `settings`/`disallowedTools`/`additionalDirectories` 及 `--managed-settings-in-initialize` 的 `managedSettings`）并在 `init()` 前应用启动配置，返回 `mcp_servers_applied`、`settings_applied`、`disallowed_tools_applied`、`additional_directories_applied`、`managed_settings_applied` 布尔回执及 `SDKLocalPlugin.requiredByOrganization`；新增 `CLAUDE_CODE_SDK_READS_SESSION_STATE=1` 输出 `sdk_host_only: true` 的 `system/session_state_changed`（含 MCP `elicitation` 期间的 `requires_action` 与 `run()` 全周期微任务 flush）并支持 `CLAUDE_CODE_BG_TASKS_REPORT_RUNNING=0`，修复 TS SDK 双向后台子代理与 Python `0.2.205` `wait_for_background_agents=True`；`sandboxTypes.ts` / `sandbox-adapter.ts` 兼容 `credentials.preset: 'standard'` 及 `2.1.358` 的 `limits`、`network.{covers,allow,ask,deny}`、`filesystem.{allow,deny,ask}` 并归一化为生效规则。
- **甜点区 `autocompact` 边界重划、八档 `100k–1M` 统一与跨子系统护栏（#1816、#1817、#1813、#1814）**：统一 CLI `/autocompact`（`80` 列终端单行 `gap=2` 滑块）、Web 与 Desktop 模型菜单档位为 `auto -> 100k -> 128k -> 200k -> 272k -> 320k -> 400k -> 500k -> 1M`；`/v1/models` 与内置表均未给出窗口上限时三端开放全部八个数值档位至 `1M`（`auto` 保留 `200k` 保守默认）；`auto` 在未显式带 `[1m]` 时从甜点区 `[200k, 272k, 320k, 400k]` 选取不超过物理上限的最大档（1M 旗舰模型默认 `400k`），并对阶梯计费/轻量模型收口（Haiku 5.5 `128k`、Gemini 2.5/3.1 Pro `200k`、OpenAI 无 `[1m]` 与 Gemini 2.5/3 Flash `272k`）；OpenAI / 兼容网关 `/v1/models`（`data[]`）逐字段校验正整数窗口（`max_input_tokens -> context_window -> context_length`，跳过 `0`/空值）及 `max_context_window`；重度静态 MCP/`CLAUDE.md` 前缀导致 `model-default` 对话净空 `< 80k` 时自动沿档位向上抬升，并经 `resolveSessionAutoCompactWindow` 同步更新 `/context` 与 Web/Desktop `ContextPane`；`100k`/`128k` 小窗口下压缩后文件与 Skill 恢复预算按 `autoCompactThreshold` 的 `22%` / `12%` 比例封顶，一致覆盖自动压缩、`codexCompact`（透传 `recompactionInfo`）与手动 `/compact`；同时保留 `SettingsSchema().autoCompactWindow` `'auto'` 字面量、`resumeOnce` 显式 `contextWindow: null`、递归 `mergeFlagSettingsInline` 与 `clearStartupEffort()`。
- **彻底清理遗留 `WebSettings.features`、无头门控打通与后台记忆权限收紧（#1813、#1814）**：删除遗留 `WebSettings.features` 并统一由 `/config` 驱动各会话独立的 `promptSuggestionEnabled`（实时气泡与关闭时中止在途生成，不跨会话篡改 `promptSuggestionsPaused`）、`agentSummary`（仅在 `getSdkAgentProgressSummariesEnabled()` 开启时摘要）与 `memory.extraction`（显式非 `'off'` 时放行非交互提取、非 TTY 纯净 NDJSON 停机、`35s` `destroy()` 宽限与 `respawn()` 清理延迟提取）；恢复 `/compact` 后自动 SQLite 记忆召回，后台异步子代理收紧为仅开放 `Recall`，`RecallTool` 兼容归一化单数 `scope` 与字符串 `scopes`（保持严格 `additionalProperties: false`）。
- **代码库瘦身与安全边界加固（#1802、#1803、#1805、#1806、#1813、#1814）**：移除失效内部特性与重复模块；加固 SSH 参数防注入、远端凭据隔离与 `ProxyCommand` 防护；第三方 `ANTHROPIC_BASE_URL` 网关跳过一方 Advisor tool-changes / `role: "system"` 通知；自定义 OpenAI 网关 `getSmallFastModel()` 合理回退；`managedEnv.ts` 移除键后自动回滚至 `launchEnv`；`CI=true` 下 `CLAUDE_CODE_WEB_MANAGED_AUTH=1` 仅限定 GUI 入口；区分 UI 保存密钥与 CLI `/login`。

#### 修复

- **无头/远端 `/clear` 历史残留与 `cc://` 控制桥修复（#1813、#1814）**：修复 `src/QueryEngine.ts` `setMessages` 未原地修改 `mutableMessages`（改为 `splice(...)`）导致 `claude ssh`、`cc://`、Web、Desktop 与 SDK `ask()` 在 `/clear` 后仍把旧历史发回模型的问题；`useSSHSession.ts` 处理 `conversation_reset` 同步清空消息/费用/cwd 并更新新 `session_id`，重连降级清除 `dangerouslySkipPermissions: false`；`useDirectConnect.ts` 补齐完整 `remoteSessionControl`（含 `getMcpStatus()`）与服务端连接/模型横幅；终端远端 `/fork` 显式回显引导提示。
- **视频 `206` 拖动、协调者 `@task` 路由、SSH 分叉与模型缓存竞态修复（#1800、#1801、#1804、#1813、#1814、#1822）**：修复桌面端/Web stdio 视频 Seek 截断与无 `Content-Length` 上传 `411` 错误；修复协调者 `@task` 误转发与 SSH 分叉缺失 `onSSHReady`/`projectId`；忽略已销毁/正在停止会话迟到的 `onSSHReady` 与残余 stdout 行，防止删除会话后复活 `session_ssh` 元数据（#1822）；`watchSessionSettings` 持久化引擎驱动 `system/status` `permissionMode`；按 Provider 隔离前端模型列表缓存，修复 `openaiModelOptions` 慢响应覆盖新缓存、`servedModelCatalog` 作用域校验、`removeStoredApiKey('openai')`、`set_cwd` 缓存刷新与 `deliverScheduledTask` 复用 `spawnConfig`。
- **桌面端 Shell 环境解析、BrowserView Portal 遮挡与国际化修复（#1813、#1814）**：修复登录 Shell 环境 marker 解析缺失与 `BuiltinBrowser` 对 `document.body` Portal 弹窗的遮挡联动；修复 `zhText.json` 最长前缀匹配、弹窗/Toast 层级与 `protocol.test.ts` `promptSuggestions` 快照断言；修复 `REPL.submit.test.ts` 与 `build-isolated.test.mjs` 基线回归及 `extensions.test.ts`/`account.test.ts` 同进程 `mock.module` 泄漏。

#### 文档与工具

- **Wiki、设计文档、README、官网与交互式 Demo 同步**：汇总更新 `CHANGELOG.md`、`README.md`、`desktop/README.md`、`docs/README.md`、`docs/articles/`（`why-this-fork.en.md`、`why-this-fork.zh-TW.md`）、`docs/features/`（`README.md`、`web-ui.md`、`web-ui-tour.md`、`web-projects.md`、`desktop-app.md`、`web-session-config.md`、`compaction.md`、`session-commands.md`、`openai-provider.md`、`memory.md`、`ssh-remote.md`、`direct-connect.md`、`scheduled-tasks.md`、`channels.md`、`agent-sdk.md`、`advisor.md`、`model-discovery.md`、`mcp.md`、`sandbox.md`、`build-and-release.md`）以及 `docs/design/`（`claude-web.md`、`claude-web-project.md`、`web-desktop-workbench-ui.md`），同步更新官网首页 `site/src/home.html`（400k 甜点区、`100k–1M` 八档、Mods `2.1.352` 与悬浮工作台特性）及 `/web-demo/`（`web/src/demo/mock.ts` 补齐 3 作用域 `/config`、4 标签 `SessionConfig`、400k 甜点区并修复 `DemoSocket.send` `queueMicrotask` 异步回调竞态；`web/src/demo/tour.ts` 移除云端位置文案），并修复 `site/` 基准图表布局（#1809），以及 `video/`（新增 `video/scripts/sync-version.mjs` 与 `video/src/version.ts` 自动跟随 `Makefile` `VERSION` 同步 `v2.1.302` / `Release302` 并接入 `make release-check`）。

### 测试覆盖

- **合并 `#1816` / `#1817`、单分区 `SessionConfig` 与两轮跨子系统复测（PR #1814 已合入 `dev`）**：`configRows.test.ts`（隔离 **18 pass / 0 fail**）、Engine / CLI SDK / StatusLine / Mods / SSH / DirectConnect（**50 pass / 0 fail**）、Compaction / Context / Settings / Model Discovery 套件通过且 `sessionCompact.mods.test.ts` 独立复跑 **35 pass / 0 fail**、Memory / Recall（**13 pass / 0 fail**）、Web 12 文件（`261 pass / 0 fail`；`08843ccf` 后复跑 `SessionConfig.test.ts` 等 5 文件 **93 pass / 0 fail**）、`make desktop-test`（**23/23**）、三语 locale `1,128` 键零重复、PR `#1814` 修复 6 项 CI/SSR/E2E 回归（`dcb3dc6d`）与 `/web-demo/` `mock.ts`（`315cf135`）后 **GitHub Actions `17/17` 全绿**（含 Linux/ARM64/macOS/Windows 打包与 E2E）。
- **Agent SDK `0.3.358` / Python `0.2.205` 对齐与测试域名脱敏（PR #1819 与发布准备）**：SDK / 沙箱 / 协议契约单元测试（**77 pass / 0 fail**）与独立编译二进制黑盒验证通过；`advisorToolChanges.test.ts` 与 `gateway-compat-1761.test.ts` 测试域名脱敏为 `gateway.example.com` 后复测通过。
- **三端二进制、真实网关与 `/web-demo/` 交互验证**：基于 `./built-claude` 与兼容网关（`https://gateway.example.com/v1` `neo/deepseek-flash`）完成 CLI `tmux`（`claude-opus-5-5` 默认 `400k` 单行九档滑块、未知网关开放 `100k–1M`）、Web Playwright（3 页签无 `Features`、`ModelMenu` 九档切换、`SessionConfig` 4 枚单分区切换标签、频道主题强调色）、第二轮跨子系统矩阵（`ROUND_2_CROSS_MATRIX_ALL_PASS`，`0` 报错）、`make desktop-e2e`、`ssh.tui.binary.test.ts`（真实 `sshd`）与 `/web-demo/` Playwright 验证（`WEB_DEMO_VERIFY_ALL_PASS`）。
- **文档与构建门禁**：`make release-check`（含 `bun run check:changelog 2.1.302`、`video/scripts/sync-version.mjs --check 2.1.302`、`bun run test:changelog`、`scripts/check-readme-test-paths.mjs`、`build:web`、`tsc --noEmit`、`lint`、`check-web-size`、`git diff --check`）、`scripts/build-wiki.mjs`（52 页）、`site/`（`bun run check` + `bun build.ts` 470 文件）与 `video/`（`bun run lint`）全部通过。

## 2026-12-22 - v2.1.301 - 官方 2.1.333–2.1.352 全面对齐（权限/沙箱/Hooks/插件/MCP/网关/Mods 150 事件）、Web/桌面端 Context Inspector 与 SSH/Auto Mode 升级

### 版本状态

- 已发布版本：`v2.1.301`。完整闭环官方 Claude Code `2.1.333`–`2.1.352` 增量特性与修复对齐追踪（Issue #1747 及其全部子单 #1755–#1763），同时汇总 `v2.1.300` 之后合入的 Web/桌面端可视化 Context Inspector、内置浏览器、长会话性能优化、SSH Host 与 Gemini SSH 隧道、OpenAI API Key Auto Mode 及 Effort 同步修复（PR #1750、#1753–#1754、#1764–#1767、#1769、#1774–#1775、#1777–#1779、#1781–#1787、#1789–#1791、#1793–#1794）；`Makefile`、`README.md`、`site/build.ts` 与 Wiki（`docs/features/`）同步至 `2.1.301`，`package.json` 保持 `0.0.0-dev`。

### 关联提交

- 核心 PR / Issue（`v2.1.300..dev`）：#1750 Gemini 并行 fork 子代理保留完整回合内容与 `thoughtSignature`；#1752/#1753 `web/dist/assets.json` Brotli 预压缩（13.75 MiB → 4.08 MiB）；#1749/#1754 Web/桌面端可视化 Context Inspector 与宽屏看板；#1755/#1764 整包 `tool_use.input` 网关流式兼容、`2.1.352` 客户端版本与定价、`CLAUDE_CODE_WEB_SEARCH_MODEL`、配置备份恢复与并发上限提升；#1756/#1765 MCP 单参数级 `deny`/`ask` 规则、Bash `xargs`/超长 heredoc 修复与 `webFetchAllowRulesSkipAsk`；#1757/#1766 沙箱 `allowLocalPorts`、`allowNewRepositories`、`credentials.preset` 与 Monitor/Node 代理；#1758/#1767 顶层 `Interrupt` Hook、输入字段扩充与边界修复；#1768/#1769 Web 结构化表格渲染 `/list-agents` 与本地斜杠命令；#1770–#1773/#1774 Web/桌面端媒体预览、图片缩放拖拽、终端输入修复与内置浏览器；#1775 Windows Desktop E2E 8.3 短路径与 ConPTY 修复；#1777 Web 工作区缓存失效与实时性修复；#1776/#1778 Web/桌面端长会话卡顿、流式重复解析与 DOM/内存优化；#1762/#1779 多次 Compaction Transcript 膨胀、Workflow 断点续跑/单 Agent 停止与 `-p` thinking 结尾修复；#1780/#1781 Web/桌面端支持选择 `~/.ssh/config` Host 启动 `claude ssh` 会话；#1761/#1782/#1786 自定义网关 `--resume` 保留 `thinking`、首包空闲超时、403 区分、OTEL 费用/休眠准确性与 `customHeadersHelper` 动态请求头；#1760/#1783/#1791 MCP 后台大结果落盘、单畸形工具隔离、敏感脱敏、移除废弃 XAA、MCP Server 事件订阅与 forks/subagents MCP Tasks；#1759/#1784/#1787 `/plugin install` 直接 Git URL 安装与会话热加载、`.trash` 保护、`pluginRedirects`、`validate`/`list --json`/清理告警与 64KB frontmatter 上限；#1763/#1785/#1794 Mods `2.1.329 → 2.1.352` 完整契约升级（128 → 150 事件、CAS、`vcs.*` 多仓 `/diff`、`process.*` 交互句柄、`http.stream`/`model.stream`）；#1788/#1789 Web/桌面端 Effort 传播、`none` 档位、切模型同步与 StartPage 对齐；#1790 SSH Auth Proxy 支持 Gemini Provider 模式；#1792/#1793 OpenAI API Key / 兼容网关启用 Auto Mode 与 Web/桌面端不支持模型门禁。

### 变更内容

#### 新功能

- **Web 与桌面端可视化 Context Inspector、内置浏览器与 SSH Host 选择（#1754、#1769、#1774、#1781）**：新增可视化上下文用量拆解与宽屏看板面板（按类别/记忆/工具可视化占用）；新增桌面/Web 内置浏览器与图片缩放平移预览；`/list-agents` 及本地斜杠命令输出改为结构化表格；开始页支持直接选择 `~/.ssh/config` 主机启动 `claude ssh` 远端会话。
- **SSH Auth Proxy 支持 Google Gemini Provider 模式（#1790）**：`claude ssh`、Web 与 Electron 桌面端 SSH 会话支持 `CLAUDE_CODE_USE_GEMINI=1`，通过 `CLAUDE_CODE_GEMINI_UNIX_SOCKET` 本地隧道转发 `generateContent` / `streamGenerateContent` / `countTokens` / `cachedContents` 并剥离/注入 `x-goog-api-key`，本地凭据不离开本机。
- **OpenAI API Key / 兼容网关启用 Auto Mode 与 Web/桌面端模型门禁（#1793）**：放开 `CLAUDE_CODE_USE_OPENAI=1` 下 API Key 与兼容网关使用标准 Auto Mode（支持 `--permission-mode auto` / `defaultMode: 'auto'`，优先解析 `CLAUDE_CODE_AUTO_MODE_MODEL` 或当前主模型并保持 fail-closed，与 ChatGPT OAuth 的「Approve for me」区分）；`getModelInfos()` 显式输出 `supportsAutoMode`，Web/桌面端自动隐藏不支持 Auto Mode 模型的 `auto` 选项与 `Shift+Tab` 轮换。
- **网关动态请求头 `customHeadersHelper` 与配置自愈（#1764、#1786）**：新增 `customHeadersHelper` 设置（支持外部脚本动态签发短效 HTTP Headers、TTL/SWR 与 401 重试自动刷新、严格 Workspace Trust 门禁与仓库级子进程凭据环境剥离及 CRLF 防护）；支持 `CLAUDE_CODE_WEB_SEARCH_MODEL` 独立搜索模型与 `CLAUDE_CODE_RESTORE_CONFIG_FROM_BACKUP` 损坏配置自动从备份恢复。
- **权限、沙箱与 Hooks 对齐官方 `2.1.335`–`2.1.352`（#1765、#1766、#1767）**：新增 MCP 工具单参数级 `deny`/`ask` 通配规则（如 `mcp__github__create_pull_request(repo:acme*)`）与托管 `permissions.webFetchAllowRulesSkipAsk`；新增 macOS `sandbox.network.allowLocalPorts`、`sandbox.allowNewRepositories`、凭据保护预设 `sandbox.credentials.preset`、托管 `sandbox.allowManagedExcludedCommandsOnly` 及沙箱内 `Monitor` 复用 Bash 自动放行与 `NODE_USE_ENV_PROXY=1` 重试提示；新增顶层 `Interrupt` Hook 事件、`UserPromptSubmit` `attachments`、Tool/Permission/Stop `model` 与 `context_window.context_window_size` 及 MCP `built_in` 字段。
- **插件与 MCP 全链路升级至 `2.1.352`（#1783、#1784、#1787、#1791）**：TUI `/plugin install <git-url | owner/repo>` 支持一步安装并在已打开会话自动热加载；Marketplace 更新自动备份本地未推送改动至 `~/.claude/plugins/.trash` 并在依赖安装失败时回退；新增托管 `pluginRedirects` 平滑迁移、`plugin validate` `Runs:` 列表与 `bin/` 降为 note、`plugin list --json` `requiredByOrganization` 与 `.mcpb` `${user_config.*}` 占位符、卸载/清理告警与 64KB frontmatter 上限；MCP 新增后台超大结果（>50,000 字符 / `anthropic/maxResultSizeChars`）自动落盘、单畸形工具隔离、MCP Server 事件订阅（桌面端免 30 分钟超时）以及 forks/subagents 中的并发 MCP Tasks 与 `CLAUDE_CODE_DISABLE_MCP_TASKS=1`。
- **Mods `2.1.329 → 2.1.352` 声明与运行时契约升级（#1785、#1794）**：活跃声明基线升级至 `assets/mods-2.1.352.d.ts.txt`（128 → 150 事件、全 30 个 `RenderComponent` 面板），补齐 `fs.copy/remove/rename` + `ifVersion` CAS、`store` CAS、`state` `engine`/`lasts: 'transcript'`、`vcs.*`（支撑 `/diff` 多仓 Tab 切换与 `$.session.repo()`）、交互式子进程句柄 `process.open/send/read/end/signal/close`、`http.stream`/`model.stream`、`session.redact/waitUntil/load/state`、`ui.key/offer/tip` 及跨插件 `$.ui.render`。

#### 变更与对齐

- **默认客户端版本、定价字段与并发上限对齐 `2.1.352`（#1764）**：`src/constants/clientVersions.ts` 默认客户端版本升级至 `2.1.352`；`modelPricing` 与网关 `pricing.overrides` 支持 `cacheWrite5m`、`cacheWrite1h` 与 Haiku 5.5 `longPrompt`；默认并发 Subagent 上限由 `20` 提升至 `64`（内存 ≤4 GB 时为 `32`）；数值型环境变量支持 `64k` 单位并忽略误填时长后缀，`--settings=~/...` 正确展开 `~`。
- **清理已废弃的实验性 MCP XAA 登录与脱敏增强（#1783）**：移除 `CLAUDE_CODE_ENABLE_XAA`、`claude mcp xaa`、`--xaa`、`oauth.xaa`、`xaaIdp` 及 `src/services/mcp/xaa.ts`；`claude mcp get` 对敏感 header/环境变量脱敏为 `[REDACTED]`，`/mcp` 列出项目 `.mcp.json` 待审批/已拒绝 server，`/logout` 与 `claude auth logout` 尝试吊销近期 MCP OAuth token，`.mcpb`/`.dxt` 清单省略 `args` 时允许正常启动。
- **Web 静态资源 Brotli 预压缩与长会话性能优化（#1753、#1778）**：`web/dist/assets.json` 改用 Brotli 预压缩，体积从 `13.75 MiB`（仅剩 181 bytes 余量）降至 `4.08 MiB`（预算 `6.00 MiB`）；优化 Web/桌面端单对话长时运行卡顿、流式 Markdown 重复解析、DOM 膨胀与关闭会话后的内存/存储回收。

#### 修复

- **网关流式兼容、非 Claude `thinking` 恢复与 OTEL 准确性修复（#1764、#1782）**：修复兼容网关一次性整包发送 `tool_use.input` 时工具参数丢失报错；修复非 Claude 自定义模型网关 `--resume` 丢失历史 `thinking` 块导致 HTTP 400 及 `CLAUDE_CODE_EXTRA_BODY` 关闭 thinking 的兼容问题；自定义网关首包流式空闲超时收敛为 5 分钟并支持 `CLAUDE_STREAM_IDLE_TIMEOUT_MS`，区分代理/防火墙 403 与登录失效；修复 OTEL `api_request` 重试重复累加费用与系统休眠时长计入 active time。
- **Compaction 膨胀、Workflow 断点续跑与 `-p` 输出修复（#1779）**：修复超长会话多次压缩导致的 Transcript 膨胀；支持 `/workflows` 按 `p` 断点续跑且跳过已完成节点、停止 workflow 中单个运行中 agent；修复 `claude -p` 回复以 `thinking` 块结尾时结果为空或残缺。
- **Web/桌面端 Effort 传播与同步修复（#1789）**：`SettingsSchema` 顶层 `effortLevel` 补充 `'none'` 防止 `apply_flag_settings` 静默丢弃；修复 `set_model` 后 UI 漂移与 `flagSettings` 优先级低于启动 `cliEffort` 的问题；修复磁盘设置已一致时 `effortValue` 未同步、`/effort` 未刷新 UI/SQLite、StartPage 默认值与 `supportsEffort: false` 模型仍显示 effort 选项组的问题。
- **权限、沙箱、Hooks 与多端交互修复（#1750、#1765–#1767、#1774–#1775、#1777）**：修复 Gemini 并行 fork 子代理丢失完整回合内容与 `thoughtSignature`；修复 `Bash(rm *)` 等规则经 `xargs` 间接放行及 >10,000 字符 heredoc/引号误拦截；修复 Linux 沙箱写入被遮蔽目录静默成功；修复托管 `PreToolUse` `updatedInput` 额外字段拒调、`SessionStart` `CLAUDE_ENV_FILE` 重复追加、`Stop` hook 无文本回合误传旧消息；修复 Web/桌面端媒体预览、终端输入、工作区缓存失效及 Windows Desktop E2E 8.3 短路径断言。
- **Web/桌面端发布前 QA 与审计修复及 Code Mode 明确拒绝**：`claude web` 与 Electron 桌面端检测到 `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` 时在启动入口、Session 创建与 Resume 链路显式拒绝并提示改用 CLI/TUI（并同步 `docs/features/code-mode.md`）；修复 Web 页面刷新后会话末尾 `system/local_command`（如 `/list-agents` 结构化卡片）因 `leafUuids` 回退至 `user`/`assistant` 而丢失的问题，并记忆化父链回溯使长串本地命令保持 O(n)；修复 macOS 组合安全存储（`keychain-with-plaintext-fallback`）在主存储未命中且 `.credentials.json` 损坏时卸载插件未报告 `secretsFailed` 的问题；优化 SSH 侧栏先按元数据与 `mtime` 排序分页、再对存活条目做有界尾部读取；同步 StartPage `ModelMenu` 勾选态与环境变量 `ANTHROPIC_MODEL`；修复 `desktop/e2e.mjs` 多行 stderr 分片断言。

#### 文档与工具

- **Wiki、官网文档与宣传视频同步**：同步更新 `docs/features/`（自动发布至 GitHub Wiki）中的 `README.md`、`agent-sdk.md`、`auto-mode.md`、`build-and-release.md`、`client-version-numbers.md`、`desktop-app.md`、`gemini-provider.md`、`hooks.md`、`mcp.md`、`mods.md`、`permissions.md`、`plugins-marketplace.md`、`request-resilience.md`、`sandbox.md`、`ssh-remote.md`、`web-ui.md`、`web-ui-tour.md`，以及 `README.md`、`docs/research/mods-parity.md`、`examples/agent-sdk/README.md`、`site/build.ts` 与 `video/`（Remotion `v2.1.301` 合成与 `Mods 2.1.352` 文案）。

### 测试覆盖

- `v2.1.301` 候选分支 PR #1797（涵盖 #1750–#1795 共 26 个合并提交）通过 GitHub Actions 全部 20 项远端检查（`lint`、`linux-sandbox-tests`、`unit-tests (1/5..5/5)`、`web-e2e`、`windows-e2e`、`macos-e2e`、`Package ubuntu-latest`/`ubuntu-24.04-arm`/`macos-latest`/`windows-latest`、`Build site`、`official` 等）；本地 `make release-check`（含 `check:changelog 2.1.301`、`test:changelog`、`check-readme-test-paths`、`build:web`、`tsc --noEmit`、`check-mods-control-types`、`lint`、`audit:missing`、`cli.js --version`/`--help` 与 `check-web-size`）、Desktop 单测（20/20）、Wiki 构建（52 页）及官网构建均通过。

## 2026-12-18 - v2.1.300 - Web 与桌面端可编辑侧栏标签、交互式 PTY 终端、交互式问答卡片与官方 Mods / Marketplace 兼容对齐

### 版本状态

- 已发布版本：`v2.1.300`。汇总 `v2.1.299` 发布后合入的四平台 Electron 桌面安装包发布流水线、Web 与桌面端侧栏及终端重构、Mods 官方运行时与市场插件兼容对齐、交互修复及 Agent SDK 版本锁定文档（PR #1734–#1736、#1738–#1743、#1746，Issue #1733、#1737、#1744、#1745、#1747）；`Makefile`、`README.md`、`site/build.ts` 与构建文档同步至 `2.1.300`，`package.json` 保持 `0.0.0-dev`。

### 关联提交

- 核心 PR / Issue（`v2.1.299..dev`）：#1734 GitHub Release 自动构建并上传四平台 Electron 桌面安装包；#1733/#1735 TUI 搜索框 Ink `Esc` 刷新竞态修复与文档表格同步；#1736 Web 与桌面端可编辑右侧标签栏、交互式 PTY 终端、侧栏折叠图标、活跃会话右键 Exit、Skills 来源分组折叠、`/branch` 与 `/fork` 及焦点黑框清理；#1737/#1738 官方 Mods 运行时契约与 Web / Desktop 展示对齐；#1739 Mods 截断缩进保留、自边框面板去重、毛玻璃背景与终端行高优化；#1740 官方 Marketplace 异步 Hooks 与 Mods 插件兼容及 `plugin test` 扩展；#1741 Web / Desktop / Mods 功能文档与差异基线同步；#1742/#1744 Web / Desktop 交互式 `AskUserQuestion` 单行紧凑选项、多行自定义输入与溢出防护；#1743/#1745 右侧边栏 Status 运行中手动 `/compact` 排队触发；#1746 发布后变更日志整理；#1747 官方 `2.1.333`–`2.1.352` 增量 parity 追踪与 Wiki Agent SDK 版本锁定对照表。

### 变更内容

#### 新功能

- **Web 与桌面端可编辑右侧标签栏及固定 Worker 页签（#1736）**：右侧详情栏升级为单行可横向滑动的可编辑标签组，支持通过 `+` 选择器按需打开或切换会话文件（`Files`）、工作区文件（`Workspace`）、`Agent`、交互式终端（`Terminal`）、`Tmux`、监视器（`Monitor`）、`Workflow`、后台任务、`Mods` 及各 Mod 自定义面板；非固定页签均支持关闭且全部关闭后自动收起右侧分栏，项目模式与 Coordinator 模式下首个标签固定为不可关闭的 `Worker`（`Agent`、`Tmux`、`Worker` 中英文统一保留英文原名，「监控」统一调整为「监视器」）。
- **Web 与桌面端用户交互式 PTY 终端与会话分叉闭环（#1736）**：右侧边栏拆分面向用户临时命令操作的交互式 xterm PTY `Terminal` 页签（支持在终端屏幕内直接键入、光标同步、清屏与重启，取代底部输入框发送模式）与面向 Agent 工具会话的 `Tmux` 页签；完整打通 Web 与 Electron 桌面端（含 `--stdio` sidecar）的 `/branch`、`/fork`（后台分叉执行）、消息回退分叉及左侧历史会话右键分支能力。
- **Web 与桌面端交互式 AskUserQuestion 问答卡片（#1742、#1744）**：在主会话、项目 Coordinator 与 Worker 任务输入框上方新增 `AskQuestionDock`，采用单行紧凑选项排版与 `Dismiss`（拒绝并将焦点交还输入框）/ `下一个` / `提交` 导航；支持单选、多选复选框、横向滚动多题标签页、选项预览与备注，以及内联无边框自适应多行「其他」自定义 `<textarea>`（最高 `108px` 滚动、`Shift+Enter` 换行、`Enter` 确认/步进，完整通过 `updatedInput` 回传 `answers` 与 `annotations` 并更新工具卡片摘要与多语言文案）。
- **四平台 Electron 桌面应用随 GitHub Release 自动构建分发（#1734）**：`release.yml` 新增 Linux x64 / arm64（AppImage、deb）、macOS arm64（dmg、zip）与 Windows x64（exe）桌面安装包构建、sidecar 注入、Desktop 单元测试与 Electron E2E 验证，并将桌面安装包与 CLI 二进制一并上传至 GitHub Release 及 `SHA256SUMS.txt`。

#### 变更与对齐

- **Status 后台任务表格与左侧栏 / Skills 体验升级（#1736）**：状态页后台分段重做为三列表格（`后台任务类型 / Type`、`运行中数量 / Running`、`全部数量 / Total`）并去掉待确认行；左侧栏为未启动会话补齐默认会话图标、增大最近目录与项目 SVG 折叠箭头，仅对运行中活跃会话提供右键 `Exit` 终止进程；`Skills` 弹窗支持按用户 / 内置 / 插件来源折叠展开并移除名称前导 `/`；同时合并项目 Worker 冗余二级标题栏并使 `AbovePrompt` Mod 横幅紧贴输入框。
- **官方 Mods 运行时、展示对齐与 Marketplace 插件兼容（#1737、#1738、#1740）**：对齐官方 Mods `AbovePrompt`（保留 `pre-wrap` 与折叠切换）、全屏 `Backdrop` 毛玻璃样式与 `<Svg>`、`Placed` 对话行及自边框 `Pane`（`backgroundColor`、`placement: 'widget'`、`plain` 与快捷键按钮）；补齐 `security-guidance` 异步 command hook 字段（`holdsTools` / `rewakeMessage` / `rewakeSummary`）以及 `claude-code/testing` 对 `.tsx`、`index.*` barrel 导入、`.js` 到 `.ts`/`.tsx` 映射、`ui.blit`、跨 realm `expect` 与 `mock.clock` 的兼容支持。

#### 修复

- **焦点外框、终端行距条纹感与 Mods 视觉细节修复（#1736、#1739）**：去除模型选择、目录选择器、弹窗与摘要控件的默认外部黑色焦点边框；修复 Mods 截断文本丢失前导缩进、自边框面板标题栏重复渲染与毛玻璃遮罩层级错位，并将终端渲染行高收紧至 `1.2` 消除 TUI / Web 字符块横向条纹缝隙。
- **AskUserQuestion 大文本溢出与输入框选择器隔离修复（#1742、#1744）**：修复基础 `.askdock .ahead b` 规则阻止长题目收缩及单行省略号截断大文本选项的问题，限制整卡高度 `min(56vh, 420px)` 并在 `.aq-body` 内纵向滚动，支持长题目、多行选项说明与无空格长 URL 自动折行（`white-space: pre-line`、`overflow-wrap: anywhere`）；提高 `.askq .aq-in` 优先级消除 `.composer textarea` 内边框，并将 `App.tsx` 与 `Composer.tsx` 提示词输入框查询收窄至 `.cbox textarea`。
- **右侧边栏运行中手动 /compact 按钮禁用与 TUI 搜索框 Esc 竞态修复（#1733、#1735、#1743、#1745）**：修复右侧 `StatusPane` 中「立即 `/compact`」在回合运行期间因 `busy` 被禁用置灰的问题，与顶栏 `ContextChip` 统一为运行中可点击并将 `/compact` 入队等待本轮结束后执行；修复 TUI `/model`、`/config`、`/plugin` 搜索框测试中 Ink 50ms `Esc` 缓冲与 `settle()` 的并发负载时序竞态。

#### 文档与工具

- **Wiki Agent SDK 版本对应与精确锁定指南**：在 `docs/features/agent-sdk.md`（同步至 GitHub Wiki `Agent-Sdk` 页与官网文档，含简/繁/英三语）、`docs/features/README.md`、`README.md` 与 `examples/agent-sdk/README.md` 新增本 fork 版本与官方 Claude Agent SDK 的精确锁定映射表（`v2.1.300` / `v2.1.299` 对应 `@anthropic-ai/claude-agent-sdk@0.3.332`、`claude-agent-sdk==0.2.189`），防止用户因独立版本号错位或未锁 `@latest` 迷路。
- 同步更新 `docs/features/web-ui.md`、`docs/features/web-projects.md`、`docs/features/desktop-app.md`、`docs/features/mods.md`、`docs/features/build-and-release.md`、`site/build.ts` 与 `docs/research/mods-parity.md`（#1735、#1741–#1743、#1746）。

### 测试覆盖

- 合并前 GitHub Actions 全套 CI（`lint`、`linux-sandbox-tests`、`unit-tests (1/5..5/5)`、`web-e2e`、`windows-e2e`、`macos-e2e`、`official`）与官方插件校验（`anthropics/claude-plugins-official` `plugin validate` 57/57 通过；`code-modernization` `143/143`、`examples/mods` `14/14`、官方 `agents-md` `5/5`、`easel` `3/3`、`hipaa-default` `6/6` 通过）均全绿；`v2.1.300` 发布准备分支实测 `make release-check`（含 `check:changelog 2.1.300`、`build:web`、`tsc --noEmit`、`check-mods-control-types`、`lint`、`cli.js --version` 校验与 `check-web-size`）、25 个变更单元测试文件、Desktop 单元测试（`17/17`）、官方 `@anthropic-ai/claude-agent-sdk` `0.3.329` / `0.3.332` / `0.3.352` 实跑握手验证，以及 Wiki（`scripts/build-wiki.mjs`）与官网（`site/build.ts`）构建均通过。

## 2026-12-07 - v2.1.299 - Google Gemini 全栈支持、Electron 桌面端、Web 扩展与会话配置、插件与 Mods 全面升级

### 版本状态

- 发布候选：`dev` 合并到 `master` 后打 tag `v2.1.299`。汇总 `v2.1.298` 之后至 PR #1725、三端体验优化（#1726）及后续修复（#1727–#1731）的全部变更；`Makefile`、`README.md` 与构建文档同步至 `2.1.299`，`package.json` 保持 `0.0.0-dev`。

### 关联提交

- 核心 PR / Issue（`v2.1.298..dev`）：#1713/#1718/#1719 Google Gemini provider（CLI/Web/Desktop 全链路）；#1716 模型选择器搜索；#1714/#1720 Mods 2.1.329 契约与竞态修复；#1698 Web 单会话配置与配置方案；#1665 Recall+Remember 记忆工具；#1658 `claude plugin eval`；#1663/#1660/#1657/#1695/#1708–#1710 插件/Marketplace 与内置插件体系；#1707 v2.1.299 Remotion 宣传视频；#1711/#1715 官方差异基线与 Site/Wiki 更新；#1725 Electron nativeTheme CDP QA 技能；#1726 三端视觉与交互体验集中优化；#1727–#1731 网关模型发现与认证加固、跨目录工作区文件、Web/Desktop 跨项目记忆搜索、Gemini thinking 层级修复与 Web 文件图标；Electron 桌面端、`/fork`、`claude reset-identity`、Hooks/SDK/Code Mode 对齐。

### 变更内容

#### 新功能

- **Google Gemini provider 全栈支持**：新增 `CLAUDE_CODE_USE_GEMINI=1`、原生 REST/SSE 客户端（`streamGenerateContent` / `countTokens` / `thoughtSignature` / `thinkingLevel` 与 `thinkingBudget` / Structured Outputs / Google Search / URL Context）、交互式 `GeminiAuthFlow`（`~/.gemini/auth.json`，`0600`）、动态模型发现、1M 上下文窗口、Auto Mode 门禁与可选显式缓存；同步接入 `claude web` 与 Electron 桌面端 API key 登录、Status 面板及 provider 切换隔离（#1712、#1713、#1718、#1719）。
- **Electron 桌面应用（实验性）**：新增 `desktop/` 子项目与 `claude web --stdio` 管道通信，支持打包 Windows（NSIS）、macOS（dmg/zip）与 Linux（AppImage/deb），原生标题栏/主题跟随网页设置，并接入 `desktop.yml` 四平台打包 CI。
- **Web 与桌面端单会话配置及界面增强**：支持按会话以「继承 / 开 / 关」覆盖插件、Mod、MCP、Channels 与 Hooks，提供可复用配置方案（`projects.sqlite`）；新增只读「工作区文件」页签、Mod 独立侧栏页签、自定义应用图标、OAuth/ChatGPT 额度重置展示、取消封存、动效开关与 `/favicon.svg`；CLI `/model` 与 Web/Desktop 模型选择器均新增实时搜索输入框（#1698、#1716）。
- **记忆工具升级为 Recall + Remember**：`SearchMemory` 改名为 `Recall`（保留旧名别名），新增 `Remember` 工具统一维护索引与 30 天可恢复回收站；过时提醒改为 60 天未更新且未使用触发，内置只读子代理禁用 `Remember`（#1665）。
- **插件评测与生命周期子命令**：新增 `claude plugin eval`（规则/`llm`/`baseline` grader、MCP mock、HTML 报告）、`plugin init`、`tag`、`configure`、`details`、`restore-set-aside`、`prune`、`install --marketplace`、`install/update/uninstall/enable/disable --json` 与 `--accept-command <sha256>`，以及 `archive` 插件来源（HTTPS/SSRF 校验、sha256、`headers`/`headersHelper`）（#1658、#1695、#1708）。
- **工作流与会话控制增强**：新增 `/fork [prompt]` 复制当前对话到后台会话并在 `/tasks` 增加 `Forks` / `Scheduled` / `Goal` 分组；新增 `claude reset-identity` 退出后重置 device id；hook JSON 输出新增安全校验的 `terminalSequence`；新增 `permissions.blockWritesOutsideWorkingDirectories`、`permissions.denyInsteadOfPrompting` 与 Linux `sandbox.allowNestedUserNamespaces`。

#### 变更与对齐

- **独立配置目录与隐私边界**：`claude web` 与桌面应用改用各自独立的 `~/.claude/web/` 与 `~/.claude/desktop/` 配置文件，互不干扰 CLI；删除 `/feedback`（`/bug`）与会话问卷；非 first-party 会话（网关、Bedrock/Vertex/Foundry、OpenAI、Gemini）不再向 Anthropic 发起遥测、配置拉取或上报 device id。
- **内置插件与有意差异基线**：内置插件改用官方 `cc-plugin-*` ID（`cc-plugin-agents-md`、`cc-plugin-diff`、`cc-plugin-plugin-authoring`），`AGENTS.md` 由 `cc-plugin-agents-md` 按规则加载；明确移除内置 `anthropic-plugin-directory` 并在 `docs/design/official-divergences.md` 固化本 fork 有意差异基线（#1660、#1674、#1711）。
- **Mods 2.1.329 契约与运行时对齐**：声明生成器升级至官方 2.1.329（94 个公开 core calls），补齐 `$.fs.read` 字节切片、`AbovePrompt.isCollapsed`、`$.ui.invalidate('tool.list')`、`$.ui.copy` `unanswered` 与 `Backdrop` 被动 `Svg`；`$.store` 迁至 `<plugins>/store/<id>.json`（#1714）。
- **插件、MCP、Agent SDK 与终端对齐官方**：Skill over MCP 默认关闭（需 `CLAUDE_CODE_EXPERIMENTAL_SKILL_OVER_MCP=1` 且载入前以 `skills/get` 二次校验）；MCP OAuth 回调页对齐官方样式与 404/state 校验；`command` 来源插件遵守 `disableCommandPluginSources` / `disableAllHooks` 锁定并补齐拒绝退出码与链接 Containment 校验；git marketplace 更新改为先比对 `ls-remote` 再安全重克隆并隐藏 URL 凭据；Agent 结果对齐单块 hand-back 格式，stream-json 对齐 refusal 自动重试、`/clear` `conversation_reset` 及前台 Bash 任务事件。

#### 修复

- **Web 视觉与交互修复（#1726）**：修复 Skills 左侧超长描述溢出（两行截断，右侧完整展示）、回合中排队/新回复未自动滚底与输入时停止按钮消失、窄窗模型选择器 Effort `max` 折行及中英文混杂、分栏预览权限按钮退化为空圆圈（改为紧凑短标签）、删除 Marketplace 无内联二次确认、会话配置仅右键可达（补充可见 `⋯` 与顶栏入口、左下角独立设置按钮）及弹窗表单控件对齐。
- **Desktop 原生壳与设置修复（#1726）**：默认隐藏顶部浅色菜单栏并精简菜单项、修复冷启动深色闪白、设置页隐藏纯 Web 项并接入原生目录选择器 `pickDirectory`、支持所有桌面宽度显式折叠右侧详情栏与暗色细滚动条、修复 OAuth 空白窗重复外链打开与 Sidecar 错误框重复弹出。
- **TUI 上手与键盘交互修复（#1726）**：Trust 弹窗补充 `↑/↓ to select` 提示；`/login` 补齐 Anthropic API key 与 Google Gemini API key 入口（预留隐藏的 Gemini OAuth 扩展位）、全子步骤 `Esc` 返回与 `c` 复制链接反馈；统一 `/model`、`/config`、`/plugin` 搜索框 `Esc` 关闭行为并修复 `/model` 快速输入丢字；待审批工具行改为显示 `Waiting for permission…`。
- **记忆索引保护**：修复大小写不敏感文件系统（macOS/Windows）下 `Remember` 使用 `memory` 等保留名覆盖或删除 `MEMORY.md` 索引的缺陷。
- **并发竞态与稳定性修复**：修复 `src/services/mods/ui.ts` 在重绘取消（`ui.render: superseded`）时误销毁上一已发布绘制活跃 Client 句柄导致 `ModsAbovePrompt` 抛错的问题；修复 `src/utils/config.ts` 多进程并发初始化 `~/.claude.json` 时误向 stderr 输出配置缺失告警的竞态（#1720）。
- **Mods 运行时泄漏与挂死修复**：修复 Mod Worker 中 `AbortSignal.timeout()` 定时器泄漏、`ui_render('Theme')` 漏带 `draws`、`workerDied()` 漏清缓存、`observeSpawn()` 卸载后空转及 `ui_render` 遇 `ui_detach` 挂死；修复模块发布前打开的 pane 丢失与主线程卡顿误判 hook 超时（#1714、#1678）。
- **Gemini 与跨 provider 隔离修复**：修复 Gemini 模式下 `/login` / `/logout` 隐藏与命令缓存未清理、Gemini/OpenAI 定向登出隔离、Agent Teams tmux 队友环境变量透传、欢迎横幅显示 `Google Gemini` 及 SSH 隧道环境变量清理（#1719）。
- **Web、插件与终端修复**：修复 Web 刷新丢最后一轮/排队消息、断线未撤下确认框、卸载插件被 CLI 恢复、PDF 预览关闭未捕获异常与重复 locale 键；修复插件缓存 `.in_use` 回收保护、BOM/损坏配置处理、同名 marketplace 覆盖提示与 `claude rm` 符号链接 worktree 识别；修复主屏重绘保留滚动历史与全屏 transcript 搜索。
- **Desktop / Web 模型发现、自定义模型与工作区文件读入修复**：打通 `/login`/Web UI 托管密钥及未审批 profile 环境变量的网关模型发现，支持 `/v1/models` 在网关拒绝 `x-api-key` 返回 `401`/`403` 或 HTTP `200` 错误载荷时自动回退 `Authorization: Bearer`，服务端 `GET /api/models` 等待冷启动发现并在鉴权/Base URL 变更及持久化 `CLAUDE_CODE_USE_OPENAI`/`CLAUDE_CODE_USE_GEMINI` 切换时自动刷新；在开始页/会话 `ModelMenu` 与项目 `WorkerModelMenu` 增加自定义模型名输入；支持隔离配置目录继承 TUI `~/.claude.json` 目录信任、历史/恢复 verified transcript 会话的工作区文件浏览与点击预览，以及相对路径 `@file` 引用和工具 `file_path` 解析。
- **跨目录/压缩会话工作区与三端交互式凭据配置加固**：修复跨目录或经过 `/compact` 压缩的历史会话在恢复及会话配置重启替换子进程窗口中右侧「工作区文件」报错 404 的问题（`readTranscript` 与 `transcriptFileScope` 统一采集完整会话目录并在 `createSession` 保持规范化路径绑定）；统一放宽并校验 RFC 7235 `token68` 网关密钥字符集，修复 `localAccountBackend` 对 `ANTHROPIC_AUTH_TOKEN` 识别、切/删/登出时残留 `settings.json`/`env` 清理及 `DELETE`/`logout` 模型缓存通知；补全 TUI `/login` Anthropic 与 OpenAI 自定义 Base URL 步骤、`Esc` 回退、原地空输入校验，以及 `claude auth login/status` 对 OpenAI 与 Gemini 的多端支持，并更新网关模型发现文档说明。
- **Web / Desktop 记忆搜索跨项目与弹窗状态修复**：支持 `claude web` 与桌面应用在默认工作区启动时跨项目检索全部项目自动记忆（`~/.claude/projects/*/memory/`）与历史会话 transcript（过滤 `isSidechain` 并展示可读会话标题），并按当前打开的项目/会话目录上下文加载和索引对应的 `CLAUDE.md` 与 `.claude/rules/*.md`；将 `memoryIndex` 查询路径列表改为 `json_each(?)` 消除 SQLite 变量数上限风险；修复 `MemoryDialog` 无匹配文件或等待检索时右侧残留空白预览框、防抖期间误闪无结果以及点击未加载老会话无响应的问题。
- **Gemini 思考层级、Schema 校验与 Web 文件图标优化（#1731）**：Web / Desktop 工作区文件树与会话文件列表新增 VSCode/Seti 风格内联 SVG 文件及目录图标（区分源码与测试文件），Status 面板补充展示 `Gemini base URL`；将 Gemini `thinkingLevel: 'MINIMAL'` 收敛至 `gemini-3`/`3.1-flash*`（修复 3.8+/4+ 与 `3.1-pro` 报 HTTP 400），并递归清理工具 JSON Schema `enum`/`const` 中的空字符串。

#### 文档与工具

- 更新官网导览与 Wiki 三语功能索引，新增 Gemini provider、Web 会话配置、官方差异基线与插件评测三语文档，新增 `video/` 下 `v2.1.299` Remotion 宣传视频工程及云端环境配置（#1701、#1707、#1711、#1715、#1725）。

### 测试覆盖

- 全量 PR CI（`lint`、`unit-tests` 5 分片、`web-e2e`、`linux-sandbox-tests`、`macos-e2e`、`windows-e2e`）均绿；Linux 本地三端（CLI、Web Chrome CDP、Desktop Electron 单元测试 17/17 + E2E + Gemini E2E + AppImage/deb 打包）与三端 UX 修复回归测试（Web 328/328、TUI 60+、Desktop 17/17）全通；PR #1720 竞态压测及 `make release-check VERSION=2.1.299` 通过。

## 2026-11-19 - v2.1.298 - Code Mode 与 Advisor、客户端版本号可配置、OpenAI ultra 与路径拒绝规则加固

### 版本状态

- 已发布版本：`v2.1.298`（master `59e7f804`），对照官方 2.1.325/2.1.327。

### 关联提交

- PR #1359–#1398（含 `80d7121f` 发布准备、`bcce7555`、`59e7f804`）；详见 `git log v2.1.297..v2.1.298`。

### 变更内容

#### 新功能

- **Code Mode（实验性）**：`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` 启用 `REPL` 单工具批量编排本地工具，`auto`/`bypassPermissions` 下提供 `Poll` 后台脚本等待（#1363）。
- **Advisor 顾问模型与本地回退（实验性）**：`CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL=1` 启用 `/advisor`；不支持服务端 advisor 的网关或禁用 beta 时自动回退客户端本地执行 `advisor` 工具（#1375、#1391、#1393）。
- **客户端版本号可配置**：新增 `versionNumber` 配置项（默认对齐 Claude Code 2.1.327 / Codex 0.170.0），支持分项覆盖各渠道版本号（#1395）。
- **其他能力**：ChatGPT `/usage` 新增 Credits 余额展示（#1359）；Terminal `new-session` 新增 `inputMode: "interactive"` 单会话人工授权（#1378）；Remote Control 失败状态分类与自动重连对齐官方（#1364）。

#### 变更与对齐

- Codex 式压缩（`compact.mode: "codex"`）改为只原样保留最近用户消息，显著降低连续大文件写入后的上下文体积（#1362）。
- Bun 运行时下设置、主题与 cron 文件改为 500ms 轮询，消除 macOS 启动后输入卡顿（#1361）；OpenAI `ultra` effort 改为原样发送（#1395）。

#### 修复

- 修复 Bash 与 PowerShell 路径拒绝规则未匹配符号链接本身的问题（#1395、#1396）；修复长历史会话 `/clear`/`/new` 视口停留在底部、子 agent 消息展示原始 XML、Web 刷新误报多标签页占用及网关模型缓存校验异常（#1360、#1380、#1387、#1390）。

### 测试覆盖

- 全量 PR CI 与四路发布验收（单测、Code Mode 21/21 场景、binary 门禁 21 targets、`make release-check`）全部通过。

## 2026-11-11 - v2.1.297 - Hooks 命令注入修复、上下文窗口档位、OpenAI apply_patch 与 Web Mods 界面

### 版本状态

- 已发布版本：`v2.1.297`（对齐官方 2.1.318）。

### 关联提交

- `7afd831..v2.1.297`（PR #812–#1016 等）。

### 变更内容

#### 新功能

- **上下文窗口档位与自动压缩恢复**：`/autocompact`（`/context-window`）升级为档位滑块，增强超长上下文自动压缩恢复（#1016）。
- **OpenAI `apply_patch` 与设置互通**：OpenAI provider 新增 `apply_patch` 工具并触发 `Edit`/`Write` hooks；新增独立 `openaiModel` 设置、按模型存储 `modelSettings.<模型>.effortLevel`，并将 12 项界面偏好迁入 `settings.json` 与官方互通（#914）。
- **Web 界面增强与低延迟发送**：`claude web` 新增 Mods 界面并保留会话设置；终端 `ctrl+Enter` 对齐官方 200ms 低延迟发送（#840）；安装 LSP 插件后自动启用 LSP 工具（#889）；支持 `command` 来源插件交互确认（#890）。

#### 变更与对齐

- Terminal 工具改名为 `Tmux`（保留 `Terminal` 别名与旧权限规则）；Mods 声明 `tool.call` 时恢复并行工具调用（#868）。

#### 修复

- 修复带 `args` 的 exec 形式 command hook 错误经由 shell 执行导致的命令注入风险；修复 `-p`/SDK team 负责人 shutdown 后挂起不退出及 11-05 全面测试暴露的 23 项 Agent/Teams/Web/Mods 问题（#812、#1014）。

### 测试覆盖

- 通过 `make release-check`、全量单测、跨平台 e2e 与 binary 门禁验收。

## 2026-10-30 - v2.1.296 - claude web 本地网页界面、内嵌 bfs/ugrep 搜索与 Coordinator 模式

### 版本状态

- 已发布版本：`v2.1.296`（对齐官方 2.1.311）。

### 关联提交

- `e3fca04..v2.1.296`（PR #263–#388 等）。

### 变更内容

#### 新功能

- **`claude web` 本地网页界面与项目模式**：新增内嵌 Web SPA，支持多会话管理、项目视图、权限确认与扩展配置。
- **内嵌 `bfs` 4.1.1 / `ugrep` 7.8.4 与 Coordinator 模式**：Linux/macOS 二进制内嵌高速搜索工具并对齐官方改由 Bash 调用；Coordinator 模式进入默认构建（`-p`/SDK 或远程模式启用）。
- **命令与技能对齐**：恢复 `/output-style`（含 Proactive/Concise），`/hooks`、`/theme`、`/config` 与快捷键对齐官方 2.1.311；新增 `ReportFindings` 工具与内置 `claude-api`、`fewer-permission-prompts` 技能。

#### 变更与对齐

- `memory.extraction` 与 session memory 默认关闭以减少额外工具调用；移除 `/agents` 交互向导及 `TeamCreate`/`TeamDelete`；transcript 持久化 attachment 避免 `--resume` 破坏 prompt cache；更新费用计算口径；要求 Bun `>=1.4.2` 构建。

#### 修复

- 修复 Agent 生命周期、Teams 通知、权限模式转换与流式工具执行边界问题。

### 测试覆盖

- 通过 `make release-check`、全量单测、Web/CLI e2e 与 binary 发布门禁。

## 2026-10-27 - v2.1.295 - MCP v2 SDK、Windows 原生沙箱、安全加固与 `/code-review` 技能

### 版本状态

- 已发布版本：`v2.1.295`（对齐官方 2.1.303–2.1.311，并合入 2026-10-26 安全与设置更新）。

### 关联提交

- `576998d..v2.1.295`（PR #206–#247 等）。

### 变更内容

#### 新功能

- **MCP v2 SDK 与原生工具搜索**：升级至 `@modelcontextprotocol/*` 2.4.0，优先协商协议 `2026-07-28`；自定义 `ANTHROPIC_BASE_URL` 同样启用原生延迟工具搜索并在网关不支持时自动回退。
- **Windows 原生沙箱与细粒度网络放行**：Windows 二进制内置 `srt-win.exe` 与 `claude sandbox install|status`；Bash/PowerShell/Monitor 新增 `allowed_domains` 参数；Terminal `new-session` 纳入沙箱（#206、#212、#217）。
- **官方设置与技能补齐**：新增空闲自动压缩、`timeFormat`/`timeZone`、`subagentStatusLine`、`spellcheck`、Kitty 扩展按键探测、内置 `/dataviz` 与 `/code-review` 技能、Gateway 模型默认发现及 `DO_NOT_TRACK` 支持（#207、#229）。

#### 变更与对齐

- 订阅用户默认使用 1 小时 prompt cache；`TaskOutput` 移除、`SetGoal`/`ClearGoal` 合并为延迟 `Goal` 工具；in-process teammate 统一收口到 agent 面板；内置 workflow 仅保留 `deep-research`。

#### 修复

- 安全加固：恢复提示移除会话标题防止 `$()` 命令注入；npm 插件安装强制 `--ignore-scripts`；彻底禁用内置 `telemetry` Mod（#206）。

### 测试覆盖

- 通过 Windows/macOS/Linux e2e、沙箱专项测试与 `make release-check`。

## 2026-10-25 - v2.1.294 - 权限/Hooks/沙箱对齐官方 2.1.303、Direct Connect 与 Agent SDK / VS Code 兼容

### 版本状态

- 已发布版本：`v2.1.294`（整合 2026-10-23 至 2026-10-25 Direct Connect、启动加速与 VS Code / Agent SDK 兼容改动）。

### 关联提交

- PR #83（`ec9a0c1`）及 hooks-parity、monitor-tool、Direct Connect、VS Code 宿主控制请求等提交。

### 变更内容

#### 新功能

- **Direct Connect 默认启用**：实现 `claude server`（默认绑定 `127.0.0.1` + Bearer 鉴权）与 `claude cc://` 完整交互及 `-p` 协议，修复 Ctrl+C 退出与 init 消息校验。
- **Agent SDK 0.3 与 VS Code 插件宿主控制**：补齐 `get_status`/`get_usage`/`get_memory_dialog`/`get_skills_dialog`/`get_hooks_listing`/`list_permission_rules`/`get_workspace_diff`/`reload_skills`/`read_file`/`update_settings` 及 `--thinking-display`、`mcp_status` 同步连接。
- **后台能力与工具**：新增 `Monitor` 工具、SQLite 记忆检索、背景会话与跨会话通信、动态 `/loop` 与 `autoContinueAtUsageLimit`（撞到 claude.ai 用量上限自动暂停等待重置）。

#### 变更与对齐

- 二进制改用 `bun build --compile --bytecode` 并加入内建 Mods 声明缓存与并行校验，`-p` 启动耗时显著下降。
- 安全边界收紧：项目/本地设置不可配置 `autoMode.*`、敏感环境变量或自批 `.mcp.json`；受 git 跟踪的 `settings.local.json` 需信任工作区；MCP allow 规则与 hook matcher 精确匹配；plan 模式禁止任何 allow/hook 放行写入；`headersHelper` 隔离凭据环境变量；启用 5 分钟流空闲 watchdog；ChatGPT Codex `client_version` 跟进 `0.164.0`。

#### 修复

- 修复 Mods 作者声明对齐 2.1.303、`strictPluginOnlyCustomization` 误拦插件 Mods 及多项权限/沙箱边界问题。

### 测试覆盖

- 通过跨平台单测、SDK 合同测试、启动性能回归与 `make release-check`。

## 2026-10-20 - v2.1.292 - Mods 宿主与生命周期、独立会话通信、自动模式及 Linux 发布门禁

### 版本状态

- 已发布版本：`v2.1.292`（整合 2026-09-15 至 2026-10-20 期间独立会话通信、Mods 架构收口与 2.1.292 对齐改动）。

### 关联提交

- PR #5–#13 及 `cbb28b0`..`fecf45f`、`239893b`、`fb7b441` 等提交。

### 变更内容

#### 新功能

- **Mods 插件系统完整落地**：支持 Function Hooks 模块（共享 Worker + 独立 activation VM）、`tool`/`prompt`/`turn` middleware、Terminal Pane 交互（Tab/方向键/滚轮/快捷键与自适应布局）、`$.store` 及热重载安全回退。
- **本地独立会话通信**：新增 `ListAgents`、`SendMessage` peer 路由、`/list-agents` 与 `/peers`，通过 Unix domain socket / Windows named pipe 与 `msgV: 1` 首帧 token 认证实现跨实例发现、策略控制（`accept`/`hold`/`refuse`）与控制回执。
- **Channels、MCP 与自动模式对齐**：MCP `tools/resources/prompts/list` 支持 20 页分页与 `streamable-http`；补齐 Channels、teammate mailbox、用量面板与 Linux 发布门禁。

#### 变更与对齐

- `pluginConfigs` 仅从用户/`--settings`/托管设置读取；`defaultEnabled` 按依赖闭包生效；Workflow 默认开启（Pro 除外）；`defaultMode: "auto"` 仅可由 policy/用户/flag 授予；Esonhugh-Marketplace 改用独立自动安装状态键；`planModeAvailable` 显式控制 Plan 模式。

#### 修复

- 修复 Mods 分页焦点复用、长路径 key 预算与 SSH control socket 长临时路径问题；修复同步 subprocess spawn 异常契约与 MCP 退出子进程回收。

### 测试覆盖

- 通过 Mods 专项测试、独立会话通信测试、Linux 发布门禁与 `make release-check`。

## 2026-09-10 - v2.1.219 - 插件完整重载、按需工具加载与 OpenAI 可观测性

### 版本状态

- 已发布版本：`v2.1.219`（含 2026-09-08 插件重载与提示词精简改动）。

### 关联提交

- `2ed520d`、`d5f1b98`、`cca3bfb`、`12a473d`、`fdd93e6`、`f796b86` 等。

### 变更内容

#### 新功能

- `/plugin manage` 更新后执行 `/reload-plugins` 完整应用安装版本、commands/skills 替换与插件 MCP 重新发现；ToolSearch 生效时按需提供 Terminal 与 Workflow schema。
- `/stats` 新增按需拉取的 OpenAI 活动页签；新增进程内 wire 前缀诊断摘要并统一普通与压缩请求的 `instructions` 序列化。

#### 变更与对齐

- 精简 Bash 工具提示并将通用策略上移至默认主提示；OpenAI adapter 将 Anthropic 模型名默认映射为 `gpt-5.6-luna`。

#### 修复

- 修复 OpenAI `tool_reference` 搜索结果变空、被查看 Agent 状态混入 coordinator 活动及终态 teammate 30 秒面板宽限期回收问题。

### 测试覆盖

- 通过插件重载、ToolSearch、OpenAI adapter 单测与 `make release-check`。

## 2026-09-02 - v2.1.218 - OpenAI 压缩/Fast/图像输入、Goal 状态视图与 Hooks/SSH 可靠性

### 版本状态

- 已发布版本：`v2.1.218`（含 2026-08-31 OpenAI 压缩修复）。

### 关联提交

- `82999e8`、`7745df6` 等 OpenAI、Goal、Hooks 与 SSH 修复提交。

### 变更内容

#### 新功能

- OpenAI API key 与 ChatGPT OAuth 支持 `/fast`（映射 `service_tier: "priority"`）与图像输入（Responses `input_image`，二进制按平台内嵌 sharp/libvips）。
- `/goal` 无参数打开状态视图，状态持久化至 `goal_status` attachment 支持 resume 恢复，并在后台任务未完时延后判定。

#### 修复

- 修复 OpenAI 手动及连续 remote compaction 丢失上一轮 opaque compaction item 的问题；加固 Prompt/Stop/SubagentStop hooks、工作区信任边界与 SSH 稳定性。

### 测试覆盖

- 通过 OpenAI compaction/Fast/图像、Goal 恢复与 Hooks/SSH 回归测试。

## 2026-08-30 - v2.1.217 - OpenAI 会话路由、Remote Compaction V2 与 GitHub Native 更新

### 版本状态

- 已发布版本：`v2.1.217`。

### 关联提交

- `fa385be`（OpenAI Responses 会话/压缩）、`45c80d4`（GitHub Releases native 更新与 Linux musl）。

### 变更内容

#### 新功能

- OpenAI Responses 保持根 session 稳定 `prompt_cache_key`，ChatGPT 支持 WebSocket 优先 + 输出前 SSE 回退及 Remote Compaction V2。
- Native 安装与 `claude update` 迁移至 GitHub Releases + `SHA256SUMS.txt` 校验并原子切换；发布流水线新增 `linux-x64-musl` / `linux-arm64-musl` 构建与 Alpine 实测。

#### 变更与对齐

- 优化 Agent 创建提示，避免不必要的重复委派。

### 测试覆盖

- 通过 OpenAI Responses、native 更新校验与 Alpine musl 容器验证。

## 2026-08-27 - v2.1.214 - Prompt 三层缓存边界、模型发现缓存与 SSH 状态恢复

### 版本状态

- 已发布版本：`v2.1.214`。

### 关联提交

- `818ceea`（模型发现缓存键）、`b619ea1`（system prompt 分层与成本分析）等。

### 变更内容

#### 新功能

- System prompt 明确划分为 `stable-core` / `capability` / `task-dynamic` 三层以稳定全局 cache boundary；模型发现缓存绑定 provider、身份与规范化 endpoint，切换时自动清理旧选项。
- SSH bootstrap replay 恢复 Goal 状态、远端任务进度与流式输出，异常退出时完整清理权限弹窗与后台任务状态。

#### 修复

- 修复 OpenAI 缓存 token 转换重复计费、Skill 列表排序不稳定导致 cache 失效及 Plan+Auto 并发指引冲突；支持 `USE_LOCAL_OAUTH`。

### 测试覆盖

- 通过 prompt 分层回归、模型发现缓存与 SSH 状态恢复测试。

## 2026-08-22 - v2.1.213 - SSH 交互完整性、Prompt 大幅精简与 Gateway 模型发现

### 版本状态

- 已发布版本：`v2.1.213`。

### 关联提交

- `782826d`（SSH 本地设置与认证代理）、`082d331`（远端历史重放与文件补全）等。

### 变更内容

#### 新功能

- SSH 模式保持所有工具、技能、MCP、插件与 transcript 在远端执行，本地仅保留 TUI、认证 proxy 与权限交互；补齐远端历史重放、远端 `!command`、远端目录模糊补全与远端 Agent/MCP 卡片只读展示。
- 静态提示词在保持安全与契约前提下大幅压缩（冷缓存节省约 1.7k tokens）；Agent 列表改为增量 attachment，MCP 大工具列表启用命名空间汇总索引。

#### 修复

- 修复不同 Codex App 命名空间冲突与 SSH 慢速认证/断线清理边界。

### 测试覆盖

- 通过 SSH 交互/代理边界、提示词精简基线与 Gateway 模型发现测试。

## 2026-08-19 - v2.1.212 - SSH 权限同步与远程执行边界收口

### 版本状态

- 已发布版本：`v2.1.212`。

### 关联提交

- `b82848a`（SSH bypass 权限同步）、`3fa3cb4`（远程执行边界收敛）等。

### 变更内容

#### 变更与对齐

- `/plan`、`/yolo` 与 Shift+Tab 经 SSH control request 同步至远端确认后再更新本地状态；远端 bypass 与 direct-shell 强制校验会话随机 capability token。
- SSH 本地 UI 跳过本机 `CLAUDE.md`/Git/插件/hooks/IDE 集成；`!command` 直接在远端 cwd 串行执行并写入 synthetic transcript。

#### 修复

- 使用完整 control schema 拒绝畸形帧，并统一 SSH root argv 解析与不支持参数拒绝逻辑。

### 测试覆盖

- 通过 SSH 权限控制协议、远程 shell 与本地边界隔离单测。

## 2026-08-17 - v2.1.211 - Remote SSH 分块部署与生命周期加固

### 版本状态

- 已发布版本：`v2.1.211`。

### 关联提交

- `37c0ba0`（SSH 超时与重试）、`c8d1585`（分块部署与短 ControlPath）。

### 变更内容

#### 修复

- SSH 命令超时延至 2 分钟、连接超时 30 秒并支持 3 次重试；ControlMaster 改用 96-bit 短随机路径兼容 macOS 与 Windows，退出/断线幂等清理 socket 与代理。
- Remote binary 改为 2 MiB 分块上传 + 逐块与整文件 SHA-256 校验后原子 `mv` 安装。

### 测试覆盖

- 通过 Remote SSH 部署校验与连接生命周期单测。

## 2026-08-16 - v2.1.210 - SSH Remote、安全认证隧道与任务详情增强

### 版本状态

- 已发布版本：`v2.1.210`。

### 关联提交

- `c0d0f78`、`90d5325` 及 `SSH_REMOTE` 默认启用提交。

### 变更内容

#### 新功能

- 默认构建启用 `claude ssh <host-or-config> [dir]`，通过本地 provider-aware Unix socket 反向代理注入凭据，远端不接触真实密钥；自动按远端架构（`linux-x64-baseline` / `linux-arm64`）校验 SHA-256 并缓存部署 binary。
- 发布流水线新增 `linux-x64-baseline` 产物；`SetGoal` 输出展示当前目标内容，Terminal 后台任务详情保留并展示原始 `args` 数组。

#### 修复

- 修复 `/terminal` 合并 plugin/MCP 命令源时被误删的问题。

### 测试覆盖

- 通过 SSH 认证代理边界、远端部署与 Terminal/Goal 展示测试。

## 2026-08-10 - v2.1.209 - Workflow 终态完整性、错误保真与主线程 SetGoal

### 版本状态

- 已发布版本：`v2.1.209`。

### 关联提交

- `5c31e45`（保留用户显式 effort）、`66f9543`（保留自动压缩与 Workflow 错误详情）等。

### 变更内容

#### 新功能

- 主线程新增 `SetGoal` 工具并复用 `/goal` Stop hook（子代理禁止修改主会话目标）；Workflow 失败与重试保留完整 worker/attempt/error/usage 诊断，状态更新通过进程内队列与跨进程文件锁串行提交。

#### 修复

- 保留用户显式配置的 effort 不再被模型 capability 静默覆盖；自动压缩遇 429/rate-limit 不再误报为 prompt-too-long；Workflow 返回后等待未 await 的子任务收敛且移除隐式 stall timeout。

### 测试覆盖

- 通过 effort 透传、自动压缩分类与 Workflow 终态完整性测试。

## 2026-08-04 - v2.1.208 - Team 并发注册、Workflow 精准重试与发布门禁加固

### 版本状态

- 已发布版本：`v2.1.208`。

### 关联提交

- `c70318b`（Team 并发注册串行提交）、`564d0e3`（Workflow 局部重试）等。

### 变更内容

#### 修复

- 并发 teammate 注册/删除/模式更新改为串行提交避免覆盖；Workflow 临时错误仅重试失败的 logical worker，重启后支持持久化 run 只读恢复。
- Coordinator 使用稳定 target identity 导航并统一 viewed-Agent 语义；binary 发布门禁改为 fail-closed，强制核验真实终态标记与通知证据。

### 测试覆盖

- 通过 Team 并发、Workflow 重试恢复与发布门禁回归测试。

## 2026-08-02 - v2.1.207 - MCP Skill 扩展生命周期与 Agent Transcript 上下文隔离

### 版本状态

- 已发布版本：`v2.1.207`。

### 关联提交

- `5ac290f`（Agent transcript 上下文隔离）、`1ade751`（MCP skill 扩展生命周期）。

### 变更内容

#### 新功能

- 普通 MCP server 完整支持 `io.modelcontextprotocol/skills`（`skills/list`、`skills/get`、manifest `sha256:` 逐文件校验）；新增 `ReadMcpResourceDirTool` 并将 `ReadMcpResourceTool` 绑定至当前激活 Skill 的资源作用域。

#### 修复

- 进入 Agent/teammate transcript 视图时冻结目标任务身份与流式状态，杜绝会话间上下文漂移；保持 Codex Apps 懒加载路径与普通 MCP Skill 隔离。

### 测试覆盖

- 通过 MCP Skill manifest/scope 与 Agent transcript 视图回归测试。

## 2026-08-01 - v2.1.206 - Coordinator 递归导航与社区 MCP Skill 发现

### 版本状态

- 已发布版本：`v2.1.206`。

### 关联提交

- `9a9d4b5`、`710d4f2` 等 Coordinator 与 MCP Skill 提交。

### 变更内容

#### 新功能

- Coordinator 主视图支持多级子 Agent 递归聚合与导航并恢复内置 `worker` Agent；非 Codex MCP server 支持经 `skills/list` + `resources/read` 延迟加载社区 Skill，补全界面区分 `MCP skills` 与 `Codex skills`。

#### 修复

- 嵌套子 Agent 终态通知优先路由至运行中的父 Agent；Agent 结束存在未完成 `tool_use` 时正确判为 failed。

### 测试覆盖

- 通过 Coordinator 导航与 MCP Skill 发现回归测试。

## 2026-07-27 - v2.1.205 - Agent 权限继承、Release Notes 内置校验与用量成本修复

### 版本状态

- 已发布版本：`v2.1.205`。

### 关联提交

- `2f0331a`（ChatGPT 用量与重置控制）、`ccbbd3e`（内嵌并校验 release notes）等。

### 变更内容

#### 新功能

- `/usage` 与 Settings Usage 支持 ChatGPT 用量窗口及确认式 rate-limit 重置；release notes 改为读取内嵌 `CHANGELOG.md` 并新增格式与版本校验门禁。
- Agent `mode` 改为可选并默认继承父会话权限（含 bypass 继承与参数化权限规则传播）；`deep-research` 新增统一 `select-sources` 去重选源阶段。

#### 修复

- 修复非流式回退响应缺失 `usage` 时 `calculateUSDCost` 崩溃；修复脚本 Workflow Agent stall 中止与隔离验证 launcher 环境变量透传。

### 测试覆盖

- 通过 Agent 权限继承、changelog/releaseNotes 与用量计算单测。

## 2026-07-24 - v2.1.204 - Workflow 失败记账与 OpenAI 服务端 WebSearch

### 版本状态

- 已发布版本：`v2.1.204`。

### 关联提交

- `f9f637a`、`a9af0b1` 及 Workflow/WebSearch 提交。

### 变更内容

#### 新功能

- OpenAI/ChatGPT provider 启用服务端 `WebSearch`（完整适配 `web_search_call` 与 URL 引用）；移除脚本 Workflow 全局总 Agent 数量硬上限（保留 16 并发槽位）；优化 `deep-research` worker 一对一分工。

#### 修复

- 分离 Workflow logical Agent 与 physical attempt，确保失败不再记为成功、旧 attempt 不覆盖新 attempt、resume 仅复用已完成结果且前台转后台不重复启动。

### 测试覆盖

- 通过 Workflow 失败/恢复状态机与 OpenAI WebSearch 回归测试。

## 2026-07-21 - v2.1.203 - Explore/Plan 内置 Agent、Codex Apps 托管技能与隐藏模型展示

### 版本状态

- 已发布版本：`v2.1.203`。

### 关联提交

- `eef7e23`（Codex Apps hosted MCP skills）、`c2f2ed1`（隐藏 OpenAI 模型展示）等。

### 变更内容

#### 新功能

- 默认启用只读 `Explore` 与 `Plan` 内置 Agent（支持 `CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS=1` 关闭）；新增 `codex_apps_plugins` MCP 运行时按需加载托管 skills（含 401 刷新重试与 TTL 缓存）。
- OpenAI/ChatGPT 模型选择器支持展示受支持的 `(Hidden)` 模型，并在启动前预取 ChatGPT 订阅状态消除竞态。

#### 修复

- 修复 Codex Apps 同名 connector mention 冲突与 Terminal 生命周期边界问题。

### 测试覆盖

- 通过内置 Agent 注册、Codex Apps 托管技能与 OpenAI 模型展示测试。

## 2026-07-19 - v2.1.202 - Terminal Tool 重命名、功能验收 Skill 与 Codex Apps Mention

### 版本状态

- 已发布版本：`v2.1.202`。

### 关联提交

- `375159f`（功能验收 skill）、`c6e07d4`（重命名为 Terminal Tool）等。

### 变更内容

#### 新功能

- 新增 `claude-code-feature-validation` 验收路由 skill；新增 `@codex-app:{app-name}` mention 语法与 PromptInput 补全；对齐 Codex `chatgpt_plan_type` 订阅识别。

#### 变更与对齐

- `InteractiveTerminal` 统一重命名为 `Terminal` 工具，强化持久 PTY 生命周期管理与 Bun PTY driver 行为。

### 测试覆盖

- 通过 Terminal PTY 生命周期、Codex Apps mention 与订阅识别测试。

## 2026-07-16 - v2.1.201 - `/cd` 目录补全与 Effort 持久化修正

### 版本状态

- 已发布版本：`v2.1.201`。

### 关联提交

- `39124c5`（`/cd` 目录补全）、`10ae12c`（effort 修正）。

### 变更内容

#### 新功能

- `/cd` 支持仅目录路径补全（参数为空即可触发，保持 `/add-dir` 原行为）；允许 `xhigh`/`max`/`ultra`/`ultracode` 写入配置跨会话持久化。

#### 修复

- 修正 `ultracode` 映射与 Effort 状态提示展示实际应用值，不再折叠为基础等级。

### 测试覆盖

- 通过 `/cd` 补全、settings schema 与 Anthropic/OpenAI effort 回归测试。

## 2026-07-16 - v2.1.200 - Workflow Facade 官方契约、Effort 路由与 Codex Apps 集成

### 版本状态

- 已发布版本：`v2.1.200`（整合 2026-07-13 至 2026-07-16 Effort 分流、Agent 可靠性与 Codex Apps 提交）。

### 关联提交

- `ac53549`、`3272f0b`、`388cded`、`7f2f1b6` 等。

### 变更内容

#### 新功能

- 默认启用 OAuth-only Codex Apps 集成（管理界面、OAuth 登录、偏好设置、MCP transport 与工具投影）；对齐官方 Workflow facade 输入契约（`{ script }` 内联执行、`meta.name` 与 `scriptPath > name > script > plan` 优先级）。
- 统一按 provider 分流的 effort 能力与 wire mapping，并建立 `make release-check` 统一发布前门禁。

#### 修复

- 重构 Agent 进度/usage 聚合与异步终态通知，修复前台转后台重复消费 stream、插件启停回滚分裂与 `TaskUpdateTool` 更新原子性问题。

### 测试覆盖

- 通过 Workflow facade、Codex Apps、provider effort 与 `make release-check` 验证。

## 2026-07-09 - v2.1.178 - Workflow Runtime 恢复与 Ultracode UX

### 版本状态

- 已发布版本：`v2.1.178`。

### 关联提交

- `6bee16b`、`0bca872` 及 workflow runtime parity 提交。

### 变更内容

#### 新功能

- 引入 Workflow journal、resume cache 与 run sessions，支持已完成 Agent 结果恢复与暂停/终止态读取；扩展 `LocalWorkflowTask` 实时展示活跃/跳过/失败/完成统计与并发阻塞状态。

#### 修复

- 调整 `AgentTool` `isolation` 提示避免误路由至 worktree，移除 PR 场景默认 Claude Code co-author 署名，并修复 OpenAI 兼容路径。

### 测试覆盖

- 通过 Workflow runtime parity、ultracode 编排与 OpenAI 兼容测试。

## 2026-07-05 - v2.1.177 - AgentTool Recover 对齐、Goal 恢复与调试能力补齐

### 版本状态

- 已发布版本：`v2.1.177`。

### 关联提交

- `9103c69`、`004684c` 及 AgentTool 2.1.201 对齐提交。

### 变更内容

#### 变更与对齐

- 对齐官方 `2.1.201` 的 `AgentTool` → `runAgent` 参数传递与 `TeamCreate`/`Agent`/`SendMessage` 协作路径；补充 `/goal` 自动清理与会话压缩/恢复衔接，并完善中文调试与验收流程文档。

#### 修复

- 修复 `LogoV2` `uiName` 边框标题展示与团队上下文状态传递问题。

### 测试覆盖

- 通过 `AgentTool`、`/goal` 恢复与 `uiName` 单元测试。

## 2026-07-02 - v2.1.176 - OpenAI Auth 环境变量与 Binary-Only npm 发布链路

### 版本状态

- 已发布版本：`v2.1.176`。

### 关联提交

- `b1203ec`、`f2950bd` 及发布与 OpenAI auth 提交。

### 变更内容

#### 新功能

- 建立 `@esonhugh/claude-code` binary-only npm 发布链路（源码 `package.json` 恒定 `0.0.0-dev`，发布版本由 tag 注入）；新增 OpenAI 账户状态栏与重置 UI。

#### 变更与对齐

- 规范 OpenAI 凭据读取优先级（`OPENAI_AUTH_TOKEN` / `OPENAI_API_KEY` → `~/.codex/auth.json`），并移除 release 构建对 Bun build cache 的依赖以保证可复现。

### 测试覆盖

- 通过 release workflow 构建校验与 OpenAI auth 单元测试。

## 2026-06-29 - v2.1.175 - 内置隐藏 Skills、WorkflowTool 边界与 Goal 压缩恢复

### 版本状态

- 已发布版本：`v2.1.175`。

### 关联提交

- `32629b6`、`f5b9d42` 等。

### 变更内容

#### 新功能

- 新增模型内部隐藏 skill 注册（注入 `interactive-terminal` 指南）；新增 `/goal` 会话目标保持与 StatusLine 展示，明确 `WorkflowTool` 显式执行边界。

#### 修复

- 修复 `/compact` 后 active goal 与已触发 skill 恢复丢失；workflow `export const meta` 解析改为基于 `acorn` 轻量解析器；修复 `goal.test.ts` 类型检查错误。

### 测试覆盖

- 通过 `tsc --noEmit`、goal/compact/workflow 单测与交互式验证计划。

## 2026-06-28 - v2.1.174 - CCH Attestation、Claude 调试技能与终端读取压缩

### 版本状态

- 已发布版本：`v2.1.174`。

### 关联提交

- `f09eb15`、`7441b88` 及 CCH/终端压缩提交。

### 变更内容

#### 新功能

- 实现 first-party 请求 CCH checksum attestation 与 `CLAUDE_CODE_ATTRIBUTION_HEADER` 控制；新增 `claude-debug` 代理调试技能与工具脚本；默认构建启用 `AGENT_TRIGGERS`（`CronCreate`/`/loop`）。
- 扩展 `InteractiveTerminal` `read` 动作支持 `compact`（去重/截断）与 `save_file` 模式，防止大段终端输出撑爆上下文。

#### 变更与对齐

- first-party 未指定 effort 时默认发送 `high`；GitHub Release 中间产物保留期调整为 1 天。

### 测试覆盖

- 通过 CCH 代理对照测试与终端输出压缩单元测试。

## 2026-06-26 - v2.1.173 - OpenAI Device Code 登录与自动压缩基线

### 版本状态

- 已发布版本：`v2.1.173`。

### 关联提交

- `54879b1`、`9eec95f` 等。

### 变更内容

#### 新功能

- 新增 OpenAI/Codex device code 登录流程（复用 `~/.codex/auth.json` 与代理配置）；新增自动压缩对照基线、OpenAI Responses 服务端错误重试与 `official-claude` 下载入口。

#### 修复

- 修复 OpenAI effort 切换、WebFetch 阻塞式 preflight 与 code-review 若干缺陷。

### 测试覆盖

- 通过 OpenAI 登录/effort 单测与压缩对照验证。

## 2026-06-21 - v2.1.172 - OpenAI OAuth PKCE 登录、Token 刷新与 Effort 映射

### 版本状态

- 已发布版本：`v2.1.172`。

### 关联提交

- `9550411`、`1fb2d5e` 等。

### 变更内容

#### 新功能

- 新增 `OpenAIOAuthFlow`（ChatGPT OAuth PKCE / API key 选择、`~/.codex/auth.json` 存储与自动 token refresh）与 OpenAI Responses API / Codex SSE 兼容客户端；`/effort` 新增 `none`/`xhigh` 并完成 OpenAI `reasoning.effort` 映射。

### 测试覆盖

- 通过 OpenAI OAuth、refresh、代理配置与 effort 映射单元测试。

## 2026-06-20 - v2.1.171 - `/cd` 与 `/reload-skills`、嵌套子代理稳定化与 `/goal` 展示

### 版本状态

- 已发布版本：`v2.1.171`。

### 关联提交

- `1f25623`、`42675ff`。

### 变更内容

#### 新功能

- 新增 `/cd` 目录切换与 `/reload-skills` 运行时重载命令；新增 `/goal` 状态栏展示与 footer 重构；加入嵌套子代理深度追踪与存储传递。

#### 修复

- 修复 `/goal clear` 依赖 StopHooks 与 `StructuredDiff` 颜色边界问题。

### 测试覆盖

- 通过嵌套子代理、会话命令重载与 `StructuredDiff` 单元测试。

## 2026-06-18 - v2.1.170 - 官方插件 Schema 名称兼容

### 版本状态

- 已发布版本：`v2.1.170`。

### 关联提交

- `7301267`、`2909b7c`。

### 变更内容

#### 修复

- 放宽本地恢复工程的官方插件名称 schema 校验，避免合法官方插件被误判为无效。

### 测试覆盖

- 通过插件 schema 校验测试。

## 2026-06-17 - v2.1.169 - OpenAI/Codex 兼容路径、模型缓存与分流用量面板

### 版本状态

- 已发布版本：`v2.1.169`。

### 关联提交

- OpenAI/Codex 兼容初始化、模型缓存与 `usage` 模块拆分提交。

### 变更内容

#### 新功能

- 新增 OpenAI/Codex 兼容 provider 路径与模型列表缓存；Settings Usage 面板拆分并分流展示 Claude 与 ChatGPT/OpenAI 用量限制。

#### 修复

- 修复 workflow detail model 与 task/swarm 类型及 lint 问题。

### 测试覆盖

- 通过模型缓存、用量模块与 lint/type 检查。

## 2026-06-17 - v2.1.168 - 工程恢复基线、Bun/PTY 迁移与 Dynamic Workflows 生命周期

### 版本状态

- 已发布版本：`v2.1.168`（整合 2026-03-31 至 2026-06-17 工程初始化、源码恢复、Bun 迁移与 Dynamic Workflows 奠基提交）。

### 关联提交

- 早期源码恢复、Bun 迁移、Dynamic Workflows 运行时与生命周期修复提交。

### 变更内容

#### 新功能

- 完成基于 `2.1.88` source map 的可读源码恢复、ESLint/TypeScript 类型收紧、`fastPathDispatch` 拆分、`/goal` 命令与默认关闭 Anthropic 遥测；工作区全面迁移至 Bun，并用原生 `Bun.spawn({ terminal })` 替换 `node-pty`。
- 实现 Dynamic Workflows JavaScript 运行时、phase 调度、`workflowDetailModel` 详情视图与 `Makefile` 本地构建入口。

#### 修复

- 修复 Workflow `paused`/`killed`/`completed` 终态传播与详情展示重复状态；清理恢复工程安全策略限制残留与无效短参数注册。

### 测试覆盖

- 通过基础构建、lint、类型检查与 Workflow 生命周期测试。

## 2.1.88 base

### 基线说明

- 基于 Anthropic Claude Code `2.1.88` 恢复源码的初始基线版本，不作为本地 release note 输出。
